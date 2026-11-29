/** Publisher signature verification and the risk tags derived from verified permissions. */
import { verify } from 'node:crypto'
import { permissionsSigningPayload, type DshPermissionsManifest } from '@moonweaveai/dsh-package-manifest'
import type { MarketVersion } from '@moonweaveai/dsh-plugin-market-index'
import type { PublisherKeys } from '@moonweaveai/dsh-plugin-manager/signature'
import type { MarketRiskTag, MarketTrust } from './types.ts'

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
