#!/usr/bin/env node
// Egress relay: the first process of an environment container. It listens on the container's own loopback
// (127.0.0.1) and forwards each port to a Unix socket in the mounted egress directory, so the Host serves egress
// without any Host or bridge listener. Uses Node built-ins only.
//
// Routes are arguments of the form <kind>:<port>=<socket path>:
//   tcp:3128=/run/cantilune-egress/p.sock   copy each TCP connection to a connection of the Unix stream socket.
//   dns:5353=/run/cantilune-egress/d.sock   receive UDP datagrams, send each to the socket as one DNS message with
//                                           a two-byte big-endian length prefix (RFC 1035 section 4.2.2), and
//                                           return the framed reply as one datagram.

import { createSocket } from 'node:dgram'
import { createConnection, createServer } from 'node:net'
import { pathToFileURL } from 'node:url'

const LOOPBACK = '127.0.0.1'
const DNS_QUERY_TIMEOUT_MS = 5000
const DNS_MAX_IN_FLIGHT = 64
const TCP_IDLE_TIMEOUT_MS = 300_000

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

async function startTcpRoute(route, idleTimeoutMs) {
  const sockets = new Set()
  const server = createServer({ allowHalfOpen: true }, (client) => {
    const upstream = createConnection({ path: route.socket, allowHalfOpen: true })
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

async function startDnsRoute(route) {
  const udp = createSocket('udp4')
  const exchanges = new Set()
  udp.on('error', () => undefined)
  udp.on('message', (query, remote) => {
    if (exchanges.size >= DNS_MAX_IN_FLIGHT || query.length === 0 || query.length > 0xffff) return
    const upstream = createConnection(route.socket)
    exchanges.add(upstream)
    let pending = Buffer.alloc(0)
    const finish = () => { exchanges.delete(upstream); upstream.destroy() }
    upstream.setTimeout(DNS_QUERY_TIMEOUT_MS, finish)
    upstream.on('error', finish)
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

/**
 * Start every route.
 * @param {readonly { kind: 'tcp' | 'dns', port: number, socket: string }[]} routes
 * @param {{ readonly tcpIdleTimeoutMs?: number | undefined }} [options]
 * @returns {Promise<{ readonly ports: readonly number[], close(): Promise<void> }>} handle exposing bound ports and stopping every listener; rejects after closing started ones when a port cannot be bound.
 */
export async function startRelay(routes, options = {}) {
  const idleTimeoutMs = options.tcpIdleTimeoutMs ?? TCP_IDLE_TIMEOUT_MS
  const started = []
  try {
    for (const route of routes) {
      started.push(await (route.kind === 'tcp' ? startTcpRoute(route, idleTimeoutMs) : startDnsRoute(route)))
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

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await startRelay(parseRoutes(process.argv.slice(2)))
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
    process.exit(1)
  }
}
