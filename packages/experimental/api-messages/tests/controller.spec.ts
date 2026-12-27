import { brandString } from '@moonweaveai/orsus-brand'
import type { NativeMessageEpoch } from '@moonweaveai/orsus-experimental-messages/capture-types'
/** Management Remote methods never publish native secrets and always release export snapshots. */
import { Context } from '@moonweaveai/cordis'
import { expect, it, vi } from 'vitest'
import { MessageRuntime } from '../../messages/src/runtime.ts'
import { openService } from '../../messages/src/index.ts'
import { MessageError } from '../../messages/src/errors.ts'
import MessageController from '../src/index.ts'
import type { WechatSetupCandidateId } from '@moonweaveai/orsus-feed-collector/types'
const epoch = brandString<NativeMessageEpoch>('00000000-0000-4000-8000-000000000002')
function setup() {
  const ctx = new Context()
  const runtime = new MessageRuntime(() => ({ runtimeEnabled: false, home: ':memory:', accountIds: ['a'], conversationIds: [] }), openService)
  ctx.provide('messageRuntime', runtime)
  const controller = new MessageController(ctx, { statusIntervalMs: { get: () => 1 }, exportMaxBytes: { get: () => 4096 },
    exportMaxJobs: { get: () => 1 }, exportPageBytes: { get: () => 1024 },
    changeIntervalMs: { get: () => 1 }, imageMaxBytes: { get: () => 16 } })
  return { ctx, runtime, controller, async close() { await runtime.close(); await ctx.fiber.dispose() } }
}
it('streams every snapshot record and closes its native job even when a stream is cancelled', async () => {
  const fixture = setup()
  const job = '00000000-0000-4000-8000-000000000001'
  const control = vi.spyOn(fixture.runtime, 'controlFenced').mockImplementation(async (_epoch, method) => {
    if (method === 'data_export_begin') return { job, records: 1 }
    if (method === 'data_export_page') return { rows: ['{"text":"synthetic"}'], after: 'a'.repeat(64), done: true }
    return { closed: true }
  })
  try {
    const chunks: string[] = []
    for await (const chunk of fixture.controller.exportMessages('a', epoch, new AbortController().signal)) chunks.push(chunk)
    expect(chunks).toEqual(['{"archive_version":1,"account":"a","records":1}\n', '{"text":"synthetic"}\n'])
    expect(control).toHaveBeenLastCalledWith(epoch, 'data_export_close', { job })
    const cancellation = new AbortController()
    const stream = fixture.controller.exportMessages('a', epoch, cancellation.signal)[Symbol.asyncIterator]()
    await stream.next(); cancellation.abort()
    await expect(stream.next()).rejects.toThrow('export failed')
    expect(control).toHaveBeenLastCalledWith(epoch, 'data_export_close', { job })
  } finally { await fixture.close() }
})
it('rejects destructive confirmation mismatches and never echoes provider authorization inputs or native errors', async () => {
  const fixture = setup()
  const control = vi.spyOn(fixture.runtime, 'controlFenced').mockResolvedValue({ token: 'synthetic-not-a-secret' })
  const provider = vi.spyOn(fixture.runtime, 'provider').mockResolvedValue({ token: 'synthetic-not-a-secret' })
  try {
    await expect(fixture.controller.qqAuthorize('a', epoch, 'synthetic-not-a-secret')).resolves.toBeUndefined()
    expect(provider).toHaveBeenCalledWith('authorize', 'synthetic-not-a-secret', { account: 'a', epoch })
    await expect(fixture.controller.deleteMessages('a', 'b', epoch)).rejects.toThrow('Confirm')
    expect(control).not.toHaveBeenCalled()
    provider.mockRejectedValue(new Error('synthetic-not-a-secret'))
    await expect(fixture.controller.qqAuthorize('a', epoch, 'synthetic-not-a-secret')).rejects.toThrow('could not be stored')
    control.mockRejectedValue(new Error('synthetic-not-a-secret'))
    await expect(fixture.controller.deleteMessages('a', 'a', epoch)).rejects.toThrow('Pause every source')
    await expect(fixture.controller.sync('invalid/source', epoch)).rejects.toThrow('Invalid')
  } finally { await fixture.close() }
})
it('ends the content-free observation when its Remote lifetime is cancelled', async () => {
  const fixture = setup()
  vi.spyOn(fixture.runtime, 'health').mockResolvedValue({ runtime: 'disabled', sources: [] })
  try {
    const signal = new AbortController()
    const stream = fixture.controller.follow(signal.signal)[Symbol.asyncIterator]()
    expect((await stream.next()).value).toEqual({ runtime: 'disabled', sources: [] })
    signal.abort()
    expect((await stream.next()).done).toBe(true)
  } finally { await fixture.close() }
})

it('binds archive staging and commit to the accepted epoch and configured memory limits', async () => {
  const fixture = setup()
  const id = '00000000-0000-4000-8000-000000000003'
  const control = vi.spyOn(fixture.runtime, 'controlFenced').mockImplementation(async (_epoch, method) => method === 'data_import_begin' ? { job: id } : { committed: 1, staged: 1, cancelled: true })
  try {
    const job = await fixture.controller.beginImport('a', 1, epoch)
    expect(control).toHaveBeenLastCalledWith(epoch, 'data_import_begin', { account: 'a', records: 1, max_bytes: 4096, max_jobs: 1 })
    await fixture.controller.appendImport(job, '{}\n', epoch)
    await fixture.controller.finishImport('a', job, epoch)
    expect(control).toHaveBeenLastCalledWith(epoch, 'data_import_finish', { account: 'a', job })
    await fixture.controller.cancelImport(job, epoch)
    await expect(fixture.controller.beginImport('a', -1, epoch)).rejects.toThrow('Invalid archive')
    await expect(fixture.controller.appendImport(job, 'x'.repeat(262145), epoch)).rejects.toThrow('exceeds')
    control.mockRejectedValue(new Error('private upstream detail'))
    await expect(fixture.controller.finishImport('a', job, epoch)).rejects.toThrow('not confirmed')
  } finally { await fixture.close() }
})

it('answers in-memory WeChat reads with empty pages and refuses an unlisted account or disabled runtime', async () => {
  const ctx = new Context()
  const config = { runtimeEnabled: true, home: ':memory:', accountIds: ['a'], conversationIds: [] }
  const runtime = new MessageRuntime(() => config, openService)
  ctx.provide('messageRuntime', runtime)
  const controller = new MessageController(ctx, { statusIntervalMs: { get: () => 1 }, exportMaxBytes: { get: () => 4096 },
    exportMaxJobs: { get: () => 1 }, exportPageBytes: { get: () => 1024 },
    changeIntervalMs: { get: () => 1 }, imageMaxBytes: { get: () => 16 } })
  try {
    await expect(controller.wechatAccounts()).resolves.toEqual([])
    await expect(controller.wechatContacts('a', { limit: 10 })).resolves.toMatchObject({ items: [], version: null })
    await expect(controller.wechatConversations('a', { limit: 10 })).resolves.toEqual({ items: [], nextCursor: null })
    await expect(controller.wechatMessages('a', 'c', { limit: 10 })).resolves.toEqual({ items: [], nextCursor: null })
    await expect(controller.wechatGroup('a', 'g', { limit: 10 })).resolves.toEqual({ group: null, members: [], nextCursor: null })
    await expect(controller.wechatImage('a', 'm')).resolves.toBeNull()
    const denied = await controller.wechatContacts('other', { limit: 10 }).catch((error: unknown) => error)
    expect(denied).toMatchObject({ code: 'gateway/bad-request' })
    expect(denied).toHaveProperty('message', expect.stringContaining('scope_denied'))
    config.runtimeEnabled = false
    await runtime.prepare()
    await expect(controller.wechatContacts('a', { limit: 10 })).rejects.toThrow('permission_required')
    await expect(controller.wechatFollow('a', new AbortController().signal)[Symbol.asyncIterator]().next()).rejects.toThrow('permission_required')
  } finally { await runtime.close(); await ctx.fiber.dispose() }
})

it('yields the first marker and then only changes, continuing across a failed check until aborted', async () => {
  const fixture = setup()
  const answers = [
    { messages: '1', contacts: null }, { messages: '1', contacts: null }, new Error('message_service_closed'),
    { messages: '2', contacts: null }, { messages: '2', contacts: 'd' },
  ]
  const read = vi.spyOn(fixture.runtime, 'wechatChangeMarker').mockImplementation(async () => {
    const next = answers.shift() ?? { messages: '2', contacts: 'd' }
    if (next instanceof Error) throw next
    return next
  })
  try {
    const signal = new AbortController()
    const stream = fixture.controller.wechatFollow('a', signal.signal)[Symbol.asyncIterator]()
    expect((await stream.next()).value).toEqual({ messages: '1', contacts: null })
    expect((await stream.next()).value).toEqual({ messages: '2', contacts: null })
    expect((await stream.next()).value).toEqual({ messages: '2', contacts: 'd' })
    const pending = stream.next()
    signal.abort()
    expect((await pending).done).toBe(true)
    read.mockResolvedValueOnce({ messages: '3', contacts: null })
    read.mockRejectedValueOnce(new MessageError('scope_denied', 'withdrawn'))
    const next = fixture.controller.wechatFollow('a', new AbortController().signal)[Symbol.asyncIterator]()
    await next.next()
    await expect(next.next()).rejects.toThrow('scope_denied')
  } finally { await fixture.close() }
})

it('passes the configured image limit and hides native failure details', async () => {
  const fixture = setup()
  const image = vi.spyOn(fixture.runtime, 'wechatImage').mockResolvedValue({ mediaType: 'image/png', base64: 'AA==' })
  try {
    await expect(fixture.controller.wechatImage('a', 'm')).resolves.toEqual({ mediaType: 'image/png', base64: 'AA==' })
    expect(image).toHaveBeenCalledWith('a', 'm', 16)
    image.mockRejectedValue(new Error('private upstream detail'))
    await expect(fixture.controller.wechatImage('a', 'm')).rejects.toThrow('WeChat messages could not be read (unavailable)')
  } finally { await fixture.close() }
})

it('reports a disabled provider without onboarding and forwards to a mounted one', async () => {
  const fixture = setup()
  const signal = new AbortController().signal
  const candidate = brandString<WechatSetupCandidateId>('candidate')
  try {
    await expect(fixture.controller.wechatDiscover(signal)).resolves.toEqual({ status: 'unavailable', reason: 'provider-disabled' })
    await expect(fixture.controller.wechatConnect(candidate, signal)).resolves.toEqual({ status: 'unavailable', reason: 'provider-disabled' })
    const state = { status: 'ready' as const, candidates: [{ id: candidate, label: 'Synthetic' }] }
    const connect = vi.fn(async () => { throw new Error('private detail') })
    fixture.ctx.provide('wechatFeedOnboarding', { discover: async () => state, connect })
    await expect(fixture.controller.wechatDiscover(signal)).resolves.toEqual(state)
    await expect(fixture.controller.wechatConnect(candidate, signal)).resolves.toEqual({ status: 'unavailable', reason: 'setup-failed' })
    expect(connect).toHaveBeenCalledWith(candidate, signal)
  } finally { await fixture.close() }
})
