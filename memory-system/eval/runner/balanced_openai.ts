/** Shared pinned OpenAI profile for current evaluation and lifecycle runs. */

import { PINNED_LOCAL_MODEL_REVISIONS, resolveModelProfile, type ModelProfile, type RoleModelBinding } from '@moonweaveai/orsus-experimental-memory-models'

/** Immutable model snapshot for the balanced OpenAI campaign. */
export const BALANCED_OPENAI_SNAPSHOT = 'gpt-4.1-mini-2025-04-14'

/**
 * Resolve a required evaluation role from a model profile.
 * @param profile - Selected evaluation model profile.
 * @param role - Role the current evaluation path requires.
 * @returns The role's complete model binding.
 */
export function requireRoleModelBinding(profile: ModelProfile, role: RoleModelBinding['role']): RoleModelBinding {
  const binding = profile.roles[role]
  if (!binding) throw new Error(`Missing evaluation role ${role}`)
  return binding
}

/**
 * Resolve the immutable local model revision used by the evaluation.
 * @param modelId - Local model identifier from the evaluation profile or fixture.
 * @returns The pinned model revision.
 */
export function requirePinnedModelRevision(modelId: string): string {
  const revision = PINNED_LOCAL_MODEL_REVISIONS[modelId]
  if (!revision) throw new Error(`Missing evaluation model revision for ${modelId}`)
  return revision
}

/**
 * Bind all generative roles to the pinned strict-schema model, retaining the local retrieval models.
 * @returns The profile used by the live evaluation bridge and pinned lifecycle runner.
 */
export function buildBalancedOpenAiProfile(): ModelProfile {
  const base = resolveModelProfile('api_gemini_balanced_local_light')
  const baseUrl = process.env.ORSUS_EVAL_BRIDGE_BASE_URL || 'https://api.openai.com/v1'
  const modelId = process.env.ORSUS_EVAL_BRIDGE_MODEL || BALANCED_OPENAI_SNAPSHOT
  const revPrefix = process.env.ORSUS_EVAL_BRIDGE_REV_PREFIX || 'openai-api'
  const role = (name: RoleModelBinding['role'], maxOutputTokens: number): RoleModelBinding => {
    const binding = requireRoleModelBinding(base, name)
    return {
      ...binding,
      role: name,
      backend: 'openai',
      baseUrl,
      modelId,
      modelRevision: `${revPrefix}:${modelId}`,
      contextLimitTokens: 1_047_576,
      supportsStrictJsonSchema: true,
      thinkingMode: 'disabled',
      inputCostPerMillionUsd: 0.4,
      outputCostPerMillionUsd: 1.6,
      maxOutputTokens,
    }
  }
  const writerOutCap = process.env.ORSUS_EVAL_RESILIENT_TRANSPORT === '1' ? 32768 : 8192
  return {
    ...base,
    roles: {
      ...base.roles,
      writer_llm: role('writer_llm', writerOutCap),
      router_llm: role('router_llm', 1024),
      resolver_llm: role('resolver_llm', writerOutCap),
      answer_llm: role('answer_llm', 2048),
      judge_llm: role('judge_llm', 4096),
    },
  }
}
