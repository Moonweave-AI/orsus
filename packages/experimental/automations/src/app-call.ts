/**
 * Automations over connected apps: changes that start rules, values of a change inserted into an `app-call`, and the
 * call itself through `ctx.integrations`.
 * @module @moonweaveai/orsus-experimental-automations/app-call
 */

import { brandString } from '@moonweaveai/orsus-brand'
import type { CallRequest, ConnectionView, IntegrationEvent, IntegrationsService } from '@moonweaveai/orsus-experimental-integrations/types'
import { AutomationExternalFailed, AutomationInvalid } from './errors.ts'
import { automationMessage } from './locales.ts'
import type { AutomationEvent, AutomationRule, ExternalAction, ExternalContext, JsonValue } from './types.ts'

/** The `app-call` action. */
export type AppCallAction = Extract<ExternalAction, { readonly kind: 'app-call' }>

/** Who a connection is used as: the rule's authorizer in the Space of the rule. */
export type AppActor = CallRequest['actor']

const PLACEHOLDER = /\{\{\s*event\.([\w.-]+)\s*\}\}/g
const WHOLE_PLACEHOLDER = /^\{\{\s*event\.([\w.-]+)\s*\}\}$/
/** Limits of one event field, as the engine validates events. */
const MAX_FIELD_CHARS = 5000
const MAX_KEY_CHARS = 100
const MAX_EVENT_ID_CHARS = 500

/**
 * Whether a rule needs the connected apps.
 * @param rule - trigger and actions.
 * @returns true for an `integration` trigger or an `app-call` action.
 */
export function usesApps(rule: Pick<AutomationRule, 'trigger' | 'actions'>): boolean {
  return rule.trigger.kind === 'integration' || rule.actions.some(action => action.kind === 'app-call')
}

/**
 * Find a connection the actor may use.
 * @param apps - integrations service.
 * @param actor - authorizer of the rule.
 * @param id - connection id.
 * @param sessionId - optional Session whose window connection selection applies.
 * @returns the connection, or `undefined` when it does not exist or the actor may not use it.
 */
export function appConnection(
  apps: IntegrationsService, actor: AppActor, id: string, sessionId?: string,
): ConnectionView | undefined {
  return apps.connections(actor, sessionId).find(connection => connection.id === id)
}

/**
 * Say why a rule cannot use the connected apps it names.
 * @param apps - integrations service, absent when it is not mounted.
 * @param actor - authorizer of the rule.
 * @param rule - trigger and actions.
 * @param sessionId - optional Session whose window connection selection applies.
 * @returns the reason, or `undefined` when every connection, trigger, and operation is available.
 */
export function appCallProblem(
  apps: IntegrationsService | undefined, actor: AppActor, rule: Pick<AutomationRule, 'trigger' | 'actions'>, sessionId?: string,
): string | undefined {
  if (apps === undefined) return 'connected apps are not available on this Host'
  const named = [
    ...rule.trigger.kind === 'integration' ? [{ connection: rule.trigger.connection, trigger: rule.trigger.trigger }] : [],
    ...rule.actions.flatMap(action => action.kind === 'app-call' ? [{ connection: action.connection, operation: action.operation }] : []),
  ]
  for (const part of named) {
    const connection = appConnection(apps, actor, part.connection, sessionId)
    if (connection === undefined) return `the connected account '${part.connection}' is not available to the authorizer`
    const app = apps.apps().find(definition => definition.id === connection.app)
    if (app === undefined) return `the app '${connection.app}' is not installed`
    if ('trigger' in part && app.events?.triggers.some(trigger => trigger.id === part.trigger) !== true) {
      return `${app.name} reports no change named '${part.trigger}'`
    }
    if ('operation' in part && !app.operations.some(operation => operation.id === part.operation)) {
      return `${app.name} has no operation named '${part.operation}'`
    }
  }
  return undefined
}

/**
 * Turn a change of a connected app into the event that rules match. Its text is content of the outside product.
 * @param change - the change.
 * @returns an untrusted `integration` event of the connection's Space.
 */
export function fromIntegrationEvent(change: IntegrationEvent): AutomationEvent {
  const data: Record<string, string | number | boolean> = {}
  const put = (key: string, value: string | number | boolean | null): void => {
    if (key.length <= MAX_KEY_CHARS) data[key] = value === null ? '' : typeof value === 'string' ? value.slice(0, MAX_FIELD_CHARS) : value
  }
  for (const [key, value] of Object.entries(change.data)) put(key, value)
  // The fixed names win over fields of the app.
  put('connection', change.connection)
  put('trigger', change.trigger)
  put('title', change.title)
  put('subject', change.subject)
  if (change.url !== undefined) put('url', change.url)
  delete data['actor']
  if (change.actor !== undefined) put('actor', change.actor)
  return {
    id: `integration:${change.connection}:${change.id}`.slice(0, MAX_EVENT_ID_CHARS),
    kind: 'integration',
    scopePage: change.spaceId,
    actor: 'system',
    at: Math.max(0, Math.trunc(change.at)),
    trust: 'untrusted',
    data,
  }
}

/**
 * Insert the values of an event into the input of a call. Inserted text is not read again, so it cannot name another
 * value or change the call.
 * @param action - the call with placeholders.
 * @param data - values of the event.
 * @returns the call with plain values.
 * @throws AutomationInvalid when a placeholder names a value that the event does not have.
 */
export function renderAppCall(action: AppCallAction, data: AutomationEvent['data']): AppCallAction {
  const value = (field: string): string | number | boolean => {
    const found = Object.hasOwn(data, field) ? data[field] : undefined
    if (found === undefined) throw new AutomationInvalid(`the event has no value '${field}'`)
    return found
  }
  const fill = (input: JsonValue): JsonValue => {
    if (typeof input === 'string') {
      const whole = WHOLE_PLACEHOLDER.exec(input)?.[1]
      return whole === undefined ? input.replace(PLACEHOLDER, (_match, field: string) => String(value(field))) : value(whole)
    }
    if (Array.isArray(input)) return (input as readonly JsonValue[]).map(fill)
    if (typeof input !== 'object' || input === null) return input
    return Object.fromEntries(Object.entries(input as Readonly<Record<string, JsonValue>>).map(([key, entry]) => [key, fill(entry)]))
  }
  return { ...action, input: fill(action.input) as AppCallAction['input'] }
}

/**
 * Name the call of an action for `ctx.integrations`.
 * @param actor - authorizer of the rule.
 * @param action - the call with its values inserted.
 * @returns who calls which operation with what input.
 */
export function appRequest(actor: AppActor, action: AppCallAction): Pick<CallRequest, 'actor' | 'connection' | 'operation' | 'input'> {
  return {
    actor,
    connection: brandString<CallRequest['connection']>(action.connection),
    operation: action.operation,
    // The stored input is JSON; only its array type is read-only.
    input: action.input as CallRequest['input'],
  }
}

/**
 * Run one call of a rule.
 * @param apps - integrations service.
 * @param actor - authorizer of the rule.
 * @param action - the call with its values inserted.
 * @param context - run identity, idempotency key, and whether a member approved the call.
 * @returns the page or receipt of the result.
 * @throws AutomationExternalFailed when the connection refuses the call or its effect is not confirmed.
 */
export async function runAppCall(
  apps: IntegrationsService, actor: AppActor, action: AppCallAction, context: ExternalContext,
): Promise<string | undefined> {
  const request = appRequest(actor, action)
  const prepared = apps.prepare(request)
  if (prepared.rule === 'block') throw new AutomationExternalFailed('app-call', 'the connection blocks this operation')
  if (prepared.operation.requireApproval === true && (context.approved !== true || context.freshAppDigest !== prepared.digest)) {
    throw new AutomationExternalFailed('app-call', automationMessage('approval.freshRequired'))
  }
  if (prepared.rule === 'ask' && context.approved !== true) {
    throw new AutomationExternalFailed('app-call', 'no member approved this call')
  }
  const outcome = await apps.call({
    ...request,
    automationId: context.ruleId,
    idempotencyKey: context.idempotencyKey ?? context.runId,
    signal: context.signal,
    ...prepared.rule === 'ask' ? { approval: { digest: prepared.digest, by: context.approver } } : {},
  })
  const receipt = outcome.receipt
  if (receipt !== undefined && receipt.status !== 'done') {
    throw new AutomationExternalFailed('app-call', receipt.status === 'failed'
      ? 'the app refused the call'
      : 'the call was sent and not confirmed; check the app before running it again')
  }
  return outcome.url ?? receipt?.id
}
