/**
 * Make the Windows proxy reachable for an installation inside WSL2. A proxy on the Windows loopback address is
 * reachable as it is with mirrored networking; with the default NAT networking a relay listens on the Windows address
 * of the WSL network until the installation ends. Every WSL2 distribution shares that network and its address, so the
 * relay is told apart by a secret made for this one installation: it serves only a client that signs in with it.
 * @module @moonweaveai/orsus-experimental-environment-docker/wsl-proxy
 */
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer as createHttpServer, request as httpRequest, type IncomingHttpHeaders } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { connect, createServer, isIPv4, type AddressInfo, type Server, type Socket } from 'node:net'
import type { Duplex } from 'node:stream'

/** The proxy as a program inside the distribution reaches it. */
export interface WslProxy {
  /** Variables for that program. */
  readonly env: Readonly<Record<string, string>>
  /** Close the relay, when one was opened. */
  close(): Promise<void>
}

/** Runs one shell command inside the distribution. */
export type WslShell = (argv: readonly string[]) => Promise<{ readonly code: number; readonly output: string }>

const DEFAULT_PORTS: Readonly<Record<string, number>> = { 'http:': 80, 'https:': 443 }
const USER = 'orsus'

function variables(url: string): Readonly<Record<string, string>> {
  return { http_proxy: url, https_proxy: url }
}

function same(given: Buffer, expected: Buffer): boolean {
  return given.length === expected.length && timingSafeEqual(given, expected)
}

type Track = <T extends Duplex>(socket: T) => T

/** An HTTP proxy that requires the secret and passes each request on to the person's HTTP proxy. */
function httpRelay(upstream: URL, port: number, host: string, secret: string, track: Track): Server {
  const expected = Buffer.from('Basic ' + Buffer.from(`${USER}:${secret}`).toString('base64'))
  const own = upstream.username === '' && upstream.password === ''
    ? undefined
    : 'Basic ' + Buffer.from(decodeURIComponent(upstream.username) + ':' + decodeURIComponent(upstream.password)).toString('base64')
  const signedIn = (headers: IncomingHttpHeaders): boolean => same(Buffer.from(headers['proxy-authorization'] ?? ''), expected)
  const forwarded = (headers: IncomingHttpHeaders): IncomingHttpHeaders => {
    const { 'proxy-authorization': _secret, ...rest } = headers
    return own === undefined ? rest : { ...rest, 'proxy-authorization': own }
  }
  const send = upstream.protocol === 'https:' ? httpsRequest : httpRequest
  const server = createHttpServer((req, res) => {
    if (!signedIn(req.headers)) {
      res.writeHead(407, { 'proxy-authenticate': 'Basic realm="Orsus"', connection: 'close' }).end()
      return
    }
    const onward = send({ host, port, method: req.method, path: req.url, headers: forwarded(req.headers), agent: false }, (answer) => {
      res.writeHead(answer.statusCode ?? 502, answer.headers)
      answer.pipe(res)
    })
    onward.on('error', () => { res.destroy() })
    res.on('close', () => { onward.destroy() })
    req.pipe(onward)
  })
  server.on('connection', track)
  server.on('connect', (req, client: Duplex, head: Buffer) => {
    client.on('error', () => { client.destroy() })
    if (!signedIn(req.headers)) {
      client.end('HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="Orsus"\r\n\r\n')
      return
    }
    const onward = send({ host, port, method: 'CONNECT', path: req.url, headers: forwarded(req.headers), agent: false })
    onward.on('error', () => { client.destroy() })
    client.on('close', () => { onward.destroy() })
    onward.on('connect', (answer, socket, first) => {
      track(socket)
      socket.on('error', () => { client.destroy() })
      client.on('close', () => { socket.destroy() })
      socket.on('close', () => { client.destroy() })
      client.write(`HTTP/1.1 ${String(answer.statusCode)} ${answer.statusMessage ?? ''}\r\n\r\n`)
      if (first.length > 0) client.write(first)
      if (head.length > 0) socket.write(head)
      client.pipe(socket).pipe(client)
    })
    onward.end()
  })
  return server
}

/** Read exactly `length` bytes of a SOCKS handshake. */
function reader(socket: Socket): (length: number) => Promise<Buffer> {
  return (length) => {
    if (length === 0) return Promise.resolve(Buffer.alloc(0))
    if (socket.destroyed) return Promise.reject(new Error('The SOCKS connection ended during sign-in.'))
    return new Promise((resolve, reject) => {
      const attempt = (): void => {
        const chunk: unknown = socket.read(length)
        if (!Buffer.isBuffer(chunk) || chunk.length !== length) return
        socket.off('readable', attempt).off('close', ended)
        resolve(chunk)
      }
      const ended = (): void => { reject(new Error('The SOCKS connection ended during sign-in.')) }
      socket.on('readable', attempt).once('close', ended)
      attempt()
    })
  }
}

/**
 * A SOCKS5 proxy that requires the secret, signs in to the person's SOCKS proxy itself and passes the rest through
 * unchanged.
 */
function socksRelay(upstream: URL, port: number, host: string, secret: string, track: Track): Server {
  const signIn = (user: string, password: string): Buffer => Buffer.concat([
    Buffer.from([1, Buffer.byteLength(user)]), Buffer.from(user),
    Buffer.from([Buffer.byteLength(password)]), Buffer.from(password),
  ])
  const expected = signIn(USER, secret)
  const serve = async (client: Socket): Promise<void> => {
    const fromClient = reader(client)
    const [version, count] = await fromClient(2)
    const methods = await fromClient(count ?? 0)
    if (version !== 5 || !methods.includes(2)) { client.end(Buffer.from([5, 0xff])); return }
    client.write(Buffer.from([5, 2]))
    const head = await fromClient(2)
    const user = await fromClient(head[1] ?? 0)
    const length = await fromClient(1)
    const password = await fromClient(length[0] ?? 0)
    if (!same(Buffer.concat([head, user, length, password]), expected)) { client.end(Buffer.from([1, 1])); return }
    client.write(Buffer.from([1, 0]))
    const onward = track(connect(port, host))
    onward.on('error', () => { client.destroy() })
    client.on('close', () => { onward.destroy() })
    try {
      const fromProxy = reader(onward)
      const authenticated = upstream.username !== '' || upstream.password !== ''
      onward.write(Buffer.from([5, 1, authenticated ? 2 : 0]))
      const [, method] = await fromProxy(2)
      if (method !== (authenticated ? 2 : 0)) throw new Error('The SOCKS proxy refused the sign-in method.')
      if (authenticated) {
        onward.write(signIn(decodeURIComponent(upstream.username), decodeURIComponent(upstream.password)))
        if ((await fromProxy(2))[1] !== 0) throw new Error('The SOCKS proxy refused the sign-in.')
      }
    } catch (error) {
      onward.destroy()
      throw error
    }
    client.pipe(onward).pipe(client)
  }
  return createServer((client) => {
    track(client)
    client.on('error', () => { client.destroy() })
    serve(client).catch(() => { client.destroy() })
  })
}

/**
 * Make the proxy of the Windows Host usable inside a WSL distribution.
 * @param proxy - proxy URL the Windows Host uses.
 * @param inside - command runner of the distribution.
 * @returns variables naming an address the distribution reaches; for a relay they carry its secret.
 * @throws Error when a loopback proxy is neither reachable from the distribution nor relayable.
 */
export async function reachFromWsl(proxy: string, inside: WslShell): Promise<WslProxy> {
  const url = new URL(proxy)
  const host = url.hostname.replace(/^\[|\]$/gu, '')
  const open = { env: variables(proxy), close: async () => {} }
  if (!(host === 'localhost' || host === '::1' || host.startsWith('127.'))) return open
  const port = Number(url.port || (DEFAULT_PORTS[url.protocol] ?? 1080))
  if ((await inside(['bash', '-c', `: </dev/tcp/127.0.0.1/${String(port)}`])).code === 0) return open
  const route = await inside(['sh', '-c', "ip -4 route show default | awk '{print $3; exit}'"])
  const gateway = route.output.trim()
  if (!isIPv4(gateway)) throw new Error('The Windows address of the WSL network could not be read.')
  const sockets = new Set<Duplex>()
  const track: Track = (socket) => {
    sockets.add(socket)
    socket.once('close', () => { sockets.delete(socket) })
    return socket
  }
  const socks = url.protocol.startsWith('socks')
  const secret = randomBytes(24).toString('hex')
  const server = (socks ? socksRelay : httpRelay)(url, port, host, secret, track)
  // Bound to the WSL network's own address, so the local network cannot reach it at all.
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, gateway, () => { resolve() })
  })
  const relay = new URL(`${socks ? 'socks5h' : 'http'}://${gateway}:${String((server.address() as AddressInfo).port)}`)
  relay.username = USER
  relay.password = secret
  return {
    env: variables(relay.href.replace(/\/$/u, '')),
    close: async () => {
      for (const socket of sockets) socket.destroy()
      await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
    },
  }
}
