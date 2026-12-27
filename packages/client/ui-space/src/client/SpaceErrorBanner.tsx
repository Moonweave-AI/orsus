/** Shared operation feedback for Space pages and card previews. */
import { ErrorBar } from '@moonweaveai/orsus-client-ui-primitives'
import type { SpaceScreen } from './store.ts'
import type { SpaceTranslate } from './SpacePage.tsx'

/**
 * Translate host diagnostics that contain internal workspace identifiers.
 * @param error - Host failure message.
 * @param t - active Space dictionary.
 * @param screen - current visible Space and directory bindings.
 * @returns user-facing explanation.
 */
export function spaceErrorText(error: string, t: SpaceTranslate, screen?: SpaceScreen): string {
  const directory = /workspace '([^']+)' is already mounted/u.exec(error)?.[1]
  if (directory !== undefined) {
    const owner = screen?.bindingsReady === true ? screen.spaces.find(space =>
      space.id !== screen.spaceId && screen.spaceWorkspaces?.[space.id]?.includes(directory)) : undefined
    return owner === undefined ? t('mount.taken') : t('mount.takenBy', { name: owner.title })
  }
  const duplicate = /A Space named '(.+)' already exists/u.exec(error)?.[1]
  if (duplicate !== undefined) return t('space.duplicateName', { name: duplicate })
  const named = /\b(?:space|page|revision|comment|agent|principal|run|view|mount|plan item|member|property) '[^']+'/iu
  return named.test(error) || /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/iu.test(error) ? t('space.actionError') : error
}

/**
 * Word a caught failure of a Host call without internal identifiers.
 * @param failure - caught value.
 * @param t - active Space dictionary.
 * @returns user-facing explanation.
 */
export function spaceFailureText(failure: unknown, t: SpaceTranslate): string {
  return spaceErrorText(failure instanceof Error ? failure.message : String(failure), t)
}

/**
 * Present one dismissible error without clearing the underlying operation state.
 * @param props - diagnostic, localizer and owner dismissal action.
 * @returns the alert with its close button.
 */
export function SpaceErrorBanner({ error, t, dismiss, screen }: {
  readonly screen: SpaceScreen
  readonly error: string
  readonly t: SpaceTranslate
  readonly dismiss: () => void
}) {
  return <ErrorBar resetKey={error} onDismiss={dismiss}>{spaceErrorText(error, t, screen)}</ErrorBar>
}
