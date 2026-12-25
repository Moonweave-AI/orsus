/** Host registration for the browser theme preference and pre-plugin palette. */
import type {} from '@moonweaveai/orsus-settings'
import type {} from '@moonweaveai/orsus-member-preferences'

import type { Volatile } from '@moonweaveai/cordis'
import type { ThemeAccent, ThemeDensity, ThemePreference } from './theme-settings.ts'
import z from '@moonweaveai/schemastery'

import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/orsus-host-webserver'
import { bootThemeInjections } from './boot-theme.ts'
import { BASE_SIZE_MAX, BASE_SIZE_MIN, normalizeAppearance } from './member-appearance.ts'
import { DEFAULT_PREFERENCE, FONT_SIZE_SPECS, fontSizeSchema, THEME_PREFERENCES, themeAccentSchema, themeDensitySchema } from './theme-settings.ts'

export {
  DEFAULT_FONT_SIZE, DEFAULT_PREFERENCE, FONT_SIZE_FIELD, FONT_SIZE_MAX, FONT_SIZE_MIN,
  THEME_PREFERENCE_FIELD, THEME_PREFERENCES, THEME_SETTINGS_NAMESPACE,
  type ThemeAccent, type ThemeDensity, type ThemePreference, type ThemeSettings,
} from './theme-settings.ts'

/** Runtime preferences projected to the browser. */
export interface Config {
  /** Browser palette preference. */
  preference: Volatile<ThemePreference>
  /** List row density. */
  density: Volatile<ThemeDensity>
  /** Personal accent preset. */
  accent: Volatile<ThemeAccent>
  /** Browser font size in pixels. */
  fontSize: Volatile<number>
  /** Code-block font size in pixels. */
  codeFontSize: Volatile<number>
  /** Sidebar terminal font size in pixels. */
  terminalFontSize: Volatile<number>
  /** Interface and body text font list; `''` keeps the built-in stack. */
  textFontFamily: Volatile<string>
  /** Code font list; `''` keeps the built-in stack. */
  codeFontFamily: Volatile<string>
  /** Sidebar terminal font list; `''` keeps the built-in stack. */
  terminalFontFamily: Volatile<string>
}

/** Live theme and typography preferences. */
export const Config = z.object({
  preference: z.union([...THEME_PREFERENCES]).default(DEFAULT_PREFERENCE).volatile(),
  density: themeDensitySchema.volatile(),
  accent: themeAccentSchema.volatile(),
  fontSize: fontSizeSchema(FONT_SIZE_SPECS.text).volatile(),
  codeFontSize: fontSizeSchema(FONT_SIZE_SPECS.code).volatile(),
  terminalFontSize: fontSizeSchema(FONT_SIZE_SPECS.terminal).volatile(),
  textFontFamily: z.string().default('').volatile(),
  codeFontFamily: z.string().default('').volatile(),
  terminalFontFamily: z.string().default('').volatile(),
})

/** Supply the current palette before browser plugins start.
 * @param ctx Host plugin context.
 * @param config Validated live theme preferences.
 */
export function apply(ctx: Context, config: Config): void {
  ctx.inject(['settings'], (child) => { child.effect(() => child.settings.configure({ auto: false }, ctx.fiber)) })
  // The settings of this plugin apply to the whole Host; a member who has stored no appearance starts from them.
  ctx.inject(['memberPreferences'], (child) => {
    child.effect(() => child.memberPreferences.registerStartingAppearance(() => {
      const { mode, density, typography } = normalizeAppearance({
        mode: config.preference.get(),
        density: config.density.get(),
        typography: {
          baseSize: Math.min(BASE_SIZE_MAX, Math.max(BASE_SIZE_MIN, config.fontSize.get())),
          codeFont: config.codeFontFamily.get(),
        },
      })
      return { mode, density, typography: { baseSize: typography.baseSize, codeFont: typography.codeFont } }
    }), 'ui-theme: starting appearance of members')
  })
  ctx.on('webserver/index-inject', (table) => {
    table.push(...bootThemeInjections(config.preference.get(), {
      text: config.fontSize.get(),
      code: config.codeFontSize.get(),
      terminal: config.terminalFontSize.get(),
    }, {
      text: config.textFontFamily.get(),
      code: config.codeFontFamily.get(),
      terminal: config.terminalFontFamily.get(),
    }, config.density.get(), config.accent.get()))
  }, { prepend: true })
}
