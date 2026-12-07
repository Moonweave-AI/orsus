/** Sidebar entry to the live command palette and its effective keyboard binding. */
import { IconSearchOutlineRegular, Tooltip } from '@moonweaveai/cantilune-client-ui-primitives'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@moonweaveai/cantilune-client-ui-slots'
import type { ShortcutCatalogEntry } from '@moonweaveai/cantilune-client-shortcuts/client'
import type {} from '@moonweaveai/cantilune-client-ui-sidebar/client'
import css from './SidebarCommand.module.css'

type Props = PropsRuntime<'sidebar.command'> & PropsLocale<'command-palette'> & InjectFace<{
  open: () => void
  hooks: { shortcuts: HostObservable<readonly ShortcutCatalogEntry[]> }
}>

/**
 * Open the palette from the expanded sidebar or compact rail.
 * @param props - sidebar geometry, live shortcut catalog and palette action.
 * @returns the flat command row.
 */
export function SidebarCommand({ wide, open, dismissDrawer, useShortcuts, t }: Props) {
  const shortcut = useShortcuts(rows => rows.find(row => row.id === 'session.search'))
  return <Tooltip label={t('sidebar.search')} shortcutKeys={shortcut?.keys} disabled={wide} portal>
    <button type="button" className={css.command} data-wide={wide} aria-label={t('sidebar.search')}
      aria-keyshortcuts={shortcut?.aria} onClick={() => { dismissDrawer?.(); open() }}>
      <IconSearchOutlineRegular size={14} />
      {wide && <><span className={css.label}>{t('sidebar.search')}</span>
        {shortcut && <kbd className={css.keys} aria-hidden="true">{shortcut.keys.join('')}</kbd>}</>}
    </button>
  </Tooltip>
}
