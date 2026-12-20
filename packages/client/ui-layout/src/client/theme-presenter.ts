/**
 * Global theme DOM applier: projects the resolved ThemeSnapshot onto the
 * document — `html { color-scheme }` for native UA chrome (scrollbars, form
 * controls), `body[data-ds-dark-theme]` for the token palette, the active
 * theme's alias-token overrides as inline CSS variables on body, the content
 * font-size axis (`--dsw-content-font-size`), the code and terminal sizes
 * (`--dsw-code-font-size`, `--dsw-terminal-font-size`), the user font lists
 * (`--dsw-font-family-<role>`), `html[data-ds-theme-source]`
 * for native-chrome mirroring, and one presenter-owned
 * `meta[name="theme-color"]` for surrounding browser UI. Pure DOM writes, no
 * React involvement; the presenter only ever retracts what it wrote itself,
 * so foreign attributes, metadata, and inline styles survive.
 */
import type { FontRole, ThemeSnapshot } from '@moonweaveai/orsus-client-ui-theme/client'

/** Body attribute selecting the dark base palette in the token stylesheets. */
export const DARK_ATTRIBUTE = 'data-ds-dark-theme'

/** Root attribute selecting compact or comfortable density tokens. */
export const DENSITY_ATTRIBUTE = 'data-density'

/** Body attribute selecting an accent preset palette. */
export const ACCENT_ATTRIBUTE = 'data-accent'

/**
 * Root attribute publishing the theme source (`light`, `dark`, or `system`)
 * for host shells that mirror it into the native theme (the Electron preload
 * forwards it to `nativeTheme.themeSource`, so native chrome, renderer
 * `prefers-color-scheme` queries, and Platform login links follow the app
 * palette on every platform). `system` only when the preference is `system`;
 * a fixed preference (including registered theme ids) publishes its resolved
 * scheme.
 */
export const THEME_SOURCE_ATTRIBUTE = 'data-ds-theme-source'

/** Body variable carrying the user's content font size in px. */
export const CONTENT_FONT_SIZE_VARIABLE = '--dsw-content-font-size'

/** Root and body scale factor derived from `fontSizes.text / 14` so app typography scales live. */
export const FONT_SCALE_VARIABLE = '--dsw-font-scale'

const BASE_FONT_SIZE_PX = 14

/** Body variables carrying the user's font sizes in px by role. */
const FONT_SIZE_VARIABLES = {
  text: CONTENT_FONT_SIZE_VARIABLE,
  code: '--dsw-code-font-size',
  terminal: '--dsw-terminal-font-size',
} as const satisfies Record<FontRole, string>

/** Body variables carrying the user's normalized font lists; absent selects the built-in stack. */
const FONT_FAMILY_VARIABLES = {
  text: '--dsw-font-family-text',
  code: '--dsw-font-family-code-user',
  terminal: '--dsw-font-family-terminal',
} as const satisfies Record<FontRole, string>

/** Applies theme snapshots to the document; one instance per plugin fiber. */
export class ThemePresenter {
  /** Token names this presenter wrote in the last apply (its retraction set). */
  private appliedTokens: string[] = []
  /** The single metadata node this presenter inserts and removes. */
  private readonly themeColorMeta: HTMLMetaElement

  /** Create the presenter-owned metadata node before the first snapshot arrives. */
  constructor() {
    this.themeColorMeta = document.createElement('meta')
    this.themeColorMeta.name = 'theme-color'
  }

  /**
   * Project a snapshot onto the document: set root `color-scheme` and the body
   * palette attribute from `active.colorScheme` (never the id — `system` is
   * resolved upstream), publish the font sizes and font lists, then replace the
   * previously applied token variables with `active.tokens`. Browser
   * theme-color metadata follows the computed body background after those
   * writes, so the rendered palette remains the color authority.
   * @param snapshot - resolved theme snapshot from ctx.theme.
   */
  apply(snapshot: ThemeSnapshot): void {
    const scheme = snapshot.active.colorScheme
    document.documentElement.style.colorScheme = scheme
    document.documentElement.setAttribute(THEME_SOURCE_ATTRIBUTE,
      snapshot.preference === 'system' ? 'system' : scheme)
    const body = document.body
    if (scheme === 'dark') body.setAttribute(DARK_ATTRIBUTE, '')
    else body.removeAttribute(DARK_ATTRIBUTE)
    if (snapshot.appearance !== undefined && snapshot.appearance.density !== 'default') {
      document.documentElement.setAttribute(DENSITY_ATTRIBUTE, snapshot.appearance.density)
    } else {
      document.documentElement.removeAttribute(DENSITY_ATTRIBUTE)
    }
    if (snapshot.appearance !== undefined && snapshot.appearance.accent !== 'indigo') {
      body.setAttribute(ACCENT_ATTRIBUTE, snapshot.appearance.accent)
    } else {
      body.removeAttribute(ACCENT_ATTRIBUTE)
    }
    for (const [role, name] of Object.entries(FONT_SIZE_VARIABLES)) {
      body.style.setProperty(name, `${snapshot.fontSizes[role as FontRole]}px`)
    }
    const fontScale = String(Number((snapshot.fontSizes.text / BASE_FONT_SIZE_PX).toFixed(4)))
    document.documentElement.style.setProperty(FONT_SCALE_VARIABLE, fontScale)
    body.style.setProperty(FONT_SCALE_VARIABLE, fontScale)
    for (const [kind, name] of Object.entries(FONT_FAMILY_VARIABLES)) {
      const list = snapshot.fontFamilies[kind as FontRole]
      if (list === '') body.style.removeProperty(name)
      else body.style.setProperty(name, list)
    }
    for (const name of this.appliedTokens) body.style.removeProperty(name)
    this.appliedTokens = []
    for (const [name, value] of Object.entries(snapshot.active.tokens)) {
      body.style.setProperty(name, value)
      this.appliedTokens.push(name)
    }
    this.themeColorMeta.content = getComputedStyle(body).backgroundColor
    if (!this.themeColorMeta.isConnected) document.head.append(this.themeColorMeta)
  }

  /**
   * Retract root color-scheme, the theme-source attribute, the palette
   * attribute, token variables, the font sizes, font lists, and the owned metadata node.
   */
  dispose(): void {
    document.documentElement.style.removeProperty('color-scheme')
    document.documentElement.style.removeProperty(FONT_SCALE_VARIABLE)
    document.documentElement.removeAttribute(THEME_SOURCE_ATTRIBUTE)
    document.documentElement.removeAttribute(DENSITY_ATTRIBUTE)
    const body = document.body
    body.removeAttribute(DARK_ATTRIBUTE)
    body.removeAttribute(ACCENT_ATTRIBUTE)
    body.style.removeProperty(FONT_SCALE_VARIABLE)
    for (const name of Object.values(FONT_SIZE_VARIABLES)) body.style.removeProperty(name)
    for (const name of Object.values(FONT_FAMILY_VARIABLES)) body.style.removeProperty(name)
    for (const name of this.appliedTokens) body.style.removeProperty(name)
    this.appliedTokens = []
    this.themeColorMeta.remove()
  }
}
