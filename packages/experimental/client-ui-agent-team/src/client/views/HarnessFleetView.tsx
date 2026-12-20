/**
 * Paradev + Paseo inspired Multi-Agent Engine & Parallel Workspace Orchestrator UI:
 * 1. Calm single-bar Parallel Task Launcher with 3 one-click collaboration intents
 *    (`auto`, `compare`, `advisor`) and compact Project/Workspace & Engine pills.
 * 2. Crisp Paradev-style Parallel Workspace Cards with engine glyph, workspace & branch
 *    pill, live status dot, `+additions / -deletions` diff badge, and minimal actions
 *    (Open Chat, Changes, Accept & Merge, Archive).
 * 3. Integrated Changes/Diff Split View for inspecting per-file patches, live output,
 *    and mid-run steering without leaving the workspace list.
 * 4. Discreet Engine Settings drawer for probing CLIs and registering custom ACP/CLI engines.
 *
 * @module @moonweaveai/orsus-experimental-client-ui-agent-team/client/views/HarnessFleetView
 */

import { memo, useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import type { TranslateNS } from '@moonweaveai/orsus-client-ui-slots'
import { MenuSurface, useDismissOnOutsidePointer } from '@moonweaveai/orsus-client-ui-primitives'
import type { NS, TeamKey } from '../locales.ts'
import type { SwarmTimelineState } from '../swarm-timeline-store.ts'
import { useVirtualWindow } from '../virtual-window.ts'
import {
  isWritableFleetActions,
  type HarnessFleetActions,
  type HarnessFleetCollaborationMode,
  type HarnessFleetDescriptor,
  type HarnessFleetDiffFile,
  type HarnessFleetDiffSummary,
  type HarnessFleetFamily,
  type HarnessFleetFanOutGroup,
  type HarnessFleetHealth,
  type HarnessFleetReadActions,
  type HarnessFleetRunRecord,
  type HarnessFleetRunStatus,
  type HarnessFleetState,
  type HarnessFleetWorkspaceOption,
} from '../harness-fleet-store.ts'
import css from '../SwarmWorkbench.module.css'

/** Props for {@link HarnessFleetView}. */
export interface HarnessFleetViewProps {
  /** Live Harness Fleet snapshot from `harnessFleet` RPC store. */
  readonly state: HarnessFleetState
  /** Read-only (`refresh`, `loadRunDiff`) or full writable RPC actions for the Harness Fleet Console. */
  readonly actions?: HarnessFleetReadActions | HarnessFleetActions | undefined
  /** Optional global Swarm timeline state used to surface historical harness runs when scrubbing. */
  readonly timeline?: SwarmTimelineState | undefined
  /** Optional callback opening the durable Orsus Session backing a workspace run. */
  readonly onOpenSession?: ((sessionId: SessionId) => void) | undefined
  /** Hide all dispatch, engine-config, steering, approval, and worktree mutation controls (monitor-only mode). */
  readonly readOnly?: boolean | undefined
  /** Localized translator bound to `agent-team`. */
  readonly t: TranslateNS<typeof NS>
}

const INTENTS: readonly HarnessFleetCollaborationMode[] = ['auto', 'compare', 'advisor']

function intentLabelKey(mode: HarnessFleetCollaborationMode): TeamKey {
  switch (mode) {
    case 'auto': return 'harness.launcher.intent.auto'
    case 'compare': return 'harness.launcher.intent.compare'
    case 'advisor': return 'harness.launcher.intent.advisor'
  }
}

function intentDescKey(mode: HarnessFleetCollaborationMode): TeamKey {
  switch (mode) {
    case 'auto': return 'harness.launcher.intent.autoDesc'
    case 'compare': return 'harness.launcher.intent.compareDesc'
    case 'advisor': return 'harness.launcher.intent.advisorDesc'
  }
}

function intentSubmitKey(mode: HarnessFleetCollaborationMode): TeamKey {
  switch (mode) {
    case 'auto': return 'harness.launcher.submitAuto'
    case 'compare': return 'harness.launcher.submitCompare'
    case 'advisor': return 'harness.launcher.submitAdvisor'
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

function runStatusDotClass(run: HarnessFleetRunRecord): string {
  if (run.status === 'running') return `${css.statusDot} ${css.statusDotRunning}`
  if (run.status === 'failed') return `${css.statusDot} ${css.statusDotError}`
  if (run.status === 'paused') return `${css.statusDot} ${css.statusDotWaiting}`
  if (run.status === 'completed' && run.worktreePath !== undefined && run.worktreeResolution === undefined) {
    return `${css.statusDot} ${css.statusDotWaiting}`
  }
  if (run.status === 'completed') return `${css.statusDot} ${css.statusDotDone}`
  return css.statusDot ?? ''
}

function runStatusLabelKey(run: HarnessFleetRunRecord): TeamKey {
  if (run.status === 'completed' && run.worktreePath !== undefined && run.worktreeResolution === undefined) {
    return 'harness.card.statusReview'
  }
  switch (run.status) {
    case 'queued': return 'harness.runs.status.queued'
    case 'running': return 'harness.runs.status.running'
    case 'paused': return 'harness.runs.status.paused'
    case 'completed': return 'harness.runs.status.completed'
    case 'failed': return 'harness.runs.status.failed'
    case 'cancelled': return 'harness.runs.status.cancelled'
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

function isEngineSelectable(descriptor: HarnessFleetDescriptor): boolean {
  return descriptor.id === 'orsus' || (descriptor.installed && descriptor.health === 'ready')
}

function EngineIconSvg({ family }: { readonly family: HarnessFleetFamily }) {
  if (family === 'orsus') {
    return (
      <svg width="11" height="11" viewBox="0 0 12 12" fill="none" aria-hidden="true">
        <circle cx="6" cy="6" r="4.2" stroke="currentColor" strokeWidth="1.6" />
      </svg>
    )
  }
  if (family === 'claude-code') {
    return (
      <svg width="11" height="11" viewBox="0 0 12 12" fill="none" aria-hidden="true">
        <path d="M6 1.5v9M2 3.8l8 4.4M10 3.8L2 8.2" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
      </svg>
    )
  }
  if (family === 'codex') {
    return (
      <svg width="11" height="11" viewBox="0 0 12 12" fill="none" aria-hidden="true">
        <path d="M4.2 3L1.8 6l2.4 3M7.8 3l2.4 3-2.4 3" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    )
  }
  return (
    <svg width="11" height="11" viewBox="0 0 12 12" fill="none" aria-hidden="true">
      <rect x="2.2" y="2.2" width="7.6" height="7.6" rx="2" stroke="currentColor" strokeWidth="1.4" />
    </svg>
  )
}

function cleanWorkspaceDisplay(
  workspace: HarnessFleetWorkspaceOption | undefined,
  fallback: string,
): string {
  if (workspace === undefined) return fallback
  const trimmed = workspace.label.trim()
  if (trimmed.length === 0 || trimmed.includes('/') || trimmed.includes('\\')) return fallback
  return trimmed
}

function runWorkspaceDisplay(
  run: HarnessFleetRunRecord,
  workspaces: readonly HarnessFleetWorkspaceOption[],
  fallback: string,
): string {
  if (run.workspaceLabel !== undefined && run.workspaceLabel.trim().length > 0) {
    return run.workspaceLabel
  }
  const match = workspaces.find(ws => ws.cwd === run.repositoryRoot || ws.cwd === run.cwd)
  if (match !== undefined) return cleanWorkspaceDisplay(match, fallback)
  return fallback
}

function extractFilePatch(patch: string, filePath: string | null): string {
  if (filePath === null || patch.trim().length === 0) return patch
  const sections = patch.split(/(?=^diff --git )/mu)
  const matched = sections.find(section => section.includes(`b/${filePath}`) || section.includes(`a/${filePath}`))
  return matched ?? patch
}

function mapSpanStatusToHarnessStatus(status: 'running' | 'ok' | 'error' | 'waiting' | 'stopped'): HarnessFleetRunStatus {
  switch (status) {
    case 'running': return 'running'
    case 'ok': return 'completed'
    case 'error': return 'failed'
    case 'waiting': return 'paused'
    case 'stopped': return 'cancelled'
  }
}

function EngineBadge({
  family,
  name,
}: {
  readonly family: HarnessFleetFamily
  readonly name: string
}) {
  return (
    <span className={css.hfEngineBadge}>
      <span className={css.hfEngineIcon} data-engine-family={family} aria-hidden="true">
        <EngineIconSvg family={family} />
      </span>
      <span className={css.trunc}>{name}</span>
    </span>
  )
}

function ChangesSplitPane({
  run,
  engineName,
  workspaceLabel,
  diff,
  loadingDiff,
  actions,
  onOpenSession,
  onClose,
  readOnly,
  t,
}: {
  readonly run: HarnessFleetRunRecord
  readonly engineName: string
  readonly workspaceLabel: string
  readonly diff: HarnessFleetDiffSummary | undefined
  readonly loadingDiff: boolean
  readonly actions?: HarnessFleetActions | undefined
  readonly onOpenSession?: ((sessionId: SessionId) => void) | undefined
  readonly onClose: () => void
  readonly readOnly: boolean
  readonly t: TranslateNS<typeof NS>
}) {
  const [activeTab, setActiveTab] = useState<'changes' | 'output'>('changes')
  const [selectedFile, setSelectedFile] = useState<string | null>(null)
  const [steerText, setSteerText] = useState('')
  const [steering, setSteering] = useState(false)

  useEffect(() => {
    setSelectedFile(diff?.files[0]?.path ?? null)
  }, [run.runId, diff?.files.length])

  const isActive = run.status === 'queued' || run.status === 'running' || run.status === 'paused'
  const effectivePatch = useMemo(
    () => extractFilePatch(diff?.patch ?? '', selectedFile),
    [diff?.patch, selectedFile],
  )
  const patchLines = useMemo(
    () => effectivePatch.split(/\r?\n/u).slice(0, 260),
    [effectivePatch],
  )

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
    <aside
      className={css.auiTray}
      data-changes-split-view={run.runId}
      aria-label={t('harness.card.viewChanges')}
    >
      <div className={`${css.auiCard} ${css.hfSplitCard}`}>
        <div className={css.hfSplitHeader}>
          <div className={css.hfSplitIdentity}>
            <EngineBadge family={run.family} name={engineName} />
            <strong className={css.trunc}>{run.label}</strong>
            <span className={css.pill}>{workspaceLabel}</span>
            {run.worktreeBranch !== undefined && (
              <span className={`${css.pill} ${css.mono}`}>{run.worktreeBranch}</span>
            )}
          </div>
          <div className={css.hfActionGroup}>
            {run.sessionId !== undefined && onOpenSession !== undefined && (
              <button
                type="button"
                className={css.btnQuiet}
                data-split-open-session={run.runId}
                onClick={() => { onOpenSession(run.sessionId as SessionId) }}
              >
                {t('harness.card.openSession')}
              </button>
            )}
            <button
              type="button"
              className={css.btnQuiet}
              data-split-close="true"
              onClick={onClose}
            >
              {t('harness.card.closeSplit')}
            </button>
          </div>
        </div>

        <div className={css.hfSplitTabs} role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'changes'}
            className={activeTab === 'changes' ? `${css.viewPill} ${css.viewPillActive}` : css.viewPill}
            data-split-tab="changes"
            onClick={() => { setActiveTab('changes') }}
          >
            {t('harness.card.filesTab', { count: String(diff?.filesChanged ?? 0) })}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'output'}
            className={activeTab === 'output' ? `${css.viewPill} ${css.viewPillActive}` : css.viewPill}
            data-split-tab="output"
            onClick={() => { setActiveTab('output') }}
          >
            {t('harness.card.outputTab')}
          </button>
        </div>

        {activeTab === 'changes'
          ? (
            <div className={css.hfSplitBody} data-harness-diff-viewer="true">
              {loadingDiff
                ? <div className={css.hfDiffEmpty}>{t('harness.runs.loadingDiff')}</div>
                : diff === undefined || (diff.filesChanged === 0 && diff.patch.trim().length === 0)
                  ? <div className={css.hfDiffEmpty}>{t('harness.runs.diffEmpty')}</div>
                  : (
                    <div className={css.hfDiffSplitGrid}>
                      {diff.files.length > 0 && (
                        <div className={css.hfDiffFileList} data-split-file-list="true">
                          {diff.files.map((file: HarnessFleetDiffFile) => {
                            const active = selectedFile === file.path
                            return (
                              <button
                                key={file.path}
                                type="button"
                                className={active ? `${css.hfDiffFileBtn} ${css.hfDiffFileBtnActive}` : css.hfDiffFileBtn}
                                onClick={() => { setSelectedFile(file.path) }}
                              >
                                <span className={`${css.trunc} ${css.mono}`}>{file.path}</span>
                                <span className={`${css.mono} ${css.hfDiffMiniStat}`}>
                                  <span className={css.hfDiffAdd}>+{file.insertions}</span>
                                  {' '}
                                  <span className={css.hfDiffDel}>-{file.deletions}</span>
                                </span>
                              </button>
                            )
                          })}
                        </div>
                      )}
                      <pre className={css.hfDiffCode} data-split-patch="true">
                        {patchLines.map((line, index) => {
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
                    </div>
                  )}
            </div>
          )
          : (
            <div className={css.hfSplitBody}>
              <pre className={css.hfDiffCode} data-run-full-output={run.runId}>
                {run.output.length > 0 ? run.output : t('harness.runs.outputWaiting')}
              </pre>
              {(run.toolCalls?.length ?? 0) > 0 && (
                <div className={css.hfDiffFiles} data-run-tool-calls={run.runId}>
                  {(run.toolCalls ?? []).map((call, idx) => (
                    <span key={`${call.callId ?? call.toolName}-${String(idx)}`} className={`${css.pill} ${css.mono}`}>
                      {`${call.toolName} · ${call.status}${call.summary ? ` (${call.summary})` : ''}`}
                    </span>
                  ))}
                </div>
              )}
              {!readOnly && isActive && actions !== undefined && (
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
            </div>
          )}
      </div>
    </aside>
  )
}

function WorkspaceRunCard({
  run,
  engineName,
  workspaceLabel,
  diff,
  selectedForSplit,
  onSelectChanges,
  actions,
  onOpenSession,
  t,
  winnerBadge,
  canAcceptWinner,
  acceptingWinner,
  onAcceptWinner,
  busyWorktree,
  readOnly,
}: {
  readonly run: HarnessFleetRunRecord
  readonly engineName: string
  readonly workspaceLabel: string
  readonly diff: HarnessFleetDiffSummary | undefined
  readonly selectedForSplit: boolean
  readonly onSelectChanges: () => void
  readonly actions?: HarnessFleetActions | undefined
  readonly onOpenSession?: ((sessionId: SessionId) => void) | undefined
  readonly t: TranslateNS<typeof NS>
  readonly winnerBadge?: boolean | undefined
  readonly canAcceptWinner?: boolean | undefined
  readonly acceptingWinner?: boolean | undefined
  readonly onAcceptWinner?: (() => void) | undefined
  readonly busyWorktree?: boolean | undefined
  readonly readOnly: boolean
}) {
  const isActive = run.status === 'queued' || run.status === 'running' || run.status === 'paused'
  const canAcceptSolo = !readOnly
    && run.fanOutId === undefined
    && run.status === 'completed'
    && run.worktreePath !== undefined
    && run.worktreeResolution === undefined
    && actions?.acceptRunWorktree !== undefined
  const canArchiveSolo = !readOnly
    && run.fanOutId === undefined
    && run.worktreePath !== undefined
    && run.worktreeResolution === undefined
    && !isActive
    && actions?.discardRunWorktree !== undefined
  const hasDiffStats = diff !== undefined && (diff.insertions > 0 || diff.deletions > 0 || diff.filesChanged > 0)

  return (
    <article
      className={selectedForSplit ? `${css.auiTray} ${css.hfWorkspaceCardSelected}` : css.auiTray}
      data-harness-run={run.runId}
      data-workspace-card={run.runId}
      data-harness-run-status={run.status}
    >
      <div className={`${css.auiCard} ${css.hfWorkspaceCard}`}>
        <div className={css.hfRunHead}>
          <div className={css.hfRunIdentity}>
            <span className={runStatusDotClass(run)} aria-hidden="true" />
            <EngineBadge family={run.family} name={engineName} />
            <span className={css.hfRunTitle}>{run.label}</span>
          </div>
          <div className={css.hfRunMetrics}>
            {hasDiffStats && (
              <span className={`${css.pill} ${css.mono} ${css.hfDiffPill}`} data-card-diff-badge={run.runId}>
                <span className={css.hfDiffAdd}>+{diff.insertions}</span>
                {' '}
                <span className={css.hfDiffDel}>-{diff.deletions}</span>
              </span>
            )}
            <span className={css.pill}>{t(runStatusLabelKey(run))}</span>
          </div>
        </div>

        <div className={css.hfWorkspaceMeta}>
          <span className={css.pill}>{workspaceLabel}</span>
          {run.worktreeBranch !== undefined && (
            <span className={`${css.pill} ${css.mono}`} data-worktree-branch={run.worktreeBranch}>
              {run.worktreeBranch}
            </span>
          )}
          {run.mode === 'advisor' && (
            <span className={css.pill}>{t('harness.card.modeAdvisor')}</span>
          )}
          {winnerBadge === true && (
            <span className={`${css.pill} ${css.hfWinnerPill}`} data-fanout-winner-badge="true">
              {t('harness.fanOut.winnerBadge')}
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

        <p className={css.hfCardExcerpt} data-harness-output-preview="true">
          {run.outputPreview.length > 0 ? run.outputPreview : t('harness.runs.outputWaiting')}
        </p>

        {run.diagnostic !== undefined && run.diagnostic.length > 0 && (
          <div className={css.hfDiagnostic}>{run.diagnostic}</div>
        )}

        <div className={css.hfCardFootActions}>
          {run.sessionId !== undefined && onOpenSession !== undefined && (
            <button
              type="button"
              className={css.btnQuiet}
              data-card-open-session={run.runId}
              onClick={() => { onOpenSession(run.sessionId as SessionId) }}
            >
              {t('harness.card.openSession')}
            </button>
          )}
          <button
            type="button"
            className={css.btnQuiet}
            data-card-view-changes={run.runId}
            onClick={onSelectChanges}
          >
            {t('harness.card.viewChanges')}
          </button>
          {canAcceptSolo && (
            <button
              type="button"
              className={`${css.btn} ${css.btnPrimary}`}
              disabled={busyWorktree === true}
              data-run-accept-worktree={run.runId}
              onClick={() => { void actions.acceptRunWorktree?.(run.runId) }}
            >
              {t('harness.card.acceptMerge')}
            </button>
          )}
          {!readOnly && canAcceptWinner === true && onAcceptWinner !== undefined && (
            <button
              type="button"
              className={`${css.btn} ${css.btnPrimary}`}
              disabled={acceptingWinner === true}
              data-accept-winner={`${run.fanOutId ?? ''}:${run.runId}`}
              onClick={onAcceptWinner}
            >
              {acceptingWinner === true ? t('harness.fanOut.accepting') : t('harness.card.acceptMerge')}
            </button>
          )}
          {canArchiveSolo && (
            <button
              type="button"
              className={css.btnQuiet}
              disabled={busyWorktree === true}
              data-run-discard-worktree={run.runId}
              onClick={() => { void actions.discardRunWorktree?.(run.runId) }}
            >
              {t('harness.card.archive')}
            </button>
          )}
          {!readOnly && isActive && actions !== undefined && (
            <button
              type="button"
              className={css.btnQuiet}
              data-run-cancel={run.runId}
              onClick={() => { void actions.cancelRun(run.runId) }}
            >
              {t('harness.runs.cancel')}
            </button>
          )}
        </div>
      </div>
    </article>
  )
}

function HarnessFleetViewInner({ state, actions, timeline, onOpenSession, readOnly = false, t }: HarnessFleetViewProps) {
  const writeActions = !readOnly && isWritableFleetActions(actions) ? actions : undefined
  const [intent, setIntent] = useState<HarnessFleetCollaborationMode>('auto')
  const [prompt, setPrompt] = useState('')
  const [selectedEngine, setSelectedEngine] = useState<string>('auto')
  const [selectedCwd, setSelectedCwd] = useState<string>(() => state.workspaces[0]?.cwd ?? state.defaultCwd)
  const [workspaceMenuOpen, setWorkspaceMenuOpen] = useState(false)
  const [engineMenuOpen, setEngineMenuOpen] = useState(false)
  const [engineDrawerOpen, setEngineDrawerOpen] = useState(false)
  const [showCustomForm, setShowCustomForm] = useState(false)
  const [selectedSplitRunId, setSelectedSplitRunId] = useState<string | null>(null)

  const [customId, setCustomId] = useState('')
  const [customName, setCustomName] = useState('')
  const [customProtocol, setCustomProtocol] = useState<'acp' | 'cli'>('acp')
  const [customCommand, setCustomCommand] = useState('')
  const [customArgs, setCustomArgs] = useState('acp')
  const [customAuthEnv, setCustomAuthEnv] = useState('')
  const [customMaxSlots, setCustomMaxSlots] = useState('2')
  const [savingCustom, setSavingCustom] = useState(false)

  const workspaceMenuRef = useRef<HTMLDivElement>(null)
  const engineMenuRef = useRef<HTMLDivElement>(null)
  useDismissOnOutsidePointer(workspaceMenuRef, workspaceMenuOpen, setWorkspaceMenuOpen)
  useDismissOnOutsidePointer(engineMenuRef, engineMenuOpen, setEngineMenuOpen)

  useEffect(() => {
    if (selectedCwd.trim().length === 0) {
      const candidate = state.workspaces[0]?.cwd ?? state.defaultCwd
      if (candidate.length > 0 && candidate !== '/') setSelectedCwd(candidate)
    }
  }, [state.workspaces, state.defaultCwd, selectedCwd])

  const readyEngines = useMemo(
    () => state.harnesses.filter(isEngineSelectable),
    [state.harnesses],
  )
  const harnessById = useMemo(
    () => new Map(state.harnesses.map(h => [h.id, h])),
    [state.harnesses],
  )

  useEffect(() => {
    if (selectedEngine !== 'auto') {
      const chosen = harnessById.get(selectedEngine)
      if (chosen === undefined || !isEngineSelectable(chosen)) {
        setSelectedEngine('auto')
      }
    }
  }, [selectedEngine, harnessById])

  const activeWorkspace = useMemo(
    () => state.workspaces.find(ws => ws.cwd === selectedCwd) ?? state.workspaces[0],
    [state.workspaces, selectedCwd],
  )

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
    itemHeight: 156,
    overscan: 6,
    maxViewportHeight: 680,
    threshold: 40,
  })
  const visibleStandaloneRuns = standaloneRuns.slice(runsVirtual.startIndex, runsVirtual.endIndex)
  const splitRun = selectedSplitRunId === null ? undefined : runById.get(selectedSplitRunId)

  const openChangesSplit = (runId: string): void => {
    setSelectedSplitRunId(current => (current === runId ? null : runId))
    if (state.diffsByRunId[runId] === undefined) {
      void actions?.loadRunDiff(runId)
    }
  }

  const submitLauncher = async (event?: FormEvent): Promise<void> => {
    event?.preventDefault()
    const trimmedPrompt = prompt.trim()
    if (trimmedPrompt.length === 0 || writeActions === undefined) return
    const targetCwd = activeWorkspace?.cwd ?? (selectedCwd.trim().length > 0 && selectedCwd !== '/' ? selectedCwd.trim() : undefined)
    const canIsolate = activeWorkspace?.isGitRepo !== false

    if (intent === 'compare') {
      const orderedIds: string[] = []
      if (selectedEngine !== 'auto') orderedIds.push(selectedEngine)
      for (const engine of readyEngines) {
        if (!orderedIds.includes(engine.id)) orderedIds.push(engine.id)
      }
      const pair = orderedIds.slice(0, 2)
      if (pair.length >= 2) {
        const createdGroup = await writeActions.fanOutRuns({
          prompt: trimmedPrompt,
          harnessIds: pair,
          isolateWorktree: canIsolate,
          mode: 'compare',
          ...(targetCwd === undefined ? {} : { cwd: targetCwd }),
        })
        if (createdGroup !== undefined) setPrompt('')
        return
      }
      const solo = await writeActions.dispatchRun({
        prompt: trimmedPrompt,
        ...(pair[0] === undefined ? {} : { preferredHarness: pair[0] }),
        isolateWorktree: canIsolate,
        mode: 'compare',
        ...(targetCwd === undefined ? {} : { cwd: targetCwd }),
      })
      if (solo !== undefined) setPrompt('')
      return
    }

    if (intent === 'advisor') {
      const contrasting = selectedEngine !== 'auto'
        ? selectedEngine
        : (readyEngines.find(engine => engine.id !== 'orsus')?.id ?? readyEngines[0]?.id)
      const created = await writeActions.dispatchRun({
        prompt: trimmedPrompt,
        ...(contrasting === undefined ? {} : { preferredHarness: contrasting }),
        isolateWorktree: false,
        readOnly: true,
        mode: 'advisor',
        ...(targetCwd === undefined ? {} : { cwd: targetCwd }),
      })
      if (created !== undefined) setPrompt('')
      return
    }

    const created = await writeActions.dispatchRun({
      prompt: trimmedPrompt,
      ...(selectedEngine === 'auto' ? {} : { preferredHarness: selectedEngine }),
      isolateWorktree: canIsolate,
      mode: 'auto',
      ...(targetCwd === undefined ? {} : { cwd: targetCwd }),
    })
    if (created !== undefined) setPrompt('')
  }

  const handlePromptKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault()
      void submitLauncher()
    }
  }

  const handleRegisterCustom = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    if (writeActions === undefined || savingCustom) return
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
      const ok = await writeActions.registerCustomHarness({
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
        setShowCustomForm(false)
      }
    } finally {
      setSavingCustom(false)
    }
  }

  const activeEngineLabel = selectedEngine === 'auto'
    ? t('harness.launcher.engineAuto')
    : (harnessById.get(selectedEngine)?.displayName ?? selectedEngine)
  const activeWorkspaceLabel = cleanWorkspaceDisplay(activeWorkspace, t('harness.launcher.defaultWorkspace'))

  return (
    <div className={css.hfRoot} data-swarm-view="harness-fleet">
      {/* Compact Header */}
      <div className={css.hfTopBar}>
        <div>
          <h2 className={css.hfSectionTitle}>{t('harness.title')}</h2>
          <p className={css.muted}>{t('harness.subtitle')}</p>
        </div>
        <div className={css.hfActionGroup}>
          <span className={`${css.pill} ${css.mono}`}>
            {t('harness.readySummary', { ready: String(readyEngines.length), total: String(state.harnesses.length) })}
          </span>
          {!readOnly && (
            <button
              type="button"
              className={css.btn}
              data-harness-engine-config="true"
              onClick={() => { setEngineDrawerOpen(open => !open) }}
            >
              {t('harness.launcher.engineConfig')}
            </button>
          )}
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

      {/* Paradev / Paseo Clean Single-Bar Parallel Task Launcher */}
      {!readOnly && <section className={css.hfSection} aria-label={t('harness.title')}>
        <div className={css.auiTray}>
          <form
            className={`${css.auiCard} ${css.hfLauncherCard}`}
            data-harness-launcher="true"
            onSubmit={(e) => { void submitLauncher(e) }}
          >
            <div className={css.hfIntentRow} role="radiogroup" aria-label={t('harness.title')}>
              {INTENTS.map((mode) => {
                const active = intent === mode
                return (
                  <button
                    key={mode}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    title={t(intentDescKey(mode))}
                    className={active ? `${css.hfIntentPill} ${css.hfIntentPillActive}` : css.hfIntentPill}
                    data-launcher-intent={mode}
                    onClick={() => { setIntent(mode) }}
                  >
                    <span>{t(intentLabelKey(mode))}</span>
                  </button>
                )
              })}
            </div>

            <textarea
              className={css.hfLauncherInput}
              rows={2}
              value={prompt}
              onChange={(e) => { setPrompt(e.target.value) }}
              onKeyDown={handlePromptKeyDown}
              placeholder={t('harness.launcher.placeholder')}
              aria-label={t('harness.launcher.placeholder')}
              data-dispatch-prompt="true"
            />

            {intent === 'compare' && readyEngines.length < 2 && (
              <div className={css.hfLauncherHint}>{t('harness.launcher.noComparePair')}</div>
            )}

            <div className={css.hfLauncherFooter}>
              <div className={css.hfPillBar}>
                {/* Project / Workspace Pill */}
                <div className={css.hfPillAnchor} ref={workspaceMenuRef}>
                  <button
                    type="button"
                    className={css.hfInlinePill}
                    aria-haspopup="listbox"
                    aria-expanded={workspaceMenuOpen}
                    aria-label={t('harness.launcher.workspacePill')}
                    data-workspace-pill="true"
                    onClick={() => {
                      setEngineMenuOpen(false)
                      setWorkspaceMenuOpen(open => !open)
                    }}
                  >
                    <span className={css.trunc}>{activeWorkspaceLabel}</span>
                    {activeWorkspace?.isGitRepo === true && activeWorkspace.defaultBranch !== undefined && (
                      <span className={`${css.mono} ${css.muted}`}>{activeWorkspace.defaultBranch}</span>
                    )}
                    {activeWorkspace?.isGitRepo === false && (
                      <span className={css.muted}>{t('harness.launcher.nonGitHint')}</span>
                    )}
                  </button>
                  {workspaceMenuOpen && (
                    <MenuSurface
                      compact
                      role="listbox"
                      aria-label={t('harness.launcher.workspacePill')}
                      className={css.hfMenuPopover}
                      data-workspace-menu="true"
                    >
                      {state.workspaces.length === 0
                        ? (
                          <div className={css.hfMenuItemMuted}>
                            {t('harness.launcher.defaultWorkspace')}
                          </div>
                        )
                        : state.workspaces.map((ws) => {
                          const selected = ws.cwd === activeWorkspace?.cwd
                          return (
                            <button
                              key={ws.id}
                              type="button"
                              role="option"
                              aria-selected={selected}
                              className={selected ? `${css.hfMenuItem} ${css.hfMenuItemActive}` : css.hfMenuItem}
                              data-workspace-option={ws.id}
                              onClick={() => {
                                setSelectedCwd(ws.cwd)
                                setWorkspaceMenuOpen(false)
                              }}
                            >
                              <span className={css.trunc}>{cleanWorkspaceDisplay(ws, t('harness.launcher.defaultWorkspace'))}</span>
                              {ws.isGitRepo === true && ws.defaultBranch !== undefined && (
                                <span className={`${css.mono} ${css.muted}`}>{ws.defaultBranch}</span>
                              )}
                              {ws.isGitRepo === false && (
                                <span className={css.muted}>{t('harness.launcher.nonGitHint')}</span>
                              )}
                            </button>
                          )
                        })}
                    </MenuSurface>
                  )}
                </div>

                {/* Engine Selection Pill */}
                <div className={css.hfPillAnchor} ref={engineMenuRef}>
                  <button
                    type="button"
                    className={css.hfInlinePill}
                    aria-haspopup="listbox"
                    aria-expanded={engineMenuOpen}
                    aria-label={t('harness.launcher.enginePill')}
                    data-engine-pill="true"
                    onClick={() => {
                      setWorkspaceMenuOpen(false)
                      setEngineMenuOpen(open => !open)
                    }}
                  >
                    <span className={`${css.statusDot} ${css.statusDotDone}`} aria-hidden="true" />
                    <span className={css.trunc}>{activeEngineLabel}</span>
                  </button>
                  {engineMenuOpen && (
                    <MenuSurface
                      compact
                      role="listbox"
                      aria-label={t('harness.launcher.enginePill')}
                      className={css.hfMenuPopover}
                      data-engine-menu="true"
                    >
                      <button
                        type="button"
                        role="option"
                        aria-selected={selectedEngine === 'auto'}
                        className={selectedEngine === 'auto' ? `${css.hfMenuItem} ${css.hfMenuItemActive}` : css.hfMenuItem}
                        data-engine-option="auto"
                        onClick={() => {
                          setSelectedEngine('auto')
                          setEngineMenuOpen(false)
                        }}
                      >
                        <span>{t('harness.launcher.engineAuto')}</span>
                      </button>
                      {state.harnesses.map((engine) => {
                        const selectable = isEngineSelectable(engine)
                        const selected = selectedEngine === engine.id
                        return (
                          <button
                            key={engine.id}
                            type="button"
                            role="option"
                            aria-selected={selected}
                            disabled={!selectable}
                            className={
                              !selectable
                                ? `${css.hfMenuItem} ${css.hfMenuItemDisabled}`
                                : selected
                                  ? `${css.hfMenuItem} ${css.hfMenuItemActive}`
                                  : css.hfMenuItem
                            }
                            data-engine-option={engine.id}
                            onClick={() => {
                              if (!selectable) return
                              setSelectedEngine(engine.id)
                              setEngineMenuOpen(false)
                            }}
                          >
                            <span className={css.hfMenuEngineRow}>
                              <span className={healthDotClass(engine.health)} aria-hidden="true" />
                              <span className={css.trunc}>{engine.displayName}</span>
                            </span>
                            {!selectable && (
                              <span className={css.pill}>{t(healthLabelKey(engine.health))}</span>
                            )}
                          </button>
                        )
                      })}
                      <div className={css.hfMenuDivider} />
                      <button
                        type="button"
                        className={css.hfMenuItem}
                        data-engine-menu-config="true"
                        onClick={() => {
                          setEngineMenuOpen(false)
                          setEngineDrawerOpen(true)
                        }}
                      >
                        <span>{t('harness.launcher.engineConfig')}</span>
                      </button>
                    </MenuSurface>
                  )}
                </div>
              </div>

              <button
                type="submit"
                className={`${css.btn} ${css.btnPrimary}`}
                disabled={!state.connected || state.dispatching || prompt.trim().length === 0 || writeActions === undefined}
                data-dispatch-submit="true"
              >
                {state.dispatching ? t('harness.dispatch.submitting') : t(intentSubmitKey(intent))}
              </button>
            </div>
          </form>
        </div>
      </section>}

      {/* Pending Interactive Approvals (only when active) */}
      {state.pendingApprovals.length > 0 && (
        <section
          className={css.hfSection}
          aria-label={t('harness.approvals.title', { count: String(state.pendingApprovals.length) })}
          data-fleet-approvals="true"
        >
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
                    {!readOnly && (
                      <div className={css.hfActionGroup}>
                        <button
                          type="button"
                          className={`${css.btn} ${css.btnPrimary}`}
                          disabled={writeActions?.resolveFleetApproval === undefined}
                          data-approval-allow={approval.approvalId}
                          onClick={() => { void writeActions?.resolveFleetApproval?.(approval.approvalId, 'allow') }}
                        >
                          {t('harness.approvals.allow')}
                        </button>
                        <button
                          type="button"
                          className={css.btnQuiet}
                          disabled={writeActions?.resolveFleetApproval === undefined}
                          data-approval-deny={approval.approvalId}
                          onClick={() => { void writeActions?.resolveFleetApproval?.(approval.approvalId, 'deny') }}
                        >
                          {t('harness.approvals.deny')}
                        </button>
                      </div>
                    )}
                  </div>
                  <div className={css.hfDiagnostic}>{approval.reason}</div>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Discreet Engine Settings Drawer (Probe + Custom CLI Registration) */}
      {!readOnly && engineDrawerOpen && (
        <section
          className={css.auiTray}
          data-engine-config-drawer="true"
          role="region"
          aria-label={t('harness.launcher.engineConfigTitle')}
        >
          <div className={`${css.auiCard} ${css.hfModalForm}`}>
            <div className={css.hfModalHeader}>
              <strong>{t('harness.launcher.engineConfigTitle')}</strong>
              <div className={css.hfActionGroup}>
                <button
                  type="button"
                  className={css.btn}
                  disabled={!state.connected || state.probing || writeActions === undefined}
                  data-harness-reprobe-all="true"
                  onClick={() => { void writeActions?.probeHarnesses() }}
                >
                  {state.probing ? t('harness.probing') : t('harness.reprobeAll')}
                </button>
                <button
                  type="button"
                  className={`${css.btn} ${css.btnPrimary}`}
                  data-harness-add-custom="true"
                  onClick={() => { setShowCustomForm(open => !open) }}
                >
                  {t('harness.addCustom')}
                </button>
                <button
                  type="button"
                  className={css.btnQuiet}
                  onClick={() => { setEngineDrawerOpen(false) }}
                >
                  {t('harness.launcher.engineConfigClose')}
                </button>
              </div>
            </div>

            {showCustomForm && (
              <form
                className={css.hfCustomInlineForm}
                data-custom-harness-modal="true"
                onSubmit={(e) => { void handleRegisterCustom(e) }}
              >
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
                    onClick={() => { setShowCustomForm(false) }}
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
            )}

            <div className={css.hfEngineSettingsList} data-harness-grid="true">
              {state.harnesses.map((harness: HarnessFleetDescriptor) => (
                <div
                  key={harness.id}
                  className={css.hfEngineSettingsRow}
                  data-harness-card={harness.id}
                  data-harness-health={harness.health}
                >
                  <div className={css.hfHarnessIdentity}>
                    <span className={healthDotClass(harness.health)} aria-hidden="true" />
                    <EngineBadge family={harness.family} name={harness.displayName} />
                    <span className={css.pill}>{t(healthLabelKey(harness.health))}</span>
                    {harness.version !== undefined && (
                      <span className={`${css.mono} ${css.muted}`}>{harness.version}</span>
                    )}
                  </div>
                  <div className={css.hfActionGroup}>
                    <button
                      type="button"
                      className={css.btnQuiet}
                      disabled={!state.connected || state.probing || writeActions === undefined}
                      data-harness-probe={harness.id}
                      onClick={() => { void writeActions?.probeHarnesses(harness.id) }}
                    >
                      {t('harness.reprobeOne')}
                    </button>
                    {harness.custom && (
                      <button
                        type="button"
                        className={css.btnQuiet}
                        disabled={!state.connected || writeActions === undefined}
                        data-harness-remove={harness.id}
                        onClick={() => { void writeActions?.removeCustomHarness(harness.id) }}
                      >
                        {t('harness.removeCustom')}
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </section>
      )}

      {/* Paradev Parallel Workspaces + Integrated Changes/Diff Split View */}
      <div className={splitRun !== undefined ? css.hfWorkspaceSplitLayout : css.hfSection}>
        <div className={css.hfSection}>
          {state.fanOuts.length > 0 && (
            <section className={css.hfSection} aria-label={t('harness.fanOut.title')}>
              <h3 className={css.hfSubTitle}>{t('harness.fanOut.title')}</h3>
              <div className={css.hfFanOutList}>
                {state.fanOuts.map((group) => {
                  const childRuns = group.runIds
                    .map(id => runById.get(id))
                    .filter((entry): entry is HarnessFleetRunRecord => entry !== undefined)
                  return (
                    <div key={group.fanOutId} className={css.auiTray} data-fanout-group={group.fanOutId}>
                      <div className={`${css.auiCard} ${css.hfFanOutCard}`}>
                        <div className={css.hfFanOutHead}>
                          <div className={css.hfRunIdentity}>
                            <strong>{group.label}</strong>
                            <span className={css.pill}>{t('harness.card.modeCompare')}</span>
                            <span className={css.pill}>{t(fanOutStatusLabelKey(group.status))}</span>
                          </div>
                        </div>
                        <div className={css.hfSideBySideGrid}>
                          {childRuns.map((run) => {
                            const isWinner = group.winnerRunId === run.runId
                            const canAccept = group.status !== 'accepted'
                              && group.status !== 'cancelled'
                              && writeActions !== undefined
                              && (run.status === 'completed' || run.status === 'running')
                            const engineName = harnessById.get(run.harnessId)?.displayName ?? run.harnessId
                            return (
                              <WorkspaceRunCard
                                key={run.runId}
                                run={run}
                                engineName={engineName}
                                workspaceLabel={runWorkspaceDisplay(run, state.workspaces, t('harness.launcher.defaultWorkspace'))}
                                diff={state.diffsByRunId[run.runId] ?? run.diff}
                                selectedForSplit={selectedSplitRunId === run.runId}
                                onSelectChanges={() => { openChangesSplit(run.runId) }}
                                actions={writeActions}
                                onOpenSession={onOpenSession}
                                t={t}
                                winnerBadge={isWinner}
                                canAcceptWinner={canAccept}
                                acceptingWinner={state.acceptingFanOutId === group.fanOutId}
                                onAcceptWinner={() => { void writeActions?.acceptFanOutWinner(group.fanOutId, run.runId) }}
                                readOnly={readOnly}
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

          <section className={css.hfSection} aria-label={t('harness.card.workspacesTitle')}>
            <h3 className={css.hfSubTitle}>{t('harness.card.workspacesTitle')}</h3>
            {standaloneRuns.length === 0 && state.fanOuts.length === 0
              ? (
                <div className={css.auiTray}>
                  <div className={css.auiCard}>
                    <div className={css.emptyNotice}>{t('harness.card.workspacesEmpty')}</div>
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
                  {visibleStandaloneRuns.map((run) => {
                    const engineName = harnessById.get(run.harnessId)?.displayName ?? run.harnessId
                    return (
                      <WorkspaceRunCard
                        key={run.runId}
                        run={run}
                        engineName={engineName}
                        workspaceLabel={runWorkspaceDisplay(run, state.workspaces, t('harness.launcher.defaultWorkspace'))}
                        diff={state.diffsByRunId[run.runId] ?? run.diff}
                        selectedForSplit={selectedSplitRunId === run.runId}
                        onSelectChanges={() => { openChangesSplit(run.runId) }}
                        actions={writeActions}
                        onOpenSession={onOpenSession}
                        t={t}
                        busyWorktree={state.busyWorktreeRunId === run.runId}
                        readOnly={readOnly}
                      />
                    )
                  })}
                  {runsVirtual.bottomSpacerHeight > 0 && <div style={{ height: runsVirtual.bottomSpacerHeight }} aria-hidden="true" />}
                </div>
              )}
          </section>
        </div>

        {splitRun !== undefined && (
          <ChangesSplitPane
            run={splitRun}
            engineName={harnessById.get(splitRun.harnessId)?.displayName ?? splitRun.harnessId}
            workspaceLabel={runWorkspaceDisplay(splitRun, state.workspaces, t('harness.launcher.defaultWorkspace'))}
            diff={state.diffsByRunId[splitRun.runId] ?? splitRun.diff}
            loadingDiff={state.loadingDiffRunIds.includes(splitRun.runId)}
            actions={writeActions}
            onOpenSession={onOpenSession}
            onClose={() => { setSelectedSplitRunId(null) }}
            readOnly={readOnly}
            t={t}
          />
        )}
      </div>
    </div>
  )
}

/**
 * Paradev + Paseo inspired Multi-Agent Engine & Parallel Workspace Orchestrator UI
 * rendered inside Swarm Workbench. Memoized and virtualized for smooth scrubbing.
 * @param props - Reactive fleet state, optional timeline state, session opener, RPC actions, and translator.
 * @returns Complete Multi-Agent Engine Orchestrator view.
 */
export const HarnessFleetView = memo(HarnessFleetViewInner)
