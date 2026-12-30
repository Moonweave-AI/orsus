/**
 * Host-only upstream route: the proxy or VPN of this PC, followed while environments run. Neither the proxy address nor
 * its credentials enter an environment. Only the settings query differs between macOS, Windows and Linux.
 * @module @moonweaveai/orsus-experimental-environment-egress/host-route
 */
import { request as httpRequest, type ServerResponse } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { connect, isIPv6, type Socket } from 'node:net'
import { networkInterfaces, type NetworkInterfaceInfo } from 'node:os'
import {
  bypassesProxy, isLoopbackHost, readPacFile, readSystemProxy, singlePacProxy, socksConnect,
  type ProxyQuery, type ReadPac,
} from '@moonweaveai/orsus-http-proxy'
import type { LaunchEnvironmentSnapshot } from '@moonweaveai/orsus-launch-environment'
import { EgressError } from './errors.ts'
import { isPublicName, isVpnFakeAddress } from './policy.ts'
import type { EgressNetworkCause } from './types.ts'

type Variables = Readonly<Record<string, string | undefined>>
type Interfaces = Readonly<Record<string, readonly NetworkInterfaceInfo[] | undefined>>
type RouteProblem = Exclude<EgressNetworkCause, 'vpn-consent' | 'offline'>

export { readSystemProxy, type ProxyQuery }

/** The Host facts routing reads; each defaults to this process's own operating system. */
export interface HostNetwork {
  /** Host platform. */
  readonly platform?: NodeJS.Platform
  /** Settings command runner. */
  readonly query?: ProxyQuery
  /** PAC file reader. */
  readonly readPac?: ReadPac
  /** Network interfaces, read to recognise a VPN tunnel and a missing connection. */
  readonly interfaces?: () => Interfaces
}

const usable = (addresses: readonly NetworkInterfaceInfo[] | undefined): readonly NetworkInterfaceInfo[] =>
  (addresses ?? []).filter(item => !item.internal && !/^(?:fe80:|169\.254\.)/iu.test(item.address))

/**
 * Whether any interface besides loopback has an address.
 * @param interfaces - current interfaces.
 * @returns `false` when the PC has no connection at all.
 */
export function hasNetwork(interfaces: Interfaces = networkInterfaces()): boolean {
  return Object.values(interfaces).some(addresses => usable(addresses).length > 0)
}

const TUNNEL_NAME = /^(?:utun|tun|tap|wg|ppp)\d*$|vpn|clash|mihomo|meta|wintun|wireguard/iu

/**
 * Whether a VPN tunnel carries IPv4 traffic. A Tailscale or NetBird address (`100.64.0.0/10`) does not count: without
 * an exit node those networks leave internet traffic on the ordinary route.
 * @param interfaces - current interfaces.
 * @returns `true` for a tunnel interface or an interface holding a VPN stand-in address.
 */
export function hasVpnTunnel(interfaces: Interfaces = networkInterfaces()): boolean {
  return Object.entries(interfaces).some(([name, addresses]) => usable(addresses).some(item =>
    item.family === 'IPv4' && (isVpnFakeAddress(item.address)
      || (TUNNEL_NAME.test(name) && !/^100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./u.test(item.address)))))
}

function unavailable(): EgressError {
  return new EgressError('Proxy unavailable. Check the proxy of this computer and retry.', 'EGRESS_UPSTREAM_ERROR')
}

/** The routing in force: proxy variables, or why none can be used. */
interface Selection {
  readonly env?: Variables
  readonly problem?: RouteProblem
}

function variable(env: Variables, name: string): string | undefined {
  return env[name]?.trim() || env[name.toUpperCase()]?.trim() || undefined
}

/** The configured proxy of one URL; a SOCKS proxy is as valid as an HTTP one. */
function pick(env: Variables, url: URL): { readonly proxy?: URL; readonly problem?: RouteProblem } {
  const all = variable(env, 'all_proxy')
  const http = variable(env, 'http_proxy')
  const value = url.protocol === 'https:' ? variable(env, 'https_proxy') ?? all ?? http : http ?? all
  if (value === undefined || isLoopbackHost(url.hostname) || bypassesProxy(variable(env, 'no_proxy') ?? '', url)) return {}
  const proxy = URL.parse(value)
  if (proxy === null || !['http:', 'https:', 'socks:', 'socks5:', 'socks5h:'].includes(proxy.protocol)) {
    return { problem: 'proxy-unsupported' }
  }
  const cleartext = proxy.protocol !== 'https:' && !isLoopbackHost(proxy.hostname)
  // A password must not cross the network unencrypted.
  return (proxy.username !== '' || proxy.password !== '') && cleartext ? { problem: 'proxy-unsupported' } : { proxy }
}

const PROXY_PORTS: Readonly<Record<string, number>> = { 'http:': 80, 'https:': 443 }

function proxyPort(proxy: URL): number {
  return Number(proxy.port || (PROXY_PORTS[proxy.protocol] ?? 1080))
}

/** Whether something accepts connections on the proxy's port. */
function listening(proxy: URL, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ host: proxy.hostname.replace(/^\[|\]$/gu, ''), port: proxyPort(proxy) })
    const done = (open: boolean): void => {
      socket.destroy()
      resolve(open)
    }
    socket.setTimeout(timeoutMs, () => { done(false) })
    socket.once('connect', () => { done(true) })
    socket.once('error', () => { done(false) })
  })
}

async function httpConnect(proxy: URL, target: string, signal: AbortSignal): Promise<Socket> {
  const headers: Record<string, string> = { host: target }
  if (proxy.username !== '' || proxy.password !== '') {
    const credentials = decodeURIComponent(proxy.username) + ':' + decodeURIComponent(proxy.password)
    headers['proxy-authorization'] = 'Basic ' + Buffer.from(credentials).toString('base64')
  }
  const request = proxy.protocol === 'https:' ? httpsRequest : httpRequest
  return await new Promise<Socket>((resolve, reject) => {
    const req = request({
      agent: false, method: 'CONNECT', hostname: proxy.hostname.replace(/^\[|\]$/gu, ''),
      port: proxyPort(proxy), path: target, headers, signal,
    })
    req.once('connect', (response, connection, head) => {
      if (response.statusCode !== 200 || head.length > 0 || signal.aborted) {
        connection.destroy()
        reject(new ProxyRefusal(response.statusCode === 407))
        return
      }
      resolve(connection)
    })
    req.once('error', reject)
    req.end()
  })
}

/** The proxy answered; only a refused sign-in says that every destination will fail. */
class ProxyRefusal extends Error {
  constructor(readonly signIn: boolean) {
    super('The proxy refused the tunnel.')
  }
}

/** Host proxy selection and the most recent connection outcome. */
export class HostRoute {
  #refused: string | undefined
  #pending: Promise<Selection> | undefined

  /**
   * @param env - explicit proxy settings, used when `read` is absent.
   * @param read - read the OS settings again before each new connection.
   * @param readPac - PAC file reader.
   */
  constructor(
    private readonly env: Variables,
    private readonly read?: () => Promise<Variables>,
    private readonly readPac: ReadPac = readPacFile,
  ) {}

  /**
   * Prefer an explicit launch proxy and follow changes to system settings otherwise.
   * @param launch - immutable environment before dispatcher normalization.
   * @param host - operating system whose settings are read.
   * @returns Host routing that preserves explicit settings and follows system changes otherwise.
   */
  static fromLaunch(launch: LaunchEnvironmentSnapshot, host: HostNetwork = {}): HostRoute {
    const keys = ['HTTP_PROXY', 'http_proxy', 'HTTPS_PROXY', 'https_proxy', 'ALL_PROXY', 'all_proxy']
    const system = launch.systemProxy ?? (launch.get('ORSUS_DISABLE_SYSTEM_PROXY')?.value !== '1'
      && !keys.some(key => launch.get(key) !== undefined))
    const env = Object.fromEntries([...keys, 'NO_PROXY', 'no_proxy'].map(key => [key, launch.get(key)?.value]))
    const platform = host.platform ?? process.platform
    if (!system || (platform !== 'darwin' && platform !== 'win32' && platform !== 'linux')) {
      return new HostRoute(env, undefined, host.readPac)
    }
    return new HostRoute({}, () => readSystemProxy(platform, host.query), host.readPac)
  }

  private async load(): Promise<Selection> {
    let env: Variables
    try {
      env = this.read === undefined ? this.env : await this.read()
    } catch (_unreadableSystemSettings) {
      return { problem: 'settings-unreadable' }
    }
    const pac = env['PAC_URL']
    if (pac === undefined) return { env }
    let proxy: string | undefined
    try {
      proxy = singlePacProxy(await this.readPac(pac))
    } catch (_unreadablePacFile) {
      return { problem: 'pac-unsupported' }
    }
    if (proxy === undefined) return { problem: 'pac-unsupported' }
    return { env: proxy === 'direct' ? {} : { ALL_PROXY: proxy, NO_PROXY: env['NO_PROXY'] } }
  }

  private selection(): Promise<Selection> {
    return this.#pending ??= this.load().finally(() => { this.#pending = undefined })
  }

  private async select(url: URL): Promise<URL | undefined> {
    const { env, problem } = await this.selection()
    if (env === undefined || problem !== undefined) throw unavailable()
    const picked = pick(env, url)
    if (picked.problem !== undefined) throw unavailable()
    return picked.proxy
  }

  /**
   * The proxy used for one URL now.
   * @param url - requested URL.
   * @returns the proxy URL, or undefined for a direct connection.
   * @throws EgressError when the configured route cannot be used.
   */
  async proxyFor(url: URL): Promise<string | undefined> {
    return (await this.select(url))?.href.replace(/\/$/u, '')
  }

  /**
   * Describe the current route. Only the proxy's own port is contacted.
   * @param probeTimeoutMs - maximum wait for that port.
   * @returns the transport, and why it cannot be used.
   */
  async inspect(probeTimeoutMs = 1000): Promise<{ readonly via: 'direct' | 'proxy'; readonly problem?: RouteProblem }> {
    const { env, problem } = await this.selection()
    if (env === undefined || problem !== undefined) return { via: 'proxy', problem: problem ?? 'settings-unreadable' }
    // A name that no exceptions list matches, so the general route is described.
    const picked = pick(env, new URL('https://internet.invalid/'))
    if (picked.problem !== undefined) return { via: 'proxy', problem: picked.problem }
    if (picked.proxy === undefined) return { via: 'direct' }
    if (!await listening(picked.proxy, probeTimeoutMs)) return { via: 'proxy', problem: 'proxy-unreachable' }
    return this.#refused === picked.proxy.href ? { via: 'proxy', problem: 'proxy-refused' } : { via: 'proxy' }
  }

  /**
   * Open a proxy tunnel for a new environment connection. The proxy receives the validated address, so a second lookup
   * on its side cannot turn an approved name into a private address. For a VPN stand-in address, the proxy receives the
   * name instead because only the proxy's lookup can translate it.
   * @param url - requested origin for the Host proxy exceptions.
   * @param address - validated destination IP or a configured gateway origin.
   * @param client - cancellation owner for the handshake.
   * @param shutdown - listener shutdown.
   * @param timeoutMs - maximum wait for the handshake.
   * @returns A tunnel socket, or undefined only when the Host policy selects direct routing.
   * @throws EgressError when the proxy cannot be used; the connection is never retried directly.
   */
  async tunnel(
    url: URL, address: string, client: Socket | ServerResponse, shutdown: AbortSignal, timeoutMs: number,
  ): Promise<Socket | undefined> {
    const proxy = await this.select(url)
    const closed = (): boolean => shutdown.aborted || client.destroyed
    if (closed()) throw unavailable()
    if (proxy === undefined) return undefined
    const port = Number(url.port || (url.protocol === 'https:' ? 443 : 80))
    const controller = new AbortController()
    const cancel = (): void => { controller.abort() }
    client.once('close', cancel)
    try {
      const signal = AbortSignal.any([controller.signal, shutdown, AbortSignal.timeout(timeoutMs)])
      const target = isPublicName(url.hostname) || isVpnFakeAddress(address) ? url.hostname : address
      const socket = proxy.protocol.startsWith('socks')
        ? await socksConnect(proxy, target, port, signal)
        : await httpConnect(proxy, (isIPv6(target) ? `[${target}]` : target) + ':' + String(port), signal)
      if (client.destroyed) {
        socket.destroy()
        throw unavailable()
      }
      this.#refused = undefined
      return socket
    } catch (failure) {
      if (!closed() && failure instanceof ProxyRefusal && failure.signIn) this.#refused = proxy.href
      throw unavailable()
    } finally {
      client.off('close', cancel)
    }
  }
}
