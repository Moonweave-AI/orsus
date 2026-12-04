/**
 * Clients that reach the egress listeners the way a process in an environment does: over the loopback TCP port of a
 * relay (see `loopback-relay.ts`) that forwards to the Host Unix socket, never through the socket path itself.
 */

import { request as httpRequest } from 'node:http'
import { connect as netConnect, type Socket } from 'node:net'
import { connect as tlsConnect } from 'node:tls'

/** Status line, body, and TLS peer evidence of one reply. */
export interface RelayReply {
  readonly statusCode: number
  readonly body: string
  /** SHA-256 fingerprint of the certificate the peer presented, or empty when no TLS session was established. */
  readonly peerFingerprint256: string
}

function splitReply(raw: string): { statusCode: number; body: string } {
  const split = raw.indexOf('\r\n\r\n')
  const head = split === -1 ? raw : raw.slice(0, split)
  return { statusCode: Number(head.split(' ')[1] ?? 0), body: split === -1 ? '' : raw.slice(split + 4) }
}

async function openConnectTunnel(proxyPort: number, authority: string): Promise<{ socket: Socket; reply: RelayReply | undefined }> {
  return await new Promise((resolve, reject) => {
    const socket = netConnect({ host: '127.0.0.1', port: proxyPort }, () => {
      socket.write(`CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\n\r\n`)
    })
    let buffered = Buffer.alloc(0)
    const onData = (chunk: Buffer): void => {
      buffered = Buffer.concat([buffered, chunk])
      const headerEnd = buffered.indexOf('\r\n\r\n')
      if (headerEnd === -1) return
      socket.removeListener('data', onData)
      const head = buffered.subarray(0, headerEnd).toString('latin1')
      if (Number(head.split(' ')[1] ?? 0) === 200) {
        resolve({ socket, reply: undefined })
        return
      }
      const chunks: Buffer[] = [buffered.subarray(headerEnd + 4)]
      socket.on('data', (rest: Buffer) => { chunks.push(rest) })
      socket.once('close', () => {
        resolve({ socket, reply: { statusCode: Number(head.split(' ')[1] ?? 0), body: Buffer.concat(chunks).toString('utf8'), peerFingerprint256: '' } })
      })
    }
    socket.on('data', onData)
    socket.once('error', reject)
  })
}

/**
 * Fetch `path` over HTTPS through a `CONNECT` tunnel on the proxy relay, verifying the upstream certificate end to end.
 * @param proxyPort - loopback port of the forward-proxy relay.
 * @param connectAuthority - `host:port` named in the `CONNECT` line.
 * @param sniHost - server name sent in the TLS ClientHello.
 * @param caPem - the only certificate authority the client trusts.
 * @param path - request path.
 * @returns the proxy's refusal when the tunnel is refused, otherwise the upstream reply with its certificate fingerprint;
 *   rejects when the TLS session fails.
 */
export async function httpsGetViaProxyRelay(
  proxyPort: number,
  connectAuthority: string,
  sniHost: string,
  caPem: string,
  path = '/',
): Promise<RelayReply> {
  const tunnel = await openConnectTunnel(proxyPort, connectAuthority)
  if (tunnel.reply !== undefined) return tunnel.reply
  return await new Promise((resolve, reject) => {
    const tls = tlsConnect({ socket: tunnel.socket, servername: sniHost, ca: [caPem], rejectUnauthorized: true })
    tls.once('secureConnect', () => {
      const fingerprint = tls.getPeerCertificate().fingerprint256 ?? ''
      tls.write(`GET ${path} HTTP/1.1\r\nHost: ${sniHost}\r\nConnection: close\r\n\r\n`)
      const chunks: Buffer[] = []
      tls.on('data', (chunk: Buffer) => { chunks.push(chunk) })
      tls.on('end', () => { resolve({ ...splitReply(Buffer.concat(chunks).toString('utf8')), peerFingerprint256: fingerprint }) })
    })
    tls.once('error', reject)
  })
}

/**
 * Send an absolute-URI HTTP request through the proxy relay.
 * @param proxyPort - loopback port of the forward-proxy relay.
 * @param method - HTTP method.
 * @param url - absolute `http://` URL.
 * @param body - optional request body.
 * @returns the reply.
 */
export async function httpViaProxyRelay(proxyPort: number, method: string, url: string, body = ''): Promise<RelayReply> {
  return await new Promise((resolve, reject) => {
    const socket = netConnect({ host: '127.0.0.1', port: proxyPort }, () => {
      socket.write(`${method} ${url} HTTP/1.1\r\nHost: ${new URL(url).host}\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`)
    })
    const chunks: Buffer[] = []
    socket.on('data', (chunk: Buffer) => { chunks.push(chunk) })
    socket.once('close', () => { resolve({ ...splitReply(Buffer.concat(chunks).toString('utf8')), peerFingerprint256: '' }) })
    socket.once('error', reject)
  })
}

/**
 * Call the credential gateway through its relay.
 * @param gatewayPort - loopback port of the gateway relay.
 * @param path - request path `/<service>/...`.
 * @param method - HTTP method.
 * @param body - optional request body.
 * @returns status code and body.
 */
export async function gatewayViaRelay(
  gatewayPort: number,
  path: string,
  method = 'GET',
  body = '',
): Promise<{ statusCode: number; body: string }> {
  return await new Promise((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port: gatewayPort, path, method, headers: { 'content-length': String(Buffer.byteLength(body)) } }, (res) => {
      const chunks: Buffer[] = []
      res.on('data', (chunk: Buffer) => { chunks.push(chunk) })
      res.on('end', () => { resolve({ statusCode: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }) })
    })
    req.on('error', reject)
    req.end(body)
  })
}

/**
 * Ask the DNS forwarder relay for an A record.
 * @param dnsPort - loopback port of the DNS relay (stream framing).
 * @param packet - DNS query packet without the two-byte length prefix.
 * @returns the reply packet without its length prefix.
 */
export async function askDnsRelay(dnsPort: number, packet: Buffer): Promise<Buffer> {
  return await new Promise((resolve, reject) => {
    const socket = netConnect({ host: '127.0.0.1', port: dnsPort }, () => {
      const frame = Buffer.alloc(2 + packet.length)
      frame.writeUInt16BE(packet.length, 0)
      packet.copy(frame, 2)
      socket.write(frame)
    })
    let pending: Buffer = Buffer.alloc(0)
    socket.on('data', (chunk: Buffer) => {
      pending = Buffer.concat([pending, chunk])
      if (pending.length < 2 || pending.length < 2 + pending.readUInt16BE(0)) return
      socket.destroy()
      resolve(pending.subarray(2, 2 + pending.readUInt16BE(0)))
    })
    socket.once('close', () => { reject(new Error('DNS relay closed before a reply')) })
    socket.once('error', reject)
  })
}
