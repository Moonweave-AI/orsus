/**
 * Reusable AI research resident role and standing duty templates compatible with
 * `@moonweaveai/cantilune-experimental-resident`.
 * @module @moonweaveai/cantilune-experimental-pack-ai-research/templates
 */

import { DutyId, type DutySpec, type RoleRef, type SkillRef } from '@moonweaveai/cantilune-experimental-resident/types'

/** Role template descriptor shipped by the AI research pack. */
export interface AiResearchRoleTemplate {
  /** Stable kebab-case role template identifier. */
  readonly id: string
  /** Resident role title metadata. */
  readonly role: RoleRef
  /** Scope summary for this research role. */
  readonly summary: string
  /** Bundled AI research skills attached to this role. */
  readonly skills: readonly SkillRef[]
  /** Core pack atoms and MCP servers expected by this role. */
  readonly capabilities: readonly string[]
  /** Verifier ids expected in this role's evidence workflow. */
  readonly verifiers: readonly string[]
  /** Sensitive action classes that always require explicit human approval. */
  readonly humanApprovedActions: readonly ('publish')[]
}

/** Standing duty template descriptor compatible with resident charters. */
export interface AiResearchDutyTemplate {
  /** Stable kebab-case duty template identifier. */
  readonly id: string
  /** Matching {@link AiResearchRoleTemplate.id}. */
  readonly roleTemplateId: string
  /** Standing duty definition compatible with `@moonweaveai/cantilune-experimental-resident`. */
  readonly duty: DutySpec
}

const HUMAN_APPROVED: readonly ('publish')[] = Object.freeze(['publish'])

const ROLE_TEMPLATES: readonly AiResearchRoleTemplate[] = [
  Object.freeze({
    id: 'ml-researcher',
    role: Object.freeze({ title: 'ML Research Scientist' }),
    summary: 'Designs hypotheses, runs controlled baseline-plus-ablation grids across multiple seeds through research-loop and evolve, and synthesizes evidence-backed experiment reports with zero hand-typed table numbers.',
    skills: Object.freeze([{ skill: 'run-ablation-grid' }, { skill: 'write-experiment-report' }]),
    capabilities: Object.freeze(['scholar', 'evidence', 'research-loop', 'evolve', 'mlflow', 'huggingface-hub', 'subagent-*']),
    verifiers: Object.freeze(['executable', 'data', 'latex-claim-consistency']),
    humanApprovedActions: HUMAN_APPROVED,
  }),
  Object.freeze({
    id: 'reproducibility-engineer',
    role: Object.freeze({ title: 'Reproducibility & Systems Engineer' }),
    summary: 'Reproduces published AI/ML papers in pinned PyTorch CPU/CUDA or optional JAX environments over /cache, verifies MLflow/DVC reproducibility tuples, and audits code/data hashes before claims become supported.',
    skills: Object.freeze([{ skill: 'reproduce-a-paper' }, { skill: 'run-ablation-grid' }]),
    capabilities: Object.freeze(['scholar', 'evidence', 'research-loop', 'evolve', 'github', 'mlflow', 'subagent-*']),
    verifiers: Object.freeze(['executable', 'data']),
    humanApprovedActions: HUMAN_APPROVED,
  }),
  Object.freeze({
    id: 'submission-chair',
    role: Object.freeze({ title: 'Manuscript & Submission Chair' }),
    summary: 'Runs manuscript preflight verification (latex-claim-consistency, latex-compile-log, venue style and page limits), coordinates visual and independent reviewer checks, and stages clean arXiv/GitHub/HuggingFace/OpenReview/Zenodo bundles behind human publish approval.',
    skills: Object.freeze([{ skill: 'write-experiment-report' }, { skill: 'prepare-submission' }]),
    capabilities: Object.freeze(['scholar', 'evidence', 'verify', 'research-loop', 'github', 'huggingface-hub']),
    verifiers: Object.freeze(['latex-claim-consistency', 'latex-compile-log', 'cross-model']),
    humanApprovedActions: HUMAN_APPROVED,
  }),
]

/** Canonical AI research resident role templates. */
export const AI_RESEARCH_ROLE_TEMPLATES: readonly AiResearchRoleTemplate[] = Object.freeze(ROLE_TEMPLATES)

/** Canonical standing AI research duty templates. */
export const AI_RESEARCH_DUTY_TEMPLATES: readonly AiResearchDutyTemplate[] = Object.freeze([
  Object.freeze({
    id: 'literature-scout',
    roleTemplateId: 'ml-researcher',
    duty: Object.freeze({
      id: DutyId('ai-research-literature-scout'),
      kind: 'patrol',
      triggers: Object.freeze([{ kind: 'schedule', config: { cron: '0 8 * * 1-5' } }]),
      procedure: Object.freeze({ skill: 'reproduce-a-paper' }),
      output: 'report-page',
      autonomy: 3,
      topicKey: Object.freeze({ template: 'ai-research:literature-scout:{{date}}' }),
      cooldownMs: 3_600_000,
      maxActivationsPerDay: 2,
    }),
  }),
  Object.freeze({
    id: 'ablation-sweep',
    roleTemplateId: 'reproducibility-engineer',
    duty: Object.freeze({
      id: DutyId('ai-research-ablation-sweep'),
      kind: 'steward',
      triggers: Object.freeze([{ kind: 'schedule', config: { cron: '0 2 * * *' } }]),
      procedure: Object.freeze({ skill: 'run-ablation-grid' }),
      output: 'report-page',
      autonomy: 3,
      topicKey: Object.freeze({ template: 'ai-research:ablation-sweep:{{date}}' }),
      cooldownMs: 3_600_000,
      maxActivationsPerDay: 4,
    }),
  }),
  Object.freeze({
    id: 'manuscript-preflight',
    roleTemplateId: 'submission-chair',
    duty: Object.freeze({
      id: DutyId('ai-research-manuscript-preflight'),
      kind: 'routine',
      triggers: Object.freeze([{ kind: 'schedule', config: { cron: '0 17 * * 1-5' } }]),
      procedure: Object.freeze({ skill: 'prepare-submission' }),
      output: 'report-page',
      autonomy: 2,
      topicKey: Object.freeze({ template: 'ai-research:manuscript-preflight:{{date}}' }),
      cooldownMs: 3_600_000,
      maxActivationsPerDay: 4,
    }),
  }),
])

/**
 * Return the AI research pack's resident role templates.
 * @returns immutable list of AI research role templates.
 */
export function createAiResearchRoleTemplates(): readonly AiResearchRoleTemplate[] {
  return AI_RESEARCH_ROLE_TEMPLATES
}

/**
 * Return the AI research pack's standing duty templates.
 * @returns immutable list of AI research standing duty templates.
 */
export function createAiResearchDutyTemplates(): readonly AiResearchDutyTemplate[] {
  return AI_RESEARCH_DUTY_TEMPLATES
}
