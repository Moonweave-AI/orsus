/**
 * Plugin configuration of the A2A adapter and its load-time validation.
 * @module @moonweaveai/dsh-experimental-a2a/config
 */

import z from '@moonweaveai/schemastery'
import { A2aError } from './errors.ts'

/** Pattern of a caller id and of a peer name. The caller id becomes part of a bus principal. */
export const IDENTIFIER_PATTERN = /^[A-Za-z0-9._-]{1,64}$/

/** One resident reachable over A2A. */
export interface ExposedResident {
  /** Resident id. The resident must exist when the plugin loads. */
  readonly id: string
  /** Card description; the charter purpose when absent. */
  readonly description?: string | undefined
}

/** One external agent allowed to call the endpoint. */
export interface CallerConfig {
  /** Stable caller id matching {@link IDENTIFIER_PATTERN}. */
  readonly id: string
  /** Lowercase hex SHA-256 of the caller's bearer token. The token itself is never configured. */
  readonly tokenSha256: string
}

/** The HTTP listener. Absent means the adapter serves in-process only. */
export interface ServerConfig {
  /** Interface the listener binds. The default accepts connections from this machine only. */
  readonly host: string
  /** TCP port; 0 asks the operating system for a free port. */
  readonly port: number
  /** Path prefix. The endpoint of resident `r` is `<basePath>/r`. */
  readonly basePath: string
  /** Externally reachable origin written into Agent Cards. */
  readonly publicUrl: string
  /** Largest accepted request body. */
  readonly maxBodyBytes: number
  /** Time a request may take to arrive completely. */
  readonly requestTimeoutMs: number
  /** Whether an Agent Card is served without authentication. */
  readonly publicCard: boolean
}

/** Key file that signs Agent Cards. */
export interface CardSigningConfig {
  /** `kid` of the signature. */
  readonly keyId: string
  /** Path of a PEM-encoded P-256 private key, read once when the plugin loads. */
  readonly privateKeyFile: string
}

/** One external A2A agent that this deployment may call. */
export interface PeerConfig {
  /** Name used by the caller of the client. */
  readonly name: string
  /** JSON-RPC endpoint. `https:` is required except for a loopback host. */
  readonly url: string
  /** Name of the environment variable that holds the peer's bearer token. */
  readonly bearerTokenEnv?: string | undefined
}

/** Adapter configuration. Misconfiguration fails when the plugin loads. */
export interface Config {
  /** Bus budget account charged for tasks. */
  readonly budgetRef: string
  /**
   * Serve a resident only when Workforce admission is mounted and allows it. While required and unavailable, every
   * exposed resident is refused. Workforce is the only refusal of a resident whose probation failed or ended.
   */
  readonly requireWorkforceAdmission: boolean
  /** Residents served over A2A. */
  readonly residents: ExposedResident[]
  /** Authorized callers. Required when `server` is set. */
  readonly callers: CallerConfig[]
  /** Longest accepted message text. */
  readonly maxTextChars: number
  /** Most messages one task keeps. */
  readonly maxMessagesPerTask: number
  /** Most non-terminal tasks one caller may hold. */
  readonly maxOpenTasksPerCaller: number
  /** `ListTasks` page size when the caller names none. */
  readonly defaultPageSize: number
  /** Largest `ListTasks` page size. */
  readonly maxPageSize: number
  /** HTTP listener of the A2A endpoint. Required when `residents` or `callers` are set. */
  readonly server?: ServerConfig | undefined
  /** Signs Agent Cards when set. */
  readonly cardSigning?: CardSigningConfig | undefined
  /** External agents the client may call. */
  readonly peers: PeerConfig[]
  /** Time one peer call may take. */
  readonly peerTimeoutMs: number
  /** Largest accepted peer response body. */
  readonly peerMaxResponseBytes: number
}

/** Config input as written in cordis.yml. */
export type ConfigInput = Partial<Omit<Config, 'server' | 'cardSigning' | 'residents' | 'callers' | 'peers'>> & {
  residents?: ExposedResident[]
  callers?: CallerConfig[]
  peers?: PeerConfig[]
  server?: (Pick<ServerConfig, 'port' | 'publicUrl'> & Partial<ServerConfig>) | undefined
  cardSigning?: CardSigningConfig | undefined
}

/** Loader config validator. */
export const Config: z<ConfigInput, Config> = z.object({
  budgetRef: z.string().min(1).default('a2a'),
  requireWorkforceAdmission: z.boolean().default(true),
  residents: z.array(z.object({
    id: z.string().min(1).required(),
    description: z.union([z.string().min(1), z.const(undefined)]),
  })).default([]),
  callers: z.array(z.object({
    id: z.string().pattern(IDENTIFIER_PATTERN).required(),
    tokenSha256: z.string().pattern(/^[0-9a-f]{64}$/).required(),
  })).default([]),
  maxTextChars: z.number().step(1).min(1).default(20_000),
  maxMessagesPerTask: z.number().step(1).min(2).default(100),
  maxOpenTasksPerCaller: z.number().step(1).min(1).default(20),
  defaultPageSize: z.number().step(1).min(1).default(20),
  maxPageSize: z.number().step(1).min(1).default(100),
  server: z.union([z.object({
    host: z.string().min(1).default('127.0.0.1'),
    port: z.number().step(1).min(0).max(65_535).required(),
    basePath: z.string().pattern(/^(\/[A-Za-z0-9._~-]+)+$/).default('/a2a'),
    publicUrl: z.string().min(1).required(),
    maxBodyBytes: z.number().step(1).min(1).default(1_048_576),
    requestTimeoutMs: z.number().step(1).min(1).default(30_000),
    publicCard: z.boolean().default(false),
  }), z.const(undefined)]),
  cardSigning: z.union([z.object({
    keyId: z.string().min(1).required(),
    privateKeyFile: z.string().min(1).required(),
  }), z.const(undefined)]),
  peers: z.array(z.object({
    name: z.string().pattern(IDENTIFIER_PATTERN).required(),
    url: z.string().min(1).required(),
    bearerTokenEnv: z.union([z.string().pattern(/^[A-Za-z_][A-Za-z0-9_]*$/), z.const(undefined)]),
  })).default([]),
  peerTimeoutMs: z.number().step(1).min(1).default(30_000),
  peerMaxResponseBytes: z.number().step(1).min(1).default(1_048_576),
})

/**
 * Whether a host name is a loopback address.
 * @param hostname - host from a URL, with IPv6 brackets when present.
 * @returns true for `localhost`, `127.0.0.1`, and `[::1]`.
 */
export function isLoopbackHost(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]'
}

/**
 * Parse an endpoint URL and require TLS unless the host is loopback.
 * @param value - URL text.
 * @param field - config field named in the failure.
 * @returns the parsed URL.
 * @throws A2aError `config-invalid` when the text is not an `https:` URL, or an `http:` URL on a loopback host.
 */
export function parseEndpointUrl(value: string, field: string): URL {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    // URL rejects text that is not absolute; the failure below names the field.
    throw new A2aError('config-invalid', `${field} must be an absolute URL.`)
  }
  const secure = url.protocol === 'https:' || (url.protocol === 'http:' && isLoopbackHost(url.hostname))
  if (!secure) throw new A2aError('config-invalid', `${field} must use https, or http on a loopback host.`)
  if (url.username !== '' || url.password !== '') throw new A2aError('config-invalid', `${field} must not contain credentials.`)
  return url
}

/**
 * Reject a config the loader did not validate or whose fields conflict.
 * @param config - validated config.
 * @throws A2aError `config-invalid` when ids or caller token digests repeat, page sizes conflict, a URL is unsafe,
 *   `server` lacks residents or callers,
 *   or residents or callers are set without `server`.
 */
export function assertA2aConfig(config: Config): void {
  if (config.defaultPageSize > config.maxPageSize) {
    throw new A2aError('config-invalid', 'defaultPageSize must not exceed maxPageSize.')
  }
  assertUnique(config.residents.map(resident => resident.id), 'residents')
  assertUnique(config.callers.map(caller => caller.id), 'callers')
  if (new Set(config.callers.map(caller => caller.tokenSha256)).size !== config.callers.length) {
    throw new A2aError('config-invalid', 'callers must not share a token digest.')
  }
  assertUnique(config.peers.map(peer => peer.name), 'peers')
  for (const peer of config.peers) parseEndpointUrl(peer.url, `peers.${peer.name}.url`)
  if (config.server === undefined) {
    if (config.residents.length > 0 || config.callers.length > 0) {
      throw new A2aError('config-invalid', 'residents and callers need a server section.')
    }
    return
  }
  if (config.residents.length === 0) throw new A2aError('config-invalid', 'server needs at least one entry in residents.')
  if (config.callers.length === 0) throw new A2aError('config-invalid', 'server needs at least one entry in callers.')
  const origin = parseEndpointUrl(config.server.publicUrl, 'server.publicUrl')
  if (origin.pathname !== '/' || origin.search !== '' || origin.hash !== '') {
    throw new A2aError('config-invalid', 'server.publicUrl must be an origin without a path, query, or fragment.')
  }
}

function assertUnique(values: readonly string[], field: string): void {
  if (new Set(values).size !== values.length) throw new A2aError('config-invalid', `${field} must not repeat an id.`)
}
