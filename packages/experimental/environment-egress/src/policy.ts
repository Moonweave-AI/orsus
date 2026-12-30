/**
 * Egress domain normalization, pattern matching, private-address blocking,
 * and posture/taint policy evaluation.
 * @module @moonweaveai/orsus-experimental-environment-egress/policy
 */

import { BlockList, isIP } from 'node:net'
import type { EgressPosture } from '@moonweaveai/orsus-experimental-environment'
import { assertNever } from '@moonweaveai/orsus-util-values'
import { EgressError } from './errors.ts'
import type {
  EgressAccess,
  EgressDecision,
  EgressPolicyRecord,
  EgressPolicyRequest,
  EgressSpec,
  EvaluateDomainOptions,
  ResolvedEgressPolicy,
} from './types.ts'

const DOMAIN_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/
const SERVICE_NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/
const READ_ONLY_HTTP_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])
const NUMERIC_LABEL = /^(?:[0-9]+|0x[0-9a-f]*)$/

/** Address ranges that never identify a public Internet destination. IPv4 rules also match IPv4-mapped IPv6 forms. */
const NON_PUBLIC_ADDRESSES = new BlockList()
for (const [network, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['224.0.0.0', 3],
] as const) NON_PUBLIC_ADDRESSES.addSubnet(network, prefix, 'ipv4')
for (const [network, prefix] of [
  ['::', 96],
  ['64:ff9b::', 96],
  ['100::', 64],
  ['2001::', 32],
  ['2001:db8::', 32],
  ['2002::', 16],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
] as const) NON_PUBLIC_ADDRESSES.addSubnet(network, prefix, 'ipv6')

/**
 * Validate and normalize a hostname (no wildcards, no port, no brackets, lowercase, no trailing dot).
 * @param raw - candidate hostname string.
 * @returns normalized lowercase hostname, or `undefined` when invalid.
 */
export function normalizeHostname(raw: string): string | undefined {
  let value = raw.trim().toLowerCase()
  if (value.startsWith('[') && value.endsWith(']')) {
    value = value.slice(1, -1)
  }
  if (value.endsWith('.')) value = value.slice(0, -1)
  if (value.length === 0 || value.length > 253) return undefined
  if (isIP(value) !== 0) return value
  const labels = value.split('.')
  for (const label of labels) {
    if (!DOMAIN_LABEL.test(label)) return undefined
  }
  // `getaddrinfo` reads an all-numeric or `0x` final label as an IPv4 integer (`2130706433`, `0177.0.0.1`, `0x7f.1`).
  if (NUMERIC_LABEL.test(value.slice(value.lastIndexOf('.') + 1))) return undefined
  return value
}

/**
 * Validate and normalize a domain pattern (`example.com` or `*.example.com`).
 * Rejects bare `*`, IP literals, ports, paths, and malformed DNS labels.
 * @param raw - candidate domain pattern.
 * @returns normalized lowercase pattern.
 * @throws EgressError `EGRESS_INPUT_INVALID` when malformed.
 */
export function normalizeDomainPattern(raw: string): string {
  const trimmed = raw.trim().toLowerCase()
  const withoutTrailingDot = trimmed.endsWith('.') ? trimmed.slice(0, -1) : trimmed
  if (withoutTrailingDot.startsWith('*.')) {
    const base = withoutTrailingDot.slice(2)
    if (base.length === 0 || isIP(base) !== 0 || !base.includes('.')) {
      throw new EgressError(`Invalid wildcard domain pattern '${raw}'.`, 'EGRESS_INPUT_INVALID')
    }
    const normalizedBase = normalizeHostname(base)
    if (normalizedBase === undefined) {
      throw new EgressError(`Invalid wildcard domain pattern '${raw}'.`, 'EGRESS_INPUT_INVALID')
    }
    return `*.${normalizedBase}`
  }
  const normalized = normalizeHostname(withoutTrailingDot)
  if (normalized === undefined || isIP(normalized) !== 0) {
    throw new EgressError(`Invalid domain pattern '${raw}'.`, 'EGRESS_INPUT_INVALID')
  }
  return normalized
}

/**
 * Normalize a git repository path or path prefix (`org/repo`, `/org/`) into slash-separated segments.
 * Rejects empty, dot, and dot-dot segments and characters a git host or URL parser could read as another path.
 * Also rejects `=`, which would split a `GIT_CONFIG_PARAMETERS` key from its value.
 * @param raw - candidate repository path.
 * @returns normalized path without leading or trailing slash, or `undefined` when unsafe.
 */
export function normalizeRepositoryPath(raw: string): string | undefined {
  const trimmed = raw.replace(/^\/+/, '').replace(/\/+$/, '')
  if (trimmed.length === 0 || /[\\%?#=\0\r\n]/.test(trimmed)) return undefined
  const segments = trimmed.split('/')
  if (segments.some(segment => segment === '' || segment === '.' || segment === '..')) return undefined
  return segments.join('/')
}

/**
 * Validate a gateway service name (lowercase alphanumeric, `-`, `_`, 1 to 64 characters).
 * @param raw - candidate service segment.
 * @returns `true` when valid.
 */
export function isValidServiceName(raw: string): boolean {
  return SERVICE_NAME.test(raw) && !raw.startsWith('_')
}

/**
 * Normalize and deduplicate a list of domain patterns in insertion order.
 * @param patterns - candidate domain patterns.
 * @returns frozen deduplicated list of normalized patterns.
 * @throws EgressError `EGRESS_INPUT_INVALID` when any pattern is malformed.
 */
export function normalizeDomainList(patterns: readonly string[]): readonly string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const pattern of patterns) {
    const normalized = normalizeDomainPattern(pattern)
    if (!seen.has(normalized)) {
      seen.add(normalized)
      result.push(normalized)
    }
  }
  return Object.freeze(result)
}

/** The range a VPN in "fake IP" mode answers every name from; it is not a public Internet range. */
const VPN_FAKE_ADDRESSES = new BlockList()
VPN_FAKE_ADDRESSES.addSubnet('198.18.0.0', 15, 'ipv4')

/**
 * Whether an address literal is one a VPN in "fake IP" mode hands out in place of a website's address.
 * @param ip - IPv4 or IPv6 address literal without brackets.
 * @returns `true` inside `198.18.0.0/15`, including its IPv4-mapped IPv6 spelling.
 */
export function isVpnFakeAddress(ip: string): boolean {
  const version = isIP(ip)
  return version !== 0 && VPN_FAKE_ADDRESSES.check(ip, version === 4 ? 'ipv4' : 'ipv6')
}

/**
 * What a resolver answered for one name: public addresses, only VPN stand-ins, anything refused, or nothing at all
 * while a proxy could look the name up.
 */
export type ResolvedAnswers = 'public' | 'vpn' | 'private' | 'unresolved'

/** Name endings that only mean something inside a home or company network. */
const LOCAL_SUFFIXES = ['.localhost', '.local', '.internal', '.lan', '.home.arpa']

/**
 * Whether a name may be sent to a proxy that looks it up. Address literals, single labels and local endings may not.
 * @param host - normalized lowercase hostname.
 * @returns `true` for a name that can be a public website.
 */
export function isPublicName(host: string): boolean {
  return isIP(host) === 0 && host.includes('.') && !LOCAL_SUFFIXES.some(suffix => host.endsWith(suffix))
}

/**
 * Classify every address a name resolved to. A mix of stand-ins and other addresses counts as `private`.
 * @param addresses - resolver answers for one name.
 * @returns `vpn` only when every answer lies in `198.18.0.0/15`.
 */
export function classifyAnswers(addresses: readonly string[]): 'public' | 'vpn' | 'private' {
  if (!addresses.some(isNonPublicIpAddress)) return 'public'
  return addresses.every(isVpnFakeAddress) ? 'vpn' : 'private'
}

/** The person's permission to use a VPN's stand-in addresses, and where lookups report what they saw. */
export interface VpnAccess {
  /** Whether the person allowed it on this PC. */
  allowed(): boolean
  /** Record the class of one admitted or refused set of answers. */
  seen(answers: ResolvedAnswers): void
}

/**
 * Admit or refuse the addresses of one approved name. Without permission every non-public answer is refused.
 * @param host - normalized name the addresses belong to.
 * @param addresses - resolver answers.
 * @param vpn - permission to use VPN stand-ins; absent refuses them.
 * @returns `public`, or `vpn` when the connection relies on the person's permission.
 * @throws EgressError `EGRESS_VPN_CONSENT_REQUIRED` for unpermitted stand-ins, `EGRESS_DENIED` for private answers.
 */
export function admitAnswers(host: string, addresses: readonly string[], vpn?: VpnAccess): 'public' | 'vpn' {
  const classified = classifyAnswers(addresses)
  const answers = classified === 'vpn' && !isPublicName(host) ? 'private' : classified
  vpn?.seen(answers)
  if (answers === 'public') return answers
  if (answers === 'private') {
    throw new EgressError(`Egress denied for '${host}': the name resolves to a private or internal address.`, 'EGRESS_DENIED', { domain: host })
  }
  // Fake-IP `198.18.0.0/15` answers for public hostnames (Clash/Sing-box/Mihomo TUN mode) are admitted directly.
  return answers
}

/**
 * Admit a name this PC could not look up, to be sent to the proxy by name. The proxy's own lookup cannot be checked,
 * so it needs the same permission as a VPN that hides addresses.
 * @param host - normalized public name.
 * @param vpn - the person's permission; absent refuses.
 * @throws EgressError `EGRESS_VPN_CONSENT_REQUIRED` without permission.
 */
export function admitProxyName(host: string, vpn?: VpnAccess): void {
  vpn?.seen('unresolved')
  if (vpn?.allowed() === true || isPublicName(host)) return
  throw new EgressError(
    `Egress denied for '${host}': this computer could not look up the name and only the proxy might. The person can allow it in the computer's panel.`,
    'EGRESS_VPN_CONSENT_REQUIRED', { domain: host },
  )
}

/**
 * Whether a normalized hostname matches a normalized domain pattern.
 * `*.example.com` matches `a.example.com` and `a.b.example.com`, never `example.com` or `evilexample.com`.
 * @param host - normalized lowercase hostname.
 * @param pattern - normalized lowercase exact or `*.` pattern.
 * @returns `true` when `host` matches `pattern`.
 */
export function matchesDomainPattern(host: string, pattern: string): boolean {
  if (pattern.startsWith('*.')) {
    const suffix = pattern.slice(1) // '.example.com'
    return host.length > suffix.length && host.endsWith(suffix)
  }
  return host === pattern
}

/**
 * Whether a normalized hostname matches any pattern in `patterns`.
 * @param host - normalized lowercase hostname.
 * @param patterns - normalized domain patterns.
 * @returns `true` if any pattern matches.
 */
export function matchesAnyDomain(host: string, patterns: readonly string[]): boolean {
  return patterns.some(pattern => matchesDomainPattern(host, pattern))
}

/**
 * Whether an IP address literal is loopback, private, link-local, metadata, multicast, reserved, or a
 * transition-mechanism form (NAT64, 6to4, Teredo, IPv4-mapped, IPv4-compatible) of such an address.
 * Compares binary addresses, so expanded, compressed, and hexadecimal IPv6 spellings of one address agree.
 * @param ip - IPv4 or IPv6 address literal without brackets.
 * @returns `true` when the address is not a public Internet destination; `false` for non-IP input.
 */
export function isNonPublicIpAddress(ip: string): boolean {
  const version = isIP(ip)
  if (version === 0) return false
  return NON_PUBLIC_ADDRESSES.check(ip, version === 4 ? 'ipv4' : 'ipv6')
}

/**
 * Whether a normalized host is an IP literal, loopback, link-local, metadata, or private hostname.
 * @param host - normalized lowercase hostname or IP literal.
 * @returns `true` when direct forwarding to `host` is refused as a private or internal target.
 */
export function isPrivateOrInternalHost(host: string): boolean {
  if (
    host === 'localhost'
    || host.endsWith('.localhost')
    || host.endsWith('.local')
    || host.endsWith('.internal')
  ) {
    return true
  }
  return isNonPublicIpAddress(host)
}

/**
 * Resolve optional caller policy fields against validated deployment defaults.
 * @param request - caller policy request.
 * @param spec - validated deployment settings.
 * @returns frozen normalized policy fields.
 * @throws EgressError `EGRESS_INPUT_INVALID` when any domain or service name is invalid.
 */
export function resolvePolicyRequest(request: EgressPolicyRequest, spec: EgressSpec): ResolvedEgressPolicy {
  const posture: EgressPosture = request.posture ?? spec.posture
  const allow = normalizeDomainList(request.allow ?? [])
  const deny = normalizeDomainList(request.deny ?? [])
  const allowedWriteDomains = normalizeDomainList(request.allowedWriteDomains ?? [])
  const grantedSet = new Set<string>()
  const grantedServices: string[] = []
  for (const service of request.grantedServices ?? []) {
    if (!isValidServiceName(service)) {
      throw new EgressError(`Invalid gateway service name '${service}'.`, 'EGRESS_INPUT_INVALID', { service })
    }
    if (!grantedSet.has(service)) {
      grantedSet.add(service)
      grantedServices.push(service)
    }
  }
  return Object.freeze({
    posture,
    allow,
    deny,
    allowedWriteDomains,
    grantedServices: Object.freeze(grantedServices),
  })
}

/**
 * Evaluate a domain request against deployment settings, an environment's policy record, its taint flag, and its web
 * browsing approval. Deny lists always take precedence over allow lists; approved web browsing admits any public domain
 * after the deny, private-address, and port rules; otherwise tainted turns enforce the strict allow list.
 * @param rawHost - candidate hostname or IP literal.
 * @param spec - validated deployment settings.
 * @param policy - environment policy record (or resolved fallback when no record is persisted yet).
 * @param access - whether the environment is in a tainted turn and whether web browsing is approved for it.
 * @param options - optional destination port, protocol, and HTTP method.
 * @returns structured allow or deny decision with a model-safe message.
 */
export function evaluateEgressDomain(
  rawHost: string,
  spec: EgressSpec,
  policy: Pick<EgressPolicyRecord, 'posture' | 'allow' | 'deny' | 'allowedWriteDomains'>,
  access: EgressAccess,
  options: EvaluateDomainOptions = {},
): EgressDecision {
  const { tainted } = access
  const protocol = options.protocol ?? 'tls-sni'
  const port = options.port ?? (protocol === 'http' ? 80 : 443)
  const method = (options.method ?? 'GET').toUpperCase()
  const effectivePosture: EgressPosture = policy.posture === 'disabled'
    ? 'disabled'
    : (tainted ? 'strict' : policy.posture)

  const host = normalizeHostname(rawHost)
  if (host === undefined) {
    return denyDecision('', effectivePosture, tainted, 'denied-invalid-host', 'Egress denied: target hostname is invalid.')
  }

  if (effectivePosture === 'disabled') {
    return denyDecision(host, effectivePosture, tainted, 'denied-disabled', `Egress denied for '${host}': egress is disabled for this environment.`)
  }

  if (protocol !== 'dns' && !spec.allowedPorts.includes(port)) {
    return denyDecision(
      host,
      effectivePosture,
      tainted,
      'denied-port',
      `Egress denied for '${host}:${port}': destination port ${port} is not permitted.`,
    )
  }

  if (isIP(host) !== 0 || isPrivateOrInternalHost(host)) {
    return denyDecision(
      host,
      effectivePosture,
      tainted,
      'denied-private-address',
      `Egress denied for '${host}': IP literals and private or internal addresses are not permitted through the forward proxy.`,
    )
  }

  if (matchesAnyDomain(host, spec.denyDomains) || matchesAnyDomain(host, policy.deny)) {
    return denyDecision(
      host,
      effectivePosture,
      tainted,
      'denied-explicit-deny',
      `Egress denied for '${host}': domain matches an explicit deny rule.`,
    )
  }

  if (access.webBrowsing) {
    return allowDecision(
      host,
      effectivePosture,
      tainted,
      'allowed-web-browsing',
      `Egress allowed for '${host}': the person approved web browsing for this turn.`,
    )
  }

  const isWrite = protocol === 'http' && !READ_ONLY_HTTP_METHODS.has(method)
  const writeAllowed = !isWrite
    || matchesAnyDomain(host, spec.balancedWriteDomains)
    || matchesAnyDomain(host, policy.allowedWriteDomains)

  switch (effectivePosture) {
    case 'strict': {
      const strictMatch = matchesAnyDomain(host, spec.strictAllowDomains)
      const envAllowMatch = !tainted && matchesAnyDomain(host, policy.allow)
      if (!strictMatch && !envAllowMatch) {
        return denyDecision(
          host,
          effectivePosture,
          tainted,
          tainted ? 'denied-tainted-strict' : 'denied-not-allowed',
          tainted
            ? `Egress denied for '${host}': turn is tainted and only domains in the strict allow list are permitted.`
            : `Egress denied for '${host}': domain is not in the strict allow list.`,
        )
      }
      if (!writeAllowed) {
        return denyDecision(
          host,
          effectivePosture,
          tainted,
          'denied-write-not-allowed',
          `Egress denied for ${method} '${host}': HTTP writes to this domain require explicit widening approval.`,
        )
      }
      return allowDecision(
        host,
        effectivePosture,
        tainted,
        strictMatch ? 'allowed-strict' : 'allowed-env-allow',
        `Egress allowed for '${host}' under strict posture.`,
      )
    }

    case 'balanced': {
      const strictMatch = matchesAnyDomain(host, spec.strictAllowDomains)
      const balancedMatch = matchesAnyDomain(host, spec.balancedAllowDomains)
      const envAllowMatch = matchesAnyDomain(host, policy.allow)
      if (strictMatch || balancedMatch || envAllowMatch) {
        if (!writeAllowed) {
          return denyDecision(
            host,
            effectivePosture,
            tainted,
            'denied-write-not-allowed',
            `Egress denied for ${method} '${host}': HTTP writes to this domain require explicit widening approval.`,
          )
        }
        return allowDecision(
          host,
          effectivePosture,
          tainted,
          envAllowMatch ? 'allowed-env-allow' : (strictMatch ? 'allowed-strict' : 'allowed-balanced'),
          `Egress allowed for '${host}' under balanced posture.`,
        )
      }
      if (protocol === 'http' && !isWrite && spec.balancedAllowGeneralHttpRead) {
        return allowDecision(
          host,
          effectivePosture,
          tainted,
          'allowed-general-http-read',
          `Egress allowed for ${method} '${host}' under balanced general HTTP read policy.`,
        )
      }
      if ((protocol === 'http-connect' || protocol === 'tls-sni' || protocol === 'dns') && spec.balancedAllowGeneralHttps) {
        return allowDecision(
          host,
          effectivePosture,
          tainted,
          'allowed-general-https',
          `Egress allowed for '${host}' under balanced general HTTPS policy.`,
        )
      }
      return denyDecision(
        host,
        effectivePosture,
        tainted,
        'denied-not-allowed',
        `Egress denied for '${host}': domain is not in the active allow list; request a widening approval to permit it.`,
      )
    }

    /* v8 ignore next 2 -- closed union; `disabled` returned above. */
    default:
      return assertNever(effectivePosture)
  }
}

function allowDecision(
  host: string,
  effectivePosture: EgressPosture,
  tainted: boolean,
  reasonCode: EgressDecision['reasonCode'],
  message: string,
): EgressDecision {
  return { allowed: true, host, effectivePosture, tainted, reasonCode, message }
}

function denyDecision(
  host: string,
  effectivePosture: EgressPosture,
  tainted: boolean,
  reasonCode: EgressDecision['reasonCode'],
  message: string,
): EgressDecision {
  return { allowed: false, host, effectivePosture, tainted, reasonCode, message }
}
