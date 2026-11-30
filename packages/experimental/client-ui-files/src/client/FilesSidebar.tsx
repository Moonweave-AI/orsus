/** Sidebar section of the Files page: a header with a new-file button and the file tree. */

import { ChevronRight, FilePlus2 } from 'lucide-react'
import { useEffect } from 'react'
import { k } from './cx.ts'
import { FilesExplorer } from './Explorer.tsx'
import { Collapse, IconButton, I } from './kit.ts'
import { FilesProvider, runtime, type Translate } from './runtime.tsx'
import { setFsState, useOpenDirs, useSidebarOpen } from './store.ts'

/**
 * Render the Files section with its tree and the inline dialogs.
 * @param props.t - translator of the `files` namespace.
 * @param props.wide - false in the collapsed rail, which shows nothing.
 * @returns the section.
 */
export function FilesSidebar({ t, wide = true }: { t: Translate; wide?: boolean }) {
  return <FilesProvider t={t}><Section wide={wide} /></FilesProvider>
}

function Section({ wide }: { wide: boolean }) {
  const { t } = runtime()
  const [open, setOpen] = useSidebarOpen()
  const [, setDirs] = useOpenDirs()
  const { ws } = runtime()
  useEffect(() => { void ws.load('file') }, [ws])
  if (!wide) return null
  return (
    <section className={k('sec')} aria-label={t('files')}>
      <div className={k('sec-h')}>
        <button type="button" className={k('sec-t')} aria-expanded={open} onClick={() => { setOpen(!open) }}>
          <span className={k('sec-chev')} data-open={open}><I icon={ChevronRight} size={12} /></span>{t('files')}
        </button>
        <IconButton icon={FilePlus2} size="xs" label={t('newFile')} onClick={() => { setOpen(true); setDirs(d => d); setFsState({ edit: { kind: 'new', type: 'file', parent: null } }) }} />
      </div>
      <Collapse open={open}><div className={k('sec-b')}><FilesExplorer /></div></Collapse>
    </section>
  )
}
