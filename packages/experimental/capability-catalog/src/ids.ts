/**
 * Branded identifiers of the capability catalog.
 * @module @moonweaveai/cantilune-experimental-capability-catalog/ids
 */

import { brandString, type Branded } from '@moonweaveai/cantilune-brand'

/** Identifies one catalog entry: `<kind>:<name>@<version>`. Stable across refreshes while the entry is unchanged. */
export type CapabilityEntryId = Branded<'CapabilityEntryId'>

/**
 * Brand a catalog entry identifier.
 * @param value - id minted by {@link capabilityEntryId} or received from a caller.
 * @returns the same string carrying the `CapabilityEntryId` brand.
 */
export function CapabilityEntryId(value: string): CapabilityEntryId {
  return brandString<CapabilityEntryId>(value)
}

/**
 * Build the id of an entry from its identity fields.
 * @param kind - entry kind.
 * @param name - name of the entry inside its kind.
 * @param version - version label of the entry.
 * @returns the branded id.
 */
export function capabilityEntryId(kind: string, name: string, version: string): CapabilityEntryId {
  return CapabilityEntryId(`${kind}:${name}@${version}`)
}
