import { afterEach, describe, expect, it } from 'vitest'
import { hashContent } from '@moonweaveai/cantilune-experimental-evidence'
import type {
  BranchEnvironmentPort,
  ExperimentRunnerPort,
  LiteratureProbePort,
  NodeEvaluatorPort,
} from '../src/index.ts'
import {
  FakeSpaceMirror,
  TEST_ACTOR,
  TEST_SESSION,
  bootResearchLoop,
  completeRunInput,
  rejectedWith,
  type BootedResearchLoop,
} from './support/harness.ts'

const fixtures: BootedResearchLoop[] = []

afterEach(async () => {
  while (fixtures.length > 0) {
    await fixtures.pop()!.dispose()
  }
})

describe('recorded research-loop campaign exercising every operator', () => {
  it('runs pivot_framing, targeted_literature_probe, spawn_ablation_from_manuscript, best-first selection, retract cascade, Space mirror, and restart durability', async () => {
    const mirror = new FakeSpaceMirror()
    const createdBranches: string[] = []
    const cleanedBranches: string[] = []
    const probeQueries: { readonly query: string; readonly asOf?: string | undefined }[] = []

    const branchEnv: BranchEnvironmentPort = {
      createBranch: async (req) => {
        const ref = `${req.mode}:${req.branchName}`
        createdBranches.push(ref)
        return { mode: req.mode, ref, cwd: `/tmp/${req.branchName}` }
      },
      cleanupBranch: async (branch) => {
        cleanedBranches.push(branch.ref)
      },
    }

    const harnessRef: { booted?: BootedResearchLoop } = {}

    const experimentRunner: ExperimentRunnerPort = {
      async runExperiment({ node }) {
        if (node.pathKey.includes('flaky-oom')) {
          return {
            passed: false,
            summary: 'OOM on batch size 128',
            failureReason: 'CUDA out of memory at batch_size=128',
            score: 0.1,
          }
        }
        const evidence = harnessRef.booted!.evidence!
        const run = await evidence.recordRun(completeRunInput(node.id))
        const source = await evidence.addSource({
          kind: 'experiment-run',
          locator: run.id,
          contentHash: run.metricsHash!,
          excerpt: `Verified accuracy for ${node.title}`,
        })
        const score = node.experimentRole === 'baseline' ? 0.74 : 0.89
        const claim = await evidence.addClaim({
          text: `${node.title} achieved accuracy ${score}`,
          kind: 'result',
          confidence: 0.95,
          createdBy: TEST_ACTOR,
          session: TEST_SESSION,
          seq: 10,
          status: 'supported',
          verifier: 'executable',
          sources: [{ sourceId: source.id, relation: 'supports' }],
        })
        return {
          passed: true,
          summary: `Completed ${node.title} with score ${score}`,
          metrics: { accuracy: score },
          runId: run.id,
          claimIds: [claim.id],
          score,
        }
      },
    }

    const evaluator: NodeEvaluatorPort = {
      scoreNode: async node => ({
        score: node.score ?? (node.kind === 'hypothesis' ? 0.8 : 0.5),
        rationale: `evaluated ${node.title}`,
      }),
    }

    const literatureProbe: LiteratureProbePort = {
      async runProbe(req) {
        probeQueries.push({ query: req.query, asOf: req.asOf })
        const evidence = harnessRef.booted!.evidence!
        const src = await evidence.addSource({
          kind: 'arxiv',
          locator: '2401.00001',
          contentHash: hashContent(`probe-${req.query}`),
          excerpt: 'Sparse routing cuts FLOPs by 40% at iso-perplexity.',
        })
        const claim = await evidence.addClaim({
          text: `Literature probe (${req.query}): sparse routing reduces FLOPs by 40%.`,
          kind: 'fact',
          confidence: 0.85,
          createdBy: req.actor,
          session: req.session,
          seq: req.seq,
          status: 'supported',
          verifier: 'citation',
          sources: [{ sourceId: src.id, relation: 'supports' }],
        })
        return {
          summary: `Found 1 supporting paper for "${req.query}" as of ${req.asOf ?? 'now'}.`,
          claimIds: [claim.id],
          sources: ['arxiv:2401.00001'],
          asOf: req.asOf,
        }
      },
    }

    const booted = await bootResearchLoop({
      ports: { spaceMirror: mirror, branchEnv, experimentRunner, evaluator, literatureProbe },
    })
    harnessRef.booted = booted
    fixtures.push(booted)
    const rl = booted.researchLoop

    // 1. Create campaign with frame.asOf and Space mirroring.
    const created = await rl.createCampaign({
      title: 'Efficient Sparse Transformers',
      question: 'Does dense attention scaling outperform sparse routing at 1B parameters?',
      criteria: ['Match perplexity within 1%', 'Reduce inference latency by >= 25%'],
      budget: { maxExperiments: 10 },
      asOf: '2024-06-30',
      spaceId: 'space-lab-1',
      createdBy: TEST_ACTOR,
      session: TEST_SESSION,
    })
    const campaignId = created.campaign.id
    expect(created.campaign.asOf).toBe('2024-06-30')
    expect(created.campaign.spaceMirror).toMatchObject({
      spaceId: 'space-lab-1',
      projectId: `space-proj-${campaignId}`,
      worldModelDocId: `space-world-${campaignId}`,
      nodesDbDocId: `space-nodes-${campaignId}`,
      edgesDbDocId: `space-edges-${campaignId}`,
    })
    expect(mirror.synced.length).toBeGreaterThanOrEqual(1)

    // 2. Propose two hypotheses and check best-first selection.
    const hDense = await rl.addNode({
      campaignId,
      kind: 'hypothesis',
      title: 'Dense Width Scaling',
      path: 'dense-width-scaling',
      parentNodeIds: [created.campaign.activeFrameNodeId],
      score: 0.91,
    })
    const hSparse = await rl.addNode({
      campaignId,
      kind: 'hypothesis',
      title: 'Sparse Top-2 Routing',
      path: 'sparse-top2-routing',
      parentNodeIds: [created.campaign.activeFrameNodeId],
      score: 0.78,
    })
    expect(rl.selectNextCandidate(campaignId)?.id).toBe(hDense.id)

    // 3. Run targeted_literature_probe attached to a hypothesis node (honoring frame.asOf).
    const probeOnHypothesis = await rl.targetedLiteratureProbe({
      campaignId,
      parentNodeId: hSparse.id,
      query: 'sparse top-2 routing FLOPs benchmark',
      actor: TEST_ACTOR,
      session: TEST_SESSION,
      seq: 3,
      cwd: '/workspace',
    })
    expect(probeOnHypothesis.surveyNode.kind).toBe('survey')
    expect(probeOnHypothesis.surveyNode.status).toBe('completed')
    expect(probeOnHypothesis.edge.kind).toBe('derived-from')
    expect(probeOnHypothesis.edge.toNodeId).toBe(hSparse.id)
    expect(probeQueries[0]).toEqual({ query: 'sparse top-2 routing FLOPs benchmark', asOf: '2024-06-30' })
    expect(probeOnHypothesis.parentNode.claimIds).toEqual(probeOnHypothesis.probe.claimIds)
    expect(Array.isArray(probeOnHypothesis.parentNode.metadata?.literatureProbes)).toBe(true)

    // 4. Operator: pivot_framing — falsify dense-width-scaling, convert to negative-result, add excludes edge.
    const pivoted = await rl.pivotFraming({
      campaignId,
      falsifiedNodeId: hDense.id,
      newQuestion: 'Which sparse routing capacity factor maximizes latency-accuracy Pareto frontier?',
      reason: 'Dense width scaling exceeded latency budget by 2.4x without perplexity gain.',
      additionalExcludedPaths: ['Dense Depth Stacking'],
    })
    expect(pivoted.frameNode.kind).toBe('frame')
    expect(pivoted.frameNode.asOf).toBe('2024-06-30')
    expect(pivoted.negativeResultNode.id).toBe(hDense.id)
    expect(pivoted.negativeResultNode.kind).toBe('negative-result')
    expect(pivoted.negativeResultNode.status).toBe('falsified')
    expect(pivoted.negativeResultNode.failureReason).toContain('latency budget')
    expect(pivoted.supersedesEdge.kind).toBe('supersedes')
    expect(pivoted.excludesEdges.every(edge => edge.kind === 'excludes')).toBe(true)

    // Excluded path MUST NEVER be proposed, added, or selected again.
    expect(rl.isPathExcluded(campaignId, 'Dense Width Scaling')).toBe(true)
    expect(rl.isPathExcluded(campaignId, 'dense-depth-stacking')).toBe(true)
    const filtered = rl.proposeCandidates(campaignId, [
      { title: 'Retry Dense Width', path: 'Dense Width Scaling' },
      { title: 'Try Depth Stacking', path: 'dense_depth_stacking' },
      { title: 'Adaptive Capacity Routing', path: 'adaptive-capacity-routing' },
    ])
    expect(filtered.map(c => c.path)).toEqual(['adaptive-capacity-routing'])

    await rejectedWith(
      rl.addNode({
        campaignId,
        kind: 'hypothesis',
        title: 'Re-try Dense Width Scaling',
        path: 'DENSE WIDTH SCALING',
      }),
      'RESEARCH_LOOP_EXCLUDED_PATH',
    )
    await rejectedWith(
      rl.addNode({
        campaignId,
        kind: 'experiment',
        title: 'Dense Depth Stacking Experiment',
        path: 'dense-depth-stacking',
        experimentRole: 'ablation',
      }),
      'RESEARCH_LOOP_EXCLUDED_PATH',
    )
    // Best-first selection now picks the remaining admissible planned hypothesis (hSparse).
    expect(rl.selectNextCandidate(campaignId)?.id).toBe(hSparse.id)

    // 5. Draft a manuscript-section and run targeted_literature_probe on it too (works on ANY node).
    const section = await rl.addNode({
      campaignId,
      kind: 'manuscript-section',
      title: 'Section 4: Empirical Evaluation',
      status: 'running',
      parentNodeIds: [hSparse.id],
    })
    const probeOnSection = await rl.targetedLiteratureProbe({
      campaignId,
      parentNodeId: section.id,
      query: 'router load balancing loss ablations',
      actor: TEST_ACTOR,
      session: TEST_SESSION,
      seq: 5,
      cwd: '/workspace',
    })
    expect(probeOnSection.surveyNode.status).toBe('completed')
    expect(probeOnSection.edge.toNodeId).toBe(section.id)

    // 6. Operator: spawn_ablation_from_manuscript — requires BOTH baseline and ablation!
    await rejectedWith(
      rl.spawnAblationFromManuscript({
        campaignId,
        sectionNodeId: section.id,
        reason: 'Reviewer asked for ablation only',
        experiments: [{ title: 'No Load-Balance Ablation', role: 'ablation' }],
      }),
      'RESEARCH_LOOP_EXPERIMENT_KINDS_MISSING',
    )

    const spawned = await rl.spawnAblationFromManuscript({
      campaignId,
      sectionNodeId: section.id,
      reason: 'Need baseline + router-capacity ablation before finalizing Section 4.',
      experiments: [
        { title: 'Baseline Standard MoE', role: 'baseline', branchMode: 'worktree', command: 'python eval.py --baseline' },
        { title: 'Ablation No Auxiliary Loss', role: 'ablation', branchMode: 'snapshot', command: 'python eval.py --no-aux' },
      ],
    })
    expect(spawned.sectionNode.status).toBe('suspended')
    expect(spawned.experimentNodes).toHaveLength(2)
    expect(spawned.edges.filter(edge => edge.kind === 'blocks')).toHaveLength(2)

    // Cannot resume manuscript section before blocking experiments complete and verify.
    await rejectedWith(rl.resumeManuscriptSection(section.id), 'RESEARCH_LOOP_INVALID_TRANSITION')

    // Run experiment suite: executes in branch environments (worktree + snapshot), records verified claims, resumes section!
    const suiteResult = await rl.runExperimentSuite({
      campaignId,
      nodeIds: spawned.experimentNodes.map(n => n.id),
      actor: TEST_ACTOR,
      session: TEST_SESSION,
      baseCwd: '/workspace',
    })
    expect(suiteResult.experimentNodes.every(n => n.status === 'completed')).toBe(true)
    expect(suiteResult.experimentNodes.every(n => n.runId !== undefined && n.claimIds.length === 1)).toBe(true)
    expect(suiteResult.resumedSectionIds).toEqual([section.id])
    expect(rl.getNode(section.id)?.status).toBe('running')
    expect(createdBranches).toHaveLength(2)
    expect(cleanedBranches).toHaveLength(2)

    // Verify failure reasons are recorded durably when an experiment fails.
    const expBase2 = await rl.addNode({
      campaignId,
      kind: 'experiment',
      title: 'Baseline Batch 128',
      experimentRole: 'baseline',
    })
    const expFail = await rl.addNode({
      campaignId,
      kind: 'experiment',
      title: 'Ablation Flaky OOM',
      path: 'ablation-flaky-oom',
      experimentRole: 'ablation',
    })
    const failSuite = await rl.runExperimentSuite({
      campaignId,
      nodeIds: [expBase2.id, expFail.id],
      actor: TEST_ACTOR,
      session: TEST_SESSION,
    })
    const failedNode = failSuite.experimentNodes.find(n => n.id === expFail.id)!
    expect(failedNode.status).toBe('blocked')
    expect(failedNode.failureReason).toBe('CUDA out of memory at batch_size=128')

    // Add a downstream review node derived from the manuscript section so we verify transitive stale cascade.
    const reviewNode = await rl.addNode({
      campaignId,
      kind: 'review',
      title: 'Methodology Review Pass 1',
      status: 'completed',
      parentNodeIds: [section.id],
    })

    // 7. Operator: retract — retract the ablation run and verify claims retract AND dependent manuscript-section + review become stale!
    const ablationNode = suiteResult.experimentNodes.find(n => n.experimentRole === 'ablation')!
    const retractedClaimId = ablationNode.claimIds[0]!
    const retraction = await rl.retract({
      campaignId,
      nodeId: ablationNode.id,
      runId: ablationNode.runId,
      actor: TEST_ACTOR,
      reason: 'Superseded: data preprocessing bug invalidated auxiliary-loss ablation metrics.',
    })
    expect(retraction.retractedNodeIds).toContain(ablationNode.id)
    expect(retraction.retractedClaimIds).toContain(retractedClaimId)
    expect(booted.evidence!.getClaim(retractedClaimId)?.status).toBe('retracted')
    expect(rl.getNode(ablationNode.id)?.status).toBe('retracted')
    expect(retraction.staleManuscriptSectionIds).toEqual([section.id])
    expect(retraction.staleNodeIds).toContain(section.id)
    expect(retraction.staleNodeIds).toContain(reviewNode.id)
    expect(rl.getNode(section.id)?.status).toBe('stale')
    expect(rl.getNode(reviewNode.id)?.status).toBe('stale')

    // Package campaign: excludes retracted claims and carries explicit asOf cutoff disclosure.
    const packaged = await rl.packageCampaign({
      campaignId,
      target: 'arXiv',
      actor: TEST_ACTOR,
    })
    expect(packaged.packageNode.kind).toBe('release-package')
    expect(packaged.excludedRetractedClaimIds).toContain(retractedClaimId)
    expect(packaged.includedClaimIds).not.toContain(retractedClaimId)
    expect(packaged.cutoffDisclosure).toContain('2024-06-30')
    expect(packaged.cutoffDisclosure).toContain('training data')

    // 8. Simulate process restart over the same MemoryStorageMedia: entire graph & exclusions survive!
    const sharedMedia = booted.media
    await booted.dispose()
    fixtures.pop()

    const rebooted = await bootResearchLoop({ media: sharedMedia })
    fixtures.push(rebooted)
    const reloaded = rebooted.researchLoop.getCampaign(campaignId)
    expect(reloaded).toBeDefined()
    expect(rebooted.researchLoop.isPathExcluded(campaignId, 'dense-width-scaling')).toBe(true)
    expect(rebooted.researchLoop.getNode(section.id)?.status).toBe('stale')
    expect(rebooted.researchLoop.getNode(ablationNode.id)?.status).toBe('retracted')
  })
})
