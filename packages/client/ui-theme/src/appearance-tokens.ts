/** Appearance values shared by the pre-plugin bootstrap and the theme registry. */
import type { ThemeAccent, ThemeDensity } from './theme-settings.ts'

/**
 * Resolve a preset's preview color from the theme stylesheet.
 * @param accent - Preset displayed in the appearance picker.
 * @returns CSS expression for its fixed swatch.
 */
export function accentSwatch(accent: ThemeAccent): string {
  return `var(--dsx-preset-${accent})`
}

/**
 * Offset for density-aware controls measured relative to their normal height.
 * @param density - The user's row density.
 * @returns Additional inline variables for the active theme.
 */
export function appearanceTokens(density: ThemeDensity): Record<string, string> {
  if (density === 'default') return {}
  return { '--dsh-ui-density-offset': density === 'compact' ? '-4px' : '4px' }
}
