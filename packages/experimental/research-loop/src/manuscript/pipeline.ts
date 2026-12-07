/**
 * Multi-stage manuscript build, verification, visual inspection, and four-reviewer polish loop.
 * Each round compiles inside the environment (`latexmk` or `tectonic`), runs `latex-compile-log`
 * and `latex-claim-consistency`, renders and inspects every PDF page with `render('pdf-page')`
 * and `look`, dispatches the four reviewer subagents, records every finding as `review` nodes
 * in the campaign graph, and stops once all configured thresholds pass or `polishMaxRounds` ends.
 * @module @moonweaveai/cantilune-experimental-research-loop/manuscript/pipeline
 */

import type { Agent } from '@moonweaveai/cantilune-agent'
import type { ClaimId, EvidenceActor, EvidenceService } from '@moonweaveai/cantilune-experimental-evidence'
import type { LookResult, RenderResult, RenderService } from '@moonweaveai/cantilune-experimental-render'
import {
  Config as VerifyConfig,
  latexClaimsVerifier,
  latexLogVerifier,
  resolveSettings as resolveVerifierSettings,
  type Finding,
  type LatexClaimsArtifact,
  type LatexLogArtifact,
  type VerdictStatus,
  type VerifierRuntime,
  type VerifierService,
} from '@moonweaveai/cantilune-experimental-verify'
import type { FileSystem } from '@moonweaveai/cantilune-fs'
import type { SessionId } from '@moonweaveai/cantilune-session'
import { SubprocessExecutableNotFoundError, type SubprocessRuntime } from '@moonweaveai/cantilune-subprocess'
import type { JsonValue } from '@moonweaveai/cantilune-util-values'
import type { ResearchLoopSettings } from '../config.ts'
import { ResearchLoopError } from '../errors.ts'
import {
  MANUSCRIPT_POLISH_STAGES,
  type CampaignId,
  type CampaignNodeId,
  type ManuscriptPolishStage,
  type ManuscriptReviewerRole,
  type ManuscriptVenueId,
} from '../ids.ts'
import type { ManuscriptFilePort } from './macros.ts'
import {
  REVIEWER_ROLE_SPECS,
  runAllManuscriptReviewers,
  type ManuscriptReviewerPort,
  type ManuscriptReviewResult,
  type ReviewerRoleSpec,
  type VisualPageFinding,
} from './reviewers.ts'
import { getVenueTemplate, type VenueTemplateSpec } from './venues.ts'

const OUTPUT_PAGES_PATTERN = /Output written on .*? \((\d+) pages?/u
const VALID_POLISH_STAGE_SET: ReadonlySet<string> = new Set(MANUSCRIPT_POLISH_STAGES)

/** One labeled TeX source passed to verification and review stages. */
export interface ManuscriptTextSource {
  /** Workspace-relative file label (for example `main.tex` or `generated/macros.tex`). */
  readonly label: string
  /** UTF-8 LaTeX text content. */
  readonly text: string
}

/** Request passed to {@link ManuscriptCompilerPort.compile}. */
export interface ManuscriptCompileRequest {
  /** Configured compiler command prefix (for example `['latexmk', '-pdf', ...]` or `['tectonic']`). */
  readonly compilerCommand: readonly [string, ...string[]]
  /** Workspace-relative entrypoint TeX file (for example `main.tex`). */
  readonly manuscriptFile: string
  /** Environment working directory where compilation runs. */
  readonly cwd: string
  /** One-based polish round number. */
  readonly round: number
  /** Cooperative compile timeout in milliseconds. */
  readonly timeoutMs: number
  /** Termination grace period after SIGTERM before force-killing the compiler subprocess, in milliseconds. */
  readonly graceMs: number
  /** Maximum stdout/stderr bytes collected per stream from the compiler subprocess. */
  readonly maxOutputBytes: number
  /** Aborts the compiler subprocess when triggered. */
  readonly signal: AbortSignal
}

/** Result returned by {@link ManuscriptCompilerPort.compile} for one build round. */
export interface ManuscriptCompileOutput {
  /** Compiler process exit code (`0` for clean build, non-zero or `null` on failure). */
  readonly exitCode: number | null
  /** Full `.log` transcript produced by TeX. */
  readonly logText: string
  /** Optional `.blg` transcript produced by BibTeX/Biber. */
  readonly blgText?: string | undefined
  /** Workspace-relative path of the compiled PDF artifact (for example `main.pdf`). */
  readonly pdfPath: string
  /** Number of rendered PDF pages; when omitted, parsed from `logText`. */
  readonly pageCount?: number | undefined
  /** Optional updated manuscript sources for this round when revised between rounds. */
  readonly manuscriptSources?: readonly ManuscriptTextSource[] | undefined
  /** Optional updated generated macro sources for this round. */
  readonly generatedSources?: readonly ManuscriptTextSource[] | undefined
  /** Optional updated macro-to-claim map for this round. */
  readonly claimsMap?: Readonly<Record<string, ClaimId>> | undefined
}

/** Injectable port compiling a LaTeX manuscript inside the execution environment. */
export interface ManuscriptCompilerPort {
  /**
   * Run the configured LaTeX compiler (`latexmk` or `tectonic`) inside the environment.
   * @param request - compiler command, entrypoint file, working directory, round, timeout, and signal.
   * @returns exit status, `.log`/`.blg` transcripts, PDF path, and optional refreshed sources.
   */
  compile(request: ManuscriptCompileRequest): Promise<ManuscriptCompileOutput>
}

/** Request passed to {@link ManuscriptPageVisualJudgePort.inspectPage} after `render('pdf-page')` + `look`. */
export interface PageVisualJudgeRequest {
  /** One-based page number inspected. */
  readonly page: number
  /** Workspace-relative PDF path. */
  readonly pdfPath: string
  /** Output of `ctx.render.render({ kind: 'pdf-page', ... })` for this page. */
  readonly rendered: RenderResult
  /** Output of `ctx.render.look({ target: `${pdfPath}#page=${page}` })` for this page. */
  readonly look: LookResult
  /** Target venue template specification, when configured. */
  readonly venue?: VenueTemplateSpec | undefined
  /** One-based polish round number. */
  readonly round: number
  /** Aborts visual judgment when triggered. */
  readonly signal: AbortSignal
}

/** Injectable visual judge evaluating one rendered and looked-at PDF page image. */
export interface ManuscriptPageVisualJudgePort {
  /**
   * Inspect one rendered page image returned by `look(...)` and report clipped figures, overlapping labels,
   * page overflow, blank pages, or layout defects.
   * @param request - page number, render result, look result, venue, round, and abort signal.
   * @returns zero or more visual findings for this page.
   */
  inspectPage(request: PageVisualJudgeRequest): Promise<readonly VisualPageFinding[]>
}

/** Visual inspection record for a single PDF page. */
export interface PageVisualInspection {
  /** One-based page number inspected. */
  readonly page: number
  /** Output path emitted by `render('pdf-page', ...)`. */
  readonly renderedPath: string
  /** Target string inspected via `look(...)`. */
  readonly lookTarget: string
  /** Full rendered page width in pixels returned by `look(...)`. */
  readonly fullWidth: number
  /** Full rendered page height in pixels returned by `look(...)`. */
  readonly fullHeight: number
  /** Attachment id of the inspected image. */
  readonly imageAttachmentId: string
  /** Visual findings observed on this page. */
  readonly findings: readonly VisualPageFinding[]
}

/** Injectable port executing `render('pdf-page')` + `look` visual inspection across all manuscript pages. */
export interface ManuscriptVisualInspectorPort {
  /**
   * Render and visually inspect every page (`1..pageCount`) of a compiled manuscript PDF.
   * @param request - PDF path, page count, optional venue, round, optional calling Agent, and abort signal.
   * @returns one inspection record per page in page order.
   */
  inspectPages(request: {
    readonly pdfPath: string
    readonly pageCount: number
    readonly venue?: VenueTemplateSpec | undefined
    readonly round: number
    readonly agent?: Agent | undefined
    readonly signal: AbortSignal
  }): Promise<readonly PageVisualInspection[]>
}

/** Stage outcome summarizing one built-in LaTeX verifier run (`latex-compile-log` or `latex-claim-consistency`). */
export interface VerifierStageReport {
  /** Verifier kind (`latex-compile-log` or `latex-claim-consistency`). */
  readonly verifier: 'latex-compile-log' | 'latex-claim-consistency'
  /** Evidence claim id recorded by `ctx.verifiers`, when mounted. */
  readonly claimId?: ClaimId | undefined
  /** Verdict status (`supported` when zero findings). */
  readonly status: VerdictStatus
  /** Confidence in `[0, 1]`. */
  readonly confidence: number
  /** Concrete findings emitted by the verifier. */
  readonly findings: readonly Finding[]
  /** Campaign `review` node id created for this verifier stage; absent when `skipped` is `true`. */
  readonly reviewNodeId?: CampaignNodeId | undefined
  /** `true` when this stage was omitted by caller stage selection for the round. */
  readonly skipped?: boolean | undefined
}

/** Summary of visual inspection across every rendered page of one build round. */
export interface VisualStageReport {
  /** Total pages rendered and looked at in this round. */
  readonly pagesInspected: number
  /** Per-page inspection details in page order. */
  readonly pages: readonly PageVisualInspection[]
  /** All visual findings aggregated across every page. */
  readonly findings: readonly VisualPageFinding[]
  /** Whether zero blocking (`severity === 'error'`) visual defects were observed (or the stage was skipped). */
  readonly passed: boolean
  /** Campaign `review` node id created for visual page inspection; absent when `skipped` is `true`. */
  readonly reviewNodeId?: CampaignNodeId | undefined
  /** `true` when this stage was omitted by caller stage selection for the round. */
  readonly skipped?: boolean | undefined
}

/** One reviewer subagent verdict paired with the campaign `review` node recording it. */
export interface RecordedReviewerVerdict extends ManuscriptReviewResult {
  /** Campaign `review` node id created for this reviewer. */
  readonly reviewNodeId: CampaignNodeId
  /** Whether this reviewer satisfied `score >= minReviewScore` with zero `major` findings. */
  readonly passed: boolean
}

/** Complete report of one manuscript polish round. */
export interface ManuscriptPolishRoundReport {
  /** One-based round number. */
  readonly round: number
  /** Stages executed in this round. */
  readonly stagesExecuted: readonly ManuscriptPolishStage[]
  /** Compiler exit code for this round. */
  readonly compileExitCode: number | null
  /** Compiled PDF path. */
  readonly pdfPath: string
  /** Number of pages reported by the compiler or `.log`. */
  readonly pageCount: number
  /** `latex-compile-log` verifier outcome. */
  readonly compileLog: VerifierStageReport
  /** `latex-claim-consistency` verifier outcome. */
  readonly claimConsistency: VerifierStageReport
  /** Page-by-page `render('pdf-page')` + `look` inspection outcome. */
  readonly visual: VisualStageReport
  /** Verdicts from all four independent reviewer subagents. */
  readonly reviews: readonly RecordedReviewerVerdict[]
  /** Whether every configured threshold passed in this round. */
  readonly passed: boolean
  /** Campaign `review` node ids created in this round. */
  readonly reviewNodeIds: readonly CampaignNodeId[]
}

/** Revision callback / port invoked between polish rounds when thresholds have not yet passed. */
export interface ManuscriptReviserPort {
  /**
   * Apply manuscript revisions addressing the findings from a failed polish round before the next round compiles.
   * @param roundReport - complete verifier, visual, and four-reviewer findings from the round just completed.
   * @param nextRound - one-based number of the upcoming round.
   * @param signal - aborts revision work when triggered.
   */
  revise(
    roundReport: ManuscriptPolishRoundReport,
    nextRound: number,
    signal: AbortSignal,
  ): Promise<void>
}

/** Input to {@link ResearchLoopService.runManuscriptPolishLoop}. */
export interface RunManuscriptPolishLoopInput {
  /** Owning campaign whose state graph receives every `review` node. */
  readonly campaignId: CampaignId
  /** Optional `manuscript-section` or other parent node id; defaults to the campaign's active `frame` node. */
  readonly parentNodeId?: CampaignNodeId | undefined
  /** Human-readable manuscript title passed to reviewers and `review` node titles. */
  readonly title: string
  /** Workspace-relative entrypoint TeX file compiled each round (for example `main.tex`). */
  readonly manuscriptFile: string
  /** Target built-in or registered custom venue template, supplying default `maxPages` and `requiredStyleFiles`. */
  readonly venue?: ManuscriptVenueId | undefined
  /** Optional explicit subset of registered reviewer roles to run during the `review` stage; defaults to all registered roles. */
  readonly reviewerRoles?: readonly ManuscriptReviewerRole[] | undefined
  /** Optional static subset of polish stages to run each round; defaults to all four stages. */
  readonly stages?: readonly ManuscriptPolishStage[] | undefined
  /** Optional per-round stage selector `(round, maxRounds)` returning the stages for that round (overrides `stages`). */
  readonly stagesForRound?: ((round: number, maxRounds: number) => readonly ManuscriptPolishStage[]) | undefined
  /** Initial manuscript sources checked by `latex-claim-consistency` and reviewers; compiler output may refresh them per round. */
  readonly manuscriptSources: readonly ManuscriptTextSource[]
  /** Generated `generated/*.tex` macro/table sources backing claim consistency checks. */
  readonly generatedSources: readonly ManuscriptTextSource[]
  /** Macro name (without backslash) to `ClaimId` map produced by `generateManuscriptMacros`. */
  readonly claimsMap: Readonly<Record<string, ClaimId>>
  /** Environment working directory where compilation and verification run. */
  readonly cwd: string
  /** Principal recording verifier claims and review nodes. */
  readonly actor: EvidenceActor
  /** Originating Session id for verifier evidence attribution. */
  readonly session: SessionId
  /** Producing Session event sequence number. */
  readonly seq: number
  /** Optional calling Agent for `ctx.render` and `ctx.subagents` scoping. */
  readonly agent?: Agent | undefined
  /** Optional override for minimum page count passed to `latex-compile-log`. */
  readonly minPages?: number | undefined
  /** Optional override for maximum page count; defaults to the selected venue's `maxMainPages`. */
  readonly maxPages?: number | undefined
  /** Optional override for required style files; defaults to the selected venue's `requiredStyleFiles`. */
  readonly requiredStyleFiles?: readonly string[] | undefined
  /** Optional override for overfull box bound in points; defaults to configured `overfullBoundPt`. */
  readonly overfullBoundPt?: number | undefined
  /** Optional override for minimum reviewer score in `[0, 1]`; defaults to configured `minReviewScore`. */
  readonly minReviewScore?: number | undefined
  /** Optional override capping rounds for this call; defaults to configured `polishMaxRounds`. */
  readonly maxRounds?: number | undefined
  /** Optional per-call revision callback invoked between failed rounds (overrides configured `manuscriptReviser`). */
  readonly onRevise?: ManuscriptReviserPort['revise'] | undefined
  /** Stops the polish loop when aborted. */
  readonly signal?: AbortSignal | undefined
}

/** Final result returned by {@link ResearchLoopService.runManuscriptPolishLoop}. */
export interface RunManuscriptPolishLoopResult {
  /** Whether the manuscript satisfied all compile, claim-consistency, visual, and reviewer thresholds. */
  readonly passed: boolean
  /** Why the polish loop stopped (`thresholds-passed` or `max-rounds-reached`). */
  readonly stopReason: 'thresholds-passed' | 'max-rounds-reached'
  /** Number of rounds executed (`1..maxRounds`). */
  readonly roundsCompleted: number
  /** Configured maximum rounds bound applied to this run. */
  readonly maxRounds: number
  /** Resolved venue specification, when a venue was selected. */
  readonly venue?: VenueTemplateSpec | undefined
  /** Full per-round reports in execution order. */
  readonly rounds: readonly ManuscriptPolishRoundReport[]
  /** Every campaign `review` node id persisted across all rounds. */
  readonly reviewNodeIds: readonly CampaignNodeId[]
  /** Remaining blocking issues when `passed` is `false`; empty when `passed` is `true`. */
  readonly remainingIssues: readonly string[]
}

/** Internal callback letting the pipeline persist durable `review` nodes on `ctx.researchLoop`. */
export interface RecordReviewNodeInput {
  readonly campaignId: CampaignId
  readonly parentNodeId: CampaignNodeId
  readonly title: string
  readonly summary: string
  readonly status: 'completed' | 'blocked'
  readonly score?: number | undefined
  readonly claimIds?: readonly ClaimId[] | undefined
  readonly metadata: Readonly<Record<string, JsonValue>>
}

/** Dependencies provided by `ResearchLoopServiceImpl` to {@link executeManuscriptPolishLoop}. */
export interface ManuscriptPipelineDeps {
  readonly settings: ResearchLoopSettings
  readonly compiler: ManuscriptCompilerPort
  readonly visualInspector: ManuscriptVisualInspectorPort
  readonly reviewer: ManuscriptReviewerPort
  readonly reviser?: ManuscriptReviserPort | undefined
  readonly getVerifiers: () => VerifierService | undefined
  readonly getEvidence: () => EvidenceService | undefined
  readonly resolveVenue?: ((venueId: ManuscriptVenueId) => VenueTemplateSpec | undefined) | undefined
  readonly reviewerRoleSpecs?: ReadonlyMap<string, ReviewerRoleSpec> | undefined
  readonly recordReviewNode: (input: RecordReviewNodeInput) => Promise<CampaignNodeId>
  readonly signal: AbortSignal
}

/**
 * Create a {@link ManuscriptFilePort} backed by `ctx.fs` inside the execution environment.
 * @param getFs - lazy lookup returning `ctx.fs` when mounted.
 * @returns environment text file port.
 */
export function createFsManuscriptFilePort(getFs: () => FileSystem | undefined): ManuscriptFilePort {
  return {
    async readText(relativePath, cwd, signal) {
      const fs = getFs()
      if (fs === undefined) {
        throw new ResearchLoopError(
          'reading manuscript files requires ctx.fs or an injected manuscriptFiles port',
          'RESEARCH_LOOP_MANUSCRIPT_ERROR',
        )
      }
      const target = await fs.resolve(relativePath, signal === undefined ? { cwd } : { cwd, signal })
      return await fs.readText(target, signal)
    },
    async writeText(relativePath, content, cwd, signal) {
      const fs = getFs()
      if (fs === undefined) {
        throw new ResearchLoopError(
          'writing manuscript files requires ctx.fs or an injected manuscriptFiles port',
          'RESEARCH_LOOP_MANUSCRIPT_ERROR',
        )
      }
      const target = await fs.resolve(relativePath, signal === undefined ? { cwd } : { cwd, signal })
      await fs.writeText(target, content, undefined, signal)
    },
  }
}

function stemOfTexFile(manuscriptFile: string): string {
  return manuscriptFile.replace(/\.tex$/iu, '')
}

function parsePageCountFromLog(logText: string): number {
  const match = OUTPUT_PAGES_PATTERN.exec(logText)
  if (match === null) return 0
  const parsed = Number(match[1])
  return Number.isInteger(parsed) && parsed > 0 ? parsed : 0
}

/**
 * Create a {@link ManuscriptCompilerPort} that runs the configured LaTeX compiler (`latexmk` or `tectonic`)
 * inside the Session's execution environment through `ctx.subprocess` and reads `.log`/`.blg` through `files`.
 * @param getSubprocess - lazy lookup returning `ctx.subprocess` when mounted.
 * @param files - environment file reader for `.log` and `.blg`.
 * @returns environment-confined LaTeX compiler port.
 */
export function createSubprocessCompilerPort(
  getSubprocess: () => Pick<SubprocessRuntime, 'resolveExecutable' | 'spawn'> | undefined,
  files: ManuscriptFilePort,
): ManuscriptCompilerPort {
  return {
    async compile(request): Promise<ManuscriptCompileOutput> {
      const subprocess = getSubprocess()
      if (subprocess === undefined) {
        throw new ResearchLoopError(
          'manuscript compilation requires ctx.subprocess or an injected manuscriptCompiler port',
          'RESEARCH_LOOP_MANUSCRIPT_ERROR',
        )
      }
      const [program, ...flags] = request.compilerCommand
      let executable: string
      try {
        executable = await subprocess.resolveExecutable(program, undefined, request.signal)
      } catch (cause: unknown) {
        if (cause instanceof SubprocessExecutableNotFoundError) {
          throw new ResearchLoopError(
            `configured LaTeX compiler "${program}" is not available in the environment`,
            'RESEARCH_LOOP_MANUSCRIPT_ERROR',
            { cause },
          )
        }
        throw cause
      }
      const timeout = new AbortController()
      const timer = setTimeout(() => { timeout.abort() }, request.timeoutMs)
      try {
        const handle = subprocess.spawn({
          argv: [executable, ...flags, request.manuscriptFile],
          cwd: request.cwd,
          stdio: {
            stdin: 'ignore',
            stdout: { maxBytes: request.maxOutputBytes },
            stderr: { maxBytes: request.maxOutputBytes },
          },
          graceMs: request.graceMs,
          signal: AbortSignal.any([request.signal, timeout.signal]),
        })
        const outcome = await handle.done
        await handle.waitForExit()
        const stem = stemOfTexFile(request.manuscriptFile)
        const logPath = `${stem}.log`
        const blgPath = `${stem}.blg`
        const pdfPath = `${stem}.pdf`
        let logText: string
        try {
          logText = await files.readText(logPath, request.cwd, request.signal)
        } catch (readError: unknown) {
          const stdout = handle.collected.stdout?.readFrom(0).text ?? ''
          const stderr = handle.collected.stderr?.readFrom(0).text ?? ''
          logText = [stdout, stderr].filter(chunk => chunk.length > 0).join('\n')
          if (logText.length === 0) {
            throw new ResearchLoopError(
              `compiler produced neither "${logPath}" nor transcript output`,
              'RESEARCH_LOOP_MANUSCRIPT_ERROR',
              { cause: readError },
            )
          }
        }
        let blgText: string | undefined
        try {
          blgText = await files.readText(blgPath, request.cwd, request.signal)
        } catch (_missingBlg: unknown) {
          // BibTeX transcript is absent when a manuscript does not invoke BibTeX or uses Tectonic's embedded pass.
        }
        return {
          exitCode: outcome.exitCode,
          logText,
          ...blgText === undefined ? {} : { blgText },
          pdfPath,
          pageCount: parsePageCountFromLog(logText),
        }
      } finally {
        clearTimeout(timer)
      }
    },
  }
}

/**
 * Create a {@link ManuscriptVisualInspectorPort} that invokes `ctx.render.render({ kind: 'pdf-page', ... })`
 * and `ctx.render.look({ target: `${pdfPath}#page=${page}` })` on every page of the compiled PDF and passes
 * each looked-at page image to `judge`.
 * @param getRender - lazy lookup returning `ctx.render` when mounted.
 * @param judge - page visual defect evaluator receiving each page's `render` and `look` results.
 * @returns page-by-page visual inspector port.
 */
export function createRenderVisualInspector(
  getRender: () => RenderService | undefined,
  judge: ManuscriptPageVisualJudgePort,
): ManuscriptVisualInspectorPort {
  return {
    async inspectPages(request): Promise<readonly PageVisualInspection[]> {
      if (request.pageCount <= 0) return []
      const renderService = getRender()
      if (renderService === undefined) {
        throw new ResearchLoopError(
          'visual page inspection requires ctx.render or an injected manuscriptVisualInspector port',
          'RESEARCH_LOOP_MANUSCRIPT_ERROR',
        )
      }
      const inspections: PageVisualInspection[] = []
      for (let page = 1; page <= request.pageCount; page++) {
        if (request.signal.aborted) {
          throw new ResearchLoopError('manuscript visual inspection aborted', 'RESEARCH_LOOP_MANUSCRIPT_ERROR')
        }
        const rendered = await renderService.render(
          {
            kind: 'pdf-page',
            source: request.pdfPath,
            options: { format: 'png', pages: [page] },
          },
          { agent: request.agent, signal: request.signal },
        )
        const lookTarget = `${request.pdfPath}#page=${page}`
        const look = await renderService.look(
          { target: lookTarget },
          { agent: request.agent, signal: request.signal },
        )
        const findings = await judge.inspectPage({
          page,
          pdfPath: request.pdfPath,
          rendered,
          look,
          venue: request.venue,
          round: request.round,
          signal: request.signal,
        })
        const firstOutput = rendered.outputs[0]
        inspections.push({
          page,
          renderedPath: firstOutput?.path ?? `${request.pdfPath}#page=${page}`,
          lookTarget,
          fullWidth: look.fullWidth,
          fullHeight: look.fullHeight,
          imageAttachmentId: look.image.attachmentId,
          findings,
        })
      }
      return inspections
    },
  }
}

function serializeFindings(findings: readonly Finding[]): JsonValue[] {
  return findings.map(item => ({
    code: item.code,
    message: item.message,
    ...item.location === undefined ? {} : { location: item.location },
  }))
}

function serializeVisualFindings(findings: readonly VisualPageFinding[]): JsonValue[] {
  return findings.map(item => ({
    page: item.page,
    kind: item.kind,
    severity: item.severity,
    message: item.message,
    ...item.location === undefined ? {} : { location: item.location },
  }))
}

function buildDirectVerifierRuntime(
  evidence: EvidenceService,
  overfullBoundPt: number,
  options: {
    readonly claim: string
    readonly createdBy: EvidenceActor
    readonly session: SessionId
    readonly seq: number
    readonly cwd: string
    readonly signal: AbortSignal
  },
): VerifierRuntime {
  const settings = resolveVerifierSettings(VerifyConfig({ overfullBoundPt }))
  return {
    settings,
    options,
    signal: options.signal,
    evidence,
    process: {
      run: () => Promise.reject(new ResearchLoopError('direct latex verifier fallback does not spawn processes', 'RESEARCH_LOOP_MANUSCRIPT_ERROR')),
    },
    files: {
      readText: () => Promise.reject(new ResearchLoopError('direct latex verifier fallback expects inline text inputs', 'RESEARCH_LOOP_MANUSCRIPT_ERROR')),
    },
    judge: {
      judge: () => Promise.reject(new ResearchLoopError('direct latex verifier fallback does not call judge models', 'RESEARCH_LOOP_MANUSCRIPT_ERROR')),
    },
  }
}

async function runLatexLogCheck(
  artifact: LatexLogArtifact,
  claimText: string,
  deps: ManuscriptPipelineDeps,
  input: RunManuscriptPolishLoopInput,
  overfullBoundPt: number,
  signal: AbortSignal,
): Promise<{
  readonly claimId?: ClaimId | undefined
  readonly status: VerdictStatus
  readonly confidence: number
  readonly findings: readonly Finding[]
}> {
  const verifiers = deps.getVerifiers()
  if (verifiers !== undefined) {
    const result = await verifiers.verifyDetailed('latex-compile-log', artifact, {
      claim: claimText,
      claimKind: 'fact',
      createdBy: input.actor,
      session: input.session,
      seq: input.seq,
      cwd: input.cwd,
      signal,
    })
    return {
      claimId: result.claimId,
      status: result.status,
      confidence: result.confidence,
      findings: result.findings,
    }
  }
  const evidence = deps.getEvidence()
  if (evidence === undefined) {
    throw new ResearchLoopError(
      'latex-compile-log verification requires ctx.verifiers or ctx.evidence',
      'RESEARCH_LOOP_MANUSCRIPT_ERROR',
    )
  }
  const runtime = buildDirectVerifierRuntime(evidence, overfullBoundPt, {
    claim: claimText,
    createdBy: input.actor,
    session: input.session,
    seq: input.seq,
    cwd: input.cwd,
    signal,
  })
  const verdict = await latexLogVerifier.run(artifact, runtime)
  return {
    status: verdict.status,
    confidence: verdict.confidence,
    findings: verdict.findings,
  }
}

async function runLatexClaimsCheck(
  artifact: LatexClaimsArtifact,
  claimText: string,
  deps: ManuscriptPipelineDeps,
  input: RunManuscriptPolishLoopInput,
  overfullBoundPt: number,
  signal: AbortSignal,
): Promise<{
  readonly claimId?: ClaimId | undefined
  readonly status: VerdictStatus
  readonly confidence: number
  readonly findings: readonly Finding[]
}> {
  const verifiers = deps.getVerifiers()
  if (verifiers !== undefined) {
    const result = await verifiers.verifyDetailed('latex-claim-consistency', artifact, {
      claim: claimText,
      claimKind: 'fact',
      createdBy: input.actor,
      session: input.session,
      seq: input.seq,
      cwd: input.cwd,
      signal,
    })
    return {
      claimId: result.claimId,
      status: result.status,
      confidence: result.confidence,
      findings: result.findings,
    }
  }
  const evidence = deps.getEvidence()
  if (evidence === undefined) {
    throw new ResearchLoopError(
      'latex-claim-consistency verification requires ctx.verifiers or ctx.evidence',
      'RESEARCH_LOOP_MANUSCRIPT_ERROR',
    )
  }
  const runtime = buildDirectVerifierRuntime(evidence, overfullBoundPt, {
    claim: claimText,
    createdBy: input.actor,
    session: input.session,
    seq: input.seq,
    cwd: input.cwd,
    signal,
  })
  const verdict = await latexClaimsVerifier.run(artifact, runtime)
  return {
    status: verdict.status,
    confidence: verdict.confidence,
    findings: verdict.findings,
  }
}

function collectRemainingIssues(round: ManuscriptPolishRoundReport, minReviewScore: number): readonly string[] {
  const issues: string[] = []
  for (const item of round.compileLog.findings) {
    issues.push(`[latex-compile-log:${item.code}] ${item.message}`)
  }
  for (const item of round.claimConsistency.findings) {
    issues.push(`[latex-claim-consistency:${item.code}] ${item.message}`)
  }
  for (const item of round.visual.findings) {
    if (item.severity === 'error') {
      issues.push(`[visual:p${item.page}:${item.kind}] ${item.message}`)
    }
  }
  for (const review of round.reviews) {
    if (review.score < minReviewScore) {
      issues.push(`[review:${review.role}] score ${review.score.toFixed(2)} below minReviewScore ${minReviewScore.toFixed(2)}`)
    }
    for (const finding of review.findings) {
      if (finding.severity === 'major') {
        issues.push(`[review:${review.role}:major] ${finding.message}`)
      }
    }
  }
  return issues
}

function normalizePolishStages(
  stages: readonly ManuscriptPolishStage[],
  campaignId: CampaignId,
): readonly ManuscriptPolishStage[] {
  if (stages.length === 0) {
    throw new ResearchLoopError('polish stages must contain at least one stage', 'RESEARCH_LOOP_INPUT_INVALID', { campaignId })
  }
  const seen = new Set<ManuscriptPolishStage>()
  const normalized: ManuscriptPolishStage[] = []
  for (const stage of stages) {
    if (!VALID_POLISH_STAGE_SET.has(stage)) {
      throw new ResearchLoopError(`unsupported polish stage "${stage}"`, 'RESEARCH_LOOP_INPUT_INVALID', { campaignId })
    }
    if (!seen.has(stage)) {
      seen.add(stage)
      normalized.push(stage)
    }
  }
  return normalized
}

function buildRoleSpecMap(provided?: ReadonlyMap<string, ReviewerRoleSpec>): ReadonlyMap<string, ReviewerRoleSpec> {
  if (provided !== undefined) return provided
  return new Map<string, ReviewerRoleSpec>(Object.entries(REVIEWER_ROLE_SPECS))
}

function resolveActiveReviewerRoles(
  requested: readonly ManuscriptReviewerRole[] | undefined,
  roleSpecs: ReadonlyMap<string, ReviewerRoleSpec>,
  campaignId: CampaignId,
): readonly ManuscriptReviewerRole[] {
  if (requested === undefined) {
    return [...roleSpecs.keys()]
  }
  const seen = new Set<string>()
  const resolved: ManuscriptReviewerRole[] = []
  for (const role of requested) {
    if (!roleSpecs.has(role)) {
      throw new ResearchLoopError(
        `reviewer role "${role}" is not registered`,
        'RESEARCH_LOOP_INPUT_INVALID',
        { campaignId },
      )
    }
    if (seen.has(role)) {
      throw new ResearchLoopError(
        `duplicate reviewer role "${role}" in reviewerRoles`,
        'RESEARCH_LOOP_INPUT_INVALID',
        { campaignId },
      )
    }
    seen.add(role)
    resolved.push(role)
  }
  return resolved
}

/**
 * Execute the full or staged manuscript build, verification (`latex-compile-log`, `latex-claim-consistency`),
 * page-by-page `render('pdf-page')` + `look` inspection, and multi-reviewer polish loop, recording every finding
 * as `review` nodes in the campaign graph and stopping once thresholds pass or `polishMaxRounds` is reached.
 * @param input - campaign, manuscript sources, generated macros, claims map, venue, and execution parameters.
 * @param parentNodeId - verified parent node id inside `input.campaignId` for attaching `review` nodes.
 * @param deps - validated settings, environment ports, open venue/reviewer registries, Cordis lookups, and campaign graph recorder.
 * @returns complete round-by-round results, persisted `review` node ids, and pass/stop verdict.
 */
export async function executeManuscriptPolishLoop(
  input: RunManuscriptPolishLoopInput,
  parentNodeId: CampaignNodeId,
  deps: ManuscriptPipelineDeps,
): Promise<RunManuscriptPolishLoopResult> {
  if (input.title.trim().length === 0) {
    throw new ResearchLoopError('manuscript title must be non-empty', 'RESEARCH_LOOP_INPUT_INVALID', { campaignId: input.campaignId })
  }
  if (input.manuscriptFile.trim().length === 0) {
    throw new ResearchLoopError('manuscriptFile must be non-empty', 'RESEARCH_LOOP_INPUT_INVALID', { campaignId: input.campaignId })
  }
  if (input.cwd.trim().length === 0) {
    throw new ResearchLoopError('cwd must be non-empty', 'RESEARCH_LOOP_INPUT_INVALID', { campaignId: input.campaignId })
  }
  if (input.manuscriptSources.length === 0) {
    throw new ResearchLoopError('manuscriptSources must contain at least one source file', 'RESEARCH_LOOP_INPUT_INVALID', { campaignId: input.campaignId })
  }

  const maxRounds = input.maxRounds ?? deps.settings.polishMaxRounds
  if (!Number.isInteger(maxRounds) || maxRounds < 1) {
    throw new ResearchLoopError('maxRounds must be a positive integer', 'RESEARCH_LOOP_INPUT_INVALID', { campaignId: input.campaignId })
  }
  const minReviewScore = input.minReviewScore ?? deps.settings.minReviewScore
  if (!Number.isFinite(minReviewScore) || minReviewScore < 0 || minReviewScore > 1) {
    throw new ResearchLoopError('minReviewScore must be between 0 and 1', 'RESEARCH_LOOP_INPUT_INVALID', { campaignId: input.campaignId })
  }
  const overfullBoundPt = input.overfullBoundPt ?? deps.settings.overfullBoundPt
  if (!Number.isFinite(overfullBoundPt) || overfullBoundPt < 0) {
    throw new ResearchLoopError('overfullBoundPt must be a non-negative finite number', 'RESEARCH_LOOP_INPUT_INVALID', { campaignId: input.campaignId })
  }

  const resolveVenue = deps.resolveVenue ?? ((id: ManuscriptVenueId) => getVenueTemplate(id))
  let venueSpec: VenueTemplateSpec | undefined
  if (input.venue !== undefined) {
    venueSpec = resolveVenue(input.venue)
    if (venueSpec === undefined) {
      throw new ResearchLoopError(
        `manuscript venue "${input.venue}" is not registered; register it with registerVenue() or config.venues`,
        'RESEARCH_LOOP_INPUT_INVALID',
        { campaignId: input.campaignId },
      )
    }
  }
  const roleSpecs = buildRoleSpecMap(deps.reviewerRoleSpecs)
  const activeReviewerRoles = resolveActiveReviewerRoles(input.reviewerRoles, roleSpecs, input.campaignId)
  const staticStages = input.stages === undefined
    ? MANUSCRIPT_POLISH_STAGES
    : normalizePolishStages(input.stages, input.campaignId)

  const requiredStyleFiles = [...(input.requiredStyleFiles ?? venueSpec?.requiredStyleFiles ?? [])]
  const maxPages = input.maxPages ?? venueSpec?.maxMainPages
  const stem = stemOfTexFile(input.manuscriptFile)

  const combinedSignal = input.signal === undefined
    ? deps.signal
    : AbortSignal.any([deps.signal, input.signal])

  const rounds: ManuscriptPolishRoundReport[] = []
  const allReviewNodeIds: CampaignNodeId[] = []

  const stagesPerRound: readonly (readonly ManuscriptPolishStage[])[] = Array.from({ length: maxRounds }, (_, idx) => {
    const roundNumber = idx + 1
    return input.stagesForRound === undefined
      ? staticStages
      : normalizePolishStages(input.stagesForRound(roundNumber, maxRounds), input.campaignId)
  })

  for (let round = 1; round <= maxRounds; round++) {
    if (combinedSignal.aborted) {
      throw new ResearchLoopError('manuscript polish loop aborted', 'RESEARCH_LOOP_MANUSCRIPT_ERROR', { campaignId: input.campaignId })
    }

    const roundStages = stagesPerRound[round - 1] ?? staticStages
    const runCompile = roundStages.includes('compile')
    const runVerify = roundStages.includes('verify')
    const runVisual = roundStages.includes('visual')
    const runReview = roundStages.includes('review')

    // 1. Compile inside the environment with configured latexmk or tectonic command.
    let compiled: ManuscriptCompileOutput | undefined
    if (runCompile) {
      compiled = await deps.compiler.compile({
        compilerCommand: deps.settings.latexCompiler,
        manuscriptFile: input.manuscriptFile,
        cwd: input.cwd,
        round,
        timeoutMs: deps.settings.latexCompileTimeoutMs,
        graceMs: deps.settings.compilerGraceMs,
        maxOutputBytes: deps.settings.compilerMaxOutputBytes,
        signal: combinedSignal,
      })
    }

    const compileExitCode = compiled?.exitCode ?? null
    const pdfPath = compiled?.pdfPath ?? `${stem}.pdf`
    const pageCount = compiled === undefined ? 0 : (compiled.pageCount ?? parsePageCountFromLog(compiled.logText))
    const manuscriptSources = compiled?.manuscriptSources ?? input.manuscriptSources
    const generatedSources = compiled?.generatedSources ?? input.generatedSources
    const claimsMap = compiled?.claimsMap ?? input.claimsMap

    const [primarySource, ...otherSources] = manuscriptSources
    if (primarySource === undefined) {
      throw new ResearchLoopError('manuscriptSources cannot become empty during compilation', 'RESEARCH_LOOP_MANUSCRIPT_ERROR', { campaignId: input.campaignId })
    }

    const roundReviewNodeIds: CampaignNodeId[] = []

    // 2 & 3. Run `latex-compile-log` and `latex-claim-consistency` verifiers when `verify` is enabled.
    let compileLogStage: VerifierStageReport
    let claimConsistencyStage: VerifierStageReport
    if (runVerify) {
      if (compiled !== undefined) {
        const logArtifact: LatexLogArtifact = {
          log: { text: compiled.logText, label: `${stem}.log` },
          ...compiled.blgText === undefined ? {} : { blg: { text: compiled.blgText, label: `${stem}.blg` } },
          ...input.minPages === undefined ? {} : { minPages: input.minPages },
          ...maxPages === undefined ? {} : { maxPages },
          requiredStyleFiles,
          overfullBoundPt,
        }
        const logVerdict = await runLatexLogCheck(
          logArtifact,
          `Manuscript "${input.title}" round ${round} passes latex-compile-log`,
          deps,
          input,
          overfullBoundPt,
          combinedSignal,
        )
        const logReviewNodeId = await deps.recordReviewNode({
          campaignId: input.campaignId,
          parentNodeId,
          title: `Compile-log check (round ${round}): ${input.title}`,
          summary: logVerdict.status === 'supported'
            ? `Clean LaTeX build (${pageCount} page(s), zero compile-log findings).`
            : `${logVerdict.findings.length} compile-log finding(s): ${logVerdict.findings.map(f => f.code).join(', ')}.`,
          status: logVerdict.status === 'supported' ? 'completed' : 'blocked',
          score: logVerdict.status === 'supported' ? 1 : 0,
          claimIds: logVerdict.claimId === undefined ? [] : [logVerdict.claimId],
          metadata: {
            stage: 'latex-compile-log',
            round,
            status: logVerdict.status,
            pageCount,
            findings: serializeFindings(logVerdict.findings),
          },
        })
        roundReviewNodeIds.push(logReviewNodeId)
        compileLogStage = {
          verifier: 'latex-compile-log',
          ...logVerdict.claimId === undefined ? {} : { claimId: logVerdict.claimId },
          status: logVerdict.status,
          confidence: logVerdict.confidence,
          findings: logVerdict.findings,
          reviewNodeId: logReviewNodeId,
        }
      } else {
        compileLogStage = {
          verifier: 'latex-compile-log',
          status: 'supported',
          confidence: 1,
          findings: [],
          skipped: true,
        }
      }

      const claimsArtifact: LatexClaimsArtifact = {
        files: [
          { text: primarySource.text, label: primarySource.label },
          ...otherSources.map(source => ({ text: source.text, label: source.label })),
        ],
        generated: generatedSources.map(source => ({ text: source.text, label: source.label })),
        claims: { ...claimsMap },
      }
      const claimsVerdict = await runLatexClaimsCheck(
        claimsArtifact,
        `Manuscript "${input.title}" round ${round} passes latex-claim-consistency`,
        deps,
        input,
        overfullBoundPt,
        combinedSignal,
      )
      const claimsReviewNodeId = await deps.recordReviewNode({
        campaignId: input.campaignId,
        parentNodeId,
        title: `Claim-consistency check (round ${round}): ${input.title}`,
        summary: claimsVerdict.status === 'supported'
          ? 'All table and headline numbers come from verified evidence macros.'
          : `${claimsVerdict.findings.length} claim-consistency finding(s): ${claimsVerdict.findings.map(f => f.code).join(', ')}.`,
        status: claimsVerdict.status === 'supported' ? 'completed' : 'blocked',
        score: claimsVerdict.status === 'supported' ? 1 : 0,
        claimIds: claimsVerdict.claimId === undefined ? [] : [claimsVerdict.claimId],
        metadata: {
          stage: 'latex-claim-consistency',
          round,
          status: claimsVerdict.status,
          findings: serializeFindings(claimsVerdict.findings),
        },
      })
      roundReviewNodeIds.push(claimsReviewNodeId)
      claimConsistencyStage = {
        verifier: 'latex-claim-consistency',
        ...claimsVerdict.claimId === undefined ? {} : { claimId: claimsVerdict.claimId },
        status: claimsVerdict.status,
        confidence: claimsVerdict.confidence,
        findings: claimsVerdict.findings,
        reviewNodeId: claimsReviewNodeId,
      }
    } else {
      compileLogStage = {
        verifier: 'latex-compile-log',
        status: 'supported',
        confidence: 1,
        findings: [],
        skipped: true,
      }
      claimConsistencyStage = {
        verifier: 'latex-claim-consistency',
        status: 'supported',
        confidence: 1,
        findings: [],
        skipped: true,
      }
    }

    // 4. Render and inspect every page via `render('pdf-page', ...)` + `look(...)` when `visual` is enabled.
    let visualStage: VisualStageReport
    if (runVisual) {
      const pages = pageCount > 0
        ? await deps.visualInspector.inspectPages({
          pdfPath,
          pageCount,
          venue: venueSpec,
          round,
          agent: input.agent,
          signal: combinedSignal,
        })
        : []
      const visualFindings: VisualPageFinding[] = pages.flatMap(page => [...page.findings])
      const visualBlockingErrors = visualFindings.filter(finding => finding.severity === 'error')
      const visualPassed = pageCount > 0 && pages.length === pageCount && visualBlockingErrors.length === 0
      const visualReviewNodeId = await deps.recordReviewNode({
        campaignId: input.campaignId,
        parentNodeId,
        title: `Visual page inspection (round ${round}): ${input.title}`,
        summary: visualPassed
          ? `Inspected all ${pages.length} rendered page(s) via render(pdf-page) + look with zero blocking visual defects.`
          : pageCount === 0
            ? 'Visual inspection skipped because compilation produced no PDF pages.'
            : `${visualBlockingErrors.length} blocking visual defect(s) across ${pages.length} inspected page(s).`,
        status: visualPassed ? 'completed' : 'blocked',
        score: visualPassed ? 1 : 0,
        metadata: {
          stage: 'visual-inspection',
          round,
          pdfPath,
          pagesInspected: pages.length,
          findings: serializeVisualFindings(visualFindings),
        },
      })
      roundReviewNodeIds.push(visualReviewNodeId)
      visualStage = {
        pagesInspected: pages.length,
        pages,
        findings: visualFindings,
        passed: visualPassed,
        reviewNodeId: visualReviewNodeId,
      }
    } else {
      visualStage = {
        pagesInspected: 0,
        pages: [],
        findings: [],
        passed: true,
        skipped: true,
      }
    }

    // 5. Run active independent reviewer subagents when `review` is enabled.
    const recordedReviews: RecordedReviewerVerdict[] = []
    if (runReview && activeReviewerRoles.length > 0) {
      const reviewerTimeout = new AbortController()
      const reviewerTimer = setTimeout(() => { reviewerTimeout.abort() }, deps.settings.reviewerTimeoutMs)
      let rawReviews: readonly ManuscriptReviewResult[]
      try {
        rawReviews = await runAllManuscriptReviewers(deps.reviewer, {
          round,
          manuscriptTitle: input.title,
          venue: venueSpec,
          manuscriptText: manuscriptSources.map(s => `% --- ${s.label} ---\n${s.text}`).join('\n\n'),
          compileFindings: compileLogStage.findings,
          claimFindings: claimConsistencyStage.findings,
          visualFindings: visualStage.findings,
          reviewerRoutes: deps.settings.reviewerRoutes,
          roles: activeReviewerRoles,
          roleSpecs,
          parent: input.agent,
          signal: AbortSignal.any([combinedSignal, reviewerTimeout.signal]),
        })
      } finally {
        clearTimeout(reviewerTimer)
      }

      for (const review of rawReviews) {
        const majorCount = review.findings.filter(f => f.severity === 'major').length
        const passed = review.score >= minReviewScore && majorCount === 0
        const reviewNodeId = await deps.recordReviewNode({
          campaignId: input.campaignId,
          parentNodeId,
          title: `Reviewer [${review.role}] (round ${round}): ${input.title}`,
          summary: review.summary,
          status: passed ? 'completed' : 'blocked',
          score: review.score,
          metadata: {
            stage: 'subagent-review',
            role: review.role,
            round,
            score: review.score,
            passed,
            ...review.modelRoute === undefined
              ? {}
              : { modelRoute: { provider: review.modelRoute.provider, model: review.modelRoute.model } },
            findings: review.findings.map(item => ({
              severity: item.severity,
              message: item.message,
              ...item.location === undefined ? {} : { location: item.location },
            })),
          },
        })
        roundReviewNodeIds.push(reviewNodeId)
        recordedReviews.push({
          ...review,
          reviewNodeId,
          passed,
        })
      }
    }

    allReviewNodeIds.push(...roundReviewNodeIds)

    const roundPassed = compileLogStage.status === 'supported'
      && claimConsistencyStage.status === 'supported'
      && visualStage.passed
      && recordedReviews.every(review => review.passed)

    const roundReport: ManuscriptPolishRoundReport = {
      round,
      stagesExecuted: roundStages,
      compileExitCode,
      pdfPath,
      pageCount,
      compileLog: compileLogStage,
      claimConsistency: claimConsistencyStage,
      visual: visualStage,
      reviews: recordedReviews,
      passed: roundPassed,
      reviewNodeIds: roundReviewNodeIds,
    }
    rounds.push(roundReport)

    const futureStagesPending = input.stagesForRound !== undefined
      && round < maxRounds
      && stagesPerRound.slice(round).some(laterStages => laterStages.some(stage => !roundStages.includes(stage)))

    if (roundPassed && !futureStagesPending) {
      return {
        passed: true,
        stopReason: 'thresholds-passed',
        roundsCompleted: round,
        maxRounds,
        ...venueSpec === undefined ? {} : { venue: venueSpec },
        rounds,
        reviewNodeIds: allReviewNodeIds,
        remainingIssues: [],
      }
    }

    if (round < maxRounds) {
      const revise = input.onRevise ?? (deps.reviser === undefined ? undefined : deps.reviser.revise.bind(deps.reviser))
      if (revise !== undefined) {
        await revise(roundReport, round + 1, combinedSignal)
      }
    }
  }

  const lastRound = rounds.at(-1)
  return {
    passed: false,
    stopReason: 'max-rounds-reached',
    roundsCompleted: maxRounds,
    maxRounds,
    ...venueSpec === undefined ? {} : { venue: venueSpec },
    rounds,
    reviewNodeIds: allReviewNodeIds,
    remainingIssues: lastRound === undefined ? [] : collectRemainingIssues(lastRound, minReviewScore),
  }
}
