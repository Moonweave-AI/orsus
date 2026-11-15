/** Turn a compiled draft into engine values. Resident ids are branded here and nowhere in the browser. */

import type {
  AutomationAction, AutomationCondition, AutomationTrigger,
} from '@moonweaveai/dsh-experimental-automations/types'
import type { ResidentId } from '@moonweaveai/dsh-experimental-resident/types'
import type { CompiledAction, CompiledGroup, CompiledTrigger } from './types.ts'

/**
 * Brand a resident id for the engine. The brand is compile-time only.
 * @param value - resident id from the draft.
 * @returns the branded id.
 */
function resident(value: string): ResidentId {
  return value as ResidentId
}

/**
 * Pass a compiled trigger through. Its fields already match the engine.
 * @param trigger - compiled trigger.
 * @returns the engine trigger.
 */
export function engineTrigger(trigger: CompiledTrigger): AutomationTrigger {
  return trigger
}

/**
 * Pass a compiled flat group through.
 * @param group - compiled conditions.
 * @returns the engine condition.
 */
export function engineCondition(group: CompiledGroup): AutomationCondition {
  return group
}

/**
 * Brand resident ids on ask-resident and a2a-call. Other actions already match the engine.
 * @param action - compiled action.
 * @returns the engine action.
 */
export function engineAction(action: CompiledAction): AutomationAction {
  switch (action.kind) {
    case 'ask-resident':
      return { ...action, resident: resident(action.resident) }
    case 'a2a-call':
      return { ...action, actor: resident(action.actor) }
    case 'set-property':
    case 'move':
    case 'create-record':
    case 'assign':
    case 'notify':
    case 'mcp-call':
    case 'http':
      return action
  }
}
