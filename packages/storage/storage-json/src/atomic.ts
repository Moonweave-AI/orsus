/**
 * Atomic whole-file replacement for the JSON backend.
 *
 * Publish protocol: write a same-directory temp file, fsync it, then
 * `rename()` over the target. Rename is an atomic replace on POSIX and on
 * Windows (libuv maps it to `MoveFileExW(..., MOVEFILE_REPLACE_EXISTING)`),
 * where {@link renameWithRetry} waits out another program that holds the target,
 * and replacement is the intended semantic here — unlike the session-log
 * backend's link()+unlink() no-clobber protocol, a unit file has exactly one
 * writer per process and last-write-wins is correct. After the rename the
 * parent directory is fsynced on POSIX so the new entry is crash-durable.
 * @module @moonweaveai/orsus-storage-json/src/atomic
 */

import { open, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { renameWithRetry } from '@moonweaveai/orsus-atomic-write'
import { StorageError } from '@moonweaveai/orsus-storage'

/**
 * Durably replace `path` with `data`.
 * @param path - Absolute target file path.
 * @param data - Full new file content.
 * @param beforeRename - Optional final predecessor check after staging is durable and before publication.
 * @returns resolution after the replacement is crash-durable.
 */
export async function writeAtomic(path: string, data: string, beforeRename?: () => Promise<void>): Promise<void> {
  const tmp = join(dirname(path), `.${randomUUID()}.tmp`)
  let published = false
  try {
    const handle = await open(tmp, 'wx', 0o600)
    try {
      await handle.writeFile(data, 'utf8')
      await handle.sync()
    } finally {
      await handle.close()
    }
    await beforeRename?.()
    await renameWithRetry(tmp, path)
    published = true
    await fsyncDirectory(dirname(path))
  } catch (error) {
    let cause = error
    try {
      await rm(tmp, { force: true })
    } catch (cleanupError) {
      cause = new AggregateError([error, cleanupError], `failed to remove temporary file '${tmp}'`)
    }
    if (published) {
      throw new StorageError('commit-uncertain', `file '${path}' was replaced but durability could not be confirmed; close and reopen before further use`, { cause })
    }
    throw cause
  }
}

/** fsync a POSIX directory so a just-renamed entry is crash-durable. */
/* v8 ignore start -- Windows rejects O_RDONLY directory opens; POSIX coverage exercises this. */
async function fsyncDirectory(path: string): Promise<void> {
  if (process.platform === 'win32') return
  const handle = await open(path, 'r')
  try {
    await handle.sync()
  } finally {
    await handle.close()
  }
}
/* v8 ignore stop */
