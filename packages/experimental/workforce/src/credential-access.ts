/**
 * Connect resident credential reads to the workforce grant ledger.
 * A resident caller is the initiating Agent's bound resident, or the resident bound to its nearest bound ancestor
 * Session, so a subagent or fork of a resident thread cannot read what the resident cannot.
 * A caller with no initiating Agent is allowed. A name the ledger has never stored (provider keys, infrastructure
 * references) is allowed. A name with any ledger row, active or revoked, is allowed to a bound resident only by an
 * active grant for that exact name. Every credential is refused to a bound resident while reconciliation is in progress.
 * @module @moonweaveai/dsh-experimental-workforce/credential-access
 */

import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/dsh-agent'
import type { CredentialAccessGrant, CredentialProvider } from '@moonweaveai/dsh-credentials'
import { residentBindingForSession, type ResidentBindingService } from '@moonweaveai/dsh-experimental-resident'
import type { ResidentId } from '@moonweaveai/dsh-experimental-resident/types'
import type {} from '@moonweaveai/dsh-session'
import type { Domain } from '@moonweaveai/dsh-storage-domain'
import { openChecked } from './assembly-open.ts'
import { credentialGrantDomainSpec, ResidentCredentialGrantLedger, type ResidentCredentialGrants } from './credential-grants.ts'

/** The open grant domain, closed by the caller, and the ledger over it. */
export interface OpenedCredentialGrants {
  readonly domain: Domain<typeof credentialGrantDomainSpec>
  readonly ledger: ResidentCredentialGrantLedger
}

/**
 * Open the stored grant ledger and install its credential access check for this context.
 * @param ctx - plugin context with `storageDomain`; it owns the check registration.
 * @param reconciling - true while access reconciliation is still in progress.
 * @returns the open domain and its ledger. The caller closes the domain after the context's effects stop.
 */
export async function openCredentialGrants(ctx: Context, reconciling: () => boolean): Promise<OpenedCredentialGrants> {
  const domain = await openChecked(ctx, credentialGrantDomainSpec)
  const ledger = new ResidentCredentialGrantLedger(domain, () => Date.now())
  installCredentialAccess(ctx, ledger, reconciling)
  return { domain, ledger }
}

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
 * The resident the initiating Agent acts for, or undefined when the caller is not a resident.
 * @param ctx - caller context.
 * @returns the resident of the nearest bound Session in the parent chain, or undefined when there is no initiating
 *   Agent or no Session in the chain is bound.
 * @throws Error when an initiating Agent has no resident binding service, a parent Session cannot be read, or the
 *   lookup throws.
 */
function callingResident(ctx: Context): ResidentId | undefined {
  const agents = ctx.get('agents')
  if (agents === undefined) return undefined
  const agent = agents.currentInitiator()
  if (agent === undefined) return undefined
  const bindings: ResidentBindingService | undefined = ctx.get('residentBindings')
  if (bindings === undefined) throw new Error('Resident credential access has no resident binding service.')
  return residentBindingForSession(bindings, agent.session, id => ctx.get('sessions')?.get(id))?.residentId
}
