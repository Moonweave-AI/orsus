/** The person's choice to restore a saved copy of a damaged database, handed to the next start. */

import { writeFile } from 'node:fs/promises'
import { basename, isAbsolute, join, relative, resolve } from 'node:path'

/**
 * Write the restore request the storage backend reads before it opens the database. The backend restores only a
 * damaged database, keeps the damaged files, and checks the copy first.
 * @param home - Orsus data folder of this application.
 * @param databasePath - damaged database reported by the Host.
 * @param backupPath - copy the person chose.
 * @throws when the database is outside the data folder's `storages` directory.
 */
export async function requestDatabaseRestore(home: string, databasePath: string, backupPath: string): Promise<void> {
  const inside = relative(join(resolve(home), 'storages'), resolve(databasePath))
  if (inside === '' || inside.startsWith('..') || isAbsolute(inside)) {
    throw new Error(`orsus desktop: "${databasePath}" is not a database of the data folder "${home}"`)
  }
  await writeFile(`${resolve(databasePath)}.restore-request`, `${JSON.stringify({ backup: basename(backupPath) })}\n`, {
    mode: 0o600,
  })
}
