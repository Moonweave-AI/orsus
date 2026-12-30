/**
 * Deployment configuration of `@moonweaveai/orsus-experimental-environment-egress`:
 * Schemastery loader schema and load-time resolution into explicit validated settings.
 * @module @moonweaveai/orsus-experimental-environment-egress/config
 */

import { X509Certificate } from 'node:crypto'
import { isIP } from 'node:net'
import { posix, win32 } from 'node:path'
import { credentialRef, isCredentialRefName } from '@moonweaveai/orsus-credentials'
import type { EgressPosture } from '@moonweaveai/orsus-experimental-environment'
import { MAX_CLOCK_DELAY_MS } from '@moonweaveai/orsus-util-time'
import { assertNever } from '@moonweaveai/orsus-util-values'
import z from '@moonweaveai/schemastery'
import { environmentSocketPaths, MAX_UNIX_SOCKET_PATH_BYTES } from './sockets.ts'
import { isValidServiceName, normalizeDomainList, normalizeHostname, normalizeRepositoryPath } from './policy.ts'
import type {
  CredentialInjectionRule,
  EgressHostFacts,
  EgressSpec,
  GatewayServiceInput,
  GatewayServiceSpec,
  GitCredentialServiceInput,
  GitCredentialServiceSpec,
} from './types.ts'

const HTTP_HEADER_NAME = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/
const HTTP_METHOD_NAME = /^[A-Z]+$/
const QUERY_PARAM_NAME = /^[A-Za-z0-9_.-]+$/
const RESERVED_CONTAINER_SOCKET_PATHS: readonly string[] = [
  '/workspace',
  '/opt/orsus',
  '/run/orsus-helper',
]

/** Default domain patterns allowed under `'strict'` posture (and during tainted turns). */
export const DEFAULT_STRICT_ALLOW_DOMAINS: readonly string[] = [
  'registry.npmjs.org',
  'pypi.org',
  'files.pythonhosted.org',
  'conda.anaconda.org',
  'prefix.dev',
  'api.semanticscholar.org',
  'export.arxiv.org',
  'arxiv.org',
  'api.openalex.org',
  'api.crossref.org',
  'huggingface.co',
  'github.com',
  'raw.githubusercontent.com',
  'objects.githubusercontent.com',
]

/** Default additional domain patterns allowed under untainted `'balanced'` posture. */
export const DEFAULT_BALANCED_ALLOW_DOMAINS: readonly string[] = [
  'api.github.com',
  'codeload.github.com',
  'cdn-lfs.huggingface.co',
  'cdn-lfs-us-1.huggingface.co',
  'crates.io',
  'static.crates.io',
  'proxy.golang.org',
  'sum.golang.org',
  'docs.python.org',
  'nodejs.org',
  'developer.mozilla.org',
]

/** Deployment configuration of `@moonweaveai/orsus-experimental-environment-egress`. */
export interface Config {
  /** Default egress posture applied by `resolve()` (`'balanced'`; tainted turns switch to `'strict'`). */
  posture: EgressPosture
  /** Host directory holding per-environment gateway Unix sockets; empty uses `$XDG_RUNTIME_DIR` or tmpdir. */
  socketRoot: string
  /** In-container directory where the per-environment socket directory is mounted. */
  containerSocketDirectory: string
  /** Hostname exposed in container `/etc/hosts` (as `127.0.0.1`) for HTTP gateway access. */
  gatewayHostname: string
  /** Loopback TCP port inside the environment where the relay serves the forward proxy. */
  containerProxyPort: number
  /** Whether to run a per-environment DNS forwarder enforcing domain policy. */
  dnsForwarderEnabled: boolean
  /** Loopback UDP port inside the environment where the relay serves the DNS forwarder. */
  containerDnsPort: number
  /** Loopback TCP port inside the environment where the relay serves the credential gateway and git remotes. */
  containerGatewayPort: number
  /** TTL in seconds of DNS answers returned by the forwarder; kept short so answers do not outlive policy changes. */
  dnsTtlSeconds: number
  /** Maximum byte length of one RFC 1035 DNS message accepted by the DNS stream forwarder. */
  dnsMaxMessageBytes: number
  /** Maximum buffered unread or outgoing bytes per DNS forwarder connection. */
  dnsMaxPendingBytes: number
  /** Maximum concurrent in-flight DNS queries per connection. */
  dnsMaxInFlightPerSocket: number
  /** Maximum concurrent connections accepted by one environment's DNS forwarder. */
  dnsMaxConnections: number
  /** Domain patterns permitted under `'strict'` posture and during tainted turns. */
  strictAllowDomains: string[]
  /** Additional domain patterns permitted under untainted `'balanced'` posture. */
  balancedAllowDomains: string[]
  /** Domain patterns where plain HTTP writes other than `GET`, `HEAD`, and `OPTIONS` are permitted under `'balanced'`. */
  balancedWriteDomains: string[]
  /** Globally denied domain patterns (deny always takes precedence over allow). */
  denyDomains: string[]
  /** Whether untainted `'balanced'` posture allows plain HTTP `GET`, `HEAD`, and `OPTIONS` to non-denied public domains. */
  balancedAllowGeneralHttpRead: boolean
  /** Whether untainted `'balanced'` posture allows general outbound HTTPS (`CONNECT`/`tls-sni`) and DNS to non-denied public domains. */
  balancedAllowGeneralHttps: boolean
  /** TCP destination ports permitted by the forward proxy. */
  allowedPorts: number[]
  /** Deadline in milliseconds for upstream gateway and forward-proxy connections. */
  upstreamTimeoutMs: number
  /** Deadline in milliseconds for reading the initial TLS ClientHello or HTTP request header. */
  handshakeTimeoutMs: number
  /** Longest wait in milliseconds for this computer's own lookup of an unlisted name before a Host proxy receives it. */
  proxyNameCheckMs: number
  /** Maximum bytes buffered while inspecting a TLS ClientHello for SNI. */
  maxClientHelloBytes: number
  /** Maximum request body bytes accepted by the credential gateway. */
  maxGatewayBodyBytes: number
  /** Largest request body read after the forward proxy or gateway refuses a request; the connection then closes. */
  deniedBodyDrainBytes: number
  /** Deadline in milliseconds for reading the body of a refused request. */
  deniedBodyDrainTimeoutMs: number
  /** Host-only CA certificates (PEM) trusted when the gateway dials configured HTTPS upstreams, for private enterprise CAs. */
  upstreamCaPems: string[]
  /** Maximum retained in-memory audit events per service instance. */
  maxAuditEntries: number
  /** Reverse-proxy credential services keyed by `/<service>` route segment. */
  services: Record<string, GatewayServiceInput>
  /** Git remotes the gateway reverse-proxies at `/<name>/...` with the credential added Host-side, keyed by route segment. */
  gitServices: Record<string, GitCredentialServiceInput>
}

/** Config as written in `cordis.yml`; absent fields receive the defaults of {@link Config}. */
export type ConfigInput = Partial<Config>

const injectionRuleSchema: z<CredentialInjectionRule> = z.union([
  z.object({
    kind: z.const('header').required(),
    name: z.string().required(),
    prefix: z.string(),
  }),
  z.object({
    kind: z.const('query').required(),
    param: z.string().required(),
  }),
  z.object({
    kind: z.const('basic').required(),
    username: z.string().required(),
  }),
])

const gatewayServiceSchema: z<GatewayServiceInput> = z.object({
  upstream: z.string().required(),
  credentialRef: z.string().required(),
  inject: injectionRuleSchema.required(),
  allowedAgents: z.array(z.string()).required(),
  allowedMethods: z.array(z.string()),
  stripRequestHeaders: z.array(z.string()),
  allowWriteWhenTainted: z.boolean(),
})

const gitServiceSchema: z<GitCredentialServiceInput> = z.object({
  host: z.string().required(),
  pathPrefix: z.string(),
  credentialRef: z.string().required(),
  username: z.string(),
  allowedAgents: z.array(z.string()).required(),
  allowWhenTainted: z.boolean(),
})

/** Validated loader configuration schema. */
export const Config: z<ConfigInput, Config> = z.object({
  posture: z.union([z.const('balanced'), z.const('strict'), z.const('disabled')]).default('balanced'),
  socketRoot: z.string().default(''),
  containerSocketDirectory: z.string().default('/run/orsus-egress'),
  gatewayHostname: z.string().default('gateway.orsus.internal'),
  containerProxyPort: z.number().step(1).default(3128),
  dnsForwarderEnabled: z.boolean().default(true),
  containerDnsPort: z.number().step(1).default(5353),
  containerGatewayPort: z.number().step(1).default(8123),
  dnsTtlSeconds: z.number().step(1).default(5),
  dnsMaxMessageBytes: z.number().step(1).default(4096),
  dnsMaxPendingBytes: z.number().step(1).default(65_536),
  dnsMaxInFlightPerSocket: z.number().step(1).default(64),
  dnsMaxConnections: z.number().step(1).default(64),
  strictAllowDomains: z.array(z.string()).default([...DEFAULT_STRICT_ALLOW_DOMAINS]),
  balancedAllowDomains: z.array(z.string()).default([...DEFAULT_BALANCED_ALLOW_DOMAINS]),
  balancedWriteDomains: z.array(z.string()).default([]),
  denyDomains: z.array(z.string()).default([]),
  balancedAllowGeneralHttpRead: z.boolean().default(true),
  balancedAllowGeneralHttps: z.boolean().default(true),
  allowedPorts: z.array(z.number().step(1)).default([80, 443]),
  upstreamTimeoutMs: z.number().step(1).default(30_000),
  handshakeTimeoutMs: z.number().step(1).default(10_000),
  proxyNameCheckMs: z.number().step(1).default(400),
  maxClientHelloBytes: z.number().step(1).default(16_384),
  maxGatewayBodyBytes: z.number().step(1).default(16 * 1024 * 1024),
  deniedBodyDrainBytes: z.number().step(1).default(1024 * 1024),
  deniedBodyDrainTimeoutMs: z.number().step(1).default(2000),
  upstreamCaPems: z.array(z.string()).default([]),
  maxAuditEntries: z.number().step(1).default(10_000),
  services: z.dict(gatewayServiceSchema).default({}),
  gitServices: z.dict(gitServiceSchema).default({}),
})

/** Every key of {@link Config}; a test keeps it equal to the schema. */
export const CONFIG_KEYS: readonly string[] = [
  'posture',
  'socketRoot',
  'containerSocketDirectory',
  'gatewayHostname',
  'containerProxyPort',
  'dnsForwarderEnabled',
  'containerDnsPort',
  'containerGatewayPort',
  'dnsTtlSeconds',
  'dnsMaxMessageBytes',
  'dnsMaxPendingBytes',
  'dnsMaxInFlightPerSocket',
  'dnsMaxConnections',
  'strictAllowDomains',
  'balancedAllowDomains',
  'balancedWriteDomains',
  'denyDomains',
  'balancedAllowGeneralHttpRead',
  'balancedAllowGeneralHttps',
  'allowedPorts',
  'upstreamTimeoutMs',
  'handshakeTimeoutMs',
  'proxyNameCheckMs',
  'maxClientHelloBytes',
  'maxGatewayBodyBytes',
  'deniedBodyDrainBytes',
  'deniedBodyDrainTimeoutMs',
  'upstreamCaPems',
  'maxAuditEntries',
  'services',
  'gitServices',
]

const GATEWAY_SERVICE_KEYS = new Set([
  'upstream',
  'credentialRef',
  'inject',
  'allowedAgents',
  'allowedMethods',
  'stripRequestHeaders',
  'allowWriteWhenTainted',
])

const GIT_SERVICE_KEYS = new Set([
  'host',
  'pathPrefix',
  'credentialRef',
  'username',
  'allowedAgents',
  'allowWhenTainted',
])

function fail(message: string): never {
  throw new Error(`environment-egress: ${message}`)
}

function integer(field: string, value: number, min: number, max: number): number {
  if (!Number.isInteger(value) || value < min || value > max) {
    fail(`\`${field}\` must be an integer from ${min} to ${max}`)
  }
  return value
}

/** Validates a Host directory: a drive path on Windows, a POSIX path elsewhere. */
function hostDirectory(field: string, value: string, platform: NodeJS.Platform): string {
  if (platform !== 'win32') return absolutePath(field, value)
  if (!/^[A-Za-z]:\\/u.test(value) || value.includes('\0') || win32.normalize(value) !== value || value.endsWith('\\')) {
    fail(`\`${field}\` must be a normalized absolute path`)
  }
  return value
}

function absolutePath(field: string, value: string): string {
  if (
    !value.startsWith('/')
    || value.includes('\0')
    || value.includes('//')
    || value.endsWith('/')
    || value.split('/').some(part => part === '.' || part === '..')
  ) {
    fail(`\`${field}\` must be a normalized absolute path`)
  }
  return value
}

function validateInjectionRule(serviceName: string, rule: CredentialInjectionRule): CredentialInjectionRule {
  switch (rule.kind) {
    case 'header': {
      const unknownKey = Object.keys(rule).find(k => k !== 'kind' && k !== 'name' && k !== 'prefix')
      if (unknownKey !== undefined) fail(`service "${serviceName}": unknown inject key "${unknownKey}"`)
      if (!HTTP_HEADER_NAME.test(rule.name)) {
        fail(`service "${serviceName}": \`inject.name\` must be a valid HTTP header name`)
      }
      if (rule.prefix !== undefined && /[\r\n\0]/.test(rule.prefix)) {
        fail(`service "${serviceName}": \`inject.prefix\` must not contain CR, LF, or NUL`)
      }
      return rule.prefix === undefined
        ? { kind: 'header', name: rule.name }
        : { kind: 'header', name: rule.name, prefix: rule.prefix }
    }
    case 'query': {
      const unknownKey = Object.keys(rule).find(k => k !== 'kind' && k !== 'param')
      if (unknownKey !== undefined) fail(`service "${serviceName}": unknown inject key "${unknownKey}"`)
      if (!QUERY_PARAM_NAME.test(rule.param)) {
        fail(`service "${serviceName}": \`inject.param\` must contain only letters, digits, '_', '.', and '-'`)
      }
      return { kind: 'query', param: rule.param }
    }
    case 'basic': {
      const unknownKey = Object.keys(rule).find(k => k !== 'kind' && k !== 'username')
      if (unknownKey !== undefined) fail(`service "${serviceName}": unknown inject key "${unknownKey}"`)
      if (rule.username.length === 0 || /[:\r\n\0]/.test(rule.username)) {
        fail(`service "${serviceName}": \`inject.username\` must be non-empty and must not contain ':', CR, LF, or NUL`)
      }
      return { kind: 'basic', username: rule.username }
    }
    /* v8 ignore next 2 -- closed union; `Config` validation rejects any other `kind` first. */
    default:
      return assertNever(rule)
  }
}

function validateAgentList(where: string, agents: readonly string[]): ReadonlySet<string> {
  const result = new Set<string>()
  for (const agent of agents) {
    if (agent.trim().length === 0 || agent !== agent.trim()) {
      fail(`${where}: \`allowedAgents\` entries must be non-empty without surrounding whitespace`)
    }
    result.add(agent)
  }
  return result
}

function validateGatewayService(name: string, input: GatewayServiceInput): GatewayServiceSpec {
  if (!isValidServiceName(name)) {
    fail(`service "${name}" must start with a lowercase letter or digit and use only lowercase letters, digits, '_', and '-'`)
  }
  const unknownKey = Object.keys(input).find(key => !GATEWAY_SERVICE_KEYS.has(key))
  if (unknownKey !== undefined) fail(`service "${name}": unknown key "${unknownKey}"`)

  let upstream: URL
  try {
    upstream = new URL(input.upstream)
  } catch (error: unknown) {
    // The URL parser's message restates the input; the field name and expected form are the actionable part.
    void error
    fail(`service "${name}": \`upstream\` must be a valid HTTPS URL`)
  }
  if (upstream.protocol !== 'https:') {
    fail(`service "${name}": \`upstream\` must use the https: protocol so credentials are only sent over TLS`)
  }
  if (upstream.username !== '' || upstream.password !== '') {
    fail(`service "${name}": \`upstream\` must not embed inline credentials`)
  }
  if (upstream.search !== '' || upstream.hash !== '') {
    fail(`service "${name}": \`upstream\` must not include a query string or fragment`)
  }

  if (!isCredentialRefName(input.credentialRef)) {
    fail(`service "${name}": \`credentialRef\` "${input.credentialRef}" must be a valid POSIX credential reference name`)
  }
  const ref = credentialRef(input.credentialRef)
  const inject = validateInjectionRule(name, input.inject)
  const allowedAgents = validateAgentList(`service "${name}"`, input.allowedAgents)

  let allowedMethods: ReadonlySet<string> | undefined
  if (input.allowedMethods !== undefined && input.allowedMethods.length > 0) {
    const methods = new Set<string>()
    for (const method of input.allowedMethods) {
      const upper = method.toUpperCase()
      if (!HTTP_METHOD_NAME.test(upper)) {
        fail(`service "${name}": invalid HTTP method "${method}"`)
      }
      methods.add(upper)
    }
    allowedMethods = methods
  }

  const stripRequestHeaders = new Set<string>()
  for (const header of input.stripRequestHeaders ?? []) {
    if (!HTTP_HEADER_NAME.test(header)) {
      fail(`service "${name}": invalid header name "${header}" in \`stripRequestHeaders\``)
    }
    stripRequestHeaders.add(header.toLowerCase())
  }

  return {
    name,
    upstream,
    credentialRef: ref,
    inject,
    allowedAgents,
    allowedMethods,
    stripRequestHeaders,
    allowWriteWhenTainted: input.allowWriteWhenTainted ?? false,
  }
}

function validateGitService(name: string, input: GitCredentialServiceInput): GitCredentialServiceSpec {
  if (!isValidServiceName(name)) {
    fail(`gitService "${name}" must start with a lowercase letter or digit and use only lowercase letters, digits, '_', and '-'`)
  }
  const unknownKey = Object.keys(input).find(key => !GIT_SERVICE_KEYS.has(key))
  if (unknownKey !== undefined) fail(`gitService "${name}": unknown key "${unknownKey}"`)

  const host = normalizeHostname(input.host)
  if (host === undefined || isIP(host) !== 0) {
    fail(`gitService "${name}": \`host\` must be a valid DNS hostname`)
  }
  if (!isCredentialRefName(input.credentialRef)) {
    fail(`gitService "${name}": \`credentialRef\` "${input.credentialRef}" must be a valid POSIX credential reference name`)
  }
  const username = input.username !== undefined && input.username !== '' ? input.username : 'x-access-token'
  if (/[\r\n\0]/.test(username)) {
    fail(`gitService "${name}": \`username\` must not contain CR, LF, or NUL`)
  }
  let pathPrefix: string | undefined
  if (input.pathPrefix !== undefined && input.pathPrefix !== '') {
    pathPrefix = normalizeRepositoryPath(input.pathPrefix)
    if (pathPrefix === undefined) {
      fail(`gitService "${name}": \`pathPrefix\` must be a safe repository path prefix`)
    }
  }
  const allowedAgents = validateAgentList(`gitService "${name}"`, input.allowedAgents)
  return {
    name,
    host,
    upstream: new URL(`https://${host}`),
    pathPrefix,
    credentialRef: credentialRef(input.credentialRef),
    username,
    allowedAgents,
    allowWhenTainted: input.allowWhenTainted ?? false,
  }
}

/**
 * Validate loaded plugin configuration and resolve omitted paths from Host facts.
 * Fails loudly on any unknown key, invalid URL, malformed domain pattern, invalid credential reference,
 * or out-of-range numeric bound.
 * @param config - loader-validated configuration.
 * @param host - Host environment facts read once at load.
 * @returns explicit validated settings with no hidden runtime defaults.
 * @throws Error naming the offending configuration field when invalid.
 */
export function resolveEgressSpec(config: Config, host: EgressHostFacts): EgressSpec {
  const unknownKey = Object.keys(config).find(key => !CONFIG_KEYS.includes(key))
  if (unknownKey !== undefined) fail(`unknown config key "${unknownKey}"`)

  const platform = host.platform ?? process.platform
  const defaultDirName = host.runtimeDir !== undefined || host.uid === undefined
    ? 'orsus-egress'
    : `orsus-egress-${host.uid}`
  const socketRoot = config.socketRoot !== ''
    ? hostDirectory('socketRoot', config.socketRoot, platform)
    : hostDirectory('socketRoot', (platform === 'win32' ? win32 : posix).join(host.runtimeDir ?? host.tmpDir, defaultDirName), platform)
  const longestSocketPath = Buffer.byteLength(environmentSocketPaths(socketRoot, 'x'.repeat(256), platform).gateway)
  if (longestSocketPath > MAX_UNIX_SOCKET_PATH_BYTES) {
    fail(`\`socketRoot\` is too long: gateway Unix socket paths would take ${longestSocketPath} bytes, above the ${MAX_UNIX_SOCKET_PATH_BYTES}-byte limit`)
  }
  const containerSocketDirectory = absolutePath('containerSocketDirectory', config.containerSocketDirectory)
  const collision = RESERVED_CONTAINER_SOCKET_PATHS.find(
    reserved => containerSocketDirectory === reserved
      || containerSocketDirectory.startsWith(`${reserved}/`)
      || reserved.startsWith(`${containerSocketDirectory}/`),
  )
  if (collision !== undefined) {
    fail(`\`containerSocketDirectory\` must not collide with reserved path ${collision}`)
  }

  const gatewayHostname = normalizeHostname(config.gatewayHostname)
  if (gatewayHostname === undefined || isIP(gatewayHostname) !== 0) {
    fail('`gatewayHostname` must be a valid DNS hostname')
  }

  const containerProxyPort = integer('containerProxyPort', config.containerProxyPort, 1024, 65_535)
  const containerDnsPort = integer('containerDnsPort', config.containerDnsPort, 1024, 65_535)
  const containerGatewayPort = integer('containerGatewayPort', config.containerGatewayPort, 1024, 65_535)
  if (new Set([containerProxyPort, containerDnsPort, containerGatewayPort]).size !== 3) {
    fail('`containerProxyPort`, `containerDnsPort`, and `containerGatewayPort` must be distinct')
  }
  const dnsTtlSeconds = integer('dnsTtlSeconds', config.dnsTtlSeconds, 0, 3600)
  const dnsMaxMessageBytes = integer('dnsMaxMessageBytes', config.dnsMaxMessageBytes, 64, 65_535)
  const dnsMaxPendingBytes = integer('dnsMaxPendingBytes', config.dnsMaxPendingBytes, 64, 4 * 1024 * 1024)
  if (dnsMaxPendingBytes < dnsMaxMessageBytes + 2) {
    fail('`dnsMaxPendingBytes` must be at least `dnsMaxMessageBytes` + 2')
  }
  const dnsMaxInFlightPerSocket = integer('dnsMaxInFlightPerSocket', config.dnsMaxInFlightPerSocket, 1, 1024)
  const dnsMaxConnections = integer('dnsMaxConnections', config.dnsMaxConnections, 1, 4096)

  if (config.allowedPorts.length === 0) fail('`allowedPorts` must list at least one TCP port')
  const portSet = new Set<number>()
  for (const port of config.allowedPorts) {
    portSet.add(integer('allowedPorts', port, 1, 65_535))
  }

  const strictAllowDomains = normalizeDomainList(config.strictAllowDomains)
  const balancedAllowDomains = normalizeDomainList(config.balancedAllowDomains)
  const balancedWriteDomains = normalizeDomainList(config.balancedWriteDomains)
  const denyDomains = normalizeDomainList(config.denyDomains)

  const services = new Map<string, GatewayServiceSpec>()
  for (const [serviceName, serviceInput] of Object.entries(config.services)) {
    services.set(serviceName, validateGatewayService(serviceName, serviceInput))
  }

  const gitServices: GitCredentialServiceSpec[] = []
  const gitRoutes = new Map<string, string>()
  for (const [entryName, entryInput] of Object.entries(config.gitServices)) {
    if (services.has(entryName)) {
      fail(`gitService "${entryName}" repeats the route name of service "${entryName}"`)
    }
    const entry = validateGitService(entryName, entryInput)
    const route = `${entry.host}/${entry.pathPrefix ?? ''}`
    const duplicate = gitRoutes.get(route)
    if (duplicate !== undefined) {
      fail(`gitService "${entryName}" repeats the host and path prefix of gitService "${duplicate}"`)
    }
    gitRoutes.set(route, entryName)
    gitServices.push(entry)
  }

  const upstreamCaPems = config.upstreamCaPems.map((pem, index) => {
    try {
      return new X509Certificate(pem).toString()
    } catch (error: unknown) {
      // The parser's message can quote certificate bytes; report only which entry is invalid.
      void error
      return fail(`\`upstreamCaPems\`[${index}] must be a PEM-encoded X.509 certificate`)
    }
  })

  return {
    posture: config.posture,
    socketRoot,
    containerSocketDirectory,
    gatewayHostname,
    containerProxyPort,
    dnsForwarderEnabled: config.dnsForwarderEnabled,
    containerDnsPort,
    containerGatewayPort,
    dnsTtlSeconds,
    dnsMaxMessageBytes,
    dnsMaxPendingBytes,
    dnsMaxInFlightPerSocket,
    dnsMaxConnections,
    strictAllowDomains,
    balancedAllowDomains,
    balancedWriteDomains,
    denyDomains,
    balancedAllowGeneralHttpRead: config.balancedAllowGeneralHttpRead,
    balancedAllowGeneralHttps: config.balancedAllowGeneralHttps,
    allowedPorts: Object.freeze([...portSet]),
    upstreamTimeoutMs: integer('upstreamTimeoutMs', config.upstreamTimeoutMs, 100, MAX_CLOCK_DELAY_MS),
    handshakeTimeoutMs: integer('handshakeTimeoutMs', config.handshakeTimeoutMs, 100, MAX_CLOCK_DELAY_MS),
    proxyNameCheckMs: integer('proxyNameCheckMs', config.proxyNameCheckMs, 1, MAX_CLOCK_DELAY_MS),
    maxClientHelloBytes: integer('maxClientHelloBytes', config.maxClientHelloBytes, 512, 262_144),
    maxGatewayBodyBytes: integer('maxGatewayBodyBytes', config.maxGatewayBodyBytes, 1024, 128 * 1024 * 1024),
    deniedBodyDrainBytes: integer('deniedBodyDrainBytes', config.deniedBodyDrainBytes, 0, 128 * 1024 * 1024),
    deniedBodyDrainTimeoutMs: integer('deniedBodyDrainTimeoutMs', config.deniedBodyDrainTimeoutMs, 100, MAX_CLOCK_DELAY_MS),
    upstreamCaPems: Object.freeze(upstreamCaPems),
    maxAuditEntries: integer('maxAuditEntries', config.maxAuditEntries, 1, 1_000_000),
    services,
    gitServices: Object.freeze(gitServices),
  }
}
