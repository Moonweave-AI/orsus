/** Sidebar entry to the live command palette and its effective keyboard binding. */
import { IconSearchOutlineRegular, ShortcutKeys, Tooltip } from '@moonweaveai/dsh-client-ui-primitives'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@moonweaveai/dsh-client-ui-slots'
import type { ShortcutCatalogEntry } from '@moonweaveai/dsh-client-shortcuts/client'
import type {} from '@moonweaveai/dsh-client-ui-sidebar/client'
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
export function SidebarCommand({ wide, open, useShortcuts, t }: Props) {
  const shortcut = useShortcuts(rows => rows.find(row => row.id === 'session.search'))
  return <Tooltip label={t('sidebar.search')} shortcutKeys={shortcut?.keys} disabled={wide}>
    <button type="button" className={css.command} data-wide={wide} aria-label={t('sidebar.search')}
      aria-keyshortcuts={shortcut?.aria} onClick={open}>
      <IconSearchOutlineRegular size={16} />
      {wide && <><span className={css.label}>{t('sidebar.search')}</span>
        <span className={css.keys} aria-hidden="true"><ShortcutKeys keys={shortcut?.keys ?? []} /></span></>}
    </button>
  </Tooltip>
}
