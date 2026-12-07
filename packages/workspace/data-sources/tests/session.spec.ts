/** Session source reads use exact immutable prefixes and current authority without exposing private events. */
import { createSystemMessage } from '@moonweaveai/cantilune-llm'
import { expect, it, onTestFinished, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import Storage from '@moonweaveai/cantilune-storage'
import { DomainFacility } from '@moonweaveai/cantilune-storage-domain'
import SpaceRegistry from '@moonweaveai/cantilune-space'
import SessionStore, { SessionId, type Session } from '@moonweaveai/cantilune-session'
import SessionQueryEngine, { type SessionObservation } from '@moonweaveai/cantilune-session-query'
import { createUserMessage, createMessage } from '@moonweaveai/cantilune-llm'
import type { DataAccess, DataReference, DataTarget } from '@moonweaveai/cantilune-data-tree'
import { MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import { sessionAdapter } from '../src/session.ts'

class ObservationQuery extends SessionQueryEngine {
  searchSessions(): never { throw new Error('Session source reads must not search the full corpus') }
  searchEvents(): never { throw new Error('Session source reads must not search private events') }
}
function appendUser(session: Session, text: string): void {
  session.append('user/message', createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }), { surfaceOp: 'append' })
}
async function fixture() {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', new MemoryStorageBackend())
  const facility = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  ctx.storage.mount('domain', facility)
  ctx.provide('storageDomain', facility)
  await ctx.plugin(SpaceRegistry)
  await ctx.plugin(SessionStore)
  await ctx.plugin(ObservationQuery)
  const space = await ctx.spaceRegistry.createSpace('Session source')
  const session = ctx.sessions.create(SessionId('visible:session'))
  session.append('system/message', { turn: 1, step: 1, message: createSystemMessage('Private system instructions') }, { surfaceOp: 'append' })
  appendUser(session, 'Exact original evidence')
  session.append('assistant/message', { stream: [], turn: 1, step: 1, message: createMessage({ role: 'assistant',
    content: [{ type: 'text', text: 'Visible answer' }], source: { kind: 'model', provider: 'test', model: 'test' } }) }, { surfaceOp: 'append' })
  const adapter = sessionAdapter(ctx)
  const access: DataAccess = { actorId: 'owner', scopes: [{ sourceKind: 'session', scopeId: space.id }], sessionId: session.id }
  const target = (objectId: string): DataTarget => ({ sourceKind: 'session', scopeId: space.id, objectId })
  const reference = (objectId: string, versionId?: string): DataReference => ({ target: target(objectId),
    selection: versionId === undefined ? { mode: 'current' } : { mode: 'pinned', versionId } })
  const messageId = (seq: number) => `event:${encodeURIComponent(session.id)}:${seq}`
  return { ctx, space, session, adapter, access, target, reference, messageId }
}

it('paginates visible messages inside one immutable prefix and excludes appended or private events', async () => {
  const { adapter, access, session, target, messageId } = await fixture()
  const first = await adapter.list(access, target(session.id), { limit: 1 })
  expect(first).toMatchObject({ status: 'resolved', value: { items: [], completeness: 'partial', nextCursor: '2:1', revision: 'prefix:2' } })
  const second = await adapter.list(access, target(session.id), { limit: 1, cursor: '2:1' })
  expect(second).toMatchObject({ status: 'resolved', value: { items: [{ target: target(messageId(1)), name: 'User message 1' }], nextCursor: '2:2' } })
  appendUser(session, 'Appended after the fixed listing')
  const third = await adapter.list(access, target(session.id), { limit: 10, cursor: '2:2' })
  expect(third).toMatchObject({ status: 'resolved', value: { items: [{ target: target(messageId(2)), name: 'Assistant message 2' }], completeness: 'complete' } })
  expect(JSON.stringify([first, second, third])).not.toContain('Private system instructions')
  expect(JSON.stringify([first, second, third])).not.toContain('Appended after')
})

it('resolves exact event and prefix references while denying hidden events, future versions, and whole-log reads', async () => {
  const { adapter, access, session, reference, messageId } = await fixture()
  const fixed = reference(messageId(1), 'event:1')
  appendUser(session, 'A later current message')
  expect(await adapter.read(access, fixed, { offset: 0, maxBytes: 1000 })).toMatchObject({ status: 'resolved', value: {
    content: Buffer.from('Exact original evidence').toString('base64'), encoding: 'base64', totalBytes: 23,
    object: { version: { versionId: 'event:1' } } } })
  expect(await adapter.stat(access, reference(messageId(0)))).toMatchObject({ status: 'not_found' })
  expect(await adapter.stat(access, reference(messageId(1), 'event:2'))).toMatchObject({ status: 'version_unavailable' })
  expect(await adapter.stat(access, reference(session.id, 'prefix:99'))).toMatchObject({ status: 'version_unavailable' })
  const prefix = { ...reference(session.id, 'prefix:2'), anchor: { kind: 'event', value: '1' } }
  expect(await adapter.read(access, prefix, { offset: 6, maxBytes: 8 })).toMatchObject({ status: 'resolved', value: {
    content: Buffer.from('original').toString('base64'), totalBytes: 23, truncated: true } })
  expect(await adapter.stat(access, { ...prefix, anchor: { kind: 'event', value: '3' } })).toMatchObject({ status: 'not_found' })
  expect(await adapter.read(access, reference(session.id), { offset: 0, maxBytes: 1000 })).toMatchObject({ status: 'unsupported' })
  expect(await adapter.authorize(access, fixed.target, 'write')).toBe(false)
  expect('apply' in adapter).toBe(false)
})

it('checks current Host policy after observation loading and disposes a denied lease', async () => {
  const { ctx, adapter, access, reference, messageId } = await fixture()
  let allowed = true
  let lease: SessionObservation | undefined
  const observe = ctx.sessionQuery.observeSession.bind(ctx.sessionQuery)
  vi.spyOn(ctx.sessionQuery, 'observeSession').mockImplementation(async (id, options) => {
    lease = await observe(id, options)
    allowed = false
    return lease
  })
  const guarded = { ...access, authorize: async () => allowed }
  expect(await adapter.stat(guarded, reference(messageId(1)))).toMatchObject({ status: 'forbidden' })
  expect(lease).toBeDefined()
  expect(() => lease!.retain()).toThrow('disposed')
})

it('confines delegated Agents to their current Session unless the Host explicitly grants another', async () => {
  const { ctx, space, adapter, session, access, target, reference, messageId } = await fixture()
  const member = await ctx.spaceRegistry.upsertAgent({ spaceId: space.id, name: 'Worker', duty: '', instructions: '', modelId: 'test/model',
    toolPreset: 'workspace', mayOwnTasks: true, avatar: { kind: 'monogram' } })
  const set = await ctx.spaceRegistry.bindWorkSet({ spaceId: space.id, authorizedBy: 'owner', runId: null, purpose: 'conversation',
    sessionId: session.id, aiMemberId: member.id, spaceReadable: true, spaceWritable: false,
    readablePageIds: [], writablePageIds: [], searchRootIds: [], includeChildren: false, followReferences: false,
    toolPreset: 'read-only', maxTokens: null, instruction: null })
  const sibling = ctx.sessions.create(SessionId('sibling-session'))
  appendUser(sibling, 'Private sibling evidence')
  const scoped: DataAccess = { ...access, workSetId: set.id }
  expect(await adapter.stat(scoped, reference(messageId(1)))).toMatchObject({ status: 'resolved' })
  expect(await adapter.stat(scoped, reference(sibling.id))).toMatchObject({ status: 'forbidden' })
  expect(await adapter.stat({ ...scoped, workingSet: [target(sibling.id)] }, reference(sibling.id))).toMatchObject({ status: 'resolved' })
  const listing = await adapter.list(scoped, target('root'), { limit: 100 })
  expect(listing).toMatchObject({ status: 'resolved', value: { items: [{ target: target(session.id) }] } })
  expect(JSON.stringify(listing)).not.toContain('sibling')
  expect(await adapter.stat({ ...scoped, workSetId: 'superseded' }, reference(messageId(1)))).toMatchObject({ status: 'forbidden' })
})

it('returns byte-exact multibyte ranges and removes observation listeners on disposal', async () => {
  const { adapter, access, session, reference, messageId } = await fixture()
  const changes: object[] = []
  const stop = adapter.observe!(change => changes.push(change))
  await adapter.stat(access, reference(session.id))
  appendUser(session, '你好')
  expect(changes).toHaveLength(1)
  const bytes = Buffer.from('你好')
  expect(await adapter.read(access, reference(messageId(3)), { offset: 1, maxBytes: 2 })).toMatchObject({ status: 'resolved', value: {
    content: bytes.subarray(1, 3).toString('base64'), totalBytes: 6, truncated: true } })
  stop()
  appendUser(session, 'After disposal')
  expect(changes).toHaveLength(1)
})
