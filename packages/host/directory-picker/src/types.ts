/**
 * Client-safe type surface of the directory-picking seam: what one browse level
 * looks like to a caller. Types only — no runtime code, and nothing here reaches
 * a Host-only symbol, so a Client compilation face reads exactly the signatures
 * the Host emits.
 *
 * @module @moonweaveai/orsus-host-directory-picker/types
 */

import type { WorkspaceLocation, WorkspaceLocationTarget } from '@moonweaveai/orsus-workspace/types'

export type { WorkspaceLocation, WorkspaceLocationTarget }

/** Last known connection readiness of a target device reported by `directoryPicker.listTargets`. */
export type DirectoryPickerTargetConnection = 'unknown' | 'ready' | 'connecting' | 'failed'

/** One browseable target computer/location in the directory picker. */
export interface DirectoryPickerTarget extends WorkspaceLocationTarget {
  /** Default starting directory path on the target when known from memory. */
  readonly defaultPath?: string | undefined
  /** Last known connection readiness of the target without inline probing. */
  readonly connection?: DirectoryPickerTargetConnection | undefined
}

/** Options accepted by `directoryPicker.list`. */
export interface DirectoryListOptions {
  /** When `true`, bypass any memory-kept listing and await a fresh scan. */
  readonly fresh?: boolean | undefined
}

/** One directory row: a listing child or a breadcrumb ancestor. */
export interface DirectoryEntry {
  /** Base name shown in a browser row (a root crumb carries its full path). */
  name: string
  /** Absolute path on the target — clients never join path segments themselves. */
  path: string
  /** Hidden by the target platform's convention (dot-prefixed on POSIX); the client owns whether to show it. */
  hidden: boolean
}

/** One directory level plus its ancestry, as a browse backend reports it. */
export interface DirectoryListing {
  /** Absolute path of the listed directory. */
  path: string
  /** The target account's home or default root directory (breadcrumb "Home" rooting). */
  home: string
  /**
   * Ancestor chain from the filesystem root to the listed directory
   * inclusive; every crumb is a jump target (crumb `hidden` is always false).
   */
  crumbs: DirectoryEntry[]
  /** Direct child directories, name-sorted; symlinks to directories included. */
  entries: DirectoryEntry[]
  /**
   * True when the backend cut `entries` at its complete-result bound: the
   * level has more child directories than reported, and the missing rows are
   * the name-sorted tail (hidden rows count toward the bound).
   */
  truncated: boolean
  /** Target location that produced this listing; omitted or `{ kind: 'host' }` for the Host filesystem. */
  location?: WorkspaceLocation
  /** `true` when answered from memory past its freshness TTL or while offline after a failed refresh. */
  stale?: boolean | undefined
  /** Epoch milliseconds when `entries` were read from the target filesystem. */
  fetchedAt?: number | undefined
  /** `true` when the latest refresh failed and the kept listing was retained in memory. */
  offline?: boolean | undefined
}
