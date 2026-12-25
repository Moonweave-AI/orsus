/**
 * Validation, signing payload and version comparison of the declared package permissions.
 * Signature verification needs a publisher key list and lives with the reader that owns it.
 * @module @moonweaveai/orsus-package-manifest/permissions
 */
import type { OrsusPermissionsManifest, OrsusPermissionsSignature } from './types.ts'

/** The change from one version's declared permissions to another's. */
export interface PermissionsDiff {
  /** The effect changed to `write`, a widening the person must review. */
  readonly effectRaised: boolean
  /** The effect changed to `read`. */
  readonly effectLowered: boolean
  readonly domainsAdded: readonly string[]
  readonly domainsRemoved: readonly string[]
  readonly dataDestinationsAdded: readonly string[]
  readonly dataDestinationsRemoved: readonly string[]
  /** Secret access was added. */
  readonly secretsAdded: boolean
  /** Secret access was removed. */
  readonly secretsRemoved: boolean
  /** Any addition or a raised effect: the update asks for more than the installed version had. */
  readonly widened: boolean
  /** No field differs. */
  readonly unchanged: boolean
}

const DOMAIN = /^(?:\*\.)?[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*$/u
const DESTINATION = /^[a-z0-9][a-z0-9.:_*-]*$/u

function names(value: unknown, field: string, pattern: RegExp): string[] {
  if (!Array.isArray(value)) throw new TypeError(`${field} must be an array`)
  const result = value.map((item) => {
    if (typeof item !== 'string' || !pattern.test(item)) throw new TypeError(`${field} holds an invalid entry`)
    return item
  })
  if (new Set(result).size !== result.length) throw new TypeError(`${field} must not repeat an entry`)
  return result.sort()
}

/**
 * Validate an `orsus.permissions` value.
 * @param value - the parsed JSON member.
 * @returns the permissions with sorted lists.
 * @throws {TypeError} naming the first violated rule.
 */
export function parsePermissions(value: unknown): OrsusPermissionsManifest {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new TypeError('permissions must be an object')
  const record = value as Record<string, unknown>
  if (record.effect !== 'read' && record.effect !== 'write') throw new TypeError('effect must be "read" or "write"')
  if (typeof record.secrets !== 'boolean') throw new TypeError('secrets must be a boolean')
  return {
    effect: record.effect,
    domains: names(record.domains, 'domains', DOMAIN),
    dataDestinations: names(record.dataDestinations, 'dataDestinations', DESTINATION),
    secrets: record.secrets,
  }
}

/**
 * Validate an `orsus.permissionsSignature` value.
 * @param value - the parsed JSON member.
 * @returns the signature record.
 * @throws {TypeError} naming the first violated rule.
 */
export function parsePermissionsSignature(value: unknown): OrsusPermissionsSignature {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new TypeError('signature must be an object')
  const record = value as Record<string, unknown>
  if (typeof record.publisher !== 'string' || record.publisher === '') throw new TypeError('publisher must be a non-empty string')
  if (record.algorithm !== 'ed25519') throw new TypeError('algorithm must be "ed25519"')
  if (typeof record.value !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/u.test(record.value)) throw new TypeError('value must be base64')
  return { publisher: record.publisher, algorithm: 'ed25519', value: record.value }
}

/**
 * The exact text a publisher signs: canonical JSON with a fixed member order, so every reader derives the same bytes.
 * @param name - package name.
 * @param version - exact package version.
 * @param permissions - validated permissions, whose lists are sorted.
 * @returns the string to encode as UTF-8 and sign or verify.
 */
export function permissionsSigningPayload(name: string, version: string, permissions: OrsusPermissionsManifest): string {
  return JSON.stringify({
    name, version,
    permissions: {
      effect: permissions.effect, domains: permissions.domains,
      dataDestinations: permissions.dataDestinations, secrets: permissions.secrets,
    },
  })
}

function added(before: readonly string[], after: readonly string[]): string[] {
  return after.filter(item => !before.includes(item))
}

/**
 * Compare the permissions of an installed version with those of its update target.
 * A version without a declaration counts as the narrowest one on either side.
 * @param before - installed version's permissions, or undefined when it declared none.
 * @param after - target version's permissions, or undefined when it declares none.
 * @returns the differences and whether the target asks for more.
 */
export function diffPermissions(
  before: OrsusPermissionsManifest | undefined, after: OrsusPermissionsManifest | undefined,
): PermissionsDiff {
  const narrowest: OrsusPermissionsManifest = { effect: 'read', domains: [], dataDestinations: [], secrets: false }
  const from = before ?? narrowest
  const to = after ?? narrowest
  const domainsAdded = added(from.domains, to.domains)
  const dataDestinationsAdded = added(from.dataDestinations, to.dataDestinations)
  const effectRaised = from.effect === 'read' && to.effect === 'write'
  const secretsAdded = !from.secrets && to.secrets
  const diff = {
    effectRaised, effectLowered: from.effect === 'write' && to.effect === 'read',
    domainsAdded, domainsRemoved: added(to.domains, from.domains),
    dataDestinationsAdded, dataDestinationsRemoved: added(to.dataDestinations, from.dataDestinations),
    secretsAdded, secretsRemoved: from.secrets && !to.secrets,
  }
  const widened = effectRaised || secretsAdded || domainsAdded.length > 0 || dataDestinationsAdded.length > 0
  return { ...diff, widened, unchanged: !widened && !diff.effectLowered && !diff.secretsRemoved
    && diff.domainsRemoved.length === 0 && diff.dataDestinationsRemoved.length === 0 }
}
