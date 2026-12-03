/** Input validation, path/permission security, lifecycle races, and teardown deadlines for exec-stdio and vsock transports. */
import { once } from 'node:events'
import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { createConnection, createServer, type Server, type Socket } from 'node:net'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import * as remoteHelperExports from '../src/index.ts'
import {
  ExecStdioTransport,
  RemoteHelperTransportError,
  VsockTransport,
  hybridVsockDialer,
  resolveExecStdioTransportConfig,
  resolveVsockTransportConfig,
  type ExecSession,
  type VsockDialer,
} from '../src/index.ts'
import { hostSocketPath } from '../src/transports/exec-stdio.ts'
import { vsockPortFromEndpointPath } from '../src/transports/vsock.ts'

const capability = '0'.repeat(64)

async function tempDirectory(): Promise<string> {
  const directory = await mkdtemp('/tmp/dsh-bound-')
  onTestFinished(async () => { await rm(directory, { recursive: true, force: true }) })
  return directory
}

function listen(path: string, onConnection: (socket: Socket) => void): Promise<Server> {
  const sockets = new Set<Socket>()
  const server = createServer((socket) => {
    sockets.add(socket)
    socket.once('close', () => { sockets.delete(socket) })
    onConnection(socket)
  })
  onTestFinished(async () => {
    for (const socket of sockets) socket.destroy()
    await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
  })
  return new Promise((resolve) => { server.listen(path, () => { resolve(server) }) })
}

function idleSession(): { session: ExecSession; ended: () => boolean } {
  const exited = Promise.withResolvers<undefined>()
  let ended = false
  return {
    session: {
      input: new PassThrough(), output: new PassThrough(), exited: exited.promise,
      terminate: async () => { ended = true; exited.resolve(undefined) },
    },
    ended: () => ended,
  }
}

describe.skipIf(process.platform === 'win32')('exec-stdio boundaries', () => {
  it('keeps internal path-parsing helpers off the package root entry', () => {
    expect('hostSocketPath' in remoteHelperExports).toBe(false)
    expect('vsockPortFromEndpointPath' in remoteHelperExports).toBe(false)
  })

  it('resolves explicit defaults and rejects invalid settings at load', () => {
    const openExec = async (): Promise<ExecSession> => idleSession().session
    expect(resolveExecStdioTransportConfig({ openExec, socketDirectory: '/srv/sockets/', requestTimeoutMs: 1000 }))
      .toMatchObject({ socketDirectory: '/srv/sockets', guestSocketDirectory: '/run/cantilune-helper' })
    expect(resolveExecStdioTransportConfig({ openExec, socketDirectory: '/s', guestSocketDirectory: '/mnt/h/', requestTimeoutMs: 1 }).guestSocketDirectory).toBe('/mnt/h')
    expect(() => resolveExecStdioTransportConfig({ openExec, socketDirectory: 'relative', requestTimeoutMs: 1000 })).toThrow('absolute host path')
    expect(() => resolveExecStdioTransportConfig({ openExec, socketDirectory: '/', requestTimeoutMs: 1000 })).toThrow('other than "/"')
    expect(() => resolveExecStdioTransportConfig({ openExec, socketDirectory: '/srv/bad\0dir', requestTimeoutMs: 1000 })).toThrow('absolute host path')
    expect(() => resolveExecStdioTransportConfig({ openExec, socketDirectory: '/s', guestSocketDirectory: '/', requestTimeoutMs: 1000 })).toThrow('guestSocketDirectory')
    expect(() => resolveExecStdioTransportConfig({ openExec, socketDirectory: '/s', requestTimeoutMs: 0 })).toThrow('requestTimeoutMs')
  })

  it('maps guest socket paths and refuses anything outside the shared directory', () => {
    const spec = resolveExecStdioTransportConfig({ openExec: async () => idleSession().session, socketDirectory: '/host/dir', requestTimeoutMs: 1000 })
    expect(hostSocketPath(spec, '/run/cantilune-helper/a/s1')).toBe('/host/dir/a/s1')
    for (const bad of ['/run/cantilune-helper', '/run/other/s1', '/run/cantilune-helper/../etc/s1', '/run/cantilune-helper//s1', '/run/cantilune-helper/./s1', '/run/cantilune-helper/s\0']) {
      expect(() => hostSocketPath(spec, bad)).toThrow('stream path')
    }
  })

  it('refuses symlinks, non-sockets, and group/world-writable directories without leaking Host paths', async () => {
    const directory = await tempDirectory()
    const elsewhere = await tempDirectory()
    await listen(join(elsewhere, 's'), () => {})
    await symlink(elsewhere, join(directory, 'link'))
    await writeFile(join(directory, 'file'), 'x')
    const wideSubdir = join(directory, 'wide')
    await mkdir(wideSubdir, { mode: 0o700 })
    await listen(join(wideSubdir, 's'), () => {})
    await chmod(wideSubdir, 0o775)

    const { session } = idleSession()
    const transport = new ExecStdioTransport(resolveExecStdioTransportConfig({
      openExec: async () => session, socketDirectory: directory, requestTimeoutMs: 1000,
    }))
    onTestFinished(async () => { await transport.close() })
    const channel = await transport.open()
    await expect(channel.openStream({ path: '/run/cantilune-helper/link/s', capability })).rejects.toThrow('outside the shared socket directory')
    await expect(channel.openStream({ path: '/run/cantilune-helper/file', capability })).rejects.toThrow('not a Unix socket')
    await expect(channel.openStream({ path: '/run/cantilune-helper/wide/s', capability })).rejects.toThrow('group- or world-writable')

    const missingError = await channel.openStream({ path: '/run/cantilune-helper/missing', capability }).catch((error: unknown) => error)
    expect(missingError).toBeInstanceOf(RemoteHelperTransportError)
    expect((missingError as Error).message).not.toContain(directory)
    expect((missingError as Error).message).toContain('/run/cantilune-helper/missing')

    await chmod(directory, 0o777)
    onTestFinished(async () => { await chmod(directory, 0o700).catch(() => {}) })
    await expect(channel.openStream({ path: '/run/cantilune-helper/wide/s', capability })).rejects.toThrow('group- or world-writable')
  })

  it('opens one channel per instance, rejects pre-closed or pre-aborted open, and keeps close quiescent during in-flight open', async () => {
    const directory = await tempDirectory()
    const first = idleSession()
    const transport = new ExecStdioTransport(resolveExecStdioTransportConfig({
      openExec: async () => first.session, socketDirectory: directory, requestTimeoutMs: 1000,
    }))
    await transport.open()
    await expect(transport.open()).rejects.toThrow('one channel per instance')
    await transport.close()
    expect(first.ended()).toBe(true)

    const openSpy = vi.fn(async () => idleSession().session)
    const preClosed = new ExecStdioTransport(resolveExecStdioTransportConfig({
      openExec: openSpy, socketDirectory: directory, requestTimeoutMs: 1000,
    }))
    await preClosed.close()
    await expect(preClosed.open()).rejects.toThrow('closed')
    expect(openSpy).not.toHaveBeenCalled()

    const preAborted = new ExecStdioTransport(resolveExecStdioTransportConfig({
      openExec: openSpy, socketDirectory: directory, requestTimeoutMs: 1000,
    }))
    await expect(preAborted.open(AbortSignal.abort(new Error('already cancelled')))).rejects.toThrow('already cancelled')
    expect(openSpy).not.toHaveBeenCalled()

    // Close during in-flight openExec must wait for openExec AND session.terminate() to settle.
    const releaseExec = Promise.withResolvers<undefined>()
    const releaseTerminate = Promise.withResolvers<undefined>()
    const exited = Promise.withResolvers<undefined>()
    let terminated = false
    const inFlight = new ExecStdioTransport(resolveExecStdioTransportConfig({
      openExec: async () => {
        await releaseExec.promise
        return {
          input: new PassThrough(),
          output: new PassThrough(),
          exited: exited.promise,
          terminate: async () => {
            await releaseTerminate.promise
            terminated = true
            exited.resolve(undefined)
          },
        }
      },
      socketDirectory: directory,
      requestTimeoutMs: 1000,
    }))
    const opening = inFlight.open()
    void opening.catch(() => {})
    let closeDone = false
    const closing = inFlight.close().then(() => { closeDone = true })
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(closeDone).toBe(false)
    releaseExec.resolve(undefined)
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(closeDone).toBe(false)
    releaseTerminate.resolve(undefined)
    await closing
    expect(terminated).toBe(true)
    await expect(opening).rejects.toThrow('closed before startup')
  })

  it('bounds aborted open rollback by requestTimeoutMs and detaches open signal after open settles', async () => {
    const directory = await tempDirectory()
    const stuckController = new AbortController()
    const stuckSession: ExecSession = {
      input: new PassThrough(), output: new PassThrough(), exited: new Promise(() => {}),
      terminate: () => new Promise(() => {}),
    }
    const boundedAbort = new ExecStdioTransport(resolveExecStdioTransportConfig({
      openExec: async () => {
        stuckController.abort(new Error('cancelled during exec'))
        return stuckSession
      },
      socketDirectory: directory, requestTimeoutMs: 50,
    }))
    await expect(boundedAbort.open(stuckController.signal)).rejects.toThrow('did not end before the deadline')

    // Post-open abort of the open() signal must not break openStream() or close the channel.
    await listen(join(directory, 'live'), () => {})
    const openSignalController = new AbortController()
    const { session } = idleSession()
    const live = new ExecStdioTransport(resolveExecStdioTransportConfig({
      openExec: async () => session, socketDirectory: directory, requestTimeoutMs: 1000,
    }))
    onTestFinished(async () => { await live.close() })
    const channel = await live.open(openSignalController.signal)
    openSignalController.abort(new Error('open timeout fired late'))
    const socket = await channel.openStream({ path: '/run/cantilune-helper/live', capability })
    expect(socket.destroyed).toBe(false)
    socket.destroy()
  })

  it('routes session.exited rejections to onClose and isolates throwing close listeners', async () => {
    const directory = await tempDirectory()
    const exited = Promise.withResolvers<undefined>()
    const session: ExecSession = {
      input: new PassThrough(), output: new PassThrough(), exited: exited.promise,
      terminate: async () => {},
    }
    const transport = new ExecStdioTransport(resolveExecStdioTransportConfig({
      openExec: async () => session, socketDirectory: directory, requestTimeoutMs: 1000,
    }))
    onTestFinished(async () => { await transport.close() })
    const channel = await transport.open()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    onTestFinished(() => { warn.mockRestore() })
    const secondObserved = Promise.withResolvers<Error>()
    channel.onClose(() => { throw new Error('first listener exploded') })
    channel.onClose((error) => { secondObserved.resolve(error) })
    const rootCause = new Error('docker exec stream crashed')
    exited.reject(rootCause)
    const reported = await secondObserved.promise
    expect(reported).toBeInstanceOf(RemoteHelperTransportError)
    expect(reported.message).toContain('unknown')
    expect(reported.cause).toBe(rootCause)
    expect(warn).toHaveBeenCalledOnce()
  })

  it('fails visibly when the exec session does not end before the deadline', async () => {
    const directory = await tempDirectory()
    const stuck: ExecSession = {
      input: new PassThrough(), output: new PassThrough(), exited: new Promise(() => {}),
      terminate: () => new Promise(() => {}),
    }
    const transport = new ExecStdioTransport(resolveExecStdioTransportConfig({
      openExec: async () => stuck, socketDirectory: directory, requestTimeoutMs: 50,
    }))
    await transport.open()
    await expect(transport.close()).rejects.toThrow('did not end before the deadline')
  })
})

describe.skipIf(process.platform === 'win32')('vsock boundaries', () => {
  it('validates ports, deadlines, socketPath, and stream path ports at load', () => {
    const dialer: VsockDialer = { dial: async () => { throw new Error('unused') } }
    expect(resolveVsockTransportConfig({ dialer, adminPort: 1024, requestTimeoutMs: 1000 }).adminPort).toBe(1024)
    expect(() => resolveVsockTransportConfig({ dialer, adminPort: 0, requestTimeoutMs: 1000 })).toThrow('adminPort')
    expect(() => resolveVsockTransportConfig({ dialer, adminPort: 2 ** 32, requestTimeoutMs: 1000 })).toThrow('adminPort')
    expect(() => resolveVsockTransportConfig({ dialer, adminPort: 5, requestTimeoutMs: 1.5 })).toThrow('requestTimeoutMs')
    expect(vsockPortFromEndpointPath('/run/h/vsock-4294967295')).toBe(4_294_967_295)
    for (const bad of ['/run/h/vsock-0', '/run/h/vsock-01', '/run/h/vsock-4294967296', '/run/h/sock-5', '/run/h/vsock-5/x']) {
      expect(() => vsockPortFromEndpointPath(bad)).toThrow()
    }
    for (const badPath of ['', 'relative/sock', '/', '/tmp/bad\0sock']) {
      expect(() => hybridVsockDialer(badPath, 1000)).toThrow('socketPath')
    }
  })

  it('refuses the administrative port as a stream port, routes admin errors to onClose, and opens one channel', async () => {
    const directory = await tempDirectory()
    const dialed: number[] = []
    let adminSocket: Socket | undefined
    await listen(join(directory, 'sock'), () => {})
    const dialer: VsockDialer = {
      dial: async (port) => {
        dialed.push(port)
        const socket = createConnection({ path: join(directory, 'sock') })
        await once(socket, 'connect')
        if (port === 77) adminSocket = socket
        return socket
      },
    }
    const transport = new VsockTransport(resolveVsockTransportConfig({ dialer, adminPort: 77, requestTimeoutMs: 1000 }))
    onTestFinished(async () => { await transport.close() })
    const channel = await transport.open()
    await expect(channel.openStream({ path: '/run/h/vsock-77', capability })).rejects.toThrow('administrative port')
    await expect(transport.open()).rejects.toThrow('one channel per instance')
    expect(dialed).toEqual([77])

    // Emitting 'error' on admin without SshRpcPeer must route to onClose once and not crash Node.
    const losses: Error[] = []
    channel.onClose((error) => { losses.push(error) })
    adminSocket!.emit('error', new Error('admin reset'))
    await once(adminSocket!, 'close')
    expect(losses).toHaveLength(1)
    expect(losses[0]).toBeInstanceOf(RemoteHelperTransportError)
    expect(losses[0]?.message).toContain('unknown')
  })

  it('bounds VsockTransport.close() by requestTimeoutMs when admin or a data socket never emits close', async () => {
    const directory = await tempDirectory()
    await listen(join(directory, 'sock'), () => {})
    const makeWedgedSocket = async (): Promise<Socket> => {
      const socket = createConnection({ path: join(directory, 'sock') })
      await once(socket, 'connect')
      const originalDestroy = socket.destroy.bind(socket)
      onTestFinished(() => { originalDestroy() })
      socket.destroy = () => socket
      return socket
    }

    const stuckAdmin = new VsockTransport(resolveVsockTransportConfig({
      dialer: { dial: () => makeWedgedSocket() }, adminPort: 77, requestTimeoutMs: 50,
    }))
    await stuckAdmin.open()
    await expect(stuckAdmin.close()).rejects.toThrow('did not close before the deadline')

    const stuckData = new VsockTransport(resolveVsockTransportConfig({
      dialer: {
        dial: async (port) => {
          if (port === 77) {
            const socket = createConnection({ path: join(directory, 'sock') })
            await once(socket, 'connect')
            return socket
          }
          return makeWedgedSocket()
        },
      },
      adminPort: 77,
      requestTimeoutMs: 50,
    }))
    const channel = await stuckData.open()
    await channel.openStream({ path: '/run/h/vsock-88', capability })
    await expect(stuckData.close()).rejects.toThrow('did not reach quiescence before the deadline')
  })

  it('keeps close quiescent during in-flight vsock open and detaches open signal after open settles', async () => {
    const directory = await tempDirectory()
    await listen(join(directory, 'sock'), () => {})
    const releaseDial = Promise.withResolvers<undefined>()
    let dialedSocket: Socket | undefined
    const inFlight = new VsockTransport(resolveVsockTransportConfig({
      dialer: {
        dial: async () => {
          await releaseDial.promise
          const socket = createConnection({ path: join(directory, 'sock') })
          await once(socket, 'connect')
          dialedSocket = socket
          return socket
        },
      },
      adminPort: 77,
      requestTimeoutMs: 1000,
    }))
    const opening = inFlight.open()
    void opening.catch(() => {})
    let closeDone = false
    const closing = inFlight.close().then(() => { closeDone = true })
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(closeDone).toBe(false)
    releaseDial.resolve(undefined)
    await closing
    expect(dialedSocket?.closed).toBe(true)
    await expect(opening).rejects.toThrow('closed before startup')

    // Post-open abort of open(signal) must not disrupt subsequent dialStream() calls.
    const openController = new AbortController()
    const live = new VsockTransport(resolveVsockTransportConfig({
      dialer: {
        dial: async () => {
          const socket = createConnection({ path: join(directory, 'sock') })
          await once(socket, 'connect')
          return socket
        },
      },
      adminPort: 77,
      requestTimeoutMs: 1000,
    }))
    onTestFinished(async () => { await live.close() })
    const channel = await live.open(openController.signal)
    openController.abort(new Error('late open timeout'))
    const data = await channel.openStream({ path: '/run/h/vsock-88', capability })
    expect(data.destroyed).toBe(false)
    data.destroy()
  })

  it('performs the hybrid CONNECT handshake and keeps bytes that follow the reply', async () => {
    const directory = await tempDirectory()
    const requests: string[] = []
    await listen(join(directory, 'hybrid'), (socket) => {
      socket.once('data', (chunk) => {
        requests.push(String(chunk))
        socket.write('OK 12')
        setTimeout(() => { socket.write('\nhello') }, 10)
      })
    })
    const socket = await hybridVsockDialer(join(directory, 'hybrid'), 1000).dial(4000, new AbortController().signal)
    socket.resume()
    expect(String((await once(socket, 'data'))[0])).toBe('hello')
    expect(requests).toEqual(['CONNECT 4000\n'])
    socket.destroy()
  })

  it('rejects refused, silent, oversized (including single-chunk), invalid-port, pre-aborted, symlinked, and writable hybrid sockets without leaking Host paths', async () => {
    const directory = await tempDirectory()
    const replies = ['NO\n', undefined, 'x'.repeat(100), `OK ${'9'.repeat(100)}\n`]
    let index = 0
    await listen(join(directory, 'hybrid'), (socket) => {
      socket.on('error', () => {})
      socket.once('data', () => {
        const reply = replies[index++]
        if (reply !== undefined) socket.write(reply)
      })
    })
    const dialer = hybridVsockDialer(join(directory, 'hybrid'), 200)
    await expect(dialer.dial(1, new AbortController().signal)).rejects.toThrow('refused')
    await expect(dialer.dial(1, new AbortController().signal)).rejects.toThrow('timed out')
    await expect(dialer.dial(1, new AbortController().signal)).rejects.toThrow('too long')
    await expect(dialer.dial(1, new AbortController().signal)).rejects.toThrow('too long')
    await expect(dialer.dial(0, new AbortController().signal)).rejects.toThrow('vsock port')
    await expect(dialer.dial(1, AbortSignal.abort(new Error('pre-aborted')))).rejects.toThrow('pre-aborted')
    expect(() => hybridVsockDialer('/x', 0)).toThrow('handshakeMs')

    // Symlinked socket path must be rejected (lstat isSocket() is false).
    const linkPath = join(directory, 'hybrid-link')
    await symlink(join(directory, 'hybrid'), linkPath)
    await expect(hybridVsockDialer(linkPath, 200).dial(1, new AbortController().signal)).rejects.toThrow('not a Unix socket')

    // Missing socket must not leak Host path in error.message.
    const missingErr = await hybridVsockDialer(join(directory, 'missing'), 200)
      .dial(1, new AbortController().signal)
      .catch((error: unknown) => error)
    expect(missingErr).toBeInstanceOf(RemoteHelperTransportError)
    expect((missingErr as Error).message).not.toContain(directory)

    // Group/world-writable parent directory must be rejected.
    await chmod(directory, 0o777)
    onTestFinished(async () => { await chmod(directory, 0o700).catch(() => {}) })
    await expect(dialer.dial(1, new AbortController().signal)).rejects.toThrow('group- or world-writable')
  })
})
