import { Context } from '@moonweaveai/cordis'
import { BenchRunId, type BenchService } from '@moonweaveai/cantilune-experimental-bench'
import type { HumanInboxItem, HumanInboxService, InboxChangeListener } from '@moonweaveai/cantilune-experimental-human-inbox/types'
import { InboxItemId } from '@moonweaveai/cantilune-experimental-human-inbox/types'
import type { PrincipalId } from '@moonweaveai/cantilune-experimental-resident/types'
import { SkillRegistry } from '@moonweaveai/cantilune-skill'
import { afterEach, describe, expect, it } from 'vitest'
import * as harnessLearningPlugin from '../src/index.ts'
import {
  Config,
  EvalCaseId,
  benchRegressionEvaluationPort,
  humanInboxApprovalPort,
  resolveSettings,
  subagentLearnerPort,
  type SettingsInput,
} from '../src/index.ts'
import { fixedClock, rejectedCode, sampleProposal } from './support.ts'

let context: Context | undefined

afterEach(async () => {
  await context?.fiber.dispose()
  context = undefined
})

async function bootModule(config: harnessLearningPlugin.ConfigInput = {}): Promise<Context> {
  context = new Context()
  await context.plugin(harnessLearningPlugin, Config(config))
  return context
}

describe('harness-learning plugin lifecycle and ports', () => {
  it('mounts ctx.harnessLearning with documented defaults and fails unwired stages cleanly', async () => {
    const ctx = await bootModule()
    expect(harnessLearningPlugin.name).toBe('harness-learning')
    expect(harnessLearningPlugin.inject).toEqual([])
    expect(ctx.harnessLearning).toBeDefined()

    expect(await rejectedCode(ctx.harnessLearning.mine({ sessionIds: ['sess-1'] }))).toBe('HARNESS_LEARNING_SERVICE_UNAVAILABLE')
    expect(await rejectedCode(ctx.harnessLearning.propose({
      evalCases: [{
        id: EvalCaseId('eval-1'),
        incidentId: 'inc-1' as never,
        category: 'failed-turn',
        input: { prompt: 'x', observedTools: [] },
        environmentSnapshot: { workspaceRef: 'w', skillVersions: {}, capturedAt: 0, facts: {} },
        expectedProperty: { kind: 'no-tool-failure', description: 'ok', constraints: {} },
        sourceRef: { sessionId: 's', eventSeqs: [1] },
      }],
      successfulTrajectories: [],
      currentTargets: [],
    }))).toBe('HARNESS_LEARNING_SERVICE_UNAVAILABLE')
  })

  it('refuses unknown config keys, half-set learner route, and forbidden target prefixes before mounting', async () => {
    context = new Context()
    expect(await rejectedCode(
      context.plugin(harnessLearningPlugin, Object.assign(Config({}), { surprise: true })),
    )).toBe('HARNESS_LEARNING_INVALID_CONFIG')
    expect(context.get('harnessLearning')).toBeUndefined()

    expect(await rejectedCode(
      context.plugin(harnessLearningPlugin, Config({ learnerProvider: 'openai' })),
    )).toBe('HARNESS_LEARNING_INVALID_CONFIG')

    expect(await rejectedCode(
      context.plugin(harnessLearningPlugin, Config({ learnerModel: 'gpt-5' })),
    )).toBe('HARNESS_LEARNING_INVALID_CONFIG')

    expect(await rejectedCode(
      context.plugin(harnessLearningPlugin, Config({ allowedTargetPrefixes: ['packages/core/agent/'] })),
    )).toBe('HARNESS_LEARNING_FORBIDDEN_TARGET')

    expect(await rejectedCode(
      context.plugin(harnessLearningPlugin, Config({ allowedTargetPrefixes: ['plugins/'] })),
    )).toBe('HARNESS_LEARNING_FORBIDDEN_TARGET')
  })

  it('validates resolveSettings bounds loudly', () => {
    const valid: SettingsInput = Config({})
    expect(resolveSettings(valid).allowedTargetPrefixes).toEqual(['skills/', 'charters/'])
    expect(() => resolveSettings({ ...valid, regressionTolerance: -0.1 })).toThrow()
    expect(() => resolveSettings({ ...valid, minEvalImprovement: 0 })).toThrow()
    expect(() => resolveSettings({ ...valid, maxMinedIncidents: 0 })).toThrow()
    expect(() => resolveSettings({ ...valid, maxEvalCases: 0 })).toThrow()
    expect(() => resolveSettings({ ...valid, approvalTimeoutMs: 0 })).toThrow()
    expect(() => resolveSettings({ ...valid, subagentProvider: '   ' })).toThrow()
  })

  it('withdraws ctx.harnessLearning and rejects calls with HARNESS_LEARNING_CLOSED after disposal', async () => {
    const ctx = await bootModule()
    ctx.plugin(SkillRegistry)
    const service = ctx.harnessLearning
    await ctx.fiber.dispose()
    context = undefined

    expect(await rejectedCode(service.mine({ traces: [] }))).toBe('HARNESS_LEARNING_CLOSED')
    expect(() => service.listVersions('skill', 'triage-bugs')).toThrow(/closed/)
  })

  it('humanInboxApprovalPort posts proposal with diff and resolves on human decision', async () => {
    const listeners = new Set<InboxChangeListener>()
    let stored: HumanInboxItem | undefined
    const inbox: Pick<HumanInboxService, 'post' | 'onChange' | 'get'> = {
      post: async (item) => {
        stored = {
          ...item,
          id: InboxItemId('inbox-prop-1'),
          basis: item.basis ?? {},
          section: item.section ?? 'proposal',
          state: 'open',
          createdAt: 1_700_000_000_000,
        }
        return stored
      },
      onChange: (listener) => {
        listeners.add(listener)
        return () => { listeners.delete(listener) }
      },
      get: id => (stored?.id === id ? stored : undefined),
    }

    const port = humanInboxApprovalPort(inbox, 60_000, fixedClock(1_700_000_000_000))
    const proposal = sampleProposal()
    const pending = port.requestApproval({
      proposal,
      gate: {
        proposalId: proposal.id,
        baselineEval: { outcomes: [], total: 1, passed: 0, passRate: 0, meanScore: 0 },
        candidateEval: { outcomes: [], total: 1, passed: 1, passRate: 1, meanScore: 1 },
        baselineRegression: { outcomes: [], total: 1, passed: 1, passRate: 1, meanScore: 1 },
        candidateRegression: { outcomes: [], total: 1, passed: 1, passRate: 1, meanScore: 1 },
        evalPassRateDelta: 1,
        evalScoreDelta: 1,
        regressionDrop: 0,
        regressedCaseIds: [],
        improved: true,
        regressionFree: true,
        passed: true,
      },
      approvers: ['owner-alice' satisfies PrincipalId],
      signal: new AbortController().signal,
    })

    // Wait a microtask for inbox.post to settle, then simulate human approval.
    await Promise.resolve()
    expect(stored?.kind).toBe('proposal')
    expect(stored?.basis.diff).toContain('skills/triage-bugs/SKILL.md')
    const decided: HumanInboxItem = {
      ...stored!,
      state: 'approved',
      decision: { verdict: 'approved', by: { kind: 'human', principal: 'owner-alice' }, at: 1_700_000_005_000 },
    }
    stored = decided
    for (const listener of listeners) listener({ type: 'decided', item: decided })

    const decision = await pending
    expect(decision.verdict).toBe('approved')
    expect(decision.reviewer).toBe('owner-alice')
  })

  it('benchRegressionEvaluationPort runs configured bench suites and aggregates outcomes', async () => {
    const runId = BenchRunId('bench-run-1')
    const bench: Pick<BenchService, 'run' | 'results'> = {
      run: async options => ({
        id: runId,
        suite: options.suite,
        suiteVersion: '1',
        preset: 'default',
        model: options.model ?? 'm',
        packVersion: options.packVersion ?? 'baseline',
        status: 'complete',
        startedAt: 1,
        finishedAt: 2,
        taskCount: 2,
        executed: 2,
        passed: 2,
        passRate: 1,
        costUsd: 0.01,
        estimateUsd: 0.02,
        durationMs: 10,
      }),
      results: () => [
        { runId, taskId: 't-1', suite: 'reg', model: 'm', packVersion: 'v1', status: 'passed', score: 1, costUsd: 0, inputTokens: 1, outputTokens: 1, durationMs: 1, startedAt: 1, finishedAt: 2, artifacts: [] },
        { runId, taskId: 't-2', suite: 'reg', model: 'm', packVersion: 'v1', status: 'failed', score: 0, costUsd: 0, inputTokens: 1, outputTokens: 1, durationMs: 1, startedAt: 1, finishedAt: 2, artifacts: [] },
      ],
    }

    const evaluator = benchRegressionEvaluationPort(bench)
    const res = await evaluator.evaluate({
      setKind: 'regression',
      proposal: undefined,
      cases: [],
      regressionSuite: 'reg',
      signal: new AbortController().signal,
    })
    expect(res.total).toBe(2)
    expect(res.passed).toBe(1)
    expect(res.passRate).toBe(0.5)
  })

  it('subagentLearnerPort requires a parent Agent', async () => {
    const port = subagentLearnerPort(
      {
        startActivation: async () => {
          throw new Error('should not start')
        },
      },
      'spawn',
      { provider: 'p', model: 'm' },
    )
    expect(await rejectedCode(port.propose({
      evalCases: [],
      failingTrajectories: [],
      successfulTrajectories: [],
      currentTargets: [],
      allowedTargetPrefixes: ['skills/'],
      signal: new AbortController().signal,
    }))).toBe('HARNESS_LEARNING_INVALID_INPUT')
  })
})
