/**
 * The user model as a context source of the intervention policy: boundaries the owner stated raise the cost of
 * interrupting. The policy reads sources synchronously, so the source answers from a mirror of each resident's
 * boundaries that the service keeps current.
 * @module @moonweaveai/dsh-experimental-user-model/intervention
 */

import type { Context } from '@moonweaveai/cordis'
import type { HumanContextSource } from '@moonweaveai/dsh-experimental-intervention/types'
import type { ResidentId } from '@moonweaveai/dsh-experimental-memory'
import type { Clock } from '@moonweaveai/dsh-util-time'
import type { UserModelServiceImpl } from './service.ts'

/** Settings of the intervention source. */
export interface InterventionSourceSettings {
  /** Cost in `[0, 1]` that each crossed boundary adds to an interruption. */
  readonly boundaryCost: number
  /** Seconds between rereads of every resident's boundaries from memory. */
  readonly refreshSeconds: number
}

/**
 * Build the context source: a notification for the owner crosses a boundary when its agenda class or its text names a
 * topics boundary's topic, or when now falls inside an hours boundary. Notifications for another member cross none.
 * @param model - the service whose mirror answers.
 * @param cost - cost of each crossed boundary.
 * @returns the source for `ctx.intervention.registerContext`.
 */
export function createBoundarySource(model: Pick<UserModelServiceImpl, 'boundariesNow'>, cost: number): HumanContextSource {
  return {
    boundaries: (_human, request) => {
      if (request.audience !== 'owner') return []
      const query = { text: `${request.title}\n${request.body}`, ...request.agendaClass === undefined ? {} : { topic: request.agendaClass } }
      return model.boundariesNow(request.resident, query).map(match => ({ reason: `${match.key}: ${match.reason ?? match.matched}`, cost }))
    },
  }
}

/**
 * Keep the mirror loaded and current, and register the source while the intervention service is present. Every
 * resident's boundaries load before the first notification can read them; later changes of the resident list and a
 * periodic reread cover residents added and boundaries edited outside the service. A resident whose boundaries fail
 * to load stays unloaded, so the policy refuses its notifications instead of ignoring boundaries.
 * @param ctx - plugin context.
 * @param model - the service.
 * @param clock - timer source for the periodic reread.
 * @param settings - cost and reread period.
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
      yield scope.intervention.registerContext(createBoundarySource(model, settings.boundaryCost))
      void reload()
    }, 'user-model.intervention-source')
  })
}
