/** Cordis memory admission while the configured storage opens, fails, retries, or closes. */

import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@moonweaveai/cordis'
import { ResidentId } from '@moonweaveai/orsus-experimental-memory'
import { createEmbeddedMemoryStorage } from '@moonweaveai/orsus-experimental-memory-embedded'
import { MEMORY_PG_MIGRATIONS, PgMemoryEngine, type PgHealthReport } from '@moonweaveai/orsus-experimental-memory-pg'
import { SessionId } from '@moonweaveai/orsus-session'
import { expect, expectTypeOf, it, vi } from 'vitest'
import { OrsusMemoryEnginePlugin, type OrsusMemoryEnginePluginConfig } from '../src/cordis-bridge.ts'
import type { MemoryPipelineOptions } from '../src/pipeline.ts'
import type { CompleteMemoryStoragePort } from '../src/ports.ts'

/** What a profile writes: the choices that settings change are left out. */
type PluginInput = Omit<OrsusMemoryEnginePluginConfig, 'storageChoice' | 'modelCallsPerHour' | 'recallSize' | 'pipelineTuning'>

it('requires atomic MemCell commits from pipeline and Cordis storage adapters', () => {
  type Factory = NonNullable<OrsusMemoryEnginePluginConfig['storageFactory']>
  type FactoryStorage = Awaited<ReturnType<Factory>>['storage']
  type StorageWithoutMemCellCommit = Omit<CompleteMemoryStoragePort, 'commitMemCell'>

  expectTypeOf<StorageWithoutMemCellCommit>().not.toExtend<MemoryPipelineOptions['storage']>()
  expectTypeOf<StorageWithoutMemCellCommit>().not.toExtend<FactoryStorage>()
})

it('starts unavailable without writing to a temporary backend, reports a failed open, and retries the configured store', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'orsus-memory-ready-'))
  const path = join(dir, 'memory.sqlite')
  const ctx = new Context()
  const initialOpen = Promise.withResolvers<never>()
  let attempts = 0
  let closes = 0
  const config: PluginInput = {
    path,
    localModelDir: join(dir, 'models'),
    storageFactory({ storageMode, embeddedPath }) {
      attempts += 1
      if (attempts === 1) return initialOpen.promise
      if (storageMode === 'postgres') return Promise.reject(new Error('Configured PostgreSQL is unavailable'))
      const storage = createEmbeddedMemoryStorage({ dbPath: embeddedPath })
      return Promise.resolve({
        storage,
        close: () => {
          storage.close()
          closes += 1
          return Promise.resolve()
        },
      })
    },
  }
  const fiber = ctx.plugin(OrsusMemoryEnginePlugin, config)
  try {
    await fiber
    const engine = ctx.memoryEngine
    if (engine === undefined) throw new Error('Memory Engine service was not mounted')
    const resident = ResidentId('storage-readiness')
    const write = {
      resident,
      statement: 'The new release uses the configured store.',
      entities: ['release'],
      validFrom: new Date(),
      source: { session: SessionId('storage-readiness'), seq: 1 },
      trust: 'verified' as const,
    }
    await expect(engine.runDoctor?.()).resolves.toMatchObject({
      status: 'not_ready',
      database: { ready: false, detail: 'Memory storage is opening.' },
    })
    await expect(engine.listMentalModels?.(resident)).rejects.toMatchObject({ code: 'DEPENDENCY_UNAVAILABLE' })
    await expect(ctx.memory.remember(write)).rejects.toMatchObject({ code: 'DEPENDENCY_UNAVAILABLE' })
    expect(existsSync(path)).toBe(false)

    initialOpen.reject(new Error('Storage open failed'))
    await expect.poll(async () => (await engine.getEngineStatus()).doctor.database.detail).toContain('could not start')
    await expect(ctx.memory.remember(write)).rejects.toMatchObject({ code: 'DEPENDENCY_UNAVAILABLE' })
    await expect(engine.updateEngineSettings({ storageMode: 'embedded' })).resolves.toMatchObject({
      storageMode: 'embedded',
      doctor: { database: { ready: true } },
    })
    expect(attempts).toBe(2)

    const id = await ctx.memory.remember(write)
    await expect(engine.updateEngineSettings({
      storageMode: 'postgres',
      postgresUrl: 'postgresql://127.0.0.1/memory',
    })).rejects.toThrow('Configured PostgreSQL is unavailable')
    await expect(engine.getEngineStatus()).resolves.toMatchObject({
      storageMode: 'embedded',
      doctor: { database: { ready: true } },
    })
    await expect(ctx.memory.hasCurrentFact(resident, id)).resolves.toBe(true)
  } finally {
    initialOpen.reject(new Error('Test canceled'))
    await fiber.dispose()
    rmSync(dir, { recursive: true, force: true })
  }
  expect(closes).toBe(1)
})

it('rejects missing or invalid PostgreSQL configuration before opening a SQLite file', () => {
  for (const postgresUrl of [undefined, '', 'https://example.test/memory', 'postgresql:///memory']) {
    const ctx = new Context()
    expect(() => {
      OrsusMemoryEnginePlugin.apply(ctx, {
        storageMode: 'postgres',
        ...(postgresUrl === undefined ? {} : { postgresUrl }),
      })
    }).toThrow(expect.objectContaining({ code: 'VALIDATION_FAILED' }))
    expect(ctx.get('memoryEngine')).toBeUndefined()
  }
})

it('admits PostgreSQL only after verifying a least-privilege role and the provisioned schema', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'orsus-memory-pg-ready-'))
  const currentVersions = MEMORY_PG_MIGRATIONS.map(migration => migration.version)
  const safeReport: PgHealthReport = {
    ready: true,
    serverVersion: 'PostgreSQL 17',
    extensions: { vector: '0.8.2', pg_search: '0.28.0', btree_gist: '1.7' },
    appRole: { roleName: 'memory_app', isSuperuser: false, canBypassRls: false },
    schemaMigrations: currentVersions,
    missingRequirements: [],
  }
  const readiness = vi.spyOn(PgMemoryEngine.prototype, 'healthReady').mockResolvedValue({
    ...safeReport,
    ready: false,
    appRole: { ...safeReport.appRole, canBypassRls: true },
    missingRequirements: ['app_role_must_have_nobypassrls'],
  })
  const migrate = vi.spyOn(PgMemoryEngine.prototype, 'migrate').mockRejectedValue(new Error('Unexpected migration by runtime role'))
  const ctx = new Context()
  const fiber = ctx.plugin(OrsusMemoryEnginePlugin, {
    storageMode: 'postgres',
    postgresUrl: 'postgresql://memory_app@127.0.0.1/agent_memory',
    path: join(dir, 'memory.sqlite'),
    localModelDir: join(dir, 'models'),
  })
  try {
    await fiber
    const engine = ctx.memoryEngine
    if (engine === undefined) throw new Error('Memory Engine service was not mounted')
    await expect.poll(async () => (await engine.getEngineStatus()).doctor.database.detail).toContain('app_role_must_have_nobypassrls')
    await expect(engine.listMentalModels?.(ResidentId('pg-not-ready'))).rejects.toMatchObject({ code: 'DEPENDENCY_UNAVAILABLE' })

    readiness.mockResolvedValue({ ...safeReport, schemaMigrations: currentVersions.slice(0, -1) })
    await expect(engine.updateEngineSettings({ storageMode: 'postgres' })).rejects.toThrow('required migrations')
    expect((await engine.getEngineStatus()).doctor.database.detail).toContain('required migrations')

    readiness.mockResolvedValue(safeReport)
    await expect(engine.updateEngineSettings({ storageMode: 'postgres' })).resolves.toMatchObject({
      storageMode: 'postgres',
      doctor: { database: { ready: true } },
    })
    expect(migrate).not.toHaveBeenCalled()
    expect(existsSync(join(dir, 'memory.sqlite'))).toBe(false)
  } finally {
    await fiber.dispose()
    readiness.mockRestore()
    migrate.mockRestore()
    rmSync(dir, { recursive: true, force: true })
  }
})

it('closes an asynchronously opened store during disposal', async () => {
  type OpenResult = Awaited<ReturnType<NonNullable<OrsusMemoryEnginePluginConfig['storageFactory']>>>
  const open = Promise.withResolvers<OpenResult>()
  const dir = mkdtempSync(join(tmpdir(), 'orsus-memory-close-'))
  const ctx = new Context()
  const config: PluginInput = {
    path: join(dir, 'configured.sqlite'),
    localModelDir: join(dir, 'models'),
    storageFactory: () => open.promise,
  }
  const fiber = ctx.plugin(OrsusMemoryEnginePlugin, config)
  const storage = createEmbeddedMemoryStorage({ dbPath: join(dir, 'database.sqlite') })
  let closes = 0
  try {
    await fiber
    const engine = ctx.memoryEngine
    if (engine === undefined) throw new Error('Memory Engine service was not mounted')
    const disposing = fiber.dispose()
    open.resolve({
      storage,
      close: () => {
        storage.close()
        closes += 1
        return Promise.resolve()
      },
    })
    await disposing
    expect(ctx.get('memoryEngine')).toBeUndefined()
    await expect(engine.listMentalModels?.(ResidentId('disposed'))).rejects.toMatchObject({
      code: 'DEPENDENCY_UNAVAILABLE',
    })
    expect(closes).toBe(1)
  } finally {
    open.reject(new Error('Test canceled'))
    await fiber.dispose()
    if (closes === 0) storage.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
