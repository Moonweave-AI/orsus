/**
 * Site navigation policy and deterministic partition derivation for agent-owned Electron browser tabs.
 * @module
 */

import { createHash } from 'node:crypto'
import { assertNever } from '@moonweaveai/orsus-util-values'
import type { SitePolicyMode } from './config.ts'
import { AgentBrowserTabError } from './errors.ts'

/** Prefix of every isolated Electron session partition owned by an agent browser tab. */
export const AGENT_TAB_PARTITION_PREFIX = 'persist:agent-'

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]'])

/** Immutable site navigation policy evaluated for top-level navigations. */
export interface SitePolicy {
  readonly mode: SitePolicyMode
  readonly allow: readonly string[]
  readonly deny: readonly string[]
}

/** Machine-readable reason why a navigation URL was rejected. */
export type NavigationBlockCode =
  | 'invalid-url'
  | 'forbidden-scheme'
  | 'credentials-in-url'
  | 'host-loopback'
  | 'denied-by-policy'
  | 'not-in-allowlist'

/** Outcome of checking one navigation target against {@link checkSiteNavigationPolicy}. */
export type NavigationPolicyDecision =
  | { readonly allowed: true; readonly normalizedUrl: string }
  | { readonly allowed: false; readonly code: NavigationBlockCode; readonly reason: string }

function defaultPortForProtocol(protocol: string): string {
  if (protocol === 'http:' || protocol === 'ws:') return '80'
  if (protocol === 'https:' || protocol === 'wss:') return '443'
  return ''
}

function effectivePort(url: URL): string {
  return url.port !== '' ? url.port : defaultPortForProtocol(url.protocol)
}

/**
 * Derive the isolated persistent Electron session partition name for a resident or agent key.
 * Output format is `persist:agent-<24 hex chars>`, disjoint from sidebar guest partitions and the default session.
 * @param residentIdOrKey - Non-empty stable isolation key (for example a resident ID or agent session ID).
 * @returns Deterministic Electron session partition identifier.
 * @throws AgentBrowserTabError `AGENT_TAB_CONFIG` when the key is blank.
 */
export function agentTabPartitionName(residentIdOrKey: string): string {
  const trimmed = residentIdOrKey.trim()
  if (trimmed.length === 0) {
    throw new AgentBrowserTabError('Partition key must be a non-empty string.', 'AGENT_TAB_CONFIG')
  }
  const digest = createHash('sha256').update(trimmed).digest('hex').slice(0, 24)
  return `${AGENT_TAB_PARTITION_PREFIX}${digest}`
}

/**
 * Match a parsed URL against a host (`example.com`), `host:port`, wildcard subdomain (`*.example.com`), or full origin (`https://example.com:8443`).
 * @param url - Parsed candidate URL.
 * @param pattern - Site rule string.
 * @returns `true` when `url` matches `pattern`.
 */
export function matchesSitePattern(url: URL, pattern: string): boolean {
  const rule = pattern.trim().toLowerCase()
  if (rule.length === 0) return false
  if (rule.includes('://')) {
    if (!URL.canParse(rule)) return false
    const parsedRule = new URL(rule)
    return parsedRule.protocol === url.protocol
      && parsedRule.hostname.toLowerCase() === url.hostname.toLowerCase()
      && effectivePort(parsedRule) === effectivePort(url)
  }
  if (rule.startsWith('*.')) {
    const suffix = rule.slice(2)
    if (suffix.length === 0) return false
    const host = url.hostname.toLowerCase()
    return host === suffix || host.endsWith(`.${suffix}`)
  }
  if (rule.includes(':') && !rule.startsWith('[')) {
    const idx = rule.lastIndexOf(':')
    const ruleHost = rule.slice(0, idx)
    const rulePort = rule.slice(idx + 1)
    return url.hostname.toLowerCase() === ruleHost && effectivePort(url) === rulePort
  }
  return url.hostname.toLowerCase() === rule
}

/**
 * Test whether a candidate URL points to the authenticated Orsus Host loopback server.
 * @param url - Candidate URL.
 * @param hostLoopbackUrl - Optional authenticated Host URL.
 * @returns `true` when `url` targets the Host loopback port.
 */
export function isHostLoopbackUrl(url: URL, hostLoopbackUrl?: string): boolean {
  if (hostLoopbackUrl === undefined || !URL.canParse(hostLoopbackUrl)) return false
  const host = new URL(hostLoopbackUrl)
  if (effectivePort(url) !== effectivePort(host)) return false
  const hostname = url.hostname.toLowerCase()
  const hostHostname = host.hostname.toLowerCase()
  return hostname === hostHostname || LOOPBACK_HOSTS.has(hostname)
}

/**
 * Validate a top-level navigation URL against immutable security blocks (`chrome://`, `devtools://`, `file://`,
 * `javascript:`, embedded credentials, and Orsus Host loopback) plus the configured {@link SitePolicy}.
 * @param rawUrl - Candidate navigation URL.
 * @param policy - Configured site allow/block rules.
 * @param hostLoopbackUrl - Optional Orsus Host loopback URL to block.
 * @returns Allowed decision with normalized URL or blocked decision with code and reason.
 */
export function checkSiteNavigationPolicy(
  rawUrl: string,
  policy: SitePolicy,
  hostLoopbackUrl?: string,
): NavigationPolicyDecision {
  if (rawUrl === 'about:blank') {
    return { allowed: true, normalizedUrl: 'about:blank' }
  }
  if (!URL.canParse(rawUrl)) {
    return { allowed: false, code: 'invalid-url', reason: `Invalid URL: ${rawUrl}` }
  }
  const url = new URL(rawUrl)
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return {
      allowed: false,
      code: 'forbidden-scheme',
      reason: `Protocol "${url.protocol}" is blocked in agent browser tabs.`,
    }
  }
  if (url.username !== '' || url.password !== '') {
    return {
      allowed: false,
      code: 'credentials-in-url',
      reason: 'URLs containing embedded credentials are blocked in agent browser tabs.',
    }
  }
  if (isHostLoopbackUrl(url, hostLoopbackUrl)) {
    return {
      allowed: false,
      code: 'host-loopback',
      reason: 'Requests to the Orsus Host loopback origin are blocked in agent browser tabs.',
    }
  }
  if (policy.deny.some(pattern => matchesSitePattern(url, pattern))) {
    return {
      allowed: false,
      code: 'denied-by-policy',
      reason: `Host "${url.host}" is blocked by sitePolicy.deny.`,
    }
  }
  switch (policy.mode) {
    case 'all':
    case 'denylist':
      return { allowed: true, normalizedUrl: url.href }
    case 'allowlist':
      if (policy.allow.some(pattern => matchesSitePattern(url, pattern))) {
        return { allowed: true, normalizedUrl: url.href }
      }
      return {
        allowed: false,
        code: 'not-in-allowlist',
        reason: `Host "${url.host}" is not matched by sitePolicy.allow.`,
      }
    /* v8 ignore next 2 -- closed-union exhaustiveness guard */
    default:
      return assertNever(policy.mode)
  }
}

/** Site allow/block arrays projected onto Electron `agentTab.open` IPC fields. */
export interface ElectronSitePolicyFields {
  readonly allowedSites?: readonly string[]
  readonly blockedSites?: readonly string[]
}

/**
 * Project a {@link SitePolicy} into the `allowedSites`/`blockedSites` arrays accepted by Electron `agentTab.open`.
 * @param policy - Resolved site policy.
 * @returns IPC-ready allow/block lists.
 */
export function toElectronSitePolicy(policy: SitePolicy): ElectronSitePolicyFields {
  return {
    ...(policy.mode === 'allowlist' ? { allowedSites: [...policy.allow] } : {}),
    ...(policy.deny.length > 0 ? { blockedSites: [...policy.deny] } : {}),
  }
}
