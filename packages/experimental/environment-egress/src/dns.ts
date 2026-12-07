/**
 * Minimal RFC 1035 DNS wire parser/responder and per-environment DNS forwarder
 * that enforces egress domain policy before resolving names.
 * @module @moonweaveai/cantilune-experimental-environment-egress/dns
 */

import { rm } from 'node:fs/promises'
import { createServer, isIP, type Socket } from 'node:net'
import { listenServer } from './gateway.ts'
import { chmodUnixSocket } from './sockets.ts'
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
    const len = packet.readUInt8(offset)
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
      const rr = Buffer.alloc(16)
      rr.writeUInt16BE(0xc00c, 0) // pointer to QNAME at offset 12
      rr.writeUInt16BE(DNS_TYPE_A, 2)
      rr.writeUInt16BE(DNS_CLASS_IN, 4)
      rr.writeUInt32BE(ttlSeconds, 6)
      rr.writeUInt16BE(4, 10)
      rr.set(addr.split('.').map(Number), 12)
      answers.push(rr)
    } else if (query.qtype === DNS_TYPE_AAAA && isIP(addr) === 6) {
      const rr = Buffer.alloc(28)
      rr.writeUInt16BE(0xc00c, 0)
      rr.writeUInt16BE(DNS_TYPE_AAAA, 2)
      rr.writeUInt16BE(DNS_CLASS_IN, 4)
      rr.writeUInt32BE(ttlSeconds, 6)
      rr.writeUInt16BE(16, 10)
      encodeIpv6Bytes(addr).copy(rr, 12)
      answers.push(rr)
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

/** Encode an address that `isIP` accepted as IPv6, including `::` compression and an embedded dotted IPv4 tail. */
function encodeIpv6Bytes(addr: string): Buffer {
  const dotted = /(\d+)\.(\d+)\.(\d+)\.(\d+)$/u.exec(addr)
  const text = dotted === null
    ? addr
    : `${addr.slice(0, dotted.index)}${((Number(dotted[1]) << 8) | Number(dotted[2])).toString(16)}:${((Number(dotted[3]) << 8) | Number(dotted[4])).toString(16)}`
  const gap = text.indexOf('::')
  const groupsOf = (part: string): string[] => part === '' ? [] : part.split(':')
  const left = groupsOf(gap === -1 ? text : text.slice(0, gap))
  const right = gap === -1 ? [] : groupsOf(text.slice(gap + 2))
  const groups = [...left, ...Array<string>(8 - left.length - right.length).fill('0'), ...right]
  const out = Buffer.alloc(16)
  groups.forEach((group, index) => { out.writeUInt16BE(Number.parseInt(group, 16), index * 2) })
  return out
}

/** Options for starting one per-environment DNS forwarder listener. */
export interface DnsForwarderOptions {
  /** Host path of the Unix socket the forwarder listens on. */
  readonly socketPath: string
  /** TTL in seconds of every answer record. */
  readonly ttlSeconds: number
  /** Milliseconds a connection may stay idle before it is closed. */
  readonly idleTimeoutMs: number
  /** Maximum byte length of one RFC 1035 DNS message frame. */
  readonly maxMessageBytes: number
  /** Maximum buffered unread or outgoing bytes per connection. */
  readonly maxPendingBytes: number
  /** Maximum concurrent in-flight DNS queries per connection. */
  readonly maxInFlightPerSocket: number
  /** Maximum concurrent connections accepted by the forwarder. */
  readonly maxConnections: number
  /** Policy-enforcing resolver invoked for each DNS query; rejects with `EGRESS_DENIED` on refusal. */
  readonly resolve: (hostname: string, signal?: AbortSignal) => Promise<readonly string[]>
}

/** Running per-environment DNS forwarder owned by `ctx.egress`. */
export interface DnsForwarderHandle {
  /** Bound Unix socket path. */
  readonly endpoint: DnsForwarderEndpointInfo
  /**
   * Close the listener and every connection, await all in-flight query handlers, and unlink the socket.
   * @returns resolution once the socket is closed.
   */
  close(): Promise<void>
}

/**
 * Start a DNS forwarder enforcing egress policy on every query. The socket carries DNS over a stream: each message
 * is a two-byte big-endian length followed by the DNS packet (RFC 1035 section 4.2.2), many per connection, replies
 * in completion order. Denied queries receive `REFUSED` (`RCODE 5`); allowed queries return resolved A/AAAA records.
 * @param options - socket path and policy-enforcing resolver.
 * @returns bound endpoint info and quiescent close handle.
 */
export async function startDnsForwarder(options: DnsForwarderOptions): Promise<DnsForwarderHandle> {
  const inFlight = new Set<Promise<void>>()
  const sockets = new Set<Socket>()
  const shutdown = new AbortController()
  let closed = false

  const reply = (socket: Socket, payload: Buffer, onBackpressure: () => void): void => {
    if (socket.destroyed) return
    if (socket.writableLength + 2 + payload.length > options.maxPendingBytes) {
      socket.destroy()
      return
    }
    const frame = Buffer.alloc(2 + payload.length)
    frame.writeUInt16BE(payload.length, 0)
    payload.copy(frame, 2)
    if (!socket.write(frame)) onBackpressure()
  }

  const handleMessage = async (socket: Socket, msg: Buffer, onBackpressure: () => void): Promise<void> => {
    const query = parseDnsQueryPacket(msg)
    if (query === undefined) {
      reply(socket, buildDnsErrorResponse(msg, undefined, DNS_RCODE_FORMERR), onBackpressure)
      return
    }
    try {
      const addresses = await options.resolve(query.hostname, shutdown.signal)
      if (closed) return
      reply(socket, buildDnsAnswerResponse(msg, query, addresses, options.ttlSeconds), onBackpressure)
    } catch (error: unknown) {
      if (closed) return
      const isDenied = typeof error === 'object' && error !== null && 'code' in error && error.code === 'EGRESS_DENIED'
      reply(socket, buildDnsErrorResponse(msg, query, isDenied ? DNS_RCODE_REFUSED : DNS_RCODE_SERVFAIL), onBackpressure)
    }
  }

  const server = createServer((socket) => {
    if (sockets.size >= options.maxConnections) {
      socket.destroy()
      return
    }
    sockets.add(socket)
    socket.setTimeout(options.idleTimeoutMs, () => { socket.destroy() })
    socket.on('error', () => { socket.destroy() })
    socket.on('close', () => { sockets.delete(socket) })
    let pending: Buffer = Buffer.alloc(0)
    let socketInFlight = 0
    let backpressured = false

    const pauseForBackpressure = (): void => {
      backpressured = true
      socket.pause()
    }

    const resumeIfReady = (): void => {
      if (!socket.destroyed && !backpressured && socketInFlight < options.maxInFlightPerSocket) {
        socket.resume()
      }
    }

    const drainPending = (): void => {
      while (!socket.destroyed && !backpressured && socketInFlight < options.maxInFlightPerSocket && pending.length >= 2) {
        const length = pending.readUInt16BE(0)
        if (length < DNS_HEADER_LEN || length > options.maxMessageBytes) {
          socket.destroy()
          return
        }
        if (pending.length < 2 + length) break
        // Copy out exact message and remainder so an oversized chunk slab is not pinned in memory.
        const message = Buffer.from(pending.subarray(2, 2 + length))
        pending = pending.length === 2 + length ? Buffer.alloc(0) : Buffer.from(pending.subarray(2 + length))
        socketInFlight += 1
        const task = handleMessage(socket, message, pauseForBackpressure).finally(() => {
          inFlight.delete(task)
          socketInFlight -= 1
          if (!socket.destroyed) {
            drainPending()
            resumeIfReady()
          }
        })
        inFlight.add(task)
      }
      if (!socket.destroyed && (backpressured || socketInFlight >= options.maxInFlightPerSocket)) {
        socket.pause()
      }
    }

    socket.on('drain', () => {
      backpressured = false
      drainPending()
      resumeIfReady()
    })

    socket.on('data', (chunk: Buffer) => {
      if (pending.length + chunk.length > options.maxPendingBytes) {
        socket.destroy()
        return
      }
      pending = pending.length === 0 ? Buffer.from(chunk) : Buffer.concat([pending, chunk])
      drainPending()
    })
  })

  await rm(options.socketPath, { force: true })
  await listenServer(server, options.socketPath)
  await chmodUnixSocket(options.socketPath)

  let closing: Promise<void> | undefined
  return {
    endpoint: { socketPath: options.socketPath },
    close(): Promise<void> {
      if (closing !== undefined) return closing
      closed = true
      shutdown.abort(new Error('DNS forwarder closed.'))
      closing = (async () => {
        await new Promise<void>((resolve) => {
          server.close(() => { resolve() })
          for (const socket of [...sockets]) socket.destroy()
        })
        await Promise.allSettled([...inFlight])
        await rm(options.socketPath, { force: true })
      })()
      return closing
    },
  }
}
