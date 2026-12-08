/**
 * Interactive Zep / Graphiti Temporal Context Graph Canvas with community-colored clusters,
 * Entity Inspector (with auto-synthesized narrative summaries), subtle `asOf` time-travel scrub slider,
 * and built-in conversational "Ask Memory" assistant powered by RRF + MMR + PPR.
 */

import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { forceCenter, forceCollide, forceLink, forceManyBody, forceSimulation, forceX, forceY } from 'd3-force'
import type { SimulationNodeDatum } from 'd3-force'
import type { FormEvent, PointerEvent, ReactElement } from 'react'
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
  readonly width: number
  readonly label: string
  readonly communityColorIndex?: number | undefined
}

interface VisualEdge {
  readonly edge: MemoryExplorerEdge
  readonly evidence: readonly MemoryExplorerEdge[]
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
const CANVAS_HEIGHT = 480
const CENTER_X = CANVAS_WIDTH / 2
const CENTER_Y = CANVAS_HEIGHT / 2
const NODE_HEIGHT = 38
const MIN_ZOOM = 0.25
const MAX_ZOOM = 4
const ZOOM_STEP = 0.2

const COMMUNITY_HALO_FILLS = [
  'var(--dsx-info)',
  'var(--dsx-success)',
  'var(--dsx-warn)',
  'var(--dsx-agent)',
  'var(--dsw-accent)',
  'var(--dsx-danger)',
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

function aggregateEdges(edges: readonly MemoryExplorerEdge[]): readonly VisualEdge[] {
  const groups = new Map<string, [MemoryExplorerEdge, ...MemoryExplorerEdge[]]>()
  for (const edge of edges) {
    const key = JSON.stringify([normalizeKey(edge.sourceEntity), normalizeKey(edge.relation), normalizeKey(edge.targetEntity)])
    const group = groups.get(key)
    if (group === undefined) groups.set(key, [edge])
    else group.push(edge)
  }
  return [...groups.values()].map((evidence) => {
    evidence.sort((a, b) => {
      const inactiveA = a.invalidatedAt !== undefined || a.supersededByEdgeId !== undefined
      const inactiveB = b.invalidatedAt !== undefined || b.supersededByEdgeId !== undefined
      return Number(inactiveA) - Number(inactiveB) || b.validFrom.localeCompare(a.validFrom) || a.id.localeCompare(b.id)
    })
    return { edge: evidence[0], evidence }
  })
}

function layoutNodes(
  edges: readonly VisualEdge[],
  communities: readonly MemoryExplorerCommunity[],
  entities: readonly string[],
): ReadonlyMap<string, PositionedNode> {
  const names = new Map<string, string>()
  for (const name of [...entities, ...edges.flatMap(({ edge }) => [edge.sourceEntity, edge.targetEntity])]) {
    const key = normalizeKey(name)
    if (key !== '' && !names.has(key)) names.set(key, name)
  }
  const colors = new Map<string, number>()
  for (const community of communities) {
    for (const name of community.memberEntities) colors.set(normalizeKey(name), community.colorIndex)
  }
  const points = [...names.keys()].sort().map((id): SimulationNodeDatum & { id: string; width: number; label: string } => {
    const name = names.get(id) ?? id
    let label = ''
    let textWidth = 0
    for (const character of name) {
      const characterWidth = /[^\u0000-\u007f]/u.test(character) ? 14 : 7.5
      if (textWidth + characterWidth > 158) { label += '…'; textWidth += 14; break }
      label += character
      textWidth += characterWidth
    }
    return { id, label, width: Math.max(90, textWidth + 36) }
  })
  const pairs = new Map<string, { source: string; target: string }>()
  for (const { edge } of edges) {
    const source = normalizeKey(edge.sourceEntity)
    const target = normalizeKey(edge.targetEntity)
    if (source !== target && names.has(source) && names.has(target)) {
      pairs.set(JSON.stringify([source, target].sort()), { source, target })
    }
  }
  // Collision radii enclose the entire label card, so labels participate in layout.
  const simulation = forceSimulation(points).stop()
    .force('link', forceLink([...pairs.values()]).id(node => points[node.index ?? 0]?.id ?? '').distance(210).strength(0.16))
    .force('charge', forceManyBody().strength(-380))
    .force('collide', forceCollide<(typeof points)[number]>(point => Math.hypot(point.width, NODE_HEIGHT) / 2 + 12).iterations(4))
    .force('center', forceCenter(CENTER_X, CENTER_Y))
    .force('x', forceX(CENTER_X).strength(0.018))
    .force('y', forceY(CENTER_Y).strength(0.025))
  simulation.tick(140)
  return new Map(points.map(point => [point.id, {
    id: names.get(point.id) ?? point.id,
    x: point.x ?? CENTER_X,
    y: point.y ?? CENTER_Y,
    width: point.width,
    label: point.label,
    communityColorIndex: colors.get(point.id),
  }]))
}

function fitGraph(nodes: readonly PositionedNode[]): { x: number; y: number; width: number; height: number } {
  const left = Math.min(0, ...nodes.map(node => node.x - node.width / 2 - 28))
  const right = Math.max(CANVAS_WIDTH, ...nodes.map(node => node.x + node.width / 2 + 28))
  const top = Math.min(0, ...nodes.map(node => node.y - NODE_HEIGHT / 2 - 28))
  const bottom = Math.max(CANVAS_HEIGHT, ...nodes.map(node => node.y + NODE_HEIGHT / 2 + 28))
  return { x: left, y: top, width: right - left, height: bottom - top }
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
      minX = Math.min(minX, pt.x - pt.width / 2)
      maxX = Math.max(maxX, pt.x + pt.width / 2)
      minY = Math.min(minY, pt.y - NODE_HEIGHT / 2)
      maxY = Math.max(maxY, pt.y + NODE_HEIGHT / 2)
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
  const [showRelations, setShowRelations] = useState(false)
  const markerId = useId()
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

  const visualEdges = useMemo(() => aggregateEdges(visibleEdges), [visibleEdges])

  const effectiveCommunities = useMemo(
    () => (communities !== undefined && communities.length > 0 ? communities : deriveFallbackCommunities(visibleEdges, t)),
    [communities, visibleEdges, t],
  )

  const graphEntities = useMemo(() => focusedEntity === undefined
    ? [...(entitySummaries ?? []).map(entity => entity.entityName), ...(facts ?? []).flatMap(fact => fact.entities)]
    : [focusedEntity], [focusedEntity, entitySummaries, facts])
  const nodes = useMemo(
    () => layoutNodes(visualEdges, effectiveCommunities, graphEntities),
    [visualEdges, effectiveCommunities, graphEntities],
  )
  const nodeList = useMemo(() => [...nodes.values()], [nodes])
  const graphBounds = useMemo(() => fitGraph(nodeList), [nodeList])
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
      .map(item => ({
        entityName: item.name,
        entityType: 'concept',
        summary: item.note,
        mentionCount: item.count,
        updatedAt: item.latest,
      }))
  }, [entitySummaries, facts])

  const clampZoom = (next: number): number => Math.round(Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, next)) * 100) / 100

  const handlePointerDown = (event: PointerEvent<SVGSVGElement>): void => {
    if ((event.target as Element | null)?.closest('[data-graph-interactive="true"]') !== null) return
    event.currentTarget.setPointerCapture(event.pointerId)
    dragOrigin.current = { x: event.clientX, y: event.clientY, panX: pan.x, panY: pan.y }
  }

  const handlePointerMove = (event: PointerEvent<SVGSVGElement>): void => {
    const origin = dragOrigin.current
    if (origin === undefined) return
    const bounds = event.currentTarget.getBoundingClientRect()
    const scale = bounds.width > 0 && bounds.height > 0
      ? Math.max(graphBounds.width / bounds.width, graphBounds.height / bounds.height)
      : 1
    setPan({
      x: Math.round(origin.panX + (event.clientX - origin.x) * scale),
      y: Math.round(origin.panY + (event.clientY - origin.y) * scale),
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

  const inspectedGroup = selected?.kind === 'edge'
    ? visualEdges.find(group => group.edge.id === selected.edgeId)
    : undefined
  const inspectedEdge = inspectedGroup?.edge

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
      if (inspectedGroup !== undefined) {
        const factIds = new Set(inspectedGroup.evidence.map(edge => edge.factId))
        const direct = sourceFacts.filter(f => factIds.has(f.id))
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
  }, [facts, inspectedEdge, inspectedGroup, inspectedNode])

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
        {nodeList.length === 0 ? (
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
                  {t('memory.graph.nodeCount', { nodes: nodeList.length, edges: visualEdges.length })}
                </span>
              </div>
            </div>

            {effectiveCommunities.length > 0 && (
              <div className={css.badges} data-graph-communities="true">
                <span className={css.fieldLabel}>{t('memory.graph.communitiesHeading', { count: effectiveCommunities.length })}</span>
                {effectiveCommunities.slice(0, 8).map((community) => {
                  const swatch = COMMUNITY_HALO_FILLS[community.colorIndex % COMMUNITY_HALO_FILLS.length] ?? 'var(--dsx-info)'
                  return (
                    <span key={community.id} className={css.pill} data-community-chip={community.id}>
                      <span className={css.communityDot} style={{ backgroundColor: swatch }} aria-hidden="true" />
                      {community.label}
                    </span>
                  )
                })}
              </div>
            )}

            <div className={css.graphCanvasWrap} data-memory-graph-canvas="true">
              <div className={css.graphCanvasHint}>
                <span>{t('memory.graph.panHint')}</span>
                <label className={css.checkboxLabel}>
                  <input type="checkbox" checked={showRelations} onChange={(event) => { setShowRelations(event.target.checked) }} />
                  {t('memory.graph.relations')}
                </label>
              </div>
              <svg
                className={css.graphSvg}
                viewBox={`${graphBounds.x} ${graphBounds.y} ${graphBounds.width} ${graphBounds.height}`}
                role="img"
                aria-label={t('memory.aria.graph')}
                onPointerDown={handlePointerDown}
                onPointerMove={handlePointerMove}
                onPointerUp={handlePointerUp}
                onPointerLeave={handlePointerUp}
              >
                <defs>
                  <marker id={markerId} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto">
                    <path d="M 0 1 L 10 5 L 0 9 z" fill="currentColor" />
                  </marker>
                </defs>
                <g transform={`translate(${graphBounds.x + graphBounds.width / 2 + pan.x} ${graphBounds.y + graphBounds.height / 2 + pan.y}) scale(${zoom}) translate(${-graphBounds.x - graphBounds.width / 2} ${-graphBounds.y - graphBounds.height / 2})`} data-graph-viewport="true">
                  {halos.map(({ community, cx, cy, rx, ry }) => {
                    const fill = COMMUNITY_HALO_FILLS[community.colorIndex % COMMUNITY_HALO_FILLS.length] ?? 'var(--dsx-info)'
                    return (
                      <g key={community.id} data-community-halo={community.id}>
                        <ellipse
                          cx={cx}
                          cy={cy}
                          rx={rx}
                          ry={ry}
                          fill={fill}
                          fillOpacity={0.025}
                          stroke={fill}
                          strokeOpacity={0.08}
                          strokeWidth={1.2}

                        />

                      </g>
                    )
                  })}

                  {visualEdges.map(({ edge, evidence }) => {
                    const source = nodes.get(normalizeKey(edge.sourceEntity))
                    const target = nodes.get(normalizeKey(edge.targetEntity))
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
                    const dx = target.x - source.x
                    const dy = target.y - source.y
                    const sourceInset = Math.min(
                      (source.width / 2 + 3) / Math.max(1, Math.abs(dx)), (NODE_HEIGHT / 2 + 3) / Math.max(1, Math.abs(dy)),
                    )
                    const targetInset = Math.min(
                      (target.width / 2 + 3) / Math.max(1, Math.abs(dx)), (NODE_HEIGHT / 2 + 3) / Math.max(1, Math.abs(dy)),
                    )
                    const midX = (source.x + target.x) / 2
                    const midY = (source.y + target.y) / 2
                    const path = `M ${source.x + dx * sourceInset} ${source.y + dy * sourceInset} L ${target.x - dx * targetInset} ${target.y - dy * targetInset}`
                    const relationLabel = showRelations || isSelected || isHighlighted || isNeighborEdge
                      ? `${edge.relation}${evidence.length > 1 ? ` ×${evidence.length}` : ''}`
                      : evidence.length > 1 ? `×${evidence.length}` : undefined
                    return (
                      <g
                        key={edge.id}
                        className={css.graphNode}
                        opacity={dimmed ? 0.25 : 1}
                        data-graph-interactive="true"
                        data-edge-id={edge.id}
                        data-edge-count={evidence.length}
                        data-edge-status={isSuperseded ? 'superseded' : 'active'}
                        data-edge-highlighted={isHighlighted ? 'true' : undefined}
                        role="button"
                        tabIndex={0}
                        aria-label={`${edge.sourceEntity} ${edge.relation} ${edge.targetEntity}`}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter' || event.key === ' ') {
                            event.preventDefault()
                            setSelected({ kind: 'edge', edgeId: edge.id })
                          }
                        }}
                        onClick={() => { setSelected({ kind: 'edge', edgeId: edge.id }) }}
                      >
                        <path
                          d={path}
                          className={isSuperseded
                            ? css.graphEdgeSuperseded
                            : (isHighlighted || isSelected || isNeighborEdge)
                              ? css.graphEdgeHighlighted
                              : css.graphEdgeActive}
                          markerEnd={`url(#${markerId})`}
                        />
                        <path d={path} className={css.graphEdgeHit} />
                        {relationLabel !== undefined && (
                          <text x={midX} y={midY - 5} textAnchor="middle" className={css.graphEdgeLabel}>
                            {relationLabel}
                          </text>
                        )}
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
                        data-node-id={node.id}
                        data-node-highlighted={highlighted ? 'true' : undefined}
                        onClick={() => { setSelected({ kind: 'node', entity: node.id }) }}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter' || event.key === ' ') {
                            event.preventDefault()
                            setSelected({ kind: 'node', entity: node.id })
                          }
                        }}
                      >
                        <rect
                          x={node.x - node.width / 2}
                          y={node.y - NODE_HEIGHT / 2}
                          width={node.width}
                          height={NODE_HEIGHT}
                          rx={9}
                          data-graph-node-card="true"
                          style={ringColor !== undefined && !highlighted && !isSelected && !focused ? { stroke: ringColor } : undefined}
                          className={(focused || isSelected)
                            ? css.graphNodeCircleFocused
                            : highlighted
                              ? css.graphNodeCircleHighlighted
                              : css.graphNodeCircle}
                        />
                        <circle cx={node.x - node.width / 2 + 13} cy={node.y} r={3} fill={ringColor ?? 'var(--dsw-accent)'} />
                        <title>{node.id}</title>
                        <text x={node.x - node.width / 2 + 24} y={node.y + 4.5} className={css.graphNodeLabel}>
                          {node.label}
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
              <span className={css.metaRow}>{t('memory.graph.evidenceCount', { count: inspectedGroup?.evidence.length ?? 1 })}</span>
              <span className={css.fieldLabel}>{t('memory.graph.latestEvidence')}</span>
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
                    {inspectedFacts.map(fact => (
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
                    {inspectedFacts.map(fact => (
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
                  {directoryEntities.map(entity => (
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
