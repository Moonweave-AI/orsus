/**
 * Deep research workflow plugin (`ctx.deepResearch`) and citation verifier (`ctx.verifiers` kind `'citation'`):
 * sub-question planning, breadth-first web and scholar search, source reading via `web_fetch`, browser, and S2-10
 * document parsers, evidence-backed claim extraction, multi-source verification with contradiction marking,
 * and structured cited report generation.
 * @module @moonweaveai/cantilune-experimental-deep-research
 */

import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/cantilune-experimental-evidence'
import type {} from '@moonweaveai/cantilune-experimental-scholar'
import type {} from '@moonweaveai/cantilune-experimental-verify'
import type {} from '@moonweaveai/cantilune-web'
import { systemClock, type Clock } from '@moonweaveai/cantilune-util-time'
import { CITATION_VERIFIER_KIND, createCitationVerifier } from './citation-verifier.ts'
import type { ResearchRunId } from './ids.ts'
import { lookupPorts, type DeepResearchPorts } from './ports.ts'
import { DeepResearchServiceImpl } from './service.ts'
import { Config, resolveSettings } from './settings.ts'

export * from './ids.ts'
export * from './errors.ts'
export {
  Config,
  KNOWN_CONFIG_KEYS,
  SEARCHABLE_SCHOLAR_SOURCES,
  resolveSettings,
  type ConfigInput,
  type DeepResearchSettings,
  type SearchableScholarSource,
} from './settings.ts'
export {
  CITATION_VERIFIER_KIND,
  citationArtifactSchema,
  citationEntrySchema,
  checkExcerptSupportsSentence,
  createCitationVerifier,
  verifyCitationsDirect,
  type CitationArtifact,
  type CitationEntry,
  type CitationSupportOptions,
  type CitationVerifierOptions,
  type ExcerptSupportEvaluation,
} from './citation-verifier.ts'
export {
  createDefaultQueryPlanner,
  deriveOriginKey,
  normalizeLocator,
  normalizeSubQuestionKey,
} from './planner.ts'
export {
  areEquivalentClaims,
  createDefaultClaimExtractor,
  detectClaimContradiction,
  excerptAppearsInSource,
  splitVerbatimSentences,
} from './extractor.ts'
export { evaluateCitedReport, type CitedReportRubricOptions } from './rubric.ts'
export {
  DEEP_RESEARCH_WORKFLOW_META,
  DEEP_RESEARCH_WORKFLOW_SCRIPT,
  buildWorkflowStartRequest,
  createWorkflowTemplate,
} from './workflow-template.ts'
export {
  evaluateCandidateCutoff,
  evaluateUrlFetchCutoff,
  extractArchiveDate,
  isValidCalendarDay,
  resolveConservativeDay,
  unwrapArchiveUrl,
  type CutoffCheckResult,
  type CutoffViolation,
} from './cutoff.ts'
export { lookupPorts, readCandidateSource } from './ports.ts'
export type * from './ports.ts'
export { DeepResearchServiceImpl, resolveRunSpec, type DeepResearchServiceOptions } from './service.ts'
export type * from './types.ts'

/** Cordis plugin name. */
export const name = 'deep-research'

/** Services required before `ctx.deepResearch` mounts. */
export const inject = ['evidence']

/** Same-process dependencies accepted by {@link createDeepResearchPlugin}. */
export interface DeepResearchPluginOptions {
  /** Override any subset of search, reader, planner, extractor, or citation-judge ports. */
  readonly ports?: DeepResearchPorts | undefined
  /** Clock for timestamps and durations; defaults to `systemClock`. */
  readonly clock?: Clock | undefined
  /** Run id minter; defaults to a random UUID prefixed with `research-`. */
  readonly newRunId?: (() => ResearchRunId) | undefined
}

/** Cordis plugin object providing `ctx.deepResearch` and registering the `'citation'` verifier. */
export interface DeepResearchPlugin {
  /** Cordis plugin name. */
  readonly name: typeof name
  /** Required Cordis services. */
  readonly inject: typeof inject
  /** Validated configuration schema. */
  readonly Config: typeof Config
  /**
   * Mount `ctx.deepResearch` and register the `'citation'` verifier when `ctx.verifiers` is mounted.
   * @param ctx - Host Cordis context with `evidence`.
   * @param config - validated plugin configuration.
   * @throws DeepResearchError `DEEP_RESEARCH_CONFIG_INVALID` before anything registers.
   */
  apply(ctx: Context, config: Config): void
}

/* jscpd:ignore-start -- each package declares its own Cordis plugin exports; sharing them would need a new cross-package dependency. */
/**
 * Build the deep-research plugin over explicit same-process ports; the module itself is the
 * plugin over the mounted Cordis services (`ctx.web`, `ctx.scholar`, `ctx.verifiers`).
 * @param options - port overrides, clock, and run id minter.
 * @returns Cordis plugin object.
 */
export function createDeepResearchPlugin(options: DeepResearchPluginOptions): DeepResearchPlugin {
  return {
    name,
    inject,
    Config,
    apply: (ctx, config) => {
      start(ctx, config, options)
    },
  }
}

/**
 * Mount `ctx.deepResearch` and register the `'citation'` verifier on `ctx.verifiers` when available.
 * @param ctx - Host Cordis context with `evidence`.
 * @param config - validated plugin configuration.
 * @throws DeepResearchError `DEEP_RESEARCH_CONFIG_INVALID` before anything registers.
 */
export function apply(ctx: Context, config: Config): void {
  start(ctx, config, {})
}
/* jscpd:ignore-end */

function start(ctx: Context, config: Config, options: DeepResearchPluginOptions): void {
  const settings = resolveSettings(config)
  const defaultPorts = lookupPorts(
    {
      web: () => ctx.get('web'),
      scholar: () => ctx.get('scholar'),
    },
    settings,
  )
  const ports: DeepResearchPorts = {
    webSearch: options.ports?.webSearch ?? defaultPorts.webSearch,
    scholar: options.ports?.scholar ?? defaultPorts.scholar,
    webFetch: options.ports?.webFetch ?? defaultPorts.webFetch,
    browser: options.ports?.browser,
    documentParser: options.ports?.documentParser,
    planner: options.ports?.planner,
    extractor: options.ports?.extractor,
    citationJudge: options.ports?.citationJudge,
  }
  const service = new DeepResearchServiceImpl({
    evidence: ctx.evidence,
    settings,
    ports,
    getVerifiers: () => ctx.get('verifiers'),
    clock: options.clock ?? systemClock,
    newRunId: options.newRunId,
  })
  const citationVerifier = createCitationVerifier({
    supportThreshold: settings.citationSupportThreshold,
    minKeywordLength: settings.citationMinKeywordLength,
    judge: ports.citationJudge,
  })

  // Cordis runs yielded disposers in reverse: withdraw `ctx.deepResearch` first, then abort and await in-flight runs.
  ctx.effect(function* () {
    yield async () => {
      await service.dispose()
    }
    yield ctx.provide('deepResearch', service)
  }, 'deep-research.service')

  // Register the 'citation' verifier whenever `ctx.verifiers` is mounted, and unregister cleanly on disposal.
  void ctx.inject(['verifiers'], (scope) => {
    scope.effect(
      () => scope.verifiers.register(CITATION_VERIFIER_KIND, citationVerifier),
      'deep-research.citation-verifier',
    )
  })
}
