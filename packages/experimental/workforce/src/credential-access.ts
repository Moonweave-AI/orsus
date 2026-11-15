/**
 * Connect resident credential reads to the workforce grant ledger.
 * A caller with no initiating Agent is allowed. A name the ledger has never stored (provider keys, infrastructure
 * references) is allowed. A name with any ledger row, active or revoked, is allowed to a bound resident only by an
 * active grant for that exact name. Every credential is refused to a bound resident while reconciliation is in progress.
 * @module @moonweaveai/dsh-experimental-workforce/credential-access
 */

import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/dsh-agent'
import type { CredentialAccessGrant, CredentialProvider } from '@moonweaveai/dsh-credentials'
import type { ResidentBindingService } from '@moonweaveai/dsh-experimental-resident'
import type { ResidentId } from '@moonweaveai/dsh-experimental-resident/types'
import type { ResidentCredentialGrants } from './credential-grants.ts'

/**
 * Register the ledger as a credential access grant.
 * The grant is registered on `ctx.credentials` as soon as that service exists, including a service that appears later,
 * and is removed when the service or this context unloads.
 * @param ctx - plugin context that owns the registration.
 * @param ledger - grant ledger `allows` is read from. Revoked ids are tested, not skipped.
 * @param reconciling - true while offboarding reconciliation is still in progress.
 */
export function installCredentialAccess(
  ctx: Context,
  ledger: ResidentCredentialGrants,
  reconciling: () => boolean,
): void {
  const grant: CredentialAccessGrant = {
    allows: credential => credentialAllowed(ctx, ledger, reconciling, credential),
  }
  void ctx.inject(['credentials'], (scope) => {
    attachGrant(scope, scope.credentials, grant)
  })
}

/** Register one grant and remove it when the registering context unloads. */
function attachGrant(ctx: Context, provider: CredentialProvider, grant: CredentialAccessGrant): void {
  const remove = provider.registerAccessGrant(grant)
  ctx.effect(() => remove)
}

/**
 * Whether this caller may use the named credential.
 * No initiating Agent is allowed. A bound resident is allowed an unmanaged name, and a managed name only with an
 * active grant.
 * @param ctx - caller context. `agents` and `residentBindings` are read when present.
 * @param ledger - grant rows and `allows` for those rows.
 * @param reconciling - refuses a bound resident while startup reconciliation is unfinished.
 * @param credential - credential name, matching the stored grant name.
 * @returns true when the caller may read or replace the credential.
 */
function credentialAllowed(
  ctx: Context,
  ledger: ResidentCredentialGrants,
  reconciling: () => boolean,
  credential: string,
): boolean {
  let resident: ResidentId | undefined
  try {
    resident = callingResident(ctx)
  } catch {
    return false
  }
  if (resident === undefined) return true
  if (reconciling()) return false
  if (!ledger.manages(credential)) return true
  const rows = ledger.grantsFor(resident).filter(row => row.credential === credential)
  if (rows.length === 0) return false
  return rows.some(row => ledger.allows(resident, row.id))
}

/**
 * The resident bound to the initiating Agent, or undefined when the caller is not a resident.
 * @param ctx - caller context.
 * @returns the bound resident, or undefined when there is no initiating Agent or the session is unbound.
 * @throws Error when an initiating Agent has no resident binding service, or when that lookup throws.
 */
function callingResident(ctx: Context): ResidentId | undefined {
  const agents = ctx.get('agents')
  if (agents === undefined) return undefined
  const agent = agents.currentInitiator()
  if (agent === undefined) return undefined
  const bindings: ResidentBindingService | undefined = ctx.get('residentBindings')
  if (bindings === undefined) throw new Error('Resident credential access has no resident binding service.')
  return bindings.boundResidentId(agent.id)
}
