/**
 * Rename, move and trash operations on entries of a linked project directory.
 * The host that serves the directory is the writer. Callers pass `/`-separated relative paths.
 * @module @moonweaveai/orsus-api-space-controller/src/project-files
 */

import { randomBytes } from 'node:crypto'
import { link, lstat, mkdir, unlink, writeFile } from 'node:fs/promises'
import { basename, join, sep } from 'node:path'
import { renameWithRetry } from '@moonweaveai/orsus-atomic-write'
import { ProjectCreateError, parentChain, projectCreateTarget, type ProjectCreateTarget } from './mount.ts'

/** Why an entry operation was refused or failed. */
export type ProjectEntryFailure = 'invalid-path' | 'missing-parent' | 'exists' | 'missing' | 'into-itself' | 'cross-device'
  | 'trash-unavailable' | 'failed'

/** A refused or failed rename, move or trash; `cause` carries the system error for `failed`. */
export class ProjectEntryError extends Error {
  /** Machine-readable reason the entry operation was refused or failed. */
  readonly reason: ProjectEntryFailure

  /**
   * @param reason - stable failure the controller maps to a Remote error.
   * @param options - system error that caused the failure.
   */
  constructor(reason: ProjectEntryFailure, options?: ErrorOptions) {
    super(`project entry operation was refused: ${reason}`, options)
    this.name = 'ProjectEntryError'
    this.reason = reason
  }
}

/** Where deleted entries go, resolved once from configuration. */
export interface TrashLocation {
  /** Directory that receives the entries. */
  readonly files: string
  /** Freedesktop `info` directory that records the original path, or null on platforms without one. */
  readonly info: string | null
}

/**
 * Resolve the trash directory for deleted project entries.
 * @param configured - configured directory; an empty string selects the platform's user trash.
 * @param platform - Node platform name.
 * @param home - the user's home directory.
 * @param dataHome - `XDG_DATA_HOME`, or an empty string when unset.
 * @returns the trash, or null on a platform with no user trash and no configured directory.
 */
export function resolveTrashLocation(configured: string, platform: NodeJS.Platform, home: string, dataHome: string): TrashLocation | null {
  if (configured !== '') return { files: configured, info: null }
  if (platform === 'darwin') return { files: join(home, '.Trash'), info: null }
  if (platform === 'linux') {
    const trash = join(dataHome === '' ? join(home, '.local', 'share') : dataHome, 'Trash')
    return { files: join(trash, 'files'), info: join(trash, 'info') }
  }
  return null
}

async function admit(root: string, relativePath: string, absent: 'missing' | 'missing-parent'): Promise<ProjectCreateTarget> {
  try {
    const target = await projectCreateTarget(root, relativePath)
    await parentChain(target)
    return target
  } catch (error) {
    const failure = entryError(error)
    // A parent directory that does not exist is the source or the destination being absent, depending on the role.
    throw failure instanceof ProjectEntryError && failure.reason === 'missing' ? new ProjectEntryError(absent, { cause: error }) : failure
  }
}

function entryError(cause: unknown): unknown {
  if (cause instanceof ProjectEntryError) return cause
  if (cause instanceof ProjectCreateError) {
    return new ProjectEntryError(cause.reason === 'exists' ? 'exists' : cause.reason === 'missing-parent' ? 'missing-parent'
      : cause.reason === 'invalid-path' ? 'invalid-path' : 'failed', { cause })
  }
  if (cause instanceof Error && 'code' in cause && 'syscall' in cause) {
    switch (cause.code) {
      case 'ENOENT': return new ProjectEntryError('missing', { cause })
      case 'EEXIST': case 'ENOTEMPTY': return new ProjectEntryError('exists', { cause })
      case 'EXDEV': return new ProjectEntryError('cross-device', { cause })
      case 'ENOTDIR': case 'ELOOP': case 'ENAMETOOLONG': case 'EINVAL': case 'EILSEQ': return new ProjectEntryError('invalid-path', { cause })
      default: return new ProjectEntryError('failed', { cause })
    }
  }
  return cause
}

async function exists(path: string): Promise<boolean> {
  try { await lstat(path) }
  catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return false
    throw error
  }
  return true
}

/**
 * Move a file or directory inside one linked project without replacing anything. A regular file moves with `link` then
 * `unlink`, so a destination created concurrently is never overwritten; a directory moves with `rename` after an
 * existence check, which an empty directory created in between can still satisfy.
 * @param root - linked project directory.
 * @param from - existing project-relative entry; never the project root.
 * @param to - new project-relative path whose parent directory exists.
 * @param authorize - synchronous grant check that runs immediately before the move; a thrown value publishes nothing.
 * @throws {ProjectEntryError} when either path is refused, the source is missing, the destination exists, a directory would
 * move into itself, or the filesystem refuses.
 */
export async function moveProjectEntry(root: string, from: string, to: string, authorize: () => void): Promise<void> {
  const source = await admit(root, from, 'missing')
  const destination = await admit(root, to, 'missing-parent')
  if (destination.absolute === source.absolute) throw new ProjectEntryError('invalid-path')
  if (destination.absolute.startsWith(`${source.absolute}${sep}`)) throw new ProjectEntryError('into-itself')
  try {
    const info = await lstat(source.absolute)
    if (await exists(destination.absolute)) throw new ProjectEntryError('exists')
    authorize()
    if (info.isFile()) {
      await link(source.absolute, destination.absolute)
      await unlink(source.absolute)
    } else await renameWithRetry(source.absolute, destination.absolute)
  } catch (error) { throw entryError(error) }
}

/**
 * Move one entry into the user's trash under a name that cannot collide with an earlier deletion, and record its original
 * path where the trash format has a place for it.
 * @param root - linked project directory.
 * @param relativePath - existing project-relative entry; never the project root.
 * @param trash - resolved trash, or null when this host has none.
 * @param authorize - synchronous grant check that runs immediately before the move.
 * @param now - deletion instant recorded in the trash information.
 * @returns the name the entry has inside the trash.
 * @throws {ProjectEntryError} `trash-unavailable` without a trash, `cross-device` when the trash is on another volume
 * (nothing is deleted), or the refusals of {@link moveProjectEntry}.
 */
export async function trashProjectEntry(root: string, relativePath: string, trash: TrashLocation | null,
  authorize: () => void, now: Date): Promise<string> {
  if (trash === null) throw new ProjectEntryError('trash-unavailable')
  const source = await admit(root, relativePath, 'missing')
  const stored = `${now.getTime().toString(36)}-${randomBytes(4).toString('hex')}-${basename(source.absolute)}`
  try {
    await lstat(source.absolute)
    await mkdir(trash.files, { recursive: true })
    authorize()
    if (trash.info !== null) {
      await mkdir(trash.info, { recursive: true })
      const record = `[Trash Info]\nPath=${encodeURI(source.absolute)}\nDeletionDate=${now.toISOString().slice(0, 19)}\n`
      await writeFile(join(trash.info, `${stored}.trashinfo`), record, { flag: 'wx' })
    }
    await renameWithRetry(source.absolute, join(trash.files, stored))
  } catch (error) {
    if (trash.info !== null) await unlink(join(trash.info, `${stored}.trashinfo`)).catch((cause: unknown) => { void cause })
    throw entryError(error)
  }
  return stored
}
