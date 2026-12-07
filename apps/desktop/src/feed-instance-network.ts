/** HTTPS tunneling for one public instance without a second DNS lookup by Chromium. */
import { createServer } from 'node:http'
import { connect, type TcpNetConnectOpts } from 'node:net'
import type { Duplex } from 'node:stream'
import { createPinnedLookup, resolvePublicAddresses } from '@moonweaveai/cantilune-web-fetch-http'
import { feedInstanceOrigin } from './feed-instance-origin.ts'

/** One loopback-only proxy with no direct connection fallback. */
export interface FeedInstanceNetwork {
  proxyRules: string
  close(): Promise<void>
}

interface NetworkDependencies {
  resolve: typeof resolvePublicAddresses
  connect(options: TcpNetConnectOpts): Duplex
}

/**
 * Resolve the complete instance address set, then start a private CONNECT listener.
 * @param origin - Validated exact HTTPS instance origin.
 * @param signal - Cancellation of DNS resolution or listener startup.
 * @param dependencies - Resolver and dialer, replaceable by owned transport fixtures.
 * @returns Proxy rule and cleanup that destroys both ends of every tunnel.
 */
export async function openFeedInstanceNetwork(
  origin: string, signal: AbortSignal, dependencies: NetworkDependencies = { resolve: resolvePublicAddresses, connect },
): Promise<FeedInstanceNetwork> {
  if (feedInstanceOrigin(origin) !== origin) throw new Error('Invalid feed instance origin')
  const hostname = new URL(origin).hostname
  const addresses = await dependencies.resolve(hostname, signal)
  signal.throwIfAborted()
  const lookup = createPinnedLookup(addresses)
  const authority = `${hostname}:443`
  const sockets = new Set<Duplex>()
  const server = createServer((_request, response) => { response.writeHead(405); response.end() })
  const track = (socket: Duplex) => {
    sockets.add(socket)
    socket.once('close', () => { sockets.delete(socket) })
  }
  server.on('connection', track)

  let closing: Promise<void> | undefined
  const close = (): Promise<void> => {
    closing ??= new Promise<void>((resolve) => {
      server.close(() => { resolve() })
      for (const socket of sockets) socket.destroy()
    })
    return closing
  }
  server.on('connect', (request, downstream, head) => {
    if (closing || request.url !== authority) {
      downstream.destroy()
      return
    }
    const upstream = dependencies.connect({ host: hostname, port: 443, lookup, autoSelectFamily: true })
    track(upstream)
    const stop = () => { downstream.destroy(); upstream.destroy() }
    downstream.once('error', stop)
    downstream.once('close', stop)
    upstream.once('error', stop)
    upstream.once('close', stop)
    upstream.once('connect', () => {
      if (downstream.destroyed) {
        stop()
        return
      }
      downstream.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      if (head.length) upstream.write(head)
      downstream.pipe(upstream).pipe(downstream)
    })
  })

  const cancel = () => { void close() }
  signal.addEventListener('abort', cancel, { once: true })
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.once('close', () => { reject(new Error('Feed instance proxy stopped before listening')) })
      server.listen(0, '127.0.0.1', () => {
        server.removeListener('error', reject)
        server.on('error', cancel)
        resolve()
      })
    })
    signal.throwIfAborted()
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Feed instance proxy did not bind')
    return { proxyRules: `http://127.0.0.1:${address.port}`, close }
  } catch (error) {
    await close()
    throw error
  } finally {
    signal.removeEventListener('abort', cancel)
  }
}
