/**
 * SVG vector asset and SVGO-readiness sanity checker: validates `viewBox`, dimensions, element budget,
 * security hygiene (scripts, event handlers, external references), editor metadata bloat, and icon `currentColor` rules.
 * @module @moonweaveai/cantilune-experimental-pack-design/svg
 */

/** Severity of an SVG asset check issue. */
export type SvgIssueSeverity = 'error' | 'warning'

/** One diagnostic returned by {@link checkSvgAsset}. */
export interface SvgCheckIssue {
  /** Whether the issue fails the SVG check. */
  readonly severity: SvgIssueSeverity
  /** Machine-readable diagnostic code. */
  readonly code:
    | 'SVG_EMPTY'
    | 'SVG_TOO_LARGE'
    | 'SVG_MISSING_ROOT'
    | 'SVG_MISSING_VIEWBOX'
    | 'SVG_INVALID_VIEWBOX'
    | 'SVG_VIEWBOX_MISMATCH'
    | 'SVG_DIMENSION_ASPECT_MISMATCH'
    | 'SVG_ELEMENT_LIMIT'
    | 'SVG_SCRIPT_FORBIDDEN'
    | 'SVG_EVENT_HANDLER_FORBIDDEN'
    | 'SVG_JAVASCRIPT_URI'
    | 'SVG_EXTERNAL_REFERENCE'
    | 'SVG_FOREIGN_OBJECT'
    | 'SVG_EDITOR_METADATA'
    | 'SVG_HARDCODED_COLOR'
  /** Concrete explanation and remediation guidance. */
  readonly message: string
}

/** Parsed SVG `viewBox` rectangle. */
export interface SvgViewBox {
  readonly minX: number
  readonly minY: number
  readonly width: number
  readonly height: number
}

/** Options and limits for {@link checkSvgAsset}. */
export interface SvgCheckOptions {
  /** Maximum SVG payload size in UTF-8 bytes. */
  readonly maxSvgBytes: number
  /** Maximum total SVG element count allowed. */
  readonly maxSvgElements: number
  /** When true, require stroke/fill colors (other than `none` / `transparent`) to use `currentColor`. */
  readonly requireCurrentColor?: boolean | undefined
  /** Optional exact `viewBox` string required (for example `"0 0 24 24"`). */
  readonly expectedViewBox?: string | undefined
}

/** Metrics extracted from an inspected SVG asset. */
export interface SvgAssetMetrics {
  readonly bytes: number
  readonly elementCount: number
  readonly viewBox?: SvgViewBox | undefined
  readonly width?: number | undefined
  readonly height?: number | undefined
  readonly hasHardcodedColors: boolean
  readonly hasEditorMetadata: boolean
  readonly svgoRecommended: boolean
}

/** Result of {@link checkSvgAsset}. */
export interface SvgCheckResult {
  /** True when zero `error`-severity issues were found. */
  readonly valid: boolean
  /** Errors and warnings found. */
  readonly issues: readonly SvgCheckIssue[]
  /** Extracted structural and optimization metrics. */
  readonly metrics: SvgAssetMetrics
}

const ROOT_SVG_PATTERN = /<svg\b([^>]*)>/iu
const CLOSING_SVG_PATTERN = /<\/svg\s*>/iu
const ELEMENT_TAG_PATTERN = /<([a-zA-Z][\w:-]*)(?=[\s/>])/gu
const SCRIPT_TAG_PATTERN = /<script\b/iu
const FOREIGN_OBJECT_PATTERN = /<foreignObject\b/iu
const EVENT_HANDLER_PATTERN = /\son[a-z]+\s*=/iu
const JAVASCRIPT_URI_PATTERN = /(?:href|src)\s*=\s*["']\s*javascript:/iu
const EXTERNAL_REF_PATTERN = /(?:xlink:)?href\s*=\s*["']\s*https?:\/\//iu
const EDITOR_METADATA_PATTERN = /<metadata\b|xmlns:(?:inkscape|sodipodi|sketch|illustrator)|inkscape:|sodipodi:|<!--[\s\S]*?-->/iu
const PAINT_ATTR_PATTERN = /\b(?:fill|stroke)\s*=\s*["']([^"']+)["']/giu

function extractAttribute(attributes: string, name: string): string | undefined {
  const pattern = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'iu')
  const match = pattern.exec(attributes)
  return match?.[1] ?? match?.[2]
}

function parseNumericLength(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined
  const match = /^\s*(\d+(?:\.\d+)?)(?:px)?\s*$/iu.exec(raw)
  if (match === null) return undefined
  const num = Number(match[1])
  return Number.isFinite(num) && num > 0 ? num : undefined
}

function parseViewBox(raw: string): SvgViewBox | undefined {
  const parts = raw.trim().split(/[\s,]+/u)
  if (parts.length !== 4) return undefined
  const nums = parts.map(Number)
  if (!nums.every(Number.isFinite)) return undefined
  const [minX, minY, width, height] = nums as [number, number, number, number]
  if (width <= 0 || height <= 0) return undefined
  return { minX, minY, width, height }
}

function detectHardcodedColors(svg: string): string[] {
  const found: string[] = []
  for (const match of svg.matchAll(PAINT_ATTR_PATTERN)) {
    const raw = (match[1] ?? '').trim()
    const lower = raw.toLowerCase()
    if (lower === 'none' || lower === 'transparent' || lower === 'currentcolor' || lower === 'inherit' || lower.startsWith('url(#')) {
      continue
    }
    found.push(raw)
  }
  return found
}

/**
 * Inspect an SVG markup string for structural validity, `viewBox` and dimension consistency,
 * security hygiene, icon `currentColor` discipline, and SVGO optimization readiness.
 * @param svg - raw SVG markup text.
 * @param options - size/element limits and optional icon-set constraints.
 * @returns validation result, issues, and structural metrics.
 */
export function checkSvgAsset(svg: string, options: SvgCheckOptions): SvgCheckResult {
  const issues: SvgCheckIssue[] = []
  const bytes = Buffer.byteLength(svg, 'utf8')
  const trimmed = svg.trim()

  if (trimmed.length === 0) {
    issues.push({ severity: 'error', code: 'SVG_EMPTY', message: 'SVG input is empty.' })
    return {
      valid: false,
      issues,
      metrics: { bytes, elementCount: 0, hasHardcodedColors: false, hasEditorMetadata: false, svgoRecommended: false },
    }
  }

  if (bytes > options.maxSvgBytes) {
    issues.push({
      severity: 'error',
      code: 'SVG_TOO_LARGE',
      message: `SVG payload is ${String(bytes)} bytes, exceeding the configured limit of ${String(options.maxSvgBytes)} bytes.`,
    })
  }

  const rootMatch = ROOT_SVG_PATTERN.exec(trimmed)
  const hasClosing = CLOSING_SVG_PATTERN.test(trimmed)
  if (rootMatch === null || !hasClosing) {
    issues.push({
      severity: 'error',
      code: 'SVG_MISSING_ROOT',
      message: 'SVG must contain an opening <svg ...> root element and matching </svg> closing tag.',
    })
  }

  const elementCount = [...trimmed.matchAll(ELEMENT_TAG_PATTERN)].length
  if (elementCount > options.maxSvgElements) {
    issues.push({
      severity: 'error',
      code: 'SVG_ELEMENT_LIMIT',
      message: `SVG contains ${String(elementCount)} elements, exceeding the configured limit of ${String(options.maxSvgElements)}.`,
    })
  }

  const rootAttrs = rootMatch?.[1] ?? ''
  const rawViewBox = extractAttribute(rootAttrs, 'viewBox')
  let viewBox: SvgViewBox | undefined
  if (rootMatch !== null) {
    if (rawViewBox === undefined) {
      issues.push({
        severity: 'error',
        code: 'SVG_MISSING_VIEWBOX',
        message: 'Root <svg> element must declare a viewBox attribute for responsive scaling (preserve it in SVGO).',
      })
    } else {
      viewBox = parseViewBox(rawViewBox)
      if (viewBox === undefined) {
        issues.push({
          severity: 'error',
          code: 'SVG_INVALID_VIEWBOX',
          message: `Invalid viewBox "${rawViewBox}": expected four finite numbers "minX minY width height" with positive width and height.`,
        })
      } else if (options.expectedViewBox !== undefined) {
        const expected = parseViewBox(options.expectedViewBox)
        const matchesExpected = expected === undefined || (
          viewBox.minX === expected.minX
          && viewBox.minY === expected.minY
          && viewBox.width === expected.width
          && viewBox.height === expected.height
        )
        if (!matchesExpected) {
          issues.push({
            severity: 'error',
            code: 'SVG_VIEWBOX_MISMATCH',
            message: `SVG viewBox "${rawViewBox}" does not match expected "${options.expectedViewBox}".`,
          })
        }
      }
    }
  }

  const width = parseNumericLength(extractAttribute(rootAttrs, 'width'))
  const height = parseNumericLength(extractAttribute(rootAttrs, 'height'))
  if (viewBox !== undefined && width !== undefined && height !== undefined) {
    const viewRatio = viewBox.width / viewBox.height
    const dimRatio = width / height
    if (Math.abs(viewRatio - dimRatio) / viewRatio > 0.02) {
      issues.push({
        severity: 'warning',
        code: 'SVG_DIMENSION_ASPECT_MISMATCH',
        message: `SVG width/height aspect ratio (${String(width)}x${String(height)}) differs from viewBox (${String(viewBox.width)}x${String(viewBox.height)}).`,
      })
    }
  }

  if (SCRIPT_TAG_PATTERN.test(trimmed)) {
    issues.push({ severity: 'error', code: 'SVG_SCRIPT_FORBIDDEN', message: 'SVG must not contain <script> elements.' })
  }
  if (EVENT_HANDLER_PATTERN.test(trimmed)) {
    issues.push({ severity: 'error', code: 'SVG_EVENT_HANDLER_FORBIDDEN', message: 'SVG must not contain inline on* event handler attributes.' })
  }
  if (JAVASCRIPT_URI_PATTERN.test(trimmed)) {
    issues.push({ severity: 'error', code: 'SVG_JAVASCRIPT_URI', message: 'SVG must not contain javascript: URIs.' })
  }
  if (EXTERNAL_REF_PATTERN.test(trimmed)) {
    issues.push({ severity: 'error', code: 'SVG_EXTERNAL_REFERENCE', message: 'SVG must not reference external http(s) resources.' })
  }
  if (FOREIGN_OBJECT_PATTERN.test(trimmed)) {
    issues.push({ severity: 'warning', code: 'SVG_FOREIGN_OBJECT', message: 'SVG contains <foreignObject>, which may not render consistently across vector tools.' })
  }

  const hasEditorMetadata = EDITOR_METADATA_PATTERN.test(trimmed)
  if (hasEditorMetadata) {
    issues.push({
      severity: 'warning',
      code: 'SVG_EDITOR_METADATA',
      message: 'SVG contains editor metadata or comments; run SVGO (with removeViewBox disabled) before delivery.',
    })
  }

  const hardcodedColors = detectHardcodedColors(trimmed)
  const hasHardcodedColors = hardcodedColors.length > 0
  if (options.requireCurrentColor === true && hasHardcodedColors) {
    issues.push({
      severity: 'error',
      code: 'SVG_HARDCODED_COLOR',
      message: `Icon SVG contains hardcoded paint colors (${[...new Set(hardcodedColors)].slice(0, 5).join(', ')}); use currentColor so theme tokens apply.`,
    })
  }

  return {
    valid: !issues.some(issue => issue.severity === 'error'),
    issues,
    metrics: {
      bytes,
      elementCount,
      ...(viewBox !== undefined ? { viewBox } : {}),
      ...(width !== undefined ? { width } : {}),
      ...(height !== undefined ? { height } : {}),
      hasHardcodedColors,
      hasEditorMetadata,
      svgoRecommended: hasEditorMetadata || bytes > 4096,
    },
  }
}
