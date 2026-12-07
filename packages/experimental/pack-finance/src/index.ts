/**
 * Finance domain pack (Flagship Pack #2): mounts `ctx.financeMarketData` (read-only point-in-time
 * SEC EDGAR, FRED/ALFRED, AKShare/Baostock, credential-gateway Tushare/Polygon/Databento, and CCXT
 * public market data), refuses trading/money-movement exchange or broker keys at load before any
 * service registers, enforces `never`-class `trade`/`payment`/`transfer` refusals on both
 * `ctx.autonomy` and `tools/pre-execute`, registers the `finance-backtest` validity verifier on
 * `ctx.verifiers`, loads four bundled finance Agent Skills on `ctx.skills`, and exports research-only
 * role and duty templates.
 * @module @moonweaveai/cantilune-experimental-pack-finance
 */

import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/cantilune-experimental-autonomy'
import type {} from '@moonweaveai/cantilune-experimental-verify'
import type {} from '@moonweaveai/cantilune-skill'
import type {} from '@moonweaveai/cantilune-tools'
import type { Clock } from '@moonweaveai/cantilune-util-time'
import {
  checkBacktestValidity,
  createFinanceBacktestVerifier,
  FINANCE_BACKTEST_VERIFIER_ID,
  toDataVerifierArtifact,
  type BacktestValidityReport,
  type FinanceBacktestArtifact,
} from './backtest/validity.ts'
import { Config, resolveFinanceConfig, type ConfigInput, type FinanceSpec } from './config.ts'
import type { SleepFn } from './market-data/http.ts'
import { MarketDataServiceImpl } from './market-data/service.ts'
import type { FinanceTransport, MarketDataService } from './market-data/types.ts'
import {
  classifyFinanceCall,
  decideFinancePreExecute,
  evaluateFinanceCallSafety,
  type FinanceSafetyDecision,
} from './safety/guard.ts'
import { loadFinanceSkills } from './skills.ts'
import { createFinanceTools } from './tools.ts'
import {
  FINANCE_DUTY_TEMPLATES,
  FINANCE_ROLE_TEMPLATES,
  type FinanceDutyTemplate,
  type FinanceRoleTemplate,
} from './templates.ts'

export * from './backtest/validity.ts'
export * from './config.ts'
export * from './errors.ts'
export * from './market-data/adapters/akshare-baostock.ts'
export * from './market-data/adapters/ccxt-public.ts'
export * from './market-data/adapters/fred.ts'
export * from './market-data/adapters/gateway-providers.ts'
export * from './market-data/adapters/sec-edgar.ts'
export * from './market-data/http.ts'
export * from './market-data/pit.ts'
export * from './market-data/service.ts'
export * from './market-data/types.ts'
export * from './safety/guard.ts'
export * from './skills.ts'
export * from './templates.ts'
export * from './tools.ts'

/** High-level finance pack service mounted on `ctx.financePack`. */
export interface FinancePackService {
  /** Validated deployment specification. */
  readonly spec: FinanceSpec
  /** Read-only point-in-time market-data service. */
  readonly marketData: MarketDataService
  /** Research-only role templates shipped by the finance pack. */
  readonly roleTemplates: readonly FinanceRoleTemplate[]
  /** Research-only standing duty templates shipped by the finance pack. */
  readonly dutyTemplates: readonly FinanceDutyTemplate[]
  /**
   * Audit a backtest artifact for lookahead, cutoff, survivorship, and cost accounting defects.
   * @param artifact - validated backtest artifact.
   * @returns structured validity report.
   */
  checkBacktest(artifact: FinanceBacktestArtifact): BacktestValidityReport
  /**
   * Evaluate whether a tool call targets never-class `trade`/`payment`/`transfer` or read-only market data.
   * @param toolName - registered tool name.
   * @param input - parsed model arguments.
   * @returns structured safety decision.
   */
  classifyCall(toolName: string, input: unknown): FinanceSafetyDecision
}

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Unified read-only point-in-time market-data service. */
    financeMarketData: MarketDataService
    /** Finance pack service combining market data, backtest validity audits, safety classification, and templates. */
    financePack: FinancePackService
  }
}

/** Pack name, the part of the package name after `pack-`. */
export const packName = 'finance'

/** Cordis plugin name. */
export const name = 'pack-finance'

/** Required Cordis services; optional integrations (`autonomy`, `verifiers`, `skills`, `tools`) attach dynamically. */
export const inject: string[] = []

/** Same-process overrides accepted by {@link createFinancePackPlugin}. */
export interface FinancePackPluginOptions {
  /** HTTP transport override for keyless testing. */
  readonly transport?: FinanceTransport | undefined
  /** Clock override. */
  readonly clock?: Clock | undefined
  /** Sleep override. */
  readonly sleep?: SleepFn | undefined
  /** Environment map inspected for prohibited exchange/broker keys at load. */
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  /** Override directory URL for loading bundled `skills/<name>/SKILL.md` files. */
  readonly skillsRoot?: URL | undefined
}

/** Cordis plugin object returned by {@link createFinancePackPlugin}. */
export interface FinancePackPlugin {
  /** Cordis plugin name. */
  readonly name: typeof name
  /** Required Cordis services. */
  readonly inject: typeof inject
  /** Validated configuration schema. */
  readonly Config: typeof Config
  /**
   * Validate configuration (refusing trading keys before anything registers) and mount finance services and guards.
   * @param ctx - Host Cordis context.
   * @param config - validated plugin configuration.
   */
  apply(ctx: Context, config: ConfigInput): void
}

/**
 * Build a finance pack Cordis plugin over explicit same-process dependencies for deterministic testing.
 * @param options - optional transport, clock, sleep, env, and skillsRoot overrides.
 * @returns Cordis plugin object.
 */
export function createFinancePackPlugin(options: FinancePackPluginOptions): FinancePackPlugin {
  return {
    name,
    inject,
    Config,
    apply(ctx, config) {
      start(ctx, config, options)
    },
  }
}

/**
 * Mount `ctx.financeMarketData` and `ctx.financePack`, install the hard `tools/pre-execute` trading/payment/transfer
 * refusal hook, classify `trade`/`payment`/`transfer` as `never`-class (and `market_data_*` as `read`) on
 * `ctx.autonomy`, register the `finance-backtest` verifier on `ctx.verifiers`, and register the four bundled
 * Agent Skills on `ctx.skills`.
 * @param ctx - Host Cordis context.
 * @param config - validated plugin configuration.
 * @throws PackFinanceError `FINANCE_TRADING_KEY_REFUSED` or `PACK_FINANCE_CONFIG` before any service or tool registers.
 */
export function apply(ctx: Context, config: ConfigInput = {}): void {
  start(ctx, config, {})
}

function start(ctx: Context, config: ConfigInput, options: FinancePackPluginOptions): void {
  // Refuses invalid config and any trading/withdraw/transfer/margin exchange or broker keys BEFORE any registration.
  const spec = resolveFinanceConfig(config, { env: options.env })
  const bundledSkills = loadFinanceSkills(options.skillsRoot)
  const guardOptions = {
    shellTools: spec.shellTools,
    commandArguments: spec.commandArguments,
  }
  const marketData = new MarketDataServiceImpl({
    spec,
    transport: options.transport,
    clock: options.clock,
    sleep: options.sleep,
  })
  const backtestVerifier = createFinanceBacktestVerifier(spec.backtestDefaults)
  const packService: FinancePackService = {
    spec,
    marketData,
    roleTemplates: FINANCE_ROLE_TEMPLATES,
    dutyTemplates: FINANCE_DUTY_TEMPLATES,
    checkBacktest: artifact => checkBacktestValidity(artifact, spec.backtestDefaults),
    classifyCall: (toolName, input) => evaluateFinanceCallSafety({ toolName, input }, guardOptions),
  }

  ctx.effect(function* () {
    yield async () => {
      await marketData.dispose()
    }
    yield ctx.provide('financeMarketData', marketData)
    yield ctx.provide('financePack', packService)
    yield ctx.on('tools/pre-execute', async (exec, next) => {
      const refusal = decideFinancePreExecute(exec, guardOptions)
      return refusal ?? next()
    })
  }, 'pack-finance.service')

  ctx.inject(['autonomy'], (scope) => {
    scope.effect(function* () {
      yield scope.autonomy.registerClassifier(call => classifyFinanceCall(call, guardOptions))
      yield scope.autonomy.registerSinkGate((exec) => {
        const decision = evaluateFinanceCallSafety({ toolName: exec.name, input: exec.arguments }, guardOptions)
        if (decision.category === 'trade' || decision.category === 'payment' || decision.category === 'transfer') {
          return {
            policy: 'refuse',
            reason: decision.reason ?? `never-class ${decision.category} action is permanently refused by pack-finance`,
          }
        }
        return undefined
      })
    }, 'pack-finance.autonomy')
  })

  ctx.inject(['verifiers'], (scope) => {
    scope.effect(
      () => scope.verifiers.register(FINANCE_BACKTEST_VERIFIER_ID, backtestVerifier),
      'pack-finance.verifier.backtest',
    )
  })

  ctx.inject(['skills'], (scope) => {
    scope.effect(function* () {
      for (const skill of bundledSkills) {
        yield scope.skills.register(skill)
      }
    }, 'pack-finance.skills')
  })

  ctx.inject(['tools'], (scope) => {
    const tools = createFinanceTools(marketData)
    scope.effect(function* () {
      for (const tool of tools) {
        yield scope.tools.register(tool)
        yield scope.tools.attestEffect(tool, { plugin: '@moonweaveai/cantilune-experimental-pack-finance', effect: 'read' })
      }
    }, 'pack-finance.tools')
  })

  // Retain direct reference to the `data` verifier bridge helper alongside the mounted verifier.
  void toDataVerifierArtifact
}
