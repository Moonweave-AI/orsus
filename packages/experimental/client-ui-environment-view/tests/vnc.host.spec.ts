/** The VNC opener reaches a loopback server through a relay process and releases process and lease exactly once. */
import { createServer, type Server, type Socket } from 'node:net'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { PassThrough, Duplex } from 'node:stream'
import { systemClock } from '@moonweaveai/orsus-util-time'
import { answeringVncOpener, portVncOpener, relayVncOpener, type VncRoute } from '../src/vnc.ts'
import type { SubprocessRuntime } from '@moonweaveai/orsus-subprocess'
import { eid, fakeOf } from './support/helpers.ts'
import { relayWorld, type RelayWorld } from './support/relay-world.ts'

describe('relayVncOpener', () => {
  let server: Server
  let connections: Socket[]
  let world: RelayWorld

  beforeEach(async () => {
    connections = []
    server = createServer((socket) => {
      socket.on('error', () => {})
      connections.push(socket)
      socket.write('RFB 003.008\n')
      socket.on('data', data => socket.write(data))
    })
    await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
    world = relayWorld(tmpdir(), (server.address() as AddressInfo).port)
  })
  afterEach(async () => {
    for (const socket of connections) socket.destroy()
    await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
  })

  const open = (): ReturnType<ReturnType<typeof relayVncOpener>> =>
    relayVncOpener(() => Promise.resolve(world.world), { relayCommand: 'node', port: 5900, graceMs: 1000 })(eid('env-a'), '/work', new AbortController().signal)

  it('carries bytes both ways and releases the process and the lease once', async () => {
    const channel = await open()
    channel.socket.on('error', () => {})
    const received = await new Promise<string>((resolve) => { channel.socket.once('data', (data: Buffer) => { resolve(data.toString('utf8')) }) })
    expect(received).toBe('RFB 003.008\n')
    const echoed = new Promise<string>((resolve) => { channel.socket.once('data', (data: Buffer) => { resolve(data.toString('utf8')) }) })
    channel.socket.write('ping')
    expect(await echoed).toBe('ping')
    await Promise.all([channel.close(), channel.close()])
    expect(world.closed).toBe(1)
    expect(world.relays).toBe(1)
  })

  it('releases the lease when the world cannot start a relay', async () => {
    const failing = relayVncOpener(
      () => Promise.resolve({
        ...world.world,
        subprocess: fakeOf<SubprocessRuntime>({ spawn: () => { throw new Error('no process') } }),
      }),
      { relayCommand: 'node', port: 5900, graceMs: 1000 },
    )
    await expect(failing(eid('env-a'), '/work', new AbortController().signal)).rejects.toThrow('no process')
    expect(world.closed).toBe(1)
  })
})

describe('answeringVncOpener', () => {
  const waits = { clock: systemClock, fallbackMs: 20, retryMs: 5, answerTimeoutMs: 500 }
  const open = (routes: readonly VncRoute[]) => answeringVncOpener(routes, waits)(eid('env-a'), '/work', new AbortController().signal)

  /** A route whose stream says `greeting`, ends at once, or stays silent. */
  function route(behaviour: 'greets' | 'ends' | 'silent', closed: { count: number }): VncRoute {
    return () => {
      const socket = new PassThrough()
      if (behaviour === 'greets') socket.write('RFB 003.008\n')
      if (behaviour === 'ends') socket.end()
      return Promise.resolve({ socket, close: () => { closed.count += 1; return Promise.resolve() } })
    }
  }

  it('asks again while the server is still starting and hands over its greeting', async () => {
    const closed = { count: 0 }
    let asked = 0
    const channel = await open([(id, workspace, signal) => route(++asked < 3 ? 'ends' : 'greets', closed)(id, workspace, signal)])
    expect(channel.greeting?.toString()).toBe('RFB 003.008\n')
    expect(asked).toBe(3)
    expect(closed.count).toBe(2)
  })

  it('tries the next route beside a silent one and closes the silent one', async () => {
    const silent = { count: 0 }
    const second = { count: 0 }
    const channel = await open([route('silent', silent), route('greets', second)])
    expect(channel.greeting?.toString()).toBe('RFB 003.008\n')
    await expect.poll(() => silent.count).toBe(1)
    expect(second.count).toBe(0)
  })

  it('uses the next route where the first does not exist, and reports a server that never answers', async () => {
    const closed = { count: 0 }
    const absent = portVncOpener(() => Promise.resolve(undefined), 5900)
    await expect(open([absent, route('greets', closed)])).resolves.toMatchObject({ greeting: Buffer.from('RFB 003.008\n') })
    await expect(answeringVncOpener([route('silent', closed)], { ...waits, answerTimeoutMs: 40 })(eid('env-a'), '/work', new AbortController().signal))
      .rejects.toMatchObject({ code: 'VIEW_SCREEN_SILENT' })
  })

  it('reports a route that cannot open at all without repeating it', async () => {
    let asked = 0
    await expect(open([() => { asked += 1; return Promise.reject(new Error('no lease')) }])).rejects.toThrow('no lease')
    expect(asked).toBe(1)
  })

  it('takes the provider port stream as a channel and destroys it on close', async () => {
    const socket = new Duplex({ read() {}, write(_chunk, _encoding, callback) { callback() } })
    const channel = await portVncOpener(() => Promise.resolve(socket), 5900)(eid('env-a'), '/work', new AbortController().signal)
    await channel?.close()
    expect(socket.destroyed).toBe(true)
  })
})
