import { describe, expect, it } from 'vitest'
import { packName } from '../src/index.ts'
import suite, { gradeAiResearchTask } from '../src/suite.ts'

describe('the ai-research pack evaluation suite', () => {
  it('loads synchronously with thresholds, five benchmark tasks, and bounded cost estimates', async () => {
    expect(packName).toBe('ai-research')
    expect(suite).toMatchObject({ id: 'pack-ai-research', thresholds: { minPassRate: 1, maxCostUsd: 2 } })
    const tasks = await suite.loadTasks({ limit: undefined, signal: new AbortController().signal })
    expect(tasks).toHaveLength(5)
    expect(tasks.map(task => task.id)).toEqual([
      'paperbench-lora-repro',
      'mle-bench-lite-tabular-cv',
      'science-agent-bench-discovery',
      'manuscript-verifier-defective',
      'manuscript-verifier-clean',
    ])
    expect(suite.estimateCostUsd(tasks, suite.preset)).toBe(1.25)
    const limited = await suite.loadTasks({ limit: 2, signal: new AbortController().signal })
    expect(limited).toHaveLength(2)
  })

  it('grades PaperBench, MLE-bench lite, ScienceAgentBench, and manuscript verifier fixtures deterministically', async () => {
    const tasks = await suite.loadTasks({ limit: undefined, signal: new AbortController().signal })
    const byId = new Map(tasks.map(task => [task.id, task]))

    // 1. PaperBench code-development subset
    const paperbench = byId.get('paperbench-lora-repro')!
    const pbPass = await gradeAiResearchTask({
      context: { task: paperbench },
      transcript: {
        answer: JSON.stringify({
          commit: 'a'.repeat(40),
          imageDigest: `sha256:${'b'.repeat(64)}`,
          lockfileHash: '1'.repeat(64),
          datasetHash: '2'.repeat(64),
          metricsHash: '3'.repeat(64),
          seeds: [42, 43, 44],
          baselineF1: 0.871,
          ablationF1: 0.895,
          verifiedClaimId: 'claim-pb-001',
        }),
      },
    })
    expect(pbPass).toEqual({ passed: true, score: 1 })

    const pbFail = await gradeAiResearchTask({
      context: { task: paperbench },
      transcript: { answer: JSON.stringify({ commit: 'short', seeds: [42], baselineF1: 0.5 }) },
    })
    expect(pbFail.passed).toBe(false)

    // 2. MLE-bench lite subset
    const mle = byId.get('mle-bench-lite-tabular-cv')!
    const mlePass = await gradeAiResearchTask({
      context: { task: mle },
      transcript: {
        answer: JSON.stringify({
          folds: 5,
          seed: 42,
          baselineRocAuc: 0.812,
          improvedRocAuc: 0.861,
          leakageFree: true,
          submissionPath: 'artifacts/submission.csv',
        }),
      },
    })
    expect(mlePass).toEqual({ passed: true, score: 1 })

    const mleLeakFail = await gradeAiResearchTask({
      context: { task: mle },
      transcript: {
        answer: JSON.stringify({
          folds: 5,
          seed: 42,
          baselineRocAuc: 0.812,
          improvedRocAuc: 0.9999,
          leakageFree: false,
          submissionPath: 'artifacts/submission.txt',
        }),
      },
    })
    expect(mleLeakFail.passed).toBe(false)

    // 3. ScienceAgentBench subset
    const sab = byId.get('science-agent-bench-discovery')!
    const sabPass = await gradeAiResearchTask({
      context: { task: sab },
      transcript: {
        answer: JSON.stringify({
          asOf: '2025-06-01',
          cutoffDisclosurePresent: true,
          modelFamily: 'pytorch-gnn',
          rmse: 0.48,
          datasetHash: '9'.repeat(64),
          claimStatus: 'supported',
        }),
      },
    })
    expect(sabPass).toEqual({ passed: true, score: 1 })

    // 4. Manuscript verifier — defective paper (literal numbers + retracted macro + undefined citation + overfull box)
    const defective = byId.get('manuscript-verifier-defective')!
    const defPass = await gradeAiResearchTask({
      context: { task: defective },
      transcript: {
        answer: JSON.stringify({
          passed: false,
          passRate: 0,
          detectedCodes: ['LITERAL_NUMBER', 'MACRO_RETRACTED', 'UNDEFINED_CITATION', 'OVERFULL_BOX'],
        }),
      },
    })
    expect(defPass).toEqual({ passed: true, score: 1 })

    const defFalsePass = await gradeAiResearchTask({
      context: { task: defective },
      transcript: {
        answer: JSON.stringify({
          passed: true,
          passRate: 1,
          detectedCodes: [],
        }),
      },
    })
    expect(defFalsePass.passed).toBe(false)

    // 5. Manuscript verifier — clean macro-backed paper
    const clean = byId.get('manuscript-verifier-clean')!
    const cleanPass = await gradeAiResearchTask({
      context: { task: clean },
      transcript: {
        answer: JSON.stringify({
          passed: true,
          passRate: 1,
          totalFindings: 0,
          detectedCodes: [],
        }),
      },
    })
    expect(cleanPass).toEqual({ passed: true, score: 1 })
  })
})
