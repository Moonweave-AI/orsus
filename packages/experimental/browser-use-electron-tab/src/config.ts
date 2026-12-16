/** Validated settings of the Electron agent browser tab runtime and their explicit resolution. @module */

import z from '@moonweaveai/schemastery'
import { assertNever } from '@moonweaveai/orsus-util-values'
import { AgentBrowserTabError } from './errors.ts'

/** Site navigation filtering mode for an agent browser tab. */
export type SitePolicyMode = 'all' | 'allowlist' | 'denylist'

/** Site navigation allow/block policy configured for agent browser tabs. */
export interface SitePolicyConfig {
  /** Filtering strategy: allow all except `deny`, allow only `allow` minus `deny`, or block `deny`. */
  mode: SitePolicyMode
  /** Allowed host, wildcard subdomain, or origin patterns used when `mode` is `'allowlist'`. */
  allow: string[]
  /** Denied host, wildcard subdomain, or origin patterns enforced across every mode. */
  deny: string[]
}

/** Partial site-policy input accepted from `cordis.yml`. */
export type SitePolicyConfigInput = Partial<SitePolicyConfig>

/** Screencast image encoding format. */
export type ScreencastFormat = 'jpeg' | 'png'

/** Deployment configuration of `@moonweaveai/orsus-experimental-browser-use-electron-tab`. */
export interface Config {
  /** Host loopback port for each tab's scoped CDP gateway; `0` lets the OS pick an ephemeral port. */
  listenPort: number
  /**
   * When `true`, require cryptographic bearer authentication (`Authorization: Bearer <secret>` or `/cdp/<secret>`)
   * on every HTTP and WebSocket request.
   */
  requireBearerAuth: boolean
  /** Maximum simultaneous DevTools WebSocket connections per agent tab gateway. */
  maxConnections: number
  /** Largest CDP frame accepted from a client, in bytes. */
  maxMessageBytes: number
  /** Milliseconds a single bridged CDP command or open/close/reparent IPC call may wait before timing out. */
  commandTimeoutMs: number
  /** Maximum screencast frames emitted per second while the dock preview is visible (collapsed tabs always emit 0 fps). */
  screencastMaxFps: number
  /** JPEG compression quality (`1`-`100`) passed to `Page.startScreencast`. */
  screencastQuality: number
  /** Maximum screencast frame width in pixels passed to `Page.startScreencast`. */
  screencastMaxWidth: number
  /** Maximum screencast frame height in pixels passed to `Page.startScreencast`. */
  screencastMaxHeight: number
  /** Image format passed to `Page.startScreencast`. */
  screencastFormat: ScreencastFormat
  /** Site navigation allow/block rules enforced alongside immutable protocol and loopback guards. */
  sitePolicy: SitePolicyConfig
}

/** Config as written in `cordis.yml`; absent fields receive the defaults of {@link Config}. */
export type ConfigInput = Omit<Partial<Config>, 'sitePolicy'> & {
  /** Site navigation allow/block rules enforced alongside immutable protocol and loopback guards. */
  sitePolicy?: SitePolicyConfigInput
}

const positiveInt = (): z<number, number> => z.number().step(1).min(1)

const sitePolicySchema: z<SitePolicyConfigInput, SitePolicyConfig> = z.object({
  mode: z.union([z.const('all'), z.const('allowlist'), z.const('denylist')]).default('all'),
  allow: z.array(z.string()).default([]),
  deny: z.array(z.string()).default([]),
}).default({ mode: 'all', allow: [], deny: [] })

/** Validated loader configuration schema. */
export const Config: z<ConfigInput, Config> = z.object({
  listenPort: z.number().step(1).min(0).max(65535).default(0),
  requireBearerAuth: z.boolean().default(true),
  maxConnections: positiveInt().default(8),
  maxMessageBytes: positiveInt().default(64 * 1024 * 1024),
  commandTimeoutMs: positiveInt().default(30_000),
  screencastMaxFps: positiveInt().max(60).default(8),
  screencastQuality: positiveInt().max(100).default(70),
  screencastMaxWidth: positiveInt().default(1280),
  screencastMaxHeight: positiveInt().default(800),
  screencastFormat: z.union([z.const('jpeg'), z.const('png')]).default('jpeg'),
  sitePolicy: sitePolicySchema,
})

const VALID_SITE_PATTERN = /^\S+$/u

function normalizeSiteList(entries: readonly string[], field: string): readonly string[] {
  const normalized: string[] = []
  for (const raw of entries) {
    const trimmed = raw.trim()
    if (trimmed.length === 0 || !VALID_SITE_PATTERN.test(trimmed)) {
      throw new AgentBrowserTabError(
        `browser-use-electron-tab: ${field} entries must be non-empty host or origin patterns without whitespace`,
        'AGENT_TAB_CONFIG',
      )
    }
    normalized.push(trimmed)
  }
  return Object.freeze(normalized)
}

/** Resolved immutable settings produced by {@link resolveConfig}. */
export interface ResolvedConfig extends Omit<Readonly<Config>, 'sitePolicy'> {
  readonly sitePolicy: {
    readonly mode: SitePolicyMode
    readonly allow: readonly string[]
    readonly deny: readonly string[]
  }
}

/**
 * Validate and freeze Electron agent browser tab settings before any listener or tab starts.
 * @param input - Partial or schema-validated configuration object.
 * @returns Frozen validated settings.
 * @throws AgentBrowserTabError `AGENT_TAB_CONFIG` when any field fails schema or semantic validation.
 */
export function resolveConfig(input: ConfigInput | Config = {}): ResolvedConfig {
  let parsed: Config
  try {
    parsed = Config(input)
  } catch (error) {
    throw new AgentBrowserTabError(
      `browser-use-electron-tab: invalid configuration (${error instanceof Error ? error.message : String(error)})`,
      'AGENT_TAB_CONFIG',
      { cause: error },
    )
  }
  const mode = parsed.sitePolicy.mode
  switch (mode) {
    case 'all':
    case 'allowlist':
    case 'denylist':
      break
    /* v8 ignore next 2 -- closed-union exhaustiveness guard */
    default:
      assertNever(mode)
  }
  const allow = normalizeSiteList(parsed.sitePolicy.allow, 'sitePolicy.allow')
  const deny = normalizeSiteList(parsed.sitePolicy.deny, 'sitePolicy.deny')
  return Object.freeze({
    listenPort: parsed.listenPort,
    requireBearerAuth: parsed.requireBearerAuth,
    maxConnections: parsed.maxConnections,
    maxMessageBytes: parsed.maxMessageBytes,
    commandTimeoutMs: parsed.commandTimeoutMs,
    screencastMaxFps: parsed.screencastMaxFps,
    screencastQuality: parsed.screencastQuality,
    screencastMaxWidth: parsed.screencastMaxWidth,
    screencastMaxHeight: parsed.screencastMaxHeight,
    screencastFormat: parsed.screencastFormat,
    sitePolicy: Object.freeze({ mode, allow, deny }),
  })
}
