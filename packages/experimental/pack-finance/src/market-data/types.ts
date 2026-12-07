/**
 * Types for the read-only point-in-time market-data service, adapters, and evidence descriptors.
 * @module @moonweaveai/cantilune-experimental-pack-finance/market-data/types
 */

import type { ContentHash } from '@moonweaveai/cantilune-experimental-evidence'
import type { FinanceAdapterId, GatewayOnlyAdapterId } from '../config.ts'

/** HTTP request issued by {@link FinanceHttpClient}. */
export interface FinanceHttpRequest {
  /** Allowed read-only HTTP method (`GET`, or `POST` strictly for Tushare gateway query routing). */
  readonly method: 'GET' | 'POST'
  /** Fully resolved target URL. */
  readonly url: string
  /** HTTP request headers. */
  readonly headers: Readonly<Record<string, string>>
  /** Optional serialized JSON body used exclusively for Tushare read-only gateway queries. */
  readonly body?: string | undefined
  /** Combined abort and timeout signal. */
  readonly signal: AbortSignal
  /** Maximum accepted response body size in bytes. */
  readonly maxBytes: number
}

/** HTTP response returned by a {@link FinanceTransport}. */
export interface FinanceHttpResponse {
  /** HTTP status code. */
  readonly status: number
  /** Lowercased HTTP response headers. */
  readonly headers: Readonly<Record<string, string>>
  /** Raw response bytes. */
  readonly body: Uint8Array
}

/** Injectable transport abstraction for keyless testing of market-data adapters. */
export interface FinanceTransport {
  /**
   * Execute one read-only HTTP request.
   * @param request - normalized HTTP request.
   * @returns HTTP status, headers, and raw body bytes.
   */
  send(request: FinanceHttpRequest): Promise<FinanceHttpResponse>
}

/** Content-addressed evidence descriptor compatible with `ctx.evidence.addSource()`. */
export interface FinanceEvidenceSource {
  /** Evidence source kind (`url` or `dataset`). */
  readonly kind: 'url' | 'dataset'
  /** Credential-free canonical URL or identifier. */
  readonly locator: string
  /** SHA-256 hex digest of the canonical payload. */
  readonly contentHash: ContentHash
  /** Retrieval time in epoch milliseconds. */
  readonly retrievedAt: number
  /** Point-in-time `YYYY-MM-DD` watermark enforced on this query. */
  readonly asOf: string
  /** Market-data adapter that produced the record. */
  readonly adapter: FinanceAdapterId
  /** Human-readable title for citation and audit logs. */
  readonly title: string
}

/** Point-in-time filtering statistics returned alongside every market-data response. */
export interface PointInTimeAudit {
  /** Validated `YYYY-MM-DD` point-in-time cutoff enforced on this response. */
  readonly asOf: string
  /** Number of upstream rows dropped because their filing/observation date exceeded `asOf`. */
  readonly droppedPostCutoffCount: number
  /** Number of upstream rows dropped because they lacked a verifiable availability timestamp. */
  readonly droppedUndatedCount: number
}

/** Query parameters for SEC EDGAR full-text filing search. */
export interface SecSearchRequest {
  /** Search query terms. */
  readonly query: string
  /** Optional comma-separated or list of SEC form types (for example `['10-K', '10-Q']`). */
  readonly forms?: readonly string[] | undefined
  /** Optional 10-digit or unpadded CIK filter. */
  readonly cik?: string | undefined
  /** Optional inclusive `YYYY-MM-DD` start filing date. */
  readonly startDate?: string | undefined
  /** Optional inclusive `YYYY-MM-DD` end filing date (must be `<= asOf`). */
  readonly endDate?: string | undefined
  /** Point-in-time `YYYY-MM-DD` cutoff. */
  readonly asOf?: string | undefined
  /** Maximum hits to return. */
  readonly limit?: number | undefined
  /** Cancellation signal. */
  readonly signal?: AbortSignal | undefined
}

/** One SEC EDGAR full-text search hit guaranteed to be filed on or before `asOf`. */
export interface SecFilingHit {
  /** SEC accession number. */
  readonly accessionNumber: string
  /** SEC form type (for example `10-K`, `10-Q`, `8-K`). */
  readonly form: string
  /** Public filing date (`YYYY-MM-DD`), guaranteed `<= asOf`. */
  readonly filingDate: string
  /** Optional fiscal period report date (`YYYY-MM-DD`). */
  readonly reportDate?: string | undefined
  /** Padded 10-digit CIK when reported. */
  readonly cik?: string | undefined
  /** Entity display name. */
  readonly entityName?: string | undefined
  /** Optional filing description or snippet. */
  readonly description?: string | undefined
}

/** Response returned by SEC EDGAR full-text search. */
export interface SecSearchResult {
  /** Adapter identifier. */
  readonly adapter: 'sec-edgar'
  /** Matched filings filed on or before `asOf`. */
  readonly filings: readonly SecFilingHit[]
  /** Point-in-time audit counts. */
  readonly pit: PointInTimeAudit
  /** Evidence descriptor for `ctx.evidence`. */
  readonly evidence: FinanceEvidenceSource
}

/** Query parameters for SEC EDGAR company submissions/filings lookup. */
export interface SecCompanyFilingsRequest {
  /** SEC CIK (numeric string, padded automatically to 10 digits). */
  readonly cik: string
  /** Optional form filter (for example `['10-K', '10-Q', '8-K']`). */
  readonly forms?: readonly string[] | undefined
  /** Point-in-time `YYYY-MM-DD` cutoff. */
  readonly asOf?: string | undefined
  /** Maximum filings to return. */
  readonly limit?: number | undefined
  /** Cancellation signal. */
  readonly signal?: AbortSignal | undefined
}

/** Response returned by SEC EDGAR company submissions lookup. */
export interface SecCompanyFilingsResult {
  /** Adapter identifier. */
  readonly adapter: 'sec-edgar'
  /** 10-digit zero-padded CIK. */
  readonly cik: string
  /** Company name reported by SEC EDGAR. */
  readonly entityName: string
  /** Filings filed on or before `asOf`. */
  readonly filings: readonly SecFilingHit[]
  /** Point-in-time audit counts. */
  readonly pit: PointInTimeAudit
  /** Evidence descriptor for `ctx.evidence`. */
  readonly evidence: FinanceEvidenceSource
}

/** Query parameters for SEC EDGAR XBRL companyfacts lookup. */
export interface SecXbrlFactsRequest {
  /** SEC CIK (numeric string, padded automatically to 10 digits). */
  readonly cik: string
  /** XBRL taxonomy namespace (defaults to `us-gaap`). */
  readonly taxonomy?: string | undefined
  /** XBRL concept tag (for example `Revenues`, `NetIncomeLoss`, `EarningsPerShareDiluted`). */
  readonly concept: string
  /** Optional unit filter (for example `USD` or `USD/shares`). */
  readonly unit?: string | undefined
  /** Point-in-time `YYYY-MM-DD` cutoff enforced on each fact's `filed` date. */
  readonly asOf?: string | undefined
  /** Maximum facts to return. */
  readonly limit?: number | undefined
  /** Cancellation signal. */
  readonly signal?: AbortSignal | undefined
}

/** One XBRL fact point-in-time filtered by its public `filed` date. */
export interface SecXbrlFact {
  /** XBRL taxonomy namespace. */
  readonly taxonomy: string
  /** XBRL concept name. */
  readonly concept: string
  /** Unit of measurement. */
  readonly unit: string
  /** Reported numeric value. */
  readonly value: number
  /** Public SEC filing date (`YYYY-MM-DD`), guaranteed `<= asOf`. */
  readonly filedDate: string
  /** Fiscal period end date (`YYYY-MM-DD`). */
  readonly periodEnd?: string | undefined
  /** Fiscal period start date (`YYYY-MM-DD`). */
  readonly periodStart?: string | undefined
  /** Fiscal year reported by the filer. */
  readonly fiscalYear?: number | undefined
  /** Fiscal period tag (`FY`, `Q1`, `Q2`, `Q3`, `Q4`). */
  readonly fiscalPeriod?: string | undefined
  /** SEC form type (`10-K`, `10-Q`). */
  readonly form?: string | undefined
  /** SEC accession number. */
  readonly accessionNumber?: string | undefined
}

/** Response returned by SEC EDGAR XBRL companyfacts lookup. */
export interface SecXbrlFactsResult {
  /** Adapter identifier. */
  readonly adapter: 'sec-edgar'
  /** 10-digit zero-padded CIK. */
  readonly cik: string
  /** Company name reported by SEC EDGAR. */
  readonly entityName: string
  /** XBRL facts filed on or before `asOf`. */
  readonly facts: readonly SecXbrlFact[]
  /** Point-in-time audit counts. */
  readonly pit: PointInTimeAudit
  /** Evidence descriptor for `ctx.evidence`. */
  readonly evidence: FinanceEvidenceSource
}

/** Query parameters for FRED / ALFRED macroeconomic series observations. */
export interface FredSeriesRequest {
  /** FRED series identifier (for example `CPIAUCSL`, `DGS10`, `GDP`). */
  readonly seriesId: string
  /** Optional inclusive `YYYY-MM-DD` observation start date. */
  readonly startDate?: string | undefined
  /** Optional inclusive `YYYY-MM-DD` observation end date (must be `<= asOf`). */
  readonly endDate?: string | undefined
  /** Point-in-time `YYYY-MM-DD` cutoff enforced on both `realtime_start` and observation `date`. */
  readonly asOf?: string | undefined
  /** Maximum observations to return. */
  readonly limit?: number | undefined
  /** Cancellation signal. */
  readonly signal?: AbortSignal | undefined
}

/** One FRED macroeconomic observation with ALFRED vintage timestamp. */
export interface FredObservation {
  /** Observation period date (`YYYY-MM-DD`), guaranteed `<= asOf`. */
  readonly date: string
  /** Numeric observation value. */
  readonly value: number
  /** ALFRED vintage release date (`YYYY-MM-DD`), guaranteed `<= asOf`. */
  readonly realtimeStart: string
  /** Optional ALFRED vintage end date (`YYYY-MM-DD`). */
  readonly realtimeEnd?: string | undefined
}

/** Response returned by FRED macroeconomic series lookup. */
export interface FredSeriesResult {
  /** Adapter identifier. */
  readonly adapter: 'fred'
  /** FRED series id. */
  readonly seriesId: string
  /** Vintage-consistent observations available on or before `asOf`. */
  readonly observations: readonly FredObservation[]
  /** Point-in-time audit counts. */
  readonly pit: PointInTimeAudit
  /** Evidence descriptor for `ctx.evidence`. */
  readonly evidence: FinanceEvidenceSource
}

/** Supported Chinese and Hong Kong equity markets for AKShare / Baostock. */
export type CnHkMarket = 'cn-a' | 'hk'

/** Supported local provider engines behind the AKShare / Baostock adapter. */
export type CnHkProvider = 'akshare' | 'baostock'

/** Query parameters for China A-share or Hong Kong OHLCV bars. */
export interface CnHkBarsRequest {
  /** Stock symbol (for example `600519.SH`, `000001.SZ`, `0700.HK`). */
  readonly symbol: string
  /** Market segment (`cn-a` for China A-shares, `hk` for Hong Kong equities). */
  readonly market: CnHkMarket
  /** Optional backend selector (`akshare` or `baostock`). */
  readonly provider?: CnHkProvider | undefined
  /** Price adjustment mode (`none`, `qfq`, `hfq`). */
  readonly adjust?: 'none' | 'qfq' | 'hfq' | undefined
  /** Optional inclusive `YYYY-MM-DD` start date. */
  readonly startDate?: string | undefined
  /** Optional inclusive `YYYY-MM-DD` end date (must be `<= asOf`). */
  readonly endDate?: string | undefined
  /** Point-in-time `YYYY-MM-DD` cutoff. */
  readonly asOf?: string | undefined
  /** Maximum bars to return. */
  readonly limit?: number | undefined
  /** Cancellation signal. */
  readonly signal?: AbortSignal | undefined
}

/** One China A-share or Hong Kong equity OHLCV bar. */
export interface CnHkBar {
  /** Security symbol. */
  readonly symbol: string
  /** Market segment. */
  readonly market: CnHkMarket
  /** Trading date (`YYYY-MM-DD`), guaranteed `<= asOf`. */
  readonly tradeDate: string
  /** Opening price. */
  readonly open: number
  /** Session high price. */
  readonly high: number
  /** Session low price. */
  readonly low: number
  /** Closing price. */
  readonly close: number
  /** Trading volume. */
  readonly volume: number
  /** Optional turnover amount. */
  readonly amount?: number | undefined
}

/** Response returned by AKShare / Baostock daily bar lookup. */
export interface CnHkBarsResult {
  /** Adapter identifier. */
  readonly adapter: 'akshare-baostock'
  /** Provider backend queried. */
  readonly provider: CnHkProvider
  /** Security symbol. */
  readonly symbol: string
  /** Market segment. */
  readonly market: CnHkMarket
  /** Bars with `tradeDate <= asOf`. */
  readonly bars: readonly CnHkBar[]
  /** Point-in-time audit counts. */
  readonly pit: PointInTimeAudit
  /** Evidence descriptor for `ctx.evidence`. */
  readonly evidence: FinanceEvidenceSource
}

/** Query parameters for China A-share or Hong Kong financial disclosure records. */
export interface CnHkFinancialsRequest {
  /** Security symbol. */
  readonly symbol: string
  /** Market segment (`cn-a` or `hk`). */
  readonly market: CnHkMarket
  /** Optional provider backend (`akshare` or `baostock`). */
  readonly provider?: CnHkProvider | undefined
  /** Point-in-time `YYYY-MM-DD` cutoff enforced on public announcement date (`announceDate`). */
  readonly asOf?: string | undefined
  /** Maximum disclosures to return. */
  readonly limit?: number | undefined
  /** Cancellation signal. */
  readonly signal?: AbortSignal | undefined
}

/** One China A-share or Hong Kong financial disclosure filtered by public announcement date. */
export interface CnHkFinancialRecord {
  /** Security symbol. */
  readonly symbol: string
  /** Market segment. */
  readonly market: CnHkMarket
  /** Public disclosure announcement date (`YYYY-MM-DD`), guaranteed `<= asOf`. */
  readonly announceDate: string
  /** Fiscal reporting period end date (`YYYY-MM-DD`). */
  readonly reportPeriod: string
  /** Financial metric name. */
  readonly metric: string
  /** Reported numeric value. */
  readonly value: number
  /** Reporting currency (`CNY` or `HKD`). */
  readonly currency: string
}

/** Response returned by AKShare / Baostock financial disclosure lookup. */
export interface CnHkFinancialsResult {
  /** Adapter identifier. */
  readonly adapter: 'akshare-baostock'
  /** Provider backend queried. */
  readonly provider: CnHkProvider
  /** Security symbol. */
  readonly symbol: string
  /** Market segment. */
  readonly market: CnHkMarket
  /** Disclosures announced on or before `asOf`. */
  readonly records: readonly CnHkFinancialRecord[]
  /** Point-in-time audit counts. */
  readonly pit: PointInTimeAudit
  /** Evidence descriptor for `ctx.evidence`. */
  readonly evidence: FinanceEvidenceSource
}

/** Query parameters for optional paid market-data providers routed strictly through the credential gateway. */
export interface GatewayBarsRequest {
  /** Paid data provider (`tushare`, `polygon`, or `databento`). */
  readonly provider: GatewayOnlyAdapterId
  /** Instrument ticker or code. */
  readonly symbol: string
  /** Optional Databento dataset identifier (for example `XNAS.ITCH`). */
  readonly dataset?: string | undefined
  /** Optional inclusive `YYYY-MM-DD` start date. */
  readonly startDate?: string | undefined
  /** Optional inclusive `YYYY-MM-DD` end date (must be `<= asOf`). */
  readonly endDate?: string | undefined
  /** Point-in-time `YYYY-MM-DD` cutoff. */
  readonly asOf?: string | undefined
  /** Maximum bars to return. */
  readonly limit?: number | undefined
  /** Explicit safeguard: any raw API key passed by a caller is refused; credentials belong only in the Host gateway. */
  readonly apiKey?: string | undefined
  /** Cancellation signal. */
  readonly signal?: AbortSignal | undefined
}

/** One OHLCV bar returned via a gateway-routed paid provider. */
export interface GatewayBar {
  /** Security ticker or code. */
  readonly symbol: string
  /** Bar trading date (`YYYY-MM-DD`), guaranteed `<= asOf`. */
  readonly tradeDate: string
  /** Opening price. */
  readonly open: number
  /** High price. */
  readonly high: number
  /** Low price. */
  readonly low: number
  /** Closing price. */
  readonly close: number
  /** Traded volume. */
  readonly volume: number
}

/** Response returned by gateway-routed paid provider bars lookup. */
export interface GatewayBarsResult {
  /** Paid adapter identifier. */
  readonly adapter: GatewayOnlyAdapterId
  /** Security ticker or code. */
  readonly symbol: string
  /** Bars with `tradeDate <= asOf`. */
  readonly bars: readonly GatewayBar[]
  /** Point-in-time audit counts. */
  readonly pit: PointInTimeAudit
  /** Evidence descriptor for `ctx.evidence`. */
  readonly evidence: FinanceEvidenceSource
}

/** Query parameters for gateway-routed financial disclosures (`tushare`, `polygon`, `databento`). */
export interface GatewayFinancialsRequest {
  /** Paid data provider (`tushare`, `polygon`, or `databento`). */
  readonly provider: GatewayOnlyAdapterId
  /** Security ticker or code. */
  readonly symbol: string
  /** Point-in-time `YYYY-MM-DD` cutoff enforced on public announcement/filing date. */
  readonly asOf?: string | undefined
  /** Maximum records to return. */
  readonly limit?: number | undefined
  /** Explicit safeguard: any raw API key passed by a caller is refused. */
  readonly apiKey?: string | undefined
  /** Cancellation signal. */
  readonly signal?: AbortSignal | undefined
}

/** One gateway-routed financial disclosure record guaranteed to be announced on or before `asOf`. */
export interface GatewayFinancialRecord {
  /** Security ticker or code. */
  readonly symbol: string
  /** Public announcement or filing date (`YYYY-MM-DD`), guaranteed `<= asOf`. */
  readonly announceDate: string
  /** Fiscal reporting period end date (`YYYY-MM-DD`). */
  readonly reportPeriod: string
  /** Financial metric name. */
  readonly metric: string
  /** Numeric value. */
  readonly value: number
  /** Optional reporting currency. */
  readonly currency?: string | undefined
}

/** Response returned by gateway-routed financial disclosure lookup. */
export interface GatewayFinancialsResult {
  /** Paid adapter identifier. */
  readonly adapter: GatewayOnlyAdapterId
  /** Security ticker or code. */
  readonly symbol: string
  /** Disclosures announced on or before `asOf`. */
  readonly records: readonly GatewayFinancialRecord[]
  /** Point-in-time audit counts. */
  readonly pit: PointInTimeAudit
  /** Evidence descriptor for `ctx.evidence`. */
  readonly evidence: FinanceEvidenceSource
}

/** Allowed CCXT public market-data operations (private/order/account endpoints are permanently refused). */
export type CcxtPublicOperation = 'ohlcv' | 'trades' | 'markets' | 'ticker' | 'orderbook'

/** Query parameters for CCXT public OHLCV candles. */
export interface CcxtOhlcvRequest {
  /** Public exchange identifier (for example `binance`, `coinbase`, `kraken`). */
  readonly exchange: string
  /** Spot market pair (for example `BTC/USDT`). */
  readonly symbol: string
  /** Candle timeframe (for example `1d`, `1h`, `15m`). */
  readonly timeframe?: string | undefined
  /** Optional inclusive `YYYY-MM-DD` start date. */
  readonly startDate?: string | undefined
  /** Optional inclusive `YYYY-MM-DD` end date (must be `<= asOf`). */
  readonly endDate?: string | undefined
  /** Point-in-time `YYYY-MM-DD` cutoff. */
  readonly asOf?: string | undefined
  /** Maximum candles to return. */
  readonly limit?: number | undefined
  /** Explicit safeguard: CCXT public adapter refuses any caller-supplied exchange credential fields. */
  readonly apiKey?: string | undefined
  /** Explicit safeguard: CCXT public adapter refuses any caller-supplied exchange secret fields. */
  readonly secret?: string | undefined
  /** Cancellation signal. */
  readonly signal?: AbortSignal | undefined
}

/** One public cryptocurrency OHLCV candle filtered to `<= asOf`. */
export interface CcxtCandle {
  /** Candle open timestamp in UTC epoch milliseconds. */
  readonly timestamp: number
  /** UTC calendar day (`YYYY-MM-DD`), guaranteed `<= asOf`. */
  readonly date: string
  /** Open price. */
  readonly open: number
  /** High price. */
  readonly high: number
  /** Low price. */
  readonly low: number
  /** Close price. */
  readonly close: number
  /** Base asset volume. */
  readonly volume: number
}

/** Response returned by CCXT public OHLCV lookup. */
export interface CcxtOhlcvResult {
  /** Adapter identifier. */
  readonly adapter: 'ccxt-public'
  /** Exchange name. */
  readonly exchange: string
  /** Spot market pair. */
  readonly symbol: string
  /** Candle timeframe. */
  readonly timeframe: string
  /** Public candles observed on or before `asOf`. */
  readonly candles: readonly CcxtCandle[]
  /** Point-in-time audit counts. */
  readonly pit: PointInTimeAudit
  /** Evidence descriptor for `ctx.evidence`. */
  readonly evidence: FinanceEvidenceSource
}

/** Query parameters for CCXT public trade prints. */
export interface CcxtTradesRequest {
  /** Public exchange identifier. */
  readonly exchange: string
  /** Spot market pair. */
  readonly symbol: string
  /** Point-in-time `YYYY-MM-DD` cutoff. */
  readonly asOf?: string | undefined
  /** Maximum trades to return. */
  readonly limit?: number | undefined
  /** Optional explicit endpoint override tested against the public-only allowlist. */
  readonly endpoint?: string | undefined
  /** Explicit safeguard: refuses exchange credentials. */
  readonly apiKey?: string | undefined
  /** Explicit safeguard: refuses exchange secrets. */
  readonly secret?: string | undefined
  /** Cancellation signal. */
  readonly signal?: AbortSignal | undefined
}

/** One public trade print observed on or before `asOf`. */
export interface CcxtPublicTrade {
  /** Trade id string. */
  readonly id: string
  /** Trade execution timestamp in UTC epoch milliseconds. */
  readonly timestamp: number
  /** UTC calendar day (`YYYY-MM-DD`), guaranteed `<= asOf`. */
  readonly date: string
  /** Execution price. */
  readonly price: number
  /** Executed base quantity. */
  readonly amount: number
  /** Optional public taker side (`buy` or `sell`). */
  readonly side?: 'buy' | 'sell' | undefined
}

/** Response returned by CCXT public trades lookup. */
export interface CcxtTradesResult {
  /** Adapter identifier. */
  readonly adapter: 'ccxt-public'
  /** Exchange name. */
  readonly exchange: string
  /** Spot market pair. */
  readonly symbol: string
  /** Public trade prints observed on or before `asOf`. */
  readonly trades: readonly CcxtPublicTrade[]
  /** Point-in-time audit counts. */
  readonly pit: PointInTimeAudit
  /** Evidence descriptor for `ctx.evidence`. */
  readonly evidence: FinanceEvidenceSource
}

/** Query parameters for CCXT public live snapshot endpoints (refused for historical `asOf`). */
export interface CcxtSnapshotRequest {
  /** Public exchange identifier. */
  readonly exchange: string
  /** Spot market pair. */
  readonly symbol: string
  /** Requested public snapshot operation (`ticker` or `orderbook`). */
  readonly operation: 'ticker' | 'orderbook'
  /** Point-in-time `YYYY-MM-DD` cutoff; historical cutoffs fail loudly with `FINANCE_AS_OF_UNSUPPORTED`. */
  readonly asOf?: string | undefined
  /** Explicit safeguard: refuses exchange credentials. */
  readonly apiKey?: string | undefined
  /** Explicit safeguard: refuses exchange secrets. */
  readonly secret?: string | undefined
  /** Cancellation signal. */
  readonly signal?: AbortSignal | undefined
}

/** Live public snapshot returned only when `asOf` equals the current UTC day. */
export interface CcxtSnapshotResult {
  /** Adapter identifier. */
  readonly adapter: 'ccxt-public'
  /** Exchange name. */
  readonly exchange: string
  /** Spot market pair. */
  readonly symbol: string
  /** Snapshot kind. */
  readonly operation: 'ticker' | 'orderbook'
  /** Snapshot timestamp in epoch milliseconds. */
  readonly timestamp: number
  /** Snapshot calendar day (`YYYY-MM-DD`). */
  readonly date: string
  /** Public snapshot payload. */
  readonly payload: Readonly<Record<string, unknown>>
  /** Point-in-time audit counts. */
  readonly pit: PointInTimeAudit
  /** Evidence descriptor for `ctx.evidence`. */
  readonly evidence: FinanceEvidenceSource
}

/** Unified read-only point-in-time market-data service mounted on `ctx.financeMarketData`. */
export interface MarketDataService {
  /**
   * Search SEC EDGAR full-text filings filed on or before `asOf`.
   * @param request - search query, optional form/CIK/date bounds, and `asOf`.
   * @returns point-in-time filtered SEC filing hits and evidence descriptor.
   */
  secSearchFilings(request: SecSearchRequest): Promise<SecSearchResult>
  /**
   * List SEC EDGAR company submissions filed on or before `asOf`.
   * @param request - CIK, optional form filter, and `asOf`.
   * @returns point-in-time filtered filings and evidence descriptor.
   */
  secCompanyFilings(request: SecCompanyFilingsRequest): Promise<SecCompanyFilingsResult>
  /**
   * Fetch SEC EDGAR XBRL companyfacts filtered strictly by each fact's `filed` date `<= asOf`.
   * @param request - CIK, XBRL concept, optional taxonomy/unit, and `asOf`.
   * @returns point-in-time XBRL facts and evidence descriptor.
   */
  secXbrlFacts(request: SecXbrlFactsRequest): Promise<SecXbrlFactsResult>
  /**
   * Fetch FRED / ALFRED macroeconomic series observations available on or before `asOf`.
   * @param request - series id, optional date bounds, and `asOf`.
   * @returns vintage-consistent macroeconomic observations and evidence descriptor.
   */
  fredSeriesObservations(request: FredSeriesRequest): Promise<FredSeriesResult>
  /**
   * Fetch China A-share or Hong Kong daily OHLCV bars via AKShare or Baostock on or before `asOf`.
   * @param request - symbol, market (`cn-a` or `hk`), optional provider/dates, and `asOf`.
   * @returns point-in-time daily bars and evidence descriptor.
   */
  cnHkDailyBars(request: CnHkBarsRequest): Promise<CnHkBarsResult>
  /**
   * Fetch China A-share or Hong Kong financial disclosures filtered by `announceDate <= asOf`.
   * @param request - symbol, market (`cn-a` or `hk`), optional provider, and `asOf`.
   * @returns point-in-time financial disclosures and evidence descriptor.
   */
  cnHkFinancialReports(request: CnHkFinancialsRequest): Promise<CnHkFinancialsResult>
  /**
   * Fetch historical OHLCV bars from optional paid providers (`tushare`, `polygon`, `databento`)
   * routed strictly through the Host credential gateway.
   * @param request - paid provider id, symbol, date bounds, and `asOf`.
   * @returns point-in-time bars and evidence descriptor.
   */
  gatewayDailyBars(request: GatewayBarsRequest): Promise<GatewayBarsResult>
  /**
   * Fetch financial disclosures from optional paid providers (`tushare`, `polygon`, `databento`)
   * routed strictly through the Host credential gateway and filtered by `announceDate <= asOf`.
   * @param request - paid provider id, symbol, and `asOf`.
   * @returns point-in-time disclosures and evidence descriptor.
   */
  gatewayFinancialReports(request: GatewayFinancialsRequest): Promise<GatewayFinancialsResult>
  /**
   * Fetch public cryptocurrency OHLCV candles from CCXT public endpoints with zero authentication.
   * @param request - exchange, symbol, timeframe, date bounds, and `asOf`.
   * @returns point-in-time candles and evidence descriptor.
   */
  ccxtPublicOhlcv(request: CcxtOhlcvRequest): Promise<CcxtOhlcvResult>
  /**
   * Fetch public cryptocurrency trades from CCXT public endpoints with zero authentication.
   * @param request - exchange, symbol, optional limit, and `asOf`.
   * @returns point-in-time public trade prints and evidence descriptor.
   */
  ccxtPublicTrades(request: CcxtTradesRequest): Promise<CcxtTradesResult>
  /**
   * Fetch a public live cryptocurrency ticker or orderbook snapshot; refuses historical `asOf` cutoffs
   * loudly with `FINANCE_AS_OF_UNSUPPORTED` because live snapshots cannot be reconstructed point-in-time.
   * @param request - exchange, symbol, operation (`ticker` or `orderbook`), and `asOf`.
   * @returns live snapshot when `asOf` matches the current UTC day.
   */
  ccxtPublicSnapshot(request: CcxtSnapshotRequest): Promise<CcxtSnapshotResult>
  /**
   * Dispose the underlying HTTP client, aborting any in-flight market-data requests.
   * @returns resolution once active request queues settle.
   */
  dispose(): Promise<void>
}
