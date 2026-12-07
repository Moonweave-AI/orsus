/** Helper leases, stream ownership and request validation over the administrative wire. */
import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { PassThrough } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { LocalFileSystem } from '@moonweaveai/cantilune-fs-local'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { z } from 'zod'
import { createHelperHarness } from './fixtures/helper.ts'
import { runSshHelper } from '../src/helper.ts'
import { RemoteProcesses } from '../src/helper-processes.ts'
import {
  ExecStdioTransport,
  RemoteHelperClient,
  SSH_MAX_TEXT_STREAMS,
  doneSchema,
  helloSchema,
  preparedSchema,
  resolveExecStdioTransportConfig,
  targetSchema,
} from '@moonweaveai/cantilune-remote-helper'

const entryPath = fileURLToPath(new URL('../src/helper-entry.ts', import.meta.url))
const nextSchema = z.object({ done: z.boolean(), value: z.string() })

describe.skipIf(process.platform === 'win32')('SSH helper wire and lifecycle bounds', () => {
  it('rejects unsupported hosts and cancellation before service startup', async () => {
    const input = new PassThrough()
    const output = new PassThrough()
    const controller = new AbortController()
    const platform = vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    try {
      await expect(runSshHelper({ input, output, kind: 'node-script', entryPath, signal: controller.signal })).rejects.toThrow('POSIX host')
    } finally { platform.mockRestore() }
    controller.abort(new Error('startup cancelled'))
    try {
      await expect(runSshHelper({ input, output, kind: 'node-script', entryPath, signal: controller.signal })).rejects.toThrow('startup cancelled')
    } finally { input.destroy(); output.destroy() }
  })

  it('joins teardown when cancellation arrives while services are mounting', async () => {
    const input = new PassThrough()
    const output = new PassThrough()
    const controller = new AbortController()
    const serving = runSshHelper({ input, output, kind: 'node-script', entryPath, signal: controller.signal })
    controller.abort()
    try {
      await serving
      expect(input.destroyed).toBe(true)
      expect(output.destroyed).toBe(true)
    } finally { input.destroy(); output.destroy() }
  })

  it('returns the negotiated bootstrap digest and rejects invalid handshake fields', async () => {
    const test = await createHelperHarness(false)
    try {
      for (const params of [
        { protocol: 1, workspace: test.root, leaseMs: 3000 },
        { protocol: 2, workspace: 'relative', leaseMs: 3000 },
        { protocol: 2, workspace: test.root, leaseMs: 2999 },
      ]) await expect(test.client.request('hello', params, helloSchema)).rejects.toThrow()
      const bootstrapPath = `${test.root}/bootstrap.js`
      await writeFile(bootstrapPath, 'export const identity = "test"\n')
      const facts = await test.client.request('hello', { protocol: 2, workspace: test.root, leaseMs: 3000, bootstrapPath }, helloSchema)
      expect(facts.bootstrapHash).toBe(createHash('sha256').update(await readFile(bootstrapPath)).digest('hex'))
    } finally { await test.close() }
  })

  it('refuses an external bootstrap for an executable helper', async () => {
    const test = await createHelperHarness(false, 30_000, 'executable')
    try {
      await expect(test.client.request('hello', { protocol: 2, workspace: test.root, leaseMs: 3000, bootstrapPath: '/external/process.js' }, helloSchema))
        .rejects.toThrow('embedded PTC bootstrap')
      expect((await test.hello()).kind).toBe('executable')
    } finally { await test.close() }
  })

  it('expires the client lease and joins open text streams and reserved sockets', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    let test: Awaited<ReturnType<typeof createHelperHarness>> | undefined
    try {
      test = await createHelperHarness(true, 3000)
      await writeFile(`${test.root}/text`, 'pending stream')
      const target = await test.client.request('fs.resolve', { path: 'text' }, targetSchema)
      await test.client.request('fs.stream', { target }, z.string())
      const reservation = await test.client.request('process.prepare', {
        argv: ['true'], cwd: test.root, graceMs: 100,
        stdio: { stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' },
      }, preparedSchema)
      const endpoint = reservation.streams.stdout
      expect(endpoint).toBeDefined()
      await test.client.request('heartbeat', {}, z.null())
      await vi.advanceTimersByTimeAsync(3000)
      await test.serving
      await expect(stat(test.facts!.root)).rejects.toMatchObject({ code: 'ENOENT' })
      await expect(stat(endpoint!.path)).rejects.toMatchObject({ code: 'ENOENT' })
      await expect(test.client.request('heartbeat', {}, z.null())).rejects.toThrow('connection lost')
    } finally {
      try { await test?.close() }
      finally { vi.useRealTimers() }
    }
  })

  it('bounds whole-text and byte-range transfers while preserving streaming access', async () => {
    const test = await createHelperHarness()
    try {
      await writeFile(`${test.root}/large`, Buffer.alloc(8 * 1024 * 1024 + 1, 0x61))
      const target = await test.client.request('fs.resolve', { path: 'large' }, targetSchema)
      await expect(test.client.request('fs.readText', { target }, z.string())).rejects.toMatchObject({ code: 'FS_TOO_LARGE' })
      await expect(test.client.request('fs.readRange', { target, offset: 0, length: 8 * 1024 * 1024 + 1 }, z.string())).rejects.toThrow()
      const stream = await test.client.request('fs.stream', { target }, z.string())
      const next = await test.client.request('fs.next', { id: stream }, nextSchema)
      expect(next.done).toBe(false)
      expect(next.value.length).toBeGreaterThan(0)
      await test.client.request('fs.streamClose', { id: stream }, z.null())
    } finally { await test.close() }
  })

  it('enforces stream capacity before and after overlapping allocation', async () => {
    const test = await createHelperHarness()
    const bothEntered = Promise.withResolvers<undefined>()
    const release = Promise.withResolvers<undefined>()
    // oxlint-disable-next-line typescript/unbound-method -- The delayed call supplies the original service receiver.
    const original = LocalFileSystem.prototype.streamText
    const spy = vi.spyOn(LocalFileSystem.prototype, 'streamText')
    try {
      await writeFile(`${test.root}/text`, 'available')
      const target = await test.client.request('fs.resolve', { path: 'text' }, targetSchema)
      for (let index = 0; index < SSH_MAX_TEXT_STREAMS - 1; index++) {
        await test.client.request('fs.stream', { target }, z.string())
      }
      let entered = 0
      spy.mockImplementation(async function (this: LocalFileSystem, target, signal) {
        if (++entered === 2) bothEntered.resolve(undefined)
        await release.promise
        return original.call(this, target, signal)
      })
      const overlap = Promise.allSettled([
        test.client.request('fs.stream', { target }, z.string()),
        test.client.request('fs.stream', { target }, z.string()),
      ])
      await bothEntered.promise
      release.resolve(undefined)
      const overlapping = await overlap
      spy.mockRestore()
      expect(overlapping.filter(result => result.status === 'fulfilled')).toHaveLength(1)
      const rejected = overlapping.find(result => result.status === 'rejected')
      expect(rejected?.status === 'rejected' ? rejected.reason : undefined).toMatchObject({ message: 'SSH text stream limit reached' })
      await expect(test.client.request('fs.stream', { target }, z.string())).rejects.toThrow('text stream limit')
      const created = overlapping.find(result => result.status === 'fulfilled')
      if (created?.status !== 'fulfilled') throw new Error('no stream was admitted')
      await test.client.request('fs.streamClose', { id: created.value }, z.null())
      expect(await test.client.request('fs.stream', { target }, z.string())).toBeTypeOf('string')
    } finally { release.resolve(undefined); spy.mockRestore(); await test.close() }
  })

  it('returns an iterator allocated after its remote request was cancelled', async () => {
    const test = await createHelperHarness()
    const entered = Promise.withResolvers<undefined>()
    const release = Promise.withResolvers<AsyncIterable<string>>()
    const returned = vi.fn(() => Promise.resolve({ done: true as const, value: undefined }))
    const stream: AsyncIterable<string> = { [Symbol.asyncIterator]: () => ({ next: returned, return: returned }) }
    const spy = vi.spyOn(LocalFileSystem.prototype, 'streamText').mockImplementationOnce(() => { entered.resolve(undefined); return release.promise })
    const controller = new AbortController()
    try {
      const target = await test.client.request('fs.resolve', { path: 'delayed' }, targetSchema)
      const request = test.client.request('fs.stream', { target }, z.string(), controller.signal)
      const rejected = expect(request).rejects.toThrow('cancelled')
      await entered.promise
      controller.abort()
      await test.client.request('heartbeat', {}, z.null())
      release.resolve(stream)
      await rejected
      await expect.poll(() => returned.mock.calls.length).toBe(1)
    } finally { release.resolve(stream); spy.mockRestore(); await test.close() }
  })

  it('removes failed text iterators and reports the underlying filesystem error', async () => {
    const test = await createHelperHarness()
    try {
      const target = await test.client.request('fs.resolve', { path: 'missing' }, targetSchema)
      const id = await test.client.request('fs.stream', { target }, z.string())
      await expect(test.client.request('fs.next', { id }, nextSchema)).rejects.toMatchObject({ code: 'FS_NOT_FOUND' })
      await expect(test.client.request('fs.next', { id }, nextSchema)).rejects.toThrow('Unknown SSH text stream')
    } finally { await test.close() }
  })

  it('cancels a pending iterator read and closes it before accepting another read', async () => {
    const test = await createHelperHarness()
    const entered = Promise.withResolvers<undefined>()
    const pending = Promise.withResolvers<IteratorResult<string>>()
    const returned = vi.fn(() => Promise.resolve({ done: true as const, value: undefined }))
    const spy = vi.spyOn(LocalFileSystem.prototype, 'streamText').mockImplementationOnce((_target, signal) => {
      signal!.addEventListener('abort', () => { pending.reject(signal!.reason) }, { once: true })
      let reads = 0
      return Promise.resolve({ [Symbol.asyncIterator]: () => ({
        next: () => {
          if (reads++ === 0) return Promise.resolve({ value: 'before wait' })
          entered.resolve(undefined)
          return pending.promise
        }, return: returned,
      }) })
    })
    const controller = new AbortController()
    try {
      const target = await test.client.request('fs.resolve', { path: 'pending' }, targetSchema)
      const id = await test.client.request('fs.stream', { target }, z.string())
      expect(await test.client.request('fs.next', { id }, nextSchema)).toEqual({ done: false, value: 'before wait' })
      const request = test.client.request('fs.next', { id }, nextSchema, controller.signal)
      const rejected = expect(request).rejects.toThrow('cancelled')
      await entered.promise
      controller.abort()
      await rejected
      await expect.poll(() => returned.mock.calls.length).toBe(1)
      await expect(test.client.request('fs.next', { id }, nextSchema)).rejects.toThrow('Unknown SSH text stream')
    } finally { pending.resolve({ done: true, value: undefined }); spy.mockRestore(); await test.close() }
  })

  it('reports cleanup failure through the serving lifetime after transport loss', async () => {
    const test = await createHelperHarness()
    const failure = new Error('native process range cleanup failed')
    const close = vi.spyOn(RemoteProcesses.prototype, 'close').mockRejectedValueOnce(failure)
    try {
      const rejected = expect(test.serving).rejects.toBe(failure)
      test.controller.abort()
      await rejected
      await expect(stat(test.facts!.root)).rejects.toMatchObject({ code: 'ENOENT' })
    } finally { close.mockRestore(); await expect(test.close()).rejects.toBe(failure) }
  })

  it('routes process and terminal lifecycle operations while rejecting unknown ids', async () => {
    const test = await createHelperHarness()
    try {
      const prepared = await test.client.request('process.prepare', {
        argv: ['true'], cwd: test.root, graceMs: 100,
        stdio: { stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' },
      }, preparedSchema)
      for (const method of ['terminal.write', 'terminal.inspect', 'terminal.signal']) {
        await expect(test.client.request(method, { id: prepared.id, value: 'x' }, z.unknown())).rejects.toThrow('does not own a terminal')
      }
      await test.client.request('process.terminate', { id: prepared.id }, z.null())
      for (const method of ['process.start', 'process.done', 'process.wait', 'process.terminate']) {
        await expect(test.client.request(method, { id: randomUUID() }, z.unknown())).rejects.toThrow('Unknown or expired SSH process handle')
      }
      await expect(test.client.request('process.wait', { id: 'malformed' }, z.unknown())).rejects.toThrow()
    } finally { await test.close() }
  })

  it('negotiates socketRoot during hello for exec-stdio data streams and cleans up only its session directory', async () => {
    const sharedDir = await mkdtemp('/tmp/dsh-exec-root-')
    const workspaceDir = await mkdtemp('/tmp/dsh-exec-ws-')
    onTestFinished(async () => {
      await rm(sharedDir, { recursive: true, force: true })
      await rm(workspaceDir, { recursive: true, force: true })
    })

    // Invalid socketRoot values must be rejected during hello.
    const invalidHarness = await createHelperHarness(false)
    try {
      const notDir = `${workspaceDir}/file`
      await writeFile(notDir, 'x')
      for (const badRoot of ['/', '/tmp/../etc', `${workspaceDir}/missing`, notDir]) {
        await expect(invalidHarness.client.request('hello', {
          protocol: 2, workspace: invalidHarness.root, leaseMs: 3000, socketRoot: badRoot,
        }, helloSchema)).rejects.toThrow()
      }
    } finally { await invalidHarness.close() }

    // Real runSshHelper behind ExecStdioTransport + RemoteHelperClient must complete process.prepare + connectStream.
    const toHelper = new PassThrough()
    const fromHelper = new PassThrough()
    const helperController = new AbortController()
    const entryHash = createHash('sha256').update(await readFile(entryPath)).digest('hex')
    const serving = runSshHelper({
      input: toHelper, output: fromHelper, kind: 'node-script', entryPath, signal: helperController.signal,
    })
    const transport = new ExecStdioTransport(resolveExecStdioTransportConfig({
      openExec: async () => ({
        input: fromHelper, output: toHelper, exited: serving,
        terminate: async () => { helperController.abort(); await serving },
      }),
      socketDirectory: sharedDir,
      guestSocketDirectory: sharedDir,
      requestTimeoutMs: 10_000,
    }))
    const client = new RemoteHelperClient(transport, {
      launch: { kind: 'node-script', node: process.execPath },
      helperHash: entryHash,
      workspace: workspaceDir,
      requestTimeoutMs: 10_000,
      maxFrameBytes: 4 * 1024 * 1024,
      maxPending: 16,
      leaseMs: 30_000,
    })
    onTestFinished(async () => { await client.dispose() })

    const facts = await client.ready
    expect(facts.root.startsWith(`${sharedDir}/`)).toBe(true)
    const prepared = await client.request('process.prepare', {
      argv: [process.execPath, '-e', 'process.stdout.write("real-exec-stdio")'],
      cwd: workspaceDir,
      graceMs: 5000,
      stdio: { stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' },
    }, preparedSchema)
    const stdout = await client.connectStream(prepared.streams.stdout!)
    const stderr = await client.connectStream(prepared.streams.stderr!)
    const chunks: Buffer[] = []
    stdout.on('data', (chunk: Buffer) => { chunks.push(chunk) })
    stderr.resume()
    stdout.resume()
    await client.request('process.start', { id: prepared.id }, z.object({}).strict())
    const done = await client.request('process.done', { id: prepared.id }, doneSchema, undefined, true)
    expect(done.outcome.exitCode).toBe(0)
    expect(Buffer.concat(chunks).toString('utf8')).toBe('real-exec-stdio')
    stdout.destroy()
    stderr.destroy()

    await client.dispose()
    await expect(stat(facts.root)).rejects.toMatchObject({ code: 'ENOENT' })
    expect((await stat(sharedDir)).isDirectory()).toBe(true)
  })
})
