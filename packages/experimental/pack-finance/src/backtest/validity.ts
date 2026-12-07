/**
 * Backtest validity and leakage checker for `@moonweaveai/cantilune-experimental-pack-finance`.
 * Checks lookahead bias (feature or filing timestamp after decision timestamp, or post-cutoff observations,
 * or full-sample preprocessing leakage), survivorship bias (delisted tickers omitted from universe or rows),
 * and transaction, slippage, and short-borrow cost accounting. Registers as the `finance-backtest` verifier
 * on `ctx.verifiers` and also bridges cleanly to `@moonweaveai/cantilune-experimental-verify`'s `data` verifier.
 * @module @moonweaveai/cantilune-experimental-pack-finance/backtest/validity
 */

import type { DataArtifact, Finding, Verdict, Verifier } from '@moonweaveai/cantilune-experimental-verify'
import { z } from 'zod'
import type { FinanceBacktestDefaults } from '../config.ts'

/** Registry id under which the finance pack registers its backtest validity verifier on `ctx.verifiers`. */
export const FINANCE_BACKTEST_VERIFIER_ID = 'finance-backtest'

const timestampValue = z.union([z.number(), z.string().min(1)])

const backtestObservationSchema = z.strictObject({
  /** Security ticker or entity identifier. */
  entity: z.string().min(1),
  /** Timestamp when the trading decision or rebalance weight was computed. */
  decisionAt: timestampValue,
  /** Timestamp when every feature or fundamental input became publicly available. */
  availableAt: timestampValue.optional(),
  /** Optional filing or disclosure timestamp for fundamental features. */
  filingDate: timestampValue.optional(),
  /** Target portfolio weight (negative indicates a short position). */
  weight: z.number().optional(),
  /** Realized period return of the position, if recorded. */
  realizedReturn: z.number().optional(),
})

const universeMemberSchema = z.strictObject({
  /** Security ticker or entity identifier. */
  id: z.string().min(1),
  /** Optional delisting timestamp when the security exited the universe. */
  delistedAt: timestampValue.optional(),
})

const backtestCostsSchema = z.strictObject({
  /** Assumed one-way commission or fee in basis points. */
  commissionBps: z.number().optional(),
  /** Assumed one-way slippage or market impact in basis points. */
  slippageBps: z.number().optional(),
  /** Annualized short borrow / financing cost in basis points (required when short positions exist). */
  borrowFeeBps: z.number().optional(),
  /** Whether the strategy holds any short positions. */
  hasShortPositions: z.boolean().optional(),
  /** Gross cumulative or annualized return before costs. */
  grossReturn: z.number().optional(),
  /** Net cumulative or annualized return after costs. */
  netReturn: z.number().optional(),
  /** Annualized portfolio turnover multiple. */
  annualizedTurnover: z.number().min(0).optional(),
  /** Number of executed rebalance trades in the simulation. */
  tradeCount: z.number().int().min(0).optional(),
})

const splitIntegritySchema = z.strictObject({
  /** End timestamp of the training or scaler-fit window. */
  trainEnd: timestampValue,
  /** Start timestamp of the out-of-sample test window. */
  testStart: timestampValue,
  /** Optional end timestamp of feature standardization / imputation fit window. */
  scalerFitEnd: timestampValue.optional(),
})

/** Validated artifact schema for {@link financeBacktestVerifier} and {@link checkBacktestValidity}. */
export const financeBacktestSchema = z.strictObject({
  /** Strategy or backtest run identifier for diagnostic labels. */
  name: z.string().min(1),
  /** Backtest evaluation window start timestamp. */
  periodStart: timestampValue,
  /** Backtest evaluation window end timestamp. */
  periodEnd: timestampValue,
  /** Optional point-in-time `asOf` cutoff that no observation or filing may exceed. */
  asOf: timestampValue.optional(),
  /** Whether the backtest universe was constructed point-in-time including delisted names. */
  pointInTimeUniverse: z.boolean().default(true),
  /** Historical universe roster including entities delisted during `[periodStart, periodEnd]`. */
  universe: z.array(universeMemberSchema).min(1),
  /** Decision/signal rows emitted by the backtest. */
  observations: z.array(backtestObservationSchema),
  /** Transaction, slippage, and short-borrow cost accounting metadata. */
  costs: backtestCostsSchema,
  /** Optional train/test and scaler-fit split timestamps checked for preprocessing leakage. */
  split: splitIntegritySchema.optional(),
})

/** Validated backtest artifact accepted by {@link checkBacktestValidity} and {@link financeBacktestVerifier}. */
export type FinanceBacktestArtifact = z.infer<typeof financeBacktestSchema>

/** Structured summary returned by {@link checkBacktestValidity}. */
export interface BacktestValidityReport {
  /** Whether zero lookahead, survivorship, cutoff, or cost accounting findings were detected. */
  readonly valid: boolean
  /** Detailed findings capped by `maxFindings`. */
  readonly findings: readonly Finding[]
  /** Breakdown counts by major check pillar. */
  readonly summary: {
    readonly lookaheadCount: number
    readonly survivorshipCount: number
    readonly costCount: number
    readonly cutoffCount: number
  }
}

const DEFAULT_BACKTEST_THRESHOLDS: Readonly<FinanceBacktestDefaults> = {
  minTransactionCostBps: 1,
  minSlippageBps: 1,
  maxAnnualizedTurnover: 50,
  maxFindings: 50,
}

function toMillis(value: number | string | undefined): number | undefined {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (trimmed === '') return undefined
  const isoDay = /^\d{4}-\d{2}-\d{2}$/u.test(trimmed)
  const parsed = Date.parse(isoDay ? `${trimmed}T00:00:00Z` : trimmed)
  return Number.isNaN(parsed) ? undefined : parsed
}

/**
 * Audit a quantitative backtest artifact for lookahead bias, point-in-time cutoff leakage,
 * train/test preprocessing leakage, survivorship bias, and missing transaction, slippage, or borrow costs.
 * @param artifact - validated backtest artifact.
 * @param thresholds - optional thresholds overriding pack defaults.
 * @returns structured validity report with findings and pillar counts.
 */
export function checkBacktestValidity(
  artifact: FinanceBacktestArtifact,
  thresholds: Readonly<FinanceBacktestDefaults> = DEFAULT_BACKTEST_THRESHOLDS,
): BacktestValidityReport {
  const findings: Finding[] = []
  let lookaheadCount = 0
  let survivorshipCount = 0
  let costCount = 0
  let cutoffCount = 0

  const add = (pillar: 'lookahead' | 'survivorship' | 'cost' | 'cutoff', finding: Finding): void => {
    if (pillar === 'lookahead') lookaheadCount += 1
    else if (pillar === 'survivorship') survivorshipCount += 1
    else if (pillar === 'cost') costCount += 1
    else cutoffCount += 1
    if (findings.length < thresholds.maxFindings) findings.push(finding)
  }

  const periodStartMs = toMillis(artifact.periodStart)
  const periodEndMs = toMillis(artifact.periodEnd)
  const asOfMs = artifact.asOf === undefined ? undefined : toMillis(artifact.asOf)

  if (periodStartMs === undefined || periodEndMs === undefined || periodStartMs > periodEndMs) {
    add('lookahead', {
      code: 'INVALID_PERIOD',
      message: 'periodStart and periodEnd must be valid timestamps with periodStart <= periodEnd',
    })
  }
  if (artifact.asOf !== undefined && asOfMs === undefined) {
    add('cutoff', {
      code: 'CUTOFF_VIOLATION',
      message: `invalid asOf cutoff timestamp "${String(artifact.asOf)}"`,
    })
  }
  if (asOfMs !== undefined && periodEndMs !== undefined && periodEndMs > asOfMs) {
    add('cutoff', {
      code: 'CUTOFF_VIOLATION',
      message: `backtest periodEnd (${String(artifact.periodEnd)}) exceeds point-in-time cutoff asOf (${String(artifact.asOf)})`,
    })
  }

  if (artifact.observations.length === 0) {
    add('lookahead', { code: 'EMPTY_BACKTEST', message: 'backtest contains zero observations' })
  }

  // 1. Lookahead bias and point-in-time cutoff checks on every row.
  artifact.observations.forEach((row, index) => {
    const location = `observation ${String(index + 1)} (${row.entity})`
    const decisionMs = toMillis(row.decisionAt)
    const availableMs = toMillis(row.availableAt)
    const filingMs = toMillis(row.filingDate)

    if (decisionMs === undefined) {
      add('lookahead', { code: 'LOOKAHEAD_UNCHECKABLE', message: 'decisionAt is not a valid timestamp', location })
      return
    }
    if (availableMs === undefined && filingMs === undefined) {
      add('lookahead', {
        code: 'LOOKAHEAD_UNCHECKABLE',
        message: 'row lacks both availableAt and filingDate timestamps; undated inputs cannot be audited for lookahead',
        location,
      })
    }
    if (availableMs !== undefined && availableMs > decisionMs) {
      add('lookahead', {
        code: 'LOOKAHEAD_BIAS',
        message: `feature availableAt (${String(row.availableAt)}) is later than decisionAt (${String(row.decisionAt)})`,
        location,
      })
    }
    if (filingMs !== undefined && filingMs > decisionMs) {
      add('lookahead', {
        code: 'LOOKAHEAD_BIAS',
        message: `fundamental filingDate (${String(row.filingDate)}) is later than decisionAt (${String(row.decisionAt)})`,
        location,
      })
    }
    if (asOfMs !== undefined) {
      if (decisionMs > asOfMs) {
        add('cutoff', {
          code: 'CUTOFF_VIOLATION',
          message: `decisionAt (${String(row.decisionAt)}) exceeds cutoff asOf (${String(artifact.asOf)})`,
          location,
        })
      }
      if (availableMs !== undefined && availableMs > asOfMs) {
        add('cutoff', {
          code: 'CUTOFF_VIOLATION',
          message: `availableAt (${String(row.availableAt)}) exceeds cutoff asOf (${String(artifact.asOf)})`,
          location,
        })
      }
      if (filingMs !== undefined && filingMs > asOfMs) {
        add('cutoff', {
          code: 'CUTOFF_VIOLATION',
          message: `filingDate (${String(row.filingDate)}) exceeds cutoff asOf (${String(artifact.asOf)})`,
          location,
        })
      }
    }
  })

  // 2. Train/test and scaler preprocessing leakage checks.
  if (artifact.split !== undefined) {
    const trainEndMs = toMillis(artifact.split.trainEnd)
    const testStartMs = toMillis(artifact.split.testStart)
    const scalerFitEndMs = toMillis(artifact.split.scalerFitEnd)
    if (trainEndMs === undefined || testStartMs === undefined) {
      add('lookahead', { code: 'SPLIT_UNCHECKABLE', message: 'split.trainEnd and split.testStart must be valid timestamps' })
    } else if (trainEndMs >= testStartMs) {
      add('lookahead', {
        code: 'TRAIN_TEST_LEAKAGE',
        message: `split.trainEnd (${String(artifact.split.trainEnd)}) overlaps or follows split.testStart (${String(artifact.split.testStart)})`,
      })
    }
    if (scalerFitEndMs !== undefined && testStartMs !== undefined && scalerFitEndMs >= testStartMs) {
      add('lookahead', {
        code: 'TRAIN_TEST_LEAKAGE',
        message: `split.scalerFitEnd (${String(artifact.split.scalerFitEnd)}) uses out-of-sample data at or after split.testStart (${String(artifact.split.testStart)})`,
      })
    }
  }

  // 3. Survivorship bias checks.
  if (!artifact.pointInTimeUniverse) {
    add('survivorship', {
      code: 'SURVIVORSHIP_UNIVERSE_UNVERIFIED',
      message: 'backtest universe is not marked point-in-time (delisted constituents may be excluded)',
    })
  }
  if (periodStartMs !== undefined && periodEndMs !== undefined) {
    const observedEntities = new Set(artifact.observations.map(row => row.entity))
    for (const member of artifact.universe) {
      const delistedMs = toMillis(member.delistedAt)
      if (delistedMs !== undefined && delistedMs >= periodStartMs && delistedMs <= periodEndMs && !observedEntities.has(member.id)) {
        add('survivorship', {
          code: 'SURVIVORSHIP_BIAS',
          message: `delisted security "${member.id}" exited during the backtest window (${String(member.delistedAt)}) but is absent from observations`,
          location: `entity "${member.id}"`,
        })
      }
    }
  }

  // 4. Transaction, slippage, short-borrow, and gross-vs-net cost accounting checks.
  const { costs } = artifact
  const hasTrades = (costs.tradeCount ?? artifact.observations.length) > 0
  const hasShortPositions = costs.hasShortPositions === true
    || artifact.observations.some(row => row.weight !== undefined && row.weight < 0)

  if (hasTrades) {
    if (costs.commissionBps === undefined || costs.commissionBps < thresholds.minTransactionCostBps) {
      add('cost', {
        code: 'MISSING_TRANSACTION_COSTS',
        message: `commissionBps (${String(costs.commissionBps ?? 'unset')}) is below minimum ${String(thresholds.minTransactionCostBps)} bps for an active strategy`,
      })
    }
    if (costs.slippageBps === undefined || costs.slippageBps < thresholds.minSlippageBps) {
      add('cost', {
        code: 'MISSING_SLIPPAGE_COSTS',
        message: `slippageBps (${String(costs.slippageBps ?? 'unset')}) is below minimum ${String(thresholds.minSlippageBps)} bps for an active strategy`,
      })
    }
  }

  if (hasShortPositions && (costs.borrowFeeBps === undefined || costs.borrowFeeBps <= 0)) {
    add('cost', {
      code: 'MISSING_BORROW_COSTS',
      message: 'strategy holds short positions without a positive borrowFeeBps assumption',
    })
  }

  if (costs.grossReturn !== undefined && costs.netReturn !== undefined) {
    if (costs.netReturn > costs.grossReturn + 1e-9) {
      add('cost', {
        code: 'COST_ACCOUNTING_INCONSISTENT',
        message: `netReturn (${String(costs.netReturn)}) exceeds grossReturn (${String(costs.grossReturn)})`,
      })
    } else if (hasTrades && (costs.annualizedTurnover ?? 0) > 0 && Math.abs(costs.grossReturn - costs.netReturn) <= 1e-12) {
      add('cost', {
        code: 'COST_ACCOUNTING_INCONSISTENT',
        message: 'netReturn equals grossReturn despite positive turnover; transaction and slippage drag were not deducted',
      })
    }
  }

  if (costs.annualizedTurnover !== undefined && costs.annualizedTurnover > thresholds.maxAnnualizedTurnover) {
    add('cost', {
      code: 'EXCESSIVE_TURNOVER',
      message: `annualizedTurnover (${String(costs.annualizedTurnover)}) exceeds configured ceiling ${String(thresholds.maxAnnualizedTurnover)}`,
    })
  }

  return {
    valid: lookaheadCount === 0 && survivorshipCount === 0 && costCount === 0 && cutoffCount === 0,
    findings,
    summary: {
      lookaheadCount,
      survivorshipCount,
      costCount,
      cutoffCount,
    },
  }
}

/**
 * Convert a {@link FinanceBacktestArtifact} into an inline {@link DataArtifact} accepted directly by
 * `@moonweaveai/cantilune-experimental-verify`'s built-in `data` verifier (`lookahead` + `survivorship`).
 * @param artifact - validated backtest artifact.
 * @returns `DataArtifact` ready for `ctx.verifiers.verify('data', ...)`.
 */
export function toDataVerifierArtifact(artifact: FinanceBacktestArtifact): DataArtifact {
  return {
    data: {
      kind: 'inline',
      rows: artifact.observations.map(row => ({
        entity: row.entity,
        decisionAt: row.decisionAt,
        availableAt: row.availableAt ?? row.filingDate ?? null,
      })),
    },
    columns: [
      { name: 'entity', type: 'string', required: true },
      { name: 'decisionAt', type: 'timestamp', required: true },
      { name: 'availableAt', type: 'timestamp', required: true },
    ],
    strictColumns: true,
    lookahead: {
      decisionColumn: 'decisionAt',
      availableColumn: 'availableAt',
    },
    survivorship: {
      entityColumn: 'entity',
      periodStart: artifact.periodStart,
      periodEnd: artifact.periodEnd,
      universe: artifact.universe.map(member => ({
        id: member.id,
        ...(member.delistedAt === undefined ? {} : { delistedAt: member.delistedAt }),
      })),
    },
  }
}

/**
 * Build a `finance-backtest` {@link Verifier} bound to validated pack backtest thresholds.
 * @param thresholds - configured transaction/slippage/turnover thresholds.
 * @returns `Verifier<FinanceBacktestArtifact>` ready for `ctx.verifiers.register()`.
 */
export function createFinanceBacktestVerifier(
  thresholds: Readonly<FinanceBacktestDefaults> = DEFAULT_BACKTEST_THRESHOLDS,
): Verifier<FinanceBacktestArtifact> {
  return {
    schema: financeBacktestSchema,
    run(artifact): Promise<Verdict> {
      const report = checkBacktestValidity(artifact, thresholds)
      const subject = {
        label: `finance-backtest/${artifact.name}`,
        content: JSON.stringify(artifact),
      }
      if (!report.valid) {
        return Promise.resolve({
          status: 'contradicted',
          confidence: 1,
          findings: report.findings,
          subject,
        })
      }
      return Promise.resolve({
        status: 'supported',
        confidence: 1,
        findings: [],
        subject,
      })
    },
  }
}

/** Default `finance-backtest` verifier using standard pack thresholds. */
export const financeBacktestVerifier: Verifier<FinanceBacktestArtifact> = createFinanceBacktestVerifier()
