/** Appearance values shared by the pre-plugin bootstrap and the theme registry. */
import { THEME_ACCENTS, type ThemeAccent, type ThemeDensity } from './theme-settings.ts'

/**
 * Resolve a preset's preview color from the theme stylesheet.
 * @param accent - Preset displayed in the appearance picker.
 * @returns CSS expression for its fixed swatch.
 */
export function accentSwatch(accent: ThemeAccent): string {
  return `var(--dsw-preset-${accent})`
}

/** An accent the user picks over the active theme's own. */
export type PickedAccent = Exclude<ThemeAccent, 'indigo'>

/**
 * Whether an accent replaces the theme's own.
 * @param accent - stored accent.
 * @returns false for the theme default.
 */
export function isPickedAccent(accent: ThemeAccent): accent is PickedAccent {
  return accent !== 'indigo'
}

/** Accent presets offered beside the theme default. */
export const PICKED_ACCENTS: readonly PickedAccent[] = THEME_ACCENTS.filter(isPickedAccent)

/** Seed colors of the presets, matching the `--dsw-preset-*` swatches, for themes generated from a spec. */
export const ACCENT_SEEDS: Readonly<Record<PickedAccent, `#${string}`>> = {
  violet: '#7a56cf', teal: '#166d73', green: '#26784a', amber: '#996100', rose: '#c03a60',
}

/** Theme tokens that carry the accent color. */
export const ACCENT_TOKENS = [
  '--dsw-accent', '--dsw-accent-hover', '--dsw-accent-fg', '--dsw-accent-text', '--dsw-link', '--dsw-selection',
] as const

/**
 * Offset for density-aware controls measured relative to their normal height.
 * @param density - The user's row density.
 * @returns Additional inline variables for the active theme.
 */
export function appearanceTokens(density: ThemeDensity): Record<string, string> {
  if (density === 'default') return {}
  return { '--dsw-ui-density-offset': density === 'compact' ? '-4px' : '4px' }
}
