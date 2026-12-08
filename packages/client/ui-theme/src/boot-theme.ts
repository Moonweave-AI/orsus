/**
 * Theme bootstrap row for the browser's pre-plugin interval. Each index
 * render embeds the current durable built-in preference, font sizes, and
 * font-family lists. Head CSS colors the document canvas before script
 * execution; the body script installs the palette selector and font variables
 * that the client presenters adopt.
 */

import type { IndexInjection } from '@moonweaveai/orsus-host-webserver'
import { appearanceTokens } from './appearance-tokens.ts'
import {
  DEFAULT_ACCENT, DEFAULT_FONT_SIZES, DEFAULT_PREFERENCE, FONT_ROLES, FONT_SIZE_SPECS, fontFamilyVariable, normalizeFontFamily,
  type FontFamilies, type FontSizes, type ThemeAccent, type ThemeDensity, type ThemePreference,
} from './theme-settings.ts'

const LIGHT_BACKGROUND = '#f4f4f6'
const DARK_BACKGROUND = '#09090b'

/** CSS that colors the document canvas before any script executes. */
function bootThemeStyle(preference: ThemePreference): string {
  const light = `:root{color-scheme:light}body{background-color:${LIGHT_BACKGROUND};--dsh-boot-bg:${LIGHT_BACKGROUND}}`
  const dark = `:root{color-scheme:dark}body{background-color:${DARK_BACKGROUND};--dsh-boot-bg:${DARK_BACKGROUND}}`
  if (preference === 'light') return light
  if (preference === 'dark') return dark
  return `${light}@media(prefers-color-scheme:dark){${dark}}`
}

/** Build the body script that installs the palette selector, layout width, and font variables. */
function bootThemeBodyScript(
  preference: ThemePreference, fontSizes: FontSizes, fontFamilies: FontFamilies,
  density: ThemeDensity, accent: ThemeAccent, fullWidth: boolean,
): string {
  const sizes = FONT_ROLES.map(role =>
    `\n  document.body.style.setProperty(${JSON.stringify(FONT_SIZE_SPECS[role].variable)}, ${JSON.stringify(`${fontSizes[role]}px`)})`).join('')
  const fontScale = String(Number((fontSizes.text / FONT_SIZE_SPECS.text.default).toFixed(4)))
  const scaleLines = `\n  document.documentElement.style.setProperty('--dsh-font-scale', ${JSON.stringify(fontScale)})`
    + `\n  document.body.style.setProperty('--dsh-font-scale', ${JSON.stringify(fontScale)})`
  const families = FONT_ROLES.flatMap((kind) => {
    const list = normalizeFontFamily(fontFamilies[kind])
    return list === '' ? [] : [`\n  document.body.style.setProperty(${JSON.stringify(fontFamilyVariable(kind))}, ${JSON.stringify(list)})`]
  }).join('')
  const appearance = density === 'default' && accent === DEFAULT_ACCENT ? '' : `
  document.documentElement.dataset.density = ${JSON.stringify(density)}
  document.body.dataset.accent = ${JSON.stringify(accent)}
  document.body.dataset.dsBootDensity = ${JSON.stringify(density)}
  document.body.dataset.dsBootAccent = ${JSON.stringify(accent)}
  const tokens = ${JSON.stringify(appearanceTokens(density))}
  for (const [name, value] of Object.entries(tokens)) document.body.style.setProperty(name, value)`
  const layoutWidth = `
  let layoutFullWidth = ${JSON.stringify(fullWidth)}
  if (!layoutFullWidth && typeof localStorage !== 'undefined') {
    try {
      const savedLayout = localStorage.getItem('lab.pagelayout.v1')
      if (savedLayout) layoutFullWidth = JSON.parse(savedLayout).defaultFull === true
    } catch {}
  }
  document.body.dataset.layoutFullWidth = layoutFullWidth ? 'true' : 'false'`
  return `(() => {
  const preference = ${JSON.stringify(preference)}
  const systemDark = preference === 'system'
    && typeof matchMedia !== 'undefined'
    && matchMedia('(prefers-color-scheme: dark)').matches
  const dark = preference === 'dark' || systemDark
  document.documentElement.dataset.dsThemeSource = preference
  document.body.toggleAttribute('data-ds-dark-theme', dark)${layoutWidth}${sizes}${scaleLines}${families}${appearance}
})()`
}

/**
 * Theme bootstrap rows: head CSS colors the document canvas before
 * first paint, then the body script installs the palette selector, full-width
 * layout attribute, and font size and font families before the shell mount and module script.
 * @param preference - Current Host-backed built-in preference.
 * @param fontSizes - Current Host-backed font sizes in px by role.
 * @param fontFamilies - Current Host-backed font lists; each is normalized before embedding.
 * @param density - Current list density.
 * @param accent - Current personal accent preset.
 * @param fullWidth - Whether full-width reading layout is enabled by default.
 * @returns head and body script rows in execution order.
 */
export function bootThemeInjections(
  preference: ThemePreference = DEFAULT_PREFERENCE,
  fontSizes: FontSizes = DEFAULT_FONT_SIZES,
  fontFamilies: FontFamilies = { text: '', code: '', terminal: '' },
  density: ThemeDensity = 'default',
  accent: ThemeAccent = DEFAULT_ACCENT,
  fullWidth = false,
): IndexInjection[] {
  return [
    { kind: 'style', text: bootThemeStyle(preference) },
    { kind: 'script', placement: 'body', text: bootThemeBodyScript(preference, fontSizes, fontFamilies, density, accent, fullWidth) },
  ]
}
