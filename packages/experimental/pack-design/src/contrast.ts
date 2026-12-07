/**
 * Color parsing, alpha compositing, WCAG 2.1 contrast ratio, and APCA perceptual lightness contrast (Lc) checker.
 * @module @moonweaveai/cantilune-experimental-pack-design/contrast
 */

import type { WcagLevel } from './config.ts'
import { PackDesignError } from './errors.ts'

/** Normalized RGBA color with channels in `[0, 255]` and alpha in `[0, 1]`. */
export interface RgbaColor {
  /** Red channel `0..255`. */
  readonly r: number
  /** Green channel `0..255`. */
  readonly g: number
  /** Blue channel `0..255`. */
  readonly b: number
  /** Alpha channel `0..1`. */
  readonly a: number
}

/** Usage role that selects the WCAG 2.1 and APCA contrast thresholds. */
export type ContrastRole = 'normal-text' | 'large-text' | 'ui-component'

/** One foreground/background pair to evaluate. */
export interface ContrastPairInput {
  /** Optional label identifying the pair in reports (for example `text.primary on surface.default`). */
  readonly name?: string | undefined
  /** Foreground color (hex, rgb/rgba, hsl/hsla, or DTCG sRGB color object). */
  readonly foreground: string | DtcgSrgbColorInput
  /** Background color (hex, rgb/rgba, hsl/hsla, or DTCG sRGB color object). */
  readonly background: string | DtcgSrgbColorInput
  /** Usage role selecting threshold values; defaults to `'normal-text'`. */
  readonly role?: ContrastRole | undefined
}

/** W3C DTCG structured color input accepted by {@link parseColor}. */
export interface DtcgSrgbColorInput {
  readonly colorSpace: string
  readonly components: readonly [number, number, number]
  readonly alpha?: number | undefined
  readonly hex?: string | undefined
}

/** Threshold options controlling contrast pass/fail checks. */
export interface ContrastCheckOptions {
  /** Target WCAG 2.1 conformance level (`'AA'` or `'AAA'`). */
  readonly wcagLevel: WcagLevel
  /** Minimum absolute APCA Lc for `normal-text`. */
  readonly minApcaBodyLc: number
  /** Minimum absolute APCA Lc for `large-text` and `ui-component`. */
  readonly minApcaLargeLc: number
}

/** Detailed contrast evaluation of one foreground/background pair. */
export interface ContrastPairResult {
  /** Label from input, or `<foreground> on <background>`. */
  readonly name: string
  /** Normalized foreground hex string (`#rrggbb`). */
  readonly foregroundHex: string
  /** Normalized background hex string (`#rrggbb`). */
  readonly backgroundHex: string
  /** Usage role evaluated. */
  readonly role: ContrastRole
  /** WCAG 2.1 contrast ratio rounded to 2 decimal places (`1..21`). */
  readonly wcagRatio: number
  /** Whether the pair satisfies WCAG 2.1 AA for its role. */
  readonly wcagAA: boolean
  /** Whether the pair satisfies WCAG 2.1 AAA for its role (`ui-component` matches AA). */
  readonly wcagAAA: boolean
  /** Signed APCA Lc value rounded to 1 decimal place (positive for dark-on-light, negative for light-on-dark). */
  readonly apcaLc: number
  /** Absolute APCA Lc magnitude rounded to 1 decimal place. */
  readonly apcaAbsLc: number
  /** Whether the pair satisfies the configured APCA threshold for its role. */
  readonly apcaPassed: boolean
  /** Required WCAG 2.1 ratio for the requested level and role. */
  readonly requiredWcagRatio: number
  /** Required absolute APCA Lc for the requested role. */
  readonly requiredApcaLc: number
  /** True only when both the target WCAG level and APCA threshold pass. */
  readonly passed: boolean
  /** Concrete failure summary when `passed` is false. */
  readonly failureReason?: string | undefined
}

/** Batch result returned by {@link checkContrastBatch}. */
export interface ContrastBatchResult {
  /** True when every evaluated pair passed. */
  readonly passed: boolean
  /** Total number of pairs evaluated. */
  readonly total: number
  /** Number of failing pairs. */
  readonly failedCount: number
  /** Results for all pairs in input order. */
  readonly results: readonly ContrastPairResult[]
  /** Subset of {@link results} whose `passed` field is false. */
  readonly failures: readonly ContrastPairResult[]
}

/** WCAG 2.1 normative contrast ratio thresholds. */
export const WCAG_THRESHOLDS: Readonly<Record<ContrastRole, Readonly<Record<WcagLevel, number>>>> = {
  'normal-text': { AA: 4.5, AAA: 7.0 },
  'large-text': { AA: 3.0, AAA: 4.5 },
  'ui-component': { AA: 3.0, AAA: 3.0 },
}

// W3C WCAG 3.0 APCA-W3 0.0.98G-4g specification constants.
const APCA_MAIN_TRC = 2.4
const APCA_SRCO = 0.2126729
const APCA_SGCO = 0.7151522
const APCA_SBCO = 0.0721750
const APCA_BLK_THRS = 0.022
const APCA_BLK_CLMP = 1.414
const APCA_NORM_BG = 0.56
const APCA_NORM_TXT = 0.57
const APCA_REV_BG = 0.65
const APCA_REV_TXT = 0.62
const APCA_SCALE_BOW = 1.14
const APCA_SCALE_WOB = 1.14
const APCA_LO_BOW_OFFSET = 0.027
const APCA_LO_WOB_OFFSET = 0.027
const APCA_LO_CLIP = 0.1
const APCA_DELTA_Y_MIN = 0.0005

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function parseHexColor(text: string): RgbaColor | undefined {
  const match = /^#([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/iu.exec(text)
  if (match === null) return undefined
  const hex = match[1] as string
  if (hex.length === 3 || hex.length === 4) {
    const r = Number.parseInt(hex.charAt(0).repeat(2), 16)
    const g = Number.parseInt(hex.charAt(1).repeat(2), 16)
    const b = Number.parseInt(hex.charAt(2).repeat(2), 16)
    const a = hex.length === 4 ? Number.parseInt(hex.charAt(3).repeat(2), 16) / 255 : 1
    return { r, g, b, a }
  }
  const r = Number.parseInt(hex.slice(0, 2), 16)
  const g = Number.parseInt(hex.slice(2, 4), 16)
  const b = Number.parseInt(hex.slice(4, 6), 16)
  const a = hex.length === 8 ? Number.parseInt(hex.slice(6, 8), 16) / 255 : 1
  return { r, g, b, a }
}

function parseAlpha(raw: string | undefined): number | undefined {
  if (raw === undefined) return 1
  const trimmed = raw.trim()
  if (trimmed.endsWith('%')) {
    const pct = Number(trimmed.slice(0, -1))
    return Number.isFinite(pct) && pct >= 0 && pct <= 100 ? pct / 100 : undefined
  }
  const num = Number(trimmed)
  return Number.isFinite(num) && num >= 0 && num <= 1 ? num : undefined
}

function parseRgbChannel(raw: string): number | undefined {
  const trimmed = raw.trim()
  if (trimmed.endsWith('%')) {
    const pct = Number(trimmed.slice(0, -1))
    return Number.isFinite(pct) && pct >= 0 && pct <= 100 ? (pct / 100) * 255 : undefined
  }
  const num = Number(trimmed)
  return Number.isFinite(num) && num >= 0 && num <= 255 ? num : undefined
}

function parseRgbColor(text: string): RgbaColor | undefined {
  const match = /^rgba?\(\s*([^)]+)\s*\)$/iu.exec(text)
  if (match === null) return undefined
  const body = match[1] as string
  let channels: string[]
  let alphaRaw: string | undefined
  if (body.includes(',')) {
    const parts = body.split(',').map(part => part.trim())
    if (parts.length !== 3 && parts.length !== 4) return undefined
    channels = parts.slice(0, 3)
    alphaRaw = parts[3]
  } else {
    const [rgbPart, slashAlpha, ...extra] = body.split('/')
    if (rgbPart === undefined || extra.length > 0) return undefined
    channels = rgbPart.trim().split(/\s+/u)
    if (channels.length !== 3) return undefined
    alphaRaw = slashAlpha
  }
  const r = parseRgbChannel(channels[0] as string)
  const g = parseRgbChannel(channels[1] as string)
  const b = parseRgbChannel(channels[2] as string)
  const a = parseAlpha(alphaRaw)
  if (r === undefined || g === undefined || b === undefined || a === undefined) return undefined
  return { r, g, b, a }
}

function hslToRgb(hueDeg: number, satPct: number, lightPct: number): { r: number; g: number; b: number } {
  const h = ((hueDeg % 360) + 360) % 360
  const s = clamp(satPct / 100, 0, 1)
  const l = clamp(lightPct / 100, 0, 1)
  const c = (1 - Math.abs(2 * l - 1)) * s
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1))
  const m = l - c / 2
  let rp = 0
  let gp = 0
  let bp = 0
  if (h < 60) {
    rp = c; gp = x
  } else if (h < 120) {
    rp = x; gp = c
  } else if (h < 180) {
    gp = c; bp = x
  } else if (h < 240) {
    gp = x; bp = c
  } else if (h < 300) {
    rp = x; bp = c
  } else {
    rp = c; bp = x
  }
  return { r: (rp + m) * 255, g: (gp + m) * 255, b: (bp + m) * 255 }
}

function parseHslColor(text: string): RgbaColor | undefined {
  const match = /^hsla?\(\s*([^)]+)\s*\)$/iu.exec(text)
  if (match === null) return undefined
  const body = match[1] as string
  let parts: string[]
  let alphaRaw: string | undefined
  if (body.includes(',')) {
    const split = body.split(',').map(part => part.trim())
    if (split.length !== 3 && split.length !== 4) return undefined
    parts = split.slice(0, 3)
    alphaRaw = split[3]
  } else {
    const [hslPart, slashAlpha, ...extra] = body.split('/')
    if (hslPart === undefined || extra.length > 0) return undefined
    parts = hslPart.trim().split(/\s+/u)
    if (parts.length !== 3) return undefined
    alphaRaw = slashAlpha
  }
  const hStr = (parts[0] as string).replace(/deg$/iu, '')
  const sStr = parts[1] as string
  const lStr = parts[2] as string
  if (!sStr.endsWith('%') || !lStr.endsWith('%')) return undefined
  const h = Number(hStr)
  const s = Number(sStr.slice(0, -1))
  const l = Number(lStr.slice(0, -1))
  const a = parseAlpha(alphaRaw)
  if (!Number.isFinite(h) || !Number.isFinite(s) || !Number.isFinite(l) || s < 0 || s > 100 || l < 0 || l > 100 || a === undefined) {
    return undefined
  }
  const rgb = hslToRgb(h, s, l)
  return { ...rgb, a }
}

/**
 * Parse a CSS color string (`#rgb`, `#rgba`, `#rrggbb`, `#rrggbbaa`, `rgb()`, `rgba()`, `hsl()`, `hsla()`)
 * or a W3C DTCG sRGB color object into normalized RGBA channels.
 * @param input - color literal or DTCG color object.
 * @returns normalized RGBA channels.
 * @throws PackDesignError `DESIGN_CONTRAST_INVALID_COLOR` when the color cannot be parsed or uses an unsupported color space.
 */
export function parseColor(input: string | DtcgSrgbColorInput): RgbaColor {
  if (typeof input === 'string') {
    const trimmed = input.trim()
    const parsed = parseHexColor(trimmed) ?? parseRgbColor(trimmed) ?? parseHslColor(trimmed)
    if (parsed !== undefined) return parsed
    throw new PackDesignError(`Unsupported or malformed color value: "${trimmed}".`, 'DESIGN_CONTRAST_INVALID_COLOR')
  }
  if (input.hex !== undefined) {
    const parsedHex = parseHexColor(input.hex.trim())
    if (parsedHex !== undefined) {
      const alpha = input.alpha ?? parsedHex.a
      if (!Number.isFinite(alpha) || alpha < 0 || alpha > 1) {
        throw new PackDesignError('DTCG color alpha must be between 0 and 1.', 'DESIGN_CONTRAST_INVALID_COLOR')
      }
      return { r: parsedHex.r, g: parsedHex.g, b: parsedHex.b, a: alpha }
    }
  }
  if (input.colorSpace.toLowerCase() !== 'srgb') {
    throw new PackDesignError(
      `Unsupported DTCG colorSpace "${input.colorSpace}" for contrast calculation; provide srgb or a hex fallback.`,
      'DESIGN_CONTRAST_INVALID_COLOR',
    )
  }
  const [cr, cg, cb] = input.components
  const alpha = input.alpha ?? 1
  if (
    !Number.isFinite(cr) || !Number.isFinite(cg) || !Number.isFinite(cb)
    || cr < 0 || cr > 1 || cg < 0 || cg > 1 || cb < 0 || cb > 1
    || !Number.isFinite(alpha) || alpha < 0 || alpha > 1
  ) {
    throw new PackDesignError('DTCG sRGB color components and alpha must be finite numbers in [0, 1].', 'DESIGN_CONTRAST_INVALID_COLOR')
  }
  return { r: cr * 255, g: cg * 255, b: cb * 255, a: alpha }
}

/**
 * Format an RGBA color as a lowercase 6-digit hex string (`#rrggbb`).
 * @param color - RGBA color.
 * @returns `#rrggbb` string.
 */
export function formatHex(color: RgbaColor): string {
  const hexByte = (channel: number): string => Math.round(clamp(channel, 0, 255)).toString(16).padStart(2, '0')
  return `#${hexByte(color.r)}${hexByte(color.g)}${hexByte(color.b)}`
}

/**
 * Alpha-composite a foreground color over an opaque background color using standard Porter-Duff source-over blending.
 * @param foreground - top color, potentially translucent.
 * @param background - bottom opaque backdrop color.
 * @returns opaque composited RGBA color (`a = 1`).
 */
export function compositeOver(foreground: RgbaColor, background: RgbaColor): RgbaColor {
  const alpha = clamp(foreground.a, 0, 1)
  if (alpha >= 1) return { r: foreground.r, g: foreground.g, b: foreground.b, a: 1 }
  return {
    r: foreground.r * alpha + background.r * (1 - alpha),
    g: foreground.g * alpha + background.g * (1 - alpha),
    b: foreground.b * alpha + background.b * (1 - alpha),
    a: 1,
  }
}

/**
 * Compute WCAG 2.1 relative luminance `L` in `[0, 1]` for an sRGB color.
 * @param color - opaque sRGB color.
 * @returns relative luminance.
 */
export function relativeLuminance(color: RgbaColor): number {
  const linearize = (channel: number): number => {
    const srgb = clamp(channel / 255, 0, 1)
    return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * linearize(color.r) + 0.7152 * linearize(color.g) + 0.0722 * linearize(color.b)
}

/**
 * Compute the WCAG 2.1 contrast ratio (`1` to `21`) between a foreground and background color.
 * Translucent foregrounds are composited over the background first.
 * @param foreground - foreground color.
 * @param background - background color.
 * @returns WCAG 2.1 contrast ratio.
 */
export function wcagContrastRatio(foreground: RgbaColor, background: RgbaColor): number {
  const effectiveFg = compositeOver(foreground, background)
  const l1 = relativeLuminance(effectiveFg)
  const l2 = relativeLuminance(background)
  const lighter = Math.max(l1, l2)
  const darker = Math.min(l1, l2)
  return (lighter + 0.05) / (darker + 0.05)
}

function apcaLuminance(color: RgbaColor): number {
  const toLinear = (channel: number): number => (clamp(channel / 255, 0, 1)) ** APCA_MAIN_TRC
  const y = APCA_SRCO * toLinear(color.r) + APCA_SGCO * toLinear(color.g) + APCA_SBCO * toLinear(color.b)
  return y > APCA_BLK_THRS ? y : y + (APCA_BLK_THRS - y) ** APCA_BLK_CLMP
}

/**
 * Compute the signed APCA-W3 (0.0.98G-4g) perceptual lightness contrast `Lc` value (`-108` to `+106`).
 * Positive values indicate dark text on a light background; negative values indicate light text on a dark background.
 * @param foreground - text or glyph color.
 * @param background - background surface color.
 * @returns signed APCA Lc value.
 */
export function apcaContrastLc(foreground: RgbaColor, background: RgbaColor): number {
  const effectiveFg = compositeOver(foreground, background)
  const txtY = apcaLuminance(effectiveFg)
  const bgY = apcaLuminance(background)
  if (Math.abs(bgY - txtY) < APCA_DELTA_Y_MIN) return 0
  if (bgY > txtY) {
    const sapc = (bgY ** APCA_NORM_BG - txtY ** APCA_NORM_TXT) * APCA_SCALE_BOW
    return sapc < APCA_LO_CLIP ? 0 : (sapc - APCA_LO_BOW_OFFSET) * 100
  }
  const sapc = (bgY ** APCA_REV_BG - txtY ** APCA_REV_TXT) * APCA_SCALE_WOB
  return sapc > -APCA_LO_CLIP ? 0 : (sapc + APCA_LO_WOB_OFFSET) * 100
}

function roundTo(value: number, decimals: number): number {
  const factor = 10 ** decimals
  return Math.round(value * factor) / factor
}

/**
 * Evaluate one foreground/background pair against WCAG 2.1 AA/AAA and APCA Lc thresholds.
 * @param pair - foreground, background, optional label, and usage role.
 * @param options - WCAG level and APCA minimum Lc thresholds.
 * @returns detailed pass/fail result with concrete contrast ratios.
 * @throws PackDesignError `DESIGN_CONTRAST_INVALID_COLOR` when either color is invalid.
 */
export function checkColorContrast(pair: ContrastPairInput, options: ContrastCheckOptions): ContrastPairResult {
  const fgRaw = parseColor(pair.foreground)
  const bgRaw = parseColor(pair.background)
  const effectiveFg = compositeOver(fgRaw, bgRaw)
  const role: ContrastRole = pair.role ?? 'normal-text'
  const rawWcag = wcagContrastRatio(fgRaw, bgRaw)
  const rawApca = apcaContrastLc(fgRaw, bgRaw)
  const wcagRatio = roundTo(rawWcag, 2)
  const apcaLc = roundTo(rawApca, 1)
  const apcaAbsLc = roundTo(Math.abs(rawApca), 1)

  const aaRequired = WCAG_THRESHOLDS[role].AA
  const aaaRequired = WCAG_THRESHOLDS[role].AAA
  const requiredWcagRatio = WCAG_THRESHOLDS[role][options.wcagLevel]
  const requiredApcaLc = role === 'normal-text' ? options.minApcaBodyLc : options.minApcaLargeLc

  const wcagAA = rawWcag >= aaRequired
  const wcagAAA = rawWcag >= aaaRequired
  const wcagTargetPassed = rawWcag >= requiredWcagRatio
  const apcaPassed = Math.abs(rawApca) >= requiredApcaLc
  const passed = wcagTargetPassed && apcaPassed

  const foregroundHex = formatHex(effectiveFg)
  const backgroundHex = formatHex(bgRaw)
  const name = pair.name ?? `${foregroundHex} on ${backgroundHex}`

  const reasons: string[] = []
  if (!wcagTargetPassed) {
    reasons.push(`WCAG ${options.wcagLevel} (${role}) ratio ${wcagRatio.toFixed(2)}:1 is below required ${requiredWcagRatio.toFixed(1)}:1`)
  }
  if (!apcaPassed) {
    reasons.push(`APCA |Lc| ${apcaAbsLc.toFixed(1)} is below required ${requiredApcaLc.toFixed(1)}`)
  }

  return {
    name,
    foregroundHex,
    backgroundHex,
    role,
    wcagRatio,
    wcagAA,
    wcagAAA,
    apcaLc,
    apcaAbsLc,
    apcaPassed,
    requiredWcagRatio,
    requiredApcaLc,
    passed,
    ...(reasons.length > 0 ? { failureReason: reasons.join('; ') } : {}),
  }
}

/**
 * Evaluate a list of color pairs and partition failing pairs with their concrete contrast ratios.
 * @param pairs - foreground/background pairs to check.
 * @param options - WCAG level and APCA minimum Lc thresholds.
 * @returns batch summary, full results, and failing pairs.
 * @throws PackDesignError `DESIGN_CONTRAST_INVALID_COLOR` when any color in `pairs` is malformed.
 */
export function checkContrastBatch(pairs: readonly ContrastPairInput[], options: ContrastCheckOptions): ContrastBatchResult {
  const results = pairs.map(pair => checkColorContrast(pair, options))
  const failures = results.filter(result => !result.passed)
  return {
    passed: failures.length === 0,
    total: results.length,
    failedCount: failures.length,
    results,
    failures,
  }
}
