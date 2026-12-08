/** Interactive Zep / Graphiti bi-temporal knowledge graph with zoom/pan, community halos, time-travel slider, and inspector. */

import { useMemo, useRef, useState } from 'react'
import type { PointerEvent, ReactElement, WheelEvent } from 'react'
import type {
  MemoryExplorerCommunity,
  MemoryExplorerEdge,
  MemoryExplorerFact,
  MemoryExplorerPprPath,
} from '../types.ts'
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
  /** Optional facts for displaying linked evidence in the Node & Edge Inspector. */
  readonly facts?: readonly MemoryExplorerFact[] | undefined
  /** Optional entity names illuminated as seed or activated nodes by HippoRAG PPR. */
  readonly highlightedEntities?: readonly string[] | undefined
  /** Optional multi-hop PPR activation paths whose traversed edges are highlighted live. */
  readonly highlightedPaths?: readonly MemoryExplorerPprPath[] | undefined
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
const CANVAS_HEIGHT = 340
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

  // Group entities by community so halo regions remain clean and non-overlapping.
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
    const ry = Math.min(120, 70 + count * 8)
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
  const macroRy = Math.min(96, 62 + clusterCount * 10)
  bucketEntries.forEach(([, members], cIdx) => {
    const clusterAngle = (2 * Math.PI * cIdx) / clusterCount - Math.PI / 2
    const cx = CENTER_X + macroRx * Math.cos(clusterAngle)
    const cy = CENTER_Y + macroRy * Math.sin(clusterAngle)
    const localR = members.length === 1 ? 0 : Math.min(72, 34 + members.length * 8)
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
 * Render an interactive SVG knowledge graph with zoom/pan, Zep/Graphiti community halos, bi-temporal `asOf`
 * time-travel slider, HippoRAG PPR highlights, and clickable Node & Edge Inspector side card.
 * @param props - bi-temporal graph edges, communities, facts, PPR highlights, and locale translator.
 * @returns the knowledge graph Control Room surface.
 */
export function MemoryGraphView({
  edges,
  t,
  communities,
  facts,
  highlightedEntities,
  highlightedPaths,
}: MemoryGraphViewProps): ReactElement {
  const [includeHistory, setIncludeHistory] = useState(true)
  const [focusedEntity, setFocusedEntity] = useState<string | undefined>(undefined)
  const [selected, setSelected] = useState<InspectorTarget | undefined>(undefined)
  const [zoom, setZoom] = useState(1)
  const [pan, setPan] = useState<{ readonly x: number; readonly y: number }>({ x: 0, y: 0 })
  const [asOfIndex, setAsOfIndex] = useState<number | undefined>(undefined)

  const dragOrigin = useRef<{ readonly x: number; readonly y: number; readonly panX: number; readonly panY: number } | undefined>(undefined)

  const timelinePoints = useMemo(() => {
    const stamps = new Set<string>()
    for (const edge of edges) {
      stamps.add(edge.validFrom)
      if (edge.validTo !== undefined) stamps.add(edge.validTo)
      if (edge.invalidatedAt !== undefined) stamps.add(edge.invalidatedAt)
    }
    return [...stamps].sort((a, b) => Date.parse(a) - Date.parse(b))
  }, [edges])

  const liveIndex = timelinePoints.length
  const effectiveIndex = asOfIndex === undefined || asOfIndex > liveIndex ? liveIndex : Math.max(0, asOfIndex)
  const activeAsOf = effectiveIndex < liveIndex ? timelinePoints[effectiveIndex] : undefined

  const highlightedNodeKeys = useMemo(() => {
    const keys = new Set<string>()
    for (const entity of highlightedEntities ?? []) keys.add(normalizeKey(entity))
    for (const path of highlightedPaths ?? []) {
      for (const entity of path.entities) keys.add(normalizeKey(entity))
    }
    return keys
  }, [highlightedEntities, highlightedPaths])

  const highlightedEdgePairs = useMemo(() => {
    const pairs = new Set<string>()
    for (const path of highlightedPaths ?? []) {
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
  }, [highlightedPaths])

  const visibleEdges = useMemo(() => {
    const temporal = activeAsOf !== undefined
      ? filterEdgesAtInstant(edges, activeAsOf)
      : edges.filter((edge) => {
        const isSuperseded = edge.invalidatedAt !== undefined || edge.supersededByEdgeId !== undefined
        return includeHistory || !isSuperseded
      })
    if (focusedEntity === undefined) return temporal
    return temporal.filter(edge => edge.sourceEntity === focusedEntity || edge.targetEntity === focusedEntity)
  }, [edges, activeAsOf, includeHistory, focusedEntity])

  const effectiveCommunities = useMemo(
    () => (communities !== undefined && communities.length > 0 ? communities : deriveFallbackCommunities(visibleEdges, t)),
    [communities, visibleEdges, t],
  )

  const nodes = useMemo(() => layoutNodes(visibleEdges, effectiveCommunities), [visibleEdges, effectiveCommunities])
  const nodeList = useMemo(() => [...nodes.values()], [nodes])
  const halos = useMemo(() => buildCommunityHalos(effectiveCommunities, nodes), [effectiveCommunities, nodes])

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

  const inspectedEdge = selected?.kind === 'edge'
    ? edges.find(edge => edge.id === selected.edgeId)
    : undefined

  const inspectedNode = selected?.kind === 'node' ? selected.entity : undefined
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

  if (edges.length === 0) {
    return <p className={css.empty}>{t('memory.graph.empty')}</p>
  }

  return (
    <div className={css.graphWrap}>
      <div className={css.graphToolbar}>
        <div className={css.badges}>
          <button
            type="button"
            className={`${css.layerChip} ${!includeHistory && activeAsOf === undefined ? css.layerChipActive : ''}`}
            onClick={() => {
              setAsOfIndex(undefined)
              setIncludeHistory(false)
            }}
          >
            {t('memory.graph.activeOnly')}
          </button>
          <button
            type="button"
            className={`${css.layerChip} ${includeHistory && activeAsOf === undefined ? css.layerChipActive : ''}`}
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

      {timelinePoints.length > 0 && (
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

      {effectiveCommunities.length > 0 && (
        <div className={css.badges} data-graph-communities="true">
          <span className={css.fieldLabel}>{t('memory.graph.communitiesHeading', { count: effectiveCommunities.length })}</span>
          {effectiveCommunities.map((community) => {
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

      <div className={css.graphLayout}>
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
                      fillOpacity={0.12}
                      stroke={fill}
                      strokeOpacity={0.42}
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
                const isSuperseded = activeAsOf === undefined && (edge.invalidatedAt !== undefined || edge.supersededByEdgeId !== undefined)
                const isHighlighted = !isSuperseded
                  && highlightedEdgePairs.has(`${normalizeKey(edge.sourceEntity)}|${normalizeKey(edge.targetEntity)}`)
                const isSelected = selected?.kind === 'edge' && selected.edgeId === edge.id
                const offset = ((idx % 3) - 1) * 14
                const midX = (source.x + target.x) / 2
                const midY = (source.y + target.y) / 2 + offset
                const path = `M ${source.x} ${source.y} Q ${midX} ${midY} ${target.x} ${target.y}`
                return (
                  <g
                    key={edge.id}
                    className={css.graphNode}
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
                        : (isHighlighted || isSelected)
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
                const isSelected = selected?.kind === 'node' && selected.entity === node.id
                const highlighted = highlightedNodeKeys.has(normalizeKey(node.id))
                return (
                  <g
                    key={node.id}
                    className={css.graphNode}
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
                      r={highlighted ? 19 : 16}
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

        {(inspectedEdge !== undefined || inspectedNode !== undefined) && (
          <aside className={css.inspectorCard} aria-label={t('memory.graph.inspectorTitle')} data-graph-inspector="true">
            <div className={css.cardHeader}>
              <strong className={css.sectionHeading}>
                {inspectedEdge !== undefined ? t('memory.graph.inspectorEdge') : t('memory.graph.inspectorNode')}
              </strong>
              <button
                type="button"
                className={css.actionBtn}
                onClick={() => { setSelected(undefined) }}
              >
                {t('memory.graph.inspectorClose')}
              </button>
            </div>

            {inspectedEdge !== undefined && (
              <>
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
                {inspectedEdge.supersededByEdgeId !== undefined && (
                  <span className={css.metaRow}>
                    {t('memory.graph.supersededBy', { id: inspectedEdge.supersededByEdgeId.slice(0, 12) })}
                  </span>
                )}
              </>
            )}

            {inspectedNode !== undefined && (
              <>
                <div className={css.cardHeader}>
                  <strong className={css.statement}>{inspectedNode}</strong>
                  <button
                    type="button"
                    className={`${css.actionBtn} ${focusedEntity === inspectedNode ? css.actionBtnPrimary : ''}`}
                    onClick={() => { setFocusedEntity(prev => (prev === inspectedNode ? undefined : inspectedNode)) }}
                  >
                    {t(focusedEntity === inspectedNode ? 'memory.graph.inspectorUnfocus' : 'memory.graph.inspectorFocus')}
                  </button>
                </div>
                {inspectedNodeCommunity !== undefined && (
                  <div className={css.inspectorSection}>
                    <span className={css.fieldLabel}>{t('memory.graph.inspectorCommunity')}</span>
                    <span className={`${css.pill} ${css.pillAccent}`}>{inspectedNodeCommunity.label}</span>
                    <p className={css.metaRow}>{inspectedNodeCommunity.summary}</p>
                  </div>
                )}
              </>
            )}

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
          </aside>
        )}
      </div>

      <div className={css.list}>
        {visibleEdges.map((edge) => {
          const isSuperseded = activeAsOf === undefined && (edge.invalidatedAt !== undefined || edge.supersededByEdgeId !== undefined)
          const endLabel = edge.invalidatedAt !== undefined
            ? formatShortDate(edge.invalidatedAt)
            : edge.validTo !== undefined
              ? formatShortDate(edge.validTo)
              : t('memory.graph.present')
          return (
            <article
              key={edge.id}
              className={`${css.card} ${isSuperseded ? css.cardArchived : ''}`}
              onClick={() => { setSelected({ kind: 'edge', edgeId: edge.id }) }}
            >
              <div className={css.cardHeader}>
                <strong className={css.statement}>
                  {`${edge.sourceEntity} — ${edge.relation} → ${edge.targetEntity}`}
                </strong>
                <div className={css.badges}>
                  <span className={`${css.pill} ${isSuperseded ? css.pillDanger : css.pillAccent}`}>
                    {t(isSuperseded ? 'memory.graph.supersededBadge' : 'memory.graph.activeBadge')}
                  </span>
                  <span className={css.pill}>{t(`memory.layer.${edge.scopeLayer}`)}</span>
                </div>
              </div>
              <div className={css.metaRow}>
                <span>
                  {t('memory.graph.validWindow', { from: formatShortDate(edge.validFrom), to: endLabel })}
                </span>
                {edge.supersededByEdgeId !== undefined && (
                  <span>{t('memory.graph.supersededBy', { id: edge.supersededByEdgeId.slice(0, 12) })}</span>
                )}
              </div>
            </article>
          )
        })}
      </div>
    </div>
  )
}
