/**
 * Interactive Zep / Graphiti Temporal Context Graph Canvas with community-colored clusters,
 * Entity Inspector (with auto-synthesized narrative summaries), subtle `asOf` time-travel scrub slider,
 * and built-in conversational "Ask Memory" assistant powered by RRF + MMR + PPR.
 */

import { useEffect, useMemo, useRef, useState } from 'react'
import type { FormEvent, PointerEvent, ReactElement, WheelEvent } from 'react'
import type {
  MemoryExplorerCommunity,
  MemoryExplorerEdge,
  MemoryExplorerEntitySummary,
  MemoryExplorerFact,
  MemoryExplorerPprPath,
  MemoryExplorerTraceResult,
} from '../types.ts'
import type { KnowledgeKey } from './locales.ts'
import type { KnowledgeTranslate } from './QuestionMode.tsx'
import css from './MemoryExplorer.module.css'

/** Props for {@link MemoryGraphView}. */
export interface MemoryGraphViewProps {
  /** Bi-temporal entity-relation edges in the active explorer snapshot. */
  readonly edges: readonly MemoryExplorerEdge[]
  /** Namespace-bound translator for the knowledge locale dictionary. */
  readonly t: KnowledgeTranslate
  /** Optional Zep / Graphiti semantic communities for translucent cluster halos. */
  readonly communities?: readonly MemoryExplorerCommunity[] | undefined
  /** Optional facts for displaying linked evidence in the Entity & Relation Inspector. */
  readonly facts?: readonly MemoryExplorerFact[] | undefined
  /** Auto-synthesized narrative summaries for entities in this Space. */
  readonly entitySummaries?: readonly MemoryExplorerEntitySummary[] | undefined
  /** Optional initially selected entity name (for example clicked from the Memories feed). */
  readonly initialSelectedEntity?: string | undefined
  /** Optional entity names illuminated as seed or activated nodes by Ask Memory / PPR. */
  readonly highlightedEntities?: readonly string[] | undefined
  /** Optional multi-hop PPR activation paths whose traversed edges are highlighted live. */
  readonly highlightedPaths?: readonly MemoryExplorerPprPath[] | undefined
  /** Optional callback executing live RRF + MMR + PPR retrieval for the built-in Ask Memory assistant. */
  readonly onAskMemory?: ((query: string) => Promise<MemoryExplorerTraceResult | undefined>) | undefined
  /** Active Ask Memory result, if already computed by the parent. */
  readonly askResult?: MemoryExplorerTraceResult | undefined
  /** Optional callback to clear the active Ask Memory result and highlights. */
  readonly onClearAsk?: (() => void) | undefined
}

interface PositionedNode {
  readonly id: string
  readonly x: number
  readonly y: number
  readonly communityColorIndex?: number | undefined
}

interface CommunityHalo {
  readonly community: MemoryExplorerCommunity
  readonly cx: number
  readonly cy: number
  readonly rx: number
  readonly ry: number
}

type InspectorTarget =
  | { readonly kind: 'node'; readonly entity: string }
  | { readonly kind: 'edge'; readonly edgeId: string }

const CANVAS_WIDTH = 680
const CANVAS_HEIGHT = 360
const CENTER_X = CANVAS_WIDTH / 2
const CENTER_Y = CANVAS_HEIGHT / 2
const MIN_ZOOM = 0.5
const MAX_ZOOM = 2.5
const ZOOM_STEP = 0.2

const COMMUNITY_HALO_FILLS = [
  '#3b82f6',
  '#10b981',
  '#f59e0b',
  '#8b5cf6',
  '#ec4899',
  '#06b6d4',
] as const

const ENTITY_TYPE_KEYS: Readonly<Record<string, KnowledgeKey>> = {
  person: 'memory.entityType.person',
  agent: 'memory.entityType.agent',
  project: 'memory.entityType.project',
  document: 'memory.entityType.document',
  technology: 'memory.entityType.technology',
  concept: 'memory.entityType.concept',
}

function normalizeKey(name: string): string {
  return name.trim().toLowerCase()
}

function formatShortDate(iso: string): string {
  return iso.length >= 16 ? `${iso.slice(0, 10)} ${iso.slice(11, 16)}` : iso
}

function filterEdgesAtInstant(
  edges: readonly MemoryExplorerEdge[],
  asOfIso: string | undefined,
): readonly MemoryExplorerEdge[] {
  if (asOfIso === undefined) return edges
  const asOfMs = Date.parse(asOfIso)
  if (Number.isNaN(asOfMs)) return edges
  return edges.filter((edge) => {
    const validFromMs = Date.parse(edge.validFrom)
    if (Number.isNaN(validFromMs) || validFromMs > asOfMs) return false
    if (edge.validTo !== undefined) {
      const validToMs = Date.parse(edge.validTo)
      if (!Number.isNaN(validToMs) && validToMs <= asOfMs) return false
    }
    if (edge.invalidatedAt !== undefined) {
      const invalidatedMs = Date.parse(edge.invalidatedAt)
      if (!Number.isNaN(invalidatedMs) && invalidatedMs <= asOfMs) return false
    }
    return true
  })
}

function deriveFallbackCommunities(
  edges: readonly MemoryExplorerEdge[],
  t: KnowledgeTranslate,
): readonly MemoryExplorerCommunity[] {
  const active = edges.filter(edge => edge.invalidatedAt === undefined && edge.supersededByEdgeId === undefined)
  const sourceEdges = active.length > 0 ? active : edges
  const adj = new Map<string, Set<string>>()
  const display = new Map<string, string>()
  for (const edge of sourceEdges) {
    const a = normalizeKey(edge.sourceEntity)
    const b = normalizeKey(edge.targetEntity)
    if (a === '' || b === '' || a === b) continue
    if (!display.has(a)) display.set(a, edge.sourceEntity)
    if (!display.has(b)) display.set(b, edge.targetEntity)
    const aSet = adj.get(a) ?? new Set<string>()
    aSet.add(b)
    adj.set(a, aSet)
    const bSet = adj.get(b) ?? new Set<string>()
    bSet.add(a)
    adj.set(b, bSet)
  }
  const visited = new Set<string>()
  const communities: MemoryExplorerCommunity[] = []
  let idx = 0
  for (const key of [...display.keys()].sort()) {
    if (visited.has(key)) continue
    const members: string[] = []
    const queue = [key]
    visited.add(key)
    while (queue.length > 0) {
      const cur = queue.shift()
      if (cur === undefined) break
      members.push(cur)
      for (const next of [...(adj.get(cur) ?? [])].sort()) {
        if (!visited.has(next)) {
          visited.add(next)
          queue.push(next)
        }
      }
    }
    const memberEntities = members.map(m => display.get(m) ?? m)
    const memberSet = new Set(members)
    const activeEdgeCount = active.filter(
      e => memberSet.has(normalizeKey(e.sourceEntity)) && memberSet.has(normalizeKey(e.targetEntity)),
    ).length
    const head = memberEntities[0] ?? 'Cluster'
    const second = memberEntities[1]
    communities.push({
      id: `comm-${idx + 1}`,
      label: second === undefined ? head : `${head} · ${second}`,
      summary: t('memory.graph.communitySummary', {
        count: memberEntities.length,
        members: memberEntities.slice(0, 4).join(', '),
        edges: activeEdgeCount,
      }),
      colorIndex: idx % COMMUNITY_HALO_FILLS.length,
      memberEntities,
      factCount: activeEdgeCount,
      activeEdgeCount,
    })
    idx += 1
  }
  return communities
}

function layoutNodes(
  edges: readonly MemoryExplorerEdge[],
  communities: readonly MemoryExplorerCommunity[],
): ReadonlyMap<string, PositionedNode> {
  const names: string[] = []
  const seen = new Set<string>()
  for (const edge of edges) {
    if (!seen.has(edge.sourceEntity)) {
      seen.add(edge.sourceEntity)
      names.push(edge.sourceEntity)
    }
    if (!seen.has(edge.targetEntity)) {
      seen.add(edge.targetEntity)
      names.push(edge.targetEntity)
    }
  }
  const map = new Map<string, PositionedNode>()
  const count = names.length
  if (count === 0) return map
  if (count === 1 && names[0] !== undefined) {
    map.set(names[0], { id: names[0], x: CENTER_X, y: CENTER_Y })
    return map
  }

  const communityOfKey = new Map<string, { readonly index: number; readonly colorIndex: number }>()
  communities.forEach((community, index) => {
    for (const member of community.memberEntities) {
      const k = normalizeKey(member)
      if (!communityOfKey.has(k)) communityOfKey.set(k, { index, colorIndex: community.colorIndex })
    }
  })

  const buckets = new Map<number, string[]>()
  for (const name of names) {
    const info = communityOfKey.get(normalizeKey(name))
    const bucketKey = info?.index ?? -1
    const list = buckets.get(bucketKey) ?? []
    list.push(name)
    buckets.set(bucketKey, list)
  }

  const bucketEntries = [...buckets.entries()].sort(([a], [b]) => a - b)
  if (bucketEntries.length <= 1) {
    const rx = Math.min(235, 115 + count * 16)
    const ry = Math.min(125, 72 + count * 8)
    names.forEach((name, index) => {
      const angle = (2 * Math.PI * index) / count - Math.PI / 2
      const info = communityOfKey.get(normalizeKey(name))
      map.set(name, {
        id: name,
        x: Math.round(CENTER_X + rx * Math.cos(angle)),
        y: Math.round(CENTER_Y + ry * Math.sin(angle)),
        ...(info === undefined ? {} : { communityColorIndex: info.colorIndex }),
      })
    })
    return map
  }

  const clusterCount = bucketEntries.length
  const macroRx = Math.min(210, 120 + clusterCount * 22)
  const macroRy = Math.min(104, 66 + clusterCount * 10)
  bucketEntries.forEach(([, members], cIdx) => {
    const clusterAngle = (2 * Math.PI * cIdx) / clusterCount - Math.PI / 2
    const cx = CENTER_X + macroRx * Math.cos(clusterAngle)
    const cy = CENTER_Y + macroRy * Math.sin(clusterAngle)
    const localR = members.length === 1 ? 0 : Math.min(74, 34 + members.length * 8)
    members.forEach((name, mIdx) => {
      const angle = (2 * Math.PI * mIdx) / Math.max(1, members.length) - Math.PI / 2
      const info = communityOfKey.get(normalizeKey(name))
      map.set(name, {
        id: name,
        x: Math.round(cx + localR * Math.cos(angle)),
        y: Math.round(cy + localR * Math.sin(angle)),
        ...(info === undefined ? {} : { communityColorIndex: info.colorIndex }),
      })
    })
  })
  return map
}

function buildCommunityHalos(
  communities: readonly MemoryExplorerCommunity[],
  nodes: ReadonlyMap<string, PositionedNode>,
): readonly CommunityHalo[] {
  const halos: CommunityHalo[] = []
  for (const community of communities) {
    const memberSet = new Set(community.memberEntities.map(normalizeKey))
    const coords: PositionedNode[] = []
    for (const node of nodes.values()) {
      if (memberSet.has(normalizeKey(node.id))) coords.push(node)
    }
    if (coords.length === 0) continue
    let minX = Number.POSITIVE_INFINITY
    let maxX = Number.NEGATIVE_INFINITY
    let minY = Number.POSITIVE_INFINITY
    let maxY = Number.NEGATIVE_INFINITY
    for (const pt of coords) {
      if (pt.x < minX) minX = pt.x
      if (pt.x > maxX) maxX = pt.x
      if (pt.y < minY) minY = pt.y
      if (pt.y > maxY) maxY = pt.y
    }
    const cx = Math.round((minX + maxX) / 2)
    const cy = Math.round((minY + maxY) / 2)
    const rx = Math.max(54, Math.round((maxX - minX) / 2) + 42)
    const ry = Math.max(42, Math.round((maxY - minY) / 2) + 34)
    halos.push({ community, cx, cy, rx, ry })
  }
  return halos
}

/**
 * Render the Zep Temporal Context Graph Canvas paired with a right-hand side panel containing
 * the conversational "Ask Memory" assistant and the Entity Inspector.
 * @param props - bi-temporal graph edges, communities, facts, entity summaries, and Ask Memory handler.
 * @returns the Knowledge Graph & Entities workspace view.
 */
export function MemoryGraphView({
  edges,
  t,
  communities,
  facts,
  entitySummaries,
  initialSelectedEntity,
  highlightedEntities,
  highlightedPaths,
  onAskMemory,
  askResult,
  onClearAsk,
}: MemoryGraphViewProps): ReactElement {
  const [includeHistory, setIncludeHistory] = useState(true)
  const [focusedEntity, setFocusedEntity] = useState<string | undefined>(undefined)
  const [selected, setSelected] = useState<InspectorTarget | undefined>(
    initialSelectedEntity !== undefined ? { kind: 'node', entity: initialSelectedEntity } : undefined,
  )
  const [zoom, setZoom] = useState(1)
  const [pan, setPan] = useState<{ readonly x: number; readonly y: number }>({ x: 0, y: 0 })
  const [asOfIndex, setAsOfIndex] = useState<number | undefined>(undefined)
  const [askInput, setAskInput] = useState('')
  const [asking, setAsking] = useState(false)

  const dragOrigin = useRef<{ readonly x: number; readonly y: number; readonly panX: number; readonly panY: number } | undefined>(undefined)

  useEffect(() => {
    if (initialSelectedEntity !== undefined) {
      setSelected({ kind: 'node', entity: initialSelectedEntity })
    }
  }, [initialSelectedEntity])

  const timelinePoints = useMemo(() => {
    const stamps = new Set<string>()
    for (const edge of edges) {
      stamps.add(edge.validFrom)
      if (edge.validTo !== undefined) stamps.add(edge.validTo)
      if (edge.invalidatedAt !== undefined) stamps.add(edge.invalidatedAt)
    }
    return [...stamps].sort((a, b) => Date.parse(a) - Date.parse(b))
  }, [edges])

  const hasTemporalHistory = timelinePoints.length > 1
  const liveIndex = timelinePoints.length
  const effectiveIndex = asOfIndex === undefined || asOfIndex > liveIndex ? liveIndex : Math.max(0, asOfIndex)
  const activeAsOf = effectiveIndex < liveIndex ? timelinePoints[effectiveIndex] : undefined

  const highlightedNodeKeys = useMemo(() => {
    const keys = new Set<string>()
    for (const entity of highlightedEntities ?? []) keys.add(normalizeKey(entity))
    for (const seed of askResult?.seedEntities ?? []) keys.add(normalizeKey(seed))
    for (const path of highlightedPaths ?? []) {
      for (const entity of path.entities) keys.add(normalizeKey(entity))
    }
    for (const path of askResult?.pprPaths ?? []) {
      for (const entity of path.entities) keys.add(normalizeKey(entity))
    }
    return keys
  }, [highlightedEntities, highlightedPaths, askResult])

  const highlightedEdgePairs = useMemo(() => {
    const pairs = new Set<string>()
    const allPaths = [...(highlightedPaths ?? []), ...(askResult?.pprPaths ?? [])]
    for (const path of allPaths) {
      for (let i = 0; i < path.entities.length - 1; i += 1) {
        const a = path.entities[i]
        const b = path.entities[i + 1]
        if (a !== undefined && b !== undefined) {
          const ka = normalizeKey(a)
          const kb = normalizeKey(b)
          pairs.add(`${ka}|${kb}`)
          pairs.add(`${kb}|${ka}`)
        }
      }
    }
    return pairs
  }, [highlightedPaths, askResult])

  const visibleEdges = useMemo(() => {
    const temporal = activeAsOf !== undefined
      ? filterEdgesAtInstant(edges, activeAsOf)
      : edges.filter((edge) => {
        const isSuperseded = edge.invalidatedAt !== undefined || edge.supersededByEdgeId !== undefined
        return includeHistory || !isSuperseded
      })
    if (focusedEntity === undefined) return temporal
    const focusedKey = normalizeKey(focusedEntity)
    return temporal.filter(edge => normalizeKey(edge.sourceEntity) === focusedKey || normalizeKey(edge.targetEntity) === focusedKey)
  }, [edges, activeAsOf, includeHistory, focusedEntity])

  const effectiveCommunities = useMemo(
    () => (communities !== undefined && communities.length > 0 ? communities : deriveFallbackCommunities(visibleEdges, t)),
    [communities, visibleEdges, t],
  )

  const nodes = useMemo(() => layoutNodes(visibleEdges, effectiveCommunities), [visibleEdges, effectiveCommunities])
  const nodeList = useMemo(() => [...nodes.values()], [nodes])
  const halos = useMemo(() => buildCommunityHalos(effectiveCommunities, nodes), [effectiveCommunities, nodes])

  const summaryByEntityKey = useMemo(() => {
    const map = new Map<string, MemoryExplorerEntitySummary>()
    for (const entry of entitySummaries ?? []) {
      map.set(normalizeKey(entry.entityName), entry)
    }
    return map
  }, [entitySummaries])

  const directoryEntities = useMemo((): readonly MemoryExplorerEntitySummary[] => {
    if (entitySummaries !== undefined && entitySummaries.length > 0) return entitySummaries
    const counts = new Map<string, { name: string; count: number; latest: string; note: string }>()
    for (const fact of facts ?? []) {
      for (const ent of fact.entities) {
        const key = normalizeKey(ent)
        if (key.length < 2) continue
        const cur = counts.get(key) ?? { name: ent, count: 0, latest: fact.validFrom, note: fact.statement }
        cur.count += 1
        counts.set(key, cur)
      }
    }
    return [...counts.values()]
      .sort((a, b) => b.count - a.count)
      .slice(0, 24)
      .map(item => ({
        entityName: item.name,
        entityType: 'concept',
        summary: item.note,
        mentionCount: item.count,
        updatedAt: item.latest,
      }))
  }, [entitySummaries, facts])

  const clampZoom = (next: number): number => Math.round(Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, next)) * 100) / 100

  const handleWheel = (event: WheelEvent<HTMLDivElement>): void => {
    if (event.deltaY === 0) return
    const delta = event.deltaY < 0 ? ZOOM_STEP : -ZOOM_STEP
    setZoom(prev => clampZoom(prev + delta))
  }

  const handlePointerDown = (event: PointerEvent<SVGSVGElement>): void => {
    if ((event.target as Element | null)?.closest('[data-graph-interactive="true"]') !== null) return
    dragOrigin.current = { x: event.clientX, y: event.clientY, panX: pan.x, panY: pan.y }
  }

  const handlePointerMove = (event: PointerEvent<SVGSVGElement>): void => {
    const origin = dragOrigin.current
    if (origin === undefined) return
    setPan({
      x: Math.round(origin.panX + (event.clientX - origin.x)),
      y: Math.round(origin.panY + (event.clientY - origin.y)),
    })
  }

  const handlePointerUp = (): void => {
    dragOrigin.current = undefined
  }

  const handleAskSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    const query = askInput.trim()
    if (query.length === 0 || onAskMemory === undefined || asking) return
    setAsking(true)
    try {
      await onAskMemory(query)
    } finally {
      setAsking(false)
    }
  }

  const inspectedEdge = selected?.kind === 'edge'
    ? edges.find(edge => edge.id === selected.edgeId)
    : undefined

  const inspectedNode = selected?.kind === 'node' ? selected.entity : undefined
  const inspectedNodeSummary = inspectedNode !== undefined ? summaryByEntityKey.get(normalizeKey(inspectedNode)) : undefined

  const inspectedNodeCommunity = useMemo(() => {
    if (inspectedNode === undefined) return undefined
    const targetKey = normalizeKey(inspectedNode)
    return effectiveCommunities.find(c => c.memberEntities.some(m => normalizeKey(m) === targetKey))
  }, [inspectedNode, effectiveCommunities])

  const inspectedFacts = useMemo(() => {
    const sourceFacts = facts ?? []
    if (inspectedEdge !== undefined) {
      if (inspectedEdge.factId !== undefined) {
        const direct = sourceFacts.filter(f => f.id === inspectedEdge.factId)
        if (direct.length > 0) return direct
      }
      const srcKey = normalizeKey(inspectedEdge.sourceEntity)
      const dstKey = normalizeKey(inspectedEdge.targetEntity)
      return sourceFacts.filter(f => f.entities.some(e => normalizeKey(e) === srcKey || normalizeKey(e) === dstKey))
    }
    if (inspectedNode !== undefined) {
      const nodeKey = normalizeKey(inspectedNode)
      return sourceFacts.filter(
        f => f.entities.some(e => normalizeKey(e) === nodeKey) || f.statement.toLowerCase().includes(nodeKey),
      )
    }
    return []
  }, [facts, inspectedEdge, inspectedNode])

  const activeNeighborKeys = useMemo(() => {
    if (inspectedNode === undefined) return undefined
    const nodeKey = normalizeKey(inspectedNode)
    const set = new Set<string>([nodeKey])
    for (const edge of visibleEdges) {
      const s = normalizeKey(edge.sourceEntity)
      const dst = normalizeKey(edge.targetEntity)
      if (s === nodeKey) set.add(dst)
      if (dst === nodeKey) set.add(s)
    }
    return set
  }, [inspectedNode, visibleEdges])

  return (
    <div className={css.graphLayout}>
      <div className={css.graphMain}>
        {edges.length === 0 ? (
          <div className={css.emptyCard}>
            <p className={css.empty}>{t('memory.graph.empty')}</p>
          </div>
        ) : (
          <>
            <div className={css.graphToolbar}>
              <div className={css.badges}>
                <button
                  type="button"
                  className={`${css.scopePill} ${!includeHistory && activeAsOf === undefined ? css.scopePillActive : ''}`}
                  onClick={() => {
                    setAsOfIndex(undefined)
                    setIncludeHistory(false)
                  }}
                >
                  {t('memory.graph.activeOnly')}
                </button>
                <button
                  type="button"
                  className={`${css.scopePill} ${includeHistory && activeAsOf === undefined ? css.scopePillActive : ''}`}
                  onClick={() => {
                    setAsOfIndex(undefined)
                    setIncludeHistory(true)
                  }}
                >
                  {t('memory.graph.includeHistory')}
                </button>
                {focusedEntity !== undefined && (
                  <button
                    type="button"
                    className={css.actionBtn}
                    onClick={() => { setFocusedEntity(undefined) }}
                  >
                    {t('memory.graph.clearFocus')}
                  </button>
                )}
              </div>
              <div className={css.badges}>
                <button
                  type="button"
                  className={css.actionBtn}
                  aria-label={t('memory.graph.zoomOut')}
                  data-graph-zoom-out="true"
                  onClick={() => { setZoom(prev => clampZoom(prev - ZOOM_STEP)) }}
                >
                  −
                </button>
                <span className={css.pill} data-graph-zoom-level="true">{`${Math.round(zoom * 100)}%`}</span>
                <button
                  type="button"
                  className={css.actionBtn}
                  aria-label={t('memory.graph.zoomIn')}
                  data-graph-zoom-in="true"
                  onClick={() => { setZoom(prev => clampZoom(prev + ZOOM_STEP)) }}
                >
                  +
                </button>
                <button
                  type="button"
                  className={css.actionBtn}
                  data-graph-zoom-reset="true"
                  onClick={() => {
                    setZoom(1)
                    setPan({ x: 0, y: 0 })
                  }}
                >
                  {t('memory.graph.zoomReset')}
                </button>
                <span className={css.metaRow}>
                  {t('memory.graph.nodeCount', { nodes: nodeList.length, edges: visibleEdges.length })}
                </span>
              </div>
            </div>

            {effectiveCommunities.length > 0 && (
              <div className={css.badges} data-graph-communities="true">
                <span className={css.fieldLabel}>{t('memory.graph.communitiesHeading', { count: effectiveCommunities.length })}</span>
                {effectiveCommunities.slice(0, 8).map((community) => {
                  const swatch = COMMUNITY_HALO_FILLS[community.colorIndex % COMMUNITY_HALO_FILLS.length] ?? '#3b82f6'
                  return (
                    <span key={community.id} className={css.pill} data-community-chip={community.id}>
                      <span className={css.communityDot} style={{ backgroundColor: swatch }} aria-hidden="true" />
                      {community.label}
                    </span>
                  )
                })}
              </div>
            )}

            <div className={css.graphCanvasWrap} onWheel={handleWheel}>
              <svg
                className={css.graphSvg}
                viewBox={`0 0 ${CANVAS_WIDTH} ${CANVAS_HEIGHT}`}
                role="img"
                aria-label={t('memory.aria.graph')}
                onPointerDown={handlePointerDown}
                onPointerMove={handlePointerMove}
                onPointerUp={handlePointerUp}
                onPointerLeave={handlePointerUp}
              >
                <defs>
                  <marker id="mem-arrow-active" viewBox="0 0 10 10" refX="20" refY="5" markerWidth="6" markerHeight="6" orient="auto">
                    <path d="M 0 1 L 10 5 L 0 9 z" fill="currentColor" />
                  </marker>
                </defs>
                <g transform={`translate(${pan.x} ${pan.y}) scale(${zoom})`} data-graph-viewport="true">
                  {halos.map(({ community, cx, cy, rx, ry }) => {
                    const fill = COMMUNITY_HALO_FILLS[community.colorIndex % COMMUNITY_HALO_FILLS.length] ?? '#3b82f6'
                    return (
                      <g key={community.id} data-community-halo={community.id}>
                        <ellipse
                          cx={cx}
                          cy={cy}
                          rx={rx}
                          ry={ry}
                          fill={fill}
                          fillOpacity={0.11}
                          stroke={fill}
                          strokeOpacity={0.38}
                          strokeWidth={1.2}
                          strokeDasharray="5 4"
                        />
                        <text x={cx} y={cy - ry + 14} textAnchor="middle" className={css.communityHaloLabel}>
                          {community.label}
                        </text>
                      </g>
                    )
                  })}

                  {visibleEdges.map((edge, idx) => {
                    const source = nodes.get(edge.sourceEntity)
                    const target = nodes.get(edge.targetEntity)
                    if (source === undefined || target === undefined) return null
                    const isSuperseded = activeAsOf === undefined
                      && (edge.invalidatedAt !== undefined || edge.supersededByEdgeId !== undefined)
                    const isHighlighted = !isSuperseded
                      && highlightedEdgePairs.has(`${normalizeKey(edge.sourceEntity)}|${normalizeKey(edge.targetEntity)}`)
                    const isSelected = selected?.kind === 'edge' && selected.edgeId === edge.id
                    const isNeighborEdge = activeNeighborKeys !== undefined
                      && activeNeighborKeys.has(normalizeKey(edge.sourceEntity))
                      && activeNeighborKeys.has(normalizeKey(edge.targetEntity))
                    const dimmed = activeNeighborKeys !== undefined && !isNeighborEdge && !isHighlighted
                    const offset = ((idx % 3) - 1) * 14
                    const midX = (source.x + target.x) / 2
                    const midY = (source.y + target.y) / 2 + offset
                    const path = `M ${source.x} ${source.y} Q ${midX} ${midY} ${target.x} ${target.y}`
                    return (
                      <g
                        key={edge.id}
                        className={css.graphNode}
                        opacity={dimmed ? 0.25 : 1}
                        data-graph-interactive="true"
                        data-edge-id={edge.id}
                        data-edge-status={isSuperseded ? 'superseded' : 'active'}
                        data-edge-highlighted={isHighlighted ? 'true' : undefined}
                        onClick={() => { setSelected({ kind: 'edge', edgeId: edge.id }) }}
                      >
                        <path
                          d={path}
                          className={isSuperseded
                            ? css.graphEdgeSuperseded
                            : (isHighlighted || isSelected || isNeighborEdge)
                              ? css.graphEdgeHighlighted
                              : css.graphEdgeActive}
                          markerEnd="url(#mem-arrow-active)"
                        />
                        <text x={midX} y={midY - 4} textAnchor="middle" className={css.graphEdgeLabel}>
                          {edge.relation}
                        </text>
                      </g>
                    )
                  })}

                  {nodeList.map((node) => {
                    const focused = focusedEntity === node.id
                    const isSelected = selected?.kind === 'node' && normalizeKey(selected.entity) === normalizeKey(node.id)
                    const highlighted = highlightedNodeKeys.has(normalizeKey(node.id))
                    const dimmed = activeNeighborKeys !== undefined
                      && !activeNeighborKeys.has(normalizeKey(node.id))
                      && !highlighted
                    const ringColor = node.communityColorIndex !== undefined
                      ? COMMUNITY_HALO_FILLS[node.communityColorIndex % COMMUNITY_HALO_FILLS.length]
                      : undefined
                    return (
                      <g
                        key={node.id}
                        className={css.graphNode}
                        opacity={dimmed ? 0.3 : 1}
                        role="button"
                        tabIndex={0}
                        aria-label={node.id}
                        data-graph-interactive="true"
                        data-node-highlighted={highlighted ? 'true' : undefined}
                        onClick={() => { setSelected({ kind: 'node', entity: node.id }) }}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter' || event.key === ' ') {
                            event.preventDefault()
                            setSelected({ kind: 'node', entity: node.id })
                          }
                        }}
                      >
                        <circle
                          cx={node.x}
                          cy={node.y}
                          r={highlighted || isSelected ? 18 : 15}
                          style={ringColor !== undefined && !highlighted && !isSelected && !focused ? { stroke: ringColor } : undefined}
                          className={(focused || isSelected)
                            ? css.graphNodeCircleFocused
                            : highlighted
                              ? css.graphNodeCircleHighlighted
                              : css.graphNodeCircle}
                        />
                        <text x={node.x} y={node.y + 28} textAnchor="middle" className={css.graphNodeLabel}>
                          {node.id.length > 22 ? `${node.id.slice(0, 21)}…` : node.id}
                        </text>
                      </g>
                    )
                  })}
                </g>
              </svg>
            </div>

            {hasTemporalHistory && (
              <div className={css.timeTravelBar} data-graph-time-travel="true">
                <label className={css.timeTravelLabel}>
                  <span className={css.fieldLabel}>{t('memory.graph.timeTravelLabel')}</span>
                  <input
                    type="range"
                    min={0}
                    max={liveIndex}
                    step={1}
                    value={effectiveIndex}
                    className={css.timeTravelSlider}
                    aria-label={t('memory.graph.timeTravelLabel')}
                    data-graph-asof-slider="true"
                    onChange={(event) => {
                      const next = Number.parseInt(event.target.value, 10)
                      setAsOfIndex(next >= liveIndex ? undefined : next)
                    }}
                  />
                </label>
                <span className={`${css.pill} ${activeAsOf === undefined ? css.pillAccent : css.pillWarn}`} data-graph-asof-badge="true">
                  {activeAsOf === undefined ? t('memory.graph.liveLatest') : formatShortDate(activeAsOf)}
                </span>
                {activeAsOf !== undefined && (
                  <button
                    type="button"
                    className={css.actionBtn}
                    onClick={() => { setAsOfIndex(undefined) }}
                  >
                    {t('memory.graph.jumpLive')}
                  </button>
                )}
              </div>
            )}
          </>
        )}
      </div>

      <aside className={css.graphSidebar} aria-label={t('memory.graph.inspectorTitle')}>
        {onAskMemory !== undefined && (
          <section className={css.sideCard} data-ask-memory-panel="true">
            <div className={css.cardHeader}>
              <strong className={css.sectionHeading}>{t('memory.ask.title')}</strong>
              {askResult !== undefined && onClearAsk !== undefined && (
                <button type="button" className={css.subtleBtn} onClick={onClearAsk}>
                  {t('memory.ask.clear')}
                </button>
              )}
            </div>
            <form className={css.askForm} onSubmit={(event) => { void handleAskSubmit(event) }}>
              <input
                type="search"
                className={css.searchInput}
                placeholder={t('memory.ask.placeholder')}
                aria-label={t('memory.ask.title')}
                value={askInput}
                onChange={(event) => { setAskInput(event.target.value) }}
                data-ask-memory-input="true"
              />
              <button
                type="submit"
                className={`${css.actionBtn} ${css.actionBtnPrimary}`}
                disabled={asking || askInput.trim().length === 0}
                data-ask-memory-submit="true"
              >
                {asking ? t('memory.ask.asking') : t('memory.ask.submit')}
              </button>
            </form>

            {askResult !== undefined && (
              <div className={css.askAnswerBox} data-ask-memory-result="true">
                <span className={css.fieldLabel}>{t('memory.ask.answerHeading')}</span>
                {askResult.answer !== undefined && askResult.answer.trim().length > 0 ? (
                  <p className={css.statement}>{askResult.answer}</p>
                ) : askResult.scoreBreakdown.length > 0 ? (
                  <p className={css.statement}>{askResult.scoreBreakdown[0]?.statement}</p>
                ) : (
                  <p className={css.metaRow}>{t('memory.ask.emptyResult')}</p>
                )}

                {askResult.scoreBreakdown.length > 0 && (
                  <div className={css.inspectorSection}>
                    <span className={css.fieldLabel}>
                      {t('memory.ask.matchedFacts', { count: askResult.scoreBreakdown.length })}
                    </span>
                    <ul className={css.inspectorFactList}>
                      {askResult.scoreBreakdown.slice(0, 4).map(row => (
                        <li key={row.factId} className={css.metaRow}>{row.statement}</li>
                      ))}
                    </ul>
                  </div>
                )}

                {askResult.seedEntities.length > 0 && (
                  <div className={css.badges}>
                    {askResult.seedEntities.map(seed => (
                      <button
                        key={seed}
                        type="button"
                        className={`${css.pill} ${css.pillAccent} ${css.pillButton}`}
                        onClick={() => { setSelected({ kind: 'node', entity: seed }) }}
                      >
                        {seed}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </section>
        )}

        <section className={css.sideCard} data-graph-inspector="true">
          {inspectedEdge !== undefined ? (
            <>
              <div className={css.cardHeader}>
                <strong className={css.sectionHeading}>{t('memory.graph.inspectorEdge')}</strong>
                <button type="button" className={css.subtleBtn} onClick={() => { setSelected(undefined) }}>
                  {t('memory.graph.inspectorClose')}
                </button>
              </div>
              <p className={css.statement}>
                {`${inspectedEdge.sourceEntity} — ${inspectedEdge.relation} → ${inspectedEdge.targetEntity}`}
              </p>
              <dl className={css.timestampGrid}>
                <dt className={css.fieldLabel}>{t('memory.graph.tsValidFrom')}</dt>
                <dd className={css.timestampValue}>{formatShortDate(inspectedEdge.validFrom)}</dd>
                <dt className={css.fieldLabel}>{t('memory.graph.tsValidTo')}</dt>
                <dd className={css.timestampValue}>
                  {inspectedEdge.validTo === undefined ? t('memory.graph.present') : formatShortDate(inspectedEdge.validTo)}
                </dd>
                <dt className={css.fieldLabel}>{t('memory.graph.tsRecordedAt')}</dt>
                <dd className={css.timestampValue}>{formatShortDate(inspectedEdge.recordedAt)}</dd>
                <dt className={css.fieldLabel}>{t('memory.graph.tsInvalidatedAt')}</dt>
                <dd className={css.timestampValue}>
                  {inspectedEdge.invalidatedAt === undefined ? t('memory.graph.tsNone') : formatShortDate(inspectedEdge.invalidatedAt)}
                </dd>
              </dl>
              {inspectedFacts.length > 0 && (
                <div className={css.inspectorSection}>
                  <span className={css.fieldLabel}>{t('memory.graph.inspectorFacts', { count: inspectedFacts.length })}</span>
                  <ul className={css.inspectorFactList}>
                    {inspectedFacts.slice(0, 5).map(fact => (
                      <li key={fact.id} className={css.metaRow}>{fact.statement}</li>
                    ))}
                  </ul>
                </div>
              )}
            </>
          ) : inspectedNode !== undefined ? (
            <>
              <div className={css.cardHeader}>
                <strong className={css.sectionHeading}>{inspectedNode}</strong>
                <div className={css.badges}>
                  <button
                    type="button"
                    className={`${css.subtleBtn} ${focusedEntity === inspectedNode ? css.actionBtnPrimary : ''}`}
                    onClick={() => { setFocusedEntity(prev => (prev === inspectedNode ? undefined : inspectedNode)) }}
                  >
                    {t(focusedEntity === inspectedNode ? 'memory.graph.inspectorUnfocus' : 'memory.graph.inspectorFocus')}
                  </button>
                  <button type="button" className={css.subtleBtn} onClick={() => { setSelected(undefined) }}>
                    {t('memory.graph.inspectorClose')}
                  </button>
                </div>
              </div>

              <div className={css.badges}>
                {inspectedNodeSummary !== undefined && (
                  <>
                    <span className={`${css.pill} ${css.pillAccent}`}>
                      {t(ENTITY_TYPE_KEYS[inspectedNodeSummary.entityType] ?? 'memory.entityType.concept')}
                    </span>
                    <span className={css.pill}>
                      {t('memory.graph.inspectorMentions', { count: inspectedNodeSummary.mentionCount })}
                    </span>
                  </>
                )}
                {inspectedNodeCommunity !== undefined && (
                  <span className={css.pill}>{inspectedNodeCommunity.label}</span>
                )}
              </div>

              {inspectedNodeSummary !== undefined && inspectedNodeSummary.summary.length > 0 && (
                <div className={css.inspectorSection}>
                  <span className={css.fieldLabel}>{t('memory.graph.inspectorSummary')}</span>
                  <p className={css.statement}>{inspectedNodeSummary.summary}</p>
                </div>
              )}

              {inspectedFacts.length > 0 && (
                <div className={css.inspectorSection}>
                  <span className={css.fieldLabel}>{t('memory.graph.inspectorFacts', { count: inspectedFacts.length })}</span>
                  <ul className={css.inspectorFactList}>
                    {inspectedFacts.slice(0, 6).map(fact => (
                      <li key={fact.id} className={css.metaRow}>{fact.statement}</li>
                    ))}
                  </ul>
                </div>
              )}
            </>
          ) : (
            <>
              <strong className={css.sectionHeading}>
                {t('memory.graph.entitiesDirectory', { count: directoryEntities.length })}
              </strong>
              <p className={css.metaRow}>{t('memory.graph.entitiesHint')}</p>
              {directoryEntities.length > 0 && (
                <div className={css.entityDirList}>
                  {directoryEntities.slice(0, 14).map(entity => (
                    <button
                      key={entity.entityName}
                      type="button"
                      className={css.entityDirRow}
                      data-entity-dir-item={entity.entityName}
                      onClick={() => { setSelected({ kind: 'node', entity: entity.entityName }) }}
                    >
                      <span className={css.entityDirName}>{entity.entityName}</span>
                      <span className={css.pill}>
                        {t(ENTITY_TYPE_KEYS[entity.entityType] ?? 'memory.entityType.concept')}
                        {` · ${entity.mentionCount}`}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </>
          )}
        </section>
      </aside>
    </div>
  )
}
