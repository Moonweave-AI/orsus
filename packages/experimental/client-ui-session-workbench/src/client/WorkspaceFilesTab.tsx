/**
 * Workspace Files tree and UTF-8 editor tab (`kind: 'files'`) plus document preview `Edit` toolbar action.
 * Reads directory listings and files via `remote.workspaceFiles` and saves mutations via `POST api/workbench.file`.
 * @module @moonweaveai/cantilune-experimental-client-ui-session-workbench/client/WorkspaceFilesTab
 */

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from 'react'
import {
  ChevronDown,
  ChevronRight,
  FileCode2,
  FilePlus2,
  Folder,
  FolderOpen,
  FolderPlus,
  Pencil,
  RefreshCw,
  Save,
  Trash2,
} from 'lucide-react'
import type { WorkspaceDirectoryListing, WorkspaceFileText } from '@moonweaveai/cantilune-api-workspace-files/types'
import type { InjectFace, PropsLocale, PropsRuntime } from '@moonweaveai/cantilune-client-ui-slots'
import type { SessionId } from '@moonweaveai/cantilune-session/types'
import { fetchEnvironmentList, fetchEnvironmentRead, postWorkbenchFile, type WorkbenchFetch } from './api.ts'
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

/** Services injected into {@link WorkspaceFilesTab}. */
export interface WorkspaceFilesInjected {
  /** List direct children of a workspace directory via Host `workspaceFiles.list`. */
  readonly listDirectory: (sessionId: SessionId, path: string, signal: AbortSignal) => Promise<WorkspaceDirectoryListing>
  /** Read UTF-8 file text via Host `workspaceFiles.read`. */
  readonly readFileText: (sessionId: SessionId, path: string, signal: AbortSignal) => Promise<WorkspaceFileText>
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
  const path = typeof record['path'] === 'string' ? record['path'] : undefined
  return {
    ...(query === undefined ? {} : { query }),
    ...(path === undefined ? {} : { path }),
  }
}

/**
 * Render the Workspace Files tree and integrated UTF-8 editor tab.
 * @param props - Session scope, tab metadata, localized copy, and file read/list services.
 * @returns workspace explorer and editor with `⌘S` save.
 */
export function WorkspaceFilesTab(props: WorkspaceFilesTabProps): ReactNode {
  const { sessionId, useTabInfo, listDirectory, readFileText, fetcher, t } = props
  const { tab } = useTabInfo()
  const navParams = readFilesNavParams(tab.navigation.params)

  const [filter, setFilter] = useState(navParams.query ?? '')
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set(['.']))
  const [listings, setListings] = useState<Readonly<Record<string, WorkspaceDirectoryListing>>>({})
  const [loadingTree, setLoadingTree] = useState(true)
  const [selectedPath, setSelectedPath] = useState<string | null>(navParams.path ?? null)
  const [savedContent, setSavedContent] = useState('')
  const [draftContent, setDraftContent] = useState('')
  const [loadingFile, setLoadingFile] = useState(false)
  const [saving, setSaving] = useState(false)
  const [savedNotice, setSavedNotice] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [createMode, setCreateMode] = useState<'file' | 'folder' | null>(null)
  const [createPath, setCreatePath] = useState('')
  const [reloadTick, setReloadTick] = useState(0)
  const environmentState = useSessionEnvironment(sessionId, `${reloadTick}:${tab.visible}`, fetcher)
  const environment = environmentState.status === 'environment' ? environmentState.environment : undefined
  // Nothing is listed until the lookup answers, so a bound Session never flashes Host files.
  const lookupReady = environmentState.status === 'host' || environment !== undefined
  const lookupError = environmentState.status === 'not-running'
    ? t('files.error.environmentNotRunning')
    : environmentState.status === 'error' ? (environmentState.message || t('files.error.environment')) : null
  const worldKey = environment !== undefined ? environment.environmentId : environmentState.status === 'host' ? 'host' : undefined
  const previousWorld = useRef<string | undefined>(undefined)
  const canMakeFolders = environment === undefined || environment.capabilities.mkdir
  const canDelete = environment === undefined || environment.capabilities.delete

  const isDirty = selectedPath !== null && draftContent !== savedContent

  // Apply updated navigation params (e.g. from Start search bar or Document Preview Edit action).
  useEffect(() => {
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
      setSavedContent('')
      setDraftContent('')
    }
    previousWorld.current = worldKey
  }, [worldKey])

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
        setError(cause instanceof Error ? cause.message : t('files.error.list'))
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoadingTree(false)
      })
    return () => { controller.abort() }
  }, [expanded, loadDirectory, lookupReady, reloadTick, t])

  useEffect(() => {
    if (selectedPath === null || !lookupReady) return
    const controller = new AbortController()
    setLoadingFile(true)
    setError(null)
    setSavedNotice(false)
    const read = environment === undefined
      ? readFileText(sessionId, selectedPath, controller.signal)
      : fetchEnvironmentRead(sessionId, selectedPath, controller.signal, fetcher).then((response) => {
        if (!response.ok) throw new Error(response.error)
        return response
      })
    void read
      .then((file) => {
        if (controller.signal.aborted) return
        setSavedContent(file.text)
        setDraftContent(file.text)
      })
      .catch((cause: unknown) => {
        if (controller.signal.aborted) return
        setError(cause instanceof Error ? cause.message : t('files.error.read'))
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoadingFile(false)
      })
    return () => { controller.abort() }
  }, [environment, fetcher, lookupReady, readFileText, sessionId, selectedPath, reloadTick, t])

  const toggleDir = (dirPath: string): void => {
    setExpanded((prev) => {
      const next = new Set(prev)
      if (next.has(dirPath)) next.delete(dirPath)
      else next.add(dirPath)
      return next
    })
  }

  const handleSave = useCallback(async (): Promise<void> => {
    if (selectedPath === null || saving) return
    setSaving(true)
    setError(null)
    setSavedNotice(false)
    try {
      const res = await postWorkbenchFile({
        sessionId,
        op: 'write',
        path: selectedPath,
        content: draftContent,
      }, undefined, fetcher)
      if (!res.ok) {
        setError(res.error || t('files.error.save'))
        return
      }
      setSavedContent(draftContent)
      setSavedNotice(true)
    } catch (cause: unknown) {
      setError(cause instanceof Error ? cause.message : t('files.error.save'))
    } finally {
      setSaving(false)
    }
  }, [draftContent, fetcher, saving, selectedPath, sessionId, t])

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
      const res = await postWorkbenchFile({
        sessionId,
        op: createMode === 'file' ? 'create' : 'mkdir',
        path: target,
        ...(createMode === 'file' ? { content: '' } : {}),
      }, undefined, fetcher)
      if (!res.ok) {
        setError(res.error || t('files.error.create'))
        return
      }
      setCreateMode(null)
      setCreatePath('')
      setReloadTick(tick => tick + 1)
      if (createMode === 'file') setSelectedPath(res.path)
    } catch (cause: unknown) {
      setError(cause instanceof Error ? cause.message : t('files.error.create'))
    }
  }

  const handleDelete = async (): Promise<void> => {
    if (selectedPath === null) return
    setError(null)
    try {
      const res = await postWorkbenchFile({
        sessionId,
        op: 'delete',
        path: selectedPath,
      }, undefined, fetcher)
      if (!res.ok) {
        setError(res.error || t('files.error.delete'))
        return
      }
      setSelectedPath(null)
      setSavedContent('')
      setDraftContent('')
      setReloadTick(tick => tick + 1)
    } catch (cause: unknown) {
      setError(cause instanceof Error ? cause.message : t('files.error.delete'))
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

  return (
    <div className={css.tabShell} data-workbench-files="">
      <div className={css.toolbar}>
        <div className={css.toolbarGroup}>
          {lookupReady && (
            <span className={css.branchPill} data-workbench-files-root={environment === undefined ? 'host' : 'environment'}>
              {environment === undefined ? t('files.rootLabel') : t('files.environmentRoot', { provider: environment.provider, path: environment.workspacePath })}
            </span>
          )}
        </div>
        <div className={css.toolbarGroup}>
          <button
            type="button"
            className={css.iconBtn}
            title={t('files.newFile')}
            aria-label={t('files.newFile')}
            onClick={() => { setCreateMode('file'); setCreatePath('') }}
          >
            <FilePlus2 size={14} />
          </button>
          {canMakeFolders && (
            <button
              type="button"
              className={css.iconBtn}
              title={t('files.newFolder')}
              aria-label={t('files.newFolder')}
              onClick={() => { setCreateMode('folder'); setCreatePath('') }}
            >
              <FolderPlus size={14} />
            </button>
          )}
          <button
            type="button"
            className={css.iconBtn}
            title={t('files.refresh')}
            aria-label={t('files.refresh')}
            onClick={() => { setReloadTick(tick => tick + 1) }}
          >
            <RefreshCw size={14} />
          </button>
        </div>
      </div>

      {(error ?? lookupError) !== null && <div className={css.errorBanner} role="alert">{error ?? lookupError}</div>}

      <div className={css.filesBody}>
        <div className={css.treePane}>
          <div className={css.filterBar}>
            <input
              type="text"
              className={css.filterInput}
              value={filter}
              onChange={(event) => { setFilter(event.target.value) }}
              placeholder={t('files.filterPlaceholder')}
              aria-label={t('files.filterAria')}
            />
          </div>

          {createMode !== null && (
            <form className={css.createBar} onSubmit={(event) => { void handleCreateSubmit(event) }}>
              <input
                type="text"
                className={css.filterInput}
                value={createPath}
                onChange={(event) => { setCreatePath(event.target.value) }}
                placeholder={createMode === 'file' ? t('files.createPlaceholderFile') : t('files.createPlaceholderFolder')}
                aria-label={createMode === 'file' ? t('files.newFile') : t('files.newFolder')}
              />
              <button type="submit" className={css.toolbarBtn}>{t('files.createConfirm')}</button>
              <button
                type="button"
                className={css.toolbarBtn}
                onClick={() => { setCreateMode(null); setCreatePath('') }}
              >
                {t('files.createCancel')}
              </button>
            </form>
          )}

          <div className={css.treeScroll}>
            {loadingTree && Object.keys(listings).length === 0
              ? <div className={css.emptyState}>{t('files.loading')}</div>
              : treeNodes.length === 0
                ? <div className={css.emptyState}>{filter.trim().length > 0 ? t('files.noMatches') : t('files.emptyDir')}</div>
                : treeNodes.map((node) => {
                  const isOpen = expanded.has(node.path)
                  return (
                    <button
                      key={node.path}
                      type="button"
                      className={css.treeItem}
                      style={{ paddingLeft: `${8 + node.depth * 14}px` }}
                      data-selected={selectedPath === node.path ? 'true' : undefined}
                      onClick={() => {
                        if (node.type === 'directory') toggleDir(node.path)
                        else setSelectedPath(node.path)
                      }}
                    >
                      {node.type === 'directory'
                        ? (
                          <>
                            {isOpen ? <ChevronDown size={13} aria-hidden="true" /> : <ChevronRight size={13} aria-hidden="true" />}
                            {isOpen ? <FolderOpen size={14} aria-hidden="true" /> : <Folder size={14} aria-hidden="true" />}
                          </>
                        )
                        : <FileCode2 size={14} aria-hidden="true" />}
                      <span className={css.treeLabel}>{node.name}</span>
                    </button>
                  )
                })}
          </div>
        </div>

        <div className={css.editorPane}>
          {selectedPath === null
            ? <div className={css.emptyState}>{t('files.selectFile')}</div>
            : (
              <>
                <div className={css.editorHeader}>
                  <span className={css.editorPath}>
                    {isDirty && <span className={css.dirtyDot} title={t('files.unsaved')} />}
                    <span>{selectedPath}</span>
                  </span>
                  <div className={css.toolbarGroup}>
                    {savedNotice && !isDirty && <span className={css.statusText}>{t('files.saved')}</span>}
                    <button
                      type="button"
                      className={css.toolbarBtn}
                      disabled={!isDirty || saving}
                      onClick={() => { void handleSave() }}
                      data-workbench-file-save=""
                    >
                      <Save size={12} aria-hidden="true" />
                      <span>{saving ? t('files.saving') : t('files.save')}</span>
                    </button>
                    {canDelete && (
                      <button
                        type="button"
                        className={css.iconBtn}
                        title={t('files.delete')}
                        aria-label={t('files.delete')}
                        onClick={() => { void handleDelete() }}
                      >
                        <Trash2 size={13} />
                      </button>
                    )}
                  </div>
                </div>

                {loadingFile
                  ? <div className={css.emptyState}>{t('files.loadingFile')}</div>
                  : (
                    <textarea
                      className={css.editorTextarea}
                      value={draftContent}
                      onChange={(event) => {
                        setDraftContent(event.target.value)
                        if (savedNotice) setSavedNotice(false)
                      }}
                      onKeyDown={handleEditorKeyDown}
                      aria-label={t('files.editorAria')}
                      spellCheck={false}
                      data-workbench-file-editor=""
                    />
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
  return <><FileCode2 size={14} aria-hidden="true" /><span>{t('tab.files')}</span></>
}

/**
 * Document-preview header toolbar action opening the previewed file in the workbench editor.
 * @param props - document preview action props with `absolutePath`.
 * @returns compact Edit button.
 */
export function EditDocumentAction(props: EditDocumentActionProps): ReactNode {
  const { sessionId, absolutePath, openInFilesEditor, t } = props
  return (
    <button
      type="button"
      className={css.toolbarBtn}
      title={t('files.action.editTooltip')}
      aria-label={t('files.action.editTooltip')}
      onClick={() => { openInFilesEditor(sessionId, absolutePath) }}
    >
      <Pencil size={12} aria-hidden="true" />
      <span>{t('files.action.edit')}</span>
    </button>
  )
}
