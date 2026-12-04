/** Test stand-in for the container side of an egress attachment: a loopback TCP port forwarded to a Unix socket. */

import { createConnection, createServer, type AddressInfo, type Server, type Socket } from 'node:net'

/** A running forward from `127.0.0.1:<port>` to a Unix socket. */
export interface LoopbackRelay {
  readonly port: number
  close(): Promise<void>
}

/**
 * Forward each TCP connection of a loopback port to a Unix socket. Passing port `0` binds an ephemeral port
 * atomically so tests never probe-then-close a port.
 * @param socketPath - Unix socket path, or getter resolved when a connection arrives.
 * @param port - loopback port to listen on; defaults to `0` (OS-assigned ephemeral port).
 * @returns the relay with its bound port; `close()` stops listening and destroys its connections.
 */
export async function startLoopbackRelay(
  socketPath: string | (() => string),
  port: number = 0,
): Promise<LoopbackRelay> {
  const sockets = new Set<Socket>()
  const server: Server = createServer({ allowHalfOpen: true }, (client) => {
    const target = typeof socketPath === 'function' ? socketPath() : socketPath
    const upstream = createConnection({ path: target, allowHalfOpen: true })
    const destroyBoth = (): void => {
      client.destroy()
      upstream.destroy()
    }
    sockets.add(client)
    sockets.add(upstream)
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
  await new Promise<void>((resolve) => { server.listen(port, '127.0.0.1', () => { resolve() }) })
  const boundPort = (server.address() as AddressInfo).port
  return {
    port: boundPort,
    close: async () => {
      for (const socket of sockets) socket.destroy()
      await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
    },
  }
}
