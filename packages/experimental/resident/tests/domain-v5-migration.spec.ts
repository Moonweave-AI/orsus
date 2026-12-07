/** Stored v4 residents upgrade to v5 unchanged, and the charter `environment` section survives a round trip. */

import { join } from 'node:path'
import { Context } from '@moonweaveai/cordis'
import Storage from '@moonweaveai/cantilune-storage'
import { descriptorOf, DomainFacility } from '@moonweaveai/cantilune-storage-domain'
import { JsonStorageBackend } from '@moonweaveai/cantilune-storage-json'
import { Config as SqliteConfig, SqliteStorageBackend } from '@moonweaveai/cantilune-storage-sqlite'
import { expect, it } from 'vitest'
import { openResidentDomain } from '../src/charter-migration.ts'
import { charterSchema, residentDomainSpec } from '../src/schema.ts'
import { approval, charterDraft, makeRoot } from './harness.ts'

const stored = { ...approval, at: approval.at.getTime() }
const descriptor = descriptorOf(residentDomainSpec)
const v4 = { ...descriptor, version: 4 }
const environment = {
  mode: 'own',
  request: { providers: ['docker'], resources: { cpus: 2, gpus: 0 }, network: { posture: 'strict', allow: ['pypi.org'] } },
} as const

type Engine = 'json' | 'sqlite'

function backendFor(engine: Engine, root: string): JsonStorageBackend | SqliteStorageBackend {
  return engine === 'json'
    ? new JsonStorageBackend(root)
    : new SqliteStorageBackend(SqliteConfig({ path: join(root, 'store.sqlite') }))
}

it.each(['json', 'sqlite'] as const)('upgrades stored %s v4 data and keeps the charter environment section', async (engine) => {
  const root = await makeRoot()
  const seeded = backendFor(engine, root)
  const unit = await seeded.kv.open(v4)
  const charters = { 'with-env': { ...charterDraft(), environment }, 'without-env': charterDraft() }
  try {
    for (const [id, charter] of Object.entries(charters)) {
      await unit.putRecord('residents', id, { id, name: id, state: 'active', charterRevision: 1, createdAt: 12 })
      await unit.putRecord('charter_revisions', `${id}:1`, {
        state: 'applied', residentId: id, revision: 1, charter: { ...charter, residentId: id, revision: 1 }, approvedBy: stored, createdAt: 12,
      })
    }
  } finally {
    await unit.close()
    await seeded.close()
  }

  const ctx = new Context()
  const backend = backendFor(engine, root)
  try {
    await ctx.plugin(Storage)
    ctx.storage.backend.register('test', backend)
    const domain = await openResidentDomain(new DomainFacility(ctx, { backend: 'test' }))
    const withEnv = domain.table('charter_revisions').get('with-env:1')
    const without = domain.table('charter_revisions').get('without-env:1')
    expect(withEnv?.state === 'applied' && withEnv.charter.environment).toEqual(environment)
    expect(without?.state === 'applied' && without.charter.environment).toBeUndefined()
    expect(withEnv?.state === 'applied' && charterSchema.parse(JSON.parse(JSON.stringify(withEnv.charter))).environment).toEqual(environment)
    await domain.close()
  } finally {
    await ctx.fiber.dispose()
    await backend.close()
  }
  const after = backendFor(engine, root)
  try {
    await expect(after.kv.open(v4)).rejects.toMatchObject({ code: 'version-mismatch' })
  } finally {
    await after.close()
  }
})

it('rejects an invalid environment section', () => {
  const base = { ...charterDraft(), residentId: 'r', revision: 1 }
  expect(charterSchema.safeParse({ ...base, environment: { mode: 'shared' } }).success).toBe(false)
  expect(charterSchema.safeParse({ ...base, environment: { mode: 'own', request: { gpus: 1 } } }).success).toBe(false)
})
