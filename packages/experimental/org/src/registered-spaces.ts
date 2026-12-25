/**
 * Optional read of the Space registry, for plugins that file rows stored without a Space under a registered one.
 * @module @moonweaveai/orsus-experimental-org/registered-spaces
 */

import type { Context } from '@moonweaveai/cordis'

/** Fields of a registered Space that choose where rows without a Space go. */
export interface RegisteredSpaceRow {
  readonly id: string
  readonly archived?: boolean
}

/**
 * Read the registered Spaces from the optional `spaceRegistry` service.
 * @param ctx - context the service is read from.
 * @returns the registry's Spaces in its order, or undefined without a registry that lists them.
 */
export function readRegisteredSpaces(ctx: Context): readonly RegisteredSpaceRow[] | undefined {
  const raw: unknown = ctx.get('spaceRegistry')
  if (typeof raw !== 'object' || raw === null) return undefined
  return (raw as { listSpaces?(): readonly RegisteredSpaceRow[] }).listSpaces?.()
}
