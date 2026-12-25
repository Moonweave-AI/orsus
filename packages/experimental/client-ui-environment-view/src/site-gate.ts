/**
 * The "Sites agents can visit" setting at the tool boundary: `browser_navigate` is refused for blocked sites and, in
 * listed-only mode, for unlisted ones; in ask-new mode the first visit to an unlisted site waits for approval.
 */
import type { Context } from '@moonweaveai/cordis'
import type { PreToolDecision } from '@moonweaveai/orsus-tools'
import type { SitePolicyState } from './computer-use-settings.ts'

const NAVIGATE = 'browser_navigate'

/**
 * Match a URL against one listed site: a host, a host with port, `*.domain`, or an origin.
 * @param url - candidate address.
 * @param pattern - one entry of the allowed or blocked list.
 * @returns `true` when the entry names the address.
 */
export function matchesListedSite(url: URL, pattern: string): boolean {
  const rule = pattern.trim().toLowerCase()
  const site = withoutRootDot(url)
  if (rule.includes('://')) return URL.parse(rule)?.origin === site.origin
  if (rule.startsWith('*.')) return site.hostname === rule.slice(2) || site.hostname.endsWith(rule.slice(1))
  return rule === site.hostname || rule === site.host
}

/** `example.com.` and `example.com` name the same site. */
function withoutRootDot(url: URL): URL {
  if (!url.hostname.endsWith('.')) return url
  const site = new URL(url)
  site.hostname = url.hostname.slice(0, -1)
  return site
}

function targetOf(args: unknown): URL | null {
  if (typeof args !== 'object' || args === null || !('url' in args) || typeof args.url !== 'string') return null
  const url = URL.parse(args.url.trim())
  // The tool itself rejects other schemes and malformed addresses with its own message.
  return url !== null && (url.protocol === 'http:' || url.protocol === 'https:') ? url : null
}

/**
 * Enforce the site setting on every `browser_navigate` call, whichever browser serves it.
 * A site whose visit completed stays known until the Host restarts.
 * @param ctx - Host context; the listeners end with it.
 * @param policy - the rules in force at the time of the call.
 */
export function registerSiteGate(ctx: Context, policy: () => SitePolicyState): void {
  const visited = new Set<string>()
  ctx.on('tools/pre-execute', async (exec, next): Promise<PreToolDecision> => {
    const decision = await next()
    const url = exec.name === NAVIGATE ? targetOf(exec.arguments) : null
    if (url === null || (decision.kind !== 'allow' && decision.kind !== 'ask')) return decision
    const { mode, allowed, blocked } = policy()
    if (blocked.some(pattern => matchesListedSite(url, pattern))) {
      return { kind: 'deny', reason: `Not allowed: ${url.host} is on the blocked site list (Settings, Computer use).` }
    }
    if (allowed.some(pattern => matchesListedSite(url, pattern))) return decision
    if (mode === 'listed-only') {
      return { kind: 'deny', reason: `Not allowed: ${url.host} is not on the allowed site list (Settings, Computer use).` }
    }
    if (mode === 'any' || decision.kind === 'ask' || visited.has(url.host)) return decision
    return {
      kind: 'ask',
      reason: `First visit to ${url.host}.`,
      displayReason: { en: `First visit to ${url.host}.`, zh: `首次访问 ${url.host}。` },
    }
  })
  ctx.on('tools/result', (exec, result) => {
    const url = exec.name === NAVIGATE ? targetOf(exec.arguments) : null
    if (url !== null && !result.isError) visited.add(url.host)
  })
}
