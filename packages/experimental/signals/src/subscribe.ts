/**
 * Watch-duty subscriptions. A duty subscribes through a trigger of kind `signal`
 * whose config lists `entities` and `objectives`.
 * @module @moonweaveai/dsh-experimental-signals/subscribe
 */

import type { JsonValue } from '@moonweaveai/dsh-util-values'
import type { DutyId, ResidentId, ResidentView } from '@moonweaveai/dsh-experimental-resident'

/** One usable signal subscription on a watch duty. */
export interface Subscription {
  readonly residentId: ResidentId
  readonly dutyId: DutyId
  readonly entities: readonly string[]
  readonly objectives: readonly string[]
}

/** One signal trigger whose config cannot be read. */
export interface InvalidSubscription {
  readonly residentId: ResidentId
  readonly dutyId: DutyId
  readonly reason: string
}

/** Subscriptions read from the current resident list. */
export interface SubscriptionScan {
  readonly subscriptions: readonly Subscription[]
  readonly invalid: readonly InvalidSubscription[]
}

/**
 * Read `signal` triggers from non-archived residents' watch duties.
 * Other duty kinds are ignored. A trigger whose config is not
 * `{ entities?: string[], objectives?: string[] }` is returned in `invalid`.
 * @param residents - current views, archived ones included.
 * @returns usable subscriptions and the triggers that were skipped.
 */
export function scanSubscriptions(residents: readonly ResidentView[]): SubscriptionScan {
  const subscriptions: Subscription[] = []
  const invalid: InvalidSubscription[] = []
  for (const resident of residents) {
    if (resident.state === 'archived') continue
    for (const duty of resident.charter.duties) {
      if (duty.kind !== 'watch') continue
      for (const trigger of duty.triggers) {
        if (trigger.kind !== 'signal') continue
        const parsed = parseSubscription(trigger.config)
        if ('error' in parsed) {
          invalid.push({ residentId: resident.id, dutyId: duty.id, reason: parsed.error })
          continue
        }
        subscriptions.push({
          residentId: resident.id,
          dutyId: duty.id,
          entities: parsed.entities,
          objectives: parsed.objectives,
        })
      }
    }
  }
  return { subscriptions, invalid }
}

/**
 * Parse one trigger config.
 * @param config - the duty trigger's JSON object.
 * @returns the lists, or an error reason.
 */
export function parseSubscription(
  config: { readonly [key: string]: JsonValue },
): { readonly entities: readonly string[]; readonly objectives: readonly string[] } | { readonly error: string } {
  for (const key of Object.keys(config)) {
    if (key !== 'entities' && key !== 'objectives') return { error: `unknown key "${key}"` }
  }
  const entities = readList(config.entities, 'entities')
  if ('error' in entities) return entities
  const objectives = readList(config.objectives, 'objectives')
  if ('error' in objectives) return objectives
  return { entities: entities.values, objectives: objectives.values }
}

function readList(
  value: JsonValue | undefined,
  label: string,
): { readonly values: readonly string[] } | { readonly error: string } {
  if (value === undefined) return { values: [] }
  if (!Array.isArray(value)) return { error: `${label} must be a list of strings` }
  const values: string[] = []
  for (const item of value) {
    if (typeof item !== 'string') return { error: `${label} must be a list of strings` }
    const trimmed = item.trim().toLowerCase()
    if (trimmed.length === 0) return { error: `${label} contains a blank tag` }
    values.push(trimmed)
  }
  return { values }
}

/**
 * Storage key for one delivery of a story to a duty.
 * @param residentId - resident that holds the duty.
 * @param dutyId - duty that received, or will receive, the trigger.
 * @returns the key stored on the story.
 */
export function dutyKey(residentId: string, dutyId: string): string {
  return `${residentId}\u001f${dutyId}`
}

/**
 * Whether a subscription matches a story's entities or scored descriptions.
 * @param subscription - watch-duty lists.
 * @param entities - story entity union.
 * @param matchedDescriptions - description ids from the latest score.
 * @returns true when any subscribed entity or objective hits.
 */
export function subscriptionMatches(
  subscription: Subscription,
  entities: readonly string[],
  matchedDescriptions: readonly string[],
): boolean {
  const entitySet = new Set(entities)
  if (subscription.entities.some(entity => entitySet.has(entity))) return true
  const objectives = new Set(matchedDescriptions)
  return subscription.objectives.some(id => objectives.has(id))
}
