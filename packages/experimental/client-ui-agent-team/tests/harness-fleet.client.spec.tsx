// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { Context } from '@moonweaveai/cordis'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { en, zh } from '../src/client/locales.ts'
import {
  createHarnessFleetController,
  createHarnessFleetMonitor,
  EMPTY_HARNESS_FLEET_STATE,
  toReadOnlyFleetActions,
  type HarnessFleetActions,
  type HarnessFleetDescriptor,
  type HarnessFleetDiffSummary,
  type HarnessFleetFanOutGroup,
  type HarnessFleetRemoteClient,
  type HarnessFleetRunRecord,
  type HarnessFleetState,
} from '../src/client/harness-fleet-store.ts'
import { HarnessFleetView } from '../src/client/views/HarnessFleetView.tsx'
import { SwarmComposerTrack } from '../src/client/SwarmComposerTrack.tsx'
import { SwarmWorkbench } from '../src/client/SwarmWorkbench.tsx'
import { buildPreviewSwarmModel } from '../src/client/swarm-data.ts'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const t = makeTranslate(en)

const SAMPLE_HARNESSES: readonly HarnessFleetDescriptor[] = [
  ...EMPTY_HARNESS_FLEET_STATE.harnesses.map((entry) => {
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
    expect(en['harness.tab']).toBe('Harness Fleet')
    expect(zh['harness.tab']).toBe('引擎编排')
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

  it('renders Paradev/Paseo single-bar launcher with 3 intents, workspace/engine pills, engine settings drawer, and split diff viewer', async () => {
    const actions = makeActions()
    const onOpenSession = vi.fn()
    const state: HarnessFleetState = {
      connected: true,
      loading: false,
      probing: false,
      dispatching: false,
      error: null,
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
      diffsByRunId: { 'hrun-1': SAMPLE_DIFF },
      loadingDiffRunIds: [],
      acceptingFanOutId: null,
      busyWorktreeRunId: null,
      pendingApprovals: [],
      defaultCwd: '/repo/main',
      workspaces: [
        { id: 'ws-main', label: 'Main Repo', cwd: '/repo/main', isGitRepo: true, defaultBranch: 'main' },
        { id: 'ws-notes', label: 'Plain Notes', cwd: '/Users/dev/notes', isGitRepo: false },
      ],
    }

    const { container } = render(
      <HarnessFleetView state={state} actions={actions} onOpenSession={onOpenSession} t={t} />,
    )

    // 1. No legacy 7-field checkbox / priority / permission dropdown wall!
    expect(container.querySelector('[data-dispatch-priority]')).toBeNull()
    expect(container.querySelector('[data-dispatch-permission]')).toBeNull()
    expect(container.querySelector('[data-dispatch-cwd-select]')).toBeNull()

    // Workspace pill shows human-readable label only (never raw filesystem path).
    const wsPill = container.querySelector('[data-workspace-pill="true"]')
    expect(wsPill?.textContent).toContain('Main Repo')
    expect(wsPill?.textContent).not.toContain('/repo/main')

    // 2. Engine pill disables uninstalled & unauthenticated engines so users never blind-dispatch.
    fireEvent.click(container.querySelector('[data-engine-pill="true"]') as Element)
    expect((container.querySelector('[data-engine-option="antigravity"]') as HTMLButtonElement).disabled).toBe(true)
    expect((container.querySelector('[data-engine-option="codex"]') as HTMLButtonElement).disabled).toBe(true)
    expect((container.querySelector('[data-engine-option="claude-code"]') as HTMLButtonElement).disabled).toBe(false)
    fireEvent.click(container.querySelector('[data-engine-option="claude-code"]') as Element)

    // 3. Compare intent automatically dispatches top 2 ready engines side-by-side!
    fireEvent.click(container.querySelector('[data-launcher-intent="compare"]') as Element)
    fireEvent.change(container.querySelector('[data-dispatch-prompt="true"]') as Element, {
      target: { value: 'Build cache layer' },
    })
    await act(async () => {
      fireEvent.click(container.querySelector('[data-dispatch-submit="true"]') as Element)
    })
    expect(actions.fanOutRuns).toHaveBeenCalledWith(expect.objectContaining({
      prompt: 'Build cache layer',
      cwd: '/repo/main',
      isolateWorktree: true,
      mode: 'compare',
    }))
    const [fanOutInput] = actions.fanOutRuns.mock.calls[0] ?? []
    expect(fanOutInput?.harnessIds).toHaveLength(2)
    expect(fanOutInput?.harnessIds).toContain('claude-code')

    // 4. Advisor intent launches read-only review without worktree isolation.
    fireEvent.click(container.querySelector('[data-launcher-intent="advisor"]') as Element)
    fireEvent.change(container.querySelector('[data-dispatch-prompt="true"]') as Element, {
      target: { value: 'Review auth middleware' },
    })
    await act(async () => {
      fireEvent.click(container.querySelector('[data-dispatch-submit="true"]') as Element)
    })
    expect(actions.dispatchRun).toHaveBeenCalledWith(expect.objectContaining({
      prompt: 'Review auth middleware',
      mode: 'advisor',
      readOnly: true,
      isolateWorktree: false,
    }))

    // 5. Switching to non-Git workspace automatically disables isolateWorktree on Auto intent.
    fireEvent.click(container.querySelector('[data-workspace-pill="true"]') as Element)
    fireEvent.click(container.querySelector('[data-workspace-option="ws-notes"]') as Element)
    fireEvent.click(container.querySelector('[data-launcher-intent="auto"]') as Element)
    fireEvent.change(container.querySelector('[data-dispatch-prompt="true"]') as Element, {
      target: { value: 'Summarize notes' },
    })
    await act(async () => {
      fireEvent.click(container.querySelector('[data-dispatch-submit="true"]') as Element)
    })
    expect(actions.dispatchRun).toHaveBeenLastCalledWith(expect.objectContaining({
      prompt: 'Summarize notes',
      cwd: '/Users/dev/notes',
      isolateWorktree: false,
      mode: 'auto',
    }))

    // 6. Discreet Engine Settings drawer handles Re-Probe All, Remove Custom, and Add Custom ACP/CLI.
    fireEvent.click(container.querySelector('[data-harness-engine-config="true"]') as Element)
    expect(container.querySelectorAll('[data-harness-card]')).toHaveLength(7)
    fireEvent.click(container.querySelector('[data-harness-reprobe-all="true"]') as Element)
    expect(actions.probeHarnesses).toHaveBeenCalledTimes(1)
    fireEvent.click(container.querySelector('[data-harness-remove="my-acp"]') as Element)
    expect(actions.removeCustomHarness).toHaveBeenCalledWith('my-acp')

    fireEvent.click(container.querySelector('[data-harness-add-custom="true"]') as Element)
    fireEvent.change(container.querySelector('[data-custom-harness-id="true"]') as Element, { target: { value: 'local-acp' } })
    fireEvent.change(container.querySelector('[data-custom-harness-name="true"]') as Element, { target: { value: 'Local ACP' } })
    fireEvent.change(container.querySelector('[data-custom-harness-command="true"]') as Element, { target: { value: 'local-agent' } })
    fireEvent.change(container.querySelector('[data-custom-harness-args="true"]') as Element, { target: { value: 'acp --stdio' } })
    await act(async () => {
      fireEvent.click(container.querySelector('[data-custom-harness-submit="true"]') as Element)
    })
    await waitFor(() => {
      expect(actions.registerCustomHarness).toHaveBeenCalledWith(expect.objectContaining({
        id: 'local-acp',
        displayName: 'Local ACP',
        command: 'local-agent',
        args: ['acp', '--stdio'],
      }))
    })

    // 7. Workspace card actions: Open Chat, Changes Split View + Steer, Cancel, Accept Winner.
    fireEvent.click(container.querySelector('[data-card-open-session="hrun-1"]') as Element)
    expect(onOpenSession).toHaveBeenCalledWith('fleet-ses-1')

    fireEvent.click(container.querySelector('[data-card-view-changes="hrun-1"]') as Element)
    expect(container.querySelector('[data-changes-split-view="hrun-1"]')).not.toBeNull()
    expect(screen.getByText('+new winner line')).toBeTruthy()

    // Open split view for running hrun-2 and steer via Output tab.
    fireEvent.click(container.querySelector('[data-card-view-changes="hrun-2"]') as Element)
    fireEvent.click(container.querySelector('[data-split-tab="output"]') as Element)
    fireEvent.change(container.querySelector('[data-steer-input="hrun-2"]') as Element, {
      target: { value: 'Use atomic counters' },
    })
    await act(async () => {
      fireEvent.click(container.querySelector('[data-steer-submit="hrun-2"]') as Element)
    })
    expect(actions.steerRun).toHaveBeenCalledWith('hrun-2', 'Use atomic counters')

    fireEvent.click(container.querySelector('[data-run-cancel="hrun-2"]') as Element)
    expect(actions.cancelRun).toHaveBeenCalledWith('hrun-2')

    fireEvent.click(container.querySelector('[data-accept-winner="fanout-1:hrun-1"]') as Element)
    expect(actions.acceptFanOutWinner).toHaveBeenCalledWith('fanout-1', 'hrun-1')
  })

  it('supports pending approvals, solo worktree accept/archive, and full output inspection in Split View', () => {
    const longOutput = `${'A'.repeat(420)} TAIL_UNTRUNCATED_MARKER`
    const actions = makeActions()
    const soloRun: HarnessFleetRunRecord = {
      runId: 'hrun-solo',
      harnessId: 'claude-code',
      family: 'claude-code',
      providerName: 'claude-code',
      label: 'Solo refactor',
      prompt: 'Refactor module',
      priority: 'normal',
      status: 'completed',
      createdAt: 2_000,
      startedAt: 2_010,
      endedAt: 3_000,
      cwd: '/Users/dev/.orsus/worktrees/abc123/harness-claude-solo',
      worktreePath: '/Users/dev/.orsus/worktrees/abc123/harness-claude-solo',
      worktreeBranch: 'harness-claude-solo',
      workspaceLabel: 'App Workspace',
      sessionId: 'fleet-solo-1',
      outputPreview: longOutput.slice(0, 360),
      output: longOutput,
      telemetry: { inputTokens: 120, outputTokens: 80, totalTokens: 200, costUsd: 0.004 },
      diff: SAMPLE_DIFF,
      steeredCount: 0,
      paused: false,
      permissionMode: 'auto',
      toolCalls: [
        { toolName: 'shell', callId: 'tc-1', status: 'completed', summary: 'pnpm test', timestamp: 2_200 },
      ],
    }

    const state: HarnessFleetState = {
      connected: true,
      loading: false,
      probing: false,
      dispatching: false,
      error: null,
      harnesses: SAMPLE_HARNESSES,
      runs: [soloRun],
      fanOuts: [],
      budget: {
        totalInputTokens: 120,
        totalOutputTokens: 80,
        totalTokens: 200,
        totalCostUsd: 0.004,
        byHarness: {},
      },
      diffsByRunId: { 'hrun-solo': SAMPLE_DIFF },
      loadingDiffRunIds: [],
      acceptingFanOutId: null,
      busyWorktreeRunId: null,
      pendingApprovals: [
        {
          approvalId: 'appr-1',
          runId: 'hrun-solo',
          harnessId: 'claude-code',
          toolName: 'shell',
          riskLevel: 'high',
          reason: 'Run destructive migration command',
          createdAt: 2_100,
        },
      ],
      defaultCwd: '/repo',
      workspaces: [{ id: 'ws-app', label: 'App Workspace', cwd: '/workspaces/app', isGitRepo: true, defaultBranch: 'main' }],
    }

    const { container } = render(<HarnessFleetView state={state} actions={actions} t={t} />)

    // Pending approval allow & deny actions
    expect(container.querySelector('[data-fleet-approvals="true"]')).not.toBeNull()
    fireEvent.click(container.querySelector('[data-approval-allow="appr-1"]') as Element)
    expect(actions.resolveFleetApproval).toHaveBeenCalledWith('appr-1', 'allow')
    fireEvent.click(container.querySelector('[data-approval-deny="appr-1"]') as Element)
    expect(actions.resolveFleetApproval).toHaveBeenCalledWith('appr-1', 'deny')

    // Open Changes Split View -> Output tab shows full output > 360 chars + tool calls.
    fireEvent.click(container.querySelector('[data-card-view-changes="hrun-solo"]') as Element)
    fireEvent.click(container.querySelector('[data-split-tab="output"]') as Element)
    expect(container.querySelector('[data-run-full-output="hrun-solo"]')?.textContent).toContain('TAIL_UNTRUNCATED_MARKER')
    expect(container.querySelector('[data-run-tool-calls="hrun-solo"]')?.textContent).toContain('shell')

    // Solo worktree Accept & Merge + Archive buttons
    fireEvent.click(container.querySelector('[data-run-accept-worktree="hrun-solo"]') as Element)
    expect(actions.acceptRunWorktree).toHaveBeenCalledWith('hrun-solo')
    fireEvent.click(container.querySelector('[data-run-discard-worktree="hrun-solo"]') as Element)
    expect(actions.discardRunWorktree).toHaveBeenCalledWith('hrun-solo')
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

  it('integrates the Harness Fleet tab inside SwarmWorkbench without disturbing the 15 Affect-UI views', () => {
    const model = buildPreviewSwarmModel(t)
    const { container } = render(<SwarmWorkbench model={model} t={t} />)
    const tab = container.querySelector('[data-swarm-tab="harness-fleet"]')
    expect(tab).not.toBeNull()
    fireEvent.click(tab as Element)
    expect(container.querySelector('[data-swarm-view="harness-fleet"]')).not.toBeNull()
  })

  it('hides all dispatch, config, approval, steering, and worktree mutation controls in readOnly monitor mode (U10)', () => {
    const actions = makeActions()
    const { fanOutId: _f0, ...solo0 } = SAMPLE_RUNS[0]!
    const { fanOutId: _f1, ...solo1 } = SAMPLE_RUNS[1]!
    const state: HarnessFleetState = {
      ...EMPTY_HARNESS_FLEET_STATE,
      connected: true,
      harnesses: SAMPLE_HARNESSES,
      runs: [
        {
          ...solo0,
          runId: 'run-completed-wt',
          status: 'completed',
          worktreePath: '/tmp/wt-1',
          worktreeBranch: 'feat/wt-1',
          output: 'done',
          outputPreview: 'done',
        },
        {
          ...solo1,
          runId: 'run-active',
          status: 'running',
          output: 'working',
          outputPreview: 'working',
        },
      ],
      fanOuts: SAMPLE_FANOUTS,
      pendingApprovals: [{
        approvalId: 'appr-1',
        runId: 'run-active',
        harnessId: 'claude-code',
        toolName: 'bash',
        reason: 'Needs review',
        riskLevel: 'high',
        createdAt: 1,
      }],
    }
    const { container } = render(<HarnessFleetView state={state} actions={actions} readOnly t={t} />)
    expect(container.querySelector('[data-fleet-approval="appr-1"]')).not.toBeNull()
    expect(container.querySelector('[data-workspace-card="run-completed-wt"]')).not.toBeNull()
    for (const selector of [
      '[data-harness-launcher]',
      '[data-harness-engine-config]',
      '[data-engine-config-drawer]',
      '[data-approval-allow]',
      '[data-approval-deny]',
      '[data-run-accept-worktree]',
      '[data-run-discard-worktree]',
      '[data-run-cancel]',
      '[data-accept-winner]',
    ]) {
      expect(container.querySelector(selector), selector).toBeNull()
    }
    // Opening Changes / Output split view remains read-only (no steer form).
    fireEvent.click(container.querySelector('[data-card-view-changes="run-active"]') as Element)
    expect(container.querySelector('[data-changes-split-view="run-active"]')).not.toBeNull()
    fireEvent.click(container.querySelector('[data-split-tab="output"]') as Element)
    expect(container.querySelector('[data-steer-input]')).toBeNull()
    expect(container.querySelector('[data-steer-submit]')).toBeNull()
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
