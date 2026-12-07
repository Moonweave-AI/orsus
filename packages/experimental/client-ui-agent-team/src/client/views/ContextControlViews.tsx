/** Context & Control Affect-UI views: Agent Handoff, Memory Graph, Agent Overlap Map, Agent Queue, and Agent Flame Graph. */

import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type {
  SwarmHandoffSnapshot,
  SwarmInsightKind,
  SwarmSpanKind,
  SwarmSpanSnapshot,
  TeamTaskView,
} from '@moonweaveai/orsus-experimental-agent-team/client'
import { lab } from '@moonweaveai/orsus-client-ui-primitives'
import type { TranslateNS } from '@moonweaveai/orsus-client-ui-slots'
import type { NS, TeamKey } from '../locales.ts'
import { resolveSwarmAgent, type SwarmAgentNode, type SwarmViewModel } from '../swarm-data.ts'
import { useVirtualWindow } from '../virtual-window.ts'
import { formatCubicBezier, type SwarmViewProps } from './LiveFlowViews.tsx'
import css from '../SwarmWorkbench.module.css'

const FLAME_ACCENT: Record<SwarmSpanKind, string> = {
  orchestrator: 'var(--aui-slate)',
  worker: 'var(--aui-violet)',
  tool: 'var(--aui-teal)',
  handoff: 'var(--aui-blue)',
  synthesis: 'var(--aui-green)',
}

function insightKindKey(kind: SwarmInsightKind): TeamKey {
  switch (kind) {
    case 'fact': return 'memory.kind.fact'
    case 'decision': return 'memory.kind.decision'
    case 'artifact': return 'memory.kind.artifact'
    case 'risk': return 'memory.kind.risk'
  }
}

function insightPillClass(kind: SwarmInsightKind): string {
  switch (kind) {
    case 'fact': return `${css.pill} ${css.pillBlue}`
    case 'decision': return `${css.pill} ${css.pillViolet}`
    case 'artifact': return `${css.pill} ${css.pillTeal}`
    case 'risk': return `${css.pill} ${css.pillRed}`
  }
}

function resolveAgent(model: SwarmViewModel, name: string): SwarmAgentNode | undefined {
  return resolveSwarmAgent(model, name)
}

/**
 * View 7: Agent Handoff — 3-column relay (`From Agent` ──▶ Handoff Packet Tray Card ──▶ `To Agent`)
 * with passed items (`file`, `fact`, `constraint` chips) and dimmed struck-through `"Filtered / Dropped"` items.
 * @param props - unified model and translator.
 * @returns Affect-UI structured handoff relay view.
 */
export function AgentHandoffView({ model, t }: SwarmViewProps) {
  const [expandedIds, setExpandedIds] = useState<ReadonlySet<string>>(() => new Set())
  const virtual = useVirtualWindow({
    count: model.handoffs.length,
    itemHeight: 164,
    overscan: 6,
    maxViewportHeight: 560,
    threshold: 30,
  })

  const toggleObjective = (id: string): void => {
    setExpandedIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  if (model.handoffs.length === 0) {
    return (
      <div className={css.auiTray} data-swarm-view="handoff">
        <div className={css.auiCard}>
          <div className={css.emptyNotice}>{t('handoff.empty')}</div>
        </div>
      </div>
    )
  }

  const visibleHandoffs = model.handoffs.slice(virtual.startIndex, virtual.endIndex)

  return (
    <div
      ref={virtual.containerRef}
      onScroll={virtual.onScroll}
      style={virtual.containerStyle}
      className={css.handoffStack}
      data-swarm-view="handoff"
      data-virtualized={virtual.virtualized ? 'true' : undefined}
    >
      {virtual.topSpacerHeight > 0 && <div style={{ height: `${virtual.topSpacerHeight}px` }} aria-hidden="true" />}
      {visibleHandoffs.map((handoff) => {
        const pct = Math.round(handoff.packet.compressionRatio * 100)
        const fromAgent = resolveAgent(model, handoff.fromAgent)
        const toAgent = resolveAgent(model, handoff.toAgent)
        const isExpanded = expandedIds.has(handoff.id)
        const isLongObjective = handoff.packet.objective.length > 140 || handoff.packet.objective.includes('\n')
        const fromDisplay = fromAgent?.displayName ?? handoff.fromAgent
        const toDisplay = toAgent?.displayName ?? handoff.toAgent

        return (
          <article key={handoff.id} className={css.handoffRelay}>
            <div className={`${css.auiTray} ${css.handoffFrom}`}>
              <div className={`${css.auiCard} ${css.handoffAgentBox}`}>
                <lab.AgentAvatar
                  agentId={fromAgent?.avatarSeed ?? handoff.fromAgent}
                  name={fromDisplay}
                  size={30}
                  live={fromAgent?.status === 'running'}
                  presence={false}
                />
                <div className={css.handoffAgentMeta}>
                  <strong className={css.trunc} style={{ fontSize: 13, maxWidth: '100%' }}>{fromDisplay}</strong>
                  <span className={`${css.muted} ${css.trunc}`} style={{ maxWidth: '100%' }}>{fromAgent?.roleTitle ?? t('role.lead')}</span>
                </div>
              </div>
            </div>

            <span className={css.handoffArrow} aria-hidden="true">→</span>

            <div className={`${css.auiTray} ${css.handoffPacket}`}>
              <div className={css.auiCard} style={{ padding: 12, gap: 9 }}>
                <div className={css.handoffObjectiveHeader}>
                  <div className={css.handoffObjectiveWrap}>
                    <button
                      type="button"
                      className={isLongObjective && !isExpanded
                        ? `${css.handoffObjectiveBtn} ${css.handoffObjectiveClamped}`
                        : css.handoffObjectiveBtn}
                      aria-expanded={isLongObjective ? isExpanded : undefined}
                      onClick={() => { if (isLongObjective) toggleObjective(handoff.id) }}
                    >
                      {handoff.packet.objective}
                    </button>
                    {isLongObjective && (
                      <button
                        type="button"
                        className={css.handoffObjectiveToggle}
                        aria-expanded={isExpanded}
                        onClick={() => { toggleObjective(handoff.id) }}
                      >
                        {t(isExpanded ? 'task.collapse' : 'task.expand')}
                      </button>
                    )}
                  </div>
                  <span className={`${css.pill} ${css.pillGreen}`} style={{ flexShrink: 0 }}>{t('handoff.compression', { pct: String(pct) })}</span>
                </div>

                <div className={css.handoffChips}>
                  {handoff.packet.artifactPaths.map(path => (
                    <span key={path} className={`${css.pill} ${css.pillWrap} ${css.pillTeal} ${css.mono}`}>{path}</span>
                  ))}
                  {handoff.packet.keyFacts.map(fact => (
                    <span key={fact} className={`${css.pill} ${css.pillWrap} ${css.pillBlue}`}>{fact}</span>
                  ))}
                  {handoff.packet.constraints.map(item => (
                    <span key={item} className={`${css.pill} ${css.pillWrap} ${css.pillViolet}`}>{item}</span>
                  ))}
                  {(handoff.packet.openQuestions ?? []).map(question => (
                    <span key={question} className={`${css.pill} ${css.pillWrap} ${css.pillAmber}`}>{question}</span>
                  ))}
                </div>

                {handoff.packet.droppedNoiseSummary !== undefined && handoff.packet.droppedNoiseSummary.length > 0 && (
                  <div className={css.droppedItem}>
                    <span>{t('handoff.filteredTitle')}: {handoff.packet.droppedNoiseSummary}</span>
                    <span className={css.mono}>{t('handoff.compression', { pct: String(pct) })}</span>
                  </div>
                )}
              </div>
              <div className={css.auiFoot}>
                <span>{fromDisplay} → {toDisplay}</span>
                <span className={css.mono}>{t('handoff.budget', { tokens: String(handoff.packet.tokenBudget) })}</span>
              </div>
            </div>

            <div className={`${css.auiTray} ${css.handoffTo}`}>
              <div className={`${css.auiCard} ${css.handoffAgentBox}`}>
                <lab.AgentAvatar
                  agentId={toAgent?.avatarSeed ?? handoff.toAgent}
                  name={toDisplay}
                  size={30}
                  live={toAgent?.status === 'running'}
                  presence={false}
                />
                <div className={css.handoffAgentMeta}>
                  <strong className={css.trunc} style={{ fontSize: 13, maxWidth: '100%' }}>{toDisplay}</strong>
                  <span className={`${css.muted} ${css.trunc}`} style={{ maxWidth: '100%' }}>{toAgent?.roleTitle ?? t('role.teammate')}</span>
                </div>
              </div>
            </div>
          </article>
        )
      })}
      {virtual.bottomSpacerHeight > 0 && <div style={{ height: `${virtual.bottomSpacerHeight}px` }} aria-hidden="true" />}
    </div>
  )
}

interface MeasuredHorizontalEdge {
  readonly key: string
  readonly d: string
  readonly stroke: string
  readonly opacity?: number
  readonly ownerId?: string
  readonly scope?: string
}

interface MeasuredHorizontalStage {
  readonly width: number
  readonly height: number
  readonly edges: readonly MeasuredHorizontalEdge[]
}

function horizontalCurve(x1: number, y1: number, x2: number, y2: number): string {
  const midX = (x1 + x2) / 2
  return formatCubicBezier(x1, y1, midX, y1, midX, y2, x2, y2)
}

function sameHorizontalStage(
  prev: MeasuredHorizontalStage | null,
  next: MeasuredHorizontalStage | null,
): boolean {
  if (prev === next) return true
  if (prev === null || next === null) return false
  if (prev.width !== next.width || prev.height !== next.height || prev.edges.length !== next.edges.length) {
    return false
  }
  for (let i = 0; i < prev.edges.length; i += 1) {
    const a = prev.edges[i]
    const b = next.edges[i]
    if (a === undefined || b === undefined) return false
    if (
      a.key !== b.key
      || a.d !== b.d
      || a.stroke !== b.stroke
      || a.opacity !== b.opacity
      || a.ownerId !== b.ownerId
      || a.scope !== b.scope
    ) {
      return false
    }
  }
  return true
}

function observeStageResize(stage: HTMLElement, measure: () => void): (() => void) | undefined {
  measure()
  if (typeof ResizeObserver === 'undefined') return undefined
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
}

/**
 * View 15: Memory Graph — selected Org Agent card in the center ring, flanked by Memory Cards
 * (left: facts, decisions, artifacts, risks with source badge) and Reachable Tool Cards
 * (right: Read / Read & write access badges) connected by DOM-measured thin 1.25px SVG spokes.
 * @param props - unified model and translator.
 * @returns Affect-UI 3-column spoke Memory Graph.
 */
export function MemoryGraphView({ model, t }: SwarmViewProps) {
  const [selectedAgentId, setSelectedAgentId] = useState<string>(model.agents[0]?.id ?? '')
  const [search, setSearch] = useState('')
  const [kindFilter, setKindFilter] = useState<SwarmInsightKind | 'all'>('all')
  const stageRef = useRef<HTMLDivElement>(null)
  const centerRef = useRef<HTMLDivElement>(null)
  const leftCardRefs = useRef<Map<string, HTMLElement>>(new Map())
  const rightCardRefs = useRef<Map<string, HTMLElement>>(new Map())
  const [svgStage, setSvgStage] = useState<MeasuredHorizontalStage | null>(null)

  const bindLeftRef = useCallback((key: string) => (el: HTMLElement | null) => {
    if (el === null) leftCardRefs.current.delete(key)
    else leftCardRefs.current.set(key, el)
  }, [])
  const bindRightRef = useCallback((key: string) => (el: HTMLElement | null) => {
    if (el === null) rightCardRefs.current.delete(key)
    else rightCardRefs.current.set(key, el)
  }, [])

  const activeAgent = model.agents.find(a => a.id === selectedAgentId) ?? model.agents[0]
  const query = search.trim().toLowerCase()
  const filteredInsights = useMemo(
    () => model.insights.filter((node) => {
      if (kindFilter !== 'all' && node.kind !== kindFilter) return false
      if (query.length === 0) return true
      const hay = `${node.key} ${node.summary} ${node.tags.join(' ')} ${node.authorAgent}`.toLowerCase()
      return hay.includes(query)
    }),
    [model.insights, kindFilter, query],
  )

  const tools = activeAgent?.tools ?? []
  const measureKey = `${activeAgent?.id ?? ''}:${filteredInsights.map(i => i.id).join(',')}:${tools.map(tool => tool.id).join(',')}`

  useLayoutEffect(() => {
    const stage = stageRef.current
    if (stage === null) return

    const measure = (): void => {
      const stageRect = stage.getBoundingClientRect()
      const centerEl = centerRef.current
      if (stageRect.width <= 0 || stageRect.height <= 0 || centerEl === null) {
        setSvgStage(prev => (prev === null ? prev : null))
        return
      }
      const c = centerEl.getBoundingClientRect()
      const centerLeftX = c.left - stageRect.left
      const centerRightX = c.right - stageRect.left
      const centerMidY = c.top - stageRect.top + c.height / 2
      const edges: MeasuredHorizontalEdge[] = []

      let leftIdx = 0
      for (const el of leftCardRefs.current.values()) {
        const r = el.getBoundingClientRect()
        const rightX = r.right - stageRect.left
        if (rightX < centerLeftX - 4) {
          const midY = r.top - stageRect.top + r.height / 2
          edges.push({
            key: `mem-${leftIdx}`,
            d: horizontalCurve(rightX, midY, centerLeftX, centerMidY),
            stroke: 'var(--aui-border-strong)',
          })
        }
        leftIdx += 1
      }

      let rightIdx = 0
      for (const el of rightCardRefs.current.values()) {
        const r = el.getBoundingClientRect()
        const leftX = r.left - stageRect.left
        if (leftX > centerRightX + 4) {
          const midY = r.top - stageRect.top + r.height / 2
          edges.push({
            key: `tool-${rightIdx}`,
            d: horizontalCurve(centerRightX, centerMidY, leftX, midY),
            stroke: 'var(--aui-teal)',
            opacity: 0.65,
          })
        }
        rightIdx += 1
      }

      const nextStage: MeasuredHorizontalStage = { width: stageRect.width, height: stageRect.height, edges }
      setSvgStage(prev => (sameHorizontalStage(prev, nextStage) ? prev : nextStage))
    }

    return observeStageResize(stage, measure)
  }, [measureKey])

  return (
    <div className={css.auiTray} data-swarm-view="memory">
      <div className={css.auiCard}>
        <div className={css.flameHeader}>
          <input
            type="search"
            className={css.searchInput}
            value={search}
            placeholder={t('memory.searchPlaceholder')}
            aria-label={t('memory.searchPlaceholder')}
            onChange={(event) => { setSearch(event.target.value) }}
          />
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
            {(['all', 'fact', 'decision', 'artifact', 'risk'] as const).map(kind => (
              <button
                key={kind}
                type="button"
                className={kindFilter === kind ? `${css.viewPill} ${css.viewPillActive}` : css.viewPill}
                onClick={() => { setKindFilter(kind) }}
              >
                {kind === 'all' ? t('memory.allKinds') : t(insightKindKey(kind))}
              </button>
            ))}
          </div>
        </div>

        <div ref={stageRef} className={css.memoryStage}>
          {svgStage !== null && svgStage.edges.length > 0 && (
            <svg
              width={svgStage.width}
              height={svgStage.height}
              viewBox={`0 0 ${svgStage.width} ${svgStage.height}`}
              className={css.graphBgSvg}
              aria-hidden="true"
            >
              {svgStage.edges.map(edge => (
                <path
                  key={edge.key}
                  d={edge.d}
                  fill="none"
                  stroke={edge.stroke}
                  strokeWidth="1.25"
                  opacity={edge.opacity}
                />
              ))}
            </svg>
          )}

          <div className={css.memoryCol}>
            <span className={css.muted}>{t('memory.memoriesCol')} ({filteredInsights.length})</span>
            {filteredInsights.length === 0 && (
              <div ref={bindLeftRef('empty')} data-memory-item="empty" className={css.memoryCard}>
                <span className={css.muted}>{t('memory.empty')}</span>
              </div>
            )}
            {filteredInsights.map(node => (
              <div key={node.id} ref={bindLeftRef(node.id)} data-memory-item={node.id} className={css.memoryCard}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                  <span className={insightPillClass(node.kind)}>{t(insightKindKey(node.kind))}</span>
                  <span className={`${css.mono} ${css.muted}`}>{Math.round(node.confidence * 100)}%</span>
                </div>
                <strong className={css.mono} style={{ fontSize: 11 }}>{node.key}</strong>
                <span style={{ fontSize: 12, lineHeight: '16px', color: 'var(--dsw-text-2)' }}>{node.summary}</span>
                <span className={css.muted}>{t('memory.author')}: {resolveAgent(model, node.authorAgent)?.displayName ?? node.authorAgent}</span>
              </div>
            ))}
          </div>

          <div ref={centerRef} className={css.auiTray} style={{ zIndex: 2 }} data-memory-center="">
            <div className={`${css.auiCard} ${css.memoryCenter}`}>
              {activeAgent !== undefined && (
                <>
                  <lab.AgentAvatar agentId={activeAgent.avatarSeed} name={activeAgent.displayName} size={40} live={activeAgent.status === 'running'} presence={false} />
                  <strong style={{ fontSize: 14 }}>{activeAgent.displayName}</strong>
                  <span className={css.muted}>{activeAgent.roleTitle ?? activeAgent.model ?? t('role.lead')}</span>
                  {model.agents.length > 1 && (
                    <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'center', gap: 4, marginTop: 4 }}>
                      {model.agents.map(agent => (
                        <button
                          key={agent.id}
                          type="button"
                          className={agent.id === activeAgent.id ? `${css.miniBtn} ${css.miniBtnApprove}` : css.miniBtn}
                          onClick={() => { setSelectedAgentId(agent.id) }}
                        >
                          {agent.displayName}
                        </button>
                      ))}
                    </div>
                  )}
                </>
              )}
            </div>
          </div>

          <div className={css.memoryCol}>
            <span className={css.muted}>{t('memory.toolsCol')} ({tools.length})</span>
            {tools.length === 0 ? (
              <div ref={bindRightRef('workspace-tools')} data-memory-tool="workspace-tools" className={css.memoryCard}>
                <span className={css.mono}>workspace-tools</span>
                <span className={`${css.pill} ${css.pillTeal}`}>{t('memory.accessRead')}</span>
              </div>
            ) : (
              tools.map(tool => (
                <div key={tool.id} ref={bindRightRef(tool.id)} data-memory-tool={tool.id} className={css.memoryCard}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                    <span className={css.mono}>{tool.label}</span>
                    <span className={tool.access === 'write'
                      ? `${css.pill} ${css.pillAmber}`
                      : tool.access === 'ask'
                        ? `${css.pill} ${css.pillViolet}`
                        : `${css.pill} ${css.pillTeal}`}
                    >
                      {t(tool.access === 'write' ? 'memory.accessWrite' : tool.access === 'ask' ? 'memory.accessAsk' : 'memory.accessRead')}
                    </span>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
      <div className={css.auiFoot}>
        <span>{t('view.memory')}</span>
        <span className={css.mono}>{filteredInsights.length} {t('kpi.insights')} · {t('common.toolsCount', { count: String(tools.length) })}</span>
      </div>
    </div>
  )
}

/**
 * View 11: Agent Overlap Map — 3-column Affect-UI layout with Org Agent chips on the sides,
 * ranked Conflict / Shared-Scope badges in the center (`High` amber/red or `In sync` green),
 * linked by DOM-measured smooth cubic-bezier SVG curves.
 * @param props - unified model and translator.
 * @returns Affect-UI 3-column overlap conflict map.
 */
export function AgentOverlapMapView({ model, t }: SwarmViewProps) {
  const stageRef = useRef<HTMLDivElement>(null)
  const leftRefs = useRef<Map<string, HTMLElement>>(new Map())
  const rightRefs = useRef<Map<string, HTMLElement>>(new Map())
  const scopeRefs = useRef<Map<string, HTMLElement>>(new Map())
  const [svgStage, setSvgStage] = useState<MeasuredHorizontalStage | null>(null)

  const bindLeftRef = useCallback((id: string) => (el: HTMLElement | null) => {
    if (el === null) leftRefs.current.delete(id)
    else leftRefs.current.set(id, el)
  }, [])
  const bindRightRef = useCallback((id: string) => (el: HTMLElement | null) => {
    if (el === null) rightRefs.current.delete(id)
    else rightRefs.current.set(id, el)
  }, [])
  const bindScopeRef = useCallback((scope: string) => (el: HTMLElement | null) => {
    if (el === null) scopeRefs.current.delete(scope)
    else scopeRefs.current.set(scope, el)
  }, [])

  const { leftAgents, rightAgents, sortedScopes, involvedAgentIds } = useMemo(() => {
    const half = Math.ceil(model.agents.length / 2)
    const left = model.agents.slice(0, half)
    const right = model.agents.slice(half)
    const scopes = [...model.scopeMatrix].toSorted((a, b) => Number(b.conflict) - Number(a.conflict))
    const involved = new Set<string>()
    for (const entry of scopes) {
      for (const owner of entry.owners) {
        const resolved = resolveAgent(model, owner)
        if (resolved !== undefined) involved.add(resolved.id)
      }
    }
    return { leftAgents: left, rightAgents: right, sortedScopes: scopes, involvedAgentIds: involved }
  }, [model])

  const measureKey = [
    leftAgents.map(a => a.id).join(','),
    rightAgents.map(a => a.id).join(','),
    sortedScopes.map(s => `${s.scope}:${s.conflict}:${s.owners.join('|')}`).join(','),
  ].join('::')

  useLayoutEffect(() => {
    const stage = stageRef.current
    if (stage === null || sortedScopes.length === 0) {
      setSvgStage(prev => (prev === null ? prev : null))
      return
    }

    const measure = (): void => {
      const stageRect = stage.getBoundingClientRect()
      if (stageRect.width <= 0 || stageRect.height <= 0) {
        setSvgStage(prev => (prev === null ? prev : null))
        return
      }

      const rel = (el: HTMLElement) => {
        const r = el.getBoundingClientRect()
        return {
          left: r.left - stageRect.left,
          right: r.right - stageRect.left,
          midY: r.top - stageRect.top + r.height / 2,
        }
      }

      // Single batched read pass from ref maps — eliminates querySelectorAll reflow loops.
      const leftRects = new Map<string, ReturnType<typeof rel>>()
      for (const [id, el] of leftRefs.current) leftRects.set(id, rel(el))
      const rightRects = new Map<string, ReturnType<typeof rel>>()
      for (const [id, el] of rightRefs.current) rightRects.set(id, rel(el))
      const scopeRects = new Map<string, ReturnType<typeof rel>>()
      for (const [scope, el] of scopeRefs.current) scopeRects.set(scope, rel(el))

      const edges: MeasuredHorizontalEdge[] = []
      for (const entry of sortedScopes) {
        const scopeRect = scopeRects.get(entry.scope)
        if (scopeRect === undefined) continue
        const stroke = entry.conflict
          ? 'var(--aui-red)'
          : entry.owners.length > 1
            ? 'var(--aui-blue)'
            : 'var(--aui-green)'
        const ownerIds = new Set(
          entry.owners
            .map(owner => resolveAgent(model, owner)?.id)
            .filter((id): id is NonNullable<typeof id> => id !== undefined),
        )

        const matchingLeft = leftAgents.filter(agent => ownerIds.has(agent.id))
        for (const agent of matchingLeft) {
          const r = leftRects.get(agent.id)
          if (r !== undefined && r.right < scopeRect.left - 4) {
            edges.push({
              key: `L:${agent.id}->${entry.scope}`,
              d: horizontalCurve(r.right, r.midY, scopeRect.left, scopeRect.midY),
              stroke,
              opacity: 0.72,
              ownerId: agent.id,
              scope: entry.scope,
            })
          }
        }

        const matchingRight = rightAgents.filter(agent => ownerIds.has(agent.id))
        for (const agent of matchingRight) {
          const r = rightRects.get(agent.id)
          if (r !== undefined && r.left > scopeRect.right + 4) {
            edges.push({
              key: `R:${entry.scope}->${agent.id}`,
              d: horizontalCurve(scopeRect.right, scopeRect.midY, r.left, r.midY),
              stroke,
              opacity: 0.72,
              ownerId: agent.id,
              scope: entry.scope,
            })
          }
        }
      }

      const nextStage: MeasuredHorizontalStage = { width: stageRect.width, height: stageRect.height, edges }
      setSvgStage(prev => (sameHorizontalStage(prev, nextStage) ? prev : nextStage))
    }

    return observeStageResize(stage, measure)
  }, [measureKey])

  const renderOverlapAgentColumn = (agents: readonly SwarmAgentNode[], side: 'left' | 'right') => (
    <div className={css.overlapCol}>
      {agents.map((agent) => {
        const involved = involvedAgentIds.has(agent.id)
        const sideAttr = side === 'left' ? { 'data-overlap-left': agent.id } : { 'data-overlap-right': agent.id }
        return (
          <div
            key={agent.id}
            ref={side === 'left' ? bindLeftRef(agent.id) : bindRightRef(agent.id)}
            {...sideAttr}
            data-overlap-involved={involved ? 'true' : 'false'}
            className={involved ? css.graphPillNode : `${css.graphPillNode} ${css.overlapAgentDim}`}
          >
            <lab.AgentAvatar agentId={agent.avatarSeed} name={agent.displayName} size={22} live={agent.status === 'running'} presence={false} />
            <span className={css.trunc}>{agent.displayName}</span>
          </div>
        )
      })}
    </div>
  )

  return (
    <div className={css.auiTray} data-swarm-view="overlap">
      <div className={css.auiCard}>
        <div className={css.flameHeader}>
          <span className={model.conflictCount > 0 ? `${css.pill} ${css.pillRed}` : `${css.pill} ${css.pillGreen}`}>
            {model.conflictCount > 0
              ? t('overlap.conflictSummary', { count: String(model.conflictCount) })
              : t('overlap.cleanSummary')}
          </span>
          <span className={css.muted}>{t('overlap.centerTitle')}</span>
        </div>

        {sortedScopes.length === 0 ? (
          <div className={css.emptyNotice}>{t('overlap.empty')}</div>
        ) : (
          <div ref={stageRef} className={css.overlapThreeCol}>
            {svgStage !== null && svgStage.edges.length > 0 && (
              <svg
                width={svgStage.width}
                height={svgStage.height}
                viewBox={`0 0 ${svgStage.width} ${svgStage.height}`}
                className={css.graphBgSvg}
                aria-hidden="true"
              >
                {svgStage.edges.map(edge => (
                  <path
                    key={edge.key}
                    data-edge-owner={edge.ownerId}
                    data-edge-scope={edge.scope}
                    d={edge.d}
                    fill="none"
                    stroke={edge.stroke}
                    strokeWidth="1.25"
                    opacity={edge.opacity}
                  />
                ))}
              </svg>
            )}

            {renderOverlapAgentColumn(leftAgents, 'left')}

            <div className={css.overlapCol}>
              {sortedScopes.map((entry) => {
                const isShared = entry.owners.length > 1
                const badgeClass = entry.conflict
                  ? `${css.pill} ${css.pillRed}`
                  : isShared
                    ? `${css.pill} ${css.pillBlue}`
                    : `${css.pill} ${css.pillGreen}`
                const badgeKey: TeamKey = entry.conflict
                  ? 'overlap.conflict'
                  : isShared
                    ? 'overlap.shared'
                    : 'overlap.exclusive'
                return (
                  <div
                    key={entry.scope}
                    ref={bindScopeRef(entry.scope)}
                    data-overlap-scope={entry.scope}
                    data-overlap-ownership={isShared ? 'shared' : 'single'}
                    className={css.memoryCard}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                      <span className={`${css.mono} ${css.trunc}`}>{entry.scope}</span>
                      <span className={badgeClass}>
                        {t(badgeKey)}
                      </span>
                    </div>
                    <span className={css.muted}>
                      {entry.owners.map(owner => resolveAgent(model, owner)?.displayName ?? owner).join(' · ')}
                    </span>
                  </div>
                )
              })}
            </div>

            {renderOverlapAgentColumn(rightAgents, 'right')}
          </div>
        )}
      </div>
      <div className={css.auiFoot}>
        <span>{t('view.overlap')}</span>
        <span className={css.mono}>{t('common.scopesCount', { count: String(sortedScopes.length) })} · {model.conflictCount} {t('kpi.conflicts')}</span>
      </div>
    </div>
  )
}

function deriveTaskProgressPct(
  model: SwarmViewModel,
  task: TeamTaskView,
  completedTaskCount: number,
  spansByAgentId: ReadonlyMap<string, readonly SwarmSpanSnapshot[]>,
  handoffByTaskId: ReadonlyMap<string, SwarmHandoffSnapshot>,
): number {
  const owner = task.ownerName === undefined ? undefined : resolveAgent(model, task.ownerName)
  if (owner !== undefined) {
    const ownerSpans = spansByAgentId.get(owner.id) ?? []
    if (ownerSpans.length > 1) {
      let doneSpans = 0
      for (const span of ownerSpans) {
        if (span.status !== 'running') doneSpans += 1
      }
      if (doneSpans > 0) {
        return Math.min(95, Math.max(10, Math.round((doneSpans / ownerSpans.length) * 100)))
      }
    }
    const matchingHandoff = handoffByTaskId.get(task.id)
    if (matchingHandoff !== undefined && matchingHandoff.packet.tokenBudget > 0 && owner.tokenIn + owner.tokenOut > 0) {
      return Math.min(95, Math.max(8, Math.round(((owner.tokenIn + owner.tokenOut) / matchingHandoff.packet.tokenBudget) * 100)))
    }
    if (ownerSpans.length > 0) {
      const elapsed = ownerSpans.reduce((sum, span) => {
        const delta = span.endMs !== undefined && span.endMs >= span.startMs
          ? span.endMs - span.startMs
          : (span.durationMs ?? 0)
        return sum + delta
      }, 0)
      if (elapsed > 0) {
        return Math.min(95, Math.max(8, Math.round((elapsed / Math.max(1, model.timeBounds.spanMs)) * 100)))
      }
    }
  }
  return Math.min(95, Math.max(5, Math.round((completedTaskCount / Math.max(1, model.tasks.length)) * 100)))
}

function QueueColumn({
  columnKey,
  title,
  items,
  accent,
  showProgress,
  model,
  doneCount,
  spansByAgentId,
  handoffByTaskId,
  t,
}: {
  readonly columnKey: 'queued' | 'running' | 'completed'
  readonly title: string
  readonly items: readonly TeamTaskView[]
  readonly accent: string
  readonly showProgress: boolean
  readonly model: SwarmViewModel
  readonly doneCount: number
  readonly spansByAgentId: ReadonlyMap<string, readonly SwarmSpanSnapshot[]>
  readonly handoffByTaskId: ReadonlyMap<string, SwarmHandoffSnapshot>
  readonly t: TranslateNS<typeof NS>
}) {
  const virtual = useVirtualWindow({
    count: items.length,
    itemHeight: 84,
    overscan: 6,
    maxViewportHeight: 460,
    threshold: 40,
  })
  const visibleItems = items.slice(virtual.startIndex, virtual.endIndex)
  return (
    <section className={css.auiTray} data-queue-column={columnKey} data-virtualized={virtual.virtualized ? 'true' : undefined}>
      <div className={css.auiCard}>
        <div className={css.flameHeader}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 600 }}>
            <span className={css.statusDot} style={{ background: accent }} />
            {title}
          </span>
          <span className={css.mono}>{items.length}</span>
        </div>
        <div
          ref={virtual.containerRef}
          onScroll={virtual.onScroll}
          style={virtual.containerStyle}
          className={css.queueList}
        >
          {items.length === 0 && <span className={css.muted}>{t('queue.emptyColumn')}</span>}
          {virtual.topSpacerHeight > 0 && <div style={{ height: `${virtual.topSpacerHeight}px` }} aria-hidden="true" />}
          {visibleItems.map((task) => {
            const pct = showProgress ? deriveTaskProgressPct(model, task, doneCount, spansByAgentId, handoffByTaskId) : 0
            return (
              <div key={task.id} className={css.queueTaskCard}>
                <strong style={{ fontSize: 12 }}>{task.subject}</strong>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                  <span className={`${css.pill} ${css.mono}`}>{task.id}</span>
                  {task.ownerName !== undefined && (
                    <span className={css.pill}>{resolveAgent(model, task.ownerName)?.displayName ?? task.ownerName}</span>
                  )}
                  {task.blockedBy.length > 0 && (
                    <span className={`${css.pill} ${css.pillAmber}`}>{t('blockedBy')}: {task.blockedBy.join(', ')}</span>
                  )}
                </div>
                {showProgress && (
                  <div className={css.meterTrack}>
                    <div className={css.meterFill} data-task-progress={pct} style={{ width: `${pct}%` }} />
                  </div>
                )}
              </div>
            )
          })}
          {virtual.bottomSpacerHeight > 0 && <div style={{ height: `${virtual.bottomSpacerHeight}px` }} aria-hidden="true" />}
        </div>
      </div>
    </section>
  )
}

/**
 * View 12: Agent Queue — top mini area-sparkline showing queue depth over time plus
 * 3 Affect-UI tray columns (`Queued` with `blockedBy`, `Worker Slots` with derived progress bars, `Completed / Failed`).
 * @param props - unified model and translator.
 * @returns Affect-UI queue monitor view.
 */
export function AgentQueueView({ model, t }: SwarmViewProps) {
  const swarmEnded = model.sessionEnded || model.orgCounts.activeRuns === 0

  const { queued, running, done, spansByAgentId, handoffByTaskId } = useMemo(() => {
    const q: TeamTaskView[] = []
    const r: TeamTaskView[] = []
    const d: TeamTaskView[] = []
    for (const task of model.tasks) {
      const status = swarmEnded && task.status === 'in_progress' ? 'completed' : task.status
      if (status === 'pending') q.push(task)
      else if (status === 'in_progress') r.push(task)
      else d.push(task)
    }
    const agentKeyToId = new Map<string, string>()
    for (const agent of model.agents) {
      agentKeyToId.set(agent.id, agent.id)
      agentKeyToId.set(agent.name, agent.id)
      agentKeyToId.set(agent.displayName, agent.id)
    }
    const byAgent = new Map<string, SwarmSpanSnapshot[]>()
    for (const span of model.spans) {
      const ownerId = agentKeyToId.get(span.agentId) ?? agentKeyToId.get(span.agentName)
      if (ownerId === undefined) continue
      const list = byAgent.get(ownerId)
      if (list === undefined) byAgent.set(ownerId, [span])
      else list.push(span)
    }
    const byTask = new Map<string, SwarmHandoffSnapshot>()
    for (const ho of model.handoffs) {
      if (ho.taskId !== undefined && !byTask.has(ho.taskId)) byTask.set(ho.taskId, ho)
    }
    return { queued: q, running: r, done: d, spansByAgentId: byAgent, handoffByTaskId: byTask }
  }, [model.tasks, model.agents, model.spans, model.handoffs, swarmEnded])

  const depthPoints = [
    Math.max(1, model.tasks.length),
    Math.max(1, queued.length + running.length),
    Math.max(0, queued.length + Math.ceil(running.length / 2)),
    queued.length,
  ]
  const maxD = Math.max(2, ...depthPoints)
  const polyline = depthPoints
    .map((val, i) => `${(i / Math.max(1, depthPoints.length - 1)) * 180},${32 - (val / maxD) * 26}`)
    .join(' ')

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }} data-swarm-view="queue">
      <div className={css.auiTray}>
        <div className={`${css.auiCard} ${css.queueSparkWrap}`}>
          <div>
            <strong style={{ fontSize: 13 }}>{t('queue.depthTitle')}</strong>
            <div className={css.muted}>{queued.length} {t('queue.blocked')} · {running.length} {t('queue.inProgress')} · {done.length} {t('queue.completed')}</div>
          </div>
          <svg viewBox="0 0 184 36" width="184" height="36" aria-hidden="true">
            <polygon
              points={`0,34 ${polyline} 180,34`}
              fill="color-mix(in srgb, var(--aui-blue) 16%, transparent)"
            />
            <polyline
              points={polyline}
              fill="none"
              stroke="var(--aui-blue)"
              strokeWidth="1.5"
              strokeLinejoin="round"
            />
          </svg>
        </div>
      </div>

      <div className={css.queueColumns}>
        <QueueColumn columnKey="queued" title={t('queue.blocked')} items={queued} accent="var(--aui-amber)" showProgress={false} model={model} doneCount={done.length} spansByAgentId={spansByAgentId} handoffByTaskId={handoffByTaskId} t={t} />
        <QueueColumn columnKey="running" title={t('queue.inProgress')} items={running} accent="var(--aui-blue)" showProgress model={model} doneCount={done.length} spansByAgentId={spansByAgentId} handoffByTaskId={handoffByTaskId} t={t} />
        <QueueColumn columnKey="completed" title={t('queue.completed')} items={done} accent="var(--aui-green)" showProgress={false} model={model} doneCount={done.length} spansByAgentId={spansByAgentId} handoffByTaskId={handoffByTaskId} t={t} />
      </div>
    </div>
  )
}

const MAX_FLAME_BARS_PER_ROW = 80

interface FlameBarEntry {
  readonly span: SwarmSpanSnapshot
  readonly durationMs: number
  readonly groupedCount: number
}

/**
 * View 4: Agent Flame Graph — search bar + zoom breadcrumb (`All › Lead › ...`),
 * crisp 30px stacked icicle bars with soft slate/violet/teal tints, click ANY bar to zoom to 100%,
 * and hover/select telemetry footer.
 * @param props - unified model and translator.
 * @returns Affect-UI zoomable icicle flame graph.
 */
export function AgentFlameGraphView({ model, t }: SwarmViewProps) {
  const [zoomStack, setZoomStack] = useState<readonly string[]>([])
  const [search, setSearch] = useState('')
  const [hoveredId, setHoveredId] = useState<string | null>(null)

  const spanById = useMemo(
    () => new Map<string, SwarmSpanSnapshot>(model.spans.map(span => [span.id, span])),
    [model.spans],
  )

  const zoomedId = zoomStack[zoomStack.length - 1]
  const zoomedSpan = zoomedId === undefined ? undefined : spanById.get(zoomedId)
  const query = search.trim().toLowerCase()

  const { scopedSpans, depthRows, totalDuration } = useMemo(() => {
    const scoped: SwarmSpanSnapshot[] = zoomedSpan === undefined
      ? [...model.spans]
      : model.spans.filter((span) => {
        if (span.id === zoomedSpan.id) return true
        let cursor = span.parentSpanId
        let hops = 0
        while (cursor !== undefined && hops < 64) {
          if (cursor === zoomedSpan.id) return true
          cursor = spanById.get(cursor)?.parentSpanId
          hops += 1
        }
        return false
      })

    let minDepth = Number.POSITIVE_INFINITY
    let maxDepth = Number.NEGATIVE_INFINITY
    let sumDuration = 0
    const byDepth = new Map<number, SwarmSpanSnapshot[]>()
    for (const span of scoped) {
      if (span.depth < minDepth) minDepth = span.depth
      if (span.depth > maxDepth) maxDepth = span.depth
      sumDuration += span.durationMs ?? 1
      const list = byDepth.get(span.depth)
      if (list === undefined) byDepth.set(span.depth, [span])
      else list.push(span)
    }

    const rows: { readonly depth: number; readonly bars: readonly FlameBarEntry[]; readonly rowTotal: number }[] = []
    if (Number.isFinite(minDepth) && Number.isFinite(maxDepth)) {
      for (let depth = minDepth; depth <= maxDepth; depth += 1) {
        const raw = byDepth.get(depth) ?? []
        let rowTotal = 0
        for (const s of raw) rowTotal += s.durationMs ?? 100
        rowTotal = Math.max(1, rowTotal)

        if (raw.length <= MAX_FLAME_BARS_PER_ROW) {
          rows.push({
            depth,
            rowTotal,
            bars: raw.map(span => ({ span, durationMs: span.durationMs ?? 100, groupedCount: 1 })),
          })
          continue
        }

        // Keep top/matching bars and aggregate minor tail spans into bounded summary bars.
        const ranked = [...raw].sort((a, b) => (b.durationMs ?? 100) - (a.durationMs ?? 100))
        const kept = ranked.slice(0, MAX_FLAME_BARS_PER_ROW - 1)
        const tail = ranked.slice(MAX_FLAME_BARS_PER_ROW - 1)
        let tailDuration = 0
        for (const item of tail) tailDuration += item.durationMs ?? 100
        const bars: FlameBarEntry[] = kept.map(span => ({
          span,
          durationMs: span.durationMs ?? 100,
          groupedCount: 1,
        }))
        const headTail = tail[0]
        if (headTail !== undefined) {
          bars.push({ span: headTail, durationMs: tailDuration, groupedCount: tail.length })
        }
        rows.push({ depth, rowTotal, bars })
      }
    }

    return {
      scopedSpans: scoped,
      depthRows: rows,
      totalDuration: Math.max(1, zoomedSpan?.durationMs ?? sumDuration),
    }
  }, [model.spans, zoomedSpan, spanById])

  if (model.spans.length === 0) {
    return (
      <div className={css.auiTray} data-swarm-view="flame">
        <div className={css.auiCard}>
          <div className={css.emptyNotice}>{t('common.noSpans')}</div>
        </div>
      </div>
    )
  }

  const activeSpan = (hoveredId === null ? undefined : spanById.get(hoveredId)) ?? zoomedSpan ?? scopedSpans[0]

  const zoomInto = (span: SwarmSpanSnapshot): void => {
    if (span.id === zoomedId) return
    setZoomStack(prev => [...prev, span.id])
  }

  return (
    <div className={css.auiTray} data-swarm-view="flame">
      <div className={css.auiCard}>
        <div className={css.flameHeader}>
          <div className={css.breadcrumbRow}>
            <button
              type="button"
              className={css.breadcrumbBtn}
              onClick={() => { setZoomStack([]) }}
            >
              {t('flame.all')}
            </button>
            {zoomStack.map((id, idx) => {
              const target = spanById.get(id)
              if (target === undefined) return null
              return (
                <span key={id} className={css.breadcrumbZoomItem}>
                  <span className={css.muted}>›</span>
                  <button
                    type="button"
                    className={`${css.breadcrumbBtn} ${css.breadcrumbZoomBtn}`}
                    title={target.label}
                    onClick={() => { setZoomStack(zoomStack.slice(0, idx + 1)) }}
                  >
                    {target.label}
                  </button>
                </span>
              )
            })}
          </div>

          <input
            type="search"
            className={css.searchInput}
            value={search}
            placeholder={t('flame.searchPlaceholder')}
            aria-label={t('flame.searchPlaceholder')}
            onChange={(event) => { setSearch(event.target.value) }}
          />
        </div>

        <div className={css.flameRows}>
          {depthRows.map(({ depth, bars, rowTotal }) => (
            <div key={depth} className={css.flameRow}>
              {bars.map(({ span, durationMs, groupedCount }) => {
                const share = Math.min(100, Math.max(1, Math.round((durationMs / totalDuration) * 100)))
                const flexWeight = Math.max(0.12, durationMs / rowTotal)
                const matches = query.length === 0
                  || span.label.toLowerCase().includes(query)
                  || span.agentName.toLowerCase().includes(query)
                const barLabel = groupedCount > 1
                  ? t('timeline.clusterLabel', { count: String(groupedCount) })
                  : span.label

                return (
                  <button
                    key={groupedCount > 1 ? `cluster-${depth}-${span.id}` : span.id}
                    type="button"
                    data-flame-bar={span.id}
                    className={matches ? css.flameBar : `${css.flameBar} ${css.flameBarDim}`}
                    style={{
                      flex: flexWeight,
                      ['--bar-c' as string]: FLAME_ACCENT[span.kind],
                    }}
                    onClick={() => { zoomInto(span) }}
                    onMouseEnter={() => { setHoveredId(span.id) }}
                  >
                    <span className={css.trunc}>{barLabel}</span>
                    <span>{share}%</span>
                  </button>
                )
              })}
            </div>
          ))}
        </div>
      </div>

      <div className={css.auiFoot}>
        {activeSpan !== undefined ? (
          <>
            <span className={css.trunc}>
              <strong>{resolveAgent(model, activeSpan.agentName)?.displayName ?? activeSpan.agentName}</strong>
              {' · '}
              <span className={css.mono}>{activeSpan.label}</span>
            </span>
            <span className={css.mono}>
              {t('common.durationMs', { ms: String(activeSpan.durationMs ?? 0) })} · {t('common.tokensInOut', { inTok: String(activeSpan.tokenIn), outTok: String(activeSpan.tokenOut) })}
            </span>
          </>
        ) : (
          <span>{t('common.selectItem')}</span>
        )}
      </div>
    </div>
  )
}
