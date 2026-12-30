/**
 * Service Definition for `ctx.workspaceLocationResolver`: resolves any {@link WorkspaceLocation}
 * (Host, remote SSH host, or isolated Agent Computer) to its active `FileSystem`, optional
 * `SubprocessRuntime`, target platform, and default root path, and serves memory-kept target
 * and directory listings.
 * @module @moonweaveai/orsus-workspace/src/location
 */

import type { FileSystem } from '@moonweaveai/orsus-fs'
import type { SubprocessRuntime } from '@moonweaveai/orsus-subprocess'
import type { WorkspaceLocation, WorkspaceLocationTarget } from './types.ts'

/** Last known connection readiness of a browseable {@link WorkspaceLocationTarget}, reported without inline probing. */
export type WorkspaceLocationTargetConnection = 'unknown' | 'ready' | 'connecting' | 'failed'

/** Browseable target descriptor carrying its memory-known default folder and connection readiness. */
export interface ListedWorkspaceLocationTarget extends WorkspaceLocationTarget {
  /**
   * Default starting directory path on the target when known without connecting
   * (for example SSH `remoteWorkdir` or container `/workspace`).
   */
  readonly defaultPath?: string | undefined
  /** Last known connection readiness of the target. */
  readonly connection: WorkspaceLocationTargetConnection
}

/** Options accepted by {@link WorkspaceLocationResolver.listDirectory}. */
export interface WorkspaceLocationListDirectoryOptions {
  /** When `true`, bypass the memory cache and await a fresh single-flight directory read. */
  readonly fresh?: boolean | undefined
  /** Optional caller cancellation signal; aborting one caller never cancels a shared refresh for other callers. */
  readonly signal?: AbortSignal | undefined
}

/** One direct child entry returned by {@link WorkspaceLocationResolver.listDirectory}. */
export interface WorkspaceLocationDirectoryEntry {
  /** Basename inside the listed directory. */
  readonly name: string
  /** Entry kind (`'file'`, `'directory'`, or `'other'`). */
  readonly type: 'file' | 'directory' | 'other'
  /** Canonical or target-joined absolute path of the entry on the target platform. */
  readonly path: string
  /** Byte size when reported for a regular file. */
  readonly size?: number | undefined
  /** Opaque freshness/mtime version token when reported by the target filesystem. */
  readonly version?: string | undefined
}

/** Kept directory listing snapshot returned by {@link WorkspaceLocationResolver.listDirectory}. */
export interface WorkspaceLocationDirectoryListing {
  /** Canonical or normalized absolute path of the listed directory on the target. */
  readonly path: string
  /** Target home or default root directory when known. */
  readonly home?: string | undefined
  /** Target OS platform (`'win32'`, `'linux'`, `'darwin'`). */
  readonly platform?: NodeJS.Platform | undefined
  /** Direct child entries in stable name order, bounded by the resolver's entry cap. */
  readonly entries: readonly WorkspaceLocationDirectoryEntry[]
  /** Whether the entry cap omitted trailing entries. */
  readonly truncated?: boolean | undefined
  /** `true` when answered from memory past its freshness TTL or while offline after a failed refresh. */
  readonly stale: boolean
  /** Epoch milliseconds when `entries` were read from the target filesystem. */
  readonly fetchedAt: number
  /** `true` when the latest refresh failed and the last known listing was retained in memory. */
  readonly offline?: boolean | undefined
}

/** Active runtime handles resolved for one {@link WorkspaceLocation}. */
export interface ResolvedWorkspaceLocation {
  /** Filesystem operating in the target location's world. */
  readonly fs: FileSystem
  /** Optional subprocess runtime operating in the target location's world. */
  readonly subprocess?: SubprocessRuntime | undefined
  /** Target OS platform (`'win32'` only for a Windows Host; `'linux'`/`'darwin'` for remote/container targets). */
  readonly platform: NodeJS.Platform
  /** Default starting directory path on the target (for example Host home dir or remote `/workspace`). */
  readonly defaultRootPath: string
  /** Optional cleanup hook releasing any lease acquired for this resolution. */
  readonly release?: (() => Promise<void>) | undefined
}

/** Host service resolving {@link WorkspaceLocation} descriptors and serving kept target and directory listings. */
export interface WorkspaceLocationResolver {
  /**
   * Resolve a {@link WorkspaceLocation} to its live `FileSystem`, optional `SubprocessRuntime`, and root path.
   * Callers MUST invoke `resolved.release?.()` once finished when present.
   * @param location - target location descriptor.
   * @param signal - optional cancellation signal.
   * @returns resolved filesystem and runtime handles for the target location.
   */
  resolve(location: WorkspaceLocation, signal?: AbortSignal): Promise<ResolvedWorkspaceLocation>

  /**
   * List available remote and isolated targets (SSH hosts, Agent Computers) from memory without probing or connecting.
   * @param signal - optional cancellation signal.
   * @returns ordered target descriptors with `defaultPath` and `connection`.
   */
  listTargets?(signal?: AbortSignal): Promise<readonly ListedWorkspaceLocationTarget[]>

  /**
   * Subscribe to changes in the target list produced by {@link listTargets}.
   * @param listener - invoked whenever target availability, connection state, or discovery metadata changes.
   * @returns disposer removing `listener`.
   */
  onTargetsChanged?(listener: () => void): () => void

  /**
   * Read or return a kept directory listing for `location` and `path`.
   * A kept listing answers from memory at once and refreshes behind when past its TTL unless `options.fresh === true`.
   * When a refresh fails and a previous listing exists, the previous listing is returned with `stale: true`,
   * `offline: true`, and its original `fetchedAt`.
   * @param location - target location descriptor.
   * @param path - absolute directory path on the target; `undefined` selects the target's default root/home.
   * @param options - optional `fresh` bypass and per-caller `signal`.
   * @returns kept or freshly read directory listing.
   */
  listDirectory?(
    location: WorkspaceLocation,
    path?: string,
    options?: WorkspaceLocationListDirectoryOptions,
  ): Promise<WorkspaceLocationDirectoryListing>

  /**
   * Synchronously inspect a kept directory listing in memory without starting any I/O or background refresh.
   * @param location - target location descriptor.
   * @param path - absolute directory path on the target; `undefined` selects the target's default root/home.
   * @returns the kept listing snapshot if present in memory, or `undefined`.
   */
  peekDirectory?(
    location: WorkspaceLocation,
    path?: string,
  ): WorkspaceLocationDirectoryListing | undefined

  /**
   * Invalidate kept directory listings affected by a mutation on `location` (create, write, upload, rename, delete),
   * or clear every kept listing for `location` when `paths` is omitted.
   * @param location - target location whose cached listings changed.
   * @param paths - affected entry or directory paths; omit to clear all kept listings for `location`.
   */
  invalidateDirectory?(location: WorkspaceLocation, paths?: readonly string[]): void
}

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Optional resolver mapping remote SSH and Agent Computer WorkspaceLocations to live runtimes and kept listings. */
    workspaceLocationResolver?: WorkspaceLocationResolver
  }
}
