/** Folding and placement of the Agent cluster map: finished and surplus steps of a column share one card. */

import { layeredGraph } from '@moonweaveai/orsus-client-ui-primitives'
import type { TranslateNS } from '@moonweaveai/orsus-client-ui-slots'
import type { ClusterMapEdge, ClusterMapNode } from './cluster-types.ts'
import type { NS } from './locales.ts'

/** Width of every card of the map, in map pixels. */
export const MAP_NODE_WIDTH = 212
/** Offset of the graph inside its stage; lines are moved by the same amount. */
export const MAP_MARGIN = 24
const COLUMN_GAP = 56
const ROW_GAP = 16
/** Most cards of one column before the rest share one. */
const COLUMN_CARDS = 7
const FOLD_HEIGHT = 40
/** States from the most urgent to the finished ones, the order of steps in one map column. */
const STATE_ORDER: readonly ClusterMapNode['state'][] = ['root', 'waiting', 'error', 'running', 'started', 'pending', 'done']

/** One drawn line of the map. */
export interface ClusterMapLine extends ClusterMapEdge {
  readonly path: string
}

/** Placed cards and lines of one mission. */
export interface ClusterMapLayout {
  readonly nodes: readonly ClusterMapNode[]
  readonly edges: readonly ClusterMapLine[]
}

interface Fold {
  readonly key: string
  readonly title: string
  readonly members: readonly ClusterMapNode[]
}

/**
 * Fold the steps of each column and place every card with the shared layered layout.
 * @param nodes - unplaced cards of one mission, the mission card first.
 * @param edges - dependencies between them.
 * @param heights - drawn height per card id; a card without one keeps the height reserved for it.
 * @param open - keys of the folds a person opened.
 * @param t - translator bound to `agent-team`.
 * @returns cards in reading order (column, then top to bottom) and the lines between them.
 */
export function layoutMap(
  nodes: readonly ClusterMapNode[],
  edges: readonly ClusterMapEdge[],
  heights: Readonly<Record<string, number>>,
  open: ReadonlySet<string>,
  t: TranslateNS<typeof NS>,
): ClusterMapLayout {
  const sized = nodes
    .map(node => ({ ...node, width: MAP_NODE_WIDTH, height: heights[node.id] || node.height }))
    .toSorted((a, b) => STATE_ORDER.indexOf(a.state) - STATE_ORDER.indexOf(b.state))
  const lines = edges.map(edge => ({ from: edge.fromId, to: edge.toId }))
  const columnOf = layeredGraph(sized, lines).nodes

  const folds: Fold[] = []
  const redirect = new Map<string, string>()
  const hidden = new Set<string>()
  const cards: (ClusterMapNode & { readonly width: number })[] = []
  const invisible: { readonly from: string; readonly to: string }[] = []
  for (const [column, inColumn] of Map.groupBy(sized, node => columnOf.get(node.id)?.column ?? 0)) {
    const done = inColumn.filter(node => node.state === 'done')
    const columnFolds: Fold[] = []
    if (done.length >= 2) {
      columnFolds.push({ key: `done:${column}`, title: t('cluster.mapFinished', { count: String(done.length) }), members: done })
    }
    const rest = done.length >= 2 ? inColumn.filter(node => node.state !== 'done') : inColumn
    if (rest.length + columnFolds.length > COLUMN_CARDS) {
      // Steps that wait for the person are never folded away.
      const shown = Math.max(rest.filter(node => node.state === 'waiting').length, COLUMN_CARDS - 1 - columnFolds.length)
      const more = rest.slice(shown)
      if (more.length > 0) columnFolds.push({ key: `more:${column}`, title: t('cluster.mapMore', { count: String(more.length) }), members: more })
    }
    for (const fold of columnFolds) {
      folds.push(fold)
      const id = `fold:${fold.key}`
      const isOpen = open.has(fold.key)
      if (!isOpen) {
        for (const member of fold.members) {
          hidden.add(member.id)
          redirect.set(member.id, id)
        }
      } else {
        // An open fold keeps its place in the column without a drawn line of its own.
        const before = edges.find(edge => edge.toId === fold.members[0]?.id)
        if (before !== undefined) invisible.push({ from: before.fromId, to: id })
      }
      cards.push({
        id, kind: 'fold', foldKey: fold.key, expanded: isOpen, column, row: 0, x: 0, y: 0, width: MAP_NODE_WIDTH,
        height: heights[id] || FOLD_HEIGHT, title: isOpen ? t('cluster.mapHide', { title: fold.title }) : fold.title,
        subtitle: '', state: fold.key.startsWith('done') ? 'done' : 'pending',
      })
    }
  }

  const visible = [...sized.filter(node => !hidden.has(node.id)), ...cards]
  const moved = [...lines, ...invisible].map(({ from, to }) => ({ from: redirect.get(from) ?? from, to: redirect.get(to) ?? to }))
  const unseen = new Set(invisible.map(line => line.to))
  const placed = layeredGraph(visible, moved, { columnGap: COLUMN_GAP, rowGap: ROW_GAP })
  const positioned = visible.map((node) => {
    const at = placed.nodes.get(node.id)
    return { ...node, column: at?.column ?? 0, x: (at?.x ?? 0) + MAP_MARGIN, y: (at?.y ?? 0) + MAP_MARGIN }
  }).toSorted((a, b) => a.column - b.column || a.y - b.y)
  const rows = new Map<number, number>()
  return {
    nodes: positioned.map((node) => {
      const row = rows.get(node.column) ?? 0
      rows.set(node.column, row + 1)
      return { ...node, row }
    }),
    edges: placed.edges.filter(line => !unseen.has(line.to))
      .map(line => ({ id: `${line.from}->${line.to}`, fromId: line.from, toId: line.to, path: line.path })),
  }
}

/**
 * Lines and cards on the way to and from one card.
 * @param id - hovered or focused card.
 * @param edges - drawn lines.
 * @returns ids of the cards and lines on the path.
 */
export function mapPath(id: string, edges: readonly ClusterMapEdge[]): ReadonlySet<string> {
  const on = new Set<string>([id])
  const walk = (start: string, from: 'fromId' | 'toId', to: 'fromId' | 'toId'): void => {
    for (const edge of edges) {
      if (edge[from] !== start || on.has(edge.id)) continue
      on.add(edge.id)
      on.add(edge[to])
      walk(edge[to], from, to)
    }
  }
  walk(id, 'fromId', 'toId')
  walk(id, 'toId', 'fromId')
  return on
}
