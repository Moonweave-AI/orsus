/**
 * Wire values for the space Remote namespace.
 * @module @moonweaveai/orsus-api-space-controller/src/types
 */

import type { DatabaseRecord, AgentRecord, CommentRecord, PageRecord, RevisionRecord, SpaceRecord, SpaceSnapshot, RunRecord, WorkSetRecord } from '@moonweaveai/orsus-space/types'
import type { AddCommentInput, UpsertAgentInput, SessionBinding, TaskStatus } from '@moonweaveai/orsus-space/types'
import type { NativeAutoVerificationState } from './automatic-state.ts'
import type { NativeAutoReviewState, NativeReviewFailureCode } from './automatic-state.ts'
import type { SpaceContentReference } from '@moonweaveai/orsus-space/references'

declare module '@moonweaveai/cordis' {
  interface Events {
    /**
     * A space record changed after a durable write.
     * @param payload - the space and why it changed.
     * @mode emit
     */
    'space/changed'(payload: {
      readonly spaceId: string
      readonly reason: string
      readonly rename?: SpaceProjectRenamed
      readonly accessKept?: true
    }): void
  }
}

/** Create-space request. */
export interface SpaceCreateRequest {
  readonly title: string
  readonly mountWorkspaceId?: string | null
}

/** One stored space. */
export interface SpaceValue {
  readonly space: SpaceRecord & { readonly id: string }
}

/** Space list. */
export interface SpaceListValue {
  readonly spaces: (SpaceRecord & { readonly id: string })[]
  /** Active members of each listed Space by Space id, so a switcher can show counts and "Just you" without a snapshot. */
  readonly memberCounts: Readonly<Record<string, number>>
}

/** Snapshot request. */
export interface SpaceSnapshotRequest {
  readonly spaceId: string
  readonly actorId?: string | null
  /** Ask for a `cursor`, so a later `snapshotChanges` can answer with differences. */
  readonly track?: boolean
}

/** A client snapshot, with the cursor of the view when the request asked to track it. */
export interface SpaceSnapshotValue extends SpaceSnapshot {
  readonly cursor?: string
}

/** Request for what changed since the view the caller holds. */
export interface SpaceSnapshotChangesRequest extends SpaceSnapshotRequest {
  /** Cursor of the held view, or null. */
  readonly since: string | null
}

/** Page create request. */
export interface SpacePageCreateRequest {
  /** File the task in the Space's reserved Inbox, using this title when creating that project. */
  readonly inboxProjectTitle?: string
  /**
   * Link a new task to this readable, active logical project as its primary project, published with the page.
   * Requires `actorId` and a creation request id. Placing a task below a project page alone does not link it.
   */
  readonly initialTaskProjectId?: string
  /** Stable identity for a creation attempt; reuse only with identical input after a failed response. */
  readonly requestId?: string
  /** Initial database columns and table view, prepared before the page becomes visible. */
  readonly databaseDefinition?: {
    readonly requestId: string
    readonly properties: readonly { name: string; type: DatabaseRecord['properties'][number]['type'] }[]
    readonly viewName: string
  }
  /** Initial task details, published together with the task page. Reuse requestId when retrying. */
  readonly taskAgreement?: {
    readonly requestId: string
    readonly objective: string
    readonly acceptanceCriteria: string
    readonly outputPageId?: string | null
    /** Entry-ready human assignee, or null for an unassigned draft. Omit for the existing agent assignment path. */
    readonly ownerPersonId?: string | null
    /** Initial due timestamp in ISO 8601 format. */
    readonly dueAt?: string | null
    /** Initial integer priority, if set. */
    readonly priority?: number | null
  }
  /** Principal authorizing creation; required when a creation request id is provided. */
  readonly actorId?: string
  readonly assigneeAgentId?: string | null
  readonly spaceId: string
  readonly title: string
  readonly kind: 'content' | 'task' | 'organization'
  readonly bodyKind: PageRecord['bodyKind']
  readonly mediaType: string
  readonly mountRelativePath?: string | null
  readonly externalUri?: string | null
  readonly mountId?: string | null
  readonly text?: string | null
  readonly parentId?: string | null
  readonly organizationRole?: PageRecord['organizationRole']
}

/** Page and its head revision. */
export interface SpacePageValue {
  readonly page: PageRecord & { readonly id: string }
  readonly revision: RevisionRecord & { readonly id: string }
}

/** Page field update. */
export interface SpacePageUpdateRequest {
  /** Last displayed page head, checked again when the mutation commits. */
  readonly expectedHeadId: string
  /** Principal authorizing this mutation. */
  readonly actorId: string
  /** Previously reviewed payload; omitted requests a preview when policy requires it. */
  readonly previewId?: string | null
  readonly pageId: string
  /** Title displayed when the user began this metadata edit. */
  readonly expectedTitle?: string
  readonly title?: string
  readonly parentId?: string | null
  readonly assigneeAgentId?: string | null
  readonly weight?: number | null
  readonly organizationRole?: PageRecord['organizationRole']
  readonly favorite?: boolean
  readonly dueAt?: string | null
  readonly tags?: readonly string[]
  readonly aclMode?: PageRecord['aclMode']
  readonly cover?: string | null
  readonly icon?: string | null
  readonly locked?: boolean
  readonly fullWidth?: boolean
  readonly smallText?: boolean
  /** Mark or unmark a prose content page as a template. */
  readonly template?: boolean
  readonly beforePageId?: string | null
}

/** Prose save. */
export interface SpaceSaveTextRequest {
  /** Principal authorizing this mutation. */
  readonly actorId: string
  /** Previously reviewed payload; omitted requests a preview when policy requires it. */
  readonly previewId?: string | null
  readonly pageId: string
  readonly expectedHeadId: string
  readonly text: string
}

/** Mount-file save. */
export interface SpaceSaveMountRequest {
  /** Principal authorizing this mutation. */
  readonly actorId: string
  /** Previously reviewed payload; omitted requests a preview when policy requires it. */
  readonly previewId?: string | null
  readonly pageId: string
  readonly expectedHeadId: string
  readonly text: string
}

/** Revision value. */
export type SpaceRevisionValue =
  | { readonly revision: RevisionRecord & { readonly id: string }; readonly previewId: null }
  | { readonly revision: null; readonly previewId: string }

/** Page mutation result, including a policy-required confirmation preview. */
export type SpacePageMutationValue =
  | { readonly page: PageRecord & { readonly id: string }; readonly previewId: null }
  | { readonly page: null; readonly previewId: string }

/** Page id request. */
export interface SpacePageRequest {
  readonly pageId: string
}

/** Deletion receipt. */
export interface SpaceDeletedValue {
  readonly deleted: boolean
}

/** Revision-bound comment with optional selected directory mentions and fixed attachment pages. */
export type SpaceCommentRequest = AddCommentInput

/** Comment receipt. */
export interface SpaceCommentValue {
  readonly comment: CommentRecord & { readonly id: string }
  readonly mentioned: boolean
}

/** Agent save request. */
export interface SpaceAgentRequest extends UpsertAgentInput {
  /** Current human whose membership and agent-page write permission the Host rechecks. */
  readonly actorId: string
}

/** Agent value. */
export interface SpaceAgentValue {
  readonly agent: AgentRecord & { readonly id: string }
}

/** Agent id request. */
export interface SpaceAgentIdRequest {
  readonly agentId: string
}

/** Task transition. */
export interface SpaceTransitionRequest {
  readonly pageId: string
  readonly status: TaskStatus
  readonly actorId: string
}

/** Updated page. */
export interface SpacePageOnlyValue {
  readonly page: PageRecord & { readonly id: string }
}

/** Avatar upload. */
export interface SpaceBlobRequest {
  readonly mediaType: string
  readonly data: string
}

/** Avatar id. */
export interface SpaceBlobIdValue {
  readonly blobId: string
}

/** Avatar read request. */
export interface SpaceBlobReadRequest {
  readonly blobId: string
}

/** Avatar bytes, or null when missing. */
export interface SpaceBlobValue {
  readonly mediaType: string
  readonly data: string
}

/** Adopt one project path. */
export interface SpaceAdoptRequest {
  readonly actorId: string
  /** Explicit mount; omitted selects the space’s primary directory. */
  readonly mountId?: string | null
  readonly spaceId: string
  readonly relativePath: string
  readonly title: string
}

/** Project listing request. */
export interface SpaceProjectRequest {
  readonly actorId: string
  /** Explicit mount; omitted selects the space’s primary directory. */
  readonly mountId?: string | null
  readonly spaceId: string
}

/** Project paths joined with pages. */
export interface SpaceProjectValue {
  readonly paths: { readonly relativePath: string; readonly pageId: string | null }[]
  /** Folders that could not be read; the listed paths are unaffected. */
  readonly unreadable?: readonly { readonly relativePath: string; readonly problem: SpaceProjectReadFailure }[]
}

/** Search request. */
export interface SpaceSearchRequest {
  readonly spaceId: string
  readonly query: string
  readonly actorId?: string | null
  readonly createdBy?: string | null
  readonly parentId?: string | null
  readonly since?: string | null
}

/** Search hits. Title matches come before body matches. */
export interface SpaceSearchValue {
  readonly hits: { readonly pageId: string; readonly title: string; readonly inTitle: boolean }[]
}

/** Grant request. */
export interface SpaceGrantRequest {
  readonly pageId: string
  readonly agentId: string
  readonly level: 'view' | 'edit'
}

/** Grant removal. */
export interface SpaceRevokeRequest {
  readonly pageId: string
  readonly agentId: string
}

/** Membership request. */
export interface SpaceMemberRequest {
  readonly spaceId: string
  readonly principalId: string
  readonly role: 'owner' | 'admin' | 'member' | 'guest'
}

/** Restore request. */
export interface SpaceRestoreRequest {
  /** Last displayed page head, checked again when the mutation commits. */
  readonly expectedHeadId: string
  /** Principal authorizing this mutation. */
  readonly actorId: string
  /** Previously reviewed payload; omitted requests a preview when policy requires it. */
  readonly previewId?: string | null
  readonly pageId: string
  readonly revisionId: string
}

/** Rename request. */
export interface SpaceRenameRequest {
  readonly spaceId: string
  readonly title: string
}

/** Mount change. */
export interface SpaceMountRequest {
  readonly spaceId: string
  readonly mountWorkspaceId: string | null
}

/** Body returned to a page renderer. */
export type SpaceBodyValue =
  | { readonly kind: 'text'; readonly text: string; readonly mediaType: string }
  | {
    readonly kind: 'bytes'
    readonly mediaType: string
    readonly data: string
    /** Optional derived preview; downloads retain the original bytes and media type. */
    readonly preview?: { readonly mediaType: string; readonly data: string }
    /** Conversion failure without loss of the original download. */
    readonly previewError?: string
  }
  | { readonly kind: 'unavailable'; readonly reason: string }

/** Agents bound to sessions. */
export interface SpaceBindingsValue {
  /** Executions remain accessible through tasks, native child navigation, and search. */
  readonly executionSessionIds?: readonly string[]
  readonly bindings: SessionBinding[]
  /** Identity-only exclusion set prevents inaccessible managed sessions falling into ordinary groups. */
  readonly managedSessionIds: string[]
  /** Active mounted Workspace IDs per active Space visible to the actor. */
  readonly spaceWorkspaces?: Readonly<Record<string, readonly string[]>>
  /** Bound Session IDs per active Space visible to the actor. */
  readonly spaceSessions?: Readonly<Record<string, readonly string[]>>
}

export type { AgentRecord, PageRecord, RevisionRecord, SpaceRecord, SpaceSnapshot, TaskStatus } from '@moonweaveai/orsus-space/types'

/** Explicit preparation or confirmation of execution for one existing record. */
export interface SpaceRecordRunRequest {
  /** Live page subtree for tool operations; independent of task placement and fixed inputs. */
  readonly executionRootPageId?: string | null
  /** Exact command authorized for the chosen mounted project; omitted disables execution. */
  readonly command?: { readonly mountId: string; readonly command: string } | null
  readonly pageId: string
  readonly actorId: string
  readonly expectedHeadId: string
  readonly previewId: string | null
  /** Explicit work instructions; page text and titles never substitute for this value. */
  readonly instruction: string
  /** Explicitly selected page, uploaded-file, image, and external-page inputs. */
  readonly inputPageIds: readonly string[]
  /** An idle conversation owned by this person and agent, or null for a new session. */
  readonly sessionId: string | null
  readonly pinRanges?: readonly {
    pageId: string
    start: number
    end: number
    unit: string
    blockId?: string
    expectedRevisionId?: string
  }[]
}

/** Human-readable values captured by the host for an execution confirmation. */
export interface SpaceRecordRunReview {
  readonly executionRoot: { readonly pageId: string; readonly title: string } | null
  readonly command: { readonly mountId: string; readonly command: string } | null
  readonly title: string
  readonly agentId: string
  readonly agentName: string
  readonly instruction: string
  readonly inputs: readonly { readonly pageId: string; readonly revisionId: string; readonly title: string; readonly mediaType: string }[]
  readonly sessionId: string | null
  /** Present for a directory agent: the only pages its run can reach. Writable pages are also readable. */
  readonly pageAccess?: {
    readonly readable: readonly { readonly pageId: string; readonly title: string }[]
    readonly writable: readonly { readonly pageId: string; readonly title: string }[]
  }
}

/** Real conversation candidates available to the selected agent and authorizing person. */
export interface SpaceTaskSessionsValue {
  readonly sessions: readonly { readonly sessionId: string
    readonly title: string
    readonly updatedAt: number
    readonly activeRunId: string | null
    readonly running: boolean
    /** The retained conversation is outside the Work task's mounted directory. */
    readonly directoryMismatch?: true }[]
}

/** Search readable content, or list children of one explicitly selected target. */
export interface SpaceReferenceCandidatesRequest {
  readonly actorId: string
  readonly query: string
  readonly spaceId?: string
  readonly parent?: SpaceContentReference
  /** Exclusive event sequence for an earlier page of one conversation. */
  readonly beforeSeq?: number
}

/** One authorized target; the URL carries identity and anchors rather than copied content. */
export interface SpaceReferenceCandidate {
  readonly label: string
  readonly url: string
  readonly description?: string
  readonly kind: 'page' | 'project' | 'session'
}

/** Bounded candidate discovery with explicit truncation. */
export interface SpaceReferenceCandidatesValue {
  readonly candidates: readonly SpaceReferenceCandidate[]
  readonly truncated: boolean
  /** Pass as beforeSeq to continue reading earlier conversation events. */
  readonly nextBeforeSeq?: number
}

/** Resolve one stored or pasted reference against the current caller's permissions. */
export interface SpaceResolveContentReferenceRequest {
  readonly actorId: string
  readonly reference: SpaceContentReference
}

/** Exact source for navigation and quoting; anchored project files refuse a changed digest. */
export type SpaceResolvedContentReference = {
  readonly kind: 'page'
  /** Whether the authored target explicitly fixed a historical source. */
  readonly pinned: boolean
  readonly reference: Extract<SpaceContentReference, { type: 'page' }>
  readonly url: string
  readonly title: string
  /** Current readable space and ancestor titles, excluding the referenced page. */
  readonly location?: string
  /** Current member identity, independent of the selected page revision. */
  readonly agent?: Pick<AgentRecord, 'name' | 'avatar' | 'duty'> | null
  /** Inline image for the authorized current member, when its stored avatar is available. */
  readonly agentAvatarUrl?: string
  /** Current task agreement, independent of the selected page revision. */
  readonly task?: { readonly objective: string; readonly acceptanceCriteria: string } | null
  /** Current project metadata for an unpinned whole-page reference; it is not part of the body revision. */
  readonly project?: {
    readonly description: string
    readonly health: string
    readonly activePlanVersion: number | null
    readonly goal: string
    readonly taskTitles: readonly string[]
  }
  readonly page: PageRecord & { readonly id: string }
  readonly revision: RevisionRecord & { readonly id: string }
  readonly body: SpaceBodyValue
  readonly selectedText: string | null
} | {
  readonly kind: 'project'
  /** Whether the authored target explicitly fixed the file digest. */
  readonly pinned: boolean
  readonly reference: Extract<SpaceContentReference, { type: 'project' }>
  readonly url: string
  readonly title: string
  /** Space title for a root, or mounted project label and parent path for an entry. */
  readonly location?: string
  readonly body: SpaceBodyValue | null
  readonly digest: string | null
  readonly writable: boolean
  readonly selectedText: string | null
} | {
  readonly kind: 'session'
  readonly reference: Extract<SpaceContentReference, { type: 'session' }>
  readonly url: string
  readonly title: string
  /** Current readable space and ancestor titles. */
  readonly location?: string
  /** Current associated member; the conversation title remains separate. */
  readonly agent?: Pick<AgentRecord, 'name' | 'avatar' | 'duty'> | null
  /** Inline image for the authorized current member, when its stored avatar is available. */
  readonly agentAvatarUrl?: string
  readonly spaceId: string | null
  /** Exact selected message, or the latest turn's projected preview for a whole conversation. */
  readonly body: SpaceBodyValue
  readonly selectedText: string | null
}

/** A required confirmation, or the execution created by consuming it. */
export type SpaceRecordRunValue = {
  readonly review: SpaceRecordRunReview
  readonly previewId: string
  readonly run: null
  readonly workSet: null
} | {
  readonly previewId: null
  readonly review: SpaceRecordRunReview
  readonly run: RunRecord & { readonly id: string }
  readonly workSet: WorkSetRecord & { readonly id: string }
}

/** Recorded execution progress for one authorized task attempt. */
export interface SpaceTaskRunMetrics {
  /** Number of logged step starts in this attempt. */
  readonly startedSteps: number
  /** Number of steps with a recorded end, including failed steps that reached settlement. */
  readonly completedSteps: number
  /** Tokens for settled model calls so far, or null when usage is unavailable or incomplete. */
  readonly tokens: number | null
  /** Provider-reported USD for settled model calls so far, or null when pricing is unavailable or incomplete. */
  readonly costUsd: number | null
  /** Last step that began, if any. */
  readonly latestStep: {
    readonly turn: number
    readonly step: number
    /** Logged start in Unix epoch milliseconds. */
    readonly startedAt: number
    /** Recorded start-to-end time, or null without a reliable end. */
    readonly elapsedMs: number | null
  } | null
}


/** One path in an explicitly linked project; browsing never creates a page. */
export interface SpaceProjectPathRequest {
  readonly spaceId: string
  readonly mountId: string | null
  readonly relativePath: string
  readonly actorId: string
}

/** Direct project children, bounded by the configured listing limit. */
export interface SpaceProjectDirectoryValue {
  readonly relativePath: string
  readonly entries: readonly {
    readonly name: string
    readonly relativePath: string
    readonly kind: 'file' | 'directory' | 'other'
    readonly byteSize: number | null
    readonly mediaType: string | null
    /** Why this entry's details could not be read; the other entries are unaffected. */
    readonly problem?: SpaceProjectReadFailure
  }[]
  readonly truncated: boolean
}

/**
 * Why a linked folder or one of its entries could not be read: the system refused it, another program holds it, it is
 * gone, its path is too long, its name is not valid Unicode, or another read failure.
 */
export type SpaceProjectReadFailure = 'denied' | 'busy' | 'missing' | 'too-long' | 'bad-name' | 'unreadable'

/** Original project content and the digest required to save that exact read. */
export interface SpaceProjectFileValue {
  readonly relativePath: string
  readonly body: SpaceBodyValue
  readonly digest: string
  readonly byteSize: number
  readonly mediaType: string
  readonly writable: boolean
  /** Serving Host capability only; no native application is queried or opened while reading. */
  readonly desktopAvailable: boolean
}

/** Explicit native operation on the unchanged, currently authorized project source. */
export interface SpaceProjectOpenRequest extends SpaceProjectPathRequest {
  readonly expectedDigest: string
  readonly action: 'open' | 'reveal'
}

/** The native adapter acknowledged the explicit project-file gesture. */
export interface SpaceProjectOpenValue {
  readonly opened: true
}

/**
 * JSON-safe download frames; data is canonical base64 for at most 64 KiB of original bytes.
 * Completion requires final authorization and digest checks.
 */
export type SpaceProjectDownloadFrame =
  | { readonly kind: 'start'; readonly byteSize: number; readonly memoryLimit: number }
  | { readonly kind: 'data'; readonly data: string }
  | { readonly kind: 'complete' }

/** Replace an existing text file only when its loaded digest still matches. */
export interface SpaceProjectSaveRequest extends SpaceProjectPathRequest {
  readonly expectedDigest: string
  readonly text: string
}

/** Create one new UTF-8 project file; an existing entry at the path is never replaced. */
export interface SpaceProjectCreateRequest extends SpaceProjectPathRequest {
  readonly text: string
}

/** Rename or move an entry; `relativePath` is the current path and `to` the new path in the same linked project. */
export interface SpaceProjectRenameRequest extends SpaceProjectPathRequest {
  readonly to: string
}

/** A linked-project entry that moved; open editor tabs follow it. */
export interface SpaceProjectRenamed {
  /** Linked project that holds the entry, or null for the Space's legacy mount. */
  readonly mountId: string | null
  readonly from: string
  readonly to: string
}

/** Result of a rename; `pagesMoved` counts the mounted-file pages re-pointed to the new path. */
export interface SpaceProjectRenamedValue extends SpaceProjectRenamed {
  readonly pagesMoved: number
}

/** The entry was moved to the host's trash, where it keeps the returned name. */
export interface SpaceProjectTrashedValue {
  readonly trashedAs: string
}

/** Upload one file without replacing an existing entry; `data` is base64 of the complete bytes. */
export interface SpaceProjectUploadRequest extends SpaceProjectPathRequest {
  readonly data: string
}

/** The committed source bytes; no workspace page is created. */
export interface SpaceProjectSavedValue {
  readonly digest: string
  readonly byteSize: number
}

declare module '@moonweaveai/orsus-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** Logical project mutations require the authenticated local product session. */
    'space/forbidden': {}
    /** The organization or objectives service does not know a newly linked id. */
    'space-project-link/unknown': { readonly link: 'team' | 'objective'; readonly linkId: string }
    /** The service that would confirm a newly linked id is not installed. */
    'space-project-link/unverifiable': { readonly link: 'team' | 'objective'; readonly linkId: string }
    /** Caller lacks local product authority or current member access for Teams. */
    'teams/forbidden': {}
    /** The target member's role description changed after it was loaded. */
    'teams/member-description-conflict': {}
    /** The authenticated caller cannot manage this data scope. */
    'project-graph/failure': { readonly kind: string }
    /** A directory agent's run was refused; `reason` selects the localized explanation. */
    'space/directory-run-refused': { readonly reason: 'unavailable' | 'inactive' | 'widening' | 'unwritable' | 'read-only' }
    'data/forbidden': {}
    /** The original target cannot safely satisfy this reference; never relocate it to nearby content. */
    'space-reference/unavailable': { readonly reason: 'forbidden' | 'changed' | 'missing-anchor' }
    /** The source changed after it was loaded; retain the draft and reload before retrying. */
    'space-project/conflict': { readonly relativePath: string; readonly expectedDigest: string; readonly actualDigest: string }
    /** The caller cannot access the linked project or this host does not own its mount. */
    'space-project/forbidden': { readonly spaceId: string; readonly mountId: string | null }
    /** The path leaves its linked root or no longer identifies a regular source file. */
    'space-project/invalid-path': { readonly relativePath: string; readonly reason?: 'repository-metadata' | SpaceProjectReadFailure }
    /** A download cannot finish because its source no longer matches the loaded file. */
    'space-project/changed': {}
    /** This Host has no available native desktop opener. */
    'space-project/desktop-unavailable': {}
    /** The native adapter rejected the selected file; original previews and downloads remain valid. */
    'space-project/open-failed': { readonly action: 'open' | 'reveal' }
    /** The selected file cannot be represented by the text editor. */
    'space-project/not-text': { readonly relativePath: string }
    /** The proposed text exceeds the inline editing limit. */
    'space-project/too-large': { readonly relativePath: string; readonly limit: number }
    /**
     * The Data Tree could not complete a save. `absent` published none of the text; `unknown` means the
     * file or its history may have changed, so reload and inspect both before saving again.
     */
    'space-project/save-failed': { readonly relativePath: string; readonly outcome: 'absent' | 'unknown' }
    /** A file, directory, or link already occupies the new path; it was not changed. */
    'space-project/exists': { readonly relativePath: string }
    /** A parent directory of the new file does not exist; none is created. */
    'space-project/missing-parent': { readonly relativePath: string }
    /**
     * The filesystem refused the creation. `absent` published no file; `unknown` means the file may
     * exist, possibly outside the linked project, so inspect the project before retrying.
     */
    'space-project/create-failed': { readonly relativePath: string; readonly outcome: 'absent' | 'unknown' }
    /** The entry to rename or delete does not exist. */
    'space-project/missing': { readonly relativePath: string }
    /** A directory cannot move into itself or one of its own subdirectories. */
    'space-project/into-itself': { readonly relativePath: string }
    /** The project and the destination are on different volumes; nothing moved. */
    'space-project/cross-device': { readonly relativePath: string }
    /** This host has no user trash, so nothing was deleted. */
    'space-project/trash-unavailable': { readonly relativePath: string }
    /** The filesystem refused the rename or deletion; inspect the project before retrying. */
    'space-project/move-failed': { readonly relativePath: string }
    /** The uploaded bytes exceed the configured upload limit or are not valid base64. */
    'space-project/upload-refused': { readonly relativePath: string; readonly reason: 'too-large' | 'not-base64'; readonly limit: number }
  }
}

export type { TeamOverview, TeamMember, TeamTask, TeamTaskGroup, TeamTaskPage, TeamActivity, TeamActivityPage, TeamMessageRequest, TeamDispatchRecord } from '@moonweaveai/orsus-space/types'

export type { PageRevisionSummary, PageRevisionsPage } from '@moonweaveai/orsus-space/types'

/** Current independent review admission and retained outcomes for the local product owner. */
export interface SpaceReviewState {
  readonly automatic: NativeAutoReviewState | null
  readonly reviewerIds: readonly string[]
  readonly submitted: boolean
  readonly items: readonly {
    id: string
    candidateId?: string
    criterionSummary?: { readonly total: number; readonly passed: number; readonly failed: number; readonly undetermined: number }
    reviewerAgentId: string
    reviewerSessionId: string | null
    phase: 'starting' | 'reviewing' | 'deciding' | 'approved' | 'changes_requested' | 'failed' | 'cancelled'
    error: string | null
    failureCode: NativeReviewFailureCode | null
    continuationCount: number
    recoveryPending: boolean
    basis: string | null
    findings: readonly { readonly code: string; readonly message: string }[]
  }[]
}

/** Public project execution status
    authorization and internal operation receipts stay Host-owned. */
export interface SpaceProjectExecutionState {
  readonly automatic: NativeAutoVerificationState | null
  readonly reviewerIds: readonly string[]
  readonly deliveryIds: readonly string[]
  readonly items: readonly {
    id: string
    revision: number
    phase: 'running' | 'waiting' | 'paused' | 'blocked' | 'completed' | 'cancelled'
    reason: string | null
    reviewerAgentId: string
    deliveryAgentId: string
    deliveryTaskId: string | null
  }[]
}

/** Request a level of access to a page the requester cannot reach; the Remote carries no page title. */
export interface SpaceAccessRequestRequest {
  readonly spaceId: string
  /** What `pageId` names; a page when omitted. */
  readonly kind?: 'page' | 'session' | 'file'
  /** Id of the page, Session, or file. */
  readonly pageId: string
  readonly actorId: string
  readonly level: 'read' | 'comment' | 'write'
  readonly note?: string
}

/** One member's standing on one page, Session, or file. */
export interface SpaceAccessStateRequest {
  readonly spaceId: string
  readonly kind: 'page' | 'session' | 'file'
  /** Id of the page, Session, or file. */
  readonly pageId: string
  readonly actorId: string
}

/** Open access requests the actor may decide. */
export interface SpaceAccessRequestListRequest {
  readonly spaceId: string
  readonly actorId: string
}

/** Approve or deny one request; `level` can only lower the requested access. */
export interface SpaceAccessDecisionRequest {
  readonly requestId: string
  readonly actorId: string
  readonly decision: 'approved' | 'denied'
  readonly level?: 'read' | 'comment' | 'write'
}

/** Withdraw the actor's own open request. */
export interface SpaceAccessWithdrawRequest {
  readonly requestId: string
  readonly actorId: string
}
