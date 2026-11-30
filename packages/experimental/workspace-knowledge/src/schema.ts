/**
 * Durable rows of the knowledge kinds that the Space ledger does not own: file identities and their DSH trash, editor tabs,
 * closure notices, and the trash markers of doc subtrees.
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

/** Storage domain of the knowledge kinds. */
export const workspaceKnowledgeSpec = defineDomain({
  name: 'workspace_knowledge',
  version: 1,
  tables: {
    file: domainTable<string, FileRecord>(fileSchema),
    tab: domainTable<string, TabRecord>(tabSchema),
    notice: domainTable<string, NoticeRow>(noticeSchema),
    doc_trash: domainTable<string, DocTrashRow>(doc_trashSchema),
  },
})
