/**
 * The network path to an SSH server as this computer sees it, with several VPN tools at once: which of a
 * name's addresses answers first, and what stands in the way when none does.
 * @module @moonweaveai/orsus-ssh/route
 */

import { execFile } from 'node:child_process'
import { lookup } from 'node:dns/promises'
import { createConnection, isIP } from 'node:net'
import { localPath } from './askpass.ts'
import type { SshProblem } from './ssh-problem.ts'
import { sshBinaryForPlatform, sshEnvironment, type SshConnectionOptions } from './transport.ts'

/** Wait before the next address is tried beside the ones still pending. */
const HEAD_START_MS = 250
/** Longest wait for one address to greet. */
const GREETING_MS = 5000

/** Where the client would connect for one destination. */
export interface SshRoute {
  /** Server name or address after the client's configuration. */
  readonly hostname: string
  /** TCP port. */
  readonly port: number
  /** Another program or server carries the connection, so this computer does not dial the server itself. */
  readonly proxied: boolean
  /** The configuration already names the key to expect. */
  readonly hostKeyAlias: boolean
}

/** Outcome of dialing a server. */
export type SshReach =
  | { readonly ok: true; readonly address: string; readonly addresses: number; readonly roundTripMs: number }
  | { readonly ok: false; readonly problem: SshProblem; readonly address?: string | undefined }

/** Name resolution and dialing, replaceable in tests. */
export interface SshNetwork {
  /** @returns every address of a name. */
  lookup(hostname: string): Promise<readonly string[]>
  /** @returns the milliseconds until the server greeted as SSH. */
  greet(address: string, port: number, signal: AbortSignal): Promise<number>
}

const systemNetwork: SshNetwork = {
  lookup: async hostname => (await lookup(hostname, { all: true })).map(entry => entry.address),
  greet: (address, port, signal) => new Promise((resolve, reject) => {
    const started = Date.now()
    const socket = createConnection({ host: address, port })
    const end = (error: Error | undefined, roundTripMs = 0): void => {
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
      socket.destroy()
      if (error === undefined) resolve(roundTripMs)
      else reject(error)
    }
    const abort = (): void => { end(new Error('cancelled')) }
    const timer = setTimeout(() => { end(Object.assign(new Error('no greeting'), { code: 'ETIMEDOUT' })) }, GREETING_MS)
    signal.addEventListener('abort', abort, { once: true })
    let connected = 0
    socket.once('connect', () => { connected = Date.now() - started })
    socket.once('data', (chunk) => {
      // The port open time is one round trip; the greeting adds the server's own start.
      if (chunk.subarray(0, 4).toString('latin1') === 'SSH-') end(undefined, connected)
      else end(Object.assign(new Error('not an SSH server'), { code: 'ECONNREFUSED' }))
    })
    socket.once('error', (error) => { end(error) })
    socket.once('end', () => { end(Object.assign(new Error('closed without a greeting'), { code: 'ECONNRESET' })) })
  }),
}

/**
 * Ask the client where it would connect.
 * @param connection - destination and client settings.
 * @returns the route, or `undefined` when the client cannot say.
 */
export function resolveSshRoute(connection: SshConnectionOptions): Promise<SshRoute | undefined> {
  const windows = (connection.platform ?? process.platform) === 'win32'
  const config = connection.knownHostsFile !== undefined ? ['-F', 'none']
    : connection.sshConfigFile === undefined ? [] : ['-F', localPath(connection.sshConfigFile, windows)]
  const args = [
    ...config,
    ...(connection.username === undefined ? [] : ['-l', connection.username]),
    ...(connection.port === undefined ? [] : ['-p', String(connection.port)]),
    ...(connection.proxyJump === undefined ? [] : ['-J', connection.proxyJump]),
    '-G', connection.host,
  ]
  return new Promise((resolve) => {
    execFile(sshBinaryForPlatform(connection.platform, connection.sshBinary), args,
      { windowsHide: true, timeout: 5000, env: sshEnvironment() }, (error, stdout) => {
        const value = (key: string): string | undefined =>
          new RegExp(`^${key} (.+?)\\r?$`, 'mu').exec(stdout)?.[1]
        const hostname = value('hostname')
        if (error !== null || hostname === undefined) { resolve(undefined); return }
        resolve({
          hostname,
          port: Number(value('port') ?? 22),
          proxied: (value('proxyjump') ?? 'none') !== 'none' || (value('proxycommand') ?? 'none') !== 'none',
          hostKeyAlias: value('hostkeyalias') !== undefined,
        })
      })
  })
}

const octets = (address: string): readonly number[] => address.split('.').map(Number)
/** Addresses Tailscale and NetBird give their machines (100.64.0.0/10). */
const isOverlay = (address: string): boolean => {
  const [a, b = 0] = octets(address)
  return isIP(address) === 4 && a === 100 && b >= 64 && b <= 127
}
/** Addresses proxy tools make up for names they intercept (198.18.0.0/15). */
const isMadeUp = (address: string): boolean => {
  const [a, b = 0] = octets(address)
  return isIP(address) === 4 && a === 198 && (b === 18 || b === 19)
}

function problemOf(address: string, error: unknown): SshProblem {
  const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined
  if (isMadeUp(address)) return 'fake-dns'
  if (code === 'ECONNREFUSED') return 'refused'
  if (isOverlay(address)) return 'vpn-down'
  return code === 'ETIMEDOUT' ? 'timeout' : 'no-route'
}

/**
 * Order resolved addresses so real overlay IPs (`100.64.0.0/10`) and normal addresses are tried
 * ahead of Clash/Mihomo Fake-IPs (`198.18.0.0/15`).
 */
function orderAddresses(addresses: readonly string[]): readonly string[] {
  if (addresses.length < 2) return addresses
  const rank = (address: string): number => (isOverlay(address) ? 0 : isMadeUp(address) ? 2 : 1)
  return [...addresses].sort((left, right) => rank(left) - rank(right))
}

/**
 * Dial every address of a server, each a short head start after the one before, and keep the first that
 * greets as SSH.
 * @param hostname - name or address.
 * @param port - TCP port.
 * @param network - resolution and dialing.
 * @returns the address that answered first, or what stood in the way.
 */
export async function reachSshServer(hostname: string, port: number, network: SshNetwork = systemNetwork): Promise<SshReach> {
  let addresses: readonly string[]
  try {
    addresses = isIP(hostname) === 0 ? orderAddresses(await network.lookup(hostname)) : [hostname]
  } catch (_unresolved) {
    return { ok: false, problem: 'unknown-host' }
  }
  if (addresses.length === 0) return { ok: false, problem: 'unknown-host' }
  const won = new AbortController()
  const failures: { address: string; problem: SshProblem }[] = []
  const attempts = addresses.map(async (address, index) => {
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, index * HEAD_START_MS)
      won.signal.addEventListener('abort', () => { clearTimeout(timer); resolve() }, { once: true })
    })
    won.signal.throwIfAborted()
    try {
      return { address, roundTripMs: await network.greet(address, port, won.signal) }
    } catch (error) {
      failures.push({ address, problem: problemOf(address, error) })
      throw error
    }
  })
  try {
    const first = await Promise.any(attempts)
    return { ok: true, addresses: addresses.length, ...first }
  } catch (_noneAnswered) {
    // A server that refused is the plainest fact; then a VPN or a proxy tool that swallows the connection.
    const worst = failures.find(failure => failure.problem === 'refused')
      ?? failures.find(failure => failure.problem === 'vpn-down' || failure.problem === 'fake-dns')
      ?? failures[0]
    return { ok: false, problem: worst?.problem ?? 'no-route', address: worst?.address }
  } finally {
    won.abort()
  }
}

/**
 * For a name with several addresses, the client options that dial the one answering now. The host key is still
 * looked up under the server's name.
 * @param connection - destination and client settings.
 * @param network - resolution and dialing.
 * @returns options to put before all others; empty when the client should decide itself.
 */
export async function preferredAddressArgs(connection: SshConnectionOptions, network: SshNetwork = systemNetwork): Promise<string[]> {
  const route = await resolveSshRoute(connection)
  if (route === undefined || route.proxied || isIP(route.hostname) !== 0) return []
  const addresses = orderAddresses(await network.lookup(route.hostname).catch(() => []))
  if (addresses.length < 2) return []
  // When DNS returns a Clash/Mihomo Fake-IP (`198.18.0.0/15`) alongside a real overlay IP (`100.64.0.0/10`),
  // prefer the real overlay address directly if it answers first.
  const reached = await reachSshServer(route.hostname, route.port, network)
  if (!reached.ok) {
    const overlayFallback = addresses.find(isOverlay)
    if (overlayFallback !== undefined && addresses.some(isMadeUp)) {
      const name = route.port === 22 ? route.hostname : `[${route.hostname}]:${String(route.port)}`
      return ['-o', `HostName=${overlayFallback}`, ...(route.hostKeyAlias ? [] : ['-o', `HostKeyAlias=${name}`])]
    }
    return []
  }
  const name = route.port === 22 ? route.hostname : `[${route.hostname}]:${String(route.port)}`
  return ['-o', `HostName=${reached.address}`, ...(route.hostKeyAlias ? [] : ['-o', `HostKeyAlias=${name}`])]
}

/**
 * Say more exactly why a connection failed, by dialing the server again. A failure the client already named
 * (sign-in, key) is left as it is.
 * @param connection - destination and client settings.
 * @param problem - cause the client reported.
 * @param network - resolution and dialing.
 * @returns the more exact cause, or `problem`.
 */
export async function diagnoseSshRoute(connection: SshConnectionOptions, problem: SshProblem | undefined,
  network: SshNetwork = systemNetwork): Promise<SshProblem | undefined> {
  if (problem !== 'timeout' && problem !== 'no-route' && problem !== 'refused' && problem !== 'unknown-host' && problem !== 'other') {
    return problem
  }
  const route = await resolveSshRoute(connection)
  if (route === undefined || route.proxied) return problem
  const reached = await reachSshServer(route.hostname, route.port, network)
  if (reached.ok) return problem === 'timeout' ? 'slow' : problem
  return reached.problem
}
