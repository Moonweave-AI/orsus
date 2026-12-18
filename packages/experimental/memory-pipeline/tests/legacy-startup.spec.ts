/** Embedded startup selects one legacy database and reports a failed import without disabling current storage. */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Context } from '@moonweaveai/cordis'
import { ResidentId } from '@moonweaveai/orsus-experimental-memory'
import { afterEach, expect, it, vi } from 'vitest'
import { OrsusMemoryEnginePlugin } from '../src/cordis-bridge.ts'

function testHome() {
  const root = mkdtempSync(join(tmpdir(), 'orsus-legacy-home-'))
  vi.stubEnv('ORSUS_HOME', root)
  mkdirSync(join(root, 'memory'))
  return {
    standard: join(root, 'memory', 'memory.sqlite'),
    historical: join(root, 'memory.sqlite'),
    [Symbol.dispose]() {
      rmSync(root, { recursive: true, force: true })
    },
  }
}

function seedLegacy(file: string, id: string, version = 1): void {
  const db = new DatabaseSync(file)
  try {
    db.exec(`
      CREATE TABLE meta (singleton INTEGER PRIMARY KEY, schema_version INTEGER NOT NULL);
      CREATE TABLE facts (id TEXT PRIMARY KEY, resident TEXT, statement TEXT, created_at INTEGER);
    `)
    db.prepare('INSERT INTO meta VALUES (1, ?)').run(version)
    db.prepare("INSERT INTO facts VALUES (?, 'resident', 'Orsus Release', 1700000000000)").run(id)
  } finally {
    db.close()
  }
}

async function start(legacySqlitePath?: string, path?: string) {
  const ctx = new Context()
  const fiber = ctx.plugin(OrsusMemoryEnginePlugin, {
    ...(legacySqlitePath === undefined ? {} : { legacySqlitePath }),
    ...(path === undefined ? {} : { path }),
  })
  try {
    await fiber
    if (ctx.memoryEngine === undefined) throw new Error('Memory engine did not start')
    const status = await ctx.memoryEngine.getEngineStatus()
    const facts = await ctx.memory.listFacts({ resident: ResidentId('resident'), limit: 10 })
    return { status, ids: facts.items.map(item => item.id) }
  } finally {
    await fiber.dispose()
  }
}

afterEach(() => vi.unstubAllEnvs())

it('prefers the standard memory directory without merging a second database at the home root', async () => {
  using home = testHome()
  seedLegacy(home.standard, 'standard')
  seedLegacy(home.historical, 'historical')
  const { ids, status } = await start()
  expect(ids).toEqual(['standard'])
  expect(status.migration?.legacyBackupPath).toContain(home.standard)
  expect((await start()).status.migration?.migratedFromLegacy).toBe(false)
})

it('discovers a historical home-root database only when the standard legacy file is absent', async () => {
  using home = testHome()
  seedLegacy(home.historical, 'historical')
  expect((await start()).ids).toEqual(['historical'])
})

it('respects an explicit path even if missing or a standard legacy file also exists', async () => {
  using home = testHome()
  seedLegacy(home.standard, 'standard')
  expect((await start(home.historical)).ids).toEqual([])
  seedLegacy(home.historical, 'explicit')
  expect((await start(home.historical)).ids).toEqual(['explicit'])
})

it('resolves both legacy locations inside the configured profile home without importing from another home', async () => {
  using profile = testHome()
  using processHome = testHome()
  seedLegacy(profile.historical, 'profile')
  seedLegacy(processHome.standard, 'other')
  const path = join(profile.standard, '..', 'agent-memory.sqlite')
  expect((await start(undefined, path)).ids).toEqual(['profile'])
  expect((await start(undefined, join(profile.standard, '..', 'custom.sqlite'))).ids).toEqual([])
})

it('keeps current data readable and reports a failed import without exposing raw paths or database contents', async () => {
  using home = testHome()
  seedLegacy(home.standard, 'standard')
  expect((await start()).ids).toEqual(['standard'])
  writeFileSync(home.historical, 'unreadable-private-fixture')
  const { ids, status } = await start(home.historical)
  expect(ids).toEqual(['standard'])
  expect(status.migration).toBeUndefined()
  expect(status.doctor.status).toBe('degraded')
  expect(status.doctor.database).toMatchObject({ ready: true, degraded: true })
  expect(status.doctor.database.detail).toContain('Legacy memory import failed')
  expect(status.doctor.database.detail).not.toContain('unreadable-private-fixture')
  expect(status.doctor.database.detail).not.toContain(home.historical)
})

it('reports unsupported versions and retries an uncommitted import on the next startup', async () => {
  using home = testHome()
  seedLegacy(home.standard, 'standard', 9)
  const failed = await start()
  expect(failed.status.doctor.database.detail).toContain('version 1–8')
  expect(failed.ids).toEqual([])
  const db = new DatabaseSync(home.standard)
  try {
    db.exec('UPDATE meta SET schema_version = 1')
  } finally {
    db.close()
  }
  const retried = await start()
  expect(retried.ids).toEqual(['standard'])
  expect(retried.status.doctor.database.degraded).not.toBe(true)
})
