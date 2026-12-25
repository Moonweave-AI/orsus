/**
 * Versioned custom-theme specification and its token generator. Pure and
 * DOM-free: a {@link ThemeSpec} (base color, accent, contrast, saturation, and
 * optional overrides) maps to the `--dsw-*` role tokens. Like Material's color
 * roles, surfaces, containers, and marks are tones (CIE L*) of a few hues, and
 * every text role holds WCAG AA against every surface and against the container
 * it is paired with. tokens.css declares this module's output for the two
 * default specs.
 *
 * @module @moonweaveai/orsus-client-ui-theme/theme-spec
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

/** Tone of a color: CIE L*, 0 (black) to 100 (white). */
function toneOf(rgb: Rgb): number {
  const y = luminance(rgb)
  return y <= 216 / 24389 ? y * 24389 / 27 : 116 * Math.cbrt(y) - 16
}

/** The color of one hue at an exact tone, with the chroma reduced where sRGB cannot hold it. */
function atTone(hue: number, chroma: number, tone: number): HexColor {
  let lo = 0
  let hi = 1
  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) / 2
    if (toneOf(lchToRgb([mid, chroma, hue])) < tone) lo = mid
    else hi = mid
  }
  return toHex(lchToRgb([hi, chroma, hue]))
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
  chrome: HexColor
  canvas: HexColor
  raised: HexColor
  sunken: HexColor
  inset: HexColor
  elevated: HexColor
}

/**
 * Surfaces are tonal steps from the canvas. Dark elevations also hold a floor, so a black base still separates
 * its menus and cards.
 */
function surfacesOf(tone: number, hue: number, chroma: number, dark: boolean): Surfaces {
  const at = (value: number): HexColor => atTone(hue, chroma, clamp(value, 0, 100))
  return dark
    ? {
      chrome: at(tone - 3),
      canvas: at(tone),
      raised: at(Math.max(tone + 4, 8)),
      sunken: at(Math.max(tone + 3, 7)),
      inset: at(tone - 2),
      elevated: at(Math.max(tone + 8, 13)),
    }
    : {
      chrome: at(tone - 3),
      canvas: at(tone),
      raised: at(tone - 1.8),
      sunken: at(tone - 2.6),
      inset: at(tone - 5),
      elevated: at(Math.min(tone + 3, 100)),
    }
}

function withAlpha(hex: HexColor, alpha: number): string {
  const [r, g, b] = hexToRgb(hex)
  return `rgb(${Math.round(r * 255)} ${Math.round(g * 255)} ${Math.round(b * 255)} / ${Math.round(alpha * 100)}%)`
}

function sidebarCss(fill: SidebarFill): string {
  return typeof fill === 'string' ? fill : `linear-gradient(180deg, ${fill[0]}, ${fill[1]})`
}

/** Base tones at which neither black nor white text reaches 4.5:1; bases are moved out of it. */
const DEAD_ZONE: readonly [number, number] = [33, 67]

/** Hue, chroma, and light and dark dot tones of one colored role. Yellow hues sit higher: they turn brown at a middle tone. */
type Hue = readonly [hue: number, chroma: number, light: number, dark: number]

/** Status hues by role. */
const STATUS_HUES = {
  danger: [25, 0.17, 55, 66], success: [155, 0.13, 56, 68], warn: [76, 0.14, 68, 76], info: [250, 0.13, 57, 67],
} as const satisfies Record<string, Hue>

/** Category hues for labels, projects, Spaces, and chart series; one tone each, so none outweighs the others. */
const CATEGORY_HUES = {
  indigo: [277, 0.16, 55, 66], violet: [298, 0.17, 55, 66], sky: [240, 0.13, 57, 68], teal: [188, 0.1, 57, 69],
  emerald: [158, 0.13, 57, 69], amber: [78, 0.14, 68, 77], orange: [52, 0.15, 61, 71], rose: [12, 0.17, 56, 67],
  fuchsia: [328, 0.17, 56, 67], slate: [277, 0.018, 52, 64],
} as const satisfies Record<string, Hue>

/** Color of a selected row or tab: a grayed accent, so a selection reads as part of the theme without competing with the filled button. */
const SELECTED_INK = 'color-mix(in srgb, var(--dsw-accent) 40%, var(--dsw-text-3))'

/** Hue and chroma of agent identity. */
const AGENT: readonly [hue: number, chroma: number] = [298, 0.16]

/** Chroma of the neutrals under a base that has no hue of its own; they take the accent's hue. */
const NEUTRAL_CHROMA = 0.0025

/**
 * Generate the `--dsw-*` tokens of one spec. Without overrides every text,
 * accent-text, link, status, agent, and category text token holds at least
 * 4.5:1 on every generated surface and on its own container; overrides are
 * applied as written (see {@link contrastWarnings}).
 * @param spec - validated spec.
 * @returns the color scheme and inline tokens.
 */
export function generateTheme(spec: ThemeSpec): GeneratedTheme {
  const sat = clamp(spec.saturation, 0, 100) / 100
  const contrast = clamp(spec.contrast, 0, 100) / 100
  const baseRgb = hexToRgb(spec.base)
  const [, bc, bh] = rgbToLch(baseRgb)
  const [, ac, ah] = rgbToLch(hexToRgb(spec.accent))
  let baseTone = toneOf(baseRgb)
  if (baseTone > DEAD_ZONE[0] && baseTone < DEAD_ZONE[1]) baseTone = baseTone < 50 ? DEAD_ZONE[0] : DEAD_ZONE[1]
  const dark = baseTone < 50
  const tinted = bc > NEUTRAL_CHROMA
  const hue = tinted ? bh : ah
  const surf = surfacesOf(baseTone, hue, (tinted ? Math.min(bc, 0.035) : NEUTRAL_CHROMA) * sat, dark)
  const all = [surf.chrome, surf.canvas, surf.raised, surf.sunken, surf.inset, surf.elevated] as const
  const dir = dark ? 1 : -1
  const from = rgbToLch(hexToRgb(surf.canvas))[0]
  // Text carries a little more of the hue than the surface below it.
  const inkC = (tinted ? Math.min(bc, 0.012) : 0.008) * sat
  const text1 = spec.overrides?.text ?? fitLightness(hue, inkC, from, dir, lerp(11, 18.5, contrast), all)
  const text2 = fitLightness(hue, inkC, from, dir, lerp(6, 11, contrast), all)
  const text3 = fitLightness(hue, inkC, from, dir, lerp(4.8, 7.2, contrast), all)
  const disabled = fitLightness(hue, inkC, from, dir, 2.4, all)
  const accentC = ac * sat
  const fillTone = toneOf(hexToRgb(spec.accent))
  const accent = atTone(ah, accentC, fillTone)
  // White and black contrast ratios multiply to 21, so the better one is at least 4.58 and always passes 4.5.
  const onAccent: HexColor = contrastRatio(accent, WHITE) >= contrastRatio(accent, BLACK) ? WHITE : BLACK
  // Hover moves the fill away from its label, so the label keeps its contrast.
  const accentHover = atTone(ah, accentC, clamp(fillTone + (onAccent === WHITE ? -5 : 5), 0, 100))
  // A container is the canvas tone moved toward the text, in the role's hue.
  const containerTone = dark ? Math.max(baseTone, 6) + 13 : baseTone - 6
  const container = (h: number, c: number): HexColor => atTone(h, (dark ? c * 0.36 : c * 0.2) * sat, containerTone)
  const on = (h: number, c: number, fill: HexColor): HexColor =>
    fitLightness(h, c * 0.85 * sat, from, dir, lerp(4.9, 7, contrast), [...all, fill])
  const accentText = on(ah, ac, container(ah, ac))
  const link = spec.overrides?.link ?? accentText
  const dotOf = ([h, c, light, darkTone]: Hue): HexColor => atTone(h, c * sat, dark ? darkTone : light)
  const statusTokens: ThemeTokenMap = {}
  for (const [role, override] of [['danger', 'danger'], ['success', 'success'], ['warn', 'warning'], ['info', undefined]] as const) {
    const entry = STATUS_HUES[role]
    const given = override === undefined ? undefined : spec.overrides?.[override]
    const fill = container(entry[0], entry[1])
    const dot = given ?? dotOf(entry)
    statusTokens[`--dsw-${role}-fg`] = given ?? on(entry[0], entry[1], fill)
    statusTokens[`--dsw-${role}-bg`] = given === undefined ? fill : withAlpha(given, dark ? 0.16 : 0.1)
    statusTokens[`--dsw-${role}-border`] = withAlpha(dot, dark ? 0.4 : 0.34)
    statusTokens[`--dsw-${role}-dot`] = dot
  }
  const categoryTokens: ThemeTokenMap = Object.fromEntries(Object.entries(CATEGORY_HUES).flatMap(([name, entry]) => {
    const [h, c] = entry
    const fill = container(h, c)
    const dot = dotOf(entry)
    return [[`--dsw-cat-${name}`, dot], [`--dsw-cat-${name}-text`, on(h, c, fill)], [`--dsw-cat-${name}-tint`, fill], [`--dsw-cat-${name}-ring`, withAlpha(dot, dark ? 0.4 : 0.34)]]
  }))
  const agentFill = container(...AGENT)
  const ink = text1
  const a = (n: number): number => n * lerp(0.6, 1.6, contrast)
  const tokens: ThemeTokenMap = {
    '--dsw-bg-chrome': surf.chrome,
    '--dsw-bg-canvas': surf.canvas,
    '--dsw-bg-surface': surf.canvas,
    '--dsw-bg-raised': surf.raised,
    '--dsw-bg-sunken': surf.sunken,
    '--dsw-bg-subtle': surf.sunken,
    '--dsw-bg-inset': surf.inset,
    '--dsw-bg-elevated': surf.elevated,
    '--dsw-bg-float': surf.elevated,
    '--dsw-text-1': text1,
    '--dsw-text-2': text2,
    '--dsw-text-3': text3,
    '--dsw-text-disabled': disabled,
    '--dsw-accent': accent,
    '--dsw-accent-hover': accentHover,
    '--dsw-accent-fg': onAccent,
    '--dsw-accent-text': accentText,
    '--dsw-link': link,
    '--dsw-selection': withAlpha(spec.overrides?.selection ?? accent, 0.3),
    ...statusTokens,
    // One red for the confirming button of a destructive dialog: the tone of the accent, so white text fits in both schemes.
    '--dsw-danger-solid': atTone(STATUS_HUES.danger[0], STATUS_HUES.danger[1] * sat, 46),
    '--dsw-danger-solid-fg': WHITE,
    '--dsw-agent-fg': on(...AGENT, agentFill),
    '--dsw-agent-bg': agentFill,
    '--dsw-agent-border': withAlpha(atTone(AGENT[0], AGENT[1] * sat, dark ? 66 : 55), dark ? 0.4 : 0.34),
    ...categoryTokens,
    '--dsw-state-hover': withAlpha(ink, a(dark ? 0.06 : 0.05)),
    '--dsw-state-selected': `color-mix(in srgb, ${SELECTED_INK} ${Math.round(a(dark ? 0.17 : 0.13) * 100)}%, transparent)`,
    '--dsw-state-pressed': withAlpha(ink, a(dark ? 0.12 : 0.11)),
    '--dsw-border-subtle': withAlpha(ink, a(dark ? 0.08 : 0.09)),
    '--dsw-border-default': withAlpha(ink, a(dark ? 0.13 : 0.14)),
    '--dsw-border-strong': withAlpha(ink, a(dark ? 0.22 : 0.24)),
    ...spec.overrides?.sidebar === undefined ? {} : { '--dsw-specific-sidebar-fill': sidebarCss(spec.overrides.sidebar) },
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
  const surfaces = ['--dsw-bg-chrome', '--dsw-bg-canvas', '--dsw-bg-raised', '--dsw-bg-sunken', '--dsw-bg-inset', '--dsw-bg-elevated'].map(name => tokens[name] as HexColor)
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
  v: THEME_SPEC_VERSION, base: '#ffffff', accent: '#5b66d6', contrast: 40, saturation: 100,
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
export const THEME_STRING_PREFIX = 'orsus-theme:'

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
 * @returns `orsus-theme:<version>:<base64url JSON>`.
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
  if (!trimmed.startsWith(THEME_STRING_PREFIX)) return { ok: false, error: 'missing orsus-theme prefix' }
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
  /** Stable id; `light` and `dark` are the stylesheet palettes. */
  id: string
  /** English display name; presets are named originally and localized by the client dictionary. */
  name: string
  /** Scheme the preset belongs to, used by the light and dark slots. */
  colorScheme: 'light' | 'dark'
  /** Generator input. tokens.css declares the output of the `light` and `dark` specs. */
  spec: ThemeSpec
  /** Whether the stylesheet already declares this preset, so nothing is applied inline. */
  stylesheet?: true
}

const preset = (id: string, name: string, colorScheme: 'light' | 'dark', base: HexColor, accent: HexColor, contrast: number, saturation = 100): ThemePreset =>
  ({ id, name, colorScheme, spec: { v: THEME_SPEC_VERSION, base, accent, contrast, saturation } })

/** Built-in presets: the stylesheet pair first, then generated themes. */
export const THEME_PRESETS: readonly ThemePreset[] = Object.freeze([
  { ...preset('light', 'Orsus light', 'light', '#ffffff', '#5b66d6', 40), stylesheet: true },
  { ...preset('dark', 'Orsus dark', 'dark', '#131316', '#5b66d6', 40), stylesheet: true },
  preset('paper', 'Paper', 'light', '#fdfcfa', '#5b66d6', 45, 90),
  preset('graphite', 'Graphite', 'dark', '#1f2023', '#7c88e6', 50, 80),
  preset('midnight', 'Midnight', 'dark', '#111523', '#7aa2ff', 50, 90),
  preset('onyx', 'Onyx', 'dark', '#000000', '#a78bfa', 55, 85),
  preset('dusk', 'Dusk', 'dark', '#211c29', '#e3a0c2', 50, 85),
  preset('forest', 'Forest', 'dark', '#141d18', '#66c799', 50, 85),
  preset('tide', 'Tide', 'light', '#f5fafb', '#0e7490', 45, 90),
  preset('ember', 'Ember', 'dark', '#1e1715', '#f0905c', 50, 85),
  preset('sepia', 'Sepia', 'light', '#f8f2e4', '#9a5b13', 50, 85),
  preset('contrast-light', 'High contrast light', 'light', '#ffffff', '#0b3dd6', 100),
  preset('contrast-dark', 'High contrast dark', 'dark', '#000000', '#7fb0ff', 100),
])

/**
 * Colors a preview of one preset paints with, equal to the colors its pages show.
 * @param entry - built-in preset.
 * @returns the generated tokens.
 */
export function presetTokens(entry: ThemePreset): ThemeTokenMap {
  return generateTheme(entry.spec).tokens
}

/**
 * Find a built-in preset.
 * @param id - preset id.
 * @returns the preset, or undefined.
 */
export function presetById(id: string): ThemePreset | undefined {
  return THEME_PRESETS.find(entry => entry.id === id)
}
