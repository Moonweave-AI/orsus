/**
 * One program at a time per database file. Units keep their records in memory and write them through, so a second
 * program on the same file would overwrite what the first one saved.
 *
 * The lock is an exclusive SQLite transaction on the sibling file `<database>.owner-lock`: the operating system drops it
 * when the holder's process ends for any reason, so a dead process never blocks a start. `<database>.owner.json` records
 * who holds it, for the message a refused program prints.
 * @module @moonweaveai/orsus-storage-sqlite/ownership
 */

import { open, readFile, rm } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import { writeFileAtomic } from '@moonweaveai/orsus-atomic-write'
import { DatabaseStartupError, isBusyError, isDamageError, type DatabaseOwner } from './problems.ts'

/** Pause between two attempts while another program holds the lock. */
const RETRY_PAUSE_MS = 100

/** A held database. */
export interface DatabaseOwnership {
  /**
   * Record where the holding program can be reached.
   * @param address - local Web address without any access token.
   */
  setAddress(address: string): Promise<void>
  /** Release the database. */
  release(): Promise<void>
}

/** Open the lock file and take its exclusive lock, or report `undefined` while another connection holds it. */
function tryLock(path: string): DatabaseSync | undefined {
  const db = new DatabaseSync(path)
  try {
    db.exec('BEGIN EXCLUSIVE')
    return db
  } catch (error) {
    db.close()
    if (isBusyError(error)) return undefined
    throw error
  }
}

async function createOwnerOnly(path: string): Promise<void> {
  try {
    await (await open(path, 'wx', 0o600)).close()
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
  }
}

/** The holder's record, or `undefined` while it is absent, being written, or not a record. */
async function readOwner(path: string): Promise<DatabaseOwner | undefined> {
  let value: unknown
  try {
    value = JSON.parse(await readFile(path, 'utf8'))
  } catch (_unreadableRecord) {
    // The lock alone decides; a missing or half-written record only leaves the message without a name.
    return undefined
  }
  if (typeof value !== 'object' || value === null) return undefined
  if (!('program' in value) || typeof value.program !== 'string'
    || !('pid' in value) || typeof value.pid !== 'number' || !Number.isSafeInteger(value.pid)
    || !('since' in value) || typeof value.since !== 'string') return undefined
  const address = 'address' in value && typeof value.address === 'string' ? value.address : undefined
  return { program: value.program, pid: value.pid, since: value.since, ...(address === undefined ? {} : { address }) }
}

/**
 * Take one database for this program, waiting while another one is still ending.
 * @param databasePath - resolved path of the database file; its directory must exist.
 * @param program - name recorded for a refused program's message.
 * @param waitMs - how long to wait for the holder to release before refusing.
 * @returns the held database.
 * @throws {@link DatabaseStartupError} `in-use` when another program still holds the database after `waitMs`.
 */
export async function claimDatabase(databasePath: string, program: string, waitMs: number): Promise<DatabaseOwnership> {
  const lockPath = `${databasePath}.owner-lock`
  const recordPath = `${databasePath}.owner.json`
  await createOwnerOnly(lockPath)
  const deadline = Date.now() + waitMs
  let lock: DatabaseSync | undefined
  for (;;) {
    try {
      lock = tryLock(lockPath)
    } catch (error) {
      if (!isDamageError(error)) throw error
      // The lock file holds no data, and no program can hold a lock on content SQLite refuses to read.
      await rm(lockPath, { force: true })
      await createOwnerOnly(lockPath)
      lock = tryLock(lockPath)
    }
    if (lock !== undefined) break
    if (Date.now() >= deadline) {
      const owner = await readOwner(recordPath)
      const holder = owner === undefined ? 'another program' : `${owner.program}, process ${String(owner.pid)}, since ${owner.since}`
      throw new DatabaseStartupError(
        'in-use',
        `storage database "${databasePath}" is already in use by another Orsus program (${holder})`,
        { kind: 'data-folder-in-use', databasePath, ...(owner === undefined ? {} : { owner }) },
      )
    }
    await delay(RETRY_PAUSE_MS)
  }
  const held = lock
  const owner: DatabaseOwner = { program, pid: process.pid, since: new Date().toISOString() }
  const record = (value: DatabaseOwner): Promise<void> => writeFileAtomic(recordPath, `${JSON.stringify(value)}\n`, { mode: 0o600 })
  let released = false
  try {
    await record(owner)
  } catch (error) {
    held.close()
    throw error
  }
  return {
    async setAddress(address) {
      if (!released) await record({ ...owner, address })
    },
    async release() {
      if (released) return
      released = true
      try {
        await rm(recordPath, { force: true })
      } finally {
        // Closing ends the transaction and drops the operating system lock.
        held.close()
      }
    },
  }
}
