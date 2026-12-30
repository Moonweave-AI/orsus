import { Context, Service } from '@moonweaveai/cordis'
import { fileURLToPath } from 'node:url'
import { FsError, FsTargetKey, FsVersion, type FsTarget } from '@moonweaveai/orsus-fs'
import type { SandboxExecutionPolicy } from '@moonweaveai/orsus-sandbox'
import { RemoteHelperService, RemoteOperationError } from '@moonweaveai/orsus-remote-helper'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { z } from 'zod'
import { RemoteHelperFileSystem } from '../src/index.ts'

type Dispatch = (method: string, params: unknown, signal?: AbortSignal) => Promise<unknown>
const target: FsTarget = { targetKey: FsTargetKey('/remote/work/file.txt'), displayPath: 'file.txt' }
const streamId = '00000000-0000-4000-8000-000000000001'

async function setup(config?: ConstructorParameters<typeof RemoteHelperFileSystem>[1]) {
  const dispatch = vi.fn<Dispatch>()
  class WireConnection extends Service {
    constructor(ctx: Context) { super(ctx, 'ssh') }
    connectStream = vi.fn()
    dispose = vi.fn(async () => {})
    async request<T>(method: string, params: unknown, result: z.ZodType<T>, signal?: AbortSignal): Promise<T> {
      return result.parse(await dispatch(method, params, signal))
    }
  }
  class Policy extends Service {
    readonly defaultMode = 'read-only'
    constructor(ctx: Context) { super(ctx, 'sandboxPolicy') }
    resolve(): SandboxExecutionPolicy { return { mode: 'read-only', workspaceRoot: '/remote/work' } }
  }
  const ctx = new Context()
  const fibers = [await ctx.plugin(WireConnection), await ctx.plugin(Policy), await ctx.plugin(RemoteHelperFileSystem, config)]
  onTestFinished(async () => { for (const fiber of fibers.reverse()) await fiber.dispose() })
  return { fs: ctx.fs as RemoteHelperFileSystem, dispatch }
}

describe('SSH filesystem provider', () => {
  it('declares watching unsupported without sending a remote request when watchPollMs is 0', async () => {
    const { fs, dispatch } = await setup({ watchPollMs: 0 })
    await expect(fs.watch(target, vi.fn(), new AbortController().signal))
      .rejects.toMatchObject({ code: 'FS_IO_ERROR' })
    expect(dispatch).not.toHaveBeenCalled()
  })

  it('lists a directory path in a single fs.list round trip and shares one backoff poller across watchers', async () => {
    vi.useFakeTimers()
    onTestFinished(() => { vi.useRealTimers() })
    const { fs, dispatch } = await setup({ watchPollMs: 100, watchMaxPollMs: 400 })
    const dirTarget: FsTarget = { targetKey: FsTargetKey('/remote/work'), displayPath: '/remote/work' }
    const childEntry = { name: 'file.txt', type: 'file' as const, target, version: 'v1', size: 7 }
    const updatedEntry = { name: 'file.txt', type: 'file' as const, target, version: 'v2', size: 12 }

    dispatch.mockResolvedValueOnce([childEntry])
    const listed = await fs.listDirectoryPath('/remote/work/../work')
    expect(listed).toEqual([childEntry])
    expect(dispatch).toHaveBeenCalledTimes(1)
    expect(dispatch).toHaveBeenLastCalledWith('fs.list', { target: dirTarget }, undefined)

    dispatch.mockClear()
    // Initial sample for unknown target: 1 stat -> directory -> 1 list; subsequent polls use 1 fs.list only.
    dispatch
      .mockResolvedValueOnce({ version: 'dir-v1', type: 'directory' })
      .mockResolvedValueOnce([childEntry])
      .mockResolvedValueOnce([childEntry])
      .mockResolvedValueOnce([updatedEntry])

    const listenerA = vi.fn()
    const listenerB = vi.fn()
    const stopA = await fs.watch(dirTarget, listenerA, new AbortController().signal)
    const stopB = await fs.watch(dirTarget, listenerB, new AbortController().signal)
    // Second watcher reuses the active poller with zero extra setup RPCs.
    expect(dispatch.mock.calls.map(([method]) => method)).toEqual(['fs.stat', 'fs.list'])

    // First poll at 100ms: unchanged -> no notification, single fs.list call, backoff doubles to 200ms.
    await vi.advanceTimersByTimeAsync(100)
    expect(dispatch.mock.calls.map(([method]) => method)).toEqual(['fs.stat', 'fs.list', 'fs.list'])
    expect(listenerA).not.toHaveBeenCalled()

    // At +100ms (total 200ms) backoff hasn't fired yet; at +200ms it polls once and notifies both watchers.
    await vi.advanceTimersByTimeAsync(100)
    expect(dispatch).toHaveBeenCalledTimes(3)
    await vi.advanceTimersByTimeAsync(100)
    expect(dispatch.mock.calls.map(([method]) => method)).toEqual(['fs.stat', 'fs.list', 'fs.list', 'fs.list'])
    expect(listenerA).toHaveBeenCalledTimes(1)
    expect(listenerB).toHaveBeenCalledTimes(1)

    await stopA()
    await stopB()
    await vi.advanceTimersByTimeAsync(1000)
    expect(dispatch).toHaveBeenCalledTimes(4)
  })

  it.each([
    ['literal%20name.ts', 'literal%2520name.ts'],
    ['back\\slash.ts', 'back%5Cslash.ts'],
    ['line\nfeed.ts', 'line%0Afeed.ts'],
  ])('preserves the POSIX filename %j in a file URL', async (name, encoded) => {
    const { fs } = await setup()
    const path = `/remote/work/${name}`
    const url = fs.fileUrl({ targetKey: FsTargetKey(path), displayPath: path })
    expect(url).toBe(`file:///remote/work/${encoded}`)
    expect(fileURLToPath(url)).toBe(path)
  })

  it('keeps remote canonical paths and sends relative spelling to the remote resolver', async () => {
    const { fs, dispatch } = await setup()
    dispatch.mockResolvedValue({ targetKey: '/remote/physical/file #?.txt', displayPath: 'link/../file #?.txt' })
    const signal = new AbortController().signal
    const resolved = await fs.resolve('link/../file #?.txt', { cwd: '/remote/work', signal })
    expect(dispatch).toHaveBeenCalledWith('fs.resolve', { path: 'link/../file #?.txt', cwd: '/remote/work' }, signal)
    expect(fs.processPath(resolved)).toBe('/remote/physical/file #?.txt')
    expect(fs.fileUrl(resolved)).toBe('file:///remote/physical/file%20%23%3F.txt')
    expect(fs.processPathFromHostPath('/host/private/bootstrap.js')).toBeUndefined()
    await fs.resolve('file.txt')
    expect(dispatch).toHaveBeenLastCalledWith('fs.resolve', { path: 'file.txt', cwd: undefined }, undefined)
    expect(fs.sandboxMode).toBe('read-only')
  })

  it('compares POSIX canonical identities without accepting a sibling prefix', async () => {
    const { fs } = await setup()
    const makeTarget = (path: string): FsTarget => ({ targetKey: FsTargetKey(path), displayPath: path })
    const root = makeTarget('/remote/work')
    expect(fs.contains(root, root)).toBe(true)
    expect(fs.contains(root, target)).toBe(true)
    expect(fs.contains(root, makeTarget('/remote/work-other/file'))).toBe(false)
    expect(fs.contains(root, makeTarget('/remote'))).toBe(false)
    expect(fs.contains(root, makeTarget('/outside/file'))).toBe(false)
  })

  it('preserves metadata, final symlinks, directory entries and missing observations', async () => {
    const { fs, dispatch } = await setup()
    const info = { version: 'v1', type: 'file', size: 7 }
    const link = { version: 'link-v1', type: 'symlink', size: 8 }
    const entries = [{ name: 'file.txt', type: 'file', target, version: 'v1', size: 7 }]
    dispatch.mockResolvedValueOnce(info).mockResolvedValueOnce(null).mockResolvedValueOnce(link).mockResolvedValueOnce(null)
      .mockResolvedValueOnce(entries)
    expect(await fs.stat(target)).toEqual(info)
    expect(await fs.stat(target)).toBeUndefined()
    expect(await fs.lstat('link', { cwd: '/remote/work' })).toEqual(link)
    expect(await fs.lstat('missing')).toBeUndefined()
    expect(await fs.listDir(target)).toEqual(entries)
    expect(dispatch.mock.calls[2]).toEqual(['fs.lstat', { path: 'link', cwd: '/remote/work' }, undefined])
  })

  it('decodes binary responses and retains caller-owned read limits', async () => {
    const { fs, dispatch } = await setup()
    const bytes = Buffer.from([0, 255, 128, 10])
    dispatch.mockResolvedValueOnce('remote text').mockResolvedValueOnce(bytes.toString('base64'))
      .mockResolvedValueOnce(bytes.subarray(1, 3).toString('base64'))
    expect(await fs.readText(target)).toBe('remote text')
    expect(await fs.readBytes(target, undefined, 64)).toEqual(bytes)
    expect(await fs.readByteRange(target, { offset: 1, length: 2 })).toEqual(bytes.subarray(1, 3))
    expect(dispatch.mock.calls[1]).toEqual(['fs.readBytes', { target, maxBytes: 64 }, undefined])
    expect(dispatch.mock.calls[2]).toEqual(['fs.readRange', { target, offset: 1, length: 2 }, undefined])
  })

  it('forwards mutation guards and explicit per-call policy without normalizing remote roots', async () => {
    const { fs, dispatch } = await setup()
    const written = { operation: 'update', version: 'v2', before: 'old', after: 'new' }
    const edited = { version: 'v3', before: 'new', after: 'next' }
    dispatch.mockResolvedValueOnce(written).mockResolvedValueOnce(edited)
    const signal = new AbortController().signal
    const policy: SandboxExecutionPolicy = { mode: 'workspace-write', workspaceRoot: '/remote/link/..' }
    const expected = { kind: 'replaceIfVersion' as const, version: FsVersion('v1') }
    const edit = { oldString: 'new', newString: 'next', replaceAll: false }
    expect(await fs.writeText(target, 'new', expected, signal, policy)).toEqual(written)
    expect(dispatch).toHaveBeenLastCalledWith('fs.write', { target, content: 'new', expected, policy }, signal)
    expect(await fs.editText(target, edit, { version: FsVersion('v2') }, signal, policy)).toEqual(edited)
    expect(dispatch).toHaveBeenLastCalledWith('fs.edit', { target, edit, expected: { version: 'v2' }, policy }, signal)
  })

  it('does not send Host-secret protection to the strict helper schema', async () => {
    const { fs, dispatch } = await setup()
    dispatch.mockResolvedValueOnce({ operation: 'create', version: 'v1', before: null, after: 'new' })
    const policy: SandboxExecutionPolicy = { mode: 'workspace-write', workspaceRoot: '/remote/work' }
    await fs.writeText(target, 'new', { kind: 'createIfAbsent' }, undefined,
      { ...policy, hostSecretProtection: { roots: ['/host/.orsus'], files: [], allow: [] } })
    expect(dispatch).toHaveBeenLastCalledWith('fs.write', { target, content: 'new', expected: { kind: 'createIfAbsent' }, policy }, undefined)
  })

  it('resolves deployment policy for mutations without an explicit policy', async () => {
    const { fs, dispatch } = await setup()
    dispatch.mockResolvedValueOnce({ operation: 'create', version: 'v1', before: null, after: 'new' })
      .mockResolvedValueOnce({ version: 'v2', before: 'new', after: 'next' })
    await fs.writeText(target, 'new', { kind: 'createIfAbsent' })
    await fs.editText(target, { oldString: 'new', newString: 'next', replaceAll: true })
    for (const [, params] of dispatch.mock.calls) expect(params).toMatchObject({ policy: { mode: 'read-only', workspaceRoot: '/remote/work' } })
  })

  it('pulls text through completion without an unnecessary close request', async () => {
    const { fs, dispatch } = await setup()
    dispatch.mockResolvedValueOnce(streamId).mockResolvedValueOnce({ done: false, value: '' })
      .mockResolvedValueOnce({ done: false, value: 'first' }).mockResolvedValueOnce({ done: true, value: 'last' })
    const chunks: string[] = []
    for await (const chunk of await fs.streamText(target)) chunks.push(chunk)
    expect(chunks).toEqual(['first', 'last'])
    expect(dispatch.mock.calls.map(([method]) => method)).toEqual(['fs.stream', 'fs.next', 'fs.next', 'fs.next'])
  })

  it.each([false, true])('closes the remote iterator after an early consumer stop (close fails: %s)', async (closeFails) => {
    const { fs, dispatch } = await setup()
    dispatch.mockResolvedValueOnce(streamId).mockResolvedValueOnce({ done: false, value: 'first' })
    if (closeFails) dispatch.mockRejectedValueOnce(new Error('connection lost'))
    else dispatch.mockResolvedValueOnce(null)
    for await (const chunk of await fs.streamText(target)) { expect(chunk).toBe('first'); break }
    expect(dispatch).toHaveBeenLastCalledWith('fs.streamClose', { id: streamId }, undefined)
  })

  it('closes the remote iterator when its signal aborts between pulls', async () => {
    const { fs, dispatch } = await setup()
    dispatch.mockResolvedValueOnce(streamId).mockResolvedValueOnce({ done: false, value: 'first' }).mockResolvedValueOnce(null)
    const controller = new AbortController()
    const iterator = (await fs.streamText(target, controller.signal))[Symbol.asyncIterator]()
    expect(await iterator.next()).toEqual({ done: false, value: 'first' })
    controller.abort(new Error('cancel text stream'))
    await expect(iterator.next()).rejects.toThrow('cancel text stream')
    expect(dispatch).toHaveBeenLastCalledWith('fs.streamClose', { id: streamId }, undefined)
  })

  it('closes a remote iterator after a malformed pull response', async () => {
    const { fs, dispatch } = await setup()
    dispatch.mockResolvedValueOnce(streamId).mockResolvedValueOnce({ done: false, value: 1 }).mockResolvedValueOnce(null)
    const iterator = (await fs.streamText(target))[Symbol.asyncIterator]()
    await expect(iterator.next()).rejects.toMatchObject({ code: 'FS_IO_ERROR' })
    expect(dispatch).toHaveBeenLastCalledWith('fs.streamClose', { id: streamId }, undefined)
  })

  it.each(['FS_STALE_VERSION', 'FS_SANDBOX_DENIED', 'FS_NOT_OBSERVED'] as const)('preserves remote %s failures', async (code) => {
    const { fs, dispatch } = await setup()
    const cause = new RemoteOperationError('remote mutation rejected', code)
    dispatch.mockRejectedValueOnce(cause)
    await expect(fs.writeText(target, 'new')).rejects.toMatchObject({ code, message: cause.message, cause })
    expect(dispatch).toHaveBeenCalledTimes(1)
  })

  it.each([undefined, 'OTHER_ERROR', 'FS_UNKNOWN_REMOTE_CODE'])('maps an unrecognized remote error code %s to I/O failure', async (code) => {
    const { fs, dispatch } = await setup()
    dispatch.mockRejectedValueOnce(new RemoteOperationError('unrecognized failure', code))
    await expect(fs.readText(target)).rejects.toMatchObject({ code: 'FS_IO_ERROR' })
  })

  it('reports a cancelled remote request without retrying its mutation', async () => {
    const { fs, dispatch } = await setup()
    const controller = new AbortController()
    dispatch.mockImplementationOnce(async () => { controller.abort(); throw new Error('request cancelled') })
    await expect(fs.writeText(target, 'new', undefined, controller.signal)).rejects.toMatchObject({ code: 'FS_ABORTED' })
    expect(dispatch).toHaveBeenCalledTimes(1)
  })

  it('preserves a primitive AbortSignal reason as a filesystem cancellation', async () => {
    const { fs, dispatch } = await setup()
    const signal = AbortSignal.abort('caller cancelled')
    dispatch.mockImplementationOnce(async (_method, _params, cancellation) => { cancellation?.throwIfAborted() })
    await expect(fs.readText(target, signal)).rejects.toMatchObject({ code: 'FS_ABORTED', message: 'caller cancelled' })
    expect(dispatch).toHaveBeenCalledTimes(1)
  })

  it.each([null, { targetKey: 'relative', displayPath: 'file' }, { targetKey: '/remote/file', displayPath: 1 }])(
    'rejects malformed target observations from the wire', async (raw) => {
      const { fs, dispatch } = await setup()
      dispatch.mockResolvedValueOnce(raw)
      await expect(fs.resolve('file')).rejects.toBeInstanceOf(FsError)
    },
  )

  it('uses an explicitly named connection registered on ctx.remoteHelper', async () => {
    const dispatch = vi.fn<Dispatch>().mockResolvedValue('from named connection')
    class Policy extends Service {
      readonly defaultMode = 'read-only'
      constructor(ctx: Context) { super(ctx, 'sandboxPolicy') }
      resolve(): SandboxExecutionPolicy { return { mode: 'read-only', workspaceRoot: '/remote/work' } }
    }
    const ctx = new Context()
    const remoteHelper = await ctx.plugin(RemoteHelperService)
    const policy = await ctx.plugin(Policy)
    const unregister = ctx.remoteHelper.registerConnection('env-alpha', {
      ready: Promise.resolve({} as never),
      ptcLaunch: { kind: 'embedded', executable: '/opt/helper' },
      request: async <T>(method: string, params: unknown, result: z.ZodType<T>, signal?: AbortSignal): Promise<T> =>
        result.parse(await dispatch(method, params, signal)),
      connectStream: vi.fn(),
      dispose: vi.fn(async () => {}),
    })
    const fs = await ctx.plugin(RemoteHelperFileSystem, { connection: 'env-alpha' })
    onTestFinished(async () => {
      await fs.dispose()
      await unregister()
      await policy.dispose()
      await remoteHelper.dispose()
    })
    expect(await ctx.fs.readText(target)).toBe('from named connection')
    expect(dispatch).toHaveBeenCalledWith('fs.readText', { target }, undefined)
  })

  it('rebinds to a replaced Cordis-service connection when the connection plugin reloads', async () => {
    const calls: string[] = []
    const makeConnection = (label: string) => class extends Service {
      constructor(ctx: Context) { super(ctx, 'ssh') }
      connectStream = vi.fn()
      dispose = vi.fn(async () => {})
      async request<T>(_method: string, _params: unknown, result: z.ZodType<T>): Promise<T> {
        calls.push(label)
        return result.parse('text')
      }
    }
    class Policy extends Service {
      readonly defaultMode = 'read-only'
      constructor(ctx: Context) { super(ctx, 'sandboxPolicy') }
      resolve(): SandboxExecutionPolicy { return { mode: 'read-only', workspaceRoot: '/remote/work' } }
    }
    const ctx = new Context()
    const policy = await ctx.plugin(Policy)
    const first = await ctx.plugin(makeConnection('first'))
    const fs = await ctx.plugin(RemoteHelperFileSystem)
    onTestFinished(async () => { await fs.dispose(); await policy.dispose() })
    await ctx.fs.readText(target)
    await first.dispose()
    const second = await ctx.plugin(makeConnection('second'))
    onTestFinished(async () => { await second.dispose() })
    await vi.waitFor(async () => { await ctx.fs.readText(target); expect(calls.at(-1)).toBe('second') })
    expect(calls).toEqual(['first', 'second'])
  })

  it('rebinds to a re-registered registry connection after the bound one unregisters', async () => {
    const connection = (label: string, calls: string[]) => ({
      ready: Promise.resolve({} as never),
      ptcLaunch: { kind: 'embedded' as const, executable: '/opt/helper' },
      request: async <T>(_method: string, _params: unknown, result: z.ZodType<T>): Promise<T> => {
        calls.push(label)
        return result.parse('text')
      },
      connectStream: vi.fn(),
      dispose: vi.fn(async () => {}),
    })
    class Policy extends Service {
      readonly defaultMode = 'read-only'
      constructor(ctx: Context) { super(ctx, 'sandboxPolicy') }
      resolve(): SandboxExecutionPolicy { return { mode: 'read-only', workspaceRoot: '/remote/work' } }
    }
    const calls: string[] = []
    const ctx = new Context()
    const remoteHelper = await ctx.plugin(RemoteHelperService)
    const policy = await ctx.plugin(Policy)
    const unregisterFirst = ctx.remoteHelper.registerConnection('env-beta', connection('first', calls))
    const fs = await ctx.plugin(RemoteHelperFileSystem, { connection: 'env-beta' })
    onTestFinished(async () => { await fs.dispose(); await policy.dispose(); await remoteHelper.dispose() })
    await ctx.fs.readText(target)
    await unregisterFirst()
    const unregisterSecond = ctx.remoteHelper.registerConnection('env-beta', connection('second', calls))
    onTestFinished(async () => { await unregisterSecond() })
    await vi.waitFor(async () => { await ctx.fs.readText(target); expect(calls.at(-1)).toBe('second') })
    expect(calls).toEqual(['first', 'second'])
  })

  it('forwards extended CRUD mutations (writeBytes, createDirectory, renameEntry, deleteEntry) with policy and error codes', async () => {
    const { fs, dispatch } = await setup()
    const extended = fs
    const signal = new AbortController().signal
    const policy: SandboxExecutionPolicy = { mode: 'workspace-write', workspaceRoot: '/remote/work' }
    const createdDir: FsTarget = { targetKey: FsTargetKey('/remote/work/sub'), displayPath: 'sub' }
    const renamed: FsTarget = { targetKey: FsTargetKey('/remote/work/moved.txt'), displayPath: 'moved.txt' }

    dispatch
      .mockResolvedValueOnce({ operation: 'create', version: 'v1', bytes: 4 })
      .mockResolvedValueOnce({ target: createdDir })
      .mockResolvedValueOnce({ target: renamed })
      .mockResolvedValueOnce({ deleted: true })

    const bytes = new Uint8Array([1, 2, 3, 4])
    const written = await extended.writeBytes(target, bytes, signal, policy)
    expect(written).toEqual({ operation: 'create', version: FsVersion('v1'), bytes: 4 })
    expect(dispatch).toHaveBeenNthCalledWith(1, 'fs.writeBytes', {
      target, data: Buffer.from(bytes).toString('base64'), policy,
    }, signal)

    expect(await extended.createDirectory(createdDir, { recursive: true, signal, sandboxPolicy: policy })).toEqual(createdDir)
    expect(dispatch).toHaveBeenNthCalledWith(2, 'fs.mkdir', { target: createdDir, recursive: true, policy }, signal)

    expect(await extended.renameEntry(target, renamed, signal, policy)).toEqual(renamed)
    expect(dispatch).toHaveBeenNthCalledWith(3, 'fs.rename', { from: target, to: renamed, policy }, signal)

    expect(await extended.deleteEntry(renamed, { recursive: false, signal, sandboxPolicy: policy })).toBe(true)
    expect(dispatch).toHaveBeenNthCalledWith(4, 'fs.delete', { target: renamed, recursive: false, policy }, signal)

    dispatch.mockRejectedValueOnce(new RemoteOperationError('read-only policy', 'FS_SANDBOX_DENIED'))
    await expect(extended.deleteEntry(renamed, { signal, sandboxPolicy: { mode: 'read-only', workspaceRoot: '/remote/work' } }))
      .rejects.toMatchObject({ code: 'FS_SANDBOX_DENIED' })
  })
})
