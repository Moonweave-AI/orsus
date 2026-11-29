/** Project a stored rule into the flat draft the page edits. Nested conditions stay locked. */

import type {
  AutomationAction, AutomationCondition, AutomationRuleView, AutomationTrigger,
} from '@moonweaveai/dsh-experimental-automations/types'
import { NUMBER_VALUE } from './vocabulary.ts'
import type { EditorDraft, RowDraft } from './types.ts'

/**
 * Build the form for a stored rule. `approveExternal` starts false so a reload does not approve external actions.
 * @param rule - stored or adapted rule.
 * @returns the draft. `conditionsLocked` is true when the tree is not a flat group of leaves.
 */
export function draftFromRule(rule: AutomationRuleView): EditorDraft {
  const flat = flatten(rule.conditions)
  return {
    name: rule.name,
    scopePage: rule.scopePage,
    ...(rule.binding === undefined ? {} : { binding: { kind: rule.binding.kind, id: rule.binding.id } }),
    enabled: rule.enabled,
    approveExternal: false,
    triggerKind: rule.trigger.kind,
    triggerFields: triggerFields(rule.trigger),
    combiner: flat === undefined ? 'all' : flat.combiner,
    conditions: flat === undefined ? [] : flat.rows,
    actions: rule.actions.map(actionRow),
    conditionsLocked: flat === undefined,
    ...(rule.overlap === undefined ? {} : { overlap: rule.overlap }),
  }
}

function flatten(condition: AutomationCondition): { readonly combiner: 'all' | 'any'; readonly rows: readonly RowDraft[] } | undefined {
  if (condition.kind === 'all' || condition.kind === 'any') {
    const rows: RowDraft[] = []
    for (const item of condition.of) {
      if (item.kind === 'all' || item.kind === 'any') return undefined
      rows.push(leafRow(item))
    }
    return { combiner: condition.kind, rows }
  }
  return { combiner: 'all', rows: [leafRow(condition)] }
}

function leafRow(condition: Exclude<AutomationCondition, { readonly kind: 'all' | 'any' }>): RowDraft {
  switch (condition.kind) {
    case 'property':
      return {
        kind: 'property',
        fields: {
          propertyId: condition.propertyId, op: condition.op,
          ...(condition.value === undefined ? {} : { value: String(condition.value) }),
          ...(typeof condition.value === 'number' ? { valueType: NUMBER_VALUE } : {}),
        },
      }
    case 'member':
      return { kind: 'member', fields: { field: condition.field, members: condition.in.join(',') } }
    case 'label':
      return { kind: 'label', fields: { mode: condition.mode, labels: condition.labels.join(',') } }
    case 'time-window':
      return {
        kind: 'time-window',
        fields: {
          days: condition.days.join(','),
          fromMinute: String(condition.fromMinute),
          toMinute: String(condition.toMinute),
          utcOffsetMinutes: String(condition.utcOffsetMinutes),
        },
      }
  }
}

function triggerFields(trigger: AutomationTrigger): Readonly<Record<string, string>> {
  switch (trigger.kind) {
    case 'record.created':
    case 'comment.created':
    case 'mention':
      return {}
    case 'record.status.changed':
      return {
        ...(trigger.from === undefined ? {} : { from: trigger.from }),
        ...(trigger.to === undefined ? {} : { to: trigger.to }),
      }
    case 'record.property.changed':
    case 'record.button':
      return { propertyId: trigger.propertyId }
    case 'record.due':
      return { leadMinutes: String(trigger.leadMinutes) }
    case 'chat.message':
      return trigger.channel === undefined ? {} : { channel: trigger.channel }
    case 'form.submitted':
      return trigger.formPageId === undefined ? {} : { formPageId: trigger.formPageId }
    case 'signal':
      return trigger.entity === undefined ? {} : { entity: trigger.entity }
    case 'webhook':
      return { hook: trigger.hook }
    case 'schedule':
      return scheduleFields(trigger)
  }
}

function scheduleFields(trigger: Extract<AutomationTrigger, { readonly kind: 'schedule' }>): Record<string, string> {
  if ('everyMinutes' in trigger) return { mode: 'interval', everyMinutes: String(trigger.everyMinutes) }
  const utcOffsetMinutes = String(trigger.utcOffsetMinutes)
  if ('cron' in trigger) return { mode: 'cron', cron: trigger.cron, utcOffsetMinutes }
  const { days, minute } = trigger.weekly
  const clock = `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`
  return { mode: 'weekly', days: days.join(','), time: clock, utcOffsetMinutes }
}

function actionRow(action: AutomationAction): RowDraft {
  switch (action.kind) {
    case 'set-property':
      return { kind: action.kind, fields: { propertyId: action.propertyId, value: action.value } }
    case 'move':
      return { kind: action.kind, fields: { parentId: action.parentId ?? '' } }
    case 'create-record':
      return {
        kind: action.kind,
        fields: {
          title: action.title, recordKind: action.recordKind,
          ...(action.parentId === undefined ? {} : { parentId: action.parentId }),
        },
      }
    case 'assign':
      return { kind: action.kind, fields: { agentId: action.agentId ?? '' } }
    case 'notify':
      return { kind: action.kind, fields: { to: action.to.join(','), text: action.text } }
    case 'ask-resident':
      return {
        kind: action.kind,
        fields: {
          resident: action.resident, instruction: action.instruction,
          autonomyCap: String(action.autonomyCap), budgetCap: String(action.budgetCap),
        },
      }
    case 'mcp-call':
      return { kind: action.kind, fields: { server: action.server, tool: action.tool, args: JSON.stringify(action.args) } }
    case 'http':
      return {
        kind: action.kind,
        fields: { method: action.method, url: action.url, ...(action.body === undefined ? {} : { body: action.body }) },
      }
    case 'a2a-call':
      return {
        kind: action.kind,
        fields: {
          peer: action.peer, text: action.text, actor: action.actor,
          ...(action.taskId === undefined ? {} : { taskId: action.taskId }),
          ...(action.contextId === undefined ? {} : { contextId: action.contextId }),
        },
      }
  }
}
