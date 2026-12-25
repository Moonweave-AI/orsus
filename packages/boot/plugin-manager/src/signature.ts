/** Publisher signature check of a package manifest's declared permissions, run before an installation is kept. */
import { createPublicKey, verify, type KeyObject } from 'node:crypto'
import { parsePermissions, parsePermissionsSignature, permissionsSigningPayload } from '@moonweaveai/orsus-package-manifest'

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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function hasInvalidBlockSignature(
  name: unknown,
  version: unknown,
  block: unknown,
  keys: PublisherKeys,
): boolean {
  if (!isRecord(block)) return false
  const declared = block['permissionsSignature']
  const permissions = block['permissions']
  if (declared === undefined || permissions === undefined || typeof name !== 'string' || typeof version !== 'string') return false
  try {
    const signature = parsePermissionsSignature(declared)
    const key = keys.get(signature.publisher)
    if (key === undefined) return false
    const payload = Buffer.from(permissionsSigningPayload(name, version, parsePermissions(permissions)), 'utf8')
    return !verify(null, payload, key, Buffer.from(signature.value, 'base64'))
  } catch {
    // An unreadable signature or permissions declaration cannot vouch for the package.
    return true
  }
}

/**
 * Decide whether a manifest carries a signature in either `orsus` or legacy `dsh` metadata that fails against
 * a trusted publisher's key. Each declared block is checked independently so an empty `orsus` object cannot
 * mask a tampered `orsus` signature. A manifest without permissions or signature, or signed by a publisher
 * outside the list, is not refused.
 * @param manifest - the parsed `package.json`.
 * @param keys - trusted publisher keys.
 * @returns whether the installation must be refused.
 */
export function hasInvalidSignature(manifest: object, keys: PublisherKeys): boolean {
  const { name, version, orsus, dsh: legacy } = manifest as {
    name?: unknown
    version?: unknown
    orsus?: unknown
    dsh?: unknown
  }
  return hasInvalidBlockSignature(name, version, orsus, keys)
    || hasInvalidBlockSignature(name, version, legacy, keys)
}
