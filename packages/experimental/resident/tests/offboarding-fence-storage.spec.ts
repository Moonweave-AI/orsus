/** Resident offboarding fences persist across Host restarts and exact predecessor upgrades. */

import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Context } from '@moonweaveai/cordis'
import { brandString } from '@moonweaveai/cantilune-brand'
import Storage from '@moonweaveai/cantilune-storage'
import { descriptorOf, DomainFacility } from '@moonweaveai/cantilune-storage-domain'
import { JsonStorageBackend } from '@moonweaveai/cantilune-storage-json'
import { Config as SqliteConfig, SqliteStorageBackend, STORAGE_SQLITE_SCHEMA_VERSION } from '@moonweaveai/cantilune-storage-sqlite'
import { systemClock } from '@moonweaveai/cantilune-util-time'
import { expect, it } from 'vitest'
import { openResidentDomain } from '../src/charter-migration.ts'
import { ResidentControls } from '../src/controls.ts'
import type { OffboardingFenceOwner } from '../src/controls-types.ts'
import { ResidentId } from '../src/index.ts'
import { residentDomainSpec } from '../src/schema.ts'
import { approval, charterDraft, makeRoot } from './harness.ts'

const residentId = ResidentId('resident')
const draft = { ...charterDraft(), residentId, revision: 1 }
const predecessor = { id: residentId, name: 'Ada', state: 'active' as const, charterRevision: 1, createdAt: 12 }
const original = brandString<OffboardingFenceOwner>('approved-1')
const competing = brandString<OffboardingFenceOwner>('approved-2')

async function open(backend: JsonStorageBackend | SqliteStorageBackend, activated: ResidentId[] = []) {
  const ctx = new Context()
  try {
    await ctx.plugin(Storage)
    ctx.storage.backend.register('test', backend)
    const domain = await openResidentDomain(new DomainFacility(ctx, { backend: 'test' }))
    const controls = new ResidentControls({
      ctx, domain, clock: systemClock,
      bindings: { boundResidentId: id => domain.table('resident_thread').get(id)?.residentId },
      resident: id => id === residentId ? { ...predecessor, charter: draft } : undefined,
      verifyEditor: async () => undefined,
      authorizedHumans: async principals => principals,
      activated: (id) => { activated.push(id) },
    })
    return { domain, controls, close: async () => {
      try { await controls.dispose(); await domain.close() } finally { await ctx.fiber.dispose(); await backend.close() }
    } }
  } catch (cause) {
    await ctx.fiber.dispose()
    await backend.close()
    throw cause
  }
}

it.each([
  ['json', 1], ['json', 2], ['sqlite', 1], ['sqlite', 2],
] as const)('upgrades exact %s v%s, refusing prior writers and preserving manual and operation fences', async (engine, version) => {
  const root = await makeRoot()
  const path = join(root, 'store.sqlite')
  const backend = () => engine === 'json' ? new JsonStorageBackend(root) : new SqliteStorageBackend(SqliteConfig({ path }))
  const descriptor = descriptorOf(residentDomainSpec)
  const earlier = { ...descriptor, version, tables: descriptor.tables.filter(name => name !== 'offboarding_admission_fences'
    && (version === 2 || name !== 'admission_freezes')) }
  const old = backend()
  const oldUnit = await old.kv.open(earlier)
  try {
    await oldUnit.putRecord('residents', residentId, predecessor)
    await oldUnit.putRecord('charter_revisions', `${residentId}:1`, {
      residentId, revision: 1, charter: draft, createdAt: 12,
      approvedBy: { ...approval, at: approval.at.getTime() },
      ...version === 1 ? {} : { state: 'applied' },
    })
    if (version === 2) await oldUnit.putRecord('admission_freezes', residentId, 'existing editor pause')
  } finally {
    await oldUnit.close()
    await old.close()
  }

  const upgraded = await open(backend())
  try {
    expect(upgraded.domain.table('charter_revisions').get(`${residentId}:1`)).toMatchObject({ state: 'applied', charter: draft })
    expect(upgraded.controls.isResidentFrozen(residentId)).toBe(version === 2)
    await expect(upgraded.controls.fenceOffboarding(ResidentId('missing'), original)).rejects.toMatchObject({ code: 'not-found' })
    await upgraded.controls.fenceOffboarding(residentId, original)
    await upgraded.controls.fenceOffboarding(residentId, original)
    await expect(upgraded.controls.fenceOffboarding(residentId, competing)).rejects.toMatchObject({ code: 'offboarding-fence-conflict' })
  } finally {
    await upgraded.close()
  }
  const prior = backend()
  try {
    await expect(prior.kv.open(earlier)).rejects.toMatchObject({ code: 'version-mismatch' })
  } finally { await prior.close() }
  const restarted = await open(backend())
  try {
    await restarted.controls.releaseOffboardingFence(residentId, competing)
    expect(restarted.controls.isResidentFrozen(residentId)).toBe(true)
    await restarted.controls.releaseOffboardingFence(residentId, original)
    expect(restarted.controls.isResidentFrozen(residentId)).toBe(version === 2)
    await restarted.controls.releaseResident(residentId, approval)
    expect(restarted.controls.isResidentFrozen(residentId)).toBe(false)
  } finally { await restarted.close() }
  if (engine === 'sqlite') {
    const db = new DatabaseSync(path, { readOnly: true })
    try {
      expect(db.prepare('PRAGMA user_version').get()).toEqual({ user_version: STORAGE_SQLITE_SCHEMA_VERSION })
      expect(db.prepare("SELECT version FROM units WHERE name = 'resident'").get()).toEqual({ version: 6 })
    } finally { db.close() }
  }
})

it.each(['probation', 'dormant'] as const)(
  'activates a legacy %s row only when the last freeze or fence is released', async (state) => {
    const root = await makeRoot()
    const backend = () => new JsonStorageBackend(root)
    const seeded = backend()
    const unit = await seeded.kv.open({ ...descriptorOf(residentDomainSpec), version: 3 })
    try {
      await unit.putRecord('residents', residentId, { ...predecessor, state })
      await unit.putRecord('charter_revisions', `${residentId}:1`, {
        residentId, revision: 1, charter: draft, createdAt: 12,
        approvedBy: { ...approval, at: approval.at.getTime() }, state: 'applied',
      })
      await unit.putRecord('admission_freezes', residentId, 'editor pause')
      await unit.putRecord('offboarding_admission_fences', residentId, original)
    } finally {
      await unit.close()
      await seeded.close()
    }
    const activated: ResidentId[] = []
    const upgraded = await open(backend(), activated)
    try {
      const stored = () => upgraded.domain.table('residents').get(residentId)?.state
      expect(stored()).toBe(state)
      await upgraded.controls.releaseOffboardingFence(residentId, original)
      expect(stored()).toBe(state)
      expect(activated).toEqual([])
      await upgraded.controls.releaseResident(residentId, approval)
      expect(stored()).toBe('active')
      expect(activated).toEqual([residentId])
      await upgraded.controls.releaseResident(residentId, approval)
      expect(activated).toEqual([residentId])
    } finally { await upgraded.close() }
  })

it('keeps invalid v2 records unstamped rather than publishing an unusable upgrade', async () => {
  const root = await makeRoot()
  const backend = () => new JsonStorageBackend(root)
  const current = descriptorOf(residentDomainSpec)
  const earlier = { ...current, version: 2 }
  const seeded = backend()
  const unit = await seeded.kv.open(earlier)
  try {
    await unit.putRecord('residents', residentId, predecessor)
  } finally {
    await unit.close()
    await seeded.close()
  }
  await expect(open(backend())).rejects.toMatchObject({ code: 'store-invalid' })
  const reopened = backend()
  const readable = await reopened.kv.open(earlier)
  try {
    expect((await readable.loadAll()).tables['residents']).toEqual({ [residentId]: predecessor })
  } finally {
    await readable.close()
    await reopened.close()
  }
})

it('rejects an unknown Resident storage version without changing it', async () => {
  const root = await makeRoot()
  const backend = () => new JsonStorageBackend(root)
  const current = descriptorOf(residentDomainSpec)
  const future = { ...current, version: 7 }
  const seeded = backend()
  const unit = await seeded.kv.open(future)
  try {
    await unit.putRecord('residents', residentId, predecessor)
  } finally {
    await unit.close()
    await seeded.close()
  }
  await expect(open(backend())).rejects.toMatchObject({ code: 'version-mismatch' })
  const reopened = backend()
  const readable = await reopened.kv.open(future)
  try {
    expect((await readable.loadAll()).tables['residents']).toEqual({ [residentId]: predecessor })
  } finally {
    await readable.close()
    await reopened.close()
  }
})
