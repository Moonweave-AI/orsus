/**
 * Branded identifiers, lifecycle constants, and syntax checks shared by the service,
 * the durable schemas, and providers. Pure type vocabulary lives in `./types.ts`.
 * @module @moonweaveai/cantilune-experimental-environment/ids
 */

import { createHash } from 'node:crypto'
import { brandString, type Branded } from '@moonweaveai/cantilune-brand'

/** Identifies one persistent or ephemeral environment record. */
export type EnvironmentId = Branded<'EnvironmentId'>

/**
 * Brand an environment identifier.
 * @param value - environment id minted by the service or read from storage.
 * @returns the same string carrying the `EnvironmentId` brand.
 */
export function EnvironmentId(value: string): EnvironmentId {
  return brandString<EnvironmentId>(value)
}

/** Identifies one acquired environment lease. */
export type EnvironmentLeaseId = Branded<'EnvironmentLeaseId'>

/**
 * Brand an environment lease identifier.
 * @param value - lease id minted by the service or read from storage.
 * @returns the same string carrying the `EnvironmentLeaseId` brand.
 */
export function EnvironmentLeaseId(value: string): EnvironmentLeaseId {
  return brandString<EnvironmentLeaseId>(value)
}

/** Identifies one saved environment snapshot. */
export type EnvironmentSnapshotId = Branded<'EnvironmentSnapshotId'>

/**
 * Brand an environment snapshot identifier.
 * @param value - snapshot id minted by the service or read from storage.
 * @returns the same string carrying the `EnvironmentSnapshotId` brand.
 */
export function EnvironmentSnapshotId(value: string): EnvironmentSnapshotId {
  return brandString<EnvironmentSnapshotId>(value)
}

/** Identifies one active exclusive human input lease on an environment. */
export type EnvironmentInputLeaseToken = Branded<'EnvironmentInputLeaseToken'>

/**
 * Brand an exclusive input lease token.
 * @param value - opaque token minted by {@link EnvironmentService.beginExclusiveInput}.
 * @returns the same string carrying the `EnvironmentInputLeaseToken` brand.
 */
export function EnvironmentInputLeaseToken(value: string): EnvironmentInputLeaseToken {
  return brandString<EnvironmentInputLeaseToken>(value)
}

/**
 * Digest-pinned OCI image reference (for example `cantilune/env-core@sha256:...`),
 * or {@link HOST_IMAGE_REF} for same-world `host` environments.
 */
export type ImageRef = Branded<'ImageRef'>

/**
 * Brand a digest-pinned image reference. Callers reading unvalidated strings should
 * validate digest pinning first with {@link isDigestPinnedImageRef}.
 * @param value - digest-pinned image reference string.
 * @returns the same string carrying the `ImageRef` brand.
 */
export function ImageRef(value: string): ImageRef {
  return brandString<ImageRef>(value)
}

/** Canonical pinned sentinel image reference assigned to `host` environments. */
export const HOST_IMAGE_REF: ImageRef = ImageRef(
  'host@sha256:0000000000000000000000000000000000000000000000000000000000000000',
)

/**
 * Pattern matching a repository reference pinned by an OCI digest (`@sha256:<64 hex>` or
 * `@sha512:<128 hex>`). The repository starts with an alphanumeric character, so a
 * reference can never be read as a command-line option, and contains only OCI name characters.
 */
const DIGEST_PINNED_IMAGE_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._/:+-]*@(?:sha256:[0-9a-f]{64}|sha512:[0-9a-f]{128})$/

/**
 * Test whether a string is a syntactically digest-pinned image reference.
 * @param value - candidate image reference string.
 * @returns `true` when `value` names a repository with a lowercase `sha256` or `sha512` digest.
 */
export function isDigestPinnedImageRef(value: string): boolean {
  return DIGEST_PINNED_IMAGE_PATTERN.test(value)
}

/** Every lifecycle state an environment record can hold. */
export const ENVIRONMENT_STATES = [
  'provisioning',
  'running',
  'suspended',
  'stopped',
  'destroyed',
  'failed',
] as const

/** Durable lifecycle state of an environment. */
export type EnvironmentState = (typeof ENVIRONMENT_STATES)[number]

/**
 * Action classes before which the service can snapshot an environment automatically. The list is closed so a
 * misspelled class in `snapshotBeforeActions` fails at load instead of never firing.
 */
export const SNAPSHOT_ACTION_CLASSES = [
  'environment-widen',
  'environment-destroy',
  'egress-widen',
  'capability-install',
] as const

/** One action class from {@link SNAPSHOT_ACTION_CLASSES}. */
export type SnapshotActionClass = (typeof SNAPSHOT_ACTION_CLASSES)[number]

/** Every owner kind that can own an environment. */
export const ENVIRONMENT_OWNER_KINDS = ['resident', 'session', 'project', 'human'] as const

/** Mount-path prefixes that belong to the helper, its stream sockets, and egress sockets inside an environment. */
const RESERVED_MOUNT_PREFIXES: readonly string[] = [
  '/opt/cantilune',
  '/run/cantilune-helper',
  '/run/cantilune-egress',
]

/**
 * Pattern of a logical volume name. A leading `/` or `.` is rejected so a name is never
 * read as a host path by a provider that passes it to a container runtime as `name:mountPath`.
 */
const VOLUME_NAME_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/

/**
 * Test whether a string is a valid logical volume name.
 * @param name - candidate volume name.
 * @returns `true` for names of letters, digits, `_`, `.`, and `-` that start with a letter or digit.
 */
export function isValidVolumeName(name: string): boolean {
  return VOLUME_NAME_PATTERN.test(name)
}

/**
 * Qualify a logical volume name with its owner so two owners never share it and one owner's environments always do.
 * @param owner - owner kind and id; the id is hashed, so any id text yields a valid volume name.
 * @param name - logical volume name.
 * @returns `<name>.o-<kind>-<16 hex>`; a name that already carries this owner's suffix is returned unchanged.
 */
export function ownerScopedVolumeName(owner: { readonly kind: string; readonly id: string }, name: string): string {
  const suffix = `.o-${owner.kind}-${createHash('sha256').update(owner.id).digest('hex').slice(0, 16)}`
  return name.endsWith(suffix) ? name : `${name}${suffix}`
}

function hasControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index)
    if (code <= 0x1f || code === 0x7f) return true
  }
  return false
}

/**
 * Explain why a volume mount path is not acceptable.
 * @param mountPath - candidate absolute POSIX path inside the environment.
 * @returns a reason, or `undefined` when the path is absolute, normalized (no `.`, `..`, empty
 * segments, or trailing slash), contains no control characters, is not the root, and neither lies
 * inside nor shadows a reserved directory (`/opt/cantilune`, `/run/cantilune-helper`, `/run/cantilune-egress`).
 */
export function volumeMountPathProblem(mountPath: string): string | undefined {
  if (!mountPath.startsWith('/')) return 'must be an absolute path starting with \'/\''
  if (hasControlCharacter(mountPath)) return 'must not contain control characters'
  if (mountPath === '/') return 'must not be the filesystem root'
  const segments = mountPath.slice(1).split('/')
  if (segments.some(segment => segment === '' || segment === '.' || segment === '..')) {
    return 'must be normalized: no empty, \'.\', or \'..\' segments and no trailing slash'
  }
  const reserved = RESERVED_MOUNT_PREFIXES.find(prefix => mountPath === prefix || mountPath.startsWith(`${prefix}/`))
  if (reserved !== undefined) return `must not be inside the reserved directory ${reserved}`
  const shadowed = RESERVED_MOUNT_PREFIXES.find(prefix => prefix.startsWith(`${mountPath}/`))
  if (shadowed !== undefined) return `must not be an ancestor of the reserved directory ${shadowed}`
  return undefined
}
