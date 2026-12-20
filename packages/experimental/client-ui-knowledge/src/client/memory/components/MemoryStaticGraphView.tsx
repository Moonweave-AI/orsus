/**
 * Calm deterministic static SVG knowledge graph for the single-column Memory workspace.
 * Replaces physics sliders and `<canvas>` blanks with crisp clickable nodes and edges
 * styled strictly with canonical `--dsw-*` tokens.
 */

import { useMemo } from 'react'
import type { ReactElement } from 'react'
import type { KnowledgeTranslate } from '../../QuestionMode.tsx'
import type { MemoryGraphEdge, MemoryGraphNode } from '../state/model.ts'
import css from './MemoryWorkspace.module.css'

/** Props for {@link MemoryStaticGraphView}. */
export interface MemoryStaticGraphViewProps {
  readonly t: KnowledgeTranslate
  readonly nodes: readonly MemoryGraphNode[]
  readonly edges: readonly MemoryGraphEdge[]
  readonly selectedNodeIds: ReadonlySet<string>
  readonly selectedEdgeId: string | null
  readonly matchedNodeIds: ReadonlySet<string>
  readonly highlightedEdgeIds: ReadonlySet<string>
  readonly onSelectNode: (nodeId: string) => void
  readonly onSelectEdge: (edgeId: string) => void
  readonly onClearSelection: () => void
}

const SVG_W = 840
const SVG_H = 440
const CX = SVG_W / 2
const CY = SVG_H / 2
const MAX_VISIBLE_NODES = 24

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

function truncateLabel(text: string, maxLen: number): string {
  return text.length > maxLen ? `${text.slice(0, maxLen - 1)}…` : text
}

interface PositionedNode {
  readonly node: MemoryGraphNode
  readonly x: number
  readonly y: number
  readonly degree: number
}

/**
 * Render a deterministic, physics-free SVG entity-relationship diagram inside the calm Memory column.
 * @param props - Active graph nodes/edges, highlight sets, and selection callbacks.
 * @returns Accessible SVG graph view or quiet empty state.
 */
export function MemoryStaticGraphView({
  t,
  nodes,
  edges,
  selectedNodeIds,
  selectedEdgeId,
  matchedNodeIds,
  highlightedEdgeIds,
  onSelectNode,
  onSelectEdge,
  onClearSelection,
}: MemoryStaticGraphViewProps): ReactElement {
  const layout = useMemo(() => {
    const degreeById = new Map<string, number>()
    for (const edge of edges) {
      degreeById.set(edge.source, (degreeById.get(edge.source) ?? 0) + 1)
      degreeById.set(edge.target, (degreeById.get(edge.target) ?? 0) + 1)
    }

    const ordered = [...nodes].sort((a, b) => {
      const degDiff = (degreeById.get(b.id) ?? 0) - (degreeById.get(a.id) ?? 0)
      return degDiff !== 0 ? degDiff : compareCodeUnits(a.id, b.id)
    })
    const visibleNodes = ordered.slice(0, MAX_VISIBLE_NODES)
    const visibleIds = new Set(visibleNodes.map(n => n.id))

    const positioned: PositionedNode[] = []
    if (visibleNodes.length === 1) {
      const single = visibleNodes[0]
      if (single !== undefined) {
        positioned.push({ node: single, x: CX, y: CY, degree: degreeById.get(single.id) ?? 0 })
      }
    } else if (visibleNodes.length <= 8) {
      const rx = 270
      const ry = 148
      for (let i = 0; i < visibleNodes.length; i += 1) {
        const node = visibleNodes[i]
        if (node === undefined) continue
        const angle = -Math.PI / 2 + (2 * Math.PI * i) / visibleNodes.length
        positioned.push({
          node,
          x: CX + Math.cos(angle) * rx,
          y: CY + Math.sin(angle) * ry,
          degree: degreeById.get(node.id) ?? 0,
        })
      }
    } else {
      const innerCount = Math.min(6, Math.max(3, Math.floor(visibleNodes.length / 3)))
      const outerCount = visibleNodes.length - innerCount
      for (let i = 0; i < visibleNodes.length; i += 1) {
        const node = visibleNodes[i]
        if (node === undefined) continue
        const isInner = i < innerCount
        const idx = isInner ? i : i - innerCount
        const total = isInner ? innerCount : outerCount
        const rx = isInner ? 150 : 325
        const ry = isInner ? 86 : 168
        const phase = isInner ? 0 : Math.PI / Math.max(1, total)
        const angle = -Math.PI / 2 + phase + (2 * Math.PI * idx) / Math.max(1, total)
        positioned.push({
          node,
          x: CX + Math.cos(angle) * rx,
          y: CY + Math.sin(angle) * ry,
          degree: degreeById.get(node.id) ?? 0,
        })
      }
    }

    const posById = new Map(positioned.map(p => [p.node.id, p]))
    const visibleEdges = edges.filter(edge => visibleIds.has(edge.source) && visibleIds.has(edge.target))
    return { positioned, posById, visibleEdges, totalNodes: nodes.length }
  }, [nodes, edges])

  if (layout.positioned.length === 0) {
    return (
      <div className={css.emptyCenter} data-memory-static-graph-empty="">
        <p className={css.emptyBody}>{t('memory.graph.empty')}</p>
      </div>
    )
  }

  return (
    <div className={css.staticGraphWrap} data-memory-static-graph-wrap="">
      <svg
        className={css.staticGraphSvg}
        viewBox={`0 0 ${String(SVG_W)} ${String(SVG_H)}`}
        role="img"
        aria-label={t('memory.aria.graph')}
        data-memory-static-graph=""
        data-perf-nodes={String(layout.totalNodes)}
        data-perf-edges={String(layout.visibleEdges.length)}
        onClick={(e) => {
          if (e.target === e.currentTarget) onClearSelection()
        }}
      >
        <g>
          {layout.visibleEdges.map((edge) => {
            const from = layout.posById.get(edge.source)
            const to = layout.posById.get(edge.target)
            if (from === undefined || to === undefined) return null
            const active = selectedEdgeId === edge.id || highlightedEdgeIds.has(edge.id)
            const mx = (from.x + to.x) / 2
            const my = (from.y + to.y) / 2
            return (
              <g
                key={edge.id}
                className={css.staticEdge}
                data-active={active || undefined}
                role="button"
                tabIndex={0}
                aria-label={edge.predicate}
                onClick={(e) => { e.stopPropagation(); onSelectEdge(edge.id) }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault()
                    onSelectEdge(edge.id)
                  }
                }}
              >
                <line x1={from.x} y1={from.y} x2={to.x} y2={to.y} className={css.staticEdgeLine} />
                <text x={mx} y={my - 5} textAnchor="middle" className={css.staticEdgeLabel}>
                  {truncateLabel(edge.predicate, 18)}
                </text>
              </g>
            )
          })}
        </g>
        <g>
          {layout.positioned.map(({ node, x, y, degree }) => {
            const selected = selectedNodeIds.has(node.id)
            const matched = matchedNodeIds.has(node.id)
            const label = truncateLabel(node.title, 18)
            const pillW = Math.max(76, Math.min(156, label.length * 7.5 + 24))
            const pillH = degree >= 3 ? 32 : 28
            return (
              <g
                key={node.id}
                transform={`translate(${String(x)}, ${String(y)})`}
                className={css.staticNode}
                data-active={selected || matched || undefined}
                role="button"
                tabIndex={0}
                aria-label={node.title}
                onClick={(e) => { e.stopPropagation(); onSelectNode(node.id) }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault()
                    onSelectNode(node.id)
                  }
                }}
              >
                <rect
                  x={-pillW / 2}
                  y={-pillH / 2}
                  width={pillW}
                  height={pillH}
                  rx={pillH / 2}
                  className={css.staticNodeRect}
                />
                <text y={4} textAnchor="middle" className={css.staticNodeLabel}>
                  {label}
                </text>
              </g>
            )
          })}
        </g>
      </svg>
      <div className={css.staticGraphMeta}>
        <span>{`${String(layout.totalNodes)} · ${String(layout.visibleEdges.length)}`}</span>
      </div>
    </div>
  )
}
