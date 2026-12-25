import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer as createTcpServer, type AddressInfo } from 'node:net'
import { connect as tlsConnect } from 'node:tls'
import { afterEach, describe, expect, it } from 'vitest'
import { buildDnsAnswerResponse, buildDnsErrorResponse, buildDnsQueryPacket, parseDnsQueryPacket, startDnsForwarder, type DnsForwarderHandle } from '../src/dns.ts'
import { EgressError } from '../src/errors.ts'
import { parseTlsClientHelloSni } from '../src/sni.ts'
import { askDnsSocket } from './support/dns-client.ts'

async function captureRealClientHello(servername: string | undefined): Promise<Buffer> {
  const chunks: Buffer[] = []
  let resolveHello!: (buf: Buffer) => void
  const gotHello = new Promise<Buffer>((resolve) => { resolveHello = resolve })

  const server = createTcpServer((socket) => {
    socket.on('data', (chunk) => {
      chunks.push(chunk)
      const combined = Buffer.concat(chunks)
      if (parseTlsClientHelloSni(combined).kind !== 'need-more') {
        resolveHello(combined)
        socket.destroy()
      }
    })
  })

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => { resolve() })
  })
  const addr = server.address() as AddressInfo

  const client = tlsConnect({
    host: '127.0.0.1',
    port: addr.port,
    ...(servername === undefined ? {} : { servername }),
    rejectUnauthorized: false,
  })
  client.on('error', () => undefined)

  try {
    return await gotHello
  } finally {
    client.destroy()
    await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
  }
}

describe('parseTlsClientHelloSni', () => {
  it('extracts SNI from a real Node TLS ClientHello without terminating TLS', async () => {
    const hello = await captureRealClientHello('registry.strict.test')
    expect(parseTlsClientHelloSni(hello)).toEqual({ kind: 'sni', hostname: 'registry.strict.test' })
    // Partial prefixes request more bytes cleanly
    expect(parseTlsClientHelloSni(Buffer.alloc(0))).toEqual({ kind: 'need-more' })
    expect(parseTlsClientHelloSni(hello.subarray(0, 3))).toEqual({ kind: 'need-more' })
    expect(parseTlsClientHelloSni(hello.subarray(0, 12))).toEqual({ kind: 'need-more' })
  })

  it('detects non-TLS streams, ClientHello without SNI, and malformed records', async () => {
    expect(parseTlsClientHelloSni(Buffer.from('GET / HTTP/1.1\r\n\r\n'))).toEqual({ kind: 'not-tls' })
    expect(parseTlsClientHelloSni(Buffer.from([0x16, 0x02, 0x00, 0x00, 0x05]))).toEqual({ kind: 'not-tls' })

    const noSni = await captureRealClientHello(undefined)
    expect(parseTlsClientHelloSni(noSni)).toEqual({ kind: 'no-sni' })

    // Record too short for handshake header
    expect(parseTlsClientHelloSni(Buffer.from([0x16, 0x03, 0x01, 0x00, 0x02, 0x01, 0x00])).kind).toBe('malformed')
    // Non-ClientHello handshake type (0x02 = ServerHello)
    expect(parseTlsClientHelloSni(Buffer.from([0x16, 0x03, 0x01, 0x00, 0x04, 0x02, 0x00, 0x00, 0x00])).kind).toBe('malformed')
    // Minimal ClientHello with zero extensions -> no-sni
    const body = Buffer.alloc(39)
    body[0] = 0x03
    body[1] = 0x03
    // sessionIdLen=0 at 34, csLen=0 at 35..36, cmLen=0 at 37, wait: 34+1+2+1=38 bytes
    const minimal = Buffer.alloc(5 + 4 + 38)
    minimal[0] = 0x16
    minimal[1] = 0x03
    minimal[2] = 0x01
    minimal.writeUInt16BE(4 + 38, 3)
    minimal[5] = 0x01
    minimal[8] = 38
    minimal[9] = 0x03
    minimal[10] = 0x03
    expect(parseTlsClientHelloSni(minimal)).toEqual({ kind: 'no-sni' })
  })
})

describe('DNS wire parser and UDP forwarder', () => {
  const handles: DnsForwarderHandle[] = []
  afterEach(async () => {
    while (handles.length > 0) {
      await handles.pop()?.close()
    }
  })

  it('builds and parses DNS queries, A/AAAA answers, and error packets', () => {
    const queryBuf = buildDnsQueryPacket(0x1234, 'API.Example.Test', 1)
    const parsed = parseDnsQueryPacket(queryBuf)
    expect(parsed?.id).toBe(0x1234)
    expect(parsed?.hostname).toBe('api.example.test')
    expect(parsed?.qtype).toBe(1)

    const aResp = buildDnsAnswerResponse(queryBuf, parsed!, ['93.184.216.34', '2001:db8::1'], 5)
    expect(aResp.readUInt16BE(0)).toBe(0x1234)
    expect(aResp.readUInt16BE(6)).toBe(1) // 1 A record

    const aaaaQueryBuf = buildDnsQueryPacket(0x5678, 'api.example.test', 28)
    const parsedAaaa = parseDnsQueryPacket(aaaaQueryBuf)!
    const aaaaResp = buildDnsAnswerResponse(aaaaQueryBuf, parsedAaaa, ['2001:db8::1'], 5)
    expect(aaaaResp.readUInt16BE(6)).toBe(1) // 1 AAAA record

    const errResp = buildDnsErrorResponse(queryBuf, parsed, 5)
    expect(errResp.readUInt16BE(2) & 0x0f).toBe(5) // REFUSED
    expect(parseDnsQueryPacket(Buffer.alloc(4))).toBeUndefined()
  })

  it('serves allowed lookups and returns REFUSED for denied domains over a Unix socket', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'orsus-dns-'))
    const forwarder = await startDnsForwarder({
      socketPath: join(directory, 'd.sock'),
      idleTimeoutMs: 1000,
      ttlSeconds: 5,
      maxMessageBytes: 4096,
      maxPendingBytes: 65_536,
      maxInFlightPerSocket: 64,
      maxConnections: 64,
      resolve: async (hostname) => {
        if (hostname === 'allowed.example.test') return ['198.51.100.10']
        if (hostname === 'broken.example.test') throw new Error('upstream resolver down')
        throw new EgressError(`Denied '${hostname}'`, 'EGRESS_DENIED', { domain: hostname })
      },
    })
    handles.push(forwarder)
    handles.push({ endpoint: forwarder.endpoint, close: () => rm(directory, { recursive: true, force: true }) })

    const okResp = await askDnsSocket(forwarder.endpoint.socketPath, buildDnsQueryPacket(0x0001, 'allowed.example.test', 1))
    expect(okResp.readUInt16BE(2) & 0x0f).toBe(0) // NOERROR
    expect(okResp.readUInt16BE(6)).toBe(1) // ANCOUNT=1

    const deniedResp = await askDnsSocket(forwarder.endpoint.socketPath, buildDnsQueryPacket(0x0002, 'denied.evil.test', 1))
    expect(deniedResp.readUInt16BE(2) & 0x0f).toBe(5) // REFUSED
    expect(deniedResp.readUInt16BE(6)).toBe(0)

    const failResp = await askDnsSocket(forwarder.endpoint.socketPath, buildDnsQueryPacket(0x0003, 'broken.example.test', 1))
    expect(failResp.readUInt16BE(2) & 0x0f).toBe(2) // SERVFAIL

    const badResp = await askDnsSocket(forwarder.endpoint.socketPath, Buffer.alloc(12))
    expect(badResp.readUInt16BE(2) & 0x0f).toBe(1) // FORMERR

    await forwarder.close()
    // Second close is idempotent
    await forwarder.close()
  })
})
