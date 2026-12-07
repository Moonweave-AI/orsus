/**
 * Labels of files the agent wrote, keyed by the filesystem that owns the path (the Host or one environment) and the
 * canonical path on it. `untrusted` labels are durable and never evicted; `internal` labels are kept in memory with a
 * fixed capacity.
 * @module @moonweaveai/cantilune-experimental-taint/files
 */

import { readlinkSync, realpathSync, statSync } from 'node:fs'
import { basename, dirname, join, resolve, sep } from 'node:path'
import { z } from 'zod'
import { defineDomain, domainTable, type Domain } from '@moonweaveai/cantilune-storage-domain'
import type { TaintLevel } from './types.ts'

/**
 * Storage domain `taint_file`: files and directory trees that hold untrusted content. A key is `f` for a file or `t`
 * for a tree, the filesystem scope, and the canonical path, separated by NUL.
 */
export const taintFileDomainSpec = defineDomain({
  name: 'taint_file',
  version: 1,
  tables: {
    untrusted: domainTable<string, boolean>(z.boolean()),
  },
})

/** Opened `taint_file` domain. */
export type TaintFileDomain = Domain<typeof taintFileDomainSpec>

/** Scope of paths on the Host's own filesystem. */
export const HOST_SCOPE = 'host'

/** Most symbolic links followed while resolving a dangling link chain. */
const MAX_DANGLING_LINKS = 8

/** Result of resolving a Host path for classification. */
export interface HostPathResolution {
  /** Canonical path, as {@link canonicalPath} returns it. */
  readonly path: string
  /** False when a link cycle, an unreadable component or a dangling chain longer than the resolver follows leaves the target unknown. */
  readonly complete: boolean
}

/**
 * The path with every symbolic link of its existing part resolved on the Host, and each existing component in the case
 * the volume stores it (a case-insensitive volume reports the true on-disk case); the missing tail is kept as written.
 * A dangling symbolic link is followed to its missing target, so a write through it is classified by the path it creates.
 * Call it only for a path the Host filesystem owns: an environment path names a file the Host cannot see.
 * @param path - absolute Host path.
 * @returns the canonical path, so an alias of a file names the same label.
 */
export function canonicalPath(path: string): string {
  return resolveHostPath(path).path
}

/**
 * {@link canonicalPath} with whether resolution finished; a caller that classifies writes treats an incomplete result as
 * unknown and asks.
 * @param path - absolute Host path.
 * @returns the canonical path and whether every dangling link in it was followed.
 */
export function resolveHostPath(path: string): HostPathResolution {
  return canonicalPathFollowing(path, 0)
}

function canonicalPathFollowing(path: string, links: number): HostPathResolution {
  const tail: string[] = []
  let current = path
  for (;;) {
    try {
      return { path: join(realpathSync.native(current), ...tail.reverse()), complete: true }
    } catch (error) {
      // The path or an ancestor does not exist yet; the nearest existing ancestor names the directory it will live in.
      // Any other failure (a link cycle, a permission error) leaves the target unknown, so the caller asks.
      if (!(error instanceof Error) || !('code' in error) || (error.code !== 'ENOENT' && error.code !== 'ENOTDIR')) {
        return { path, complete: false }
      }
      const target = danglingTarget(current)
      if (target !== undefined) {
        if (links >= MAX_DANGLING_LINKS) return { path: join(current, ...tail.reverse()), complete: false }
        const base = canonicalPathFollowing(target, links + 1)
        return { path: join(base.path, ...tail.reverse()), complete: base.complete }
      }
      tail.push(basename(current))
      current = dirname(current)
    }
  }
}

/** Absolute target of `path` when it is a symbolic link, else undefined. */
function danglingTarget(path: string): string | undefined {
  try {
    return resolve(dirname(path), readlinkSync(path))
  } catch {
    // `path` is missing or is not a symbolic link; the caller walks to its parent.
    return undefined
  }
}

/** Code points that HFS+ and some casefolding volumes drop from names (Unicode Default_Ignorable_Code_Point). */
const DEFAULT_IGNORABLE = /\p{Default_Ignorable_Code_Point}/gu

/**
 * Folds one path segment so that spellings a supported filesystem treats as one name compare equal: default-ignorable
 * code points are removed (HFS+ ignores U+200C to U+200F, U+202A to U+202E, U+206A to U+206F and U+FEFF), then NFKC
 * normalization (HFS+ and APFS compare canonically equivalent forms, NTFS and ext4 casefold compatibility forms such as
 * fullwidth letters), full case folding through `toUpperCase().toLowerCase()` (U+017F and U+212A fold to `s` and `k`, as
 * on APFS and NTFS), and a second normalization. It over-approximates, so a different directory on a stricter
 * filesystem costs only an extra approval.
 * @param segment - one path component.
 * @returns the folded component.
 */
export function foldSegment(segment: string): string {
  const folded = segment.replace(DEFAULT_IGNORABLE, '').normalize('NFKC').toUpperCase().toLowerCase().normalize('NFKC')
  return folded.replace(DEFAULT_IGNORABLE, '')
}

/**
 * Whether `path`, or an existing ancestor of it, is the same filesystem object (device and inode) as one of `roots`.
 * The volume resolves every spelling of a name to one object, so this catches a spelling that no folding rule lists.
 * @param path - absolute Host path; it need not exist.
 * @param roots - directories to compare with; a missing one is skipped.
 * @returns whether the path lies inside or equals an existing root.
 */
export function isInsideExistingRoot(path: string, roots: readonly string[]): boolean {
  const identities = new Set<string>()
  for (const root of roots) {
    const identity = identityOf(root)
    if (identity !== undefined) identities.add(identity)
  }
  if (identities.size === 0) return false
  for (let current = path; ; current = dirname(current)) {
    const identity = identityOf(current)
    if (identity !== undefined && identities.has(identity)) return true
    if (dirname(current) === current) return false
  }
}

function identityOf(path: string): string | undefined {
  try {
    const stats = statSync(path)
    return `${stats.dev}:${stats.ino}`
  } catch {
    // A missing path has no identity to match.
    return undefined
  }
}

const SEPARATOR = '\0'

function separatorOf(scope: string): string {
  return scope === HOST_SCOPE ? sep : '/'
}

function within(path: string, directory: string, separator: string): boolean {
  return path === directory || path.startsWith(directory.endsWith(separator) ? directory : `${directory}${separator}`)
}

/** Trust of file content by filesystem scope and canonical path. */
export class FileLabels {
  private readonly internal = new Map<string, true>()
  private readonly untrusted = new Set<string>()
  private readonly trees = new Set<string>()

  /**
   * @param capacity - most `internal` labels kept; the oldest is evicted at capacity and then reads as unlabeled.
   * @param domain - durable record of `untrusted` labels; its entries are loaded now.
   * @param report - receives a durable write that failed; the label still holds in memory.
   */
  constructor(
    private readonly capacity: number,
    private readonly domain: TaintFileDomain,
    private readonly report: (error: unknown) => void,
  ) {
    for (const [key, held] of domain.table('untrusted').entries()) {
      if (!held) continue
      if (key.startsWith(`t${SEPARATOR}`)) this.trees.add(key)
      else this.untrusted.add(key)
    }
  }

  private static fileKey(scope: string, path: string): string {
    return `f${SEPARATOR}${scope}${SEPARATOR}${path}`
  }

  private static treeKey(scope: string, path: string): string {
    return `t${SEPARATOR}${scope}${SEPARATOR}${path}`
  }

  /** Whether a tree label of the scope covers the path. */
  private covered(scope: string, path: string): boolean {
    const separator = separatorOf(scope)
    for (const key of this.trees) {
      const [, treeScope, root] = key.split(SEPARATOR)
      if (treeScope === scope && root !== undefined && within(path, root, separator)) return true
    }
    return false
  }

  /**
   * Read the label of one file.
   * @param scope - `host` or the environment scope that owns the path.
   * @param path - canonical path on that filesystem.
   * @returns `untrusted` or `internal` for a file the agent wrote, `untrusted` for a file under a directory a tainted shell
   * call may have written, or undefined when the agent did not write it or an `internal` label was evicted.
   */
  get(scope: string, path: string): TaintLevel | undefined {
    const key = FileLabels.fileKey(scope, path)
    if (this.untrusted.has(key)) return 'untrusted'
    if (this.internal.has(key)) return 'internal'
    return this.covered(scope, path) ? 'untrusted' : undefined
  }

  /**
   * Read the lowest label of the files the agent wrote under a directory.
   * @param scope - `host` or the environment scope that owns the path.
   * @param directory - canonical directory path.
   * @returns `untrusted` when any file below it is untrusted or a tree label lies below it, `internal` when only
   * internal labels are held, otherwise undefined.
   */
  lowestUnder(scope: string, directory: string): TaintLevel | undefined {
    const separator = separatorOf(scope)
    for (const key of this.trees) {
      const [, treeScope, root] = key.split(SEPARATOR)
      if (treeScope === scope && root !== undefined && within(root, directory, separator)) return 'untrusted'
    }
    const prefix = FileLabels.fileKey(scope, directory.endsWith(separator) ? directory : `${directory}${separator}`)
    for (const key of this.untrusted) if (key.startsWith(prefix)) return 'untrusted'
    for (const key of this.internal.keys()) if (key.startsWith(prefix)) return 'internal'
    return undefined
  }

  /**
   * Whether any file or directory tree is labeled untrusted.
   * @returns true when at least one untrusted label is held.
   */
  hasUntrusted(): boolean {
    return this.untrusted.size > 0 || this.trees.size > 0
  }

  /**
   * Record the label of a file after a write. A whole-file write takes the writer's label; a partial edit keeps the
   * lower of the old label and the writer's.
   * @param scope - `host` or the environment scope that owns the path.
   * @param path - canonical path.
   * @param written - trust of the content just written.
   * @param whole - whether the write replaced the whole file.
   */
  set(scope: string, path: string, written: TaintLevel, whole: boolean): void {
    const key = FileLabels.fileKey(scope, path)
    const untrusted = written === 'untrusted' || (!whole && (this.untrusted.has(key) || this.covered(scope, path)))
    if (untrusted) {
      this.internal.delete(key)
      if (this.untrusted.has(key)) return
      this.untrusted.add(key)
      this.persist(this.domain.table('untrusted').put(key, true))
      return
    }
    if (this.untrusted.delete(key)) this.persist(this.domain.table('untrusted').delete(key))
    this.internal.delete(key)
    this.internal.set(key, true)
    if (this.internal.size > this.capacity) {
      for (const oldest of this.internal.keys()) {
        this.internal.delete(oldest)
        break
      }
    }
  }

  /**
   * Record that a tainted shell or program call may have written any file under a directory. Every `internal` label
   * under it is dropped, so a file read there is untrusted until a clean whole-file write replaces it.
   * @param scope - `host` or the environment scope that owns the path.
   * @param directory - canonical directory path, usually the working directory.
   */
  taintTree(scope: string, directory: string): void {
    const separator = separatorOf(scope)
    const prefix = FileLabels.fileKey(scope, directory.endsWith(separator) ? directory : `${directory}${separator}`)
    for (const key of [...this.internal.keys()]) if (key.startsWith(prefix)) this.internal.delete(key)
    const key = FileLabels.treeKey(scope, directory)
    if (this.trees.has(key)) return
    this.trees.add(key)
    this.persist(this.domain.table('untrusted').put(key, true))
  }

  private persist(work: Promise<unknown>): void {
    work.catch((error: unknown) => { this.report(error) })
  }
}
