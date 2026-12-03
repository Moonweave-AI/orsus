/**
 * Minimal RFC 1035 DNS wire parser/responder and per-environment UDP DNS forwarder
 * that enforces egress domain policy before resolving names.
 * @module @moonweaveai/dsh-experimental-environment-egress/dns
 */

import { createSocket, type RemoteInfo, type Socket as DgramSocket } from 'node:dgram'
import { isIP } from 'node:net'
import type { DnsForwarderEndpointInfo } from './types.ts'

const DNS_HEADER_LEN = 12
const DNS_TYPE_A = 1
const DNS_TYPE_AAAA = 28
const DNS_CLASS_IN = 1
const DNS_RCODE_NOERROR = 0
const DNS_RCODE_FORMERR = 1
const DNS_RCODE_SERVFAIL = 2
const DNS_RCODE_REFUSED = 5

/** Parsed single-question DNS query. */
export interface ParsedDnsQuery {
  /** 16-bit DNS transaction id. */
  readonly id: number
  /** Original 16-bit flags field. */
  readonly flags: number
  /** Decoded lowercase QNAME (without trailing dot). */
  readonly hostname: string
  /** Query RR type (`1` = A, `28` = AAAA, etc.). */
  readonly qtype: number
  /** Query class (`1` = IN). */
  readonly qclass: number
  /** Byte length of the question section from the start of the packet. */
  readonly questionEnd: number
}

/**
 * Parse a standard single-question RFC 1035 DNS query packet.
 * @param packet - raw UDP DNS payload.
 * @returns parsed query, or `undefined` when malformed or containing no question.
 */
export function parseDnsQueryPacket(packet: Buffer): ParsedDnsQuery | undefined {
  if (packet.length < DNS_HEADER_LEN) return undefined
  const id = packet.readUInt16BE(0)
  const flags = packet.readUInt16BE(2)
  const qdCount = packet.readUInt16BE(4)
  if ((flags & 0x8000) !== 0 || qdCount < 1) return undefined

  let offset = DNS_HEADER_LEN
  const labels: string[] = []
  while (offset < packet.length) {
    const len = packet[offset] ?? 0
    offset += 1
    if (len === 0) break
    // Reject compression pointers or reserved label lengths in questions.
    if ((len & 0xc0) !== 0 || offset + len > packet.length) return undefined
    labels.push(packet.subarray(offset, offset + len).toString('ascii'))
    offset += len
  }
  if (labels.length === 0 || offset + 4 > packet.length) return undefined

  const qtype = packet.readUInt16BE(offset)
  const qclass = packet.readUInt16BE(offset + 2)
  const questionEnd = offset + 4
  return {
    id,
    flags,
    hostname: labels.join('.').toLowerCase(),
    qtype,
    qclass,
    questionEnd,
  }
}

/**
 * Build a minimal RFC 1035 DNS query packet for a hostname (useful for loopback tests and clients).
 * @param id - 16-bit transaction id.
 * @param hostname - target DNS hostname.
 * @param qtype - query type (`1` for A, `28` for AAAA; defaults to `1`).
 * @returns wire-encoded DNS query buffer.
 */
export function buildDnsQueryPacket(id: number, hostname: string, qtype: number = DNS_TYPE_A): Buffer {
  const labels = hostname.replace(/\.$/, '').split('.').filter(Boolean)
  const nameBytes: number[] = []
  for (const label of labels) {
    const buf = Buffer.from(label, 'ascii')
    nameBytes.push(buf.length, ...buf)
  }
  nameBytes.push(0)
  const packet = Buffer.alloc(DNS_HEADER_LEN + nameBytes.length + 4)
  packet.writeUInt16BE(id & 0xffff, 0)
  packet.writeUInt16BE(0x0100, 2) // standard query, RD=1
  packet.writeUInt16BE(1, 4) // QDCOUNT=1
  Buffer.from(nameBytes).copy(packet, DNS_HEADER_LEN)
  const tail = DNS_HEADER_LEN + nameBytes.length
  packet.writeUInt16BE(qtype, tail)
  packet.writeUInt16BE(DNS_CLASS_IN, tail + 2)
  return packet
}

/**
 * Build a DNS error response (for example `REFUSED` for policy-denied domains).
 * @param request - original query packet.
 * @param query - parsed query header/question bounds, or `undefined` for `FORMERR`.
 * @param rcode - 4-bit DNS response code (`5` = REFUSED, `2` = SERVFAIL, `1` = FORMERR).
 * @returns wire-encoded DNS response buffer.
 */
export function buildDnsErrorResponse(
  request: Buffer,
  query: ParsedDnsQuery | undefined,
  rcode: number,
): Buffer {
  const id = request.length >= 2 ? request.readUInt16BE(0) : 0
  const rd = request.length >= 4 ? (request.readUInt16BE(2) & 0x0100) : 0
  const flags = 0x8000 | rd | 0x0080 | (rcode & 0x0f) // QR=1, RA=1
  if (query === undefined) {
    const out = Buffer.alloc(DNS_HEADER_LEN)
    out.writeUInt16BE(id, 0)
    out.writeUInt16BE(flags, 2)
    return out
  }
  const question = request.subarray(DNS_HEADER_LEN, query.questionEnd)
  const out = Buffer.alloc(DNS_HEADER_LEN + question.length)
  out.writeUInt16BE(id, 0)
  out.writeUInt16BE(flags, 2)
  out.writeUInt16BE(1, 4) // QDCOUNT=1
  question.copy(out, DNS_HEADER_LEN)
  return out
}

/**
 * Build a DNS `NOERROR` response containing A/AAAA answer records matching the query type.
 * @param request - original query packet.
 * @param query - parsed single-question query.
 * @param addresses - resolved IPv4/IPv6 strings.
 * @param ttlSeconds - answer TTL in seconds.
 * @returns wire-encoded DNS response buffer.
 */
export function buildDnsAnswerResponse(
  request: Buffer,
  query: ParsedDnsQuery,
  addresses: readonly string[],
  ttlSeconds: number,
): Buffer {
  const question = request.subarray(DNS_HEADER_LEN, query.questionEnd)
  const answers: Buffer[] = []
  for (const addr of addresses) {
    if (query.qtype === DNS_TYPE_A && isIP(addr) === 4) {
      const octets = addr.split('.').map(Number)
      const rr = Buffer.alloc(16)
      rr.writeUInt16BE(0xc00c, 0) // pointer to QNAME at offset 12
      rr.writeUInt16BE(DNS_TYPE_A, 2)
      rr.writeUInt16BE(DNS_CLASS_IN, 4)
      rr.writeUInt32BE(ttlSeconds, 6)
      rr.writeUInt16BE(4, 10)
      rr[12] = octets[0] ?? 0
      rr[13] = octets[1] ?? 0
      rr[14] = octets[2] ?? 0
      rr[15] = octets[3] ?? 0
      answers.push(rr)
    } else if (query.qtype === DNS_TYPE_AAAA && isIP(addr) === 6) {
      const bytes = encodeIpv6Bytes(addr)
      if (bytes !== undefined) {
        const rr = Buffer.alloc(28)
        rr.writeUInt16BE(0xc00c, 0)
        rr.writeUInt16BE(DNS_TYPE_AAAA, 2)
        rr.writeUInt16BE(DNS_CLASS_IN, 4)
        rr.writeUInt32BE(ttlSeconds, 6)
        rr.writeUInt16BE(16, 10)
        bytes.copy(rr, 12)
        answers.push(rr)
      }
    }
  }
  const rd = query.flags & 0x0100
  const flags = 0x8000 | rd | 0x0080 | DNS_RCODE_NOERROR
  const header = Buffer.alloc(DNS_HEADER_LEN)
  header.writeUInt16BE(query.id, 0)
  header.writeUInt16BE(flags, 2)
  header.writeUInt16BE(1, 4) // QDCOUNT
  header.writeUInt16BE(answers.length, 6) // ANCOUNT
  return Buffer.concat([header, question, ...answers])
}

function encodeIpv6Bytes(addr: string): Buffer | undefined {
  const halves = addr.split('::')
  if (halves.length > 2) return undefined
  const left = halves[0] === '' ? [] : (halves[0]?.split(':') ?? [])
  const right = halves.length === 2 ? (halves[1] === '' ? [] : (halves[1]?.split(':') ?? [])) : []
  const missing = 8 - left.length - right.length
  if (missing < 0) return undefined
  const groups = [...left, ...Array<string>(missing).fill('0'), ...right]
  if (groups.length !== 8) return undefined
  const out = Buffer.alloc(16)
  for (let i = 0; i < 8; i++) {
    const parsed = Number.parseInt(groups[i] ?? '0', 16)
    if (Number.isNaN(parsed) || parsed < 0 || parsed > 0xffff) return undefined
    out.writeUInt16BE(parsed, i * 2)
  }
  return out
}

/** Options for starting one per-environment UDP DNS forwarder listener. */
export interface DnsForwarderOptions {
  /** IPv4 or IPv6 bind host (for example `'127.0.0.1'`). */
  readonly bindHost: string
  /** UDP bind port (`0` allocates an ephemeral port). */
  readonly bindPort: number
  /** Address reported in the endpoint; empty reports the bound address. */
  readonly advertiseHost: string
  /** TTL in seconds of every answer record. */
  readonly ttlSeconds: number
  /** Policy-enforcing resolver invoked for each DNS query; rejects with `EGRESS_DENIED` on refusal. */
  readonly resolve: (hostname: string, signal?: AbortSignal) => Promise<readonly string[]>
}

/** Running per-environment UDP DNS forwarder owned by `ctx.egress`. */
export interface DnsForwarderHandle {
  /** Bound host and UDP port. */
  readonly endpoint: DnsForwarderEndpointInfo
  /**
   * Close the UDP socket and await all in-flight query handlers to settle.
   * @returns resolution once the UDP socket is closed.
   */
  close(): Promise<void>
}

/**
 * Start a UDP DNS forwarder enforcing egress policy on every DNS query.
 * Denied queries receive DNS `REFUSED` (`RCODE 5`); allowed queries return resolved A/AAAA records.
 * @param options - bind address and policy-enforcing resolver.
 * @returns bound endpoint info and quiescent close handle.
 */
export async function startDnsForwarder(options: DnsForwarderOptions): Promise<DnsForwarderHandle> {
  const socketType = isIP(options.bindHost) === 6 ? 'udp6' : 'udp4'
  const socket: DgramSocket = createSocket(socketType)
  const inFlight = new Set<Promise<void>>()
  const shutdown = new AbortController()
  let closed = false

  const handleMessage = async (msg: Buffer, rinfo: RemoteInfo): Promise<void> => {
    const query = parseDnsQueryPacket(msg)
    if (query === undefined) {
      sendSafe(socket, buildDnsErrorResponse(msg, undefined, DNS_RCODE_FORMERR), rinfo)
      return
    }
    try {
      const addresses = await options.resolve(query.hostname, shutdown.signal)
      if (closed) return
      sendSafe(socket, buildDnsAnswerResponse(msg, query, addresses, options.ttlSeconds), rinfo)
    } catch (error: unknown) {
      if (closed) return
      const isDenied = typeof error === 'object' && error !== null && 'code' in error && error.code === 'EGRESS_DENIED'
      sendSafe(socket, buildDnsErrorResponse(msg, query, isDenied ? DNS_RCODE_REFUSED : DNS_RCODE_SERVFAIL), rinfo)
    }
  }

  socket.on('message', (msg, rinfo) => {
    if (closed) return
    const task = handleMessage(msg, rinfo).finally(() => { inFlight.delete(task) })
    inFlight.add(task)
  })

  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error): void => {
      socket.removeListener('listening', onListening)
      reject(error)
    }
    const onListening = (): void => {
      socket.removeListener('error', onError)
      resolve()
    }
    socket.once('error', onError)
    socket.once('listening', onListening)
    socket.bind(options.bindPort, options.bindHost)
  })

  // Ignore late socket errors during/after close without crashing the Host process.
  socket.on('error', () => undefined)

  const address = socket.address()
  const endpoint: DnsForwarderEndpointInfo = {
    host: options.advertiseHost !== '' ? options.advertiseHost : address.address,
    port: address.port,
  }

  let closing: Promise<void> | undefined
  return {
    endpoint,
    close(): Promise<void> {
      if (closing !== undefined) return closing
      closed = true
      shutdown.abort(new Error('DNS forwarder closed.'))
      closing = (async () => {
        await Promise.allSettled([...inFlight])
        await new Promise<void>((resolve) => {
          socket.close(() => { resolve() })
        })
      })()
      return closing
    },
  }
}

function sendSafe(socket: DgramSocket, payload: Buffer, rinfo: RemoteInfo): void {
  try {
    socket.send(payload, rinfo.port, rinfo.address, () => undefined)
  } catch (error: unknown) {
    // Socket already closed during shutdown; nothing to report to the dropped peer.
    void error
  }
}
