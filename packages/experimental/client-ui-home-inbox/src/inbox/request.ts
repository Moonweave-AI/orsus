/**
 * Words for a workspace action an agent asks a person to allow. Stored keys and parameter names never reach the page.
 * @module @moonweaveai/orsus-experimental-client-ui-home-inbox/inbox/request
 */

import { toolDisplayName } from '@moonweaveai/orsus-client-ui-primitives'
import type { InboxRequest, InboxRiskMode, InboxText } from '@moonweaveai/orsus-experimental-human-inbox/types'
import { zh, type CommsInboxKey } from './locales.ts'
import type { InboxTranslate } from './model.ts'

/** Parameters that hold the id of a person or agent; they read as a name or not at all. */
const IDENTITY_PARAMS: Readonly<Record<string, readonly string[]>> = {
  'doc.share-ask': ['who'],
  'people.handoff': ['from', 'to'],
}

/** Parameters whose stored value is a fixed word with its own dictionary entry. */
const WORD_PARAMS = new Set(['kind', 'role', 'level', 'autonomy'])

/** Parameters of an automation request that hold a part of the rule as JSON. */
const RULE_PARAMS = new Set(['trigger', 'conditions', 'actions'])

/** A JSON value as words: `name: value` parts without braces, a numbered line per entry of a list. Nothing is left out. */
function plainValue(value: unknown): string {
  if (Array.isArray(value)) {
    return value.length === 1 ? plainValue(value[0]) : value.map((entry, at) => `${String(at + 1)}. ${plainValue(entry)}`).join('\n')
  }
  if (typeof value === 'object' && value !== null) {
    return Object.entries(value).map(([name, entry]) => `${name}: ${plainValue(entry)}`).join(', ')
  }
  // A line break inside a value stays visible as `\n`, so a value cannot pass for another line of the request.
  return typeof value === 'string' && !/[\r\n]/u.test(value) ? value : JSON.stringify(value)
}

function plainJson(raw: string): string {
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch (_notJson) {
    // Text that is not JSON is shown as stored.
    return raw
  }
  return plainValue(value)
}

const isKey = (key: string): key is CommsInboxKey => Object.hasOwn(zh, key)

/** Parameter values in the reader's words; a value without words is left out. */
function paramsOf(text: InboxText, t: InboxTranslate, nameOf: (id: string) => string | undefined): Record<string, string> {
  const out: Record<string, string> = {}
  const identities = IDENTITY_PARAMS[text.key] ?? []
  for (const [name, value] of Object.entries(text.params ?? {})) {
    const raw = String(value)
    if (identities.includes(name)) {
      const person = nameOf(raw)
      if (person !== undefined) out[name] = person
    } else if (WORD_PARAMS.has(name)) {
      const key = `request.${name}.${raw}`
      if (isKey(key)) out[name] = t(key)
    } else if (RULE_PARAMS.has(name)) {
      out[name] = plainJson(raw)
    } else if (name === 'plugin') {
      out[name] = raw.replace(/^(?:bundle|connector|mcp):/u, '')
    } else if (name === 'tool') {
      out[name] = toolDisplayName(raw)
    } else if (name !== 'id' || /^[A-Z][A-Z0-9]*-\d+$/u.test(raw)) {
      // Readable keys such as CAN-12 are shown; other record ids are not.
      out[name] = raw
    }
  }
  const { trigger, conditions } = out
  return trigger === undefined || conditions === undefined ? out : { ...out, trigger: `${trigger}\n${conditions}` }
}

/** The sentence of one key, or undefined when the key has none or a value it names is missing. */
function sentence(key: string, params: Record<string, string>, t: InboxTranslate): string | undefined {
  if (!isKey(key)) return undefined
  const missing = [...zh[key].matchAll(/\{(\w+)\}/gu)].some(([, name]) => params[name as string] === undefined)
  return missing ? undefined : t(key, params)
}

/**
 * The values a request carries, one `name: value` line each, so the approver can read what the headline sums up.
 * @param args - stored JSON input of the request.
 * @returns the lines, or undefined when the input carries no value.
 */
export function requestValues(args: string | undefined): string | undefined {
  if (args === undefined) return undefined
  let input: unknown
  try {
    input = JSON.parse(args)
  } catch (_notJson) {
    // Text that is not JSON is shown as stored.
    return args
  }
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return JSON.stringify(input)
  const lines = Object.entries(input).map(([name, value]) => `${name}: ${typeof value === 'string' ? value : JSON.stringify(value)}`)
  return lines.length === 0 ? undefined : lines.join('\n')
}

/**
 * A title or body that Orsus itself wrote, in the reader's language.
 * @param text - stored key and values.
 * @param t - Inbox translate.
 * @returns the sentence, or undefined when there is no key, no words for it, or a value is missing.
 */
export function wordedText(text: InboxText | undefined, t: InboxTranslate): string | undefined {
  if (text === undefined) return undefined
  return sentence(`wording.${text.key}`, Object.fromEntries(Object.entries(text.params ?? {}).map(([name, value]) =>
    [name, name === 'tool' ? toolDisplayName(String(value)) : String(value)])), t)
}

/**
 * What the sandbox of a Session lets a call change.
 * @param mode - sandbox mode of the Session.
 * @param t - Inbox translate.
 * @returns the sentence in the reader's language, or undefined for a mode without one.
 */
export function sandboxNote(mode: InboxRiskMode, t: InboxTranslate): string | undefined {
  return sentence(`wording.sandbox.${mode}`, {}, t)
}

/**
 * An approval with the sentence about its Session's sandbox in the reader's language.
 * @param item - approval as stored; its `sandboxMode` is present only when Orsus wrote the note.
 * @param t - Inbox translate.
 * @returns the item with a worded note, and a worded consequence where the consequence repeats the note.
 */
export function withSandboxWords<T extends {
  readonly consequence?: string | undefined
  readonly risk?: { readonly note?: string; readonly sandboxMode?: InboxRiskMode } | undefined
}>(item: T, t: InboxTranslate): T {
  const { risk } = item
  const note = risk?.sandboxMode === undefined ? undefined : sandboxNote(risk.sandboxMode, t)
  if (note === undefined) return item
  return { ...item, risk: { ...risk, note }, ...item.consequence === risk?.note ? { consequence: note } : {} }
}

/**
 * The request in the reader's language.
 * @param request - stored request.
 * @param t - Inbox translate.
 * @param nameOf - name of a person or agent id, when the page can resolve it.
 * @returns the headline, and the consequence and details when there are any.
 */
export function requestWords(
  request: InboxRequest, t: InboxTranslate, nameOf: (id: string) => string | undefined = () => undefined,
): { readonly title: string; readonly detail?: string } {
  const { text, consequence } = request
  const on = text.params?.['on']
  const key = text.key === 'people.plugin-enabled' && on === false ? 'people.plugin-disabled' : text.key
  const params = paramsOf(text, t, nameOf)
  const title = sentence(`request.${key}`, params, t) ?? sentence(`request.${key}.unnamed`, params, t) ?? t('request.unknown')
  const detail = [
    consequence === undefined ? undefined : sentence(`request.${consequence.key}`, paramsOf(consequence, t, nameOf), t),
    sentence(`request.${key}.detail`, params, t),
  ].filter(part => part !== undefined).join(t('request.join'))
  return detail === '' ? { title } : { title, detail }
}
