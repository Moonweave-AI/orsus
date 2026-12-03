/** Input validation, path mapping and teardown deadlines specific to the exec-stdio and vsock transports. */
import { once } from 'node:events'
import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { createConnection, createServer, type Server, type Socket } from 'node:net'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { describe, expect, it, onTestFinished } from 'vitest'
import {
  ExecStdioTransport, VsockTransport, hostSocketPath, hybridVsockDialer, resolveExecStdioTransportConfig,
  resolveVsockTransportConfig, vsockPortFromEndpointPath, type ExecSession, type VsockDialer,
} from '../src/index.ts'

const capability = '0'.repeat(64)

async function tempDirectory(): Promise<string> {
  const directory = await mkdtemp('/tmp/dsh-bound-')
  onTestFinished(async () => { await rm(directory, { recursive: true, force: true }) })
  return directory
}

function listen(path: string, onConnection: (socket: Socket) => void): Promise<Server> {
  const server = createServer(onConnection)
  onTestFinished(async () => { await new Promise<void>((resolve) => { server.close(() => { resolve() }) }) })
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
  it('resolves explicit defaults and rejects invalid settings', () => {
    const openExec = async (): Promise<ExecSession> => idleSession().session
    expect(resolveExecStdioTransportConfig({ openExec, socketDirectory: '/srv/sockets/', requestTimeoutMs: 1000 }))
      .toMatchObject({ socketDirectory: '/srv/sockets', guestSocketDirectory: '/run/cantilune-helper' })
    expect(resolveExecStdioTransportConfig({ openExec, socketDirectory: '/s', guestSocketDirectory: '/mnt/h/', requestTimeoutMs: 1 }).guestSocketDirectory).toBe('/mnt/h')
    expect(() => resolveExecStdioTransportConfig({ openExec, socketDirectory: 'relative', requestTimeoutMs: 1000 })).toThrow('absolute host path')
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

  it('refuses stream paths that resolve outside the directory or are not sockets', async () => {
    const directory = await tempDirectory()
    const elsewhere = await tempDirectory()
    await listen(join(elsewhere, 's'), () => {})
    await symlink(elsewhere, join(directory, 'link'))
    await writeFile(join(directory, 'file'), 'x')
    const { session } = idleSession()
    const transport = new ExecStdioTransport(resolveExecStdioTransportConfig({
      openExec: async () => session, socketDirectory: directory, requestTimeoutMs: 1000,
    }))
    onTestFinished(async () => { await transport.close() })
    const channel = await transport.open()
    await expect(channel.openStream({ path: '/run/cantilune-helper/link/s', capability })).rejects.toThrow('outside the shared socket directory')
    await expect(channel.openStream({ path: '/run/cantilune-helper/file', capability })).rejects.toThrow('not a Unix socket')
    await expect(channel.openStream({ path: '/run/cantilune-helper/missing', capability })).rejects.toThrow()
  })

  it('opens one channel per instance and terminates a session opened after cancellation', async () => {
    const directory = await tempDirectory()
    const first = idleSession()
    const transport = new ExecStdioTransport(resolveExecStdioTransportConfig({
      openExec: async () => first.session, socketDirectory: directory, requestTimeoutMs: 1000,
    }))
    await transport.open()
    await expect(transport.open()).rejects.toThrow('one channel per instance')
    await transport.close()
    expect(first.ended()).toBe(true)

    const late = idleSession()
    const controller = new AbortController()
    const cancelled = new ExecStdioTransport(resolveExecStdioTransportConfig({
      openExec: async () => { controller.abort(new Error('cancelled during exec')); return late.session },
      socketDirectory: directory, requestTimeoutMs: 1000,
    }))
    await expect(cancelled.open(controller.signal)).rejects.toThrow('closed before startup')
    expect(late.ended()).toBe(true)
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
  it('validates ports, deadlines and stream path ports', () => {
    const dialer: VsockDialer = { dial: async () => { throw new Error('unused') } }
    expect(resolveVsockTransportConfig({ dialer, adminPort: 1024, requestTimeoutMs: 1000 }).adminPort).toBe(1024)
    expect(() => resolveVsockTransportConfig({ dialer, adminPort: 0, requestTimeoutMs: 1000 })).toThrow('adminPort')
    expect(() => resolveVsockTransportConfig({ dialer, adminPort: 2 ** 32, requestTimeoutMs: 1000 })).toThrow('adminPort')
    expect(() => resolveVsockTransportConfig({ dialer, adminPort: 5, requestTimeoutMs: 1.5 })).toThrow('requestTimeoutMs')
    expect(vsockPortFromEndpointPath('/run/h/vsock-4294967295')).toBe(4_294_967_295)
    for (const bad of ['/run/h/vsock-0', '/run/h/vsock-01', '/run/h/vsock-4294967296', '/run/h/sock-5', '/run/h/vsock-5/x']) {
      expect(() => vsockPortFromEndpointPath(bad)).toThrow()
    }
  })

  it('refuses the administrative port as a stream port and opens one channel', async () => {
    const directory = await tempDirectory()
    const dialed: number[] = []
    await listen(join(directory, 'sock'), () => {})
    const dialer: VsockDialer = {
      dial: async (port) => {
        dialed.push(port)
        const socket = createConnection({ path: join(directory, 'sock') })
        await once(socket, 'connect')
        return socket
      },
    }
    const transport = new VsockTransport(resolveVsockTransportConfig({ dialer, adminPort: 77, requestTimeoutMs: 1000 }))
    onTestFinished(async () => { await transport.close() })
    const channel = await transport.open()
    await expect(channel.openStream({ path: '/run/h/vsock-77', capability })).rejects.toThrow('administrative port')
    await expect(transport.open()).rejects.toThrow('one channel per instance')
    expect(dialed).toEqual([77])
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

  it('rejects a refused, silent or oversized hybrid handshake', async () => {
    const directory = await tempDirectory()
    const replies = ['NO\n', undefined, 'x'.repeat(100)]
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
    await expect(dialer.dial(1, new AbortController().signal)).rejects.toThrow()
    await expect(dialer.dial(1, new AbortController().signal)).rejects.toThrow('too long')
    expect(() => hybridVsockDialer('/x', 0)).toThrow('handshakeMs')
  })
})
