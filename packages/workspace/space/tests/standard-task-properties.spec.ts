/** Standard Estimate and Start properties of task databases and tasks. */

import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import Storage from '@moonweaveai/cantilune-storage'
import { DomainFacility } from '@moonweaveai/cantilune-storage-domain'
import { MemoryMediaPool, MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import SpaceRegistry, { STANDARD_TASK_PROPERTIES, STANDARD_TASK_PROPERTY_IDS } from '../src/index.ts'
import { withStandardTaskProperties } from '../src/standard-task-properties.ts'

const contexts: Context[] = []
afterEach(async () => {
  for (const ctx of contexts.splice(0).reverse()) await ctx.fiber.dispose()
})

async function boot() {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', new MemoryStorageBackend(new MemoryMediaPool()))
  const domain = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  ctx.storage.mount('domain', domain)
  ctx.provide('storageDomain', domain)
  await ctx.plugin(SpaceRegistry)
  return ctx.spaceRegistry
}

async function taskDatabase(registry: SpaceRegistry, spaceId: string) {
  const database = await registry.createPage({ spaceId, title: 'Tasks', kind: 'organization', bodyKind: 'prose', mediaType: 'text/plain' })
  await registry.defineDatabase(database.page.id, [{ name: 'Stage', type: 'status' }], 'owner')
  return database.page.id
}

describe('standard task properties', () => {
  it('adds only the missing definitions and keeps a renamed one', () => {
    expect(withStandardTaskProperties(STANDARD_TASK_PROPERTIES)).toBeNull()
    const renamed = { ...STANDARD_TASK_PROPERTIES[0]!, name: 'Points' }
    expect(withStandardTaskProperties([renamed])).toEqual([renamed, STANDARD_TASK_PROPERTIES[1]])
  })

  it('adds Estimate and Start to a database when its first task is created, and never twice', async () => {
    const registry = await boot()
    const space = await registry.createSpace('Work')
    const databaseId = await taskDatabase(registry, space.id)
    const before = registry.snapshot(space.id).databases.find(item => item.pageId === databaseId)!
    expect(before.properties.map(property => property.id)).not.toContain(STANDARD_TASK_PROPERTY_IDS.estimate)
    await registry.createPage({ spaceId: space.id, parentId: databaseId, title: 'One', kind: 'task', bodyKind: 'prose', mediaType: 'text/plain' })
    const first = registry.snapshot(space.id).databases.find(item => item.pageId === databaseId)!
    expect(first.properties.filter(property => property.id.startsWith('std:')))
      .toEqual([{ id: 'std:task-estimate', name: 'Estimate', type: 'number' }, { id: 'std:task-start', name: 'Start', type: 'date' }])
    expect(first.revision).toBe(before.revision + 1)
    await registry.createPage({ spaceId: space.id, parentId: databaseId, title: 'Two', kind: 'task', bodyKind: 'prose', mediaType: 'text/plain' })
    expect(registry.snapshot(space.id).databases.find(item => item.pageId === databaseId)).toEqual(first)
  })

  it('stores Estimate and Start values on a task outside a database and shows them in the snapshot', async () => {
    const registry = await boot()
    const space = await registry.createSpace('Work')
    const task = (await registry.createPage({ spaceId: space.id, title: 'Loose', kind: 'task', bodyKind: 'prose', mediaType: 'text/plain' })).page
    expect(registry.snapshot(space.id).pageMeta.find(meta => meta.pageId === task.id)?.properties ?? []).toEqual([])
    await expect(registry.setProperty(task.id, STANDARD_TASK_PROPERTY_IDS.estimate, '5', 'owner', null)).resolves.toMatchObject({ stored: true })
    await registry.setProperty(task.id, STANDARD_TASK_PROPERTY_IDS.start, '2026-12-01T09:00:00.000Z', 'owner', null)
    expect(registry.snapshot(space.id).propertyValues.filter(value => value.pageId === task.id)
      .map(value => [value.propertyId, value.text]).sort())
      .toEqual([['std:task-estimate', '5'], ['std:task-start', '2026-12-01T09:00:00.000Z']])
    const note = (await registry.createPage({ spaceId: space.id, title: 'Doc', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain' })).page
    await expect(registry.setProperty(note.id, STANDARD_TASK_PROPERTY_IDS.estimate, '5', 'owner', null)).rejects.toMatchObject({ code: 'page/not-found' })
  })

  it('migrates databases that already hold tasks, once', async () => {
    const registry = await boot()
    const space = await registry.createSpace('Work')
    const other = await registry.createSpace('Other')
    const databaseId = await taskDatabase(registry, space.id)
    const empty = await taskDatabase(registry, other.id)
    const task = await registry.createPage({ spaceId: space.id, parentId: databaseId, title: 'One', kind: 'task', bodyKind: 'prose', mediaType: 'text/plain' })
    const stripped = registry.snapshot(space.id).databases.find(item => item.pageId === databaseId)!
    await registry.removePropertyDefinition({ pageId: databaseId, scope: 'database', propertyId: STANDARD_TASK_PROPERTY_IDS.start,
      actorId: 'owner', expectedRevision: stripped.revision })
    await registry.removePropertyDefinition({ pageId: databaseId, scope: 'database', propertyId: STANDARD_TASK_PROPERTY_IDS.estimate,
      actorId: 'owner', expectedRevision: stripped.revision + 1 })
    expect(await registry.backfillStandardTaskProperties(space.id)).toBe(1)
    expect(await registry.backfillStandardTaskProperties()).toBe(0)
    expect(registry.snapshot(space.id).databases.find(item => item.pageId === databaseId)?.properties.map(property => property.id))
      .toEqual(expect.arrayContaining(['std:task-estimate', 'std:task-start']))
    expect(registry.snapshot(other.id).databases.find(item => item.pageId === empty)?.properties.map(property => property.id))
      .not.toContain('std:task-estimate')
    expect(task.page.parentId).toBe(databaseId)
  })
})
