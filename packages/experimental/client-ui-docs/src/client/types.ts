/**
 * Entity and port vocabulary of the Docs page: the `doc` and `comment` kinds as the Host serves them, the people the
 * page names, and the actions its container provides to the components.
 * @module @moonweaveai/cantilune-experimental-client-ui-docs/client
 */

import type { EntityBase, KindView, StoreResult } from '@moonweaveai/cantilune-experimental-client-workspace-store/client'

/** Supported database view layouts. */
export type DbViewKind =
  | 'table' | 'board' | 'gallery' | 'list' | 'feed' | 'dashboard'
  | 'calendar' | 'timeline' | 'chart_bar' | 'chart_line' | 'chart_donut' | 'form'

/** Supported database row statuses. */
export type DbRowStatus = 'todo' | 'progress' | 'review' | 'blocked' | 'done'

/** Supported database row risk levels. */
export type DbRowRisk = 'low' | 'medium' | 'high'

/** Supported database column property types. */
export type DbPropertyType =
  | 'text' | 'number' | 'select' | 'multi' | 'multi_select' | 'status'
  | 'date' | 'person' | 'checkbox' | 'url' | 'relation'

/** One saved view tab of a database doc. */
export interface DbViewEntity {
  readonly id: string
  readonly name: string
  readonly kind: DbViewKind
}

/** One column definition of a database doc. */
export interface DbPropertyEntity {
  readonly id: string
  readonly name: string
  readonly type: DbPropertyType
  readonly show: boolean
  readonly locked?: boolean
  readonly options?: readonly string[]
}

/** Value stored for one custom property cell inside a database row. */
export type DbCellValue = string | number | boolean | readonly string[]

/** One row inside a database doc. */
export interface DbRowEntity {
  readonly id: string
  readonly title: string
  readonly status: DbRowStatus
  readonly owner: string
  readonly date: string
  readonly endDate?: string
  readonly area: readonly string[]
  readonly risk: DbRowRisk
  readonly note?: string
  readonly task?: string
  readonly hue?: number
  readonly cover?: string
  readonly icon?: string
  readonly rowPageId?: string
  readonly values?: Readonly<Record<string, DbCellValue>>
}

/** Database payload projected on a database doc. */
export interface DocDbEntity {
  readonly views: readonly DbViewEntity[]
  readonly schema: readonly DbPropertyEntity[]
  readonly rows: readonly DbRowEntity[]
}

/** One historical revision returned by `listDocRevisions`. */
export interface DocRevision {
  readonly id: string
  readonly sequence: number
  readonly text: string
  readonly authorId: string
  readonly createdAt: number
  readonly current: boolean
}

/** A doc: a page, a database, or a folder of the Space ledger. */
export interface DocEntity extends EntityBase {
  readonly title: string
  readonly kind: 'page' | 'db' | 'folder'
  readonly parent: string | null
  readonly order: number
  readonly fav?: boolean
  readonly agent?: string
  readonly icon?: string
  readonly cover?: string
  readonly by?: string
  readonly owner?: string
  readonly status?: 'todo' | 'progress' | 'done' | 'draft' | 'active' | 'archived'
  readonly project?: string
  readonly goal?: string
  readonly created?: number
  readonly updated: number
  readonly mentions: { readonly tasks: readonly string[]; readonly files: readonly string[]; readonly docs: readonly string[] }
  readonly shares: readonly { readonly who: string; readonly role: 'view' | 'edit' }[]
  readonly headRevisionId: string | null
  readonly db?: DocDbEntity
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

declare module '@moonweaveai/cantilune-experimental-client-workspace-store/client' {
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

/** Minimal workspace task reference offered by the inline `@` / `/task` object picker. */
export interface DocRefTask {
  readonly id: string
  readonly title: string
  readonly status?: string
  readonly trashed?: boolean
}

/** Minimal workspace file reference offered by the inline `@` / `/file` object picker. */
export interface DocRefFile {
  readonly id: string
  readonly name: string
  readonly kind?: string
  readonly trashed?: boolean
}

/** Loaded docs. */
export type DocsView = KindView<DocEntity>
/** Loaded comments. */
export type CommentsView = KindView<CommentEntity>

/** Dialog the page shows over the document, or none. */
export type DocsDialog = 'share' | 'templates' | 'trash' | 'move' | 'delete' | 'history' | 'saveTemplate' | 'manageTemplates' | 'importExport' | null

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
