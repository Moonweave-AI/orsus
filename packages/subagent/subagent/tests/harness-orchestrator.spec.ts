import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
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
  harnessHandleOf,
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
      'orsus', 'claude-code', 'codex', 'gemini-cli', 'antigravity', 'opencode', 'cursor', 'grok', 'copilot', 'qwen',
      'kimi', 'goose', 'amp', 'cline', 'auggie', 'crush', 'droid', 'pi', 'aider',
    ])
    expect(HARNESS_FAMILIES).toEqual(expect.arrayContaining(initial.map(h => h.family)))

    const probed = await ctx.harnessRegistry.probeAll()
    const byId = new Map(probed.map(item => [item.id, item]))

    expect(byId.get('orsus')).toMatchObject({ health: 'ready', installed: true, family: 'orsus' })
    expect(byId.get('claude-code')).toMatchObject({
      health: 'ready',
      installed: true,
      version: '2.1.4',
      auth: { ready: true, method: 'cli-session' },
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
      // The CLI receives no credential variable of Orsus itself, so its own environment carries the key.
      env: { MY_ACP_TOKEN: 'custom-secret' },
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
  it.each(['parent', 'fleet'] as const)('uses autonomy assessment for %s auto approval and the heuristic when absent', async (entry) => {
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    await ctx.plugin(ApprovalService, { policy: 'auto' })
    const answerer = vi.fn((_request: { readonly riskLevel?: string | undefined }) => Promise.resolve('rejected' as const))
    ctx.on('approval/request', request => answerer(request))
    const queue = vi.fn((_request: { readonly riskLevel: string }) => Promise.resolve('deny' as const))
    ctx.provide('harnessScheduler', { requestFleetApproval: queue })
    const route = entry === 'parent'
      ? { parent: makeAgentWithOpenTurn() }
      : { permissionMode: 'auto' as const, runId: 'fleet-risk-assessment' }
    const read = { ...route, harnessId: 'codex', toolName: 'read_file', kind: 'read' }

    expect(await forwardHarnessApproval(ctx, read)).toMatchObject({ decision: 'allowed', mode: 'auto' })
    expect(answerer).not.toHaveBeenCalled()
    expect(queue).not.toHaveBeenCalled()

    const assess = vi.fn(({ toolName }: { readonly toolName: string }) => toolName === 'read_file'
      ? { tier: 3, riskLevel: 'high' } as const
      : { tier: 1, riskLevel: 'low' } as const)
    ctx.provide('autonomy', { riskPolicy: { assess } })

    expect(await forwardHarnessApproval(ctx, read)).toMatchObject({ decision: 'denied', mode: 'auto' })
    expect(assess).toHaveBeenCalledWith({ toolName: 'read_file', arguments: undefined, writeRoots: [] })
    const interactive = entry === 'parent' ? answerer : queue
    expect(interactive).toHaveBeenCalledOnce()
    expect(interactive).toHaveBeenCalledWith(expect.objectContaining({ riskLevel: 'high' }))

    expect(await forwardHarnessApproval(ctx, { ...route, harnessId: 'codex', toolName: 'workspace_list' }))
      .toMatchObject({ decision: 'allowed', mode: 'auto' })
    expect(interactive).toHaveBeenCalledOnce()

    // The harness names its own tools: a harmless name does not hide what it declares it will do.
    expect(await forwardHarnessApproval(ctx, { ...route, harnessId: 'codex', toolName: 'grep', kind: 'execute' }))
      .toMatchObject({ decision: 'denied', mode: 'auto' })
    expect(interactive).toHaveBeenCalledTimes(2)
    expect(interactive).toHaveBeenLastCalledWith(expect.objectContaining({ riskLevel: 'high' }))
  })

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
    const answerer = vi.fn<(req: unknown) => Promise<'allowed-once' | 'rejected'>>().mockResolvedValue('allowed-once')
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

  it('probes Antigravity (agy) via --version + ~/.gemini/antigravity without invoking auth status', async () => {
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    const seenCalls: string[] = []
    const deps = makeProbeDeps({
      resolveBinary: cmd => Promise.resolve(cmd === 'agy' ? '/Users/test/.local/bin/agy' : undefined),
      execCommand: async (binary, args) => {
        seenCalls.push(`${binary} ${args.join(' ')}`)
        if (args[0] === '--version') return { exitCode: 0, stdout: '1.5.23\n', stderr: '' }
        if (args[0] === 'acp' && args[1] === '--help') return { exitCode: 0, stdout: 'Usage: agy acp\n', stderr: '' }
        return { exitCode: 1, stdout: '', stderr: 'unexpected subcommand' }
      },
      fileExists: path => path.endsWith('.gemini/antigravity'),
    })
    await ctx.plugin(HarnessRegistry, { probeDeps: deps })
    const agy = await ctx.harnessRegistry.probeHarness('antigravity')
    expect(agy?.health).toBe('ready')
    expect(agy?.version).toBe('1.5.23')
    expect(agy?.auth.ready).toBe(true)
    expect(seenCalls.some(call => call.includes('auth status'))).toBe(false)
  })

  it('executes UI-dispatched orsus runs via built-in native adapter, handles interactive Fleet approvals, single-run worktree actions, and live watchFleet stream', async () => {
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())

    // Mount a minimal agents service so the built-in orsus native adapter runs natively with parent === undefined.
    const createdAgents: string[] = []
    ctx.provide('agents' as never, {
      create: async (opts?: { readonly id?: SessionId }) => {
        const id = opts?.id ?? SessionId(`native-agent-${createdAgents.length + 1}`)
        createdAgents.push(String(id))
        const session = Session.create(id)
        const emitEvent = (event: unknown) => {
          ;(ctx as Context & { emit(name: string, ...args: unknown[]): void }).emit('session/event', session, event)
        }
        const agent = {
          id,
          session,
          ctx,
          followup: () => {
            queueMicrotask(() => {
              emitEvent({ type: 'turn/start', seq: 1, data: { turn: 1 } })
              emitEvent({
                type: 'assistant/message',
                seq: 2,
                data: {
                  turn: 1,
                  step: 1,
                  interrupted: false,
                  message: {
                    id: 'msg-native-1',
                    role: 'assistant',
                    content: [{ type: 'text', text: 'Native Orsus response complete' }],
                    usage: { inputTokens: 45, outputTokens: 25, totalTokens: 70 },
                  },
                },
              })
              emitEvent({ type: 'turn/end', seq: 3, data: { turn: 1, reason: { kind: 'completed' } } })
            })
          },
          whenIdle: async () => {},
          abort: () => {},
          dispose: async () => {},
        }
        return { agent, dispose: async () => {} }
      },
    } as never)

    const worktreeMock = createMockWorktreePool()
    await ctx.plugin(HarnessRegistry, { probeDeps: makeProbeDeps() })
    await ctx.plugin(HarnessScheduler, { worktreePool: worktreeMock.pool })
    await ctx.plugin(HarnessFleetController)

    const signal = new AbortController().signal

    // 1. UI-dispatched (parent === undefined) orsus run executes natively without throwing "no execution adapter"
    const nativeRun = await ctx.harnessFleet.dispatchRun({
      prompt: 'Summarize architecture',
      label: 'Native Orsus task',
      preferredHarness: 'orsus',
      isolateWorktree: true,
      permissionMode: 'auto',
    }, signal)
    const finishedNative = await ctx.harnessScheduler.waitForRun(nativeRun.runId)
    expect(finishedNative?.status).toBe('completed')
    expect(finishedNative?.output).toContain('Native Orsus response complete')
    expect(createdAgents).toHaveLength(1)

    // 2. Single-run worktree accept & discard RPCs
    const accepted = await ctx.harnessFleet.acceptRunWorktree(nativeRun.runId, signal)
    expect(accepted.action).toBe('accepted')
    expect(worktreeMock.merged).toContain(finishedNative?.worktreeBranch)

    const discardRun = await ctx.harnessFleet.dispatchRun({
      prompt: 'Scratch prototype',
      preferredHarness: 'orsus',
      isolateWorktree: true,
    }, signal)
    const finishedDiscard = await ctx.harnessScheduler.waitForRun(discardRun.runId)
    const discarded = await ctx.harnessFleet.discardRunWorktree(discardRun.runId, signal)
    expect(discarded.action).toBe('discarded')
    expect(worktreeMock.removed).toContain(finishedDiscard?.worktreePath)

    // 3. Unified Fleet permission routing for parent === undefined
    const fullDecision = await forwardHarnessApproval(ctx, {
      harnessId: 'codex',
      runId: nativeRun.runId,
      toolName: 'rm_rf',
      kind: 'execute',
      permissionMode: 'full',
    })
    expect(fullDecision).toMatchObject({ decision: 'allowed', mode: 'full' })

    const autoLowDecision = await forwardHarnessApproval(ctx, {
      harnessId: 'codex',
      runId: nativeRun.runId,
      toolName: 'read_file',
      kind: 'read',
      permissionMode: 'auto',
    })
    expect(autoLowDecision).toMatchObject({ decision: 'allowed', mode: 'auto' })

    // High-risk action under 'auto' enqueues an interactive Fleet approval resolved via RPC
    const pendingPromise = forwardHarnessApproval(ctx, {
      harnessId: 'codex',
      runId: nativeRun.runId,
      toolName: 'bash',
      kind: 'execute',
      reason: 'Execute database migration',
      permissionMode: 'auto',
    })
    const pending = await ctx.harnessFleet.listPendingApprovals(signal)
    expect(pending).toHaveLength(1)
    expect(pending[0]?.toolName).toBe('bash')

    const resolved = await ctx.harnessFleet.resolveFleetApproval(pending[0]!.approvalId, 'allow', signal)
    expect(resolved.resolved).toBe(true)
    expect(await pendingPromise).toMatchObject({ decision: 'allowed', mode: 'auto' })

    // 4. Live @Remote({ mode: 'stream' }) watchFleet emits initial snapshot
    const watchAbort = new AbortController()
    const stream = ctx.harnessFleet.watchFleet(watchAbort.signal)[Symbol.asyncIterator]()
    const firstFrame = await stream.next()
    expect(firstFrame.done).toBe(false)
    if (firstFrame.done) throw new Error('expected initial snapshot frame')
    expect(firstFrame.value.kind).toBe('snapshot')
    watchAbort.abort()
    await stream.return?.(undefined)
  })

  it('suspends and resumes a real POSIX child process via SIGSTOP/SIGCONT using createPosixPauseController', async () => {
    if (process.platform === 'win32') return
    const { spawn } = await import('node:child_process')
    const { createPosixPauseController } = await import('../src/out-of-process.ts')
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 50)'], { stdio: 'ignore' })
    onTestFinished(() => {
      try { child.kill('SIGCONT') } catch { /* already exited */ }
      try { child.kill('SIGKILL') } catch { /* already exited */ }
    })
    const pauseCtrl = createPosixPauseController(child, 'node')
    expect(await pauseCtrl.pause()).toBe(true)
    expect(await pauseCtrl.resume()).toBe(true)
    pauseCtrl.resumeIfPaused()
    child.kill('SIGTERM')
  })

  it('deduplicates concurrent probes with single-flight caching and a 60s TTL', async () => {
    let clockMs = 1_700_000_000_000
    let versionProbeCalls = 0
    const gate = Promise.withResolvers<undefined>()
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())

    await ctx.plugin(HarnessRegistry, {
      probeCacheTtlMs: 60_000,
      probeDeps: {
        resolveBinary: (cmd: string) => Promise.resolve(cmd === 'claude' ? '/usr/local/bin/claude' : undefined),
        execCommand: async (cmd: string, args: readonly string[]) => {
          if (cmd === '/usr/local/bin/claude' && args.includes('--version')) {
            versionProbeCalls += 1
            await gate.promise
            return { exitCode: 0, stdout: 'claude 2.2.0', stderr: '' }
          }
          return { exitCode: 0, stdout: 'Authenticated', stderr: '' }
        },
        env: { ANTHROPIC_API_KEY: 'test-key' },
        fileExists: () => false,
        now: () => clockMs,
      },
    })

    // Launch two concurrent probeAll calls: single-flight deduplicates them into one subprocess call.
    const p1 = ctx.harnessRegistry.probeAll()
    const p2 = ctx.harnessRegistry.probeAll()
    gate.resolve(undefined)
    const [r1, r2] = await Promise.all([p1, p2])
    expect(versionProbeCalls).toBe(1)
    expect(r1.find(h => h.id === 'claude-code')?.version).toBe('2.2.0')
    expect(r2.find(h => h.id === 'claude-code')?.version).toBe('2.2.0')

    // Within 60s TTL, repeated probeAll and probeHarness return immediately from cache.
    clockMs += 30_000
    await ctx.harnessRegistry.probeAll()
    await ctx.harnessRegistry.probeHarness('claude-code')
    expect(versionProbeCalls).toBe(1)

    // Explicit force bypasses TTL cache.
    await ctx.harnessRegistry.probeHarness('claude-code', undefined, { force: true })
    expect(versionProbeCalls).toBe(2)

    // Advancing past 60s expires TTL and re-probes.
    clockMs += 65_000
    await ctx.harnessRegistry.probeAll()
    expect(versionProbeCalls).toBe(3)
  })

  it('resolves real workspaces with Git metadata, places worktrees under $ORSUS_HOME/worktrees, survives non-Git folders, blocks dirty merges, and persists runs across restarts', async () => {
    const baseDir = mkdtempSync(join(tmpdir(), 'orsus-fleet-e2e-'))
    onTestFinished(() => { rmSync(baseDir, { recursive: true, force: true }) })
    const orsusHome = join(baseDir, 'orsus-home')
    const gitRepo = join(baseDir, 'my-project')
    const nonGitDir = join(baseDir, 'plain-notes')
    const uglyInternalDir = join(baseDir, '.desktop-build', 'development', 'home', 'workspaces', 'default')
    mkdirSync(gitRepo, { recursive: true })
    mkdirSync(nonGitDir, { recursive: true })
    mkdirSync(uglyInternalDir, { recursive: true })

    // Initialize a real temporary Git repository with one commit.
    execFileSync('git', ['init', '-b', 'main'], { cwd: gitRepo, stdio: 'ignore' })
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: gitRepo, stdio: 'ignore' })
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: gitRepo, stdio: 'ignore' })
    writeFileSync(join(gitRepo, 'README.md'), 'hello\n', 'utf8')
    execFileSync('git', ['add', 'README.md'], { cwd: gitRepo, stdio: 'ignore' })
    execFileSync('git', ['commit', '-m', 'init'], { cwd: gitRepo, stdio: 'ignore' })

    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    ctx.provide('workspaceRegistry' as never, {
      list: () => [
        { id: 'ws-proj', title: 'My Project', path: gitRepo },
        { id: 'ws-notes', title: 'Plain Notes', path: nonGitDir },
        { id: 'ws-internal', title: 'default', path: uglyInternalDir },
      ],
    } as never)

    await ctx.plugin(HarnessRegistry, { probeDeps: makeProbeDeps() })
    await ctx.harnessRegistry.probeAll()

    // Register an adapter that writes a file inside its assigned cwd and returns a durable sessionId.
    ctx.harnessRegistry.registerAdapter({
      harnessId: 'orsus',
      start(request) {
        writeFileSync(join(request.cwd, 'generated.txt'), 'from harness\n', 'utf8')
        return Promise.resolve({
          sessionId: `durable-ses-${request.runId}`,
          result: Promise.resolve({
            output: `ran in ${request.cwd}`,
            stopReason: 'completed',
          }),
          interrupt() {},
          dispose: () => Promise.resolve(),
        })
      },
    })

    await ctx.plugin(HarnessScheduler, {
      orsusHome,
      defaultCwd: uglyInternalDir,
    })

    // 1. Real workspaces have clean human labels + Git repo metadata (ugly internal default omitted when real workspaces exist).
    const snap = ctx.harnessScheduler.getSnapshot()
    expect(snap.workspaces?.map(w => ({ label: w.label, isGitRepo: w.isGitRepo, defaultBranch: w.defaultBranch }))).toEqual([
      { label: 'My Project', isGitRepo: true, defaultBranch: 'main' },
      { label: 'Plain Notes', isGitRepo: false, defaultBranch: undefined },
    ])

    // 2. Non-Git folder with isolateWorktree: true NEVER crashes with git rev-parse 128!
    const nonGitRun = ctx.harnessScheduler.dispatch({
      prompt: 'Summarize notes',
      preferredHarness: 'orsus',
      cwd: nonGitDir,
      isolateWorktree: true,
    })
    const settledNonGit = await ctx.harnessScheduler.waitForRun(nonGitRun.runId)
    expect(settledNonGit.status).toBe('completed')
    expect(settledNonGit.worktreePath).toBeUndefined()
    expect(settledNonGit.sessionId).toBe(`durable-ses-${nonGitRun.runId}`)

    // 3. Uninstalled/missing harness ('antigravity') is guarded and automatically routed to a healthy engine.
    expect(() => ctx.harnessScheduler.dispatch({
      prompt: 'Private task', preferredHarness: 'antigravity', allowFailover: false,
    })).toThrow('unavailable')
    const guardedRun = ctx.harnessScheduler.dispatch({
      prompt: 'Write helper',
      preferredHarness: 'antigravity', allowFailover: true,
      cwd: gitRepo,
      isolateWorktree: true,
    })
    const settledGit = await ctx.harnessScheduler.waitForRun(guardedRun.runId)
    expect(settledGit.status).toBe('completed')
    expect(settledGit.harnessId).not.toBe('antigravity')
    expect(settledGit.failoverFrom).toBe('antigravity')
    expect(settledGit.worktreePath).toBeDefined()
    expect(settledGit.worktreePath?.startsWith(join(orsusHome, 'worktrees'))).toBe(true)

    // 4. Dirty source checkout safely blocks blind git merge and preserves worktree branch.
    writeFileSync(join(gitRepo, 'README.md'), 'dirty uncommitted edit\n', 'utf8')
    const blocked = await ctx.harnessScheduler.acceptRunWorktree(settledGit.runId)
    expect(blocked.action).toBe('blocked')
    expect(blocked.retainedBranch).toBe(settledGit.worktreeBranch)
    expect(blocked.blockedReason).toContain('README.md')
    expect(existsSync(settledGit.worktreePath ?? '')).toBe(true)

    // Clean the source checkout -> merge succeeds cleanly!
    writeFileSync(join(gitRepo, 'README.md'), 'hello\n', 'utf8')
    const accepted = await ctx.harnessScheduler.acceptRunWorktree(settledGit.runId)
    expect(accepted.action).toBe('accepted')
    expect(readFileSync(join(gitRepo, 'generated.txt'), 'utf8')).toBe('from harness\n')

    // 5. Persisted runs survive restart into a brand-new HarnessScheduler instance.
    const runsFile = join(orsusHome, 'worktrees', 'runs.json')
    expect(existsSync(runsFile)).toBe(true)
    const ctxRestarted = new Context()
    onTestFinished(() => ctxRestarted.fiber.dispose())
    await ctxRestarted.plugin(HarnessRegistry, { probeDeps: makeProbeDeps() })
    await ctxRestarted.plugin(HarnessScheduler, { orsusHome, defaultCwd: gitRepo })
    const restored = ctxRestarted.harnessScheduler.listRuns()
    expect(restored.some(r => r.runId === settledGit.runId && r.worktreeResolution === 'accepted')).toBe(true)
    expect(restored.some(r => r.runId === settledNonGit.runId && r.sessionId === `durable-ses-${nonGitRun.runId}`)).toBe(true)
  })

  it('keeps the subfolder of a conversation after its copy was accepted and the app restarted', async () => {
    const orsusHome = mkdtempSync(join(tmpdir(), 'orsus-fleet-subfolder-'))
    onTestFinished(() => { rmSync(orsusHome, { recursive: true, force: true }) })
    const { pool } = createMockWorktreePool()
    const folder = '/repo/sub'
    const start = async (): Promise<Context> => {
      const ctx = new Context()
      onTestFinished(() => ctx.fiber.dispose())
      await ctx.plugin(HarnessRegistry, { probeDeps: makeProbeDeps() })
      await ctx.harnessRegistry.probeAll()
      ctx.harnessRegistry.registerAdapter({
        harnessId: 'orsus',
        start: () => Promise.resolve({
          result: Promise.resolve({ output: 'done', stopReason: 'completed' }), interrupt() {}, dispose: () => Promise.resolve(),
        }),
      })
      await ctx.plugin(HarnessScheduler, {
        orsusHome, defaultCwd: '/repo',
        worktreePool: {
          ...pool,
          createDetached: async (...request: Parameters<HarnessWorktreePool['createDetached']>) =>
            ({ ...await pool.createDetached(...request), repositoryRoot: '/repo' }),
        },
      })
      return ctx
    }
    const before = await start()
    const { runId } = before.harnessScheduler.dispatch({ prompt: 'Fix it', preferredHarness: 'orsus', cwd: folder, isolateWorktree: true })
    expect(await before.harnessScheduler.waitForRun(runId)).toMatchObject({ status: 'completed', repositoryRoot: '/repo' })
    await before.harnessScheduler.acceptRunWorktree(runId)
    expect(before.harnessScheduler.listRuns()).toMatchObject([{ runId, cwd: folder, requestedCwd: folder }])
    const after = await start()
    expect(after.harnessScheduler.listRuns()).toMatchObject([{ runId, cwd: folder, requestedCwd: folder, isolateWorktree: true }])
    // The next message works in a new copy again, not in the person's own folder.
    await after.harnessScheduler.sendToRun(runId, 'And the tests')
    await vi.waitFor(() => {
      expect(after.harnessScheduler.listRuns()).toMatchObject([{ runId, status: 'completed', worktreePath: expect.stringContaining('/tmp/wt/') as string }])
    })
  })

  it('rejects mutating RPCs with harnessFleet/forbidden when HarnessFleetController is mounted readOnly', async () => {
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    await ctx.plugin(HarnessRegistry, { probeDeps: makeProbeDeps() })
    await ctx.plugin(HarnessScheduler, { defaultCwd: '/repo' })
    await ctx.plugin(HarnessFleetController, { readOnly: true })
    const signal = new AbortController().signal

    await expect(ctx.harnessFleet.listHarnesses(signal)).resolves.toBeInstanceOf(Array)
    await expect(ctx.harnessFleet.listRuns(signal)).resolves.toMatchObject({ runs: [] })
    await expect(ctx.harnessFleet.listPendingApprovals(signal)).resolves.toEqual([])

    const dispatchSpy = vi.spyOn(ctx.harnessScheduler, 'dispatch')
    const cancelSpy = vi.spyOn(ctx.harnessScheduler, 'cancelRun')
    const probeSpy = vi.spyOn(ctx.harnessRegistry, 'probeAll')
    const approvalSpy = vi.spyOn(ctx.harnessScheduler, 'resolveFleetApproval')

    await expect(ctx.harnessFleet.dispatchRun({ prompt: 'blocked' }, signal))
      .rejects.toMatchObject({ code: 'harnessFleet/forbidden' })
    await expect(ctx.harnessFleet.cancelRun('run-1', signal))
      .rejects.toMatchObject({ code: 'harnessFleet/forbidden' })
    await expect(ctx.harnessFleet.probeHarnesses({}, signal))
      .rejects.toMatchObject({ code: 'harnessFleet/forbidden' })
    await expect(ctx.harnessFleet.resolveFleetApproval('appr-1', 'allow', signal))
      .rejects.toMatchObject({ code: 'harnessFleet/forbidden' })

    expect(dispatchSpy).not.toHaveBeenCalled()
    expect(cancelSpy).not.toHaveBeenCalled()
    expect(probeSpy).not.toHaveBeenCalled()
    expect(approvalSpy).not.toHaveBeenCalled()
  })
})

describe('harness runs without a registered execution adapter', () => {
  it('forwards every control of a protocol engine run through its harness handle', async () => {
    const engine = {
      result: Promise.resolve({ output: [{ type: 'text', text: 'done' }], stopReason: 'completed' as const }),
      steer: vi.fn(async () => true),
      pause: vi.fn(async () => true),
      resume: vi.fn(async () => false),
      interrupt: vi.fn(),
      dispose: vi.fn(async () => {}),
      telemetry: () => undefined,
    }
    const handle = harnessHandleOf(engine)
    await expect(handle.result).resolves.toEqual({ output: 'done', stopReason: 'completed', telemetry: undefined })
    await expect(handle.steer?.('go left')).resolves.toBe(true)
    await expect(handle.pause?.()).resolves.toBe(true)
    await expect(handle.resume?.()).resolves.toBe(false)
    handle.interrupt()
    await handle.dispose()
    expect(engine.steer).toHaveBeenCalledWith('go left')
    expect(engine.interrupt).toHaveBeenCalledOnce()
    expect(engine.dispose).toHaveBeenCalledOnce()
  })

  it('keeps a paused run paused when its agent fails, and runs it on another one after it was resumed', async () => {
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    await ctx.plugin(HarnessRegistry, { probeDeps: makeProbeDeps() })
    await ctx.harnessRegistry.probeAll()
    const failure = Promise.withResolvers<undefined>()
    const started: string[] = []
    for (const harnessId of ['claude-code', 'codex', 'opencode', 'gemini-cli', 'orsus']) {
      ctx.harnessRegistry.registerAdapter({
        harnessId,
        start: () => {
          started.push(harnessId)
          return Promise.resolve({
            result: harnessId === 'claude-code'
              ? failure.promise.then(() => ({ output: '', stopReason: 'error' as const, diagnostic: 'HTTP 429', failoverEligible: true }))
              : Promise.resolve({ output: 'done', stopReason: 'completed' as const }),
            interrupt() {},
            dispose: () => Promise.resolve(),
          })
        },
      })
    }
    await ctx.plugin(HarnessScheduler, { defaultCwd: tmpdir() })
    const { runId } = ctx.harnessScheduler.dispatch({
      prompt: 'Fix tests', label: 'paused', preferredHarness: 'claude-code', allowFailover: true, isolateWorktree: false,
    })
    await vi.waitFor(() => { expect(started).toEqual(['claude-code']) })
    await ctx.harnessScheduler.pauseRun(runId)
    failure.resolve(undefined)
    await vi.waitFor(() => { expect(ctx.harnessScheduler.getRun(runId)?.failoverFrom).toBe('claude-code') })
    expect(ctx.harnessScheduler.getRun(runId)).toMatchObject({ status: 'paused' })
    expect(started).toEqual(['claude-code'])
    expect(await ctx.harnessScheduler.resumeRun(runId)).toBe(true)
    await expect(ctx.harnessScheduler.waitForRun(runId)).resolves.toMatchObject({ status: 'completed', output: 'done' })
  })

  describe.skipIf(process.platform === 'win32')('command-line agents', () => {
    async function dispatch(script: string, prompt = 'Fix tests', worktreePool?: HarnessWorktreePool) {
      const ctx = new Context()
      onTestFinished(() => ctx.fiber.dispose())
      const home = mkdtempSync(join(tmpdir(), 'orsus-cli-'))
      onTestFinished(() => { rmSync(home, { recursive: true, force: true }) })
      await ctx.plugin(HarnessRegistry, {
        persistencePath: join(home, 'harnesses.json'),
        probeDeps: makeProbeDeps({ resolveBinary: () => Promise.resolve('/bin/sh') }),
      })
      await ctx.harnessRegistry.registerCustomHarness({
        id: 'cli', displayName: 'CLI', command: '/bin/sh', args: ['-c', script], protocol: 'cli',
      })
      // A CLI that runs once is off until the member switches it on.
      await ctx.harnessRegistry.updateSettings('cli', { enabled: true })
      await ctx.harnessRegistry.probeAll()
      await ctx.plugin(HarnessScheduler, { defaultCwd: tmpdir(), cliGraceMs: 200, ...(worktreePool === undefined ? {} : { worktreePool }) })
      const run = ctx.harnessScheduler.dispatch(
        { prompt, label: 'cli-run', preferredHarness: 'cli', allowFailover: false, isolateWorktree: worktreePool !== undefined },
        { parent: makeAgentWithOpenTurn() },
      )
      return { ctx, scheduler: ctx.harnessScheduler, runId: run.runId }
    }

    it('runs a separate channel and Session task through the fleet RPC without a resident', async () => {
      const { ctx, scheduler, runId } = await dispatch('cat')
      await scheduler.waitForRun(runId)
      await ctx.plugin(HarnessFleetController)
      for (const conversation of ['messages:group', 'session:abc']) {
        const run = await ctx.harnessFleet.dispatchRun({
          prompt: 'hello', conversation, preferredHarness: 'cli', permissionMode: 'ask', allowFailover: false,
        }, new AbortController().signal)
        await expect(scheduler.waitForRun(run.runId)).resolves.toMatchObject({
          conversation, status: 'completed', harnessId: 'cli', output: expect.stringContaining('hello') as string,
        })
      }
    })

    it('reports a CLI that ends before it has read the prompt', async () => {
      const { scheduler, runId } = await dispatch('exec 0<&-; echo "not logged in" >&2; sleep 0.2; exit 4', 'x'.repeat(4 * 1024 * 1024))
      await expect(scheduler.waitForRun(runId))
        .resolves.toMatchObject({ status: 'failed', diagnostic: expect.stringContaining('not logged in') as string })
    })

    it('completes a run whose CLI left a program running', async () => {
      const { scheduler, runId } = await dispatch('sleep 20 & echo $!')
      const run = await scheduler.waitForRun(runId)
      expect(run).toMatchObject({ status: 'completed' })
      process.kill(Number(run.output))
    })

    it('cancels a CLI that ignores the request to stop', async () => {
      const { scheduler, runId } = await dispatch('trap "" TERM; echo ready; while :; do sleep 0.05; done')
      await vi.waitFor(() => { expect(scheduler.getRun(runId)?.output).toContain('ready') })
      await scheduler.cancelRun(runId)
      await expect(scheduler.waitForRun(runId)).resolves.toMatchObject({ status: 'cancelled' })
    })

    it('stops the programs that a cancelled CLI started', async () => {
      const { scheduler, runId } = await dispatch('(trap "" TERM; echo ready; while :; do sleep 0.05; done) & echo "pid=$!"; wait')
      await vi.waitFor(() => { expect(scheduler.getRun(runId)?.output).toMatch(/pid=\d+\n[^]*ready|ready\n[^]*pid=\d+\n/u) })
      const started = Number(/pid=(\d+)/u.exec(scheduler.getRun(runId)!.output)![1])
      await scheduler.cancelRun(runId)
      await expect(scheduler.waitForRun(runId)).resolves.toMatchObject({ status: 'cancelled' })
      await vi.waitFor(() => { expect(() => process.kill(started, 0)).toThrow('ESRCH') })
    })

    const stubborn = 'trap "" TERM HUP; echo "pid=$$."; while :; do sleep 0.05; done'
    async function programOf(scheduler: HarnessScheduler, runId: string): Promise<number> {
      await vi.waitFor(() => { expect(scheduler.getRun(runId)?.output).toMatch(/pid=\d+\./u) })
      return Number(/pid=(\d+)/u.exec(scheduler.getRun(runId)!.output)![1])
    }

    it('ends a CLI by force when the host exits at once', async () => {
      const others = process.listeners('exit')
      const { ctx, scheduler, runId } = await dispatch(stubborn)
      const program = await programOf(scheduler, runId)
      const added = process.listeners('exit').filter(listener => !others.includes(listener))
      expect(added).toHaveLength(1)
      added[0]!.call(process, 0)
      await vi.waitFor(() => { expect(() => process.kill(program, 0)).toThrow('ESRCH') })
      await ctx.fiber.dispose()
      expect(process.listeners('exit')).not.toContain(added[0])
    })

    it('waits on disposal for a CLI that was cancelled before', async () => {
      const { ctx, scheduler, runId } = await dispatch(stubborn)
      const program = await programOf(scheduler, runId)
      const cancelled = scheduler.cancelRun(runId)
      await ctx.fiber.dispose()
      expect(() => process.kill(program, 0)).toThrow('ESRCH')
      await cancelled
    })

    function slowWorktrees() {
      const ready = Promise.withResolvers<undefined>()
      const createDetached = vi.fn<HarnessWorktreePool['createDetached']>(async (target) => {
        await ready.promise
        return { path: target.cwd, branch: 'slow', baseCommit: 'abc1234', repositoryRoot: target.cwd }
      })
      const pool: HarnessWorktreePool = {
        createDetached, merge: vi.fn(), remove: async () => {},
        diff: async worktreePath => ({ filesChanged: 0, insertions: 0, deletions: 0, files: [], patch: '', worktreePath }),
      }
      return { pool, ready, createDetached }
    }

    it('holds a CLI that was paused while its worktree was being prepared', async () => {
      const { pool, ready } = slowWorktrees()
      const { scheduler, runId } = await dispatch('sleep 0.3; echo done', 'Fix tests', pool)
      await scheduler.pauseRun(runId)
      ready.resolve(undefined)
      await new Promise((resolve) => { setTimeout(resolve, 900) })
      expect(scheduler.getRun(runId)).toMatchObject({ status: 'paused' })
      await scheduler.resumeRun(runId)
      await expect(scheduler.waitForRun(runId)).resolves.toMatchObject({ status: 'completed', output: 'done' })
    })

    it('runs a CLI once when it is paused and resumed while its worktree is being prepared', async () => {
      const { pool, ready, createDetached } = slowWorktrees()
      const { scheduler, runId } = await dispatch('echo done', 'Fix tests', pool)
      await scheduler.pauseRun(runId)
      await scheduler.resumeRun(runId)
      ready.resolve(undefined)
      await expect(scheduler.waitForRun(runId)).resolves.toMatchObject({ status: 'completed', output: 'done' })
      expect(createDetached).toHaveBeenCalledOnce()
    })

    it('joins a character that arrives in two pieces', async () => {
      const { scheduler, runId } = await dispatch(String.raw`printf '\346\226'; sleep 0.2; printf '\207'`)
      await expect(scheduler.waitForRun(runId)).resolves.toMatchObject({ status: 'completed', output: '文' })
    })
  })

  it('runs a harness through its subagent provider and fails the run when the provider cannot start', async () => {
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    const outcome = Promise.withResolvers<{ output: { type: 'text'; text: string }[]; stopReason: 'completed' }>()
    const subagents = {
      getProvider: (name: string) => ({ name }),
      startActivation: vi.fn(async () => ({
        childId: 'child-1', result: outcome.promise, dispose: vi.fn(async () => {}),
      })),
      sendMessage: vi.fn(async () => {}),
      interrupt: vi.fn(),
    }
    ctx.provide('subagents' as never, subagents as never)
    await ctx.plugin(HarnessRegistry, { probeDeps: makeProbeDeps() })
    await ctx.harnessRegistry.probeAll()
    await ctx.plugin(HarnessScheduler, { defaultCwd: tmpdir() })
    const parent = makeAgentWithOpenTurn()

    const run = ctx.harnessScheduler.dispatch(
      { prompt: 'Fix tests', label: 'provider-run', preferredHarness: 'claude-code', allowFailover: false },
      { parent },
    )
    await vi.waitFor(() => { expect(subagents.startActivation).toHaveBeenCalled() })
    await vi.waitFor(async () => { expect(await ctx.harnessScheduler.steerRun(run.runId, 'also lint')).toBe(true) })
    subagents.sendMessage.mockRejectedValueOnce(new Error('child is gone'))
    await expect(ctx.harnessScheduler.steerRun(run.runId, 'again')).resolves.toBe(false)
    outcome.resolve({ output: [{ type: 'text', text: 'all green' }], stopReason: 'completed' })
    await expect(ctx.harnessScheduler.waitForRun(run.runId)).resolves.toMatchObject({ status: 'completed', output: 'all green' })

    subagents.startActivation.mockRejectedValueOnce(new Error('provider refused'))
    const refused = ctx.harnessScheduler.dispatch(
      { prompt: 'Fix tests', label: 'refused-run', preferredHarness: 'claude-code', allowFailover: false },
      { parent },
    )
    await expect(ctx.harnessScheduler.waitForRun(refused.runId))
      .resolves.toMatchObject({ status: 'failed', diagnostic: 'provider refused' })

    const interrupted = Promise.withResolvers<{ output: { type: 'text'; text: string }[]; stopReason: 'completed' }>()
    subagents.startActivation.mockResolvedValueOnce({ childId: 'child-2', result: interrupted.promise, dispose: vi.fn(async () => {}) })
    const cancelled = ctx.harnessScheduler.dispatch(
      { prompt: 'Fix tests', label: 'cancelled-run', preferredHarness: 'claude-code', allowFailover: false },
      { parent },
    )
    await vi.waitFor(() => { expect(subagents.startActivation).toHaveBeenCalledTimes(3) })
    await new Promise(resolve => setImmediate(resolve))
    await ctx.harnessScheduler.cancelRun(cancelled.runId)
    expect(subagents.interrupt).toHaveBeenCalledWith('child-2', { kind: 'ancestor', agent: parent })
    interrupted.resolve({ output: [], stopReason: 'completed' })
    await expect(ctx.harnessScheduler.waitForRun(cancelled.runId)).resolves.toMatchObject({ status: 'cancelled' })
  })
})
