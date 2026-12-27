/**
 * Make the Windows proxy reachable for an installation inside WSL2. A proxy on the Windows loopback address is
 * reachable as it is with mirrored networking. Otherwise a relay listens on the Windows loopback address until the
 * installation ends and a tunnel over `wsl.exe` carries it into the distribution, so nothing listens on a network and
 * Windows Defender Firewall asks the person nothing. When the tunnel carries nothing and networking is not mirrored,
 * the relay listens on the Windows address of the WSL network instead. Every WSL2 distribution shares one network, so
 * the relay is told apart by a secret made for this one installation: it serves only a client that signs in with it.
 * @module @moonweaveai/orsus-experimental-environment-docker/wsl-proxy
 */
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer as createHttpServer, request as httpRequest, type IncomingHttpHeaders } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { connect, createServer, isIPv4, type AddressInfo, type Server, type Socket } from 'node:net'
import { networkInterfaces, type NetworkInterfaceInfo } from 'node:os'
import type { Duplex } from 'node:stream'
import type { WslChild } from './wsl-engine.ts'
import { openWslTunnel, TUNNEL_COMMAND, type WslTunnel } from './wsl-tunnel.ts'

/** The proxy as a program inside the distribution reaches it. */
export interface WslProxy {
  /** Variables for that program. */
  readonly env: Readonly<Record<string, string>>
  /** Close the relay, when one was opened. */
  close(): Promise<void>
}

/** Runs one program inside the distribution; values are read from `stdout`. */
export type WslShell = (argv: readonly string[]) =>
Promise<{ readonly code: number; readonly output: string; readonly stdout: string }>

/** What {@link reachFromWsl} needs besides a command runner. */
export interface WslHost {
  /** Start a program inside the distribution with piped input and output. */
  start(argv: readonly string[]): WslChild
  /** Network adapters of Windows; absent reads them from the system. */
  readonly interfaces?: (() => NodeJS.Dict<NetworkInterfaceInfo[]>) | undefined
  /** Cancels the wait for the tunnel. */
  readonly signal?: AbortSignal | undefined
}

/** No way into the Windows proxy worked; `detail` holds what was read on the way. */
export class WslProxyError extends Error {
  constructor(readonly detail: string) {
    super(`The proxy of this PC cannot be reached from WSL. ${detail}`)
    this.name = 'WslProxyError'
  }
}

/** Seconds WSL gets to connect to a candidate address; a firewall drops the attempt instead of refusing it. */
const CONNECT_SECONDS = '5'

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

const ipv4 = (address: string): number => address.split('.').reduce((value, part) => value * 256 + Number(part), 0)

/**
 * Read the Windows addresses a distribution may reach the relay at: its default gateway, then the address of the
 * Windows adapter whose network contains the distribution's own `eth0` address, whatever that adapter is called.
 */
async function windowsAddresses(inside: WslShell, host: WslHost, read: string[]): Promise<readonly string[]> {
  const found = new Set<string>()
  const route = await inside(['ip', '-4', 'route', 'show', 'default'])
  const defaults = route.stdout.split(/\r?\n/u).filter(line => line.startsWith('default via '))
  const gateway = (defaults.find(line => / dev eth0(?: |$)/u.test(line)) ?? defaults[0])?.split(' ')[2]
  if (gateway !== undefined && isIPv4(gateway)) found.add(gateway)
  read.push(`default route: ${route.stdout.trim() || `nothing (exit ${String(route.code)}: ${route.output.trim()})`}`)
  const address = await inside(['ip', '-4', '-o', 'addr', 'show', 'dev', 'eth0'])
  const own = /\binet (\d+\.\d+\.\d+\.\d+)\/(\d+)/u.exec(address.stdout)
  read.push(`eth0: ${own === null ? `nothing (exit ${String(address.code)}: ${address.output.trim()})` : `${own[1]}/${own[2]}`}`)
  const adapters = Object.entries((host.interfaces ?? networkInterfaces)())
    .flatMap(([name, list]) => (list ?? []).filter(item => item.family === 'IPv4' && !item.internal)
      .map(item => ({ name, address: item.address })))
  read.push(`Windows adapters: ${adapters.map(item => `${item.name}=${item.address}`).join(', ') || 'none'}`)
  if (own !== null) {
    const size = 2 ** (32 - Number(own[2]))
    const network = Math.floor(ipv4(own[1] ?? '') / size)
    for (const item of adapters) {
      if (item.address !== own[1] && Math.floor(ipv4(item.address) / size) === network) found.add(item.address)
    }
  }
  return [...found]
}

/** A relay on one address and the function that ends it with all its connections. */
async function openRelay(url: URL, port: number, host: string, secret: string, address: string): Promise<{
  readonly port: number
  close(): Promise<void>
}> {
  const sockets = new Set<Duplex>()
  const track: Track = (socket) => {
    sockets.add(socket)
    socket.once('close', () => { sockets.delete(socket) })
    return socket
  }
  const server = (url.protocol.startsWith('socks') ? socksRelay : httpRelay)(url, port, host, secret, track)
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, address, () => { resolve() })
  })
  return {
    port: (server.address() as AddressInfo).port,
    close: async () => {
      for (const socket of sockets) socket.destroy()
      await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
    },
  }
}

/**
 * Make the proxy of the Windows Host usable inside a WSL distribution.
 * @param proxy - proxy URL the Windows Host uses.
 * @param inside - command runner of the distribution.
 * @param windows - Windows side: adapters and long-running processes of the distribution.
 * @returns variables naming an address the distribution reaches; for a relay they carry its secret.
 * @throws WslProxyError when a loopback proxy is neither reachable from the distribution nor relayable.
 */
export async function reachFromWsl(proxy: string, inside: WslShell, windows: WslHost): Promise<WslProxy> {
  const url = new URL(proxy)
  const host = url.hostname.replace(/^\[|\]$/gu, '')
  const open = { env: variables(proxy), close: async () => {} }
  if (!(host === 'localhost' || host === '::1' || host.startsWith('127.'))) return open
  const port = Number(url.port || (DEFAULT_PORTS[url.protocol] ?? 1080))
  const reaches = async (address: string, at: number): Promise<boolean> =>
    (await inside(['timeout', CONNECT_SECONDS, 'bash', '-c', `: </dev/tcp/${address}/${String(at)}`])).code === 0
  const mode = /^(nat|mirrored|virtioproxy|bridged|none)\s*$/mu.exec((await inside(['wslinfo', '--networking-mode'])).stdout)?.[1]
  // With NAT networking a listener on this port inside WSL is some other program, not the Windows proxy.
  if (mode !== 'nat' && await reaches(host === '::1' ? '::1' : '127.0.0.1', port)) return open
  const read = [`networking mode: ${mode ?? 'unknown'}`, `proxy: ${url.protocol}//${url.host}`]
  const secret = randomBytes(24).toString('hex')
  const through = (address: string, at: number, end: () => Promise<void>): WslProxy => {
    const relay = new URL(`${url.protocol.startsWith('socks') ? 'socks5h' : 'http'}://${address}:${String(at)}`)
    relay.username = USER
    relay.password = secret
    return { env: variables(relay.href.replace(/\/$/u, '')), close: end }
  }
  const answers = async (at: number): Promise<boolean> => {
    // A line that is no request to either kind of relay: each answers it, so a byte back shows both directions work.
    // The 32 bytes after its second character, a space, are the ones a SOCKS relay waits for. It is one write: the relay
    // closes after its answer, and Windows drops an answer nobody has read yet when more bytes arrive after that.
    const script = `exec 3<>/dev/tcp/127.0.0.1/${String(at)} && echo 'x ${'0'.repeat(40)}' >&3 && head -c 1 <&3 | grep -q .`
    return (await inside(['timeout', CONNECT_SECONDS, 'bash', '-c', script])).code === 0
  }
  const tunnelled = async (): Promise<WslProxy | undefined> => {
    const relay = await openRelay(url, port, host, secret, '127.0.0.1')
    let tunnel: WslTunnel | undefined
    const end = async (): Promise<void> => {
      tunnel?.close()
      await relay.close()
    }
    try {
      tunnel = await openWslTunnel(windows.start(TUNNEL_COMMAND), relay.port,
        windows.signal ?? new AbortController().signal)
      if (await answers(tunnel.port)) return through('127.0.0.1', tunnel.port, end)
      read.push(['tunnel: a request sent into it got no answer', tunnel.said()].filter(Boolean).join(' '))
    } catch (error) {
      read.push(`tunnel: ${error instanceof Error ? error.message : String(error)}`)
    }
    await end()
    windows.signal?.throwIfAborted()
    return undefined
  }
  const tunnel = await tunnelled()
  if (tunnel !== undefined) return tunnel
  if (mode !== 'mirrored') {
    for (const address of await windowsAddresses(inside, windows, read)) {
      let relay: Awaited<ReturnType<typeof openRelay>>
      try {
        // Bound to the WSL network's own address, so the local network cannot reach it at all.
        relay = await openRelay(url, port, host, secret, address)
      } catch (error) {
        read.push(`${address}: ${error instanceof Error ? error.message : String(error)}`)
        continue
      }
      if (await reaches(address, relay.port)) return through(address, relay.port, () => relay.close())
      await relay.close()
      read.push(`${address}: WSL could not connect to the relay (Windows Defender Firewall blocks it)`)
    }
  }
  throw new WslProxyError(read.join('; '))
}
