/**
 * Dynamic, topic- and role-aware task decomposer for multi-agent collaborative waves.
 * Replaces rigid hardcoded work-slice templates with tailored, non-overlapping, tool-grounded
 * subtasks matched to each participating resident's role and the actual user goal.
 * @module @moonweaveai/cantilune-experimental-workspace-comms/dynamic-planner
 */

import type { Context } from '@moonweaveai/cordis'
import { z } from 'zod'
import type { CommsContext } from './core.ts'
import { invokeCoordinatorJson, resolveCoordinatorModel } from './llm-json.ts'
import type { RoomAgentProfile } from './turn-router.ts'

/** Input to {@link planDynamicWorkSlices}. */
export interface DynamicPlanInput {
  readonly text: string
  readonly groupName: string
  readonly groupOutcome: string
  readonly agents: readonly RoomAgentProfile[]
  readonly recentContext?: string | undefined
}

/** Per-agent dynamic work assignment produced by the planner. */
export interface DynamicAgentAssignment {
  readonly resident: string
  readonly title: string
  readonly objective: string
}

/** Dynamic plan output consumed by `collab-coordinator`. */
export interface DynamicPlanResult {
  readonly summary: string
  readonly assignments: readonly DynamicAgentAssignment[]
  readonly wantsSynthesis: boolean
}

const dynamicPlanSchema = z.object({
  summary: z.string().min(1).optional(),
  wantsSynthesis: z.boolean().optional(),
  assignments: z.array(z.object({
    agentId: z.string().min(1),
    title: z.string().min(1),
    objective: z.string().min(1),
  })).min(1),
})

const PLANNER_TIMEOUT_MS = 20_000

/**
 * Use the mounted LLM to dynamically partition a complex collaborative request into
 * concrete, non-overlapping, tool-grounded assignments tailored to each agent.
 * Returns `undefined` when no LLM is mounted, the request times out, or validation fails,
 * allowing the caller to fall back cleanly to deterministic planning.
 * @param ctx - Host Cordis context.
 * @param c - Communication context.
 * @param input - Collaborative task prompt, room metadata, and participating agents.
 * @returns validated dynamic assignments or undefined on fallback.
 */
export async function planDynamicWorkSlices(
  ctx: Context,
  c: CommsContext,
  input: DynamicPlanInput,
): Promise<DynamicPlanResult | undefined> {
  if (input.agents.length < 2) return undefined
  const route = resolveCoordinatorModel(ctx, c, input.agents.map(agent => agent.resident))
  if (route === undefined) return undefined

  const rosterLines = input.agents
    .map((agent, index) => `${index + 1}. agentId="${agent.resident}" name="${agent.name}"${agent.role ? ` role="${agent.role}"` : ''}`)
    .join('\n')

  const system = [
    'You are an expert multi-agent coordinator inspired by Society-of-Mind specialist teams.',
    'Decompose the user request into mutually exclusive, domain-specific, concrete specialist subtasks — one per listed agent — designed to run sequentially so each specialist builds on prior findings without duplicating them.',
    'Output ONLY valid JSON matching:',
    '{"summary":"<short goal summary>","wantsSynthesis":true,"assignments":[{"agentId":"<id>","title":"<short specific title>","objective":"<concrete executable brief>"}]}',
    'Strict rules:',
    '- Match the user language (write Chinese if the user wrote Chinese).',
    '- Honor each agent\'s Charter role when provided. When agents have identical or generic roles, assign distinct specialist lenses (e.g. 1: official architectures, primary docs & core mechanisms; 2: latest 2025-2026 papers, empirical benchmarks & counter-evidence verification; 3: representative open-source implementations, code patterns & engineering trade-offs).',
    '- NEVER use generic corporate boilerplate slices like "核心方案与主要调研结论 / 风险评估、边界条件与备选方案 / 实施路径、验证要点与依赖梳理 / Week 1-3".',
    '- Instruct each agent to actively use available tools (web_search, web_fetch, file/workspace tools) to collect real, verifiable facts, dates, versions, papers, and URLs, and deliver concrete findings rather than meta-plans.',
    '- Include exactly one assignment for every agentId in the roster.',
  ].join('\n')

  const user = [
    `Group: ${input.groupName} | Group goal: ${input.groupOutcome}`,
    'Participating agents:',
    rosterLines,
    ...(input.recentContext !== undefined && input.recentContext.trim() !== '' ? [`Recent context:\n${input.recentContext}`] : []),
    `User request: ${input.text}`,
  ].join('\n\n')

  const raw = await invokeCoordinatorJson(ctx, route, system, user, PLANNER_TIMEOUT_MS)
  const parsed = dynamicPlanSchema.safeParse(raw)
  if (!parsed.success) return undefined

  const byId = new Map<string, { readonly title: string; readonly objective: string }>()
  for (const item of parsed.data.assignments) {
    byId.set(item.agentId, { title: item.title.trim(), objective: item.objective.trim() })
  }

  const assignments: DynamicAgentAssignment[] = []
  for (const agent of input.agents) {
    const matched = byId.get(agent.resident)
    if (matched === undefined || matched.objective === '') return undefined
    assignments.push({
      resident: agent.resident,
      title: matched.title,
      objective: matched.objective,
    })
  }

  return {
    summary: parsed.data.summary?.trim() || input.text.trim(),
    assignments,
    wantsSynthesis: parsed.data.wantsSynthesis ?? true,
  }
}
