/**
 * Entity and port vocabulary of the Docs page: the `doc`, `comment`, and `synced_block` kinds as the Host serves them,
 * the people the page names, persisted database view configs, and the actions its container provides to the components.
 * @module @moonweaveai/orsus-experimental-client-ui-docs/client
 */

import type { DocumentPreviewView, EntityBase, KindView, StoreResult } from '@moonweaveai/orsus-experimental-client-workspace-store/client'

/** Supported database view layouts. */
export type DbViewKind =
  | 'table' | 'board' | 'gallery' | 'list' | 'feed' | 'dashboard'
  | 'calendar' | 'timeline' | 'chart' | 'chart_bar' | 'chart_line' | 'chart_donut' | 'chart_pie' | 'form'

/** Supported database row statuses. */
export type DbRowStatus = 'todo' | 'progress' | 'review' | 'blocked' | 'done'

/** Supported database row risk levels. */
export type DbRowRisk = 'low' | 'medium' | 'high'

/** Supported database column property types. */
export type DbPropertyType =
  | 'text' | 'number' | 'select' | 'multi' | 'multi_select' | 'status'
  | 'date' | 'person' | 'checkbox' | 'url' | 'email' | 'phone' | 'relation'
  | 'files' | 'rollup' | 'formula' | 'created_time' | 'last_edited_time'
  | 'created_by' | 'last_edited_by' | 'unique_id' | 'button'

/** Supported database view filter operators matching `workspace-knowledge/schema`. */
export type DbFilterOp =
  | 'eq' | 'neq' | 'contains' | 'not_contains' | 'starts_with' | 'ends_with'
  | 'gt' | 'gte' | 'lt' | 'lte' | 'is_empty' | 'is_not_empty' | 'in' | 'not_in'

/** Value stored in one saved database view filter predicate. */
export type DbViewFilterValue = string | number | boolean | readonly string[] | null

/** One saved filter predicate on a database view. */
export interface DbViewFilterEntity {
  readonly property: string
  readonly op: DbFilterOp
  readonly value?: DbViewFilterValue
}

/** One saved sort rule on a database view. */
export interface DbViewSortEntity {
  readonly property: string
  readonly dir: 'asc' | 'desc'
}

/** Supported chart types for database chart views. */
export type DbChartType = 'bar' | 'line' | 'donut' | 'pie'

/** Supported aggregation modes for database chart views. */
export type DbChartAggregation = 'count' | 'sum' | 'avg' | 'min' | 'max'

/** Saved axis and aggregation settings for a database chart view. */
export interface DbChartConfigEntity {
  readonly type?: DbChartType
  readonly xProperty?: string
  readonly yProperty?: string
  readonly groupProperty?: string
  readonly aggregation?: DbChartAggregation
  readonly showLegend?: boolean
  readonly showValues?: boolean
}

/** One nested filter group combined via AND or OR inside a database view. */
export interface DbViewFilterGroupEntity {
  readonly logic: 'and' | 'or'
  readonly filters: readonly DbViewFilterEntity[]
}

/** Supported bottom summary calculation modes for database columns. */
export type DbColCalcMode =
  | 'count'
  | 'count_values'
  | 'count_empty'
  | 'sum'
  | 'avg'
  | 'min'
  | 'max'
  | 'percent_checked'

/** One saved view tab of a database doc with per-view persisted query/layout configuration. */
export interface DbViewEntity {
  readonly id: string
  readonly name: string
  readonly kind: DbViewKind
  readonly filters?: readonly DbViewFilterEntity[]
  readonly filterLogic?: 'and' | 'or'
  readonly filterGroups?: readonly DbViewFilterGroupEntity[]
  readonly sorts?: readonly DbViewSortEntity[]
  readonly groupBy?: string | null
  readonly hiddenProperties?: readonly string[]
  readonly chartConfig?: DbChartConfigEntity
  readonly colWidths?: Readonly<Record<string, number>>
  readonly colCalcs?: Readonly<Record<string, DbColCalcMode>>
}

/** One column definition of a database doc. */
export interface DbPropertyEntity {
  readonly id: string
  readonly name: string
  readonly type: DbPropertyType
  readonly show: boolean
  readonly locked?: boolean
  readonly options?: readonly string[]
  readonly optionColors?: Readonly<Record<string, string>>
  readonly format?: string
}

/** Reusable row template stored on a database doc. */
export interface DbRowTemplateEntity {
  readonly id: string
  readonly name: string
  readonly title: string
  readonly icon?: string
  readonly body?: string
  readonly values?: Readonly<Record<string, DbCellValue>>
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
  readonly createdAt?: number
  readonly createdBy?: string
  readonly editedAt?: number
  readonly editedBy?: string
  readonly uid?: number
  readonly values?: Readonly<Record<string, DbCellValue>>
}

/** Database payload projected on a database doc. */
export interface DocDbEntity {
  readonly views: readonly DbViewEntity[]
  readonly schema: readonly DbPropertyEntity[]
  readonly rows: readonly DbRowEntity[]
  readonly templates?: readonly DbRowTemplateEntity[]
}

/** One historical revision returned by `listDocRevisions`. */
export interface DocRevision {
  readonly id: string
  readonly sequence: number
  readonly text: string
  readonly authorId: string
  readonly createdAt: number
  readonly current: boolean
  /** Name a member gave this version. */
  readonly name?: string
}

/** A doc: a page, a database, or a legacy folder of the Space ledger. */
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
  /** Plain-text excerpt projected in list queries for hover cards and inline embeds. */
  readonly excerpt?: string
  /** Markdown text; present in a `get` and in action patches, absent in a list. */
  readonly body?: string
  /** Whether the page keeps its own access list: only its `shares` and the Space owners read it. */
  readonly restricted?: true
  /** The page above that keeps its own access list and so also decides who reads this one. */
  readonly restrictedBy?: string
  /** What a reader who may not write can do; present only in that reader's `get`. */
  readonly access?: 'comment' | 'view'
  /** Whether the reader may change who has access; present only in that reader's `get`. */
  readonly mayShare?: true
  /** The newest run of agent revisions; present only in a `get` whose head an agent wrote. */
  readonly agentChange?: AgentChange
}

/** An agent's latest revisions of a page with the text they replaced. */
export interface AgentChange {
  readonly by: string
  readonly revisionId: string
  readonly at: number
  readonly before: string
}

/** A page template the Space shares. */
export interface DocTemplateEntity extends EntityBase {
  readonly title: string
  readonly body: string
  readonly isDefault: boolean
  readonly used: number
  readonly createdBy: string
  readonly updated: number
  readonly meta?: TemplateMeta
  readonly db?: TemplateDb
}

/** Page properties a page made from a template starts with. */
export interface TemplateMeta {
  readonly status?: string
  readonly project?: string
  readonly goal?: string
  readonly owner?: string
  readonly cover?: string
  readonly icon?: string
}

/** Views and property columns of a database template. */
export interface TemplateDb {
  readonly views: readonly DbViewEntity[]
  readonly schema: readonly DbPropertyEntity[]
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
  /** Set on a comment left through the public link by someone without an account. */
  readonly publicVisitor?: boolean
  /** Name the visitor typed; anyone can type any name. */
  readonly visitorName?: string
}

/** Cross-page synced block entity projected from `workspace-knowledge`. */
export interface SyncedBlockEntity extends EntityBase {
  readonly content: string
  readonly sourceDocId?: string
  readonly referencedBy?: readonly string[]
  readonly updatedBy: string
  readonly updatedAt: number
}

/** Inline preview of an uploaded Office, table, or text asset. */
export type DocumentAssetPreview = DocumentPreviewView

/** Uploaded binary media asset metadata returned by `uploadDocAsset` / `getDocAsset`. */
export interface DocAssetPayload {
  readonly id: string
  readonly name: string
  readonly mediaType: string
  readonly size: number
  readonly sha256: string
  readonly uri: string
  readonly by: string
  readonly at: number
  readonly docId?: string
  readonly dataBase64?: string
  readonly dataUrl?: string
  readonly preview?: DocumentAssetPreview
}

/** Open Graph / HTML preview metadata returned by `unfurlUrl`. */
export interface UnfurlMetadata {
  readonly url: string
  readonly title: string
  readonly description: string
  readonly image?: string
  readonly frameBlocked?: boolean
  readonly favicon?: string
  readonly siteName?: string
  readonly ok: boolean
}

declare module '@moonweaveai/orsus-experimental-client-workspace-store/client' {
  interface WorkspaceKinds {
    /** Pages, databases, and legacy folders. */
    doc: DocEntity
    /** Comments on docs, tasks, and goals. */
    comment: CommentEntity
    /** Cross-page synced content blocks. */
    synced_block: SyncedBlockEntity
    /** Page templates shared with the Space. */
    doc_template: DocTemplateEntity
  }
}

/** A member or agent the page can name. */
export interface Person {
  readonly id: string
  readonly name: string
  readonly kind: 'human' | 'agent'
  /** Optional persisted agent avatar look (`<shape>:<color>`). */
  readonly avatar?: string
  /** Whether this person is currently online. */
  readonly online?: boolean
  /** Whether this person is the signed-in member. */
  readonly self: boolean
}

/** Minimal workspace task reference offered by the inline `@` / `/task` object picker. */
export interface DocRefTask {
  readonly id: string
  readonly title: string
  readonly status?: string
  readonly assignee?: string | null
  readonly trashed?: boolean
}

/** Project a page can belong to. */
export interface DocRefProject {
  readonly id: string
  readonly name: string
  readonly status?: string
}

/** Goal a page can serve. */
export interface DocRefGoal {
  readonly id: string
  readonly title: string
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
  /** `saving` while an edit waits for the Host, `saved` after it, `conflict` on a stale revision, `error` on a failed write. */
  readonly save: 'idle' | 'saving' | 'saved' | 'conflict' | 'error'
}

/** Result of an action the page ran; `undo` is present when the Host offered one. */
export type ActionResult = StoreResult
