/**
 * SOCKS5 CONNECT handshake (RFC 1928, RFC 1929). An address literal is sent as an address, anything else as a name the
 * proxy resolves.
 * @module @moonweaveai/orsus-http-proxy/socks
 */
// A namespace import, so that the browser-worker runtime's partial `node:net` still loads this module.
import * as net from 'node:net'
import type { Socket } from 'node:net'

/**
 * Encode an address that `isIP` accepted as IPv6, including `::` compression and an embedded dotted IPv4 tail.
 * @param addr - IPv6 address literal without brackets or zone.
 * @returns its 16 bytes.
 */
export function encodeIpv6Bytes(addr: string): Buffer {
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

function destination(host: string): Buffer {
  const version = net.isIP(host)
  if (version === 4) return Buffer.from([1, ...host.split('.').map(Number)])
  if (version === 6) return Buffer.concat([Buffer.from([4]), encodeIpv6Bytes(host)])
  const name = Buffer.from(host)
  return Buffer.concat([Buffer.from([3, name.length]), name])
}

/**
 * Open a tunnel to `host:port` through a SOCKS5 proxy.
 * @param proxy - `socks:`, `socks5:` or `socks5h:` URL, optionally with a username and password.
 * @param host - destination name or address without brackets.
 * @param port - destination port.
 * @param signal - abandons the handshake and destroys the connection.
 * @returns the connected tunnel.
 * @throws Error when the proxy is unreachable or refuses.
 */
export async function socksConnect(proxy: URL, host: string, port: number, signal: AbortSignal): Promise<Socket> {
  signal.throwIfAborted()
  const socket = net.connect({ host: proxy.hostname.replace(/^\[|\]$/gu, ''), port: Number(proxy.port || 1080) })
  const abort = (): void => { socket.destroy(new Error('SOCKS handshake abandoned.')) }
  signal.addEventListener('abort', abort, { once: true })
  let fail: (error: Error) => void = () => undefined
  const failed = new Promise<never>((_resolve, reject) => { fail = reject })
  // The listener stays: a reset after the handshake must not become an uncaught error.
  socket.on('error', (error) => { fail(error) })
  socket.once('close', () => { fail(new Error('The SOCKS proxy closed the connection.')) })
  const read = async (length: number): Promise<Buffer> => {
    for (;;) {
      const chunk: unknown = socket.read(length)
      if (Buffer.isBuffer(chunk) && chunk.length === length) return chunk
      await Promise.race([failed, new Promise<void>((resolve) => { socket.once('readable', () => { resolve() }) })])
    }
  }
  try {
    const user = Buffer.from(decodeURIComponent(proxy.username))
    const password = Buffer.from(decodeURIComponent(proxy.password))
    const authenticated = user.length > 0 || password.length > 0
    socket.write(Buffer.from([5, 1, authenticated ? 2 : 0]))
    const [version, method] = await read(2)
    if (version !== 5 || method !== (authenticated ? 2 : 0)) throw new Error('The SOCKS proxy refused the sign-in method.')
    if (authenticated) {
      socket.write(Buffer.concat([Buffer.from([1, user.length]), user, Buffer.from([password.length]), password]))
      if ((await read(2))[1] !== 0) throw new Error('The SOCKS proxy refused the sign-in.')
    }
    socket.write(Buffer.concat([Buffer.from([5, 1, 0]), destination(host), Buffer.from([port >> 8, port & 0xff])]))
    const [, reply, , type] = await read(4)
    if (reply !== 0) throw new Error(`The SOCKS proxy refused the destination (${String(reply)}).`)
    const rest = type === 1 ? 4 : type === 4 ? 16 : (await read(1))[0] ?? 0
    await read(rest + 2)
    return socket
  } catch (error) {
    socket.destroy()
    throw error
  } finally {
    signal.removeEventListener('abort', abort)
  }
}
