/** Backup files the embedded memory engine wrote. */

import type { Stats } from 'node:fs'
import { readdir, readFile, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { MemoryExplorerStoredBackup } from './types.ts'

/** The engine's default backup file name; see `createBackup` in memory-pipeline. */
const BACKUP_FILE = /^agent-memory-backup-.*\.sqlite$/u

/**
 * List the backups in the engine's default backup directory.
 * @param embeddedPath - path of the live embedded database.
 * @returns existing backup files, newest first; empty when there is no readable directory.
 */
export async function storedBackups(embeddedPath: string): Promise<readonly MemoryExplorerStoredBackup[]> {
  const directory = join(dirname(embeddedPath), 'backups')
  let names: string[]
  try {
    names = await readdir(directory)
  } catch (_noDirectory: unknown) {
    // No backup has been written, or the directory cannot be read: no file can be offered for restore.
    return []
  }
  const found = await Promise.all(names.filter(name => BACKUP_FILE.test(name)).map(async (name) => {
    const backupPath = join(directory, name)
    let file: Stats
    try {
      file = await stat(backupPath)
    } catch (_gone: unknown) {
      // Removed or unreadable since it was listed: it cannot be offered for restore.
      return undefined
    }
    const tombstonesCount = await deletionRecords(`${backupPath}.tombstones.json`)
    return {
      backupPath,
      bytes: file.size,
      createdAt: file.mtime.toISOString(),
      ...(tombstonesCount === undefined ? {} : { tombstonesCount }),
    }
  }))
  return found.filter(backup => backup !== undefined).sort((left, right) => right.createdAt.localeCompare(left.createdAt))
}

async function deletionRecords(path: string): Promise<number | undefined> {
  try {
    const parsed: unknown = JSON.parse(await readFile(path, 'utf8'))
    return typeof parsed === 'object' && parsed !== null && 'tombstones' in parsed && Array.isArray(parsed.tombstones)
      ? parsed.tombstones.length
      : undefined
  } catch (_unreadable: unknown) {
    // A missing or damaged companion file leaves the count unknown.
    return undefined
  }
}
