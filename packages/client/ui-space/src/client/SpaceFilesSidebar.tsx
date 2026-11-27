/** The sidebar's inline directory tree of the current Space's linked folders. */
import type { PropsRuntime } from '@moonweaveai/dsh-client-ui-slots'
import { IconFolderOpenOutlineRegular, Tooltip } from '@moonweaveai/dsh-client-ui-primitives'
import type {} from '@moonweaveai/dsh-client-ui-sidebar/client'
import type { SpaceInjected } from './index.ts'
import { SpaceProjectTree } from './SpaceProjectTree.tsx'
import css from './SpaceProjectTree.module.css'

/** Space values and commands used by the sidebar file tree. */
export type SpaceFilesSidebarProps = Pick<PropsRuntime<'sidebar.navigation'>, 'wide' | 'dismissDrawer' | 'usePanelInfo'>
  & Pick<SpaceInjected, 'useSpace' | 'actions' | 't'> & {
    readonly useFilesTreeOpen: <T>(select: (open: boolean) => T) => T
    readonly setFilesTreeOpen: (open: boolean) => void
    /** Show the Files workbench. */
    readonly openFiles: () => void
    /** Open the Space's linked-folder settings. */
    readonly manageFolders: () => void
  }

/**
 * Render the Files section, or only the workbench button in the collapsed rail.
 * @param props - sidebar geometry, authorized Space observation and navigation commands.
 * @returns the section while a Space is available.
 */
export function SpaceFilesSidebar({ wide, dismissDrawer, usePanelInfo, useSpace, actions, t, useFilesTreeOpen,
  setFilesTreeOpen, openFiles, manageFolders }: SpaceFilesSidebarProps) {
  const screen = useSpace(value => value)
  const shown = usePanelInfo(value => value.activePanelId === 'space-files')
  const open = useFilesTreeOpen(value => value)
  const snapshot = screen.snapshot
  if (snapshot === null || snapshot.space.id !== screen.spaceId || snapshot.space.archived) return null
  const show = (): void => { openFiles(); dismissDrawer?.() }
  if (!wide) {
    return <div className={css.rail}><Tooltip portal label={t('files.openWorkbench')}>
      <button type="button" className={css.iconButton} aria-label={t('files.openWorkbench')}
        aria-current={shown ? 'page' : undefined} onClick={show}><IconFolderOpenOutlineRegular size={16} /></button>
    </Tooltip></div>
  }
  const mounts = snapshot.mounts.filter(mount => mount.status === 'active')
  const only = mounts.length === 1 ? mounts[0]?.label : undefined
  return <div className={css.sidebar}>
    <SpaceProjectTree screen={screen} actions={actions} t={t} active={shown} onOpen={show}
      onManage={() => { manageFolders(); dismissDrawer?.() }} onOpenWorkbench={show}
      title={only == null ? t('files.title') : t('files.sidebarTitle', { name: only })}
      open={open} onOpenChange={setFilesTreeOpen} />
  </div>
}
