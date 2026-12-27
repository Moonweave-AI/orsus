/** A start against a locked, shared, damaged, or emptied database. */
import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import Storage from '@moonweaveai/orsus-storage'
import type { KvUnitDescriptor } from '@moonweaveai/orsus-storage'
import * as StorageSqlite from '../src/index.ts'
import { backupDirectory, Config, listBackups, restoreRequestPath, SqliteStorageBackend } from '../src/index.ts'

const NOTES: KvUnitDescriptor = { name: 'notes', version: 1, tables: ['records'], hasGlobal: false }

const dirs: string[] = []
const children: ChildProcess[] = []
const contexts: Context[] = []
const backends: SqliteStorageBackend[] = []
afterEach(async () => {
  for (const child of children.splice(0)) {
    if (child.exitCode !== null || child.signalCode !== null) continue
    const exited = once(child, 'exit')
    child.kill('SIGKILL')
    await exited
  }
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
  for (const backend of backends.splice(0)) await backend.close()
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true, maxRetries: 10 })
})

async function freshPath(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'orsus-storage-start-'))
  dirs.push(dir)
  return join(dir, 'data.db')
}

function backendAt(path: string, config: Partial<StorageSqlite.Config> = {}): SqliteStorageBackend {
  const backend = new SqliteStorageBackend(new Config({ path, ...config }))
  backends.push(backend)
  return backend
}

/** Write one record and close, so the file holds real content. */
async function seed(path: string, value: string): Promise<void> {
  const backend = backendAt(path)
  const unit = await backend.kv.open(NOTES)
  await unit.putRecord('records', 'a', { value })
  await backend.close()
}

async function recordIn(path: string): Promise<unknown> {
  const backend = backendAt(path)
  const unit = await backend.kv.open(NOTES)
  const snapshot = await unit.loadAll()
  await backend.close()
  return snapshot.tables['records']?.['a']
}

async function mount(path: string, config: Partial<StorageSqlite.Config> = {}): Promise<Context> {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(Storage)
  await ctx.plugin(StorageSqlite, new Config({ path, ...config }))
  return ctx
}

async function startFailure(start: Promise<unknown>): Promise<StorageSqlite.DatabaseStartupError> {
  const error: unknown = await start.then(() => undefined, (failure: unknown) => failure)
  expect(error).toBeInstanceOf(StorageSqlite.DatabaseStartupError)
  return error as StorageSqlite.DatabaseStartupError
}

/** Another process that takes an exclusive lock and reports once it holds it. */
async function lockElsewhere(path: string, holdMs: number): Promise<ChildProcess> {
  const script = `
    const { DatabaseSync } = require('node:sqlite')
    const db = new DatabaseSync(process.argv[1])
    db.exec('BEGIN EXCLUSIVE')
    process.stdout.write('locked')
    setTimeout(() => { db.exec('ROLLBACK'); db.close() }, Number(process.argv[2]))
  `
  const child = spawn(process.execPath, ['-e', script, path, String(holdMs)], { stdio: ['ignore', 'pipe', 'inherit'] })
  children.push(child)
  await once(child.stdout, 'data')
  return child
}

describe('a lock another process holds', () => {
  it('is waited out for the configured time', async () => {
    const path = await freshPath()
    await seed(path, 'kept')
    await lockElsewhere(path, 700)

    expect(await recordIn(path)).toEqual({ value: 'kept' })
  })

  it('is named with the waited time when it outlasts it', async () => {
    const path = await freshPath()
    await seed(path, 'kept')
    await lockElsewhere(path, 30_000)

    const error = await startFailure(backendAt(path, { busyTimeoutMs: 200, journalMode: 'delete' }).opened())

    expect(error.code).toBe('busy')
    expect(error.startupProblem).toEqual({ kind: 'database-busy', databasePath: path, waitedMs: 200 })
  })
})

describe('one program per database', () => {
  it('refuses a second program and names the holder; the first keeps working', async () => {
    const path = await freshPath()
    const first = await mount(path)

    const error = await startFailure(mount(path, { ownerWaitMs: 200 }))

    expect(error.code).toBe('in-use')
    expect(error.startupProblem).toMatchObject({
      kind: 'data-folder-in-use', databasePath: path, owner: { program: 'orsus', pid: process.pid },
    })
    const unit = await first.storage.backend.get('sqlite').kv!.open(NOTES)
    await unit.putRecord('records', 'a', { value: 'first' })
  })

  it('lets the next program in once the first one has closed', async () => {
    const path = await freshPath()
    const first = await mount(path)
    await first.fiber.dispose()

    await mount(path, { ownerWaitMs: 0 })

    expect(JSON.parse(await readFile(`${path}.owner.json`, 'utf8'))).toMatchObject({ pid: process.pid })
  })

  it('is not blocked by the lock and record a killed process left', async () => {
    const path = await freshPath()
    const holder = await lockElsewhere(`${path}.owner-lock`, 30_000)
    await writeFile(`${path}.owner.json`, JSON.stringify({ program: 'web', pid: holder.pid, since: '2026-12-27T00:00:00.000Z' }))
    const refused = await startFailure(mount(path, { ownerWaitMs: 100 }))
    expect(refused.startupProblem).toMatchObject({ owner: { program: 'web', pid: holder.pid } })

    const exited = once(holder, 'exit')
    holder.kill('SIGKILL')
    await exited

    await mount(path, { ownerWaitMs: 2_000 })
  })
})

describe('a damaged database', () => {
  async function damaged(): Promise<string> {
    const path = await freshPath()
    await seed(path, 'saved')
    const backend = backendAt(path)
    await backend.backupIfDue()
    await backend.close()
    const size = (await stat(path)).size
    await writeFile(path, Buffer.alloc(size))
    return path
  }

  it('fails the start with the newest good copy and changes nothing', async () => {
    const path = await damaged()
    const before = await readFile(path)

    const error = await startFailure(mount(path))

    expect(error.code).toBe('damaged')
    expect(error.startupProblem).toEqual({ kind: 'database-damaged', databasePath: path, backup: listBackups(path)[0] })
    expect(await readFile(path)).toEqual(before)
  })

  it('fails without a copy to offer when none was saved', async () => {
    const path = await freshPath()
    await writeFile(path, Buffer.alloc(8192))

    const error = await startFailure(mount(path))

    expect(error.startupProblem).toEqual({ kind: 'database-damaged', databasePath: path })
  })

  it('is not initialized anew when it was emptied while copies exist', async () => {
    const path = await damaged()
    await writeFile(path, '')

    const error = await startFailure(mount(path))

    expect(error.code).toBe('damaged')
    expect((await stat(path)).size).toBe(0)
  })

  it('is restored from the copy the person asked for, and the damaged file is kept', async () => {
    const path = await damaged()
    const bytes = await readFile(path)
    await writeFile(restoreRequestPath(path), '')

    const ctx = await mount(path)

    const unit = await ctx.storage.backend.get('sqlite').kv!.open(NOTES)
    expect((await unit.loadAll()).tables['records']?.['a']).toEqual({ value: 'saved' })
    const names = await readdir(join(path, '..'))
    const kept = names.find(name => name.startsWith('data.db.damaged-') && !/-(wal|shm)$/u.test(name))
    expect(await readFile(join(path, '..', kept ?? 'missing'))).toEqual(bytes)
    expect(names).not.toContain('data.db.restore-request')
  })

  it('leaves a readable database alone when a restore is requested', async () => {
    const path = await freshPath()
    await seed(path, 'old')
    const backend = backendAt(path)
    await backend.backupIfDue()
    const unit = await backend.kv.open(NOTES)
    await unit.putRecord('records', 'a', { value: 'new' })
    await backend.close()
    await writeFile(restoreRequestPath(path), '')

    const ctx = await mount(path)

    const reopened = await ctx.storage.backend.get('sqlite').kv!.open(NOTES)
    expect((await reopened.loadAll()).tables['records']?.['a']).toEqual({ value: 'new' })
    expect(await readdir(join(path, '..'))).not.toContain('data.db.restore-request')
  })

  it('does not count a damaged copy as the good one', async () => {
    const path = await damaged()
    const [newest] = listBackups(path)
    await writeFile(join(backupDirectory(path), 'backup-2999-01-01T00-00-00-000Z.sqlite'), Buffer.alloc(4096, 1))

    const error = await startFailure(mount(path))

    expect(error.startupProblem).toMatchObject({ backup: newest })
  })
})

describe('saved copies', () => {
  it('keeps the configured number and saves again only after a change', async () => {
    const path = await freshPath()
    await seed(path, 'one')
    const backend = backendAt(path, { backupIntervalMs: 1, backupKeep: 2 })
    const unit = await backend.kv.open(NOTES)
    const next = async (value: string) => {
      await unit.putRecord('records', 'a', { value })
      await new Promise(resolve => setTimeout(resolve, 5))
      await backend.backupIfDue()
      return listBackups(path).map(copy => copy.path)
    }
    const first = await next('two')
    const second = await next('three')
    const third = await next('four')

    expect([first.length, second.length, third.length]).toEqual([1, 2, 2])
    expect(third).not.toContain(first[0])
    await new Promise(resolve => setTimeout(resolve, 5))
    await backend.backupIfDue()
    expect(listBackups(path).map(copy => copy.path)).toEqual(third)
    const newest = new DatabaseSync(third[0] as string, { readOnly: true })
    expect(newest.prepare('SELECT value FROM u_notes_records').get()?.['value']).toBe('{"value":"four"}')
    newest.close()
  })

  it('saves none while the newest one is younger than the interval', async () => {
    const path = await freshPath()
    await seed(path, 'one')
    const backend = backendAt(path)
    await backend.backupIfDue()
    const unit = await backend.kv.open(NOTES)
    await unit.putRecord('records', 'a', { value: 'two' })
    await backend.backupIfDue()

    expect(listBackups(path)).toHaveLength(1)
  })
})
