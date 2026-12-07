/**
 * State and commands of the Docs page: which doc is open, the loaded body, saving, and the actions the components run
 * through the workspace store. Components read {@link DocsModel} and call the commands; nothing here touches React.
 * @module @moonweaveai/cantilune-experimental-client-ui-docs/controller
 */

import { createSnapshotStore, type SnapshotStore } from '@moonweaveai/cantilune-client-store'
import { lab } from '@moonweaveai/cantilune-client-ui-primitives'
import type { EntityBase, EntityOf, KindView, Source, StoreResult, WorkspaceStore } from '@moonweaveai/cantilune-experimental-client-workspace-store/client'
import type { I18nText } from '@moonweaveai/cantilune-experimental-workspace-domain/types'
import type { JsonValue } from '@moonweaveai/cantilune-util-values'
import type { DocsKey } from './locales.ts'
import { parseBlocks, serializeBlocks, type Block } from './markdown.ts'
import type { CommentAnchor, CommentEntity, DocEntity, DocRefFile, DocRefTask, DocsDialog, Person } from './types.ts'

/** The loaded body of the open doc. `epoch` changes whenever the text came from the Host, so the editor restarts from it. */
export interface BodyState {
  readonly id: string
  readonly status: 'loading' | 'ready' | 'error'
  readonly text: string
  readonly headRevisionId: string | null
  readonly epoch: number
}

/** State that belongs to the open page and its chrome. */
export interface DocsUiState {
  /** Open doc, or null before the first doc is chosen. */
  readonly docId: string | null
  readonly commentsOpen: boolean
  readonly outlineOpen: boolean
  readonly sourceMode: boolean
  readonly dialog: DocsDialog
  /** Parent doc id targeted when opening the new-page dialog from the sidebar. */
  readonly templateParentId: string | null
  /** Pending doc id or title queued before the `doc` view hydrated. */
  readonly pendingDocId: string | null
  /** Text selected in the editor that the next comment attaches to. */
  readonly anchor: CommentAnchor | null
  /** `saving` while an edit waits for the Host, `saved` after it, `conflict` when the Host refused a stale revision. */
  readonly save: 'idle' | 'saving' | 'saved' | 'conflict'
  readonly body: BodyState | null
}

/** What the page reads: docs, comments, people, workspace tasks/files for inline linking, link state, and UI state. */
export interface DocsModel {
  readonly status: 'loading' | 'error' | 'ready'
  readonly docs: readonly DocEntity[]
  readonly comments: readonly CommentEntity[]
  readonly people: readonly Person[]
  readonly tasks: readonly DocRefTask[]
  readonly files: readonly DocRefFile[]
  /** False while the change stream is down; the page shows its offline notice. */
  readonly online: boolean
  readonly ui: DocsUiState
}

/** Result of an action as the components need it. */
export type Outcome =
  | { readonly ok: true; readonly value: JsonValue; readonly undo?: () => Promise<Outcome> }
  | { readonly ok: false; readonly key: DocsKey }

const INITIAL: DocsUiState = {
  docId: null,
  commentsOpen: false,
  outlineOpen: false,
  sourceMode: false,
  dialog: null,
  templateParentId: null,
  pendingDocId: null,
  anchor: null,
  save: 'idle',
  body: null,
}
const REASONS = new Set<string>([
  'knowledge.changed', 'comment.empty', 'doc.already-trashed', 'doc.not-found', 'doc.not-shared', 'doc.not-trashed', 'comment.not-found',
])

/**
 * Convert a store result into an outcome.
 * @param result - result of `act` or `undo`.
 * @returns success with an undo callback when the action can be reversed, otherwise the dictionary key that explains it.
 */
export function outcomeOf(result: StoreResult): Outcome {
  return lab.mapStoreOutcome(result, reasonKey)
}

/**
 * Pick the dictionary key for a refusal.
 * @param reason - Host refusal text.
 * @returns `reason.<key>` for a known Host reason, otherwise the generic key.
 */
export const reasonKey: (reason: I18nText) => DocsKey = lab.knownReasonKey<DocsKey>(REASONS, 'reason.generic')

/** How long an edit waits before it is written and comment anchors are updated, so typing sends one revision per pause. */
const WRITE_DELAY_MS = 350

const NO_TASKS: readonly DocRefTask[] = []
const NO_FILES: readonly DocRefFile[] = []

function optionalView<T>(store: WorkspaceStore, kind: string): KindView<T & EntityBase> | undefined {
  return (store as { view(name: string): KindView<T & EntityBase> | undefined }).view(kind)
}

/** Commands and state of the Docs page over one workspace store. */
export class DocsController {
  private readonly state: SnapshotStore<DocsUiState> = createSnapshotStore<DocsUiState>(INITIAL)
  private pending: { readonly id: string; readonly text: string; readonly blocks?: readonly Block[] } | undefined
  private timer: ReturnType<typeof setTimeout> | undefined
  private readonly writing = new Set<string>()
  private selfRev = new Map<string, number>()
  private epoch = 0
  private model: {
    readonly docs: KindView<EntityOf<'doc'>>
    readonly comments: KindView<EntityOf<'comment'>>
    readonly tasks: readonly DocRefTask[]
    readonly files: readonly DocRefFile[]
    readonly people: readonly Person[]
    readonly ui: DocsUiState
    readonly online: boolean
    readonly value: DocsModel
  } | undefined

  /**
   * @param store - the workspace store.
   * @param people - the Space members and agents the page can name.
   */
  constructor(private readonly store: WorkspaceStore, private readonly people: Source<readonly Person[]>) {}

  private get queued(): boolean { return this.pending !== undefined }
  private get queuedDocId(): string | undefined { return this.pending?.id }

  /** Page state, for the top bar and tests. */
  get ui(): SnapshotStore<DocsUiState> { return this.state }

  /** The model source the page, top bar, and breadcrumbs read. */
  readonly source: Source<DocsModel> = {
    getSnapshot: () => this.read(),
    subscribe: (listener) => {
      const stops = [this.store.subscribe(listener), this.state.subscribe(listener), this.people.subscribe(listener)]
      return () => { for (const stop of stops) stop() }
    },
  }

  private read(): DocsModel {
    const docs = this.store.view('doc')
    const comments = this.store.view('comment')
    const tasks = optionalView<DocRefTask>(this.store, 'task')?.items ?? NO_TASKS
    const files = optionalView<DocRefFile>(this.store, 'file')?.items ?? NO_FILES
    const people = this.people.getSnapshot()
    const ui = this.state.getSnapshot()
    const online = this.store.getSnapshot().link === 'live'
    const last = this.model
    const same = last !== undefined && last.docs === docs && last.comments === comments && last.tasks === tasks
      && last.files === files && last.people === people && last.ui === ui && last.online === online
    if (same) return last.value
    const status = docs.status === 'idle' || (docs.status === 'loading' && docs.items.length === 0) ? 'loading'
      : docs.status === 'error' && docs.items.length === 0 ? 'error' : 'ready'
    const value: DocsModel = { status, docs: docs.items, comments: comments.items, people, tasks, files, online, ui }
    this.model = { docs, comments, tasks, files, people, ui, online, value }
    return value
  }

  /** Load both kinds. */
  start(): void {
    void this.store.load('doc')
    void this.store.load('comment')
  }

  /** Reload both kinds after a failed read. */
  reload(): void {
    void this.store.refetch('doc')
    void this.store.refetch('comment')
  }

  /**
   * Open a doc. A write that waits for its pause is sent first.
   * @param id - doc id, or null to clear the selection.
   */
  select(id: string | null): void {
    void this.flush()
    this.state.set({
      ...this.state.getSnapshot(),
      docId: id,
      pendingDocId: null,
      anchor: null,
      save: 'idle',
      body: id === null ? null : { id, status: 'loading', text: '', headRevisionId: null, epoch: this.epoch },
    })
    if (id !== null) void this.loadBody(id)
  }

  /**
   * Resolve a doc id or title against the live docs currently in the store.
   * @param idOrTitle - doc id or title.
   * @returns matching live doc, or undefined.
   */
  resolveDoc(idOrTitle: string): DocEntity | undefined {
    const direct = this.store.find('doc', idOrTitle)
    if (direct !== undefined && direct.trashed !== true) return direct
    const needle = idOrTitle.trim().toLowerCase()
    if (needle === '') return undefined
    return this.store.view('doc').items.find(doc => doc.trashed !== true && doc.title.trim().toLowerCase() === needle)
  }

  /**
   * Open a doc by id or title immediately if loaded, or queue it until the `doc` view hydrates.
   * @param idOrTitle - doc id or title.
   */
  openOrQueue(idOrTitle: string): void {
    const found = this.resolveDoc(idOrTitle)
    if (found !== undefined) {
      this.select(found.id)
      return
    }
    this.state.set({ ...this.state.getSnapshot(), pendingDocId: idOrTitle })
  }

  /**
   * Whether a doc can be opened in this page.
   * @param id - page id or title.
   * @returns true for a live doc the store holds.
   */
  opens(id: string): boolean {
    return this.resolveDoc(id) !== undefined
  }

  /**
   * Keep the body in step with the doc the Host holds: read it again when the doc moved on without this page's own write.
   * @param id - open doc.
   * @param rev - the doc's current revision.
   */
  sync(id: string, rev: number): void {
    const body = this.state.getSnapshot().body
    if (body === null || body.id !== id || body.status === 'loading' || this.selfRev.get(id) === rev) return
    if (this.pending !== undefined || this.writing.has(id)) {
      this.selfRev.set(id, rev)
      return
    }
    void this.loadBody(id)
  }

  private async loadBody(id: string): Promise<void> {
    const result = await this.store.read('doc', id)
    const now = this.state.getSnapshot()
    if (now.docId !== id) return
    if (!result.ok || result.value === null) {
      this.state.set({ ...now, body: { id, status: 'error', text: '', headRevisionId: null, epoch: this.epoch } })
      return
    }
    this.epoch += 1
    this.selfRev.set(id, result.value.rev)
    this.state.set({ ...now, body: { id, status: 'ready', text: result.value.body ?? '', headRevisionId: result.value.headRevisionId, epoch: this.epoch } })
  }

  /** Reload the open doc's body from the Host after a conflict. */
  reloadBody(): void {
    const { docId } = this.state.getSnapshot()
    if (docId === null) return
    this.pending = undefined
    clearTimeout(this.timer)
    this.state.set({ ...this.state.getSnapshot(), save: 'idle' })
    void this.loadBody(docId)
  }

  /** Toggle the comments column. */
  toggleComments(): void {
    const now = this.state.getSnapshot()
    this.state.set({ ...now, commentsOpen: !now.commentsOpen })
  }

  /** Toggle the document outline rail. */
  toggleOutline(): void {
    const now = this.state.getSnapshot()
    this.state.set({ ...now, outlineOpen: !now.outlineOpen })
  }

  /** Toggle between live blocks and raw Markdown source mode. */
  toggleSourceMode(): void {
    const now = this.state.getSnapshot()
    this.state.set({ ...now, sourceMode: !now.sourceMode })
  }

  /**
   * Show a dialog over the page.
   * @param dialog - dialog name, or null to close.
   * @param templateParentId - optional parent doc id when opening the templates dialog.
   */
  openDialog(dialog: DocsDialog, templateParentId?: string | null): void {
    const now = this.state.getSnapshot()
    this.state.set({
      ...now,
      dialog,
      templateParentId: dialog === 'templates' ? (templateParentId ?? null) : null,
    })
  }

  /**
   * Remember the text the editor has selected.
   * @param anchor - the selection, or null when it collapsed.
   */
  setAnchor(anchor: CommentAnchor | null): void {
    const now = this.state.getSnapshot()
    if (anchor === null && now.anchor === null) return
    this.state.set({ ...now, anchor })
  }

  /**
   * Run one action.
   * @param action - registered action name.
   * @param input - its JSON input.
   * @param force - run although bindings exist.
   * @returns the outcome.
   */
  async run(action: string, input: JsonValue, force = false): Promise<Outcome> {
    return outcomeOf(await this.store.act(action, input, force ? { force } : {}))
  }

  /**
   * Queue the editor's blocks for writing. The write and comment reanchoring go out after a pause in typing.
   * @param id - open doc.
   * @param blocks - the editor's current blocks.
   */
  edit(id: string, blocks: readonly Block[]): void {
    this.queueWrite(id, serializeBlocks(blocks), blocks)
  }

  /**
   * Queue raw Markdown text for writing after a pause in typing.
   * @param id - open doc.
   * @param text - raw Markdown text.
   */
  editRaw(id: string, text: string): void {
    this.queueWrite(id, text, parseBlocks(text))
  }

  private queueWrite(id: string, text: string, blocks?: readonly Block[]): void {
    this.pending = blocks === undefined ? { id, text } : { id, text, blocks }
    const now = this.state.getSnapshot()
    this.state.set({
      ...now,
      save: 'saving',
      body: now.body?.id === id ? { ...now.body, text } : now.body,
    })
    clearTimeout(this.timer)
    this.timer = setTimeout(() => { void this.flush() }, WRITE_DELAY_MS)
  }

  /** Write the queued edit now, and reanchor any comments on the document once saved. */
  async flush(): Promise<void> {
    clearTimeout(this.timer)
    const peek = this.pending
    if (peek === undefined) return
    if (this.writing.has(peek.id)) {
      this.timer = setTimeout(() => { void this.flush() }, 50)
      return
    }
    const job = peek
    this.pending = undefined
    this.writing.add(job.id)
    try {
      const body = this.state.getSnapshot().body
      const head = body?.id === job.id ? body.headRevisionId : null
      const outcome = await this.run('writeDoc', { id: job.id, text: job.text, ...head === null ? {} : { expectedHeadId: head } })
      const now = this.state.getSnapshot()
      if (!outcome.ok) {
        this.state.set({ ...now, save: outcome.key === 'reason.knowledge.changed' ? 'conflict' : 'idle' })
        return
      }
      const written = outcome.value as { readonly headRevisionId?: string; readonly rev?: number } | null
      const rev = written?.rev ?? this.store.find('doc', job.id)?.rev
      if (rev !== undefined) this.selfRev.set(job.id, rev)
      const nextHead = written?.headRevisionId ?? now.body?.headRevisionId ?? null
      const newerQueued = this.queuedDocId === job.id
      this.state.set({
        ...now, save: this.queued ? 'saving' : 'saved',
        body: now.body?.id === job.id ? { ...now.body, text: newerQueued ? now.body.text : job.text, headRevisionId: nextHead } : now.body,
      })
      if (job.blocks !== undefined && this.store.view('comment').items.some(c => c.on.kind === 'doc' && c.on.id === job.id)) {
        void this.reanchor(job.id, job.blocks)
      }
    } finally {
      this.writing.delete(job.id)
    }
  }

  /**
   * Copy a doc beside the original. Copies page Markdown body for pages, and copies views, schema, and rows for databases.
   * @param doc - the doc to copy.
   * @param title - title of the copy.
   * @returns the create outcome; its value carries the new id.
   */
  async duplicate(doc: DocEntity, title: string): Promise<Outcome> {
    const created = await this.run('createDoc', { title, parent: doc.parent, kind: doc.kind })
    if (!created.ok) return created
    const newId = (created.value as { readonly id: string }).id
    if (doc.kind === 'db') {
      const db = doc.db
      if (db === undefined) return created
      if (db.views.length > 0 || db.schema.length > 0) {
        const saved = await this.run('saveDbViews', {
          docId: newId,
          ...(db.views.length > 0 ? { views: db.views.map(v => ({ id: v.id, name: v.name, kind: v.kind })) } : {}),
          ...(db.schema.length > 0 ? {
            schema: db.schema.map(s => ({
              id: s.id,
              name: s.name,
              type: s.type,
              show: s.show,
              ...(s.locked === undefined ? {} : { locked: s.locked }),
              ...(s.options === undefined ? {} : { options: [...s.options] }),
            })),
          } : {}),
        })
        if (!saved.ok) return saved
      }
      if (db.rows.length > 0) {
        const imported = await this.run('importDbCsv', {
          docId: newId,
          rows: db.rows.map((r) => {
            const values: Record<string, string | number | boolean | string[]> = {}
            if (r.values !== undefined) {
              for (const [k, v] of Object.entries(r.values)) {
                values[k] = typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' ? v : [...v]
              }
            }
            const cloned: Record<string, JsonValue> = {
              title: r.title,
              status: r.status,
              owner: r.owner,
              date: r.date,
              area: [...r.area],
              risk: r.risk,
            }
            if (r.note !== undefined) cloned['note'] = r.note
            if (r.task !== undefined) cloned['task'] = r.task
            if (r.hue !== undefined) cloned['hue'] = r.hue
            if (r.values !== undefined) cloned['values'] = values
            return cloned
          }),
        })
        if (!imported.ok) return imported
      }
      return created
    }
    const body = this.state.getSnapshot().body
    if (doc.kind !== 'page' || body?.id !== doc.id || body.text === '') return created
    const written = await this.run('writeDoc', { id: newId, text: body.text })
    return written.ok ? created : written
  }

  /**
   * Move comment anchors to where their text now sits.
   * @param id - open doc.
   * @param blocks - the editor's blocks.
   */
  async reanchor(id: string, blocks: readonly { readonly id: string; readonly text: string }[]): Promise<void> {
    await this.run('reanchorComments', { doc: id, blocks: blocks.map(block => ({ id: block.id, text: block.text })) })
  }

  /** Release the timer. */
  dispose(): void {
    clearTimeout(this.timer)
  }
}
