/**
 * Bounded before/after listing of an environment workspace, so a consumer can name the files a period of activity
 * created, changed, or removed without reading file contents.
 * @module @moonweaveai/cantilune-experimental-environment/workspace-changes
 */

import type { FileSystem } from '@moonweaveai/cantilune-fs'

/** Limits of one workspace listing. */
export interface WorkspaceListingLimits {
  /** Most entries (files and directories) the listing visits before it stops and reports itself truncated. */
  readonly maxEntries: number
  /** Deepest directory level listed; the workspace root is level 0. */
  readonly maxDepth: number
  /** Directory names that are not entered, at any level. */
  readonly ignoredDirectories: readonly string[]
}

/** Files of a workspace at one moment, keyed by path relative to the workspace root. */
export interface WorkspaceListing {
  /** Freshness token and size of each file; compared only for equality, never shown. */
  readonly files: ReadonlyMap<string, string>
  /** Whether an unreadable directory or a scanning limit made the listing incomplete. */
  readonly truncated: boolean
}

/** Files that differ between two listings. */
export interface WorkspaceChanges {
  /** Paths present only after, if the baseline was complete. */
  readonly created: readonly string[]
  /** Paths present in both whose freshness token or size differs. */
  readonly changed: readonly string[]
  /** Paths present only before, if the final listing was complete. */
  readonly removed: readonly string[]
  /** Whether either listing was incomplete and some changes cannot be inferred. */
  readonly truncated: boolean
}

/**
 * List the files under a workspace directory, breadth first.
 * @param fs - filesystem of the environment, as {@link EnvironmentBindings.filesystemOf} returns.
 * @param root - absolute workspace path inside the environment.
 * @param limits - bounds of the listing.
 * @param signal - cancels the listing.
 * @returns the files seen; a directory that cannot be listed is skipped and marks the listing truncated.
 */
export async function listWorkspace(
  fs: FileSystem, root: string, limits: WorkspaceListingLimits, signal: AbortSignal,
): Promise<WorkspaceListing> {
  const files = new Map<string, string>()
  let visited = 0
  let truncated = false
  let level = [{ prefix: '', target: await fs.resolve(root, { signal }) }]
  for (let depth = 0; level.length > 0 && depth <= limits.maxDepth; depth += 1) {
    const next: typeof level = []
    for (const directory of level) {
      signal.throwIfAborted()
      let entries: Awaited<ReturnType<FileSystem['listDir']>>
      try {
        entries = await fs.listDir(directory.target, signal)
      } catch (error) {
        if (signal.aborted) throw error
        // An unreadable directory only narrows the listing; the result says so through `truncated`.
        truncated = true
        continue
      }
      for (const entry of entries) {
        if (visited >= limits.maxEntries) return { files, truncated: true }
        visited += 1
        const path = `${directory.prefix}${entry.name}`
        if (entry.type === 'file') files.set(path, `${String(entry.version)}:${entry.size ?? ''}`)
        else if (entry.type === 'directory' && !limits.ignoredDirectories.includes(entry.name)) {
          if (depth < limits.maxDepth) next.push({ prefix: `${path}/`, target: entry.target })
          else truncated = true
        }
      }
    }
    level = next
  }
  return { files, truncated }
}

/**
 * Compare two listings.
 * @param before - the earlier listing.
 * @param after - the later listing.
 * @returns confirmed paths in sorted order. Absence in an incomplete listing does not establish creation or removal.
 */
export function diffWorkspace(before: WorkspaceListing, after: WorkspaceListing): WorkspaceChanges {
  const created: string[] = []
  const changed: string[] = []
  for (const [path, token] of after.files) {
    const earlier = before.files.get(path)
    if (earlier === undefined) {
      if (!before.truncated) created.push(path)
    } else if (earlier !== token) changed.push(path)
  }
  const removed = after.truncated ? [] : [...before.files.keys()].filter(path => !after.files.has(path))
  return { created: created.sort(), changed: changed.sort(), removed: removed.sort(), truncated: before.truncated || after.truncated }
}
