/**
 * Opens a storage domain and rejects an unsupported layout before any write.
 * @module @moonweaveai/cantilune-experimental-workforce/domain-open
 */

import type { Context } from '@moonweaveai/cordis'
import type { Domain, DomainFacility, DomainSpec } from '@moonweaveai/cantilune-storage-domain'

/**
 * Open a domain and run an empty transaction so an unsupported layout fails at load.
 * @param ctx - host context that provides `storageDomain`.
 * @param spec - the domain to open.
 * @param migration - optional prepared migration from the prior storage version.
 * @returns the open domain, which the caller closes.
 * @throws DomainError when the backend cannot store the layout atomically.
 */
export async function openChecked<S extends DomainSpec>(ctx: Context, spec: S, migration?: Parameters<DomainFacility['open']>[1]): Promise<Domain<S>> {
  const domain = await ctx.storageDomain.open(spec, migration)
  try {
    // The domain rejects unsupported layouts before invoking the callback, even with no writes.
    await domain.transaction(() => undefined)
  } catch (error) {
    await domain.close()
    throw error
  }
  return domain
}
