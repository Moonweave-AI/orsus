/**
 * Path canonicalization for workspace identity.
 * @module @moonweaveai/orsus-workspace/src/paths
 */

import { realpath } from 'node:fs/promises'
import { posix, win32 } from 'node:path'
import type { WorkspaceLocation } from './types.ts'

/**
 * Determine the path-semantics platform for a {@link WorkspaceLocation}.
 * Only `{ kind: 'host' }` on Windows uses `win32` semantics; SSH and container
 * environments always use POSIX semantics.
 * @param location - target Workspace location (defaults to `{ kind: 'host' }`).
 * @param hostPlatform - Host platform; injectable for deterministic tests.
 * @returns `'win32'` only for a Windows Host location, otherwise a POSIX platform.
 */
export function platformForLocation(
  location?: WorkspaceLocation,
  hostPlatform: NodeJS.Platform = process.platform,
): NodeJS.Platform {
  if (location === undefined || location.kind === 'host') return hostPlatform
  return 'linux'
}

/**
 * Normalize a Workspace path according to its target location's platform semantics.
 * @param path - candidate Workspace path.
 * @param location - target Workspace location (defaults to `{ kind: 'host' }`).
 * @param hostPlatform - Host platform; injectable for deterministic tests.
 * @returns normalized path using `win32` for Windows Host or `posix` for remote/POSIX targets.
 */
export function normalizeWorkspacePath(
  path: string,
  location?: WorkspaceLocation,
  hostPlatform: NodeJS.Platform = process.platform,
): string {
  const platform = platformForLocation(location, hostPlatform)
  if (platform === 'win32') return win32.normalize(path)
  const normalized = posix.normalize(path)
  return normalized.length > 1 && normalized.endsWith('/') ? normalized.slice(0, -1) : normalized
}

/**
 * Build a stable uniqueness key for a `(location, canonicalPath)` pair so remote
 * `/workspace` paths on distinct SSH hosts or containers never collide with each other or Host.
 * @param path - canonical path.
 * @param location - target Workspace location.
 * @returns deterministic composite key.
 */
export function workspaceLocationKey(path: string, location?: WorkspaceLocation): string {
  if (location === undefined || location.kind === 'host') return `host:${path}`
  if (location.kind === 'ssh') return `ssh:${location.profileId}:${path}`
  return `environment:${location.environmentId}:${path}`
}

/**
 * Check whether a path names one fixed Host location without process cwd or
 * current-drive resolution.
 * @param path - Candidate Workspace path.
 * @param platform - Host platform; injectable for deterministic path tests.
 * @returns Whether the path is fully qualified on that platform.
 */
export function fullyQualifiedWorkspacePath(
  path: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (platform !== 'win32') return posix.isAbsolute(path)
  const root = win32.parse(path).root
  return win32.isAbsolute(path) && root !== '\\' && root !== '/'
}

/**
 * Derive a non-empty default title from a canonical Workspace path.
 * @param path - Canonical Workspace path.
 * @param platform - Host platform; injectable for deterministic path tests.
 * @returns The final segment when present, otherwise the complete root spelling.
 */
export function defaultWorkspaceTitle(
  path: string,
  platform: NodeJS.Platform = process.platform,
): string {
  const pathApi = platform === 'win32' ? win32 : posix
  return pathApi.basename(path) || pathApi.parse(path).root
}

/**
 * Canonicalize a fully qualified directory path via `fs.realpath`: trailing
 * slashes, `..` segments, and symlinks are all resolved. This is the ONE
 * uniqueness canon of the package — workspace paths are stored canonicalized,
 * uniqueness is string equality of canonicalized paths (a symlink to an
 * existing workspace's directory collides), and attach-time session `cwd`
 * checks go through the same canon. Relative paths reject before `realpath` can
 * resolve them from the Host cwd or current Windows drive. A path that does not
 * exist rejects with the original `ENOENT` — this is `create`'s reject path (a
 * workspace must point at an existing directory).
 * @param path - The path to canonicalize.
 * @returns the canonical absolute path.
 */
export async function realpathNormalize(path: string): Promise<string> {
  if (!fullyQualifiedWorkspacePath(path)) {
    throw new TypeError(`Workspace path is not fully qualified: '${path}'`)
  }
  return await realpath(path)
}

// HFS+ ignores these format characters anywhere in a name.
const hfsIgnorable = /[\u200c-\u200f\u202a-\u202e\u206a-\u206f\ufeff]/gu

// Besides HFS+, Windows resolves trailing dots, trailing spaces, stream suffixes, and the short name to `.git`.
function isRepositoryMetadata(name: string): boolean {
  const base = name.replace(hfsIgnorable, '').replace(/:.*$/su, '').replace(/[. ]+$/u, '').toLowerCase()
  return base === '.git' || base === 'git~1'
}

/**
 * Whether any segment of a relative path names Git metadata on some supported filesystem: `.git` in
 * any letter case, with code points HFS+ ignores, or as a Windows alias. Both `/` and `\` separate
 * segments. The check is lexical, so callers that follow links also pass the resolved relative path.
 * @param relativePath - path below a project root.
 * @returns true when a project write through this path must be refused.
 */
export function namesRepositoryMetadata(relativePath: string): boolean {
  return relativePath.split(/[\\/]/u).some(isRepositoryMetadata)
}
