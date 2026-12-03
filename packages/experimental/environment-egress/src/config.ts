/**
 * Deployment configuration of `@moonweaveai/dsh-experimental-environment-egress`:
 * Schemastery loader schema and load-time resolution into explicit validated settings.
 * @module @moonweaveai/dsh-experimental-environment-egress/config
 */

import { X509Certificate } from 'node:crypto'
import { isIP } from 'node:net'
import { join } from 'node:path'
import { credentialRef, isCredentialRefName } from '@moonweaveai/dsh-credentials'
import type { EgressPosture } from '@moonweaveai/dsh-experimental-environment'
import { MAX_CLOCK_DELAY_MS } from '@moonweaveai/dsh-util-time'
import { assertNever } from '@moonweaveai/dsh-util-values'
import z from '@moonweaveai/schemastery'
import { gatewaySocketPath, MAX_UNIX_SOCKET_PATH_BYTES } from './gateway.ts'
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

/** Deployment configuration of `@moonweaveai/dsh-experimental-environment-egress`. */
export interface Config {
  /** Default egress posture applied by `resolve()` (`'balanced'`; tainted turns switch to `'strict'`). */
  posture: EgressPosture
  /** Host directory holding per-environment gateway Unix sockets; empty uses `$XDG_RUNTIME_DIR` or tmpdir. */
  socketRoot: string
  /** In-container mount path for the per-environment credential gateway Unix socket. */
  containerSocketPath: string
  /** Hostname exposed in container `/etc/hosts` for HTTP gateway access. */
  gatewayHostname: string
  /** Bind address for optional per-environment TCP gateway listeners; empty disables TCP gateway listeners. */
  gatewayTcpHost: string
  /** TCP port for the gateway TCP listener (`0` allocates an ephemeral port). */
  gatewayTcpPort: number
  /** IP advertised for `gatewayHostname` in `extraHosts`; empty derives from `gatewayTcpHost` or `127.0.0.1`. */
  gatewayAdvertiseIp: string
  /** Bind address for per-environment SNI/CONNECT forward proxy listeners. */
  proxyBindHost: string
  /** TCP port for the forward proxy listener (`0` allocates an ephemeral port). */
  proxyBindPort: number
  /** Address environments use to reach the forward proxy; empty advertises the bound address. */
  proxyAdvertiseHost: string
  /** Whether to bind a per-environment UDP DNS forwarder enforcing domain policy. */
  dnsForwarderEnabled: boolean
  /** Bind address for per-environment UDP DNS forwarder listeners. */
  dnsBindHost: string
  /** UDP port for the DNS forwarder listener (`0` allocates an ephemeral port). */
  dnsBindPort: number
  /** Address environments use to reach the DNS forwarder; empty advertises the bound address. */
  dnsAdvertiseHost: string
  /** TTL in seconds of DNS answers returned by the forwarder; kept short so answers do not outlive policy changes. */
  dnsTtlSeconds: number
  /** In-container executable path of the `git` credential helper. */
  gitCredentialHelperPath: string
  /** Domain patterns permitted under `'strict'` posture and during tainted turns. */
  strictAllowDomains: string[]
  /** Additional domain patterns permitted under untainted `'balanced'` posture. */
  balancedAllowDomains: string[]
  /** Domain patterns where non-GET/HEAD plain HTTP writes are permitted under `'balanced'`. */
  balancedWriteDomains: string[]
  /** Globally denied domain patterns (deny always takes precedence over allow). */
  denyDomains: string[]
  /** Whether untainted `'balanced'` posture allows plain HTTP `GET`/`HEAD` to non-denied public domains. */
  balancedAllowGeneralHttpRead: boolean
  /** TCP destination ports permitted by the forward proxy. */
  allowedPorts: number[]
  /** Deadline in milliseconds for upstream gateway and forward-proxy connections. */
  upstreamTimeoutMs: number
  /** Deadline in milliseconds for reading the initial TLS ClientHello or HTTP request header. */
  handshakeTimeoutMs: number
  /** Maximum bytes buffered while inspecting a TLS ClientHello for SNI. */
  maxClientHelloBytes: number
  /** Maximum request body bytes accepted by the credential gateway. */
  maxGatewayBodyBytes: number
  /** Maximum `/_git/credential` request body bytes. */
  gitCredentialMaxBodyBytes: number
  /** Maximum `/_git/credential` response bytes accepted by the git credential client. */
  gitCredentialMaxResponseBytes: number
  /** Deadline in milliseconds for one git credential client request to the gateway. */
  gitCredentialTimeoutMs: number
  /** Host-only CA certificates (PEM) trusted when the gateway dials configured HTTPS upstreams, for private enterprise CAs. */
  upstreamCaPems: string[]
  /** Maximum retained in-memory audit events per service instance. */
  maxAuditEntries: number
  /** Reverse-proxy credential services keyed by `/<service>` route segment. */
  services: Record<string, GatewayServiceInput>
  /** Git credential host entries served by `/_git/credential`, keyed by logical name. */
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
  containerSocketPath: z.string().default('/run/cantilune-egress/gateway.sock'),
  gatewayHostname: z.string().default('gateway.cantilune.internal'),
  gatewayTcpHost: z.string().default('127.0.0.1'),
  gatewayTcpPort: z.number().step(1).default(0),
  gatewayAdvertiseIp: z.string().default(''),
  proxyBindHost: z.string().default('127.0.0.1'),
  proxyBindPort: z.number().step(1).default(0),
  proxyAdvertiseHost: z.string().default(''),
  dnsForwarderEnabled: z.boolean().default(true),
  dnsBindHost: z.string().default('127.0.0.1'),
  dnsBindPort: z.number().step(1).default(0),
  dnsAdvertiseHost: z.string().default(''),
  dnsTtlSeconds: z.number().step(1).default(5),
  gitCredentialHelperPath: z.string().default('/usr/local/bin/git-credential-cantilune'),
  strictAllowDomains: z.array(z.string()).default([...DEFAULT_STRICT_ALLOW_DOMAINS]),
  balancedAllowDomains: z.array(z.string()).default([...DEFAULT_BALANCED_ALLOW_DOMAINS]),
  balancedWriteDomains: z.array(z.string()).default([]),
  denyDomains: z.array(z.string()).default([]),
  balancedAllowGeneralHttpRead: z.boolean().default(true),
  allowedPorts: z.array(z.number().step(1)).default([80, 443]),
  upstreamTimeoutMs: z.number().step(1).default(30_000),
  handshakeTimeoutMs: z.number().step(1).default(10_000),
  maxClientHelloBytes: z.number().step(1).default(16_384),
  maxGatewayBodyBytes: z.number().step(1).default(16 * 1024 * 1024),
  gitCredentialMaxBodyBytes: z.number().step(1).default(16 * 1024),
  gitCredentialMaxResponseBytes: z.number().step(1).default(64 * 1024),
  gitCredentialTimeoutMs: z.number().step(1).default(10_000),
  upstreamCaPems: z.array(z.string()).default([]),
  maxAuditEntries: z.number().step(1).default(10_000),
  services: z.dict(gatewayServiceSchema).default({}),
  gitServices: z.dict(gitServiceSchema).default({}),
})

/** Every key of {@link Config}; a test keeps it equal to the schema. */
export const CONFIG_KEYS: readonly string[] = [
  'posture',
  'socketRoot',
  'containerSocketPath',
  'gatewayHostname',
  'gatewayTcpHost',
  'gatewayTcpPort',
  'gatewayAdvertiseIp',
  'proxyBindHost',
  'proxyBindPort',
  'proxyAdvertiseHost',
  'dnsForwarderEnabled',
  'dnsBindHost',
  'dnsBindPort',
  'dnsAdvertiseHost',
  'dnsTtlSeconds',
  'gitCredentialHelperPath',
  'strictAllowDomains',
  'balancedAllowDomains',
  'balancedWriteDomains',
  'denyDomains',
  'balancedAllowGeneralHttpRead',
  'allowedPorts',
  'upstreamTimeoutMs',
  'handshakeTimeoutMs',
  'maxClientHelloBytes',
  'maxGatewayBodyBytes',
  'gitCredentialMaxBodyBytes',
  'gitCredentialMaxResponseBytes',
  'gitCredentialTimeoutMs',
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

function bindHost(field: string, value: string, allowEmpty: boolean): string {
  if (value === '') {
    if (allowEmpty) return ''
    fail(`\`${field}\` must be a valid IPv4 or IPv6 bind address`)
  }
  if (isIP(value) === 0) fail(`\`${field}\` must be an IPv4 or IPv6 address`)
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

  const socketRoot = config.socketRoot !== ''
    ? absolutePath('socketRoot', config.socketRoot)
    : absolutePath('socketRoot', join(host.runtimeDir ?? host.tmpDir, 'cantilune-egress'))
  const longestSocketPath = Buffer.byteLength(gatewaySocketPath(socketRoot, 'x'.repeat(256)))
  if (longestSocketPath > MAX_UNIX_SOCKET_PATH_BYTES) {
    fail(`\`socketRoot\` is too long: gateway Unix socket paths would take ${longestSocketPath} bytes, above the ${MAX_UNIX_SOCKET_PATH_BYTES}-byte limit`)
  }
  const containerSocketPath = absolutePath('containerSocketPath', config.containerSocketPath)
  const gitCredentialHelperPath = absolutePath('gitCredentialHelperPath', config.gitCredentialHelperPath)

  const gatewayHostname = normalizeHostname(config.gatewayHostname)
  if (gatewayHostname === undefined || isIP(gatewayHostname) !== 0) {
    fail('`gatewayHostname` must be a valid DNS hostname')
  }

  const gatewayTcpHost = bindHost('gatewayTcpHost', config.gatewayTcpHost, true)
  const gatewayTcpPort = integer('gatewayTcpPort', config.gatewayTcpPort, 0, 65_535)
  const gatewayAdvertiseIp = config.gatewayAdvertiseIp !== ''
    ? bindHost('gatewayAdvertiseIp', config.gatewayAdvertiseIp, false)
    : (gatewayTcpHost !== '' ? gatewayTcpHost : '127.0.0.1')

  const proxyBindHost = bindHost('proxyBindHost', config.proxyBindHost, false)
  const proxyBindPort = integer('proxyBindPort', config.proxyBindPort, 0, 65_535)
  const proxyAdvertiseHost = bindHost('proxyAdvertiseHost', config.proxyAdvertiseHost, true)
  const dnsBindHost = bindHost('dnsBindHost', config.dnsBindHost, false)
  const dnsBindPort = integer('dnsBindPort', config.dnsBindPort, 0, 65_535)
  const dnsAdvertiseHost = bindHost('dnsAdvertiseHost', config.dnsAdvertiseHost, true)
  const dnsTtlSeconds = integer('dnsTtlSeconds', config.dnsTtlSeconds, 0, 3600)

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
    containerSocketPath,
    gatewayHostname,
    gatewayTcpHost,
    gatewayTcpPort,
    gatewayAdvertiseIp,
    proxyBindHost,
    proxyBindPort,
    proxyAdvertiseHost,
    dnsForwarderEnabled: config.dnsForwarderEnabled,
    dnsBindHost,
    dnsBindPort,
    dnsAdvertiseHost,
    dnsTtlSeconds,
    gitCredentialHelperPath,
    strictAllowDomains,
    balancedAllowDomains,
    balancedWriteDomains,
    denyDomains,
    balancedAllowGeneralHttpRead: config.balancedAllowGeneralHttpRead,
    allowedPorts: Object.freeze([...portSet]),
    upstreamTimeoutMs: integer('upstreamTimeoutMs', config.upstreamTimeoutMs, 100, MAX_CLOCK_DELAY_MS),
    handshakeTimeoutMs: integer('handshakeTimeoutMs', config.handshakeTimeoutMs, 100, MAX_CLOCK_DELAY_MS),
    maxClientHelloBytes: integer('maxClientHelloBytes', config.maxClientHelloBytes, 512, 262_144),
    maxGatewayBodyBytes: integer('maxGatewayBodyBytes', config.maxGatewayBodyBytes, 1024, 128 * 1024 * 1024),
    gitCredentialMaxBodyBytes: integer('gitCredentialMaxBodyBytes', config.gitCredentialMaxBodyBytes, 256, 1024 * 1024),
    gitCredentialMaxResponseBytes: integer('gitCredentialMaxResponseBytes', config.gitCredentialMaxResponseBytes, 256, 1024 * 1024),
    gitCredentialTimeoutMs: integer('gitCredentialTimeoutMs', config.gitCredentialTimeoutMs, 100, MAX_CLOCK_DELAY_MS),
    upstreamCaPems: Object.freeze(upstreamCaPems),
    maxAuditEntries: integer('maxAuditEntries', config.maxAuditEntries, 1, 1_000_000),
    services,
    gitServices: Object.freeze(gitServices),
  }
}
