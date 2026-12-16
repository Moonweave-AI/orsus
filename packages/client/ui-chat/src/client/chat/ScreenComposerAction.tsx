/** Composer toolbar affordance ("Do it on my screen") shown on desktop-capable surfaces. */

import { IconFollowsystemOutlineRegular } from '@moonweaveai/orsus-client-ui-primitives'
import type { InjectFace, PropsLocale, PropsRuntime } from '@moonweaveai/orsus-client-ui-slots'
import type { ScreenComposerView } from './computer-control-state.ts'
import css from './ScreenComposerAction.module.css'

/** Injected state and action for {@link ScreenComposerAction}. */
export interface ScreenComposerActionInjected {
  /** Open the desktop full-screen control bar for the current Session. */
  readonly openScreen: () => void
  readonly hooks: {
    readonly screenComposer: {
      getSnapshot(): ScreenComposerView
      subscribe(listener: () => void): () => void
    }
  }
}

/** Props passed to {@link ScreenComposerAction} through `conversation.input.right`. */
export type ScreenComposerActionProps =
  PropsRuntime<'conversation.input.right'>
  & PropsLocale<'chat'>
  & InjectFace<ScreenComposerActionInjected>

/**
 * Compact `"Do it on my screen"` button in the composer toolbar on desktop-capable surfaces.
 * Renders nothing when desktop screen control is unavailable.
 * @param props - Injected screen availability/active hook, open action, and chat translator.
 * @returns The toolbar button or `null`.
 */
export function ScreenComposerAction({ openScreen, useScreenComposer, t }: ScreenComposerActionProps) {
  const view = useScreenComposer(state => state)
  if (!view.available) return null

  const label = view.active ? t('composer.screen.active') : t('composer.screen.label')
  return (
    <button
      type="button"
      className={css.button}
      aria-label={t('composer.screen.aria')}
      aria-pressed={view.active}
      title={label}
      data-composer-screen-action
      data-screen-active={view.active ? 'true' : 'false'}
      onClick={openScreen}
    >
      <IconFollowsystemOutlineRegular size={14} aria-hidden="true" />
      <span className={css.label}>{label}</span>
      {view.active && <span className={css.dot} data-screen-active-dot="true" aria-hidden="true" />}
    </button>
  )
}
