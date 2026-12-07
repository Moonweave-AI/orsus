/** Publisher signature check of a package manifest's declared permissions, run before an installation is kept. */
import { createPublicKey, verify, type KeyObject } from 'node:crypto'
import { parsePermissions, parsePermissionsSignature, permissionsSigningPayload } from '@moonweaveai/cantilune-package-manifest'

/** Trusted publisher keys by publisher id. */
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
    let key: KeyObject
    try {
      key = createPublicKey({ key: Buffer.from(text, 'base64'), format: 'der', type: 'spki' })
    } catch (cause) {
      // createPublicKey fails only with an Error.
      throw new Error(`Publisher "${id}" has an unusable public key: ${(cause as Error).message}`, { cause })
    }
    if (key.asymmetricKeyType !== 'ed25519') throw new Error(`Publisher "${id}" has an unusable public key: not an ed25519 key`)
    keys.set(id, key)
  }
  return keys
}

/**
 * Decide whether a manifest carries a signature that fails against a trusted publisher's key. A manifest without
 * permissions or signature, or signed by a publisher outside the list, is not refused: only a signature that
 * claims a trusted publisher and does not verify, or cannot be read, means the package was altered.
 * @param manifest - the parsed `package.json`.
 * @param keys - trusted publisher keys.
 * @returns whether the installation must be refused.
 */
export function hasInvalidSignature(manifest: object, keys: PublisherKeys): boolean {
  const { name, version, dsh } = manifest as {
    name?: unknown
    version?: unknown
    dsh?: { permissions?: unknown; permissionsSignature?: unknown }
  }
  const declared = dsh?.permissionsSignature
  if (declared === undefined || dsh?.permissions === undefined || typeof name !== 'string' || typeof version !== 'string') return false
  try {
    const signature = parsePermissionsSignature(declared)
    const key = keys.get(signature.publisher)
    if (key === undefined) return false
    const payload = Buffer.from(permissionsSigningPayload(name, version, parsePermissions(dsh.permissions)), 'utf8')
    return !verify(null, payload, key, Buffer.from(signature.value, 'base64'))
  } catch {
    // An unreadable signature or permissions declaration cannot vouch for the package.
    return true
  }
}
