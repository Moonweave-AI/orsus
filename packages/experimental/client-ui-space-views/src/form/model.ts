/** Pure form settings, field selection, and submission checks. */

import type { FormField, FormFieldInput, FormInvalidReason, FormLimits, FormSettings, SubmitterPolicy } from './types.ts'

const POLICIES: readonly SubmitterPolicy[] = ['members', 'guests', 'public-link']
const WRITABLE = new Set([
  'text', 'number', 'select', 'multi-select', 'status', 'date', 'person', 'checkbox', 'url', 'email', 'phone', 'member',
])
const ID_LIMIT = 500

/**
 * Whether this signed-in role may submit under the saved policy.
 * `public-link` allows the same roles as `guests`. It does not admit a caller who is not a member.
 * @param policy - saved submitter policy.
 * @param role - active membership role.
 * @returns true when the role may try to write a response.
 */
export function submitterAllows(policy: SubmitterPolicy, role: string): boolean {
  if (role === 'owner' || role === 'admin' || role === 'member') return true
  return role === 'guest' && policy !== 'members'
}

/**
 * Read a saved form. Null means members only, a title, and no automations.
 * Any other value that is not exactly the three saved fields is unusable.
 * Duplicate field or automation ids are kept once, in order.
 * @param config - stored view configuration.
 * @returns the settings, or null when the configuration cannot be applied.
 */
export function formSettings(config: unknown): FormSettings | null {
  if (config === null) return { fields: [], submitter: 'members', onSubmit: [] }
  if (!isRecord(config) || !exactKeys(config, ['fields', 'submitter', 'onSubmit'])) return null
  const fields = uniqueIds(config.fields)
  const onSubmit = uniqueIds(config.onSubmit)
  if (fields === null || onSubmit === null || !isPolicy(config.submitter)) return null
  return { fields, submitter: config.submitter, onSubmit }
}

/**
 * Read saved settings while keeping the Host’s rule authorizer out of client requests.
 * @param config - saved view configuration.
 * @returns settings visible to the editor and the optional Host authorizer.
 */
export function savedFormSettings(config: unknown): {
  settings: FormSettings
  automationBinding?: { authorizer: string; viewId: string; databasePageId: string; spaceId: string }
} | null {
  if (isRecord(config) && 'automationBinding' in config) {
    const { automationBinding: binding, ...body } = config
    const settings = formSettings(body)
    if (settings === null || !isRecord(binding) || !isId(binding.authorizer) || !isId(binding.viewId)
      || !isId(binding.databasePageId) || !isId(binding.spaceId)) return null
    return { settings, automationBinding: {
      authorizer: binding.authorizer, viewId: binding.viewId, databasePageId: binding.databasePageId, spaceId: binding.spaceId,
    } }
  }
  const settings = formSettings(config)
  return settings === null ? null : { settings }
}

/**
 * Keep configured properties this form can store. Other ids are counted and omitted.
 * @param settings - saved form settings.
 * @param properties - property definitions of the form's database.
 * @returns the writable fields and how many configured ids were omitted.
 */
export function formFields(
  settings: FormSettings,
  properties: readonly { readonly id: string; readonly name: string; readonly type: string }[],
): { readonly fields: readonly FormField[]; readonly unavailable: number } {
  const byId = new Map(writableFormFields(properties).map(property => [property.id, property]))
  const fields: FormField[] = []
  let unavailable = 0
  for (const id of settings.fields) {
    const property = byId.get(id)
    if (property === undefined) unavailable += 1
    else fields.push({ id: property.id, name: property.name, type: property.type })
  }
  return { fields, unavailable }
}

/**
 * List writable database properties available to a form author.
 * @param properties - property definitions of the form's database.
 * @returns eligible properties in database order.
 */
export function writableFormFields(properties: readonly FormField[]): FormField[] {
  return properties.filter(property => !property.id.startsWith('$') && WRITABLE.has(property.type))
}

/** Title and fields accepted for storage, or the reason the request was refused. */
export type ParsedSubmit =
  | { readonly ok: true; readonly title: string; readonly fields: readonly FormFieldInput[] }
  | { readonly ok: false; readonly reason: FormInvalidReason }

/**
 * Check an untrusted submission against the deployment limits and the writable property ids.
 * Empty text is omitted. HTML is kept. Control characters other than tab, newline, and carriage return are refused.
 * @param value - wire value.
 * @param limits - deployment limits.
 * @param allowed - property ids the form may store.
 * @returns the title and fields to write, or the reason nothing may be written.
 */
export function parseSubmit(value: unknown, limits: FormLimits, allowed: ReadonlySet<string>): ParsedSubmit {
  if (!isRecord(value) || !exactKeys(value, ['viewId', 'requestId', 'title', 'fields'])) return { ok: false, reason: 'request' }
  if (!isId(value.viewId) || !isId(value.requestId) || typeof value.title !== 'string' || !Array.isArray(value.fields)) {
    return { ok: false, reason: 'request' }
  }
  if (value.fields.length > limits.maxFields) return { ok: false, reason: 'limit' }
  const title = value.title.trim()
  if (title.length === 0 || title.length > limits.maxTitleChars || value.title.length > limits.maxTitleChars || forbidden(value.title)) {
    return { ok: false, reason: 'title' }
  }
  const fields: FormFieldInput[] = []
  const seen = new Set<string>()
  for (const field of value.fields) {
    const parsed = oneField(field, limits.maxFieldChars, allowed, seen)
    if (typeof parsed === 'string') return { ok: false, reason: parsed }
    if (parsed !== null) fields.push(parsed)
  }
  return { ok: true, title, fields }
}

function oneField(value: unknown, maxChars: number, allowed: ReadonlySet<string>, seen: Set<string>): FormFieldInput | null | 'fields' {
  if (!isRecord(value) || !exactKeys(value, ['propertyId', 'text'])) return 'fields'
  const { propertyId, text } = value
  if (typeof propertyId !== 'string' || typeof text !== 'string' || !isId(propertyId) || !allowed.has(propertyId) || seen.has(propertyId)) {
    return 'fields'
  }
  if (text.length > maxChars || forbidden(text)) return 'fields'
  seen.add(propertyId)
  const trimmed = text.trim()
  return trimmed.length === 0 ? null : { propertyId, text: trimmed }
}

function uniqueIds(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null
  const seen = new Set<string>()
  const ids: string[] = []
  for (const item of value) {
    if (typeof item !== 'string' || item.length === 0 || item.length > ID_LIMIT) return null
    if (!seen.has(item)) {
      seen.add(item)
      ids.push(item)
    }
  }
  return ids
}

function isPolicy(value: unknown): value is SubmitterPolicy {
  return typeof value === 'string' && (POLICIES as readonly string[]).includes(value)
}

function isId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= ID_LIMIT && !forbidden(value)
}

function forbidden(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    if (code === 9 || code === 10 || code === 13) continue
    if (code < 32 || code === 127) return true
  }
  return false
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function exactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const present = Object.keys(value)
  return present.length === keys.length && keys.every(key => present.includes(key))
}
