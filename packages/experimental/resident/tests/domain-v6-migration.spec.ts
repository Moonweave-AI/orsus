/** Stored v5 residents upgrade to v6 unchanged, and the charter `heartbeat` section survives a round trip and is validated. */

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
const v5 = { ...descriptor, version: 5 }
const heartbeat = {
  intervalMinutes: 20,
  jitterMinutes: 4,
  timeZone: 'Asia/Shanghai',
  activeHours: { start: '08:00', end: '22:30' },
  quietHours: [{ start: '12:00', end: '13:00' }],
  checklist: ['Check the release calendar'],
  idleBudgetShare: 0.25,
} as const

type Engine = 'json' | 'sqlite'

function backendFor(engine: Engine, root: string): JsonStorageBackend | SqliteStorageBackend {
  return engine === 'json'
    ? new JsonStorageBackend(root)
    : new SqliteStorageBackend(SqliteConfig({ path: join(root, 'store.sqlite') }))
}

it.each(['json', 'sqlite'] as const)('upgrades stored %s v5 data and keeps the charter heartbeat section', async (engine) => {
  const root = await makeRoot()
  const seeded = backendFor(engine, root)
  const unit = await seeded.kv.open(v5)
  const charters = { 'with-beat': { ...charterDraft(), heartbeat }, 'without-beat': charterDraft() }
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
    const withBeat = domain.table('charter_revisions').get('with-beat:1')
    const without = domain.table('charter_revisions').get('without-beat:1')
    expect(withBeat?.state === 'applied' && withBeat.charter.heartbeat).toEqual(heartbeat)
    expect(without?.state === 'applied' && without.charter.heartbeat).toBeUndefined()
    await domain.close()
  } finally {
    await ctx.fiber.dispose()
    await backend.close()
  }
  const after = backendFor(engine, root)
  try {
    await expect(after.kv.open(v5)).rejects.toMatchObject({ code: 'version-mismatch' })
  } finally {
    await after.close()
  }
})

it('accepts a complete heartbeat section and a minimal one', () => {
  const base = { ...charterDraft(), residentId: 'r', revision: 1 }
  expect(charterSchema.parse({ ...base, heartbeat }).heartbeat).toEqual(heartbeat)
  expect(charterSchema.parse({ ...base, heartbeat: {} }).heartbeat).toEqual({})
})

it.each([
  ['an unknown field', { retries: 3 }],
  ['a zero interval', { intervalMinutes: 0 }],
  ['jitter not below the interval', { intervalMinutes: 10, jitterMinutes: 10 }],
  ['an unknown time zone', { timeZone: 'Mars/Olympus' }],
  ['a malformed window time', { activeHours: { start: '8:00', end: '22:00' } }],
  ['an empty window', { quietHours: [{ start: '09:00', end: '09:00' }] }],
  ['a blank checklist item', { checklist: ['  '] }],
  ['an idle share above one', { idleBudgetShare: 1.5 }],
])('rejects %s', (_label, section) => {
  const base = { ...charterDraft(), residentId: 'r', revision: 1 }
  expect(charterSchema.safeParse({ ...base, heartbeat: section }).success).toBe(false)
})
