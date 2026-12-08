/**
 * First-class Orca-style Harness Fleet & Worktree Console UI inside Swarm Workbench:
 * 1. Detected Harnesses Grid (Orsus Native, Claude Code, Codex CLI, OpenCode,
 *    Antigravity, Gemini CLI, and Custom ACP/CLI harnesses) with live probe,
 *    version/auth/health badges, slot utilization, and Add Custom ACP/CLI modal.
 * 2. Multi-Harness Fan-Out & Single Dispatcher (prompt, multi-select checkboxes,
 *    worktree isolation toggle, priority selector).
 * 3. Active Worker Slots, Live Fleet Monitor, inline Steer/Pause/Cancel controls,
 *    and Side-by-Side Diff Viewer + "Accept & Merge Winner" for fan-out groups.
 *
 * @module @moonweaveai/orsus-experimental-client-ui-agent-team/client/views/HarnessFleetView
 */

import { memo, useEffect, useMemo, useState, type FormEvent } from 'react'
import type { TranslateNS } from '@moonweaveai/orsus-client-ui-slots'
import type { NS, TeamKey } from '../locales.ts'
import type { SwarmTimelineState } from '../swarm-timeline-store.ts'
import { useVirtualWindow } from '../virtual-window.ts'
import type {
  HarnessFleetActions,
  HarnessFleetCapabilityKey,
  HarnessFleetDescriptor,
  HarnessFleetDiffSummary,
  HarnessFleetFanOutGroup,
  HarnessFleetHealth,
  HarnessFleetPermissionMode,
  HarnessFleetPriority,
  HarnessFleetRunRecord,
  HarnessFleetRunStatus,
  HarnessFleetState,
} from '../harness-fleet-store.ts'
import css from '../SwarmWorkbench.module.css'

/** Props for {@link HarnessFleetView}. */
export interface HarnessFleetViewProps {
  /** Live Harness Fleet snapshot from `harnessFleet` RPC store. */
  readonly state: HarnessFleetState
  /** Interactive RPC action suite for probing, dispatching, steering, diffing, and merging. */
  readonly actions?: HarnessFleetActions | undefined
  /** Optional global Swarm timeline state used to filter/surface historical harness runs when scrubbing. */
  readonly timeline?: SwarmTimelineState | undefined
  /** Localized translator bound to `agent-team`. */
  readonly t: TranslateNS<typeof NS>
}

const CAPABILITY_KEYS: readonly HarnessFleetCapabilityKey[] = [
  'streaming',
  'worktree',
  'steer',
  'approvalForwarding',
  'mcp',
  'structuredDiff',
]

const PRIORITIES: readonly HarnessFleetPriority[] = ['urgent', 'high', 'normal', 'low']
const PERMISSION_MODES: readonly HarnessFleetPermissionMode[] = ['ask', 'auto', 'full']

function permissionModeLabelKey(mode: HarnessFleetPermissionMode): TeamKey {
  switch (mode) {
    case 'ask': return 'harness.dispatch.permission.ask'
    case 'auto': return 'harness.dispatch.permission.auto'
    case 'full': return 'harness.dispatch.permission.full'
  }
}

function healthLabelKey(health: HarnessFleetHealth): TeamKey {
  switch (health) {
    case 'ready': return 'harness.health.ready'
    case 'unauthenticated': return 'harness.health.unauthenticated'
    case 'missing': return 'harness.health.missing'
    case 'degraded': return 'harness.health.degraded'
  }
}

function healthDotClass(health: HarnessFleetHealth): string {
  switch (health) {
    case 'ready': return `${css.statusDot} ${css.statusDotDone}`
    case 'unauthenticated': return `${css.statusDot} ${css.statusDotWaiting}`
    case 'degraded': return `${css.statusDot} ${css.statusDotError}`
    case 'missing': return css.statusDot ?? ''
  }
}

function runStatusLabelKey(status: HarnessFleetRunStatus): TeamKey {
  switch (status) {
    case 'queued': return 'harness.runs.status.queued'
    case 'running': return 'harness.runs.status.running'
    case 'paused': return 'harness.runs.status.paused'
    case 'completed': return 'harness.runs.status.completed'
    case 'failed': return 'harness.runs.status.failed'
    case 'cancelled': return 'harness.runs.status.cancelled'
  }
}

function runStatusDotClass(status: HarnessFleetRunStatus): string {
  switch (status) {
    case 'running': return `${css.statusDot} ${css.statusDotRunning}`
    case 'completed': return `${css.statusDot} ${css.statusDotDone}`
    case 'paused': return `${css.statusDot} ${css.statusDotWaiting}`
    case 'failed': return `${css.statusDot} ${css.statusDotError}`
    case 'queued':
    case 'cancelled':
      return css.statusDot ?? ''
  }
}

function fanOutStatusLabelKey(status: HarnessFleetFanOutGroup['status']): TeamKey {
  switch (status) {
    case 'running': return 'harness.fanOut.status.running'
    case 'ready-for-review': return 'harness.fanOut.status.ready-for-review'
    case 'accepted': return 'harness.fanOut.status.accepted'
    case 'cancelled': return 'harness.fanOut.status.cancelled'
  }
}

function capabilityLabelKey(key: HarnessFleetCapabilityKey): TeamKey {
  switch (key) {
    case 'streaming': return 'harness.cap.streaming'
    case 'worktree': return 'harness.cap.worktree'
    case 'steer': return 'harness.cap.steer'
    case 'approvalForwarding': return 'harness.cap.approvalForwarding'
    case 'mcp': return 'harness.cap.mcp'
    case 'structuredDiff': return 'harness.cap.structuredDiff'
  }
}

function priorityLabelKey(priority: HarnessFleetPriority): TeamKey {
  switch (priority) {
    case 'urgent': return 'harness.dispatch.priority.urgent'
    case 'high': return 'harness.dispatch.priority.high'
    case 'normal': return 'harness.dispatch.priority.normal'
    case 'low': return 'harness.dispatch.priority.low'
  }
}

function formatTokens(count: number): string {
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(2)}M`
  if (count >= 1_000) return `${(count / 1_000).toFixed(1)}k`
  return String(count)
}

function formatCost(usd: number): string {
  if (usd <= 0) return '0.00'
  if (usd < 0.01) return usd.toFixed(4)
  return usd.toFixed(2)
}

function UnifiedPatchPreview({
  diff,
  t,
}: {
  readonly diff: HarnessFleetDiffSummary
  readonly t: TranslateNS<typeof NS>
}) {
  if (diff.filesChanged === 0 && diff.patch.trim().length === 0) {
    return <div className={css.hfDiffEmpty}>{t('harness.runs.diffEmpty')}</div>
  }
  const lines = diff.patch.split(/\r?\n/u).slice(0, 160)
  return (
    <div className={css.hfDiffBox} data-harness-diff-viewer="true">
      <div className={css.hfDiffHeader}>
        <span className={css.mono}>
          {t('harness.runs.diffStats', {
            files: String(diff.filesChanged),
            ins: String(diff.insertions),
            del: String(diff.deletions),
          })}
        </span>
        {diff.branch !== undefined && (
          <span className={`${css.pill} ${css.mono}`}>{diff.branch}</span>
        )}
      </div>
      {diff.files.length > 0 && (
        <div className={css.hfDiffFiles}>
          {diff.files.map(file => (
            <span key={file.path} className={`${css.pill} ${css.mono}`}>
              {file.path} (+{file.insertions}/-{file.deletions})
            </span>
          ))}
        </div>
      )}
      {diff.patch.trim().length > 0 && (
        <pre className={css.hfDiffCode}>
          {lines.map((line, index) => {
            const lineClass = line.startsWith('+') && !line.startsWith('+++')
              ? css.hfDiffAdd
              : line.startsWith('-') && !line.startsWith('---')
                ? css.hfDiffDel
                : line.startsWith('@@')
                  ? css.hfDiffHunk
                  : css.hfDiffCtx
            return (
              <div key={`${String(index)}-${line.slice(0, 12)}`} className={lineClass}>
                {line}
              </div>
            )
          })}
        </pre>
      )}
    </div>
  )
}

function RunWorkerCard({
  run,
  diff,
  loadingDiff,
  expandedDiff,
  onToggleDiff,
  actions,
  t,
  winnerBadge,
  canAcceptWinner,
  acceptingWinner,
  onAcceptWinner,
  busyWorktree,
}: {
  readonly run: HarnessFleetRunRecord
  readonly diff: HarnessFleetDiffSummary | undefined
  readonly loadingDiff: boolean
  readonly expandedDiff: boolean
  readonly onToggleDiff: () => void
  readonly actions?: HarnessFleetActions | undefined
  readonly t: TranslateNS<typeof NS>
  readonly winnerBadge?: boolean | undefined
  readonly canAcceptWinner?: boolean | undefined
  readonly acceptingWinner?: boolean | undefined
  readonly onAcceptWinner?: (() => void) | undefined
  readonly busyWorktree?: boolean | undefined
}) {
  const [steerText, setSteerText] = useState('')
  const [steering, setSteering] = useState(false)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const isActive = run.status === 'queued' || run.status === 'running' || run.status === 'paused'
  const canManageSingleWorktree = run.fanOutId === undefined
    && run.worktreePath !== undefined
    && run.worktreeResolution === undefined
    && actions !== undefined

  const submitSteer = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    const trimmed = steerText.trim()
    if (trimmed.length === 0 || actions === undefined || steering) return
    setSteering(true)
    try {
      const ok = await actions.steerRun(run.runId, trimmed)
      if (ok) setSteerText('')
    } finally {
      setSteering(false)
    }
  }

  return (
    <div className={css.auiTray} data-harness-run={run.runId} data-harness-run-status={run.status}>
      <div className={`${css.auiCard} ${css.hfRunCard}`}>
        <div className={css.hfRunHead}>
          <div className={css.hfRunIdentity}>
            <span className={runStatusDotClass(run.status)} aria-hidden="true" />
            <span className={css.hfRunTitle}>{run.label}</span>
            <span className={`${css.pill} ${css.mono}`}>{run.harnessId}</span>
            <span className={css.pill}>{t(runStatusLabelKey(run.status))}</span>
            {winnerBadge === true && (
              <span className={`${css.pill} ${css.hfWinnerPill}`} data-fanout-winner-badge="true">
                {t('harness.fanOut.winnerBadge')}
              </span>
            )}
            {run.failoverFrom !== undefined && (
              <span className={css.pill}>
                {t('harness.runs.failoverBadge', { from: run.failoverFrom })}
              </span>
            )}
            {run.permissionMode !== undefined && (
              <span className={css.pill}>
                {t(permissionModeLabelKey(run.permissionMode))}
              </span>
            )}
            {run.worktreeResolution === 'accepted' && (
              <span className={`${css.pill} ${css.hfWinnerPill}`}>
                {t('harness.runs.worktreeAccepted')}
              </span>
            )}
            {run.worktreeResolution === 'discarded' && (
              <span className={css.pill}>
                {t('harness.runs.worktreeDiscarded')}
              </span>
            )}
          </div>
          <div className={css.hfRunMetrics}>
            {run.worktreeBranch !== undefined && (
              <span className={`${css.pill} ${css.mono}`} data-worktree-branch={run.worktreeBranch}>
                {run.worktreeBranch}
              </span>
            )}
            <span className={`${css.mono} ${css.muted}`}>
              {t('harness.budgetSummary', {
                tokens: formatTokens(run.telemetry.totalTokens),
                cost: formatCost(run.telemetry.costUsd),
              })}
            </span>
          </div>
        </div>

        <div className={css.hfOutputPreview} data-harness-output-preview="true">
          {run.outputPreview.length > 0 ? run.outputPreview : t('harness.runs.outputWaiting')}
        </div>

        {run.diagnostic !== undefined && run.diagnostic.length > 0 && (
          <div className={css.hfDiagnostic}>{run.diagnostic}</div>
        )}

        <div className={css.hfRunControls}>
          {isActive && actions !== undefined && (
            <form className={css.hfSteerForm} onSubmit={(e) => { void submitSteer(e) }}>
              <input
                type="text"
                className={css.hfInput}
                value={steerText}
                onChange={(e) => { setSteerText(e.target.value) }}
                placeholder={t('harness.runs.steerPlaceholder')}
                aria-label={t('harness.runs.steerPlaceholder')}
                data-steer-input={run.runId}
              />
              <button
                type="submit"
                className={css.btnQuiet}
                disabled={steering || steerText.trim().length === 0}
                data-steer-submit={run.runId}
              >
                {t('harness.runs.steerSend')}
              </button>
            </form>
          )}

          <div className={css.hfActionGroup}>
            {isActive && actions !== undefined && (
              run.status === 'paused'
                ? (
                  <button
                    type="button"
                    className={css.btnQuiet}
                    data-run-resume={run.runId}
                    onClick={() => { void actions.resumeRun(run.runId) }}
                  >
                    {t('harness.runs.resume')}
                  </button>
                )
                : (
                  <button
                    type="button"
                    className={css.btnQuiet}
                    data-run-pause={run.runId}
                    onClick={() => { void actions.pauseRun(run.runId) }}
                  >
                    {t('harness.runs.pause')}
                  </button>
                )
            )}
            {isActive && actions !== undefined && (
              <button
                type="button"
                className={css.btnQuiet}
                data-run-cancel={run.runId}
                onClick={() => { void actions.cancelRun(run.runId) }}
              >
                {t('harness.runs.cancel')}
              </button>
            )}
            <button
              type="button"
              className={css.btnQuiet}
              data-run-drawer-toggle={run.runId}
              onClick={() => {
                const next = !drawerOpen
                setDrawerOpen(next)
                if (next && diff === undefined) {
                  void actions?.loadRunDiff(run.runId)
                }
              }}
            >
              {drawerOpen ? t('harness.runs.closeDrawer') : t('harness.runs.openDrawer')}
            </button>
            <button
              type="button"
              className={css.btnQuiet}
              data-run-diff-toggle={run.runId}
              onClick={onToggleDiff}
            >
              {loadingDiff
                ? t('harness.runs.loadingDiff')
                : expandedDiff
                  ? t('harness.runs.hideDiff')
                  : t('harness.runs.inspectDiff')}
            </button>
            {canManageSingleWorktree && actions.acceptRunWorktree !== undefined && (
              <button
                type="button"
                className={`${css.btn} ${css.btnPrimary}`}
                disabled={busyWorktree === true}
                data-run-accept-worktree={run.runId}
                onClick={() => { void actions.acceptRunWorktree?.(run.runId) }}
              >
                {t('harness.runs.acceptWorktree')}
              </button>
            )}
            {canManageSingleWorktree && actions.discardRunWorktree !== undefined && (
              <button
                type="button"
                className={css.btnQuiet}
                disabled={busyWorktree === true}
                data-run-discard-worktree={run.runId}
                onClick={() => { void actions.discardRunWorktree?.(run.runId) }}
              >
                {t('harness.runs.discardWorktree')}
              </button>
            )}
            {canAcceptWinner === true && onAcceptWinner !== undefined && (
              <button
                type="button"
                className={`${css.btn} ${css.btnPrimary}`}
                disabled={acceptingWinner === true}
                data-accept-winner={`${run.fanOutId ?? ''}:${run.runId}`}
                onClick={onAcceptWinner}
              >
                {acceptingWinner === true
                  ? t('harness.fanOut.accepting')
                  : t('harness.fanOut.acceptWinner')}
              </button>
            )}
          </div>
        </div>

        {drawerOpen && (
          <div className={css.hfDiffBox} data-run-live-drawer={run.runId}>
            <div className={css.hfDiffHeader}>
              <strong>{t('harness.runs.drawerOutput')}</strong>
              <span className={`${css.mono} ${css.muted}`}>{run.runId}</span>
            </div>
            <pre className={css.hfDiffCode} data-run-full-output={run.runId}>
              {run.output.length > 0 ? run.output : t('harness.runs.outputWaiting')}
            </pre>

            <div className={css.hfDiffHeader}>
              <strong>{t('harness.runs.drawerToolCalls', { count: String(run.toolCalls?.length ?? 0) })}</strong>
            </div>
            {(run.toolCalls?.length ?? 0) === 0 ? (
              <div className={css.hfDiffEmpty}>{t('harness.runs.drawerNoTools')}</div>
            ) : (
              <div className={css.hfDiffFiles} data-run-tool-calls={run.runId}>
                {(run.toolCalls ?? []).map((call, idx) => (
                  <span key={`${call.callId ?? call.toolName}-${String(idx)}`} className={`${css.pill} ${css.mono}`}>
                    {`${call.toolName} · ${call.status}${call.summary ? ` (${call.summary})` : ''}`}
                  </span>
                ))}
              </div>
            )}

            {diff !== undefined && (
              <>
                <div className={css.hfDiffHeader}>
                  <strong>{t('harness.runs.drawerDiff')}</strong>
                </div>
                <UnifiedPatchPreview diff={diff} t={t} />
              </>
            )}
          </div>
        )}

        {expandedDiff && !drawerOpen && diff !== undefined && (
          <UnifiedPatchPreview diff={diff} t={t} />
        )}
      </div>

      <div className={css.auiFoot}>
        <span>{run.cwd}</span>
        <span className={css.mono}>
          {run.steeredCount > 0 ? t('harness.runs.steeredCount', { count: String(run.steeredCount) }) : run.priority}
        </span>
      </div>
    </div>
  )
}

/**
 * Orca-style Multi-Harness Fleet & Worktree Console UI rendered inside Swarm Workbench.
 * @param props - Reactive fleet state, RPC action callbacks, and bilingual translator.
 * @returns Complete Harness Fleet Console view.
 */
function mapSpanStatusToHarnessStatus(status: 'running' | 'ok' | 'error' | 'waiting' | 'stopped'): HarnessFleetRunStatus {
  switch (status) {
    case 'running': return 'running'
    case 'ok': return 'completed'
    case 'error': return 'failed'
    case 'waiting': return 'paused'
    case 'stopped': return 'cancelled'
  }
}

function HarnessFleetViewInner({ state, actions, timeline, t }: HarnessFleetViewProps) {
  const [selectedHarnesses, setSelectedHarnesses] = useState<readonly string[]>(() => {
    const ready = state.harnesses.filter(h => h.health === 'ready').map(h => h.id)
    return ready.length > 0 ? [ready[0] ?? 'orsus'] : ['orsus']
  })
  const [prompt, setPrompt] = useState('')
  const [label, setLabel] = useState('')
  const [isolateWorktree, setIsolateWorktree] = useState(true)
  const [priority, setPriority] = useState<HarnessFleetPriority>('normal')
  const [permissionMode, setPermissionMode] = useState<HarnessFleetPermissionMode>('auto')
  const [cwd, setCwd] = useState<string>(() => {
    const initial = state.defaultCwd || state.workspaces[0]?.cwd || ''
    return initial === '/' ? '' : initial
  })

  useEffect(() => {
    if (cwd.trim().length === 0) {
      const candidate = state.defaultCwd || state.workspaces[0]?.cwd || ''
      if (candidate.length > 0 && candidate !== '/') setCwd(candidate)
    }
  }, [state.defaultCwd, state.workspaces, cwd])

  const [showCustomModal, setShowCustomModal] = useState(false)
  const [customId, setCustomId] = useState('')
  const [customName, setCustomName] = useState('')
  const [customProtocol, setCustomProtocol] = useState<'acp' | 'cli'>('acp')
  const [customCommand, setCustomCommand] = useState('')
  const [customArgs, setCustomArgs] = useState('acp')
  const [customAuthEnv, setCustomAuthEnv] = useState('')
  const [customMaxSlots, setCustomMaxSlots] = useState('2')
  const [savingCustom, setSavingCustom] = useState(false)

  const [expandedDiffRunIds, setExpandedDiffRunIds] = useState<Readonly<Record<string, boolean>>>({})
  const [expandedFanOutDiffs, setExpandedFanOutDiffs] = useState<Readonly<Record<string, boolean>>>({})

  const readyCount = state.harnesses.filter(entry => entry.health === 'ready').length
  const combinedRuns = useMemo(() => {
    const isHistorical = timeline !== undefined && (timeline.preset !== 'live' || timeline.playheadMs !== null)
    const fromMs = isHistorical ? timeline.windowFromMs : null
    const cutoffMs = timeline?.playheadMs ?? (isHistorical ? timeline.windowToMs : null)
    const byId = new Map<string, HarnessFleetRunRecord>()
    for (const run of state.runs) {
      if (isHistorical) {
        const start = run.startedAt ?? run.createdAt
        const end = run.endedAt ?? start
        if (fromMs !== null && end < fromMs) continue
        if (cutoffMs !== null && start > cutoffMs) continue
      }
      byId.set(run.runId, run)
    }
    if (timeline !== undefined) {
      for (const span of timeline.spans) {
        if (span.source !== 'harness') continue
        const runId = span.id.startsWith('harness:') ? span.id.slice('harness:'.length) : span.id
        if (byId.has(runId)) continue
        const spanEnd = span.endMs ?? (span.startMs + (span.durationMs ?? 0))
        if (fromMs !== null && spanEnd < fromMs) continue
        if (cutoffMs !== null && span.startMs > cutoffMs) continue
        byId.set(runId, {
          runId,
          ...span.waveId?.startsWith('harness-fanout:') ? { fanOutId: span.waveId.slice('harness-fanout:'.length) } : {},
          harnessId: span.agentId,
          family: 'orsus',
          providerName: span.agentId,
          label: span.label,
          prompt: span.label,
          priority: 'normal',
          status: timeline.playheadMs !== null
            && span.startMs <= timeline.playheadMs
            && (span.endMs === undefined || span.endMs > timeline.playheadMs)
            ? 'running'
            : mapSpanStatusToHarnessStatus(span.status),
          createdAt: span.startMs,
          startedAt: span.startMs,
          ...span.endMs === undefined ? {} : { endedAt: span.endMs },
          cwd: '',
          output: '',
          outputPreview: '',
          telemetry: {
            inputTokens: span.tokenIn,
            outputTokens: span.tokenOut,
            totalTokens: span.tokenIn + span.tokenOut,
            costUsd: 0,
            ...span.durationMs === undefined ? {} : { durationMs: span.durationMs },
          },
          steeredCount: 0,
          paused: span.status === 'waiting',
        })
      }
    }
    return [...byId.values()]
  }, [state.runs, timeline])

  const runById = useMemo(() => new Map(combinedRuns.map(run => [run.runId, run])), [combinedRuns])
  const standaloneRuns = useMemo(() => combinedRuns.filter(run => run.fanOutId === undefined), [combinedRuns])
  const runsVirtual = useVirtualWindow({
    count: standaloneRuns.length,
    itemHeight: 164,
    overscan: 6,
    maxViewportHeight: 640,
    threshold: 40,
  })
  const visibleStandaloneRuns = standaloneRuns.slice(runsVirtual.startIndex, runsVirtual.endIndex)

  const toggleHarnessSelection = (id: string): void => {
    setSelectedHarnesses(prev =>
      prev.includes(id)
        ? (prev.length > 1 ? prev.filter(item => item !== id) : prev)
        : [...prev, id],
    )
  }

  const handleDispatchSubmit = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    const trimmedPrompt = prompt.trim()
    if (trimmedPrompt.length === 0 || selectedHarnesses.length === 0 || actions === undefined) return
    const trimmedLabel = label.trim()
    const trimmedCwd = cwd.trim()
    const safeCwd = trimmedCwd.length > 0 && trimmedCwd !== '/' ? trimmedCwd : undefined
    if (selectedHarnesses.length === 1) {
      const created = await actions.dispatchRun({
        prompt: trimmedPrompt,
        ...trimmedLabel.length === 0 ? {} : { label: trimmedLabel },
        preferredHarness: selectedHarnesses[0],
        priority,
        isolateWorktree,
        permissionMode,
        ...safeCwd === undefined ? {} : { cwd: safeCwd },
      })
      if (created !== undefined) {
        setPrompt('')
        setLabel('')
      }
      return
    }
    const createdGroup = await actions.fanOutRuns({
      prompt: trimmedPrompt,
      ...trimmedLabel.length === 0 ? {} : { label: trimmedLabel },
      harnessIds: selectedHarnesses,
      priority,
      isolateWorktree,
      permissionMode,
      ...safeCwd === undefined ? {} : { cwd: safeCwd },
    })
    if (createdGroup !== undefined) {
      setPrompt('')
      setLabel('')
    }
  }

  const handleRegisterCustom = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    if (actions === undefined || savingCustom) return
    const id = customId.trim().toLowerCase()
    const displayName = customName.trim()
    const command = customCommand.trim()
    if (id.length === 0 || displayName.length === 0 || command.length === 0) return
    const args = customArgs.trim().length === 0 ? [] : customArgs.trim().split(/\s+/u)
    const authEnvVars = customAuthEnv
      .split(',')
      .map(item => item.trim())
      .filter(item => item.length > 0)
    const parsedSlots = Number.parseInt(customMaxSlots, 10)
    setSavingCustom(true)
    try {
      const ok = await actions.registerCustomHarness({
        id,
        displayName,
        protocol: customProtocol,
        command,
        args,
        authEnvVars,
        ...Number.isSafeInteger(parsedSlots) && parsedSlots >= 1 ? { maxConcurrent: parsedSlots } : {},
      })
      if (ok) {
        setCustomId('')
        setCustomName('')
        setCustomCommand('')
        setCustomArgs('acp')
        setCustomAuthEnv('')
        setCustomMaxSlots('2')
        setShowCustomModal(false)
      }
    } finally {
      setSavingCustom(false)
    }
  }

  const toggleRunDiff = (runId: string): void => {
    const currentlyExpanded = expandedDiffRunIds[runId] === true
    setExpandedDiffRunIds(prev => ({ ...prev, [runId]: !currentlyExpanded }))
    if (!currentlyExpanded && state.diffsByRunId[runId] === undefined) {
      void actions?.loadRunDiff(runId)
    }
  }

  const toggleFanOutCompare = (group: HarnessFleetFanOutGroup): void => {
    const next = expandedFanOutDiffs[group.fanOutId] !== true
    setExpandedFanOutDiffs(prev => ({ ...prev, [group.fanOutId]: next }))
    if (next && actions !== undefined) {
      for (const runId of group.runIds) {
        if (state.diffsByRunId[runId] === undefined) {
          void actions.loadRunDiff(runId)
        }
      }
    }
  }

  const selectedFirstName = state.harnesses.find(h => h.id === selectedHarnesses[0])?.displayName
    ?? selectedHarnesses[0]
    ?? 'orsus'

  return (
    <div className={css.hfRoot} data-swarm-view="harness-fleet">
      <div className={css.hfTopBar}>
        <div>
          <h2 className={css.hfSectionTitle}>{t('harness.title')}</h2>
          <p className={css.muted}>{t('harness.subtitle')}</p>
        </div>
        <div className={css.hfActionGroup}>
          <span className={`${css.pill} ${css.mono}`}>
            {t('harness.readySummary', { ready: String(readyCount), total: String(state.harnesses.length) })}
          </span>
          <span className={`${css.pill} ${css.mono}`} data-harness-budget="true">
            {t('harness.budgetSummary', {
              tokens: formatTokens(state.budget.totalTokens),
              cost: formatCost(state.budget.totalCostUsd),
            })}
          </span>
          <button
            type="button"
            className={css.btn}
            disabled={!state.connected || state.probing || actions === undefined}
            data-harness-reprobe-all="true"
            onClick={() => { void actions?.probeHarnesses() }}
          >
            {state.probing ? t('harness.probing') : t('harness.reprobeAll')}
          </button>
          <button
            type="button"
            className={`${css.btn} ${css.btnPrimary}`}
            data-harness-add-custom="true"
            onClick={() => { setShowCustomModal(current => !current) }}
          >
            + {t('harness.addCustom')}
          </button>
        </div>
      </div>

      {!state.connected && (
        <div className={css.hfNotice} role="status">{t('harness.dispatch.disconnected')}</div>
      )}

      {state.error !== null && (
        <div className={css.hfErrorBanner} role="alert" data-harness-error="true">
          {state.error}
        </div>
      )}

      {state.pendingApprovals.length > 0 && (
        <section className={css.hfSection} aria-label={t('harness.approvals.title', { count: String(state.pendingApprovals.length) })} data-fleet-approvals="true">
          <h3 className={css.hfSubTitle}>
            {t('harness.approvals.title', { count: String(state.pendingApprovals.length) })}
          </h3>
          <div className={css.hfRunsList}>
            {state.pendingApprovals.map(approval => (
              <div key={approval.approvalId} className={css.auiTray} data-fleet-approval={approval.approvalId}>
                <div className={`${css.auiCard} ${css.hfRunCard}`}>
                  <div className={css.hfRunHead}>
                    <div className={css.hfRunIdentity}>
                      <span className={`${css.pill} ${css.mono}`}>{approval.harnessId}</span>
                      <strong>{approval.toolName}</strong>
                      <span className={css.pill}>{t('harness.approvals.risk', { level: approval.riskLevel })}</span>
                    </div>
                    <div className={css.hfActionGroup}>
                      <button
                        type="button"
                        className={`${css.btn} ${css.btnPrimary}`}
                        disabled={actions?.resolveFleetApproval === undefined}
                        data-approval-allow={approval.approvalId}
                        onClick={() => { void actions?.resolveFleetApproval?.(approval.approvalId, 'allow') }}
                      >
                        {t('harness.approvals.allow')}
                      </button>
                      <button
                        type="button"
                        className={css.btnQuiet}
                        disabled={actions?.resolveFleetApproval === undefined}
                        data-approval-deny={approval.approvalId}
                        onClick={() => { void actions?.resolveFleetApproval?.(approval.approvalId, 'deny') }}
                      >
                        {t('harness.approvals.deny')}
                      </button>
                    </div>
                  </div>
                  <div className={css.hfDiagnostic}>{approval.reason}</div>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {showCustomModal && (
        <div className={css.auiTray} data-custom-harness-modal="true" role="region" aria-label={t('harness.modal.title')}>
          <form className={`${css.auiCard} ${css.hfModalForm}`} onSubmit={(e) => { void handleRegisterCustom(e) }}>
            <div className={css.hfModalHeader}>
              <strong>{t('harness.modal.title')}</strong>
              <button
                type="button"
                className={css.btnQuiet}
                onClick={() => { setShowCustomModal(false) }}
              >
                {t('harness.modal.cancel')}
              </button>
            </div>
            <div className={css.hfFormGrid}>
              <label className={css.hfField}>
                <span>{t('harness.modal.idLabel')}</span>
                <input
                  type="text"
                  required
                  className={css.hfInput}
                  value={customId}
                  onChange={(e) => { setCustomId(e.target.value) }}
                  placeholder={t('harness.modal.idPlaceholder')}
                  data-custom-harness-id="true"
                />
              </label>
              <label className={css.hfField}>
                <span>{t('harness.modal.nameLabel')}</span>
                <input
                  type="text"
                  required
                  className={css.hfInput}
                  value={customName}
                  onChange={(e) => { setCustomName(e.target.value) }}
                  placeholder={t('harness.modal.namePlaceholder')}
                  data-custom-harness-name="true"
                />
              </label>
              <label className={css.hfField}>
                <span>{t('harness.modal.protocolLabel')}</span>
                <select
                  className={css.hfInput}
                  value={customProtocol}
                  onChange={(e) => {
                    const next = e.target.value === 'cli' ? 'cli' : 'acp'
                    setCustomProtocol(next)
                    if (next === 'acp' && customArgs === '') setCustomArgs('acp')
                  }}
                  data-custom-harness-protocol="true"
                >
                  <option value="acp">{t('harness.modal.protocolAcp')}</option>
                  <option value="cli">{t('harness.modal.protocolCli')}</option>
                </select>
              </label>
              <label className={css.hfField}>
                <span>{t('harness.modal.commandLabel')}</span>
                <input
                  type="text"
                  required
                  className={css.hfInput}
                  value={customCommand}
                  onChange={(e) => { setCustomCommand(e.target.value) }}
                  placeholder={t('harness.modal.commandPlaceholder')}
                  data-custom-harness-command="true"
                />
              </label>
              <label className={css.hfField}>
                <span>{t('harness.modal.argsLabel')}</span>
                <input
                  type="text"
                  className={css.hfInput}
                  value={customArgs}
                  onChange={(e) => { setCustomArgs(e.target.value) }}
                  placeholder={t('harness.modal.argsPlaceholder')}
                  data-custom-harness-args="true"
                />
              </label>
              <label className={css.hfField}>
                <span>{t('harness.modal.authEnvLabel')}</span>
                <input
                  type="text"
                  className={css.hfInput}
                  value={customAuthEnv}
                  onChange={(e) => { setCustomAuthEnv(e.target.value) }}
                  placeholder={t('harness.modal.authEnvPlaceholder')}
                  data-custom-harness-auth-env="true"
                />
              </label>
              <label className={css.hfField}>
                <span>{t('harness.modal.maxSlotsLabel')}</span>
                <input
                  type="number"
                  min={1}
                  max={32}
                  className={css.hfInput}
                  value={customMaxSlots}
                  onChange={(e) => { setCustomMaxSlots(e.target.value) }}
                  data-custom-harness-slots="true"
                />
              </label>
            </div>
            <div className={css.hfModalActions}>
              <button
                type="button"
                className={css.btn}
                onClick={() => { setShowCustomModal(false) }}
              >
                {t('harness.modal.cancel')}
              </button>
              <button
                type="submit"
                className={`${css.btn} ${css.btnPrimary}`}
                disabled={savingCustom || !state.connected}
                data-custom-harness-submit="true"
              >
                {savingCustom ? t('harness.modal.submitting') : t('harness.modal.submit')}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* 1. Detected Harnesses Grid */}
      <section className={css.hfSection} aria-label={t('harness.detectedTitle')}>
        <h3 className={css.hfSubTitle}>{t('harness.detectedTitle')}</h3>
        <div className={css.hfGrid} data-harness-grid="true">
          {state.harnesses.map((harness: HarnessFleetDescriptor) => {
            const slotPct = Math.min(100, Math.round((harness.activeSlots / Math.max(1, harness.maxSlots)) * 100))
            return (
              <div
                key={harness.id}
                className={css.auiTray}
                data-harness-card={harness.id}
                data-harness-health={harness.health}
              >
                <div className={`${css.auiCard} ${css.hfHarnessCard}`}>
                  <div className={css.hfHarnessHead}>
                    <div className={css.hfHarnessIdentity}>
                      <span className={healthDotClass(harness.health)} aria-hidden="true" />
                      <strong className={css.trunc}>{harness.displayName}</strong>
                      <span className={`${css.pill} ${css.mono}`}>{harness.protocol}</span>
                    </div>
                    <span className={css.pill}>{t(healthLabelKey(harness.health))}</span>
                  </div>

                  <div className={css.hfMetaRow}>
                    <span className={`${css.mono} ${css.muted}`}>
                      {harness.installed
                        ? `${harness.command}${harness.version === undefined ? '' : ` v${harness.version}`}`
                        : t('harness.notInstalled')}
                    </span>
                    <span className={css.pill}>
                      {t(harness.auth.ready ? 'harness.auth.ready' : 'harness.auth.missing')}
                    </span>
                    {harness.latencyMs !== undefined && (
                      <span className={`${css.mono} ${css.muted}`}>
                        {t('harness.latency', { ms: String(harness.latencyMs) })}
                      </span>
                    )}
                  </div>

                  <div className={css.hfCapList}>
                    {CAPABILITY_KEYS.filter(key => harness.capabilities[key]).map(key => (
                      <span key={key} className={css.hfCapTag}>
                        {t(capabilityLabelKey(key))}
                      </span>
                    ))}
                  </div>

                  <div className={css.hfSlotMeter}>
                    <div className={css.hfSlotTrack}>
                      <div className={css.hfSlotFill} style={{ width: `${String(slotPct)}%` }} />
                    </div>
                    <span className={`${css.mono} ${css.muted}`}>
                      {t('harness.slots', {
                        active: String(harness.activeSlots),
                        max: String(harness.maxSlots),
                      })}
                    </span>
                  </div>

                  <div className={css.hfCardActions}>
                    <button
                      type="button"
                      className={css.btnQuiet}
                      disabled={!state.connected || state.probing || actions === undefined}
                      data-harness-probe={harness.id}
                      onClick={() => { void actions?.probeHarnesses(harness.id) }}
                    >
                      {t('harness.reprobeOne')}
                    </button>
                    {harness.custom && (
                      <button
                        type="button"
                        className={css.btnQuiet}
                        disabled={!state.connected || actions === undefined}
                        data-harness-remove={harness.id}
                        onClick={() => { void actions?.removeCustomHarness(harness.id) }}
                      >
                        {t('harness.removeCustom')}
                      </button>
                    )}
                  </div>
                </div>
                <div className={css.auiFoot}>
                  <span>{harness.diagnostic ?? harness.auth.detail ?? harness.description}</span>
                  <span className={css.mono}>{harness.id}</span>
                </div>
              </div>
            )
          })}
        </div>
      </section>

      {/* 2. Multi-Harness Fan-Out & Single Dispatcher */}
      <section className={css.hfSection} aria-label={t('harness.dispatch.title')}>
        <div className={css.auiTray}>
          <form
            className={`${css.auiCard} ${css.hfDispatcher}`}
            data-harness-dispatcher="true"
            onSubmit={(e) => { void handleDispatchSubmit(e) }}
          >
            <div className={css.hfDispatchHead}>
              <h3 className={css.hfSubTitle}>{t('harness.dispatch.title')}</h3>
              <input
                type="text"
                className={css.hfInput}
                value={label}
                onChange={(e) => { setLabel(e.target.value) }}
                placeholder={t('harness.dispatch.labelPlaceholder')}
                aria-label={t('harness.dispatch.labelPlaceholder')}
                data-dispatch-label="true"
              />
            </div>

            <textarea
              className={css.hfTextarea}
              rows={3}
              value={prompt}
              onChange={(e) => { setPrompt(e.target.value) }}
              placeholder={t('harness.dispatch.promptPlaceholder')}
              aria-label={t('harness.dispatch.promptPlaceholder')}
              data-dispatch-prompt="true"
            />

            <div className={css.hfSelectorBlock}>
              <span className={css.muted}>{t('harness.dispatch.selectHarnesses')}</span>
              <div className={css.hfCheckboxRow}>
                {state.harnesses.map((harness) => {
                  const checked = selectedHarnesses.includes(harness.id)
                  return (
                    <label
                      key={harness.id}
                      className={checked ? `${css.hfCheckPill} ${css.hfCheckPillActive}` : css.hfCheckPill}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        data-dispatch-harness={harness.id}
                        onChange={() => { toggleHarnessSelection(harness.id) }}
                      />
                      <span className={healthDotClass(harness.health)} aria-hidden="true" />
                      <span>{harness.displayName}</span>
                    </label>
                  )
                })}
              </div>
            </div>

            <div className={css.hfDispatchFooter}>
              <div className={css.hfDispatchOptions}>
                <label className={css.hfPriorityControl}>
                  <span className={css.muted}>{t('harness.dispatch.cwdLabel')}</span>
                  {state.workspaces.length > 0 ? (
                    <select
                      className={css.hfSelect}
                      value={cwd}
                      data-dispatch-cwd-select="true"
                      onChange={(e) => { setCwd(e.target.value) }}
                    >
                      {state.workspaces.map(ws => (
                        <option key={ws.id} value={ws.cwd}>
                          {`${ws.label} (${ws.cwd})`}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input
                      type="text"
                      className={css.hfInput}
                      value={cwd}
                      placeholder={t('harness.dispatch.cwdPlaceholder')}
                      aria-label={t('harness.dispatch.cwdLabel')}
                      data-dispatch-cwd-input="true"
                      onChange={(e) => { setCwd(e.target.value) }}
                    />
                  )}
                </label>

                <label className={css.hfPriorityControl}>
                  <span className={css.muted}>{t('harness.dispatch.permissionLabel')}</span>
                  <select
                    className={css.hfSelect}
                    value={permissionMode}
                    data-dispatch-permission="true"
                    onChange={(e) => { setPermissionMode(e.target.value as HarnessFleetPermissionMode) }}
                  >
                    {PERMISSION_MODES.map(mode => (
                      <option key={mode} value={mode}>
                        {t(permissionModeLabelKey(mode))}
                      </option>
                    ))}
                  </select>
                </label>

                <label className={css.hfToggle}>
                  <input
                    type="checkbox"
                    checked={isolateWorktree}
                    data-dispatch-worktree="true"
                    onChange={(e) => { setIsolateWorktree(e.target.checked) }}
                  />
                  <span>{t('harness.dispatch.isolateWorktree')}</span>
                </label>

                <label className={css.hfPriorityControl}>
                  <span className={css.muted}>{t('harness.dispatch.priorityLabel')}</span>
                  <select
                    className={css.hfSelect}
                    value={priority}
                    data-dispatch-priority="true"
                    onChange={(e) => { setPriority(e.target.value as HarnessFleetPriority) }}
                  >
                    {PRIORITIES.map(level => (
                      <option key={level} value={level}>
                        {t(priorityLabelKey(level))}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              <button
                type="submit"
                className={`${css.btn} ${css.btnPrimary}`}
                disabled={!state.connected || state.dispatching || prompt.trim().length === 0 || actions === undefined}
                data-dispatch-submit="true"
              >
                {state.dispatching
                  ? t('harness.dispatch.submitting')
                  : selectedHarnesses.length > 1
                    ? t('harness.dispatch.submitFanOut', { count: String(selectedHarnesses.length) })
                    : t('harness.dispatch.submitSingle', { harness: selectedFirstName })}
              </button>
            </div>
          </form>
        </div>
      </section>

      {/* 3A. Fan-Out Side-by-Side Comparison Groups */}
      {state.fanOuts.length > 0 && (
        <section className={css.hfSection} aria-label={t('harness.fanOut.title')}>
          <h3 className={css.hfSubTitle}>{t('harness.fanOut.title')}</h3>
          <div className={css.hfFanOutList}>
            {state.fanOuts.map((group) => {
              const childRuns = group.runIds
                .map(id => runById.get(id))
                .filter((entry): entry is HarnessFleetRunRecord => entry !== undefined)
              const comparingDiffs = expandedFanOutDiffs[group.fanOutId] === true
              return (
                <div key={group.fanOutId} className={css.auiTray} data-fanout-group={group.fanOutId}>
                  <div className={`${css.auiCard} ${css.hfFanOutCard}`}>
                    <div className={css.hfFanOutHead}>
                      <div className={css.hfRunIdentity}>
                        <strong>{group.label}</strong>
                        <span className={css.pill}>{t(fanOutStatusLabelKey(group.status))}</span>
                      </div>
                      <button
                        type="button"
                        className={css.btnQuiet}
                        data-fanout-compare-diffs={group.fanOutId}
                        onClick={() => { toggleFanOutCompare(group) }}
                      >
                        {comparingDiffs ? t('harness.fanOut.hideDiffs') : t('harness.fanOut.compareDiffs')}
                      </button>
                    </div>

                    <div className={css.hfSideBySideGrid}>
                      {childRuns.map((run) => {
                        const isWinner = group.winnerRunId === run.runId
                        const canAccept = group.status !== 'accepted'
                          && group.status !== 'cancelled'
                          && actions !== undefined
                          && (run.status === 'completed' || run.status === 'running')
                        const runDiff = state.diffsByRunId[run.runId] ?? run.diff
                        return (
                          <RunWorkerCard
                            key={run.runId}
                            run={run}
                            diff={runDiff}
                            loadingDiff={state.loadingDiffRunIds.includes(run.runId)}
                            expandedDiff={comparingDiffs || expandedDiffRunIds[run.runId] === true}
                            onToggleDiff={() => { toggleRunDiff(run.runId) }}
                            actions={actions}
                            t={t}
                            winnerBadge={isWinner}
                            canAcceptWinner={canAccept}
                            acceptingWinner={state.acceptingFanOutId === group.fanOutId}
                            onAcceptWinner={() => { void actions?.acceptFanOutWinner(group.fanOutId, run.runId) }}
                          />
                        )
                      })}
                    </div>
                  </div>
                </div>
              )
            })}
          </div>
        </section>
      )}

      {/* 3B. Active Worker Slots & Live Fleet Monitor */}
      <section className={css.hfSection} aria-label={t('harness.runs.title')}>
        <h3 className={css.hfSubTitle}>{t('harness.runs.title')}</h3>
        {standaloneRuns.length === 0 && state.fanOuts.length === 0
          ? (
            <div className={css.auiTray}>
              <div className={css.auiCard}>
                <div className={css.emptyNotice}>{t('harness.runs.empty')}</div>
              </div>
            </div>
          )
          : (
            <div
              className={css.hfRunsList}
              data-harness-runs-list="true"
              ref={runsVirtual.containerRef}
              onScroll={runsVirtual.onScroll}
              style={runsVirtual.containerStyle}
            >
              {runsVirtual.topSpacerHeight > 0 && <div style={{ height: runsVirtual.topSpacerHeight }} aria-hidden="true" />}
              {visibleStandaloneRuns.map(run => (
                <RunWorkerCard
                  key={run.runId}
                  run={run}
                  diff={state.diffsByRunId[run.runId] ?? run.diff}
                  loadingDiff={state.loadingDiffRunIds.includes(run.runId)}
                  expandedDiff={expandedDiffRunIds[run.runId] === true}
                  onToggleDiff={() => { toggleRunDiff(run.runId) }}
                  actions={actions}
                  t={t}
                  busyWorktree={state.busyWorktreeRunId === run.runId}
                />
              ))}
              {runsVirtual.bottomSpacerHeight > 0 && <div style={{ height: runsVirtual.bottomSpacerHeight }} aria-hidden="true" />}
            </div>
          )}
      </section>
    </div>
  )
}

/**
 * Orca-style Multi-Harness Fleet & Worktree Console UI rendered inside Swarm Workbench.
 * Memoized and virtualized for smooth 60fps timeline scrubbing.
 * @param props - Reactive fleet state, optional timeline state, RPC action callbacks, and bilingual translator.
 * @returns Complete Harness Fleet Console view.
 */
export const HarnessFleetView = memo(HarnessFleetViewInner)
