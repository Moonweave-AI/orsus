/** Cantilune Files API identifiers. @module dsh-llm-cantilune/file-id */

import type { Branded } from '@moonweaveai/cantilune-brand'

/** Opaque identifier returned by the Cantilune Files API. */
export type CantiluneFileId = Branded<'CantiluneFileId'>

/**
 * Brand a provider-returned file identifier after wire validation.
 * @param id - non-empty Files API identifier.
 * @returns the same string with its provider identity attached at type level.
 */
export function CantiluneFileId(id: string): CantiluneFileId {
  return id as CantiluneFileId
}

/** Non-secret digest identifying one endpoint and API-key file namespace. */
export type CantiluneFileScope = Branded<'CantiluneFileScope'>

/**
 * Brand a locally derived namespace digest.
 * @param scope - SHA-256 digest of endpoint and API key.
 * @returns the same string with namespace identity attached at type level.
 */
export function CantiluneFileScope(scope: string): CantiluneFileScope {
  return scope as CantiluneFileScope
}
