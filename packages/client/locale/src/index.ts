/** Host registration for the browser locale preference, and the interface language Host sentences follow. */
import type {} from '@moonweaveai/orsus-settings'

import type { Volatile, Context } from '@moonweaveai/cordis'

import z from '@moonweaveai/schemastery'
import { LOCALE_ID_PATTERN, LocaleSettingsFields, type BuiltInLocaleId } from './locale-settings.ts'

export {
  LOCALE_IDS, LOCALE_PREFERENCE_FIELD, LOCALE_SETTINGS_NAMESPACE,
  type BuiltInLocaleId, type LocaleId, type LocaleSettings,
} from './locale-settings.ts'

/** Language of sentences a Host writes for the person, read when each sentence is written. */
export interface InterfaceLanguage {
  /**
   * Read the language now in use.
   * @returns `zh` for a Chinese interface, otherwise `en`, the fallback of every language pack.
   */
  current(): BuiltInLocaleId
}

declare module '@moonweaveai/cordis' {
  interface Context {
    interfaceLanguage: InterfaceLanguage
  }
}

/** Runtime preferences projected to the browser. */
export interface Config {
  /** Explicit locale; omission follows the browser. */
  preference: Volatile<string | undefined>
  /** Language of the operating system, which Host sentences follow while no locale is selected. */
  systemLanguage: string
}

/** Live preferences projected to the browser. */
export const Config = z.object({
  preference: LocaleSettingsFields.preference.volatile(),
  systemLanguage: z.string().pattern(LOCALE_ID_PATTERN).default(Intl.DateTimeFormat().resolvedOptions().locale),
})

/** Host preferences are consumed through the configuration form projection and `ctx.interfaceLanguage`.
 * @param ctx Plugin context used for optional settings presentation.
 * @param config Validated live preference and system language.
 */
export function apply(ctx: Context, config: Config): void {
  ctx.provide('interfaceLanguage', {
    current: () => /^zh\b/iu.test(config.preference.get() ?? config.systemLanguage) ? 'zh' : 'en',
  } satisfies InterfaceLanguage)
  ctx.inject(['settings'], (child) => { child.effect(() => child.settings.configure({ auto: false }, ctx.fiber)) })
}
