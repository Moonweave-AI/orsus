/**
 * Egress domain normalization, pattern matching, private-address blocking,
 * and posture/taint policy evaluation.
 * @module @moonweaveai/dsh-experimental-environment-egress/policy
 */

import { BlockList, isIP } from 'node:net'
import type { EgressPosture } from '@moonweaveai/dsh-experimental-environment'
import { assertNever } from '@moonweaveai/dsh-util-values'
import { EgressError } from './errors.ts'
import type {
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

const LOOPBACK_ADDRESSES = new BlockList()
LOOPBACK_ADDRESSES.addSubnet('127.0.0.0', 8, 'ipv4')
LOOPBACK_ADDRESSES.addAddress('::1', 'ipv6')

const UNSPECIFIED_ADDRESSES = new BlockList()
UNSPECIFIED_ADDRESSES.addAddress('0.0.0.0', 'ipv4')
UNSPECIFIED_ADDRESSES.addAddress('::', 'ipv6')

/**
 * Whether an IP address literal is the unspecified address (`0.0.0.0`, `::`, or its IPv4-mapped form).
 * @param ip - IPv4 or IPv6 address literal without brackets.
 * @returns `true` for unspecified addresses; `false` for other addresses and non-IP input.
 */
export function isUnspecifiedAddress(ip: string): boolean {
  const version = isIP(ip)
  if (version === 0) return false
  return UNSPECIFIED_ADDRESSES.check(ip, version === 4 ? 'ipv4' : 'ipv6')
}

/**
 * Whether an IP address literal is loopback (`127.0.0.0/8`, `::1`, or the IPv4-mapped form of a loopback address).
 * @param ip - IPv4 or IPv6 address literal without brackets.
 * @returns `true` for loopback addresses; `false` for other addresses and non-IP input.
 */
export function isLoopbackAddress(ip: string): boolean {
  const version = isIP(ip)
  if (version === 0) return false
  return LOOPBACK_ADDRESSES.check(ip, version === 4 ? 'ipv4' : 'ipv6')
}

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
 * @param raw - candidate repository path.
 * @returns normalized path without leading or trailing slash, or `undefined` when unsafe.
 */
export function normalizeRepositoryPath(raw: string): string | undefined {
  const trimmed = raw.replace(/^\/+/, '').replace(/\/+$/, '')
  if (trimmed.length === 0 || /[\\%?#\0\r\n]/.test(trimmed)) return undefined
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
 * Evaluate a domain request against deployment settings, an environment's policy record, and its taint flag.
 * Deny lists always take precedence over allow lists; tainted turns enforce the strict allow list.
 * @param rawHost - candidate hostname or IP literal.
 * @param spec - validated deployment settings.
 * @param policy - environment policy record (or resolved fallback when no record is persisted yet).
 * @param tainted - whether the environment is currently in a tainted turn.
 * @param options - optional destination port, protocol, and HTTP method.
 * @returns structured allow or deny decision with a model-safe message.
 */
export function evaluateEgressDomain(
  rawHost: string,
  spec: EgressSpec,
  policy: Pick<EgressPolicyRecord, 'posture' | 'allow' | 'deny' | 'allowedWriteDomains'>,
  tainted: boolean,
  options: EvaluateDomainOptions = {},
): EgressDecision {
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
