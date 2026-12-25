/** Sidebar section of the Files page: a header with explorer toolbar actions and the file tree. */

import { FILES_PANEL_ID, type GlobalStandardProps } from '@moonweaveai/orsus-client-ui-slots'
import { FolderOpen, Plus, Trash2 } from 'lucide-react'
import { useEffect, useRef } from 'react'
import { k } from './cx.ts'
import { FilesExplorer } from './Explorer.tsx'
import { useMountFolder } from './Extra.tsx'
import { Button, IconButton, I } from './kit.ts'
import { currentSpaceId, FilesProvider, runtime, type Translate } from './runtime.tsx'
import { setFsState, useFs } from './store.ts'
import { DRAWER_COVERS_PAGE_BELOW } from './viewport.ts'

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
  return (
    <section className={k('sidebarSection sec')} aria-label={t('files')}>
      <div className={k('sec-h')}><Title /></div>
    </section>
  )
}

function Title({ mounted }: { mounted?: string | undefined }) {
  const { t, openFilesPage } = runtime()
  return (
    <button type="button" className={k('sec-t')} title={mounted} onClick={() => { openFilesPage() }}>
      <FolderOpen size={14} />
      <span>{t('localFiles')}</span>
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
  const s = useFs()
  const space = currentSpaceId()
  const synced = useRef<{ ws: typeof ws; space: string } | null>(null)
  useEffect(() => {
    void ws.load('file')
    void ws.load('file_access')
    void ws.load('tab')
    if (synced.current?.ws !== ws || synced.current.space !== space) {
      synced.current = { ws, space }
      void ws.act('syncFiles', {})
    }
  }, [ws, space])
  useEffect(() => {
    if (rt.getMountedFolder === undefined) return
    let activeReq = true
    void rt.getMountedFolder().then((folder) => {
      if (activeReq) setFsState({ mountedFolder: folder })
    }).catch(() => undefined)
    return () => { activeReq = false }
  }, [rt, space, s.fs.length])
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
  if (!wide) return null
  const ro = s.role === 'viewer'
  const canMountFolder = rt.mountLocalFolder !== undefined || rt.openFolderSettings !== undefined
  const mounted = s.mountedFolder === null ? undefined : s.mountedFolder.path
  const showEmptyMountCta = canMountFolder && !ro && (s.noDirectory || (s.mountedFolder === null && s.fs.length === 0))
  return (
    <section ref={section} className={k('sidebarSection sec')} aria-label={t('files')}>
      <div className={k('sec-h')}>
        <Title mounted={mounted} />
        <IconButton icon={Trash2} size="xs" label={t('recentlyDeleted')} onClick={() => { setFsState({ dlg: { kind: 'trash', id: '' } }) }} />
        <IconButton icon={Plus} size="xs" label={t('newFile')} disabled={ro} onClick={() => { setFsState({ edit: { kind: 'new', type: 'file', parent: null } }) }} />
      </div>
      <div className={k('sec-b')}>
        {showEmptyMountCta && (
          <Button variant="ghost" size="sm"
            className={k('fl-mount-cta')}
            onClick={() => { void mountFolder() }}
          >
            <I icon={FolderOpen} size={14} />
            <span>{t('chooseLocalFolder')}</span>
          </Button>
        )}
        <FilesExplorer panelActive={panelActive} onOpened={dismissDrawer} />
      </div>
    </section>
  )
}
