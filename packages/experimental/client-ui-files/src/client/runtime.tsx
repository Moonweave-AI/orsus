/* oxlint-disable @stylistic/max-len -- Markup and handlers ported from the design lab stay single-expression lines. */
/**
 * The services the Files page reads: the workspace store, the `workspace` Remote for file bodies, the translator, and the
 * toast stack. One runtime is bound while the plugin is mounted; hooks and the editor functions in `store.ts` read it.
 */

import { createContext, useContext, useEffect, useMemo, useSyncExternalStore, type ReactNode } from 'react'
import { kit } from '@moonweaveai/orsus-client-ui-primitives'
import type { WorkspaceLocation } from '@moonweaveai/orsus-api-remotes/client'
import type { I18nText } from '@moonweaveai/orsus-experimental-workspace-domain/types'
import type { DocumentPreviewSheet, DocumentPreviewSlide, DocumentPreviewView, WorkspaceStore } from '@moonweaveai/orsus-experimental-client-workspace-store/client'
import type { FilesKey } from './locales.ts'
import { en as enDict } from './locales.ts'

/** Translator of the `files` dictionary. */
export type Translate = (key: FilesKey, params?: Readonly<Record<string, string | number>>) => string

/** Reads one entity with its body from the Host. */
export type ReadFile = (id: string) => Promise<string | undefined>

/** Browser-renderable binary payload resolved for images, PDFs, audio, video, or Office files. */
export interface FileBinaryPayload {
  readonly url: string
  readonly mime: string
  readonly base64?: string | undefined
  readonly revoke?: (() => void) | undefined
}

/** One extracted spreadsheet sheet for Office previews. */
export type FilePreviewSheet = DocumentPreviewSheet

/** One extracted presentation slide for Office previews. */
export type FilePreviewSlide = DocumentPreviewSlide

/** Structured preview payload extracted from an Office document (.docx, .xlsx, .pptx). */
export type FileOfficePreview = DocumentPreviewView

/** One toast the page shows. */
export interface FilesToast extends kit.LabToast {
  readonly id: number
}

/** Mounted local directory metadata returned after linking a folder into the active Space. */
export interface MountedLocalFolder {
  /** The association committed but the Host could not refresh its file listing. */
  readonly refreshFailed?: boolean
  /** True when the selected folder was already linked to this Space. */
  readonly alreadyLinked?: boolean
  /** True when the linked folder path is currently moved or missing on disk. */
  readonly missing?: boolean
  /** Active Space mount id. The folder id itself identifies its directory workspace. */
  readonly mountId?: string
  readonly secondary?: boolean
  /** Presentation hint only. Never authorizes a filesystem operation. */
  readonly managedRoot?: boolean
  /** Space-level permission, subject to Host and filesystem checks on each operation. */
  readonly access?: 'read' | 'write'
  readonly id: string
  readonly title: string
  readonly path: string
  /** Optional remote execution location backing this mounted folder (SSH host or Agent Computer). */
  readonly location?: WorkspaceLocation | undefined
  /** True when choosing this folder on a started conversation opened a fresh conversation there. */
  readonly openedNewConversation?: boolean | undefined
}

/** Host-authorized directory links, scoped to the current Space member. */
export interface LinkedDirectory {
  readonly workspaceId?: string
  readonly access?: 'read' | 'write'
  readonly managedRoot?: boolean
  readonly missing?: boolean
  readonly path?: string
  readonly location?: WorkspaceLocation | undefined
  readonly id: string
  readonly name: string
}

/** Reactive working folder snapshot of the conversation currently on screen. */
export interface WorkingFolderSnapshot {
  /** Execution device owning this working folder. */
  readonly location: WorkspaceLocation
  /** Working directory path on `location`; absent while awaiting a folder choice. */
  readonly path?: string | undefined
  /** Catalog workspace identifier when resolved. */
  readonly workspaceId?: string | undefined
  /** Readiness of the working folder selection or remote connection. */
  readonly phase: 'ready' | 'pending' | 'failed'
  /** Localized failure sentence when `phase` is `'failed'`. */
  readonly failure?: string | undefined
  /** Whether the conversation has already started (choosing another folder opens a new conversation). */
  readonly started: boolean
}

/** One direct child entry inside a conversation working-folder listing. */
export interface WorkingDirectoryEntry {
  readonly name: string
  readonly relativePath: string
  readonly kind: 'directory' | 'file' | 'other'
  readonly size?: number | undefined
  readonly problem?: string | undefined
}

/** Directory listing of the active conversation working folder or one of its subdirectories. */
export interface WorkingDirectoryListing {
  readonly entries: readonly WorkingDirectoryEntry[]
  readonly truncated: boolean
  readonly stale?: boolean | undefined
  readonly fetchedAt?: number | undefined
  readonly offline?: boolean | undefined
}

/** Host projection of one original, kept separate from the primary workspace file cache. */
export interface LinkedSource {
  readonly digest: string
  readonly desktopAvailable: boolean
  readonly writable: boolean
  readonly body:
    | { readonly kind: 'text'; readonly text: string }
    | { readonly kind: 'bytes'; readonly mediaType: string; readonly data: string; readonly preview?: { readonly mediaType: string; readonly data: string } }
    | { readonly kind: 'unavailable'; readonly reason: string }
}

/** A conditional write reports the committed digest or a safe reason to keep the draft. */
export type LinkedSave =
  | { readonly ok: true; readonly digest: string }
  | { readonly ok: false; readonly reason: 'editor.conflict' | 'editor.unknown' | 'editor.permission' | 'editor.writeError' | 'linkedSize' }

/** Services bound for the lifetime of the mounted plugin. */
export interface FilesRuntime {
  readonly ws: WorkspaceStore
  /** Body of a file as text; undefined when the Host serves none (binary, too large, or missing). */
  readonly readBody: ReadFile
  /** Optional binary/media loader returning a browser-safe object/data URL and optional base64 bytes. */
  readonly readBinary?: ((id: string, relativePath: string, name: string) => Promise<FileBinaryPayload | undefined>) | undefined
  /** Optional Host-side Office preview extractor for .docx / .xlsx / .pptx files. */
  readonly previewOffice?: ((name: string, mime: string, dataBase64: string) => Promise<FileOfficePreview | null>) | undefined
  /** Open the Doc or Session context of a file reference; absent when the frame offers none. */
  readonly openFilesPage: () => void
  /** Open Space folder/mount settings so the member can link a local folder. */
  readonly openFolderSettings?: (() => void) | undefined
  /** Open the real Directory Picker and link the chosen folder directly into the active Space. */
  readonly mountLocalFolder?: (() => Promise<MountedLocalFolder | null>) | undefined
  /** Detach a linked folder from Orsus while leaving its original files untouched on disk; optionally name the chosen replacement primary mount. */
  readonly unmountFolder?: ((mountId: string, nextPrimaryMountId?: string | null) => Promise<boolean>) | undefined
  /** Pick a new location for a moved or missing linked folder and replace the old link. */
  readonly relocateFolder?: ((mountId: string) => Promise<MountedLocalFolder | null>) | undefined
  /** Switch a linked folder between read-only and read-write mode on the Host for this Space. */
  readonly setFolderAccess?: ((mountId: string, access: 'read' | 'write') => Promise<boolean> | void) | undefined
  /** Promote a chosen active secondary linked folder to be the Space's main folder. */
  readonly setPrimaryFolder?: ((mountId: string) => Promise<boolean>) | undefined
  /** Import dropped files and folders directly into a specific linked folder mount. */
  readonly importLinkedEntries?: ((
    mountId: string,
    baseDir: string,
    entries: readonly { readonly path: string; readonly file: File | null }[],
  ) => Promise<{ readonly count: number; readonly hasFolders: boolean }>) | undefined
  /** Open a fresh Session in this active primary or secondary directory after Host authorization. */
  readonly startFolderSession?: (workspaceId: string) => Promise<void>
  /** Reveal a relative file or folder path inside the Host file manager (Finder / Explorer). */
  readonly revealInSystem?: ((relativePath: string) => Promise<boolean>) | undefined
  /** Open a relative file path with the Host OS default application. */
  readonly openWithSystemApp?: ((relativePath: string) => Promise<boolean>) | undefined
  /** Check whether the active Space currently has at least one mounted local folder. */
  readonly hasMounts?: (() => Promise<boolean | undefined>) | undefined
  /** Resolve metadata for the currently mounted local folder of the active Space, or null when unmounted. */
  readonly getMountedFolder?: (() => Promise<MountedLocalFolder | null>) | undefined
  /** Stable local scope for this member's file handles. */
  readonly memberScope?: () => string | undefined
  /** Active secondary mounts, independent of the file entity root. */
  readonly linkedDirectories?: () => Promise<LinkedDirectory[]>
  /** Direct children authorized by the Host. */
  readonly browseLinked?: (
    mountId: string,
    relativePath: string,
    options?: { readonly fresh?: boolean },
  ) => Promise<{
    /** `problem` names why the Host could not read an entry's details. */
    entries: readonly { name: string; relativePath: string; kind: string; problem?: string }[]
    truncated: boolean
    stale?: boolean | undefined
    fetchedAt?: number | undefined
    offline?: boolean | undefined
  }>
  /** Reactive working folder of the shown conversation (`uiWorkspace.currentFolder`). */
  readonly workingFolder?: {
    getSnapshot(): WorkingFolderSnapshot | undefined
    subscribe(listener: () => void): () => void
  } | undefined
  /** Switch the conversation's working folder (`uiWorkspace.selectLocation`); opens a new conversation when started. */
  readonly selectWorkingFolder?: ((choice: {
    readonly location: WorkspaceLocation
    readonly path?: string | undefined
  }) => Promise<{ readonly openedNewConversation: boolean }>) | undefined
  /** Synchronously read a client-kept listing for `(location, path)` so frame 1 paints without awaiting RPC. */
  readonly peekWorkingDirectory?: ((
    location: WorkspaceLocation,
    path: string,
  ) => WorkingDirectoryListing | undefined) | undefined
  /** List a directory on `location` (using kept listings first unless `options.fresh` is true). */
  readonly listWorkingDirectory?: ((
    location: WorkspaceLocation,
    path: string,
    options?: { readonly fresh?: boolean | undefined; readonly signal?: AbortSignal | undefined },
  ) => Promise<WorkingDirectoryListing>) | undefined
  /** Read a file inside a conversation working folder for in-app preview or editing. */
  readonly readWorkingFile?: ((
    location: WorkspaceLocation,
    absolutePath: string,
    relativePath: string,
  ) => Promise<LinkedSource>) | undefined
  /** Save UTF-8 text to a file inside a conversation working folder with version checking. */
  readonly saveWorkingFile?: ((
    location: WorkspaceLocation,
    absolutePath: string,
    relativePath: string,
    expectedDigest: string,
    text: string,
  ) => Promise<LinkedSave>) | undefined
  /** Read the authorized source for an in-app preview. */
  readonly readLinked?: (mountId: string, relativePath: string) => Promise<LinkedSource>
  /** Replace an original only when the Host confirms the version shown to the member. */
  readonly saveLinked?: (mountId: string, relativePath: string, expectedDigest: string, text: string) => Promise<LinkedSave>
  /** Explicit native open of the exact version currently displayed. */
  readonly openLinked?: (mountId: string, relativePath: string, expectedDigest: string) => Promise<void>
  /** Create a byte-for-byte copy in the primary directory without overwriting a sibling. */
  readonly importBytes?: (path: string, file: File) => Promise<void>
  /** Active space id used to scope remembered browser state. */
  readonly spaceId?: () => string | null
  /** Ask for edit access to one file; resolves false where the Space Remote or the member is missing. */
  readonly requestEditAccess?: ((fileId: string) => Promise<boolean>) | undefined
  /** Active locale code of the page, `zh` or `en`. */
  locale: () => 'zh' | 'en'
  /** Latest translator; refreshed by {@link FilesProvider} on every render. */
  t: Translate
}

let bound: FilesRuntime | null = null
let nextToast = 1
let toasts: readonly FilesToast[] = []
const toastListeners = new Set<() => void>()

/**
 * Bind the runtime while the plugin is mounted.
 * @param runtime - services of this client context.
 * @returns the unbind function.
 */
export function bindRuntime(runtime: FilesRuntime): () => void {
  bound = runtime
  return () => {
    if (bound === runtime) bound = null
    toasts = []
    toastListeners.forEach((listener) => { listener() })
  }
}

/**
 * Read the active space id for browser persistence scoping.
 * @returns the current space id, or `'default'` when none is active.
 */
export function currentSpaceId(): string {
  const id = bound?.spaceId?.()
  return id === undefined || id === null || id === '' ? 'default' : id
}

/**
 * Read the bound runtime.
 * @returns the runtime of the mounted plugin.
 * @throws when no runtime is bound, which only happens for code that runs outside a mounted page.
 */
export function runtime(): FilesRuntime {
  if (bound === null) throw new Error('The Files runtime is not bound')
  return bound
}

/**
 * Show a toast for a few seconds.
 * @param toast - the notice.
 * @returns the id used to dismiss it early.
 */
export function pushToast(toast: kit.LabToast): number {
  const id = nextToast++
  toasts = [...toasts, { ...toast, id }].slice(-3)
  toastListeners.forEach((listener) => { listener() })
  if (toast.sticky !== true) setTimeout(() => { dismissToast(id) }, toast.action === undefined ? 4000 : 8000)
  return id
}

/**
 * Remove a toast.
 * @param id - id returned by {@link pushToast}.
 */
export function dismissToast(id: number): void {
  if (!toasts.some(toast => toast.id === id)) return
  toasts = toasts.filter(toast => toast.id !== id)
  toastListeners.forEach((listener) => { listener() })
}

/** Remove the notices that offer to take an earlier action back; a new action starts. */
export function retireActionToasts(): void {
  if (!toasts.some(toast => toast.action !== undefined)) return
  toasts = toasts.filter(toast => toast.action === undefined)
  toastListeners.forEach((listener) => { listener() })
}

/**
 * Observe the toast stack.
 * @returns the toasts, oldest first.
 */
export function useToastStack(): readonly FilesToast[] {
  return useSyncExternalStore((listener) => { toastListeners.add(listener); return () => { toastListeners.delete(listener) } }, () => toasts)
}

/**
 * Render an I18nText the Host sent as a sentence in the page language.
 * @param text - Host key and parameters.
 * @returns the dictionary entry, or the key when this dictionary has none.
 */
export function reasonText(text: I18nText): string {
  const key = text.key as FilesKey
  if (!(key in enDict)) return text.key
  return runtime().t(key, text.params === undefined ? undefined : Object.fromEntries(Object.entries(text.params).map(([name, value]) => [name, String(value)])))
}

const TContext = createContext<Translate>((key, params) => params === undefined ? enDict[key] : kit.fmt(enDict[key], params))

/**
 * Supply the translator and the lab kit's toast and copy contexts to a page.
 * @param props.t - translator of the `files` dictionary.
 * @param props.children - page content.
 * @returns the provider tree.
 */
export function FilesProvider({ t, children }: { t: Translate; children: ReactNode }) {
  useEffect(() => {
    if (bound !== null) bound.t = t
  }, [t])
  if (bound !== null) bound.t = t
  const copy = bound?.locale() === 'zh' ? kit.zh : kit.en
  const push = useMemo<kit.LabToastPush>(() => (toast) => { pushToast(toast) }, [])
  return <TContext.Provider value={t}><kit.LabCopyContext.Provider value={copy}><kit.LabToastContext.Provider value={push}>{children}</kit.LabToastContext.Provider></kit.LabCopyContext.Provider></TContext.Provider>
}

/**
 * Read the page translator.
 * @returns the translator of the `files` dictionary.
 */
export function useT(): Translate {
  return useContext(TContext)
}

/**
 * Read the toast push function of the page.
 * @returns an object with `push`.
 */
export function useToasts(): { push: kit.LabToastPush } {
  return useMemo(() => ({ push: (toast: kit.LabToast) => { pushToast(toast) } }), [])
}
