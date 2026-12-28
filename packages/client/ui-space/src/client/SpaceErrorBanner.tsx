/** Shared operation feedback for Space pages and card previews. */
import { ErrorBar } from '@moonweaveai/orsus-client-ui-primitives'
import { en, zh } from './locales.ts'
import type { SpaceScreen } from './store.ts'
import type { SpaceTranslate } from './SpacePage.tsx'

let localizedCache: { readonly exact: ReadonlySet<string>; readonly patterns: readonly RegExp[] } | null = null

function isLocalizedMessage(text: string): boolean {
  if (text === '') return false
  if (localizedCache === null) {
    const exact = new Set<string>()
    const patterns: RegExp[] = []
    for (const entry of [...Object.values(en), ...Object.values(zh)]) {
      if (entry === '') continue
      if (!entry.includes('{')) {
        exact.add(entry)
        continue
      }
      const stripped = entry.replace(/\{[a-zA-Z0-9_]+\}/gu, '')
      const cjk = (stripped.match(/\p{Script=Han}/gu) ?? []).length
      const latin = (stripped.match(/[A-Za-z]/gu) ?? []).length
      if (cjk * 2 + latin < 10) continue
      const escaped = entry
        .replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
        .replace(/\\\{[a-zA-Z0-9_]+\\\}/gu, '[\\s\\S]+')
      patterns.push(new RegExp(`^${escaped}$`, 'u'))
    }
    localizedCache = { exact, patterns }
  }
  return localizedCache.exact.has(text) || localizedCache.patterns.some(pattern => pattern.test(text))
}

/**
 * Translate host diagnostics into localized notices. Messages naming internal identifiers are replaced;
 * other untranslated messages are quoted after a localized sentence.
 * @param error - Host failure message or localized notice.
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
  if (named.test(error) || /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/iu.test(error)) return t('space.actionError')
  if (error.startsWith(t('space.actionError')) || isLocalizedMessage(error)) return error
  return `${t('space.actionError')}${spaceSaidText(error, t)}`
}

/**
 * Quote a message that has no translation after the localized sentence, so the real cause is not lost.
 * @param message - Host or provider message.
 * @param t - active Space dictionary.
 * @returns the quoted message with credentials masked.
 */
export function spaceSaidText(message: string, t: SpaceTranslate): string {
  const masked = message
    .replace(/:\/\/[^/\s@]+@/gu, '://***@')
    .replace(/\b(?:Bearer|Basic)\s+[\w.~+/=-]+/giu, '***')
    .replace(/\b(?:sk-|ghp_|github_pat_)[\w-]{8,}/gu, '***')
    .slice(0, 600)
  return t('space.saidBy', { message: masked })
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
