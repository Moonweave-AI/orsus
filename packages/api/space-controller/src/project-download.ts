/** Bounded transfer frames for an explicitly authorized, unchanged project file. */
import { createHash } from 'node:crypto'
import { open, stat } from 'node:fs/promises'
import { RemoteError } from '@moonweaveai/cantilune-typert-protocol'
import type { SpaceProjectDownloadFrame } from './types.ts'

// Bound each source read and decoded frame independently of the complete file size.
const FRAME_BYTES = 64 * 1024

/**
 * Stream original bytes while rechecking authorization and the exact loaded file digest.
 * @param authorize - resolve the current authorized regular-file path for each frame.
 * @param expectedDigest - digest of the project tab's loaded source.
 * @param memoryLimit - fallback browser download budget when direct file streaming is unavailable.
 * @param signal - transfer cancellation; returning the iterator also closes the handle.
 * @returns JSON frames with bounded base64 data; completion requires an unchanged, still-authorized source.
 */
export async function* downloadProjectFile(
  authorize: () => Promise<string>, expectedDigest: string, memoryLimit: number, signal: AbortSignal,
): AsyncIterable<SpaceProjectDownloadFrame> {
  signal.throwIfAborted()
  const absolute = await authorize()
  const file = await open(absolute, 'r')
  try {
    const before = await file.stat()
    const current = await stat(absolute)
    if (!before.isFile() || before.dev !== current.dev || before.ino !== current.ino) {
      throw new RemoteError('space-project/changed', 'The project file changed. Reopen it before downloading.', {})
    }
    yield { kind: 'start', byteSize: before.size, memoryLimit }
    const hash = createHash('sha256')
    while (true) {
      signal.throwIfAborted()
      if (await authorize() !== absolute) {
        throw new RemoteError('space-project/changed', 'The project file changed. Reopen it before downloading.', {})
      }
      const bytes = Buffer.alloc(FRAME_BYTES)
      const { bytesRead } = await file.read(bytes, 0, bytes.length, null)
      if (bytesRead === 0) break
      const data = bytes.subarray(0, bytesRead)
      hash.update(data)
      yield { kind: 'data', data: data.toString('base64') }
    }
    signal.throwIfAborted()
    const after = await file.stat()
    const path = await authorize()
    const latest = await stat(path)
    if (path !== absolute || before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs
      || before.dev !== latest.dev || before.ino !== latest.ino || hash.digest('hex') !== expectedDigest) {
      throw new RemoteError('space-project/changed', 'The project file changed. Reopen it before downloading.', {})
    }
    yield { kind: 'complete' }
  } finally { await file.close() }
}
