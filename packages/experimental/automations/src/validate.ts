/**
 * Rule validation against the configured limits, and the digest that binds an approval to external actions.
 * @module @moonweaveai/orsus-experimental-automations/validate
 */

import { createHash } from 'node:crypto'
import { assertNever } from '@moonweaveai/orsus-util-values'
import { AutomationInvalid } from './errors.ts'
import { actionSchema, conditionSchema, triggerSchema } from './schema.ts'
import { automationMessage } from './locales.ts'
import { EXTERNAL_ACTION_KINDS, REPLY_DRAFT_CHANNEL } from './types.ts'
import type { AutomationAction, AutomationCondition, AutomationTrigger, ExternalAction } from './types.ts'

/** Limits a rule must satisfy. They come from the plugin Config. */
export interface RuleLimits {
  /** Most actions in one rule. */
  readonly maxActions: number
  /** Most condition nodes in one rule, counting groups. */
  readonly maxConditionNodes: number
  /** Most nested condition groups. */
  readonly maxConditionDepth: number
  /** Most characters of one free-text field. */
  readonly maxTextChars: number
  /** Most characters of the serialized `mcp-call` arguments. */
  readonly maxArgsChars: number
}

/** The rule fields that carry limits. */
export interface RuleBody {
  readonly name: string
  readonly trigger: AutomationTrigger
  readonly conditions: AutomationCondition
  readonly actions: readonly AutomationAction[]
}

function issues(error: { readonly issues: readonly { readonly path: readonly PropertyKey[]; readonly message: string }[] }): string {
  return error.issues.map(issue => `${issue.path.map(String).join('.') || 'value'}: ${issue.message}`).join('; ')
}

function checkConditions(condition: AutomationCondition, limits: RuleLimits, depth: number, count: { n: number }): void {
  count.n += 1
  if (count.n > limits.maxConditionNodes) {
    throw new AutomationInvalid(`conditions hold more than ${String(limits.maxConditionNodes)} nodes`)
  }
  if (condition.kind === 'time-window' && condition.fromMinute === condition.toMinute) {
    throw new AutomationInvalid('a time window needs different start and end minutes')
  }
  if (condition.kind === 'property' && condition.op !== 'empty' && condition.op !== 'not-empty' && condition.value === undefined) {
    throw new AutomationInvalid(`property condition '${condition.op}' needs a value`)
  }
  if (condition.kind === 'property' && ['gt', 'gte', 'lt', 'lte'].includes(condition.op) && typeof condition.value !== 'number') {
    throw new AutomationInvalid(`property condition '${condition.op}' compares numbers`)
  }
  if (condition.kind === 'event' && (condition.op === 'greater' || condition.op === 'less') && typeof condition.value !== 'number') {
    throw new AutomationInvalid(`event condition '${condition.op}' compares numbers`)
  }
  if (condition.kind !== 'all' && condition.kind !== 'any') return
  if (depth + 1 > limits.maxConditionDepth) {
    throw new AutomationInvalid(`conditions nest deeper than ${String(limits.maxConditionDepth)} groups`)
  }
  for (const child of condition.of) checkConditions(child, limits, depth + 1, count)
}

function checkText(value: string, field: string, limits: RuleLimits): void {
  if (value.trim().length === 0) throw new AutomationInvalid(`${field} is blank`)
  if (value.length > limits.maxTextChars) throw new AutomationInvalid(`${field} is longer than ${String(limits.maxTextChars)} characters`)
}

function checkAction(action: AutomationAction, index: number, limits: RuleLimits): void {
  const at = `action ${String(index + 1)}`
  switch (action.kind) {
    case 'set-property':
      if (action.value.length > limits.maxTextChars) throw new AutomationInvalid(`${at} value is too long`)
      return
    case 'notify':
    case 'a2a-call':
      checkText(action.text, `${at} text`, limits)
      return
    case 'ask-resident':
      checkText(action.instruction, `${at} instruction`, limits)
      return
    case 'mcp-call':
      if (JSON.stringify(action.args).length > limits.maxArgsChars) {
        throw new AutomationInvalid(`${at} arguments are longer than ${String(limits.maxArgsChars)} characters`)
      }
      return
    case 'app-call':
      if (JSON.stringify(action.input).length > limits.maxArgsChars) {
        throw new AutomationInvalid(`${at} input is longer than ${String(limits.maxArgsChars)} characters`)
      }
      return
    case 'http': {
      const url = parseUrl(action.url, at)
      if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new AutomationInvalid(`${at} url must use http or https`)
      if (url.username !== '' || url.password !== '') throw new AutomationInvalid(`${at} url must not embed credentials`)
      if (action.body !== undefined && action.body.length > limits.maxTextChars) throw new AutomationInvalid(`${at} body is too long`)
      return
    }
    case 'move':
    case 'create-record':
    case 'assign':
      return
    /* v8 ignore next 2 -- closed-union exhaustiveness guard; actionSchema rejects unknown kinds first */
    default:
      return assertNever(action, 'automation action')
  }
}

function parseUrl(value: string, at: string): URL {
  try {
    return new URL(value)
  } catch (error) {
    throw new AutomationInvalid(`${at} url is not a valid URL (${error instanceof Error ? error.message : 'unparseable'})`)
  }
}


/**
 * Parse and bound the editable fields of a rule.
 * @param body - candidate fields.
 * @param limits - configured limits.
 * @returns the parsed fields.
 * @throws AutomationInvalid when any field breaks the schema or a limit.
 */
export function validateBody(body: RuleBody, limits: RuleLimits): RuleBody {
  if (body.name.trim().length === 0) throw new AutomationInvalid('name is blank')
  const trigger = triggerSchema.safeParse(body.trigger)
  if (!trigger.success) throw new AutomationInvalid(`trigger: ${issues(trigger.error)}`)
  const conditions = conditionSchema.safeParse(body.conditions)
  if (!conditions.success) throw new AutomationInvalid(`conditions: ${issues(conditions.error)}`)
  if (body.actions.length === 0) throw new AutomationInvalid('a rule needs at least one action')
  if (body.actions.length > limits.maxActions) throw new AutomationInvalid(`a rule holds at most ${String(limits.maxActions)} actions`)
  const actions: AutomationAction[] = []
  for (const [index, candidate] of body.actions.entries()) {
    const parsed = actionSchema.safeParse(candidate)
    if (!parsed.success) throw new AutomationInvalid(`action ${String(index + 1)}: ${issues(parsed.error)}`)
    checkAction(parsed.data, index, limits)
    actions.push(parsed.data)
  }
  if (trigger.data.kind === 'chat.message' && trigger.data.channel?.startsWith(REPLY_DRAFT_CHANNEL) === true) {
    const action = actions[0]
    if (trigger.data.channel.slice(REPLY_DRAFT_CHANNEL.length).trim() === '' || actions.length !== 1
      || action?.kind !== 'ask-resident' || action.autonomyCap > 1) throw new AutomationInvalid(automationMessage('reply.invalid'))
  }
  checkConditions(conditions.data, limits, 0, { n: 0 })
  return { name: body.name.slice(0, 200), trigger: trigger.data, conditions: conditions.data, actions }
}

/**
 * Whether an action calls outside the Host.
 * @param action - any action.
 * @returns true for `mcp-call`, `http`, `a2a-call`, and `app-call`.
 */
export function isExternal(action: AutomationAction): action is ExternalAction {
  return (EXTERNAL_ACTION_KINDS as readonly string[]).includes(action.kind)
}

/**
 * Digest of every external action of a rule, in order, with its position.
 * @param actions - the rule's actions.
 * @returns a hex digest, or undefined when the rule has no external action.
 */
export function externalDigest(actions: readonly AutomationAction[]): string | undefined {
  const external = actions.flatMap((action, index) => isExternal(action) ? [[index, action] as const] : [])
  if (external.length === 0) return undefined
  return createHash('sha256').update(JSON.stringify(external)).digest('hex')
}
