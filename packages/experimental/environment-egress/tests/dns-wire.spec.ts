/** DNS wire parsing, answer encoding, and the UDP forwarder lifecycle against loopback sockets. */

import { access, mkdtemp, rm } from 'node:fs/promises'
import { connect as netConnect } from 'node:net'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  buildDnsAnswerResponse,
  buildDnsErrorResponse,
  buildDnsQueryPacket,
  parseDnsQueryPacket,
  startDnsForwarder,
  type DnsForwarderHandle,
  type DnsForwarderOptions,
} from '../src/dns.ts'
import { EgressError } from '../src/errors.ts'
import { askDnsSocket } from './support/dns-client.ts'

/** Ask one query; `undefined` when the connection closes or `timeoutMs` passes without a reply. */
async function ask(socketPath: string, packet: Buffer, timeoutMs = 1000): Promise<Buffer | undefined> {
  const timeout = new Promise<undefined>((resolve) => { setTimeout(() => { resolve(undefined) }, timeoutMs) })
  return await Promise.race([askDnsSocket(socketPath, packet).catch(() => undefined), timeout])
}

describe('DNS wire format', () => {
  it('parses single-question queries and rejects malformed packets', () => {
    const good = buildDnsQueryPacket(0x1234, 'Example.TEST.')
    expect(parseDnsQueryPacket(good)).toMatchObject({ id: 0x1234, hostname: 'example.test', qtype: 1, qclass: 1 })

    expect(parseDnsQueryPacket(Buffer.alloc(11))).toBeUndefined()
    const response = Buffer.from(good)
    response.writeUInt16BE(0x8100, 2)
    expect(parseDnsQueryPacket(response)).toBeUndefined()
    const noQuestion = Buffer.from(good)
    noQuestion.writeUInt16BE(0, 4)
    expect(parseDnsQueryPacket(noQuestion)).toBeUndefined()
    const pointer = Buffer.from(good)
    pointer[12] = 0xc0
    expect(parseDnsQueryPacket(pointer)).toBeUndefined()
    const overrun = Buffer.from(good)
    overrun[12] = 60
    expect(parseDnsQueryPacket(overrun)).toBeUndefined()
    expect(parseDnsQueryPacket(buildDnsQueryPacket(1, ''))).toBeUndefined()
    expect(parseDnsQueryPacket(good.subarray(0, good.length - 2))).toBeUndefined()
    expect(parseDnsQueryPacket(good.subarray(0, 13))).toBeUndefined()
  })

  it('encodes error replies for tiny, malformed, and well-formed requests', () => {
    expect(buildDnsErrorResponse(Buffer.alloc(1), undefined, 1).readUInt16BE(0)).toBe(0)
    const twoBytes = Buffer.from([0xab, 0xcd])
    expect(buildDnsErrorResponse(twoBytes, undefined, 1).readUInt16BE(0)).toBe(0xabcd)
    expect(buildDnsErrorResponse(Buffer.from([0xab, 0xcd, 0x01]), undefined, 1).readUInt16BE(2) & 0x0100).toBe(0)

    const request = buildDnsQueryPacket(7, 'denied.test')
    const query = parseDnsQueryPacket(request)!
    const refused = buildDnsErrorResponse(request, query, 5)
    expect(refused.readUInt16BE(0)).toBe(7)
    expect(refused.readUInt16BE(2) & 0x000f).toBe(5)
    expect(refused.readUInt16BE(4)).toBe(1)
    expect(refused.subarray(12).equals(request.subarray(12, query.questionEnd))).toBe(true)
  })

  it('answers A and AAAA questions with the configured TTL and skips records of the other family', () => {
    const aRequest = buildDnsQueryPacket(1, 'a.test', 1)
    const aQuery = parseDnsQueryPacket(aRequest)!
    const aAnswer = buildDnsAnswerResponse(aRequest, aQuery, ['93.184.216.34', '2001:db8::1'], 42)
    expect(aAnswer.readUInt16BE(6)).toBe(1)
    const record = aAnswer.subarray(aQuery.questionEnd)
    expect(record.readUInt32BE(6)).toBe(42)
    expect([...record.subarray(12, 16)]).toEqual([93, 184, 216, 34])

    const v6Request = buildDnsQueryPacket(2, 'b.test', 28)
    const v6Query = parseDnsQueryPacket(v6Request)!
    const cases: Array<[string, number[]]> = [
      ['2001:db8:0:0:0:0:0:1', [0x20, 0x01, 0x0d, 0xb8, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1]],
      ['::1', [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1]],
      ['fe80::', [0xfe, 0x80, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]],
      ['::ffff:1.2.3.4', [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0xff, 0xff, 1, 2, 3, 4]],
      ['a:b::c', [0, 0x0a, 0, 0x0b, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0x0c]],
    ]
    for (const [address, bytes] of cases) {
      const answer = buildDnsAnswerResponse(v6Request, v6Query, [address, '1.2.3.4'], 5)
      expect(answer.readUInt16BE(6), address).toBe(1)
      expect([...answer.subarray(v6Query.questionEnd + 12)], address).toEqual(bytes)
    }
  })
})

function frameDnsQuery(id: number, hostname = 'ok.test'): Buffer {
  const packet = buildDnsQueryPacket(id, hostname)
  const out = Buffer.alloc(2 + packet.length)
  out.writeUInt16BE(packet.length, 0)
  packet.copy(out, 2)
  return out
}

describe('DNS forwarder over a Unix socket', () => {
  const cleanups: Array<() => Promise<void>> = []
  afterEach(async () => {
    while (cleanups.length > 0) await cleanups.pop()?.()
  })

  async function start(overrides: Partial<DnsForwarderOptions> = {}): Promise<DnsForwarderHandle> {
    const directory = await mkdtemp(join(tmpdir(), 'orsus-dns-'))
    cleanups.push(() => rm(directory, { recursive: true, force: true }))
    const handle = await startDnsForwarder({
      // Windows listens on named pipes, as the product does.
      socketPath: process.platform === 'win32' ? `\\\\.\\pipe\\${basename(directory)}` : join(directory, 'd.sock'),
      idleTimeoutMs: 1000,
      ttlSeconds: 9,
      maxMessageBytes: 4096,
      maxPendingBytes: 65_536,
      maxInFlightPerSocket: 64,
      maxConnections: 64,
      resolve: async () => ['93.184.216.34'],
      ...overrides,
    })
    cleanups.push(() => handle.close())
    return handle
  }

  it('answers, refuses policy denials, reports other failures as SERVFAIL, and answers garbage with FORMERR', async () => {
    const forwarder = await start({
      resolve: async (hostname) => {
        if (hostname === 'denied.test') throw new EgressError('denied', 'EGRESS_DENIED')
        if (hostname === 'broken.test') throw new Error('resolver down')
        return ['93.184.216.34']
      },
    })
    const { socketPath } = forwarder.endpoint

    const ok = await ask(socketPath, buildDnsQueryPacket(1, 'ok.test'))
    expect(ok?.readUInt16BE(6)).toBe(1)
    expect(ok?.readUInt32BE(buildDnsQueryPacket(1, 'ok.test').length + 6)).toBe(9)
    expect((await ask(socketPath, buildDnsQueryPacket(2, 'denied.test')))!.readUInt16BE(2) & 0x000f).toBe(5)
    expect((await ask(socketPath, buildDnsQueryPacket(3, 'broken.test')))!.readUInt16BE(2) & 0x000f).toBe(2)
    expect((await ask(socketPath, Buffer.alloc(12)))!.readUInt16BE(2) & 0x000f).toBe(1)
  })

  it('serves several messages per connection, including ones split across writes', async () => {
    const forwarder = await start()
    const replies: Buffer[] = []
    const socket = netConnect({ path: forwarder.endpoint.socketPath })
    socket.on('data', (chunk: Buffer) => { replies.push(chunk) })
    const frame = (id: number): Buffer => {
      const packet = buildDnsQueryPacket(id, 'ok.test')
      const framed = Buffer.alloc(2 + packet.length)
      framed.writeUInt16BE(packet.length, 0)
      packet.copy(framed, 2)
      return framed
    }
    const first = frame(1)
    const second = frame(2)
    socket.write(Buffer.concat([first, second.subarray(0, 1)]))
    await new Promise<void>((resolve) => { setTimeout(resolve, 50) })
    socket.write(second.subarray(1))
    await new Promise<void>((resolve) => { setTimeout(resolve, 100) })
    socket.destroy()
    const all = Buffer.concat(replies)
    const length = all.readUInt16BE(0)
    expect(all.readUInt16BE(2)).toBe(1)
    expect(all.readUInt16BE(2 + length + 2)).toBe(2)
  })

  it('listens on the Unix socket only, unlinks it on close, and closes idle and reset connections', async () => {
    const forwarder = await start({ idleTimeoutMs: 100 })
    const { socketPath } = forwarder.endpoint
    const idle = netConnect({ path: socketPath })
    const idleClosed = new Promise<void>((resolve) => { idle.once('close', () => { resolve() }) })
    const reset = netConnect({ path: socketPath })
    await new Promise<void>((resolve) => { reset.once('connect', () => { resolve() }) })
    reset.destroy()
    await idleClosed
    const closing = forwarder.close()
    expect(forwarder.close()).toBe(closing)
    await closing
    await expect(access(socketPath)).rejects.toThrow()
  })

  it('aborts in-flight resolutions on close, drops their replies, and ignores messages that arrive while closing', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const aborted: boolean[] = []
    const forwarder = await start({
      resolve: async (_hostname, signal) => {
        await gate
        aborted.push(signal?.aborted === true)
        return ['93.184.216.34']
      },
    })
    const { socketPath } = forwarder.endpoint
    const late = netConnect({ path: socketPath })
    // The forwarder destroys this connection while closing, so the write below may fail with EPIPE.
    late.on('error', () => undefined)
    await new Promise<void>((resolve) => { late.once('connect', () => { resolve() }) })
    const first = ask(socketPath, buildDnsQueryPacket(1, 'slow.test'), 300)
    await new Promise<void>((resolve) => { setTimeout(resolve, 50) })
    const closing = forwarder.close()
    const packet = buildDnsQueryPacket(2, 'late.test')
    const framed = Buffer.alloc(2 + packet.length)
    framed.writeUInt16BE(packet.length, 0)
    packet.copy(framed, 2)
    late.write(framed)
    await new Promise<void>((resolve) => { setTimeout(resolve, 50) })
    release()
    await closing
    expect(await first).toBeUndefined()
    expect(aborted).toEqual([true])
    late.destroy()
  })

  it('drops the error reply of a resolution that fails after close', async () => {
    let fail!: () => void
    const gate = new Promise<void>((_resolve, reject) => { fail = () => { reject(new Error('late failure')) } })
    const forwarder = await start({ resolve: async () => { await gate; return [] } })
    const pending = ask(forwarder.endpoint.socketPath, buildDnsQueryPacket(1, 'fails.test'), 300)
    await new Promise<void>((resolve) => { setTimeout(resolve, 50) })
    const closing = forwarder.close()
    fail()
    await closing
    expect(await pending).toBeUndefined()
  })

  it('destroys connections sending frames shorter than the DNS header or larger than maxMessageBytes', async () => {
    let calls = 0
    const forwarder = await start({
      maxMessageBytes: 128,
      maxPendingBytes: 256,
      resolve: async () => { calls += 1; return ['93.184.216.34'] },
    })
    const { socketPath } = forwarder.endpoint

    // Zero-length flood (like 10 MiB of 0x00) is destroyed on the first 2 bytes without running any resolver work.
    await new Promise<void>((resolve) => {
      const sock = netConnect({ path: socketPath })
      sock.on('error', () => undefined)
      sock.once('close', () => { resolve() })
      sock.write(Buffer.alloc(1024, 0))
    })

    // Frame length below 12 bytes is rejected immediately.
    await new Promise<void>((resolve) => {
      const sock = netConnect({ path: socketPath })
      sock.on('error', () => undefined)
      sock.once('close', () => { resolve() })
      sock.write(Buffer.from([0x00, 0x03, 1, 2, 3]))
    })

    // Frame length above maxMessageBytes (e.g. 0xffff) is rejected on its 2-byte header.
    await new Promise<void>((resolve) => {
      const sock = netConnect({ path: socketPath })
      sock.on('error', () => undefined)
      sock.once('close', () => { resolve() })
      sock.write(Buffer.from([0xff, 0xff, 0x01]))
    })
    expect(calls).toBe(0)
  })

  it('destroys connections whose buffered unread bytes exceed maxPendingBytes', async () => {
    const forwarder = await start({ maxMessageBytes: 128, maxPendingBytes: 130 })
    await new Promise<void>((resolve) => {
      const sock = netConnect({ path: forwarder.endpoint.socketPath })
      sock.on('error', () => undefined)
      sock.once('close', () => { resolve() })
      // Declare a 128-byte frame (valid length) but flood > 130 bytes before the frame finishes.
      const chunk = Buffer.alloc(140, 0x41)
      chunk.writeUInt16BE(128, 0)
      sock.write(chunk)
    })
  })

  it('caps concurrent connections at maxConnections', async () => {
    const forwarder = await start({ maxConnections: 1, idleTimeoutMs: 2000 })
    const first = netConnect({ path: forwarder.endpoint.socketPath })
    cleanups.push(async () => { first.destroy() })
    await new Promise<void>((resolve) => { first.once('connect', () => { resolve() }) })
    await new Promise<void>((resolve) => {
      const second = netConnect({ path: forwarder.endpoint.socketPath })
      second.on('error', () => undefined)
      second.once('close', () => { resolve() })
    })
  })

  it('caps in-flight queries per socket and drains queued frames once slots free up', async () => {
    let active = 0
    let maxObserved = 0
    const gates: Array<() => void> = []
    const forwarder = await start({
      maxInFlightPerSocket: 2,
      resolve: async () => {
        active += 1
        maxObserved = Math.max(maxObserved, active)
        await new Promise<void>((resolve) => { gates.push(resolve) })
        active -= 1
        return ['93.184.216.34']
      },
    })
    const socket = netConnect({ path: forwarder.endpoint.socketPath })
    cleanups.push(async () => { socket.destroy() })
    const replies: number[] = []
    let incoming = Buffer.alloc(0)
    socket.on('data', (chunk: Buffer) => {
      incoming = Buffer.concat([incoming, chunk])
      while (incoming.length >= 2) {
        const len = incoming.readUInt16BE(0)
        if (incoming.length < 2 + len) break
        replies.push(incoming.readUInt16BE(2))
        incoming = incoming.subarray(2 + len)
      }
    })
    socket.write(Buffer.concat([frameDnsQuery(1), frameDnsQuery(2), frameDnsQuery(3), frameDnsQuery(4)]))
    await new Promise<void>((resolve) => { setTimeout(resolve, 40) })
    expect(maxObserved).toBe(2)
    expect(gates).toHaveLength(2)

    while (replies.length < 4) {
      while (gates.length > 0) gates.shift()!()
      await new Promise<void>((resolve) => { setTimeout(resolve, 20) })
    }
    expect(maxObserved).toBe(2)
    expect(replies.sort()).toEqual([1, 2, 3, 4])
  })

  it('respects write backpressure and destroys a connection whose outgoing queue exceeds maxPendingBytes', async () => {
    // 1. Backpressure with pause/drain when a large burst of replies fills the socket send buffer.
    const answers = Array.from({ length: 100 }, (_, i) => `93.184.216.${(i % 250) + 1}`)
    const bpForwarder = await start({
      maxMessageBytes: 512,
      maxPendingBytes: 4 * 1024 * 1024,
      maxInFlightPerSocket: 512,
      resolve: async () => answers,
    })
    const bpClient = netConnect({ path: bpForwarder.endpoint.socketPath })
    cleanups.push(async () => { bpClient.destroy() })
    bpClient.pause()
    const batch = Buffer.concat(Array.from({ length: 400 }, (_, i) => frameDnsQuery(i + 1)))
    bpClient.write(batch)
    await new Promise<void>((resolve) => { setTimeout(resolve, 100) })
    let receivedBytes = 0
    const drained = new Promise<void>((resolve) => {
      bpClient.on('data', (chunk: Buffer) => {
        receivedBytes += chunk.length
        if (receivedBytes >= 400 * 1600) resolve()
      })
    })
    bpClient.resume()
    await drained

    // 2. Outgoing buffer cap destroys the socket when a single reply exceeds maxPendingBytes.
    const tightForwarder = await start({
      maxMessageBytes: 64,
      maxPendingBytes: 66,
      resolve: async () => answers,
    })
    await new Promise<void>((resolve) => {
      const sock = netConnect({ path: tightForwarder.endpoint.socketPath })
      sock.on('error', () => undefined)
      sock.once('close', () => { resolve() })
      sock.write(frameDnsQuery(99))
    })
  })
})
