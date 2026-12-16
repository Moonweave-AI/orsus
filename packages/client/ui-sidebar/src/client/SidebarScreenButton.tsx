/** Subtle desktop sidebar footer button triggering the full-screen control bar with active indicator dot. */

import { IconFollowsystemOutlineRegular, Tooltip } from '@moonweaveai/orsus-client-ui-primitives'
import type { InjectFace, PropsLocale, PropsRuntime } from '@moonweaveai/orsus-client-ui-slots'
import type { SidebarScreenView } from './screen-source.ts'
import css from './SidebarScreenButton.module.css'

/** Registrant-private injected contract for the `sidebar.footer.action` screen control button. */
export interface SidebarScreenInjected {
  /** Open the desktop full-screen control bar. */
  readonly openScreen: () => void
  /** Reactive availability and active-session state bound to framework selector hooks. */
  readonly hooks: {
    readonly sidebarScreen: {
      getSnapshot(): SidebarScreenView
      subscribe(listener: () => void): () => void
    }
  }
}

/** Props passed to {@link SidebarScreenButton} through `sidebar.footer.action`. */
export type SidebarScreenButtonProps =
  PropsRuntime<'sidebar.footer.action'>
  & InjectFace<SidebarScreenInjected>
  & PropsLocale<'sidebar'>

/**
 * Subtle `"Use my screen"` button in the desktop sidebar footer. Renders nothing outside desktop-capable
 * surfaces and displays a live indicator dot whenever a full-screen control session is active.
 * @param props - Slot width flag, injected screen state/action, and sidebar translator.
 * @returns The footer button, rail icon button, or `null` when unavailable.
 */
export function SidebarScreenButton({ wide, openScreen, useSidebarScreen, t }: SidebarScreenButtonProps) {
  const view = useSidebarScreen(state => state)
  if (!view.available) return null

  const label = view.active ? t('screen.useMyScreen.active') : t('screen.useMyScreen')
  const ariaLabel = view.active ? t('screen.useMyScreen.activeAria') : t('screen.useMyScreen.aria')

  if (!wide) {
    return (
      <Tooltip label={label} side="right">
        <button
          type="button"
          className={css.railButton}
          aria-label={ariaLabel}
          aria-pressed={view.active}
          data-sidebar-screen-button
          data-screen-active={view.active ? 'true' : 'false'}
          onClick={openScreen}
        >
          <span className={css.icon} aria-hidden="true">
            <IconFollowsystemOutlineRegular size={16} />
          </span>
          {view.active && <span className={css.railDot} data-screen-active-dot="true" aria-hidden="true" />}
        </button>
      </Tooltip>
    )
  }

  return (
    <button
      type="button"
      className={css.button}
      aria-label={ariaLabel}
      aria-pressed={view.active}
      data-sidebar-screen-button
      data-screen-active={view.active ? 'true' : 'false'}
      onClick={openScreen}
    >
      <span className={css.icon} aria-hidden="true">
        <IconFollowsystemOutlineRegular size={15} />
      </span>
      <span className={css.label}>{label}</span>
      {view.active && <span className={css.activeDot} data-screen-active-dot="true" aria-hidden="true" />}
    </button>
  )
}
