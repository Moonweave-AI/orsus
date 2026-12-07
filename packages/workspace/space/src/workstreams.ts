/**
 * Browser-safe logical project, structured plan, and task association records.
 * Project identities are page identities; resources never create filesystem mounts.
 * @module @moonweaveai/cantilune-space/src/workstreams
 */

import { z } from 'zod'
import { brandString, type Branded } from '@moonweaveai/cantilune-brand'
import type { ProjectDeliverySummary } from './delivery-baseline.ts'

const id = z.string().min(1)

/** Opaque identity of the organization team that owns a project. */
export type ProjectTeamId = Branded<'ProjectTeamId'>
/** Opaque identity of an objective that a project contributes to. */
export type ProjectObjectiveId = Branded<'ProjectObjectiveId'>
/**
 * Brand an admitted team identity.
 * @param value - identity issued by the organization provider.
 * @returns the same string as a team identity.
 */
export const ProjectTeamId = (value: string): ProjectTeamId => brandString<ProjectTeamId>(value)
/**
 * Brand an admitted objective identity.
 * @param value - identity issued by the objective provider.
 * @returns the same string as an objective identity.
 */
export const ProjectObjectiveId = (value: string): ProjectObjectiveId => brandString<ProjectObjectiveId>(value)
const externalId = id.max(200)

/** Explicit reference to an existing execution resource or readable content page. */
export const projectResourceRef = z.object({
  id,
  type: z.enum(['mount', 'page', 'repository', 'experiment', 'external']),
  objectId: id,
  label: z.string().max(200),
  version: z.string().nullable().default(null),
})

/** Structured plan content. Local phase and milestone identifiers are unique within a plan. */
export const structuredPlan = z.object({
  goal: z.string().min(1).max(8000),
  phases: z.array(z.object({ id, title: z.string().min(1).max(300), dependsOn: z.array(id).default([]),
    acceptance: z.array(z.string().min(1)).default([]), taskIds: z.array(id).default([]) })),
  milestones: z.array(z.object({ id, title: z.string().min(1).max(300), phaseId: id.nullable().default(null),
    acceptance: z.array(z.string().min(1)).default([]), taskIds: z.array(id).default([]) })).default([]),
  acceptanceRules: z.array(z.string().min(1)).default([]),
  taskBlueprints: z.array(z.object({ id, title: z.string().min(1).max(300), objective: z.string(), milestoneId: id.optional(),
    acceptance: z.array(z.string().min(1)).default([]) })).default([]),
})

/** Request identities remain durable with the aggregate they changed. */
const mutationRequest = z.object({ requestId: id, actorId: id, digest: id, revision: z.number().int().nonnegative() })

/** Logical project metadata; page title, content, and ACL remain page-owned. */
export const projectRecord = z.object({
  spaceId: id, pageId: id, revision: z.number().int().positive(),
  /** Reserved identity for the project's capture destination, independent of its editable title. */
  purpose: z.literal('inbox').optional(),
  description: z.string().max(8000),
  health: z.enum(['on_track', 'needs_attention', 'at_risk', 'unknown']),
  leadPersonId: id.nullable(), memberPersonIds: z.array(id),
  agentBindings: z.array(z.object({ agentId: id, role: z.string().max(200) })),
  /** Owning organization team, confirmed by the organization service when first linked. Absent or null means unassigned. */
  teamId: externalId.transform(ProjectTeamId).nullable().optional(),
  /** Linked objectives, each confirmed by the objectives service when first linked. */
  objectiveIds: z.array(externalId.transform(ProjectObjectiveId)).max(50).optional(),
  resourceRefs: z.array(projectResourceRef), status: z.enum(['active', 'archived']),
  createdAt: z.string(), updatedAt: z.string(), requests: z.array(mutationRequest),
})

/** One immutable content version plus its activation and acceptance facts. */
export const structuredPlanRevision = z.object({
  version: z.number().int().positive(), plan: structuredPlan,
  createdAt: z.string(), createdBy: id,
  /** Task drafts that require a human selection before activation. */
  source: z.literal('task_agent').optional(),
})

/** Plan history and lifecycle facts committed together in one record. */
export const structuredPlanRecord = z.object({
  spaceId: id, ownerPageId: id, level: z.enum(['project', 'task']), revision: z.number().int().nonnegative(),
  versions: z.array(structuredPlanRevision), draftVersion: z.number().int().positive().nullable(),
  activeVersion: z.number().int().positive().nullable(),
  activations: z.array(z.object({ version: z.number().int().positive(), at: z.string(), actorId: id })),
  milestoneAcceptances: z.array(z.object({ version: z.number().int().positive(), milestoneId: id,
    acceptedAt: z.string(), acceptedBy: id, basis: z.string().min(1) })),
  requests: z.array(mutationRequest),
})

/** A prerequisite satisfied by a current candidate submission or completed acceptance. */
export const taskDependency = z.object({ taskId: id, requires: z.enum(['submitted', 'accepted']) })

/** Explicit prerequisite completion requirement. */
export type TaskDependency = z.infer<typeof taskDependency>

/** Authoritative task project links and explicit prerequisites; absent requirements preserve accepted-only legacy records. */
export const taskRelationsRecord = z.object({
  spaceId: id, taskPageId: id, revision: z.number().int().nonnegative(),
  projectIds: z.array(id), primaryProjectId: id.nullable(), dependencyTaskIds: z.array(id),
  dependencies: z.array(taskDependency).optional(),
  /** Non-blocking links to other tasks. They never feed run admission, readiness, or the dependency graph. */
  relatedTaskIds: z.exactOptional(z.array(id)),
  requests: z.array(mutationRequest),
}).superRefine((record, ctx) => {
  if (record.dependencies === undefined) return
  const ids = record.dependencies.map(item => item.taskId)
  if (new Set(ids).size !== ids.length || ids.length !== record.dependencyTaskIds.length
    || ids.some((taskId, index) => taskId !== record.dependencyTaskIds[index])) {
    ctx.addIssue({ code: 'custom', path: ['dependencies'], message: 'dependency requirements must match the unique prerequisite IDs' })
  }
})

/** Persisted logical project metadata. */
export type ProjectRecord = z.infer<typeof projectRecord>
/** Existing resource reference attached to a logical project. */
export type ProjectResourceRef = z.infer<typeof projectResourceRef>
/** Formal project or task plan, independent of execution logs and model todos. */
export type StructuredPlan = z.infer<typeof structuredPlan>
/** Stored formal plan history and activation facts. */
export type StructuredPlanRecord = z.infer<typeof structuredPlanRecord>
/** Stored authoritative task association set. */
export type TaskRelationsRecord = z.infer<typeof taskRelationsRecord>
/** Project aggregate fields accepted on creation or update. Omitted update fields retain their values. */
export interface ProjectFields {
  readonly title?: string
  readonly description?: string
  readonly health?: ProjectRecord['health']
  readonly leadPersonId?: string | null
  readonly memberPersonIds?: readonly string[]
  readonly agentBindings?: readonly { readonly agentId: string; readonly role: string }[]
  /** Null clears the owning team. */
  readonly teamId?: ProjectTeamId | null
  /** Replaces the linked objectives; duplicates collapse. */
  readonly objectiveIds?: readonly ProjectObjectiveId[]
}
/** One project mutation. Existing projects require the displayed revision; creation requires a title. */
export interface ProjectApplyRequest {
  readonly spaceId: string
  readonly actorId: string
  readonly requestId: string
  readonly action: 'create' | 'update' | 'bind_resource' | 'unbind_resource' | 'archive' | 'restore'
  readonly projectId?: string
  readonly expectedRevision?: number
  readonly project?: ProjectFields
  readonly resource?: ProjectResourceRef
  readonly resourceId?: string
}
/**
 * Current authorized project facts. Counts precede pagination; participant roles do not create memberships.
 * Mapped stage completion requires current independent task acceptance and unchanged accepted artifacts.
 */
export interface ProjectOverview extends Omit<ProjectRecord, 'requests'> {
  /** Separately selected candidate evidence and immutable accepted delivery; omitted before the ledger is available. */
  readonly delivery?: ProjectDeliverySummary
  readonly projectId: string
  readonly title: string
  /** Current business tasks; generated milestone and delivery verification stays in execution history. */
  readonly taskIds: readonly string[]
  /** Complete current task attention identities before pagination; runtime blockers may add other visible tasks. */
  readonly attentionTaskIds: readonly string[]
  readonly taskCounts: {
    readonly total: number
    readonly needsAttention: number
    readonly inProgress: number
    readonly notStarted: number
    readonly completed: number
    readonly cancelled: number
  }
  readonly participants: readonly {
    readonly principalId: string
    readonly kind: 'human' | 'ai'
    readonly roles: readonly ('lead' | 'member' | 'agent_binding' | 'assignee' | 'collaborator' | 'executor')[]
    readonly taskIds: readonly string[]
    readonly projectRole: string | null
  }[]
  readonly participantCounts: { readonly total: number; readonly human: number; readonly ai: number }
  readonly phases: readonly {
    readonly id: string
    readonly title: string
    readonly taskIds: readonly string[]
    readonly taskCounts: ProjectOverview['taskCounts']
    readonly state: 'unmapped' | 'not_started' | 'in_progress' | 'needs_attention' | 'completed' }[]
  readonly milestones: readonly {
    readonly id: string
    readonly title: string
    readonly acceptedAt: string | null
    readonly taskIds: readonly string[]
    readonly taskCounts: ProjectOverview['taskCounts']
    readonly state: ProjectOverview['phases'][number]['state'] | 'awaiting_acceptance' | 'accepted' }[]
  readonly progress: { readonly accepted: number; readonly planned: number; readonly ratio: number | null }
}
/** Formal plan mutation. A new plan starts at revision zero; all later writes compare its revision. */
export interface PlanApplyRequest {
  readonly ownerPageId: string
  readonly actorId: string
  readonly requestId: string
  readonly expectedRevision: number
  readonly action: 'create_draft' | 'revise_draft' | 'activate' | 'accept_milestone' | 'adopt_draft' | 'adopt_task_draft'
  /** When adopting, include the milestone of every linked task blueprint. */
  readonly selection?: {
    readonly draftVersion: number
    readonly milestoneIds: readonly string[]
    readonly taskBlueprintIds: readonly string[]
  }
  /** Steps selected from one exact task draft. An empty selection discards the draft. */
  readonly taskSelection?: {
    readonly draftVersion: number
    readonly phaseIds: readonly string[]
  }
  readonly plan?: StructuredPlan
  readonly milestoneId?: string
  readonly basis?: string
}
/** Readable plan history with explicit status for every immutable version. */
export interface StructuredPlanState extends Omit<StructuredPlanRecord, 'requests' | 'versions'> {
  readonly versions: readonly (StructuredPlanRecord['versions'][number] & { readonly status: 'draft' | 'active' | 'superseded' })[]
}
/** A retained formal-plan mutation receipt visible only to its recorded actor. */
export type StructuredPlanRequestReceipt = Readonly<z.infer<typeof mutationRequest>>
/** Replace the supplied task relation sets; omitted sets retain their current values. */
export interface TaskRelationsRequest {
  readonly taskPageId: string
  readonly actorId: string
  readonly requestId: string
  readonly expectedRevision: number
  readonly projectIds?: readonly string[]
  readonly primaryProjectId?: string | null
  /** Legacy prerequisite IDs; each requires acceptance. Cannot accompany dependencies. */
  readonly dependencyTaskIds?: readonly string[]
  /** Explicit replacement requirements. Cannot accompany dependencyTaskIds. */
  readonly dependencies?: readonly TaskDependency[]
  /** Replaces the non-blocking related tasks. Related tasks never block or admit a run and may form cycles. */
  readonly relatedTaskIds?: readonly string[]
}
/** Task associations filtered against current page access. */
export type TaskRelations = Omit<TaskRelationsRecord, 'requests' | 'dependencies' | 'relatedTaskIds'> & {
  readonly dependencies: readonly TaskDependency[]
  /** Readable non-blocking related tasks. */
  readonly relatedTaskIds: readonly string[]
}
