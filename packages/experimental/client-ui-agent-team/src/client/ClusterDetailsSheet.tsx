/**
 * Single `Details` dialog of recorded history, grouped into
 * four tabs: what ran, what was handed over, who may change what, and tools and copies.
 */

import { useEffect, useMemo, useState, type ReactNode } from 'react'
import type { SwarmInsightKind } from '@moonweaveai/orsus-experimental-agent-team/client'
import { ErrorBar,
  Button, EmptyState, ErrorState, Dialog, ProgressTrack, SearchField, Skeleton, Tag, kit,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { TranslateNS } from '@moonweaveai/orsus-client-ui-slots'
import type { NS, TeamKey } from './locales.ts'
import type { HarnessFleetDiffSummary, HarnessFleetReadActions, HarnessFleetState } from './harness-fleet-store.ts'
import type { SwarmTimelineActions, SwarmTimelinePreset, SwarmTimelineState } from './swarm-timeline-store.ts'
import type { SwarmViewModel } from './swarm-data.ts'
import type { ClusterAgentItem, ClusterDetailsSection, ClusterPageActions } from './cluster-types.ts'
import { formatMins, grantText, momentText } from './cluster-format.ts'
import { traceRows } from './cluster-work.ts'
import { formatCount } from './count-label.ts'
import css from './ClusterPage.module.css'

/** Props for {@link ClusterDetailsSheet}. */
export interface ClusterDetailsSheetProps {
  readonly section: ClusterDetailsSection | null
  readonly model: SwarmViewModel
  /** What every agent does now, by agent id. */
  readonly agentStates: ReadonlyMap<string, ClusterAgentItem['state']>
  readonly fleet: HarnessFleetState
  /** Records are still being read, so an empty list says nothing yet. */
  readonly loading?: boolean
  readonly fleetActions?: HarnessFleetReadActions
  readonly timeline?: SwarmTimelineState
  readonly timelineActions?: SwarmTimelineActions
  readonly actions: ClusterPageActions
  readonly t: TranslateNS<typeof NS>
}

/** Steps listed at first, the newest ones. */
const NEWEST_STEPS = 80

const PRESETS: readonly { readonly id: Exclude<SwarmTimelinePreset, 'custom'>; readonly key: TeamKey }[] = [
  { id: 'live', key: 'timeline.live' },
  { id: '15m', key: 'timeline.preset15m' },
  { id: '1h', key: 'timeline.preset1h' },
  { id: '24h', key: 'timeline.preset24h' },
  { id: '7d', key: 'timeline.preset7d' },
  { id: 'all', key: 'timeline.presetAll' },
]

/**
 * Render the modal `Details` inspector when `section !== null`.
 * @param props - Active section, swarm model, fleet/timeline slices, actions, and translator.
 * @returns Modal `Dialog`, or `null` when closed.
 */
export function ClusterDetailsSheet({
  section, model,
  agentStates, fleet, loading = false, fleetActions, timeline, timelineActions, actions, t,
}: ClusterDetailsSheetProps) {
  const [traceQuery, setTraceQuery] = useState('')
  const [foldedSpanIds, setFoldedSpanIds] = useState<ReadonlySet<string>>(() => new Set())
  const [zoomSpanId, setZoomSpanId] = useState<string | null>(null)
  const [memQuery, setMemQuery] = useState('')
  const [memKind, setMemKind] = useState<SwarmInsightKind | 'all'>('all')
  const [selectedToolAgentId, setSelectedToolAgentId] = useState<string | null>(null)
  const [showsAllSteps, setShowsAllSteps] = useState(false)
  // Changes of a run are read on request, so they are kept here and not in the live run list.
  const [readDiffs, setReadDiffs] = useState<Readonly<Record<string, HarnessFleetDiffSummary | 'failed' | 'reading'>>>({})
  const readDiff = async (runId: string): Promise<void> => {
    if (fleetActions === undefined) return
    setReadDiffs(all => ({ ...all, [runId]: 'reading' }))
    const diff = await fleetActions.loadRunDiff(runId)
    setReadDiffs(all => ({ ...all, [runId]: diff ?? 'failed' }))
  }

  const rows = useMemo(() => traceRows(model, agentStates), [model, agentStates])
  const totalSpanDuration = Math.max(1, rows.reduce((sum, row) => sum + (row.durationMs ?? 0), 0))

  const [dismissed, setDismissed] = useState(false)
  useEffect(() => { setDismissed(false) }, [timeline?.error, section])
  if (section === null) return null

  const counted = (count: number): { readonly count?: number } => count > 0 ? { count } : {}
  const tabs = [
    { id: 'trace', label: t('cluster.detailsTrace'), ...counted(rows.length) },
    { id: 'context', label: t('cluster.detailsContext'), ...counted(model.handoffs.length + model.insights.length) },
    { id: 'governance', label: t('cluster.detailsGovernance'), ...counted(model.scopeMatrix.length + model.orgTeams.length) },
    { id: 'engines', label: t('cluster.detailsEngines'), ...counted(fleet.runs.length || fleet.harnesses.length) },
  ]
  /** A list that has nothing: still loading, or one short line. */
  const nothing = (key: TeamKey) => loading
    ? <div className={css.detailsList} aria-busy="true"><Skeleton width="100%" height={32} /><Skeleton width="70%" height={32} /></div>
    : <p className={css.quietEmpty}>{t(key)}</p>

  const historyFailure = dismissed || timeline?.error == null ? null : (
    <ErrorBar onDismiss={() => { setDismissed(true) }}>
      <span title={timeline.error}>{t('cluster.historyFailed')}</span>
      {timelineActions !== undefined && (
        <Button variant="secondary" size="xs" onClick={() => { void timelineActions.refresh() }}>{t('cluster.retry')}</Button>
      )}
    </ErrorBar>
  )

  /** A section with no records at all; loading keeps the placeholders. */
  const emptySection = (illustration: 'history' | 'memory' | 'people' | 'computer', title: TeamKey, body: TeamKey, action?: ReactNode) =>
    loading ? nothing(title) : <EmptyState compact illustration={illustration} title={t(title)} body={t(body)} action={action} />

  const toggleFold = (id: string): void => {
    setFoldedSpanIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const renderTrace = () => {
    const q = traceQuery.trim().toLowerCase()
    const matching = rows.filter(({ span, agentName }) => {
      if (zoomSpanId !== null && span.id !== zoomSpanId && span.parentSpanId !== zoomSpanId) return false
      if (span.parentSpanId !== undefined && foldedSpanIds.has(span.parentSpanId)) return false
      return q === '' || span.label.toLowerCase().includes(q) || agentName.toLowerCase().includes(q)
    })
    const durations = matching.flatMap(row => row.durationMs ?? [])
    const slowestMs = Math.max(0, ...durations)
    // Naming a slowest step only helps when it stands out from the others.
    const hasSlowest = slowestMs >= 1_000 && durations.length > 1 && durations.filter(ms => ms === slowestMs).length === 1

    return (
      <div className={css.detailsStack} data-details-section="trace">
        {rows.length > 0 && historyFailure}
        <div className={css.detailsToolbar}>
          <SearchField
            value={traceQuery} onChange={setTraceQuery}
            placeholder={t('flame.searchPlaceholder')} ariaLabel={t('flame.searchPlaceholder')} clearLabel={t('common.clearSearch')}
          />
          {zoomSpanId !== null && (
            <Button variant="secondary" size="xs" onClick={() => { setZoomSpanId(null) }}>{t('flame.all')}</Button>
          )}
          {timelineActions !== undefined && timeline !== undefined && (
            <div className={css.presetStrip}>
              {PRESETS.map(p => (
                <Button key={p.id} variant={timeline.preset === p.id ? 'secondary' : 'ghost'} size="xs" onClick={() => { timelineActions.setPreset(p.id) }}>
                  {t(p.key)}
                </Button>
              ))}
              {timeline.nextCursor !== null && (
                <Button variant="ghost" size="xs" onClick={() => { void timelineActions.loadMore() }}>{t('timeline.loadMore')}</Button>
              )}
            </div>
          )}
        </div>
        {rows.length === 0 && timeline?.error != null ? (
          <ErrorState
            compact title={t('cluster.historyFailed')} desc={timeline.error} retryLabel={t('cluster.retry')}
            {...(timelineActions === undefined ? {} : { onRetry: () => { void timelineActions.refresh() } })}
          />
        ) : rows.length === 0 ? (
          emptySection('history', 'common.noSpans', 'cluster.noSpansBody')
        ) : matching.length === 0 ? (
          nothing('common.noSpans')
        ) : (
          <div className={css.detailsList}>
            {!showsAllSteps && matching.length > NEWEST_STEPS && (
              <Button variant="ghost" size="xs" onClick={() => { setShowsAllSteps(true) }}>
                {t('cluster.showEarlierSteps', { count: matching.length - NEWEST_STEPS })}
              </Button>
            )}
            {(showsAllSteps ? matching : matching.slice(-NEWEST_STEPS)).map(({ span, agentName, now, durationMs }) => {
              const hasChildren = model.spans.some(c => c.parentSpanId === span.id)
              const share = Math.min(1, (durationMs ?? 0) / totalSpanDuration)
              return (
                <div key={span.id} className={css.traceRow} style={{ paddingInlineStart: `${12 + Math.min(4, span.depth) * 16}px` }}>
                  <div className={css.traceHead}>
                    {hasChildren && (
                      <Button variant="ghost" size="xs" onClick={() => { toggleFold(span.id) }}>
                        {foldedSpanIds.has(span.id) ? '+' : '−'}
                      </Button>
                    )}
                    <button type="button" className={css.traceTitleBtn} onClick={() => { setZoomSpanId(p => (p === span.id ? null : span.id)) }}>
                      <strong>{span.label}</strong><span className={css.detailMeta}>{agentName}</span>
                    </button>
                    {hasSlowest && durationMs === slowestMs && <Tag tone="warning">{t('span.slowest')}</Tag>}
                    <span className={css.stepMeta}>
                      {[
                        now === 'running' ? t('span.running') : now === 'waiting' ? t('state.waiting') : formatMins(durationMs, t),
                        momentText(span.startMs),
                        span.tokenIn + span.tokenOut > 0
                          ? t('common.tokensInOut', { inTok: String(span.tokenIn), outTok: String(span.tokenOut) })
                          : undefined,
                      ].filter(Boolean).join(' · ')}
                    </span>
                  </div>
                  {share > 0 && <ProgressTrack value={share} {...span.status === 'error' ? { tone: 'danger' as const } : {}} label={span.label} valueText={formatMins(durationMs, t) ?? ''} />}
                </div>
              )
            })}
          </div>
        )}
      </div>
    )
  }

  const renderContext = () => {
    const q = memQuery.trim().toLowerCase()
    const insights = model.insights.filter(ins =>
      (memKind === 'all' || ins.kind === memKind) && (q === '' || `${ins.key} ${ins.summary} ${ins.authorAgent}`.toLowerCase().includes(q)))
    const toolAgent = model.agents.find(a => a.id === selectedToolAgentId) ?? model.agents[0]

    if (model.handoffs.length === 0 && model.insights.length === 0 && toolAgent === undefined) {
      return (
        <div className={css.detailsStack} data-details-section="context">
          {historyFailure}
          {emptySection('memory', 'cluster.contextEmptyTitle', 'cluster.contextEmptyBody')}
        </div>
      )
    }

    return (
      <div className={css.detailsStack} data-details-section="context">
        {historyFailure}
        <div>
          <div className={css.sectionLabel}>{t('view.handoff')}</div>
          {model.handoffs.length === 0 ? nothing('handoff.empty') : (
            <div className={css.detailsList}>
              {model.handoffs.map(ho => (
                <div key={ho.id} className={css.detailsCard}>
                  <div className={css.traceHead}>
                    <strong>{`${ho.fromAgent} → ${ho.toAgent}`}</strong>
                    {ho.packet.compressionRatio > 0 && (
                      <Tag tone="success">{t('handoff.compression', { pct: String(Math.round(ho.packet.compressionRatio * 100)) })}</Tag>
                    )}
                  </div>
                  <p className={css.doingNowText}>{ho.packet.objective}</p>
                  <div className={css.mapNodeTags}>
                    {ho.packet.artifactPaths.map(p => <Tag key={p}>{p}</Tag>)}
                    {ho.packet.keyFacts.map(f => <Tag key={f} tone="info">{f}</Tag>)}
                    {ho.packet.constraints.map(c => <Tag key={c}>{c}</Tag>)}
                  </div>
                  {ho.packet.droppedNoiseSummary !== undefined && (
                    <span className={css.detailMeta}>{`${t('handoff.filteredTitle')}: ${ho.packet.droppedNoiseSummary}`}</span>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>

        <div>
          <div className={css.sectionLabel}>{t('memory.memoriesCol')}</div>
          <div className={css.detailsToolbar}>
            <SearchField
              value={memQuery} onChange={setMemQuery}
              placeholder={t('memory.searchPlaceholder')} ariaLabel={t('memory.searchPlaceholder')} clearLabel={t('common.clearSearch')}
            />
            {(['all', 'fact', 'decision', 'artifact', 'risk'] as const).map(k => (
              <Button key={k} variant={memKind === k ? 'secondary' : 'ghost'} size="xs" onClick={() => { setMemKind(k) }}>
                {k === 'all' ? t('memory.allKinds') : t(`memory.kind.${k}`)}
              </Button>
            ))}
          </div>
          {insights.length === 0 ? nothing('cluster.noMemory') : (
            <div className={css.detailsList}>
              {insights.map(ins => (
                <div key={ins.id} className={css.detailsCard}>
                  <div className={css.traceHead}>
                    <strong>{ins.key}</strong><Tag>{t(`memory.kind.${ins.kind}`)}</Tag><span className={css.stepMeta}>{ins.authorAgent}</span>
                  </div>
                  <p className={css.doingNowText}>{ins.summary}</p>
                </div>
              ))}
            </div>
          )}
        </div>

        {toolAgent !== undefined && (
          <div>
            <div className={css.detailsToolbar}>
              <span className={css.sectionLabel}>{t('memory.toolsCol')}</span>
              {model.agents.map(ag => (
                <Button key={ag.id} variant={toolAgent.id === ag.id ? 'secondary' : 'ghost'} size="xs" onClick={() => { setSelectedToolAgentId(ag.id) }}>
                  {ag.displayName}
                </Button>
              ))}
            </div>
            <div className={css.mapNodeTags}>
              {toolAgent.tools.map(tool => (
                <Tag key={tool.id}>
                  {`${grantText(t, tool.label)} · ${t(tool.access === 'write' ? 'memory.accessWrite' : tool.access === 'ask' ? 'memory.accessAsk' : 'memory.accessRead')}`}
                </Tag>
              ))}
            </div>
          </div>
        )}
      </div>
    )
  }

  const renderGovernance = () => model.scopeMatrix.length === 0 && model.orgTeams.length === 0 && model.owners.length === 0 ? (
    <div className={css.detailsStack} data-details-section="governance">
      {emptySection('people', 'cluster.governanceEmptyTitle', 'cluster.governanceEmptyBody', (
        <Button variant="primary" size="sm" onClick={actions.openOrgPage}>{t('page.manageOrg')}</Button>
      ))}
    </div>
  ) : (
    <div className={css.detailsStack} data-details-section="governance">
      <div>
        <div className={css.sectionLabel}>{t('overlap.centerTitle')}</div>
        {model.scopeMatrix.length === 0 ? nothing('overlap.empty') : (
          <div className={css.detailsList}>
            {model.scopeMatrix.map(entry => (
              <div key={entry.scope} className={css.traceRow}>
                <div className={css.traceHead}>
                  <code className={css.queueKey}>{entry.scope}</code>
                  <Tag tone={entry.conflict ? 'danger' : entry.owners.length > 1 ? 'warning' : 'neutral'}>
                    {entry.conflict ? t('overlap.conflict') : entry.owners.length > 1 ? t('overlap.shared') : t('overlap.exclusive')}
                  </Tag>
                  <span className={css.stepMeta}>{entry.owners.join(', ')}</span>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
      <div>
        <div className={css.traceHead}>
          <span className={css.sectionLabel}>{t('org.teams')}</span>
          <Button variant="ghost" size="xs" onClick={actions.openOrgPage}>{t('page.manageOrg')}</Button>
        </div>
        {model.owners.length > 0 && (
          <div className={css.mapNodeTags}>
            {model.owners.map(owner => (
              <span key={owner.id} className={css.ownerChip}>
                <kit.PersonAvatar id={owner.id} kind="human" name={owner.name} size={18} />
                <span>{owner.name}</span>
                {owner.title !== undefined && <span className={css.detailMeta}>{owner.title}</span>}
              </span>
            ))}
          </div>
        )}
        <div className={css.detailsList}>
          {model.orgTeams.map(team => (
            <div key={team.id} className={css.detailsCard}>
              <div className={css.traceHead}>
                <strong>{team.name}</strong>
                <span className={css.stepMeta}>
                  {formatCount(t, 'count.roles', team.roleCount)}
                  {team.vacantCount > 0 ? ` · ${formatCount(t, 'count.vacantRoles', team.vacantCount)}` : ''}
                </span>
              </div>
              {team.ownerName !== undefined && <span className={css.detailMeta}>{`${t('cluster.owner')}: ${team.ownerName}`}</span>}
            </div>
          ))}
        </div>
      </div>
    </div>
  )

  const checkTools = fleetActions === undefined ? undefined : () => { void fleetActions.refresh(); void actions.retry() }
  const renderEngines = () => fleet.harnesses.length === 0 && fleet.runs.length === 0 ? (
    <div className={css.detailsStack} data-details-section="engines">
      {fleet.error !== null && !loading ? (
        <ErrorState
          compact title={t('cluster.toolsFailedTitle')} desc={fleet.error} retryLabel={t('cluster.retry')}
          {...(checkTools === undefined ? {} : { onRetry: checkTools })}
        />
      ) : emptySection('computer', 'cluster.noTools', 'cluster.noToolsBody', checkTools === undefined ? undefined : (
        <Button variant="primary" size="sm" onClick={checkTools}>{t('cluster.checkAgain')}</Button>
      ))}
    </div>
  ) : (
    <div className={css.detailsStack} data-details-section="engines">
      <div className={css.traceHead}>
        <span className={css.sectionLabel}>{t('harness.detectedTitle')}</span>
        {checkTools !== undefined && <Button variant="ghost" size="xs" onClick={checkTools}>{t('cluster.retry')}</Button>}
      </div>
      <div className={css.detailsList}>
        {fleet.harnesses.map(h => (
          <div key={h.id} className={css.traceRow}>
            <div className={css.traceHead}>
              <strong>{h.displayName}</strong>
              <Tag tone={h.health === 'ready' ? 'success' : h.health === 'unauthenticated' ? 'warning' : 'neutral'}>
                {t(`harness.health.${h.health}`)}
              </Tag>
              <span className={css.stepMeta}>{t('harness.slots', { active: String(h.activeSlots), max: String(h.maxSlots) })}</span>
            </div>
          </div>
        ))}
      </div>
      {fleet.runs.length > 0 && (
        <div className={css.detailsList}>
          {fleet.runs.map((run) => {
            const read = readDiffs[run.runId]
            const diff = fleet.diffsByRunId[run.runId] ?? run.diff ?? (typeof read === 'object' ? read : undefined)
            return (
              <div key={run.runId} className={css.detailsCard}>
                <div className={css.traceHead}>
                  <strong>{run.label || run.prompt}</strong><Tag>{t(`harness.runs.status.${run.status}`)}</Tag>
                  {diff !== undefined && (
                    <span className={css.stepMeta}>
                      <span className={css.diffPlus}>+{diff.insertions}</span>{' '}<span className={css.diffMinus}>−{diff.deletions}</span>
                    </span>
                  )}
                  {diff === undefined && fleetActions !== undefined && (
                    <Button variant="ghost" size="xs" disabled={read === 'reading'} onClick={() => { void readDiff(run.runId) }}>
                      {t('harness.runs.inspectDiff')}
                    </Button>
                  )}
                  {read === 'failed' && diff === undefined && <span className={css.stepMeta} role="alert">{t('harness.runs.diffUnavailable')}</span>}
                  {run.sessionId !== undefined && (
                    <Button variant="secondary" size="xs" onClick={() => { void actions.openAgentSession(run.sessionId as never) }}>
                      {t('page.openSession')}
                    </Button>
                  )}
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )

  return (
    <Dialog
      title={t('cluster.detailsMenu')} closeLabel={t('header.close')} width={720}
      onClose={() => { actions.setDetailsSection(null) }}
      tabs={{
        items: tabs,
        value: section,
        onChange: (next) => { actions.setDetailsSection(next as ClusterDetailsSection) },
        label: t('cluster.detailsMenu'),
      }}
    >
      <div className={css.detailsBody}>
        {section === 'trace' && renderTrace()}
        {section === 'context' && renderContext()}
        {section === 'governance' && renderGovernance()}
        {section === 'engines' && renderEngines()}
      </div>
    </Dialog>
  )
}
