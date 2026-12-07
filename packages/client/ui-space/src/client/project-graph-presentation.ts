/** Theme-neutral chart data and localized metadata for bounded project queries. */
import type { ProjectGraphEdgeKind, ProjectGraphNode, ProjectGraphNodeKind, ProjectGraphResult } from '@moonweaveai/cantilune-project-graph/types'
import type { SpaceContentReference } from '@moonweaveai/cantilune-space/references'
import type { DataObject, DataReference } from '@moonweaveai/cantilune-data-tree/types'
import type { ProjectForceModel } from './project-force-graph.ts'
import type { SpaceTranslate } from './SpacePage.tsx'

/** Closed source record classes available to whole-project searches. */
export const projectGraphNodeKinds: readonly ProjectGraphNodeKind[] = ['project', 'plan', 'phase', 'milestone', 'task', 'member', 'project-role',
  'run', 'review', 'data-reference', 'checkpoint', 'decision']
/** Explicit relationship types available before their first result batch is loaded. */
export const projectGraphEdgeKinds: readonly ProjectGraphEdgeKind[] = ['CONTAINS', 'PART_OF', 'DEPENDS_ON', 'DELIVERS_TO', 'ASSIGNED_TO',
  'HAS_ROLE', 'EXECUTED_BY', 'USES', 'PRODUCES', 'REVIEWS', 'SUPPORTED_BY', 'BLOCKED_BY', 'SUPERSEDES']

/**
 * Draw one authorized query batch without copying document content or inferring business state.
 * @param graph - one bounded response, already filtered by its source.
 * @param t - current locale.
 * @returns chart nodes and explicitly typed edges with present endpoints.
 */
export function projectGraphModel(graph: ProjectGraphResult, t: SpaceTranslate): ProjectForceModel {
  const nodes = graph.nodes
  const visible = new Set(nodes.map(node => node.id))
  return { nodes: nodes.map(node => ({ id: node.id,
    title: node.details['taskRole'] === 'verification' ? `${node.title} · ${projectGraphNodeLabel(node, t)}` : node.title, kind: node.kind,
    tone: projectGraphNodeKinds.indexOf(node.kind), completion: node.state === 'accepted' || node.state === 'done' ? 1 : 0,
    attention: node.details['recheckRequired'] === true || node.details['needsAttention'] === true
      || node.state === 'needs_attention' || node.state === 'failed', cycle: false,
    description: `${node.title}\n${projectGraphNodeLabel(node, t)}${node.state === null ? '' : ` · ${projectGraphState(node.state, t)}`}`,
    symbol: node.kind === 'milestone' || node.kind === 'decision' ? 'diamond'
      : node.kind === 'project' || node.kind === 'phase' || node.kind === 'plan' ? 'roundRect' : node.kind === 'data-reference' ? 'rect' : 'circle',
  })), edges: graph.edges.filter(edge => visible.has(edge.source) && visible.has(edge.target)).map(edge => ({ ...edge,
    label: t(`projectGraph.edge.${edge.kind}`),
    description: `${graph.nodes.find(node => node.id === edge.source)?.title ?? ''}\n${t(`projectGraph.edge.${edge.kind}`)} → ${graph.nodes.find(node => node.id === edge.target)?.title ?? ''}` })) }
}

/**
 * Add one live neighborhood to the overview when both share an authorized graph revision.
 * @param overview - current overview page.
 * @param neighborhood - authorized expansion of one selected node.
 * @returns an overview with deduplicated neighborhood nodes and edges.
 */
export function mergeProjectGraph(overview: ProjectGraphResult, neighborhood: ProjectGraphResult): ProjectGraphResult {
  if (overview.graphRevision !== neighborhood.graphRevision || overview.projectId !== neighborhood.projectId) return overview
  return {
    ...overview,
    nodes: [...new Map([...overview.nodes, ...neighborhood.nodes].map(node => [node.id, node])).values()],
    edges: [...new Map([...overview.edges, ...neighborhood.edges].map(edge => [edge.id, edge])).values()],
  }
}

/**
 * Name generated verification from its authoritative role marker.
 * @param node - Authorized source metadata; titles never determine its role.
 * @param t - Current locale.
 * @returns the verification role or the ordinary graph item kind.
 */
export function projectGraphNodeLabel(node: ProjectGraphNode, t: SpaceTranslate): string {
  const verification = node.details['verificationFor']
  if (node.kind === 'task' && node.details['taskRole'] === 'verification'
    && verification !== null && typeof verification === 'object' && !Array.isArray(verification)) {
    const kind = verification['kind']
    if (kind === 'milestone' || kind === 'delivery') return t(`teams.verification.${kind}`)
  }
  return t(`projectGraph.kind.${node.kind}`)
}

/**
 * Locate exact evidence using its source version rather than the current document head.
 * @param node - selected graph fact.
 * @param spaceId - current space for mounted-directory navigation.
 * @returns a supported workspace destination, or null when its source has no GUI destination.
 */
export function projectGraphReference(node: ProjectGraphNode, spaceId?: string): SpaceContentReference | null {
  const reference = node.reference
  if (reference?.target.sourceKind === 'files' && reference.target.objectId === 'root'
    && reference.selection.mode === 'current' && spaceId !== undefined) {
    return { type: 'project', spaceId, mountId: reference.target.scopeId, path: '', kind: 'directory' }
  }
  if (reference?.target.sourceKind === 'session' && reference.selection.mode === 'current') {
    return { type: 'session', sessionId: reference.target.objectId }
  }
  if (reference?.target.sourceKind !== 'space') return null
  return { type: 'page', spaceId: reference.target.scopeId, pageId: reference.target.objectId,
    ...(reference.selection.mode === 'pinned' ? { revisionId: reference.selection.versionId } : {}) }
}

/**
 * Navigate a stable mounted-file identity using its freshly resolved current location.
 * @param spaceId - current authorized space.
 * @param reference - graph source identity and explicit version selection.
 * @param object - freshly resolved metadata for the same source object.
 * @returns a current file or directory destination; pinned versions never become current destinations.
 */
export function projectGraphFileReference(spaceId: string, reference: DataReference, object: DataObject): SpaceContentReference | null {
  if (reference.selection.mode !== 'current' || reference.target.sourceKind !== 'files' || object.deleted === true
    || object.target.sourceKind !== reference.target.sourceKind || object.target.scopeId !== reference.target.scopeId
    || object.target.objectId !== reference.target.objectId || object.path === undefined
    || object.kind !== 'file' && object.kind !== 'container') return null
  return { type: 'project', spaceId, mountId: object.target.scopeId, path: object.path,
    kind: object.kind === 'container' ? 'directory' : 'file' }
}

/**
 * Use existing product state labels where the source declares a known state.
 * @param state - authoritative state identifier.
 * @param t - current locale.
 * @returns localized state, with unknown source states preserved as data.
 */
export function projectGraphState(state: string, t: SpaceTranslate): string {
  switch (state) {
    case 'draft': case 'queued': case 'running': case 'waiting': case 'done': case 'cancelled': case 'paused': case 'failed': case 'rework': case 'review': return t(`status.${state}`)
    case 'accepted': return t('workbench.stage.accepted')
    case 'awaiting_acceptance': return t('workbench.milestonePending')
    case 'needs_attention': case 'not_started': case 'in_progress': case 'unmapped': return t(`workbench.stage.${state}`)
    case 'active': return t('workbench.plan.active')
    case 'superseded': return t('workbench.plan.superseded')
    default: return state
  }
}
