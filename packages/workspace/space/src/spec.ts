/**
 * Durable schemas for the product space ledger.
 * @module @moonweaveai/orsus-space/src/spec
 */

import { z } from 'zod'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import { defineDomain, domainTable } from '@moonweaveai/orsus-storage-domain'
import { runExecutionResource, runArtifactRecord } from './run-resources.ts'
import { taskEvidenceCandidateRecord, taskEvidenceInputPin, taskEvidenceInputBinding, TaskEvidenceCandidateId,
  type TaskEvidenceCandidateRecord } from './task-candidate.ts'
import { taskEvidenceReadRecord, type TaskEvidenceReadId, type TaskEvidenceReadRecord } from './task-evidence-read.ts'
import { nativeCommandRecord } from './native-command-spec.ts'
import { publicCommentRecord, publicDocumentLinkDigest, publicDocumentLinkRecord } from './public-document-link-record.ts'
import { acceptanceEventRecord, acceptanceEventAckRecord,
  type AcceptanceEventId, type AcceptanceEventRecord, type AcceptanceEventAckId, type AcceptanceEventAckRecord } from './acceptance-outbox-records.ts'
import { projectRecord, structuredPlanRecord, taskRelationsRecord } from './workstreams.ts'
import { TASK_STATUSES } from './tasks.ts'
import { deliveryBaselineRecord, deliveryAcceptanceRecord, projectDeliveryRefs } from './delivery-baseline-records.ts'
import { verificationTargetRecord, verificationCaseRecord, verificationAttachmentRecord, verificationAttemptRecord,
  verificationAliasRecord, verificationResultRecord,
  VerificationTargetId, VerificationCaseId, VerificationAttachmentId, VerificationAttemptId,
  type VerificationTargetRecord, type VerificationCaseRecord, type VerificationAttachmentRecord,
  type VerificationAttemptRecord } from './verification-records.ts'
import { referenceRecord, referenceRelationRecord, referenceClaimRecord, referenceAliasRecord, referenceMigrationRecord,
  ReferenceRelationId, ReferenceClaimId, type ReferenceRelationRecord, type ReferenceClaimRecord } from './reference-spec.ts'
export { referenceRecord } from './reference-spec.ts'
import { proseBlock, databasePropertyTypes } from './public-types.ts'
import type { ViewConfig } from './view-config.ts'
import { accessRequestRecord } from './access-requests.ts'

export { proseBlock } from './public-types.ts'

const id = z.string().min(1)

/** Membership roles accepted from durable records, including the former viewer spelling. */
export const memberRole = z.preprocess(
  value => value === 'viewer' ? 'guest' : value,
  z.enum(['owner', 'admin', 'member', 'guest']),
)

/** Per-operation policy for requesting explicit confirmation. */
export const confirmPolicy = z.object({
  purge: z.enum(['auto', 'confirm']),
  share: z.enum(['auto', 'confirm']),
  publish: z.enum(['auto', 'confirm']),
  crossSpace: z.enum(['auto', 'confirm']),
  edit: z.enum(['auto', 'confirm']),
  move: z.enum(['auto', 'confirm']),
  restore: z.enum(['auto', 'confirm']),
})

/**
 * Default confirmation policy. Destructive and outward operations ask first.
 * @returns the initial policy for a new space.
 */
export function defaultConfirm(): z.infer<typeof confirmPolicy> {
  return { purge: 'confirm', share: 'confirm', publish: 'confirm', crossSpace: 'confirm', edit: 'auto', move: 'auto', restore: 'auto' }
}

const boardWipLimit = z.number().int().positive().max(Number.MAX_SAFE_INTEGER).nullable()

/** Space access defaults, directory integration, billing, and confirmation settings. */
export const spaceSettings = z.object({
  icon: z.string().max(100).nullable().optional(),
  accent: z.enum(['indigo', 'violet', 'teal', 'green', 'amber', 'rose']).optional(),
  purpose: z.string().max(200).optional(),
  /** Display-only Work board capacity by lane. Null leaves that lane unrestricted. */
  boardWipLimits: z.object({ todo: boardWipLimit, active: boardWipLimit, review: boardWipLimit, done: boardWipLimit }).optional(),
  revision: z.number().int().positive(),
  memberCanReadInherited: z.boolean(),
  memberCanWriteOwn: z.boolean(),
  orgStructureMinRole: z.enum(['admin', 'owner']),
  /** Lowest role that creates and changes projects. Absent reads as `member`; guests never qualify. */
  projectMinRole: z.exactOptional(z.enum(['member', 'admin', 'owner'])),
  agentDefaultRead: z.literal('none'),
  guestDefaultRead: z.literal('none'),
  agentMayStartRuns: z.boolean(),
  confirm: confirmPolicy,
  /** Region name recorded for this space. Empty until an operator sets it. */
  residency: z.string().default(''),
  /** SAML metadata URL. Empty means space passwords remain the sign-in. */
  samlMetadataUrl: z.string().default(''),
  /** SCIM endpoint. Empty means members are invited in this space. */
  scimEndpoint: z.string().default(''),
  /** Bearer token for inbound SCIM user provisioning. Empty disables that entry. */
  scimToken: z.string().default(''),
  /** JSON directory this space pulls. Empty skips directory sync. */
  directoryUrl: z.string().default(''),
  /** Provider list price used when a model call does not include a fee. */
  inputUsdPerMillion: z.number().nonnegative().default(0),
  /** Provider list price used when a model call does not include a fee. */
  outputUsdPerMillion: z.number().nonnegative().default(0),
  auditEnabled: z.boolean().default(true),
})

/**
 * Settings written on a new space. `agentDefaultRead` stays `none`.
 * @returns the initial space settings.
 */
export function defaultSettings(): z.infer<typeof spaceSettings> {
  return {
    revision: 1,
    memberCanReadInherited: true,
    memberCanWriteOwn: true,
    orgStructureMinRole: 'admin',
    agentDefaultRead: 'none',
    guestDefaultRead: 'none',
    agentMayStartRuns: false,
    confirm: defaultConfirm(),
    residency: '',
    samlMetadataUrl: '',
    scimEndpoint: '',
    scimToken: '',
    directoryUrl: '',
    inputUsdPerMillion: 0,
    outputUsdPerMillion: 0,
    auditEnabled: true,
  }
}

/** Space identity, lifecycle, mount association, and settings. */
export const spaceRecord = z.object({
  /** Logical space revision, independent of the settings-only optimistic revision. */
  revision: z.number().int().positive().default(1),
  /** Stable default home page; legacy spaces retain their root-page presentation when absent. */
  homeNodeId: id.nullable().default(null),
  title: z.string().min(1).max(200),
  /** `automatic` titles follow the interface language until someone renames the space. */
  titleSource: z.enum(['automatic', 'manual']).default('manual'),
  /** Directory workspace this space mounts. Null when the space has no project. */
  mountWorkspaceId: z.string().nullable(),
  /** Archived spaces stay stored and leave the ordinary list. */
  deleted: z.object({ at: z.string(), wasArchived: z.boolean() }).nullable().optional(),
  archived: z.boolean(),
  lifecycle: z.enum(['active', 'archived']).default('active'),
  archivedAt: z.string().nullable().default(null),
  archivedBy: z.string().nullable().default(null),
  createdBy: z.string().nullable().default(null),
  /** Uppercase task key prefix such as `CAN`; absent derives the prefix from the title when the first task is keyed. */
  taskKeyPrefix: z.exactOptional(z.string().regex(/^[A-Z][A-Z0-9]{1,7}$/)),
  /** Last task number issued in this Space. Never decreases, so a key is not reissued after its task is trashed or purged. */
  lastTaskNumber: z.exactOptional(z.number().int().nonnegative()),
  settings: spaceSettings.default(defaultSettings),
  createdAt: z.string(),
  updatedAt: z.string(),
})

/**
 * Normalize a page title to satisfy {@link pageRecord}'s maximum length while preserving empty titles
 * (which let every UI locale render its own untitled placeholder).
 * @param raw - raw candidate title string.
 * @returns title bounded to 300 characters.
 */
export function normalizePageTitle(raw: string): string {
  return raw.length <= 300 ? raw : raw.slice(0, 300)
}

/** Mutable page metadata and the current immutable revision pointer. */
export const pageRecord = z.object({
  /** Logical project metadata committed with this page; absent on ordinary and legacy pages. */
  project: projectRecord.optional(),
  spaceId: id,
  title: z.preprocess(
    value => (typeof value === 'string' ? normalizePageTitle(value) : value),
    z.string().max(300),
  ),
  kind: z.enum(['content', 'task', 'agent', 'organization']),
  parentId: id.nullable(),
  bodyKind: z.enum(['prose', 'file', 'mount-file', 'external', 'purged']),
  mediaType: z.string().min(1),
  /** Project-relative path when `bodyKind` is `mount-file`; otherwise null. */
  mountRelativePath: z.string().nullable(),
  /** Task status. Null when `kind` is not `task`. */
  status: z.enum(TASK_STATUSES).nullable(),
  /** Per-Space task key such as `CAN-142`, issued when the task page is created; absent on tasks created earlier. */
  taskKey: z.exactOptional(z.string().regex(/^[A-Z][A-Z0-9]{1,7}-[1-9][0-9]*$/)),
  assigneeAgentId: id.nullable(),
  /** Session that is carrying this task or agent page. */
  sessionId: id.nullable(),
  /** Leaf weight used by progress. Null on pages that are not tasks. */
  weight: z.number().nullable(),
  organizationRole: z.enum(['folder', 'collection', 'index', 'project', 'wiki', 'database']).nullable(),
  /** Active pages appear in the tree. Trashed pages stay recoverable. Purged pages keep their id. */
  lifecycle: z.enum(['active', 'trashed', 'purged']),
  /** Parent recorded when the page entered the trash. */
  previousParentId: id.nullable().default(null),
  favorite: z.boolean(),
  /** Sibling order within one parent. */
  orderKey: z.string(),
  /** Task due time, or null. */
  dueAt: z.string().nullable(),
  /** `restrict` reads the body only through grants. `inherit` follows the parent, then the space default. */
  aclMode: z.enum(['inherit', 'restrict']),
  tags: z.array(z.string().min(1).max(40)),
  headRevisionId: id,
  createdBy: id.nullable().default(null),
  sourcePageId: id.nullable().default(null),
  sourceRevisionId: id.nullable().default(null),
  cover: z.string().nullable().default(null),
  icon: z.string().nullable().default(null),
  locked: z.boolean().default(false),
  fullWidth: z.boolean().default(false),
  smallText: z.boolean().default(false),
  /** Content pages marked as templates are listed for creating new pages and are otherwise ordinary pages. */
  template: z.boolean().default(false),
  trashedAt: z.string().nullable().default(null),
  purgedAt: z.string().nullable().default(null),
  createdAt: z.string(),
  updatedAt: z.string(),
})

/** Immutable page body, file metadata, author, and source revision. */
export const revisionRecord = z.object({
  pageId: id,
  sequence: z.number().int().positive(),
  predecessorId: id.nullable(),
  mediaType: z.string().min(1),
  /** Text snapshot for prose, markdown, and code. Binary types store a digest only. */
  text: z.string().nullable(),
  digest: z.string().nullable(),
  origin: z.enum(['edit', 'restore', 'import', 'sync', 'copy', 'convert', 'purge']).default('edit'),
  authorPrincipalId: z.string().nullable().default(null),
  restoredFromRevisionId: id.nullable().default(null),
  /** Block document for prose. Empty for files. */
  blocks: z.array(proseBlock).default([]),
  blobId: id.nullable().default(null),
  fileName: z.string().nullable().default(null),
  byteSize: z.number().int().nonnegative().nullable().default(null),
  language: z.string().nullable().default(null),
  mountId: id.nullable().default(null),
  externalUri: z.string().nullable().default(null),
  syncCursor: z.string().nullable().default(null),
  lastSyncedAt: z.string().nullable().default(null),
  createdAt: z.string(),
})

/** Emoji, named product icon, or uploaded agent avatar. */
export const agentAvatar = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('emoji'), value: z.union([z.string().min(1).max(16), z.string().max(100).regex(/^icon:(Icon[A-Za-z0-9]+|lucide:[a-z0-9-]+:[a-z]+)$/)]) }),
  z.object({ kind: z.literal('image'), blobId: z.string().min(1) }),
  z.object({ kind: z.literal('monogram') }),
])

/** Agent membership, persona, model, tool preset, and session association. */
export const agentRecord = z.object({
  spaceId: id,
  pageId: id,
  name: z.string().min(1).max(40),
  duty: z.string().max(80),
  instructions: z.string().max(4000),
  instructionsRevision: z.number().int().positive(),
  modelId: z.string().min(1),
  toolPreset: z.string().min(1),
  mayOwnTasks: z.boolean(),
  /** Space scope remains intersected with the authorizing person's current grants. */
  readableScope: z.enum(['space', 'selected']).default('space'),
  writableScope: z.enum(['space', 'selected']).default('space'),
  /** Explicit peers allowed to exchange messages or receive delegated tasks. */
  collaboratorIds: z.array(id).default([]),
  /** `user` reads pages the mentioning user can read. `grants` reads only granted pages. */
  access: z.enum(['user', 'grants']),
  /** Owner conversation display binding. Each person has a separate session-scoped work set. */
  sessionId: z.string().nullable(),
  avatar: agentAvatar,
  status: z.enum(['active', 'paused', 'archived']).default('active'),
  /** How other members may use this agent. Embedding the agent does not change page grants. */
  shareLevel: z.enum(['interact', 'edit', 'full']).default('interact'),
  createdBy: id.nullable().default(null),
  updatedAt: z.string(),
})

/** Revision-anchored discussion and the state of an agent reply. */
export const commentRecord = z.object({
  pageId: id,
  revisionId: id,
  anchor: z.string(),
  anchorUnit: z.enum(['block', 'char', 'line', 'cell', 'rect', 'page', 'time', 'none']).default('char'),
  /** Legacy empty comments remain readable; new comments need text or attachments. */
  body: z.string(),
  attachments: z.array(z.object({ pageId: id, revisionId: id })).default([]),
  mentionedPrincipalIds: z.array(id).default([]),
  selection: z.object({ quote: z.string(), ranges: z.array(z.object({
    blockId: id, start: z.number().int().nonnegative(), end: z.number().int().nonnegative(),
  })).min(1) }).nullable().default(null),
  authorId: id,
  /** Principal whose page access stands in for the author's; absent when the author's own access applies. */
  accessPrincipalId: id.optional(),
  /** Set only when the body @-mentions an agent. */
  mentionAgentId: id.nullable(),
  parentId: id.nullable(),
  /** Session that answered, once a reply exists. */
  sessionId: z.string().nullable(),
  replyState: z.enum(['none', 'pending', 'answered', 'failed']),
  replyError: z.string().nullable(),
  /** Local process identity used only to recognize an interrupted reply after restart. */
  replyOwner: z.object({ hostId: id, pid: z.number().int().positive(), instanceId: id }).nullable().default(null),
  createdAt: z.string(),
  editedAt: z.string().nullable().default(null),
  resolvedAt: z.string().nullable().default(null),
  resolvedBy: id.nullable().default(null),
  deletedAt: z.string().nullable().default(null),
})


/** Permissions independently assignable to a principal. */
export const grantAction = z.enum(['read', 'comment', 'write', 'admin', 'copy', 'share'])

/** Page grant with expiry, revocation, and optional immutable revision scope. */
export const grantRecord = z.object({
  pageId: id,
  spaceId: id.default(''),
  agentId: id,
  granteePrincipalId: id.default(''),
  level: z.enum(['view', 'edit']),
  actions: z.array(grantAction).default(['read']),
  pinRevisionId: id.nullable().default(null),
  expiresAt: z.string().nullable().default(null),
  revokedAt: z.string().nullable().default(null),
})

/** Space membership and removal metadata. */
export const memberRecord = z.object({
  spaceId: id,
  principalId: id,
  responsibility: z.string().max(80).default(''),
  roleDescription: z.string().max(4000).default(''),
  collaboratorIds: z.array(id).default([]),
  role: memberRole,
  status: z.enum(['active', 'removed']).default('active'),
  addedAt: z.string().default(''),
  addedBy: id.nullable().default(null),
  removedAt: z.string().nullable().default(null),
})

/** Outcome and failure details for one operation target. */
export const receiptItem = z.object({
  targetId: z.string(),
  result: z.enum(['written', 'denied', 'conflict']),
  message: z.string(),
  status: z.enum(['succeeded', 'denied', 'failed']).default('succeeded'),
  errorCode: z.string().nullable().default(null),
})

/** Durable operation outcome, written revisions, and confirmation identity. */
export const receiptRecord = z.object({
  spaceId: id,
  operation: z.string().min(1),
  actorId: id,
  status: z.preprocess(
    value => value === 'committed' ? 'succeeded' : value,
    z.enum(['succeeded', 'partial', 'failed', 'denied']),
  ),
  previewId: id.nullable().default(null),
  writtenRevisionIds: z.array(id).default([]),
  items: z.array(receiptItem),
  createdAt: z.string(),
})

/** Space-local password credential with a salted password hash. */
export const credentialRecord = z.object({
  spaceId: id,
  principalId: id,
  name: z.string().min(1).max(40),
  role: memberRole,
  /** Login address for email invitations. Older accounts continue to use their credential name. */
  email: z.string().min(1).max(254).optional(),
  /** Shareable invite token/code for link-based and code-based Space joining. */
  inviteToken: z.string().min(1).max(128).optional(),
  salt: z.string().min(1),
  passwordHash: z.string().min(1),
})

/** Expiring sign-in token hash and principal association. */
export const loginRecord = z.object({
  spaceId: id,
  principalId: id,
  tokenHash: z.string().min(1),
  createdAt: z.string(),
  /** Empty means a reader treats the login as expired twelve hours after createdAt. */
  expiresAt: z.string().default(''),
})

/** Explicit page access for a Session, task run, or unbound template. */
export const workSetRecord = z.object({
  /** Live subtree delegated independently of explicit input and output pages. */
  executionRootPageId: id.nullable().default(null),
  /** Live authorized pages in this space, including pages created after binding. */
  spaceReadable: z.boolean().default(false),
  spaceWritable: z.boolean().default(false),
  spaceId: id,
  /** Principal whose live permissions authorize this scope; legacy rows require rebinding. */
  authorizedBy: id.nullable().default(null),
  runId: id.nullable(),
  /** Conversation identity; null identifies an unbound template or a run-owned scope. */
  sessionId: id.nullable().default(null),
  /** Distinguishes private conversations from per-comment execution scopes. */
  purpose: z.enum(['conversation', 'mention']).nullable().default(null),
  revision: z.number().int().positive(),
  aiMemberId: id.nullable(),
  readablePageIds: z.array(id),
  writablePageIds: z.array(id),
  searchRootIds: z.array(id),
  includeChildren: z.boolean(),
  followReferences: z.boolean(),
  toolPreset: z.string().min(1),
  maxTokens: z.number().int().positive().nullable(),
  instruction: z.string().nullable(),
  createdAt: z.string(),
})

/** Confirmed record content and member configuration used by one execution attempt. */
export const recordExecutionSnapshot = z.object({
  executionRootPageId: id.nullable().default(null),
  command: z.object({ mountId: id, command: z.string().min(1) }).nullable().default(null),
  pageId: id,
  revisionId: id,
  title: z.string(),
  objective: z.string().min(1),
  acceptanceCriteria: z.string(),
  body: z.string(),
  inputs: z.array(z.object({ pageId: id, revisionId: id, title: z.string(), mediaType: z.string() })).default([]),
  sessionId: id.nullable().default(null),
  toolPreset: z.string().min(1),
  properties: z.array(z.object({ id, name: z.string(), type: z.string(), text: z.string().nullable() })),
  owner: z.object({ id, name: z.string(), instructions: z.string(), instructionsRevision: z.number().int(),
    modelId: z.string(), toolPreset: z.string() }),
})

/** Task execution state, frozen inputs, outputs, session range, and submission evidence. */
export const runRecord = z.object({
  revision: z.number().int().positive().default(1),
  executionResource: runExecutionResource.nullable().default(null),
  artifacts: z.array(runArtifactRecord).default([]),
  executionSnapshot: recordExecutionSnapshot.nullable().default(null),
  submissionNote: z.string().nullable().default(null),
  spaceId: id,
  taskPageId: id,
  /**
   * `directory` marks a run for an agent without a Space agent record. Such a run reaches only the pages listed in its
   * work set, and only while it is running; absent on every other run.
   */
  assigneeSource: z.literal('directory').optional(),
  attempt: z.number().int().positive(),
  phase: z.enum(['starting', 'running', 'waiting', 'paused', 'failed', 'cancelled', 'submitted']),
  sessionId: id.nullable(),
  ownerPrincipalId: id,
  planRevision: z.number().int().positive(),
  inputPins: z.array(taskEvidenceInputPin),
  /** Explicit accepted upstream contributions; other input pins remain frozen. */
  inputBindings: z.array(taskEvidenceInputBinding).optional(),
  outputRevisionIds: z.array(id),
  workSetRevision: z.number().int().positive(),
  stageLabel: z.string().nullable(),
  sessionSeqFrom: z.number().int().nullable().default(null),
  sessionSeqTo: z.number().int().nullable().default(null),
  failure: z.object({ code: z.string(), message: z.string() }).nullable(),
  startedAt: z.string(),
  endedAt: z.string().nullable(),
})

/** Independent acceptance decision for a submitted run. */
export const acceptanceRecord = z.object({
  /** Exact selected evidence independently approved; absent on legacy receipts. */
  candidateId: id.transform(TaskEvidenceCandidateId).optional(),
  runId: id,
  acceptedBy: id,
  acceptedAt: z.string(),
  basis: z.string().min(1),
  ruleId: id.nullable(),
  /** Exact candidates selected for this decision; absent on legacy run-bound receipts. */
  artifacts: z.array(runArtifactRecord).optional(),
  /** Independently reviewed inputs; absent on legacy receipts. */
  reviewedInputs: z.array(z.object({ pageId: id, revisionId: id })).optional(),
  /** Previous immutable decision, null for an initial acceptance. */
  previousAcceptanceId: id.nullable().optional(),
  /** Semantic task requirements checked when this decision committed. */
  requirementDigest: z.string().optional(),
})

/** Weighted task plan item with a durable completion state. */
export const planItemRecord = z.object({
  taskPageId: id,
  planRevision: z.number().int().positive(),
  parentItemId: id.nullable(),
  title: z.string().min(1).max(200),
  weight: z.number().int().nonnegative(),
  countable: z.boolean(),
  state: z.enum(['pending', 'accepted', 'dropped']),
  acceptedAt: z.string().nullable(),
  acceptedBy: id.nullable(),
  orderKey: z.string(),
})

/** Directed dependency between tasks in one space. */
export const dependencyRecord = z.object({
  spaceId: id,
  fromTaskPageId: id,
  toTaskPageId: id,
  kind: z.literal('finish-to-start'),
  requires: z.enum(['submitted', 'accepted']).optional(),
})

/** Page usage linked to the exact session event sequence when available. */
export const citationRecord = z.object({
  spaceId: id,
  /** Sequence of the corresponding page/used event; null has no exact turn attribution. */
  sessionSeq: z.number().int().nonnegative().nullable().default(null),
  sessionId: id.nullable(),
  pageId: id.nullable(),
  revisionId: id.nullable(),
  relativePath: z.string().nullable(),
  purpose: z.enum(['read', 'search-hit', 'input', 'output-check']),
  includedInPrompt: z.boolean(),
  createdAt: z.string(),
})

/** One choice of a select property, such as a task label. */
export const propertyOption = z.object({
  id: z.string().min(1).max(80),
  name: z.string().trim().min(1).max(80),
  /** Color token or hex value chosen by the member; the Host does not interpret it. */
  color: z.string().min(1).max(32),
})

/** Typed database column definition. */
export const databaseProperty = z.object({
  icon: z.string().nullable().optional(),
  id: z.string().min(1),
  name: z.string().min(1).max(80),
  type: z.enum(databasePropertyTypes),
  /** Only meaningful for `member`; absent reads as single-member. */
  multiple: z.boolean().optional(),
  /** Choices of a `select` or `multi-select` property. A stored value is an option id (a JSON list of ids for `multi-select`). */
  options: z.exactOptional(z.array(propertyOption)),
})

/** Database organization page and its column definitions. */
export const databaseRecord = z.object({
  spaceId: id,
  pageId: id,
  properties: z.array(databaseProperty),
  revision: z.number().int().nonnegative().default(0),
})

const viewConfigJson: z.ZodType<ViewConfig> = z.record(z.string(), z.json())

/** Saved database presentation, filter, sort, and grouping. */
export const viewRecord = z.object({
  titleName: z.string().min(1).max(80).nullable().default(null),
  titleIcon: z.string().nullable().default(null),
  showAssignee: z.boolean().default(false),
  chartType: z.enum(['bar', 'line', 'donut']).default('bar'),
  chartPropertyId: z.string().nullable().default(null),
  spaceId: id,
  databasePageId: id,
  name: z.string().min(1).max(80),
  /** Built-in or plugin-registered kind; a stored kind without a registered validator is read back unchanged. */
  kind: z.string().min(1),
  /** Typed configuration selected by `kind`; null keeps only the flat fields of this record. */
  config: viewConfigJson.nullable().default(null),
  filterPropertyId: z.string().nullable(),
  filterEquals: z.string().nullable(),
  sortPropertyId: z.string().nullable(),
  /** Omitted for views that use ascending order. */
  sortDirection: z.enum(['asc', 'desc']).optional(),
  groupPropertyId: z.string().nullable().default(null),
})

/** Stored database cell value identified by row and property. */
export const propertyValueRecord = z.object({
  pageId: id,
  propertyId: id,
  text: z.string(),
})

/** Page verification and visibility metadata. */
export const pageMetaRecord = z.object({
  /** Creation identity retained for retries; absent on pages created without a request id. */
  creationRequest: z.object({ requestId: id, spaceId: id, actorId: id, payloadDigest: id }).optional(),
  createdBy: id.nullable(),
  verified: z.boolean(),
  /** private pages stay out of other members' lists. team marks an enterable team space. */
  audience: z.enum(['space', 'private', 'team']).default('space'),
  properties: z.array(databaseProperty).default([]),
  propertyRevision: z.number().int().nonnegative().default(0),
})

const blockedReason = z.union([
  z.string(),
  z.object({ code: z.string(), message: z.string(), assigneePrincipalId: z.string().nullable() }),
])

/** Versioned task agreement, acceptance criteria, budget, and output destination. */
export const taskMetaRecord = z.object({
  /** Atomic ownership handoff receipts; retained across later agreement revisions. */
  handoffReceipts: z.record(z.string(), z.object({
    revision: z.number().int().positive(), from: id, to: id, pageRevision: z.string().min(1).nullable(),
  })).optional(),
  /** Working-page edits do not advance this immutable evidence selection. */
  candidateId: id.transform(TaskEvidenceCandidateId).nullable().optional(),
  revision: z.number().int().positive().default(1),
  objective: z.string(),
  acceptanceCriteria: z.string(),
  expectedOutputs: z.array(z.string()).default([]),
  acceptanceRuleId: z.string().nullable(),
  ownerPrincipalId: id.nullable().default(null),
  collaboratorIds: z.array(id).default([]),
  priority: z.number().int().nullable().default(null),
  budget: z.object({ currency: z.string().min(1), amount: z.number() }).nullable().default(null),
  outputPageId: id.nullable().default(null),
  recheckRequired: z.boolean(),
  planRevision: z.number().int().positive(),
  blockedReason: blockedReason.nullable(),
  failedChecks: z.array(z.object({ code: z.string(), message: z.string(), sourceTaskId: z.string().min(1).optional() })).default([]),
  humanTask: z.object({
    startedAt: z.string().nullable(),
    submission: z.object({ submittedBy: id, submittedAt: z.string(), note: z.string().min(1) }).nullable(),
    acceptance: z.object({ acceptedBy: id, acceptedAt: z.string(), note: z.string().min(1) }).nullable(),
  }).nullable().default(null),
  acceptedRunId: id.nullable().default(null),
  /** Selected immutable acceptance; absent means the legacy run-keyed receipt. */
  acceptedDecisionId: id.nullable().optional(),
  /** Fixed project evidence selected before a final verification starts. */
  deliveryBaselineId: id.nullable().optional(),
  /** Frozen verification requirements selected only when activating a new case; legacy receipts remain unbound. */
  verificationCaseId: id.transform(VerificationCaseId).nullable().optional(),
  /** Generated verification ownership reconstructed only from the retained project execution ledger. */
  verificationFor: z.object({ projectRunId: id, projectId: id, kind: z.enum(['milestone', 'delivery']),
    milestoneId: id.nullable() }).nullable().optional(),
  acceptedAt: z.string().nullable().default(null),
  acceptedBy: id.nullable().default(null),
  cancelReason: z.string().nullable().default(null),
  reopenReason: z.string().nullable().default(null),
  /** Member note from the last rework request; the next attempt's instructions carry it. Absent when none was given. */
  reworkNote: z.exactOptional(z.string().min(1).max(4000)),
})

/** Content-addressed file bytes and reference count. */
export const blobRecord = z.object({
  mediaType: z.string().min(1),
  /** Base64 payload. Avatar images stay in this ledger, not in the project tree. */
  data: z.string().min(1),
  digest: z.string().default(''),
  byteSize: z.number().int().nonnegative().default(0),
  refCount: z.number().int().nonnegative().default(1),
  /** Revision releases awaiting filesystem cleanup; removed atomically with the reference decrement. */
  pendingReleaseRevisionIds: z.array(id).default([]),
  /** `spaces/{spaceId}/blobs/{digest}`, or `spaces/shared/blobs/{digest}` for avatars. */
  storageKey: z.string().default(''),
  spaceId: id.nullable().default(null),
  createdAt: z.string(),
})

/** Identity shared by human members, agents, and automation. */
export const principalRecord = z.object({
  kind: z.enum(['local-user', 'account', 'agent', 'automation']),
  displayName: z.string().min(1).max(80),
  avatar: agentAvatar.optional(),
  accountId: z.string().nullable(),
  email: z.string().optional(),
  handle: z.string().optional(),
  avatarUrl: z.string().optional(),
  providers: z.array(z.enum(['google', 'github', 'apple', 'email'])).optional(),
  createdAt: z.string(),
})

/** Project mount identity, lifecycle, ordering, and filesystem writer host. */
export const mountRecord = z.object({
  spaceId: id,
  directoryWorkspaceId: id,
  label: z.string().nullable(),
  orderKey: z.string(),
  status: z.enum(['active', 'detached']),
  /** Hostname allowed to write this mount's directory. Empty until the host records it. */
  writerHost: z.string().default(''),
  /** Space-level access mode of this linked directory; absent means writable ('write'). */
  access: z.enum(['read', 'write']).optional(),
})

/** Single-use confirmation bound to actor, arguments, revision targets, and impact. */
export const previewRecord = z.object({
  targets: z.array(z.object({
    pageId: id,
    expectedHeadRevisionId: id.nullable(),
    range: z.object({ start: z.number().int().nonnegative(), end: z.number().int().nonnegative(), unit: z.string() }).nullable(),
  })).default([]),
  impact: z.object({
    pageIds: z.array(id), referenceIds: z.array(id), taskPageIds: z.array(id), external: z.boolean(),
  }).default({ pageIds: [], referenceIds: [], taskPageIds: [], external: false }),
  actorPrincipalId: id,
  spaceId: id,
  op: z.enum(['purge', 'share', 'cross-space-copy', 'delete-original', 'publish', 'edit', 'move', 'restore', 'run']),
  payload: z.record(z.string(), z.json()).default({}),
  pageId: id,
  /** Head and pinned grant revision approved by this single-use preview. */
  expectedHeadRevisionId: id.nullable().default(null),
  pinRevisionId: id.nullable().default(null),
  targetSpaceId: id.nullable(),
  parentId: id.nullable(),
  granteePrincipalId: id.nullable(),
  actions: z.array(grantAction),
  expiresAt: z.string().nullable(),
  requiredConfirm: z.boolean(),
  status: z.enum(['open', 'rejected', 'consumed']),
  createdAt: z.string(),
})

/** Rejected stale edit retained alongside the competing page heads. */
export const conflictRecord = z.object({
  spaceId: id,
  pageId: id,
  expectedRevisionId: id,
  actualRevisionId: id,
  actualAuthor: id.nullable(),
  actualCreatedAt: z.string(),
  ownText: z.string().nullable(),
  status: z.enum(['open', 'kept', 'appended', 'copied']),
  createdAt: z.string(),
})

/** Permission-specific aggregate statistics and source watermarks. */
export const projectionRecord = z.object({
  spaceId: id,
  viewerPrincipalId: id,
  taskWatermark: z.number().int(),
  planWatermark: z.number().int(),
  runWatermark: z.number().int(),
  buckets: z.object({
    start: z.number().int(), active: z.number().int(), waiting: z.number().int(), paused: z.number().int(),
    failed: z.number().int(), review: z.number().int(), done: z.number().int(), cancelled: z.number().int(),
  }),
  progress: z.object({ accepted: z.number(), planned: z.number(), ratio: z.number().nullable() }).nullable(),
  overdue: z.number().int(),
  recheck: z.number().int(),
  durationMs: z.number().int().nonnegative(),
  /** Null means the provider did not report that field. */
  usageCalls: z.number().int().nullable(),
  usageTokens: z.number().int().nullable(),
  usageCost: z.number().nullable(),
  generatedAt: z.string(),
})

/** Latest explicit page visit by one principal; independent of page edits and model reads. */
export const pageVisitRecord = z.object({
  spaceId: id,
  principalId: id,
  pageId: id,
  visitedAt: z.string(),
})

/** Principal cursor position within a page. */
export const cursorRecord = z.object({
  spaceId: id,
  principalId: id,
  pageId: id,
  unit: z.string(),
  anchor: z.string(),
  updatedAt: z.string(),
})

/** Property automation with an explicit authorizing principal. */
export const triggerRecord = z.object({
  authorizedBy: id.nullable().default(null),
  spaceId: id,
  databasePageId: id,
  propertyId: id,
  agentId: id,
})

/** Persisted page notification and read/archive timestamps. */
export const noticeRecord = z.object({
  spaceId: id,
  pageId: id,
  kind: z.enum(['mention', 'comment', 'assignment', 'update']),
  summary: z.string(),
  recipientPrincipalId: id.nullable().default(null),
  readAt: z.string().nullable(),
  archivedAt: z.string().nullable(),
  createdAt: z.string(),
})

/** Page text and metadata used by search. */
export const searchIndexRecord = z.object({
  spaceId: id,
  pageId: id,
  title: z.string(),
  body: z.string(),
  createdBy: z.string().nullable(),
  parentId: z.string().nullable(),
  updatedAt: z.string(),
})

/** Resident duty-ledger entry (and optionally the Session event) that caused a recorded operation. */
export const activityOrigin = z.object({
  kind: z.literal('resident-ledger'),
  entryId: z.string().min(1),
  sessionId: z.string().min(1).nullable(),
  eventId: z.string().min(1).nullable(),
})

/** Session tool call that caused a recorded operation; the Session event log holds the call's arguments. */
export const sessionToolOrigin = z.object({
  kind: z.literal('session-tool-call'),
  sessionId: z.string().min(1),
  toolCallId: z.string().min(1),
})

/** What produced an operation: a resident duty-ledger entry or a Session tool call. */
export const auditOrigin = z.discriminatedUnion('kind', [activityOrigin, sessionToolOrigin])

/** Authority class of a recorded operation. */
export const auditKind = z.enum(['routine', 'sensitive', 'never'])

/** Command that reverses a recorded operation, executed as an ordinary operation under the same Space permissions. */
export const auditInverse = z.object({
  operation: z.string().min(1),
  input: z.json(),
  /** Revision the inverse expects; a changed revision refuses with "changed since". */
  expectedRevision: z.exactOptional(z.number().int().nonnegative()),
})

/** Workspace entity an operation changed. */
export const auditEntity = z.object({
  kind: z.string().min(1),
  id: z.string().min(1),
  label: z.exactOptional(z.string()),
})

/** Localizable message: a dictionary key and its scalar parameters. */
export const auditText = z.object({
  key: z.string().min(1),
  params: z.exactOptional(z.record(z.string(), z.union([z.string(), z.number(), z.boolean()]))),
})

/** Actor, action, target, timestamp, producing ledger entry or tool call, outcome, authority, and undo command of a recorded operation. */
export const auditRecord = z.object({
  spaceId: id,
  actorId: z.string(),
  action: z.string(),
  pageId: z.string().nullable(),
  detail: z.string(),
  at: z.string(),
  origin: z.exactOptional(auditOrigin),
  /** Outcome of the operation; absent reads as `applied`. */
  result: z.exactOptional(z.enum(['applied', 'pending', 'denied', 'refused', 'undone'])),
  kind: z.exactOptional(auditKind),
  /** Member, approval reference, or allowance that permitted a sensitive operation. */
  allowedBy: z.exactOptional(z.string().min(1)),
  /** Member an agent performed the operation for; absent when no record names one. */
  forMember: z.exactOptional(z.string().min(1)),
  /** Surface that issued the operation. */
  source: z.exactOptional(z.enum(['ui', 'agent', 'system'])),
  /** Stored undo command; absent when the operation cannot be undone. */
  inverse: z.exactOptional(auditInverse),
  /** Workspace entity the operation changed, for operations that do not target a page. */
  entity: z.exactOptional(auditEntity),
  /** Message the client renders in the viewer's language. */
  text: z.exactOptional(auditText),
  /** Inbox item that asked for approval of this operation. */
  itemId: z.exactOptional(z.string().min(1)),
})

/** Host write lease and its expiry. */
export const leaseRecord = z.object({
  spaceId: id,
  holder: z.string(),
  expiresAt: z.string(),
})

/** Agent identity associated with a session sequence range. */
export const assignmentRecord = z.object({
  sessionId: id,
  seqFrom: z.number().int().nonnegative(),
  agentId: id,
})

/** Lookup key pointing to a page and optional revision. */
export const keyIndexRecord = z.object({
  key: z.string().min(1),
  pageId: z.string().nullable(),
  revisionId: z.string().nullable(),
})

/** Presentation color attached to an existing prose block. */
export const blockStyleRecord = z.object({
  pageId: id,
  blockId: id,
  color: z.string().min(1),
  backgroundColor: z.string().min(1).optional(),
})

/** Run check or execution failure with its report timestamp. */
export const checkReportRecord = z.object({
  runId: id,
  code: z.string(),
  message: z.string(),
  createdAt: z.string(),
})

/** Timestamped run phase used to measure execution duration. */
export const stageEventRecord = z.object({
  runId: id,
  phase: z.enum(['starting', 'running', 'waiting', 'paused', 'failed', 'cancelled', 'submitted']),
  at: z.string(),
})

/** Original composer attachments, checked again by their native storage provider before use. */
export const teamMessageAttachment = z.discriminatedUnion('type', [
  z.object({ type: z.literal('image'), mediaType: z.enum(['image/png', 'image/jpeg', 'image/webp', 'image/gif']), data: z.string(), name: z.string().optional() }),
  z.object({ type: z.literal('file'), receiptId: id }),
])

/** Durable send receipt; a run reservation prevents replay from starting a second execution. */
export const teamDispatchRecord = z.object({
  spaceId: id,
  requestId: id,
  actorId: id,
  targetPrincipalId: id,
  text: z.string().min(1),
  sourceSessionId: id.nullable(),
  contextPageIds: z.array(id),
  attachments: z.array(teamMessageAttachment).default([]),
  attachmentPageIds: z.array(id).default([]),
  taskPageId: id.nullable(),
  runId: id.nullable(),
  state: z.enum(['pending', 'starting', 'sent', 'failed', 'interrupted']),
  error: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
})

/** Versioned storage tables owned by the space ledger. */
export const spaceDomainSpec = defineDomain({
  name: 'space',
  version: 2,
  tables: {
    spaces: domainTable(spaceRecord),
    pages: domainTable(pageRecord),
    revisions: domainTable(revisionRecord),
    public_document_links: domainTable(publicDocumentLinkRecord),
    public_document_links_by_page: domainTable(publicDocumentLinkDigest),
    public_comments: domainTable(publicCommentRecord),
    agents: domainTable(agentRecord),
    comments: domainTable(commentRecord),
    references: domainTable(referenceRecord),
    reference_relations: domainTable<ReferenceRelationId, ReferenceRelationRecord>(referenceRelationRecord),
    reference_claims: domainTable<ReferenceClaimId, ReferenceClaimRecord>(referenceClaimRecord),
    reference_aliases: domainTable(referenceAliasRecord),
    reference_migrations: domainTable(referenceMigrationRecord),
    grants: domainTable(grantRecord),
    members: domainTable(memberRecord),
    blobs: domainTable(blobRecord),
    receipts: domainTable(receiptRecord),
    credentials: domainTable(credentialRecord),
    logins: domainTable(loginRecord),
    work_sets: domainTable(workSetRecord),
    runs: domainTable(runRecord),
    acceptances: domainTable(acceptanceRecord),
    task_evidence_candidates: domainTable<TaskEvidenceCandidateId, TaskEvidenceCandidateRecord>(taskEvidenceCandidateRecord),
    task_evidence_reads: domainTable<TaskEvidenceReadId, TaskEvidenceReadRecord>(taskEvidenceReadRecord),
    acceptance_events: domainTable<AcceptanceEventId, AcceptanceEventRecord>(acceptanceEventRecord),
    acceptance_event_acks: domainTable<AcceptanceEventAckId, AcceptanceEventAckRecord>(acceptanceEventAckRecord),
    plan_items: domainTable(planItemRecord),
    dependencies: domainTable(dependencyRecord),
    citations: domainTable(citationRecord),
    databases: domainTable(databaseRecord),
    views: domainTable(viewRecord),
    property_values: domainTable(propertyValueRecord),
    page_meta: domainTable(pageMetaRecord),
    task_meta: domainTable(taskMetaRecord),
    principals: domainTable(principalRecord),
    mounts: domainTable(mountRecord),
    previews: domainTable(previewRecord),
    conflicts: domainTable(conflictRecord),
    projections: domainTable(projectionRecord),
    stage_events: domainTable(stageEventRecord),
    page_visits: domainTable(pageVisitRecord),
    cursors: domainTable(cursorRecord),
    triggers: domainTable(triggerRecord),
    check_reports: domainTable(checkReportRecord),
    notices: domainTable(noticeRecord),
    access_requests: domainTable(accessRequestRecord),
    search_index: domainTable(searchIndexRecord),
    audits: domainTable(auditRecord),
    leases: domainTable(leaseRecord),
    assignments: domainTable(assignmentRecord),
    block_styles: domainTable(blockStyleRecord),
    key_index: domainTable(keyIndexRecord),
    team_dispatches: domainTable(teamDispatchRecord),
    native_commands: domainTable(nativeCommandRecord),
    structured_plans: domainTable(structuredPlanRecord),
    task_relations: domainTable(taskRelationsRecord),
    delivery_baselines: domainTable(deliveryBaselineRecord),
    delivery_acceptances: domainTable(deliveryAcceptanceRecord),
    project_delivery_refs: domainTable(projectDeliveryRefs),
    verification_targets: domainTable<VerificationTargetId, VerificationTargetRecord>(verificationTargetRecord),
    verification_cases: domainTable<VerificationCaseId, VerificationCaseRecord>(verificationCaseRecord),
    verification_attachments: domainTable<VerificationAttachmentId, VerificationAttachmentRecord>(verificationAttachmentRecord),
    verification_attempts: domainTable<VerificationAttemptId, VerificationAttemptRecord>(verificationAttemptRecord),
    verification_aliases: domainTable(verificationAliasRecord),
    verification_results: domainTable(verificationResultRecord),
  },
})

/** Validated value of {@link spaceRecord}. */
export type SpaceRecord = z.infer<typeof spaceRecord>
/** Validated value of {@link pageRecord}. */
export type PageRecord = z.infer<typeof pageRecord>
/** Validated value of {@link revisionRecord}. */
export type RevisionRecord = z.infer<typeof revisionRecord>
/** Validated value of {@link agentRecord}. */
export type AgentRecord = z.infer<typeof agentRecord>
/** Validated value of {@link commentRecord}. */
export type CommentRecord = z.infer<typeof commentRecord>
/** Validated value of {@link agentAvatar}. */
export type AgentAvatar = z.infer<typeof agentAvatar>
/** Validated value of {@link referenceRecord}. */
export type ReferenceRecord = z.infer<typeof referenceRecord>
/** Validated value of {@link grantRecord}. */
export type GrantRecord = z.infer<typeof grantRecord>
/** Validated value of {@link memberRecord}. */
export type MemberRecord = z.infer<typeof memberRecord>
/** Validated value of {@link blobRecord}. */
export type BlobRecord = z.infer<typeof blobRecord>
/** Validated value of {@link receiptRecord}. */
export type ReceiptRecord = z.infer<typeof receiptRecord>
/** Validated value of {@link credentialRecord}. */
export type CredentialRecord = z.infer<typeof credentialRecord>
/** Validated value of {@link loginRecord}. */
export type LoginRecord = z.infer<typeof loginRecord>
/** Validated value of {@link workSetRecord}. */
export type WorkSetRecord = z.infer<typeof workSetRecord>
/** Validated value of {@link runRecord}. */
export type RunRecord = z.infer<typeof runRecord>
/** Validated value of {@link acceptanceRecord}. */
export type AcceptanceRecord = z.infer<typeof acceptanceRecord>
/** Validated value of {@link planItemRecord}. */
export type PlanItemRecord = z.infer<typeof planItemRecord>
/** Validated value of {@link dependencyRecord}. */
export type DependencyRecord = z.infer<typeof dependencyRecord>
/** Validated value of {@link citationRecord}. */
export type CitationRecord = z.infer<typeof citationRecord>
/** Validated value of {@link databaseRecord}. */
export type DatabaseRecord = z.infer<typeof databaseRecord>
/** Validated value of {@link viewRecord}. */
export type ViewRecord = z.infer<typeof viewRecord>
/** Validated value of {@link propertyValueRecord}. */
export type PropertyValueRecord = z.infer<typeof propertyValueRecord>
/** Validated value of {@link pageMetaRecord}. */
export type PageMetaRecord = z.infer<typeof pageMetaRecord>
/** Validated value of {@link taskMetaRecord}. */
export type TaskMetaRecord = z.infer<typeof taskMetaRecord>
/** Validated value of {@link spaceSettings}. */
export type SpaceSettings = z.infer<typeof spaceSettings>
/** Validated value of {@link proseBlock}. */
export type ProseBlock = z.infer<typeof proseBlock>
/** Validated value of {@link grantAction}. */
export type GrantAction = z.infer<typeof grantAction>
/** Validated value of {@link principalRecord}. */
export type PrincipalRecord = z.infer<typeof principalRecord>
/** Validated value of {@link mountRecord}. */
export type MountRecord = z.infer<typeof mountRecord>
/** Validated value of {@link previewRecord}. */
export type PreviewRecord = z.infer<typeof previewRecord>
/** Validated value of {@link conflictRecord}. */
export type ConflictRecord = z.infer<typeof conflictRecord>
/** Validated value of {@link projectionRecord}. */
export type ProjectionRecord = z.infer<typeof projectionRecord>
/** Validated value of {@link stageEventRecord}. */
export type StageEventRecord = z.infer<typeof stageEventRecord>
/** Validated value of {@link cursorRecord}. */
export type CursorRecord = z.infer<typeof cursorRecord>
/** Validated value of {@link triggerRecord}. */
export type TriggerRecord = z.infer<typeof triggerRecord>
/** Validated value of {@link checkReportRecord}. */
export type CheckReportRecord = z.infer<typeof checkReportRecord>
/** Validated value of {@link noticeRecord}. */
export type NoticeRecord = z.infer<typeof noticeRecord>
/** Validated value of {@link searchIndexRecord}. */
export type SearchIndexRecord = z.infer<typeof searchIndexRecord>
/** Validated value of {@link activityOrigin}. */
export type ActivityOrigin = z.infer<typeof activityOrigin>
/** Validated value of {@link auditOrigin}. */
export type AuditOrigin = z.infer<typeof auditOrigin>
/** Validated value of {@link propertyOption}. */
export type PropertyOption = z.infer<typeof propertyOption>
/** Validated value of {@link auditRecord}. */
/** Undo command of a recorded operation; `input` is the operation's own JSON request. */
export interface AuditInverse {
  readonly operation: string
  readonly input: JsonValue
  readonly expectedRevision?: number
}

/** Stored audit row. The inverse input is typed as {@link JsonValue} so Remote codecs see a face-owned JSON type. */
export type AuditRecord = Omit<z.infer<typeof auditRecord>, 'inverse'> & { readonly inverse?: AuditInverse }
/** Validated value of {@link leaseRecord}. */
export type LeaseRecord = z.infer<typeof leaseRecord>
/** Validated value of {@link assignmentRecord}. */
export type AssignmentRecord = z.infer<typeof assignmentRecord>
/** Validated value of {@link blockStyleRecord}. */
export type BlockStyleRecord = z.infer<typeof blockStyleRecord>
/** Validated value of {@link keyIndexRecord}. */
export type KeyIndexRecord = z.infer<typeof keyIndexRecord>
/** Validated value of {@link memberRole}. */
export type MemberRole = z.infer<typeof memberRole>

/** Validated value of {@link pageVisitRecord}. */
export type PageVisitRecord = z.infer<typeof pageVisitRecord>

/** Validated execution inputs retained independently of later record edits. */
export type RecordExecutionSnapshot = z.infer<typeof recordExecutionSnapshot>

/** Validated send receipt for one committed member mention. */
export type TeamDispatchRecord = z.infer<typeof teamDispatchRecord>

/** Ordered original composer attachment payload. */
export type TeamMessageAttachment = z.infer<typeof teamMessageAttachment>
