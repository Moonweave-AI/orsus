/**
 * Shared Filtering & Local Multi-Hop Subgraph Derivation (`filteredData.ts`).
 * Single source of truth consumed by MemoryList, GraphCanvas, MemoryToolbar, and MemoryInspector
 * so List and Graph always share search, multi-facet filters, community sections, and selection.
 */
import type {
  GraphEdgeData,
  GraphNodeData,
  MemoryCategory,
  MemoryDataset,
} from './memoryStore.ts'
import type { SelectionState } from './selectionStore.ts'
import type { GraphStoreState } from './graphStore.ts'

export interface FilteredMemoryView {
  readonly listMemories: readonly GraphNodeData[]
  readonly graphNodes: readonly GraphNodeData[]
  readonly graphEdges: readonly GraphEdgeData[]
  readonly typeCounts: Readonly<Record<MemoryCategory, number>>
  readonly matchedIds: ReadonlySet<string>
}

function matchesSearch(node: GraphNodeData, q: string): boolean {
  if (!q) return true
  return (
    node.title.toLowerCase().includes(q) ||
    node.summary.toLowerCase().includes(q) ||
    node.createdBy.toLowerCase().includes(q)
  )
}

/** Derive filtered List records and filtered Global/Local Graph subgraph cleanly. */
export function deriveFilteredView(
  dataset: MemoryDataset,
  sel: SelectionState,
  graph: GraphStoreState,
): FilteredMemoryView {
  const q = sel.search.trim().toLowerCase()
  const typeSet = new Set<MemoryCategory>(sel.selectedTypes)
  const commFilterId = sel.section.startsWith('comm:') ? sel.section.slice(5) : null

  // Compute per-type counts under current section + scope + search (before type checkboxes)
  const typeCounts: Record<MemoryCategory, number> = {
    knowledge: 0,
    preference: 0,
    episode: 0,
    procedure: 0,
  }

  const baseMemories: GraphNodeData[] = []
  for (const m of dataset.memories) {
    if (sel.section === 'pinned' && !m.pinned) continue
    if (sel.section === 'agent-shared' && m.scopeLayer !== 'agent' && m.scopeLayer !== 'space') continue
    if (commFilterId && m.communityId !== commFilterId) continue
    if (sel.scopeFilter !== 'all' && m.scopeLayer !== sel.scopeFilter) continue
    if (sel.agentFilter && m.rawRecord?.agentId !== sel.agentFilter) continue
    if (!matchesSearch(m, q)) continue

    if (m.category) typeCounts[m.category]++
    baseMemories.push(m)
  }

  // Filter memories by selected types
  let listMemories = baseMemories.filter((m) => !m.category || typeSet.has(m.category))

  // If relation filter is active, keep only nodes participating in matching edges
  const matchingRelationNodeIds = sel.relationFilter === 'all' ? null : new Set<string>()
  if (matchingRelationNodeIds) {
    for (const e of dataset.edges) {
      if (e.relationKind === sel.relationFilter) {
        matchingRelationNodeIds.add(e.source)
        matchingRelationNodeIds.add(e.target)
      }
    }
    listMemories = listMemories.filter((m) => matchingRelationNodeIds.has(m.id))
  }

  // Sort memories for List view
  const sortedMemories = [...listMemories].sort((a, b) => {
    if (sel.sortBy === 'title') return a.title.localeCompare(b.title)
    if (sel.sortBy === 'connections') return b.degree - a.degree || b.updatedAt - a.updatedAt
    return b.updatedAt - a.updatedAt
  })

  // Build visible node set for Global graph
  const visibleNodeIds = new Set<string>()
  const matchedIds = new Set<string>()

  for (const m of sortedMemories) {
    visibleNodeIds.add(m.id)
    if (q) matchedIds.add(m.id)
  }

  // Include entities linked to visible memories (or directly matching search/section)
  for (const n of dataset.nodes) {
    if (n.isMemory) continue
    if (commFilterId && n.communityId !== commFilterId) continue
    if (sel.section === 'pinned') continue
    if (q && matchesSearch(n, q)) {
      visibleNodeIds.add(n.id)
      matchedIds.add(n.id)
    } else if (!q && sel.scopeFilter === 'all' && !sel.agentFilter) {
      visibleNodeIds.add(n.id)
    }
  }

  // Pull in 1-hop entity endpoints of visible memories so graph topology remains intact
  if (visibleNodeIds.size > 0 && visibleNodeIds.size < dataset.nodes.length) {
    const extras: string[] = []
    for (const id of visibleNodeIds) {
      const adj = dataset.adjacency.get(id)
      if (!adj) continue
      for (const link of adj) {
        const nb = dataset.nodeById.get(link.neighborId)
        if (nb && !nb.isMemory && (!commFilterId || nb.communityId === commFilterId)) {
          extras.push(nb.id)
        }
      }
    }
    for (const id of extras) visibleNodeIds.add(id)
  }

  // Filter edges for Global graph
  const globalEdges = dataset.edges.filter((e) => {
    if (!visibleNodeIds.has(e.source) || !visibleNodeIds.has(e.target)) return false
    if (sel.relationFilter !== 'all' && e.relationKind !== sel.relationFilter) return false
    return true
  })

  if (matchingRelationNodeIds) {
    const usedByEdge = new Set<string>()
    for (const e of globalEdges) {
      usedByEdge.add(e.source)
      usedByEdge.add(e.target)
    }
    for (const id of [...visibleNodeIds]) {
      if (!usedByEdge.has(id)) visibleNodeIds.delete(id)
    }
  }

  // Local Scope: extract K-hop ego neighborhood around localFocusId + manually expanded nodes
  if (graph.scope === 'local' && graph.localFocusId && dataset.nodeById.has(graph.localFocusId)) {
    const localIds = new Set<string>([graph.localFocusId])
    let frontier = new Set<string>([graph.localFocusId])
    for (let step = 0; step < graph.localHops; step++) {
      const nextFrontier = new Set<string>()
      for (const cur of frontier) {
        const adj = dataset.adjacency.get(cur)
        if (!adj) continue
        for (const item of adj) {
          const edge = dataset.edgeById.get(item.edgeId)
          if (!edge) continue
          if (sel.relationFilter !== 'all' && edge.relationKind !== sel.relationFilter) continue
          if (!localIds.has(item.neighborId)) {
            localIds.add(item.neighborId)
            nextFrontier.add(item.neighborId)
          }
        }
      }
      frontier = nextFrontier
    }
    // Include any manually expanded nodes in Local exploration
    for (const ex of graph.expandedIds) {
      if (dataset.nodeById.has(ex)) localIds.add(ex)
    }

    const localNodes = dataset.nodes.filter((n) => localIds.has(n.id))
    const localEdges = dataset.edges.filter((e) => {
      if (!localIds.has(e.source) || !localIds.has(e.target)) return false
      if (sel.relationFilter !== 'all' && e.relationKind !== sel.relationFilter) return false
      return true
    })

    return {
      listMemories: sortedMemories,
      graphNodes: localNodes,
      graphEdges: localEdges,
      typeCounts,
      matchedIds,
    }
  }

  const graphNodes = dataset.nodes.filter((n) => visibleNodeIds.has(n.id))

  return {
    listMemories: sortedMemories,
    graphNodes,
    graphEdges: globalEdges,
    typeCounts,
    matchedIds,
  }
}
