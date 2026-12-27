/** WeChat reading validates native JSON, keeps account grants, and projects model and Host pages from invented data. */
import { createHash } from 'node:crypto'
import { Context } from '@moonweaveai/cordis'
import SystemPrompt from '@moonweaveai/orsus-system-prompt'
import Tools from '@moonweaveai/orsus-tools'
import { ToolCallId } from '@moonweaveai/orsus-llm'
import { expect, it, vi } from 'vitest'
import { captureHealth } from '../src/capture-health.ts'
import { apply, Config, openService, pollMessagesToAutomations } from '../src/index.ts'
import { NativeMessageService } from '../src/native-service.ts'
import { MessageRuntime } from '../src/runtime.ts'
import { NativeRequestError, RustClient } from '../src/rust-client.ts'
import { readWechatChangeMarker, readWechatImageChunks } from '../src/wechat-read.ts'
import { MessageService } from '../src/service.ts'
import { MessageStore } from '../src/store.ts'

const message = { messageId: 'm1', conversationId: 'room', senderId: 's1', senderName: 'Ada', senderIdentity: null,
  content: 'invented', occurredAt: '2026-11-03T00:00:00Z', fromSelf: false,
  attachments: [{ mediaId: 'x', kind: 'image', name: null, state: 'available', size: 1 }] }
const contact = { contactId: 'room', conversationId: 'room', kind: 'group', name: 'Room', nickname: 'Room', remark: null, alias: null, memberCount: 2 }
const replies: Record<string, unknown> = {
  list_contacts: { items: [contact], nextCursor: 'next', counts: { friend: 0, group: 1, official: 0, other: 0 }, version: 'v' },
  get_group: { group: { ...contact, ownerId: 's1', ownerName: 'Ada', announcement: null },
    members: [{ contactId: 's1', name: 'Ada', memberName: null, nickname: 'Ada', remark: null, friend: true, owner: true }], nextCursor: null },
  recent_conversations: { items: [{ conversationId: 'room', conversationName: 'Room', kind: 'group', memberCount: 2, lastMessage: message }], nextCursor: null },
  get_messages: { items: [message], nextCursor: null },
  get_change_marker: { messages: '7', contacts: null },
}

async function native(query: (params: Readonly<Record<string, unknown>>) => unknown, sources: Parameters<typeof NativeMessageService.start>[2]['sources'] = []) {
  const control = vi.fn<(method: string, params: Readonly<Record<string, unknown>>) => Promise<unknown>>(async () => ({}))
  const client = { queryPaging: true, mediaChunks: true, control, close: async () => {},
    query: vi.fn(async (_method: string, params: Readonly<Record<string, unknown>>) => query(params)) }
  const start = vi.spyOn(RustClient, 'start').mockResolvedValue(client as never)
  const service = await NativeMessageService.start(
    { executable: '/invented', sha256: '', home: '/invented', accounts: ['a'], timeoutMs: 1, maxInflight: 1, stopTimeoutMs: 1 },
    ['room'], { sources, processes: { spawn: () => { throw new Error('unused') } } })
  start.mockRestore()
  return { service, client, control }
}

it('returns typed pages and refuses other accounts and conversations before the native call', async () => {
  const { service, client } = await native(params => replies[String(params.method)])
  await expect(service.wechatMessages('a', 'room', { limit: 5 })).resolves.toEqual({ nextCursor: null, items: [{
    messageId: 'm1', conversationId: 'room', senderId: 's1', senderName: 'Ada', fromSelf: false, text: 'invented',
    occurredAt: '2026-11-03T00:00:00Z', attachments: [{ mediaId: 'x', kind: 'image', name: null, state: 'available' }] }] })
  expect(client.query).toHaveBeenLastCalledWith('query', { method: 'get_messages', account: 'a', conversationId: 'room', order: 'desc', limit: 5, cursor: undefined, kind: undefined, search: undefined })
  await expect(service.wechatContacts('a', { kind: 'group', search: 'Ro', limit: 5 })).resolves.toMatchObject({ version: 'v', counts: { group: 1 } })
  await expect(service.wechatGroup('a', 'room', { limit: 5 })).resolves.toMatchObject({ group: { ownerName: 'Ada' }, members: [{ owner: true }] })
  await expect(service.wechatConversations('a', { limit: 5 })).resolves.toMatchObject({ items: [{ name: 'Room', lastMessage: { text: 'invented' } }] })
  await expect(service.wechatChangeMarker('a')).resolves.toEqual({ messages: '7', contacts: null })
  const calls = client.query.mock.calls.length
  await expect(service.wechatContacts('b', { limit: 5 })).rejects.toMatchObject({ code: 'scope_denied' })
  await expect(service.wechatMessages('a', 'hidden', { limit: 5 })).rejects.toMatchObject({ code: 'scope_denied' })
  await expect(service.wechatContacts('a', { limit: 1001 })).rejects.toMatchObject({ code: 'invalid_argument' })
  expect(client.query.mock.calls.length).toBe(calls)
})

it('rejects malformed native replies and keeps native refusal codes', async () => {
  let reply: unknown = { items: [{ ...message, fromSelf: 'no' }], nextCursor: null }
  const { service } = await native(() => { if (reply instanceof Error) throw reply; return reply })
  await expect(service.wechatMessages('a', 'room', { limit: 5 })).rejects.toMatchObject({ code: 'decode_failed' })
  reply = { items: [contact, contact], nextCursor: null }
  await expect(service.wechatContacts('a', { limit: 1 })).rejects.toMatchObject({ code: 'decode_failed' })
  reply = new NativeRequestError('scope_denied')
  await expect(service.wechatChangeMarker('a')).rejects.toMatchObject({ code: 'scope_denied' })
  expect(() => readWechatChangeMarker({ messages: 7, contacts: null })).toThrow('invalid')
})

it('groups model listings by account with cursors bound to that account', async () => {
  const { service, client } = await native(params => replies[String(params.method)])
  const page = await service.call({ role: 'query', method: 'list_contacts', params: { query: 'Ro', limit: 5 } })
  const cursor = JSON.stringify({ account: 'a', cursor: 'next' })
  expect(page).toMatchObject({ accounts: [{ accountId: 'a', nextCursor: cursor }] })
  await service.call({ role: 'query', method: 'list_contacts', params: { cursor } })
  expect(client.query).toHaveBeenLastCalledWith('query', expect.objectContaining({ account: 'a', cursor: 'next' }))
  await expect(service.call({ role: 'query', method: 'list_contacts', params: { cursor: JSON.stringify({ account: 'b', cursor: 'n' }) } }))
    .rejects.toMatchObject({ code: 'scope_denied' })
  await expect(service.call({ role: 'query', method: 'list_conversations', params: {} })).resolves.toMatchObject({ accounts: [{ items: [{ conversationId: 'room' }] }] })
  await expect(service.call({ role: 'query', method: 'get_group', params: { conversationId: 'room' } })).resolves.toMatchObject({ accounts: [{ group: { name: 'Room' } }] })
})

it('passes the watch interval only when configured and projects locked databases', async () => {
  const source = { id: 's', enabled: false, root: '/invented', accountId: 'a', readerExecutable: '', readerSha256: '',
    intervalMs: 1, timeoutMs: 1, checkIntervalMs: 1, maxTextBytes: 1, batchRows: 1, batchBytes: 1 }
  const watched = await native(() => null, [{ ...source, watchIntervalMs: 250 }, source])
  const applied = watched.control.mock.calls[0]?.[1] as { sources: { source: Record<string, unknown> }[] }
  expect(applied.sources[0]?.source.watch_interval_ms).toBe(250)
  expect(applied.sources[1]?.source).not.toHaveProperty('watch_interval_ms')
  const row = { source: { id: 's' }, enabled: true, status: { state: 'waiting', locked_databases: 2 } }
  expect(captureHealth({ sources: [row] }).sources[0]?.lockedDatabases).toBe(2)
  expect(() => captureHealth({ sources: [{ ...row, status: { state: 'waiting', locked_databases: -1 } }] })).toThrow()
})

it('returns verified images within the limit and null otherwise', async () => {
  const bytes = Buffer.from('invented-image')
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  const chunk = (mime: string) => async (offset: number) => ({ mediaId: 'x', state: 'available', mime, size: bytes.length, sha256, offset,
    nextOffset: offset === 0 ? 4 : null, data: bytes.subarray(offset, offset === 0 ? 4 : bytes.length).toString('base64') })
  await expect(readWechatImageChunks(chunk('image/png'), 'x', 100)).resolves.toEqual({ mediaType: 'image/png', base64: bytes.toString('base64') })
  await expect(readWechatImageChunks(chunk('image/png'), 'x', 3)).resolves.toBeNull()
  await expect(readWechatImageChunks(chunk('text/html'), 'x', 100)).resolves.toBeNull()
  await expect(readWechatImageChunks(async () => ({ state: 'not_downloaded' }), 'x', 100)).resolves.toBeNull()
  await expect(readWechatImageChunks(chunk('image/png'), 'other', 100)).rejects.toMatchObject({ code: 'decode_failed' })
  const { service } = await native(() => { throw new NativeRequestError('scope_denied') })
  await expect(service.wechatImage('a', 'x', 100)).resolves.toBeNull()
  await expect(service.wechatImage('b', 'x', 100)).rejects.toMatchObject({ code: 'scope_denied' })
})

it('lists configured accounts with health and refuses an unlisted account in the runtime', async () => {
  const source = { id: 's', enabled: true, root: '/invented', accountId: 'a', readerExecutable: '', readerSha256: '',
    intervalMs: 1, timeoutMs: 1, checkIntervalMs: 1, maxTextBytes: 1, batchRows: 1, batchBytes: 1 }
  const { service, control, client } = await native(() => null)
  control.mockResolvedValue({ sources: [{ source: { id: 's' }, enabled: true, status: { state: 'waiting' } }] })
  const start = vi.spyOn(NativeMessageService, 'start').mockResolvedValue(service)
  const runtime = new MessageRuntime(() => ({ runtimeEnabled: true, home: '/invented', accountIds: ['a'], conversationIds: [], wechatSources: [source],
    native: { executable: '/invented', sha256: '', timeoutMs: 1, maxInflight: 4, stopTimeoutMs: 1 } }), openService, { spawn: () => { throw new Error('unused') } })
  try {
    await expect(runtime.wechatAccounts()).resolves.toMatchObject([{ accountId: 'a', sourceId: 's', health: { state: 'waiting' } }])
    await expect(runtime.wechatContacts('b', { limit: 1 })).rejects.toMatchObject({ code: 'scope_denied' })
    expect(client.query).not.toHaveBeenCalled()
  } finally { await runtime.close(); start.mockRestore() }
})

it('registers the listing tools and answers them with empty lists in memory', async () => {
  const ctx = new Context()
  try {
    await ctx.plugin(SystemPrompt).await()
    await ctx.plugin(Tools).await()
    ctx.provide('subprocess', { spawn: () => { throw new Error('unused') } })
    await ctx.plugin({ name: 'messages', inject: ['tools', 'subprocess'], apply }, Config({ runtimeEnabled: true, home: ':memory:', accountIds: ['a'] })).await()
    const run = async (name: string, args: Record<string, unknown>) =>
      (await ctx.tools.execute({ callId: ToolCallId(name), name, arguments: args, signal: new AbortController().signal })).content
    expect(await run('messages_list_contacts', { kind: 'friend' })).toContainEqual({ type: 'text', text: '{"items":[],"nextCursor":null}' })
    expect(await run('messages_group', { conversationId: 'room' })).toContainEqual({ type: 'text', text: '{"group":null,"members":[],"nextCursor":null}' })
  } finally { await ctx.fiber.dispose() }
})

function journal(total: number): MessageService {
  const service = new MessageService(MessageStore.open(':memory:'), { accountIds: ['a'] })
  service.call({ role: 'control', method: 'ingest_observations', params: { observations: Array.from({ length: total }, (_, index) => ({
    sourceId: 's', platform: 'wechat', accountId: 'a', generation: 1, conversationId: 'room', nativeId: `n${String(index)}`, senderId: 'x',
    occurredAt: new Date(Date.UTC(2026, 10, 3, 0, 0, index)).toISOString(), content: `burst ${String(index)}`, sourceEventKey: `e${String(index)}` })) } })
  return service
}

it('forwards all 80 messages of a burst once, oldest first', async () => {
  const service = journal(80)
  const texts: string[] = [], seen = new Set<string>()
  const automations = { async ingest(event: { data: { text: string } }) { texts.push(event.data.text) } }
  try {
    await expect(pollMessagesToAutomations(service, automations, seen, 0, 1000)).resolves.toBe(80)
    expect(texts).toEqual(Array.from({ length: 80 }, (_, index) => `burst ${String(index)}`))
    await expect(pollMessagesToAutomations(service, automations, seen, 0, 1000)).resolves.toBe(0)
  } finally { service.close() }
})

it('stops at the configured limit and reports it, and forwards nothing when a later page fails', async () => {
  const service = journal(80)
  const automations = { ingest: vi.fn(async () => {}) }
  const onLimit = vi.fn()
  try {
    await expect(pollMessagesToAutomations(service, automations, new Set(), 0, 30, onLimit)).resolves.toBe(30)
    expect(onLimit).toHaveBeenCalledOnce()
    let calls = 0
    const failing = { call: (call: Parameters<MessageService['call']>[0]) => { if (calls++ > 0) throw new Error('closed'); return service.call(call) } }
    const seen = new Set<string>()
    await expect(pollMessagesToAutomations(failing as never, automations, seen, 0, 1000)).resolves.toBe(0)
    expect(seen.size).toBe(0)
  } finally { service.close() }
})
