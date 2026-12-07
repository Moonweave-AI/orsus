/**
 * In-process read-only market-data tools backed by {@link MarketDataService}.
 * @module @moonweaveai/cantilune-experimental-pack-finance/tools
 */

import { defineTool, type ToolDefinition } from '@moonweaveai/cantilune-tools'
import type { MarketDataService } from './market-data/types.ts'

/** Registered tool name for China A-share and Hong Kong daily OHLCV bars. */
export const FINANCE_CN_HK_BARS_TOOL = 'finance_cn_hk_bars'

/** Registered tool name for China A-share and Hong Kong financial disclosures. */
export const FINANCE_CN_HK_FINANCIALS_TOOL = 'finance_cn_hk_financials'

/** Registered tool name for SEC EDGAR full-text filing search. */
export const FINANCE_SEC_SEARCH_TOOL = 'finance_sec_search'

/** Registered tool name for CCXT public ticker and orderbook snapshots. */
export const FINANCE_CCXT_SNAPSHOT_TOOL = 'finance_ccxt_snapshot'

/** All read-only model tool names registered by the finance pack. */
export const FINANCE_TOOL_NAMES = [
  FINANCE_CN_HK_BARS_TOOL,
  FINANCE_CN_HK_FINANCIALS_TOOL,
  FINANCE_SEC_SEARCH_TOOL,
  FINANCE_CCXT_SNAPSHOT_TOOL,
] as const

const JSON_OUTPUT = {
  schema: {
    type: 'object' as const,
    additionalProperties: false,
    properties: {
      json: { type: 'string' as const, required: true as const },
    },
  },
  render: (_args: Record<string, unknown>, value: { json: string }) => [{ type: 'text' as const, text: value.json }],
}

/**
 * Create the attested read-only market-data model tools backed by `ctx.financeMarketData`.
 * @param service - mounted read-only point-in-time market-data service.
 * @returns tool definitions ready for `ctx.tools.register()`.
 */
export function createFinanceTools(service: MarketDataService): readonly ToolDefinition[] {
  const cnHkBarsTool = defineTool({
    name: FINANCE_CN_HK_BARS_TOOL,
    description: 'Fetch read-only point-in-time China A-share or Hong Kong daily OHLCV bars via AKShare or Baostock.',
    parameters: {
      symbol: { type: 'string', required: true, description: 'Stock symbol such as 600519.SH, 000001.SZ, or 0700.HK.' },
      market: { type: 'string', required: true, enum: ['cn-a', 'hk'], description: 'Market segment (cn-a or hk).' },
      provider: { type: 'string', enum: ['akshare', 'baostock'], description: 'Optional provider backend.' },
      startDate: { type: 'string', description: 'Optional inclusive YYYY-MM-DD start date.' },
      endDate: { type: 'string', description: 'Optional inclusive YYYY-MM-DD end date.' },
      asOf: { type: 'string', description: 'Optional YYYY-MM-DD point-in-time cutoff.' },
      limit: { type: 'integer', description: 'Maximum bars to return.' },
    },
    output: JSON_OUTPUT,
    async execute(args, exec) {
      exec.signal.throwIfAborted()
      const result = await service.cnHkDailyBars({
        symbol: args.symbol,
        market: args.market,
        ...(args.provider === undefined ? {} : { provider: args.provider }),
        ...(args.startDate === undefined ? {} : { startDate: args.startDate }),
        ...(args.endDate === undefined ? {} : { endDate: args.endDate }),
        ...(args.asOf === undefined ? {} : { asOf: args.asOf }),
        ...(args.limit === undefined ? {} : { limit: args.limit }),
        signal: exec.signal,
      })
      return { json: JSON.stringify(result) }
    },
  })

  const cnHkFinancialsTool = defineTool({
    name: FINANCE_CN_HK_FINANCIALS_TOOL,
    description: 'Fetch read-only China A-share or Hong Kong financial disclosures filtered by announcement date.',
    parameters: {
      symbol: { type: 'string', required: true, description: 'Stock symbol such as 600519.SH or 0700.HK.' },
      market: { type: 'string', required: true, enum: ['cn-a', 'hk'], description: 'Market segment (cn-a or hk).' },
      provider: { type: 'string', enum: ['akshare', 'baostock'], description: 'Optional provider backend.' },
      asOf: { type: 'string', description: 'Optional YYYY-MM-DD point-in-time cutoff.' },
      limit: { type: 'integer', description: 'Maximum disclosures to return.' },
    },
    output: JSON_OUTPUT,
    async execute(args, exec) {
      exec.signal.throwIfAborted()
      const result = await service.cnHkFinancialReports({
        symbol: args.symbol,
        market: args.market,
        ...(args.provider === undefined ? {} : { provider: args.provider }),
        ...(args.asOf === undefined ? {} : { asOf: args.asOf }),
        ...(args.limit === undefined ? {} : { limit: args.limit }),
        signal: exec.signal,
      })
      return { json: JSON.stringify(result) }
    },
  })

  const secSearchTool = defineTool({
    name: FINANCE_SEC_SEARCH_TOOL,
    description: 'Search read-only SEC EDGAR public filings filtered by point-in-time filing date.',
    parameters: {
      query: { type: 'string', required: true, description: 'Full-text SEC EDGAR search query.' },
      forms: { type: 'array', items: { type: 'string' }, description: 'Optional SEC form types such as 10-K or 10-Q.' },
      cik: { type: 'string', description: 'Optional SEC CIK filter.' },
      asOf: { type: 'string', description: 'Optional YYYY-MM-DD point-in-time cutoff.' },
      limit: { type: 'integer', description: 'Maximum filings to return.' },
    },
    output: JSON_OUTPUT,
    async execute(args, exec) {
      exec.signal.throwIfAborted()
      const result = await service.secSearchFilings({
        query: args.query,
        ...(args.forms === undefined ? {} : { forms: args.forms }),
        ...(args.cik === undefined ? {} : { cik: args.cik }),
        ...(args.asOf === undefined ? {} : { asOf: args.asOf }),
        ...(args.limit === undefined ? {} : { limit: args.limit }),
        signal: exec.signal,
      })
      return { json: JSON.stringify(result) }
    },
  })

  const ccxtSnapshotTool = defineTool({
    name: FINANCE_CCXT_SNAPSHOT_TOOL,
    description: 'Fetch a read-only public cryptocurrency ticker or orderbook snapshot from CCXT without exchange credentials.',
    parameters: {
      exchange: { type: 'string', required: true, description: 'Public exchange identifier such as binance or coinbase.' },
      symbol: { type: 'string', required: true, description: 'Spot market pair such as BTC/USDT.' },
      operation: { type: 'string', required: true, enum: ['ticker', 'orderbook'], description: 'Public snapshot type.' },
      asOf: { type: 'string', description: 'Optional YYYY-MM-DD date (must match current UTC day for live snapshots).' },
    },
    output: JSON_OUTPUT,
    async execute(args, exec) {
      exec.signal.throwIfAborted()
      const result = await service.ccxtPublicSnapshot({
        exchange: args.exchange,
        symbol: args.symbol,
        operation: args.operation,
        ...(args.asOf === undefined ? {} : { asOf: args.asOf }),
        signal: exec.signal,
      })
      return { json: JSON.stringify(result) }
    },
  })

  return [cnHkBarsTool, cnHkFinancialsTool, secSearchTool, ccxtSnapshotTool]
}
