/**
 * Validated configuration schema and explicit request-to-spec resolution for `@moonweaveai/cantilune-experimental-pack-finance`.
 * Every deployment-varying parameter (SEC User-Agent, base URLs, credential gateway route, polite rate limits,
 * point-in-time cutoff policy, backtest thresholds, and safety guard patterns) is validated here, and any
 * trading/money-movement key descriptor is refused at load before services register.
 * @module @moonweaveai/cantilune-experimental-pack-finance/config
 */

import { isValidIsoDay } from '@moonweaveai/cantilune-experimental-research-loop'
import z from '@moonweaveai/schemastery'
import { PackFinanceError } from './errors.ts'
import { assertNoTradingKeys, type FinanceKeyDescriptor } from './safety/guard.ts'

/** Canonical identifiers of the market-data adapters bundled in the finance pack. */
export const FINANCE_ADAPTERS = [
  'sec-edgar',
  'fred',
  'akshare-baostock',
  'tushare',
  'polygon',
  'databento',
  'ccxt-public',
] as const

/** Identifier of one read-only point-in-time market-data adapter. */
export type FinanceAdapterId = (typeof FINANCE_ADAPTERS)[number]

/** Optional paid market-data providers that MUST route through the credential gateway. */
export const GATEWAY_ONLY_ADAPTERS = ['tushare', 'polygon', 'databento'] as const

/** One optional paid adapter identifier routed strictly through the credential gateway. */
export type GatewayOnlyAdapterId = (typeof GATEWAY_ONLY_ADAPTERS)[number]

/**
 * Type guard checking whether a string is a recognized {@link FinanceAdapterId}.
 * @param value - candidate adapter id.
 * @returns `true` when `value` is a supported finance market-data adapter id.
 */
export function isFinanceAdapterId(value: string): value is FinanceAdapterId {
  return (FINANCE_ADAPTERS as readonly string[]).includes(value)
}

/** Longest delay any configured interval or backoff may name (1 hour in ms). */
const MAX_WAIT_MS = 3_600_000
/** Longest timer value accepted by Node's `AbortSignal.timeout`. */
const MAX_TIMER_MS = 2 ** 31 - 1
const POSIX_ABS_PATH_PATTERN = /^\/[^\s\\]*$/u
const GATEWAY_SERVICE_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/u

/** Configurable public upstream base URLs for non-gateway market-data adapters. */
export interface FinanceBaseUrls {
  /** SEC EDGAR submissions and XBRL companyfacts base URL (for example `https://data.sec.gov`). */
  secEdgar: string
  /** SEC EDGAR full-text search base URL (for example `https://efts.sec.gov`). */
  secEdgarSearch: string
  /** FRED and ALFRED macroeconomic API base URL. */
  fred: string
  /** AKShare / Baostock read-only bridge base URL for China A-shares and Hong Kong equities. */
  akshareBaostock: string
  /** CCXT public REST market-data base URL (public endpoints only, zero authentication). */
  ccxtPublic: string
}

/** Service route segments under `credentialGatewayBaseUrl` for optional paid providers. */
export interface FinanceGatewayServices {
  /** Credential gateway service segment for Tushare read-only queries. */
  tushare: string
  /** Credential gateway service segment for Polygon.io read-only market data. */
  polygon: string
  /** Credential gateway service segment for Databento read-only historical market data. */
  databento: string
}

/** Configurable backtest validity verification thresholds. */
export interface FinanceBacktestDefaults {
  /** Minimum assumed one-way commission in basis points when trades exist. */
  minTransactionCostBps: number
  /** Minimum assumed one-way slippage or market impact in basis points when trades exist. */
  minSlippageBps: number
  /** Maximum annualized portfolio turnover before flagging unrealistic execution assumptions. */
  maxAnnualizedTurnover: number
  /** Maximum findings collected per backtest validity run. */
  maxFindings: number
}

/** Resolved configuration shape produced by {@link Config}. */
export interface Config {
  /** Descriptive User-Agent sent to SEC EDGAR and public data endpoints (must include contact info per SEC policy). */
  secUserAgent: string
  /** Market-data adapters enabled for queries; disabled adapters fail with `FINANCE_ADAPTER_DISABLED`. */
  enabledAdapters: string[]
  /** Public upstream base URLs for non-gateway read-only adapters. */
  baseUrls: FinanceBaseUrls
  /** Optional Host credential gateway base URL (for example `http://127.0.0.1:18080`) required by Tushare, Polygon, and Databento. */
  credentialGatewayBaseUrl: string
  /** Route segments under `credentialGatewayBaseUrl` for Tushare, Polygon, and Databento. */
  gatewayServices: FinanceGatewayServices
  /** Declared key descriptors checked at load; any exchange or broker key granting trading or money movement is refused immediately. */
  configuredKeys: FinanceKeyDescriptor[]
  /** Whether to scan process environment variables at load for prohibited exchange, broker, or payment secrets. */
  inspectProcessEnvKeys: boolean
  /** Minimum milliseconds between consecutive requests to the same adapter. */
  minIntervalMs: Record<string, number>
  /** Per-request HTTP timeout in milliseconds. */
  requestTimeoutMs: number
  /** Largest accepted HTTP response payload in bytes. */
  maxResponseBytes: number
  /** Maximum bounded retry attempts after HTTP 429 or 503 responses. */
  maxRetries: number
  /** Initial retry backoff delay in milliseconds when `Retry-After` is absent. */
  baseBackoffMs: number
  /** Maximum single retry backoff wait in milliseconds. */
  maxBackoffMs: number
  /** Default result count when a query omits `limit`. */
  defaultLimit: number
  /** Maximum result count accepted by any query. */
  maxLimit: number
  /** Shared cache root directory mounted inside finance environments (`/cache`). */
  cacheRoot: string
  /** Optional default `YYYY-MM-DD` point-in-time cutoff applied when a query omits `asOf`. */
  defaultAsOf: string
  /** Whether queries without an explicit or default `asOf` date fail loudly with `CUTOFF_VIOLATION`. */
  requireAsOf: boolean
  /** Default thresholds enforced by the `finance-backtest` validity verifier. */
  backtestDefaults: FinanceBacktestDefaults
  /** Tool names inspected as shell or code execution tools by the trading and money-movement safety guard. */
  shellTools: string[]
  /** Argument property names inspected for command or script text by the safety guard. */
  commandArguments: string[]
}

/** Input accepted from `cordis.yml` or `DSH_FINANCE_MCP_CONFIG`; omitted fields take schema defaults. */
export interface ConfigInput {
  /** Descriptive User-Agent sent to SEC EDGAR and public market-data endpoints. */
  secUserAgent?: string
  /** Subset of read-only market-data adapters enabled for this deployment. */
  enabledAdapters?: string[]
  /** Override public upstream base URLs for non-gateway adapters. */
  baseUrls?: Partial<FinanceBaseUrls>
  /** Host credential gateway base URL required to route optional Tushare, Polygon, or Databento requests. */
  credentialGatewayBaseUrl?: string
  /** Override route service segments under `credentialGatewayBaseUrl` for Tushare, Polygon, and Databento. */
  gatewayServices?: Partial<FinanceGatewayServices>
  /** Declared key descriptors audited at load time to refuse trading, withdrawal, transfer, or margin privileges. */
  configuredKeys?: FinanceKeyDescriptor[]
  /** Whether to inspect environment variables at load time for prohibited exchange, broker, or payment secrets. */
  inspectProcessEnvKeys?: boolean
  /** Minimum spacing in milliseconds between sequential requests per adapter. */
  minIntervalMs?: Record<string, number>
  /** Per-request HTTP timeout in milliseconds. */
  requestTimeoutMs?: number
  /** Maximum HTTP response body size in bytes before aborting. */
  maxResponseBytes?: number
  /** Maximum retry attempts after HTTP 429 or 503 responses. */
  maxRetries?: number
  /** Initial retry backoff delay in milliseconds when `Retry-After` is absent. */
  baseBackoffMs?: number
  /** Maximum accepted retry wait in milliseconds. */
  maxBackoffMs?: number
  /** Default item limit when a query omits `limit`. */
  defaultLimit?: number
  /** Maximum item limit accepted by any query. */
  maxLimit?: number
  /** Shared cache root directory mounted inside finance environments. */
  cacheRoot?: string
  /** Optional default `YYYY-MM-DD` point-in-time cutoff applied when a query omits `asOf`. */
  defaultAsOf?: string
  /** Whether every market-data query must carry a valid `asOf` date or fail with `CUTOFF_VIOLATION`. */
  requireAsOf?: boolean
  /** Override thresholds enforced by the `finance-backtest` validity verifier. */
  backtestDefaults?: Partial<FinanceBacktestDefaults>
  /** Tool names inspected as shell or code execution tools by the safety guard. */
  shellTools?: string[]
  /** Argument property names inspected for command or script text by the safety guard. */
  commandArguments?: string[]
}

/** Validated configuration schema for Cordis loader and MCP server startup. */
export const Config: z<ConfigInput, Config> = z.object({
  secUserAgent: z.string().min(1).default('CantiluneFinancePack/0.2.1-rc.2 (research@cantilune.invalid)'),
  enabledAdapters: z.array(z.string()).default([...FINANCE_ADAPTERS]),
  baseUrls: z.object({
    secEdgar: z.string().min(1).default('https://data.sec.gov'),
    secEdgarSearch: z.string().min(1).default('https://efts.sec.gov'),
    fred: z.string().min(1).default('https://api.stlouisfed.org/fred'),
    akshareBaostock: z.string().min(1).default('http://127.0.0.1:18100'),
    ccxtPublic: z.string().min(1).default('https://api.binance.com/api/v3'),
  }).default({}),
  credentialGatewayBaseUrl: z.string().default(''),
  gatewayServices: z.object({
    tushare: z.string().min(1).default('tushare'),
    polygon: z.string().min(1).default('polygon'),
    databento: z.string().min(1).default('databento'),
  }).default({}),
  configuredKeys: z.array(z.object({
    provider: z.string().min(1),
    label: z.string(),
    scopes: z.array(z.string()),
    permissions: z.array(z.string()),
    readOnly: z.boolean(),
  })).default([]),
  inspectProcessEnvKeys: z.boolean().default(true),
  minIntervalMs: z.dict(z.number().step(1).min(0).max(MAX_WAIT_MS)).default({
    'sec-edgar': 120,
    fred: 200,
    'akshare-baostock': 150,
    tushare: 200,
    polygon: 200,
    databento: 100,
    'ccxt-public': 150,
  }),
  requestTimeoutMs: z.number().step(1).min(1).max(MAX_TIMER_MS).default(30_000),
  maxResponseBytes: z.number().step(1).min(1).default(10 * 1024 * 1024),
  maxRetries: z.number().step(1).min(0).default(3),
  baseBackoffMs: z.number().step(1).min(1).max(MAX_WAIT_MS).default(1000),
  maxBackoffMs: z.number().step(1).min(1).max(MAX_WAIT_MS).default(60_000),
  defaultLimit: z.number().step(1).min(1).default(25),
  maxLimit: z.number().step(1).min(1).default(500),
  cacheRoot: z.string().min(1).default('/cache'),
  defaultAsOf: z.string().default(''),
  requireAsOf: z.boolean().default(true),
  backtestDefaults: z.object({
    minTransactionCostBps: z.number().min(0).default(1),
    minSlippageBps: z.number().min(0).default(1),
    maxAnnualizedTurnover: z.number().min(0).default(50),
    maxFindings: z.number().step(1).min(1).default(50),
  }).default({}),
  shellTools: z.array(z.string().min(1)).default(['bash', 'shell', 'run_command', 'terminal_exec', 'run_code']),
  commandArguments: z.array(z.string().min(1)).default(['command', 'cmd', 'script', 'code']),
})

/** Every top-level key accepted by {@link Config}. */
export const KNOWN_CONFIG_KEYS: readonly string[] = [
  'secUserAgent',
  'enabledAdapters',
  'baseUrls',
  'credentialGatewayBaseUrl',
  'gatewayServices',
  'configuredKeys',
  'inspectProcessEnvKeys',
  'minIntervalMs',
  'requestTimeoutMs',
  'maxResponseBytes',
  'maxRetries',
  'baseBackoffMs',
  'maxBackoffMs',
  'defaultLimit',
  'maxLimit',
  'cacheRoot',
  'defaultAsOf',
  'requireAsOf',
  'backtestDefaults',
  'shellTools',
  'commandArguments',
]

const KNOWN_BASE_URL_KEYS: readonly (keyof FinanceBaseUrls)[] = [
  'secEdgar',
  'secEdgarSearch',
  'fred',
  'akshareBaostock',
  'ccxtPublic',
]

const KNOWN_GATEWAY_SERVICE_KEYS: readonly (keyof FinanceGatewayServices)[] = [
  'tushare',
  'polygon',
  'databento',
]

const KNOWN_BACKTEST_DEFAULT_KEYS: readonly (keyof FinanceBacktestDefaults)[] = [
  'minTransactionCostBps',
  'minSlippageBps',
  'maxAnnualizedTurnover',
  'maxFindings',
]

/** Resolved, immutable runtime specification produced by {@link resolveFinanceConfig}. */
export interface FinanceSpec {
  /** Validated SEC/HTTP User-Agent string. */
  readonly secUserAgent: string
  /** Enabled market-data adapters in canonical order. */
  readonly enabledAdapters: readonly FinanceAdapterId[]
  /** Fast lookup set of enabled adapters. */
  readonly enabledSet: ReadonlySet<FinanceAdapterId>
  /** Normalized public upstream base URLs with trailing slashes stripped. */
  readonly baseUrls: Readonly<FinanceBaseUrls>
  /** Normalized credential gateway base URL, or `undefined` when gateway-routed paid adapters are not wired. */
  readonly credentialGatewayBaseUrl: string | undefined
  /** Validated gateway route segments for Tushare, Polygon, and Databento. */
  readonly gatewayServices: Readonly<FinanceGatewayServices>
  /** Audited read-only key descriptors accepted at load. */
  readonly configuredKeys: readonly FinanceKeyDescriptor[]
  /** Whether process environment key auditing was enabled at load. */
  readonly inspectProcessEnvKeys: boolean
  /** Polite per-adapter minimum request spacing in milliseconds. */
  readonly minIntervalMs: Readonly<Record<FinanceAdapterId, number>>
  /** Per-request HTTP timeout in milliseconds. */
  readonly requestTimeoutMs: number
  /** Largest accepted HTTP response payload in bytes. */
  readonly maxResponseBytes: number
  /** Maximum retry attempts on 429 or 503. */
  readonly maxRetries: number
  /** Initial retry delay in milliseconds. */
  readonly baseBackoffMs: number
  /** Upper bound on any single retry wait in milliseconds. */
  readonly maxBackoffMs: number
  /** Default item limit for queries. */
  readonly defaultLimit: number
  /** Maximum item limit for queries. */
  readonly maxLimit: number
  /** Normalized shared cache root path. */
  readonly cacheRoot: string
  /** Optional default `YYYY-MM-DD` cutoff, or `undefined`. */
  readonly defaultAsOf: string | undefined
  /** Whether every market-data query requires an `asOf` date. */
  readonly requireAsOf: boolean
  /** Validated backtest validity thresholds. */
  readonly backtestDefaults: Readonly<FinanceBacktestDefaults>
  /** Normalized lowercase shell tool names inspected by the safety guard. */
  readonly shellTools: ReadonlySet<string>
  /** Argument names carrying command or script source inspected by the safety guard. */
  readonly commandArguments: readonly string[]
}

function rejectConfig(message: string): never {
  throw new PackFinanceError(`pack-finance config: ${message}`, 'PACK_FINANCE_CONFIG')
}

function normalizeHttpBaseUrl(label: string, raw: string): string {
  const trimmed = raw.trim()
  if (!URL.canParse(trimmed)) rejectConfig(`${label} must be a valid http or https URL`)
  const parsed = new URL(trimmed)
  if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || parsed.username !== '' || parsed.password !== '') {
    rejectConfig(`${label} must be an http or https URL without embedded credentials`)
  }
  return parsed.href.replace(/\/+$/u, '')
}

function assertKnownKeys(value: unknown, allowed: readonly string[], prefix: string): void {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) rejectConfig(`unknown config key "${prefix}${key}"`)
  }
}

/**
 * Validate and resolve raw configuration into an immutable {@link FinanceSpec}.
 * Fails loudly on unknown keys, malformed URLs, embedded credentials, invalid `defaultAsOf`, or
 * prohibited trading/money-movement keys (`FINANCE_TRADING_KEY_REFUSED`) before anything registers.
 * @param input - raw or schema-defaulted configuration object.
 * @param options - optional environment map for load-time trading key scanning (defaults to `process.env`).
 * @param options.env - environment variables to audit when `inspectProcessEnvKeys` is enabled.
 * @returns validated runtime specification.
 * @throws PackFinanceError `PACK_FINANCE_CONFIG` on invalid settings, or `FINANCE_TRADING_KEY_REFUSED` when a prohibited key is present.
 */
export function resolveFinanceConfig(
  input: ConfigInput = {},
  options: { readonly env?: Readonly<Record<string, string | undefined>> | undefined } = {},
): FinanceSpec {
  assertKnownKeys(input, KNOWN_CONFIG_KEYS, '')
  if (input.baseUrls !== undefined) assertKnownKeys(input.baseUrls, KNOWN_BASE_URL_KEYS, 'baseUrls.')
  if (input.gatewayServices !== undefined) assertKnownKeys(input.gatewayServices, KNOWN_GATEWAY_SERVICE_KEYS, 'gatewayServices.')
  if (input.backtestDefaults !== undefined) assertKnownKeys(input.backtestDefaults, KNOWN_BACKTEST_DEFAULT_KEYS, 'backtestDefaults.')

  let resolved: Config
  try {
    resolved = Config(input)
  } catch (error: unknown) {
    throw new PackFinanceError('pack-finance config: configuration failed schema validation', 'PACK_FINANCE_CONFIG', { cause: error })
  }

  // Hard load-time refusal of exchange or broker keys granting trading, withdrawal, transfer, or margin permissions.
  assertNoTradingKeys({
    configuredKeys: resolved.configuredKeys,
    env: options.env ?? process.env,
    inspectProcessEnvKeys: resolved.inspectProcessEnvKeys,
  })

  const secUserAgent = resolved.secUserAgent.trim()
  if (secUserAgent === '' || /[\r\n]/u.test(secUserAgent) || !secUserAgent.includes('@')) {
    rejectConfig('secUserAgent must be a single-line User-Agent including a contact email per SEC EDGAR policy')
  }
  if (resolved.defaultLimit > resolved.maxLimit) {
    rejectConfig('defaultLimit must not exceed maxLimit')
  }
  if (resolved.baseBackoffMs > resolved.maxBackoffMs) {
    rejectConfig('baseBackoffMs must not exceed maxBackoffMs')
  }

  const enabledSet = new Set<FinanceAdapterId>()
  for (const adapter of resolved.enabledAdapters) {
    if (!isFinanceAdapterId(adapter)) {
      rejectConfig(`unknown adapter "${adapter}" in enabledAdapters`)
    }
    enabledSet.add(adapter)
  }
  const enabledAdapters = FINANCE_ADAPTERS.filter(id => enabledSet.has(id))

  for (const key of Object.keys(resolved.minIntervalMs)) {
    if (!isFinanceAdapterId(key)) {
      rejectConfig(`unknown adapter "${key}" in minIntervalMs`)
    }
  }
  const defaultIntervals = Config({}).minIntervalMs
  const intervalEntries = FINANCE_ADAPTERS.map((id) => {
    const value = resolved.minIntervalMs[id] ?? defaultIntervals[id] ?? 150
    if (!Number.isInteger(value) || value < 0 || value > MAX_WAIT_MS) {
      rejectConfig(`minIntervalMs.${id} must be an integer between 0 and ${String(MAX_WAIT_MS)}`)
    }
    return [id, value] as const
  })
  const minIntervalMs = Object.fromEntries(intervalEntries) as Readonly<Record<FinanceAdapterId, number>>

  const baseUrls: FinanceBaseUrls = {
    secEdgar: normalizeHttpBaseUrl('baseUrls.secEdgar', resolved.baseUrls.secEdgar),
    secEdgarSearch: normalizeHttpBaseUrl('baseUrls.secEdgarSearch', resolved.baseUrls.secEdgarSearch),
    fred: normalizeHttpBaseUrl('baseUrls.fred', resolved.baseUrls.fred),
    akshareBaostock: normalizeHttpBaseUrl('baseUrls.akshareBaostock', resolved.baseUrls.akshareBaostock),
    ccxtPublic: normalizeHttpBaseUrl('baseUrls.ccxtPublic', resolved.baseUrls.ccxtPublic),
  }

  const rawGateway = resolved.credentialGatewayBaseUrl.trim()
  const credentialGatewayBaseUrl = rawGateway === ''
    ? undefined
    : normalizeHttpBaseUrl('credentialGatewayBaseUrl', rawGateway)

  const gatewayServices: FinanceGatewayServices = {
    tushare: resolved.gatewayServices.tushare.trim(),
    polygon: resolved.gatewayServices.polygon.trim(),
    databento: resolved.gatewayServices.databento.trim(),
  }
  for (const serviceKey of KNOWN_GATEWAY_SERVICE_KEYS) {
    const segment = gatewayServices[serviceKey]
    if (!GATEWAY_SERVICE_PATTERN.test(segment)) {
      rejectConfig(`gatewayServices.${serviceKey} must be a lowercase route segment matching ${GATEWAY_SERVICE_PATTERN.source}`)
    }
  }

  const cacheRoot = resolved.cacheRoot.trim().replace(/\/+$/u, '') || '/'
  if (!POSIX_ABS_PATH_PATTERN.test(cacheRoot) || cacheRoot.split('/').includes('..')) {
    rejectConfig('cacheRoot must be an absolute POSIX path without ".." segments')
  }

  const rawDefaultAsOf = resolved.defaultAsOf.trim()
  let defaultAsOf: string | undefined
  if (rawDefaultAsOf !== '') {
    if (!isValidIsoDay(rawDefaultAsOf)) {
      rejectConfig('defaultAsOf must be a valid calendar day formatted as YYYY-MM-DD')
    }
    defaultAsOf = rawDefaultAsOf
  }

  const shellTools = new Set(resolved.shellTools.map(tool => tool.trim().toLowerCase()).filter(Boolean))
  const commandArguments = resolved.commandArguments.map(arg => arg.trim()).filter(Boolean)

  return Object.freeze({
    secUserAgent,
    enabledAdapters,
    enabledSet,
    baseUrls: Object.freeze(baseUrls),
    credentialGatewayBaseUrl,
    gatewayServices: Object.freeze(gatewayServices),
    configuredKeys: Object.freeze(resolved.configuredKeys.map(item => Object.freeze({ ...item }))),
    inspectProcessEnvKeys: resolved.inspectProcessEnvKeys,
    minIntervalMs: Object.freeze(minIntervalMs),
    requestTimeoutMs: resolved.requestTimeoutMs,
    maxResponseBytes: resolved.maxResponseBytes,
    maxRetries: resolved.maxRetries,
    baseBackoffMs: resolved.baseBackoffMs,
    maxBackoffMs: resolved.maxBackoffMs,
    defaultLimit: resolved.defaultLimit,
    maxLimit: resolved.maxLimit,
    cacheRoot,
    defaultAsOf,
    requireAsOf: resolved.requireAsOf,
    backtestDefaults: Object.freeze({ ...resolved.backtestDefaults }),
    shellTools,
    commandArguments: Object.freeze(commandArguments),
  })
}
