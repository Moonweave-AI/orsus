import { brandString } from '@moonweaveai/cantilune-brand'
import type { NativeMessageEpoch } from '@moonweaveai/cantilune-experimental-messages/capture-types'
/** Management Remote methods never publish native secrets and always release export snapshots. */
import { Context } from '@moonweaveai/cordis'
import { expect, it, vi } from 'vitest'
import { MessageRuntime } from '../../messages/src/runtime.ts'
import { openService } from '../../messages/src/index.ts'
import MessageController from '../src/index.ts'
const epoch = brandString<NativeMessageEpoch>('00000000-0000-4000-8000-000000000002')
function setup() {
  const ctx = new Context()
  const runtime = new MessageRuntime(() => ({ runtimeEnabled: false, home: ':memory:', accountIds: ['a'], conversationIds: [] }), openService)
  ctx.provide('messageRuntime', runtime)
  const controller = new MessageController(ctx, { statusIntervalMs: { get: () => 1 }, exportMaxBytes: { get: () => 4096 },
    exportMaxJobs: { get: () => 1 }, exportPageBytes: { get: () => 1024 } })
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
