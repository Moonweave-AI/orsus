import { projectScope, projectTabKey, type ProjectWorkbenchState, type ProjectDirectoryState, type ProjectEntry, type ProjectTab } from './project.ts'
/**
 * Browser state for one product space. Every read and write goes through the host Remote.
 * @module @moonweaveai/dsh-client-ui-space/client/store
 */

import type {
  AgentRecord,
  PageRecord,
  SpaceBindingsValue,
  SpaceBodyValue,
  SpaceCommentValue,
  SpaceListValue,
  PageRevisionSummary,
  PageRevisionsPage,
  RevisionRecord,
  SpacePageValue,
  SpaceProjectValue,
  SpaceProjectDownloadFrame,
  SpaceProjectFileValue,
  SpaceProjectOpenRequest,
  SpaceProjectOpenValue,
  SpaceResolvedContentReference,
  SpaceSnapshot,
  TaskStatus,
} from '@moonweaveai/dsh-api-space-controller/types'
import { randomUUID } from '@moonweaveai/dsh-util-crypto'
import type { RemoteResult } from '@moonweaveai/dsh-typert-protocol'
import type { DataChangeReceipt, DataChangeRequest, DataContent, DataObject, DataPage, DataReference, DataResult, DataSnapshot, DataSnapshotRequest, DataTarget, DataVersion } from '@moonweaveai/dsh-data-tree/types'
import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex } from '@noble/hashes/utils.js'
import type { ProjectApplyRequest, ProjectOverview, ProjectFields, PlanApplyRequest, StructuredPlanState, TaskRelationsRequest, TaskRelations } from '@moonweaveai/dsh-space/types'
import { contentReferenceAccessChanged } from './reference-access.ts'

type SpacePropertyType = SpaceSnapshot['databases'][number]['properties'][number]['type']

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

type AgentSettings = Pick<AgentRecord, 'name' | 'duty' | 'instructions' | 'modelId' | 'avatar' | 'toolPreset' | 'mayOwnTasks' | 'shareLevel' | 'readableScope' | 'writableScope' | 'collaboratorIds'>
type AgentSave = (Pick<AgentSettings, 'name' | 'duty' | 'instructions' | 'modelId' | 'avatar'>
  & Partial<Pick<AgentSettings, 'toolPreset' | 'mayOwnTasks' | 'shareLevel' | 'readableScope' | 'writableScope' | 'collaboratorIds'>> & { agentId?: never; expectedName?: never })
  | (Partial<AgentSettings> & { agentId: string; expectedName?: string })

/** Host methods this page calls. */
export interface SpaceApi {
  dataRead?(request: { reference: DataReference; offset: number; maxBytes: number }): Promise<RemoteResult<DataResult<DataContent>>>
  dataApply?(request: DataChangeRequest & { spaceId: string }): Promise<RemoteResult<DataResult<DataChangeReceipt>>>
  dataQuery?(request: { target: DataTarget; limit: number; cursor?: string }): Promise<RemoteResult<DataResult<DataPage<DataObject>>>>
  dataHistory?(request: { target: DataTarget; limit: number; cursor?: string }): Promise<RemoteResult<DataResult<DataPage<DataVersion>>>>
  dataResolve?(request: { reference: DataReference }): Promise<RemoteResult<DataResult<DataObject>>>
  dataSnapshot?(request: DataSnapshotRequest & { spaceId: string }): Promise<RemoteResult<DataResult<DataSnapshot>>>
  applyProject(request: Omit<ProjectApplyRequest, 'actorId'>): Promise<RemoteResult<{ project: ProjectOverview }>>
  applyStructuredPlan(request: Omit<PlanApplyRequest, 'actorId'>): Promise<RemoteResult<{ plan: StructuredPlanState }>>
  relateTask(request: Omit<TaskRelationsRequest, 'actorId'>): Promise<RemoteResult<{ relations: TaskRelations }>>
  listSpaces(request: { actorId: string | null }): Promise<RemoteResult<SpaceListValue>>
  createSpace(request: {
    title: string
    mountWorkspaceId?: string | null
  }): Promise<RemoteResult<{ space: SpaceSnapshot['space'] }>>
  snapshot(request: { spaceId: string; actorId?: string | null }): Promise<RemoteResult<SpaceSnapshot>>
  createPage(request: {
    spaceId: string
    title: string
    kind: 'content' | 'task' | 'organization'
    bodyKind: PageRecord['bodyKind']
    mediaType: string
    text?: string | null
    externalUri?: string | null
    parentId?: string | null
    organizationRole?: 'project' | 'wiki' | 'database' | 'collection'
    actorId?: string
    assigneeAgentId?: string
    taskAgreement?: { requestId: string; objective: string; acceptanceCriteria: string; outputPageId?: string | null }
    requestId?: string
    databaseDefinition?: {
      requestId: string
      properties: readonly { name: string; type: 'text' | 'number' | 'select' | 'date' | 'person' | 'checkbox' }[]
      viewName: string
    }
  }): Promise<RemoteResult<SpacePageValue>>
  updatePage(request: {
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
  }): Promise<RemoteResult<{ page: (PageRecord & { id: string }) | null; previewId: string | null }>>
  saveMount(request: {
    actorId: string
    previewId?: string | null
    pageId: string
    expectedHeadId: string
    text: string
  }): Promise<RemoteResult<{ revision: { id: string } | null; previewId: string | null }>>
  saveText(request: {
    actorId: string
    previewId?: string | null
    pageId: string
    expectedHeadId: string
    text: string
  }): Promise<RemoteResult<{ revision: { id: string } | null; previewId: string | null }>>
  visitPage(request: { pageId: string; principalId: string }): Promise<RemoteResult<{ pageId: string }>>
  readBody(request: { pageId: string; revisionId?: string }): Promise<RemoteResult<SpaceBodyValue>>
  pageRevisions(request: { pageId: string; actorId: string; beforeSequence?: number | null }): Promise<RemoteResult<PageRevisionsPage>>
  pageRevision(request: { pageId: string; revisionId: string; actorId: string }):
  Promise<RemoteResult<{ revision: RevisionRecord & { id: string } }>>
  readCommentAttachment(request: { pageId: string; revisionId: string; actorId: string }): Promise<RemoteResult<SpaceBodyValue>>
  uploadCommentAttachment(request: {
    pageId: string
    actorId: string
    fileName: string
    mediaType: string
    data: string
  }): Promise<RemoteResult<{ pageId: string; revisionId: string; title: string; mediaType: string }>>
  addComment(request: {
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
  }): Promise<RemoteResult<SpaceCommentValue>>
  openAgentConversation(request: { agentId: string; actorId: string }): Promise<RemoteResult<{ sessionId: string }>>
  upsertAgent(request: {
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
  }): Promise<RemoteResult<{ agent: AgentRecord & { id: string } }>>
  transitionTask(request: {
    pageId: string
    status: TaskStatus
    actorId: string
  }): Promise<RemoteResult<{ page: PageRecord & { id: string } }>>
  putBlob(request: { mediaType: string; data: string }): Promise<RemoteResult<{ blobId: string }>>
  bindings(request: { actorId: string }): Promise<RemoteResult<SpaceBindingsValue>>
  project(request: { spaceId: string; actorId: string }): Promise<RemoteResult<SpaceProjectValue>>
  browseProject(request: {
    spaceId: string
    mountId: string | null
    relativePath: string
    actorId: string
  }): Promise<RemoteResult<{ relativePath: string; entries: readonly ProjectEntry[]; truncated: boolean }>>
  readProject(request: {
    spaceId: string
    mountId: string | null
    relativePath: string
    actorId: string
  }): Promise<RemoteResult<SpaceProjectFileValue>>
  openProjectPath(request: SpaceProjectOpenRequest, signal: AbortSignal): Promise<RemoteResult<SpaceProjectOpenValue>>
  downloadProject?(request: {
    spaceId: string
    mountId: string | null
    relativePath: string
    actorId: string
    expectedDigest: string
  }, signal: AbortSignal): AsyncIterable<SpaceProjectDownloadFrame>
  saveProject(request: {
    spaceId: string
    mountId: string | null
    relativePath: string
    actorId: string
    expectedDigest: string
    text: string
  }): Promise<RemoteResult<{ digest: string; byteSize: number }>>
  adopt(request: {
    actorId: string
    spaceId: string
    relativePath: string
    title: string
  }): Promise<RemoteResult<SpacePageValue>>
  blob(request: { blobId: string }): Promise<RemoteResult<{ mediaType: string; data: string } | null>>
  trashPage(request: { pageId: string }): Promise<RemoteResult<{ page: PageRecord & { id: string } }>>
  untrashPage(request: { pageId: string }): Promise<RemoteResult<{ page: PageRecord & { id: string } }>>
  duplicatePage(request: { pageId: string }): Promise<RemoteResult<SpacePageValue>>
  setArchived(request: {
    spaceId: string
    archived: boolean
  }): Promise<RemoteResult<{ space: SpaceSnapshot['space'] }>>
  search(request: {
    spaceId: string
    query: string
    actorId?: string | null
    createdBy?: string | null
    parentId?: string | null
    since?: string | null
  }): Promise<
    RemoteResult<{ hits: { readonly pageId: string; readonly title: string; readonly inTitle: boolean }[] }>
  >
  restore(request: {
    pageId: string
    revisionId: string
    actorId: string
    expectedHeadId: string
    previewId?: string | null
  }): Promise<RemoteResult<{ revision: { id: string } | null; previewId: string | null }>>
  grant(request: {
    pageId: string
    agentId: string
    level: 'view' | 'edit'
  }): Promise<RemoteResult<{ granted: true }>>
  revoke(request: { pageId: string; agentId: string }): Promise<RemoteResult<{ revoked: boolean }>>
  inviteMember(request: {
    spaceId: string
    actorId: string | null
    name: string
    role: 'owner' | 'admin' | 'member' | 'guest'
    password: string
  }): Promise<
    RemoteResult<{
      member: { principalId: string; name: string; role: 'owner' | 'admin' | 'member' | 'guest' }
    }>
  >
  login(request: {
    spaceId: string
    name: string
    password: string
  }): Promise<
    RemoteResult<{
      token: string
      principalId: string
      role: 'owner' | 'admin' | 'member' | 'guest'
      name: string
    }>
  >
  whoami(request: {
    token: string
  }): Promise<
    RemoteResult<{
      member: { principalId: string; name: string; role: 'owner' | 'admin' | 'member' | 'guest' } | null
    }>
  >
  taskSessions(request: { agentId: string; actorId: string }): Promise<RemoteResult<{
    sessions: readonly { sessionId: string; title: string; updatedAt: number; activeRunId: string | null; running: boolean }[]
  }>>
  prepareRecordRun(request: {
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
  }): Promise<RemoteResult<{ previewId: string | null; review: SpaceExecutionReview }>>
  startRun(request: {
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
  }): Promise<RemoteResult<{ run: { id: string; phase: string } }>>
  submitRun(request: { runId: string }): Promise<RemoteResult<{ run: { id: string; phase: string } }>>
  acceptRun(request: {
    runId: string
    acceptedBy: string
    basis: string
  }): Promise<RemoteResult<{ acceptance: { basis: string } }>>
  defineDatabase(request: {
    actorId: string
    pageId: string
    properties: readonly {
      name: string
      type: 'text' | 'number' | 'select' | 'date' | 'person' | 'checkbox'
    }[]
  }): Promise<
    RemoteResult<{
      database: { properties: readonly { id: string; name: string; type: string }[] }
      view: { id: string }
    }>
  >
  submitForm(request: {
    databasePageId: string
    title: string
    values: readonly { propertyId: string; text: string }[]
    actorId: string | null
  }): Promise<RemoteResult<{ page: { id: string } }>>
  cite(request: {
    spaceId: string
    sessionId: string | null
    command?: { mountId: string; command: string }
    pageId: string | null
    revisionId: string | null
    relativePath: string | null
    purpose: 'read' | 'search-hit' | 'input' | 'output-check'
    includedInPrompt: boolean
    range?: { start: number; end: number; unit: string } | null
  }): Promise<RemoteResult<{ citation: { id: string } }>>
  resolveConflict(request: {
    conflictId: string
    choice: 'keep' | 'append' | 'copy'
    authorId: string
  }): Promise<RemoteResult<{ pageId: string | null }>>
  setProperty(request: {
    previewId?: string | null
    actorId: string
    expectedText: string | null
    pageId: string
    propertyId: string
    text: string
  }): Promise<RemoteResult<{ stored: boolean; previewId: string | null }>>
  executePropertyButton(request: {
    pageId: string
    propertyId: string
    actorId: string
  }): Promise<RemoteResult<{ queued: true }>>
  saveTask(request: {
    pageId: string
    expectedRevision: number
    objective?: string
    acceptanceCriteria?: string
    priority?: number | null
    budget?: { currency: string; amount: number } | null
    collaboratorIds?: readonly string[]
    outputPageId?: string | null
    cancelReason?: string | null
    reopenReason?: string | null
    failedChecks?: readonly { code: string; message: string }[]
  }): Promise<RemoteResult<{ objective: string; revision: number }>>
  editBlocks(request: {
    previewId?: string | null
    pageId: string
    expectedHeadId: string
    blocks: readonly SpaceBlock[]
    authorId: string
  }): Promise<RemoteResult<{ revisionId: string | null; previewId: string | null }>>
  sweepTrash(request: { spaceId: string; now: string }): Promise<RemoteResult<{ purged: number }>>
  attachMount(request: {
    spaceId: string
    directoryWorkspaceId: string
    label: string | null
  }): Promise<RemoteResult<{ mount: { id: string; writerHost: string } }>>
  detachMount(request: { mountId: string }): Promise<RemoteResult<{ mountId: string }>>
  updateSettings(request: {
    spaceId: string
    expectedRevision: number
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
  }): Promise<RemoteResult<{ revision: number }>>
  removeMember(request: {
    spaceId: string
    actorId: string
    principalId: string
  }): Promise<RemoteResult<{ principalId: string }>>
  setRole(request: {
    spaceId: string
    actorId: string
    principalId: string
    role: 'owner' | 'admin' | 'member' | 'guest'
  }): Promise<RemoteResult<{ principalId: string }>>
  setCursor(request: {
    spaceId: string
    principalId: string
    pageId: string
    unit: string
    anchor: string
  }): Promise<RemoteResult<{ stored: true }>>
  addTrigger(request: {
    authorizedBy: string
    spaceId: string
    databasePageId: string
    propertyId: string
    agentId: string
  }): Promise<RemoteResult<{ triggerId: string }>>
  addProperty(request: {
    previewId?: string | null
    actorId: string
    expectedRevision: number
    pageId: string
    name: string
    type: SpacePropertyType
  }): Promise<RemoteResult<{ count: number | null; previewId: string | null }>>
  savePropertyDefinition(request: {
    previewId?: string | null
    pageId: string
    scope: 'page' | 'database'
    propertyId?: string
    icon?: string | null
    name: string
    type: SpacePropertyType
    actorId: string
    expectedRevision: number
  }): Promise<RemoteResult<{ propertyId: string | null; revision: number | null; previewId: string | null }>>
  removePropertyDefinition(request: {
    previewId?: string | null
    pageId: string
    scope: 'page' | 'database'
    propertyId: string
    actorId: string
    expectedRevision: number
  }): Promise<RemoteResult<{ revision: number | null; previewId: string | null }>>
  watchMount(request: { spaceId: string }): Promise<RemoteResult<{ changed: number }>>
  syncExternal(request: {
    pageId: string
    expectedHeadId: string
  }): Promise<RemoteResult<{ revisionId: string | null }>>
  savePlan(request: {
    taskPageId: string
    items: readonly {
      title: string
      weight: number
      countable: boolean
      parentIndex: number | null
      orderKey: string
    }[]
    dependsOn: readonly string[]
  }): Promise<RemoteResult<{ planRevision: number }>>
  acceptPlanItem(request: { itemId: string; acceptedBy: string }): Promise<RemoteResult<{ itemId: string }>>
  dropPlanItem(request: { itemId: string }): Promise<RemoteResult<{ itemId: string }>>
  cancelTask(request: {
    pageId: string
    reason: string
    actorId: string
  }): Promise<RemoteResult<{ pageId: string }>>
  reopenTask(request: { pageId: string; reason: string }): Promise<RemoteResult<{ pageId: string }>>
  setAudience(request: {
    pageId: string
    audience: 'space' | 'private' | 'team'
    actorId: string | null
  }): Promise<RemoteResult<{ stored: true }>>
  editComment(request: {
    commentId: string
    body: string
    actorId: string
    expectedBody: string
  }): Promise<RemoteResult<{ commentId: string }>>
  resolveComment(request: { commentId: string; resolved: boolean; actorId: string }): Promise<RemoteResult<{ commentId: string }>>
  deleteComment(request: { commentId: string; actorId: string }): Promise<RemoteResult<{ commentId: string }>>
  setBlockColor(request: {
    pageId: string
    blockId: string
    color: string
    backgroundColor?: string
  }): Promise<RemoteResult<{ stored: true }>>
  markNotices(request: { spaceId: string; archived: boolean; actorId: string }): Promise<RemoteResult<{ count: number }>>
  setDisplayName(request: {
    spaceId: string
    principalId: string
    displayName: string
  }): Promise<RemoteResult<{ stored: true }>>
  resetPassword(request: {
    spaceId: string
    actorId: string
    principalId: string
    password: string
  }): Promise<RemoteResult<{ stored: true }>>
  acquireLease(request: { spaceId: string }): Promise<RemoteResult<{ expiresAt: string }>>
  setDirty(request: { pageId: string; dirty: boolean }): Promise<RemoteResult<{ dirty: boolean }>>
  saveView(request: {
    actorId: string
    viewId?: string
    spaceId: string
    databasePageId: string
    name: string
    kind: 'table' | 'board' | 'calendar' | 'list' | 'gallery' | 'timeline' | 'chart' | 'form' | 'dashboard'
    filterPropertyId: string | null
    filterEquals: string | null
    sortPropertyId: string | null
    groupPropertyId?: string | null
    showAssignee?: boolean
    titleName?: string | null
    titleIcon?: string | null
    chartType?: 'bar' | 'line' | 'donut'
    chartPropertyId?: string | null
  }): Promise<RemoteResult<{ view: { id: string } }>>
  rejectPreview(request: {
    spaceId: string
    previewId: string
    actorId: string
  }): Promise<RemoteResult<{ previewId: string }>>
  sharePage(request: {
    pageId: string
    granteePrincipalId: string
    level: 'interact' | 'edit' | 'full'
    expiresAt: string | null
    pinRevisionId: string | null
    actorId: string
    previewId: string | null
  }): Promise<RemoteResult<{ previewId: string | null }>>
  uploadPage(request: {
    spaceId: string
    parentId: string | null
    fileName: string
    mediaType: string
    data: string
    actorId: string | null
  }): Promise<RemoteResult<{ pageId: string }>>
  convertPage(request: {
    previewId?: string | null
    pageId: string
    expectedHeadId: string
    mediaType: string
    actorId: string
  }): Promise<RemoteResult<{ revisionId: string | null; previewId: string | null }>>
  uncite(request: { referenceId: string; actorId: string }): Promise<RemoteResult<{ removed: boolean }>>
  crossSpaceCopy(request: {
    pageId: string
    targetSpaceId: string
    parentId: string | null
    actorId: string
    previewId: string | null
  }): Promise<RemoteResult<{ previewId: string | null; pageId: string | null }>>
  deleteOriginal(request: {
    pageId: string
    actorId: string
    previewId: string | null
  }): Promise<RemoteResult<{ previewId: string | null }>>
  bindWorkSet(request: {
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
  }): Promise<RemoteResult<{ workSetId: string }>>
  batch(request: {
    spaceId: string
    actorId: string
    ops: readonly {
      kind: 'trash' | 'uncite' | 'convert'
      pageId: string
      referenceId?: string
      mediaType?: string
    }[]
  }): Promise<
    RemoteResult<{
      status: 'succeeded' | 'partial' | 'failed'
      items: { targetId: string; status: 'succeeded' | 'failed'; message: string }[]
    }>
  >
  spawnAgent(request: {
    parentAgentId: string
    name: string
    duty: string
  }): Promise<RemoteResult<{ agentId: string }>>
  sendAgentMessage(request: {
    fromAgentId: string
    toAgentId: string
    text: string
  }): Promise<RemoteResult<{ delivered: boolean }>>
  loginSaml(request: {
    spaceId: string
    samlResponse: string
  }): Promise<RemoteResult<{ token: string; principalId: string }>>
  syncDirectory(request: { spaceId: string }): Promise<RemoteResult<{ count: number }>>
}

/** One prose block the page editor can store. */
export type SpaceBlock = import('@moonweaveai/dsh-space/types').StructuredProseBlock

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

type AgreementPatch = Omit<Parameters<SpaceApi['saveTask']>[0], 'pageId' | 'expectedRevision'>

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
  readonly mode: 'projects' | 'tasks'
  readonly projectId: string | null
  readonly taskId: string | null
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
  readonly submitted?: { readonly requestId: string; readonly fields: ProjectFields }
}

/** Immutable screen state. */
export interface SpaceScreen {
  readonly teamWorkbenches?: Readonly<Record<string, TeamWorkbenchSelection>>
  readonly teamProjectDrafts?: Readonly<Record<string, TeamProjectDraft>>
  /** Cross-space permission changes and reconnects invalidate resolved source previews. */
  readonly referenceAccessVersion?: number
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

  readonly executionIssue?: 'sourceChanged' | undefined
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
  readonly project: SpaceProjectValue['paths']
  readonly bindings: SpaceBindingsValue['bindings']
  readonly managedSessionIds: readonly string[]
  readonly executionSessionIds?: readonly string[]
  readonly bindingsReady: boolean
  readonly bindingsError: string | null
  readonly resources: Readonly<Record<string, string>>
  readonly avatars: Readonly<Record<string, string>>
  /** Page ids matching the current search. Null means the tree is unfiltered. */
  readonly hits: readonly string[] | null
  readonly actorId: string | null
  readonly memberName: string | null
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
    issue?: 'unsaved'
  } | null
}

const EMPTY: SpaceScreen = {
  referenceAccessVersion: 0,
  executionSelection: null,
  executionPageId: null,
  executionCreatedPageId: null,
  memberDrafts: {},
  titleDrafts: {},
  agreementDrafts: {},
  cellDrafts: {},
  documentDrafts: {},
  status: 'loading',
  error: null,
  spaces: [],
  spaceId: null,
  snapshot: null,
  pageId: null,
  body: null,
  selectedViewId: null,
  view: 'page',
  project: [],
  bindings: [],
  managedSessionIds: [],
  bindingsReady: false,
  bindingsError: null,
  resources: {},
  avatars: {},
  hits: null,
  actorId: null,
  memberName: null,
  confirmation: null,
}

/**
 * Owns the space screen and refreshes it after each durable command.
 */
export class SpaceScreenStore {
  private screen: SpaceScreen = EMPTY
  private revisionHistoryGeneration = 0
  private revisionDetailGeneration = 0
  private readonly revisionDetails = new Map<string, number>()
  private identityGeneration = 0
  private projectFileNoticeSerial = 0
  private contentNavigationGeneration = 0
  private readonly actorDrafts = new Map<string, Pick<SpaceScreen,
    'documentDrafts' | 'titleDrafts' | 'cellDrafts' | 'agreementDrafts'>>()
  private readonly listeners = new Set<() => void>()
  private readonly taskRequests = new Map<string, string>()
  private readonly documentPages = new Map<string, PageRecord & { id: string }>()
  private readonly documentAcknowledgements = new Map<string, { base: string; head: string; bases: Set<string> }>()
  private readonly documentActors = new Map<string, string>()
  private readonly documentWrites = new Map<string, Promise<boolean>>()
  private readonly agreementWrites = new Map<string, Promise<boolean>>()
  private readonly teamProjectWrites = new Map<string, Promise<boolean>>()
  private readonly agentWrites = new Map<string, Promise<boolean>>()
  private readonly agentAcknowledgements = new Map<string, AgentRecord & { id: string }>()
  private readonly recordEdits = new Map<string, number>()
  private readonly preparingRecords = new Set<string>()
  private readonly confirmationWrites = new Map<string, Promise<void>>()
  private readonly confirmations = new Map<string, {
    run: () => Promise<void>
    cancel?: () => void
    dialog: NonNullable<SpaceScreen['confirmation']>
    spaceId: string
    actorId: string
  }>()

  /**
 * Identify a project reference or editor scope.
 * @param api - host space Remote.
 */
  constructor(private readonly api: SpaceApi) {}

  /**
   * Read the current immutable screen value.
   * @returns the current screen.
   */
  getSnapshot(): SpaceScreen {
    return this.screen
  }

  /**
   * Check retained edits for every signed-in person before the browser discards this screen.
   * @returns whether current or inactive-person drafts, or project edits, remain unsaved.
   */
  hasUnsavedChanges(): boolean {
    const active = this.screen.actorId ?? 'owner'
    const drafts = [this.screen, ...[...this.actorDrafts].flatMap(([actor, value]) => actor === active ? [] : [value])]
    return Object.keys(this.screen.memberDrafts).length > 0
      || drafts.some(value => Object.keys(value.documentDrafts).length > 0 || Object.keys(value.titleDrafts).length > 0
      || Object.keys(value.agreementDrafts).length > 0 || Object.keys(value.cellDrafts).length > 0)
      || Object.keys(this.screen.teamProjectDrafts ?? {}).length > 0
      || Object.values(this.screen.projectWorkspaces ?? {}).some(project => Object.values(project.tabs).some(tab => tab.draft !== null))
  }

  /**
   * Subscribe to screen changes.
   * @param listener - called after each change.
   * @returns an unsubscribe function.
   */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  /**
   * Recheck cached previews after access changes, including targets outside the open space.
   * @param reason - a space/changed reason, or null when the remote connection is reset.
   */
  invalidateReferenceAccess(reason: string | null): void {
    if (reason !== null && !contentReferenceAccessChanged(reason)) return
    this.replace({ ...this.screen, referenceAccessVersion: (this.screen.referenceAccessVersion ?? 0) + 1 })
  }

  /** Reload spaces, the open snapshot, and session bindings. */
  async refresh(): Promise<void> {
    const generation = ++this.refreshGeneration
    let catalogLoaded = false
    try {
      if (!this.screen.bindingsReady) this.replace({ ...this.screen, bindingsError: null })
      const [listed, bindings] = await Promise.all([
        this.api.listSpaces({ actorId: this.screen.actorId }),
        this.api.bindings({ actorId: this.screen.actorId ?? 'owner' }),
      ])
      if (generation !== this.refreshGeneration) return
      catalogLoaded = true
      this.replace({ ...this.screen, bindings: bindings.ok ? bindings.value.bindings : [],
        managedSessionIds: bindings.ok ? bindings.value.managedSessionIds : this.screen.managedSessionIds,
        executionSessionIds: bindings.ok ? bindings.value.executionSessionIds ?? [] : this.screen.executionSessionIds ?? [],
        bindingsReady: bindings.ok, bindingsError: bindings.ok ? null : bindings.error.message })
      if (!listed.ok) {
        this.fail(listed.error.message)
        return
      }
      const spaceId = this.screen.spaceId ?? listed.value.spaces[0]?.id ?? null
      if (spaceId === null) {
        this.replace({ ...EMPTY, actorId: this.screen.actorId, memberName: this.screen.memberName, status: 'ready',
          spaces: listed.value.spaces, bindings: this.screen.bindings, bindingsReady: this.screen.bindingsReady,
          bindingsError: this.screen.bindingsError, managedSessionIds: this.screen.managedSessionIds })
        return
      }
      await this.api.watchMount({ spaceId })
      const snapshot = await this.api.snapshot({ spaceId, actorId: this.screen.actorId })
      if (generation !== this.refreshGeneration) return
      if (!snapshot.ok) {
        this.fail(snapshot.error.message)
        return
      }
      for (const page of snapshot.value.pages) this.documentPages.set(page.id, page)
      const pageId =
        this.screen.pageId !== null && snapshot.value.pages.some(page => page.id === this.screen.pageId)
          ? this.screen.pageId
          : (snapshot.value.pages[0]?.id ?? null)
      const selected = snapshot.value.pages.find(page => page.id === pageId)
      const body = selected === undefined ? null : await this.read(selected.id, selected.headRevisionId)
      if (generation !== this.refreshGeneration) return
      const resources = await this.resourcesFor(body)
      if (generation !== this.refreshGeneration) return
      const avatars = await this.avatarsFor(snapshot.value.agents, bindings.ok ? bindings.value.bindings : [], snapshot.value.principals)
      if (generation !== this.refreshGeneration) return
      this.replace({
        status: 'ready',
        referenceAccessVersion: this.screen.referenceAccessVersion ?? 0,
        revisionHistory: this.screen.revisionHistory != null
          && snapshot.value.pages.some(page => page.id === this.screen.revisionHistory?.pageId)
          ? this.screen.revisionHistory : null,
        contentReference: this.screen.contentReference ?? null,
        contentNavigation: this.screen.contentNavigation ?? null,
        projectWorkspaces: this.screen.projectWorkspaces ?? {},
        teamWorkbenches: this.screen.teamWorkbenches ?? {},
        teamProjectDrafts: this.screen.teamProjectDrafts ?? {},
        executionPageId: this.screen.executionPageId,
        executionCreatedPageId: this.screen.executionCreatedPageId,
        executionSelection: this.screen.executionSelection,
        executionIssue: this.screen.executionIssue,
        documentDrafts: this.screen.documentDrafts,
        memberDrafts: this.screen.memberDrafts,
        titleDrafts: this.screen.titleDrafts,
        cellDrafts: this.screen.cellDrafts,
        agreementDrafts: this.screen.agreementDrafts,
        error: null,
        spaces: listed.value.spaces,
        spaceId,
        snapshot: snapshot.value,
        pageId,
        body,
        view: this.screen.view,
        selectedViewId: this.screen.selectedViewId,
        project: [],
        bindings: bindings.ok ? bindings.value.bindings : [],
        managedSessionIds: bindings.ok ? bindings.value.managedSessionIds : this.screen.managedSessionIds,
        executionSessionIds: bindings.ok ? bindings.value.executionSessionIds ?? [] : this.screen.executionSessionIds ?? [],
        bindingsReady: bindings.ok, bindingsError: bindings.ok ? null : bindings.error.message,
        avatars,
        resources: { ...resources, ...this.screen.resources },
        hits: this.screen.hits,
        actorId: this.screen.actorId,
        memberName: this.screen.memberName,
        confirmation: this.screen.confirmation,
      })
    } catch (error) {
      if (generation !== this.refreshGeneration) return
      const message = error instanceof Error ? error.message : String(error)
      if (!catalogLoaded) this.replace({ ...this.screen, bindings: [], bindingsReady: false, bindingsError: message })
      this.fail(message)
    }
  }

  /**
   * Create a space and open it.
   * @param title - display title.
   * @returns whether the space was created.
   */
  async createSpace(title: string): Promise<boolean> {
    const created = await this.api.createSpace({ title })
    if (!created.ok) {
      this.fail(created.error.message)
      return false
    }
    this.screen = { ...this.screen, spaceId: created.value.space.id, pageId: null }
    await this.refresh()
    return true
  }

  /**
   * Open another space.
   * @param spaceId - space id.
   */
  async selectSpace(spaceId: string): Promise<void> {
    this.cancelReferenceNavigation()
    await this.loadReferenceSelectSpace(spaceId)
  }

  private async loadReferenceSelectSpace(spaceId: string): Promise<void> {
    this.screen = { ...this.screen, spaceId, pageId: null, hits: null, resources: {} }
    await this.refresh()
  }

  /**
   * Open a workspace surface from the global navigation.
   * @param destination - named view or project management dialog.
   */
  navigate(destination: NonNullable<SpaceScreen['contentNavigation']>['destination']): void {
    const serial = ++this.contentNavigationGeneration
    this.replace({ ...this.screen, contentNavigation: { serial, destination } })
    if (destination === 'home' || destination === 'tasks') void this.refresh()
  }

  /** Cancel pending reference destinations when the user chooses a different workspace surface. */
  cancelReferenceNavigation(): void { this.contentNavigationGeneration += 1 }

  /**
   * Begin a reference lookup before any asynchronous resolution.
   * @returns a token invalidated by subsequent navigation.
   */
  beginReferenceNavigation(): number { return ++this.contentNavigationGeneration }

  /**
   * Check that no later user navigation superseded a reference lookup.
   * @param token - token captured at the click.
   * @returns whether the pending destination still belongs to that click.
   */
  isReferenceNavigationCurrent(token: number): boolean { return token === this.contentNavigationGeneration }

  /**
   * Expose a revision only after the visible snapshot includes the latest acknowledged local text.
   * @param pageId - selected page.
   * @returns the published revision, or null while a draft or older snapshot is visible.
   */
  referenceRevision(pageId: string): string | null {
    const head = this.screen.snapshot?.pages.find(page => page.id === pageId)?.headRevisionId
    const acknowledgement = this.documentAcknowledgements.get(pageId)
    return head === undefined || this.screen.documentDrafts[pageId] !== undefined
      || (acknowledgement !== undefined && acknowledgement.head !== head) ? null : head
  }

  /**
   * Display an already authorized reference without replacing an unsaved editor buffer.
   * @param resolved - source and exact selected revision returned by the host resolver.
   * @param token - navigation token captured before the remote lookup.
   */
  async navigateReference(resolved: SpaceResolvedContentReference, token = this.beginReferenceNavigation()): Promise<void> {
    if (resolved.kind === 'session' || !this.isReferenceNavigationCurrent(token)) return
    const identity = this.identityGeneration
    const reference = resolved.reference
    if (reference.spaceId !== this.screen.spaceId) await this.loadReferenceSelectSpace(reference.spaceId)
    if (token !== this.contentNavigationGeneration || identity !== this.identityGeneration) return
    if (this.screen.spaceId !== reference.spaceId || this.screen.status !== 'ready') return
    let destination: 'page' | 'mounts' | 'reference' = 'reference'
    if (resolved.kind === 'page' && !resolved.pinned) {
      await this.loadReferenceSelectPage(resolved.page.id)
      destination = 'page'
    } else if (resolved.kind === 'project' && !resolved.pinned) {
      if (resolved.reference.kind === 'directory') await this.loadReferenceBrowseProject(resolved.reference.mountId, resolved.reference.path)
      else await this.loadReferenceOpenProjectFile(resolved.reference.mountId, resolved.reference.path)
      destination = 'mounts'
    }
    if (token !== this.contentNavigationGeneration || identity !== this.identityGeneration) return
    this.replace({ ...this.screen, contentReference: resolved, contentNavigation: { serial: token, destination } })
  }

  /**
   * Open a page.
   * @param pageId - page id.
   */
  async selectPage(pageId: string): Promise<void> {
    this.cancelReferenceNavigation()
    await this.loadReferenceSelectPage(pageId)
  }

  private async loadReferenceSelectPage(pageId: string): Promise<void> {
    const generation = ++this.refreshGeneration
    const spaceId = this.screen.spaceId
    if (spaceId === null) return
    this.replace({ ...this.screen, pageId, body: null, view: 'page' })
    const snapshot = await this.api.snapshot({ spaceId, actorId: this.screen.actorId })
    if (generation !== this.refreshGeneration) return
    if (!snapshot.ok) {
      this.fail(snapshot.error.message)
      return
    }
    const selected = snapshot.value.pages.find(page => page.id === pageId)
    if (selected === undefined) return
    const body = await this.read(pageId, selected.headRevisionId)
    if (generation !== this.refreshGeneration) return
    for (const page of snapshot.value.pages) this.documentPages.set(page.id, page)
    const resources = await this.resourcesFor(body)
    if (generation !== this.refreshGeneration) return
    this.replace({ ...this.screen, snapshot: snapshot.value, pageId, body,
      resources: { ...resources, ...this.screen.resources }, view: 'page' })
    const visited = await this.api.visitPage({ pageId, principalId: this.screen.actorId ?? 'owner' })
    if (!visited.ok) this.fail(visited.error.message)
    const revisionId = this.screen.snapshot?.pages.find(page => page.id === pageId)?.headRevisionId ?? null
    const mediaType =
      this.screen.snapshot?.pages.find(page => page.id === pageId)?.mediaType ?? 'text/plain'
    void this.api.cite({
      spaceId,
      sessionId: null,
      pageId,
      revisionId,
      relativePath: null,
      purpose: 'read',
      includedInPrompt: false,
      range: { start: 0, end: 0, unit: unitForMedia(mediaType) },
    })
    void this.api.setCursor({
      spaceId,
      principalId: this.screen.actorId ?? 'owner',
      pageId,
      unit: 'page',
      anchor: 'page',
    })
  }

  /**
   * Switch the main region.
   * @param view - page, board, or table.
   */
  setView(view: SpaceView): void {
    this.replace({ ...this.screen, view })
  }

  /**
   * Create a child without changing the open document. A request id identifies one immutable creation.
   * @param parentPageId - explicit page containing the new reference.
   * @param title - child title.
   * @param requestId - reuse when retrying the same submitted content.
   * @param database - initial properties and named view, published with a database page.
   * @returns the complete child page id, or null after a visible failure.
   */
  async createLinkedPage(parentPageId: string, title: string, requestId: string,
    database?: { properties: readonly { name: string; type: 'text' | 'number' | 'select' | 'date' | 'person' | 'checkbox' }[]; viewName: string },
  ): Promise<string | null> {
    const parent = this.screen.snapshot?.pages.find(page => page.id === parentPageId) ?? this.documentPages.get(parentPageId)
    if (parent === undefined) { this.fail('The parent page is unavailable. Reopen it before creating a child.'); return null }
    const created = await this.api.createPage({
      spaceId: parent.spaceId, parentId: parentPageId, title, requestId,
      actorId: this.screen.actorId ?? 'owner',
      kind: database === undefined ? 'content' : 'organization', bodyKind: 'prose', mediaType: 'text/plain', text: '',
      ...(database === undefined ? {} : { organizationRole: 'database' as const,
        databaseDefinition: { requestId, ...database } }),
    })
    if (!created.ok) { this.fail(created.error.message); return null }
    await this.refresh()
    return created.value.page.id
  }

  /**
   * Create a prose page, task, or project page.
   * @param kind - page kind.
   * @param title - title.
   * @param parentId - Parent page, or null for the space root.
   * @param organizationRole - Organization presentation for an organization page.
   * @returns whether the page was created and selected.
   */
  async createPage(
    kind: 'content' | 'task' | 'organization',
    title: string,
    parentId: string | null = null,
    organizationRole?: 'project' | 'wiki' | 'database' | 'collection',
  ): Promise<boolean> {
    const spaceId = this.screen.spaceId
    if (spaceId === null) return false
    const created = await this.api.createPage({
      spaceId,
      title,
      kind,
      bodyKind: 'prose',
      mediaType: 'text/plain',
      text: '',
      actorId: this.screen.actorId ?? 'owner',
      ...(parentId === null ? {} : { parentId }),
      ...(organizationRole === undefined ? {} : { organizationRole }),
    })
    if (!created.ok) {
      this.fail(created.error.message)
      return false
    }
    this.screen = { ...this.screen, pageId: created.value.page.id, view: 'page' }
    await this.refresh()
    return true
  }

  /**
   * Create a page backed by a host-fetched external source.
   * @param title - page title.
   * @param externalUri - source address fetched by the host.
   * @param attachmentParentId - attach the fetched page without navigating away from its task.
   * @returns the fetched page id, or null after a reported failure.
   */
  async createExternalPage(title: string, externalUri: string, attachmentParentId?: string): Promise<string | null> {
    const spaceId = this.screen.spaceId
    const actorId = this.screen.actorId
    if (spaceId === null) return null
    const created = await this.api.createPage({
      spaceId,
      title,
      kind: 'content',
      bodyKind: 'external',
      mediaType: 'text/html',
      externalUri,
      actorId: actorId ?? 'owner',
      ...(attachmentParentId === undefined ? {} : { parentId: attachmentParentId }),
    })
    if (!created.ok) {
      this.fail(created.error.message)
      return null
    }
    if (spaceId !== this.screen.spaceId || actorId !== this.screen.actorId) return null
    if (attachmentParentId === undefined) this.screen = { ...this.screen, pageId: created.value.page.id, view: 'page' }
    const fetched = await this.api.syncExternal({ pageId: created.value.page.id, expectedHeadId: created.value.page.headRevisionId })
    await this.refresh()
    if (!fetched.ok) { this.fail(fetched.error.message); return null }
    return created.value.page.id
  }

  /**
   * Move a page under another page.
   * @param pageId - page to move.
   * @param parentId - new parent, or null for the space root.
   * @param beforePageId - sibling to precede, or null to append.
   */
  async nest(pageId: string, parentId: string | null, beforePageId?: string | null): Promise<void> {
    if (pageId === parentId) return
    await this.patchPage({ pageId, parentId, ...(beforePageId === undefined ? {} : { beforePageId }) })
  }

  /**
   * Rename the open page when its title changes.
   * @param title - visible title.
   * @param expectedTitle - title loaded when editing began.
   * @returns whether the title was committed.
   */
  async rename(title: string, expectedTitle?: string): Promise<boolean> {
    const page = this.page()
    if (page === undefined) return false
    return this.renamePage(page.id, title, expectedTitle ?? page.title)
  }

  /**
   * Save the open prose page.
   * @param text - next body.
   */
  async save(text: string): Promise<void> {
    const page = this.page()
    if (
      page === undefined ||
      page.locked ||
      (this.screen.body?.kind === 'text' && text === this.screen.body.text)
    )
      return
    await this.saveDocument(page.id, text, [])
  }

  /**
   * Rename a row or tree page without changing the selected document.
   * @param pageId - page to rename.
   * @param title - visible title.
   * @param expectedTitle - title loaded when editing began.
   * @returns whether the title committed without a conflict.
   */
  async renamePage(pageId: string, title: string, expectedTitle: string): Promise<boolean> {
    const origin = { spaceId: this.screen.spaceId, actorId: this.screen.actorId ?? 'owner' }
    await this.documentWrites.get(pageId)
    const page = this.screen.snapshot?.pages.find(item => item.id === pageId) ?? this.documentPages.get(pageId)
    if (page === undefined || title.trim() === '') return false
    if (title === expectedTitle) { this.discardTitleDraft(pageId); return true }
    const draft: SpaceTitleDraft = { title, expectedTitle, status: 'saving', error: null }
    this.replace({ ...this.screen, titleDrafts: { ...this.screen.titleDrafts, [pageId]: draft } })
    const request = { pageId, title, expectedTitle, expectedHeadId: page.headRevisionId, actorId: origin.actorId }
    const saved = await this.commitEdit(pageId, previewId => this.api.updatePage({ ...request, previewId }), origin)
    if (this.screen.titleDrafts[pageId] === draft) {
      if (saved) this.discardTitleDraft(pageId)
      else this.replace({ ...this.screen, titleDrafts: { ...this.screen.titleDrafts,
        [pageId]: { ...draft, status: 'error', error: this.screen.error } } })
    }
    return saved
  }

  /**
   * Retain a title while editing, including across navigation.
   * @param pageId - page being renamed.
   * @param title - current input.
   * @param expectedTitle - title loaded before editing.
   */
  updateTitleDraft(pageId: string, title: string, expectedTitle: string): void {
    this.replace({ ...this.screen, titleDrafts: { ...this.screen.titleDrafts,
      [pageId]: { title, expectedTitle, status: 'editing', error: null } } })
  }

  /**
   * Discard the local title and display the latest stored title.
   * @param pageId - page whose title draft is discarded.
   */
  discardTitleDraft(pageId: string): void {
    const { [pageId]: discarded, ...titleDrafts } = this.screen.titleDrafts
    if (discarded !== undefined) this.replace({ ...this.screen, titleDrafts })
  }

  /**
   * Retain an editor snapshot and serialize its writes against the revision the editor loaded.
   * @param pageId - document being edited, independent of navigation.
   * @param text - source text for file-backed documents.
   * @param blocks - complete structured prose, including unchanged nontext blocks.
   * @param baseRevisionId - revision loaded by the editor before local changes.
   * @returns whether all queued content was saved; false retains the draft for recovery or confirmation.
   */
  async saveDocument(
    pageId: string,
    text: string,
    blocks: readonly SpaceBlock[],
    baseRevisionId?: string,
  ): Promise<boolean> {
    const page =
      this.screen.snapshot?.pages.find(item => item.id === pageId) ?? this.documentPages.get(pageId)
    if (page === undefined || page.locked) return false
    this.documentPages.set(pageId, page)
    const current = this.screen.documentDrafts[pageId]
    const acknowledgement = this.documentAcknowledgements.get(pageId)
    const loadedBase = baseRevisionId ?? page.headRevisionId
    const base =
      acknowledgement !== undefined &&
      acknowledgement.bases.has(loadedBase)
        ? acknowledgement.head
        : loadedBase
    const draft: SpaceDocumentDraft = {
      text,
      blocks,
      baseRevisionId: current?.baseRevisionId ?? base,
      status: current?.status === 'error' || current?.status === 'confirmation' ? current.status : 'saving',
      error: current?.error ?? null,
    }
    if (current === undefined) {
      this.documentAcknowledgements.set(pageId, { base: loadedBase, head: base,
        bases: acknowledgement?.bases.has(loadedBase) ? acknowledgement.bases : new Set([loadedBase]) })
      this.documentActors.set(pageId, this.screen.actorId ?? 'owner')
    }
    this.setDocumentDraft(pageId, draft)
    return this.drainDocument(pageId)
  }

  /**
   * Retry a retained draft against the same revision; conflicts never silently adopt a newer head.
   * @param pageId - document with a failed save.
   * @returns whether the retry committed.
   */
  async retryDocument(pageId: string): Promise<boolean> {
    const draft = this.screen.documentDrafts[pageId]
    if (draft === undefined) return true
    if (draft.status === 'confirmation') return false
    this.setDocumentDraft(pageId, { ...draft, status: 'saving', error: null })
    return this.drainDocument(pageId)
  }

  /**
   * Discard local edits after the user chooses the stored document.
   * @param pageId - document whose retained draft can be removed.
   */
  async discardDocumentDraft(pageId: string): Promise<void> {
    await this.documentWrites.get(pageId)
    for (const [previewId, operation] of this.confirmations) {
      if (operation.dialog.kind !== 'edit' || operation.dialog.targetId !== pageId) continue
      const rejected = await this.api.rejectPreview({ spaceId: operation.spaceId, actorId: operation.actorId, previewId })
      if (!rejected.ok) {
        this.fail(rejected.error.message)
        return
      }
      this.finishConfirmation(previewId)
    }
    const cleared = await this.api.setDirty({ pageId, dirty: false })
    if (!cleared.ok) {
      this.fail(cleared.error.message)
      return
    }
    this.setDocumentDraft(pageId, null)
    this.documentAcknowledgements.delete(pageId)
    await this.refresh()
  }

  private setDocumentDraft(pageId: string, draft: SpaceDocumentDraft | null): void {
    const documentDrafts =
      draft === null
        ? Object.fromEntries(Object.entries(this.screen.documentDrafts).filter(([id]) => id !== pageId))
        : { ...this.screen.documentDrafts, [pageId]: draft }
    this.replace({ ...this.screen, documentDrafts })
  }

  private drainDocument(
    pageId: string,
    confirmed?: { submitted: SpaceDocumentDraft; previewId: string },
  ): Promise<boolean> {
    const active = this.documentWrites.get(pageId)
    if (active !== undefined) return confirmed === undefined ? active : active.then(() => this.drainDocument(pageId, confirmed))
    const identity = this.identityGeneration
    const task = Promise.resolve()
      .then(async () => {
        if (identity !== this.identityGeneration) return false
        const marked = await this.api.setDirty({ pageId, dirty: true })
        if (identity !== this.identityGeneration) return false
        if (!marked.ok) throw new Error(marked.error.message)
        if (confirmed !== undefined) {
          if (!this.confirmations.has(confirmed.previewId)) return false
          if (!(await this.writeDocument(pageId, confirmed.submitted, confirmed.previewId))) return false
        }
        while (this.screen.documentDrafts[pageId] !== undefined) {
          if (identity !== this.identityGeneration) return false
          const draft = this.screen.documentDrafts[pageId]
          if (draft.status !== 'saving') return false
          if (!(await this.writeDocument(pageId, draft))) return false
        }
        const cleared = await this.api.setDirty({ pageId, dirty: false })
        if (!cleared.ok) throw new Error(cleared.error.message)
        await this.refresh()
        return true
      })
      .catch((error: unknown) => {
        if (identity !== this.identityGeneration) return false
        const draft = this.screen.documentDrafts[pageId]
        const message = error instanceof Error ? error.message : String(error)
        if (draft !== undefined) this.setDocumentDraft(pageId, { ...draft, status: 'error', error: message })
        this.fail(message)
        return false
      })
      .then((saved) => {
        this.documentWrites.delete(pageId)
        return this.screen.documentDrafts[pageId]?.status === 'saving' ? this.drainDocument(pageId) : saved
      })
    this.documentWrites.set(pageId, task)
    return task
  }

  private async writeDocument(
    pageId: string,
    submitted: SpaceDocumentDraft,
    previewId: string | null = null,
  ): Promise<boolean> {
    const identity = this.identityGeneration
    const page = this.documentPages.get(pageId)
    if (page === undefined) return false
    const request = {
      pageId,
      expectedHeadId: submitted.baseRevisionId,
      text: submitted.text,
      actorId: this.documentActors.get(pageId) ?? this.screen.actorId ?? 'owner',
      previewId,
    }
    this.documentActors.set(pageId, request.actorId)
    const result =
      page.bodyKind === 'mount-file'
        ? await this.api.saveMount(request)
        : submitted.blocks.length === 0
          ? await this.api.saveText(request)
          : await this.api.editBlocks({
            pageId,
            expectedHeadId: submitted.baseRevisionId,
            blocks: submitted.blocks,
            authorId: request.actorId,
            previewId,
          })
    if (identity !== this.identityGeneration) return false
    if (!result.ok) {
      const draft = this.screen.documentDrafts[pageId] ?? submitted
      this.setDocumentDraft(pageId, { ...draft, status: 'error', error: result.error.message })
      this.fail(result.error.message)
      return false
    }
    if (result.value.previewId !== null) {
      const token = result.value.previewId
      this.setDocumentDraft(pageId, {
        ...(this.screen.documentDrafts[pageId] ?? submitted),
        status: 'confirmation',
      })
      this.offerConfirmation('edit', token, async () => {
        await this.drainDocument(pageId, { submitted, previewId: token })
      }, pageId, { spaceId: page.spaceId, actorId: request.actorId })
      return false
    }
    const head = 'revisionId' in result.value ? result.value.revisionId : result.value.revision?.id
    if (head == null) throw new Error('The saved document response did not include its revision.')
    // Reads started before this commit must not remount an editor with its preceding blocks.
    ++this.refreshGeneration
    const acknowledgement = this.documentAcknowledgements.get(pageId)
    const bases = acknowledgement?.bases ?? new Set<string>()
    bases.add(submitted.baseRevisionId)
    bases.add(head)
    this.documentAcknowledgements.set(pageId, {
      base: acknowledgement?.base ?? submitted.baseRevisionId,
      head,
      bases,
    })
    this.documentPages.set(pageId, { ...page, headRevisionId: head })
    const current = this.screen.documentDrafts[pageId]
    if (current === submitted || (current?.text === submitted.text && current.blocks === submitted.blocks)) {
      this.setDocumentDraft(pageId, null)
    } else if (current !== undefined) {
      this.setDocumentDraft(pageId, { ...current, baseRevisionId: head, status: 'saving', error: null })
    }
    if (previewId !== null) {
      this.finishConfirmation(previewId)
    }
    return true
  }

  private offerConfirmation(
    kind: NonNullable<SpaceScreen['confirmation']>['kind'],
    previewId: string,
    continuation: () => Promise<void>,
    targetId = '',
    origin = { spaceId: this.screen.spaceId, actorId: this.screen.actorId ?? 'owner' },
    cancel?: () => void,
    review?: SpaceExecutionReview,
  ): void {
    const spaceId = this.documentPages.get(targetId)?.spaceId ?? origin.spaceId
    if (spaceId === null) return
    if (origin.actorId !== (this.screen.actorId ?? 'owner')) {
      const draft = this.screen.documentDrafts[targetId]
      if (draft?.status === 'confirmation') this.setDocumentDraft(targetId, { ...draft, status: 'error', error: null })
      cancel?.()
      return
    }
    const dialog: NonNullable<SpaceScreen['confirmation']> = {
      kind, previewId, targetId, level: 'interact', pinRevisionId: null, expiresAt: null,
      ...(review === undefined ? {} : { review }),
    }
    this.confirmations.set(previewId, {
      run: continuation,
      ...(cancel === undefined ? {} : { cancel }),
      dialog,
      spaceId,
      actorId: kind === 'run' ? origin.actorId : this.documentActors.get(targetId) ?? origin.actorId,
    })
    if (this.screen.confirmation === null) this.replace({ ...this.screen, confirmation: dialog })
  }

  private finishConfirmation(previewId: string): void {
    this.confirmations.delete(previewId)
    if (this.screen.confirmation?.previewId === previewId) {
      this.replace({ ...this.screen, confirmation: this.confirmations.values().next().value?.dialog ?? null })
    }
  }

  private async mutate<T extends { previewId: string | null }>(
    kind: NonNullable<SpaceScreen['confirmation']>['kind'],
    command: (previewId: string | null) => Promise<RemoteResult<T>>,
    previewId: string | null = null,
    origin = { spaceId: this.screen.spaceId, actorId: this.screen.actorId ?? 'owner' },
  ): Promise<void> {
    const result = await command(previewId)
    if (!result.ok) {
      this.fail(result.error.message)
      return
    }
    if (result.value.previewId !== null) {
      const token = result.value.previewId
      this.offerConfirmation(kind, token, () => this.mutate(kind, command, token, origin), '', origin)
      return
    }
    if (previewId !== null) {
      this.finishConfirmation(previewId)
    }
    await this.refresh()
  }

  private async commitEdit<T extends { previewId: string | null }>(
    pageId: string,
    command: (previewId: string | null) => Promise<RemoteResult<T>>,
    origin = { spaceId: this.screen.spaceId, actorId: this.screen.actorId ?? 'owner' },
  ): Promise<boolean> {
    this.recordEdits.set(pageId, (this.recordEdits.get(pageId) ?? 0) + 1)
    try {
      return await this.commitConfirmedEdit(pageId, command, origin)
    } finally {
      const count = (this.recordEdits.get(pageId) ?? 1) - 1
      if (count === 0) this.recordEdits.delete(pageId)
      else this.recordEdits.set(pageId, count)
    }
  }

  private async commitConfirmedEdit<T extends { previewId: string | null }>(
    pageId: string,
    command: (previewId: string | null) => Promise<RemoteResult<T>>,
    origin: { spaceId: string | null; actorId: string },
  ): Promise<boolean> {
    const identity = this.identityGeneration
    const result = await command(null)
    if (identity !== this.identityGeneration) return false
    if (!result.ok) { this.fail(result.error.message); return false }
    if (result.value.previewId === null) { await this.refresh(); return true }
    const previewId = result.value.previewId
    return new Promise<boolean>((resolve) => {
      this.offerConfirmation('edit', previewId, async () => {
        const confirmed = await command(previewId)
        if (identity !== this.identityGeneration) { resolve(false); return }
        if (!confirmed.ok) {
          this.fail(confirmed.error.message)
          this.finishConfirmation(previewId)
          resolve(false)
          return
        }
        this.finishConfirmation(previewId)
        await this.refresh()
        resolve(confirmed.value.previewId === null)
      }, pageId, origin, () => { resolve(false) })
    })
  }

  private async patchPage(
    patch: Omit<Parameters<SpaceApi['updatePage']>[0], 'actorId' | 'expectedHeadId' | 'previewId'>,
  ): Promise<void> {
    await this.documentWrites.get(patch.pageId)
    const page =
      this.screen.snapshot?.pages.find(item => item.id === patch.pageId) ??
      this.documentPages.get(patch.pageId)
    if (page === undefined) return
    const request = { ...patch, actorId: this.screen.actorId ?? 'owner', expectedHeadId: page.headRevisionId }
    await this.mutate(
      patch.parentId !== undefined || patch.beforePageId !== undefined ? 'move' : 'edit',
      previewId => this.api.updatePage({ ...request, previewId }),
    )
  }

  /**
   * Pin a comment to the revision containing the editor's acknowledged selection.
   * @param pageId - Document containing the selection.
   * @param revisionId - Revision loaded by that editor.
   * @returns The saved revision, or null while edits require recovery or authorization changed.
   */
  async prepareComment(pageId: string, revisionId: string): Promise<{ pageId: string; revisionId: string } | null> {
    const actorId = this.screen.actorId
    const spaceId = this.screen.spaceId
    const draft = this.screen.documentDrafts[pageId]
    const before = this.documentAcknowledgements.get(pageId)
    if (draft !== undefined && draft.status !== 'saving') return null
    if (draft !== undefined) {
      if (!await this.drainDocument(pageId)) return null
    } else {
      await this.documentWrites.get(pageId)
    }
    if (actorId !== this.screen.actorId || spaceId !== this.screen.spaceId || this.screen.documentDrafts[pageId] !== undefined) return null
    const acknowledgement = this.documentAcknowledgements.get(pageId)
    const followsLocalSave = acknowledgement !== undefined
      && (acknowledgement.bases.has(revisionId) || before?.head === revisionId)
    return { pageId, revisionId: followsLocalSave ? acknowledgement.head : revisionId }
  }

  /**
   * Store a comment against the revision retained when its composer opened.
   * @param body - comment text.
   * @param anchor - highlighted text, or the whole page.
   * @param anchorUnit - Coordinate unit used by the comment anchor.
   * @param submission - Fixed page, thread, attachments, selection, and recipients.
   * @returns Whether the host accepted the comment; failed drafts remain editable.
   */
  async comment(
    body: string,
    anchor: string,
    anchorUnit: 'block' | 'char' | 'line' | 'cell' | 'rect' | 'page' | 'time' | 'none' = 'char',
    submission?: SpaceCommentSubmission,
  ): Promise<boolean> {
    const page = this.page()
    if (submission === undefined && page === undefined) return false
    const target = submission ?? (page === undefined ? undefined : { pageId: page.id, revisionId: page.headRevisionId })
    if (target === undefined) return false
    const saved = await this.api.addComment({
      ...target,
      ...(target.attachments === undefined ? {} : {
        attachments: target.attachments.map(({ pageId, revisionId }) => ({ pageId, revisionId })),
      }),
      anchor,
      anchorUnit,
      body,
      authorId: this.screen.actorId ?? 'owner',
    })
    if (!saved.ok) {
      this.fail(saved.error.message)
      return false
    }
    await this.refresh()
    return true
  }

  /**
   * Retain changed member fields under the caller's space, person, and member identity.
   * @param key - serialized space, person, and member tuple.
   * @param changes - changed fields, preserving other unsaved values.
   * @param baseline - last acknowledged name and responsibility for conditional writes.
   */
  editMemberDraft(key: string, changes: SpaceMemberDraft['changes'], baseline: { name: string; duty: string }): void {
    const current = this.screen.memberDrafts[key]
    this.replace({ ...this.screen, memberDrafts: { ...this.screen.memberDrafts, [key]: {
      changes: { ...current?.changes, ...changes }, expectedName: current?.expectedName ?? baseline.name,
      responsibility: current?.responsibility ?? baseline.duty, pending: current?.pending ?? 0, error: current?.error ?? null,
    } } })
  }

  /**
   * Mark one retained member change as in flight without discarding newer edits.
   * @param key - original space, person, and member identity.
   */
  beginMemberDraft(key: string): void {
    const current = this.screen.memberDrafts[key]
    if (current === undefined) return
    this.replace({ ...this.screen, memberDrafts: { ...this.screen.memberDrafts,
      [key]: { ...current, pending: current.pending + 1 } } })
  }

  /**
   * Acknowledge only unchanged submitted fields, or retain the failed change and its error.
   * @param key - original space, person, and member identity, even after navigation.
   * @param submitted - fields sent by this operation.
   * @param error - visible failure, or null after a durable acknowledgment.
   */
  finishMemberDraft(key: string, submitted: SpaceMemberDraft['changes'], error: string | null): void {
    const current = this.screen.memberDrafts[key]
    if (current === undefined) return
    const changes = error === null ? Object.fromEntries(Object.entries(current.changes).filter(([field, value]) =>
      !Object.entries(submitted).some(([sentField, sentValue]) =>
        field === sentField && JSON.stringify(value) === JSON.stringify(sentValue))))
      : current.changes
    const pending = Math.max(0, current.pending - 1)
    const { [key]: _previous, ...remaining } = this.screen.memberDrafts
    const memberDrafts = pending === 0 && Object.keys(changes).length === 0 ? remaining : { ...remaining, [key]: {
      changes, pending, error: error ?? (Object.keys(changes).length === 0 ? null : current.error),
      expectedName: error === null ? submitted.name ?? current.expectedName : current.expectedName,
      responsibility: error === null ? submitted.duty ?? current.responsibility : current.responsibility } }
    this.replace({ ...this.screen, memberDrafts })
  }

  /**
   * Create an agent or serialize changed fields against its last acknowledged settings.
   * @param input - complete creation settings, or only the changed fields of an existing agent.
   * @param scope - captured editor identity for deferred writes; a changed current identity refuses admission.
   * @returns whether this change was stored; updates preserve the current navigation.
   */
  async saveAgent(input: AgentSave, scope?: { readonly spaceId: string | null; readonly actorId: string }): Promise<boolean> {
    const actorId = scope?.actorId ?? this.screen.actorId ?? 'owner'
    const identity = this.identityGeneration
    const requestedSpaceId = scope === undefined ? this.screen.spaceId : scope.spaceId
    if (requestedSpaceId === null || actorId !== (this.screen.actorId ?? 'owner') || requestedSpaceId !== this.screen.spaceId) return false
    if (input.agentId === undefined) {
      const spaceId = requestedSpaceId
      const pageId = this.screen.pageId
      const saved = await this.api.upsertAgent({ spaceId, actorId, ...input,
        toolPreset: input.toolPreset ?? 'workspace-write', mayOwnTasks: input.mayOwnTasks ?? true })
      if (identity !== this.identityGeneration || requestedSpaceId !== this.screen.spaceId) return saved.ok
      if (!saved.ok) { this.fail(saved.error.message); return false }
      if (this.screen.spaceId === spaceId && this.screen.pageId === pageId)
        this.screen = { ...this.screen, pageId: saved.value.agent.pageId, view: 'page' }
      await this.refresh()
      return true
    }
    const agentId = input.agentId
    const captured = this.screen.snapshot?.agents.find(agent => agent.id === agentId)
      ?? this.agentAcknowledgements.get(agentId)
    if (captured === undefined || captured.spaceId !== requestedSpaceId) return false
    const previous = this.agentWrites.get(agentId)
    const write = Promise.resolve(previous).then(async () => {
      if (identity !== this.identityGeneration || requestedSpaceId !== this.screen.spaceId) return false
      const acknowledged = this.agentAcknowledgements.get(agentId)
      const base = acknowledged ?? captured
      const saved = await this.api.upsertAgent({ spaceId: base.spaceId, actorId,
        name: base.name, duty: base.duty, instructions: base.instructions, modelId: base.modelId,
        avatar: base.avatar, toolPreset: base.toolPreset, mayOwnTasks: base.mayOwnTasks, shareLevel: base.shareLevel,
        ...input,
        ...(previous !== undefined && acknowledged !== undefined && input.name !== undefined && input.expectedName !== undefined
          ? { expectedName: acknowledged.name } : {}),
      })
      if (identity !== this.identityGeneration || requestedSpaceId !== this.screen.spaceId) return saved.ok
      if (!saved.ok) { this.fail(saved.error.message); return false }
      this.agentAcknowledgements.set(agentId, saved.value.agent)
      await this.refresh()
      return true
    }).finally(() => {
      if (this.agentWrites.get(agentId) !== write) return
      this.agentWrites.delete(agentId)
      this.agentAcknowledgements.delete(agentId)
    })
    this.agentWrites.set(agentId, write)
    return write
  }

  /**
   * Create one existing task record and select it in the workbench.
   * @param title - task title entered by the user.
   * @param parentId - explicitly selected authorized storage location.
   * @param requestId - stable creation identity reused after an uncertain acknowledgment.
   * @returns whether the task was created.
   */
  async createTeamTask(title: string, parentId: string | null, requestId: string): Promise<boolean> {
    const spaceId = this.screen.spaceId
    const identity = this.identityGeneration
    if (spaceId === null) return false
    try {
      const created = await this.api.createPage({ spaceId, title, parentId, kind: 'task', bodyKind: 'prose',
        mediaType: 'text/plain', text: '', actorId: this.screen.actorId ?? 'owner', requestId })
      if (identity !== this.identityGeneration || spaceId !== this.screen.spaceId) return false
      if (!created.ok) { this.fail(created.error.message); return false }
      this.setTeamSelection({ mode: 'tasks', taskId: created.value.page.id, taskProjectFilterId: null })
      await this.refresh()
      return true
    } catch (error) {
      if (identity === this.identityGeneration && spaceId === this.screen.spaceId) {
        this.fail(error instanceof Error ? error.message : String(error))
      }
      return false
    }
  }

  /**
   * Retain navigation without changing task execution or granted resources.
   * @param changes - selected mode, object, query, filter, or collaboration pin.
   */
  setTeamSelection(changes: Partial<TeamWorkbenchSelection>): void {
    const key = JSON.stringify([this.screen.spaceId, this.screen.actorId ?? 'owner'])
    const current = this.screen.teamWorkbenches?.[key] ?? { mode: 'projects' as const, projectId: null, taskId: null,
      taskProjectFilterId: null, projectQuery: '', taskQuery: '', pinnedProjectIds: [], aiBinding: { mode: 'follow' as const } }
    this.replace({ ...this.screen, teamWorkbenches: { ...this.screen.teamWorkbenches, [key]: { ...current, ...changes } } })
  }

  /**
   * Create or mutate a logical project, then refresh authorized data.
   * @param request - explicit mutation with a stable retry identity.
   * @returns committed project, or null after a visible failure.
   */
  async applyTeamProject(request: Omit<ProjectApplyRequest, 'actorId'>): Promise<ProjectOverview | null> {
    const identity = this.identityGeneration
    const spaceId = this.screen.spaceId
    try {
      const result = await this.api.applyProject(request)
      if (identity !== this.identityGeneration || spaceId !== this.screen.spaceId) return null
      if (!result.ok) { this.fail(result.error.message); return null }
      await this.refresh()
      return result.value.project
    } catch (error) {
      if (identity === this.identityGeneration && spaceId === this.screen.spaceId) {
        this.fail(error instanceof Error ? error.message : String(error))
      }
      return null
    }
  }

  /**
   * Retain edited fields against the project's loaded revision.
   * @param projectId - logical project being edited.
   * @param fields - changed values; omitted values remain untouched.
   */
  editTeamProject(projectId: string, fields: ProjectFields): void {
    const project = this.screen.snapshot?.projects.find(item => item.projectId === projectId)
    if (project === undefined) return
    const key = JSON.stringify([this.screen.spaceId, this.screen.actorId ?? 'owner', projectId])
    const previous = this.screen.teamProjectDrafts?.[key]
    this.replace({ ...this.screen, teamProjectDrafts: { ...this.screen.teamProjectDrafts, [key]: {
      expectedRevision: previous?.expectedRevision ?? project.revision, fields: { ...previous?.fields, ...fields },
      status: previous?.status === 'saving' ? 'saving' : 'editing', error: previous?.error ?? null,
      ...(previous?.submitted === undefined ? {} : { submitted: previous.submitted }),
    } } })
  }

  /**
   * Serialize automatic saves and retain failed input for an explicit retry.
   * @param projectId - project whose retained fields should be saved.
   * @returns whether all retained fields were committed.
   */
  saveTeamProject(projectId: string): Promise<boolean> {
    const key = JSON.stringify([this.screen.spaceId, this.screen.actorId ?? 'owner', projectId])
    const previous = this.teamProjectWrites.get(key)
    if (previous !== undefined) return previous
    const identity = this.identityGeneration
    const spaceId = this.screen.spaceId
    if (spaceId === null) return Promise.resolve(false)
    const write = (async () => {
      while (identity === this.identityGeneration && spaceId === this.screen.spaceId) {
        const draft = this.screen.teamProjectDrafts?.[key]
        if (draft === undefined) return true
        if (draft.fields.title?.trim() === '') return false
        const submitted = draft.submitted ?? { requestId: randomUUID(), fields: draft.fields }
        this.replace({ ...this.screen, teamProjectDrafts: { ...this.screen.teamProjectDrafts, [key]: { ...draft, submitted, status: 'saving', error: null } } })
        try {
          const result = await this.api.applyProject({ spaceId, projectId, action: 'update', requestId: submitted.requestId,
            expectedRevision: draft.expectedRevision, project: submitted.fields })
          if (identity !== this.identityGeneration || spaceId !== this.screen.spaceId) return false
          if (!result.ok) throw new Error(result.error.message)
          const latest = this.screen.teamProjectDrafts?.[key] ?? draft
          const remaining = Object.fromEntries(Object.entries(latest.fields).filter(([field, value]) =>
            JSON.stringify(value) !== JSON.stringify(submitted.fields[field as keyof ProjectFields]))) as ProjectFields
          this.replace({ ...this.screen, teamProjectDrafts: { ...this.screen.teamProjectDrafts,
            [key]: { expectedRevision: result.value.project.revision, fields: remaining, status: 'saving', error: null },
          } })
          await this.refresh()
          const refreshed = this.screen.teamProjectDrafts?.[key]
          if (refreshed !== undefined && Object.keys(refreshed.fields).length === 0) {
            const { [key]: _removed, ...others } = this.screen.teamProjectDrafts ?? {}
            this.replace({ ...this.screen, teamProjectDrafts: others })
            return true
          }
        } catch (error) {
          if (identity !== this.identityGeneration || spaceId !== this.screen.spaceId) return false
          const latest = this.screen.teamProjectDrafts?.[key] ?? draft
          this.replace({ ...this.screen, teamProjectDrafts: { ...this.screen.teamProjectDrafts,
            [key]: { ...latest, submitted, status: 'error', error: error instanceof Error ? error.message : String(error) } } })
          return false
        }
      }
      return false
    })().finally(() => { if (this.teamProjectWrites.get(key) === write) this.teamProjectWrites.delete(key) })
    this.teamProjectWrites.set(key, write)
    return write
  }

  /**
   * Discard retained project edits when no automatic save is running.
   * @param projectId - project whose local draft should be discarded.
   */
  discardTeamProject(projectId: string): void {
    const key = JSON.stringify([this.screen.spaceId, this.screen.actorId ?? 'owner', projectId])
    if (this.teamProjectWrites.has(key)) return
    const { [key]: previous, ...others } = this.screen.teamProjectDrafts ?? {}
    if (previous !== undefined) this.replace({ ...this.screen, teamProjectDrafts: others })
  }

  /**
   * Apply an explicit plan lifecycle operation without changing execution inputs.
   * @param request - owner, displayed revision, and immutable plan operation.
   * @returns whether the Host committed the operation.
   */
  async applyTeamPlan(request: Omit<PlanApplyRequest, 'actorId'>): Promise<boolean> {
    const identity = this.identityGeneration
    const spaceId = this.screen.spaceId
    try {
      const result = await this.api.applyStructuredPlan(request)
      if (identity !== this.identityGeneration || spaceId !== this.screen.spaceId) return false
      if (!result.ok) { this.fail(result.error.message); return false }
      await this.refresh()
      return true
    } catch (error) {
      if (identity === this.identityGeneration && spaceId === this.screen.spaceId) {
        this.fail(error instanceof Error ? error.message : String(error))
      }
      return false
    }
  }

  /**
   * Replace supplied task associations against the displayed relation revision.
   * @param request - task and explicit association sets.
   * @returns whether the Host committed the association change.
   */
  async relateTeamTask(request: Omit<TaskRelationsRequest, 'actorId'>): Promise<boolean> {
    const identity = this.identityGeneration
    const spaceId = this.screen.spaceId
    try {
      const result = await this.api.relateTask(request)
      if (identity !== this.identityGeneration || spaceId !== this.screen.spaceId) return false
      if (!result.ok) { this.fail(result.error.message); return false }
      await this.refresh()
      return true
    } catch (error) {
      if (identity === this.identityGeneration && spaceId === this.screen.spaceId) {
        this.fail(error instanceof Error ? error.message : String(error))
      }
      return false
    }
  }

  /**
   * Move a task.
   * @param pageId - task page.
   * @param status - next status.
   */
  async transition(pageId: string, status: TaskStatus): Promise<void> {
    const moved = await this.api.transitionTask({ pageId, status, actorId: this.screen.actorId ?? 'owner' })
    if (!moved.ok) {
      this.fail(moved.error.message)
      return
    }
    await this.refresh()
  }

  /**
   * Store an image and return its blob id.
   * @param mediaType - image type.
   * @param data - base64 payload.
   * @returns the blob id, or null when the host refused it.
   */
  async uploadAvatar(mediaType: string, data: string): Promise<string | null> {
    const saved = await this.api.putBlob({ mediaType, data })
    if (!saved.ok) {
      this.fail(saved.error.message)
      return null
    }
    return saved.value.blobId
  }

  private projectReads = new Map<string, number>()
  private projectDirectoryReads = new Map<string, number>()
  private projectOpens = new Map<string, number>()

  private projectState(scope: string): ProjectWorkbenchState {
    return this.screen.projectWorkspaces?.[scope] ?? { mountId: null, relativePath: '', entries: [], truncated: false,
      loading: false, error: null, selected: null, tabs: {}, directories: {}, closeRequest: null }
  }

  private publishProject(scope: string, state: ProjectWorkbenchState): void {
    this.replace({ ...this.screen, projectWorkspaces: { ...this.screen.projectWorkspaces, [scope]: state } })
  }

  /**
 * Expand the directory and its ancestors without creating pages.
 * @param mountId - linked project.
 * @param relativePath - directory.
 */
  async browseProject(mountId: string | null, relativePath = ''): Promise<void> {
    this.cancelReferenceNavigation()
    await this.loadReferenceBrowseProject(mountId, relativePath)
  }

  private async loadReferenceBrowseProject(mountId: string | null, relativePath = ''): Promise<void> {
    const spaceId = this.screen.spaceId, actorId = this.screen.actorId ?? 'owner'
    if (spaceId === null) return
    const scope = projectScope(spaceId, actorId), token = (this.projectReads.get(scope) ?? 0) + 1
    this.projectReads.set(scope, token)
    const cached = this.projectState(scope).directories[projectTabKey(mountId, relativePath)]
    this.publishProject(scope, { ...this.projectState(scope), mountId, relativePath, entries: cached?.entries ?? [],
      truncated: cached?.truncated ?? false, loading: true, error: null })
    const ancestors = ['', ...relativePath.split('/').filter(Boolean).map((_, index, parts) => parts.slice(0, index + 1).join('/'))]
    for (const path of ancestors) {
      if (this.projectReads.get(scope) !== token) return
      const key = projectTabKey(mountId, path), directory = this.projectDirectory(scope, key)
      this.publishProjectDirectory(scope, mountId, path, { ...directory, expanded: true })
      if (!await this.loadProjectDirectory(spaceId, actorId, mountId, path)) {
        if (this.projectReads.get(scope) === token) this.publishProject(scope, { ...this.projectState(scope), loading: false })
        return
      }
    }
  }

  private projectDirectory(scope: string, key: string): ProjectDirectoryState {
    return this.projectState(scope).directories[key] ?? { entries: [], truncated: false, loading: false, error: null, expanded: false }
  }

  private publishProjectDirectory(scope: string, mountId: string | null, relativePath: string, directory: ProjectDirectoryState): void {
    const state = this.projectState(scope), key = projectTabKey(mountId, relativePath)
    this.publishProject(scope, { ...state, directories: { ...state.directories, [key]: directory },
      ...(state.mountId === mountId && state.relativePath === relativePath
        ? { entries: directory.entries, truncated: directory.truncated, loading: directory.loading, error: directory.error } : {}) })
  }

  private async loadProjectDirectory(spaceId: string, actorId: string, mountId: string | null, relativePath: string): Promise<boolean> {
    const scope = projectScope(spaceId, actorId), key = projectTabKey(mountId, relativePath), requestKey = JSON.stringify([scope, key])
    const token = (this.projectDirectoryReads.get(requestKey) ?? 0) + 1
    this.projectDirectoryReads.set(requestKey, token)
    this.publishProjectDirectory(scope, mountId, relativePath, { ...this.projectDirectory(scope, key), loading: true, error: null })
    const mount = this.screen.snapshot?.mounts.find(item => item.id === mountId
      || (mountId === null && item.directoryWorkspaceId === this.screen.snapshot?.space.mountWorkspaceId))
    const target = relativePath === '' && mount !== undefined ? { sourceKind: 'files', scopeId: mount.id, objectId: 'root' }
      : Object.values(this.projectState(scope).directories).flatMap(item => item.entries)
        .find(item => item.relativePath === relativePath)?.dataObject?.target
    if (this.api.dataQuery !== undefined && target !== undefined) {
      try {
        const queried = await this.api.dataQuery({ target, limit: 100 })
        if (this.projectDirectoryReads.get(requestKey) !== token) return false
        const latest = this.projectDirectory(scope, key)
        if (!queried.ok || queried.value.status !== 'resolved') {
          this.publishProjectDirectory(scope, mountId, relativePath, { ...latest, loading: false,
            error: queried.ok ? queried.value.status === 'resolved' ? null : queried.value.message : queried.error.message })
          return false
        }
        const entries: ProjectEntry[] = queried.value.value.items.map(object => ({ dataObject: object,
          name: object.name, relativePath: object.path ?? (relativePath === '' ? object.name : `${relativePath}/${object.name}`),
          kind: object.kind === 'container' ? 'directory' : object.kind === 'file' ? 'file' : 'other',
          byteSize: object.version.byteLength ?? null, mediaType: object.mediaType ?? null }))
        this.publishProjectDirectory(scope, mountId, relativePath, { ...latest, loading: false, entries,
          truncated: queried.value.value.completeness === 'partial' || queried.value.value.nextCursor !== undefined, error: null })
        return true
      } catch (error) {
        if (this.projectDirectoryReads.get(requestKey) !== token) return false
        this.publishProjectDirectory(scope, mountId, relativePath, { ...this.projectDirectory(scope, key), loading: false,
          error: error instanceof Error ? error.message : String(error) })
        return false
      }
    }
    let result: Awaited<ReturnType<SpaceApi['browseProject']>>
    try {
      result = await this.api.browseProject({ spaceId, actorId, mountId, relativePath })
    } catch (error) {
      if (this.projectDirectoryReads.get(requestKey) !== token) return false
      this.publishProjectDirectory(scope, mountId, relativePath, { ...this.projectDirectory(scope, key), loading: false,
        error: error instanceof Error ? error.message : String(error) })
      return false
    }
    if (this.projectDirectoryReads.get(requestKey) !== token) return false
    const latest = this.projectDirectory(scope, key)
    this.publishProjectDirectory(scope, mountId, relativePath, { ...latest, loading: false,
      ...(result.ok ? { entries: result.value.entries, truncated: result.value.truncated, error: null }
        : { error: result.error.message }) })
    return result.ok
  }

  /**
   * Expand or collapse one directory while retaining other branches and buffers.
   * @param mountId - linked project identity.
   * @param relativePath - directory relative to that project.
   */
  async toggleProjectDirectory(mountId: string | null, relativePath: string): Promise<void> {
    const spaceId = this.screen.spaceId, actorId = this.screen.actorId ?? 'owner'
    if (spaceId === null) return
    const scope = projectScope(spaceId, actorId), key = projectTabKey(mountId, relativePath)
    const stored = this.projectState(scope).directories[key], directory = this.projectDirectory(scope, key)
    this.publishProjectDirectory(scope, mountId, relativePath, { ...directory, expanded: !directory.expanded })
    if (!directory.expanded && !directory.loading && (stored === undefined || directory.error !== null)) {
      await this.loadProjectDirectory(spaceId, actorId, mountId, relativePath)
    }
  }

  /**
   * Refresh a single listing; failure preserves its previous entries and expansion.
   * @param mountId - linked project identity.
   * @param relativePath - directory relative to that project.
   */
  async reloadProjectDirectory(mountId: string | null, relativePath: string): Promise<void> {
    const spaceId = this.screen.spaceId, actorId = this.screen.actorId ?? 'owner'
    if (spaceId === null) return
    await this.loadProjectDirectory(spaceId, actorId, mountId, relativePath)
  }

  /**
 * Open an authorized source in a retained tab.
 * @param mountId - project.
 * @param relativePath - file.
 */
  async openProjectFile(mountId: string | null, relativePath: string): Promise<void> {
    this.cancelReferenceNavigation()
    await this.loadReferenceOpenProjectFile(mountId, relativePath)
  }

  /**
   * Request one native operation only for an explicit current project-file gesture.
   * @param key - retained project tab identity.
   * @param action - system association open or file-manager reveal.
   * @param signal - initiating view's lifetime.
   * @returns after feedback is published; the existing preview and bytes remain untouched on failure.
   */
  async openProjectPath(key: string, action: 'open' | 'reveal', signal: AbortSignal): Promise<void> {
    const spaceId = this.screen.spaceId, actorId = this.screen.actorId ?? 'owner'
    const tab = this.projectState(projectScope(spaceId, actorId)).tabs[key]
    if (spaceId === null || tab === undefined) return
    const identity = this.identityGeneration
    let kind: NonNullable<SpaceScreen['projectFileNotice']>['kind'] = 'unavailable'
    if (tab.desktopAvailable) {
      try {
        const result = await this.api.openProjectPath({ spaceId, actorId, mountId: tab.mountId, relativePath: tab.relativePath,
          expectedDigest: tab.digest, action }, signal)
        if (result.ok) kind = action === 'open' ? 'opened' : 'revealed'
        else if (result.error.code === 'space-project/desktop-unavailable') kind = 'unavailable'
        else if (result.error.code === 'space-project/changed' || result.error.code === 'space-project/conflict') kind = 'changed'
        else if (result.error.code === 'space-project/forbidden' || result.error.code === 'space-project/invalid-path') kind = 'denied'
        else kind = 'failed'
      } catch (error) {
        // Carrier failures leave the original buffer intact; feedback belongs to the captured person's gesture.
        void error
        kind = 'failed'
      }
    }
    if (signal.aborted || identity !== this.identityGeneration || this.screen.spaceId !== spaceId
      || (this.screen.actorId ?? 'owner') !== actorId) return
    this.replace({ ...this.screen, projectFileNotice: { seq: ++this.projectFileNoticeSerial, spaceId, actorId,
      name: tab.relativePath.split('/').at(-1) ?? tab.relativePath, kind } })
  }

  /**
   * Dismiss only the notice that finished displaying.
   * @param seq - displayed notice identity.
   */
  dismissProjectFileNotice(seq: number): void {
    if (this.screen.projectFileNotice?.seq === seq) this.replace({ ...this.screen, projectFileNotice: null })
  }

  /**
   * Transfer one retained source only while its actor, tab and source digest remain current.
   * @param key - retained project tab identity.
   * @param signal - download lifetime; callers must discard frames without a completion marker.
   * @returns authorized original-byte frames without retaining them in viewing state.
   */
  async *downloadProjectFile(key: string, signal: AbortSignal): AsyncIterable<SpaceProjectDownloadFrame> {
    const spaceId = this.screen.spaceId, actorId = this.screen.actorId ?? 'owner'
    const scope = projectScope(spaceId, actorId), tab = this.projectState(scope).tabs[key]
    if (spaceId === null || tab === undefined || this.api.downloadProject === undefined) throw new Error('Project download is unavailable')
    let complete = false
    for await (const frame of this.api.downloadProject({ spaceId, actorId, mountId: tab.mountId,
      relativePath: tab.relativePath, expectedDigest: tab.digest }, signal)) {
      signal.throwIfAborted()
      if (this.screen.spaceId !== spaceId || (this.screen.actorId ?? 'owner') !== actorId
        || this.projectState(scope).tabs[key]?.digest !== tab.digest) throw new Error('Project download access changed')
      yield frame
      if (frame.kind === 'complete') { complete = true; break }
    }
    if (!complete) throw new Error('Project download was interrupted')
  }

  private async loadReferenceOpenProjectFile(mountId: string | null, relativePath: string): Promise<void> {
    const spaceId = this.screen.spaceId, actorId = this.screen.actorId ?? 'owner'
    if (spaceId === null) return
    const scope = projectScope(spaceId, actorId)
    const selectedObject = Object.values(this.projectState(scope).directories).flatMap(item => item.entries)
      .find(item => item.relativePath === relativePath)?.dataObject
    const existing = Object.entries(this.projectState(scope).tabs).find(([, item]) => item.mountId === mountId
      && (item.relativePath === relativePath || (selectedObject !== undefined
        && item.dataObject?.target.objectId === selectedObject.target.objectId
        && item.dataObject.target.scopeId === selectedObject.target.scopeId)))
    const key = existing?.[0] ?? projectTabKey(mountId, relativePath)
    const token = (this.projectOpens.get(scope) ?? 0) + 1
    this.projectOpens.set(scope, token)
    const current = this.projectState(scope)
    if (current.tabs[key] !== undefined) {
      this.publishProject(scope, { ...current, selected: key, error: null, tabs: { ...current.tabs,
        [key]: { ...current.tabs[key], relativePath } } })
      return
    }
    let result: Awaited<ReturnType<SpaceApi['readProject']>> & { readonly dataObject?: DataObject }
    try { result = await this.readProjectSource(spaceId, actorId, mountId, relativePath) }
    catch (error) {
      if (this.projectOpens.get(scope) === token) this.publishProject(scope, { ...this.projectState(scope),
        error: error instanceof Error ? error.message : String(error) })
      return
    }
    const latest = this.projectState(scope)
    if (!result.ok) {
      if (this.projectOpens.get(scope) === token) this.publishProject(scope, { ...latest, error: result.error.message })
      return
    }
    // Concurrent clicks share a buffer; a later read must not replace text already being edited.
    const dataObject = result.dataObject
    const tab = latest.tabs[key] ?? { mountId, relativePath, body: result.value.body, digest: result.value.digest,
      ...(dataObject === undefined ? {} : { dataObject }),
      writable: result.value.writable, desktopAvailable: result.value.desktopAvailable,
      reset: 0, editVersion: 0, draft: null, saving: false, error: null }
    this.publishProject(scope, { ...latest, selected: this.projectOpens.get(scope) === token ? key : latest.selected,
      error: this.projectOpens.get(scope) === token ? null : latest.error,
      tabs: { ...latest.tabs, [key]: tab } })
  }

  private async readProjectSource(spaceId: string, actorId: string, mountId: string | null, relativePath: string,
    known?: DataObject): Promise<Awaited<ReturnType<SpaceApi['readProject']>> & { readonly dataObject?: DataObject }> {
    const scope = projectScope(spaceId, actorId)
    const object = known ?? Object.values(this.projectState(scope).directories).flatMap(item => item.entries)
      .find(item => item.relativePath === relativePath)?.dataObject
    if (object === undefined || this.api.dataRead === undefined) return this.api.readProject({ spaceId, actorId, mountId, relativePath })
    const read = await this.api.dataRead({ reference: { target: object.target, selection: { mode: 'current' } }, offset: 0, maxBytes: 1024 * 1024 })
    if (!read.ok) throw read.error
    if (read.value.status !== 'resolved') throw new Error(read.value.message)
    const content = read.value.value
    const sourcePath = content.object.path ?? relativePath
    const presented = await this.api.readProject({ spaceId, actorId, mountId, relativePath: sourcePath })
    if (!presented.ok) return presented
    if (content.object.version.digest === presented.value.digest) return { ...presented, dataObject: content.object }
    if (content.truncated) return { ok: true, dataObject: content.object, value: { ...presented.value,
      body: { kind: 'unavailable', reason: 'too-large' }, writable: false, digest: content.object.version.digest ?? '' } }
    const bytes = content.encoding === 'utf8' ? new TextEncoder().encode(content.content)
      : Uint8Array.from(atob(content.content), character => character.charCodeAt(0))
    const digest = bytesToHex(sha256(bytes))
    if (presented.value.digest === digest) return { ...presented, dataObject: content.object }
    let text: string | null = null
    if (!bytes.includes(0)) {
      try { text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes) }
      catch (error) { if (!(error instanceof TypeError)) throw error }
    }
    const body: SpaceBodyValue = text === null ? { kind: 'bytes', mediaType: presented.value.mediaType,
      data: content.encoding === 'base64' ? content.content : btoa(Array.from(bytes, byte => String.fromCharCode(byte)).join('')) }
      : { kind: 'text', mediaType: presented.value.mediaType, text }
    return { ok: true, dataObject: content.object, value: { ...presented.value, relativePath: sourcePath,
      body, digest, byteSize: bytes.length, writable: text !== null } }
  }

  /**
   * Load saved file versions while preserving unsaved editor buffers.
   * @param key - retained project tab identity.
   */
  async loadProjectHistory(key: string): Promise<void> {
    const scope = projectScope(this.screen.spaceId, this.screen.actorId), tab = this.projectState(scope).tabs[key]
    if (tab?.dataObject === undefined || this.api.dataHistory === undefined || tab.dataHistoryLoading) return
    this.publishProject(scope, { ...this.projectState(scope), tabs: { ...this.projectState(scope).tabs,
      [key]: { ...tab, dataHistoryLoading: true, dataHistoryError: null } } })
    try {
      const result = await this.api.dataHistory({ target: tab.dataObject.target, limit: 100 })
      const state = this.projectState(scope), latest = state.tabs[key]
      if (latest === undefined) return
      this.publishProject(scope, { ...state, tabs: { ...state.tabs, [key]: { ...latest, dataHistoryLoading: false,
        ...(result.ok && result.value.status === 'resolved' ? { dataHistory: result.value.value.items,
          dataHistoryPartial: result.value.value.completeness === 'partial' || result.value.value.nextCursor !== undefined, dataHistoryError: null }
          : { dataHistoryError: result.ok ? result.value.status === 'resolved' ? null : result.value.message : result.error.message }) } } })
    } catch (error) {
      const state = this.projectState(scope), latest = state.tabs[key]
      if (latest !== undefined) this.publishProject(scope, { ...state, tabs: { ...state.tabs, [key]: { ...latest,
        dataHistoryLoading: false, dataHistoryError: error instanceof Error ? error.message : String(error) } } })
    }
  }

  /**
   * Retain the saved disk version as bounded evidence; drafts remain in the editor.
   * @param key - retained project tab identity.
   */
  async checkpointProjectFile(key: string): Promise<void> {
    const spaceId = this.screen.spaceId, scope = projectScope(spaceId, this.screen.actorId), tab = this.projectState(scope).tabs[key]
    if (spaceId === null || tab?.dataObject === undefined || this.api.dataSnapshot === undefined || tab.dataHistoryLoading) return
    this.publishProject(scope, { ...this.projectState(scope), tabs: { ...this.projectState(scope).tabs,
      [key]: { ...tab, dataHistoryLoading: true, dataHistoryError: null } } })
    try {
      const result = await this.api.dataSnapshot({ spaceId, roots: [tab.dataObject.target], maxEntries: 1,
        maxBytes: 1024 * 1024, retainContent: true, requireVerified: true })
      const state = this.projectState(scope), latest = state.tabs[key]
      if (latest === undefined) return
      this.publishProject(scope, { ...state, tabs: { ...state.tabs, [key]: { ...latest, dataHistoryLoading: false,
        ...(result.ok && result.value.status === 'resolved' ? { checkpoint: { coverage: result.value.value.coverage,
          recoverability: result.value.value.recoverability }, dataHistoryError: null }
          : { dataHistoryError: result.ok ? result.value.status === 'resolved' ? null : result.value.message : result.error.message }) } } })
      if (result.ok && result.value.status === 'resolved' && projectScope(this.screen.spaceId, this.screen.actorId) === scope) await this.loadProjectHistory(key)
    } catch (error) {
      const state = this.projectState(scope), latest = state.tabs[key]
      if (latest !== undefined) this.publishProject(scope, { ...state, tabs: { ...state.tabs, [key]: { ...latest,
        dataHistoryLoading: false, dataHistoryError: error instanceof Error ? error.message : String(error) } } })
    }
  }

  /**
 * Retain source edits across tab changes.
 * @param key - source tab.
 * @param text - exact buffer.
 */
  editProjectFile(key: string, text: string): void {
    const scope = projectScope(this.screen.spaceId, this.screen.actorId), state = this.projectState(scope), tab = state.tabs[key]
    if (tab === undefined || !tab.writable) return
    if (tab.body.kind !== 'text' || (tab.draft ?? tab.body.text) === text) return
    this.publishProject(scope, { ...state, tabs: { ...state.tabs, [key]: { ...tab,
      draft: tab.body.text === text ? null : text, editVersion: tab.editVersion + 1, error: null } } })
  }

  /**
   * Save against the loaded disk digest; conflicts retain the buffer.
   * @param key - source tab.
   * @returns true only when the current buffer is saved; false retains pending input or an error.
   */
  async saveProjectFile(key: string): Promise<boolean> {
    const spaceId = this.screen.spaceId, actorId = this.screen.actorId ?? 'owner'
    if (spaceId === null) return false
    const scope = projectScope(spaceId, actorId), state = this.projectState(scope), tab = state.tabs[key]
    if (tab === undefined || tab.saving) return false
    if (tab.draft === null) return true
    if (!tab.writable) return false
    const pendingDataChange = tab.dataObject === undefined || this.api.dataApply === undefined ? undefined : tab.pendingDataChange
      ?? { requestId: randomUUID(), operations: [{ operationId: 'save', type: 'edit' as const, target: tab.dataObject.target,
        expectedVersion: tab.dataObject.version.versionId, content: tab.draft, encoding: 'utf8' as const }] }
    const text = pendingDataChange?.operations[0]?.content ?? tab.draft
    this.publishProject(scope, { ...state, tabs: { ...state.tabs, [key]: { ...tab, pendingDataChange, saving: true, error: null } } })
    let result: Awaited<ReturnType<SpaceApi['saveProject']>>
    let savedObject: DataObject | undefined
    try {
      if (pendingDataChange !== undefined && this.api.dataApply !== undefined) {
        const applied = await this.api.dataApply({ spaceId, ...pendingDataChange })
        if (!applied.ok) throw applied.error
        if (applied.value.status !== 'resolved') throw new Error(applied.value.message)
        const receipt = applied.value.value.operations[0]
        if (applied.value.value.status !== 'complete' || receipt?.object === undefined) throw new Error(receipt?.failure?.message ?? applied.value.value.status)
        savedObject = receipt.object
        result = { ok: true, value: { digest: savedObject.version.digest ?? bytesToHex(sha256(new TextEncoder().encode(text))),
          byteSize: savedObject.version.byteLength ?? new TextEncoder().encode(text).length } }
      } else result = await this.api.saveProject({ spaceId, actorId, mountId: tab.mountId, relativePath: tab.relativePath,
        expectedDigest: tab.digest, text })
    } catch (error) {
      const latest = this.projectState(scope), buffer = latest.tabs[key]
      if (buffer !== undefined) this.publishProject(scope, { ...latest, tabs: { ...latest.tabs,
        [key]: { ...buffer, saving: false, error: error instanceof Error ? error.message : String(error) } } })
      return false
    }
    const latest = this.projectState(scope), buffer = latest.tabs[key]
    if (buffer === undefined) return false
    const currentText = buffer.draft ?? (buffer.body.kind === 'text' ? buffer.body.text : '')
    const updated: ProjectTab = result.ok ? { ...buffer,
      ...(savedObject === undefined ? {} : { dataObject: savedObject }),
      pendingDataChange: undefined,
      body: { kind: 'text', text, mediaType: tab.body.kind === 'text' ? tab.body.mediaType : 'text/plain' },
      digest: result.value.digest, draft: currentText === text ? null : currentText,
      saving: false, error: null }
      : { ...buffer, saving: false, error: result.error.message }
    this.publishProject(scope, { ...latest, tabs: { ...latest.tabs, [key]: updated } })
    return result.ok && this.projectState(scope).tabs[key]?.draft === null
  }

  /**
   * Explicitly discard a local buffer and read the current disk revision.
   * @param key - source tab to reload; an active save must finish first.
   */
  async discardProjectFile(key: string): Promise<void> {
    const spaceId = this.screen.spaceId, actorId = this.screen.actorId ?? 'owner'
    if (spaceId === null) return
    const scope = projectScope(spaceId, actorId), state = this.projectState(scope), tab = state.tabs[key]
    if (tab === undefined || tab.saving) return
    this.publishProject(scope, { ...state, tabs: { ...state.tabs, [key]: { ...tab, saving: true } } })
    let result: Awaited<ReturnType<SpaceApi['readProject']>> & { readonly dataObject?: DataObject }
    try {
      let dataObject = tab.dataObject
      if (dataObject !== undefined && this.api.dataQuery !== undefined) {
        await this.loadProjectDirectory(spaceId, actorId, tab.mountId, tab.relativePath.split('/').slice(0, -1).join('/'))
        dataObject = Object.values(this.projectState(scope).directories).flatMap(item => item.entries)
          .find(item => item.relativePath === tab.relativePath)?.dataObject ?? dataObject
      }
      result = await this.readProjectSource(spaceId, actorId, tab.mountId, tab.relativePath, dataObject)
    } catch (error) {
      const latest = this.projectState(scope), buffer = latest.tabs[key]
      if (buffer !== undefined) this.publishProject(scope, { ...latest, tabs: { ...latest.tabs,
        [key]: { ...buffer, saving: false, error: error instanceof Error ? error.message : String(error) } } })
      return
    }
    const latest = this.projectState(scope), buffer = latest.tabs[key]
    if (buffer === undefined) return
    const unchanged = buffer.editVersion === tab.editVersion
    const currentText = buffer.draft ?? (buffer.body.kind === 'text' ? buffer.body.text : null)
    const updated: ProjectTab = result.ok ? { ...buffer, body: result.value.body, digest: result.value.digest,
      relativePath: result.value.relativePath,
      ...(result.dataObject === undefined ? {} : { dataObject: result.dataObject }),
      pendingDataChange: undefined,
      writable: result.value.writable, desktopAvailable: result.value.desktopAvailable, draft: unchanged ? null : currentText,
      reset: unchanged ? buffer.reset + 1 : buffer.reset, saving: false, error: null }
      : { ...buffer, saving: false, error: result.error.message }
    this.publishProject(scope, { ...latest, tabs: { ...latest.tabs, [key]: updated } })
  }

  /**
   * Close a clean buffer or request a save/discard decision for an unsaved one.
   * @param key - source tab.
   */
  closeProjectFile(key: string): void {
    const scope = projectScope(this.screen.spaceId, this.screen.actorId), state = this.projectState(scope)
    const tab = state.tabs[key]
    if (tab === undefined) return
    if (tab.draft !== null || tab.saving) {
      this.publishProject(scope, { ...state, closeRequest: { key } })
      return
    }
    this.removeProjectTab(scope, key)
  }

  private removeProjectTab(scope: string, key: string): void {
    const state = this.projectState(scope)
    const tabs = Object.fromEntries(Object.entries(state.tabs).filter(([entryKey]) => entryKey !== key))
    this.publishProject(scope, { ...state, tabs, closeRequest: state.closeRequest?.key === key ? null : state.closeRequest,
      selected: state.selected === key ? Object.keys(tabs).at(-1) ?? null : state.selected })
  }

  /** Cancel the active file-close decision without changing its buffer or pending save. */
  cancelProjectClose(): void {
    const scope = projectScope(this.screen.spaceId, this.screen.actorId)
    this.publishProject(scope, { ...this.projectState(scope), closeRequest: null })
  }

  /**
   * Apply an explicit close decision to its captured file, never to a newly selected tab.
   * @param decision - save the buffer or discard it without writing the source.
   * @returns whether the requested file closed; failures and newer edits keep it open.
   */
  async confirmProjectClose(decision: 'save' | 'discard'): Promise<boolean> {
    const scope = projectScope(this.screen.spaceId, this.screen.actorId), request = this.projectState(scope).closeRequest
    if (request === null) return false
    const tab = this.projectState(scope).tabs[request.key]
    if (tab === undefined || tab.saving) return false
    if (decision === 'save' && !await this.saveProjectFile(request.key)) return false
    const latest = this.projectState(scope)
    if (latest.closeRequest !== request || latest.tabs[request.key]?.saving
      || (decision === 'save' && latest.tabs[request.key]?.draft !== null)) return false
    this.removeProjectTab(scope, request.key)
    return true
  }

  /**
   * Adopt one project path that is not yet a page.
   * @param relativePath - path from the project root.
   */
  async adopt(relativePath: string): Promise<void> {
    const spaceId = this.screen.spaceId
    if (spaceId === null) return
    const title = relativePath.slice(relativePath.lastIndexOf('/') + 1)
    const saved = await this.api.adopt({ spaceId, relativePath, title, actorId: this.screen.actorId ?? 'owner' })
    if (!saved.ok) {
      this.fail(saved.error.message)
      return
    }
    this.screen = { ...this.screen, pageId: saved.value.page.id, view: 'page' }
    await this.refresh()
  }

  /**
   * Move a page to the trash.
   * @param pageId - target page; omitted uses the open page.
   */
  async trash(pageId?: string): Promise<void> {
    const page =
      pageId === undefined ? this.page() : this.screen.snapshot?.pages.find(item => item.id === pageId)
    if (page === undefined) return
    const saved = await this.api.trashPage({ pageId: page.id })
    if (!saved.ok) {
      this.fail(saved.error.message)
      return
    }
    if (this.screen.pageId === page.id) this.screen = { ...this.screen, pageId: null }
    await this.refresh()
  }

  /**
   * Restore a trashed page and open it.
   * @param pageId - page id.
   */
  async untrash(pageId: string): Promise<void> {
    const saved = await this.api.untrashPage({ pageId })
    if (!saved.ok) {
      this.fail(saved.error.message)
      return
    }
    this.screen = { ...this.screen, pageId, view: 'page' }
    await this.refresh()
  }

  /** Copy the open page. */
  async duplicate(): Promise<void> {
    const page = this.page()
    if (page === undefined) return
    const saved = await this.api.duplicatePage({ pageId: page.id })
    if (!saved.ok) {
      this.fail(saved.error.message)
      return
    }
    this.screen = { ...this.screen, pageId: saved.value.page.id, view: 'page' }
    await this.refresh()
  }

  /**
   * Set the open page’s favorite flag.
   * @param favorite - whether the open page is starred.
   */
  async favorite(favorite: boolean): Promise<void> {
    const page = this.page()
    if (page === undefined) return
    await this.patchPage({ pageId: page.id, favorite })
  }

  /**
   * Update the open page’s due date.
   * @param dueAt - task due time, or null to clear it.
   * @param pageId - explicit managed task; omitted uses the open page.
   */
  async setDue(dueAt: string | null, pageId?: string): Promise<void> {
    const page = pageId === undefined ? this.page() : this.screen.snapshot?.pages.find(item => item.id === pageId)
    if (page === undefined) return
    await this.patchPage({ pageId: page.id, dueAt })
  }

  /**
   * Replace the open page’s tags.
   * @param tags - labels stored on the open page.
   */
  async setTags(tags: readonly string[]): Promise<void> {
    const page = this.page()
    if (page === undefined) return
    await this.patchPage({ pageId: page.id, tags })
  }

  /**
   * Choose how the open page inherits access.
   * @param aclMode - whether the open page keeps its own grant list.
   */
  async setAcl(aclMode: PageRecord['aclMode']): Promise<void> {
    const page = this.page()
    if (page === undefined) return
    await this.patchPage({ pageId: page.id, aclMode })
  }

  /**
   * Filter the tree through the ledger search. An empty query clears the filter.
   * @param query - text to find in titles and head text.
   * @returns whether this search completed without failure or supersession.
   */
  async find(query: string): Promise<boolean> {
    const spaceId = this.screen.spaceId
    const generation = ++this.searchGeneration
    if (spaceId === null || query.trim() === '') {
      this.replace({ ...this.screen, hits: null })
      return true
    }
    const found = await this.api.search({ spaceId, query, actorId: this.screen.actorId })
    if (generation !== this.searchGeneration || spaceId !== this.screen.spaceId) return false
    if (!found.ok) {
      this.fail(found.error.message)
      return false
    }
    this.replace({ ...this.screen, hits: found.value.hits.map(hit => hit.pageId) })
    return true
  }

  /**
   * Load historical metadata for a dialog, preserving its current page during pagination failures.
   * @param pageId - page selected when the dialog opened.
   * @param beforeSequence - exclusive server cursor, or null to replace the listing.
   */
  async loadRevisionHistory(pageId: string, beforeSequence: number | null = null): Promise<void> {
    const identity = this.identityGeneration
    const actorId = this.screen.actorId ?? 'owner'
    const generation = ++this.revisionHistoryGeneration
    const existing = this.screen.revisionHistory
    const retained = beforeSequence !== null && existing?.pageId === pageId && existing.actorId === actorId ? existing : null
    if (retained === null) this.revisionDetails.clear()
    this.replace({ ...this.screen, revisionHistory: { pageId, actorId, items: retained?.items ?? [],
      details: retained?.details ?? {}, nextBeforeSequence: retained?.nextBeforeSequence ?? null, loading: true, error: null } })
    const result = await this.api.pageRevisions({ pageId, actorId, beforeSequence })
    if (identity !== this.identityGeneration || generation !== this.revisionHistoryGeneration) return
    const current = this.screen.revisionHistory
    if (current == null || current.pageId !== pageId || current.actorId !== actorId) return
    if (!result.ok) {
      this.replace({ ...this.screen, revisionHistory: { ...current, loading: false, error: result.error.message } })
      return
    }
    const items = [...new Map([...current.items, ...result.value.items].map(item => [item.id, item])).values()]
      .sort((left, right) => right.sequence - left.sequence)
    this.replace({ ...this.screen, revisionHistory: { ...current, items, loading: false, error: null,
      nextBeforeSequence: result.value.nextBeforeSequence } })
  }

  /**
   * Fetch one authorized historical body after its row expands.
   * @param pageId - history dialog's page.
   * @param revisionId - exact immutable revision selected by the reader.
   */
  async loadRevisionDetail(pageId: string, revisionId: string): Promise<void> {
    const history = this.screen.revisionHistory
    if (history?.pageId !== pageId || history.actorId !== (this.screen.actorId ?? 'owner')) return
    const actorId = history.actorId, identity = this.identityGeneration
    const generation = ++this.revisionDetailGeneration
    this.revisionDetails.set(revisionId, generation)
    this.replace({ ...this.screen, revisionHistory: { ...history, details: { ...history.details,
      [revisionId]: { loading: true, revision: null, error: null } } } })
    const result = await this.api.pageRevision({ pageId, revisionId, actorId })
    if (identity !== this.identityGeneration || this.revisionDetails.get(revisionId) !== generation) return
    const current = this.screen.revisionHistory
    if (current?.pageId !== pageId || current.actorId !== actorId) return
    this.replace({ ...this.screen, revisionHistory: { ...current, details: { ...current.details,
      [revisionId]: result.ok ? { loading: false, revision: result.value.revision, error: null }
        : { loading: false, revision: null, error: result.error.message } } } })
  }

  /**
   * Release a collapsed historical body's text and invalidate any pending response.
   * @param revisionId - row closed by the reader.
   */
  releaseRevisionDetail(revisionId: string): void {
    this.revisionDetails.delete(revisionId)
    const history = this.screen.revisionHistory
    if (history == null) return
    const { [revisionId]: _released, ...details } = history.details
    this.replace({ ...this.screen, revisionHistory: { ...history, details } })
  }

  /** Close the history or sharing dialog and release its metadata and opened bodies. */
  closeRevisionHistory(): void {
    ++this.revisionHistoryGeneration
    this.revisionDetails.clear()
    if (this.screen.revisionHistory != null) this.replace({ ...this.screen, revisionHistory: null })
  }

  /**
   * Restore a historical revision after any required confirmation.
   * @param revisionId - older revision to copy forward.
   */
  async restore(revisionId: string): Promise<void> {
    const page = this.page()
    if (page === undefined) return
    const request = {
      pageId: page.id,
      revisionId,
      actorId: this.screen.actorId ?? 'owner',
      expectedHeadId: page.headRevisionId,
    }
    await this.mutate('restore', previewId => this.api.restore({ ...request, previewId }))
  }

  /**
   * Grant a principal access to the open page.
   * @param agentId - agent allowed to read the open page.
   */
  async grant(agentId: string): Promise<void> {
    const page = this.page()
    if (page === undefined) return
    const saved = await this.api.grant({ pageId: page.id, agentId, level: 'view' })
    if (!saved.ok) {
      this.fail(saved.error.message)
      return
    }
    await this.refresh()
  }

  /**
   * Revoke a page grant.
   * @param agentId - agent whose grant on the open page is removed.
   */
  async revoke(agentId: string): Promise<void> {
    const page = this.page()
    if (page === undefined) return
    const saved = await this.api.revoke({ pageId: page.id, agentId })
    if (!saved.ok) {
      this.fail(saved.error.message)
      return
    }
    await this.refresh()
  }

  /**
   * Invite a person. The host can create the first owner.
   * @param name - unique name.
   * @param password - password.
   * @param role - space role.
   */
  async invite(name: string, password: string, role: 'owner' | 'admin' | 'member' | 'guest'): Promise<void> {
    const spaceId = this.screen.spaceId
    if (spaceId === null) return
    const saved = await this.api.inviteMember({ spaceId, actorId: this.screen.actorId, name, role, password })
    if (!saved.ok) {
      this.fail(saved.error.message)
      return
    }
    await this.refresh()
  }

  /**
   * Sign in and keep the principal for later writes.
   * @param name - member name.
   * @param password - password.
   */
  async login(name: string, password: string): Promise<void> {
    const spaceId = this.screen.spaceId
    if (spaceId === null) return
    const identity = this.identityGeneration
    const saved = await this.api.login({ spaceId, name, password })
    if (identity !== this.identityGeneration) return
    if (!saved.ok) {
      this.fail(saved.error.message)
      return
    }
    this.selectActor(saved.value.principalId, saved.value.name)
    await this.refresh()
  }

  /**
   * Start a task with its authorized work set.
   * @param taskPageId - task selected by a block; omitted for the open task.
   */
  async startRun(taskPageId?: string): Promise<void> {
    const page =
      taskPageId === undefined
        ? this.page()
        : this.screen.snapshot?.pages.find(item => item.id === taskPageId)
    if (page === undefined) return
    await this.prepareRecordRun(page.id)
  }

  /**
   * Preview execution of the saved record; approval retains its page and actor across navigation.
   * @param pageId - record whose assignee the user wants to run.
   * @param input - explicit requirements and selected resources; omitted opens the composer.
   * @returns whether the request was handled; false means local edits must finish before retrying.
   */
  async prepareRecordRun(pageId: string, input?: {
    executionRootPageId?: string | null
    instruction: string
    inputPageIds: readonly string[]
    sessionId: string | null
    agentId?: string
    parentId?: string | null
    command?: { mountId: string; command: string }
  }): Promise<boolean> {
    const sourcePageId = pageId
    if (this.preparingRecords.has(sourcePageId) || !this.recordReady(sourcePageId)) return false
    if ([...this.confirmations.values()].some(item => item.dialog.kind === 'run' && item.dialog.targetId === pageId)) return true
    let page = this.screen.snapshot?.pages.find(item => item.id === pageId)
    if (page === undefined) return false
    if (input === undefined) {
      this.executionGeneration++
      this.executionRequestId = randomUUID()
      this.executionTaskId = null
      this.executionSourceRevisionId = page.headRevisionId
      this.replace({ ...this.screen, error: null, executionPageId: pageId, executionCreatedPageId: null,
        executionSelection: null, executionIssue: undefined })
      return true
    }
    const generation = this.executionGeneration
    const origin = { spaceId: page.spaceId, actorId: this.screen.actorId ?? 'owner' }
    const current = (): boolean => generation === this.executionGeneration
      && origin.actorId === (this.screen.actorId ?? 'owner') && origin.spaceId === this.screen.spaceId
    const selection = this.screen.executionSelection
    const selectedRevisionId = this.executionSourceRevisionId
    if (selection !== null && selectedRevisionId !== page.headRevisionId) {
      this.replace({ ...this.screen, executionIssue: 'sourceChanged' })
      return false
    }
    this.preparingRecords.add(sourcePageId)
    this.replace({ ...this.screen, error: null })
    try {
      if (selection !== null) {
        const existing = this.screen.snapshot?.pages.find(item => item.id === this.executionTaskId)
        if (existing === undefined) {
          const created = await this.api.createPage({ spaceId: origin.spaceId,
            parentId: input.parentId === undefined ? sourcePageId : input.parentId,
            title: input.instruction.split('\n')[0] ?? input.instruction,
            kind: 'task', bodyKind: 'prose', mediaType: 'text/plain', text: '', actorId: origin.actorId,
            ...(input.agentId === undefined ? {} : { assigneeAgentId: input.agentId }),
            taskAgreement: { requestId: this.executionRequestId, objective: input.instruction, acceptanceCriteria: '',
              outputPageId: selection.allowWrite === false ? null : sourcePageId } })
          if (!current()) return false
          if (!created.ok) { this.fail(created.error.message); return true }
          page = created.value.page
          this.executionTaskId = page.id
          this.replace({ ...this.screen, executionCreatedPageId: page.id })
          await this.refresh()
          if (!current()) return false
        } else {
          page = existing
          await this.saveAgreement({ objective: input.instruction }, undefined, page.id)
          if (!current()) return false
          if (input.agentId !== undefined && page.assigneeAgentId !== input.agentId) await this.assign(page.id, input.agentId)
        }
        pageId = page.id
      }
      if (!current()) return false
      if (!this.recordReady(pageId)) return false
      const { parentId: _parentId, ...executionInput } = input
      const request = { ...executionInput, pageId, actorId: origin.actorId, expectedHeadId: page.headRevisionId,
        ...(selection === null ? {} : { pinRanges: selection.ranges === undefined
          ? [{ pageId: sourcePageId, start: selection.start, end: selection.end, unit: selection.unit,
            ...(selectedRevisionId === null ? {} : { expectedRevisionId: selectedRevisionId }),
            ...(selection.blockId === undefined ? {} : { blockId: selection.blockId }) }]
          : selection.ranges.map(range => ({ ...range, pageId: sourcePageId, unit: 'block',
            ...(selectedRevisionId === null ? {} : { expectedRevisionId: selectedRevisionId }) })) }) }
      const prepared = await this.api.prepareRecordRun({ ...request, previewId: null })
      if (!current()) {
        if (prepared.ok && prepared.value.previewId !== null) await this.api.rejectPreview({
          spaceId: origin.spaceId, actorId: origin.actorId, previewId: prepared.value.previewId,
        })
        return false
      }
      if (!prepared.ok) { this.fail(prepared.error.message); return true }
      this.replace({ ...this.screen, executionPageId: null, executionCreatedPageId: null,
        executionSelection: null })
      const previewId = prepared.value.previewId
      if (previewId === null) { await this.refresh(); return true }
      this.offerConfirmation('run', previewId, async () => {
        if (!this.recordReady(pageId) || !this.recordReady(sourcePageId)) {
          const operation = this.confirmations.get(previewId)
          if (operation !== undefined) {
            operation.dialog = { ...operation.dialog, pending: false, issue: 'unsaved' }
            this.replace({ ...this.screen, confirmation: operation.dialog })
          }
          return
        }
        const confirmed = await this.api.prepareRecordRun({ ...request, previewId })
        if (!confirmed.ok) {
          this.failConfirmation(previewId, confirmed.error.message)
          await this.refresh()
          return
        }
        this.finishConfirmation(previewId)
        await this.refresh()
      }, pageId, origin, undefined, prepared.value.review)
      return true
    } finally { this.preparingRecords.delete(sourcePageId) }
  }

  private executionRequestId = randomUUID()
  private executionTaskId: string | null = null
  private executionSourceRevisionId: string | null = null
  private executionGeneration = 0

  /**
   * Open explicit agent editing requirements for a retained source selection.
   * @param pageId - source page, which remains a document.
   * @param selection - exact selected text and its source offsets.
   */
  requestRevision(pageId: string, selection: {
    text: string
    start: number
    end: number
    unit: string
    blockId?: string
    allowWrite?: boolean
    ranges?: readonly { blockId: string; start: number; end: number }[]
  }): void {
    this.executionGeneration++
    this.executionRequestId = randomUUID()
    this.executionTaskId = null
    this.executionSourceRevisionId = this.screen.snapshot?.pages.find(page => page.id === pageId)?.headRevisionId ?? null
    this.replace({ ...this.screen, executionPageId: pageId, executionCreatedPageId: null,
      executionSelection: selection, executionIssue: undefined })
  }

  /** Close the task instruction composer without starting work. */
  dismissExecution(): void {
    this.executionGeneration++
    this.executionTaskId = null
    this.replace({ ...this.screen, executionPageId: null, executionCreatedPageId: null,
      executionSelection: null })
  }

  /**
   * Load continuable conversations belonging to the chosen agent and signed-in person.
   * @param agentId - assigned agent.
   * @returns the host-filtered conversation catalog.
   */
  async taskSessions(agentId: string): Promise<readonly {
    sessionId: string
    title: string
    updatedAt: number
    activeRunId: string | null
    running: boolean
  }[]> {
    const result = await this.api.taskSessions({ agentId, actorId: this.screen.actorId ?? 'owner' })
    if (!result.ok) throw new Error(result.error.message)
    return result.value.sessions
  }

  private recordReady(pageId: string): boolean {
    return !this.recordEdits.has(pageId) && !this.documentWrites.has(pageId)
      && this.screen.titleDrafts[pageId] === undefined && this.screen.documentDrafts[pageId] === undefined
      && Object.keys(this.screen.cellDrafts[pageId] ?? {}).length === 0
      && this.screen.agreementDrafts[pageId] === undefined && !this.agreementWrites.has(pageId)
  }

  /**
   * Submit the current attempt for human review without accepting it.
   * @param pageId - task whose active run is submitted.
   */
  async submitTask(pageId: string): Promise<void> {
    const run = this.screen.snapshot?.runs.find(item => item.taskPageId === pageId && item.endedAt === null)
    if (run === undefined) return
    const submitted = await this.api.submitRun({ runId: run.id })
    if (!submitted.ok) { this.fail(submitted.error.message); return }
    await this.refresh()
  }

  /**
   * Submit and accept the open task's newest run.
   * @param basis - why it was accepted.
   * @param pageId - explicit managed task; omitted uses the open page.
   * @returns Whether acceptance was saved.
   */
  async accept(basis: string, pageId?: string): Promise<boolean> {
    const page = pageId === undefined ? this.page() : this.screen.snapshot?.pages.find(item => item.id === pageId)
    const run = this.screen.snapshot?.runs.find(
      item => item.taskPageId === page?.id && item.endedAt === null,
    )
    if (run === undefined) return false
    if (run.phase !== 'submitted') {
      const submitted = await this.api.submitRun({ runId: run.id })
      if (!submitted.ok) {
        this.fail(submitted.error.message)
        return false
      }
    }
    const saved = await this.api.acceptRun({
      runId: run.id,
      acceptedBy: this.screen.actorId ?? 'owner',
      basis,
    })
    if (!saved.ok) {
      this.fail(saved.error.message)
      return false
    }
    await this.refresh()
    return true
  }

  /** Create a database page with status and date properties.
   * @param title - Database title.
   * @param statusName - Initial status property label.
   * @param dateName - Initial date property label.
   */
  async createDatabase(title = 'Database', statusName = 'Status', dateName = 'Due date'): Promise<void> {
    const spaceId = this.screen.spaceId
    if (spaceId === null) return
    const created = await this.api.createPage({
      spaceId,
      title,
      kind: 'organization',
      bodyKind: 'prose',
      mediaType: 'text/plain',
      organizationRole: 'database',
    })
    if (!created.ok) {
      this.fail(created.error.message)
      return
    }
    const defined = await this.api.defineDatabase({
      actorId: this.screen.actorId ?? 'owner',
      pageId: created.value.page.id,
      properties: [
        { name: statusName, type: 'select' },
        { name: dateName, type: 'date' },
      ],
    })
    if (!defined.ok) {
      this.fail(defined.error.message)
      return
    }
    this.screen = { ...this.screen, pageId: created.value.page.id, view: 'page' }
    await this.refresh()
  }

  /**
   * Resolve a revision conflict.
   * @param conflictId - open conflict.
   * @param choice - keep the head, append, or copy.
   */
  async resolve(conflictId: string, choice: 'keep' | 'append' | 'copy'): Promise<void> {
    const saved = await this.api.resolveConflict({
      conflictId,
      choice,
      authorId: this.screen.actorId ?? 'owner',
    })
    if (!saved.ok) {
      this.fail(saved.error.message)
      return
    }
    await this.refresh()
  }

  /**
   * Save page appearance.
   * @param patch - cover, icon, and display flags.
   */
  async appearance(patch: {
    cover?: string | null
    icon?: string | null
    locked?: boolean
    fullWidth?: boolean
    smallText?: boolean
  }): Promise<void> {
    const page = this.page()
    if (page === undefined) return
    await this.patchPage({ pageId: page.id, ...patch })
  }

  /** Forget the signed-in member. The host owner remains. */
  signOut(): void {
    this.selectActor(null, null)
    void this.refresh()
  }

  private selectActor(actorId: string | null, memberName: string | null): void {
    if ((actorId ?? 'owner') === (this.screen.actorId ?? 'owner')) return
    ++this.identityGeneration
    ++this.refreshGeneration
    this.abandonConfirmations()
    this.actorDrafts.set(this.screen.actorId ?? 'owner', {
      documentDrafts: Object.fromEntries(Object.entries(this.screen.documentDrafts).map(([id, draft]) =>
        [id, draft.status === 'saving' ? { ...draft, status: 'error' as const } : draft])),
      titleDrafts: Object.fromEntries(Object.entries(this.screen.titleDrafts).map(([id, draft]) =>
        [id, draft.status === 'saving' ? { ...draft, status: 'error' as const } : draft])),
      agreementDrafts: Object.fromEntries(Object.entries(this.screen.agreementDrafts).map(([id, draft]) =>
        [id, draft.status === 'saving' ? { ...draft, status: 'error' as const } : draft])),
      cellDrafts: this.screen.cellDrafts,
    })
    this.documentPages.clear()
    this.documentAcknowledgements.clear()
    this.agentAcknowledgements.clear()
    const drafts = this.actorDrafts.get(actorId ?? 'owner')
    this.replace({ ...EMPTY, ...drafts, managedSessionIds: this.screen.managedSessionIds, actorId, memberName, spaceId: this.screen.spaceId,
      memberDrafts: this.screen.memberDrafts, projectWorkspaces: this.screen.projectWorkspaces ?? {},
      teamWorkbenches: this.screen.teamWorkbenches ?? {}, teamProjectDrafts: this.screen.teamProjectDrafts ?? {}, status: 'loading' })
  }

  /**
   * Assign a task to an agent.
   * @param pageId - task page to assign.
   * @param agentId - assignee, or null to clear the assignment.
   */
  async assign(pageId: string, agentId: string | null): Promise<void> {
    const page = this.screen.snapshot?.pages.find(item => item.id === pageId)
    if (page === undefined) return
    const request = { pageId, assigneeAgentId: agentId, actorId: this.screen.actorId ?? 'owner', expectedHeadId: page.headRevisionId }
    await this.commitEdit(pageId, previewId => this.api.updatePage({ ...request, previewId }))
  }

  /**
   * Save the open document’s complete block content.
   * @param blocks - replacement prose.
   */
  async replaceBlocks(blocks: readonly SpaceBlock[]): Promise<void> {
    const page = this.page()
    if (page === undefined || page.locked) return
    const text = blocks.flatMap(block => ('text' in block ? [block.text] : [])).join('\n')
    await this.saveDocument(page.id, text, blocks)
  }

  /**
   * Update the open task’s objective and acceptance fields.
   * @param patch - task agreement fields.
   * @param expectedRevision - revision captured when editing began.
   * @param pageId - originating task, independent of the current selection.
   * @param expectedValues - field values captured when editing began.
   */
  async saveAgreement(patch: {
    objective?: string
    acceptanceCriteria?: string
    priority?: number | null
    budget?: { currency: string; amount: number } | null
    collaboratorIds?: readonly string[]
    outputPageId?: string | null
    cancelReason?: string | null
    reopenReason?: string | null
    failedChecks?: readonly { code: string; message: string }[]
  }, expectedRevision?: number, pageId?: string, expectedValues?: AgreementPatch): Promise<void> {
    const page = pageId === undefined ? this.page() : this.screen.snapshot?.pages.find(item => item.id === pageId)
    if (page === undefined) return
    const current = this.screen.snapshot?.taskMeta.find(item => item.pageId === page.id)
    const existing = this.screen.agreementDrafts[page.id]
    const baseline = expectedValues ?? (current !== undefined && (expectedRevision === undefined || expectedRevision === current.revision)
      ? Object.fromEntries(Object.keys(patch).map(key => [key, current[key as keyof AgreementPatch]])) : {})
    const stale = expectedValues === undefined && expectedRevision !== undefined && current !== undefined
      && expectedRevision !== current.revision
    this.setAgreementDraft(page.id, { request: {
      pageId: page.id, expectedRevision: existing?.request.expectedRevision ?? expectedRevision ?? current?.revision ?? 1,
      ...existing?.request, ...patch,
    }, expectedValues: { ...baseline, ...existing?.expectedValues }, unacknowledged: existing?.unacknowledged,
    status: stale || existing?.status === 'error' ? 'error' : 'saving',
    issue: stale ? 'conflict' : existing?.issue ?? null, error: existing?.error ?? null })
    await this.drainAgreement(page.id)
  }

  /**
   * Save an inline task objective against its loaded agreement revision.
   * @param pageId - task row being edited.
   * @param objective - proposed objective.
   * @param expectedRevision - agreement revision captured when editing began.
   * @returns whether the host accepted this objective.
   */
  async saveTaskObjective(pageId: string, objective: string, expectedRevision: number): Promise<boolean> {
    await this.saveAgreement({ objective }, expectedRevision, pageId)
    return this.screen.agreementDrafts[pageId] === undefined
  }

  /**
   * Refresh and retry retained fields only while their original values remain unchanged.
   * @param pageId - task whose failed agreement remains visible.
   * @returns whether every queued agreement edit was saved.
   */
  async retryAgreement(pageId: string): Promise<boolean> {
    const draft = this.screen.agreementDrafts[pageId]
    if (draft === undefined) return true
    const identity = this.identityGeneration
    try {
      await this.refresh()
    } catch (error) {
      if (identity === this.identityGeneration) this.failAgreement(pageId, 'transport', error instanceof Error ? error.message : String(error))
      return false
    }
    if (identity !== this.identityGeneration) return false
    if (this.screen.status === 'error') {
      this.failAgreement(pageId, 'transport', this.screen.error)
      return false
    }
    const current = this.screen.agreementDrafts[pageId]
    if (current === undefined) return true
    this.setAgreementDraft(pageId, { ...current, status: 'saving', issue: null, error: null })
    return this.drainAgreement(pageId)
  }

  /**
   * Restore the stored task fields after explicitly discarding a failed edit.
   * @param pageId - task whose local agreement is discarded.
   */
  discardAgreement(pageId: string): void {
    if (this.agreementWrites.has(pageId)) return
    this.setAgreementDraft(pageId, null)
  }

  private setAgreementDraft(pageId: string, draft: SpaceAgreementDraft | null): void {
    const { [pageId]: previous, ...remaining } = this.screen.agreementDrafts
    if (draft === null && previous === undefined) return
    this.replace({ ...this.screen, agreementDrafts: draft === null ? remaining : { ...remaining, [pageId]: draft } })
  }

  private drainAgreement(pageId: string): Promise<boolean> {
    const active = this.agreementWrites.get(pageId)
    if (active !== undefined) return active
    const identity = this.identityGeneration
    let submitted: AgreementPatch | undefined
    const work = Promise.resolve().then(async () => {
      if (identity !== this.identityGeneration) return false
      let draft = this.screen.agreementDrafts[pageId]
      while (draft !== undefined) {
        if (identity !== this.identityGeneration) return false
        if (draft.status === 'error') return false
        const meta = this.screen.snapshot?.taskMeta.find(item => item.pageId === pageId)
        const { pageId: target, expectedRevision, ...patch } = draft.request
        const keys = Object.keys(patch) as (keyof AgreementPatch)[]
        const unacknowledged = draft.unacknowledged
        const expectedValues = { ...draft.expectedValues }
        if (meta !== undefined && unacknowledged !== undefined) {
          // A verified persisted value remains a valid base for newer local input.
          for (const key of Object.keys(unacknowledged) as (keyof AgreementPatch)[]) {
            if (JSON.stringify(meta[key]) === JSON.stringify(unacknowledged[key])) {
              Object.assign(expectedValues, { [key]: unacknowledged[key] })
            }
          }
          draft = { ...draft, expectedValues }
          this.setAgreementDraft(pageId, draft)
        }
        const remaining = meta === undefined ? patch : Object.fromEntries(Object.entries(patch).filter(([key, value]) =>
          JSON.stringify(meta[key as keyof AgreementPatch]) !== JSON.stringify(value)))
        if (meta !== undefined && Object.keys(remaining).length === 0) {
          this.acknowledgeAgreement(pageId, draft, meta.revision)
          draft = this.screen.agreementDrafts[pageId]
          continue
        }
        // Check every field even when a different queued edit already advanced the shared revision.
        if (meta !== undefined && !Object.keys(remaining).every(key => Object.hasOwn(expectedValues, key)
          ? JSON.stringify(meta[key as keyof AgreementPatch]) === JSON.stringify(expectedValues[key as keyof AgreementPatch])
          : meta.revision === expectedRevision)) {
          this.failAgreement(pageId, 'conflict', null)
          return false
        }
        const request = { ...remaining, pageId: target, expectedRevision: meta?.revision ?? expectedRevision }
        submitted = remaining
        const saved = await this.api.saveTask(request)
        if (identity !== this.identityGeneration) return false
        if (!saved.ok) {
          this.failAgreement(pageId, null, saved.error.message, submitted)
          await this.refresh()
          if (identity !== this.identityGeneration) return false
          const latest = this.screen.snapshot?.taskMeta.find(item => item.pageId === pageId)
          if (latest !== undefined && latest.revision !== request.expectedRevision
            && keys.some(key => Object.hasOwn(expectedValues, key)
              && JSON.stringify(latest[key]) !== JSON.stringify(expectedValues[key]))) this.failAgreement(pageId, 'conflict', saved.error.message)
          return false
        }
        this.acknowledgeAgreement(pageId, draft, saved.value.revision)
        submitted = undefined
        await this.refresh()
        draft = this.screen.agreementDrafts[pageId]
      }
      return true
    }).catch((error: unknown) => {
      if (identity === this.identityGeneration) {
        this.failAgreement(pageId, 'transport', error instanceof Error ? error.message : String(error), submitted)
      }
      return false
    }).finally(() => { this.agreementWrites.delete(pageId) }).then(saved =>
      this.screen.agreementDrafts[pageId]?.status === 'saving'
        ? this.drainAgreement(pageId) : saved)
    this.agreementWrites.set(pageId, work)
    return work
  }

  private failAgreement(
    pageId: string, issue: SpaceAgreementDraft['issue'], error: string | null, unacknowledged?: AgreementPatch,
  ): void {
    const draft = this.screen.agreementDrafts[pageId]
    if (draft !== undefined) this.setAgreementDraft(pageId, { ...draft, status: 'error', issue, error,
      unacknowledged: unacknowledged ?? draft.unacknowledged })
  }

  private acknowledgeAgreement(pageId: string, submitted: SpaceAgreementDraft, revision: number): void {
    const current = this.screen.agreementDrafts[pageId]
    if (current === undefined) return
    if (current === submitted) { this.setAgreementDraft(pageId, null); return }
    const { pageId: target, expectedRevision: _expected, ...patch } = current.request
    const { pageId: _submittedPage, expectedRevision: _submittedRevision, ...acknowledged } = submitted.request
    const remaining = Object.fromEntries(Object.entries(patch).filter(([key, value]) =>
      JSON.stringify(value) !== JSON.stringify(submitted.request[key as keyof AgreementPatch])))
    this.setAgreementDraft(pageId, Object.keys(remaining).length === 0 ? null : { ...current,
      request: { ...remaining, pageId: target, expectedRevision: revision },
      expectedValues: { ...current.expectedValues, ...acknowledged }, unacknowledged: undefined, issue: null, error: null })
  }

  /**
   * Add a property to the open database schema.
   * @param name - property name.
   * @param type - property type.
   */
  async addDatabaseProperty(
    name: string,
    type: SpacePropertyType,
  ): Promise<void> {
    const page = this.page()
    if (page === undefined) return
    const database = this.screen.snapshot?.databases.find(item => item.pageId === page.id)
    if (database === undefined) return
    const request = { pageId: page.id, name, type, actorId: this.screen.actorId ?? 'owner', expectedRevision: database.revision }
    await this.commitEdit(page.id, previewId => this.api.addProperty({ ...request, previewId }))
  }

  /**
   * Add or update a property definition on its owning page.
   * @param input - property identity, schema owner, and edited fields.
   * @returns whether the host accepted the loaded schema revision.
   */
  async savePageProperty(input: {
    pageId: string
    scope: 'page' | 'database'
    propertyId?: string
    icon?: string | null
    name: string
    type: SpacePropertyType
    expectedRevision: number
  }): Promise<boolean> {
    const request = { ...input, actorId: this.screen.actorId ?? 'owner' }
    return this.commitEdit(input.pageId, previewId => this.api.savePropertyDefinition({ ...request, previewId }))
  }

  /**
   * Remove a property definition and its values from the owning schema.
   * @param input - schema owner and property to remove.
   * @returns whether removal committed against the loaded schema revision.
   */
  async removePageProperty(input: { pageId: string; scope: 'page' | 'database'; propertyId: string; expectedRevision: number }): Promise<boolean> {
    const request = { ...input, actorId: this.screen.actorId ?? 'owner' }
    return this.commitEdit(input.pageId, previewId => this.api.removePropertyDefinition({ ...request, previewId }))
  }

  /**
   * Configure an explicitly authorized agent action for one property.
   * @param pageId - page whose property is being configured.
   * @param propertyId - property from the page or its parent database.
   * @param agentId - agent selected to receive the action.
   * @returns whether the authorization was stored.
   */
  async configurePropertyButton(pageId: string, propertyId: string, agentId: string): Promise<boolean> {
    const snapshot = this.screen.snapshot
    const page = snapshot?.pages.find(item => item.id === pageId)
    if (snapshot === null || page === undefined) return false
    const own = snapshot.pageMeta.find(item => item.pageId === pageId)?.properties.some(item => item.id === propertyId)
    const database = snapshot.databases.find(item => (item.pageId === page.id || item.pageId === page.parentId)
      && item.properties.some(property => property.id === propertyId))
    const ownerId = own ? pageId : database?.pageId
    if (ownerId === undefined) return false
    const result = await this.api.addTrigger({ spaceId: page.spaceId, databasePageId: ownerId, propertyId, agentId,
      authorizedBy: this.screen.actorId ?? 'owner' })
    if (!result.ok) { this.fail(result.error.message); return false }
    await this.refresh()
    return true
  }

  /**
   * Open the selected member's real conversation under its explicit page permissions.
   * @param agentId - member to converse with.
   * @returns the session to show, or null after a visible failure.
   */
  async openAgentConversation(agentId: string): Promise<string | null> {
    const identity = this.identityGeneration
    const result = await this.api.openAgentConversation({ agentId, actorId: this.screen.actorId ?? 'owner' })
    if (identity !== this.identityGeneration) return null
    if (!result.ok) { this.fail(result.error.message); return null }
    await this.refresh()
    return result.value.sessionId
  }

  /**
   * Create a task with a named agent and an explicit agreement.
   * @param agentId - member receiving the task.
   * @param title - task title.
   * @param objective - requested work.
   * @param acceptanceCriteria - evidence required for human acceptance.
   * @param parentPageId - page owning the task list.
   * @returns the created page, or null after a visible failure.
   */
  async createAgentTask(
    agentId: string, title: string, objective: string, acceptanceCriteria: string, parentPageId: string,
  ): Promise<string | null> {
    const agent = this.screen.snapshot?.agents.find(item => item.id === agentId)
    if (agent === undefined) return null
    const actorId = this.screen.actorId ?? 'owner'
    const requestKey = JSON.stringify([agent.spaceId, actorId, agentId, title, objective, acceptanceCriteria, parentPageId])
    const requestId = this.taskRequests.get(requestKey) ?? randomUUID()
    this.taskRequests.set(requestKey, requestId)
    const created = await this.api.createPage({
      spaceId: agent.spaceId, parentId: parentPageId, kind: 'task', title, bodyKind: 'prose', mediaType: 'text/plain', text: objective,
      actorId, assigneeAgentId: agentId, taskAgreement: { requestId, objective, acceptanceCriteria },
    })
    if (!created.ok) { this.fail(created.error.message); return null }
    this.taskRequests.delete(requestKey)
    await this.refresh()
    return created.value.page.id
  }

  /**
   * Authorize an agent trigger for a database property.
   * @param propertyId - watched column.
   * @param agentId - agent to mention.
   */
  async addAutomation(propertyId: string, agentId: string): Promise<void> {
    const page = this.page()
    const spaceId = this.screen.spaceId
    if (page === undefined || spaceId === null) return
    const saved = await this.api.addTrigger({
      spaceId,
      databasePageId: page.id,
      propertyId,
      agentId,
      authorizedBy: this.screen.actorId ?? 'owner',
    })
    if (!saved.ok) {
      this.fail(saved.error.message)
      return
    }
    await this.refresh()
  }

  /**
   * Update settings against the loaded settings revision.
   * @param patch - space settings.
   */
  async saveSettings(patch: {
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
  }): Promise<void> {
    const space = this.screen.snapshot?.space
    if (space === undefined) return
    const saved = await this.api.updateSettings({
      spaceId: space.id,
      expectedRevision: space.settings.revision,
      ...patch,
    })
    if (!saved.ok) {
      this.fail(saved.error.message)
      return
    }
    await this.refresh()
  }

  /**
   * Remove a principal from the current space.
   * @param principalId - member to remove.
   */
  async removeMember(principalId: string): Promise<void> {
    const spaceId = this.screen.spaceId
    if (spaceId === null) return
    const saved = await this.api.removeMember({
      spaceId,
      actorId: this.screen.actorId ?? 'owner',
      principalId,
    })
    if (!saved.ok) {
      this.fail(saved.error.message)
      return
    }
    await this.refresh()
  }

  /**
   * Change a space member’s role.
   * @param principalId - member.
   * @param role - next role.
   */
  async setRole(principalId: string, role: 'owner' | 'admin' | 'member' | 'guest'): Promise<void> {
    const spaceId = this.screen.spaceId
    if (spaceId === null) return
    const saved = await this.api.setRole({
      spaceId,
      actorId: this.screen.actorId ?? 'owner',
      principalId,
      role,
    })
    if (!saved.ok) {
      this.fail(saved.error.message)
      return
    }
    await this.refresh()
  }

  /**
   * Attach a workspace directory to the current space.
   * @param directoryWorkspaceId - directory to mount.
   * @param label - label.
   */
  async mountDirectory(directoryWorkspaceId: string, label: string | null): Promise<void> {
    const spaceId = this.screen.spaceId
    if (spaceId === null) return
    const saved = await this.api.attachMount({ spaceId, directoryWorkspaceId, label })
    if (!saved.ok) {
      this.fail(saved.error.message)
      return
    }
    await this.refresh()
  }

  /**
   * Detach a mounted directory.
   * @param mountId - mount to detach.
   */
  async unmount(mountId: string): Promise<void> {
    const saved = await this.api.detachMount({ mountId })
    if (!saved.ok) {
      this.fail(saved.error.message)
      return
    }
    await this.refresh()
  }

  /** Refresh an external page from its stored cursor. */
  async refreshExternal(): Promise<void> {
    const page = this.page()
    if (page === undefined) return
    const revision = this.screen.snapshot?.revisions.find(item => item.id === page.headRevisionId)
    const uri = revision?.externalUri
    if (uri == null || uri === '') return
    const saved = await this.api.syncExternal({
      pageId: page.id,
      expectedHeadId: page.headRevisionId,
    })
    if (!saved.ok) {
      this.fail(saved.error.message)
      return
    }
    await this.refresh()
  }

  /**
   * Update read or archive state for inbox notices.
   * @param archived - true archives the inbox, false marks it read.
   */
  async markInbox(archived: boolean): Promise<void> {
    const spaceId = this.screen.spaceId
    if (spaceId === null) return
    const saved = await this.api.markNotices({ spaceId, archived, actorId: this.screen.actorId ?? 'owner' })
    if (!saved.ok) {
      this.fail(saved.error.message)
      return
    }
    await this.refresh()
  }

  /**
   * Choose the open page’s audience.
   * @param audience - who sees the open page in lists.
   */
  async setAudience(audience: 'space' | 'private' | 'team'): Promise<void> {
    const page = this.page()
    if (page === undefined) return
    const saved = await this.api.setAudience({ pageId: page.id, audience, actorId: this.screen.actorId })
    if (!saved.ok) {
      this.fail(saved.error.message)
      return
    }
    await this.refresh()
  }

  /**
   * Replace the text of a comment.
   * @param commentId - comment.
   * @param body - next text.
   * @param expectedBody - Text retained when editing began.
   * @returns Whether the host accepted the replacement.
   */
  async editComment(commentId: string, body: string, expectedBody?: string): Promise<boolean> {
    const original = expectedBody ?? this.screen.snapshot?.comments.find(comment => comment.id === commentId)?.body
    if (original === undefined) return false
    const saved = await this.api.editComment({ commentId, body, expectedBody: original, actorId: this.screen.actorId ?? 'owner' })
    if (!saved.ok) {
      this.fail(saved.error.message)
      return false
    }
    await this.refresh()
    return true
  }

  /**
   * Resolve or reopen a discussion through the host's permission checks.
   * @param commentId - Discussion root or one of its replies.
   * @param resolved - Desired discussion state.
   * @returns Whether the host accepted the state change.
   */
  async resolveComment(commentId: string, resolved: boolean): Promise<boolean> {
    const result = await this.api.resolveComment({ commentId, resolved, actorId: this.screen.actorId ?? 'owner' })
    if (!result.ok) { this.fail(result.error.message); return false }
    await this.refresh()
    return true
  }

  /**
   * Mark a comment deleted while retaining the discussion and its replies.
   * @param commentId - Comment to remove.
   * @returns Whether the host accepted the deletion.
   */
  async deleteComment(commentId: string): Promise<boolean> {
    const result = await this.api.deleteComment({ commentId, actorId: this.screen.actorId ?? 'owner' })
    if (!result.ok) { this.fail(result.error.message); return false }
    await this.refresh()
    return true
  }

  /**
   * Set a block’s presentation color.
   * @param blockId - block.
   * @param color - CSS foreground color.
   * @param backgroundColor - optional CSS background color.
   */
  async colorBlock(blockId: string, color: string, backgroundColor?: string): Promise<void> {
    const page = this.page()
    if (page === undefined) return
    const saved = await this.api.setBlockColor({
      pageId: page.id, blockId, color, ...(backgroundColor === undefined ? {} : { backgroundColor }),
    })
    if (!saved.ok) {
      this.fail(saved.error.message)
      return
    }
    await this.refresh()
  }

  /**
   * Append a weighted item to the current task plan.
   * @param title - plan item title.
   * @param weight - completion weight.
   * @param parentId - optional parent plan item.
   * @param pageId - explicit managed task; omitted uses the open page.
   */
  async addPlanItem(title: string, weight: number, parentId: string | null, pageId?: string): Promise<void> {
    const page = pageId === undefined ? this.page() : this.screen.snapshot?.pages.find(item => item.id === pageId)
    if (page === undefined || title.trim() === '') return
    const current = this.screen.snapshot?.planItems.filter(item => item.taskPageId === page.id) ?? []
    const revision = Math.max(0, ...current.map(item => item.planRevision))
    const live = current.filter(item => item.planRevision === revision && item.state !== 'dropped')
    const saved = await this.api.savePlan({
      taskPageId: page.id,
      items: [
        ...live.map(item => ({
          title: item.title,
          weight: item.weight,
          countable: item.id === parentId ? false : item.countable,
          parentIndex:
            item.parentItemId === null ? null : live.findIndex(parent => parent.id === item.parentItemId),
          orderKey: item.orderKey,
        })),
        {
          title,
          weight,
          countable: true,
          parentIndex: parentId === null ? null : live.findIndex(item => item.id === parentId),
          orderKey: new Date().toISOString(),
        },
      ],
      dependsOn:
        this.screen.snapshot?.dependencies
          .filter(edge => edge.fromTaskPageId === page.id)
          .map(edge => edge.toTaskPageId) ?? [],
    })
    if (!saved.ok) {
      this.fail(saved.error.message)
      return
    }
    await this.refresh()
  }

  /**
   * Record human acceptance of a plan item.
   * @param itemId - plan item.
   */
  async acceptPlan(itemId: string): Promise<void> {
    const saved = await this.api.acceptPlanItem({ itemId, acceptedBy: this.screen.actorId ?? 'owner' })
    if (!saved.ok) {
      this.fail(saved.error.message)
      return
    }
    await this.refresh()
  }

  /**
   * Exclude a plan item from progress.
   * @param itemId - plan item to remove from the denominator.
   */
  async dropPlan(itemId: string): Promise<void> {
    const saved = await this.api.dropPlanItem({ itemId })
    if (!saved.ok) {
      this.fail(saved.error.message)
      return
    }
    await this.refresh()
  }

  /**
   * Cancel a task with an explicit reason.
   * @param reason - required cancel reason.
   * @param pageId - explicit managed task; omitted uses the open page.
   * @returns Whether cancellation was saved.
   */
  async cancel(reason: string, pageId?: string): Promise<boolean> {
    const page = pageId === undefined ? this.page() : this.screen.snapshot?.pages.find(item => item.id === pageId)
    if (page === undefined) return false
    const saved = await this.api.cancelTask({
      pageId: page.id,
      reason,
      actorId: this.screen.actorId ?? 'owner',
    })
    if (!saved.ok) {
      this.fail(saved.error.message)
      return false
    }
    await this.refresh()
    return true
  }

  /**
   * Reopen a task with an explicit reason.
   * @param reason - required reopen reason.
   * @param pageId - explicit managed task; omitted uses the open page.
   */
  async reopen(reason: string, pageId?: string): Promise<void> {
    const page = pageId === undefined ? this.page() : this.screen.snapshot?.pages.find(item => item.id === pageId)
    if (page === undefined) return
    const saved = await this.api.reopenTask({ pageId: page.id, reason })
    if (!saved.ok) {
      this.fail(saved.error.message)
      return
    }
    await this.refresh()
  }

  /**
   * Change the current space’s archive state.
   * @param archived - whether the space leaves the ordinary list.
   */
  async archiveSpace(archived: boolean): Promise<void> {
    const spaceId = this.screen.spaceId
    if (spaceId === null) return
    const saved = await this.api.setArchived({ spaceId, archived })
    if (!saved.ok) {
      this.fail(saved.error.message)
      return
    }
    await this.refresh()
  }

  /**
   * Search pages with type, parent, and time constraints.
   * @param query - search text.
   * @param createdBy - member filter.
   * @param parentId - page filter.
   * @param since - earliest update.
   */
  async findFiltered(
    query: string,
    createdBy: string | null,
    parentId: string | null,
    since: string | null,
  ): Promise<void> {
    const spaceId = this.screen.spaceId
    if (spaceId === null) return
    const found = await this.api.search({
      spaceId,
      query,
      actorId: this.screen.actorId,
      ...(createdBy === null ? {} : { createdBy }),
      ...(parentId === null ? {} : { parentId }),
      ...(since === null ? {} : { since }),
    })
    if (!found.ok) {
      this.fail(found.error.message)
      return
    }
    this.replace({ ...this.screen, hits: found.value.hits.map(hit => hit.pageId) })
  }

  /**
   * Report whether the open page has unsaved edits.
   * @param dirty - the editor has text that is not saved yet.
   */
  async markDirty(dirty: boolean): Promise<void> {
    const page = this.page()
    if (page === undefined) return
    await this.api.setDirty({ pageId: page.id, dirty })
  }

  /**
   * Store filter, sort, and group on the open database view.
   * @param patch - view fields.
   * @param create - create a new view without changing the current selection until saved.
   * @returns whether the view was saved.
   */
  async saveDatabaseView(patch: {
    name?: string
    kind?: 'table' | 'board' | 'calendar' | 'list' | 'gallery' | 'timeline' | 'chart' | 'form' | 'dashboard'
    filterPropertyId: string | null
    filterEquals: string | null
    sortPropertyId: string | null
    groupPropertyId: string | null
    showAssignee?: boolean
    titleName?: string | null
    titleIcon?: string | null
    chartType?: 'bar' | 'line' | 'donut'
    chartPropertyId?: string | null
  }, create = false): Promise<boolean> {
    const page = this.page()
    const spaceId = this.screen.spaceId
    if (page === undefined || spaceId === null) return false
    const current = this.screen.snapshot?.views.find(
      view => !create && view.id === this.screen.selectedViewId && view.databasePageId === page.id,
    )
    const saved = await this.api.saveView({
      spaceId,
      actorId: this.screen.actorId ?? 'owner',
      databasePageId: page.id,
      ...(current === undefined ? {} : { viewId: current.id }),
      name: patch.name ?? current?.name ?? page.title,
      kind: patch.kind ?? current?.kind ?? 'table',
      filterPropertyId: patch.filterPropertyId,
      filterEquals: patch.filterEquals,
      sortPropertyId: patch.sortPropertyId,
      groupPropertyId: patch.groupPropertyId,
      showAssignee: patch.showAssignee ?? current?.showAssignee ?? false,
      titleName: patch.titleName === undefined ? current?.titleName ?? null : patch.titleName,
      titleIcon: patch.titleIcon === undefined ? current?.titleIcon ?? null : patch.titleIcon,
      chartType: patch.chartType ?? current?.chartType ?? 'bar',
      chartPropertyId: patch.chartPropertyId === undefined ? current?.chartPropertyId ?? null : patch.chartPropertyId,
    })
    if (!saved.ok) {
      this.fail(saved.error.message)
      return false
    }
    this.screen = { ...this.screen, selectedViewId: saved.value.view.id }
    await this.refresh()
    return true
  }

  /**
   * Select a saved view or prepare a new database view.
   * @param viewId - selected named database view, or null to create one.
   */
  selectDatabaseView(viewId: string | null): void {
    this.replace({ ...this.screen, selectedViewId: viewId })
  }

  /**
   * Prepare sharing and retain the exact request for confirmation.
   * @param level - share level.
   * @param granteeId - person or agent.
   * @param pinRevisionId - pinned revision, or null.
   * @param expiresAt - expiry, or null.
   * @param previewId - confirmation id, or null.
   */
  async sharePage(
    level: 'interact' | 'edit' | 'full',
    granteeId: string,
    pinRevisionId: string | null,
    expiresAt: string | null,
    previewId: string | null,
  ): Promise<void> {
    const page = this.page()
    if (page === undefined) return
    const request = {
      pageId: page.id, granteePrincipalId: granteeId, level, expiresAt, pinRevisionId,
      actorId: this.screen.actorId ?? 'owner',
    }
    await this.mutate('share', token => this.api.sharePage({ ...request, previewId: token }), previewId)
  }

  private failConfirmation(previewId: string, message: string): void {
    const operation = this.confirmations.get(previewId)
    if (operation === undefined) return
    operation.dialog = { ...operation.dialog, pending: false, error: message }
    this.fail(message)
    if (this.screen.confirmation?.previewId === previewId) this.replace({ ...this.screen, confirmation: operation.dialog })
  }

  /** Confirm the exact operation returned by the host preview; failures require a fresh review. */
  async confirmOperation(): Promise<void> {
    const pending = this.screen.confirmation
    if (pending === null || (pending.error !== undefined || pending.issue !== undefined)) return
    const active = this.confirmationWrites.get(pending.previewId)
    if (active !== undefined) return active
    const operation = this.confirmations.get(pending.previewId)
    if (operation === undefined) return
    operation.dialog = { ...operation.dialog, pending: true }
    this.replace({ ...this.screen, confirmation: operation.dialog })
    const task = Promise.resolve().then(async () => {
      if (!this.confirmations.has(pending.previewId) || (this.screen.actorId ?? 'owner') !== operation.actorId) {
        this.finishConfirmation(pending.previewId)
        return
      }
      await operation.run()
    }).catch((error: unknown) => {
      this.failConfirmation(pending.previewId, error instanceof Error ? error.message : String(error))
    }).finally(() => {
      this.confirmationWrites.delete(pending.previewId)
      const remaining = this.confirmations.get(pending.previewId)
      if (remaining?.dialog.pending) {
        remaining.dialog = { ...remaining.dialog, pending: false }
        if (this.screen.confirmation?.previewId === pending.previewId) this.replace({ ...this.screen, confirmation: remaining.dialog })
      }
    })
    this.confirmationWrites.set(pending.previewId, task)
    await task
  }

  private abandonConfirmations(): void {
    this.executionGeneration++
    for (const operation of this.confirmations.values()) operation.cancel?.()
    const documentDrafts = { ...this.screen.documentDrafts }
    for (const [pageId, draft] of Object.entries(documentDrafts)) {
      if (draft.status === 'confirmation') documentDrafts[pageId] = { ...draft, status: 'error', error: null }
    }
    this.documentActors.clear()
    this.confirmations.clear()
    this.executionTaskId = null
    this.replace({ ...this.screen, documentDrafts, confirmation: null, executionPageId: null, executionCreatedPageId: null,
      executionSelection: null, resources: {} })
  }

  /** Dismiss a pending host confirmation. */
  async dismissConfirmation(): Promise<void> {
    const pending = this.screen.confirmation
    if (pending === null || pending.pending) return
    const operation = this.confirmations.get(pending.previewId)
    if (operation === undefined) return
    if (pending.error !== undefined) {
      this.finishConfirmation(pending.previewId)
      await this.refresh()
      return
    }
    const rejected = await this.api.rejectPreview({
      spaceId: operation.spaceId,
      previewId: pending.previewId,
      actorId: operation.actorId,
    })
    if (!rejected.ok) {
      this.fail(rejected.error.message)
      return
    }
    const draft = this.screen.documentDrafts[pending.targetId]
    if (draft?.status === 'confirmation') this.setDocumentDraft(pending.targetId, { ...draft, status: 'error', error: null })
    operation.cancel?.()
    this.finishConfirmation(pending.previewId)
  }

  /**
   * Upload a local file as a page.
   * @param file - local file stored as a page.
   * @param parentPageId - explicit attachment owner, independent of the current navigation selection.
   * @returns the created page id, or null after a reported failure.
   */
  async uploadFile(file: File, parentPageId?: string): Promise<string | null> {
    const spaceId = this.screen.spaceId
    const actorId = this.screen.actorId
    const page = this.page()
    if (spaceId === null) return null
    const data = await file.arrayBuffer()
    if (spaceId !== this.screen.spaceId || actorId !== this.screen.actorId) return null
    const bytes = new Uint8Array(data)
    let binary = ''
    for (const byte of bytes) binary += String.fromCharCode(byte)
    const saved = await this.api.uploadPage({
      spaceId,
      parentId: parentPageId ?? page?.id ?? null,
      fileName: file.name,
      mediaType: file.type || 'application/octet-stream',
      data: btoa(binary),
      actorId,
    })
    if (!saved.ok) {
      this.fail(saved.error.message)
      return null
    }
    await this.refresh()
    return saved.value.pageId
  }

  /**
   * Upload a discussion attachment without changing the open document.
   * @param file - File explicitly selected by the author.
   * @param pageId - Page retained by the comment composer.
   * @returns The uploaded page's fixed revision and display metadata, or null on failure.
   */
  async uploadCommentAttachment(file: File, pageId: string): Promise<{
    pageId: string
    revisionId: string
    title: string
    mediaType: string
  } | null> {
    const actorId = this.screen.actorId ?? 'owner'
    const spaceId = this.screen.spaceId
    const bytes = new Uint8Array(await file.arrayBuffer())
    if (actorId !== (this.screen.actorId ?? 'owner') || spaceId !== this.screen.spaceId) return null
    let binary = ''
    for (const byte of bytes) binary += String.fromCharCode(byte)
    const uploaded = await this.api.uploadCommentAttachment({
      pageId, actorId, fileName: file.name, mediaType: file.type || 'application/octet-stream', data: btoa(binary),
    })
    if (actorId !== (this.screen.actorId ?? 'owner') || spaceId !== this.screen.spaceId) return null
    if (!uploaded.ok) { this.fail(uploaded.error.message); return null }
    await this.refresh()
    return uploaded.value
  }

  /**
   * Read the fixed attachment revision with the current person's authorization.
   * @param pageId - Attachment page.
   * @param revisionId - Revision retained by the comment.
   * @returns Preview content, or null after a reported failure or account change.
   */
  async readCommentAttachment(pageId: string, revisionId: string): Promise<SpaceBodyValue | null> {
    const actorId = this.screen.actorId ?? 'owner'
    const spaceId = this.screen.spaceId
    const result = await this.api.readCommentAttachment({ pageId, revisionId, actorId })
    if ((this.screen.actorId ?? 'owner') !== actorId || this.screen.spaceId !== spaceId) return null
    if (!result.ok) { this.fail(result.error.message); return null }
    return result.value
  }

  /**
   * Convert the open page through the host converter.
   * @param mediaType - target type.
   */
  async convert(mediaType: string): Promise<void> {
    const page = this.page()
    if (page === undefined) return
    const request = { pageId: page.id, expectedHeadId: page.headRevisionId, mediaType, actorId: this.screen.actorId ?? 'owner' }
    await this.mutate('edit', previewId => this.api.convertPage({ ...request, previewId }))
  }

  /**
   * Remove a recorded citation.
   * @param referenceId - citation to remove.
   */
  async uncite(referenceId: string): Promise<void> {
    const saved = await this.api.uncite({ referenceId, actorId: this.screen.actorId ?? 'owner' })
    if (!saved.ok) {
      this.fail(saved.error.message)
      return
    }
    await this.refresh()
  }

  /**
   * Copy the open page into another space after confirmation.
   * @param targetSpaceId - destination space.
   * @param previewId - confirmation id, or null.
   */
  async copyAcross(targetSpaceId: string, previewId: string | null): Promise<void> {
    const page = this.page()
    if (page === undefined) return
    const request = { pageId: page.id, targetSpaceId, parentId: null, actorId: this.screen.actorId ?? 'owner' }
    await this.mutate('copy', token => this.api.crossSpaceCopy({ ...request, previewId: token }), previewId)
  }

  /**
   * Delete a mounted original after host confirmation.
   * @param previewId - confirmation id, or null.
   */
  async deleteOriginal(previewId: string | null): Promise<void> {
    const page = this.page()
    if (page === undefined) return
    const request = { pageId: page.id, actorId: this.screen.actorId ?? 'owner' }
    await this.mutate('delete', token => this.api.deleteOriginal({ ...request, previewId: token }), previewId)
  }

  /**
   * Update the selected agent’s explicit page permissions.
   * @param patch - work set fields.
   * @param agentId - explicit member, or the agent represented by the current page when omitted.
   * @param scope - identity captured before queuing a member edit; mismatches cancel its admission.
   * @returns whether the authorized selection was stored.
   */
  async saveWorkSet(patch: {
    executionRootPageId?: string | null
    readablePageIds: readonly string[]
    writablePageIds: readonly string[]
    searchRootIds: readonly string[]
    includeChildren: boolean
    followReferences: boolean
    toolPreset: string
    maxTokens: number | null
    instruction: string | null
  }, agentId?: string, scope?: { spaceId: string | null; actorId: string }): Promise<boolean> {
    if (scope !== undefined && (scope.spaceId !== this.screen.spaceId || scope.actorId !== (this.screen.actorId ?? 'owner'))) return false
    const page = this.page()
    const spaceId = this.screen.spaceId
    const agent = this.screen.snapshot?.agents.find(item => agentId === undefined ? item.pageId === page?.id : item.id === agentId)
    if (spaceId === null || agent === undefined) return false
    const saved = await this.api.bindWorkSet({
      spaceId,
      actorId: this.screen.actorId ?? 'owner',
      agentId: agent.id,
      ...patch,
    })
    if (!saved.ok) {
      this.fail(saved.error.message)
      return false
    }
    await this.refresh()
    return true
  }

  /**
   * Trash selected pages through the host batch operation.
   * @param pageIds - pages to trash together.
   */
  async batchTrash(pageIds: readonly string[]): Promise<void> {
    const spaceId = this.screen.spaceId
    if (spaceId === null) return
    const saved = await this.api.batch({
      spaceId,
      actorId: this.screen.actorId ?? 'owner',
      ops: pageIds.map(pageId => ({ kind: 'trash' as const, pageId })),
    })
    if (!saved.ok) {
      this.fail(saved.error.message)
      return
    }
    await this.refresh()
    if (saved.value.status !== 'succeeded')
      this.replace({
        ...this.screen,
        error: saved.value.items.map(item => `${item.status} ${item.message}`).join(' '),
      })
  }

  /**
   * Create a subordinate agent.
   * @param parentAgentId - agent that creates the next one.
   * @param name - new name.
   */
  async spawnAgent(parentAgentId: string, name: string): Promise<void> {
    const saved = await this.api.spawnAgent({ parentAgentId, name, duty: name })
    if (!saved.ok) {
      this.fail(saved.error.message)
      return
    }
    await this.refresh()
  }

  /**
   * Send a message from one agent to another.
   * @param fromAgentId - sender.
   * @param toAgentId - receiver.
   * @param text - message.
   */
  async sendAgent(fromAgentId: string, toAgentId: string, text: string): Promise<void> {
    const saved = await this.api.sendAgentMessage({ fromAgentId, toAgentId, text })
    if (!saved.ok) {
      this.fail(saved.error.message)
      return
    }
    await this.refresh()
  }

  /**
   * Exchange a SAML assertion for a space credential.
   * @param samlResponse - signed response.
   */
  async loginSaml(samlResponse: string): Promise<void> {
    const spaceId = this.screen.spaceId
    if (spaceId === null) return
    const saved = await this.api.loginSaml({ spaceId, samlResponse })
    if (!saved.ok) {
      this.fail(saved.error.message)
      return
    }
    await this.refresh()
  }

  /** Pull the space directory. */
  async syncDirectory(): Promise<void> {
    const spaceId = this.screen.spaceId
    if (spaceId === null) return
    const saved = await this.api.syncDirectory({ spaceId })
    if (!saved.ok) {
      this.fail(saved.error.message)
      return
    }
    await this.refresh()
  }

  /**
   * Submit a database form as a new row page.
   * @param title - new database row.
   * @param values - submitted property values.
   */
  async submitRow(title: string, values: readonly { propertyId: string; text: string }[]): Promise<void> {
    const page = this.page()
    if (page === undefined || title.trim() === '') return
    const saved = await this.api.submitForm({
      databasePageId: page.id,
      title,
      values,
      actorId: this.screen.actorId,
    })
    if (!saved.ok) {
      this.fail(saved.error.message)
      return
    }
    await this.refresh()
  }

  /** Purge trash older than 30 days. */
  async sweep(): Promise<void> {
    const spaceId = this.screen.spaceId
    if (spaceId === null) return
    const saved = await this.api.sweepTrash({ spaceId, now: new Date().toISOString() })
    if (!saved.ok) {
      this.fail(saved.error.message)
      return
    }
    await this.refresh()
  }

  /**
   * Insert one slash-command block.
   * @param command - text after the slash.
   */
  async slash(command: string): Promise<void> {
    const page = this.page()
    if (page === undefined) return
    const block = slashBlock(command, page.id)
    if (block === null) return
    const blocks = [
      ...(this.screen.snapshot?.revisions.find(item => item.id === page.headRevisionId)?.blocks ?? []),
      block,
    ]
    await this.replaceBlocks(blocks)
  }

  /**
   * Write one page property against the value loaded by its editor.
   * @param pageId - page owning the value.
   * @param propertyId - property definition.
   * @param text - edited value.
   * @param expectedText - value loaded when editing began; null means no stored value.
   * @returns whether the edit committed without a conflict.
   */
  async setCell(pageId: string, propertyId: string, text: string, expectedText: string | null): Promise<boolean> {
    const request = { pageId, propertyId, text, expectedText, actorId: this.screen.actorId ?? 'owner' }
    const identity = this.identityGeneration
    this.replace({ ...this.screen, cellDrafts: { ...this.screen.cellDrafts,
      [pageId]: { ...this.screen.cellDrafts[pageId], [propertyId]: { text, expectedText } } } })
    const saved = await this.commitEdit(pageId, previewId => this.api.setProperty({ ...request, previewId }))
    if (identity !== this.identityGeneration) return false
    if (saved) this.discardCellDraft(pageId, propertyId)
    else this.replace({ ...this.screen, cellDrafts: { ...this.screen.cellDrafts,
      [pageId]: { ...this.screen.cellDrafts[pageId], [propertyId]: { text, expectedText } } } })
    return saved
  }

  /**
   * Release a failed cell draft when its editor explicitly restores the stored value.
   * @param pageId - record containing the property.
   * @param propertyId - property whose local edit was discarded.
   */
  discardCellDraft(pageId: string, propertyId: string): void {
    const fields = this.screen.cellDrafts[pageId]
    if (fields === undefined || fields[propertyId] === undefined) return
    const { [propertyId]: discarded, ...remaining } = fields
    if (discarded === undefined) return
    const { [pageId]: previous, ...otherPages } = this.screen.cellDrafts
    if (previous === undefined) return
    this.replace({ ...this.screen, cellDrafts: Object.keys(remaining).length === 0
      ? otherPages : { ...otherPages, [pageId]: remaining } })
  }

  /**
   * Execute the configured action for a database button.
   * @param pageId - row page.
   * @param propertyId - button property.
   */
  async executePropertyButton(pageId: string, propertyId: string): Promise<void> {
    const result = await this.api.executePropertyButton({ pageId, propertyId, actorId: this.screen.actorId ?? 'owner' })
    if (!result.ok) {
      this.fail(result.error.message)
      return
    }
    await this.refresh()
  }

  /** Add a row to the open database.
   * @param title - Title for the new row page.
   */
  async addRow(title = 'Untitled'): Promise<void> {
    const page = this.page()
    if (page === undefined) return
    const saved = await this.api.submitForm({
      databasePageId: page.id,
      title,
      values: [],
      actorId: this.screen.actorId,
    })
    if (!saved.ok) {
      this.fail(saved.error.message)
      return
    }
    await this.refresh()
  }

  /**
   * Add an editable record to a task or agent collection without leaving the current page.
   * @param parentPageId - page containing the collection, or null for the space root.
   * @param title - initial title, editable immediately after creation.
   * @param agentId - optional preselected responsible agent; this does not start execution.
   * @param kind - task for the task overview, otherwise a freeform content record.
   */
  async addCollectionRow(parentPageId: string | null, title: string, agentId?: string, kind: 'content' | 'task' = 'content'): Promise<void> {
    const spaceId = this.screen.spaceId
    if (spaceId === null) return
    const request = { spaceId, parentId: parentPageId, title, actorId: this.screen.actorId ?? 'owner',
      kind, bodyKind: 'prose' as const, mediaType: 'text/plain', text: '',
      ...(agentId === undefined ? {} : { assigneeAgentId: agentId }) }
    const key = JSON.stringify(request)
    const requestId = this.taskRequests.get(key) ?? randomUUID()
    this.taskRequests.set(key, requestId)
    const created = await this.api.createPage({ ...request, requestId })
    if (!created.ok) { this.fail(created.error.message); return }
    this.taskRequests.delete(key)
    await this.refresh()
  }

  /**
   * Upload clipboard or dropped media without embedding binary data in the document.
   * @param file - local media selected by the user.
   * @returns immutable resource reference, or null after a reported upload failure.
   */
  async uploadResource(file: File): Promise<{ uri: string; title: string; mediaType: string } | null> {
    const spaceId = this.screen.spaceId
    const mediaType = file.type || 'application/octet-stream'
    const bytes = new Uint8Array(await file.arrayBuffer())
    let binary = ''
    for (const byte of bytes) binary += String.fromCharCode(byte)
    const data = btoa(binary)
    const saved = await this.api.putBlob({ mediaType, data })
    if (!saved.ok) { this.fail(saved.error.message); return null }
    const uri = `space-blob:${saved.value.blobId}`
    if (spaceId === this.screen.spaceId) this.replace({ ...this.screen,
      resources: { ...this.screen.resources, [uri]: `data:${mediaType};base64,${data}` } })
    return { uri, title: file.name, mediaType }
  }

  private async resourcesFor(body: SpaceBodyValue | null): Promise<Record<string, string>> {
    const uris = new Set<string>()
    const visit = (value: unknown): void => {
      if (typeof value === 'string') {
        if (value.startsWith('space-blob:')) uris.add(value)
      } else if (Array.isArray(value)) {
        for (const item of value) visit(item)
      } else if (value !== null && typeof value === 'object') {
        for (const item of Object.values(value)) visit(item)
      }
    }
    visit(body)
    for (const draft of Object.values(this.screen.documentDrafts)) visit(draft.blocks)
    const resources: Record<string, string> = {}
    await Promise.all([...uris].map(async (uri) => {
      const cached = this.screen.resources[uri]
      if (cached !== undefined) { resources[uri] = cached; return }
      const blob = await this.api.blob({ blobId: uri.slice('space-blob:'.length) })
      if (blob.ok && blob.value !== null) resources[uri] = `data:${blob.value.mediaType};base64,${blob.value.data}`
    }))
    return resources
  }

  private async avatarsFor(
    agents: readonly (AgentRecord & { id: string })[],
    bindings: SpaceBindingsValue['bindings'],
    people: SpaceSnapshot['principals'],
  ): Promise<Record<string, string>> {
    const ids = new Set<string>()
    for (const avatar of [
      ...agents.map(agent => agent.avatar),
      ...bindings.map(binding => binding.avatar),
      ...bindings.flatMap(binding => binding.identityHistory?.flatMap(item => item.agent === null ? [] : [item.agent.avatar]) ?? []),
      ...people.flatMap(person => person.avatar === undefined ? [] : [person.avatar]),
    ]) {
      if (avatar.kind === 'image') ids.add(avatar.blobId)
    }
    const avatars: Record<string, string> = {}
    for (const blobId of ids) {
      const blob = await this.api.blob({ blobId })
      if (blob.ok && blob.value !== null)
        avatars[blobId] = `data:${blob.value.mediaType};base64,${blob.value.data}`
    }
    return avatars
  }

  private async read(pageId: string, revisionId: string): Promise<SpaceBodyValue | null> {
    const body = await this.api.readBody({ pageId, revisionId })
    return body.ok ? body.value : null
  }

  private page(): (PageRecord & { id: string }) | undefined {
    return this.screen.snapshot?.pages.find(page => page.id === this.screen.pageId)
  }

  private searchGeneration = 0
  private refreshGeneration = 0

  private fail(message: string): void {
    this.replace({ ...this.screen, status: 'error', error: message })
  }

  private replace(screen: SpaceScreen): void {
    this.screen = screen
    for (const listener of this.listeners) listener()
  }
}

function unitForMedia(mediaType: string): string {
  if (mediaType.includes('pdf')) return 'page'
  if (mediaType.startsWith('image/')) return 'rect'
  if (mediaType.startsWith('audio/') || mediaType.startsWith('video/')) return 'time'
  if (mediaType.includes('csv') || mediaType.includes('sheet')) return 'cell'
  if (
    mediaType.includes('javascript') ||
    mediaType.includes('typescript') ||
    mediaType.includes('python') ||
    mediaType.includes('json') ||
    mediaType.startsWith('text/x-')
  )
    return 'line'
  return mediaType.startsWith('text/') ? 'char' : 'none'
}

function slashBlock(command: string, pageId: string): SpaceBlock | null {
  const id = randomUUID()
  if (command === '待办' || command === 'todo') return { id, type: 'todo', checked: false, text: '' }
  if (command === '折叠' || command === 'toggle') return { id, type: 'toggle', text: '' }
  if (command === '标注' || command === 'callout') return { id, type: 'callout', tone: 'info', text: '' }
  if (command.startsWith('书签 ') || command.startsWith('bookmark ')) {
    const uri = command.split(' ').slice(1).join(' ')
    return { id, type: 'bookmark', uri, title: uri }
  }
  if (command.startsWith('按钮 ') || command.startsWith('button '))
    return { id, type: 'button', label: command.split(' ').slice(1).join(' '), action: null }
  if (command === '分栏' || command === 'columns') return { id, type: 'columns', left: '', right: '' }
  if (command === '表格' || command === 'table') return { id, type: 'table', rows: [['']] }
  if (command.startsWith('同步 ') || command.startsWith('synced ')) {
    const sourcePageId = command.split(' ')[1] ?? pageId
    return { id, type: 'synced', sourcePageId, blockId: id }
  }
  if (command.startsWith('嵌入 ') || command.startsWith('embed ')) {
    const agentId = command.split(' ')[1]
    if (agentId === undefined || agentId === '') return null
    return { id, type: 'agentEmbed', agentId }
  }
  if (command === '分割线' || command === 'divider') return { id, type: 'divider' }
  if (command === '公式' || command === 'formula') return { id, type: 'equation', text: '' }
  if (command === '图片' || command === 'image') return { id, type: 'image', uri: '', title: command }
  if (command === '视频' || command === 'video') return { id, type: 'video', uri: '' }
  if (command === '文件' || command === 'file') return { id, type: 'file', uri: '', title: command }
  if (
    command === '页面' ||
    command === 'page' ||
    command === '数据库' ||
    command === 'database' ||
    command === '图表' ||
    command === 'chart'
  ) {
    return { id, type: 'reference', pageId }
  }
  return null
}

/** Plain commands injected into the space presentation. */
export type SpaceActions = Omit<SpaceScreenStore, 'getSnapshot' | 'subscribe' | 'hasUnsavedChanges' | 'invalidateReferenceAccess'>

/**
   * Bind store commands for presentation components.
   * @param store - observable space data owner.
   * @returns bound user commands.
   */
export function createSpaceActions(store: SpaceScreenStore): SpaceActions {
  return {
    refresh: store.refresh.bind(store),
    createSpace: store.createSpace.bind(store),
    selectSpace: store.selectSpace.bind(store),
    selectPage: store.selectPage.bind(store),
    beginReferenceNavigation: () => store.beginReferenceNavigation(),
    isReferenceNavigationCurrent: token => store.isReferenceNavigationCurrent(token),
    referenceRevision: pageId => store.referenceRevision(pageId),
    cancelReferenceNavigation: () =>{  store.cancelReferenceNavigation() },
    navigate: store.navigate.bind(store),
    navigateReference: store.navigateReference.bind(store),
    setView: store.setView.bind(store),
    createPage: store.createPage.bind(store),
    createLinkedPage: store.createLinkedPage.bind(store),
    createExternalPage: store.createExternalPage.bind(store),
    nest: store.nest.bind(store),
    rename: store.rename.bind(store),
    renamePage: store.renamePage.bind(store),
    updateTitleDraft: store.updateTitleDraft.bind(store),
    discardTitleDraft: store.discardTitleDraft.bind(store),
    save: store.save.bind(store),
    saveDocument: store.saveDocument.bind(store),
    retryDocument: store.retryDocument.bind(store),
    discardDocumentDraft: store.discardDocumentDraft.bind(store),
    comment: store.comment.bind(store),
    saveAgent: store.saveAgent.bind(store),
    transition: store.transition.bind(store),
    setTeamSelection: store.setTeamSelection.bind(store),
    createTeamTask: store.createTeamTask.bind(store),
    applyTeamProject: store.applyTeamProject.bind(store),
    editTeamProject: store.editTeamProject.bind(store),
    saveTeamProject: store.saveTeamProject.bind(store),
    discardTeamProject: store.discardTeamProject.bind(store),
    applyTeamPlan: store.applyTeamPlan.bind(store),
    relateTeamTask: store.relateTeamTask.bind(store),
    uploadResource: store.uploadResource.bind(store),
    uploadAvatar: store.uploadAvatar.bind(store),
    browseProject: store.browseProject.bind(store),
    toggleProjectDirectory: store.toggleProjectDirectory.bind(store),
    reloadProjectDirectory: store.reloadProjectDirectory.bind(store),
    openProjectFile: store.openProjectFile.bind(store),
    openProjectPath: store.openProjectPath.bind(store),
    dismissProjectFileNotice: store.dismissProjectFileNotice.bind(store),
    downloadProjectFile: store.downloadProjectFile.bind(store),
    loadProjectHistory: store.loadProjectHistory.bind(store),
    checkpointProjectFile: store.checkpointProjectFile.bind(store),
    editProjectFile: store.editProjectFile.bind(store),
    saveProjectFile: store.saveProjectFile.bind(store),
    discardProjectFile: store.discardProjectFile.bind(store),
    closeProjectFile: store.closeProjectFile.bind(store),
    cancelProjectClose: store.cancelProjectClose.bind(store),
    confirmProjectClose: store.confirmProjectClose.bind(store),
    adopt: store.adopt.bind(store),
    trash: store.trash.bind(store),
    untrash: store.untrash.bind(store),
    duplicate: store.duplicate.bind(store),
    favorite: store.favorite.bind(store),
    setDue: store.setDue.bind(store),
    setTags: store.setTags.bind(store),
    setAcl: store.setAcl.bind(store),
    find: store.find.bind(store),
    loadRevisionHistory: store.loadRevisionHistory.bind(store),
    loadRevisionDetail: store.loadRevisionDetail.bind(store),
    releaseRevisionDetail: store.releaseRevisionDetail.bind(store),
    closeRevisionHistory: store.closeRevisionHistory.bind(store),
    restore: store.restore.bind(store),
    grant: store.grant.bind(store),
    revoke: store.revoke.bind(store),
    invite: store.invite.bind(store),
    login: store.login.bind(store),
    startRun: store.startRun.bind(store),
    submitTask: store.submitTask.bind(store),
    prepareRecordRun: store.prepareRecordRun.bind(store),
    requestRevision: store.requestRevision.bind(store),
    dismissExecution: store.dismissExecution.bind(store),
    taskSessions: store.taskSessions.bind(store),
    addCollectionRow: store.addCollectionRow.bind(store),
    accept: store.accept.bind(store),
    createDatabase: store.createDatabase.bind(store),
    resolve: store.resolve.bind(store),
    appearance: store.appearance.bind(store),
    signOut: store.signOut.bind(store),
    assign: store.assign.bind(store),
    replaceBlocks: store.replaceBlocks.bind(store),
    saveAgreement: store.saveAgreement.bind(store),
    saveTaskObjective: store.saveTaskObjective.bind(store),
    retryAgreement: store.retryAgreement.bind(store),
    discardAgreement: store.discardAgreement.bind(store),
    addDatabaseProperty: store.addDatabaseProperty.bind(store),
    savePageProperty: store.savePageProperty.bind(store),
    removePageProperty: store.removePageProperty.bind(store),
    addAutomation: store.addAutomation.bind(store),
    configurePropertyButton: store.configurePropertyButton.bind(store),
    openAgentConversation: store.openAgentConversation.bind(store),
    createAgentTask: store.createAgentTask.bind(store),
    saveSettings: store.saveSettings.bind(store),
    removeMember: store.removeMember.bind(store),
    setRole: store.setRole.bind(store),
    mountDirectory: store.mountDirectory.bind(store),
    unmount: store.unmount.bind(store),
    refreshExternal: store.refreshExternal.bind(store),
    markInbox: store.markInbox.bind(store),
    setAudience: store.setAudience.bind(store),
    editComment: store.editComment.bind(store),
    prepareComment: store.prepareComment.bind(store),
    resolveComment: store.resolveComment.bind(store),
    deleteComment: store.deleteComment.bind(store),
    uploadCommentAttachment: store.uploadCommentAttachment.bind(store),
    readCommentAttachment: store.readCommentAttachment.bind(store),
    colorBlock: store.colorBlock.bind(store),
    addPlanItem: store.addPlanItem.bind(store),
    acceptPlan: store.acceptPlan.bind(store),
    dropPlan: store.dropPlan.bind(store),
    cancel: store.cancel.bind(store),
    reopen: store.reopen.bind(store),
    archiveSpace: store.archiveSpace.bind(store),
    findFiltered: store.findFiltered.bind(store),
    markDirty: store.markDirty.bind(store),
    saveDatabaseView: store.saveDatabaseView.bind(store),
    selectDatabaseView: store.selectDatabaseView.bind(store),
    sharePage: store.sharePage.bind(store),
    confirmOperation: store.confirmOperation.bind(store),
    dismissConfirmation: store.dismissConfirmation.bind(store),
    uploadFile: store.uploadFile.bind(store),
    convert: store.convert.bind(store),
    uncite: store.uncite.bind(store),
    copyAcross: store.copyAcross.bind(store),
    deleteOriginal: store.deleteOriginal.bind(store),
    editMemberDraft: store.editMemberDraft.bind(store),
    beginMemberDraft: store.beginMemberDraft.bind(store),
    finishMemberDraft: store.finishMemberDraft.bind(store),
    saveWorkSet: store.saveWorkSet.bind(store),
    batchTrash: store.batchTrash.bind(store),
    spawnAgent: store.spawnAgent.bind(store),
    sendAgent: store.sendAgent.bind(store),
    loginSaml: store.loginSaml.bind(store),
    syncDirectory: store.syncDirectory.bind(store),
    submitRow: store.submitRow.bind(store),
    sweep: store.sweep.bind(store),
    slash: store.slash.bind(store),
    setCell: store.setCell.bind(store),
    discardCellDraft: store.discardCellDraft.bind(store),
    executePropertyButton: store.executePropertyButton.bind(store),
    addRow: store.addRow.bind(store),
  }
}
