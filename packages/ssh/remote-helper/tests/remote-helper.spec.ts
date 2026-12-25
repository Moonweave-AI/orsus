/** Remote-helper service registry, transport contract, artifact verification, lease expiry and connection resolution. */
import { once } from 'node:events'
import { duplexPair, PassThrough } from 'node:stream'
import type { Socket } from 'node:net'
import { Context, Service } from '@moonweaveai/cordis'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { z } from 'zod'
import {
  ExecStdioTransport,
  HelperLease,
  RemoteHelperClient,
  RemoteHelperProviderBinding,
  RemoteHelperService,
  RemoteHelperTransportError,
  SSH_PROTOCOL_VERSION,
  SshRpcPeer,
  VsockTransport,
  authenticateStream,
  awaitRemoteHelperConnection,
  resolveRemoteHelperConnection,
  resolveRemoteHelperProviderConfig,
  verifyHelperArtifact,
  type ExecSession,
  type HelperChannel,
  type HelperHello,
  type HelperTransport,
  type RemoteHelperConnection,
} from '../src/index.ts'

const hello: HelperHello = {
  protocol: SSH_PROTOCOL_VERSION,
  hash: 'a'.repeat(64),
  kind: 'executable',
  platform: 'linux',
  nodeVersion: 'v24.19.0',
  executable: '/opt/orsus/helper',
  root: '/tmp/remote-helper',
  workspace: '/workspace',
}

describe('RemoteHelperService and transport primitives', () => {
  it('pre-registers built-in transports, normalizes names symmetrically, and cleans up registrations on disposal', async () => {
    const ctx = new Context()
    const fiber = await ctx.plugin(RemoteHelperService)
    onTestFinished(async () => { await fiber.dispose() })

    expect(ctx.remoteHelper.listTransports()).toEqual(['exec-stdio', 'vsock'])
    const builtExec = ctx.remoteHelper.createTransport(' exec-stdio ', {
      openExec: async (): Promise<ExecSession> => ({
        input: new PassThrough(), output: new PassThrough(), exited: Promise.resolve(), terminate: async () => {},
      }),
      socketDirectory: '/tmp/orsus-built-in',
      requestTimeoutMs: 1000,
    })
    expect(builtExec).toBeInstanceOf(ExecStdioTransport)
    const builtVsock = ctx.remoteHelper.createTransport('vsock', {
      dialer: { dial: async () => { throw new Error('unused') } },
      adminPort: 1024,
      requestTimeoutMs: 1000,
    })
    expect(builtVsock).toBeInstanceOf(VsockTransport)
    expect(() => ctx.remoteHelper.createTransport('exec-stdio', null)).toThrow('must be an object')
    expect(() => ctx.remoteHelper.createTransport('vsock', { adminPort: 1024 })).toThrow('dialer')

    const fakeTransport: HelperTransport = {
      kind: 'fake',
      open: vi.fn(),
      close: vi.fn(async () => {}),
    }
    const disposeTransport = ctx.remoteHelper.registerTransport(' fake ', () => fakeTransport)
    expect(ctx.remoteHelper.listTransports()).toEqual(['exec-stdio', 'fake', 'vsock'])
    expect(ctx.remoteHelper.getTransport(' fake ')).toBeTypeOf('function')
    expect(ctx.remoteHelper.createTransport(' fake ', {})).toBe(fakeTransport)
    expect(() => ctx.remoteHelper.registerTransport('fake', () => fakeTransport)).toThrow('already registered')
    expect(() => ctx.remoteHelper.registerTransport('   ', () => fakeTransport)).toThrow('non-empty')
    expect(() => ctx.remoteHelper.createTransport('missing', {})).toThrow('not registered')

    await disposeTransport()
    expect(ctx.remoteHelper.listTransports()).toEqual(['exec-stdio', 'vsock'])
    expect(ctx.remoteHelper.getTransport('fake')).toBeUndefined()

    const fakeConnection: RemoteHelperConnection = {
      ready: Promise.resolve(hello),
      ptcLaunch: { kind: 'embedded', executable: hello.executable },
      request: vi.fn(),
      connectStream: vi.fn(),
      dispose: vi.fn(async () => {}),
    }
    const disposeConnection = ctx.remoteHelper.registerConnection(' env-1 ', fakeConnection)
    expect(ctx.remoteHelper.listConnections()).toEqual(['env-1'])
    expect(ctx.remoteHelper.getConnection(' env-1 ')).toBe(fakeConnection)
    expect(ctx.remoteHelper.requireConnection(' env-1 ')).toBe(fakeConnection)
    expect(() => ctx.remoteHelper.registerConnection('env-1', fakeConnection)).toThrow('already registered')
    expect(() => ctx.remoteHelper.registerConnection('', fakeConnection)).toThrow('non-empty')
    expect(() => ctx.remoteHelper.requireConnection('absent')).toThrow('not registered')

    await disposeConnection()
    expect(ctx.remoteHelper.listConnections()).toEqual([])
  })

  it('registers the connection effect before notifying listeners and contains throwing listeners', async () => {
    const ctx = new Context()
    const service = await ctx.plugin(RemoteHelperService)
    const logError = vi.spyOn(ctx.logger, 'error').mockImplementation(() => {})
    onTestFinished(async () => { logError.mockRestore(); await service.dispose() })

    const siblingListener = vi.fn()
    ctx.remoteHelper.onConnectionChange(' env-throw ', () => { throw new Error('listener boom') })
    ctx.remoteHelper.onConnectionChange('env-throw', siblingListener)

    const fakeConnection: RemoteHelperConnection = {
      ready: Promise.resolve(hello),
      ptcLaunch: { kind: 'embedded', executable: hello.executable },
      request: vi.fn(),
      connectStream: vi.fn(),
      dispose: vi.fn(async () => {}),
    }
    const owner = await ctx.plugin({
      inject: ['remoteHelper'],
      apply: (inner: Context) => {
        inner.remoteHelper.registerConnection('env-throw', fakeConnection)
      },
    })
    expect(siblingListener).toHaveBeenCalledOnce()
    expect(logError).toHaveBeenCalledOnce()
    expect(ctx.remoteHelper.getConnection('env-throw')).toBe(fakeConnection)
    await owner.dispose()
    expect(ctx.remoteHelper.getConnection('env-throw')).toBeUndefined()
    expect(siblingListener).toHaveBeenCalledTimes(2)
  })

  it('connects a RemoteHelperClient through HelperTransport and runs handshake, RPC, and close', async () => {
    const ctx = new Context()
    const fiber = await ctx.plugin(RemoteHelperService)
    const [clientEnd, serverEnd] = duplexPair()
    const closeListeners = new Set<(error: Error) => void>()
    const channelClose = vi.fn(async () => {
      clientEnd.destroy()
      serverEnd.destroy()
    })
    const transportClose = vi.fn(async () => {})
    const transport: HelperTransport = {
      kind: 'memory',
      open: async (): Promise<HelperChannel> => ({
        input: clientEnd,
        output: clientEnd,
        openStream: async () => { throw new Error('unused in RPC test') },
        onClose: (listener) => {
          closeListeners.add(listener)
          return () => { closeListeners.delete(listener) }
        },
        close: channelClose,
      }),
      close: transportClose,
    }
    const helperPeer = new SshRpcPeer(serverEnd, serverEnd, 64 * 1024, 8, async (method, params) => {
      if (method === 'hello') return hello
      if (method === 'ping') return params
      if (method === 'close') return null
      throw new Error(`unexpected method ${method}`)
    })
    const connection = ctx.remoteHelper.connect(transport, {
      launch: { kind: 'executable' },
      helperHash: hello.hash,
      workspace: hello.workspace,
      requestTimeoutMs: 5000,
      maxFrameBytes: 64 * 1024,
      maxPending: 8,
      leaseMs: 30_000,
    })
    onTestFinished(async () => {
      await connection.dispose()
      helperPeer.close()
      clientEnd.destroy()
      serverEnd.destroy()
      await fiber.dispose()
    })

    expect(connection).toBeInstanceOf(RemoteHelperClient)
    expect(await connection.ready).toEqual(hello)
    expect(connection.ptcLaunch).toEqual({ kind: 'embedded', executable: hello.executable })
    expect(await connection.request('ping', { ok: true }, z.object({ ok: z.boolean() }))).toEqual({ ok: true })
    await connection.dispose()
    expect(channelClose).toHaveBeenCalledOnce()
    expect(transportClose).toHaveBeenCalledOnce()
  })

  it('verifies helper artifact digest, launch kind, and bootstrap digest', () => {
    expect(() => { verifyHelperArtifact(hello, { transportKind: 'ssh', helperHash: hello.hash, kind: 'executable' }) }).not.toThrow()
    expect(() => { verifyHelperArtifact(hello, { transportKind: 'ssh', helperHash: 'b'.repeat(64), kind: 'executable' }) }).toThrow('helper digest')
    expect(() => { verifyHelperArtifact(hello, { transportKind: 'ssh', helperHash: hello.hash, kind: 'node-script' }) }).toThrow('launch kind')
    expect(() => { verifyHelperArtifact(hello, { transportKind: 'ssh', helperHash: hello.hash, kind: 'executable', bootstrapHash: 'c'.repeat(64) }) }).toThrow('bootstrap digest')
  })

  it('resets and expires HelperLease deterministically under fake timers', async () => {
    vi.useFakeTimers()
    try {
      const onExpire = vi.fn()
      const lease = new HelperLease(3000, onExpire)
      lease.touch()
      await vi.advanceTimersByTimeAsync(2000)
      expect(onExpire).not.toHaveBeenCalled()
      lease.touch(5000)
      await vi.advanceTimersByTimeAsync(4000)
      expect(onExpire).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1000)
      expect(onExpire).toHaveBeenCalledOnce()
      lease.stop()
      lease.touch(1000)
      await vi.advanceTimersByTimeAsync(2000)
      expect(onExpire).toHaveBeenCalledOnce()
    } finally {
      vi.useRealTimers()
    }
  })

  it('resolves provider connection configs explicitly and awaits late registrations', async () => {
    expect(resolveRemoteHelperProviderConfig()).toEqual({ connection: 'ssh' })
    expect(resolveRemoteHelperProviderConfig({ connection: ' env-a ' })).toEqual({ connection: 'env-a' })
    expect(() => resolveRemoteHelperProviderConfig({ connection: '   ' })).toThrow('non-empty')

    const ctx = new Context()
    const fiber = await ctx.plugin(RemoteHelperService)
    onTestFinished(async () => { await fiber.dispose() })

    expect(() => resolveRemoteHelperConnection(ctx, 'env-late')).toThrow('is not available')

    const fakeConnection: RemoteHelperConnection = {
      ready: Promise.resolve(hello),
      ptcLaunch: { kind: 'embedded', executable: hello.executable },
      request: vi.fn(),
      connectStream: vi.fn(async (): Promise<Socket> => { throw new Error('unused') }),
      dispose: vi.fn(async () => {}),
    }
    const waiting = awaitRemoteHelperConnection(ctx, 'env-late')
    const unregister = ctx.remoteHelper.registerConnection('env-late', fakeConnection)
    expect(await waiting).toBe(fakeConnection)
    expect(resolveRemoteHelperConnection(ctx, 'env-late')).toBe(fakeConnection)
    await unregister()

    class NamedService extends Service {
      readonly ready = Promise.resolve(hello)
      readonly ptcLaunch = { kind: 'embedded' as const, executable: hello.executable }
      constructor(c: Context) { super(c, 'customConn') }
      request = vi.fn()
      connectStream = vi.fn()
      dispose = vi.fn(async () => {})
    }
    const serviceFiber = await ctx.plugin(NamedService)
    onTestFinished(async () => { await serviceFiber.dispose() })
    const resolved = await awaitRemoteHelperConnection(ctx, 'customConn')
    expect(resolved.ptcLaunch).toEqual({ kind: 'embedded', executable: hello.executable })
    await resolved.dispose()
    expect((ctx.get('customConn') as NamedService).dispose).toHaveBeenCalledOnce()
  })

  it('rejects a Cordis service that is not a remote-helper connection both immediately and when loaded late', async () => {
    class NotAConnection extends Service {
      constructor(c: Context) { super(c, 'wrongKind') }
      request = vi.fn()
    }
    const ctx = new Context()
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    onTestFinished(() => { warn.mockRestore() })

    const lateWaiting = awaitRemoteHelperConnection(ctx, 'wrongKind')
    const fiber = await ctx.plugin(NotAConnection)
    onTestFinished(async () => { await fiber.dispose() })
    await expect(lateWaiting).rejects.toThrow('no connectStream() method')
    expect(() => resolveRemoteHelperConnection(ctx, 'wrongKind')).toThrow('Service "wrongKind" is not a remote-helper connection')
    await expect(awaitRemoteHelperConnection(ctx, 'wrongKind')).rejects.toThrow('no connectStream() method')
  })

  it('warns once naming a connection that is neither registered nor a service, then keeps waiting', async () => {
    const ctx = new Context()
    const service = await ctx.plugin(RemoteHelperService)
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    onTestFinished(async () => { warn.mockRestore(); await service.dispose() })
    let waiting: Promise<unknown> | undefined
    const waiter = await ctx.plugin({ inject: ['remoteHelper'], apply: (inner: Context) => {
      waiting = awaitRemoteHelperConnection(inner, 'sssh')
    } })
    const outcome = vi.fn()
    void waiting?.then(outcome, outcome)
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(warn).toHaveBeenCalledOnce()
    expect(String(warn.mock.calls[0]?.[0])).toContain('"sssh"')
    expect(outcome).not.toHaveBeenCalled()
    await waiter.dispose()
    await expect(waiting).rejects.toThrow('disposed while waiting')
  })

  it('suppresses the unresolved-connection warning across followConnection restarts when replacing a registered connection', async () => {
    const ctx = new Context()
    const service = await ctx.plugin(RemoteHelperService)
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    onTestFinished(async () => { warn.mockRestore(); await service.dispose() })

    const makeConnection = (): RemoteHelperConnection => ({
      ready: Promise.resolve(hello),
      ptcLaunch: { kind: 'embedded', executable: hello.executable },
      request: vi.fn(),
      connectStream: vi.fn(),
      dispose: vi.fn(async () => {}),
    })
    class Consumer extends Service {
      private readonly binding = new RemoteHelperProviderBinding({ connection: 'env-rebind' })
      constructor(c: Context) { super(c, 'testConsumer') }
      async [Service.init](): Promise<void> { await this.binding.bind(this.ctx) }
    }
    const unregisterFirst = ctx.remoteHelper.registerConnection('env-rebind', makeConnection())
    const consumer = await ctx.plugin(Consumer)
    onTestFinished(async () => { await consumer.dispose() })

    await unregisterFirst()
    await new Promise(resolve => setTimeout(resolve, 15))
    expect(warn).not.toHaveBeenCalled()

    const unregisterSecond = ctx.remoteHelper.registerConnection('env-rebind', makeConnection())
    onTestFinished(async () => { await unregisterSecond() })
    await vi.waitFor(() => { expect(ctx.get('testConsumer')).toBeDefined() })
    expect(warn).not.toHaveBeenCalled()
  })

  it('uses the transport label and typed protocol errors across SshRpcPeer and authenticateStream', async () => {
    const fake = (kind: string): HelperTransport => ({ kind, open: vi.fn(), close: vi.fn(async () => {}) })
    const config = {
      launch: { kind: 'executable' as const }, helperHash: hello.hash, workspace: '/workspace',
      requestTimeoutMs: 5000, maxFrameBytes: 64 * 1024, maxPending: 8, leaseMs: 30_000,
    }
    for (const [kind, label] of [['ssh', 'SSH'], ['vsock', 'vsock']] as const) {
      const client = new RemoteHelperClient(fake(kind), config)
      void client.ready.catch(() => {})
      expect(() => client.ptcLaunch).toThrow(`${label} helper is not ready`)
    }
    expect(() => { verifyHelperArtifact(hello, { transportKind: 'vsock', helperHash: 'b'.repeat(64), kind: 'executable' }) })
      .toThrow('vsock helper digest differs')

    // Corrupt stdout bytes over exec-stdio must report exec-stdio + unknown outcome + cause.
    const input = new PassThrough()
    const output = new PassThrough()
    output.resume()
    const peer = new SshRpcPeer(input, output, 1024, 4, undefined, 'exec-stdio')
    onTestFinished(() => { peer.close() })
    const closed = once(peer, 'closed')
    const inflight = peer.request('mutate', {}, z.null())
    input.write(Buffer.from([0, 0, 0, 5, ...Buffer.from('oops!')]))
    const [closedError] = await closed as [RemoteHelperTransportError]
    expect(closedError).toBeInstanceOf(RemoteHelperTransportError)
    expect(closedError.code).toBe('TRANSPORT_PROTOCOL_ERROR')
    expect(closedError.message).toContain('exec-stdio')
    expect(closedError.message).toContain('outcome and cleanup are unknown')
    expect(closedError.cause).toBeInstanceOf(SyntaxError)
    await expect(inflight).rejects.toBe(closedError)

    // authenticateStream must carry the transport label and RemoteHelperTransportError on timeout.
    const [rawClient, rawServer] = duplexPair()
    onTestFinished(() => { rawClient.destroy(); rawServer.destroy() })
    await expect(authenticateStream(rawClient as Socket, 'a'.repeat(64), 25, undefined, 'exec-stdio'))
      .rejects.toMatchObject({
        name: 'RemoteHelperTransportError',
        code: 'TRANSPORT_TIMEOUT',
        message: 'exec-stdio stream authentication timed out',
      })
  })

  it('owns connect() clients and connection listeners as effects of the calling context', async () => {
    const ctx = new Context()
    const service = await ctx.plugin(RemoteHelperService)
    onTestFinished(async () => { await service.dispose() })
    const listener = vi.fn()
    const owner = await ctx.plugin({ inject: ['remoteHelper'], apply: (inner: Context) => {
      inner.remoteHelper.onConnectionChange('watched', listener)
    } })
    const registration = ctx.remoteHelper.registerConnection('watched', {
      ready: Promise.resolve(hello), ptcLaunch: { kind: 'embedded', executable: hello.executable },
      request: vi.fn(), connectStream: vi.fn(), dispose: vi.fn(async () => {}),
    })
    expect(listener).toHaveBeenCalledTimes(1)
    await registration()
    expect(listener).toHaveBeenCalledTimes(2)
    await owner.dispose()
    const again = ctx.remoteHelper.registerConnection('watched', {
      ready: Promise.resolve(hello), ptcLaunch: { kind: 'embedded', executable: hello.executable },
      request: vi.fn(), connectStream: vi.fn(), dispose: vi.fn(async () => {}),
    })
    expect(listener).toHaveBeenCalledTimes(2)
    await again()
  })

  it('replaces a registered connection atomically and fires a single change notification', async () => {
    const ctx = new Context()
    const service = await ctx.plugin(RemoteHelperService)
    onTestFinished(async () => { await service.dispose() })
    const changes: (RemoteHelperConnection | undefined)[] = []
    ctx.remoteHelper.onConnectionChange('ssh-env', () => {
      changes.push(ctx.remoteHelper.getConnection('ssh-env'))
    })
    const makeConn = (tag: string): RemoteHelperConnection => ({
      ready: Promise.resolve({ ...hello, executable: `/opt/${tag}` }),
      ptcLaunch: { kind: 'embedded', executable: `/opt/${tag}` },
      request: vi.fn(),
      connectStream: vi.fn(),
      dispose: vi.fn(async () => {}),
    })
    const first = makeConn('first')
    const second = makeConn('second')
    const disposeFirst = ctx.remoteHelper.registerConnection('ssh-env', first)
    const disposeReplaced = ctx.remoteHelper.replaceConnection('ssh-env', second)
    expect(ctx.remoteHelper.getConnection('ssh-env')).toBe(second)
    expect(changes).toEqual([first, second])
    // The replaced registration no longer owns the name.
    await disposeFirst()
    expect(ctx.remoteHelper.getConnection('ssh-env')).toBe(second)
    expect(changes).toEqual([first, second])
    await disposeReplaced()
    expect(ctx.remoteHelper.getConnection('ssh-env')).toBeUndefined()
    expect(changes).toEqual([first, second, undefined])
  })

  it('invokes RemoteHelperClient.onClose on unexpected drop but not on explicit dispose', async () => {
    const [clientEnd, serverEnd] = duplexPair()
    const closeListeners = new Set<(error: Error) => void>()
    const transport: HelperTransport = {
      kind: 'memory',
      open: async (): Promise<HelperChannel> => ({
        input: clientEnd,
        output: clientEnd,
        openStream: async () => { throw new Error('unused') },
        onClose: (listener) => {
          closeListeners.add(listener)
          return () => { closeListeners.delete(listener) }
        },
        close: async () => { clientEnd.destroy(); serverEnd.destroy() },
      }),
      close: async () => {},
    }
    const helperPeer = new SshRpcPeer(serverEnd, serverEnd, 64 * 1024, 8, async (method) => {
      if (method === 'hello') return hello
      if (method === 'close') return null
      return null
    })
    const client = new RemoteHelperClient(transport, {
      launch: { kind: 'executable' },
      workspace: '/workspace',
      helperHash: hello.hash,
      requestTimeoutMs: 1000,
      maxFrameBytes: 64 * 1024,
      maxPending: 8,
      leaseMs: 30_000,
    })
    onTestFinished(async () => {
      helperPeer.close()
      await client.dispose()
      clientEnd.destroy()
      serverEnd.destroy()
    })
    await client.ready
    const seen: Error[] = []
    client.onClose((error) => { seen.push(error) })
    const drop = new Error('network reset')
    for (const listener of closeListeners) listener(drop)
    expect(seen).toEqual([drop])
  })
})
