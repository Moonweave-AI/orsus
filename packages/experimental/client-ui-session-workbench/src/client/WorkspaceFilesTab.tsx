/**
 * Workspace Files tree and UTF-8 editor tab (`kind: 'files'`) plus document preview `Edit` toolbar action.
 * Reads directory listings and files via `remote.workspaceFiles` and saves mutations via `POST api/workbench.file`.
 * @module @moonweaveai/orsus-experimental-client-ui-session-workbench/client/WorkspaceFilesTab
 */

import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent, type KeyboardEvent, type ReactNode } from 'react'
import {
  ChevronDown,
  ChevronRight,
  Download,
  Ellipsis,
  FileCode2,
  FilePlus2,
  Folder,
  FolderOpen,
  FolderPlus,
  Pencil,
  RefreshCw,
  Save,
  Trash2,
  Undo2,
  Upload,
  X,
} from 'lucide-react'
import { ErrorBar,
  Button, ConfirmDialog, Dialog, EmptyState, ErrorState, IconButton, Input, SearchField, SkeletonRows, kit,
} from '@moonweaveai/orsus-client-ui-primitives'
import type {
  WorkspaceCreateDirectoryResult,
  WorkspaceDeleteEntryResult,
  WorkspaceDirectoryListing,
  WorkspaceFileBytes,
  WorkspaceRenameEntryResult,
  WorkspaceUploadBytesResult,
  WorkspaceWriteFileOptions,
  WorkspaceWriteFileResult,
} from '@moonweaveai/orsus-api-workspace-files/types'
import type { InjectFace, PropsLocale, PropsRuntime } from '@moonweaveai/orsus-client-ui-slots'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import { fetchEnvironmentList, fetchEnvironmentRead, fetchGitStatus, postWorkbenchFile, type WorkbenchFetch } from './api.ts'
import type { DraftStore } from './drafts.ts'
import { Cause, causeText } from './error-cause.tsx'
import { applyEditorText, toEditorText } from './editor-text.ts'
import { useSessionEnvironment } from './environment.ts'
import type { NS } from './locales.ts'
import css from './Workbench.module.css'

/** Flat tree node derived from loaded directory listings. */
interface TreeNode {
  readonly path: string
  readonly name: string
  readonly type: 'file' | 'directory' | 'other'
  readonly depth: number
}

/** Git change letter drawn at the end of a changed file's row: modified, added or unmerged. */
type ChangeMark = 'M' | 'A' | 'U'

const NO_MARKS: ReadonlyMap<string, ChangeMark> = new Map()

/** Text of one file as the editor received it. */
export type WorkspaceFileContent =
  /** Every byte of the file, decoded; `version` guards the save where the source reports one. */
  | { readonly complete: true; readonly text: string; readonly version?: string }
  /** The file is too large to edit: `text` holds its first `lines` lines, or nothing when `lines` is 0. */
  | { readonly complete: false; readonly text: string; readonly lines: number }

/** A save refused because the file changed after it was read. */
export class StaleFileError extends Error {}

/** A rename or upload refused because something already has that name. */
export class FileExistsError extends Error {}

/** One chosen file whose name is taken, held until the member says what to do with it. */
interface TakenUpload {
  readonly folder: string
  readonly name: string
  readonly base64: string
}

/** Most numbered names "Keep both" tries before it reports the upload as failed. */
const NUMBERED_NAMES = 1000

function joinPath(folder: string, name: string): string {
  return folder.length > 0 ? `${folder}/${name}` : name
}

/** `report.csv` numbered 2 is `report (2).csv`; a leading dot starts the name, not an extension. */
function numberedName(name: string, number: number): string {
  const dot = name.lastIndexOf('.')
  const end = dot > 0 ? dot : name.length
  return `${name.slice(0, end)} (${number})${name.slice(end)}`
}

/** The open file of one Files tab, kept while the tab is open but its body is not mounted. */
export interface FilesView {
  /** Open file, or `null` for none. */
  readonly path: string | null
  /** Navigation revision already applied to `path`. */
  readonly revision: number
  /** File system `path` belongs to, once known. */
  readonly world: string | undefined
}

/** Services injected into {@link WorkspaceFilesTab}. */
export interface WorkspaceFilesInjected {
  /** List direct children of a workspace directory via Host `workspaceFiles.list`. */
  readonly listDirectory: (sessionId: SessionId, path: string, signal: AbortSignal) => Promise<WorkspaceDirectoryListing>
  /** Read a file's exact UTF-8 text from the Host; `undefined` when the file is not text. */
  readonly readFileText: (sessionId: SessionId, path: string, signal: AbortSignal) => Promise<WorkspaceFileContent | undefined>
  /** Show a file that is not text, such as an image or a workbook, in its own preview tab. */
  readonly openPreview: (sessionId: SessionId, path: string) => void
  /**
   * Write or create a UTF-8 file via Host `workspaceFiles.writeFile` (works across Host, SSH, and Container).
   * Rejects with {@link StaleFileError} when `expectedVersion` no longer matches.
   */
  readonly writeFile?: (
    sessionId: SessionId,
    path: string,
    content: string,
    options: WorkspaceWriteFileOptions,
    signal: AbortSignal,
  ) => Promise<WorkspaceWriteFileResult>
  /** Create a directory via Host `workspaceFiles.createDirectory`. */
  readonly createDirectory?: (
    sessionId: SessionId,
    path: string,
    signal: AbortSignal,
  ) => Promise<WorkspaceCreateDirectoryResult>
  /** Rename or move an entry via Host `workspaceFiles.renameEntry`. */
  readonly renameEntry?: (
    sessionId: SessionId,
    fromPath: string,
    toPath: string,
    signal: AbortSignal,
  ) => Promise<WorkspaceRenameEntryResult>
  /** Delete an entry via Host `workspaceFiles.deleteEntry`. */
  readonly deleteEntry?: (
    sessionId: SessionId,
    path: string,
    recursive: boolean,
    signal: AbortSignal,
  ) => Promise<WorkspaceDeleteEntryResult>
  /**
   * Upload binary bytes via Host `workspaceFiles.uploadBytes`.
   * Rejects with {@link FileExistsError} when the path is taken and `replace` is not set.
   */
  readonly uploadBytes?: (
    sessionId: SessionId,
    path: string,
    base64: string,
    signal: AbortSignal,
    replace?: boolean,
  ) => Promise<WorkspaceUploadBytesResult>
  /** Download binary bytes via Host `workspaceFiles.downloadBytes`. */
  readonly downloadBytes?: (
    sessionId: SessionId,
    path: string,
    signal: AbortSignal,
  ) => Promise<WorkspaceFileBytes>
  /** Unsaved edits, shared by every Files tab of this window. */
  readonly drafts: DraftStore
  /** View of each open tab, keyed by the signal that spans the tab's life. */
  readonly views: WeakMap<AbortSignal, FilesView>
  /** Optional HTTP carrier override for unit tests. */
  readonly fetcher?: WorkbenchFetch
}

/** Full props received by {@link WorkspaceFilesTab}. */
export type WorkspaceFilesTabProps =
  & PropsRuntime<'sidebar.right.pane.tab'>
  & PropsLocale<typeof NS>
  & InjectFace<WorkspaceFilesInjected>

/** Services injected into {@link EditDocumentAction}. */
export interface EditDocumentActionInjected {
  /** Open the `files` tab directly at the specified workspace path. */
  readonly openInFilesEditor: (sessionId: SessionId, absolutePath: string) => void
}

/** Full props received by {@link EditDocumentAction}. */
export type EditDocumentActionProps =
  & PropsRuntime<'sidebar.right.tab.document.actions'>
  & PropsLocale<typeof NS>
  & InjectFace<EditDocumentActionInjected>

function readFilesNavParams(params: unknown): { readonly query?: string; readonly path?: string } {
  if (typeof params !== 'object' || params === null) return {}
  const record = params as Record<string, unknown>
  const query = typeof record['query'] === 'string' ? record['query'] : undefined
  const path = typeof record['path'] === 'string'
    ? record['path'].replaceAll('\\', '/').replace(/^\.\//u, '')
    : undefined
  return {
    ...(query === undefined ? {} : { query }),
    ...(path === undefined ? {} : { path }),
  }
}

function changeMark(status: string): ChangeMark {
  if (status === 'A' || status === '?') return 'A'
  return status === 'U' ? 'U' : 'M'
}

function parentOf(path: string): string {
  return path.slice(0, Math.max(0, path.lastIndexOf('/')))
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i] ?? 0)
  }
  return btoa(binary)
}

/**
 * Render the Workspace Files tree and integrated UTF-8 editor tab.
 * @param props - Session scope, tab metadata, localized copy, and file read/list/mutation services.
 * @returns workspace explorer and editor with `⌘S` save, mkdir, rename, delete, upload, and download.
 */
export function WorkspaceFilesTab(props: WorkspaceFilesTabProps): ReactNode {
  const {
    sessionId,
    useTabInfo,
    listDirectory,
    readFileText,
    openPreview,
    writeFile,
    createDirectory,
    renameEntry,
    deleteEntry,
    uploadBytes,
    downloadBytes,
    drafts,
    views,
    fetcher,
    t,
  } = props
  const { tab } = useTabInfo()
  const { actions } = tab
  const navParams = readFilesNavParams(tab.navigation.params)

  // A body belongs to one tab occurrence for as long as it is mounted.
  const [{ viewKey, restored }] = useState(() => ({ viewKey: tab.signal, restored: views.get(tab.signal) }))
  // A navigation that arrived while the body was not mounted wins over the kept view.
  const applied = restored?.revision === tab.navigation.revision ? restored : undefined
  const [filter, setFilter] = useState(navParams.query ?? '')
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set(['.']))
  const [listings, setListings] = useState<Readonly<Record<string, WorkspaceDirectoryListing>>>({})
  const [loadingTree, setLoadingTree] = useState(true)
  const [selectedPath, setSelectedPath] = useState<string | null>(
    applied !== undefined ? applied.path : navParams.path ?? restored?.path ?? null,
  )
  const [deleting, setDeleting] = useState<string | null>(null)
  const [reverting, setReverting] = useState(false)
  const [taken, setTaken] = useState<readonly TakenUpload[]>([])
  // Text of one file; it is shown only while that file is the selected one.
  const [doc, setDoc] = useState<{
    readonly path: string
    readonly saved: string
    readonly draft: string
    readonly base: string
    readonly version: string | undefined
    /** Lines of a file too large to edit, which is shown read-only; `undefined` for a complete file. */
    readonly partial: number | undefined
  } | null>(null)
  const [loadingFile, setLoadingFile] = useState(false)
  const [saving, setSaving] = useState(false)
  const [savedNotice, setSavedNotice] = useState(false)
  const [failure, setFailure] = useState<{ readonly text: string; readonly cause: string } | null>(null)
  const error = failure?.text ?? null
  const setError = useCallback((text: string | null, cause?: unknown): void => {
    setFailure(text === null ? null : { text, cause: causeText(cause) })
  }, [])
  const [dismissedLookupError, setDismissedLookupError] = useState<string | null>(null)
  const [createMode, setCreateMode] = useState<'file' | 'folder' | null>(null)
  const [createPath, setCreatePath] = useState('')
  const [renaming, setRenaming] = useState(false)
  const [renameTarget, setRenameTarget] = useState('')
  const [reloadTick, setReloadTick] = useState(0)
  const [saveTick, setSaveTick] = useState(0)
  // `null` until Git answers, so the folder opened by default can be the first one with changes.
  const [marks, setMarks] = useState<ReadonlyMap<string, ChangeMark> | null>(null)
  const openedDefault = useRef(false)
  // The text file in the editor, which stays open when a file chosen next has no text.
  const editing = useRef<string | null>(restored?.path ?? null)
  const appliedRevision = useRef(restored?.revision)
  const uploadFolder = useRef('')
  const uploadInputRef = useRef<HTMLInputElement | null>(null)
  const environmentState = useSessionEnvironment(sessionId, `${reloadTick}:${tab.visible}`, fetcher)
  const environment = environmentState.status === 'environment' ? environmentState.environment : undefined
  // Nothing is listed until the lookup answers, so a bound Session never flashes Host files.
  const lookupReady = environmentState.status === 'host' || environment !== undefined
  const lookupError = environmentState.status === 'not-running'
    ? t('files.error.environmentNotRunning')
    : environmentState.status === 'error' ? t('files.error.environment') : null
  const worldKey = environment !== undefined ? environment.environmentId : environmentState.status === 'host' ? 'host' : undefined
  const previousWorld = useRef(restored?.world)
  const canMakeFolders = environment === undefined || environment.capabilities.mkdir || createDirectory !== undefined
  const canDelete = environment === undefined || environment.capabilities.delete || deleteEntry !== undefined
  const canRename = renameEntry !== undefined
  const canUpload = uploadBytes !== undefined
  const canDownload = downloadBytes !== undefined

  const shown = doc !== null && doc.path === selectedPath ? doc : null
  const isDirty = shown !== null && shown.draft !== shown.saved
  const draftKey = useCallback((path: string): string => `${sessionId}\n${worldKey ?? ''}\n${path}`, [sessionId, worldKey])
  const hasDraft = (path: string): boolean => drafts.get(draftKey(path)) !== undefined
  const unstored = shown !== null && drafts.held(draftKey(shown.path))
  const crowding = unstored ? drafts.oldest(draftKey(shown.path)) : []

  useEffect(() => {
    setDismissedLookupError(null)
  }, [lookupError, reloadTick])

  useEffect(() => actions.bindCommands({ refresh: () => { setReloadTick(tick => tick + 1) } }), [actions])

  // Apply updated navigation params (e.g. from Start search bar or Document Preview Edit action).
  useEffect(() => {
    if (appliedRevision.current === tab.navigation.revision) return
    appliedRevision.current = tab.navigation.revision
    const next = readFilesNavParams(tab.navigation.params)
    if (next.query !== undefined) setFilter(next.query)
    if (next.path !== undefined) setSelectedPath(next.path)
  }, [tab.navigation.revision, tab.navigation.params])

  // Rebinding at a turn boundary swaps the world the tab reads; entries of the old world must not linger.
  useEffect(() => {
    if (worldKey === undefined) return
    if (previousWorld.current !== undefined && previousWorld.current !== worldKey) {
      setListings({})
      setSelectedPath(null)
      setDoc(null)
    }
    previousWorld.current = worldKey
  }, [worldKey])

  useEffect(() => {
    views.set(viewKey, { path: selectedPath, revision: tab.navigation.revision, world: previousWorld.current })
  })

  const loadDirectory = useCallback(async (dirPath: string, signal: AbortSignal): Promise<void> => {
    let listing: WorkspaceDirectoryListing
    if (environment === undefined) {
      listing = await listDirectory(sessionId, dirPath, signal)
    } else {
      const response = await fetchEnvironmentList(sessionId, dirPath, signal, fetcher)
      if (!response.ok) throw new Error(response.error)
      listing = { path: dirPath === '.' ? '' : dirPath, entries: response.entries, truncated: false }
    }
    if (signal.aborted) return
    setListings(prev => ({ ...prev, [dirPath]: listing }))
  }, [environment, fetcher, listDirectory, sessionId])

  useEffect(() => {
    if (!lookupReady) return undefined
    const controller = new AbortController()
    setLoadingTree(true)
    setError(null)
    const dirs = [...expanded]
    void Promise.all(dirs.map(dir => loadDirectory(dir, controller.signal)))
      .catch((cause: unknown) => {
        if (controller.signal.aborted) return
        setError(t('files.error.list'), cause)
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoadingTree(false)
      })
    return () => { controller.abort() }
  }, [expanded, loadDirectory, lookupReady, reloadTick, t])

  useEffect(() => {
    if (selectedPath === null) editing.current = null
    if (selectedPath === null || !lookupReady) return
    const controller = new AbortController()
    setLoadingFile(true)
    setError(null)
    setSavedNotice(false)
    const read = environment === undefined
      ? readFileText(sessionId, selectedPath, controller.signal)
      : fetchEnvironmentRead(sessionId, selectedPath, controller.signal, fetcher)
        .then((response): WorkspaceFileContent => {
          if (response.ok) return { complete: true, text: response.text }
          if (response.code === 'file-too-large') return { complete: false, text: '', lines: 0 }
          throw new Error(response.error)
        })
    void read
      .then((file) => {
        if (controller.signal.aborted) return
        if (file === undefined) {
          setSelectedPath(editing.current)
          // The preview tab can replace this body before the state above is committed. The effect above has recorded
          // the view on every commit, so there is one to correct.
          views.set(viewKey, { ...(views.get(viewKey) as FilesView), path: editing.current })
          openPreview(sessionId, selectedPath)
          return
        }
        const stored = file.complete ? drafts.get(draftKey(selectedPath)) : undefined
        editing.current = selectedPath
        setDoc({
          path: selectedPath,
          saved: file.text,
          draft: stored?.text ?? file.text,
          base: stored?.base ?? file.text,
          version: file.complete ? file.version : undefined,
          partial: file.complete ? undefined : file.lines,
        })
      })
      .catch((cause: unknown) => {
        if (controller.signal.aborted) return
        setError(t('files.error.read'), cause)
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoadingFile(false)
      })
    return () => { controller.abort() }
  }, [
    draftKey, drafts, environment, fetcher, lookupReady, openPreview, readFileText, sessionId, selectedPath, reloadTick, t, viewKey, views,
  ])

  useEffect(() => {
    if (!lookupReady) return undefined
    if (environment !== undefined) {
      setMarks(NO_MARKS)
      return undefined
    }
    const controller = new AbortController()
    fetchGitStatus(sessionId, controller.signal, fetcher).then((status) => {
      if (controller.signal.aborted) return
      if (!status.ok || !status.isRepo) {
        setMarks(NO_MARKS)
        return
      }
      const found = new Map<string, ChangeMark>()
      for (const entry of [...status.staged, ...status.unstaged, ...status.untracked]) {
        // A staged addition with later edits stays an addition.
        if (found.get(entry.path) !== 'A') found.set(entry.path, changeMark(entry.status))
      }
      setMarks(found)
    }, (_unavailable: unknown) => {
      // Change letters are an annotation: without a Git answer the tree lists the files unmarked.
      if (!controller.signal.aborted) setMarks(NO_MARKS)
    })
    return () => { controller.abort() }
  }, [environment, fetcher, lookupReady, reloadTick, saveTick, sessionId, tab.visible])

  useEffect(() => {
    const root = listings['.']
    if (openedDefault.current || root === undefined || marks === null) return
    openedDefault.current = true
    const folders = root.entries.filter(entry => entry.type === 'directory' && entry.name !== '.git')
      .map(entry => entry.name).sort((left, right) => left.localeCompare(right))
    const changed = [...marks.keys()]
    const first = folders.find(name => changed.some(path => path.startsWith(`${name}/`))) ?? folders[0]
    if (first !== undefined) setExpanded(prev => new Set([...prev, first]))
  }, [listings, marks])

  // The open file's folders are open, so its row is visible.
  useEffect(() => {
    if (selectedPath === null) return
    const parts = selectedPath.split('/').slice(0, -1)
    if (parts.length === 0) return
    setExpanded((prev) => {
      const folders = parts.map((_, index) => parts.slice(0, index + 1).join('/'))
      return folders.every(folder => prev.has(folder)) ? prev : new Set([...prev, ...folders])
    })
  }, [selectedPath])

  const toggleDir = (dirPath: string): void => {
    setExpanded((prev) => {
      const next = new Set(prev)
      if (next.has(dirPath)) next.delete(dirPath)
      else next.add(dirPath)
      return next
    })
  }

  const handleSave = useCallback(async (): Promise<void> => {
    if (shown === null || saving || shown.partial !== undefined) return
    const { path, draft, version } = shown
    setSaving(true)
    setError(null)
    setSavedNotice(false)
    try {
      let written: string | undefined
      if (writeFile !== undefined) {
        const options = version === undefined ? {} : { expectedVersion: version }
        written = (await writeFile(sessionId, path, draft, options, new AbortController().signal)).version
      } else {
        const res = await postWorkbenchFile({
          sessionId,
          op: 'write',
          path,
          content: draft,
        }, undefined, fetcher)
        if (!res.ok) {
          setError(t('files.error.save'), res.error)
          return
        }
      }
      // Text typed while the write was in flight stays a draft over the written text.
      const later = drafts.get(draftKey(path))
      if (later === undefined || later.text === draft) drafts.delete(draftKey(path))
      else drafts.set(draftKey(path), { text: later.text, base: draft })
      setDoc(current => current?.path === path ? { ...current, saved: draft, base: draft, version: written } : current)
      setSavedNotice(true)
      setSaveTick(tick => tick + 1)
    } catch (cause: unknown) {
      if (cause instanceof StaleFileError) setError(t('files.error.stale'), cause)
      else setError(t('files.error.save'), cause)
    } finally {
      setSaving(false)
    }
  }, [draftKey, drafts, fetcher, saving, sessionId, shown, t, writeFile])

  const handleEditorKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
      event.preventDefault()
      void handleSave()
    }
  }

  const handleCreateSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    const target = createPath.trim()
    if (target.length === 0 || createMode === null) return
    setError(null)
    try {
      let createdPath = target
      if (createMode === 'file' && writeFile !== undefined) {
        await writeFile(sessionId, target, '', { createIfAbsent: true }, new AbortController().signal)
      } else if (createMode === 'folder' && createDirectory !== undefined) {
        const created = await createDirectory(sessionId, target, new AbortController().signal)
        createdPath = created.path || target
      } else {
        const res = await postWorkbenchFile({
          sessionId,
          op: createMode === 'file' ? 'create' : 'mkdir',
          path: target,
          ...(createMode === 'file' ? { content: '' } : {}),
        }, undefined, fetcher)
        if (!res.ok) {
          setError(t('files.error.create'), res.error)
          return
        }
        createdPath = res.path
      }
      setCreateMode(null)
      setCreatePath('')
      setReloadTick(tick => tick + 1)
      if (createMode === 'file') setSelectedPath(createdPath)
    } catch (cause: unknown) {
      setError(t('files.error.create'), cause)
    }
  }

  const handleRenameSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    if (selectedPath === null || renameEntry === undefined) return
    const nextPath = renameTarget.trim()
    if (nextPath.length === 0 || nextPath === selectedPath) {
      setRenaming(false)
      return
    }
    setError(null)
    try {
      const renamed = await renameEntry(sessionId, selectedPath, nextPath, new AbortController().signal)
      setRenaming(false)
      setRenameTarget('')
      // The renamed file is the same file, so its unsaved edits move with it.
      const to = renamed.path || nextPath
      const held = drafts.get(draftKey(selectedPath))
      if (held !== undefined) {
        drafts.set(draftKey(to), held)
        drafts.delete(draftKey(selectedPath))
      }
      setSelectedPath(to)
      setReloadTick(tick => tick + 1)
    } catch (cause: unknown) {
      if (cause instanceof FileExistsError) setError(t('files.error.exists', { path: nextPath }))
      else setError(t('files.error.rename'), cause)
    }
  }

  const uploadFailure = (cause: unknown): void => {
    setError(t('files.error.upload'), cause)
  }

  const handleUploadChange = async (event: ChangeEvent<HTMLInputElement>): Promise<void> => {
    // Clearing the field empties its live file list, so the files are copied first.
    const files = [...event.target.files ?? []]
    event.target.value = ''
    if (files.length === 0 || uploadBytes === undefined) return
    setError(null)
    const folder = uploadFolder.current
    const clashes: TakenUpload[] = []
    let uploaded = false
    for (const file of files) {
      let base64: string | undefined
      try {
        base64 = bytesToBase64(new Uint8Array(await file.arrayBuffer()))
        await uploadBytes(sessionId, joinPath(folder, file.name), base64, new AbortController().signal)
        uploaded = true
      } catch (cause: unknown) {
        if (cause instanceof FileExistsError && base64 !== undefined) clashes.push({ folder, name: file.name, base64 })
        else uploadFailure(cause)
      }
    }
    if (uploaded) setReloadTick(tick => tick + 1)
    // An earlier selection may still be uploading or waiting for its answer.
    if (clashes.length > 0) setTaken(held => [...held, ...clashes])
  }

  /** Upload under the first numbered name that is free. */
  const uploadBeside = async (upload: NonNullable<typeof uploadBytes>, file: TakenUpload): Promise<void> => {
    for (let number = 2; number <= NUMBERED_NAMES; number += 1) {
      try {
        const path = joinPath(file.folder, numberedName(file.name, number))
        await upload(sessionId, path, file.base64, new AbortController().signal)
        return
      } catch (cause: unknown) {
        if (!(cause instanceof FileExistsError)) throw cause
      }
    }
    throw new Error(t('files.error.upload'))
  }

  const resolveTaken = async (choice: 'replace' | 'keepBoth'): Promise<void> => {
    const files = taken
    setTaken([])
    if (uploadBytes === undefined) return
    setError(null)
    for (const file of files) {
      try {
        if (choice === 'keepBoth') await uploadBeside(uploadBytes, file)
        else await uploadBytes(sessionId, joinPath(file.folder, file.name), file.base64, new AbortController().signal, true)
      } catch (cause: unknown) {
        uploadFailure(cause)
      }
    }
    setReloadTick(tick => tick + 1)
  }

  const handleDownload = async (): Promise<void> => {
    if (selectedPath === null || downloadBytes === undefined) return
    setError(null)
    try {
      const downloaded = await downloadBytes(sessionId, selectedPath, new AbortController().signal)
      const blob = new Blob([new Uint8Array(downloaded.data)], { type: 'application/octet-stream' })
      const url = URL.createObjectURL(blob)
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = selectedPath.split('/').at(-1) || 'download'
      anchor.click()
      URL.revokeObjectURL(url)
    } catch (cause: unknown) {
      setError(t('files.error.download'), cause)
    }
  }

  const handleDelete = async (path: string): Promise<void> => {
    setError(null)
    try {
      if (deleteEntry !== undefined) {
        await deleteEntry(sessionId, path, false, new AbortController().signal)
      } else {
        const res = await postWorkbenchFile({
          sessionId,
          op: 'delete',
          path,
        }, undefined, fetcher)
        if (!res.ok) {
          setError(t('files.error.delete'), res.error)
          return
        }
      }
      drafts.delete(draftKey(path))
      setSelectedPath(null)
      setDoc(null)
      setReloadTick(tick => tick + 1)
    } catch (cause: unknown) {
      setError(t('files.error.delete'), cause)
    }
  }

  const treeNodes = useMemo(() => {
    const out: TreeNode[] = []
    const needle = filter.trim().toLowerCase()
    const walk = (dirPath: string, depth: number): void => {
      const listing = listings[dirPath]
      if (listing === undefined) return
      const sorted = [...listing.entries].sort((left, right) => {
        if (left.type === 'directory' && right.type !== 'directory') return -1
        if (left.type !== 'directory' && right.type === 'directory') return 1
        return left.name.localeCompare(right.name)
      })
      for (const entry of sorted) {
        if (entry.name === '.git') continue
        const entryPath = dirPath === '.' ? entry.name : `${dirPath}/${entry.name}`
        if (needle.length === 0 || entryPath.toLowerCase().includes(needle)) {
          out.push({ path: entryPath, name: entry.name, type: entry.type, depth })
        }
        if (entry.type === 'directory' && expanded.has(entryPath)) {
          walk(entryPath, depth + 1)
        }
      }
    }
    walk('.', 0)
    return out
  }, [expanded, filter, listings])

  const startCreate = (mode: 'file' | 'folder', folder: string): void => {
    setCreateMode(mode)
    setCreatePath(folder === '' ? '' : `${folder}/`)
  }
  const startUpload = (folder: string): void => {
    uploadFolder.current = folder
    uploadInputRef.current?.click()
  }
  const rootListing = listings['.']
  // Without a root listing the tree has nothing to keep on screen, so the failure takes its place.
  const activeLookupError = lookupError !== null && lookupError !== dismissedLookupError ? lookupError : null
  const bannerError = error ?? activeLookupError
  const lookupCause = environmentState.status === 'error' ? causeText(environmentState.message) : ''
  const bannerCause = error === null ? lookupCause : failure?.cause ?? ''
  const unlisted = rootListing === undefined && (lookupError !== null || (error !== null && !loadingTree))
    ? lookupError ?? error
    : null
  const emptyRoot = rootListing !== undefined && rootListing.entries.every(entry => entry.name === '.git')
  const showEmptyFolder = unlisted === null
    && !(loadingTree && Object.keys(listings).length === 0)
    && treeNodes.length === 0
    && filter.trim().length === 0
    && emptyRoot
  const treeActions = (folder: string): kit.MenuEntry[] => [
    { id: 'new-file', label: t('files.newFile'), icon: FilePlus2, onSelect: () => { startCreate('file', folder) } },
    ...canMakeFolders
      ? [{ id: 'new-folder', label: t('files.newFolder'), icon: FolderPlus, onSelect: () => { startCreate('folder', folder) } }]
      : [],
    ...canUpload ? [{ id: 'upload', label: t('files.upload'), icon: Upload, onSelect: () => { startUpload(folder) } }] : [],
    { id: 'refresh', label: t('files.refresh'), icon: RefreshCw, onSelect: () => { setReloadTick(tick => tick + 1) } },
  ]
  /** Actions for a row act inside its folder; elsewhere they act beside the open file. */
  const menuFor = (target: HTMLElement): kit.MenuEntry[] => {
    // A text field keeps the browser's own menu.
    if (target.closest('input') !== null) return []
    const row = target.closest<HTMLElement>('[data-tree-path]')
    const path = row?.dataset['treePath']
    if (path === undefined) return treeActions(selectedPath === null ? '' : parentOf(selectedPath))
    return treeActions(row?.dataset['treeType'] === 'directory' ? path : parentOf(path))
  }
  const editorValue = useMemo(() => toEditorText(shown?.draft ?? ''), [shown?.draft])
  const draftLines = useMemo(() => editorValue.split('\n'), [editorValue])

  return (
    <div className={css.tabShell} data-workbench-files="">
      {deleting !== null && (
        <ConfirmDialog
          title={t('files.deleteTitle')}
          confirmLabel={t('files.delete')}
          cancelLabel={t('files.createCancel')}
          closeLabel={t('files.createCancel')}
          onClose={() => { setDeleting(null) }}
          onConfirm={() => {
            setDeleting(null)
            void handleDelete(deleting)
          }}
        >
          {t('files.deleteConsequence', { path: deleting })}
        </ConfirmDialog>
      )}
      {reverting && shown !== null && (
        <ConfirmDialog
          title={t('files.leaveTitle')}
          confirmLabel={t('files.leaveConfirm')}
          cancelLabel={t('files.createCancel')}
          closeLabel={t('files.createCancel')}
          onClose={() => { setReverting(false) }}
          onConfirm={() => {
            setReverting(false)
            drafts.delete(draftKey(shown.path))
            setDoc({ ...shown, draft: shown.saved, base: shown.saved })
          }}
        >
          {t('files.leaveConsequence', { path: shown.path })}
        </ConfirmDialog>
      )}

      {taken.length > 0 && (
        <Dialog
          title={t('files.upload.takenTitle')}
          closeLabel={t('files.createCancel')}
          onClose={() => { setTaken([]) }}
          footer={(
            <>
              <Button variant="ghost" onClick={() => { setTaken([]) }}>{t('files.createCancel')}</Button>
              <Button variant="danger-text" onClick={() => { void resolveTaken('replace') }}>{t('files.upload.replace')}</Button>
              <Button variant="primary" data-autofocus onClick={() => { void resolveTaken('keepBoth') }}>
                {t('files.upload.keepBoth')}
              </Button>
            </>
          )}
        >
          {t('files.upload.takenBody', { files: taken.map(file => joinPath(file.folder, file.name)).join(', ') })}
        </Dialog>
      )}

      {environment !== undefined && (
        <div className={css.contextLine} data-workbench-files-root="environment">
          {t('files.environmentRoot', { provider: environment.provider, path: environment.workspacePath })}
        </div>
      )}

      {unlisted === null && bannerError !== null && (
        <>
          <ErrorBar
            key={bannerError}
            onDismiss={() => {
              if (error !== null) setError(null)
              else if (lookupError !== null) setDismissedLookupError(lookupError)
            }}
          >
            {bannerError}
          </ErrorBar>
          <Cause cause={bannerCause} label={t('summary.errorDetails')} />
        </>
      )}

      <div
        className={css.filesBody}
        data-has-file={selectedPath !== null}
        data-folder-empty={showEmptyFolder || undefined}
        data-workbench-files-root={environmentState.status === 'host' ? 'host' : undefined}
      >
        <kit.ContextMenu items={menuFor}>
          <div className={css.treePane} data-folder-empty={showEmptyFolder || undefined}>
            <div className={css.searchRow}>
              <SearchField
                className={css.fileSearch ?? ''}
                value={filter}
                onChange={setFilter}
                placeholder={t('files.filterPlaceholder')}
                ariaLabel={t('files.filterAria')}
                clearLabel={t('search.clear')}
              />
              {/* Touch screens have no right click or menu key. */}
              <span className={css.touchActions}>
                <kit.Menu
                  items={treeActions(selectedPath === null ? '' : parentOf(selectedPath))}
                  trigger={({ ref, ...trigger }) => (
                    <Button ref={ref} size="xs" aria-label={t('files.actions')} {...trigger}
                      icon={<Ellipsis size={16} aria-hidden="true" />} />
                  )}
                />
              </span>
            </div>
            {canUpload && (
              <input
                ref={uploadInputRef}
                type="file"
                multiple
                hidden
                onChange={(event) => { void handleUploadChange(event) }}
              />
            )}

            {createMode !== null && (
              <form className={css.createBar} onSubmit={(event) => { void handleCreateSubmit(event) }}>
                <Input
                  type="text"
                  autoFocus
                  className={css.filterInput ?? ''}
                  value={createPath}
                  onChange={(event) => { setCreatePath(event.target.value) }}
                  placeholder={createMode === 'file' ? t('files.createPlaceholderFile') : t('files.createPlaceholderFolder')}
                  aria-label={createMode === 'file' ? t('files.newFile') : t('files.newFolder')}
                />
                <Button type="submit" variant="secondary" size="xs">{t('files.createConfirm')}</Button>
                <Button size="xs" onClick={() => { setCreateMode(null); setCreatePath('') }}>
                  {t('files.createCancel')}
                </Button>
              </form>
            )}

            {unlisted !== null
              ? (
                <>
                  <ErrorState
                    compact centered illustration="folder" title={t('files.listErrorTitle')} desc={unlisted} retryLabel={t('files.retry')}
                    onRetry={() => { setReloadTick(tick => tick + 1) }}
                  />
                  <Cause cause={lookupError === null ? failure?.cause ?? '' : lookupCause} label={t('summary.errorDetails')} />
                </>
              )
              : loadingTree && Object.keys(listings).length === 0
                ? <SkeletonRows label={t('files.loading')} />
                : treeNodes.length === 0
                  ? filter.trim().length > 0 || !emptyRoot
                    ? <p className={css.treeNote} tabIndex={0}>{filter.trim().length > 0 ? t('files.noMatches') : t('files.emptyDir')}</p>
                    : (
                      <div className={css.folderEmpty} tabIndex={0}>
                        <EmptyState
                          compact centered illustration="folder" title={t('files.emptyDir')} body={t('files.emptyDirBody')}
                          action={(
                            <Button variant="primary" size="sm" onClick={() => { startCreate('file', '') }}>{t('files.newFile')}</Button>
                          )}
                          secondary={canUpload
                            ? <Button size="sm" onClick={() => { startUpload('') }}>{t('files.upload')}</Button>
                            : undefined}
                        />
                      </div>
                    )
                  : treeNodes.map((node) => {
                    const isFolder = node.type === 'directory'
                    const isOpen = isFolder && expanded.has(node.path)
                    const mark = isFolder ? undefined : marks?.get(node.path)
                    return (
                      <button
                        key={node.path}
                        type="button"
                        className={css.treeItem}
                        // A file's row has no chevron; its glyph starts where a sibling folder's name would.
                        style={{ paddingLeft: `${8 + node.depth * 22}px` }}
                        aria-expanded={isFolder ? isOpen : undefined}
                        aria-current={selectedPath === node.path || undefined}
                        data-tree-path={node.path}
                        data-tree-type={node.type}
                        onClick={() => {
                          if (isFolder) toggleDir(node.path)
                          else setSelectedPath(node.path)
                        }}
                      >
                        {isFolder
                          ? (
                            <>
                              {isOpen ? <ChevronDown size={12} aria-hidden="true" /> : <ChevronRight size={12} aria-hidden="true" />}
                              {isOpen ? <FolderOpen size={14} aria-hidden="true" /> : <Folder size={14} aria-hidden="true" />}
                            </>
                          )
                          : <FileCode2 size={14} aria-hidden="true" />}
                        <span className={css.treeLabel}>{node.name}</span>
                        {!isFolder && hasDraft(node.path) && <span className={css.dirtyDot} title={t('files.unsaved')} />}
                        {mark !== undefined && <span className={css.changeMark} data-mark={mark}>{mark}</span>}
                      </button>
                    )
                  })}
          </div>
        </kit.ContextMenu>

        <div className={css.editorPane}>
          {selectedPath === null
            ? unlisted === null && !emptyRoot && (
              <EmptyState compact centered illustration="docs" title={t('files.emptyTitle')} body={t('files.selectFile')} />
            )
            : (
              <>
                <div className={css.editorHeader}>
                  <FileCode2 size={14} aria-hidden="true" />
                  <span className={css.editorPath}>
                    {isDirty && <span className={css.dirtyDot} title={t('files.unsaved')} />}
                    <span>{selectedPath}</span>
                  </span>
                  <div className={css.toolbarGroup}>
                    {savedNotice && !isDirty && <span className={css.statusText}>{t('files.saved')}</span>}
                    <Button
                      variant="primary"
                      size="xs"
                      icon={<Save size={12} aria-hidden="true" />}
                      disabled={!isDirty || saving}
                      onClick={() => { void handleSave() }}
                      data-workbench-file-save=""
                    >
                      {saving ? t('files.saving') : t('files.save')}
                    </Button>
                    {canRename && (
                      <IconButton icon={Pencil} size="xs" label={t('files.rename')}
                        onClick={() => { setRenaming(true); setRenameTarget(selectedPath) }} />
                    )}
                    {canDownload && (
                      <IconButton icon={Download} size="xs" label={t('files.download')}
                        onClick={() => { void handleDownload() }} />
                    )}
                    {canDelete && (
                      <IconButton icon={Trash2} size="xs" label={t('files.delete')}
                        onClick={() => { setDeleting(selectedPath) }} />
                    )}
                    {isDirty && (
                      <IconButton icon={Undo2} size="xs" label={t('files.revert')} onClick={() => { setReverting(true) }} />
                    )}
                    <IconButton icon={X} size="xs" label={t('files.close')} onClick={() => { setSelectedPath(null) }} />
                  </div>
                </div>
                {renaming && (
                  <form className={css.createBar} onSubmit={(event) => { void handleRenameSubmit(event) }}>
                    <Input
                      type="text"
                      className={css.filterInput ?? ''}
                      value={renameTarget}
                      onChange={(event) => { setRenameTarget(event.target.value) }}
                      placeholder={t('files.renamePlaceholder')}
                      aria-label={t('files.rename')}
                    />
                    <Button type="submit" variant="secondary" size="xs">{t('files.renameConfirm')}</Button>
                    <Button size="xs" onClick={() => { setRenaming(false); setRenameTarget('') }}>
                      {t('files.createCancel')}
                    </Button>
                  </form>
                )}

                {unstored && (
                  <div className={css.errorBanner} role="status">
                    {crowding.length === 0
                      ? t('files.draftHeld')
                      : t('files.draftFull', { files: crowding.map(key => key.split('\n').at(-1)).join(', ') })}
                    {crowding.length > 0 && (
                      <Button variant="secondary" size="xs" onClick={() => {
                        drafts.makeRoom(crowding, draftKey(shown.path))
                        setDoc({ ...shown })
                      }}>
                        {t('files.draftDrop')}
                      </Button>
                    )}
                  </div>
                )}
                {!loadingFile && shown?.partial !== undefined && (
                  <div className={css.errorBanner} role="status">
                    {shown.partial === 0 ? t('files.tooLarge') : t('files.tooLargeReadOnly', { lines: shown.partial })}
                  </div>
                )}
                {shown !== null && shown.base !== shown.saved && (
                  <div className={css.errorBanner} role="status">{t('files.draftStale')}</div>
                )}
                {loadingFile || shown === null || shown.partial === 0
                  ? <div className={css.emptyState}>{loadingFile && <SkeletonRows label={t('files.loadingFile')} />}</div>
                  : (
                    <div className={css.editor}>
                      <div className={css.editorSheet}>
                        {/* The hidden copy gives each numbered line the height its text wraps to in the field above it. */}
                        <div aria-hidden="true">
                          {draftLines.map((line, index) => (
                            <div key={index} className={css.editorLine}>
                              <span className={css.lineNumber}>{index + 1}</span>
                              <span className={css.lineMirror}>{line === '' ? ' ' : line}</span>
                            </div>
                          ))}
                        </div>
                        <textarea
                          className={css.editorTextarea}
                          value={editorValue}
                          readOnly={shown.partial !== undefined}
                          onChange={(event) => {
                            const draft = applyEditorText(shown.draft, event.target.value)
                            if (draft === shown.saved) drafts.delete(draftKey(shown.path))
                            else drafts.set(draftKey(shown.path), { text: draft, base: shown.base })
                            setDoc({ ...shown, draft, base: draft === shown.saved ? shown.saved : shown.base })
                            if (savedNotice) setSavedNotice(false)
                          }}
                          onKeyDown={handleEditorKeyDown}
                          aria-label={t('files.editorAria')}
                          spellCheck={false}
                          data-workbench-file-editor=""
                        />
                      </div>
                    </div>
                  )}
              </>
            )}
        </div>
      </div>
    </div>
  )
}

/**
 * Tab chip title for {@link WorkspaceFilesTab}.
 * @param props - sidebar tab title props.
 * @returns icon and localized Open File label.
 */
export function WorkspaceFilesTitle(props: PropsRuntime<'sidebar.right.pane.tab.title'> & PropsLocale<typeof NS>): ReactNode {
  const { t } = props
  return <><Folder size={16} aria-hidden="true" /><span>{t('tab.files')}</span></>
}

/**
 * Document-preview header toolbar action opening the previewed file in the workbench editor.
 * @param props - document preview action props with `absolutePath`.
 * @returns compact Edit button.
 */
export function EditDocumentAction(props: EditDocumentActionProps): ReactNode {
  const { sessionId, absolutePath, openInFilesEditor, t } = props
  return (
    <Button
      size="xs"
      icon={<Pencil size={12} aria-hidden="true" />}
      title={t('files.action.editTooltip')}
      aria-label={t('files.action.editTooltip')}
      onClick={() => { openInFilesEditor(sessionId, absolutePath) }}
    >
      {t('files.action.edit')}
    </Button>
  )
}
