/**
 * Connect resident credential reads to the workforce grant ledger.
 * A resident caller is the initiating Agent's bound resident, or the resident bound to its nearest bound ancestor
 * Session, so a subagent or fork of a resident thread cannot read what the resident cannot.
 * A caller with no initiating Agent is allowed. A bound resident is allowed a name only through an active grant for
 * that exact name, or when the name is configured open (`credentials.residentOpenNames`, for provider keys and
 * infrastructure references). A name that no grant has ever named is therefore denied. Every credential is refused to
 * a bound resident while reconciliation is in progress.
 * @module @moonweaveai/cantilune-experimental-workforce/credential-access
 */

import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/cantilune-agent'
import type { CredentialAccessGrant, CredentialProvider } from '@moonweaveai/cantilune-credentials'
import { residentBindingForSession, type ResidentBindingService } from '@moonweaveai/cantilune-experimental-resident'
import type { ResidentId } from '@moonweaveai/cantilune-experimental-resident/types'
import type {} from '@moonweaveai/cantilune-session'
import type { Domain } from '@moonweaveai/cantilune-storage-domain'
import { openChecked } from './domain-open.ts'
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
 * @param openNames - credential names residents read without a grant.
 * @param allowConfiguredLlmProviders - when true, credentials declared by mounted `llm` providers are readable by active
 *   residents for model inference.
 * @returns the open domain and its ledger. The caller closes the domain after the context's effects stop.
 */
export async function openCredentialGrants(
  ctx: Context,
  reconciling: () => boolean,
  openNames: ReadonlySet<string>,
  allowConfiguredLlmProviders = true,
): Promise<OpenedCredentialGrants> {
  const domain = await openChecked(ctx, credentialGrantDomainSpec)
  const ledger = new ResidentCredentialGrantLedger(domain, () => Date.now(), undefined, openNames)
  installCredentialAccess(ctx, ledger, reconciling, allowConfiguredLlmProviders)
  return { domain, ledger }
}

/**
 * Register the ledger as a credential access grant.
 * The grant is registered on `ctx.credentials` as soon as that service exists, including a service that appears later,
 * and is removed when the service or this context unloads.
 * @param ctx - plugin context that owns the registration.
 * @param ledger - grant ledger `allows` is read from. Revoked ids are tested, not skipped.
 * @param reconciling - true while offboarding reconciliation is still in progress.
 * @param allowConfiguredLlmProviders - when true, credentials declared by mounted `llm` providers are readable by active
 *   residents for model inference.
 */
export function installCredentialAccess(
  ctx: Context,
  ledger: ResidentCredentialGrants,
  reconciling: () => boolean,
  allowConfiguredLlmProviders = true,
): void {
  const grant: CredentialAccessGrant = {
    allows: credential => credentialAllowed(ctx, ledger, reconciling, credential, allowConfiguredLlmProviders),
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

/** Optional `llm` service surface inspected for configured model provider credentials. */
interface LlmConfigurableDirectoryHost {
  listConfigurableProviders?: () => ReadonlyArray<{
    readonly provider: string
    readonly credentialRefs?: readonly string[]
    readonly nativeAuth?: {
      readonly env: readonly string[]
      readonly oauth: boolean
    }
  }>
}

/**
 * Whether `credential` is declared by a mounted `llm` provider route (for example, an API key configured on the Models
 * page or a provider OAuth record). Only affects host-side `ctx.credentials` reads during inference; egress checks
 * consult the grant ledger directly.
 */
function isConfiguredLlmProviderCredential(ctx: Context, credential: string): boolean {
  const llm = (ctx as Context & { get(key: 'llm'): LlmConfigurableDirectoryHost | undefined }).get('llm')
  if (llm === undefined || typeof llm.listConfigurableProviders !== 'function') return false
  for (const entry of llm.listConfigurableProviders()) {
    if (entry.credentialRefs?.includes(credential) === true) return true
    if (entry.nativeAuth?.env.includes(credential) === true) return true
    if (entry.nativeAuth?.oauth === true && credential === `llm-pi-ai/${entry.provider}`) return true
  }
  return false
}

/**
 * Whether this caller may use the named credential.
 * No initiating Agent is allowed. A bound resident is allowed what the ledger permits (an open name or an active
 * grant for the name), plus credentials declared by mounted LLM providers when enabled.
 * @param ctx - caller context. `agents` and `residentBindings` are read when present.
 * @param ledger - grant rows and `allows` for those rows.
 * @param reconciling - refuses a bound resident while startup reconciliation is unfinished.
 * @param credential - credential name, matching the stored grant name.
 * @param allowConfiguredLlmProviders - allow credentials declared by mounted `llm` providers.
 * @returns true when the caller may read or replace the credential.
 */
function credentialAllowed(
  ctx: Context,
  ledger: ResidentCredentialGrants,
  reconciling: () => boolean,
  credential: string,
  allowConfiguredLlmProviders: boolean,
): boolean {
  let resident: ResidentId | undefined
  try {
    resident = callingResident(ctx)
  } catch {
    return false
  }
  if (resident === undefined) return true
  if (reconciling()) return false
  if (ledger.permits(resident, credential)) return true
  return allowConfiguredLlmProviders && isConfiguredLlmProviderCredential(ctx, credential)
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
