/**
 * Rule templates for the two shapes the Automations page and the Projects page create: an owner agent that works
 * on a schedule, and a recurring task. Both build ordinary {@link NewAutomationRule} values, so the service
 * validates, authorizes, and stores them like any other rule.
 * @module @moonweaveai/cantilune-experimental-automations/templates
 */

import type { ScheduleTiming } from './next-fire.ts'
import type {
  AutonomyLevel, AutomationAction, AutomationRule, NewAutomationRule, OverlapPolicy, PrincipalId, ResidentId,
} from './types.ts'

/** Fields of a rule that asks an owner agent to work on a schedule. */
export interface OwnerRuleSpec {
  /** Project page the rule works in; becomes the rule's `scopePage`. */
  readonly project: string
  /** Member who authorizes the rule and holds its approvals. */
  readonly authorizer: PrincipalId
  readonly name: string
  /** The owner agent the run asks. */
  readonly owner: ResidentId
  /** What the agent receives on every run. */
  readonly instruction: string
  /** Highest autonomy level the run may use; the owner's own ceiling still applies. */
  readonly autonomyCap: AutonomyLevel
  /** Most spend the run may use. */
  readonly budgetCap: number
  readonly timing: ScheduleTiming
  readonly overlap?: OverlapPolicy | undefined
  readonly enabled?: boolean | undefined
}

/**
 * Build a rule whose single action asks the owner agent.
 * @param spec - project, owner, instruction, caps, and timing.
 * @returns the rule fields to pass to `create`.
 */
export function ownerAgentRule(spec: OwnerRuleSpec): NewAutomationRule {
  const action: AutomationAction = {
    kind: 'ask-resident', resident: spec.owner, instruction: spec.instruction, autonomyCap: spec.autonomyCap, budgetCap: spec.budgetCap,
  }
  return {
    scopePage: spec.project, authorizer: spec.authorizer, name: spec.name, trigger: { kind: 'schedule', ...spec.timing }, actions: [action],
    ...(spec.overlap === undefined ? {} : { overlap: spec.overlap }),
    ...(spec.enabled === undefined ? {} : { enabled: spec.enabled }),
  }
}

/** Fields of a recurring task. */
export interface RecurringTaskSpec {
  /** Project page whose Space receives the tasks. */
  readonly project: string
  readonly authorizer: PrincipalId
  /** Rule name shown in Customize. */
  readonly name: string
  /** Title of each created task. */
  readonly title: string
  /** Page the tasks are created under; defaults to the project page. */
  readonly parentId?: string | undefined
  readonly timing: ScheduleTiming
  readonly enabled?: boolean | undefined
}

/**
 * Build a rule that creates one task per occurrence. `skip` keeps a slow run from stacking duplicates.
 * @param spec - project, title, and timing.
 * @returns the rule fields to pass to `create`.
 */
export function recurringTaskRule(spec: RecurringTaskSpec): NewAutomationRule {
  return {
    scopePage: spec.project, authorizer: spec.authorizer, name: spec.name, trigger: { kind: 'schedule', ...spec.timing },
    actions: [{ kind: 'create-record', title: spec.title, recordKind: 'task', ...(spec.parentId === undefined ? {} : { parentId: spec.parentId }) }],
    overlap: 'skip',
    ...(spec.enabled === undefined ? {} : { enabled: spec.enabled }),
  }
}

/**
 * Whether a rule is a recurring task: a schedule trigger whose actions create a task.
 * @param rule - any rule.
 * @returns true when the rule is the shape {@link recurringTaskRule} builds.
 */
export function isRecurringTask(rule: Pick<AutomationRule, 'trigger' | 'actions'>): boolean {
  return rule.trigger.kind === 'schedule' && rule.actions.some(action => action.kind === 'create-record' && action.recordKind === 'task')
}
