/**
 * Persistent top-right window chrome cluster anchored in `shell.overlay`.
 * Keeps the right-sidebar toggle and its leading workbench controls at fixed
 * viewport coordinates before and after toggling panels or switching pages.
 */
import { useState, type ReactNode } from 'react'
import type { ShortcutCatalogEntry } from '@moonweaveai/orsus-client-shortcuts/client'
import { IconPanelRightOutlineRegular, Tooltip } from '@moonweaveai/orsus-client-ui-primitives'
import type {
  HostObservable, InjectFace, PropsLocale, PropsRenderSlots, PropsRuntime,
} from '@moonweaveai/orsus-client-ui-slots'
import type {} from '@moonweaveai/orsus-client-ui-layout/client'
import type {} from '../contract/slots.ts'
import css from './SidebarRightChrome.module.css'

/** Injected state and toggle callbacks for {@link SidebarRightChrome}. */
export interface SidebarRightChromeInjected {
  /** Toggle the right sidebar open or closed, provisioning a Session when none is mounted yet. */
  readonly toggleSidebar: () => Promise<void> | void
  /** Reactive expansion state and keyboard shortcut catalog. */
  readonly hooks: {
    readonly expanded: HostObservable<boolean>
    readonly shortcuts: HostObservable<readonly ShortcutCatalogEntry[]>
  }
}

/** Full props of {@link SidebarRightChrome}. */
export type SidebarRightChromeProps =
  & PropsRuntime<'shell.overlay'>
  & PropsRenderSlots<'sidebar.right.chrome.leading'>
  & PropsLocale<'sidebarRight'>
  & InjectFace<SidebarRightChromeInjected>

/**
 * Render the invariant top-right chrome cluster: workbench triggers and right-sidebar toggle.
 * Pages other than the Conversation show the toggle only while the right sidebar is open, so it can be closed there.
 * @param props - injected expansion hook, shortcut catalog, toggle callback, child slot renderer, and copy.
 * @returns the fixed-position top-right chrome container.
 */
export function SidebarRightChrome({
  useExpanded,
  useShortcuts,
  toggleSidebar,
  renderSlot,
  usePanelInfo,
  useSessions,
  t,
}: SidebarRightChromeProps): ReactNode {
  const expanded = useExpanded(value => value)
  const onPage = usePanelInfo(info => info.activePanelId !== null)
  const showToggle = expanded || !onPage
  // The panel belongs to a Session. Until the first Session list arrives, the Session a reload restores is unknown, and
  // opening the panel would create an empty one.
  const listPending = useSessions(sessions => sessions.phase === 'pending')
  const shortcut = useShortcuts(entries => entries.find(entry => entry.id === 'sidebar.right.toggle'))
  const [pending, setPending] = useState(false)
  const tooltipLabel = expanded ? t('chrome.collapse') : t('chrome.expand')
  const ariaLabel = expanded ? t('chrome.collapseAria') : t('chrome.expandAria')

  const handleToggle = (): void => {
    setPending(true)
    void (async () => {
      try {
        await toggleSidebar()
      } catch (error: unknown) {
        console.error('Right sidebar toggle failed:', error)
      } finally {
        setPending(false)
      }
    })()
  }

  return (
    <div className={css.chrome} data-sidebar-right-chrome="" data-toggle-hidden={showToggle ? undefined : ''}>
      <div className={css.leading} data-sidebar-right-chrome-leading="">
        {renderSlot('sidebar.right.chrome.leading', {})}
      </div>
      {showToggle && (
        <Tooltip label={tooltipLabel} shortcutKeys={shortcut?.keys} side="bottom" delayMs={500}>
          <button
            type="button"
            className={css.toggleButton}
            aria-label={ariaLabel}
            aria-expanded={expanded}
            aria-keyshortcuts={shortcut?.aria}
            data-sidebar-right-toggle=""
            disabled={pending || listPending}
            onClick={handleToggle}
          >
            <IconPanelRightOutlineRegular />
          </button>
        </Tooltip>
      )}
    </div>
  )
}
