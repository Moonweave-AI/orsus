/**
 * Egress domain normalization, pattern matching, private-address blocking,
 * and posture/taint policy evaluation.
 * @module @moonweaveai/dsh-experimental-environment-egress/policy
 */

import { isIP } from 'node:net'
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
  const ipVersion = isIP(host)
  if (ipVersion === 4) return isPrivateIpv4(host)
  if (ipVersion === 6) return isPrivateIpv6(host)
  return false
}

function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split('.').map(Number)
  const a = parts[0] ?? 0
  const b = parts[1] ?? 0
  return (
    a === 0
    || a === 10
    || a === 127
    || (a === 169 && b === 254)
    || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168)
    || (a === 100 && b >= 64 && b <= 127)
    || a >= 224
  )
}

function isPrivateIpv6(ip: string): boolean {
  const lower = ip.toLowerCase()
  if (lower === '::' || lower === '::1') return true
  if (lower.startsWith('::ffff:')) {
    const mapped = lower.slice('::ffff:'.length)
    if (isIP(mapped) === 4) return isPrivateIpv4(mapped)
  }
  return (
    lower.startsWith('fc')
    || lower.startsWith('fd')
    || lower.startsWith('fe8')
    || lower.startsWith('fe9')
    || lower.startsWith('fea')
    || lower.startsWith('feb')
    || lower.startsWith('ff')
  )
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
