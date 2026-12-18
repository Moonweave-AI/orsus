/** Authored Space entity profiles and alias projections use a persistent engine. */

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@moonweaveai/cordis'
import { ResidentId } from '@moonweaveai/orsus-experimental-memory'
import { SessionId } from '@moonweaveai/orsus-session'
import { expect, it, onTestFinished } from 'vitest'
import { OrsusMemoryEnginePlugin } from '../src/cordis-bridge.ts'

const resident = ResidentId('researcher')
const scope = { layer: 'space', id: 'team:alpha' } as const
const other = { layer: 'space', id: 'other' } as const

function temporaryDatabase(): string {
  const root = mkdtempSync(join(tmpdir(), 'orsus-entity-directory-'))
  onTestFinished(() => { rmSync(root, { recursive: true, force: true }) })
  return join(root, 'memory.sqlite')
}

async function open(path: string) {
  const ctx = new Context()
  const fiber = ctx.plugin(OrsusMemoryEnginePlugin, { storageMode: 'embedded', path, tenantId: 'entity-directory' })
  await fiber
  if (ctx.memoryEngine === undefined) throw new Error('Expected engine service')
  return { memory: ctx.memory, engine: ctx.memoryEngine, close: () => fiber.dispose() }
}

it('persists entity profile patches across restart, isolates scopes and retires a forgotten source', async () => {
  const db = temporaryDatabase()
  const writer = await open(db)
  try {
    await writer.memory.updateEntitySummary(scope.id, ' Mercury ', { entityType: 'project', summary: 'Research' })
    await writer.memory.updateEntitySummary(scope.id, 'mercury', { summary: 'Research programme' })
    await writer.memory.updateEntitySummary(other.id, 'Mercury', { entityType: 'person', summary: 'External lead' })
  } finally {
    await writer.close()
  }
  const { memory, engine, close } = await open(db)
  try {
    const rows = await memory.listEntitySummaries({ scopes: [scope] })
    expect(rows).toMatchObject([{
      scopeId: scope.id, entityName: 'Mercury', entityType: 'project', summary: 'Research programme',
    }])
    expect(await memory.listEntitySummaries({ scopes: [{ layer: 'agent', id: scope.id }] })).toEqual([])
    expect(await memory.listEntitySummaries({ scopes: [] })).toEqual([])
    expect(await memory.listEntitySummaries({ scopes: [other], scopeIds: [scope.id] })).toEqual([])
    const models = await engine.listMentalModels?.(resident, { scopes: [scope], kind: 'entity' })
    expect(models).toHaveLength(1)
    const sourceId = models?.[0]?.sourceObservationIds[0]
    if (sourceId === undefined) throw new Error('Missing edit source')
    await engine.forgetWithClosure(resident, { scope, observationIds: [sourceId] })
    expect(await memory.listEntitySummaries({ scopes: [scope] })).toEqual([])
    expect(await memory.listEntitySummaries({ scopeIds: [other.id] })).toMatchObject([{ summary: 'External lead' }])
    await memory.updateEntitySummary(other.id, 'Mercury', { summary: '' })
    expect(await memory.listEntitySummaries({ scopes: [other] })).toMatchObject([{ summary: '', entityType: 'person' }])
  } finally {
    await close()
  }
})

it('merges names and graph references only in the selected Space and replays whole-scope deletion on restore', async () => {
  const db = temporaryDatabase()
  const writer = await open(db)
  const validFrom = new Date('2025-01-01T00:00:00.000Z')
  try {
    for (const target of [scope, other]) {
      await writer.memory.remember({
        resident, scope: target, statement: 'Pilot supports Earth.', entities: ['Pilot', 'Earth'],
        entity: 'Pilot', validFrom, trust: 'verified', source: { session: SessionId(target.id), seq: 1 },
        relations: [{ sourceEntity: 'Pilot', relation: 'supports', targetEntity: 'Earth' }],
      })
    }
    await writer.memory.updateEntitySummary(scope.id, 'Pilot', { summary: 'First flight' })
    await writer.memory.mergeEntities(scope.id, 'Pilot', ['Preview'])
    await expect(writer.memory.mergeEntities(scope.id, 'Mercury', ['Pilot', 'PILOT'])).resolves.toBe(2)
    await expect(writer.memory.mergeEntities(scope.id, 'Mercury', ['pilot'])).resolves.toBe(0)
    await expect(writer.memory.mergeEntities(scope.id, 'Pilot', ['Mercury'])).rejects.toMatchObject({ code: 'MEMORY_INVALID_REQUEST' })
  } finally {
    await writer.close()
  }
  const { memory, engine, close } = await open(db)
  try {
    expect(await memory.listEntityAliases(other.id)).toEqual([])
    expect(await memory.listEntityAliases(scope.id)).toMatchObject([
      { canonicalName: 'Mercury', alias: 'Pilot' }, { canonicalName: 'Mercury', alias: 'Preview' },
    ])
    const page = await memory.listFacts({ resident, scopes: [scope, other], limit: 10 })
    expect(page.items.find(item => item.scope?.id === scope.id)).toMatchObject({
      entity: 'Mercury', entities: ['Mercury', 'Earth'], statement: 'Pilot supports Earth.',
    })
    expect(page.items.find(item => item.scope?.id === other.id)?.entities).toEqual(['Pilot', 'Earth'])
    const canonicalOnly = await memory.listFacts({ resident, scopes: [scope, other], entity: 'Mercury', limit: 1 })
    expect(canonicalOnly.items).toMatchObject([{ scope, entity: 'Mercury' }])
    expect(canonicalOnly.next).toBeUndefined()
    const spelling = await memory.listFacts({ resident, scopes: [scope, other], entity: 'pilot', limit: 1 })
    expect(spelling.next).toBeDefined()
    const remaining = await memory.listFacts({ resident, scopes: [scope, other], entity: 'pilot', limit: 1, after: spelling.next })
    expect(remaining.next).toBeUndefined()
    expect([spelling.items[0]?.entity, remaining.items[0]?.entity].sort()).toEqual(['Mercury', 'Pilot'])
    const edges = await memory.listEdges(resident, { scopes: [scope], limit: 10 })
    expect(edges).toMatchObject([{ sourceEntity: 'Mercury', targetEntity: 'Earth' }])
    expect(await memory.listEdges(resident, { scopes: [scope, other], entity: 'Preview', limit: 10 })).toMatchObject([
      { sourceEntity: 'Mercury', targetEntity: 'Earth', scope },
    ])
    expect(await memory.listEntitySummaries({ scopes: [scope] })).toMatchObject([{ entityName: 'Mercury', summary: 'First flight' }])
    await memory.updateEntitySummary(scope.id, 'Preview', { summary: 'Renamed' })
    expect(await memory.listEntitySummaries({ scopes: [scope] })).toMatchObject([{ entityName: 'Mercury', summary: 'Renamed' }])
    const backup = await engine.createBackup?.()
    if (backup?.ok !== true) throw new Error('Expected backup')
    await engine.forgetWithClosure(resident, { scope, deleteEntireScope: true })
    expect(await memory.listEntityAliases(scope.id)).toEqual([])
    expect((await engine.restoreBackup?.({ backupPath: backup.backupPath, replayTombstones: true }))?.ok).toBe(true)
    expect(await memory.listEntityAliases(scope.id)).toEqual([])
    expect(await memory.listEntitySummaries({ scopes: [scope] })).toEqual([])
    await expect(memory.updateEntitySummary(scope.id, 'Mercury', { summary: 'revoked' }))
      .rejects.toMatchObject({ code: 'SOURCE_REVOKED' })
    await expect(memory.mergeEntities(scope.id, 'Mercury', ['Preview'])).rejects.toMatchObject({ code: 'SOURCE_REVOKED' })
    expect((await memory.listFacts({ resident, scopes: [other], limit: 10 })).items).toHaveLength(1)
  } finally {
    await close()
  }
})
