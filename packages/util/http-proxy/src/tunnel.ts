/**
 * Tunnels for clients that open their own sockets, such as the `ws` package, which neither read a dispatcher nor the
 * system proxy.
 * @module @moonweaveai/orsus-http-proxy/tunnel
 */

// Namespace imports, so that the browser-worker runtime's partial modules still load this one.
import * as http from 'node:http'
import * as https from 'node:https'
import type { Socket } from 'node:net'
import * as tls from 'node:tls'
import { proxyRouteFor, refreshProxyRoute } from './install.ts'
import { socksConnect } from './socks.ts'

const unbracketed = (host: string): string => host.replace(/^\[|\]$/gu, '')

/** Ask an HTTP proxy for a tunnel with `CONNECT`. */
async function httpConnect(proxy: URL, authority: string, signal: AbortSignal): Promise<Socket> {
  const send = proxy.protocol === 'https:' ? https.request : http.request
  const sign = proxy.username === ''
    ? {}
    : { 'proxy-authorization': `Basic ${Buffer.from(`${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`).toString('base64')}` }
  return await new Promise<Socket>((resolve, reject) => {
    const request = send({
      agent: false, method: 'CONNECT', hostname: unbracketed(proxy.hostname),
      port: Number(proxy.port || (proxy.protocol === 'https:' ? 443 : 80)), path: authority, headers: { host: authority, ...sign }, signal,
    })
    request.once('error', reject)
    request.once('connect', (response, socket: Socket, head: Buffer) => {
      if (response.statusCode === 200) {
        if (head.length > 0) socket.unshift(head)
        resolve(socket)
        return
      }
      socket.destroy()
      reject(new Error(`The proxy refused the tunnel (status ${String(response.statusCode)}).`))
    })
    request.end()
  })
}

/**
 * Open the connection for one WebSocket through the installed proxy.
 * @param url - `ws:` or `wss:` address of the server.
 * @param signal - ends the attempt to open the tunnel; it does not close an opened one.
 * @returns the connected socket, with TLS for `wss:`, or `undefined` when the address is reached directly.
 * @throws Error when the proxy cannot be reached or refuses.
 */
export async function proxiedSocket(url: URL, signal: AbortSignal): Promise<Socket | undefined> {
  const secure = url.protocol === 'wss:'
  // The policy is written for requests: a WebSocket takes the way of the request that opens it.
  const opening = new URL(url)
  opening.protocol = secure ? 'https:' : 'http:'
  await refreshProxyRoute()
  const route = proxyRouteFor(opening)
  if (!route.proxied) return undefined
  const host = unbracketed(url.hostname)
  const port = Number(url.port || (secure ? 443 : 80))
  const proxy = new URL(route.proxy)
  const socket = proxy.protocol.startsWith('socks')
    ? await socksConnect(proxy, host, port, signal)
    : await httpConnect(proxy, `${url.hostname}:${String(port)}`, signal)
  return secure ? tls.connect({ socket, servername: host }) : socket
}
