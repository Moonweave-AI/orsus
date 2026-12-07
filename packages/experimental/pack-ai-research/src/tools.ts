/**
 * In-process read-only AI research tools backed by {@link AiResearchPackService}.
 * @module @moonweaveai/cantilune-experimental-pack-ai-research/tools
 */

import type { ClaimStatus } from '@moonweaveai/cantilune-experimental-evidence'
import { defineTool, type ToolDefinition } from '@moonweaveai/cantilune-tools'
import type { AblationFactorValue } from './ablation.ts'
import { PackAiResearchError } from './errors.ts'
import type { AiResearchPackService } from './index.ts'

/** Registered tool name for baseline-plus-ablation matrix planning. */
export const AI_RESEARCH_PLAN_ABLATION_TOOL = 'ai_research_plan_ablation'

/** Registered tool name for deterministic offline LaTeX manuscript verification. */
export const AI_RESEARCH_CHECK_MANUSCRIPT_TOOL = 'ai_research_check_manuscript'

/** All read-only model tool names registered by the AI research pack. */
export const AI_RESEARCH_TOOL_NAMES = [AI_RESEARCH_PLAN_ABLATION_TOOL, AI_RESEARCH_CHECK_MANUSCRIPT_TOOL] as const

const VALID_CLAIM_STATUSES: ReadonlySet<string> = new Set(['supported', 'unverified', 'contradicted', 'retracted'])

const JSON_OUTPUT = {
  schema: {
    type: 'object' as const,
    additionalProperties: false,
    properties: {
      json: { type: 'string' as const, required: true as const },
    },
  },
  render: (_args: Record<string, unknown>, value: { json: string }) => [{ type: 'text' as const, text: value.json }],
}

function isFactorValue(value: unknown): value is AblationFactorValue {
  return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
}

function parseBaselineRecord(input: Record<string, unknown>): Record<string, AblationFactorValue> {
  const out: Record<string, AblationFactorValue> = {}
  for (const [key, value] of Object.entries(input)) {
    if (!isFactorValue(value)) {
      throw new PackAiResearchError(`baseline.${key} must be a string, number, or boolean.`, 'ABLATION_PLAN_INVALID')
    }
    out[key] = value
  }
  return out
}

function parseFactorsRecord(input: Record<string, unknown>): Record<string, readonly AblationFactorValue[]> {
  const out: Record<string, readonly AblationFactorValue[]> = {}
  for (const [key, raw] of Object.entries(input)) {
    if (!Array.isArray(raw) || !raw.every(isFactorValue)) {
      throw new PackAiResearchError(`factors.${key} must be an array of string, number, or boolean values.`, 'ABLATION_PLAN_INVALID')
    }
    out[key] = raw
  }
  return out
}

function parseStringRecord(input: Record<string, unknown> | undefined): Record<string, string> {
  const out: Record<string, string> = {}
  if (input === undefined) return out
  for (const [key, value] of Object.entries(input)) {
    if (typeof value === 'string' && value.length > 0) out[key] = value
  }
  return out
}

function parseClaimStatusRecord(input: Record<string, unknown> | undefined): Record<string, ClaimStatus> {
  const out: Record<string, ClaimStatus> = {}
  if (input === undefined) return out
  for (const [key, value] of Object.entries(input)) {
    if (typeof value === 'string' && VALID_CLAIM_STATUSES.has(value)) {
      out[key] = value as ClaimStatus
    }
  }
  return out
}

/**
 * Create the attested read-only model tools backed by `ctx.aiResearchPack`.
 * @param service - mounted AI research pack service.
 * @returns tool definitions ready for `ctx.tools.register()`.
 */
export function createAiResearchTools(service: AiResearchPackService): readonly ToolDefinition[] {
  const planAblationTool = defineTool({
    name: AI_RESEARCH_PLAN_ABLATION_TOOL,
    description: 'Expand and budget-check a controlled baseline-plus-ablation experiment matrix with explicit seeds and rendered commands.',
    parameters: {
      name: { type: 'string', required: true, description: 'Study name.' },
      baseline: {
        type: 'object',
        additionalProperties: true,
        required: true,
        description: 'Baseline hyperparameter object (string, number, or boolean values).',
      },
      factors: {
        type: 'object',
        additionalProperties: true,
        required: true,
        description: 'Map of factor names to arrays of ablated values.',
      },
      commandTemplate: {
        type: 'string',
        required: true,
        description: 'Command template with {param} and {seed} placeholders.',
      },
      estimatedCostPerRunUsd: {
        type: 'number',
        required: true,
        description: 'Estimated USD cost per single run.',
      },
      strategy: {
        type: 'string',
        enum: ['one-at-a-time', 'full-factorial'],
        description: 'Factor expansion strategy (default one-at-a-time).',
      },
      seeds: {
        type: 'array',
        items: { type: 'integer' },
        description: 'Optional integer random seeds.',
      },
    },
    output: JSON_OUTPUT,
    execute(args, exec) {
      exec.signal.throwIfAborted()
      const plan = service.planAblationGrid({
        name: args.name,
        baseline: parseBaselineRecord(args.baseline),
        factors: parseFactorsRecord(args.factors),
        commandTemplate: args.commandTemplate,
        estimatedCostPerRunUsd: args.estimatedCostPerRunUsd,
        ...(args.strategy === undefined ? {} : { strategy: args.strategy }),
        ...(args.seeds === undefined ? {} : { seeds: args.seeds }),
      })
      return Promise.resolve({ json: JSON.stringify(plan) })
    },
  })

  const checkManuscriptTool = defineTool({
    name: AI_RESEARCH_CHECK_MANUSCRIPT_TOOL,
    description: 'Run deterministic offline LaTeX claim-consistency and compile-log verification on inline manuscript sources.',
    parameters: {
      manuscriptText: { type: 'string', required: true, description: 'Inline LaTeX manuscript source text.' },
      compileLogText: { type: 'string', required: true, description: 'Inline TeX .log transcript text.' },
      macroText: { type: 'string', description: 'Optional generated LaTeX macro definitions file text.' },
      macroClaims: {
        type: 'object',
        additionalProperties: true,
        description: 'Optional map of macro name (without backslash) to ClaimId string.',
      },
      claimStatuses: {
        type: 'object',
        additionalProperties: true,
        description: 'Optional map of ClaimId to status (supported, unverified, contradicted, or retracted).',
      },
      requiredStyleFiles: {
        type: 'array',
        items: { type: 'string' },
        description: 'Optional venue style files that must appear in the compile log.',
      },
    },
    output: JSON_OUTPUT,
    async execute(args, exec) {
      exec.signal.throwIfAborted()
      const report = await service.checkManuscriptOffline({
        claimsArtifact: {
          files: [{ label: 'main.tex', text: args.manuscriptText }],
          generated: args.macroText === undefined ? [] : [{ label: 'macros.tex', text: args.macroText }],
          claims: parseStringRecord(args.macroClaims),
        },
        compileLogArtifact: {
          log: { label: 'main.log', text: args.compileLogText },
          requiredStyleFiles: args.requiredStyleFiles ?? [],
        },
      }, parseClaimStatusRecord(args.claimStatuses))
      return { json: JSON.stringify(report) }
    },
  })

  return [planAblationTool, checkManuscriptTool]
}
