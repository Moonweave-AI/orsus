/** Relay socket over fake process handles: back pressure, half close, failures, and teardown. */
import { PassThrough } from 'node:stream'
import { describe, expect, it } from 'vitest'
import type { SubprocessHandle, SubprocessOutcome } from '@moonweaveai/cantilune-subprocess'
import { RelaySocket } from '../src/relay.ts'

const endpoint = { host: '127.0.0.1', port: 9222 }

interface Fake {
  readonly handle: SubprocessHandle
  readonly stdin: PassThrough
  readonly stdout: PassThrough
  readonly stderr: PassThrough
  readonly finish: (outcome: SubprocessOutcome) => void
  readonly fail: (error: unknown) => void
  terminated: number
}

function fakeHandle(options: { waitRejects?: boolean; waitForever?: boolean; noStdin?: boolean } = {}): Fake {
  const stdin = new PassThrough()
  const stdout = new PassThrough()
  const stderr = new PassThrough()
  const done = Promise.withResolvers<SubprocessOutcome>()
  void done.promise.catch(() => {})
  const fake: Fake = {
    stdin, stdout, stderr, terminated: 0,
    finish: (outcome) => { done.resolve(outcome) },
    fail: (error) => { done.reject(error) },
    handle: {
      stdin: options.noStdin === true ? undefined : stdin, stdout, stderr, control: undefined, collected: {}, done: done.promise,
      terminate: () => { fake.terminated += 1 },
      waitForExit: () => options.waitRejects === true ? Promise.reject(new Error('wait failed')) : options.waitForever === true ? new Promise<boolean>(() => {}) : Promise.resolve(true),
    },
  }
  return fake
}

describe('RelaySocket', () => {
  it('pauses the relay output while the reader is behind and resumes on read', async () => {
    const fake = fakeHandle()
    const socket = new RelaySocket(fake.handle, 50, endpoint)
    const big = Buffer.alloc(256 * 1024, 7)
    fake.stdout.write(big)
    await new Promise(resolve => setImmediate(resolve))
    expect(fake.stdout.isPaused()).toBe(true)
    let received = 0
    socket.on('data', (chunk: Buffer) => { received += chunk.length })
    await expect.poll(() => received).toBe(big.length)
    fake.finish({ exitCode: 0, signal: null })
    fake.stdout.end()
    await expect.poll(() => socket.readableEnded).toBe(true)
    expect(socket.setNoDelay()).toBe(socket)
    expect(socket.setTimeout()).toBe(socket)
    expect(socket.setKeepAlive()).toBe(socket)
    expect(socket.ref()).toBe(socket)
    expect(socket.unref()).toBe(socket)
  })

  it('forwards writes to the relay input and ends it on half close', async () => {
    const fake = fakeHandle()
    const socket = new RelaySocket(fake.handle, 50, endpoint)
    const seen: Buffer[] = []
    fake.stdin.on('data', (chunk: Buffer) => { seen.push(chunk) })
    socket.write('hello')
    socket.end()
    await expect.poll(() => Buffer.concat(seen).toString()).toBe('hello')
    await expect.poll(() => fake.stdin.writableEnded).toBe(true)
    fake.finish({ exitCode: 0, signal: null })
    socket.destroy()
  })

  it('finishes a half close at once when the relay has no writable input', async () => {
    const closedInput = fakeHandle()
    const closed = new RelaySocket(closedInput.handle, 50, endpoint)
    closedInput.stdin.destroy()
    await new Promise(resolve => setImmediate(resolve))
    closed.end()
    await expect.poll(() => closed.writableFinished).toBe(true)
    const none = fakeHandle({ noStdin: true })
    const without = new RelaySocket(none.handle, 50, endpoint)
    without.end()
    await expect.poll(() => without.writableFinished).toBe(true)
    closedInput.finish({ exitCode: 0, signal: null })
    none.finish({ exitCode: 0, signal: null })
  })

  it('fails with the relay diagnostic when the relay exits non-zero', async () => {
    const fake = fakeHandle()
    const socket = new RelaySocket(fake.handle, 50, endpoint)
    const failure = new Promise<Error>(resolve => socket.once('error', resolve))
    fake.stderr.write('relay: ECONNREFUSED')
    await new Promise(resolve => setImmediate(resolve))
    fake.finish({ exitCode: 1, signal: null })
    expect((await failure).message).toBe('port forward to 127.0.0.1:9222 failed: relay: ECONNREFUSED')
  })

  it('fails when the relay outcome cannot be observed or its pipes break', async () => {
    const lost = fakeHandle()
    const first = new RelaySocket(lost.handle, 50, endpoint)
    const lostFailure = new Promise<Error>(resolve => first.once('error', resolve))
    lost.fail(new Error('lost'))
    expect((await lostFailure).message).toBe('lost')
    const notAnError = fakeHandle()
    const second = new RelaySocket(notAnError.handle, 50, endpoint)
    const stringFailure = new Promise<Error>(resolve => second.once('error', resolve))
    notAnError.fail('plain')
    expect((await stringFailure).message).toBe('plain')
    for (const pipe of ['stdout', 'stdin'] as const) {
      const fake = fakeHandle()
      const socket = new RelaySocket(fake.handle, 50, endpoint)
      const broken = new Promise<Error>(resolve => socket.once('error', resolve))
      fake[pipe].destroy(new Error(`${pipe} broke`))
      expect((await broken).message).toBe(`${pipe} broke`)
    }
  })

  it('terminates the relay on destroy and stops waiting after the grace period', async () => {
    for (const options of [{}, { waitForever: true }]) {
      const fake = fakeHandle(options)
      const socket = new RelaySocket(fake.handle, 20, endpoint)
      socket.destroy()
      await expect.poll(() => socket.destroyed && fake.terminated === 1).toBe(true)
      await new Promise<void>(resolve => socket.once('close', () => { resolve() }))
      fake.finish({ exitCode: 0, signal: null })
    }
  })

  it('reports a relay whose exit cannot be awaited when it is destroyed', async () => {
    const fake = fakeHandle({ waitRejects: true })
    const socket = new RelaySocket(fake.handle, 20, endpoint)
    const failure = new Promise<Error>(resolve => socket.once('error', resolve))
    socket.destroy()
    expect((await failure).message).toBe('wait failed')
    fake.finish({ exitCode: 0, signal: null })
  })
})
