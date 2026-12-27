/**
 * The system proxy as it is now. When the launch environment names no proxy, the proxy switched on in the operating
 * system is read again as requests are made, so a proxy or VPN app started or stopped later is followed. HTTP, HTTPS,
 * SOCKS5 and a PAC file that names one proxy are used; a PAC file that needs its script leaves requests direct.
 * @module @moonweaveai/orsus-http-proxy/follow
 */

import * as childProcess from 'node:child_process'
import type { Socket } from 'node:net'
import type { buildConnector, Dispatcher } from 'undici'
import { readPacFile, singlePacProxy, type ReadPac } from './pac.ts'
import { bypassesProxy, isLoopbackHost, PROXY_ENV_NAMES } from './policy.ts'
import { socksConnect } from './socks.ts'
import { systemRouteEnv } from './system-proxy.ts'

type Variables = Readonly<Record<string, string | undefined>>

const PROXY_QUERIES = {
  darwin: ['/usr/sbin/scutil', ['--proxy']],
  win32: ['reg', ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings']],
  linux: ['gsettings', ['list-recursively', 'org.gnome.system.proxy']],
} as const

/** How long one reading of the settings serves requests before the next one reads them again. */
const FRESH_MS = 3000
/** Longest wait for a SOCKS proxy to open a connection. */
const SOCKS_TIMEOUT_MS = 10_000

/** Runs one OS settings query and resolves its standard output. */
export type ProxyQuery = (file: string, args: readonly string[]) => Promise<string>

/** Operating system facts the following route reads; each defaults to this process's own. */
export interface SystemRouteOptions {
  /** Host platform. */
  readonly platform?: NodeJS.Platform
  /** Settings command runner. */
  readonly query?: ProxyQuery
  /** PAC file reader. */
  readonly readPac?: ReadPac
  /** Age after which the settings are read again. */
  readonly freshMs?: number
}

const runProxyQuery: ProxyQuery = async (file, args) => (await new Promise<string>((resolve, reject) => {
  childProcess.execFile(file, [...args], { timeout: 1500, windowsHide: true, ...(file === '/usr/sbin/scutil' ? { env: {} } : {}) },
    (error, stdout) => { if (error === null) resolve(stdout); else reject(new Error(error.message, { cause: error })) })
}))

/**
 * Read the proxy the person has switched on now.
 * @param platform - Host platform.
 * @param query - settings command runner.
 * @returns proxy variables as {@link systemRouteEnv} names them; none for a direct connection, including Windows and
 * Linux without readable settings.
 * @throws on macOS when the settings cannot be read or name an incomplete proxy.
 */
export async function readSystemProxy(
  platform: 'darwin' | 'win32' | 'linux', query: ProxyQuery = runProxyQuery,
): Promise<Variables> {
  const [file, args] = PROXY_QUERIES[platform]
  let stdout: string
  try {
    stdout = await query(file, args)
  } catch (error) {
    if (platform === 'darwin') throw error
    // A Linux desktop without GNOME settings has no system proxy to follow.
    return {}
  }
  return systemRouteEnv(platform, stdout)
}

/** The last reading of the system proxy, refreshed on demand. */
export class SystemRoute {
  #env: Variables = {}
  #readAt = Number.NEGATIVE_INFINITY
  #pending: Promise<void> | undefined
  #reported: string | undefined

  /**
   * @param platform - platform whose settings are read.
   * @param report - receives one sentence when the settings cannot be followed.
   * @param options - test substitutes.
   */
  constructor(
    private readonly platform: 'darwin' | 'win32' | 'linux',
    private readonly report: (message: string) => void,
    private readonly options: SystemRouteOptions = {},
  ) {}

  /**
   * Tell whether the last reading of the system settings still counts.
   * @returns whether the last reading is recent enough to route by.
   */
  fresh(): boolean {
    return Date.now() - this.#readAt < (this.options.freshMs ?? FRESH_MS)
  }

  /** Read the settings again. Unreadable settings keep the previous reading. */
  refresh(): Promise<void> {
    return this.#pending ??= this.load().finally(() => {
      this.#readAt = Date.now()
      this.#pending = undefined
    })
  }

  private async load(): Promise<void> {
    try {
      let env = await readSystemProxy(this.platform, this.options.query)
      const pac = env['PAC_URL']
      if (pac !== undefined) {
        const proxy = singlePacProxy(await (this.options.readPac ?? readPacFile)(pac))
        if (proxy === undefined) this.warn('The system proxy PAC file needs its script, which Orsus does not run; connecting directly.')
        env = proxy === undefined || proxy === 'direct' ? {} : { ALL_PROXY: proxy, NO_PROXY: env['NO_PROXY'] }
      }
      this.#env = env
    } catch (_unreadableSettings) {
      this.warn('The system proxy settings could not be read; keeping the previous route.')
    }
  }

  private warn(message: string): void {
    if (this.#reported === message) return
    this.#reported = message
    this.report(message)
  }

  /**
   * Choose the route of one request.
   * @param url - requested URL.
   * @returns the proxy for it by the last reading, or `undefined` for a direct connection.
   */
  proxyFor(url: URL): string | undefined {
    const env = this.#env
    const http = env['HTTP_PROXY'] ?? env['ALL_PROXY']
    const value = url.protocol === 'https:' || url.protocol === 'wss:' ? env['HTTPS_PROXY'] ?? env['ALL_PROXY'] ?? http : http
    if (value === undefined || isLoopbackHost(url.hostname) || bypassesProxy(env['NO_PROXY'] ?? '', url)) return undefined
    return value
  }

  /**
   * List the proxies in use, so requests to them are recognized.
   * @returns every proxy the last reading names.
   */
  proxies(): ReadonlySet<string> {
    return new Set(Object.entries(this.#env).flatMap(([name, value]) => name === 'NO_PROXY' || value === undefined ? [] : [value]))
  }

  /**
   * The variables a child process needs to use the same route. Every other proxy name is removed, so a child does not
   * keep a proxy this process inherited at launch and the person has since switched off.
   * @returns names to apply, where `undefined` means remove.
   */
  childEnvironment(): Readonly<Record<string, string | undefined>> {
    const env = this.#env
    const overlay: Record<string, string | undefined> = Object.fromEntries(PROXY_ENV_NAMES.map(name => [name, undefined]))
    for (const name of ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY']) {
      const value = env[name]
      if (value === undefined) continue
      overlay[name] = value
      overlay[name.toLowerCase()] = value
    }
    // Node reads only HTTP(S) values under this flag and exits on any other.
    if (env['ALL_PROXY'] === undefined && (env['HTTP_PROXY'] ?? env['HTTPS_PROXY']) !== undefined) {
      overlay['NODE_USE_ENV_PROXY'] = '1'
    }
    return overlay
  }
}

/** Open connections through a SOCKS5 proxy, which resolves the names. */
function socksConnector(proxy: URL, tls: buildConnector.connector): buildConnector.connector {
  return (options, callback) => {
    const secure = options.protocol === 'https:'
    const host = options.hostname.replace(/^\[|\]$/gu, '')
    socksConnect(proxy, host, Number(options.port || (secure ? 443 : 80)), AbortSignal.timeout(SOCKS_TIMEOUT_MS))
      .then((socket: Socket) => {
        if (secure) tls({ ...options, httpSocket: socket }, callback)
        else callback(null, socket)
      })
      .catch((error: unknown) => { callback(error instanceof Error ? error : new Error(String(error)), null) })
  }
}

/**
 * A global dispatcher that routes every request by the system proxy of this moment. Requests already running finish on
 * the route they started with.
 * @param system - the followed settings.
 * @returns the dispatcher and its disposer.
 */
export async function createFollowingDispatcher(
  system: SystemRoute,
): Promise<{ readonly dispatcher: Dispatcher; readonly close: () => Promise<void> }> {
  const undici = await import('undici')
  const tls = undici.buildConnector({})
  const routes = new Map<string, Dispatcher>()
  const retired: Promise<void>[] = []
  const create = (proxy: string): Dispatcher => {
    if (proxy === '') return new undici.Agent()
    if (proxy.startsWith('socks')) return new undici.Agent({ connect: socksConnector(new URL(proxy), tls) })
    return new undici.ProxyAgent({ uri: proxy })
  }
  const base = new undici.Agent()
  const dispatcher = base.compose(() => (options, handler) => {
    const send = (): boolean => {
      const proxy = system.proxyFor(new URL(String(options.origin))) ?? ''
      let route = routes.get(proxy)
      if (route === undefined) {
        // The settings changed: connections to an earlier proxy close once their requests finish.
        const named = system.proxies()
        for (const [key, old] of routes) {
          if (key === '' || named.has(key)) continue
          routes.delete(key)
          retired.push(old.close())
        }
        route = create(proxy)
        routes.set(proxy, route)
      }
      return route.dispatch(options, handler)
    }
    if (system.fresh()) return send()
    // `handler` learns of a failure to start exactly as of a failed connection.
    void system.refresh().then(send).catch((error: unknown) => {
      handler.onResponseError?.(null as never, error instanceof Error ? error : new Error(String(error)))
    })
    return true
  })
  return {
    dispatcher,
    close: async () => {
      await Promise.all([...retired, ...[...routes.values()].map(route => route.close()), base.close()])
      routes.clear()
    },
  }
}
