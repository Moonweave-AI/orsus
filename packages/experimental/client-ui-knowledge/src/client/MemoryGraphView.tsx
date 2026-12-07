/** Interactive bi-temporal knowledge graph SVG canvas and edge timeline inspector. */

import { useMemo, useState } from 'react'
import type { ReactElement } from 'react'
import type { MemoryExplorerEdge } from '../types.ts'
import type { KnowledgeTranslate } from './QuestionMode.tsx'
import css from './MemoryExplorer.module.css'

/** Props for {@link MemoryGraphView}. */
export interface MemoryGraphViewProps {
  /** Bi-temporal entity-relation edges in the active explorer snapshot. */
  readonly edges: readonly MemoryExplorerEdge[]
  /** Namespace-bound translator for the knowledge locale dictionary. */
  readonly t: KnowledgeTranslate
}

interface PositionedNode {
  readonly id: string
  readonly x: number
  readonly y: number
}

const CANVAS_WIDTH = 640
const CANVAS_HEIGHT = 300
const CENTER_X = CANVAS_WIDTH / 2
const CENTER_Y = CANVAS_HEIGHT / 2

function formatShortDate(iso: string): string {
  return iso.length >= 10 ? iso.slice(0, 10) : iso
}

function layoutNodes(edges: readonly MemoryExplorerEdge[]): ReadonlyMap<string, PositionedNode> {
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
  const rx = Math.min(230, 110 + count * 16)
  const ry = Math.min(108, 64 + count * 8)
  names.forEach((name, index) => {
    const angle = (2 * Math.PI * index) / count - Math.PI / 2
    map.set(name, {
      id: name,
      x: Math.round(CENTER_X + rx * Math.cos(angle)),
      y: Math.round(CENTER_Y + ry * Math.sin(angle)),
    })
  })
  return map
}

/**
 * Render an interactive SVG knowledge graph and bi-temporal edge list with active/superseded filtering.
 * @param props - bi-temporal graph edges and locale translator.
 * @returns the knowledge graph explorer surface.
 */
export function MemoryGraphView({ edges, t }: MemoryGraphViewProps): ReactElement {
  const [includeHistory, setIncludeHistory] = useState(true)
  const [focusedEntity, setFocusedEntity] = useState<string | undefined>(undefined)

  const visibleEdges = useMemo(() => {
    return edges.filter((edge) => {
      const isSuperseded = edge.invalidatedAt !== undefined || edge.supersededByEdgeId !== undefined
      if (!includeHistory && isSuperseded) return false
      if (focusedEntity !== undefined && edge.sourceEntity !== focusedEntity && edge.targetEntity !== focusedEntity) {
        return false
      }
      return true
    })
  }, [edges, includeHistory, focusedEntity])

  const nodes = useMemo(() => layoutNodes(visibleEdges), [visibleEdges])
  const nodeList = useMemo(() => [...nodes.values()], [nodes])

  if (edges.length === 0) {
    return <p className={css.empty}>{t('memory.graph.empty')}</p>
  }

  return (
    <div className={css.graphWrap}>
      <div className={css.graphToolbar}>
        <div className={css.badges}>
          <button
            type="button"
            className={`${css.layerChip} ${!includeHistory ? css.layerChipActive : ''}`}
            onClick={() => { setIncludeHistory(false) }}
          >
            {t('memory.graph.activeOnly')}
          </button>
          <button
            type="button"
            className={`${css.layerChip} ${includeHistory ? css.layerChipActive : ''}`}
            onClick={() => { setIncludeHistory(true) }}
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
        <span className={css.metaRow}>
          {t('memory.graph.nodeCount', { nodes: nodeList.length, edges: visibleEdges.length })}
        </span>
      </div>

      {visibleEdges.length > 0 && (
        <div className={css.graphCanvasWrap}>
          <svg
            className={css.graphSvg}
            viewBox={`0 0 ${CANVAS_WIDTH} ${CANVAS_HEIGHT}`}
            role="img"
            aria-label={t('memory.aria.graph')}
          >
            <defs>
              <marker id="mem-arrow-active" viewBox="0 0 10 10" refX="20" refY="5" markerWidth="6" markerHeight="6" orient="auto">
                <path d="M 0 1 L 10 5 L 0 9 z" fill="currentColor" />
              </marker>
            </defs>
            {visibleEdges.map((edge, idx) => {
              const source = nodes.get(edge.sourceEntity)
              const target = nodes.get(edge.targetEntity)
              if (source === undefined || target === undefined) return null
              const isSuperseded = edge.invalidatedAt !== undefined || edge.supersededByEdgeId !== undefined
              const offset = ((idx % 3) - 1) * 14
              const midX = (source.x + target.x) / 2
              const midY = (source.y + target.y) / 2 + offset
              const path = `M ${source.x} ${source.y} Q ${midX} ${midY} ${target.x} ${target.y}`
              return (
                <g key={edge.id} data-edge-status={isSuperseded ? 'superseded' : 'active'}>
                  <path
                    d={path}
                    className={isSuperseded ? css.graphEdgeSuperseded : css.graphEdgeActive}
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
              return (
                <g
                  key={node.id}
                  className={css.graphNode}
                  role="button"
                  tabIndex={0}
                  aria-label={node.id}
                  onClick={() => { setFocusedEntity(prev => (prev === node.id ? undefined : node.id)) }}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault()
                      setFocusedEntity(prev => (prev === node.id ? undefined : node.id))
                    }
                  }}
                >
                  <circle
                    cx={node.x}
                    cy={node.y}
                    r={16}
                    className={focused ? css.graphNodeCircleFocused : css.graphNodeCircle}
                  />
                  <text x={node.x} y={node.y + 28} textAnchor="middle" className={css.graphNodeLabel}>
                    {node.id.length > 22 ? `${node.id.slice(0, 21)}…` : node.id}
                  </text>
                </g>
              )
            })}
          </svg>
        </div>
      )}

      <div className={css.list}>
        {visibleEdges.map((edge) => {
          const isSuperseded = edge.invalidatedAt !== undefined || edge.supersededByEdgeId !== undefined
          const endLabel = edge.invalidatedAt !== undefined
            ? formatShortDate(edge.invalidatedAt)
            : edge.validTo !== undefined
              ? formatShortDate(edge.validTo)
              : t('memory.graph.present')
          return (
            <article key={edge.id} className={`${css.card} ${isSuperseded ? css.cardArchived : ''}`}>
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
