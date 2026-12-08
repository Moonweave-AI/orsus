/* oxlint-disable @stylistic/max-len -- Markup and handlers ported from the design lab stay single-expression lines. */
/**
 * The services the Files page reads: the workspace store, the `workspace` Remote for file bodies, the translator, and the
 * toast stack. One runtime is bound while the plugin is mounted; hooks and the editor functions in `store.ts` read it.
 */

import { createContext, useContext, useEffect, useMemo, useSyncExternalStore, type ReactNode } from 'react'
import { lab } from '@moonweaveai/orsus-client-ui-primitives'
import type { I18nText } from '@moonweaveai/orsus-experimental-workspace-domain/types'
import type { WorkspaceStore } from '@moonweaveai/orsus-experimental-client-workspace-store/client'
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

/** One extracted spreadsheet sheet for Office/CSV previews. */
export interface FilePreviewSheet {
  readonly name: string
  readonly rows: readonly (readonly string[])[]
}

/** One extracted presentation slide for Office previews. */
export interface FilePreviewSlide {
  readonly index: number
  readonly lines: readonly string[]
}

/** Structured preview payload extracted from an Office document (.docx, .xlsx, .pptx). */
export interface FileOfficePreview {
  readonly format: 'docx' | 'xlsx' | 'pptx' | 'csv' | 'markdown' | 'json' | 'text' | 'unsupported'
  readonly text?: string | undefined
  readonly html?: string | undefined
  readonly sheets?: readonly FilePreviewSheet[] | undefined
  readonly slides?: readonly FilePreviewSlide[] | undefined
  readonly truncated?: boolean | undefined
}

/** One toast the page shows. */
export interface FilesToast extends lab.LabToast {
  readonly id: number
}

/** Mounted local directory metadata returned after linking a folder into the active Space. */
export interface MountedLocalFolder {
  readonly id: string
  readonly title: string
  readonly path: string
}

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
  /** Reveal a relative file or folder path inside the Host file manager (Finder / Explorer). */
  readonly revealInSystem?: ((relativePath: string) => Promise<boolean>) | undefined
  /** Open a relative file path with the Host OS default application. */
  readonly openWithSystemApp?: ((relativePath: string) => Promise<boolean>) | undefined
  /** Check whether the active Space currently has at least one mounted local folder. */
  readonly hasMounts?: (() => Promise<boolean | undefined>) | undefined
  /** Resolve metadata for the currently mounted local folder of the active Space, or null when unmounted. */
  readonly getMountedFolder?: (() => Promise<MountedLocalFolder | null>) | undefined
  /** Active space id used to scope remembered browser state. */
  readonly spaceId?: () => string | null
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
export function pushToast(toast: lab.LabToast): number {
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

const TContext = createContext<Translate>((key, params) => enDict[key].replace(/\{(\w+)\}/g, (_m, name: string) => String(params?.[name] ?? '')))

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
  const copy = bound?.locale() === 'zh' ? lab.zh : lab.en
  const push = useMemo<lab.LabToastPush>(() => (toast) => { pushToast(toast) }, [])
  return <TContext.Provider value={t}><lab.LabCopyContext.Provider value={copy}><lab.LabToastContext.Provider value={push}>{children}</lab.LabToastContext.Provider></lab.LabCopyContext.Provider></TContext.Provider>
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
export function useToasts(): { push: lab.LabToastPush } {
  return useMemo(() => ({ push: (toast: lab.LabToast) => { pushToast(toast) } }), [])
}
