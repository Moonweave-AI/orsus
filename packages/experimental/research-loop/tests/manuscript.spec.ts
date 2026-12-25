import { afterEach, describe, expect, it } from 'vitest'
import { AttachmentId } from '@moonweaveai/orsus-attachment'
import type { LookRequest, LookResult, RenderRequest, RenderResult, RenderService } from '@moonweaveai/orsus-experimental-render'
import { Config as VerifyConfig, createVerifyPlugin } from '@moonweaveai/orsus-experimental-verify'
import { SkillRegistry } from '@moonweaveai/orsus-skill'
import {
  Config,
  MANUSCRIPT_POLISH_STAGES,
  MANUSCRIPT_REVIEWER_ROLES,
  MANUSCRIPT_VENUE_IDS,
  VENUE_SKILL_NAMES,
  VENUE_TEMPLATES,
  buildReviewerPrompt,
  createSubagentReviewerPort,
  createSubprocessCompilerPort,
  loadAllVenueSkills,
  type ManuscriptCompileRequest,
  type ManuscriptCompilerPort,
  type ManuscriptFilePort,
  type ManuscriptPageVisualJudgePort,
  type ManuscriptReviewerPort,
  type ManuscriptReviewerRole,
  type ManuscriptSubagentStarter,
  type ReviewerModelRoute,
  type ReviewerRoleSpec,
  type VenueConfigEntry,
  type VenueTemplateInput,
} from '../src/index.ts'
import {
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

/** Recording in-memory RenderService stub tracking every `render('pdf-page')` and `look` call. */
class FakeRenderService implements RenderService {
  readonly renderCalls: RenderRequest[] = []
  readonly lookCalls: LookRequest[] = []

  resolve(request: RenderRequest): never {
    throw new Error(`unexpected resolve call for ${request.kind}`)
  }

  render(request: RenderRequest): Promise<RenderResult> {
    this.renderCalls.push(request)
    const pages = request.options?.pages ?? [1]
    return Promise.resolve({
      kind: request.kind,
      sourcePath: request.source,
      outputs: pages.map(page => ({
        path: `.renders/${request.source}-p${page}.png`,
        format: 'png' as const,
        bytes: 4096,
        page,
        attachment: {
          kind: 'image' as const,
          ref: {
            attachmentId: AttachmentId(`att-render-${request.source}-p${page}`),
            mediaType: 'image/png' as const,
            bytes: 4096,
            width: 1200,
            height: 1600,
          },
        },
      })),
    })
  }

  look(request: LookRequest): Promise<LookResult> {
    this.lookCalls.push(request)
    return Promise.resolve({
      kind: 'pdf-page',
      target: request.target,
      fullWidth: 1200,
      fullHeight: 1600,
      cropped: false,
      image: {
        attachmentId: AttachmentId(`att-look-${request.target}`),
        mediaType: 'image/png',
        bytes: 4096,
        width: 1200,
        height: 1600,
      },
    })
  }

  registerWorld(): () => void {
    return () => {}
  }
}

function cleanTexLog(styleFile: string, pages: number): string {
  return [
    'This is pdfTeX, Version 3.141592653 (TeX Live 2025)',
    `(/usr/share/texlive/texmf-dist/tex/latex/venue/${styleFile})`,
    `Output written on main.pdf (${pages} pages, 184320 bytes).`,
  ].join('\n')
}

async function seedVerifiedClaims(booted: BootedResearchLoop) {
  const evidence = booted.evidence!
  const baselineRun = await evidence.recordRun(completeRunInput('baseline-seed-1'))
  const baselineSrc = await evidence.addSource({
    kind: 'experiment-run',
    locator: baselineRun.id,
    contentHash: baselineRun.metricsHash!,
    excerpt: 'Dense baseline accuracy 74.2%',
  })
  const baselineClaim = await evidence.addClaim({
    text: 'Dense baseline achieved 74.2% accuracy.',
    kind: 'result',
    confidence: 0.96,
    createdBy: TEST_ACTOR,
    session: TEST_SESSION,
    seq: 1,
    status: 'supported',
    verifier: 'executable',
    sources: [{ sourceId: baselineSrc.id, relation: 'supports' }],
  })

  const sparseRun = await evidence.recordRun(completeRunInput('sparse-seed-1'))
  const sparseSrc = await evidence.addSource({
    kind: 'experiment-run',
    locator: sparseRun.id,
    contentHash: sparseRun.metricsHash!,
    excerpt: 'Sparse top-2 routing accuracy 89.4%',
  })
  const sparseClaim = await evidence.addClaim({
    text: 'Sparse top-2 routing achieved 89.4% accuracy.',
    kind: 'result',
    confidence: 0.98,
    createdBy: TEST_ACTOR,
    session: TEST_SESSION,
    seq: 2,
    status: 'supported',
    verifier: 'executable',
    sources: [{ sourceId: sparseSrc.id, relation: 'supports' }],
  })

  return { baselineRun, baselineClaim, sparseRun, sparseClaim }
}

async function mountVerifiersAndRender(booted: BootedResearchLoop): Promise<FakeRenderService> {
  await booted.ctx.plugin(createVerifyPlugin({}), VerifyConfig({ overfullBoundPt: 5 }))
  const fakeRender = new FakeRenderService()
  booted.ctx.provide('render', fakeRender)
  return fakeRender
}

describe('S6-6 manuscript pipeline and polish loop', () => {
  it('loads, validates, and registers all 7 bundled venue style skills on ctx.skills', async () => {
    const booted = await bootResearchLoop()
    fixtures.push(booted)

    // Verify typed venue registry exposes all 7 required venues with complete metadata.
    expect(Object.keys(booted.researchLoop.venueTemplates).sort()).toEqual([...MANUSCRIPT_VENUE_IDS].sort())
    for (const venueId of MANUSCRIPT_VENUE_IDS) {
      const spec = booted.researchLoop.venueTemplates[venueId]
      expect(spec.skillName).toBe(`venue-${venueId}`)
      expect(spec.maxMainPages).toBeGreaterThan(0)
      expect(['single', 'double']).toContain(spec.columnMode)
      expect(spec.requiredStyleFiles.length).toBeGreaterThan(0)
      expect(spec.citationMacros.length).toBeGreaterThan(0)
      expect(VENUE_TEMPLATES[venueId]).toEqual(spec)
    }

    // Verify all 7 SKILL.md files parse cleanly in Agent Skills format.
    const loadedSkills = loadAllVenueSkills()
    expect(loadedSkills.map(skill => skill.name)).toEqual([...VENUE_SKILL_NAMES])
    for (const skill of loadedSkills) {
      expect(skill.description.length).toBeGreaterThan(20)
      expect(skill.content).toContain('render(pdf-page)')
      expect(skill.source).toBe('bundled')
    }

    // Mount SkillRegistry and verify all 7 venue skills register automatically on ctx.skills.
    await booted.ctx.plugin(SkillRegistry, {})
    const catalog = await booted.ctx.skills.list()
    const registeredNames = catalog.map(item => item.name)
    for (const expectedName of VENUE_SKILL_NAMES) {
      expect(registeredNames).toContain(expectedName)
      const full = await booted.ctx.skills.get(expectedName)
      expect(full).toBeDefined()
      expect(full?.content.length).toBeGreaterThan(100)
    }
  })

  it('generates deterministic claim-backed macros and table fragments, and refuses unverified or retracted claims', async () => {
    const writtenFiles = new Map<string, string>()
    const filePort: ManuscriptFilePort = {
      readText: path => Promise.resolve(writtenFiles.get(path) ?? ''),
      writeText: (path, content) => {
        writtenFiles.set(path, content)
        return Promise.resolve()
      },
    }

    const booted = await bootResearchLoop({ ports: { manuscriptFiles: filePort } })
    fixtures.push(booted)
    const { baselineRun, baselineClaim, sparseRun, sparseClaim } = await seedVerifiedClaims(booted)

    // Emit macros + table in reversed order to prove deterministic sorting.
    const generated = await booted.researchLoop.generateManuscriptMacros({
      macros: [
        { macroName: 'claimSparseAcc', claimId: sparseClaim.id, value: '89.4\\%', description: 'sparse top-2 accuracy' },
        { macroName: 'claimBaselineAcc', claimId: baselineClaim.id, value: '74.2\\%', description: 'dense baseline accuracy' },
      ],
      tables: [
        {
          id: 'main-results',
          caption: 'Main accuracy comparison across routing strategies.',
          label: 'tab:main-results',
          columns: ['Method', 'Accuracy'],
          rows: [
            { label: 'Dense Baseline', cells: [{ macroName: 'claimBaselineAcc' }] },
            { label: 'Sparse Top-2', cells: [{ macroName: 'claimSparseAcc', emphasis: 'bold' }] },
          ],
        },
      ],
      cwd: '/workspace/paper',
      writeFiles: true,
    })

    expect(generated.entries.map(e => e.macroName)).toEqual(['claimBaselineAcc', 'claimSparseAcc'])
    expect(generated.claimsMap).toEqual({
      claimBaselineAcc: baselineClaim.id,
      claimSparseAcc: sparseClaim.id,
    })
    expect(generated.writtenPaths).toEqual([
      'generated/macros.tex',
      'generated/table-main-results.tex',
    ])

    const macrosTex = writtenFiles.get('generated/macros.tex')!
    expect(macrosTex).toContain(`% claim=${baselineClaim.id} run=${baselineRun.id}`)
    expect(macrosTex).toContain('\\newcommand{\\claimBaselineAcc}{74.2\\%}')
    expect(macrosTex).toContain(`% claim=${sparseClaim.id} run=${sparseRun.id}`)
    expect(macrosTex).toContain('\\newcommand{\\claimSparseAcc}{89.4\\%}')

    const tableTex = writtenFiles.get('generated/table-main-results.tex')!
    expect(tableTex).toContain(baselineClaim.id)
    expect(tableTex).toContain(sparseClaim.id)
    expect(tableTex).toContain('\\claimBaselineAcc')
    expect(tableTex).toContain('\\textbf{\\claimSparseAcc}')

    // Unverified claim must be refused cleanly.
    const unverifiedClaim = await booted.evidence!.addClaim({
      text: 'Unverified speculative speedup of 3.2x.',
      kind: 'number',
      confidence: 0.4,
      createdBy: TEST_ACTOR,
      session: TEST_SESSION,
      seq: 3,
      status: 'unverified',
    })
    await rejectedWith(
      booted.researchLoop.generateManuscriptMacros({
        macros: [{ macroName: 'claimSpeculative', claimId: unverifiedClaim.id, value: '3.2x' }],
      }),
      'RESEARCH_LOOP_CLAIM_UNVERIFIED',
    )

    // Retracted claim must be refused cleanly.
    await booted.evidence!.setStatus(baselineClaim.id, 'retracted', {
      actor: TEST_ACTOR,
      note: 'data bug found',
    })
    await rejectedWith(
      booted.researchLoop.generateManuscriptMacros({
        macros: [{ macroName: 'claimBaselineAcc', claimId: baselineClaim.id, value: '74.2\\%' }],
      }),
      'RESEARCH_LOOP_CLAIM_RETRACTED',
    )

    // Literal number inside plain table cell text must be refused cleanly.
    await rejectedWith(
      booted.researchLoop.generateManuscriptMacros({
        macros: [{ macroName: 'claimSparseAcc', claimId: sparseClaim.id, value: '89.4\\%' }],
        tables: [{
          id: 'bad-table',
          caption: 'Bad literal table',
          label: 'tab:bad',
          columns: ['Method', 'Accuracy'],
          rows: [{ label: 'Baseline', cells: [{ text: '74.2\\%' }] }],
        }],
      }),
      'RESEARCH_LOOP_INPUT_INVALID',
    )
  })

  it('catches seeded literal number, undefined citation, clipped figure, and retracted macro via real verifiers and render+look', async () => {
    const compilerCalls: { readonly command: readonly string[]; readonly round: number }[] = []
    const compiler: ManuscriptCompilerPort = {
      compile(request) {
        compilerCalls.push({ command: request.compilerCommand, round: request.round })
        const badLog = [
          cleanTexLog('neurips_2025.sty', 3),
          'LaTeX Warning: Citation `smith2025missing\' on page 2 undefined on input line 47.',
          'Overfull \\hbox (12.4pt too wide) in paragraph at lines 51--52',
        ].join('\n')
        const badBlg = 'Warning--I didn\'t find a database entry for "smith2025missing"\n'
        return Promise.resolve({
          exitCode: 0,
          logText: badLog,
          blgText: badBlg,
          pdfPath: 'main.pdf',
          pageCount: 3,
        })
      },
    }

    const visualJudge: ManuscriptPageVisualJudgePort = {
      inspectPage(request) {
        if (request.page === 2) {
          return Promise.resolve([{
            page: 2,
            kind: 'clipped-figure',
            severity: 'error',
            message: 'Figure 2 right axis label is clipped past the margin boundary.',
            location: 'Figure 2',
          }])
        }
        return Promise.resolve([])
      },
    }

    const dispatchedRoutes = new Map<ManuscriptReviewerRole, ReviewerModelRoute | undefined>()
    const reviewer: ManuscriptReviewerPort = {
      review(request) {
        dispatchedRoutes.set(request.role, request.route)
        return Promise.resolve({
          role: request.role,
          score: 0.9,
          summary: `${request.role} checked round ${request.round}.`,
          findings: [],
        })
      },
    }

    const booted = await bootResearchLoop({
      config: {
        latexCompiler: ['tectonic'],
        polishMaxRounds: 1,
        overfullBoundPt: 5,
        minReviewScore: 0.8,
        reviewerRoutes: {
          'novelty-positioning': { provider: 'anthropic', model: 'claude-sonnet-4-5' },
          'methodology-statistics': { provider: 'openai', model: 'o3' },
          'proofs-equations': { provider: 'google', model: 'gemini-2.5-pro' },
          'prose-clarity': { provider: 'anthropic', model: 'claude-haiku-4-5' },
        },
      },
      ports: {
        manuscriptCompiler: compiler,
        manuscriptPageVisualJudge: visualJudge,
        manuscriptReviewer: reviewer,
      },
    })
    fixtures.push(booted)
    const fakeRender = await mountVerifiersAndRender(booted)
    const { baselineClaim, sparseClaim } = await seedVerifiedClaims(booted)

    const generated = await booted.researchLoop.generateManuscriptMacros({
      macros: [
        { macroName: 'claimBaselineAcc', claimId: baselineClaim.id, value: '74.2\\%' },
        { macroName: 'claimSparseAcc', claimId: sparseClaim.id, value: '89.4\\%' },
      ],
    })

    // Retract baselineClaim AFTER generating macros so latex-claim-consistency catches MACRO_RETRACTED too!
    await booted.evidence!.setStatus(baselineClaim.id, 'retracted', {
      actor: TEST_ACTOR,
      note: 'superseded run',
    })

    const campaign = await booted.researchLoop.createCampaign({
      title: 'Sparse Routing Manuscript Audit',
      question: 'Does sparse routing improve accuracy at iso-FLOPs?',
      createdBy: TEST_ACTOR,
      session: TEST_SESSION,
    })
    const sectionNode = await booted.researchLoop.addNode({
      campaignId: campaign.campaign.id,
      kind: 'manuscript-section',
      title: 'Main Paper Draft',
      parentNodeIds: [campaign.campaign.activeFrameNodeId],
    })

    // Manuscript with a seeded literal number (91.2 in table), a retracted macro (\claimBaselineAcc), and an undefined citation.
    const buggyManuscript = [
      '\\documentclass{article}',
      '\\usepackage{neurips_2025}',
      '\\input{generated/macros.tex}',
      '\\begin{document}',
      '\\begin{abstract}',
      'Our sparse router reaches \\claimSparseAcc compared to \\claimBaselineAcc \\citep{smith2025missing}.',
      '\\end{abstract}',
      '\\begin{tabular}{lr}',
      'Method & Accuracy \\\\',
      'Hand-typed Baseline & 91.2 \\\\',
      '\\end{tabular}',
      '\\end{document}',
    ].join('\n')

    const result = await booted.researchLoop.runManuscriptPolishLoop({
      campaignId: campaign.campaign.id,
      parentNodeId: sectionNode.id,
      title: 'Sparse Routing Scaling',
      manuscriptFile: 'main.tex',
      venue: 'neurips',
      manuscriptSources: [{ label: 'main.tex', text: buggyManuscript }],
      generatedSources: generated.files.map(f => ({ label: f.relativePath, text: f.content })),
      claimsMap: generated.claimsMap,
      cwd: '/workspace/paper',
      actor: TEST_ACTOR,
      session: TEST_SESSION,
      seq: 20,
    })

    expect(result.passed).toBe(false)
    expect(result.stopReason).toBe('max-rounds-reached')
    expect(result.roundsCompleted).toBe(1)
    expect(compilerCalls).toEqual([{ command: ['tectonic'], round: 1 }])

    const round = result.rounds[0]!

    // 1. Seeded undefined citation + overfull box caught by real `latex-compile-log` verifier.
    expect(round.compileLog.status).toBe('contradicted')
    expect(round.compileLog.claimId).toBeDefined()
    const logCodes = round.compileLog.findings.map(f => f.code)
    expect(logCodes).toContain('UNDEFINED_CITATION')
    expect(logCodes).toContain('BIB_ENTRY_MISSING')
    expect(logCodes).toContain('OVERFULL_BOX')

    // 2. Seeded literal number (91.2) + retracted macro caught by real `latex-claim-consistency` verifier.
    expect(round.claimConsistency.status).toBe('contradicted')
    expect(round.claimConsistency.claimId).toBeDefined()
    const claimCodes = round.claimConsistency.findings.map(f => f.code)
    expect(claimCodes).toContain('LITERAL_NUMBER')
    expect(claimCodes).toContain('MACRO_RETRACTED')

    // 3. `render('pdf-page')` AND `look(...)` ran on EVERY page (1, 2, 3) and caught the clipped figure on page 2.
    expect(fakeRender.renderCalls.map(c => c.kind)).toEqual(['pdf-page', 'pdf-page', 'pdf-page'])
    expect(fakeRender.renderCalls.map(c => c.options?.pages)).toEqual([[1], [2], [3]])
    expect(fakeRender.lookCalls.map(c => c.target)).toEqual([
      'main.pdf#page=1',
      'main.pdf#page=2',
      'main.pdf#page=3',
    ])
    expect(round.visual.passed).toBe(false)
    expect(round.visual.pagesInspected).toBe(3)
    expect(round.visual.findings).toEqual([
      expect.objectContaining({ page: 2, kind: 'clipped-figure', severity: 'error' }),
    ])

    // 4. All four reviewer subagents ran on their distinct configured model routes and created `review` nodes.
    expect(round.reviews.map(r => r.role)).toEqual([...MANUSCRIPT_REVIEWER_ROLES])
    expect(dispatchedRoutes.get('novelty-positioning')).toEqual({ provider: 'anthropic', model: 'claude-sonnet-4-5' })
    expect(dispatchedRoutes.get('methodology-statistics')).toEqual({ provider: 'openai', model: 'o3' })
    expect(dispatchedRoutes.get('proofs-equations')).toEqual({ provider: 'google', model: 'gemini-2.5-pro' })
    expect(dispatchedRoutes.get('prose-clarity')).toEqual({ provider: 'anthropic', model: 'claude-haiku-4-5' })

    // 5. All 7 findings/stages (compile-log, claim-consistency, visual, 4 reviewers) are persisted as `review` nodes.
    const reviewNodes = booted.researchLoop.listNodes(campaign.campaign.id, { kind: 'review' })
    expect(reviewNodes.length).toBe(7)
    expect(result.reviewNodeIds.length).toBe(7)
    const edgesToSection = booted.researchLoop.listEdges(campaign.campaign.id, {
      kind: 'derived-from',
      toNodeId: sectionNode.id,
    })
    expect(edgesToSection.length).toBe(7)
  })

  it('iterates through the polish loop, fixes defects across rounds, and stops immediately once thresholds pass', async () => {
    const state = {
      hasLiteralNumber: true,
      hasUndefinedCitation: true,
      hasClippedFigure: true,
      proofScore: 0.62,
      proofMajorBug: true,
    }

    const booted = await bootResearchLoop({
      config: {
        polishMaxRounds: 5,
        minReviewScore: 0.85,
        overfullBoundPt: 5,
      },
      ports: {
        manuscriptCompiler: {
          compile() {
            const logLines = [cleanTexLog('icml2025.sty', 4)]
            if (state.hasUndefinedCitation) {
              logLines.push('LaTeX Warning: Citation `missing2024\' on page 1 undefined on input line 12.')
            }
            const tableLine = state.hasLiteralNumber
              ? 'Sparse Routing & 89.4 \\\\'
              : 'Sparse Routing & \\claimSparseAcc \\\\'
            const tex = [
              '\\documentclass{article}',
              '\\usepackage{icml2025}',
              '\\input{generated/macros.tex}',
              '\\begin{document}',
              '\\begin{abstract}',
              'Sparse routing achieves \\claimSparseAcc versus \\claimBaselineAcc.',
              '\\end{abstract}',
              '\\begin{tabular}{lr}',
              'Method & Acc \\\\',
              'Dense Baseline & \\claimBaselineAcc \\\\',
              tableLine,
              '\\end{tabular}',
              '\\end{document}',
            ].join('\n')
            return Promise.resolve({
              exitCode: 0,
              logText: logLines.join('\n'),
              pdfPath: 'paper.pdf',
              pageCount: 4,
              manuscriptSources: [{ label: 'paper.tex', text: tex }],
            })
          },
        },
        manuscriptPageVisualJudge: {
          inspectPage(request) {
            if (state.hasClippedFigure && request.page === 3) {
              return Promise.resolve([{
                page: 3,
                kind: 'clipped-figure',
                severity: 'error',
                message: 'Figure 3 legend clips outside right column.',
                location: 'Figure 3',
              }])
            }
            return Promise.resolve([])
          },
        },
        manuscriptReviewer: {
          review(request) {
            if (request.role === 'proofs-equations' && state.proofMajorBug) {
              return Promise.resolve({
                role: request.role,
                score: state.proofScore,
                summary: 'Theorem 1 is missing the Lipschitz constant hypothesis.',
                findings: [{
                  severity: 'major',
                  message: 'Add explicit Lipschitz assumption to Theorem 1.',
                  location: 'Section 3.2',
                }],
              })
            }
            return Promise.resolve({
              role: request.role,
              score: 0.92,
              summary: `${request.role} passes all criteria.`,
              findings: [{ severity: 'nit', message: 'Minor wording polish optional.' }],
            })
          },
        },
      },
    })
    fixtures.push(booted)
    const fakeRender = await mountVerifiersAndRender(booted)
    const { baselineClaim, sparseClaim } = await seedVerifiedClaims(booted)

    const generated = await booted.researchLoop.generateManuscriptMacros({
      macros: [
        { macroName: 'claimBaselineAcc', claimId: baselineClaim.id, value: '74.2\\%' },
        { macroName: 'claimSparseAcc', claimId: sparseClaim.id, value: '89.4\\%' },
      ],
    })
    const campaign = await booted.researchLoop.createCampaign({
      title: 'Convergent Polish Fixture',
      question: 'Converge manuscript to ICML thresholds',
      createdBy: TEST_ACTOR,
      session: TEST_SESSION,
    })

    const revisedAfterRounds: number[] = []
    const result = await booted.researchLoop.runManuscriptPolishLoop({
      campaignId: campaign.campaign.id,
      title: 'Sparse Routing for ICML',
      manuscriptFile: 'paper.tex',
      venue: 'icml',
      manuscriptSources: [{ label: 'paper.tex', text: '% initial placeholder replaced by compiler' }],
      generatedSources: generated.files.map(f => ({ label: f.relativePath, text: f.content })),
      claimsMap: generated.claimsMap,
      cwd: '/workspace/icml-paper',
      actor: TEST_ACTOR,
      session: TEST_SESSION,
      seq: 30,
      onRevise: (report) => {
        revisedAfterRounds.push(report.round)
        if (report.round === 1) {
          // Fix compile-log and literal-number issues first.
          state.hasLiteralNumber = false
          state.hasUndefinedCitation = false
        } else if (report.round === 2) {
          // Fix clipped figure and proof gap before round 3.
          state.hasClippedFigure = false
          state.proofMajorBug = false
          state.proofScore = 0.91
        }
        return Promise.resolve()
      },
    })

    // Converged on round 3 out of 5 max rounds -> stopped immediately without running rounds 4 or 5.
    expect(result.passed).toBe(true)
    expect(result.stopReason).toBe('thresholds-passed')
    expect(result.roundsCompleted).toBe(3)
    expect(result.maxRounds).toBe(5)
    expect(result.venue?.id).toBe('icml')
    expect(result.remainingIssues).toEqual([])
    expect(revisedAfterRounds).toEqual([1, 2])

    // Round 1 failed everything; Round 2 passed LaTeX verifiers but still failed visual + proofs; Round 3 passed all stages.
    expect(result.rounds[0]!.passed).toBe(false)
    expect(result.rounds[1]!.compileLog.status).toBe('supported')
    expect(result.rounds[1]!.claimConsistency.status).toBe('supported')
    expect(result.rounds[1]!.visual.passed).toBe(false)
    expect(result.rounds[1]!.passed).toBe(false)
    expect(result.rounds[2]!.passed).toBe(true)
    expect(result.rounds[2]!.visual.passed).toBe(true)
    expect(result.rounds[2]!.reviews.every(r => r.passed)).toBe(true)

    // 4 pages x 3 rounds = 12 render('pdf-page') calls and 12 look calls.
    expect(fakeRender.renderCalls.length).toBe(12)
    expect(fakeRender.lookCalls.length).toBe(12)

    // 7 review nodes per round x 3 rounds = 21 review nodes in the campaign graph.
    expect(booted.researchLoop.listNodes(campaign.campaign.id, { kind: 'review' }).length).toBe(21)
  })

  it.each([true, false])('without ctx.verifiers checks against ctx.evidence, and fails loud without either (evidence: %s)', async (withEvidence) => {
    const booted = await bootResearchLoop({
      withEvidence,
      config: { polishMaxRounds: 1 },
      ports: {
        manuscriptCompiler: {
          compile: () => Promise.resolve({ exitCode: 0, logText: cleanTexLog('acl.sty', 1), pdfPath: 'acl.pdf', pageCount: 1 }),
        },
        manuscriptPageVisualJudge: { inspectPage: () => Promise.resolve([]) },
        manuscriptReviewer: { review: request => Promise.resolve({ role: request.role, score: 0.95, summary: 'Solid.', findings: [] }) },
      },
    })
    fixtures.push(booted)
    booted.ctx.provide('render', new FakeRenderService())
    const campaign = await booted.researchLoop.createCampaign({
      title: 'Direct checks', question: 'No verifier service', createdBy: TEST_ACTOR, session: TEST_SESSION,
    })
    const loop = booted.researchLoop.runManuscriptPolishLoop({
      campaignId: campaign.campaign.id, title: 'Draft', manuscriptFile: 'acl.tex', venue: 'acl',
      manuscriptSources: [{ label: 'acl.tex', text: '\\documentclass{article}\\begin{document}Text.\\end{document}' }],
      generatedSources: [], claimsMap: {}, cwd: '/workspace/acl', actor: TEST_ACTOR, session: TEST_SESSION, seq: 1,
    })
    if (!withEvidence) {
      await rejectedWith(loop, 'RESEARCH_LOOP_MANUSCRIPT_ERROR')
      return
    }
    const round = (await loop).rounds[0]!
    expect(round.compileLog.status).toBeDefined()
    expect(round.compileLog.claimId).toBeUndefined()
  })

  it('refuses to write macros outside the workspace', async () => {
    const booted = await bootResearchLoop()
    fixtures.push(booted)
    await rejectedWith(booted.researchLoop.generateManuscriptMacros({
      macros: [{ macroName: 'claimAcc', claimId: 'claim-x' as never, value: '1' }],
      outputDir: '../outside',
    }), 'RESEARCH_LOOP_INPUT_INVALID')
  })

  it('stops cleanly at polishMaxRounds when a manuscript never reaches thresholds', async () => {
    const booted = await bootResearchLoop({
      config: {
        polishMaxRounds: 2,
        minReviewScore: 0.9,
      },
      ports: {
        manuscriptCompiler: {
          compile: () => Promise.resolve({
            exitCode: 0,
            logText: cleanTexLog('acl.sty', 2),
            pdfPath: 'acl.pdf',
            pageCount: 2,
          }),
        },
        manuscriptPageVisualJudge: {
          inspectPage: () => Promise.resolve([]),
        },
        manuscriptReviewer: {
          review: request => Promise.resolve({
            role: request.role,
            score: request.role === 'novelty-positioning' ? 0.55 : 0.95,
            summary: request.role === 'novelty-positioning'
              ? 'Contribution remains incremental relative to prior work.'
              : 'Solid.',
            findings: request.role === 'novelty-positioning'
              ? [{ severity: 'major', message: 'Differentiate from prior sparse routers.' }]
              : [],
          }),
        },
      },
    })
    fixtures.push(booted)
    await mountVerifiersAndRender(booted)
    const { sparseClaim } = await seedVerifiedClaims(booted)
    const generated = await booted.researchLoop.generateManuscriptMacros({
      macros: [{ macroName: 'claimSparseAcc', claimId: sparseClaim.id, value: '89.4\\%' }],
    })
    const campaign = await booted.researchLoop.createCampaign({
      title: 'Non-converging Draft',
      question: 'Stop cleanly at budget',
      createdBy: TEST_ACTOR,
      session: TEST_SESSION,
    })

    const cleanTex = [
      '\\documentclass[11pt]{article}',
      '\\usepackage[review]{acl}',
      '\\input{generated/macros.tex}',
      '\\begin{document}',
      '\\begin{abstract}Accuracy is \\claimSparseAcc.\\end{abstract}',
      '\\end{document}',
    ].join('\n')

    const result = await booted.researchLoop.runManuscriptPolishLoop({
      campaignId: campaign.campaign.id,
      title: 'ACL Draft',
      manuscriptFile: 'acl.tex',
      venue: 'acl',
      manuscriptSources: [{ label: 'acl.tex', text: cleanTex }],
      generatedSources: generated.files.map(f => ({ label: f.relativePath, text: f.content })),
      claimsMap: generated.claimsMap,
      cwd: '/workspace/acl',
      actor: TEST_ACTOR,
      session: TEST_SESSION,
      seq: 40,
    })

    expect(result.passed).toBe(false)
    expect(result.stopReason).toBe('max-rounds-reached')
    expect(result.roundsCompleted).toBe(2)
    expect(result.maxRounds).toBe(2)
    expect(result.remainingIssues.some(issue => issue.includes('novelty-positioning'))).toBe(true)
    expect(booted.researchLoop.listNodes(campaign.campaign.id, { kind: 'review' }).length).toBe(14)
  })

  it('rejects invalid manuscript configuration values loudly at load time', async () => {
    await expect(bootResearchLoop({ config: { polishMaxRounds: 0 } })).rejects.toThrow()
    await expect(bootResearchLoop({ config: { minReviewScore: 1.5 } })).rejects.toThrow()
    await expect(bootResearchLoop({ config: { overfullBoundPt: -2 } })).rejects.toThrow()
    await expect(bootResearchLoop({ config: { manuscriptGeneratedDir: '../escape' } })).rejects.toThrow()
    expect(Config({}).polishMaxRounds).toBe(4)
  })

  it('dispatches reviewer subagents via ctx.subagents with configured routes and disposes activations', async () => {
    const booted = await bootResearchLoop({ withAgentLoop: true })
    fixtures.push(booted)

    const activations: {
      readonly provider: string
      readonly label: string | undefined
      readonly route: { readonly provider?: string | undefined; readonly model?: string | undefined } | undefined
      disposed: boolean
    }[] = []

    const fakeSubagents: ManuscriptSubagentStarter = {
      startActivation(spec) {
        const record = {
          provider: spec.provider,
          label: spec.label,
          route: spec.request.agentOptions === undefined
            ? undefined
            : { provider: spec.request.agentOptions.provider, model: spec.request.agentOptions.model },
          disposed: false,
        }
        activations.push(record)
        return Promise.resolve({
          id: `act-${activations.length}` as never,
          result: Promise.resolve({
            stopReason: 'completed' as const,
            text: '{"score":0.91}',
            structured: {
              score: 0.91,
              summary: 'Subagent structured critique passed.',
              findings: [],
            },
          }),
          cancel: () => {},
          dispose: () => {
            record.disposed = true
            return Promise.resolve()
          },
        } as never)
      },
    }

    const reviewerPort = createSubagentReviewerPort(() => fakeSubagents, 'spawn')
    const verdict = await reviewerPort.review({
      role: 'methodology-statistics',
      round: 1,
      manuscriptTitle: 'Sparse Routing',
      venue: VENUE_TEMPLATES.neurips,
      manuscriptText: '\\begin{abstract}Clean.\\end{abstract}',
      compileFindings: [],
      claimFindings: [],
      visualFindings: [],
      route: { provider: 'openai', model: 'o3' },
      parent: booted.agent!,
      signal: new AbortController().signal,
    })

    expect(verdict.role).toBe('methodology-statistics')
    expect(verdict.score).toBe(0.91)
    expect(verdict.modelRoute).toEqual({ provider: 'openai', model: 'o3' })
    expect(activations).toEqual([{
      provider: 'spawn',
      label: 'manuscript-review:methodology-statistics:r1',
      route: { provider: 'openai', model: 'o3' },
      disposed: true,
    }])
  })

  it('supports registering and disposing custom venues alongside the seven built-ins', async () => {
    const natureVenue: VenueTemplateInput = {
      id: 'journal-nature',
      displayName: 'Nature',
      maxMainPages: 6,
      columnMode: 'single',
      documentClass: 'sn-jnl',
      requiredStyleFiles: ['sn-jnl.cls'],
      citationMacros: ['\\cite'],
      bibliographyStyle: 'sn-nature',
      anonymousSubmission: false,
      notes: 'Nature main article format with 6-page limit.',
    }
    const whitepaperVenue: VenueConfigEntry = {
      id: 'whitepaper',
      displayName: 'Technical Whitepaper',
      maxMainPages: 24,
      columnMode: 'single',
      documentClass: 'report',
      requiredStyleFiles: [],
      citationMacros: ['\\cite'],
      bibliographyStyle: 'plain',
      anonymousSubmission: false,
      notes: 'Long-form technical whitepaper.',
    }

    const booted = await bootResearchLoop({
      config: {
        polishMaxRounds: 1,
        venues: [whitepaperVenue],
      },
      ports: {
        manuscriptCompiler: {
          compile: () => Promise.resolve({
            exitCode: 0,
            logText: cleanTexLog('sn-jnl.cls', 5),
            pdfPath: 'nature.pdf',
            pageCount: 5,
          }),
        },
        manuscriptPageVisualJudge: {
          inspectPage: () => Promise.resolve([]),
        },
        manuscriptReviewer: {
          review: req => Promise.resolve({
            role: req.role,
            score: 0.92,
            summary: `${req.role} reviewed ${req.venue?.id ?? 'none'}`,
            findings: [],
          }),
        },
      },
    })
    fixtures.push(booted)
    await mountVerifiersAndRender(booted)
    const { sparseClaim } = await seedVerifiedClaims(booted)
    const generated = await booted.researchLoop.generateManuscriptMacros({
      macros: [{ macroName: 'claimSparseAcc', claimId: sparseClaim.id, value: '89.4\\%' }],
    })
    const campaign = await booted.researchLoop.createCampaign({
      title: 'Custom Venue Campaign',
      question: 'Verify open venue registration',
      createdBy: TEST_ACTOR,
      session: TEST_SESSION,
    })

    // Config-declared custom venue is pre-registered alongside all 7 built-ins.
    expect(booted.researchLoop.getVenue('whitepaper')?.skillName).toBe('venue-whitepaper')
    expect(booted.researchLoop.listVenues().length).toBe(MANUSCRIPT_VENUE_IDS.length + 1)

    // Register a custom venue dynamically and verify it is visible and usable in polish runs.
    const disposeNature = booted.researchLoop.registerVenue(natureVenue)
    expect(booted.researchLoop.getVenue('journal-nature')?.displayName).toBe('Nature')
    expect(booted.researchLoop.venueTemplates['journal-nature']?.maxMainPages).toBe(6)
    expect(() => booted.researchLoop.registerVenue(natureVenue)).toThrow()
    expect(() => booted.researchLoop.registerVenue({ ...natureVenue, id: 'Bad Venue!' })).toThrow()

    const cleanTex = '\\documentclass{sn-jnl}\n\\input{generated/macros.tex}\n\\begin{document}\nAcc \\claimSparseAcc.\n\\end{document}\n'
    const result = await booted.researchLoop.runManuscriptPolishLoop({
      campaignId: campaign.campaign.id,
      title: 'Nature Draft',
      manuscriptFile: 'nature.tex',
      venue: 'journal-nature',
      manuscriptSources: [{ label: 'nature.tex', text: cleanTex }],
      generatedSources: generated.files.map(f => ({ label: f.relativePath, text: f.content })),
      claimsMap: generated.claimsMap,
      cwd: '/workspace/nature',
      actor: TEST_ACTOR,
      session: TEST_SESSION,
      seq: 50,
    })
    expect(result.passed).toBe(true)
    expect(result.venue?.id).toBe('journal-nature')
    expect(result.venue?.skillName).toBe('venue-journal-nature')

    // Disposing removes the custom venue cleanly (and is idempotent); requesting it afterward fails loud.
    disposeNature()
    disposeNature()
    expect(booted.researchLoop.getVenue('journal-nature')).toBeUndefined()
    expect(booted.researchLoop.venueTemplates['journal-nature']).toBeUndefined()
    await rejectedWith(
      booted.researchLoop.runManuscriptPolishLoop({
        campaignId: campaign.campaign.id,
        title: 'Nature Draft After Dispose',
        manuscriptFile: 'nature.tex',
        venue: 'journal-nature',
        manuscriptSources: [{ label: 'nature.tex', text: cleanTex }],
        generatedSources: generated.files.map(f => ({ label: f.relativePath, text: f.content })),
        claimsMap: generated.claimsMap,
        cwd: '/workspace/nature',
        actor: TEST_ACTOR,
        session: TEST_SESSION,
        seq: 51,
      }),
      'RESEARCH_LOOP_INPUT_INVALID',
    )
  })

  it('supports registering, routing, selecting, and disposing custom reviewer roles', async () => {
    const legalRole: ReviewerRoleSpec = {
      role: 'legal-compliance',
      title: 'Legal Compliance Reviewer',
      mandate: 'Audit license obligations, data-use agreements, and disclosure completeness.',
      criteria: [
        'Dataset licenses and redistribution rights are stated explicitly.',
        'Regulatory and privacy disclosures match the experiments run.',
      ],
    }

    const observedRequests: {
      readonly role: ManuscriptReviewerRole
      readonly route: ReviewerModelRoute | undefined
      readonly prompt: string
    }[] = []

    const booted = await bootResearchLoop({
      config: {
        polishMaxRounds: 1,
        reviewerRoutes: {
          'legal-compliance': { provider: 'anthropic', model: 'claude-opus-4-6' },
        },
      },
      ports: {
        manuscriptCompiler: {
          compile: () => Promise.resolve({
            exitCode: 0,
            logText: cleanTexLog('neurips_2025.sty', 2),
            pdfPath: 'main.pdf',
            pageCount: 2,
          }),
        },
        manuscriptPageVisualJudge: {
          inspectPage: () => Promise.resolve([]),
        },
        manuscriptReviewer: {
          review(request) {
            observedRequests.push({
              role: request.role,
              route: request.route,
              prompt: buildReviewerPrompt(request),
            })
            return Promise.resolve({
              role: request.role,
              score: 0.94,
              summary: `${request.role} passed.`,
              findings: [],
            })
          },
        },
      },
    })
    fixtures.push(booted)
    await mountVerifiersAndRender(booted)
    const { sparseClaim } = await seedVerifiedClaims(booted)
    const generated = await booted.researchLoop.generateManuscriptMacros({
      macros: [{ macroName: 'claimSparseAcc', claimId: sparseClaim.id, value: '89.4\\%' }],
    })
    const campaign = await booted.researchLoop.createCampaign({
      title: 'Custom Reviewer Campaign',
      question: 'Verify 5th custom reviewer role execution and disposal',
      createdBy: TEST_ACTOR,
      session: TEST_SESSION,
    })

    const disposeLegal = booted.researchLoop.registerReviewerRole(legalRole)
    expect(booted.researchLoop.getReviewerRole('legal-compliance')).toEqual(legalRole)
    expect(booted.researchLoop.listReviewerRoles().map(r => r.role)).toEqual([
      ...MANUSCRIPT_REVIEWER_ROLES,
      'legal-compliance',
    ])
    expect(() => booted.researchLoop.registerReviewerRole(legalRole)).toThrow()
    expect(() => booted.researchLoop.registerReviewerRole({ ...legalRole, role: 'Bad Role' })).toThrow()

    const cleanTex = '\\documentclass{article}\n\\usepackage{neurips_2025}\n\\input{generated/macros.tex}\n\\begin{document}\nAcc \\claimSparseAcc.\n\\end{document}\n'
    const allFive = await booted.researchLoop.runManuscriptPolishLoop({
      campaignId: campaign.campaign.id,
      title: 'Five-Reviewer Paper',
      manuscriptFile: 'main.tex',
      venue: 'neurips',
      manuscriptSources: [{ label: 'main.tex', text: cleanTex }],
      generatedSources: generated.files.map(f => ({ label: f.relativePath, text: f.content })),
      claimsMap: generated.claimsMap,
      cwd: '/workspace/paper',
      actor: TEST_ACTOR,
      session: TEST_SESSION,
      seq: 60,
    })

    expect(allFive.passed).toBe(true)
    expect(allFive.rounds[0]!.reviews.map(r => r.role)).toEqual([...MANUSCRIPT_REVIEWER_ROLES, 'legal-compliance'])
    const legalReq = observedRequests.find(r => r.role === 'legal-compliance')
    expect(legalReq?.route).toEqual({ provider: 'anthropic', model: 'claude-opus-4-6' })
    expect(legalReq?.prompt).toContain('Legal Compliance Reviewer')
    expect(legalReq?.prompt).toContain('Dataset licenses and redistribution rights')

    // Per-run reviewer role subset selection runs ONLY the requested roles.
    observedRequests.length = 0
    const subsetRun = await booted.researchLoop.runManuscriptPolishLoop({
      campaignId: campaign.campaign.id,
      title: 'Subset-Reviewer Paper',
      manuscriptFile: 'main.tex',
      venue: 'neurips',
      reviewerRoles: ['legal-compliance', 'prose-clarity'],
      manuscriptSources: [{ label: 'main.tex', text: cleanTex }],
      generatedSources: generated.files.map(f => ({ label: f.relativePath, text: f.content })),
      claimsMap: generated.claimsMap,
      cwd: '/workspace/paper',
      actor: TEST_ACTOR,
      session: TEST_SESSION,
      seq: 61,
    })
    expect(subsetRun.rounds[0]!.reviews.map(r => r.role)).toEqual(['legal-compliance', 'prose-clarity'])

    // Disposing the 5th role restores the 4 built-in roles cleanly.
    disposeLegal()
    disposeLegal()
    expect(booted.researchLoop.getReviewerRole('legal-compliance')).toBeUndefined()
    const afterDispose = await booted.researchLoop.runManuscriptPolishLoop({
      campaignId: campaign.campaign.id,
      title: 'Four-Reviewer Paper',
      manuscriptFile: 'main.tex',
      venue: 'neurips',
      manuscriptSources: [{ label: 'main.tex', text: cleanTex }],
      generatedSources: generated.files.map(f => ({ label: f.relativePath, text: f.content })),
      claimsMap: generated.claimsMap,
      cwd: '/workspace/paper',
      actor: TEST_ACTOR,
      session: TEST_SESSION,
      seq: 62,
    })
    expect(afterDispose.rounds[0]!.reviews.map(r => r.role)).toEqual([...MANUSCRIPT_REVIEWER_ROLES])

    await rejectedWith(
      booted.researchLoop.runManuscriptPolishLoop({
        campaignId: campaign.campaign.id,
        title: 'Unknown Role Paper',
        manuscriptFile: 'main.tex',
        reviewerRoles: ['legal-compliance'],
        manuscriptSources: [{ label: 'main.tex', text: cleanTex }],
        generatedSources: generated.files.map(f => ({ label: f.relativePath, text: f.content })),
        claimsMap: generated.claimsMap,
        cwd: '/workspace/paper',
        actor: TEST_ACTOR,
        session: TEST_SESSION,
        seq: 63,
      }),
      'RESEARCH_LOOP_INPUT_INVALID',
    )
  })

  it('propagates compilerGraceMs and compilerMaxOutputBytes from validated Config into compiler requests and subprocess spawn', async () => {
    expect(Config({}).compilerGraceMs).toBe(5000)
    expect(Config({}).compilerMaxOutputBytes).toBe(262_144)
    await expect(bootResearchLoop({ config: { compilerGraceMs: 0 } })).rejects.toThrow()
    await expect(bootResearchLoop({ config: { compilerMaxOutputBytes: 0 } })).rejects.toThrow()

    const compileRequests: ManuscriptCompileRequest[] = []
    const booted = await bootResearchLoop({
      config: {
        polishMaxRounds: 1,
        compilerGraceMs: 12_500,
        compilerMaxOutputBytes: 524_288,
      },
      ports: {
        manuscriptCompiler: {
          compile(request) {
            compileRequests.push(request)
            return Promise.resolve({
              exitCode: 0,
              logText: cleanTexLog('neurips_2025.sty', 2),
              pdfPath: 'main.pdf',
              pageCount: 2,
            })
          },
        },
        manuscriptPageVisualJudge: { inspectPage: () => Promise.resolve([]) },
        manuscriptReviewer: {
          review: req => Promise.resolve({ role: req.role, score: 0.95, summary: 'ok', findings: [] }),
        },
      },
    })
    fixtures.push(booted)
    await mountVerifiersAndRender(booted)
    const { sparseClaim } = await seedVerifiedClaims(booted)
    const generated = await booted.researchLoop.generateManuscriptMacros({
      macros: [{ macroName: 'claimSparseAcc', claimId: sparseClaim.id, value: '89.4\\%' }],
    })
    const campaign = await booted.researchLoop.createCampaign({
      title: 'Compiler Config Campaign',
      question: 'Verify compiler tunables propagate',
      createdBy: TEST_ACTOR,
      session: TEST_SESSION,
    })

    await booted.researchLoop.runManuscriptPolishLoop({
      campaignId: campaign.campaign.id,
      title: 'Tunable Compile Paper',
      manuscriptFile: 'main.tex',
      venue: 'neurips',
      stages: ['compile'],
      manuscriptSources: [{ label: 'main.tex', text: '\\documentclass{article}\\begin{document}\\claimSparseAcc\\end{document}' }],
      generatedSources: generated.files.map(f => ({ label: f.relativePath, text: f.content })),
      claimsMap: generated.claimsMap,
      cwd: '/workspace/paper',
      actor: TEST_ACTOR,
      session: TEST_SESSION,
      seq: 70,
    })

    expect(compileRequests).toHaveLength(1)
    expect(compileRequests[0]!.graceMs).toBe(12_500)
    expect(compileRequests[0]!.maxOutputBytes).toBe(524_288)

    // Verify createSubprocessCompilerPort forwards request.graceMs and request.maxOutputBytes to subprocess.spawn.
    let spawnOptions: {
      readonly graceMs?: number | undefined
      readonly stdoutMaxBytes?: number | undefined
      readonly stderrMaxBytes?: number | undefined
    } | undefined
    const subprocessPort = createSubprocessCompilerPort(
      () => ({
        resolveExecutable: name => Promise.resolve(`/usr/bin/${name}`),
        spawn(opts) {
          spawnOptions = {
            graceMs: opts.graceMs,
            stdoutMaxBytes: typeof opts.stdio?.stdout === 'object' ? opts.stdio.stdout.maxBytes : undefined,
            stderrMaxBytes: typeof opts.stdio?.stderr === 'object' ? opts.stdio.stderr.maxBytes : undefined,
          }
          return {
            done: Promise.resolve({ exitCode: 0, signal: null, timedOut: false, aborted: false }),
            waitForExit: () => Promise.resolve(),
            collected: {},
          } as never
        },
      }),
      {
        readText: path => path.endsWith('.log')
          ? Promise.resolve(cleanTexLog('neurips_2025.sty', 2))
          : Promise.reject(new Error('missing blg')),
        writeText: () => Promise.resolve(),
      },
    )
    const output = await subprocessPort.compile({
      compilerCommand: ['tectonic'],
      manuscriptFile: 'main.tex',
      cwd: '/workspace/paper',
      round: 1,
      timeoutMs: 30_000,
      graceMs: 9_000,
      maxOutputBytes: 1_048_576,
      signal: new AbortController().signal,
    })
    expect(output.exitCode).toBe(0)
    expect(spawnOptions).toEqual({
      graceMs: 9_000,
      stdoutMaxBytes: 1_048_576,
      stderrMaxBytes: 1_048_576,
    })
  })

  it('supports per-round staged polish loops (skipping visual and review on early rounds, running all stages on final round)', async () => {
    const reviewerCallsByRound = new Map<number, number>()
    const booted = await bootResearchLoop({
      config: { polishMaxRounds: 2, minReviewScore: 0.8 },
      ports: {
        manuscriptCompiler: {
          compile: () => Promise.resolve({
            exitCode: 0,
            logText: cleanTexLog('neurips_2025.sty', 3),
            pdfPath: 'main.pdf',
            pageCount: 3,
          }),
        },
        manuscriptPageVisualJudge: {
          inspectPage: () => Promise.resolve([]),
        },
        manuscriptReviewer: {
          review(request) {
            reviewerCallsByRound.set(request.round, (reviewerCallsByRound.get(request.round) ?? 0) + 1)
            return Promise.resolve({
              role: request.role,
              score: 0.93,
              summary: `round ${request.round} passed`,
              findings: [],
            })
          },
        },
      },
    })
    fixtures.push(booted)
    const fakeRender = await mountVerifiersAndRender(booted)
    const { sparseClaim } = await seedVerifiedClaims(booted)
    const generated = await booted.researchLoop.generateManuscriptMacros({
      macros: [{ macroName: 'claimSparseAcc', claimId: sparseClaim.id, value: '89.4\\%' }],
    })
    const campaign = await booted.researchLoop.createCampaign({
      title: 'Staged Polish Loop Campaign',
      question: 'Skip visual and review in round 1, run all stages in final round',
      createdBy: TEST_ACTOR,
      session: TEST_SESSION,
    })

    const cleanTex = [
      '\\documentclass{article}',
      '\\usepackage{neurips_2025}',
      '\\input{generated/macros.tex}',
      '\\begin{document}',
      '\\begin{abstract}Accuracy is \\claimSparseAcc.\\end{abstract}',
      '\\end{document}',
    ].join('\n')

    const result = await booted.researchLoop.runManuscriptPolishLoop({
      campaignId: campaign.campaign.id,
      title: 'Long Document Draft',
      manuscriptFile: 'main.tex',
      venue: 'neurips',
      maxRounds: 2,
      stagesForRound: (round, max) => round < max ? ['compile', 'verify'] : MANUSCRIPT_POLISH_STAGES,
      manuscriptSources: [{ label: 'main.tex', text: cleanTex }],
      generatedSources: generated.files.map(f => ({ label: f.relativePath, text: f.content })),
      claimsMap: generated.claimsMap,
      cwd: '/workspace/long-doc',
      actor: TEST_ACTOR,
      session: TEST_SESSION,
      seq: 80,
    })

    expect(result.passed).toBe(true)
    expect(result.stopReason).toBe('thresholds-passed')
    expect(result.roundsCompleted).toBe(2)

    // Round 1 ran compile + verify only: zero render/look calls and zero reviewer calls.
    const round1 = result.rounds[0]!
    expect(round1.stagesExecuted).toEqual(['compile', 'verify'])
    expect(round1.compileLog.skipped).toBeUndefined()
    expect(round1.claimConsistency.skipped).toBeUndefined()
    expect(round1.visual.skipped).toBe(true)
    expect(round1.visual.pagesInspected).toBe(0)
    expect(round1.reviews).toEqual([])
    expect(round1.reviewNodeIds).toHaveLength(2)
    expect(reviewerCallsByRound.get(1)).toBeUndefined()

    // Round 2 ran all 4 stages including page-by-page render+look (3 pages) and all 4 reviewers.
    const round2 = result.rounds[1]!
    expect(round2.stagesExecuted).toEqual([...MANUSCRIPT_POLISH_STAGES])
    expect(round2.visual.skipped).toBeUndefined()
    expect(round2.visual.pagesInspected).toBe(3)
    expect(round2.reviews).toHaveLength(4)
    expect(round2.reviewNodeIds).toHaveLength(7)
    expect(reviewerCallsByRound.get(2)).toBe(4)

    // Total render/look calls reflect round 2 only (3 pages, not 6).
    expect(fakeRender.renderCalls).toHaveLength(3)
    expect(fakeRender.lookCalls).toHaveLength(3)
  })
})
