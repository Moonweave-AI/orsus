/** DNS wire parsing, answer encoding, and the UDP forwarder lifecycle against loopback sockets. */

import { createSocket } from 'node:dgram'
import { networkInterfaces } from 'node:os'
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

const HAS_IPV6_LOOPBACK = Object.values(networkInterfaces()).some(list => list?.some(info => info.address === '::1'))

async function ask(port: number, packet: Buffer, host = '127.0.0.1', timeoutMs = 1000): Promise<Buffer | undefined> {
  const socket = createSocket(host.includes(':') ? 'udp6' : 'udp4')
  try {
    return await new Promise<Buffer | undefined>((resolve, reject) => {
      const timer = setTimeout(() => { resolve(undefined) }, timeoutMs)
      socket.once('message', (message) => { clearTimeout(timer); resolve(message) })
      socket.send(packet, port, host, (error) => { if (error !== null) reject(error) })
    })
  } finally {
    socket.close()
  }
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

describe('UDP DNS forwarder', () => {
  const cleanups: Array<() => Promise<void>> = []
  afterEach(async () => {
    while (cleanups.length > 0) await cleanups.pop()?.()
  })

  async function start(overrides: Partial<DnsForwarderOptions> = {}): Promise<DnsForwarderHandle> {
    const handle = await startDnsForwarder({
      bindHost: '127.0.0.1',
      bindPort: 0,
      advertiseHost: '',
      ttlSeconds: 9,
      resolve: async () => ['93.184.216.34'],
      ...overrides,
    })
    cleanups.push(() => handle.close())
    return handle
  }

  it('answers, refuses policy denials, reports other failures as SERVFAIL, and answers garbage with FORMERR', async () => {
    const forwarder = await start({
      advertiseHost: 'gateway.internal',
      resolve: async (hostname) => {
        if (hostname === 'denied.test') throw new EgressError('denied', 'EGRESS_DENIED')
        if (hostname === 'broken.test') throw new Error('resolver down')
        return ['93.184.216.34']
      },
    })
    expect(forwarder.endpoint.host).toBe('gateway.internal')
    const { port } = forwarder.endpoint

    const ok = await ask(port, buildDnsQueryPacket(1, 'ok.test'))
    expect(ok?.readUInt16BE(6)).toBe(1)
    expect(ok?.readUInt32BE(buildDnsQueryPacket(1, 'ok.test').length + 6)).toBe(9)
    expect((await ask(port, buildDnsQueryPacket(2, 'denied.test')))!.readUInt16BE(2) & 0x000f).toBe(5)
    expect((await ask(port, buildDnsQueryPacket(3, 'broken.test')))!.readUInt16BE(2) & 0x000f).toBe(2)
    expect((await ask(port, Buffer.from([1, 2, 3])))!.readUInt16BE(2) & 0x000f).toBe(1)
  })

  it('reports the bound address when none is advertised and refuses to share a port', async () => {
    const first = await start()
    expect(first.endpoint.host).toBe('127.0.0.1')
    await expect(startDnsForwarder({
      bindHost: '127.0.0.1',
      bindPort: first.endpoint.port,
      advertiseHost: '',
      ttlSeconds: 1,
      resolve: async () => [],
    })).rejects.toThrow()
  })

  it.skipIf(!HAS_IPV6_LOOPBACK)('serves over IPv6 loopback', async () => {
    const forwarder = await start({ bindHost: '::1' })
    const answer = await ask(forwarder.endpoint.port, buildDnsQueryPacket(5, 'v6.test'), '::1')
    expect(answer?.readUInt16BE(6)).toBe(1)
  })

  it('aborts in-flight resolutions on close, drops their replies, and ignores datagrams that arrive while closing', async () => {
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
    const { port } = forwarder.endpoint
    const first = ask(port, buildDnsQueryPacket(1, 'slow.test'), '127.0.0.1', 300)
    await new Promise<void>((resolve) => { setTimeout(resolve, 50) })
    const closing = forwarder.close()
    expect(forwarder.close()).toBe(closing)
    const late = ask(port, buildDnsQueryPacket(2, 'late.test'), '127.0.0.1', 300)
    await new Promise<void>((resolve) => { setTimeout(resolve, 50) })
    release()
    await closing
    expect(await first).toBeUndefined()
    expect(await late).toBeUndefined()
    expect(aborted).toEqual([true])
  })

  it('drops the error reply of a resolution that fails after close', async () => {
    let fail!: () => void
    const gate = new Promise<void>((_resolve, reject) => { fail = () => { reject(new Error('late failure')) } })
    const forwarder = await start({ resolve: async () => { await gate; return [] } })
    const pending = ask(forwarder.endpoint.port, buildDnsQueryPacket(1, 'fails.test'), '127.0.0.1', 300)
    await new Promise<void>((resolve) => { setTimeout(resolve, 50) })
    const closing = forwarder.close()
    fail()
    await closing
    expect(await pending).toBeUndefined()
  })
})
