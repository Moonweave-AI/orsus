/**
 * Entity and port vocabulary of the Docs page: the `doc` and `comment` kinds as the Host serves them, the people the
 * page names, and the actions its container provides to the components.
 * @module @moonweaveai/dsh-experimental-client-ui-docs/client
 */

import type { EntityBase, KindView, StoreResult } from '@moonweaveai/dsh-experimental-client-workspace-store/client'

/** A doc: a page, a database, or a folder of the Space ledger. */
export interface DocEntity extends EntityBase {
  readonly title: string
  readonly kind: 'page' | 'db' | 'folder'
  readonly parent: string | null
  readonly order: number
  readonly fav?: boolean
  readonly agent?: string
  readonly icon?: string
  readonly by?: string
  readonly status?: 'draft' | 'active' | 'archived'
  readonly project?: string
  readonly updated: number
  readonly mentions: { readonly tasks: readonly string[]; readonly files: readonly string[]; readonly docs: readonly string[] }
  readonly shares: readonly { readonly who: string; readonly role: 'view' | 'edit' }[]
  readonly headRevisionId: string | null
  readonly trashed?: boolean
  readonly trashedAt?: number
  readonly trashedWith?: string
  readonly trashedBy?: string
  /** Markdown text; present in a `get` and in action patches, absent in a list. */
  readonly body?: string
}

/** One text range a comment is anchored to. */
export interface CommentAnchor {
  readonly block: string
  readonly from: number
  readonly to: number
  readonly quote: string
}

/** A comment on a doc, task, or goal. */
export interface CommentEntity extends EntityBase {
  readonly on: { readonly kind: 'doc' | 'task' | 'goal'; readonly id: string }
  readonly by: string
  readonly text: string
  readonly at: number
  readonly edited?: boolean
  readonly resolved?: boolean
  readonly anchor?: CommentAnchor
  readonly detached?: boolean
  readonly parent?: string
}

declare module '@moonweaveai/dsh-experimental-client-workspace-store/client' {
  interface WorkspaceKinds {
    /** Pages, databases, and folders. */
    doc: DocEntity
    /** Comments on docs, tasks, and goals. */
    comment: CommentEntity
  }
}

/** A member or agent the page can name. */
export interface Person {
  readonly id: string
  readonly name: string
  readonly kind: 'human' | 'agent'
  /** Whether this person is the signed-in member. */
  readonly self: boolean
}

/** Loaded docs. */
export type DocsView = KindView<DocEntity>
/** Loaded comments. */
export type CommentsView = KindView<CommentEntity>

/** Dialog the page shows over the document, or none. */
export type DocsDialog = 'share' | 'templates' | 'trash' | 'move' | 'delete' | null

/** State shared by the page, its top-bar actions, and the comments column. */
export interface DocsUi {
  /** Open doc, or null before the first doc is chosen. */
  readonly docId: string | null
  readonly commentsOpen: boolean
  readonly dialog: DocsDialog
  /** Text selected in the editor that the next comment attaches to. */
  readonly anchor: CommentAnchor | null
  /** `saving` while an edit waits for the Host, `saved` after it, `conflict` when the Host refused a stale revision. */
  readonly save: 'idle' | 'saving' | 'saved' | 'conflict'
}

/** Result of an action the page ran; `undo` is present when the Host offered one. */
export type ActionResult = StoreResult
