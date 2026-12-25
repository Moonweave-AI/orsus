/** Undo of recorded operations: stored inverse execution, changed-since refusal, receipts, and handler registration. */
import { afterEach, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import Storage from '@moonweaveai/orsus-storage'
import { DomainFacility } from '@moonweaveai/orsus-storage-domain'
import { MemoryMediaPool, MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import SpaceRegistry, { pageMutationRevision } from '../src/index.ts'
import { UndoOperations, pageInverseInput } from '../src/undo.ts'

const contexts: Context[] = []
afterEach(async () => {
  for (const ctx of contexts.splice(0).reverse()) await ctx.fiber.dispose()
})

async function fixture() {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', new MemoryStorageBackend(new MemoryMediaPool()))
  const domain = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  ctx.storage.mount('domain', domain)
  ctx.provide('storageDomain', domain)
  await ctx.plugin(SpaceRegistry)
  const registry = ctx.spaceRegistry
  const space = await registry.createSpace('Undo')
  const owner = (await registry.inviteMember(space.id, null, 'Ada', 'owner', 'password-ada')).principalId
  const guest = (await registry.inviteMember(space.id, owner, 'Linus', 'guest', 'password-linus')).principalId
  const page = (await registry.createPage({ spaceId: space.id, title: 'Captured', kind: 'task', bodyKind: 'prose',
    mediaType: 'text/markdown', text: '', actorId: owner })).page
  const capture = (action = 'capture-task') => registry.recordActivity({ spaceId: space.id, actorId: owner, action, pageId: page.id,
    detail: 'Captured', kind: 'routine', source: 'ui', inverse: { operation: 'page.trash', input: {
      pageId: page.id, expectedStateRevision: pageMutationRevision(registry.getPage(page.id)!) } } })
  const request = (activityId: string, requestId = 'undo-1') => ({ spaceId: space.id, actorId: owner, activityId, requestId, source: 'ui' as const })
  const rows = () => registry.teamActivity({ spaceId: space.id, actorId: owner, limit: 20, cursor: null }).items
  return { registry, space, owner, guest, page, capture, request, rows }
}

it('runs the stored inverse, marks the row undone, and records the undo once per request id', async () => {
  const { registry, page, capture, request, rows } = await fixture()
  const activityId = await capture()
  expect(rows().find(row => row.id === activityId)).toMatchObject({ undoable: true, result: 'applied' })
  const undone = await registry.undoActivity({ ...request(activityId), origin: { kind: 'session-tool-call', sessionId: 's', toolCallId: 'c' } })
  expect(undone).toMatchObject({ activityId, operation: 'page.trash' })
  expect(registry.getPage(page.id)?.lifecycle).toBe('trashed')
  expect(rows().find(row => row.id === activityId)).toMatchObject({ undoable: false, result: 'undone' })
  expect(rows().find(row => row.id === undone.undoActivityId)).toMatchObject({ action: 'undo:capture-task', source: 'ui', kind: 'routine' })
  expect(await registry.undoActivity(request(activityId))).toEqual(undone)
  expect(rows().filter(row => row.action.startsWith('undo:'))).toHaveLength(1)
  await expect(registry.undoActivity(request(activityId, 'undo-2'))).rejects.toMatchObject({ code: 'activity/not-undoable' })
})

it('restores a trashed page through the page.untrash inverse', async () => {
  const { registry, space, owner, page, request } = await fixture()
  await registry.trashPage(page.id)
  const activityId = await registry.recordActivity({ spaceId: space.id, actorId: owner, action: 'trash', pageId: page.id, detail: 'x',
    inverse: { operation: 'page.untrash', input: { pageId: page.id, expectedStateRevision: pageMutationRevision(registry.getPage(page.id)!) } } })
  await registry.undoActivity(request(activityId))
  expect(registry.getPage(page.id)?.lifecycle).toBe('active')
})

it('refuses as changed since when the page changed after the operation, and writes nothing', async () => {
  const { registry, page, capture, request, rows } = await fixture()
  const activityId = await capture()
  await registry.updatePage(page.id, { title: 'Edited later' })
  await expect(registry.undoActivity(request(activityId))).rejects.toMatchObject({ code: 'activity/changed-since' })
  expect(registry.getPage(page.id)?.lifecycle).toBe('active')
  expect(rows().some(row => row.action.startsWith('undo:'))).toBe(false)
  expect(rows().find(row => row.id === activityId)).toMatchObject({ undoable: true, result: 'applied' })
})

it('refuses rows without an inverse, unknown inverses, other Spaces, and members who cannot edit', async () => {
  const { registry, space, owner, guest, page, request } = await fixture()
  const plain = await registry.recordActivity({ spaceId: space.id, actorId: owner, action: 'read-page', pageId: page.id, detail: 'x' })
  await expect(registry.undoActivity(request(plain))).rejects.toMatchObject({ code: 'activity/not-undoable' })
  const unknown = await registry.recordActivity({ spaceId: space.id, actorId: owner, action: 'x', pageId: null, detail: 'x',
    inverse: { operation: 'no.such.operation', input: null } })
  await expect(registry.undoActivity(request(unknown, 'undo-3'))).rejects.toMatchObject({ code: 'activity/not-undoable' })
  await expect(registry.undoActivity(request('missing', 'undo-4'))).rejects.toMatchObject({ code: 'page/not-found' })
  const other = await registry.createSpace('Other')
  await registry.inviteMember(other.id, null, 'Bo', 'owner', 'password-bo')
  await expect(registry.undoActivity({ ...request(plain, 'undo-5'), spaceId: other.id })).rejects.toThrow()
  await expect(registry.undoActivity({ ...request(plain, 'undo-6'), actorId: guest })).rejects.toThrow()
})

it('runs inverse operations that producers register, and rejects a second handler for the same name', async () => {
  const { registry, space, owner, request } = await fixture()
  const seen: unknown[] = []
  const dispose = registry.registerUndoOperation('label.restore', { check: () => {}, run: (command) => {
    seen.push(command)
    return Promise.resolve()
  } })
  const activityId = await registry.recordActivity({ spaceId: space.id, actorId: owner, action: 'label-delete', pageId: null, detail: 'x',
    inverse: { operation: 'label.restore', input: { id: 'l1' }, expectedRevision: 4 } })
  await registry.undoActivity(request(activityId))
  expect(seen).toEqual([{ spaceId: space.id, actorId: owner, requestId: 'undo-1', input: { id: 'l1' }, expectedRevision: 4 }])
  expect(() => registry.registerUndoOperation('label.restore', { check: () => {}, run: () => Promise.resolve() })).toThrow('already registered')
  dispose()
  dispose()
  const again = await registry.recordActivity({ spaceId: space.id, actorId: owner, action: 'label-delete', pageId: null, detail: 'x',
    inverse: { operation: 'label.restore', input: {} } })
  await expect(registry.undoActivity(request(again, 'undo-9'))).rejects.toMatchObject({ code: 'activity/not-undoable' })
})

it('keeps a restated inverse input on a row whose handler then fails, and runs the next undo from it', async () => {
  const { registry, space, owner, request, rows } = await fixture()
  const seen: unknown[] = []
  registry.registerUndoOperation('put.back', { check: () => {}, run: async (command, restate) => {
    seen.push(command.input)
    if (seen.length > 1) return
    await restate({ rev: 3 })
    throw new Error('refused and put back')
  } })
  const activityId = await registry.recordActivity({ spaceId: space.id, actorId: owner, action: 'x', pageId: null, detail: 'x',
    inverse: { operation: 'put.back', input: { rev: 1 } } })
  await expect(registry.undoActivity(request(activityId))).rejects.toMatchObject({ code: 'command/outcome-unknown' })
  expect(rows().find(row => row.id === activityId)).toMatchObject({ undoable: true, result: 'applied' })
  await registry.undoActivity(request(activityId, 'undo-2'))
  expect(seen).toEqual([{ rev: 1 }, { rev: 3 }])
  expect(rows().find(row => row.id === activityId)).toMatchObject({ undoable: false, result: 'undone' })
})

it('passes other handler failures through unchanged', async () => {
  const { registry, space, owner, request } = await fixture()
  registry.registerUndoOperation('always.fails', { check: () => {}, run: () => Promise.reject(new Error('inverse failed')) })
  const activityId = await registry.recordActivity({ spaceId: space.id, actorId: owner, action: 'x', pageId: null, detail: 'x',
    inverse: { operation: 'always.fails', input: null } })
  await expect(registry.undoActivity(request(activityId))).rejects.toThrow()
})

it('passes a check refusal other than a changed target through unchanged and reserves nothing', async () => {
  const { registry, space, owner, request } = await fixture()
  registry.registerUndoOperation('needs.permission', { check: () => { throw new Error('no write access') }, run: () => Promise.resolve() })
  const activityId = await registry.recordActivity({ spaceId: space.id, actorId: owner, action: 'x', pageId: null, detail: 'x',
    inverse: { operation: 'needs.permission', input: null } })
  await expect(registry.undoActivity(request(activityId))).rejects.toThrow('no write access')
  await expect(registry.undoActivity(request(activityId))).rejects.toThrow('no write access')
})

it('reads page inverses and rejects stored input that names no page', () => {
  expect(pageInverseInput({ pageId: 'p', expectedStateRevision: 'r' })).toEqual({ pageId: 'p', expectedStateRevision: 'r' })
  expect(pageInverseInput({ pageId: 'p' })).toEqual({ pageId: 'p', expectedStateRevision: undefined })
  for (const input of [null, 'p', [], {}, { pageId: 1 }]) expect(() => pageInverseInput(input)).toThrow('no page id')
  expect(new UndoOperations().get('x')).toBeUndefined()
})

it('runs a page inverse that names no state revision without a changed-since check', async () => {
  const { registry, space, owner, page, request } = await fixture()
  const activityId = await registry.recordActivity({ spaceId: space.id, actorId: owner, action: 'capture-task', pageId: page.id, detail: 'x',
    inverse: { operation: 'page.trash', input: { pageId: page.id } } })
  await registry.updatePage(page.id, { title: 'Edited later' })
  await registry.undoActivity(request(activityId))
  expect(registry.getPage(page.id)?.lifecycle).toBe('trashed')
})

it('keeps a workspace entity, text, and approval item on the row and carries the entity to the undo row', async () => {
  const { registry, space, owner, page, request, rows } = await fixture()
  const activityId = await registry.recordActivity({ spaceId: space.id, actorId: owner, action: 'label.create', pageId: null, detail: 'label.created',
    entity: { kind: 'label', id: 'l1', label: 'Bug' }, text: { key: 'label.created', params: { name: 'Bug' } }, itemId: 'item-1',
    inverse: { operation: 'page.trash', input: { pageId: page.id, expectedStateRevision: pageMutationRevision(registry.getPage(page.id)!) } } })
  expect(rows().find(row => row.id === activityId)).toMatchObject({
    entity: { kind: 'label', id: 'l1', label: 'Bug' }, text: { key: 'label.created', params: { name: 'Bug' } }, itemId: 'item-1',
  })
  const undone = await registry.undoActivity(request(activityId))
  expect(rows().find(row => row.id === undone.undoActivityId)).toMatchObject({
    entity: { kind: 'label', id: 'l1', label: 'Bug' }, text: { key: 'activity.undone', params: { action: 'label.create' } },
  })
})
