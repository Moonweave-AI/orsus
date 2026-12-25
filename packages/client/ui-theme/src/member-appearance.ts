/**
 * Per-member appearance preferences: the mode and theme slots, typography,
 * density, message display, shape, and motion. Pure and DOM-free; the browser
 * runtime resolves these values to inline tokens and body attributes.
 *
 * @module @moonweaveai/orsus-client-ui-theme/member-appearance
 */

/** Browser storage entry with the appearance last applied for a member, read before the Host answers. */
export const MEMBER_APPEARANCE_CACHE_KEY = 'orsus.member-appearance.v1'

/** Color mode choices. */
export const APPEARANCE_MODES = ['light', 'dark', 'system'] as const

/** Interface font choices. */
export const UI_FONTS = ['system', 'sans', 'serif'] as const

/** Line spacing choices. */
export const LINE_SPACINGS = ['compact', 'comfortable'] as const

/** Interface density choices. */
export const APPEARANCE_DENSITIES = ['compact', 'default', 'comfortable'] as const

const DISPLAY_COZY = 'cozy' as const
const DISPLAY_COMPACT = 'compact' as const
/** Message display choices: cozy shows avatars, compact shows inline names. */
export const MESSAGE_DISPLAYS = [DISPLAY_COZY, DISPLAY_COMPACT] as const

/** Corner radius choices. */
export const SHAPES = ['sharp', 'default', 'round'] as const

/** Reduce-motion choices; `system` follows the operating system. */
export const MOTIONS = ['system', 'on', 'off'] as const

/** Smallest base font size (px). */
export const BASE_SIZE_MIN = 12

/** Largest base font size (px). */
export const BASE_SIZE_MAX = 18

/** Typography preferences. */
export interface TypographyPrefs {
  /** Interface font family choice. */
  uiFont: typeof UI_FONTS[number]
  /** Code font list as typed by the member; empty keeps the built-in stack. */
  codeFont: string
  /** Base font size in whole px within {@link BASE_SIZE_MIN}..{@link BASE_SIZE_MAX}. */
  baseSize: number
  /** Line spacing. */
  lineSpacing: typeof LINE_SPACINGS[number]
}

/** One member's appearance preferences. */
export interface AppearancePrefs {
  /** Light, dark, or follow the system. */
  mode: typeof APPEARANCE_MODES[number]
  /** Theme id used while the effective mode is light. */
  lightThemeId: string
  /** Theme id used while the effective mode is dark. */
  darkThemeId: string
  /** Typography. */
  typography: TypographyPrefs
  /** Interface density. */
  density: typeof APPEARANCE_DENSITIES[number]
  /** Message display. */
  messageDisplay: typeof MESSAGE_DISPLAYS[number]
  /** Corner radius. */
  shape: typeof SHAPES[number]
  /** Reduce motion. */
  motion: typeof MOTIONS[number]
  /** Translucent sidebar on desktop platforms with vibrancy. */
  translucentSidebar: boolean
  /** Reading and chat pages use full width by default. */
  fullWidthByDefault: boolean
  /** Optional shorthand alias for {@link fullWidthByDefault} accepted on updates and normalized into `fullWidthByDefault`. */
  fullWidth?: boolean
}

const DEFAULT_TYPOGRAPHY = Object.freeze({ uiFont: 'sans' as const, codeFont: '', baseSize: 14, lineSpacing: 'comfortable' as const })

/** Defaults returned by "Reset appearance". */
export const DEFAULT_APPEARANCE: AppearancePrefs = Object.freeze({
  mode: 'system',
  lightThemeId: 'light',
  darkThemeId: 'dark',
  typography: DEFAULT_TYPOGRAPHY,
  density: 'default',
  messageDisplay: 'cozy',
  shape: 'default',
  motion: 'system',
  translucentSidebar: false,
  fullWidthByDefault: false,
})

const oneOf = <T extends string>(list: readonly T[], value: unknown): value is T => list.some(entry => entry === value)

/** A CSS font-family list: letters, digits, spaces, commas, hyphens, underscores, dots, and straight quotes only. */
const CODE_FONT_LIST = /^[\p{L}\p{N} ,\-_.'"]*$/u

/**
 * Validate and complete an unknown value as appearance preferences; missing or invalid fields take defaults.
 * @param value - stored or received value.
 * @returns complete preferences.
 */
export function normalizeAppearance(value: unknown): AppearancePrefs {
  const input = (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>
  const typo = (typeof input.typography === 'object' && input.typography !== null ? input.typography : {}) as Record<string, unknown>
  const d = DEFAULT_APPEARANCE
  const size = typo.baseSize
  return {
    mode: oneOf(APPEARANCE_MODES, input.mode) ? input.mode : d.mode,
    lightThemeId: typeof input.lightThemeId === 'string' && input.lightThemeId !== '' ? input.lightThemeId : d.lightThemeId,
    darkThemeId: typeof input.darkThemeId === 'string' && input.darkThemeId !== '' ? input.darkThemeId : d.darkThemeId,
    typography: {
      uiFont: oneOf(UI_FONTS, typo.uiFont) ? typo.uiFont : d.typography.uiFont,
      codeFont: typeof typo.codeFont === 'string' && CODE_FONT_LIST.test(typo.codeFont) ? typo.codeFont.slice(0, 200) : d.typography.codeFont,
      baseSize: typeof size === 'number' && Number.isInteger(size) && size >= BASE_SIZE_MIN && size <= BASE_SIZE_MAX ? size : d.typography.baseSize,
      lineSpacing: oneOf(LINE_SPACINGS, typo.lineSpacing) ? typo.lineSpacing : d.typography.lineSpacing,
    },
    density: oneOf(APPEARANCE_DENSITIES, input.density) ? input.density : d.density,
    messageDisplay: oneOf(MESSAGE_DISPLAYS, input.messageDisplay) ? input.messageDisplay : d.messageDisplay,
    shape: oneOf(SHAPES, input.shape) ? input.shape : d.shape,
    motion: oneOf(MOTIONS, input.motion) ? input.motion : d.motion,
    translucentSidebar: typeof input.translucentSidebar === 'boolean' ? input.translucentSidebar : d.translucentSidebar,
    fullWidthByDefault: typeof input.fullWidth === 'boolean'
      ? input.fullWidth
      : typeof input.fullWidthByDefault === 'boolean'
        ? input.fullWidthByDefault
        : d.fullWidthByDefault,
  }
}

/** Resolved presentation of the non-color preferences. */
export interface AppearancePresentation {
  /** Inline CSS custom properties. */
  tokens: Record<string, string>
  /** Attributes set on `body`. */
  attributes: Record<string, string>
}

/** Values of the `--dsw-radius-{4,6,8,12,16,control}` steps by corner choice; the default choice keeps the stylesheet's. */
const RADII: Record<Exclude<AppearancePrefs['shape'], 'default'>, Readonly<Record<'4' | '6' | '8' | '12' | '16' | 'control', string>>> = {
  sharp: { 4: '2px', 6: '3px', 8: '4px', 12: '6px', 16: '8px', control: '6px' },
  round: { 4: '6px', 6: '9px', 8: '12px', 12: '18px', 16: '22px', control: '9999px' },
}

const UI_FONT_STACKS: Record<AppearancePrefs['typography']['uiFont'], string> = {
  system: 'system-ui, -apple-system, "Segoe UI", sans-serif',
  sans: '',
  serif: 'ui-serif, Georgia, "Times New Roman", serif',
}

const LEADINGS: readonly [string, number][] = [['12', 18], ['13', 20], ['14', 22], ['15', 24], ['16', 24], ['20', 28]]

/**
 * Resolve the typography, density, message display, shape, and motion preferences to tokens and attributes.
 * @param prefs - complete preferences.
 * @param systemReducesMotion - whether the operating system asks for reduced motion.
 * @returns inline tokens and body attributes.
 */
export function appearancePresentation(prefs: AppearancePrefs, systemReducesMotion: boolean): AppearancePresentation {
  const tokens: Record<string, string> = {}
  if (prefs.shape !== 'default') {
    for (const [step, value] of Object.entries(RADII[prefs.shape])) tokens[`--dsw-radius-${step}`] = value
  }
  tokens['--dsw-content-font-size'] = `${prefs.typography.baseSize}px`
  if (prefs.typography.baseSize !== DEFAULT_APPEARANCE.typography.baseSize) {
    tokens['--dsw-font-scale'] = String(Number((prefs.typography.baseSize / DEFAULT_APPEARANCE.typography.baseSize).toFixed(4)))
  }
  const stack = UI_FONT_STACKS[prefs.typography.uiFont]
  if (stack !== '') tokens['--dsw-font-family-text'] = stack
  const code = prefs.typography.codeFont.trim()
  if (code !== '') tokens['--dsw-font-family-code-user'] = code
  if (prefs.typography.lineSpacing === 'compact') {
    for (const [size, px] of LEADINGS) tokens[`--dsw-leading-${size}`] = `${px - 2}px`
  }
  const reduce = prefs.motion === 'on' || (prefs.motion === 'system' && systemReducesMotion)
  if (reduce) {
    for (const name of ['color', 'move-fast', 'move', 'move-slow', 'menu-enter', 'menu-exit']) tokens[`--dsw-dur-${name}`] = '1ms'
    tokens['--dsw-press-scale'] = '1'
    tokens['--dsw-enter-offset'] = '0px'
    tokens['--dsw-menu-scale-from'] = '1'
  }
  const fullWidth = typeof prefs.fullWidth === 'boolean' ? prefs.fullWidth :  prefs.fullWidthByDefault
  return {
    tokens,
    attributes: {
      'data-density': prefs.density,
      'data-message-display': prefs.messageDisplay,
      'data-reduce-motion': reduce ? 'true' : 'false',
      'data-translucent-sidebar': prefs.translucentSidebar ? 'true' : 'false',
      'data-layout-full-width': fullWidth ? 'true' : 'false',
    },
  }
}
