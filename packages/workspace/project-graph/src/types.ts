/** Project navigation records. Domain owners retain all task, plan, execution and acceptance writes. */
import type { Branded } from '@moonweaveai/cantilune-brand'
import type { DataReference } from '@moonweaveai/cantilune-data-tree'
import type { JsonValue } from '@moonweaveai/cantilune-util-values'

/** Stable graph-local identity, distinct from its authoritative entity id. */
export type ProjectGraphNodeId = Branded<'ProjectGraphNodeId'>
/** Stable relation identity, independent of graph pagination. */
export type ProjectGraphEdgeId = Branded<'ProjectGraphEdgeId'>
/** Durable project checkpoint identity. */
export type ProjectGraphCheckpointId = Branded<'ProjectGraphCheckpointId'>
/** Content revision of one currently authorized projection. Never a mutation precondition. */
export type ProjectGraphRevision = Branded<'ProjectGraphRevision'>
/** Opaque continuation bound to actor, scope, revision and query. */
export type ProjectGraphCursor = Branded<'ProjectGraphCursor'>
/** Supported authoritative record classes. */
export type ProjectGraphNodeKind = 'project' | 'plan' | 'phase' | 'milestone' | 'task' | 'member' | 'project-role' | 'run' | 'review' | 'data-reference' | 'checkpoint' | 'decision'
/** Explicit relation meaning; DEPENDS_ON points from dependent to prerequisite. */
export type ProjectGraphEdgeKind = 'CONTAINS' | 'PART_OF' | 'DEPENDS_ON' | 'DELIVERS_TO' | 'ASSIGNED_TO' | 'HAS_ROLE' | 'EXECUTED_BY' | 'USES' | 'PRODUCES' | 'REVIEWS' | 'SUPPORTED_BY' | 'BLOCKED_BY' | 'SUPERSEDES'
/** Trusted caller scope; callbacks are supplied by the host, never model JSON. */
export interface ProjectGraphAccess {
  readonly spaceId: string
  readonly projectId: string
  readonly actorId: string
  readonly scopeKey?: string
  /** Run one synchronous projection with a fresh authorization scope; never retain it across an asynchronous wait. */
  readonly withObservation?: <T>(read: (scoped: ProjectGraphAccess) => T) => T
  readonly canRead?: (pageId: string) => boolean
  readonly canWrite?: (pageId: string) => boolean
  readonly selectVersion?: (pageId: string) => string | undefined
  readonly canReadVersion?: (pageId: string, revisionId: string) => boolean
}
/** Display metadata without copied source document bodies. */
export interface ProjectGraphNode {
  readonly id: ProjectGraphNodeId
  readonly kind: ProjectGraphNodeKind
  readonly entityId: string
  readonly title: string
  readonly sourceRevision: string
  readonly state: string | null
  readonly details: Readonly<Record<string, JsonValue>>
  readonly reference?: DataReference
}
/** Relation admitted only when both endpoints are currently visible. */
export interface ProjectGraphEdge {
  readonly id: ProjectGraphEdgeId
  readonly kind: ProjectGraphEdgeKind
  readonly source: ProjectGraphNodeId
  readonly target: ProjectGraphNodeId
  readonly details: Readonly<Record<string, JsonValue>>
}
/** Complete serialized result limits, including metadata and cursors. */
export interface ProjectGraphOptions {
  /** Include retained historical records; ordinary overview and traversal default to current facts. */
  readonly history?: boolean
  readonly limit?: number
  readonly maxBytes?: number
  readonly cursor?: string
  readonly ifRevision?: string
}
/** Search the complete currently authorized projection before paging; containment ancestors supply context. */
export interface ProjectGraphOverviewRequest extends ProjectGraphOptions {
  readonly query?: string
  readonly nodeKinds?: readonly ProjectGraphNodeKind[]
  readonly edgeKinds?: readonly ProjectGraphEdgeKind[]
  readonly ownerId?: string
  readonly phaseId?: string
  readonly state?: string
}
/** Bounded neighborhood query. */
export interface ProjectGraphExpandRequest extends ProjectGraphOptions {
  readonly focus: string
  readonly direction?: 'in' | 'out' | 'both'
  readonly depth?: number
  readonly nodeKinds?: readonly ProjectGraphNodeKind[]
  readonly edgeKinds?: readonly ProjectGraphEdgeKind[]
}
/** One source node and its bounded incident relations. */
export interface ProjectGraphInspectRequest extends ProjectGraphOptions { readonly nodeId: string }
/** Shortest visible path within the explicit hop bound. */
export interface ProjectGraphPathRequest extends ProjectGraphOptions {
  readonly from: string
  readonly to: string
  readonly direction?: 'in' | 'out' | 'both'
  readonly edgeKinds?: readonly ProjectGraphEdgeKind[]
  readonly maxDepth?: number
}
/** Difference against a previously observed, durably retained authorized projection. */
export interface ProjectGraphChangesRequest extends ProjectGraphOptions { readonly since: string }
/** Compare-and-set replacement of the single current task owner. */
export interface ProjectGraphSetTaskOwnerRequest {
  readonly taskPageId: string
  /** Space task agreement revision the caller read from the graph or Space. */
  readonly expectedRevision: number
  /** Principal who becomes the only current owner. */
  readonly ownerPrincipalId: string
}
/** Independent-acceptance check against candidate authors on one task. */
export interface ProjectGraphIndependentAcceptanceRequest {
  readonly taskPageId: string
  /** Principal offering acceptance evidence. */
  readonly actorId: string
}
/** Result of an independent-acceptance check. */
export interface ProjectGraphIndependentAcceptance {
  /** False when `actorId` authored any candidate, owns the task, or is its assignee. */
  readonly allowed: boolean
  /** Distinct principals who authored candidates or currently own the work. */
  readonly authors: readonly string[]
}
/** Project-state observation; never an execution checkpoint or atomic data snapshot. */
export interface ProjectGraphCheckpointRequest extends ProjectGraphOptions {
  readonly checkpointId?: string
  readonly requestId?: string
  readonly title?: string
}
/** Durable metadata observation, with no source bytes and no rollback capability. */
export interface ProjectGraphCheckpoint {
  /** Captured graph view; legacy checkpoints include history. */
  readonly history?: boolean
  readonly id: ProjectGraphCheckpointId
  readonly title: string
  readonly createdAt: string
  readonly graphRevision: ProjectGraphRevision
  readonly consistency: 'observed'
  readonly recoverability: 'metadata-only'
  readonly sourceWatermarks: Readonly<Record<string, string>>
}
/** Freshly read authorized projection, cropped only after complete serialized byte accounting. */
export interface ProjectGraphResult {
  readonly projectId: string
  readonly graphRevision: ProjectGraphRevision
  readonly projection: {
    readonly status: 'current'
    readonly consistency: 'observed'
    readonly observedAt: string
    readonly sourceWatermarks: Readonly<Record<string, string>>
  }
  readonly nodes: readonly ProjectGraphNode[]
  readonly edges: readonly ProjectGraphEdge[]
  readonly totalNodes: number
  readonly totalEdges: number
  readonly nextCursor: ProjectGraphCursor | null
  readonly truncated: boolean
  readonly unchanged: boolean
  readonly summary: Readonly<Record<string, JsonValue>>
  readonly requiresRefresh?: boolean
  readonly changes?: readonly { readonly kind: 'added' | 'updated'; readonly nodeId: ProjectGraphNodeId }[]
  readonly checkpoint?: ProjectGraphCheckpoint
}

/** Owner-provided facts; every contribution is rooted in a currently readable page. */
export interface ProjectGraphSourceNode extends ProjectGraphNode { readonly ownerPageId: string }
/** Current source observation. Providers recheck their own record and exact evidence permissions. */
export interface ProjectGraphSourceResult {
  readonly nodes: readonly ProjectGraphSourceNode[]
  readonly edges: readonly ProjectGraphEdge[]
  readonly watermark: string
}
/** Synchronous authoritative metadata reader, called on every query and final freshness verification. */
export type ProjectGraphSource = (access: ProjectGraphAccess) => ProjectGraphSourceResult
