/** Build a sample event whose fields can satisfy the engine's trigger match. This does not call the engine. */

import type { AutomationEvent, AutomationTrigger, PrincipalId } from '@moonweaveai/dsh-experimental-automations/types'

/**
 * Build the dry-run event for one stored trigger and one sample record.
 * @param ruleId - stored rule id. A schedule event names it.
 * @param trigger - the stored trigger.
 * @param pageId - sample record page.
 * @param actor - the rule's authorizer.
 * @param at - epoch milliseconds.
 * @returns an event with trust `verified`. The id is capped at 500 characters.
 */
export function sampleEvent(
  ruleId: string, trigger: AutomationTrigger, pageId: string, actor: PrincipalId, at: number,
): AutomationEvent {
  const id = `dry-run:${ruleId}:${pageId}`.slice(0, 500)
  const base = { id, pageId, actor, at, trust: 'verified' as const }
  switch (trigger.kind) {
    case 'record.created':
    case 'comment.created':
    case 'mention':
      return { ...base, kind: trigger.kind, data: {} }
    case 'record.status.changed':
      return {
        ...base, kind: trigger.kind, data: {
          ...(trigger.from === undefined ? {} : { from: trigger.from }),
          ...(trigger.to === undefined ? {} : { to: trigger.to }),
        },
      }
    case 'record.property.changed':
    case 'record.button':
      return { ...base, kind: trigger.kind, data: { propertyId: trigger.propertyId } }
    case 'record.due':
      return { ...base, kind: trigger.kind, data: { leadMinutes: trigger.leadMinutes } }
    case 'chat.message':
      return { ...base, kind: trigger.kind, data: trigger.channel === undefined ? {} : { channel: trigger.channel } }
    case 'form.submitted':
      return {
        ...base, kind: trigger.kind, data: trigger.formPageId === undefined ? {} : { formPageId: trigger.formPageId },
      }
    case 'signal':
      return { ...base, kind: trigger.kind, data: trigger.entity === undefined ? {} : { entity: trigger.entity } }
    case 'webhook':
      return { ...base, kind: trigger.kind, data: { hook: trigger.hook } }
    case 'schedule':
      return { ...base, kind: trigger.kind, data: { rule: ruleId } }
  }
}
