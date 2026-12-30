import { PassThrough } from 'node:stream'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import { Session, SessionId } from '@moonweaveai/orsus-session'
import SubagentRuntime, {
  forwardHarnessApproval,
  HarnessRegistry,
  type HarnessRunEvent,
} from '@moonweaveai/orsus-subagent'
import { mountWorkingDirectoryFixture } from '../../subagent/tests/working-directory-fixture.ts'
import LocalSubprocessProvider from '@moonweaveai/orsus-subprocess-local'
import ApprovalService from '@moonweaveai/orsus-user-approval'
import * as codex from '../src/index.ts'
import { CodexAppServerWire } from '../src/wire.ts'

function makeAgentWithOpenTurn(): Agent {
  const session = Session.create(SessionId('codex-harness-parent'))
  session.append('turn/start', { turn: 1 })
  return { id: session.id, session, ctx: new Context(), inject: vi.fn() } as never
}

describe('subagent-codex harness registry, unified approval forwarding, steer, and telemetry', () => {
  it('registers live adapter with ctx.harnessRegistry on mount and unregisters on dispose', async () => {
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    await mountWorkingDirectoryFixture(ctx)
    await ctx.plugin(LocalSubprocessProvider)
    await ctx.plugin(HarnessRegistry, { probeDeps: { resolveBinary: () => Promise.resolve(undefined) } })
    await ctx.plugin(SubagentRuntime)

    const fiber = ctx.plugin(codex, { permissionMode: 'never' })
    await fiber.await()
    expect(ctx.harnessRegistry.getAdapter('codex')).toBeDefined()

    await fiber.dispose()
    expect(ctx.harnessRegistry.getAdapter('codex')).toBeUndefined()
  })

  it('logs a registered harness run whose app-server dies during its turn', async () => {
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    await mountWorkingDirectoryFixture(ctx)
    const stdin = new PassThrough()
    const stdout = new PassThrough()
    const exit = Promise.withResolvers<{ exitCode: number; signal: null; timedOut: boolean; stderrTail: string }>()
    stdin.on('data', (chunk: Buffer) => {
      for (const line of chunk.toString('utf8').split('\n').filter(Boolean)) {
        const frame = JSON.parse(line) as { id?: number; method?: string }
        if (frame.method === 'initialize') stdout.write(`${JSON.stringify({ id: frame.id, result: { capabilities: {} } })}\n`)
        if (frame.method === 'thread/start') {
          stdout.write(`${JSON.stringify({ id: frame.id, result: { thread: { id: 'th-1', ephemeral: true } } })}\n`)
        }
        if (frame.method === 'turn/start') {
          exit.resolve({ exitCode: 9, signal: null, timedOut: false, stderrTail: '' })
          stdout.end()
        }
      }
    })
    ctx.provide('subprocess' as never, {
      spawn: () => ({
        stdin, stdout, stderr: new PassThrough(), control: undefined, collected: {},
        done: exit.promise, terminate: () => {}, waitForExit: async () => true,
      }),
    } as never)
    await ctx.plugin(HarnessRegistry, { probeDeps: { resolveBinary: () => Promise.resolve(undefined) } })
    await ctx.plugin(SubagentRuntime)
    await ctx.plugin(codex, { permissionMode: 'never', disposeGraceMs: 20 })
    const handle = await ctx.harnessRegistry.getAdapter('codex')!.start({
      runId: 'cx-dies',
      descriptor: ctx.harnessRegistry.getHarness('codex')!,
      prompt: 'Run tests',
      label: 'dies',
      cwd: process.cwd(),
      signal: new AbortController().signal,
      onEvent: () => {},
    })
    await expect(handle.result).resolves.toMatchObject({ stopReason: 'error' })
    await handle.dispose()
  })

  it('forwards Codex command approval to ctx.approval, streams deltas/telemetry, and sends turn/steer', async () => {
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    await ctx.plugin(ApprovalService, { policy: 'ask' })
    const parent = makeAgentWithOpenTurn()
    const answerer = vi.fn<(_req: unknown) => Promise<'allowed-once'>>().mockResolvedValue('allowed-once')
    ctx.on('approval/request', req => answerer(req))

    const serverToClient = new PassThrough()
    const clientToServer = new PassThrough()
    const sentFrames: Array<Record<string, unknown>> = []
    let buffer = ''
    clientToServer.on('data', (chunk: Buffer) => {
      buffer += chunk.toString('utf8')
      let nl = buffer.indexOf('\n')
      while (nl !== -1) {
        const line = buffer.slice(0, nl).trim()
        buffer = buffer.slice(nl + 1)
        if (line.length > 0) {
          const frame = JSON.parse(line) as Record<string, unknown>
          sentFrames.push(frame)
          if (frame['method'] === 'initialize') {
            serverToClient.write(`${JSON.stringify({ id: frame['id'], result: { capabilities: {} } })}\n`)
          } else if (frame['method'] === 'thread/start') {
            serverToClient.write(`${JSON.stringify({ id: frame['id'], result: { thread: { id: 'th-1', ephemeral: true } } })}\n`)
          } else if (frame['method'] === 'turn/start') {
            serverToClient.write(`${JSON.stringify({ id: frame['id'], result: { turn: { id: 'tu-1' } } })}\n`)
            // Emit approval request + streaming delta + tool completion.
            serverToClient.write(`${JSON.stringify({
              id: 901,
              method: 'item/commandExecution/requestApproval',
              params: { threadId: 'th-1', turnId: 'tu-1', availableDecisions: ['accept', 'decline'] },
            })}\n`)
          } else if (frame['id'] === 901) {
            // Once client responds to approval, emit delta + completed item + steer ack.
            serverToClient.write(`${JSON.stringify({
              method: 'item/agentMessage/delta',
              params: { threadId: 'th-1', turnId: 'tu-1', delta: 'Codex chunk 1' },
            })}\n`)
            serverToClient.write(`${JSON.stringify({
              method: 'item/completed',
              params: {
                threadId: 'th-1',
                turnId: 'tu-1',
                item: { id: 'cmd-1', type: 'commandExecution', status: 'completed' },
              },
            })}\n`)
            serverToClient.write(`${JSON.stringify({
              method: 'item/completed',
              params: {
                threadId: 'th-1',
                turnId: 'tu-1',
                item: { id: 'msg-1', type: 'agentMessage', phase: 'final_answer', text: 'Codex final answer' },
              },
            })}\n`)
          } else if (frame['method'] === 'turn/steer') {
            serverToClient.write(`${JSON.stringify({ id: frame['id'], result: { accepted: true } })}\n`)
            serverToClient.write(`${JSON.stringify({
              method: 'turn/completed',
              params: {
                threadId: 'th-1',
                turn: {
                  id: 'tu-1',
                  status: 'completed',
                  usage: { inputTokens: 80, outputTokens: 20, totalTokens: 100, costUsd: 0.002 },
                },
              },
            })}\n`)
          }
        }
        nl = buffer.indexOf('\n')
      }
    })

    const events: HarnessRunEvent[] = []
    const wire = new CodexAppServerWire(serverToClient, clientToServer, 'approve-for-me', undefined, {
      harnessId: 'codex',
      runId: 'cx-run-1',
      onEvent: (event) => { events.push(event) },
      requestApproval: prompt => forwardHarnessApproval(ctx, {
        harnessId: 'codex',
        toolName: prompt.toolName,
        kind: prompt.kind,
        reason: prompt.reason,
        parent,
      }),
    })
    wire.start()
    const signal = new AbortController().signal
    await wire.initialize(signal)
    await wire.startThread(process.cwd(), signal)

    const turnPromise = wire.runTurn(['Run tests'], signal)
    // Wait until approval response was accepted, then send live steer which completes turn.
    await new Promise(resolve => setTimeout(resolve, 40))
    expect(await wire.steer('Check edge cases', signal)).toBe(true)

    const res = await turnPromise
    wire.close()

    expect(res.stopReason).toBe('completed')
    expect(answerer).toHaveBeenCalledTimes(1)
    const approvalReply = sentFrames.find(frame => frame['id'] === 901)
    expect(approvalReply?.['result']).toEqual({ decision: 'accept' })
    expect(events.some(e => e.kind === 'approval' && e.decision === 'allowed')).toBe(true)
    expect(events.some(e => e.kind === 'output-chunk' && e.text === 'Codex chunk 1')).toBe(true)
    expect(events.some(e => e.kind === 'tool-call' && e.toolName === 'commandExecution')).toBe(true)
    expect(events.some(e => e.kind === 'steer' && e.message === 'Check edge cases')).toBe(true)
    expect(wire.collectTelemetry()).toMatchObject({ totalTokens: 100, costUsd: 0.002 })
  })
})

describe('which codex a delegation starts', () => {
  it.each([
    ['the one found on this computer', {}, '/found/codex', true],
    ['the one on the PATH the deployment set', { PATH: '/deployment/bin' }, '/found/codex', false],
    ['the one a PATH search finds when none was detected', {}, undefined, false],
  ] as const)('starts %s', async (_name, env, found, used) => {
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    await mountWorkingDirectoryFixture(ctx)
    const spawned: (readonly string[])[] = []
    ctx.provide('subprocess' as never, {
      spawn: (spec: { argv: readonly string[] }) => {
        spawned.push(spec.argv)
        throw new Error('not started')
      },
    } as never)
    await ctx.plugin(HarnessRegistry, { probeDeps: { resolveBinary: () => Promise.resolve(undefined) } })
    await ctx.plugin(SubagentRuntime)
    await ctx.plugin(codex, { env: { ...env } })
    vi.spyOn(ctx.harnessRegistry, 'executableOf').mockReturnValue(found)
    await expect(ctx.harnessRegistry.getAdapter('codex')!.start({
      runId: 'cx-which',
      descriptor: ctx.harnessRegistry.getHarness('codex')!,
      prompt: 'Run tests',
      label: 'which',
      cwd: process.cwd(),
      signal: new AbortController().signal,
      onEvent: () => {},
    })).rejects.toThrow('subagent-codex')
    expect(spawned[0]?.includes('/found/codex')).toBe(used)
  })
})

describe('what a Codex approval request names', () => {
  it('takes the files of a change from the item announced before the request', async () => {
    const serverToClient = new PassThrough()
    const clientToServer = new PassThrough()
    const send = (frame: object): void => { serverToClient.write(`${JSON.stringify(frame)}\n`) }
    clientToServer.on('data', (chunk: Buffer) => {
      for (const line of chunk.toString('utf8').split('\n').filter(Boolean)) {
        const frame = JSON.parse(line) as { id?: number; method?: string }
        if (frame.method === 'initialize') send({ id: frame.id, result: { capabilities: {} } })
        if (frame.method === 'thread/start') send({ id: frame.id, result: { thread: { id: 'th', ephemeral: true } } })
        if (frame.method === 'turn/start') {
          send({ id: frame.id, result: { turn: { id: 'tu' } } })
          send({ method: 'item/started', params: { threadId: 'th', turnId: 'tu', item: { type: 'reasoning' } } })
          send({
            method: 'item/started',
            params: { threadId: 'th', turnId: 'tu', item: { id: 'f1', type: 'fileChange', changes: [{ path: '/w/a.ts' }] } },
          })
          send({ id: 1, method: 'item/fileChange/requestApproval', params: { threadId: 'th', turnId: 'tu', itemId: 'f1' } })
        }
        if (frame.id === 1) send({ id: 2, method: 'item/fileChange/requestApproval', params: { threadId: 'th', turnId: 'tu' } })
        if (frame.id === 2) {
          send({
            method: 'item/completed',
            params: { threadId: 'th', turnId: 'tu', item: { id: 'm', type: 'agentMessage', phase: 'final_answer', text: 'ok' } },
          })
          send({ method: 'turn/completed', params: { threadId: 'th', turn: { id: 'tu', status: 'completed' } } })
        }
      }
    })
    const actions: unknown[] = []
    const wire = new CodexAppServerWire(serverToClient, clientToServer, 'approve-for-me', undefined, {
      requestApproval: (prompt) => {
        actions.push(prompt.action)
        return Promise.resolve({ decision: 'allowed', mode: 'ask', reason: 'ok' })
      },
    })
    wire.start()
    const signal = new AbortController().signal
    await wire.initialize(signal)
    await wire.startThread(process.cwd(), signal)
    await wire.runTurn(['edit'], signal)
    wire.close()
    expect(actions).toEqual([
      { kind: 'write', paths: ['/w/a.ts'] },
      { kind: 'other', input: { threadId: 'th', turnId: 'tu' } },
    ])
  })
})

describe('subagent-codex worker model and permission', () => {
  it('asks the app-server for the worker’s model and to ask, and says readably that the model is refused', async () => {
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    await mountWorkingDirectoryFixture(ctx)
    const stdin = new PassThrough()
    const stdout = new PassThrough()
    const reply = (frame: unknown): void => { stdout.write(`${JSON.stringify(frame)}\n`) }
    const exit = Promise.withResolvers<{ exitCode: number; signal: null; timedOut: boolean; stderrTail: string }>()
    const stop = (): void => { stdout.end(); exit.resolve({ exitCode: 0, signal: null, timedOut: false, stderrTail: '' }) }
    stdin.on('end', stop)
    let thread: unknown
    stdin.on('data', (chunk: Buffer) => {
      for (const line of chunk.toString('utf8').split('\n').filter(Boolean)) {
        const frame = JSON.parse(line) as { id?: number; method?: string; params?: unknown }
        if (frame.method === 'initialize') reply({ id: frame.id, result: { capabilities: {} } })
        if (frame.method === 'thread/start') {
          thread = frame.params
          reply({ id: frame.id, result: { thread: { id: 'th', ephemeral: true } } })
        }
        if (frame.method === 'turn/start') {
          reply({ id: frame.id, result: { turn: { id: 'tu' } } })
          reply({ method: 'turn/completed', params: { threadId: 'th', turn: {
            id: 'tu', status: 'failed', error: { message: 'The model `nope` does not exist' },
          } } })
        }
      }
    })
    ctx.provide('subprocess' as never, {
      spawn: () => ({
        stdin, stdout, stderr: new PassThrough(), control: undefined, collected: {},
        done: exit.promise, terminate: stop, waitForExit: async () => true,
      }),
    } as never)
    await ctx.plugin(HarnessRegistry, { probeDeps: { resolveBinary: () => Promise.resolve(undefined) } })
    await ctx.plugin(SubagentRuntime)
    await ctx.plugin(codex, { permissionMode: 'never', disposeGraceMs: 20 })
    const handle = await ctx.harnessRegistry.getAdapter('codex')!.start({
      runId: 'cx-model',
      descriptor: { ...ctx.harnessRegistry.getHarness('codex')!, model: 'nope' },
      prompt: 'go', label: 'go', cwd: process.cwd(), permissionMode: 'ask',
      signal: new AbortController().signal, onEvent: () => {},
    })
    await expect(handle.result).resolves.toMatchObject({ stopReason: 'error', diagnostic: 'The model `nope` does not exist' })
    expect(thread).toMatchObject({
      model: 'nope',
      approvalPolicy: 'on-request',
      ...(process.platform === 'win32' ? {} : { sandbox: 'workspace-write' }),
    })
    await handle.dispose()
  })
})
