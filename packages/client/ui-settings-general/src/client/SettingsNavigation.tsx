/** Global settings entry sharing the account menu's settings shell. */
import { IconSettingsOutlineRegular, Tooltip } from '@moonweaveai/dsh-client-ui-primitives'
import type { PropsLocale, PropsRuntime } from '@moonweaveai/dsh-client-ui-slots'
import type {} from '@moonweaveai/dsh-client-ui-sidebar/client'
import css from './SettingsNavigation.module.css'

/**
 * Open the shared settings dialog from the navigation pane.
 * @param props - column geometry, settings action and localized copy.
 * @returns the settings row or rail icon.
 */
export function SettingsNavigation({ wide, open, t, usePanelInfo }: PropsRuntime<'sidebar.actions'> & PropsLocale<'settings'> & { open: () => void }) {
  const selected = usePanelInfo(state => state.activePanelId === 'settings')
  return <Tooltip label={t('shortcut.open')} disabled={wide}>
    <button type="button" className={css.row} data-wide={wide} aria-current={selected ? 'page' : undefined} aria-label={t('shortcut.open')} onClick={open}>
      <IconSettingsOutlineRegular size={16} />{wide && <span>{t('title')}</span>}
    </button>
  </Tooltip>
}
