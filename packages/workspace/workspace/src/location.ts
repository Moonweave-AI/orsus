/**
 * Service Definition for `ctx.workspaceLocationResolver`: resolves any {@link WorkspaceLocation}
 * (Host, remote SSH host, or isolated Agent Computer) to its active `FileSystem`, optional
 * `SubprocessRuntime`, target platform, and default root path.
 * @module @moonweaveai/orsus-workspace/src/location
 */

import type { FileSystem } from '@moonweaveai/orsus-fs'
import type { SubprocessRuntime } from '@moonweaveai/orsus-subprocess'
import type { WorkspaceLocation, WorkspaceLocationTarget } from './types.ts'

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

/** Host service resolving {@link WorkspaceLocation} descriptors and listing available targets. */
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
   * List available remote and isolated targets (SSH hosts, Agent Computers) for directory pickers.
   * @param signal - optional cancellation signal.
   * @returns ordered target descriptors.
   */
  listTargets?(signal?: AbortSignal): Promise<readonly WorkspaceLocationTarget[]>
}

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Optional resolver mapping remote SSH and Agent Computer WorkspaceLocations to live runtimes. */
    workspaceLocationResolver?: WorkspaceLocationResolver
  }
}
