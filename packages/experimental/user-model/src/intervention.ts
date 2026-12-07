/**
 * The user model as a context source of the intervention policy: boundaries the owner stated raise the cost of
 * interrupting. The policy reads sources synchronously, so the source answers from a mirror of each resident's
 * boundaries that the service keeps current.
 * @module @moonweaveai/orsus-experimental-user-model/intervention
 */

import type { Context } from '@moonweaveai/cordis'
import type { ActiveHoursPolicy, HumanContextSource } from '@moonweaveai/orsus-experimental-intervention'
import type { ResidentId } from '@moonweaveai/orsus-experimental-memory'
import type { Clock } from '@moonweaveai/orsus-util-time'
import type { UserModelServiceImpl } from './service.ts'
import type { PreferenceItem } from './types.ts'

/**
 * Cost of each crossed boundary. The policy delivers a message only when its score `value * urgency * confidence - cost`
 * exceeds a threshold of at least 0, and that product is at most 1, so one crossed boundary always holds the message
 * back for the digest. A boundary is a veto, not a tunable weight.
 */
export const BOUNDARY_COST = 1

/** Settings of the intervention source. */
export interface InterventionSourceSettings {  /** Seconds between rereads of every resident's boundaries from memory. */
  readonly refreshSeconds: number
}

/**
 * Build the context source: a notification for the owner crosses a boundary when its agenda class or its text names a
 * topics boundary's topic, or when now falls inside an hours boundary. Notifications for another member cross none.
 * @param model - the service whose mirror answers.
 * @returns the source for `ctx.intervention.registerContext`.
 */
export function createBoundarySource(model: Pick<UserModelServiceImpl, 'boundariesNow'>): HumanContextSource {
  return {
    boundaries: (_human, request) => {
      if (request.audience !== 'owner') return []
      const query = { text: `${request.title}\n${request.body}`, ...request.agendaClass === undefined ? {} : { topic: request.agendaClass } }
      return model.boundariesNow(request.resident, query).map(match => ({ reason: `${match.key}: ${match.reason ?? match.matched}`, cost: BOUNDARY_COST }))
    },
  }
}

/**
 * Parse owner-stated proactive preferences (`proactive.active-hours` as `HH-HH TZ` or `HH:00-HH:00 TZ` and
 * `proactive.idle-only` as `true`/`false`) into an {@link ActiveHoursPolicy} for the canonical interrupt gate.
 * @param preferences - verified preference items of a resident.
 * @returns active-hours policy, or `undefined` when no valid active-hours preference is stated.
 */
export function parseActiveHoursPreference(preferences: readonly PreferenceItem[]): ActiveHoursPolicy | undefined {
  const activeHours = preferences.find(item => item.trust === 'verified' && item.key === 'proactive.active-hours')
  const idleOnlyItem = preferences.find(item => item.trust === 'verified' && item.key === 'proactive.idle-only')
  const idleOnly = idleOnlyItem?.value.trim().toLowerCase() === 'true'
  if (activeHours === undefined) return undefined
  const match = /^(\d{1,2})(?::00)?-(\d{1,2})(?::00)?(?:\s+([A-Za-z0-9_/+.-]+))?$/u.exec(activeHours.value.trim())
  if (match?.[1] === undefined || match[2] === undefined) return undefined
  const startHour = Number(match[1])
  const endHour = Number(match[2])
  const timeZone = match[3] ?? 'UTC'
  if (
    !Number.isInteger(startHour) || !Number.isInteger(endHour)
    || startHour < 0 || startHour > 23 || endHour < 1 || endHour > 24 || startHour === endHour
  ) {
    return undefined
  }
  return { startHour, endHour, timeZone, idleOnly }
}

/**
 * Keep the mirror loaded and current, sync owner active-hours preferences to the canonical interrupt gate, and
 * register the context source while the intervention service is present.
 * @param ctx - plugin context.
 * @param model - the service.
 * @param clock - timer source for the periodic reread.
 * @param settings - reread period.
 */
export function mountInterventionSource(
  ctx: Context, model: UserModelServiceImpl, clock: Clock, settings: InterventionSourceSettings,
): void {
  void ctx.inject(['intervention', 'residents'], (scope) => {
    const syncActiveHours = async (resident: ResidentId): Promise<void> => {
      try {
        const view = scope.residents.get(resident)
        const owner = view?.charter.escalation.find(entry => entry.kind === 'human')?.principal
        if (owner === undefined) return
        const items = await model.list(resident, { kind: 'preference' })
        const prefs = items.filter((item): item is PreferenceItem => item.kind === 'preference')
        const policy = parseActiveHoursPreference(prefs)
        if (policy !== undefined && typeof scope.intervention.setActiveHours === 'function') {
          scope.intervention.setActiveHours(owner, policy)
        }
      } catch (_error: unknown) {
        // Optional preference sync never blocks boundary mirror refresh.
      }
    }
    const reload = async (): Promise<void> => {
      for (const view of scope.residents.list()) {
        const id: ResidentId = view.id
        try {
          await model.refreshBoundaries(id)
          await syncActiveHours(id)
        } catch (error: unknown) {
          ctx.logger.warn(`user-model: the boundaries of resident '${id}' could not be loaded; interventions for it are refused until they can.`, error)
        }
      }
    }
    scope.effect(function* () {
      const timer = clock.setInterval(() => { void reload() }, settings.refreshSeconds * 1000)
      yield () => { clock.clearInterval(timer) }
      yield scope.residents.onChange(reload)
      yield scope.intervention.registerContext(createBoundarySource(model))
      void reload()
    }, 'user-model.intervention-source')
  })
}
