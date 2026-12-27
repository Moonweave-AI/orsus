/**
 * Shared test harness for `environment-egress`: in-memory `CredentialProvider`,
 * real loopback HTTPS/HTTP echo servers, and Cordis boot helpers with quiescent cleanup.
 */

import { mkdtemp, rm } from 'node:fs/promises'
import { createServer as createHttpServer, type IncomingMessage, type Server as HttpServer, type ServerResponse } from 'node:http'
import { createServer as createHttpsServer, type Server as HttpsServer } from 'node:https'
import { connect as netConnect, type AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@moonweaveai/cordis'
import { createFakeClock, MemoryStorageMedia, mountMemoryStorageDomain, type FakeClock } from '@moonweaveai/orsus-agent-loop-testkit'
import CredentialProvider, {
  type CredentialInfo,
  type CredentialKey,
  type CredentialRecord,
  type CredentialRecordEntry,
  type CredentialRecordInfo,
  type CredentialRef,
  type ResolvedCredential,
} from '@moonweaveai/orsus-credentials'
import {
  Config,
  createEnvironmentEgressPlugin,
  type AddressConnector,
  type ConfigInput,
  type DnsResolver,
  type HostNetwork,
  type EgressErrorPayload,
  type UpstreamDialer,
} from '../../src/index.ts'
import { createLoopbackTlsCertificate, type TestTlsCertificate } from './tls.ts'

/** Parse a gateway or forward-proxy JSON error body with typed access. */
export function parseErrorPayload(body: string): EgressErrorPayload {
  return JSON.parse(body) as EgressErrorPayload
}

/** In-memory `CredentialProvider` for tests with zero ambient process-environment reads. */
export class MemoryCredentials extends CredentialProvider {
  private readonly refs = new Map<string, string>()
  private readonly records = new Map<string, CredentialRecord>()
  /** Resolutions wait for this promise when set, so tests can hold a gateway request mid-flight. */
  gate: Promise<void> | undefined

  constructor(ctx: Context, seed: Record<string, string> = {}) {
    super(ctx)
    for (const [k, v] of Object.entries(seed)) {
      if (v.length > 0) this.refs.set(k, v)
    }
  }

  protected override async resolveCredential(ref: CredentialRef): Promise<ResolvedCredential | undefined> {
    await this.gate
    const value = this.refs.get(ref)
    return value !== undefined && value.length > 0 ? { value, source: 'memory' } : undefined
  }

  override async describe(ref: CredentialRef): Promise<CredentialInfo> {
    const value = this.refs.get(ref)
    return value !== undefined && value.length > 0
      ? { configured: true, source: 'memory', writable: true }
      : { configured: false, writable: true }
  }

  override async set(ref: CredentialRef, value: string): Promise<void> {
    if (value.length === 0) throw new TypeError('credential value must be non-empty')
    this.refs.set(ref, value)
    this.notifyUpdated(ref)
  }

  override async unset(ref: CredentialRef): Promise<void> {
    this.refs.delete(ref)
    this.notifyUpdated(ref)
  }

  protected override async readCredentialRecord(key: CredentialKey): Promise<CredentialRecord | undefined> {
    return this.records.get(key)
  }

  override async describeRecord(key: CredentialKey): Promise<CredentialRecordInfo> {
    const rec = this.records.get(key)
    return rec === undefined ? { configured: false, writable: true } : { configured: true, kind: rec.kind, writable: true }
  }

  override async listRecords(): Promise<readonly CredentialRecordEntry[]> {
    return [...this.records.entries()].map(([key, rec]) => ({ key: key as CredentialKey, kind: rec.kind }))
  }

  protected override async modifyCredentialRecord(
    key: CredentialKey,
    mutate: (current: CredentialRecord | undefined) => Promise<CredentialRecord | undefined>,
  ): Promise<CredentialRecord | undefined> {
    const current = this.records.get(key)
    const next = await mutate(current)
    if (next !== undefined) {
      this.records.set(key, next)
      this.notifyRecordUpdated(key)
      return next
    }
    return current
  }

  override async deleteRecord(key: CredentialKey): Promise<void> {
    this.records.delete(key)
    this.notifyRecordUpdated(key)
  }
}

export interface RecordedUpstreamRequest {
  readonly method: string
  readonly url: string
  readonly headers: Readonly<Record<string, string | string[] | undefined>>
  readonly body: string
  readonly sni: string | undefined
}

export interface LoopbackHttpsUpstream {
  readonly port: number
  readonly cert: TestTlsCertificate
  readonly requests: RecordedUpstreamRequest[]
  readonly connectionCount: () => number
  close(): Promise<void>
}

export async function startLoopbackHttpsUpstream(
  dnsNames: readonly string[],
  customHandler?: (req: IncomingMessage, res: ServerResponse, body: string) => void,
): Promise<LoopbackHttpsUpstream> {
  const cert = createLoopbackTlsCertificate(dnsNames)
  const requests: RecordedUpstreamRequest[] = []
  let connections = 0

  const server: HttpsServer = createHttpsServer({ key: cert.keyPem, cert: cert.certPem }, (req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => { chunks.push(chunk) })
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8')
      const tlsSocket = req.socket as { servername?: string }
      requests.push({
        method: req.method ?? 'GET',
        url: req.url ?? '/',
        headers: { ...req.headers },
        body,
        sni: tlsSocket.servername,
      })
      if (customHandler !== undefined) {
        customHandler(req, res, body)
        return
      }
      const payload = JSON.stringify({
        ok: true,
        method: req.method,
        url: req.url,
        sni: tlsSocket.servername,
        body,
      })
      res.writeHead(200, {
        'content-type': 'application/json',
        'content-length': String(Buffer.byteLength(payload)),
      })
      res.end(payload)
    })
  })

  server.on('secureConnection', () => { connections++ })

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', reject)
      resolve()
    })
  })

  const addr = server.address() as AddressInfo
  return {
    port: addr.port,
    cert,
    requests,
    connectionCount: () => connections,
    close: () => new Promise<void>((resolve) => {
      server.close(() => { resolve() })
      server.closeAllConnections()
    }),
  }
}

export interface LoopbackHttpUpstream {
  readonly port: number
  readonly requests: RecordedUpstreamRequest[]
  close(): Promise<void>
}

export async function startLoopbackHttpUpstream(): Promise<LoopbackHttpUpstream> {
  const requests: RecordedUpstreamRequest[] = []
  const server: HttpServer = createHttpServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => { chunks.push(chunk) })
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8')
      requests.push({
        method: req.method ?? 'GET',
        url: req.url ?? '/',
        headers: { ...req.headers },
        body,
        sni: undefined,
      })
      const payload = JSON.stringify({ ok: true, method: req.method, url: req.url, host: req.headers.host, body })
      res.writeHead(200, {
        'content-type': 'application/json',
        'content-length': String(Buffer.byteLength(payload)),
      })
      res.end(payload)
    })
  })

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', reject)
      resolve()
    })
  })

  const addr = server.address() as AddressInfo
  return {
    port: addr.port,
    requests,
    close: () => new Promise<void>((resolve) => {
      server.close(() => { resolve() })
      server.closeAllConnections()
    }),
  }
}

/** Build a loopback dialer mapping approved domain+port pairs to local 127.0.0.1 ports. */
export function createLoopbackDialer(routes: ReadonlyMap<string, number>): UpstreamDialer {
  return (host: string, port: number) => {
    const mappedPort = routes.get(`${host}:${port}`) ?? routes.get(host)
    if (mappedPort === undefined) {
      throw new Error(`No loopback route configured for ${host}:${port}`)
    }
    return netConnect({ host: '127.0.0.1', port: mappedPort })
  }
}

/**
 * Loopback stand-ins for name resolution and connecting: each routed hostname resolves to a distinct public-looking
 * address, and connecting to that address and port reaches the routed loopback listener.
 */
export function createLoopbackNetwork(routes: ReadonlyMap<string, number>): {
  readonly resolver: DnsResolver
  readonly connector: AddressConnector
} {
  const addresses = new Map<string, string>()
  for (const key of routes.keys()) {
    const host = key.split(':')[0] ?? key
    if (!addresses.has(host)) addresses.set(host, `198.51.100.${addresses.size + 1}`)
  }
  return {
    resolver: async (hostname) => {
      const address = addresses.get(hostname)
      return address === undefined ? [] : [address]
    },
    connector: ({ host, port }) => {
      for (const [name, address] of addresses) {
        if (address !== host) continue
        const mapped = routes.get(`${name}:${port}`) ?? routes.get(name)
        if (mapped !== undefined) return netConnect({ host: '127.0.0.1', port: mapped })
      }
      throw new Error(`No loopback route configured for ${host}:${port}`)
    },
  }
}

export interface BootedEgressHarness {
  readonly ctx: Context
  readonly clock: FakeClock
  readonly tempRoot: string
  readonly media: MemoryStorageMedia
  dispose(): Promise<void>
}

export interface BootEgressOptions {
  readonly network?: HostNetwork | undefined
  readonly config?: ConfigInput | undefined
  readonly secrets?: Record<string, string> | undefined
  readonly upstreamCaPems?: readonly string[] | undefined
  /** Hostname (or `host:port`) to loopback port routes used by the gateway, DNS forwarder, and forward proxy. */
  readonly routes?: ReadonlyMap<string, number> | undefined
  readonly dialUpstream?: UpstreamDialer | undefined
  readonly dnsResolver?: DnsResolver | undefined
  readonly connectAddress?: AddressConnector | undefined
  readonly media?: MemoryStorageMedia | undefined
}

export async function bootEgressHarness(options: BootEgressOptions = {}): Promise<BootedEgressHarness> {
  // Use a short /tmp prefix so Unix socket paths never exceed macOS/Linux sun_path limits (104 bytes).
  const tempRoot = await mkdtemp(join(tmpdir(), 'orsus-eg-'))
  const socketRoot = join(tempRoot, 'sock')
  const ctx = new Context()
  const clock = createFakeClock(new Date(1_700_000_000_000))
  const media = options.media ?? new MemoryStorageMedia()

  await mountMemoryStorageDomain(ctx, { media })
  await ctx.plugin(MemoryCredentials, options.secrets ?? {})

  const network = options.routes === undefined ? undefined : createLoopbackNetwork(options.routes)
  const plugin = createEnvironmentEgressPlugin({
    clock,
    host: { runtimeDir: undefined, tmpDir: tempRoot },
    dialUpstream: options.dialUpstream ?? (options.routes === undefined ? undefined : createLoopbackDialer(options.routes)),
    dnsResolver: options.dnsResolver ?? network?.resolver,
    connectAddress: options.connectAddress ?? network?.connector,
    // Specs never read the proxy or VPN settings of the machine they run on.
    network: options.network ?? { platform: 'aix' },
  })
  const parsedConfig = Config({
    socketRoot,
    ...(options.upstreamCaPems === undefined ? {} : { upstreamCaPems: [...options.upstreamCaPems] }),
    ...options.config,
  })
  await ctx.plugin(plugin, parsedConfig)

  return {
    ctx,
    clock,
    tempRoot,
    media,
    async dispose() {
      await ctx.fiber.dispose()
      await rm(tempRoot, { recursive: true, force: true })
    },
  }
}
