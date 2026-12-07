/**
 * Declarative semantic input combinators (`schemaKit`) for workspace-domain actions.
 * Compiles one declaration into:
 * 1. An {@link InputValidator} that applies field aliases, value aliases, date/UTC-day coercion,
 *    entity-reference normalization, flat-or-nested patch envelopes, and strict unknown-key rejection;
 * 2. Machine-readable {@link ActionInputSchemaInfo} powering `workspace_schema` and self-healing `remediation`.
 * @module @moonweaveai/cantilune-experimental-workspace-domain/schema-kit
 */

import { parseEntityUri, scanEntityRefs } from '@moonweaveai/cantilune-entity-ref/types'
import type { JsonValue } from '@moonweaveai/cantilune-util-values'
import type { InputValidator } from './definition.ts'
import type { ActionFieldSchemaInfo, ActionInputSchemaInfo, ActionRemediation } from './types.ts'

const DAY_MS = 86_400_000
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/u
const ISO_PREFIX_RE = /^(\d{4}-\d{2}-\d{2})T/u

/** Result returned by a single field parser. */
export type FieldParseResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly message: string }

/** Metadata attached to every semantic field schema. */
export interface SemanticFieldMeta {
  readonly type: string
  readonly required: boolean
  readonly nullable?: boolean | undefined
  readonly aliases?: readonly string[] | undefined
  readonly enumValues?: readonly (string | number)[] | undefined
  readonly valueAliases?: Readonly<Record<string, string | number>> | undefined
  readonly refKind?: string | undefined
  readonly description?: string | undefined
  readonly example?: JsonValue | undefined
  readonly nestedFields?: readonly ActionFieldSchemaInfo[] | undefined
}

/** One declarative field combinator created by {@link schemaKit}. */
export interface SemanticField<T> {
  readonly meta: SemanticFieldMeta
  /** Parse and coerce one raw field value. */
  parse(raw: unknown, fieldName: string): FieldParseResult<T>
}

/** Declarative redirect rule when a caller sends a field that belongs on a sibling action. */
export interface FieldRedirectRule {
  /** Field names that trigger the redirect hint. */
  readonly fields: readonly string[]
  /** Suggested sibling action name (e.g. `moveTask`). */
  readonly targetAction: string
  /** Concise explanation shown in `remediation.hint`. */
  readonly reason: string
}

/** Validator produced by `schemaKit.object` or `schemaKit.patchEnvelope`, carrying rich introspection metadata. */
export interface SemanticObjectValidator<T> extends InputValidator<T> {
  /** Structured schema metadata for `workspace_schema` and error remediation. */
  describe(): ActionInputSchemaInfo
  /**
   * Validate an untrusted value and return either parsed data or structured remediation details.
   * @param value - raw input value.
   * @returns parse result with optional {@link ActionRemediation}.
   */
  safeParseDetailed(
    value: unknown,
  ):
    | { readonly success: true; readonly data: T }
    | { readonly success: false; readonly error: { readonly message: string; readonly remediation?: ActionRemediation } }
}

/** Options shared by scalar combinators. */
export interface BaseFieldOptions {
  readonly aliases?: readonly string[]
  readonly description?: string
  readonly example?: JsonValue
}

/** Options for {@link schemaKit.string} and {@link schemaKit.prose}. */
export interface StringFieldOptions extends BaseFieldOptions {
  readonly min?: number
  readonly max?: number
  readonly trim?: boolean
  readonly default?: string
}

/** Options for {@link schemaKit.number}. */
export interface NumberFieldOptions extends BaseFieldOptions {
  readonly int?: boolean
  readonly min?: number
  readonly max?: number
  readonly default?: number
}

/** Options for {@link schemaKit.boolean}. */
export interface BooleanFieldOptions extends BaseFieldOptions {
  readonly default?: boolean
}

/** Options for {@link schemaKit.enum}. */
export interface EnumFieldOptions<T extends string | number> extends BaseFieldOptions {
  readonly valueAliases?: Readonly<Record<string, T>>
  readonly caseInsensitive?: boolean
  readonly default?: T
}

/** Options for {@link schemaKit.array}. */
export interface ArrayFieldOptions extends BaseFieldOptions {
  readonly min?: number
  readonly max?: number
}

/** Options for {@link schemaKit.object} and {@link schemaKit.patchEnvelope}. */
export interface ObjectSchemaOptions {
  /** Reject unknown keys loudly (default `true`). */
  readonly strict?: boolean | undefined
  /** Human-readable summary of the input object. */
  readonly description?: string | undefined
  /** Optional redirect rules for fields owned by sibling actions. */
  readonly redirects?: readonly FieldRedirectRule[] | undefined
  /** Optional post-validation refinement returning an error message when invalid. */
  readonly refine?: ((data: Record<string, unknown>) => string | undefined) | undefined
}

type InferField<F> = F extends SemanticField<infer T> ? T : never
type OptionalKeys<S extends Record<string, SemanticField<unknown>>> = {
  [K in keyof S]: undefined extends InferField<S[K]> ? K : never
}[keyof S]
type RequiredKeys<S extends Record<string, SemanticField<unknown>>> = Exclude<keyof S, OptionalKeys<S>>
/** Infer the parsed TypeScript object type from a map of {@link SemanticField}s. */
export type InferObject<S extends Record<string, SemanticField<unknown>>> =
  & { [K in RequiredKeys<S>]: InferField<S[K]> }
  & { [K in OptionalKeys<S>]?: Exclude<InferField<S[K]>, undefined> }

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isJsonValue(value: unknown): value is JsonValue {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true
  if (typeof value === 'number') return Number.isFinite(value)
  if (Array.isArray(value)) return value.every(isJsonValue)
  if (isPlainRecord(value)) return Object.values(value).every(isJsonValue)
  return false
}

function parseUtcDayValue(raw: unknown): number | undefined {
  if (typeof raw === 'number' && Number.isFinite(raw)) return Math.trunc(raw)
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (/^-?\d+$/u.test(trimmed)) return Number.parseInt(trimmed, 10)
    if (ISO_DATE_RE.test(trimmed)) {
      const ms = Date.parse(`${trimmed}T00:00:00.000Z`)
      return Number.isFinite(ms) ? Math.floor(ms / DAY_MS) : undefined
    }
    const ms = Date.parse(trimmed)
    if (Number.isFinite(ms)) return Math.floor(ms / DAY_MS)
  }
  return undefined
}

function parseIsoDateValue(raw: unknown): string | undefined {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const ms = Math.abs(raw) < 100_000 ? Math.trunc(raw) * DAY_MS : raw
    const date = new Date(ms)
    return Number.isFinite(date.getTime()) ? date.toISOString().slice(0, 10) : undefined
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (ISO_DATE_RE.test(trimmed)) return trimmed
    const prefix = ISO_PREFIX_RE.exec(trimmed)
    if (prefix?.[1] !== undefined) return prefix[1]
    const ms = Date.parse(trimmed)
    if (Number.isFinite(ms)) return new Date(ms).toISOString().slice(0, 10)
  }
  return undefined
}

function normalizeEntityRefId(raw: string, expectedKind?: string): string {
  const trimmed = raw.trim()
  const uri = parseEntityUri(trimmed)
  if (uri !== undefined && (expectedKind === undefined || uri.kind === expectedKind)) {
    return uri.id
  }
  if (trimmed.startsWith('[[') || trimmed.startsWith('[') || trimmed.includes(':')) {
    const matches = scanEntityRefs(trimmed)
    if (matches.length === 1 && matches[0] !== undefined) {
      const ref = matches[0].ref
      if (expectedKind === undefined || ref.kind === expectedKind) return ref.id
    }
  }
  return trimmed
}

function levenshtein(a: string, b: string): number {
  const m = a.length
  const n = b.length
  if (m === 0) return n
  if (n === 0) return m
  let prev = Array.from({ length: n + 1 }, (_, i) => i)
  for (let i = 1; i <= m; i += 1) {
    const next = [i]
    for (let j = 1; j <= n; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      const del = (prev[j] ?? i) + 1
      const ins = (next[j - 1] ?? j) + 1
      const sub = (prev[j - 1] ?? 0) + cost
      next.push(Math.min(del, ins, sub))
    }
    prev = next
  }
  return prev[n] ?? Math.max(m, n)
}

function closestKeys(unknownKey: string, candidates: readonly string[]): string[] {
  const lower = unknownKey.toLowerCase()
  return candidates
    .map(name => ({ name, dist: levenshtein(lower, name.toLowerCase()) }))
    .filter(item => item.dist <= Math.max(2, Math.floor(item.name.length / 2)))
    .sort((a, b) => a.dist - b.dist || a.name.localeCompare(b.name))
    .slice(0, 3)
    .map(item => item.name)
}

function describeField(name: string, field: SemanticField<unknown>): ActionFieldSchemaInfo {
  const { meta } = field
  return {
    name,
    type: meta.type,
    required: meta.required,
    ...(meta.nullable === true ? { nullable: true } : {}),
    ...(meta.aliases !== undefined && meta.aliases.length > 0 ? { aliases: [...meta.aliases] } : {}),
    ...(meta.enumValues !== undefined && meta.enumValues.length > 0 ? { enumValues: [...meta.enumValues] } : {}),
    ...(meta.refKind === undefined ? {} : { refKind: meta.refKind }),
    ...(meta.description === undefined ? {} : { description: meta.description }),
    ...(meta.nestedFields === undefined ? {} : { fields: [...meta.nestedFields] }),
  }
}

function buildExample(fields: Record<string, SemanticField<unknown>>): Record<string, JsonValue> {
  const example: Record<string, JsonValue> = {}
  for (const [name, field] of Object.entries(fields)) {
    if (!field.meta.required && field.meta.example === undefined) continue
    if (field.meta.example !== undefined) {
      example[name] = field.meta.example
    } else if (field.meta.enumValues !== undefined && field.meta.enumValues[0] !== undefined) {
      example[name] = field.meta.enumValues[0]
    } else if (field.meta.type === 'utcDay') {
      example[name] = '2026-12-31'
    } else if (field.meta.type === 'isoDate') {
      example[name] = '2026-12-31'
    } else if (field.meta.type === 'number') {
      example[name] = 1
    } else if (field.meta.type === 'boolean') {
      example[name] = true
    } else if (field.meta.type === 'array') {
      example[name] = []
    } else if (field.meta.type === 'object' || field.meta.type === 'record') {
      example[name] = {}
    } else if (field.meta.refKind !== undefined) {
      example[name] = `<${field.meta.refKind}-id>`
    } else {
      example[name] = `<${name}>`
    }
  }
  return example
}

function makeField<T>(meta: SemanticFieldMeta, parse: (raw: unknown, fieldName: string) => FieldParseResult<T>): SemanticField<T> {
  return { meta, parse }
}

/**
 * Declarative semantic combinator kit for defining workspace-domain action inputs without procedural `if-else`
 * normalization ladders.
 */
export const schemaKit = {
  /**
   * String field with optional trim, length limits, aliases, and default.
   * @param opts - constraints and aliases.
   * @returns semantic string field.
   */
  string(opts: StringFieldOptions = {}): SemanticField<string> {
    const min = opts.min
    const max = opts.max
    const shouldTrim = opts.trim === true
    return makeField<string>(
      {
        type: 'string',
        required: opts.default === undefined,
        aliases: opts.aliases,
        description: opts.description,
        example: opts.example,
      },
      (raw, fieldName) => {
        if (raw === undefined && opts.default !== undefined) return { ok: true, value: opts.default }
        if (typeof raw !== 'string') return { ok: false, message: `Field '${fieldName}' must be a string.` }
        const val = shouldTrim ? raw.trim() : raw
        if (min !== undefined && val.length < min) {
          return { ok: false, message: `Field '${fieldName}' must have at least ${min} character(s).` }
        }
        if (max !== undefined && val.length > max) {
          return { ok: false, message: `Field '${fieldName}' must have at most ${max} character(s).` }
        }
        return { ok: true, value: val }
      },
    )
  },

  /**
   * Markdown/prose text field (defaults to accepting `content`, `markdown`, and `body` aliases unless overridden).
   * @param opts - length limits and aliases.
   * @returns semantic prose field.
   */
  prose(opts: StringFieldOptions = {}): SemanticField<string> {
    return schemaKit.string({
      ...opts,
      aliases: opts.aliases ?? ['content', 'markdown', 'body'],
    })
  },

  /**
   * Numeric field with optional integer, min, max, and string-number coercion.
   * @param opts - numeric constraints.
   * @returns semantic number field.
   */
  number(opts: NumberFieldOptions = {}): SemanticField<number> {
    return makeField<number>(
      {
        type: 'number',
        required: opts.default === undefined,
        aliases: opts.aliases,
        description: opts.description,
        example: opts.example,
      },
      (raw, fieldName) => {
        if (raw === undefined && opts.default !== undefined) return { ok: true, value: opts.default }
        const num = typeof raw === 'number'
          ? raw
          : typeof raw === 'string' && raw.trim() !== '' && /^-?\d+(?:\.\d+)?$/u.test(raw.trim())
            ? Number(raw.trim())
            : Number.NaN
        if (!Number.isFinite(num)) return { ok: false, message: `Field '${fieldName}' must be a finite number.` }
        if (opts.int === true && !Number.isInteger(num)) {
          return { ok: false, message: `Field '${fieldName}' must be an integer.` }
        }
        if (opts.min !== undefined && num < opts.min) {
          return { ok: false, message: `Field '${fieldName}' must be >= ${opts.min}.` }
        }
        if (opts.max !== undefined && num > opts.max) {
          return { ok: false, message: `Field '${fieldName}' must be <= ${opts.max}.` }
        }
        return { ok: true, value: num }
      },
    )
  },

  /**
   * Boolean field accepting true/false booleans.
   * @param opts - default and aliases.
   * @returns semantic boolean field.
   */
  boolean(opts: BooleanFieldOptions = {}): SemanticField<boolean> {
    return makeField<boolean>(
      {
        type: 'boolean',
        required: opts.default === undefined,
        aliases: opts.aliases,
        description: opts.description,
        example: opts.example,
      },
      (raw, fieldName) => {
        if (raw === undefined && opts.default !== undefined) return { ok: true, value: opts.default }
        if (typeof raw !== 'boolean') return { ok: false, message: `Field '${fieldName}' must be a boolean.` }
        return { ok: true, value: raw }
      },
    )
  },

  /**
   * Closed enumeration supporting both string and numeric literals plus declarative value aliases
   * (e.g. `in_progress` -> `'progress'`, `high` -> `3`).
   * @param values - allowed canonical enum values.
   * @param opts - value aliases, case sensitivity, and field aliases.
   * @returns semantic enum field.
   */
  enum<const T extends string | number>(values: readonly T[], opts: EnumFieldOptions<T> = {}): SemanticField<T> {
    const allowed = new Set<string | number>(values)
    const lowerMap = new Map<string, T>()
    for (const value of values) {
      if (typeof value === 'string') lowerMap.set(value.toLowerCase(), value)
    }
    const aliasMap = new Map<string, T>()
    for (const [alias, canonical] of Object.entries(opts.valueAliases ?? {})) {
      aliasMap.set(alias.toLowerCase(), canonical)
    }
    return makeField<T>(
      {
        type: 'enum',
        required: opts.default === undefined,
        aliases: opts.aliases,
        enumValues: values,
        valueAliases: opts.valueAliases,
        description: opts.description,
        example: opts.example ?? values[0],
      },
      (raw, fieldName) => {
        if (raw === undefined && opts.default !== undefined) return { ok: true, value: opts.default }
        if ((typeof raw === 'string' || typeof raw === 'number') && allowed.has(raw)) {
          return { ok: true, value: raw as T }
        }
        if (typeof raw === 'string') {
          const key = raw.trim().toLowerCase()
          const aliased = aliasMap.get(key)
          if (aliased !== undefined) return { ok: true, value: aliased }
          if (opts.caseInsensitive !== false) {
            const matched = lowerMap.get(key)
            if (matched !== undefined) return { ok: true, value: matched }
          }
          if (/^-?\d+$/u.test(key)) {
            const asNum = Number.parseInt(key, 10)
            if (allowed.has(asNum)) return { ok: true, value: asNum as T }
          }
        }
        return {
          ok: false,
          message: `Field '${fieldName}' must be one of [${values.map(v => JSON.stringify(v)).join(', ')}].`,
        }
      },
    )
  },

  /**
   * UTC day integer field accepting either an integer UTC day (`Math.floor(ms / 86_400_000)`) or an ISO date string
   * (`YYYY-MM-DD` / ISO 8601 timestamp).
   * @param opts - aliases and description.
   * @returns semantic UTC day field.
   */
  utcDay(opts: BaseFieldOptions = {}): SemanticField<number> {
    return makeField<number>(
      {
        type: 'utcDay',
        required: true,
        aliases: opts.aliases,
        description: opts.description ?? 'Integer UTC day or ISO date string (YYYY-MM-DD).',
        example: opts.example ?? '2026-12-31',
      },
      (raw, fieldName) => {
        const parsed = parseUtcDayValue(raw)
        if (parsed === undefined) {
          return { ok: false, message: `Field '${fieldName}' must be an integer UTC day or ISO date (YYYY-MM-DD).` }
        }
        return { ok: true, value: parsed }
      },
    )
  },

  /**
   * ISO calendar date string (`YYYY-MM-DD`), accepting ISO dates, ISO timestamps, or UTC day integers.
   * @param opts - aliases and description.
   * @returns semantic ISO date field.
   */
  isoDate(opts: BaseFieldOptions = {}): SemanticField<string> {
    return makeField<string>(
      {
        type: 'isoDate',
        required: true,
        aliases: opts.aliases,
        description: opts.description ?? 'ISO date string (YYYY-MM-DD).',
        example: opts.example ?? '2026-12-31',
      },
      (raw, fieldName) => {
        const parsed = parseIsoDateValue(raw)
        if (parsed === undefined) {
          return { ok: false, message: `Field '${fieldName}' must be a valid ISO date (YYYY-MM-DD).` }
        }
        return { ok: true, value: parsed }
      },
    )
  },

  /**
   * Entity identifier field that strips `cantilune://<kind>/<id>`, legacy `dsh://<kind>/<id>`, `[[kind:id]]`, or shorthand prefixes down to canonical id.
   * @param kind - optional expected entity kind.
   * @param opts - field aliases and description.
   * @returns semantic entity reference field.
   */
  entityRef(kind?: string, opts: BaseFieldOptions = {}): SemanticField<string> {
    return makeField<string>(
      {
        type: 'entityRef',
        required: true,
        refKind: kind,
        aliases: opts.aliases,
        description: opts.description ?? (kind === undefined ? 'Entity identifier or cantilune:// URI.' : `${kind} id or cantilune://${kind}/<id> URI.`),
        example: opts.example ?? (kind === undefined ? '<entity-id>' : `<${kind}-id>`),
      },
      (raw, fieldName) => {
        if (typeof raw !== 'string') return { ok: false, message: `Field '${fieldName}' must be an entity id string.` }
        const normalized = normalizeEntityRefId(raw, kind)
        if (normalized === '') return { ok: false, message: `Field '${fieldName}' must be a non-empty entity id.` }
        return { ok: true, value: normalized }
      },
    )
  },

  /**
   * Array field validating every element with `item`.
   * @param item - element validator.
   * @param opts - array size bounds and aliases.
   * @returns semantic array field.
   */
  array<T>(item: SemanticField<T>, opts: ArrayFieldOptions = {}): SemanticField<T[]> {
    return makeField<T[]>(
      {
        type: `array<${item.meta.type}>`,
        required: true,
        aliases: opts.aliases,
        description: opts.description,
        example: opts.example ?? [],
      },
      (raw, fieldName) => {
        if (!Array.isArray(raw)) return { ok: false, message: `Field '${fieldName}' must be an array.` }
        if (opts.min !== undefined && raw.length < opts.min) {
          return { ok: false, message: `Field '${fieldName}' must have at least ${opts.min} item(s).` }
        }
        if (opts.max !== undefined && raw.length > opts.max) {
          return { ok: false, message: `Field '${fieldName}' must have at most ${opts.max} item(s).` }
        }
        const out: T[] = []
        for (let i = 0; i < raw.length; i += 1) {
          const parsed = item.parse(raw[i], `${fieldName}[${i}]`)
          if (!parsed.ok) return parsed
          out.push(parsed.value)
        }
        return { ok: true, value: out }
      },
    )
  },

  /**
   * Plain JSON key-value record field validating every value with `valueField`.
   * @param valueField - value validator.
   * @param opts - aliases and description.
   * @returns semantic record field.
   */
  record<T>(valueField: SemanticField<T>, opts: BaseFieldOptions = {}): SemanticField<Record<string, T>> {
    return makeField<Record<string, T>>(
      {
        type: `record<${valueField.meta.type}>`,
        required: true,
        aliases: opts.aliases,
        description: opts.description,
        example: opts.example ?? {},
      },
      (raw, fieldName) => {
        if (!isPlainRecord(raw)) return { ok: false, message: `Field '${fieldName}' must be an object.` }
        const out: Record<string, T> = {}
        for (const [k, v] of Object.entries(raw)) {
          const parsed = valueField.parse(v, `${fieldName}.${k}`)
          if (!parsed.ok) return parsed
          out[k] = parsed.value
        }
        return { ok: true, value: out }
      },
    )
  },

  /**
   * Arbitrary plain JSON value field.
   * @param opts - aliases and description.
   * @returns semantic JSON value field.
   */
  json(opts: BaseFieldOptions = {}): SemanticField<JsonValue> {
    return makeField<JsonValue>(
      {
        type: 'json',
        required: true,
        aliases: opts.aliases,
        description: opts.description,
        example: opts.example ?? {},
      },
      (raw, fieldName) => {
        if (!isJsonValue(raw)) return { ok: false, message: `Field '${fieldName}' must be plain JSON.` }
        return { ok: true, value: raw }
      },
    )
  },

  /**
   * Nested structured object field (can be nested inside arrays or parent objects).
   * @param fields - child field definitions.
   * @param opts - strictness, aliases, and description.
   * @returns semantic nested object field.
   */
  struct<S extends Record<string, SemanticField<unknown>>>(
    fields: S,
    opts: BaseFieldOptions & { readonly strict?: boolean } = {},
  ): SemanticField<InferObject<S>> {
    const validator = schemaKit.object(fields, { strict: opts.strict ?? true, description: opts.description })
    const desc = validator.describe()
    return makeField<InferObject<S>>(
      {
        type: 'object',
        required: true,
        aliases: opts.aliases,
        description: opts.description,
        example: opts.example ?? desc.example,
        nestedFields: desc.fields,
      },
      (raw, fieldName) => {
        const res = validator.safeParseDetailed(raw)
        if (!res.success) return { ok: false, message: `${fieldName}: ${res.error.message}` }
        return { ok: true, value: res.data }
      },
    )
  },

  /**
   * Allow `null` in addition to `inner`.
   * @param inner - wrapped field.
   * @returns nullable semantic field.
   */
  nullable<T>(inner: SemanticField<T>): SemanticField<T | null> {
    return makeField<T | null>(
      { ...inner.meta, nullable: true },
      (raw, fieldName) => {
        if (raw === null) return { ok: true, value: null }
        return inner.parse(raw, fieldName)
      },
    )
  },

  /**
   * Make `inner` optional (`undefined` accepted).
   * @param inner - wrapped field.
   * @returns optional semantic field.
   */
  optional<T>(inner: SemanticField<T>): SemanticField<T | undefined> {
    return makeField<T | undefined>(
      { ...inner.meta, required: false },
      (raw, fieldName) => {
        if (raw === undefined) return { ok: true, value: undefined }
        return inner.parse(raw, fieldName)
      },
    )
  },

  /**
   * Build a top-level action input validator from named {@link SemanticField}s.
   * Automatically resolves field aliases, checks declarative redirects, and rejects unknown keys with
   * self-healing {@link ActionRemediation}.
   * @param fields - named fields of the action input.
   * @param opts - strictness, description, redirects, and custom refinement.
   * @returns object validator implementing {@link SemanticObjectValidator}.
   */
  object<S extends Record<string, SemanticField<unknown>>>(
    fields: S,
    opts: ObjectSchemaOptions = {},
  ): SemanticObjectValidator<InferObject<S>> {
    const strict = opts.strict !== false
    const canonicalNames = Object.keys(fields)
    const aliasToCanonical = new Map<string, string>()
    for (const [canonical, field] of Object.entries(fields)) {
      for (const alias of field.meta.aliases ?? []) {
        if (!Object.hasOwn(fields, alias)) aliasToCanonical.set(alias, canonical)
      }
    }
    const describedFields = Object.entries(fields).map(([name, field]) => describeField(name, field))
    const example = buildExample(fields)
    const describe = (): ActionInputSchemaInfo => ({
      ...(opts.description === undefined ? {} : { description: opts.description }),
      fields: describedFields,
      example,
    })

    const safeParseDetailed: SemanticObjectValidator<InferObject<S>>['safeParseDetailed'] = (raw) => {
      if (!isPlainRecord(raw)) {
        return {
          success: false,
          error: {
            message: 'Action input must be a JSON object.',
            remediation: {
              hint: `Pass a JSON object with fields: ${canonicalNames.join(', ')}.`,
              expectedFields: canonicalNames,
              example,
            },
          },
        }
      }

      const normalized: Record<string, unknown> = {}
      const unknownKeys: string[] = []
      const redirectHits: FieldRedirectRule[] = []

      for (const [key, value] of Object.entries(raw)) {
        if (Object.hasOwn(fields, key)) {
          normalized[key] = value
          continue
        }
        const canonical = aliasToCanonical.get(key)
        if (canonical !== undefined) {
          if (normalized[canonical] === undefined) normalized[canonical] = value
          continue
        }
        const redirect = opts.redirects?.find(rule => rule.fields.includes(key))
        if (redirect !== undefined) {
          redirectHits.push(redirect)
          unknownKeys.push(key)
          continue
        }
        if (strict) unknownKeys.push(key)
      }

      const firstRedirect = redirectHits[0]
      if (firstRedirect !== undefined) {
        return {
          success: false,
          error: {
            message: `Unsupported field(s) [${unknownKeys.join(', ')}]: ${firstRedirect.reason}`,
            remediation: {
              hint: `${firstRedirect.reason} Call '${firstRedirect.targetAction}' instead.`,
              unknownFields: unknownKeys,
              expectedFields: canonicalNames,
              suggestedActions: [...new Set(redirectHits.map(r => r.targetAction))],
              example,
            },
          },
        }
      }

      if (unknownKeys.length > 0) {
        const suggestions = unknownKeys
          .map((k) => {
            const near = closestKeys(k, canonicalNames)
            return near.length > 0 ? `'${k}' -> did you mean ${near.map(n => `'${n}'`).join(' / ')}?` : `'${k}'`
          })
          .join('; ')
        return {
          success: false,
          error: {
            message: `Unknown input field(s): ${unknownKeys.join(', ')}.`,
            remediation: {
              hint: `Remove or rename unknown field(s): ${suggestions}. Allowed fields: ${canonicalNames.join(', ')}.`,
              unknownFields: unknownKeys,
              expectedFields: canonicalNames,
              example,
            },
          },
        }
      }

      const parsed: Record<string, unknown> = {}
      for (const [name, field] of Object.entries(fields)) {
        const value = normalized[name]
        if (value === undefined && !field.meta.required) continue
        const res = field.parse(value, name)
        if (!res.ok) {
          return {
            success: false,
            error: {
              message: res.message,
              remediation: {
                hint: `${res.message} Expected fields: ${canonicalNames.join(', ')}.`,
                expectedFields: canonicalNames,
                example,
              },
            },
          }
        }
        if (res.value !== undefined) parsed[name] = res.value
      }

      if (opts.refine !== undefined) {
        const problem = opts.refine(parsed)
        if (problem !== undefined) {
          return {
            success: false,
            error: {
              message: problem,
              remediation: {
                hint: problem,
                expectedFields: canonicalNames,
                example,
              },
            },
          }
        }
      }

      return { success: true, data: parsed as InferObject<S> }
    }

    return {
      describe,
      safeParseDetailed,
      safeParse(value: unknown) {
        const res = safeParseDetailed(value)
        if (res.success) return { success: true, data: res.data }
        return { success: false, error: { message: res.error.message } }
      },
    }
  },

  /**
   * Declarative patch envelope validator that accepts BOTH nested `{ ...ids, patch: { ...fields } }`
   * AND flat `{ ...ids, ...fields }` transparently, normalizing both into `{ ...ids, patch }` while rejecting
   * genuinely unknown keys with full remediation hints.
   * @param idFields - top-level identifier fields (e.g. `{ id: schemaKit.entityRef('task', { aliases: ['taskId'] }) }`).
   * @param patchFields - updatable patch fields.
   * @param opts - strictness, description, redirects, and custom refinement.
   * @returns object validator yielding `{ ...ids, patch }`.
   */
  patchEnvelope<
    I extends Record<string, SemanticField<unknown>>,
    P extends Record<string, SemanticField<unknown>>,
  >(
    idFields: I,
    patchFields: P,
    opts: ObjectSchemaOptions = {},
  ): SemanticObjectValidator<InferObject<I> & { readonly patch: InferObject<P> }> {
    const idValidator = schemaKit.object(idFields, { strict: true })
    const patchValidator = schemaKit.object(patchFields, { strict: opts.strict ?? true, redirects: opts.redirects })

    const idKeys = new Set<string>(Object.keys(idFields))
    for (const field of Object.values(idFields)) {
      for (const alias of field.meta.aliases ?? []) idKeys.add(alias)
    }

    const patchDesc = patchValidator.describe()
    const idDesc = idValidator.describe()
    const allExpected = [...Object.keys(idFields), 'patch', ...Object.keys(patchFields)]
    const example: Record<string, JsonValue> = {
      ...(idDesc.example ?? {}),
      patch: patchDesc.example ?? {},
    }

    const describe = (): ActionInputSchemaInfo => ({
      ...(opts.description === undefined ? {} : { description: opts.description }),
      fields: [
        ...idDesc.fields,
        {
          name: 'patch',
          type: 'object',
          required: true,
          description: 'Fields to update (may also be provided flat at top level).',
          fields: patchDesc.fields,
        },
      ],
      example,
    })

    const safeParseDetailed: SemanticObjectValidator<InferObject<I> & { readonly patch: InferObject<P> }>['safeParseDetailed'] = (raw) => {
      if (!isPlainRecord(raw)) {
        return {
          success: false,
          error: {
            message: 'Action input must be a JSON object.',
            remediation: {
              hint: `Pass an object containing ${Object.keys(idFields).join(', ')} and patch fields.`,
              expectedFields: allExpected,
              example,
            },
          },
        }
      }

      const rawIds: Record<string, unknown> = {}
      const rawPatch: Record<string, unknown> = isPlainRecord(raw['patch']) ? { ...raw['patch'] } : {}
      if (raw['patch'] !== undefined && !isPlainRecord(raw['patch'])) {
        return {
          success: false,
          error: {
            message: "Field 'patch' must be a JSON object.",
            remediation: {
              hint: "Pass an object for 'patch' or supply patch fields directly at top level.",
              expectedFields: allExpected,
              example,
            },
          },
        }
      }

      for (const [key, value] of Object.entries(raw)) {
        if (key === 'patch') continue
        if (idKeys.has(key)) {
          rawIds[key] = value
        } else if (rawPatch[key] === undefined) {
          rawPatch[key] = value
        }
      }

      const parsedIds = idValidator.safeParseDetailed(rawIds)
      if (!parsedIds.success) return parsedIds
      const parsedPatch = patchValidator.safeParseDetailed(rawPatch)
      if (!parsedPatch.success) return parsedPatch

      const merged = { ...parsedIds.data, patch: parsedPatch.data }
      if (opts.refine !== undefined) {
        const problem = opts.refine(merged)
        if (problem !== undefined) {
          return {
            success: false,
            error: {
              message: problem,
              remediation: { hint: problem, expectedFields: allExpected, example },
            },
          }
        }
      }
      return { success: true, data: merged }
    }

    return {
      describe,
      safeParseDetailed,
      safeParse(value: unknown) {
        const res = safeParseDetailed(value)
        if (res.success) return { success: true, data: res.data }
        return { success: false, error: { message: res.error.message } }
      },
    }
  },
} as const

/** Type of the declarative {@link schemaKit} helper exported on `ctx.workspaceDomain.schemaKit`. */
export type SchemaKit = typeof schemaKit

/**
 * Type guard checking whether an {@link InputValidator} was created by {@link schemaKit}.
 * @param validator - registered action input validator.
 * @returns true when the validator exposes `describe()` and `safeParseDetailed()`.
 */
export function isSemanticObjectValidator<T>(
  validator: InputValidator<T>,
): validator is SemanticObjectValidator<T> {
  return 'describe' in validator && typeof validator.describe === 'function'
    && 'safeParseDetailed' in validator && typeof validator.safeParseDetailed === 'function'
}
