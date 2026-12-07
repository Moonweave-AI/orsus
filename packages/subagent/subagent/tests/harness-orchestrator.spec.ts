import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import { Session, SessionId } from '@moonweaveai/orsus-session'
import ApprovalService, { setApprovalPolicy } from '@moonweaveai/orsus-user-approval'
import {
  classifyHarnessApprovalRisk,
  forwardHarnessApproval,
  HARNESS_FAMILIES,
  HarnessFleetController,
  HarnessRegistry,
  HarnessScheduler,
  parseCliVersion,
  type HarnessDiffSummary,
  type HarnessExecutionAdapter,
  type HarnessExecutionHandle,
  type HarnessProbeDeps,
  type HarnessRunEvent,
  type HarnessWorktreePool,
  type ProvisionedHarnessWorktree,
} from '@moonweaveai/orsus-subagent'

function makeAgentWithOpenTurn(sessionId = 'harness-approval-parent'): Agent {
  const session = Session.create(SessionId(sessionId))
  session.append('turn/start', { turn: 1 })
  return {
    id: session.id,
    session,
    ctx: new Context(),
    inject: vi.fn(),
  } as never
}

function makeProbeDeps(overrides: Partial<HarnessProbeDeps> = {}): HarnessProbeDeps {
  const binaries: Record<string, string | undefined> = {
    claude: '/usr/local/bin/claude',
    codex: '/usr/local/bin/codex',
    opencode: '/usr/local/bin/opencode',
    agy: undefined,
    gemini: '/usr/local/bin/gemini',
    'my-acp': '/opt/bin/my-acp',
  }
  const versions: Record<string, string> = {
    '/usr/local/bin/claude': 'claude 2.1.4 (Claude Code)',
    '/usr/local/bin/codex': 'codex-cli 0.153.4',
    '/usr/local/bin/opencode': 'opencode v0.9.1',
    '/usr/local/bin/gemini': 'gemini 1.4.0',
    '/opt/bin/my-acp': 'my-acp 3.0.0',
  }
  return {
    resolveBinary: cmd => Promise.resolve(binaries[cmd]),
    execCommand: (cmd, args) => {
      if (args.includes('--version')) {
        return Promise.resolve({ exitCode: 0, stdout: versions[cmd] ?? '1.0.0', stderr: '' })
      }
      if (cmd.endsWith('codex') && args[0] === 'login') {
        return Promise.resolve({ exitCode: 1, stdout: '', stderr: 'Not logged in' })
      }
      return Promise.resolve({ exitCode: 0, stdout: 'Authenticated', stderr: '' })
    },
    env: {
      ANTHROPIC_API_KEY: 'sk-ant-super-secret-value',
      GEMINI_API_KEY: 'gem-secret-key',
      MY_ACP_TOKEN: 'custom-secret',
    },
    fileExists: () => false,
    now: () => 1_700_000_000_000,
    ...overrides,
  }
}

describe('HarnessRegistry discovery, probing, and custom persistence', () => {
  it('registers all canonical harness families, probes versions/auth safely, and persists custom ACP harnesses', async () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'orsus-harness-reg-'))
    onTestFinished(() => { rmSync(tempDir, { recursive: true, force: true }) })
    const persistFile = join(tempDir, 'harnesses.json')

    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    await ctx.plugin(HarnessRegistry, {
      probeDeps: makeProbeDeps(),
      persistencePath: persistFile,
    })

    const initial = ctx.harnessRegistry.listHarnesses()
    expect(initial.map(h => h.id)).toEqual([
      'orsus',
      'claude-code',
      'codex',
      'opencode',
      'antigravity',
      'gemini-cli',
    ])
    expect(HARNESS_FAMILIES).toHaveLength(7)

    const probed = await ctx.harnessRegistry.probeAll()
    const byId = new Map(probed.map(item => [item.id, item]))

    expect(byId.get('orsus')).toMatchObject({ health: 'ready', installed: true, family: 'orsus' })
    expect(byId.get('claude-code')).toMatchObject({
      health: 'ready',
      installed: true,
      version: '2.1.4',
      auth: { ready: true, method: 'env' },
    })
    // Redaction invariant: secret values never appear anywhere in descriptor output.
    expect(JSON.stringify(probed)).not.toContain('sk-ant-super-secret-value')
    expect(JSON.stringify(probed)).not.toContain('gem-secret-key')

    expect(byId.get('codex')).toMatchObject({
      health: 'unauthenticated',
      installed: true,
      version: '0.153.4',
      auth: { ready: false, method: 'none' },
    })
    expect(byId.get('antigravity')).toMatchObject({
      health: 'missing',
      installed: false,
    })
    expect(byId.get('gemini-cli')).toMatchObject({
      health: 'ready',
      installed: true,
      version: '1.4.0',
    })

    const custom = await ctx.harnessRegistry.registerCustomHarness({
      id: 'my-acp',
      displayName: 'My Custom ACP',
      protocol: 'acp',
      command: 'my-acp',
      args: ['acp', '--stdio'],
      authEnvVars: ['MY_ACP_TOKEN'],
      maxConcurrent: 3,
    })
    expect(custom).toMatchObject({
      id: 'my-acp',
      family: 'acp-custom',
      custom: true,
      health: 'ready',
      version: '3.0.0',
      maxSlots: 3,
    })

    // Reloading into a fresh HarnessRegistry restores persisted custom harnesses.
    const ctx2 = new Context()
    onTestFinished(() => ctx2.fiber.dispose())
    await ctx2.plugin(HarnessRegistry, {
      probeDeps: makeProbeDeps(),
      persistencePath: persistFile,
    })
    await ctx2.harnessRegistry.probeHarness('my-acp')
    expect(ctx2.harnessRegistry.getHarness('my-acp')).toMatchObject({
      id: 'my-acp',
      family: 'acp-custom',
      health: 'ready',
    })

    expect(await ctx2.harnessRegistry.unregisterCustomHarness('my-acp')).toBe(true)
    expect(ctx2.harnessRegistry.getHarness('my-acp')).toBeUndefined()
    await expect(ctx2.harnessRegistry.unregisterCustomHarness('orsus')).rejects.toThrow('built-in harness')
    expect(parseCliVersion('tool version 1.2.3-beta.4 (abc)')).toBe('1.2.3-beta.4')
  })
})

describe('forwardHarnessApproval unified approval seam', () => {
  it('enforces ask, auto, full-access, and never modes cleanly over ctx.approval', async () => {
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    await ctx.plugin(ApprovalService, { policy: 'ask' })

    const parent = makeAgentWithOpenTurn()

    // Ask mode without answerer fails closed.
    const failClosed = await forwardHarnessApproval(ctx, {
      harnessId: 'acp',
      toolName: 'bash',
      kind: 'execute',
      parent,
    })
    expect(failClosed.decision).toBe('denied')

    // Ask mode with mounted answerer forwards and honors decision.
    const answerer = vi.fn().mockResolvedValue('allowed-once')
    const disposeAnswerer = ctx.on('approval/request', req => answerer(req))
    const allowed = await forwardHarnessApproval(ctx, {
      harnessId: 'claude-code',
      toolName: 'edit_file',
      kind: 'edit',
      parent,
    })
    expect(allowed).toMatchObject({ decision: 'allowed', mode: 'ask' })
    expect(answerer).toHaveBeenCalledTimes(1)

    // Auto mode auto-approves low-risk read actions without invoking interactive answerer,
    // while escalating high-risk execute commands.
    setApprovalPolicy(parent.session, 'auto')
    answerer.mockClear()
    const autoRead = await forwardHarnessApproval(ctx, {
      harnessId: 'codex',
      toolName: 'read_file',
      kind: 'read',
      parent,
    })
    expect(autoRead).toMatchObject({ decision: 'allowed', mode: 'auto' })
    expect(answerer).not.toHaveBeenCalled()

    answerer.mockResolvedValueOnce('rejected')
    const autoExec = await forwardHarnessApproval(ctx, {
      harnessId: 'codex',
      toolName: 'rm_rf',
      kind: 'execute',
      parent,
    })
    expect(autoExec).toMatchObject({ decision: 'denied', mode: 'auto' })
    expect(answerer).toHaveBeenCalledTimes(1)

    // Never mode denies deterministically without prompting.
    setApprovalPolicy(parent.session, 'never')
    answerer.mockClear()
    const neverRes = await forwardHarnessApproval(ctx, {
      harnessId: 'acp',
      toolName: 'read_file',
      kind: 'read',
      parent,
    })
    expect(neverRes).toMatchObject({ decision: 'denied', mode: 'never' })
    expect(answerer).not.toHaveBeenCalled()

    // Full-access permission preset bypasses interactive prompts immediately.
    ctx.provide('permissionPresets' as never, { current: () => 'danger-full-access' } as never)
    const fullRes = await forwardHarnessApproval(ctx, {
      harnessId: 'acp',
      toolName: 'bash',
      kind: 'execute',
      parent,
    })
    expect(fullRes).toMatchObject({ decision: 'allowed', mode: 'full' })
    expect(classifyHarnessApprovalRisk('execute', 'bash')).toBe('high')
    expect(classifyHarnessApprovalRisk('read', 'grep')).toBe('low')
    disposeAnswerer()
  })
})

describe('HarnessScheduler concurrency, failover, worktree fan-out, winner merge, and RPC controller', () => {
  function createMockWorktreePool() {
    const created: ProvisionedHarnessWorktree[] = []
    const merged: string[] = []
    const removed: string[] = []
    const diffs = new Map<string, HarnessDiffSummary>()

    const pool: HarnessWorktreePool = {
      createDetached(target, request) {
        const branch = request?.name ?? `branch-${String(created.length + 1)}`
        const wt: ProvisionedHarnessWorktree = {
          path: `/tmp/wt/${branch}`,
          branch,
          baseCommit: 'abc1234',
          repositoryRoot: target.cwd,
        }
        created.push(wt)
        diffs.set(wt.path, {
          filesChanged: 1,
          insertions: 12,
          deletions: 3,
          files: [{ path: 'src/app.ts', insertions: 12, deletions: 3, status: 'modified' }],
          patch: `@@ -1,3 +1,12 @@\n+change from ${branch}`,
          branch,
          baseCommit: 'abc1234',
          worktreePath: wt.path,
        })
        return Promise.resolve(wt)
      },
      diff(worktreePath, options) {
        return Promise.resolve(diffs.get(worktreePath) ?? {
          filesChanged: 0,
          insertions: 0,
          deletions: 0,
          files: [],
          patch: '',
          branch: options?.branch,
          baseCommit: options?.baseCommit,
          worktreePath,
        })
      },
      merge(request) {
        merged.push(request.branch)
        return Promise.resolve({ mergedBranch: request.branch, mergeCommit: 'merge-sha-1' })
      },
      remove(worktreePath) {
        removed.push(worktreePath)
        return Promise.resolve()
      },
    }
    return { pool, created, merged, removed }
  }

  it('enforces priority queueing, per-harness slot limits, automatic failover, steering, fan-out, winner merge, and RPC', async () => {
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())

    const worktreeMock = createMockWorktreePool()
    await ctx.plugin(HarnessRegistry, {
      probeDeps: makeProbeDeps({
        env: { ANTHROPIC_API_KEY: 'k1', OPENAI_API_KEY: 'k2', GEMINI_API_KEY: 'k3' },
      }),
    })
    await ctx.harnessRegistry.probeAll()

    const executionOrder: string[] = []
    const steersReceived: Array<{ readonly runId: string; readonly message: string }> = []
    const blockers = new Map<string, PromiseWithResolvers<undefined>>()

    const makeAdapter = (
      harnessId: string,
      behavior: 'succeed' | 'fail-quota' | 'controlled',
    ): HarnessExecutionAdapter => ({
      harnessId,
      start(request): Promise<HarnessExecutionHandle> {
        executionOrder.push(`${harnessId}:${request.label}`)
        if (behavior === 'fail-quota') {
          return Promise.resolve({
            result: Promise.resolve({
              output: '',
              stopReason: 'error',
              diagnostic: 'HTTP 429 quota exceeded',
              failoverEligible: true,
            }),
            interrupt() {},
            dispose: () => Promise.resolve(),
          })
        }
        const gate = behavior === 'controlled' ? Promise.withResolvers<undefined>() : undefined
        if (gate !== undefined) blockers.set(request.label, gate)
        const result = (async () => {
          if (gate !== undefined) await gate.promise
          if (request.signal.aborted) {
            return { output: '', stopReason: 'aborted' as const }
          }
          request.onEvent({
            kind: 'output-chunk',
            runId: request.runId,
            harnessId,
            timestamp: Date.now(),
            text: `result from ${harnessId} in ${request.cwd}`,
          })
          request.onEvent({
            kind: 'telemetry',
            runId: request.runId,
            harnessId,
            timestamp: Date.now(),
            telemetry: { inputTokens: 100, outputTokens: 50, totalTokens: 150, costUsd: 0.015 },
          })
          return {
            output: `result from ${harnessId} in ${request.cwd}`,
            stopReason: 'completed' as const,
            telemetry: { inputTokens: 100, outputTokens: 50, totalTokens: 150, costUsd: 0.015 },
          }
        })()
        return Promise.resolve({
          result,
          steer(message: string) {
            steersReceived.push({ runId: request.runId, message })
            return Promise.resolve(true)
          },
          interrupt() {
            gate?.resolve(undefined)
          },
          dispose: () => Promise.resolve(),
        })
      },
    })

    ctx.harnessRegistry.registerAdapter(makeAdapter('claude-code', 'fail-quota'))
    ctx.harnessRegistry.registerAdapter(makeAdapter('orsus', 'controlled'))
    ctx.harnessRegistry.registerAdapter(makeAdapter('codex', 'succeed'))
    ctx.harnessRegistry.registerAdapter(makeAdapter('gemini-cli', 'succeed'))

    await ctx.plugin(HarnessScheduler, {
      maxConcurrentPerHarness: 1,
      maxTotalConcurrent: 3,
      defaultCwd: '/repo',
      worktreePool: worktreeMock.pool,
    })
    await ctx.plugin(HarnessFleetController)

    const events: HarnessRunEvent[] = []
    ctx.harnessScheduler.onEvent((event) => { events.push(event) })

    // 1. Automatic failover: claude-code fails with 429 quota -> fails over automatically to codex/gemini-cli!
    const failoverRun = ctx.harnessScheduler.dispatch({
      prompt: 'Fix tests',
      label: 'failover-task',
      preferredHarness: 'claude-code',
      allowFailover: true,
    })
    const settledFailover = await ctx.harnessScheduler.waitForRun(failoverRun.runId)
    expect(settledFailover.status).toBe('completed')
    expect(settledFailover.failoverFrom).toBe('claude-code')
    expect(settledFailover.harnessId).not.toBe('claude-code')

    // 2. Priority queueing + pause/resume + steer on slot-limited harness (`orsus`, maxConcurrent = 1):
    const first = ctx.harnessScheduler.dispatch({
      prompt: 'first',
      label: 'slot-1',
      preferredHarness: 'orsus',
      priority: 'normal',
      allowFailover: false,
    })
    const low = ctx.harnessScheduler.dispatch({
      prompt: 'low',
      label: 'low-task',
      preferredHarness: 'orsus',
      priority: 'low',
      allowFailover: false,
    })
    const urgent = ctx.harnessScheduler.dispatch({
      prompt: 'urgent',
      label: 'urgent-task',
      preferredHarness: 'orsus',
      priority: 'urgent',
      allowFailover: false,
    })

    expect(ctx.harnessScheduler.getRun(first.runId)?.status).toBe('running')
    expect(ctx.harnessScheduler.getRun(low.runId)?.status).toBe('queued')
    expect(ctx.harnessScheduler.getRun(urgent.runId)?.status).toBe('queued')

    // Pause low, steer running first, then release gates.
    await Promise.resolve()
    expect(await ctx.harnessScheduler.pauseRun(low.runId)).toBe(true)
    expect(ctx.harnessScheduler.getRun(low.runId)?.status).toBe('paused')
    expect(await ctx.harnessScheduler.steerRun(first.runId, 'Focus on edge cases')).toBe(true)
    await Promise.resolve()
    expect(steersReceived).toEqual([{ runId: first.runId, message: 'Focus on edge cases' }])

    blockers.get('slot-1')?.resolve(undefined)
    await ctx.harnessScheduler.waitForRun(first.runId)
    await Promise.resolve()
    // Urgent runs before paused low.
    expect(ctx.harnessScheduler.getRun(urgent.runId)?.status).toBe('running')
    blockers.get('urgent-task')?.resolve(undefined)
    await ctx.harnessScheduler.waitForRun(urgent.runId)

    // Resume low and finish it.
    expect(await ctx.harnessScheduler.resumeRun(low.runId)).toBe(true)
    await Promise.resolve()
    blockers.get('low-task')?.resolve(undefined)
    await ctx.harnessScheduler.waitForRun(low.runId)

    const orsusOrder = executionOrder.filter(item => item.startsWith('orsus:'))
    expect(orsusOrder).toEqual(['orsus:slot-1', 'orsus:urgent-task', 'orsus:low-task'])

    // 3. Multi-harness fan-out in isolated worktrees + side-by-side diff + acceptWinner via RPC controller!
    const signal = new AbortController().signal
    const fanOutGroup = await ctx.harnessFleet.fanOutRuns({
      prompt: 'Implement rate limiter',
      label: 'Rate limiter',
      harnessIds: ['codex', 'gemini-cli'],
      isolateWorktree: true,
    }, signal)
    expect(fanOutGroup.runIds).toHaveLength(2)

    const [runA, runB] = await Promise.all(fanOutGroup.runIds.map(id => ctx.harnessScheduler.waitForRun(id)))
    expect(runA?.status).toBe('completed')
    expect(runB?.status).toBe('completed')
    expect(runA?.worktreeBranch).toBeDefined()
    expect(runB?.worktreeBranch).toBeDefined()

    const diffA = await ctx.harnessFleet.getRunDiff(runA?.runId ?? '', signal)
    expect(diffA.filesChanged).toBe(1)
    expect(diffA.insertions).toBe(12)

    const winnerResult = await ctx.harnessFleet.acceptFanOutWinner(
      fanOutGroup.fanOutId,
      runA?.runId ?? '',
      signal,
    )
    expect(winnerResult.winnerRunId).toBe(runA?.runId)
    expect(winnerResult.mergedBranch).toBe(runA?.worktreeBranch)
    expect(worktreeMock.merged).toEqual([runA?.worktreeBranch])
    expect(winnerResult.disposedWorktrees).toEqual([runB?.worktreePath])

    // 4. Cross-harness budget accounting + Fleet RPC listRuns snapshot!
    const snapshot = await ctx.harnessFleet.listRuns(signal)
    expect(snapshot.budget.totalTokens).toBeGreaterThanOrEqual(900)
    expect(snapshot.budget.totalCostUsd).toBeGreaterThan(0)
    expect(snapshot.fanOuts[0]?.status).toBe('accepted')
    expect(events.some(event => event.kind === 'steer')).toBe(true)
    expect(events.some(event => event.kind === 'diff')).toBe(true)
  })
})
