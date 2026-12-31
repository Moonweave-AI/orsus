/**
 * Types for the Space screen store: Host method surface, screen state, and retained drafts.
 * @module @moonweaveai/orsus-client-ui-space/client/store-types
 */

import type { SpaceRecordRunReview } from '@moonweaveai/orsus-api-space-controller/types'
import type { DirectoryRunRefusalCopy } from './run-refusal.ts'
import type { AgentRecord, PageRecord, SpaceBindingsValue, SpaceBodyValue, SpaceCommentValue, SpaceListValue, PageRevisionSummary, PageRevisionsPage, RevisionRecord, SpacePageCreateRequest, SpacePageValue, SpaceProjectValue, SpaceProjectDownloadFrame, SpaceProjectFileValue, SpaceProjectCreateRequest, SpaceProjectRenameRequest, SpaceProjectRenamedValue, SpaceProjectTrashedValue, SpaceProjectUploadRequest, SpaceProjectPathRequest, SpaceProjectSavedValue, SpaceProjectOpenRequest, SpaceProjectOpenValue, SpaceResolvedContentReference, SpaceSnapshot, SpaceTaskSessionsValue, TaskStatus } from '@moonweaveai/orsus-api-space-controller/types'
import type { RemoteResult } from '@moonweaveai/orsus-typert-protocol'
import type { ProjectLinkRefusal } from './project-links.ts'
import type { DataContent, DataObject, DataPage, DataReference, DataResult, DataSnapshot, DataSnapshotRequest, DataTarget, DataVersion } from '@moonweaveai/orsus-data-tree/types'
import type { ProjectApplyRequest, ProjectOverview, ProjectFields, PlanApplyRequest, StructuredPlanState, TaskRelationsRequest, TaskRelations, SnapshotUpdate } from '@moonweaveai/orsus-space/types'
import type { ProjectWorkbenchState, ProjectEntry } from './project.ts'

/** Database property type names accepted by the Space snapshot. */
export type SpacePropertyType = SpaceSnapshot['databases'][number]['properties'][number]['type']

/** Immutable page context and explicit recipients retained by a comment composer. */
export interface SpaceCommentSubmission {
  readonly pageId: string
  readonly revisionId: string
  readonly parentId?: string | null
  readonly attachments?: readonly { pageId: string; revisionId: string }[]
  readonly mentionedPrincipalIds?: readonly string[]
  readonly selection?: {
    quote: string
    ranges: readonly { blockId: string; start: number; end: number }[]
  } | null
}

/** Editable Agent fields a settings form can change. */
export type AgentSettings = Pick<AgentRecord, 'name' | 'duty' | 'instructions' | 'modelId' | 'avatar' | 'toolPreset' | 'mayOwnTasks' | 'shareLevel' | 'readableScope' | 'writableScope' | 'collaboratorIds'>
/** A new Agent (no id) or a patch to an existing Agent guarded by its expected name. */
export type AgentSave = (Pick<AgentSettings, 'name' | 'duty' | 'instructions' | 'modelId' | 'avatar'>
  & Partial<Pick<AgentSettings, 'toolPreset' | 'mayOwnTasks' | 'shareLevel' | 'readableScope' | 'writableScope' | 'collaboratorIds'>> & { agentId?: never; expectedName?: never })
  | (Partial<AgentSettings> & { agentId: string; expectedName?: string })

/** Task agreement fields that one save may replace. */
export interface TaskAgreementFields {
  objective?: string
  acceptanceCriteria?: string
  priority?: number | null
  budget?: { currency: string; amount: number } | null
  collaboratorIds?: readonly string[]
  outputPageId?: string | null
  cancelReason?: string | null
  reopenReason?: string | null
  failedChecks?: readonly { code: string; message: string }[]
}

/** Space settings that one save may replace. */
export interface SpaceSettingsPatch {
  icon?: string | null
  readonly accent?: 'indigo' | 'violet' | 'teal' | 'green' | 'amber' | 'rose'
  readonly purpose?: string
  readonly boardWipLimits?: NonNullable<SpaceSnapshot['space']['settings']['boardWipLimits']>
  memberCanReadInherited?: boolean
  memberCanWriteOwn?: boolean
  orgStructureMinRole?: 'admin' | 'owner'
  agentMayStartRuns?: boolean
  residency?: string
  samlMetadataUrl?: string
  scimEndpoint?: string
  auditEnabled?: boolean
  confirm?: {
    purge: 'auto' | 'confirm'
    share: 'auto' | 'confirm'
    publish: 'auto' | 'confirm'
    crossSpace: 'auto' | 'confirm'
    edit: 'auto' | 'confirm'
    move: 'auto' | 'confirm'
    restore: 'auto' | 'confirm'
  }
}

/** Host methods this page calls. */
export interface SpaceApi {
  renameSpace: (request: { spaceId: string; title: string }) => Promise<RemoteResult<{ space: SpaceSnapshot['space'] }>>
  setArchived: (request: { spaceId: string; archived: boolean }) => Promise<RemoteResult<{ space: SpaceSnapshot['space'] }>>
  deleteSpace: (request: { spaceId: string }) => Promise<RemoteResult<{ space: SpaceSnapshot['space'] }>>
  restoreDeletedSpace: (request: { spaceId: string }) => Promise<RemoteResult<{ space: SpaceSnapshot['space'] }>>
  deletePage: (request: { pageId: string; trashOnly?: boolean }) => Promise<RemoteResult<{ deleted: boolean }>>
  dataRead?: (request: { reference: DataReference; offset: number; maxBytes: number }) => Promise<RemoteResult<DataResult<DataContent>>>
  dataQuery?: (request: { target: DataTarget; limit: number; cursor?: string }) => Promise<RemoteResult<DataResult<DataPage<DataObject>>>>
  dataHistory?: (request: { target: DataTarget; limit: number; cursor?: string }) =>
  Promise<RemoteResult<DataResult<DataPage<DataVersion>>>>
  dataResolve?: (request: { reference: DataReference }) => Promise<RemoteResult<DataResult<DataObject>>>
  dataSnapshot?: (request: DataSnapshotRequest & { spaceId: string }) => Promise<RemoteResult<DataResult<DataSnapshot>>>
  applyProject: (request: Omit<ProjectApplyRequest, 'actorId'>) => Promise<RemoteResult<{ project: ProjectOverview }>>
  applyStructuredPlan: (request: Omit<PlanApplyRequest, 'actorId'>) => Promise<RemoteResult<{ plan: StructuredPlanState }>>
  relateTask: (request: Omit<TaskRelationsRequest, 'actorId'>) => Promise<RemoteResult<{ relations: TaskRelations }>>
  listSpaces: (request: { actorId: string | null; includeArchived?: boolean }) => Promise<RemoteResult<SpaceListValue>>
  createSpace: (request: {
    title: string
    mountWorkspaceId?: string | null
  }) => Promise<RemoteResult<{ space: SpaceSnapshot['space'] }>>
  snapshot: (request: { spaceId: string; actorId?: string | null; track?: boolean }) =>
  Promise<RemoteResult<SpaceSnapshot & { readonly cursor?: string }>>
  /** Differences from a held view; absent where the Host serves whole snapshots only. */
  snapshotChanges?: (request: { spaceId: string; actorId?: string | null; since: string | null }) =>
  Promise<RemoteResult<SnapshotUpdate>>
  createPage: (request: SpacePageCreateRequest) => Promise<RemoteResult<SpacePageValue>>
  updatePage: (request: {
    actorId: string
    expectedHeadId: string
    expectedTitle?: string
    previewId?: string | null
    pageId: string
    title?: string
    parentId?: string | null
    assigneeAgentId?: string | null
    favorite?: boolean
    dueAt?: string | null
    tags?: readonly string[]
    aclMode?: PageRecord['aclMode']
    cover?: string | null
    icon?: string | null
    locked?: boolean
    fullWidth?: boolean
    smallText?: boolean
    beforePageId?: string | null
  }) => Promise<RemoteResult<{ page: (PageRecord & { id: string }) | null; previewId: string | null }>>
  saveMount: (request: {
    actorId: string
    previewId?: string | null
    pageId: string
    expectedHeadId: string
    text: string
  }) => Promise<RemoteResult<{ revision: { id: string } | null; previewId: string | null }>>
  saveText: (request: {
    actorId: string
    previewId?: string | null
    pageId: string
    expectedHeadId: string
    text: string
  }) => Promise<RemoteResult<{ revision: { id: string } | null; previewId: string | null }>>
  visitPage: (request: { pageId: string; principalId: string }) => Promise<RemoteResult<{ pageId: string }>>
  readBody: (request: { pageId: string; revisionId?: string }) => Promise<RemoteResult<SpaceBodyValue>>
  pageRevisions: (request: { pageId: string; actorId: string; beforeSequence?: number | null }) => Promise<RemoteResult<PageRevisionsPage>>
  pageRevision: (request: { pageId: string; revisionId: string; actorId: string }) =>
  Promise<RemoteResult<{ revision: RevisionRecord & { id: string } }>>
  readCommentAttachment: (request: { pageId: string; revisionId: string; actorId: string }) => Promise<RemoteResult<SpaceBodyValue>>
  uploadCommentAttachment: (request: {
    pageId: string
    actorId: string
    fileName: string
    mediaType: string
    data: string
  }) => Promise<RemoteResult<{ pageId: string; revisionId: string; title: string; mediaType: string }>>
  addComment: (request: {
    pageId: string
    revisionId: string
    anchor: string
    anchorUnit?: 'block' | 'char' | 'line' | 'cell' | 'rect' | 'page' | 'time' | 'none'
    body: string
    authorId: string
    parentId?: string | null
    attachments?: readonly { pageId: string; revisionId: string }[]
    mentionedPrincipalIds?: readonly string[]
    selection?: SpaceCommentSubmission['selection']
  }) => Promise<RemoteResult<SpaceCommentValue>>
  openAgentConversation: (request: { agentId: string; actorId: string }) => Promise<RemoteResult<{ sessionId: string }>>
  upsertAgent: (request: {
    spaceId: string
    actorId: string
    agentId?: string
    expectedName?: string
    name: string
    duty: string
    instructions: string
    modelId: string
    toolPreset: string
    mayOwnTasks: boolean
    access?: AgentRecord['access']
    avatar: AgentRecord['avatar']
    shareLevel?: AgentRecord['shareLevel']
    readableScope?: AgentRecord['readableScope']
    writableScope?: AgentRecord['writableScope']
    collaboratorIds?: readonly string[]
  }) => Promise<RemoteResult<{ agent: AgentRecord & { id: string } }>>
  transitionTask: (request: {
    pageId: string
    status: TaskStatus
    actorId: string
  }) => Promise<RemoteResult<{ page: PageRecord & { id: string } }>>
  putBlob: (request: { mediaType: string; data: string }) => Promise<RemoteResult<{ blobId: string }>>
  bindings: (request: { actorId: string }) => Promise<RemoteResult<SpaceBindingsValue>>
  project: (request: { spaceId: string; actorId: string }) => Promise<RemoteResult<SpaceProjectValue>>
  browseProject: (request: {
    spaceId: string
    mountId: string | null
    relativePath: string
    actorId: string
  }) => Promise<RemoteResult<{ relativePath: string; entries: readonly ProjectEntry[]; truncated: boolean }>>
  readProject: (request: {
    spaceId: string
    mountId: string | null
    relativePath: string
    actorId: string
  }) => Promise<RemoteResult<SpaceProjectFileValue>>
  openProjectPath: (request: SpaceProjectOpenRequest, signal: AbortSignal) => Promise<RemoteResult<SpaceProjectOpenValue>>
  downloadProject?: (request: {
    spaceId: string
    mountId: string | null
    relativePath: string
    actorId: string
    expectedDigest: string
  }, signal: AbortSignal) => AsyncIterable<SpaceProjectDownloadFrame>
  createProjectFile: (request: SpaceProjectCreateRequest) => Promise<RemoteResult<SpaceProjectSavedValue>>
  renameProjectPath: (request: SpaceProjectRenameRequest) => Promise<RemoteResult<SpaceProjectRenamedValue>>
  deleteProjectPath: (request: SpaceProjectPathRequest) => Promise<RemoteResult<SpaceProjectTrashedValue>>
  uploadProjectFile: (request: SpaceProjectUploadRequest) => Promise<RemoteResult<SpaceProjectSavedValue>>
  saveProject: (request: {
    spaceId: string
    mountId: string | null
    relativePath: string
    actorId: string
    expectedDigest: string
    text: string
  }) => Promise<RemoteResult<{ digest: string; byteSize: number }>>
  adopt: (request: {
    actorId: string
    spaceId: string
    relativePath: string
    title: string
  }) => Promise<RemoteResult<SpacePageValue>>
  blob: (request: { blobId: string }) => Promise<RemoteResult<{ mediaType: string; data: string } | null>>
  trashPage: (request: { pageId: string }) => Promise<RemoteResult<{ page: PageRecord & { id: string } }>>
  untrashPage: (request: { pageId: string }) => Promise<RemoteResult<{ page: PageRecord & { id: string } }>>
  duplicatePage: (request: { pageId: string }) => Promise<RemoteResult<SpacePageValue>>
  search: (request: {
    spaceId: string
    query: string
    actorId?: string | null
    createdBy?: string | null
    parentId?: string | null
    since?: string | null
  }) => Promise<
    RemoteResult<{ hits: { readonly pageId: string; readonly title: string; readonly inTitle: boolean }[] }>
  >
  restore: (request: {
    pageId: string
    revisionId: string
    actorId: string
    expectedHeadId: string
    previewId?: string | null
  }) => Promise<RemoteResult<{ revision: { id: string } | null; previewId: string | null }>>
  grant: (request: {
    pageId: string
    agentId: string
    level: 'view' | 'edit'
  }) => Promise<RemoteResult<{ granted: true }>>
  revoke: (request: { pageId: string; agentId: string }) => Promise<RemoteResult<{ revoked: boolean }>>
  inviteMember: (request: {
    spaceId: string
    actorId: string | null
    name: string
    role: 'owner' | 'admin' | 'member' | 'guest'
    password: string
    email?: string
  }) => Promise<
    RemoteResult<{
      member: { principalId: string; name: string; role: 'owner' | 'admin' | 'member' | 'guest' }
    }>
  >
  verifyInvitation: (request: { spaceId: string; email: string; password: string }) => Promise<RemoteResult<{ verified: true }>>
  login: (request: {
    spaceId: string
    name: string
    password: string
    replacement?: string
  }) => Promise<
    RemoteResult<{
      token: string
      principalId: string
      role: 'owner' | 'admin' | 'member' | 'guest'
      name: string
    }>
  >
  whoami: (request: {
    token: string
  }) => Promise<
    RemoteResult<{
      member: { principalId: string; name: string; role: 'owner' | 'admin' | 'member' | 'guest' } | null
    }>
  >
  taskSessions: (request: { agentId: string; actorId: string; forExecution?: boolean }) => Promise<RemoteResult<SpaceTaskSessionsValue>>
  prepareRecordRun: (request: {
    executionRootPageId?: string | null
    instruction: string
    inputPageIds: readonly string[]
    sessionId: string | null
    command?: { mountId: string; command: string }
    pageId: string
    actorId: string
    expectedHeadId: string
    previewId: string | null
    pinRanges?: readonly {
      pageId: string
      start: number
      end: number
      unit: string
      blockId?: string
      expectedRevisionId?: string
    }[]
  }) => Promise<RemoteResult<{ previewId: string | null; review: SpaceExecutionReview }>>
  startRun: (request: {
    taskPageId: string
    ownerPrincipalId: string
    readablePageIds: readonly string[]
    toolPreset: string
    pinRanges?: readonly {
      pageId: string
      start: number
      end: number
      unit: string
      blockId?: string
      expectedRevisionId?: string
    }[]
  }) => Promise<RemoteResult<{ run: { id: string; phase: string } }>>
  submitRun: (request: { runId: string }) => Promise<RemoteResult<{ run: { id: string; phase: string } }>>
  acceptRun: (request: {
    runId: string
    acceptedBy: string
    basis: string
  }) => Promise<RemoteResult<{ acceptance: { basis: string } }>>
  defineDatabase: (request: {
    actorId: string
    pageId: string
    properties: readonly {
      name: string
      type: 'text' | 'number' | 'select' | 'date' | 'person' | 'checkbox'
    }[]
  }) => Promise<
    RemoteResult<{
      database: { properties: readonly { id: string; name: string; type: string }[] }
      view: { id: string }
    }>
  >
  submitForm: (request: {
    databasePageId: string
    title: string
    values: readonly { propertyId: string; text: string }[]
    actorId: string | null
  }) => Promise<RemoteResult<{ page: { id: string } }>>
  cite: (request: {
    spaceId: string
    sessionId: string | null
    command?: { mountId: string; command: string }
    pageId: string | null
    revisionId: string | null
    relativePath: string | null
    purpose: 'read' | 'search-hit' | 'input' | 'output-check'
    includedInPrompt: boolean
    range?: { start: number; end: number; unit: string } | null
  }) => Promise<RemoteResult<{ citation: { id: string } }>>
  resolveConflict: (request: {
    conflictId: string
    choice: 'keep' | 'append' | 'copy'
    authorId: string
  }) => Promise<RemoteResult<{ pageId: string | null }>>
  setProperty: (request: {
    previewId?: string | null
    actorId: string
    expectedText: string | null
    pageId: string
    propertyId: string
    text: string
  }) => Promise<RemoteResult<{ stored: boolean; previewId: string | null }>>
  executePropertyButton: (request: {
    pageId: string
    propertyId: string
    actorId: string
  }) => Promise<RemoteResult<{ queued: true }>>
  assignTask: (request: {
    pageId: string
    assigneePrincipalId: string | null
    expectedRevision: number
    expectedHeadId: string
    previewId?: string | null
  }) => Promise<RemoteResult<{ revision: number | null; previewId: string | null }>>
  saveTask: (request: {
    pageId: string
    expectedRevision: number
  } & TaskAgreementFields) => Promise<RemoteResult<{ objective: string; revision: number }>>
  editBlocks: (request: {
    previewId?: string | null
    pageId: string
    expectedHeadId: string
    blocks: readonly SpaceBlock[]
    authorId: string
  }) => Promise<RemoteResult<{ revisionId: string | null; previewId: string | null }>>
  sweepTrash: (request: { spaceId: string; now: string; all?: boolean }) => Promise<RemoteResult<{ purged: number }>>
  attachMount: (request: {
    spaceId: string
    directoryWorkspaceId: string
    label: string | null
  }) => Promise<RemoteResult<{ mount: { id: string; writerHost: string } }>>
  detachMount: (request: { mountId: string }) => Promise<RemoteResult<{ mountId: string }>>
  updateSettings: (request: {
    spaceId: string
    expectedRevision: number
  } & SpaceSettingsPatch) => Promise<RemoteResult<{ revision: number }>>
  removeMember: (request: {
    spaceId: string
    actorId: string
    principalId: string
  }) => Promise<RemoteResult<{ principalId: string }>>
  setRole: (request: {
    spaceId: string
    actorId: string
    principalId: string
    role: 'owner' | 'admin' | 'member' | 'guest'
  }) => Promise<RemoteResult<{ principalId: string }>>
  setCursor: (request: {
    spaceId: string
    principalId: string
    pageId: string
    unit: string
    anchor: string
  }) => Promise<RemoteResult<{ stored: true }>>
  addTrigger: (request: {
    authorizedBy: string
    spaceId: string
    databasePageId: string
    propertyId: string
    agentId: string
  }) => Promise<RemoteResult<{ triggerId: string }>>
  savePropertyDefinition: (request: {
    previewId?: string | null
    pageId: string
    scope: 'page' | 'database'
    propertyId?: string
    icon?: string | null
    name: string
    type: SpacePropertyType
    actorId: string
    expectedRevision: number
  }) => Promise<RemoteResult<{ propertyId: string | null; revision: number | null; previewId: string | null }>>
  removePropertyDefinition: (request: {
    previewId?: string | null
    pageId: string
    scope: 'page' | 'database'
    propertyId: string
    actorId: string
    expectedRevision: number
  }) => Promise<RemoteResult<{ revision: number | null; previewId: string | null }>>
  watchMount: (request: { spaceId: string }) => Promise<RemoteResult<{ changed: number }>>
  syncExternal: (request: {
    pageId: string
    expectedHeadId: string
  }) => Promise<RemoteResult<{ revisionId: string | null }>>
  savePlan: (request: {
    taskPageId: string
    items: readonly {
      title: string
      weight: number
      countable: boolean
      parentIndex: number | null
      orderKey: string
    }[]
    dependsOn: readonly string[]
  }) => Promise<RemoteResult<{ planRevision: number }>>
  acceptPlanItem: (request: { itemId: string; acceptedBy: string }) => Promise<RemoteResult<{ itemId: string }>>
  dropPlanItem: (request: { itemId: string }) => Promise<RemoteResult<{ itemId: string }>>
  cancelTask: (request: {
    pageId: string
    reason: string
    actorId: string
  }) => Promise<RemoteResult<{ pageId: string }>>
  reopenTask: (request: { pageId: string; reason: string }) => Promise<RemoteResult<{ pageId: string }>>
  setAudience: (request: {
    pageId: string
    audience: 'space' | 'private' | 'team'
    actorId: string | null
  }) => Promise<RemoteResult<{ stored: true }>>
  editComment: (request: {
    commentId: string
    body: string
    actorId: string
    expectedBody: string
  }) => Promise<RemoteResult<{ commentId: string }>>
  resolveComment: (request: { commentId: string; resolved: boolean; actorId: string }) => Promise<RemoteResult<{ commentId: string }>>
  deleteComment: (request: { commentId: string; actorId: string }) => Promise<RemoteResult<{ commentId: string }>>
  setBlockColor: (request: {
    pageId: string
    blockId: string
    color: string
    backgroundColor?: string
  }) => Promise<RemoteResult<{ stored: true }>>
  markNotices: (request: { spaceId: string; archived: boolean; actorId: string }) => Promise<RemoteResult<{ count: number }>>
  setDisplayName: (request: {
    spaceId: string
    principalId: string
    displayName: string
  }) => Promise<RemoteResult<{ stored: true }>>
  resetPassword: (request: {
    spaceId: string
    actorId: string
    principalId: string
    password: string
  }) => Promise<RemoteResult<{ stored: true }>>
  acquireLease: (request: { spaceId: string }) => Promise<RemoteResult<{ expiresAt: string }>>
  setDirty: (request: { pageId: string; dirty: boolean }) => Promise<RemoteResult<{ dirty: boolean }>>
  saveView: (request: {
    actorId: string
    viewId?: string
    spaceId: string
    databasePageId: string
    name: string
    kind: string
    filterPropertyId: string | null
    filterEquals: string | null
    sortPropertyId: string | null
    sortDirection?: 'asc' | 'desc'
    groupPropertyId?: string | null
    showAssignee?: boolean
    titleName?: string | null
    titleIcon?: string | null
    chartType?: 'bar' | 'line' | 'donut'
    chartPropertyId?: string | null
  }) => Promise<RemoteResult<{ view: { id: string } }>>
  deleteView: (request: { databasePageId: string; viewId: string; actorId: string }) => Promise<RemoteResult<{ deleted: boolean }>>
  rejectPreview: (request: {
    spaceId: string
    previewId: string
    actorId: string
  }) => Promise<RemoteResult<{ previewId: string }>>
  sharePage: (request: {
    pageId: string
    granteePrincipalId: string
    level: 'interact' | 'edit' | 'full'
    expiresAt: string | null
    pinRevisionId: string | null
    actorId: string
    previewId: string | null
  }) => Promise<RemoteResult<{ previewId: string | null }>>
  uploadPage: (request: {
    spaceId: string
    parentId: string | null
    fileName: string
    mediaType: string
    data: string
    actorId: string | null
  }) => Promise<RemoteResult<{ pageId: string }>>
  convertPage: (request: {
    previewId?: string | null
    pageId: string
    expectedHeadId: string
    mediaType: string
    actorId: string
  }) => Promise<RemoteResult<{ revisionId: string | null; previewId: string | null }>>
  uncite: (request: { referenceId: string; actorId: string }) => Promise<RemoteResult<{ removed: boolean }>>
  crossSpaceCopy: (request: {
    pageId: string
    targetSpaceId: string
    parentId: string | null
    actorId: string
    previewId: string | null
  }) => Promise<RemoteResult<{ previewId: string | null; pageId: string | null }>>
  deleteOriginal: (request: {
    pageId: string
    actorId: string
    previewId: string | null
  }) => Promise<RemoteResult<{ previewId: string | null }>>
  bindWorkSet: (request: {
    executionRootPageId?: string | null
    actorId: string
    spaceId: string
    agentId: string
    readablePageIds: readonly string[]
    writablePageIds: readonly string[]
    searchRootIds: readonly string[]
    includeChildren: boolean
    followReferences: boolean
    toolPreset: string
    maxTokens: number | null
    instruction: string | null
  }) => Promise<RemoteResult<{ workSetId: string }>>
  batch: (request: {
    spaceId: string
    actorId: string
    ops: readonly {
      kind: 'trash' | 'uncite' | 'convert'
      pageId: string
      referenceId?: string
      mediaType?: string
    }[]
  }) => Promise<
    RemoteResult<{
      status: 'succeeded' | 'partial' | 'failed'
      items: { targetId: string; status: 'succeeded' | 'failed'; message: string }[]
    }>
  >
  spawnAgent: (request: {
    parentAgentId: string
    name: string
    duty: string
  }) => Promise<RemoteResult<{ agentId: string }>>
  sendAgentMessage: (request: {
    fromAgentId: string
    toAgentId: string
    text: string
  }) => Promise<RemoteResult<{ delivered: boolean }>>
  syncDirectory: (request: { spaceId: string }) => Promise<RemoteResult<{ count: number }>>
}

/** One prose block the page editor can store. */
export type SpaceBlock = import('@moonweaveai/orsus-space/types').StructuredProseBlock

/** Unsaved document content retained across navigation and remote refreshes. */
export interface SpaceDocumentDraft {
  readonly text: string
  readonly blocks: readonly SpaceBlock[]
  readonly baseRevisionId: string
  readonly status: 'saving' | 'error' | 'confirmation'
  readonly error: string | null
}

/** Unsaved member fields remain available to their original person after navigation. */
export interface SpaceMemberDraft {
  readonly changes: Partial<Pick<AgentSettings, 'name' | 'duty' | 'instructions' | 'modelId' | 'avatar'
    | 'toolPreset' | 'readableScope' | 'writableScope' | 'collaboratorIds'> & { readablePageIds: string[]; writablePageIds: string[] }>
  readonly expectedName: string
  readonly responsibility: string
  readonly pending: number
  readonly error: string | null
}

/** Which main region is open. */
export type SpaceView = 'page' | 'board' | 'table' | 'calendar'

/** A title draft retains the original title for concurrent-edit detection. */
export interface SpaceTitleDraft {
  readonly title: string
  readonly expectedTitle: string
  readonly status: 'editing' | 'saving' | 'error'
  readonly error: string | null
}

/** Task agreement fields a draft can submit, excluding page identity and revision guard. */
export type AgreementPatch = Omit<Parameters<SpaceApi['saveTask']>[0], 'pageId' | 'expectedRevision'>

/** Unsaved fields retain their original values so unrelated saves can advance the revision safely. */
export interface SpaceAgreementDraft {
  readonly request: Parameters<SpaceApi['saveTask']>[0]
  readonly expectedValues: AgreementPatch
  /** Last submitted values whose acknowledgment was not received. */
  readonly unacknowledged: AgreementPatch | undefined
  readonly status: 'saving' | 'error'
  readonly issue: 'conflict' | 'transport' | null
  readonly error: string | null
}

/** Exact host-prepared record and responsible agent shown before execution. */
export interface SpaceExecutionReview {
  executionRoot: { pageId: string; title: string } | null
  readonly title: string
  readonly agentId: string
  readonly agentName: string
  readonly instruction: string
  readonly sessionId: string | null
  readonly command: { mountId: string; command: string } | null
  readonly inputs: readonly { pageId: string; revisionId: string; title: string; mediaType: string }[]
  /** Present for a directory agent: the only pages its run can reach. */
  readonly pageAccess?: SpaceRecordRunReview['pageAccess']
}

/** Loaded historical metadata and only the bodies explicitly opened by the current person. */
export interface SpaceRevisionHistory {
  readonly pageId: string
  readonly actorId: string
  readonly items: readonly PageRevisionSummary[]
  readonly nextBeforeSequence: number | null
  readonly loading: boolean
  readonly error: string | null
  readonly details: Readonly<Record<string, {
    readonly loading: boolean
    readonly revision: (RevisionRecord & { id: string }) | null
    readonly error: string | null
  }>>
}

/** Retained navigation and collaboration focus for one person in one space. */
export interface TeamWorkbenchSelection {
  readonly projectCreationRequest?: number | null
  readonly taskCreationRequest?: { readonly id: number; readonly title: string } | null
  readonly mode: 'projects' | 'tasks'
  readonly projectId: string | null
  /** Task shown as a full Work page; side previews do not set it. */
  readonly taskId: string | null
  /** Whether the task trash is the open Work page. */
  readonly trash?: boolean
  /** The latest trashed task whose restoration is still offered. */
  readonly trashedTaskNotice?: { readonly id: string; readonly title: string } | null
  readonly taskProjectFilterId: string | null
  readonly projectQuery: string
  readonly taskQuery: string
  readonly showArchived?: boolean
  readonly pinnedProjectIds: readonly string[]
  readonly aiBinding: { readonly mode: 'follow' } | { readonly mode: 'pinned'; readonly type: 'project' | 'task'; readonly id: string }
}

/** Pending project fields retain their displayed revision and retry identity through navigation. */
export interface TeamProjectDraft {
  readonly expectedRevision: number
  readonly fields: ProjectFields
  readonly status: 'editing' | 'saving' | 'error'
  readonly error: string | null
  /** Set when the failure is a refused team or objective link, shown with localized copy instead of `error`. */
  readonly linkRefusal?: ProjectLinkRefusal | undefined
  readonly submitted?: { readonly requestId: string; readonly fields: ProjectFields }
}

/** Immutable screen state. */
export interface SpaceScreen {
  readonly teamWorkbenches?: Readonly<Record<string, TeamWorkbenchSelection>>
  readonly teamProjectDrafts?: Readonly<Record<string, TeamProjectDraft>>
  /** The latest project command refused a new team or objective link. */
  readonly projectLinkRefusal?: ProjectLinkRefusal | undefined
  /** Cross-space permission changes and reconnects invalidate resolved source previews. */
  readonly referenceAccessVersion: number
  /** Changes to existing access rights revoke protected member views. */
  readonly memberAccessVersion: number
  readonly revisionHistory?: SpaceRevisionHistory | null
  readonly contentReference?: SpaceResolvedContentReference | null
  readonly contentNavigation?: { readonly serial: number; readonly destination: 'page' | 'reference' | import('./navigation.ts').SpaceDestination | 'project-management' } | null
  readonly projectWorkspaces?: Readonly<Record<string, ProjectWorkbenchState>>
  /** Transient file-action feedback survives closing its project view, scoped to the initiating person. */
  readonly projectFileNotice?: {
    readonly seq: number
    readonly spaceId: string
    readonly actorId: string
    readonly name: string
    readonly kind: 'opened' | 'revealed' | 'unavailable' | 'changed' | 'denied' | 'failed' } | null

  readonly executionIssue?: 'sourceChanged' | DirectoryRunRefusalCopy | undefined
  readonly executionSelection: {
    text: string
    start: number
    end: number
    unit: string
    blockId?: string
    allowWrite?: boolean
    ranges?: readonly { blockId: string; start: number; end: number }[]
  } | null
  readonly executionPageId: string | null
  readonly executionCreatedPageId: string | null
  readonly memberDrafts: Readonly<Record<string, SpaceMemberDraft>>
  readonly titleDrafts: Readonly<Record<string, SpaceTitleDraft>>
  readonly agreementDrafts: Readonly<Record<string, SpaceAgreementDraft>>
  readonly cellDrafts: Readonly<Record<string, Readonly<Record<string, { readonly text: string; readonly expectedText: string | null }>>>>
  readonly documentDrafts: Readonly<Record<string, SpaceDocumentDraft>>
  readonly status: 'loading' | 'ready' | 'error'
  readonly error: string | null
  readonly spaces: SpaceListValue['spaces']
  readonly spaceId: string | null
  readonly snapshot: SpaceSnapshot | null
  readonly pageId: string | null
  readonly body: SpaceBodyValue | null
  readonly selectedViewId: string | null
  readonly view: SpaceView
  /** The last list of Spaces held none that can be opened; a later failed action keeps this answer. */
  readonly noneOpen?: boolean
  /** The Host withholds the selected Space until its member signs in. */
  readonly signInNeeded?: boolean
  /** Read access changed or was refused, and no snapshot has been loaded under it since. */
  readonly accessStale?: boolean
  /** Another surface manages members, so the Space member entry is hidden. */
  readonly membersRelocated?: boolean
  /** Selected main-area surface; absent until a navigation, which reads as the open page. */
  readonly surface?: import('./navigation.ts').SpaceSurface
  readonly project: SpaceProjectValue['paths']
  readonly bindings: SpaceBindingsValue['bindings']
  readonly managedSessionIds: readonly string[]
  readonly executionSessionIds?: readonly string[]
  /** Active mounted Workspace IDs per visible active Space. */
  readonly spaceWorkspaces?: Readonly<Record<string, readonly string[]>>
  /** Bound Session IDs per visible active Space. */
  readonly spaceSessions?: Readonly<Record<string, readonly string[]>>
  readonly bindingsReady: boolean
  readonly bindingsError: string | null
  readonly resources: Readonly<Record<string, string>>
  readonly avatars: Readonly<Record<string, string>>
  /** Page ids matching the current search. Null means the tree is unfiltered. */
  readonly hits: readonly string[] | null
  readonly actorId: string | null
  readonly memberName: string | null
  /** Whether a Host local-owner or platform-account binding is attached to this client. */
  readonly localOwnerAttached?: boolean
  /** Verified principal bound by the Host for the selected Space while `actorId === null`, or `null` when unbound. */
  readonly localOwnerPrincipalId?: string | null
  readonly confirmation: {
    kind: 'share' | 'copy' | 'delete' | 'edit' | 'move' | 'restore' | 'run'
    previewId: string
    targetId: string
    level: 'interact' | 'edit' | 'full'
    pinRevisionId: string | null
    expiresAt: string | null
    review?: SpaceExecutionReview
    pending?: boolean
    error?: string
    issue?: 'unsaved' | DirectoryRunRefusalCopy
  } | null
}
