import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { requestDatabaseRestore } from '../src/database-restore.ts'

it('writes the request beside a database of the data folder and nowhere else', async () => {
  const home = await mkdtemp(join(tmpdir(), 'orsus-restore-'))
  onTestFinished(() => rm(home, { recursive: true, force: true }))
  await mkdir(join(home, 'storages'))
  const database = join(home, 'storages', 'orsus.sqlite')

  await requestDatabaseRestore(home, database, join(`${database}.backups`, 'backup-a.sqlite'))
  expect(JSON.parse(await readFile(`${database}.restore-request`, 'utf8'))).toEqual({ backup: 'backup-a.sqlite' })

  await expect(requestDatabaseRestore(home, join(home, 'storages', '..', '..', 'other.sqlite'), 'copy'))
    .rejects.toThrow(/is not a database of the data folder/)
})
