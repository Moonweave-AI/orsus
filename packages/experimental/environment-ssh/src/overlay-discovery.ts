/**
 * Live Tailscale and NetBird overlay peer discovery plus static hostname/IP heuristics
 * for SSH host labeling, deduplication, and connectable peer candidates.
 * @module @moonweaveai/orsus-experimental-environment-ssh/overlay-discovery
 */

import { execFile } from 'node:child_process'
import { isIP } from 'node:net'
import { untilAborted } from '@moonweaveai/orsus-timeout'
import { asError } from '@moonweaveai/orsus-util-values'
import { SSH_ALIAS_PATTERN } from './alias.ts'
import type { SshOverlayCandidate, SshOverlayInfo, SshProfile } from './types.ts'

/** One discovered peer on a Tailscale or NetBird overlay network. */
export interface DiscoveredOverlayPeer {
  /** Overlay provider name. */
  readonly provider: 'tailscale' | 'netbird'
  /** Short peer hostname or display name. */
  readonly peerName: string
  /** Fully qualified overlay DNS name when advertised (for example `box.tail123.ts.net` or `box.netbird.selfhosted`). */
  readonly fqdn?: string | undefined
  /** Primary IPv4 or IPv6 overlay address without CIDR suffix. */
  readonly ip: string
  /** All overlay IP addresses advertised for this peer. */
  readonly ips: readonly string[]
  /** Whether the peer is currently online/connected on the overlay mesh. */
  readonly online: boolean
  /** Whether the local overlay daemon itself is connected. */
  readonly daemonConnected: boolean
}

/** Injectable command runner for overlay CLI queries (`tailscale status --json`, `netbird status --json`). */
export type OverlayCommandRunner = (
  command: string,
  args: readonly string[],
  timeoutMs: number,
  signal?: AbortSignal,
) => Promise<string | undefined>

/** Configuration options for {@link OverlayPeerDiscovery}. */
export interface OverlayPeerDiscoveryOptions {
  /** Cache lifetime in milliseconds; defaults to `30_000`. */
  readonly cacheTtlMs?: number | undefined
  /** Per-CLI subprocess timeout in milliseconds; defaults to `3_000`. */
  readonly timeoutMs?: number | undefined
  /** Injectable command runner for deterministic unit tests. */
  readonly runCommand?: OverlayCommandRunner | undefined
  /** Clock function returning epoch milliseconds; defaults to `Date.now`. */
  readonly now?: (() => number) | undefined
}

const DEFAULT_CACHE_TTL_MS = 30_000
const DEFAULT_TIMEOUT_MS = 3_000

function defaultRunCommand(
  command: string,
  args: readonly string[],
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<string | undefined> {
  if (signal?.aborted) return Promise.resolve(undefined)
  return new Promise((resolve) => {
    const child = execFile(command, [...args], { timeout: timeoutMs, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (error, stdout) => {
      if (error !== null || typeof stdout !== 'string' || stdout.trim() === '') {
        resolve(undefined)
        return
      }
      resolve(stdout)
    })
    const onAbort = (): void => {
      child.kill()
      resolve(undefined)
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    child.once('exit', () => {
      signal?.removeEventListener('abort', onAbort)
    })
  })
}

/**
 * Whether an IPv4 address lies inside RFC 6598 CGNAT (`100.64.0.0/10`), used by Tailscale and NetBird.
 * @param address - IPv4 address string to inspect.
 * @returns `true` when `address` is inside `100.64.0.0/10`.
 */
export function isOverlayIpv4(address: string): boolean {
  if (isIP(address) !== 4) return false
  const parts = address.split('.').map(Number)
  return parts[0] === 100 && (parts[1] ?? 0) >= 64 && (parts[1] ?? 0) <= 127
}

/**
 * Whether an IPv6 address lies inside Tailscale's ULA prefix (`fd7a:115c:a1e0::/48`).
 * @param address - IPv6 address string to inspect.
 * @returns `true` when `address` is inside Tailscale's IPv6 ULA prefix.
 */
export function isTailscaleIpv6(address: string): boolean {
  return isIP(address) === 6 && address.toLowerCase().startsWith('fd7a:115c:a1e0:')
}

function stripCidr(raw: string): string {
  const slash = raw.indexOf('/')
  return (slash === -1 ? raw : raw.slice(0, slash)).trim()
}

function normalizeHostKey(raw: string): string {
  return raw.trim().toLowerCase().replace(/\.+$/u, '')
}

function shortLabelOf(name: string): string {
  const normalized = normalizeHostKey(name)
  const dot = normalized.indexOf('.')
  return dot === -1 ? normalized : normalized.slice(0, dot)
}

/** The object or array a program printed as JSON; `undefined` for other output. */
function jsonRecordOf(rawJson: string): Record<string, unknown> | undefined {
  let parsed: unknown
  try {
    parsed = JSON.parse(rawJson)
  } catch (_invalidJson) {
    return undefined
  }
  return typeof parsed === 'object' && parsed !== null ? parsed as Record<string, unknown> : undefined
}

/**
 * Parse the JSON output of `tailscale status --json` into normalized overlay peers.
 * @param rawJson - raw stdout string from `tailscale status --json`.
 * @returns discovered Tailscale peers (excluding self).
 */
export function parseTailscaleStatusJson(rawJson: string): readonly DiscoveredOverlayPeer[] {
  const record = jsonRecordOf(rawJson)
  if (record === undefined) return []
  const backendState = typeof record['BackendState'] === 'string' ? record['BackendState'] : ''
  const daemonConnected = backendState === 'Running'
  const peerMap = record['Peer']
  if (typeof peerMap !== 'object' || peerMap === null) return []
  const peers: DiscoveredOverlayPeer[] = []
  for (const entry of Object.values(peerMap as Record<string, unknown>)) {
    if (typeof entry !== 'object' || entry === null) continue
    const peer = entry as Record<string, unknown>
    const rawIps = Array.isArray(peer['TailscaleIPs']) ? peer['TailscaleIPs'] : []
    const ips = rawIps
      .filter((ip): ip is string => typeof ip === 'string' && ip.trim().length > 0)
      .map(stripCidr)
    const primaryIp = ips.find(ip => isIP(ip) === 4) ?? ips[0]
    if (primaryIp === undefined) continue
    const dnsName = typeof peer['DNSName'] === 'string' ? normalizeHostKey(peer['DNSName']) : ''
    const hostName = typeof peer['HostName'] === 'string' ? peer['HostName'].trim() : ''
    const peerName = hostName.length > 0 ? hostName : (dnsName.length > 0 ? shortLabelOf(dnsName) : primaryIp)
    const online = peer['Online'] === true
    peers.push({
      provider: 'tailscale',
      peerName,
      ...(dnsName.length > 0 ? { fqdn: dnsName } : {}),
      ip: primaryIp,
      ips,
      online,
      daemonConnected,
    })
  }
  return peers
}

/**
 * Parse the JSON output of `netbird status --json` into normalized overlay peers.
 * Supports self-hosted `*.netbird.selfhosted` peers in `100.x.y.z` (`peers.details[].fqdn`, `netbirdIp`, `status`).
 * @param rawJson - raw stdout string from `netbird status --json`.
 * @returns discovered NetBird peers.
 */
export function parseNetbirdStatusJson(rawJson: string): readonly DiscoveredOverlayPeer[] {
  const record = jsonRecordOf(rawJson)
  if (record === undefined) return []
  const management = record['management'] as Record<string, unknown> | undefined
  const daemonConnected = management?.['connected'] === true
  const peersContainer = record['peers'] as Record<string, unknown> | undefined
  const details = Array.isArray(peersContainer?.['details']) ? peersContainer['details'] : []
  const peers: DiscoveredOverlayPeer[] = []
  for (const entry of details) {
    if (typeof entry !== 'object' || entry === null) continue
    const peer = entry as Record<string, unknown>
    const rawIp = typeof peer['netbirdIp'] === 'string' ? stripCidr(peer['netbirdIp']) : ''
    if (rawIp.length === 0 || isIP(rawIp) === 0) continue
    const fqdn = typeof peer['fqdn'] === 'string' ? normalizeHostKey(peer['fqdn']) : ''
    const hostName = typeof peer['hostname'] === 'string' ? peer['hostname'].trim() : ''
    const peerName = hostName.length > 0 ? hostName : (fqdn.length > 0 ? shortLabelOf(fqdn) : rawIp)
    const status = typeof peer['status'] === 'string' ? peer['status'].toLowerCase() : ''
    const online = status === 'connected'
    peers.push({
      provider: 'netbird',
      peerName,
      ...(fqdn.length > 0 ? { fqdn } : {}),
      ip: rawIp,
      ips: [rawIp],
      online,
      daemonConnected,
    })
  }
  return peers
}

/**
 * Infer overlay provider metadata from static hostname, IP address, or `ProxyCommand` heuristics
 * when no live CLI peer matched directly.
 * @param host - SSH hostname or IP address.
 * @param proxyCommand - optional `ProxyCommand` from `~/.ssh/config`.
 * @returns inferred {@link SshOverlayInfo}, or `undefined` when no overlay signal is present.
 */
export function detectOverlayHeuristic(host: string, proxyCommand?: string): SshOverlayInfo | undefined {
  const normalized = normalizeHostKey(host)
  const proxyLower = proxyCommand?.toLowerCase() ?? ''
  if (proxyLower.includes('netbird') || normalized.endsWith('.nb.internal') || /\.netbird(?:\.|$)/u.test(normalized)) {
    return {
      provider: 'netbird',
      ...(isIP(normalized) === 0 ? { peerName: shortLabelOf(normalized) } : { ip: normalized }),
    }
  }
  if (proxyLower.includes('tailscale') || normalized.endsWith('.ts.net') || isTailscaleIpv6(normalized)) {
    return {
      provider: 'tailscale',
      ...(isIP(normalized) === 0 ? { peerName: shortLabelOf(normalized) } : { ip: normalized }),
    }
  }
  if (isOverlayIpv4(normalized)) {
    return {
      provider: 'tailscale',
      ip: normalized,
    }
  }
  return undefined
}

function sanitizeOverlayAlias(raw: string): string {
  const cleaned = raw
    .replace(/[^a-zA-Z0-9_.-]+/gu, '-')
    .replace(/^[^a-zA-Z0-9]+/u, '')
    .replace(/-{2,}/gu, '-')
    .replace(/-+$/u, '')
  return cleaned.length > 0 && SSH_ALIAS_PATTERN.test(cleaned) ? cleaned : 'overlay-peer'
}

/**
 * Cached, refreshable Tailscale and NetBird peer discovery service.
 * Queries `tailscale status --json` and `netbird status --json` concurrently with a short timeout
 * and merges live peer state with static `~/.ssh/config` heuristics.
 */
export class OverlayPeerDiscovery {
  private readonly cacheTtlMs: number
  private readonly timeoutMs: number
  private readonly runCommand: OverlayCommandRunner
  private readonly now: () => number
  private cachedPeers: readonly DiscoveredOverlayPeer[] = []
  private cachedAt = 0
  private inFlight: Promise<readonly DiscoveredOverlayPeer[]> | undefined
  private readonly listeners = new Set<(peers: readonly DiscoveredOverlayPeer[]) => void>()
  private readonly lifetime = new AbortController()

  /**
   * @param options - optional cache TTL, CLI timeout, and test command runner.
   */
  constructor(options: OverlayPeerDiscoveryOptions = {}) {
    this.cacheTtlMs = options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
    this.runCommand = options.runCommand ?? defaultRunCommand
    this.now = options.now ?? Date.now
  }

  /**
   * Whether the in-memory peer snapshot has never been populated or has exceeded `cacheTtlMs`.
   * @returns `true` when a background refresh should run.
   */
  isStale(): boolean {
    return this.cachedAt === 0 || this.now() - this.cachedAt >= this.cacheTtlMs
  }

  /**
   * Subscribe to changes in the discovered overlay peer snapshot.
   * @param listener - invoked whenever a refresh observes a changed peer set.
   * @returns disposer removing `listener`.
   */
  onChanged(listener: (peers: readonly DiscoveredOverlayPeer[]) => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /**
   * Start or join a background single-flight refresh independent of any single caller's `AbortSignal`.
   * @returns the shared refresh promise.
   */
  refreshInBackground(): Promise<readonly DiscoveredOverlayPeer[]> {
    if (this.lifetime.signal.aborted) return Promise.resolve(this.cachedPeers)
    this.inFlight ??= this.queryBoth(this.lifetime.signal).finally(() => {
      this.inFlight = undefined
    })
    return this.inFlight
  }

  /**
   * Abort any in-flight CLI query and clear change listeners on service teardown.
   */
  dispose(): void {
    this.lifetime.abort()
    this.listeners.clear()
  }

  /**
   * Discover peers from Tailscale and NetBird CLIs, returning cached peers while fresh.
   * @param options - set `force: true` to bypass the cache and re-query both daemons.
   * @param signal - optional cancellation signal.
   * @returns deduplicated list of discovered overlay peers.
   */
  async discover(
    options: { readonly force?: boolean } = {},
    signal?: AbortSignal,
  ): Promise<readonly DiscoveredOverlayPeer[]> {
    signal?.throwIfAborted()
    if (options.force !== true && !this.isStale()) {
      return this.cachedPeers
    }
    const task = this.refreshInBackground()
    if (signal === undefined) return task
    return untilAborted(task, signal, {
      aborted: reason => asError(reason, 'Overlay peer discovery aborted'),
      failed: error => asError(error, 'Overlay peer discovery failed'),
    })
  }

  /**
   * Return the most recently discovered peers without invoking any CLI.
   * @returns cached peer snapshot.
   */
  peek(): readonly DiscoveredOverlayPeer[] {
    return this.cachedPeers
  }

  /**
   * Match an SSH host (and optional `ProxyCommand`) against live discovered peers, falling back to
   * static overlay heuristics.
   * @param host - profile hostname or IP address.
   * @param proxyCommand - optional OpenSSH `ProxyCommand`.
   * @param peers - optional peer list; defaults to {@link peek}.
   * @returns structured {@link SshOverlayInfo}, or `undefined` for ordinary non-overlay hosts.
   */
  matchHost(
    host: string,
    proxyCommand?: string,
    peers: readonly DiscoveredOverlayPeer[] = this.cachedPeers,
  ): SshOverlayInfo | undefined {
    const target = normalizeHostKey(host)
    if (target.length === 0) return undefined
    const targetShort = isIP(target) === 0 ? shortLabelOf(target) : undefined
    const matched = peers.find((peer) => {
      if (peer.ips.some(ip => normalizeHostKey(ip) === target)) return true
      if (peer.fqdn !== undefined && normalizeHostKey(peer.fqdn) === target) return true
      if (normalizeHostKey(peer.peerName) === target) return true
      if (targetShort !== undefined && targetShort.length > 0 && normalizeHostKey(peer.peerName) === targetShort) {
        return target.endsWith('.ts.net') || /\.netbird(?:\.|$)/u.test(target) || target.endsWith('.nb.internal')
      }
      return false
    })
    if (matched !== undefined) {
      return {
        provider: matched.provider,
        peerName: matched.peerName,
        ip: matched.ip,
        online: matched.online,
        daemonConnected: matched.daemonConnected,
      }
    }
    return detectOverlayHeuristic(host, proxyCommand)
  }

  /**
   * Compute connectable online overlay peer candidates that are not already represented by a saved
   * SSH profile or `~/.ssh/config` host (deduplicated by IP, FQDN, and peer name).
   * @param savedProfiles - currently saved SSH profiles.
   * @param configHosts - concrete hosts from `~/.ssh/config` (`alias` and `host`).
   * @param peers - discovered overlay peers.
   * @returns deduplicated list of connectable overlay SSH candidates.
   */
  candidatesNotIn(
    savedProfiles: readonly Pick<SshProfile, 'alias' | 'host' | 'hidden'>[],
    configHosts: readonly { readonly alias: string; readonly host: string }[],
    peers: readonly DiscoveredOverlayPeer[] = this.cachedPeers,
  ): readonly SshOverlayCandidate[] {
    const knownKeys = new Set<string>()
    for (const profile of savedProfiles) {
      if (profile.hidden === true) continue
      knownKeys.add(normalizeHostKey(profile.alias))
      knownKeys.add(normalizeHostKey(profile.host))
    }
    for (const entry of configHosts) {
      knownKeys.add(normalizeHostKey(entry.alias))
      knownKeys.add(normalizeHostKey(entry.host))
    }
    const seenCandidates = new Set<string>()
    const candidates: SshOverlayCandidate[] = []
    for (const peer of peers) {
      if (!peer.online) continue
      const peerKeys = [
        normalizeHostKey(peer.ip),
        ...peer.ips.map(normalizeHostKey),
        normalizeHostKey(peer.peerName),
        ...(peer.fqdn === undefined ? [] : [normalizeHostKey(peer.fqdn)]),
      ]
      if (peerKeys.some(key => knownKeys.has(key) || seenCandidates.has(key))) continue
      for (const key of peerKeys) seenCandidates.add(key)
      const alias = sanitizeOverlayAlias(peer.peerName)
      candidates.push({
        alias,
        host: peer.ip,
        label: peer.peerName,
        overlay: {
          provider: peer.provider,
          peerName: peer.peerName,
          ip: peer.ip,
          online: peer.online,
          daemonConnected: peer.daemonConnected,
        },
      })
    }
    return candidates
  }

  private async queryBoth(signal?: AbortSignal): Promise<readonly DiscoveredOverlayPeer[]> {
    const [tailscaleRaw, netbirdRaw] = await Promise.all([
      this.runCommand('tailscale', ['status', '--json'], this.timeoutMs, signal),
      this.runCommand('netbird', ['status', '--json'], this.timeoutMs, signal),
    ])
    if (this.lifetime.signal.aborted) return this.cachedPeers
    const peers: DiscoveredOverlayPeer[] = [
      ...(tailscaleRaw === undefined ? [] : parseTailscaleStatusJson(tailscaleRaw)),
      ...(netbirdRaw === undefined ? [] : parseNetbirdStatusJson(netbirdRaw)),
    ]
    const previousKey = JSON.stringify(this.cachedPeers)
    const nextFrozen = Object.freeze(peers)
    const nextKey = JSON.stringify(nextFrozen)
    this.cachedPeers = nextFrozen
    this.cachedAt = this.now()
    if (nextKey !== previousKey) {
      for (const listener of [...this.listeners]) {
        try {
          listener(this.cachedPeers)
        } catch (_listenerError: unknown) {
          // Listener containment: one throwing observer must not break remaining followers.
        }
      }
    }
    return this.cachedPeers
  }
}
