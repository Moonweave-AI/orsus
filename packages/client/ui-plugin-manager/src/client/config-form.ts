/** Schema-driven plugin configuration fields: read from a serialized `Config`, edited as text, written as JSON. */

import type { JsonValue } from '@moonweaveai/orsus-util-values'

/** Control a field renders. */
export type FieldKind = 'text' | 'number' | 'boolean' | 'choice' | 'lines' | 'json'

/** One top-level key of a plugin's configuration. */
export interface ConfigField {
  readonly key: string
  readonly kind: FieldKind
  /** Schema description, in the locale the plugin declared, when it has one. */
  readonly description?: string
  readonly required: boolean
  /** `role('secret')`: the value is written here and never read back. */
  readonly secret: boolean
  /** Allowed values of a `choice`. */
  readonly options: readonly (string | number | boolean)[]
  readonly min?: number
  readonly max?: number
}

interface Node {
  readonly type?: string
  readonly meta?: {
    readonly hidden?: unknown
    readonly description?: unknown
    readonly required?: unknown
    readonly role?: unknown
    readonly min?: unknown
    readonly max?: unknown
  }
  readonly dict?: Readonly<Record<string, number>>
  readonly inner?: number
  readonly list?: readonly number[]
  readonly value?: unknown
}

interface Serialized {
  readonly uid: number
  readonly refs: Readonly<Record<string, Node>>
}

function isSerialized(schema: unknown): schema is Serialized {
  return typeof schema === 'object' && schema !== null && typeof (schema as Serialized).uid === 'number'
    && typeof (schema as Serialized).refs === 'object'
}

function describeText(description: unknown): string | undefined {
  if (typeof description === 'string') return description === '' ? undefined : description
  if (typeof description !== 'object' || description === null) return undefined
  const dict = description as Record<string, unknown>
  const text = dict[''] ?? Object.values(dict)[0]
  return typeof text === 'string' && text !== '' ? text : undefined
}

function numberMeta(value: unknown): number | undefined {
  return typeof value === 'number' ? value : undefined
}

/**
 * List the editable top-level fields of a plugin's configuration schema.
 * @param schema - `schema` of a plugin configuration view; a union is read through the branch whose constants match `effective`.
 * @param effective - the configuration the entry runs with, to choose a union branch.
 * @returns fields in schema order; empty for a schema this reader cannot lay out as an object.
 */
export function configFields(schema: unknown, effective: Readonly<Record<string, JsonValue>>): ConfigField[] {
  if (!isSerialized(schema)) return []
  const at = (uid: number | undefined): Node | undefined => uid === undefined ? undefined : schema.refs[String(uid)]
  let root = at(schema.uid)
  if (root?.type === 'union') {
    const branches = (root.list ?? []).map(at).filter((branch): branch is Node => branch?.type === 'object')
    const score = (branch: Node): number => Object.entries(branch.dict ?? {}).filter(([key, uid]) => {
      const child = at(uid)
      return child?.type === 'const' && child.value === effective[key]
    }).length
    root = branches.toSorted((left, right) => score(right) - score(left))[0]
  }
  if (root?.type !== 'object') return []
  return Object.entries(root.dict ?? {}).flatMap(([key, uid]): ConfigField[] => {
    const node = at(uid)
    if (node === undefined || node.meta?.hidden === true) return []
    const options = constants(node, at)
    const base = {
      key, required: node.meta?.required === true, secret: node.meta?.role === 'secret', options,
      ...describeText(node.meta?.description) === undefined ? {} : { description: describeText(node.meta?.description) as string },
      ...numberMeta(node.meta?.min) === undefined ? {} : { min: numberMeta(node.meta?.min) as number },
      ...numberMeta(node.meta?.max) === undefined ? {} : { max: numberMeta(node.meta?.max) as number },
    }
    if (options.length > 0) return [{ ...base, kind: 'choice' }]
    switch (node.type) {
      case 'string': return [{ ...base, kind: 'text' }]
      case 'number': return [{ ...base, kind: 'number' }]
      case 'boolean': return [{ ...base, kind: 'boolean' }]
      case 'array': return [{ ...base, kind: at(node.inner)?.type === 'string' ? 'lines' : 'json' }]
      default: return [{ ...base, kind: 'json' }]
    }
  })
}

/** The constants a `const` or a union of `const`s allows; empty for any other node. */
function constants(node: Node, at: (uid: number | undefined) => Node | undefined): (string | number | boolean)[] {
  const members = node.type === 'const' ? [node] : node.type === 'union' ? (node.list ?? []).map(at) : []
  if (members.length === 0 || members.some(member => member?.type !== 'const')) return []
  return members.flatMap(member => typeof member?.value === 'string' || typeof member?.value === 'number'
    || typeof member?.value === 'boolean' ? [member.value] : [])
}

/**
 * Show a stored value as the text its control edits.
 * @param field - the field the value belongs to.
 * @param value - the stored value, or undefined when unset.
 * @returns text for an input; empty when unset.
 */
export function valueText(field: ConfigField, value: JsonValue | undefined): string {
  if (value === undefined || value === null) return ''
  if (field.kind === 'lines') return Array.isArray(value) ? value.map(String).join('\n') : ''
  if (field.kind === 'json') return JSON.stringify(value, null, 2)
  return typeof value === 'object' ? JSON.stringify(value) : String(value)
}

/** What typed text becomes: a value to store, or the reason it is not one. */
export type ParsedField =
  | { readonly ok: true; readonly value: JsonValue }
  | { readonly ok: false; readonly issue: 'number' | 'json' }

/**
 * Read typed text back into the value a field stores.
 * @param field - the field being edited.
 * @param text - the control's text; booleans and choices arrive as their `String` form.
 * @returns the value, or the issue to show beside the control.
 */
export function parseField(field: ConfigField, text: string): ParsedField {
  switch (field.kind) {
    case 'text': return { ok: true, value: text }
    case 'boolean': return { ok: true, value: text === 'true' }
    case 'number': {
      const value = Number(text)
      return text.trim() === '' || !Number.isFinite(value) ? { ok: false, issue: 'number' } : { ok: true, value }
    }
    case 'choice': {
      const chosen = field.options.find(option => String(option) === text)
      return { ok: true, value: chosen ?? text }
    }
    case 'lines': return { ok: true, value: text.split('\n').map(line => line.trim()).filter(line => line !== '') }
    case 'json': {
      try {
        return { ok: true, value: JSON.parse(text) as JsonValue }
      } catch (_invalid) {
        return { ok: false, issue: 'json' }
      }
    }
  }
}

/** Words a field name writes in capitals. */
const ACRONYMS: ReadonlySet<string> = new Set(['api', 'cpu', 'dns', 'http', 'https', 'id', 'ip', 'json', 'llm', 'mcp', 'ssh', 'ui', 'uri', 'url'])

/**
 * Write a configuration field's name as words: `maxTotalAgents` reads "Max total agents", `timeoutMs` reads "Timeout (ms)".
 * @param key - the field name in the configuration schema.
 * @returns the title shown beside the field.
 */
export function fieldTitle(key: string): string {
  const words = key.replace(/([a-z\d])([A-Z])/g, '$1 $2').replace(/([A-Z])([A-Z][a-z])/g, '$1 $2').split(/[\s_.-]+/).filter(Boolean).map(word => word.toLowerCase())
  const unit = words.length > 1 && words.at(-1) === 'ms' ? words.pop() : undefined
  const text = words.map(word => ACRONYMS.has(word) ? word.toUpperCase() : word).join(' ')
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}${unit === undefined ? '' : ` (${unit})`}`
}
