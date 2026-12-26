/** The real in-image relay (`egress-relay.mjs --tunnel`) against the Host tunnel, over a child process's stdio. */
import { spawn, type ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createSocket } from 'node:dgram'
import { once } from 'node:events'
import { connect as connectTcp, createServer, type Socket } from 'node:net'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ExecSession } from '@moonweaveai/orsus-remote-helper'
import { EgressTunnel, encodeFrame, FRAME, FRAME_HEADER_BYTES, FRAME_MAX_PAYLOAD_BYTES } from '../src/index.ts'
import * as relayModule from '../../environment-images/images/env-core/egress-relay.mjs'
import { connectTo, startService, type Service } from './support/tunnel-rig.ts'

const RELAY = fileURLToPath(new URL('../../environment-images/images/env-core/egress-relay.mjs', import.meta.url))
const PROXY = '/run/orsus-egress/p.sock'
const DNS = '/run/orsus-egress/d.sock'
const WINDOW = FRAME_MAX_PAYLOAD_BYTES

const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.()
})

async function freePort(): Promise<number> {
  const server = createServer()
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  const address = server.address()
  const port = typeof address === 'object' && address !== null ? address.port : 0
  await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
  return port
}

interface Relay {
  readonly child: ChildProcess
  readonly session: ExecSession
  readonly stderr: () => string
  readonly exit: Promise<number | null>
}

function spawnRelay(args: readonly string[]): Relay {
  const child = spawn(process.execPath, [RELAY, ...args], { stdio: ['pipe', 'pipe', 'pipe'] })
  let stderr = ''
  child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString() })
  const exit = new Promise<number | null>((resolve) => { child.once('close', (code) => { resolve(code) }) })
  const session: ExecSession = {
    input: child.stdout,
    output: child.stdin,
    exited: exit.then(() => undefined),
    terminate: async () => {
      child.stdin.end()
      child.kill()
      await exit
    },
  }
  cleanups.push(() => session.terminate())
  return { child, session, stderr: () => stderr, exit }
}

interface Rig {
  readonly relay: Relay
  readonly tunnel: EgressTunnel
  readonly proxyPort: number
  readonly dnsPort: number
}

/** Start the relay and a Host tunnel whose route 0 reaches `proxy` and route 1 reaches `dns`. */
async function rig(proxy: Service | undefined, dns: Service | undefined, limits: { maxStreams?: number } = {}): Promise<Rig> {
  const proxyPort = await freePort()
  const dnsPort = await freePort()
  const relay = spawnRelay(['--tunnel', `--max-streams=${limits.maxStreams ?? 8}`, `--window=${WINDOW}`, `tcp:${proxyPort}=${PROXY}`, `dns:${dnsPort}=${DNS}`])
  const targets = [proxy?.path, dns?.path]
  const tunnel = new EgressTunnel({
    session: relay.session,
    routes: [PROXY, DNS],
    connect: socket => connectTo((socket === PROXY ? targets[0] : targets[1]) ?? '/tmp/orsus-tun-missing/none.sock'),
    maxStreams: limits.maxStreams ?? 8,
    windowBytes: WINDOW,
    readyTimeoutMs: 10_000,
  })
  cleanups.push(() => tunnel.close())
  await tunnel.ready
  return { relay, tunnel, proxyPort, dnsPort }
}

async function service(handler: (socket: Socket) => void): Promise<Service> {
  const started = await startService(handler)
  cleanups.push(() => started.close())
  return started
}

function client(port: number): Socket {
  const socket = connectTcp({ host: '127.0.0.1', port, allowHalfOpen: true })
  socket.on('error', () => undefined)
  cleanups.push(() => { socket.destroy(); return Promise.resolve() })
  return socket
}

async function readAll(socket: Socket): Promise<Buffer> {
  const chunks: Buffer[] = []
  const finished = new Promise<void>((resolve) => {
    socket.on('data', (chunk: Buffer) => { chunks.push(chunk) })
    // The test client keeps its side open for the Host's reply, so the relay's end completes the exchange.
    socket.once('end', () => { socket.end(); resolve() })
    socket.once('close', () => { resolve() })
  })
  await finished
  return Buffer.concat(chunks)
}

/**
 * The first reply on a connection, or `undefined` when the relay refused it. The client keeps its own side open, so a
 * refusal that arrives before its bytes are sent shows as an end without a close.
 */
async function firstReply(socket: Socket): Promise<string | undefined> {
  const [reply] = await Promise.race([once(socket, 'data'), once(socket, 'end'), once(socket, 'close')]) as [Buffer?]
  return reply?.toString()
}

describe('relay and Host tunnel together', () => {
  it('speaks the frame format of the Host codec', () => {
    expect(relayModule.FRAME).toEqual(FRAME)
    expect(relayModule.FRAME_HEADER_BYTES).toBe(FRAME_HEADER_BYTES)
    expect(relayModule.FRAME_MAX_PAYLOAD_BYTES).toBe(FRAME_MAX_PAYLOAD_BYTES)
    const payload = Buffer.from('abc')
    expect(relayModule.encodeFrame(FRAME.DATA, 7, payload).equals(encodeFrame(FRAME.DATA, 7, payload))).toBe(true)
    expect(relayModule.encodeFrame(FRAME.READY, 0).equals(encodeFrame(FRAME.READY, 0))).toBe(true)
  })

  it('answers a request on a loopback port with the reply of the Host listener', async () => {
    const proxy = await service((socket) => { socket.on('data', (chunk) => { socket.write(`reply:${chunk.toString()}`) }) })
    const { proxyPort } = await rig(proxy, undefined)
    const socket = client(proxyPort)
    socket.write('request')
    const [reply] = await once(socket, 'data') as [Buffer]
    expect(reply.toString()).toBe('reply:request')
  })

  it('moves a megabyte in each direction within the window and keeps its content', async () => {
    const payload = Buffer.alloc(1024 * 1024)
    for (let index = 0; index < payload.length; index++) payload[index] = (index * 31 + 7) % 251
    const digest = createHash('sha256').update(payload).digest('hex')
    const received: Buffer[] = []
    const proxy = await service((socket) => {
      socket.on('data', (chunk) => { received.push(chunk) })
      socket.on('end', () => { socket.end(payload) })
    })
    const { proxyPort } = await rig(proxy, undefined)
    const socket = client(proxyPort)
    socket.end(payload)
    const echoed = await readAll(socket)
    expect(createHash('sha256').update(Buffer.concat(received)).digest('hex')).toBe(digest)
    expect(createHash('sha256').update(echoed).digest('hex')).toBe(digest)
  })

  it('lets the Host answer after the client closed its side, and the client read it', async () => {
    const proxy = await service((socket) => {
      const chunks: Buffer[] = []
      socket.on('data', (chunk) => { chunks.push(chunk) })
      socket.on('end', () => { socket.end(`got ${Buffer.concat(chunks).length} bytes`) })
    })
    const { proxyPort } = await rig(proxy, undefined)
    const socket = client(proxyPort)
    socket.end('0123456789')
    expect((await readAll(socket)).toString()).toBe('got 10 bytes')
  })

  it('closes the client connection when the Host listener closes it', async () => {
    const proxy = await service((socket) => { socket.end('bye') })
    const { proxyPort } = await rig(proxy, undefined)
    const socket = client(proxyPort)
    expect((await readAll(socket)).toString()).toBe('bye')
  })

  it('closes the client connection when the Host cannot reach the listener', async () => {
    const { proxyPort } = await rig(undefined, undefined)
    const socket = client(proxyPort)
    socket.write('hello')
    expect(await readAll(socket)).toEqual(Buffer.alloc(0))
  })

  it('exchanges a DNS datagram as one length-prefixed message', async () => {
    const dns = await service((socket) => {
      let pending = Buffer.alloc(0)
      socket.on('data', (chunk) => {
        pending = Buffer.concat([pending, chunk])
        if (pending.length < 2 || pending.length < 2 + pending.readUInt16BE(0)) return
        const query = pending.subarray(2, 2 + pending.readUInt16BE(0))
        const answer = Buffer.concat([Buffer.from('A:'), query])
        const header = Buffer.alloc(2)
        header.writeUInt16BE(answer.length, 0)
        socket.write(Buffer.concat([header, answer]))
      })
    })
    const { dnsPort } = await rig(undefined, dns)
    const udp = createSocket('udp4')
    cleanups.push(() => new Promise<void>((resolve) => { udp.close(() => { resolve() }) }))
    udp.send(Buffer.from('query'), dnsPort, '127.0.0.1')
    const [answer] = await once(udp, 'message') as [Buffer]
    expect(answer.toString()).toBe('A:query')
  })

  it('refuses connections beyond the stream limit and serves again once one closed', async () => {
    const proxy = await service((socket) => { socket.on('data', (chunk) => { socket.write(chunk) }) })
    const { proxyPort } = await rig(proxy, undefined, { maxStreams: 1 })
    const first = client(proxyPort)
    first.write('one')
    await once(first, 'data')
    const second = client(proxyPort)
    second.write('two')
    expect(await readAll(second)).toEqual(Buffer.alloc(0))
    first.destroy()
    await vi.waitFor(async () => {
      const third = client(proxyPort)
      third.write('three')
      expect(await firstReply(third)).toBe('three')
    }, { timeout: 5000 })
  })

  it('stops when the Host closes the tunnel', async () => {
    const { relay, tunnel } = await rig(undefined, undefined)
    await tunnel.close()
    await expect(relay.exit).resolves.toBeDefined()
  })

  it('stops when the Host sends a malformed frame', async () => {
    const { relay } = await rig(undefined, undefined)
    relay.session.output.write(Buffer.from([FRAME.DATA, 0, 0, 0, 1, 0, 0xff, 0xff, 0xff]))
    await expect(relay.exit).resolves.toBe(0)
  })

  it('exits before READY when a port is taken, so the Host reports the relay as exited', async () => {
    const taken = createServer()
    await new Promise<void>((resolve) => { taken.listen(0, '127.0.0.1', resolve) })
    cleanups.push(() => new Promise<void>((resolve) => { taken.close(() => { resolve() }) }))
    const address = taken.address()
    const port = typeof address === 'object' && address !== null ? address.port : 0
    const relay = spawnRelay(['--tunnel', '--max-streams=2', `--window=${WINDOW}`, `tcp:${port}=${PROXY}`])
    await expect(relay.exit).resolves.toBe(1)
    expect(relay.stderr()).toContain('EADDRINUSE')
    const tunnel = new EgressTunnel({ session: relay.session, routes: [PROXY], connect: () => { throw new Error('unused') }, maxStreams: 2, windowBytes: WINDOW, readyTimeoutMs: 1000 })
    cleanups.push(() => tunnel.close())
    await expect(tunnel.ready).rejects.toMatchObject({ kind: 'exited' })
  })

  it.each([
    ['no limits', ['--tunnel', 'tcp:3128=/p.sock'], '--max-streams'],
    ['no window', ['--tunnel', '--max-streams=2', 'tcp:3128=/p.sock'], '--window'],
    ['a window below one frame', ['--tunnel', '--max-streams=2', '--window=100', 'tcp:3128=/p.sock'], '--window'],
    ['no routes', ['--tunnel', '--max-streams=2', `--window=${WINDOW}`], 'no routes'],
  ])('refuses %s with a message and exit status 1', async (_name, args, message) => {
    const relay = spawnRelay(args)
    await expect(relay.exit).resolves.toBe(1)
    expect(relay.stderr()).toContain(message)
  })
})
