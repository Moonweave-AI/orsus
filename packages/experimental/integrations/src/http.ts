/**
 * Requests of a connection to its own server: address rules, credentials, deadline, size limit, retries of reads, and
 * typed failures.
 * @module @moonweaveai/orsus-experimental-integrations/http
 */

import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'
import { proxyRouteFor } from '@moonweaveai/orsus-http-proxy'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import { IntegrationError, localizedIntegrationError } from './errors.ts'
import type {
  AppHttp, AppRequest, AppResponse, AuthMethod, AuthValues, IntegrationProblem, ListResult, OutgoingRequest, PageStyle,
} from './types.ts'

/** One IP entry returned by a {@link HostResolver}. */
export type ResolvedHostAddress = string | { readonly address: string }

/** Resolves a host name to its IPv4 and IPv6 addresses. */
export type HostResolver = (hostname: string) => Promise<readonly ResolvedHostAddress[]> | readonly ResolvedHostAddress[]

/** Bounds and hooks of {@link createAppHttp}. */
export interface AppHttpOptions {
  /** Server address of the connection. */
  readonly baseUrl: string
  /** Sign-in method. */
  readonly method: AuthMethod
  /** Reads the current sign-in values before every request, so a renewed token applies at once. */
  readonly values: () => Promise<AuthValues>
  /** Ends every request. */
  readonly signal: AbortSignal
  /** Deadline of one request in milliseconds. */
  readonly timeoutMs: number
  /** Largest accepted body in bytes. */
  readonly maxBytes: number
  /** Most repeats of a read that the server asked to slow down or could not answer. */
  readonly maxRetries: number
  /** Longest wait before a repeat in milliseconds; a longer request of the server fails with `rate-limited`. */
  readonly maxWaitMs: number
  /** Waits before a repeat. */
  readonly sleep: (ms: number, signal: AbortSignal) => Promise<void>
  /** `fetch` implementation; defaults to the platform's. */
  readonly fetch?: typeof fetch
  /** Optional DNS resolver used before connecting; defaults to `node:dns/promises` `lookup`. */
  readonly resolveHost?: HostResolver
}

/** Cloud metadata service host names that expose host or instance credentials. */
const BLOCKED_HOSTNAMES = new Set([
  'metadata.google.internal',
  'metadata',
  'instance-data',
  'instance-data.ec2.internal',
  'metadata.azure.internal',
  'metadata.tencentyun.com',
  'metadata.aliyuncs.com',
])

const DNS_UNRESOLVED_CODES = new Set(['ENOTFOUND', 'EAI_AGAIN', 'EAI_NONAME', 'EAI_NODATA', 'EAI_FAIL'])

function isLoopbackHost(cleanHost: string): boolean {
  return cleanHost === 'localhost'
    || cleanHost.endsWith('.localhost')
    || cleanHost === '::1'
    || cleanHost === '0.0.0.0'
    || cleanHost.startsWith('127.')
    || cleanHost.startsWith('::ffff:127.')
    || cleanHost === '::ffff:7f00:1'
}

function readEnvVar(env: NodeJS.ProcessEnv, names: readonly string[], platform: NodeJS.Platform): string | undefined {
  for (const name of names) {
    const direct = env[name]
    if (direct !== undefined) return direct
  }
  if (platform !== 'win32') return undefined
  const lowerNames = names.map(name => name.toLowerCase())
  const keys = Object.keys(env)
  for (const lower of lowerNames) {
    for (const key of keys) {
      if (key.toLowerCase() === lower) {
        const val = env[key]
        if (val !== undefined) return val
      }
    }
  }
  return undefined
}

function hostMatchesNoProxy(cleanHost: string, port: string, noProxyRaw: string): boolean {
  for (const rawRule of noProxyRaw.split(',')) {
    const trimmed = rawRule.trim().toLowerCase()
    if (trimmed === '') continue
    if (trimmed === '*') return true
    const bracketEnd = trimmed.startsWith('[') ? trimmed.indexOf(']') : -1
    let ruleHost = trimmed
    let rulePort: string | undefined
    if (bracketEnd !== -1) {
      ruleHost = trimmed.slice(1, bracketEnd)
      if (trimmed[bracketEnd + 1] === ':') rulePort = trimmed.slice(bracketEnd + 2)
    } else {
      const colonIdx = trimmed.lastIndexOf(':')
      if (colonIdx !== -1 && /^\d+$/u.test(trimmed.slice(colonIdx + 1))) {
        ruleHost = trimmed.slice(0, colonIdx)
        rulePort = trimmed.slice(colonIdx + 1)
      }
    }
    if (rulePort !== undefined && rulePort !== port) continue
    const suffix = ruleHost.replace(/^\*?\./u, '')
    if (cleanHost === suffix || cleanHost.endsWith(`.${suffix}`)) return true
  }
  return false
}

/**
 * Determine whether an outbound HTTP(S) URL routes through the installed proxy, including the followed system proxy,
 * or through one the environment names.
 * When proxied, origin DNS resolution happens on the proxy rather than via local `dns.lookup`.
 * @param url - target HTTP or HTTPS request URL.
 * @param given - environment dictionary to decide by alone; without it the installed route and `process.env` count.
 * @param platform - host platform for Windows case-insensitive environment variable names; defaults to `process.platform`.
 * @returns true when an HTTP(S)/ALL proxy applies and `NO_PROXY` / loopback bypass does not exclude the host.
 */
export function isUrlProxied(
  url: URL,
  given?: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (given === undefined && proxyRouteFor(url).proxied) return true
  const env = given ?? process.env
  const rawHost = url.hostname.startsWith('[') && url.hostname.endsWith(']')
    ? url.hostname.slice(1, -1)
    : url.hostname
  const cleanHost = rawHost.toLowerCase().replace(/\.$/u, '')
  if (isLoopbackHost(cleanHost)) return false
  const proxyVar = url.protocol === 'https:'
    ? readEnvVar(env, ['HTTPS_PROXY', 'https_proxy', 'ALL_PROXY', 'all_proxy'], platform)
    : readEnvVar(env, ['HTTP_PROXY', 'http_proxy', 'ALL_PROXY', 'all_proxy'], platform)
  if (proxyVar === undefined || proxyVar.trim() === '') return false
  const noProxy = readEnvVar(env, ['NO_PROXY', 'no_proxy'], platform) ?? ''
  const effectivePort = url.port !== '' ? url.port : (url.protocol === 'https:' ? '443' : '80')
  return !hostMatchesNoProxy(cleanHost, effectivePort, noProxy)
}

function raceSignal<T>(work: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (signal === undefined) return work
  const aborted = (): Error => signal.reason instanceof Error ? signal.reason : new DOMException('Aborted', 'AbortError')
  if (signal.aborted) return Promise.reject(aborted())
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => {
      reject(aborted())
    }
    signal.addEventListener('abort', onAbort, { once: true })
    work.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort)
        reject(error instanceof Error ? error : new Error(String(error)))
      },
    )
  })
}

type Ipv6Words = readonly [number, number, number, number, number, number, number, number]

function parseIpv4Octets(ip: string): readonly [number, number, number, number] | undefined {
  const parts = ip.split('.')
  if (parts.length !== 4) return undefined
  const nums: number[] = []
  for (const part of parts) {
    if (!/^\d{1,3}$/u.test(part)) return undefined
    const n = Number(part)
    if (n < 0 || n > 255) return undefined
    nums.push(n)
  }
  return [nums[0] ?? 0, nums[1] ?? 0, nums[2] ?? 0, nums[3] ?? 0]
}

function isBlockedIpv4(a: number, b: number, c: number, d: number): boolean {
  // 169.254.0.0/16 covers IPv4 link-local and AWS/GCP/Azure/ECS/OpenStack metadata endpoints.
  if (a === 169 && b === 254) return true
  // 100.100.100.200 is Alibaba Cloud metadata; 192.0.0.192 is Oracle Cloud metadata.
  if (a === 100 && b === 100 && c === 100 && d === 200) return true
  if (a === 192 && b === 0 && c === 0 && d === 192) return true
  return false
}

function parseIpv6Words(ip: string): Ipv6Words | undefined {
  let normalized = ip.toLowerCase()
  if (normalized.includes('.')) {
    const lastColon = normalized.lastIndexOf(':')
    if (lastColon === -1) return undefined
    const octets = parseIpv4Octets(normalized.slice(lastColon + 1))
    if (octets === undefined) return undefined
    const high = ((octets[0] << 8) | octets[1]).toString(16)
    const low = ((octets[2] << 8) | octets[3]).toString(16)
    normalized = `${normalized.slice(0, lastColon)}:${high}:${low}`
  }
  const halves = normalized.split('::')
  if (halves.length > 2) return undefined
  const left = halves[0] === '' || halves[0] === undefined ? [] : halves[0].split(':')
  const right = halves.length === 2 ? (halves[1] === '' || halves[1] === undefined ? [] : halves[1].split(':')) : []
  if (halves.length === 1 && left.length !== 8) return undefined
  if (halves.length === 2 && left.length + right.length >= 8) return undefined
  const zeros = Array.from({ length: 8 - left.length - right.length }, () => '0')
  const groups = [...left, ...zeros, ...right]
  if (groups.length !== 8) return undefined
  const words: number[] = []
  for (const group of groups) {
    if (!/^[0-9a-f]{1,4}$/u.test(group)) return undefined
    words.push(Number.parseInt(group, 16))
  }
  return [
    words[0] ?? 0, words[1] ?? 0, words[2] ?? 0, words[3] ?? 0,
    words[4] ?? 0, words[5] ?? 0, words[6] ?? 0, words[7] ?? 0,
  ]
}

function isBlockedEmbeddedIpv4(high: number, low: number): boolean {
  return isBlockedIpv4((high >> 8) & 0xff, high & 0xff, (low >> 8) & 0xff, low & 0xff)
}

function isBlockedIpv6(w: Ipv6Words): boolean {
  // fe80::/10 link-local unicast.
  if ((w[0] & 0xffc0) === 0xfe80) return true
  // fd00:ec2::254 AWS EC2 IPv6 metadata service.
  if (w[0] === 0xfd00 && w[1] === 0x0ec2 && w[2] === 0 && w[3] === 0 && w[4] === 0 && w[5] === 0 && w[6] === 0 && w[7] === 0x0254) {
    return true
  }
  const zeroPrefix4 = w[0] === 0 && w[1] === 0 && w[2] === 0 && w[3] === 0
  // IPv4-mapped ::ffff:0:0/96 and IPv4-translated ::ffff:0:0:0/96.
  if (zeroPrefix4 && ((w[4] === 0 && w[5] === 0xffff) || (w[4] === 0xffff && w[5] === 0))) {
    return isBlockedEmbeddedIpv4(w[6], w[7])
  }
  // IPv4-compatible ::/96 excluding :: and ::1.
  if (zeroPrefix4 && w[4] === 0 && w[5] === 0 && !(w[6] === 0 && (w[7] === 0 || w[7] === 1))) {
    return isBlockedEmbeddedIpv4(w[6], w[7])
  }
  // NAT64 well-known prefix 64:ff9b::/96.
  if (w[0] === 0x0064 && w[1] === 0xff9b && w[2] === 0 && w[3] === 0 && w[4] === 0 && w[5] === 0) {
    return isBlockedEmbeddedIpv4(w[6], w[7])
  }
  // 6to4 2002::/16.
  if (w[0] === 0x2002) {
    return isBlockedEmbeddedIpv4(w[1], w[2])
  }
  return false
}

function isBlockedHostname(hostname: string): boolean {
  return BLOCKED_HOSTNAMES.has(hostname)
    || hostname.endsWith('.metadata.google.internal')
    || (hostname.startsWith('instance-data.') && hostname.endsWith('.ec2.internal'))
}

function inspectHostLiteral(rawHost: string): { readonly clean: string; readonly isLiteralIp: boolean } {
  const trimmed = rawHost.trim()
  if (trimmed === '' || /[\s\0/@?#\\]/u.test(trimmed)) {
    throw localizedIntegrationError('error.invalidHost', 'INTEGRATION_INVALID_INPUT')
  }
  const unbracketed = trimmed.startsWith('[') && trimmed.endsWith(']') ? trimmed.slice(1, -1) : trimmed
  let candidate = unbracketed
  if (candidate.includes('%')) {
    const beforeZone = candidate.slice(0, candidate.indexOf('%'))
    if (isIP(beforeZone) !== 6) throw localizedIntegrationError('error.invalidHost', 'INTEGRATION_INVALID_INPUT')
    candidate = beforeZone
  }
  const directKind = isIP(candidate)
  if (directKind === 4) {
    const octets = parseIpv4Octets(candidate)
    if (octets === undefined) throw localizedIntegrationError('error.invalidHost', 'INTEGRATION_INVALID_INPUT')
    if (isBlockedIpv4(octets[0], octets[1], octets[2], octets[3])) {
      throw localizedIntegrationError('error.metadataHost', 'INTEGRATION_INVALID_INPUT')
    }
    return { clean: candidate, isLiteralIp: true }
  }
  if (directKind === 6) {
    const words = parseIpv6Words(candidate)
    if (words === undefined) throw localizedIntegrationError('error.invalidHost', 'INTEGRATION_INVALID_INPUT')
    if (isBlockedIpv6(words)) throw localizedIntegrationError('error.metadataHost', 'INTEGRATION_INVALID_INPUT')
    return { clean: candidate.toLowerCase(), isLiteralIp: true }
  }
  const probeUrl = candidate.includes(':') ? `http://[${candidate}]/` : `http://${candidate}/`
  if (!URL.canParse(probeUrl)) throw localizedIntegrationError('error.invalidHost', 'INTEGRATION_INVALID_INPUT')
  const parsed = new URL(probeUrl)
  const rawCanon = parsed.hostname.startsWith('[') && parsed.hostname.endsWith(']')
    ? parsed.hostname.slice(1, -1)
    : parsed.hostname
  const canon = rawCanon.toLowerCase().replace(/\.$/u, '')
  if (canon === '') throw localizedIntegrationError('error.invalidHost', 'INTEGRATION_INVALID_INPUT')
  const canonKind = isIP(canon)
  if (canonKind === 4) {
    const octets = parseIpv4Octets(canon)
    if (octets !== undefined && isBlockedIpv4(octets[0], octets[1], octets[2], octets[3])) {
      throw localizedIntegrationError('error.metadataHost', 'INTEGRATION_INVALID_INPUT')
    }
    return { clean: canon, isLiteralIp: true }
  }
  if (canonKind === 6) {
    const words = parseIpv6Words(canon)
    if (words !== undefined && isBlockedIpv6(words)) {
      throw localizedIntegrationError('error.metadataHost', 'INTEGRATION_INVALID_INPUT')
    }
    return { clean: canon, isLiteralIp: true }
  }
  if (isBlockedHostname(canon)) {
    throw localizedIntegrationError('error.metadataHost', 'INTEGRATION_INVALID_INPUT')
  }
  return { clean: canon, isLiteralIp: false }
}

/**
 * Verify that a server host name or IP literal is not a cloud metadata or link-local address, both as written and
 * after DNS resolution. Localhost and private LAN addresses remain allowed for self-hosted servers.
 * @param host - host name or IP literal, with or without IPv6 brackets.
 * @param resolve - optional DNS resolver; defaults to `node:dns/promises` `lookup` across all address families.
 * @param signal - ends the wait for DNS.
 * @returns resolution when the host and every resolved IP are permitted.
 * @throws IntegrationError `INTEGRATION_INVALID_INPUT` when the host or any resolved IP is malformed or blocked.
 */
export async function assertServerHost(host: string, resolve?: HostResolver, signal?: AbortSignal): Promise<void> {
  const { clean, isLiteralIp } = inspectHostLiteral(host)
  if (isLiteralIp) return
  let entries: readonly ResolvedHostAddress[]
  if (resolve !== undefined) {
    entries = await raceSignal(Promise.resolve(resolve(clean)), signal)
  } else {
    try {
      entries = await raceSignal(lookup(clean, { all: true }), signal)
    } catch (error: unknown) {
      // A lookup that fails for any network reason is left to the request, which a proxy may resolve itself and
      // whose failure names the cause.
      const code = (error as NodeJS.ErrnoException | null)?.code
      if (typeof code === 'string' && (DNS_UNRESOLVED_CODES.has(code) || code.startsWith('E'))) return
      throw error
    }
  }
  for (const entry of entries) {
    const address = typeof entry === 'string' ? entry : entry.address
    inspectHostLiteral(address)
  }
}

/**
 * Validate a server address that a member typed.
 * @param input - typed address.
 * @returns the address without credentials, query, fragment, and trailing slash.
 * @throws IntegrationError `INTEGRATION_INVALID_INPUT` for another scheme, embedded credentials, or a metadata/link-local host.
 */
export function normalizeServer(input: string): string {
  const text = input.trim()
  const url = URL.canParse(text) ? new URL(text) : undefined
  if (url === undefined || (url.protocol !== 'https:' && url.protocol !== 'http:')) {
    throw localizedIntegrationError('error.invalidScheme', 'INTEGRATION_INVALID_INPUT')
  }
  if (url.username !== '' || url.password !== '') {
    throw localizedIntegrationError('error.embeddedCredentials', 'INTEGRATION_INVALID_INPUT')
  }
  inspectHostLiteral(url.hostname)
  return `${url.origin}${url.pathname.replace(/\/+$/u, '')}`
}

function withinBaseUrl(url: URL, baseUrl: string): boolean {
  if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username !== '' || url.password !== '') return false
  for (const rawSegment of url.pathname.split('/')) {
    try {
      const decoded = decodeURIComponent(rawSegment)
      if (decoded.includes('\\') || decoded.split('/').some(part => part === '.' || part === '..')) return false
    } catch (error: unknown) {
      void error
      return false
    }
  }
  const base = new URL(baseUrl)
  const basePath = base.pathname.replace(/\/+$/u, '')
  return url.origin === base.origin && `${url.pathname}/`.startsWith(`${basePath}/`)
}

/**
 * Build the address of a request.
 * @param baseUrl - normalized server address.
 * @param request - path, placeholders, and query.
 * @returns the absolute address, always below the server address.
 * @throws IntegrationError `INTEGRATION_INVALID_INPUT` when a placeholder has no value or the path leaves the server.
 */
export function requestUrl(baseUrl: string, request: Pick<AppRequest, 'path' | 'params' | 'query'>): string {
  const path = request.path.replace(/\{(\+?)(\w+)\}/gu, (_match, keep: string, name: string) => {
    const value = request.params?.[name]
    if (value === undefined || value === '') throw new IntegrationError(`The request needs a value for "${name}"`, 'INTEGRATION_INVALID_INPUT')
    const parts = keep === '' ? [String(value)] : String(value).split('/')
    if (parts.some(part => part === '.' || part === '..')) throw new IntegrationError(`"${name}" is not a valid value`, 'INTEGRATION_INVALID_INPUT')
    return parts.map(encodeURIComponent).join('/')
  })
  const url = new URL(`${baseUrl}/${path.replace(/^\/+/u, '')}`)
  if (!withinBaseUrl(url, baseUrl)) {
    throw localizedIntegrationError('error.leavesServer', 'INTEGRATION_INVALID_INPUT')
  }
  for (const [key, value] of Object.entries(request.query ?? {})) {
    if (value === undefined) continue
    for (const item of typeof value === 'object' ? value : [String(value)]) url.searchParams.append(key, item)
  }
  return url.toString()
}

function problemOf(status: number): IntegrationProblem {
  if (status === 401) return 'signed-out'
  if (status === 403) return 'forbidden'
  if (status === 404 || status === 410) return 'not-found'
  if (status === 429) return 'rate-limited'
  return status >= 500 ? 'server-error' : 'rejected'
}

const PROBLEM_TEXT: Readonly<Record<IntegrationProblem, string>> = {
  'signed-out': 'The sign-in is no longer valid',
  'forbidden': 'The account has no permission for this',
  'not-found': 'The server does not have this, or the account cannot see it',
  'rate-limited': 'The server asks to slow down',
  'unreachable': 'The server could not be reached',
  'server-error': 'The server reported an internal failure',
  'rejected': 'The server refused the request',
  'bad-answer': 'The server answered in an unknown format',
}

/**
 * The code and class of a transport failure without its message, which can quote the request address and a token
 * in it.
 */
function transportCause(error: unknown): Error {
  let current = error
  let code: string | undefined
  for (let depth = 0; depth < 4 && code === undefined && current instanceof Error; depth += 1) {
    if ('code' in current && typeof current.code === 'string') code = current.code
    current = current.cause
  }
  const cause = new Error('the request did not complete')
  cause.name = error instanceof Error ? error.name : 'Error'
  return code === undefined ? cause : Object.assign(cause, { code })
}

/**
 * Read how long a server asks to wait.
 * @param value - `Retry-After` header: seconds or a date.
 * @param now - current Unix milliseconds.
 * @returns milliseconds, or `undefined` when the header is absent or unreadable.
 */
export function retryAfter(value: string | undefined, now: number): number | undefined {
  if (value === undefined) return undefined
  if (/^\d+(?:\.\d+)?$/u.test(value.trim())) return Math.ceil(Number(value) * 1000)
  const at = Date.parse(value)
  return Number.isNaN(at) ? undefined : Math.max(0, at - now)
}

async function readBody(response: Response, maxBytes: number): Promise<Uint8Array> {
  if (response.body === null) return new Uint8Array()
  const chunks: Uint8Array[] = []
  let size = 0
  // Leaving the loop cancels the stream, so an endless body stops at the limit.
  for await (const chunk of response.body) {
    size += chunk.byteLength
    if (size > maxBytes) {
      throw localizedIntegrationError('error.bodyTooLarge', 'INTEGRATION_BAD_ANSWER', { problem: 'bad-answer', status: response.status })
    }
    chunks.push(chunk)
  }
  return Buffer.concat(chunks, size)
}

function encodeBody(request: AppRequest): { readonly type?: string; readonly data?: string | Uint8Array } {
  if (request.json !== undefined) return { type: 'application/json', data: JSON.stringify(request.json) }
  if (request.form !== undefined) return { type: 'application/x-www-form-urlencoded', data: new URLSearchParams(request.form).toString() }
  return request.body === undefined ? {} : { type: request.body.type, data: request.body.data }
}

const REPEATABLE = new Set(['GET', 'HEAD', 'PROPFIND', 'REPORT'])

/** Codes of a connection that was open and broke, which a new connection usually survives. */
const BROKEN_CONNECTION = /^(?:UND_ERR_SOCKET|UND_ERR_BODY|ECONNRESET|ECONNABORTED|EPIPE)/u

const isRead = (request: AppRequest): boolean => request.reads === true || REPEATABLE.has(request.method ?? 'GET')

/** Whether the connection to the server broke, before or while it answered. */
function connectionBroke(error: unknown): boolean {
  return error instanceof IntegrationError && error.problem === 'unreachable'
    && error.cause instanceof Error && 'code' in error.cause && BROKEN_CONNECTION.test(String(error.cause.code))
}

/**
 * Bind requests to one connection. Redirects are refused, because a redirect could carry the credentials to another
 * server. A read is repeated when the server asks to slow down or fails for a moment; a change is sent once.
 * @param options - server, sign-in, and bounds.
 * @returns the request interface for operations.
 */
export function createAppHttp(options: AppHttpOptions): AppHttp {
  const dispatch = options.fetch ?? fetch

  async function once(request: AppRequest, url: string): Promise<AppResponse> {
    const method = request.method ?? 'GET'
    const body = encodeBody(request)
    const headers: Record<string, string> = { accept: 'application/json' }
    if (body.type !== undefined) headers['content-type'] = body.type
    for (const [name, value] of Object.entries(request.headers ?? {})) headers[name.toLowerCase()] = value
    const plain: OutgoingRequest = { method, url, headers, ...body.data === undefined ? {} : { body: body.data } }
    const signed = await options.method.authorize(plain, await options.values())
    const signedUrl = URL.canParse(signed.url) ? new URL(signed.url) : undefined
    if (signedUrl === undefined || !withinBaseUrl(signedUrl, options.baseUrl)) {
      throw localizedIntegrationError('error.leavesServer', 'INTEGRATION_INVALID_INPUT')
    }
    inspectHostLiteral(signedUrl.hostname)
    const deadline = AbortSignal.timeout(options.timeoutMs)
    const combinedSignal = AbortSignal.any([options.signal, deadline])
    let response: Response
    let bytes: Uint8Array
    try {
      if (options.resolveHost !== undefined || !isUrlProxied(signedUrl)) {
        await assertServerHost(signedUrl.hostname, options.resolveHost, combinedSignal)
      }
      response = await dispatch(signed.url, {
        method: signed.method,
        headers: { ...signed.headers },
        redirect: 'manual',
        signal: combinedSignal,
        ...signed.body === undefined ? {} : { body: signed.body as BodyInit },
      })
      bytes = await readBody(response, options.maxBytes)
    } catch (error: unknown) {
      if (error instanceof IntegrationError) throw error
      if (options.signal.aborted) {
        throw localizedIntegrationError('error.cancelled', 'INTEGRATION_CANCELLED', { uncertain: !isRead(request) })
      }
      throw new IntegrationError(PROBLEM_TEXT.unreachable, 'INTEGRATION_FAILED', {
        cause: transportCause(error),
        problem: 'unreachable',
        uncertain: !isRead(request),
        local: deadline.aborted
          ? { en: 'The server took too long to respond. Check the network connection and try again.', zh: '服务器响应超时。请检查网络连接或稍后重试。' }
          : { en: 'The server could not be reached. Check the address, the network and the system proxy settings.', zh: '无法访问服务器。请检查地址、网络和系统代理设置。' },
      })
    }
    if (response.type === 'opaqueredirect' || (response.status >= 300 && response.status < 400 && response.status !== 304)) {
      throw localizedIntegrationError('error.redirectRefused', 'INTEGRATION_FAILED', { problem: 'rejected', status: response.status })
    }
    const names: Record<string, string> = {}
    response.headers.forEach((value, name) => { names[name.toLowerCase()] = value })
    return { status: response.status, headers: names, bytes, text: () => new TextDecoder().decode(bytes) }
  }

  async function sendTo(request: AppRequest, url: string): Promise<AppResponse> {
    const repeatable = isRead(request)
    for (let attempt = 0; ; attempt++) {
      let response: AppResponse
      try {
        response = await once(request, url)
      } catch (error: unknown) {
        // A proxy or VPN app that changes its server ends the connections it carried.
        if (!repeatable || attempt >= options.maxRetries || !connectionBroke(error)) throw error
        await options.sleep(500 * 2 ** attempt, options.signal)
        continue
      }
      if ((response.status >= 200 && response.status < 300) || request.accept?.includes(response.status) === true) return response
      const delay = retryAfter(response.headers['retry-after'], Date.now())
      const exhausted = response.status === 403 && (response.headers['x-ratelimit-remaining'] === '0' || delay !== undefined)
      const problem = exhausted ? 'rate-limited' : problemOf(response.status)
      const wait = delay ?? 500 * 2 ** attempt
      const momentary = response.status === 429 || response.status === 502 || response.status === 503 || response.status === 504
      if (!repeatable || !momentary || attempt >= options.maxRetries || wait > options.maxWaitMs) {
        throw new IntegrationError(`${PROBLEM_TEXT[problem]} (status ${response.status})`, 'INTEGRATION_FAILED', {
          problem, status: response.status, ...response.status === 429 || (exhausted && delay !== undefined) ? { retryAfterMs: wait } : {},
          // A gateway that lost its server cannot say whether the change happened.
          ...!repeatable && (response.status === 502 || response.status === 504) ? { uncertain: true } : {},
        })
      }
      await options.sleep(wait, options.signal)
    }
  }

  const parse = (response: AppResponse): JsonValue => {
    try {
      return response.bytes.byteLength === 0 ? null : JSON.parse(response.text()) as JsonValue
    } catch (error: unknown) {
      void error
      throw new IntegrationError(PROBLEM_TEXT['bad-answer'], 'INTEGRATION_BAD_ANSWER', { problem: 'bad-answer', status: response.status })
    }
  }

  const http: AppHttp = {
    send: request => sendTo(request, requestUrl(options.baseUrl, request)),
    async json(schema, request) {
      const response = await http.send(request)
      const result = schema.safeParse(parse(response))
      if (!result.success) {
        throw new IntegrationError(PROBLEM_TEXT['bad-answer'], 'INTEGRATION_BAD_ANSWER', { problem: 'bad-answer', status: response.status })
      }
      return result.data
    },
    list: (read, request, style, limit) => list(read, request, style, limit),
  }

  async function list<T>(
    read: (body: JsonValue) => readonly T[], request: AppRequest, style: PageStyle, limit: number,
  ): Promise<ListResult<T>> {
    const items: T[] = []
    let query = { ...request.query }
    let url: string | undefined
    let index = 0
    if (style.kind === 'page') query = { ...query, [style.page]: style.first ?? 1, [style.size]: style.perPage }
    if (style.kind === 'offset') query = { ...query, [style.offset]: 0, [style.size]: style.perPage }
    for (;;) {
      const current = url ?? requestUrl(options.baseUrl, { ...request, query })
      const response = await sendTo(request, current)
      const body = parse(response)
      let page: readonly T[]
      try {
        page = read(body)
      } catch (error: unknown) {
        void error
        throw new IntegrationError(PROBLEM_TEXT['bad-answer'], 'INTEGRATION_BAD_ANSWER', { problem: 'bad-answer', status: response.status })
      }
      const remaining = Math.max(0, limit - items.length)
      const take = Math.min(page.length, remaining)
      for (let i = 0; i < take; i++) {
        items.push(page[i] as T)
      }
      const truncatedPage = page.length > remaining
      index++
      let next: boolean
      if (style.kind === 'link') {
        url = nextLink(response.headers['link'], options.baseUrl, current)
        next = url !== undefined
      } else if (style.kind === 'cursor') {
        const cursor = style.read(body)
        query = { ...query, [style.parameter]: cursor }
        next = cursor !== undefined && cursor !== ''
      } else {
        query = style.kind === 'page'
          ? { ...query, [style.page]: (style.first ?? 1) + index }
          : { ...query, [style.offset]: items.length }
        next = page.length >= style.perPage
      }
      if (items.length >= limit) return { items, more: next || truncatedPage }
      // An empty page ends the list even when the server keeps naming a next one.
      if (!next || page.length === 0) return { items, more: false }
    }
  }

  return http
}

function parseNextLinkTarget(header: string): string | undefined {
  let pos = 0
  const len = header.length
  while (pos < len) {
    while (pos < len && /[\s,]/u.test(header[pos] ?? '')) pos++
    if (pos >= len || header[pos] !== '<') return undefined
    const closeAngle = header.indexOf('>', pos + 1)
    if (closeAngle === -1) return undefined
    const target = header.slice(pos + 1, closeAngle).trim()
    pos = closeAngle + 1
    let relValue: string | undefined
    while (pos < len) {
      while (pos < len && /\s/u.test(header[pos] ?? '')) pos++
      if (pos >= len || header[pos] === ',') {
        if (header[pos] === ',') pos++
        break
      }
      if (header[pos] !== ';') return undefined
      pos++
      while (pos < len && /\s/u.test(header[pos] ?? '')) pos++
      const nameStart = pos
      while (pos < len && !/[\s=;,]/u.test(header[pos] ?? '')) pos++
      const paramName = header.slice(nameStart, pos).toLowerCase()
      while (pos < len && /\s/u.test(header[pos] ?? '')) pos++
      let paramVal = ''
      if (header[pos] === '=') {
        pos++
        while (pos < len && /\s/u.test(header[pos] ?? '')) pos++
        if (header[pos] === '"') {
          pos++
          let buf = ''
          while (pos < len && header[pos] !== '"') {
            if (header[pos] === '\\' && pos + 1 < len) {
              buf += header[pos + 1] ?? ''
              pos += 2
            } else {
              buf += header[pos] ?? ''
              pos++
            }
          }
          if (header[pos] === '"') pos++
          paramVal = buf
        } else {
          const valStart = pos
          while (pos < len && !/[;,]/u.test(header[pos] ?? '')) pos++
          paramVal = header.slice(valStart, pos).trim()
        }
      }
      if (paramName === 'rel' && relValue === undefined) relValue = paramVal
    }
    const relations = (relValue ?? '').toLowerCase().split(/\s+/u).filter(token => token !== '')
    if (relations.includes('next')) return target
  }
  return undefined
}

/**
 * Read the next page of a `Link` header while keeping the target inside `baseUrl`.
 * @param header - header value.
 * @param baseUrl - server address; a link outside its origin or base path, or carrying credentials, is never followed.
 * @param current - address of the page that carried the header. A server that names its public address instead of
 * the connected one continues here with the query of its link.
 * @returns the absolute address, or `undefined` on the last page.
 */
export function nextLink(header: string | undefined, baseUrl: string, current?: string): string | undefined {
  if (header === undefined || header === '') return undefined
  const target = parseNextLinkTarget(header)
  const base = `${baseUrl.replace(/\/+$/u, '')}/`
  if (target === undefined || !URL.canParse(target, base)) return undefined
  const url = new URL(target, base)
  if (withinBaseUrl(url, baseUrl)) return url.toString()
  if (current === undefined || url.search === '') return undefined
  const own = new URL(current)
  if (own.search === url.search) return undefined
  own.search = url.search
  return own.toString()
}
