/**
 * Saved copies of a database and their restore. Copies are made with SQLite's online backup into
 * `<database>.backups/`, checked before they count, and bounded in number. A restore runs only for a damaged database
 * and only after the person asked for it with `<database>.restore-request`; the damaged files are renamed, not removed.
 * @module @moonweaveai/orsus-storage-sqlite/recovery
 */

import { existsSync, readdirSync, statSync } from 'node:fs'
import { chmod, copyFile, mkdir, open, readFile, rm } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { renameWithRetry } from '@moonweaveai/orsus-atomic-write'
import { DatabaseStartupError, isDamageError, type DatabaseBackup } from './problems.ts'

const BACKUP_NAME = /^backup-(\d{4}-\d{2}-\d{2}T\d{2})-(\d{2})-(\d{2})-(\d{3}Z)\.sqlite$/

/** What a database file holds: readable tables, unreadable content, or neither could be decided. */
export type DatabaseCondition = 'healthy' | 'damaged' | 'unknown'

/**
 * Folder that holds the saved copies of one database.
 * @param databasePath - resolved path of the database file.
 * @returns the folder path.
 */
export function backupDirectory(databasePath: string): string {
  return `${databasePath}.backups`
}

/**
 * File whose presence asks the next start to restore a copy.
 * @param databasePath - resolved path of the database file.
 * @returns the request file path; its content may be `{"backup":"<file name>"}`, otherwise the newest good copy is taken.
 */
export function restoreRequestPath(databasePath: string): string {
  return `${databasePath}.restore-request`
}

/**
 * Saved copies of one database.
 * @param databasePath - resolved path of the database file.
 * @returns the copies, newest first; empty when there are none.
 */
export function listBackups(databasePath: string): DatabaseBackup[] {
  const directory = backupDirectory(databasePath)
  if (!existsSync(directory)) return []
  const found: DatabaseBackup[] = []
  for (const name of readdirSync(directory)) {
    const match = BACKUP_NAME.exec(name)
    if (match === null) continue
    const [, day = '', minute = '', second = '', rest = ''] = match
    found.push({ path: join(directory, name), createdAt: `${day}:${minute}:${second}.${rest}` })
  }
  return found.sort((left, right) => right.createdAt.localeCompare(left.createdAt))
}

/**
 * Read one database file completely without writing to it.
 * @param path - database file.
 * @returns `damaged` when SQLite refuses the content or its own check fails.
 */
export function databaseCondition(path: string): DatabaseCondition {
  try {
    const db = new DatabaseSync(path, { readOnly: true })
    try {
      const row = db.prepare('PRAGMA quick_check(1)').get()
      return row?.['quick_check'] === 'ok' ? 'healthy' : 'damaged'
    } finally {
      db.close()
    }
  } catch (error) {
    return isDamageError(error) ? 'damaged' : 'unknown'
  }
}

/**
 * The newest copy that passes SQLite's check.
 * @param databasePath - resolved path of the database file.
 * @returns the copy, or `undefined` when no copy is good.
 */
export function newestGoodBackup(databasePath: string): DatabaseBackup | undefined {
  return listBackups(databasePath).find(backup => databaseCondition(backup.path) === 'healthy')
}

/** An empty file where a database with saved copies should be: something truncated it. */
function isEmptiedDatabase(databasePath: string): boolean {
  return existsSync(databasePath) && statSync(databasePath).size === 0
    && !(existsSync(`${databasePath}-wal`) && statSync(`${databasePath}-wal`).size > 0)
    && listBackups(databasePath).length > 0
}

/**
 * The named failure for a damaged database, carrying the newest good copy.
 * @param databasePath - resolved path of the database file.
 * @param cause - the SQLite failure, when there is one.
 * @returns the error to throw.
 */
export function damagedDatabaseError(databasePath: string, cause?: unknown): DatabaseStartupError {
  const backup = newestGoodBackup(databasePath)
  return new DatabaseStartupError(
    'damaged',
    `storage database "${databasePath}" is damaged and was not changed; ${backup === undefined
      ? 'there is no saved copy'
      : `the newest good copy is "${backup.path}"; create "${restoreRequestPath(databasePath)}" to restore it at the next start`}`,
    { kind: 'database-damaged', databasePath, ...(backup === undefined ? {} : { backup }) },
    { cause },
  )
}

/**
 * Refuse a database that was emptied while saved copies of it exist, before anything initializes it as new.
 * @param databasePath - resolved path of the database file.
 * @throws {@link DatabaseStartupError} `damaged`.
 */
export function assertNotEmptied(databasePath: string): void {
  if (isEmptiedDatabase(databasePath)) throw damagedDatabaseError(databasePath)
}

/**
 * Copy the open database with SQLite's online backup, check the copy, and drop copies beyond `keep`.
 * @param db - open database; it stays usable while the copy runs.
 * @param databasePath - resolved path of the database file.
 * @param keep - number of copies to keep, at least one.
 * @returns the new copy.
 * @throws when the copy cannot be written or does not pass SQLite's check; older copies then stay untouched.
 */
export async function createBackup(db: DatabaseSync, databasePath: string, keep: number): Promise<DatabaseBackup> {
  const directory = backupDirectory(databasePath)
  await mkdir(directory, { recursive: true, mode: 0o700 })
  for (const name of readdirSync(directory)) {
    // A process that ended during a copy left its unfinished files.
    if (name.startsWith('.partial-')) await rm(join(directory, name), { force: true })
  }
  const createdAt = new Date().toISOString()
  const name = `backup-${createdAt.replaceAll(':', '-').replace('.', '-')}.sqlite`
  const partial = join(directory, `.partial-${name}`)
  try {
    await (await open(partial, 'wx', 0o600)).close()
    const { backup } = await import('node:sqlite')
    await backup(db, partial)
    const copy = new DatabaseSync(partial)
    try {
      // One self-contained file, readable without sidecar files.
      copy.exec('PRAGMA journal_mode = DELETE')
    } finally {
      copy.close()
    }
    if (databaseCondition(partial) !== 'healthy') throw new Error(`the copy of "${databasePath}" did not pass SQLite's check`)
    if (process.platform !== 'win32') await chmod(partial, 0o600)
    const path = join(directory, name)
    await renameWithRetry(partial, path)
    for (const stale of listBackups(databasePath).slice(keep)) await rm(stale.path, { force: true })
    return { path, createdAt }
  } catch (error) {
    await rm(partial, { force: true })
    throw error
  }
}

/** The file name a restore request names, or `undefined` for an empty or unrecognized request. */
async function requestedBackup(requestPath: string): Promise<string | undefined> {
  const text = await readFile(requestPath, 'utf8')
  if (text.trim() === '') return undefined
  try {
    const value: unknown = JSON.parse(text)
    return typeof value === 'object' && value !== null && 'backup' in value && typeof value.backup === 'string'
      ? basename(value.backup)
      : undefined
  } catch (_notJson) {
    // Any content asks for a restore; only a JSON file name selects a particular copy.
    return undefined
  }
}

/** Outcome of a restore request. */
export type RestoreOutcome =
  | { readonly kind: 'none' }
  | { readonly kind: 'ignored'; readonly condition: DatabaseCondition }
  | { readonly kind: 'restored'; readonly backup: DatabaseBackup; readonly keptAt: string | undefined }

/**
 * Carry out a pending restore request. The caller must hold the database.
 * @param databasePath - resolved path of the database file.
 * @returns what happened; a database that is not damaged is left as it is and the request is removed.
 * @throws {@link DatabaseStartupError} `damaged` when the database is damaged and no good copy matches the request.
 */
export async function restoreIfRequested(databasePath: string): Promise<RestoreOutcome> {
  const requestPath = restoreRequestPath(databasePath)
  if (!existsSync(requestPath)) return { kind: 'none' }
  const exists = existsSync(databasePath)
  const condition: DatabaseCondition = !exists || isEmptiedDatabase(databasePath) ? 'damaged' : databaseCondition(databasePath)
  if (condition !== 'damaged') {
    await rm(requestPath, { force: true })
    return { kind: 'ignored', condition }
  }
  const wanted = await requestedBackup(requestPath)
  const backup = wanted === undefined
    ? newestGoodBackup(databasePath)
    : listBackups(databasePath).find(item => basename(item.path) === wanted && databaseCondition(item.path) === 'healthy')
  if (backup === undefined) {
    await rm(requestPath, { force: true })
    throw damagedDatabaseError(databasePath)
  }
  const staged = `${databasePath}.restoring`
  await rm(staged, { force: true })
  await copyFile(backup.path, staged)
  if (process.platform !== 'win32') await chmod(staged, 0o600)
  const keptAt = `${databasePath}.damaged-${new Date().toISOString().replaceAll(':', '-')}`
  const moved: (readonly [string, string])[] = []
  try {
    // The journal files belong to the damaged database: left in place, SQLite would replay them over the copy.
    for (const suffix of ['', '-wal', '-shm']) {
      if (!existsSync(`${databasePath}${suffix}`)) continue
      await renameWithRetry(`${databasePath}${suffix}`, `${keptAt}${suffix}`)
      moved.push([`${databasePath}${suffix}`, `${keptAt}${suffix}`])
    }
    await renameWithRetry(staged, databasePath)
  } catch (error) {
    for (const [from, to] of moved.reverse()) await renameWithRetry(to, from)
    await rm(staged, { force: true })
    throw error
  }
  await rm(requestPath, { force: true })
  return { kind: 'restored', backup, keptAt: moved.length > 0 ? keptAt : undefined }
}
