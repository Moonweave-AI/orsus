/**
 * Reusable workflow template for `ctx.workflowEngine`: declares the six deep-research phases
 * and builds validated start payloads parameterized by deployment settings.
 * @module @moonweaveai/cantilune-experimental-deep-research/workflow-template
 */

import type { WorkflowMeta } from '@moonweaveai/cantilune-workflow'
import { DeepResearchError } from './errors.ts'
import type { DeepResearchSettings } from './settings.ts'
import type {
  DeepResearchWorkflowArgs,
  DeepResearchWorkflowStartTemplate,
  DeepResearchWorkflowTemplate,
} from './types.ts'

/** Validated {@link WorkflowMeta} for the deep-research workflow template. */
export const DEEP_RESEARCH_WORKFLOW_META: WorkflowMeta = {
  name: 'deep-research',
  description: 'Plan sub-questions, run breadth-first web and scholarly search, read sources, extract evidence-backed claims, verify across independent sources, mark contradictions, and write a cited report.',
  whenToUse: 'Use when a question requires multi-source verification, exact excerpts recorded in ctx.evidence, explicit contradiction marking, and citation-verified reporting.',
  phases: [
    {
      title: 'Plan sub-questions',
      detail: 'Decompose the query into bounded breadth-first sub-questions.',
    },
    {
      title: 'Breadth-first search',
      detail: 'Query web_search and ctx.scholar level by level with deduplication.',
    },
    {
      title: 'Read sources',
      detail: 'Retrieve candidate content via web_fetch, browser rendering, and S2-10 document parsers.',
    },
    {
      title: 'Extract and record claims',
      detail: 'Extract claims with exact verbatim excerpts and record them in ctx.evidence.',
    },
    {
      title: 'Verify claims and citations',
      detail: 'Check independent source count, mark contradictions, and run the citation verifier.',
    },
    {
      title: 'Write cited report',
      detail: 'Synthesize a structured Markdown report citing verified claim ids and disclosing contradictions.',
    },
  ],
}

/**
 * Plain-JS workflow script compatible with `@moonweaveai/cantilune-workflow-ptc`.
 * Coordinates child agents across the six deep-research phases using `args` limits.
 */
export const DEEP_RESEARCH_WORKFLOW_SCRIPT = `
const query = String(args.query || '').trim();
if (!query) throw new Error('deep-research workflow requires a non-empty args.query');
const limits = args.limits || {};
const maxSubQuestions = Number(limits.maxSubQuestions || 6);
const minIndependentSources = Number(limits.minIndependentSources || 2);
const asOfNote = args.asOf ? ' Apply strict point-in-time cutoff: ' + args.asOf + '.' : '';

phase('Plan sub-questions');
log('Planning up to ' + maxSubQuestions + ' sub-questions for: ' + query);
const plan = await agent({
  label: 'planner',
  prompt: 'Decompose this research query into at most ' + maxSubQuestions + ' focused, non-overlapping sub-questions.' + asOfNote + '\\nQuery: ' + query,
  schema: {
    type: 'object',
    properties: {
      subQuestions: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: maxSubQuestions }
    },
    required: ['subQuestions']
  }
});

phase('Breadth-first search');
const subQuestions = (plan && Array.isArray(plan.subQuestions) ? plan.subQuestions : [query]).slice(0, maxSubQuestions);
log('Searching ' + subQuestions.length + ' sub-questions via web_search and scholar');
const gathered = await parallel(subQuestions, async (sq, idx) => {
  return agent({
    label: 'search-read-' + (idx + 1),
    prompt: 'Search web_search and scholar for: ' + sq + '. Read top sources with web_fetch, browser, or parse_document, extract claims with exact verbatim excerpts, and record them in ctx.evidence via evidence_add.' + asOfNote,
    schema: {
      type: 'object',
      properties: {
        subQuestion: { type: 'string' },
        claimIds: { type: 'array', items: { type: 'string' } },
        notes: { type: 'string' }
      },
      required: ['subQuestion', 'claimIds']
    }
  });
});

phase('Verify claims and citations');
log('Verifying claims against at least ' + minIndependentSources + ' independent sources and marking contradictions');
const verified = await agent({
  label: 'verifier',
  prompt: 'Review all recorded evidence claims for query "' + query + '". Verify each claim against at least ' + minIndependentSources + ' independent sources, explicitly mark any contradictions, and reject any citation whose excerpt does not support the sentence. Gathered results: ' + JSON.stringify(gathered),
  schema: {
    type: 'object',
    properties: {
      supportedClaimIds: { type: 'array', items: { type: 'string' } },
      contradictedClaimIds: { type: 'array', items: { type: 'string' } },
      unverifiedClaimIds: { type: 'array', items: { type: 'string' } },
      summary: { type: 'string' }
    },
    required: ['supportedClaimIds', 'contradictedClaimIds', 'summary']
  }
});

phase('Write cited report');
log('Composing final report referencing verified claim ids');
const report = await agent({
  label: 'writer',
  prompt: 'Write a structured cited Markdown report answering "' + query + '" using ONLY verified claim ids from: ' + JSON.stringify(verified) + '. Explicitly include a Contradictions section if any claims are contradicted.' + asOfNote,
  schema: {
    type: 'object',
    properties: {
      markdown: { type: 'string' },
      citedClaimIds: { type: 'array', items: { type: 'string' } }
    },
    required: ['markdown', 'citedClaimIds']
  }
});

return { query, subQuestions, gathered, verified, report };
`.trim()

/**
 * Create the immutable workflow template descriptor bound to deployment settings.
 * @param settings - resolved deep-research settings.
 * @returns workflow template descriptor.
 */
export function createWorkflowTemplate(settings: DeepResearchSettings): DeepResearchWorkflowTemplate {
  return {
    meta: DEEP_RESEARCH_WORKFLOW_META,
    script: DEEP_RESEARCH_WORKFLOW_SCRIPT,
    maxTotalAgents: settings.workflowMaxTotalAgents,
    subagentProvider: settings.subagentProvider,
  }
}

/**
 * Build a `WorkflowStartRequest` template (without `parent`) ready for `ctx.workflowEngine.start()`.
 * @param settings - resolved deployment settings.
 * @param args - query, optional point-in-time cutoff, and optional limit overrides.
 * @returns validated workflow start template.
 * @throws DeepResearchError `DEEP_RESEARCH_INPUT_INVALID` when `args.query` is blank or `args.asOf` is malformed.
 */
export function buildWorkflowStartRequest(
  settings: DeepResearchSettings,
  args: DeepResearchWorkflowArgs,
): DeepResearchWorkflowStartTemplate {
  const query = args.query.trim()
  if (query.length === 0) {
    throw new DeepResearchError('deep-research: workflow query must be non-empty', 'DEEP_RESEARCH_INPUT_INVALID')
  }
  if (args.asOf !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(args.asOf)) {
    throw new DeepResearchError('deep-research: asOf must use YYYY-MM-DD format', 'DEEP_RESEARCH_INPUT_INVALID')
  }
  const effectiveLimits = {
    maxSubQuestions: Math.min(args.limits?.maxSubQuestions ?? settings.maxSubQuestions, settings.maxSubQuestions),
    maxDepth: Math.min(args.limits?.maxDepth ?? settings.maxDepth, settings.maxDepth),
    maxBreadth: Math.min(args.limits?.maxBreadth ?? settings.maxBreadth, settings.maxBreadth),
    maxSourcesPerRun: Math.min(args.limits?.maxSourcesPerRun ?? settings.maxSourcesPerRun, settings.maxSourcesPerRun),
    minIndependentSources: args.limits?.minIndependentSources ?? settings.minIndependentSources,
    timeoutMs: Math.min(args.limits?.timeoutMs ?? settings.timeoutMs, settings.timeoutMs),
  }
  return {
    meta: DEEP_RESEARCH_WORKFLOW_META,
    script: DEEP_RESEARCH_WORKFLOW_SCRIPT,
    subagentProvider: settings.subagentProvider,
    maxTotalAgents: settings.workflowMaxTotalAgents,
    args: {
      query,
      ...args.asOf === undefined ? {} : { asOf: args.asOf },
      limits: effectiveLimits,
    },
  }
}
