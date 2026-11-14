/**
 * Opens a storage domain and rejects an unsupported layout before any write.
 * @module @moonweaveai/dsh-experimental-workforce/assembly-open
 */

import type { Context } from '@moonweaveai/cordis'
import type { Domain, DomainSpec } from '@moonweaveai/dsh-storage-domain'

/**
 * Open a domain and run an empty transaction so an unsupported layout fails at load.
 * @param ctx - host context that provides `storageDomain`.
 * @param spec - the domain to open.
 * @returns the open domain, which the caller closes.
 * @throws DomainError when the backend cannot store the layout atomically.
 */
export async function openChecked<S extends DomainSpec>(ctx: Context, spec: S): Promise<Domain<S>> {
  const domain = await ctx.storageDomain.open(spec)
  try {
    // The domain rejects unsupported layouts before invoking the callback, even with no writes.
    await domain.transaction(() => undefined)
  } catch (error) {
    await domain.close()
    throw error
  }
  return domain
}
