/**
 * Public types and browser-safe prose validation for the space ledger.
 * Remote signatures import this subpath rather than the service module.
 * @module @moonweaveai/orsus-space/types
 */

import { z } from 'zod'
import type { ReferenceView, ReferenceSourceGroup } from './reference-spec.ts'
export type { ReferenceView, ReferenceSourceGroup, ReferenceClaimView, ReferenceOwner, ReferenceClaimId, ReferenceRelationId } from './reference-spec.ts'
import type { TaskOutputView } from './task-output-view.ts'
export type { VerificationTargetView, VerificationHistory } from './verification-types.ts'
export type { VerificationTargetId, VerificationCaseId, VerificationAttemptId } from './verification-records.ts'
export type { TaskOutputView, TaskOutputHistoryPage } from './task-output-view.ts'
export type { RunExecutionResource, RunArtifactRecord, RunArtifactInput, RunWritePreconditions } from './run-resources.ts'
export type { NativeCommandRequest } from './native-command-spec.ts'
import type { ProjectOverview, StructuredPlanState, TaskRelations } from './workstreams.ts'
export type { ProjectApplyRequest, ProjectFields, ProjectOverview, ProjectRecord, ProjectResourceRef, PlanApplyRequest, StructuredPlan, StructuredPlanState, TaskRelationsRequest, TaskRelations, TaskDependency, ProjectTeamId, ProjectObjectiveId } from './workstreams.ts'
export { projectResourceRef, structuredPlan } from './workstreams.ts'
import { parseContentReferenceLink } from './references.ts'

import type { ActivityOrigin, RecordExecutionSnapshot, PageVisitRecord, AgentRecord, AssignmentRecord, AuditRecord, BlockStyleRecord, CheckReportRecord, CommentRecord, ConflictRecord, CursorRecord, DependencyRecord, GrantRecord, MemberRecord, MountRecord, NoticeRecord, PageRecord, PreviewRecord, PrincipalRecord, ProjectionRecord, PropertyValueRecord, RevisionRecord, SpaceRecord, ReceiptRecord, RunRecord, AcceptanceRecord, TriggerRecord, WorkSetRecord, CitationRecord, DatabaseRecord, ViewRecord, PlanItemRecord, CredentialRecord, PageMetaRecord, TaskMetaRecord } from './spec.ts'
import type { DetailedBuckets, TaskBuckets, TaskProgress } from './tasks.ts'
import type { TaskAcceptanceState, TaskHistoricalAcceptanceState, TaskWorkingCopyDrift } from './task-acceptance.ts'
export type { PropertyOptionSaveRequest, PropertyOptionMergeRequest, PropertyOptionRemoveRequest, PropertyOptionResult,
  ActivityEntry, BulkTaskOperation, BulkTaskRequest, BulkTaskItemResult, BulkTaskResult, StopAttemptRequest } from './work-types.ts'
export type { TaskActivityItem, TaskActivityPage } from './task-activity.ts'
export type { TaskOutcomeFacts, CheckSummary, LineChangeCounts } from './task-outcome.ts'
export { DISPLAY_STATUSES, displayStatus, statusTargets } from './tasks.ts'
export type { DisplayStatus, StatusTarget, TransitionRoute } from './tasks.ts'
export { TASK_KEY_PREFIX, deriveTaskKeyPrefix, formatTaskKey } from './task-key.ts'
export { optionIdsOf, formatOptionIds } from './property-options.ts'
export type { AuditOrigin } from './spec.ts'
export type { TaskAcceptanceState, TaskAcceptanceReason, TaskHistoricalAcceptanceState, TaskWorkingCopyDrift } from './task-acceptance.ts'
export type { TaskEvidenceCandidateId, TaskEvidenceCandidate, TaskEvidenceCandidateRecord, TaskEvidenceInputBinding } from './task-candidate.ts'
export type { TaskEvidenceReadId, TaskEvidenceRead, TaskEvidenceReadRecord, TaskEvidenceReadRequest } from './task-evidence-read.ts'
/** Generated milestone or delivery verification owned by one retained project execution. */
export type TaskVerificationFor = NonNullable<TaskMetaRecord['verificationFor']>

export type {
  AgentAvatar, AgentRecord, BlobRecord, CommentRecord, ConflictRecord, GrantAction, GrantRecord, MemberRecord, MemberRole,
  MountRecord, PageRecord, PreviewRecord, PrincipalRecord, ProjectionRecord, ProseBlock,
  ReferenceRecord, RevisionRecord, SpaceRecord, SpaceSettings,
  ReceiptRecord, RunRecord, RecordExecutionSnapshot, AcceptanceRecord, WorkSetRecord, CitationRecord, CursorRecord,
  TriggerRecord, DependencyRecord, CheckReportRecord,
  PageVisitRecord, NoticeRecord, BlockStyleRecord, AssignmentRecord, AuditRecord, ActivityOrigin,
  DatabaseRecord, ViewRecord, PlanItemRecord, CredentialRecord, PageMetaRecord, TaskMetaRecord,
} from './spec.ts'
export type { DetailedBuckets, TaskBuckets, TaskProgress, TaskStatus } from './tasks.ts'
export { TASK_STATUSES, transitionTask } from './tasks.ts'
export { contentReferenceLink, parseContentReferenceLink, spaceContentAnchor, spaceContentReference } from './references.ts'
export type { SpaceContentReference, SpaceContentAnchor } from './references.ts'

export type {
  SavedViewConfig, PropertyRef, SortSpec, FilterSpec, FilterClause, CapacitySource, MemberFilter, AutomationRef, ActivityKind,
  TableViewConfig, ListViewConfig, BoardViewConfig, GanttViewConfig, CalendarViewConfig, WorkloadViewConfig, FormViewConfig,
  ActivityViewConfig, ViewConfig, ViewJson,
} from './view-config.ts'
export type { LegacyViewKind } from './view-config.ts'
export { LEGACY_VIEW_KINDS, isLegacyViewKind, matchesFilter } from './view-config.ts'
export type { SpaceMemberRef, SpaceResidentId } from './properties.ts'
export {
  UNASSIGNED_MEMBER_KEY, memberRefKey, memberValueProblem, parseMemberValue, formatMemberValue, legacyAssigneeMembers,
  memberGroupKeys, matchesMemberFilter,
} from './properties.ts'

/** Revision-bound comment fields. Explicit mentions are validated against the space directory. */
export interface AddCommentInput {
  readonly pageId: string
  readonly revisionId: string
  readonly anchor: string
  readonly anchorUnit?: CommentRecord['anchorUnit']
  readonly body: string
  readonly authorId: string
  readonly parentId?: string | null
  readonly attachments?: readonly CommentRecord['attachments'][number][]
  readonly mentionedPrincipalIds?: readonly string[]
  readonly selection?: {
    readonly quote: string
    readonly ranges: readonly { readonly blockId: string; readonly start: number; readonly end: number }[]
  } | null | undefined
}

/** Agent settings. A new agent also creates its page. */
export interface UpsertAgentInput {
  readonly spaceId: string
  /** Human authorizing the change; omitted only by trusted Host callers acting as the local owner. */
  readonly actorId?: string
  readonly agentId?: string
  /** Required when renaming an existing agent; compared with its page title. */
  readonly expectedName?: string
  readonly name: string
  readonly duty: string
  readonly instructions: string
  readonly modelId: string
  readonly toolPreset: string
  readonly mayOwnTasks: boolean
  readonly readableScope?: AgentRecord['readableScope']
  readonly writableScope?: AgentRecord['writableScope']
  readonly collaboratorIds?: readonly string[]
  readonly access?: AgentRecord['access']
  readonly shareLevel?: AgentRecord['shareLevel']
  readonly avatar: AgentRecord['avatar']
}

/** Reserved view field identifiers backed by page state, never user property values. */
export const databaseSystemFields = {
  assignee: '$assigneeAgentId', status: '$status', project: '$projectId', priority: '$priority',
} as const

/** Exact readable contents presented for record execution approval. */
export interface RecordRunReview {
  executionRoot: { pageId: string; title: string } | null
  command: { mountId: string; command: string } | null
  title: string
  agentId: string
  agentName: string
  instruction: string
  inputs: { pageId: string; revisionId: string; title: string; mediaType: string }[]
  sessionId: string | null
  /**
   * Present for a directory agent: the only pages the run can reach, each also subject to the authorizer's current
   * access. Writable pages are also readable.
   */
  pageAccess?: {
    readable: { pageId: string; title: string }[]
    writable: { pageId: string; title: string }[]
  }
}

/** A confirmation preview or a held run with its durable execution inputs. */
export type RecordRunPreparation = { review: RecordRunReview } & (
  | { previewId: string; run: null; workSet: null; execution: null }
  | { previewId: null; run: RunRecord & { id: string }; workSet: WorkSetRecord & { id: string }; execution: RecordExecutionSnapshot }
)

const id = z.string().min(1)
const textColor = z.enum(['default', 'muted', 'brown', 'orange', 'yellow', 'green', 'blue', 'accent', 'pink', 'red'])
const textStyles = z.array(z.object({
  start: z.number().int().nonnegative(), end: z.number().int().positive(),
  color: textColor.optional(), backgroundColor: textColor.optional(),
})).optional()

/** Structured prose blocks with explicit button actions and referenced targets. */
const proseLeafBlock = z.discriminatedUnion('type', [
  z.object({ id, type: z.literal('paragraph'), text: z.string(), textStyles }),
  z.object({ id, type: z.literal('heading'), level: z.union([z.literal(1), z.literal(2), z.literal(3)]), text: z.string(), textStyles }),
  z.object({ id, type: z.literal('list'), ordered: z.boolean(), text: z.string(), textStyles, indent: z.number().int().nonnegative().optional() }),
  z.object({ id, type: z.literal('code'), language: z.string().nullable(), text: z.string() }),
  z.object({ id, type: z.literal('quote'), text: z.string(), textStyles }),
  z.object({ id, type: z.literal('databaseView'), databasePageId: id, viewId: id.nullable().default(null) }),
  z.object({ id, type: z.literal('reference'), pageId: id }),
  z.object({ id, type: z.literal('linkedContent'), url: z.string().refine(value => value === '' || parseContentReferenceLink(value) !== null,
    'linked content requires a portable workspace reference'), label: z.string(),
  display: z.enum(['reference', 'card', 'full']), width: z.enum(['quarter', 'third', 'half', 'full']) }),
  z.object({ id, type: z.literal('diagram'), format: z.enum(['mermaid', 'echarts']), source: z.string(), title: z.string(),
    width: z.enum(['third', 'half', 'full']) }),
  z.object({ id, type: z.literal('todo'), checked: z.boolean(), text: z.string(), textStyles, indent: z.number().int().nonnegative().optional() }),
  z.object({ id, type: z.literal('bookmark'), uri: z.string(), title: z.string(), display: z.enum(['link', 'mention', 'bookmark', 'embed']).optional(), description: z.string().optional() }),
  z.object({
    id, type: z.literal('button'), label: z.string(),
    action: z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('start-task'), taskPageId: id }),
      z.object({ kind: z.literal('open-page'), pageId: id }),
    ]).nullable().default(null),
  }),
  z.object({ id, type: z.literal('columns'), left: z.string(), right: z.string() }),
  z.object({ id, type: z.literal('table'), rows: z.array(z.array(z.string())) }),
  z.object({ id, type: z.literal('synced'), sourcePageId: id, blockId: id }),
  z.object({ id, type: z.literal('agentEmbed'), agentId: id }),
  z.object({ id, type: z.literal('divider') }),
  z.object({ id, type: z.literal('equation'), text: z.string() }),
  z.object({ id, type: z.literal('image'), uri: z.string(), title: z.string() }),
  z.object({ id, type: z.literal('video'), uri: z.string() }),
  z.object({ id, type: z.literal('file'), uri: z.string(), title: z.string() }),
])

/** Nested blocks retain their own identities and complete typed payloads. */
export type StructuredProseBlock = z.infer<typeof proseLeafBlock>
  | { id: string; type: 'toggle'; text: string; children?: StructuredProseBlock[] | undefined }
  | { id: string; type: 'callout'; tone: 'info' | 'warn'; text: string; icon?: string | null | undefined; children?: StructuredProseBlock[] | undefined }

/** Parse stored prose and nested blocks, including legacy blocks without children. */
export const proseBlock: z.ZodType<StructuredProseBlock> = z.union([
  proseLeafBlock,
  z.object({ id, type: z.literal('toggle'), text: z.string(), children: z.array(z.lazy(() => proseBlock)).optional() }),
  z.object({ id, type: z.literal('callout'), tone: z.enum(['info', 'warn']), text: z.string(), icon: z.string().nullable().optional(), children: z.array(z.lazy(() => proseBlock)).optional() }),
])

/** An editable definition belongs to a page itself or to its database rows. */
export interface PropertyDefinitionRequest {
  readonly icon?: string | null
  readonly pageId: string
  readonly scope: 'page' | 'database'
  readonly previewId?: string | null
  readonly actorId: string
  readonly expectedRevision: number
  readonly propertyId?: string
  readonly name: string
  readonly type: DatabaseRecord['properties'][number]['type']
  /** Whether a `member` property admits several members; ignored for other types and false when absent. */
  readonly multiple?: boolean
}

/** Remove a definition and its stored values using the displayed schema revision. */
export interface RemovePropertyDefinitionRequest {
  readonly pageId: string
  readonly scope: 'page' | 'database'
  readonly previewId?: string | null
  readonly actorId: string
  readonly expectedRevision: number
  readonly propertyId: string
}

/** A property definition is unchanged until its preview is approved. */
export type PropertyDefinitionResult = { readonly previewId: string; readonly propertyId: null; readonly revision: null }
  | { readonly previewId: null; readonly propertyId: string; readonly revision: number }

/** A property removal is unchanged until its preview is approved. */
export type RemovePropertyDefinitionResult = { readonly previewId: string; readonly revision: null }
  | { readonly previewId: null; readonly revision: number }

/** A stored value or a pending edit-policy confirmation. */
export type PropertyValueResult = { readonly previewId: string; readonly stored: false }
  | { readonly previewId: null; readonly stored: true }

/**
 * An agent whose identity another service owns, such as a resident created in the organization. Space stores only its id
 * as a task or record assignee and reads these facts from the registered {@link SpaceAgentDirectory} on each use.
 */
export interface SpaceDirectoryAgent {
  /** Identity stored as `assigneeAgentId`; it differs from every Space `AgentRecord` id. */
  readonly id: string
  readonly name: string
  /** Page anchoring the agent in its Space. Read access to it gates listing the agent and assigning it. */
  readonly pageId: string
  /** Only an `active` agent accepts a new assignment; the others stay listed so earlier assignments keep their name. */
  readonly status: 'active' | 'paused' | 'archived'
  /**
   * Set by Space on agents it returns: true while the agent is `active` and its directory supplies
   * {@link SpaceAgentDirectory.runs}, so a person may start a run for it. Directories leave it unset.
   */
  readonly runnable?: boolean
}

/** A tool definition that a directory run host admits by object identity. */
export interface SpaceDirectoryRunTool {
  readonly name: string
}

/** One run tool and what a call of it does, so the owner applies its restrictions for that effect. */
export interface SpaceDirectoryRunGrantedTool {
  /** Exact registered definition. A copy or a same-named definition is not admitted. */
  readonly definition: SpaceDirectoryRunTool
  /** `write` when any call of the tool can change stored state. */
  readonly effect: 'read' | 'write'
}

/** The tools one open directory run adds to its dedicated Session. */
export interface SpaceDirectoryRunToolGrant {
  readonly agentId: string
  readonly sessionId: string
  readonly tools: readonly SpaceDirectoryRunGrantedTool[]
  /**
   * Check the run at the time of one tool call.
   * @returns whether the run still grants its pages.
   */
  readonly open: () => boolean
}

/** The owner's standing admission of one run's tools. */
export interface SpaceDirectoryRunGrant {
  /** Withdraw only this admission. */
  withdraw(): void
  /**
   * Check synchronously, while a running tool body stores its change, that the owner still allows that change.
   * @param tool - admitted definition whose body is running.
   * @returns the owner's reason for refusing, or undefined when the change may be stored.
   */
  refusal(tool: SpaceDirectoryRunTool): string | undefined
}

/** Runtime of directory agents that can execute task runs. */
export interface SpaceDirectoryRunHost {
  /**
   * Open the agent's Session dedicated to one run, applying every restriction the owner applies to that agent.
   * Repeating the call for one run returns the same Session, and the Session is never one the agent uses otherwise.
   * @param agentId - directory agent executing the run.
   * @param runId - run the Session belongs to.
   * @returns the live Session's identity.
   * @throws when the owner refuses the agent new work.
   */
  openSession(agentId: string, runId: string): Promise<string>
  /**
   * Report whether the owner's standing limits let the agent both read and write pages. Space refuses to start or
   * resume a run otherwise.
   * @param agentId - directory agent.
   * @returns false when every such run could only fail.
   */
  canWork(agentId: string): boolean
  /**
   * Admit exactly these definitions in exactly this Session although they carry no plugin permission. The owner's
   * other restrictions still apply to them, and every other tool is unaffected. The owner keeps refusing them while
   * the agent itself is refused tool use or `open` is false.
   * @param grant - Session, definitions, and use-time run check.
   * @returns the admission's withdrawal and commit-time check.
   */
  grantTools(grant: SpaceDirectoryRunToolGrant): SpaceDirectoryRunGrant
}

/** Owner of agent identities that Space does not store. */
export interface SpaceAgentDirectory {
  /**
   * Read the current agents of one Space. Space calls this synchronously during reads and writes, so it must be cheap.
   * @param spaceId - Space whose agents to list.
   * @returns every agent belonging to that Space, archived ones included.
   */
  list(spaceId: string): readonly SpaceDirectoryAgent[]
  /**
   * Read one agent of a Space without building the whole list. Permission checks call this once per page, so its cost
   * must not grow with the number of agents. It answers exactly what {@link list} holds for that id; without it, Space
   * searches the list.
   * @param spaceId - Space the agent must belong to.
   * @param agentId - any principal or agent identity, including one this owner does not know.
   * @returns the agent, or undefined when {@link list} of that Space holds no agent with this id.
   */
  get?(spaceId: string, agentId: string): SpaceDirectoryAgent | undefined
  /** Absent when this owner cannot execute task runs; Space then refuses to start them. */
  readonly runs?: SpaceDirectoryRunHost
  /**
   * Create an agent for a Space's accountable owner. Absent when this owner creates no agents; Space then refuses.
   * @param spaceId - Space the agent belongs to.
   * @param request - validated agent profile; repeat a failed call with the same `requestId` and fields.
   * @returns the created agent and the page that anchors it in the Space.
   * @throws the owner's typed refusal, for example when the creator holds no management authority.
   */
  create?(spaceId: string, request: SpaceDirectoryAgentRequest): Promise<SpaceDirectoryAgentCreated>
}

/** An agent that a {@link SpaceAgentDirectory} created: its identity, the page that anchors it in the Space, and its revision. */
export interface SpaceDirectoryAgentCreated {
  readonly id: string
  readonly pageId: string
  readonly revision: number
}

/** Profile of an agent that a {@link SpaceAgentDirectory} creates. */
export interface SpaceDirectoryAgentRequest {
  /** Caller-minted identity of this creation. */
  readonly requestId: string
  readonly name: string
  /** Model route as `provider/model`. */
  readonly model: string
  /** Instructions given to the agent. */
  readonly systemPrompt: string
  /** Permission preset of the owner's plugin catalog: `careful`, `balanced`, or `hands-off`. */
  readonly permissionPreset: string
}

/** One space as a client renders it. */
export interface SpaceSnapshot {
  /** Exact selected outputs, filtered by current revision access; history is paged separately. */
  readonly taskOutputs?: readonly TaskOutputView[]
  readonly projects: readonly ProjectOverview[]
  readonly structuredPlans: readonly StructuredPlanState[]
  readonly taskRelations: readonly TaskRelations[]
  readonly space: SpaceRecord & { readonly id: string }
  readonly pages: (PageRecord & { readonly id: string })[]
  /** Authorized ordinary pages; verification ancestry is classified before current reader filtering. */
  readonly navigationPageIds?: readonly string[]
  /** Readable heads and displayed fixed revisions; pageRevisions supplies complete historical metadata. */
  /**
   * Head, pinned, and predecessor revisions. A view sent to a client marks a left-out body with `bodyOmitted`, empties
   * `text` and `blocks`, and keeps a `preview` of head revisions; `pageRevision` returns the body.
   */
  readonly revisions: (RevisionRecord & { readonly id: string; readonly bodyOmitted?: true; readonly preview?: string })[]
  readonly agents: (AgentRecord & { readonly id: string })[]
  /** Agents owned by another service whose anchor page the viewer can read; they have no `AgentRecord` here. */
  readonly directoryAgents?: readonly SpaceDirectoryAgent[]
  readonly comments: (CommentRecord & { readonly id: string })[]
  /**
   * Names of the directory agents that wrote one of `comments`, including those without an anchor page in this ledger,
   * which `directoryAgents` cannot list.
   */
  readonly commentAuthors?: readonly { readonly id: string; readonly name: string }[]
  readonly references: ReferenceView[]
  /** Incoming canonical relations grouped once per visible source and target. */
  readonly referenceSources?: readonly ReferenceSourceGroup[]
  readonly grants: (GrantRecord & { readonly id: string })[]
  readonly members: MemberRecord[]
  readonly progress: TaskProgress
  readonly buckets: TaskBuckets
  readonly receipts: (ReceiptRecord & { readonly id: string })[]
  readonly runs: (RunRecord & { readonly id: string })[]
  readonly acceptances: (AcceptanceRecord & { readonly id: string })[]
  readonly workSets: (WorkSetRecord & { readonly id: string })[]
  readonly citations: (CitationRecord & { readonly id: string })[]
  readonly databases: DatabaseRecord[]
  readonly views: (ViewRecord & { readonly id: string })[]
  readonly propertyValues: (PropertyValueRecord & { readonly id: string })[]
  readonly planItems: (PlanItemRecord & { readonly id: string })[]
  readonly credentials: (Pick<CredentialRecord, 'principalId' | 'name' | 'role' | 'spaceId' | 'email' | 'inviteToken'> & {
    readonly pendingInvitation?: boolean
  })[]
  readonly pageMeta: (PageMetaRecord & { readonly pageId: string })[]
  readonly taskMeta: (TaskMetaRecord & {
    readonly pageId: string
    /** Manual lifecycle actions allowed for this reader and task stage. */
    readonly humanActions?: import('./teams.ts').TeamTask['humanActions']
    readonly currentAcceptance?: TaskAcceptanceState
    readonly historicalAcceptance?: TaskHistoricalAcceptanceState
    readonly workingCopy?: TaskWorkingCopyDrift | null
  })[]
  /** Accepted plan-item weight over the current plan. Null when this space has no plan items. */
  readonly planProgress: TaskProgress | null
  readonly mounts: (MountRecord & { readonly id: string })[]
  readonly principals: (PrincipalRecord & { readonly id: string })[]
  /** Confirmation review fields exclude the host-only payload fingerprint. */
  readonly previews: (Omit<PreviewRecord, 'payload'> & { readonly id: string })[]
  readonly conflicts: (ConflictRecord & { readonly id: string })[]
  readonly projection: (ProjectionRecord & { readonly id: string }) | null
  /** Current viewer’s explicit visits, newest first and filtered by current page access. */
  /** Active readable pages on which the viewer currently has comment permission. */
  readonly commentablePageIds: readonly string[]
  /** Active pages on which the viewer has write permission; these are also eligible page parents. */
  readonly creatableParentPageIds: readonly string[]
  /** Whether the viewer may create a page at the space root. */
  readonly canCreateRoot: boolean
  readonly recentVisits: (PageVisitRecord & { readonly id: string })[]
  readonly cursors: (CursorRecord & { readonly id: string })[]
  readonly triggers: (TriggerRecord & { readonly id: string })[]
  readonly dependencies: (DependencyRecord & { readonly id: string })[]
  readonly checkReports: (CheckReportRecord & { readonly id: string })[]
  readonly notices: (NoticeRecord & { readonly id: string })[]
  readonly blockStyles: (BlockStyleRecord & { readonly id: string })[]
  readonly assignments: (AssignmentRecord & { readonly id: string })[]
  readonly audits: (AuditRecord & { readonly id: string })[]
}

/** A read that finished. Denied and missing use the same sentence for a member. */
export interface ReadResult {
  readonly status: 'full' | 'partial' | 'denied' | 'missing'
  readonly message: string | null
  readonly pageId: string | null
  readonly revisionId: string | null
  readonly path: string | null
  readonly range: { readonly start: number; readonly end: number } | null
  readonly text: string | null
}

/** Statistics for one viewer. Usage fields stay null until a provider reports them. */
export interface SpaceStats {
  readonly buckets: DetailedBuckets
  readonly progress: TaskProgress | null
  readonly overdue: number
  readonly recheck: number
  readonly durationMs: number
  readonly usageCalls: number | null
  readonly usageTokens: number | null
  readonly usageCost: number | null
}

/** Current readable location of a conversation; hidden ancestors never expose titles or ids. */
export interface SessionLocation {
  readonly spaceTitle: string
  readonly project: { readonly id: string; readonly title: string | null; readonly directoryWorkspaceId: string } | null
  readonly pages: readonly { readonly id: string; readonly title: string }[]
  readonly incomplete: boolean
}

/** Agent identity and authorized page location for a session started from this ledger. */
export interface SessionBinding {
  readonly pageId: string
  readonly purpose: 'conversation' | 'mention' | 'task' | 'legacy'
  readonly sessionId: string
  readonly agentId: string
  readonly spaceId: string
  readonly name: string
  readonly avatar: AgentRecord['avatar']
  /** Sequence-ordered assignments; a null agent withholds inaccessible or deleted identity metadata. */
  readonly identityHistory?: readonly {
    readonly seqFrom: number
    readonly agent: { readonly id: string; readonly name: string; readonly avatar: AgentRecord['avatar'] } | null
  }[]
  readonly location: SessionLocation
}

/** Supported property types shared by durable definitions and their editors. */
export const databasePropertyTypes = ['text', 'number', 'select', 'multi-select', 'status', 'date', 'person', 'file', 'checkbox', 'url', 'email',
  'phone', 'member', 'formula', 'relation', 'rollup', 'created-time', 'created-by', 'last-edited', 'unique-id', 'button'] as const

export { STANDARD_TASK_PROPERTIES, STANDARD_TASK_PROPERTY_IDS } from './standard-task-properties.ts'
export type { TeamDispatchRecord, TeamMessageAttachment } from './spec.ts'
export type { TeamMember, TeamTask, TeamTaskGroup, TeamTaskPage } from './teams.ts'
export { teamMembers, teamTasks, teamTaskPage } from './teams.ts'
export { applySnapshotChanges, isProseLine, snapshotView, SnapshotViews } from './snapshot-view.ts'
export type { SnapshotChanges, SnapshotReceiptBounds, SnapshotRowRun, SnapshotUpdate } from './snapshot-view.ts'

/** A committed message creates a task only after Send; reuse requestId after a lost response. */
export interface TeamMessageRequest {
  readonly spaceId: string
  readonly requestId: string
  readonly actorId: string
  readonly targetPrincipalId: string
  readonly text: string
  readonly sourceSessionId?: string | null
  readonly contextPageIds?: readonly string[]
  readonly attachments?: readonly import('./spec.ts').TeamMessageAttachment[]
}

/** A permission-filtered activity row with an optional affected page or project file. */
export interface TeamActivity {
  readonly id: string
  readonly actorId: string
  readonly actorName: string
  readonly action: string
  readonly at: string
  readonly detail: string
  readonly target: { readonly pageId: string; readonly title: string; readonly kind: 'page' | 'project-file'; readonly relativePath: string | null } | null
  /**
   * Resident ledger entry and Session event that caused an Agent action. Present only when the producer recorded it and a
   * registered {@link ActivityOriginAccess} reader accepted the viewer at read time; absent otherwise.
   */
  readonly origin?: ActivityOrigin
  /** Session tool call that caused the operation; present only for the member who made it and for Space owners and admins. */
  readonly toolCall?: { readonly sessionId: string; readonly toolCallId: string }
  /** Outcome of the operation; rows recorded before outcomes existed read as `applied`. */
  readonly result: 'applied' | 'pending' | 'denied' | 'refused' | 'undone'
  readonly kind?: 'routine' | 'sensitive' | 'never'
  /** Member, approval reference, or allowance that permitted a sensitive operation. */
  readonly allowedBy?: string
  /** Member an agent performed the operation for. */
  readonly forMember?: string
  readonly source?: 'ui' | 'agent' | 'system'
  /** True when the row stores a command that reverses it and it has not been undone. */
  readonly undoable: boolean
  /** Workspace entity the operation changed; present on rows written by the workspace domain. */
  readonly entity?: { readonly kind: string; readonly id: string; readonly label?: string }
  /** Localizable message of the operation; present on rows written by the workspace domain. */
  readonly text?: { readonly key: string; readonly params?: Readonly<Record<string, string | number | boolean>> }
  /** Inbox item that asked for approval of the operation. */
  readonly itemId?: string
}

/**
 * Read-time access check for the ledger entry and Session behind a {@link TeamActivity} origin.
 * @param origin - producer association stored on the activity row.
 * @param viewer - active member reading the activity and the Space the row belongs to.
 * @returns true when the viewer may read both the ledger entry and, when present, its Session.
 */
export type ActivityOriginAccess = (origin: ActivityOrigin, viewer: { readonly spaceId: string; readonly actorId: string }) => boolean

/**
 * Whether an activity row about `entity` must not quote it for this viewer now, for example while its content is
 * deleted. A rule answers from current state, so the quote returns when the content does.
 */
export type ActivityQuoteRule = (
  entity: { readonly kind: string; readonly id: string }, viewer: { readonly spaceId: string; readonly actorId: string },
) => boolean

/** A page of durable activity, newest first. */
export interface TeamActivityPage {
  readonly items: readonly TeamActivity[]
  readonly nextCursor: string | null
}

/** A permission-filtered overview and the first page of each task group. */
export interface TeamOverview {
  /** Complete authorized task identities requiring attention, independent of group pagination. */
  readonly attentionTaskIds: readonly string[]
  readonly members: readonly (import('./teams.ts').TeamMember & { readonly recentActivity: readonly TeamActivity[] })[]
  readonly groups: readonly import('./teams.ts').TeamTaskPage[]
  readonly activity: TeamActivityPage
}

/** Revision metadata returned without copying a historical document body. */
export type PageRevisionSummary = Omit<RevisionRecord, 'text' | 'blocks'> & { readonly id: string }

/** Newest-first revision metadata with a sequence cursor unaffected by new edits. */
export interface PageRevisionsPage {
  readonly items: readonly PageRevisionSummary[]
  readonly nextBeforeSequence: number | null
}
export type { AccessRequestRecord, AccessTargetKind } from './access-requests.ts'
export type { BlockAuthor } from './page-docs.ts'
