/** A worker's model, its permission to read the conversation, and what it is then given. */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import { createUserMessage, type Message } from '@moonweaveai/orsus-llm'
import { connectHarnessConversations } from '../src/harness-conversation.ts'
import { isModelRefusal } from '../src/harness-model.ts'
import { HarnessRegistry, type HarnessAdapterRunResult, type HarnessExecutionRequest } from '../src/harness-registry.ts'
import { HarnessScheduler } from '../src/harness-scheduler.ts'
import { hideSecrets, readableConversation } from '../src/harness-share.ts'
import type { HarnessDescriptor, HarnessRunEvent } from '../src/harness-types.ts'
import { loggedWorkerResults } from './logged-worker-results.ts'

const said = (text: string): Message => createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } })
const answered = { role: 'assistant', content: [{ type: 'thinking', thinking: 'hidden thought' }, { type: 'text', text: 'Done.' }] } as never as Message
const toolResult = { role: 'tool', content: [{ type: 'text', text: 'tool output with token=abcdefgh' }] } as never as Message

describe('what a worker may read', () => {
  it('keeps what people and the agent said, without tools, reasoning, system text or secrets', () => {
    const context = createUserMessage({ content: [{ type: 'text', text: 'system text' }], source: { kind: 'cli-worker' } as never })
    const shared = readableConversation([said('use key sk-abcdefghijklmnop1234 and 密码：hunter22'), context, answered, toolResult], 1_000)
    expect(shared).toEqual({ text: 'Person: use key [hidden] and 密码：[hidden]\n\nAgent: Done.', messages: 2 })
    expect(hideSecrets('https://li:pw123456@host/x')).toBe('https://[hidden]@host/x')
  })

  it('keeps the newest end within the limit', () => {
    const shared = readableConversation([said('a'.repeat(100)), said('newest')], 40)
    expect(shared?.text.endsWith('Person: newest')).toBe(true)
    expect(shared?.text.length).toBeLessThan(45)
  })
})

describe('a worker’s model and permission', () => {
  async function fleet(outcome: (request: HarnessExecutionRequest) => HarnessAdapterRunResult) {
    const home = mkdtempSync(join(tmpdir(), 'orsus-worker-'))
    onTestFinished(() => { rmSync(home, { recursive: true, force: true }) })
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    await ctx.plugin(HarnessRegistry, {
      persistencePath: join(home, 'harnesses.json'),
      probeDeps: {
        env: { ORSUS_HOME: home },
        homeDir: home,
        resolveBinary: (cmd: string) => Promise.resolve(cmd === 'codex' ? '/usr/local/bin/codex' : undefined),
        execCommand: () => Promise.resolve({ exitCode: 0, stdout: '0.180.0', stderr: '' }),
      },
    })
    await ctx.harnessRegistry.probeHarness('codex')
    await ctx.plugin(HarnessScheduler, { orsusHome: home, defaultCwd: home })
    const requests: HarnessExecutionRequest[] = []
    ctx.harnessRegistry.registerAdapter({
      harnessId: 'codex',
      start: (request) => {
        requests.push(request)
        return Promise.resolve({ result: Promise.resolve(outcome(request)), interrupt: () => {}, dispose: () => Promise.resolve() })
      },
    })
    const parent = { id: 'parent', session: { deriveMessages: () => [said('the tax rules are in rules.md')] } } as never as Agent
    return { ctx, requests, parent }
  }

  it('hands the chosen model to the CLI, reports a refused one and repeats the turn with the default', async () => {
    const { ctx, requests } = await fleet(request => request.descriptor.model === undefined
      ? { output: 'ok', stopReason: 'completed' }
      : { output: '', stopReason: 'error', diagnostic: `The model ${request.descriptor.model} does not exist` })
    await ctx.harnessRegistry.updateSettings('codex', { model: 'nope-1' })
    const first = ctx.harnessScheduler.dispatch({ prompt: 'count', preferredHarness: 'codex' })
    const failed = await ctx.harnessScheduler.waitForRun(first.runId)
    expect(failed).toMatchObject({ status: 'failed', modelRefused: true, requestedModel: 'nope-1' })
    expect(failed.diagnostic).toBe('Codex does not accept the model "nope-1".')
    await ctx.harnessScheduler.setRunModel(first.runId, null)
    expect(await ctx.harnessScheduler.waitForRun(first.runId)).toMatchObject({ status: 'completed', output: 'ok' })
    expect(requests.map(request => request.descriptor.model)).toEqual(['nope-1', undefined])
    expect(ctx.harnessRegistry.getHarness('codex')?.model).toBeUndefined()
  })

  it('gives the conversation only after the member allowed it, and records that', async () => {
    const { ctx, requests, parent } = await fleet(() => ({ output: 'ok', stopReason: 'completed' }))
    const run = ctx.harnessScheduler.dispatch({ prompt: 'check', preferredHarness: 'codex' }, { parent })
    await ctx.harnessScheduler.waitForRun(run.runId)
    expect(requests[0]?.prompt).toBe('check')
    ctx.harnessScheduler.setConversationAccess(run.runId, true)
    await ctx.harnessScheduler.sendToRun(run.runId, 'again')
    await ctx.harnessScheduler.waitForRun(run.runId)
    expect(requests[1]?.prompt).toContain('Person: the tax rules are in rules.md')
    expect(ctx.harnessScheduler.transcript(run.runId).filter(item => item.kind === 'read')).toHaveLength(1)
    await ctx.harnessRegistry.updateSettings('codex', { readConversation: true })
    const next = ctx.harnessScheduler.dispatch({ prompt: 'more', preferredHarness: 'codex' }, { parent })
    await ctx.harnessScheduler.waitForRun(next.runId)
    expect(requests[2]?.prompt).toContain('<conversation>')
  })

  it('keeps a stopped worker’s late end from overwriting its next turn', async () => {
    const { ctx } = await fleet(() => ({ output: 'ok', stopReason: 'completed' }))
    const turns: PromiseWithResolvers<HarnessAdapterRunResult>[] = []
    ctx.harnessRegistry.registerAdapter({
      harnessId: 'codex',
      start: () => {
        const turn = Promise.withResolvers<HarnessAdapterRunResult>()
        turns.push(turn)
        return Promise.resolve({ result: turn.promise, interrupt: () => {}, dispose: () => Promise.resolve() })
      },
    })
    const run = ctx.harnessScheduler.dispatch({ prompt: 'count', preferredHarness: 'codex' })
    await vi.waitFor(() => { expect(turns).toHaveLength(1) })
    await ctx.harnessScheduler.cancelRun(run.runId)
    const sent = ctx.harnessScheduler.sendToRun(run.runId, 'again')
    turns[0]?.resolve({ output: '', stopReason: 'aborted' })
    await sent
    await vi.waitFor(() => { expect(turns).toHaveLength(2) })
    turns[1]?.resolve({ output: 'ok', stopReason: 'completed' })
    expect(await ctx.harnessScheduler.waitForRun(run.runId)).toMatchObject({ status: 'completed' })
  })

  it('does not report a settled worker again when the member changes a choice', async () => {
    const { ctx, parent } = await fleet(() => ({ output: 'ok', stopReason: 'completed' }))
    const run = ctx.harnessScheduler.dispatch({ prompt: 'count', preferredHarness: 'codex' }, { parent })
    await ctx.harnessScheduler.waitForRun(run.runId)
    const events: HarnessRunEvent[] = []
    onTestFinished(ctx.harnessScheduler.onEvent((event) => { events.push(event) }))
    ctx.harnessScheduler.setConversationAccess(run.runId, true)
    await ctx.harnessScheduler.setRunModel(run.runId, 'm2')
    expect(events.map(event => event.kind === 'status' && event.settingsOnly)).toEqual([true, true])
  })

  it('asks as the member chose when an agent fans out', async () => {
    const { ctx, requests } = await fleet(() => ({ output: 'ok', stopReason: 'completed' }))
    await ctx.harnessRegistry.updateSettings('codex', { permissionMode: 'ask' })
    const group = ctx.harnessScheduler.fanOut({ prompt: 'count', harnessIds: ['codex'], isolateWorktree: false })
    await ctx.harnessScheduler.waitForRun(group.runIds[0] as string)
    expect(requests[0]?.permissionMode).toBe('ask')
  })

  it('drops the question of a CLI that ended while asking', async () => {
    const { ctx } = await fleet(() => ({ output: '', stopReason: 'error', diagnostic: 'crashed' }))
    let asked: Promise<string> | undefined
    ctx.harnessRegistry.registerAdapter({
      harnessId: 'codex',
      start: (request) => {
        asked = ctx.harnessScheduler.requestFleetApproval({
          runId: request.runId, harnessId: 'codex', toolName: 'shell', riskLevel: 'high', reason: 'run',
        })
        return Promise.resolve({
          result: Promise.resolve({ output: '', stopReason: 'error' as const }), interrupt: () => {}, dispose: () => Promise.resolve(),
        })
      },
    })
    const run = ctx.harnessScheduler.dispatch({ prompt: 'count', preferredHarness: 'codex' })
    await ctx.harnessScheduler.waitForRun(run.runId)
    expect(await asked).toBe('cancelled')
    expect(ctx.harnessScheduler.listPendingApprovals()).toEqual([])
  })

  it('wakes a working agent with the result, and tells a person’s turn when a mentioned CLI cannot take work', async () => {
    const { ctx } = await fleet(() => ({ output: 'ok', stopReason: 'completed' }))
    const steered: unknown[] = []
    const parent = {
      id: 'parent', status: 'streaming', inbox: { nextStep: steered, nextTurn: [] },
      session: { deriveMessages: () => [], loggedEvents: () => [] },
      steer: (message: unknown) => { steered.push(message) },
    } as never as Agent
    ctx.provide('agents', { get: () => parent } as never)
    ctx.provide('workingDirectory', { get: () => tmpdir(), location: () => ({ kind: 'host' }), ensure: () => Promise.resolve(tmpdir()) } as never)
    ctx.provide('sessionProjections', loggedWorkerResults as never)
    connectHarnessConversations(ctx)
    await ctx.fiber.await()
    const run = ctx.harnessScheduler.dispatch({ prompt: 'count', preferredHarness: 'codex' }, { parent })
    await ctx.harnessScheduler.waitForRun(run.runId)
    expect(steered).toHaveLength(1)

    vi.spyOn(ctx.harnessRegistry, 'probeHarness').mockResolvedValue(
      { ...ctx.harnessRegistry.getHarness('codex') as HarnessDescriptor, installed: true, enabled: true, health: 'degraded' })
    vi.spyOn(ctx.harnessScheduler, 'dispatch').mockImplementation(() => { throw new Error('codex is degraded') })
    const message = said('@Codex count the files')
    const decision = await ctx.waterfall(
      'agent/pre-step',
      { agent: parent, messages: [message], signal: new AbortController().signal } as never,
      (() => Promise.resolve({ kind: 'enter', messages: [message] })) as never,
    ) as { messages: Message[] }
    expect(JSON.stringify(decision.messages[1])).toContain('codex is degraded')
  })

  it('recognises a refused model and nothing else', () => {
    expect(isModelRefusal("There's an issue with the selected model (x).")).toBe(true)
    expect(isModelRefusal('model_not_found')).toBe(true)
    expect(isModelRefusal('rate limit exceeded')).toBe(false)
  })

  it('deduplicates Windows workspace paths differing in drive case or trailing backslash and skips Windows system roots', async () => {
    const { ctx } = await fleet(() => ({ output: 'ok', stopReason: 'completed' }))
    ctx.provide('workspaceRegistry' as never, {
      list: () => [
        { id: 'sys', title: 'System32', path: 'C:\\Windows\\System32' },
        { id: 'root', title: 'DriveRoot', path: 'C:\\' },
        { id: 'proj-a', title: 'Tax App', path: 'C:\\Users\\li\\TaxApp' },
        { id: 'proj-b', title: 'Duplicate', path: 'c:\\Users\\li\\TaxApp\\' },
      ],
    } as never)
    const snap = ctx.harnessScheduler.getSnapshot()
    const paths = (snap.workspaces ?? []).map(ws => ws.cwd)
    expect(paths).toContain('C:\\Users\\li\\TaxApp')
    expect(paths).not.toContain('c:\\Users\\li\\TaxApp\\')
    expect(paths).not.toContain('C:\\')
    expect(paths).not.toContain('C:\\Windows\\System32')
    const run = ctx.harnessScheduler.dispatch({ prompt: 'count', preferredHarness: 'codex', cwd: 'c:\\Users\\li\\TaxApp\\' })
    await ctx.harnessScheduler.waitForRun(run.runId)
    expect(run.workspaceLabel).toBe('Tax App')
  })
})
