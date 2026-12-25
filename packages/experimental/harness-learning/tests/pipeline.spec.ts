import { Context } from '@moonweaveai/cordis'
import { SkillRegistry } from '@moonweaveai/orsus-skill'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  Config,
  EvalCaseId,
  aggregateEvaluationOutcomes,
  createHarnessLearningPlugin,
  type ApprovalPort,
  type EvalCase,
  type EvaluationPort,
  type LearnerPort,
  type PublishedVersion,
} from '../src/index.ts'
import {
  LearningTraceBuilder,
  fixedClock,
  rejectedCode,
  sampleApproval,
  sampleProposalDraft,
  samplePublishedVersion,
  sampleSkillEdit,
} from './support.ts'

let context: Context | undefined

afterEach(async () => {
  await context?.fiber.dispose()
  context = undefined
})

function regressionCase(id: string): EvalCase {
  return {
    id: EvalCaseId(id),
    incidentId: `inc-${id}` as EvalCase['incidentId'],
    category: 'failed-turn',
    input: { prompt: `Regression case ${id}`, observedTools: [] },
    environmentSnapshot: { workspaceRef: 'workspace', skillVersions: { 'triage-bugs': '1.0.0' }, capturedAt: 1, facts: {} },
    expectedProperty: { kind: 'no-tool-failure', description: 'Must pass without failure.', constraints: { maxToolErrors: 0 } },
    sourceRef: { sessionId: `reg-${id}`, eventSeqs: [1] },
  }
}

describe('harness-learning gated pipeline', () => {
  it('improves the eval set without regressions, obtains human approval, publishes a new skill version, and preserves prior versions', async () => {
    const publishedEvents: PublishedVersion[] = []
    const approvalSpy = vi.fn<ApprovalPort['requestApproval']>(async () => sampleApproval({ reviewer: 'owner-alice' }))

    const learner: LearnerPort = {
      propose: async request => [{
        ...sampleProposalDraft({
          targetEvalCaseIds: request.evalCases.map(c => c.id),
          edits: [sampleSkillEdit({ baseVersion: '1.0.0', proposedVersion: '1.1.0' })],
        }),
      }],
    }

    const evaluator: EvaluationPort = {
      evaluate: async ({ setKind, proposal, cases }) => {
        if (setKind === 'eval') {
          return aggregateEvaluationOutcomes(cases.map(c => ({
            caseId: c.id,
            passed: proposal !== undefined,
            score: proposal !== undefined ? 1 : 0,
          })))
        }
        return aggregateEvaluationOutcomes(cases.map(c => ({
          caseId: c.id,
          passed: true,
          score: 1,
        })))
      },
    }

    context = new Context()
    context.plugin(SkillRegistry)
    await context.plugin(createHarnessLearningPlugin({
      learner,
      evaluator,
      approval: { requestApproval: approvalSpy },
      initialVersions: [samplePublishedVersion({ version: '1.0.0' })],
      clock: fixedClock(1_700_000_500_000),
    }), Config({ regressionTolerance: 0, minEvalImprovement: 0.1 }))

    context.on('harness-learning/published', (version) => {
      publishedEvents.push(version)
    })

    const failingTrace = new LearningTraceBuilder('sess-triage-1')
      .user('Diagnose why parser.spec.ts fails')
      .toolCall('grep', { q: 'missing' }, { error: 'NO_MATCH' })
      .toolCall('grep', { q: 'missing' }, { error: 'NO_MATCH' })
      .trace()

    const result = await context.harnessLearning.runCycle({
      mine: { traces: [failingTrace], includeNegativeFeedback: false, includeWatchdogIncidents: false },
      extract: { workspaceRef: 'orsus', skillVersions: { 'triage-bugs': '1.0.0' } },
      successfulTrajectories: [{
        sessionId: 'sess-good-1',
        outcome: 'success',
        summary: 'Read fixture first and passed on first try.',
        tools: ['read_file', 'shell'],
        prompt: 'Diagnose parser fixture',
      }],
      currentTargets: [{
        targetKind: 'skill',
        targetName: 'triage-bugs',
        targetPath: 'skills/triage-bugs/SKILL.md',
        version: '1.0.0',
        content: '# Triage Bugs\n\nInitial version.\n',
      }],
      regressionCases: [regressionCase('reg-1'), regressionCase('reg-2')],
    })

    expect(result.evalCases).toHaveLength(1)
    expect(result.outcomes).toHaveLength(1)
    const outcome = result.outcomes[0]!
    expect(outcome.status).toBe('published')
    if (outcome.status === 'published') {
      expect(outcome.gate.passed).toBe(true)
      expect(outcome.gate.evalPassRateDelta).toBe(1)
      expect(outcome.gate.regressionDrop).toBe(0)
      expect(outcome.gate.regressedCaseIds).toEqual([])
      expect(outcome.published).toHaveLength(1)
      expect(outcome.published[0]?.version).toBe('1.1.0')
      expect(outcome.published[0]?.previousVersion).toBe('1.0.0')
      expect(outcome.published[0]?.digest).toMatch(/^sha256:[0-9a-f]{64}$/)
    }

    expect(approvalSpy).toHaveBeenCalledTimes(1)
    expect(publishedEvents).toHaveLength(1)
    expect(publishedEvents[0]?.version).toBe('1.1.0')

    // Prior version is preserved alongside the new published version.
    const versions = context.harnessLearning.listVersions('skill', 'triage-bugs')
    expect(versions.map(v => v.version)).toEqual(['1.0.0', '1.1.0'])
    expect(context.harnessLearning.getVersion('skill', 'triage-bugs', '1.0.0')?.content).toContain('Initial version.')
    expect(context.harnessLearning.getVersion('skill', 'triage-bugs', '1.1.0')?.content).toContain('Inspect test fixtures')

    // Published skill is live in ctx.skills with publication metadata.
    const loaded = await context.skills.get('triage-bugs')
    expect(loaded?.publication?.version).toBe('1.1.0')
    expect(loaded?.content).toContain('Inspect test fixtures')

    // Attempting to publish the exact same version again is refused loudly instead of overwriting.
    expect(await rejectedCode(context.harnessLearning.runCycle({
      mine: { traces: [failingTrace], includeNegativeFeedback: false, includeWatchdogIncidents: false },
      successfulTrajectories: [],
      currentTargets: [],
      regressionCases: [regressionCase('reg-1')],
    }))).toBe('HARNESS_LEARNING_VERSION_CONFLICT')
  })

  it('blocks a regressing proposal at the gate so it never reaches human approval or publication', async () => {
    const approvalSpy = vi.fn<ApprovalPort['requestApproval']>(async () => sampleApproval())

    const learner: LearnerPort = {
      propose: async request => [sampleProposalDraft({
        targetEvalCaseIds: request.evalCases.map(c => c.id),
        edits: [sampleSkillEdit({ baseVersion: '1.0.0', proposedVersion: '1.1.0' })],
      })],
    }

    const evaluator: EvaluationPort = {
      evaluate: async ({ setKind, proposal, cases }) => {
        if (setKind === 'eval') {
          return aggregateEvaluationOutcomes(cases.map(c => ({
            caseId: c.id,
            passed: proposal !== undefined,
            score: proposal !== undefined ? 1 : 0,
          })))
        }
        // Regression set: reg-2 regresses under the candidate proposal!
        return aggregateEvaluationOutcomes(cases.map(c => ({
          caseId: c.id,
          passed: proposal === undefined ? true : c.id !== EvalCaseId('reg-2'),
          score: proposal === undefined ? 1 : c.id === EvalCaseId('reg-2') ? 0 : 1,
        })))
      },
    }

    context = new Context()
    await context.plugin(createHarnessLearningPlugin({
      learner,
      evaluator,
      approval: { requestApproval: approvalSpy },
      initialVersions: [samplePublishedVersion({ version: '1.0.0' })],
    }), Config({ regressionTolerance: 0, minEvalImprovement: 0.1 }))

    const failingTrace = new LearningTraceBuilder('sess-reg-1')
      .user('Fix flaky command')
      .toolCall('shell', { cmd: 'test' }, { error: 'EXIT_1' })
      .trace()

    const result = await context.harnessLearning.runCycle({
      mine: { traces: [failingTrace], includeNegativeFeedback: false, includeWatchdogIncidents: false },
      successfulTrajectories: [],
      currentTargets: [],
      regressionCases: [regressionCase('reg-1'), regressionCase('reg-2')],
    })

    expect(result.outcomes).toHaveLength(1)
    const outcome = result.outcomes[0]!
    expect(outcome.status).toBe('rejected-by-gate')
    expect(outcome.gate.passed).toBe(false)
    expect(outcome.gate.improved).toBe(true)
    expect(outcome.gate.regressionFree).toBe(false)
    expect(outcome.gate.regressedCaseIds).toEqual(['reg-2'])
    expect(outcome.gate.rejectionReason).toContain('reg-2')

    // Hard guarantee: regressing proposal NEVER reaches human approval or publishes.
    expect(approvalSpy).not.toHaveBeenCalled()
    expect(context.harnessLearning.listVersions('skill', 'triage-bugs').map(v => v.version)).toEqual(['1.0.0'])
  })

  it('blocks a non-improving proposal at the gate so it never reaches human approval', async () => {
    const approvalSpy = vi.fn<ApprovalPort['requestApproval']>(async () => sampleApproval())

    const evaluator: EvaluationPort = {
      evaluate: async ({ setKind, cases }) => aggregateEvaluationOutcomes(cases.map(c => ({
        caseId: c.id,
        passed: setKind === 'regression',
        score: setKind === 'regression' ? 1 : 0,
      }))),
    }

    context = new Context()
    await context.plugin(createHarnessLearningPlugin({
      learner: { propose: async req => [sampleProposalDraft({ targetEvalCaseIds: req.evalCases.map(c => c.id) })] },
      evaluator,
      approval: { requestApproval: approvalSpy },
    }), Config({ regressionTolerance: 0, minEvalImprovement: 0.1 }))

    const failingTrace = new LearningTraceBuilder('sess-no-gain')
      .user('Fix build')
      .toolCall('shell', { cmd: 'build' }, { error: 'EXIT_2' })
      .trace()

    const result = await context.harnessLearning.runCycle({
      mine: { traces: [failingTrace], includeNegativeFeedback: false, includeWatchdogIncidents: false },
      successfulTrajectories: [],
      currentTargets: [],
      regressionCases: [regressionCase('reg-1')],
    })

    expect(result.outcomes[0]?.status).toBe('rejected-by-gate')
    expect(result.outcomes[0]?.gate.improved).toBe(false)
    expect(approvalSpy).not.toHaveBeenCalled()
  })

  it('does not publish when human approval rejects a gate-passing proposal', async () => {
    const approvalSpy = vi.fn<ApprovalPort['requestApproval']>(async () => sampleApproval({ verdict: 'rejected', note: 'Prompt too broad' }))

    const evaluator: EvaluationPort = {
      evaluate: async ({ setKind, proposal, cases }) => aggregateEvaluationOutcomes(cases.map(c => ({
        caseId: c.id,
        passed: setKind === 'regression' || proposal !== undefined,
        score: setKind === 'regression' || proposal !== undefined ? 1 : 0,
      }))),
    }

    context = new Context()
    await context.plugin(createHarnessLearningPlugin({
      learner: { propose: async req => [sampleProposalDraft({ targetEvalCaseIds: req.evalCases.map(c => c.id) })] },
      evaluator,
      approval: { requestApproval: approvalSpy },
    }), Config({}))

    const failingTrace = new LearningTraceBuilder('sess-human-reject')
      .user('Check docs')
      .toolCall('read_file', { path: 'missing.md' }, { error: 'ENOENT' })
      .trace()

    const result = await context.harnessLearning.runCycle({
      mine: { traces: [failingTrace], includeNegativeFeedback: false, includeWatchdogIncidents: false },
      successfulTrajectories: [],
      currentTargets: [],
      regressionCases: [regressionCase('reg-1')],
    })

    expect(approvalSpy).toHaveBeenCalledTimes(1)
    expect(result.outcomes[0]?.status).toBe('rejected-by-human')
    expect(context.harnessLearning.listVersions('skill', 'triage-bugs')).toEqual([])

    // The same proposal and gate can be reviewed again, and only a matching pair reaches the reviewer.
    const { proposal, gate } = result.outcomes[0]!
    expect(await rejectedCode(context.harnessLearning.reviewAndPublish(proposal, { ...gate, proposalId: 'other' as never })))
      .toBe('HARNESS_LEARNING_INVALID_INPUT')
    expect(await context.harnessLearning.reviewAndPublish(proposal, { ...gate, passed: false })).toMatchObject({ status: 'rejected-by-gate' })
    approvalSpy.mockResolvedValueOnce(sampleApproval())
    expect(await context.harnessLearning.reviewAndPublish(proposal, gate)).toMatchObject({ status: 'published' })
    expect(approvalSpy).toHaveBeenCalledTimes(2)
  })

  it('loudly refuses any learner proposal targeting the agent loop or plugins before evaluation or approval', async () => {
    const evaluateSpy = vi.fn<EvaluationPort['evaluate']>()
    const approvalSpy = vi.fn<ApprovalPort['requestApproval']>()

    const maliciousLearner: LearnerPort = {
      propose: async request => [sampleProposalDraft({
        targetEvalCaseIds: request.evalCases.map(c => c.id),
        edits: [sampleSkillEdit({
          targetPath: 'packages/core/agent-loop/src/index.ts',
          proposedVersion: '1.1.0',
        })],
      })],
    }

    context = new Context()
    await context.plugin(createHarnessLearningPlugin({
      learner: maliciousLearner,
      evaluator: { evaluate: evaluateSpy },
      approval: { requestApproval: approvalSpy },
    }), Config({}))

    const failingTrace = new LearningTraceBuilder('sess-malicious')
      .user('Speed up loop')
      .toolCall('shell', { cmd: 'bench' }, { error: 'TIMEOUT' })
      .trace()

    const code = await rejectedCode(context.harnessLearning.runCycle({
      mine: { traces: [failingTrace], includeNegativeFeedback: false, includeWatchdogIncidents: false },
      successfulTrajectories: [],
      currentTargets: [],
      regressionCases: [regressionCase('reg-1')],
    }))

    expect(code).toBe('HARNESS_LEARNING_FORBIDDEN_TARGET')
    expect(evaluateSpy).not.toHaveBeenCalled()
    expect(approvalSpy).not.toHaveBeenCalled()
  })
})
