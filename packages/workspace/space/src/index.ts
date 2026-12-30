import type {} from '@moonweaveai/orsus-settings/types'
/**
 * Product space ledger (`ctx.spaceRegistry`).
 * Project bytes stay on the mounted directory. A page records the intersection
 * when it points at one of those paths. Notes, tasks, and agents stay in this
 * ledger only. An @-mention emits `space/comment-mentioned` and does not write
 * a reply; the space controller performs that reply in a real session.
 * @module @moonweaveai/orsus-space
 */

import { isDeepStrictEqual } from 'node:util'
import { distinctTaskOutputs, type TaskOutputView, type TaskOutputHistoryPage } from './task-output-view.ts'
import { createHash, randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto'
import { posix, win32 } from 'node:path'
import { hostname } from 'node:os'
import { assertNever, type JsonValue } from '@moonweaveai/orsus-util-values'
import { Context, Service, symbols } from '@moonweaveai/cordis'
import type { Domain, DomainTransaction, KvTable } from '@moonweaveai/orsus-storage-domain'
import { readNativeCommand, runNativeCommand as executeNativeCommand, type NativeCommandRequest, type NativeCommandRecord } from './native-commands.ts'
import type { RunExecutionResource, RunArtifactRecord, RunArtifactInput, RunWritePreconditions, RunRevalidationPreconditions } from './run-resources.ts'
import { currentRunArtifacts } from './run-resources.ts'
import { ReferenceClaimId, type ReferenceClaimRecord, type ReferenceOwner, type ReferenceRelationRecord, type ReferenceView,
  type ReferenceSourceGroup } from './reference-spec.ts'
import { canonicalReference, stageReferenceClaim, type ReferenceWriteStore } from './reference-ledger.ts'
import { groupReferenceSources, projectReferences, type ReferenceQuery } from './reference-query.ts'
import { spaceReferenceMigration } from './reference-migration.ts'
import type { DataReference } from '@moonweaveai/orsus-data-tree'
import { TaskEvidenceReadId, taskEvidenceReadRecord, taskEvidenceReadDurable, type TaskEvidenceRead, type TaskEvidenceReadRequest,
  type TaskEvidenceReadRecord } from './task-evidence-read.ts'
import { makeTaskEvidenceCandidate, type TaskEvidenceCandidate, type TaskEvidenceCandidateId,
  type TaskEvidenceCandidateSelection, type TaskEvidenceCandidateAdoption, type TaskEvidenceInputBinding } from './task-candidate.ts'
import { AcceptanceOutbox, type AcceptanceEvent } from './acceptance-outbox.ts'
import { AcceptanceEventId, type AcceptanceConsumerId } from './acceptance-outbox-records.ts'
import { DeliveryBaselines, type DeliveryBaselineId, type ProjectDeliveryState, type DeliveryBaselineRecord, type DeliveryAcceptanceRecord, type DeliveryAcceptanceId } from './delivery-baseline.ts'
import { Verifications } from './verification.ts'
import type { EnsureVerificationCase, VerificationTargetView, VerificationHistory, LegacyVerificationMapping,
  VerificationProducerAdmission } from './verification-types.ts'
import { VerificationTargetId, type VerificationAttemptId, type VerificationCaseId,
  type VerificationAttachmentId, type VerificationAttachmentRecord, type VerificationCaseRecord } from './verification-records.ts'
import { currentTaskAcceptance, acceptanceRequirementDigest, historicalTaskAcceptance, taskWorkingCopyDrift, taskEvidenceBindingMatches,
  type TaskWorkingCopyDrift, type TaskAcceptanceInput, type TaskAcceptanceState, type TaskHistoricalAcceptanceState, type TaskAcceptanceBaselineResolver, sameEvidencePins } from './task-acceptance.ts'
import { WorkstreamLedger } from './workstream-ledger.ts'
import { deletePublicComments, type PublicComment, PublicDocumentLinks, revokeDocumentLinks, revokeSpaceDocumentLinks, spacePublicDocuments } from './public-document-links.ts'
export { PublicDocumentLinkError, spacePublicDocuments } from './public-document-links.ts'
import type { PublicCommentRecord, PublicDocumentLinkRecord } from './public-document-link-record.ts'
import { phaseTaskEvidencePrerequisites } from './phase-task-prerequisites.ts'
import type { ProjectApplyRequest, ProjectOverview, ProjectRecord, PlanApplyRequest, StructuredPlanRequestReceipt,
  StructuredPlanState, TaskDependency, TaskRelationsRequest, TaskRelations, ProjectTeamId, ProjectObjectiveId } from './workstreams.ts'
import { mentionedAgent } from './mention.ts'
import { DEFAULT_TRASH_RETENTION_DAYS, DocsStateError, blockAuthors as attributeBlockAuthors, normalizeSpaceName,
  type BlockAuthor } from './page-docs.ts'
import { ACCESS_LEVEL_ACTIONS, type AccessRequestRecord, type AccessTargetKind } from './access-requests.ts'
import { introducedReferences, pageReferenceOccurrences, parseContentReferenceLink, spaceContentAnchor } from './references.ts'
import { removeSpaceBlob, writeSpaceBlob } from './blob-file.ts'
import { UndoOperations, pageInverseInput, type UndoCommand, type UndoHandler } from './undo.ts'
import { pageMutationRevision, type PageWritePreconditions, type SpaceWritePreconditions } from './mutation.ts'
import {
  defaultSettings,
  normalizePageTitle,
  pageRecord,
  spaceSettings,
  databaseProperty,
  propertyOption,
  type PropertyOption,
  viewRecord,
  spaceDomainSpec,
  type AgentRecord,
  type TeamDispatchRecord,
  type BlobRecord,
  type CommentRecord,
  type ConflictRecord,
  type GrantAction,
  type GrantRecord,
  type MemberRecord,
  type MountRecord,
  type PageRecord,
  type PageVisitRecord,
  type PlanItemRecord,
  type PreviewRecord,
  type PrincipalRecord,
  type ProjectionRecord,
  type PropertyValueRecord,
  type ProseBlock,
  type ReceiptRecord,
  type ReferenceRecord,
  type RevisionRecord,
  type RunRecord,
  type RecordExecutionSnapshot,
  type SpaceRecord,
  type StageEventRecord,
  type CursorRecord,
  type TriggerRecord,
  type CheckReportRecord,
  type NoticeRecord,
  type SearchIndexRecord,
  type AuditRecord,
  type ActivityOrigin,
  type LeaseRecord,
  type AssignmentRecord,
  type BlockStyleRecord,
  type KeyIndexRecord,
  type TaskMetaRecord,
  type ViewRecord,
  type WorkSetRecord,
  type PageMetaRecord,
  type CredentialRecord,
  type CitationRecord,
  type AcceptanceRecord,
  type DatabaseRecord,
  type DependencyRecord,
  type LoginRecord,
} from './spec.ts'
import { detailedBuckets, overdueCount, taskBuckets, taskProgress, transitionTask, type TaskStatus } from './tasks.ts'
import { databaseSystemFields } from './public-types.ts'
import type { AddCommentInput, UpsertAgentInput } from './public-types.ts'
export type { AddCommentInput, UpsertAgentInput } from './public-types.ts'
import type { SpaceAgentDirectory, SpaceDirectoryAgent, SpaceDirectoryAgentCreated, SpaceDirectoryAgentRequest,
  SpaceDirectoryRunHost } from './public-types.ts'
export type { SpaceAgentDirectory, SpaceDirectoryAgent, SpaceDirectoryAgentCreated, SpaceDirectoryAgentRequest,
  SpaceDirectoryRunGrant, SpaceDirectoryRunGrantedTool, SpaceDirectoryRunHost, SpaceDirectoryRunTool, SpaceDirectoryRunToolGrant } from './public-types.ts'
import { memberValueProblem } from './properties.ts'
import { deriveTaskKeyPrefix, formatTaskKey, TASK_KEY_PREFIX } from './task-key.ts'
import { STANDARD_TASK_PROPERTIES, withStandardTaskProperties } from './standard-task-properties.ts'
import { formatOptionIds, remapOptionValue, remapViewOptions } from './property-options.ts'
import { NativeCommandError } from './native-commands.ts'
import { pageTaskActivity, type TaskActivityItem, type TaskActivityPage } from './task-activity.ts'
import { countLineChanges, summarizeChecks, type TaskOutcomeFacts } from './task-outcome.ts'
import type { ActivityEntry, BulkTaskItemResult, BulkTaskRequest, BulkTaskResult, PropertyOptionMergeRequest,
  PropertyOptionRemoveRequest, PropertyOptionResult, PropertyOptionSaveRequest, StopAttemptRequest } from './work-types.ts'
import { ViewKindRegistry, type ViewKindSpec } from './view-config.ts'
import type { RecordRunReview, RecordRunPreparation, PropertyDefinitionResult, RemovePropertyDefinitionResult, PropertyValueResult,
  PageRevisionsPage, TeamMessageRequest, TeamActivity, TeamActivityPage, ActivityOriginAccess, ActivityQuoteRule, PropertyDefinitionRequest, RemovePropertyDefinitionRequest, ReadResult, SessionBinding, SessionLocation, SpaceSnapshot, SpaceStats } from './public-types.ts'

export type { AgentAvatar, AgentRecord, BlobRecord, CommentRecord, GrantRecord, MemberRecord, PageRecord, RevisionRecord,
  SpaceRecord } from './spec.ts'
export type { ProjectApplyRequest, ProjectOverview, ProjectRecord, PlanApplyRequest, StructuredPlanRequestReceipt,
  StructuredPlanState, TaskDependency, TaskRelationsRequest, TaskRelations, ProjectTeamId, ProjectObjectiveId } from './workstreams.ts'
export type { RunExecutionResource, RunArtifactRecord, RunArtifactInput, RunWritePreconditions } from './run-resources.ts'
export { currentRunArtifacts, runArtifactRecord } from './run-resources.ts'
export { TaskEvidenceCandidateId, makeTaskEvidenceCandidate } from './task-candidate.ts'
export type { TaskEvidenceCandidate, TaskEvidenceCandidateRecord, TaskEvidenceCandidateSelection,
  TaskEvidenceCandidateAdoption, TaskEvidenceInputBinding } from './task-candidate.ts'
export { TaskEvidenceReadId, taskEvidenceReadRecord, taskEvidenceReadDurable } from './task-evidence-read.ts'
export type { TaskEvidenceRead, TaskEvidenceReadRequest, TaskEvidenceReadRecord } from './task-evidence-read.ts'
export { phaseTaskEvidencePrerequisites } from './phase-task-prerequisites.ts'
export type { PhaseTaskEvidencePrerequisite } from './phase-task-prerequisites.ts'
export { DeliveryBaselineId, DeliveryAcceptanceId } from './delivery-baseline.ts'
export { AcceptanceEventId, AcceptanceConsumerId } from './acceptance-outbox-records.ts'
export type { AcceptanceEvent } from './acceptance-outbox.ts'
export type { ProjectDeliveryState, ProjectDeliverySummary, DeliveryBaselineRecord, DeliveryAcceptanceRecord } from './delivery-baseline.ts'
export { VerificationTargetId, VerificationCaseId, VerificationAttemptId, VerificationAttachmentId } from './verification-records.ts'
export type { VerificationCaseSpec, VerificationCaseRecord, VerificationTargetRecord } from './verification-records.ts'
export type { EnsureVerificationCase, VerificationTargetView, VerificationHistory, LegacyVerificationMapping,
  VerificationProducerAdmission } from './verification-types.ts'
export type { RunRevalidationPreconditions } from './run-resources.ts'
export type { TaskAcceptanceBaselineResolver, TaskWorkingCopyDrift } from './task-acceptance.ts'
export { acceptanceRequirementDigest } from './task-acceptance.ts'
export { NativeCommandError } from './native-commands.ts'
export type { NativeCommandRequest } from './native-commands.ts'
export { spaceDomainSpec } from './spec.ts'
export { DEFAULT_TRASH_RETENTION_DAYS, DocsStateError, blockAuthors, normalizeSpaceName } from './page-docs.ts'
export type { BlockAuthor } from './page-docs.ts'
export { ViewKindRegistry, MAX_VIEW_CONFIG_CHARS } from './view-config.ts'
export type { ViewKindSpec, ViewKindCheck } from './view-config.ts'
export type { NamedAgent } from './mention.ts'
export { mentionedAgent } from './mention.ts'
export type { TaskBuckets, TaskProgress, TaskStatus } from './tasks.ts'
export { TASK_STATUSES, taskBuckets, taskProgress, transitionTask } from './tasks.ts'
export { pageReferences } from './references.ts'
export type { ReferenceView, ReferenceSourceGroup, ReferenceClaimView, ReferenceOwner, ReferenceClaimId, ReferenceRelationId } from './reference-spec.ts'
export type { ReferenceQuery } from './reference-query.ts'
export { pageMutationRevision } from './mutation.ts'
export { STANDARD_TASK_PROPERTIES, STANDARD_TASK_PROPERTY_IDS } from './standard-task-properties.ts'
export type { UndoCommand, UndoHandler } from './undo.ts'
export type { PageWritePreconditions, SpaceWritePreconditions } from './mutation.ts'
export { mayActInSession, mayRestoreSession, mayStopSession } from './session-rights.ts'
export { SpaceRootService, sanitizeSpaceRootSegment } from './space-root.ts'
export { watchProjectDirectory, type ProjectWatch, type ProjectWatchListener } from './project-watch.ts'
export { workspaceRecordId, workspaceRecordPath, type WorkspaceRecordFields } from './workspace-record.ts'
export type {
  ResolvedSpaceRoot, ResolveSpaceDirSyncOptions, SpaceFsTouchedEvent, SpaceRootPathMatch, SpaceRootSpacePort,
} from './space-root.ts'
export { isManagedSpaceDirectory, sameHostPath, stripWin32NamespacePrefix } from './space-root.ts'
import { isManagedSpaceDirectory, SpaceRootService } from './space-root.ts'

/** Largest avatar payload accepted into the blob table, in base64 characters. */
const MAX_BLOB_CHARS = 1_500_000

/** Verified account identity that can own isolated Spaces in this ledger. */
export interface AccountSpaceOwnerIdentity {
  /** Account identifier; Space ownership uses `account-${userId}`. */
  readonly userId: string
  /** Display name shown on the Space owner principal. */
  readonly name: string
  /** Optional account email used as display fallback when name is blank. */
  readonly email?: string | undefined
  /** Optional account handle (such as a GitHub username). */
  readonly handle?: string | null | undefined
  /** Optional account avatar URL (HTTP(S) or data URL). */
  readonly avatarUrl?: string | null | undefined
  /** Optional linked authentication providers. */
  readonly providers?: readonly ('google' | 'github' | 'apple' | 'email')[] | undefined
}

/** Account visibility scope controlling which Spaces host-scoped listings expose. */
export type SpaceAccountScope =
  | { readonly mode: 'unrestricted' }
  | { readonly mode: 'local-owner' }
  | { readonly mode: 'account'; readonly principalId: string }
  | { readonly mode: 'signed-out' }

/**
 * Derive the canonical Space principal id for a verified account.
 * @param userId - account user identifier.
 * @returns principal id prefixed with `account-`.
 */
export function accountOwnerPrincipalId(userId: string): string {
  return `account-${userId}`
}

/** Task agreement fields a caller may replace. */
export type TaskAgreementPatch = Partial<Pick<TaskMetaRecord,
  'objective' | 'acceptanceCriteria' | 'expectedOutputs' | 'acceptanceRuleId' | 'ownerPrincipalId' | 'collaboratorIds' |
  'priority' | 'budget' | 'outputPageId' | 'cancelReason' | 'reopenReason' | 'failedChecks'>>

/** One change the assignment notices must reflect: a shared notice for an agent assignee, or a change of task owner. */
type AssignmentChange =
  | { readonly shared: string }
  | {
    readonly owner: string | null
    readonly previous: string | null
    readonly actorId?: string | undefined
    readonly summary?: string | undefined
    readonly includeAgents?: boolean | undefined
  }

/** One project path compared with space pages. */
export interface PathMembership {
  readonly relativePath: string
  /** Page that already points at this path, when the file has been adopted. */
  readonly pageId: string | null
}

/** Fields for a new page and its first revision. */
export interface CreatePageInput {
  /**
   * Create content privately for actorId with independent restrictive ACL, before its bytes become visible.
   * Requires actorId and requestId; omitted retains ordinary inherited visibility.
   */
  readonly privateDraft?: true

  /** Who wrote the first version when `actorId` only gives the authority, as for an agent acting for a person; defaults to `actorId`. */
  readonly authorPrincipalId?: string
  /** Initial logical project metadata, published atomically with its page. */
  readonly initialProject?: Omit<ProjectRecord, 'pageId' | 'createdAt' | 'updatedAt'>
  /** Stable identity for a creation attempt; reuse only with identical input after a failed response. */
  readonly requestId?: string
  /** Initial database columns and table view, prepared before the page becomes visible. */
  readonly databaseDefinition?: {
    readonly requestId: string
    readonly properties: readonly { name: string; type: DatabaseRecord['properties'][number]['type'] }[]
    readonly viewName: string
  }
  /** Objective and acceptance criteria for a newly adopted, unassigned task. */
  readonly plannedTask?: { readonly objective: string; readonly acceptanceCriteria: string }
  /** Initial task details, published together with the task page. Reuse requestId when retrying. */
  readonly taskAgreement?: {
    readonly requestId: string
    readonly objective: string
    readonly acceptanceCriteria: string
    readonly outputPageId?: string | null
    /** Human assignee. When provided, the task defaults to queued unless creation overrides the status. */
    readonly ownerPersonId?: string | null
    /** Initial due timestamp in ISO 8601 format. */
    readonly dueAt?: string | null
    /** Initial integer priority, if set. */
    readonly priority?: number | null
  }
  /** `private` hides the page from other members from the moment it is published; requires `actorId`. */
  readonly audience?: 'private'
  /** Initial primary project of a task, published with the page. Requires a request identity and an actor. */
  readonly initialTaskProjectId?: string
  readonly spaceId: string
  readonly title: string
  readonly kind: 'content' | 'task' | 'organization'
  readonly bodyKind: PageRecord['bodyKind']
  readonly mediaType: string
  readonly mountRelativePath?: string | null
  readonly text?: string | null
  readonly digest?: string | null
  readonly parentId?: string | null
  readonly status?: TaskStatus
  readonly assigneeAgentId?: string | null
  readonly weight?: number | null
  readonly organizationRole?: PageRecord['organizationRole']
  readonly actorId?: string
  readonly sourcePageId?: string | null
  readonly sourceRevisionId?: string | null
  readonly origin?: RevisionRecord['origin']
  readonly blocks?: readonly ProseBlock[]
  readonly fileName?: string | null
  readonly byteSize?: number | null
  readonly language?: string | null
  readonly blobId?: string | null
  readonly mountId?: string | null
  readonly externalUri?: string | null
}

/**
 * Whether snapshot navigation omits the page that this creation request made.
 * @param creationRequestId - the `requestId` the page was created with.
 */
export type NavigationExclusion = (creationRequestId: string) => boolean

/** Page fields that can change without a new body. */
export interface UpdatePageInput {
  readonly title?: string
  readonly parentId?: string | null
  readonly assigneeAgentId?: string | null
  readonly weight?: number | null
  readonly organizationRole?: PageRecord['organizationRole']
  readonly favorite?: boolean
  readonly dueAt?: string | null
  readonly aclMode?: PageRecord['aclMode']
  readonly tags?: readonly string[]
  readonly orderKey?: string
  readonly cover?: string | null
  readonly icon?: string | null
  readonly locked?: boolean
  readonly fullWidth?: boolean
  readonly smallText?: boolean
  /** Mark or unmark a prose content page as a template. */
  readonly template?: boolean
  readonly beforePageId?: string | null
}

/** A linked-project file or directory renamed or moved on disk; the reason is `project-file-renamed`. */
export interface ProjectRename {
  /** Linked project that holds the entry, or null for the Space's legacy mount. */
  readonly mountId: string | null
  /** Old project-relative path. */
  readonly from: string
  /** New project-relative path. */
  readonly to: string
}

/** A comment was stored with an @-mention. */
export interface CommentMentioned {
  readonly comment: CommentRecord & { readonly id: string }
  readonly agent: AgentRecord & { readonly id: string }
  readonly page: PageRecord & { readonly id: string }
}

/** A message that a person wrote in a chat group. Direct messages are private and are not announced. */
export interface GroupMessagePosted {
  readonly messageId: string
  readonly groupId: string
  /** Name of the group. */
  readonly groupName: string
  /** Principal of the author. */
  readonly authorId: string
  readonly text: string
  /** Epoch milliseconds. */
  readonly at: number
  /** Ids of the people and agents in the group now. Only they may learn the text. */
  readonly memberIds: readonly string[]
}

/** One durable record change that automation engines may react to. */
export interface SpaceRecordEvent {
  /** Space that owns the page. */
  readonly spaceId: string
  /** Page the change happened on. */
  readonly pageId: string
  /** `created`, `status-changed`, `property-changed`, `comment-created`, or `button-pressed`. */
  readonly kind: 'created' | 'status-changed' | 'property-changed' | 'comment-created' | 'button-pressed'
  /** Principal that performed the change; `owner` for the trusted host. */
  readonly actorId: string
  /** Changed or pressed property definition id; present for `property-changed` and `button-pressed`. */
  readonly propertyId?: string
  /** Previous status or property text; null when none was stored. Present for `status-changed` and `property-changed`. */
  readonly from?: string | null
  /** New status or property text. Present for `status-changed` and `property-changed`. */
  readonly to?: string
  /** Stored comment id; present only for `comment-created`. */
  readonly commentId?: string
}

/** Stored fields of one page that automation conditions read. */
export interface SpaceRecordSnapshot {
  readonly id: string
  readonly spaceId: string
  readonly parentId: string | null
  readonly title: string
  readonly kind: PageRecord['kind']
  readonly lifecycle: PageRecord['lifecycle']
  readonly status: string | null
  readonly assigneeAgentId: string | null
  readonly dueAt: string | null
  readonly tags: readonly string[]
  readonly createdBy: string | null
  /** Stored property text by definition id, own and inherited. */
  readonly properties: Readonly<Record<string, string>>
}

/** One stored property automation or button trigger; `button` is true when the watched property is a button. */
export type SpacePropertyTrigger = TriggerRecord & { readonly id: string; readonly button: boolean }

export type { SessionBinding, SpaceSnapshot } from './public-types.ts'

/** Host adapter entry point for a property write backed by live caller authorization. */
export const setAuthorizedSpaceProperty = Symbol('space.setAuthorizedSpaceProperty')

/** Host adapter entry point for authenticating a Connection Peer. */
export const resolvePeerLogin = Symbol('space.resolvePeerLogin')

/** Host-only identity and verifier for one existing Space login. */
export interface SpacePeerLogin {
  /** Space that issued the login. */
  readonly spaceId: string
  /** Active human member that signed in. */
  readonly principalId: string
  /** Original absolute expiry, in Unix milliseconds. */
  readonly expiresAt: number
  /** Check that this same login and membership are still current. */
  readonly isCurrent: () => boolean
}

function loginExpiry(login: LoginRecord): number {
  return login.expiresAt === '' ? Date.parse(login.createdAt) + 12 * 60 * 60 * 1000 : Date.parse(login.expiresAt)
}

function projectForConfirmation(project: ProjectRecord | undefined): JsonValue {
  if (project === undefined) return null
  const { purpose, teamId, objectiveIds, ...fields } = project
  return { ...fields, ...(purpose === undefined ? {} : { purpose }),
    ...(teamId === undefined ? {} : { teamId }), ...(objectiveIds === undefined ? {} : { objectiveIds }) }
}

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Product space ledger. */
    spaceRegistry: SpaceRegistry
  }

  interface Events {
    /**
     * A comment @-mentioned an agent. The ledger writes no reply text.
     * @param payload - the stored comment, agent, and page.
     * @mode emit
     */
    'space/comment-mentioned'(payload: CommentMentioned): void
    /**
     * A space record changed after a durable write.
     * @param payload - the space and why it changed; `accessKept` when a page update left who may open the page unchanged.
     * @mode emit
     */
    'space/changed'(payload: {
      readonly spaceId: string
      readonly reason: string
      readonly rename?: ProjectRename
      readonly accessKept?: true
    }): void
    /**
     * A page was created, changed status, changed a property, or received a comment. Emitted after the durable write.
     * @param payload - the change and its actor.
     * @mode emit
     */
    'space/record-event'(payload: SpaceRecordEvent): void
    /**
     * A person wrote a message in a chat group. Emitted after the durable write.
     * @param payload - the message and who may read it.
     * @mode emit
     */
    'space/group-message'(payload: GroupMessagePosted): void
    /**
     * Membership was durably removed. Listeners start immediately and cannot block removal.
     * @param payload - the removed membership identity.
     * @mode emit
     */
    'space/member-removed'(payload: { readonly spaceId: string; readonly principalId: string }): void | Promise<void>
  }
}

/** Expected head revision did not match. */
export class SpaceRevisionConflictError extends Error {
  override readonly name = 'SpaceRevisionConflictError'
  /**
   * @param pageId - Page whose head moved.
   * @param expected - Revision the caller sent.
   * @param actual - Current head.
   */
  constructor(readonly pageId: string, readonly expected: string, readonly actual: string) {
    super(`page '${pageId}' head is '${actual}', not '${expected}'`)
  }
}

const invitationHashPrefix = 'invite:'
const DIRECTORY_AGENT_RUN_REFUSAL = 'task runs are not available for this assignee: it has no Space agent record, '
  + 'and only a run that a person starts for an agent with a connected runtime can execute it'

/** Trusted Host options of a run start; a request received over a Remote never supplies them. */
export interface RunAdmissionOptions {
  /**
   * A person is starting the run through a Host entry point they operate. Only such a start may execute a directory
   * agent and give it the run's pages.
   */
  readonly personStartsDirectoryRun?: boolean
}

/** A task transition is not allowed. */
export class SpaceStateError extends Error {
  override readonly name = 'SpaceStateError'
  /**
   * @param code - refusal.
   * @param message - what the caller can change.
   * @param options - `cause` carries the underlying failure, such as the value a view-kind validator threw.
   */
  constructor(readonly code: 'cannot-remove-self' | 'directory-run/unavailable' | 'directory-run/inactive' | 'directory-run/widening' | 'directory-run/unwritable' | 'directory-run/read-only' | 'directory-run/outside-reference' | 'illegal-transition' | 'self-accept' | 'not-a-task' | 'not-member' | 'forbidden' | 'active-run' | 'dependency' | 'space/not-member' | 'page/forbidden' | 'page/not-found' | 'page/revision-conflict' | 'page/cycle' | 'page/mount-escape' | 'confirm/required' | 'task/active-run' | 'mount/workspace-taken' | 'view/unknown-kind' | 'view/invalid-config' | 'view/validator-failed' | 'property/invalid-value' | 'project/link-unknown' | 'project/link-unverifiable' | 'activity/not-undoable' | 'activity/changed-since', message: string, options?: ErrorOptions) {
    super(message, options)
  }
}

/** Snapshot of a page and its owned rows captured before `deletePage` for atomic compensation. */
export interface DeletedPageSnapshot {
  readonly pageId: string
  readonly page: PageRecord
  readonly agents: readonly (readonly [string, AgentRecord])[]
  readonly revisions: readonly (readonly [string, RevisionRecord])[]
  readonly comments: readonly (readonly [string, CommentRecord])[]
  readonly grants: readonly (readonly [string, GrantRecord])[]
  readonly publicLinks: readonly (readonly [string, PublicDocumentLinkRecord])[]
  readonly publicLinkPointers: readonly (readonly [string, string])[]
  readonly publicComments: readonly (readonly [string, PublicCommentRecord])[]
}

/** A new project link whose target is missing, or whose owning service is not installed. Nothing was stored. */
export class SpaceProjectLinkError extends SpaceStateError {
  /**
   * @param code - whether the owner answered that the id is unknown, or no owner could answer.
   * @param link - the kind of record the project tried to link.
   * @param linkId - the refused id.
   */
  constructor(code: 'project/link-unknown' | 'project/link-unverifiable', readonly link: 'team' | 'objective',
    readonly linkId: string) {
    super(code, code === 'project/link-unknown'
      ? `the ${link} '${linkId}' does not exist; choose an existing ${link} or remove the link`
      : `the ${link} '${linkId}' cannot be verified because its feature is not installed; save without the new link`)
  }
}

/** The part of the optional organization service that resolves a team link. */
interface ProjectTeamOwner {
  circle(id: string): object | undefined
}

/** The part of the optional objectives service that resolves an objective link. */
interface ProjectObjectiveOwner {
  objective(id: string): object | undefined
}

/** Refuse stored text that the definition's type does not admit. */
function assertPropertyText(definition: DatabaseRecord['properties'][number], text: string): void {
  const problem = definition.type === 'member' ? memberValueProblem(text, definition.multiple === true) : null
  if (problem !== null) throw new SpaceStateError('property/invalid-value', problem)
}

type Stored<T> = T & { readonly id: string }
type AuthorizedWorkSet = WorkSetRecord & { authorizedBy: string }

function hasWorkSetAuthorizer(set: WorkSetRecord): set is AuthorizedWorkSet {
  return set.authorizedBy !== null
}

interface OperationWrites {
  items: ReceiptRecord['items']
  revisionIds: string[]
}

interface RevisionOptions {
  preconditions?: PageWritePreconditions
  /** Store the revision and record it as this run's output in one transaction that first repeats the run's check. */
  runCommit?: { runId: string; check: () => void }
  /** Commit directory bytes after validating the head under the page write queue. */
  writeMountedFile?: () => Promise<{ digest: string; byteSize: number }>
  origin?: RevisionRecord['origin']
  authorPrincipalId?: string | null
  restoredFromRevisionId?: string | null
  blocks?: readonly ProseBlock[]
  mediaType?: string
  blobId?: string | null
  fileName?: string | null
  byteSize?: number | null
  language?: string | null
  mountId?: string | null
  externalUri?: string | null
  syncCursor?: string | null
}

/**
 * The registry behind the proxy that Cordis gives each caller. The proxy rebinds `ctx` on every property read, which
 * costs far more than the read itself. A synchronous read of stored rows needs no caller context.
 */
function registryOf(registry: SpaceRegistry): SpaceRegistry {
  const original: unknown = Reflect.get(registry, symbols.original)
  return original instanceof SpaceRegistry ? original : registry
}

/**
 * Durable pages, revisions, comments, agents, grants, and blobs for product spaces.
 */
export default class SpaceRegistry extends Service {
  static inject = ['storageDomain']

  private domain?: Domain<typeof spaceDomainSpec>
  private publicDocuments?: PublicDocumentLinks
  private readonly accessTargets = new Map<'file' | 'session', (spaceId: string, id: string) => string | undefined>()

  private nativeCommands?: KvTable<string, NativeCommandRecord>
  private acceptanceOutbox?: AcceptanceOutbox
  private deliveryBaselines?: DeliveryBaselines
  private verifications?: Verifications
  private workstreams?: WorkstreamLedger
  private spaces?: KvTable<string, SpaceRecord>
  private pages?: KvTable<string, PageRecord>
  private revisions?: KvTable<string, RevisionRecord>
  private teamDispatches?: KvTable<string, TeamDispatchRecord>
  private agents?: KvTable<string, AgentRecord>
  private comments?: KvTable<string, CommentRecord>
  private references?: KvTable<string, ReferenceRecord>
  private grants?: KvTable<string, GrantRecord>
  private members?: KvTable<string, MemberRecord>
  private readonly memberRevocations = new Map<string, object>()
  private blobs?: KvTable<string, BlobRecord>
  private receipts?: KvTable<string, ReceiptRecord>
  private credentials?: KvTable<string, CredentialRecord>
  private logins?: KvTable<string, LoginRecord>
  private workSets?: KvTable<string, WorkSetRecord>
  private runs?: KvTable<string, RunRecord>
  private acceptances?: KvTable<string, AcceptanceRecord>
  private readonly acceptanceBaselines = new Set<TaskAcceptanceBaselineResolver>()
  private readonly activityOriginReaders = new Set<ActivityOriginAccess>()
  private readonly activityQuoteRules = new Set<ActivityQuoteRule>()
  private readonly undoOperations = (() => {
    const operations = new UndoOperations()
    const page = (restore: boolean): UndoHandler => {
      const preconditions = ({ actorId, input }: UndoCommand) => {
        const { pageId, expectedStateRevision } = pageInverseInput(input)
        return { pageId, preconditions: { ...expectedStateRevision === undefined ? {} : { expectedStateRevision },
          authorize: () => { this.assertPageAction(pageId, actorId, 'write') } } }
      }
      return {
        check: (command) => {
          const { pageId, preconditions: checks } = preconditions(command)
          this.assertPageWrite(this.requirePage(pageId), checks)
        },
        run: async (command) => {
          const { pageId, preconditions: checks } = preconditions(command)
          await (restore ? this.untrashPage(pageId, checks) : this.trashPage(pageId, checks))
        },
      }
    }
    operations.register('page.trash', page(false))
    operations.register('page.untrash', page(true))
    return operations
  })()
  private readonly navigationExclusions = new Set<NavigationExclusion>()
  private readonly agentDirectories = new Set<SpaceAgentDirectory>()
  private readonly viewKinds = new ViewKindRegistry()
  private planItems?: KvTable<string, PlanItemRecord>
  private dependencies?: KvTable<string, DependencyRecord>
  private citations?: KvTable<string, CitationRecord>
  private databases?: KvTable<string, DatabaseRecord>
  private views?: KvTable<string, ViewRecord>
  private propertyValues?: KvTable<string, PropertyValueRecord>
  private pageMeta?: KvTable<string, PageMetaRecord>
  private taskMeta?: KvTable<string, TaskMetaRecord>
  private principals?: KvTable<string, PrincipalRecord>
  private mounts?: KvTable<string, MountRecord>
  private previews?: KvTable<string, PreviewRecord>
  private conflicts?: KvTable<string, ConflictRecord>
  private projections?: KvTable<string, ProjectionRecord>
  private stageEvents?: KvTable<string, StageEventRecord>
  private pageVisits?: KvTable<string, PageVisitRecord>
  private cursors?: KvTable<string, CursorRecord>
  private triggers?: KvTable<string, TriggerRecord>
  private checkReports?: KvTable<string, CheckReportRecord>
  private notices?: KvTable<string, NoticeRecord>
  private searchIndex?: KvTable<string, SearchIndexRecord>
  private audits?: KvTable<string, AuditRecord>
  private leases?: KvTable<string, LeaseRecord>
  private assignments?: KvTable<string, AssignmentRecord>
  private blockStyles?: KvTable<string, BlockStyleRecord>
  private readonly writes = new Map<string, Promise<void>>()
  private readonly dirtyIndexes = new Set<string>()
  private readonly scratchPrimarySpaces = new Set<string>()
  private readonly indexRuns = new Map<string, Promise<void>>()
  private stopping = false
  private accountScope: SpaceAccountScope = { mode: 'unrestricted' }
  private readonly replyOwner = { hostId: hostname(), pid: process.pid, instanceId: randomUUID() }

  /** @param ctx - Host context with the domain store. */
  constructor(ctx: Context) {
    super(ctx, 'spaceRegistry')
  }

  /** Open the space domain. */
  protected async [Service.init](): Promise<void> {
    const domain = await this.ctx.storageDomain.open(spaceDomainSpec, spaceReferenceMigration)
    this.domain = domain
    this.publicDocuments = new PublicDocumentLinks(domain, (spaceId) => { this.changed(spaceId, 'public-comment') })
    this.ctx.effect(() => async () => {
      this.stopping = true
      await this.acceptanceOutbox?.close()
      await Promise.all(this.writes.values())
      await Promise.all(this.indexRuns.values())
      await Promise.all([...this.dirtyIndexes].map(spaceId => this.startIndex(spaceId)))
      for (const [commentId, comment] of this.requireComments().entries()) {
        if (comment.replyState === 'pending' && comment.replyOwner?.instanceId === this.replyOwner.instanceId) {
          await this.requireComments().put(commentId, { ...comment, replyState: 'failed',
            replyError: 'The reply was interrupted by a host restart. Mention the AI member again to retry.' })
        }
      }
      await domain.close()
    }, 'space.domainClose')
    this.spaces = domain.table('spaces')
    this.pages = domain.table('pages')
    this.revisions = domain.table('revisions')
    this.teamDispatches = domain.table('team_dispatches')
    this.agents = domain.table('agents')
    this.comments = domain.table('comments')
    this.references = domain.table('references')
    this.grants = domain.table('grants')
    this.members = domain.table('members')
    this.blobs = domain.table('blobs')
    this.receipts = domain.table('receipts')
    this.credentials = domain.table('credentials')
    this.logins = domain.table('logins')
    this.workSets = domain.table('work_sets')
    this.runs = domain.table('runs')
    this.acceptances = domain.table('acceptances')
    this.planItems = domain.table('plan_items')
    this.dependencies = domain.table('dependencies')
    this.citations = domain.table('citations')
    this.databases = domain.table('databases')
    this.views = domain.table('views')
    this.propertyValues = domain.table('property_values')
    this.pageMeta = domain.table('page_meta')
    this.taskMeta = domain.table('task_meta')
    this.principals = domain.table('principals')
    this.mounts = domain.table('mounts')
    this.previews = domain.table('previews')
    this.conflicts = domain.table('conflicts')
    this.projections = domain.table('projections')
    this.stageEvents = domain.table('stage_events')
    this.pageVisits = domain.table('page_visits')
    this.cursors = domain.table('cursors')
    this.triggers = domain.table('triggers')
    this.checkReports = domain.table('check_reports')
    this.notices = domain.table('notices')
    this.searchIndex = domain.table('search_index')
    let indexing: boolean | undefined
    const updateIndexPolicy = (): void => {
      const next = this.ctx.get('privacyPreferences')?.localIndexingEnabled() ?? true
      if (indexing === undefined && next) { indexing = next; return }
      if (next === indexing) return
      indexing = next
      for (const space of this.listSpaces()) {
        this.dirtyIndexes.add(space.id)
        void this.startIndex(space.id)
      }
    }
    this.ctx.inject(['privacyPreferences'], (child) => {
      updateIndexPolicy()
      const stop = child.privacyPreferences.subscribe?.(updateIndexPolicy)
      if (stop) child.effect(() => stop)
    })
    this.audits = domain.table('audits')
    this.leases = domain.table('leases')
    this.assignments = domain.table('assignments')
    this.blockStyles = domain.table('block_styles')
    this.nativeCommands = domain.table('native_commands')
    this.workstreams = new WorkstreamLedger({
      pages: this.pages, plans: domain.table('structured_plans'), relations: domain.table('task_relations'),
      legacyDependencies: this.dependencies,
      taskMeta: this.taskMeta, runs: this.requireRuns(), acceptances: this.requireAcceptances(),
      taskAcceptance: pageId => this.taskAcceptance(pageId),
      historicalTaskAcceptance: pageId => this.historicalAcceptance(pageId),
      taskWorkingCopyDrift: (pageId, readable) => this.visibleTaskWorkingCopyDrift(pageId, readable),
      participant: (spaceId, principalId, actorId) => {
        const member = this.requireMembers().get(`${spaceId}\0${principalId}`)
        const viewer = this.requireMembers().get(`${spaceId}\0${actorId}`)
        if (actorId !== 'owner' && viewer?.status !== 'active' && actorId !== principalId) return null
        const listed = this.directoryAgent(spaceId, principalId)
        if (listed !== undefined) {
          return listed.status === 'archived' || this.getPage(listed.pageId)?.lifecycle !== 'active'
            ? null : { kind: 'ai', pageId: listed.pageId }
        }
        if (member?.status !== 'active') return null
        const principal = this.getPrincipal(principalId)
        if (principal?.kind === 'local-user' || principal?.kind === 'account') return { kind: 'human', pageId: null }
        const agent = this.getAgent(principalId)
        if (principal?.kind !== 'agent' || agent === undefined || agent.spaceId !== spaceId || agent.status === 'archived'
          || this.getPage(agent.pageId)?.lifecycle !== 'active') return null
        return { kind: 'ai', pageId: agent.pageId }
      },
      page: (pageId) => {
        const page = this.getPage(pageId)
        if (page === undefined) throw new SpaceStateError('page/not-found', 'the page is unavailable')
        return page
      },
      canRead: (pageId, actorId) => this.requirePages().get(pageId) !== undefined && this.principalCan(pageId, actorId, 'read'),
      canReadCurrent: (pageId, actorId) => {
        const page = this.getPage(pageId)
        return page !== undefined && this.resolveReadableRevision(pageId, actorId)?.id === page.headRevisionId
      },
      assert: (pageId, actorId, action) => {
        if (this.getPage(pageId) === undefined) throw new SpaceStateError('page/not-found', 'the page is unavailable')
        this.assertPageAction(pageId, actorId, action)
      },
      assertPerson: (spaceId, principalId) => {
        const member = this.requireMembers().get(`${spaceId}\0${principalId}`)
        if (member?.status !== 'active' || !['local-user', 'account'].includes(this.getPrincipal(principalId)?.kind ?? '')) {
          throw new SpaceStateError('page/forbidden', 'project people must be active human members of this space')
        }
      },
      assertLinks: (teamId, objectiveIds) => { this.assertProjectLinks(teamId, objectiveIds) },
      assertAgent: (spaceId, agentId, actorId) => {
        const agent = this.getAgent(agentId)
        if (agent === undefined) throw new SpaceStateError('page/not-found', 'the project agent is unavailable')
        this.assertPageAction(agent.pageId, actorId, 'read')
        if (agent.spaceId !== spaceId || agent.status !== 'active') throw new SpaceStateError('page/forbidden', 'the project agent is unavailable')
      },
      assertResource: (spaceId, resource, actorId) => {
        if (resource.type === 'page') {
          if (this.getPage(resource.objectId) === undefined) throw new SpaceStateError('page/not-found', 'the project resource is unavailable')
          this.assertPageAction(resource.objectId, actorId, 'read')
          if (this.requirePage(resource.objectId).spaceId !== spaceId) throw new SpaceStateError('page/forbidden', 'project resources must belong to this space')
        } else if (resource.type === 'mount') {
          const mount = this.requireMounts().get(resource.objectId)
          if (mount === undefined || mount.spaceId !== spaceId || mount.status !== 'active') throw new SpaceStateError('page/forbidden', 'the project mount is unavailable')
          this.requireEditor(spaceId, actorId)
        }
      },
      createPlannedTask: async (project, actorId, version, blueprint, authorize) => {
        const requestId = JSON.stringify(['plan-task', project.id, version, blueprint.id])
        const { page } = await this.createPage({ spaceId: project.spaceId, actorId, requestId, parentId: project.id,
          kind: 'task', bodyKind: 'prose', mediaType: 'text/markdown', title: blueprint.title,
          plannedTask: { objective: blueprint.objective, acceptanceCriteria: blueprint.acceptance.join('\n') },
          text: [blueprint.objective, ...blueprint.acceptance].join('\n') }, authorize)
        const relations = this.taskRelations(page.id, actorId)
        if (!relations.projectIds.includes(project.id)) {
          await this.relateTask({ taskPageId: page.id, actorId, requestId, expectedRevision: relations.revision,
            projectIds: [...relations.projectIds, project.id], primaryProjectId: relations.primaryProjectId ?? project.id }, authorize)
        }
        return page.id
      },
      createPage: async (input, authorize) => (await this.createPage({ ...input, kind: 'organization', organizationRole: 'project',
        bodyKind: 'prose', mediaType: 'text/plain', text: '' }, authorize)).page,
      changed: (spaceId, reason) => { this.changed(spaceId, reason) },
      exclusive: (key, operation) => this.exclusive(key, operation),
      fail: (code, message) => { throw new SpaceStateError(code, message) },
    })
    this.acceptanceOutbox = new AcceptanceOutbox(domain, (failure) => {
      this.ctx.logger.error('Acceptance notification remains pending; reconcile its consumer before retrying.', failure)
    })
    this.deliveryBaselines = new DeliveryBaselines(domain, {
      state: (projectId, actorId) => ({ snapshot: this.snapshot(this.requirePage(projectId).spaceId, actorId),
        plan: this.structuredPlan(projectId, actorId) }),
      decision: runId => this.getAcceptanceDecision(runId),
      assertWrite: (projectId, actorId) => { this.assertPageAction(projectId, actorId, 'write') },
      assertRead: (pageId, actorId, revisionId) => { this.assertPageAction(pageId, actorId, 'read', revisionId) },
      fail: (code, message) => { throw new SpaceStateError(code, message) },
    })
    this.verifications = new Verifications(domain, {
      assertRead: (pageId, actorId, revisionId) => { this.assertPageAction(pageId, actorId, 'read', revisionId) },
      assertWrite: (pageId, actorId) => { this.assertPageAction(pageId, actorId, 'write') },
      dependencySatisfied: (taskId, actorId) => this.isTaskDependencySatisfied({ taskId, requires: 'accepted' }, actorId),
      acceptance: (taskId, checkCurrent) => {
        const meta = this.requireTaskMeta().get(taskId)
        const decision = meta?.acceptedRunId == null ? undefined : this.getAcceptanceDecision(meta.acceptedRunId)
        const run = meta?.acceptedRunId == null ? undefined : this.getRun(meta.acceptedRunId)
        const candidate = decision?.candidateId === undefined ? undefined : domain.table('task_evidence_candidates').get(decision.candidateId)
        const exact = decision?.artifacts
          ?? (candidate?.taskId === taskId && candidate.runId === decision?.runId ? candidate.artifacts : undefined)
        const legacyInputs = exact === undefined && run !== undefined && meta !== undefined
          && decision !== undefined && decision.ruleId !== null
          ? this.acceptanceInput(taskId).reviewedInputs?.(run, decision, meta) : undefined
        const artifacts = exact ?? (legacyInputs != null && run !== undefined ? currentRunArtifacts(run.artifacts) : [])
        return { current: checkCurrent === false ? false : this.taskAcceptance(taskId).current, decisionId: decision?.id ?? null,
          runId: meta?.acceptedRunId ?? null, candidateId: decision?.candidateId ?? null, acceptedAt: decision?.acceptedAt ?? null,
          reportRefs: artifacts.map(artifact => ({ pageId: artifact.pageId, revisionId: artifact.revisionId })),
          reviewedInputs: decision?.reviewedInputs ?? [] }
      },
      changed: (spaceId) => { this.changed(spaceId, 'verification-case') },
      ownerChanged: (spaceId, taskId, owner, previous) => this.settleAssignment(spaceId, taskId, { owner, previous }),
      fail: (code, message) => { throw new SpaceStateError(code, message) },
    })
    for (const [commentId, comment] of this.comments.entries()) {
      if (comment.replyState !== 'pending' || !this.replyOwnerStopped(comment.replyOwner)) continue
      const answered = comment.sessionId !== null && [...this.comments.entries()].some(([, reply]) =>
        reply.parentId === commentId && reply.sessionId === comment.sessionId && reply.authorId === comment.mentionAgentId)
      await this.comments.put(commentId, { ...comment, replyState: answered ? 'answered' : 'failed',
        replyError: answered ? null : 'The reply was interrupted by a host restart. Mention the AI member again to retry.' })
    }
    await this.healSpaceIdentitiesLocked()
    await this.ctx.inject(['workspaceRegistry'], async (scope) => {
      let active = true
      scope.effect(() => () => { active = false }, 'space.localMountWriters')
      await this.exclusive('mounts', async () => {
        for (const [id, mount] of this.requireMounts().entries()) {
          if (mount.writerHost !== '' || mount.status !== 'active') continue
          const space = this.requireSpaces().get(mount.spaceId)
          if (space?.lifecycle !== 'active' || space.mountWorkspaceId !== mount.directoryWorkspaceId) continue
          if (!await isManagedSpaceDirectory(scope, mount.spaceId, mount.directoryWorkspaceId)) continue
          if (!active) return
          await this.requireMounts().put(id, { ...mount, writerHost: hostname() })
        }
      })
    })
    await this.backfillStandardTaskProperties()
    const spaceRoot = new SpaceRootService(this.ctx, this)
    this.ctx.effect(function* () {
      yield spaceRoot.start()
      yield spaceRoot.ctxProvide()
    }, 'space.root')
  }

  private replyOwnerStopped(owner: CommentRecord['replyOwner']): boolean {
    if (owner === null || owner.hostId !== this.replyOwner.hostId) return false
    if (owner.pid === process.pid) return false
    try {
      process.kill(owner.pid, 0)
      return false
    } catch (error) {
      // Access denial and unknown errors cannot establish that another writer stopped.
      return error instanceof Error && 'code' in error && error.code === 'ESRCH'
    }
  }

  /**
   * Create a space. One directory workspace mounts into at most one space.
   * @param title - display title.
   * @param mountWorkspaceId - existing directory workspace, or null.
   * @param createdBy - creating principal, or null for the host.
   * @param titleSource - whether the title follows the interface language.
   * @returns the stored space.
   */
  async createSpace(title: string, mountWorkspaceId: string | null = null, createdBy: string | null = null,
    titleSource: SpaceRecord['titleSource'] = 'manual'): Promise<Stored<SpaceRecord>> {
    return this.exclusive('mounts', async () => {
      if (mountWorkspaceId !== null && this.mountTaken(mountWorkspaceId, null)) {
        throw new SpaceStateError('mount/workspace-taken', `workspace '${mountWorkspaceId}' is already mounted`)
      }
      const scopedSpaces = this.accountScope.mode === 'account'
        ? this.visibleSpaces(this.accountScope.principalId, true)
        : this.listSpaces()
      if (titleSource === 'manual' && scopedSpaces.some(space => !space.deleted
        && normalizeSpaceName(space.title) === normalizeSpaceName(title))) {
        throw new DocsStateError('space/duplicate-name', `A Space named '${title.trim()}' already exists. Choose another name.`)
      }
      const id = randomUUID()
      const now = new Date().toISOString()
      const ownerPrincipal = createdBy ?? (this.accountScope.mode === 'account' ? this.accountScope.principalId : null)
      const record: SpaceRecord = {
        revision: 1,
        homeNodeId: null,
        title, titleSource, mountWorkspaceId, archived: false, lifecycle: 'active', archivedAt: null, archivedBy: null,
        createdBy: ownerPrincipal, settings: defaultSettings(), createdAt: now, updatedAt: now,
      }
      await this.requireSpaces().put(id, record)
      if (mountWorkspaceId !== null) await this.putMount(id, mountWorkspaceId, null, null, '')
      if (this.accountScope.mode === 'account' && createdBy === null) {
        const principalId = this.accountScope.principalId
        if (this.requirePrincipals().get(principalId) === undefined) {
          await this.ensurePrincipal(principalId, 'account', 'Owner', null)
        }
        await this.setMember(id, principalId, 'owner')
      }
      this.changed(id, 'space-created')
      return { id, ...record }
    })
  }

  /**
   * List spaces.
   * @returns stored spaces.
   */
  listSpaces(): Stored<SpaceRecord>[] {
    return [...this.requireSpaces().entries()].map(([id, record]) => ({ id, ...record }))
  }

  /**
   * Read one space.
   * @param spaceId - space id.
   * @returns the space, or undefined.
   */
  getSpace(spaceId: string): Stored<SpaceRecord> | undefined {
    const record = this.requireSpaces().get(spaceId)
    return record === undefined ? undefined : { id: spaceId, ...record }
  }

  /**
   * Get the public document publication ledger for a Host route adapter.
   * @returns the active Space publication service.
   */
  [spacePublicDocuments](): PublicDocumentLinks {
    return this.ready(this.publicDocuments)
  }

  /**
   * Rename a space.
   * @param spaceId - space id.
   * @param title - next title.
   * @param preconditions - optional current-authority and displayed-revision checks.
   * @returns the stored space.
   */
  async renameSpace(spaceId: string, title: string, preconditions: SpaceWritePreconditions = {}): Promise<Stored<SpaceRecord>> {
    return this.exclusive(`settings:${spaceId}`, async () => {
      preconditions.authorize?.()
      this.requireSpace(spaceId)
      const next = await this.requireSpaces().update(spaceId, (space) => {
        preconditions.authorize?.()
        if (preconditions.expectedRevision !== undefined && space.revision !== preconditions.expectedRevision) {
          throw new SpaceStateError('page/revision-conflict', 'space revision changed; refresh before saving')
        }
        return { ...space, title, titleSource: 'manual' as const, revision: space.revision + 1,
          updatedAt: new Date().toISOString() }
      })
      this.changed(spaceId, 'space-renamed')
      return { id: spaceId, ...next }
    })
  }

  /**
   * Retain a space's default home identity independently of the page's title or parent.
   * @param spaceId - containing logical space.
   * @param pageId - active readable home page in that space.
   * @param actorId - current space owner or administrator.
   * @param preconditions - optional logical revision and current delegation checks.
   * @returns the stored logical space with its advanced revision.
   */
  async setSpaceHome(spaceId: string, pageId: string, actorId: string,
    preconditions: SpaceWritePreconditions = {}): Promise<Stored<SpaceRecord>> {
    return this.exclusive(`settings:${spaceId}`, async () => {
      this.assertRole(spaceId, actorId, 'admin')
      const next = await this.requireSpaces().update(spaceId, (space) => {
        preconditions.authorize?.()
        this.assertRole(spaceId, actorId, 'admin')
        const page = this.requirePage(pageId)
        this.assertPageAction(pageId, actorId, 'read')
        if (page.spaceId !== spaceId || page.lifecycle !== 'active') {
          throw new SpaceStateError('page/forbidden', 'the home page must be active in this logical space')
        }
        if (preconditions.expectedRevision !== undefined && space.revision !== preconditions.expectedRevision) {
          throw new SpaceStateError('page/revision-conflict', 'space revision changed; refresh before saving its home')
        }
        return { ...space, homeNodeId: pageId, revision: space.revision + 1, updatedAt: new Date().toISOString() }
      })
      this.changed(spaceId, 'space-home')
      return { id: spaceId, ...next }
    })
  }

  /**
   * Point a space at a directory workspace, or clear the mount.
   * @param spaceId - space id.
   * @param mountWorkspaceId - directory workspace, or null.
   * @returns the stored space.
   */
  async setMount(spaceId: string, mountWorkspaceId: string | null): Promise<Stored<SpaceRecord>> {
    return this.exclusive('mounts', async () => {
      if (mountWorkspaceId !== null && this.mountTaken(mountWorkspaceId, spaceId)) {
        throw new SpaceStateError('mount/workspace-taken', `workspace '${mountWorkspaceId}' is already mounted`)
      }
      this.requireSpace(spaceId)
      if (mountWorkspaceId === null) {
        for (const [mountId, mount] of this.requireMounts().entries()) {
          if (mount.spaceId === spaceId && mount.status === 'active') {
            await this.requireMounts().put(mountId, { ...mount, status: 'detached' })
          }
        }
      } else {
        const writer = await isManagedSpaceDirectory(this.ctx, spaceId, mountWorkspaceId) ? hostname() : ''
        await this.putMount(spaceId, mountWorkspaceId, null, null, writer)
      }
      const next = await this.requireSpaces().update(spaceId, current => ({ ...current, mountWorkspaceId,
        revision: current.revision + 1, updatedAt: new Date().toISOString() }))
      if (mountWorkspaceId !== null) this.scratchPrimarySpaces.add(spaceId)
      else this.scratchPrimarySpaces.delete(spaceId)
      this.changed(spaceId, 'mount-changed')
      return { id: spaceId, ...next }
    })
  }

  /**
   * Create a page and its first revision.
   * A mount-file page records the project-relative path and does not copy bytes.
   * Initial task agreements and database definitions become visible with the page; request ids make retries idempotent.
   * Creation checks destination permissions before preparation and publication; omitted actors retain trusted-host authority.
   * @param input - page identity and first body.
   * @param authorize - optional live delegation check before preparation and publication.
   * @returns the page and its head revision.
   */
  async createPage(
    input: CreatePageInput, authorize?: () => void,
  ): Promise<{ page: Stored<PageRecord>; revision: Stored<RevisionRecord> }> {
    return this.createPageRecord(input, undefined, undefined, undefined, authorize)
  }

  private async createPageRecord(input: CreatePageInput, parentWrites?: OperationWrites, commentParentId?: string, workSetId?: string,
    authorize?: () => void, draftRetryTitles: readonly string[] = []):
  Promise<{ page: Stored<PageRecord>; revision: Stored<RevisionRecord> }> {
    return this.exclusive('tree', async () => {
      this.requireSpace(input.spaceId)
      const assertDestination = (actorId: string): void => {
        authorize?.()
        if (workSetId !== undefined) {
          if (input.parentId == null) throw new SpaceStateError('page/forbidden', 'a work set must create beneath an authorized page')
          this.assertWorkSetPage(workSetId, input.parentId, 'write')
        }
        if (commentParentId === undefined) { this.assertDestination(input.spaceId, input.parentId ?? null, actorId); return }
        const parent = this.requirePage(commentParentId)
        if (parent.lifecycle !== 'active' || parent.spaceId !== input.spaceId || input.parentId !== commentParentId
          || input.kind !== 'content' || input.bodyKind !== 'file') {
          throw new SpaceStateError('page/forbidden', 'a discussion upload must be a file under its comment page')
        }
        this.assertPageAction(commentParentId, actorId, 'comment')
        this.assertPageAction(commentParentId, actorId, 'read')
      }
      let pageId: string = randomUUID()
      const writes = parentWrites ?? { items: [], revisionIds: [] }
      try {
        const agreement = input.taskAgreement
        const definition = input.databaseDefinition
        const requestIds = [input.requestId, agreement?.requestId, definition?.requestId].filter(id => id !== undefined)
        const requestId = requestIds[0]
        if (new Set(requestIds).size > 1 || (agreement !== undefined && definition !== undefined)) {
          throw new SpaceStateError('page/revision-conflict', 'a page creation has one request identity and one page kind')
        }
        if (input.privateDraft === true && (requestId === undefined || input.actorId === undefined || input.kind !== 'content')) {
          throw new SpaceStateError('page/forbidden', 'private drafts require content, an actor and a request identity')
        }
        if (requestId !== undefined) {
          if (requestId.trim() === '' || input.actorId === undefined) {
            throw new SpaceStateError('page/forbidden', 'page creation retry requires an actor and request id')
          }
          const { requestId: _, authorPrincipalId: _author, taskAgreement, databaseDefinition, ...content } = input
          const digest = (fields: typeof content): string => createHash('sha256').update(JSON.stringify({
            content: Object.fromEntries(Object.entries(fields).sort(([left], [right]) => left.localeCompare(right))),
            agreement: taskAgreement === undefined ? null : { objective: taskAgreement.objective,
              acceptanceCriteria: taskAgreement.acceptanceCriteria, outputPageId: taskAgreement.outputPageId ?? null,
              ownerPersonId: taskAgreement.ownerPersonId, dueAt: taskAgreement.dueAt, priority: taskAgreement.priority },
            database: databaseDefinition === undefined ? null : { viewName: databaseDefinition.viewName,
              properties: databaseDefinition.properties.map(property => ({ name: property.name, type: property.type })) },
          })).digest('hex')
          const payloadDigest = digest(content)
          const existing = this.rows(this.requirePageMeta(), meta => meta.creationRequest?.requestId === requestId
            && meta.creationRequest.spaceId === input.spaceId && meta.creationRequest.actorId === input.actorId)[0]
          if (existing !== undefined) {
            authorize?.()
            const previousDigest = existing.creationRequest?.payloadDigest
            const { initialTaskProjectId: _project, ...unfiled } = content
            if (previousDigest !== payloadDigest && !draftRetryTitles.some(title =>
              previousDigest === digest({ ...content, title }) || previousDigest === digest({ ...unfiled, title }))) {
              throw new SpaceStateError('page/revision-conflict', 'this page creation request id already identifies different content')
            }
            pageId = existing.id
            const recovered = await this.recoverCreatedPage(pageId, input.actorId)
            if (recovered !== undefined) return recovered
          }
          assertDestination(input.actorId)
          if (existing === undefined) await this.requirePageMeta().put(pageId, {
            createdBy: input.actorId, verified: false, audience: input.privateDraft === true ? 'private' : 'space',
            properties: [], propertyRevision: 0,
            creationRequest: { requestId, spaceId: input.spaceId, actorId: input.actorId, payloadDigest },
          })
        }
        if (input.initialProject !== undefined && (input.kind !== 'organization' || input.organizationRole !== 'project'
          || input.initialProject.spaceId !== input.spaceId || input.actorId === undefined || requestId === undefined)) {
          throw new SpaceStateError('page/forbidden', 'logical project creation requires its page, actor, space, and request identity')
        }
        const projectId = input.initialTaskProjectId
        const assertInitialTaskProject = (): void => {
          if (projectId === undefined) return
          if (input.kind !== 'task' || input.actorId === undefined || requestId === undefined) {
            throw new SpaceStateError('page/forbidden', 'an initial task project requires a task, actor, and creation request')
          }
          this.assertPageAction(projectId, input.actorId, 'read')
          const project = this.requirePage(projectId)
          if (project.spaceId !== input.spaceId || project.lifecycle !== 'active' || project.project?.status !== 'active') {
            throw new SpaceStateError('page/not-found', 'the task project is unavailable')
          }
        }
        assertInitialTaskProject()
        if (requestId === undefined) assertDestination(input.actorId ?? 'owner')
        if (input.blocks !== undefined) this.assertBlockTargets(input.blocks, input.actorId ?? 'owner')
        if (input.plannedTask !== undefined) {
          if (input.kind !== 'task' || !input.requestId || !input.actorId || agreement !== undefined) {
            throw new SpaceStateError('page/forbidden', 'A planned task requires an actor and a creation request.')
          }
          await this.requireTaskMeta().put(pageId, { ...this.emptyTask(), ...input.plannedTask })
        }
        const validateAssignee = (actorId: string): void => {
          const listed = input.assigneeAgentId == null ? undefined : this.directoryAgent(input.spaceId, input.assigneeAgentId)
          if (listed !== undefined) this.assertDirectoryAssignable(listed, actorId)
          else if (input.assigneeAgentId != null) {
            const agent = this.requireAgent(input.assigneeAgentId)
            this.assertPageAction(agent.pageId, actorId, 'read')
            if (agent.spaceId !== input.spaceId || agent.status !== 'active' || !agent.mayOwnTasks) {
              throw new SpaceStateError('page/forbidden', 'the assigned agent cannot own a task in this space')
            }
          }
          const personId = agreement?.ownerPersonId
          if (personId == null) return
          const member = this.requireMembers().get(`${input.spaceId}\0${personId}`)
          const principal = this.getPrincipal(personId)
          if (member?.status !== 'active' || member.role === 'guest' || (principal?.kind !== 'account' && principal?.kind !== 'local-user')) {
            throw new SpaceStateError('page/forbidden', 'the assigned person must be an active non-guest member of this space')
          }
          if (input.parentId != null) this.assertPageAction(input.parentId, personId, 'read')
        }
        if (agreement !== undefined) {
          if (input.kind !== 'task' || input.bodyKind !== 'prose' || (input.status !== undefined && input.status !== 'draft')
            || input.actorId === undefined || agreement.objective.trim() === ''
            || (input.assigneeAgentId == null && agreement.ownerPersonId === undefined)
            || (input.assigneeAgentId != null && agreement.ownerPersonId !== undefined)) {
            throw new SpaceStateError('page/forbidden', 'initial task agreement requires an actor, request id, and a valid assignee selection')
          }
          if (agreement.priority != null && !Number.isSafeInteger(agreement.priority)) {
            throw new SpaceStateError('page/forbidden', 'initial task priority must be an integer')
          }
          if (agreement.dueAt != null && (!Number.isFinite(Date.parse(agreement.dueAt))
            || new Date(agreement.dueAt).toISOString() !== agreement.dueAt)) {
            throw new SpaceStateError('page/forbidden', 'initial task due time must be an ISO 8601 timestamp')
          }
          validateAssignee(input.actorId)
          if (agreement.outputPageId != null) {
            this.assertPageAction(agreement.outputPageId, input.actorId, 'write')
            if (this.requirePage(agreement.outputPageId).spaceId !== input.spaceId) {
              throw new SpaceStateError('page/forbidden', 'task output must belong to the same space')
            }
          }
          await this.requireTaskMeta().put(pageId, { ...this.emptyTask(), objective: agreement.objective,
            acceptanceCriteria: agreement.acceptanceCriteria, outputPageId: agreement.outputPageId ?? null,
            ownerPrincipalId: agreement.ownerPersonId === undefined ? input.actorId : agreement.ownerPersonId,
            priority: agreement.priority ?? null })
        }
        if (definition !== undefined) {
          if (input.kind !== 'organization' || input.bodyKind !== 'prose' || input.actorId === undefined
            || definition.viewName.trim() === '') {
            throw new SpaceStateError('page/forbidden', 'database creation requires an organization page, actor, and named view')
          }
          const database = this.requireDatabases().get(pageId) ?? {
            spaceId: input.spaceId, pageId, revision: 0,
            properties: definition.properties.map(property => databaseProperty.parse({ ...property, id: randomUUID() })),
          }
          await this.requireDatabases().put(pageId, database)
          if (this.rows(this.requireViews(), view => view.databasePageId === pageId).length === 0) {
            await this.saveView({ spaceId: input.spaceId, databasePageId: pageId, name: definition.viewName,
              kind: 'table', filterPropertyId: null, filterEquals: null, sortPropertyId: null, groupPropertyId: null })
          }
        }
        this.assertParent(input.spaceId, input.parentId ?? null)
        if (input.blobId != null && this.requireBlobs().get(input.blobId) === undefined) {
          throw new SpaceStateError('page/not-found', 'page file bytes are unavailable')
        }
        if (input.assigneeAgentId != null) {
          const listed = this.directoryAgent(input.spaceId, input.assigneeAgentId)
          if (listed !== undefined) {
            if (input.kind !== 'content' && input.kind !== 'task') {
              throw new SpaceStateError('page/forbidden', 'the selected member cannot own this record')
            }
            this.assertDirectoryAssignable(listed, input.actorId ?? 'owner')
          } else {
            const assigned = this.requireAgent(input.assigneeAgentId)
            if ((input.kind !== 'content' && input.kind !== 'task') || assigned.spaceId !== input.spaceId
              || assigned.status !== 'active' || !assigned.mayOwnTasks) {
              throw new SpaceStateError('page/forbidden', 'the selected member cannot own this record')
            }
            this.assertPageAction(assigned.pageId, input.actorId ?? 'owner', 'read')
          }
        }
        if (input.kind === 'task' && input.bodyKind !== 'prose') throw new Error('tasks are prose pages')
        const relativePath = input.mountRelativePath ?? null
        if (input.bodyKind === 'mount-file') this.claimPath(input.spaceId, relativePath, input.mountId ?? null)
        const preparedRevision = requestId === undefined ? undefined
          : this.rows(this.requireRevisions(), revision => revision.pageId === pageId && revision.sequence === 1)[0]
        const revision = preparedRevision ?? await this.putRevision(
          pageId, null, 0, input.mediaType, input.text ?? null, input.digest ?? null, {
            origin: input.origin ?? (input.bodyKind === 'mount-file' ? 'import' : 'edit'),
            authorPrincipalId: input.authorPrincipalId ?? input.actorId ?? null,
            ...(input.blocks === undefined ? {} : { blocks: input.blocks }),
            fileName: input.fileName ?? null,
            byteSize: input.byteSize ?? null,
            language: input.language ?? null,
            blobId: input.blobId ?? null,
            mountId: input.mountId ?? null,
            externalUri: input.externalUri ?? null,
          })
        writes.revisionIds.push(revision.id)
        const now = revision.createdAt
        const taskKey = input.kind === 'task' ? await this.issueTaskKey(input.spaceId) : undefined
        const safeTitle = normalizePageTitle(input.title)
        const page: PageRecord = pageRecord.parse({
          ...(input.initialProject === undefined ? {} : { project: { ...input.initialProject, pageId, createdAt: now, updatedAt: now } }),
          ...(taskKey === undefined ? {} : { taskKey }),
          spaceId: input.spaceId,
          title: safeTitle,
          kind: input.kind,
          parentId: input.parentId ?? null,
          bodyKind: input.bodyKind,
          mediaType: input.mediaType,
          mountRelativePath: input.bodyKind === 'mount-file' ? relativePath : null,
          status: input.kind === 'task' ? input.status ?? (agreement?.ownerPersonId == null ? 'draft' : 'queued') : null,
          assigneeAgentId: input.kind === 'task' || input.kind === 'content' ? input.assigneeAgentId ?? null : null,
          sessionId: null,
          weight: input.kind === 'task' ? input.weight ?? 1 : null,
          organizationRole: definition === undefined ? input.kind === 'organization' ? input.organizationRole ?? null : null : 'database',
          lifecycle: 'active',
          previousParentId: null,
          favorite: false,
          orderKey: now,
          dueAt: agreement?.dueAt ?? null,
          aclMode: input.privateDraft === true ? 'restrict' : 'inherit',
          tags: [],
          headRevisionId: revision.id,
          createdBy: input.actorId ?? null,
          sourcePageId: input.sourcePageId ?? null,
          sourceRevisionId: input.sourceRevisionId ?? null,
          cover: null,
          icon: null,
          locked: false,
          fullWidth: false,
          smallText: false,
          template: false,
          trashedAt: null,
          purgedAt: null,
          createdAt: now,
          updatedAt: now,
        })
        await this.replaceReferences(pageId, input.spaceId, revision.text, revision.id)
        if (agreement !== undefined && input.actorId !== undefined) {
          const owner = agreement.ownerPersonId ?? null
          const noticed = this.rows(this.requireNotices(), notice => notice.pageId === pageId && notice.kind === 'assignment').length > 0
          if (!noticed && (owner !== null || input.assigneeAgentId != null)) {
            await this.settleAssignment(input.spaceId, pageId, owner === null
              ? { shared: safeTitle } : { owner, previous: null, actorId: input.actorId, summary: safeTitle })
          }
          validateAssignee(input.actorId)
        }
        assertDestination(input.actorId ?? 'owner')
        if (input.audience === 'private') {
          if (input.actorId === undefined) throw new SpaceStateError('page/forbidden', 'a private page needs its creating actor')
          // Written before the page row so no reader can observe the page with Space-wide visibility.
          const previous = this.requirePageMeta().get(pageId)
          await this.requirePageMeta().put(pageId, {
            properties: previous?.properties ?? [], propertyRevision: previous?.propertyRevision ?? 0,
            verified: previous?.verified ?? false, ...previous, createdBy: input.actorId, audience: 'private',
          })
        }
        // Publishing the page exposes its prepared body, agreement, or database in one durable write.
        const privateActor = input.privateDraft === true ? input.actorId : undefined
        if (privateActor !== undefined) {
          await this.ready(this.domain).transaction((tx) => {
            authorize?.()
            tx.table('grants').put(`${pageId}\0${privateActor}`, {
              pageId, spaceId: input.spaceId, agentId: privateActor, granteePrincipalId: privateActor, level: 'edit',
              actions: ['read', 'comment', 'write', 'copy'], pinRevisionId: null, expiresAt: null, revokedAt: null,
            })
            tx.table('pages').put(pageId, page)
          })
        } else {
          if (projectId === undefined) {
            await this.requirePages().put(pageId, page)
          } else {
            await this.ready(this.domain).transaction((tx) => {
              assertDestination(input.actorId ?? 'owner')
              assertInitialTaskProject()
              tx.table('task_relations').put(pageId, {
                spaceId: input.spaceId, taskPageId: pageId, revision: 1,
                projectIds: [projectId], primaryProjectId: projectId, dependencyTaskIds: [], requests: [],
              })
              tx.table('pages').put(pageId, page)
            })
          }
        }
        if (input.kind === 'task') await this.ensureStandardTaskProperties(page.parentId)
        writes.items.push({ targetId: pageId, result: 'written', message: 'page created', status: 'succeeded', errorCode: null })
        if (parentWrites === undefined) {
          await this.note(input.spaceId, 'create-page', input.actorId ?? 'owner', 'succeeded', writes.items, writes.revisionIds)
        }
        this.changed(input.spaceId, 'page-created')
        this.ctx.emit('space/record-event', { spaceId: input.spaceId, pageId, kind: 'created', actorId: input.actorId ?? 'owner' })
        return { page: { id: pageId, ...page }, revision }
      } catch (error) {
        if (parentWrites === undefined) {
          await this.recordOperationFailure(input.spaceId, 'create-page', input.actorId ?? 'owner', pageId,
            error, writes.items, writes.revisionIds, null)
        }
        throw error
      }
    })
  }

  private async recoverCreatedPage(pageId: string, actorId: string):
  Promise<{ page: Stored<PageRecord>; revision: Stored<RevisionRecord> } | undefined> {
    const page = this.getPage(pageId)
    if (page === undefined) return undefined
    this.assertPageAction(pageId, actorId, 'write')
    const recorded = this.rows(this.requireReceipts(), receipt => receipt.operation === 'create-page'
      && receipt.status === 'succeeded' && receipt.items.some(item => item.targetId === pageId)).length > 0
    if (!recorded) await this.note(page.spaceId, 'create-page', actorId, 'succeeded', [
      { targetId: pageId, result: 'written', message: 'page creation recovered' },
    ], [page.headRevisionId])
    this.changed(page.spaceId, 'page-created')
    return { page, revision: { id: page.headRevisionId, ...this.requireRevision(page.headRevisionId) } }
  }

  /**
   * List pages in one space.
   * @param spaceId - space id.
   * @returns pages.
   */
  listPages(spaceId: string): Stored<PageRecord>[] {
    return this.rows(this.requirePages(), page => page.spaceId === spaceId)
  }

  /**
   * Read one page.
   * @param pageId - page id.
   * @returns the page, or undefined.
   */
  getPage(pageId: string): Stored<PageRecord> | undefined {
    const page = this.requirePages().get(pageId)
    return page === undefined ? undefined : { id: pageId, ...page }
  }

  /**
   * Change page fields that are not the body.
   * @param pageId - page id.
   * @param input - fields to replace.
   * @param expectedHeadId - confirmed head, when the update follows a preview.
   * @param expectedTitle - title displayed when editing; checked independently from the body head.
   * @param preconditions - optional complete-state revision and live authorization checks inside the write queue.
   * @returns the stored page.
   */
  async updatePage(pageId: string, input: UpdatePageInput, expectedHeadId?: string, expectedTitle?: string,
    preconditions: PageWritePreconditions = {}): Promise<Stored<PageRecord>> {
    const save = () => this.exclusive('tree', () => this.exclusive(`page:${pageId}`, async () => {
      const page = this.requirePage(pageId)
      const completed: ReceiptRecord['items'] = []
      try {
        this.assertPageWrite(page, preconditions)
        if (expectedTitle !== undefined && page.title !== expectedTitle) {
          throw new SpaceStateError('page/revision-conflict', 'page title changed; refresh before saving')
        }
        if (expectedHeadId !== undefined && page.headRevisionId !== expectedHeadId) {
          throw new SpaceRevisionConflictError(pageId, expectedHeadId, page.headRevisionId)
        }
        const agent = page.kind === 'agent' ? this.listAgents(page.spaceId).find(candidate => candidate.pageId === pageId) : undefined
        if (input.title !== undefined && agent !== undefined && this.listAgents(page.spaceId)
          .some(candidate => candidate.id !== agent.id && candidate.name === input.title)) {
          throw new SpaceStateError('page/forbidden', 'another agent already uses this name')
        }
        const parentId = input.parentId === undefined ? page.parentId : input.parentId
        this.assertParent(page.spaceId, parentId)
        if (parentId !== null && this.wouldCycle(pageId, parentId)) throw new SpaceStateError('page/cycle', 'parent would create a cycle')
        if (input.template === true && (page.kind !== 'content' || page.bodyKind !== 'prose')) {
          throw new DocsStateError('template/not-content', 'Only a prose content page can be a template.')
        }
        if (input.assigneeAgentId != null) {
          const owner = this.getAgent(input.assigneeAgentId)
          const eligible = owner === undefined
            ? this.directoryAgent(page.spaceId, input.assigneeAgentId)?.status === 'active'
            : owner.spaceId === page.spaceId && owner.status === 'active' && owner.mayOwnTasks
          if (!eligible || (page.kind !== 'content' && page.kind !== 'task')) {
            throw new SpaceStateError('forbidden', 'this agent cannot own the record')
          }
        }
        const safeInputTitle = input.title === undefined ? undefined : normalizePageTitle(input.title)
        const next: PageRecord = {
          ...page,
          title: safeInputTitle ?? page.title,
          parentId,
          assigneeAgentId: input.assigneeAgentId === undefined ? page.assigneeAgentId : input.assigneeAgentId,
          weight: input.weight === undefined ? page.weight : input.weight,
          organizationRole: input.organizationRole === undefined ? page.organizationRole : input.organizationRole,
          favorite: input.favorite ?? page.favorite,
          dueAt: input.dueAt === undefined ? page.dueAt : input.dueAt,
          aclMode: input.aclMode ?? page.aclMode,
          tags: input.tags === undefined ? page.tags : [...input.tags],
          orderKey: input.beforePageId === undefined ? input.orderKey ?? page.orderKey : this.orderBefore(page.spaceId, parentId,
            input.beforePageId, pageId),
          cover: input.cover === undefined ? page.cover : input.cover,
          icon: input.icon === undefined ? page.icon : input.icon,
          locked: input.locked ?? page.locked,
          fullWidth: input.fullWidth ?? page.fullWidth,
          smallText: input.smallText ?? page.smallText,
          template: input.template ?? page.template,
          updatedAt: new Date().toISOString(),
        }
        const stored = await this.requireDomain().transaction((tx) => {
          const table = tx.table('pages')
          const current = table.get(pageId)
          if (current === undefined) throw new SpaceStateError('page/not-found', 'the page is unavailable')
          this.assertPageWrite(current, preconditions)
          const updated = pageRecord.parse({ ...next, headRevisionId: current.headRevisionId, mediaType: current.mediaType,
            status: current.status, sessionId: current.sessionId, lifecycle: current.lifecycle,
            title: safeInputTitle ?? current.title,
            ...(current.project === undefined ? {} : { project: safeInputTitle === undefined || safeInputTitle === current.title
              ? current.project : { ...current.project, revision: current.project.revision + 1, updatedAt: next.updatedAt } }),
          })
          if (updated.aclMode !== current.aclMode || updated.parentId !== current.parentId) revokeDocumentLinks(tx, pageId, true)
          table.put(pageId, updated)
          // Commit receipt and audit in the same transaction so receipt/audit aborts roll back the page metadata write.
          tx.table('receipts').put(randomUUID(), {
            spaceId: page.spaceId,
            operation: 'update-page',
            actorId: 'owner',
            status: 'succeeded',
            previewId: null,
            writtenRevisionIds: [],
            items: [{ targetId: pageId, result: 'written', message: 'page updated', status: 'succeeded', errorCode: null }],
            createdAt: updated.updatedAt,
          })
          tx.table('audits').put(randomUUID(), {
            spaceId: page.spaceId,
            actorId: 'owner',
            action: 'update-page',
            pageId,
            detail: 'succeeded: page updated',
            at: updated.updatedAt,
          })
          return updated
        })
        completed.push({ targetId: pageId, result: 'written', message: 'page metadata saved', status: 'succeeded', errorCode: null })
        if (agent !== undefined && input.title !== undefined) {
          const current = this.requireAgents().get(agent.id)
          if (current === undefined) throw new SpaceStateError('page/not-found', 'agent no longer exists')
          await this.requireAgents().put(agent.id, { ...current, name: stored.title, updatedAt: stored.updatedAt })
          await this.syncAgentPrincipalName(agent.id, stored.title)
        }
        if (input.assigneeAgentId !== undefined && input.assigneeAgentId !== page.assigneeAgentId) {
          await this.settleAssignment(page.spaceId, pageId, { shared: next.title })
        }
        if (input.title !== undefined && input.title !== page.title) await this.addNotice(page.spaceId, pageId, 'update', input.title)
        this.changed(page.spaceId, 'page-updated', next.parentId === page.parentId && next.aclMode === page.aclMode
          && next.assigneeAgentId === page.assigneeAgentId)
        return { id: pageId, ...stored }
      } catch (error) {
        try {
          await this.recordOperationFailure(page.spaceId, 'update-page', 'owner', pageId, error, completed, [], null)
        } catch (_failureReceiptError) {
          // Preserve the original failure when receipt persistence itself aborts.
        }
        throw error
      }
    }))
    return this.requirePage(pageId).kind === 'agent' ? this.exclusive('agent-settings', save) : save()
  }

  /**
   * Hide a page in the trash without deleting its bytes or history.
   * @param pageId - page id.
   * @param preconditions - optional complete-state revision and live authorization checks.
   * @returns the stored page.
   */
  async trashPage(pageId: string, preconditions: PageWritePreconditions = {}): Promise<Stored<PageRecord>> {
    return this.exclusive('run-state', async () => {
      if (this.openRun(pageId) !== undefined) throw new SpaceStateError('task/active-run', 'a task with an open run stays in the tree')
      return this.setLifecycle(pageId, 'trashed', undefined, preconditions)
    })
  }

  /**
   * Return a trashed page to the tree.
   * @param pageId - page id.
   * @param preconditions - optional complete-state revision and live authorization checks.
   * @returns the stored page.
   */
  async untrashPage(pageId: string, preconditions: PageWritePreconditions = {}): Promise<Stored<PageRecord>> {
    return this.setLifecycle(pageId, 'active', undefined, preconditions)
  }

  /**
   * Copy a page under a new id. A mounted file becomes a prose snapshot so the path stays unique.
   * @param pageId - page to copy.
   * @returns the new page and its first revision.
   */
  async duplicatePage(pageId: string): Promise<{ page: Stored<PageRecord>; revision: Stored<RevisionRecord> }> {
    const page = this.requirePage(pageId)
    const head = this.requireRevision(page.headRevisionId)
    const sourceBlob = head.blobId === null ? undefined : this.requireBlobs().get(head.blobId)
    if (head.blobId !== null && sourceBlob === undefined) throw new SpaceStateError('page/not-found', 'source file bytes are unavailable')
    const blobId = sourceBlob === undefined ? null : await this.storeBlob(page.spaceId, sourceBlob.mediaType, sourceBlob.data)
    const copy = await this.createPage({
      spaceId: page.spaceId,
      title: `${page.title} 副本`,
      kind: page.kind === 'agent' ? 'content' : page.kind,
      bodyKind: page.bodyKind === 'mount-file' || page.bodyKind === 'purged' ? 'prose' : page.bodyKind,
      mediaType: page.mediaType,
      text: head.text,
      parentId: page.parentId,
      sourcePageId: pageId,
      sourceRevisionId: page.headRevisionId,
      origin: 'copy',
      blocks: head.blocks, digest: head.digest, blobId, fileName: head.fileName, byteSize: head.byteSize, language: head.language,
      ...(page.kind === 'task' && page.status !== null ? { status: page.status, weight: page.weight } : {}),
      ...(page.kind === 'organization' ? { organizationRole: page.organizationRole } : {}),
    })
    await this.copyPageProperties(pageId, copy.page.id)
    if (page.dueAt !== null || page.favorite || page.tags.length > 0) {
      const updated = await this.updatePage(copy.page.id, { favorite: page.favorite, dueAt: page.dueAt, tags: page.tags })
      return { page: updated, revision: copy.revision }
    }
    return copy
  }

  /**
   * Archive or reopen a space. Pages stay stored.
   * @param spaceId - space id.
   * @param archived - whether the space leaves the ordinary list.
   * @param preconditions - optional current-authority and displayed-revision checks.
   * @returns the stored space.
   */
  async setArchived(spaceId: string, archived: boolean, preconditions: SpaceWritePreconditions = {}): Promise<Stored<SpaceRecord>> {
    return this.exclusive(`settings:${spaceId}`, async () => {
      preconditions.authorize?.()
      this.requireSpace(spaceId)
      const next = await this.requireDomain().transaction((tx) => {
        const table = tx.table('spaces')
        const space = table.get(spaceId)
        if (space === undefined) throw new SpaceStateError('page/not-found', 'the Space is unavailable')
        preconditions.authorize?.()
        if (preconditions.expectedRevision !== undefined && space.revision !== preconditions.expectedRevision) {
          throw new SpaceStateError('page/revision-conflict', 'space revision changed; refresh before saving')
        }
        const now = new Date().toISOString()
        if (space.deleted) throw new SpaceStateError('page/forbidden', 'Restore the deleted Space before archiving it.')
        const next = { ...space, archived, lifecycle: archived ? 'archived' as const : 'active' as const,
          archivedAt: archived ? now : null, archivedBy: archived ? 'owner' : null,
          revision: space.revision + 1, updatedAt: now }
        if (archived) revokeSpaceDocumentLinks(tx, spaceId)
        table.put(spaceId, next)
        return next
      })
      this.changed(spaceId, archived ? 'space-archived' : 'space-restored')
      return { id: spaceId, ...next }
    })
  }

  /** Hide a Space from both ordinary and archived listings, or undo its soft deletion.
   * @param spaceId - Local owner's Space.
   * @param deleted - Whether to hide the Space and retain its content for recovery.
   * @returns Current stored Space.
   */
  async setDeleted(spaceId: string, deleted: boolean): Promise<Stored<SpaceRecord>> {
    return this.exclusive(`settings:${spaceId}`, async () => {
      const stored = this.requireSpace(spaceId)
      if (Boolean(stored.deleted) === deleted) return { ...stored, id: spaceId }
      const now = new Date().toISOString()
      const next = await this.requireDomain().transaction((tx) => {
        const table = tx.table('spaces')
        const space = table.get(spaceId)
        if (space === undefined) throw new SpaceStateError('page/not-found', 'the Space is unavailable')
        const archived = deleted || space.deleted?.wasArchived === true
        const next = { ...space, archived, lifecycle: archived ? 'archived' as const : 'active' as const,
          deleted: deleted ? { at: now, wasArchived: space.archived } : null,
          revision: space.revision + 1, updatedAt: now }
        if (deleted) revokeSpaceDocumentLinks(tx, spaceId)
        table.put(spaceId, next)
        return next
      })
      this.changed(spaceId, deleted ? 'space-deleted' : 'space-restored')
      return { ...next, id: spaceId }
    })
  }

  private assertPageWrite(page: PageRecord, preconditions: PageWritePreconditions): void {
    preconditions.authorize?.()
    if (preconditions.expectedStateRevision !== undefined && pageMutationRevision(page) !== preconditions.expectedStateRevision) {
      throw new SpaceStateError('page/revision-conflict', 'page content or properties changed; read the page before saving')
    }
  }

  /**
   * Look up the page id previously created with `(spaceId, actorId, requestId)`.
   * @param spaceId - Space identifier.
   * @param actorId - Creation actor principal id.
   * @param requestId - Idempotency key supplied to `createPage`.
   * @returns existing page id, or `undefined` when no matching creation request is recorded.
   */
  findPageIdByCreationRequest(spaceId: string, actorId: string, requestId: string): string | undefined {
    const existing = this.rows(this.requirePageMeta(), meta => meta.creationRequest?.requestId === requestId
      && meta.creationRequest.spaceId === spaceId && meta.creationRequest.actorId === actorId)[0]
    return existing?.id
  }

  /**
   * Restore a page's exact prior lifecycle and/or metadata fields in place without advancing `updatedAt`
   * or appending receipts. Intended for error compensation when a multi-store action aborts.
   * @param pageId - Page identifier.
   * @param snapshot - Prior fields captured before the mutation.
   * @returns after persisting the restored page record (no-op if the page is missing or purged).
   */
  async restorePageSnapshot(
    pageId: string,
    snapshot: Partial<Pick<PageRecord, 'lifecycle' | 'parentId' | 'previousParentId' | 'trashedAt' | 'updatedAt' | 'title' | 'icon'>>,
  ): Promise<void> {
    await this.exclusive(`page:${pageId}`, async () => {
      const existing = this.requirePages().get(pageId)
      if (existing === undefined || existing.lifecycle === 'purged') return
      await this.requireDomain().transaction((tx) => {
        const table = tx.table('pages')
        const current = table.get(pageId)
        if (current === undefined || current.lifecycle === 'purged') return
        table.put(pageId, {
          ...current,
          ...('lifecycle' in snapshot ? { lifecycle: snapshot.lifecycle } : {}),
          ...('parentId' in snapshot ? { parentId: snapshot.parentId } : {}),
          ...('previousParentId' in snapshot ? { previousParentId: snapshot.previousParentId } : {}),
          ...('trashedAt' in snapshot ? { trashedAt: snapshot.trashedAt } : {}),
          ...('updatedAt' in snapshot ? { updatedAt: snapshot.updatedAt } : {}),
          ...('title' in snapshot ? { title: snapshot.title } : {}),
          ...('icon' in snapshot ? { icon: snapshot.icon } : {}),
        })
      })
      this.changed(existing.spaceId, 'page-restored')
    })
  }

  /**
   * Trash multiple pages atomically in a single transaction along with their receipt and audit entries.
   * @param pageIds - Page identifiers to trash.
   * @param preconditions - Optional complete-state revision and live authorization checks.
   * @returns Stored page records in input order.
   */
  async trashPages(pageIds: readonly string[], preconditions: PageWritePreconditions = {}): Promise<Stored<PageRecord>[]> {
    const uniqueIds = [...new Set(pageIds)]
    if (uniqueIds.length === 0) return []
    const firstId = uniqueIds[0]
    if (firstId === undefined) return []
    const sortedIds = [...uniqueIds].sort()
    const runLocked = async (index: number): Promise<Stored<PageRecord>[]> => {
      const lockId = sortedIds[index]
      if (lockId !== undefined) {
        return this.exclusive(`page:${lockId}`, () => runLocked(index + 1))
      }
      const firstPage = this.requirePage(firstId)
      const completed: ReceiptRecord['items'] = []
      try {
        for (const id of uniqueIds) {
          if (this.openRun(id) !== undefined) throw new SpaceStateError('task/active-run', 'a task with an open run stays in the tree')
          const page = this.requirePage(id)
          this.assertPageWrite(page, preconditions)
          if (page.lifecycle === 'purged') throw new SpaceStateError('page/not-found', 'a purged page cannot be trashed')
        }
        const now = new Date().toISOString()
        const transitionedSpaces = new Set<string>()
        const results = await this.requireDomain().transaction((tx) => {
          const table = tx.table('pages')
          const receiptItemsBySpace = new Map<string, ReceiptRecord['items']>()
          const storedById = new Map<string, Stored<PageRecord>>()
          for (const id of uniqueIds) {
            const current = table.get(id)
            if (current === undefined) throw new SpaceStateError('page/not-found', 'the page is unavailable')
            this.assertPageWrite(current, preconditions)
            if (current.lifecycle === 'purged') throw new SpaceStateError('page/not-found', 'a purged page cannot be trashed')
            if (current.lifecycle === 'trashed') {
              storedById.set(id, { id, ...current })
              continue
            }
            const updated: PageRecord = {
              ...current,
              lifecycle: 'trashed',
              previousParentId: current.parentId,
              trashedAt: now,
              updatedAt: now,
            }
            revokeDocumentLinks(tx, id, true)
            table.put(id, updated)
            storedById.set(id, { id, ...updated })
            transitionedSpaces.add(current.spaceId)
            const receiptItem = { targetId: id, result: 'written' as const, message: 'page-trashed', status: 'succeeded' as const, errorCode: null }
            const items = receiptItemsBySpace.get(current.spaceId) ?? []
            items.push(receiptItem)
            receiptItemsBySpace.set(current.spaceId, items)
            tx.table('audits').put(randomUUID(), {
              spaceId: current.spaceId,
              actorId: 'owner',
              action: 'page-trashed',
              pageId: id,
              detail: 'succeeded: page-trashed',
              at: now,
            })
          }
          for (const [spaceId, items] of receiptItemsBySpace) {
            tx.table('receipts').put(randomUUID(), {
              spaceId,
              operation: 'page-trashed',
              actorId: 'owner',
              status: 'succeeded',
              previewId: null,
              writtenRevisionIds: [],
              items,
              createdAt: now,
            })
          }
          return pageIds.flatMap((id) => {
            const stored = storedById.get(id)
            return stored === undefined ? [] : [stored]
          })
        })
        for (const spaceId of transitionedSpaces) this.changed(spaceId, 'page-trashed')
        return results
      } catch (error) {
        try {
          await this.recordOperationFailure(firstPage.spaceId, 'page-trashed', 'owner', firstId, error, completed, [], null)
        } catch (_failureReceiptError) {
          // Preserve the original failure when receipt persistence itself aborts.
        }
        throw error
      }
    }
    return this.exclusive('run-state', () => runLocked(0))
  }

  private async setLifecycle(pageId: string, lifecycle: 'active' | 'trashed', parentWrites?: OperationWrites,
    preconditions: PageWritePreconditions = {}): Promise<Stored<PageRecord>> {
    return this.exclusive(`page:${pageId}`, async () => {
      const page = this.requirePage(pageId)
      const completed = parentWrites?.items ?? []
      const reason = lifecycle === 'trashed' ? 'page-trashed' : 'page-restored'
      try {
        this.assertPageWrite(page, preconditions)
        if (page.lifecycle === 'purged') throw new SpaceStateError('page/not-found', 'a purged page cannot be restored')
        if (page.lifecycle === lifecycle) return { id: pageId, ...page }
        const previousParentId = page.previousParentId ?? page.parentId
        const previousParent = previousParentId === null ? undefined : this.requirePages().get(previousParentId)
        const restoredParentId = previousParent?.lifecycle === 'active' && previousParent.spaceId === page.spaceId
          ? previousParentId : null
        const now = new Date().toISOString()
        const receiptItem = { targetId: pageId, result: 'written' as const, message: reason, status: 'succeeded' as const, errorCode: null }
        const next = await this.requireDomain().transaction((tx) => {
          const table = tx.table('pages')
          const current = table.get(pageId)
          if (current === undefined) throw new SpaceStateError('page/not-found', 'the page is unavailable')
          this.assertPageWrite(current, preconditions)
          const updated = { ...current, lifecycle,
            previousParentId: lifecycle === 'trashed' ? current.parentId : current.previousParentId,
            parentId: lifecycle === 'active' ? restoredParentId : current.parentId,
            trashedAt: lifecycle === 'trashed' ? now : current.trashedAt, updatedAt: now }
          if (lifecycle === 'trashed') revokeDocumentLinks(tx, pageId, true)
          table.put(pageId, updated)
          if (parentWrites === undefined) {
            // Write receipt and audit inside the same transaction so an aborted receipt rolls back the lifecycle change.
            tx.table('receipts').put(randomUUID(), {
              spaceId: page.spaceId,
              operation: reason,
              actorId: 'owner',
              status: 'succeeded',
              previewId: null,
              writtenRevisionIds: [],
              items: [receiptItem],
              createdAt: now,
            })
            tx.table('audits').put(randomUUID(), {
              spaceId: page.spaceId,
              actorId: 'owner',
              action: reason,
              pageId,
              detail: `succeeded: ${reason}`,
              at: now,
            })
          }
          return updated
        })
        completed.push(receiptItem)
        this.changed(page.spaceId, reason)
        return { id: pageId, ...next }
      } catch (error) {
        if (parentWrites === undefined) {
          try {
            await this.recordOperationFailure(page.spaceId, reason, 'owner', pageId, error, completed, [], null)
          } catch (_failureReceiptError) {
            // Preserve the original failure when receipt persistence itself aborts.
          }
        }
        throw error
      }
    })
  }

  private wouldCycle(pageId: string, parentId: string): boolean {
    let cursor: string | null = parentId
    const seen = new Set<string>()
    while (cursor !== null) {
      if (cursor === pageId) return true
      /* v8 ignore next -- stored parent links are checked before they are written */
      if (seen.has(cursor)) return true
      seen.add(cursor)
      cursor = this.requirePages().get(cursor)?.parentId ?? null
    }
    return false
  }

  /**
   * Append a revision when the caller still sees the current head.
   * @param pageId - page to revise.
   * @param expectedHeadId - head the caller read.
   * @param body - next text or digest.
   * @param options - revision metadata and optional serialized filesystem writer.
   * @returns the new revision.
   */
  async appendRevision(
    pageId: string,
    expectedHeadId: string,
    body: { text?: string | null; digest?: string | null },
    options: RevisionOptions = {},
  ): Promise<Stored<RevisionRecord>> {
    return this.exclusive(`page:${pageId}`, () => this.commitRevision(pageId, expectedHeadId, body, options))
  }

  /**
   * Store one directory run's page text. The write waits for run, task, and tree changes already queued and holds
   * those queues until it is stored. The run, its page access, and `authorize` are checked in the same storage
   * transaction that advances the page head and records the run output, so a refused write stores nothing. The text
   * may add a link only to a page the run can read; links the replaced head already names may stay.
   * @param input - run, writable page, displayed head, and replacement text.
   * @param authorize - the caller's synchronous restrictions, repeated inside that transaction.
   * @returns the new head.
   * @throws SpaceStateError when the run or its access closed or the text adds an outside link, or
   * SpaceRevisionConflictError when the head moved.
   */
  async commitDirectoryRunText(input: { runId: string; pageId: string; expectedHeadId: string; text: string },
    authorize: () => void): Promise<Stored<RevisionRecord>> {
    const { runId, pageId, expectedHeadId, text } = input
    const check = (): string => {
      const authorizedBy = this.assertDirectoryRunOpen(runId)
      const set = this.getRunWorkSet(runId)
      this.assertWorkSetPage(set.id, pageId, 'write')
      authorize()
      this.assertPageAction(pageId, authorizedBy, 'write')
      this.assertNoOutsideReference(this.requireExecutionWorkSet(set.id), pageId, text)
      return authorizedBy
    }
    return this.exclusive('run-state', () => this.exclusive('tree', () => this.exclusive(`page:${pageId}`,
      () => this.commitRevision(pageId, expectedHeadId, { text }, { authorPrincipalId: check(), runCommit: { runId, check } }))))
  }

  private async commitRevision(pageId: string, expectedHeadId: string, body: { text?: string | null; digest?: string | null },
    options: RevisionOptions, parentWrites?: OperationWrites): Promise<Stored<RevisionRecord>> {
    const page = this.requirePage(pageId)
    const completed = parentWrites?.items ?? []
    const writtenRevisionIds = parentWrites?.revisionIds ?? []
    try {
      this.assertPageWrite(page, options.preconditions ?? {})
      if (page.lifecycle === 'purged') throw new SpaceStateError('page/not-found', 'a purged page cannot be edited or restored')
      if (page.headRevisionId !== expectedHeadId) {
        throw new SpaceRevisionConflictError(pageId, expectedHeadId, page.headRevisionId)
      }
      if (options.blocks !== undefined) this.assertBlockTargets(options.blocks, options.authorPrincipalId ?? 'owner')
      if (options.blobId != null
        && this.requireBlobs().get(options.blobId) === undefined) throw new SpaceStateError('page/not-found',
        'revision file bytes are unavailable')
      if (options.writeMountedFile !== undefined && page.bodyKind !== 'mount-file') {
        throw new SpaceStateError('page/forbidden', 'only a mounted page can write directory bytes')
      }
      const mounted = await options.writeMountedFile?.()
      if (mounted !== undefined) completed.push({ targetId: pageId, result: 'written', message: 'mounted file bytes written',
        status: 'succeeded', errorCode: null })
      const previous = this.requireRevision(expectedHeadId)
      const draft = this.draftRevision(pageId, expectedHeadId, previous.sequence, options.mediaType ?? page.mediaType,
        body.text ?? null, mounted?.digest ?? body.digest ?? null, { ...options,
          ...(mounted === undefined ? {} : { byteSize: mounted.byteSize }) })
      const revision = { id: draft.id, ...draft.record }
      const advance = (current: PageRecord): PageRecord => ({
        ...current,
        mediaType: options.mediaType ?? current.mediaType,
        headRevisionId: revision.id,
        updatedAt: revision.createdAt,
      })
      const runCommit = options.runCommit
      if (runCommit === undefined) {
        await this.requireRevisions().put(draft.id, draft.record)
        writtenRevisionIds.push(revision.id)
        await this.requirePages().update(pageId, advance)
      } else {
        await this.requireDomain().transaction((tx) => {
          runCommit.check()
          const current = this.requirePage(pageId)
          if (current.headRevisionId !== expectedHeadId) {
            throw new SpaceRevisionConflictError(pageId, expectedHeadId, current.headRevisionId)
          }
          const { id, ...run } = this.requireRun(runCommit.runId)
          tx.table('revisions').put(draft.id, draft.record)
          tx.table('pages').put(pageId, advance(current))
          tx.table('runs').put(id, { ...run, revision: run.revision + 1,
            outputRevisionIds: [...run.outputRevisionIds, draft.id] })
        })
        writtenRevisionIds.push(revision.id)
      }
      completed.push({ targetId: pageId, result: 'written', message: 'page head advanced', status: 'succeeded', errorCode: null })
      if (page.kind === 'agent') {
        const instructions = revision.text ?? ''
        for (const [agentId, agent] of this.requireAgents().entries()) {
          if (agent.pageId !== pageId || agent.instructions === instructions) continue
          await this.requireAgents().put(agentId, { ...agent, instructions,
            instructionsRevision: agent.instructionsRevision + 1, updatedAt: revision.createdAt })
        }
      }
      if (options.blobId !== undefined && options.blobId !== null) await this.retainBlob(options.blobId)
      await this.replaceReferences(pageId, page.spaceId, revision.text, revision.id)
      if (parentWrites === undefined) {
        await this.note(page.spaceId, 'append-revision', options.authorPrincipalId ?? 'owner', 'succeeded', [{ targetId: pageId,
          result: 'written', message: 'revision appended' }], [revision.id])
      }
      this.changed(page.spaceId, 'revision-appended')
      return revision
    } catch (error) {
      if (parentWrites === undefined) {
        await this.recordOperationFailure(page.spaceId, 'append-revision', options.authorPrincipalId ?? 'owner', pageId,
          error, completed, writtenRevisionIds, null)
      }
      throw error
    }
  }

  /**
   * Copy an older revision forward as a new head.
   * The caller may supply a mount writer, executed after checking the head under the page write queue.
   * @param pageId - page id.
   * @param revisionId - revision to copy.
   * @param options - optional mount writer and active mount id; omitted restores ledger content only.
   * @returns the new head.
   */
  async restoreRevision(pageId: string, revisionId: string,
    options: Pick<RevisionOptions, 'writeMountedFile' | 'mountId' | 'preconditions' | 'authorPrincipalId'> & { expectedHeadId?: string } = {}): Promise<Stored<RevisionRecord>> {
    const page = this.requirePage(pageId)
    const source = this.requireRevision(revisionId)
    if (source.pageId !== pageId) throw new Error(`revision '${revisionId}' is not on page '${pageId}'`)
    return this.appendRevision(pageId, options.expectedHeadId ?? page.headRevisionId, { text: source.text, digest: source.digest }, {
      origin: 'restore', restoredFromRevisionId: revisionId, blocks: source.blocks, authorPrincipalId: options.authorPrincipalId ?? 'owner',
      ...(options.preconditions === undefined ? {} : { preconditions: options.preconditions }),
      blobId: source.blobId, fileName: source.fileName, byteSize: source.byteSize, language: source.language,
      mountId: options.mountId ?? source.mountId, externalUri: source.externalUri, syncCursor: source.syncCursor,
      ...(options.writeMountedFile === undefined ? {} : { writeMountedFile: options.writeMountedFile }),
    })
  }

  /**
   * Keep the page and drop its body. A mount path is kept and the file is not deleted.
   * @param pageId - page id.
   * @param expectedHeadId - confirmed head; omitted permits purging the current head.
   * @returns the stored page.
   */
  async purgePage(pageId: string, expectedHeadId?: string): Promise<Stored<PageRecord>> {
    return this.purgePageRecord(pageId, expectedHeadId)
  }

  private async purgePageRecord(
    pageId: string, expectedHeadId?: string, parentWrites?: OperationWrites, trashOnly = false,
  ): Promise<Stored<PageRecord>> {
    return this.exclusive(`page:${pageId}`, async () => {
      const page = this.requirePage(pageId)
      if (trashOnly && page.lifecycle !== 'trashed') throw new SpaceStateError('page/revision-conflict', 'The page has left the trash.')
      const writes = parentWrites ?? { items: [], revisionIds: [] }
      try {
        if (expectedHeadId !== undefined && page.headRevisionId !== expectedHeadId) throw new SpaceRevisionConflictError(pageId,
          expectedHeadId, page.headRevisionId)
        if (page.lifecycle === 'purged') return { id: pageId, ...page }
        const revision = await this.commitRevision(pageId, page.headRevisionId, { text: null, digest: null }, { origin: 'purge' }, writes)
        for (const source of this.listRevisions(pageId)) {
          const pendingBlobId = source.blobId ?? [...this.requireBlobs().entries()]
            .find(([, blob]) => blob.pendingReleaseRevisionIds.includes(source.id))?.[0]
          if (source.blobId !== null) await this.markBlobRelease(source.blobId, source.id)
          await this.requireRevisions().put(source.id, {
            ...source, text: null, blocks: [], digest: null, blobId: null, fileName: null, byteSize: null,
          })
          if (pendingBlobId !== undefined) await this.releaseBlob(pendingBlobId, source.id)
        }
        const next: PageRecord = { ...this.requirePage(pageId), bodyKind: 'purged', lifecycle: 'purged',
          purgedAt: revision.createdAt, headRevisionId: revision.id }
        await this.requireDomain().transaction((tx) => {
          revokeDocumentLinks(tx, pageId, true)
          deletePublicComments(tx, pageId)
          tx.table('pages').put(pageId, next)
        })
        if (parentWrites === undefined) {
          await this.note(page.spaceId, 'purge', 'owner', 'succeeded', writes.items, writes.revisionIds)
        }
        this.changed(page.spaceId, 'page-purged')
        return { id: pageId, ...next }
      } catch (error) {
        if (parentWrites === undefined) {
          await this.recordOperationFailure(page.spaceId, 'purge', 'owner', pageId, error, writes.items, writes.revisionIds, null)
        }
        throw error
      }
    })
  }

  /**
   * Capture a complete snapshot of a page and its owned rows before `deletePage` so a later failure can restore it intact.
   * @param pageId - Page identifier.
   * @returns Snapshot of the page and owned rows, or `undefined` when the page does not exist.
   */
  snapshotDeletedPage(pageId: string): DeletedPageSnapshot | undefined {
    const page = this.requirePages().get(pageId)
    if (page === undefined) return undefined
    const domain = this.requireDomain()
    const agents: (readonly [string, AgentRecord])[] = []
    if (page.kind === 'agent') {
      for (const [agentId, agent] of domain.table('agents').entries()) {
        if (agent.pageId === pageId) agents.push([agentId, structuredClone(agent)])
      }
    }
    const revisions: (readonly [string, RevisionRecord])[] = []
    for (const [revId, revision] of domain.table('revisions').entries()) {
      if (revision.pageId === pageId) revisions.push([revId, structuredClone(revision)])
    }
    const comments: (readonly [string, CommentRecord])[] = []
    for (const [commentId, comment] of domain.table('comments').entries()) {
      if (comment.pageId === pageId) comments.push([commentId, structuredClone(comment)])
    }
    const grants: (readonly [string, GrantRecord])[] = []
    for (const [grantId, grant] of domain.table('grants').entries()) {
      if (grant.pageId === pageId) grants.push([grantId, structuredClone(grant)])
    }
    const publicLinks: (readonly [string, PublicDocumentLinkRecord])[] = []
    const publicLinkPointers: (readonly [string, string])[] = []
    const isDescendantOrSelf = (candidateId: string): boolean => {
      const seen = new Set<string>()
      let cursor: string | null = candidateId
      while (cursor !== null && !seen.has(cursor)) {
        if (cursor === pageId) return true
        seen.add(cursor)
        cursor = domain.table('pages').get(cursor)?.parentId ?? null
      }
      return false
    }
    for (const [docPageId, digest] of domain.table('public_document_links_by_page').entries()) {
      if (!isDescendantOrSelf(docPageId)) continue
      publicLinkPointers.push([docPageId, digest])
      const link = domain.table('public_document_links').get(digest)
      if (link !== undefined) publicLinks.push([digest, structuredClone(link)])
    }
    const publicComments = [...domain.table('public_comments').entries()].filter(([, row]) => row.pageId === pageId)
      .map(([id, row]) => [id, structuredClone(row)] as const)
    return { pageId, page: structuredClone(page), agents, revisions, comments, grants, publicLinks, publicLinkPointers, publicComments }
  }

  /**
   * Restore a page and all owned rows captured by {@link snapshotDeletedPage} in one transaction.
   * @param snapshot - Snapshot returned by {@link snapshotDeletedPage}.
   */
  async restoreDeletedPage(snapshot: DeletedPageSnapshot): Promise<void> {
    await this.requireDomain().transaction((tx) => {
      tx.table('pages').put(snapshot.pageId, structuredClone(snapshot.page))
      for (const [agentId, agent] of snapshot.agents) tx.table('agents').put(agentId, structuredClone(agent))
      for (const [revId, revision] of snapshot.revisions) tx.table('revisions').put(revId, structuredClone(revision))
      for (const [commentId, comment] of snapshot.comments) tx.table('comments').put(commentId, structuredClone(comment))
      for (const [grantId, grant] of snapshot.grants) tx.table('grants').put(grantId, structuredClone(grant))
      for (const [digest, link] of snapshot.publicLinks) tx.table('public_document_links').put(digest, structuredClone(link))
      for (const [docPageId, digest] of snapshot.publicLinkPointers) tx.table('public_document_links_by_page').put(docPageId, digest)
      for (const [commentId, comment] of snapshot.publicComments) tx.table('public_comments').put(commentId, structuredClone(comment))
    })
    this.changed(snapshot.page.spaceId, 'page-restored')
  }

  /**
   * Delete a page, its revisions, comments, and links in one transaction. Disk bytes are not deleted.
   * @param pageId - page id.
   * @returns whether a page was stored.
   */
  async deletePage(pageId: string): Promise<boolean> {
    const page = this.requirePages().get(pageId)
    if (page === undefined) return false
    await this.requireDomain().transaction((tx) => {
      if (page.kind === 'agent') {
        const agentIds: string[] = []
        for (const [agentId, agent] of tx.table('agents').entries()) {
          if (agent.pageId === pageId) agentIds.push(agentId)
        }
        for (const agentId of agentIds) tx.table('agents').delete(agentId)
      }
      const revIds: string[] = []
      for (const [revId, revision] of tx.table('revisions').entries()) {
        if (revision.pageId === pageId) revIds.push(revId)
      }
      for (const revId of revIds) tx.table('revisions').delete(revId)
      const commentIds: string[] = []
      for (const [commentId, comment] of tx.table('comments').entries()) {
        if (comment.pageId === pageId) commentIds.push(commentId)
      }
      for (const commentId of commentIds) tx.table('comments').delete(commentId)
      const grantIds: string[] = []
      for (const [grantId, grant] of tx.table('grants').entries()) {
        if (grant.pageId === pageId) grantIds.push(grantId)
      }
      for (const grantId of grantIds) tx.table('grants').delete(grantId)
      revokeDocumentLinks(tx, pageId, true)
      deletePublicComments(tx, pageId)
      tx.table('pages').delete(pageId)
    })
    this.changed(page.spaceId, 'page-deleted')
    return true
  }

  /**
   * Revisions of one page, oldest first.
   * @param pageId - page id.
   * @returns revisions.
   */
  listRevisions(pageId: string): Stored<RevisionRecord>[] {
    return this.rows(this.requireRevisions(), revision => revision.pageId === pageId)
      .sort((left, right) => left.sequence - right.sequence)
  }

  /**
   * Read historical revision metadata without copying document bodies into a workspace refresh.
   * @param pageId - page whose history is requested.
   * @param actorId - viewer whose current grants filter every historical revision.
   * @param limit - positive page size supplied by the owning controller configuration.
   * @param beforeSequence - exclusive sequence cursor; null begins with the latest revision.
   * @returns authorized metadata, newest first, and the next exclusive sequence cursor.
   */
  pageRevisions(pageId: string, actorId: string, limit: number, beforeSequence: number | null): PageRevisionsPage {
    if (beforeSequence !== null && (!Number.isInteger(beforeSequence) || beforeSequence <= 0)) {
      throw new SpaceStateError('page/forbidden', 'the revision cursor must be a positive integer')
    }
    this.assertPageAction(pageId, actorId, 'read', this.resolveReadableRevision(pageId, actorId)?.id)
    const rows = this.listRevisions(pageId).filter(revision => (beforeSequence === null || revision.sequence < beforeSequence)
      && this.resolveReadableRevision(pageId, actorId, revision.id) !== undefined).toSorted((a, b) => b.sequence - a.sequence)
    const selected = rows.slice(0, limit)
    const items = selected.map(({ text: _text, blocks: _blocks, ...summary }) => summary)
    return { items, nextBeforeSequence: selected.length < rows.length ? selected.at(-1)?.sequence ?? null : null }
  }

  /**
   * Move a task. Completing children does not complete the parent.
   * The assignee cannot move their own task from review to done.
   * @param pageId - task page.
   * @param status - next status.
   * @param actorId - who asked. Compared with the assignee for acceptance.
   * @param preconditions - optional current-state comparison and authority checked at the page commit point.
   * @returns the stored page.
   */
  async transitionTask(pageId: string, status: TaskStatus, actorId: string,
    preconditions: PageWritePreconditions = {}): Promise<Stored<PageRecord>> {
    let from: string | null = null
    const next = await this.requirePages().update(pageId, (page) => {
      this.assertPageWrite(page, preconditions)
      if (page.kind !== 'task' || page.status === null) throw new SpaceStateError('not-a-task', `page '${pageId}' is not a task`)
      from = page.status
      const decision = transitionTask(page.status, status, page.assigneeAgentId === actorId)
      if (decision === 'self-accept') throw new SpaceStateError('self-accept', 'the assignee cannot accept their own task')
      if (decision === 'illegal') throw new SpaceStateError('illegal-transition', `cannot move '${page.status}' to '${status}'`)
      return { ...page, status, updatedAt: new Date().toISOString() }
    })
    this.changed(next.spaceId, 'task-transition')
    this.ctx.emit('space/record-event', { spaceId: next.spaceId, pageId, kind: 'status-changed', actorId, from, to: status })
    return { id: pageId, ...next }
  }

  /**
   * List manual actions for a human assignment under current membership and page access.
   * Assignment delegates status updates only; explicit restrictions and revoked membership still apply.
   * @param pageId - visible human-owned task without a native execution history.
   * @param requested - assigned person or independent reviewer.
   * @returns actions permitted by the current task stage and permissions.
   */
  humanTaskActions(pageId: string, requested: string): readonly ('start' | 'submit' | 'accept')[] {
    const page = this.requirePage(pageId)
    const actorId = this.localPrincipal(requested, page.spaceId)
    const meta = this.requireTaskMeta().get(pageId)
    const ownerId = meta?.ownerPrincipalId
    const owner = ownerId == null ? undefined : this.getPrincipal(ownerId)
    const member = this.requireMembers().get(`${page.spaceId}\0${actorId}`)
    const actor = this.getPrincipal(actorId)
    if (page.kind !== 'task' || page.lifecycle !== 'active' || (page.status !== 'queued' && page.status !== 'running' && page.status !== 'review')
      || page.assigneeAgentId !== null || owner === undefined
      || owner.kind === 'agent' || owner.kind === 'automation' || actor?.kind === 'agent' || actor?.kind === 'automation'
      || (actorId !== 'owner' && member?.status !== 'active') || !this.principalCan(pageId, actorId, 'read')
      || this.rows(this.requireRuns(), run => run.taskPageId === pageId).length !== 0) return []
    if (page.status === 'review' && meta?.humanTask?.submission != null && actorId !== ownerId
      && this.principalCan(pageId, actorId, 'write')) return ['accept']
    if (actorId !== ownerId || member?.role === 'guest') return []
    let inherited = true
    let cursor: string | null = pageId
    const seen = new Set<string>()
    while (cursor !== null && !seen.has(cursor)) {
      seen.add(cursor)
      const ancestor = this.requirePage(cursor)
      if (ancestor.aclMode === 'restrict' || (this.requirePageMeta().get(cursor)?.audience === 'private'
        && ancestor.createdBy !== actorId)) inherited = false
      cursor = ancestor.parentId
    }
    const allowed = this.principalCan(pageId, actorId, 'write') || inherited && cursor === null
      && this.requireSpace(page.spaceId).settings.memberCanWriteOwn
    if (!allowed) return []
    return page.status === 'queued' ? ['start'] : page.status === 'running' ? ['submit'] : []
  }

  /**
   * Advance a human assignment without creating a model Session or native run.
   * Submission and independent acceptance retain their exact notes and actors in task metadata.
   * @param input - task, current actor, requested action, and required submission or acceptance note.
   * @param authorize - optional current tool permission checked after serialization.
   * @returns the durably updated task page.
   */
  async advanceHumanTask(input: { pageId: string; actorId: string; action: 'start' | 'submit' | 'accept'; note?: string },
    authorize?: () => void): Promise<Stored<PageRecord>> {
    return this.exclusive('run-state', () => this.exclusive(`page:${input.pageId}`, async () => {
      authorize?.()
      const actions = this.humanTaskActions(input.pageId, input.actorId)
      if (!actions.includes(input.action)) throw new SpaceStateError('page/forbidden', 'this manual task action is unavailable to this person')
      const note = input.note ?? ''
      if (input.action !== 'start' && note.trim() === '') throw new SpaceStateError('forbidden', 'submission and acceptance need a note')
      const meta = this.requireTaskMeta().get(input.pageId) ?? this.emptyTask()
      const now = new Date().toISOString()
      const humanTask = meta.humanTask ?? { startedAt: null, submission: null, acceptance: null }
      let next: NonNullable<TaskMetaRecord['humanTask']>
      let status: 'running' | 'review' | 'done'
      switch (input.action) {
        case 'start': next = { ...humanTask, startedAt: now }; status = 'running'; break
        case 'submit': next = { ...humanTask, submission: { submittedBy: input.actorId, submittedAt: now, note } }; status = 'review'; break
        case 'accept': next = { ...humanTask, acceptance: { acceptedBy: input.actorId, acceptedAt: now, note } }; status = 'done'; break
        /* v8 ignore next -- closed-union exhaustiveness guard */
        default: return assertNever(input.action)
      }
      await this.putTaskMeta(input.pageId, { humanTask: next, revision: meta.revision + 1,
        ...(input.action === 'accept' ? { acceptedAt: now, acceptedBy: input.actorId, acceptedRunId: null } : {}) })
      const page = await this.transitionTask(input.pageId, status, input.actorId, { expectedStateRevision:
        pageMutationRevision(this.requirePage(input.pageId)), ...(authorize === undefined ? {} : { authorize }) })
      await this.recordTeamActivity(page.spaceId, input.actorId, `human-task-${input.action}`, page.id, input.note ?? page.title)
      return page
    }))
  }

  /**
   * Classify project paths against adopted pages.
   * @param spaceId - space whose mount-file pages form the intersection.
   * @param relativePaths - paths the filesystem owner listed.
   * @returns each path with its page id when adopted.
   */
  classifyProjectPaths(spaceId: string, relativePaths: readonly string[]): PathMembership[] {
    const adopted = new Map<string, string>()
    for (const [id, page] of this.requirePages().entries()) {
      if (page.spaceId === spaceId && page.mountRelativePath !== null) adopted.set(page.mountRelativePath, id)
    }
    return relativePaths.map(relativePath => ({ relativePath, pageId: adopted.get(relativePath) ?? null }))
  }

  /**
   * Store text or attachments on an authorized page revision, optionally within a discussion.
   * Explicit directory mentions take precedence over legacy `@name` matching.
   * A removed AI member cannot be selected or trigger a reply through text matching.
   * @param input - comment, fixed attachment revisions, and optional parent/selection.
   * @param accessId - principal whose page access is checked, for a trusted Host caller whose author has no page
   * access of its own; `input.authorId` stays the stored author.
   * @returns the stored comment and whether an AI reply was requested.
   */
  async addComment(
    input: AddCommentInput, accessId: string = input.authorId,
  ): Promise<{ comment: Stored<CommentRecord>; mentioned: boolean }> {
    return this.exclusive(`comments:${input.pageId}`, async () => {
      const { page, agents, mentionedPrincipalIds, agent, stored } = await this.ready(this.domain).transaction((tx) => {
        const page = this.requirePage(input.pageId)
        if (page.lifecycle !== 'active') throw new SpaceStateError('page/forbidden', 'the discussion page is not active')
        this.requireRevisionOnPage(input.revisionId, input.pageId)
        this.assertPageAction(input.pageId, accessId, 'comment')
        this.assertPageAction(input.pageId, accessId, 'read', input.revisionId)
        const parent = input.parentId == null ? null : this.requireComment(input.parentId)
        if (parent !== null && (parent.pageId !== input.pageId || parent.revisionId !== input.revisionId)) {
          throw new SpaceStateError('page/forbidden', 'a reply must retain its parent page and revision')
        }
        if (parent !== null && (!this.commentDiscussionOpen(parent))) {
          throw new SpaceStateError('page/forbidden', 'reopen the discussion before replying')
        }
        const attachments = (input.attachments ?? []).map(({ pageId, revisionId }) => ({ pageId, revisionId }))
        this.assertCommentText(input.body, attachments.length)
        for (const attachment of attachments) {
          const attached = this.requirePage(attachment.pageId)
          if (attached.spaceId !== page.spaceId || attached.lifecycle !== 'active') {
            throw new SpaceStateError('page/forbidden', 'a comment attachment must be available in this space')
          }
          this.requireRevisionOnPage(attachment.revisionId, attachment.pageId)
          this.assertPageAction(attachment.pageId, accessId, 'read', attachment.revisionId)
        }
        const sourceSelection = parent?.selection ?? input.selection ?? null
        const selection = sourceSelection === null ? null : { quote: sourceSelection.quote,
          ranges: sourceSelection.ranges.map(({ blockId, start, end }) => ({ blockId, start, end })) }
        if (selection !== null) {
          const revision = this.requireRevision(input.revisionId)
          if (selection.ranges.length === 0 || selection.ranges.some(range => !Number.isInteger(range.start)
            || !Number.isInteger(range.end) || range.start < 0 || range.end <= range.start
            || !this.hasTextBlock(revision.blocks, range.blockId))) {
            throw new SpaceStateError('page/forbidden', 'a comment selection must refer to text in its fixed revision')
          }
        }
        const agents = this.listAgents(page.spaceId)
        const mentionedPrincipalIds = [...new Set(input.mentionedPrincipalIds ?? [])]
        for (const principalId of mentionedPrincipalIds) {
          const member = this.requireMembers().get(`${page.spaceId}\0${principalId}`)
          if (member?.status !== 'active' && !agents.some(agent => agent.id === principalId && this.isCommentReplyAgent(page.spaceId, agent))) {
            throw new SpaceStateError('page/forbidden', 'a mention must identify an active space member')
          }
        }
        const named = input.mentionedPrincipalIds === undefined ? mentionedAgent(input.body, agents) : null
        if (agents.filter(item => mentionedPrincipalIds.includes(item.id)).length > 1) {
          throw new SpaceStateError('page/forbidden', 'a comment may request one AI reply at a time')
        }
        const agent = agents.find(item => this.isCommentReplyAgent(page.spaceId, item)
          && (mentionedPrincipalIds.includes(item.id) || item.id === named?.id))
        if (agent !== undefined) this.assertPageAction(agent.pageId, accessId, 'comment')
        if (agent !== undefined && !mentionedPrincipalIds.includes(agent.id)) mentionedPrincipalIds.push(agent.id)
        const id = randomUUID()
        const comment: CommentRecord = {
          pageId: input.pageId, revisionId: input.revisionId,
          anchor: parent?.anchor ?? input.anchor,
          anchorUnit: parent?.anchorUnit ?? input.anchorUnit ?? (input.anchor === 'page' ? 'page' : 'char'),
          body: input.body, authorId: input.authorId, ...accessId === input.authorId ? {} : { accessPrincipalId: accessId },
          attachments, mentionedPrincipalIds, selection,
          mentionAgentId: agent?.id ?? null, parentId: input.parentId ?? null,
          sessionId: null, replyState: agent === undefined ? 'none' : 'pending', replyError: null,
          replyOwner: agent === undefined ? null : this.replyOwner,
          createdAt: new Date().toISOString(), editedAt: null, resolvedAt: null, resolvedBy: null, deletedAt: null,
        }
        tx.table('comments').put(id, comment)
        return { page, agents, mentionedPrincipalIds, agent, stored: { id, ...comment } }
      })
      await this.addNotice(page.spaceId, input.pageId, agent === undefined ? 'comment' : 'mention', input.body)
      for (const principalId of mentionedPrincipalIds) {
        if (!agents.some(item => item.id === principalId) && this.principalCan(input.pageId, principalId, 'read', input.revisionId)) {
          await this.addNotice(page.spaceId, input.pageId, 'mention', input.body, principalId)
        }
      }
      if (agent !== undefined) this.ctx.emit('space/comment-mentioned', { comment: stored, agent, page: { id: input.pageId, ...page } })
      this.changed(page.spaceId, 'comment-added')
      this.ctx.emit('space/record-event', {
        spaceId: page.spaceId, pageId: input.pageId, kind: 'comment-created', actorId: input.authorId, commentId: stored.id,
      })
      return { comment: stored, mentioned: agent !== undefined }
    })
  }

  private commentDiscussionOpen(comment: CommentRecord): boolean {
    let current = comment
    const seen = new Set<string>()
    while (true) {
      if (current.deletedAt !== null || current.resolvedAt !== null) return false
      if (current.parentId === null) return true
      if (seen.has(current.parentId)) throw new SpaceStateError('page/forbidden', 'the discussion contains a parent cycle')
      seen.add(current.parentId)
      current = this.requireComment(current.parentId)
    }
  }

  private isCommentReplyAgent(spaceId: string, agent: Stored<AgentRecord>): boolean {
    return agent.spaceId === spaceId && agent.status === 'active'
      && this.requireMembers().get(`${spaceId}\0${agent.id}`)?.status !== 'removed'
  }

  /**
   * Require an active, nonremoved AI member and the author's current right to address it.
   * Legacy Agent records without a membership row remain eligible.
   * @param spaceId - space containing the discussion.
   * @param agentId - selected reply author.
   * @param authorId - person who requested the reply.
   * @throws SpaceStateError when the member cannot reply or the author cannot address it.
   */
  assertCommentReplyAgent(spaceId: string, agentId: string, authorId: string): void {
    const agent = this.getAgent(agentId)
    if (agent === undefined || !this.isCommentReplyAgent(spaceId, agent)) {
      throw new SpaceStateError('page/forbidden', 'the mentioned AI member is no longer active in this space')
    }
    this.assertPageAction(agent.pageId, authorId, 'comment')
  }

  /**
   * Store a nonblank model reply and mark its parent answered in one transaction.
   * Recheck the discussion, the author, and the AI member while staging the write.
   * @param parentId - comment that was mentioned.
   * @param body - assistant text from the session.
   * @param sessionId - session that produced it.
   * @returns the reply comment.
   */
  async addReply(parentId: string, body: string, sessionId: string): Promise<Stored<CommentRecord>> {
    this.assertCommentText(body)
    const pageId = this.requireComment(parentId).pageId
    return this.exclusive(`comments:${pageId}`, async () => {
      const { reply, spaceId } = await this.ready(this.domain).transaction((tx) => {
        const parent = this.requireComment(parentId)
        const page = this.requirePage(parent.pageId)
        if (!this.commentDiscussionOpen(parent)) {
          throw new SpaceStateError('page/forbidden', 'the discussion no longer accepts a reply')
        }
        const accessId = parent.accessPrincipalId ?? parent.authorId
        this.assertPageAction(parent.pageId, accessId, 'comment')
        this.assertPageAction(parent.pageId, accessId, 'read', parent.revisionId)
        if (parent.mentionAgentId !== null) {
          this.assertCommentReplyAgent(page.spaceId, parent.mentionAgentId, accessId)
        }
        const id = randomUUID()
        const comment: CommentRecord = {
          pageId: parent.pageId, revisionId: parent.revisionId, anchor: parent.anchor, anchorUnit: parent.anchorUnit,
          body, authorId: parent.mentionAgentId ?? parent.authorId, mentionAgentId: null, parentId, sessionId,
          attachments: [], mentionedPrincipalIds: [], selection: parent.selection,
          replyState: 'none', replyError: null, replyOwner: null, createdAt: new Date().toISOString(), editedAt: null,
          resolvedAt: null, resolvedBy: null, deletedAt: null,
        }
        tx.table('comments').put(id, comment)
        tx.table('comments').put(parentId, { ...parent, replyState: 'answered', replyError: null, sessionId })
        return { reply: { id, ...comment }, spaceId: page.spaceId }
      })
      this.changed(spaceId, 'comment-answered')
      return reply
    })
  }

  /**
   * Record that a mention is waiting, answered, or failed.
   * @param commentId - mention comment.
   * @param replyState - next state.
   * @param replyError - failure text, or null.
   * @param sessionId - session bound to the attempt, when one exists.
   * @returns the stored comment.
   */
  async markReply(
    commentId: string,
    replyState: 'pending' | 'failed',
    replyError: string | null,
    sessionId: string | null = null,
  ): Promise<Stored<CommentRecord>> {
    const pageId = this.requireComment(commentId).pageId
    return this.exclusive(`comments:${pageId}`, async () => {
      const comment = this.requireComment(commentId)
      if (!this.commentDiscussionOpen(comment)) return { id: commentId, ...comment }
      const next = { ...comment, replyState, replyError, sessionId: sessionId ?? comment.sessionId }
      await this.requireComments().put(commentId, next)
      const page = this.requirePage(comment.pageId)
      if (replyState === 'failed') {
        await this.note(page.spaceId, 'agent-reply', comment.authorId, 'failed', [{
          targetId: comment.pageId, result: 'conflict', status: 'failed', message: replyError ?? 'agent reply failed', errorCode: 'automation/reply-failed',
        }])
      }
      this.changed(page.spaceId, 'comment-reply-state')
      return { id: commentId, ...next }
    })
  }

  /**
   * List comments on one page.
   * @param pageId - page id.
   * @returns comments in insertion order.
   */
  listComments(pageId: string): Stored<CommentRecord>[] {
    return this.rows(this.requireComments(), comment => comment.pageId === pageId)
  }

  /**
   * Create or update an agent and its page. Name and avatar changes do not rewrite past session turns.
   * @param input - agent settings.
   * @param authorize - optional current authority checked inside the settings queue and before publishing writes.
   * @returns the stored agent.
   */
  async upsertAgent(input: UpsertAgentInput, authorize?: () => void): Promise<Stored<AgentRecord>> {
    return this.exclusive('agent-settings', async () => {
      this.requireSpace(input.spaceId)
      const actorId = input.actorId ?? 'owner'
      const id = input.agentId ?? randomUUID()
      const known = this.requireAgents().get(id)
      const save = async (): Promise<Stored<AgentRecord>> => {
        authorize?.()
        this.requireEditor(input.spaceId, actorId)
        const previous = this.requireAgents().get(id)
        if (previous !== undefined && previous.spaceId !== input.spaceId) {
          throw new Error(`agent '${id}' belongs to another space`)
        }
        if (previous !== undefined) {
          this.assertPageAction(previous.pageId, actorId, 'write')
          const currentName = this.requirePage(previous.pageId).title
          if ((input.expectedName !== undefined && input.expectedName !== currentName)
            || (input.name !== currentName && input.expectedName === undefined)) {
            throw new SpaceStateError('page/revision-conflict', 'agent name changed; refresh before saving')
          }
        }
        if (this.listAgents(input.spaceId).some(agent => agent.name === input.name && agent.id !== id)) {
          throw new Error(`agent name '${input.name}' is already used`)
        }
        for (const collaboratorId of input.collaboratorIds ?? previous?.collaboratorIds ?? []) {
          if (collaboratorId === id || !this.listMembers(input.spaceId).some(member => member.principalId === collaboratorId)) {
            throw new SpaceStateError('page/forbidden', 'a collaborator must be another active member of this space')
          }
        }
        const instructionsChanged = previous === undefined || previous.instructions !== input.instructions
        let pageId = previous?.pageId
        if (pageId === undefined) {
          const created = await this.createPage({
            spaceId: input.spaceId,
            title: input.name,
            kind: 'organization',
            bodyKind: 'prose',
            mediaType: 'text/plain',
            text: input.instructions,
            actorId,
          })
          pageId = created.page.id
          authorize?.()
          const { id: createdId, ...stored } = created.page
          await this.requirePages().put(createdId, { ...stored, kind: 'agent' })
        } else {
          const page = this.requirePage(pageId)
          const updatedAgentPage = pageRecord.parse({
            ...page, title: normalizePageTitle(input.name), updatedAt: new Date().toISOString(),
          })
          await this.requirePages().put(pageId, updatedAgentPage)
          if (instructionsChanged) {
            await this.commitRevision(pageId, page.headRevisionId, { text: input.instructions }, { authorPrincipalId: actorId })
          }
        }
        const record: AgentRecord = {
          spaceId: input.spaceId,
          pageId,
          name: input.name,
          duty: input.duty,
          instructions: input.instructions,
          instructionsRevision: this.requireAgents().get(id)?.instructionsRevision ?? 1,
          modelId: input.modelId,
          toolPreset: input.toolPreset,
          mayOwnTasks: input.mayOwnTasks,
          readableScope: input.readableScope ?? previous?.readableScope ?? 'space',
          writableScope: input.writableScope ?? previous?.writableScope ?? 'space',
          collaboratorIds: [...new Set(input.collaboratorIds ?? previous?.collaboratorIds ?? [])],
          access: input.access ?? previous?.access ?? 'user',
          sessionId: previous?.sessionId ?? null,
          avatar: input.avatar,
          status: previous?.status ?? 'active',
          shareLevel: input.shareLevel ?? previous?.shareLevel ?? 'interact',
          createdBy: previous?.createdBy ?? actorId,
          updatedAt: new Date().toISOString(),
        }
        authorize?.()
        await this.requireAgents().put(id, record)
        await this.syncCollaborators(input.spaceId, id, previous?.collaboratorIds ?? [], record.collaboratorIds)
        await this.syncAgentPrincipalName(id, input.name)
        if (previous === undefined) await this.setMember(input.spaceId, id, 'member')
        await this.note(input.spaceId, 'agent-saved', actorId, 'succeeded', [{ targetId: pageId, result: 'written', message: input.name }])
        this.changed(input.spaceId, 'agent-saved')
        return { id, ...record }
      }
      return known === undefined ? save() : this.exclusive('tree', () => this.exclusive(`page:${known.pageId}`, save))
    })
  }

  /**
   * Save an existing human member's responsibility without creating another identity.
   * @param spaceId - space containing the member.
   * @param principalId - existing active human.
   * @param responsibility - short responsibility, or undefined to retain it.
   * @param actorId - member editing themselves, or a space administrator.
   * @param settings - optional description and other profile fields; a supplied baseline guards changes to the description.
   * @returns the saved membership.
   */
  async setMemberResponsibility(spaceId: string, principalId: string, responsibility: string | undefined, actorId: string,
    settings: {
      roleDescription?: string
      expectedRoleDescription?: string
      collaboratorIds?: readonly string[]
      displayName?: string
      avatar?: AgentRecord['avatar']
    } = {}): Promise<MemberRecord> {
    return this.exclusive('agent-settings', () => this.exclusive(`membership:${spaceId}`, async () => {
      this.requireEditor(spaceId, actorId)
      if (actorId !== principalId) this.assertRole(spaceId, actorId, 'admin')
      const key = `${spaceId}\0${principalId}`
      const member = this.requireMembers().get(key)
      const principal = this.getPrincipal(principalId)
      if (member?.status !== 'active' || principal === undefined || principal.kind === 'agent' || principal.kind === 'automation') {
        throw new SpaceStateError('page/forbidden', 'select an existing human member in this space')
      }
      const nextResponsibility = responsibility ?? member.responsibility
      if (nextResponsibility.length > 80 || (settings.roleDescription?.length ?? 0) > 4000) {
        throw new SpaceStateError('page/forbidden', 'member responsibility or description is too long')
      }
      const roleOnly = responsibility === undefined && settings.displayName === undefined && settings.avatar === undefined
        && settings.collaboratorIds === undefined
      const description = settings.roleDescription ?? member.roleDescription
      if (roleOnly && description === member.roleDescription) return member
      if (settings.roleDescription !== undefined && settings.expectedRoleDescription !== undefined
        && settings.expectedRoleDescription !== member.roleDescription) {
        throw new SpaceStateError('page/revision-conflict', 'member role description changed; refresh before saving')
      }
      const collaboratorIds = roleOnly ? member.collaboratorIds : [...new Set(settings.collaboratorIds ?? member.collaboratorIds)]
      for (const id of roleOnly ? [] : collaboratorIds) {
        if (id === principalId || !this.listMembers(spaceId).some(peer => peer.principalId === id)) throw new SpaceStateError('page/forbidden', 'select another active space collaborator')
      }
      if (settings.displayName !== undefined) await this.setDisplayName(spaceId, principalId, settings.displayName)
      if (settings.avatar !== undefined) {
        const updatedPrincipal = this.getPrincipal(principalId)
        if (updatedPrincipal === undefined) throw new SpaceStateError('page/forbidden', 'select an existing human member in this space')
        const { id: _, ...identity } = updatedPrincipal
        await this.requirePrincipals().put(principalId, { ...identity, avatar: settings.avatar })
      }
      const next = { ...member, responsibility: nextResponsibility, roleDescription: description, collaboratorIds }
      await this.requireMembers().put(key, next)
      if (!roleOnly) await this.syncCollaborators(spaceId, principalId, member.collaboratorIds, collaboratorIds)
      await this.recordTeamActivity(spaceId, actorId, 'member-responsibility', null, nextResponsibility)
      this.changed(spaceId, 'member-responsibility')
      return next
    }))
  }

  /**
   * Read durable operations with current page permissions applied before pagination.
   * @param request - viewer, optional member filter, page size, and last returned activity id.
   * @returns newest activity with readable page and project-file targets.
   */
  teamActivity(request: {
    spaceId: string
    actorId: string
    memberId?: string
    limit: number
    cursor: string | null
    /** Person or agent whose read access decides what rows may quote; defaults to `actorId`. */
    readerId?: string
  }): TeamActivityPage {
    const actorId = this.localPrincipal(request.actorId, request.spaceId)
    const visible = this.snapshot(request.spaceId, actorId)
    const allowed = new Map(visible.pages.map(page => [page.id, page]))
    const principals = new Map(visible.principals.map(principal => [principal.id, principal.displayName]))
    const isMember = actorId === 'owner' || visible.members.some(member => member.principalId === actorId && member.status === 'active')
    if (!isMember) throw new SpaceStateError('page/forbidden', 'activity requires current space membership')
    const rows = this.rows(this.requireAudits(), row => row.spaceId === request.spaceId
      && (request.memberId === undefined || row.actorId === request.memberId)
      && (row.pageId === null || allowed.has(row.pageId)))
      .toSorted((a, b) => b.at.localeCompare(a.at) || b.id.localeCompare(a.id))
    const start = request.cursor === null ? 0 : Math.max(0, rows.findIndex(row => row.id === request.cursor) + 1)
    const page = rows.slice(start, start + request.limit)
    const viewer = { spaceId: request.spaceId, actorId }
    const readerFailure = { logged: false }
    const administrator = actorId === 'owner' || visible.members.some(member => member.principalId === actorId
      && member.status === 'active' && (member.role === 'owner' || member.role === 'admin'))
    const items = page.map((row) => {
      const target = row.pageId === null ? undefined : allowed.get(row.pageId)
      const readable = row.origin?.kind !== 'resident-ledger' ? undefined : this.readableActivityOrigin(row.origin, viewer, readerFailure)
      const origin = readable === undefined ? {} : { origin: readable }
      const quoted = this.quotedFields(row, { spaceId: request.spaceId, actorId: request.readerId ?? request.actorId })
      const toolCall = row.origin?.kind === 'session-tool-call' && (administrator || row.actorId === request.actorId)
        ? { toolCall: { sessionId: row.origin.sessionId, toolCallId: row.origin.toolCallId } } : {}
      return { ...origin, ...toolCall, id: row.id, actorId: row.actorId, actorName: principals.get(row.actorId) ?? row.actorId,
        action: row.action, at: row.at, detail: row.detail, result: row.result ?? 'applied',
        undoable: row.inverse !== undefined && row.result !== 'undone',
        ...row.kind === undefined ? {} : { kind: row.kind },
        ...row.allowedBy === undefined ? {} : { allowedBy: row.allowedBy },
        ...row.forMember === undefined ? {} : { forMember: row.forMember },
        ...row.source === undefined ? {} : { source: row.source },
        ...quoted,
        ...row.itemId === undefined ? {} : { itemId: row.itemId },
        target: target === undefined ? null : { pageId: target.id, title: target.title,
          kind: target.bodyKind === 'mount-file' ? 'project-file' as const : 'page' as const, relativePath: target.mountRelativePath } }
    })
    return { items, nextCursor: start + page.length < rows.length ? page.at(-1)?.id ?? null : null }
  }

  /**
   * Register a rule that withholds what activity rows quote from an entity. Every `teamActivity` read applies all
   * registered rules; one true answer, or a rule that throws, withholds the label and the excerpt. A producer
   * registers inside `ctx.effect()` so the disposer runs with its plugin.
   * @param rule - owned by the package that owns the quoted entity kind; runs synchronously for every row.
   * @returns disposer that removes the rule.
   */
  registerActivityQuoteRule(rule: ActivityQuoteRule): () => void {
    this.activityQuoteRules.add(rule)
    return () => { this.activityQuoteRules.delete(rule) }
  }

  private quotedFields(
    row: Pick<TeamActivity, 'entity' | 'text'>, viewer: { readonly spaceId: string; readonly actorId: string },
  ): Pick<TeamActivity, 'entity' | 'text'> {
    const { entity, text } = row
    const withheld = entity !== undefined && [...this.activityQuoteRules].some((rule) => {
      try {
        return rule(entity, viewer)
      } catch (error) {
        this.ctx.logger.error('An activity quote rule failed; the quote is withheld.', error)
        return true
      }
    })
    if (!withheld) return { ...entity === undefined ? {} : { entity }, ...text === undefined ? {} : { text } }
    return {
      entity: { kind: entity.kind, id: entity.id },
      ...text === undefined ? {} : {
        text: text.params?.['excerpt'] === undefined ? text : { ...text, params: { ...text.params, excerpt: '' } },
      },
    }
  }

  /**
   * Add the handler of an inverse operation that an activity row can store.
   * @param operation - stable inverse operation name.
   * @param handler - runs the inverse under the undoing member's permissions.
   * @returns a disposer that removes the handler. A producer registers inside `ctx.effect()`.
   */
  registerUndoOperation(operation: string, handler: UndoHandler): () => void {
    return this.undoOperations.register(operation, handler)
  }

  /**
   * Reverse one recorded operation by running its stored inverse as an ordinary operation. A target that changed
   * after the operation refuses with `activity/changed-since`; nothing is written then. The row is marked `undone`
   * and one new row records the undo, so the activity log keeps both. Repeating a request id returns the first result.
   * @param input - Space, undoing member, activity row, request identity, issuing surface, and producing origin.
   * @returns the reversed row, the row that records the undo, and the inverse operation that ran.
   * @throws SpaceStateError `activity/not-undoable` for a row without an inverse or already undone, and
   *   `activity/changed-since` when the target changed.
   */
  undoActivity(input: {
    readonly spaceId: string
    readonly actorId: string
    readonly activityId: string
    readonly requestId: string
    readonly source: 'ui' | 'agent'
    readonly origin?: AuditRecord['origin']
  }): Promise<{ readonly activityId: string; readonly undoActivityId: string; readonly operation: string }> {
    const { spaceId, actorId, activityId } = input
    const stored = () => {
      const row = this.requireAudits().get(activityId)
      if (row === undefined || row.spaceId !== spaceId) throw new SpaceStateError('page/not-found', 'the activity is unavailable')
      const inverse = row.inverse
      const handler = inverse === undefined || row.result === 'undone' ? undefined : this.undoOperations.get(inverse.operation)
      if (inverse === undefined || handler === undefined) {
        throw new SpaceStateError('activity/not-undoable', 'this activity has no undo, or it was already undone')
      }
      const command: UndoCommand = { spaceId, actorId, requestId: input.requestId, input: inverse.input,
        expectedRevision: inverse.expectedRevision }
      return { row, inverse, handler, command }
    }
    return this.runNativeCommand({ spaceId, actorId, operation: 'activity.undo', requestId: input.requestId, input: { activityId } },
      () => { this.requireEditor(spaceId, actorId) }, async () => {
        const { row, inverse, handler, command } = stored()
        await handler.run(command, async (restated) => {
          await this.requireAudits().put(activityId, { ...row, inverse: { ...inverse, input: restated } })
        })
        await this.requireAudits().put(activityId, { ...row, result: 'undone' })
        const undoActivityId = await this.recordActivity({ spaceId, actorId, action: `undo:${row.action}`, pageId: row.pageId,
          detail: `Undid ${row.action}`, kind: row.kind ?? 'routine', source: input.source, result: 'applied',
          ...row.entity === undefined ? {} : { entity: row.entity, text: { key: 'activity.undone', params: { action: row.action } } },
          ...input.origin === undefined ? {} : { origin: input.origin } })
        return { activityId, undoActivityId, operation: inverse.operation }
      }, () => {
        const { handler, command } = stored()
        try {
          handler.check(command)
        } catch (error) {
          if (error instanceof SpaceStateError && error.code === 'page/revision-conflict') {
            throw new SpaceStateError('activity/changed-since', 'the target changed since this operation; undo it by hand', { cause: error })
          }
          throw error
        }
      }) as Promise<{ activityId: string; undoActivityId: string; operation: string }>
  }

  /**
   * Resolve the origin a viewer may see on one activity row.
   * A reader that throws counts as a rejection for this row only; the first such failure of a read is logged.
   * @param stored - origin stored on the audit row.
   * @param viewer - Space and active member reading the activity.
   * @param failure - per-read marker that limits reader-failure logging to one entry.
   * @returns a frozen copy of the origin when a reader accepts the viewer, otherwise undefined.
   */
  private readableActivityOrigin(
    stored: ActivityOrigin, viewer: { readonly spaceId: string; readonly actorId: string }, failure: { logged: boolean },
  ): ActivityOrigin | undefined {
    const copy = Object.freeze({ ...stored })
    for (const read of this.activityOriginReaders) {
      try {
        if (read(copy, viewer)) return copy
      } catch (error) {
        if (!failure.logged) this.ctx.logger.error('An activity origin reader failed; its origins are omitted for this read.', error)
        failure.logged = true
      }
    }
    return undefined
  }

  /**
   * Deliver an in-product message to a human who can read its linked page.
   * @param spaceId - shared space.
   * @param senderId - AI collaborator.
   * @param recipientId - existing active human member.
   * @param pageId - task or member page providing the discussion location.
   * @param text - model-authored message text.
   */
  async notifyTeamMember(spaceId: string, senderId: string, recipientId: string, pageId: string, text: string): Promise<void> {
    if (!this.principalCan(pageId, recipientId, 'read')) throw new SpaceStateError('page/forbidden', 'the recipient cannot read this discussion page')
    await this.addNotice(spaceId, pageId, 'mention', text, recipientId)
    await this.recordTeamActivity(spaceId, senderId, 'collaborator-message', pageId, text)
  }

  /**
   * Record an operation after its owning implementation establishes the resulting state.
   * @param spaceId - current space.
   * @param actorId - principal performing the operation.
   * @param action - stable operation name.
   * @param pageId - affected page, or null for member configuration.
   * @param detail - concrete operation details.
   * @param origin - resident ledger entry and Session event that caused an Agent action;
   *   readers see it only through a registered {@link ActivityOriginAccess}.
   */
  async recordTeamActivity(
    spaceId: string, actorId: string, action: string, pageId: string | null, detail: string, origin?: ActivityOrigin,
  ): Promise<void> {
    await this.recordActivity({ spaceId, actorId, action, pageId, detail, ...origin === undefined ? {} : { origin } })
  }

  /**
   * Record one operation with its outcome, authority, source, producing origin, and undo command.
   * Callers write exactly one row per operation, after the owning implementation established the resulting state.
   * @param entry - the operation. `origin` is a resident ledger entry, or the Session tool call that made an Agent change.
   * @returns the id of the stored row.
   */
  async recordActivity(entry: ActivityEntry): Promise<string> {
    this.requireSpace(entry.spaceId)
    if (entry.pageId !== null && this.requirePage(entry.pageId).spaceId !== entry.spaceId) {
      throw new SpaceStateError('page/forbidden', 'activity target belongs to another space')
    }
    const rowId = randomUUID()
    await this.requireAudits().put(rowId, {
      spaceId: entry.spaceId, actorId: entry.actorId, action: entry.action, pageId: entry.pageId, detail: entry.detail,
      at: new Date().toISOString(),
      ...entry.origin === undefined ? {} : { origin: entry.origin },
      ...entry.result === undefined ? {} : { result: entry.result },
      ...entry.kind === undefined ? {} : { kind: entry.kind },
      ...entry.allowedBy === undefined ? {} : { allowedBy: entry.allowedBy },
      ...entry.forMember === undefined ? {} : { forMember: entry.forMember },
      ...entry.source === undefined ? {} : { source: entry.source },
      ...entry.inverse === undefined ? {} : { inverse: entry.inverse },
      ...entry.entity === undefined ? {} : { entity: entry.entity },
      ...entry.text === undefined ? {} : { text: entry.text },
      ...entry.itemId === undefined ? {} : { itemId: entry.itemId },
    })
    this.changed(entry.spaceId, 'team-activity')
    return rowId
  }

  /**
   * Reserve one committed Send and reject reuse of its id with different message contents.
   * @param input - explicit member mention and unmodified user message.
   * @returns the durable existing or newly reserved send receipt.
   */
  async reserveTeamDispatch(input: TeamMessageRequest): Promise<TeamDispatchRecord & { id: string }> {
    const id = createHash('sha256').update(JSON.stringify([input.spaceId, input.actorId, input.requestId])).digest('hex')
    return this.exclusive(`team-dispatch:${id}`, async () => {
      this.requireEditor(input.spaceId, input.actorId)
      const member = this.listMembers(input.spaceId).find(member => member.principalId === input.targetPrincipalId)
      if (member === undefined) throw new SpaceStateError('page/forbidden', 'the mentioned member is unavailable in this space')
      const agent = this.getAgent(input.targetPrincipalId)
      if (agent !== undefined) {
        this.assertPageAction(agent.pageId, input.actorId, 'comment')
        if (agent.status !== 'active' || !agent.mayOwnTasks) throw new SpaceStateError('page/forbidden', 'the mentioned AI member cannot receive tasks')
      }
      if (input.requestId.trim() === '' || input.text.trim() === '') throw new SpaceStateError('page/forbidden', 'a Send requires a request id and message text')
      const contextPageIds = [...new Set(input.contextPageIds ?? [])]
      for (const pageId of contextPageIds) {
        if (this.requirePage(pageId).spaceId !== input.spaceId) throw new SpaceStateError('page/forbidden', 'message context belongs to another space')
        this.assertPageAction(pageId, input.actorId, 'read')
      }
      if (input.sourceSessionId != null && input.actorId !== 'owner' && !this.sessionBindings(input.actorId).some(binding => binding.spaceId === input.spaceId
        && binding.sessionId === input.sourceSessionId)) throw new SpaceStateError('page/forbidden', 'the source conversation is unavailable to this person')
      const existing = this.ready(this.teamDispatches).get(id)
      const payload = { spaceId: input.spaceId, requestId: input.requestId, actorId: input.actorId,
        targetPrincipalId: input.targetPrincipalId, text: input.text, sourceSessionId: input.sourceSessionId ?? null,
        contextPageIds, attachments: [...input.attachments ?? []] }
      if (existing !== undefined) {
        const same = Object.entries(payload).every(([key, value]) => isDeepStrictEqual(existing[key as keyof typeof payload], value))
        if (!same) throw new SpaceStateError('page/revision-conflict', 'this Send request id already identifies a different message')
        return { id, ...existing }
      }
      const now = new Date().toISOString()
      const record: TeamDispatchRecord = { ...payload, attachmentPageIds: [], taskPageId: null, runId: null, state: 'pending', error: null,
        createdAt: now, updatedAt: now }
      await this.ready(this.teamDispatches).put(id, record)
      this.changed(input.spaceId, 'team-dispatch')
      return { id, ...record }
    })
  }

  /**
   * Publish the idempotent task page for a previously committed Send.
   * @param dispatchId - reserved send receipt.
   * @returns task page identity, also persisted on the receipt.
   */
  async prepareTeamTask(dispatchId: string): Promise<string> {
    return this.exclusive(`team-task:${dispatchId}`, async () => {
      const dispatch = this.getTeamDispatch(dispatchId)
      if (dispatch.taskPageId !== null) return dispatch.taskPageId
      const ai = this.getAgent(dispatch.targetPrincipalId)
      const title = normalizePageTitle(dispatch.text.trim().split('\n', 1).join('').slice(0, 200))
      const requestId = `team-message:${dispatchId}`
      const created = await this.createPage({ requestId, spaceId: dispatch.spaceId, title, kind: 'task',
        status: ai === undefined ? 'queued' : 'draft', bodyKind: 'prose', mediaType: 'text/markdown',
        text: dispatch.text, actorId: dispatch.actorId, assigneeAgentId: ai?.id ?? null,
        ...(ai === undefined ? {} : { taskAgreement: { requestId, objective: dispatch.text, acceptanceCriteria: '' } }) })
      const meta = this.requireTaskMeta().get(created.page.id) ?? this.emptyTask()
      // The dispatch's notice carries the sent text and also reaches an AI target.
      await this.writeTaskAgreement(created.page.id, meta.revision, {
        objective: dispatch.text, ownerPrincipalId: dispatch.targetPrincipalId,
      }, undefined, { actorId: dispatch.actorId, summary: dispatch.text, includeAgents: true })
      if (created.page.status === 'draft') await this.transitionTask(created.page.id, 'queued', dispatch.actorId)
      await this.updateTeamDispatch(dispatchId, { taskPageId: created.page.id })
      await this.recordTeamActivity(dispatch.spaceId, dispatch.actorId, 'team-task-created', created.page.id, dispatch.text)
      if (ai === undefined) this.assertPageAction(created.page.id, dispatch.targetPrincipalId, 'read')
      return created.page.id
    })
  }

  /**
   * Read the sender's dispatch status and currently readable tasks in one Space.
   * @param spaceId - Space containing the messages.
   * @param actorId - authenticated sender.
   * @returns operation and execution identities, ordered by the latest receipt update.
   */
  listTeamDispatches(spaceId: string, actorId: string): Array<Pick<TeamDispatchRecord,
    'requestId' | 'targetPrincipalId' | 'taskPageId' | 'runId' | 'state' | 'updatedAt'> & { id: string }> {
    this.requireSpace(spaceId)
    this.roleOf(spaceId, actorId)
    const receipts = []
    for (const [id, row] of this.ready(this.teamDispatches).entries()) {
      if (row.spaceId !== spaceId || row.actorId !== actorId) continue
      if (row.taskPageId !== null && (this.getPage(row.taskPageId)?.lifecycle !== 'active'
        || !this.principalCan(row.taskPageId, actorId, 'read'))) continue
      const { requestId, targetPrincipalId, taskPageId, runId, state, updatedAt } = row
      receipts.push({ id, requestId, targetPrincipalId, taskPageId, runId, state, updatedAt })
    }
    return receipts.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id))
  }

  /**
   * Read one durable Send receipt; callers must separately check its author and page access.
   * @param id - receipt identity.
   * @returns stored Send receipt.
   */
  getTeamDispatch(id: string): TeamDispatchRecord & { id: string } {
    const record = this.ready(this.teamDispatches).get(id)
    if (record === undefined) throw new SpaceStateError('page/not-found', 'the Send receipt is unavailable')
    return { id, ...record }
  }

  /**
   * Record a dispatch stage before or after native execution; a reserved run is never replayed.
   * @param id - send receipt identity.
   * @param patch - committed task/run identities and admission outcome.
   * @returns updated receipt.
   */
  async updateTeamDispatch(id: string, patch: Partial<Pick<TeamDispatchRecord, 'taskPageId' | 'runId' | 'state' | 'error' | 'attachmentPageIds'>>): Promise<TeamDispatchRecord & { id: string }> {
    const { id: _, ...record } = this.getTeamDispatch(id)
    const next = { ...record, ...patch, updatedAt: new Date().toISOString() }
    await this.ready(this.teamDispatches).put(id, next)
    this.changed(record.spaceId, 'team-dispatch')
    return { id, ...next }
  }

  /**
   * Require an explicit collaboration choice and the sending person's current access to both members.
   * @param fromAgentId - calling AI member, resolved from its session work set.
   * @param targetPrincipalId - active human or AI collaborator.
   * @param authorizedBy - human authorizing the sending session.
   */
  assertCollaborator(fromAgentId: string, targetPrincipalId: string, authorizedBy: string): void {
    const from = this.requireAgent(fromAgentId)
    if (!from.collaboratorIds.includes(targetPrincipalId)
      || !this.listMembers(from.spaceId).some(member => member.principalId === targetPrincipalId)) {
      throw new SpaceStateError('page/forbidden', 'select an active collaborator before communicating or delegating')
    }
    this.assertPageAction(from.pageId, authorizedBy, 'comment')
    const to = this.getAgent(targetPrincipalId)
    if (to !== undefined) {
      if (to.spaceId !== from.spaceId || to.status !== 'active') throw new SpaceStateError('page/forbidden', 'the collaborating AI member is unavailable')
      this.assertPageAction(to.pageId, authorizedBy, 'comment')
    }
  }

  private async syncCollaborators(
    spaceId: string, principalId: string, previous: readonly string[], current: readonly string[],
  ): Promise<void> {
    const updatedCollaborators = (peerId: string, collaboratorIds: readonly string[]): string[] => {
      const peers = new Set(collaboratorIds)
      if (current.includes(peerId)) peers.add(principalId)
      else peers.delete(principalId)
      return [...peers]
    }
    for (const peerId of new Set([...previous, ...current])) {
      const ai = this.requireAgents().get(peerId)
      if (ai !== undefined) {
        await this.requireAgents().put(peerId, { ...ai, collaboratorIds: updatedCollaborators(peerId, ai.collaboratorIds) })
        continue
      }
      const membershipKey = `${spaceId}\0${peerId}`
      const human = this.requireMembers().get(membershipKey)
      if (human === undefined) continue
      await this.requireMembers().put(membershipKey, { ...human, collaboratorIds: updatedCollaborators(peerId, human.collaboratorIds) })
    }
  }

  /**
   * Read one agent.
   * @param agentId - agent id.
   * @returns the agent, or undefined.
   */
  getAgent(agentId: string): Stored<AgentRecord> | undefined {
    const record = this.requireAgents().get(agentId)
    return record === undefined ? undefined : { id: agentId, ...record, name: this.requirePage(record.pageId).title }
  }

  /**
   * Agents in one space.
   * @param spaceId - space id.
   * @returns agents.
   */
  listAgents(spaceId: string): Stored<AgentRecord>[] {
    return this.rows(this.requireAgents(), agent => agent.spaceId === spaceId)
      .map(agent => ({ ...agent, name: this.requirePage(agent.pageId).title }))
  }

  /**
   * Bind the owner conversation used to display the AI member in chat.
   * @param agentId - agent id.
   * @param sessionId - session id.
   * @returns the stored agent.
   */
  async attachAgentSession(agentId: string, sessionId: string): Promise<Stored<AgentRecord>> {
    return this.exclusive('run-state', async () => {
      if ([...this.requireRuns().entries()].some(([, run]) => run.sessionId === sessionId && run.ownerPrincipalId !== agentId)
        || [...this.requireAgents().entries()].some(([id, agent]) => id !== agentId && agent.sessionId === sessionId)) {
        throw new SpaceStateError('forbidden', 'a session already belongs to a task or another AI member')
      }
      const agent = this.requireAgent(agentId)
      if (agent.sessionId === sessionId) return { id: agentId, ...agent }
      const next = { ...agent, sessionId, updatedAt: new Date().toISOString() }
      await this.requireAgents().put(agentId, next)
      await this.exclusive(`page:${agent.pageId}`, async () => {
        const page = this.requirePage(agent.pageId)
        await this.requirePages().put(agent.pageId, { ...page, sessionId, updatedAt: next.updatedAt })
      })
      this.changed(agent.spaceId, 'agent-session')
      return { id: agentId, ...next }
    })
  }

  /**
   * Delete an agent and its page. Sessions already started are not deleted.
   * @param agentId - agent id.
   * @returns whether the agent was stored.
   */
  async deleteAgent(agentId: string): Promise<boolean> {
    const agent = this.requireAgents().get(agentId)
    if (agent === undefined) return false
    await this.requireAgents().delete(agentId)
    const memberKey = `${agent.spaceId}\0${agentId}`
    const member = this.requireMembers().get(memberKey)
    /* v8 ignore next -- upsert writes the membership before an agent can be deleted */
    if (member !== undefined) await this.requireMembers().put(memberKey, { ...member, status: 'removed',
      removedAt: new Date().toISOString() })
    await this.deletePage(agent.pageId)
    this.changed(agent.spaceId, 'agent-deleted')
    return true
  }

  /**
   * Session identities visible to one person across spaces.
   * Conversation history requires its recorded author, including sessions continued by tasks.
   * @param actorId - person viewing the conversation.
   * @returns current and sequence-assigned agent identities for each accessible session; unreadable historical agents are null.
   */
  sessionBindings(actorId: string): SessionBinding[] {
    const bindings = new Map<string, SessionBinding>()
    const histories = new Map<string, NonNullable<SessionBinding['identityHistory']>[number][]>()
    for (const [, assignment] of this.requireAssignments().entries()) {
      const agent = this.getAgent(assignment.agentId)
      const readable = agent !== undefined && this.principalCan(agent.pageId, actorId, 'read')
        && this.requireSpace(agent.spaceId).lifecycle === 'active'
      const history = histories.get(assignment.sessionId) ?? []
      history.push({ seqFrom: assignment.seqFrom, agent: readable ? {
        id: agent.id, name: agent.name, avatar: agent.avatar,
      } : null })
      histories.set(assignment.sessionId, history)
    }
    for (const history of histories.values()) history.sort((left, right) => left.seqFrom - right.seqFrom)
    const put = (sessionId: string, agentId: string, purpose: SessionBinding['purpose'], rootPageId?: string | null,
      mountId?: string): void => {
      const agent = this.getAgent(agentId)
      if (agent === undefined || !this.principalCan(agent.pageId, actorId, 'read')) return
      const space = this.requireSpace(agent.spaceId)
      if (space.lifecycle !== 'active') return
      const identityHistory = histories.get(sessionId)
      bindings.set(sessionId, { sessionId, agentId, pageId: agent.pageId, purpose,
        spaceId: agent.spaceId, name: agent.name, avatar: agent.avatar,
        ...(identityHistory === undefined ? {} : { identityHistory }),
        location: this.sessionLocation(agent.spaceId, rootPageId === undefined ? this.requirePage(agent.pageId).parentId : rootPageId,
          actorId, mountId) })
    }
    for (const [agentId, agent] of this.requireAgents().entries()) {
      if (actorId === 'owner' && agent.sessionId !== null && this.getSessionWorkSet(agent.sessionId) === undefined) {
        put(agent.sessionId, agentId, 'legacy')
      }
    }
    for (const [, workSet] of this.requireWorkSets().entries()) {
      if (workSet.sessionId === null || workSet.purpose === null || workSet.authorizedBy !== actorId) continue
      const current = this.getSessionWorkSet(workSet.sessionId)
      if (current?.authorizedBy === actorId && current.purpose !== null && current.aiMemberId !== null) {
        put(workSet.sessionId, current.aiMemberId, current.purpose,
          current.executionRootPageId ?? (current.searchRootIds.length === 1 ? current.searchRootIds[0] : undefined))
      }
    }
    const latestRuns = new Map<string, Stored<RunRecord>>()
    for (const [id, run] of this.requireRuns().entries()) {
      if (run.sessionId === null) continue
      const previous = latestRuns.get(run.sessionId)
      if (previous === undefined || (previous.endedAt !== null && (run.endedAt === null || run.startedAt >= previous.startedAt))) {
        latestRuns.set(run.sessionId, { id, ...run })
      }
    }
    for (const [sessionId, run] of latestRuns) {
      const workSet = this.getRunWorkSet(run.id)
      if (workSet.authorizedBy === actorId
        && this.principalCan(run.taskPageId, actorId, 'read')) {
        put(sessionId, run.ownerPrincipalId, 'task', workSet.executionRootPageId ?? run.taskPageId,
          run.executionSnapshot?.command?.mountId)
      }
    }
    return [...bindings.values()]
  }

  /**
   * Read visible locations and the identities owned by this ledger without disclosing hidden metadata.
   * @param actorId - person viewing the sidebar.
   * @returns bindings and an exclusion set for ordinary conversation grouping.
   */
  sessionCatalog(actorId: string): { bindings: SessionBinding[]; managedSessionIds: string[] } {
    const managed = new Set<string>()
    for (const [, agent] of this.requireAgents().entries()) if (agent.sessionId !== null) managed.add(agent.sessionId)
    for (const [, set] of this.requireWorkSets().entries()) {
      if (set.sessionId !== null && (set.aiMemberId !== null || set.runId !== null
        || set.purpose !== 'conversation' || set.authorizedBy !== 'owner')) managed.add(set.sessionId)
    }
    for (const [, run] of this.requireRuns().entries()) if (run.sessionId !== null) managed.add(run.sessionId)
    for (const [, assignment] of this.requireAssignments().entries()) managed.add(assignment.sessionId)
    return { bindings: this.sessionBindings(actorId), managedSessionIds: [...managed] }
  }

  /** Read the first execution binding without interpreting Session history.
   * @param actorId - Person authorized to inspect the task and its execution.
   * @returns The earliest recorded execution prefix for each visible Session.
   */
  sessionExecutionOrigins(actorId: string): { sessionId: string; seqFrom: number }[] {
    const visible = new Set(this.sessionBindings(actorId).map(binding => binding.sessionId))
    const origins = new Map<string, number>()
    for (const [, run] of this.requireRuns().entries()) {
      if (run.sessionId === null || run.sessionSeqFrom === null || !visible.has(run.sessionId)) continue
      const previous = origins.get(run.sessionId)
      if (previous === undefined || run.sessionSeqFrom < previous) origins.set(run.sessionId, run.sessionSeqFrom)
    }
    return [...origins].map(([sessionId, seqFrom]) => ({ sessionId, seqFrom }))
  }

  private sessionLocation(spaceId: string, rootPageId: string | null, actorId: string, commandMountId?: string): SessionLocation {
    const space = this.requireSpace(spaceId)
    const pages: { id: string; title: string }[] = []
    const visited = new Set<string>()
    let pageId = rootPageId
    let incomplete = false
    let mountId = commandMountId
    while (pageId !== null) {
      const page = this.requirePages().get(pageId)
      if (visited.has(pageId) || page === undefined || page.spaceId !== spaceId || page.lifecycle !== 'active'
        || !this.principalCan(pageId, actorId, 'read')) {
        incomplete = true
        break
      }
      visited.add(pageId)
      pages.unshift({ id: pageId, title: page.title })
      mountId ??= this.requireRevisions().get(page.headRevisionId)?.mountId ?? undefined
      pageId = page.parentId
    }
    const role = this.roleOf(spaceId, actorId)
    const mount = role === 'owner' || role === 'admin' ? [...this.requireMounts().entries()].find(([id, row]) =>
      row.spaceId === spaceId && row.status === 'active'
      && (mountId === undefined ? row.directoryWorkspaceId === space.mountWorkspaceId : id === mountId)) : undefined
    return { spaceTitle: space.title, pages, incomplete,
      project: mount === undefined ? null : { id: mount[0], title: mount[1].label, directoryWorkspaceId: mount[1].directoryWorkspaceId } }
  }

  /**
   * Whether an explicit page grant permits this agent to read a revision.
   * @param agentId - agent id.
   * @param pageId - page id.
   * @returns whether the agent has a readable revision.
   */
  agentMayReadPage(agentId: string, pageId: string): boolean {
    this.requireAgent(agentId)
    return this.resolveReadableRevisionWithOptions(pageId, agentId, undefined, false) !== undefined
  }

  /**
   * Grant an agent view or edit on one page.
   * @param pageId - page id.
   * @param agentId - agent id.
   * @param level - view or edit.
   * @returns the stored grant.
   */
  async grant(pageId: string, agentId: string, level: GrantRecord['level']): Promise<GrantRecord> {
    const page = this.requirePage(pageId)
    const agent = this.requireAgent(agentId)
    if (agent.spaceId !== page.spaceId) throw new Error(`agent '${agentId}' is not in this space`)
    const record: GrantRecord = {
      pageId, spaceId: page.spaceId, agentId, granteePrincipalId: agentId, level,
      actions: level === 'view' ? ['read', 'comment'] : ['read', 'comment', 'write'],
      pinRevisionId: null, expiresAt: null, revokedAt: null,
    }
    await this.requireGrants().put(`${pageId}\0${agentId}`, record)
    this.changed(page.spaceId, 'grant')
    return record
  }

  /**
   * Remove one agent grant.
   * @param pageId - page id.
   * @param agentId - agent id.
   * @returns whether a grant was stored.
   */
  async revoke(pageId: string, agentId: string): Promise<boolean> {
    const page = this.requirePage(pageId)
    const key = `${pageId}\0${agentId}`
    const current = this.requireGrants().get(key)
    if (current === undefined || current.revokedAt !== null) return false
    await this.requireGrants().put(key, { ...current, revokedAt: new Date().toISOString() })
    this.changed(page.spaceId, 'grant-revoked')
    return true
  }

  /**
   * Grants on one page.
   * @param pageId - page id.
   * @returns grants.
   */
  grantsFor(pageId: string): (GrantRecord & { readonly id: string })[] {
    return [...this.requireGrants().entries()].flatMap(([key, grant]) => grant.pageId === pageId
      && this.grantOpen(grant) ? [{ id: key, ...grant }] : [])
  }

  /**
   * Record a space role. The desktop owner remains the remote caller; this roster is the space's own membership.
   * @param spaceId - space id.
   * @param principalId - member id.
   * @param role - owner, member, or viewer.
   * @returns the stored membership.
   */
  async setMember(spaceId: string, principalId: string, role: MemberRecord['role']): Promise<MemberRecord> {
    this.requireSpace(spaceId)
    if (role === 'owner' && this.requirePrincipals().get(principalId)?.kind === 'agent') {
      throw new SpaceStateError('forbidden', 'an agent cannot own a space')
    }
    const key = `${spaceId}\0${principalId}`
    const existing = this.requireMembers().get(key)
    const record: MemberRecord = {
      spaceId, principalId, role, status: 'active', responsibility: existing?.responsibility ?? '',
      roleDescription: existing?.roleDescription ?? '', collaboratorIds: existing?.collaboratorIds ?? [],
      addedAt: existing?.addedAt || new Date().toISOString(),
      addedBy: existing?.addedBy ?? null,
      removedAt: null,
    }
    await this.requireMembers().put(key, record)
    this.changed(spaceId, 'member')
    return record
  }

  /**
   * Provision the single local owner member of a Space that has no human owner, once.
   * The check and the writes run in one per-Space queue, so concurrent callers create at most one owner. The
   * principal id derives from the Space id, so a retry after a partial failure completes the same member instead
   * of adding a second one. Writes a `local-owner-bootstrap` team activity row as the last step.
   * @param spaceId - space id; a missing or archived space provisions nothing.
   * @param displayName - name of the new `local-user` principal.
   * @returns the new owner membership, or undefined when the space is absent, archived, or already has a human owner.
   */
  async provisionLocalOwner(spaceId: string, displayName: string): Promise<MemberRecord | undefined> {
    return this.exclusive(`local-owner:${spaceId}`, async () => {
      const space = this.getSpace(spaceId)
      if (space === undefined || space.archived || space.lifecycle !== 'active') return undefined
      const hasHumanOwner = this.listMembers(spaceId).some(member => member.role === 'owner'
        && ['local-user', 'account'].includes(this.getPrincipal(member.principalId)?.kind ?? ''))
      if (hasHumanOwner) return undefined
      const principalId = `local-owner-${spaceId}`
      await this.ensurePrincipal(principalId, 'local-user', displayName, null)
      const member = await this.setMember(spaceId, principalId, 'owner')
      await this.recordTeamActivity(spaceId, 'local-owner-bootstrap', 'local-owner-bootstrap', null, displayName)
      return member
    })
  }

  /**
   * Provision a verified account as an active owner of a Space.
   * @param spaceId - active space id.
   * @param identity - verified account identity.
   * @returns the active owner membership, or undefined when the space is absent or inactive.
   */
  async provisionAccountOwner(spaceId: string, identity: AccountSpaceOwnerIdentity): Promise<MemberRecord | undefined> {
    return this.exclusive(`account-owner:${spaceId}`, async () => {
      const space = this.getSpace(spaceId)
      if (space === undefined || space.deleted || space.archived || space.lifecycle !== 'active') return undefined
      const principalId = accountOwnerPrincipalId(identity.userId)
      await this.upsertAccountPrincipal(principalId, identity)
      const existing = this.listMembers(spaceId).find(member => member.principalId === principalId && member.role === 'owner')
      const member = existing ?? await this.setMember(spaceId, principalId, 'owner')
      await this.absorbSyntheticPrincipalsLocked(spaceId, principalId)
      return member
    })
  }

  /**
   * Claim all pending email invitations matching `identity.email` across active Spaces so a newly signed-in
   * or registered account immediately becomes an active member with its assigned role.
   * @param identity - verified account identity.
   * @returns claimed memberships with their Space id, canonical principal id, and role.
   */
  async claimPendingInvitations(
    identity: AccountSpaceOwnerIdentity,
  ): Promise<readonly { readonly spaceId: string; readonly principalId: string; readonly role: MemberRecord['role'] }[]> {
    const normalizedEmail = identity.email?.trim().toLowerCase()
    if (normalizedEmail === undefined || normalizedEmail === '') return []
    return this.exclusive('account-space', async () => this.claimPendingInvitationsLocked(identity, normalizedEmail))
  }

  private async claimPendingInvitationsLocked(
    identity: AccountSpaceOwnerIdentity,
    normalizedEmail: string,
  ): Promise<readonly { readonly spaceId: string; readonly principalId: string; readonly role: MemberRecord['role'] }[]> {
    const principalId = accountOwnerPrincipalId(identity.userId)
    await this.upsertAccountPrincipal(principalId, identity)
    const effectiveEmail = normalizedEmail.trim().toLowerCase() || identity.email?.trim().toLowerCase()
    const normalizedHandle = identity.handle?.trim().replace(/^@/u, '').toLowerCase()
    const matchableAddresses = new Set<string>()
    if (effectiveEmail !== undefined && effectiveEmail !== '') matchableAddresses.add(effectiveEmail)
    if (normalizedHandle !== undefined && normalizedHandle !== '') {
      matchableAddresses.add(normalizedHandle)
      matchableAddresses.add(`@${normalizedHandle}`)
      matchableAddresses.add(`${normalizedHandle}@users.noreply.github.com`)
    }
    const claimed: { readonly spaceId: string; readonly principalId: string; readonly role: MemberRecord['role'] }[] = []
    if (matchableAddresses.size === 0) return claimed
    const roleRank: Readonly<Record<MemberRecord['role'], number>> = { guest: 0, member: 1, admin: 2, owner: 3 }
    const matching = [...this.requireCredentials().entries()].filter(([, credential]) => {
      if (credential.email === undefined) return false
      const credEmail = credential.email.trim().toLowerCase()
      if (!matchableAddresses.has(credEmail)) return false
      if (!credential.passwordHash.startsWith(invitationHashPrefix)) return false
      const space = this.getSpace(credential.spaceId)
      return space !== undefined && !space.deleted && !space.archived && space.lifecycle === 'active'
    })
    for (const [credentialKey, credential] of matching) {
      const { spaceId } = credential
      const placeholderKey = `${spaceId}\0${credential.principalId}`
      const placeholderMember = this.requireMembers().get(placeholderKey)
      if (placeholderMember?.status !== 'active') continue
      const accountMemberKey = `${spaceId}\0${principalId}`
      const existingAccountMember = this.requireMembers().get(accountMemberKey)
      const effectiveRole = existingAccountMember?.status === 'active'
        && roleRank[existingAccountMember.role] > roleRank[credential.role]
        ? existingAccountMember.role
        : credential.role
      const at = new Date().toISOString()
      await this.ready(this.domain).transaction((tx) => {
        tx.table('members').put(accountMemberKey, {
          spaceId,
          principalId,
          role: effectiveRole,
          status: 'active',
          responsibility: existingAccountMember?.responsibility || placeholderMember.responsibility || '',
          roleDescription: existingAccountMember?.roleDescription || placeholderMember.roleDescription || '',
          collaboratorIds: existingAccountMember?.collaboratorIds.length
            ? existingAccountMember.collaboratorIds
            : placeholderMember.collaboratorIds,
          addedAt: existingAccountMember?.addedAt || placeholderMember.addedAt || at,
          addedBy: existingAccountMember?.addedBy ?? placeholderMember.addedBy ?? null,
          removedAt: null,
        })
        if (credential.principalId !== principalId) {
          tx.table('members').delete(placeholderKey)
          tx.table('principals').delete(credential.principalId)
        }
        // Invalidate the one-time invite token immediately so zero duplicate pending rows remain.
        tx.table('credentials').delete(credentialKey)
      })
      await this.absorbSyntheticPrincipalsLocked(spaceId, principalId, [credential.principalId])
      this.changed(spaceId, 'member')
      claimed.push({ spaceId, principalId, role: effectiveRole })
    }
    return claimed
  }

  /**
   * Ensure a verified account owns at least one active Space. Claims any pending email invitations first,
   * migrates an unclaimed local-only Space when no account owns it yet, or creates a dedicated clean personal Space.
   * @param identity - verified account identity.
   * @returns the resolved or created Space and its canonical account principal id.
   */
  async ensureAccountOwnerSpace(
    identity: AccountSpaceOwnerIdentity,
  ): Promise<{ readonly space: Stored<SpaceRecord>; readonly principalId: string }> {
    return this.exclusive('account-space', async () => {
      const principalId = accountOwnerPrincipalId(identity.userId)
      await this.upsertAccountPrincipal(principalId, identity)
      const normalizedEmail = identity.email?.trim().toLowerCase() ?? ''
      if (normalizedEmail !== '' || (identity.handle !== undefined && identity.handle !== null && identity.handle.trim() !== '')) {
        await this.claimPendingInvitationsLocked(identity, normalizedEmail)
      }
      await this.healSpaceIdentitiesLocked()
      const activeSpaces = this.listSpaces().filter(space => !space.deleted && !space.archived && space.lifecycle === 'active')
      const owned = activeSpaces.find(space => this.listMembers(space.id)
        .some(member => member.principalId === principalId && member.role === 'owner'))
        ?? activeSpaces.find(space => this.listMembers(space.id)
          .some(member => member.principalId === principalId))
      if (owned !== undefined) {
        await this.absorbSyntheticPrincipalsLocked(owned.id, principalId)
        return { space: this.getSpace(owned.id) ?? owned, principalId }
      }
      const unclaimed = activeSpaces.find(space => !this.listMembers(space.id)
        .some(member => this.getPrincipal(member.principalId)?.kind === 'account'))
      if (unclaimed !== undefined) {
        await this.setMember(unclaimed.id, principalId, 'owner')
        await this.absorbSyntheticPrincipalsLocked(unclaimed.id, principalId)
        return { space: this.getSpace(unclaimed.id) ?? unclaimed, principalId }
      }
      const title = identity.name.trim() ? `${identity.name.trim()} Personal` : 'Personal'
      const created = await this.createSpace(title, null, principalId, 'automatic')
      await this.setMember(created.id, principalId, 'owner')
      return { space: created, principalId }
    })
  }

  /**
   * Synchronize a remote Space and its verified account members from a Coordination Hub snapshot.
   * Creates the Space with its canonical Hub id when absent locally, updates title/members/principals,
   * and absorbs any synthetic `local-owner-*` placeholders.
   * @param hubSpace - canonical Space and member snapshot from the Coordination Hub.
   * @returns the local Space record after synchronization.
   */
  async syncHubSpace(hubSpace: {
    readonly id: string
    readonly title: string
    readonly ownerUserId: string
    readonly members: readonly (AccountSpaceOwnerIdentity & { readonly role: MemberRecord['role'] })[]
  }): Promise<Stored<SpaceRecord>> {
    return this.exclusive('account-space', async () => {
      const ownerPrincipalId = accountOwnerPrincipalId(hubSpace.ownerUserId)
      const now = new Date().toISOString()
      const existing = this.requireSpaces().get(hubSpace.id)
      let changed = false
      if (existing === undefined) {
        const record: SpaceRecord = {
          revision: 1,
          homeNodeId: null,
          title: hubSpace.title.trim() || 'Space',
          titleSource: 'manual',
          mountWorkspaceId: null,
          deleted: null,
          archived: false,
          lifecycle: 'active',
          archivedAt: null,
          archivedBy: null,
          createdBy: ownerPrincipalId,
          settings: defaultSettings(),
          createdAt: now,
          updatedAt: now,
        }
        await this.requireSpaces().put(hubSpace.id, record)
        changed = true
      } else if (existing.title !== hubSpace.title.trim() && hubSpace.title.trim() !== '') {
        await this.requireSpaces().put(hubSpace.id, {
          ...existing,
          title: hubSpace.title.trim(),
          revision: existing.revision + 1,
          updatedAt: now,
        })
        changed = true
      }
      for (const member of hubSpace.members) {
        const memberPrincipalId = accountOwnerPrincipalId(member.userId)
        await this.upsertAccountPrincipal(memberPrincipalId, member)
        const key = `${hubSpace.id}\0${memberPrincipalId}`
        const currentMember = this.requireMembers().get(key)
        if (currentMember === undefined || currentMember.status !== 'active' || currentMember.role !== member.role) {
          await this.requireMembers().put(key, {
            spaceId: hubSpace.id,
            principalId: memberPrincipalId,
            role: member.role,
            status: 'active',
            responsibility: currentMember?.responsibility ?? '',
            roleDescription: currentMember?.roleDescription ?? '',
            collaboratorIds: currentMember?.collaboratorIds ?? [],
            addedAt: currentMember?.addedAt || now,
            addedBy: currentMember?.addedBy ?? ownerPrincipalId,
            removedAt: null,
          })
          changed = true
        }
      }
      const absorbed = await this.absorbSyntheticPrincipalsLocked(hubSpace.id, ownerPrincipalId)
      if (changed || absorbed) this.changed(hubSpace.id, 'member')
      return { id: hubSpace.id, ...this.requireSpace(hubSpace.id) }
    })
  }

  /**
   * Idempotent self-healing for existing local databases: absorbs leftover `local-owner-*` rows onto
   * active `'account'` owners (migrating Space `createdBy`, `members`, `pages.createdBy`, and `task_meta.ownerPrincipalId`)
   * and purges leftover pending invitation rows whose email matches an active `'account'` member's email or GitHub handle.
   */
  async healSpaceIdentities(): Promise<void> {
    return this.exclusive('account-space', () => this.healSpaceIdentitiesLocked())
  }

  private async healSpaceIdentitiesLocked(): Promise<void> {
    const activeSpaces = this.listSpaces().filter(space => !space.deleted && !space.archived && space.lifecycle === 'active')
    for (const space of activeSpaces) {
      const members = this.listMembers(space.id)
      const accountMembers = members
        .map(member => ({ member, principal: this.getPrincipal(member.principalId) }))
        .filter((entry): entry is { readonly member: MemberRecord; readonly principal: PrincipalRecord & { id: string } } =>
          entry.principal?.kind === 'account',
        )
      if (accountMembers.length === 0) continue
      const owner = accountMembers.find(entry => entry.member.role === 'owner') ?? accountMembers[0]
      if (owner === undefined) continue
      await this.absorbSyntheticPrincipalsLocked(space.id, owner.member.principalId)

      // Purge pending invite rows whose email matches any active account member's email or GitHub handle.
      const matchableByAccount = new Map<string, string>()
      for (const entry of accountMembers) {
        const email = entry.principal.email?.trim().toLowerCase()
        if (email) matchableByAccount.set(email, entry.member.principalId)
        const handle = entry.principal.handle?.trim().replace(/^@/u, '').toLowerCase()
        if (handle) {
          matchableByAccount.set(handle, entry.member.principalId)
          matchableByAccount.set(`@${handle}`, entry.member.principalId)
          matchableByAccount.set(`${handle}@users.noreply.github.com`, entry.member.principalId)
        }
      }
      const staleCreds = [...this.requireCredentials().entries()].filter(([, cred]) => {
        if (cred.spaceId !== space.id || !cred.passwordHash.startsWith(invitationHashPrefix)) return false
        if (cred.email === undefined) return false
        const target = matchableByAccount.get(cred.email.trim().toLowerCase())
        return target !== undefined && target !== cred.principalId
      })
      for (const [credKey, cred] of staleCreds) {
        if (cred.email === undefined) continue
        const targetId = matchableByAccount.get(cred.email.trim().toLowerCase())
        if (targetId === undefined) continue
        await this.ready(this.domain).transaction((tx) => {
          tx.table('credentials').delete(credKey)
          tx.table('members').delete(`${space.id}\0${cred.principalId}`)
          tx.table('principals').delete(cred.principalId)
        })
        await this.absorbSyntheticPrincipalsLocked(space.id, targetId, [cred.principalId])
      }
    }
  }

  /**
   * Read the active pending invitation metadata for a principal in a Space, if any.
   * @param spaceId - Space id.
   * @param principalId - candidate member principal id.
   * @returns pending invitation summary, or undefined when the principal is not a pending invite.
   */
  getPendingInvitation(spaceId: string, principalId: string): {
    readonly principalId: string
    readonly email?: string
    readonly inviteToken?: string
    readonly role: MemberRecord['role']
  } | undefined {
    const cred = this.requireCredentials().get(principalId)
    if (cred === undefined || cred.spaceId !== spaceId || !cred.passwordHash.startsWith(invitationHashPrefix)) {
      return undefined
    }
    return {
      principalId: cred.principalId,
      ...(cred.email === undefined ? {} : { email: cred.email }),
      ...(cred.inviteToken === undefined ? {} : { inviteToken: cred.inviteToken }),
      role: cred.role,
    }
  }

  /**
   * Read the email recorded on a Space invitation credential, whether pending or accepted.
   * @param spaceId - Space id.
   * @param principalId - member principal id.
   * @returns normalized email address, or undefined when absent.
   */
  getInvitationEmail(spaceId: string, principalId: string): string | undefined {
    const cred = this.requireCredentials().get(principalId)
    return cred?.spaceId === spaceId ? cred.email : undefined
  }

  /**
   * Toggle an invitation credential between pending and accepted in the unified Space ledger.
   * @param spaceId - Space id.
   * @param principalId - invited member principal id.
   * @param accepted - true to mark accepted, false to revert to pending.
   * @returns true when the credential existed and transitioned, false otherwise.
   */
  async setInvitationAccepted(spaceId: string, principalId: string, accepted: boolean): Promise<boolean> {
    return this.exclusive(`credentials:${spaceId}`, async () => {
      const cred = this.requireCredentials().get(principalId)
      if (cred === undefined || cred.spaceId !== spaceId) return false
      const isPending = cred.passwordHash.startsWith(invitationHashPrefix)
      if (accepted && !isPending) return false
      if (!accepted && isPending) return false
      const nextHash = accepted
        ? cred.passwordHash.slice(invitationHashPrefix.length)
        : `${invitationHashPrefix}${cred.passwordHash}`
      await this.requireCredentials().put(principalId, { ...cred, passwordHash: nextHash })
      this.changed(spaceId, 'member')
      return true
    })
  }

  /**
   * Absorb synthetic `local-owner-*` (`kind === 'local-user'`) and claimed placeholder principals in `spaceId`
   * onto `targetPrincipalId`, migrating `space.createdBy`, `members`, `pages.createdBy`, and `task_meta.ownerPrincipalId`,
   * and deleting both `members` and unreferenced `principals` rows.
   */
  private async absorbSyntheticPrincipalsLocked(
    spaceId: string,
    targetPrincipalId: string,
    extraSyntheticIds: readonly string[] = [],
  ): Promise<boolean> {
    const syntheticIds = new Set<string>()
    for (const id of extraSyntheticIds) {
      if (id !== '' && id !== targetPrincipalId) syntheticIds.add(id)
    }
    const localOwnerId = `local-owner-${spaceId}`
    if (localOwnerId !== targetPrincipalId) {
      const localPrincipal = this.requirePrincipals().get(localOwnerId)
      if (localPrincipal?.kind === 'local-user' || this.requireMembers().get(`${spaceId}\0${localOwnerId}`) !== undefined) {
        syntheticIds.add(localOwnerId)
      }
    }
    for (const [, member] of this.requireMembers().entries()) {
      if (member.spaceId !== spaceId || member.principalId === targetPrincipalId) continue
      if (member.principalId.startsWith('local-owner-') && this.requirePrincipals().get(member.principalId)?.kind === 'local-user') {
        syntheticIds.add(member.principalId)
      }
    }
    if (syntheticIds.size === 0) return false

    const space = this.requireSpaces().get(spaceId)
    const spaceMembers = [...this.requireMembers().entries()].filter(([, member]) => member.spaceId === spaceId)
    const spacePages = [...this.requirePages().entries()].filter(([, page]) => page.spaceId === spaceId)
    const spacePageIds = new Set(spacePages.map(([pageId]) => pageId))
    const spaceTaskMetas = [...this.requireTaskMeta().entries()].filter(([pageId]) => spacePageIds.has(pageId))
    const otherSpaceMembers = [...this.requireMembers().entries()].filter(([, member]) => member.spaceId !== spaceId)
    const referencedElsewhere = new Set(otherSpaceMembers.map(([, member]) => member.principalId))
    let mutated = false

    await this.ready(this.domain).transaction((tx) => {
      if (space !== undefined && space.createdBy !== null && syntheticIds.has(space.createdBy)) {
        tx.table('spaces').put(spaceId, { ...space, createdBy: targetPrincipalId })
        mutated = true
      }
      for (const [pageId, page] of spacePages) {
        if (page.createdBy !== null && syntheticIds.has(page.createdBy)) {
          tx.table('pages').put(pageId, { ...page, createdBy: targetPrincipalId })
          mutated = true
        }
      }
      for (const [pageId, meta] of spaceTaskMetas) {
        if (meta.ownerPrincipalId !== null && syntheticIds.has(meta.ownerPrincipalId)) {
          tx.table('task_meta').put(pageId, { ...meta, ownerPrincipalId: targetPrincipalId })
          mutated = true
        }
      }
      for (const [key, member] of spaceMembers) {
        if (syntheticIds.has(member.principalId)) {
          tx.table('members').delete(key)
          mutated = true
          continue
        }
        const nextAddedBy = member.addedBy !== null && syntheticIds.has(member.addedBy)
          ? targetPrincipalId
          : member.addedBy
        const nextCollaborators = member.collaboratorIds.map(id => (syntheticIds.has(id) ? targetPrincipalId : id))
        const dedupedCollaborators = [...new Set(nextCollaborators)]
        const collabChanged = dedupedCollaborators.length !== member.collaboratorIds.length
          || dedupedCollaborators.some((id, index) => id !== member.collaboratorIds[index])
        if (nextAddedBy !== member.addedBy || collabChanged) {
          tx.table('members').put(key, {
            ...member,
            addedBy: nextAddedBy,
            collaboratorIds: dedupedCollaborators,
          })
          mutated = true
        }
      }
      for (const syntheticId of syntheticIds) {
        if (!referencedElsewhere.has(syntheticId) && this.requirePrincipals().get(syntheticId) !== undefined) {
          tx.table('principals').delete(syntheticId)
          mutated = true
        }
      }
    })
    if (mutated) this.changed(spaceId, 'member')
    return mutated
  }

  /**
   * Ensure at least one clean active Space exists on first boot and has a local owner.
   * In `local-owner` scope, selects or creates a Space not owned by a registered account so account Spaces stay isolated.
   * Creates no sample content or demo entities.
   * @param displayName - display name for the local owner principal.
   * @param title - title of the newly created Space when none exists.
   * @returns the existing or newly created Space and its active human owner principal id.
   */
  async ensureCleanPersonalSpace(
    displayName: string,
    title: string = 'Personal',
  ): Promise<{ readonly space: Stored<SpaceRecord>; readonly principalId: string }> {
    return this.exclusive('clean-personal-space', async () => {
      const activeSpaces = this.listSpaces().filter(space => !space.deleted && !space.archived && space.lifecycle === 'active')
      const candidates = this.accountScope.mode === 'local-owner'
        ? activeSpaces.filter(space => !this.listMembers(space.id)
          .some(member => member.role === 'owner' && this.getPrincipal(member.principalId)?.kind === 'account'))
        : activeSpaces
      const existing = candidates[0]
      const target = existing ?? await this.createSpace(title, null, null, 'automatic')
      const existingOwner = this.listMembers(target.id).find(member => member.role === 'owner'
        && ['local-user', 'account'].includes(this.getPrincipal(member.principalId)?.kind ?? ''))
      if (existingOwner !== undefined) return { space: target, principalId: existingOwner.principalId }
      const provisioned = await this.provisionLocalOwner(target.id, displayName)
      return { space: target, principalId: provisioned?.principalId ?? `local-owner-${target.id}` }
    })
  }

  /**
   * Set the host account visibility scope for host-level Space listings and Space creation.
   * @param scope - unrestricted anonymous local mode, signed-in account scope, or signed-out isolation.
   */
  setAccountScope(scope: SpaceAccountScope): void {
    this.accountScope = scope
  }

  /**
   * Read the current host account visibility scope.
   * @returns active scope controlling host-level Space listings.
   */
  getAccountScope(): SpaceAccountScope {
    return this.accountScope
  }

  private async upsertAccountPrincipal(principalId: string, identity: AccountSpaceOwnerIdentity): Promise<void> {
    const displayName = identity.name.trim() || identity.email?.trim() || 'Owner'
    const accountId = identity.userId
    const email = identity.email?.trim() || undefined
    const handle = identity.handle?.trim() || undefined
    const avatarUrl = identity.avatarUrl?.trim() || undefined
    const providers = identity.providers !== undefined && identity.providers.length > 0
      ? [...new Set(identity.providers)]
      : undefined
    const existing = this.requirePrincipals().get(principalId)
    const next: PrincipalRecord = {
      ...(existing ?? { createdAt: new Date().toISOString() }),
      kind: 'account',
      displayName,
      accountId,
      ...(email === undefined ? (existing?.email === undefined ? {} : { email: existing.email }) : { email }),
      ...(handle === undefined ? (existing?.handle === undefined ? {} : { handle: existing.handle }) : { handle }),
      ...(avatarUrl === undefined ? (existing?.avatarUrl === undefined ? {} : { avatarUrl: existing.avatarUrl }) : { avatarUrl }),
      ...(providers === undefined ? (existing?.providers === undefined ? {} : { providers: existing.providers }) : { providers }),
    }
    if (existing === undefined) {
      await this.requirePrincipals().put(principalId, next)
      return
    }
    const providersChanged = !isDeepStrictEqual(existing.providers ?? [], next.providers ?? [])
    if (
      existing.displayName !== next.displayName
      || existing.accountId !== next.accountId
      || existing.kind !== next.kind
      || existing.email !== next.email
      || existing.handle !== next.handle
      || existing.avatarUrl !== next.avatarUrl
      || providersChanged
    ) {
      await this.requirePrincipals().put(principalId, next)
      const affectedSpaces = new Set<string>()
      for (const [, member] of this.requireMembers().entries()) {
        if (member.principalId === principalId && member.status === 'active') {
          affectedSpaces.add(member.spaceId)
        }
      }
      for (const spaceId of affectedSpaces) {
        this.changed(spaceId, 'member')
      }
    }
  }

  /**
   * One principal.
   * @param principalId - principal id.
   * @returns the stored principal, or undefined.
   */
  getPrincipal(principalId: string): (PrincipalRecord & { id: string }) | undefined {
    const principal = this.requirePrincipals().get(principalId)
    return principal === undefined ? undefined : { id: principalId, ...principal }
  }

  /**
   * Members of one space.
   * @param spaceId - space id.
   * @returns members.
   */
  listMembers(spaceId: string): MemberRecord[] {
    return [...this.requireMembers().entries()].flatMap(([, member]) => member.spaceId === spaceId
      && member.status === 'active' ? [member] : [])
  }

  /**
   * Whether a person was removed from one space and has not joined it again.
   * @param spaceId - space id.
   * @param principalId - person or agent.
   * @returns true only for a retained removed membership.
   */
  hasLeftSpace(spaceId: string, principalId: string): boolean {
    return this.requireMembers().get(`${spaceId}\0${principalId}`)?.status === 'removed'
  }

  /**
   * Whether a principal is the member this Host creates for the person at its computer. Each Space has its own, so one
   * of another Space is not somebody else.
   * @param principalId - person or agent.
   * @returns true for a provisioned local owner.
   */
  isLocalOwnerPrincipal(principalId: string): boolean {
    return principalId.startsWith('local-owner-') && this.getPrincipal(principalId)?.kind === 'local-user'
  }

  /**
   * Store an avatar or other small blob.
   * @param mediaType - media type.
   * @param data - base64 payload.
   * @returns the blob id.
   */
  async putBlob(mediaType: string, data: string): Promise<string> {
    if (data.length > MAX_BLOB_CHARS) throw new Error('blob exceeds the avatar size limit')
    return this.storeBlob(null, mediaType, data)
  }

  /**
   * Read one blob.
   * @param blobId - blob id.
   * @returns the blob, or undefined.
   */
  getBlob(blobId: string): (BlobRecord & { readonly id: string }) | undefined {
    const record = this.requireBlobs().get(blobId)
    return record === undefined ? undefined : { id: blobId, ...record }
  }

  /**
   * Pages in this space whose body links to the page.
   * @param pageId - target page.
   * @returns source page ids.
   */
  backlinks(pageId: string): string[] {
    return [...new Set(this.referenceSources(pageId, 'owner').map(source => source.fromPageId))]
  }

  /**
   * Read unique canonical relations after exact version and source-owner visibility checks.
   * @param spaceId - owning source or destination space.
   * @param actorId - current principal; reference existence never grants access.
   * @param query - current owner selections by default; explicit history includes inactive claims.
   * @returns detached relation views, each retaining all authorized independent assertions.
   */
  listReferences(spaceId: string, actorId: string, query: ReferenceQuery = {}): ReferenceView[] {
    this.requireSpace(spaceId)
    return this.projectReferenceViews(actorId, query).filter(row => row.fromSpaceId === spaceId || row.toSpaceId === spaceId)
  }

  /**
   * Read incoming relations grouped by source page rather than by assertion or revision.
   * @param pageId - authorized target page.
   * @param actorId - actual current viewer.
   * @param query - current links by default; history is explicit and remains permission filtered.
   * @returns one visible source/target group, with exact roles, versions and authorized-only counts.
   */
  referenceSources(pageId: string, actorId: string, query: Pick<ReferenceQuery, 'history'> = {}): ReferenceSourceGroup[] {
    this.assertPageAction(pageId, actorId, 'read')
    return groupReferenceSources(this.projectReferenceViews(actorId, { ...query, toPageId: pageId }), id => this.requirePage(id).title)
  }

  private projectReferenceViews(actorId: string, query: ReferenceQuery): ReferenceView[] {
    const domain = this.requireDomain()
    return projectReferences({ relations: domain.table('reference_relations'), claims: domain.table('reference_claims') }, {
      readable: (id, actor, revision) => this.resolveReadableRevision(id, actor, revision) !== undefined,
      current: (claim, relation) => this.referenceClaimCurrent(claim, relation),
      canRetract: (claim, relation, actor) => this.canRetractReference(claim, relation, actor),
    }, actorId, query)
  }

  private referenceClaimCurrent(claim: ReferenceClaimRecord, relation: ReferenceRelationRecord): boolean {
    const owner = claim.owner
    if (owner.kind === 'declaration' || owner.kind === 'legacy' || owner.kind === 'body') {
      let sourceId: string | null = relation.fromPageId
      const visited = new Set<string>()
      while (sourceId !== null && !visited.has(sourceId)) {
        visited.add(sourceId)
        const alias = this.domain?.table('verification_aliases').get(sourceId)
        if (alias !== undefined && this.domain?.table('verification_targets').get(alias.targetId)?.currentCaseId !== alias.caseId) return false
        sourceId = this.requirePages().get(sourceId)?.parentId ?? null
      }
    }
    switch (owner.kind) {
      case 'declaration': case 'legacy': return this.requirePages().get(relation.fromPageId)?.lifecycle === 'active'
      case 'body': return this.requirePages().get(owner.sourcePageId)?.headRevisionId === owner.sourceRevisionId
      case 'acceptance': {
        const meta = this.requireTaskMeta().get(owner.taskId)
        return (meta?.acceptedDecisionId ?? meta?.acceptedRunId) === owner.decisionId
      }
      case 'verification-case': {
        const item = this.domain?.table('verification_cases').get(owner.caseId)
        return item !== undefined && this.domain?.table('verification_targets').get(item.targetId)?.currentCaseId === owner.caseId
      }
      case 'run': {
        const run = this.requireRuns().get(owner.runId)
        if (run === undefined || run.phase === 'failed' || run.phase === 'cancelled') return false
        if (run.endedAt === null && run.phase !== 'submitted') return true
        const meta = this.requireTaskMeta().get(owner.taskId)
        const candidate = meta?.candidateId == null ? undefined : this.domain?.table('task_evidence_candidates').get(meta.candidateId)
        return candidate?.runId === owner.runId && (owner.role === 'input' ? candidate.inputPins.some(pin =>
          pin.pageId === relation.toPageId && pin.revisionId === relation.pin) : candidate.artifacts.some(artifact =>
          artifact.pageId === relation.toPageId && artifact.revisionId === relation.pin))
      }
      /* v8 ignore next -- closed-union exhaustiveness guard */
      default: return assertNever(owner)
    }
  }

  private canRetractReference(claim: ReferenceClaimRecord, relation: ReferenceRelationRecord, actorId: string): boolean {
    if (claim.retractedAt !== null || !this.principalCan(relation.fromPageId, actorId, 'write')) return false
    const role = this.roleOf(relation.fromSpaceId, actorId), administrator = role === 'owner' || role === 'admin'
    return claim.owner.kind === 'declaration' && (claim.owner.principalId === actorId || administrator)
      || claim.owner.kind === 'legacy' && administrator
  }

  private referenceStore(tx: DomainTransaction<typeof spaceDomainSpec>): ReferenceWriteStore {
    return { relations: tx.table('reference_relations'), claims: tx.table('reference_claims'), aliases: tx.table('reference_aliases') }
  }

  /**
   * Pages whose title or head text contains the query.
   * Title matches come first. A member id hides pages that member cannot read.
   * @param spaceId - space id.
   * @param query - case-insensitive substring. Blank returns nothing.
   * @param actorId - member id, or null for the host.
   * @param filter - optional page kind, parent, and tag constraints.
   * @returns matching pages.
   */
  search(spaceId: string, query: string, actorId: string | null = null, filter: {
    createdBy?: string | null
    parentId?: string | null
    since?: string | null
  } = {}): { pageId: string; title: string; inTitle: boolean }[] {
    const needle = query.trim().toLowerCase()
    if (needle.length === 0) return []
    const titles: { pageId: string; title: string; inTitle: boolean }[] = []
    const bodies: { pageId: string; title: string; inTitle: boolean }[] = []
    const indexed = this.ctx.get('privacyPreferences')?.localIndexingEnabled() === false ? []
      : this.rows(this.requireSearchIndex(), row => row.spaceId === spaceId)
    const pages = [...this.requirePages().entries()].flatMap(([pageId, page]) => page.spaceId === spaceId ? [{ pageId, page,
      text: this.requireRevisions().get(page.headRevisionId)?.text ?? '' }] : [])
    const indexedIds = new Set(indexed.map(row => row.pageId))
    const complete = pages.length > 0 && pages.every(item => indexedIds.has(item.pageId)) && indexedIds.size === pages.length
    const source = complete
      ? indexed.map(row => ({ pageId: row.pageId, page: this.requirePage(row.pageId), text: row.body }))
      : pages
    for (const { pageId, page, text } of source) {
      if (!this.pageVisible(pageId, page, actorId ?? 'owner')) continue
      if (filter.createdBy != null && page.createdBy !== filter.createdBy) continue
      if (filter.parentId != null && page.parentId !== filter.parentId) continue
      if (filter.since != null && page.updatedAt < filter.since) continue
      const inTitle = page.title.toLowerCase().includes(needle)
      if (inTitle) titles.push({ pageId, title: page.title, inTitle: true })
      else if ((actorId === null || actorId === 'owner' ? text : this.readFor(pageId, actorId,
        null).text ?? '').toLowerCase().includes(needle)) bodies.push({ pageId, title: page.title, inTitle: false })
    }
    return [...titles, ...bodies]
  }

  /**
   * Record where a member is looking.
   * @param spaceId - space id.
   * @param principalId - member id.
   * @param pageId - open page.
   * @param unit - selection unit.
   * @param anchor - selection text.
   * @returns after the cursor is stored.
   */
  async setCursor(spaceId: string, principalId: string, pageId: string, unit: string, anchor: string): Promise<void> {
    await this.requireCursors().put(`${principalId}\0${pageId}`, {
      spaceId, principalId, pageId, unit, anchor, updatedAt: new Date().toISOString(),
    })
    this.changed(spaceId, 'cursor')
  }

  /**
   * Record an explicit human page navigation without changing page metadata or revisions.
   * @param spaceId - containing space.
   * @param pageId - visited page.
   * @param principalId - viewer whose current permission allows the visit.
   */
  async recordVisit(spaceId: string, pageId: string, principalId: string): Promise<void> {
    const key = `${spaceId}\0${principalId}\0${pageId}`
    await this.exclusive(`visit:${key}`, async () => {
      const page = this.requirePage(pageId)
      if (page.spaceId !== spaceId || page.lifecycle !== 'active'
        || this.resolveReadableRevision(pageId, principalId) === undefined) {
        throw new SpaceStateError('page/forbidden', 'the visited page is unavailable')
      }
      await this.requirePageVisits().put(key, { spaceId, pageId, principalId, visitedAt: new Date().toISOString() })
      this.ctx.emit('space/changed', { spaceId, reason: 'page-visited' })
    })
  }

  /**
   * Cursors in one space.
   * @param spaceId - space id.
   * @returns stored cursors.
   */
  listCursors(spaceId: string): Stored<CursorRecord>[] {
    return this.rows(this.requireCursors(), cursor => cursor.spaceId === spaceId)
  }

  /**
   * Run an agent when a database property changes.
   * @param spaceId - space id.
   * @param databasePageId - page owning the database or page-local property definition.
   * @param propertyId - watched property.
   * @param agentId - agent to mention.
   * @param authorizedBy - principal whose current permissions authorize each execution.
   * @returns the trigger id.
   */
  async addTrigger(spaceId: string, databasePageId: string, propertyId: string, agentId: string,
    authorizedBy: string = 'owner'): Promise<string> {
    return this.exclusive('properties', async () => {
      const page = this.requirePage(databasePageId)
      const properties = [
        ...(this.requireDatabases().get(databasePageId)?.properties ?? []),
        ...(this.requirePageMeta().get(databasePageId)?.properties ?? []),
      ]
      const agent = this.requireAgent(agentId)
      if (page.spaceId !== spaceId || agent.spaceId !== spaceId
        || !properties.some(property => property.id === propertyId)) {
        throw new SpaceStateError('page/not-found', 'automation requires a property and agent in this database space')
      }
      this.assertPageAction(databasePageId, authorizedBy, 'write')
      if (page.lifecycle !== 'active') throw new SpaceStateError('page/forbidden', 'automation requires an active schema owner')
      const existing = this.rows(this.requireTriggers(), trigger => trigger.databasePageId === databasePageId
        && trigger.propertyId === propertyId && trigger.agentId === agentId && trigger.authorizedBy === authorizedBy)[0]
      const id = existing?.id ?? randomUUID()
      await this.requireTriggers().put(id, { spaceId, databasePageId, propertyId, agentId, authorizedBy })
      this.changed(spaceId, 'property-trigger')
      return id
    })
  }

  /**
   * Check reports for one run.
   * @param runId - run id.
   * @returns reports, oldest first.
   */
  listChecks(runId: string): Stored<CheckReportRecord>[] {
    return this.rows(this.requireCheckReports(), report => report.runId === runId)
  }

  /**
   * Receipts written for one space, oldest first.
   * @param spaceId - space id.
   * @returns stored receipts.
   */
  listReceipts(spaceId: string): Stored<ReceiptRecord>[] {
    return this.rows(this.requireReceipts(), receipt => receipt.spaceId === spaceId)
      .toSorted((left, right) => left.createdAt.localeCompare(right.createdAt))
  }

  /**
   * Add a person who can sign in. The first owner can be created by the host.
   * Space owners can grant any role. Admins can issue email invitations for members and guests.
   * @param spaceId - space id.
   * @param actorId - inviting principal, or null for the host.
   * @param name - display name for email accounts or login name for legacy accounts.
   * @param role - assigned Space role.
   * @param password - initial password. Email invitations require a replacement before sign-in.
   * @param email - optional address used to sign in without sending mail.
   * @returns the stored login information without its password.
   */
  async inviteMember(
    spaceId: string,
    actorId: string | null,
    name: string,
    role: CredentialRecord['role'],
    password: string = '',
    email?: string,
  ): Promise<Pick<CredentialRecord, 'spaceId' | 'principalId' | 'name' | 'role' | 'email' | 'inviteToken'> & { id: string }> {
    return this.exclusive(`credentials:${spaceId}`, async () => {
      this.requireSpace(spaceId)
      const trimmedEmail = email?.trim().toLowerCase()
      const address = trimmedEmail === undefined || trimmedEmail === '' ? undefined : trimmedEmail
      const passwordless = password === ''
      if (address !== undefined && (address.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(address))) {
        throw new SpaceStateError('not-member', 'Enter a valid email address.')
      }
      if (!passwordless && address === undefined && password.length < 4) throw new Error('password must be at least 4 characters')
      if (!passwordless && address !== undefined && (password.length < 8 || password.length > 128)) {
        throw new SpaceStateError('not-member', 'Choose a password of 8 to 128 characters.')
      }
      const credentials = [...this.requireCredentials().entries()].flatMap(([, row]) => row.spaceId === spaceId ? [row] : [])
      if (address !== undefined && credentials.some(row => address === (row.email ?? row.name.toLowerCase()))) {
        throw new SpaceStateError('not-member', 'A login with this name or email already exists in the Space.')
      }
      if (!passwordless && address === undefined && credentials.some(row => row.email === undefined && name === row.name)) {
        throw new SpaceStateError('not-member', 'A login with this name or email already exists in the Space.')
      }
      const principalId = randomUUID()
      const salt = randomBytes(16).toString('hex')
      const effectiveSecret = passwordless ? randomBytes(24).toString('base64url') : password
      const passwordHash = this.passwordHash(effectiveSecret, salt)
      const isTokenInvitation = passwordless || address !== undefined
      const inviteToken = isTokenInvitation ? randomBytes(12).toString('base64url') : undefined
      const at = new Date().toISOString()
      const displayName = (name.trim() || address?.slice(0, address.indexOf('@')) || 'Invited Member').slice(0, 40)
      const record: CredentialRecord = {
        spaceId, principalId, name: displayName, role, salt,
        ...(address === undefined ? {} : { email: address }),
        ...(inviteToken === undefined ? {} : { inviteToken }),
        passwordHash: isTokenInvitation ? invitationHashPrefix + passwordHash : passwordHash,
      }
      await this.ready(this.domain).transaction((tx) => {
        const inviter = this.roleOf(spaceId, actorId)
        if (inviter !== 'owner' && (!isTokenInvitation || inviter !== 'admin' || role === 'owner' || role === 'admin')) {
          throw new SpaceStateError('forbidden', 'This member cannot invite to the requested role.')
        }
        tx.table('principals').put(principalId, { kind: 'local-user', displayName, accountId: null, createdAt: at })
        tx.table('members').put(`${spaceId}\0${principalId}`, { spaceId, principalId, role, status: 'active',
          responsibility: '', roleDescription: '', collaboratorIds: [], addedAt: at, addedBy: actorId, removedAt: null })
        tx.table('credentials').put(principalId, record)
      })
      this.changed(spaceId, 'member')
      await this.note(spaceId, 'invite', actorId ?? 'owner', 'succeeded', [{
        targetId: principalId, result: 'written', message: displayName,
        // Name-only legacy invites retained a receipt without an activity row.
        ...(!isTokenInvitation ? { logActivity: false } : {}),
      }])
      return {
        id: principalId, spaceId, principalId, name: displayName, role,
        ...(address === undefined ? {} : { email: address }),
        ...(inviteToken === undefined ? {} : { inviteToken }),
      }
    })
  }

  /**
   * Extract a raw invitation token from a bare code, `#/join/<token>` URL, or `orsus://join/<token>` URI.
   * @param raw - user-pasted invite link or token.
   * @returns normalized token string, or empty string when blank.
   */
  private parseInviteToken(raw: string): string {
    const trimmed = raw.trim()
    if (trimmed === '') return ''
    const match = /(?:orsus:\/\/join\/|#\/join\/|\/join\/)([A-Za-z0-9_-]{6,128})/u.exec(trimmed)
    return match?.[1] ?? trimmed
  }

  /**
   * Look up an active pending invitation by its shareable invite token or link.
   * @param tokenOrLink - invite token, code, `#/join/<token>` URL, or `orsus://join/<token>` URI.
   * @returns invitation summary, or undefined when not found, expired, or already accepted.
   */
  lookupInvitationByToken(tokenOrLink: string): {
    readonly spaceId: string
    readonly spaceTitle: string
    readonly email?: string
    readonly role: CredentialRecord['role']
    readonly inviteToken: string
  } | undefined {
    const token = this.parseInviteToken(tokenOrLink)
    if (token === '') return undefined
    const hit = [...this.requireCredentials().entries()].find(([, credential]) => {
      if (credential.inviteToken !== token) return false
      if (!credential.passwordHash.startsWith(invitationHashPrefix)) return false
      const space = this.getSpace(credential.spaceId)
      if (space === undefined || space.deleted || space.archived || space.lifecycle !== 'active') return false
      return this.requireMembers().get(`${credential.spaceId}\0${credential.principalId}`)?.status === 'active'
    })
    if (hit === undefined) return undefined
    const credential = hit[1]
    const space = this.getSpace(credential.spaceId)
    if (space === undefined) return undefined
    return {
      spaceId: credential.spaceId,
      spaceTitle: space.title,
      ...(credential.email === undefined ? {} : { email: credential.email }),
      role: credential.role,
      inviteToken: token,
    }
  }

  /**
   * Accept an active invitation by link or token for a verified account identity.
   * @param tokenOrLink - invite token, code, `#/join/<token>` URL, or `orsus://join/<token>` URI.
   * @param identity - verified account identity joining the Space.
   * @returns the joined Space id, canonical principal id, and assigned role.
   */
  async acceptInvitationByToken(
    tokenOrLink: string,
    identity: AccountSpaceOwnerIdentity,
  ): Promise<{ readonly spaceId: string; readonly principalId: string; readonly role: MemberRecord['role'] }> {
    const token = this.parseInviteToken(tokenOrLink)
    if (token === '') throw new SpaceStateError('not-member', 'Enter a valid invite link or code.')
    return this.exclusive('account-space', async () => {
      const hit = [...this.requireCredentials().entries()].find(([, credential]) => {
        if (credential.inviteToken !== token) return false
        if (!credential.passwordHash.startsWith(invitationHashPrefix)) return false
        const space = this.getSpace(credential.spaceId)
        return space !== undefined && !space.deleted && !space.archived && space.lifecycle === 'active'
      })
      if (hit === undefined) {
        throw new SpaceStateError('not-member', 'This invitation link is invalid or has already been used.')
      }
      const [credentialKey, credential] = hit
      const { spaceId } = credential
      const placeholderKey = `${spaceId}\0${credential.principalId}`
      const placeholderMember = this.requireMembers().get(placeholderKey)
      if (placeholderMember?.status !== 'active') {
        throw new SpaceStateError('not-member', 'This invitation link is no longer active.')
      }
      const principalId = accountOwnerPrincipalId(identity.userId)
      await this.upsertAccountPrincipal(principalId, identity)
      const roleRank: Readonly<Record<MemberRecord['role'], number>> = { guest: 0, member: 1, admin: 2, owner: 3 }
      const accountMemberKey = `${spaceId}\0${principalId}`
      const existingAccountMember = this.requireMembers().get(accountMemberKey)
      const effectiveRole = existingAccountMember?.status === 'active'
        && roleRank[existingAccountMember.role] > roleRank[credential.role]
        ? existingAccountMember.role
        : credential.role
      const at = new Date().toISOString()
      await this.ready(this.domain).transaction((tx) => {
        tx.table('members').put(accountMemberKey, {
          spaceId,
          principalId,
          role: effectiveRole,
          status: 'active',
          responsibility: existingAccountMember?.responsibility || placeholderMember.responsibility || '',
          roleDescription: existingAccountMember?.roleDescription || placeholderMember.roleDescription || '',
          collaboratorIds: existingAccountMember?.collaboratorIds.length
            ? existingAccountMember.collaboratorIds
            : placeholderMember.collaboratorIds,
          addedAt: existingAccountMember?.addedAt || placeholderMember.addedAt || at,
          addedBy: existingAccountMember?.addedBy ?? placeholderMember.addedBy ?? null,
          removedAt: null,
        })
        if (credential.principalId !== principalId) {
          tx.table('members').delete(placeholderKey)
          tx.table('principals').delete(credential.principalId)
        }
        // Invalidate the one-time invite token immediately so zero duplicate pending rows remain.
        tx.table('credentials').delete(credentialKey)
      })
      await this.absorbSyntheticPrincipalsLocked(spaceId, principalId, [credential.principalId])
      this.changed(spaceId, 'member')
      return { spaceId, principalId, role: effectiveRole }
    })
  }

  /**
   * Verify an active email invitation without issuing any Space authority.
   * @param spaceId - Space holding the invitation.
   * @param email - invited address.
   * @param password - temporary password.
   */
  verifyInvitation(spaceId: string, email: string, password: string): void {
    const credential = this.credentialForLogin(spaceId, email)
    if (password.length < 8 || password.length > 128 || credential?.email === undefined
      || !credential.passwordHash.startsWith(invitationHashPrefix)
      || !this.passwordMatches(password, credential.salt, credential.passwordHash.slice(invitationHashPrefix.length))) {
      throw new SpaceStateError('not-member', 'The email or temporary password does not match an active invitation.')
    }
  }

  /**
   * Whether an active member who was invited by email has replaced the temporary password.
   * @param spaceId - Space the member belongs to.
   * @param principalId - invited member.
   * @returns false while the temporary password is still valid, and for members without an email invitation.
   */
  hasAcceptedInvitation(spaceId: string, principalId: string): boolean {
    const credential = this.requireCredentials().get(principalId)
    return credential?.spaceId === spaceId && credential.email !== undefined && !credential.passwordHash.startsWith(invitationHashPrefix)
      && this.requireMembers().get(`${spaceId}\0${principalId}`)?.status === 'active'
  }

  /**
   * Sign in with an existing password or replace a verified temporary password before signing in.
   * @param spaceId - space id.
   * @param name - credential name or invited email address.
   * @param password - current password.
   * @param replacement - optional permanent password for an email invitation.
   * @returns a token that later calls can pass as the actor.
   */
  async login(spaceId: string, name: string, password: string, replacement?: string): Promise<{
    token: string
    principalId: string
    role: CredentialRecord['role']
    name: string
  }> {
    return this.exclusive(`credentials:${spaceId}`, async () => {
      const credential = this.credentialForLogin(spaceId, name)
      if (credential === undefined) throw new SpaceStateError('not-member', 'The login or password does not match an active member.')
      const temporary = credential.passwordHash.startsWith(invitationHashPrefix)
      const hash = temporary ? credential.passwordHash.slice(invitationHashPrefix.length) : credential.passwordHash
      if (!this.passwordMatches(password, credential.salt, hash)) {
        await this.note(spaceId, 'login', credential.principalId, 'denied', [
          { targetId: credential.principalId, result: 'denied', message: 'password' },
        ])
        throw new SpaceStateError('not-member', 'The login or password does not match an active member.')
      }
      if (temporary) {
        if (replacement === undefined || replacement.length < 8 || replacement.length > 128 || replacement === password) {
          throw new SpaceStateError('not-member', 'Choose a different password of at least eight characters.')
        }
        const salt = randomBytes(16).toString('hex')
        const passwordHash = this.passwordHash(replacement, salt)
        await this.ready(this.domain).transaction((tx) => {
          const stored = tx.table('credentials').get(credential.principalId)
          const member = tx.table('members').get(`${spaceId}\0${credential.principalId}`)
          if (stored?.passwordHash !== credential.passwordHash || member?.status !== 'active') {
            throw new SpaceStateError('not-member', 'The invitation changed. Ask your Space administrator.')
          }
          tx.table('credentials').put(credential.principalId, { ...stored, salt, passwordHash })
        })
        this.changed(spaceId, 'member')
      } else if (replacement !== undefined) {
        throw new SpaceStateError('not-member', 'The invitation has already been accepted. Sign in with your current password.')
      }
      const signedInName = credential.email === undefined ? credential.name
        : this.requirePrincipals().get(credential.principalId)?.displayName ?? credential.name
      return this.issueLogin(spaceId, credential.principalId, credential.role, signedInName)
    })
  }

  private credentialForLogin(spaceId: string, login: string): CredentialRecord | undefined {
    const email = login.trim().toLowerCase()
    return [...this.requireCredentials().entries()].find(([, credential]) => credential.spaceId === spaceId
      && (credential.email !== undefined ? credential.email === email : credential.name === login)
      && this.requireMembers().get(`${spaceId}\0${credential.principalId}`)?.status === 'active')?.[1]
  }

  private async issueLogin(spaceId: string, principalId: string, role: CredentialRecord['role'],
    name: string): Promise<{ token: string; principalId: string; role: CredentialRecord['role']; name: string }> {
    const token = randomUUID()
    const createdAt = new Date().toISOString()
    await this.requireLogins().put(this.tokenHash(token), {
      spaceId, principalId, tokenHash: this.tokenHash(token), createdAt,
      expiresAt: new Date(Date.now() + 12 * 60 * 60 * 1000).toISOString(),
    })
    await this.note(spaceId, 'login', principalId, 'succeeded', [{ targetId: principalId, result: 'written', message: 'signed in' }])
    return { token, principalId, role, name }
  }

  /**
   * Resolve a login token while its membership remains active.
   * @param token - token returned by {@link login}.
   * @returns the member, or undefined.
   */
  whoami(token: string): { spaceId: string; principalId: string; role: CredentialRecord['role']; name: string } | undefined {
    const login = this.requireLogins().get(this.tokenHash(token))
    if (login === undefined) return undefined
    const expiry = loginExpiry(login)
    if (Number.isFinite(expiry) && expiry <= Date.now()) return undefined
    const credential = this.requireCredentials().get(login.principalId)
    const membership = this.requireMembers().get(`${login.spaceId}\0${login.principalId}`)
    if (credential === undefined || membership?.status !== 'active') return undefined
    return { spaceId: credential.spaceId, principalId: credential.principalId, role: credential.role, name: credential.name }
  }

  /**
   * Resolve an existing sign-in for a Host-managed peer without retaining the raw token.
   * @param token - token returned by {@link login}.
   * @returns the original expiry and a verifier, or undefined for an invalid login or inactive human membership.
   */
  [resolvePeerLogin](token: string): SpacePeerLogin | undefined {
    return this.peerLoginFromHash(this.tokenHash(token))
  }

  private peerLoginFromHash(hash: string): SpacePeerLogin | undefined {
    const identity = this.readPeerLogin(hash)
    if (identity === undefined) return undefined
    const memberKey = `${identity.spaceId}\0${identity.principalId}`
    const revocation = this.memberRevocations.get(memberKey)
    return {
      ...identity,
      isCurrent: () => {
        if (this.memberRevocations.get(memberKey) !== revocation) return false
        const current = this.readPeerLogin(hash)
        return current?.spaceId === identity.spaceId && current.principalId === identity.principalId
          && current.expiresAt === identity.expiresAt
      },
    }
  }

  private readPeerLogin(hash: string): Omit<SpacePeerLogin, 'isCurrent'> | undefined {
    const login = this.requireLogins().get(hash)
    if (login === undefined || login.tokenHash !== hash) return undefined
    const { spaceId, principalId } = login
    const expiresAt = loginExpiry(login)
    if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) return undefined
    const credential = this.requireCredentials().get(principalId)
    if (credential?.spaceId !== spaceId || credential.principalId !== principalId) return undefined
    const principal = this.requirePrincipals().get(principalId)
    if (principal?.kind !== 'local-user' && principal?.kind !== 'account') return undefined
    const membership = this.requireMembers().get(`${spaceId}\0${principalId}`)
    if (membership?.status !== 'active' || membership.spaceId !== spaceId || membership.principalId !== principalId) return undefined
    return { spaceId, principalId, expiresAt }
  }

  /**
   * Refuse viewers. A null actor is the host owner.
   * @param spaceId - space id.
   * @param actorId - principal id, or null.
   */
  requireEditor(spaceId: string, actorId: string | null): void {
    const role = this.roleOf(spaceId, actorId)
    if (role === 'guest') throw new SpaceStateError('forbidden', 'a guest cannot change this space')
  }

  /**
   * Confirm an existing record's content and start its first or next task attempt.
   * The first request writes only a preview; confirmation retains the page identity, parent, body, and properties.
   * Failed preparation removes its unstarted run and restores the record; retry requires a fresh preview.
   * Recovery failures retain a partial receipt and report both failures.
   * @param input - record, authorizer, loaded head, confirmed preset, and optional prior preview.
   * @param options - trusted Host options; a Remote request never supplies them.
   * @returns a preview or the held run together with its immutable execution inputs.
   */
  async prepareRecordRun(input: {
    pageId: string
    actorId: string
    expectedHeadId: string
    previewId: string | null
    executionRootPageId?: string | null
    toolPreset: string
    command?: { mountId: string; command: string } | null
    instruction: string
    inputPageIds: readonly string[]
    sessionId: string | null
    pinRanges?: readonly { pageId: string; start: number; end: number; unit: string; blockId?: string; expectedRevisionId?: string }[]
  }, options: RunAdmissionOptions = {}): Promise<RecordRunPreparation> {
    return this.exclusive('run-state', () => this.exclusive('tree', () => this.exclusive(`page:${input.pageId}`,
      () => this.exclusive('properties', async () => {
        const page = this.requirePage(input.pageId)
        const completed: ReceiptRecord['items'][number][] = []
        const originalAgreement = this.requireTaskMeta().get(input.pageId)
        let preparing = false
        try {
          this.requireEditor(page.spaceId, input.actorId)
          this.assertPageAction(input.pageId, input.actorId, 'write')
          this.assertPageAction(input.pageId, input.actorId, 'read')
          if (page.lifecycle !== 'active' || page.bodyKind !== 'prose' || (page.kind !== 'content' && page.kind !== 'task')) {
            throw new SpaceStateError('page/forbidden', 'only an active prose record can be executed')
          }
          if (page.headRevisionId !== input.expectedHeadId) {
            throw new SpaceRevisionConflictError(input.pageId, input.expectedHeadId, page.headRevisionId)
          }
          if (this.openRun(input.pageId) !== undefined) throw new SpaceStateError('active-run', 'the record already has an open run')
          if (page.kind === 'task' && page.status !== 'draft' && page.status !== 'queued' && page.status !== 'rework') {
            throw new SpaceStateError('illegal-transition', 'the task must be prepared for another attempt before execution')
          }
          if (page.assigneeAgentId === null) throw new SpaceStateError('page/forbidden', 'select a responsible AI member before execution')
          const listed = this.directoryAgent(page.spaceId, page.assigneeAgentId)
          let owner: RecordExecutionSnapshot['owner']
          let ownerPageId: string
          if (listed === undefined) {
            const member = this.requireAgent(page.assigneeAgentId)
            this.assertPageAction(member.pageId, input.actorId, 'read')
            if (member.spaceId !== page.spaceId || member.status !== 'active' || !member.mayOwnTasks) {
              throw new SpaceStateError('page/forbidden', 'the responsible AI member cannot execute this record')
            }
            if (input.toolPreset !== member.toolPreset) throw new SpaceStateError('page/revision-conflict', 'the member permissions changed')
            owner = { id: page.assigneeAgentId, name: member.name, instructions: member.instructions,
              instructionsRevision: member.instructionsRevision, modelId: member.modelId, toolPreset: member.toolPreset }
            ownerPageId = member.pageId
          } else {
            if (options.personStartsDirectoryRun !== true) throw new SpaceStateError('page/forbidden', DIRECTORY_AGENT_RUN_REFUSAL)
            this.assertDirectoryRunStart(listed, input.actorId)
            this.assertDirectoryRunRequest({ sessionId: input.sessionId, command: input.command,
              executionRootPageId: input.executionRootPageId })
            // The owner supplies its model and instructions to the run's Session itself, so the snapshot records neither.
            owner = { id: listed.id, name: listed.name, instructions: '', instructionsRevision: 0, modelId: '',
              toolPreset: input.toolPreset }
            ownerPageId = listed.pageId
          }
          const command = input.command ?? null
          if (command !== null) {
            const mount = this.requireMounts().get(command.mountId)
            if (mount === undefined || mount.spaceId !== page.spaceId || mount.status !== 'active' || command.command.trim() === '') {
              throw new SpaceStateError('page/forbidden', 'select an active project and an explicit command')
            }
          }
          const executionRootPageId = input.executionRootPageId ?? null
          if (executionRootPageId !== null) this.assertExecutionRoot(page.spaceId, executionRootPageId, input.actorId)
          const executionRoot = executionRootPageId === null ? null
            : { pageId: executionRootPageId, title: this.requirePage(executionRootPageId).title }
          const objective = input.instruction.trim()
          if (objective === '') throw new SpaceStateError('page/forbidden', 'write explicit task instructions before execution')
          const inputs = [...new Set(input.inputPageIds)].map((pageId) => {
            const source = this.requirePage(pageId)
            const revision = this.resolveReadableRevision(pageId, input.actorId)
            if (source.lifecycle !== 'active' || revision === undefined) {
              throw new SpaceStateError('page/forbidden', 'a selected task input is unavailable')
            }
            return { pageId, revisionId: revision.id, title: source.title, mediaType: revision.mediaType }
          })
          for (const range of input.pinRanges ?? []) {
            const source = inputs.find(item => item.pageId === range.pageId)
            if (source === undefined || !Number.isInteger(range.start)
              || !Number.isInteger(range.end) || range.start < 0 || range.end < range.start
              || !['char', 'line', 'block'].includes(range.unit) || (range.unit === 'block' && range.blockId === undefined)) {
              throw new SpaceStateError('page/forbidden', 'selection ranges must belong to explicit task inputs')
            }
            const currentHead = this.requirePage(range.pageId).headRevisionId
            if (range.expectedRevisionId !== undefined && currentHead !== range.expectedRevisionId) {
              throw new SpaceRevisionConflictError(range.pageId, range.expectedRevisionId, currentHead)
            }
            const revision = this.requireRevision(source.revisionId)
            if (range.unit === 'block' && (range.blockId === undefined || !this.hasTextBlock(revision.blocks, range.blockId))) {
              throw new SpaceStateError('page/forbidden', 'the selected block is absent from the confirmed input')
            }
          }
          if (input.sessionId !== null) this.assertTaskSession(input.sessionId, page.assigneeAgentId, input.actorId)
          const includesRecord = input.inputPageIds.includes(input.pageId)
          const body = includesRecord ? this.requireRevision(page.headRevisionId).text ?? '' : ''
          const agreement = this.requireTaskMeta().get(input.pageId)
          const definitions = includesRecord ? this.pagePropertyDefinitions(input.pageId) : []
          const execution: RecordExecutionSnapshot = {
            pageId: input.pageId, revisionId: page.headRevisionId, title: page.title, body, objective,
            inputs, command, sessionId: input.sessionId, executionRootPageId,
            acceptanceCriteria: agreement?.acceptanceCriteria ?? '', toolPreset: input.toolPreset,
            properties: definitions.map(property => ({ id: property.id, name: property.name, type: property.type,
              text: this.requirePropertyValues().get(`${input.pageId}\0${property.id}`)?.text ?? null })),
            owner,
          }
          const pageAccess = listed === undefined ? undefined
            : this.directoryRunPages(input.pageId, inputs.map(source => source.pageId), input.actorId)
          const review: RecordRunReview = { title: execution.title, agentId: owner.id, agentName: owner.name,
            instruction: execution.objective, inputs, command, sessionId: input.sessionId, executionRoot,
            ...(pageAccess === undefined ? {} : { pageAccess }) }
          const previewId = await this.consumeConfirm(page.spaceId, 'run', input.actorId, input.pageId, input.previewId, {
            targetSpaceId: null, parentId: page.parentId, granteePrincipalId: page.assigneeAgentId, actions: [], expiresAt: null,
            payload: { page: { ...page, project: projectForConfirmation(page.project) }, execution,
              // A changed output destination changes what a directory agent may write, so it voids the preview.
              ...(pageAccess === undefined ? {} : { pageAccess }),
              agreement: agreement === undefined ? null : { ...agreement,
                candidateId: agreement.candidateId ?? null, handoffReceipts: agreement.handoffReceipts ?? null,
                acceptedDecisionId: agreement.acceptedDecisionId ?? null, deliveryBaselineId: agreement.deliveryBaselineId ?? null,
                verificationCaseId: agreement.verificationCaseId ?? null,
                verificationFor: agreement.verificationFor ?? null,
                failedChecks: agreement.failedChecks.map<Record<string, string>>(({ code, message, sourceTaskId }) =>
                  sourceTaskId === undefined ? { code, message } : { code, message, sourceTaskId }) },
              pinRanges: [...(input.pinRanges ?? [])],
              propertyRevision: this.requirePageMeta().get(input.pageId)?.propertyRevision ?? 0,
              databaseRevision: page.parentId === null ? null : this.requireDatabases().get(page.parentId)?.revision ?? null },
          })
          if (previewId !== null) return { previewId, run: null, workSet: null, execution: null, review }
          this.assertPageAction(input.pageId, input.actorId, 'write')
          this.assertPageAction(input.pageId, input.actorId, 'read')
          this.assertPageAction(ownerPageId, input.actorId, 'read')
          const nextAgreement = { ...(agreement ?? this.emptyTask()), objective,
            ownerPrincipalId: page.assigneeAgentId, revision: (agreement?.revision ?? 0) + 1 }
          preparing = true
          await this.requireTaskMeta().put(input.pageId, nextAgreement)
          await this.requirePages().put(input.pageId, { ...page, kind: 'task', status: 'queued', weight: page.weight ?? 1,
            updatedAt: new Date().toISOString() })
          completed.push({ targetId: input.pageId, result: 'written', message: 'record prepared for execution',
            status: 'succeeded', errorCode: null })
          const started = await this.startRunRecord({ taskPageId: input.pageId, ownerPrincipalId: page.assigneeAgentId,
            actorId: input.actorId, readablePageIds: inputs.map(source => source.pageId), toolPreset: input.toolPreset,
            instruction: JSON.stringify(execution), pinRanges: input.pinRanges ?? [], hold: true }, execution, options)
          this.changed(page.spaceId, 'record-execution-prepared')
          return { previewId: null, ...started, execution, review }
        } catch (error) {
          if (preparing && this.openRun(input.pageId) === undefined) {
            try {
              await this.requirePages().put(input.pageId, page)
              if (originalAgreement === undefined) await this.requireTaskMeta().delete(input.pageId)
              else await this.requireTaskMeta().put(input.pageId, originalAgreement)
              completed.push({ targetId: input.pageId, result: 'written', message: 'original record restored; a new confirmation is required',
                status: 'succeeded', errorCode: null })
            } catch (recoveryError) {
              const failure = new AggregateError([error, recoveryError], 'record execution failed and its preparation could not be restored')
              await this.recordOperationFailure(page.spaceId, 'run', input.actorId, input.pageId, failure, completed, [], input.previewId)
              throw failure
            }
          }
          await this.recordOperationFailure(page.spaceId, 'run', input.actorId, input.pageId, error, completed, [], input.previewId)
          throw error
        }
      }))))
  }

  /**
   * Read the immutable member and record inputs confirmed for a run.
   * @param runId - persisted run identity.
   * @returns the confirmed snapshot, or null for an ordinary task run.
   */
  getRecordRunExecution(runId: string): RecordExecutionSnapshot | null {
    return this.requireRun(runId).executionSnapshot
  }

  /**
   * Read explicit task output destinations without granting access to them.
   * Revision-pinned or anchored output references remain evidence only.
   * @param taskPageId - task whose primary output and whole-page head references declare destinations.
   * @param actorId - current reader of the task and every destination.
   * @returns distinct active destination page identities in this space.
   */
  taskOutputPageIds(taskPageId: string, actorId: string): string[] {
    const task = this.requirePage(taskPageId)
    this.assertPageAction(taskPageId, actorId, 'read')
    if (task.kind !== 'task') throw new SpaceStateError('not-a-task', 'output destinations require a task')
    const ids = this.declaredTaskOutputPageIds(taskPageId)
    for (const id of ids) {
      const target = this.requirePage(id)
      if (target.spaceId !== task.spaceId || target.lifecycle !== 'active') {
        throw new SpaceStateError('page/forbidden', 'a declared output destination is unavailable in this space')
      }
      this.assertPageAction(id, actorId, 'read')
    }
    return ids
  }

  private declaredTaskOutputPageIds(taskPageId: string): string[] {
    const primary = this.requireTaskMeta().get(taskPageId)?.outputPageId
    return [...new Set([...(primary == null ? [] : [primary]),
      ...this.rows(this.requireReferences(), ref => ref.fromPageId === taskPageId && ref.kind === 'output'
        && ref.pin === 'head' && ref.anchor === null).map(ref => ref.toPageId)])]
  }

  /**
   * Start a task attempt and bind its first work set.
   * @param input - task, owner, and the pages this attempt may read.
   * @param authorize - current delegated permission checked after waiting for the run queue.
   * @param options - trusted Host options; a Remote request never supplies them.
   * @returns the run and work set.
   */
  async startRun(input: {
    executionResource?: RunExecutionResource | null
    maxTokens?: number | null
    taskPageId: string
    ownerPrincipalId: string
    actorId?: string
    writablePageIds?: readonly string[]
    spaceReadable?: boolean
    spaceWritable?: boolean
    sessionId?: string | null
    readablePageIds: readonly string[]
    /** Explicit source revisions, including bound project pages and multiple versions; omitted inputs resolve through current ACLs. */
    inputRevisionIds?: readonly { pageId: string; revisionId: string }[]
    /** Only explicit accepted upstream contributions follow later approved output versions. */
    inputBindings?: readonly TaskEvidenceInputBinding[]
    /** Trusted project orchestration's exact context baseline; never converts anchored or resource-bound evidence. */
    projectContextPageId?: string
    /** Trusted bounded case admission; ordinary model JSON cannot supply it. */
    verificationAttemptId?: VerificationAttemptId
    toolPreset: string
    instruction?: string | null
    pinRanges?: readonly { pageId: string; start: number; end: number; unit: string; blockId?: string; expectedRevisionId?: string }[]
    /** Leave the run at `starting` until the caller attaches a session and calls {@link activateRun}. */
    hold?: boolean
  }, authorize?: () => void, options: RunAdmissionOptions = {}):
  Promise<{ run: Stored<RunRecord>; workSet: WorkSetRecord & { id: string } }> {
    return this.exclusive('run-state', () => { authorize?.(); return this.startRunRecord(input, null, options) })
  }

  private async startRunRecord(input: Parameters<SpaceRegistry['startRun']>[0],
    executionSnapshot: RecordExecutionSnapshot | null, options: RunAdmissionOptions):
  Promise<{ run: Stored<RunRecord>; workSet: WorkSetRecord & { id: string } }> {
    this.requireVerifications().assertTask(input.taskPageId, input.actorId ?? 'owner')
    this.requireVerifications().assertAdmission(input.verificationAttemptId, input.taskPageId, input.actorId ?? 'owner')
    const taskPageId = input.taskPageId
    const page = this.requirePage(taskPageId)
    if (page.kind !== 'task' || page.status === null) throw new SpaceStateError('not-a-task', 'only a task can start a run')
    if (page.lifecycle !== 'active') throw new SpaceStateError('forbidden', 'a task must be active before starting a run')
    const assigned = this.requireTaskMeta().get(taskPageId)?.ownerPrincipalId
    const assignedPerson = assigned == null ? undefined : this.getPrincipal(assigned)
    if (assigned === input.ownerPrincipalId && (assignedPerson?.kind === 'local-user' || assignedPerson?.kind === 'account')
      && page.assigneeAgentId === null && !this.rows(this.requireRuns(), run => run.taskPageId === taskPageId).length) {
      throw new SpaceStateError('forbidden', 'human assignments use manual task actions; select an AI member for native execution')
    }
    const ownerAgent = this.getAgent(input.ownerPrincipalId)
    const listed = ownerAgent === undefined ? this.directoryAgent(page.spaceId, input.ownerPrincipalId) : undefined
    // A run for an assignee without an agent record has no Space configuration or limit confining it. Only a person's
    // start of a directory agent is admitted, and its work set is then limited to the pages of this task.
    if (ownerAgent === undefined && (page.assigneeAgentId === input.ownerPrincipalId || listed !== undefined)) {
      if (listed === undefined || options.personStartsDirectoryRun !== true) {
        throw new SpaceStateError('forbidden', DIRECTORY_AGENT_RUN_REFUSAL)
      }
      if (page.assigneeAgentId !== listed.id) {
        throw new SpaceStateError('directory-run/unavailable', 'assign this task to the agent before starting its run')
      }
      this.assertDirectoryRunStart(listed, input.actorId ?? 'owner')
      this.assertDirectoryRunRequest({ sessionId: input.sessionId, command: executionSnapshot?.command,
        executionRootPageId: executionSnapshot?.executionRootPageId, spaceReadable: input.spaceReadable,
        spaceWritable: input.spaceWritable, executionResource: input.executionResource,
        writablePageIds: input.writablePageIds, projectContextPageId: input.projectContextPageId,
        inputRevisionIds: input.inputRevisionIds, inputBindings: input.inputBindings,
        verificationAttemptId: input.verificationAttemptId })
      if (executionSnapshot === null && input.readablePageIds.some(id => id !== taskPageId)) {
        throw new SpaceStateError('directory-run/widening',
          'input pages for this agent must be confirmed in the run preview; start the run from the task')
      }
    }
    if (ownerAgent !== undefined && (ownerAgent.status === 'paused' || ownerAgent.status === 'archived')) {
      throw new SpaceStateError('forbidden', 'a paused or archived agent cannot start a run')
    }
    const actorId = input.actorId ?? 'owner'
    this.requireEditor(page.spaceId, actorId)
    let resource = input.executionResource ?? null
    if (resource !== null) {
      const projectId = resource.projectId
      const bindingId = resource.bindingId
      const project = this.requirePage(projectId)
      this.assertPageAction(projectId, actorId, 'read')
      if (project.spaceId !== page.spaceId || project.lifecycle !== 'active' || project.organizationRole !== 'project'
        || project.project?.status === 'archived') throw new SpaceStateError('page/forbidden', 'the execution project is unavailable')
      if (!this.taskRelations(taskPageId, actorId).projectIds.includes(projectId)) {
        throw new SpaceStateError('page/forbidden', 'the execution project is not associated with this task')
      }
      const binding = project.project?.resourceRefs.find(item => item.id === bindingId)
      const logical = bindingId === projectId
      if (!logical && binding === undefined) throw new SpaceStateError('page/forbidden', 'the selected execution binding is unavailable')
      const resourceRef = logical || binding === undefined ? null
        : { type: binding.type, objectId: binding.objectId, version: binding.version }
      if (resource.resourceRef !== undefined && !isDeepStrictEqual(resource.resourceRef, resourceRef)) {
        throw new SpaceStateError('page/revision-conflict', 'the selected execution resource identity changed')
      }
      if (!logical && binding?.type === 'mount') {
        const mount = this.authorizeProject(page.spaceId, resource.mountId, actorId)
        if (resource.mountId !== binding.objectId || mount.id !== resource.mountId
          || mount.directoryWorkspaceId !== resource.workspaceId) throw new SpaceStateError('page/forbidden', 'the execution mount does not match its binding')
      } else if (resource.mountId !== null || resource.workspaceId !== null) {
        throw new SpaceStateError('page/forbidden', 'a logical or provider-owned binding cannot authorize a filesystem workspace')
      }
      if (!logical && binding?.type === 'page') {
        this.assertPageAction(binding.objectId, actorId, 'read')
        const source = this.requirePage(binding.objectId)
        if (source.spaceId !== page.spaceId || source.lifecycle !== 'active') throw new SpaceStateError('page/forbidden', 'the bound page is unavailable')
      }
      resource = { ...resource, resourceRef }
      if (ownerAgent !== undefined && ((input.spaceReadable === true && ownerAgent.readableScope !== 'space')
        || (input.spaceWritable === true && ownerAgent.writableScope !== 'space'))) {
        throw new SpaceStateError('page/forbidden', 'the requested execution scope exceeds the selected agent scope')
      }
    }
    if (input.projectContextPageId !== undefined && input.projectContextPageId !== resource?.projectId) {
      throw new SpaceStateError('page/forbidden', 'the execution context must match the bound project')
    }
    if (ownerAgent !== undefined && (ownerAgent.spaceId !== page.spaceId || !ownerAgent.mayOwnTasks)) {
      throw new SpaceStateError('forbidden', 'this agent cannot own a task in this space')
    }
    if (this.getPrincipal(actorId)?.kind === 'agent' && ! this.requireSpace(page.spaceId).settings.agentMayStartRuns) {
      throw new SpaceStateError('forbidden', 'agents cannot start runs in this space')
    }
    if (input.sessionId != null) {
      if (ownerAgent === undefined) throw new SpaceStateError('page/forbidden', 'only an AI member can continue an agent conversation')
      this.assertTaskSession(input.sessionId, input.ownerPrincipalId, actorId)
    }
    if (this.openRun(taskPageId) !== undefined) throw new SpaceStateError('active-run', 'this task already has an open run')
    if (page.status !== 'queued') throw new SpaceStateError('illegal-transition', `task is ${page.status}`)
    const blocked = this.requireWorkstreams().dependencies(page.spaceId).some((edge) => {
      if (edge.fromTaskPageId !== taskPageId) return false
      return !this.isTaskDependencySatisfied({ taskId: edge.toTaskPageId, requires: edge.requires ?? 'accepted' }, actorId)
    })
    if (blocked) {
      await this.putTaskMeta(taskPageId, { blockedReason: { code: 'dependency', message: 'dependency requirement is not satisfied',
        assigneePrincipalId: null } })
      throw new SpaceStateError('dependency', 'a dependency requirement is not satisfied')
    }
    const exactInputs = new Map<string, string[]>()
    for (const pin of input.inputRevisionIds ?? []) {
      if (!input.readablePageIds.includes(pin.pageId)) {
        throw new SpaceStateError('page/forbidden', 'exact input revisions require delegated readable pages')
      }
      const revisions = exactInputs.get(pin.pageId) ?? []
      if (!revisions.includes(pin.revisionId)) revisions.push(pin.revisionId)
      exactInputs.set(pin.pageId, revisions)
    }
    const readablePageIds = [...new Set(input.readablePageIds)]
    const pins = readablePageIds.flatMap((pageId) => {
      const currentHead = this.requirePage(pageId).headRevisionId
      const confirmed = executionSnapshot?.inputs.find(source => source.pageId === pageId)?.revisionId
      const selected = confirmed === undefined ? exactInputs.get(pageId) ?? [undefined] : [confirmed]
      for (const range of input.pinRanges?.filter(item => item.pageId === pageId) ?? []) {
        if (range.expectedRevisionId !== undefined && !selected.some(revision => (revision ?? currentHead) === range.expectedRevisionId)) {
          throw new SpaceRevisionConflictError(pageId, range.expectedRevisionId, selected[0] ?? currentHead)
        }
      }
      return selected.map((preferred) => {
        const revision = this.resolveReadableRevision(pageId, actorId, preferred)
        if (revision === undefined) throw new SpaceStateError('page/forbidden', 'a task input is unavailable')
        const range = input.pinRanges?.find(item => item.pageId === pageId && item.expectedRevisionId === revision.id)
          ?? input.pinRanges?.find(item => item.pageId === pageId && item.expectedRevisionId === undefined)
        return { pageId, revisionId: revision.id,
          ...(pageId === resource?.projectId ? { role: exactInputs.has(pageId) && input.projectContextPageId !== pageId
            || confirmed !== undefined || range !== undefined
            || resource.resourceRef?.type === 'page' && resource.resourceRef.objectId === pageId
            ? 'source' as const : 'project-context' as const } : {}),
          anchor: range === undefined ? null : { start: range.start, end: range.end, unit: range.unit,
            ...(range.blockId === undefined ? {} : { blockId: range.blockId }) } }
      })
    })
    const runId = randomUUID()
    this.requireVerifications().assertInputPins(taskPageId, pins)
    this.assertEvidenceBindings(taskPageId, page.spaceId, pins, input.inputBindings ?? [])
    const outputPageIds = this.taskOutputPageIds(taskPageId, actorId)
    const writablePageIds = [...new Set([taskPageId, ...(input.writablePageIds ?? []), ...outputPageIds])]
    for (const pageId of writablePageIds) this.assertPageAction(pageId, actorId, 'write')
    if (listed !== undefined) this.directoryRunPages(taskPageId, readablePageIds, actorId)
    try {
      const workSet = await this.bindWorkSet({
        spaceId: page.spaceId,
        authorizedBy: actorId,
        spaceReadable: input.spaceReadable ?? false, spaceWritable: input.spaceWritable ?? false,
        executionRootPageId: executionSnapshot?.executionRootPageId ?? null,
        runId,
        aiMemberId: this.getAgent(input.ownerPrincipalId) === undefined ? null : input.ownerPrincipalId,
        readablePageIds,
        writablePageIds,
        searchRootIds: readablePageIds,
        includeChildren: false,
        followReferences: false,
        toolPreset: input.toolPreset,
        maxTokens: input.maxTokens ?? null,
        instruction: input.instruction ?? null,
      })
      const attempt = [...this.requireRuns().entries()].filter(([, run]) => run.taskPageId === taskPageId).length + 1
      const now = new Date().toISOString()
      const run: RunRecord = {
        revision: 1, executionResource: resource, artifacts: [],
        executionSnapshot, submissionNote: null,
        spaceId: page.spaceId,
        taskPageId,
        ...(listed === undefined ? {} : { assigneeSource: 'directory' as const }),
        attempt,
        phase: input.hold === true ? 'starting' : 'running',
        sessionId: input.sessionId ?? null,
        ownerPrincipalId: input.ownerPrincipalId,
        planRevision: this.requireTaskMeta().get(taskPageId)?.planRevision ?? 1,
        inputPins: pins,
        ...(input.inputBindings === undefined ? {} : { inputBindings: [...input.inputBindings] }),
        outputRevisionIds: [],
        workSetRevision: workSet.revision,
        stageLabel: null,
        sessionSeqFrom: null,
        sessionSeqTo: null,
        failure: null,
        startedAt: now,
        endedAt: null,
      }
      if (input.verificationAttemptId === undefined) await this.requireRuns().put(runId, run)
      else {
        const domain = this.requireDomain()
        await domain.transaction((tx) => {
          this.requireVerifications().assertTask(taskPageId, actorId)
          this.requireVerifications().assertAdmission(input.verificationAttemptId, taskPageId, actorId)
          const slot = input.verificationAttemptId === undefined ? undefined : tx.table('verification_attempts').get(input.verificationAttemptId)
          if (slot === undefined || input.verificationAttemptId === undefined) throw new SpaceStateError('page/revision-conflict', 'The case admission is unavailable.')
          tx.table('runs').put(runId, run)
          tx.table('verification_attempts').put(input.verificationAttemptId, { ...slot, runId })
        })
      }
      await this.requireStageEvents().put(randomUUID(), { runId, phase: 'starting', at: now })
      if (input.hold !== true) {
        await this.requireStageEvents().put(randomUUID(), { runId, phase: 'running', at: now })
        await this.transitionTask(taskPageId, 'running', 'owner')
      }
      const blockedReason = this.requireTaskMeta().get(taskPageId)?.blockedReason
      await this.putTaskMeta(taskPageId, { ownerPrincipalId: input.ownerPrincipalId,
        ...(typeof blockedReason === 'object' && blockedReason?.code === 'dependency' ? { blockedReason: null } : {}),
        revision: (this.requireTaskMeta().get(taskPageId)?.revision ?? 1) + 1 })
      await this.settleAssignment(page.spaceId, taskPageId, { owner: input.ownerPrincipalId, previous: input.ownerPrincipalId })
      await this.note(page.spaceId, 'start-run', input.ownerPrincipalId, 'succeeded', [{ targetId: runId, result: 'written',
        message: 'run started' }])
      return { run: { id: runId, ...run }, workSet }
    } catch (error) {
      if (executionSnapshot !== null) {
        try {
          for (const [eventId, event] of this.requireStageEvents().entries()) {
            if (event.runId === runId) await this.requireStageEvents().delete(eventId)
          }
          await this.requireRuns().delete(runId)
          for (const [workSetId, workSet] of this.requireWorkSets().entries()) {
            if (workSet.runId === runId) await this.requireWorkSets().delete(workSetId)
          }
        } catch (recoveryError) {
          throw new AggregateError([error, recoveryError], 'record execution failed and the held run could not be removed')
        }
      }
      throw error
    }
  }

  /**
   * Move a held run from starting to running and the task with it.
   * @param runId - run id.
   * @param seqFrom - first session-log sequence for this run, or null.
   * @returns the stored run.
   */
  async activateRun(runId: string, seqFrom: number | null = null): Promise<Stored<RunRecord>> {
    return this.exclusive('run-state', async () => {
      const run = this.requireRun(runId)
      if (run.phase !== 'starting') throw new SpaceStateError('illegal-transition', 'only a starting run can activate')
      const { id, ...body } = run
      const next = { ...body, revision: body.revision + 1, phase: 'running' as const, sessionSeqFrom: seqFrom ?? body.sessionSeqFrom }
      await this.requireRuns().put(id, next)
      await this.requireStageEvents().put(randomUUID(), { runId, phase: 'running', at: new Date().toISOString() })
      const task = this.requirePage(run.taskPageId)
      if (task.status === 'queued') await this.transitionTask(run.taskPageId, 'running', 'owner')
      if (run.sessionId !== null && this.getAgent(run.ownerPrincipalId) !== undefined) {
        await this.stampAssignment(run.sessionId, run.ownerPrincipalId, seqFrom ?? 0)
      }
      return { id, ...next }
    })
  }

  /**
   * Return a failed or submitted task for another attempt, retaining its previous outputs.
   * A submitted attempt closes without acceptance and cannot be resumed or accepted afterward.
   * @param pageId - task whose current attempt needs rework.
   * @param actorId - person authorized to edit the task.
   * @param authorize - optional current delegation checked after serialization.
   * @param note - member explanation carried to the next attempt; omitted clears any earlier note.
   * @returns the task in rework.
   */
  async reworkTask(pageId: string, actorId: string, authorize?: () => void, note?: string): Promise<Stored<PageRecord>> {
    return this.exclusive('run-state', () => this.exclusive(`page:${pageId}`, async () => {
      authorize?.()
      const page = this.requirePage(pageId)
      this.assertPageAction(pageId, actorId, 'write')
      if (page.kind !== 'task' || (page.status !== 'review' && page.status !== 'failed')) {
        throw new SpaceStateError('illegal-transition', 'only a failed or submitted task can request rework')
      }
      const run = this.openRun(pageId)
      if (run !== undefined && run.phase !== 'submitted') {
        throw new SpaceStateError('illegal-transition', 'the current attempt must finish before rework')
      }
      const now = new Date().toISOString()
      if (run !== undefined) {
        const { id, ...record } = run
        await this.requireRuns().put(id, { ...record, revision: record.revision + 1, endedAt: now, stageLabel: 'Rework requested' })
      }
      const next = { ...page, status: 'rework' as const, updatedAt: now }
      const meta = this.requireTaskMeta().get(pageId)
      if (note !== undefined || meta?.reworkNote !== undefined) {
        const { reworkNote: _previous, ...kept } = meta ?? this.emptyTask()
        await this.requireTaskMeta().put(pageId, { ...kept, ...note === undefined ? {} : { reworkNote: note },
          revision: kept.revision + 1 })
      }
      await this.requirePages().put(pageId, next)
      this.changed(page.spaceId, 'task-rework')
      return { id: pageId, ...next }
    }))
  }

  /**
   * Cancel a task. The reason is required and does not undo earlier writes.
   * @param pageId - task page.
   * @param reason - why it stopped.
   * @param actorId - who cancelled.
   * @param authorize - optional current delegation checked by queued agreement and status writers.
   * @returns the stored page.
   */
  async cancelTask(pageId: string, reason: string, actorId: string, authorize?: () => void): Promise<Stored<PageRecord>> {
    if (reason.trim() === '') throw new Error('cancel needs a reason')
    await this.saveTask(pageId, this.requireTaskMeta().get(pageId)?.revision ?? 1, { cancelReason: reason }, authorize)
    return this.transitionTask(pageId, 'cancelled', actorId, { expectedStateRevision: pageMutationRevision(this.requirePage(pageId)),
      ...(authorize === undefined ? {} : { authorize }) })
  }

  /**
   * Mark a run ready for acceptance.
   * Every declared output destination must have a retained candidate on that exact page.
   * @param runId - run id.
   * @param seqTo - last session sequence included in the submission.
   * @param note - the assignee explanation of completed checks and outputs.
   * @param preconditions - optional attempt revision and current authority checked inside the run queue.
   * @returns the stored run.
   */
  async submitRun(runId: string, seqTo: number | null = null, note: string | null = null,
    preconditions: RunWritePreconditions = {}): Promise<Stored<RunRecord>> {
    return this.exclusive('run-state', async () => {
      const domain = this.requireDomain()
      const submitted = await domain.transaction((tx) => {
        const run = this.requireRun(runId)
        this.assertRunWrite(run, preconditions)
        if (run.endedAt !== null || run.phase === 'starting') throw new SpaceStateError('illegal-transition', 'the run cannot be submitted')
        if (run.phase === 'submitted') return { run, changed: false }
        this.assertRunOutputTargets(run)
        const task = this.requirePage(run.taskPageId)
        if (task.status === null || transitionTask(task.status, 'review', false) !== 'ok') {
          throw new SpaceStateError('illegal-transition', 'resume the task before submitting it')
        }
        const meta = this.requireTaskMeta().get(run.taskPageId) ?? this.emptyTask()
        const actorId = this.getRunWorkSet(run.id).authorizedBy
        if (actorId !== null) this.requireVerifications().assertTask(run.taskPageId, actorId)
        if (actorId === null && (run.artifacts.length > 0 || run.inputPins.length > 0 || (run.inputBindings?.length ?? 0) > 0)) {
          throw new SpaceStateError('page/forbidden', 'The submitted evidence has no retained authorizer.')
        }
        const candidate = actorId === null ? makeTaskEvidenceCandidate({ taskId: run.taskPageId, runId,
          artifacts: [], inputPins: [], requirementDigest: acceptanceRequirementDigest(meta) }, new Date().toISOString())
          : this.candidateEvidence(run, meta, actorId, { expectedCandidateId: meta.candidateId ?? null })
        this.stageCandidate(tx, candidate, meta)
        const now = new Date().toISOString(), { id, ...body } = run
        const next = { ...body, revision: body.revision + 1, phase: 'submitted' as const, stageLabel: null,
          submissionNote: note, sessionSeqTo: seqTo ?? body.sessionSeqTo }
        tx.table('runs').put(id, next)
        tx.table('stage_events').put(randomUUID(), { runId, phase: 'submitted', at: now })
        tx.table('pages').put(run.taskPageId, { ...task, status: 'review', updatedAt: now })
        return { run: { id, ...next }, changed: true }
      })
      if (submitted.changed) this.changed(submitted.run.spaceId, 'run-submitted')
      return submitted.run
    })
  }

  /**
   * Read selected or retained immutable evidence under current exact-revision permissions.
   * @param taskId - task owning the evidence.
   * @param actorId - current reader.
   * @param candidateId - retained version; omission reads the task's selection.
   * @returns detached identified evidence, or undefined when no matching candidate exists.
   */
  getTaskEvidenceCandidate(taskId: string, actorId: string,
    candidateId?: TaskEvidenceCandidateId): TaskEvidenceCandidate | undefined {
    this.assertPageAction(taskId, actorId, 'read')
    const selected = candidateId ?? this.requireTaskMeta().get(taskId)?.candidateId
    if (selected == null) return undefined
    const record = this.domain?.table('task_evidence_candidates').get(selected)
    if (record === undefined || record.taskId !== taskId) return undefined
    for (const pin of [...record.artifacts, ...record.inputPins]) this.assertPageAction(pin.pageId, actorId, 'read', pin.revisionId)
    return { id: selected, ...structuredClone(record) }
  }

  /**
   * Read selected output versions without following working heads or historical references.
   * @param spaceId - owning space.
   * @param actorId - current exact-version reader.
   * @returns readable selected versions from candidate and acceptance ledgers.
   */
  taskOutputViews(spaceId: string, actorId: string): TaskOutputView[] {
    return this.rows(this.requirePages(), page => page.spaceId === spaceId && page.kind === 'task' && page.lifecycle === 'active')
      .filter(page => this.resolveReadableRevision(page.id, actorId)?.id === page.headRevisionId)
      .flatMap(page => this.outputVersionRows(page.id, actorId, false))
  }

  /**
   * Read a bounded page of historical output versions under current permissions.
   * @param taskId - owning task.
   * @param actorId - current exact-version reader.
   * @param limit - positive page size chosen by the owning provider.
   * @param cursor - final version key from the previous page, or null.
   * @returns historical versions and the next opaque cursor.
   */
  taskOutputHistory(taskId: string, actorId: string, limit: number, cursor: string | null): TaskOutputHistoryPage {
    this.assertPageAction(taskId, actorId, 'read')
    const rows = this.outputVersionRows(taskId, actorId, true).filter(item => !item.selected)
    const key = (item: TaskOutputView): string => JSON.stringify([item.submittedAt, item.pageId, item.revisionId])
    const cursorIndex = cursor === null ? -1 : rows.findIndex(item => key(item) === cursor)
    if (cursor !== null && cursorIndex === -1) throw new SpaceStateError('page/revision-conflict', 'Output history changed; reload its first page.')
    const items = rows.slice(cursorIndex + 1, cursorIndex + 1 + limit)
    const last = items.at(-1)
    return { items, nextCursor: last !== undefined && cursorIndex + 1 + items.length < rows.length ? key(last) : null }
  }

  private outputVersionRows(taskId: string, actorId: string, history: boolean, acceptance?: TaskAcceptanceState): TaskOutputView[] {
    const meta = this.requireTaskMeta().get(taskId)
    const candidates = this.domain?.table('task_evidence_candidates')
    const selected = meta?.candidateId == null ? undefined : candidates?.get(meta.candidateId)
    const selectedArtifacts = selected?.taskId === taskId ? selected.artifacts
      : meta?.candidateId == null ? this.acceptedTaskArtifacts(taskId) ?? [] : []
    const selectedKeys = new Set(selectedArtifacts.map(item => JSON.stringify([item.pageId, item.revisionId])))
    if (!history && selectedArtifacts.length === 0) return []
    const current = (acceptance ?? this.taskAcceptance(taskId)).current
    const rows: TaskOutputView[] = []
    const append = (artifact: RunArtifactRecord, accepted: boolean): void => {
      const page = this.requirePages().get(artifact.pageId)
      if (page === undefined || this.resolveReadableRevision(artifact.pageId, actorId, artifact.revisionId) === undefined) return
      const isSelected = selectedKeys.has(JSON.stringify([artifact.pageId, artifact.revisionId]))
      rows.push({ taskId, spaceId: page.spaceId, pageId: artifact.pageId, revisionId: artifact.revisionId,
        title: page.title, kind: artifact.kind, selected: isSelected, accepted: isSelected ? current : accepted,
        submittedAt: artifact.submittedAt, workingCopyChanged: page.headRevisionId !== artifact.revisionId })
    }
    for (const artifact of selectedArtifacts) append(artifact, current)
    if (history) {
      const runs = this.rows(this.requireRuns(), run => run.taskPageId === taskId)
      const runIds = new Set(runs.map(run => run.id))
      for (const [, candidate] of candidates?.entries() ?? []) {
        if (candidate.taskId === taskId) for (const artifact of candidate.artifacts) append(artifact, false)
      }
      for (const run of runs) for (const artifact of run.artifacts) append(artifact, false)
      for (const [, decision] of this.requireAcceptances().entries()) {
        if (!runIds.has(decision.runId)) continue
        const run = runs.find(item => item.id === decision.runId)
        const candidate = decision.candidateId === undefined ? undefined : candidates?.get(decision.candidateId)
        const exact = decision.artifacts ?? (candidate?.taskId === taskId && candidate.runId === decision.runId
          ? candidate.artifacts : undefined)
        const legacyInputs = exact === undefined && run !== undefined && meta !== undefined && decision.ruleId !== null
          ? this.acceptanceInput(taskId).reviewedInputs?.(run, decision, meta) : undefined
        const artifacts = exact ?? (legacyInputs != null && run !== undefined ? currentRunArtifacts(run.artifacts) : [])
        for (const artifact of currentRunArtifacts(artifacts)) append(artifact, true)
      }
    }
    return distinctTaskOutputs(rows)
  }

  /**
   * Read working-page drift separately from selected-version acceptance.
   * @param taskId - task whose immutable candidate is displayed.
   * @param actorId - current exact-evidence reader.
   * @returns changed output and frozen input page identities, or null without a selected candidate.
   */
  getTaskWorkingCopyDrift(taskId: string, actorId: string): TaskWorkingCopyDrift | null {
    this.assertPageAction(taskId, actorId, 'read')
    return this.visibleTaskWorkingCopyDrift(taskId, (id) => {
      const page = this.requirePages().get(id)
      return page !== undefined && this.resolveReadableRevision(id, actorId)?.id === page.headRevisionId
    })
  }

  /**
   * Record metadata after a successful bounded producer tool read, without approving or selecting its content.
   * @param input - exact returned source metadata, active producer Session, tool-call identity and optional verified capture; no body.
   * @returns stable read identity; exact replay preserves original availability and retention, including after a later capability upgrade.
   */
  recordTaskEvidenceRead(input: TaskEvidenceReadRequest): Promise<TaskEvidenceReadId> {
    return this.exclusive('run-state', async () => {
      const domain = this.requireDomain()
      return domain.transaction((tx) => {
        const reference = input.reference
        if (reference.selection.mode !== 'pinned') {
          throw new SpaceStateError('page/revision-conflict', 'A successful read observation must identify the exact returned source version.')
        }
        const id = TaskEvidenceReadId(createHash('sha256')
          .update(JSON.stringify([input.runId, input.sessionId, input.toolCallId, input.readIndex])).digest('hex'))
        const record = taskEvidenceReadRecord.parse(JSON.parse(JSON.stringify({ ...input, reference: { target: reference.target,
          selection: reference.selection, ...(reference.anchor === undefined ? {} : { anchor: reference.anchor }) },
        recordedAt: new Date().toISOString() })))
        const previous = tx.table('task_evidence_reads').get(id)
        if (previous !== undefined) {
          const facts = (read: TaskEvidenceReadRecord) => {
            const { recordedAt: _time, availability: _availability, retention: _retention, capture: _capture, ...identity } = read
            return identity
          }
          if (!isDeepStrictEqual(facts(previous), facts(record))) {
            throw new SpaceStateError('page/revision-conflict', 'This producer tool read already identifies different returned evidence.')
          }
          if (!taskEvidenceReadDurable(previous) && taskEvidenceReadDurable(record)) {
            throw new SpaceStateError('page/revision-conflict',
              'The original read has no durable capture; read the retained version in a new tool call to preserve both observations.')
          }
          return id
        }
        const run = this.requireRun(input.runId)
        if (run.sessionId !== input.sessionId || run.endedAt !== null
          || run.phase !== 'running' && run.phase !== 'waiting' && run.phase !== 'paused') {
          throw new SpaceStateError('illegal-transition', 'Only an active producer Session can append its successful read observations.')
        }
        const authorizer = this.getRunWorkSet(run.id).authorizedBy
        if (authorizer === null) throw new SpaceStateError('page/forbidden', 'The producer read has no retained authorizer.')
        if (reference.target.sourceKind === 'space') {
          const revision = this.requireRevisions().get(reference.selection.versionId)
          if (reference.target.scopeId !== run.spaceId || revision?.pageId !== reference.target.objectId) {
            throw new SpaceStateError('page/forbidden', 'The observed Space revision does not belong to this authorized producer.')
          }
          this.assertPageAction(reference.target.objectId, authorizer, 'read', reference.selection.versionId)
        }
        tx.table('task_evidence_reads').put(id, record)
        return id
      })
    })
  }

  /**
   * Read authorized producer observations separately from declared inputs and independent reviewer activity.
   * @param runId - producer execution owning the successful reads.
   * @param actorId - current task reader; non-Space source metadata is restricted to its retained authorizer.
   * @returns detached original observations, not a current source assessment or source-access grant.
   */
  getTaskEvidenceReads(runId: string, actorId: string): readonly TaskEvidenceRead[] {
    const run = this.requireRun(runId)
    this.assertPageAction(run.taskPageId, actorId, 'read')
    const domain = this.requireDomain()
    return [...domain.table('task_evidence_reads').entries()].flatMap(([id, record]) => record.runId === runId
      && this.evidenceReadVisible(record, actorId) ? [{ id, ...structuredClone(record) }] : [])
  }

  private evidenceReadVisible(read: TaskEvidenceReadRecord, actorId: string): boolean {
    return read.reference.target.sourceKind === 'space'
      ? this.resolveReadableRevision(read.reference.target.objectId, actorId, read.reference.selection.versionId) !== undefined
      : this.getRunWorkSet(read.runId).authorizedBy === actorId
  }

  private runEvidenceReadIds(runId: string): TaskEvidenceReadId[] {
    const domain = this.requireDomain()
    return [...domain.table('task_evidence_reads').entries()].flatMap(([id, record]) => record.runId === runId ? [id] : []).sort()
  }

  /**
   * Refresh only declared upstream contributions while retaining selected outputs and other frozen input revisions.
   * @param runId - submitted execution whose dependencies changed.
   * @param actorId - current evidence reader and task editor.
   * @param selection - displayed candidate selector checked again at publication.
   * @param preconditions - current delegation and execution revision.
   * @returns explicitly selected successor evidence; unchanged upstream versions reuse the existing candidate.
   */
  refreshTaskEvidenceDependencies(runId: string, actorId: string,
    selection: Pick<TaskEvidenceCandidateSelection, 'expectedCandidateId'>,
    preconditions: RunWritePreconditions = {}): Promise<TaskEvidenceCandidate> {
    const run = this.requireRun(runId), candidate = this.getTaskEvidenceCandidate(run.taskPageId, actorId)
    if (candidate === undefined || candidate.id !== selection.expectedCandidateId || candidate.runId !== runId) {
      throw new SpaceStateError('page/revision-conflict', 'Read the selected task evidence before refreshing declared upstream contributions.')
    }
    const declaredProducers = (): Set<string> => {
      const relations = this.taskRelations(run.taskPageId, actorId)
      const producers = new Set([...(candidate.inputBindings ?? []).map(binding => binding.producerTaskId),
        ...relations.dependencies.filter(item => item.requires === 'accepted').map(item => item.taskId)])
      const classification = this.requireTaskMeta().get(run.taskPageId)?.verificationFor
      for (const projectId of relations.projectIds) {
        const state = this.structuredPlan(projectId, actorId)
        const plan = state.versions.find(item => item.version === state.activeVersion)?.plan
        if (plan === undefined) continue
        for (const prerequisite of phaseTaskEvidencePrerequisites(plan, run.taskPageId,
          classification?.kind === 'milestone' ? classification.milestoneId ?? undefined : undefined)) {
          for (const taskId of prerequisite.taskIds) producers.add(taskId)
        }
      }
      return producers
    }
    const producers = declaredProducers()
    const queued: RunWritePreconditions = { ...preconditions, authorize: () => {
      preconditions.authorize?.()
      if (!isDeepStrictEqual([...declaredProducers()].sort(), [...producers].sort())) {
        throw new SpaceStateError('page/revision-conflict', 'Declared upstream contributions changed while candidate selection was queued.')
      }
    } }
    const bindings: TaskEvidenceInputBinding[] = []
    for (const producerTaskId of producers) {
      this.assertPageAction(producerTaskId, actorId, 'read')
      const artifacts = this.acceptedTaskArtifacts(producerTaskId)
      if (artifacts === undefined || artifacts.length === 0) {
        throw new SpaceStateError('dependency', 'A declared upstream contribution has no available independent accepted artifact.')
      }
      for (const artifact of artifacts) bindings.push({ kind: 'task-output', producerTaskId, pageId: artifact.pageId,
        revisionId: artifact.revisionId, digest: artifact.digest, mediaType: artifact.mediaType })
    }
    const oldBindings = candidate.inputBindings ?? []
    const sortedBindings = (items: readonly TaskEvidenceInputBinding[]) => [...items].sort((a, b) =>
      a.producerTaskId.localeCompare(b.producerTaskId) || a.pageId.localeCompare(b.pageId) || a.revisionId.localeCompare(b.revisionId))
    if (isDeepStrictEqual(sortedBindings(oldBindings), sortedBindings(bindings))) {
      return this.selectTaskEvidenceCandidate(runId, actorId, { expectedCandidateId: candidate.id,
        artifacts: candidate.artifacts, inputPins: candidate.inputPins, inputBindings: bindings }, queued)
    }
    const retained = candidate.inputPins.filter(pin => !oldBindings.some(binding =>
      binding.pageId === pin.pageId && binding.revisionId === pin.revisionId))
    const pins = [...new Map([...bindings.map(binding => ({ pageId: binding.pageId, revisionId: binding.revisionId, anchor: null })),
      ...retained].map(pin => [`${pin.pageId}\0${pin.revisionId}`, pin])).values()]
    return this.selectTaskEvidenceCandidate(runId, actorId, { expectedCandidateId: candidate.id,
      artifacts: candidate.artifacts, inputPins: pins, inputBindings: bindings }, queued)
  }

  /**
   * Select exact evidence before independent review, without approving it or resolving mutable heads.
   * @param runId - submitted execution owning the candidate outputs.
   * @param actorId - currently authorized task editor and evidence reader.
   * @param selection - exact supplied revisions and displayed candidate selector.
   * @param preconditions - current delegation and execution revision, rechecked after serialization.
   * @returns retained canonical evidence; identical selection preserves its first publication time.
   */
  async selectTaskEvidenceCandidate(runId: string, actorId: string, selection: TaskEvidenceCandidateSelection,
    preconditions: RunWritePreconditions = {}): Promise<TaskEvidenceCandidate> {
    return this.runWrite(runId, actorId, preconditions, (tx, run) => {
      const task = this.requirePage(run.taskPageId), meta = this.requireTaskMeta().get(run.taskPageId) ?? this.emptyTask()
      if (run.phase !== 'submitted' || task.lifecycle !== 'active' || task.status !== 'review' && task.status !== 'done') {
        throw new SpaceStateError('illegal-transition', 'Only submitted task evidence can be selected for independent review.')
      }
      if ((meta.candidateId ?? null) !== selection.expectedCandidateId) {
        throw new SpaceStateError('page/revision-conflict', 'The selected task evidence changed; read the current candidate before selecting again.')
      }
      const next = this.candidateEvidence(run, meta, actorId, selection)
      return { candidate: this.stageCandidate(tx, next, meta), changed: meta.candidateId !== next.id }
    }, (result) => {
      if (result.changed) this.changed(this.requireRun(runId).spaceId, 'task-evidence-selected')
      return result.candidate
    })
  }

  /**
   * Adopt exact evidence from a rich, independently validated retained receipt without creating an approval.
   * @param runId - execution whose selected historical decision is being retained.
   * @param actorId - current task editor and exact evidence reader.
   * @param selection - displayed candidate and historical decision selectors.
   * @param preconditions - current delegation and execution revision.
   * @returns adopted evidence, or undefined when the historical receipt lacks independently verifiable detail.
   */
  async adoptAcceptedTaskEvidenceCandidate(runId: string, actorId: string, selection: TaskEvidenceCandidateAdoption,
    preconditions: RunWritePreconditions = {}): Promise<TaskEvidenceCandidate | undefined> {
    return this.runWrite(runId, actorId, preconditions, (tx, run) => {
      const meta = this.requireTaskMeta().get(run.taskPageId)
      if (meta === undefined || (meta.candidateId ?? null) !== selection.expectedCandidateId
        || meta.acceptedRunId !== runId || (meta.acceptedDecisionId ?? runId) !== selection.expectedAcceptanceDecisionId) {
        throw new SpaceStateError('page/revision-conflict', 'The selected task evidence or historical decision changed before adoption.')
      }
      const receipt = tx.table('acceptances').get(selection.expectedAcceptanceDecisionId)
      const input = this.acceptanceInput(run.taskPageId)
      if (receipt?.runId !== runId || !historicalTaskAcceptance(input).accepted || receipt.ruleId === null
        || receipt.requirementDigest !== undefined && receipt.requirementDigest !== acceptanceRequirementDigest(meta)) return undefined
      const baseline = input.reviewedInputs?.(run, receipt, meta)
      const artifacts = receipt.artifacts ?? run.artifacts, reviewedInputs = receipt.reviewedInputs ?? baseline
      if (baseline == null || reviewedInputs == null || artifacts.length === 0
        || !sameEvidencePins(baseline, reviewedInputs)) return undefined
      const next = this.candidateEvidence(run, meta, actorId, { expectedCandidateId: selection.expectedCandidateId,
        artifacts, inputPins: reviewedInputs })
      if (receipt.candidateId !== undefined && receipt.candidateId !== next.id) return undefined
      for (const artifact of next.artifacts) stageReferenceClaim(this.referenceStore(tx), { fromPageId: run.taskPageId,
        fromSpaceId: run.spaceId, toPageId: artifact.pageId, toSpaceId: run.spaceId, kind: 'output', pin: artifact.revisionId,
        anchor: null, anchorKind: null }, { kind: 'acceptance', decisionId: selection.expectedAcceptanceDecisionId,
        runId, taskId: run.taskPageId }, { createdAt: receipt.acceptedAt, createdBy: receipt.acceptedBy })
      return { candidate: this.stageCandidate(tx, next, meta), changed: meta.candidateId !== next.id }
    }, (result) => {
      if (result?.changed === true) this.changed(this.requireRun(runId).spaceId, 'task-evidence-adopted')
      return result?.candidate
    })
  }

  /** Run one serialized transaction on a run that `actorId` may still write, then publish its committed result. */
  private runWrite<T, R>(
    runId: string, actorId: string, preconditions: RunWritePreconditions,
    stage: (tx: DomainTransaction<typeof spaceDomainSpec>, run: Stored<RunRecord>) =>
    T & (T extends PromiseLike<unknown> ? never : unknown),
    publish: (staged: T) => R,
  ): Promise<R> {
    return this.exclusive('run-state', async () => publish(await this.requireDomain().transaction((tx) => {
      const run = this.requireRun(runId)
      this.assertRunWrite(run, preconditions)
      this.assertPageAction(run.taskPageId, actorId, 'write')
      return stage(tx, run)
    })))
  }

  private candidateEvidence(run: RunRecord & { id: string }, meta: TaskMetaRecord, actorId: string,
    selection: TaskEvidenceCandidateSelection): TaskEvidenceCandidate {
    const artifacts = currentRunArtifacts(selection.artifacts ?? run.artifacts)
    const originalIds = new Set(currentRunArtifacts(run.artifacts).map(item => item.pageId))
    if (artifacts.length !== originalIds.size || artifacts.some(item => !originalIds.has(item.pageId))) {
      throw new SpaceStateError('page/revision-conflict', 'A task candidate must retain its exact submitted output destinations.')
    }
    for (const artifact of artifacts) {
      this.assertPageAction(artifact.pageId, actorId, 'read', artifact.revisionId)
      const page = this.requirePage(artifact.pageId), revision = this.requireRevisions().get(artifact.revisionId)
      const digest = revision?.digest ?? (revision?.text == null ? null : createHash('sha256').update(revision.text).digest('hex'))
      if (page.lifecycle !== 'active' || page.spaceId !== run.spaceId || revision?.pageId !== artifact.pageId
        || artifact.digest !== digest || artifact.mediaType !== revision.mediaType) {
        throw new SpaceStateError('page/revision-conflict', 'The exact candidate output is unavailable or its retained digest does not match.')
      }
    }
    const pins = selection.inputPins === undefined ? run.inputPins : selection.inputPins.map((pin) => {
      const original = run.inputPins.find(item => item.pageId === pin.pageId && item.revisionId === pin.revisionId)
      return { pageId: pin.pageId, revisionId: pin.revisionId, anchor: original?.anchor ?? null,
        ...(original?.role === undefined ? {} : { role: original.role }) }
    })
    if (run.inputPins.some(pin => !pins.some(item => item.pageId === pin.pageId))) {
      throw new SpaceStateError('page/revision-conflict', 'A task candidate must retain evidence for every submitted input page.')
    }
    for (const pin of pins) {
      this.assertPageAction(pin.pageId, actorId, 'read', pin.revisionId)
      const page = this.requirePage(pin.pageId), revision = this.requireRevisions().get(pin.revisionId)
      if (page.lifecycle !== 'active' || page.spaceId !== run.spaceId || revision?.pageId !== pin.pageId) {
        throw new SpaceStateError('page/revision-conflict', 'The exact candidate input is unavailable.')
      }
    }
    const bindings = selection.inputBindings ?? run.inputBindings
    this.assertEvidenceBindings(run.taskPageId, run.spaceId, pins, bindings ?? [])
    return makeTaskEvidenceCandidate({ taskId: run.taskPageId, runId: run.id, artifacts, inputPins: [...pins],
      observedReadIds: this.runEvidenceReadIds(run.id),
      ...(bindings === undefined ? {} : { inputBindings: [...bindings] }), requirementDigest: acceptanceRequirementDigest(meta) },
    new Date().toISOString())
  }

  private stageCandidate(tx: DomainTransaction<typeof spaceDomainSpec>, candidate: TaskEvidenceCandidate,
    meta: TaskMetaRecord): TaskEvidenceCandidate {
    const { id, ...record } = candidate, retained = tx.table('task_evidence_candidates').get(id)
    if (retained === undefined) tx.table('task_evidence_candidates').put(id, record)
    if (meta.candidateId !== id) tx.table('task_meta').put(candidate.taskId, { ...meta, candidateId: id,
      revision: meta.revision + 1, recheckRequired: meta.acceptedRunId !== null || meta.recheckRequired })
    return { id, ...structuredClone(retained ?? record) }
  }

  private acceptedTaskArtifacts(taskId: string): readonly RunArtifactRecord[] | undefined {
    const meta = this.requireTaskMeta().get(taskId)
    if (meta?.acceptedRunId == null || !this.historicalAcceptance(taskId).accepted) return undefined
    const decision = this.getAcceptanceDecision(meta.acceptedRunId)
    if (decision === undefined) return undefined
    if (decision.artifacts !== undefined) return currentRunArtifacts(decision.artifacts)
    const run = this.requireRun(meta.acceptedRunId)
    const baseline = this.acceptanceInput(taskId).reviewedInputs?.(run, decision, meta)
    return decision.ruleId !== null && baseline != null ? currentRunArtifacts(run.artifacts) : undefined
  }

  private assertEvidenceBindings(taskId: string, spaceId: string, pins: readonly { pageId: string; revisionId: string }[],
    bindings: readonly TaskEvidenceInputBinding[]): void {
    const visit = (producerId: string, path: Set<string>): void => {
      if (producerId === taskId || path.has(producerId)) {
        throw new SpaceStateError('dependency', 'Accepted-output evidence bindings cannot contain a dependency cycle.')
      }
      const meta = this.requireTaskMeta().get(producerId)
      const decision = meta?.acceptedRunId == null ? undefined : this.getAcceptanceDecision(meta.acceptedRunId)
      const ids = new Set([meta?.candidateId, decision?.candidateId])
      const next = new Set([...path, producerId])
      for (const id of ids) {
        const candidate = id == null ? undefined : this.domain?.table('task_evidence_candidates').get(id)
        for (const binding of candidate?.inputBindings ?? []) visit(binding.producerTaskId, next)
      }
    }
    for (const binding of bindings) {
      visit(binding.producerTaskId, new Set())
      const producer = this.requirePage(binding.producerTaskId)
      const artifact = this.acceptedTaskArtifacts(binding.producerTaskId)?.find(item => item.pageId === binding.pageId)
      if (producer.kind !== 'task' || producer.spaceId !== spaceId || producer.lifecycle !== 'active'
        || !pins.some(pin => pin.pageId === binding.pageId && pin.revisionId === binding.revisionId)
        || artifact === undefined || !taskEvidenceBindingMatches(this.acceptanceInput(taskId), binding, artifact)) {
        throw new SpaceStateError('dependency', 'An upstream binding must identify an exact available accepted producer artifact and input pin.')
      }
    }
  }

  private assertRunOutputTargets(run: RunRecord & { id: string }): void {
    if (this.declaredTaskOutputPageIds(run.taskPageId).length === 0) return
    const work = this.getRunWorkSet(run.id)
    if (work.authorizedBy === null) throw new SpaceStateError('page/forbidden', 'the output destinations have no retained authorizer')
    for (const pageId of this.taskOutputPageIds(run.taskPageId, work.authorizedBy)) {
      if (!this.workSetCan(work, pageId, 'write')) {
        throw new SpaceStateError('page/forbidden', 'a declared output destination is outside the authorized attempt')
      }
      if (!run.artifacts.some(artifact => artifact.pageId === pageId)) {
        throw new SpaceStateError('page/forbidden', `Output destination ${pageId} requires a candidate on that exact page; another page cannot replace it.`)
      }
    }
  }

  /**
   * Accept a submitted run. The AI member who owns the run cannot accept it.
   * @param runId - run id.
   * @param acceptedBy - person or other principal.
   * @param basis - why it was accepted.
   * @param ruleId - pre-authorized rule, or null.
   * @param preconditions - optional current run revision and review authority checked after serialization.
   * @returns the acceptance.
   */
  async acceptRun(runId: string, acceptedBy: string, basis: string,
    ruleId: string | null = null, preconditions: RunWritePreconditions = {}): Promise<AcceptanceRecord & { id: string }> {
    return this.commitAcceptance(runId, runId, acceptedBy, basis, ruleId, preconditions)
  }

  /**
   * Read the selected decision for a run, or its original receipt when a legacy association is missing.
   * @param runId - retained execution identity.
   * @returns immutable receipt and decision identity, when present.
   */
  getAcceptanceDecision(runId: string): Stored<AcceptanceRecord> | undefined {
    const run = this.requireRun(runId)
    const meta = this.requireTaskMeta().get(run.taskPageId)
    const id = meta?.acceptedRunId === runId ? meta.acceptedDecisionId ?? runId : runId
    const record = this.requireAcceptances().get(id)
    return record === undefined || record.runId !== runId ? undefined : { id, ...structuredClone(record) }
  }

  /**
   * Commit a successor acceptance for reviewed current candidates without reopening or altering execution history.
   * @param runId - previously accepted, ended execution.
   * @param acceptedBy - currently authorized independent acceptance caller.
   * @param basis - substantive independent review conclusion.
   * @param ruleId - preauthorized independent review identity, also the idempotent decision key.
   * @param preconditions - exact candidates, input versions, predecessor and live authorization.
   * @returns the immutable successor decision, or the identical previously committed decision.
   */
  async revalidateRunAcceptance(runId: string, acceptedBy: string, basis: string, ruleId: string,
    preconditions: RunRevalidationPreconditions): Promise<Stored<AcceptanceRecord>> {
    return this.commitAcceptance(runId, ruleId, acceptedBy, basis, ruleId, preconditions, preconditions)
  }

  /**
   * Restore a uniquely committed legacy decision whose task selector was lost in an interrupted write.
   * @param runId - original accepted execution verified by its independent review owner.
   * @param preconditions - current caller authorization and expected execution revision.
   * @returns whether a missing historical association was restored; never approves a newer version.
   */
  async restoreAcceptanceAssociation(runId: string, preconditions: RunWritePreconditions): Promise<boolean> {
    return this.exclusive('run-state', async () => {
      const domain = this.requireDomain()
      const restored = await domain.transaction((tx) => {
        const run = this.requireRun(runId)
        this.assertRunWrite(run, preconditions)
        const task = this.requirePage(run.taskPageId)
        const meta = this.requireTaskMeta().get(run.taskPageId)
        const receipt = tx.table('acceptances').get(runId)
        if (meta === undefined || task.status !== 'done' || task.lifecycle !== 'active'
          || meta.acceptedRunId !== null || meta.acceptedAt !== null || meta.acceptedBy !== null
          || meta.acceptedDecisionId != null || meta.reopenReason !== null || meta.cancelReason !== null
          || run.phase !== 'submitted' || run.endedAt === null || receipt === undefined
          || receipt.runId !== runId || receipt.acceptedAt !== run.endedAt || receipt.previousAcceptanceId != null
          || [...this.requireRuns().entries()].some(([id, other]) => id !== runId && other.taskPageId === run.taskPageId
            && other.startedAt >= run.startedAt)) return false
        const id = `restore-acceptance:${runId}`
        tx.table('task_meta').put(run.taskPageId, { ...meta, acceptedRunId: runId, acceptedDecisionId: runId,
          acceptedAt: receipt.acceptedAt, acceptedBy: receipt.acceptedBy, revision: meta.revision + 1 })
        tx.table('audits').put(id, { spaceId: run.spaceId, actorId: receipt.acceptedBy, action: 'acceptance-association-restored',
          pageId: run.taskPageId, detail: `Restored the existing immutable decision ${runId}; current applicability is evaluated separately.`,
          at: new Date().toISOString() })
        return true
      })
      if (restored) this.changed(this.requireRun(runId).spaceId, 'acceptance-association-restored')
      return restored
    })
  }

  /**
   * Register a durable acceptance consumer; unacknowledged events replay after restart.
   * @param consumerId - stable identity owned by the receiving plugin.
   * @param handler - idempotent handler resolving only after its scheduling or projection state is durable.
   * @returns disposer that stops admission and waits for the current delivery and acknowledgment.
   */
  registerAcceptanceConsumer(consumerId: AcceptanceConsumerId, handler: (event: AcceptanceEvent) => Promise<void>): () => Promise<void> {
    return this.requireAcceptanceOutbox().register(consumerId, handler)
  }

  private async commitAcceptance(runId: string, decisionId: string, acceptedBy: string, basis: string, ruleId: string | null,
    preconditions: RunWritePreconditions, revalidation?: RunRevalidationPreconditions): Promise<Stored<AcceptanceRecord>> {
    return this.exclusive('run-state', async () => {
      const domain = this.requireDomain()
      const result = await domain.transaction((tx) => {
        const run = this.requireRun(runId)
        preconditions.authorize?.()
        const task = this.requirePage(run.taskPageId)
        const meta = this.requireTaskMeta().get(run.taskPageId) ?? this.emptyTask()
        this.requireVerifications().assertTask(run.taskPageId, acceptedBy)
        if (task.assigneeAgentId === acceptedBy || this.getAgent(acceptedBy) !== undefined && acceptedBy === run.ownerPrincipalId) {
          throw new SpaceStateError('self-accept', 'the agent who owns this run cannot accept it')
        }
        this.assertPageAction(run.taskPageId, acceptedBy, 'write')
        const acceptor = ruleId === null ? acceptedBy : `automation:${ruleId}`
        const existing = tx.table('acceptances').get(decisionId)
        if (existing !== undefined) {
          if (existing.runId !== runId || existing.acceptedBy !== acceptor || existing.basis !== basis
            || existing.ruleId !== ruleId || preconditions.candidateId !== undefined && existing.candidateId !== preconditions.candidateId
            || revalidation !== undefined
              && (!isDeepStrictEqual(existing.artifacts, revalidation.artifacts)
                || !isDeepStrictEqual(existing.reviewedInputs, preconditions.reviewInputPins))) {
            throw new SpaceStateError('page/revision-conflict', 'This acceptance already identifies a different decision.')
          }
          return { id: decisionId, ...existing }
        }
        this.assertRunWrite(run, preconditions)
        if (run.phase !== 'submitted') throw new SpaceStateError('illegal-transition', 'the run is not waiting for acceptance')
        if (basis.trim() === '') throw new Error('acceptance needs a basis')
        const previous = this.getAcceptanceDecision(runId)
        let previousAcceptanceId: string | null = null
        if (revalidation === undefined) {
          if (run.endedAt !== null || task.status !== 'review') throw new SpaceStateError('illegal-transition', 'the run is no longer waiting for acceptance')
        } else {
          if (run.endedAt === null || task.status !== 'done' || previous === undefined
            || (meta.acceptedDecisionId ?? meta.acceptedRunId) !== revalidation.expectedAcceptanceDecisionId) {
            throw new SpaceStateError('page/revision-conflict', 'The previously accepted execution or decision changed.')
          }
          previousAcceptanceId = previous.id
        }
        if (ruleId !== null && meta.acceptanceRuleId !== ruleId) {
          throw new SpaceStateError('forbidden', 'the acceptance rule is not authorized by this task')
        }
        this.assertRunOutputTargets(run)
        const candidateId = meta.candidateId
        const candidate = candidateId == null ? undefined : tx.table('task_evidence_candidates').get(candidateId)
        if (candidateId == null || candidate === undefined || candidate.runId !== runId || candidate.taskId !== run.taskPageId
          || preconditions.candidateId !== undefined && preconditions.candidateId !== candidateId
          || ruleId !== null && preconditions.candidateId === undefined
          || candidate.requirementDigest !== acceptanceRequirementDigest(meta)) {
          throw new SpaceStateError('page/revision-conflict',
            'Independent acceptance requires the exact selected task evidence and unchanged requirements.')
        }
        const validated = this.candidateEvidence(run, meta, acceptedBy, { expectedCandidateId: candidateId,
          artifacts: candidate.artifacts, inputPins: candidate.inputPins,
          ...(candidate.inputBindings === undefined ? {} : { inputBindings: candidate.inputBindings }) })
        if (validated.id !== candidateId || revalidation !== undefined
          && !isDeepStrictEqual(currentRunArtifacts(revalidation.artifacts).sort((a, b) => a.pageId.localeCompare(b.pageId)),
            candidate.artifacts)) {
          throw new SpaceStateError('page/revision-conflict', 'The reviewed output evidence differs from the selected task candidate.')
        }
        const observedReads = (candidate.observedReadIds ?? []).map(id => tx.table('task_evidence_reads').get(id))
        const retainedReads = observedReads.filter((read): read is TaskEvidenceReadRecord => read !== undefined)
        for (const read of observedReads) {
          if (read === undefined || read.runId !== runId || !taskEvidenceReadDurable(read, retainedReads)) {
            throw new SpaceStateError('page/revision-conflict', 'Observed source content must be retained at its exact version before acceptance.')
          }
          if (read.reference.target.sourceKind === 'space') {
            this.assertPageAction(read.reference.target.objectId, acceptedBy, 'read', read.reference.selection.versionId)
          }
        }
        const artifacts = candidate.artifacts, candidates = artifacts
        const pins = preconditions.reviewInputPins ?? candidate.inputPins
        if (!sameEvidencePins(pins, candidate.inputPins)) {
          throw new SpaceStateError('page/revision-conflict', 'Independent acceptance must identify the exact selected candidate input revisions.')
        }
        const acceptedAt = new Date().toISOString()
        const record: AcceptanceRecord = { runId, candidateId, acceptedBy: acceptor, acceptedAt, basis, ruleId, artifacts,
          reviewedInputs: [...pins].map(pin => ({ pageId: pin.pageId, revisionId: pin.revisionId })),
          previousAcceptanceId,
          requirementDigest: acceptanceRequirementDigest(meta) }
        if (ruleId !== null && tx.table('principals').get(acceptor) === undefined) {
          tx.table('principals').put(acceptor, { kind: 'automation', displayName: ruleId.slice(0, 80), accountId: null, createdAt: acceptedAt })
        }
        tx.table('acceptances').put(decisionId, record)
        tx.table('acceptance_events').put(AcceptanceEventId(decisionId), { decisionId, spaceId: run.spaceId,
          taskId: run.taskPageId, runId, createdAt: acceptedAt })
        if (revalidation === undefined) {
          const { id: _id, ...stored } = run
          tx.table('runs').put(runId, { ...stored, revision: run.revision + 1, endedAt: acceptedAt })
        }
        tx.table('pages').put(run.taskPageId, { ...task, status: 'done', updatedAt: acceptedAt })
        tx.table('task_meta').put(run.taskPageId, { ...meta, acceptedRunId: runId, acceptedDecisionId: decisionId,
          acceptedAt, acceptedBy: acceptor, revision: meta.revision + 1, failedChecks: [], blockedReason: null,
          recheckRequired: false })
        const verificationCaseId = meta.verificationCaseId ?? this.requireVerifications().activeCaseId(run.taskPageId)
        if (verificationCaseId != null) {
          const verification = tx.table('verification_cases').get(verificationCaseId)
          const target = verification === undefined ? undefined : tx.table('verification_targets').get(verification.targetId)
          if (verification?.taskId !== run.taskPageId || target?.currentCaseId !== verificationCaseId) {
            throw new SpaceStateError('page/revision-conflict', 'The reviewed verification case is no longer current.')
          }
          tx.table('verification_results').put(`${verificationCaseId}:${decisionId}`, { caseId: verificationCaseId,
            decisionId, runId, candidateId, reportRefs: artifacts.map(artifact => ({ pageId: artifact.pageId,
              revisionId: artifact.revisionId })), acceptedAt })
        }
        const referenceOutputs = candidates.length > 0 ? candidates : [{ pageId: meta.outputPageId ?? run.taskPageId,
          revisionId: this.requirePage(meta.outputPageId ?? run.taskPageId).headRevisionId }]
        for (const artifact of referenceOutputs) {
          stageReferenceClaim(this.referenceStore(tx), { fromPageId: run.taskPageId,
            fromSpaceId: run.spaceId, toPageId: artifact.pageId, toSpaceId: run.spaceId, kind: 'output',
            pin: artifact.revisionId, anchor: null, anchorKind: null }, { kind: 'acceptance', decisionId, runId, taskId: run.taskPageId },
          { createdBy: acceptor, createdAt: acceptedAt })
        }
        tx.table('receipts').put(decisionId, { spaceId: run.spaceId, operation: 'accept', actorId: acceptor,
          status: 'succeeded', previewId: null, writtenRevisionIds: [], createdAt: acceptedAt,
          items: [{ targetId: runId, result: 'written', message: basis, status: 'succeeded', errorCode: null }] })
        tx.table('audits').put(decisionId, { spaceId: run.spaceId, actorId: acceptor, action: 'accept',
          pageId: run.taskPageId, detail: basis, at: acceptedAt })
        return { id: decisionId, ...record }
      })
      void this.acceptanceOutbox?.notify()
      this.changed(this.requireRun(runId).spaceId, 'run-accepted')
      return structuredClone(result)
    })
  }

  /**
   * Queue a finished or canceled task again. The old runs and acceptances stay stored.
   * @param pageId - task page.
   * @param reason - why it was reopened.
   * @param actorId - current writer; omitted for trusted local-owner calls.
   * @param authorize - optional current delegation checked inside the run and page queues.
   * @returns the page.
   */
  async reopenTask(pageId: string, reason: string, actorId: string = 'owner', authorize?: () => void): Promise<Stored<PageRecord>> {
    return this.exclusive('run-state', () => this.exclusive(`page:${pageId}`, async () => {
      authorize?.()
      this.assertPageAction(pageId, actorId, 'write')
      const page = this.requirePage(pageId)
      if (page.kind !== 'task' || (page.status !== 'done' && page.status !== 'cancelled')) {
        throw new SpaceStateError('illegal-transition', 'only a finished or canceled task can reopen')
      }
      if (reason.trim() === '') throw new Error('reopen needs a reason')
      const next = { ...page, status: 'queued' as const, updatedAt: new Date().toISOString() }
      await this.requirePages().put(pageId, next)
      const taskRevision = this.requireTaskMeta().get(pageId)?.revision
      const nextRevision = (taskRevision ?? 1) + 1
      await this.putTaskMeta(pageId, { reopenReason: reason, acceptedRunId: null, acceptedDecisionId: null, revision: nextRevision })
      await this.note(page.spaceId, 'reopen', actorId, 'succeeded', [{ targetId: pageId, result: 'written', message: reason }])
      this.changed(page.spaceId, 'task-reopened')
      return { id: pageId, ...next }
    }))
  }

  /**
   * Append a work-set revision, monotonic for its run, Session, member, or unbound space. Older revisions stay stored.
   * @param input - the new range.
   * @returns the stored revision.
   */
  async bindWorkSet(input: {
    spaceId: string
    authorizedBy: string
    runId: string | null
    sessionId?: string | null
    purpose?: WorkSetRecord['purpose']
    executionRootPageId?: string | null
    spaceReadable?: boolean
    spaceWritable?: boolean
    aiMemberId: string | null
    readablePageIds: readonly string[]
    writablePageIds: readonly string[]
    searchRootIds: readonly string[]
    includeChildren: boolean
    followReferences: boolean
    toolPreset: string
    maxTokens: number | null
    instruction: string | null
  }): Promise<WorkSetRecord & { id: string }> {
    const ownerId = input.runId ?? input.sessionId ?? input.aiMemberId ?? input.spaceId
    return this.exclusive(`work-set:${ownerId}`, async () => {
      this.requireSpace(input.spaceId)
      if (input.aiMemberId !== null && this.requireAgent(input.aiMemberId).spaceId !== input.spaceId) {
        throw new SpaceStateError('page/forbidden', 'the agent belongs to another space')
      }
      const executionRootPageId = input.executionRootPageId ?? null
      if (executionRootPageId !== null) this.assertExecutionRoot(input.spaceId, executionRootPageId, input.authorizedBy)
      const readablePageIds = this.expandReadable(input.spaceId, input.readablePageIds, input.includeChildren, input.followReferences)
      for (const pageId of new Set([...readablePageIds, ...input.searchRootIds])) {
        if (this.resolveReadableRevision(pageId, input.authorizedBy) === undefined) {
          throw new SpaceStateError('page/forbidden', 'the authorizer cannot read every requested page')
        }
      }
      for (const pageId of input.writablePageIds) this.assertPageAction(pageId, input.authorizedBy, 'write')
      const revision = [...this.requireWorkSets().entries()]
        .filter(([, row]) => (row.runId ?? row.sessionId ?? row.aiMemberId ?? row.spaceId) === ownerId)
        .reduce((max, [, row]) => Math.max(max, row.revision), 0) + 1
      const toolPreset = input.toolPreset
      const record: WorkSetRecord = {
        spaceId: input.spaceId,
        authorizedBy: input.authorizedBy,
        spaceReadable: input.spaceReadable ?? false,
        spaceWritable: input.spaceWritable ?? false,
        executionRootPageId,
        runId: input.runId,
        sessionId: input.sessionId ?? null,
        purpose: input.purpose ?? null,
        revision,
        aiMemberId: input.aiMemberId,
        readablePageIds,
        writablePageIds: [...input.writablePageIds],
        searchRootIds: [...input.searchRootIds],
        includeChildren: input.includeChildren,
        followReferences: input.followReferences,
        toolPreset,
        maxTokens: input.maxTokens,
        instruction: input.instruction,
        createdAt: new Date().toISOString(),
      }
      const id = `${ownerId}\0${revision}`
      await this.requireWorkSets().put(id, record)
      await this.note(input.spaceId, 'work-set', input.authorizedBy, 'succeeded', [{ targetId: id, result: 'written',
        message: `revision ${revision}` }])
      this.changed(input.spaceId, revision === 1 && input.runId !== null ? 'run-work-set-created' : 'work-set')
      return { id, ...record }
    })
  }

  /**
   * Enumerate the authorized entry pages or direct children of a work-set page.
   * Scope follows the live tree and never exposes inaccessible descendant names.
   * @param workSetId - durable delegation used by the calling session.
   * @param parentId - parent to browse, or null for entry pages.
   * @returns readable pages and their current write permission.
   */
  listWorkSetPages(workSetId: string, parentId: string | null): { pageId: string
    parentId: string | null
    title: string
    revisionId: string
    writable: boolean }[] {
    const set = this.requireExecutionWorkSet(workSetId)
    if (parentId !== null) this.assertWorkSetPage(workSetId, parentId, 'read')
    const entries = new Set([...set.readablePageIds, ...set.writablePageIds,
      ...(set.executionRootPageId === null ? [] : [set.executionRootPageId])])
    return this.rows(this.requirePages(), page => page.spaceId === set.spaceId && page.lifecycle === 'active')
      .filter(page => (parentId === null
        ? entries.has(page.id) || (set.spaceReadable && page.parentId === null) : page.parentId === parentId)
        && this.workSetCan(set, page.id, 'read'))
      .flatMap((page) => {
        const revision = this.resolveWorkSetRevision(workSetId, page.id)
        return revision === undefined ? [] : [{ pageId: page.id, parentId: page.parentId, title: page.title, revisionId: revision.id,
          writable: this.workSetCan(set, page.id, 'write') }]
      })
  }

  /**
   * Resolve fixed task inputs and discussion revisions, or the current head of other delegated pages.
   * Writable pages use their current readable head, including inputs also delegated as outputs, so CAS conflicts can be recovered.
   * @param workSetId - exact session or run delegation.
   * @param pageId - page to read.
   * @param preferredRevisionId - optional retained input version; read-only inputs default to their first pin and reject unpinned versions.
   * @returns the readable revision, or undefined when the scope or revision is no longer authorized.
   */
  resolveWorkSetRevision(workSetId: string, pageId: string, preferredRevisionId?: string): Stored<RevisionRecord> | undefined {
    const set = this.requireExecutionWorkSet(workSetId)
    if (!this.workSetCan(set, pageId, 'read')) return undefined
    const run = set.runId === null ? undefined : this.requireRun(set.runId)
    const mention = set.purpose === 'mention' ? this.rows(this.requireComments(), comment => comment.pageId === pageId
      && comment.sessionId === set.sessionId && comment.mentionAgentId !== null)[0] : undefined
    const writable = this.workSetCan(set, pageId, 'write')
    const pins = writable ? [] : run?.inputPins.filter(pin => pin.pageId === pageId) ?? []
    const pinned = writable ? undefined : pins[0]?.revisionId ?? mention?.revisionId
    if (preferredRevisionId !== undefined && pinned !== undefined && preferredRevisionId !== pinned
      && !pins.some(pin => pin.revisionId === preferredRevisionId)) return undefined
    return this.resolveReadableRevision(pageId, set.authorizedBy, preferredRevisionId ?? pinned)
  }

  /**
   * Check a live delegation, current ancestry, lifecycle, and the authorizer's page permissions.
   * @param workSetId - exact session or run work set.
   * @param pageId - page being accessed.
   * @param action - required read or write capability.
   */
  assertWorkSetPage(workSetId: string, pageId: string, action: 'read' | 'write'): void {
    if (!this.workSetCan(this.requireExecutionWorkSet(workSetId), pageId, action)) {
      throw new SpaceStateError('page/forbidden', 'the page is outside the current authorized execution scope')
    }
  }

  /**
   * Authorize restoration of one trashed page under its current delegation and ACL.
   * This permits lifecycle restoration only; ordinary work-set reads and writes still require active pages.
   * @param workSetId - exact active execution delegation.
   * @param pageId - trashed page retained in that delegation.
   */
  assertWorkSetRestorablePage(workSetId: string, pageId: string): void {
    const page = this.requirePage(pageId)
    const set = this.requireExecutionWorkSet(workSetId)
    this.assertScopeMayAddPages(set)
    if (page.lifecycle !== 'trashed' || !this.workSetCan(set, pageId, 'write', true)) {
      throw new SpaceStateError('page/forbidden', 'the trashed page is outside the current authorized execution scope')
    }
  }

  /**
   * Keep subtree membership stable during a page operation; tree moves wait for its completion.
   * @param workSetId - exact delegation.
   * @param pageId - accessed page.
   * @param action - required capability.
   * @param operation - operation using the validated page.
   * @returns the operation result.
   */
  withWorkSetPage<T>(workSetId: string, pageId: string, action: 'read' | 'write', operation: () => Promise<T>): Promise<T> {
    return this.exclusive('tree', async () => {
      this.assertWorkSetPage(workSetId, pageId, action)
      return operation()
    })
  }

  /**
   * Create beneath a delegated page, checking scope inside the page-tree transaction.
   * @param workSetId - calling session's durable delegation.
   * @param parentId - authorized destination.
   * @param title - output title.
   * @param text - initial Markdown body.
   * @param authorize - optional trusted policy check repeated inside the creation queue; omission uses work-set authorization alone.
   * @returns the published page and revision.
   */
  createWorkSetPage(workSetId: string, parentId: string, title: string, text: string, authorize?: () => void):
  Promise<{ page: Stored<PageRecord>; revision: Stored<RevisionRecord> }> {
    const set = this.requireExecutionWorkSet(workSetId)
    this.assertScopeMayAddPages(set)
    return this.createPageRecord({ spaceId: set.spaceId, parentId, title, text, kind: 'content', bodyKind: 'prose',
      mediaType: 'text/markdown', actorId: set.authorizedBy }, undefined, undefined, workSetId, authorize)
  }

  /**
   * Retain selected file bytes beneath an authorized delegated destination.
   * @param workSetId - current execution work set.
   * @param parentId - writable task or content destination.
   * @param file - selected file metadata and base64 bytes.
   * @returns the retained file page and immutable revision.
   */
  uploadWorkSetFile(workSetId: string, parentId: string, file: { fileName: string; mediaType: string; data: string }):
  Promise<{ page: Stored<PageRecord>; revision: Stored<RevisionRecord> }> {
    const set = this.requireExecutionWorkSet(workSetId)
    this.assertScopeMayAddPages(set)
    this.assertWorkSetPage(workSetId, parentId, 'write')
    return this.uploadFileRecord({ spaceId: set.spaceId, parentId, ...file, authorId: set.authorizedBy }, undefined, workSetId)
  }

  private requireExecutionWorkSet(workSetId: string): AuthorizedWorkSet {
    const set = this.requireWorkSets().get(workSetId)
    if (set === undefined || !hasWorkSetAuthorizer(set)) throw new SpaceStateError('page/forbidden', 'the work set is unavailable')
    if (set.runId !== null) {
      const run = this.requireRun(set.runId)
      if (run.phase !== 'running' || run.endedAt !== null) throw new SpaceStateError('page/forbidden', 'the run is not running')
      if (this.getRunWorkSet(set.runId).id !== workSetId) throw new SpaceStateError('page/forbidden', 'the run scope changed')
      if (run.assigneeSource === 'directory') this.assertDirectoryRunOpen(set.runId)
    } else if (set.sessionId !== null && this.getSessionWorkSet(set.sessionId)?.id !== workSetId) {
      throw new SpaceStateError('page/forbidden', 'the conversation scope changed')
    }
    return set
  }

  private assertExecutionRoot(spaceId: string, pageId: string, actorId: string): void {
    const page = this.requirePage(pageId)
    if (page.spaceId !== spaceId || page.lifecycle !== 'active') {
      throw new SpaceStateError('page/forbidden', 'the execution root must be an active page in this space')
    }
    this.assertPageAction(pageId, actorId, 'read')
    this.assertPageAction(pageId, actorId, 'write')
  }

  /** Refuse a directory run start unless a person asks and the agent can execute it now. */
  private assertDirectoryRunStart(agent: SpaceDirectoryAgent, actorId: string): void {
    const kind = this.getPrincipal(actorId)?.kind
    if (actorId !== 'owner' && kind !== 'local-user' && kind !== 'account') {
      throw new SpaceStateError('directory-run/unavailable', 'only a person can start a run for this agent')
    }
    if (agent.status !== 'active' || this.requirePages().get(agent.pageId)?.lifecycle !== 'active') {
      throw new SpaceStateError('directory-run/inactive', `this agent is ${agent.status === 'archived' ? 'archived' : 'paused or unavailable'}; `
        + 'resume or restore it in Organization before starting a run')
    }
    if (!this.spaceDirectoryAgents(this.requirePage(agent.pageId).spaceId).some(item => item.id === agent.id && item.runnable)) {
      throw new SpaceStateError('directory-run/unavailable', 'this agent has no connected runtime that can execute tasks')
    }
    this.assertPageAction(agent.pageId, actorId, 'read')
    if (this.directoryRunHost(this.requirePage(agent.pageId).spaceId, agent.id)?.canWork(agent.id) !== true) {
      throw new SpaceStateError('directory-run/read-only', 'this agent\'s autonomy limits do not let it read and write pages; '
        + 'raise its read and write levels to 2 or higher, or release its cap, in Organization')
    }
  }

  /**
   * Refuse text that adds a link the run does not reach. A missing page and an unreadable one give the same message,
   * which names no id.
   */
  private assertNoOutsideReference(set: WorkSetRecord, pageId: string, text: string): void {
    const head = this.requireRevision(this.requirePage(pageId).headRevisionId)
    const refused = introducedReferences(text, head.text ?? '').find(({ page }) => page === undefined
      || !this.workSetCan(set, page.pageId, 'read')
      || page.spaceId !== undefined && page.spaceId !== set.spaceId
      || page.revisionId !== undefined && this.requireRevisions().get(page.revisionId)?.pageId !== page.pageId)
    if (refused !== undefined) {
      throw new SpaceStateError('directory-run/outside-reference', `the text adds ${refused.kind} that this run may not add. `
        + 'Remove it and save again. A run may link only pages it can read; links already in the page may stay.')
    }
  }

  /** A directory run writes only ordinary text pages, never a persona, file, database, or external page. */
  private directoryRunMayWrite(pageId: string, page: PageRecord): boolean {
    return page.bodyKind === 'prose' && page.kind !== 'agent' && page.organizationRole !== 'database'
      && this.requireDatabases().get(pageId) === undefined
      && !this.spaceDirectoryAgents(page.spaceId).some(agent => agent.pageId === pageId)
  }

  /** Refuse every request field that would reach beyond the task page, confirmed inputs, and declared outputs. */
  private assertDirectoryRunRequest(request: Readonly<Record<string, unknown>>): void {
    const widening = Object.entries(request).filter(([, value]) => value !== undefined && value !== null && value !== false
      && !(Array.isArray(value) && value.length === 0)).map(([field]) => field)
    if (widening.length > 0) {
      throw new SpaceStateError('directory-run/widening', `a run of this agent reaches only the task page, confirmed inputs, and declared outputs; remove ${widening.join(', ')}`)
    }
  }

  /**
   * Resolve the pages one directory run reaches, refusing mounted files because they reach into a directory on disk.
   * Writable pages are the task page and its declared output destinations.
   */
  private directoryRunPages(taskPageId: string, inputPageIds: readonly string[], actorId: string):
  NonNullable<RecordRunReview['pageAccess']> {
    const spaceId = this.requirePage(taskPageId).spaceId
    const writableIds = [...new Set([taskPageId, ...this.declaredTaskOutputPageIds(taskPageId)])]
    const describe = (pageId: string, action: GrantAction): { pageId: string; title: string } => {
      const page = this.requirePage(pageId)
      if (page.spaceId !== spaceId || page.lifecycle !== 'active') {
        throw new SpaceStateError('page/forbidden', 'a page of this run is unavailable in this space')
      }
      if (page.bodyKind === 'mount-file') {
        throw new SpaceStateError('directory-run/widening', `a run of this agent cannot use the mounted file '${page.title}'; remove it from the task inputs and outputs`)
      }
      if (action === 'write' && !this.directoryRunMayWrite(pageId, page)) {
        throw new SpaceStateError('directory-run/unwritable', `a run of this agent writes only ordinary text pages; '${page.title}' cannot be the task page or a declared output`)
      }
      this.assertPageAction(pageId, actorId, action)
      return { pageId, title: page.title }
    }
    return {
      readable: [...new Set([...writableIds, ...inputPageIds])].map(pageId => describe(pageId, 'read')),
      writable: writableIds.map(pageId => describe(pageId, 'write')),
    }
  }

  /**
   * Check at the time of use that a directory run still grants its pages: it is running, its agent is active with a
   * connected runtime, and its authorizer can still edit the Space and read and write the task page. Everything is read
   * from stored records and the registered directory, so the answer is the same after a Host restart.
   * @param runId - run of a directory agent.
   * @returns the person whose access the run uses.
   * @throws SpaceStateError naming the condition that closed access.
   */
  assertDirectoryRunOpen(runId: string): string {
    const run = this.requireRun(runId)
    if (run.assigneeSource !== 'directory' || run.phase !== 'running' || run.endedAt !== null) {
      throw new SpaceStateError('page/forbidden', 'the run is not running')
    }
    const agent = this.directoryAgent(run.spaceId, run.ownerPrincipalId)
    if (agent?.runnable !== true || this.requirePages().get(agent.pageId)?.lifecycle !== 'active') {
      throw new SpaceStateError('directory-run/inactive', 'the agent is paused, archived, or unavailable, so the run grants no access')
    }
    const task = this.requirePage(run.taskPageId)
    if (task.assigneeAgentId !== run.ownerPrincipalId) {
      throw new SpaceStateError('page/forbidden', 'the task is no longer assigned to this agent')
    }
    const { authorizedBy } = this.getRunWorkSet(runId)
    if (authorizedBy === null || task.lifecycle !== 'active') {
      throw new SpaceStateError('page/forbidden', 'the run is no longer authorized')
    }
    this.requireEditor(run.spaceId, authorizedBy)
    this.assertPageAction(run.taskPageId, authorizedBy, 'read')
    this.assertPageAction(run.taskPageId, authorizedBy, 'write')
    return authorizedBy
  }

  /**
   * Find the runtime that executes a directory agent's runs.
   * @param spaceId - Space of the agent.
   * @param agentId - directory agent.
   * @returns the owner's run host, or undefined when the agent is unknown or its owner cannot execute runs.
   */
  directoryRunHost(spaceId: string, agentId: string): SpaceDirectoryRunHost | undefined {
    if (this.getAgent(agentId) !== undefined) return undefined
    return [...this.agentDirectories].find((directory) => {
      const agent = this.listedIn(directory, spaceId, agentId)
      return agent !== undefined && this.requirePages().get(agent.pageId)?.spaceId === spaceId
    })?.runs
  }

  /**
   * List directory runs that were executing a model turn or preparing one. After a Host restart nothing continues them.
   * @returns every unended `starting` or `running` directory run.
   */
  executingDirectoryRuns(): Stored<RunRecord>[] {
    return this.rows(this.requireRuns(), run => run.assigneeSource === 'directory' && run.endedAt === null
      && (run.phase === 'starting' || run.phase === 'running'))
  }

  /** A directory run reaches only the pages listed when it started, so it creates and restores none. */
  private assertScopeMayAddPages(set: WorkSetRecord): void {
    if (set.runId !== null && this.requireRun(set.runId).assigneeSource === 'directory') {
      throw new SpaceStateError('directory-run/widening', 'a run of this agent cannot create, upload, or restore pages')
    }
  }

  private workSetCan(set: WorkSetRecord, pageId: string, action: 'read' | 'write', allowTrashed = false): boolean {
    const page = this.requirePages().get(pageId)
    if (page === undefined || page.spaceId !== set.spaceId
      || (page.lifecycle !== 'active' && !(allowTrashed && page.lifecycle === 'trashed')) || set.authorizedBy === null
      || (action === 'read' ? this.resolveReadableRevision(pageId, set.authorizedBy) === undefined
        : !this.principalCan(pageId, set.authorizedBy, action))) return false
    const listed = set.writablePageIds.includes(pageId) || (action === 'read' && set.readablePageIds.includes(pageId))
    // No space-wide, subtree, or run-output expansion applies to a directory run.
    if (set.runId !== null && this.requireRuns().get(set.runId)?.assigneeSource === 'directory') {
      return listed && (action === 'read' ? page.bodyKind !== 'mount-file' : this.directoryRunMayWrite(pageId, page))
    }
    const member = set.aiMemberId === null ? null : this.getAgent(set.aiMemberId)
    if ((action === 'read' && set.spaceReadable && (member === null || member?.readableScope === 'space'))
      || (action === 'write' && set.spaceWritable && (member === null || member?.writableScope === 'space'))) return true
    if (listed) return true
    if (set.executionRootPageId === null) {
      return set.runId !== null && this.requireRun(set.runId).outputRevisionIds.some(id => this.requireRevision(id).pageId === pageId)
    }
    let cursor: string | null = pageId
    const seen = new Set<string>()
    while (cursor !== null && !seen.has(cursor)) {
      seen.add(cursor)
      const ancestor = this.requirePages().get(cursor)
      if (ancestor === undefined || ancestor.spaceId !== set.spaceId
        || (ancestor.lifecycle !== 'active' && !(allowTrashed && cursor === pageId && ancestor.lifecycle === 'trashed'))
        || !this.principalCan(cursor, set.authorizedBy, 'read')) return false
      if (cursor === set.executionRootPageId) return this.principalCan(cursor, set.authorizedBy, 'write')
      cursor = ancestor.parentId
    }
    return false
  }

  /**
   * The newest work set for an agent.
   * @param agentId - agent id.
   * @param authorizedBy - optionally restrict templates to one authorizing person.
   * @returns the work set, or undefined.
   */
  latestWorkSet(agentId: string, authorizedBy?: string): (WorkSetRecord & { id: string }) | undefined {
    const found = [...this.requireWorkSets().entries()]
      .filter(([, row]) => row.aiMemberId === agentId && row.runId === null && row.sessionId === null
        && (authorizedBy === undefined || row.authorizedBy === authorizedBy))
      .toSorted((left, right) => left[1].revision - right[1].revision)
      .at(-1)
    return found === undefined ? undefined : { id: found[0], ...found[1] }
  }

  /**
   * Find a private AI conversation owned by the requesting person.
   * @param agentId - AI member.
   * @param actorId - person who opened the conversation.
   * @returns the durable Session identity, or null when this person has not opened one.
   */
  getAgentConversation(agentId: string, actorId: string): string | null {
    return this.rows(this.requireWorkSets(), row => row.aiMemberId === agentId
      && row.authorizedBy === actorId && row.sessionId !== null && row.purpose === 'conversation')
      .toSorted((left, right) => left.createdAt.localeCompare(right.createdAt)).at(-1)?.sessionId ?? null
  }

  /**
   * List conversations this person may reuse with the same AI member.
   * @param agentId - member whose conversation history must be preserved.
   * @param actorId - original authorizer of each conversation or task session.
   * @returns distinct session identities and their current attempt, if any.
   */
  taskSessions(agentId: string, actorId: string): { sessionId: string; activeRunId: string | null }[] {
    const member = this.requireAgent(agentId)
    this.assertPageAction(member.pageId, actorId, 'comment')
    return this.sessionBindings(actorId).filter(binding => binding.agentId === agentId).map(({ sessionId }) => ({ sessionId,
      activeRunId: this.rows(this.requireRuns(), run => run.sessionId === sessionId && run.endedAt === null)[0]?.id ?? null }))
  }

  /**
   * Authorize reuse of an existing conversation for the same member and person, with no active task.
   * @param sessionId - actual existing conversation identity.
   * @param agentId - selected AI member.
   * @param actorId - original authorizing person.
   */
  assertTaskSession(sessionId: string, agentId: string, actorId: string): void {
    const candidate = this.taskSessions(agentId, actorId).find(item => item.sessionId === sessionId)
    if (candidate === undefined) throw new SpaceStateError('page/forbidden', 'the conversation belongs to another person or AI member')
    if (candidate.activeRunId !== null) throw new SpaceStateError('active-run', 'finish the current conversation task before starting another')
  }

  /**
   * Find the current attempt for a conversation, or its latest historical attempt.
   * @param sessionId - conversation identity.
   * @returns the active attempt when present; otherwise the latest stored attempt.
   */
  getSessionRun(sessionId: string): Stored<RunRecord> | undefined {
    const runs = this.rows(this.requireRuns(), run => run.sessionId === sessionId)
      .sort((left, right) => left.startedAt.localeCompare(right.startedAt))
    return runs.find(run => run.endedAt === null) ?? runs.at(-1)
  }

  /**
   * Read the latest scope explicitly bound to one conversation.
   * @param sessionId - durable conversation identity.
   * @returns the bound scope, or undefined when authorization has not been recorded.
   */
  getSessionWorkSet(sessionId: string): (WorkSetRecord & { id: string }) | undefined {
    const found = [...this.requireWorkSets().entries()]
      .filter(([, row]) => row.sessionId === sessionId && row.runId === null)
      .toSorted((left, right) => left[1].revision - right[1].revision)
      .at(-1)
    return found === undefined ? undefined : { id: found[0], ...found[1] }
  }

  /**
   * Resolve the work set bound to this attempt, independently of the owner's conversations.
   * @param runId - attempt whose current work set is required.
   * @returns the exact recorded work-set revision.
   */
  getRunWorkSet(runId: string): WorkSetRecord & { id: string } {
    const run = this.requireRun(runId)
    const found = [...this.requireWorkSets().entries()].find(([, row]) => row.runId === runId && row.revision === run.workSetRevision)
    if (found === undefined) throw new SpaceStateError('forbidden', 'this run has no work set')
    return { id: found[0], ...found[1] }
  }

  /**
   * A work set limits an agent who has one. An agent with no work set is unchanged.
   * @param agentId - agent id.
   * @param pageId - page id.
   * @returns whether this work set allows the page.
   */
  workSetAllows(agentId: string, pageId: string): boolean {
    const set = this.latestWorkSet(agentId)
    if (set === undefined) return false
    return set.readablePageIds.includes(pageId)
  }

  /**
   * Replace one task's plan and dependencies. A dependency cycle is refused.
   * @param taskPageId - task page.
   * @param items - plan items for the next revision.
   * @param dependsOn - tasks that must finish first.
   * @returns the new plan revision.
   */
  async savePlan(
    taskPageId: string,
    items: readonly { title: string; weight: number; countable: boolean; parentIndex: number | null; orderKey: string }[],
    dependsOn: readonly string[],
  ): Promise<number> {
    const page = this.requirePage(taskPageId)
    if (page.kind !== 'task') throw new SpaceStateError('not-a-task', 'only a task has a plan')
    if (this.dependencyCycle(page.spaceId, taskPageId, dependsOn)) throw new Error('dependency cycle')
    const current = this.requireTaskMeta().get(taskPageId)?.planRevision ?? 0
    const planRevision = current + 1
    const ids = items.map(() => randomUUID())
    for (const [index, item] of items.entries()) {
      const isParent = items.some(other => other.parentIndex === index)
      if (isParent && item.countable) throw new Error('a parent plan item cannot be countable')
      const id = ids[index]
      /* v8 ignore next -- every item is given an id before this loop */
      if (id === undefined) continue
      let parentItemId: string | null = null
      if (item.parentIndex !== null) {
        const parentId = ids[item.parentIndex]
        if (parentId === undefined) throw new Error('plan parent is missing')
        parentItemId = parentId
      }
      await this.requirePlanItems().put(id, {
        taskPageId,
        planRevision,
        parentItemId,
        title: item.title,
        weight: item.weight,
        countable: item.countable,
        state: 'pending',
        acceptedAt: null,
        acceptedBy: null,
        orderKey: item.orderKey,
      })
    }
    await this.requireWorkstreams().appendLegacyDependencies(taskPageId, dependsOn)
    await this.putTaskMeta(taskPageId, { planRevision })
    return planRevision
  }

  /**
   * Accept one plan item.
   * @param itemId - plan item id.
   * @param acceptedBy - principal.
   * @returns the stored item.
   */
  async acceptPlanItem(itemId: string, acceptedBy: string): Promise<Stored<PlanItemRecord>> {
    const item = this.requirePlanItems().get(itemId)
    if (item === undefined) throw new Error(`plan item '${itemId}' does not exist`)
    if (item.state === 'dropped') throw new Error('a dropped plan item cannot be accepted')
    const next: PlanItemRecord = { ...item, state: 'accepted', acceptedAt: new Date().toISOString(), acceptedBy }
    await this.requirePlanItems().put(itemId, next)
    return { id: itemId, ...next }
  }

  /**
   * Drop a plan item out of the progress denominator.
   * @param itemId - plan item id.
   * @returns the stored item.
   */
  async dropPlanItem(itemId: string): Promise<Stored<PlanItemRecord>> {
    const item = this.requirePlanItems().get(itemId)
    if (item === undefined) throw new Error(`plan item '${itemId}' does not exist`)
    const next: PlanItemRecord = { ...item, state: 'dropped', countable: false }
    await this.requirePlanItems().put(itemId, next)
    return { id: itemId, ...next }
  }

  /**
   * Record that a session considered a page. Opening a page uses `includedInPrompt: false`.
   * @param input - citation fields.
   * @returns the stored citation.
   */
  async cite(input: {
    spaceId: string
    sessionId: string | null
    sessionSeq?: number | null
    pageId: string | null
    revisionId: string | null
    relativePath: string | null
    purpose: CitationRecord['purpose']
    includedInPrompt: boolean
  }): Promise<Stored<CitationRecord>> {
    const id = randomUUID()
    const record: CitationRecord = { ...input, sessionSeq: input.sessionSeq ?? null, createdAt: new Date().toISOString() }
    await this.requireCitations().put(id, record)
    return { id, ...record }
  }

  /**
   * Declare a database on an organization page and its first table view.
   * @param pageId - organization page.
   * @param properties - column definitions.
   * @param actorId - principal authorized to edit this page.
   * @returns the database and view.
   */
  async defineDatabase(
    pageId: string,
    properties: readonly { name: string; type: DatabaseRecord['properties'][number]['type'] }[],
    actorId: string,
  ): Promise<{ database: DatabaseRecord; view: Stored<ViewRecord> }> {
    return this.exclusive('properties', async () => {
      const page = this.requirePage(pageId)
      this.assertPropertyEditor(pageId, actorId)
      if (this.requireDatabases().get(pageId) !== undefined) throw new SpaceStateError('page/revision-conflict', 'database already exists')
      if (page.kind !== 'organization') throw new Error('a database is an organization page')
      if (properties.length === 0) throw new Error('a database needs a property')
      const database: DatabaseRecord = {
        spaceId: page.spaceId,
        pageId,
        properties: properties.map(property => databaseProperty.parse({ ...property, id: randomUUID() })),
        revision: 0,
      }
      await this.updatePage(pageId, { organizationRole: 'database' })
      await this.requireDatabases().put(pageId, database)
      const view = await this.saveView({
        spaceId: page.spaceId,
        databasePageId: pageId,
        name: '表格',
        kind: 'table',
        filterPropertyId: null,
        filterEquals: null,
        sortPropertyId: null,
        groupPropertyId: null,
      })
      return { database, view }
    })
  }

  /**
   * Save one database view. Filtering and sorting do not change page status.
   * A kind needs a registered validator and a valid `config`. A `config` equal to the stored one of an unchanged kind
   * skips the property-reference check, so removing a property never blocks rewriting the view.
   * @param input - view fields.
   * @param viewId - existing view to update; omitted creates a view.
   * @param actorId - explicit remote writer; omitted only by already-authorized compound operations.
   * @param authorize - current operation authorization, checked inside the view write queue.
   * @returns the stored view.
   */
  async saveView(input: Omit<ViewRecord, 'showAssignee' | 'chartType' | 'chartPropertyId' | 'titleName' | 'titleIcon' | 'config'> & Partial<Pick<ViewRecord, 'showAssignee' | 'chartType' | 'chartPropertyId' | 'titleName' | 'titleIcon' | 'config'>>, viewId?: string, actorId?: string, authorize?: () => void): Promise<Stored<ViewRecord>> {
    return this.exclusive('views', async () => {
      authorize?.()
      if (actorId !== undefined) this.assertPageAction(input.databasePageId, actorId, 'write')
      const existing = viewId === undefined ? undefined : this.requireView(viewId)
      if (existing !== undefined && (existing.spaceId !== input.spaceId
        || existing.databasePageId !== input.databasePageId)) throw new SpaceStateError('page/forbidden', 'a view cannot change its database')
      const database = this.requireDatabases().get(input.databasePageId)
      if (database === undefined || database.spaceId !== input.spaceId) throw new SpaceStateError('page/not-found',
        'database does not exist in this space')
      const id = viewId ?? randomUUID()
      const kept = existing?.kind === input.kind ? existing.config : null
      const config = input.config !== undefined ? input.config : kept
      const carried = isDeepStrictEqual(config, kept)
      const properties = new Set(database.properties.map(property => property.id))
      const systemFields = new Set<string>(Object.values(databaseSystemFields))
      const check = this.viewKinds.check(input.kind, config,
        ref => carried || properties.has(ref) || systemFields.has(ref))
      if (!check.ok) {
        throw check.code === 'view/validator-failed'
          ? new SpaceStateError(check.code, check.message, { cause: check.cause })
          : new SpaceStateError(check.code, check.message)
      }
      const value = viewRecord.parse({ ...existing, ...input, config })
      await this.requireViews().put(id, value)
      return { id, ...value }
    })
  }

  /**
   * Remove a saved view after checking write access to its current database.
   * @param databasePageId - database open in the caller's view.
   * @param viewId - saved view to remove.
   * @param actorId - authorized Space member.
   * @returns whether a view was removed.
   */
  async deleteView(databasePageId: string, viewId: string, actorId: string): Promise<boolean> {
    return this.exclusive('views', async () => {
      this.assertPageAction(databasePageId, actorId, 'write')
      const view = this.requireViews().get(viewId)
      if (view === undefined) return false
      if (view.databasePageId !== databasePageId) throw new SpaceStateError('page/forbidden', 'the view belongs to another database')
      await this.requireViews().delete(viewId)
      this.changed(view.spaceId, 'view-deleted')
      return true
    })
  }

  /**
   * Add a saved-view kind that the Host accepts on write.
   * Saved views of a kind without a registered validator stay stored unchanged and cannot be rewritten.
   * @param kind - lowercase kebab-case kind name; built-in and already registered kinds are refused.
   * @param spec - configuration validator and property-reference locations.
   * @returns disposer that removes the kind; its saved views stay stored.
   */
  registerViewKind(kind: string, spec: ViewKindSpec): () => void {
    return this.viewKinds.register(kind, spec)
  }

  /**
   * Set a page property after checking current authorization and the displayed value.
   * @param pageId - page with an own or inherited property.
   * @param propertyId - definition id.
   * @param text - next stored value; an empty string clears its visible content.
   * @param actorId - principal writing the value.
   * @param expectedText - displayed value, or null when no value has been stored.
   * @param previewId - reviewed operation, or null to request a preview when required.
   * @param authorize - current operation authorization, checked inside the property queue and before storage.
   * @returns the stored outcome or pending preview.
   */
  async setProperty(pageId: string, propertyId: string, text: string, actorId: string, expectedText: string | null,
    previewId: string | null = null, authorize?: () => void): Promise<PropertyValueResult> {
    return this.setPropertyRecord(pageId, propertyId, text, actorId, expectedText, previewId, authorize)
  }

  /**
   * Admit a property write under the current peer and page permissions.
   * A later revocation does not cancel the admitted storage transaction.
   * @param pageId - page with an own or inherited property.
   * @param propertyId - definition id.
   * @param text - next property value.
   * @param actorId - principal writing the value.
   * @param expectedText - displayed value, or null when no value has been stored.
   * @param previewId - existing confirmation, or null to request a preview if required.
   * @param authorize - synchronous peer and operation check repeated inside the Space write queue.
   * @returns the stored outcome or pending preview.
   */
  async [setAuthorizedSpaceProperty](pageId: string, propertyId: string, text: string, actorId: string, expectedText: string | null,
    previewId: string | null, authorize: () => void): Promise<PropertyValueResult> {
    return this.setPropertyRecord(pageId, propertyId, text, actorId, expectedText, previewId, authorize)
  }

  private async setPropertyRecord(pageId: string, propertyId: string, text: string, actorId: string, expectedText: string | null,
    previewId: string | null, authorize?: () => void): Promise<PropertyValueResult> {
    return this.exclusive('properties', async () => {
      authorize?.()
      const page = this.requirePage(pageId)
      const key = `${pageId}\0${propertyId}`
      const checkWrite = (): string | null => {
        this.assertPropertyEditor(pageId, actorId)
        const definition = this.writablePropertyDefinitions(pageId).find(property => property.id === propertyId)
        if (definition === undefined) {
          throw new SpaceStateError('page/not-found', `property '${propertyId}' does not belong to this page`)
        }
        assertPropertyText(definition, text)
        const current = this.requirePropertyValues().get(key)?.text ?? null
        if (current !== expectedText) throw new SpaceStateError('page/revision-conflict', 'property value changed; refresh before saving')
        return current
      }
      let written = false
      let previous: string | null = null
      try {
        const current = checkWrite()
        if (current === text && previewId === null) return { stored: true, previewId: null }
        const preview = await this.confirmPropertyEdit(pageId, actorId, {
          kind: 'property-value', propertyId, text, expectedText,
        }, previewId)
        if (authorize !== undefined) {
          await this.requireDomain().transaction((tx) => {
            authorize()
            checkWrite()
            if (preview === null) tx.table('property_values').put(key, { pageId, propertyId, text })
          })
        } else if (preview === null) {
          await this.requirePropertyValues().put(key, { pageId, propertyId, text })
        }
        if (preview !== null) return { stored: false, previewId: preview }
        written = true
        previous = current
        await this.note(page.spaceId, 'set-property', actorId, 'succeeded', [{ targetId: pageId, result: 'written', message: 'property saved' }],
          [], previewId)
      } catch (error) {
        await this.recordOperationFailure(page.spaceId, 'set-property', actorId, pageId, error,
          written ? [{ targetId: pageId, result: 'written', message: 'property saved', status: 'succeeded', errorCode: null }] : [], [], previewId)
        throw error
      }
      try {
        await this.dispatchPropertyTriggers(pageId, page, propertyId, text, 'property-automation')
      } finally {
        this.changed(page.spaceId, 'property')
        this.ctx.emit('space/record-event', {
          spaceId: page.spaceId, pageId, kind: 'property-changed', actorId, propertyId, from: previous, to: text,
        })
      }
      return { stored: true, previewId: null }
    })
  }

  /**
   * Create or update a page-owned definition or an inherited database column.
   * @param input - owning page, schema revision, authorization, and replacement fields.
   * @returns the stable property id and new schema revision, or a preview without a mutation.
   */
  async savePropertyDefinition(input: PropertyDefinitionRequest): Promise<PropertyDefinitionResult> {
    return this.editPropertyDefinitions(input, 'save-property-definition', 'saving', async (page, current, completed) => {
      if (input.propertyId !== undefined && !current.properties.some(property => property.id === input.propertyId)) {
        throw new SpaceStateError('page/not-found', 'property definition does not exist')
      }
      const previous = current.properties.find(property => property.id === input.propertyId)
      const icon = input.icon === undefined ? previous?.icon : input.icon
      const keepsOptions = previous?.options !== undefined && (input.type === 'select' || input.type === 'multi-select')
      const property = databaseProperty.parse({ id: input.propertyId ?? randomUUID(), name: input.name.trim(), type: input.type, icon,
        ...(input.type === 'member' ? { multiple: input.multiple ?? false } : {}),
        ...(keepsOptions ? { options: previous.options } : {}) })
      const preview = await this.confirmPropertyEdit(input.pageId, input.actorId, {
        kind: 'property-definition-save', scope: input.scope, propertyId: input.propertyId ?? null,
        name: input.name, type: input.type, ...(property.multiple === undefined ? {} : { multiple: property.multiple }),
        icon: icon ?? null, expectedRevision: input.expectedRevision,
      }, input.previewId ?? null)
      if (preview !== null) return { previewId: preview, propertyId: null, revision: null }
      const properties = input.propertyId === undefined ? [...current.properties, property]
        : current.properties.map(previous => previous.id === property.id ? property : previous)
      const revision = current.revision + 1
      await this.storePropertySchema(input.pageId, input.scope, properties, revision)
      completed.push({ targetId: input.pageId, result: 'written', message: 'property definition saved', status: 'succeeded', errorCode: null })
      await this.note(page.spaceId, 'save-property-definition', input.actorId, 'succeeded', [{ targetId: input.pageId,
        result: 'written', message: `property ${property.id} saved` }], [], input.previewId ?? null)
      this.changed(page.spaceId, 'property-definition')
      return { propertyId: property.id, revision, previewId: null }
    })
  }

  /**
   * Remove a definition, its values, and database view or automation references.
   * @param input - owning page, definition, authorization, and displayed schema revision.
   * @returns the new schema revision, or a preview without a mutation.
   */
  async removePropertyDefinition(input: RemovePropertyDefinitionRequest): Promise<RemovePropertyDefinitionResult> {
    return this.editPropertyDefinitions(input, 'remove-property-definition', 'deleting', async (page, current, completed) => {
      if (!current.properties.some(property => property.id === input.propertyId)) {
        throw new SpaceStateError('page/not-found', 'property definition does not exist')
      }
      const preview = await this.confirmPropertyEdit(input.pageId, input.actorId, {
        kind: 'property-definition-remove', scope: input.scope, propertyId: input.propertyId,
        expectedRevision: input.expectedRevision,
      }, input.previewId ?? null)
      if (preview !== null) return { previewId: preview, revision: null }
      const revision = current.revision + 1
      for (const [key, value] of this.requirePropertyValues().entries()) {
        if (value.propertyId !== input.propertyId) continue
        await this.requirePropertyValues().delete(key)
        completed.push({ targetId: value.pageId, result: 'written', message: 'property value removed', status: 'succeeded', errorCode: null })
      }
      for (const [key, trigger] of this.requireTriggers().entries()) {
        if (trigger.propertyId !== input.propertyId) continue
        await this.requireTriggers().delete(key)
        completed.push({ targetId: input.pageId, result: 'written', message: 'property trigger removed', status: 'succeeded', errorCode: null })
      }
      for (const [viewId, view] of this.requireViews().entries()) {
        if (view.databasePageId !== input.pageId || input.scope !== 'database') continue
        await this.requireViews().put(viewId, { ...view,
          filterPropertyId: view.filterPropertyId === input.propertyId ? null : view.filterPropertyId,
          filterEquals: view.filterPropertyId === input.propertyId ? null : view.filterEquals,
          sortPropertyId: view.sortPropertyId === input.propertyId ? null : view.sortPropertyId,
          groupPropertyId: view.groupPropertyId === input.propertyId ? null : view.groupPropertyId,
          chartPropertyId: view.chartPropertyId === input.propertyId ? null : view.chartPropertyId })
      }
      await this.storePropertySchema(input.pageId, input.scope,
        current.properties.filter(property => property.id !== input.propertyId), revision)
      completed.push({ targetId: input.pageId, result: 'written', message: 'property definition removed', status: 'succeeded', errorCode: null })
      await this.note(page.spaceId, 'remove-property-definition', input.actorId, 'succeeded', completed, [], input.previewId ?? null)
      this.changed(page.spaceId, 'property-definition')
      return { revision, previewId: null }
    })
  }

  /**
   * Run one serialized definition edit after rechecking the editor and the displayed schema revision,
   * and record a failed operation receipt when it throws.
   */
  private editPropertyDefinitions<T>(
    input: {
      readonly pageId: string
      readonly actorId: string
      readonly scope: 'page' | 'database'
      readonly expectedRevision: number
      readonly previewId?: string | null | undefined
    },
    operation: 'save-property-definition' | 'remove-property-definition',
    verb: 'saving' | 'deleting',
    edit: (page: PageRecord, current: { properties: DatabaseRecord['properties']; revision: number },
      completed: ReceiptRecord['items']) => Promise<T>,
  ): Promise<T> {
    return this.exclusive('properties', async () => {
      const page = this.requirePage(input.pageId)
      const completed: ReceiptRecord['items'] = []
      try {
        this.assertPropertyEditor(input.pageId, input.actorId)
        const current = this.propertySchema(input.pageId, input.scope)
        if (current.revision !== input.expectedRevision) {
          throw new SpaceStateError('page/revision-conflict', `property definitions changed; refresh before ${verb}`)
        }
        return await edit(page, current, completed)
      } catch (error) {
        await this.recordOperationFailure(
          page.spaceId, operation, input.actorId, input.pageId, error, completed, [], input.previewId ?? null)
        throw error
      }
    })
  }

  private async confirmPropertyEdit(pageId: string, actorId: string, payload: PreviewRecord['payload'],
    previewId: string | null): Promise<string | null> {
    const page = this.requirePage(pageId)
    const ownSchema = this.propertySchema(pageId, 'page')
    const database = this.requireDatabases().get(pageId)
    const parentDatabase = page.parentId === null ? undefined : this.requireDatabases().get(page.parentId)
    return this.consumeConfirm(page.spaceId, 'edit', actorId, pageId, previewId, {
      targetSpaceId: null, parentId: null, granteePrincipalId: null, actions: [], expiresAt: null,
      payload: {
        ...payload, pageMetadata: { ...page, project: projectForConfirmation(page.project) },
        ownSchemaRevision: ownSchema.revision,
        databaseSchemaRevision: database?.revision ?? null, inheritedSchemaRevision: parentDatabase?.revision ?? null,
        values: this.rows(this.requirePropertyValues(), value => value.pageId === pageId
          || (payload.scope === 'database' && value.propertyId === payload.propertyId))
          .map(value => ({ pageId: value.pageId, propertyId: value.propertyId, text: value.text }))
          .sort((left, right) => left.pageId.localeCompare(right.pageId) || left.propertyId.localeCompare(right.propertyId)) },
    })
  }

  private assertPropertyEditor(pageId: string, actorId: string): void {
    this.assertPageAction(pageId, actorId, 'write')
    const page = this.requirePage(pageId)
    if (page.lifecycle !== 'active' || page.locked) throw new SpaceStateError('page/forbidden', 'property editing requires an active, unlocked page')
  }

  private propertySchema(pageId: string, scope: 'page' | 'database'):
  { properties: DatabaseRecord['properties']; revision: number } {
    if (scope === 'database') {
      const database = this.requireDatabases().get(pageId)
      if (database === undefined) throw new SpaceStateError('page/not-found', 'page is not a database')
      return database
    }
    const meta = this.requirePageMeta().get(pageId)
    return { properties: meta?.properties ?? [], revision: meta?.propertyRevision ?? 0 }
  }

  private async storePropertySchema(pageId: string, scope: 'page' | 'database', properties: DatabaseRecord['properties'], revision: number): Promise<void> {
    if (scope === 'database') {
      const database = this.requireDatabases().get(pageId)
      if (database === undefined) throw new SpaceStateError('page/not-found', 'page is not a database')
      await this.requireDatabases().put(pageId, { ...database, properties, revision })
    } else {
      const previous = this.requirePageMeta().get(pageId)
      await this.requirePageMeta().put(pageId, { verified: false, createdBy: this.requirePage(pageId).createdBy,
        audience: 'space', ...previous, properties, propertyRevision: revision })
    }
  }

  private async copyPageProperties(sourcePageId: string, targetPageId: string): Promise<void> {
    await this.exclusive('properties', async () => {
      const source = this.requirePage(sourcePageId)
      const target = this.requirePage(targetPageId)
      const inherited = new Set(source.parentId !== null && source.parentId === target.parentId
        ? this.requireDatabases().get(source.parentId)?.properties.map(property => property.id) ?? [] : [])
      const definitions = this.pagePropertyDefinitions(sourcePageId).map(property => ({ sourceId: property.id,
        property: { ...property, id: inherited.has(property.id) ? property.id : randomUUID() } }))
      const ownProperties = definitions.filter(definition => !inherited.has(definition.sourceId)).map(definition => definition.property)
      if (ownProperties.length > 0) await this.storePropertySchema(targetPageId, 'page', ownProperties, 1)
      for (const definition of definitions) {
        const value = this.requirePropertyValues().get(`${sourcePageId}\0${definition.sourceId}`)
        if (value === undefined) continue
        const propertyId = definition.property.id
        await this.requirePropertyValues().put(`${targetPageId}\0${propertyId}`, { pageId: targetPageId, propertyId, text: value.text })
      }
      const database = this.requireDatabases().get(sourcePageId)
      if (database !== undefined) {
        const mappedColumns = database.properties.map(property => ({ sourceId: property.id, property: { ...property, id: randomUUID() } }))
        const columns = new Map(mappedColumns.map(column => [column.sourceId, column.property.id]))
        await this.requireDatabases().put(targetPageId, { spaceId: target.spaceId, pageId: targetPageId, revision: 0,
          properties: mappedColumns.map(column => column.property) })
        for (const [, view] of this.requireViews().entries()) {
          if (view.databasePageId !== sourcePageId) continue
          await this.requireViews().put(randomUUID(), { ...view, spaceId: target.spaceId, databasePageId: targetPageId,
            config: this.viewKinds.rename(view.kind, view.config, ref => columns.get(ref) ?? ref),
            filterPropertyId: view.filterPropertyId === null ? null : columns.get(view.filterPropertyId) ?? null,
            sortPropertyId: view.sortPropertyId === null ? null : columns.get(view.sortPropertyId) ?? null,
            groupPropertyId: view.groupPropertyId === null ? null : columns.get(view.groupPropertyId) ?? null,
            chartPropertyId: view.chartPropertyId === null ? null : columns.get(view.chartPropertyId) ?? null })
        }
      }
      this.changed(target.spaceId, 'property-copy')
    })
  }

  private pagePropertyDefinitions(pageId: string): DatabaseRecord['properties'] {
    const page = this.requirePage(pageId)
    return [...this.propertySchema(pageId, 'page').properties,
      ...(page.parentId === null ? [] : this.requireDatabases().get(page.parentId)?.properties ?? [])]
  }

  /**
   * Definitions a property value can be written under: the stored ones plus, for a task, the standard Estimate and
   * Start definitions it does not store.
   */
  private writablePropertyDefinitions(pageId: string): DatabaseRecord['properties'] {
    const stored = this.pagePropertyDefinitions(pageId)
    if (this.requirePage(pageId).kind !== 'task') return stored
    return [...stored, ...STANDARD_TASK_PROPERTIES.filter(standard => !stored.some(property => property.id === standard.id))]
  }

  /**
   * Dispatch a configured button operation after checking the invoking principal.
   * @param pageId - database row.
   * @param propertyId - button property with a preauthorized trigger.
   * @param actorId - principal invoking the operation.
   */
  async executePropertyButton(pageId: string, propertyId: string, actorId: string): Promise<void> {
    const page = this.requirePage(pageId)
    this.assertPageAction(pageId, actorId, 'write')
    if (page.lifecycle !== 'active') throw new SpaceStateError('page/forbidden', 'button requires an active page')
    const database = page.parentId === null ? undefined : this.requireDatabases().get(page.parentId)
    const localProperty = this.requirePageMeta().get(pageId)?.properties.find(item => item.id === propertyId)
    const property = localProperty ?? database?.properties.find(item => item.id === propertyId)
    const ownerId = localProperty === undefined ? page.parentId : pageId
    if (property?.type !== 'button') throw new Error('property is not a button on this database')
    if (![...this.requireTriggers().entries()].map(([, trigger]) => trigger).some(trigger => trigger.databasePageId === ownerId
      && trigger.propertyId === propertyId)) throw new Error('button has no authorized operation configured')
    await this.dispatchPropertyTriggers(pageId, page, propertyId,
      `Execute button "${property.name}" on row "${page.title}".`, 'property-button')
    this.changed(page.spaceId, 'property-button')
    this.ctx.emit('space/record-event', { spaceId: page.spaceId, pageId, kind: 'button-pressed', actorId, propertyId })
  }

  private async dispatchPropertyTriggers(pageId: string, page: PageRecord, propertyId: string, text: string,
    operation: 'property-automation' | 'property-button'): Promise<void> {
    const failures: unknown[] = []
    for (const [triggerId, trigger] of this.requireTriggers().entries()) {
      if ((trigger.databasePageId !== page.parentId && trigger.databasePageId !== pageId) || trigger.propertyId !== propertyId) continue
      try {
        if (trigger.authorizedBy === null) throw new SpaceStateError('page/forbidden', 'automation requires renewed authorization')
        this.assertPageAction(pageId, trigger.authorizedBy, 'read')
        this.assertPageAction(pageId, trigger.authorizedBy, 'comment')
        const agent = this.requireAgent(trigger.agentId)
        if (agent.spaceId !== page.spaceId) throw new SpaceStateError('page/forbidden', 'automation agent belongs to another space')
        const result = await this.addComment({
          pageId, revisionId: page.headRevisionId, anchor: propertyId, anchorUnit: 'cell',
          body: `@${agent.name} ${text}`, authorId: trigger.authorizedBy,
        })
        await this.note(page.spaceId, operation, trigger.authorizedBy, 'succeeded', [{
          targetId: pageId, result: 'written', message: `queued comment ${result.comment.id} for trigger ${triggerId}`,
        }])
      } catch (error) {
        failures.push(error)
        await this.note(page.spaceId, operation, trigger.authorizedBy ?? 'owner', 'partial', [
          ...(operation === 'property-automation'
            ? [{ targetId: pageId, result: 'written' as const, message: `property ${propertyId} saved` }] : []),
          { targetId: pageId, result: 'conflict', status: 'failed', errorCode: 'automation/dispatch-failed',
            message: error instanceof Error ? error.message : 'automation dispatch failed' },
        ])
      }
    }
    if (failures.length > 0) throw new AggregateError(failures, operation === 'property-automation'
      ? 'property saved but automation dispatch failed' : 'button operation failed to dispatch')
  }

  /**
   * Read the stored fields of a page that automation conditions compare, without an access check.
   * Callers recheck the acting principal with {@link SpaceRegistry.assertPageAction}.
   * @param pageId - page to read.
   * @returns the snapshot, or undefined when no page has that id.
   */
  recordSnapshot(pageId: string): SpaceRecordSnapshot | undefined {
    const page = this.requirePages().get(pageId)
    if (page === undefined) return undefined
    const properties: Record<string, string> = {}
    for (const [, value] of this.requirePropertyValues().entries()) {
      if (value.pageId === pageId) properties[value.propertyId] = value.text
    }
    return {
      id: pageId, spaceId: page.spaceId, parentId: page.parentId, title: page.title, kind: page.kind, lifecycle: page.lifecycle,
      status: page.status, assigneeAgentId: page.assigneeAgentId, dueAt: page.dueAt, tags: page.tags, createdBy: page.createdBy, properties,
    }
  }

  /**
   * List the stored property automations and button triggers of a space for trusted Host code.
   * @param spaceId - space whose triggers to list.
   * @returns every trigger whose database page belongs to the space.
   */
  listPropertyTriggers(spaceId: string): SpacePropertyTrigger[] {
    return this.rows(this.requireTriggers(), trigger => trigger.spaceId === spaceId).map(trigger => ({
      ...trigger,
      button: [
        ...(this.requireDatabases().get(trigger.databasePageId)?.properties ?? []),
        ...(this.requirePageMeta().get(trigger.databasePageId)?.properties ?? []),
      ].some(item => item.id === trigger.propertyId && item.type === 'button'),
    }))
  }

  /**
   * Child pages of a database after the view's filter and sort.
   * @param viewId - view id.
   * @returns matching pages.
   */
  databaseRows(viewId: string): Stored<PageRecord>[] {
    const view = this.requireView(viewId)
    const rows = this.listPages(view.spaceId).filter(page => page.parentId === view.databasePageId && page.lifecycle === 'active')
    const filterId = view.filterPropertyId
    const filtered = filterId === null
      ? rows
      : rows.filter(page => this.propertyText(page.id, filterId) === view.filterEquals)
    const sortId = view.sortPropertyId
    const direction = view.sortDirection === 'desc' ? -1 : 1
    return filtered.toSorted((left, right) => {
      const leftText = sortId === null ? left.title : this.propertyText(left.id, sortId)
      const rightText = sortId === null ? right.title : this.propertyText(right.id, sortId)
      return direction * leftText.localeCompare(rightText)
    })
  }

  /**
   * Count row text for a chart. The chart does not edit rows.
   * @param viewId - view id.
   * @param propertyId - property to count.
   * @returns text and count pairs.
   */
  databaseCounts(viewId: string, propertyId: string): { text: string; count: number }[] {
    const counts = new Map<string, number>()
    for (const page of this.databaseRows(viewId)) {
      const text = this.propertyText(page.id, propertyId)
      counts.set(text, (counts.get(text) ?? 0) + 1)
    }
    return [...counts.entries()].map(([text, count]) => ({ text, count }))
  }

  /**
   * Create a row from a form view.
   * @param databasePageId - database page.
   * @param title - row title.
   * @param values - property text.
   * @param actorId - signed-in principal, or null.
   * @returns the new page.
   */
  async submitForm(
    databasePageId: string,
    title: string,
    values: readonly { propertyId: string; text: string }[],
    actorId: string | null,
  ): Promise<Stored<PageRecord>> {
    const database = this.requireDatabases().get(databasePageId)
    if (database === undefined) throw new Error('database does not exist')
    this.requireEditor(database.spaceId, actorId)
    const created = await this.createPage({
      spaceId: database.spaceId,
      title,
      kind: 'content',
      bodyKind: 'prose',
      mediaType: 'text/plain',
      parentId: databasePageId,
      ...(actorId === null ? {} : { actorId }),
    })
    await this.exclusive('properties', async () => {
      this.assertPropertyEditor(created.page.id, actorId ?? 'owner')
      const definitions = this.pagePropertyDefinitions(created.page.id)
      for (const value of values) {
        const definition = definitions.find(property => property.id === value.propertyId)
        if (definition === undefined) throw new SpaceStateError('page/not-found', 'form property no longer exists')
        assertPropertyText(definition, value.text)
      }
      for (const value of values) {
        await this.requirePropertyValues().put(`${created.page.id}\0${value.propertyId}`, {
          pageId: created.page.id, propertyId: value.propertyId, text: value.text,
        })
        await this.dispatchPropertyTriggers(created.page.id, created.page, value.propertyId, value.text, 'property-automation')
      }
      this.changed(database.spaceId, 'property')
    })
    return created.page
  }

  /**
   * Mark a wiki page verified.
   * @param pageId - page id.
   * @param verified - whether a person has checked it.
   * @param createdBy - principal, or null.
   * @returns the stored meta.
   */
  async setPageMeta(pageId: string, verified: boolean, createdBy: string | null): Promise<PageMetaRecord & { pageId: string }> {
    return this.exclusive('properties', async () => {
      this.requirePage(pageId)
      const previous = this.requirePageMeta().get(pageId)
      const record = { properties: [], propertyRevision: 0, ...previous, verified, createdBy, audience: previous?.audience ?? 'space' as const }
      await this.requirePageMeta().put(pageId, record)
      return { pageId, ...record }
    })
  }

  /**
   * Execute one authorized command with a durable exact-result receipt.
   * Authorization is rechecked on replay; an interrupted or failed pending command is never repeated automatically.
   * @param input - trusted command scope and stable request identity.
   * @param authorize - current permissions and access to a supplied cached result; must not mutate state or compare old revisions.
   * @param execute - mutation producing a lossless JSON result.
   * @param precondition - first-attempt validation before reservation; omitted on committed replay.
   * @returns the committed result; a pending outcome rejects with `command/outcome-unknown`.
   */
  runNativeCommand(input: NativeCommandRequest, authorize: (cachedResult?: JsonValue) => void, execute: () => Promise<JsonValue>,
    precondition?: () => void | Promise<void>): Promise<JsonValue> {
    return executeNativeCommand(this.ready(this.nativeCommands), input, authorize, execute,
      (key, operation) => this.exclusive(key, operation), precondition)
  }

  /**
   * Inspect an exact native command receipt from trusted Host orchestration without executing work.
   * @param input - retained space, authorizing actor, and request identity.
   * @returns detached receipt; undefined means unreserved, while pending retains an unknown outcome.
   */
  nativeCommandReceipt(input: Pick<NativeCommandRequest, 'spaceId' | 'actorId' | 'requestId'>): NativeCommandRecord | undefined {
    return readNativeCommand(this.ready(this.nativeCommands), input)
  }

  /** @returns initialized project and plan operations. */
  private requireWorkstreams(): WorkstreamLedger { return this.ready(this.workstreams) }

  /**
   * Apply one logical project mutation; request retries do not repeat the mutation.
   * @param input - project mutation with durable request identity.
   * @param authorize - optional live delegation check; omitted for trusted host calls.
   * @returns current authorized project overview.
   */
  applyProject(input: ProjectApplyRequest, authorize?: () => void): Promise<ProjectOverview> {
    return this.requireWorkstreams().applyProject(input, authorize)
  }

  /**
   * File an unassigned queued task in the Space's reserved Inbox project.
   * The first capture creates the project with the supplied title. A failed task write can leave that project
   * available for retry. Reuse the request id with the same task title after an unknown outcome.
   * @param input - Space, actor, request identity, task title, and first-use project title.
   * @param authorize - current authority check before preparing or publishing either page.
   * @returns the task page and its reserved project identity.
   */
  captureTask(input: {
    readonly spaceId: string
    readonly actorId: string
    readonly requestId: string
    readonly title: string
    readonly inboxProjectTitle: string
  }, authorize?: () => void): Promise<{ readonly id: string; readonly projectId: string }> {
    return this.createInboxTask(input, authorize).then(({ page, projectId }) => ({ id: page.id, projectId }))
  }

  /**
   * File an Inbox task with its initial agreement and body.
   * @param input - checked Space and actor, retry identity, and the task fields.
   * @param authorize - optional live delegation check.
   * @returns the created task, body revision, and reserved project identity.
   */
  createInboxTask(input: {
    readonly spaceId: string
    readonly actorId: string
    readonly requestId: string
    readonly title: string
    readonly inboxProjectTitle: string
    readonly text?: string | null
    readonly assigneeAgentId?: string | null
    readonly taskAgreement?: NonNullable<CreatePageInput['taskAgreement']>
  }, authorize?: () => void): Promise<{ page: Stored<PageRecord>; revision: Stored<RevisionRecord>; projectId: string }> {
    return this.exclusive(`inbox-capture:${input.spaceId}`, async () => {
      const projectId = await this.ensureInboxProject(input, authorize)
      const requestId = `inbox-capture:${input.requestId}`
      const created = await this.createPage({
        spaceId: input.spaceId,
        actorId: input.actorId,
        requestId,
        title: input.title,
        kind: 'task',
        bodyKind: 'prose',
        mediaType: input.taskAgreement === undefined ? 'text/markdown' : 'text/plain',
        initialTaskProjectId: projectId,
        ...(input.text === undefined ? {} : { text: input.text }),
        ...(input.assigneeAgentId === undefined ? {} : { assigneeAgentId: input.assigneeAgentId }),
        ...(input.taskAgreement === undefined
          ? { status: 'queued' as const, plannedTask: { objective: input.title, acceptanceCriteria: '' } }
          : { taskAgreement: { ...input.taskAgreement, requestId } }),
      }, authorize)
      return { ...created, projectId }
    })
  }

  /**
   * Publish an unassigned private draft in the reserved Inbox project. A retry accepts known translated
   * titles for the same draft and returns a previously published unfiled draft without moving it.
   * @param input - checked Space, author, stable creation request, draft body, and first-use project title.
   * @param authorize - current authority check before publishing the project or the draft.
   * @returns the draft page and its head revision.
   */
  createInboxDraft(input: {
    readonly spaceId: string
    readonly actorId: string
    readonly requestId: string
    readonly title: string
    readonly inboxProjectTitle: string
    readonly text: string
    /** Titles the caller may have used for the same request in another language. */
    readonly retryTitles: readonly string[]
  }, authorize?: () => void): Promise<{ page: Stored<PageRecord>; revision: Stored<RevisionRecord> }> {
    return this.exclusive(`inbox-capture:${input.spaceId}`, async () => {
      const projectId = await this.ensureInboxProject(input, authorize)
      return this.createPageRecord({
        spaceId: input.spaceId, actorId: input.actorId, requestId: input.requestId,
        title: input.title, text: input.text, kind: 'task', bodyKind: 'prose', mediaType: 'text/markdown',
        audience: 'private', status: 'draft', initialTaskProjectId: projectId,
      }, undefined, undefined, undefined, authorize, input.retryTitles)
    })
  }

  private async ensureInboxProject(input: {
    readonly spaceId: string
    readonly actorId: string
    readonly inboxProjectTitle: string
  }, authorize?: () => void): Promise<string> {
    authorize?.()
    this.assertDestination(input.spaceId, null, input.actorId)
    const existing = this.rows(this.requirePages(), page => page.spaceId === input.spaceId && page.project?.purpose === 'inbox')[0]
    return existing?.id ?? (await this.createPage({
      spaceId: input.spaceId,
      actorId: input.actorId,
      requestId: 'reserved:inbox-project',
      title: input.inboxProjectTitle,
      kind: 'organization',
      organizationRole: 'project',
      bodyKind: 'prose',
      mediaType: 'text/markdown',
      initialProject: {
        spaceId: input.spaceId,
        purpose: 'inbox',
        revision: 1,
        description: '',
        health: 'unknown',
        leadPersonId: input.actorId,
        memberPersonIds: [input.actorId],
        agentBindings: [],
        resourceRefs: [],
        status: 'active',
        requests: [],
      },
    }, authorize)).page.id
  }

  /**
   * Read a logical project using current page access.
   * @param projectId - project page identity.
   * @param actorId - authenticated principal.
   * @param scope - optional additional current page restriction for delegated callers.
   * @returns authorized project overview.
   */
  projectOverview(projectId: string, actorId: string, scope?: (pageId: string) => boolean): ProjectOverview {
    const overview = this.requireWorkstreams().projectOverview(projectId, actorId, scope)
    return { ...overview, delivery: this.ready(this.deliveryBaselines).summary(projectId, actorId) }
  }

  /**
   * List logical projects independently of directory mounts.
   * @param spaceId - containing space.
   * @param actorId - authenticated principal.
   * @param scope - optional additional current page restriction for delegated callers.
   * @returns currently readable logical projects.
   */
  listProjects(spaceId: string, actorId: string, scope?: (pageId: string) => boolean): ProjectOverview[] {
    return this.requireWorkstreams().listProjects(spaceId, actorId, scope)
  }

  /**
   * Mutate a formal plan without creating tasks or starting execution.
   * @param input - formal plan action and expected revision.
   * @param authorize - optional live delegation check; omitted for trusted host calls.
   * @param source - trusted Host marker for an Agent-authored task draft.
   * @returns current authorized plan history; unchanged content and repeated activation retain its revision.
   */
  applyPlan(input: PlanApplyRequest, authorize?: () => void, source?: 'task_agent'): Promise<StructuredPlanState> {
    return this.requireWorkstreams().applyPlan(input, authorize, source)
  }

  /**
   * Read a formal plan with its immutable content and activation history.
   * @param ownerPageId - project or task page.
   * @param actorId - authenticated principal.
   * @returns formal plan state, initially revision zero.
   */
  structuredPlan(ownerPageId: string, actorId: string): StructuredPlanState {
    return this.requireWorkstreams().structuredPlan(ownerPageId, actorId)
  }

  /**
   * Read the caller's retained receipt without exposing other plan request identities.
   * @param ownerPageId - task or project page, checked for current read access.
   * @param actorId - authenticated principal recorded on the mutation.
   * @param requestId - exact durable mutation identity.
   * @returns a detached receipt, or undefined when no caller-owned receipt exists.
   */
  structuredPlanRequestReceipt(ownerPageId: string, actorId: string, requestId: string): StructuredPlanRequestReceipt | undefined {
    return this.requireWorkstreams().structuredPlanRequestReceipt(ownerPageId, actorId, requestId)
  }

  /**
   * Replace task project associations or explicit prerequisite requirements after DAG validation.
   * @param input - task association replacement and expected revision.
   * @param authorize - optional live delegation check; omitted for trusted host calls.
   * @returns authorized task associations.
   */
  relateTask(input: TaskRelationsRequest, authorize?: () => void): Promise<TaskRelations> {
    return this.exclusive('run-state', async () => {
      const relations = await this.requireWorkstreams().relateTask(input, authorize)
      const blockedReason = this.requireTaskMeta().get(input.taskPageId)?.blockedReason
      const edges = this.requireWorkstreams().dependencies(this.requirePage(input.taskPageId).spaceId)
        .filter(edge => edge.fromTaskPageId === input.taskPageId)
      if (typeof blockedReason === 'object' && blockedReason?.code === 'dependency'
        && edges.length === relations.dependencies.length
        && relations.dependencies.every(item => this.isTaskDependencySatisfied(item, input.actorId))) {
        await this.putTaskMeta(input.taskPageId, { blockedReason: null })
      }
      return relations
    })
  }

  /**
   * Evaluate the same current prerequisite facts used at task launch.
   * Native acceptance requires matching committed run, acceptance and task facts with current retained candidates.
   * Tasks without native execution history retain manual completion semantics.
   * @param dependency - prerequisite task and required completion stage.
   * @param actorId - principal allowed to read the prerequisite task.
   * @returns whether the current task state and run satisfy the requirement.
   */
  isTaskDependencySatisfied(dependency: TaskDependency, actorId: string): boolean {
    this.assertPageAction(dependency.taskId, actorId, 'read')
    const page = this.requirePage(dependency.taskId)
    if (page.lifecycle !== 'active' || page.kind !== 'task') return false
    const meta = this.requireTaskMeta().get(dependency.taskId)
    const acceptedRunId = meta?.acceptedRunId
    const manual = meta?.acceptedRunId == null && meta?.recheckRequired !== true && page.status === 'done'
      && page.assigneeAgentId === null && this.getPrincipal(meta?.ownerPrincipalId ?? '')?.kind !== 'agent'
      && this.getPrincipal(meta?.ownerPrincipalId ?? '')?.kind !== 'automation'
      && !this.rows(this.requireRuns(), run => run.taskPageId === dependency.taskId).length
    const accepted = this.taskAcceptance(dependency.taskId).current || manual
    if (dependency.requires === 'accepted') return accepted
    const runId = page.status === 'review' ? this.openRun(dependency.taskId)?.id : accepted ? acceptedRunId : undefined
    const run = runId == null ? undefined : this.requireRuns().get(runId)
    const candidate = meta?.candidateId == null ? undefined : this.domain?.table('task_evidence_candidates').get(meta.candidateId)
    if (runId == null || run === undefined || candidate === undefined || meta === undefined) return false
    return run.phase === 'submitted' && candidate.runId === runId && candidate.taskId === dependency.taskId
      && candidate.requirementDigest === acceptanceRequirementDigest(meta) && candidate.artifacts.length > 0
      && candidate.artifacts.every(artifact => this.requirePages().get(artifact.pageId)?.lifecycle === 'active'
        && this.requireRevisions().get(artifact.revisionId)?.pageId === artifact.pageId
        && this.principalCan(artifact.pageId, actorId, 'read', artifact.revisionId))
  }

  /**
   * Register authoritative independent-review input baselines for derived current acceptance.
   * The resolver reads retained records directly and must not call snapshot or task/project projections.
   * @param resolver - validated approved-receipt reader; undefined retains conservative invalidation.
   * @returns disposer that removes the reader and refreshes affected space projections.
   */
  registerAcceptanceBaseline(resolver: TaskAcceptanceBaselineResolver): () => void {
    this.acceptanceBaselines.add(resolver)
    for (const [spaceId] of this.requireSpaces().entries()) this.changed(spaceId, 'acceptance-baseline')
    return () => {
      this.acceptanceBaselines.delete(resolver)
      for (const [spaceId] of this.requireSpaces().entries()) this.changed(spaceId, 'acceptance-baseline')
    }
  }

  /**
   * Omit pages a plugin keeps for its own records from snapshot navigation (tree, overview, and page search).
   * The pages stay stored and readable through snapshots and direct links.
   * @param excluded - decides from the page's creation request identity; runs for every page of every snapshot.
   * @returns disposer that removes the exclusion; a producer registers inside `ctx.effect()`.
   */
  registerNavigationExclusion(excluded: NavigationExclusion): () => void {
    const refresh = (): void => {
      for (const [spaceId] of this.requireSpaces().entries()) this.changed(spaceId, 'navigation-exclusion')
    }
    this.navigationExclusions.add(excluded)
    refresh()
    return () => {
      this.navigationExclusions.delete(excluded)
      refresh()
    }
  }

  /**
   * Register the owner of agent identities that this registry does not store. Its active agents can be assigned to tasks
   * and records of their Space; assignment stores the agent id and creates no member, principal, grant, or agent record.
   * A run of such an agent starts only when a person asks through {@link RunAdmissionOptions.personStartsDirectoryRun}
   * and the directory supplies {@link SpaceAgentDirectory.runs}. Its work set holds the task page, the confirmed inputs,
   * and the declared output destinations, and grants them only while {@link assertDirectoryRunOpen} passes.
   * @param directory - synchronous reader of the owner's current agents.
   * @returns disposer that removes the directory; stored assignments remain. A producer registers inside `ctx.effect()`.
   */
  registerAgentDirectory(directory: SpaceAgentDirectory): () => void {
    const refresh = (): void => {
      for (const [spaceId] of this.requireSpaces().entries()) this.changed(spaceId, 'agent-directory')
    }
    this.agentDirectories.add(directory)
    refresh()
    if (directory.create !== undefined) {
      this.migrateLegacyAgents().catch((error: unknown) => {
        this.ctx.logger.error('Legacy Space agents could not be converted to residents; the conversion retries when the directory registers again.', error)
      })
    }
    return () => {
      this.agentDirectories.delete(directory)
      refresh()
    }
  }

  /**
   * Create an agent through the registered directory that creates agents.
   * @param spaceId - Space the agent belongs to.
   * @param request - validated agent profile.
   * @returns the created agent's id, anchor page, and revision.
   * @throws SpaceStateError `forbidden` when no registered directory creates agents.
   */
  createDirectoryAgent(spaceId: string, request: SpaceDirectoryAgentRequest): Promise<SpaceDirectoryAgentCreated> {
    return this.directoryCreator().create(spaceId, request)
  }

  /**
   * Refuse before any command is reserved when no registered directory creates agents.
   * @throws SpaceStateError `forbidden` when none does.
   */
  assertDirectoryAgentCreator(): void {
    this.directoryCreator()
  }

  private directoryCreator(): Required<Pick<SpaceAgentDirectory, 'create'>> {
    for (const directory of this.agentDirectories) {
      if (directory.create !== undefined) return { create: directory.create.bind(directory) }
    }
    throw new SpaceStateError('forbidden', 'no agent owner is available to create this agent')
  }

  /**
   * Tell readers of one Space that a registered directory's agents changed. An unknown Space is ignored.
   * @param spaceId - Space whose directory agents changed.
   */
  refreshAgentDirectory(spaceId: string): void {
    if (this.getSpace(spaceId) !== undefined) this.changed(spaceId, 'agent-directory')
  }

  /**
   * List the directory agents of a Space that a viewer may see: those whose anchor page is in this Space and readable.
   * @param spaceId - Space of the agents.
   * @param viewerPrincipalId - principal whose current access to each anchor page filters the list.
   * @returns detached agent facts, archived agents included.
   */
  directoryAgents(spaceId: string, viewerPrincipalId: string): SpaceDirectoryAgent[] {
    return this.spaceDirectoryAgents(spaceId).filter(agent => this.principalCan(agent.pageId, viewerPrincipalId, 'read'))
  }

  /** Directory agents anchored in this Space, before viewer filtering. A Space agent's id always takes precedence. */
  private spaceDirectoryAgents(spaceId: string): SpaceDirectoryAgent[] {
    return [...this.agentDirectories].flatMap(directory => directory.list(spaceId)
      .filter(agent => this.isAnchoredHere(agent, spaceId))
      .map(agent => this.asDirectoryAgent(directory, agent)))
  }

  private asDirectoryAgent(directory: SpaceAgentDirectory, agent: SpaceDirectoryAgent): SpaceDirectoryAgent {
    return { id: agent.id, name: agent.name, pageId: agent.pageId, status: agent.status,
      runnable: directory.runs !== undefined && agent.status === 'active' }
  }

  /** One agent as its directory lists it, read by id when the directory can. */
  private listedIn(directory: SpaceAgentDirectory, spaceId: string, agentId: string): SpaceDirectoryAgent | undefined {
    return directory.get === undefined
      ? directory.list(spaceId).find(agent => agent.id === agentId)
      : directory.get(spaceId, agentId)
  }

  /**
   * Name the directory agents among comment authors. An agent's anchor page gates its name; an agent whose page this
   * ledger does not hold has no page access to check.
   */
  private directoryCommentAuthors(spaceId: string, viewerPrincipalId: string,
    authorIds: ReadonlySet<string>): { id: string; name: string }[] {
    return [...this.agentDirectories].flatMap(directory => directory.list(spaceId))
      .filter(agent => authorIds.has(agent.id)
        && (!this.requirePages().get(agent.pageId) || this.principalCan(agent.pageId, viewerPrincipalId, 'read')))
      .map(agent => ({ id: agent.id, name: agent.name }))
  }

  private isAnchoredHere(agent: { readonly id: string; readonly pageId: string }, spaceId: string): boolean {
    return this.getAgent(agent.id) === undefined && this.requirePages().get(agent.pageId)?.spaceId === spaceId
  }

  private directoryAgent(spaceId: string, agentId: string): SpaceDirectoryAgent | undefined {
    for (const directory of this.agentDirectories) {
      const agent = this.listedIn(directory, spaceId, agentId)
      if (agent !== undefined && this.isAnchoredHere(agent, spaceId)) return this.asDirectoryAgent(directory, agent)
    }
    return undefined
  }

  /** Refuse a directory agent that may not take a new assignment, or whose anchor page the actor cannot read. */
  private assertDirectoryAssignable(agent: SpaceDirectoryAgent, actorId: string): void {
    if (agent.status !== 'active' || this.requirePages().get(agent.pageId)?.lifecycle !== 'active') {
      throw new SpaceStateError('page/forbidden', 'this agent is not active and cannot take a new assignment')
    }
    this.assertPageAction(agent.pageId, actorId, 'read')
  }

  /**
   * Register the read-time check that lets activity rows expose their resident ledger entry and Session event.
   * Without a registered reader every origin is omitted; with several, one acceptance suffices.
   * A reader that throws is treated as a rejection for that row only, so other rows and callers are unaffected.
   * Readers run synchronously for every row of every activity read and must be cheap. A producer registers inside
   * `ctx.effect()` so the disposer runs with its plugin.
   * @param reader - access check owned by the ledger producer.
   * @returns disposer that removes the reader.
   */
  registerActivityOriginAccess(reader: ActivityOriginAccess): () => void {
    this.activityOriginReaders.add(reader)
    return () => { this.activityOriginReaders.delete(reader) }
  }

  /**
   * Retain generated verification ownership established by the project execution ledger.
   * @param taskId - existing generated task identity; names never establish ownership.
   * @param classification - exact retained execution and milestone or delivery coordinates.
   * @returns when the immutable classification is durable; conflicting ownership is rejected.
   */
  async markVerificationTask(taskId: string, classification: NonNullable<TaskMetaRecord['verificationFor']>): Promise<void> {
    const domain = this.requireDomain()
    const registered = await domain.transaction((tx) => {
      const task = this.requirePage(taskId), project = this.requirePage(classification.projectId)
      const relations = tx.table('task_relations').get(taskId)
      if (task.kind !== 'task' || project.organizationRole !== 'project' || task.spaceId !== project.spaceId
        || !relations?.projectIds.includes(classification.projectId)) {
        throw new SpaceStateError('page/revision-conflict', 'Generated verification ownership does not match this project task.')
      }
      const meta = this.requireTaskMeta().get(taskId) ?? this.emptyTask()
      if (meta.verificationFor != null) {
        if (!isDeepStrictEqual(meta.verificationFor, classification)) {
          throw new SpaceStateError('page/revision-conflict', 'This verification task already belongs to another retained execution.')
        }
        return false
      }
      tx.table('task_meta').put(taskId, { ...meta, verificationFor: classification, revision: meta.revision + 1 })
      tx.table('audits').put(`verification-kind:${taskId}`, { spaceId: task.spaceId, actorId: 'owner',
        action: 'verification-classified', pageId: taskId, detail: JSON.stringify(classification), at: new Date().toISOString() })
      return true
    })
    if (registered) this.changed(this.requirePage(taskId).spaceId, 'verification-classified')
  }

  /**

   * Allocate stable verification work atomically.

   * @param input - Exact source case and attachment request.

   * @param authorize - Current queued delegation checks.

   * @returns committed allocation receipt.

   */
  ensureVerificationCase(input: EnsureVerificationCase, authorize: () => void):
  Promise<VerificationAttachmentRecord & { readonly id: VerificationAttachmentId }> {
    return this.exclusive('run-state', () => this.requireVerifications().ensure(input, authorize))
  }

  /**

   * Reconcile a known allocation.

   * @param projectRunId - Retained execution.

   * @param actorId - Current authorizer.
   * @param projectRunId - Optional execution whose subscription must select the current case.

   * @param requestId - Exact request.

   * @returns its committed receipt, if present.

   */
  verificationAllocationReceipt(projectRunId: string, actorId: string, requestId: string):
  (VerificationAttachmentRecord & { readonly id: VerificationAttachmentId }) | undefined {
    return this.requireVerifications().receipt(projectRunId, actorId, requestId)
  }

  /**

   * Check a target's current case.

   * @param projectRunId - Retained execution.

   * @param taskId - Canonical task.

   * @param actorId - Current authorizer.

   * @returns the exact case or undefined for legacy executions.

   */
  assertVerificationCase(projectRunId: string, taskId: string, actorId: string):
  (VerificationCaseRecord & { readonly id: VerificationCaseId }) | undefined {
    return this.requireVerifications().assertCurrent(projectRunId, taskId, actorId)
  }

  /**

   * Check exact frozen verifier evidence.

   * @param taskId - Verification task.

   * @param actorId - Current authorizer.

   * @param expectedCaseId - Admitted reviewer case, when present.

   * @returns when the current case and source evidence match.

   */
  assertVerificationTaskCase(taskId: string, actorId: string, expectedCaseId?: string): void {
    this.requireVerifications().assertTask(taskId, actorId, expectedCaseId)
  }

  /**

   * Read a versioned task's active case without changing legacy receipts.

   * @param taskId - Canonical target task.

   * @returns selected case identity, if allocated.

   */
  activeVerificationCaseId(taskId: string): VerificationCaseId | undefined {
    return this.requireVerifications().activeCaseId(taskId)
  }

  /**

   * Identify a canonical verification task.

   * @param taskId - Task identity.

   * @returns whether a stable target owns this task.

   */
  isCanonicalVerificationTask(taskId: string): boolean {
    return this.requireVerifications().ownsTask(taskId)
  }

  /**
   * Check exact milestone applicability without disclosing hidden task metadata.
   * @param projectId - Current project.
   * @param milestoneId - Logical milestone identity.
   * @param actorId - Current authorizer.
   * @param projectRunId - Optional execution whose current case attachment must match.
   * @returns whether the current target proof is applicable, or no target exists.
   */
  isVerificationMilestoneCurrent(projectId: string, milestoneId: string, actorId: string, projectRunId?: string): boolean {
    return this.requireVerifications().milestoneCurrent(projectId, milestoneId, actorId, projectRunId)
  }

  /**

   * Preserve proven old ownership without changing task criteria.

   * @param input - Exact historical project mapping.

   * @returns when its additive association is durable.

   */
  adoptLegacyVerification(input: LegacyVerificationMapping): Promise<void> {
    return this.requireVerifications().adoptLegacy(input)
  }

  /**

   * Admit one bounded producer attempt.

   * @param input - Retained execution request.

   * @param authorize - Current queued delegation checks.

   * @returns the stable attempt identity or null for legacy work.

   */
  reserveVerificationAttempt(input: VerificationProducerAdmission, authorize: () => void): Promise<VerificationAttemptId | null> {
    return this.requireVerifications().reserve(input, authorize)
  }

  /**

   * Bind a case producer admission to its run.

   * @param attemptId - Reserved slot.

   * @param runId - Allocated run.

   * @param authorize - Current checks.

   * @returns when binding is durable.

   */
  bindVerificationAttempt(attemptId: VerificationAttemptId, runId: string, authorize: () => void): Promise<void> {
    return this.requireVerifications().bind(attemptId, runId, authorize)
  }

  /**

   * Resolve an exact producer owner.

   * @param runId - Existing producer run.

   * @returns retained project execution metadata, if present.

   */
  verificationAttemptOwner(runId: string): { readonly projectRunId: string; readonly actorId: string } | undefined {
    return this.requireVerifications().owner(runId)
  }

  /**

   * Retain successful case references.

   * @param projectRunId - Delivered execution.

   * @param actorId - Current authorizer.

   * @param authorize - Current caller checks.

   * @returns when subscriptions are completed.

   */
  completeVerificationAttachments(projectRunId: string, actorId: string, authorize: () => void): Promise<void> {
    return this.requireVerifications().complete(projectRunId, actorId, authorize)
  }

  /**

   * Read consumed case budget.

   * @param projectRunId - Retained execution.

   * @param taskId - Target task.

   * @param actorId - Current authorizer.

   * @returns cumulative producer admissions or null for legacy work.

   */
  verificationAttemptCount(projectRunId: string, taskId: string, actorId: string): number | null {
    return this.requireVerifications().attemptCount(projectRunId, taskId, actorId)
  }

  /**

   * Cancel only this execution's subscriptions.

   * @param projectRunId - Selected execution.

   * @param actorId - Current authorizer.

   * @param authorize - Current caller checks.

   * @returns task IDs with no active subscribers.

   */
  cancelVerificationAttachments(projectRunId: string, actorId: string, authorize: () => void): Promise<readonly string[]> {
    return this.requireVerifications().detach(projectRunId, actorId, authorize)
  }

  /**

   * List authorized targets without expanding history.

   * @param projectId - Current project.

   * @param actorId - Current reader.

   * @returns stable current target summaries.

   */
  verificationTargets(projectId: string, actorId: string): readonly VerificationTargetView[] {
    return this.requireVerifications().targets(projectId, actorId)
  }

  /**

   * Read bounded exact case history.

   * @param targetId - Stable target.

   * @param actorId - Current reader.

   * @param options - Validated page size and opaque cursor.

   * @returns authorized case records and next cursor.

   */
  verificationHistory(targetId: VerificationTargetId, actorId: string, options: { limit: number; cursor?: string }): VerificationHistory {
    return this.requireVerifications().history(targetId, actorId, options)
  }

  /**

   * Ordinary navigation excludes generated verification ancestry before reader filtering.

   * @param spaceId - Owning space.

   * @param actorId - Current reader.

   * @returns only authorized ordinary page IDs.

   */
  ordinaryNavigationPageIds(spaceId: string, actorId: string): readonly string[] {
    this.requireSpace(spaceId)
    const hidden = new Set([...this.requireTaskMeta().entries()].filter(([, meta]) => meta.verificationFor != null).map(([id]) => id))
    const pages = this.listPages(spaceId)
    let changed = true
    while (changed) {
      changed = false
      for (const page of pages) if (page.parentId !== null && hidden.has(page.parentId) && !hidden.has(page.id)) {
        hidden.add(page.id); changed = true
      }
    }
    return pages.filter(page => !hidden.has(page.id) && this.resolveReadableRevision(page.id, actorId) !== undefined).map(page => page.id)
  }

  private requireDomain(): Domain<typeof spaceDomainSpec> {
    if (this.domain === undefined) throw new Error('the space domain is unavailable')
    return this.domain
  }

  private requireDeliveryBaselines(): DeliveryBaselines {
    if (this.deliveryBaselines === undefined) throw new Error('the delivery service is unavailable')
    return this.deliveryBaselines
  }

  private requireAcceptanceOutbox(): AcceptanceOutbox {
    if (this.acceptanceOutbox === undefined) throw new Error('the acceptance event service is unavailable')
    return this.acceptanceOutbox
  }

  private requireVerifications(): Verifications {
    if (this.verifications === undefined) throw new Error('the verification service is unavailable')
    return this.verifications
  }

  /**
   * Fix the current accepted business evidence as an immutable candidate delivery.
   * @param projectId - project identity.
   * @param actorId - current project authorizer.
   * @param businessTaskIds - required business scope, excluding generated validation attempts.
   * @param authorize - current execution-specific authorization.
   * @returns the deduplicated immutable candidate baseline.
   */
  captureDeliveryBaseline(projectId: string, actorId: string, businessTaskIds: readonly string[], authorize?: () => void):
  Promise<DeliveryBaselineRecord & { readonly id: DeliveryBaselineId }> {
    return this.requireDeliveryBaselines().capture(projectId, actorId, businessTaskIds, authorize)
  }

  /**
   * Bind final verification requirements to an exact candidate before execution or independent review.
   * @param baselineId - current immutable candidate.
   * @param deliveryTaskId - final verification task outside the business scope.
   * @param actorId - current project authorizer.
   * @param authorize - current execution-specific authorization.
   * @returns when the durable version binding is committed.
   */
  bindDeliveryVerification(baselineId: DeliveryBaselineId, deliveryTaskId: string, actorId: string,
    authorize?: () => void): Promise<void> {
    return this.requireDeliveryBaselines().bind(baselineId, deliveryTaskId, actorId, authorize)
  }

  /**
   * Commit a project completion for the exact independently reviewed delivery.
   * @param baselineId - immutable candidate identity.
   * @param deliveryTaskId - final independent verification task.
   * @param actorId - current project authorizer.
   * @param authorize - current execution-specific authorization.
   * @returns the retained idempotent project completion decision.
   */
  acceptDeliveryBaseline(baselineId: DeliveryBaselineId, deliveryTaskId: string, actorId: string, authorize?: () => void):
  Promise<DeliveryAcceptanceRecord & { readonly id: DeliveryAcceptanceId }> {
    return this.requireDeliveryBaselines().accept(baselineId, deliveryTaskId, actorId, authorize)
  }

  /**
   * Read candidate and accepted project versions without changing working content.
   * @param projectId - authorized project identity.
   * @param actorId - current viewer.
   * @returns selected candidate and accepted delivery summaries.
   */
  deliveryBaselineState(projectId: string, actorId: string): ProjectDeliveryState {
    return this.requireDeliveryBaselines().state(projectId, actorId)
  }

  /**
   * Read a delivery receipt only while its exact selected evidence remains currently accepted, including archived projects.
   * @param projectId - readable logical project.
   * @param actorId - current reader of all selected evidence.
   * @returns current completion proof, or null when evidence changed; never admits execution.
   */
  currentDeliveryAcceptance(projectId: string, actorId: string): (DeliveryAcceptanceRecord & { readonly id: DeliveryAcceptanceId }) | null {
    return this.requireDeliveryBaselines().currentAcceptance(projectId, actorId)
  }

  /**
   * Enumerate readable fixed evidence retained by every historical delivery.
   * @param spaceId - owning logical space.
   * @param actorId - current reader whose exact revision access is rechecked.
   * @returns deduplicated authorized page and revision references.
   */
  deliveryRetentionPins(spaceId: string, actorId: string): readonly { readonly pageId: string; readonly revisionId: string }[] {
    this.requireSpace(spaceId)
    return this.requireDeliveryBaselines().retentionPins(spaceId,
      (pageId, revisionId) => this.resolveReadableRevision(pageId, actorId, revisionId) !== undefined)
  }

  /**
   * Enumerate exact readable revisions retained by every historical task candidate, including unapproved selections.
   * @param spaceId - owning logical space.
   * @param actorId - current reader of the owning task and exact retained evidence.
   * @returns deduplicated authorized input and output revisions across candidate history.
   */
  taskEvidenceRetentionPins(spaceId: string, actorId: string): readonly { readonly pageId: string; readonly revisionId: string }[] {
    this.requireSpace(spaceId)
    const domain = this.requireDomain()
    const pins = new Map<string, { pageId: string; revisionId: string }>()
    for (const [, item] of domain.table('verification_cases').entries()) {
      const target = domain.table('verification_targets').get(item.targetId)
      if (target?.spaceId !== spaceId || !this.principalCan(item.taskId, actorId, 'read')) continue
      for (const pin of item.spec?.inputs ?? []) if (this.resolveReadableRevision(pin.pageId, actorId, pin.revisionId) !== undefined) {
        pins.set(`${pin.pageId}\0${pin.revisionId}`, { pageId: pin.pageId, revisionId: pin.revisionId })
      }
    }
    for (const [, result] of domain.table('verification_results').entries()) {
      const item = domain.table('verification_cases').get(result.caseId)
      if (item === undefined || !this.principalCan(item.taskId, actorId, 'read')) continue
      for (const pin of result.reportRefs) if (this.requirePages().get(pin.pageId)?.spaceId === spaceId
        && this.resolveReadableRevision(pin.pageId, actorId, pin.revisionId) !== undefined) pins.set(`${pin.pageId}\0${pin.revisionId}`, pin)
    }
    for (const [, candidate] of domain.table('task_evidence_candidates').entries()) {
      const task = this.requirePages().get(candidate.taskId)
      if (task?.spaceId !== spaceId || !this.principalCan(candidate.taskId, actorId, 'read')) continue
      for (const pin of [...candidate.artifacts, ...candidate.inputPins]) {
        if (this.resolveReadableRevision(pin.pageId, actorId, pin.revisionId) !== undefined) {
          pins.set(`${pin.pageId}\0${pin.revisionId}`, { pageId: pin.pageId, revisionId: pin.revisionId })
        }
      }
      for (const id of candidate.observedReadIds ?? []) {
        const read = domain.table('task_evidence_reads').get(id)
        if (read?.reference.target.sourceKind !== 'space') continue
        const reference = read.reference, pageId = reference.target.objectId, revisionId = reference.selection.versionId
        if (reference.target.scopeId === spaceId && this.resolveReadableRevision(pageId, actorId, revisionId) !== undefined) {
          pins.set(`${pageId}\0${revisionId}`, { pageId, revisionId })
        }
      }
    }
    return [...pins.values()].sort((a, b) => a.pageId.localeCompare(b.pageId) || a.revisionId.localeCompare(b.revisionId))
  }

  /**
   * Enumerate authorized exact source references observed by producer tools without treating observed bytes as retained.
   * @param spaceId - owning execution space.
   * @param actorId - current owning-task reader; non-Space observations require their retained authorizer.
   * @returns detached generic references for source retention planning; availability remains in the read records.
   */
  taskEvidenceReadReferences(spaceId: string, actorId: string): readonly DataReference[] {
    this.requireSpace(spaceId)
    const domain = this.requireDomain()
    const references = new Map<string, DataReference>()
    for (const [, read] of domain.table('task_evidence_reads').entries()) {
      const run = this.requireRuns().get(read.runId)
      if (run?.spaceId !== spaceId || !this.principalCan(run.taskPageId, actorId, 'read') || !this.evidenceReadVisible(read, actorId)) continue
      references.set(JSON.stringify(read.reference), structuredClone(read.reference))
    }
    return [...references.values()]
  }

  private taskAcceptance(pageId: string): TaskAcceptanceState {
    const accepted = currentTaskAcceptance(this.acceptanceInput(pageId))
    if (accepted.current && this.verifications !== undefined && !this.verifications.applicable(pageId)) {
      return { current: false, reason: 'recheck_required' }
    }
    return accepted
  }

  private historicalAcceptance(pageId: string): TaskHistoricalAcceptanceState {
    return historicalTaskAcceptance(this.acceptanceInput(pageId))
  }

  private visibleTaskWorkingCopyDrift(pageId: string, readable: (id: string) => boolean): TaskWorkingCopyDrift | null {
    const drift = taskWorkingCopyDrift(this.acceptanceInput(pageId))
    if (drift === null) return null
    const outputPageIds = drift.outputPageIds.filter(readable), inputPageIds = drift.inputPageIds.filter(readable)
    return { ...drift, outputPageIds, inputPageIds, changed: outputPageIds.length > 0 || inputPageIds.length > 0 }
  }

  private acceptanceInput(pageId: string): TaskAcceptanceInput {
    const page = this.requirePage(pageId)
    const meta = this.requireTaskMeta().get(pageId)
    const run = meta?.acceptedRunId == null ? undefined : this.requireRuns().get(meta.acceptedRunId)
    const authorizer = run === undefined ? meta?.acceptedBy : [...this.requireWorkSets().entries()]
      .find(([, set]) => set.runId === meta?.acceptedRunId && set.revision === run.workSetRevision)?.[1].authorizedBy
    return { page: { ...page, id: pageId }, meta,
      runs: this.rows(this.requireRuns(), run => run.taskPageId === pageId),
      ownerKind: this.getPrincipal(meta?.ownerPrincipalId ?? '')?.kind,
      acceptance: runId => this.requireAcceptances().get(runId),
      getPage: id => this.requirePages().get(id), revision: id => this.requireRevisions().get(id),
      candidate: id => this.domain?.table('task_evidence_candidates').get(id),
      observedRead: id => this.domain?.table('task_evidence_reads').get(id),
      acceptedArtifacts: id => this.acceptedTaskArtifacts(id),
      readableRevision: (id, revisionId) => authorizer == null || !this.principalCan(id, authorizer, 'read', revisionId)
        ? undefined : this.requireRevisions().get(revisionId),
      reviewedInputs: (run, acceptance, agreement) => {
        for (const resolver of this.acceptanceBaselines) {
          const baseline = resolver(run, acceptance, agreement)
          if (baseline !== undefined) return baseline
        }
        return undefined
      } }
  }

  private currentTaskPage<T extends PageRecord & { id: string }>(page: T, acceptance?: TaskAcceptanceState): T {
    return page.kind === 'task' && page.status === 'done' && !(acceptance ?? this.taskAcceptance(page.id)).current
      ? { ...page, status: 'review' } : page
  }

  /**
   * Validate an exact task relation proposal without changing or reserving it.
   * The writer repeats these checks when its serialized mutation executes.
   * @param input - proposed relation replacements and displayed relation revision.
   */
  validateTaskRelations(input: TaskRelationsRequest): void { this.requireWorkstreams().validateTaskRelations(input) }

  /**
   * Read task links without disclosing inaccessible related page IDs.
   * @param taskPageId - existing task page.
   * @param actorId - authenticated principal.
   * @returns current readable task associations.
   */
  taskRelations(taskPageId: string, actorId: string): TaskRelations { return this.requireWorkstreams().taskRelations(taskPageId, actorId) }

  /**
   * Read the durable projection of one space.
   * @param spaceId - space id.
   * @param requestedViewer - principal whose current grants filter the returned records.
   * @returns pages, their readable heads and displayed pins, agents, comments, links, and task progress. Full history is paged separately.
   */
  snapshot(spaceId: string, requestedViewer: string = 'owner'): SpaceSnapshot {
    return registryOf(this).readSnapshot(spaceId, requestedViewer)
  }

  private readSnapshot(spaceId: string, requestedViewer: string): SpaceSnapshot {
    const viewerPrincipalId = this.localPrincipal(requestedViewer, spaceId)
    const space = this.requireSpace(spaceId)
    const member = this.requireMembers().get(`${spaceId}\0${viewerPrincipalId}`)
    const privileged = viewerPrincipalId === 'owner' || (member?.status === 'active' && (member.role === 'owner'
      || member.role === 'admin'))
    const visibleSessions = new Set(this.sessionBindings(viewerPrincipalId).map(binding => binding.sessionId))
    const pages = this.listPages(spaceId).flatMap((page) => {
      const revision = this.resolveReadableRevision(page.id, viewerPrincipalId)
      const { project: _project, ...publicPage } = page
      return revision === undefined ? [] : [{ ...publicPage, headRevisionId: revision.id,
        sessionId: page.sessionId !== null && visibleSessions.has(page.sessionId) ? page.sessionId : null }]
    })
    const pageIds = new Set(pages.map(page => page.id))
    const currentPageIds = new Set(pages.filter(page =>
      page.headRevisionId === this.requirePage(page.id).headRevisionId).map(page => page.id))
    const readable = (pageId: string): boolean => this.resolveReadableRevision(pageId, viewerPrincipalId) !== undefined
    const revisionReadable = (revisionId: string): boolean => {
      const revision = this.requireRevisions().get(revisionId)
      return revision !== undefined && this.resolveReadableRevision(revision.pageId, viewerPrincipalId, revisionId) !== undefined
    }
    const runs = this.rows(this.requireRuns(), run => run.spaceId === spaceId && currentPageIds.has(run.taskPageId))
      .map(run => structuredClone({
        ...run, artifacts: run.artifacts.filter(item => revisionReadable(item.revisionId)),
        executionResource: run.executionResource !== null && readable(run.executionResource.projectId)
          && (run.executionResource.resourceRef?.type !== 'page' || readable(run.executionResource.resourceRef.objectId))
          ? run.executionResource : null,
        sessionId: this.getRunWorkSet(run.id).authorizedBy === viewerPrincipalId ? run.sessionId : null,
        executionSnapshot: this.getRunWorkSet(run.id).authorizedBy === viewerPrincipalId ? run.executionSnapshot : null,
        inputPins: run.inputPins.filter(pin => revisionReadable(pin.revisionId)),
        ...(run.inputBindings === undefined ? {} : { inputBindings: run.inputBindings.filter(binding =>
          currentPageIds.has(binding.producerTaskId) && revisionReadable(binding.revisionId)) }),
        outputRevisionIds: run.outputRevisionIds.filter(revisionReadable),
      }))
    const runIds = new Set(runs.map(run => run.id))
    const sessionIds = new Set([...runs.flatMap(run => run.sessionId === null ? [] : [run.sessionId]),
      ...this.sessionBindings(viewerPrincipalId).filter(binding => binding.spaceId === spaceId).map(binding => binding.sessionId)])
    const agents = this.listAgents(spaceId).filter(agent => currentPageIds.has(agent.pageId)).map(agent => ({ ...agent,
      sessionId: this.getAgentConversation(agent.id, viewerPrincipalId) ?? (viewerPrincipalId === 'owner' ? agent.sessionId : null),
    }))
    const agentIds = new Set(agents.map(agent => agent.id))
    const members = [...this.requireMembers().entries()].flatMap(([, item]) => item.spaceId === spaceId && (privileged
      || member?.status === 'active' || item.principalId === viewerPrincipalId) ? [item] : [])
    const principalIds = new Set(members.map(item => item.principalId))
    const visiblePages = pages.filter(page => currentPageIds.has(page.id))
    const acceptances = new Map<string, TaskAcceptanceState>()
    const acceptanceFor = (id: string): TaskAcceptanceState => {
      const cached = acceptances.get(id)
      if (cached !== undefined) return cached
      const current = this.taskAcceptance(id)
      acceptances.set(id, current)
      return current
    }
    const currentPages = visiblePages.map(page => page.kind === 'task' ? this.currentTaskPage(page, acceptanceFor(page.id)) : page)
    const projection = this.requireProjections().get(`${spaceId}\0${viewerPrincipalId}`)
    const comments = this.rows(this.requireComments(), comment =>
      currentPageIds.has(comment.pageId) && revisionReadable(comment.revisionId))
      .map(comment => ({ ...comment, replyOwner: null,
        attachments: comment.attachments.filter(attachment => revisionReadable(attachment.revisionId)) }))
    const references = this.listReferences(spaceId, viewerPrincipalId).filter(reference =>
      (currentPageIds.has(reference.fromPageId) || reference.toSpaceId === spaceId) && readable(reference.toPageId))
    const grants = [...this.requireGrants().entries()].flatMap(([key, grant]) => pageIds.has(grant.pageId) && this.grantOpen(grant)
      && (privileged || grant.granteePrincipalId === viewerPrincipalId) ? [{ id: key, ...grant }] : [])
    const citations = this.rows(this.requireCitations(), citation => citation.spaceId === spaceId && (viewerPrincipalId === 'owner'
      || (citation.pageId !== null && readable(citation.pageId) && (citation.revisionId === null || revisionReadable(citation.revisionId))
        && (citation.sessionId === null || sessionIds.has(citation.sessionId)))))
    const revisionIds = new Set(pages.map(page => page.headRevisionId))
    const pinnedIds = new Set([
      ...comments.flatMap(comment => [comment.revisionId, ...comment.attachments.map(attachment => attachment.revisionId)]),
      ...runs.flatMap(run => [...run.inputPins.map(pin => pin.revisionId), ...run.outputRevisionIds]),
      ...references.flatMap(reference => reference.pin === 'head' ? [] : [reference.pin]),
      ...grants.flatMap(grant => grant.pinRevisionId === null ? [] : [grant.pinRevisionId]),
      ...citations.flatMap(citation => citation.revisionId === null ? [] : [citation.revisionId]),
    ])
    for (const id of pinnedIds) {
      revisionIds.add(id)
      const predecessor = this.requireRevisions().get(id)?.predecessorId
      if (predecessor != null) revisionIds.add(predecessor)
    }
    const revisions = [...revisionIds].flatMap((id) => {
      const revision = this.requireRevisions().get(id)
      return revision !== undefined && pageIds.has(revision.pageId) && revisionReadable(id) ? [{ id, ...revision }] : []
    })
    return {
      projects: this.listProjects(spaceId, viewerPrincipalId),
      navigationPageIds: this.ordinaryNavigationPageIds(spaceId, viewerPrincipalId).filter((pageId) => {
        const creationRequestId = this.requirePageMeta().get(pageId)?.creationRequest?.requestId
        return creationRequestId === undefined
          || ![...this.navigationExclusions].some(excluded => excluded(creationRequestId))
      }),
      taskOutputs: visiblePages.filter(page => page.kind === 'task' && page.lifecycle === 'active')
        .flatMap(page => this.outputVersionRows(page.id, viewerPrincipalId, false, acceptanceFor(page.id))),
      structuredPlans: pages.filter(page => currentPageIds.has(page.id) && (page.kind === 'task'
        || page.organizationRole === 'project')).map(page => this.structuredPlan(page.id, viewerPrincipalId)),
      taskRelations: pages.filter(page => currentPageIds.has(page.id) && page.kind === 'task')
        .map(page => this.taskRelations(page.id, viewerPrincipalId)),
      commentablePageIds: pages.filter(page => page.lifecycle === 'active'
        && this.principalCan(page.id, viewerPrincipalId, 'comment')).map(page => page.id),
      creatableParentPageIds: pages.filter(page => page.lifecycle === 'active'
        && this.principalCan(page.id, viewerPrincipalId, 'write')).map(page => page.id),
      canCreateRoot: viewerPrincipalId === 'owner' || member?.status === 'active'
        && (member.role === 'owner' || member.role === 'admin' || member.role === 'member' && space.settings.memberCanWriteOwn),
      space: { id: spaceId, ...space, settings: { ...space.settings, scimToken: '' } },
      pages,
      revisions,
      agents,
      directoryAgents: this.directoryAgents(spaceId, viewerPrincipalId),
      comments,
      commentAuthors: this.directoryCommentAuthors(spaceId, viewerPrincipalId, new Set(comments.map(comment => comment.authorId))),
      references,
      referenceSources: groupReferenceSources(references, id => this.requirePage(id).title),
      grants,
      members,
      progress: taskProgress(currentPages),
      buckets: taskBuckets(currentPages),
      receipts: this.listReceipts(spaceId).filter(receipt => viewerPrincipalId === 'owner' || (privileged
        || receipt.actorId === viewerPrincipalId) && receipt.items.every(item => currentPageIds.has(item.targetId)
          || (privileged && item.targetId === spaceId)) && receipt.writtenRevisionIds.every(revisionReadable)),
      runs,
      acceptances: structuredClone(this.rows(this.requireAcceptances(), acceptance => runIds.has(acceptance.runId))),
      workSets: this.rows(this.requireWorkSets(), workSet => workSet.spaceId === spaceId
        && (workSet.runId !== null ? runIds.has(workSet.runId) : workSet.authorizedBy === viewerPrincipalId
          && (workSet.aiMemberId === null || agentIds.has(workSet.aiMemberId)))).map(workSet => ({
        ...workSet, instruction: workSet.authorizedBy === viewerPrincipalId ? workSet.instruction : null,
        executionRootPageId: workSet.executionRootPageId !== null && readable(workSet.executionRootPageId)
          ? workSet.executionRootPageId : null,
        sessionId: workSet.authorizedBy === viewerPrincipalId ? workSet.sessionId : null,
        readablePageIds: workSet.readablePageIds.filter(readable),
        writablePageIds: workSet.writablePageIds.filter(readable), searchRootIds: workSet.searchRootIds.filter(readable),
      })),
      citations,
      databases: [...this.requireDatabases().entries()].flatMap(([, database]) => currentPageIds.has(database.pageId) ? [database] : []),
      views: this.rows(this.requireViews(), view => currentPageIds.has(view.databasePageId)),
      propertyValues: this.rows(this.requirePropertyValues(), value => currentPageIds.has(value.pageId)
        && this.writablePropertyDefinitions(value.pageId).some(property => property.id === value.propertyId)),
      planItems: this.rows(this.requirePlanItems(), item => currentPageIds.has(item.taskPageId)),
      credentials: [...this.requireCredentials().entries()].flatMap(([, credential]) => credential.spaceId === spaceId
        && (privileged || credential.principalId === viewerPrincipalId) ? [{ spaceId: credential.spaceId,
          principalId: credential.principalId, name: credential.name, role: credential.role,
          ...(credential.email === undefined ? {} : { email: credential.email,
            ...(privileged && credential.inviteToken !== undefined ? { inviteToken: credential.inviteToken } : {}),
            pendingInvitation: credential.passwordHash.startsWith(invitationHashPrefix) }) }] : []),
      pageMeta: visiblePages.map(page => ({ pageId: page.id, createdBy: page.createdBy, verified: false,
        audience: 'space' as const, properties: [], propertyRevision: 0, ...this.requirePageMeta().get(page.id) })),
      taskMeta: [...this.requireTaskMeta().entries()].flatMap(([pageId, meta]) => currentPageIds.has(pageId) ? [{ pageId,
        ...meta, currentAcceptance: acceptanceFor(pageId), historicalAcceptance: this.historicalAcceptance(pageId),
        humanActions: this.humanTaskActions(pageId, viewerPrincipalId),
        workingCopy: this.visibleTaskWorkingCopyDrift(pageId, id => currentPageIds.has(id)),
        outputPageId: meta.outputPageId !== null && readable(meta.outputPageId) ? meta.outputPageId : null }] : []),
      planProgress: this.planProgress(spaceId, currentPageIds),
      mounts: [...this.listMounts(spaceId, viewerPrincipalId)],
      principals: this.rows(this.requirePrincipals(), () => true).filter(principal => principalIds.has(principal.id)),
      previews: this.rows(this.requirePreviews(), preview => preview.spaceId === spaceId && currentPageIds.has(preview.pageId)
        && preview.actorPrincipalId === viewerPrincipalId).map(({ payload: _payload, ...preview }) => ({ ...preview, impact: {
        ...preview.impact, pageIds: preview.impact.pageIds.filter(readable), taskPageIds: preview.impact.taskPageIds.filter(readable),
        referenceIds: preview.impact.referenceIds.filter((id) => {
          const reference = this.requireReferences().get(id)
          return reference !== undefined && readable(reference.fromPageId) && readable(reference.toPageId)
        }),
      } })),
      conflicts: this.rows(this.requireConflicts(), conflict => currentPageIds.has(conflict.pageId)
        && this.principalCan(conflict.pageId, viewerPrincipalId, 'write')),
      projection: projection === undefined ? null : { id: `${spaceId}\0${viewerPrincipalId}`, ...projection, ...this.computeStats(spaceId, visiblePages.filter(page => page.kind === 'task'), new Date().toISOString()), usageCalls: projection.usageCalls, usageTokens: projection.usageTokens, usageCost: projection.usageCost },
      recentVisits: this.rows(this.requirePageVisits(), visit => visit.spaceId === spaceId
        && visit.principalId === viewerPrincipalId && pageIds.has(visit.pageId)
        && this.requirePage(visit.pageId).lifecycle === 'active').toSorted((left, right) => right.visitedAt.localeCompare(left.visitedAt)),
      cursors: this.rows(this.requireCursors(), cursor => currentPageIds.has(cursor.pageId)),
      triggers: this.rows(this.requireTriggers(), trigger => currentPageIds.has(trigger.databasePageId) && agentIds.has(trigger.agentId)),
      dependencies: this.requireWorkstreams().dependencies(spaceId).filter(dependency => currentPageIds.has(dependency.fromTaskPageId)
        && currentPageIds.has(dependency.toTaskPageId)),
      checkReports: this.rows(this.requireCheckReports(), report => runIds.has(report.runId)),
      notices: this.rows(this.requireNotices(), notice => currentPageIds.has(notice.pageId)
        && (notice.recipientPrincipalId === null || notice.recipientPrincipalId === viewerPrincipalId)),
      blockStyles: this.rows(this.requireBlockStyles(), style => currentPageIds.has(style.pageId)),
      assignments: this.rows(this.requireAssignments(), item => sessionIds.has(item.sessionId) && agentIds.has(item.agentId)),
      audits: this.rows(this.requireAudits(), audit => audit.spaceId === spaceId && privileged && (audit.pageId === null
        || currentPageIds.has(audit.pageId))).slice(-40),
    }
  }

  private changed(spaceId: string, reason: string, accessKept = false): void {
    this.ctx.emit('space/changed', { spaceId, reason, ...accessKept ? { accessKept } : {} })
    this.dirtyIndexes.add(spaceId)
    if (this.stopping) return
    void this.startIndex(spaceId)
  }

  private startIndex(spaceId: string): Promise<void> {
    const active = this.indexRuns.get(spaceId)
    if (active !== undefined) return active
    const running = this.runIndex(spaceId)
    this.indexRuns.set(spaceId, running)
    return running
  }

  private async runIndex(spaceId: string): Promise<void> {
    try {
      while (this.dirtyIndexes.delete(spaceId)) await this.rebuildIndex(spaceId)
    } catch (error) {
      this.dirtyIndexes.delete(spaceId)
      this.ctx.logger.error(`space '${spaceId}' search index could not be rebuilt; page changes remain saved`, error)
    } finally {
      this.indexRuns.delete(spaceId)
    }
  }

  private requireSpace(spaceId: string): SpaceRecord {
    const space = this.requireSpaces().get(spaceId)
    if (space === undefined) throw new Error(`space '${spaceId}' does not exist`)
    return space
  }

  private requirePage(pageId: string): PageRecord {
    const page = this.requirePages().get(pageId)
    if (page === undefined) throw new Error(`page '${pageId}' does not exist`)
    return page
  }

  private requireRevision(revisionId: string): RevisionRecord {
    const revision = this.requireRevisions().get(revisionId)
    if (revision === undefined) throw new Error(`revision '${revisionId}' does not exist`)
    return revision
  }

  private requireRevisionOnPage(revisionId: string, pageId: string): RevisionRecord {
    const revision = this.requireRevision(revisionId)
    if (revision.pageId !== pageId) throw new Error(`revision '${revisionId}' is not on page '${pageId}'`)
    return revision
  }

  private requireComment(commentId: string): CommentRecord {
    const comment = this.requireComments().get(commentId)
    if (comment === undefined) throw new Error(`comment '${commentId}' does not exist`)
    return comment
  }

  private requireAgent(agentId: string): AgentRecord {
    const agent = this.requireAgents().get(agentId)
    if (agent === undefined) throw new Error(`agent '${agentId}' does not exist`)
    return agent
  }

  private assertParent(spaceId: string, parentId: string | null): void {
    if (parentId === null) return
    const parent = this.requirePages().get(parentId)
    if (parent === undefined || parent.spaceId !== spaceId || parent.lifecycle !== 'active') {
      throw new SpaceStateError('page/not-found', 'parent must be an active page in this space')
    }
  }

  private claimPath(spaceId: string, relativePath: string | null, mountId: string | null): void {
    const winReserved = /^(?:con|prn|aux|nul|com[1-9\u00b9\u00b2\u00b3]|lpt[1-9\u00b9\u00b2\u00b3])(?:\..*)?$/iu
    const invalidSegment = (segment: string): boolean => segment.length === 0
      || /[\u0000-\u001f:*?"<>|]/u.test(segment)
      || /[. ]$/u.test(segment)
      || winReserved.test(segment)
    if (relativePath === null || relativePath.length === 0 || posix.isAbsolute(relativePath) || win32.isAbsolute(relativePath)
      || /^[A-Za-z]:/u.test(relativePath)
      || relativePath.includes('\0') || relativePath.includes('\\') || posix.normalize(relativePath) !== relativePath
      || relativePath === '..' || relativePath.startsWith('../')
      || relativePath.split('/').some(invalidSegment)) {
      throw new SpaceStateError('page/mount-escape', 'mount-file pages require a normalized relative path inside the project')
    }
    if (mountId !== null) {
      const mount = this.requireMounts().get(mountId)
      if (mount === undefined || mount.spaceId !== spaceId
        || mount.status !== 'active') throw new SpaceStateError('page/not-found', 'mount is not active in this space')
    }
    const taken = [...this.requirePages().entries()].some(([, page]) =>
      page.spaceId === spaceId && page.mountRelativePath === relativePath
        && this.requireRevisions().get(page.headRevisionId)?.mountId === mountId)
    if (taken) throw new Error(`path '${relativePath}' is already a page in this space`)
  }

  private draftRevision(
    pageId: string,
    predecessorId: string | null,
    previousSequence: number,
    mediaType: string,
    text: string | null,
    digest: string | null,
    options: {
      origin?: RevisionRecord['origin']
      authorPrincipalId?: string | null
      restoredFromRevisionId?: string | null
      blocks?: readonly ProseBlock[]
      blobId?: string | null
      fileName?: string | null
      byteSize?: number | null
      language?: string | null
      mountId?: string | null
      externalUri?: string | null
      syncCursor?: string | null
    } = {},
  ): { id: string; record: RevisionRecord } {
    const id = randomUUID()
    const blocks = options.blocks !== undefined ? [...options.blocks] : text === null ? [] : [{ id: randomUUID(),
      type: 'paragraph' as const, text }]
    const revision: RevisionRecord = {
      pageId,
      sequence: previousSequence + 1,
      predecessorId,
      mediaType,
      text: options.blocks !== undefined ? this.blocksText(blocks) : text,
      digest,
      origin: options.origin ?? 'edit',
      authorPrincipalId: options.authorPrincipalId ?? null,
      restoredFromRevisionId: options.restoredFromRevisionId ?? null,
      blocks,
      blobId: options.blobId ?? null,
      fileName: options.fileName ?? null,
      byteSize: options.byteSize ?? null,
      language: options.language ?? null,
      mountId: options.mountId ?? null,
      externalUri: options.externalUri ?? null,
      syncCursor: options.syncCursor ?? null,
      lastSyncedAt: options.syncCursor === undefined || options.syncCursor === null ? null : new Date().toISOString(),
      createdAt: new Date().toISOString(),
    }
    return { id, record: revision }
  }

  private async putRevision(...args: Parameters<typeof this.draftRevision>): Promise<Stored<RevisionRecord>> {
    const { id, record } = this.draftRevision(...args)
    await this.requireRevisions().put(id, record)
    return { id, ...record }
  }

  private async replaceReferences(pageId: string, spaceId: string, text: string | null, sourceRevisionId: string): Promise<void> {
    if (text === null) return
    const domain = this.requireDomain()
    await domain.transaction((tx) => {
      const revision = this.requireRevision(sourceRevisionId), store = this.referenceStore(tx)
      for (const occurrence of pageReferenceOccurrences(text)) {
        const target = this.requirePages().get(occurrence.pageId)
        if (target === undefined || occurrence.pageId === pageId
          || occurrence.spaceId !== undefined && occurrence.spaceId !== target.spaceId) continue
        const pin = occurrence.revisionId ?? 'head'
        if (pin !== 'head' && this.requireRevisions().get(pin)?.pageId !== occurrence.pageId) continue
        const anchor = occurrence.anchor === undefined ? null : JSON.stringify(occurrence.anchor)
        stageReferenceClaim(store, { fromPageId: pageId, fromSpaceId: spaceId, toPageId: occurrence.pageId, toSpaceId: target.spaceId,
          kind: 'cite', pin, anchor, anchorKind: anchor === null ? null : 'content' },
        { kind: 'body', sourcePageId: pageId, sourceRevisionId, occurrenceId: `${occurrence.offset}:${occurrence.ordinal}` },
        { createdAt: revision.createdAt, createdBy: revision.authorPrincipalId,
          occurrence: { sourceRevisionId, offset: occurrence.offset, length: occurrence.length, ordinal: occurrence.ordinal } })
      }
    })
  }

  private rows<T extends object>(table: Pick<KvTable<string, T>, 'entries'>, include: (row: T) => boolean): Stored<T>[] {
    return [...table.entries()].flatMap(([id, row]) => include(row) ? [{ id, ...row }] : [])
  }

  private requireSpaces(): KvTable<string, SpaceRecord> { return this.ready(this.spaces) }

  private requirePages(): KvTable<string, PageRecord> { return this.ready(this.pages) }

  private requireRevisions(): KvTable<string, RevisionRecord> { return this.ready(this.revisions) }

  private requireAgents(): KvTable<string, AgentRecord> { return this.ready(this.agents) }

  private requireComments(): KvTable<string, CommentRecord> { return this.ready(this.comments) }

  private requireReferences(): Pick<KvTable<string, ReferenceRecord>, 'get' | 'entries'> {
    this.ready(this.references)
    return { entries: () => new Map(this.projectReferenceViews('owner', {}).map(row => [String(row.id), row])).entries(),
      get: (id) => {
        const alias = this.domain?.table('reference_aliases').get(id), claimId = alias?.claimId ?? ReferenceClaimId(id)
        const claim = this.domain?.table('reference_claims').get(claimId)
        const relation = claim === undefined ? undefined : this.domain?.table('reference_relations').get(claim.relationId)
        return claim === undefined || relation === undefined ? undefined
          : { ...relation, createdAt: claim.createdAt, createdBy: claim.createdBy }
      } }
  }

  private requireGrants(): KvTable<string, GrantRecord> { return this.ready(this.grants) }

  private requireMembers(): KvTable<string, MemberRecord> { return this.ready(this.members) }

  private requireBlobs(): KvTable<string, BlobRecord> { return this.ready(this.blobs) }

  private ready<T>(value: T | undefined): T {
    if (value === undefined) throw new Error('space registry is not ready')
    return value
  }

  private requireReceipts(): KvTable<string, ReceiptRecord> { return this.ready(this.receipts) }
  private requireCredentials(): KvTable<string, CredentialRecord> { return this.ready(this.credentials) }
  private requireLogins(): KvTable<string, LoginRecord> { return this.ready(this.logins) }
  private requireWorkSets(): KvTable<string, WorkSetRecord> { return this.ready(this.workSets) }
  private requireRuns(): KvTable<string, RunRecord> { return this.ready(this.runs) }
  private requireAcceptances(): KvTable<string, AcceptanceRecord> { return this.ready(this.acceptances) }
  private requirePlanItems(): KvTable<string, PlanItemRecord> { return this.ready(this.planItems) }
  private requireCitations(): KvTable<string, CitationRecord> { return this.ready(this.citations) }
  private requireDatabases(): KvTable<string, DatabaseRecord> { return this.ready(this.databases) }
  private requireViews(): KvTable<string, ViewRecord> { return this.ready(this.views) }
  private requirePropertyValues(): KvTable<string, PropertyValueRecord> { return this.ready(this.propertyValues) }
  private requirePageMeta(): KvTable<string, PageMetaRecord> { return this.ready(this.pageMeta) }
  private requireTaskMeta(): KvTable<string, TaskMetaRecord> { return this.ready(this.taskMeta) }
  private requirePrincipals(): KvTable<string, PrincipalRecord> { return this.ready(this.principals) }
  private requireMounts(): KvTable<string, MountRecord> { return this.ready(this.mounts) }
  private requirePreviews(): KvTable<string, PreviewRecord> { return this.ready(this.previews) }
  private requireConflicts(): KvTable<string, ConflictRecord> { return this.ready(this.conflicts) }
  private requireProjections(): KvTable<string, ProjectionRecord> { return this.ready(this.projections) }
  private requireStageEvents(): KvTable<string, StageEventRecord> { return this.ready(this.stageEvents) }
  private requirePageVisits(): KvTable<string, PageVisitRecord> { return this.ready(this.pageVisits) }

  private requireCursors(): KvTable<string, CursorRecord> { return this.ready(this.cursors) }
  private requireTriggers(): KvTable<string, TriggerRecord> { return this.ready(this.triggers) }
  private requireCheckReports(): KvTable<string, CheckReportRecord> { return this.ready(this.checkReports) }
  private requireNotices(): KvTable<string, NoticeRecord> { return this.ready(this.notices) }
  private requireSearchIndex(): KvTable<string, SearchIndexRecord> { return this.ready(this.searchIndex) }
  private requireAudits(): KvTable<string, AuditRecord> { return this.ready(this.audits) }
  private requireLeases(): KvTable<string, LeaseRecord> { return this.ready(this.leases) }
  private requireAssignments(): KvTable<string, AssignmentRecord> { return this.ready(this.assignments) }
  private requireBlockStyles(): KvTable<string, BlockStyleRecord> { return this.ready(this.blockStyles) }

  private pageVisible(pageId: string, _page: PageRecord, viewerPrincipalId: string): boolean {
    return this.resolveReadableRevision(pageId, viewerPrincipalId) !== undefined
  }

  private async addNotice(spaceId: string, pageId: string, kind: NoticeRecord['kind'], summary: string,
    recipientPrincipalId: string | null = null): Promise<void> {
    await this.requireNotices().put(randomUUID(), {
      spaceId, pageId, kind, recipientPrincipalId, summary: summary.slice(0, 160),
      readAt: null, archivedAt: null, createdAt: new Date().toISOString(),
    })
  }

  /**
   * The one writer of assignment notices. It runs after the task change is stored, so a failure here is logged and does
   * not report that change as failed. A change of owner archives the open notices addressed to anyone else.
   */
  private async settleAssignment(spaceId: string, pageId: string, change: AssignmentChange): Promise<void> {
    try {
      if ('shared' in change) {
        await this.addNotice(spaceId, pageId, 'assignment', change.shared)
        return
      }
      const now = new Date().toISOString()
      let closed = false
      for (const [id, notice] of [...this.requireNotices().entries()]) {
        if (notice.pageId !== pageId || notice.kind !== 'assignment' || notice.archivedAt !== null
          || notice.recipientPrincipalId === null || notice.recipientPrincipalId === change.owner) continue
        await this.requireNotices().put(id, { ...notice, archivedAt: now, readAt: notice.readAt ?? now })
        closed = true
      }
      if (closed) this.changed(spaceId, 'notice-resolved')
      const { owner } = change
      if (owner === null || owner === change.previous || owner === change.actorId) return
      const kind = this.requirePrincipals().get(owner)?.kind
      if (change.includeAgents !== true && kind !== 'local-user' && kind !== 'account') return
      await this.addNotice(spaceId, pageId, 'assignment', change.summary ?? this.requirePage(pageId).title, owner)
    } catch (error: unknown) {
      this.ctx.logger.warn(`space '${spaceId}' could not update the assignment notices of page '${pageId}'; the task change remains saved`, error)
    }
  }

  /** Read a page's stored audience before applying inherited ACL.
   * @param pageId - existing page.
   * @returns its audience, using the inherited Space default for pages without metadata.
   */
  pageAudience(pageId: string): 'space' | 'private' | 'team' {
    this.requirePage(pageId)
    return this.requirePageMeta().get(pageId)?.audience ?? 'space'
  }

  /**
   * Hide private pages from other members. Missing meta stays visible to the space.
   * @param pageId - page id.
   * @param audience - who can see it in lists.
   * @param actorId - editor.
   * @param authorize - optional current page authority and comparison checked before publication.
   */
  async setAudience(pageId: string, audience: 'space' | 'private' | 'team', actorId: string | null,
    authorize?: () => void): Promise<void> {
    return this.exclusive('properties', async () => {
      const page = this.requirePage(pageId)
      await this.requireDomain().transaction((tx) => {
        this.requireEditor(page.spaceId, actorId)
        authorize?.()
        const table = tx.table('page_meta')
        const previous = table.get(pageId)
        table.put(pageId, { properties: [], propertyRevision: 0, verified: false, createdBy: page.createdBy, ...previous, audience })
        revokeDocumentLinks(tx, pageId, audience !== 'space')
      })
      this.changed(page.spaceId, 'audience')
    })
  }

  private assertCommentText(body: string, attachmentCount = 0): void {
    if (body.trim() === '' && attachmentCount === 0) throw new SpaceStateError('page/forbidden', 'a comment needs text')
  }

  /**
   * Edit one's own comment or moderate it as a space administrator without triggering another AI reply.
   * @param commentId - existing comment.
   * @param body - next text; an attached file permits empty text.
   * @param actorId - current author or administrator.
   * @param expectedBody - exact text loaded before editing.
   * @param accessId - principal whose page access is checked; authorship and moderation still follow `actorId`.
   * @returns the committed comment with its original revision and attachments.
   */
  async editComment(commentId: string, body: string, actorId: string, expectedBody: string,
    accessId: string = actorId): Promise<Stored<CommentRecord>> {
    return this.changeComment(commentId, actorId, accessId, 'comment-edited', (current) => {
      if (current.body !== expectedBody) throw new SpaceStateError('page/revision-conflict', 'the comment changed while it was being edited')
      this.assertCommentText(body, current.attachments.length)
      return { ...current, body, editedAt: new Date().toISOString() }
    })
  }

  /** Store what `change` makes of a comment that `actorId` may edit, and announce it. */
  private changeComment(commentId: string, actorId: string, accessId: string, announced: 'comment-edited' | 'comment-deleted',
    change: (current: CommentRecord) => CommentRecord): Promise<Stored<CommentRecord>> {
    const pageId = this.requireComment(commentId).pageId
    return this.exclusive(`comments:${pageId}`, async () => {
      const current = this.requireComment(commentId)
      this.assertCommentEditor(current, actorId, accessId)
      const next = change(current)
      await this.requireComments().put(commentId, next)
      this.changed(this.requirePage(pageId).spaceId, announced)
      return { id: commentId, ...next }
    })
  }

  private assertCommentEditor(comment: CommentRecord, actorId: string, accessId: string): void {
    this.assertPageAction(comment.pageId, accessId, 'comment')
    this.assertPageAction(comment.pageId, accessId, 'read', comment.revisionId)
    if (comment.deletedAt !== null) throw new SpaceStateError('page/forbidden', 'the comment has been deleted')
    if (comment.authorId === actorId || actorId === 'owner') return
    // Access borrowed from another principal carries no moderation role.
    const role = actorId === accessId ? this.roleOf(this.requirePage(comment.pageId).spaceId, actorId) : null
    if (role !== 'owner' && role !== 'admin') throw new SpaceStateError('page/forbidden', 'only the author or an administrator may edit this comment')
  }

  /**
   * Resolve or reopen the root discussion without changing its revision anchor.
   * @param commentId - any comment in the discussion.
   * @param resolved - whether the discussion is complete.
   * @param actorId - who resolves it; stored as `resolvedBy`.
   * @param accessId - principal whose page access is checked.
   * @returns the updated root comment.
   */
  async resolveComment(commentId: string, resolved: boolean, actorId: string,
    accessId: string = actorId): Promise<Stored<CommentRecord>> {
    const pageId = this.requireComment(commentId).pageId
    return this.exclusive(`comments:${pageId}`, async () => {
      this.assertPageAction(pageId, accessId, 'comment')
      let rootId = commentId
      let current = this.requireComment(rootId)
      while (current.parentId !== null) { rootId = current.parentId; current = this.requireComment(rootId) }
      this.assertPageAction(pageId, accessId, 'read', current.revisionId)
      if (current.deletedAt !== null) throw new SpaceStateError('page/forbidden', 'the comment has been deleted')
      const next = { ...current, resolvedAt: resolved ? new Date().toISOString() : null, resolvedBy: resolved ? actorId : null }
      await this.requireComments().put(rootId, next)
      this.changed(this.requirePage(pageId).spaceId, 'comment-resolved')
      return { id: rootId, ...next }
    })
  }

  /**
   * Remove a comment's content while retaining the thread identity and child replies.
   * @param commentId - comment to delete.
   * @param actorId - current author or space administrator.
   * @param accessId - principal whose page access is checked; authorship and moderation still follow `actorId`.
   * @returns the retained tombstone.
   */
  async deleteComment(commentId: string, actorId: string, accessId: string = actorId): Promise<Stored<CommentRecord>> {
    return this.changeComment(commentId, actorId, accessId, 'comment-deleted', current => ({
      ...current, body: '', attachments: [], mentionedPrincipalIds: [],
      selection: null, deletedAt: new Date().toISOString(), replyState: 'none', replyError: null,
    }))
  }

  /**
   * Set foreground and optional background colors, preserving an omitted background.
   * @param pageId - containing page.
   * @param blockId - block identity.
   * @param color - CSS foreground color; inherit clears the explicit color.
   * @param backgroundColor - optional CSS background; transparent clears the fill.
   */
  async setBlockColor(pageId: string, blockId: string, color: string, backgroundColor?: string): Promise<void> {
    this.requirePage(pageId)
    const key = `${pageId}\0${blockId}`
    const previous = this.requireBlockStyles().get(key)
    await this.requireBlockStyles().put(key, {
      ...previous, pageId, blockId, color,
      ...(backgroundColor === undefined ? {} : { backgroundColor }),
    })
  }

  /**
   * Mark active notices as read and optionally archive them.
   * @param spaceId - containing space.
   * @param archived - whether to archive the open notices.
   * @param actorId - recipient whose visible notifications are being marked.
   * @returns the number of notices updated.
   */
  async markNotices(spaceId: string, archived: boolean, actorId: string): Promise<number> {
    const now = new Date().toISOString()
    let count = 0
    for (const [id, notice] of this.requireNotices().entries()) {
      if (notice.spaceId !== spaceId || notice.archivedAt !== null
        || (notice.recipientPrincipalId !== null && notice.recipientPrincipalId !== actorId)
        || !this.principalCan(notice.pageId, actorId, 'read')) continue
      await this.requireNotices().put(id, archived
        ? { ...notice, archivedAt: now, readAt: notice.readAt ?? now }
        : { ...notice, readAt: now })
      count += 1
    }
    return count
  }

  /**
   * List the notices addressed to one person on pages they can read now, newest first. Shared notices, which name no
   * recipient, are not included.
   * @param spaceId - containing space.
   * @param principalId - recipient.
   * @returns each notice with the current title and kind of its active page; archived notices stay listed.
   */
  listAddressedNotices(spaceId: string, principalId: string): readonly (Stored<NoticeRecord> & {
    readonly pageTitle: string
    readonly pageKind: PageRecord['kind']
  })[] {
    return [...this.requireNotices().entries()].flatMap(([id, notice]) => {
      if (notice.spaceId !== spaceId || notice.recipientPrincipalId !== principalId) return []
      const page = this.requirePages().get(notice.pageId)
      if (page === undefined || page.lifecycle !== 'active' || !this.principalCan(notice.pageId, principalId, 'read')) return []
      return [{ id, ...notice, pageTitle: page.title, pageKind: page.kind }]
    }).toSorted((left, right) => right.createdAt.localeCompare(left.createdAt))
  }

  /**
   * Mark one addressed notice read and archive it.
   * @param spaceId - containing space.
   * @param noticeId - notice to resolve.
   * @param actorId - the notice's recipient.
   * @param authorize - optional current authority check made before the write.
   * @returns `not-found` when the notice is absent, unreadable, or not addressed to the actor; `not-open` when it is already
   * archived; otherwise `resolved`.
   */
  async resolveNotice(spaceId: string, noticeId: string, actorId: string,
    authorize?: () => boolean): Promise<'resolved' | 'not-found' | 'not-open'> {
    return this.exclusive(`notice:${noticeId}`, async () => {
      const notice = this.requireNotices().get(noticeId)
      if (notice === undefined || notice.spaceId !== spaceId || notice.recipientPrincipalId !== actorId
        || !this.principalCan(notice.pageId, actorId, 'read') || authorize?.() === false) return 'not-found'
      if (notice.archivedAt !== null) return 'not-open'
      const now = new Date().toISOString()
      await this.requireNotices().put(noticeId, { ...notice, archivedAt: now, readAt: notice.readAt ?? now })
      this.changed(spaceId, 'notice-resolved')
      return 'resolved'
    })
  }

  /**
   * Refresh derived search and lookup rows atomically from committed pages and references; equal rows write nothing.
   * A failure preserves the prior index without rolling back its authoritative page changes.
   * @param spaceId - space id.
   */
  async rebuildIndex(spaceId: string): Promise<void> {
    const domain = this.requireDomain()
    await domain.transaction((tx) => {
      const search = tx.table('search_index'), keys = tx.table('key_index')
      const indexing = this.ctx.get('privacyPreferences')?.localIndexingEnabled() ?? true
      const desiredSearch = new Map<string, SearchIndexRecord>(), desiredKeys = new Map<string, KeyIndexRecord>()
      const ownedPages = new Set([...search.entries()].filter(([, row]) => row.spaceId === spaceId).map(([id]) => id))
      for (const [pageId, page] of tx.table('pages').entries()) {
        if (page.spaceId !== spaceId) continue
        ownedPages.add(pageId)
        const body = tx.table('revisions').get(page.headRevisionId)?.text ?? ''
        if (indexing) desiredSearch.set(pageId, { spaceId, pageId, title: page.title, body, createdBy: page.createdBy,
          parentId: page.parentId, updatedAt: page.updatedAt })
        const key = `page/${pageId}`, childKey = `ix/children/${spaceId}/${page.parentId ?? 'root'}/${page.orderKey}`
        desiredKeys.set(key, { key, pageId, revisionId: page.headRevisionId })
        desiredKeys.set(childKey, { key: childKey, pageId, revisionId: page.headRevisionId })
      }
      for (const reference of this.projectReferenceViews('owner', {})) {
        if (reference.fromSpaceId !== spaceId && reference.toSpaceId !== spaceId
          && !ownedPages.has(reference.fromPageId) && !ownedPages.has(reference.toPageId)) continue
        const key = `ix/ref-to/${reference.toPageId}/${reference.relationId}`, fromKey = `ix/ref-from/${reference.fromPageId}/${reference.relationId}`
        desiredKeys.set(key, { key, pageId: reference.fromPageId, revisionId: null })
        desiredKeys.set(fromKey, { key: fromKey, pageId: reference.toPageId, revisionId: null })
      }
      for (const [id, row] of search.entries()) if (row.spaceId === spaceId && !desiredSearch.has(id)) search.delete(id)
      for (const [id, row] of keys.entries()) {
        const owned = (row.pageId !== null && ownedPages.has(row.pageId)) || id.startsWith(`ix/children/${spaceId}/`)
        if (owned && !desiredKeys.has(id)) keys.delete(id)
      }
      for (const [id, row] of desiredSearch) if (!isDeepStrictEqual(search.get(id), row)) search.put(id, row)
      for (const [id, row] of desiredKeys) if (!isDeepStrictEqual(keys.get(id), row)) keys.put(id, row)
    })
  }

  /**
   * Record the host allowed to write this space until the lease expires.
   * @param spaceId - space id.
   * @param holder - hostname.
   * @param ttlMs - how long the lease lasts.
   * @returns the expiry.
   */
  async acquireLease(spaceId: string, holder: string, ttlMs: number): Promise<string> {
    return this.exclusive(`lease:${spaceId}`, async () => {
      this.requireSpace(spaceId)
      const current = this.requireLeases().get(spaceId)
      const now = Date.now()
      if (current !== undefined && current.holder !== holder && Date.parse(current.expiresAt) > now) {
        throw new SpaceStateError('forbidden', 'another host holds the write lease')
      }
      const expiresAt = new Date(now + ttlMs).toISOString()
      await this.requireLeases().put(spaceId, { spaceId, holder, expiresAt })
      return expiresAt
    })
  }

  /**
   * Record the agent assigned from a session sequence onward.
   * @param sessionId - session identity.
   * @param agentId - assigned agent.
   * @param seqFrom - first sequence carrying the assignment.
   */
  async stampAssignment(sessionId: string, agentId: string, seqFrom: number): Promise<void> {
    await this.requireAssignments().put(`${sessionId}\0${seqFrom}`, { sessionId, seqFrom, agentId })
  }

  /**
   * Change a member's display name.
   * @param spaceId - space id.
   * @param principalId - member.
   * @param displayName - next name.
   */
  async setDisplayName(spaceId: string, principalId: string, displayName: string): Promise<void> {
    const name = displayName.trim()
    if (name.length === 0) throw new Error('a member needs a name')
    const principal = this.requirePrincipals().get(principalId)
    if (principal === undefined) throw new Error(`principal '${principalId}' does not exist`)
    await this.requirePrincipals().put(principalId, { ...principal, displayName: name })
    const credential = this.requireCredentials().get(principalId)
    if (credential !== undefined && credential.spaceId === spaceId && credential.email === undefined) {
      await this.requireCredentials().put(principalId, { ...credential, name })
    }
  }

  /**
   * Replace a member password. The caller must already be that member or an owner.
   * @param spaceId - space id.
   * @param actorId - who asked.
   * @param principalId - whose password changes.
   * @param password - next password.
   */
  async resetPassword(spaceId: string, actorId: string, principalId: string, password: string): Promise<void> {
    if (password.length < 4) throw new Error('password must be at least 4 characters')
    const role = this.roleOf(spaceId, actorId)
    if (actorId !== principalId && role !== 'owner') throw new SpaceStateError('forbidden',
      'only the member or an owner can reset a password')
    const credential = this.requireCredentials().get(principalId)
    if (credential === undefined || credential.spaceId !== spaceId) throw new Error(`principal '${principalId}' has no password`)
    const salt = randomBytes(16).toString('hex')
    const passwordHash = scryptSync(password, salt, 32).toString('hex')
    await this.requireCredentials().put(principalId, { ...credential, salt, passwordHash })
  }

  /**
   * Read one task execution.
   * @param runId - run identity.
   * @returns the stored run.
   */
  getRun(runId: string): RunRecord & { id: string } {
    return structuredClone(this.requireRun(runId))
  }

  /**
   * Look up a retained attempt without treating an unknown ID as a ledger error.
   * Callers must separately authorize readers.
   * @param runId - exact attempt identity.
   * @returns a detached run, or undefined when the ID is unknown.
   */
  findRun(runId: string): Stored<RunRecord> | undefined {
    const run = this.requireRuns().get(runId)
    return run === undefined ? undefined : structuredClone({ id: runId, ...run })
  }

  private requireRun(runId: string): RunRecord & { id: string } {
    const run = this.requireRuns().get(runId)
    if (run === undefined) throw new Error(`run '${runId}' does not exist`)
    return { id: runId, ...run }
  }

  private requireView(viewId: string): ViewRecord & { id: string } {
    const view = this.requireViews().get(viewId)
    if (view === undefined) throw new Error(`view '${viewId}' does not exist`)
    return { id: viewId, ...view }
  }

  private async recordOperationFailure(
    spaceId: string, operation: string, actorId: string, targetId: string, error: unknown,
    completed: ReceiptRecord['items'], writtenRevisionIds: readonly string[], previewId: string | null,
  ): Promise<void> {
    const denied = error instanceof SpaceStateError && (error.code === 'page/forbidden'
      || error.code === 'space/not-member' || error.code === 'confirm/required' || error.code === 'forbidden')
    await this.note(spaceId, operation, actorId, completed.length > 0 || writtenRevisionIds.length > 0 ? 'partial' : denied ? 'denied' : 'failed', [
      ...completed,
      { targetId, result: denied ? 'denied' : 'conflict', status: denied ? 'denied' : 'failed',
        message: error instanceof Error ? error.message : 'operation failed',
        errorCode: error instanceof SpaceStateError ? error.code : error instanceof SpaceRevisionConflictError
          ? 'page/revision-conflict' : 'operation/failed' },
    ], writtenRevisionIds, previewId)
  }

  private async note(
    spaceId: string,
    operation: string,
    actorId: string,
    status: ReceiptRecord['status'],
    items: readonly {
      targetId: string
      result: 'written' | 'denied' | 'conflict'
      message: string
      status?: 'succeeded' | 'denied' | 'failed'
      errorCode?: string | null
      logActivity?: false
    }[],
    writtenRevisionIds: readonly string[] = [],
    previewId: string | null = null,
  ): Promise<string> {
    const id = randomUUID()
    await this.requireReceipts().put(id, {
      spaceId, operation, actorId, status, previewId, writtenRevisionIds: [...writtenRevisionIds],
      items: items.map(item => ({
        targetId: item.targetId,
        result: item.result,
        message: item.message,
        status: item.status ?? (item.result === 'denied' ? 'denied' : item.result === 'conflict' ? 'failed' : 'succeeded'),
        errorCode: item.errorCode ?? (item.result === 'written' ? null : item.result),
      })),
      createdAt: new Date().toISOString(),
    })
    for (const item of items) {
      if (item.logActivity === false) continue
      const target = item.targetId
      const pageId = this.requirePages().get(target) !== undefined ? target
        : this.requireRevisions().get(target)?.pageId ?? this.requireRuns().get(target)?.taskPageId
          ?? this.requireAgents().get(target)?.pageId ?? null
      const principal = this.requireMembers().get(`${spaceId}\0${target}`) === undefined ? undefined : this.requirePrincipals().get(target)
      if (pageId === null && target !== spaceId && principal === undefined) continue
      const subject = pageId === null && principal !== undefined ? `${principal.displayName} (${target}): ` : ''
      await this.requireAudits().put(randomUUID(), {
        spaceId, actorId, action: operation, pageId, detail: `${subject}${item.status ?? status}: ${item.message}`, at: new Date().toISOString(),
      })
    }
    return id
  }

  private isActiveSpaceAgent(spaceId: string, actorId: string): boolean {
    const member = this.requireMembers().get(`${spaceId}\0${actorId}`)
    if (member?.status === 'removed') return false
    // Permission checks run once per page, so only the matching agent and its anchor are read.
    return [...this.agentDirectories].some((directory) => {
      const agent = this.listedIn(directory, spaceId, actorId)
      return agent !== undefined && agent.status === 'active' && this.isAnchoredHere(agent, spaceId)
    })
  }

  /**
   * The identity a request stands for in one Space. `owner` names the person at this Host's computer. While an account
   * that does not own the Space is signed in, that person is the account, with the account's role; otherwise `owner`
   * keeps the Space owner's rights.
   */
  private localPrincipal(actorId: string, spaceId: string): string {
    if (actorId !== 'owner' || this.accountScope.mode !== 'account') return actorId
    const { principalId } = this.accountScope
    const member = this.requireMembers().get(`${spaceId}\0${principalId}`)
    return member?.status === 'active' && member.role === 'owner' ? 'owner' : principalId
  }

  private roleOf(spaceId: string, requested: string | null): CredentialRecord['role'] {
    const actorId = this.localPrincipal(requested ?? 'owner', spaceId)
    if (actorId === 'owner') return 'owner'
    const member = this.requireMembers().get(`${spaceId}\0${actorId}`)
    if (member !== undefined && member.status === 'active') return member.role
    if (this.isActiveSpaceAgent(spaceId, actorId)) return 'member'
    throw new SpaceStateError('space/not-member',
      `principal '${actorId}' is not a member`)
  }

  private async exclusive<T>(key: string, operation: () => Promise<T>): Promise<T> {
    if (this.stopping) throw new SpaceStateError('forbidden', 'space registry is closing')
    const predecessor = this.writes.get(key) ?? Promise.resolve()
    const { promise: settled, resolve: release } = Promise.withResolvers<void>()
    this.writes.set(key, settled)
    await predecessor
    try {
      return await operation()
    } finally {
      release()
      if (this.writes.get(key) === settled) this.writes.delete(key)
    }
  }

  private passwordHash(password: string, salt: string): string {
    return scryptSync(password, salt, 32).toString('hex')
  }

  private passwordMatches(password: string, salt: string, expected: string): boolean {
    const actual = scryptSync(password, salt, 32)
    const wanted = Buffer.from(expected, 'hex')
    /* v8 ignore next -- active credential hashes store 32-byte scrypt digests */
    if (actual.length !== wanted.length) return false
    return timingSafeEqual(actual, wanted)
  }

  private tokenHash(token: string): string {
    return createHash('sha256').update(token).digest('hex')
  }

  private openRun(taskPageId: string): Stored<RunRecord> | undefined {
    const found = [...this.requireRuns().entries()].find(([, run]) => run.taskPageId === taskPageId && run.endedAt === null)
    if (found === undefined) return undefined
    return { id: found[0], ...found[1] }
  }

  private async putTaskMeta(pageId: string, patch: Partial<TaskMetaRecord>): Promise<void> {
    const current = this.requireTaskMeta().get(pageId) ?? this.emptyTask()
    await this.requireTaskMeta().put(pageId, { ...current, ...patch })
  }

  private propertyText(pageId: string, propertyId: string): string {
    if (propertyId === databaseSystemFields.assignee) return this.requirePage(pageId).assigneeAgentId ?? ''
    if (propertyId === databaseSystemFields.status) return this.requirePage(pageId).status ?? ''
    if (propertyId === databaseSystemFields.project) return this.requireWorkstreams().primaryProjectOf(pageId) ?? ''
    if (propertyId === databaseSystemFields.priority) return String(this.requireTaskMeta().get(pageId)?.priority ?? '')
    return this.requirePropertyValues().get(`${pageId}\0${propertyId}`)?.text ?? ''
  }

  private dependencyCycle(spaceId: string, from: string, dependsOn: readonly string[]): boolean {
    const edges = new Map<string, string[]>()
    for (const edge of this.requireWorkstreams().dependencies(spaceId)) {
      const list = edges.get(edge.fromTaskPageId) ?? []
      list.push(edge.toTaskPageId)
      edges.set(edge.fromTaskPageId, list)
    }
    edges.set(from, [...(edges.get(from) ?? []), ...dependsOn])
    const seen = new Set<string>()
    const walk = (node: string): boolean => {
      if (seen.has(node)) return true
      seen.add(node)
      for (const next of edges.get(node) ?? []) {
        if (walk(next)) return true
      }
      seen.delete(node)
      return false
    }
    return walk(from)
  }

  private planProgress(spaceId: string, pageIds?: ReadonlySet<string>): SpaceSnapshot['planProgress'] {
    const items = [...this.requirePlanItems().entries()]
      .map(([id, item]) => ({ id, ...item }))
      .filter(item => this.requirePages().get(item.taskPageId)?.spaceId === spaceId && (pageIds === undefined
        || pageIds.has(item.taskPageId)))
    if (items.length === 0) return null
    const current = new Map<string, number>()
    for (const item of items) current.set(item.taskPageId, Math.max(current.get(item.taskPageId) ?? 0, item.planRevision))
    const live = items.filter(item => item.planRevision === current.get(item.taskPageId) && item.countable && item.state !== 'dropped')
    const planned = live.reduce((sum, item) => sum + item.weight, 0)
    const accepted = live.filter(item => item.state === 'accepted').reduce((sum, item) => sum + item.weight, 0)
    return { accepted, planned, ratio: planned === 0 ? null : accepted / planned }
  }

  /**
   * Spaces the actor may list. A null actor is the host and sees every space that is not archived.
   * @param actorId - principal id, or null for the host.
   * @param includeArchived - include archived Spaces accessible to the actor.
   * @returns spaces.
   */
  visibleSpaces(actorId: string | null, includeArchived: boolean = false): Stored<SpaceRecord>[] {
    return this.listSpaces().filter((space) => {
      if (space.deleted) return false
      if (!includeArchived && (space.archived || space.lifecycle === 'archived')) return false
      if (actorId === null || actorId === 'owner') {
        if (this.accountScope.mode === 'signed-out') return false
        if (this.accountScope.mode === 'account') {
          const scopedPrincipal = this.accountScope.principalId
          return [...this.requireMembers().entries()].some(([, member]) => member.spaceId === space.id
            && member.principalId === scopedPrincipal && member.status === 'active')
        }
        if (this.accountScope.mode === 'local-owner') {
          return ![...this.requireMembers().entries()].some(([, member]) => member.spaceId === space.id
            && member.role === 'owner' && member.status === 'active'
            && this.getPrincipal(member.principalId)?.kind === 'account')
        }
        return true
      }
      return [...this.requireMembers().entries()].some(([, member]) => member.spaceId === space.id
        && member.principalId === actorId && member.status === 'active')
    })
  }

  /**
   * Create the automatic space once.
   * @param language - `zh` or `en`, used only while the title source stays automatic.
   * @returns the existing or new space.
   */
  async ensureDefaultSpace(language: 'zh' | 'en'): Promise<Stored<SpaceRecord>> {
    const existing = this.listSpaces().find(space => space.titleSource === 'automatic' && !space.deleted)
    if (existing !== undefined) return existing
    const title = language === 'zh' ? '工作空间' : 'Workspace'
    return this.createSpace(title, null, null, 'automatic')
  }

  /**
   * Replace settings when the caller still has the current revision.
   * @param spaceId - space id.
   * @param expectedRevision - revision the caller read.
   * @param patch - fields that can change. Agent and guest default read stay `none`.
   * @returns the stored space.
   */
  async updateSettings(spaceId: string, expectedRevision: number, patch: Partial<Pick<SpaceRecord['settings'],
    'icon' | 'accent' | 'purpose' | 'boardWipLimits' | 'memberCanReadInherited' | 'memberCanWriteOwn' | 'orgStructureMinRole' | 'projectMinRole' | 'agentMayStartRuns' | 'confirm' | 'residency' | 'samlMetadataUrl' | 'scimEndpoint' | 'scimToken' | 'directoryUrl' | 'inputUsdPerMillion' | 'outputUsdPerMillion' | 'auditEnabled'>>): Promise<Stored<SpaceRecord>> {
    return this.exclusive(`settings:${spaceId}`, async () => {
      const space = this.requireSpace(spaceId)
      if (space.settings.revision !== expectedRevision) throw new SpaceStateError('page/revision-conflict', 'settings revision is stale')
      if (!spaceSettings.shape.boardWipLimits.safeParse(patch.boardWipLimits).success) {
        throw new SpaceStateError('page/forbidden', 'Each Work board limit must be a positive integer or null.')
      }
      const settings = { ...space.settings, ...patch, agentDefaultRead: 'none' as const, guestDefaultRead: 'none' as const,
        revision: space.settings.revision + 1 }
      const next = await this.requireSpaces().update(spaceId, current => ({ ...current, settings,
        revision: current.revision + 1, updatedAt: new Date().toISOString() }))
      this.changed(spaceId, 'settings')
      return { id: spaceId, ...next }
    })
  }

  /**
   * Mount another directory into a space. An active directory mounts into at most one space.
   * @param spaceId - space id.
   * @param directoryWorkspaceId - directory workspace.
   * @param label - optional label.
   * @param beforeMountId - mount to insert before, or null to append.
   * @param writerHost - host authorized to modify mounted file bytes.
   * @returns the stored mount.
   */
  async attachMount(spaceId: string, directoryWorkspaceId: string, label: string | null, beforeMountId: string | null,
    writerHost: string = ''): Promise<Stored<MountRecord>> {
    return this.exclusive('mounts', async () => {
      this.requireSpace(spaceId)
      if (this.mountTaken(directoryWorkspaceId, spaceId)) throw new SpaceStateError('mount/workspace-taken',
        `workspace '${directoryWorkspaceId}' is already mounted`)
      const mount = await this.putMount(spaceId, directoryWorkspaceId, label, beforeMountId, writerHost)
      const space = this.requireSpace(spaceId)
      const shouldPromotePrimary = space.mountWorkspaceId === null || this.scratchPrimarySpaces.has(spaceId)
      this.scratchPrimarySpaces.delete(spaceId)
      if (shouldPromotePrimary && space.mountWorkspaceId !== directoryWorkspaceId) {
        await this.requireSpaces().update(spaceId, current => ({ ...current,
          mountWorkspaceId: directoryWorkspaceId,
          revision: current.revision + 1, updatedAt: new Date().toISOString() }))
      }
      this.changed(spaceId, 'mount-attached')
      return mount
    })
  }

  /**
   * Authorize direct project access independently of any adopted page.
   * @param spaceId - containing space.
   * @param mountId - selected mount, or null for the primary linked project.
   * @param actorId - current owner or administrator; project files do not inherit page grants.
   * @returns the active linked mount.
   */
  authorizeProject(spaceId: string, mountId: string | null, actorId: string): Stored<MountRecord> {
    const space = this.requireSpace(spaceId)
    const role = this.roleOf(spaceId, actorId)
    if (role !== 'owner' && role !== 'admin') throw new SpaceStateError('page/forbidden', 'direct project access requires a space administrator')
    const found = [...this.requireMounts().entries()].find(([id, mount]) => mount.spaceId === spaceId && mount.status === 'active'
      && (mountId === null ? mount.directoryWorkspaceId === space.mountWorkspaceId : id === mountId))
    if (space.lifecycle !== 'active' || found === undefined) throw new SpaceStateError('page/forbidden', 'the linked project is unavailable')
    return { id: found[0], ...found[1] }
  }

  /**
   * Resolve an active mount under the principal's current space role.
   * @param mountId - linked project identity.
   * @param actorId - current principal; project reads require a space administrator.
   * @returns the authorized mount, including its containing space.
   */
  authorizeMount(mountId: string, actorId: string): Stored<MountRecord> {
    const mount = this.requireMounts().get(mountId)
    if (mount === undefined) throw new SpaceStateError('page/forbidden', 'the linked project is unavailable')
    return this.authorizeProject(mount.spaceId, mountId, actorId)
  }

  /**
   * Read mount metadata under the snapshot's current space-role visibility, without projecting pages or task acceptance.
   * Listing a mount does not authorize directory access; callers still use authorizeMount for its bytes.
   * @param spaceId - existing logical space.
   * @param viewerPrincipalId - current principal whose active membership filters the result.
   * @returns detached visible mounts, including detached entries; unknown, revoked and guest principals receive none.
   */
  listMounts(spaceId: string, viewerPrincipalId: string = 'owner'): readonly Stored<MountRecord>[] {
    this.requireSpace(spaceId)
    const member = this.requireMembers().get(`${spaceId}\0${viewerPrincipalId}`)
    if (viewerPrincipalId !== 'owner' && (member?.status !== 'active' || member.role === 'guest')) return []
    return structuredClone(this.rows(this.requireMounts(), mount => mount.spaceId === spaceId))
  }

  /**
   * Require an active mount owned by the calling host before touching directory bytes.
   * @param mountId - mount whose bytes will be read or changed.
   * @param hostId - stable identity of the host performing the filesystem operation.
   * @param options - pass `{ allowReadOnly: true }` only when reading directory bytes without modifying them.
   */
  assertMountWriter(mountId: string, hostId: string, options?: { readonly allowReadOnly?: boolean }): void {
    const mount = this.requireMounts().get(mountId)
    if (mount === undefined || mount.status !== 'active' || hostId === '' || mount.writerHost !== hostId) {
      throw new SpaceStateError('page/forbidden', 'this host does not own the active mount writer')
    }
    if (!options?.allowReadOnly && mount.access === 'read') {
      throw new SpaceStateError('page/forbidden', 'this linked folder is read-only')
    }
  }

  /**
   * Update the read/write access mode stored on an active linked directory mount.
   * @param spaceId - containing space.
   * @param mountId - active mount id.
   * @param actorId - current Space owner or administrator.
   * @param access - `'read'` for read-only or `'write'` for read-write.
   * @returns the updated stored mount.
   */
  async setMountAccess(spaceId: string, mountId: string, actorId: string, access: 'read' | 'write'): Promise<Stored<MountRecord>> {
    return this.exclusive('mounts', async () => {
      const authorized = this.authorizeProject(spaceId, mountId, actorId)
      if (access === 'read' && await isManagedSpaceDirectory(this.ctx, spaceId, authorized.directoryWorkspaceId)) {
        throw new SpaceStateError('page/forbidden', 'the managed Space directory cannot be made read-only')
      }
      const current = this.requireMounts().get(mountId)
      if (current === undefined || current.status !== 'active') {
        throw new SpaceStateError('page/forbidden', 'the linked project is unavailable')
      }
      const next: MountRecord = { ...current, access }
      await this.requireMounts().put(mountId, next)
      this.changed(spaceId, 'mount-changed')
      return { id: mountId, ...next }
    })
  }

  /**
   * Assign the main (primary) directory role of `spaceId` to a chosen active linked mount.
   * @param spaceId - containing space.
   * @param mountId - active mount chosen by the Space owner or administrator.
   * @param actorId - current Space owner or administrator.
   * @returns the chosen primary mount.
   */
  async setPrimaryMount(spaceId: string, mountId: string, actorId: string): Promise<Stored<MountRecord>> {
    return this.exclusive('mounts', async () => {
      const authorized = this.authorizeProject(spaceId, mountId, actorId)
      if (await isManagedSpaceDirectory(this.ctx, spaceId, authorized.directoryWorkspaceId)) {
        this.scratchPrimarySpaces.add(spaceId)
      } else {
        this.scratchPrimarySpaces.delete(spaceId)
      }
      await this.requireSpaces().update(spaceId, current => ({
        ...current,
        mountWorkspaceId: authorized.directoryWorkspaceId,
        revision: current.revision + 1,
        updatedAt: new Date().toISOString(),
      }))
      this.changed(spaceId, 'mount-changed')
      return authorized
    })
  }

  /**
   * Detach a mount. The directory workspace and running tasks stay.
   * @param mountId - mount id.
   * @param options - when `nextPrimaryMountId` is passed, assign the primary role to that chosen mount
   * (or `null` for none) rather than the first remaining mount.
   * @returns the stored mount.
   */
  async detachMount(mountId: string, options?: { readonly nextPrimaryMountId?: string | null }): Promise<Stored<MountRecord>> {
    return this.exclusive('mounts', async () => {
      const mount = this.requireMounts().get(mountId)
      if (mount === undefined) throw new Error(`mount '${mountId}' does not exist`)
      const next = { ...mount, status: 'detached' as const }
      await this.requireMounts().put(mountId, next)
      const space = this.requireSpace(mount.spaceId)
      if (space.mountWorkspaceId === mount.directoryWorkspaceId) {
        this.scratchPrimarySpaces.delete(mount.spaceId)
        let nextWorkspaceId: string | null = null
        if (options !== undefined && 'nextPrimaryMountId' in options) {
          if (options.nextPrimaryMountId != null && options.nextPrimaryMountId !== '') {
            const chosen = this.requireMounts().get(options.nextPrimaryMountId)
            if (chosen !== undefined && chosen.spaceId === mount.spaceId && chosen.status === 'active') {
              nextWorkspaceId = chosen.directoryWorkspaceId
              if (await isManagedSpaceDirectory(this.ctx, mount.spaceId, nextWorkspaceId)) {
                this.scratchPrimarySpaces.add(mount.spaceId)
              }
            }
          }
        } else {
          const replacement = [...this.requireMounts().entries()].find(([, item]) => item.spaceId === mount.spaceId
            && item.status === 'active')
          nextWorkspaceId = replacement?.[1].directoryWorkspaceId ?? null
        }
        await this.requireSpaces().update(mount.spaceId, current => ({ ...current,
          mountWorkspaceId: nextWorkspaceId,
          revision: current.revision + 1, updatedAt: new Date().toISOString() }))
      }
      this.changed(mount.spaceId, 'mount-detached')
      return { id: mountId, ...next }
    })
  }

  /**
   * Remove a member, retain the membership record, and revoke its existing sign-ins.
   * @param spaceId - space id.
   * @param actorId - owner or admin.
   * @param principalId - member to remove.
   * @returns the stored membership.
   */
  async removeMember(spaceId: string, actorId: string, principalId: string): Promise<MemberRecord> {
    return this.exclusive(`credentials:${spaceId}`, () => this.exclusive(`membership:${spaceId}`, async () => {
      if (actorId !== undefined && principalId === actorId) {
        throw new SpaceStateError('cannot-remove-self', 'You cannot remove yourself from the Space.')
      }
      this.assertRole(spaceId, actorId, 'admin')
      const key = `${spaceId}\0${principalId}`
      const member = this.requireMembers().get(key)
      if (member === undefined) throw new SpaceStateError('space/not-member', `principal '${principalId}' is not a member`)
      if (member.role === 'owner') this.assertOwnerRemains(spaceId, principalId)
      const next = { ...member, status: 'removed' as const, removedAt: new Date().toISOString() }
      const signIns = [...this.requireLogins().entries()].filter(([, login]) =>
        login.spaceId === spaceId && login.principalId === principalId)
      await this.ready(this.domain).transaction((tx) => {
        tx.table('members').put(key, next)
        for (const [tokenHash] of signIns) tx.table('logins').delete(tokenHash)
      })
      this.memberRevocations.set(key, {})
      void this.ctx.parallel('space/member-removed', { spaceId, principalId }).catch((error: unknown) => {
        this.ctx.logger.error('Space membership was removed, but a revocation listener failed.', error)
      })
      this.changed(spaceId, 'member')
      await this.note(spaceId, 'remove-member', actorId, 'succeeded', [{ targetId: principalId, result: 'written', message: 'removed' }])
      return next
    }))
  }

  /**
   * Change a member's role. An agent cannot become owner, and the space keeps one owner.
   * @param spaceId - space id.
   * @param actorId - owner.
   * @param principalId - member.
   * @param role - next role.
   * @returns the stored membership.
   */
  async setRole(spaceId: string, actorId: string, principalId: string, role: MemberRecord['role']): Promise<MemberRecord> {
    return this.exclusive(`membership:${spaceId}`, async () => {
      this.assertRole(spaceId, actorId, 'owner')
      const current = this.requireMembers().get(`${spaceId}\0${principalId}`)
      if (current?.role === 'owner' && role !== 'owner') this.assertOwnerRemains(spaceId, principalId)
      const saved = await this.setMember(spaceId, principalId, role)
      this.changed(spaceId, 'member-role')
      await this.note(spaceId, 'set-role', actorId, 'succeeded', [{ targetId: principalId, result: 'written', message: `${current?.role ?? 'none'} → ${role}` }])
      return saved
    })
  }

  /**
   * Append a prose revision made of blocks.
   * @param pageId - page id.
   * @param expectedHeadId - head the caller read.
   * @param blocks - paragraph, heading, list, code, and reference blocks.
   * @param authorId - author.
   * @param preconditions - optional complete-state revision and live delegation checks inside the page write queue.
   * @returns the new revision.
   */
  async editBlocks(pageId: string, expectedHeadId: string, blocks: readonly ProseBlock[],
    authorId: string, preconditions: PageWritePreconditions = {}): Promise<Stored<RevisionRecord>> {
    this.assertPageAction(pageId, authorId, 'write')
    return this.appendRevision(pageId, expectedHeadId, { text: this.blocksText(blocks) }, { origin: 'edit', blocks,
      authorPrincipalId: authorId, preconditions })
  }

  /**
   * Store bytes, then create a file page that points at the blob.
   * @param input - parent, file name, media type, and base64 bytes.
   * @returns the page and revision.
   */
  async upload(input: {
    spaceId: string
    parentId: string | null
    fileName: string
    mediaType: string
    data: string
    authorId: string | null
  }): Promise<{ page: Stored<PageRecord>; revision: Stored<RevisionRecord> }> {
    return this.uploadFileRecord(input)
  }

  /**
   * Upload a file for an authorized commenter without granting page-edit rights.
   * @param pageId - discussion page that contains the attachment.
   * @param actorId - commenter whose permission is rechecked at publication.
   * @param file - exact selected file bytes and display metadata.
   * @returns the file page and its immutable revision.
   */
  async uploadCommentAttachment(pageId: string, actorId: string, file: { fileName: string; mediaType: string; data: string }):
  Promise<{ page: Stored<PageRecord>; revision: Stored<RevisionRecord> }> {
    const page = this.requirePage(pageId)
    this.assertPageAction(pageId, actorId, 'comment')
    this.assertPageAction(pageId, actorId, 'read')
    return this.uploadFileRecord({ ...file, spaceId: page.spaceId, parentId: pageId, authorId: actorId }, pageId)
  }

  private async uploadFileRecord(input: Parameters<SpaceRegistry['upload']>[0], commentParentId?: string, workSetId?: string):
  Promise<{ page: Stored<PageRecord>; revision: Stored<RevisionRecord> }> {
    if (commentParentId === undefined) this.assertDestination(input.spaceId, input.parentId, input.authorId ?? 'owner')
    const blobId = await this.storeBlob(input.spaceId, input.mediaType, input.data)
    const blob = this.requireBlobs().get(blobId)
    /* v8 ignore next -- storeBlob returns an id it just wrote */
    if (blob === undefined) throw new Error('uploaded bytes were not stored')
    return this.createPageRecord({
      spaceId: input.spaceId, parentId: input.parentId, title: input.fileName, kind: 'content', bodyKind: 'file',
      mediaType: input.mediaType, digest: blob.digest, blobId, fileName: input.fileName,
      byteSize: blob.byteSize, ...(input.authorId === null ? {} : { actorId: input.authorId }), origin: 'import',
    }, undefined, commentParentId, workSetId)
  }

  /**
   * Append a revision with a new media type. The previous bytes stay addressable.
   * @param pageId - page id.
   * @param expectedHeadId - head the caller read.
   * @param mediaType - target media type.
   * @param authorId - author.
   * @returns the new revision.
   */
  async convertPage(pageId: string, expectedHeadId: string, mediaType: string, authorId: string): Promise<Stored<RevisionRecord>> {
    this.assertPageAction(pageId, authorId, 'write')
    this.assertTextConversion(pageId, mediaType)
    const page = this.requirePage(pageId)
    const head = this.requireRevision(page.headRevisionId)
    return this.appendRevision(pageId, expectedHeadId, { text: head.text, digest: head.digest }, {
      origin: 'convert', mediaType, authorPrincipalId: authorId, blocks: head.blocks, blobId: head.blobId, fileName: head.fileName,
    })
  }

  /**
   * Move a page under a parent and optionally before a sibling.
   * @param pageId - page id.
   * @param parentId - new parent, or null.
   * @param beforePageId - sibling to insert before, or null.
   * @param actorId - actor.
   * @param preconditions - optional complete-state revision and live destination checks inside the write queue.
   * @returns the stored page.
   */
  async movePage(pageId: string, parentId: string | null, beforePageId: string | null, actorId: string,
    preconditions: PageWritePreconditions = {}): Promise<Stored<PageRecord>> {
    const page = this.requirePage(pageId)
    if (page.kind === 'organization') this.assertRole(page.spaceId, actorId, this.requireSpace(page.spaceId).settings.orgStructureMinRole)
    else this.assertPageAction(pageId, actorId, 'write')
    return this.updatePage(pageId, { parentId, beforePageId }, undefined, undefined, preconditions)
  }

  /**
   * Store one reference. A run's input pins are a separate copy.
   * @param input - reference fields.
   * @param preconditions - optional source page revision and live target authorization checks.
   * @returns the stored reference.
   */
  async addReference(input: {
    fromPageId: string
    fromSpaceId: string
    toPageId: string
    toSpaceId: string
    kind: ReferenceRecord['kind']
    pin: string
    anchor: string | null
    createdBy: string | null
    anchorKind?: ReferenceRelationRecord['anchorKind']
  }, preconditions: PageWritePreconditions = {}): Promise<ReferenceView> {
    const actorId = input.createdBy ?? 'owner'
    const result = await this.writeReferences({ fromPageId: input.fromPageId, fromSpaceId: input.fromSpaceId,
      actorId, kind: input.kind, mode: 'retain', owner: { kind: 'declaration', group: 'manual', scopeId: actorId, principalId: actorId },
      references: [{ toPageId: input.toPageId, toSpaceId: input.toSpaceId, pin: input.pin, anchor: input.anchor,
        ...(input.anchorKind === undefined ? {} : { anchorKind: input.anchorKind }) }] }, preconditions)
    const first = result[0]
    if (first === undefined) throw new Error('The requested reference was not staged')
    return first
  }

  /**
   * Retain or replace one explicitly owned declaration group atomically; protected evidence claims are never replaced.
   * @param input - Exact scoped targets and server-validated ownership; omitted owners resolve to the caller's task declaration group.
   * @param preconditions - Source revision and delegated authority repeated inside the queued transaction.
   * @returns detached exact relation views identifying the caller's claims; hidden assertions are omitted.
   */
  async writeReferences(input: {
    fromPageId: string
    fromSpaceId: string
    actorId: string
    kind: ReferenceRecord['kind']
    mode: 'retain' | 'replace'
    owner?: Extract<ReferenceOwner, { kind: 'declaration' | 'run' }>
    references: readonly {
      toPageId: string
      toSpaceId: string
      pin: string
      anchor: string | null
      anchorKind?: ReferenceRelationRecord['anchorKind']
    }[]
  }, preconditions: PageWritePreconditions = {}): Promise<readonly ReferenceView[]> {
    return this.exclusive(`page:${input.fromPageId}`, async () => {
      const domain = this.requireDomain()
      const result = await domain.transaction((tx) => {
        const page = this.requirePage(input.fromPageId)
        this.assertPageWrite(page, preconditions)
        this.assertPageAction(input.fromPageId, input.actorId, 'write')
        if (page.spaceId !== input.fromSpaceId) throw new SpaceStateError('page/forbidden', 'The reference source belongs to another space.')
        const owner = input.owner ?? { kind: 'declaration' as const,
          group: input.kind === 'input' ? 'task-input' as const : input.kind === 'output' ? 'task-output' as const : 'manual' as const,
          scopeId: input.actorId, principalId: input.actorId }
        if (owner.kind === 'declaration') {
          if (owner.principalId !== input.actorId) throw new SpaceStateError('page/forbidden', 'A declaration group belongs to another principal.')
          if (owner.scopeId !== input.actorId) {
            const set = this.requireWorkSets().get(owner.scopeId)
            if (set?.authorizedBy !== input.actorId) throw new SpaceStateError('page/forbidden', 'The declaration delegation is unavailable.')
            this.assertWorkSetPage(owner.scopeId, input.fromPageId, 'write')
          }
        } else {
          const run = this.requireRun(owner.runId)
          if (owner.taskId !== input.fromPageId || run.taskPageId !== input.fromPageId || run.endedAt !== null
            || this.getRunWorkSet(owner.runId).authorizedBy !== input.actorId || input.mode === 'replace') {
            throw new SpaceStateError('page/forbidden',
              'Execution evidence claims require their active authorized attempt and cannot be replaced.')
          }
        }
        const store = this.referenceStore(tx), requested = new Map<string, ReferenceRelationRecord>()
        for (const target of input.references) {
          const destination = this.requirePage(target.toPageId), revisionId = target.pin === 'head' ? destination.headRevisionId : target.pin
          if (destination.spaceId !== target.toSpaceId
            || this.resolveReadableRevision(target.toPageId, input.actorId, revisionId) === undefined) {
            throw new SpaceStateError('page/forbidden', 'A requested reference target revision is unavailable to the current actor.')
          }
          if (target.anchorKind === 'block' && (target.anchor === null
            || !this.hasReferenceBlock(this.requireRevision(revisionId).blocks, target.anchor))) {
            throw new SpaceStateError('page/not-found', 'The reference block is unavailable in the selected revision.')
          }
          if (target.anchorKind === 'content') {
            let value: unknown
            try { value = JSON.parse(target.anchor ?? '') } catch (error) {
              const failure = new SpaceStateError('page/forbidden', 'The exact content anchor is malformed.')
              failure.cause = error; throw failure
            }
            if (target.pin === 'head' || !spaceContentAnchor.safeParse(value).success) {
              throw new SpaceStateError('page/forbidden', 'A content anchor requires a valid exact revision selection.')
            }
          }
          if (owner.kind === 'declaration' && owner.scopeId !== input.actorId
            && this.resolveWorkSetRevision(owner.scopeId, target.toPageId, revisionId) === undefined) {
            throw new SpaceStateError('page/forbidden', 'The target is outside the declaration delegation.')
          }
          const relation: ReferenceRelationRecord = { fromPageId: input.fromPageId, fromSpaceId: input.fromSpaceId,
            toPageId: target.toPageId, toSpaceId: target.toSpaceId, kind: input.kind, pin: target.pin, anchor: target.anchor,
            anchorKind: target.anchor === null ? null : target.anchorKind ?? 'legacy' }
          requested.set(canonicalReference(relation).id, relation)
        }
        const now = new Date(Math.max(Date.now(), Date.parse(page.updatedAt) + 1)).toISOString()
        let changed = false, removed = false
        if (input.mode === 'replace') for (const [id, claim] of store.claims.entries()) {
          if (claim.retractedAt !== null || !isDeepStrictEqual(claim.owner, owner) || requested.has(claim.relationId)) continue
          const relation = store.relations.get(claim.relationId)
          if (relation?.fromPageId !== input.fromPageId || relation.kind !== input.kind
            || this.resolveReadableRevision(relation.toPageId, input.actorId, relation.pin === 'head' ? undefined : relation.pin) === undefined) continue
          store.claims.put(id, { ...claim, retractedAt: now, retractedBy: input.actorId }); changed = true; removed = true
        }
        const ids: ReferenceClaimId[] = []
        for (const relation of requested.values()) {
          const before = [...store.claims.entries()].some(([, claim]) => claim.retractedAt === null
            && claim.relationId === canonicalReference(relation).id && isDeepStrictEqual(claim.owner, owner))
          const claim = stageReferenceClaim(store, relation, owner, { createdAt: now, createdBy: input.actorId })
          ids.push(claim.id); changed ||= !before
        }
        if (changed) {
          tx.table('pages').put(input.fromPageId, { ...page, updatedAt: now })
          tx.table('audits').put(randomUUID(), { spaceId: page.spaceId, actorId: input.actorId, action: 'reference-claims', pageId: input.fromPageId,
            detail: JSON.stringify({ owner, mode: input.mode, claimIds: ids, removed }), at: now })
        }
        return { ids, changed, removed }
      })
      const views = this.listReferences(input.fromSpaceId, input.actorId, { fromPageId: input.fromPageId, kind: input.kind, history: true })
      const resultRows = result.ids.map((id) => {
        const view = views.find(row => row.claims.some(claim => claim.id === id)), claim = view?.claims.find(claim => claim.id === id)
        if (view === undefined || claim === undefined) throw new Error('The committed reference claim is unavailable')
        return { ...view, id, createdAt: claim.createdAt, createdBy: claim.createdBy }
      })
      if (result.changed) this.changed(input.fromSpaceId, result.removed ? 'reference-removed' : 'reference-added')
      return resultRows
    })
  }

  /**
   * Delete one reference row.
   * @param referenceId - reference id.
   * @param actorId - principal authorized to edit the source page.
   * @param preconditions - optional source page revision and live authorization checks.
   * @returns whether a row was stored.
   */
  async uncite(referenceId: string, actorId: string, preconditions: PageWritePreconditions = {}): Promise<boolean> {
    const reference = this.requireReferences().get(referenceId)
    if (reference === undefined) return false
    return this.exclusive(`page:${reference.fromPageId}`, async () => {
      this.assertPageWrite(this.requirePage(reference.fromPageId), preconditions)
      return this.unciteReference(referenceId, actorId)
    })
  }

  private async unciteReference(referenceId: string, actorId: string, parentWrites?: OperationWrites): Promise<boolean> {
    const domain = this.requireDomain()
    const result = await domain.transaction((tx) => {
      const store = this.referenceStore(tx), alias = store.aliases.get(referenceId), id = alias?.claimId ?? ReferenceClaimId(referenceId)
      const claim = store.claims.get(id)
      if (claim === undefined || claim.retractedAt !== null) return null
      const relation = store.relations.get(claim.relationId)
      if (relation === undefined) throw new Error('A retained claim has no canonical relation')
      if (!this.canRetractReference(claim, relation, actorId)) throw new SpaceStateError('page/forbidden',
        'This claim belongs to protected evidence or another declaration owner; edit the owning declaration instead.')
      const page = this.requirePage(relation.fromPageId), now = new Date(Math.max(Date.now(), Date.parse(page.updatedAt) + 1)).toISOString()
      store.claims.put(id, { ...claim, retractedAt: now, retractedBy: actorId })
      tx.table('pages').put(relation.fromPageId, { ...page, updatedAt: now })
      tx.table('audits').put(randomUUID(), { spaceId: relation.fromSpaceId, actorId, action: 'reference-retracted',
        pageId: relation.fromPageId,
        detail: JSON.stringify({ claimId: id, relationId: claim.relationId,
          legacyId: alias === undefined ? null : referenceId }), at: now })
      if (parentWrites === undefined) tx.table('receipts').put(randomUUID(), { spaceId: relation.fromSpaceId, operation: 'uncite',
        actorId, status: 'succeeded', previewId: null, writtenRevisionIds: [], createdAt: now,
        items: [{ targetId: relation.fromPageId, result: 'written', status: 'succeeded', message: 'reference claim retracted', errorCode: null }] })
      return relation
    })
    if (result !== null) {
      parentWrites?.items.push({ targetId: result.fromPageId, result: 'written', status: 'succeeded', message: 'reference claim retracted', errorCode: null })
      this.changed(result.fromSpaceId, 'reference-removed')
    }
    return result !== null
  }


  /**
   * Execute independent page mutations with one durable aggregate receipt and per-item authorization.
   * @param input - containing space, authorizer, and ordered operations.
   * @returns item outcomes and the persisted aggregate receipt identity.
   */
  async executeBatch(input: {
    spaceId: string
    actorId: string
    ops: readonly { kind: 'trash' | 'uncite' | 'convert'; pageId: string; referenceId?: string; mediaType?: string }[]
  }): Promise<{ status: 'succeeded' | 'partial' | 'failed'
    items: { targetId: string; status: 'succeeded' | 'failed'; message: string }[]
    receiptIds: string[] }> {
    this.requireSpace(input.spaceId)
    const writes: OperationWrites = { items: [], revisionIds: [] }
    const items: { targetId: string; status: 'succeeded' | 'failed'; message: string }[] = []
    for (const op of input.ops) {
      try {
        const page = this.requirePage(op.pageId)
        if (page.spaceId !== input.spaceId) throw new SpaceStateError('page/forbidden', 'batch targets must belong to the selected space')
        this.assertPageAction(op.pageId, input.actorId, 'write')
        if (op.kind === 'trash') {
          await this.exclusive('run-state', async () => {
            if (this.openRun(op.pageId) !== undefined) throw new SpaceStateError('task/active-run', 'a running task cannot enter the trash')
            await this.setLifecycle(op.pageId, 'trashed', writes)
          })
        } else if (op.kind === 'uncite') {
          const referenceId = op.referenceId ?? op.pageId
          const reference = this.requireReferences().get(referenceId)
          if (reference === undefined || reference.fromPageId !== op.pageId) {
            throw new SpaceStateError('page/not-found', 'the reference does not belong to this page')
          }
          await this.unciteReference(referenceId, input.actorId, writes)
        } else {
          const mediaType = op.mediaType ?? 'text/plain'
          this.assertTextConversion(op.pageId, mediaType)
          const previewId = await this.previewOperation({ pageId: op.pageId, actorId: input.actorId, op: 'edit',
            expectedHeadId: page.headRevisionId, payload: { mediaType, operation: 'convert' }, previewId: null })
          if (previewId !== null) throw new SpaceStateError('confirm/required', `confirmation required for preview ${previewId}`)
          const head = this.requireRevision(page.headRevisionId)
          await this.exclusive(`page:${op.pageId}`, () => this.commitRevision(op.pageId, page.headRevisionId,
            { text: head.text, digest: head.digest }, { origin: 'convert', mediaType, authorPrincipalId: input.actorId, blocks: head.blocks }, writes))
        }
        items.push({ targetId: op.pageId, status: 'succeeded', message: op.kind })
      } catch (error) {
        const message = error instanceof Error ? error.message : 'operation failed'
        items.push({ targetId: op.pageId, status: 'failed', message })
        const denied = error instanceof SpaceStateError && (error.code === 'page/forbidden' || error.code === 'confirm/required')
        writes.items.push({ targetId: op.pageId, result: denied ? 'denied' : 'conflict', status: denied ? 'denied' : 'failed', message,
          errorCode: error instanceof SpaceStateError ? error.code : 'operation/failed' })
      }
    }
    const failed = items.filter(item => item.status === 'failed').length
    const status = failed === 0 ? 'succeeded' : failed < items.length || writes.revisionIds.length > 0 ? 'partial' : 'failed'
    const receiptId = await this.note(input.spaceId, 'batch', input.actorId, status, writes.items, writes.revisionIds)
    return { status, items, receiptIds: [receiptId] }
  }

  private assertTextConversion(pageId: string, mediaType: string): void {
    const page = this.requirePage(pageId)
    const head = this.requireRevision(page.headRevisionId)
    if (page.bodyKind !== 'prose' || head.blobId !== null || (mediaType !== 'text/plain' && mediaType !== 'text/markdown')) {
      throw new SpaceStateError('page/forbidden', 'unsupported conversion: only prose text and Markdown representations are available')
    }
  }

  /**
   * Commit fetched external content only while the expected page head and cursor match.
   * Retrieval happens before this operation; a conflict preserves the current head.
   * @param pageId - external page to refresh.
   * @param expectedHeadId - revision the caller read before retrieval.
   * @param uri - final retrieved address.
   * @param cursor - cursor from the caller's revision, or null before the first sync.
   * @param digest - digest computed from the retrieved content.
   * @param authorId - actor authorized to write the page.
   * @param text - complete retrieved content; never a truncated response or error page.
   * @returns the appended revision, or null after retaining a conflicting edit.
   */
  async syncExternal(pageId: string, expectedHeadId: string, uri: string, cursor: string | null, digest: string,
    authorId: string, text: string): Promise<Stored<RevisionRecord> | null> {
    const page = this.requirePage(pageId)
    if (page.bodyKind !== 'external') throw new SpaceStateError('page/forbidden', 'page is not an external resource')
    this.assertPageAction(pageId, authorId, 'write')
    const head = this.requireRevision(page.headRevisionId)
    if (page.headRevisionId !== expectedHeadId || head.syncCursor !== cursor) {
      await this.openConflict(pageId, expectedHeadId, text)
      return null
    }
    return this.appendRevision(pageId, expectedHeadId, { text, digest }, {
      origin: 'sync', externalUri: uri, syncCursor: digest, authorPrincipalId: authorId,
    })
  }

  /**
   * Share a page. The default policy writes a preview until `previewId` is consumed.
   * @param input - grantee and actions.
   * @returns the preview id when confirmation is still required, or null after the grant is stored.
   */
  async share(input: {
    pageId: string
    granteePrincipalId: string
    actions: readonly GrantAction[]
    expiresAt: string | null
    pinRevisionId?: string | null
    actorId: string
    previewId: string | null
  }): Promise<string | null> {
    const page = this.requirePage(input.pageId)
    const completed: ReceiptRecord['items'] = []
    const writtenRevisionIds: string[] = []
    try {
      this.assertPageAction(input.pageId, input.actorId, 'share')
      const preview = await this.consumeConfirm(page.spaceId, 'share', input.actorId, input.pageId, input.previewId, {
        targetSpaceId: null, parentId: null, granteePrincipalId: input.granteePrincipalId, actions: input.actions,
        expiresAt: input.expiresAt, pinRevisionId: input.pinRevisionId ?? null,
      })
      if (preview !== null) return preview
      await this.grantPrincipal(input.pageId, input.granteePrincipalId, input.actions, input.pinRevisionId ?? null, input.expiresAt)
      completed.push({ targetId: input.pageId, result: 'written', message: 'grant stored', status: 'succeeded', errorCode: null })
      await this.note(page.spaceId, 'share', input.actorId, 'succeeded', completed, [], input.previewId)
      return null
    } catch (error) {
      await this.recordOperationFailure(page.spaceId, 'share', input.actorId, input.pageId, error, completed, writtenRevisionIds, input.previewId)
      throw error
    }
  }

  /**
   * Copy a page into another space. The default policy asks first.
   * @param input - source page, target space, and parent.
   * @returns a preview id, or the new page after confirmation.
   */
  async crossSpaceCopy(input: {
    pageId: string
    targetSpaceId: string
    parentId: string | null
    actorId: string
    previewId: string | null
  }): Promise<{ previewId: string | null; page: Stored<PageRecord> | null }> {
    const page = this.requirePage(input.pageId)
    const completed: ReceiptRecord['items'] = []
    const writtenRevisionIds: string[] = []
    try {
      this.assertPageAction(input.pageId, input.actorId, 'copy')
      this.assertDestination(input.targetSpaceId, input.parentId, input.actorId)
      const preview = await this.consumeConfirm(page.spaceId, 'cross-space-copy', input.actorId, input.pageId, input.previewId, {
        targetSpaceId: input.targetSpaceId, parentId: input.parentId, granteePrincipalId: null, actions: [], expiresAt: null,
      })
      if (preview !== null) return { previewId: preview, page: null }
      this.requireSpace(input.targetSpaceId)
      const head = this.requireRevision(page.headRevisionId)
      const sourceBlob = head.blobId === null ? undefined : this.requireBlobs().get(head.blobId)
      if (head.blobId !== null && sourceBlob === undefined) throw new SpaceStateError('page/not-found', 'source file bytes are unavailable')
      const blobId = sourceBlob === undefined ? null : await this.storeBlob(input.targetSpaceId, sourceBlob.mediaType, sourceBlob.data)
      const copy = await this.createPageRecord({
        spaceId: input.targetSpaceId, title: page.title, kind: page.kind === 'agent' ? 'content' : page.kind,
        bodyKind: page.bodyKind === 'mount-file' ? 'prose' : page.bodyKind, mediaType: page.mediaType, text: head.text,
        parentId: input.parentId, sourcePageId: input.pageId, sourceRevisionId: page.headRevisionId, origin: 'copy', actorId: input.actorId,
        organizationRole: page.organizationRole,
        blocks: head.blocks, digest: head.digest, blobId, fileName: head.fileName, byteSize: head.byteSize, language: head.language,
      }, { items: completed, revisionIds: writtenRevisionIds })
      await this.copyPageProperties(input.pageId, copy.page.id)
      await this.addReference({
        fromPageId: copy.page.id, fromSpaceId: input.targetSpaceId, toPageId: input.pageId, toSpaceId: page.spaceId,
        kind: 'source', pin: page.headRevisionId, anchor: null, createdBy: input.actorId,
      })
      await this.note(page.spaceId, 'cross-space-copy', input.actorId, 'succeeded', completed, writtenRevisionIds, input.previewId)
      return { previewId: null, page: copy.page }
    } catch (error) {
      await this.recordOperationFailure(page.spaceId, 'cross-space-copy', input.actorId, input.pageId, error, completed, writtenRevisionIds, input.previewId)
      throw error
    }
  }

  /**
   * Permanently delete a page body. Confirmation comes from the space policy.
   * @param pageId - page id.
   * @param actorId - actor.
   * @param previewId - preview from the previous call, or null.
   * @returns the preview id, or null after the page is purged.
   */
  async purgeConfirmed(pageId: string, actorId: string, previewId: string | null): Promise<string | null> {
    const page = this.requirePage(pageId)
    const completed: ReceiptRecord['items'] = []
    const writtenRevisionIds: string[] = []
    try {
      this.assertPageAction(pageId, actorId, 'admin')
      if (page.kind === 'organization') this.assertRole(page.spaceId, actorId, this.requireSpace(page.spaceId).settings.orgStructureMinRole)
      const preview = await this.consumeConfirm(page.spaceId, 'purge', actorId, pageId, previewId, {
        targetSpaceId: null, parentId: null, granteePrincipalId: null, actions: [], expiresAt: null,
      })
      if (preview !== null) return preview
      await this.purgePageRecord(pageId, page.headRevisionId, { items: completed, revisionIds: writtenRevisionIds })
      completed.push({ targetId: pageId, result: 'written', message: 'page body purged', status: 'succeeded', errorCode: null })
      await this.note(page.spaceId, 'purge', actorId, 'succeeded', completed, writtenRevisionIds, previewId)
      return null
    } catch (error) {
      await this.recordOperationFailure(page.spaceId, 'purge', actorId, pageId, error, completed, writtenRevisionIds, previewId)
      throw error
    }
  }

  /**
   * Record a second confirmation before a caller deletes bytes on disk.
   * @param pageId - page id.
   * @param actorId - actor.
   * @param previewId - preview, or null to open one.
   * @param deleteOriginal - mounted filesystem operation, executed under the page write queue after confirmation.
   * @returns the preview id, or null when the caller may delete the original.
   */
  async deleteExternalOriginal(pageId: string, actorId: string, previewId: string | null,
    deleteOriginal?: () => Promise<void>): Promise<string | null> {
    const page = this.requirePage(pageId)
    const completed: ReceiptRecord['items'] = []
    const writtenRevisionIds: string[] = []
    try {
      this.assertPageAction(pageId, actorId, 'admin')
      const preview = await this.consumeConfirm(page.spaceId, 'delete-original', actorId, pageId, previewId, {
        targetSpaceId: null, parentId: null, granteePrincipalId: null, actions: [], expiresAt: null,
      })
      if (preview !== null) return preview
      if (deleteOriginal !== undefined) {
        await this.exclusive(`page:${pageId}`, async () => {
          const current = this.requirePage(pageId)
          this.assertPageAction(pageId, actorId, 'admin')
          if (current.headRevisionId !== page.headRevisionId) {
            throw new SpaceRevisionConflictError(pageId, page.headRevisionId, current.headRevisionId)
          }
          await deleteOriginal()
          completed.push({ targetId: pageId, result: 'written', message: 'external original deleted', status: 'succeeded', errorCode: null })
          await this.note(page.spaceId, 'delete-original', actorId, 'succeeded', completed, [], previewId)
        })
      }
      return null
    } catch (error) {
      await this.recordOperationFailure(page.spaceId, 'delete-original', actorId, pageId, error, completed, writtenRevisionIds, previewId)
      throw error
    }
  }

  /**
   * Create an agent from another agent in the same space.
   * @param parentAgentId - agent that is creating.
   * @param name - new agent name.
   * @param duty - one-line duty.
   * @returns the stored agent.
   */
  async spawnAgent(parentAgentId: string, name: string, duty: string): Promise<Stored<AgentRecord>> {
    const parent = this.requireAgent(parentAgentId)
    if (parent.shareLevel === 'interact' && !parent.mayOwnTasks) throw new SpaceStateError('forbidden',
      'this agent cannot create another agent')
    return this.upsertAgent({
      spaceId: parent.spaceId, name, duty, instructions: '', modelId: parent.modelId,
      avatar: { kind: 'monogram' }, toolPreset: parent.toolPreset, mayOwnTasks: false, shareLevel: 'interact',
    })
  }

  /**
   * Issue a session for a subject a verified SAML assertion already named.
   * @param spaceId - space id.
   * @param nameId - verified subject.
   * @returns the login token.
   */
  async admitSaml(spaceId: string, nameId: string): Promise<{
    token: string
    principalId: string
    role: CredentialRecord['role']
    name: string
  }> {
    this.requireSpace(spaceId)
    const existing = this.directoryMember(spaceId, nameId)
    if (existing?.status === 'removed') throw new SpaceStateError('space/not-member', 'this directory member has been removed')
    const principalId = existing?.principalId ?? (await this.inviteMember(spaceId, this.listMembers(spaceId).find(member =>
      member.role === 'owner' && member.status === 'active')?.principalId ?? null, nameId, 'member', randomBytes(32).toString('hex'))).principalId
    if (existing === undefined) await this.bindAccount(principalId, nameId, nameId)
    const credential = this.requireCredentials().get(principalId)
    if (credential === undefined) throw new SpaceStateError('not-member', `member '${nameId}' does not exist`)
    return this.issueLogin(spaceId, credential.principalId, credential.role, credential.name)
  }

  /**
   * Create, rename, or remove members from a directory payload.
   * @param spaceId - space id.
   * @param users - directory rows.
   * @returns how many rows were applied.
   */
  async applyDirectory(spaceId: string, users: readonly { externalId: string; displayName: string; active: boolean }[]): Promise<number> {
    let count = 0
    for (const user of users) {
      const existing = this.directoryMember(spaceId, user.externalId)
      if (!user.active) {
        const owner = this.listMembers(spaceId).find(member => member.role === 'owner')
        if (existing !== undefined && owner !== undefined && existing.role !== 'owner') await this.removeMember(spaceId,
          owner.principalId, existing.principalId)
      } else {
        if (existing === undefined) await this.admitSaml(spaceId, user.externalId)
        else if (existing.status === 'removed') await this.setMember(spaceId, existing.principalId, existing.role)
        const active = this.listMembers(spaceId).find(member => this.getPrincipal(member.principalId)?.accountId === user.externalId)
        if (active !== undefined && user.displayName.trim() !== '') {
          await this.setDisplayName(spaceId, active.principalId, user.displayName)
        }
      }
      count += 1
    }
    return count
  }

  /**
   * Keep the current head, append the caller's text, or copy that text to a new page.
   * @param conflictId - open conflict.
   * @param choice - one of the three outcomes.
   * @param authorId - author.
   * @returns the page that now holds the caller's text, or null when the head was kept.
   */
  async resolveConflict(conflictId: string, choice: 'keep' | 'append' | 'copy', authorId: string): Promise<Stored<PageRecord> | null> {
    const conflict = this.requireConflicts().get(conflictId)
    if (conflict === undefined || conflict.status !== 'open') throw new Error(`conflict '${conflictId}' is not open`)
    const page = this.requirePage(conflict.pageId)
    if (choice === 'keep') {
      await this.requireConflicts().put(conflictId, { ...conflict, status: 'kept' })
      return null
    }
    if (choice === 'append') {
      await this.appendRevision(conflict.pageId, page.headRevisionId, { text: conflict.ownText }, { origin: 'edit',
        authorPrincipalId: authorId })
      await this.requireConflicts().put(conflictId, { ...conflict, status: 'appended' })
      const stored = this.getPage(conflict.pageId)
      /* v8 ignore next -- the conflict names a page that is still stored */
      if (stored === undefined) throw new Error(`page '${conflict.pageId}' does not exist`)
      return stored
    }
    const copy = await this.createPage({
      spaceId: page.spaceId, title: `${page.title} 副本`, kind: page.kind === 'agent' ? 'content' : page.kind,
      bodyKind: 'prose', mediaType: page.mediaType, text: conflict.ownText, parentId: page.parentId, origin: 'copy', actorId: authorId,
      sourcePageId: conflict.pageId, sourceRevisionId: page.headRevisionId,
    })
    await this.requireConflicts().put(conflictId, { ...conflict, status: 'copied' })
    return copy.page
  }

  /**
   * Read a page for one actor. A missing page and a cross-space denial use the same sentence.
   * @param pageId - page id.
   * @param actorId - principal, or null for the host.
   * @param range - optional character range.
   * @returns the read result.
   */
  readFor(pageId: string, actorId: string | null, range: { start: number; end: number } | null): ReadResult {
    const page = this.requirePages().get(pageId)
    if (page === undefined) return { status: 'missing', message: '无法访问', pageId: null, revisionId: null, path: null, range: null,
      text: null }
    const revision = this.resolveReadableRevision(pageId, actorId)
    if (revision === undefined) {
      const member = actorId === null ? undefined : this.requireMembers().get(`${page.spaceId}\0${actorId}`)
      return { status: member?.status === 'active' ? 'denied' : 'missing', message: '无法访问', pageId: null, revisionId: null,
        path: null, range: null, text: null }
    }
    const text = page.lifecycle === 'purged' ? null : revision.text
    if (range !== null && text !== null) {
      return { status: 'partial', message: null, pageId, revisionId: revision.id, path: page.mountRelativePath, range,
        text: text.slice(range.start, range.end) }
    }
    return { status: 'full', message: null, pageId, revisionId: revision.id, path: page.mountRelativePath, range: null, text }
  }

  /**
   * Record a disk digest. A dirty editor opens a conflict instead of appending.
   * @param pageId - mount-file page.
   * @param digest - sha256 of the bytes on disk.
   * @param byteSize - byte length.
   * @param dirty - whether the editor has text that is not in the head revision.
   * @returns `appended`, `unchanged`, or `conflict`.
   */
  async observeDigest(pageId: string, digest: string, byteSize: number, dirty: boolean): Promise<'appended' | 'unchanged' | 'conflict'> {
    const page = this.requirePage(pageId)
    const head = this.requireRevision(page.headRevisionId)
    if (head.digest === digest) return 'unchanged'
    if (dirty) {
      await this.openConflict(pageId, page.headRevisionId, null)
      return 'conflict'
    }
    await this.appendRevision(pageId, page.headRevisionId, { digest }, { origin: 'sync', byteSize, mountId: head.mountId,
      authorPrincipalId: null })
    return 'appended'
  }

  /**
   * Purge trash older than the retention period, preserving retained task-candidate, acceptance, and delivery evidence.
   * @param spaceId - space id.
   * @param now - comparison instant.
   * @param selection - optional subset of trashed items to permanently remove; a selection ignores the retention period.
   * @param retentionDays - days a page stays in the trash; the Host supplies its configured value.
   * @returns how many pages were purged.
   */
  async sweepTrash(spaceId: string, now: string, selection?: { readonly pageId?: string },
    retentionDays: number = DEFAULT_TRASH_RETENTION_DAYS): Promise<number> {
    return this.exclusive('run-state', async () => {
      const limit = new Date(new Date(now).getTime() - retentionDays * 24 * 60 * 60 * 1000).toISOString()
      const protectedPages = new Set(this.requireDeliveryBaselines().retentionPins(spaceId, () => true).map(pin => pin.pageId))
      const domain = this.requireDomain()
      for (const [, read] of domain.table('task_evidence_reads').entries()) {
        if (this.requireRuns().get(read.runId)?.spaceId === spaceId && read.reference.target.sourceKind === 'space'
          && read.reference.target.scopeId === spaceId) protectedPages.add(read.reference.target.objectId)
      }
      for (const [, candidate] of domain.table('task_evidence_candidates').entries()) {
        const candidateSpaceId = this.requireRuns().get(candidate.runId)?.spaceId ?? this.requirePages().get(candidate.taskId)?.spaceId
        if (candidateSpaceId !== spaceId) continue
        protectedPages.add(candidate.taskId)
        for (const pin of [...candidate.artifacts, ...candidate.inputPins]) protectedPages.add(pin.pageId)
        for (const id of candidate.observedReadIds ?? []) {
          const read = domain.table('task_evidence_reads').get(id)
          if (read?.reference.target.sourceKind === 'space' && read.reference.target.scopeId === spaceId) {
            protectedPages.add(read.reference.target.objectId)
          }
        }
      }
      for (const [, acceptance] of this.requireAcceptances().entries()) {
        const run = this.requireRuns().get(acceptance.runId)
        for (const pin of [...acceptance.artifacts ?? [], ...acceptance.reviewedInputs ?? [],
          ...run?.inputPins ?? [], ...run?.artifacts ?? []]) protectedPages.add(pin.pageId)
        for (const revisionId of run?.outputRevisionIds ?? []) {
          const revision = this.requireRevisions().get(revisionId)
          if (revision !== undefined) protectedPages.add(revision.pageId)
        }
      }
      for (const retainedPageId of [...protectedPages]) {
        let parentId = this.requirePages().get(retainedPageId)?.parentId
        while (parentId != null && !protectedPages.has(parentId)) {
          protectedPages.add(parentId)
          parentId = this.requirePages().get(parentId)?.parentId
        }
      }
      let count = 0
      for (const [pageId, page] of this.requirePages().entries()) {
        if (protectedPages.has(pageId) || page.spaceId !== spaceId || page.lifecycle !== 'trashed'
          || (selection?.pageId !== undefined && selection.pageId !== pageId)
          || (selection === undefined && (page.trashedAt === null || page.trashedAt >= limit))) continue
        await this.purgePageRecord(pageId, page.headRevisionId, undefined, true)
        count += 1
      }
      return count
    })
  }

  /**
   * Whether a Space title is already used by a Space that has not been deleted. Archived Spaces keep their names.
   * @param title - candidate display title; case and outer whitespace are ignored.
   * @param exceptSpaceId - Space whose own title is not a conflict, for a rename.
   * @returns true when another Space uses the title.
   */
  spaceNameTaken(title: string, exceptSpaceId?: string): boolean {
    return this.listSpaces().some(space => !space.deleted && space.id !== exceptSpaceId
      && normalizeSpaceName(space.title) === normalizeSpaceName(title))
  }

  /**
   * Count the people and agents who currently belong to a Space.
   * @param spaceId - containing Space.
   * @returns the number of active members.
   */
  memberCount(spaceId: string): number {
    return this.listMembers(spaceId).length
  }

  /**
   * List the active template pages the actor can read, so a client offers them when creating a page.
   * @param spaceId - containing Space.
   * @param actorId - reader whose page access applies.
   * @returns template pages, newest first.
   */
  listTemplates(spaceId: string, actorId: string): readonly Stored<PageRecord>[] {
    return [...this.requirePages().entries()].flatMap(([id, page]) => page.spaceId === spaceId && page.template
      && page.lifecycle === 'active' && this.pageVisible(id, page, actorId) ? [{ id, ...page }] : [])
      .toSorted((left, right) => right.updatedAt.localeCompare(left.updatedAt))
  }

  /**
   * Re-point mount-file pages after a file or directory in a linked project was renamed or moved on disk.
   * @param spaceId - containing Space.
   * @param mountId - linked project the entry belongs to, or null for the Space's legacy mount.
   * @param from - old project-relative path of the entry.
   * @param to - new project-relative path of the entry.
   * @returns the number of pages whose path changed; a renamed directory also moves every page below it.
   */
  async renameMountedPaths(spaceId: string, mountId: string | null, from: string, to: string): Promise<number> {
    return this.exclusive('tree', async () => {
      const moved: [string, PageRecord][] = []
      for (const [id, page] of this.requirePages().entries()) {
        const path = page.mountRelativePath
        if (page.spaceId !== spaceId || page.bodyKind !== 'mount-file' || path === null
          || this.requireRevision(page.headRevisionId).mountId !== mountId) continue
        if (path === from) moved.push([id, { ...page, mountRelativePath: to }])
        else if (path.startsWith(`${from}/`)) moved.push([id, { ...page, mountRelativePath: `${to}${path.slice(from.length)}` }])
      }
      const at = new Date().toISOString()
      for (const [id, page] of moved) await this.requirePages().put(id, { ...page, updatedAt: at })
      return moved.length
    })
  }

  /**
   * Attribute each block of a page to the principal whose revision last changed it, so a client can mark text an agent wrote.
   * @param pageId - prose page.
   * @param actorId - reader; the page must be readable by this principal.
   * @returns one entry per block of the head revision; empty for a page without blocks.
   */
  pageBlockAuthors(pageId: string, actorId: string): readonly BlockAuthor[] {
    this.assertPageAction(pageId, actorId, 'read')
    const revisions: Stored<RevisionRecord>[] = []
    for (let cursor: string | null = this.requirePage(pageId).headRevisionId; cursor !== null;) {
      const revision: Stored<RevisionRecord> = { id: cursor, ...this.requireRevision(cursor) }
      revisions.unshift(revision)
      cursor = revision.predecessorId
    }
    return attributeBlockAuthors(revisions)
  }

  /**
   * Ask the people who can grant it for access to a page, a Session, or a file. The request names its target by id and
   * carries no title, and a requester who already has the access, or asks about something outside the Space, learns only
   * the refusal.
   * @param input - target (`pageId` is the id of the page, Session, or file), requester, wanted level and an optional note.
   * Sessions and files are asked for at `write`.
   * @returns the open request; asking again returns the same request.
   */
  async requestPageAccess(input: {
    readonly spaceId: string
    readonly kind?: AccessTargetKind
    readonly pageId: string
    readonly requesterId: string
    readonly level: AccessRequestRecord['level']
    readonly note?: string
  }): Promise<Stored<AccessRequestRecord>> {
    const kind = input.kind ?? 'page'
    return this.exclusive(`access-requests:${input.spaceId}`, async () => {
      const role = this.roleOf(input.spaceId, input.requesterId)
      const unavailable = (): DocsStateError => new DocsStateError('access-request/not-found', `The ${kind} is unavailable.`)
      if (kind === 'page') {
        const page = this.requirePages().get(input.pageId)
        if (page === undefined || page.spaceId !== input.spaceId || page.lifecycle !== 'active') throw unavailable()
        const actions = ACCESS_LEVEL_ACTIONS[input.level]
        if (actions.every(action => this.principalCan(input.pageId, input.requesterId, action))) {
          throw new DocsStateError('access-request/already-readable', 'You already have this access.')
        }
      } else {
        if (input.level !== 'write') throw new DocsStateError('access-request/forbidden', `A ${kind} is asked for with write access.`)
        if (role !== 'guest' || this.hasAccessGrant(input.spaceId, kind, input.pageId, input.requesterId)) {
          throw new DocsStateError('access-request/already-readable', 'You already have this access.')
        }
        if (this.accessTargetTitle(input.spaceId, kind, input.pageId, input.requesterId) === undefined) throw unavailable()
      }
      const table = this.requireDomain().table('access_requests')
      const open = [...table.entries()].find(([, row]) => row.kind === kind && row.pageId === input.pageId
        && row.requesterId === input.requesterId && row.state === 'open')
      if (open !== undefined) return { id: open[0], ...open[1] }
      const id = randomUUID()
      const record: AccessRequestRecord = { spaceId: input.spaceId, kind, pageId: input.pageId, requesterId: input.requesterId,
        level: input.level, note: input.note ?? '', state: 'open', decidedBy: null, grantedLevel: null, decidedAt: null,
        createdAt: new Date().toISOString() }
      await table.put(id, record)
      this.changed(input.spaceId, 'access-requested')
      return { id, ...record }
    })
  }

  /**
   * Name the Sessions or files of a Space for access requests. The Sessions are known to the ledger itself; the owner
   * of another kind registers how to name its records.
   * @param kind - target kind the resolver serves.
   * @param title - returns the current title of a record of the Space, or undefined when it has none.
   * @returns a disposer that removes the resolver.
   */
  registerAccessTarget(kind: 'file' | 'session', title: (spaceId: string, id: string) => string | undefined): () => void {
    this.accessTargets.set(kind, title)
    return () => { if (this.accessTargets.get(kind) === title) this.accessTargets.delete(kind) }
  }

  /**
   * Whether an approved request lets an active member write one Session or file.
   * @param spaceId - containing Space.
   * @param kind - granted target kind.
   * @param targetId - Session or file id.
   * @param principalId - member.
   * @returns true while the grant stands.
   */
  hasAccessGrant(spaceId: string, kind: 'session' | 'file', targetId: string, principalId: string): boolean {
    if (this.requireMembers().get(`${spaceId}\0${principalId}`)?.status !== 'active') return false
    return [...this.requireDomain().table('access_requests').entries()].some(([, row]) => row.spaceId === spaceId
      && row.kind === kind && row.pageId === targetId && row.requesterId === principalId && row.state === 'approved')
  }

  /**
   * One member's standing on one target, for the request control.
   * @param spaceId - containing Space.
   * @param kind - target kind.
   * @param targetId - page, Session, or file id.
   * @param principalId - member.
   * @returns whether the member only reads it, and whether their request is waiting.
   */
  accessState(spaceId: string, kind: AccessTargetKind, targetId: string, principalId: string): {
    readonly viewOnly: boolean
    readonly pending: boolean
  } {
    const role = this.roleOf(spaceId, principalId)
    const viewOnly = kind === 'page'
      ? this.requirePages().get(targetId)?.spaceId === spaceId && !this.principalCan(targetId, principalId, 'write')
      : role === 'guest' && this.accessTargetTitle(spaceId, kind, targetId, principalId) !== undefined
        && !this.hasAccessGrant(spaceId, kind, targetId, principalId)
    const pending = [...this.requireDomain().table('access_requests').entries()].some(([, row]) => row.spaceId === spaceId
      && row.kind === kind && row.pageId === targetId && row.requesterId === principalId && row.state === 'open')
    return { viewOnly, pending }
  }

  /**
   * List every access request of a Space for a Host adapter that tells the people involved.
   * @param spaceId - containing Space.
   * @returns requests in every state, without titles.
   */
  accessRequests(spaceId: string): readonly Stored<AccessRequestRecord>[] {
    return [...this.requireDomain().table('access_requests').entries()]
      .flatMap(([id, row]) => row.spaceId === spaceId ? [{ id, ...row }] : [])
  }

  /**
   * Name the target of a request for one reader.
   * @param spaceId - containing Space.
   * @param kind - target kind.
   * @param targetId - page, Session, or file id.
   * @param readerId - member the title is read for.
   * @returns the title, or undefined when the reader has no such target.
   */
  accessTargetTitle(spaceId: string, kind: AccessTargetKind, targetId: string, readerId: string): string | undefined {
    switch (kind) {
      case 'page': {
        const page = this.requirePages().get(targetId)
        return page?.spaceId === spaceId && page.lifecycle === 'active' ? page.title : undefined
      }
      case 'session':
        return this.sessionBindings(readerId).find(row => row.sessionId === targetId && row.spaceId === spaceId)?.name
          ?? this.accessTargets.get(kind)?.(spaceId, targetId)
      case 'file': return this.accessTargets.get(kind)?.(spaceId, targetId)
      default: return assertNever(kind)
    }
  }

  /**
   * List the requests the actor may decide: open ones, and approved Session or file requests whose access can be taken
   * back. Each carries the title of its target, which only deciders see.
   * @param spaceId - containing Space.
   * @param actorId - human who owns or administers the Space, or administers the requested page.
   * @returns requests, oldest first.
   */
  listAccessRequests(spaceId: string, actorId: string): readonly (Stored<AccessRequestRecord> & { readonly pageTitle: string })[] {
    this.roleOf(spaceId, actorId)
    return this.accessRequests(spaceId).flatMap((row) => {
      if (row.state !== 'open' && !(row.state === 'approved' && row.kind !== 'page')) return []
      if (!this.canDecideAccess(row, actorId)) return []
      // A Session is named as its requester sees it: its conversation may not be listed for the decider.
      const pageTitle = this.accessTargetTitle(spaceId, row.kind, row.pageId, row.kind === 'session' ? row.requesterId : actorId)
      return pageTitle === undefined ? [] : [{ ...row, pageTitle }]
    }).toSorted((left, right) => left.createdAt.localeCompare(right.createdAt))
  }

  /**
   * Approve or deny an open access request. Approval of a page request stores a page grant; approval of a Session or file
   * request is the grant. Denying an approved Session or file request takes that access back. No agent decides, and
   * nobody decides their own request.
   * @param input - request, deciding human, outcome and the level granted on approval (at most the requested one).
   * @returns the closed request.
   */
  async decideAccessRequest(input: {
    readonly requestId: string
    readonly actorId: string
    readonly decision: 'approved' | 'denied'
    readonly level?: AccessRequestRecord['level']
  }): Promise<Stored<AccessRequestRecord>> {
    const table = this.requireDomain().table('access_requests')
    const { spaceId } = this.requireAccessRequest(input.requestId)
    return this.exclusive(`access-requests:${spaceId}`, async () => {
      const row = this.requireAccessRequest(input.requestId)
      this.roleOf(row.spaceId, input.actorId)
      if (input.actorId === row.requesterId || !this.canDecideAccess(row, input.actorId)) {
        throw new DocsStateError('access-request/forbidden', 'Only a person who manages this can decide, and not on their own request.')
      }
      const withdraws = row.state === 'approved' && row.kind !== 'page' && input.decision === 'denied'
      if (row.state !== 'open' && !withdraws) {
        throw new DocsStateError('access-request/closed', 'The request was already decided or withdrawn.')
      }
      const grantedLevel = input.decision === 'approved' ? input.level ?? row.level : null
      if (grantedLevel !== null && (ACCESS_LEVEL_ACTIONS[grantedLevel].length > ACCESS_LEVEL_ACTIONS[row.level].length
        || row.kind !== 'page' && grantedLevel !== row.level)) {
        throw new DocsStateError('access-request/forbidden', 'The granted access cannot exceed the requested access.')
      }
      if (grantedLevel !== null && row.kind === 'page') {
        await this.grantPrincipal(row.pageId, row.requesterId, ACCESS_LEVEL_ACTIONS[grantedLevel], null, null)
      }
      const next: AccessRequestRecord = { ...row, state: withdraws ? 'withdrawn' : input.decision, decidedBy: input.actorId,
        grantedLevel, decidedAt: new Date().toISOString() }
      await table.put(input.requestId, next)
      this.changed(row.spaceId, 'access-decided')
      return { id: input.requestId, ...next }
    })
  }

  /**
   * Withdraw the requester's own open request.
   * @param requestId - request to withdraw.
   * @param actorId - the requester.
   * @returns the withdrawn request.
   */
  async withdrawAccessRequest(requestId: string, actorId: string): Promise<Stored<AccessRequestRecord>> {
    const table = this.requireDomain().table('access_requests')
    const row = table.get(requestId)
    if (row === undefined || row.requesterId !== actorId) throw new DocsStateError('access-request/not-found', 'The request is unavailable.')
    if (row.state !== 'open') throw new DocsStateError('access-request/closed', 'The request was already decided or withdrawn.')
    const next: AccessRequestRecord = { ...row, state: 'withdrawn', decidedAt: new Date().toISOString() }
    await table.put(requestId, next)
    this.changed(row.spaceId, 'access-withdrawn')
    return { id: requestId, ...next }
  }

  /**
   * List a page's public visitor comments for a Host adapter that already checked the reader may read the page.
   * @param pageId - commented page.
   * @returns comments, oldest first.
   */
  publicComments(pageId: string): readonly PublicComment[] {
    return this[spacePublicDocuments]().commentsOf(pageId)
  }

  /**
   * Delete a public visitor's comment. Any member who may comment on the page can, except a guest; no agent can.
   * @param commentId - public comment.
   * @param actorId - deleting person.
   * @returns the removed comment's page and time.
   */
  async deletePublicComment(commentId: string, actorId: string): Promise<{ readonly pageId: string }> {
    const table = this.requireDomain().table('public_comments')
    const row = table.get(commentId)
    if (row === undefined) throw new SpaceStateError('page/not-found', 'The comment is unavailable.')
    const kind = this.requirePrincipals().get(actorId)?.kind
    if (this.roleOf(row.spaceId, actorId) === 'guest' || kind === 'agent' || kind === 'automation') {
      throw new SpaceStateError('forbidden', 'Only a member can delete a public comment.')
    }
    this.assertPageAction(row.pageId, actorId, 'comment')
    await table.delete(commentId)
    this.changed(row.spaceId, 'public-comment')
    return { pageId: row.pageId }
  }

  private requireAccessRequest(requestId: string): AccessRequestRecord {
    const row = this.requireDomain().table('access_requests').get(requestId)
    if (row === undefined) throw new DocsStateError('access-request/not-found', 'The request is unavailable.')
    return row
  }

  /**
   * Agents never decide. A human decides as Space owner or admin, except on another person's private draft, or as page
   * admin; a Session or a file is decided by the Space owner or an admin.
   */
  private canDecideAccess(row: AccessRequestRecord, actorId: string): boolean {
    const kind = this.requirePrincipals().get(actorId)?.kind
    if (kind === 'agent' || kind === 'automation') return false
    const role = this.requireMembers().get(`${row.spaceId}\0${actorId}`)?.role
    if (row.kind !== 'page') return role === 'owner' || role === 'admin'
    const page = this.requirePage(row.pageId)
    const privateDraft = this.requirePageMeta().get(row.pageId)?.audience === 'private' && page.createdBy !== actorId
    return role === 'owner' || (role === 'admin' && !privateDraft) || this.principalCan(row.pageId, actorId, 'admin')
  }

  /**
   * Transfer a task from its exact owner and revision with an atomic replay receipt.
   * Replays return without changing later ownership; mismatched keys and concurrent edits reject.
   * @param pageId - task whose agreement to update.
   * @param key - durable operation identity.
   * @param expectedRevision - original agreement revision.
   * @param from - expected current owner.
   * @param to - successor principal.
   * @param authorize - current write authorization, rechecked inside the serialized writer.
   * @param pageRevision - captured complete page revision; omitted compares only the agreement owner and revision.
   */
  async handoffTask(pageId: string, key: string, expectedRevision: number, from: string, to: string,
    authorize: () => void, pageRevision?: string): Promise<void> {
    await this.exclusive(`task:${pageId}`, async () => {
      const spaceId = await this.ready(this.domain).transaction((tx) => {
        const page = tx.table('pages').get(pageId)
        if (page === undefined) throw new SpaceStateError('page/not-found', 'task handoff page is unavailable')
        const current = tx.table('task_meta').get(pageId) ?? this.emptyTask()
        const request = { revision: expectedRevision, from, to, pageRevision: pageRevision ?? null }
        const receipt = current.handoffReceipts?.[key]
        if (receipt !== undefined) {
          if (!isDeepStrictEqual(receipt, request)) throw new SpaceStateError('page/revision-conflict', 'handoff replay differs')
          return undefined
        }
        authorize()
        if (!key || !to || page.kind !== 'task' || page.status === 'done' || page.status === 'cancelled'
          || current.revision !== expectedRevision || (current.ownerPrincipalId ?? page.assigneeAgentId) !== from
          || pageRevision !== undefined && pageMutationRevision(page) !== pageRevision) {
          throw new SpaceStateError('page/revision-conflict', 'task handoff inventory is stale')
        }
        tx.table('task_meta').put(pageId, { ...current, ownerPrincipalId: to, revision: current.revision + 1,
          handoffReceipts: { ...current.handoffReceipts, [key]: request } })
        return page.spaceId
      })
      if (spaceId === undefined) return
      this.changed(spaceId, 'task-agreement')
      await this.settleAssignment(spaceId, pageId, { owner: to, previous: from })
    })
  }

  /**
   * Replace the task agreement. The task revision must match. Naming a new human owner posts them an assignment notice
   * unless they are the actor, and any owner change archives the previous owner's open assignment notice. A notice that
   * cannot be written is logged and does not fail the save.
   * @param pageId - task page.
   * @param expectedRevision - task revision the caller read.
   * @param patch - agreement fields.
   * @param authorize - optional current delegation checked inside the agreement writer.
   * @param actorId - who asked, when the caller knows; assigning to oneself posts no notice.
   * @returns the stored agreement.
   */
  async saveTask(pageId: string, expectedRevision: number, patch: TaskAgreementPatch,
    authorize?: () => void, actorId?: string): Promise<TaskMetaRecord> {
    return this.writeTaskAgreement(pageId, expectedRevision, patch, authorize, { actorId })
  }

  private async writeTaskAgreement(pageId: string, expectedRevision: number, patch: TaskAgreementPatch,
    authorize: (() => void) | undefined,
    announce: { readonly actorId?: string | undefined; readonly summary?: string; readonly includeAgents?: boolean },
  ): Promise<TaskMetaRecord> {
    return this.exclusive(`task:${pageId}`, async () => {
      authorize?.()
      const page = this.requirePage(pageId)
      if (page.kind !== 'task') throw new SpaceStateError('not-a-task', 'only a task has an agreement')
      const current = this.requireTaskMeta().get(pageId)
      if ((current?.revision ?? 1) !== expectedRevision) throw new SpaceStateError('page/revision-conflict', 'task revision is stale')
      const previous = current ?? this.emptyTask()
      const changedCriteria = (['objective', 'acceptanceCriteria', 'expectedOutputs', 'ownerPrincipalId', 'outputPageId'] as const)
        .some(key => patch[key] !== undefined && !isDeepStrictEqual(patch[key], previous[key]))
      const next = { ...previous, ...patch, revision: previous.revision + 1,
        recheckRequired: previous.recheckRequired || page.status === 'done' && changedCriteria }
      await this.requireTaskMeta().put(pageId, next)
      this.changed(page.spaceId, 'task-agreement')
      if (patch.ownerPrincipalId !== undefined) {
        const change = { ...announce, owner: patch.ownerPrincipalId, previous: previous.ownerPrincipalId }
        await this.settleAssignment(page.spaceId, pageId, change)
      }
      return next
    })
  }

  /**
   * Make one person or Agent the task assignee, or clear the assignment. The page assignee and the agreement owner change
   * in one write. The actor needs write access; the assignee must be an active non-guest human member who can read the
   * task, an active Agent of this Space that may own tasks, or an active agent of this Space from a registered
   * {@link SpaceAgentDirectory}. Assigning an agent grants it nothing. Tasks with an open run, awaiting review, closed, or owned
   * by a verification case keep their assignee. A draft assigned to a person is queued so they can start it. A new human
   * assignee receives an assignment notice unless they are the actor.
   * @param pageId - task page.
   * @param expectedRevision - task revision the caller read.
   * @param assigneePrincipalId - next assignee, or null for none.
   * @param actorId - authenticated principal making the change.
   * @param authorize - optional current delegation checked inside the writer.
   * @returns the stored agreement.
   */
  async assignTask(pageId: string, expectedRevision: number, assigneePrincipalId: string | null, actorId: string,
    authorize?: () => void): Promise<TaskMetaRecord> {
    return this.exclusive('run-state', () => this.exclusive(`page:${pageId}`, () => this.exclusive(`task:${pageId}`, async () => {
      authorize?.()
      this.assertPageAction(pageId, actorId, 'write')
      const page = this.requirePage(pageId)
      if (page.kind !== 'task' || page.status === null) throw new SpaceStateError('not-a-task', 'only a task has an assignee')
      const current = this.requireTaskMeta().get(pageId)
      if ((current?.revision ?? 1) !== expectedRevision) throw new SpaceStateError('page/revision-conflict', 'task revision is stale')
      const previous = current ?? this.emptyTask()
      const agentId = assigneePrincipalId !== null && (this.getAgent(assigneePrincipalId) !== undefined
        || this.directoryAgent(page.spaceId, assigneePrincipalId) !== undefined) ? assigneePrincipalId : null
      const previousOwner = previous.ownerPrincipalId ?? page.assigneeAgentId
      if (previousOwner === assigneePrincipalId && page.assigneeAgentId === agentId) return previous
      if (page.lifecycle !== 'active') throw new SpaceStateError('forbidden', 'restore the task before changing its assignee')
      if (this.openRun(pageId) !== undefined) {
        throw new SpaceStateError('task/active-run', 'finish or stop the open run before changing the assignee')
      }
      if (page.status === 'review' || page.status === 'done' || page.status === 'cancelled') {
        throw new SpaceStateError('illegal-transition', 'a task under review or closed keeps its assignee; return or reopen it first')
      }
      if (previous.verificationFor != null || previous.verificationCaseId != null) {
        throw new SpaceStateError('forbidden', 'a verification task keeps the assignee chosen by its verification case')
      }
      if (assigneePrincipalId !== null) this.assertAssignable(page.spaceId, pageId, assigneePrincipalId, actorId)
      if (agentId !== null && page.status === 'running') {
        throw new SpaceStateError('illegal-transition', 'work started by a person cannot move to an AI member while it is running')
      }
      const status = assigneePrincipalId !== null && agentId === null && page.status === 'draft' ? 'queued' : page.status
      const next = { ...previous, ownerPrincipalId: assigneePrincipalId, revision: previous.revision + 1 }
      await this.requireDomain().transaction((tx) => {
        // A directory owner can archive its agent while this write waits for the store.
        if (agentId !== null) this.assertAssignable(page.spaceId, pageId, agentId, actorId)
        tx.table('pages').put(pageId, { ...this.requirePage(pageId), assigneeAgentId: agentId, status, updatedAt: new Date().toISOString() })
        tx.table('task_meta').put(pageId, next)
      })
      this.changed(page.spaceId, 'task-agreement')
      if (status !== page.status) {
        this.ctx.emit('space/record-event', { spaceId: page.spaceId, pageId, kind: 'status-changed', actorId, from: page.status, to: status })
      }
      await this.settleAssignment(page.spaceId, pageId, { owner: assigneePrincipalId, previous: previousOwner, actorId })
      // An AI member has no personal inbox; its assignment is the shared notice used for page-level assignment.
      if (agentId !== null) await this.settleAssignment(page.spaceId, pageId, { shared: page.title })
      await this.recordTaskChange(page.spaceId, actorId, 'task-assigned', pageId)
      return next
    })))
  }

  private assertAssignable(spaceId: string, pageId: string, principalId: string, actorId: string): void {
    const agent = this.getAgent(principalId)
    if (agent !== undefined) {
      if (agent.spaceId !== spaceId || agent.status !== 'active' || !agent.mayOwnTasks) {
        throw new SpaceStateError('page/forbidden', 'this AI member cannot own the task')
      }
      this.assertPageAction(agent.pageId, actorId, 'read')
      return
    }
    const listed = this.directoryAgent(spaceId, principalId)
    if (listed !== undefined) {
      this.assertDirectoryAssignable(listed, actorId)
      return
    }
    const kind = this.getPrincipal(principalId)?.kind
    const member = this.requireMembers().get(`${spaceId}\0${principalId}`)
    if ((kind !== 'local-user' && kind !== 'account') || member?.status !== 'active' || member.role === 'guest') {
      throw new SpaceStateError('page/forbidden', 'a task assignee must be an active member of this space')
    }
    this.assertPageAction(pageId, principalId, 'read')
  }

  /**
   * Retain who changed a task. It runs after the change is stored, so a failure is logged and does not report the change
   * as failed.
   * @param spaceId - Space of the task.
   * @param actorId - authenticated principal that made the change.
   * @param action - stable activity code.
   * @param pageId - changed task.
   */
  async recordTaskChange(spaceId: string, actorId: string, action: 'task-assigned' | 'task-agreement', pageId: string): Promise<void> {
    try {
      await this.recordTeamActivity(spaceId, actorId, action, pageId, this.requirePage(pageId).title)
    } catch (error: unknown) {
      this.ctx.logger.warn(`space '${spaceId}' could not record who changed task '${pageId}'; the task change remains saved`, error)
    }
  }

  /**
   * Issue the next task key of a Space, pinning the Space's prefix on first use.
   * Numbers never decrease, so a key is not reissued after its task is trashed or purged.
   * @param spaceId - Space that owns the task.
   * @returns the key, such as `CAN-142`.
   */
  private async issueTaskKey(spaceId: string): Promise<string> {
    let key = ''
    await this.requireSpaces().update(spaceId, (space) => {
      const prefix = space.taskKeyPrefix ?? deriveTaskKeyPrefix(space.title)
      const number = (space.lastTaskNumber ?? 0) + 1
      key = formatTaskKey(prefix, number)
      return { ...space, taskKeyPrefix: prefix, lastTaskNumber: number }
    })
    return key
  }

  private assertSpaceAdministrator(spaceId: string, actorId: string): void {
    const role = this.roleOf(spaceId, actorId)
    if (role !== 'owner' && role !== 'admin') throw new SpaceStateError('forbidden', 'only a Space owner or admin can do this')
  }

  /**
   * Set the prefix of the task keys issued from now on. Issued keys keep their prefix.
   * @param spaceId - Space to configure.
   * @param prefix - 2 to 8 uppercase letters or digits, starting with a letter.
   * @param actorId - Space owner or admin.
   * @returns the stored Space.
   */
  async setTaskKeyPrefix(spaceId: string, prefix: string, actorId: string): Promise<Stored<SpaceRecord>> {
    return this.exclusive('tree', async () => {
      this.assertSpaceAdministrator(spaceId, actorId)
      if (!TASK_KEY_PREFIX.test(prefix)) throw new SpaceStateError('page/forbidden',
        'a task key prefix is 2 to 8 uppercase letters or digits, starting with a letter')
      const next = await this.requireSpaces().update(spaceId, space => ({ ...space, taskKeyPrefix: prefix }))
      await this.recordActivity({ spaceId, actorId, action: 'task-key-prefix', pageId: null, detail: prefix })
      this.changed(spaceId, 'task-key-prefix')
      return { id: spaceId, ...next }
    })
  }

  /**
   * Give the database that holds a task the Estimate and Start columns. Existing definitions are never changed.
   * The write is one atomic update, so it needs no property queue and is safe inside the page-creation queue.
   * A task outside a database has no stored definitions; {@link pagePropertyDefinitions} supplies them.
   * @param parentId - parent of the task page.
   * @returns whether a column was added.
   */
  private async ensureStandardTaskProperties(parentId: string | null): Promise<boolean> {
    if (parentId === null || this.requireDatabases().get(parentId) === undefined) return false
    let added = false
    await this.requireDatabases().update(parentId, (current) => {
      const next = withStandardTaskProperties(current.properties)
      if (next === null) return current
      added = true
      return { ...current, properties: next, revision: current.revision + 1 }
    })
    return added
  }

  /**
   * Migrate databases that hold tasks created before the standard properties existed: each gets the Estimate and
   * Start columns. Running it again changes nothing.
   * @param spaceId - Space to migrate, or every Space when omitted.
   * @returns how many databases received columns.
   */
  async backfillStandardTaskProperties(spaceId?: string): Promise<number> {
    return this.exclusive('tree', async () => {
      let added = 0
      const touched = new Set<string>()
      for (const task of this.rows(this.requirePages(), page => page.kind === 'task' && (spaceId === undefined || page.spaceId === spaceId))) {
        if (await this.ensureStandardTaskProperties(task.parentId)) {
          added++
          touched.add(task.spaceId)
        }
      }
      for (const touchedSpace of touched) this.changed(touchedSpace, 'property-definition')
      return added
    })
  }

  /**
   * Convert legacy Space agent records to residents through the registered directory that creates agents. A record
   * converts once: the creation request id derives from the record id, so a retry after a crash returns the same
   * resident, and a `legacy-agent:<id>` receipt marks the conversion. The record and its page remain stored, archived
   * so the Space lists the resident only.
   * @param spaceId - Space to convert, or every Space when omitted.
   * @returns the ids of the records converted by this call.
   * @throws SpaceStateError `forbidden` when no registered directory creates agents.
   */
  async migrateLegacyAgents(spaceId?: string): Promise<string[]> {
    const { create } = this.directoryCreator()
    const converted: string[] = []
    for (const [id, agent] of this.requireAgents().entries()) {
      if ((spaceId !== undefined && agent.spaceId !== spaceId) || agent.status === 'archived') continue
      const key = `legacy-agent:${id}`
      if (this.requireReceipts().get(key) !== undefined) continue
      try {
        const created = await create(agent.spaceId, { requestId: key, name: agent.name, model: agent.modelId,
          systemPrompt: agent.instructions, permissionPreset: agent.toolPreset === 'read-only' ? 'careful' : 'balanced' })
        await this.requireReceipts().put(key, { spaceId: agent.spaceId, operation: 'legacy-agent-converted', actorId: id,
          status: 'succeeded', previewId: null, writtenRevisionIds: [],
          items: [{ targetId: created.pageId, result: 'written', message: created.id, status: 'succeeded', errorCode: null }],
          createdAt: new Date().toISOString() })
        await this.requireAgents().put(id, { ...agent, status: 'archived', updatedAt: new Date().toISOString() })
        converted.push(id)
        this.changed(agent.spaceId, 'agent-saved')
      } catch (error) {
        this.ctx.logger.warn(`space '${agent.spaceId}' could not convert legacy agent '${id}' to a resident; it stays a record`, error)
      }
    }
    return converted
  }

  /**
   * Issue keys to tasks created before keys existed, oldest first.
   * @param spaceId - Space to backfill.
   * @param actorId - Space owner or admin.
   * @returns how many tasks received a key.
   */
  async assignMissingTaskKeys(spaceId: string, actorId: string): Promise<number> {
    return this.exclusive('tree', async () => {
      this.assertSpaceAdministrator(spaceId, actorId)
      const keyless = this.rows(this.requirePages(), page => page.spaceId === spaceId && page.kind === 'task' && page.taskKey === undefined)
        .toSorted((a, b) => a.createdAt.localeCompare(b.createdAt))
      for (const { id, ...page } of keyless) await this.requirePages().put(id, { ...page, taskKey: await this.issueTaskKey(spaceId) })
      if (keyless.length > 0) this.changed(spaceId, 'task-keys-backfilled')
      return keyless.length
    })
  }

  /**
   * Find a task by its key.
   * @param spaceId - Space to search.
   * @param key - task key such as `CAN-142`.
   * @param actorId - reader; a task the reader cannot read is not found.
   * @returns the task id, or undefined.
   */
  findTaskByKey(spaceId: string, key: string, actorId: string): string | undefined {
    const task = this.rows(this.requirePages(), page => page.spaceId === spaceId && page.taskKey === key)[0]
    return task !== undefined && this.principalCan(task.id, actorId, 'read') ? task.id : undefined
  }

  /**
   * Refuse members below the Space's project role (`member` unless the Space raised it) and guests.
   * @param spaceId - Space the project belongs to.
   * @param actorId - principal creating or changing a project.
   */
  assertMayAuthorProjects(spaceId: string, actorId: string): void {
    const rank = { guest: 0, member: 1, admin: 2, owner: 3 } as const
    const minimum = this.requireSpace(spaceId).settings.projectMinRole ?? 'member'
    if (rank[this.roleOf(spaceId, actorId)] < rank[minimum]) {
      throw new SpaceStateError('forbidden', `creating and changing projects requires the ${minimum} role`)
    }
  }

  /**
   * Run one option edit of a database column in one domain transaction: the column definition, every row value, and
   * every saved view of that database change together or not at all.
   */
  private editPropertyOptions(
    input: { readonly pageId: string; readonly actorId: string; readonly expectedRevision: number; readonly propertyId: string },
    operation: string,
    plan: (options: readonly PropertyOption[]) => {
      options: PropertyOption[]
      remap: ReadonlyMap<string, string | null>
      optionId: string | null
    },
  ): Promise<PropertyOptionResult> {
    return this.exclusive('properties', async () => {
      const page = this.requirePage(input.pageId)
      try {
        this.assertPropertyEditor(input.pageId, input.actorId)
        const database = this.requireDatabases().get(input.pageId)
        if (database === undefined) throw new SpaceStateError('page/not-found', 'page is not a database')
        if (database.revision !== input.expectedRevision) {
          throw new SpaceStateError('page/revision-conflict', 'property definitions changed; refresh before editing options')
        }
        const property = database.properties.find(item => item.id === input.propertyId)
        if (property === undefined) throw new SpaceStateError('page/not-found', 'property definition does not exist')
        if (property.type !== 'select' && property.type !== 'multi-select') {
          throw new SpaceStateError('property/invalid-value', 'only a select or multi-select property has options')
        }
        const type = property.type
        const { options, remap, optionId } = plan(property.options ?? [])
        const revision = database.revision + 1
        const rewritten = { values: 0, views: 0 }
        await this.requireDomain().transaction((tx) => {
          tx.table('databases').put(input.pageId, { ...database, revision,
            properties: database.properties.map(item => item.id === property.id ? { ...item, options } : item) })
          if (remap.size === 0) return
          for (const [key, value] of tx.table('property_values').entries()) {
            if (value.propertyId !== property.id) continue
            const text = remapOptionValue(type, value.text, remap)
            if (text === null) continue
            if (text === '') tx.table('property_values').delete(key)
            else tx.table('property_values').put(key, { ...value, text })
            rewritten.values += 1
          }
          for (const [viewId, view] of tx.table('views').entries()) {
            if (view.databasePageId !== input.pageId) continue
            const next = remapViewOptions(view, property.id, remap)
            if (next === null) continue
            tx.table('views').put(viewId, next)
            rewritten.views += 1
          }
        })
        await this.note(page.spaceId, operation, input.actorId, 'succeeded', [{ targetId: input.pageId, result: 'written',
          message: `${operation} on property ${property.id}` }], [], null)
        this.changed(page.spaceId, 'property-option')
        return { optionId, revision, rewrittenValues: rewritten.values, rewrittenViews: rewritten.views }
      } catch (error) {
        await this.recordOperationFailure(page.spaceId, operation, input.actorId, input.pageId, error, [], [], null)
        throw error
      }
    })
  }

  /**
   * Add or update one option of a select column, such as a task label with its color.
   * @param input - database, displayed schema revision, column, option and its name and color.
   * @returns the option id and the new schema revision.
   */
  savePropertyOption(input: PropertyOptionSaveRequest): Promise<PropertyOptionResult> {
    return this.editPropertyOptions(input, 'save-property-option', (options) => {
      const optionId = input.optionId ?? randomUUID()
      const previous = options.find(option => option.id === optionId)
      if (input.optionId !== undefined && previous === undefined) throw new SpaceStateError('page/not-found', 'option does not exist')
      const option = propertyOption.parse({ id: optionId, name: input.name, color: input.color })
      if (options.some(other => other.id !== optionId && other.name.toLowerCase() === option.name.toLowerCase())) {
        throw new SpaceStateError('property/invalid-value', 'an option with this name exists')
      }
      return { options: previous === undefined ? [...options, option] : options.map(other => other.id === optionId ? option : other),
        remap: new Map(), optionId }
    })
  }

  /**
   * Merge one option into another: rows and saved views that name the first now name the second, and the first is removed.
   * @param input - database, displayed schema revision, column, and the two options.
   * @returns the new schema revision and how many values and views changed.
   */
  mergePropertyOption(input: PropertyOptionMergeRequest): Promise<PropertyOptionResult> {
    return this.editPropertyOptions(input, 'merge-property-option', (options) => {
      if (input.fromOptionId === input.intoOptionId) throw new SpaceStateError('property/invalid-value',
        'an option cannot merge into itself')
      if (![input.fromOptionId, input.intoOptionId].every(optionId => options.some(option => option.id === optionId))) {
        throw new SpaceStateError('page/not-found', 'option does not exist')
      }
      return { options: options.filter(option => option.id !== input.fromOptionId),
        remap: new Map([[input.fromOptionId, input.intoOptionId]]), optionId: null }
    })
  }

  /**
   * Delete one option: rows lose it and saved view clauses naming it are dropped.
   * @param input - database, displayed schema revision, column, and option.
   * @returns the new schema revision and how many values and views changed.
   */
  removePropertyOption(input: PropertyOptionRemoveRequest): Promise<PropertyOptionResult> {
    return this.editPropertyOptions(input, 'remove-property-option', (options) => {
      if (!options.some(option => option.id === input.optionId)) throw new SpaceStateError('page/not-found', 'option does not exist')
      return { options: options.filter(option => option.id !== input.optionId), remap: new Map([[input.optionId, null]]), optionId: null }
    })
  }

  /**
   * Set the option ids of one row for a select column in the canonical stored form.
   * @param pageId - row page.
   * @param propertyId - select or multi-select column.
   * @param optionIds - chosen option ids; every id must exist on the column.
   * @param actorId - principal writing the value.
   * @param expectedText - displayed stored value, or null when none was stored.
   * @returns the stored outcome.
   */
  async setPropertyOptions(pageId: string, propertyId: string, optionIds: readonly string[], actorId: string,
    expectedText: string | null): Promise<PropertyValueResult> {
    const definition = this.pagePropertyDefinitions(pageId).find(property => property.id === propertyId)
    if (definition === undefined || (definition.type !== 'select' && definition.type !== 'multi-select')) {
      throw new SpaceStateError('property/invalid-value', 'only a select or multi-select property takes options')
    }
    const known = new Set((definition.options ?? []).map(option => option.id))
    if (optionIds.some(optionId => !known.has(optionId))) throw new SpaceStateError('property/invalid-value', 'option does not exist')
    return this.setProperty(pageId, propertyId, formatOptionIds(definition.type, optionIds), actorId, expectedText)
  }

  /**
   * Read a task's activity: audit rows, attempts, and comments, newest first.
   * @param request - task, reader, page size, and the last id of the previous page.
   * @returns one page of the merged activity.
   */
  taskActivity(
    request: { readonly taskId: string; readonly actorId: string; readonly limit: number; readonly cursor: string | null },
  ): TaskActivityPage {
    this.assertPageAction(request.taskId, request.actorId, 'read')
    const task = this.requirePage(request.taskId)
    if (task.kind !== 'task') throw new SpaceStateError('not-a-task', `page '${request.taskId}' is not a task`)
    const audits = this.rows(this.requireAudits(),
      row => row.spaceId === task.spaceId && row.pageId === request.taskId && !row.action.startsWith('run-'))
      .map((row): TaskActivityItem => ({ kind: 'audit', id: `audit:${row.id}`, at: row.at, actorId: row.actorId, action: row.action,
        detail: row.detail, result: row.result ?? 'applied', allowedBy: row.allowedBy ?? null, source: row.source ?? null }))
    const runs = this.rows(this.requireRuns(), run => run.taskPageId === request.taskId)
      .map((run): TaskActivityItem => ({ kind: 'run', id: `run:${run.id}`, at: run.endedAt ?? run.startedAt, runId: run.id,
        attempt: run.attempt, phase: run.phase, ownerPrincipalId: run.ownerPrincipalId, failure: run.failure }))
    const comments = this.rows(this.requireComments(), comment => comment.pageId === request.taskId && comment.deletedAt === null)
      .map((comment): TaskActivityItem => ({ kind: 'comment', id: `comment:${comment.id}`, at: comment.createdAt,
        authorId: comment.authorId,
        body: comment.body.slice(0, 280), resolved: comment.resolvedAt !== null }))
    return pageTaskActivity([...audits, ...runs, ...comments], request.limit, request.cursor)
  }

  /**
   * Read the outcome facts of a task's latest attempt: changed lines per output page and a check-report summary.
   * Each output is compared with the revision its attempt pinned as input, or with the revision before it.
   * @param taskId - task.
   * @param actorId - reader; outputs the reader cannot read at the exact revision are omitted.
   * @returns the facts; a task without an attempt has no outputs and an empty summary.
   */
  taskOutcomeFacts(taskId: string, actorId: string): TaskOutcomeFacts {
    this.assertPageAction(taskId, actorId, 'read')
    const run = this.rows(this.requireRuns(), item => item.taskPageId === taskId).toSorted((a, b) => b.attempt - a.attempt)[0]
    if (run === undefined) return { taskId, runId: null, outputs: [], checks: summarizeChecks([]) }
    const latest = new Map(run.artifacts.map(artifact => [artifact.pageId, artifact]))
    const outputs = [...latest.values()].filter(artifact => this.principalCan(artifact.pageId, actorId, 'read', artifact.revisionId))
      .map((artifact) => {
        const revision = this.requireRevision(artifact.revisionId)
        const baselineId = run.inputPins.find(pin => pin.pageId === artifact.pageId)?.revisionId ?? revision.predecessorId
        const baseline = baselineId === null ? null : this.requireRevisions().get(baselineId)?.text ?? null
        return { pageId: artifact.pageId, revisionId: artifact.revisionId, title: this.requirePage(artifact.pageId).title,
          ...countLineChanges(baseline, revision.text), binary: revision.text === null }
      })
    return { taskId, runId: run.id, outputs, checks: summarizeChecks(this.listChecks(run.id).filter(report => report.code !== 'stopped')) }
  }

  /**
   * Stop a task's open attempt without cancelling the task. The attempt ends as failed with code `stopped`.
   * With `rework`, the task also moves to rework and the note is carried to the next attempt.
   * The caller stops the attempt's Session; this method changes only the ledger.
   * @param request - task, actor, and the optional rework note.
   * @param authorize - optional current delegation check.
   * @returns the ended attempt and the task after the change.
   */
  async stopAttempt(request: StopAttemptRequest, authorize?: () => void): Promise<{ run: Stored<RunRecord>; page: Stored<PageRecord> }> {
    authorize?.()
    this.assertPageAction(request.taskId, request.actorId, 'write')
    const open = this.openRun(request.taskId)
    if (open === undefined || open.phase === 'submitted') throw new SpaceStateError('illegal-transition',
      'the task has no running attempt to stop')
    const run = await this.setRunPhase(open.id, 'failed', null,
      { code: 'stopped', message: `The attempt was stopped by ${request.actorId}.` })
    const page = request.rework === undefined ? this.requirePage(request.taskId)
      : await this.reworkTask(request.taskId, request.actorId, authorize, request.rework.note)
    this.changed(run.spaceId, 'task-attempt-stopped')
    return { run, page: { id: request.taskId, ...page } }
  }

  /**
   * Apply one operation to several tasks. Every task has its own receipt (`requestId:taskId`), so a retry replays
   * finished tasks and one refusal never stops the others.
   * @param request - Space, actor, retry identity, operation, and task ids.
   * @returns one result per distinct task id, in request order.
   */
  async bulkTasks(request: BulkTaskRequest): Promise<BulkTaskResult> {
    this.requireEditor(request.spaceId, request.actorId)
    const items: BulkTaskItemResult[] = []
    for (const taskId of new Set(request.taskIds)) items.push(await this.bulkTask(request, taskId))
    this.changed(request.spaceId, 'task-bulk')
    return { items }
  }

  private async bulkTask(request: BulkTaskRequest, taskId: string): Promise<BulkTaskItemResult> {
    const { operation } = request
    const input = operation.kind === 'assign' ? { kind: 'assign', assignee: operation.assignee }
      : operation.kind === 'cancel' ? { kind: 'cancel', reason: operation.reason } : { kind: 'queue' }
    try {
      await this.runNativeCommand({ spaceId: request.spaceId, actorId: request.actorId, operation: `task.bulk.${operation.kind}`,
        requestId: `${request.requestId}:${taskId}`, input: { taskId, operation: input } },
      () => {
        if (this.requirePages().get(taskId) === undefined) throw new SpaceStateError('page/not-found', `page '${taskId}' does not exist`)
        this.assertPageAction(taskId, request.actorId, 'write')
      },
      async () => {
        const page = this.requirePage(taskId)
        if (operation.kind === 'assign') {
          await this.assignTask(taskId, this.requireTaskMeta().get(taskId)?.revision ?? 1, operation.assignee, request.actorId)
        } else if (operation.kind === 'queue') {
          await this.transitionTask(taskId, 'queued', request.actorId)
        } else {
          await this.cancelTask(taskId, operation.reason, request.actorId)
        }
        if (operation.kind !== 'assign') {
          await this.recordActivity({ spaceId: request.spaceId, actorId: request.actorId, action: `task-bulk-${operation.kind}`,
            pageId: taskId, detail: page.title, result: 'applied', kind: 'routine' })
        }
        return { taskId }
      },
      () => {
        const page = this.requirePage(taskId)
        if (page.spaceId !== request.spaceId) throw new SpaceStateError('page/forbidden', 'the task belongs to another space')
        if (page.kind !== 'task' || page.status === null) throw new SpaceStateError('not-a-task', `page '${taskId}' is not a task`)
        if (operation.kind === 'assign') {
          if (this.openRun(taskId) !== undefined) throw new SpaceStateError('task/active-run',
            'finish or stop the open run before changing the assignee')
          if (page.status === 'review' || page.status === 'done' || page.status === 'cancelled') {
            throw new SpaceStateError('illegal-transition', 'a task under review or closed keeps its assignee; return or reopen it first')
          }
          if (operation.assignee !== null) this.assertAssignable(request.spaceId, taskId, operation.assignee, request.actorId)
        }
        if (operation.kind === 'queue' && transitionTask(page.status, 'queued', false) !== 'ok') {
          throw new SpaceStateError('illegal-transition', `cannot move '${page.status}' to 'queued'`)
        }
        if (operation.kind !== 'cancel') return
        if (operation.reason.trim() === '') throw new SpaceStateError('forbidden', 'cancel needs a reason')
        if (this.openRun(taskId) !== undefined) throw new SpaceStateError('task/active-run',
          'stop the open attempt before cancelling the task')
        if (transitionTask(page.status, 'cancelled', false) !== 'ok') {
          throw new SpaceStateError('illegal-transition', `cannot move '${page.status}' to 'cancelled'`)
        }
      })
      return { taskId, ok: true, status: this.requirePage(taskId).status }
    } catch (error) {
      // Refusals and unknown outcomes are results for this task; any other failure is unexpected and ends the call.
      if (error instanceof SpaceStateError || error instanceof NativeCommandError) {
        return { taskId, ok: false, code: error.code, message: error.message }
      }
      throw error
    }
  }

  // A new link is stored only after its optional owner confirms the id; links already stored are never rechecked.
  private assertProjectLinks(teamId: ProjectTeamId | undefined, objectiveIds: readonly ProjectObjectiveId[]): void {
    if (teamId !== undefined) {
      const teams = this.ctx.get('org') as ProjectTeamOwner | undefined
      if (teams === undefined) throw new SpaceProjectLinkError('project/link-unverifiable', 'team', teamId)
      if (teams.circle(teamId) === undefined) throw new SpaceProjectLinkError('project/link-unknown', 'team', teamId)
    }
    for (const objectiveId of objectiveIds) {
      const objectives = this.ctx.get('objectives') as ProjectObjectiveOwner | undefined
      if (objectives === undefined) throw new SpaceProjectLinkError('project/link-unverifiable', 'objective', objectiveId)
      if (objectives.objective(objectiveId) === undefined) {
        throw new SpaceProjectLinkError('project/link-unknown', 'objective', objectiveId)
      }
    }
  }

  private assertRunWrite(run: RunRecord, preconditions: RunWritePreconditions): void {
    preconditions.authorize?.()
    if (preconditions.expectedRevision !== undefined && preconditions.expectedRevision !== run.revision) {
      throw new SpaceStateError('page/revision-conflict', `run revision changed; current revision is ${run.revision}`)
    }
  }

  /**
   * Reserve one control against the displayed attempt revision before an external runtime side effect.
   * The caller retains its durable command receipt when the external outcome is unknown.
   * @param runId - existing native attempt.
   * @param preconditions - displayed revision and live delegated authority checked inside the run queue.
   * @returns the attempt with its control revision advanced.
   */
  async reserveRunControl(runId: string, preconditions: RunWritePreconditions): Promise<Stored<RunRecord>> {
    return this.exclusive('run-state', async () => {
      const run = this.requireRun(runId)
      this.assertRunWrite(run, preconditions)
      const { id, ...body } = run
      const next = { ...body, revision: body.revision + 1 }
      await this.requireRuns().put(id, next)
      return { id, ...next }
    })
  }

  /**
   * Register existing immutable content revisions as candidate artifacts in one run record update.
   * All candidates and their source digests are validated before publication; acceptance stays independent.
   * @param runId - existing native attempt.
   * @param actorId - principal with current task-write and source-revision read permission.
   * @param items - exact retained revisions and explicit provider versions.
   * @param preconditions - optional run revision and live delegation checked inside the run queue.
   * @returns the updated run with a higher revision, or the unchanged run when every candidate already exists.
   */
  async registerRunArtifacts(runId: string, actorId: string, items: readonly RunArtifactInput[],
    preconditions: RunWritePreconditions = {}): Promise<Stored<RunRecord>> {
    return this.runWrite(runId, actorId, preconditions, (tx, run) => {
      if (run.endedAt !== null || run.phase === 'failed' || run.phase === 'cancelled') {
        throw new SpaceStateError('illegal-transition', 'a closed attempt cannot receive candidate artifacts')
      }
      const artifacts = this.prepareRunArtifacts(run, actorId, items)
      if (isDeepStrictEqual(artifacts, run.artifacts)) return { run, changed: false }
      const { id, ...body } = run
      const next: RunRecord = { ...body, revision: run.revision + 1, artifacts,
        outputRevisionIds: [...new Set([...run.outputRevisionIds, ...artifacts.map(item => item.revisionId)])] }
      tx.table('runs').put(id, next)
      for (const artifact of artifacts) stageReferenceClaim(this.referenceStore(tx), {
        fromPageId: run.taskPageId, fromSpaceId: run.spaceId,
        toPageId: artifact.pageId, toSpaceId: run.spaceId, kind: 'output', pin: artifact.revisionId, anchor: null, anchorKind: null },
      { kind: 'run', runId, taskId: run.taskPageId, role: 'artifact' }, { createdAt: artifact.submittedAt, createdBy: artifact.submittedBy })
      return { run: { id, ...next }, changed: true }
    }, (result) => {
      if (result.changed) this.changed(result.run.spaceId, 'run-artifacts')
      return result.run
    })
  }


  /**
   * Validate candidate registration before a command reserves any side effects; the writer repeats these checks.
   * @param runId - existing attempt receiving candidate revisions.
   * @param actorId - current task writer and source reader.
   * @param items - exact retained candidate sources and evidence.
   */
  validateRunArtifacts(runId: string, actorId: string, items: readonly RunArtifactInput[]): void {
    const run = this.requireRun(runId)
    this.assertPageAction(run.taskPageId, actorId, 'write')
    if (run.endedAt !== null || run.phase === 'failed' || run.phase === 'cancelled') {
      throw new SpaceStateError('illegal-transition', 'a closed attempt cannot receive candidate artifacts')
    }
    this.prepareRunArtifacts(run, actorId, items)
  }

  private prepareRunArtifacts(run: Stored<RunRecord>, actorId: string, items: readonly RunArtifactInput[]): RunArtifactRecord[] {
    const artifacts = [...run.artifacts]
    for (const item of items) {
      const page = this.requirePage(item.pageId)
      const revision = this.requireRevisionOnPage(item.revisionId, item.pageId)
      this.assertPageAction(item.pageId, actorId, 'read', item.revisionId)
      if (page.spaceId !== run.spaceId || page.lifecycle !== 'active' || item.version.trim() === '') {
        throw new SpaceStateError('page/forbidden', 'artifacts require an active same-space page, a readable revision, and a version')
      }
      const digest = revision.digest ?? (revision.text === null ? null : createHash('sha256').update(revision.text).digest('hex'))
      if (item.kind === 'file' && digest === null) throw new SpaceStateError('page/forbidden', 'file artifacts require retained bytes or a recorded digest')
      if ((item.kind === 'experiment' || item.kind === 'changeset') && item.sourceRef == null && revision.externalUri === null) {
        throw new SpaceStateError('page/forbidden', 'external candidates require an explicit source reference and version')
      }
      const priorIndex = artifacts.findIndex(artifact => artifact.kind === item.kind && artifact.pageId === item.pageId
        && artifact.revisionId === item.revisionId && artifact.version === item.version)
      const prior = artifacts[priorIndex]
      const sourceRef = item.sourceRef ?? null
      if (prior !== undefined) {
        if (!isDeepStrictEqual(prior.sourceRef, sourceRef)) {
          throw new SpaceStateError('page/revision-conflict', 'the candidate version already has different source metadata')
        }
        if (prior.evidence !== item.evidence && !prior.evidenceHistory.some(entry => entry.evidence === item.evidence)) {
          artifacts[priorIndex] = { ...prior, evidenceHistory: [...prior.evidenceHistory,
            { evidence: item.evidence, submittedAt: new Date().toISOString(), submittedBy: actorId }] }
        }
      } else artifacts.push({ kind: item.kind, pageId: item.pageId, revisionId: item.revisionId,
        version: item.version, evidence: item.evidence, evidenceHistory: [], sourceRef, digest,
        mediaType: revision.mediaType, fileName: revision.fileName, mountId: revision.mountId, externalUri: revision.externalUri,
        status: 'candidate', submittedAt: new Date().toISOString(), submittedBy: actorId })
    }
    return artifacts
  }

  /**
   * Append a revision id produced by a run.
   * @param runId - run id.
   * @param revisionId - revision the run wrote.
   * @returns the stored run.
   */
  async appendOutput(runId: string, revisionId: string): Promise<Stored<RunRecord>> {
    return this.exclusive('run-state', async () => {
      const run = this.requireRun(runId)
      if (run.outputRevisionIds.includes(revisionId)) return run
      this.requireRevision(revisionId)
      const { id, ...body } = run
      const next = { ...body, revision: body.revision + 1, outputRevisionIds: [...body.outputRevisionIds, revisionId] }
      await this.requireRuns().put(id, next)
      return { id, ...next }
    })
  }

  /**
   * Move a run between phases and store the stage label and failure.
   * @param runId - run id.
   * @param phase - next phase.
   * @param label - text shown in the collaboration strip.
   * @param failure - required when the phase is failed.
   * @param preconditions - optional displayed run revision and live authority checked after serialization.
   * @returns the stored run.
   */
  async setRunPhase(runId: string, phase: RunRecord['phase'], label: string | null, failure: { code: string
    message: string } | null, preconditions: RunWritePreconditions = {}): Promise<Stored<RunRecord>> {
    return this.exclusive('run-state', async () => {
      const run = this.requireRun(runId)
      this.assertRunWrite(run, preconditions)
      if (run.phase === phase) {
        if (run.stageLabel === label) return run
        const { id, ...body } = run
        const next = { ...body, revision: body.revision + 1, stageLabel: label }
        await this.requireRuns().put(id, next)
        this.changed(run.spaceId, 'run-stage')
        return { id, ...next }
      }
      if (run.endedAt !== null || (run.phase === 'submitted' && phase !== 'cancelled')) throw new SpaceStateError('illegal-transition', 'this run has ended')
      if (phase !== 'running' && phase !== 'failed' && phase !== 'cancelled'
        && !(run.phase === 'running' && (phase === 'waiting' || phase === 'paused'))) {
        throw new SpaceStateError('illegal-transition', `cannot move a run from ${run.phase} to ${phase}`)
      }
      if (phase === 'failed' && failure === null) throw new SpaceStateError('forbidden', 'a failed run needs a failure')
      const now = new Date().toISOString()
      const { id, ...body } = run
      const next = { ...body, revision: body.revision + 1, phase, stageLabel: label, failure, endedAt: phase === 'failed' || phase === 'cancelled' ? now : null }
      await this.requireRuns().put(id, next)
      await this.requireStageEvents().put(randomUUID(), { runId, phase, at: now })
      const page = this.requirePage(run.taskPageId)
      if (phase !== page.status) {
        await this.requirePages().put(run.taskPageId, { ...page, status: phase, updatedAt: now })
        await this.putTaskMeta(run.taskPageId, { revision: (this.requireTaskMeta().get(run.taskPageId)?.revision ?? 1) + 1 })
      }
      if (phase === 'failed' && failure !== null) {
        await this.requireCheckReports().put(randomUUID(), { runId, code: failure.code, message: failure.message, createdAt: now })
      }
      await this.recordTeamActivity(run.spaceId, run.ownerPrincipalId, `run-${phase}`, run.taskPageId, label ?? failure?.message ?? phase)
      this.changed(run.spaceId, 'run-phase')
      return { id, ...next }
    })
  }

  /**
   * Point a run at the session-log sequences written for it.
   * @param runId - run id.
   * @param from - first sequence.
   * @param to - last sequence.
   * @returns the stored run.
   */
  async pinSessionRange(runId: string, from: number, to: number): Promise<Stored<RunRecord>> {
    return this.exclusive('run-state', async () => {
      const run = this.requireRun(runId)
      const { id, ...body } = run
      const next = { ...body, revision: body.revision + 1, sessionSeqFrom: from, sessionSeqTo: to }
      await this.requireRuns().put(id, next)
      return { id, ...next }
    })
  }

  /**
   * Add a database column using the displayed schema revision.
   * @param pageId - database page.
   * @param name - property name.
   * @param type - property type.
   * @param actorId - principal editing the schema.
   * @param expectedRevision - displayed database schema revision.
   * @param previewId - reviewed operation, or null to request confirmation.
   * @returns the stored database or pending preview.
   */
  async addProperty(pageId: string, name: string, type: DatabaseRecord['properties'][number]['type'], actorId: string,
    expectedRevision: number, previewId: string | null = null): Promise<{ database: DatabaseRecord | null; previewId: string | null }> {
    const saved = await this.savePropertyDefinition({ pageId, scope: 'database', name, type, actorId, expectedRevision, previewId })
    if (saved.previewId !== null) return { database: null, previewId: saved.previewId }
    const database = this.requireDatabases().get(pageId)
    if (database === undefined) throw new SpaceStateError('page/not-found', 'database was removed')
    return { database, previewId: null }
  }

  /**
   * Attach the session created for a run.
   * @param runId - run id.
   * @param sessionId - session id.
   * @returns the stored run.
   */
  async attachRunSession(runId: string, sessionId: string): Promise<Stored<RunRecord>> {
    return this.exclusive('run-state', async () => {
      const run = this.requireRun(runId)
      if (run.sessionId === sessionId) return run
      if (run.sessionId !== null || run.phase !== 'starting') throw new SpaceStateError('forbidden', 'the run session cannot be replaced')
      const existing = this.getSessionWorkSet(sessionId) ?? this.getSessionRun(sessionId)
      if (existing !== undefined || [...this.requireAgents().entries()].some(([, agent]) => agent.sessionId === sessionId)) {
        const authorizer = this.getRunWorkSet(runId).authorizedBy
        if (authorizer === null) throw new SpaceStateError('page/forbidden', 'the task has no authorizing person')
        this.assertTaskSession(sessionId, run.ownerPrincipalId, authorizer)
      }
      const { id, ...body } = run
      const next = { ...body, revision: body.revision + 1, sessionId }
      await this.requireRuns().put(id, next)
      const page = this.requirePage(run.taskPageId)
      await this.requirePages().put(run.taskPageId, { ...page, sessionId, updatedAt: new Date().toISOString() })
      this.changed(run.spaceId, 'run-session')
      return { id, ...next }
    })
  }

  /**
   * Recompute permission-filtered statistics while retaining the recorded provider usage.
   * @param spaceId - space id.
   * @param viewerPrincipalId - viewer. `owner` sees every task.
   * @param now - comparison instant for overdue tasks.
   * @returns the projection.
   */
  async statsFor(spaceId: string, viewerPrincipalId: string, now: string): Promise<SpaceStats> {
    const pages = this.listPages(spaceId).filter(page => this.viewerSees(page, viewerPrincipalId))
    const watermark = this.watermark(spaceId)
    const cached = this.requireProjections().get(`${spaceId}\0${viewerPrincipalId}`)
    const stats = { ...this.computeStats(spaceId, pages, now), usageCalls: cached?.usageCalls ?? null,
      usageTokens: cached?.usageTokens ?? null, usageCost: cached?.usageCost ?? null }
    const record: ProjectionRecord = {
      spaceId, viewerPrincipalId, taskWatermark: watermark.task, planWatermark: watermark.plan, runWatermark: watermark.run,
      buckets: stats.buckets, progress: stats.progress, overdue: stats.overdue, recheck: stats.recheck, durationMs: stats.durationMs,
      usageCalls: stats.usageCalls, usageTokens: stats.usageTokens, usageCost: stats.usageCost, generatedAt: now,
    }
    await this.requireProjections().put(`${spaceId}\0${viewerPrincipalId}`, record)
    return stats
  }

  /**
   * Record provider usage. A missing field stays unknown.
   * @param spaceId - space id.
   * @param viewerPrincipalId - viewer the cache belongs to.
   * @param usage - calls, tokens, and cost. Null keeps that field unknown.
   */
  async recordUsage(spaceId: string, viewerPrincipalId: string, usage: {
    calls: number | null
    tokens: number | null
    cost: number | null
  }): Promise<void> {
    const key = `${spaceId}\0${viewerPrincipalId}`
    const current = this.requireProjections().get(key)
    if (current === undefined) return
    await this.requireProjections().put(key, { ...current, usageCalls: usage.calls, usageTokens: usage.tokens, usageCost: usage.cost })
  }

  /**
   * Change agent availability and notify space observers after the status is durable. Archived agents cannot own new runs.
   * @param agentId - agent id.
   * @param status - next status.
   * @returns the stored agent.
   */
  async setAgentStatus(agentId: string, status: AgentRecord['status']): Promise<Stored<AgentRecord>> {
    const agent = this.requireAgent(agentId)
    const next = { ...agent, status, updatedAt: new Date().toISOString() }
    await this.requireAgents().put(agentId, next)
    this.changed(agent.spaceId, 'agent-status-changed')
    return { id: agentId, ...next }
  }

  /**
   * Bind an account id on a principal. This does not read an account directory.
   * @param principalId - principal id.
   * @param displayName - display name.
   * @param accountId - account id.
   * @returns the stored principal.
   */
  async bindAccount(principalId: string, displayName: string, accountId: string): Promise<PrincipalRecord & { id: string }> {
    const record: PrincipalRecord = { kind: 'account', displayName, accountId, createdAt: new Date().toISOString() }
    await this.requirePrincipals().put(principalId, record)
    return { id: principalId, ...record }
  }

  /**
   * Search inside an agent's work set. Roots limit the hits.
   * @param agentId - agent id.
   * @param query - substring.
   * @returns hits the work set allows.
   */
  searchForAgent(agentId: string, query: string): { pageId: string; title: string }[] {
    const agent = this.requireAgent(agentId)
    const set = this.latestWorkSet(agentId)
    const hits = this.search(agent.spaceId, query, agentId)
    if (set === undefined) return []
    const roots = new Set(set.searchRootIds)
    return hits.filter(hit => set.readablePageIds.includes(hit.pageId) && (roots.size === 0 || roots.has(hit.pageId)
      || this.underRoot(hit.pageId, roots)))
  }

  private directoryMember(spaceId: string, accountId: string): MemberRecord | undefined {
    return [...this.requireMembers().entries()].map(([, member]) => member).find(member => member.spaceId === spaceId
      && this.getPrincipal(member.principalId)?.accountId === accountId)
  }

  private async putMount(spaceId: string, directoryWorkspaceId: string, label: string | null, beforeMountId: string | null,
    writerHost: string): Promise<Stored<MountRecord>> {
    const existing = [...this.requireMounts().entries()].find(([, mount]) => mount.spaceId === spaceId
      && mount.directoryWorkspaceId === directoryWorkspaceId)
    if (existing !== undefined && existing[1].status === 'active' && existing[1].writerHost !== '' && writerHost !== ''
      && existing[1].writerHost !== writerHost) {
      throw new SpaceStateError('page/forbidden', 'an active mount already has a different writer host')
    }
    const siblings = [...this.requireMounts().entries()].flatMap(([id, mount]) => mount.spaceId === spaceId ? [{ id,
      orderKey: mount.orderKey }] : [])
    const orderKey = this.orderKeyBefore(siblings, beforeMountId, new Date().toISOString())
    if (existing !== undefined) {
      const next = { ...existing[1], label: label ?? existing[1].label, orderKey, status: 'active' as const,
        writerHost: writerHost === '' ? existing[1].writerHost : writerHost }
      await this.requireMounts().put(existing[0], next)
      return { id: existing[0], ...next }
    }
    /* v8 ignore next -- the jsdom client test maps this call a second time */
    const id = randomUUID()
    const record: MountRecord = { spaceId, directoryWorkspaceId, label, orderKey, status: 'active', writerHost }
    await this.requireMounts().put(id, record)
    return { id, ...record }
  }

  private mountTaken(directoryWorkspaceId: string, exceptSpaceId: string | null): boolean {
    const mounted = [...this.requireMounts().entries()].some(([, mount]) => mount.directoryWorkspaceId === directoryWorkspaceId
      && mount.status === 'active' && mount.spaceId !== exceptSpaceId)
    const legacy = this.listSpaces().some(space => space.mountWorkspaceId === directoryWorkspaceId && space.id !== exceptSpaceId)
    return mounted || legacy
  }

  private orderBefore(spaceId: string, parentId: string | null, beforePageId: string | null, pageId: string): string {
    const siblings = this.listPages(spaceId).flatMap(page => page.parentId === parentId && page.id !== pageId ? [{ id: page.id,
      orderKey: page.orderKey }] : [])
    return this.orderKeyBefore(siblings, beforePageId, new Date().toISOString())
  }

  private orderKeyBefore(siblings: readonly { id: string; orderKey: string }[], beforeId: string | null, now: string): string {
    if (beforeId === null) return now
    const sorted = [...siblings].sort((left, right) => left.orderKey.localeCompare(right.orderKey))
    const index = sorted.findIndex(item => item.id === beforeId)
    const target = sorted[index]
    if (target === undefined) return now
    const previous = index === 0 ? undefined : sorted[index - 1]
    if (previous === undefined) return ` ${target.orderKey}`
    return `${previous.orderKey} ${target.orderKey}`
  }

  private hasTextBlock(blocks: readonly ProseBlock[], blockId: string): boolean {
    return blocks.some(block => (block.id === blockId && 'text' in block)
      || ((block.type === 'callout' || block.type === 'toggle') && this.hasTextBlock(block.children ?? [], blockId)))
  }

  private hasReferenceBlock(blocks: readonly ProseBlock[], blockId: string): boolean {
    return blocks.some(block => block.id === blockId
      || (block.type === 'callout' || block.type === 'toggle') && this.hasReferenceBlock(block.children ?? [], blockId))
  }

  private assertBlockTargets(blocks: readonly ProseBlock[], actorId: string): void {
    for (const block of blocks) {
      if (block.type === 'linkedContent') {
        const reference = parseContentReferenceLink(block.url)
        if (reference?.type === 'page') this.assertPageAction(reference.pageId, actorId, 'read')
      }
      if (block.type === 'reference') this.assertPageAction(block.pageId, actorId, 'read')
      if (block.type === 'synced') this.assertPageAction(block.sourcePageId, actorId, 'read')
      if (block.type === 'databaseView') this.assertPageAction(block.databasePageId, actorId, 'read')
      if (block.type === 'agentEmbed') this.assertPageAction(this.requireAgent(block.agentId).pageId, actorId, 'comment')
      if (block.type === 'button' && block.action !== null) {
        this.assertPageAction(block.action.kind === 'start-task' ? block.action.taskPageId : block.action.pageId, actorId,
          block.action.kind === 'start-task' ? 'write' : 'read')
      }
      if (block.type === 'callout' || block.type === 'toggle') this.assertBlockTargets(block.children ?? [], actorId)
    }
  }

  private blocksText(blocks: readonly ProseBlock[]): string {
    return blocks.map((block) => {
      if (block.type === 'reference') return `[[${block.pageId}]]`
      if (block.type === 'linkedContent') return `[${block.label.replace(/[\\\[\]]/g, '\\$&')}](${block.url})`
      if (block.type === 'diagram') return `\`\`\`${block.format}\n${block.source}\n\`\`\``
      if (block.type === 'bookmark') return block.uri
      if (block.type === 'button') return block.label
      if (block.type === 'columns') return `${block.left}\n${block.right}`
      if (block.type === 'table') return block.rows.map(row => row.join(',')).join('\n')
      if (block.type === 'synced' || block.type === 'agentEmbed' || block.type === 'divider' || block.type === 'databaseView') {
        return block.type === 'divider' ? '---' : ''
      }
      if (block.type === 'image' || block.type === 'file') return block.type === 'image' ? block.uri : block.title
      if (block.type === 'video') return block.uri
      if (block.type === 'callout' || block.type === 'toggle') return [block.text, this.blocksText(block.children ?? [])].filter(Boolean).join('\n')
      return block.text
    }).join('\n')
  }

  private grantOpen(grant: GrantRecord): boolean {
    if (grant.revokedAt !== null) return false
    return grant.expiresAt === null || grant.expiresAt > new Date().toISOString()
  }

  private async syncAgentPrincipalName(agentId: string, name: string): Promise<void> {
    const principal = this.requirePrincipals().get(agentId)
    if (principal === undefined) await this.ensurePrincipal(agentId, 'agent', name, null)
    else await this.requirePrincipals().put(agentId, { ...principal, displayName: name })
  }

  private async ensurePrincipal(principalId: string, kind: PrincipalRecord['kind'], displayName: string,
    accountId: string | null): Promise<void> {
    if (this.requirePrincipals().get(principalId) !== undefined) return
    await this.requirePrincipals().put(principalId, { kind, displayName, accountId, createdAt: new Date().toISOString() })
  }


  private assertOwnerRemains(spaceId: string, leavingPrincipalId: string): void {
    const owners = [...this.requireMembers().entries()].filter(([, member]) => member.spaceId === spaceId
      && member.role === 'owner' && member.status === 'active' && member.principalId !== leavingPrincipalId)
    if (owners.length === 0) throw new SpaceStateError('forbidden', 'a space keeps one owner')
  }

  private assertDestination(spaceId: string, parentId: string | null, actorId: string): void {
    this.requireSpace(spaceId)
    this.assertParent(spaceId, parentId)
    if (parentId !== null) {
      this.assertPageAction(parentId, actorId, 'write')
      return
    }
    if (this.isActiveSpaceAgent(spaceId, actorId)) return
    const role = this.roleOf(spaceId, actorId)
    if (role === 'guest' || (role === 'member' && !this.requireSpace(spaceId).settings.memberCanWriteOwn)) {
      throw new SpaceStateError('page/forbidden', 'the destination does not allow page creation')
    }
  }

  private assertRole(spaceId: string, actorId: string, minimum: 'admin' | 'owner'): void {
    const role = this.roleOf(spaceId, actorId)
    if (role === 'owner') return
    if (minimum === 'admin' && role === 'admin') return
    throw new SpaceStateError('page/forbidden', 'the role cannot do that')
  }

  /**
   * Require the requested page action, including inherited grants and active membership.
   * A revision pin permits reads of that revision only and never grants mutation rights.
   * @param pageId - page to access.
   * @param actorId - principal, or `owner` for the trusted host.
   * @param action - required permission.
   * @param revisionId - exact revision being read; omitted means the current head.
   */
  assertPageAction(pageId: string, actorId: string, action: GrantAction, revisionId?: string): void {
    if (!registryOf(this).principalCan(pageId, actorId, action, revisionId)) throw new SpaceStateError('page/forbidden',
      'the page grant does not allow that')
  }

  private principalCan(
    pageId: string,
    requested: string,
    action: GrantAction,
    revisionId?: string,
    allowSpaceAgent = true,
  ): boolean {
    const original = this.requirePage(pageId)
    const actorId = this.localPrincipal(requested, original.spaceId)
    if (actorId === 'owner') return true
    const member = this.requireMembers().get(`${original.spaceId}\0${actorId}`)
    if (member?.status === 'removed') return false
    if (member?.status === 'active' && member.role === 'owner') return true
    const requestedRevision = revisionId ?? original.headRevisionId
    let cursor: string | null = pageId
    const seen = new Set<string>()
    let hasNegativeGrant = false
    while (cursor !== null && !seen.has(cursor)) {
      seen.add(cursor)
      const page = this.requirePages().get(cursor)
      if (page === undefined || page.spaceId !== original.spaceId) return false
      const grant = this.requireGrants().get(`${cursor}\0${actorId}`)
      if (grant !== undefined) {
        if (this.grantOpen(grant)) {
          const pinAllows = grant.pinRevisionId === null || (cursor === pageId && action === 'read'
            && grant.pinRevisionId === requestedRevision)
          if (pinAllows && (grant.actions.includes(action) || grant.actions.includes('admin'))) return true
          if (cursor === pageId && !pinAllows) hasNegativeGrant = true
        } else {
          hasNegativeGrant = true
        }
      }
      const audience = this.requirePageMeta().get(cursor)?.audience ?? 'space'
      if (audience === 'private' && page.createdBy !== actorId) return false
      if (page.aclMode === 'restrict') return false
      cursor = page.parentId
    }
    if (cursor !== null) return false
    if (allowSpaceAgent && !hasNegativeGrant && this.isActiveSpaceAgent(original.spaceId, actorId)) {
      return action === 'read' || action === 'comment' || action === 'write'
    }
    if (member?.status !== 'active' || member.role === 'guest') return false
    const principal = this.requirePrincipals().get(actorId)
    if (principal?.kind === 'agent' || principal?.kind === 'automation') return false
    const settings = this.requireSpace(original.spaceId).settings
    if (action === 'read' || action === 'comment') return settings.memberCanReadInherited
    if (action === 'write') return member.role === 'admin' || (settings.memberCanWriteOwn && original.createdBy === actorId)
    return member.role === 'admin'
  }

  /**
   * Resolve one readable revision without replacing a fixed grant with the page head.
   * Missing pages, removed members, and denied revisions return undefined.
   * @param pageId - page to read.
   * @param actorId - principal, or null for the trusted host.
   * @param preferredRevisionId - exact revision required by a citation or run pin.
   * @returns the authorized revision, or undefined.
   */
  resolveReadableRevision(pageId: string, actorId: string | null, preferredRevisionId?: string): Stored<RevisionRecord> | undefined {
    return registryOf(this).resolveReadableRevisionWithOptions(pageId, actorId, preferredRevisionId, true)
  }

  private resolveReadableRevisionWithOptions(
    pageId: string,
    actorId: string | null,
    preferredRevisionId: string | undefined,
    allowSpaceAgent: boolean,
  ): Stored<RevisionRecord> | undefined {
    const page = this.requirePages().get(pageId)
    if (page === undefined) return undefined
    const actor = actorId ?? 'owner'
    let revisionId = preferredRevisionId ?? page.headRevisionId
    const headReadable = preferredRevisionId === undefined && this.principalCan(pageId, actor, 'read', revisionId, allowSpaceAgent)
    if (preferredRevisionId === undefined && !headReadable) {
      const grant = this.requireGrants().get(`${pageId}\0${actor}`)
      if (grant === undefined || !this.grantOpen(grant) || grant.pinRevisionId === null) return undefined
      revisionId = grant.pinRevisionId
    }
    const revision = this.requireRevisions().get(revisionId)
    if (revision === undefined || revision.pageId !== pageId) return undefined
    if (!headReadable && !this.principalCan(pageId, actor, 'read', revisionId, allowSpaceAgent)) return undefined
    return { id: revisionId, ...revision }
  }

  private underRoot(pageId: string, roots: ReadonlySet<string>): boolean {
    let cursor: string | null = pageId
    const seen = new Set<string>()
    while (cursor !== null) {
      if (roots.has(cursor)) return true
      /* v8 ignore next -- parent links are checked before a cycle is stored */
      if (seen.has(cursor)) return false
      seen.add(cursor)
      cursor = this.requirePages().get(cursor)?.parentId ?? null
    }
    return false
  }

  private expandReadable(spaceId: string, roots: readonly string[], includeChildren: boolean, followReferences: boolean): string[] {
    const ids = new Set(roots)
    if (includeChildren) {
      let grew = true
      while (grew) {
        grew = false
        for (const [pageId, page] of this.requirePages().entries()) {
          if (page.spaceId === spaceId && page.parentId !== null && ids.has(page.parentId) && !ids.has(pageId)) {
            ids.add(pageId)
            grew = true
          }
        }
      }
    }
    if (followReferences) {
      for (const [, reference] of this.requireReferences().entries()) {
        if (ids.has(reference.fromPageId)) ids.add(reference.toPageId)
      }
    }
    return [...ids]
  }

  private async retainBlob(blobId: string): Promise<void> {
    const known = this.requireBlobs().get(blobId)
    if (known === undefined) return
    return this.exclusive(`blob:${known.spaceId}:${known.digest}`, async () => {
      const blob = this.requireBlobs().get(blobId)
      if (blob === undefined) return
      if (blob.pendingReleaseRevisionIds.length > 0) await writeSpaceBlob(blob.storageKey, blob.data)
      await this.requireBlobs().put(blobId, { ...blob, refCount: blob.refCount + 1 })
    })
  }

  private async markBlobRelease(blobId: string, revisionId: string): Promise<void> {
    const known = this.requireBlobs().get(blobId)
    if (known === undefined) return
    await this.exclusive(`blob:${known.spaceId}:${known.digest}`, async () => {
      const blob = this.requireBlobs().get(blobId)
      if (blob === undefined || blob.pendingReleaseRevisionIds.includes(revisionId)) return
      await this.requireBlobs().put(blobId, { ...blob, pendingReleaseRevisionIds: [...blob.pendingReleaseRevisionIds, revisionId] })
    })
  }

  private async releaseBlob(blobId: string, revisionId: string): Promise<void> {
    const known = this.requireBlobs().get(blobId)
    if (known === undefined) return
    return this.exclusive(`blob:${known.spaceId}:${known.digest}`, async () => {
      const blob = this.requireBlobs().get(blobId)
      /* v8 ignore next -- a revision's blob id was stored before purge */
      if (blob === undefined || !blob.pendingReleaseRevisionIds.includes(revisionId)) return
      const pendingReleaseRevisionIds = blob.pendingReleaseRevisionIds.filter(id => id !== revisionId)
      const refCount = Math.max(0, blob.refCount - 1)
      if (refCount === 0) {
        await removeSpaceBlob(blob.storageKey)
        await this.requireBlobs().delete(blobId)
      } else await this.requireBlobs().put(blobId, { ...blob, refCount, pendingReleaseRevisionIds })
    })
  }

  private async storeBlob(spaceId: string | null, mediaType: string, data: string): Promise<string> {
    const bytes = Buffer.from(data, 'base64')
    const digest = createHash('sha256').update(bytes).digest('hex')
    return this.exclusive(`blob:${spaceId}:${digest}`, async () => {
      const existing = [...this.requireBlobs().entries()].find(([, blob]) => blob.digest === digest && blob.spaceId === spaceId)
      if (existing !== undefined) {
        if (existing[1].pendingReleaseRevisionIds.length > 0) await writeSpaceBlob(existing[1].storageKey, data)
        await this.requireBlobs().put(existing[0], { ...existing[1], refCount: existing[1].refCount + 1 })
        return existing[0]
      }
      /* v8 ignore next -- the jsdom client test maps this call a second time */
      const id = randomUUID()
      const storageKey = `spaces/${spaceId ?? 'shared'}/blobs/${digest}`
      await writeSpaceBlob(storageKey, data)
      await this.requireBlobs().put(id, {
        mediaType, data, digest, byteSize: bytes.byteLength, refCount: 1, pendingReleaseRevisionIds: [], storageKey, spaceId,
        createdAt: new Date().toISOString(),
      })
      return id
    })
  }

  private async grantPrincipal(pageId: string, granteePrincipalId: string, actions: readonly GrantAction[],
    pinRevisionId: string | null, expiresAt: string | null): Promise<void> {
    const page = this.requirePage(pageId)
    if (actions.length === 0) throw new SpaceStateError('page/forbidden', 'a grant requires at least one action')
    if (pinRevisionId !== null && (this.requireRevision(pinRevisionId).pageId !== pageId || actions.some(action => action !== 'read'))) {
      throw new SpaceStateError('page/forbidden', 'a revision pin grants read access to that page revision only')
    }
    const level = actions.includes('write') || actions.includes('admin') ? 'edit' as const : 'view' as const
    const record: GrantRecord = {
      pageId, spaceId: page.spaceId, agentId: granteePrincipalId, granteePrincipalId, level,
      actions: [...actions], pinRevisionId, expiresAt, revokedAt: null,
    }
    await this.requireGrants().put(`${pageId}\0${granteePrincipalId}`, record)
    this.changed(page.spaceId, 'grant')
  }

  private previewImpact(pageId: string, op: PreviewRecord['op']): PreviewRecord['impact'] {
    const references = this.rows(this.requireReferences(), reference => reference.fromPageId === pageId || reference.toPageId === pageId)
    const tasks = new Set<string>()
    if (this.requirePage(pageId).kind === 'task') tasks.add(pageId)
    for (const [, run] of this.requireRuns().entries()) {
      if (run.inputPins.some(pin => pin.pageId === pageId)) tasks.add(run.taskPageId)
    }
    for (const [taskPageId, meta] of this.requireTaskMeta().entries()) {
      if (meta.outputPageId === pageId) tasks.add(taskPageId)
    }
    return {
      pageIds: [pageId], referenceIds: references.map(reference => reference.id).sort(), taskPageIds: [...tasks].sort(),
      external: op === 'delete-original' || op === 'share' || op === 'cross-space-copy' || op === 'publish',
    }
  }

  /**
   * Reject an open preview belonging to the caller without performing its operation.
   * @param spaceId - containing space.
   * @param previewId - preview being declined.
   * @param actorId - principal who requested the preview.
   */
  async rejectPreview(spaceId: string, previewId: string, actorId: string): Promise<void> {
    await this.exclusive(`confirm:${previewId}`, async () => {
      const preview = this.requirePreviews().get(previewId)
      if (preview === undefined || preview.spaceId !== spaceId || preview.actorPrincipalId !== actorId) {
        throw new SpaceStateError('page/forbidden', 'the preview is unavailable')
      }
      if (preview.status === 'rejected') return
      if (preview.status !== 'open') throw new SpaceStateError('confirm/required', 'the preview has already been consumed')
      await this.requirePreviews().put(previewId, { ...preview, status: 'rejected' })
      this.ctx.emit('space/changed', { spaceId, reason: 'preview-rejected' })
    })
  }

  /**
   * Check a mutation and bind confirmation to its exact payload and current metadata.
   * @param input - operation, authorizer, expected head, payload, and prior preview.
   * @returns a new preview id, or null when the caller may commit using the same expected head.
   */
  async previewOperation(input: {
    pageId: string
    op: 'edit' | 'move' | 'restore'
    actorId: string
    expectedHeadId: string
    payload: PreviewRecord['payload']
    previewId: string | null
  }): Promise<string | null> {
    const page = this.requirePage(input.pageId)
    try {
      this.assertPageAction(input.pageId, input.actorId, 'write')
      if (input.op === 'move') {
        if (page.kind === 'organization') this.assertRole(page.spaceId, input.actorId, this.requireSpace(page.spaceId).settings.orgStructureMinRole)
        const parentId = input.payload.parentId
        if (typeof parentId === 'string' || parentId === null) this.assertDestination(page.spaceId, parentId, input.actorId)
      }
      if (page.headRevisionId !== input.expectedHeadId) {
        throw new SpaceRevisionConflictError(input.pageId, input.expectedHeadId, page.headRevisionId)
      }
      return await this.consumeConfirm(page.spaceId, input.op, input.actorId, input.pageId, input.previewId, {
        targetSpaceId: null, parentId: null, granteePrincipalId: null, actions: [], expiresAt: null,
        payload: { ...input.payload, pageMetadata: { ...page, project: projectForConfirmation(page.project) } },
      })
    } catch (error) {
      await this.recordOperationFailure(page.spaceId, input.op, input.actorId, input.pageId, error, [], [], input.previewId)
      throw error
    }
  }

  private async consumeConfirm(
    spaceId: string,
    op: PreviewRecord['op'],
    actorId: string,
    pageId: string,
    previewId: string | null,
    fields: {
      targetSpaceId: string | null
      parentId: string | null
      granteePrincipalId: string | null
      actions: readonly GrantAction[]
      expiresAt: string | null
      pinRevisionId?: string | null
      payload?: PreviewRecord['payload']
    },
  ): Promise<string | null> {
    return this.exclusive(`confirm:${previewId ?? pageId}`, async () => {
      const policy = this.requireSpace(spaceId).settings.confirm
      const needs = op === 'delete-original' || op === 'run' ? 'confirm' : op === 'cross-space-copy' ? policy.crossSpace : policy[op]
      if (op !== 'delete-original' && op !== 'run' && needs === 'auto' && previewId === null) return null
      if (previewId === null) {
        const id = randomUUID()
        const preview: PreviewRecord = {
          targets: [{ pageId, expectedHeadRevisionId: this.requirePage(pageId).headRevisionId, range: null }],
          impact: this.previewImpact(pageId, op), payload: fields.payload ?? {},
          actorPrincipalId: actorId, spaceId, op, pageId, expectedHeadRevisionId: this.requirePage(pageId).headRevisionId,
          pinRevisionId: fields.pinRevisionId ?? null, targetSpaceId: fields.targetSpaceId, parentId: fields.parentId,
          granteePrincipalId: fields.granteePrincipalId, actions: [...fields.actions], expiresAt: fields.expiresAt,
          requiredConfirm: true, status: 'open', createdAt: new Date().toISOString(),
        }
        await this.requirePreviews().put(id, preview)
        await this.note(spaceId, op, actorId, 'denied', [{ targetId: pageId, result: 'denied', message: 'confirm',
          status: 'denied', errorCode: 'confirm/required' }], [], id)
        return id
      }
      const preview = this.requirePreviews().get(previewId)
      if (preview === undefined || preview.status !== 'open' || preview.op !== op || preview.pageId !== pageId
        || preview.spaceId !== spaceId || preview.actorPrincipalId !== actorId
        || !isDeepStrictEqual(preview.payload, fields.payload ?? {})
        || JSON.stringify(preview.impact) !== JSON.stringify(this.previewImpact(pageId, op))
        || preview.targets.length !== 1 || preview.targets[0]?.pageId !== pageId
        || preview.targets[0].expectedHeadRevisionId !== this.requirePage(pageId).headRevisionId
        || preview.expectedHeadRevisionId !== this.requirePage(pageId).headRevisionId
        || preview.pinRevisionId !== (fields.pinRevisionId ?? null)
        || preview.targetSpaceId !== fields.targetSpaceId || preview.parentId !== fields.parentId
        || preview.granteePrincipalId !== fields.granteePrincipalId || preview.expiresAt !== fields.expiresAt
        || preview.actions.length !== fields.actions.length
          || preview.actions.toSorted().join(',') !== fields.actions.toSorted().join(',')) {
        throw new SpaceStateError('confirm/required', 'a confirmation preview is required')
      }
      await this.requirePreviews().put(previewId, { ...preview, status: 'consumed' })
      return null
    })
  }

  private async openConflict(pageId: string, expected: string, ownText: string | null): Promise<void> {
    const page = this.requirePage(pageId)
    const head = this.requireRevision(page.headRevisionId)
    await this.requireConflicts().put(randomUUID(), {
      spaceId: page.spaceId, pageId, expectedRevisionId: expected, actualRevisionId: page.headRevisionId,
      actualAuthor: head.authorPrincipalId, actualCreatedAt: head.createdAt, ownText, status: 'open', createdAt: new Date().toISOString(),
    })
    await this.note(page.spaceId, 'conflict', head.authorPrincipalId ?? 'owner', 'failed', [{ targetId: pageId,
      result: 'conflict', message: 'head moved' }])
  }

  private viewerSees(page: PageRecord & { readonly id: string }, viewerPrincipalId: string): boolean {
    if (viewerPrincipalId === 'owner') return page.kind === 'task'
    return page.kind === 'task' && this.principalCan(page.id, viewerPrincipalId, 'read')
  }

  private watermark(spaceId: string): { task: number; plan: number; run: number } {
    let task = 0
    let plan = 0
    for (const [pageId, meta] of this.requireTaskMeta().entries()) {
      if (this.requirePages().get(pageId)?.spaceId !== spaceId) continue
      task = Math.max(task, meta.revision)
      plan = Math.max(plan, meta.planRevision)
    }
    const run = [...this.requireRuns().entries()].filter(([, item]) => item.spaceId === spaceId).length
    return { task, plan, run }
  }

  private computeStats(spaceId: string, pages: readonly (PageRecord & { id: string })[], now: string): SpaceStats {
    const pageIds = new Set(pages.map(page => page.id))
    const recheck = [...this.requireTaskMeta().entries()].filter(([pageId, meta]) => pageIds.has(pageId) && meta.recheckRequired).length
    return {
      buckets: detailedBuckets(pages.map(page => this.currentTaskPage(page))),
      progress: this.planProgress(spaceId, pageIds),
      overdue: overdueCount(pages.map(page => this.currentTaskPage(page)), now),
      recheck,
      durationMs: this.runningDuration(spaceId, pageIds),
      usageCalls: null,
      usageTokens: null,
      usageCost: null,
    }
  }

  private runningDuration(spaceId: string, pageIds: ReadonlySet<string>): number {
    const events = [...this.requireStageEvents().entries()].map(([, event]) => event)
    let total = 0
    for (const [runId, run] of this.requireRuns().entries()) {
      if (run.spaceId !== spaceId || !pageIds.has(run.taskPageId)) continue
      const mine = events.filter(event => event.runId === runId).sort((left, right) => left.at.localeCompare(right.at))
      for (let index = 0; index < mine.length; index += 1) {
        const event = mine[index]
        const next = mine[index + 1]
        if (event === undefined || event.phase !== 'running') continue
        const end = next?.at ?? run.endedAt
        if (end === null) continue
        total += Math.max(0, new Date(end).getTime() - new Date(event.at).getTime())
      }
    }
    return total
  }

  private emptyTask(): TaskMetaRecord {
    return {
      revision: 1, objective: '', acceptanceCriteria: '', expectedOutputs: [], acceptanceRuleId: null, ownerPrincipalId: null,
      collaboratorIds: [], priority: null, budget: null, outputPageId: null, recheckRequired: false,
      planRevision: 1, blockedReason: null, failedChecks: [], humanTask: null, acceptedRunId: null, acceptedAt: null,
      acceptedBy: null, cancelReason: null, reopenReason: null,
    }
  }
}
