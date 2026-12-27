/**
 * Durable rows of the knowledge kinds that the Space ledger does not own: file identities and their Orsus trash, editor tabs,
 * closure notices, the trash markers of doc subtrees, goal comments, attachments, and moved comment anchors.
 * @module @moonweaveai/orsus-experimental-workspace-knowledge/schema
 */

import { z } from 'zod'
import { defineDomain, domainTable } from '@moonweaveai/orsus-storage-domain'
import { i18nTextSchema } from '@moonweaveai/orsus-experimental-workspace-domain'

/** File kinds the Files page distinguishes. */
export const FILE_KINDS = ['folder', 'md', 'html', 'text', 'image', 'csv'] as const

/** Trash state of one file row. Only the root of a trashed subtree has `slot`. */
export const fileTrashSchema = z.object({
  /** Id of the row that was deleted; descendants name their subtree root. */
  with: z.string().min(1),
  /** Epoch milliseconds of the deletion. */
  at: z.number().int().nonnegative(),
  /** Principal that deleted. */
  by: z.string().min(1),
  /** Directory under the trash directory that holds the root's bytes; absent on descendants. */
  slot: z.string().min(1).optional(),
})

/** One file or folder of a Space's mounted directory, identified independently of its path. `rev` rises with every change. */
export const fileSchema = z.object({
  id: z.string().min(1),
  spaceId: z.string().min(1),
  parentId: z.string().min(1).nullable(),
  name: z.string().min(1),
  kind: z.enum(FILE_KINDS),
  size: z.number().int().nonnegative(),
  /** Epoch milliseconds of the last change this domain saw. */
  mod: z.number().int().nonnegative(),
  /** Agent that wrote the file last. */
  by: z.string().min(1).optional(),
  trashed: fileTrashSchema.optional(),
  rev: z.number().int().positive(),
})

/** Stored value of {@link fileSchema}. */
export type FileRecord = z.infer<typeof fileSchema>

/** One open editor tab of one member (or agent). The key is `${owner}\0${fileId}`. */
export const tabSchema = z.object({
  id: z.string().min(1),
  spaceId: z.string().min(1),
  owner: z.string().min(1),
  fileId: z.string().min(1),
  openedAt: z.number().int().nonnegative().optional(),
  dirty: z.boolean().optional(),
  rev: z.number().int().positive(),
})

/** Stored value of {@link tabSchema}. */
export type TabRecord = z.infer<typeof tabSchema>

/** One notice for one recipient; `text` is a dictionary key with parameters. */
export const noticeSchema = z.object({
  id: z.string().min(1),
  spaceId: z.string().min(1),
  recipient: z.string().min(1),
  kind: z.enum(['file-closed', 'info']),
  text: i18nTextSchema,
  target: z.string().min(1).optional(),
  at: z.number().int().nonnegative(),
  /** Epoch milliseconds the recipient dismissed it. */
  archivedAt: z.number().int().nonnegative().optional(),
  rev: z.number().int().positive(),
})

/** Stored value of {@link noticeSchema}. */
export type NoticeRow = z.infer<typeof noticeSchema>

/** Lifecycle status values accepted for a doc page, including legacy values normalized on projection. */
export const DOC_STATUSES = ['todo', 'progress', 'done', 'draft', 'active', 'archived'] as const

/** Lifecycle status and optional linked metadata of a doc page. */
export const docMetaSchema = z.object({
  pageId: z.string().min(1),
  spaceId: z.string().min(1),
  status: z.enum(DOC_STATUSES).optional(),
  project: z.string().min(1).optional(),
  owner: z.string().min(1).optional(),
  goal: z.string().min(1).optional(),
  agent: z.string().min(1).optional(),
  cover: z.string().min(1).optional(),
  rev: z.number().int().positive(),
})

/** Stored value of {@link docMetaSchema}. */
export type DocMetaRow = z.infer<typeof docMetaSchema>

/** Supported database view layouts. */
export const DB_VIEW_KINDS = [
  'table', 'board', 'gallery', 'list', 'feed', 'dashboard',
  'calendar', 'timeline', 'chart', 'chart_bar', 'chart_line', 'chart_donut', 'chart_pie', 'form',
] as const

/** Supported database row statuses. */
export const DB_ROW_STATUSES = ['todo', 'progress', 'review', 'blocked', 'done'] as const

/** Supported database row risk levels. */
export const DB_ROW_RISKS = ['low', 'medium', 'high'] as const

/** Supported database property column types. */
export const DB_PROP_TYPES = [
  'text', 'number', 'select', 'multi', 'multi_select', 'status', 'date', 'person', 'checkbox', 'url', 'email', 'phone', 'relation',
  'files', 'rollup', 'formula', 'created_time', 'last_edited_time', 'created_by', 'last_edited_by', 'unique_id', 'button',
] as const

/** Supported database view filter operators. */
export const DB_FILTER_OPS = [
  'eq', 'neq', 'contains', 'not_contains', 'starts_with', 'ends_with',
  'gt', 'gte', 'lt', 'lte', 'is_empty', 'is_not_empty', 'in', 'not_in',
] as const

/** Filter value stored inside one saved database view filter predicate. */
export const dbViewFilterValueSchema = z.union([z.string(), z.number(), z.boolean(), z.array(z.string()), z.null()])

/** Stored value of {@link dbViewFilterValueSchema}. */
export type DbViewFilterValue = z.infer<typeof dbViewFilterValueSchema>

/** One saved filter predicate on a database view. */
export const dbViewFilterSchema = z.object({
  property: z.string().min(1),
  op: z.enum(DB_FILTER_OPS),
  value: dbViewFilterValueSchema.optional(),
})

/** Stored value of {@link dbViewFilterSchema}. */
export type DbViewFilterRecord = z.infer<typeof dbViewFilterSchema>

/** One saved sort rule on a database view. */
export const dbViewSortSchema = z.object({
  property: z.string().min(1),
  dir: z.enum(['asc', 'desc']),
})

/** Stored value of {@link dbViewSortSchema}. */
export type DbViewSortRecord = z.infer<typeof dbViewSortSchema>

/** Supported chart types for database chart views. */
export const DB_CHART_TYPES = ['bar', 'line', 'donut', 'pie'] as const

/** Supported aggregation modes for database chart views. */
export const DB_CHART_AGGREGATIONS = ['count', 'sum', 'avg', 'min', 'max'] as const

/** Saved axis and aggregation settings for a database chart view. */
export const dbChartConfigSchema = z.object({
  type: z.enum(DB_CHART_TYPES).optional(),
  xProperty: z.string().min(1).optional(),
  yProperty: z.string().min(1).optional(),
  groupProperty: z.string().min(1).optional(),
  aggregation: z.enum(DB_CHART_AGGREGATIONS).optional(),
  showLegend: z.boolean().optional(),
  showValues: z.boolean().optional(),
})

/** Stored value of {@link dbChartConfigSchema}. */
export type DbChartConfigRecord = z.infer<typeof dbChartConfigSchema>

/** One nested filter group combined via AND or OR inside a database view. */
export const dbViewFilterGroupSchema = z.object({
  logic: z.enum(['and', 'or']),
  filters: z.array(dbViewFilterSchema),
})

/** Stored value of {@link dbViewFilterGroupSchema}. */
export type DbViewFilterGroupRecord = z.infer<typeof dbViewFilterGroupSchema>

/** One saved view tab of a database doc. */
export const dbViewSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  kind: z.enum(DB_VIEW_KINDS),
  filters: z.array(dbViewFilterSchema).optional(),
  filterLogic: z.enum(['and', 'or']).optional(),
  filterGroups: z.array(dbViewFilterGroupSchema).optional(),
  sorts: z.array(dbViewSortSchema).optional(),
  groupBy: z.string().min(1).nullable().optional(),
  hiddenProperties: z.array(z.string().min(1)).optional(),
  colWidths: z.record(z.string().min(1), z.number().positive()).optional(),
  colCalcs: z.record(z.string().min(1), z.string().min(1)).optional(),
  chartConfig: dbChartConfigSchema.optional(),
})

/** Stored value of {@link dbViewSchema}. */
export type DbViewRecord = z.infer<typeof dbViewSchema>

/** One schema property column of a database doc. */
export const dbPropertySchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  type: z.enum(DB_PROP_TYPES),
  show: z.boolean(),
  locked: z.boolean().optional(),
  options: z.array(z.string().min(1)).optional(),
  optionColors: z.record(z.string().min(1), z.string().min(1)).optional(),
  format: z.string().optional(),
})

/** Stored value of {@link dbPropertySchema}. */
export type DbPropertyRecord = z.infer<typeof dbPropertySchema>

/** Stored custom cell value inside a database row's `values` map. */
export const dbCellValueSchema = z.union([z.string(), z.number(), z.boolean(), z.array(z.string())])

/** Stored value of {@link dbCellValueSchema}. */
export type DbCellValue = z.infer<typeof dbCellValueSchema>

/** One row inside a database doc. */
export const dbRowSchema = z.object({
  id: z.string().min(1),
  title: z.string(),
  status: z.enum(DB_ROW_STATUSES),
  owner: z.string(),
  date: z.string(),
  endDate: z.string().optional(),
  area: z.array(z.string()),
  risk: z.enum(DB_ROW_RISKS),
  note: z.string().optional(),
  task: z.string().optional(),
  hue: z.number().int().min(0).max(360).optional(),
  cover: z.string().optional(),
  icon: z.string().optional(),
  /** Space page id created lazily when opening this row as a full Space page. */
  rowPageId: z.string().min(1).optional(),
  createdAt: z.number().optional(),
  createdBy: z.string().optional(),
  editedAt: z.number().optional(),
  editedBy: z.string().optional(),
  uid: z.number().int().positive().optional(),
  values: z.record(z.string().min(1), dbCellValueSchema).optional(),
})

/** Stored value of {@link dbRowSchema}. */
export type DbRowRecord = z.infer<typeof dbRowSchema>

/** Deleted database row preserved on `doc_trash` so restoring its linked page restores the original row fields and id. */
const detachedDbRowSchema = z.object({
  dbPageId: z.string().min(1),
  row: dbRowSchema,
  /** False when the linked page was already trashed before `deleteDbRows` ran; undo restores only the row. */
  trashedByRowDelete: z.boolean().optional(),
})

/** Who trashed a doc page and with which subtree root; absent for pages trashed elsewhere. */
export const doc_trashSchema = z.object({
  pageId: z.string().min(1),
  spaceId: z.string().min(1),
  with: z.string().min(1),
  by: z.string().min(1),
  detachedRow: detachedDbRowSchema.optional(),
})

/** Stored value of {@link doc_trashSchema}. */
export type DocTrashRow = z.infer<typeof doc_trashSchema>

/** Reusable row template stored on a database doc. */
export const dbRowTemplateSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  title: z.string(),
  icon: z.string().optional(),
  body: z.string().optional(),
  values: z.record(z.string().min(1), dbCellValueSchema).optional(),
})

/** Stored value of {@link dbRowTemplateSchema}. */
export type DbRowTemplateRecord = z.infer<typeof dbRowTemplateSchema>

/** Persisted views, schema columns, and rows of one database doc. */
export const docDbSchema = z.object({
  pageId: z.string().min(1),
  spaceId: z.string().min(1),
  views: z.array(dbViewSchema),
  schema: z.array(dbPropertySchema),
  rows: z.array(dbRowSchema),
  templates: z.array(dbRowTemplateSchema).optional(),
  /** Child page ids explicitly unlinked with `rowPageId: null`; excluded from automatic orphan adoption. */
  unlinkedPageIds: z.array(z.string().min(1)).optional(),
  rev: z.number().int().positive(),
})

/** Stored value of {@link docDbSchema}. */
export type DocDbRow = z.infer<typeof docDbSchema>

/** One comment on a goal or a workspace-work task that does not live as a Space ledger page. */
export const goalCommentSchema = z.object({
  id: z.string().min(1),
  spaceId: z.string().min(1),
  kind: z.enum(['goal', 'task']).optional(),
  goalId: z.string().min(1),
  by: z.string().min(1),
  agentAuthored: z.boolean().optional(),
  forMember: z.string().min(1).optional(),
  text: z.string(),
  at: z.number().int().nonnegative(),
  edited: z.boolean().optional(),
  resolved: z.object({ by: z.string().min(1) }).optional(),
  parent: z.string().min(1).optional(),
  rev: z.number().int().positive(),
})

/** Stored value of {@link goalCommentSchema}. */
export type GoalCommentRow = z.infer<typeof goalCommentSchema>

/** Who stored an uploaded file, when, and the row's revision. */
const uploadStampFields = {
  by: z.string().min(1),
  at: z.number().int().nonnegative(),
  rev: z.number().int().positive(),
}

/** One attachment of a doc, task, or goal, with optional inline content and media type for preview. */
export const attachmentSchema = z.object({
  id: z.string().min(1),
  spaceId: z.string().min(1),
  on: z.object({ kind: z.enum(['doc', 'task', 'goal']), id: z.string().min(1) }),
  name: z.string().min(1),
  size: z.number().int().nonnegative(),
  content: z.string().optional(),
  mediaType: z.string().min(1).optional(),
  ...uploadStampFields,
})

/** Stored value of {@link attachmentSchema}. */
export type AttachmentRow = z.infer<typeof attachmentSchema>

/** Where a doc comment's quote sits in the current text; the ledger's anchor stays pinned to the revision the comment was made on. */
export const commentAnchorSchema = z.object({
  commentId: z.string().min(1),
  spaceId: z.string().min(1),
  block: z.string().min(1),
  from: z.number().int().nonnegative(),
  to: z.number().int().nonnegative(),
  quote: z.string(),
  /** True when the quote no longer appears in the block. */
  detached: z.boolean(),
  rev: z.number().int().positive(),
})

/** Stored value of {@link commentAnchorSchema}. */
export type CommentAnchorRow = z.infer<typeof commentAnchorSchema>

/**
 * Whom an agent wrote a Space ledger comment for. The ledger's access principal only carries rights, so a row without
 * `forMember` names nobody; a comment without a row predates this table.
 */
export const commentSignerSchema = z.object({
  commentId: z.string().min(1),
  forMember: z.string().min(1).optional(),
})

/** Stored value of {@link commentSignerSchema}. */
export type CommentSignerRow = z.infer<typeof commentSignerSchema>

/** One cross-page synced block partitioned by `${spaceId}\0${id}`. */
export const syncedBlockSchema = z.object({
  id: z.string().min(1).max(120),
  spaceId: z.string().min(1).max(120),
  content: z.string().max(200_000),
  sourceDocId: z.string().min(1).optional(),
  referencedBy: z.array(z.string().min(1)).optional(),
  updatedBy: z.string().min(1),
  updatedAt: z.number().int().nonnegative(),
  rev: z.number().int().positive(),
})

/** Stored value of {@link syncedBlockSchema}. */
export type SyncedBlockRecord = z.infer<typeof syncedBlockSchema>

/** Metadata for one binary media asset uploaded for a Space document block, partitioned by `${spaceId}\0${id}`. */
export const docAssetSchema = z.object({
  id: z.string().min(1).max(120),
  spaceId: z.string().min(1).max(120),
  docId: z.string().min(1).optional(),
  name: z.string().min(1).max(300),
  mediaType: z.string().min(1).max(200),
  size: z.number().int().nonnegative(),
  sha256: z.string().min(1),
  /** Relative path under the Space root when stored on the mounted filesystem; absent when stored in `doc_asset_blob`. */
  storagePath: z.string().min(1).optional(),
  ...uploadStampFields,
})

/** Stored value of {@link docAssetSchema}. */
export type DocAssetRecord = z.infer<typeof docAssetSchema>

/** Fallback binary payload storage for doc assets when no mounted Space filesystem directory exists. */
export const docAssetBlobSchema = z.object({
  id: z.string().min(1).max(120),
  spaceId: z.string().min(1).max(120),
  dataBase64: z.string(),
})

/** Stored value of {@link docAssetBlobSchema}. */
export type DocAssetBlobRecord = z.infer<typeof docAssetBlobSchema>

/** Name a member gave one version of a page, keyed by the revision's id. */
const docRevisionNameSchema = z.object({
  revisionId: z.string().min(1).max(120),
  pageId: z.string().min(1).max(120),
  spaceId: z.string().min(1).max(120),
  name: z.string().min(1).max(90),
})

/** Stored value of {@link docRevisionNameSchema}. */
export type DocRevisionNameRow = z.infer<typeof docRevisionNameSchema>

/** A page template every member of a Space can use. */
export const docTemplateSchema = z.object({
  id: z.string().min(1).max(120),
  spaceId: z.string().min(1).max(120),
  title: z.string().min(1).max(300),
  body: z.string(),
  isDefault: z.boolean(),
  used: z.number().int().nonnegative(),
  createdBy: z.string().min(1),
  updatedBy: z.string().min(1),
  createdAt: z.number(),
  updatedAt: z.number(),
  rev: z.number().int().positive(),
  /** A deleted template is kept, hidden, so that undo restores it unchanged. */
  deleted: z.boolean().optional(),
  /** Page properties a new page starts with. */
  meta: z.object({
    status: z.string().optional(),
    project: z.string().optional(),
    goal: z.string().optional(),
    owner: z.string().optional(),
    cover: z.string().optional(),
    icon: z.string().optional(),
  }).optional(),
  /** Views and property columns of a database template; rows are never copied. */
  db: z.object({ views: z.array(dbViewSchema), schema: z.array(dbPropertySchema) }).optional(),
})

/** Stored value of {@link docTemplateSchema}. */
export type DocTemplateRecord = z.infer<typeof docTemplateSchema>

/** A landed agent write to a Space file, kept so its mark outlives the Host. The key is `${spaceId}\0${path}`. */
export const agentWriteSchema = z.object({
  spaceId: z.string().min(1),
  /** Path below the Space directory, `/` separated. */
  path: z.string().min(1),
  /** Agent that wrote. */
  by: z.string().min(1),
  /** Text the file had before the writing turn; absent for a new or oversized file. */
  before: z.string().optional(),
  /** Text the write left; the mark holds only while the file still has it. */
  after: z.string(),
})

/** Stored value of {@link agentWriteSchema}. */
export type AgentWriteRow = z.infer<typeof agentWriteSchema>

/** Storage domain of the knowledge kinds. */
export const workspaceKnowledgeSpec = defineDomain({
  name: 'workspace_knowledge',
  version: 1,
  tables: {
    file: domainTable<string, FileRecord>(fileSchema),
    tab: domainTable<string, TabRecord>(tabSchema),
    notice: domainTable<string, NoticeRow>(noticeSchema),
    doc_trash: domainTable<string, DocTrashRow>(doc_trashSchema),
    doc_meta: domainTable<string, DocMetaRow>(docMetaSchema),
    doc_db: domainTable<string, DocDbRow>(docDbSchema),
    goal_comment: domainTable<string, GoalCommentRow>(goalCommentSchema),
    attachment: domainTable<string, AttachmentRow>(attachmentSchema),
    comment_anchor: domainTable<string, CommentAnchorRow>(commentAnchorSchema),
    comment_signer: domainTable<string, CommentSignerRow>(commentSignerSchema),
    synced_block: domainTable<string, SyncedBlockRecord>(syncedBlockSchema),
    doc_asset: domainTable<string, DocAssetRecord>(docAssetSchema),
    doc_asset_blob: domainTable<string, DocAssetBlobRecord>(docAssetBlobSchema),
    doc_template: domainTable<string, DocTemplateRecord>(docTemplateSchema),
    doc_revision_name: domainTable<string, DocRevisionNameRow>(docRevisionNameSchema),
    agent_write: domainTable<string, AgentWriteRow>(agentWriteSchema),
  },
})
