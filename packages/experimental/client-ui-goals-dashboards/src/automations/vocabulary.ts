/** Trigger, condition, and action kinds the editor offers. Kept aligned with the engine by a contract test. */

import type { AutomationsKey } from './locales.ts'

/** Trigger kinds a rule can be saved with, in the engine's order. */
export const TRIGGER_KINDS = [
  'record.created', 'record.status.changed', 'record.property.changed', 'record.due', 'record.button',
  'comment.created', 'mention', 'chat.message', 'form.submitted', 'webhook', 'schedule',
] as const

/** Engine trigger kind that nothing emits. Stored rules show it; the editor cannot save it. */
export const RETIRED_TRIGGER_KIND = 'signal'

/** Action kinds, in the engine's order. */
export const ACTION_KINDS = [
  'set-property', 'move', 'create-record', 'assign', 'notify', 'ask-resident', 'mcp-call', 'http', 'a2a-call',
] as const

/** Condition leaf kinds. */
export const CONDITION_KINDS = ['property', 'member', 'label', 'time-window'] as const

/** Property comparison operators. */
export const PROPERTY_OPS = ['eq', 'neq', 'contains', 'gt', 'gte', 'lt', 'lte', 'empty', 'not-empty'] as const

/** Member condition fields. */
export const MEMBER_FIELDS = ['assignee', 'actor', 'creator'] as const

/** Label modes. */
export const LABEL_MODES = ['any', 'all', 'none'] as const

/** HTTP methods. */
export const HTTP_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const

/** Record kinds a create action can write. */
export const RECORD_KINDS = ['content', 'task'] as const

/** Autonomy caps an ask-resident action can set. */
export const AUTONOMY_CAPS = ['0', '1', '2', '3', '4'] as const

/** Timing modes of a schedule trigger. */
export const SCHEDULE_MODES = ['interval', 'weekly', 'cron'] as const

/** Overlap policies a rule can set. */
export const OVERLAP_POLICIES = ['allow', 'skip', 'queue', 'cancel'] as const

/**
 * Value of a property row's `valueType` field that keeps a stored numeric `eq` or `neq` value a number on save.
 * The field is hidden from the form and dropped when the user types a value that is not a canonical number.
 */
export const NUMBER_VALUE = 'number'

/** One text field or a select with a closed set of choices. */
export type FieldSpec =
  | { readonly key: string; readonly label: AutomationsKey; readonly input: 'text' }
  | {
    readonly key: string
    readonly label: AutomationsKey
    readonly input: 'select'
    readonly options: readonly { readonly id: string; readonly label: AutomationsKey }[]
  }

const text = (key: string, label: AutomationsKey): FieldSpec => ({ key, label, input: 'text' })

const select = (
  key: string, label: AutomationsKey, options: readonly { readonly id: string; readonly label: AutomationsKey }[],
): FieldSpec => ({ key, label, input: 'select', options })

const opOptions = PROPERTY_OPS.map(id => ({ id, label: `op.${id}` as AutomationsKey }))
const memberOptions = MEMBER_FIELDS.map(id => ({ id, label: `member.${id}` as AutomationsKey }))
const modeOptions = LABEL_MODES.map(id => ({ id, label: `mode.${id}` as AutomationsKey }))
const methodOptions = HTTP_METHODS.map(id => ({ id, label: `method.${id}` as AutomationsKey }))
const recordOptions = RECORD_KINDS.map(id => ({ id, label: `record.${id}` as AutomationsKey }))
const autonomyOptions = AUTONOMY_CAPS.map(id => ({ id, label: `autonomy.${id}` as AutomationsKey }))

/** Fields a trigger kind shows. Kinds absent here show nothing. */
export const TRIGGER_FIELDS: Readonly<Record<string, readonly FieldSpec[]>> = {
  'record.status.changed': [text('from', 'field.from'), text('to', 'field.to')],
  'record.property.changed': [text('propertyId', 'field.propertyId')],
  'record.due': [text('leadMinutes', 'field.leadMinutes')],
  'record.button': [text('propertyId', 'field.propertyId')],
  'chat.message': [text('channel', 'field.channel')],
  'form.submitted': [text('formPageId', 'field.formPageId')],
  signal: [text('entity', 'field.entity')],
  webhook: [text('hook', 'field.hook')],
  schedule: [
    select('mode', 'field.scheduleMode', SCHEDULE_MODES.map(id => ({ id, label: `schedule.${id}` as AutomationsKey }))),
    text('everyMinutes', 'field.everyMinutes'), text('days', 'field.days'), text('time', 'field.time'),
    text('cron', 'field.cron'), text('utcOffsetMinutes', 'field.utcOffsetMinutes'),
  ],
}

/**
 * The trigger fields to show for the current draft. A schedule shows only the fields of its timing mode.
 * @param kind - trigger kind.
 * @param fields - current trigger field values.
 * @returns the specs to render, in order.
 */
export function triggerSpecs(kind: string, fields: Readonly<Record<string, string>>): readonly FieldSpec[] {
  const specs = fieldsFor(TRIGGER_FIELDS, kind)
  if (kind !== 'schedule') return specs
  const mode = fields.mode ?? 'interval'
  const shown: Readonly<Record<string, readonly string[]>> = {
    interval: ['mode', 'everyMinutes'],
    weekly: ['mode', 'days', 'time', 'utcOffsetMinutes'],
    cron: ['mode', 'cron', 'utcOffsetMinutes'],
  }
  return specs.filter(spec => shown[mode]?.includes(spec.key) ?? spec.key === 'mode')
}

/** Fields a condition kind edits. */
export const CONDITION_FIELDS: Readonly<Record<string, readonly FieldSpec[]>> = {
  property: [
    text('propertyId', 'field.propertyId'),
    select('op', 'field.op', opOptions),
    text('value', 'field.value'),
  ],
  member: [select('field', 'field.memberField', memberOptions), text('members', 'field.members')],
  label: [select('mode', 'field.mode', modeOptions), text('labels', 'field.labels')],
  'time-window': [
    text('days', 'field.days'), text('fromMinute', 'field.fromMinute'),
    text('toMinute', 'field.toMinute'), text('utcOffsetMinutes', 'field.utcOffsetMinutes'),
  ],
}

/** Fields an action kind edits. */
export const ACTION_FIELDS: Readonly<Record<string, readonly FieldSpec[]>> = {
  'set-property': [text('propertyId', 'field.propertyId'), text('value', 'field.value')],
  move: [text('parentId', 'field.parentId')],
  'create-record': [
    text('title', 'field.title'), select('recordKind', 'field.recordKind', recordOptions), text('parentId', 'field.parentId'),
  ],
  assign: [text('agentId', 'field.agentId')],
  notify: [text('to', 'field.to'), text('text', 'field.text')],
  'ask-resident': [
    text('resident', 'field.resident'), text('instruction', 'field.instruction'),
    select('autonomyCap', 'field.autonomyCap', autonomyOptions), text('budgetCap', 'field.budgetCap'),
  ],
  'mcp-call': [text('server', 'field.server'), text('tool', 'field.tool'), text('args', 'field.args')],
  http: [
    select('method', 'field.method', methodOptions), text('url', 'field.url'), text('body', 'field.body'),
  ],
  'a2a-call': [
    text('peer', 'field.peer'), text('text', 'field.text'), text('actor', 'field.actor'),
    text('taskId', 'field.taskId'), text('contextId', 'field.contextId'),
  ],
}

/**
 * Field specs for a kind, or an empty list when the kind edits nothing.
 * @param table - specs keyed by kind.
 * @param kind - selected kind.
 * @returns the specs, or an empty list.
 */
export function fieldsFor(table: Readonly<Record<string, readonly FieldSpec[]>>, kind: string): readonly FieldSpec[] {
  return table[kind] ?? []
}

/**
 * Whether a kind is one of a closed list.
 * @param kinds - allowed kinds.
 * @param kind - candidate.
 * @returns true when the candidate is listed.
 */
export function knownKind(kinds: readonly string[], kind: string): boolean {
  return kinds.includes(kind)
}
