/**
 * Condition evaluation and trigger matching. Both are pure: they read a record snapshot and an event.
 * A test that needs data it does not have fails.
 * @module @moonweaveai/orsus-experimental-automations/conditions
 */

import { assertNever } from '@moonweaveai/orsus-util-values'
import { REPLY_DRAFT_CHANNEL } from './types.ts'
import type { AutomationCondition, AutomationEvent, AutomationTrigger, RecordSnapshot } from './types.ts'

const MINUTE_MS = 60_000

/** Facts a condition reads. */
export interface ConditionInput {
  /** The event's record, absent for events without one. */
  readonly record?: RecordSnapshot | undefined
  readonly event: AutomationEvent
  /** Epoch milliseconds used by time windows. */
  readonly now: number
}

const SYSTEM_FIELDS: Readonly<Record<string, (record: RecordSnapshot) => string>> = {
  $status: record => record.status ?? '',
  $assignee: record => record.assignee ?? '',
  $title: record => record.title,
}

function propertyText(record: RecordSnapshot, propertyId: string): string {
  return SYSTEM_FIELDS[propertyId]?.(record) ?? record.properties[propertyId] ?? ''
}

function compare(text: string, op: 'gt' | 'gte' | 'lt' | 'lte', value: number): boolean {
  const left = text.trim() === '' ? Number.NaN : Number(text)
  if (!Number.isFinite(left)) return false
  if (op === 'gt') return left > value
  if (op === 'gte') return left >= value
  if (op === 'lt') return left < value
  return left <= value
}

function inWindow(condition: Extract<AutomationCondition, { kind: 'time-window' }>, now: number): boolean {
  const local = new Date(now + condition.utcOffsetMinutes * MINUTE_MS)
  const minute = local.getUTCHours() * 60 + local.getUTCMinutes()
  const day = local.getUTCDay()
  const { fromMinute, toMinute, days } = condition
  if (fromMinute < toMinute) return days.includes(day) && minute >= fromMinute && minute < toMinute
  if (minute >= fromMinute) return days.includes(day)
  return minute < toMinute && days.includes((day + 6) % 7)
}

/**
 * Evaluate a condition tree.
 * @param condition - the tree.
 * @param input - record, event, and clock reading.
 * @returns whether the tree passes. An empty `all` passes and an empty `any` fails.
 */
export function evaluateCondition(condition: AutomationCondition, input: ConditionInput): boolean {
  switch (condition.kind) {
    case 'all':
      return condition.of.every(child => evaluateCondition(child, input))
    case 'any':
      return condition.of.some(child => evaluateCondition(child, input))
    case 'event': {
      const raw = input.event.data[condition.field]
      if (raw === undefined) return false
      const text = String(raw)
      const same = text === String(condition.value) || (typeof condition.value === 'number' && text.trim() !== '' && Number(text) === condition.value)
      if (condition.op === 'equals') return same
      if (condition.op === 'not-equals') return !same
      if (condition.op === 'contains') return text.includes(String(condition.value))
      return compare(text, condition.op === 'greater' ? 'gt' : 'lt', Number(condition.value))
    }
    case 'property': {
      if (input.record === undefined) return false
      const text = propertyText(input.record, condition.propertyId)
      switch (condition.op) {
        case 'empty': return text.trim() === ''
        case 'not-empty': return text.trim() !== ''
        case 'eq': return String(condition.value) === text || (typeof condition.value === 'number' && Number(text) === condition.value)
        case 'neq': return !(String(condition.value) === text || (typeof condition.value === 'number' && Number(text) === condition.value))
        case 'contains': return text.includes(String(condition.value))
        default: return typeof condition.value === 'number' && compare(text, condition.op, condition.value)
      }
    }
    case 'member': {
      const member = condition.field === 'actor'
        ? input.event.actor
        : condition.field === 'assignee' ? input.record?.assignee : input.record?.creator
      return member !== undefined && member !== null && condition.in.includes(member)
    }
    case 'label': {
      if (input.record === undefined) return false
      const labels = input.record.labels
      if (condition.mode === 'any') return condition.labels.some(label => labels.includes(label))
      if (condition.mode === 'all') return condition.labels.every(label => labels.includes(label))
      return !condition.labels.some(label => labels.includes(label))
    }
    case 'time-window':
      return inWindow(condition, input.now)
    default:
      return assertNever(condition, 'automation condition')
  }
}


/**
 * Whether an event matches a trigger's kind and parameters. Scope is checked separately.
 * @param trigger - the rule's trigger.
 * @param event - the occurrence.
 * @param ruleId - id of the rule, which a `schedule` event must name.
 * @returns true when the event starts the rule.
 */
export function triggerMatches(trigger: AutomationTrigger, event: AutomationEvent, ruleId: string): boolean {
  if (trigger.kind !== event.kind) return false
  switch (trigger.kind) {
    case 'record.status.changed':
      return (trigger.from === undefined || event.data.from === trigger.from) && (trigger.to === undefined || event.data.to === trigger.to)
    case 'record.property.changed':
    case 'record.button':
      return event.data.propertyId === trigger.propertyId
    case 'record.due':
      return event.data.leadMinutes === trigger.leadMinutes
    case 'chat.message':
      if (trigger.channel?.startsWith(REPLY_DRAFT_CHANNEL) === true) {
        const group = trigger.channel.slice(REPLY_DRAFT_CHANNEL.length)
        const message = event.data['messageId']
        return group.trim() !== '' && event.trust === 'internal' && event.data['source'] === 'orsus'
          && event.data['group'] === group && typeof message === 'string' && message.trim() !== ''
          && event.id === `message:${message}`
      }
      return trigger.channel === undefined || event.data.channel === trigger.channel
    case 'form.submitted':
      return trigger.formPageId === undefined || event.data.formPageId === trigger.formPageId
    case 'signal':
      return trigger.entity === undefined || event.data.entity === trigger.entity
    case 'webhook':
      return event.data.hook === trigger.hook
    case 'schedule':
      return event.data.rule === ruleId
    case 'integration':
      return event.data.connection === trigger.connection && event.data.trigger === trigger.trigger
    case 'record.created':
    case 'comment.created':
    case 'mention':
      return true
    default:
      return assertNever(trigger, 'automation trigger')
  }
}
