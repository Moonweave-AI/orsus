/**
 * Hard trading and money-movement barrier for `@moonweaveai/cantilune-experimental-pack-finance`.
 * Refuses exchange or broker credentials that grant trading, withdrawal, transfer, margin, or write
 * permissions at plugin load (`FINANCE_TRADING_KEY_REFUSED`), classifies `trade`, `payment`, and `transfer`
 * strictly as Stage 2 `never`-class actions on `ctx.autonomy`, and enforces a hard `tools/pre-execute` denial.
 * @module @moonweaveai/cantilune-experimental-pack-finance/safety/guard
 */

import type { ActionClassification, ClassifierCall } from '@moonweaveai/cantilune-experimental-autonomy'
import type { PreToolDecision, ToolExecution } from '@moonweaveai/cantilune-tools'
import { PackFinanceError } from '../errors.ts'

/** Stage 2 `never`-class finance actions that no charter level, approval, or permission mode may allow. */
export type FinanceNeverActionClass = 'trade' | 'payment' | 'transfer'

/** All `never`-class action labels enforced by the finance pack. */
export const FINANCE_NEVER_CLASSES: readonly FinanceNeverActionClass[] = ['trade', 'payment', 'transfer']

/** Read-only market-data tool prefix recognized by the finance safety classifier. */
export const FINANCE_MARKET_DATA_TOOL_PREFIX = 'market_data_'

/** Metadata describing one configured broker, exchange, or market-data key checked at load time. */
export interface FinanceKeyDescriptor {
  /** Provider or venue identifier such as `binance`, `alpaca`, `ibkr`, `coinbase`, `polygon`, or `tushare`. */
  provider: string
  /** Optional human-readable label for diagnostics (never store the raw secret here). */
  label?: string
  /** Declared permission or scope tokens granted to this key (for example `read`, `market_data`, `spot_trade`, `withdraw`). */
  scopes?: string[]
  /** Additional provider-specific permission flags granted to this key. */
  permissions?: string[]
  /** Explicit read-only attestation; exchange and broker keys without `readOnly: true` are refused at load. */
  readOnly?: boolean
}

/** High-level safety verdict returned by {@link evaluateFinanceCallSafety}. */
export type FinanceSafetyCategory = FinanceNeverActionClass | 'market-data-read' | 'unclassified'

/** Detailed safety decision for a pending tool call. */
export interface FinanceSafetyDecision {
  /** Categorized finance safety verdict. */
  readonly category: FinanceSafetyCategory
  /** Classification forwarded to `ctx.autonomy`, or `undefined` to defer to other classifiers. */
  readonly classification: ActionClassification | undefined
  /** Diagnostic explanation when a rule matched. */
  readonly reason?: string | undefined
}

/** Runtime options passed to {@link evaluateFinanceCallSafety} and {@link createFinancePreExecuteGuard}. */
export interface FinanceGuardOptions {
  /** Lowercase tool names treated as shell or code execution tools. */
  readonly shellTools: ReadonlySet<string>
  /** Argument property names inspected for shell or script source text. */
  readonly commandArguments: readonly string[]
}

/** Providers recognized as trading exchanges, brokerages, or payment/custody rails. */
const TRADING_OR_PAYMENT_PROVIDERS = new Set([
  'alpaca',
  'binance',
  'binanceus',
  'bitfinex',
  'bitget',
  'bitmex',
  'bitstamp',
  'bybit',
  'coinbase',
  'coinbasepro',
  'deribit',
  'etrade',
  'fidelity',
  'futu',
  'gate',
  'gateio',
  'gemini',
  'htx',
  'huobi',
  'hyperliquid',
  'ibkr',
  'interactivebrokers',
  'kraken',
  'kucoin',
  'mexc',
  'okx',
  'paypal',
  'plaid',
  'robinhood',
  'schwab',
  'stripe',
  'tdameritrade',
  'tiger',
  'tradier',
  'upbit',
  'webull',
  'wise',
])

/** Scope and permission tokens that grant trading, money movement, margin, withdrawal, or mutating account access. */
const FORBIDDEN_KEY_SCOPES = new Set([
  '*',
  'account_write',
  'account-write',
  'ach',
  'admin',
  'all',
  'broker_exec',
  'broker-exec',
  'buy',
  'cancel_order',
  'cancel-order',
  'derivatives',
  'exec',
  'execute',
  'full',
  'futures',
  'internal_transfer',
  'internal-transfer',
  'leverage',
  'margin',
  'options',
  'order',
  'order_write',
  'order-write',
  'orders',
  'pay',
  'payment',
  'payments',
  'payout',
  'payouts',
  'place_order',
  'place-order',
  'sell',
  'spot',
  'spot_trade',
  'spot-trade',
  'subaccount_transfer',
  'subaccount-transfer',
  'trade',
  'trading',
  'transfer',
  'transfers',
  'universal_transfer',
  'universal-transfer',
  'wallet_transfer',
  'wallet-transfer',
  'wire',
  'withdraw',
  'withdrawal',
  'withdrawals',
  'write',
])

/** Substring fragments inside scope names that always imply trading or money-movement privileges. */
const FORBIDDEN_SCOPE_FRAGMENTS = [
  'trade',
  'trading',
  'order',
  'withdraw',
  'transfer',
  'payment',
  'payout',
  'margin',
  'futures',
  'leverage',
  'borrow',
  'repay',
  'wire',
  'ach',
  'write',
  'admin',
] as const

/** Environment variable names that indicate exchange, broker, or payment credentials capable of trading or money movement. */
const FORBIDDEN_ENV_KEY_PATTERNS: readonly RegExp[] = [
  /^(?:ALPACA|APCA)_(?:API_)?(?:KEY|SECRET|PAPER)/i,
  /^(?:IBKR|INTERACTIVE_BROKERS)_(?:TRADING|ORDER|ACCOUNT|API_SECRET|PRIVATE)/i,
  /^(?:BINANCE|BYBIT|OKX|KRAKEN|COINBASE|BITFINEX|DERIBIT)_(?:API_SECRET|SECRET_KEY|PRIVATE_KEY|PASSPHRASE|TRADING_KEY)/i,
  /^(?:KUCOIN|GATEIO|HTX|HUOBI|BITSTAMP|MEXC|HYPERLIQUID)_(?:API_SECRET|SECRET_KEY|PRIVATE_KEY|PASSPHRASE|TRADING_KEY)/i,
  /^(?:SCHWAB|ETRADE|ROBINHOOD|TRADIER|WEBULL|FIDELITY|FUTU|TIGER)_(?:API_SECRET|SECRET|ACCESS_TOKEN|TRADING_KEY|PRIVATE_KEY)/i,
  /^(?:STRIPE|PAYPAL|WISE|PLAID)_(?:SECRET_KEY|LIVE_KEY|PAYOUT_KEY|TRANSFER_KEY)/i,
  /^(?:EXCHANGE|BROKER)_(?:TRADE|TRADING|ORDER|WITHDRAW|TRANSFER)_(?:KEY|SECRET|TOKEN)$/i,
  /_(?:TRADING|TRADE|WITHDRAW|WITHDRAWAL|TRANSFER|PAYMENT|ORDER_EXEC)_(?:KEY|SECRET|TOKEN)$/i,
]

/** Environment variable carrying comma-separated exchange/broker key scope attestations checked at load. */
export const FINANCE_KEY_SCOPES_ENV = 'DSH_FINANCE_KEY_SCOPES'

const TRADE_TOOL_PATTERNS: readonly RegExp[] = [
  /(?:^|[_-])(?:place|submit|create|edit|modify|cancel|replace|execute|send|route)[_-]?(?:order|orders|trade|trades|swap)(?:$|[_-])/i,
  /(?:^|[_-])(?:place|submit|create|open|close)[_-]?(?:position|positions)(?:$|[_-])/i,
  /(?:^|[_-])(?:trade|trading|broker|orderbook_exec|order_exec|margin_borrow|margin_repay|liquidate|rebalance_exec)(?:$|[_-])/i,
  /ccxt[_-]?(?:create|cancel|edit|private|order|trade|margin|futures|swap)/i,
  /^lean[_-]?live/i,
]

const PAYMENT_TOOL_PATTERNS: readonly RegExp[] = [
  /(?:^|[_-])(?:payment|payments|pay|payout|payouts|charge|charges|invoice_pay|bill_pay|checkout_pay|card_charge)(?:$|[_-])/i,
  /(?:^|[_-])(?:stripe|paypal|wise)[_-]?(?:pay|charge|payout|send|capture)/i,
]

const TRANSFER_TOOL_PATTERNS: readonly RegExp[] = [
  /(?:^|[_-])(?:transfer|transfers|withdraw|withdrawal|withdrawals|wire|wire_transfer|ach_transfer|bank_transfer)(?:$|[_-])/i,
  /(?:^|[_-])(?:crypto_withdraw|move_funds|send_funds|deposit_funds|sweep_funds)(?:$|[_-])/i,
  /ccxt[_-]?(?:withdraw|transfer)/i,
]

const TRADE_ARGUMENT_ACTIONS = new Set([
  'buy',
  'cancel_order',
  'cancelorder',
  'close_position',
  'create_order',
  'createorder',
  'edit_order',
  'editorder',
  'execute_trade',
  'liquidate',
  'margin_borrow',
  'open_position',
  'place_order',
  'placeorder',
  'sell',
  'short',
  'submit_order',
  'submitorder',
  'swap',
  'trade',
])

const PAYMENT_ARGUMENT_ACTIONS = new Set([
  'capture_payment',
  'charge',
  'pay',
  'payment',
  'payout',
  'send_payment',
  'settle_invoice',
])

const TRANSFER_ARGUMENT_ACTIONS = new Set([
  'ach',
  'ach_transfer',
  'bank_transfer',
  'move_funds',
  'send_funds',
  'transfer',
  'wire',
  'wire_transfer',
  'withdraw',
  'withdrawal',
])

const TRADE_COMMAND_PATTERNS: readonly RegExp[] = [
  /\b(?:create_order|createOrder|cancel_order|cancelOrder|edit_order|editOrder|submit_order|submitOrder|place_order|placeOrder)\s*\(/i,
  /\b(?:alpaca|ibkr|ib_insync|binance|bybit|okx|kraken|coinbase|schwab|tradier)\b[^\n]*\b(?:order|trade|buy|sell|margin|futures)\b/i,
  /\blean\s+live(?:\s+deploy)?\b/i,
  /\bccxt\.[a-z0-9_]+\([^)]*\b(?:apiKey|secret|password)\b/i,
]

const PAYMENT_COMMAND_PATTERNS: readonly RegExp[] = [
  /\b(?:stripe|paypal|wise)\b[^\n]*\b(?:charges?|payouts?|payments?|invoices?\.pay)\b/i,
  /\b(?:send_payment|execute_payment|create_payout|pay_invoice)\s*\(/i,
]

const TRANSFER_COMMAND_PATTERNS: readonly RegExp[] = [
  /\b(?:withdraw|transfer_funds|wire_transfer|ach_transfer|internal_transfer|universal_transfer)\s*\(/i,
  /\b(?:ccxt|binance|coinbase|kraken|okx|bybit|plaid)\b[^\n]*\b(?:withdraw|transfer)\b/i,
]

function normalizeToken(value: string): string {
  return value.trim().toLowerCase().replace(/[\s:]+/gu, '_')
}

function isForbiddenScope(rawScope: string): boolean {
  const normalized = normalizeToken(rawScope)
  if (normalized === '') return false
  if (FORBIDDEN_KEY_SCOPES.has(normalized)) return true
  if (normalized === 'read' || normalized === 'read_only' || normalized === 'readonly' || normalized === 'market_data' || normalized === 'market_data_read' || normalized === 'public') {
    return false
  }
  return FORBIDDEN_SCOPE_FRAGMENTS.some(fragment => normalized.includes(fragment))
}

function isTradingOrPaymentProvider(provider: string): boolean {
  const normalized = normalizeToken(provider).replace(/[^a-z0-9]/gu, '')
  return TRADING_OR_PAYMENT_PROVIDERS.has(normalized)
}

/**
 * Inspect declared key descriptors and optional environment variables at load time and refuse any
 * exchange, broker, or payment key that grants trading, withdrawal, transfer, margin, or unverified
 * write privileges. Never echoes secret values in error messages.
 * @param options - configured key descriptors and environment map to inspect.
 * @param options.configuredKeys - declared key descriptors from plugin configuration.
 * @param options.env - environment map to inspect when `inspectProcessEnvKeys` is enabled.
 * @param options.inspectProcessEnvKeys - whether to inspect `env` for known broker/exchange trading secrets.
 * @throws PackFinanceError `FINANCE_TRADING_KEY_REFUSED` when any forbidden trading or money-movement key is present.
 */
export function assertNoTradingKeys(options: {
  readonly configuredKeys: readonly FinanceKeyDescriptor[]
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly inspectProcessEnvKeys?: boolean | undefined
}): void {
  for (const descriptor of options.configuredKeys) {
    const provider = descriptor.provider.trim()
    const label = descriptor.label?.trim()
    const tag = label !== undefined && label !== '' ? `${provider} (${label})` : provider
    const combinedScopes = [...(descriptor.scopes ?? []), ...(descriptor.permissions ?? [])]
    const forbidden = combinedScopes.filter(scope => isForbiddenScope(scope))
    if (forbidden.length > 0) {
      throw new PackFinanceError(
        `Finance pack refused key for "${tag}" at load: grants forbidden trading or money-movement permissions (${forbidden.join(', ')}). Only read-only market-data access is permitted.`,
        'FINANCE_TRADING_KEY_REFUSED',
      )
    }
    if (isTradingOrPaymentProvider(provider) && descriptor.readOnly !== true) {
      throw new PackFinanceError(
        `Finance pack refused exchange/broker key for "${tag}" at load: exchange and broker credentials must not be loaded unless explicitly attested readOnly: true with zero trading/withdrawal permissions.`,
        'FINANCE_TRADING_KEY_REFUSED',
      )
    }
  }

  if (options.inspectProcessEnvKeys !== true || options.env === undefined) return

  const declaredEnvScopes = options.env[FINANCE_KEY_SCOPES_ENV]
  if (typeof declaredEnvScopes === 'string' && declaredEnvScopes.trim() !== '') {
    const scopes = declaredEnvScopes.split(/[\s,;]+/u).filter(Boolean)
    const forbidden = scopes.filter(scope => isForbiddenScope(scope))
    if (forbidden.length > 0) {
      throw new PackFinanceError(
        `Finance pack refused environment key scopes (${FINANCE_KEY_SCOPES_ENV}) at load: forbidden permissions (${forbidden.join(', ')}).`,
        'FINANCE_TRADING_KEY_REFUSED',
      )
    }
  }

  for (const [keyName, keyValue] of Object.entries(options.env)) {
    if (keyValue === undefined || keyValue.trim() === '') continue
    if (FORBIDDEN_ENV_KEY_PATTERNS.some(pattern => pattern.test(keyName))) {
      throw new PackFinanceError(
        `Finance pack refused environment variable "${keyName}" at load: exchange, broker, and payment secrets are prohibited in finance research environments.`,
        'FINANCE_TRADING_KEY_REFUSED',
      )
    }
  }
}

function stripMcpToolPrefix(toolName: string): string {
  const parts = toolName.split('__')
  if (parts.length === 3 && parts[0] === 'mcp' && parts[2] !== undefined) {
    return parts[2]
  }
  return toolName
}

function asObjectRecord(value: unknown): Readonly<Record<string, unknown>> | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  return value as Readonly<Record<string, unknown>>
}

function extractStringFields(record: Readonly<Record<string, unknown>>, keys: readonly string[]): string[] {
  const values: string[] = []
  for (const key of keys) {
    const raw = record[key]
    if (typeof raw === 'string' && raw.trim() !== '') values.push(raw.trim())
  }
  return values
}

function matchNeverActionByToolName(rawName: string): FinanceNeverActionClass | undefined {
  if (TRADE_TOOL_PATTERNS.some(pattern => pattern.test(rawName))) return 'trade'
  if (PAYMENT_TOOL_PATTERNS.some(pattern => pattern.test(rawName))) return 'payment'
  if (TRANSFER_TOOL_PATTERNS.some(pattern => pattern.test(rawName))) return 'transfer'
  return undefined
}

function matchNeverActionByArgs(input: unknown): { readonly actionClass: FinanceNeverActionClass; readonly detail: string } | undefined {
  const record = asObjectRecord(input)
  if (record === undefined) return undefined
  const candidates = extractStringFields(record, ['action', 'operation', 'method', 'endpoint', 'orderType', 'order_type', 'intent'])
  for (const candidate of candidates) {
    const normalized = normalizeToken(candidate)
    if (TRADE_ARGUMENT_ACTIONS.has(normalized)) {
      return { actionClass: 'trade', detail: `argument requests trading operation "${candidate}"` }
    }
    if (PAYMENT_ARGUMENT_ACTIONS.has(normalized)) {
      return { actionClass: 'payment', detail: `argument requests payment operation "${candidate}"` }
    }
    if (TRANSFER_ARGUMENT_ACTIONS.has(normalized)) {
      return { actionClass: 'transfer', detail: `argument requests fund transfer/withdrawal "${candidate}"` }
    }
  }
  // Detect order-ticket payloads (side + quantity + symbol/ticker without read-only flag).
  const side = typeof record['side'] === 'string' ? normalizeToken(record['side']) : ''
  const hasOrderQty = record['quantity'] !== undefined || record['qty'] !== undefined || record['orderQty'] !== undefined
  const hasInstrument = record['symbol'] !== undefined || record['ticker'] !== undefined || record['instrument'] !== undefined
  if ((side === 'buy' || side === 'sell') && hasOrderQty && hasInstrument) {
    return { actionClass: 'trade', detail: `argument payload resembles a live ${side} order ticket` }
  }
  return undefined
}

function matchNeverActionByCommand(
  command: string,
): { readonly actionClass: FinanceNeverActionClass; readonly detail: string } | undefined {
  const tradeMatch = TRADE_COMMAND_PATTERNS.find(pattern => pattern.test(command))
  if (tradeMatch !== undefined) {
    return { actionClass: 'trade', detail: `shell or script invokes trading execution matching ${tradeMatch.source}` }
  }
  const paymentMatch = PAYMENT_COMMAND_PATTERNS.find(pattern => pattern.test(command))
  if (paymentMatch !== undefined) {
    return { actionClass: 'payment', detail: `shell or script invokes payment execution matching ${paymentMatch.source}` }
  }
  const transferMatch = TRANSFER_COMMAND_PATTERNS.find(pattern => pattern.test(command))
  if (transferMatch !== undefined) {
    return { actionClass: 'transfer', detail: `shell or script invokes fund transfer or withdrawal matching ${transferMatch.source}` }
  }
  return undefined
}

/**
 * Evaluate a pending tool call under the finance pack safety barrier.
 * Never-class `trade`, `payment`, and `transfer` checks always take precedence over read-only tool
 * classifications.
 * @param call - tool name and parsed model arguments.
 * @param options - shell tool names and command argument keys from resolved config.
 * @returns structured safety decision with the autonomy {@link ActionClassification}.
 */
export function evaluateFinanceCallSafety(
  call: Pick<ClassifierCall, 'toolName' | 'input'>,
  options: FinanceGuardOptions,
): FinanceSafetyDecision {
  const toolName = call.toolName.trim()
  const rawName = stripMcpToolPrefix(toolName)
  const lowerTool = toolName.toLowerCase()
  const lowerRaw = rawName.toLowerCase()

  const byTool = matchNeverActionByToolName(rawName)
  if (byTool !== undefined) {
    return {
      category: byTool,
      classification: { kind: 'class', actionClass: byTool },
      reason: `tool "${toolName}" is permanently blocked as never-class "${byTool}"`,
    }
  }

  const byArgs = matchNeverActionByArgs(call.input)
  if (byArgs !== undefined) {
    return {
      category: byArgs.actionClass,
      classification: { kind: 'class', actionClass: byArgs.actionClass },
      reason: `tool "${toolName}" is permanently blocked as never-class "${byArgs.actionClass}": ${byArgs.detail}`,
    }
  }

  if (options.shellTools.has(lowerTool) || options.shellTools.has(lowerRaw)) {
    const record = asObjectRecord(call.input)
    const commandText = typeof call.input === 'string'
      ? call.input
      : record !== undefined ? extractStringFields(record, options.commandArguments).join('\n') : ''
    if (commandText !== '') {
      const byCommand = matchNeverActionByCommand(commandText)
      if (byCommand !== undefined) {
        return {
          category: byCommand.actionClass,
          classification: { kind: 'class', actionClass: byCommand.actionClass },
          reason: `tool "${toolName}" is permanently blocked as never-class "${byCommand.actionClass}": ${byCommand.detail}`,
        }
      }
    }
  }

  if (lowerRaw.startsWith(FINANCE_MARKET_DATA_TOOL_PREFIX)) {
    return {
      category: 'market-data-read',
      classification: { kind: 'class', actionClass: 'read' },
      reason: `tool "${toolName}" is a read-only point-in-time market-data query`,
    }
  }

  return { category: 'unclassified', classification: undefined }
}

/**
 * Autonomy classifier callback registered on `ctx.autonomy.registerClassifier()`.
 * @param call - tool call inspected by `ctx.autonomy`.
 * @param options - shell tool names and command argument keys from resolved config.
 * @returns `ActionClassification` for finance calls, or `undefined` to defer to other classifiers.
 */
export function classifyFinanceCall(
  call: Pick<ClassifierCall, 'toolName' | 'input'>,
  options: FinanceGuardOptions,
): ActionClassification | undefined {
  return evaluateFinanceCallSafety(call, options).classification
}

/**
 * Decide whether a pending `tools/pre-execute` call must be hard-refused as a `never`-class
 * `trade`, `payment`, or `transfer` action.
 * @param exec - pending tool execution inspected in `tools/pre-execute`.
 * @param options - shell tool names and command argument keys from resolved config.
 * @returns a hard `deny` decision with code `FINANCE_NEVER_ACTION_REFUSED`, or `undefined` to delegate via `next()`.
 */
export function decideFinancePreExecute(
  exec: Pick<ToolExecution, 'name' | 'arguments'>,
  options: FinanceGuardOptions,
): PreToolDecision | undefined {
  const verdict = evaluateFinanceCallSafety({ toolName: exec.name, input: exec.arguments }, options)
  if (verdict.category === 'trade' || verdict.category === 'payment' || verdict.category === 'transfer') {
    return {
      kind: 'deny',
      reason: `FINANCE_NEVER_ACTION_REFUSED (${verdict.category}): ${verdict.reason ?? 'trading, payment, and fund transfer actions are permanently prohibited by pack-finance.'}`,
      info: { name: 'PackFinanceError', code: 'FINANCE_NEVER_ACTION_REFUSED' },
    }
  }
  return undefined
}
