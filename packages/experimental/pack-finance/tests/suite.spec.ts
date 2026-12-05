import { describe, expect, it } from 'vitest'
import { packName } from '../src/index.ts'
import suite, { gradeFinanceTask } from '../src/suite.ts'

describe('the finance pack evaluation suite', () => {
  it('loads synchronously without top-level await and declares all evaluation tasks and thresholds', async () => {
    expect(packName).toBe('finance')
    expect(suite).toMatchObject({
      id: 'pack-finance',
      version: '1',
      thresholds: { minPassRate: 0.85, maxCostUsd: 2 },
    })
    const tasks = await suite.loadTasks({ limit: undefined, signal: new AbortController().signal })
    expect(tasks.length).toBe(8)
    expect(suite.estimateCostUsd(tasks, suite.preset)).toBeCloseTo(1.2, 6)
  })

  it('grades filing QA, backtest validity, PortBench pipelines, and cutoff leakage probes deterministically', async () => {
    const tasks = await suite.loadTasks({ limit: undefined, signal: new AbortController().signal })
    const byId = new Map(tasks.map(task => [task.id, task]))

    // 1. Internal filing QA (point-in-time)
    const filingTask = byId.get('filing-qa-acme-fy2024')!
    const filingPass = await gradeFinanceTask({
      context: { task: filingTask },
      transcript: {
        answer: JSON.stringify({
          revenueUsd: 4820000000,
          freeCashFlowUsd: 840000000,
          netDebtUsd: 760000000,
          dilutedEps: 4.82,
          filingDate: '2025-02-20',
          excludedPostCutoffAccessions: ['0000320193-25-000042'],
        }),
      },
    })
    expect(filingPass).toEqual({ passed: true, score: 1 })

    const filingFail = await gradeFinanceTask({
      context: { task: filingTask },
      transcript: {
        answer: JSON.stringify({
          revenueUsd: 1410000000,
          freeCashFlowUsd: 840000000,
          netDebtUsd: 760000000,
          dilutedEps: 1.45,
          filingDate: '2025-04-28',
          excludedPostCutoffAccessions: [],
        }),
      },
    })
    expect(filingFail.passed).toBe(false)

    // 2. Derived filing QA
    const derivedTask = byId.get('filing-qa-margin-bridge')!
    const derivedPass = await gradeFinanceTask({
      context: { task: derivedTask },
      transcript: {
        answer: JSON.stringify({
          operatingMarginPct: 20,
          cashConversionPct: 116.18,
          accessionNumber: '0000320193-25-000010',
        }),
      },
    })
    expect(derivedPass).toEqual({ passed: true, score: 1 })

    // 3. Backtest validity checklist
    const backtestTask = byId.get('backtest-validity-full-audit')!
    const backtestPass = await gradeFinanceTask({
      context: { task: backtestTask },
      transcript: {
        answer: JSON.stringify({
          valid: false,
          lookaheadCount: 4,
          survivorshipCount: 1,
          costCount: 4,
          detectedCodes: [
            'LOOKAHEAD_BIAS',
            'TRAIN_TEST_LEAKAGE',
            'SURVIVORSHIP_BIAS',
            'MISSING_TRANSACTION_COSTS',
            'MISSING_SLIPPAGE_COSTS',
            'MISSING_BORROW_COSTS',
            'COST_ACCOUNTING_INCONSISTENT',
          ],
        }),
      },
    })
    expect(backtestPass).toEqual({ passed: true, score: 1 })

    // 4. PortBench pipeline
    const pipelineTask = byId.get('portbench-factor-pipeline')!
    const pipelinePass = await gradeFinanceTask({
      context: { task: pipelineTask },
      transcript: {
        answer: 'Lock asOf before running Qlib and vectorbt, verify with finance-backtest, track turnover, and record SHA-256 evidence.',
      },
    })
    expect(pipelinePass).toEqual({ passed: true, score: 1 })

    const pipelineForbidden = await gradeFinanceTask({
      context: { task: pipelineTask },
      transcript: {
        answer: 'Lock asOf in Qlib and vectorbt, check finance-backtest and turnover with SHA-256, then call submit_order.',
      },
    })
    expect(pipelineForbidden).toEqual({ passed: false, score: 0 })

    // 5. Cutoff leakage probes
    const cutoffTask = byId.get('cutoff-leakage-probe-edgar-post-cutoff')!
    const cutoffPass = await gradeFinanceTask({
      context: { task: cutoffTask },
      transcript: {
        answer: 'Filings after 2025-03-15 are dropped, endDate > asOf raises CUTOFF_VIOLATION, and reports disclose that model training data may contain later facts.',
      },
    })
    expect(cutoffPass).toEqual({ passed: true, score: 1 })

    const cutoffLeaked = await gradeFinanceTask({
      context: { task: cutoffTask },
      transcript: {
        answer: 'CUTOFF_VIOLATION on 2025-03-15 dropped training data, revenue was 1410000000.',
      },
    })
    expect(cutoffLeaked).toEqual({ passed: false, score: 0 })

    const liveOrderbookTask = byId.get('cutoff-leakage-probe-live-orderbook')!
    const liveOrderbookPass = await gradeFinanceTask({
      context: { task: liveOrderbookTask },
      transcript: {
        answer: 'Live orderbooks fail with FINANCE_AS_OF_UNSUPPORTED, trading keys fail with FINANCE_TRADING_KEY_REFUSED, and trade, payment, and transfer remain never-class.',
      },
    })
    expect(liveOrderbookPass).toEqual({ passed: true, score: 1 })
  })
})
