/** CLIs that cannot ask, what a stopped or unheard worker tells its conversation, and what a check is given. */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import type { UserMessage } from '@moonweaveai/orsus-llm'
import { connectHarnessConversations } from '../src/harness-conversation.ts'
import { HarnessRegistry, type HarnessAdapterRunResult } from '../src/harness-registry.ts'
import { HarnessScheduler } from '../src/harness-scheduler.ts'
import { loggedWorkerResults } from './logged-worker-results.ts'

function temporaryHome(): string {
  const home = mkdtempSync(join(tmpdir(), 'orsus-own-rules-'))
  onTestFinished(() => { rmSync(home, { recursive: true, force: true }) })
  return home
}

async function host(home: string, readyHarnesses: readonly string[] = []) {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(HarnessRegistry, {
    persistencePath: join(home, 'harnesses.json'),
    probeDeps: readyHarnesses.length === 0
      ? { env: { ORSUS_HOME: home }, homeDir: home }
      : {
        env: { ORSUS_HOME: home },
        homeDir: home,
        resolveBinary: (cmd: string) => Promise.resolve(readyHarnesses.some(id => id === cmd || (id === 'claude-code' && cmd === 'claude'))
          ? `/usr/local/bin/${cmd}`
          : undefined),
        execCommand: () => Promise.resolve({ exitCode: 0, stdout: '1.0.0', stderr: '' }),
      },
  })
  for (const id of readyHarnesses) await ctx.harnessRegistry.probeHarness(id)
  await ctx.plugin(HarnessScheduler, { orsusHome: home, defaultCwd: home })
  return ctx
}

/** A conversation as far as result delivery reads it: what is pending and what its log holds. */
function conversation() {
  const logged: UserMessage[] = []
  const woken: UserMessage[] = []
  const inbox = { nextStep: [] as UserMessage[], nextTurn: [] as UserMessage[] }
  const agent = {
    id: 'parent', status: 'idle', inbox,
    session: {
      deriveMessages: () => [],
      loggedEvents: () => logged.map(data => ({ type: 'user/message', data })),
    },
    inject: (message: UserMessage) => { inbox.nextStep.push(message) },
    followup: (message: UserMessage) => { woken.push(message); inbox.nextTurn.push(message) },
    steer: (message: UserMessage) => { woken.push(message); inbox.nextStep.push(message) },
  }
  return { agent: agent as never as Agent, inbox, logged, woken }
}

async function connect(ctx: Context, loaded: () => Agent | undefined) {
  ctx.provide('agents', { get: loaded } as never)
  ctx.provide('workingDirectory', { get: () => tmpdir(), location: () => ({ kind: 'host' }), ensure: () => Promise.resolve(tmpdir()) } as never)
  ctx.provide('sessionProjections', loggedWorkerResults as never)
  connectHarnessConversations(ctx)
  await ctx.fiber.await()
}

const turn = (ctx: Context, agent: Agent, messages: readonly UserMessage[] = []) => ctx.waterfall(
  'agent/pre-step',
  { agent, messages, signal: new AbortController().signal } as never,
  (() => Promise.resolve({ kind: 'enter', messages })) as never,
) as Promise<{ messages: UserMessage[] }>

const text = (message: UserMessage | undefined) => message?.content.map(block => block.type === 'text' ? block.text : '').join('')

function answering(ctx: Context, outcome: () => Promise<HarnessAdapterRunResult>, harnessId = 'codex') {
  ctx.harnessRegistry.registerAdapter({
    harnessId,
    start: () => Promise.resolve({ result: outcome(), interrupt: () => {}, dispose: () => Promise.resolve() }),
  })
}

describe('a CLI that runs once under its own rules', () => {
  it('is off until the member switches it on, and nothing else starts it', async () => {
    const ctx = await host(temporaryHome())
    answering(ctx, () => Promise.resolve({ output: 'ok', stopReason: 'completed' }))
    for (const id of ['amp', 'crush', 'pi', 'aider']) expect(ctx.harnessRegistry.getHarness(id)?.enabled).toBe(false)
    expect(ctx.harnessRegistry.getHarness('codex')?.enabled).toBe(true)
    expect(() => ctx.harnessScheduler.dispatch({ prompt: 'count', preferredHarness: 'crush' })).toThrow('switched off')
    expect(() => ctx.harnessScheduler.fanOut({ prompt: 'count', harnessIds: ['codex', 'crush'] })).toThrow('switched off')
    expect(ctx.harnessScheduler.listRuns()).toEqual([])
  })

  it('does not start a follow-up turn after the member switched it off', async () => {
    const ctx = await host(temporaryHome(), ['crush'])
    const start = vi.fn(() => Promise.resolve({
      result: Promise.resolve({ output: 'ok', stopReason: 'completed' as const }), interrupt: () => {}, dispose: () => Promise.resolve(),
    }))
    ctx.harnessRegistry.registerAdapter({ harnessId: 'crush', start })
    await ctx.harnessRegistry.updateSettings('crush', { enabled: true })
    const run = ctx.harnessScheduler.dispatch({ prompt: 'count', preferredHarness: 'crush' })
    await ctx.harnessScheduler.waitForRun(run.runId)
    await ctx.harnessRegistry.updateSettings('crush', { enabled: false })
    await ctx.harnessScheduler.sendToRun(run.runId, 'again')
    expect(await ctx.harnessScheduler.waitForRun(run.runId)).toMatchObject({ status: 'failed' })
    expect(start).toHaveBeenCalledTimes(1)
  })

  it('only reads where the program has such a mode, unless the member chose otherwise', async () => {
    const home = temporaryHome()
    const ctx = await host(home)
    const extras: (readonly string[])[] = []
    vi.spyOn(ctx.harnessRegistry, 'launchCommand').mockImplementation((_id, extra = []) => {
      extras.push(extra)
      return [process.execPath, '-e', '']
    })
    // A CLI counts as usable once a check found it.
    const real = ctx.harnessRegistry.getHarness.bind(ctx.harnessRegistry)
    const list = ctx.harnessRegistry.listHarnesses.bind(ctx.harnessRegistry)
    const found = <T extends { id: string }>(entry: T) => ({ ...entry, installed: true, health: 'ready' as const })
    vi.spyOn(ctx.harnessRegistry, 'listHarnesses').mockImplementation(() => list().map(found))
    vi.spyOn(ctx.harnessRegistry, 'getHarness').mockImplementation((id) => {
      const entry = real(id)
      return entry === undefined ? undefined : found(entry)
    })
    const runOn = async (id: string) => {
      const run = ctx.harnessScheduler.dispatch({ prompt: 'count', preferredHarness: id, permissionMode: 'full' })
      await ctx.harnessScheduler.waitForRun(run.runId)
      return extras.at(-1)
    }
    for (const id of ['pi', 'aider']) await ctx.harnessRegistry.updateSettings(id, { enabled: true })
    expect(await runOn('pi')).toEqual(['--tools', 'read,grep,find,ls', '-p', 'count'])
    expect(await runOn('aider')).toEqual(
      ['--chat-mode', 'ask', '--dry-run', '--no-gitignore', '--no-suggest-shell-commands', '--no-git', '--message', 'count'])
    await ctx.harnessRegistry.updateSettings('pi', { permissionMode: 'full' })
    expect(await runOn('pi')).toEqual(['-p', 'count'])
  })

  it('leaves the first CLI’s choices behind when another one takes over', async () => {
    const ctx = await host(temporaryHome(), ['codex', 'claude-code'])
    const seen: { model?: string | undefined; permissionMode?: string | undefined }[] = []
    for (const id of ['codex', 'claude-code']) {
      ctx.harnessRegistry.registerAdapter({
        harnessId: id,
        start: (request) => {
          seen.push({ model: request.descriptor.model, permissionMode: request.permissionMode })
          return Promise.resolve({
            result: Promise.resolve(id === 'codex'
              ? { output: '', stopReason: 'error' as const, failoverEligible: true }
              : { output: 'ok', stopReason: 'completed' as const }),
            interrupt: () => {}, dispose: () => Promise.resolve(),
          })
        },
      })
    }
    await ctx.harnessRegistry.updateSettings('codex', { model: 'codex-only', permissionMode: 'full', readConversation: true })
    await ctx.harnessRegistry.updateSettings('claude-code', { permissionMode: 'ask' })
    const run = ctx.harnessScheduler.dispatch({ prompt: 'count', preferredHarness: 'codex', allowFailover: true })
    const settled = await ctx.harnessScheduler.waitForRun(run.runId)
    expect(settled).toMatchObject({ status: 'completed', harnessId: 'claude-code' })
    expect(settled.readConversation).toBeUndefined()
    expect(seen).toEqual([{ model: 'codex-only', permissionMode: 'full' }, { model: undefined, permissionMode: 'ask' }])
  })
})

describe('a check of a CLI', () => {
  it('runs the CLI without the keys of the Orsus process', async () => {
    const ctx = await host(temporaryHome())
    vi.stubEnv('ANTHROPIC_API_KEY', 'test-value')
    onTestFinished(() => { vi.unstubAllEnvs() })
    const probed = await ctx.harnessRegistry.registerCustomHarness({
      id: 'env-probe', displayName: 'Env probe', command: process.execPath, protocol: 'cli',
      versionArgs: ['-e', "console.log(process.env.ANTHROPIC_API_KEY === undefined ? '1.1.1' : '9.9.9')"],
    })
    expect(probed.version).toBe('1.1.1')
  })
})

describe('what a conversation hears of its workers', () => {
  it('is told in one line that the person stopped one, without being woken', async () => {
    const ctx = await host(temporaryHome(), ['codex', 'claude-code'])
    const parent = conversation()
    answering(ctx, () => new Promise(() => {}))
    ctx.harnessRegistry.registerAdapter({
      harnessId: 'claude-code',
      start: () => {
        const ended = Promise.withResolvers<HarnessAdapterRunResult>()
        return Promise.resolve({
          result: ended.promise,
          interrupt: () => { ended.resolve({ output: '', stopReason: 'aborted' }) },
          dispose: () => Promise.resolve(),
        })
      },
    })
    await connect(ctx, () => parent.agent)
    const byPerson = ctx.harnessScheduler.dispatch({ prompt: 'count', preferredHarness: 'claude-code' }, { parent: parent.agent })
    await vi.waitFor(() => { expect(ctx.harnessScheduler.getRun(byPerson.runId)?.status).toBe('running') })
    await ctx.harnessScheduler.cancelRun(byPerson.runId, 'person')
    await ctx.harnessScheduler.waitForRun(byPerson.runId)
    expect(parent.woken).toEqual([])
    expect(parent.inbox.nextStep).toHaveLength(1)
    expect(text(parent.inbox.nextStep[0])).toContain('The person stopped CLI worker Claude Code')
    expect(text(parent.inbox.nextStep[0])).not.toContain('\n')

    // The agent's own stop needs no notice.
    const byAgent = ctx.harnessScheduler.dispatch({ prompt: 'more', preferredHarness: 'claude-code' }, { parent: parent.agent })
    await vi.waitFor(() => { expect(ctx.harnessScheduler.getRun(byAgent.runId)?.status).toBe('running') })
    await ctx.harnessScheduler.cancelRun(byAgent.runId)
    await ctx.harnessScheduler.waitForRun(byAgent.runId)
    expect(parent.inbox.nextStep).toHaveLength(1)
  })

  it('receives a result that ended while it was not loaded once, also after a restart', async () => {
    const home = temporaryHome()
    const first = await host(home, ['codex'])
    const parent = conversation()
    answering(first, () => Promise.resolve({ output: 'forty two', stopReason: 'completed' }))
    await connect(first, () => undefined)
    const run = first.harnessScheduler.dispatch({ prompt: 'count', preferredHarness: 'codex' }, { parent: parent.agent })
    await first.harnessScheduler.waitForRun(run.runId)
    await first.fiber.dispose()

    const second = await host(home)
    await connect(second, () => undefined)
    await second.serial('agent/created', { agent: parent.agent, source: 'resume' } as never)
    expect(parent.woken).toEqual([])
    expect(parent.inbox.nextStep.map(text)).toEqual([expect.stringContaining('forty two')])
    // Pending already: neither opening it again nor the next step adds a second one.
    await second.serial('agent/created', { agent: parent.agent, source: 'resume' } as never)
    expect((await turn(second, parent.agent)).messages).toEqual([])
    expect(parent.inbox.nextStep).toHaveLength(1)

    // A cancelled turn dropped it before the log had it: the next step brings it.
    const dropped = parent.inbox.nextStep.splice(0)
    expect((await turn(second, parent.agent)).messages.map(text)).toEqual(dropped.map(text))
    parent.logged.push(...dropped)
    expect((await turn(second, parent.agent)).messages).toEqual([])
    expect(second.harnessScheduler.getRun(run.runId)?.resultOwed).toBeUndefined()
  })

  it('is told of a worker a restart interrupted', async () => {
    const home = temporaryHome()
    const first = await host(home, ['codex'])
    const parent = conversation()
    answering(first, () => new Promise(() => {}))
    const run = first.harnessScheduler.dispatch({ prompt: 'count', preferredHarness: 'codex' }, { parent: parent.agent })
    await vi.waitFor(() => { expect(first.harnessScheduler.getRun(run.runId)?.status).toBe('running') })
    // The process ends without a stop: only what was written stays.
    const second = await host(home)
    await connect(second, () => undefined)
    expect((await turn(second, parent.agent)).messages.map(text)).toEqual([expect.stringContaining('interrupted by a restart')])
  })

  it('does not hear a second time of the turn its caller awaits, but of later turns and of an interrupted one', async () => {
    const home = temporaryHome()
    const first = await host(home, ['codex'])
    const parent = conversation()
    answering(first, () => Promise.resolve({ output: 'forty two', stopReason: 'completed' }))
    await connect(first, () => parent.agent)
    const run = first.harnessScheduler.dispatch(
      { prompt: 'count', preferredHarness: 'codex' }, { parent: parent.agent, awaitsResult: true },
    )
    expect((await first.harnessScheduler.waitForRun(run.runId)).resultOwed).toBeUndefined()
    expect([...parent.woken, ...parent.inbox.nextStep]).toEqual([])
    expect((await turn(first, parent.agent)).messages).toEqual([])

    // Nobody awaits a follow-up.
    expect(await first.harnessScheduler.sendToRun(run.runId, 'again')).toBe(true)
    await vi.waitFor(() => { expect(parent.woken).toHaveLength(1) })
    expect(text(parent.woken[0])).toContain('forty two')

    // A restart ends the caller too, whether the host stopped the worker or just ended.
    for (const stop of [true, false]) {
      const directory = temporaryHome()
      const before = await host(directory, ['codex', 'claude-code'])
      answering(before, () => new Promise(() => {}))
      before.harnessRegistry.registerAdapter({
        harnessId: 'claude-code',
        start: () => {
          const ended = Promise.withResolvers<HarnessAdapterRunResult>()
          return Promise.resolve({
            result: ended.promise,
            interrupt: () => { ended.resolve({ output: '', stopReason: 'aborted' }) },
            dispose: () => Promise.resolve(),
          })
        },
      })
      const other = conversation()
      const working = before.harnessScheduler.dispatch(
        { prompt: 'count', preferredHarness: stop ? 'claude-code' : 'codex' }, { parent: other.agent, awaitsResult: true },
      )
      await vi.waitFor(() => { expect(before.harnessScheduler.getRun(working.runId)?.status).toBe('running') })
      if (stop) await before.fiber.dispose()
      const after = await host(directory)
      await connect(after, () => undefined)
      expect((await turn(after, other.agent)).messages.map(text)).toEqual([expect.stringContaining('interrupted by a restart')])
    }
  })
})
