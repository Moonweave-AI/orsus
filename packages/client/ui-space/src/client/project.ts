/** Durable links and transient, scope-owned project editor state. */
import type { SpaceBodyValue } from '@moonweaveai/cantilune-api-space-controller/types'
import type { DataObject, DataVersion } from '@moonweaveai/cantilune-data-tree/types'

/** A direct child returned by the authorized directory reader. */
export interface ProjectEntry {
  /** Stable source metadata, when listed through the Data Tree. */
  readonly dataObject?: DataObject
  readonly name: string
  readonly relativePath: string
  readonly kind: 'file' | 'directory' | 'other'
  readonly byteSize: number | null
  readonly mediaType: string | null
}
/** One retained source buffer; the digest belongs to the loaded disk contents. */
export interface ProjectTab {
  /** Stable source identity and version captured independently from the unsaved buffer. */
  readonly dataObject?: DataObject
  /** Bounded saved-version history; metadata-only entries have no restore bytes. */
  readonly dataHistory?: readonly DataVersion[]
  readonly dataHistoryPartial?: boolean
  readonly dataHistoryLoading?: boolean
  readonly dataHistoryError?: string | null
  readonly checkpoint?: { readonly coverage: 'complete' | 'partial'; readonly recoverability: 'complete' | 'partial' | 'metadata-only' }
  readonly mountId: string | null
  readonly relativePath: string
  readonly body: SpaceBodyValue
  readonly digest: string
  readonly writable: boolean
  /** Capability reported by the serving Host when this source was read. */
  readonly desktopAvailable?: boolean
  readonly reset: number
  readonly editVersion: number
  readonly draft: string | null
  readonly saving: boolean
  readonly error: string | null
  /** Classified reason of the last failed save; absent when `error` comes from another operation. */
  readonly saveFailure?: ProjectSaveFailure | null
  /** Editing limit in bytes stated by the latest save refusal. */
  readonly saveLimit?: number | undefined
  /** View chosen for this file; absent uses the default for its type. */
  readonly mode?: ProjectViewMode
}
/**
 * Why a save did not complete. `unconfirmed` means no Host answer arrived, so the file may or may not
 * have been written; every value retains the draft.
 */
export type ProjectSaveFailure = 'conflict' | 'forbidden' | 'invalid-path' | 'repository-metadata' | 'not-saved' | 'too-large' | 'not-text' | 'unconfirmed' | 'failed'
/** How an open file is displayed. */
export type ProjectViewMode = 'edit' | 'preview' | 'live'
/** One of the two editor panes. */
export type ProjectPaneId = 'start' | 'end'
/** Side-by-side panes. Each open file belongs to exactly one pane. */
export interface ProjectSplit {
  /** Files of the end pane, in tab order; every other open file belongs to the start pane. */
  readonly endKeys: readonly string[]
  /** Pane that receives opened files and owns `selected`. */
  readonly focus: ProjectPaneId
  /** Selected file of the pane without focus. */
  readonly other: string | null
}
/** One pane with its own tab bar. */
export interface ProjectPane {
  readonly id: ProjectPaneId
  readonly keys: readonly string[]
  readonly selected: string | null
  readonly focused: boolean
}
/**
 * Read the panes of a workbench; one pane while it is not split.
 * @param state - retained workbench state.
 * @returns the panes in display order.
 */
export function projectPanes(state: Pick<ProjectWorkbenchState, 'tabs' | 'selected' | 'split'>): readonly ProjectPane[] {
  const keys = Object.keys(state.tabs), split = state.split
  if (split == null) return [{ id: 'start', keys, selected: state.selected, focused: true }]
  const end = split.endKeys.filter(key => state.tabs[key] !== undefined)
  const pane = (id: ProjectPaneId, paneKeys: readonly string[]): ProjectPane => ({ id, keys: paneKeys,
    selected: split.focus === id ? state.selected : split.other, focused: split.focus === id })
  return [pane('start', keys.filter(key => !end.includes(key))), pane('end', end)]
}

/** One independently loaded directory; a failed refresh retains its last listing. */
export interface ProjectDirectoryState {
  readonly entries: readonly ProjectEntry[]
  readonly truncated: boolean
  readonly loading: boolean
  readonly error: string | null
  readonly expanded: boolean
}
/** Directory and open buffers owned by one space and actor. */
export interface ProjectWorkbenchState {
  readonly closeRequest: { readonly key: string } | null
  readonly directories: Readonly<Record<string, ProjectDirectoryState>>
  readonly mountId: string | null
  readonly relativePath: string
  readonly entries: readonly ProjectEntry[]
  readonly truncated: boolean
  readonly loading: boolean
  readonly error: string | null
  /** Selected file of the focused pane. */
  readonly selected: string | null
  /** Second pane; absent or null shows one pane. */
  readonly split?: ProjectSplit | null
  readonly tabs: Readonly<Record<string, ProjectTab>>
}
/**
 * Separate retained buffers by workspace and acting person.
 * @param spaceId - space identity.
 * @param actorId - current reader.
 * @returns isolated state key.
 */
export function projectScope(spaceId: string | null, actorId: string | null): string {
  return JSON.stringify([spaceId, actorId ?? 'owner'])
}
/**
 * Identify an open source independently of its display name.
 * @param mountId - mount identity.
 * @param path - relative source path.
 * @returns tab identity.
 */
export function projectTabKey(mountId: string | null, path: string): string { return JSON.stringify([mountId, path]) }
/**
 * Encode a project reference without storing a local absolute path.
 * @param spaceId - owning space.
 * @param mountId - mount identity.
 * @param path - optional source.
 * @param kind - explicit file or directory; omitted for legacy references.
 * @returns portable internal reference.
 */
export function projectLink(spaceId: string, mountId: string | null, path = '', kind?: 'file' | 'directory'): string {
  return `#cantilune-project=${new URLSearchParams({ space: spaceId, mount: mountId ?? '', path, ...(kind === undefined ? {} : { kind }) })}`
}
/**
 * Read a project reference from a relative or resolved document link.
 * @param value - clicked link.
 * @returns a decoded reference, or null for a different/invalid address.
 */
export function parseProjectLink(value: string): { spaceId: string; mountId: string | null; path: string; kind?: 'file' | 'directory' } | null {
  const prefix = '#cantilune-project='
  const hash = value.startsWith('#') ? value : (() => {
    try { return new URL(value).hash } catch (error) { void error; return '' }
  })()
  if (!hash.startsWith(prefix)) return null
  const params = new URLSearchParams(hash.slice(prefix.length)), spaceId = params.get('space')
  const kind = params.get('kind')
  if (kind !== null && kind !== 'file' && kind !== 'directory') return null
  return !spaceId ? null : { spaceId, mountId: params.get('mount') || null, path: params.get('path') ?? '', ...(kind === null ? {} : { kind }) }
}

/** A linked-project file or directory that moved; every open buffer under it follows. */
export interface ProjectMove {
  readonly mountId: string | null
  readonly from: string
  readonly to: string
}

/** Path after a move, or null when the path is outside the moved entry. */
function movedPath(path: string, move: ProjectMove): string | null {
  if (path === move.from) return move.to
  return path.startsWith(`${move.from}/`) ? `${move.to}${path.slice(move.from.length)}` : null
}

/**
 * Rewrite open files, panes, selection and loaded listings of one workbench after a rename or move. Tab order, drafts and
 * pane membership are kept; listings of the moved directory are dropped because their entries carry the old paths.
 * @param state - retained workbench state of one Space and reader.
 * @param move - the entry that moved, in one linked project.
 * @returns the rewritten state, or the same object when nothing in it referred to the entry.
 */
export function followProjectMove(state: ProjectWorkbenchState, move: ProjectMove): ProjectWorkbenchState {
  const rekey = (key: string): string => {
    const [mountId, path] = JSON.parse(key) as [string | null, string]
    const next = mountId === move.mountId ? movedPath(path, move) : null
    return next === null ? key : projectTabKey(mountId, next)
  }
  const tabs = Object.fromEntries(Object.entries(state.tabs).map(([key, tab]) => {
    const next = tab.mountId === move.mountId ? movedPath(tab.relativePath, move) : null
    return [rekey(key), next === null ? tab : { ...tab, relativePath: next }]
  }))
  const directories = Object.fromEntries(Object.entries(state.directories).filter(([key]) => rekey(key) === key))
  const split = state.split == null ? state.split
    : { ...state.split, endKeys: state.split.endKeys.map(rekey), other: state.split.other === null ? null : rekey(state.split.other) }
  const selected = state.selected === null ? null : rekey(state.selected)
  const closeRequest = state.closeRequest === null ? null : { key: rekey(state.closeRequest.key) }
  const changed = Object.keys(tabs).some(key => state.tabs[key] === undefined)
    || Object.keys(directories).length !== Object.keys(state.directories).length || selected !== state.selected
  return changed ? { ...state, tabs, directories, selected, closeRequest, ...(split === undefined ? {} : { split }) } : state
}

/**
 * Encode bytes for an upload request.
 * @param bytes - complete file content.
 * @returns standard base64 text.
 */
export function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  // Chunks keep each call within the engine's argument limit.
  for (let offset = 0; offset < bytes.length; offset += 0x8000) binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000))
  return btoa(binary)
}
