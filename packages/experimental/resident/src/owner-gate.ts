/**
 * Model and credential refusal while a required admission owner is absent. The owner's own gates are unmounted then,
 * so the resident provider refuses for every resident caller.
 * @module @moonweaveai/cantilune-experimental-resident/src/owner-gate
 */

import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/cantilune-agent'
import type {} from '@moonweaveai/cantilune-credentials'
import type {} from '@moonweaveai/cantilune-llm'
import type {} from '@moonweaveai/cantilune-session'
import { residentBindingForSession, type ResidentBindingService } from './binding.ts'
import { ResidentAdmissionDenied } from './errors.ts'
import { admitResidentModelCall } from './model-gate.ts'

/**
 * Refuse resident model requests and credential access while a required owner is absent. Callers with no resident
 * initiator and requests that name no resident Session are unaffected.
 * @param ctx - resident plugin context; it owns both registrations.
 * @param bindings - durable exact binding reader.
 * @param missing - the current refusal reason, or undefined when every required owner is registered.
 */
export function installAdmissionOwnerGate(
  ctx: Context,
  bindings: ResidentBindingService,
  missing: () => string | undefined,
): void {
  ctx.on('llm/stream', (options, next) => {
    const reason = missing()
    if (reason === undefined) return next()
    return admitResidentModelCall(ctx, bindings, options, (residentId) => {
      throw new ResidentAdmissionDenied(residentId, reason)
    }, next)
  }, { global: true, prepend: true })
  void ctx.inject(['credentials'], (scope) => {
    scope.effect(() => scope.credentials.registerAccessGrant({
      allows: () => {
        if (missing() === undefined) return true
        const agent = scope.get('agents')?.currentInitiator()
        if (agent === undefined) return true
        try {
          return residentBindingForSession(bindings, agent.session, id => scope.get('sessions')?.get(id)) === undefined
        } catch (_unreadableAncestry) {
          // An Agent whose parent chain cannot be read may belong to a resident, so it is refused.
          return false
        }
      },
    }))
  })
}
