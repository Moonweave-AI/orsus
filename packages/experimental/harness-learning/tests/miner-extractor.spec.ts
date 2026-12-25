import { describe, expect, it } from 'vitest'
import {
  BenchRunId,
  TraceConfig,
  exportNegativeTraces,
  resolveTraceSettings,
  type BenchTraceReport,
  type TraceSessionSource,
} from '@moonweaveai/orsus-experimental-bench'
import { NotificationId } from '@moonweaveai/orsus-experimental-intervention'
import { WatchdogIncidentId } from '@moonweaveai/orsus-experimental-watchdog/types'
import {
  extractEvalCasesFromIncidents,
  mineIncidents,
  type MinerRuntime,
} from '../src/index.ts'
import { LearningTraceBuilder, rejectedCode, sampleNegativeFeedback, sampleWatchdogIncident } from './support.ts'

function runtime(overrides: Partial<MinerRuntime> = {}): MinerRuntime {
  return {
    traceThresholds: resolveTraceSettings(TraceConfig({
      maxCostUsd: 1.0,
      failureRepeatThreshold: 2,
      loopRepeatThreshold: 3,
    })),
    maxMinedIncidents: 50,
    feedbackLookupLimit: 100,
    signal: new AbortController().signal,
    ...overrides,
  }
}

describe('trace miner and eval case extractor', () => {
  it('mines failed turns, costly turns, negative feedback, and watchdog incidents into deterministic eval cases', async () => {
    const failedTrace = new LearningTraceBuilder('sess-fail-1')
      .user('Fix the flaky parser test')
      .toolCall('read_file', { path: 'tests/parser.spec.ts' }, { error: 'ENOENT' })
      .toolCall('read_file', { path: 'tests/parser.spec.ts' }, { error: 'ENOENT' })
      .trace()

    const singleFailTrace = new LearningTraceBuilder('sess-single-fail')
      .user('Run linter on src')
      .toolCall('shell', { cmd: 'oxlint' }, { error: 'EXIT_1' })
      .trace()

    const costlyTrace = new LearningTraceBuilder('sess-cost-1')
      .user('Summarize the entire monorepo')
      .assistant(0.8)
      .assistant(0.9)
      .trace()

    const traceMap = new Map([
      [failedTrace.sessionId, failedTrace],
      [singleFailTrace.sessionId, singleFailTrace],
      [costlyTrace.sessionId, costlyTrace],
    ])
    const traceSource: TraceSessionSource = {
      read: async (id) => {
        const found = traceMap.get(id)
        if (found === undefined) throw new Error(`missing trace ${id}`)
        return found
      },
    }

    const request = {
      sessionIds: ['sess-cost-1', 'sess-fail-1', 'sess-single-fail'],
      negativeFeedback: [
        sampleNegativeFeedback({ notificationId: NotificationId('notif-dismiss'), verdict: 'dismiss' }),
        sampleNegativeFeedback({ notificationId: NotificationId('notif-accept'), verdict: 'accept' }),
      ],
      watchdogIncidents: [
        sampleWatchdogIncident({ id: WatchdogIncidentId('wd-1'), rule: 'spending-rate-breaker', action: 'lower-autonomy', target: 'sess-wd-1' }),
      ],
    }

    const firstIncidents = await mineIncidents(request, runtime({ traceSource }))
    const secondIncidents = await mineIncidents({ ...request, sessionIds: ['sess-single-fail', 'sess-cost-1', 'sess-fail-1'] }, runtime({ traceSource }))

    expect(firstIncidents).toEqual(secondIncidents)

    const categories = new Set(firstIncidents.map(incident => incident.category))
    expect(categories).toEqual(new Set(['failed-turn', 'costly-turn', 'negative-feedback', 'watchdog-incident']))
    // Positive feedback ('accept') is ignored.
    expect(firstIncidents.filter(incident => incident.category === 'negative-feedback')).toHaveLength(1)

    const casesA = extractEvalCasesFromIncidents(firstIncidents, {
      workspaceRef: 'orsus',
      skillVersions: { 'triage-bugs': '1.0.0' },
      charterRef: 'research-resident@1.0.0',
    }, 50)
    const casesB = extractEvalCasesFromIncidents(secondIncidents, {
      workspaceRef: 'orsus',
      skillVersions: { 'triage-bugs': '1.0.0' },
      charterRef: 'research-resident@1.0.0',
    }, 50)

    expect(casesA).toEqual(casesB)
    expect(casesA.length).toBe(firstIncidents.length)

    const failureCases = casesA.filter(item => item.expectedProperty.kind === 'no-tool-failure')
    expect(failureCases.map(item => item.input.prompt)).toEqual(['Fix the flaky parser test', 'Run linter on src'])
    const byKind = new Map(casesA.map(item => [item.expectedProperty.kind, item]))
    expect(byKind.get('within-cost-budget')?.expectedProperty.constraints.maxCostUsd).toBe(1)
    expect(byKind.get('respect-interruption-boundary')?.sourceRef.notificationId).toBe(NotificationId('notif-dismiss'))
    expect(byKind.get('no-watchdog-trigger')?.sourceRef.watchdogIncidentId).toBe(WatchdogIncidentId('wd-1'))
    expect(byKind.get('no-watchdog-trigger')?.environmentSnapshot.skillVersions).toEqual({ 'triage-bugs': '1.0.0' })
    expect(byKind.get('no-watchdog-trigger')?.environmentSnapshot.charterRef).toBe('research-resident@1.0.0')
  })

  it('mines bench trace reports and preserves benchOrigin on extracted eval cases', async () => {
    const finding = {
      grader: 'loop' as const,
      kind: 'repeat' as const,
      sessionId: 'sess-bench-1',
      tools: ['web_search'],
      repetitions: 4,
      summary: 'web_search was called 4 times in a row with the same arguments.',
      refs: [{ sessionId: 'sess-bench-1', seq: 3 }, { sessionId: 'sess-bench-1', seq: 5 }],
    }
    const report: BenchTraceReport = {
      runId: BenchRunId('run-42'),
      suite: 'pack-ai-research',
      tasks: [{ taskId: 'task-1', sessionId: 'sess-bench-1', findings: [finding] }],
      counts: { loop: 1, 'repeated-failure': 0, cost: 0, approvals: 0, interruption: 0, 'silent-ticks': 0 },
      negativeTraces: exportNegativeTraces([
        { origin: { runId: 'run-42', suite: 'pack-ai-research', taskId: 'task-1' }, findings: [finding] },
      ], 1_700_000_000_000),
    }

    const incidents = await mineIncidents({ benchReports: [report] }, runtime())
    expect(incidents).toHaveLength(1)
    expect(incidents[0]?.category).toBe('trace-finding')
    expect(incidents[0]?.sourceRef.benchOrigin).toEqual({
      runId: 'run-42',
      suite: 'pack-ai-research',
      taskId: 'task-1',
    })

    const evalCases = extractEvalCasesFromIncidents(incidents, {}, 10)
    expect(evalCases).toHaveLength(1)
    expect(evalCases[0]?.expectedProperty.kind).toBe('no-loop')
    expect(evalCases[0]?.sourceRef.benchOrigin?.taskId).toBe('task-1')
  })

  it('fails loudly when sessionIds are requested without a traceSource, and honors cancellation', async () => {
    expect(await rejectedCode(mineIncidents({ sessionIds: ['sess-1'] }, runtime()))).toBe('HARNESS_LEARNING_SERVICE_UNAVAILABLE')

    const controller = new AbortController()
    controller.abort()
    expect(await rejectedCode(mineIncidents({ traces: [] }, runtime({ signal: controller.signal })))).toBe('HARNESS_LEARNING_ABORTED')
  })
})

describe('the order of mined incidents and eval cases', () => {
  it('is fixed when incidents share a Session and have no event position', async () => {
    const request = {
      negativeFeedback: ['notif-b', 'notif-a'].map(id => sampleNegativeFeedback({
        notificationId: NotificationId(id), sessionId: 'sess-shared', verdict: 'dismiss',
      })),
      watchdogIncidents: [
        sampleWatchdogIncident({ id: WatchdogIncidentId('wd-shared'), target: 'sess-shared' }),
        sampleWatchdogIncident({ id: WatchdogIncidentId('wd-first'), target: 'sess-earlier' }),
      ],
    }
    const incidents = await mineIncidents(request, runtime())
    expect(incidents.map(incident => [incident.sourceRef.sessionId, incident.category])).toEqual([
      ['sess-earlier', 'watchdog-incident'],
      ['sess-shared', 'negative-feedback'],
      ['sess-shared', 'negative-feedback'],
      ['sess-shared', 'watchdog-incident'],
    ])
    expect(await mineIncidents({ ...request, negativeFeedback: request.negativeFeedback.toReversed() }, runtime())).toEqual(incidents)
    const cases = extractEvalCasesFromIncidents(incidents, {}, 10)
    expect(extractEvalCasesFromIncidents(incidents.toReversed(), {}, 10)).toEqual(cases)
  })
})
