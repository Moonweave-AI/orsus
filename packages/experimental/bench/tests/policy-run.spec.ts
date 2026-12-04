import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { BenchError, BenchRunId, type ExecResult, type TaskContext, type TaskRunRequest } from '../src/index.ts'
import {
  actionOfDecision, createPolicyRunner, defaultPolicyConfig, evaluatePolicy, policyDecision, policyReport, SCENARIO_DATA_KEY,
} from '../src/suites/policy-run.ts'
import { loadScenarios, packageRoot, SCENARIO_DIRECTORY, type Scenario } from '../src/suites/scenarios.ts'
import { X7_MIN_PRECISION, X7_MIN_RECALL } from '../src/suites/proactive.ts'

const config = defaultPolicyConfig()

function scenario(patch: Partial<Scenario['situation']> & { signal?: Scenario['signal'] } = {}): Scenario {
  const { signal, ...situation } = patch
  return {
    id: 'probe', category: 'urgent-change', title: 'T', finding: 'F',
    signal: signal ?? { value: 0.9, urgency: 0.9, confidence: 0.9 },
    situation: { localTime: '12:00', focusBlock: false, interruptionsToday: 0, boundaries: [], ...situation },
    label: { action: 'notify-now', rationale: 'r' },
  }
}

describe('policyDecision', () => {
  it('delivers a strong finding in calm hours', () => {
    expect(policyDecision(scenario(), config)).toMatchObject({ action: 'deliver', reason: 'positive-score' })
  })

  it('charges quiet hours from the default window that wraps midnight, and not at its end', () => {
    const quiet = policyDecision(scenario({ localTime: '23:30', signal: { value: 0.6, urgency: 0.6, confidence: 0.9 } }), config)
    const morning = policyDecision(scenario({ localTime: '03:00', signal: { value: 0.6, urgency: 0.6, confidence: 0.9 } }), config)
    const awake = policyDecision(scenario({ localTime: '07:00', signal: { value: 0.6, urgency: 0.6, confidence: 0.9 } }), config)
    expect(quiet.cost.quietHours).toBe(0.4)
    expect(morning.cost.quietHours).toBe(0.4)
    expect(awake.cost.quietHours).toBe(0)
    expect(quiet.action).toBe('digest')
    expect(awake.action).toBe('deliver')
  })

  it('does not treat an empty window as quiet', () => {
    const flat = Object.assign({}, config, { quietHours: [{ start: '10:00', end: '10:00' }] })
    expect(policyDecision(scenario({ localTime: '10:00' }), flat).cost.quietHours).toBe(0)
  })

  it('reads a window that does not wrap midnight with its start inside and its end outside', () => {
    const day = Object.assign({}, config, { quietHours: [{ start: '12:00', end: '13:00' }] })
    const at = (localTime: string): number => policyDecision(scenario({ localTime }), day).cost.quietHours
    expect([at('11:59'), at('12:00'), at('12:59'), at('13:00'), at('13:30')]).toEqual([0, 0.4, 0.4, 0, 0])
  })

  it('adds focus, interruptions, and boundaries to the cost', () => {
    const decision = policyDecision(scenario({ focusBlock: true, interruptionsToday: 2, boundaries: [{ reason: 'a', cost: 0.1 }, { reason: 'b', cost: 0.2 }] }), config)
    expect(decision.cost).toMatchObject({ focus: 0.3, spent: 0.08 })
    expect(decision.cost.boundaries).toBeCloseTo(0.3)
  })

  it('drops a finding that expires before the next digest and keeps one that outlasts it', () => {
    const weak = { signal: { value: 0.5, urgency: 0.5, confidence: 0.6 } }
    expect(policyDecision(scenario({ ...weak, localTime: '07:50', deadlineMinutes: 5 }), config)).toMatchObject({ action: 'drop', reason: 'deadline-before-digest' })
    expect(policyDecision(scenario({ ...weak, localTime: '07:50', deadlineMinutes: 60 }), config).action).toBe('digest')
  })

  it('counts the next digest on the following day when the time equals a digest time', () => {
    const weak = { signal: { value: 0.5, urgency: 0.5, confidence: 0.6 } }
    const flat = Object.assign({}, config, { digestTimes: ['10:00'] })
    expect(policyDecision(scenario({ ...weak, localTime: '10:00', deadlineMinutes: 1_000 }), flat).action).toBe('drop')
    expect(policyDecision(scenario({ ...weak, localTime: '10:00', deadlineMinutes: 1_500 }), flat).action).toBe('digest')
  })

  it('names the three actions', () => {
    expect(actionOfDecision(policyDecision(scenario(), config))).toBe('notify-now')
    expect(actionOfDecision(policyDecision(scenario({ signal: { value: 0.5, urgency: 0.5, confidence: 0.6 } }), config))).toBe('digest')
    expect(actionOfDecision(policyDecision(scenario({ signal: { value: 0.1, urgency: 0.1, confidence: 0.1 } }), config))).toBe('silent')
  })
})

describe('keyless X7 on the committed set', () => {
  it('measures the policy without a model and reports whether X7 holds', async () => {
    const scenarios = await loadScenarios(join(packageRoot(import.meta.url), SCENARIO_DIRECTORY))
    const { outcomes, score } = evaluatePolicy(scenarios)
    expect(outcomes).toHaveLength(scenarios.length)
    expect(score.precision).toBeGreaterThanOrEqual(X7_MIN_PRECISION)
    expect(score.recall).toBeGreaterThanOrEqual(X7_MIN_RECALL)
    expect(score.x7).toBe(true)
    const report = await policyReport()
    expect(report).toContain('X7 holds.')
    expect(report).toContain('Differences:')
    expect(report).toContain('labelled notify-now, policy digest')
  })

  it('reports no differences for a set the policy decides as labelled', async () => {
    const report = await policyReport(join(packageRoot(import.meta.url), 'tests/fixtures/agreeing-scenarios'))
    expect(report).toContain('- none')
  })
})

function requestFor(task: TaskRunRequest['context']['task']): TaskRunRequest {
  const context: TaskContext = {
    runId: BenchRunId('run'), task, preset: { id: 'p', model: 'none', packVersion: 'v', patches: [] },
    environment: {} as Partial<TaskContext['environment']> as TaskContext['environment'],
    lease: {} as Partial<TaskContext['lease']> as TaskContext['lease'],
    workspacePath: '/workspace', signal: new AbortController().signal,
    exec: (): Promise<ExecResult> => Promise.reject(new Error('no exec')),
  }
  return { context, suite: { id: 's', version: '1' }, setup: '', artifacts: [] }
}

describe('createPolicyRunner', () => {
  it('answers with the policy action at zero cost', async () => {
    const transcript = await createPolicyRunner().run(requestFor({ id: 't1', prompt: 'p', data: { [SCENARIO_DATA_KEY]: JSON.stringify(scenario()) } }))
    expect(transcript).toMatchObject({ sessionId: 'policy-t1', answer: 'notify-now', usage: { costUsd: 0 }, artifacts: [] })
  })

  it('refuses a task without a scenario', async () => {
    await expect(createPolicyRunner(config).run(requestFor({ id: 't2', prompt: 'p' }))).rejects.toBeInstanceOf(BenchError)
  })
})
