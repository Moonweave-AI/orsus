/** Test stand-in for the container side of an egress attachment: a loopback TCP port forwarded to a Unix socket. */

import { createConnection, createServer, type AddressInfo, type Server } from 'node:net'

/** A running forward from `127.0.0.1:<port>` to a Unix socket. */
export interface LoopbackRelay {
  readonly port: number
  close(): Promise<void>
}

/**
 * Pick a TCP port that is free on the loopback interface at the time of the call.
 * @returns the port number.
 */
export async function freeLoopbackPort(): Promise<number> {
  const probe = createServer()
  await new Promise<void>((resolve) => { probe.listen(0, '127.0.0.1', () => { resolve() }) })
  const { port } = probe.address() as AddressInfo
  await new Promise<void>((resolve) => { probe.close(() => { resolve() }) })
  return port
}

/**
 * Forward each TCP connection of a loopback port to a Unix socket.
 * @param port - loopback port to listen on.
 * @param socketPath - Unix socket to connect to.
 * @returns the relay; `close()` stops listening and destroys its connections.
 */
export async function startLoopbackRelay(port: number, socketPath: string): Promise<LoopbackRelay> {
  const sockets = new Set<import('node:net').Socket>()
  const server: Server = createServer((client) => {
    const upstream = createConnection(socketPath)
    for (const socket of [client, upstream]) {
      sockets.add(socket)
      socket.on('error', () => { client.destroy(); upstream.destroy() })
      socket.on('close', () => { sockets.delete(socket); client.destroy(); upstream.destroy() })
    }
    client.pipe(upstream)
    upstream.pipe(client)
  })
  await new Promise<void>((resolve) => { server.listen(port, '127.0.0.1', () => { resolve() }) })
  return {
    port,
    close: async () => {
      for (const socket of sockets) socket.destroy()
      await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
    },
  }
}
