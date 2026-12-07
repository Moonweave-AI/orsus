/** Caller cancellation reaches only the existing authorization API; no native process or account is opened. */
import { brandString } from '@moonweaveai/cantilune-brand'
import { afterEach, expect, it, vi } from 'vitest'
import type { NativeMessageEpoch } from '../src/capture-types.ts'
import type { Config } from '../src/index.ts'
import { openService } from '../src/index.ts'
import { MessageRuntime } from '../src/runtime.ts'

const calls = vi.hoisted(() => ({ start: vi.fn(), close: vi.fn(), control: vi.fn(), source: vi.fn(), storage: vi.fn() }))
vi.mock('../src/rust-client.ts', () => ({ RustClient: class {
  static async start(options: unknown) { calls.start(options); return new this() }
  static async authorize(options: unknown, processes: unknown, signal: AbortSignal) { await calls.storage(options, processes, signal) }
  get epoch() { return 'test-epoch' }
  async control(method: string, params: Readonly<Record<string, unknown>>): Promise<void> { await calls.control(method, params) }
  async close() { calls.close() }
} }))
vi.mock('../src/wechat-authorization.ts', () => ({ authorizeWeChat: calls.source }))

const epoch = brandString<NativeMessageEpoch>('test-epoch')
const processes = { spawn: vi.fn(() => { throw new Error('Native launch is forbidden in this test') }) }
function config(): Config {
  return { runtimeEnabled: true, home: '/synthetic/messages', accountIds: ['account'], conversationIds: ['allowed'],
    native: { executable: '/synthetic/service', sha256: 'a'.repeat(64), timeoutMs: 1000, maxInflight: 2, stopTimeoutMs: 100 },
    wechatSources: [{ id: 'wechat', enabled: false, accountId: 'account', root: '/synthetic/account/db_storage',
      readerExecutable: '/synthetic/reader', readerSha256: 'b'.repeat(64), intervalMs: 5000, timeoutMs: 1000,
      checkIntervalMs: 100, maxTextBytes: 1000, batchRows: 10, batchBytes: 2000 }],
  }
}
afterEach(() => { vi.resetAllMocks() })

it('rejects cancelled queued source and storage operations before runtime startup or authorization', async () => {
  const spec = config()
  const runtime = new MessageRuntime(() => spec, openService, processes)
  const caller = new AbortController()
  caller.abort(new Error('Cancelled before admission'))
  try {
    await expect(runtime.authorizeSource('wechat', epoch, caller.signal)).rejects.toThrow('Cancelled before admission')
    await expect(runtime.authorizeCredentials(spec.home, spec.native!.sha256, caller.signal)).rejects.toThrow('Cancelled before admission')
    expect(calls.start).not.toHaveBeenCalled()
    expect(calls.source).not.toHaveBeenCalled()
    expect(calls.storage).not.toHaveBeenCalled()
  } finally { await runtime.close() }
})

it('does not start source authorization when cancellation arrives while the pause request settles', async () => {
  const paused = Promise.withResolvers<undefined>()
  const release = Promise.withResolvers<undefined>()
  calls.control.mockImplementation(async (method: string) => {
    if (method === 'capture_pause') { paused.resolve(undefined); await release.promise }
  })
  const runtime = new MessageRuntime(config, openService, processes)
  const caller = new AbortController()
  try {
    await runtime.prepare()
    const pending = runtime.authorizeSource('wechat', epoch, caller.signal)
    await paused.promise
    caller.abort(new Error('Cancelled while paused'))
    release.resolve(undefined)
    await expect(pending).rejects.toThrow('Cancelled while paused')
    expect(calls.source).not.toHaveBeenCalled()
  } finally { release.resolve(undefined); await runtime.close() }
})

it.each(['source', 'storage'] as const)('forwards caller cancellation to existing %s authorization', async (kind) => {
  const entered = Promise.withResolvers<AbortSignal>()
  const authorize = kind === 'source' ? calls.source : calls.storage
  authorize.mockImplementation((...args: readonly unknown[]) => {
    const signal = args[kind === 'source' ? 3 : 2]
    if (!(signal instanceof AbortSignal)) throw new Error('Missing authorization cancellation')
    entered.resolve(signal)
    return new Promise<void>((_resolve, reject) => { signal.addEventListener('abort', () => {
      reject(signal.reason instanceof Error ? signal.reason : new Error('Authorization cancelled'))
    }, { once: true }) })
  })
  const spec = config()
  const runtime = new MessageRuntime(() => spec, openService, processes)
  const caller = new AbortController()
  try {
    await runtime.prepare()
    const pending = kind === 'source' ? runtime.authorizeSource('wechat', epoch, caller.signal)
      : runtime.authorizeCredentials(spec.home, spec.native!.sha256, caller.signal)
    const forwarded = await entered.promise
    expect(forwarded.aborted).toBe(false)
    caller.abort(new Error('Cancelled by caller'))
    await expect(pending).rejects.toThrow('Cancelled by caller')
    expect(forwarded.aborted).toBe(true)
    expect(processes.spawn).not.toHaveBeenCalled()
  } finally { await runtime.close() }
})

it.each(['source', 'storage'] as const)('rejects cancelled %s authorization even when the existing API resolves', async (kind) => {
  const caller = new AbortController()
  const authorize = kind === 'source' ? calls.source : calls.storage
  authorize.mockImplementation(async () => { caller.abort(new Error('Cancelled before authorization returned')) })
  const spec = config()
  const runtime = new MessageRuntime(() => spec, openService, processes)
  try {
    await runtime.prepare()
    const pending = kind === 'source' ? runtime.authorizeSource('wechat', epoch, caller.signal)
      : runtime.authorizeCredentials(spec.home, spec.native!.sha256, caller.signal)
    await expect(pending).rejects.toThrow('Cancelled before authorization returned')
  } finally { await runtime.close() }
})

it.each(['source', 'storage'] as const)('retains runtime cancellation for legacy %s calls without a caller signal', async (kind) => {
  const entered = Promise.withResolvers<AbortSignal>()
  const authorize = kind === 'source' ? calls.source : calls.storage
  authorize.mockImplementation((...args: readonly unknown[]) => {
    const signal = args[kind === 'source' ? 3 : 2]
    if (!(signal instanceof AbortSignal)) throw new Error('Missing runtime cancellation')
    entered.resolve(signal)
    return new Promise<void>((_resolve, reject) => { signal.addEventListener('abort', () => {
      reject(signal.reason instanceof Error ? signal.reason : new Error('Authorization cancelled'))
    }, { once: true }) })
  })
  const spec = config()
  const runtime = new MessageRuntime(() => spec, openService, processes)
  await runtime.prepare()
  const pending = kind === 'source' ? runtime.authorizeSource('wechat', epoch)
    : runtime.authorizeCredentials(spec.home, spec.native!.sha256)
  const forwarded = await entered.promise
  const closing = runtime.close()
  await expect(pending).rejects.toThrow()
  await closing
  expect(forwarded.aborted).toBe(true)
})

it('leaves the accepted runtime and configuration untouched when candidate source credentials are absent', async () => {
  const spec = config()
  const previous = structuredClone(spec)
  const runtime = new MessageRuntime(() => spec, openService, processes)
  calls.source.mockRejectedValue(new Error('Existing source credentials unavailable'))
  try {
    await runtime.prepare()
    await expect(runtime.authorizeWechatCandidate(spec.wechatSources![0]!, '/synthetic/new-store', new AbortController().signal))
      .rejects.toThrow('Existing source credentials unavailable')
    expect(calls.storage).not.toHaveBeenCalled()
    expect(calls.close).not.toHaveBeenCalled()
    expect(calls.start).toHaveBeenCalledTimes(1)
    expect(spec).toEqual(previous)
  } finally { await runtime.close() }
})

it.each([false, true])('restores the accepted same-home runtime after candidate storage authorization (failure=%s)', async (failure) => {
  const spec = config()
  const previous = structuredClone(spec)
  const runtime = new MessageRuntime(() => spec, openService, processes)
  if (failure) calls.storage.mockRejectedValue(new Error('Existing storage authorization unavailable'))
  try {
    await runtime.prepare()
    const pending = runtime.authorizeWechatCandidate(spec.wechatSources![0]!, spec.home, new AbortController().signal)
    if (failure) await expect(pending).rejects.toThrow('Existing storage authorization unavailable')
    else await pending
    expect(calls.source).toHaveBeenCalledWith(spec.wechatSources![0], ['allowed'], processes, expect.any(AbortSignal))
    expect(calls.close).toHaveBeenCalledTimes(1)
    expect(calls.start).toHaveBeenCalledTimes(2)
    expect(calls.start).toHaveBeenLastCalledWith(expect.objectContaining({ home: previous.home, accounts: previous.accountIds }))
    expect(spec).toEqual(previous)
  } finally { await runtime.close() }
})

it('rejects a candidate when accepted grants change before storage authorization', async () => {
  const spec = config()
  const runtime = new MessageRuntime(() => spec, openService, processes)
  calls.source.mockImplementation(async () => { spec.conversationIds = ['changed-owner-grant'] })
  try {
    await runtime.prepare()
    await expect(runtime.authorizeWechatCandidate(spec.wechatSources![0]!, spec.home, new AbortController().signal))
      .rejects.toMatchObject({ code: 'scope_denied' })
    expect(calls.storage).not.toHaveBeenCalled()
    expect(calls.close).not.toHaveBeenCalled()
  } finally { await runtime.close() }
})

it('joins candidate cancellation during runtime disposal without restoring a closing service', async () => {
  const entered = Promise.withResolvers<AbortSignal>()
  calls.storage.mockImplementation((_options: unknown, _processes: unknown, signal: AbortSignal) => {
    entered.resolve(signal)
    return new Promise<void>((_resolve, reject) => { signal.addEventListener('abort', () => {
      reject(signal.reason instanceof Error ? signal.reason : new Error('Authorization cancelled'))
    }, { once: true }) })
  })
  const spec = config()
  const runtime = new MessageRuntime(() => spec, openService, processes)
  await runtime.prepare()
  const pending = runtime.authorizeWechatCandidate(spec.wechatSources![0]!, spec.home, new AbortController().signal)
  const outcome = expect(pending).rejects.toThrow()
  const active = await entered.promise
  await runtime.close()
  await outcome
  expect(active.aborted).toBe(true)
  expect(calls.start).toHaveBeenCalledTimes(1)
})
