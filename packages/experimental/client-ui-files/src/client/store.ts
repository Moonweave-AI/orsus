/* oxlint-disable @stylistic/max-len, typescript/no-non-null-assertion -- Markup and handlers ported from the design lab stay single-expression lines; each assertion follows a lookup in the same expression. */
/** Editor state of the Files page: drafts, dialogs, the workbench of tabs and groups, and the async file actions. */

import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react'
import { lab } from '@moonweaveai/orsus-client-ui-primitives'
import type { StoreResult, WorkspaceState } from '@moonweaveai/orsus-experimental-client-workspace-store/client'
import type { Binding } from '@moonweaveai/orsus-experimental-workspace-domain/types'
import { copyName, type FNode } from './data.ts'
import { currentSpaceId, pushToast, reasonText, runtime, type MountedLocalFolder } from './runtime.tsx'

/**
 * Resolve a human-readable display name for an agent id from the loaded `person` view, falling back to a capitalized name.
 * @param id - agent identifier such as `'scout'` or `'atlas'`.
 * @returns display name such as `'Scout'` or `'Atlas'`.
 */
export function agentDisplayName(id: string): string {
  const kinds = runtime().ws.getSnapshot().kinds as Readonly<Record<string, { readonly items: readonly { readonly id: string; readonly name?: string }[] } | undefined>>
  const person = kinds['person']?.items.find(item => item.id === id)
  if (person?.name !== undefined && person.name !== '') return person.name
  const stripped = id.startsWith('agent-') ? id.slice('agent-'.length) : id
  return stripped.length > 0 ? stripped[0]!.toUpperCase() + stripped.slice(1) : id
}

/** Inline edit in the explorer: rename a node, or create a new file or folder under `parent`. */
export type TreeEdit = { kind: 'rename'; id: string } | { kind: 'new'; type: 'file' | 'folder'; parent: string | null } | null
/** Editor state that is not a shared entity: drafts, dialogs, agent write progress, role and connection. */
export interface FsLocal {
  /** Unsaved text per file id; a file is dirty while its draft differs from its body. */
  drafts: Record<string, string>
  /** Body of each file when its draft started; a different current body means someone else wrote the file since (the ordinary conflict path). */
  bases: Record<string, string>
  /** A session agent that is writing this file right now. */
  agent: { file: string; name: string; id: string } | null
  dlg: { kind: 'delete' | 'move' | 'trash'; id: string } | { kind: 'create'; type: 'file' | 'folder'; parent: string | null } | null
  edit: TreeEdit
  /** Currently focused or selected node id in the explorer tree. */
  selected: string | null
  /** `viewer` can read but not change files. */
  role: 'owner' | 'viewer'
  /** Body of the file before an agent started writing it, for Undo in the review bar. */
  base: Record<string, string>
  /** Last finished agent write per file, shown as a review bar. */
  review: { file: string; name: string; id: string; lines: number } | null
  /** True when the Host reported `file.no-directory` for the active Space. */
  noDirectory: boolean
  /** Metadata of the Space's currently mounted local folder, when known. */
  mountedFolder: MountedLocalFolder | null
  /** Pending entity-surface navigation target consumed when the Files workbench mounts. */
  pendingOpen: { readonly kind: 'file' | 'folder'; readonly id: string; readonly seq: number } | null
}
/** Local editor state plus the live files and the conflict view derived from them. */
export interface FsState extends FsLocal {
  fs: FNode[]
  /** `true` while the change stream is not live; edits stay as drafts. */
  offline: boolean
  /** Newer body on disk per file with a draft whose base is stale. */
  disk: Record<string, string>
  /** Who wrote that newer body, when it was an agent. */
  diskBy: Record<string, { id: string; name: string }>
  /** Files whose text is read and cached. */
  loaded: ReadonlySet<string>
}

const INITIAL: FsLocal = { drafts: {}, bases: {}, agent: null, dlg: null, edit: null, selected: null, role: 'owner', base: {}, review: null, noDirectory: false, mountedFolder: null, pendingOpen: null }
let st: FsLocal = INITIAL
let openSeq = 0
const subs = new Set<() => void>()
const subscribe = (listener: () => void): (() => void) => { subs.add(listener); return () => { subs.delete(listener) } }

/**
 * Subscribe to local Files state and cached body updates.
 * @param listener - callback invoked on local or cached body changes.
 * @returns unsubscribe function.
 */
export const subscribeFs = (listener: () => void): (() => void) => subscribe(listener)

/**
 * Queue opening a file or folder in the Files workbench and focus it in the tree.
 * @param kind - whether the target is a file or folder.
 * @param id - entity id to open.
 */
export function requestOpenEntity(kind: 'file' | 'folder', id: string): void {
  setFsState({ selected: id, pendingOpen: { kind, id, seq: ++openSeq } })
}

/**
 * Change the local editor state.
 * @param patch - fields to replace, or a function of the current state returning them.
 */
export const setFsState = (patch: Partial<FsLocal> | ((s: FsLocal) => Partial<FsLocal>)): void => {
  st = { ...st, ...(typeof patch === 'function' ? patch(st) : patch) }
  subs.forEach((listener) => { listener() })
}

/** Reset the editor state when the plugin unmounts. */
export function resetFsState(): void {
  st = INITIAL
  bodies = new Map()
  asked.clear()
  bodyVersion++
  subs.forEach((listener) => { listener() })
}

/* ---------- file bodies: the list carries none, a `get` returns the text ---------- */
interface Cached { rev: number; text: string | undefined }
let bodies = new Map<string, Cached>()
let bodyVersion = 0
const asked = new Map<string, number>()

/**
 * Return cached text body of a file when already fetched.
 * @param id - file entity id.
 * @returns cached text body or undefined.
 */
export const cachedBodyOf = (id: string): string | undefined => bodies.get(id)?.text

/**
 * Read the text of a file into the cache when the cached revision is older than `rev`.
 * @param id - file id.
 * @param rev - revision the list shows.
 */
export function ensureBody(id: string, rev: number): void {
  if ((bodies.get(id)?.rev ?? 0) >= rev || (asked.get(id) ?? 0) >= rev) return
  asked.set(id, rev)
  const rt = runtime()
  void rt.readBody(id).then((text) => {
    bodies = new Map(bodies).set(id, { rev, text })
    bodyVersion++
    subs.forEach((listener) => { listener() })
  })
}

const live = (): FNode[] => runtime().ws.all('file').filter(f => !f.trashed)
const withBodies = (list: readonly FNode[]): FNode[] => list.map((f) => { const b = bodies.get(f.id); return b?.text === undefined ? f : { ...f, body: b.text } })

const view = (local: FsLocal, list: readonly FNode[], link: WorkspaceState['link']): FsState => {
  const fs = withBodies(list.filter(f => !f.trashed))
  const disk: Record<string, string> = {}
  const diskBy: Record<string, { id: string; name: string }> = {}
  fs.forEach((f) => {
    if (local.drafts[f.id] !== undefined && local.bases[f.id] !== undefined && local.bases[f.id] !== (f.body ?? '')) {
      disk[f.id] = f.body ?? ''
      if (f.by) diskBy[f.id] = { id: f.by, name: f.by }
    }
  })
  return { ...local, noDirectory: fs.length === 0 && local.noDirectory, fs, disk, diskBy, offline: link !== 'live', loaded: new Set(fs.filter(f => bodies.has(f.id)).map(f => f.id)) }
}

/**
 * Non-hook snapshot of the live files and editor state.
 * @returns current combined file and editor state.
 */
export const getFs = (): FsState => view(st, runtime().ws.all('file'), runtime().ws.getSnapshot().link)

/**
 * Live files plus editor state; re-renders when either changes. Bodies of files that have a draft or an open tab load on demand.
 * @param wanted - ids of files whose text the page shows.
 * @returns the combined state.
 */
export function useFs(wanted: readonly string[] = []): FsState {
  const rt = runtime()
  const local = useSyncExternalStore(subscribe, () => st)
  const files = useSyncExternalStore(useCallback((l: () => void) => rt.ws.subscribe(l), [rt]), () => rt.ws.view('file'))
  const link = useSyncExternalStore(useCallback((l: () => void) => rt.ws.subscribe(l), [rt]), () => rt.ws.getSnapshot().link)
  const version = useSyncExternalStore(subscribe, () => bodyVersion)
  const key = wanted.join('\n')
  useEffect(() => { for (const id of wanted) { const f = files.byId.get(id); if (f !== undefined && f.kind !== 'folder' && f.kind !== 'image') ensureBody(id, f.rev) } }, [key, files])
  return useMemo(() => view(local, files.items as FNode[], link), [local, files, link, version])
}

/**
 * Whether a file has unsaved edits.
 * @param s - editor state.
 * @param id - file id.
 * @returns true while the draft differs from the body.
 */
export const isDirty = (s: FsState, id: string): boolean => s.drafts[id] !== undefined && s.drafts[id] !== s.fs.find(f => f.id === id)?.body
/**
 * Text the editor shows: the draft, else the body.
 * @param s - editor state.
 * @param id - file id.
 * @returns the text.
 */
export const textOf = (s: FsState, id: string): string => s.drafts[id] ?? s.fs.find(f => f.id === id)?.body ?? ''

/* ---------- file actions: every call is one workspace action ---------- */
type Result = StoreResult
/** Remembers the undo handle of the latest delete for the toast action. */
let lastDelete: { undo(): Promise<unknown> } | null = null

/** Shows a refusal, an Inbox hand-off or an invalid-input reason for a failed result; returns the result for chaining. */
function report<T extends Result>(r: T): T {
  if (r.ok) return r
  const t = runtime().t
  if (r.status === 'pending') pushToast({ v: 'info', title: t('sentToTheInboxFor') })
  else if (r.status === 'unavailable') pushToast({ v: 'error', title: t('theFileServiceDidNot') })
  else if (r.status !== 'in-use') {
    if (r.reason.key === 'file.no-directory') setFsState({ noDirectory: true })
    pushToast({ v: 'warning', title: reasonText(r.reason) })
  }
  return r
}

/**
 * Create an empty file or folder under `parent`.
 * @param type - `file` or `folder`.
 * @param name - new name.
 * @param parent - parent folder id, or null for the root.
 * @param body - initial text of a file.
 * @returns the new id, or null when the Host refused.
 */
export async function createNode(type: 'file' | 'folder', name: string, parent: string | null, body?: string): Promise<string | null> {
  const r = report(await runtime().ws.act('createFile', { name, parent, folder: type === 'folder', ...body === undefined ? {} : { body } }))
  return r.ok ? (r.value as { id: string }).id : null
}
/**
 * Rename a file or folder.
 * @param id - entity id.
 * @param name - new name.
 * @returns the action result.
 */
export const renameNode = async (id: string, name: string): Promise<Result> => report(await runtime().ws.act('renameFile', { id, name }))
/**
 * Move a file or folder.
 * @param id - entity id.
 * @param to - destination folder id, or null for the root.
 * @returns the action result.
 */
export const moveNode = async (id: string, to: string | null): Promise<Result> => report(await runtime().ws.act('moveFile', { id, parent: to }))
/**
 * Move a file or folder to the trash. With `force` the open tabs of any member on it close ("Stop and delete").
 * @param id - entity id.
 * @param force - run although bindings exist.
 * @returns the action result; `in-use` lists the bindings.
 */
export async function deleteNode(id: string, force?: boolean): Promise<Result> {
  const r = await runtime().ws.act('deleteFile', { id }, force === undefined ? {} : { force })
  if (r.ok && r.undo) lastDelete = r.undo
  return report(r)
}
/** Undo of the latest delete: restores the files from trash. */
export function undoDelete(): void {
  const handle = lastDelete
  lastDelete = null
  void handle?.undo()
}
/**
 * Restore a trashed file or folder.
 * @param id - entity id of the trashed subtree root.
 * @returns the action result.
 */
export const restoreNode = async (id: string): Promise<Result> => report(await runtime().ws.act('restoreFile', { id }))
/**
 * Delete a trashed subtree for good; asks an approver first.
 * @param id - entity id of the trashed subtree root.
 * @returns the action result.
 */
export const purgeNode = async (id: string): Promise<Result> => report(await runtime().ws.act('purgeFile', { id }))
/**
 * Write a file's text.
 * @param id - entity id.
 * @param body - new text.
 * @returns the action result.
 */
export const writeNode = async (id: string, body: string): Promise<Result> => report(await runtime().ws.act('writeFile', { id, body }))
/**
 * Open a tab for a file in the member's shared tab list.
 * @param fileId - file id.
 */
export const openStoreTab = async (fileId: string): Promise<void> => { await runtime().ws.act('openTab', { fileId }) }
/**
 * Close a tab of the member's shared tab list.
 * @param fileId - file id.
 */
export const closeStoreTab = async (fileId: string): Promise<void> => { await runtime().ws.act('closeTab', { fileId }) }
/**
 * Dismiss a notice.
 * @param id - notice id.
 */
export const dismissNotice = async (id: string): Promise<void> => { await runtime().ws.act('dismissNotice', { id }) }

/** Binding rows of a refused delete, as the dialog lists them. */
export type DeleteBindings = readonly Binding[]

/**
 * Name problems for a rename, create or move: empty, invalid characters, too long, or another node in the same folder already has it.
 * @param fs - flat list of file nodes.
 * @param parent - parent folder id, or null for the root.
 * @param name - candidate node name.
 * @param self - optional id of the node being renamed so it does not collide with itself.
 * @returns validation error key, or null when valid.
 */
export function nameProblem(fs: FNode[], parent: string | null, name: string, self?: string): 'empty' | 'invalid' | 'long' | 'dup' | null {
  const v = name.trim()
  if (!v) return 'empty'
  if (/[\\/:*?"<>|]/.test(v) || v === '.' || v === '..') return 'invalid'
  if (v.length > 120) return 'long'
  return fs.some(f => f.parent === parent && f.id !== self && f.name.toLowerCase() === v.toLowerCase()) ? 'dup' : null
}
/**
 * Next free name in a folder: "a copy.md", "a copy 2.md".
 * @param fs - flat list of file nodes.
 * @param parent - parent folder id, or null for the root.
 * @param name - original node name.
 * @returns unused copy name in `parent`.
 */
export function freeCopyName(fs: FNode[], parent: string | null, name: string): string {
  return copyName(name, candidate => nameProblem(fs, parent, candidate) !== null)
}
/**
 * Duplicate a file or folder with its children next to the original.
 * @param id - entity id.
 * @returns the new root id, or null when the source is gone or a copy failed.
 */
export async function duplicateNode(id: string): Promise<string | null> {
  const fs = live()
  const src = fs.find(f => f.id === id)
  if (!src) return null
  const rt = runtime()
  const bodyOf = async (n: FNode): Promise<string | undefined> => (n.kind === 'folder' || n.kind === 'image' ? undefined : (bodies.get(n.id)?.text ?? await rt.readBody(n.id)))
  const copy = async (n: FNode, parent: string | null, name: string): Promise<string | null> => {
    const nid = await createNode(n.kind === 'folder' ? 'folder' : 'file', name, parent, await bodyOf(n))
    if (!nid) return null
    for (const c of fs.filter(x => x.parent === n.id)) await copy(c, nid, c.name)
    return nid
  }
  return copy(src, src.parent, freeCopyName(fs, src.parent, src.name))
}
/**
 * Records a draft; the base is the body at the first keystroke so a later write by someone else shows as a conflict.
 * @param id - file id.
 * @param text - draft contents.
 */
export function setDraft(id: string, text: string): void {
  setFsState(s => ({ drafts: { ...s.drafts, [id]: text }, bases: s.bases[id] !== undefined ? s.bases : { ...s.bases, [id]: live().find(f => f.id === id)?.body ?? bodies.get(id)?.text ?? '' } }))
}
/**
 * Drop a draft.
 * @param id - file id.
 */
export function discardDraft(id: string): void { setFsState((s) => { const { [id]: _d, ...r } = s.drafts; const { [id]: _b, ...b } = s.bases; return { drafts: r, bases: b } }) }
/**
 * Accepts the other writer's version as the base: the conflict ends and a later save overwrites it.
 * @param id - file id.
 */
export function keepMine(id: string): void { setFsState(s => ({ bases: { ...s.bases, [id]: bodies.get(id)?.text ?? '' } })) }
/**
 * Write the draft; the draft stays when the Host refuses.
 * @param id - file id.
 * @returns true when the write was applied.
 */
export async function saveFile(id: string): Promise<boolean> {
  const body = st.drafts[id]
  if (body == null) return false
  const ok = (await writeNode(id, body)).ok
  if (ok) discardDraft(id)
  return ok
}
/**
 * Drops the draft and shows the current body.
 * @param id - file id.
 */
export function reloadFromDisk(id: string): void { discardDraft(id) }

/* ---------- workbench (tabs and groups, remembered per workspace) ---------- */
/** Kind of workbench tab: source file, live preview, or directory listing. */
export type TabKind = 'file' | 'pv' | 'dir'
/** `file`: source editor, `pv`: live preview of a Markdown or HTML file, `dir`: folder view (`ref` is the folder id, '' = root). `tmp` marks a preview (italic) tab that the next single click replaces. */
export interface Tab { key: string; kind: TabKind; ref: string; tmp?: boolean | undefined }
/** One editor pane group holding ordered tabs, its active tab key, and layout weight. */
export interface Group { id: string; tabs: Tab[]; active: string | null; w: number }
/** Workbench layout state: open groups, focused group id, recent file ids, and group counter. */
export interface WB { groups: Group[]; focus: string; recent: string[]; n: number }
/** Workbench of a member who has opened nothing. */
export const EMPTY_WB: WB = { groups: [], focus: '', recent: [], n: 1 }
/** Maximum number of side-by-side editor groups. */
export const MAX_GROUPS = 3
/**
 * Build a tab descriptor with its canonical key.
 * @param kind - tab kind.
 * @param ref - file or folder id (empty string for root).
 * @returns tab descriptor.
 */
export const tabOf = (kind: TabKind, ref: string): Tab => ({ key: `${kind === 'file' ? 'f' : kind === 'pv' ? 'p' : 'd'}:${ref || 'root'}`, kind, ref })

const gOf = (wb: WB, gid?: string) => wb.groups.find(g => g.id === gid) ?? wb.groups.find(g => g.id === wb.focus) ?? wb.groups[0]
const withGroup = (wb: WB, g: Group): WB => ({ ...wb, groups: wb.groups.map(x => (x.id === g.id ? g : x)) })
const touch = (recent: string[], tab: Tab) => (tab.kind === 'file' ? [tab.ref, ...recent.filter(r => r !== tab.ref)].slice(0, 12) : recent)
const newGroup = (wb: WB): [Group, number] => [{ id: `g${wb.n}`, tabs: [], active: null, w: 1 }, wb.n + 1]

const isTabDirty = (tab: Tab): boolean => {
  if (tab.kind !== 'file') return false
  const draft = st.drafts[tab.ref]
  if (draft === undefined) return false
  const cached = bodies.get(tab.ref)?.text
  if (cached !== undefined) return draft !== cached
  return st.bases[tab.ref] === undefined || draft !== st.bases[tab.ref]
}

/**
 * Opens a tab in a group (default: the focused group). A tmp tab replaces the group's clean tmp tab, pinning any dirty tmp tab instead of overwriting unsaved edits; opening a non-tmp tab pins an existing one.
 * @param wb - current workbench state.
 * @param tab - tab to open.
 * @param gid - optional target group id.
 * @returns updated workbench state.
 */
export function openTab(wb: WB, tab: Tab, gid?: string): WB {
  let w = wb; let g = gOf(w, gid)
  if (!g) { const [ng, n] = newGroup(w); w = { ...w, groups: [ng], focus: ng.id, n }; g = ng }
  const ex = g.tabs.find(x => x.key === tab.key)
  let tabs: Tab[]
  if (ex) {
    tabs = g.tabs.map(x => (x.key === tab.key ? { ...x, tmp: x.tmp && tab.tmp } : x))
  } else if (tab.tmp) {
    const cleanIdx = g.tabs.findIndex(x => x.tmp && !isTabDirty(x))
    const base = g.tabs.map(x => (x.tmp && isTabDirty(x) ? { ...x, tmp: false } : x))
    if (cleanIdx >= 0) tabs = base.map((x, idx) => (idx === cleanIdx ? tab : x))
    else { const i = base.findIndex(x => x.key === g.active); tabs = [...base.slice(0, i + 1), tab, ...base.slice(i + 1)] }
  } else {
    const i = g.tabs.findIndex(x => x.key === g.active)
    tabs = [...g.tabs.slice(0, i + 1), tab, ...g.tabs.slice(i + 1)]
  }
  const next = withGroup(w, { ...g, tabs, active: tab.key })
  return { ...next, focus: g.id, recent: touch(next.recent, tab) }
}
/**
 * Pin a preview tab so subsequent single clicks do not replace it.
 * @param wb - current workbench state.
 * @param gid - group id.
 * @param key - tab key to pin.
 * @returns updated workbench state.
 */
export const pinTab = (wb: WB, gid: string, key: string): WB => { const g = gOf(wb, gid); return g ? withGroup(wb, { ...g, tabs: g.tabs.map(t => (t.key === key ? { ...t, tmp: false } : t)) }) : wb }
/**
 * Activate a tab and focus its group.
 * @param wb - current workbench state.
 * @param gid - group id.
 * @param key - tab key to activate.
 * @returns updated workbench state.
 */
export const activate = (wb: WB, gid: string, key: string): WB => { const g = gOf(wb, gid); return g ? { ...withGroup(wb, { ...g, active: key }), focus: g.id } : wb }
/**
 * Focus an editor group.
 * @param wb - current workbench state.
 * @param gid - group id to focus.
 * @returns updated workbench state.
 */
export const focusGroup = (wb: WB, gid: string): WB => (wb.focus === gid ? wb : { ...wb, focus: gid })

/**
 * Removes tabs; the neighbor becomes active and an emptied group disappears (the last group too: the watermark returns).
 * @param wb - current workbench state.
 * @param gid - group id.
 * @param keys - tab keys to close.
 * @returns updated workbench state.
 */
export function closeTabs(wb: WB, gid: string, keys: string[]): WB {
  const g = gOf(wb, gid); if (!g) return wb
  const idx = g.tabs.findIndex(t => t.key === g.active)
  const tabs = g.tabs.filter(t => !keys.includes(t.key))
  if (!tabs.length) {
    const groups = wb.groups.filter(x => x.id !== g.id); const i = wb.groups.findIndex(x => x.id === g.id)
    return { ...wb, groups, focus: wb.focus === g.id ? (groups[Math.min(i, groups.length - 1)]?.id ?? '') : wb.focus }
  }
  const active = keys.includes(g.active ?? '') ? tabs[Math.min(idx, tabs.length - 1)]!.key : g.active
  return withGroup(wb, { ...g, tabs, active })
}
/**
 * Opens `tab` in a new group right of `gid`; with all groups used, in the next group (none when `gid` is the last of three).
 * @param wb - current workbench state.
 * @param gid - source group id.
 * @param tab - tab to open on the right.
 * @returns updated workbench state.
 */
export function openRight(wb: WB, gid: string, tab: Tab): WB {
  const i = wb.groups.findIndex(x => x.id === gid); if (i < 0) return wb; const t = { ...tab, tmp: false }
  if (wb.groups.length < MAX_GROUPS) { const [ng, n] = newGroup(wb); const groups = [...wb.groups]; groups.splice(i + 1, 0, ng); return openTab({ ...wb, groups, n }, t, ng.id) }
  const nx = wb.groups[i + 1]; return nx ? openTab(wb, t, nx.id) : wb
}
/**
 * Split right: copies the tab into the group on the right.
 * @param wb - current workbench state.
 * @param gid - source group id.
 * @param key - tab key to copy right.
 * @returns updated workbench state.
 */
export function splitRight(wb: WB, gid: string, key: string): WB { const tab = gOf(wb, gid)?.tabs.find(t => t.key === key); return tab ? openRight(wb, gid, tab) : wb }
/**
 * Opens the live preview of a source file in the next group (VS Code "open preview to the side").
 * @param wb - current workbench state.
 * @param gid - source group id.
 * @param id - file id to preview.
 * @returns updated workbench state.
 */
export function previewSide(wb: WB, gid: string, id: string): WB {
  const i = wb.groups.findIndex(x => x.id === gid); const t = { ...tabOf('pv', id) }
  if (wb.groups[i + 1]) return openTab(wb, t, wb.groups[i + 1]!.id)
  if (wb.groups.length < MAX_GROUPS) { const [ng, n] = newGroup(wb); const groups = [...wb.groups]; groups.splice(i + 1, 0, ng); return openTab({ ...wb, groups, n }, t, ng.id) }
  return openTab(wb, t, wb.groups[i - 1]!.id)
}
/**
 * Moves a tab to another group, or to a new group right of the target when `split` (only below the group limit).
 * @param wb - current workbench state.
 * @param from - source group id.
 * @param key - tab key to move.
 * @param to - target group id.
 * @param split - when true, open a new group to the right of `to`.
 * @returns updated workbench state.
 */
export function moveTab(wb: WB, from: string, key: string, to: string, split?: boolean): WB {
  const src = gOf(wb, from); const tab = src?.tabs.find(t => t.key === key); if (!src || !tab) return wb
  const moved = { ...tab, tmp: false }
  if (split && wb.groups.length < MAX_GROUPS) {
    const [ng, n] = newGroup(wb); const groups = [...wb.groups]; groups.splice(wb.groups.findIndex(x => x.id === to) + 1, 0, ng)
    return closeTabs(openTab({ ...wb, groups, n }, moved, ng.id), from, from === ng.id ? [] : [key])
  }
  if (from === to) return wb
  return closeTabs(openTab(wb, moved, to), from, [key])
}
/**
 * Reorder a tab within the same editor group so `fromKey` moves to the slot of `toKey`.
 * @param wb - current workbench state.
 * @param gid - group id containing both tabs.
 * @param fromKey - dragged tab key.
 * @param toKey - target tab key.
 * @returns updated workbench state.
 */
export function reorderTab(wb: WB, gid: string, fromKey: string, toKey: string): WB {
  if (fromKey === toKey) return wb
  const g = gOf(wb, gid)
  if (!g) return wb
  const fromIdx = g.tabs.findIndex(t => t.key === fromKey)
  const toIdx = g.tabs.findIndex(t => t.key === toKey)
  if (fromIdx < 0 || toIdx < 0) return wb
  const tabs = [...g.tabs]
  const [moved] = tabs.splice(fromIdx, 1)
  tabs.splice(toIdx, 0, moved!)
  return withGroup(wb, { ...g, tabs })
}
/**
 * Moves the sash between group `i` and `i + 1` by `dw` of the total weight.
 * @param wb - current workbench state.
 * @param i - left group index.
 * @param dw - weight delta applied to group `i`.
 * @param min - minimum weight for each adjacent group.
 * @returns updated workbench state.
 */
export function resizeGroups(wb: WB, i: number, dw: number, min = 0.18): WB {
  const a = wb.groups[i]; const b = wb.groups[i + 1]; if (!a || !b) return wb
  const sum = a.w + b.w; const aw = Math.min(sum - min, Math.max(min, a.w + dw))
  return { ...wb, groups: wb.groups.map(g => (g.id === a.id ? { ...g, w: aw } : g.id === b.id ? { ...g, w: sum - aw } : g)) }
}
/**
 * Drops tabs whose file or folder no longer exists.
 * @param wb - current workbench state.
 * @param fs - current flat list of file nodes.
 * @returns pruned workbench state.
 */
export function prune(wb: WB, fs: FNode[]): WB {
  const ok = (t: Tab) => t.kind === 'dir' ? t.ref === '' || fs.some(f => f.id === t.ref) : fs.some(f => f.id === t.ref)
  if (wb.groups.every(g => g.tabs.every(ok))) return wb
  const groups = wb.groups.map((g) => { const tabs = g.tabs.filter(ok); return { ...g, tabs, active: tabs.some(t => t.key === g.active) ? g.active : (tabs[0]?.key ?? null) } }).filter(g => g.tabs.length)
  return { ...wb, groups, focus: groups.some(g => g.id === wb.focus) ? wb.focus : (groups[0]?.id ?? ''), recent: wb.recent.filter(r => fs.some(f => f.id === r)) }
}
/**
 * Opens a file from outside the page (explorer, quick open): in the focused group, as a preview tab unless `pin`.
 * @param wb - current workbench state.
 * @param id - file id to open.
 * @param pin - when true, open as a pinned tab.
 * @param gid - optional target group id.
 * @returns updated workbench state.
 */
export const openFileOp = (wb: WB, id: string, pin?: boolean, gid?: string): WB => openTab(wb, { ...tabOf('file', id), tmp: !pin }, gid)

/**
 * Open tabs and editor groups of the page, remembered in this browser per Space.
 * @returns the workbench and its setter.
 */
export function useWb(): [WB, (value: WB | ((previous: WB) => WB)) => void] {
  return lab.useRemembered<WB>(`files.wb.${currentSpaceId()}`, EMPTY_WB)
}
const NO_DIRS: string[] = []
/**
 * Open folders of the sidebar tree, remembered in this browser per Space.
 * @returns the folder ids and their setter.
 */
export function useOpenDirs(): [string[], (value: string[] | ((previous: string[]) => string[])) => void] {
  return lab.useRemembered<string[]>(`files.tree.${currentSpaceId()}`, NO_DIRS)
}

/** Trashed rows of the Space directory. */
export interface TrashView {
  /** Top item of each trashed subtree. */
  readonly roots: readonly FNode[]
  /** Number of rows below a trashed root. */
  inside(id: string): number
}
/**
 * Trashed files and folders; re-renders when the file list changes.
 * @returns the roots of the trashed subtrees and a counter of the rows inside each.
 */
export function useTrash(): TrashView {
  const rt = runtime()
  const files = useSyncExternalStore(useCallback((l: () => void) => rt.ws.subscribe(l), [rt]), () => rt.ws.view('file'))
  return useMemo(() => {
    const rows = files.items.filter(f => f.trashed) as FNode[]
    return { roots: rows.filter(f => f.trashedWith === f.id), inside: (id: string) => rows.filter(f => f.trashedWith === id && f.id !== id).length }
  }, [files])
}

/**
 * Whether the sidebar Files section is open, remembered in this browser.
 * @returns the flag and its setter.
 */
export function useSidebarOpen(): [boolean, (value: boolean | ((previous: boolean) => boolean)) => void] {
  return lab.useRemembered<boolean>('files.sidebar.open', true)
}
