import { ContentHash, RunId, type EvidenceRunRecord, type RunInput } from '@moonweaveai/cantilune-experimental-evidence'
import { CampaignId, CampaignNodeId, type SpawnAblationInput, type SpawnAblationResult } from '@moonweaveai/cantilune-experimental-research-loop'
import { describe, expect, it, vi } from 'vitest'
import {
  buildEvidenceRunInput,
  dispatchAblationGrid,
  planAblationGrid,
  recordAblationEvidenceRun,
  toSpawnAblationInput,
} from '../src/ablation.ts'
import { resolveAiResearchConfig } from '../src/config.ts'
import { PackAiResearchError } from '../src/errors.ts'

const COMMIT = 'a'.repeat(40)
const DIGEST = `sha256:${'b'.repeat(64)}`
const HASH_LOCK = ContentHash('1'.repeat(64))
const HASH_DATA = ContentHash('2'.repeat(64))
const HASH_METRICS = ContentHash('3'.repeat(64))

describe('ablation grid planner and bridges', () => {
  const spec = resolveAiResearchConfig({
    defaultSeeds: [42, 43],
    maxAblationRuns: 20,
    maxExperimentCostUsd: 10,
    defaultBranchMode: 'worktree',
  })

  it('expands one-at-a-time baseline plus ablation variants across seeds with ExperimentSpec bridge', () => {
    const plan = planAblationGrid({
      name: 'LoRA Rank & Dropout Study',
      baseline: { rank: 8, dropout: 0.1 },
      factors: {
        rank: [8, 16, 32],
        dropout: [0.0, 0.2],
      },
      commandTemplate: 'pixi run -e cpu python train.py --rank {rank} --dropout {dropout} --seed {seed}',
      estimatedCostPerRunUsd: 0.5,
      mlflowExperiment: 'lora-sst2',
    }, spec)

    // 1 baseline + 2 distinct rank ablations (16, 32) + 2 distinct dropout ablations (0, 0.2) = 5 variants x 2 seeds = 10 runs
    expect(plan.strategy).toBe('one-at-a-time')
    expect(plan.seeds).toEqual([42, 43])
    expect(plan.baselineRunCount).toBe(2)
    expect(plan.ablationRunCount).toBe(8)
    expect(plan.totalRuns).toBe(10)
    expect(plan.estimatedTotalCostUsd).toBe(5)
    expect(plan.experimentSpecs).toHaveLength(10)

    const baselineSpecs = plan.experimentSpecs.filter(entry => entry.role === 'baseline')
    const ablationSpecs = plan.experimentSpecs.filter(entry => entry.role === 'ablation')
    expect(baselineSpecs).toHaveLength(2)
    expect(ablationSpecs).toHaveLength(8)
    expect(baselineSpecs[0]?.command).toBe('pixi run -e cpu python train.py --rank 8 --dropout 0.1 --seed 42')
    expect(baselineSpecs[0]?.branchMode).toBe('worktree')
    expect(baselineSpecs[0]?.params?.['mlflowExperiment']).toBe('lora-sst2')
  })

  it('supports full-factorial expansion and deduplicates the baseline cell', () => {
    const plan = planAblationGrid({
      name: 'Full Grid',
      baseline: { lr: 1e-4, wd: 0.01 },
      factors: { lr: [3e-4], wd: [0.1] },
      strategy: 'full-factorial',
      seeds: [7],
      commandTemplate: 'python run.py --lr {lr} --wd {wd} --seed {seed}',
      estimatedCostPerRunUsd: 1,
      branchMode: 'snapshot',
    }, spec)

    // 2 lr values x 2 wd values = 4 variants (1 baseline + 3 ablations) x 1 seed
    expect(plan.totalRuns).toBe(4)
    expect(plan.baselineRunCount).toBe(1)
    expect(plan.ablationRunCount).toBe(3)
    expect(plan.entries.every(entry => entry.branchMode === 'snapshot')).toBe(true)
  })

  it('fails loudly when ablation factors add no variant beyond baseline or template placeholders are unresolved', () => {
    expect(() => planAblationGrid({
      name: 'No-Op Ablation',
      baseline: { rank: 8 },
      factors: { rank: [8] },
      commandTemplate: 'python train.py --rank {rank} --seed {seed}',
      estimatedCostPerRunUsd: 0.5,
    }, spec)).toThrow(PackAiResearchError)

    expect(() => planAblationGrid({
      name: 'Bad Placeholder',
      baseline: { rank: 8 },
      factors: { rank: [16] },
      commandTemplate: 'python train.py --rank {rank} --lr {missing_lr} --seed {seed}',
      estimatedCostPerRunUsd: 0.5,
    }, spec)).toThrow(/missing_lr/u)
  })

  it('enforces maxAblationRuns and maxExperimentCostUsd budget caps', () => {
    try {
      planAblationGrid({
        name: 'Too Many Runs',
        baseline: { a: 1 },
        factors: { a: [2, 3, 4, 5, 6, 7, 8, 9, 10, 11] },
        seeds: [1, 2, 3],
        commandTemplate: 'python train.py --a {a} --seed {seed}',
        estimatedCostPerRunUsd: 0.1,
      }, spec)
      expect.fail('expected ABLATION_BUDGET_EXCEEDED')
    } catch (error: unknown) {
      expect(error).toBeInstanceOf(PackAiResearchError)
      expect((error as PackAiResearchError).code).toBe('ABLATION_BUDGET_EXCEEDED')
    }

    try {
      planAblationGrid({
        name: 'Over Dollar Budget',
        baseline: { a: 1 },
        factors: { a: [2, 3] },
        seeds: [1, 2],
        commandTemplate: 'python train.py --a {a} --seed {seed}',
        estimatedCostPerRunUsd: 3,
      }, spec)
      expect.fail('expected ABLATION_BUDGET_EXCEEDED')
    } catch (error: unknown) {
      expect(error).toBeInstanceOf(PackAiResearchError)
      expect((error as PackAiResearchError).code).toBe('ABLATION_BUDGET_EXCEEDED')
    }
  })

  it('bridges planned matrices into research-loop spawnAblationFromManuscript and evidence recordRun', async () => {
    const plan = planAblationGrid({
      name: 'Adapter Ablation',
      baseline: { rank: 8 },
      factors: { rank: [16] },
      seeds: [42],
      commandTemplate: 'python train.py --rank {rank} --seed {seed}',
      estimatedCostPerRunUsd: 1,
    }, spec)

    const spawnPayload = toSpawnAblationInput({
      campaignId: CampaignId('camp-1'),
      sectionNodeId: CampaignNodeId('node-sec-1'),
      reason: 'Reviewer requested rank=16 ablation against rank=8 baseline',
      plan,
    })
    expect(spawnPayload.experiments).toHaveLength(2)

    const spawnMock = vi.fn(async (_input: SpawnAblationInput): Promise<SpawnAblationResult> => ({
      sectionNode: {} as SpawnAblationResult['sectionNode'],
      experimentNodes: [],
      edges: [],
    }))
    await dispatchAblationGrid({ spawnAblationFromManuscript: spawnMock }, {
      campaignId: CampaignId('camp-1'),
      sectionNodeId: CampaignNodeId('node-sec-1'),
      reason: 'Need ablation table',
      plan,
    })
    expect(spawnMock).toHaveBeenCalledTimes(1)
    expect(spawnMock.mock.calls[0]?.[0].experiments[0]?.role).toBe('baseline')
    expect(spawnMock.mock.calls[0]?.[0].experiments[1]?.role).toBe('ablation')

    const entry = plan.entries[0]
    expect(entry).toBeDefined()
    if (entry === undefined) return

    const metadata = {
      commit: COMMIT,
      imageDigest: DIGEST,
      lockfileHash: HASH_LOCK,
      datasetHash: HASH_DATA,
      metricsHash: HASH_METRICS,
      startedAt: 1_700_000_000_000,
      endedAt: 1_700_000_060_000,
    }
    const runInput = buildEvidenceRunInput(entry, metadata)
    expect(runInput.seed).toBe('42')
    expect(runInput.command).toBe('python train.py --rank 8 --seed 42')

    const recordRun = vi.fn(async (input: RunInput): Promise<EvidenceRunRecord> => ({
      id: RunId('run-1'),
      ...input,
    }))
    const recorded = await recordAblationEvidenceRun({ recordRun }, entry, metadata)
    expect(recorded.id).toBe(RunId('run-1'))
    expect(recorded.metricsHash).toBe(HASH_METRICS)
  })
})
