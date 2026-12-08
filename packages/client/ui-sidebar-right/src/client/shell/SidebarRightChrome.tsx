/**
 * Persistent top-right window chrome cluster anchored in `shell.overlay`.
 * Keeps the right-sidebar toggle and its leading workbench controls at fixed
 * viewport coordinates before and after toggling panels or switching pages.
 */
import { useState, type ReactNode } from 'react'
import type { ShortcutCatalogEntry } from '@moonweaveai/orsus-client-shortcuts/client'
import { Tooltip } from '@moonweaveai/orsus-client-ui-primitives'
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

/** Right-sidebar toggle glyph matching the closed outline and open filled-pane states. */
function RightSidebarGlyph({ open }: { readonly open: boolean }): ReactNode {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <rect x="2" y="2.5" width="12" height="11" rx="2" stroke="currentColor" strokeWidth="1.4" />
      {open
        ? <path d="M10.5 2.5H12C13.1046 2.5 14 3.39543 14 4.5V11.5C14 12.6046 13.1046 13.5 12 13.5H10.5V2.5Z" fill="currentColor" />
        : <line x1="10.5" y1="2.5" x2="10.5" y2="13.5" stroke="currentColor" strokeWidth="1.4" />}
    </svg>
  )
}

/**
 * Render the invariant top-right chrome cluster: workbench triggers and right-sidebar toggle.
 * @param props - injected expansion hook, shortcut catalog, toggle callback, child slot renderer, and copy.
 * @returns the fixed-position top-right chrome container.
 */
export function SidebarRightChrome({
  useExpanded,
  useShortcuts,
  toggleSidebar,
  renderSlot,
  t,
}: SidebarRightChromeProps): ReactNode {
  const expanded = useExpanded(value => value)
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
    <div className={css.chrome} data-sidebar-right-chrome="">
      <div className={css.leading} data-sidebar-right-chrome-leading="">
        {renderSlot('sidebar.right.chrome.leading', {})}
      </div>
      <Tooltip label={tooltipLabel} shortcutKeys={shortcut?.keys} side="bottom" delayMs={500}>
        <button
          type="button"
          className={css.toggleButton}
          aria-label={ariaLabel}
          aria-pressed={expanded}
          aria-keyshortcuts={shortcut?.aria}
          data-active={expanded ? 'true' : undefined}
          data-sidebar-right-toggle=""
          disabled={pending}
          onClick={handleToggle}
        >
          <RightSidebarGlyph open={expanded} />
        </button>
      </Tooltip>
    </div>
  )
}
