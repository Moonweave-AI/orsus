/**
 * Unified read-only point-in-time {@link MarketDataService} implementation composing the five modular
 * market-data adapters (SEC EDGAR, FRED/ALFRED, AKShare/Baostock, credential-gateway Tushare/Polygon/Databento,
 * and CCXT public endpoints).
 * @module @moonweaveai/cantilune-experimental-pack-finance/market-data/service
 */

import type { Clock } from '@moonweaveai/cantilune-util-time'
import type { FinanceSpec } from '../config.ts'
import { queryCnHkDailyBars, queryCnHkFinancialReports } from './adapters/akshare-baostock.ts'
import { queryCcxtPublicOhlcv, queryCcxtPublicSnapshot, queryCcxtPublicTrades } from './adapters/ccxt-public.ts'
import { queryFredSeries } from './adapters/fred.ts'
import { queryGatewayDailyBars, queryGatewayFinancialReports } from './adapters/gateway-providers.ts'
import { querySecCompanyFilings, querySecSearchFilings, querySecXbrlFacts } from './adapters/sec-edgar.ts'
import { FinanceHttpClient, type SleepFn } from './http.ts'
import type {
  CcxtOhlcvRequest,
  CcxtOhlcvResult,
  CcxtSnapshotRequest,
  CcxtSnapshotResult,
  CcxtTradesRequest,
  CcxtTradesResult,
  CnHkBarsRequest,
  CnHkBarsResult,
  CnHkFinancialsRequest,
  CnHkFinancialsResult,
  FinanceTransport,
  FredSeriesRequest,
  FredSeriesResult,
  GatewayBarsRequest,
  GatewayBarsResult,
  GatewayFinancialsRequest,
  GatewayFinancialsResult,
  MarketDataService,
  SecCompanyFilingsRequest,
  SecCompanyFilingsResult,
  SecSearchRequest,
  SecSearchResult,
  SecXbrlFactsRequest,
  SecXbrlFactsResult,
} from './types.ts'

/** Constructor options for {@link MarketDataServiceImpl}. */
export interface MarketDataServiceOptions {
  /** Validated finance pack runtime specification. */
  readonly spec: FinanceSpec
  /** Optional HTTP transport override for keyless tests. */
  readonly transport?: FinanceTransport | undefined
  /** Optional clock override. */
  readonly clock?: Clock | undefined
  /** Optional sleep override for rate-limit and backoff tests. */
  readonly sleep?: SleepFn | undefined
}

/** Default implementation of {@link MarketDataService}. */
export class MarketDataServiceImpl implements MarketDataService {
  private readonly spec: FinanceSpec
  private readonly http: FinanceHttpClient

  /**
   * @param options - validated spec and optional transport, clock, and sleep overrides.
   */
  constructor(options: MarketDataServiceOptions) {
    this.spec = options.spec
    this.http = new FinanceHttpClient({
      spec: options.spec,
      transport: options.transport,
      clock: options.clock,
      sleep: options.sleep,
    })
  }

  secSearchFilings(request: SecSearchRequest): Promise<SecSearchResult> {
    return querySecSearchFilings(this.http, this.spec, request)
  }

  secCompanyFilings(request: SecCompanyFilingsRequest): Promise<SecCompanyFilingsResult> {
    return querySecCompanyFilings(this.http, this.spec, request)
  }

  secXbrlFacts(request: SecXbrlFactsRequest): Promise<SecXbrlFactsResult> {
    return querySecXbrlFacts(this.http, this.spec, request)
  }

  fredSeriesObservations(request: FredSeriesRequest): Promise<FredSeriesResult> {
    return queryFredSeries(this.http, this.spec, request)
  }

  cnHkDailyBars(request: CnHkBarsRequest): Promise<CnHkBarsResult> {
    return queryCnHkDailyBars(this.http, this.spec, request)
  }

  cnHkFinancialReports(request: CnHkFinancialsRequest): Promise<CnHkFinancialsResult> {
    return queryCnHkFinancialReports(this.http, this.spec, request)
  }

  gatewayDailyBars(request: GatewayBarsRequest): Promise<GatewayBarsResult> {
    return queryGatewayDailyBars(this.http, this.spec, request)
  }

  gatewayFinancialReports(request: GatewayFinancialsRequest): Promise<GatewayFinancialsResult> {
    return queryGatewayFinancialReports(this.http, this.spec, request)
  }

  ccxtPublicOhlcv(request: CcxtOhlcvRequest): Promise<CcxtOhlcvResult> {
    return queryCcxtPublicOhlcv(this.http, this.spec, request)
  }

  ccxtPublicTrades(request: CcxtTradesRequest): Promise<CcxtTradesResult> {
    return queryCcxtPublicTrades(this.http, this.spec, request)
  }

  ccxtPublicSnapshot(request: CcxtSnapshotRequest): Promise<CcxtSnapshotResult> {
    return queryCcxtPublicSnapshot(this.http, this.spec, request)
  }

  dispose(): Promise<void> {
    return this.http.dispose()
  }
}
