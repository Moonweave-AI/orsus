import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import Storage from '@moonweaveai/cantilune-storage'
import { DomainFacility } from '@moonweaveai/cantilune-storage-domain'
import { MemoryMediaPool, MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import SpaceRegistry, { type SpaceRecordEvent } from '../src/index.ts'

const contexts: Context[] = []
afterEach(async () => {
  await Promise.all(contexts.splice(0).map(context => context.fiber.dispose()))
})

async function boot() {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', new MemoryStorageBackend(new MemoryMediaPool()))
  const facility = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  ctx.storage.mount('domain', facility)
  ctx.provide('storageDomain', facility)
  await ctx.plugin(SpaceRegistry)
  const events: SpaceRecordEvent[] = []
  ctx.on('space/record-event', (event) => { events.push(event) })
  const space = ctx.spaceRegistry
  const created = await space.createSpace('Work')
  const database = await space.createPage({
    spaceId: created.id, title: 'Tasks', kind: 'organization', bodyKind: 'prose', mediaType: 'text/plain', text: '', organizationRole: 'database',
  })
  const defined = await space.defineDatabase(database.page.id, [{ name: 'Status', type: 'text' }], 'owner')
  const propertyId = defined.database.properties[0]?.id ?? ''
  return { space, spaceId: created.id, database: database.page.id, propertyId, events, revision: defined.database.revision }
}

describe('record events', () => {
  it('emits one event after each durable record change', async () => {
    const { space, spaceId, database, propertyId, events } = await boot()
    events.length = 0
    const row = await space.createPage({
      spaceId, title: 'Row', kind: 'task', bodyKind: 'prose', mediaType: 'text/plain', text: '', parentId: database, actorId: 'owner',
    })
    expect(events).toEqual([{ spaceId, pageId: row.page.id, kind: 'created', actorId: 'owner' }])
    events.length = 0
    await space.createPage({ spaceId, title: 'Host made', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: '' })
    expect(events[0]).toMatchObject({ kind: 'created', actorId: 'owner' })
    events.length = 0
    await space.transitionTask(row.page.id, 'queued', 'owner')
    expect(events).toEqual([{ spaceId, pageId: row.page.id, kind: 'status-changed', actorId: 'owner', from: 'draft', to: 'queued' }])
    events.length = 0
    await space.setProperty(row.page.id, propertyId, 'Open', 'owner', null)
    await space.setProperty(row.page.id, propertyId, 'Open', 'owner', 'Open')
    expect(events).toEqual([{ spaceId, pageId: row.page.id, kind: 'property-changed', actorId: 'owner', propertyId, from: null, to: 'Open' }])
    events.length = 0
    const comment = await space.addComment({
      pageId: row.page.id, revisionId: row.page.headRevisionId, anchor: '', anchorUnit: 'none', body: 'hello', authorId: 'owner',
    })
    expect(events).toEqual([{ spaceId, pageId: row.page.id, kind: 'comment-created', actorId: 'owner', commentId: comment.comment.id }])
  })

  it('emits nothing when a change is rejected', async () => {
    const { space, spaceId, database, propertyId, events } = await boot()
    const row = await space.createPage({ spaceId, title: 'Row', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: '', parentId: database })
    events.length = 0
    await expect(space.transitionTask(row.page.id, 'queued', 'owner')).rejects.toMatchObject({ code: 'not-a-task' })
    await expect(space.setProperty(row.page.id, 'no-such-property', 'x', 'owner', null)).rejects.toThrow()
    await expect(space.setProperty(row.page.id, propertyId, 'x', 'owner', 'stale')).rejects.toThrow(/changed/)
    expect(events).toEqual([])
  })

  it('emits a button event after the button operation dispatches', async () => {
    const { space, spaceId, database, events, revision } = await boot()
    const row = await space.createPage({ spaceId, title: 'Row', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: '', parentId: database })
    const added = await space.addProperty(database, 'Go', 'button', 'owner', revision)
    const buttonId = added.database?.properties.find(item => item.type === 'button')?.id ?? ''
    const agent = await space.upsertAgent({
      spaceId, name: 'Scribe', duty: '', instructions: '', modelId: 'cantilune/default', toolPreset: 'read', mayOwnTasks: false,
      avatar: { kind: 'monogram' }, shareLevel: 'interact',
    })
    await space.addTrigger(spaceId, database, buttonId, agent.id)
    events.length = 0
    await space.executePropertyButton(row.page.id, buttonId, 'owner')
    expect(events.filter(event => event.kind === 'button-pressed')).toEqual([
      { spaceId, pageId: row.page.id, kind: 'button-pressed', actorId: 'owner', propertyId: buttonId },
    ])
  })
})

describe('automation reads', () => {
  it('reads the stored fields of a page and its property text', async () => {
    const { space, spaceId, database, propertyId } = await boot()
    const row = await space.createPage({ spaceId, title: 'Row', kind: 'task', bodyKind: 'prose', mediaType: 'text/plain', text: '', parentId: database, actorId: 'owner' })
    await space.updatePage(row.page.id, { tags: ['hot'], dueAt: '2026-11-20T00:00:00.000Z' })
    await space.setProperty(row.page.id, propertyId, 'Open', 'owner', null)
    const sibling = await space.createPage({
      spaceId, title: 'Sibling', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: '', parentId: database,
    })
    await space.setProperty(sibling.page.id, propertyId, 'Other', 'owner', null)
    expect(space.recordSnapshot(row.page.id)).toMatchObject({
      id: row.page.id, spaceId, parentId: database, title: 'Row', kind: 'task', lifecycle: 'active', status: 'draft', assigneeAgentId: null,
      dueAt: '2026-11-20T00:00:00.000Z', tags: ['hot'], createdBy: 'owner', properties: { [propertyId]: 'Open' },
    })
    expect(space.recordSnapshot('missing')).toBeUndefined()
  })

  it('lists the property automations and buttons of one space and marks button properties', async () => {
    const { space, spaceId, database, propertyId, revision } = await boot()
    const agent = await space.upsertAgent({
      spaceId, name: 'Scribe', duty: '', instructions: '', modelId: 'cantilune/default', toolPreset: 'read', mayOwnTasks: false,
      avatar: { kind: 'monogram' }, shareLevel: 'interact',
    })
    const added = await space.addProperty(database, 'Go', 'button', 'owner', revision)
    const buttonId = added.database?.properties.find(item => item.type === 'button')?.id ?? ''
    await space.addTrigger(spaceId, database, propertyId, agent.id)
    await space.addTrigger(spaceId, database, buttonId, agent.id)
    const other = await space.createSpace('Other')
    expect(space.listPropertyTriggers(other.id)).toEqual([])
    expect(space.listPropertyTriggers(spaceId).map(trigger => [trigger.propertyId, trigger.button]).sort()).toEqual(
      [[buttonId, true], [propertyId, false]].sort(),
    )
    const row = await space.createPage({ spaceId, title: 'Page', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: '' })
    const own = await space.savePropertyDefinition({ pageId: row.page.id, scope: 'page', name: 'Own', type: 'text', actorId: 'owner', expectedRevision: 0 })
    await space.addTrigger(spaceId, row.page.id, own.propertyId ?? '', agent.id)
    expect(space.listPropertyTriggers(spaceId).find(trigger => trigger.databasePageId === row.page.id)).toMatchObject({ button: false })
  })
})
