/** Mount the revocation service and its restart reconciliation, whether or not offboarding is configured. */
import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/cantilune-experimental-agent-bus'
import type {} from '@moonweaveai/cantilune-experimental-duty'
import type {} from '@moonweaveai/cantilune-experimental-human-inbox'
import type {} from '@moonweaveai/cantilune-experimental-resident'
import type {} from '@moonweaveai/cantilune-session-persistence'
import type {} from '@moonweaveai/cantilune-space'
import { pendingOffboardings } from './offboarding-pending.ts'
import { ResidentRevocation } from './revocation.ts'

/**
 * Provide `ctx.residentRevocation` once every owner of resident access is mounted. Before publishing it, re-exclude
 * residents whose offboarding record is unfinished. A reconciliation failure is logged and leaves the service
 * unpublished and Workforce admission refusing every resident; it does not reject, so the caller's gates stay mounted.
 * @param ctx - Workforce plugin scope.
 * @returns after the mount is registered; it activates when its services are present.
 */
export async function mountResidentRevocation(ctx: Context): Promise<void> {
  await ctx.inject(['workforce', 'workforceAdmission', 'workforceCredentialGrants', 'duties', 'residents',
    'residentControls', 'agentBus', 'humanInbox', 'spaceRegistry', 'sessionPersistence'], async (scope) => {
    const sessions = scope.sessionPersistence
    const revocation = new ResidentRevocation({
      duties: scope.duties, controls: scope.residentControls, logs: { flush: () => sessions.flush() },
      credentials: scope.workforceCredentialGrants, bus: scope.agentBus, inbox: scope.humanInbox,
      residents: scope.residents, space: scope.spaceRegistry, admission: scope.workforceAdmission,
      spacePrincipal: resident => resident,
    })
    try {
      await revocation.reconcile(pendingOffboardings(scope.workforce.records()))
    } catch (error) {
      scope.logger.error('workforce: unfinished removals could not be excluded again. Every resident stays refused and '
        + `resident revocation is unavailable until the cause is repaired and Workforce restarts: ${String(error)}`)
      return
    }
    scope.provide('residentRevocation', revocation)
  })
}
