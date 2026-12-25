/** Orsus Files API identifiers. @module orsus-llm-orsus/file-id */

import type { Branded } from '@moonweaveai/orsus-brand'

/** Opaque identifier returned by the Orsus Files API. */
export type OrsusFileId = Branded<'OrsusFileId'>

/**
 * Brand a provider-returned file identifier after wire validation.
 * @param id - non-empty Files API identifier.
 * @returns the same string with its provider identity attached at type level.
 */
export function OrsusFileId(id: string): OrsusFileId {
  return id as OrsusFileId
}

/** Non-secret digest identifying one endpoint and API-key file namespace. */
export type OrsusFileScope = Branded<'OrsusFileScope'>

/**
 * Brand a locally derived namespace digest.
 * @param scope - SHA-256 digest of endpoint and API key.
 * @returns the same string with namespace identity attached at type level.
 */
export function OrsusFileScope(scope: string): OrsusFileScope {
  return scope as OrsusFileScope
}
