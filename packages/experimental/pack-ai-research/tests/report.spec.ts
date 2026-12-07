import { ClaimId, ContentHash, EvidenceActorId, RunId } from '@moonweaveai/cantilune-experimental-evidence'
import type { VerifierService, VerifyResult } from '@moonweaveai/cantilune-experimental-verify'
import { SessionId } from '@moonweaveai/cantilune-session'
import { describe, expect, it, vi } from 'vitest'
import { resolveAiResearchConfig } from '../src/config.ts'
import {
  checkManuscriptOffline,
  generateExperimentReport,
  validateReproducibilityTuple,
  verifyManuscript,
  type ReproducibilityTupleInput,
} from '../src/report.ts'

const COMPLETE_TUPLE: ReproducibilityTupleInput = {
  run: {
    commit: 'a'.repeat(40),
    imageDigest: `sha256:${'b'.repeat(64)}`,
    lockfileHash: ContentHash('1'.repeat(64)),
    seed: '42',
    command: 'pixi run -e cpu python train.py --seed 42',
    datasetHash: ContentHash('2'.repeat(64)),
    metricsHash: ContentHash('3'.repeat(64)),
    startedAt: 1_700_000_000_000,
    endedAt: 1_700_000_120_000,
  },
  mlflow: {
    mlflowRunId: 'mlflow-run-abc123',
    experimentName: 'lora-sst2',
    trackingUri: 'file:///cache/mlflow',
  },
  dvc: {
    stage: 'train',
    dvcLockHash: '4'.repeat(64),
  },
}

describe('experiment report, reproducibility validation, and manuscript verification', () => {
  const spec = resolveAiResearchConfig({
    overfullBoundPt: 5,
    allowUnverifiedMacros: false,
    minManuscriptPassRate: 1,
    requiredVenueStyleFiles: ['neurips_2025.sty'],
    maxManuscriptPages: 9,
  })

  it('validates complete MLflow/DVC reproducibility tuples and flags defects', () => {
    const ok = validateReproducibilityTuple(COMPLETE_TUPLE)
    expect(ok.valid).toBe(true)
    expect(ok.missingFields).toEqual([])
    expect(ok.issues).toEqual([])

    const broken = validateReproducibilityTuple({
      run: {
        commit: 'not-a-sha',
        imageDigest: 'latest',
        seed: '42',
        command: 'python train.py',
        startedAt: 200,
        endedAt: 100,
      },
      mlflow: {
        mlflowRunId: '',
        experimentName: 'exp',
        trackingUri: '',
      },
      dvc: {
        stage: '',
        dvcLockHash: 'short',
      },
    })
    expect(broken.valid).toBe(false)
    expect(broken.missingFields).toContain('lockfileHash')
    expect(broken.missingFields).toContain('datasetHash')
    expect(broken.missingFields).toContain('metricsHash')
    const codes = new Set(broken.issues.map(issue => issue.code))
    expect(codes.has('INVALID_COMMIT')).toBe(true)
    expect(codes.has('INVALID_IMAGE_DIGEST')).toBe(true)
    expect(codes.has('INVALID_TIMESTAMPS')).toBe(true)
    expect(codes.has('INVALID_MLFLOW_TRACE')).toBe(true)
    expect(codes.has('INVALID_DVC_TRACE')).toBe(true)
  })

  it('generates evidence-backed reports, emits LaTeX macros, and excludes retracted/incomplete runs', () => {
    const report = generateExperimentReport({
      title: 'LoRA Rank Ablation Report',
      hypothesis: 'Increasing adapter rank from 8 to 16 improves validation F1.',
      primaryMetric: 'val_f1',
      asOf: '2025-06-01',
      precision: 4,
      observations: [
        {
          variant: 'baseline',
          role: 'baseline',
          metric: 'val_f1',
          value: 0.87,
          seed: 42,
          runId: RunId('run-b1'),
          claimId: ClaimId('claim-b1'),
          claimStatus: 'supported',
          reproducibility: COMPLETE_TUPLE,
        },
        {
          variant: 'baseline',
          role: 'baseline',
          metric: 'val_f1',
          value: 0.874,
          seed: 43,
          runId: RunId('run-b2'),
          claimId: ClaimId('claim-b2'),
          claimStatus: 'supported',
          reproducibility: COMPLETE_TUPLE,
        },
        {
          variant: 'rank-16',
          role: 'ablation',
          metric: 'val_f1',
          value: 0.894,
          seed: 42,
          runId: RunId('run-a1'),
          claimId: ClaimId('claim-a1'),
          claimStatus: 'supported',
          reproducibility: COMPLETE_TUPLE,
        },
        {
          variant: 'retracted-run',
          role: 'ablation',
          metric: 'val_f1',
          value: 0.99,
          seed: 42,
          runId: RunId('run-bad1'),
          claimId: ClaimId('claim-retracted'),
          claimStatus: 'retracted',
          reproducibility: COMPLETE_TUPLE,
        },
        {
          variant: 'incomplete-tuple',
          role: 'ablation',
          metric: 'val_f1',
          value: 0.95,
          seed: 42,
          runId: RunId('run-bad2'),
          claimId: ClaimId('claim-inc'),
          claimStatus: 'supported',
          reproducibility: { run: { seed: '42', command: 'python train.py' } },
        },
      ],
    })

    expect(report.verifiedClaimIds).toEqual([ClaimId('claim-b1'), ClaimId('claim-b2'), ClaimId('claim-a1')])
    expect(report.excludedObservations).toHaveLength(2)
    expect(report.cutoffDisclosure).toContain('2025-06-01')
    expect(report.summaries).toHaveLength(2)

    const baselineRow = report.summaries.find(row => row.variant === 'baseline')
    const ablationRow = report.summaries.find(row => row.variant === 'rank-16')
    expect(baselineRow?.mean).toBeCloseTo(0.872, 6)
    expect(ablationRow?.deltaFromBaseline).toBeCloseTo(0.022, 6)
    expect(report.latexMacros).toContain(`\\newcommand{\\${baselineRow?.macroName ?? ''}}{0.8720}`)
    expect(report.macroClaims[baselineRow?.macroName ?? '']).toBe('claim-b1')
    expect(report.markdown).toContain('## Verified Results')
    expect(report.markdown).toContain('## Excluded Runs')
  })

  it('checks manuscripts offline with latex-claim-consistency and latex-compile-log', async () => {
    const clean = await checkManuscriptOffline(
      {
        claimsArtifact: {
          files: [{
            label: 'paper.tex',
            text: '\\begin{abstract}Score is \\metricScore.\\end{abstract}\\begin{tabular}{lr}Ours & \\metricScore \\\\\\end{tabular}',
          }],
          generated: [{ label: 'generated/metrics.tex', text: '\\newcommand{\\metricScore}{0.8940}' }],
          claims: { metricScore: 'claim-ok' },
        },
        compileLogArtifact: {
          log: {
            label: 'paper.log',
            text: '(/usr/share/texlive/neurips_2025.sty)\nOutput written on paper.pdf (8 pages, 120000 bytes).\n',
          },
          requiredStyleFiles: ['neurips_2025.sty'],
        },
      },
      { 'claim-ok': 'supported' },
      spec,
    )
    expect(clean.passed).toBe(true)
    expect(clean.passRate).toBe(1)
    expect(clean.totalFindings).toBe(0)

    const defective = await checkManuscriptOffline(
      {
        claimsArtifact: {
          files: [{
            label: 'paper.tex',
            text: '\\begin{abstract}We get 92.3 accuracy.\\end{abstract}\\begin{tabular}{lr}Ours & 88.1 \\\\\\end{tabular}',
          }],
          generated: [],
          claims: {},
        },
        compileLogArtifact: {
          log: {
            label: 'paper.log',
            text: "LaTeX Warning: Citation `missing2026' on page 1 undefined on input line 12.\nOutput written on paper.pdf (11 pages, 120000 bytes).\n",
          },
          requiredStyleFiles: ['neurips_2025.sty'],
        },
      },
      {},
      spec,
    )
    expect(defective.passed).toBe(false)
    expect(defective.passRate).toBe(0)
    const codes = new Set(defective.checks.flatMap(check => check.findings.map(finding => finding.code)))
    expect(codes.has('LITERAL_NUMBER')).toBe(true)
    expect(codes.has('UNDEFINED_CITATION')).toBe(true)
    expect(codes.has('TOO_MANY_PAGES')).toBe(true)
    expect(codes.has('STYLE_FILE_NOT_LOADED')).toBe(true)
  })

  it('delegates verifyManuscript to ctx.verifiers.verifyDetailed and records claim ids', async () => {
    const verifyDetailed = vi.fn(async (kind: string): Promise<VerifyResult> => ({
      claimId: ClaimId(`claim-${kind}`),
      verifier: kind,
      status: 'supported',
      confidence: 1,
      findings: [],
    }))
    const verifiers: Pick<VerifierService, 'verifyDetailed'> = { verifyDetailed }

    const result = await verifyManuscript(
      verifiers,
      {
        claimsArtifact: { files: [{ label: 'paper.tex', text: '' }], generated: [], claims: {} },
        compileLogArtifact: { log: { label: 'paper.log', text: '' }, requiredStyleFiles: [] },
      },
      spec,
      {
        createdBy: { kind: 'system', id: EvidenceActorId('test') },
        session: SessionId('sess-1'),
        seq: 1,
        cwd: '.',
      },
    )

    expect(result.passed).toBe(true)
    expect(result.passRate).toBe(1)
    expect(verifyDetailed).toHaveBeenCalledTimes(2)
    expect(result.checks[0]?.claimId).toBe(ClaimId('claim-latex-claim-consistency'))
    expect(result.checks[1]?.claimId).toBe(ClaimId('claim-latex-compile-log'))
  })
})
