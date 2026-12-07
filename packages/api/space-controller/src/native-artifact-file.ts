/** Bounded Session-directory file reads for retained native candidates. @module dsh-api-space-controller/native-artifact-file */

import type { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/cantilune-agent'
import type { NativeAgencyContext } from '@moonweaveai/cantilune-cantilune-tools'
import { SpaceStateError } from '@moonweaveai/cantilune-space'
import type { FileSystem } from '@moonweaveai/cantilune-fs'
import type {} from '@moonweaveai/cantilune-working-directory'

type Reader = NonNullable<NativeAgencyContext['readArtifactFile']>

/**
 * Read a regular file from one canonical directory without publishing bytes when its identity changes.
 * @param fs - the caller's filesystem provider.
 * @param cwd - current validated Session directory in the provider's execution world.
 * @param path - model-selected file inside that directory.
 * @param maxBytes - inclusive configured byte limit enforced by the provider.
 * @param signal - calling tool cancellation.
 * @returns complete bytes and display metadata for the retained file.
 */
export async function readNativeArtifactFile(fs: FileSystem, cwd: string, path: string, maxBytes: number, signal: AbortSignal):
Promise<{ fileName: string; mediaType: string; bytes: Uint8Array }> {
  signal.throwIfAborted()
  const root = await fs.resolve(cwd, { signal })
  const target = await fs.resolve(path, { cwd, signal })
  if (!fs.contains(root, target)) throw new SpaceStateError('page/forbidden', 'artifact files must be inside the current Session directory')
  const before = await fs.stat(target, signal)
  if (before?.type !== 'file') throw new SpaceStateError('page/forbidden', 'artifact sources must be existing regular files')
  const bytes = await fs.readBytes(target, signal, maxBytes)
  const current = await fs.resolve(path, { cwd, signal })
  const after = await fs.stat(current, signal)
  if (!fs.contains(root, current) || current.targetKey !== target.targetKey || after?.version !== before.version) {
    throw new SpaceStateError('page/revision-conflict', 'the artifact file changed while it was being read; read and submit it again')
  }
  const fileName = path.split(/[\\/]/u).at(-1)
  if (fileName === undefined || fileName === '') throw new SpaceStateError('page/forbidden', 'artifact files require a file name')
  return { fileName, mediaType: 'application/octet-stream', bytes }
}

/**
 * Bind a file reader to the exact executing Session, requiring its current writable native permissions.
 * @param ctx - Host services for effective permissions and filesystem access.
 * @param agent - calling Agent; files from another attempt Session cannot be imported.
 * @param maxBytes - configured per-file byte limit, shared with content imports.
 * @returns the optional native file-retention hook.
 */
export function createNativeArtifactFile(ctx: Context, agent: Agent, maxBytes: number): Reader {
  const authorize = (): void => {
    const presets = ctx.get('permissionPresets')
    const sandbox = ctx.get('sandboxPolicy')
    if (presets === undefined || sandbox === undefined || presets.resolve(presets.current(agent.session)).sandbox === 'read-only'
      || sandbox.resolve({ session: agent.session }).mode === 'read-only') {
      throw new SpaceStateError('page/forbidden', 'read-only Sessions cannot import candidate files')
    }
  }
  return async (run, path, signal) => {
    authorize()
    if (run.sessionId !== String(agent.id)) throw new SpaceStateError('page/forbidden', 'only this attempt Session may import its own files')
    const fs = agent.ctx.get('fs')
    const directory = agent.ctx.get('workingDirectory')
    if (fs === undefined || directory === undefined) throw new SpaceStateError('page/forbidden', 'Session filesystem access is unavailable')
    const cwd = await directory.ensure(agent, signal)
    const file = await readNativeArtifactFile(fs, cwd, path, maxBytes, signal)
    authorize()
    if (directory.get(agent.session) !== cwd) throw new SpaceStateError('page/revision-conflict', 'the Session directory changed during file import')
    return { ...file, byteLimit: maxBytes }
  }
}
