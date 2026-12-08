/** Sidebar section of the Files page: a header with explorer toolbar actions and the file tree. */

import type { MainPanelId } from '@moonweaveai/orsus-client-ui-layout/client'
import type { GlobalStandardProps } from '@moonweaveai/orsus-client-ui-slots'
import { ChevronRight, ChevronsDownUp, FilePlus2, FolderOpen, FolderPlus, RefreshCw } from 'lucide-react'
import { useEffect, useRef } from 'react'
import { k } from './cx.ts'
import { FilesExplorer, useActiveFile } from './Explorer.tsx'
import { useMountFolder } from './Extra.tsx'
import { Collapse, IconButton, I } from './kit.ts'
import { currentSpaceId, FilesProvider, runtime, type Translate } from './runtime.tsx'
import { setFsState, useFs, useOpenDirs, useSidebarOpen } from './store.ts'

const FILES_PANEL_ID = 'space-files' as MainPanelId
const defaultUsePanelInfo: GlobalStandardProps['usePanelInfo'] = selector => selector({ activePanelId: FILES_PANEL_ID })

/**
 * Render the Files section with its tree and the inline dialogs.
 * @param props.t - translator of the `files` namespace.
 * @param props.wide - false in the collapsed rail, which shows nothing.
 * @param props.usePanelInfo - framework hook reporting the active main panel; defaults to active for standalone renders.
 * @returns the section.
 */
export function FilesSidebar({ t, wide = true, usePanelInfo = defaultUsePanelInfo }: {
  t: Translate
  wide?: boolean
  usePanelInfo?: GlobalStandardProps['usePanelInfo']
}) {
  const filesPanelActive = usePanelInfo(info => info.activePanelId === FILES_PANEL_ID)
  return <FilesProvider t={t}><Section wide={wide} panelActive={filesPanelActive} /></FilesProvider>
}

function Section({ wide, panelActive }: { wide: boolean; panelActive: boolean }) {
  const rt = runtime()
  const { t, ws } = rt
  const mountFolder = useMountFolder()
  const [open, setOpen] = useSidebarOpen()
  const [, setDirs] = useOpenDirs()
  const s = useFs()
  const active = useActiveFile()
  const space = currentSpaceId()
  const synced = useRef<{ ws: typeof ws; space: string } | null>(null)
  useEffect(() => {
    void ws.load('file')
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
  if (!wide) return null
  const ro = s.role === 'viewer'
  const canMountFolder = rt.mountLocalFolder !== undefined || rt.openFolderSettings !== undefined
  const targetParent = (): string | null => {
    const sel = s.selected ? s.fs.find(f => f.id === s.selected) : undefined
    if (sel) return sel.kind === 'folder' ? sel.id : sel.parent
    const act = active ? s.fs.find(f => f.id === active) : undefined
    return act ? act.parent : null
  }
  const startNew = (type: 'file' | 'folder') => {
    const parent = targetParent()
    setOpen(true)
    if (parent) setDirs(d => (d.includes(parent) ? d : [...d, parent]))
    setFsState({ edit: null, dlg: { kind: 'create', type, parent } })
  }
  const mountedLabel = s.mountedFolder === null
    ? null
    : (s.mountedFolder.title.trim() !== '' ? s.mountedFolder.title.trim() : s.mountedFolder.path)
  const showEmptyMountCta = canMountFolder && !ro && (s.noDirectory || (s.mountedFolder === null && s.fs.length === 0))
  return (
    <section className={k('sidebarSection sec')} aria-label={t('files')}>
      <div className={k('sec-h')}>
        <button type="button" className={k('sec-t')} aria-expanded={open} onClick={() => { setOpen(!open) }}>
          <span>{t('files')}</span>
          <span className={k('sec-chev')} data-open={open}><I icon={ChevronRight} size={11} /></span>
        </button>
        <span className={k('sidebarPlus')}>
          {canMountFolder && <IconButton icon={FolderOpen} size="xs" label={t('mountFolder')} disabled={ro} onClick={() => { void mountFolder() }} />}
          <IconButton icon={FilePlus2} size="xs" label={t('newFile')} disabled={ro} onClick={() => { startNew('file') }} />
          <IconButton icon={FolderPlus} size="xs" label={t('newFolder')} disabled={ro} onClick={() => { startNew('folder') }} />
          <IconButton icon={RefreshCw} size="xs" label={t('refreshFiles')} onClick={() => { void ws.act('syncFiles', {}) }} />
          <IconButton icon={ChevronsDownUp} size="xs" label={t('collapseAll')} onClick={() => { setDirs([]) }} />
        </span>
      </div>
      <Collapse open={open}>
        <div className={k('sec-b')}>
          {mountedLabel !== null && (
            <button
              type="button"
              className={k('fl-mount-badge')}
              title={s.mountedFolder?.path ?? mountedLabel}
              aria-label={t('activeFolder', { name: mountedLabel })}
              disabled={ro || !canMountFolder}
              onClick={() => { if (canMountFolder && !ro) void mountFolder() }}
            >
              <I icon={FolderOpen} size={12} />
              <span className={k('grow trunc')}>{mountedLabel}</span>
            </button>
          )}
          {showEmptyMountCta && (
            <button
              type="button"
              className={k('fl-mount-cta')}
              onClick={() => { void mountFolder() }}
            >
              <I icon={FolderOpen} size={13} />
              <span>{t('chooseLocalFolder')}</span>
            </button>
          )}
          <FilesExplorer panelActive={panelActive} />
        </div>
      </Collapse>
    </section>
  )
}
