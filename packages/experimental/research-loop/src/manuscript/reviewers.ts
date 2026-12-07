/**
 * Four independent manuscript reviewer subagents (`novelty-positioning`, `methodology-statistics`,
 * `proofs-equations`, and `prose-clarity`) dispatched on configured model routes through `ctx.subagents`
 * or an injected {@link ManuscriptReviewerPort}.
 * @module @moonweaveai/cantilune-experimental-research-loop/manuscript/reviewers
 */

import type { Agent } from '@moonweaveai/cantilune-agent'
import type { Finding } from '@moonweaveai/cantilune-experimental-verify'
import type { SubagentActivation, SubagentActivationSpec } from '@moonweaveai/cantilune-subagent'
import type { ObjectJsonSchema } from '@moonweaveai/cantilune-tools'
import { z } from 'zod'
import type { ReviewerModelRoute } from '../config.ts'
import { ResearchLoopError, type ResearchLoopErrorCode } from '../errors.ts'
import {
  MANUSCRIPT_REVIEWER_ROLES,
  isValidRegistryId,
  type BuiltinManuscriptReviewerRole,
  type ManuscriptReviewerRole,
  type VisualDefectKind,
} from '../ids.ts'
import type { VenueTemplateSpec } from './venues.ts'

/** Severity level of one finding reported by a manuscript reviewer subagent. */
export type ManuscriptReviewSeverity = 'major' | 'minor' | 'nit'

/** One structured defect found during page-by-page `render('pdf-page')` + `look` inspection. */
export interface VisualPageFinding {
  /** One-based PDF page number where the defect was observed. */
  readonly page: number
  /** Visual defect category. */
  readonly kind: VisualDefectKind
  /** Blocking error vs advisory warning. */
  readonly severity: 'error' | 'warning'
  /** Actionable description of the observed visual defect. */
  readonly message: string
  /** Optional figure, table, or region label on the page. */
  readonly location?: string | undefined
}

/** One structured critique item returned by a manuscript reviewer subagent. */
export interface ManuscriptReviewFinding {
  /** Severity (`major` blocks passing thresholds; `minor` and `nit` are advisory). */
  readonly severity: ManuscriptReviewSeverity
  /** Actionable critique message. */
  readonly message: string
  /** Optional section, equation, theorem, table, or page reference. */
  readonly location?: string | undefined
}

/** Structured verdict returned by one manuscript reviewer subagent. */
export interface ManuscriptReviewResult {
  /** Reviewer role that produced this review. */
  readonly role: ManuscriptReviewerRole
  /** Normalized quality score in `[0, 1]`. */
  readonly score: number
  /** Concise review synthesis. */
  readonly summary: string
  /** Concrete findings raised by this reviewer. */
  readonly findings: readonly ManuscriptReviewFinding[]
  /** Configured model route dispatched for this reviewer, when explicitly routed. */
  readonly modelRoute?: ReviewerModelRoute | undefined
}

/** Input passed to one manuscript reviewer subagent invocation. */
export interface ManuscriptReviewerRequest {
  /** Reviewer specialization (built-in or registered custom role). */
  readonly role: ManuscriptReviewerRole
  /** Rubric specification for `role`; populated automatically for both built-in and custom registered roles. */
  readonly roleSpec?: ReviewerRoleSpec | undefined
  /** One-based polish round number. */
  readonly round: number
  /** Manuscript title. */
  readonly manuscriptTitle: string
  /** Target venue template specification, when selected. */
  readonly venue?: VenueTemplateSpec | undefined
  /** Concatenated LaTeX manuscript sources being reviewed. */
  readonly manuscriptText: string
  /** Findings from `latex-compile-log` in this round. */
  readonly compileFindings: readonly Finding[]
  /** Findings from `latex-claim-consistency` in this round. */
  readonly claimFindings: readonly Finding[]
  /** Findings from page-by-page `render('pdf-page')` + `look` in this round. */
  readonly visualFindings: readonly VisualPageFinding[]
  /** Configured model route for this role; `undefined` lets the subagent provider pick its default. */
  readonly route?: ReviewerModelRoute | undefined
  /** Parent Agent owning child review subagent sessions, when running inside an Agent session. */
  readonly parent?: Agent | undefined
  /** Cooperative abort signal combining caller cancellation, timeout, and service disposal. */
  readonly signal: AbortSignal
}

/** Injectable port executing one manuscript reviewer subagent. */
export interface ManuscriptReviewerPort {
  /**
   * Run one specialized manuscript reviewer and return its validated structured verdict.
   * @param request - role, round, manuscript sources, verifier/visual findings, optional route, and abort signal.
   * @returns structured score, summary, and findings.
   */
  review(request: ManuscriptReviewerRequest): Promise<ManuscriptReviewResult>
}

/** Subset of `ctx.subagents` needed by {@link createSubagentReviewerPort}. */
export interface ManuscriptSubagentStarter {
  /**
   * Start one managed child subagent activation.
   * @param spec - provider, label, request, abort signal, and delivery mode.
   * @returns handle to the running subagent activation.
   */
  startActivation(spec: SubagentActivationSpec): Promise<SubagentActivation>
}

/** Rubric definition for one manuscript reviewer subagent role (built-in or custom). */
export interface ReviewerRoleSpec {
  /** Stable lowercase kebab-case role identifier. */
  readonly role: ManuscriptReviewerRole
  /** Human-readable reviewer title. */
  readonly title: string
  /** Concise evaluation mandate embedded into the reviewer prompt. */
  readonly mandate: string
  /** Checklist items the reviewer must evaluate. */
  readonly criteria: readonly string[]
}

/** Static rubric specifications for the four built-in manuscript reviewer roles. */
export const REVIEWER_ROLE_SPECS: Readonly<Record<BuiltinManuscriptReviewerRole, ReviewerRoleSpec>> = {
  'novelty-positioning': {
    role: 'novelty-positioning',
    title: 'Novelty and Positioning Reviewer',
    mandate: 'Evaluate originality, contribution framing, related-work coverage, and whether claims are scoped accurately against prior art.',
    criteria: [
      'Contributions are concrete, falsifiable, and clearly differentiated from prior methods.',
      'Related work cites foundational and contemporaneous baselines fairly without strawmen.',
      'Limitations and negative results are disclosed honestly without overclaiming.',
    ],
  },
  'methodology-statistics': {
    role: 'methodology-statistics',
    title: 'Methodology and Statistics Reviewer',
    mandate: 'Evaluate experimental design, baselines, ablations, statistical rigor, variance reporting, and alignment with verified evidence claims.',
    criteria: [
      'Baselines and ablations isolate every claimed mechanism fairly under matched budgets.',
      'Metrics report uncertainty, seeds, or significance and match verified evidence runs.',
      'Data leakage, temporal cutoff compliance, and confounding variables are explicitly addressed.',
    ],
  },
  'proofs-equations': {
    role: 'proofs-equations',
    title: 'Proofs and Equations Reviewer',
    mandate: 'Audit mathematical notation, assumptions, theorem statements, proof steps, dimensional consistency, and algorithmic complexity derivations.',
    criteria: [
      'Symbols and indices are defined before use and remain consistent across sections and appendices.',
      'Every theorem and proposition states exact assumptions and every proof step follows logically.',
      'Equations, bounds, and complexity expressions match the stated algorithm and implementation.',
    ],
  },
  'prose-clarity': {
    role: 'prose-clarity',
    title: 'Prose and Clarity Reviewer',
    mandate: 'Audit exposition clarity, narrative flow, figure/table caption self-containment, terminology precision, and venue formatting compliance.',
    criteria: [
      'Abstract, introduction, and conclusion tell a coherent story backed by generated metric macros.',
      'Figures, tables, and captions are self-contained, legible, and explicitly discussed in the text.',
      'Prose is concise, unambiguous, free of undefined jargon, and compliant with venue rules.',
    ],
  },
}

/** Object-rooted JSON Schema passed to `ctx.subagents` for structured reviewer output. */
export const MANUSCRIPT_REVIEWER_OUTPUT_SCHEMA: ObjectJsonSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['score', 'summary', 'findings'],
  properties: {
    score: {
      type: 'number',
      description: 'Normalized review score in [0, 1] where 1 is publication-ready.',
    },
    summary: {
      type: 'string',
      description: 'Concise overall critique for this reviewer role.',
    },
    findings: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['severity', 'message'],
        properties: {
          severity: { type: 'string', enum: ['major', 'minor', 'nit'] },
          message: { type: 'string' },
          location: { type: 'string' },
        },
      },
    },
  },
}

/** Zod schema validating structured JSON returned by a reviewer subagent or custom reviewer port. */
export const manuscriptReviewerOutputSchema: z.ZodType<{
  readonly score: number
  readonly summary: string
  readonly findings: readonly ManuscriptReviewFinding[]
}> = z.object({
  score: z.number().min(0).max(1),
  summary: z.string().trim().min(1),
  findings: z.array(z.object({
    severity: z.enum(['major', 'minor', 'nit']),
    message: z.string().trim().min(1),
    location: z.string().trim().min(1).optional(),
  })),
})

/**
 * Validate and normalize a manuscript reviewer role specification before adding it to a registry.
 * @param input - candidate reviewer role rubric specification.
 * @param errorCode - error code raised on validation failure; defaults to `RESEARCH_LOOP_INPUT_INVALID`.
 * @returns validated immutable {@link ReviewerRoleSpec}.
 * @throws ResearchLoopError when the role id, title, mandate, or criteria list is malformed.
 */
export function validateReviewerRoleSpec(
  input: ReviewerRoleSpec,
  errorCode: ResearchLoopErrorCode = 'RESEARCH_LOOP_INPUT_INVALID',
): ReviewerRoleSpec {
  const role = input.role.trim()
  if (!isValidRegistryId(role)) {
    throw new ResearchLoopError(
      `reviewer role "${input.role}" must be a non-empty lowercase kebab-case identifier`,
      errorCode,
    )
  }
  const title = input.title.trim()
  if (title.length === 0) {
    throw new ResearchLoopError(`reviewer role "${role}" requires a non-empty title`, errorCode)
  }
  const mandate = input.mandate.trim()
  if (mandate.length === 0) {
    throw new ResearchLoopError(`reviewer role "${role}" requires a non-empty mandate`, errorCode)
  }
  if (input.criteria.length === 0) {
    throw new ResearchLoopError(`reviewer role "${role}" requires at least one criterion`, errorCode)
  }
  const criteria = input.criteria.map((line) => {
    const trimmed = line.trim()
    if (trimmed.length === 0) {
      throw new ResearchLoopError(`reviewer role "${role}" criteria entries must be non-empty`, errorCode)
    }
    return trimmed
  })
  return { role, title, mandate, criteria }
}

function resolveBuiltinReviewerRoleSpec(role: ManuscriptReviewerRole): ReviewerRoleSpec | undefined {
  return Object.prototype.hasOwnProperty.call(REVIEWER_ROLE_SPECS, role)
    ? REVIEWER_ROLE_SPECS[role as BuiltinManuscriptReviewerRole]
    : undefined
}

/**
 * Build the complete prompt delivered to one manuscript reviewer subagent.
 * @param request - reviewer role, optional custom role spec, polish round, manuscript text, venue spec, and upstream findings.
 * @param roleSpec - optional explicit rubric overriding `request.roleSpec` or built-in {@link REVIEWER_ROLE_SPECS}.
 * @returns structured instruction prompt.
 * @throws ResearchLoopError `RESEARCH_LOOP_INPUT_INVALID` when no rubric spec exists for `request.role`.
 */
export function buildReviewerPrompt(request: ManuscriptReviewerRequest, roleSpec?: ReviewerRoleSpec): string {
  const spec = roleSpec ?? request.roleSpec ?? resolveBuiltinReviewerRoleSpec(request.role)
  if (spec === undefined) {
    throw new ResearchLoopError(
      `reviewer role "${request.role}" is not registered; register it with registerReviewerRole() or pass roleSpec`,
      'RESEARCH_LOOP_INPUT_INVALID',
    )
  }
  const venueLine = request.venue === undefined
    ? 'Target venue: unspecified'
    : `Target venue: ${request.venue.displayName} (${request.venue.columnMode}-column, max ${request.venue.maxMainPages} main pages, style ${request.venue.requiredStyleFiles.join(', ')})`
  const compileSummary = request.compileFindings.length === 0
    ? 'None'
    : request.compileFindings.map(item => `- [${item.code}] ${item.message}`).join('\n')
  const claimSummary = request.claimFindings.length === 0
    ? 'None'
    : request.claimFindings.map(item => `- [${item.code}] ${item.message}`).join('\n')
  const visualSummary = request.visualFindings.length === 0
    ? 'None'
    : request.visualFindings.map(item => `- [page ${item.page} ${item.kind}/${item.severity}] ${item.message}`).join('\n')

  return [
    `You are the ${spec.title} (${spec.role}) reviewing "${request.manuscriptTitle}" in polish round ${request.round}.`,
    venueLine,
    '',
    `Mandate: ${spec.mandate}`,
    'Criteria:',
    ...spec.criteria.map(line => `- ${line}`),
    '',
    'Compile-log findings in this round:',
    compileSummary,
    '',
    'Claim-consistency findings in this round:',
    claimSummary,
    '',
    'Page-by-page visual findings in this round:',
    visualSummary,
    '',
    'Return strict JSON with `score` in [0, 1], a concise `summary`, and concrete `findings` (`major`, `minor`, or `nit`).',
    '',
    'Manuscript source:',
    request.manuscriptText,
  ].join('\n')
}

/**
 * Build a {@link ManuscriptReviewerPort} backed by `ctx.subagents` so each reviewer runs as a child
 * Session on its configured model route (`reviewerRoutes[role]`).
 * @param getSubagents - lazy lookup for `ctx.subagents`.
 * @param provider - configured registered subagent provider name.
 * @returns reviewer port backed by `ctx.subagents`.
 */
export function createSubagentReviewerPort(
  getSubagents: () => ManuscriptSubagentStarter | undefined,
  provider: string,
): ManuscriptReviewerPort {
  return {
    async review(request): Promise<ManuscriptReviewResult> {
      const subagents = getSubagents()
      if (subagents === undefined) {
        throw new ResearchLoopError(
          'manuscript reviewer subagents require ctx.subagents or an injected manuscriptReviewer port',
          'RESEARCH_LOOP_MANUSCRIPT_ERROR',
        )
      }
      if (request.parent === undefined) {
        throw new ResearchLoopError(
          'default subagent manuscript reviewer requires a parent Agent',
          'RESEARCH_LOOP_MANUSCRIPT_ERROR',
        )
      }
      const activation = await subagents.startActivation({
        provider,
        label: `manuscript-review:${request.role}:r${request.round}`,
        request: {
          prompt: [{ type: 'text', text: buildReviewerPrompt(request) }],
          parent: request.parent,
          ...request.route === undefined
            ? {}
            : { agentOptions: { provider: request.route.provider, model: request.route.model } },
          outputSchema: MANUSCRIPT_REVIEWER_OUTPUT_SCHEMA,
        },
        signal: request.signal,
        delivery: 'caller',
      })
      try {
        const result = await activation.result
        if (result.stopReason !== 'completed' || result.structured === undefined) {
          throw new ResearchLoopError(
            `manuscript reviewer "${request.role}" stopped with "${result.stopReason}" and no structured verdict`,
            'RESEARCH_LOOP_MANUSCRIPT_ERROR',
          )
        }
        const parsed = manuscriptReviewerOutputSchema.safeParse(result.structured)
        if (!parsed.success) {
          throw new ResearchLoopError(
            `manuscript reviewer "${request.role}" returned invalid structured JSON`,
            'RESEARCH_LOOP_MANUSCRIPT_ERROR',
          )
        }
        return {
          role: request.role,
          score: parsed.data.score,
          summary: parsed.data.summary,
          findings: parsed.data.findings,
          ...request.route === undefined ? {} : { modelRoute: request.route },
        }
      } finally {
        await activation.dispose()
      }
    },
  }
}

/**
 * Execute the selected independent manuscript reviewer subagents concurrently, assigning each role its
 * rubric specification and configured model route from `reviewerRoutes`.
 * @param port - reviewer execution port (`ctx.subagents` adapter or injected double).
 * @param params - shared round context, optional active role list, optional rubric registry, and per-role model routes.
 * @returns validated review results in the active `roles` order (defaulting to {@link MANUSCRIPT_REVIEWER_ROLES}).
 */
export async function runAllManuscriptReviewers(
  port: ManuscriptReviewerPort,
  params: {
    readonly round: number
    readonly manuscriptTitle: string
    readonly venue?: VenueTemplateSpec | undefined
    readonly manuscriptText: string
    readonly compileFindings: readonly Finding[]
    readonly claimFindings: readonly Finding[]
    readonly visualFindings: readonly VisualPageFinding[]
    readonly reviewerRoutes: Readonly<Partial<Record<ManuscriptReviewerRole, ReviewerModelRoute>>>
    readonly roles?: readonly ManuscriptReviewerRole[] | undefined
    readonly roleSpecs?: ReadonlyMap<string, ReviewerRoleSpec> | undefined
    readonly parent?: Agent | undefined
    readonly signal: AbortSignal
  },
): Promise<readonly ManuscriptReviewResult[]> {
  const activeRoles = params.roles ?? MANUSCRIPT_REVIEWER_ROLES
  return await Promise.all(
    activeRoles.map(async (role) => {
      const roleSpec = params.roleSpecs?.get(role) ?? resolveBuiltinReviewerRoleSpec(role)
      const route = params.reviewerRoutes[role]
      const raw = await port.review({
        role,
        ...roleSpec === undefined ? {} : { roleSpec },
        round: params.round,
        manuscriptTitle: params.manuscriptTitle,
        venue: params.venue,
        manuscriptText: params.manuscriptText,
        compileFindings: params.compileFindings,
        claimFindings: params.claimFindings,
        visualFindings: params.visualFindings,
        route,
        parent: params.parent,
        signal: params.signal,
      })
      const parsed = manuscriptReviewerOutputSchema.safeParse(raw)
      if (!parsed.success) {
        throw new ResearchLoopError(
          `manuscript reviewer "${role}" produced an invalid verdict`,
          'RESEARCH_LOOP_MANUSCRIPT_ERROR',
        )
      }
      const resolvedRoute = raw.modelRoute ?? route
      return {
        role,
        score: parsed.data.score,
        summary: parsed.data.summary,
        findings: parsed.data.findings,
        ...resolvedRoute === undefined ? {} : { modelRoute: resolvedRoute },
      }
    }),
  )
}
