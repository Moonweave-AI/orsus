/**
 * Durable rows of the knowledge kinds that the Space ledger does not own: file identities and their DSH trash, editor tabs,
 * closure notices, the trash markers of doc subtrees, goal comments, attachments, and moved comment anchors.
 * @module @moonweaveai/dsh-experimental-workspace-knowledge/schema
 */

import { z } from 'zod'
import { defineDomain, domainTable } from '@moonweaveai/dsh-storage-domain'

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
  text: z.object({
    key: z.string().min(1),
    params: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional(),
  }),
  target: z.string().min(1).optional(),
  at: z.number().int().nonnegative(),
  /** Epoch milliseconds the recipient dismissed it. */
  archivedAt: z.number().int().nonnegative().optional(),
  rev: z.number().int().positive(),
})

/** Stored value of {@link noticeSchema}. */
export type NoticeRow = z.infer<typeof noticeSchema>

/** Who trashed a doc page and with which subtree root; absent for pages trashed elsewhere. */
export const doc_trashSchema = z.object({
  pageId: z.string().min(1),
  spaceId: z.string().min(1),
  with: z.string().min(1),
  by: z.string().min(1),
})

/** Stored value of {@link doc_trashSchema}. */
export type DocTrashRow = z.infer<typeof doc_trashSchema>

/** Lifecycle status and optional linked project of a doc page. */
export const docMetaSchema = z.object({
  pageId: z.string().min(1),
  spaceId: z.string().min(1),
  status: z.enum(['draft', 'active', 'archived']).optional(),
  project: z.string().min(1).optional(),
  rev: z.number().int().positive(),
})

/** Stored value of {@link docMetaSchema}. */
export type DocMetaRow = z.infer<typeof docMetaSchema>

/** One comment on a goal or a workspace-work task that does not live as a Space ledger page. */
export const goalCommentSchema = z.object({
  id: z.string().min(1),
  spaceId: z.string().min(1),
  kind: z.enum(['goal', 'task']).optional(),
  goalId: z.string().min(1),
  by: z.string().min(1),
  text: z.string(),
  at: z.number().int().nonnegative(),
  edited: z.boolean().optional(),
  resolved: z.object({ by: z.string().min(1) }).optional(),
  parent: z.string().min(1).optional(),
  rev: z.number().int().positive(),
})

/** Stored value of {@link goalCommentSchema}. */
export type GoalCommentRow = z.infer<typeof goalCommentSchema>

/** One attachment of a doc, task, or goal. The bytes are not stored here; the row names the attached file. */
export const attachmentSchema = z.object({
  id: z.string().min(1),
  spaceId: z.string().min(1),
  on: z.object({ kind: z.enum(['doc', 'task', 'goal']), id: z.string().min(1) }),
  name: z.string().min(1),
  size: z.number().int().nonnegative(),
  by: z.string().min(1),
  at: z.number().int().nonnegative(),
  rev: z.number().int().positive(),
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
    goal_comment: domainTable<string, GoalCommentRow>(goalCommentSchema),
    attachment: domainTable<string, AttachmentRow>(attachmentSchema),
    comment_anchor: domainTable<string, CommentAnchorRow>(commentAnchorSchema),
  },
})
