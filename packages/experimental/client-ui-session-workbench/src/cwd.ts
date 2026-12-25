/**
 * Session workspace root resolution and strict path confinement for Host workbench routes.
 * @module @moonweaveai/orsus-experimental-client-ui-session-workbench/cwd
 */

import { lstat, realpath } from 'node:fs/promises'
import { dirname, relative, resolve, sep } from 'node:path'
import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/orsus-experimental-worktree'
import type {} from '@moonweaveai/orsus-sandbox-policy'
import type {} from '@moonweaveai/orsus-session'
import type {} from '@moonweaveai/orsus-session-persistence'
import type { SessionId } from '@moonweaveai/orsus-session/types'

/** Error raised when a requested path escapes the Session workspace root or is malformed. */
export class PathConfinementError extends Error {
  /** Machine-readable confinement failure code. */
  readonly code: 'INVALID_PATH' | 'OUTSIDE_WORKSPACE'

  /**
   * @param code - classification of the confinement refusal.
   * @param message - diagnostic description.
   */
  constructor(code: 'INVALID_PATH' | 'OUTSIDE_WORKSPACE', message: string) {
    super(message)
    this.name = 'PathConfinementError'
    this.code = code
  }
}

/** Canonicalized path guaranteed to reside inside the Session workspace root. */
export interface ConfinedPath {
  /** Canonical realpath of the Session workspace root. */
  readonly realRoot: string
  /** Resolved absolute path inside `realRoot`. */
  readonly absolutePath: string
  /** POSIX `/`-separated path relative to `realRoot` (empty string for the root itself). */
  readonly relativePath: string
}

function isWithinRoot(realRoot: string, candidate: string): boolean {
  if (candidate === realRoot) return true
  const prefix = realRoot.endsWith(sep) ? realRoot : `${realRoot}${sep}`
  return candidate.startsWith(prefix)
}

/**
 * The directory whose files a Session works on: the worktree a member opened for it, else its project directory.
 * @param ctx - Host Cordis context.
 * @param sessionId - Session identifier received from the client.
 * @returns absolute workspace directory path, or `undefined` when no header names one.
 */
export async function resolveRecordedSessionCwd(ctx: Context, sessionId: string): Promise<string | undefined> {
  const project = await resolveProjectSessionCwd(ctx, sessionId)
  if (project === undefined) return undefined
  return await ctx.get('worktrees')?.sessionDirectory(project, sessionId) ?? project
}

/**
 * Read the `cwd` that a Session's live or persisted header records.
 * @param ctx - Host Cordis context.
 * @param sessionId - Session identifier received from the client.
 * @returns the project directory, or `undefined` when no header names one.
 */
export async function resolveProjectSessionCwd(ctx: Context, sessionId: string): Promise<string | undefined> {
  if (sessionId.length === 0 || sessionId.includes('\0')) return undefined
  const id = sessionId as SessionId
  const live = ctx.get('sessions')?.get(id)?.header.cwd
  if (live !== undefined && live.length > 0) return live
  const persistence = ctx.get('sessionPersistence')
  if (persistence !== undefined) {
    try {
      const stored = await persistence.stat(id)
      const persistedCwd = stored?.header.cwd
      if (persistedCwd !== undefined && persistedCwd.length > 0) return persistedCwd
    } catch (_missingHeader) {
      // A missing or unreadable session header records no directory.
    }
  }
  return undefined
}

/**
 * Resolve a Session's workspace `cwd` from live Sessions, persisted headers, or sandbox fallback.
 * @param ctx - Host Cordis context.
 * @param sessionId - Session identifier received from the client.
 * @returns absolute workspace directory path, or `undefined` when unavailable.
 */
export async function resolveSessionCwd(ctx: Context, sessionId: string): Promise<string | undefined> {
  if (sessionId.length === 0 || sessionId.includes('\0')) return undefined
  const recorded = await resolveRecordedSessionCwd(ctx, sessionId)
  if (recorded !== undefined) return recorded
  const fallback = ctx.get('sandboxPolicy')?.workspaceRoot
  return fallback !== undefined && fallback.length > 0 ? fallback : undefined
}

/**
 * Confine a relative or absolute path strictly within `cwd`, rejecting traversal and symlink escapes.
 * @param cwd - trusted Session workspace directory.
 * @param targetPath - caller-supplied path to validate and confine.
 * @returns canonicalized root, absolute target path, and POSIX relative path.
 */
export async function confinePath(cwd: string, targetPath: string): Promise<ConfinedPath> {
  if (targetPath.length === 0 || targetPath.includes('\0')) {
    throw new PathConfinementError('INVALID_PATH', 'path must be a non-empty string without NUL bytes')
  }
  const realRoot = await realpath(cwd)
  const candidate = resolve(realRoot, targetPath)
  if (!isWithinRoot(realRoot, candidate)) {
    throw new PathConfinementError('OUTSIDE_WORKSPACE', `path "${targetPath}" resolves outside the workspace`)
  }

  // Walk upward to the deepest existing path component and verify its canonical realpath stays inside realRoot.
  let probe = candidate
  while (true) {
    let entryExists = false
    let isSymlink = false
    try {
      const info = await lstat(probe)
      entryExists = true
      isSymlink = info.isSymbolicLink()
    } catch (_notPresent) {
      // Component does not exist yet; continue walking to parent.
    }
    if (entryExists) {
      let resolvedExisting: string
      try {
        resolvedExisting = await realpath(probe)
      } catch (_danglingSymlink) {
        if (isSymlink) {
          throw new PathConfinementError('OUTSIDE_WORKSPACE', `symlink "${targetPath}" cannot be resolved inside the workspace`)
        }
        throw new PathConfinementError('INVALID_PATH', `cannot resolve "${targetPath}"`)
      }
      if (!isWithinRoot(realRoot, resolvedExisting)) {
        throw new PathConfinementError('OUTSIDE_WORKSPACE', `path "${targetPath}" escapes the workspace through a symlink`)
      }
      const tail = relative(probe, candidate)
      const verifiedAbsolute = tail.length === 0 ? resolvedExisting : resolve(resolvedExisting, tail)
      if (!isWithinRoot(realRoot, verifiedAbsolute)) {
        throw new PathConfinementError('OUTSIDE_WORKSPACE', `path "${targetPath}" escapes the workspace`)
      }
      return {
        realRoot,
        absolutePath: verifiedAbsolute,
        relativePath: relative(realRoot, verifiedAbsolute).split(sep).join('/'),
      }
    }
    const parent = dirname(probe)
    if (parent === probe) {
      throw new PathConfinementError('OUTSIDE_WORKSPACE', `path "${targetPath}" has no ancestor inside the workspace`)
    }
    probe = parent
  }
}
