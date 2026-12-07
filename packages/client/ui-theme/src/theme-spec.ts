/**
 * Versioned custom-theme specification and its token generator. Pure and
 * DOM-free: a {@link ThemeSpec} (base color, accent, contrast, saturation, and
 * optional overrides) maps to the `--dsw-*` role tokens in OKLCH, and every
 * generated text role holds WCAG AA against every generated surface.
 *
 * @module @moonweaveai/cantilune-client-ui-theme/theme-spec
 */

/** Current {@link ThemeSpec} version written by this build. */
export const THEME_SPEC_VERSION = 1

/** Hex colors accepted in a spec (`#rrggbb`). */
export type HexColor = `#${string}`

/** Sidebar fill: one solid color or a two-stop vertical gradient. */
export type SidebarFill = HexColor | [HexColor, HexColor]

/** Optional per-role colors that replace the generated value as written. */
export interface ThemeOverrides {
  /** Sidebar background. */
  sidebar?: SidebarFill
  /** Primary text. */
  text?: HexColor
  /** Success status color. */
  success?: HexColor
  /** Warning status color. */
  warning?: HexColor
  /** Danger status color. */
  danger?: HexColor
  /** Text selection color. */
  selection?: HexColor
  /** Link color. */
  link?: HexColor
}

/** Keys of {@link ThemeOverrides}. */
export const OVERRIDE_KEYS = ['sidebar', 'text', 'success', 'warning', 'danger', 'selection', 'link'] as const

/** Versioned custom-theme specification. */
export interface ThemeSpec {
  /** Spec version; readers refuse a version they do not know. */
  v: typeof THEME_SPEC_VERSION
  /** Background hue and tone. */
  base: HexColor
  /** Accent color. */
  accent: HexColor
  /** Text and border strength, 0 (soft) to 100 (maximum). */
  contrast: number
  /** Chromatic strength, 0 (grayscale) to 100 (full); mutes every chromatic token. */
  saturation: number
  /** Optional per-role colors. */
  overrides?: ThemeOverrides
}

/** Generated CSS custom properties by name. */
export type ThemeTokenMap = Record<string, string>

/** One generated theme: its color scheme and tokens. */
export interface GeneratedTheme {
  /** Whether the base palette selector should be dark. */
  colorScheme: 'light' | 'dark'
  /** `--dsw-*` tokens to apply inline over the stylesheet palette. */
  tokens: ThemeTokenMap
}

/** One override whose color falls below WCAG AA against the generated surfaces. */
export interface ContrastWarning {
  /** Override key. */
  key: keyof ThemeOverrides
  /** Lowest contrast ratio observed. */
  ratio: number
  /** Required ratio. */
  required: number
}

type Rgb = readonly [number, number, number]
type Lch = readonly [number, number, number]

const HEX = /^#[0-9a-f]{6}$/iu

/**
 * Whether a value is a `#rrggbb` color.
 * @param value - candidate.
 * @returns true for a six-digit hex color.
 */
export function isHexColor(value: unknown): value is HexColor {
  return typeof value === 'string' && HEX.test(value)
}

const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value))

function hexToRgb(hex: string): Rgb {
  const n = Number.parseInt(hex.slice(1), 16)
  return [(n >> 16 & 255) / 255, (n >> 8 & 255) / 255, (n & 255) / 255]
}

function toHex(rgb: Rgb): HexColor {
  const part = (v: number): string => Math.round(clamp(v, 0, 1) * 255).toString(16).padStart(2, '0')
  return `#${part(rgb[0])}${part(rgb[1])}${part(rgb[2])}`
}

const toLinear = (v: number): number => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
const fromLinear = (v: number): number => v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055

function rgbToLch(rgb: Rgb): Lch {
  const [r, g, b] = [toLinear(rgb[0]), toLinear(rgb[1]), toLinear(rgb[2])]
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s
  const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s
  const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s
  return [L, Math.hypot(A, B), (Math.atan2(B, A) * 180 / Math.PI + 360) % 360]
}

function lchToLinear([L, C, H]: Lch): Rgb {
  const a = C * Math.cos(H * Math.PI / 180)
  const b = C * Math.sin(H * Math.PI / 180)
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ]
}

/** Convert an OKLCH color to sRGB, reducing chroma until the color is in gamut. */
function lchToRgb(lch: Lch): Rgb {
  const [L, , H] = lch
  let C = lch[1]
  for (let i = 0; i < 24; i++) {
    const lin = lchToLinear([L, C, H])
    if (lin.every(v => v >= -0.0005 && v <= 1.0005)) {
      return [fromLinear(clamp(lin[0], 0, 1)), fromLinear(clamp(lin[1], 0, 1)), fromLinear(clamp(lin[2], 0, 1))]
    }
    C *= 0.85
  }
  const gray = fromLinear(clamp(lchToLinear([L, 0, H])[0], 0, 1))
  return [gray, gray, gray]
}

function luminance(rgb: Rgb): number {
  const [r, g, b] = [toLinear(rgb[0]), toLinear(rgb[1]), toLinear(rgb[2])]
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

/**
 * WCAG 2 contrast ratio between two hex colors.
 * @param a - first color.
 * @param b - second color.
 * @returns the ratio, from 1 to 21.
 */
export function contrastRatio(a: HexColor, b: HexColor): number {
  const la = luminance(hexToRgb(a))
  const lb = luminance(hexToRgb(b))
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05)
}

const WHITE: HexColor = '#ffffff'
const BLACK: HexColor = '#000000'

const lerp = (a: number, b: number, t: number): number => a + (b - a) * t

/** Lowest contrast of one color against every surface. */
function minContrast(color: HexColor, surfaces: readonly HexColor[]): number {
  return Math.min(...surfaces.map(surface => contrastRatio(color, surface)))
}

/**
 * Move lightness away from the surfaces until the color holds a ratio on all of them.
 * @param hue - OKLCH hue.
 * @param chroma - OKLCH chroma kept while fitting.
 * @param from - starting lightness.
 * @param direction - +1 lightens, -1 darkens.
 * @param ratio - required ratio against every surface.
 * @param surfaces - surfaces to hold the ratio on.
 * @returns a hex color; the extreme is returned when the ratio is unreachable.
 */
function fitLightness(
  hue: number,
  chroma: number,
  from: number,
  direction: 1 | -1,
  ratio: number,
  surfaces: readonly HexColor[],
): HexColor {
  let lo = direction === 1 ? from : 0
  let hi = direction === 1 ? 1 : from
  let best = toHex(lchToRgb([direction === 1 ? 1 : 0, 0, hue]))
  for (let i = 0; i < 22; i++) {
    const mid = (lo + hi) / 2
    const hex = toHex(lchToRgb([mid, chroma, hue]))
    if (minContrast(hex, surfaces) >= ratio) {
      best = hex
      if (direction === 1) hi = mid
      else lo = mid
    } else if (direction === 1) lo = mid
    else hi = mid
  }
  return best
}

/** Surface roles generated from the base color. */
interface Surfaces {
  canvas: HexColor
  surface: HexColor
  raised: HexColor
  sunken: HexColor
  elevated: HexColor
  sidebar: HexColor
}

function surfacesOf(baseL: number, hue: number, chroma: number, dark: boolean): Surfaces {
  const at = (dl: number, dc = 1): HexColor => toHex(lchToRgb([clamp(baseL + dl, 0, 1), chroma * dc, hue]))
  return dark
    ? { canvas: at(0), surface: at(0.025), raised: at(0.05), sunken: at(-0.02), elevated: at(0.075), sidebar: at(-0.015) }
    : {
      canvas: at(0),
      surface: at(Math.min(0.03, 1 - baseL), 0.55),
      raised: at(Math.min(0.035, 1 - baseL), 0.5),
      sunken: at(-0.03),
      elevated: at(Math.min(0.04, 1 - baseL), 0.45),
      sidebar: at(-0.02),
    }
}

function withAlpha(hex: HexColor, alpha: number): string {
  const [r, g, b] = hexToRgb(hex)
  return `rgb(${Math.round(r * 255)} ${Math.round(g * 255)} ${Math.round(b * 255)} / ${Math.round(alpha * 100)}%)`
}

function sidebarCss(fill: SidebarFill): string {
  return typeof fill === 'string' ? fill : `linear-gradient(180deg, ${fill[0]}, ${fill[1]})`
}

/** Base lightness at which neither black nor white text reaches 4.5:1; bases are moved out of it. */
const DEAD_ZONE: readonly [number, number] = [0.42, 0.72]

/** Default hue and chroma of each status role. */
const STATUS_DEFAULTS = { success: [150, 0.13], warning: [75, 0.13], danger: [27, 0.17] } as const

/**
 * Generate the `--dsw-*` tokens of one spec. Without overrides every text,
 * accent-text, link, and status foreground token holds at least 4.5:1 on every
 * generated surface; overrides are applied as written (see {@link contrastWarnings}).
 * @param spec - validated spec.
 * @returns the color scheme and inline tokens.
 */
export function generateTheme(spec: ThemeSpec): GeneratedTheme {
  const sat = clamp(spec.saturation, 0, 100) / 100
  const contrast = clamp(spec.contrast, 0, 100) / 100
  const [bl, bc, bh] = rgbToLch(hexToRgb(spec.base))
  let baseL = bl
  if (baseL > DEAD_ZONE[0] && baseL < DEAD_ZONE[1]) baseL = baseL < (DEAD_ZONE[0] + DEAD_ZONE[1]) / 2 ? DEAD_ZONE[0] : DEAD_ZONE[1]
  const dark = baseL < (DEAD_ZONE[0] + DEAD_ZONE[1]) / 2
  const surf = surfacesOf(baseL, bh, Math.min(bc, 0.035) * sat, dark)
  const all = [surf.canvas, surf.surface, surf.raised, surf.sunken, surf.elevated, surf.sidebar] as const
  const dir = dark ? 1 : -1
  const neutralC = Math.min(bc, 0.012) * sat
  const text1 = spec.overrides?.text ?? fitLightness(bh, neutralC, baseL, dir, lerp(11, 18.5, contrast), all)
  const text2 = fitLightness(bh, neutralC, baseL, dir, lerp(7, 11.5, contrast), all)
  const text3 = fitLightness(bh, neutralC, baseL, dir, lerp(4.8, 7.2, contrast), all)
  const disabled = fitLightness(bh, neutralC, baseL, dir, 3, all)
  const [, ac, ah] = rgbToLch(hexToRgb(spec.accent))
  const accentC = ac * sat
  const accentText = fitLightness(ah, accentC, baseL, dir, lerp(4.6, 6.5, contrast), all)
  const fillL = rgbToLch(hexToRgb(spec.accent))[0]
  const accent = toHex(lchToRgb([fillL, accentC, ah]))
  // White and black contrast ratios multiply to 21, so the better one is at least 4.58 and always passes 4.5.
  const onAccent: HexColor = contrastRatio(accent, WHITE) >= contrastRatio(accent, BLACK) ? WHITE : BLACK
  const link = spec.overrides?.link ?? accentText
  const status = (key: keyof typeof STATUS_DEFAULTS): { fg: HexColor; bg: string; border: string } => {
    const [h, c] = STATUS_DEFAULTS[key]
    const given = spec.overrides?.[key]
    const fg = given ?? fitLightness(h, c * sat, baseL, dir, 4.6, all)
    return { fg, bg: withAlpha(fg, dark ? 0.12 : 0.1), border: withAlpha(fg, dark ? 0.4 : 0.35) }
  }
  const success = status('success')
  const warning = status('warning')
  const danger = status('danger')
  const ink = text1
  const a = (n: number): number => n * lerp(0.8, 1.6, contrast)
  const sidebar = spec.overrides?.sidebar === undefined ? surf.sidebar : sidebarCss(spec.overrides.sidebar)
  const selection = spec.overrides?.selection ?? accent
  const tokens: ThemeTokenMap = {
    '--dsw-bg-canvas': surf.canvas,
    '--dsw-bg-surface': surf.surface,
    '--dsw-bg-raised': surf.raised,
    '--dsw-bg-sunken': surf.sunken,
    '--dsw-bg-subtle': surf.sunken,
    '--dsw-bg-elevated': surf.elevated,
    '--dsw-field': withAlpha(ink, a(0.055)),
    '--dsw-field-hover': withAlpha(ink, a(0.085)),
    '--dsw-text-1': text1,
    '--dsw-text-2': text2,
    '--dsw-text-3': text3,
    '--dsw-text-disabled': disabled,
    '--dsw-accent': accent,
    '--dsw-accent-fg': onAccent,
    '--dsw-accent-text': accentText,
    '--dsw-link': link,
    '--dsw-selection': withAlpha(selection, 0.3),
    '--dsw-danger-fg': danger.fg,
    '--dsw-danger-bg': danger.bg,
    '--dsw-danger-border': danger.border,
    '--dsw-success-fg': success.fg,
    '--dsw-success-bg': success.bg,
    '--dsw-success-border': success.border,
    '--dsw-warn-fg': warning.fg,
    '--dsw-warn-bg': warning.bg,
    '--dsw-warn-border': warning.border,
    '--dsw-state-hover': withAlpha(ink, a(0.05)),
    '--dsw-state-selected': withAlpha(ink, a(0.08)),
    '--dsw-state-pressed': withAlpha(ink, a(0.11)),
    '--dsw-border-subtle': withAlpha(ink, a(0.08)),
    '--dsw-border-default': withAlpha(ink, a(0.14)),
    '--dsw-border-strong': withAlpha(ink, a(0.22)),
    '--dsw-shadow-rgb': dark ? '0 0 0' : '17 20 28',
    '--dsw-specific-sidebar-fill': sidebar,
    '--dsw-alias-bg-base': surf.canvas,
    '--dsw-alias-bg-layer-1': surf.surface,
    '--dsw-alias-bg-layer-2': surf.sunken,
    '--dsw-alias-bg-overlay': surf.elevated,
    '--dsw-alias-border-l1': withAlpha(ink, a(0.08)),
    '--dsw-alias-border-l2': withAlpha(ink, a(0.14)),
    '--dsw-alias-brand-primary': accent,
    '--dsw-alias-label-dimmed': text3,
    '--dsw-alias-label-primary': text1,
    '--dsw-alias-label-primary-inverted': surf.canvas,
    '--dsw-alias-label-secondary': text2,
    '--dsw-alias-tooltip-bg': dark ? surf.elevated : '#171a21',
    '--dsw-alias-tooltip-fg': dark ? text1 : '#f8f9fc',
    '--dsw-alias-tooltip-border': dark ? withAlpha(ink, a(0.14)) : 'rgb(255 255 255 / 12%)',
    '--dsw-alias-tooltip-key-bg': dark ? withAlpha(ink, a(0.14)) : 'rgb(255 255 255 / 16%)',
    '--dsw-alias-state-error-primary': danger.fg,
    '--dsw-alias-state-idle-primary': text3,
    '--dsw-alias-state-success-primary': success.fg,
    '--dsw-alias-state-warn-primary': warning.fg,
  }
  return { colorScheme: dark ? 'dark' : 'light', tokens }
}

/**
 * Report overrides whose color is below WCAG AA against the generated surfaces.
 * @param spec - spec whose overrides are checked.
 * @returns one warning per failing override; empty when all pass.
 */
export function contrastWarnings(spec: ThemeSpec): ContrastWarning[] {
  const overrides = spec.overrides
  if (overrides === undefined) return []
  const { overrides: _given, ...plain } = spec
  const { tokens } = generateTheme(plain)
  const surfaces = ['--dsw-bg-canvas', '--dsw-bg-surface', '--dsw-bg-raised', '--dsw-bg-sunken', '--dsw-bg-elevated'].map(name => tokens[name] as HexColor)
  const checks: [keyof ThemeOverrides, HexColor | undefined, readonly HexColor[]][] = [
    ['text', overrides.text, surfaces],
    ['link', overrides.link, surfaces],
    ['success', overrides.success, surfaces],
    ['warning', overrides.warning, surfaces],
    ['danger', overrides.danger, surfaces],
    ['sidebar', typeof overrides.sidebar === 'string' ? undefined : overrides.sidebar?.[0], []],
  ]
  const warnings: ContrastWarning[] = []
  for (const [key, color, against] of checks) {
    if (color === undefined || against.length === 0) continue
    const ratio = minContrast(color, against)
    if (ratio < 4.5) warnings.push({ key, ratio: Math.round(ratio * 100) / 100, required: 4.5 })
  }
  if (overrides.sidebar !== undefined) {
    const stops = typeof overrides.sidebar === 'string' ? [overrides.sidebar] : overrides.sidebar
    const text = overrides.text ?? (tokens['--dsw-text-1'] as HexColor)
    const ratio = Math.min(...stops.map(stop => contrastRatio(text, stop)))
    if (ratio < 4.5) warnings.push({ key: 'sidebar', ratio: Math.round(ratio * 100) / 100, required: 4.5 })
  }
  return warnings
}

/** Default spec of a new custom theme. */
export const DEFAULT_THEME_SPEC: ThemeSpec = Object.freeze({
  v: THEME_SPEC_VERSION, base: '#f8f7f4', accent: '#4f46e5', contrast: 50, saturation: 100,
})

/**
 * Validate an unknown value as a {@link ThemeSpec}.
 * @param value - parsed JSON or user input.
 * @returns the normalized spec, or a message naming the first problem.
 */
export function parseThemeSpec(value: unknown): { ok: true; spec: ThemeSpec } | { ok: false; error: string } {
  if (typeof value !== 'object' || value === null) return { ok: false, error: 'not an object' }
  const input = value as Record<string, unknown>
  if (input.v !== THEME_SPEC_VERSION) return { ok: false, error: `unsupported version ${String(input.v)}` }
  if (!isHexColor(input.base)) return { ok: false, error: 'base must be #rrggbb' }
  if (!isHexColor(input.accent)) return { ok: false, error: 'accent must be #rrggbb' }
  for (const key of ['contrast', 'saturation'] as const) {
    const n = input[key]
    if (typeof n !== 'number' || !Number.isFinite(n) || n < 0 || n > 100) return { ok: false, error: `${key} must be 0 to 100` }
  }
  const overrides: ThemeOverrides = {}
  if (input.overrides !== undefined) {
    if (typeof input.overrides !== 'object' || input.overrides === null) return { ok: false, error: 'overrides must be an object' }
    const given = input.overrides as Record<string, unknown>
    for (const key of Object.keys(given)) {
      if (!(OVERRIDE_KEYS as readonly string[]).includes(key)) return { ok: false, error: `unknown override ${key}` }
    }
    for (const key of OVERRIDE_KEYS) {
      const entry = given[key]
      if (entry === undefined) continue
      if (key === 'sidebar' && Array.isArray(entry)) {
        if (entry.length !== 2 || !isHexColor(entry[0]) || !isHexColor(entry[1])) return { ok: false, error: 'sidebar gradient needs two #rrggbb stops' }
        overrides.sidebar = [entry[0], entry[1]]
      } else if (isHexColor(entry) && key !== 'sidebar') overrides[key] = entry
      else if (isHexColor(entry)) overrides.sidebar = entry
      else return { ok: false, error: `${key} must be #rrggbb` }
    }
  }
  const spec: ThemeSpec = {
    v: THEME_SPEC_VERSION, base: input.base.toLowerCase() as HexColor, accent: input.accent.toLowerCase() as HexColor,
    contrast: input.contrast as number, saturation: input.saturation as number,
    ...Object.keys(overrides).length === 0 ? {} : { overrides },
  }
  return { ok: true, spec }
}

/** Prefix of a shareable theme string. */
export const THEME_STRING_PREFIX = 'cantilune-theme:'

function bytesToBase64Url(text: string): string {
  const bytes = new TextEncoder().encode(text)
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/gu, '-').replace(/\//gu, '_').replace(/=+$/u, '')
}

function base64UrlToText(value: string): string {
  const binary = atob(value.replace(/-/gu, '+').replace(/_/gu, '/'))
  return new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(binary, c => c.charCodeAt(0)))
}

/**
 * Encode a spec as a one-line shareable string carrying the version, the three inputs, saturation, and overrides.
 * @param spec - spec to share.
 * @param name - optional theme name carried with the string.
 * @returns `cantilune-theme:<version>:<base64url JSON>`.
 */
export function encodeThemeString(spec: ThemeSpec, name?: string): string {
  const body = JSON.stringify(name === undefined ? spec : { ...spec, name })
  return `${THEME_STRING_PREFIX}${spec.v}:${bytesToBase64Url(body)}`
}

/**
 * Decode and validate a pasted theme string.
 * @param text - pasted string.
 * @returns the spec and optional name, or a message for an inline error.
 */
export function decodeThemeString(text: string): { ok: true; spec: ThemeSpec; name?: string } | { ok: false; error: string } {
  const trimmed = text.trim()
  if (!trimmed.startsWith(THEME_STRING_PREFIX)) return { ok: false, error: 'missing cantilune-theme prefix' }
  const [version, payload, ...rest] = trimmed.slice(THEME_STRING_PREFIX.length).split(':')
  if (payload === undefined || rest.length > 0) return { ok: false, error: 'malformed theme string' }
  if (version !== String(THEME_SPEC_VERSION)) return { ok: false, error: `unsupported version ${version}` }
  let parsed: unknown
  try {
    parsed = JSON.parse(base64UrlToText(payload))
  } catch (error) {
    return { ok: false, error: `unreadable payload: ${error instanceof Error ? error.message : 'invalid'}` }
  }
  const result = parseThemeSpec(parsed)
  if (!result.ok) return result
  const name = (parsed as { name?: unknown }).name
  return typeof name === 'string' && name.trim() !== '' ? { ...result, name: name.trim().slice(0, 60) } : result
}

/** One built-in preset. */
export interface ThemePreset {
  /** Stable id; `light` and `dark` are the stylesheet palettes and carry no spec. */
  id: string
  /** English display name; presets are named originally and localized by the client dictionary. */
  name: string
  /** Scheme the preset belongs to, used by the light and dark slots. */
  colorScheme: 'light' | 'dark'
  /** Generator input; absent for the stylesheet palettes. */
  spec?: ThemeSpec
}

const preset = (id: string, name: string, colorScheme: 'light' | 'dark', base: HexColor, accent: HexColor, contrast: number, saturation = 100): ThemePreset =>
  ({ id, name, colorScheme, spec: { v: THEME_SPEC_VERSION, base, accent, contrast, saturation } })

/** Built-in presets: the stylesheet pair first, then generated themes. */
export const THEME_PRESETS: readonly ThemePreset[] = Object.freeze([
  { id: 'light', name: 'Cantilune light', colorScheme: 'light' },
  { id: 'dark', name: 'Cantilune dark', colorScheme: 'dark' },
  preset('paper', 'Paper', 'light', '#fbfaf7', '#4f46e5', 55, 80),
  preset('graphite', 'Graphite', 'dark', '#1e2026', '#8b9cff', 60, 65),
  preset('midnight', 'Midnight', 'dark', '#101424', '#7aa2ff', 60),
  preset('onyx', 'Onyx', 'dark', '#000000', '#a78bfa', 65, 90),
  preset('dusk', 'Dusk', 'dark', '#251d30', '#f0a0c8', 55),
  preset('forest', 'Forest', 'dark', '#121f18', '#5fd29b', 55),
  preset('tide', 'Tide', 'light', '#eef6f8', '#0e7490', 55),
  preset('ember', 'Ember', 'dark', '#201613', '#ff8a4c', 55),
  preset('sepia', 'Sepia', 'light', '#f4ecd8', '#9a5b13', 55, 85),
  preset('contrast-light', 'High contrast light', 'light', '#ffffff', '#0b3dd6', 100),
  preset('contrast-dark', 'High contrast dark', 'dark', '#000000', '#7fb0ff', 100),
])

/**
 * Find a built-in preset.
 * @param id - preset id.
 * @returns the preset, or undefined.
 */
export function presetById(id: string): ThemePreset | undefined {
  return THEME_PRESETS.find(entry => entry.id === id)
}
