/** Publisher signature verification and the risk tags derived from verified permissions. */
import { verify } from 'node:crypto'
import type { DshPermissionsManifest } from '@moonweaveai/cantilune-package-manifest'
import type { MarketVersion } from '@moonweaveai/cantilune-plugin-market-index'
import type { PublisherKeys } from '@moonweaveai/cantilune-plugin-manager/signature'
import type { MarketRiskTag, MarketTrust } from './types.ts'

/**
 * Build the canonical JSON payload a publisher signs for a market listing version, binding package name, version,
 * declared permissions, install source, and content digest together so an index cannot swap the source or commit
 * without invalidating the signature.
 * @param name - the plugin's package name.
 * @param version - the version record carrying `version`, `source`, and validated `permissions`.
 * @returns canonical UTF-8 JSON string to sign or verify.
 */
export function marketSigningPayload(
  name: string,
  version: Pick<MarketVersion, 'version' | 'source'> & { readonly permissions: DshPermissionsManifest },
): string {
  const { permissions, source } = version
  const canonicalSource = source.type === 'git'
    ? { type: 'git', url: source.url, commit: source.commit, path: source.path ?? null }
    : { type: 'npm', registry: source.registry ?? null }
  const digest = source.type === 'git' ? `git:${source.commit}` : null
  return JSON.stringify({
    name,
    version: version.version,
    permissions: {
      effect: permissions.effect,
      domains: [...permissions.domains].sort(),
      dataDestinations: [...permissions.dataDestinations].sort(),
      secrets: permissions.secrets,
    },
    source: canonicalSource,
    digest,
  })
}

/**
 * Decide how far a version's declared permissions and install source can be trusted.
 * @param name - the plugin's package name.
 * @param version - the version record from the index.
 * @param publishers - imported trusted publisher keys.
 * @returns `verified` only when the signature matches the name, version, permissions, install source, and content
 *   digest under a trusted publisher's key; `unsigned` without permissions or signature; `unknown-publisher` for a
 *   publisher outside the list; `invalid` for a signature that does not verify.
 */
export function trustOf(name: string, version: MarketVersion, publishers: PublisherKeys): MarketTrust {
  const { permissions, permissionsSignature: signature } = version
  if (permissions === undefined || signature === undefined) return 'unsigned'
  const key = publishers.get(signature.publisher)
  if (key === undefined) return 'unknown-publisher'
  const payload = Buffer.from(marketSigningPayload(name, { version: version.version, source: version.source, permissions }), 'utf8')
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
