/**
 * Linked-project file state: directory trees, retained editor tabs, drafts and file actions.
 * All state lives in the Space screen, so identity changes, unsaved-change protection and
 * authority revocation apply to it together with other drafts.
 * @module @moonweaveai/cantilune-client-ui-space/client/project-store
 */

import type { SpaceBodyValue, SpaceProjectDownloadFrame } from '@moonweaveai/cantilune-api-space-controller/types'
import type { DataObject, DataResult } from '@moonweaveai/cantilune-data-tree/types'
import type { RemoteResult } from '@moonweaveai/cantilune-typert-protocol'
import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex } from '@noble/hashes/utils.js'
import { followProjectMove, projectPanes, projectScope, projectTabKey, type ProjectDirectoryState, type ProjectEntry, type ProjectPaneId,
  type ProjectSaveFailure, type ProjectTab, type ProjectViewMode, type ProjectWorkbenchState } from './project.ts'
import type { SpaceApi, SpaceScreen } from './store-types.ts'

/** Fold a refused Remote call into the unresolved Data Tree outcome, so both carry the text to display. */
function dataOutcome<T>(result: RemoteResult<DataResult<T>>): DataResult<T> | { readonly status: 'refused'; readonly message: string } {
  return result.ok ? result.value : { status: 'refused', message: result.error.message }
}

/** Refusals after which the Host has written nothing for a new file. */
const CREATE_REFUSALS = ['forbidden', 'invalid-path', 'exists', 'missing-parent', 'too-large', 'not-text'] as const

/** Result of a new-file request. `unknown` means the file may exist, so the project must be inspected. */
export type ProjectCreateOutcome =
  | { readonly status: 'created' }
  | { readonly status: typeof CREATE_REFUSALS[number] | 'repository-metadata' | 'absent' | 'unknown' }

/** Refusals after which the Host has changed nothing for a rename, move, deletion or upload. */
const ENTRY_REFUSALS = ['forbidden', 'invalid-path', 'exists', 'missing', 'missing-parent', 'into-itself', 'cross-device',
  'trash-unavailable'] as const

/** Result of a rename, move, deletion or upload. `unknown` means the project must be inspected before retrying. */
export type ProjectEntryOutcome =
  | { readonly status: 'done' }
  | { readonly status: typeof ENTRY_REFUSALS[number] | 'repository-metadata' | 'too-large' | 'not-base64' | 'failed' | 'unknown' }

/** One field of a refusal's details, which arrive over the wire. */
function detail(error: { readonly details?: unknown }, name: string): unknown {
  const details = error.details
  return typeof details === 'object' && details !== null ? Object.getOwnPropertyDescriptor(details, name)?.value : undefined
}

/** Whether a refusal names Git metadata as its reason. */
function namesRepositoryMetadata(error: { readonly code: string; readonly details?: unknown }): boolean {
  return error.code === 'space-project/invalid-path' && detail(error, 'reason') === 'repository-metadata'
}

/**
 * Whether a save refusal names a known project failure.
 * @param error - Remote refusal.
 * @returns the classified failure.
 */
function saveFailure(error: { readonly code: string; readonly details?: unknown }): ProjectSaveFailure {
  if (namesRepositoryMetadata(error)) return 'repository-metadata'
  if (error.code === 'space-project/save-failed') {
    // Only an explicit `absent` establishes that none of the text was published.
    return detail(error, 'outcome') === 'absent' ? 'not-saved' : 'unconfirmed'
  }
  const { code } = error
  switch (code) {
    case 'space-project/conflict': return 'conflict'
    case 'space-project/forbidden': return 'forbidden'
    case 'space-project/invalid-path': return 'invalid-path'
    case 'space-project/too-large': return 'too-large'
    case 'space-project/not-text': return 'not-text'
    default: return code.startsWith('gateway/') ? 'unconfirmed' : 'failed'
  }
}

/** The Host's editing limit in bytes, when a refusal states one. */
function saveLimit(error: { readonly details?: unknown }): number | undefined {
  const limit = detail(error, 'limit')
  return typeof limit === 'number' ? limit : undefined
}

/** Last file of a pane other than the excluded one. */
function paneFallback(state: Pick<ProjectWorkbenchState, 'tabs' | 'selected' | 'split'>, pane: ProjectPaneId, without: string): string | null {
  return projectPanes(state).find(item => item.id === pane)?.keys.filter(key => key !== without).at(-1) ?? null
}

/** Select an open file and focus its pane. */
function selectTab(state: ProjectWorkbenchState, key: string): ProjectWorkbenchState {
  const split = state.split
  if (split == null) return { ...state, selected: key }
  const pane: ProjectPaneId = split.endKeys.includes(key) ? 'end' : 'start'
  return pane === split.focus ? { ...state, selected: key }
    : { ...state, selected: key, split: { ...split, focus: pane, other: state.selected } }
}

/** The screen that owns project state; its owner publishes every change to its subscribers. */
export interface ProjectStoreHost {
  /** Host Space Remote. */
  readonly api: SpaceApi
  /** @returns the current immutable screen. */
  screen(): SpaceScreen
  /** @param next - replacement screen, published to subscribers. */
  replace(next: SpaceScreen): void
  /** @returns a counter that advances when the acting person changes. */
  identityGeneration(): number
  /** Supersede a pending reference destination when the user browses or opens files. */
  cancelReferenceNavigation(): void
}

/** Owns the project part of one Space screen. */
export class ProjectStore {
  private projectFileNoticeSerial = 0
  private readonly projectReads = new Map<string, number>()
  private readonly projectDirectoryReads = new Map<string, number>()
  private readonly projectOpens = new Map<string, number>()

  /** @param host - owning screen. */
  constructor(private readonly host: ProjectStoreHost) {}

  private projectState(scope: string): ProjectWorkbenchState {
    return this.host.screen().projectWorkspaces?.[scope] ?? { mountId: null, relativePath: '', entries: [], truncated: false,
      loading: false, error: null, selected: null, tabs: {}, directories: {}, closeRequest: null }
  }

  private currentScope(): string {
    return projectScope(this.host.screen().spaceId, this.host.screen().actorId)
  }

  /** Entries already listed for one linked project; equal paths in other projects are different files. */
  private listedEntries(scope: string, mountId: string | null): readonly ProjectEntry[] {
    return Object.entries(this.projectState(scope).directories)
      .filter(([key]) => (JSON.parse(key) as [string | null, string])[0] === mountId)
      .flatMap(([, directory]) => directory.entries)
  }

  private publishProject(scope: string, state: ProjectWorkbenchState): void {
    this.host.replace({ ...this.host.screen(), projectWorkspaces: { ...this.host.screen().projectWorkspaces, [scope]: state } })
  }

  /**
 * Expand the directory and its ancestors without creating pages.
 * @param mountId - linked project.
 * @param relativePath - directory.
 */
  async browseProject(mountId: string | null, relativePath = ''): Promise<void> {
    this.host.cancelReferenceNavigation()
    await this.showDirectory(mountId, relativePath)
  }

  /**
   * Expand a directory for a reference destination without superseding that navigation.
   * @param mountId - linked project.
   * @param relativePath - directory.
   */
  async showDirectory(mountId: string | null, relativePath = ''): Promise<void> {
    const spaceId = this.host.screen().spaceId, actorId = this.host.screen().actorId ?? 'owner'
    if (spaceId === null) return
    const scope = projectScope(spaceId, actorId), token = (this.projectReads.get(scope) ?? 0) + 1
    this.projectReads.set(scope, token)
    const cached = this.projectState(scope).directories[projectTabKey(mountId, relativePath)]
    this.publishProject(scope, { ...this.projectState(scope), mountId, relativePath, entries: cached?.entries ?? [],
      truncated: cached?.truncated ?? false, loading: true, error: null })
    const ancestors = ['', ...relativePath.split('/').filter(Boolean).map((_, index, parts) => parts.slice(0, index + 1).join('/'))]
    for (const path of ancestors) {
      if (this.projectReads.get(scope) !== token) return
      const key = projectTabKey(mountId, path), directory = this.projectDirectory(scope, key)
      this.publishProjectDirectory(scope, mountId, path, { ...directory, expanded: true })
      if (!await this.loadProjectDirectory(spaceId, actorId, mountId, path)) {
        if (this.projectReads.get(scope) === token) this.publishProject(scope, { ...this.projectState(scope), loading: false })
        return
      }
    }
  }

  private projectDirectory(scope: string, key: string): ProjectDirectoryState {
    return this.projectState(scope).directories[key] ?? { entries: [], truncated: false, loading: false, error: null, expanded: false }
  }

  private publishProjectDirectory(scope: string, mountId: string | null, relativePath: string, directory: ProjectDirectoryState): void {
    const state = this.projectState(scope), key = projectTabKey(mountId, relativePath)
    this.publishProject(scope, { ...state, directories: { ...state.directories, [key]: directory },
      ...(state.mountId === mountId && state.relativePath === relativePath
        ? { entries: directory.entries, truncated: directory.truncated, loading: directory.loading, error: directory.error } : {}) })
  }

  private async loadProjectDirectory(spaceId: string, actorId: string, mountId: string | null, relativePath: string): Promise<boolean> {
    const scope = projectScope(spaceId, actorId), key = projectTabKey(mountId, relativePath), requestKey = JSON.stringify([scope, key])
    const token = (this.projectDirectoryReads.get(requestKey) ?? 0) + 1
    this.projectDirectoryReads.set(requestKey, token)
    this.publishProjectDirectory(scope, mountId, relativePath, { ...this.projectDirectory(scope, key), loading: true, error: null })
    const failRead = (error: unknown): false => {
      if (this.projectDirectoryReads.get(requestKey) !== token) return false
      this.publishProjectDirectory(scope, mountId, relativePath, { ...this.projectDirectory(scope, key), loading: false,
        error: error instanceof Error ? error.message : String(error) })
      return false
    }
    const mount = this.host.screen().snapshot?.mounts.find(item => item.id === mountId
      || (mountId === null && item.directoryWorkspaceId === this.host.screen().snapshot?.space.mountWorkspaceId))
    const target = relativePath === '' && mount !== undefined ? { sourceKind: 'files', scopeId: mount.id, objectId: 'root' }
      : this.listedEntries(scope, mountId).find(item => item.relativePath === relativePath)?.dataObject?.target
    // The Data Tree answers with local-owner access, so a signed-in member lists through the mount-authorized Remote.
    if (actorId === 'owner' && this.host.api.dataQuery !== undefined && target !== undefined) {
      try {
        const queried = await this.host.api.dataQuery({ target, limit: 100 })
        if (this.projectDirectoryReads.get(requestKey) !== token) return false
        const latest = this.projectDirectory(scope, key)
        const outcome = dataOutcome(queried)
        if (outcome.status !== 'resolved') {
          this.publishProjectDirectory(scope, mountId, relativePath, { ...latest, loading: false, error: outcome.message })
          return false
        }
        const entries: ProjectEntry[] = outcome.value.items.map(object => ({ dataObject: object,
          name: object.name, relativePath: object.path ?? (relativePath === '' ? object.name : `${relativePath}/${object.name}`),
          kind: object.kind === 'container' ? 'directory' : object.kind === 'file' ? 'file' : 'other',
          byteSize: object.version.byteLength ?? null, mediaType: object.mediaType ?? null }))
        this.publishProjectDirectory(scope, mountId, relativePath, { ...latest, loading: false, entries,
          truncated: outcome.value.completeness === 'partial' || outcome.value.nextCursor !== undefined, error: null })
        return true
      } catch (error) {
        return failRead(error)
      }
    }
    let result: Awaited<ReturnType<SpaceApi['browseProject']>>
    try {
      result = await this.host.api.browseProject({ spaceId, actorId, mountId, relativePath })
    } catch (error) {
      return failRead(error)
    }
    if (this.projectDirectoryReads.get(requestKey) !== token) return false
    const latest = this.projectDirectory(scope, key)
    this.publishProjectDirectory(scope, mountId, relativePath, { ...latest, loading: false,
      ...(result.ok ? { entries: result.value.entries, truncated: result.value.truncated, error: null }
        : { error: result.error.message }) })
    return result.ok
  }

  /**
   * Expand or collapse one directory while retaining other branches and buffers.
   * @param mountId - linked project identity.
   * @param relativePath - directory relative to that project.
   */
  async toggleProjectDirectory(mountId: string | null, relativePath: string): Promise<void> {
    const spaceId = this.host.screen().spaceId, actorId = this.host.screen().actorId ?? 'owner'
    if (spaceId === null) return
    const scope = projectScope(spaceId, actorId), key = projectTabKey(mountId, relativePath)
    const stored = this.projectState(scope).directories[key], directory = this.projectDirectory(scope, key)
    this.publishProjectDirectory(scope, mountId, relativePath, { ...directory, expanded: !directory.expanded })
    if (!directory.expanded && !directory.loading && (stored === undefined || directory.error !== null)) {
      await this.loadProjectDirectory(spaceId, actorId, mountId, relativePath)
    }
  }

  /**
   * Refresh a single listing; failure preserves its previous entries and expansion.
   * @param mountId - linked project identity.
   * @param relativePath - directory relative to that project.
   */
  async reloadProjectDirectory(mountId: string | null, relativePath: string): Promise<void> {
    const spaceId = this.host.screen().spaceId, actorId = this.host.screen().actorId ?? 'owner'
    if (spaceId === null) return
    await this.loadProjectDirectory(spaceId, actorId, mountId, relativePath)
  }

  /**
 * Open an authorized source in a retained tab.
 * @param mountId - project.
 * @param relativePath - file.
 */
  async openProjectFile(mountId: string | null, relativePath: string): Promise<void> {
    this.host.cancelReferenceNavigation()
    await this.showFile(mountId, relativePath)
  }

  /**
   * Request one native operation only for an explicit current project-file gesture.
   * @param key - retained project tab identity.
   * @param action - system association open or file-manager reveal.
   * @param signal - initiating view's lifetime.
   * @returns after feedback is published; the existing preview and bytes remain untouched on failure.
   */
  async openProjectPath(key: string, action: 'open' | 'reveal', signal: AbortSignal): Promise<void> {
    const spaceId = this.host.screen().spaceId, actorId = this.host.screen().actorId ?? 'owner'
    const tab = this.projectState(projectScope(spaceId, actorId)).tabs[key]
    if (spaceId === null || tab === undefined) return
    const identity = this.host.identityGeneration()
    let kind: NonNullable<SpaceScreen['projectFileNotice']>['kind'] = 'unavailable'
    if (tab.desktopAvailable) {
      try {
        const result = await this.host.api.openProjectPath({ spaceId, actorId, mountId: tab.mountId, relativePath: tab.relativePath,
          expectedDigest: tab.digest, action }, signal)
        if (result.ok) kind = action === 'open' ? 'opened' : 'revealed'
        else if (result.error.code === 'space-project/desktop-unavailable') kind = 'unavailable'
        else if (result.error.code === 'space-project/changed' || result.error.code === 'space-project/conflict') kind = 'changed'
        else if (result.error.code === 'space-project/forbidden' || result.error.code === 'space-project/invalid-path') kind = 'denied'
        else kind = 'failed'
      } catch (error) {
        // Carrier failures leave the original buffer intact; feedback belongs to the captured person's gesture.
        void error
        kind = 'failed'
      }
    }
    if (signal.aborted || identity !== this.host.identityGeneration() || this.host.screen().spaceId !== spaceId
      || (this.host.screen().actorId ?? 'owner') !== actorId) return
    this.host.replace({ ...this.host.screen(), projectFileNotice: { seq: ++this.projectFileNoticeSerial, spaceId, actorId,
      name: tab.relativePath.slice(tab.relativePath.lastIndexOf('/') + 1), kind } })
  }

  /**
   * Dismiss only the notice that finished displaying.
   * @param seq - displayed notice identity.
   */
  dismissProjectFileNotice(seq: number): void {
    if (this.host.screen().projectFileNotice?.seq === seq) this.host.replace({ ...this.host.screen(), projectFileNotice: null })
  }

  /**
   * Transfer one retained source only while its actor, tab and source digest remain current.
   * @param key - retained project tab identity.
   * @param signal - download lifetime; callers must discard frames without a completion marker.
   * @returns authorized original-byte frames without retaining them in viewing state.
   */
  async *downloadProjectFile(key: string, signal: AbortSignal): AsyncIterable<SpaceProjectDownloadFrame> {
    const spaceId = this.host.screen().spaceId, actorId = this.host.screen().actorId ?? 'owner'
    const scope = projectScope(spaceId, actorId), tab = this.projectState(scope).tabs[key]
    if (spaceId === null || tab === undefined || this.host.api.downloadProject === undefined) throw new Error('Project download is unavailable')
    let complete = false
    for await (const frame of this.host.api.downloadProject({ spaceId, actorId, mountId: tab.mountId,
      relativePath: tab.relativePath, expectedDigest: tab.digest }, signal)) {
      signal.throwIfAborted()
      if (this.host.screen().spaceId !== spaceId || (this.host.screen().actorId ?? 'owner') !== actorId
        || this.projectState(scope).tabs[key]?.digest !== tab.digest) throw new Error('Project download access changed')
      yield frame
      if (frame.kind === 'complete') { complete = true; break }
    }
    if (!complete) throw new Error('Project download was interrupted')
  }

  /**
   * Open a file for a reference destination without superseding that navigation.
   * @param mountId - project.
   * @param relativePath - file.
   */
  async showFile(mountId: string | null, relativePath: string): Promise<void> {
    const spaceId = this.host.screen().spaceId, actorId = this.host.screen().actorId ?? 'owner'
    if (spaceId === null) return
    const scope = projectScope(spaceId, actorId)
    const selectedObject = this.listedEntries(scope, mountId).find(item => item.relativePath === relativePath)?.dataObject
    const existing = Object.entries(this.projectState(scope).tabs).find(([, item]) => item.mountId === mountId
      && (item.relativePath === relativePath || (selectedObject !== undefined
        && item.dataObject?.target.objectId === selectedObject.target.objectId
        && item.dataObject.target.scopeId === selectedObject.target.scopeId)))
    const key = existing?.[0] ?? projectTabKey(mountId, relativePath)
    const token = (this.projectOpens.get(scope) ?? 0) + 1
    this.projectOpens.set(scope, token)
    const current = this.projectState(scope)
    if (current.tabs[key] !== undefined) {
      this.publishProject(scope, { ...selectTab(current, key), error: null, tabs: { ...current.tabs,
        [key]: { ...current.tabs[key], relativePath } } })
      return
    }
    const pane = current.split?.focus
    let result: Awaited<ReturnType<SpaceApi['readProject']>> & { readonly dataObject?: DataObject }
    try { result = await this.readProjectSource(spaceId, actorId, mountId, relativePath) }
    catch (error) {
      if (this.projectOpens.get(scope) === token) this.publishProject(scope, { ...this.projectState(scope),
        error: error instanceof Error ? error.message : String(error) })
      return
    }
    const latest = this.projectState(scope)
    if (!result.ok) {
      if (this.projectOpens.get(scope) === token) this.publishProject(scope, { ...latest, error: result.error.message })
      return
    }
    // Concurrent clicks share a buffer; a later read must not replace text already being edited.
    const dataObject = result.dataObject
    const tab = latest.tabs[key] ?? { mountId, relativePath, body: result.value.body, digest: result.value.digest,
      ...(dataObject === undefined ? {} : { dataObject }),
      writable: result.value.writable, desktopAvailable: result.value.desktopAvailable,
      reset: 0, editVersion: 0, draft: null, saving: false, error: null }
    const split = latest.split
    const placed: ProjectWorkbenchState = { ...latest, tabs: { ...latest.tabs, [key]: tab },
      ...(split != null && (pane ?? split.focus) === 'end' && !split.endKeys.includes(key)
        ? { split: { ...split, endKeys: [...split.endKeys, key] } } : {}) }
    this.publishProject(scope, this.projectOpens.get(scope) === token ? { ...selectTab(placed, key), error: null } : placed)
  }

  private async readProjectSource(spaceId: string, actorId: string, mountId: string | null, relativePath: string,
    known?: DataObject): Promise<Awaited<ReturnType<SpaceApi['readProject']>> & { readonly dataObject?: DataObject }> {
    const scope = projectScope(spaceId, actorId)
    const object = known ?? this.listedEntries(scope, mountId).find(item => item.relativePath === relativePath)?.dataObject
    if (object === undefined || this.host.api.dataRead === undefined) {
      return this.host.api.readProject({ spaceId, actorId, mountId, relativePath })
    }
    const read = await this.host.api.dataRead({ reference: { target: object.target, selection: { mode: 'current' } }, offset: 0, maxBytes: 1024 * 1024 })
    if (!read.ok) throw read.error
    if (read.value.status !== 'resolved') throw new Error(read.value.message)
    const content = read.value.value
    const sourcePath = content.object.path ?? relativePath
    const presented = await this.host.api.readProject({ spaceId, actorId, mountId, relativePath: sourcePath })
    if (!presented.ok) return presented
    if (content.object.version.digest === presented.value.digest) return { ...presented, dataObject: content.object }
    if (content.truncated) return { ok: true, dataObject: content.object, value: { ...presented.value,
      body: { kind: 'unavailable', reason: 'too-large' }, writable: false, digest: content.object.version.digest ?? '' } }
    const bytes = content.encoding === 'utf8' ? new TextEncoder().encode(content.content)
      : Uint8Array.from(atob(content.content), character => character.charCodeAt(0))
    const digest = bytesToHex(sha256(bytes))
    if (presented.value.digest === digest) return { ...presented, dataObject: content.object }
    let text: string | null = null
    if (!bytes.includes(0)) {
      try { text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes) }
      catch (error) { if (!(error instanceof TypeError)) throw error }
    }
    const body: SpaceBodyValue = text === null ? { kind: 'bytes', mediaType: presented.value.mediaType,
      data: content.encoding === 'base64' ? content.content : btoa(Array.from(bytes, byte => String.fromCharCode(byte)).join('')) }
      : { kind: 'text', mediaType: presented.value.mediaType, text }
    return { ok: true, dataObject: content.object, value: { ...presented.value, relativePath: sourcePath,
      body, digest, byteSize: bytes.length, writable: text !== null } }
  }

  /** Record a failed history or checkpoint request on its retained tab. */
  private failProjectHistory(scope: string, key: string, error: unknown): void {
    const state = this.projectState(scope), latest = state.tabs[key]
    if (latest !== undefined) this.publishProject(scope, { ...state, tabs: { ...state.tabs, [key]: { ...latest,
      dataHistoryLoading: false, dataHistoryError: error instanceof Error ? error.message : String(error) } } })
  }

  /**
   * Load saved file versions while preserving unsaved editor buffers.
   * @param key - retained project tab identity.
   */
  async loadProjectHistory(key: string): Promise<void> {
    const scope = projectScope(this.host.screen().spaceId, this.host.screen().actorId), tab = this.projectState(scope).tabs[key]
    if (tab?.dataObject === undefined || this.host.api.dataHistory === undefined || tab.dataHistoryLoading) return
    this.publishProject(scope, { ...this.projectState(scope), tabs: { ...this.projectState(scope).tabs,
      [key]: { ...tab, dataHistoryLoading: true, dataHistoryError: null } } })
    try {
      const result = await this.host.api.dataHistory({ target: tab.dataObject.target, limit: 100 })
      const state = this.projectState(scope), latest = state.tabs[key]
      if (latest === undefined) return
      const outcome = dataOutcome(result)
      this.publishProject(scope, { ...state, tabs: { ...state.tabs, [key]: { ...latest, dataHistoryLoading: false,
        ...(outcome.status === 'resolved' ? { dataHistory: outcome.value.items,
          dataHistoryPartial: outcome.value.completeness === 'partial' || outcome.value.nextCursor !== undefined, dataHistoryError: null }
          : { dataHistoryError: outcome.message }) } } })
    } catch (error) {
      this.failProjectHistory(scope, key, error)
    }
  }

  /**
   * Retain the saved disk version as bounded evidence; drafts remain in the editor.
   * @param key - retained project tab identity.
   */
  async checkpointProjectFile(key: string): Promise<void> {
    const spaceId = this.host.screen().spaceId, scope = projectScope(spaceId, this.host.screen().actorId)
    const tab = this.projectState(scope).tabs[key]
    if (spaceId === null || tab?.dataObject === undefined || this.host.api.dataSnapshot === undefined || tab.dataHistoryLoading) return
    this.publishProject(scope, { ...this.projectState(scope), tabs: { ...this.projectState(scope).tabs,
      [key]: { ...tab, dataHistoryLoading: true, dataHistoryError: null } } })
    try {
      const result = await this.host.api.dataSnapshot({ spaceId, roots: [tab.dataObject.target], maxEntries: 1,
        maxBytes: 1024 * 1024, retainContent: true, requireVerified: true })
      const state = this.projectState(scope), latest = state.tabs[key]
      if (latest === undefined) return
      const outcome = dataOutcome(result)
      this.publishProject(scope, { ...state, tabs: { ...state.tabs, [key]: { ...latest, dataHistoryLoading: false,
        ...(outcome.status === 'resolved' ? { checkpoint: { coverage: outcome.value.coverage,
          recoverability: outcome.value.recoverability }, dataHistoryError: null }
          : { dataHistoryError: outcome.message }) } } })
      if (outcome.status === 'resolved' && projectScope(this.host.screen().spaceId, this.host.screen().actorId) === scope) await this.loadProjectHistory(key)
    } catch (error) {
      this.failProjectHistory(scope, key, error)
    }
  }

  /**
 * Retain source edits across tab changes.
 * @param key - source tab.
 * @param text - exact buffer.
 */
  editProjectFile(key: string, text: string): void {
    const scope = projectScope(this.host.screen().spaceId, this.host.screen().actorId)
    const state = this.projectState(scope), tab = state.tabs[key]
    if (tab === undefined || !tab.writable) return
    if (tab.body.kind !== 'text' || (tab.draft ?? tab.body.text) === text) return
    this.publishProject(scope, { ...state, tabs: { ...state.tabs, [key]: { ...tab,
      draft: tab.body.text === text ? null : text, editVersion: tab.editVersion + 1,
      // A conflict stays visible until the user decides between the draft and the disk version.
      ...(tab.saveFailure === 'conflict' ? {} : { error: null, saveFailure: null }) } } })
  }

  /**
   * Save against the loaded disk digest; conflicts and unconfirmed writes retain the buffer.
   * @param key - source tab.
   * @returns true only when the current buffer is saved; false retains pending input or an error.
   */
  async saveProjectFile(key: string): Promise<boolean> {
    const spaceId = this.host.screen().spaceId, actorId = this.host.screen().actorId ?? 'owner'
    if (spaceId === null) return false
    const scope = projectScope(spaceId, actorId), state = this.projectState(scope), tab = state.tabs[key]
    if (tab === undefined || tab.saving) return false
    if (tab.draft === null) return true
    if (!tab.writable) return false
    const text = tab.draft
    this.publishProject(scope, { ...state, tabs: { ...state.tabs, [key]: { ...tab, saving: true, error: null, saveFailure: null } } })
    let result: Awaited<ReturnType<SpaceApi['saveProject']>>
    try {
      result = await this.host.api.saveProject({ spaceId, actorId, mountId: tab.mountId, relativePath: tab.relativePath,
        expectedDigest: tab.digest, text })
    } catch (error) {
      const latest = this.projectState(scope), buffer = latest.tabs[key]
      if (buffer !== undefined) this.publishProject(scope, { ...latest, tabs: { ...latest.tabs,
        [key]: { ...buffer, saving: false, error: error instanceof Error ? error.message : String(error),
          saveFailure: 'unconfirmed' } } })
      return false
    }
    const latest = this.projectState(scope), buffer = latest.tabs[key]
    if (buffer === undefined) return false
    const currentText = buffer.draft ?? (buffer.body.kind === 'text' ? buffer.body.text : '')
    const updated: ProjectTab = result.ok ? { ...buffer,
      body: { kind: 'text', text, mediaType: tab.body.kind === 'text' ? tab.body.mediaType : 'text/plain' },
      digest: result.value.digest, draft: currentText === text ? null : currentText,
      saving: false, error: null, saveFailure: null }
      : { ...buffer, saving: false, error: result.error.message, saveFailure: saveFailure(result.error),
        saveLimit: saveLimit(result.error) }
    this.publishProject(scope, { ...latest, tabs: { ...latest.tabs, [key]: updated } })
    // The save added a version to the same file, so history already on screen is read again.
    if (result.ok && tab.dataHistory !== undefined && this.currentScope() === scope) await this.loadProjectHistory(key)
    return result.ok && this.projectState(scope).tabs[key]?.draft === null
  }

  /**
   * Replace the disk version with the retained draft after an explicit decision about a conflict.
   * The file is read again and the save uses that digest, so a later change conflicts again.
   * @param key - source tab holding a draft.
   * @returns whether the draft is now the saved content.
   */
  async overwriteProjectFile(key: string): Promise<boolean> {
    const spaceId = this.host.screen().spaceId, actorId = this.host.screen().actorId ?? 'owner'
    if (spaceId === null) return false
    const scope = projectScope(spaceId, actorId), state = this.projectState(scope), tab = state.tabs[key]
    if (tab === undefined || tab.saving || tab.draft === null) return false
    this.publishProject(scope, { ...state, tabs: { ...state.tabs, [key]: { ...tab, saving: true } } })
    const settle = (change: Partial<ProjectTab>): boolean => {
      const latest = this.projectState(scope), buffer = latest.tabs[key]
      if (buffer === undefined) return false
      this.publishProject(scope, { ...latest, tabs: { ...latest.tabs, [key]: { ...buffer, ...change, saving: false } } })
      return true
    }
    let result: Awaited<ReturnType<SpaceApi['readProject']>>
    try {
      result = await this.host.api.readProject({ spaceId, actorId, mountId: tab.mountId, relativePath: tab.relativePath })
    } catch (error) {
      settle({ error: error instanceof Error ? error.message : String(error), saveFailure: 'failed' })
      return false
    }
    if (!result.ok) {
      settle({ error: result.error.message, saveFailure: saveFailure(result.error) })
      return false
    }
    if (result.value.body.kind !== 'text' || !result.value.writable) {
      settle({ error: null, saveFailure: 'not-text' })
      return false
    }
    // Saving addresses the current reader, so a changed identity must not continue with this buffer.
    if (!settle({ body: result.value.body, digest: result.value.digest, error: null, saveFailure: null })
      || this.currentScope() !== scope) return false
    return this.saveProjectFile(key)
  }

  /**
   * Create one new text file and open it. The linked folder must already contain the parent directory.
   * @param mountId - linked project.
   * @param relativePath - new file relative to that project.
   * @param text - initial content.
   * @returns whether the file was created; every other outcome except `unknown` wrote nothing.
   */
  async createProjectFile(mountId: string | null, relativePath: string, text: string): Promise<ProjectCreateOutcome> {
    const spaceId = this.host.screen().spaceId, actorId = this.host.screen().actorId ?? 'owner'
    if (spaceId === null) return { status: 'forbidden' }
    const scope = projectScope(spaceId, actorId)
    let outcome: ProjectCreateOutcome
    try {
      const result = await this.host.api.createProjectFile({ spaceId, actorId, mountId, relativePath, text })
      if (result.ok) outcome = { status: 'created' }
      else if (result.error.code === 'space-project/create-failed') {
        outcome = { status: (result.error.details as { readonly outcome: 'absent' | 'unknown' }).outcome }
      } else {
        // Any other error, such as a lost connection, says nothing about whether the file was published.
        const refusal = CREATE_REFUSALS.find(reason => result.error.code === `space-project/${reason}`) ?? 'unknown'
        outcome = { status: namesRepositoryMetadata(result.error) ? 'repository-metadata' : refusal }
      }
    } catch (error) {
      // A carrier failure leaves the same uncertainty.
      void error
      outcome = { status: 'unknown' }
    }
    const status = outcome.status
    if ((status === 'created' || status === 'unknown' || status === 'exists') && this.currentScope() === scope) {
      const parent = relativePath.split('/').slice(0, -1).join('/')
      if (this.projectState(scope).directories[projectTabKey(mountId, parent)] !== undefined) {
        await this.loadProjectDirectory(spaceId, actorId, mountId, parent)
      }
      if (status === 'created' && this.currentScope() === scope) await this.openProjectFile(mountId, relativePath)
    }
    return outcome
  }

  private entryOutcome(result: RemoteResult<unknown>): ProjectEntryOutcome {
    if (result.ok) return { status: 'done' }
    const { error } = result
    if (namesRepositoryMetadata(error)) return { status: 'repository-metadata' }
    if (error.code === 'space-project/upload-refused') return { status: detail(error, 'reason') === 'not-base64' ? 'not-base64' : 'too-large' }
    if (error.code === 'space-project/move-failed') return { status: 'failed' }
    // Any other error, such as a lost connection, says nothing about what the Host did.
    return { status: ENTRY_REFUSALS.find(reason => error.code === `space-project/${reason}`) ?? 'unknown' }
  }

  private async reloadListedParents(scope: string, mountId: string | null, paths: readonly string[]): Promise<void> {
    const spaceId = this.host.screen().spaceId, actorId = this.host.screen().actorId ?? 'owner'
    if (spaceId === null) return
    for (const parent of new Set(paths.map(path => path.split('/').slice(0, -1).join('/')))) {
      if (this.currentScope() === scope && this.projectState(scope).directories[projectTabKey(mountId, parent)] !== undefined) {
        await this.loadProjectDirectory(spaceId, actorId, mountId, parent)
      }
    }
  }

  /**
   * Rename a file or directory, or move it within its linked project, without replacing anything. Open buffers under it
   * follow the new path with their drafts.
   * @param mountId - linked project.
   * @param from - current relative path.
   * @param to - new relative path.
   * @returns `done`, or the reason the Host changed nothing; `unknown` means the entry may have moved.
   */
  async renameProjectEntry(mountId: string | null, from: string, to: string): Promise<ProjectEntryOutcome> {
    const spaceId = this.host.screen().spaceId, actorId = this.host.screen().actorId ?? 'owner'
    if (spaceId === null) return { status: 'forbidden' }
    const scope = projectScope(spaceId, actorId)
    let outcome: ProjectEntryOutcome
    try { outcome = this.entryOutcome(await this.host.api.renameProjectPath({ spaceId, actorId, mountId, relativePath: from, to })) }
    catch (error) {
      void error
      return { status: 'unknown' }
    }
    if (outcome.status === 'done') {
      this.followProjectMove(spaceId, { mountId, from, to })
      await this.reloadListedParents(scope, mountId, [from, to])
    }
    return outcome
  }

  /**
   * Rewrite the open buffers of every reader of a Space after an entry moved on disk, whoever moved it.
   * @param spaceId - Space that owns the linked project.
   * @param move - the moved entry.
   */
  followProjectMove(spaceId: string, move: { readonly mountId: string | null; readonly from: string; readonly to: string }): void {
    const workspaces = this.host.screen().projectWorkspaces ?? {}
    for (const [scope, state] of Object.entries(workspaces)) {
      if ((JSON.parse(scope) as [string | null, string])[0] !== spaceId) continue
      const next = followProjectMove(state, move)
      if (next !== state) this.publishProject(scope, next)
    }
  }

  /**
   * Delete a file or directory by moving it to the host's trash. Clean tabs under it close; a tab with a draft stays open
   * so its text is not lost, and its save is then refused because the file is gone.
   * @param mountId - linked project.
   * @param relativePath - entry to delete.
   * @returns `done`, or the reason the Host deleted nothing.
   */
  async deleteProjectEntry(mountId: string | null, relativePath: string): Promise<ProjectEntryOutcome> {
    const spaceId = this.host.screen().spaceId, actorId = this.host.screen().actorId ?? 'owner'
    if (spaceId === null) return { status: 'forbidden' }
    const scope = projectScope(spaceId, actorId)
    let outcome: ProjectEntryOutcome
    try { outcome = this.entryOutcome(await this.host.api.deleteProjectPath({ spaceId, actorId, mountId, relativePath })) }
    catch (error) {
      void error
      return { status: 'unknown' }
    }
    if (outcome.status === 'done') {
      for (const [key, tab] of Object.entries(this.projectState(scope).tabs)) {
        if (tab.mountId === mountId && (tab.relativePath === relativePath || tab.relativePath.startsWith(`${relativePath}/`))
          && tab.draft === null && !tab.saving) this.removeProjectTab(scope, key)
      }
      await this.reloadListedParents(scope, mountId, [relativePath])
    }
    return outcome
  }

  /**
   * Upload one file into a linked project without replacing an existing entry.
   * @param mountId - linked project.
   * @param relativePath - new relative path of the file.
   * @param data - base64 of the complete bytes.
   * @returns `done`, or the reason the Host stored nothing.
   */
  async uploadProjectFile(mountId: string | null, relativePath: string, data: string): Promise<ProjectEntryOutcome> {
    const spaceId = this.host.screen().spaceId, actorId = this.host.screen().actorId ?? 'owner'
    if (spaceId === null) return { status: 'forbidden' }
    const scope = projectScope(spaceId, actorId)
    let outcome: ProjectEntryOutcome
    try { outcome = this.entryOutcome(await this.host.api.uploadProjectFile({ spaceId, actorId, mountId, relativePath, data })) }
    catch (error) {
      void error
      return { status: 'unknown' }
    }
    if (outcome.status === 'done' || outcome.status === 'unknown' || outcome.status === 'exists') {
      await this.reloadListedParents(scope, mountId, [relativePath])
    }
    return outcome
  }

  /**
   * Select an open file and focus its pane without reading it again.
   * @param key - open tab.
   */
  selectProjectTab(key: string): void {
    const scope = this.currentScope(), state = this.projectState(scope)
    if (state.tabs[key] !== undefined) this.publishProject(scope, selectTab(state, key))
  }

  /**
   * Direct opened files and the save shortcut to one pane.
   * @param pane - pane of a split workbench.
   */
  focusProjectPane(pane: ProjectPaneId): void {
    const scope = this.currentScope(), state = this.projectState(scope), split = state.split
    if (split == null || split.focus === pane) return
    this.publishProject(scope, { ...state, selected: split.other, split: { ...split, focus: pane, other: state.selected } })
  }

  /** Show two panes, moving another open file to the second one, or merge both into one. */
  toggleProjectSplit(): void {
    const scope = this.currentScope(), state = this.projectState(scope)
    if (state.split != null) {
      this.publishProject(scope, { ...state, split: null, selected: state.selected ?? state.split.other })
      return
    }
    const second = Object.keys(state.tabs).filter(key => key !== state.selected).at(-1)
    this.publishProject(scope, second === undefined
      ? { ...state, selected: null, split: { endKeys: [], focus: 'end', other: state.selected } }
      : { ...state, split: { endKeys: [second], focus: 'start', other: second } })
  }

  /**
   * Move a file to the other pane, splitting first when needed; its buffer is unchanged.
   * @param key - open tab.
   */
  moveProjectTab(key: string): void {
    const scope = this.currentScope(), current = this.projectState(scope)
    if (current.tabs[key] === undefined) return
    const initial = current.split ?? { endKeys: [], focus: 'start', other: null }
    const state = selectTab({ ...current, split: initial }, key)
    // selectTab keeps the split it is given, so spreading it over `initial` only narrows the type.
    const split = { ...initial, ...state.split }
    const to: ProjectPaneId = split.focus === 'end' ? 'start' : 'end'
    this.publishProject(scope, { ...state, selected: key, split: { focus: to, other: paneFallback(state, split.focus, key),
      endKeys: to === 'end' ? [...split.endKeys, key] : split.endKeys.filter(item => item !== key) } })
  }

  /**
   * Choose how a file is displayed.
   * @param key - open tab.
   * @param mode - view.
   */
  setProjectViewMode(key: string, mode: ProjectViewMode): void {
    const scope = this.currentScope(), state = this.projectState(scope), tab = state.tabs[key]
    if (tab !== undefined) this.publishProject(scope, { ...state, tabs: { ...state.tabs, [key]: { ...tab, mode } } })
  }

  /**
   * Explicitly discard a local buffer and read the current disk revision.
   * @param key - source tab to reload; an active save must finish first.
   */
  async discardProjectFile(key: string): Promise<void> {
    const spaceId = this.host.screen().spaceId, actorId = this.host.screen().actorId ?? 'owner'
    if (spaceId === null) return
    const scope = projectScope(spaceId, actorId), state = this.projectState(scope), tab = state.tabs[key]
    if (tab === undefined || tab.saving) return
    this.publishProject(scope, { ...state, tabs: { ...state.tabs, [key]: { ...tab, saving: true } } })
    let result: Awaited<ReturnType<SpaceApi['readProject']>> & { readonly dataObject?: DataObject }
    try {
      let dataObject = tab.dataObject
      if (dataObject !== undefined && this.host.api.dataQuery !== undefined) {
        await this.loadProjectDirectory(spaceId, actorId, tab.mountId, tab.relativePath.split('/').slice(0, -1).join('/'))
        dataObject = this.listedEntries(scope, tab.mountId).find(item => item.relativePath === tab.relativePath)?.dataObject
          ?? dataObject
      }
      result = await this.readProjectSource(spaceId, actorId, tab.mountId, tab.relativePath, dataObject)
    } catch (error) {
      const latest = this.projectState(scope), buffer = latest.tabs[key]
      if (buffer !== undefined) this.publishProject(scope, { ...latest, tabs: { ...latest.tabs,
        [key]: { ...buffer, saving: false, error: error instanceof Error ? error.message : String(error) } } })
      return
    }
    const latest = this.projectState(scope), buffer = latest.tabs[key]
    if (buffer === undefined) return
    let updated: ProjectTab
    if (!result.ok) updated = { ...buffer, saving: false, error: result.error.message }
    else if (buffer.editVersion !== tab.editVersion) {
      // The newer input was written against the loaded revision, so its digest and any conflict stay.
      updated = { ...buffer, saving: false,
        draft: buffer.draft ?? (buffer.body.kind === 'text' ? buffer.body.text : null) }
    } else {
      updated = { ...buffer, body: result.value.body, digest: result.value.digest, relativePath: result.value.relativePath,
        ...(result.dataObject === undefined ? {} : { dataObject: result.dataObject }),
        writable: result.value.writable, desktopAvailable: result.value.desktopAvailable, draft: null,
        reset: buffer.reset + 1, saving: false, error: null, saveFailure: null }
    }
    this.publishProject(scope, { ...latest, tabs: { ...latest.tabs, [key]: updated } })
  }

  /**
   * Close a clean buffer or request a save/discard decision for an unsaved one.
   * @param key - source tab.
   */
  closeProjectFile(key: string): void {
    const scope = projectScope(this.host.screen().spaceId, this.host.screen().actorId), state = this.projectState(scope)
    const tab = state.tabs[key]
    if (tab === undefined) return
    if (tab.draft !== null || tab.saving) {
      this.publishProject(scope, { ...state, closeRequest: { key } })
      return
    }
    this.removeProjectTab(scope, key)
  }

  private removeProjectTab(scope: string, key: string): void {
    const state = this.projectState(scope), split = state.split
    const tabs = Object.fromEntries(Object.entries(state.tabs).filter(([entryKey]) => entryKey !== key))
    this.publishProject(scope, { ...state, tabs, closeRequest: state.closeRequest?.key === key ? null : state.closeRequest,
      selected: state.selected === key ? paneFallback(state, split?.focus ?? 'start', key) : state.selected,
      ...(split == null ? {} : { split: { ...split, endKeys: split.endKeys.filter(item => item !== key),
        other: split.other === key ? paneFallback(state, split.focus === 'end' ? 'start' : 'end', key) : split.other } }) })
  }

  /** Cancel the active file-close decision without changing its buffer or pending save. */
  cancelProjectClose(): void {
    const scope = projectScope(this.host.screen().spaceId, this.host.screen().actorId)
    this.publishProject(scope, { ...this.projectState(scope), closeRequest: null })
  }

  /**
   * Apply an explicit close decision to its captured file, never to a newly selected tab.
   * @param decision - save the buffer or discard it without writing the source.
   * @returns whether the requested file closed; failures and newer edits keep it open.
   */
  async confirmProjectClose(decision: 'save' | 'discard'): Promise<boolean> {
    const scope = projectScope(this.host.screen().spaceId, this.host.screen().actorId), request = this.projectState(scope).closeRequest
    if (request === null) return false
    const tab = this.projectState(scope).tabs[request.key]
    if (tab === undefined || tab.saving) return false
    if (decision === 'save' && !await this.saveProjectFile(request.key)) return false
    const latest = this.projectState(scope)
    if (latest.closeRequest !== request || latest.tabs[request.key]?.saving
      || (decision === 'save' && latest.tabs[request.key]?.draft !== null)) return false
    this.removeProjectTab(scope, request.key)
    return true
  }

  /**
   * Find unsaved file text in a screen.
   * @param screen - screen to inspect, current or retained for an inactive person.
   * @returns whether any retained project tab holds unsaved text.
   */
  static hasUnsavedTabs(screen: Pick<SpaceScreen, 'projectWorkspaces'>): boolean {
    return Object.values(screen.projectWorkspaces ?? {}).some(project => Object.values(project.tabs).some(tab => tab.draft !== null))
  }
}
