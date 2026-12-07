/** Stored v3 residents upgrade to v4 on both storage backends without gaining access or losing a denial. */

import { join } from 'node:path'
import { Context } from '@moonweaveai/cordis'
import Storage from '@moonweaveai/cantilune-storage'
import { descriptorOf, DomainFacility } from '@moonweaveai/cantilune-storage-domain'
import { JsonStorageBackend } from '@moonweaveai/cantilune-storage-json'
import { Config as SqliteConfig, SqliteStorageBackend } from '@moonweaveai/cantilune-storage-sqlite'
import { expect, it } from 'vitest'
import { openResidentDomain, residentCharterMigration } from '../src/charter-migration.ts'
import { resolvePluginPermissions } from '../src/index.ts'
import { residentDomainSpec } from '../src/schema.ts'
import { approval, charterDraft, makeRoot } from './harness.ts'

const stored = { ...approval, at: approval.at.getTime() }
const capabilities = {
  model: 'mock/legacy', systemPrompt: 'Legacy.', skills: [], mcpServers: ['library'],
  plugins: ['@moonweaveai/cantilune-tool-skill', '@moonweaveai/cantilune-tool-todo'],
}
const descriptor = descriptorOf(residentDomainSpec)
const v3 = { ...descriptor, version: 3 }

function charter(id: string, revision: number) {
  return { ...charterDraft({ capabilities }), residentId: id, revision }
}

function record(id: string, state: string) {
  const base = { id, name: id, state, charterRevision: 1, createdAt: 12 }
  return state === 'archived' ? { ...base, archivedAt: 20, archivedBy: stored } : base
}

/** Residents by id with their stored state and the state expected after the upgrade. */
const residents = {
  'on-probation': ['probation', 'active'],
  'dormant': ['dormant', 'active'],
  'active': ['active', 'active'],
  'archived': ['archived', 'archived'],
  'frozen-probation': ['probation', 'probation'],
  'fenced-dormant': ['dormant', 'dormant'],
} as const

const freezes = {
  admission_freezes: { 'frozen-probation': 'editor pause' },
  offboarding_admission_fences: { 'fenced-dormant': 'offboarding-1' },
}

const threadFreeze = {
  sessionId: 'session-1', residentId: 'on-probation', topicKey: 'main', reason: 'monitor', frozenAt: 15,
}

type Engine = 'json' | 'sqlite'

function backendFor(engine: Engine, root: string): JsonStorageBackend | SqliteStorageBackend {
  return engine === 'json'
    ? new JsonStorageBackend(root)
    : new SqliteStorageBackend(SqliteConfig({ path: join(root, 'store.sqlite') }))
}

async function seed(engine: Engine, root: string, extra: Record<string, unknown> = {}): Promise<void> {
  const backend = backendFor(engine, root)
  const unit = await backend.kv.open(v3)
  try {
    for (const [id, [state]] of Object.entries(residents)) {
      await unit.putRecord('residents', id, { ...record(id, state), ...extra })
      await unit.putRecord('charter_revisions', `${id}:1`, {
        state: 'applied', residentId: id, revision: 1, charter: charter(id, 1), approvedBy: stored, createdAt: 12,
      })
    }
    await unit.putRecord('charter_revisions', 'draft:proposal-1', {
      state: 'draft', id: 'proposal-1', residentId: 'active', baseRevision: 1, charter: charter('active', 2),
      reason: 'Pending', proposer: { kind: 'human', principal: 'principal-owner' }, createdAt: 13,
    })
    for (const [table, rows] of Object.entries(freezes)) {
      for (const [key, value] of Object.entries(rows)) await unit.putRecord(table, key, value)
    }
    await unit.putRecord('thread_freezes', threadFreeze.sessionId, threadFreeze)
    await unit.putRecord('resident_thread', threadFreeze.sessionId, {
      residentId: 'on-probation', topicKey: 'main', sessionId: threadFreeze.sessionId, kind: 'main', state: 'open',
      lastActivityAt: 14,
    })
  } finally {
    await unit.close()
    await backend.close()
  }
}

async function read(engine: Engine, root: string, unitDescriptor: typeof descriptor) {
  const backend = backendFor(engine, root)
  try {
    const unit = await backend.kv.open(unitDescriptor)
    try {
      return await unit.loadAll()
    } finally {
      await unit.close()
    }
  } finally {
    await backend.close()
  }
}

async function upgrade(engine: Engine, root: string): Promise<void> {
  const ctx = new Context()
  const backend = backendFor(engine, root)
  try {
    await ctx.plugin(Storage)
    ctx.storage.backend.register('test', backend)
    const domain = await openResidentDomain(new DomainFacility(ctx, { backend: 'test' }))
    await domain.close()
  } finally {
    await ctx.fiber.dispose()
    await backend.close()
  }
}

it.each(['json', 'sqlite'] as const)('upgrades stored %s v3 data, keeping every denial and charter revision', async (engine) => {
  const root = await makeRoot()
  await seed(engine, root)
  const before = await read(engine, root, v3)

  await upgrade(engine, root)
  const after = await read(engine, root, descriptor)
  for (const [id, [state, expected]] of Object.entries(residents)) {
    expect(after.tables['residents']?.[id]).toEqual({ ...record(id, state), state: expected })
  }
  for (const table of ['charter_revisions', 'resident_thread', 'thread_freezes', ...Object.keys(freezes)]) {
    expect(after.tables[table]).toEqual(before.tables[table])
  }
  const parsed = residentDomainSpec.tables.charter_revisions.valueSchema.parse(after.tables['charter_revisions']?.['active:1'])
  expect(parsed.charter.capabilities).toEqual(capabilities)
  expect(resolvePluginPermissions(parsed.charter.capabilities!)).toEqual({
    '@moonweaveai/cantilune-tool-skill': 'read', '@moonweaveai/cantilune-tool-todo': 'read', 'mcp:library': 'read',
  })

  await expect(read(engine, root, v3)).rejects.toMatchObject({ code: 'version-mismatch' })
  await upgrade(engine, root)
  expect((await read(engine, root, descriptor)).tables).toEqual(after.tables)
})

it.each(['json', 'sqlite'] as const)('leaves %s v3 data unchanged when a stored record is invalid', async (engine) => {
  const root = await makeRoot()
  await seed(engine, root, { createdAt: -1 })
  const before = await read(engine, root, v3)
  await expect(upgrade(engine, root)).rejects.toThrow()
  expect((await read(engine, root, v3)).tables).toEqual(before.tables)
})

it('maps lifecycle states when a predecessor snapshot has no freeze tables', () => {
  const mutations = residentCharterMigration.prepare({
    tables: { residents: { dormant: record('dormant', 'dormant') }, charter_revisions: {
      'dormant:1': { residentId: 'dormant', revision: 1, charter: charter('dormant', 1), approvedBy: stored, createdAt: 12 },
    }, resident_thread: {} },
    global: undefined,
  })
  expect(mutations).toContainEqual({
    operation: 'put', table: 'residents', key: 'dormant', value: { ...record('dormant', 'dormant'), state: 'active' },
  })
})
