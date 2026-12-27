/**
 * State and commands of the Docs page: which doc is open, the loaded body, saving, cross-page synced blocks,
 * media asset storage, URL unfurling, AI block runner, and the actions the components run through the workspace store.
 * Components read {@link DocsModel} and call the commands; nothing here touches React.
 * @module @moonweaveai/orsus-experimental-client-ui-docs/controller
 */

import { createSnapshotStore, type SnapshotStore } from '@moonweaveai/orsus-client-store'
import { kit } from '@moonweaveai/orsus-client-ui-primitives'
import { parseEntityUri } from '@moonweaveai/orsus-entity-ref/types'
import {
  readDocumentPreview, type EntityBase, type EntityOf, type KindView, type Source, type StoreResult, type WorkspaceStore,
} from '@moonweaveai/orsus-experimental-client-workspace-store/client'
import type { ActivityEntry, I18nText } from '@moonweaveai/orsus-experimental-workspace-domain/types'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import type { DocsAiRequest, DocsAiResult, DocsAiRunner } from './ai-runner.ts'
import type { DocsKey } from './locales.ts'
import { blockSegments } from './AgentChanges.tsx'
import { withoutChange } from './HistoryDialog.tsx'
import { parseBlockPayload, parseBlocks, parseTable, serializeBlocks, serializeTable, tableHasHeader, type Block } from './markdown.ts'
import { PageLinks, type LinkDays, type PageLinkRemote } from './page-link.ts'
import type {
  AgentChange, CommentAnchor, CommentEntity, DbViewEntity, DbViewFilterEntity, DocAssetPayload, DocEntity,
  DocRefFile, DocRefGoal, DocRefProject, DocRefTask,
  DocsDialog, DocTemplateEntity, DocumentAssetPreview, Person, SyncedBlockEntity, UnfurlMetadata,
} from './types.ts'

/** The loaded body of the open doc. `epoch` changes whenever the text came from the Host, so the editor restarts from it. */
export interface BodyState {
  readonly id: string
  readonly status: 'loading' | 'ready' | 'error'
  readonly text: string
  readonly headRevisionId: string | null
  readonly epoch: number
  readonly access?: 'comment' | 'view'
  readonly agentChange?: AgentChange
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
  /** Pending database row routed via `#/docs/<docId>/row/<rowId>` until opened. */
  readonly pendingRow: { readonly docId: string; readonly rowId: string } | null
  /** Text selected in the editor that the next comment attaches to. */
  readonly anchor: CommentAnchor | null
  /**
   * `saving` while an edit waits for the Host, `saved` after it, `conflict` when the Host refused a stale revision,
   * and `error` when a write failed.
   */
  readonly save: 'idle' | 'saving' | 'saved' | 'conflict' | 'error'
  /** Refusal or transport reason for the latest failed write while `save === 'error'`. */
  readonly saveError?: DocsKey | undefined
  /** Pages whose newest text the Host refused or did not get; absent when there are none. */
  readonly unsavedIds?: readonly string[]
  readonly body: BodyState | null
}

/** What the page reads: docs, comments, synced blocks, people, workspace tasks/files for inline linking, link state, and UI state. */
export interface DocsModel {
  readonly status: 'loading' | 'error' | 'ready'
  readonly docs: readonly DocEntity[]
  readonly comments: readonly CommentEntity[]
  readonly syncedBlocks: readonly SyncedBlockEntity[]
  /** Page templates the Space shares. */
  readonly templates: readonly DocTemplateEntity[]
  readonly people: readonly Person[]
  readonly tasks: readonly DocRefTask[]
  readonly files: readonly DocRefFile[]
  /** Projects and goals of the Space, for the page's properties. */
  readonly projects: readonly DocRefProject[]
  readonly goals: readonly DocRefGoal[]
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
  pendingRow: null,
  anchor: null,
  save: 'idle',
  body: null,
}
const REASONS = new Set<string>([
  'knowledge.changed', 'comment.empty', 'doc.already-trashed', 'doc.not-found', 'doc.not-shared', 'doc.not-trashed', 'comment.not-found', 'comment.public-read-only',
  'doc.template-name-taken', 'doc.template-forbidden', 'doc.parent-restricted', 'knowledge.page/forbidden',
  'project.not-found', 'goal.not-found',
])

/**
 * Convert a store result into an outcome.
 * @param result - result of `act` or `undo`.
 * @returns success with an undo callback when the action can be reversed, otherwise the dictionary key that explains it.
 */
export function outcomeOf(result: StoreResult): Outcome {
  return kit.mapStoreOutcome(result, reasonKey)
}

/**
 * Pick the dictionary key for a refusal.
 * @param reason - Host refusal text.
 * @returns `reason.<key>` for a known Host reason, otherwise the generic key.
 */
export const reasonKey: (reason: I18nText) => DocsKey = kit.knownReasonKey<DocsKey>(REASONS, 'reason.generic')

function serializeDbViewFilter(filter: DbViewFilterEntity): JsonValue {
  const isStringList = (value: unknown): value is readonly string[] => Array.isArray(value)
  const f: Record<string, JsonValue> = { property: filter.property, op: filter.op }
  if (filter.value !== undefined) {
    f['value'] = isStringList(filter.value) ? [...filter.value] : filter.value
  }
  return f
}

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
    out['filters'] = view.filters.map(serializeDbViewFilter)
  }
  if (view.filterLogic !== undefined) out['filterLogic'] = view.filterLogic
  if (view.filterGroups !== undefined && view.filterGroups.length > 0) {
    out['filterGroups'] = view.filterGroups.map((group): JsonValue => ({
      logic: group.logic,
      filters: group.filters.map(serializeDbViewFilter),
    }))
  }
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

/** Actions that only read, or that the page runs on its own; a shown notice keeps its Undo through them. */
const BACKGROUND_ACTIONS: ReadonlySet<string> = new Set([
  'listDocRevisions', 'getSyncedBlock', 'unfurlUrl', 'getDocAsset', 'previewDocAsset', 'upsertSyncedBlock', 'reanchorComments',
])

const NO_TASKS: readonly DocRefTask[] = []
const NO_PROJECTS: readonly DocRefProject[] = []
const NO_GOALS: readonly DocRefGoal[] = []
const NO_FILES: readonly DocRefFile[] = []
const NO_TEMPLATES: readonly DocTemplateEntity[] = []
const NO_SYNCED: readonly SyncedBlockEntity[] = []

function optionalView<T>(store: WorkspaceStore, kind: string): KindView<T & EntityBase> | undefined {
  return (store as { view(name: string): KindView<T & EntityBase> | undefined }).view(kind)
}

function asRecord(value: JsonValue): Record<string, JsonValue> | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null
  return value
}

/** One doc's text that waits to be written. */
interface PendingWrite {
  readonly id: string
  readonly text: string
  readonly blocks: readonly Block[]
  /** Revision the text was typed on, sent as the expected head; null when the page was never read. */
  readonly base: string | null
  /** Stored text these edits started from, which a merge with another writer compares against. */
  readonly origin: string | null
}

/** Text the Host did not take, kept with why until a write of its page succeeds or the person reloads. */
interface HeldWrite {
  readonly job: PendingWrite
  /** Dictionary key of a failed write, or undefined for a refused stale revision. */
  readonly error: DocsKey | undefined
  /** True when the failure came from a lost connection, so reconnecting tries the write again. */
  readonly retryOnConnect?: boolean
}

const INLINE_WIKI_OR_CODE = /(`[^`\n]+`)|\[([^\]]*)\]\(([^)\s]+)\)|\[\[([^\]|\n]+)(?:\|([^\]\n]*))?\]\]/gu
const PROSE_WIKI_BLOCKS: ReadonlySet<Block['type']> = new Set([
  'p', 'h1', 'h2', 'h3', 'h4', 'bullet', 'num', 'todo', 'quote', 'callout',
])

/**
 * Resolve `[[Title]]` and `[[Title|Alias]]` tokens inside changed blocks to canonical `orsus://` id links
 * when `Title` matches exactly one live readable document. Zero or multiple matches stay untouched.
 * @param blocks - blocks being saved.
 * @param origin - stored Markdown these edits started from, or null when every block is new.
 * @param docs - readable documents currently in the store.
 * @returns resolved blocks and whether any wikilink was rewritten.
 */
export function resolveSavedWikilinks(
  blocks: readonly Block[],
  origin: string | null,
  docs: readonly DocEntity[],
): { readonly blocks: readonly Block[]; readonly changed: boolean } {
  const liveDocs = docs.filter(doc => doc.trashed !== true)
  if (liveDocs.length === 0) return { blocks, changed: false }

  const resolveInline = (text: string): string => {
    if (!text.includes('[[')) return text
    return text.replace(
      INLINE_WIKI_OR_CODE,
      (full, code: string | undefined, _lbl: string | undefined, _url: string | undefined,
        target: string | undefined, alias: string | undefined) => {
        if (code !== undefined || target === undefined) return full
        const needle = target.trim().toLowerCase()
        if (needle === '') return full
        const [matched, ...others] = liveDocs.filter(doc => doc.title.trim().toLowerCase() === needle)
        if (matched === undefined || others.length > 0) return full
        const rawLabel = alias !== undefined ? alias.trim() || matched.title : matched.title
        const label = rawLabel.replace(/[[\]\r\n]+/gu, ' ').trim() || matched.id
        const scheme = matched.kind === 'db' ? 'db' : 'doc'
        return `[${label}](orsus://${scheme}/${encodeURIComponent(matched.id)})`
      },
    )
  }

  const resolveNestedMarkdown = (markdown: string, priorMarkdown: string | null): string => {
    if (!markdown.includes('[[')) return markdown
    const inner = resolveSavedWikilinks(parseBlocks(markdown), priorMarkdown, liveDocs)
    return inner.changed ? serializeBlocks(inner.blocks).trimEnd() : markdown
  }

  const resolveOneBlock = (block: Block, prior: Block | undefined): Block => {
    if (PROSE_WIKI_BLOCKS.has(block.type)) {
      const nextText = resolveInline(block.text)
      return nextText === block.text ? block : { ...block, text: nextText }
    }
    if (block.type === 'toggle') {
      const nextTitle = prior?.type === 'toggle' && prior.text === block.text ? block.text : resolveInline(block.text)
      const body = block.body
      const nextBody = body === undefined || body === ''
        ? body
        : resolveNestedMarkdown(body, prior?.type === 'toggle' ? (prior.body ?? '') : null)
      return nextTitle === block.text && nextBody === body
        ? block
        : { ...block, text: nextTitle, ...(nextBody === undefined ? {} : { body: nextBody }) }
    }
    if (block.type === 'toggle_h1' || block.type === 'toggle_h2' || block.type === 'toggle_h3') {
      if (!block.text.includes('[[')) return block
      const payload = parseBlockPayload<{ title: string; body: string; open: boolean }>(block.text, { title: '', body: '', open: true })
      const priorPayload = prior?.type === block.type
        ? parseBlockPayload<{ title: string; body: string; open: boolean }>(prior.text, { title: '', body: '', open: true })
        : undefined
      const nextTitle = priorPayload !== undefined && priorPayload.title === payload.title ? payload.title : resolveInline(payload.title)
      const nextBody = payload.body === '' ? '' : resolveNestedMarkdown(payload.body, priorPayload?.body ?? null)
      return nextTitle === payload.title && nextBody === payload.body
        ? block
        : { ...block, text: JSON.stringify({ ...payload, title: nextTitle, body: nextBody }) }
    }
    if (block.type === 'columns') {
      if (!block.text.includes('[[')) return block
      const payload = parseBlockPayload<{ cols: string[]; widths?: number[] }>(block.text, { cols: [] })
      const priorCols = prior?.type === 'columns'
        ? parseBlockPayload<{ cols: string[] }>(prior.text, { cols: [] }).cols
        : undefined
      const nextCols = payload.cols.map((col, idx) => resolveNestedMarkdown(col, priorCols?.[idx] ?? null))
      return nextCols.some((col, idx) => col !== payload.cols[idx])
        ? { ...block, text: JSON.stringify({ ...payload, cols: nextCols }) }
        : block
    }
    if (block.type === 'tabs') {
      if (!block.text.includes('[[')) return block
      const payload = parseBlockPayload<{ active: number; tabs: { id: string; title: string; body: string }[] }>(
        block.text, { active: 0, tabs: [] })
      const priorTabs = prior?.type === 'tabs'
        ? parseBlockPayload<{ tabs: { id: string; title: string; body: string }[] }>(prior.text, { tabs: [] }).tabs
        : undefined
      const nextTabs = payload.tabs.map((tab, idx) => {
        const oldTab = priorTabs?.[idx]
        const nextTitle = oldTab !== undefined && oldTab.title === tab.title ? tab.title : resolveInline(tab.title)
        const nextBody = tab.body === '' ? '' : resolveNestedMarkdown(tab.body, oldTab?.body ?? null)
        return nextTitle === tab.title && nextBody === tab.body ? tab : { ...tab, title: nextTitle, body: nextBody }
      })
      return nextTabs.some((tab, idx) => tab !== payload.tabs[idx])
        ? { ...block, text: JSON.stringify({ ...payload, tabs: nextTabs }) }
        : block
    }
    if (block.type === 'table') {
      if (!block.text.includes('[[')) return block
      const rows = parseTable(block.text)
      const oldRows = prior?.type === 'table' ? parseTable(prior.text) : undefined
      const nextRows = rows.map((row, rIdx) => {
        const oldRow = oldRows?.[rIdx]
        if (oldRow !== undefined && oldRow.length === row.length && oldRow.every((cell, cIdx) => cell === row[cIdx])) return row
        const nextRow = row.map(resolveInline)
        return nextRow.some((cell, cIdx) => cell !== row[cIdx]) ? nextRow : row
      })
      return nextRows.some((row, rIdx) => row !== rows[rIdx])
        ? { ...block, text: serializeTable(nextRows, tableHasHeader(block.text)) }
        : block
    }
    return block
  }

  const next = origin === null
    ? blocks.map(block => resolveOneBlock(block, undefined))
    : blockSegments(parseBlocks(origin), blocks).flatMap(segment => segment.changed
      ? segment.after.map((block, index) => {
        const prior = segment.before[index]
        return resolveOneBlock(block, prior?.type === block.type ? prior : undefined)
      })
      : segment.after)
  const changed = next.length !== blocks.length || next.some((block, index) => block !== blocks[index])
  return { blocks: changed ? next : blocks, changed }
}

/** A synced block as the Host answers it. */
interface SyncedBlockAnswer {
  readonly id: string
  readonly content: string
  readonly rev: number
  readonly referencedBy?: readonly string[]
}

/** Read a Host answer as a synced block; null for another answer. */
function syncedBlockOf(value: Parameters<typeof asRecord>[0]): SyncedBlockAnswer | null {
  const rec = asRecord(value)
  if (rec === null || typeof rec['id'] !== 'string' || typeof rec['content'] !== 'string') return null
  const refs = Array.isArray(rec['referencedBy']) ? rec['referencedBy'].filter((v): v is string => typeof v === 'string') : undefined
  return {
    id: rec['id'],
    content: rec['content'],
    rev: typeof rec['rev'] === 'number' ? rec['rev'] : 1,
    ...refs === undefined ? {} : { referencedBy: refs },
  }
}

/** Commands and state of the Docs page over one workspace store. */
export class DocsController {
  private readonly state: SnapshotStore<DocsUiState> = createSnapshotStore<DocsUiState>(INITIAL)
  /** Public link of the page whose share dialog is open. */
  readonly links: PageLinks
  /** Newest unsaved text per doc: a write of one doc may still run when the next doc is edited. */
  private readonly pending = new Map<string, PendingWrite>()
  /** Refused and failed text per doc. */
  private readonly held = new Map<string, HeldWrite>()
  private timer: ReturnType<typeof setTimeout> | undefined
  /** Write under way per doc. */
  private readonly writing = new Map<string, PendingWrite>()
  /** Writes whose text the person gave up with Reload while they ran. */
  private readonly discarded = new WeakSet<PendingWrite>()
  /** Revision each page had when this client last read or wrote it. */
  private readonly heads = new Map<string, string | null>()
  /** Number of this client's finished writes per doc, so a read that overlapped one is repeated. */
  private readonly written = new Map<string, number>()
  private selfRev = new Map<string, number>()
  /** Text of the latest write per doc that got no answer: the Host may have stored it. */
  private readonly unanswered = new Map<string, string>()
  /** Input-method composition under way in the editor, which outside text must not interrupt. */
  private composing: { readonly done: Promise<void>; readonly end: () => void } | undefined
  /** Open pages whose remote revision moved while an input method was composing on unsaved text. */
  private readonly deferredSync = new Set<string>()
  /** Syncs any uncommitted DOM composition from the mounted editor before flushing or leaving a page. */
  private beforeFlush: (() => void) | undefined
  /** True after the workspace stream dropped (`reconnecting` or `closed`) until it reaches `live` again. */
  private disconnected = false
  /** Monotonic counter incremented each time the stream returns to `live` after a disconnect. */
  private connectGen = 0
  private readonly stopStore: () => void
  private epoch = 0
  private readonly assetCache = new Map<string, DocAssetPayload>()
  private readonly assetInflight = new Map<string, Promise<DocAssetPayload | null>>()
  private aiRunner: DocsAiRunner | undefined
  private model: {
    readonly docs: KindView<EntityOf<'doc'>>
    readonly comments: KindView<EntityOf<'comment'>>
    readonly syncedBlocks: readonly SyncedBlockEntity[]
    readonly templates: readonly DocTemplateEntity[]
    readonly tasks: readonly DocRefTask[]
    readonly projects: readonly DocRefProject[]
    readonly goals: readonly DocRefGoal[]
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
   * @param requestEdit - asks the page's managers for write access; absent when the Space Remote is not available.
   */
  constructor(
    private readonly store: WorkspaceStore,
    private readonly people: Source<readonly Person[]>,
    aiRunner?: DocsAiRunner,
    private readonly requestEdit?: (pageId: string) => Promise<boolean>,
    /** Name of the Space, or an empty string while unknown. */
    readonly spaceTitle: () => string = () => '',
    /** The publication Remote, or undefined where the Host has none. */
    links: () => PageLinkRemote | undefined = () => undefined,
    /** Whether the Host holds the reader's waiting request for a page. */
    private readonly requestWaiting: (pageId: string) => Promise<boolean> = () => Promise.resolve(false),
  ) {
    this.aiRunner = aiRunner
    this.links = new PageLinks(links)
    const initialLink = this.store.getSnapshot().link
    this.disconnected = initialLink === 'reconnecting' || initialLink === 'closed'
    this.stopStore = this.store.subscribe(() => { this.onStoreChange() })
  }

  private isOfflineLink(): boolean {
    const { link } = this.store.getSnapshot()
    return link === 'reconnecting' || link === 'closed'
  }

  private onStoreChange(): void {
    const { link } = this.store.getSnapshot()
    if (link === 'reconnecting' || link === 'closed') {
      this.disconnected = true
      return
    }
    if (!this.disconnected || link !== 'live') return
    this.disconnected = false
    this.connectGen += 1
    this.retryDisconnectedWrites()
  }

  private retryDisconnectedWrites(): void {
    let woken = false
    for (const [id, held] of [...this.held]) {
      if (held.retryOnConnect !== true) continue
      if (!this.pending.has(id)) this.pending.set(id, held.job)
      this.hold(id, undefined)
      woken = true
    }
    if (!woken && this.pending.size === 0) return
    const now = this.state.getSnapshot()
    this.state.set({ ...now, ...this.saveState(now.docId, now.save === 'idle' ? 'idle' : 'saved') })
    void this.flush()
  }

  private readonly personListeners = new Set<() => void>()

  /** The newest text of a page that the Host has not confirmed, or undefined when there is none. */
  private unsaved(id: string): PendingWrite | undefined {
    const running = this.writing.get(id)
    return this.pending.get(id) ?? this.held.get(id)?.job
      ?? (running !== undefined && this.discarded.has(running) ? undefined : running)
  }

  /**
   * Whether typed text of any page is not yet confirmed by the Host.
   * @returns true while a write waits, runs, or was refused.
   */
  hasUnsavedChanges(): boolean {
    return this.pending.size > 0 || this.held.size > 0 || this.writing.size > 0
  }

  /** Record or clear the refused text of a page, and publish which pages have any. */
  private hold(id: string, write: HeldWrite | undefined): void {
    const known = this.held.has(id)
    if (write === undefined) this.held.delete(id)
    else this.held.set(id, write)
    if (known === this.held.has(id)) return
    const { unsavedIds: _before, ...now } = this.state.getSnapshot()
    this.state.set({ ...now, ...this.held.size === 0 ? {} : { unsavedIds: [...this.held.keys()] } })
  }

  /** Drop the unsaved text of a page that no longer exists, so that leaving Orsus does not ask about it. */
  private forget(id: string): void {
    const running = this.writing.get(id)
    if (running !== undefined) this.discarded.add(running)
    this.pending.delete(id)
    this.hold(id, undefined)
  }

  /** The save state the page shows for a doc; `settled` applies when nothing of it is unsaved. */
  private saveState(id: string | null, settled: 'idle' | 'saved'): Pick<DocsUiState, 'save' | 'saveError'> {
    const held = id === null ? undefined : this.held.get(id)
    if (held !== undefined && held.error === undefined) return { save: 'conflict', saveError: undefined }
    if (id !== null && held === undefined && this.unsaved(id) !== undefined) return { save: 'saving', saveError: undefined }
    return held === undefined ? { save: settled, saveError: undefined } : { save: 'error', saveError: held.error }
  }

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

  /**
   * Read one page's stored text without opening it.
   * @param id - page id.
   * @returns the text and its revision, or null when the page cannot be read.
   */
  async readBody(id: string): Promise<{ readonly text: string; readonly headRevisionId: string | null } | null> {
    const result = await this.store.read('doc', id)
    return !result.ok || result.value === null ? null : { text: result.value.body ?? '', headRevisionId: result.value.headRevisionId }
  }

  /**
   * Whether the member may write a page, such as a database embedded in another page.
   * @param id - page id.
   * @returns false also when the page cannot be read.
   */
  async mayWrite(id: string): Promise<boolean> {
    const result = await this.store.read('doc', id)
    return result.ok && result.value !== null && result.value.access === undefined
  }

  /**
   * Whether the member may change who has access to a page.
   * @param id - page id.
   * @returns false when the Host says so; true also when it cannot be asked, because it checks every change itself.
   */
  async mayShare(id: string): Promise<boolean> {
    const result = await this.store.read('doc', id)
    return !result.ok || result.value === null || result.value.mayShare === true
  }

  /**
   * Publish a page's saved version under a public link. A restricted page follows the Space again first, because a
   * public page cannot be restricted.
   * @param doc - page as the member sees it.
   * @param days - days the link opens the page, or null for no end.
   * @param comments - whether visitors of the link may comment.
   * @returns the outcome; the address is in {@link PageLinks.view}.
   */
  async publishLink(doc: DocEntity, days: LinkDays, comments = false): Promise<Outcome> {
    let refusal: Outcome = { ok: false, key: 'share.link.failed' }
    const published = await this.links.publish(doc, days, async () => {
      if (doc.restricted !== true) return true
      const opened = await this.run('setDocAccess', { doc: doc.id, restricted: false })
      if (!opened.ok) refusal = opened
      return opened.ok
    }, comments)
    return published === true ? { ok: true, value: null } : refusal
  }

  /** Whether a reader can ask for write access here. */
  get canRequestEdit(): boolean { return this.requestEdit !== undefined }

  /**
   * Read whether the reader's request for a page is still waiting.
   * @param pageId - page the reader may not write.
   * @returns the Host's answer; false where the Host has no Space Remote.
   */
  editRequestPending(pageId: string): Promise<boolean> {
    return this.requestWaiting(pageId)
  }

  /**
   * Ask the page's managers for write access.
   * @param pageId - page the reader may not write.
   * @returns whether an open request exists now.
   */
  async requestEditAccess(pageId: string): Promise<boolean> {
    return this.requestEdit === undefined ? false : this.requestEdit(pageId)
  }

  /**
   * Read the latest recorded actions on one page or database.
   * @param id - doc id.
   * @returns activity rows, newest first; empty when the log cannot be read.
   */
  async activity(id: string): Promise<readonly ActivityEntry[]> {
    const result = await this.store.activity({ entityKind: 'doc', entityId: id as EntityBase['id'], limit: 100 })
    return result.ok ? result.value.items : []
  }

  /**
   * Take back one recorded action.
   * @param id - activity entry id.
   * @returns the outcome; refused when what it changed has changed again since.
   */
  async undoActivity(id: ActivityEntry['id']): Promise<Outcome> {
    this.announceAction()
    return outcomeOf(await this.store.undo(id))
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
    const templates = optionalView<DocTemplateEntity>(this.store, 'doc_template')?.items ?? NO_TEMPLATES
    const tasks = optionalView<DocRefTask>(this.store, 'task')?.items ?? NO_TASKS
    const projects = optionalView<DocRefProject>(this.store, 'project')?.items ?? NO_PROJECTS
    const goals = optionalView<DocRefGoal>(this.store, 'goal')?.items ?? NO_GOALS
    const files = optionalView<DocRefFile>(this.store, 'file')?.items ?? NO_FILES
    const people = this.people.getSnapshot()
    const ui = this.state.getSnapshot()
    const { link } = this.store.getSnapshot()
    // Only a lost stream is offline; the first connection is loading.
    const online = !this.disconnected && link !== 'reconnecting' && link !== 'closed'
    const last = this.model
    const same = last !== undefined && last.docs === docs && last.comments === comments
      && last.syncedBlocks === syncedBlocks && last.templates === templates && last.tasks === tasks
      && last.projects === projects && last.goals === goals
      && last.files === files && last.people === people && last.ui === ui && last.online === online
    if (same) return last.value
    const status = docs.status === 'idle' || (docs.status === 'loading' && docs.items.length === 0) ? 'loading'
      : docs.status === 'error' && docs.items.length === 0 ? 'error' : 'ready'
    const value: DocsModel = {
      status, docs: docs.items, comments: comments.items, syncedBlocks, templates, people, tasks, files, projects, goals, online, ui,
    }
    this.model = { docs, comments, syncedBlocks, templates, tasks, projects, goals, files, people, ui, online, value }
    return value
  }

  /** Load docs, comments, and synced blocks. */
  start(): void {
    void this.store.load('doc')
    void this.store.load('comment')
    void (this.store as { load(kind: string): Promise<void> }).load('synced_block')
    void (this.store as { load(kind: string): Promise<void> }).load('doc_template')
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
    this.beforeFlush?.()
    this.setComposing(false)
    void this.flush()
    const current = this.state.getSnapshot()
    const pendingRow = id !== null && current.pendingRow !== null
      && (current.pendingRow.docId === id || current.pendingRow.docId === current.pendingDocId)
      ? { docId: id, rowId: current.pendingRow.rowId }
      : null
    this.state.set({
      ...current,
      docId: id,
      pendingDocId: null,
      pendingRow,
      anchor: null,
      ...this.saveState(id, 'idle'),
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
   * @param rowId - optional database row id to open once the database renders.
   */
  openOrQueue(idOrTitle: string, rowId?: string): void {
    const found = this.resolveDoc(idOrTitle)
    if (found !== undefined) {
      if (rowId !== undefined) {
        this.state.set({ ...this.state.getSnapshot(), pendingRow: { docId: found.id, rowId } })
      }
      this.select(found.id)
      return
    }
    this.state.set({
      ...this.state.getSnapshot(),
      pendingDocId: idOrTitle,
      pendingRow: rowId === undefined ? null : { docId: idOrTitle, rowId },
    })
  }

  /**
   * Clear a routed database row after the database view has opened it.
   * @param docId - owning database id.
   * @param rowId - opened row id.
   */
  consumePendingRow(docId: string, rowId: string): void {
    const current = this.state.getSnapshot()
    if (current.pendingRow?.docId !== docId || current.pendingRow.rowId !== rowId) return
    this.state.set({ ...current, pendingRow: null })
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
   * Register a callback invoked synchronously before flushing or leaving the open page so an active DOM composition is captured.
   * @param sync - callback reading uncommitted editor DOM text, or undefined to clear.
   * @returns disposer that clears this registration if still active.
   */
  onBeforeFlush(sync: (() => void) | undefined): () => void {
    this.beforeFlush = sync
    return () => {
      if (this.beforeFlush === sync) this.beforeFlush = undefined
    }
  }

  /**
   * End any active input-method composition and flush queued edits when focus leaves the editor or the page unmounts.
   */
  blurEditor(): void {
    this.beforeFlush?.()
    this.setComposing(false)
    if (this.pending.size > 0) void this.flush()
  }

  /**
   * Note that an input method composes text in the editor. Text another writer stored waits until it ends, because
   * showing it would discard the unfinished composition.
   * @param active - true at the start of a composition, false at its end.
   */
  setComposing(active: boolean): void {
    if (!active) {
      const wasComposing = this.composing !== undefined
      this.composing?.end()
      this.composing = undefined
      const { docId } = this.state.getSnapshot()
      if (wasComposing && docId !== null && this.deferredSync.delete(docId) && !this.writing.has(docId)) {
        void this.loadBody(docId, true)
      }
      return
    }
    if (this.composing !== undefined) return
    let end = (): void => undefined
    const done = new Promise<void>((resolve) => { end = resolve })
    this.composing = { done, end }
  }

  /**
   * Keep the body in step with the doc the Host holds: read it again when the doc moved on without this page's own write.
   * @param id - open doc.
   * @param rev - the doc's current revision.
   */
  sync(id: string, rev: number): void {
    const body = this.state.getSnapshot().body
    if (body === null || body.id !== id || body.status === 'loading' || this.selfRev.get(id) === rev) return
    if (this.unsaved(id) !== undefined) {
      this.selfRev.set(id, rev)
      if (this.composing !== undefined) this.deferredSync.add(id)
      return
    }
    void this.loadBody(id)
  }

  /** Read the page's stored text. Unsaved text of the page stays in place of it, with the revision it was typed on. */
  private async loadBody(id: string, joinAfterCompose = false): Promise<void> {
    const before = this.written.get(id)
    const result = await this.store.read('doc', id)
    // The composed text is queued when the composition ends, and then stays in place of what was read.
    let waitedForCompose = joinAfterCompose
    while (this.composing !== undefined) {
      waitedForCompose = true
      await this.composing.done
    }
    const read = result.ok ? result.value : null
    if (waitedForCompose && read !== null && this.written.get(id) === before && !this.writing.has(id)) {
      const pendingJob = this.pending.get(id)
      if (pendingJob !== undefined && pendingJob.origin !== null && read.headRevisionId !== pendingJob.base) {
        const theirs = read.body ?? ''
        const origin = this.unanswered.get(id) === theirs ? theirs : pendingJob.origin
        const joined = pendingJob.text === theirs ? theirs : withoutChange(pendingJob.text, origin, theirs)
        if (joined !== null) {
          this.unanswered.delete(id)
          this.heads.set(id, read.headRevisionId)
          this.selfRev.set(id, read.rev)
          if (joined === theirs && pendingJob.text === theirs) {
            this.pending.delete(id)
          } else {
            this.pending.set(id, {
              id, text: joined, blocks: parseBlocks(joined), base: read.headRevisionId, origin: theirs,
            })
          }
          const latestNow = this.state.getSnapshot()
          if (latestNow.docId === id) {
            const access = read.access === undefined ? {} : { access: read.access }
            this.epoch += 1
            this.state.set({
              ...latestNow,
              ...this.saveState(id, 'saved'),
              body: {
                id, status: 'ready', text: joined, headRevisionId: read.headRevisionId, epoch: this.epoch,
                ...access,
                ...(read.agentChange === undefined ? {} : { agentChange: read.agentChange }),
              },
            })
          }
          if (this.pending.has(id)) {
            clearTimeout(this.timer)
            this.timer = setTimeout(() => { void this.flush() }, WRITE_DELAY_MS)
          }
          return
        }
      }
    }
    const now = this.state.getSnapshot()
    if (now.docId !== id) return
    if (this.written.get(id) !== before) return this.loadBody(id)
    const access = read?.access === undefined ? {} : { access: read.access }
    const job = this.unsaved(id)
    if (job !== undefined) {
      // A body already on screen holds this text or newer keystrokes of it.
      if (now.body?.id === id && now.body.status === 'ready') return
      this.epoch += 1
      this.state.set({ ...now, body: { id, status: 'ready', text: job.text, headRevisionId: job.base, epoch: this.epoch, ...access } })
      return
    }
    if (read === null) {
      this.state.set({ ...now, body: { id, status: 'error', text: '', headRevisionId: null, epoch: this.epoch } })
      return
    }
    // The same text again, such as after a rename, keeps the editor and its undo steps.
    if (!(now.body?.id === id && now.body.status === 'ready' && now.body.text === (read.body ?? ''))) this.epoch += 1
    this.selfRev.set(id, read.rev)
    this.heads.set(id, read.headRevisionId)
    this.state.set({ ...now, body: { id, status: 'ready', text: read.body ?? '', headRevisionId: read.headRevisionId, epoch: this.epoch,
      ...access,
      ...read.agentChange === undefined ? {} : { agentChange: read.agentChange } } })
  }

  /**
   * Read the open doc's body again after another write of it, keeping any text the Host has not confirmed.
   */
  refreshBody(): void {
    const { docId } = this.state.getSnapshot()
    if (docId !== null) void this.loadBody(docId)
  }

  /** Give up the open doc's unconfirmed text and read its body from the Host. */
  reloadBody(): void {
    const { docId, body } = this.state.getSnapshot()
    if (docId === null) return
    this.forget(docId)
    if (this.pending.size === 0) clearTimeout(this.timer)
    // Loading hides the editor, so nothing more is typed on the text being given up.
    this.state.set({
      ...this.state.getSnapshot(),
      save: 'idle',
      saveError: undefined,
      body: body?.id === docId ? { ...body, status: 'loading' } : body,
    })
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
    this.links.close()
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
    if (!BACKGROUND_ACTIONS.has(action)) this.announceAction()
    return this.perform(action, input, force)
  }

  /**
   * Listen for the start of each change a person makes.
   * @param listener - called before the Host answers.
   * @returns a function that stops listening.
   */
  onPersonAction(listener: () => void): () => void {
    this.personListeners.add(listener)
    return () => { this.personListeners.delete(listener) }
  }

  private announceAction(): void {
    for (const listener of this.personListeners) listener()
  }

  private async perform(action: string, input: JsonValue, force = false): Promise<Outcome> {
    const outcome = outcomeOf(await this.store.act(action, input, force ? { force } : {}))
    if (outcome.ok && action === 'purgeDoc') this.forget((input as { readonly id: string }).id)
    return outcome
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
    return syncedBlockOf(outcome.value)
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
    return syncedBlockOf(outcome.value)
  }

  /**
   * Fetch SSRF-safe Open Graph / HTML preview metadata for a URL via Host `unfurlUrl`.
   * @param url - HTTP/HTTPS URL string.
   * @param options - `automatic` when the page asks by itself, not because a person pasted or reloaded the link.
   * @returns unfurled bookmark metadata, or null when unavailable.
   */
  async unfurlUrl(url: string, options: { readonly automatic?: boolean } = {}): Promise<UnfurlMetadata | null> {
    const trimmed = url.trim()
    if (trimmed === '') return null
    const outcome = await this.run('unfurlUrl', { url: trimmed, ...(options.automatic === true ? {} : { asked: true }) })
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
      ...(rec['frameBlocked'] === true ? { frameBlocked: true } : {}),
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
        const preview = readDocumentPreview(rec['preview'])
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
    const preview = readDocumentPreview(outcome.value)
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

  private queueWrite(id: string, text: string, blocks: readonly Block[]): void {
    const now = this.state.getSnapshot()
    const prior = this.unsaved(id)
    const base = prior !== undefined ? prior.base
      : now.body?.id === id && now.body.status === 'ready' ? now.body.headRevisionId : this.heads.get(id) ?? null
    const origin = prior !== undefined ? prior.origin
      : now.body?.id === id && now.body.status === 'ready' ? now.body.text : null
    const job: PendingWrite = { id, text, blocks, base, origin }
    this.pending.set(id, job)
    // A refused text stays refused; a failed one is sent again with the new keystrokes.
    const held = this.held.get(id)
    this.hold(id, held !== undefined && held.error === undefined ? { job, error: undefined } : undefined)
    this.state.set({
      ...this.state.getSnapshot(),
      ...now.docId === id ? this.saveState(id, 'saved') : {},
      body: now.body?.id === id ? { ...now.body, text } : now.body,
    })
    clearTimeout(this.timer)
    this.timer = setTimeout(() => { void this.flush() }, WRITE_DELAY_MS)
  }

  /**
   * Retry the latest refused or failed write for the currently selected document.
   * @returns the write outcome, or undefined when nothing was queued.
   */
  retrySave(): Promise<Outcome | undefined> {
    const { docId } = this.state.getSnapshot()
    const held = docId === null ? undefined : this.held.get(docId)
    if (held !== undefined) {
      const { job } = held
      if (!this.pending.has(job.id)) this.pending.set(job.id, job)
      if (held.error !== undefined) this.hold(job.id, undefined)
      this.state.set({ ...this.state.getSnapshot(), ...this.saveState(docId, 'saved') })
    }
    return this.flush()
  }

  /**
   * Write every queued edit now, and reanchor any comments on a document once saved. A doc whose earlier write still
   * runs keeps its edit queued and is tried again shortly.
   * @returns the outcome of the newest edit this call wrote, or undefined when it wrote nothing.
   */
  async flush(): Promise<Outcome | undefined> {
    if (this.composing !== undefined) this.beforeFlush?.()
    clearTimeout(this.timer)
    const jobs = [...this.pending.values()].filter(job => !this.writing.has(job.id))
    if (jobs.length < this.pending.size) this.timer = setTimeout(() => { void this.flush() }, 50)
    for (const job of jobs) this.pending.delete(job.id)
    return (await Promise.all(jobs.map(job => this.write(job)))).at(-1)
  }

  private async write(job: PendingWrite): Promise<Outcome> {
    const gen = this.connectGen
    const resolved = resolveSavedWikilinks(job.blocks, job.origin, this.store.view('doc').items)
    const activeJob: PendingWrite = resolved.changed
      ? { ...job, blocks: resolved.blocks, text: serializeBlocks(resolved.blocks) }
      : job
    this.writing.set(job.id, activeJob)
    try {
      const outcome = await this.perform('writeDoc', {
        id: activeJob.id, text: activeJob.text, ...activeJob.base === null ? {} : { expectedHeadId: activeJob.base },
      })
      // The write counts as running until a merge is queued, so no read replaces the typed text meanwhile.
      let unjoined: DocsKey | undefined
      if (!outcome.ok && outcome.key === 'reason.knowledge.changed' && !this.discarded.has(job) && !this.discarded.has(activeJob)) {
        const joined = await this.merge(activeJob)
        if (joined === true) {
          this.written.set(job.id, (this.written.get(job.id) ?? 0) + 1)
          return outcome
        }
        if (joined !== false) unjoined = joined
      }
      this.writing.delete(job.id)
      this.written.set(job.id, (this.written.get(job.id) ?? 0) + 1)
      const newer = this.pending.get(job.id)
      if (!outcome.ok) {
        const wasDiscarded = this.discarded.has(job) || this.discarded.has(activeJob)
        if (!wasDiscarded) {
          const conflict = outcome.key === 'reason.knowledge.changed' && unjoined === undefined
          const error = conflict ? undefined : unjoined ?? (outcome.key === 'reason.generic' ? 'save.failed' : outcome.key)
          const retryOnConnect = !conflict && (outcome.key === 'reason.unavailable' || unjoined === 'save.failed')
          if (outcome.key !== 'reason.knowledge.changed') this.unanswered.set(job.id, activeJob.text)
          if (retryOnConnect && this.connectGen > gen && !this.isOfflineLink()) {
            if (!this.pending.has(job.id)) this.pending.set(job.id, job)
            this.hold(job.id, undefined)
            this.settle(job.id, undefined)
            void this.flush()
            return outcome
          }
          // A failed write with newer text queued needs no record: that text is sent next.
          if (conflict || newer === undefined) {
            this.hold(job.id, { job: newer ?? job, error, ...(retryOnConnect ? { retryOnConnect: true } : {}) })
          }
        }
        this.settle(job.id, undefined)
        return outcome
      }
      this.hold(job.id, undefined)
      this.unanswered.delete(job.id)
      const written = outcome.value as { readonly headRevisionId?: string; readonly rev?: number } | null
      const rev = written?.rev ?? this.store.find('doc', job.id)?.rev
      if (rev !== undefined) this.selfRev.set(job.id, rev)
      const head = written?.headRevisionId ?? activeJob.base
      this.heads.set(job.id, head)
      // Text queued during this write was typed on top of the text it wrote.
      if (newer !== undefined) this.pending.set(job.id, { ...newer, base: head, origin: activeJob.text })
      this.settle(job.id, { text: newer === undefined ? activeJob.text : undefined, head })
      // A writer after this write was stored may have been noted before its answer came, so the page is read again.
      const latest = this.store.find('doc', job.id)?.rev
      if (newer === undefined && written?.rev !== undefined && latest !== undefined && latest > written.rev
        && this.state.getSnapshot().docId === job.id) {
        this.writing.delete(job.id)
        void this.loadBody(job.id)
      }
      if (this.store.view('comment').items.some(c => c.on.kind === 'doc' && c.on.id === job.id)) {
        void this.reanchor(job.id, activeJob.blocks)
      }
      return outcome
    } finally {
      this.writing.delete(job.id)
    }
  }

  /**
   * Put the unsaved blocks on top of what another writer stored, and queue the result. Changes to different blocks both
   * stay; changes to the same blocks cannot be joined.
   * @returns true when the joined text is queued or already stored, false when the person has to decide, or why the
   * other version could not be read.
   */
  private async merge(job: PendingWrite): Promise<boolean | DocsKey> {
    if (job.origin === null) return false
    const result = await this.store.read('doc', job.id)
    if (!result.ok) return 'save.failed'
    const read = result.value
    if (read === null) return 'reason.doc.not-found'
    // Showing the joined text would discard an unfinished composition; its text is part of mine once it ends.
    while (this.composing !== undefined) await this.composing.done
    // The same stored version again would be refused again: that is for the person to decide.
    if (this.discarded.has(job) || read.headRevisionId === job.base) return false
    const theirs = read.body ?? ''
    const mine = (this.pending.get(job.id) ?? job).text
    // A stored version this client sent itself is what the newer keystrokes were typed on.
    const origin = this.unanswered.get(job.id) === theirs ? theirs : job.origin
    const text = mine === theirs ? theirs : withoutChange(mine, origin, theirs)
    if (text === null) return false
    this.unanswered.delete(job.id)
    this.heads.set(job.id, read.headRevisionId)
    this.selfRev.set(job.id, read.rev)
    if (text === theirs && mine === theirs) {
      this.pending.delete(job.id)
      this.writing.delete(job.id)
      this.hold(job.id, undefined)
      this.settle(job.id, { text: theirs, head: read.headRevisionId })
      return true
    }
    this.pending.set(job.id, { id: job.id, text, blocks: parseBlocks(text), base: read.headRevisionId, origin: theirs })
    this.hold(job.id, undefined)
    const now = this.state.getSnapshot()
    if (now.docId === job.id && now.body?.id === job.id && now.body.status === 'ready') {
      this.epoch += 1
      this.state.set({
        ...now,
        ...this.saveState(job.id, 'saved'),
        body: { ...now.body, text, headRevisionId: read.headRevisionId, epoch: this.epoch },
      })
    }
    clearTimeout(this.timer)
    this.timer = setTimeout(() => { void this.flush() }, WRITE_DELAY_MS)
    return true
  }

  /**
   * After a refused write, store the open page's typed text over the other writer's version, which stays in the history.
   */
  async keepMine(): Promise<void> {
    const { docId } = this.state.getSnapshot()
    const held = docId === null ? undefined : this.held.get(docId)
    if (held === undefined) return
    const result = await this.store.read('doc', held.job.id)
    const read = result.ok ? result.value : null
    if (read === null) return
    const job = this.held.get(held.job.id)?.job ?? held.job
    this.hold(job.id, undefined)
    this.pending.set(job.id, { ...job, base: read.headRevisionId, origin: read.body ?? '' })
    this.state.set({ ...this.state.getSnapshot(), ...this.saveState(this.state.getSnapshot().docId, 'saved') })
    await this.flush()
  }

  /** Publish the result of a finished write; only the open page's write changes the bar and the body. */
  private settle(id: string, saved: { readonly text: string | undefined; readonly head: string | null } | undefined): void {
    const now = this.state.getSnapshot()
    if (now.docId !== id) return
    const body = saved !== undefined && now.body?.id === id && now.body.status === 'ready'
      ? { ...now.body, text: saved.text ?? now.body.text, headRevisionId: saved.head }
      : now.body
    this.state.set({ ...now, ...this.saveState(id, saved === undefined ? 'idle' : 'saved'), body })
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
    // Read before creating, so a page that cannot be read leaves no empty copy. The text of a database is its description.
    const { body } = this.state.getSnapshot()
    const source = this.unsaved(doc.id)
      ?? (body?.id === doc.id && body.status === 'ready' ? body : await this.readBody(doc.id))
    if (source === null) return { ok: false, key: 'reason.unavailable' }
    const { text } = source
    const created = await this.run('createDoc', { title, parent: doc.parent, kind: targetKind })
    if (!created.ok) return created
    const newId = (created.value as { readonly id: string }).id
    if (doc.db !== undefined && targetKind === 'db') {
      const { db } = doc
      if (db.views.length > 0 || db.schema.length > 0 || (db.templates !== undefined && db.templates.length > 0)) {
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
              ...(s.optionColors === undefined ? {} : { optionColors: { ...s.optionColors } }),
              ...(s.format === undefined ? {} : { format: s.format }),
            })),
          } : {}),
          ...(db.templates !== undefined && db.templates.length > 0 ? {
            templates: db.templates.map(({ values, ...rest }) => ({
              ...rest,
              ...(values === undefined ? {} : {
                values: Object.fromEntries(Object.entries(values)
                  .map(([key, value]) => [key, typeof value === 'object' ? [...value] : value])),
              }),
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
    }
    if (text === '') return created
    const written = await this.run('writeDoc', { id: newId, text })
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

  /** Release the store subscription and write timer. */
  dispose(): void {
    this.stopStore()
    clearTimeout(this.timer)
  }
}
