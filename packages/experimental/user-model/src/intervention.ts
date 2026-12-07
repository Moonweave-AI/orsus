/**
 * The user model as a context source of the intervention policy: boundaries the owner stated raise the cost of
 * interrupting. The policy reads sources synchronously, so the source answers from a mirror of each resident's
 * boundaries that the service keeps current.
 * @module @moonweaveai/cantilune-experimental-user-model/intervention
 */

import type { Context } from '@moonweaveai/cordis'
import type { HumanContextSource } from '@moonweaveai/cantilune-experimental-intervention/types'
import type { ResidentId } from '@moonweaveai/cantilune-experimental-memory'
import type { Clock } from '@moonweaveai/cantilune-util-time'
import type { UserModelServiceImpl } from './service.ts'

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
 * Keep the mirror loaded and current, and register the source while the intervention service is present. Every
 * resident's boundaries load before the first notification can read them; later changes of the resident list and a
 * periodic reread cover residents added and boundaries edited outside the service. A resident whose boundaries fail
 * to load, or to reload after an earlier load, is unloaded, so the policy refuses its notifications instead of ignoring
 * boundaries or answering from stale ones.
 * @param ctx - plugin context.
 * @param model - the service.
 * @param clock - timer source for the periodic reread.
 * @param settings - reread period.
 */
export function mountInterventionSource(
  ctx: Context, model: UserModelServiceImpl, clock: Clock, settings: InterventionSourceSettings,
): void {
  void ctx.inject(['intervention', 'residents'], (scope) => {
    const reload = async (): Promise<void> => {
      for (const view of scope.residents.list()) {
        const id: ResidentId = view.id
        try {
          await model.refreshBoundaries(id)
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
