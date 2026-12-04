#!/usr/bin/env node
// Egress relay. It listens on the container's own loopback (127.0.0.1) and forwards each port to the Host's egress
// listeners, so the Host serves egress without any Host or bridge listener. Uses Node built-ins only.
//
// Routes are arguments of the form <kind>:<port>=<socket path>:
//   tcp:3128=/run/cantilune-egress/p.sock   copy each TCP connection to a connection of the Unix stream socket.
//   dns:5353=/run/cantilune-egress/d.sock   receive UDP datagrams, send each to the socket as one DNS message with
//                                           a two-byte big-endian length prefix (RFC 1035 section 4.2.2), and
//                                           return the framed reply as one datagram.
//
// Socket mode (default): the relay is the container's first process and connects to the Unix sockets of a bind
// mount shared with the Host. That works only where the container and the Host share a kernel.
//
// Tunnel mode (`--tunnel --max-streams=<n> --window=<bytes> <routes>`): the Host runs the relay in an Engine exec and
// no socket is mounted. Every connection accepted on a route becomes one sub-stream of a framed tunnel on stdin and
// stdout, and the Host hands the sub-stream to the listener of the route's socket. Frame: type (1 byte), stream id
// (4 bytes, big-endian), payload length (4 bytes, big-endian), payload. The relay opens streams with increasing ids from 1.
//   OPEN   relay to Host   payload: route index (2 bytes); the route's socket path is the Host's own table entry.
//   DATA   both            payload: at most 16384 bytes, within the sender's credit for the stream.
//   END    both            the sender writes no more; the other direction stays open (half-close).
//   RESET  both            abort the stream; frames of the id that are still in flight are ignored.
//   WINDOW both            payload: bytes (4 bytes) the receiver has consumed, returned to the sender as credit.
//   READY  relay to Host   id 0; every listener is bound.
// Each side may have `--window` bytes of DATA per stream outstanding, so buffers stay bounded; stdin ending stops the relay.

import { createSocket } from 'node:dgram'
import { createConnection, createServer } from 'node:net'
import { Duplex } from 'node:stream'
import { pathToFileURL } from 'node:url'

const LOOPBACK = '127.0.0.1'
const DNS_QUERY_TIMEOUT_MS = 5000
const DNS_MAX_IN_FLIGHT = 64
const TCP_IDLE_TIMEOUT_MS = 300_000
export const FRAME_HEADER_BYTES = 9
export const FRAME_MAX_PAYLOAD_BYTES = 16_384
const MAX_STREAM_ID = 0xffff_ffff
export const FRAME = { OPEN: 1, DATA: 2, END: 3, RESET: 4, WINDOW: 5, READY: 6 }

/**
 * Parse relay route arguments.
 * @param {readonly string[]} argv
 * @returns {{ kind: 'tcp' | 'dns', port: number, socket: string }[]}
 */
export function parseRoutes(argv) {
  if (argv.length === 0) throw new Error('egress relay: no routes given')
  return argv.map((argument) => {
    const match = /^(tcp|dns):(\d{1,5})=(\/.+)$/u.exec(argument)
    const port = match === null ? 0 : Number(match[2])
    if (match === null || port < 1 || port > 65_535) throw new Error(`egress relay: invalid route "${argument}"`)
    return { kind: match[1], port, socket: match[3] }
  })
}

function listen(server, port) {
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, LOOPBACK, () => {
      server.removeListener('error', reject)
      const address = server.address()
      resolve(typeof address === 'object' && address !== null ? address.port : port)
    })
  })
}

async function startTcpRoute(route, index, idleTimeoutMs, connect) {
  const sockets = new Set()
  const server = createServer({ allowHalfOpen: true }, (client) => {
    const upstream = connect(route, index)
    if (upstream === undefined) {
      client.destroy()
      return
    }
    const destroyBoth = () => {
      client.destroy()
      upstream.destroy()
    }
    sockets.add(client)
    sockets.add(upstream)
    client.setTimeout(idleTimeoutMs, destroyBoth)
    upstream.setTimeout(idleTimeoutMs, destroyBoth)
    client.on('error', destroyBoth)
    upstream.on('error', () => {
      upstream.destroy()
      if (!client.writableEnded) {
        if (client.bytesWritten > 0) client.end()
        else client.destroy()
      }
    })
    client.on('close', () => {
      sockets.delete(client)
      upstream.destroy()
    })
    upstream.on('close', () => {
      sockets.delete(upstream)
      if (!client.writableEnded) {
        if (client.bytesWritten > 0) client.end()
        else client.destroy()
      }
    })
    client.pipe(upstream)
    upstream.pipe(client)
  })
  const port = await listen(server, route.port)
  return {
    port,
    stop: async () => {
      for (const socket of sockets) socket.destroy()
      await new Promise((resolve) => { server.close(() => { resolve() }) })
    },
  }
}

async function startDnsRoute(route, index, connect) {
  const udp = createSocket('udp4')
  const exchanges = new Set()
  udp.on('error', () => undefined)
  udp.on('message', (query, remote) => {
    if (exchanges.size >= DNS_MAX_IN_FLIGHT || query.length === 0 || query.length > 0xffff) return
    const upstream = connect(route, index)
    if (upstream === undefined) return
    exchanges.add(upstream)
    let pending = Buffer.alloc(0)
    const finish = () => { exchanges.delete(upstream); upstream.destroy() }
    upstream.setTimeout(DNS_QUERY_TIMEOUT_MS, finish)
    upstream.on('error', finish)
    upstream.on('end', finish)
    upstream.on('close', finish)
    upstream.on('connect', () => {
      const frame = Buffer.alloc(2 + query.length)
      frame.writeUInt16BE(query.length, 0)
      query.copy(frame, 2)
      upstream.write(frame)
    })
    upstream.on('data', (chunk) => {
      pending = Buffer.concat([pending, chunk])
      if (pending.length < 2 || pending.length < 2 + pending.readUInt16BE(0)) return
      udp.send(pending.subarray(2, 2 + pending.readUInt16BE(0)), remote.port, remote.address, () => undefined)
      finish()
    })
  })
  const port = await new Promise((resolve, reject) => {
    udp.once('error', reject)
    udp.bind(route.port, LOOPBACK, () => {
      udp.removeListener('error', reject)
      resolve(udp.address().port)
    })
  })
  return {
    port,
    stop: async () => {
      for (const socket of exchanges) socket.destroy()
      await new Promise((resolve) => { udp.close(() => { resolve() }) })
    },
  }
}

/** Connect a route to the Unix socket named by its path. */
function connectSocket(route) {
  return createConnection({ path: route.socket, allowHalfOpen: true })
}

/**
 * Start every route.
 * @param {readonly { kind: 'tcp' | 'dns', port: number, socket: string }[]} routes
 * @param {{ readonly tcpIdleTimeoutMs?: number | undefined, readonly connect?: ((route: object, index: number) => import('node:stream').Duplex | undefined) | undefined }} [options] `connect` replaces the Unix-socket connection of a route; `undefined` refuses the connection.
 * @returns {Promise<{ readonly ports: readonly number[], close(): Promise<void> }>} handle exposing bound ports and stopping every listener; rejects after closing started ones when a port cannot be bound.
 */
export async function startRelay(routes, options = {}) {
  const idleTimeoutMs = options.tcpIdleTimeoutMs ?? TCP_IDLE_TIMEOUT_MS
  const connect = options.connect ?? connectSocket
  const started = []
  try {
    for (const [index, route] of routes.entries()) {
      started.push(await (route.kind === 'tcp' ? startTcpRoute(route, index, idleTimeoutMs, connect) : startDnsRoute(route, index, connect)))
    }
  } catch (error) {
    await Promise.allSettled(started.map(item => item.stop()))
    throw error
  }
  return {
    ports: Object.freeze(started.map(item => item.port)),
    close: async () => { await Promise.allSettled(started.map(item => item.stop())) },
  }
}

/**
 * Encode one tunnel frame.
 * @param {number} type one of the FRAME types.
 * @param {number} id stream id; 0 for READY.
 * @param {Buffer} [payload] at most 16384 bytes.
 * @returns {Buffer} the frame.
 */
export function encodeFrame(type, id, payload = Buffer.alloc(0)) {
  const frame = Buffer.allocUnsafe(FRAME_HEADER_BYTES + payload.length)
  frame.writeUInt8(type, 0)
  frame.writeUInt32BE(id, 1)
  frame.writeUInt32BE(payload.length, 5)
  payload.copy(frame, FRAME_HEADER_BYTES)
  return frame
}

/** Incremental frame parser; buffers at most one header and one maximum payload. */
export class FrameDecoder {
  #buffer = Buffer.alloc(0)

  /**
   * Feed bytes and report each complete frame.
   * @param {Buffer} chunk
   * @param {(type: number, id: number, payload: Buffer) => void} onFrame
   * @returns {string | undefined} a problem description when a frame announces a payload over the maximum; the decoder is unusable afterwards.
   */
  push(chunk, onFrame) {
    this.#buffer = this.#buffer.length === 0 ? chunk : Buffer.concat([this.#buffer, chunk])
    while (this.#buffer.length >= FRAME_HEADER_BYTES) {
      const length = this.#buffer.readUInt32BE(5)
      if (length > FRAME_MAX_PAYLOAD_BYTES) return 'frame payload too long'
      if (this.#buffer.length < FRAME_HEADER_BYTES + length) return undefined
      const type = this.#buffer.readUInt8(0)
      const id = this.#buffer.readUInt32BE(1)
      const payload = Buffer.from(this.#buffer.subarray(FRAME_HEADER_BYTES, FRAME_HEADER_BYTES + length))
      this.#buffer = this.#buffer.subarray(FRAME_HEADER_BYTES + length)
      onFrame(type, id, payload)
    }
    return undefined
  }
}

/** One sub-stream of the tunnel, shaped like the Unix-socket connection the relay otherwise makes. */
class TunnelStream extends Duplex {
  #mux
  #id
  #windowBytes
  #credit
  #owed = 0
  #resumeWrite
  #localEnded = false
  #remoteEnded = false
  #remoteReset = false
  #idle
  #idleTimer

  constructor(mux, id, windowBytes) {
    super({ allowHalfOpen: true })
    this.#mux = mux
    this.#id = id
    this.#windowBytes = windowBytes
    this.#credit = windowBytes
  }

  /** Same signature as `net.Socket#setTimeout`; closes the stream after `ms` without data in either direction. */
  setTimeout(ms, onTimeout) {
    this.#idle = ms > 0 ? { ms, onTimeout } : undefined
    this.#touch()
    return this
  }

  _write(chunk, _encoding, callback) {
    this.#touch()
    this.#send(chunk, 0, callback)
  }

  _final(callback) {
    this.#localEnded = true
    this.#mux.send(FRAME.END, this.#id)
    callback()
  }

  _read() {
    this.#grant()
  }

  _destroy(error, callback) {
    clearTimeout(this.#idleTimer)
    this.#mux.streams.delete(this.#id)
    // Both directions ended in order, or the Host reset the stream: nothing is left to tell it.
    if (!this.#remoteReset && !(this.#localEnded && this.#remoteEnded)) this.#mux.send(FRAME.RESET, this.#id)
    callback(error)
  }

  /** Deliver a DATA payload; a payload beyond the window resets the stream. */
  receive(payload) {
    this.#touch()
    this.#owed += payload.length
    if (this.#owed > this.#windowBytes) {
      this.destroy()
      return
    }
    if (this.push(payload)) this.#grant()
  }

  receiveEnd() {
    this.#remoteEnded = true
    this.push(null)
  }

  reset() {
    this.#remoteReset = true
    this.destroy()
  }

  addCredit(bytes) {
    this.#credit += bytes
    const resume = this.#resumeWrite
    this.#resumeWrite = undefined
    resume?.()
  }

  // Return consumed bytes as credit once half the window is owed, so the sender always keeps at least half a window.
  #grant() {
    if (this.#owed * 2 < this.#windowBytes) return
    const payload = Buffer.alloc(4)
    payload.writeUInt32BE(this.#owed, 0)
    this.#owed = 0
    this.#mux.send(FRAME.WINDOW, this.#id, payload)
  }

  #send(chunk, offset, callback) {
    let position = offset
    while (position < chunk.length) {
      if (this.#credit === 0) {
        this.#resumeWrite = () => { this.#send(chunk, position, callback) }
        return
      }
      const size = Math.min(FRAME_MAX_PAYLOAD_BYTES, this.#credit, chunk.length - position)
      this.#mux.send(FRAME.DATA, this.#id, chunk.subarray(position, position + size))
      this.#credit -= size
      position += size
    }
    callback()
  }

  #touch() {
    clearTimeout(this.#idleTimer)
    if (this.#idle === undefined) return
    const { ms, onTimeout } = this.#idle
    this.#idleTimer = setTimeout(onTimeout, ms)
    this.#idleTimer.unref()
  }
}

/** Multiplexes the relay's connections over one input and one output stream. */
class TunnelMux {
  streams = new Map()
  #input
  #output
  #maxStreams
  #windowBytes
  #nextId = 1
  #decoder = new FrameDecoder()
  #closed = Promise.withResolvers()

  constructor({ input, output, maxStreams, windowBytes }) {
    this.#input = input
    this.#output = output
    this.#maxStreams = maxStreams
    this.#windowBytes = windowBytes
    input.on('data', (chunk) => {
      const problem = this.#decoder.push(chunk, (type, id, payload) => { this.#receive(type, id, payload) })
      if (problem !== undefined) this.#closed.resolve()
    })
    input.on('end', () => { this.#closed.resolve() })
    input.on('error', () => { this.#closed.resolve() })
    output.on('error', () => { this.#closed.resolve() })
  }

  /** Resolves when the Host's end of the tunnel ended or sent a malformed frame. */
  get closed() {
    return this.#closed.promise
  }

  /** Open a stream to the route at `index`, or `undefined` when the stream limit is reached. */
  open(index) {
    if (this.#nextId > MAX_STREAM_ID) {
      // Ids are never reused; ending the relay lets the Host start a fresh one.
      this.#closed.resolve()
      return undefined
    }
    if (this.streams.size >= this.#maxStreams) return undefined
    const id = this.#nextId++
    const stream = new TunnelStream(this, id, this.#windowBytes)
    this.streams.set(id, stream)
    const route = Buffer.alloc(2)
    route.writeUInt16BE(index, 0)
    this.send(FRAME.OPEN, id, route)
    process.nextTick(() => { stream.emit('connect') })
    return stream
  }

  send(type, id, payload) {
    if (!this.#output.destroyed) this.#output.write(encodeFrame(type, id, payload))
  }

  close() {
    for (const stream of [...this.streams.values()]) stream.destroy()
    this.#closed.resolve()
  }

  #receive(type, id, payload) {
    const stream = this.streams.get(id)
    if (stream === undefined) return
    if (type === FRAME.DATA) stream.receive(payload)
    else if (type === FRAME.END) stream.receiveEnd()
    else if (type === FRAME.RESET) stream.reset()
    else if (type === FRAME.WINDOW && payload.length === 4) stream.addCredit(payload.readUInt32BE(0))
  }
}

/**
 * Run the routes through a framed tunnel instead of Unix sockets.
 * @param {readonly { kind: 'tcp' | 'dns', port: number, socket: string }[]} routes
 * @param {{ readonly input: import('node:stream').Readable, readonly output: import('node:stream').Writable, readonly maxStreams: number, readonly windowBytes: number, readonly tcpIdleTimeoutMs?: number | undefined }} options `input` and `output` carry the frames; at most `maxStreams` streams are open, each with `windowBytes` of DATA outstanding per direction.
 * @returns {Promise<{ readonly ports: readonly number[], readonly closed: Promise<void>, close(): Promise<void> }>} handle; `closed` resolves when the input ended; READY has been sent when this resolves.
 */
export async function startTunnelRelay(routes, options) {
  const mux = new TunnelMux(options)
  const relay = await startRelay(routes, { tcpIdleTimeoutMs: options.tcpIdleTimeoutMs, connect: (_route, index) => mux.open(index) })
  mux.send(FRAME.READY, 0)
  return {
    ports: relay.ports,
    closed: mux.closed,
    close: async () => {
      mux.close()
      await relay.close()
    },
  }
}

/**
 * Parse the options that precede the routes in tunnel mode.
 * @param {readonly string[]} argv arguments after `--tunnel`.
 * @returns {{ maxStreams: number, windowBytes: number, routes: string[] }}
 */
export function parseTunnelArguments(argv) {
  const [streams, window, ...routes] = argv
  const maxStreams = /^--max-streams=(\d{1,5})$/u.exec(streams ?? '')?.[1]
  const windowBytes = /^--window=(\d{1,9})$/u.exec(window ?? '')?.[1]
  if (maxStreams === undefined || Number(maxStreams) < 1) throw new Error('egress relay: --max-streams=<n> must come first and be at least 1')
  if (windowBytes === undefined || Number(windowBytes) < FRAME_MAX_PAYLOAD_BYTES) {
    throw new Error(`egress relay: --window=<bytes> must come second and be at least ${FRAME_MAX_PAYLOAD_BYTES}`)
  }
  return { maxStreams: Number(maxStreams), windowBytes: Number(windowBytes), routes }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [first, ...rest] = process.argv.slice(2)
    if (first === '--tunnel') {
      const { maxStreams, windowBytes, routes } = parseTunnelArguments(rest)
      const tunnel = await startTunnelRelay(parseRoutes(routes), { input: process.stdin, output: process.stdout, maxStreams, windowBytes })
      await tunnel.closed
      await tunnel.close()
      process.exit(0)
    }
    await startRelay(parseRoutes(process.argv.slice(2)))
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
    process.exit(1)
  }
}
