/**
 * `Live` tab of the Agent cluster page: mission-grouped time lanes with coloured step segments,
 * warm `'Your turn'` waiting segments, cross-lane dependency arrows, vertical `Now` line,
 * quiet `Free` agent group, `Finished today` preview cards, and the right-hand agent detail panel.
 */

import {
  Button, EmptyState,
  conceptIcons,
  IconSparkleRegular,
  Tag,
  kit,
} from '@moonweaveai/orsus-client-ui-primitives'
import { useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react'
import type { TranslateNS } from '@moonweaveai/orsus-client-ui-slots'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import type { NS } from './locales.ts'
import { workName } from './work-set.ts'
import type { SwarmWorkItem } from './work-types.ts'
import { LIVE_NOW_RATIO, type ClusterDerivedView } from './cluster-model.ts'
import type {
  ClusterAgentItem,
  ClusterFinishedItem,
  ClusterMissionGroup,
  ClusterPageActions,
  ClusterStatusFilter,
} from './cluster-types.ts'
import { ClusterDetailPanel, type ClusterDrafts } from './ClusterDetailPanel.tsx'
import { clockTime } from './cluster-format.ts'
import { MIN_LABEL_WIDTH, OTHER_WORK, placeSegments, type LanePlacement } from './cluster-work.ts'
import { WindowRows, type RowPlace } from './WindowRows.tsx'
import css from './ClusterPage.module.css'

/** Props for {@link ClusterLiveView}. */
export interface ClusterLiveViewProps {
  readonly derived: ClusterDerivedView
  /** Status the agents are narrowed to; `all` shows every agent. */
  readonly statusFilter: ClusterStatusFilter
  readonly showAllFinished: boolean
  readonly readOnly: boolean
  readonly actions: ClusterPageActions
  readonly t: TranslateNS<typeof NS>
  /** Unsent texts that outlive a change of the shown agent. */
  readonly drafts?: ClusterDrafts | undefined
}

function pctInWindow(ms: number, startMs: number, endMs: number): number {
  const span = Math.max(1, endMs - startMs)
  return Math.max(0, Math.min(100, ((ms - startMs) / span) * 100))
}

const MISSION_ICONS = {
  folder: conceptIcons.project, chat: conceptIcons.message, target: conceptIcons.goal, rocket: conceptIcons.cluster,
} as const

/** One open item nobody is assigned to; it opens its Session, or the page that holds the record. */
function UnassignedRow({ item, actions, t }: {
  readonly item: SwarmWorkItem
  readonly actions: ClusterPageActions
  readonly t: TranslateNS<typeof NS>
}) {
  const open = item.sessionId !== undefined
    ? () => { void actions.openAgentSession(item.sessionId as SessionId) }
    : item.kind === 'goal'
      ? () => { actions.navigateSource('goal', item.id.slice('goal:'.length)) }
      : item.kind === 'task' || item.kind === 'project' ? () => { actions.navigateSource('task', item.taskId ?? '') } : undefined
  const content = (
    <>
      <span className={css.unassignedName}>{workName(item, t)}</span>
      <span className={css.unassignedMeta}>
        {`${t(`work.kind.${item.kind}`)} · ${t(`work.state.${item.state}`)}`}
      </span>
    </>
  )
  return open === undefined
    ? <div className={css.unassignedRow}>{content}</div>
    : <button type="button" className={css.unassignedRow} onClick={open}>{content}</button>
}

function MissionGlyph({ kind }: { readonly kind: ClusterMissionGroup['iconKind'] }) {
  const Icon = MISSION_ICONS[kind]
  return <Icon size={14} />
}

function FinishedPreviewGraphic({ item, t }: { readonly item: ClusterFinishedItem; readonly t: TranslateNS<typeof NS> }) {
  if (item.files !== undefined) {
    return (
      <span className={`${css.finPreview} ${css.finPreviewMono}`}>
        {item.files.map(file => (
          <span key={file.name} className={css.finFile}>
            <span className={css.finFileName}>{file.name}</span>
            {file.added !== undefined && file.added > 0 && <span className={css.diffPlus}>+{file.added}</span>}
            {file.deleted !== undefined && file.deleted > 0 && <span className={css.diffMinus}>−{file.deleted}</span>}
          </span>
        ))}
      </span>
    )
  }
  if (item.tests !== undefined) {
    const { passed, failed } = item.tests
    return (
      <span className={css.finPreview}>
        <span className={css.finTests}>
          <b>{passed}</b>
          <span>{t(failed > 0 ? 'cluster.ofTestsPassed' : 'cluster.allTestsPassed', { total: String(passed + failed) })}</span>
        </span>
        <span className={css.finTestBar} aria-hidden="true">
          <i style={{ flexGrow: passed }} />
          {failed > 0 && <i className={css.finTestFailed} style={{ flexGrow: failed }} />}
        </span>
      </span>
    )
  }
  return (
    <span className={css.finPreview}>
      <span className={css.finExcerpt}>{item.excerpt ?? item.title}</span>
    </span>
  )
}

const SEGMENT_CLASS = {
  waiting: css.segmentWaiting, planned: css.segmentPlanned, running: css.segmentRunning, error: css.segmentError, done: undefined,
} as const

const clock = (ms: number): string => clockTime(new Date(ms)).slice(0, 5)

/** A card narrower than this shows no words at all instead of a few letters of them. */
const NARROW_CARD_PX = 96

/** Measure an element whenever its content or its size changes. */
function useMeasured<E extends HTMLElement>(measure: (element: E) => void, content: string): RefObject<E> {
  const ref = useRef<E>(null)
  useLayoutEffect(() => {
    const element = ref.current
    if (element === null) return undefined
    measure(element)
    if (typeof ResizeObserver === 'undefined') return undefined
    const observer = new ResizeObserver(() => { measure(element) })
    observer.observe(element)
    return () => { observer.disconnect() }
  }, [measure, content])
  return ref
}

/** Leave out the time labels of the ruler that the `now` badge would touch. */
function clearOfNow(track: HTMLElement): void {
  const badge = track.querySelector('[data-now-badge]')?.getBoundingClientRect()
  if (badge === undefined) return
  for (const tick of track.querySelectorAll<HTMLElement>('[data-tick]')) {
    const box = tick.getBoundingClientRect()
    tick.style.visibility = box.right > badge.left - 4 && box.left < badge.right + 4 ? 'hidden' : ''
  }
}

/** Hide the words of a narrow card when they do not fit; they stay for the tooltip and for screen readers. */
function markClipped(box: HTMLElement): void {
  const card = box.querySelector('button') ?? box
  card.toggleAttribute('data-clipped', card.clientWidth < NARROW_CARD_PX && card.scrollWidth > card.clientWidth)
}

/** One card of a lane; neighbouring short runs open as a list with their recorded times. */
function LaneSegment({
  agent,
  placement: { segment, left, width, members },
  actions,
  t,
}: {
  readonly agent: ClusterAgentItem
  readonly placement: LanePlacement
  readonly actions: ClusterPageActions
  readonly t: TranslateNS<typeof NS>
}) {
  const className = [css.segment, SEGMENT_CLASS[segment.state]].filter(Boolean).join(' ')
  const style = { left: `${left.toFixed(2)}%`, width: `calc(${width.toFixed(2)}% - 2px)` }
  const card = useMeasured<HTMLSpanElement>(markClipped, `${members?.length ?? ''} ${segment.label}`)
  if (members === undefined) {
    return (
      <span ref={card} className={className} style={style} title={segment.label} data-segment-state={segment.state}>
        {width >= MIN_LABEL_WIDTH - 0.01 && segment.label}
      </span>
    )
  }
  const label = t('lanes.shortRuns', { count: String(members.length) })
  return (
    <span ref={card} className={css.segmentGroup} style={style} onClick={(event) => { event.stopPropagation() }}>
      <kit.Menu
        label={label}
        align="start"
        width={280}
        items={members.map(member => ({
          id: member.id,
          label: `${clock(member.startMs)}–${clock(member.endMs)} ${member.label}`,
          disabled: agent.sessionId === undefined,
          onSelect: () => { void actions.openAgentSession(agent.sessionId, agent.leadSessionId, agent.residentId) },
        }))}
        trigger={({ open: _open, ...menu }) => (
          <button
            type="button"
            className={`${className} ${css.segmentButton}`}
            data-segment-state={segment.state}
            title={label}
            {...menu}
          >
            {label}
          </button>
        )}
      />
    </span>
  )
}

/** Height of one agent's lane, in pixels. */
const LANE_HEIGHT = 76
/** Height of one row of unassigned work, in pixels. */
const UNASSIGNED_HEIGHT = 40

function AgentLaneRow({
  agent,
  derived,
  actions,
  t,
  place,
}: {
  readonly place: RowPlace
  readonly agent: ClusterAgentItem
  readonly derived: ClusterDerivedView
  readonly actions: ClusterPageActions
  readonly t: TranslateNS<typeof NS>
}) {
  const { selectedAgent, windowStartMs, windowEndMs, nowMs } = derived
  const selected = selectedAgent?.id === agent.id
  const onSelect = (): void => { actions.selectAgent(agent.id) }
  const onOpenSession = (): void => {
    void actions.openAgentSession(agent.sessionId, agent.leadSessionId, agent.residentId)
  }
  const ring = agent.state === 'waiting' ? 'waiting' : agent.state === 'working' ? 'working' : undefined
  return (
    <div
      className={selected ? `${css.laneRow} ${css.laneRowSelected}` : css.laneRow}
      {...place}
      data-lane-agent={agent.id}
      data-lane-state={agent.state}
    >
      <button
        type="button"
        className={css.laneWho}
        aria-pressed={selected}
        onClick={onSelect}
        onDoubleClick={onOpenSession}
      >
        <span className={css.avatarWrap} data-ring={ring}>
          <kit.AgentAvatar
            agentId={agent.avatarSeed}
            name={agent.name}
            size={36}
            live={agent.state === 'working'}
            presence={false}
          />
        </span>
        <span className={css.laneIdentity}>
          <span className={css.laneNameRow}>
            <b className={css.laneName}>{agent.name}</b>
            {agent.paused && <Tag>{t('cluster.pausedState')}</Tag>}
          </span>
          <span className={css.laneSub}>{agent.subtitle}</span>
        </span>
      </button>

      <div className={css.laneTrack} onClick={onSelect}>
        {placeSegments(agent.segments, windowStartMs, windowEndMs, nowMs).map(placement => (
          <LaneSegment key={placement.segment.id} agent={agent} placement={placement} actions={actions} t={t} />
        ))}
      </div>
    </div>
  )
}

function MissionDependencyOverlay({
  mission,
  windowStartMs,
  windowEndMs,
}: {
  readonly mission: ClusterMissionGroup
  readonly windowStartMs: number
  readonly windowEndMs: number
}) {
  if (mission.dependencies.length === 0) return null
  const rowIndex = new Map(mission.agents.map((a, idx) => [a.id, idx]))
  const laneHeight = LANE_HEIGHT
  const totalHeight = mission.agents.length * laneHeight

  return (
    <svg
      className={css.depSvg}
      viewBox={`0 0 600 ${totalHeight}`}
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      {mission.dependencies.map((dep) => {
        const fromIdx = rowIndex.get(dep.fromAgentId)
        const toIdx = rowIndex.get(dep.toAgentId)
        if (fromIdx === undefined || toIdx === undefined) return null
        const x1 = (pctInWindow(dep.fromMs, windowStartMs, windowEndMs) / 100) * 600
        const x2 = Math.min(592, Math.max(x1 + 14, (pctInWindow(dep.toMs, windowStartMs, windowEndMs) / 100) * 600))
        const y1 = fromIdx * laneHeight + 38
        const y2 = toIdx * laneHeight + 38
        const midX = (x1 + x2) / 2
        return (
          <g key={dep.id} className={css.depGroup}>
            <path d={`M ${x1.toFixed(1)} ${y1} H ${midX.toFixed(1)} V ${y2} H ${x2.toFixed(1)}`} />
            <circle cx={x2.toFixed(1)} cy={y2} r="2.6" className={css.depTip} />
          </g>
        )
      })}
    </svg>
  )
}

/**
 * Render the `Live` split workspace (lanes + finished strip on the left, chosen agent panel on the right).
 * @param props - Derived live model, show-all toggle, read-only flag, actions, and translator.
 * @returns Complete `Live` tab layout.
 */
export function ClusterLiveView({
  derived,
  statusFilter,
  showAllFinished,
  readOnly,
  actions,
  t,
  drafts,
}: ClusterLiveViewProps) {
  const { missions, freeAgents, finishedToday, selectedAgent, rulerTicks, windowStartMs, windowEndMs } = derived
  // With a status chosen, missing agents say nothing about the team: they are only in another state.
  const narrowed = statusFilter !== 'all' && derived.allAgents.length > 0
  // Unassigned work belongs to no agent's state, so a chosen status hides it.
  const unassigned = statusFilter === 'all' ? derived.unassigned : []
  const nobody = missions.length === 0 && freeAgents.length === 0 && unassigned.length === 0
  const visibleFinished = showAllFinished ? finishedToday : finishedToday.slice(0, 4)
  const ruler = useMeasured<HTMLDivElement>(clearOfNow, `${windowStartMs} ${windowEndMs} ${rulerTicks.length}`)
  const laneRows = (agents: readonly ClusterAgentItem[], className?: string, after?: ReactNode) => (
    <WindowRows items={agents} estimate={LANE_HEIGHT} pinned={[selectedAgent?.id]} className={className} after={after}>
      {(agent, place) => <AgentLaneRow key={agent.id} agent={agent} derived={derived} actions={actions} t={t} place={place} />}
    </WindowRows>
  )

  return (
    <div className={css.liveSplit} data-cluster-tab="live">
      <div className={css.liveMain}>
        <div className={css.timelineViewport}>
          <div className={css.timelineCanvas}>
            <div className={css.rulerRow}>
              <span />
              <div className={css.rulerTrack} ref={ruler}>
                {rulerTicks.map(tick => (
                  <span key={tick.label} data-tick className={css.rulerTick} style={{ left: `${tick.pct.toFixed(1)}%` }}>
                    {tick.label}
                  </span>
                ))}
                <span className={css.nowPill} data-now-badge style={{ left: `${(LIVE_NOW_RATIO * 100).toFixed(2)}%` }}>
                  {t('lanes.now')}
                </span>
              </div>
            </div>

            {nobody && narrowed && (
              <EmptyState
                compact illustration="search-none" title={t('cluster.noneInStatusTitle')} body={t('cluster.noneInStatusBody')}
                action={<Button variant="secondary" size="sm" onClick={() => { actions.setStatusFilter(statusFilter) }}>{t('cluster.showAll')}</Button>}
              />
            )}
            {nobody && !narrowed && (
              <EmptyState
                compact illustration="agents" title={t('cluster.liveEmptyTitle')} body={t('cluster.liveEmptyBody')}
                action={readOnly ? undefined : (
                  <Button variant="primary" size="sm" onClick={() => { void actions.startNewMission() }}>
                    {t('cluster.newMission')}
                  </Button>
                )}
              />
            )}
            {missions.length === 0 && freeAgents.length > 0 && !narrowed && (
              <div className={css.inlineInvitation}>
                <IconSparkleRegular size={20} />
                <span>{t('cluster.noActiveMissions')}</span>
                {!readOnly && (
                  <Button variant="secondary" size="sm" onClick={() => { void actions.startNewMission() }}>
                    {t('cluster.newMission')}
                  </Button>
                )}
              </div>
            )}

            {missions.map(mission => (
              <section key={mission.id} className={css.missionSection} aria-label={mission.title}>
                <div className={css.missionGroupHead}>
                  <MissionGlyph kind={mission.iconKind} />
                  <span className={css.missionTitle}>{mission.title}</span>
                  <span className={css.missionProgress}>
                    {t('cluster.stepsProgress', { done: String(mission.doneSteps), total: String(mission.totalSteps) })}
                  </span>
                </div>
                {laneRows(mission.agents, css.missionLanesWrap,
                  <MissionDependencyOverlay mission={mission} windowStartMs={windowStartMs} windowEndMs={windowEndMs} />)}
              </section>
            ))}

            {freeAgents.length > 0 && (
              <section className={css.missionSection} aria-label={t('cluster.freeGroup')}>
                <div className={css.missionGroupHead}>
                  <span className={css.missionTitle}>{t('cluster.freeGroup')}</span>
                  <span className={css.missionProgress}>{freeAgents.length}</span>
                </div>
                {laneRows(freeAgents)}
              </section>
            )}

            {unassigned.length > 0 && (
              <section className={css.missionSection} aria-label={t('unowned')}>
                <div className={css.missionGroupHead}>
                  <span className={css.missionTitle}>{t('unowned')}</span>
                  <span className={css.missionProgress}>{unassigned.length}</span>
                </div>
                <WindowRows items={unassigned} estimate={UNASSIGNED_HEIGHT}>
                  {(item, place) => place.role === undefined
                    ? <UnassignedRow key={item.id} item={item} actions={actions} t={t} />
                    : (
                      <div key={item.id} className={css.unassignedItem} {...place}>
                        <UnassignedRow item={item} actions={actions} t={t} />
                      </div>
                    )}
                </WindowRows>
              </section>
            )}

            <span
              className={css.nowLine}
              style={{ left: `calc(var(--cluster-who-w, 236px) + (100% - var(--cluster-who-w, 236px)) * ${LIVE_NOW_RATIO.toFixed(4)})` }}
              aria-hidden="true"
            />
          </div>
        </div>

        <section className={css.finishedSection} aria-label={t('cluster.finishedToday')}>
          <div className={css.finishedHead}>
            <strong className={css.finishedTitle}>
              {t('cluster.finishedToday')}
              {finishedToday.length > 0 && <span className={css.finishedCount}>{finishedToday.length}</span>}
            </strong>
            {finishedToday.length > 4 && (
              <Button variant="ghost" size="sm" onClick={() => { actions.setShowAllFinished(!showAllFinished) }}>
                {t(showAllFinished ? 'task.collapse' : 'cluster.showAll')}
              </Button>
            )}
          </div>
          {visibleFinished.length === 0 ? (
            <p className={css.quietEmpty}>{t('cluster.finishedEmpty')}</p>
          ) : (
            <div className={css.finishedGrid}>
              {visibleFinished.map(item => (
                <button
                  key={item.id}
                  type="button"
                  className={css.finCard}
                  disabled={item.sessionId === undefined}
                  onClick={() => { void actions.openAgentSession(item.sessionId) }}
                >
                  <FinishedPreviewGraphic item={item} t={t} />
                  <span className={css.finCardMeta}>
                    <b className={css.finCardTitle}>{item.title}</b>
                    <span className={css.finCardSub}>
                      <kit.AgentAvatar agentId={item.avatarSeed} name={item.agentName} size={16} live={false} presence={false} />
                      <span>{item.subtitle}</span>
                    </span>
                  </span>
                </button>
              ))}
            </div>
          )}
        </section>
      </div>

      <ClusterDetailPanel
        key={selectedAgent?.id ?? ''} agent={selectedAgent} readOnly={readOnly} actions={actions} t={t} drafts={drafts}
        mission={missions.find(mission => mission.id === selectedAgent?.missionId && mission.id !== OTHER_WORK)}
        offerMission={!nobody || narrowed}
      />
    </div>
  )
}
