/** Topology & Crew Affect-UI views: Agent Crew, Agent Fleet, Agent Graph, Agent Org Chart, and Agent Tree. */

import { memo, useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { kit } from '@moonweaveai/orsus-client-ui-primitives'
import type { TranslateNS } from '@moonweaveai/orsus-client-ui-slots'
import type { NS, TeamKey } from '../locales.ts'
import type { SwarmAgentNode } from '../swarm-data.ts'
import { useVirtualWindow } from '../virtual-window.ts'
import { formatCubicBezier, formatHumanDuration, type SwarmViewProps } from './LiveFlowViews.tsx'
import css from '../SwarmWorkbench.module.css'

interface AgentGovernanceProps {
  readonly agent: SwarmAgentNode
  readonly isPreview: boolean
  readonly t: TranslateNS<typeof NS>
  readonly onConfigureAgent?: (agent: SwarmAgentNode) => void
  readonly onAdoptAgent?: (agent: SwarmAgentNode) => Promise<void> | void
}

function ActorAvatar({ agent, size }: { readonly agent: SwarmAgentNode; readonly size: number }) {
  if (agent.actorKind === 'human') {
    return <kit.PersonAvatar id={agent.residentId ?? agent.id} kind="human" name={agent.displayName} size={size} />
  }
  return <kit.AgentAvatar agentId={agent.avatarSeed} name={agent.displayName} size={size} live={agent.status === 'running'} presence={false} />
}

function ActorKindBadge({ agent, t }: { readonly agent: SwarmAgentNode; readonly t: TranslateNS<typeof NS> }) {
  if (agent.actorKind === 'human') {
    return (
      <span className={css.humanBadge} data-actor-kind="human">
        {t('actor.humanBadge')}
      </span>
    )
  }
  if (agent.residentId === undefined) {
    return (
      <span className={css.ephemeralBadge} data-agent-ephemeral="true">
        {t('agent.ephemeralBadge')}
      </span>
    )
  }
  return null
}

function HumanGateBanner({
  agent,
  isPreview,
  t,
  onConfirmHumanGate,
}: {
  readonly agent: SwarmAgentNode
  readonly isPreview: boolean
  readonly t: TranslateNS<typeof NS>
  readonly onConfirmHumanGate?: (waveId: string, stepId: string) => Promise<void> | void
}) {
  const [confirming, setConfirming] = useState(false)
  const [confirmed, setConfirmed] = useState(false)
  const gate = agent.waitingHumanGate
  if (isPreview || agent.actorKind !== 'human' || gate === undefined || confirmed) return null

  const confirm = (): void => {
    if (confirming) return
    if (onConfirmHumanGate === undefined) {
      setConfirmed(true)
      return
    }
    setConfirming(true)
    void Promise.resolve(onConfirmHumanGate(gate.waveId, gate.stepId))
      .then(() => { setConfirmed(true) })
      .catch(() => undefined)
      .finally(() => { setConfirming(false) })
  }

  return (
    <div className={css.humanGateBanner} data-human-gate="true">
      <div className={css.humanGateMeta}>
        <span className={css.gateStatusPill} data-human-gate-pill="true">
          <span className={`${css.statusDot} ${css.statusDotWaiting}`} />
          {t('gate.awaitingHuman')}
        </span>
        {gate.humanPrompt !== undefined && (
          <span className={css.trunc}>{gate.humanPrompt}</span>
        )}
      </div>
      {onConfirmHumanGate !== undefined && (
        <button
          type="button"
          className={css.gateConfirmBtn}
          data-human-gate-confirm="true"
          disabled={confirming}
          onClick={(event) => {
            event.stopPropagation()
            confirm()
          }}
        >
          {confirming ? t('gate.confirming') : t('gate.confirmNow')}
        </button>
      )}
    </div>
  )
}

function AgentGovernanceButton({
  agent,
  isPreview,
  t,
  onConfigureAgent,
  onAdoptAgent,
}: AgentGovernanceProps) {
  const [adopting, setAdopting] = useState(false)
  if (isPreview || agent.actorKind === 'human') return null
  if (agent.residentId !== undefined) {
    if (onConfigureAgent === undefined) return null
    return (
      <button
        type="button"
        className={css.govBtn}
        data-agent-action="configure"
        onClick={(event) => {
          event.stopPropagation()
          onConfigureAgent(agent)
        }}
      >
        {t('agent.permissionsConfig')}
      </button>
    )
  }
  if (onAdoptAgent === undefined) return null
  return (
    <button
      type="button"
      className={`${css.govBtn} ${css.govBtnAdopt}`}
      data-agent-action="adopt"
      disabled={adopting}
      onClick={(event) => {
        event.stopPropagation()
        if (adopting) return
        setAdopting(true)
        void Promise.resolve(onAdoptAgent(agent))
          .catch(() => undefined)
          .finally(() => { setAdopting(false) })
      }}
    >
      {adopting ? t('agent.adopting') : t('agent.adoptAndConfigure')}
    </button>
  )
}

function memberStatusKey(status: SwarmAgentNode['status']): TeamKey {
  switch (status) {
    case 'running': return 'memberStatus.running'
    case 'inactive': return 'memberStatus.inactive'
    case 'provisioning': return 'memberStatus.provisioning'
    case 'failed': return 'memberStatus.failed'
  }
}

function statusDotClass(agent: SwarmAgentNode): string {
  if (agent.waitingItems.length > 0 || agent.waitingHumanGate !== undefined) {
    return `${css.statusDot} ${css.statusDotWaiting}`
  }
  switch (agent.status) {
    case 'running':
    case 'provisioning': return `${css.statusDot} ${css.statusDotRunning}`
    case 'failed': return `${css.statusDot} ${css.statusDotError}`
    case 'inactive': return agent.machineState === 'done' ? `${css.statusDot} ${css.statusDotDone}` : (css.statusDot ?? '')
  }
}

/**
 * View 3: Agent Crew — top-down live card tree (Lead Org Agent centered on top, Org teammates
 * side-by-side below joined by 1.25px orthogonal SVG pipes with traveling pulse dots),
 * each card showing `AgentAvatar`, status dot, activity line, context meter, tool tiles, and Last Handoff footer.
 * @param props - unified model, translator, and optional agent opener.
 * @returns Affect-UI top-down crew tree.
 */
function AgentCrewViewInner({ model, t, onOpenAgent, onConfigureAgent, onAdoptAgent, onConfirmHumanGate }: SwarmViewProps) {
  const lead = model.agents.find(a => a.role === 'lead') ?? model.agents[0]
  const teammates = useMemo(
    () => (lead === undefined ? [] : model.agents.filter(a => a.id !== lead.id)),
    [lead, model.agents],
  )
  const crewVirtual = useVirtualWindow({
    count: teammates.length,
    itemHeight: 176,
    overscan: 6,
    maxViewportHeight: 640,
    threshold: 40,
  })
  const visibleTeammates = teammates.slice(crewVirtual.startIndex, crewVirtual.endIndex)
  const lastHandoffByName = useMemo(() => {
    const map = new Map<string, string>()
    for (const ho of model.handoffs) {
      map.set(ho.toAgent, ho.packet.objective)
      map.set(ho.fromAgent, ho.packet.objective)
    }
    return map
  }, [model.handoffs])

  const renderCrewCard = (agent: SwarmAgentNode) => {
    const fillPct = Math.round(agent.contextFillRatio * 100)
    const handoffText = lastHandoffByName.get(agent.name) ?? lastHandoffByName.get(agent.displayName)
    const activityText = agent.assignedTasks[0]?.subject
      ?? agent.waitingHumanGate?.humanPrompt
      ?? agent.waitingItems[0]?.title
      ?? agent.roleTitle
      ?? t(`state.${agent.machineState}`)

    return (
      <article key={agent.id} className={css.auiTray}>
        <div className={`${css.auiCard} ${css.crewCardBody}`}>
          <div className={css.crewHead}>
            <ActorAvatar agent={agent} size={32} />
            <div className={css.crewIdentity}>
              <div className={css.laneAgentNameRow}>
                <span className={`${css.crewName} ${css.trunc}`}>{agent.displayName}</span>
                <ActorKindBadge agent={agent} t={t} />
              </div>
              <span className={`${css.muted} ${css.trunc}`}>
                {[
                  agent.roleTitle ?? (agent.actorKind === 'human' ? t('actor.humanRole') : t(agent.role === 'lead' ? 'role.lead' : 'role.teammate')),
                  agent.model,
                ].filter(Boolean).join(' · ')}
              </span>
            </div>
            <span
              className={agent.waitingHumanGate !== undefined || agent.waitingItems.length > 0
                ? `${css.pill} ${css.pillAmber}`
                : agent.status === 'running'
                  ? `${css.pill} ${css.pillBlue}`
                  : agent.status === 'inactive' && agent.machineState === 'done'
                    ? `${css.pill} ${css.pillGreen}`
                    : css.pill}
            >
              <span className={statusDotClass(agent)} />
              {agent.waitingHumanGate !== undefined
                ? t('gate.awaitingHuman')
                : agent.status === 'inactive' && agent.machineState === 'done'
                  ? t('state.done')
                  : t(memberStatusKey(agent.status))}
            </span>
          </div>

          <div className={`${css.muted} ${css.trunc}`} style={{ color: 'var(--dsw-text-2)' }}>
            {activityText}
          </div>

          <HumanGateBanner
            agent={agent}
            isPreview={model.isPreview}
            t={t}
            {...onConfirmHumanGate === undefined ? {} : { onConfirmHumanGate }}
          />

          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, marginBottom: 4 }} className={css.muted}>
              <span>{t('fleet.contextMeter')}</span>
              <span className={css.mono}>{fillPct}%</span>
            </div>
            <div className={css.meterTrack}>
              <div className={css.meterFill} style={{ width: `${Math.max(fillPct, agent.inActiveSwarm ? 6 : 0)}%` }} />
            </div>
          </div>

          {agent.tools.length > 0 && (
            <div className={css.toolTileRow}>
              {agent.tools.slice(0, 4).map(tool => (
                <span key={tool.id} className={css.toolTile}>{tool.label}</span>
              ))}
            </div>
          )}
        </div>

        <div className={css.auiFoot}>
          <span className={css.trunc}>
            {handoffText !== undefined ? `${t('crew.lastHandoff')}: ${handoffText}` : t('crew.noHandoff')}
          </span>
          <span className={css.inlineActions}>
            <AgentGovernanceButton
              agent={agent}
              isPreview={model.isPreview}
              t={t}
              {...onConfigureAgent === undefined ? {} : { onConfigureAgent }}
              {...onAdoptAgent === undefined ? {} : { onAdoptAgent }}
            />
            {onOpenAgent !== undefined && !model.isPreview && agent.sessionId !== undefined && (
              <button
                type="button"
                className={css.miniBtn}
                onClick={() => { onOpenAgent(agent) }}
              >
                {t('open')}
              </button>
            )}
          </span>
        </div>
      </article>
    )
  }

  if (lead === undefined) {
    return (
      <div className={css.auiTray} data-swarm-view="crew">
        <div className={css.auiCard}>
          <div className={css.emptyNotice}>{t('page.noRuns')}</div>
        </div>
      </div>
    )
  }

  const pipeCount = Math.max(1, teammates.length)

  return (
    <div className={css.crewStage} data-swarm-view="crew">
      <div className={css.crewLeadWrap}>{renderCrewCard(lead)}</div>

      {teammates.length > 0 && (
        <>
          <svg viewBox="0 0 600 44" className={css.crewPipesSvg} preserveAspectRatio="none" aria-hidden="true">
            <line x1="300" y1="0" x2="300" y2="20" stroke="var(--aui-border-strong)" strokeWidth="1.25" />
            {teammates.length > 1 && (
              <line
                x1={600 / (pipeCount * 2)}
                y1="20"
                x2={600 - 600 / (pipeCount * 2)}
                y2="20"
                stroke="var(--aui-border-strong)"
                strokeWidth="1.25"
              />
            )}
            {teammates.slice(0, 12).map((member, idx) => {
              const effectiveCount = Math.min(pipeCount, 12)
              const cx = ((idx + 0.5) / effectiveCount) * 600
              return (
                <g key={member.id}>
                  <line
                    x1={cx}
                    y1="20"
                    x2={cx}
                    y2="44"
                    stroke={member.status === 'running' ? 'var(--aui-blue)' : 'var(--aui-border-strong)'}
                    strokeWidth="1.25"
                    className={member.status === 'running' ? css.animatedPipe : undefined}
                  />
                  {member.status === 'running' && (
                    <circle cx={cx} cy="32" r="3" fill="var(--aui-blue)" />
                  )}
                </g>
              )
            })}
          </svg>

          <div
            ref={crewVirtual.containerRef}
            onScroll={crewVirtual.onScroll}
            style={crewVirtual.containerStyle}
          >
            {crewVirtual.topSpacerHeight > 0 && <div style={{ height: crewVirtual.topSpacerHeight }} aria-hidden="true" />}
            <div className={css.crewGrid}>
              {visibleTeammates.map(member => renderCrewCard(member))}
            </div>
            {crewVirtual.bottomSpacerHeight > 0 && <div style={{ height: crewVirtual.bottomSpacerHeight }} aria-hidden="true" />}
          </div>
        </>
      )}
    </div>
  )
}

/**
 * View 3: Agent Crew — memoized top-down live card tree with virtualized teammate lanes for 60fps scrubbing.
 * @param props - unified model, translator, and optional agent opener.
 * @returns Affect-UI top-down crew tree.
 */
export const AgentCrewView = memo(AgentCrewViewInner)

/**
 * View 5: Agent Fleet — side-by-side Affect-UI tray cards for each Org Lead/Agent summarizing
 * tasks, tools, tokens, and status; clicking a card opens its step & task tree panel on the right.
 * @param props - unified model, translator, and optional agent opener.
 * @returns Affect-UI split fleet console.
 */
function AgentFleetViewInner({ model, t, onOpenAgent, onConfigureAgent, onAdoptAgent, onConfirmHumanGate }: SwarmViewProps) {
  const [selectedId, setSelectedId] = useState<string>(model.agents[0]?.id ?? '')
  const [focusActive, setFocusActive] = useState(false)
  const visible = useMemo(
    () => (focusActive ? model.agents.filter(a => a.status === 'running') : model.agents),
    [focusActive, model.agents],
  )
  const selected = model.agents.find(a => a.id === selectedId) ?? visible[0] ?? model.agents[0]
  const cardsVirtual = useVirtualWindow({
    count: visible.length,
    itemHeight: 112,
    overscan: 8,
    maxViewportHeight: 560,
    threshold: 40,
  })
  const visibleCards = visible.slice(cardsVirtual.startIndex, cardsVirtual.endIndex)

  const selectedSpans = useMemo(
    () => selected === undefined
      ? []
      : model.spans.filter(span =>
        span.agentId === selected.id || span.agentName === selected.name || span.agentName === selected.displayName),
    [selected, model.spans],
  )
  const spansVirtual = useVirtualWindow({
    count: selectedSpans.length,
    itemHeight: 42,
    overscan: 8,
    maxViewportHeight: 360,
    threshold: 50,
  })
  const visibleSelectedSpans = selectedSpans.slice(spansVirtual.startIndex, spansVirtual.endIndex)

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }} data-swarm-view="fleet">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
        <span className={css.muted}>
          {model.agents.length} {t('kpi.agents')} · {model.agents.filter(a => a.status === 'running').length} {t('fleet.running')}
        </span>
        <button
          type="button"
          className={css.btnQuiet}
          aria-pressed={focusActive}
          onClick={() => { setFocusActive(current => !current) }}
        >
          {t(focusActive ? 'fleet.showAll' : 'fleet.activeOnly')}
        </button>
      </div>

      <div className={css.fleetSplit}>
        <div
          ref={cardsVirtual.containerRef}
          onScroll={cardsVirtual.onScroll}
          style={cardsVirtual.containerStyle}
        >
          {cardsVirtual.topSpacerHeight > 0 && <div style={{ height: cardsVirtual.topSpacerHeight }} aria-hidden="true" />}
          <div className={css.fleetCards}>
            {visible.length === 0 && (
              <div className={css.auiTray} style={{ gridColumn: '1 / -1' }}>
                <div className={css.auiCard}>
                  <div className={css.emptyNotice}>{t('fleet.noActiveAgents')}</div>
                </div>
              </div>
            )}
            {visibleCards.map((agent) => {
              const isSelected = selected?.id === agent.id
              const statusLabel = agent.status === 'inactive' && agent.machineState === 'done'
                ? t('state.done')
                : t(memberStatusKey(agent.status))
              return (
                <button
                  key={agent.id}
                  type="button"
                  className={css.fleetCardBtn}
                  onClick={() => { setSelectedId(agent.id) }}
                >
                  <div className={css.auiTray}>
                    <div className={isSelected ? `${css.auiCard} ${css.crewCardBody} ${css.fleetSelected}` : `${css.auiCard} ${css.crewCardBody}`}>
                      <div className={css.crewHead}>
                        <ActorAvatar agent={agent} size={28} />
                        <div className={css.crewIdentity}>
                          <div className={css.laneAgentNameRow}>
                            <span className={`${css.crewName} ${css.trunc}`}>{agent.displayName}</span>
                            <ActorKindBadge agent={agent} t={t} />
                          </div>
                          <span className={`${css.mono} ${css.muted} ${css.trunc}`}>
                            {agent.model ?? agent.roleTitle ?? (agent.actorKind === 'human' ? t('actor.humanRole') : t('role.teammate'))}
                          </span>
                        </div>
                        <span className={statusDotClass(agent)} />
                      </div>
                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                        {agent.waitingHumanGate !== undefined && (
                          <span className={css.gateStatusPill} data-human-gate-pill="true">
                            {t('gate.awaitingHuman')}
                          </span>
                        )}
                        <span className={css.pill}>{t('fleet.subAgents', { count: String(agent.assignedTasks.length) })}</span>
                        <span className={css.pill}>{t('fleet.toolsCount', { count: String(agent.tools.length) })}</span>
                      </div>
                    </div>
                    <div className={css.auiFoot}>
                      <span>{statusLabel}</span>
                      <span className={css.mono}>{t('common.tokCompact', { value: String(agent.tokenIn + agent.tokenOut) })}</span>
                    </div>
                  </div>
                </button>
              )
            })}
          </div>
          {cardsVirtual.bottomSpacerHeight > 0 && <div style={{ height: cardsVirtual.bottomSpacerHeight }} aria-hidden="true" />}
        </div>

        {selected !== undefined && (
          <div className={css.auiTray}>
            <div className={css.auiCard} style={{ padding: 12, gap: 10 }}>
              <div className={css.crewHead}>
                <ActorAvatar agent={selected} size={30} />
                <div className={css.crewIdentity}>
                  <div className={css.laneAgentNameRow}>
                    <span className={css.crewName}>{selected.displayName}</span>
                    <ActorKindBadge agent={selected} t={t} />
                  </div>
                  <span className={css.muted}>{selected.teamName ?? selected.roleTitle ?? (selected.actorKind === 'human' ? t('actor.humanRole') : t('role.teammate'))}</span>
                </div>
                <span className={css.inlineActions}>
                  <AgentGovernanceButton
                    agent={selected}
                    isPreview={model.isPreview}
                    t={t}
                    {...onConfigureAgent === undefined ? {} : { onConfigureAgent }}
                    {...onAdoptAgent === undefined ? {} : { onAdoptAgent }}
                  />
                  {onOpenAgent !== undefined && !model.isPreview && selected.sessionId !== undefined && (
                    <button type="button" className={css.miniBtn} onClick={() => { onOpenAgent(selected) }}>
                      {t('open')}
                    </button>
                  )}
                </span>
              </div>

              <HumanGateBanner
                agent={selected}
                isPreview={model.isPreview}
                t={t}
                {...onConfirmHumanGate === undefined ? {} : { onConfirmHumanGate }}
              />

              <div className={css.treeBranch}>
                {selected.assignedTasks.map((task) => {
                  const displayStatus = model.sessionEnded && task.status === 'in_progress'
                    ? 'completed'
                    : task.status
                  return (
                    <div key={task.id} className={css.queueTaskCard}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6 }}>
                        <strong style={{ fontSize: 12 }}>{task.subject}</strong>
                        <span className={css.mono}>{t(`status.${displayStatus}` as TeamKey)}</span>
                      </div>
                      <span className={css.muted}>{task.description}</span>
                    </div>
                  )
                })}
                <div
                  ref={spansVirtual.containerRef}
                  onScroll={spansVirtual.onScroll}
                  style={spansVirtual.containerStyle}
                  className={spansVirtual.virtualized ? css.virtualScrollBox : undefined}
                >
                  {spansVirtual.topSpacerHeight > 0 && <div style={{ height: `${spansVirtual.topSpacerHeight}px` }} aria-hidden="true" />}
                  {visibleSelectedSpans.map(span => (
                    <div key={span.id} className={css.queueTaskCard}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6 }}>
                        <span className={css.mono}>{span.label}</span>
                        <span className={css.mono}>{formatHumanDuration(span.durationMs ?? 0, t)}</span>
                      </div>
                    </div>
                  ))}
                  {spansVirtual.bottomSpacerHeight > 0 && <div style={{ height: `${spansVirtual.bottomSpacerHeight}px` }} aria-hidden="true" />}
                </div>
                {selected.assignedTasks.length === 0 && selectedSpans.length === 0 && (
                  <span className={css.muted}>{t('empty')}</span>
                )}
              </div>
            </div>
            <div className={css.auiFoot}>
              <span>{t('common.details')}</span>
              <span className={css.mono}>{t('common.tokensInOut', { inTok: String(selected.tokenIn), outTok: String(selected.tokenOut) })}</span>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

/**
 * View 4: Agent Fleet — memoized split fleet console with virtualized cards and span list.
 * @param props - unified model, translator, and optional agent opener.
 * @returns Affect-UI split fleet console.
 */
export const AgentFleetView = memo(AgentFleetViewInner)

interface MeasuredGraphEdge {
  readonly key: string
  readonly d: string
  readonly stroke: string
  readonly animated?: boolean
}

interface MeasuredGraphLayout {
  readonly width: number
  readonly height: number
  readonly cx: number
  readonly cy: number
  readonly rxOuter: number
  readonly ryOuter: number
  readonly rxInner: number
  readonly ryInner: number
  readonly edges: readonly MeasuredGraphEdge[]
}

function verticalCurve(x1: number, y1: number, x2: number, y2: number): string {
  const midY = (y1 + y2) / 2
  return formatCubicBezier(x1, y1, x1, midY, x2, midY, x2, y2)
}

function sameGraphLayout(prev: MeasuredGraphLayout | null, next: MeasuredGraphLayout | null): boolean {
  if (prev === next) return true
  if (prev === null || next === null) return false
  if (
    prev.width !== next.width
    || prev.height !== next.height
    || prev.cx !== next.cx
    || prev.cy !== next.cy
    || prev.rxOuter !== next.rxOuter
    || prev.ryOuter !== next.ryOuter
    || prev.rxInner !== next.rxInner
    || prev.ryInner !== next.ryInner
    || prev.edges.length !== next.edges.length
  ) {
    return false
  }
  for (let i = 0; i < prev.edges.length; i += 1) {
    const a = prev.edges[i]
    const b = next.edges[i]
    if (a === undefined || b === undefined) return false
    if (a.key !== b.key || a.d !== b.d || a.stroke !== b.stroke || a.animated !== b.animated) return false
  }
  return true
}

/**
 * View 6: Agent Graph — subtle radial dot-grid stage with crisp HTML pill cards arranged in
 * concentric orbits (`Owners` → `Lead` → `Org Agents` → `Tools`) joined by DOM-measured 1.25px SVG curves.
 * @param props - unified model, translator, and optional agent opener.
 * @returns Affect-UI concentric orbit graph.
 */
export function AgentGraphView({ model, t, onOpenAgent }: SwarmViewProps) {
  const stageRef = useRef<HTMLDivElement>(null)
  const nodeRefs = useRef<Map<string, HTMLElement>>(new Map())
  const toolRefs = useRef<Map<string, HTMLElement>>(new Map())
  const [layout, setLayout] = useState<MeasuredGraphLayout | null>(null)
  const lead = useMemo(() => model.agents.find(a => a.role === 'lead') ?? model.agents[0], [model.agents])
  const others = useMemo(
    () => lead === undefined ? [] : model.agents.filter(a => a.id !== lead.id),
    [lead, model.agents],
  )
  const toolLabels = useMemo(
    () => [...new Set(model.agents.flatMap(a => a.tools.map(tool => tool.label)))].slice(0, 6),
    [model.agents],
  )

  const bindNodeRef = useCallback((key: string) => (el: HTMLElement | null) => {
    if (el === null) nodeRefs.current.delete(key)
    else nodeRefs.current.set(key, el)
  }, [])
  const bindToolRef = useCallback((label: string) => (el: HTMLElement | null) => {
    if (el === null) toolRefs.current.delete(label)
    else toolRefs.current.set(label, el)
  }, [])

  const layoutKey = [
    model.owners.map(o => o.id).join(','),
    lead?.id ?? '',
    others.map(a => `${a.id}:${a.status}:${a.tools.map(tool => tool.label).join('|')}`).join(','),
    toolLabels.join(','),
  ].join('::')

  useLayoutEffect(() => {
    const stage = stageRef.current
    if (stage === null) return

    const measure = (): void => {
      const stageRect = stage.getBoundingClientRect()
      if (stageRect.width <= 0 || stageRect.height <= 0) {
        setLayout(prev => (prev === null ? prev : null))
        return
      }

      const relRect = (el: HTMLElement) => {
        const r = el.getBoundingClientRect()
        return {
          left: r.left - stageRect.left,
          right: r.right - stageRect.left,
          top: r.top - stageRect.top,
          bottom: r.bottom - stageRect.top,
          cx: r.left - stageRect.left + r.width / 2,
          cy: r.top - stageRect.top + r.height / 2,
        }
      }

      // Single batched read pass from ref maps — zero querySelectorAll scans and each element measured once.
      const byNode = new Map<string, ReturnType<typeof relRect>>()
      const byTool = new Map<string, ReturnType<typeof relRect>>()
      let minX = Number.POSITIVE_INFINITY
      let maxX = Number.NEGATIVE_INFINITY
      let minY = Number.POSITIVE_INFINITY
      let maxY = Number.NEGATIVE_INFINITY
      let rectCount = 0

      const trackBounds = (r: ReturnType<typeof relRect>): void => {
        rectCount += 1
        if (r.left < minX) minX = r.left
        if (r.right > maxX) maxX = r.right
        if (r.top < minY) minY = r.top
        if (r.bottom > maxY) maxY = r.bottom
      }

      for (const [key, el] of nodeRefs.current) {
        const r = relRect(el)
        byNode.set(key, r)
        trackBounds(r)
      }
      for (const [label, el] of toolRefs.current) {
        const r = relRect(el)
        byTool.set(label, r)
        trackBounds(r)
      }

      if (rectCount === 0) {
        setLayout(prev => (prev === null ? prev : null))
        return
      }

      const cx = (minX + maxX) / 2
      const cy = (minY + maxY) / 2
      const rxOuter = Math.max(60, (maxX - minX) / 2 + 24)
      const ryOuter = Math.max(44, (maxY - minY) / 2 + 16)
      const rxInner = Math.max(36, rxOuter * 0.62)
      const ryInner = Math.max(26, ryOuter * 0.62)

      const edges: MeasuredGraphEdge[] = []
      const leadRect = lead === undefined ? undefined : byNode.get(`agent:${lead.id}`)

      if (leadRect !== undefined) {
        for (const owner of model.owners) {
          const ownerRect = byNode.get(`owner:${owner.id}`)
          if (ownerRect !== undefined && leadRect.top > ownerRect.bottom + 2) {
            edges.push({
              key: `owner:${owner.id}->lead`,
              d: verticalCurve(ownerRect.cx, ownerRect.bottom, leadRect.cx, leadRect.top),
              stroke: 'var(--aui-border-strong)',
            })
          }
        }
        others.forEach((agent, idx) => {
          const targetRect = byNode.get(`agent:${agent.id}`)
          if (targetRect !== undefined && targetRect.top > leadRect.bottom + 2) {
            edges.push({
              key: `lead->${agent.id}`,
              d: verticalCurve(leadRect.cx, leadRect.bottom, targetRect.cx, targetRect.top),
              stroke: idx % 2 === 0 ? 'var(--aui-blue)' : 'var(--aui-violet)',
              animated: agent.status === 'running' || lead?.status === 'running',
            })
          }
        })
      }

      // Connect each agent node's exact bottom-center to the exact top-center of its linked tool pills.
      for (const agent of model.agents) {
        const agentRect = byNode.get(`agent:${agent.id}`)
        if (agentRect === undefined) continue
        const linkedLabels = new Set(agent.tools.map(tool => tool.label))
        for (const label of toolLabels) {
          if (!linkedLabels.has(label)) continue
          const toolRect = byTool.get(label)
          if (toolRect !== undefined && toolRect.top > agentRect.bottom + 2) {
            edges.push({
              key: `${agent.id}->tool:${label}`,
              d: verticalCurve(agentRect.cx, agentRect.bottom, toolRect.cx, toolRect.top),
              stroke: 'var(--aui-teal)',
            })
          }
        }
      }

      const nextLayout: MeasuredGraphLayout = {
        width: stageRect.width,
        height: stageRect.height,
        cx,
        cy,
        rxOuter,
        ryOuter,
        rxInner,
        ryInner,
        edges,
      }
      setLayout(prev => (sameGraphLayout(prev, nextLayout) ? prev : nextLayout))
    }

    measure()
    if (typeof ResizeObserver === 'undefined') return
    let rafId: number | null = null
    const scheduleMeasure = (): void => {
      if (rafId !== null) return
      if (typeof requestAnimationFrame === 'function') {
        rafId = requestAnimationFrame(() => {
          rafId = null
          measure()
        })
      } else {
        measure()
      }
    }
    const observer = new ResizeObserver(scheduleMeasure)
    observer.observe(stage)
    return () => {
      observer.disconnect()
      if (rafId !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId)
    }
  }, [layoutKey])

  return (
    <div className={css.auiTray} data-swarm-view="graph">
      <div ref={stageRef} className={`${css.auiCard} ${css.dotStage}`}>
        {layout !== null && (
          <svg
            width={layout.width}
            height={layout.height}
            viewBox={`0 0 ${layout.width} ${layout.height}`}
            className={css.graphBgSvg}
            aria-hidden="true"
          >
            <ellipse
              cx={layout.cx}
              cy={layout.cy}
              rx={layout.rxOuter}
              ry={layout.ryOuter}
              fill="none"
              stroke="var(--aui-border)"
              strokeWidth="1"
              strokeDasharray="3 5"
            />
            <ellipse
              cx={layout.cx}
              cy={layout.cy}
              rx={layout.rxInner}
              ry={layout.ryInner}
              fill="none"
              stroke="var(--aui-border)"
              strokeWidth="1"
              strokeDasharray="3 5"
            />
            {layout.edges.map(edge => (
              <path
                key={edge.key}
                d={edge.d}
                fill="none"
                stroke={edge.stroke}
                strokeWidth="1.25"
                className={edge.animated === true ? css.animatedPipe : undefined}
              />
            ))}
          </svg>
        )}

        <div className={css.graphOrbits}>
          {model.owners.length > 0 && (
            <div className={css.orbitRow}>
              {model.owners.map(owner => (
                <div key={owner.id} ref={bindNodeRef(`owner:${owner.id}`)} data-graph-node={`owner:${owner.id}`} className={css.graphPillNode}>
                  <kit.PersonAvatar id={owner.id} kind={owner.kind ?? 'human'} name={owner.name} size={22} />
                  <span>{owner.name}</span>
                  {owner.title !== undefined && <span className={css.muted}>· {owner.title}</span>}
                </div>
              ))}
            </div>
          )}

          {lead !== undefined && (
            <div className={css.orbitRow}>
              <button
                type="button"
                ref={bindNodeRef(`agent:${lead.id}`)}
                data-graph-node={`agent:${lead.id}`}
                className={lead.waitingItems.length > 0 || lead.waitingHumanGate !== undefined ? `${css.graphPillNode} ${css.graphPillWaiting}` : css.graphPillNode}
                onClick={() => { if (onOpenAgent !== undefined && !model.isPreview) onOpenAgent(lead) }}
              >
                <span className={statusDotClass(lead)} />
                <ActorAvatar agent={lead} size={24} />
                <strong>{lead.displayName}</strong>
                <ActorKindBadge agent={lead} t={t} />
                <span className={`${css.pill} ${css.pillBlue}`}>{t('role.lead')}</span>
              </button>
            </div>
          )}

          {others.length > 0 && (
            <div className={css.orbitRow}>
              {others.map(agent => (
                <button
                  key={agent.id}
                  type="button"
                  ref={bindNodeRef(`agent:${agent.id}`)}
                  data-graph-node={`agent:${agent.id}`}
                  className={agent.waitingItems.length > 0 || agent.waitingHumanGate !== undefined ? `${css.graphPillNode} ${css.graphPillWaiting}` : css.graphPillNode}
                  onClick={() => { if (onOpenAgent !== undefined && !model.isPreview) onOpenAgent(agent) }}
                >
                  <span className={statusDotClass(agent)} />
                  <ActorAvatar agent={agent} size={22} />
                  <span>{agent.displayName}</span>
                  <ActorKindBadge agent={agent} t={t} />
                  {agent.waitingHumanGate !== undefined ? (
                    <span className={css.gateStatusPill} data-human-gate-pill="true">{t('gate.awaitingHuman')}</span>
                  ) : (
                    agent.roleTitle !== undefined && <span className={css.muted}>· {agent.roleTitle}</span>
                  )}
                </button>
              ))}
            </div>
          )}

          {toolLabels.length > 0 && (
            <div className={css.orbitRow}>
              {toolLabels.map(label => (
                <span key={label} ref={bindToolRef(label)} data-graph-tool={label} className={`${css.pill} ${css.pillTeal}`}>
                  <span className={`${css.statusDot} ${css.statusDotTeal}`} />
                  <span className={css.mono}>{label}</span>
                </span>
              ))}
            </div>
          )}
        </div>
      </div>
      <div className={css.auiFoot}>
        <span>{t('view.graph')}</span>
        <span className={css.mono}>
          {t('common.ownersCount', { count: String(model.owners.length) })} · {model.agents.length} {t('kpi.agents')} · {model.handoffs.length} {t('kpi.handoffs')}
        </span>
      </div>
    </div>
  )
}

interface OrgAgentCardProps {
  readonly agent: SwarmAgentNode
  readonly isPreview: boolean
  readonly roleFallback: string
  readonly showTools: boolean
  readonly t: TranslateNS<typeof NS>
  readonly onOpenAgent?: (agent: SwarmAgentNode) => void
  readonly onConfigureAgent?: (agent: SwarmAgentNode) => void
  readonly onAdoptAgent?: (agent: SwarmAgentNode) => Promise<void> | void
  readonly onConfirmHumanGate?: (waveId: string, stepId: string) => Promise<void> | void
}

function OrgAgentCard({
  agent,
  isPreview,
  roleFallback,
  showTools,
  t,
  onOpenAgent,
  onConfigureAgent,
  onAdoptAgent,
  onConfirmHumanGate,
}: OrgAgentCardProps) {
  return (
    <div
      role="button"
      tabIndex={0}
      className={css.queueTaskCard}
      style={{ cursor: onOpenAgent !== undefined && !isPreview ? 'pointer' : 'default' }}
      onClick={() => { if (onOpenAgent !== undefined && !isPreview) onOpenAgent(agent) }}
      onKeyDown={(event) => {
        if ((event.key === 'Enter' || event.key === ' ') && onOpenAgent !== undefined && !isPreview) {
          event.preventDefault()
          onOpenAgent(agent)
        }
      }}
    >
      <div className={css.crewHead}>
        <ActorAvatar agent={agent} size={24} />
        <div className={css.crewIdentity}>
          <div className={css.laneAgentNameRow}>
            <span style={{ fontSize: 12, fontWeight: 600 }}>{agent.displayName}</span>
            <ActorKindBadge agent={agent} t={t} />
          </div>
          <span className={css.muted}>{agent.roleTitle ?? agent.model ?? roleFallback}</span>
        </div>
        <AgentGovernanceButton
          agent={agent}
          isPreview={isPreview}
          t={t}
          {...onConfigureAgent === undefined ? {} : { onConfigureAgent }}
          {...onAdoptAgent === undefined ? {} : { onAdoptAgent }}
        />
        <span className={statusDotClass(agent)} />
      </div>
      <HumanGateBanner
        agent={agent}
        isPreview={isPreview}
        t={t}
        {...onConfirmHumanGate === undefined ? {} : { onConfirmHumanGate }}
      />
      {showTools && agent.tools.length > 0 && (
        <div className={css.toolTileRow}>
          {agent.tools.slice(0, 3).map(tool => <span key={tool.id} className={css.toolTile}>{tool.label}</span>)}
        </div>
      )}
      {agent.waitingItems[0] !== undefined && (
        <div className={css.escalationBanner}>
          <span>↑</span>
          <span className={css.trunc}>{t('org.escalation', { title: agent.waitingItems[0].title })}</span>
        </div>
      )}
    </div>
  )
}

/**
 * View 10: Agent Org Chart — live rendering of the workspace's real Org hierarchy
 * (Human Owners at top → Org Teams → Roles → Org Resident Agents + active Swarm workers)
 * with tool tiles and upward amber escalation alerts when waiting on Inbox.
 * @param props - unified model, translator, and optional agent opener.
 * @returns Affect-UI unified Org hierarchy chart.
 */
export function AgentOrgChartView({ model, t, onOpenAgent, onConfigureAgent, onAdoptAgent, onConfirmHumanGate }: SwarmViewProps) {
  const unassignedAgents = model.agents.filter(a => a.teamId === undefined)
  const cardCallbacks = {
    ...onOpenAgent === undefined ? {} : { onOpenAgent },
    ...onConfigureAgent === undefined ? {} : { onConfigureAgent },
    ...onAdoptAgent === undefined ? {} : { onAdoptAgent },
    ...onConfirmHumanGate === undefined ? {} : { onConfirmHumanGate },
  }

  return (
    <div className={css.auiTray} data-swarm-view="org">
      <div className={`${css.auiCard} ${css.orgWrap}`}>
        {model.owners.length > 0 && (
          <div>
            <div className={css.muted} style={{ marginBottom: 8, textAlign: 'center' }}>{t('org.owners')}</div>
            <div className={css.orgRowCenter}>
              {model.owners.map(owner => (
                <div key={owner.id} className={css.auiTray}>
                  <div className={css.auiCard} style={{ padding: '8px 12px', flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                    <kit.PersonAvatar id={owner.id} kind={owner.kind ?? 'human'} name={owner.name} size={28} />
                    <div style={{ display: 'flex', flexDirection: 'column' }}>
                      <strong style={{ fontSize: 13 }}>{owner.name}</strong>
                      <span className={css.muted}>{owner.teamsOwned.join(' · ') || owner.title || ''}</span>
                    </div>
                    {owner.waitingCount > 0 && (
                      <span className={`${css.pill} ${css.pillAmber}`}>{owner.waitingCount}</span>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        <div className={css.orgTeamsGrid}>
          {model.orgTeams.map((orgTeam) => {
            const members = model.agents.filter(agent => agent.teamId === orgTeam.id)
            return (
              <section key={orgTeam.id} className={css.auiTray}>
                <div className={css.auiCard} style={{ padding: 12, gap: 8 }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                    <strong style={{ fontSize: 13 }}>{orgTeam.name}</strong>
                    {orgTeam.vacantCount > 0 && (
                      <span className={css.pill}>{t('org.vacantRoles', { count: String(orgTeam.vacantCount) })}</span>
                    )}
                  </div>
                  {orgTeam.ownerName !== undefined && (
                    <span className={css.muted}>{t('owner')}: {orgTeam.ownerName}</span>
                  )}
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    {members.map(agent => (
                      <OrgAgentCard
                        key={agent.id}
                        agent={agent}
                        isPreview={model.isPreview}
                        roleFallback={agent.actorKind === 'human' ? t('actor.humanRole') : t('role.teammate')}
                        showTools
                        t={t}
                        {...cardCallbacks}
                      />
                    ))}
                  </div>
                </div>
                <div className={css.auiFoot}>
                  <span>{members.length} {t('kpi.agents')}</span>
                  <span className={css.mono}>{t('common.rolesCount', { count: String(orgTeam.roleCount) })}</span>
                </div>
              </section>
            )
          })}

          {unassignedAgents.length > 0 && (
            <section className={css.auiTray}>
              <div className={css.auiCard} style={{ padding: 12, gap: 8 }}>
                <strong style={{ fontSize: 13 }}>{t('org.unassigned')}</strong>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {unassignedAgents.map(agent => (
                    <OrgAgentCard
                      key={agent.id}
                      agent={agent}
                      isPreview={model.isPreview}
                      roleFallback={agent.actorKind === 'human' ? t('actor.humanRole') : t(agent.role === 'lead' ? 'role.lead' : 'role.teammate')}
                      showTools={false}
                      t={t}
                      {...cardCallbacks}
                    />
                  ))}
                </div>
              </div>
              <div className={css.auiFoot}>
                <span>{unassignedAgents.length} {t('kpi.agents')}</span>
              </div>
            </section>
          )}
        </div>
      </div>
      <div className={css.auiFoot}>
        <span>{t('view.org')}</span>
        <span className={css.mono}>
          {t('common.orgCounts', {
            members: String(model.orgCounts.members),
            teams: String(model.orgCounts.teams),
            agents: String(model.orgCounts.agents),
          })}
        </span>
      </div>
    </div>
  )
}

/**
 * View 14: Agent Tree — collapsible hierarchy of Affect-UI cards (`Who started whom`) with
 * rolled-up branch duration/tokens, fold-to-one-line toggle (`+N`), and 1-click Open Session button.
 * @param props - unified model, translator, and optional agent opener.
 * @returns Affect-UI collapsible delegation tree.
 */
export function AgentTreeView({ model, t, onOpenAgent, onConfigureAgent, onAdoptAgent, onConfirmHumanGate }: SwarmViewProps) {
  const [folded, setFolded] = useState(false)
  const lead = model.agents.find(a => a.role === 'lead') ?? model.agents[0]
  const children = lead === undefined ? [] : model.agents.filter(a => a.id !== lead.id)
  const totalBranchTokens = model.agents.reduce((sum, a) => sum + a.tokenIn + a.tokenOut, 0)

  if (lead === undefined) {
    return (
      <div className={css.auiTray} data-swarm-view="tree">
        <div className={css.auiCard}>
          <div className={css.emptyNotice}>{t('page.noRuns')}</div>
        </div>
      </div>
    )
  }

  return (
    <div className={css.treeWrap} data-swarm-view="tree">
      <div className={css.auiTray}>
        <div className={`${css.auiCard} ${css.treeRow}`}>
          <div className={css.crewHead} style={{ flex: 1 }}>
            <ActorAvatar agent={lead} size={28} />
            <div className={css.crewIdentity}>
              <div className={css.laneAgentNameRow}>
                <span className={css.crewName}>{lead.displayName}</span>
                <ActorKindBadge agent={lead} t={t} />
              </div>
              <span className={css.muted}>
                {lead.roleTitle ?? (lead.actorKind === 'human' ? t('actor.humanRole') : t('role.lead'))} · {lead.model ?? t('common.defaultModel')}
              </span>
            </div>
          </div>
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            <span className={`${css.pill} ${css.mono}`}>{t('common.tokCompact', { value: String(totalBranchTokens) })}</span>
            <AgentGovernanceButton
              agent={lead}
              isPreview={model.isPreview}
              t={t}
              {...onConfigureAgent === undefined ? {} : { onConfigureAgent }}
              {...onAdoptAgent === undefined ? {} : { onAdoptAgent }}
            />
            {children.length > 0 && (
              <button
                type="button"
                className={css.miniBtn}
                onClick={() => { setFolded(current => !current) }}
              >
                {folded ? t('tree.expand', { count: String(children.length) }) : t('tree.fold', { count: String(children.length) })}
              </button>
            )}
            {onOpenAgent !== undefined && !model.isPreview && lead.sessionId !== undefined && (
              <button type="button" className={css.miniBtn} onClick={() => { onOpenAgent(lead) }}>
                {t('tree.openSession')}
              </button>
            )}
          </div>
        </div>
        <HumanGateBanner
          agent={lead}
          isPreview={model.isPreview}
          t={t}
          {...onConfirmHumanGate === undefined ? {} : { onConfirmHumanGate }}
        />
      </div>

      {!folded && children.length > 0 && (
        <div className={css.treeBranch}>
          {children.map(child => (
            <div key={child.id} className={css.auiTray}>
              <div className={`${css.auiCard} ${css.treeRow}`}>
                <div className={css.crewHead} style={{ flex: 1 }}>
                  <span className={statusDotClass(child)} />
                  <ActorAvatar agent={child} size={24} />
                  <div className={css.crewIdentity}>
                    <div className={css.laneAgentNameRow}>
                      <span className={css.crewName}>{child.displayName}</span>
                      <ActorKindBadge agent={child} t={t} />
                    </div>
                    <span className={css.muted}>
                      {child.assignedTasks[0]?.subject ?? child.waitingHumanGate?.humanPrompt ?? child.roleTitle ?? (child.actorKind === 'human' ? t('actor.humanRole') : t('role.teammate'))}
                    </span>
                  </div>
                </div>
                <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  <span className={`${css.pill} ${css.mono}`}>{t('common.tokCompact', { value: String(child.tokenIn + child.tokenOut) })}</span>
                  <AgentGovernanceButton
                    agent={child}
                    isPreview={model.isPreview}
                    t={t}
                    {...onConfigureAgent === undefined ? {} : { onConfigureAgent }}
                    {...onAdoptAgent === undefined ? {} : { onAdoptAgent }}
                  />
                  {onOpenAgent !== undefined && !model.isPreview && child.sessionId !== undefined && (
                    <button type="button" className={css.miniBtn} onClick={() => { onOpenAgent(child) }}>
                      {t('tree.openSession')}
                    </button>
                  )}
                </div>
              </div>
              <HumanGateBanner
                agent={child}
                isPreview={model.isPreview}
                t={t}
                {...onConfirmHumanGate === undefined ? {} : { onConfirmHumanGate }}
              />
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
