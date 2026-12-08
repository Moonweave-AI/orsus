/**
 * State and commands of the Docs page: which doc is open, the loaded body, saving, cross-page synced blocks,
 * media asset storage, URL unfurling, AI block runner, and the actions the components run through the workspace store.
 * Components read {@link DocsModel} and call the commands; nothing here touches React.
 * @module @moonweaveai/orsus-experimental-client-ui-docs/controller
 */

import { createSnapshotStore, type SnapshotStore } from '@moonweaveai/orsus-client-store'
import { lab } from '@moonweaveai/orsus-client-ui-primitives'
import { parseEntityUri } from '@moonweaveai/orsus-entity-ref/types'
import type { EntityBase, EntityOf, KindView, Source, StoreResult, WorkspaceStore } from '@moonweaveai/orsus-experimental-client-workspace-store/client'
import type { I18nText } from '@moonweaveai/orsus-experimental-workspace-domain/types'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import type { DocsAiRequest, DocsAiResult, DocsAiRunner } from './ai-runner.ts'
import type { DocsKey } from './locales.ts'
import { parseBlocks, serializeBlocks, type Block } from './markdown.ts'
import type {
  CommentAnchor, CommentEntity, DbViewEntity, DocAssetPayload, DocEntity, DocRefFile, DocRefTask,
  DocsDialog, DocumentAssetPreview, Person, SyncedBlockEntity, UnfurlMetadata,
} from './types.ts'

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

/** What the page reads: docs, comments, synced blocks, people, workspace tasks/files for inline linking, link state, and UI state. */
export interface DocsModel {
  readonly status: 'loading' | 'error' | 'ready'
  readonly docs: readonly DocEntity[]
  readonly comments: readonly CommentEntity[]
  readonly syncedBlocks: readonly SyncedBlockEntity[]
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

/**
 * Serialize one {@link DbViewEntity} into a JSON-safe payload for `saveDbViews`, preserving
 * `filters`, `sorts`, `groupBy`, `hiddenProperties`, and `chartConfig`.
 * @param view - view tab entity.
 * @returns JSON-safe view object.
 */
export function serializeDbView(view: DbViewEntity): JsonValue {
  const out: Record<string, JsonValue> = {
    id: view.id,
    name: view.name,
    kind: view.kind,
  }
  if (view.filters !== undefined) {
    const isStringList = (value: unknown): value is readonly string[] => Array.isArray(value)
    out['filters'] = view.filters.map((filter): JsonValue => {
      const f: Record<string, JsonValue> = { property: filter.property, op: filter.op }
      if (filter.value !== undefined) {
        f['value'] = isStringList(filter.value) ? [...filter.value] : filter.value
      }
      return f
    })
  }
  if (view.filterLogic !== undefined) out['filterLogic'] = view.filterLogic
  if (view.sorts !== undefined) {
    out['sorts'] = view.sorts.map((sort): JsonValue => ({ property: sort.property, dir: sort.dir }))
  }
  if (view.groupBy !== undefined) out['groupBy'] = view.groupBy
  if (view.hiddenProperties !== undefined) out['hiddenProperties'] = [...view.hiddenProperties]
  if (view.chartConfig !== undefined) {
    const cfg: Record<string, JsonValue> = {}
    if (view.chartConfig.type !== undefined) cfg['type'] = view.chartConfig.type
    if (view.chartConfig.xProperty !== undefined) cfg['xProperty'] = view.chartConfig.xProperty
    if (view.chartConfig.yProperty !== undefined) cfg['yProperty'] = view.chartConfig.yProperty
    if (view.chartConfig.groupProperty !== undefined) cfg['groupProperty'] = view.chartConfig.groupProperty
    if (view.chartConfig.aggregation !== undefined) cfg['aggregation'] = view.chartConfig.aggregation
    if (view.chartConfig.showLegend !== undefined) cfg['showLegend'] = view.chartConfig.showLegend
    if (view.chartConfig.showValues !== undefined) cfg['showValues'] = view.chartConfig.showValues
    if (Object.keys(cfg).length > 0) out['chartConfig'] = cfg
  }
  if (view.colWidths !== undefined && Object.keys(view.colWidths).length > 0) {
    out['colWidths'] = { ...view.colWidths }
  }
  if (view.colCalcs !== undefined && Object.keys(view.colCalcs).length > 0) {
    out['colCalcs'] = { ...view.colCalcs }
  }
  return out
}

/**
 * Extract the bare asset id from an asset id or `orsus://doc_asset/<id>` / `cantilune://workspace/doc_asset/<id>` URI.
 * @param idOrUri - asset id or canonical/legacy URI.
 * @returns bare asset id, or empty string when invalid.
 */
export function extractDocAssetId(idOrUri: string): string {
  const trimmed = idOrUri.trim()
  if (trimmed === '') return ''
  const parsed = parseEntityUri(trimmed)
  if (parsed !== undefined && parsed.kind === 'doc_asset') return parsed.id
  return trimmed
}

/** How long an edit waits before it is written and comment anchors are updated, so typing sends one revision per pause. */
const WRITE_DELAY_MS = 350

const NO_TASKS: readonly DocRefTask[] = []
const NO_FILES: readonly DocRefFile[] = []
const NO_SYNCED: readonly SyncedBlockEntity[] = []

function optionalView<T>(store: WorkspaceStore, kind: string): KindView<T & EntityBase> | undefined {
  return (store as { view(name: string): KindView<T & EntityBase> | undefined }).view(kind)
}

function asRecord(value: JsonValue): Record<string, JsonValue> | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null
  return value
}

const VALID_PREVIEW_FORMATS = new Set(['docx', 'xlsx', 'pptx', 'csv', 'markdown', 'json', 'text', 'unsupported'])

function parseDocumentAssetPreview(raw: JsonValue | undefined): DocumentAssetPreview | undefined {
  if (raw === undefined) return undefined
  const rec = asRecord(raw)
  if (rec === null || typeof rec['format'] !== 'string' || !VALID_PREVIEW_FORMATS.has(rec['format'])) return undefined
  const sheets = Array.isArray(rec['sheets'])
    ? rec['sheets'].flatMap((entry) => {
      const sheet = asRecord(entry)
      if (sheet === null || typeof sheet['name'] !== 'string' || !Array.isArray(sheet['rows'])) return []
      const rows = sheet['rows']
        .filter((row): row is JsonValue[] => Array.isArray(row))
        .map(row => row.map((cell) => {
          if (typeof cell === 'string') return cell
          if (typeof cell === 'number' || typeof cell === 'boolean') return String(cell)
          if (cell === null) return ''
          return JSON.stringify(cell)
        }))
      return [{ name: sheet['name'], rows }]
    })
    : undefined
  const slides = Array.isArray(rec['slides'])
    ? rec['slides'].flatMap((entry) => {
      const slide = asRecord(entry)
      if (slide === null || typeof slide['index'] !== 'number' || !Array.isArray(slide['lines'])) return []
      const lines = slide['lines'].filter((line): line is string => typeof line === 'string')
      return [{ index: slide['index'], lines }]
    })
    : undefined
  return {
    format: rec['format'] as DocumentAssetPreview['format'],
    ...(typeof rec['html'] === 'string' ? { html: rec['html'] } : {}),
    ...(typeof rec['text'] === 'string' ? { text: rec['text'] } : {}),
    ...(sheets === undefined || sheets.length === 0 ? {} : { sheets }),
    ...(slides === undefined || slides.length === 0 ? {} : { slides }),
    ...(rec['truncated'] === true ? { truncated: true } : {}),
  }
}

/** Commands and state of the Docs page over one workspace store. */
export class DocsController {
  private readonly state: SnapshotStore<DocsUiState> = createSnapshotStore<DocsUiState>(INITIAL)
  private pending: { readonly id: string; readonly text: string; readonly blocks?: readonly Block[] } | undefined
  private timer: ReturnType<typeof setTimeout> | undefined
  private readonly writing = new Set<string>()
  private selfRev = new Map<string, number>()
  private epoch = 0
  private readonly assetCache = new Map<string, DocAssetPayload>()
  private readonly assetInflight = new Map<string, Promise<DocAssetPayload | null>>()
  private aiRunner: DocsAiRunner | undefined
  private model: {
    readonly docs: KindView<EntityOf<'doc'>>
    readonly comments: KindView<EntityOf<'comment'>>
    readonly syncedBlocks: readonly SyncedBlockEntity[]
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
   * @param aiRunner - optional real Host AI runner for AI Blocks.
   */
  constructor(
    private readonly store: WorkspaceStore,
    private readonly people: Source<readonly Person[]>,
    aiRunner?: DocsAiRunner,
  ) {
    this.aiRunner = aiRunner
  }

  private get queued(): boolean { return this.pending !== undefined }
  private get queuedDocId(): string | undefined { return this.pending?.id }

  /** Page state, for the top bar and tests. */
  get ui(): SnapshotStore<DocsUiState> { return this.state }

  /**
   * Install or replace the Host AI runner used by AI Blocks.
   * @param runner - real Host AI runner, or undefined when unavailable.
   */
  setAiRunner(runner: DocsAiRunner | undefined): void {
    this.aiRunner = runner
  }

  /**
   * Execute an AI Block request through the real Host model/assistant runner.
   * Returns `{ ok: false, reason: 'unconfigured' }` when no live runner is mounted.
   * @param request - preset, prompt, document context, and streaming callback.
   * @returns structured AI outcome.
   */
  async askAi(request: DocsAiRequest): Promise<DocsAiResult> {
    if (this.aiRunner === undefined) return { ok: false, reason: 'unconfigured' }
    return this.aiRunner(request)
  }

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
    const syncedBlocks = optionalView<SyncedBlockEntity>(this.store, 'synced_block')?.items ?? NO_SYNCED
    const tasks = optionalView<DocRefTask>(this.store, 'task')?.items ?? NO_TASKS
    const files = optionalView<DocRefFile>(this.store, 'file')?.items ?? NO_FILES
    const people = this.people.getSnapshot()
    const ui = this.state.getSnapshot()
    const online = this.store.getSnapshot().link === 'live'
    const last = this.model
    const same = last !== undefined && last.docs === docs && last.comments === comments
      && last.syncedBlocks === syncedBlocks && last.tasks === tasks
      && last.files === files && last.people === people && last.ui === ui && last.online === online
    if (same) return last.value
    const status = docs.status === 'idle' || (docs.status === 'loading' && docs.items.length === 0) ? 'loading'
      : docs.status === 'error' && docs.items.length === 0 ? 'error' : 'ready'
    const value: DocsModel = { status, docs: docs.items, comments: comments.items, syncedBlocks, people, tasks, files, online, ui }
    this.model = { docs, comments, syncedBlocks, tasks, files, people, ui, online, value }
    return value
  }

  /** Load docs, comments, and synced blocks. */
  start(): void {
    void this.store.load('doc')
    void this.store.load('comment')
    void (this.store as { load(kind: string): Promise<void> }).load('synced_block')
  }

  /** Reload docs, comments, and synced blocks after a failed read. */
  reload(): void {
    void this.store.refetch('doc')
    void this.store.refetch('comment')
    void (this.store as { refetch(kind: string): Promise<void> }).refetch('synced_block')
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
   * Persist a cross-page synced block to the Host via `upsertSyncedBlock`.
   * @param input - synced block id (optional for new), content, sourceDocId, and referencedBy list.
   * @returns saved synced block payload, or null on failure.
   */
  async upsertSyncedBlock(input: {
    readonly id?: string
    readonly content: string
    readonly sourceDocId?: string
    readonly referencedBy?: readonly string[]
  }): Promise<{ readonly id: string; readonly content: string; readonly rev: number; readonly referencedBy?: readonly string[] } | null> {
    const payload: Record<string, JsonValue> = { content: input.content }
    if (input.id !== undefined && input.id.trim() !== '') payload['id'] = input.id.trim()
    if (input.sourceDocId !== undefined && input.sourceDocId !== '') payload['sourceDocId'] = input.sourceDocId
    if (input.referencedBy !== undefined) payload['referencedBy'] = [...input.referencedBy]
    const outcome = await this.run('upsertSyncedBlock', payload)
    if (!outcome.ok) return null
    const rec = asRecord(outcome.value)
    if (rec === null || typeof rec['id'] !== 'string' || typeof rec['content'] !== 'string') return null
    const refs = Array.isArray(rec['referencedBy']) ? rec['referencedBy'].filter((v): v is string => typeof v === 'string') : undefined
    return {
      id: rec['id'],
      content: rec['content'],
      rev: typeof rec['rev'] === 'number' ? rec['rev'] : 1,
      ...(refs === undefined ? {} : { referencedBy: refs }),
    }
  }

  /**
   * Read one persisted cross-page synced block from the Host via `getSyncedBlock`.
   * @param id - synced block id.
   * @returns synced block record, or null if absent.
   */
  async getSyncedBlock(id: string): Promise<{
    readonly id: string
    readonly content: string
    readonly rev: number
    readonly referencedBy?: readonly string[]
  } | null> {
    if (id.trim() === '') return null
    const outcome = await this.run('getSyncedBlock', { id: id.trim() })
    if (!outcome.ok) return null
    const rec = asRecord(outcome.value)
    if (rec === null || typeof rec['id'] !== 'string' || typeof rec['content'] !== 'string') return null
    const refs = Array.isArray(rec['referencedBy']) ? rec['referencedBy'].filter((v): v is string => typeof v === 'string') : undefined
    return {
      id: rec['id'],
      content: rec['content'],
      rev: typeof rec['rev'] === 'number' ? rec['rev'] : 1,
      ...(refs === undefined ? {} : { referencedBy: refs }),
    }
  }

  /**
   * Fetch SSRF-safe Open Graph / HTML preview metadata for a URL via Host `unfurlUrl`.
   * @param url - HTTP/HTTPS URL string.
   * @returns unfurled bookmark metadata, or null when unavailable.
   */
  async unfurlUrl(url: string): Promise<UnfurlMetadata | null> {
    const trimmed = url.trim()
    if (trimmed === '') return null
    const outcome = await this.run('unfurlUrl', { url: trimmed })
    if (!outcome.ok) return null
    const rec = asRecord(outcome.value)
    if (rec === null || typeof rec['url'] !== 'string') return null
    return {
      url: rec['url'],
      title: typeof rec['title'] === 'string' ? rec['title'] : '',
      description: typeof rec['description'] === 'string' ? rec['description'] : '',
      ...(typeof rec['image'] === 'string' ? { image: rec['image'] } : {}),
      ...(typeof rec['favicon'] === 'string' ? { favicon: rec['favicon'] } : {}),
      ...(typeof rec['siteName'] === 'string' ? { siteName: rec['siteName'] } : {}),
      ok: rec['ok'] === true,
    }
  }

  /**
   * Upload a binary document media asset via Host `uploadDocAsset` (storing bytes outside Markdown JSON)
   * and seed the local preview cache with the uploaded data URL for immediate display.
   * @param input - optional owning docId, file name, MIME mediaType, and base64 or data URL payload.
   * @returns uploaded asset metadata (with canonical `orsus://doc_asset/<id>` URI), or null when unavailable.
   */
  async uploadDocAsset(input: {
    readonly docId?: string
    readonly name: string
    readonly mediaType: string
    readonly dataBase64: string
  }): Promise<DocAssetPayload | null> {
    const payload: Record<string, JsonValue> = {
      name: input.name,
      mediaType: input.mediaType,
      dataBase64: input.dataBase64,
    }
    if (input.docId !== undefined && input.docId !== '') payload['docId'] = input.docId
    const outcome = await this.run('uploadDocAsset', payload)
    if (!outcome.ok) return null
    const rec = asRecord(outcome.value)
    if (rec === null || typeof rec['id'] !== 'string' || typeof rec['uri'] !== 'string') return null
    const dataUrl = input.dataBase64.startsWith('data:')
      ? input.dataBase64
      : `data:${input.mediaType};base64,${input.dataBase64}`
    const asset: DocAssetPayload = {
      id: rec['id'],
      name: typeof rec['name'] === 'string' ? rec['name'] : input.name,
      mediaType: typeof rec['mediaType'] === 'string' ? rec['mediaType'] : input.mediaType,
      size: typeof rec['size'] === 'number' ? rec['size'] : 0,
      sha256: typeof rec['sha256'] === 'string' ? rec['sha256'] : '',
      uri: rec['uri'],
      by: typeof rec['by'] === 'string' ? rec['by'] : '',
      at: typeof rec['at'] === 'number' ? rec['at'] : Date.now(),
      ...(typeof rec['docId'] === 'string' ? { docId: rec['docId'] } : {}),
      dataUrl,
    }
    this.assetCache.set(asset.id, asset)
    return asset
  }

  /**
   * Return a cached asset payload synchronously when already loaded or freshly uploaded.
   * @param idOrUri - asset id or `orsus://doc_asset/<id>` URI.
   * @returns cached asset payload, or undefined.
   */
  getCachedDocAsset(idOrUri: string): DocAssetPayload | undefined {
    const id = extractDocAssetId(idOrUri)
    return id === '' ? undefined : this.assetCache.get(id)
  }

  /**
   * Load a stored binary media asset from the Host via `getDocAsset` with deduplication and caching.
   * @param idOrUri - asset id or `orsus://doc_asset/<id>` URI.
   * @param includeData - whether to fetch binary payload / `dataUrl` (defaults to `true`).
   * @returns resolved asset payload, or null when missing/unavailable.
   */
  /**
   * Load a stored binary media asset from the Host via `getDocAsset` with deduplication and caching.
   * @param idOrUri - asset id or `orsus://doc_asset/<id>` URI.
   * @param includeData - whether to fetch binary payload / `dataUrl` (defaults to `true`).
   * @param includePreview - whether to request extracted Office/CSV/text preview alongside metadata.
   * @returns resolved asset payload, or null when missing/unavailable.
   */
  async getDocAsset(idOrUri: string, includeData = true, includePreview = false): Promise<DocAssetPayload | null> {
    const id = extractDocAssetId(idOrUri)
    if (id === '') return null
    const cached = this.assetCache.get(id)
    if (
      cached !== undefined
      && (!includeData || cached.dataUrl !== undefined)
      && (!includePreview || cached.preview !== undefined)
    ) {
      return cached
    }
    const cacheKey = `${id}:${includeData ? '1' : '0'}:${includePreview ? '1' : '0'}`
    const inflight = this.assetInflight.get(cacheKey)
    if (inflight !== undefined) return inflight

    const req = (async (): Promise<DocAssetPayload | null> => {
      try {
        const outcome = await this.run('getDocAsset', { id, includeData, ...(includePreview ? { includePreview: true } : {}) })
        if (!outcome.ok) return null
        const rec = asRecord(outcome.value)
        if (rec === null || typeof rec['id'] !== 'string') return null
        const mediaType = typeof rec['mediaType'] === 'string' ? rec['mediaType'] : 'application/octet-stream'
        const dataBase64 = typeof rec['dataBase64'] === 'string' ? rec['dataBase64'] : undefined
        const dataUrl = typeof rec['dataUrl'] === 'string'
          ? rec['dataUrl']
          : dataBase64 !== undefined
            ? `data:${mediaType};base64,${dataBase64}`
            : undefined
        const preview = parseDocumentAssetPreview(rec['preview'])
        const asset: DocAssetPayload = {
          id: rec['id'],
          name: typeof rec['name'] === 'string' ? rec['name'] : id,
          mediaType,
          size: typeof rec['size'] === 'number' ? rec['size'] : 0,
          sha256: typeof rec['sha256'] === 'string' ? rec['sha256'] : '',
          uri: typeof rec['uri'] === 'string' ? rec['uri'] : `orsus://doc_asset/${rec['id']}`,
          by: typeof rec['by'] === 'string' ? rec['by'] : '',
          at: typeof rec['at'] === 'number' ? rec['at'] : 0,
          ...(typeof rec['docId'] === 'string' ? { docId: rec['docId'] } : {}),
          ...(dataBase64 === undefined ? {} : { dataBase64 }),
          ...(dataUrl === undefined ? {} : { dataUrl }),
          ...(preview === undefined ? {} : { preview }),
        }
        this.assetCache.set(asset.id, { ...cached, ...asset })
        return asset
      } finally {
        this.assetInflight.delete(cacheKey)
      }
    })()

    this.assetInflight.set(cacheKey, req)
    return req
  }

  /**
   * Extract readable inline preview for a stored Office/CSV/Markdown/JSON/text asset via `previewDocAsset`.
   * @param idOrUri - asset id or `orsus://doc_asset/<id>` URI.
   * @returns structured preview payload, or null when unavailable.
   */
  async previewDocAsset(idOrUri: string): Promise<DocumentAssetPreview | null> {
    const id = extractDocAssetId(idOrUri)
    if (id === '') return null
    const cached = this.assetCache.get(id)
    if (cached?.preview !== undefined) return cached.preview
    const outcome = await this.run('previewDocAsset', { id })
    if (!outcome.ok) return null
    const rec = asRecord(outcome.value)
    if (rec === null) return null
    const preview = parseDocumentAssetPreview(rec['preview'])
    if (preview !== undefined && cached !== undefined) {
      this.assetCache.set(id, { ...cached, preview })
    }
    return preview ?? null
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
   * Copy a doc beside the original. Copies page Markdown body for pages (and legacy folders),
   * and copies persisted views (with filters/sorts/groupBy/hiddenProperties/chartConfig), schema, and rows for databases.
   * @param doc - the doc to copy.
   * @param title - title of the copy.
   * @returns the create outcome; its value carries the new id.
   */
  async duplicate(doc: DocEntity, title: string): Promise<Outcome> {
    const targetKind = doc.kind === 'db' ? 'db' : 'page'
    const created = await this.run('createDoc', { title, parent: doc.parent, kind: targetKind })
    if (!created.ok) return created
    const newId = (created.value as { readonly id: string }).id
    if (doc.kind === 'db') {
      const db = doc.db
      if (db === undefined) return created
      if (db.views.length > 0 || db.schema.length > 0) {
        const saved = await this.run('saveDbViews', {
          docId: newId,
          ...(db.views.length > 0 ? { views: db.views.map(serializeDbView) } : {}),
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
            if (r.endDate !== undefined) cloned['endDate'] = r.endDate
            if (r.note !== undefined) cloned['note'] = r.note
            if (r.task !== undefined) cloned['task'] = r.task
            if (r.hue !== undefined) cloned['hue'] = r.hue
            if (r.cover !== undefined) cloned['cover'] = r.cover
            if (r.icon !== undefined) cloned['icon'] = r.icon
            if (r.values !== undefined) cloned['values'] = values
            return cloned
          }),
        })
        if (!imported.ok) return imported
      }
      return created
    }
    const body = this.state.getSnapshot().body
    if (body?.id !== doc.id || body.text === '') return created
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
