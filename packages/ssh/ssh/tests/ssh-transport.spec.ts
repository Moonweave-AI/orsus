/** HelperTransport contract verified directly over SshTransport and RemoteHelperClient. */
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { EventEmitter } from 'node:events'
import { Duplex, PassThrough } from 'node:stream'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { z } from 'zod'
import { RemoteHelperClient, SSH_PROTOCOL_VERSION, SshRpcPeer, type HelperTransport } from '@moonweaveai/orsus-remote-helper'
import { SshTransport } from '../src/transport.ts'
import { classifySshFailure } from '../src/probe.ts'

const mocks = vi.hoisted(() => ({
  spawn: vi.fn(),
  execFile: vi.fn(),
  connect: vi.fn(),
  tlsConnect: vi.fn(),
  mkdtemp: vi.fn(),
  rm: vi.fn(),
}))

vi.mock('node:child_process', async original => ({
  ...await original<typeof import('node:child_process')>(),
  spawn: mocks.spawn,
  execFile: mocks.execFile,
}))
vi.mock('node:net', async original => ({
  ...await original<typeof import('node:net')>(),
  createConnection: mocks.connect,
}))
vi.mock('node:tls', async original => ({
  ...await original<typeof import('node:tls')>(),
  connect: mocks.tlsConnect,
}))
vi.mock('node:fs/promises', () => ({
  mkdtemp: mocks.mkdtemp,
  rm: mocks.rm,
}))

class FakeSocket extends Duplex {
  override _read(): void {}
  override _write(_chunk: Buffer, _encoding: BufferEncoding, callback: (error?: Error | null) => void): void { callback() }
  disableRenegotiation(): void {}
}

class FakeChild extends EventEmitter {
  readonly stdin = new PassThrough()
  readonly stdout = new PassThrough()
  readonly stderr = new PassThrough()
  readonly signals: string[] = []
  private closed = false

  kill(signal = 'SIGTERM'): boolean {
    this.signals.push(signal)
    if (!this.closed) {
      this.closed = true
      queueMicrotask(() => { this.emit('close', 0, null) })
    }
    return true
  }
}

describe.skipIf(process.platform === 'win32')('SshTransport as HelperTransport', () => {
  it('implements HelperTransport open, stream forwarding, and close cleanly through RemoteHelperClient', async () => {
    const child = new FakeChild()
    const rawSocket = new FakeSocket()
    const secureSocket = new FakeSocket()
    const helperPeer = new SshRpcPeer(child.stdin, child.stdout, 4096, 8, async (method, params) => {
      if (method === 'hello') {
        return {
          protocol: SSH_PROTOCOL_VERSION,
          hash: 'a'.repeat(64),
          kind: 'executable',
          platform: 'linux',
          nodeVersion: 'v24.19.0',
          executable: '/opt/orsus/dsh-ssh-helper',
          root: '/tmp/remote-helper',
          workspace: '/workspace',
        }
      }
      if (method === 'echo') return params
      if (method === 'close') return null
      throw new Error(`unexpected helper method: ${method}`)
    })

    mocks.mkdtemp.mockResolvedValue('/virtual/ssh-transport-test')
    mocks.rm.mockResolvedValue(undefined)
    mocks.spawn.mockImplementation((_binary: string, args: string[]) => {
      // The server's shell prints the start marker before the helper's first frame.
      child.stdout.write(`${/echo (\S+);/u.exec(args.at(-1) ?? '')?.[1] ?? ''}\n`)
      return child
    })
    mocks.execFile.mockImplementation((_file: string, _args: string[], _opts: unknown, callback: (error: Error | null) => void) => {
      const command = new FakeChild()
      queueMicrotask(() => { callback(null); command.kill() })
      return command
    })
    mocks.connect.mockImplementation(() => {
      queueMicrotask(() => { rawSocket.emit('connect') })
      return rawSocket
    })
    mocks.tlsConnect.mockImplementation(() => {
      rawSocket.on('error', (error) => { secureSocket.destroy(error) })
      rawSocket.once('close', () => { secureSocket.destroy() })
      secureSocket.once('close', () => { rawSocket.destroy() })
      queueMicrotask(() => { secureSocket.emit('secureConnect') })
      return secureSocket
    })

    const transport: HelperTransport = new SshTransport({
      host: 'transport-alias',
      launch: { kind: 'executable' },
      helper: '/opt/orsus/dsh-ssh-helper',
      requestTimeoutMs: 5000,
    })
    const client = new RemoteHelperClient(transport, {
      launch: { kind: 'executable' },
      helperHash: 'a'.repeat(64),
      workspace: '/workspace',
      requestTimeoutMs: 5000,
      maxFrameBytes: 4096,
      maxPending: 8,
      leaseMs: 30_000,
    })

    onTestFinished(async () => {
      await client.dispose()
      helperPeer.close()
      rawSocket.destroy()
      secureSocket.destroy()
      child.stderr.destroy()
      child.kill()
      vi.clearAllMocks()
    })

    expect(transport.kind).toBe('ssh')
    const hello = await client.ready
    expect(hello.workspace).toBe('/workspace')
    expect(await client.request('echo', { answer: 42 }, z.object({ answer: z.number() }))).toEqual({ answer: 42 })

    const stream = await client.connectStream({ path: '/tmp/remote-helper/stdout', capability: 'b'.repeat(64) })
    expect(stream).toBe(secureSocket)
    expect(stream.readableFlowing).toBe(false)

    await client.dispose()
    expect(child.signals).toContain('SIGTERM')
    expect(mocks.rm).toHaveBeenCalledWith('/virtual/ssh-transport-test', { recursive: true, force: true, maxRetries: 5 })
  })

  it('keeps the askpass files of a Windows client under the system temporary directory and removes them on close', async () => {
    mocks.mkdtemp.mockResolvedValue('/virtual/ssh-transport-windows')
    mocks.rm.mockResolvedValue(undefined)
    onTestFinished(() => { vi.clearAllMocks() })
    const resolveSecret = vi.fn(async () => 'passphrase')
    const transport = new SshTransport({
      host: 'transport-alias', launch: { kind: 'executable' }, helper: '/opt/orsus/dsh-ssh-helper', requestTimeoutMs: 5000,
      platform: 'win32', resolveSecret,
    })

    // Cancelled before startup: neither the askpass endpoint nor OpenSSH is started.
    await expect(transport.open(AbortSignal.abort(new Error('cancelled')))).rejects.toThrow('SSH connection closed before startup')
    expect(mocks.mkdtemp).toHaveBeenCalledExactlyOnceWith(join(tmpdir(), 'orsus-ssh-'))
    await transport.close()
    expect(mocks.rm).toHaveBeenCalledExactlyOnceWith('/virtual/ssh-transport-windows', { recursive: true, force: true, maxRetries: 5 })
    expect(mocks.spawn).not.toHaveBeenCalled()
    expect(resolveSecret).not.toHaveBeenCalled()
  })

  it.each(['relative/socket', '/tmp/a:b', '/tmp/a\nb', '/tmp/a\rb', '/tmp/a\0b'])(
    'refuses to forward the unsafe stream path %j before any OpenSSH command',
    async (path) => {
      const child = new FakeChild()
      mocks.mkdtemp.mockResolvedValue('/virtual/ssh-transport-paths')
      mocks.rm.mockResolvedValue(undefined)
      mocks.spawn.mockReturnValue(child)
      const transport = new SshTransport({
        host: 'transport-alias', launch: { kind: 'executable' }, helper: '/opt/orsus/dsh-ssh-helper', requestTimeoutMs: 5000,
      })
      onTestFinished(async () => {
        await transport.close()
        child.stderr.destroy()
        vi.clearAllMocks()
      })
      const channel = await transport.open()
      await expect(channel.openStream({ path, capability: 'b'.repeat(64) })).rejects.toThrow('invalid stream path')
      expect(mocks.execFile).not.toHaveBeenCalled()
    },
  )
})

describe('SshTransport Windows process lifecycle and probe classification', () => {
  it('classifies missing ssh.exe binaries even when the path contains spaces', () => {
    expect(classifySshFailure('spawn C:\\Program Files\\OpenSSH\\ssh.exe ENOENT')).toBe('no-client')
    expect(classifySshFailure('spawn ssh.exe ENOENT')).toBe('no-client')
  })

  it('spawns Windows ssh.exe with windowsHide and awaits bridge exit before close completes', async () => {
    const master = new FakeChild()
    class DelayedChild extends EventEmitter {
      readonly stdin = new PassThrough()
      readonly stdout = new PassThrough()
      readonly stderr = new PassThrough()
      readonly signals: string[] = []
      releaseClose(): void {
        this.emit('close', 0, null)
      }
      kill(signal = 'SIGTERM'): boolean {
        this.signals.push(signal)
        return true
      }
    }
    const bridge = new DelayedChild()
    mocks.mkdtemp.mockResolvedValue('C:\\Temp\\orsus-ssh-win')
    mocks.rm.mockResolvedValue(undefined)
    mocks.spawn.mockImplementationOnce(() => master).mockImplementationOnce(() => bridge)
    mocks.connect.mockImplementation(() => {
      const sock = new FakeSocket()
      queueMicrotask(() => { sock.emit('connect') })
      return sock
    })
    const transport = new SshTransport({
      host: 'win-alias',
      launch: { kind: 'executable' },
      helper: '/opt/orsus/dsh-ssh-helper',
      requestTimeoutMs: 5000,
      platform: 'win32',
    })
    onTestFinished(() => {
      master.stderr.destroy()
      bridge.stderr.destroy()
      vi.clearAllMocks()
    })

    const channel = await transport.open()
    expect(mocks.spawn).toHaveBeenNthCalledWith(1, 'ssh.exe', expect.any(Array), expect.objectContaining({ windowsHide: true }))

    const stream = await channel.openStream({ path: '/tmp/remote-helper/stdout', capability: 'b'.repeat(64) })
    expect(mocks.spawn).toHaveBeenNthCalledWith(2, 'ssh.exe', expect.any(Array), expect.objectContaining({ windowsHide: true }))
    stream.destroy()

    let closed = false
    const closing = transport.close().then(() => { closed = true })
    await Promise.resolve()
    await Promise.resolve()
    expect(master.signals).toContain('SIGTERM')
    expect(bridge.signals).toContain('SIGTERM')
    expect(closed).toBe(false)

    bridge.releaseClose()
    await closing
    expect(closed).toBe(true)
  })
})
