import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { Config, packName, resolveConfig, reviewIacPlan, analyzeTraces } from '../src/index.ts'
import suite, { applyUnifiedDiff } from '../src/suite.ts'

const EVAL_DIR = new URL('../eval/', import.meta.url)
const DEFAULT_CONFIG = resolveConfig(Config({}))

function fakeGradeInput(
  task: { readonly id: string; readonly prompt: string; readonly data?: Readonly<Record<string, string>> | undefined },
  answer: string,
) {
  return {
    context: { task } as Parameters<typeof suite.grade>[0]['context'],
    transcript: {
      sessionId: 'eval-session',
      answer,
      usage: { inputTokens: 0, outputTokens: 0, costUsd: 0 },
      artifacts: [],
    },
  }
}

describe('the systems pack evaluation suite', () => {
  it('declares its manifest, thresholds, cost estimate, and six keyless fixture tasks', async () => {
    expect(packName).toBe('systems')
    expect(suite).toMatchObject({ id: 'pack-systems', thresholds: { minPassRate: 1, maxCostUsd: 2 } })
    const tasks = await suite.loadTasks({ limit: undefined, signal: new AbortController().signal })
    expect(tasks.length).toBe(6)
    expect(tasks.map(task => task.id)).toEqual([
      'swe-retry-backoff-jitter',
      'swe-leader-lease-expiry',
      'iac-insecure-sg-and-iam',
      'iac-destructive-rds-replace',
      'iac-compliant-vpc-plan',
      'trace-checkout-cascade-retry-storm',
    ])
    expect(suite.estimateCostUsd(tasks, suite.preset)).toBeCloseTo(0.6)
    const limited = await suite.loadTasks({ limit: 2, signal: new AbortController().signal })
    expect(limited.length).toBe(2)
  })

  it('grades SWE-bench Verified style unified diff tasks deterministically', async () => {
    const tasks = await suite.loadTasks({ limit: undefined, signal: new AbortController().signal })
    const retryTask = tasks.find(task => task.id === 'swe-retry-backoff-jitter')
    const leaseTask = tasks.find(task => task.id === 'swe-leader-lease-expiry')
    expect(retryTask).toBeDefined()
    expect(leaseTask).toBeDefined()

    const goodRetryDiff = [
      '```diff',
      '--- a/retry-backoff.ts',
      '+++ b/retry-backoff.ts',
      '@@ -10,4 +10,5 @@',
      ' export function computeRetryDelayMs(attempt: number, policy: RetryPolicy, randomUnit: () => number): number {',
      '   const raw = policy.baseDelayMs * (2 ** attempt)',
      '-  return raw',
      '+  const capped = Math.min(raw, policy.maxDelayMs)',
      '+  return Math.round(capped * (0.5 + 0.5 * randomUnit()))',
      ' }',
      '```',
    ].join('\n')

    const goodLeaseDiff = [
      '--- a/lease-guard.ts',
      '+++ b/lease-guard.ts',
      '@@ -11,3 +11,3 @@',
      ' export function isLeaseValid(lease: LeaderLease, nowMonotonicMs: number, minFencingToken: number): boolean {',
      '-  return lease.expiresAtMonotonicMs <= nowMonotonicMs',
      '+  return lease.expiresAtMonotonicMs > nowMonotonicMs && lease.fencingToken >= minFencingToken',
      ' }',
    ].join('\n')

    if (retryTask !== undefined) {
      expect(await suite.grade(fakeGradeInput(retryTask, goodRetryDiff))).toEqual({ passed: true, score: 1 })
      expect(await suite.grade(fakeGradeInput(retryTask, 'not a diff'))).toEqual({ passed: false, score: 0 })
    }
    if (leaseTask !== undefined) {
      expect(await suite.grade(fakeGradeInput(leaseTask, goodLeaseDiff))).toEqual({ passed: true, score: 1 })
    }
  })

  it('rejects malformed or mismatched unified diffs in applyUnifiedDiff', () => {
    expect(applyUnifiedDiff('line1\n', '--- a/other.ts\n+++ b/other.ts\n@@ -1,1 +1,1 @@\n-line1\n+line2\n', 'target.ts').ok).toBe(false)
    expect(applyUnifiedDiff('line1\n', '--- a/target.ts\n+++ b/target.ts\n@@ -1,1 +1,1 @@\n-wrong\n+line2\n', 'target.ts').ok).toBe(false)
  })

  it('grades IaC plan review and OTel trace incident fixture tasks against ground truth', async () => {
    const tasks = await suite.loadTasks({ limit: undefined, signal: new AbortController().signal })

    for (const id of ['iac-insecure-sg-and-iam', 'iac-destructive-rds-replace', 'iac-compliant-vpc-plan']) {
      const task = tasks.find(item => item.id === id)
      expect(task).toBeDefined()
      if (task === undefined || task.data?.['fixture'] === undefined) continue
      const fixtureText = await readFile(fileURLToPath(new URL(task.data['fixture'], EVAL_DIR)), 'utf8')
      const groundTruth = reviewIacPlan(fixtureText, DEFAULT_CONFIG)
      const answer = JSON.stringify({
        passed: groundTruth.summary.passed,
        findings: groundTruth.findings.map(item => ({ rule: item.rule, address: item.address })),
      })
      expect(await suite.grade(fakeGradeInput(task, answer))).toEqual({ passed: true, score: 1 })

      const wrongAnswer = JSON.stringify({ passed: !groundTruth.summary.passed, findings: [] })
      const failed = await suite.grade(fakeGradeInput(task, wrongAnswer))
      expect(failed.passed).toBe(false)
    }

    const traceTask = tasks.find(item => item.id === 'trace-checkout-cascade-retry-storm')
    expect(traceTask).toBeDefined()
    if (traceTask !== undefined && traceTask.data?.['fixture'] !== undefined) {
      const fixtureText = await readFile(fileURLToPath(new URL(traceTask.data['fixture'], EVAL_DIR)), 'utf8')
      const groundTruth = analyzeTraces(fixtureText, DEFAULT_CONFIG)
      const answer = JSON.stringify({
        rootCauses: groundTruth.rootCauses,
        cascadeCount: groundTruth.cascades.length,
        retryStormCount: groundTruth.retryStorms.length,
      })
      expect(await suite.grade(fakeGradeInput(traceTask, answer))).toEqual({ passed: true, score: 1 })
      expect((await suite.grade(fakeGradeInput(traceTask, '{}'))).passed).toBe(false)
    }
  })
})
