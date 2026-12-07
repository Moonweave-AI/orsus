/**
 * W3C Design Tokens Community Group (DTCG) parser, validator, alias resolver with cycle detection,
 * and deterministic CSS custom property / JSON exporters.
 * @module @moonweaveai/cantilune-experimental-pack-design/tokens
 */

import { formatHex, parseColor, type DtcgSrgbColorInput } from './contrast.ts'
import { PackDesignError } from './errors.ts'

/** Supported W3C DTCG `$type` values. */
export const DTCG_TOKEN_TYPES = [
  'color',
  'dimension',
  'fontFamily',
  'fontWeight',
  'duration',
  'cubicBezier',
  'number',
  'strokeStyle',
  'border',
  'transition',
  'shadow',
  'gradient',
  'typography',
] as const

/** One W3C DTCG `$type`. */
export type DtcgTokenType = (typeof DTCG_TOKEN_TYPES)[number]

const DTCG_TYPE_SET: ReadonlySet<string> = new Set(DTCG_TOKEN_TYPES)
const ALIAS_PATTERN = /^\{([^{}]+)\}$/u
const DIMENSION_PATTERN = /^-?(?:\d+|\d*\.\d+)(px|rem|em|%|vw|vh)$/u
const DURATION_PATTERN = /^(?:\d+|\d*\.\d+)(ms|s)$/u
const FONT_WEIGHT_KEYWORDS: ReadonlySet<string> = new Set([
  'thin', 'hairline', 'extra-light', 'ultra-light', 'light', 'normal', 'regular', 'book',
  'medium', 'semi-bold', 'demi-bold', 'bold', 'extra-bold', 'ultra-bold', 'black', 'heavy',
  'extra-black', 'ultra-black',
])
const STROKE_STYLE_KEYWORDS: ReadonlySet<string> = new Set([
  'solid', 'dashed', 'dotted', 'double', 'groove', 'ridge', 'outset', 'inset',
])
const FONT_WEIGHT_TO_CSS: Readonly<Record<string, string>> = {
  thin: '100',
  hairline: '100',
  'extra-light': '200',
  'ultra-light': '200',
  light: '300',
  normal: '400',
  regular: '400',
  book: '400',
  medium: '500',
  'semi-bold': '600',
  'demi-bold': '600',
  bold: '700',
  'extra-bold': '800',
  'ultra-bold': '800',
  black: '900',
  heavy: '900',
  'extra-black': '950',
  'ultra-black': '950',
}

/** Severity of a token validation finding. */
export type TokenIssueSeverity = 'error' | 'warning'

/** One diagnostic reported by {@link validateDtcgTokens}. */
export interface TokenValidationIssue {
  /** Dotted token or group path where the problem occurred. */
  readonly path: string
  /** Whether the problem invalidates the token document. */
  readonly severity: TokenIssueSeverity
  /** Machine-readable issue code. */
  readonly code:
    | 'INVALID_DOCUMENT'
    | 'INVALID_NAME'
    | 'MAX_DEPTH'
    | 'MAX_TOKENS'
    | 'MISSING_TYPE'
    | 'UNKNOWN_TYPE'
    | 'INVALID_VALUE'
    | 'UNRESOLVED_ALIAS'
    | 'ALIAS_CYCLE'
    | 'ALIAS_DEPTH'
  /** Concrete description of what is wrong. */
  readonly message: string
}

/** A single resolved DTCG leaf token. */
export interface ResolvedDesignToken {
  /** Dotted path (for example `color.brand.primary`). */
  readonly path: string
  /** Effective DTCG `$type` (explicit, inherited from a group, or resolved from an alias target). */
  readonly type: DtcgTokenType
  /** Raw `$value` as authored in the source document. */
  readonly rawValue: unknown
  /** Concrete resolved value after following all DTCG aliases. */
  readonly value: unknown
  /** Direct alias target path when authored as `{a.b.c}`. */
  readonly aliasOf?: string | undefined
  /** Optional `$description` metadata. */
  readonly description?: string | undefined
  /** Optional `$deprecated` flag or migration note. */
  readonly deprecated?: boolean | string | undefined
}

/** Limits enforced when validating and resolving a DTCG document. */
export interface TokenValidationLimits {
  /** Largest JSON input size in UTF-8 bytes. */
  readonly maxTokenJsonBytes: number
  /** Maximum group nesting depth. */
  readonly maxTokenDepth: number
  /** Maximum alias resolution chain depth. */
  readonly maxAliasDepth: number
  /** Maximum leaf token count. */
  readonly maxTokens: number
}

/** Complete outcome of {@link validateDtcgTokens} or {@link parseDtcgJson}. */
export interface DtcgValidationResult {
  /** True when zero `error`-severity issues were found. */
  readonly valid: boolean
  /** Resolved tokens sorted lexicographically by path. */
  readonly tokens: readonly ResolvedDesignToken[]
  /** Validation errors and warnings in discovery order. */
  readonly issues: readonly TokenValidationIssue[]
  /** Summary counts of the token set. */
  readonly stats: {
    readonly total: number
    readonly aliases: number
    readonly byType: Readonly<Record<string, number>>
  }
}

/** Options for {@link exportTokensToCss}. */
export interface CssExportOptions {
  /** Custom property prefix (for example `ds` produces `--ds-color-primary`). */
  readonly prefix: string
  /** CSS selector wrapping the custom property declarations; defaults to `:root`. */
  readonly selector?: string | undefined
}

interface RawTokenEntry {
  readonly path: string
  readonly rawValue: unknown
  readonly explicitType?: string | undefined
  readonly inheritedType?: string | undefined
  readonly description?: string | undefined
  readonly deprecated?: boolean | string | undefined
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isValidTokenName(segment: string): boolean {
  return segment.length > 0 && !segment.startsWith('$') && !/[.{}]/u.test(segment)
}

function parseAliasTarget(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const match = ALIAS_PATTERN.exec(value.trim())
  return match?.[1]?.trim()
}

function isDtcgSrgbObject(value: unknown): value is DtcgSrgbColorInput {
  if (!isPlainObject(value)) return false
  if (typeof value.colorSpace !== 'string') return false
  if (!Array.isArray(value.components) || value.components.length !== 3) return false
  return value.components.every(component => typeof component === 'number' && Number.isFinite(component))
}

function validateDimension(value: unknown): string | undefined {
  if (typeof value === 'string') {
    return DIMENSION_PATTERN.test(value.trim()) ? undefined : 'dimension must be a numeric value with unit (px, rem, em, %, vw, vh)'
  }
  if (isPlainObject(value)) {
    const num = value.value
    const unit = value.unit
    if (typeof num === 'number' && Number.isFinite(num) && (unit === 'px' || unit === 'rem' || unit === 'em' || unit === '%')) {
      return undefined
    }
    return 'dimension object must have finite numeric `value` and unit (`px`, `rem`, `em`, or `%`)'
  }
  return 'dimension must be a CSS dimension string or `{ value, unit }` object'
}

function validateDuration(value: unknown): string | undefined {
  if (typeof value === 'string') {
    return DURATION_PATTERN.test(value.trim()) ? undefined : 'duration must be a non-negative number followed by `ms` or `s`'
  }
  if (isPlainObject(value)) {
    if (typeof value.value === 'number' && Number.isFinite(value.value) && value.value >= 0 && (value.unit === 'ms' || value.unit === 's')) {
      return undefined
    }
    return 'duration object must have non-negative numeric `value` and unit (`ms` or `s`)'
  }
  return 'duration must be a CSS duration string or `{ value, unit }` object'
}

function validateColorValue(value: unknown): string | undefined {
  if (typeof value === 'string') {
    try {
      parseColor(value)
      return undefined
    } catch (error: unknown) {
      return error instanceof Error ? error.message : 'invalid color value'
    }
  }
  if (isDtcgSrgbObject(value)) {
    if (value.colorSpace.toLowerCase() === 'srgb' || typeof value.hex === 'string') {
      try {
        parseColor(value)
        return undefined
      } catch (error: unknown) {
        return error instanceof Error ? error.message : 'invalid DTCG color object'
      }
    }
    // Non-sRGB DTCG color spaces (oklch, display-p3, lab, etc.) are structurally valid with 3 finite components.
    if (value.alpha !== undefined && (typeof value.alpha !== 'number' || !Number.isFinite(value.alpha) || value.alpha < 0 || value.alpha > 1)) {
      return 'color object alpha must be a finite number in [0, 1]'
    }
    return undefined
  }
  return 'color must be a CSS color string or a DTCG color object with `{ colorSpace, components }`'
}

function validateFontWeight(value: unknown): string | undefined {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value >= 1 && value <= 1000 ? undefined : 'numeric fontWeight must be between 1 and 1000'
  }
  if (typeof value === 'string') {
    return FONT_WEIGHT_KEYWORDS.has(value.trim().toLowerCase())
      ? undefined
      : `fontWeight string "${value}" is not a standard DTCG font weight keyword`
  }
  return 'fontWeight must be a number in [1, 1000] or a standard DTCG weight keyword'
}

function validateCubicBezier(value: unknown): string | undefined {
  if (!Array.isArray(value) || value.length !== 4 || !value.every(item => typeof item === 'number' && Number.isFinite(item))) {
    return 'cubicBezier must be a 4-number array [x1, y1, x2, y2]'
  }
  const x1 = value[0] as number
  const x2 = value[2] as number
  if (x1 < 0 || x1 > 1 || x2 < 0 || x2 > 1) {
    return 'cubicBezier x1 and x2 control points must lie in [0, 1]'
  }
  return undefined
}

function validateStrokeStyle(value: unknown): string | undefined {
  if (typeof value === 'string') {
    return STROKE_STYLE_KEYWORDS.has(value) ? undefined : `strokeStyle "${value}" is not a valid DTCG stroke keyword`
  }
  if (isPlainObject(value) && Array.isArray(value.dashArray) && value.dashArray.every(item => validateDimension(item) === undefined)) {
    return undefined
  }
  return 'strokeStyle must be a standard keyword or an object with a valid `dashArray`'
}

function validateShadowItem(value: unknown): string | undefined {
  if (!isPlainObject(value)) return 'shadow must be an object with color, offsetX, offsetY, blur, and spread'
  const colorErr = validateColorValue(value.color)
  if (colorErr !== undefined) return `shadow.color: ${colorErr}`
  for (const field of ['offsetX', 'offsetY', 'blur', 'spread'] as const) {
    const dimErr = validateDimension(value[field])
    if (dimErr !== undefined) return `shadow.${field}: ${dimErr}`
  }
  if (value.inset !== undefined && typeof value.inset !== 'boolean') return 'shadow.inset must be a boolean'
  return undefined
}

function validateValueForType(type: DtcgTokenType, value: unknown): string | undefined {
  switch (type) {
    case 'color':
      return validateColorValue(value)
    case 'dimension':
      return validateDimension(value)
    case 'fontFamily':
      if (typeof value === 'string' && value.trim().length > 0) return undefined
      if (Array.isArray(value) && value.length > 0 && value.every(item => typeof item === 'string' && item.trim().length > 0)) {
        return undefined
      }
      return 'fontFamily must be a non-empty string or non-empty array of strings'
    case 'fontWeight':
      return validateFontWeight(value)
    case 'duration':
      return validateDuration(value)
    case 'cubicBezier':
      return validateCubicBezier(value)
    case 'number':
      return typeof value === 'number' && Number.isFinite(value) ? undefined : 'number token must have a finite numeric $value'
    case 'strokeStyle':
      return validateStrokeStyle(value)
    case 'border': {
      if (!isPlainObject(value)) return 'border must be an object with color, width, and style'
      const colorErr = validateColorValue(value.color)
      if (colorErr !== undefined) return `border.color: ${colorErr}`
      const widthErr = validateDimension(value.width)
      if (widthErr !== undefined) return `border.width: ${widthErr}`
      const styleErr = validateStrokeStyle(value.style)
      if (styleErr !== undefined) return `border.style: ${styleErr}`
      return undefined
    }
    case 'transition': {
      if (!isPlainObject(value)) return 'transition must be an object with duration, delay, and timingFunction'
      const durationErr = validateDuration(value.duration)
      if (durationErr !== undefined) return `transition.duration: ${durationErr}`
      const delayErr = validateDuration(value.delay)
      if (delayErr !== undefined) return `transition.delay: ${delayErr}`
      const timingErr = validateCubicBezier(value.timingFunction)
      if (timingErr !== undefined) return `transition.timingFunction: ${timingErr}`
      return undefined
    }
    case 'shadow':
      if (Array.isArray(value)) {
        if (value.length === 0) return 'shadow array must contain at least one shadow object'
        for (const item of value) {
          const err = validateShadowItem(item)
          if (err !== undefined) return err
        }
        return undefined
      }
      return validateShadowItem(value)
    case 'gradient': {
      if (!Array.isArray(value) || value.length < 2) return 'gradient must be an array of at least 2 color stops'
      for (const stop of value) {
        if (!isPlainObject(stop)) return 'each gradient stop must be an object with color and position'
        const colorErr = validateColorValue(stop.color)
        if (colorErr !== undefined) return `gradient stop color: ${colorErr}`
        if (typeof stop.position !== 'number' || !Number.isFinite(stop.position) || stop.position < 0 || stop.position > 1) {
          return 'gradient stop position must be a finite number in [0, 1]'
        }
      }
      return undefined
    }
    case 'typography': {
      if (!isPlainObject(value)) return 'typography must be an object with fontFamily, fontSize, fontWeight, and lineHeight'
      const familyErr = validateValueForType('fontFamily', value.fontFamily)
      if (familyErr !== undefined) return `typography.fontFamily: ${familyErr}`
      const sizeErr = validateDimension(value.fontSize)
      if (sizeErr !== undefined) return `typography.fontSize: ${sizeErr}`
      const weightErr = validateFontWeight(value.fontWeight)
      if (weightErr !== undefined) return `typography.fontWeight: ${weightErr}`
      if (typeof value.lineHeight !== 'number' || !Number.isFinite(value.lineHeight) || value.lineHeight <= 0) {
        return 'typography.lineHeight must be a positive finite number'
      }
      if (value.letterSpacing !== undefined) {
        const spacingErr = validateDimension(value.letterSpacing)
        if (spacingErr !== undefined) return `typography.letterSpacing: ${spacingErr}`
      }
      return undefined
    }
  }
}

function collectRawTokens(
  node: Record<string, unknown>,
  prefix: readonly string[],
  inheritedType: string | undefined,
  limits: TokenValidationLimits,
  rawTokens: Map<string, RawTokenEntry>,
  issues: TokenValidationIssue[],
): void {
  if (prefix.length > limits.maxTokenDepth) {
    issues.push({
      path: prefix.join('.'),
      severity: 'error',
      code: 'MAX_DEPTH',
      message: `Group depth exceeds configured limit of ${String(limits.maxTokenDepth)}.`,
    })
    return
  }

  let groupType = inheritedType
  if ('$type' in node) {
    if (typeof node.$type === 'string' && DTCG_TYPE_SET.has(node.$type)) {
      groupType = node.$type
    } else {
      issues.push({
        path: prefix.join('.') || '$root',
        severity: 'error',
        code: 'UNKNOWN_TYPE',
        message: `Unsupported group $type "${String(node.$type)}".`,
      })
    }
  }

  for (const [key, child] of Object.entries(node)) {
    if (key.startsWith('$')) continue
    const pathParts = [...prefix, key]
    const path = pathParts.join('.')
    if (!isValidTokenName(key)) {
      issues.push({
        path,
        severity: 'error',
        code: 'INVALID_NAME',
        message: `Token or group name "${key}" must be non-empty and must not start with "$" or contain ".", "{", or "}".`,
      })
      continue
    }
    if (!isPlainObject(child)) {
      issues.push({
        path,
        severity: 'error',
        code: 'INVALID_DOCUMENT',
        message: `Node at "${path}" must be a DTCG group object or a token object containing "$value".`,
      })
      continue
    }
    if ('$value' in child) {
      if (rawTokens.size >= limits.maxTokens) {
        issues.push({
          path,
          severity: 'error',
          code: 'MAX_TOKENS',
          message: `Token count exceeds configured limit of ${String(limits.maxTokens)}.`,
        })
        return
      }
      const explicitType = typeof child.$type === 'string' ? child.$type : undefined
      if ('$type' in child && (typeof child.$type !== 'string' || !DTCG_TYPE_SET.has(child.$type))) {
        issues.push({
          path,
          severity: 'error',
          code: 'UNKNOWN_TYPE',
          message: `Unsupported token $type "${String(child.$type)}".`,
        })
      }
      const description = typeof child.$description === 'string' ? child.$description : undefined
      const deprecated = typeof child.$deprecated === 'boolean' || typeof child.$deprecated === 'string'
        ? child.$deprecated
        : undefined
      rawTokens.set(path, {
        path,
        rawValue: child.$value,
        explicitType,
        inheritedType: groupType,
        description,
        deprecated,
      })
    } else {
      collectRawTokens(child, pathParts, groupType, limits, rawTokens, issues)
    }
  }
}

function resolveCompositeAliases(
  value: unknown,
  resolveRef: (target: string) => unknown,
): unknown {
  const direct = parseAliasTarget(value)
  if (direct !== undefined) return resolveRef(direct)
  if (Array.isArray(value)) return value.map(item => resolveCompositeAliases(item, resolveRef))
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {}
    for (const [key, child] of Object.entries(value)) {
      out[key] = resolveCompositeAliases(child, resolveRef)
    }
    return out
  }
  return value
}

/**
 * Validate a parsed W3C DTCG token tree, resolve aliases with cycle detection, and return resolved tokens and issues.
 * @param document - parsed JSON value representing the root DTCG object.
 * @param limits - depth, alias hop, and token count ceilings.
 * @returns validation result with resolved tokens, diagnostics, and summary stats.
 */
export function validateDtcgTokens(document: unknown, limits: TokenValidationLimits): DtcgValidationResult {
  const issues: TokenValidationIssue[] = []
  if (!isPlainObject(document)) {
    issues.push({
      path: '$root',
      severity: 'error',
      code: 'INVALID_DOCUMENT',
      message: 'DTCG token document root must be a JSON object.',
    })
    return { valid: false, tokens: [], issues, stats: { total: 0, aliases: 0, byType: {} } }
  }

  const rawTokens = new Map<string, RawTokenEntry>()
  collectRawTokens(document, [], undefined, limits, rawTokens, issues)

  const resolvedMap = new Map<string, { value: unknown; type: DtcgTokenType | undefined; aliasHops: number }>()
  const reportedErrorPaths = new Set<string>()

  const resolveEntry = (
    path: string,
    stack: string[],
  ): { value: unknown; type: DtcgTokenType | undefined; aliasHops: number } | undefined => {
    const cached = resolvedMap.get(path)
    if (cached !== undefined) return cached
    const entry = rawTokens.get(path)
    if (entry === undefined) return undefined

    const aliasTarget = parseAliasTarget(entry.rawValue)
    if (aliasTarget !== undefined) {
      const cycleStart = stack.indexOf(aliasTarget)
      if (cycleStart >= 0) {
        const cycleChain = [...stack.slice(cycleStart), aliasTarget].join(' -> ')
        if (!reportedErrorPaths.has(path)) {
          reportedErrorPaths.add(path)
          issues.push({
            path,
            severity: 'error',
            code: 'ALIAS_CYCLE',
            message: `Circular DTCG token alias detected: ${cycleChain}.`,
          })
        }
        return undefined
      }
      if (stack.length > limits.maxAliasDepth) {
        if (!reportedErrorPaths.has(path)) {
          reportedErrorPaths.add(path)
          issues.push({
            path,
            severity: 'error',
            code: 'ALIAS_DEPTH',
            message: `Alias chain from "${path}" exceeds configured maxAliasDepth of ${String(limits.maxAliasDepth)}.`,
          })
        }
        return undefined
      }
      if (!rawTokens.has(aliasTarget)) {
        if (!reportedErrorPaths.has(path)) {
          reportedErrorPaths.add(path)
          issues.push({
            path,
            severity: 'error',
            code: 'UNRESOLVED_ALIAS',
            message: `Token alias "{${aliasTarget}}" does not reference a defined token.`,
          })
        }
        return undefined
      }
      const targetResolved = resolveEntry(aliasTarget, [...stack, aliasTarget])
      if (targetResolved === undefined) return undefined
      const aliasHops = targetResolved.aliasHops + 1
      if (aliasHops > limits.maxAliasDepth) {
        if (!reportedErrorPaths.has(path)) {
          reportedErrorPaths.add(path)
          issues.push({
            path,
            severity: 'error',
            code: 'ALIAS_DEPTH',
            message: `Alias chain from "${path}" (${String(aliasHops)} hops) exceeds configured maxAliasDepth of ${String(limits.maxAliasDepth)}.`,
          })
        }
        return undefined
      }
      const declaredType = entry.explicitType ?? entry.inheritedType
      const effectiveType = declaredType !== undefined && DTCG_TYPE_SET.has(declaredType)
        ? (declaredType as DtcgTokenType)
        : targetResolved.type
      const out = { value: targetResolved.value, type: effectiveType, aliasHops }
      resolvedMap.set(path, out)
      return out
    }

    const subErrors: boolean[] = []
    const resolvedValue = resolveCompositeAliases(entry.rawValue, (target) => {
      if (stack.includes(target)) {
        subErrors.push(true)
        const cycleChain = [...stack.slice(stack.indexOf(target)), target].join(' -> ')
        issues.push({
          path,
          severity: 'error',
          code: 'ALIAS_CYCLE',
          message: `Circular DTCG token alias inside composite value: ${cycleChain}.`,
        })
        return undefined
      }
      if (!rawTokens.has(target)) {
        subErrors.push(true)
        issues.push({
          path,
          severity: 'error',
          code: 'UNRESOLVED_ALIAS',
          message: `Composite token alias "{${target}}" does not reference a defined token.`,
        })
        return undefined
      }
      const res = resolveEntry(target, [...stack, target])
      if (res === undefined) {
        subErrors.push(true)
        return undefined
      }
      return res.value
    })
    if (subErrors.length > 0) return undefined

    const declaredType = entry.explicitType ?? entry.inheritedType
    const effectiveType = declaredType !== undefined && DTCG_TYPE_SET.has(declaredType)
      ? (declaredType as DtcgTokenType)
      : undefined
    const out = { value: resolvedValue, type: effectiveType, aliasHops: 0 }
    resolvedMap.set(path, out)
    return out
  }

  const resolvedTokens: ResolvedDesignToken[] = []
  const byType: Record<string, number> = {}
  let aliasCount = 0

  for (const path of [...rawTokens.keys()].sort()) {
    const entry = rawTokens.get(path) as RawTokenEntry
    const aliasOf = parseAliasTarget(entry.rawValue)
    const resolved = resolveEntry(path, [path])
    if (resolved === undefined) continue
    if (resolved.type === undefined) {
      issues.push({
        path,
        severity: 'error',
        code: 'MISSING_TYPE',
        message: `Token "${path}" has no $type on itself, its parent groups, or its alias target.`,
      })
      continue
    }
    const valueProblem = validateValueForType(resolved.type, resolved.value)
    if (valueProblem !== undefined) {
      issues.push({
        path,
        severity: 'error',
        code: 'INVALID_VALUE',
        message: valueProblem,
      })
      continue
    }
    if (aliasOf !== undefined) aliasCount += 1
    byType[resolved.type] = (byType[resolved.type] ?? 0) + 1
    resolvedTokens.push({
      path,
      type: resolved.type,
      rawValue: entry.rawValue,
      value: resolved.value,
      ...(aliasOf !== undefined ? { aliasOf } : {}),
      ...(entry.description !== undefined ? { description: entry.description } : {}),
      ...(entry.deprecated !== undefined ? { deprecated: entry.deprecated } : {}),
    })
  }

  return {
    valid: !issues.some(issue => issue.severity === 'error'),
    tokens: resolvedTokens,
    issues,
    stats: {
      total: resolvedTokens.length,
      aliases: aliasCount,
      byType,
    },
  }
}

/**
 * Parse a UTF-8 JSON string enforcing byte limits and validate it as a W3C DTCG token document.
 * @param jsonText - raw JSON text.
 * @param limits - byte, depth, alias, and count limits.
 * @returns validation result.
 * @throws PackDesignError `DESIGN_TOKENS_INVALID` when the input exceeds `maxTokenJsonBytes` or is not valid JSON.
 */
export function parseDtcgJson(jsonText: string, limits: TokenValidationLimits): DtcgValidationResult {
  const bytes = Buffer.byteLength(jsonText, 'utf8')
  if (bytes > limits.maxTokenJsonBytes) {
    throw new PackDesignError(
      `DTCG JSON document is ${String(bytes)} bytes, exceeding the configured limit of ${String(limits.maxTokenJsonBytes)} bytes.`,
      'DESIGN_TOKENS_INVALID',
    )
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(jsonText)
  } catch (error: unknown) {
    throw new PackDesignError('DTCG token input is not valid JSON.', 'DESIGN_TOKENS_INVALID', { cause: error })
  }
  return validateDtcgTokens(parsed, limits)
}

function formatCssDimension(value: unknown): string {
  if (typeof value === 'string') return value.trim()
  if (isPlainObject(value) && typeof value.value === 'number' && typeof value.unit === 'string') {
    return `${String(value.value)}${value.unit}`
  }
  return String(value)
}

function formatCssColor(value: unknown): string {
  if (typeof value === 'string') return value.trim()
  if (isDtcgSrgbObject(value)) {
    if (value.colorSpace.toLowerCase() === 'srgb' || typeof value.hex === 'string') {
      const rgba = parseColor(value)
      if (rgba.a < 1) {
        return `rgb(${String(Math.round(rgba.r))} ${String(Math.round(rgba.g))} ${String(Math.round(rgba.b))} / ${String(Math.round(rgba.a * 1000) / 1000)})`
      }
      return formatHex(rgba)
    }
    const [c1, c2, c3] = value.components
    const alphaSuffix = value.alpha !== undefined && value.alpha < 1 ? ` / ${String(value.alpha)}` : ''
    return `color(${value.colorSpace} ${String(c1)} ${String(c2)} ${String(c3)}${alphaSuffix})`
  }
  return String(value)
}

function formatCssFontFamily(value: unknown): string {
  const quoteIfNeeded = (name: string): string => (/\s/u.test(name) && !/^["'].*["']$/u.test(name) ? `"${name}"` : name)
  if (typeof value === 'string') return quoteIfNeeded(value.trim())
  if (Array.isArray(value)) return value.map(item => quoteIfNeeded(String(item).trim())).join(', ')
  return String(value)
}

function formatCssShadow(value: unknown): string {
  const one = (item: Record<string, unknown>): string => {
    const parts = [
      ...(item.inset === true ? ['inset'] : []),
      formatCssDimension(item.offsetX),
      formatCssDimension(item.offsetY),
      formatCssDimension(item.blur),
      formatCssDimension(item.spread),
      formatCssColor(item.color),
    ]
    return parts.join(' ')
  }
  if (Array.isArray(value)) return value.filter(isPlainObject).map(one).join(', ')
  return isPlainObject(value) ? one(value) : String(value)
}

/**
 * Convert one resolved DTCG token's value into a valid CSS property value string.
 * @param token - resolved design token.
 * @returns CSS value string.
 */
export function tokenToCssValue(token: Pick<ResolvedDesignToken, 'type' | 'value'>): string {
  switch (token.type) {
    case 'color':
      return formatCssColor(token.value)
    case 'dimension':
    case 'duration':
      return formatCssDimension(token.value)
    case 'fontFamily':
      return formatCssFontFamily(token.value)
    case 'fontWeight':
      if (typeof token.value === 'number') return String(token.value)
      return FONT_WEIGHT_TO_CSS[String(token.value).trim().toLowerCase()] ?? String(token.value)
    case 'cubicBezier':
      return Array.isArray(token.value) ? `cubic-bezier(${token.value.map(String).join(', ')})` : String(token.value)
    case 'number':
      return String(token.value)
    case 'strokeStyle':
      return typeof token.value === 'string' ? token.value : 'dashed'
    case 'border':
      if (isPlainObject(token.value)) {
        const style = typeof token.value.style === 'string' ? token.value.style : 'solid'
        return `${formatCssDimension(token.value.width)} ${style} ${formatCssColor(token.value.color)}`
      }
      return String(token.value)
    case 'transition':
      if (isPlainObject(token.value)) {
        const timing = Array.isArray(token.value.timingFunction)
          ? `cubic-bezier(${token.value.timingFunction.map(String).join(', ')})`
          : 'ease'
        return `${formatCssDimension(token.value.duration)} ${timing} ${formatCssDimension(token.value.delay)}`
      }
      return String(token.value)
    case 'shadow':
      return formatCssShadow(token.value)
    case 'gradient':
      if (Array.isArray(token.value)) {
        const stops = token.value
          .filter(isPlainObject)
          .map(stop => `${formatCssColor(stop.color)} ${String(Math.round(Number(stop.position) * 1000) / 10)}%`)
        return `linear-gradient(${stops.join(', ')})`
      }
      return String(token.value)
    case 'typography':
      if (isPlainObject(token.value)) {
        const weight = typeof token.value.fontWeight === 'number'
          ? String(token.value.fontWeight)
          : (FONT_WEIGHT_TO_CSS[String(token.value.fontWeight).trim().toLowerCase()] ?? String(token.value.fontWeight))
        return `${weight} ${formatCssDimension(token.value.fontSize)}/${String(token.value.lineHeight)} ${formatCssFontFamily(token.value.fontFamily)}`
      }
      return String(token.value)
  }
}

/**
 * Convert a dotted DTCG token path into a CSS custom property name using the configured prefix.
 * @param path - dotted DTCG token path (for example `color.brand.primary`).
 * @param prefix - CSS variable prefix (for example `ds`).
 * @returns CSS custom property name (for example `--ds-color-brand-primary`).
 */
export function cssVariableName(path: string, prefix: string): string {
  const slug = path
    .replaceAll('.', '-')
    .replace(/[^a-zA-Z0-9_-]/gu, '-')
    .replace(/-+/gu, '-')
    .toLowerCase()
  return `--${prefix}-${slug}`
}

/**
 * Export resolved DTCG tokens as a deterministic CSS custom properties block.
 * @param tokens - resolved design tokens.
 * @param options - custom property prefix and optional CSS selector (defaults to `:root`).
 * @returns formatted CSS text ending with a single newline.
 */
export function exportTokensToCss(tokens: readonly ResolvedDesignToken[], options: CssExportOptions): string {
  const selector = options.selector ?? ':root'
  const sorted = [...tokens].sort((a, b) => a.path.localeCompare(b.path))
  const lines = sorted.map(token => `  ${cssVariableName(token.path, options.prefix)}: ${tokenToCssValue(token)};`)
  return `${selector} {\n${lines.join('\n')}\n}\n`
}

/**
 * Export resolved DTCG tokens as a deterministic flat JSON map keyed by dotted token path.
 * @param tokens - resolved design tokens.
 * @returns formatted JSON string ending with a single newline.
 */
export function exportTokensToJson(tokens: readonly ResolvedDesignToken[]): string {
  const sorted = [...tokens].sort((a, b) => a.path.localeCompare(b.path))
  const out: Record<string, Record<string, unknown>> = {}
  for (const token of sorted) {
    out[token.path] = {
      $type: token.type,
      $value: token.value,
      ...(token.description !== undefined ? { $description: token.description } : {}),
      ...(token.aliasOf !== undefined ? { $aliasOf: token.aliasOf } : {}),
    }
  }
  return `${JSON.stringify(out, null, 2)}\n`
}
