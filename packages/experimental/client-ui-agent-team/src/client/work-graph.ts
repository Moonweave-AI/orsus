/**
 * The one tree of the swarm graph (Space, agents, work, then each item's recorded trace) and its placement: every leaf
 * takes a row of its own, so no two nodes can overlap, and a parent sits in the middle of its children.
 */

import type { TranslateNS } from '@moonweaveai/orsus-client-ui-slots'
import type { NS } from './locales.ts'
import { workAgentName, workName } from './work-set.ts'
import type { SwarmTrace, SwarmTraceKind, SwarmWorkItem, SwarmWorkKind } from './work-types.ts'

/** What one node of the graph stands for. */
export type GraphKind = 'space' | 'agent' | SwarmWorkKind | SwarmTraceKind

/** One node of the tree. */
export interface GraphNode {
  readonly id: string
  readonly kind: GraphKind
  readonly label: string
  readonly detail?: string
  readonly state?: string
  readonly at?: number
  readonly sessionId?: string
  /** Item whose trace is read when the node unfolds; set on work items. */
  readonly traceOf?: string
  readonly children: readonly GraphNode[]
}

interface Draft extends Omit<GraphNode, 'children'> { children: Draft[] }

/**
 * Assemble the tree.
 * @param spaceName - name of the root.
 * @param items - scoped work set.
 * @param traces - traces already read, by item identity.
 * @param t - translator.
 * @returns the root node.
 */
export function buildWorkTree(
  spaceName: string, items: readonly SwarmWorkItem[], traces: Readonly<Record<string, SwarmTrace>>, t: TranslateNS<typeof NS>,
): GraphNode {
  const root: Draft = { id: 'space', kind: 'space', label: spaceName, children: [] }
  const agents = new Map<string, Draft>()
  const nodes = new Map<string, Draft>()
  for (const item of items) {
    nodes.set(item.id, {
      id: item.id, kind: item.kind, label: workName(item, t), state: item.state, at: item.updatedAt, traceOf: item.id,
      ...(item.sessionId === undefined ? {} : { sessionId: item.sessionId }), children: [],
    })
  }
  const parents = new Map(items.map(item => [item.id, item.parentId]))
  /** A parent chain that returns to the item would leave it outside the tree. */
  const loops = (id: string): boolean => {
    const seen = new Set<string>()
    for (let next = parents.get(id); next !== undefined; next = parents.get(next)) {
      if (next === id || seen.has(next)) return true
      seen.add(next)
    }
    return false
  }
  for (const item of items) {
    const node = nodes.get(item.id)
    if (node === undefined) continue
    const parent = item.parentId === undefined || loops(item.id) ? undefined : nodes.get(item.parentId)
    if (parent !== undefined) { parent.children.push(node); continue }
    let agent = agents.get(item.agentId)
    if (agent === undefined) {
      agent = { id: `agent:${item.agentId}`, kind: 'agent', label: workAgentName(item, t), children: [] }
      agents.set(item.agentId, agent)
      root.children.push(agent)
    }
    agent.children.push(node)
  }
  for (const [itemId, trace] of Object.entries(traces)) {
    const item = nodes.get(itemId)
    if (item === undefined) continue
    const below = new Map<string, Draft>()
    for (const entry of trace.nodes) {
      const node: Draft = {
        id: `${itemId}/${entry.id}`, kind: entry.kind,
        label: entry.label === '' ? t(`work.kind.${entry.kind}`) : entry.label,
        at: entry.at,
        ...(entry.detail === undefined ? {} : { detail: entry.detail }),
        ...(entry.state === undefined ? {} : { state: entry.state }),
        ...(item.sessionId === undefined ? {} : { sessionId: item.sessionId }),
        children: [],
      }
      below.set(entry.id, node)
      const parent = entry.parentId === undefined ? item : below.get(entry.parentId) ?? item
      parent.children.push(node)
    }
  }
  return root
}

/**
 * Deepest level a zoom shows: the agents from far away, the work closer, everything near.
 * @param zoom - magnification of the graph; 1 is its natural size.
 * @returns the deepest level drawn at that zoom.
 */
export function depthOfZoom(zoom: number): number {
  return zoom < 0.45 ? 1 : zoom < 0.75 ? 2 : Number.POSITIVE_INFINITY
}

/**
 * Whether a node shows its children before the person folded or unfolded it: the Space and its agents do.
 * @param node - a node of the work graph.
 * @returns whether its children are drawn at first.
 */
export function openByDefault(node: GraphNode): boolean {
  return node.kind === 'space' || node.kind === 'agent'
}

/** A node at its place on the canvas. */
export interface PlacedNode {
  readonly node: GraphNode
  readonly x: number
  readonly y: number
  readonly depth: number
  readonly open: boolean
  readonly parentId?: string
}

/** Height of one row in graph units. */
export const GRAPH_ROW = 30
/** Width of one level in graph units. */
export const GRAPH_COLUMN = 260

/** Narrowing of the tree by words or kind; a match keeps the path to it. */
export interface GraphFilter {
  readonly query: string
  readonly kind: GraphKind | null
}

function matching(root: GraphNode, filter: GraphFilter): ReadonlySet<string> {
  const query = filter.query.trim().toLowerCase()
  const keep = new Set<string>()
  const visit = (node: GraphNode): boolean => {
    let kept = (filter.kind === null || node.kind === filter.kind)
      && (query === '' || node.label.toLowerCase().includes(query) || (node.detail?.toLowerCase().includes(query) ?? false))
    for (const child of node.children) kept = visit(child) || kept
    if (kept) keep.add(node.id)
    return kept
  }
  visit(root)
  return keep
}

/**
 * Place the visible part of the tree.
 * @param root - the tree.
 * @param chosen - nodes the person unfolded (true) or folded (false); their choice holds at every zoom.
 * @param zoom - present zoom, which limits the depth.
 * @param filter - words and kind; while set, folds and depth do not hide a match.
 * @returns placed nodes in row order.
 */
export function layoutWorkTree(
  root: GraphNode, chosen: ReadonlyMap<string, boolean>, zoom: number, filter: GraphFilter = { query: '', kind: null },
): readonly PlacedNode[] {
  const narrowed = filter.query.trim() !== '' || filter.kind !== null
  const keep = narrowed ? matching(root, filter) : undefined
  const depthLimit = narrowed ? Number.POSITIVE_INFINITY : depthOfZoom(zoom)
  const placed: PlacedNode[] = []
  let row = 0
  const visit = (node: GraphNode, depth: number, parentId: string | undefined): number => {
    const open = node.children.length > 0
      && (narrowed || (chosen.get(node.id) ?? (openByDefault(node) && depth < depthLimit)))
    const at = placed.length
    placed.push({ node, depth, open, x: depth * GRAPH_COLUMN, y: 0, ...(parentId === undefined ? {} : { parentId }) })
    let first: number | undefined
    let last = 0
    if (open) {
      for (const child of node.children) {
        if (keep !== undefined && !keep.has(child.id)) continue
        const y = visit(child, depth + 1, node.id)
        first ??= y
        last = y
      }
    }
    const y = first === undefined ? row++ * GRAPH_ROW : (first + last) / 2
    const own = placed[at]
    if (own !== undefined) placed[at] = { ...own, y }
    return y
  }
  if (keep === undefined || keep.has(root.id)) visit(root, 0, undefined)
  return placed
}

/**
 * Cut a label to the width of its column; wide characters count twice.
 * @param label - recorded words.
 * @param units - most narrow characters.
 * @returns the words that fit.
 */
export function clipLabel(label: string, units = 28): string {
  let used = 0
  let out = ''
  for (const char of label) {
    used += (char.codePointAt(0) ?? 0) > 0x2E7F ? 2 : 1
    if (used > units) return `${out.trimEnd()}…`
    out += char
  }
  return out
}

/** Widest usual advance of one label unit, in graph units. */
const LABEL_UNIT = 7

/**
 * Where a drawn label ends, so that lines to the children start behind it.
 * @param label - the full words.
 * @returns distance from the node, in graph units.
 */
export function labelEnd(label: string): number {
  let units = 0
  for (const char of clipLabel(label)) units += (char.codePointAt(0) ?? 0) > 0x2E7F ? 2 : 1
  return 14 + units * LABEL_UNIT + 6
}
