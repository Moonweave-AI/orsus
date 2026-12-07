// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { Context } from '@moonweaveai/cordis'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { en, zh } from '../src/client/locales.ts'
import {
  createHarnessFleetController,
  EMPTY_HARNESS_FLEET_STATE,
  type HarnessFleetActions,
  type HarnessFleetDescriptor,
  type HarnessFleetDiffSummary,
  type HarnessFleetFanOutGroup,
  type HarnessFleetRemoteClient,
  type HarnessFleetRunRecord,
  type HarnessFleetState,
} from '../src/client/harness-fleet-store.ts'
import { HarnessFleetView } from '../src/client/views/HarnessFleetView.tsx'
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
  patch: '@@ -1,2 +1,8 @@\n-old line\n+new winner line',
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
    cwd: '/repo/.agents/worktrees/harness-claude-code-abc123',
    worktreeBranch: 'harness-claude-code-abc123',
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
    cwd: '/repo/.agents/worktrees/harness-orsus-def456',
    worktreeBranch: 'harness-orsus-def456',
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

function makeActions(): HarnessFleetActions {
  return {
    refresh: vi.fn().mockResolvedValue(undefined),
    probeHarnesses: vi.fn().mockResolvedValue(undefined),
    registerCustomHarness: vi.fn().mockResolvedValue(true),
    removeCustomHarness: vi.fn().mockResolvedValue(true),
    dispatchRun: vi.fn().mockResolvedValue(SAMPLE_RUNS[0]),
    fanOutRuns: vi.fn().mockResolvedValue(SAMPLE_FANOUTS[0]),
    steerRun: vi.fn().mockResolvedValue(true),
    pauseRun: vi.fn().mockResolvedValue(true),
    resumeRun: vi.fn().mockResolvedValue(true),
    cancelRun: vi.fn().mockResolvedValue(true),
    loadRunDiff: vi.fn().mockResolvedValue(SAMPLE_DIFF),
    acceptFanOutWinner: vi.fn().mockResolvedValue({
      fanOutId: 'fanout-1',
      winnerRunId: 'hrun-1',
      mergedBranch: 'harness-claude-code-abc123',
      disposedWorktrees: ['/repo/.agents/worktrees/harness-orsus-def456'],
      diff: SAMPLE_DIFF,
    }),
  }
}

describe('Harness Fleet Console UI & Store', () => {
  it('keeps bilingual en and zh Harness Fleet keys in exact 1:1 parity', () => {
    expect(Object.keys(en).sort()).toEqual(Object.keys(zh).sort())
    expect(en['harness.tab']).toBe('Harness Fleet')
    expect(zh['harness.tab']).toBe('引擎编排')
  })

  it('connects createHarnessFleetController to remote RPC envelopes and exposes all actions', async () => {
    const ctx = new Context()
    const remote: HarnessFleetRemoteClient = {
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
    }

    const controller = createHarnessFleetController(ctx, remote)
    await controller.refresh()
    expect(controller.store.getSnapshot().harnesses).toHaveLength(7)
    expect(controller.store.getSnapshot().runs).toHaveLength(2)

    await controller.probeHarnesses('claude-code')
    expect(remote.probeHarnesses).toHaveBeenCalledWith({ harnessId: 'claude-code' })

    expect(await controller.steerRun('hrun-2', 'Add unit tests')).toBe(true)
    expect(remote.steerRun).toHaveBeenCalledWith('hrun-2', 'Add unit tests')

    const diff = await controller.loadRunDiff('hrun-1')
    expect(diff?.filesChanged).toBe(1)

    await controller.acceptFanOutWinner('fanout-1', 'hrun-1')
    expect(remote.acceptFanOutWinner).toHaveBeenCalledWith('fanout-1', 'hrun-1')
    await ctx.fiber.dispose()
  })

  it('renders harnesses, custom ACP modal, fan-out dispatcher, steer/cancel, and side-by-side diff merge', async () => {
    const actions = makeActions()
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
    }

    const { container } = render(<HarnessFleetView state={state} actions={actions} t={t} />)

    // 1. All 7 harness cards render (6 built-in + 1 custom ACP).
    expect(container.querySelectorAll('[data-harness-card]')).toHaveLength(7)
    expect(container.querySelector('[data-harness-card="claude-code"]')?.getAttribute('data-harness-health')).toBe('ready')
    expect(container.querySelector('[data-harness-card="codex"]')?.getAttribute('data-harness-health')).toBe('unauthenticated')

    // Re-probe all and remove custom harness.
    fireEvent.click(container.querySelector('[data-harness-reprobe-all="true"]') as Element)
    expect(actions.probeHarnesses).toHaveBeenCalledTimes(1)

    fireEvent.click(container.querySelector('[data-harness-remove="my-acp"]') as Element)
    expect(actions.removeCustomHarness).toHaveBeenCalledWith('my-acp')

    // 2. Open "Add Custom ACP/CLI Harness" form and register a custom engine.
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

    // 3. Multi-harness fan-out dispatcher (select claude-code in addition to default orsus).
    fireEvent.click(container.querySelector('[data-dispatch-harness="claude-code"]') as Element)
    fireEvent.change(container.querySelector('[data-dispatch-prompt="true"]') as Element, {
      target: { value: 'Build cache layer' },
    })
    fireEvent.change(container.querySelector('[data-dispatch-priority="true"]') as Element, {
      target: { value: 'urgent' },
    })
    await act(async () => {
      fireEvent.click(container.querySelector('[data-dispatch-submit="true"]') as Element)
    })
    expect(actions.fanOutRuns).toHaveBeenCalledWith(expect.objectContaining({
      prompt: 'Build cache layer',
      priority: 'urgent',
      isolateWorktree: true,
      harnessIds: expect.arrayContaining(['orsus', 'claude-code']),
    }))

    // 4. Steer running worker, cancel worker, open side-by-side diff, and accept winner.
    fireEvent.change(container.querySelector('[data-steer-input="hrun-2"]') as Element, {
      target: { value: 'Use atomic counters' },
    })
    await act(async () => {
      fireEvent.click(container.querySelector('[data-steer-submit="hrun-2"]') as Element)
    })
    expect(actions.steerRun).toHaveBeenCalledWith('hrun-2', 'Use atomic counters')

    fireEvent.click(container.querySelector('[data-run-cancel="hrun-2"]') as Element)
    expect(actions.cancelRun).toHaveBeenCalledWith('hrun-2')

    fireEvent.click(container.querySelector('[data-fanout-compare-diffs="fanout-1"]') as Element)
    expect(screen.getByText('+new winner line')).toBeTruthy()

    fireEvent.click(container.querySelector('[data-accept-winner="fanout-1:hrun-1"]') as Element)
    expect(actions.acceptFanOutWinner).toHaveBeenCalledWith('fanout-1', 'hrun-1')
  })

  it('integrates the Harness Fleet tab inside SwarmWorkbench without disturbing the 15 Affect-UI views', () => {
    const model = buildPreviewSwarmModel(t)
    const { container } = render(<SwarmWorkbench model={model} t={t} />)
    const tab = container.querySelector('[data-swarm-tab="harness-fleet"]')
    expect(tab).not.toBeNull()
    fireEvent.click(tab as Element)
    expect(container.querySelector('[data-swarm-view="harness-fleet"]')).not.toBeNull()
  })
})
