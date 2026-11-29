/** Compile a flat editor draft into engine values, or reject it. Nothing here calls the engine. */

import { cronProblem } from '@moonweaveai/dsh-experimental-automations/types'
import { NUMBER_VALUE, RECORD_KINDS, knownKind } from './vocabulary.ts'
import type {
  CompiledAction, CompiledDraft, CompiledGroup, CompiledLeaf, CompiledTrigger, DraftJson, EditorDraft,
  EditorLimits, RowDraft,
} from './types.ts'

const NAME_MAX = 200
const MINUTE_MAX = 525_600

/**
 * Read a draft object from a wire value.
 * @param value - untrusted JSON.
 * @returns the draft, or undefined when the value is not a draft.
 */
export function parseDraft(value: unknown): EditorDraft | undefined {
  if (!isRecord(value)) return undefined
  const name = asString(value.name)
  const scopePage = asString(value.scopePage)
  const triggerKind = asString(value.triggerKind)
  const triggerFields = stringRecord(value.triggerFields)
  const combiner = value.combiner === 'all' || value.combiner === 'any' ? value.combiner : undefined
  const conditions = rows(value.conditions)
  const actions = rows(value.actions)
  if (name === undefined || scopePage === undefined || triggerKind === undefined || triggerFields === undefined
    || combiner === undefined || conditions === undefined || actions === undefined
    || typeof value.enabled !== 'boolean' || typeof value.approveExternal !== 'boolean'
    || typeof value.conditionsLocked !== 'boolean') return undefined
  const binding = parseBinding(value.binding)
  if (value.binding !== undefined && binding === undefined) return undefined
  return {
    name, scopePage, ...(binding === undefined ? {} : { binding }),
    enabled: value.enabled, approveExternal: value.approveExternal, triggerKind, triggerFields,
    combiner, conditions, actions, conditionsLocked: value.conditionsLocked,
    ...(typeof value.overlap === 'string' ? { overlap: value.overlap } : {}),
  }
}

function parseBinding(value: unknown): EditorDraft['binding'] {
  if (!isRecord(value) || (value.kind !== 'team' && value.kind !== 'channel')) return undefined
  const id = asString(value.id)
  return id === undefined || id.trim() === '' || id.length > 500 ? undefined : { kind: value.kind, id }
}

/**
 * Compile a draft under the editor limits.
 * @param draft - form state.
 * @param limits - deployment caps.
 * @returns the compiled draft, or undefined when a field is unacceptable.
 */
export function compileDraft(draft: EditorDraft, limits: EditorLimits): CompiledDraft | undefined {
  const name = requiredName(draft.name, limits.maxFieldChars)
  const scopePage = requiredName(draft.scopePage, limits.maxFieldChars)
  const trigger = compileTrigger(draft.triggerKind, draft.triggerFields, limits.maxFieldChars)
  const conditions = compileGroup(draft.combiner, draft.conditions, limits)
  const actions = compileActions(draft.actions, limits)
  const overlap = overlapOf(draft.overlap)
  if (name === undefined || scopePage === undefined || trigger === undefined || conditions === undefined
    || actions === undefined || overlap === null) return undefined
  return {
    ...(overlap === undefined ? {} : { overlap }),
    name, scopePage, enabled: draft.enabled, approveExternal: draft.approveExternal,
    ...(draft.binding === undefined ? {} : { binding: draft.binding }),
    conditionsLocked: draft.conditionsLocked, trigger, conditions, actions,
  }
}

function compileTrigger(kind: string, fields: Readonly<Record<string, string>>, max: number): CompiledTrigger | undefined {
  switch (kind) {
    case 'record.created':
    case 'comment.created':
    case 'mention':
      return { kind }
    case 'record.status.changed':
      return optionalPair(kind, fields, max)
    case 'record.property.changed':
    case 'record.button': {
      const propertyId = requiredName(fields.propertyId, max)
      return propertyId === undefined ? undefined : { kind, propertyId }
    }
    case 'record.due': {
      const leadMinutes = integer(fields.leadMinutes, 0, MINUTE_MAX)
      return leadMinutes === undefined ? undefined : { kind, leadMinutes }
    }
    case 'chat.message':
      return optionalChannel(kind, fields.channel, max)
    case 'form.submitted':
      return optionalForm(fields.formPageId, max)
    case 'webhook': {
      const hook = requiredName(fields.hook, max)
      return hook === undefined ? undefined : { kind, hook }
    }
    case 'schedule':
      return compileSchedule(fields, max)
    default:
      return undefined
  }
}

function compileSchedule(fields: Readonly<Record<string, string>>, max: number): CompiledTrigger | undefined {
  const kind = 'schedule'
  const mode = fields.mode ?? 'interval'
  if (mode === 'interval') {
    const everyMinutes = integer(fields.everyMinutes, 1, MINUTE_MAX)
    return everyMinutes === undefined ? undefined : { kind, everyMinutes }
  }
  const utcOffsetMinutes = integer(fields.utcOffsetMinutes ?? '0', -840, 840)
  if (utcOffsetMinutes === undefined) return undefined
  if (mode === 'cron') {
    const cron = requiredName(fields.cron, max)
    return cron === undefined || cronProblem(cron) !== undefined ? undefined : { kind, cron, utcOffsetMinutes }
  }
  if (mode !== 'weekly') return undefined
  const days = dayList(fields.days ?? '')
  const minute = clockMinute(fields.time)
  return days === undefined || minute === undefined ? undefined : { kind, weekly: { days, minute }, utcOffsetMinutes }
}

function clockMinute(text: string | undefined): number | undefined {
  const match = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec((text ?? '').trim())
  return match === null ? undefined : Number(match[1]) * 60 + Number(match[2])
}

const OVERLAPS = ['allow', 'skip', 'queue', 'cancel'] as const

function overlapOf(value: string | undefined): CompiledDraft['overlap'] | null {
  if (value === undefined || value === '') return undefined
  return OVERLAPS.find(policy => policy === value) ?? null
}

function optionalPair(
  kind: 'record.status.changed', fields: Readonly<Record<string, string>>, max: number,
): CompiledTrigger | undefined {
  const from = optionalName(fields.from, max)
  const to = optionalName(fields.to, max)
  if (!from.ok || !to.ok) return undefined
  return { kind, ...(from.value === undefined ? {} : { from: from.value }), ...(to.value === undefined ? {} : { to: to.value }) }
}

function optionalChannel(
  kind: 'chat.message', channel: string | undefined, max: number,
): CompiledTrigger | undefined {
  const value = optionalName(channel, max)
  if (!value.ok) return undefined
  return value.value === undefined ? { kind } : { kind, channel: value.value }
}

function optionalForm(formPageId: string | undefined, max: number): CompiledTrigger | undefined {
  const value = optionalName(formPageId, max)
  if (!value.ok) return undefined
  return value.value === undefined ? { kind: 'form.submitted' } : { kind: 'form.submitted', formPageId: value.value }
}

function compileGroup(kind: 'all' | 'any', items: readonly RowDraft[], limits: EditorLimits): CompiledGroup | undefined {
  if (items.length > limits.maxConditions) return undefined
  const of: CompiledLeaf[] = []
  for (const item of items) {
    const leaf = compileLeaf(item, limits.maxFieldChars)
    if (leaf === undefined) return undefined
    of.push(leaf)
  }
  return { kind, of }
}

function compileLeaf(row: RowDraft, max: number): CompiledLeaf | undefined {
  switch (row.kind) {
    case 'property':
      return compileProperty(row.fields, max)
    case 'member':
      return compileMember(row.fields, max)
    case 'label':
      return compileLabel(row.fields, max)
    case 'time-window':
      return compileWindow(row.fields)
    default:
      return undefined
  }
}

function compileProperty(fields: Readonly<Record<string, string>>, max: number): CompiledLeaf | undefined {
  const propertyId = requiredName(fields.propertyId, max)
  const op = propertyOp(fields.op ?? '')
  if (propertyId === undefined || op === undefined) return undefined
  const value = propertyValue(op, fields.value ?? '', fields.valueType, max)
  if (!value.ok) return undefined
  return { kind: 'property', propertyId, op, ...(value.value === undefined ? {} : { value: value.value }) }
}

function compileMember(fields: Readonly<Record<string, string>>, max: number): CompiledLeaf | undefined {
  const field = memberField(fields.field ?? '')
  const list = nameList(fields.members ?? '', max, 100)
  if (field === undefined || list === undefined) return undefined
  return { kind: 'member', field, in: list }
}

function compileLabel(fields: Readonly<Record<string, string>>, max: number): CompiledLeaf | undefined {
  const mode = labelMode(fields.mode ?? '')
  const labels = nameList(fields.labels ?? '', max, 100)
  if (mode === undefined || labels === undefined) return undefined
  return { kind: 'label', mode, labels }
}

function compileWindow(fields: Readonly<Record<string, string>>): CompiledLeaf | undefined {
  const days = dayList(fields.days ?? '')
  const fromMinute = integer(fields.fromMinute, 0, 1440)
  const toMinute = integer(fields.toMinute, 0, 1440)
  const utcOffsetMinutes = integer(fields.utcOffsetMinutes, -840, 840)
  if (days === undefined || fromMinute === undefined || toMinute === undefined || utcOffsetMinutes === undefined
    || fromMinute === toMinute) return undefined
  return { kind: 'time-window', days, fromMinute, toMinute, utcOffsetMinutes }
}

function compileActions(items: readonly RowDraft[], limits: EditorLimits): readonly CompiledAction[] | undefined {
  if (items.length === 0 || items.length > limits.maxActions) return undefined
  const actions: CompiledAction[] = []
  for (const item of items) {
    const action = compileAction(item, limits.maxFieldChars)
    if (action === undefined) return undefined
    actions.push(action)
  }
  return actions
}

function compileAction(row: RowDraft, max: number): CompiledAction | undefined {
  const fields = row.fields
  switch (row.kind) {
    case 'set-property':
      return compileSet(fields, max)
    case 'move':
      return compileMove(fields, max)
    case 'create-record':
      return compileCreate(fields, max)
    case 'assign':
      return compileAssign(fields, max)
    case 'notify':
      return compileNotify(fields, max)
    case 'ask-resident':
      return compileAsk(fields, max)
    case 'mcp-call':
      return compileMcp(fields, max)
    case 'http':
      return compileHttp(fields, max)
    case 'a2a-call':
      return compileA2a(fields, max)
    default:
      return undefined
  }
}

function compileSet(fields: Readonly<Record<string, string>>, max: number): CompiledAction | undefined {
  const propertyId = requiredName(fields.propertyId, max)
  const value = bounded(fields.value ?? '', max)
  if (propertyId === undefined || value === undefined) return undefined
  return { kind: 'set-property', propertyId, value }
}

function compileMove(fields: Readonly<Record<string, string>>, max: number): CompiledAction | undefined {
  const parent = optionalName(fields.parentId, max)
  if (!parent.ok) return undefined
  return { kind: 'move', parentId: parent.value ?? null }
}

function compileCreate(fields: Readonly<Record<string, string>>, max: number): CompiledAction | undefined {
  const title = requiredName(fields.title, max)
  const parent = optionalName(fields.parentId, max)
  const recordKind = recordKindOf(fields.recordKind ?? '')
  if (title === undefined || !parent.ok || recordKind === undefined) return undefined
  return { kind: 'create-record', title, recordKind, ...(parent.value === undefined ? {} : { parentId: parent.value }) }
}

function compileAssign(fields: Readonly<Record<string, string>>, max: number): CompiledAction | undefined {
  const agent = optionalName(fields.agentId, max)
  if (!agent.ok) return undefined
  return { kind: 'assign', agentId: agent.value ?? null }
}

function compileNotify(fields: Readonly<Record<string, string>>, max: number): CompiledAction | undefined {
  const to = nameList(fields.to ?? '', max, 100)
  const text = requiredText(fields.text, max)
  if (to === undefined || text === undefined) return undefined
  return { kind: 'notify', to, text }
}

function compileAsk(fields: Readonly<Record<string, string>>, max: number): CompiledAction | undefined {
  const resident = requiredName(fields.resident, max)
  const instruction = requiredText(fields.instruction, max)
  const autonomyCap = autonomy(fields.autonomyCap ?? '')
  const budgetCap = finite(fields.budgetCap ?? '')
  if (resident === undefined || instruction === undefined || autonomyCap === undefined || budgetCap === undefined) {
    return undefined
  }
  return { kind: 'ask-resident', resident, instruction, autonomyCap, budgetCap }
}

function compileMcp(fields: Readonly<Record<string, string>>, max: number): CompiledAction | undefined {
  const server = requiredName(fields.server, max)
  const tool = requiredName(fields.tool, max)
  const args = jsonRecord(fields.args ?? '', max)
  if (server === undefined || tool === undefined || args === undefined) return undefined
  return { kind: 'mcp-call', server, tool, args }
}

function compileHttp(fields: Readonly<Record<string, string>>, max: number): CompiledAction | undefined {
  const method = httpMethod(fields.method ?? '')
  const url = requiredText(fields.url, Math.min(max, 2000))
  const body = optionalText(fields.body, max)
  if (method === undefined || url === undefined || !body.ok) return undefined
  return { kind: 'http', method, url, ...(body.value === undefined ? {} : { body: body.value }) }
}

function compileA2a(fields: Readonly<Record<string, string>>, max: number): CompiledAction | undefined {
  const peer = requiredName(fields.peer, max)
  const text = requiredText(fields.text, max)
  const actor = requiredName(fields.actor, max)
  const taskId = optionalName(fields.taskId, max)
  const contextId = optionalName(fields.contextId, max)
  if (peer === undefined || text === undefined || actor === undefined || !taskId.ok || !contextId.ok) return undefined
  return {
    kind: 'a2a-call', peer, text, actor,
    ...(taskId.value === undefined ? {} : { taskId: taskId.value }),
    ...(contextId.value === undefined ? {} : { contextId: contextId.value }),
  }
}

function propertyValue(
  op: string, raw: string, numeric: string | undefined, max: number,
): { readonly ok: true; readonly value?: string | number } | { readonly ok: false } {
  if (op === 'empty' || op === 'not-empty') return { ok: true }
  if (op === 'gt' || op === 'gte' || op === 'lt' || op === 'lte') {
    const value = finite(raw)
    return value === undefined ? { ok: false } : { ok: true, value }
  }
  if (raw.length > max) return { ok: false }
  const number = (op === 'eq' || op === 'neq') && numeric === NUMBER_VALUE ? jsNumber(raw) : undefined
  return { ok: true, value: number ?? raw }
}

/**
 * Read an mcp-call argument object, including values JSON text cannot express.
 * @param value - a parsed JSON value or a hostile object.
 * @returns the object, or undefined when a value is not JSON.
 */
export function argumentRecord(value: unknown): { readonly [key: string]: DraftJson } | undefined {
  return jsonObject(value)
}

function jsonRecord(text: string, max: number): { readonly [key: string]: DraftJson } | undefined {
  if (text.length > max) return undefined
  if (text.trim() === '') return {}
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch (error: unknown) {
    if (error instanceof SyntaxError) return undefined
    throw error
  }
  return argumentRecord(parsed)
}

function jsonObject(value: unknown): { readonly [key: string]: DraftJson } | undefined {
  if (!isRecord(value)) return undefined
  const out: { [key: string]: DraftJson } = {}
  for (const [key, item] of Object.entries(value)) {
    const next = jsonValue(item)
    if (next === undefined) return undefined
    out[key] = next
  }
  return out
}

function jsonValue(value: unknown): DraftJson | undefined {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined
  if (Array.isArray(value)) {
    const items: DraftJson[] = []
    for (const item of value) {
      const next = jsonValue(item)
      if (next === undefined) return undefined
      items.push(next)
    }
    return items
  }
  return typeof value === 'object' ? jsonObject(value) : undefined
}

function requiredName(text: string | undefined, max: number): string | undefined {
  if (text === undefined || text.trim() === '' || text.length > Math.min(max, NAME_MAX)) return undefined
  return text
}

function requiredText(text: string | undefined, max: number): string | undefined {
  if (text === undefined || text.trim() === '' || text.length > max) return undefined
  return text
}

function bounded(text: string, max: number): string | undefined {
  return text.length > max ? undefined : text
}

function optionalName(text: string | undefined, max: number): { readonly ok: true; readonly value?: string } | { readonly ok: false } {
  if (text === undefined || text.trim() === '') return { ok: true }
  if (text.length > Math.min(max, NAME_MAX)) return { ok: false }
  return { ok: true, value: text }
}

function optionalText(text: string | undefined, max: number): { readonly ok: true; readonly value?: string } | { readonly ok: false } {
  if (text === undefined || text === '') return { ok: true }
  if (text.length > max) return { ok: false }
  return { ok: true, value: text }
}

function nameList(text: string, max: number, limit: number): readonly string[] | undefined {
  if (text.length > max) return undefined
  const parts = text.split(',').map(part => part.trim()).filter(part => part !== '')
  if (parts.length === 0 || parts.length > limit || parts.some(part => part.length > NAME_MAX)) return undefined
  return parts
}

function dayList(text: string): readonly number[] | undefined {
  const parts = text.split(',').map(part => part.trim()).filter(part => part !== '')
  if (parts.length === 0 || parts.length > 7) return undefined
  const days: number[] = []
  for (const part of parts) {
    const day = integer(part, 0, 6)
    if (day === undefined || days.includes(day)) return undefined
    days.push(day)
  }
  return days
}

function integer(text: string | undefined, min: number, max: number): number | undefined {
  if (text === undefined || !/^-?\d+$/.test(text)) return undefined
  const value = Number(text)
  if (!Number.isSafeInteger(value) || value < min || value > max) return undefined
  return value
}

/** Parse the text `String(number)` writes, including exponent form, or any other finite JS number text. */
function jsNumber(text: string): number | undefined {
  if (text.trim() === '') return undefined
  const value = Number(text)
  return Number.isFinite(value) ? value : undefined
}

function finite(text: string): number | undefined {
  if (!/^-?\d+(\.\d+)?$/.test(text)) return undefined
  return Number(text)
}

function propertyOp(op: string): 'eq' | 'neq' | 'contains' | 'gt' | 'gte' | 'lt' | 'lte' | 'empty' | 'not-empty' | undefined {
  if (op === 'eq' || op === 'neq' || op === 'contains' || op === 'gt' || op === 'gte' || op === 'lt' || op === 'lte'
    || op === 'empty' || op === 'not-empty') return op
  return undefined
}

function memberField(field: string): 'assignee' | 'actor' | 'creator' | undefined {
  if (field === 'assignee' || field === 'actor' || field === 'creator') return field
  return undefined
}

function rows(value: unknown): readonly RowDraft[] | undefined {
  if (!Array.isArray(value)) return undefined
  const out: RowDraft[] = []
  for (const item of value) {
    if (!isRecord(item) || typeof item.kind !== 'string') return undefined
    const fields = stringRecord(item.fields)
    if (fields === undefined) return undefined
    out.push({ kind: item.kind, fields })
  }
  return out
}

function stringRecord(value: unknown): Record<string, string> | undefined {
  if (!isRecord(value)) return undefined
  const out: Record<string, string> = {}
  for (const [key, item] of Object.entries(value)) {
    if (typeof item !== 'string') return undefined
    out[key] = item
  }
  return out
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

function labelMode(mode: string): 'any' | 'all' | 'none' | undefined {
  if (mode === 'any' || mode === 'all' || mode === 'none') return mode
  return undefined
}

function recordKindOf(kind: string): 'content' | 'task' | undefined {
  if (!knownKind(RECORD_KINDS, kind)) return undefined
  return kind === 'task' ? 'task' : 'content'
}

function autonomy(cap: string): 0 | 1 | 2 | 3 | 4 | undefined {
  switch (cap) {
    case '0': return 0
    case '1': return 1
    case '2': return 2
    case '3': return 3
    case '4': return 4
    default: return undefined
  }
}

function httpMethod(method: string): 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | undefined {
  if (method === 'GET' || method === 'POST' || method === 'PUT' || method === 'PATCH' || method === 'DELETE') {
    return method
  }
  return undefined
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
