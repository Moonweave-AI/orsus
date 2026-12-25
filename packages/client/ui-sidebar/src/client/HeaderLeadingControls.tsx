/** Window-chrome controls for the fully hidden sidebar (frame shell.leading seat). */
import {
  Button, IconNewChatOutlineRegular, IconPanelLeftOutlineRegular, Tooltip,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { InjectFace, PropsLocale, PropsRenderSlots, PropsRuntime } from '@moonweaveai/orsus-client-ui-slots'
// Type-only: pulls the frame's shell.leading slot declaration.
import type {} from '@moonweaveai/orsus-client-ui-layout/client'
import type { SidebarRootInjected } from './contract/slots.ts'
import { SearchButton } from './SearchButton.tsx'
import css from './HeaderLeadingControls.module.css'

/** Full props of the shell.leading occupant. */
export type HeaderLeadingControlsProps =
  PropsRuntime<'shell.leading'>
  & PropsRenderSlots<'shell.leading.badge'>
  & InjectFace<SidebarRootInjected>
  & PropsLocale<'sidebar'>

/**
 * Sidebar-open and search controls, plus New Session on macOS, in the frame's leading seat. A drawer holds the
 * search itself, so the seat shows none beside it.
 * The frame mounts the seat only while the sidebar is out of view and owns its
 * placement: beside the macOS traffic lights, or in the page header's leading
 * position elsewhere, where the header carries only the sidebar control.
 * The sidebar control hosts the `shell.leading.badge` notification.
 * @param props - Injected sidebar actions plus the sidebar locale seat.
 * @returns the leading-seat controls.
 */
export function HeaderLeadingControls({
  toggleSidebar, startSession, openSearch, useShortcuts, useSearchEntry, renderSlot, t,
}: HeaderLeadingControlsProps) {
  const searchEntry = useSearchEntry(entry => entry)
  const searchShortcut = useShortcuts(rows => rows.find(row => row.id === 'session.search'))
  const shortcut = useShortcuts(rows => rows.find(row => row.id === 'sidebar.left.toggle'))
  const newShortcut = useShortcuts(rows => rows.find(row => row.id === 'session.new'))
  const darwin = document.documentElement.dataset.platform === 'darwin'
  return (
    <div className={css.controls}>
      <Tooltip label={t('toggle.open')} shortcutKeys={shortcut?.keys} delayMs={500}>
        <Button
          size="sm"
          className={css.iconButton}
          aria-label={t('toggle.open')}
          aria-keyshortcuts={shortcut?.aria}
          onClick={() => { toggleSidebar() }}
        >
          <IconPanelLeftOutlineRegular size={16} />
          {renderSlot('shell.leading.badge', {})}
        </Button>
      </Tooltip>
      <SearchButton entry={searchEntry} shortcut={searchShortcut} openSearch={openSearch} className={`${css.iconButton} ${css.search}`} />
      {darwin && <Tooltip label={t('session.new.label')} shortcutKeys={newShortcut?.keys} delayMs={500}>
        <Button
          size="sm"
          className={css.iconButton}
          aria-label={t('session.new.label')}
          aria-keyshortcuts={newShortcut?.aria}
          onClick={() => { startSession() }}
        >
          <IconNewChatOutlineRegular size={16} />
        </Button>
      </Tooltip>}
    </div>
  )
}
