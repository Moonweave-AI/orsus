/**
 * Per-session writable folders: the session log as the store. A person adds one
 * folder outside the workspace after the sandbox refused a write there; each
 * addition is one `sandbox/writable-folder` event, and the fold joins the
 * folders to every later `workspace-write` policy of that session.
 *
 * @module orsus-sandbox-policy/writable-folders
 */

import { stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { delimiter, isAbsolute, join, relative, sep } from 'node:path'
import { canonicalPath, isReadDenied, type SandboxReadDeny } from '@moonweaveai/orsus-sandbox'

declare module '@moonweaveai/orsus-session/types' {
  interface SessionEventMap {
    /**
     * A person added a folder that `workspace-write` may write under. Log-only
     * and safe to omit: without it the folder stays read-only.
     */
    'sandbox/writable-folder': { path: string }
  }
}

/**
 * Why a folder cannot be added: it is no existing directory, contains the home
 * directory, can change what runs outside the sandbox or holds protected files,
 * is writable already, or the Session's commands run on another file system.
 */
export type WritableFolderRefusal = 'not-a-directory' | 'too-broad' | 'protected' | 'already-writable' | 'unavailable'

/** A folder that cannot be added to a session's writable folders. */
export class WritableFolderError extends Error {
  /**
   * @param refusal - why the folder is refused.
   * @param path - the folder as resolved.
   */
  constructor(readonly refusal: WritableFolderRefusal, readonly path: string) {
    super(`sandbox-policy: "${path}" cannot become writable (${refusal})`)
  }
}

const within = (path: string, root: string): boolean =>
  path === root || path.startsWith(root.endsWith(sep) ? root : root + sep)

/**
 * Folders that start programs outside the sandbox or hold account secrets: the
 * macOS user Library, the Windows AppData folder, every dot-folder of the home
 * directory, and every directory on the Host's `PATH` together with its ancestors and descendants.
 */
function runsOutside(path: string, home: string): boolean {
  if (['Library', 'AppData'].some(name => within(path, join(home, name)))) return true
  if (within(path, home) && relative(home, path).startsWith('.')) return true
  return (process.env['PATH'] ?? '').split(delimiter).filter(entry => isAbsolute(entry))
    .map(canonicalPath)
    .some(entry => within(path, entry) || within(entry, path))
}

/**
 * Resolve and check one folder a person asks to add. The path usually comes from
 * a command the agent chose, so a folder that would open the account, the
 * Harness's own files, or code that runs unconfined is refused.
 * @param requested - absolute path, or a `~/` or `~\` path under the home directory.
 * @param deny - the paths the session must not read.
 * @param writable - canonical roots the session can write already.
 * @returns the canonical folder.
 * @throws {WritableFolderError} when the folder cannot be added.
 */
export async function resolveWritableFolder(
  requested: string, deny: SandboxReadDeny, writable: readonly string[],
): Promise<string> {
  const expanded = /^~(?:$|[/\\])/u.test(requested) ? join(homedir(), requested.slice(1)) : requested
  if (!isAbsolute(expanded)) throw new WritableFolderError('not-a-directory', expanded)
  const path = canonicalPath(expanded)
  const info = await stat(path).catch(() => undefined)
  if (info?.isDirectory() !== true) throw new WritableFolderError('not-a-directory', path)
  const home = canonicalPath(homedir())
  if (within(home, path)) throw new WritableFolderError('too-broad', path)
  if (isReadDenied(path, deny) || [...deny.roots, ...deny.files].some(entry => within(entry, path)) || runsOutside(path, home)) {
    throw new WritableFolderError('protected', path)
  }
  if (writable.some(root => within(path, root))) throw new WritableFolderError('already-writable', path)
  return path
}
