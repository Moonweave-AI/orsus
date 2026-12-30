/** Original file content stays in memory. Only opaque tab identifiers enter the layout. */
import type { WorkspaceLocation } from '@moonweaveai/orsus-api-remotes/client'
import { useSyncExternalStore } from 'react'
import { readMount, readWorkingOriginal } from './LinkedFileDialog.tsx'
import { readLocal } from './LocalFileEditor.tsx'
import { runtime, type LinkedSave, type LinkedSource } from './runtime.tsx'
import { activate, openTab, pinTab, tabOf, useWb, type WB } from './store.ts'

/** An original selected by a member or restored from this device. */
export interface LocalInput {
  kind: 'local'
  scope: string
  handle: FileSystemFileHandle | Pick<FileSystemFileHandle, 'name' | 'getFile'>
  bookmark?: number
  access?: Promise<PermissionState>
  readOnly: boolean
}

/** A relative path in one authorized secondary folder. */
export interface MountInput {
  kind: 'mount'
  scope: string
  mountId: string
  relativePath: string
  name: string
  folder: string
  readOnly: boolean
}

/** A file inside the active conversation's working folder (local or remote). */
export interface WorkingFileInput {
  kind: 'working'
  scope: string
  location: WorkspaceLocation
  locationKey: string
  absolutePath: string
  relativePath: string
  name: string
  folder: string
  readOnly: boolean
}

/** The exact file a tree row or picker opens. */
export type OriginalInput = LocalInput | MountInput | WorkingFileInput

/** A localized read, save or external-open failure. */
export type OriginalIssue = Extract<LinkedSave, { ok: false }>['reason'] | 'linkedOpenFailed'
  | 'editor.readPermission' | 'editor.readError' | 'editor.large' | 'editor.format' | 'editor.invalidDraft'

/** A successful write yields a new immutable content baseline for subsequent saves. */
export interface OriginalContent {
  text: string
  mixed: boolean
  media?: File
  body?: LinkedSource['body']
  save?: (text: string, active: () => boolean) => Promise<OriginalContent | OriginalIssue>
  open?: () => Promise<void>
}

/** Draft and file identity shared by every editor group displaying this original. */
export interface OriginalDocument {
  readonly id: string
  readonly input: OriginalInput
  readonly name: string
  readonly path: string
  draft: string
  dirty: boolean
  busy: boolean
  restricted: boolean
  revision: number
  content: OriginalContent | undefined
  issue: OriginalIssue | undefined
}

const opened = new Map<string, OriginalDocument>()
let documentNumber = 0
let revision = 0
const listeners = new Set<() => void>()
function publish() {
  revision++
  for (const listener of listeners) listener()
}
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/**
 * Subscribe the workbench to local file loads, edits and permission changes.
 * @returns Current in-memory document revision.
 */
export function useOriginals(): number {
  return useSyncExternalStore(subscribe, () => revision)
}

/** Release handles and revoke in-flight reads on workspace teardown. */
export function resetOriginals(): void {
  opened.clear()
  publish()
}

/**
 * Read an open document only in the member scope that selected it.
 * @param id - Transient tab reference.
 * @returns The document when its member and workspace still match.
 */
export function original(id: string): OriginalDocument | undefined {
  const doc = opened.get(id)
  if (!doc) return undefined
  const currentScope = runtime().memberScope?.() ?? (doc.input.kind === 'working' ? 'working-folder' : undefined)
  return currentScope === doc.input.scope ? doc : undefined
}

/**
 * Release closed documents and handles from previous accounts.
 * @param wb - Current editor groups after a navigation or tab change.
 */
export function releaseClosed(wb: WB): void {
  const refs = new Set(wb.groups.flatMap(group => group.tabs.filter(tab => tab.kind === 'original').map(tab => tab.ref)))
  for (const id of opened.keys()) if (!refs.has(id) || !original(id)) opened.delete(id)
}

/**
 * Link an asynchronous bookmark result to its already open tab.
 * @param scope - Member and workspace that made the selection.
 * @param handle - The selected file.
 * @param key - Device-local bookmark identifier.
 */
export function rememberBookmark(scope: string, handle: FileSystemFileHandle, key: number): void {
  for (const { input } of opened.values()) {
    if (input.scope === scope && input.kind === 'local' && input.handle === handle) input.bookmark = key
  }
}

/**
 * Detach a bookmark without touching its original or silently losing work.
 * @param scope - Scope owning the bookmark.
 * @param key - Device-local bookmark identifier.
 * @returns False while an open copy has an unsaved or in-flight change.
 */
export function forgetBookmark(scope: string, key: number): boolean {
  const docs = [...opened.values()].filter(({ input }) => input.scope === scope && input.kind === 'local' && input.bookmark === key)
  if (docs.some(doc => doc.dirty || doc.busy)) return false
  for (const doc of docs) opened.delete(doc.id)
  if (docs.length) publish()
  return true
}

/**
 * Load the file selected by a member without replacing a later edit or a newer read.
 * @param doc - Open document.
 * @param retry - Request permission from a deliberate retry gesture.
 */
export async function loadOriginal(doc: OriginalDocument, retry = false): Promise<void> {
  if (original(doc.id) !== doc || doc.dirty || doc.busy) return
  const ticket = ++doc.revision
  doc.issue = undefined
  const input = doc.input
  const value = await (
    input.kind === 'mount'
      ? readMount(input)
      : input.kind === 'working'
        ? readWorkingOriginal(input)
        : readLocal(input, retry)
  )
  if (original(doc.id) !== doc || doc.revision !== ticket) return
  if (typeof value === 'string') {
    doc.issue = value
    doc.content = undefined
    doc.draft = ''
  } else {
    doc.content = value
    doc.draft = value.text
  }
  publish()
}

/**
 * Match a selected handle against open documents without relying on base names.
 * @param scope - Active member and space.
 * @param handle - File from the native picker.
 * @returns A matching live selection, when available.
 */
export async function alreadyOpen(scope: string, handle: FileSystemFileHandle): Promise<LocalInput | undefined> {
  for (const doc of opened.values()) {
    const input = doc.input
    if (input.kind !== 'local' || input.scope !== scope || !('kind' in input.handle)) continue
    try {
      if (await handle.isSameEntry(input.handle) && original(doc.id) === doc) return input
    } catch (_unavailableHandle) {
      // A moved file may no longer be comparable. Its tab remains independent.
    }
  }
  return undefined
}

function matches(a: OriginalInput, b: OriginalInput): boolean {
  if (a.scope !== b.scope) return false
  if (a.kind === 'mount') return b.kind === 'mount' && a.mountId === b.mountId && a.relativePath === b.relativePath
  if (a.kind === 'working') {
    return b.kind === 'working' && a.locationKey === b.locationKey && a.absolutePath === b.absolutePath
  }
  return b.kind === 'local' && (a.handle === b.handle || (a.bookmark !== undefined && b.bookmark === a.bookmark))
}

/**
 * Open in the focused group, reusing an existing tab, including one in another split.
 * @returns Tree and picker action. The second argument keeps the tab open.
 */
export function useOpenOriginal(): (input: OriginalInput, pin?: boolean) => void {
  const [, setWb] = useWb()
  return (input, pin = false) => {
    const expectedScope = runtime().memberScope?.() ?? (input.kind === 'working' ? 'working-folder' : undefined)
    if (expectedScope !== input.scope) return
    const existing = [...opened.values()].find(doc => matches(doc.input, input))
    const name = input.kind === 'local' ? input.handle.name : input.name
    const docPath = input.kind === 'local' ? name : `${input.folder}/${input.relativePath}`
    const doc: OriginalDocument = existing ?? {
      id: `original-${performance.timeOrigin}-${++documentNumber}`, input, name, path: docPath,
      draft: '', dirty: false, busy: false, restricted: input.readOnly, revision: 0, content: undefined, issue: undefined,
    }
    if (input.kind === 'local' && doc.input.kind === 'local' && input.access) doc.input.access = input.access
    opened.set(doc.id, doc)
    const tab = tabOf('original', doc.id)
    setWb((w) => {
      const group = w.groups.find(g => g.id === w.focus && g.tabs.some(x => x.key === tab.key))
        ?? w.groups.find(g => g.tabs.some(x => x.key === tab.key))
      if (!group) return openTab(w, { ...tab, tmp: !pin })
      return activate(pin ? pinTab(w, group.id, tab.key) : w, group.id, tab.key)
    })
    if (!existing || !existing.dirty) void loadOriginal(doc)
    runtime().openFilesPage()
  }
}

/**
 * Update a shared draft while retaining its read baseline.
 * @param doc - Open original.
 * @param text - Edited text.
 */
export function editOriginal(doc: OriginalDocument, text: string): void {
  if (original(doc.id) !== doc || !doc.content?.save || doc.busy || doc.restricted) return
  doc.draft = text
  doc.dirty = text !== doc.content.text
  doc.revision++
  publish()
}

/**
 * Save the original selected by this document, once, retaining a draft on a conflicting or unknown write.
 * @param doc - Open document.
 * @returns Whether the draft is now safely on disk.
 */
export async function saveOriginal(doc: OriginalDocument): Promise<boolean> {
  const active = () => original(doc.id) === doc && !doc.input.readOnly && !doc.restricted
  if (!active() || doc.busy || !doc.content?.save || doc.issue === 'editor.conflict' || doc.issue === 'editor.unknown') return false
  if (!doc.dirty) return true
  doc.busy = true
  doc.revision++
  publish()
  try {
    const next = await doc.content.save(doc.draft, active)
    if (!active()) return false
    if (typeof next === 'string') { doc.issue = next; return false }
    doc.content = next
    doc.draft = next.text
    doc.dirty = false
    doc.issue = undefined
    return true
  } catch (_unconfirmedWrite) {
    doc.issue = 'editor.unknown'
    return false
  } finally {
    doc.busy = false
    publish()
  }
}
