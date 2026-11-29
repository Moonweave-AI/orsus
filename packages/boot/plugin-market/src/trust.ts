/** Publisher signature verification and the risk tags derived from verified permissions. */
import { createPublicKey, verify, type KeyObject } from 'node:crypto'
import { permissionsSigningPayload, type DshPermissionsManifest } from '@moonweaveai/dsh-package-manifest'
import type { MarketVersion } from '@moonweaveai/dsh-plugin-market-index'
import type { MarketRiskTag, MarketTrust } from './types.ts'

/** Trusted publisher keys by publisher id, as imported public keys. */
export type PublisherKeys = ReadonlyMap<string, KeyObject>

/**
 * Import the configured publisher keys, so a malformed key fails when the service loads.
 * @param publishers - publisher id to base64 SPKI DER ed25519 public key.
 * @returns imported keys by publisher id.
 * @throws {Error} naming the publisher whose key cannot be imported or is not ed25519.
 */
export function importPublisherKeys(publishers: Readonly<Record<string, string>>): PublisherKeys {
  const keys = new Map<string, KeyObject>()
  for (const [id, text] of Object.entries(publishers)) {
    try {
      const key = createPublicKey({ key: Buffer.from(text, 'base64'), format: 'der', type: 'spki' })
      if (key.asymmetricKeyType !== 'ed25519') throw new Error('not an ed25519 key')
      keys.set(id, key)
    } catch (cause) {
      throw new Error(`Publisher "${id}" has an unusable public key: ${cause instanceof Error ? cause.message : String(cause)}`, { cause })
    }
  }
  return keys
}

/**
 * Decide how far a version's declared permissions can be trusted.
 * @param name - the plugin's package name.
 * @param version - the version record from the index.
 * @param publishers - imported trusted publisher keys.
 * @returns `verified` only when the signature matches the name, version and permissions under a trusted publisher's key;
 *   `unsigned` without permissions or signature; `unknown-publisher` for a publisher outside the list; `invalid` for a
 *   signature that does not verify.
 */
export function trustOf(name: string, version: MarketVersion, publishers: PublisherKeys): MarketTrust {
  const { permissions, permissionsSignature: signature } = version
  if (permissions === undefined || signature === undefined) return 'unsigned'
  const key = publishers.get(signature.publisher)
  if (key === undefined) return 'unknown-publisher'
  const payload = Buffer.from(permissionsSigningPayload(name, version.version, permissions), 'utf8')
  return verify(null, payload, key, Buffer.from(signature.value, 'base64')) ? 'verified' : 'invalid'
}

/**
 * Risk tags a person can filter by, derived only from permissions whose signature verified.
 * @param permissions - the version's declared permissions.
 * @returns tags in a fixed order.
 */
export function riskTagsOf(permissions: DshPermissionsManifest): MarketRiskTag[] {
  return [
    ...permissions.effect === 'write' ? ['writes' as const] : [],
    ...permissions.domains.length > 0 ? ['network' as const] : [],
    ...permissions.secrets ? ['secrets' as const] : [],
    ...permissions.dataDestinations.length > 0 ? ['external-data' as const] : [],
  ]
}
