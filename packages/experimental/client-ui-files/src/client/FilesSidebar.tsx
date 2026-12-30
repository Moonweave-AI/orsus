/** Sidebar section of the Files page: a header with explorer toolbar actions and the file tree. */

import type { WorkspaceLocation } from '@moonweaveai/orsus-api-remotes/client'
import { FILES_PANEL_ID, type GlobalStandardProps } from '@moonweaveai/orsus-client-ui-slots'
import { FolderOpen } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { k } from './cx.ts'
import { FilesExplorer } from './Explorer.tsx'
import { AddFilesMenu, LinkedFiles, OriginalFolder } from './LinkedFiles.tsx'
import { UploadDialog, useExternalFileDrop, useMountFolder, type ImportEntry } from './Extra.tsx'
import { currentSpaceId, FilesProvider, runtime, type Translate } from './runtime.tsx'
import { getFs, setFsState, useFs, useOpenDirs, useSyncMountedFolder } from './store.ts'
import { syncFiles } from './sync.ts'
import { DRAWER_COVERS_PAGE_BELOW } from './viewport.ts'
import {
  deviceLabelOf,
  folderBaseName,
  formatWorkingFolderHeader,
  isSyncedHostSpaceFolder,
  useWorkingFolder,
  WorkingFolderTreeSection,
} from './working-folder.tsx'

const defaultUsePanelInfo: GlobalStandardProps['usePanelInfo'] = selector => selector({ activePanelId: FILES_PANEL_ID })

/**
 * Render the Files section with its tree and the inline dialogs.
 * @param props.t - translator of the `files` namespace.
 * @param props.wide - false in the collapsed rail, which shows nothing.
 * @param props.usePanelInfo - framework hook reporting the active main panel; defaults to active for standalone renders.
 * @param props.dismissDrawer - closes the narrow-window drawer after a file or folder is opened.
 * @param props.signedIn - false without a Space member identity: the header opens the page, and nothing lists or creates.
 * @returns the section.
 */
export function FilesSidebar({ t, wide = true, usePanelInfo = defaultUsePanelInfo, signedIn = true, dismissDrawer }: {
  t: Translate
  dismissDrawer?: (() => void) | undefined
  wide?: boolean
  signedIn?: boolean
  usePanelInfo?: GlobalStandardProps['usePanelInfo']
}) {
  const filesPanelActive = usePanelInfo(info => info.activePanelId === FILES_PANEL_ID)
  if (signedIn) {
    return <FilesProvider t={t}><Section wide={wide} panelActive={filesPanelActive} dismissDrawer={dismissDrawer} /></FilesProvider>
  }
  if (!wide) return null
  const fallbackLabel = (() => {
    try {
      return runtime().t('localFiles')
    } catch (_unboundErr) {
      return t('localFiles')
    }
  })()
  return (
    <section className={k('sidebarSection sec')} aria-label={t('files')}>
      <div className={k('sec-h')}><Title label={fallbackLabel} hoverTitle={fallbackLabel} /></div>
    </section>
  )
}

function Title({ label, hoverTitle, locationKind = 'host' }: {
  readonly label: string
  readonly hoverTitle: string
  readonly locationKind?: WorkspaceLocation['kind'] | undefined
}) {
  const { openFilesPage } = runtime()
  return (
    <button
      type="button"
      className={k('sec-t')}
      title={hoverTitle}
      data-files-sidebar-header
      data-files-location={locationKind}
      onClick={() => { openFilesPage() }}
    >
      <FolderOpen size={14} />
      <span className={k('sec-t-label')} data-files-header-title>{label}</span>
    </button>
  )
}

function Section({ wide, panelActive, dismissDrawer }: {
  wide: boolean
  panelActive: boolean
  dismissDrawer: (() => void) | undefined
}) {
  const rt = runtime()
  const { t, ws } = rt
  const mountFolder = useMountFolder()
  const workingFolder = useWorkingFolder()
  const s = useFs()
  const [, setDirs] = useOpenDirs()
  const scope = rt.memberScope?.() ?? (workingFolder !== undefined && rt.linkedDirectories !== undefined ? 'working-folder' : undefined)
  const [uploadState, setUploadState] = useState<{ dir: string | null; entries?: readonly ImportEntry[]; autoStart?: boolean } | null>(null)
  const [collapsed, setCollapsed] = useState(false)
  useEffect(() => { setCollapsed(false) }, [s.mountedFolder?.id, s.edit, workingFolder?.path])
  const space = currentSpaceId()
  const synced = useRef<{ ws: typeof ws; space: string } | null>(null)
  const activeLocationKind = workingFolder?.location.kind ?? s.mountedFolder?.location?.kind ?? 'host'
  const canReconcileHost = activeLocationKind === 'host' && workingFolder?.phase !== 'pending'
  useEffect(() => {
    void ws.load('file')
    void ws.load('file_access')
    void ws.load('tab')
    if (canReconcileHost && (synced.current?.ws !== ws || synced.current.space !== space)) {
      synced.current = { ws, space }
      void syncFiles()
    }
  }, [ws, space, canReconcileHost])
  useSyncMountedFolder({ rt, mountedFolder: s.mountedFolder, fileCount: s.fs.length, space, panelActive })
  const section = useRef<HTMLElement>(null)
  const dialogOpen = s.dlg !== null
  /** Set while a dialog that closed the drawer is open. */
  const closedDrawer = useRef(false)
  useEffect(() => {
    if (dialogOpen) {
      // Only an open drawer that covers the page is closed: a closed sidebar column is inert.
      if (dismissDrawer === undefined || window.innerWidth >= DRAWER_COVERS_PAGE_BELOW) return
      if (section.current === null || section.current.closest('[inert]') !== null) return
      closedDrawer.current = true
      dismissDrawer()
    } else if (closedDrawer.current) {
      closedDrawer.current = false
      // The tree row that opened the dialog is out of reach now; the control that reopens the drawer is not.
      document.querySelector<HTMLElement>('[data-shell-leading] button')?.focus()
    }
    // The drawer closes once when the dialog opens, whatever identity the callback has afterwards.
  }, [dialogOpen])
  const syncedHostSpace = isSyncedHostSpaceFolder(workingFolder, s.mountedFolder)
  const ro = s.role === 'viewer' || (syncedHostSpace && s.mountedFolder?.access === 'read')
  const openDropUpload = (entries: readonly ImportEntry[], dir: string | null) => {
    if (ro || !syncedHostSpace || entries.length === 0) return
    if (dir !== null) setDirs(d => (d.includes(dir) ? d : [...d, dir]))
    setUploadState({ dir, entries, autoStart: true })
  }
  const extDrop = useExternalFileDrop({
    state: s,
    onAcceptedDrop: (e) => {
      const targetEl = e.target instanceof HTMLElement ? e.target.closest<HTMLElement>('[data-fid]') : null
      const fid = targetEl?.dataset.fid
      const node = fid ? s.fs.find(f => f.id === fid) : undefined
      const targetDir = node ? (node.kind === 'folder' ? node.id : node.parent) : null
      return (entries) => { openDropUpload(entries, targetDir) }
    },
  })
  if (!wide) return null
  const canMountFolder = rt.mountLocalFolder !== undefined || rt.openFolderSettings !== undefined
  const headerInfo = (() => {
    if (workingFolder !== undefined) {
      const device = deviceLabelOf(workingFolder.location, t)
      const folderLabel = workingFolder.path !== undefined ? folderBaseName(workingFolder.path) : t('chooseFolder')
      return formatWorkingFolderHeader(folderLabel, device, workingFolder.path)
    }
    if (s.mountedFolder !== null) {
      const device = deviceLabelOf(s.mountedFolder.location, t)
      const isManagedUuid = s.mountedFolder.managedRoot === true
        || /[/\\]workspaces[/\\][a-f0-9-]{36}[/\\]?$/iu.test(s.mountedFolder.path)
      const folderLabel = isManagedUuid
        ? t('managedFiles')
        : (s.mountedFolder.title.trim() || folderBaseName(s.mountedFolder.path))
      return formatWorkingFolderHeader(folderLabel, device, isManagedUuid ? undefined : s.mountedFolder.path)
    }
    return { label: t('localFiles'), title: t('localFiles') }
  })()
  const dismissAfterOpen = () => {
    if (window.innerWidth < DRAWER_COVERS_PAGE_BELOW && section.current?.closest('[inert]') === null) dismissDrawer?.()
  }
  const targetParentForCreate = (): string | null => {
    if (!s.selected) return null
    const sel = s.fs.find(f => f.id === s.selected)
    if (!sel) return null
    return sel.kind === 'folder' ? sel.id : sel.parent
  }
  const startCreateFromMenu = (type: 'file' | 'folder') => {
    const parent = targetParentForCreate()
    if (parent !== null) setDirs(d => (d.includes(parent) ? d : [...d, parent]))
    setFsState({ edit: { kind: 'new', type, parent } })
  }
  return (
    <section
      ref={section}
      className={k('sidebarSection sec')}
      aria-label={t('files')}
      {...extDrop}
    >
      <div className={k('sec-h')}>
        <Title label={headerInfo.label} hoverTitle={headerInfo.title} locationKind={activeLocationKind} />
        <AddFilesMenu
          readOnly={ro || !syncedHostSpace}
          viewerOnly={s.role === 'viewer'}
          canLinkFolder
          onNewFile={() => { startCreateFromMenu('file') }}
          onNewFolder={() => { startCreateFromMenu('folder') }}
          onImportCopies={() => { setUploadState({ dir: targetParentForCreate() }) }}
          onLinkFolder={() => {
            if (canMountFolder) {
              void mountFolder().then((linked) => { if (linked && !getFs().linkedFolder) dismissAfterOpen() })
            } else {
              setUploadState({ dir: null })
            }
          }}
        />
      </div>
      <div className={k('sec-b')}>
        {workingFolder !== undefined && !syncedHostSpace ? (
          <WorkingFolderTreeSection
            folder={workingFolder}
            readOnly={s.role === 'viewer'}
            onChooseFolder={canMountFolder ? () => { void mountFolder() } : undefined}
            onOpened={dismissAfterOpen}
          />
        ) : (
          <>
            {s.mountedFolder && <OriginalFolder key={s.mountedFolder.id} folder={s.mountedFolder} readOnly={s.role === 'viewer'}
              onOpened={dismissAfterOpen} expanded={!collapsed} onToggle={() => { setCollapsed(!collapsed) }}
              onDropExternal={(entries) => { openDropUpload(entries, null) }} />}
            <div hidden={!!s.mountedFolder && collapsed} className={s.mountedFolder ? k('linkBranch') : undefined}>
              <FilesExplorer
                panelActive={panelActive}
                onOpened={dismissDrawer}
                onRequestImport={(dir) => { setUploadState({ dir }) }}
                onDropExternal={openDropUpload}
              />
            </div>
          </>
        )}
        {scope && <LinkedFiles panelActive={panelActive} key={scope} scope={scope}
          selected={s.linkedFolder ?? s.mountedFolder} readOnly={s.role === 'viewer'} onOpened={dismissAfterOpen} />}
        {uploadState && !ro && syncedHostSpace && (
          <UploadDialog
            s={s}
            dir={uploadState.dir}
            initialEntries={uploadState.entries}
            autoStart={uploadState.autoStart}
            onClose={() => { setUploadState(null) }}
          />
        )}
      </div>
    </section>
  )
}
