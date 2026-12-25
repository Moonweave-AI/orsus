// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { Context } from '@moonweaveai/cordis'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { en, zh } from '../src/client/locales.ts'
import {
  createHarnessFleetController,
  createHarnessFleetMonitor,
  EMPTY_HARNESS_FLEET_STATE,
  followFleetStream,
  toReadOnlyFleetActions,
  type HarnessFleetActions,
  type HarnessFleetDescriptor,
  type HarnessFleetDiffSummary,
  type HarnessFleetFamily,
  type HarnessFleetFanOutGroup,
  type HarnessFleetRemoteClient,
  type HarnessFleetRunRecord,
  type HarnessFleetState,
} from '../src/client/harness-fleet-store.ts'
import { SwarmComposerTrack } from '../src/client/SwarmComposerTrack.tsx'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const t = makeTranslate(en)

/** An external CLI harness the Host probed and did not find. */
function missingCli(
  entry: Pick<HarnessFleetDescriptor, 'displayName' | 'description' | 'protocol' | 'command' | 'args'>
    & { readonly id: Exclude<HarnessFleetFamily, 'orsus' | 'acp-custom'> },
): HarnessFleetDescriptor {
  return {
    ...entry,
    family: entry.id,
    providerName: entry.id,
    custom: false,
    capabilities: {
      streaming: true,
      worktree: true,
      steer: true,
      approvalForwarding: true,
      mcp: true,
      structuredDiff: true,
    },
    health: 'missing',
    installed: false,
    auth: { ready: false, method: 'none' },
    activeSlots: 0,
    maxSlots: 2,
  }
}

const PROBED_HARNESSES: readonly HarnessFleetDescriptor[] = [
  {
    id: 'orsus',
    family: 'orsus',
    displayName: 'Orsus Native',
    description: 'Built-in Orsus in-process and managed native agent harness',
    protocol: 'native',
    command: 'orsus',
    args: [],
    providerName: 'spawn',
    custom: false,
    capabilities: {
      streaming: true,
      worktree: true,
      steer: true,
      approvalForwarding: true,
      mcp: true,
      structuredDiff: true,
    },
    health: 'ready',
    installed: true,
    version: '0.1.0-beta.1',
    auth: { ready: true, method: 'native', detail: 'Orsus built-in runtime' },
    activeSlots: 0,
    maxSlots: 2,
  },
  missingCli({
    id: 'claude-code',
    displayName: 'Claude Code',
    description: 'Anthropic Claude Code CLI and official Agent SDK harness',
    protocol: 'claude-sdk',
    command: 'claude',
    args: [],
  }),
  missingCli({
    id: 'codex',
    displayName: 'Codex CLI',
    description: 'OpenAI Codex CLI over the official app-server protocol',
    protocol: 'codex-app-server',
    command: 'codex',
    args: ['app-server', '--stdio'],
  }),
  missingCli({
    id: 'opencode',
    displayName: 'OpenCode',
    description: 'OpenCode CLI coding agent over Agent Client Protocol (ACP)',
    protocol: 'acp',
    command: 'opencode',
    args: ['acp'],
  }),
  missingCli({
    id: 'antigravity',
    displayName: 'Antigravity',
    description: 'Antigravity CLI (agy) over Agent Client Protocol (ACP)',
    protocol: 'acp',
    command: 'agy',
    args: ['acp'],
  }),
  missingCli({
    id: 'gemini-cli',
    displayName: 'Gemini CLI',
    description: 'Google Gemini CLI coding agent over Agent Client Protocol (ACP)',
    protocol: 'acp',
    command: 'gemini',
    args: ['--experimental-acp'],
  }),
]

const SAMPLE_HARNESSES: readonly HarnessFleetDescriptor[] = [
  ...PROBED_HARNESSES.map((entry) => {
    if (entry.id === 'claude-code') {
      return {
        ...entry,
        health: 'ready' as const,
        installed: true,
        version: '2.1.4',
        auth: { ready: true, method: 'env' as const, detail: 'Configured via ANTHROPIC_API_KEY' },
        latencyMs: 14,
        activeSlots: 1,
        maxSlots: 2,
      }
    }
    if (entry.id === 'codex') {
      return {
        ...entry,
        health: 'unauthenticated' as const,
        installed: true,
        version: '0.153.4',
        auth: { ready: false, method: 'none' as const, detail: 'Sign in via codex' },
      }
    }
    return entry
  }),
  {
    id: 'my-acp',
    family: 'acp-custom',
    displayName: 'Acme ACP',
    description: 'Custom ACP engine',
    protocol: 'acp',
    command: 'acme-acp',
    args: ['acp'],
    providerName: 'my-acp',
    custom: true,
    capabilities: {
      streaming: true,
      worktree: true,
      steer: true,
      approvalForwarding: true,
      mcp: true,
      structuredDiff: true,
    },
    health: 'ready',
    installed: true,
    version: '1.0.0',
    auth: { ready: true, method: 'env', detail: 'Configured via ACME_KEY' },
    activeSlots: 0,
    maxSlots: 2,
  },
]

const SAMPLE_DIFF: HarnessFleetDiffSummary = {
  filesChanged: 1,
  insertions: 8,
  deletions: 2,
  files: [{ path: 'src/router.ts', insertions: 8, deletions: 2, status: 'modified' }],
  patch: 'diff --git a/src/router.ts b/src/router.ts\n@@ -1,2 +1,8 @@\n-old line\n+new winner line',
  branch: 'harness-claude-code-abc123',
}

const SAMPLE_RUNS: readonly HarnessFleetRunRecord[] = [
  {
    runId: 'hrun-1',
    fanOutId: 'fanout-1',
    harnessId: 'claude-code',
    family: 'claude-code',
    providerName: 'claude-code',
    label: 'Rate limiter (Claude Code)',
    prompt: 'Implement rate limiter',
    priority: 'high',
    status: 'completed',
    createdAt: 1_000,
    startedAt: 1_010,
    endedAt: 2_500,
    cwd: '/Users/dev/.orsus/worktrees/abc123/harness-claude-code-abc123',
    worktreePath: '/Users/dev/.orsus/worktrees/abc123/harness-claude-code-abc123',
    worktreeBranch: 'harness-claude-code-abc123',
    workspaceLabel: 'Main Repo',
    sessionId: 'fleet-ses-1',
    mode: 'compare',
    outputPreview: 'Implemented sliding window limiter',
    output: 'Implemented sliding window limiter',
    telemetry: { inputTokens: 400, outputTokens: 200, totalTokens: 600, costUsd: 0.012 },
    diff: SAMPLE_DIFF,
    steeredCount: 0,
    paused: false,
  },
  {
    runId: 'hrun-2',
    fanOutId: 'fanout-1',
    harnessId: 'orsus',
    family: 'orsus',
    providerName: 'spawn',
    label: 'Rate limiter (Orsus Native)',
    prompt: 'Implement rate limiter',
    priority: 'high',
    status: 'running',
    createdAt: 1_000,
    startedAt: 1_015,
    cwd: '/Users/dev/.orsus/worktrees/abc123/harness-orsus-def456',
    worktreePath: '/Users/dev/.orsus/worktrees/abc123/harness-orsus-def456',
    worktreeBranch: 'harness-orsus-def456',
    workspaceLabel: 'Main Repo',
    sessionId: 'fleet-ses-2',
    mode: 'compare',
    outputPreview: 'Drafting token bucket...',
    output: 'Drafting token bucket...',
    telemetry: { inputTokens: 300, outputTokens: 150, totalTokens: 450, costUsd: 0.008 },
    steeredCount: 1,
    paused: false,
  },
]

const SAMPLE_FANOUTS: readonly HarnessFleetFanOutGroup[] = [
  {
    fanOutId: 'fanout-1',
    prompt: 'Implement rate limiter',
    label: 'Rate limiter',
    createdAt: 1_000,
    isolateWorktree: true,
    runIds: ['hrun-1', 'hrun-2'],
    status: 'running',
  },
]

function makeActions() {
  return {
    refresh: vi.fn().mockResolvedValue(undefined),
    probeHarnesses: vi.fn().mockResolvedValue(undefined),
    registerCustomHarness: vi.fn().mockResolvedValue(true),
    removeCustomHarness: vi.fn().mockResolvedValue(true),
    dispatchRun: vi.fn().mockResolvedValue(SAMPLE_RUNS[0]),
    fanOutRuns: vi.fn<HarnessFleetActions['fanOutRuns']>().mockResolvedValue(SAMPLE_FANOUTS[0]),
    steerRun: vi.fn().mockResolvedValue(true),
    pauseRun: vi.fn().mockResolvedValue(true),
    resumeRun: vi.fn().mockResolvedValue(true),
    cancelRun: vi.fn().mockResolvedValue(true),
    loadRunDiff: vi.fn().mockResolvedValue(SAMPLE_DIFF),
    acceptRunWorktree: vi.fn().mockResolvedValue({
      runId: 'hrun-solo',
      action: 'accepted',
      mergedBranch: 'harness-codex-solo',
      disposedWorktree: '/Users/dev/.orsus/worktrees/abc123/harness-codex-solo',
      diff: SAMPLE_DIFF,
    }),
    discardRunWorktree: vi.fn().mockResolvedValue({
      runId: 'hrun-solo',
      action: 'discarded',
      disposedWorktree: '/Users/dev/.orsus/worktrees/abc123/harness-codex-solo',
    }),
    resolveFleetApproval: vi.fn().mockResolvedValue(true),
    acceptFanOutWinner: vi.fn().mockResolvedValue({
      fanOutId: 'fanout-1',
      winnerRunId: 'hrun-1',
      mergedBranch: 'harness-claude-code-abc123',
      disposedWorktrees: ['/Users/dev/.orsus/worktrees/abc123/harness-orsus-def456'],
      diff: SAMPLE_DIFF,
    }),
  } satisfies HarnessFleetActions
}

describe('Harness Fleet Console UI & Store (Paradev + Paseo)', () => {
  it('keeps bilingual en and zh Harness Fleet keys in exact 1:1 parity', () => {
    expect(Object.keys(en).sort()).toEqual(Object.keys(zh).sort())
  })

  it('connects createHarnessFleetController to remote RPC envelopes and exposes all actions', async () => {
    const ctx = new Context()
    const remote = {
      listHarnesses: vi.fn().mockResolvedValue({ ok: true, value: SAMPLE_HARNESSES }),
      probeHarnesses: vi.fn().mockResolvedValue({ ok: true, value: SAMPLE_HARNESSES }),
      registerCustomHarness: vi.fn().mockResolvedValue({ ok: true, value: SAMPLE_HARNESSES[6] }),
      removeCustomHarness: vi.fn().mockResolvedValue({ ok: true, value: { removed: true } }),
      listRuns: vi.fn().mockResolvedValue({
        ok: true,
        value: {
          harnesses: SAMPLE_HARNESSES,
          runs: SAMPLE_RUNS,
          fanOuts: SAMPLE_FANOUTS,
          budget: {
            totalInputTokens: 700,
            totalOutputTokens: 350,
            totalTokens: 1_050,
            totalCostUsd: 0.02,
            byHarness: {},
          },
        },
      }),
      dispatchRun: vi.fn().mockResolvedValue({ ok: true, value: SAMPLE_RUNS[0] }),
      fanOutRuns: vi.fn().mockResolvedValue({ ok: true, value: SAMPLE_FANOUTS[0] }),
      steerRun: vi.fn().mockResolvedValue({ ok: true, value: { accepted: true } }),
      pauseRun: vi.fn().mockResolvedValue({ ok: true, value: { paused: true } }),
      resumeRun: vi.fn().mockResolvedValue({ ok: true, value: { paused: false } }),
      cancelRun: vi.fn().mockResolvedValue({ ok: true, value: { cancelled: true } }),
      getRunDiff: vi.fn().mockResolvedValue({ ok: true, value: SAMPLE_DIFF }),
      acceptFanOutWinner: vi.fn().mockResolvedValue({
        ok: true,
        value: {
          fanOutId: 'fanout-1',
          winnerRunId: 'hrun-1',
          mergedBranch: 'harness-claude-code-abc123',
          disposedWorktrees: [],
        },
      }),
    } satisfies HarnessFleetRemoteClient

    const controller = createHarnessFleetController(ctx, remote)
    await controller.refresh()
    expect(controller.store.getSnapshot().harnesses).toHaveLength(7)
    expect(controller.store.getSnapshot().runs).toHaveLength(2)

    await controller.probeHarnesses('claude-code')
    expect(remote.probeHarnesses).toHaveBeenCalledWith({ harnessId: 'claude-code', force: true })

    expect(await controller.steerRun('hrun-2', 'Add unit tests')).toBe(true)
    expect(remote.steerRun).toHaveBeenCalledWith('hrun-2', 'Add unit tests')

    const diff = await controller.loadRunDiff('hrun-1')
    expect(diff?.filesChanged).toBe(1)

    await controller.acceptFanOutWinner('fanout-1', 'hrun-1')
    expect(remote.acceptFanOutWinner).toHaveBeenCalledWith('fanout-1', 'hrun-1')
    await ctx.fiber.dispose()
  })

  it('ingests live watchFleet stream frames into HarnessFleetController store', async () => {
    const ctx = new Context()
    async function* fakeStream() {
      yield {
        kind: 'snapshot' as const,
        snapshot: {
          harnesses: SAMPLE_HARNESSES,
          runs: SAMPLE_RUNS,
          fanOuts: SAMPLE_FANOUTS,
          budget: {
            totalInputTokens: 700,
            totalOutputTokens: 350,
            totalTokens: 1_050,
            totalCostUsd: 0.02,
            byHarness: {},
          },
          pendingApprovals: [],
          defaultCwd: '/repo',
          workspaces: [{ id: 'ws-main', label: 'Main Repo', cwd: '/repo', isGitRepo: true, defaultBranch: 'main' }],
        },
      }
      yield {
        kind: 'run-event' as const,
        event: {
          kind: 'output-chunk',
          runId: 'hrun-2',
          harnessId: 'orsus',
          timestamp: 1_500,
          text: ' streamed-chunk',
        },
      }
      yield {
        kind: 'approvals' as const,
        pendingApprovals: [
          {
            approvalId: 'appr-live',
            runId: 'hrun-2',
            harnessId: 'orsus',
            toolName: 'fs_write',
            riskLevel: 'medium' as const,
            reason: 'Edit config file',
            createdAt: 1_510,
          },
        ],
      }
    }

    const remote = {
      listHarnesses: vi.fn().mockResolvedValue({ ok: true, value: SAMPLE_HARNESSES }),
      probeHarnesses: vi.fn().mockResolvedValue({ ok: true, value: SAMPLE_HARNESSES }),
      registerCustomHarness: vi.fn().mockResolvedValue({ ok: true, value: SAMPLE_HARNESSES[6] }),
      removeCustomHarness: vi.fn().mockResolvedValue({ ok: true, value: { removed: true } }),
      listRuns: vi.fn().mockResolvedValue({
        ok: true,
        value: {
          harnesses: SAMPLE_HARNESSES,
          runs: SAMPLE_RUNS,
          fanOuts: SAMPLE_FANOUTS,
          budget: {
            totalInputTokens: 700,
            totalOutputTokens: 350,
            totalTokens: 1_050,
            totalCostUsd: 0.02,
            byHarness: {},
          },
          pendingApprovals: [],
          defaultCwd: '/repo',
          workspaces: [{ id: 'ws-main', label: 'Main Repo', cwd: '/repo', isGitRepo: true, defaultBranch: 'main' }],
        },
      }),
      dispatchRun: vi.fn().mockResolvedValue({ ok: true, value: SAMPLE_RUNS[0] }),
      fanOutRuns: vi.fn().mockResolvedValue({ ok: true, value: SAMPLE_FANOUTS[0] }),
      steerRun: vi.fn().mockResolvedValue({ ok: true, value: { accepted: true } }),
      pauseRun: vi.fn().mockResolvedValue({ ok: true, value: { paused: true } }),
      resumeRun: vi.fn().mockResolvedValue({ ok: true, value: { paused: false } }),
      cancelRun: vi.fn().mockResolvedValue({ ok: true, value: { cancelled: true } }),
      getRunDiff: vi.fn().mockResolvedValue({ ok: true, value: SAMPLE_DIFF }),
      acceptRunWorktree: vi.fn().mockResolvedValue({
        ok: true,
        value: { runId: 'hrun-1', action: 'accepted', mergedBranch: 'harness-claude-code-abc123' },
      }),
      discardRunWorktree: vi.fn().mockResolvedValue({
        ok: true,
        value: { runId: 'hrun-1', action: 'discarded' },
      }),
      resolveFleetApproval: vi.fn().mockResolvedValue({
        ok: true,
        value: { approvalId: 'appr-live', resolved: true, decision: 'allow' },
      }),
      acceptFanOutWinner: vi.fn().mockResolvedValue({
        ok: true,
        value: { fanOutId: 'fanout-1', winnerRunId: 'hrun-1', mergedBranch: 'harness-claude-code-abc123', disposedWorktrees: [] },
      }),
      watchFleet: vi.fn().mockReturnValue(fakeStream()),
    } satisfies HarnessFleetRemoteClient

    const controller = createHarnessFleetController(ctx, remote)
    await waitFor(() => {
      const snap = controller.store.getSnapshot()
      expect(snap.pendingApprovals).toHaveLength(1)
      expect(snap.pendingApprovals[0]?.approvalId).toBe('appr-live')
      expect(snap.runs.find(r => r.runId === 'hrun-2')?.output).toContain('streamed-chunk')
    })

    if (!controller.resolveFleetApproval || !controller.acceptRunWorktree || !controller.discardRunWorktree) {
      throw new Error('Expected fleet controller action handlers to be defined')
    }
    expect(await controller.resolveFleetApproval('appr-live', 'allow')).toBe(true)
    expect(remote.resolveFleetApproval).toHaveBeenCalledWith('appr-live', 'allow')
    await controller.acceptRunWorktree('hrun-1')
    expect(remote.acceptRunWorktree).toHaveBeenCalledWith('hrun-1')
    await controller.discardRunWorktree('hrun-1')
    expect(remote.discardRunWorktree).toHaveBeenCalledWith('hrun-1')
    await ctx.fiber.dispose()
  })

  it('opens the fleet stream again after it ended or failed, slower while nothing arrives', async () => {
    vi.useFakeTimers()
    try {
      const frame = { kind: 'approvals' as const, pendingApprovals: [] }
      const opened: number[] = []
      const start = Date.now()
      const open = vi.fn(() => {
        opened.push(Date.now() - start)
        const attempt = opened.length
        return (async function* () {
          if (attempt === 1) yield frame
          else if (attempt === 4) yield { ok: true as const, value: frame }
          else throw new Error('connection lost')
        })()
      })
      const stop = new AbortController()
      const frames = vi.fn()
      const ended = vi.fn()
      const reading = followFleetStream(open, stop.signal, { frame: frames, ended })
      await vi.advanceTimersByTimeAsync(40_000)
      expect(opened.slice(0, 5)).toEqual([0, 2_500, 7_500, 17_500, 20_000])
      expect(frames).toHaveBeenCalledTimes(2)
      expect(ended).toHaveBeenCalledTimes(opened.length)
      stop.abort()
      await reading
      const last = opened.length
      await vi.advanceTimersByTimeAsync(300_000)
      expect(opened).toHaveLength(last)
      // A Host without a stream is asked once.
      const none = vi.fn(() => undefined)
      await followFleetStream(none, new AbortController().signal, { frame: frames, ended })
      expect(none).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('shows a paused run as paused and does not count it as working', () => {
    const paused: HarnessFleetState = {
      ...EMPTY_HARNESS_FLEET_STATE,
      connected: true,
      harnesses: SAMPLE_HARNESSES,
      runs: SAMPLE_RUNS.map(run => run.runId === 'hrun-2' ? { ...run, status: 'paused' as const } : run),
    }
    const { container } = render(
      <SwarmComposerTrack
        sessionId={'ses-lead' as SessionId}
        useSessionStatus={select => select(new Map())}
        useProjection={() => undefined}
        useHarnessFleet={select => select(paused)}
        openSession={vi.fn()}
        openFleet={vi.fn()}
        t={t}
      />,
    )
    const pill = container.querySelector('[data-track-pill="fleet:hrun-2"]')
    expect(pill?.getAttribute('data-track-state')).toBe('paused')
    expect(pill?.textContent).toContain(en['track.paused'])
    expect(container.querySelector('[data-track-toggle="true"]')?.textContent).toBe(en['track.title'])
  })

  it('hides SwarmComposerTrack completely when idle and renders compact live pills when active', () => {
    const openSession = vi.fn()
    const openFleet = vi.fn()
    const sessionId = 'ses-lead' as SessionId

    // 1. Idle -> renders null!
    const { container: idleContainer } = render(
      <SwarmComposerTrack
        sessionId={sessionId}
        useSessionStatus={select => select(new Map())}
        useProjection={() => undefined}
        useHarnessFleet={select => select(EMPTY_HARNESS_FLEET_STATE)}
        openSession={openSession}
        openFleet={openFleet}
        t={t}
      />,
    )
    expect(idleContainer.firstChild).toBeNull()

    // 2. Active parallel workspace runs -> shows collapsible live pills with diff stats!
    const activeState: HarnessFleetState = {
      ...EMPTY_HARNESS_FLEET_STATE,
      connected: true,
      harnesses: SAMPLE_HARNESSES,
      runs: SAMPLE_RUNS,
      diffsByRunId: { 'hrun-1': SAMPLE_DIFF },
    }
    const { container } = render(
      <SwarmComposerTrack
        sessionId={sessionId}
        useSessionStatus={select => select(new Map())}
        useProjection={() => undefined}
        useHarnessFleet={select => select(activeState)}
        openSession={openSession}
        openFleet={openFleet}
        t={t}
      />,
    )

    expect(container.querySelector('[data-composer-subagents-track="true"]')).not.toBeNull()
    const reviewPill = container.querySelector('[data-track-pill="fleet:hrun-1"]')
    const runningPill = container.querySelector('[data-track-pill="fleet:hrun-2"]')
    expect(reviewPill?.textContent).toContain('Claude Code')
    expect(reviewPill?.textContent).toContain('+8')
    expect(reviewPill?.textContent).toContain('-2')
    expect(runningPill?.textContent).toContain('Orsus Native')
    expect(runningPill?.textContent).toContain('working')

    fireEvent.click(reviewPill as Element)
    expect(openSession).toHaveBeenCalledWith('fleet-ses-1', undefined)

    fireEvent.click(container.querySelector('[data-track-open-fleet="true"]') as Element)
    expect(openFleet).toHaveBeenCalledTimes(1)

    // Collapsible toggle hides pills cleanly.
    fireEvent.click(container.querySelector('[data-track-toggle="true"]') as Element)
    expect(container.querySelector('[data-track-pills="true"]')).toBeNull()
  })

  it('exposes only frozen read-only methods on createHarnessFleetMonitor and toReadOnlyFleetActions', () => {
    const ctx = new Context()
    const monitor = createHarnessFleetMonitor(ctx, {
      listHarnesses: () => Promise.resolve([]),
      listRuns: () => Promise.resolve({
        harnesses: [],
        runs: [],
        fanOuts: [],
        budget: { totalInputTokens: 0, totalOutputTokens: 0, totalTokens: 0, totalCostUsd: 0, byHarness: {} },
      }),
      getRunDiff: () => Promise.resolve({ filesChanged: 0, insertions: 0, deletions: 0, files: [], patch: '' }),
    })
    expect(Object.isFrozen(monitor)).toBe(true)
    expect(Object.keys(monitor).sort()).toEqual(['loadRunDiff', 'refresh', 'store'])
    for (const forbidden of [
      'dispatchRun', 'fanOutRuns', 'steerRun', 'pauseRun', 'resumeRun', 'cancelRun',
      'probeHarnesses', 'registerCustomHarness', 'removeCustomHarness',
      'acceptFanOutWinner', 'acceptRunWorktree', 'discardRunWorktree', 'resolveFleetApproval',
    ]) {
      expect(forbidden in monitor, forbidden).toBe(false)
    }

    const projected = toReadOnlyFleetActions(makeActions())
    expect(Object.isFrozen(projected)).toBe(true)
    expect(Object.keys(projected).sort()).toEqual(['loadRunDiff', 'refresh'])
    expect('cancelRun' in projected).toBe(false)
    return ctx.fiber.dispose()
  })
})
