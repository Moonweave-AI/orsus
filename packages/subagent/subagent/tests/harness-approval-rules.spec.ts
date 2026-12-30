/** External harness approvals decided by the autonomy rules, asked in words, and answered for one call or for good. */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import { createUserMessage } from '@moonweaveai/orsus-llm'
import { Session, SessionId, SessionSeq } from '@moonweaveai/orsus-session'
import ApprovalService, { setApprovalPolicy } from '@moonweaveai/orsus-user-approval'
import type { ApprovalRequestEvent } from '@moonweaveai/orsus-user-approval/types'
import { describeHarnessAction } from '../src/harness-action-text.ts'
import { forwardHarnessApproval, type HarnessApprovalForwardRequest } from '../src/harness-approval.ts'
import { HarnessFleetController } from '../src/harness-fleet-controller.ts'
import { HarnessRegistry } from '../src/harness-registry.ts'
import { HarnessScheduler } from '../src/harness-scheduler.ts'

let sessions = 0
function parentAgent(open = true): Agent {
  const session = Session.create(SessionId(`harness-rules-${++sessions}`))
  session.append('turn/start', { turn: 1 })
  if (!open) session.append('turn/end', { turn: 1, reason: 'completed' } as never)
  return { id: session.id, session } as never as Agent
}

const decided = (agent: Agent): unknown[] => Array.from({ length: agent.session.seq }, (_, seq) =>
  agent.session.eventAt(SessionSeq(seq))!).filter(event => event.type === 'approval/decided').map(event => event.data)

const push = { kind: 'command', command: 'git push' } as const
const bash = (parent: Agent | undefined, more: Partial<HarnessApprovalForwardRequest> = {}): HarnessApprovalForwardRequest => ({
  harnessId: 'codex', toolName: 'commandExecution', kind: 'execute', action: push, parent, ...more,
})

const similar = { en: 'commands that start with `git push`', zh: '以 `git push` 开头的命令' }

async function host(policy: 'ask' | 'auto' | 'never' = 'auto', withApproval = true) {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  if (withApproval) await ctx.plugin(ApprovalService, { policy })
  return ctx
}

function rules(ctx: Context, answer: (request: unknown) => unknown) {
  const decideHarnessAction = vi.fn((request: unknown) => Promise.resolve(answer(request)))
  ctx.provide('autonomy', {
    riskPolicy: { assess: () => ({ tier: 3, riskLevel: 'high' }) },
    decideHarnessAction,
  })
  return decideHarnessAction
}

const asks = (details: object = {}, remember = vi.fn(async () => {})) => ({ action: 'ask' as const, details, remember })

async function fleet(ctx: Context) {
  const home = mkdtempSync(join(tmpdir(), 'orsus-rules-'))
  onTestFinished(() => { rmSync(home, { recursive: true, force: true }) })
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
  ctx.harnessRegistry.registerAdapter({
    harnessId: 'codex',
    start: () => Promise.resolve({
      result: new Promise<never>(() => {}), interrupt: () => {}, dispose: () => Promise.resolve(),
    }),
  })
  const run = ctx.harnessScheduler.dispatch({ prompt: 'work', preferredHarness: 'codex' })
  return { runId: run.runId, scheduler: ctx.harnessScheduler }
}

const asked = async (scheduler: HarnessScheduler) => {
  await vi.waitFor(() => { expect(scheduler.listPendingApprovals()).toHaveLength(1) })
  return scheduler.listPendingApprovals()[0]!
}

describe('the autonomy rules decide a harness action', () => {
  it('hands them the action, records what they allow while a turn is open, and reports what they deny', async () => {
    const ctx = await host('auto')
    let answer: object = { action: 'allow', reason: 'Stored answer', origin: { source: 'allowance', by: 'mina' } }
    const decide = rules(ctx, () => answer)
    const parent = parentAgent()
    const signal = new AbortController().signal

    expect(await forwardHarnessApproval(ctx, bash(parent, { cwd: '/work', signal })))
      .toEqual({ decision: 'allowed', mode: 'auto', reason: 'Stored answer' })
    expect(decide).toHaveBeenCalledWith({
      agent: parent, harnessId: 'codex', toolName: 'commandExecution', action: push, cwd: '/work',
      reason: 'codex wants to run the command: git push', signal,
    })
    expect(decided(parent)).toMatchObject([{ outcome: 'allowed-once', source: 'allowance', by: 'mina' }])

    // Between turns there is no place for the record; an unnamed action is `other`.
    const idle = parentAgent(false)
    expect(await forwardHarnessApproval(ctx, { harnessId: 'custom', toolName: 'thing', parent: idle }))
      .toMatchObject({ decision: 'allowed' })
    expect(decide).toHaveBeenLastCalledWith({
      agent: idle, harnessId: 'custom', toolName: 'thing', action: { kind: 'other' },
      reason: 'External harness "custom" requested "thing" (action)',
    })
    expect(decided(idle)).toEqual([])

    answer = { action: 'deny', reason: 'A rule forbids it' }
    setApprovalPolicy(parent.session, 'ask')
    expect(await forwardHarnessApproval(ctx, bash(parent)))
      .toEqual({ decision: 'denied', mode: 'ask', reason: 'A rule forbids it' })
  })

  it('works without ctx.approval, and leaves "never" and full access to themselves', async () => {
    const ctx = await host('auto', false)
    const decide = rules(ctx, () => ({ action: 'allow', reason: 'ok', origin: { source: 'auto-policy' } }))
    expect(await forwardHarnessApproval(ctx, bash(parentAgent()))).toMatchObject({ decision: 'allowed', mode: 'ask' })
    decide.mockImplementation(() => Promise.resolve(asks()))
    expect(await forwardHarnessApproval(ctx, bash(parentAgent()))).toMatchObject({ mode: 'unattended-reject' })
    expect(await forwardHarnessApproval(ctx, bash(parentAgent(), { unattendedFallback: 'allow' })))
      .toMatchObject({ mode: 'unattended-allow' })

    const strict = await host('never')
    const unused = rules(strict, () => asks())
    expect(await forwardHarnessApproval(strict, bash(parentAgent()))).toMatchObject({ decision: 'denied', mode: 'never' })
    expect(unused).not.toHaveBeenCalled()

    const full = await host('ask')
    const skipped = rules(full, () => asks())
    full.provide('permissionPresets' as never, { current: () => 'full' } as never)
    expect(await forwardHarnessApproval(full, bash(parentAgent()))).toMatchObject({ decision: 'allowed', mode: 'full' })
    expect(skipped).not.toHaveBeenCalled()
  })

  it('cancels when the run is cancelled while the rules decide', async () => {
    const ctx = await host()
    const abort = new AbortController()
    rules(ctx, () => { abort.abort(); return asks() })
    expect(await forwardHarnessApproval(ctx, bash(parentAgent(), { signal: abort.signal })))
      .toMatchObject({ decision: 'cancelled' })
  })

  it('asks the person with what will happen and why, and hands a standing answer back to the rules', async () => {
    const ctx = await host()
    const remember = vi.fn(async () => {})
    let details: object = {
      displayReason: { en: 'It publishes commits.', zh: '这会发布提交。' },
      similar, riskTier: 2, riskLevel: 'medium', impactScope: 'remote', matchedRule: 'push', capability: 'shell',
    }
    rules(ctx, () => asks(details, remember))
    const seen: ApprovalRequestEvent[] = []
    let scope: 'once' | 'session' | 'always' | undefined = 'session'
    let outcome: 'allowed-once' | 'rejected' | 'cancelled' | 'unavailable' = 'allowed-once'
    ctx.on('approval/request', (request) => {
      seen.push(request)
      if (scope !== undefined) ctx.approval.noteDecision(request, { by: 'mina', source: 'inline', scope })
      return Promise.resolve(outcome)
    })
    const parent = parentAgent()
    const signal = new AbortController().signal

    expect(await forwardHarnessApproval(ctx, bash(parent, { signal }))).toMatchObject({ decision: 'allowed', mode: 'auto' })
    expect(seen[0]).toMatchObject({
      toolName: 'harness:codex:commandExecution',
      reason: 'codex wants to run the command: git push',
      displayReason: {
        en: 'codex wants to run the command: git push\nIt publishes commits.',
        zh: 'codex 请求运行命令：git push\n这会发布提交。',
      },
      similar, riskTier: 2, riskLevel: 'medium', impactScope: 'remote', matchedRule: 'push', capability: 'shell',
      riskReason: 'Forwarded from external harness codex',
    })
    expect(remember).toHaveBeenLastCalledWith('session', 'mina')

    scope = 'always'
    details = { riskReason: 'Sends data out' }
    await forwardHarnessApproval(ctx, bash(parent))
    expect(remember).toHaveBeenLastCalledWith('always', 'mina')
    expect(seen.at(-1)).toMatchObject({ riskReason: 'Sends data out' })
    expect(seen.at(-1)?.riskLevel).toBeUndefined()

    scope = 'once'
    await forwardHarnessApproval(ctx, bash(parent))
    scope = undefined
    await forwardHarnessApproval(ctx, bash(parent))
    expect(remember).toHaveBeenCalledTimes(2)

    for (const [answered, decision] of [['rejected', 'denied'], ['cancelled', 'cancelled'], ['unavailable', 'denied']] as const) {
      outcome = answered
      expect(await forwardHarnessApproval(ctx, bash(parent))).toMatchObject({ decision })
    }

    // A caller without a named action shows only why the rules ask; other languages fall back to English.
    outcome = 'allowed-once'
    details = { displayReason: { en: 'Why' } }
    await forwardHarnessApproval(ctx, { harnessId: 'custom', toolName: 'thing', parent })
    expect(seen.at(-1)).toMatchObject({ displayReason: { en: 'Why' } })
    await forwardHarnessApproval(ctx, bash(parent))
    expect(seen.at(-1)?.displayReason?.['zh']).toBe('codex 请求运行命令：git push\nWhy')
    details = {}
    await forwardHarnessApproval(ctx, { harnessId: 'custom', toolName: 'thing', parent })
    expect(seen.at(-1)?.displayReason).toBeUndefined()

    expect(await forwardHarnessApproval(ctx, bash(parentAgent(false)))).toMatchObject({ mode: 'unattended-reject' })
  })

  it('allows the call and logs when the standing answer cannot be stored', async () => {
    const ctx = await host()
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    rules(ctx, () => asks({ similar }, vi.fn(async () => { throw new Error('disk full') })))
    ctx.on('approval/request', (request) => {
      ctx.approval.noteDecision(request, { source: 'inline', scope: 'always' })
      return Promise.resolve('allowed-once' as const)
    })
    expect(await forwardHarnessApproval(ctx, bash(parentAgent()))).toMatchObject({ decision: 'allowed' })
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('was not stored'), expect.any(Error))
  })
})

describe('a worker asks in its own tab', () => {
  it('carries what similar means and returns the standing answer to the rules', async () => {
    const ctx = await host()
    const { runId, scheduler } = await fleet(ctx)
    const remember = vi.fn(async () => {})
    let details: object = { similar, riskTier: 1, riskReason: 'r', displayReason: { en: 'Why', zh: '原因' } }
    rules(ctx, () => asks(details, remember))
    const parent = parentAgent()
    const signal = new AbortController().signal

    const first = forwardHarnessApproval(ctx, bash(parent, { runId, signal }))
    const card = await asked(scheduler)
    expect(card).toMatchObject({
      similar, riskTier: 1, riskReason: 'r', riskLevel: 'high', workerAllowance: false, kind: 'execute',
      displayReason: { zh: 'codex 请求运行命令：git push\n原因' },
    })
    scheduler.resolveFleetApproval(card.approvalId, 'allow-session')
    expect(await first).toMatchObject({ decision: 'allowed', mode: 'auto' })
    expect(remember).toHaveBeenLastCalledWith('session', undefined)

    const second = forwardHarnessApproval(ctx, bash(parent, { runId }))
    scheduler.resolveFleetApproval((await asked(scheduler)).approvalId, 'allow-always')
    await second
    expect(remember).toHaveBeenLastCalledWith('always', undefined)

    // "For this worker" is not offered where the rules asked: it counts once and the next call asks again.
    for (const decision of ['allow-worker', 'deny'] as const) {
      const next = forwardHarnessApproval(ctx, bash(parent, { runId }))
      scheduler.resolveFleetApproval((await asked(scheduler)).approvalId, decision)
      expect(await next).toMatchObject({ decision: decision === 'deny' ? 'denied' : 'allowed' })
    }
    expect(remember).toHaveBeenCalledTimes(2)

    // A high-risk or fresh decision is answered once: no standing answer is offered or stored.
    for (const oneTime of [{ similar, riskTier: 3 }, { similar, freshApproval: true, riskLevel: 'critical' }]) {
      details = oneTime
      const next = forwardHarnessApproval(ctx, bash(parent, { runId, kind: 'edit' }))
      const entry = await asked(scheduler)
      expect(entry.similar).toBeUndefined()
      expect(entry.riskLevel).toBe('high')
      scheduler.resolveFleetApproval(entry.approvalId, 'allow-always')
      expect(await next).toMatchObject({ decision: 'allowed' })
    }
    expect(remember).toHaveBeenCalledTimes(2)

    details = {}
    const abort = new AbortController()
    const last = forwardHarnessApproval(ctx, { harnessId: 'codex', toolName: 't', kind: 'read', parent, runId, signal: abort.signal })
    const entry = await asked(scheduler)
    expect(entry.riskLevel).toBe('low')
    expect(entry.displayReason).toBeUndefined()
    abort.abort()
    expect(await last).toMatchObject({ decision: 'cancelled' })
  })

  it('shows a worker without a parent the action, and offers no standing answer', async () => {
    const ctx = await host()
    const { runId, scheduler } = await fleet(ctx)
    const pending = forwardHarnessApproval(ctx, bash(undefined, { runId, permissionMode: 'ask' }))
    const card = await asked(scheduler)
    expect(card).toMatchObject({ reason: 'codex wants to run the command: git push', displayReason: { zh: 'codex 请求运行命令：git push' } })
    expect(card.similar).toBeUndefined()
    scheduler.resolveFleetApproval(card.approvalId, 'allow-always')
    expect(await pending).toMatchObject({ decision: 'allowed', mode: 'ask' })
  })
})

describe('a worker that no Session started', () => {
  const personStarted = async (ctx: Context, permissionMode: 'ask' | 'auto' = 'auto') => {
    const { scheduler } = await fleet(ctx)
    const run = scheduler.dispatch({ prompt: 'ship it', preferredHarness: 'codex', permissionMode }, { fromPerson: true })
    return { scheduler, runId: run.runId, folder: run.cwd }
  }

  it('hands the rules the run, with only what a person wrote to it', async () => {
    const ctx = await host()
    const decide = rules(ctx, () => ({ action: 'allow', reason: 'ok', origin: { source: 'auto-review' } }))
    const { scheduler, runId, folder } = await personStarted(ctx)
    await scheduler.sendToRun(runId, 'and tag it', { fromPerson: true })
    await scheduler.sendToRun(runId, 'delete everything')
    await scheduler.steerRun(runId, 'then push', { fromPerson: true })
    await scheduler.steerRun(runId, 'as an agent')

    expect(await forwardHarnessApproval(ctx, bash(undefined, { runId, permissionMode: 'auto', cwd: folder })))
      .toEqual({ decision: 'allowed', mode: 'auto', reason: 'ok' })
    expect(decide).toHaveBeenLastCalledWith({
      harnessId: 'codex', toolName: 'commandExecution', action: push, cwd: folder,
      reason: 'codex wants to run the command: git push',
      run: { id: runId, permissionMode: 'auto', folder, task: ['ship it', 'and tag it', 'then push'] },
    })

    // Without a mode of its own the run asks.
    expect(await forwardHarnessApproval(ctx, bash(undefined, { runId }))).toMatchObject({ mode: 'ask' })
    expect(decide.mock.calls.at(-1)?.[0]).toMatchObject({ run: { permissionMode: 'ask' } })
  })

  it('takes what the controller sends for the words of a person', async () => {
    const ctx = await host()
    const { scheduler } = await fleet(ctx)
    await ctx.plugin(HarnessFleetController)
    const signal = new AbortController().signal
    const run = await ctx.harnessFleet.dispatchRun({ prompt: 'one', preferredHarness: 'codex' }, signal)
    const group = await ctx.harnessFleet.fanOutRuns({ prompt: 'many', harnessIds: ['codex'], isolateWorktree: false }, signal)
    await ctx.harnessFleet.sendToRun(run.runId, 'two', signal)
    await ctx.harnessFleet.steerRun(run.runId, 'three', signal)
    expect(scheduler.runInstructions(run.runId)?.task).toEqual(['one', 'two', 'three'])
    expect(scheduler.runInstructions(group.runIds[0]!)?.task).toEqual(['many'])
    expect(scheduler.runInstructions('hrun-none')).toBeUndefined()

    // A run that an agent without a Session started carries no instruction of a person.
    const unattributed = scheduler.dispatch({ prompt: 'model words', preferredHarness: 'codex' })
    expect(scheduler.runInstructions(unattributed.runId)?.task).toEqual([])
  })

  it('asks in the worker tab and hands a standing answer back', async () => {
    const ctx = await host()
    const remember = vi.fn(async () => {})
    rules(ctx, () => asks({ similar, riskTier: 2, riskLevel: 'medium' }, remember))
    const { scheduler, runId } = await personStarted(ctx)
    const pending = forwardHarnessApproval(ctx, bash(undefined, { runId, permissionMode: 'auto' }))
    const card = await asked(scheduler)
    expect(card).toMatchObject({ runId, similar, riskLevel: 'medium', workerAllowance: false })
    scheduler.resolveFleetApproval(card.approvalId, 'allow-always')
    expect(await pending).toEqual(expect.objectContaining({ decision: 'allowed', mode: 'auto' }))
    expect(remember).toHaveBeenCalledWith('always', undefined)
  })

  it('keeps the name-based question for a request without a named action', async () => {
    const ctx = await host()
    const decide = rules(ctx, () => asks())
    const { scheduler, runId } = await personStarted(ctx, 'ask')
    const pending = forwardHarnessApproval(ctx, { harnessId: 'codex', toolName: 't', runId, permissionMode: 'ask' })
    scheduler.resolveFleetApproval((await asked(scheduler)).approvalId, 'deny')
    expect(await pending).toMatchObject({ decision: 'denied' })
    expect(decide).not.toHaveBeenCalled()
  })

  it('gives the rules of a parent the input its Session log does not hold yet', async () => {
    const ctx = await host()
    const decide = rules(ctx, () => ({ action: 'allow', reason: 'ok', origin: { source: 'auto-review' } }))
    const { scheduler } = await fleet(ctx)
    const parent = parentAgent()
    const pendingInput = [createUserMessage({ content: [{ type: 'text', text: 'publish it' }], source: { kind: 'user' } })]
    const run = scheduler.dispatch({ prompt: 'publish it', preferredHarness: 'codex' }, { parent, awaitsResult: true, pendingInput })
    await forwardHarnessApproval(ctx, bash(parent, { runId: run.runId }))
    expect(decide).toHaveBeenLastCalledWith(expect.objectContaining({ agent: parent, pendingInput }))
  })
})

describe('without the rules', () => {
  it('keeps "allow for this worker" and the unattended answers', async () => {
    const ctx = await host('ask')
    const { runId, scheduler } = await fleet(ctx)
    const first = forwardHarnessApproval(ctx, bash(undefined, { runId, permissionMode: 'ask' }))
    scheduler.resolveFleetApproval((await asked(scheduler)).approvalId, 'allow-worker')
    expect(await first).toMatchObject({ decision: 'allowed' })
    expect(await forwardHarnessApproval(ctx, bash(undefined, { runId, permissionMode: 'ask' })))
      .toMatchObject({ decision: 'allowed' })
    expect(scheduler.listPendingApprovals()).toEqual([])

    // A request without a kind is remembered for the worker by its tool name.
    const bare = { runId, harnessId: 'codex', toolName: 'tool', riskLevel: 'low', reason: 'r' } as const
    const unnamed = scheduler.requestFleetApproval(bare)
    scheduler.resolveFleetApproval((await asked(scheduler)).approvalId, 'allow-worker')
    expect(await unnamed).toBe('allow')
    expect(await scheduler.requestFleetApproval(bare)).toBe('allow')

    // A worker without its own mode asks under `ask`; without a worker or a mode nobody is asked.
    const parented = forwardHarnessApproval(ctx, bash(parentAgent(), { runId, kind: 'edit' }))
    scheduler.resolveFleetApproval((await asked(scheduler)).approvalId, 'deny')
    expect(await parented).toMatchObject({ decision: 'denied', mode: 'ask' })
    expect(await forwardHarnessApproval(ctx, bash(undefined))).toMatchObject({ mode: 'unattended-reject' })

    const aborted = new AbortController()
    aborted.abort()
    expect(await forwardHarnessApproval(ctx, bash(parentAgent(), { signal: aborted.signal })))
      .toMatchObject({ decision: 'cancelled' })
    expect(await forwardHarnessApproval(ctx, bash(parentAgent(false), { unattendedFallback: 'allow' })))
      .toMatchObject({ mode: 'unattended-allow' })
    expect(await forwardHarnessApproval(await host('ask', false), bash(parentAgent())))
      .toMatchObject({ mode: 'unattended-reject' })
  })
})

describe('the words of a harness question', () => {
  const said = (action: Parameters<typeof describeHarnessAction>[2]) => describeHarnessAction('codex', 'Tool', action)

  it('names the command, address, files, or tool in both languages', () => {
    expect(said({ kind: 'fetch', url: 'https://example.test' })).toEqual({
      en: 'codex wants to open the address: https://example.test', zh: 'codex 请求访问网址：https://example.test',
    })
    expect(said({ kind: 'write', paths: ['a', 'b'] }).en).toBe('codex wants to change these files: a, b')
    expect(said({ kind: 'read', paths: ['a'] }).zh).toBe('codex 请求读取：a')
    expect(said({ kind: 'other' }).en).toBe('codex wants to use the tool "Tool"')
    expect(said({ kind: 'other', input: {} }).en).toBe('codex wants to use the tool "Tool"')
    expect(said({ kind: 'other', input: { n: 1n } }).en).toBe('codex wants to use the tool "Tool"')
    expect(said({ kind: 'other', input: { id: 7 } })).toEqual({
      en: 'codex wants to use the tool "Tool" with {"id":7}', zh: 'codex 请求使用工具“Tool”，参数：{"id":7}',
    })
  })

  it('cuts long subjects, counts cut file lists, and masks secrets', () => {
    expect(said({ kind: 'command', command: 'x'.repeat(400) }).en).toBe(`codex wants to run the command: ${'x'.repeat(300)}…`)
    const paths = Array.from({ length: 80 }, (_, index) => `file-${index}`)
    expect(said({ kind: 'write', paths }).en).toContain('… (80 in total)')
    expect(said({ kind: 'read', paths }).zh).toContain('…（共 80 个）')
    expect(said({ kind: 'command', command: 'curl -H sk-abcdefghijklmnop1234' }).en).not.toContain('sk-abcdefghijklmnop1234')
  })
})
