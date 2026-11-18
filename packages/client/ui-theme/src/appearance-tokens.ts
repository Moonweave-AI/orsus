/** Appearance token overrides shared by first paint and the live theme registry. */

import type { ThemeAccent, ThemeDensity } from './theme-settings.ts'

const DENSITY_OFFSET = { compact: '-4px', default: '0px', comfortable: '4px' } as const

// Keep the white-text fill dark enough for contrast in either scheme, and use
// a brighter foreground for links and focus rings on dark surfaces.
const ACCENTS = {
  violet: { fill: 'var(--dsw-static-cantilune-500)', darkText: 'var(--dsw-static-cantilune-400)' },
  indigo: { fill: '#4940b7', darkText: '#aca7ff' },
  teal: { fill: '#166d73', darkText: '#74d0d4' },
  green: { fill: '#306b43', darkText: '#8ace9b' },
  amber: { fill: '#8a5913', darkText: '#e9b66f' },
  rose: { fill: '#a43963', darkText: '#f2a2bd' },
} as const satisfies Record<ThemeAccent, { fill: string; darkText: string }>

/**
 * Read the swatch fill shared with the active emphasis tokens.
 * @param accent - supported accent preset.
 * @returns a CSS color expression for the swatch.
 */
export function accentSwatch(accent: ThemeAccent): string {
  return ACCENTS[accent].fill
}

/**
 * Resolve the optional user overrides without disturbing the neutral palette.
 * @param density - selected row density.
 * @param accent - selected accent preset.
 * @param dark - whether dark scheme is active.
 * @returns overrides intended for the body.
 */
export function appearanceTokens(density: ThemeDensity, accent: ThemeAccent, dark: boolean): Record<string, string> {
  const tokens: Record<string, string> = {}
  if (density !== 'default') tokens['--dsh-ui-density-offset'] = DENSITY_OFFSET[density]
  if (accent === 'violet') return tokens
  const { fill, darkText } = ACCENTS[accent]
  const foreground = dark ? darkText : fill
  return {
    ...tokens,
    '--dsw-alias-brand-accent': fill,
    '--dsw-alias-button-info-fill': fill,
    '--dsw-alias-button-info-hover': `color-mix(in srgb, ${fill}, black 12%)`,
    '--dsw-alias-link': foreground,
    '--dsw-alias-state-business-primary': foreground,
    '--dsw-alias-state-business-tertiary': `color-mix(in srgb, ${foreground} ${dark ? 20 : 12}%, var(--dsw-alias-bg-base))`,
  }
}
