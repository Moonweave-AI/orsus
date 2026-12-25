/**
 * Untrusted data readers, link validation, action template filling, and theme-contrast tinting for shared app views.
 * @module @moonweaveai/orsus-experimental-client-ui-customize/app-views/fields
 */

import type { CSSProperties } from 'react'
import { relativeTime } from '@moonweaveai/orsus-client-ui-primitives'
import type { FieldName } from '@moonweaveai/orsus-experimental-integrations'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import type { AppViewsT } from './locales.ts'

/** Plain JSON object narrowed from an untrusted {@link JsonValue}. */
export type JsonObject = Readonly<Record<string, JsonValue>>

/** CSS custom properties returned by {@link tintOf}, safe for both light and dark themes. */
export interface AppTint extends CSSProperties {
  /** Validated mid-luminance hex colour or `var(--dsw-accent)`. */
  readonly '--app-accent': string
  /** Subtle surface tint mixed onto `--dsw-bg-raised`. */
  readonly '--app-tint': string
  /** Stronger surface tint mixed onto `--dsw-bg-raised`. */
  readonly '--app-tint-strong': string
  /** Readable accent ink mixed with `--dsw-text-1` for sufficient contrast in both themes. */
  readonly '--app-ink': string
}

const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
const HEX_6 = /^#[0-9a-f]{6}$/i
const HEX_3 = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i
const ARRAY_INDEX = /^\d+$/

/** Minimum and maximum WCAG relative luminance before falling back to `--dsw-accent` for dual-theme legibility. */
const MIN_LUMINANCE = 0.05
const MAX_LUMINANCE = 0.85

/**
 * Check whether a {@link JsonValue} is a non-null, non-array plain object.
 * @param value - JSON value to test.
 * @returns true when `value` is a key-value record.
 */
export function isJsonObject(value: JsonValue | undefined): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Read a possibly dotted field from one JSON row (such as `author.name` or `items.0.title`).
 * Blocks prototype-chain keys (`__proto__`, `constructor`, `prototype`) and treats JSON `null` as absent.
 * @param row - untrusted JSON value or row record.
 * @param name - field name or dot-separated path.
 * @returns the resolved non-null JSON value, or `undefined` when absent or unreachable.
 */
export function readField(row: JsonValue | undefined, name: FieldName): JsonValue | undefined {
  const trimmed = name.trim()
  if (row === undefined || row === null || trimmed === '') return undefined
  if (isJsonObject(row) && Object.hasOwn(row, trimmed) && !UNSAFE_KEYS.has(trimmed)) {
    const direct = row[trimmed]
    if (direct !== null && direct !== undefined) return direct
  }
  let current: JsonValue | undefined = row
  for (const part of trimmed.split('.')) {
    if (part === '' || UNSAFE_KEYS.has(part) || current === undefined || current === null) return undefined
    if (Array.isArray(current)) {
      if (!ARRAY_INDEX.test(part)) return undefined
      const index = Number(part)
      const element: JsonValue | undefined = current[index]
      current = element
    } else if (isJsonObject(current) && Object.hasOwn(current, part)) {
      current = current[part]
    } else {
      return undefined
    }
  }
  return current === null ? undefined : current
}

function srgbLinear(byte: number): number {
  const normalized = byte / 255
  return normalized <= 0.04045 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4
}

function normalizeHex(raw: string | undefined): string | undefined {
  if (typeof raw !== 'string') return undefined
  const trimmed = raw.trim()
  if (HEX_6.test(trimmed)) return trimmed.toLowerCase()
  const short = HEX_3.exec(trimmed)
  if (short !== null) {
    return `#${short[1]}${short[1]}${short[2]}${short[2]}${short[3]}${short[3]}`.toLowerCase()
  }
  return undefined
}

function relativeLuminance(hex6: string): number {
  const r = Number.parseInt(hex6.slice(1, 3), 16)
  const g = Number.parseInt(hex6.slice(3, 5), 16)
  const b = Number.parseInt(hex6.slice(5, 7), 16)
  return 0.2126 * srgbLinear(r) + 0.7152 * srgbLinear(g) + 0.0722 * srgbLinear(b)
}

/**
 * Compute theme-aware CSS custom property values from an app's brand colour using `color-mix` on `--dsw-*` tokens.
 * Near-black, near-white, or malformed colours fall back to `var(--dsw-accent)` so surfaces and accent ink retain
 * readable contrast in both light and dark themes.
 * @param accent - app hex colour (`#rrggbb` or `#rgb`), or `undefined`.
 * @returns CSS style properties using `color-mix` over `--dsw-bg-raised` and `--dsw-text-1`.
 */
export function tintOf(accent: string | undefined): AppTint {
  const hex = normalizeHex(accent)
  const lum = hex === undefined ? -1 : relativeLuminance(hex)
  const base = hex !== undefined && lum >= MIN_LUMINANCE && lum <= MAX_LUMINANCE ? hex : 'var(--dsw-accent)'
  return {
    '--app-accent': base,
    '--app-tint': `color-mix(in srgb, ${base} 8%, var(--dsw-bg-raised))`,
    '--app-tint-strong': `color-mix(in srgb, ${base} 16%, var(--dsw-bg-raised))`,
    '--app-ink': `color-mix(in srgb, ${base} 62%, var(--dsw-text-1))`,
  }
}

/**
 * Read a scalar or list field as human-readable single-line or multi-line plain text.
 * Objects that are not scalar/list values return `undefined` so wrong values leave their place empty.
 * @param row - untrusted JSON row.
 * @param name - dotted field path, or `undefined`.
 * @returns trimmed plain text, or `undefined` when missing or non-textual.
 */
export function readText(row: JsonValue | undefined, name: FieldName | undefined): string | undefined {
  if (name === undefined) return undefined
  const value = readField(row, name)
  return formatScalarOrList(value)
}

/**
 * Format a scalar JSON value or flat scalar array into plain text.
 * @param value - untrusted JSON value.
 * @returns non-empty string, or `undefined` for objects, empty arrays, or blank strings.
 */
export function formatScalarOrList(value: JsonValue | undefined): string | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value === 'string') {
    const trimmed = value.trim()
    return trimmed === '' ? undefined : value
  }
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : undefined
  if (typeof value === 'boolean') return String(value)
  if (Array.isArray(value)) {
    const parts: string[] = []
    for (const item of value) {
      if (typeof item === 'string' && item.trim() !== '') parts.push(item.trim())
      else if (typeof item === 'number' && Number.isFinite(item)) parts.push(String(item))
    }
    return parts.length === 0 ? undefined : parts.join(', ')
  }
  return undefined
}

/**
 * Read a finite number from a dotted field.
 * @param row - untrusted JSON row.
 * @param name - dotted field path, or `undefined`.
 * @returns finite number, or `undefined`.
 */
export function readNumber(row: JsonValue | undefined, name: FieldName | undefined): number | undefined {
  if (name === undefined) return undefined
  const value = readField(row, name)
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : undefined
  }
  return undefined
}

const MAX_SERIES_POINTS = 200
const MAX_SERIES_SCAN = 2000

/**
 * Read a numeric series for sparklines, keeping only finite numbers and downsampling huge inputs.
 * @param row - untrusted JSON row.
 * @param name - dotted field path, or `undefined`.
 * @returns bounded list of finite numbers, or `undefined` when fewer than two points exist.
 */
export function readSeries(row: JsonValue | undefined, name: FieldName | undefined): readonly number[] | undefined {
  if (name === undefined) return undefined
  const value = readField(row, name)
  if (!Array.isArray(value)) return undefined
  const points: number[] = []
  if (value.length <= MAX_SERIES_SCAN) {
    for (const item of value) {
      if (typeof item === 'number' && Number.isFinite(item)) points.push(item)
    }
  } else {
    let lastIdx = -1
    for (let step = 0; step < MAX_SERIES_SCAN; step += 1) {
      const idx = Math.round((step * (value.length - 1)) / (MAX_SERIES_SCAN - 1))
      if (idx === lastIdx) continue
      lastIdx = idx
      const item: JsonValue | undefined = value[idx]
      if (typeof item === 'number' && Number.isFinite(item)) points.push(item)
    }
  }
  if (points.length < 2) return undefined
  if (points.length <= MAX_SERIES_POINTS) return points
  const sampled: number[] = []
  for (let step = 0; step < MAX_SERIES_POINTS; step += 1) {
    const idx = Math.round((step * (points.length - 1)) / (MAX_SERIES_POINTS - 1))
    const pt = points[idx]
    if (pt !== undefined) sampled.push(pt)
  }
  return sampled.length >= 2 ? sampled : undefined
}

/**
 * Read a list of tag labels from an array of strings, array of `{ name | title | label }` objects, or string.
 * @param row - untrusted JSON row.
 * @param name - dotted field path, or `undefined`.
 * @returns non-empty tag strings.
 */
export function readTags(row: JsonValue | undefined, name: FieldName | undefined): readonly string[] {
  if (name === undefined) return []
  const value = readField(row, name)
  if (typeof value === 'string') {
    return value.split(',').map(part => part.trim()).filter(part => part !== '')
  }
  if (!Array.isArray(value)) return []
  const out: string[] = []
  for (const item of value) {
    if (typeof item === 'string' && item.trim() !== '') {
      out.push(item.trim())
    } else if (isJsonObject(item)) {
      const label = readText(item, 'title') ?? readText(item, 'name') ?? readText(item, 'label')
      if (label !== undefined) out.push(label.trim())
    }
  }
  return out
}

function parseCredentialFreeUrl(raw: unknown): { readonly trimmed: string; readonly parsed: URL } | undefined {
  if (typeof raw !== 'string') return undefined
  const trimmed = raw.trim()
  if (trimmed === '') return undefined
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return undefined
  }
  if (parsed.username !== '' || parsed.password !== '') return undefined
  return { trimmed, parsed }
}

/**
 * Validate an untrusted external web URL: permits `http:` and `https:` addresses without credentials while refusing
 * `javascript:`, `data:`, `file:`, and embedded userinfo.
 * @param raw - untrusted candidate URL.
 * @returns trimmed URL string when valid, or `undefined` when refused.
 */
export function safeWebUrl(raw: unknown): string | undefined {
  const candidate = parseCredentialFreeUrl(raw)
  if (candidate === undefined) return undefined
  return candidate.parsed.protocol === 'https:' || candidate.parsed.protocol === 'http:' ? candidate.trimmed : undefined
}

const BIDI_CONTROL_RE = /[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/g

/**
 * Replace invisible Unicode BiDi control characters with visible `<U+XXXX>` markers.
 * @param text - untrusted string.
 * @returns string with every BiDi override or isolate made visible.
 */
export function escapeBidiControls(text: string): string {
  return text.replace(BIDI_CONTROL_RE, ch => `<U+${ch.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}>`)
}

/**
 * Validate an untrusted URL from another product: permits `https:` addresses and `http:` addresses sharing the origin
 * of the connection's own `baseUrl`, while refusing `javascript:`, `data:`, `file:`, credentials, and other origins.
 * @param raw - untrusted candidate URL.
 * @param baseUrl - connection's configured server address, when known.
 * @returns normalized safe URL string, or `undefined` when refused.
 */
export function safeResultUrl(raw: unknown, baseUrl?: string): string | undefined {
  const candidate = parseCredentialFreeUrl(raw)
  if (candidate === undefined) return undefined
  const { parsed } = candidate
  if (parsed.protocol === 'https:') return parsed.toString()
  if (parsed.protocol === 'http:' && baseUrl !== undefined && baseUrl.trim() !== '') {
    try {
      const base = new URL(baseUrl.trim())
      if (base.protocol === 'http:' && parsed.origin === base.origin) return parsed.toString()
    } catch {
      return undefined
    }
  }
  return undefined
}

/** Extracted object rows from a result payload. */
export type ExtractedRows =
  | { readonly status: 'ok'; readonly rows: readonly JsonObject[] }
  | { readonly status: 'invalid' }

/**
 * Extract object rows from `data` using `rowsField` when given, else `data` itself (or the single array property of an
 * envelope object when `rowsField` is omitted).
 * @param data - untrusted result payload.
 * @param rowsField - optional dotted path to the list.
 * @returns extracted object rows, or `{ status: 'invalid' }` when the payload is not a row list.
 */
export function extractObjectRows(data: JsonValue, rowsField?: FieldName): ExtractedRows {
  let candidate: JsonValue | undefined
  if (rowsField !== undefined) {
    candidate = readField(data, rowsField)
  } else if (Array.isArray(data)) {
    candidate = data
  } else if (isJsonObject(data)) {
    const arrays = Object.entries(data)
      .filter(([key, val]) => !UNSAFE_KEYS.has(key) && Array.isArray(val))
      .map(([, val]) => val)
    if (arrays.length === 1) candidate = arrays[0]
  }
  if (!Array.isArray(candidate)) return { status: 'invalid' }
  if (candidate.length === 0) return { status: 'ok', rows: [] }
  const objects = candidate.filter(isJsonObject)
  return objects.length === 0 ? { status: 'invalid' } : { status: 'ok', rows: objects }
}

const EXACT_PLACEHOLDER = /^\{\{\s*([^{}\s]+)\s*\}\}$/
const INLINE_PLACEHOLDER = /\{\{\s*([^{}\s]+)\s*\}\}/g

/**
 * Substitute `{{field}}` placeholders in a `LiveView.action.input` template with plain values from `row`.
 * An exact `"{{field}}"` string preserves the field's JSON type (number, boolean, string); inline placeholders format
 * scalars as plain text and never interpret nested placeholders.
 * @param template - action input template.
 * @param row - row on which the action was triggered.
 * @returns concrete JSON input ready for `prepare` and `run`.
 */
export function fillActionInput(template: JsonValue, row: JsonObject): JsonValue {
  if (typeof template === 'string') {
    const exact = EXACT_PLACEHOLDER.exec(template)
    if (exact !== null && exact[1] !== undefined) {
      const value = readField(row, exact[1])
      return value ?? ''
    }
    return template.replace(INLINE_PLACEHOLDER, (_match, field: string) => {
      const value = readField(row, field)
      return formatScalarOrList(value) ?? ''
    })
  }
  if (Array.isArray(template)) return template.map(item => fillActionInput(item, row))
  if (isJsonObject(template)) {
    const out: Record<string, JsonValue> = {}
    for (const [key, value] of Object.entries(template)) {
      if (!UNSAFE_KEYS.has(key)) out[key] = fillActionInput(value, row)
    }
    return out
  }
  return template
}

const YEAR_ONLY = /^\d{4}$/
const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/

/**
 * Format an untrusted date/time value into a compact label (`2026`, `just now`, `2 h ago`, or short date).
 * @param raw - raw field value.
 * @param t - translator for relative units.
 * @param now - current timestamp in epoch ms.
 * @returns formatted short string, or `undefined` when absent.
 */
export function formatShortTime(raw: JsonValue | undefined, t: AppViewsT, now = Date.now()): string | undefined {
  if (raw === undefined || raw === null) return undefined
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const ms = raw < 1e11 && raw > 1e8 ? raw * 1000 : raw
    if (ms <= 0) return String(raw)
    const rel = relativeTime(ms, now)
    return rel.unit === 'now' ? t('time.now') : t(`time.${rel.unit}`, { n: rel.n })
  }
  if (typeof raw !== 'string') return undefined
  const trimmed = raw.trim()
  if (trimmed === '') return undefined
  if (YEAR_ONLY.test(trimmed) || DATE_ONLY.test(trimmed)) return trimmed
  const parsed = Date.parse(trimmed)
  if (Number.isNaN(parsed)) return trimmed
  const rel = relativeTime(parsed, now)
  return rel.unit === 'now' ? t('time.now') : t(`time.${rel.unit}`, { n: rel.n })
}
