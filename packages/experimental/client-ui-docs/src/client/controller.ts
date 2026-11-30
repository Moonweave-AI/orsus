/**
 * State and commands of the Docs page: which doc is open, the loaded body, saving, and the actions the components run
 * through the workspace store. Components read {@link DocsModel} and call the commands; nothing here touches React.
 * @module @moonweaveai/dsh-experimental-client-ui-docs/controller
 */

import { createSnapshotStore, type SnapshotStore } from '@moonweaveai/dsh-client-store'
import type { EntityOf, KindView, Source, StoreResult, WorkspaceStore } from '@moonweaveai/dsh-experimental-client-workspace-store/client'
import type { I18nText } from '@moonweaveai/dsh-experimental-workspace-domain/types'
import type { JsonValue } from '@moonweaveai/dsh-util-values'
import type { DocsKey } from './locales.ts'
import { serializeBlocks, type Block } from './markdown.ts'
import type { CommentAnchor, CommentEntity, DocEntity, DocsDialog, Person } from './types.ts'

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
  readonly dialog: DocsDialog
  /** Text selected in the editor that the next comment attaches to. */
  readonly anchor: CommentAnchor | null
  /** `saving` while an edit waits for the Host, `saved` after it, `conflict` when the Host refused a stale revision. */
  readonly save: 'idle' | 'saving' | 'saved' | 'conflict'
  readonly body: BodyState | null
}

/** What the page reads: both kinds, the people, the link state, and the page state. */
export interface DocsModel {
  readonly status: 'loading' | 'error' | 'ready'
  readonly docs: readonly DocEntity[]
  readonly comments: readonly CommentEntity[]
  readonly people: readonly Person[]
  /** False while the change stream is down; the page shows its offline notice. */
  readonly online: boolean
  readonly ui: DocsUiState
}

/** Result of an action as the components need it. */
export type Outcome =
  | { readonly ok: true; readonly value: JsonValue; readonly undo?: () => Promise<Outcome> }
  | { readonly ok: false; readonly key: DocsKey }

const INITIAL: DocsUiState = { docId: null, commentsOpen: false, dialog: null, anchor: null, save: 'idle', body: null }
const REASONS = new Set<string>([
  'knowledge.changed', 'comment.empty', 'doc.already-trashed', 'doc.not-found', 'doc.not-shared', 'doc.not-trashed', 'comment.not-found',
])

/**
 * Convert a store result into an outcome.
 * @param result - result of `act` or `undo`.
 * @returns success with an undo callback when the action can be reversed, otherwise the dictionary key that explains it.
 */
export function outcomeOf(result: StoreResult): Outcome {
  if (result.ok) {
    const { undo } = result
    if (undo === undefined) return { ok: true, value: result.value }
    return { ok: true, value: result.value, undo: async () => outcomeOf(await undo.undo()) }
  }
  if (result.status === 'pending') return { ok: false, key: 'reason.pending' }
  if (result.status === 'unavailable') return { ok: false, key: 'reason.unavailable' }
  return { ok: false, key: reasonKey(result.reason) }
}

/**
 * Pick the dictionary key for a refusal.
 * @param reason - Host reason.
 * @returns `reason.<key>` for a known reason, otherwise the generic key.
 */
export function reasonKey(reason: I18nText): DocsKey {
  return REASONS.has(reason.key) ? `reason.${reason.key}` as DocsKey : 'reason.generic'
}

/** How long an edit waits before it is written, so typing sends one revision per pause. */
const WRITE_DELAY_MS = 700

/** Commands and state of the Docs page over one workspace store. */
export class DocsController {
  private readonly state: SnapshotStore<DocsUiState> = createSnapshotStore<DocsUiState>(INITIAL)
  private pending: { readonly id: string; readonly text: string } | undefined
  private timer: ReturnType<typeof setTimeout> | undefined
  private selfRev = new Map<string, number>()
  private epoch = 0
  private model: { readonly docs: KindView<EntityOf<'doc'>>; readonly comments: KindView<EntityOf<'comment'>>; readonly people: readonly Person[]; readonly ui: DocsUiState; readonly online: boolean; readonly value: DocsModel } | undefined

  /**
   * @param store - the workspace store.
   * @param people - the Space members and agents the page can name.
   */
  constructor(private readonly store: WorkspaceStore, private readonly people: Source<readonly Person[]>) {}

  private get queued(): boolean { return this.pending !== undefined }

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
    const people = this.people.getSnapshot()
    const ui = this.state.getSnapshot()
    const online = this.store.getSnapshot().link === 'live'
    const last = this.model
    const same = last !== undefined && last.docs === docs && last.comments === comments && last.people === people
      && last.ui === ui && last.online === online
    if (same) return last.value
    const status = docs.status === 'idle' || (docs.status === 'loading' && docs.items.length === 0) ? 'loading'
      : docs.status === 'error' && docs.items.length === 0 ? 'error' : 'ready'
    const value: DocsModel = { status, docs: docs.items, comments: comments.items, people, online, ui }
    this.model = { docs, comments, people, ui, online, value }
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
    this.state.set({ ...this.state.getSnapshot(), docId: id, anchor: null, save: 'idle', body: id === null ? null : { id, status: 'loading', text: '', headRevisionId: null, epoch: this.epoch } })
    if (id !== null) void this.loadBody(id)
  }

  /**
   * Whether a doc can be opened in this page.
   * @param id - page id.
   * @returns true for a live doc the store holds.
   */
  opens(id: string): boolean {
    const doc = this.store.find('doc', id)
    return doc !== undefined && doc.trashed !== true
  }

  /**
   * Keep the body in step with the doc the Host holds: read it again when the doc moved on without this page's own write.
   * @param id - open doc.
   * @param rev - the doc's current revision.
   */
  sync(id: string, rev: number): void {
    const body = this.state.getSnapshot().body
    if (body === null || body.id !== id || body.status === 'loading' || this.selfRev.get(id) === rev) return
    if (this.pending !== undefined) return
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

  /**
   * Show a dialog over the page.
   * @param dialog - dialog name, or null to close.
   */
  openDialog(dialog: DocsDialog): void {
    this.state.set({ ...this.state.getSnapshot(), dialog })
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
   * Queue the editor's blocks for writing. The write goes out after a pause in typing.
   * @param id - open doc.
   * @param blocks - the editor's current blocks.
   */
  edit(id: string, blocks: readonly Block[]): void {
    this.pending = { id, text: serializeBlocks(blocks) }
    this.state.set({ ...this.state.getSnapshot(), save: 'saving' })
    clearTimeout(this.timer)
    this.timer = setTimeout(() => { void this.flush() }, WRITE_DELAY_MS)
  }

  /** Write the queued edit now. */
  async flush(): Promise<void> {
    clearTimeout(this.timer)
    const job = this.pending
    this.pending = undefined
    if (job === undefined) return
    const body = this.state.getSnapshot().body
    const head = body?.id === job.id ? body.headRevisionId : null
    const outcome = await this.run('writeDoc', { id: job.id, text: job.text, ...head === null ? {} : { expectedHeadId: head } })
    const now = this.state.getSnapshot()
    if (!outcome.ok) {
      this.state.set({ ...now, save: outcome.key === 'reason.knowledge.changed' ? 'conflict' : 'idle' })
      return
    }
    const written = outcome.value as { readonly headRevisionId: string }
    const rev = this.store.find('doc', job.id)?.rev
    if (rev !== undefined) this.selfRev.set(job.id, rev)
    this.state.set({
      ...now, save: this.queued ? 'saving' : 'saved',
      body: now.body?.id === job.id ? { ...now.body, text: job.text, headRevisionId: written.headRevisionId } : now.body,
    })
  }

  /**
   * Copy a doc beside the original.
   * @param doc - the doc to copy.
   * @param title - title of the copy.
   * @returns the create outcome; its value carries the new id. A page's text is written after the create.
   */
  async duplicate(doc: DocEntity, title: string): Promise<Outcome> {
    const created = await this.run('createDoc', { title, parent: doc.parent, kind: doc.kind })
    const body = this.state.getSnapshot().body
    if (!created.ok || doc.kind !== 'page' || body?.id !== doc.id || body.text === '') return created
    const written = await this.run('writeDoc', { id: (created.value as { readonly id: string }).id, text: body.text })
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
