/**
 * Socially grounded multi-party turn router and dynamic speaker selector for mixed human-agent group rooms.
 * Combines deterministic fast paths (explicit mentions, follow-up affirmations to the last speaker,
 * open-floor peer solicitation, human-only side chat, and natural name mentions) with a bounded
 * lightweight LLM semantic selector when `ctx.llm` is mounted.
 * @module @moonweaveai/orsus-experimental-workspace-comms/turn-router
 */

import type { Context } from '@moonweaveai/cordis'
import { z } from 'zod'
import { ResidentId } from '@moonweaveai/orsus-experimental-resident/types'
import type { ActorRef } from '@moonweaveai/orsus-experimental-workspace-domain'
import type { CommsContext } from './core.ts'
import { invokeCoordinatorJson, resolveCoordinatorModel } from './llm-json.ts'

/** Curated recent turn summary fed into the multi-party speaker selector. */
export interface RecentRoomTurn {
  readonly authorKind: 'human' | 'agent'
  readonly authorId: string
  readonly authorName: string
  readonly text: string
}

/** One active agent member eligible to speak in the group room. */
export interface RoomAgentProfile {
  readonly resident: string
  readonly name: string
  readonly role?: string | undefined
}

/** Input to {@link routeGroupTurn}. */
export interface GroupTurnRouteRequest {
  readonly text: string
  readonly strippedText: string
  readonly groupName: string
  readonly groupOutcome: string
  readonly leadAgentId?: string | undefined
  readonly explicitAgents: readonly string[]
  readonly mentionedHumans: readonly Extract<ActorRef, { kind: 'human' }>[]
  readonly rosterAgents: readonly RoomAgentProfile[]
  readonly recentTurns: readonly RecentRoomTurn[]
  readonly enableLlmRouter?: boolean | undefined
  /** Last single agent addressed by the human in this channel for sticky unmentioned follow-up continuity. */
  readonly lastAddressedAgentId?: string | undefined
  /** Whether the message explicitly addressed the entire room (`@everyone` / `@all` / `@所有人`). */
  readonly everyoneMentioned?: boolean | undefined
}

/** Classification of how a group message should be delivered. */
export type GroupTurnRouteKind =
  | 'human-only'
  | 'direct-single'
  | 'conversational-multi'
  | 'collaborative-task'

/** Routing decision returned by {@link routeGroupTurn}. */
export interface GroupTurnRouteDecision {
  readonly kind: GroupTurnRouteKind
  readonly targetAgents: readonly string[]
  readonly targetHumans: readonly Extract<ActorRef, { kind: 'human' }>[]
  readonly rationale: string
}

const COLLABORATIVE_TASK_VERB = new RegExp(
  '(?:调研|研究|分析|对比|比较|设计|实现|撰写|起草|评审|审查|排查|制定|梳理|规划|拆解|总结|汇总|整合|评估|验证|测试|开发|重构|生成(?:一份|正式|文档|报告|草案|方案)|'
  + 'research|investigate|analyze|compare|design|implement|draft|review|audit|plan|build|synthesize|benchmark|evaluate|investigate|explore|write\\s+a\\s+(?:report|doc|plan|spec))',
  'iu',
)

const CONVERSATIONAL_ONLY_PATTERN = new RegExp(
  '^(?:(?:好的|好|可以|行|同意|没问题|收到|谢谢|感谢|嗯|ok|okay|yes|yeah|sure|sounds\\s+good|go\\s+ahead|please\\s+do|agreed|thanks?)'
  + '[，,。.!！?？\\s]*){1,3}$',
  'iu',
)

const FOLLOWUP_CONTINUATION_PATTERN = new RegExp(
  '^(?:好的|好|可以|行|同意|继续|按你说的|按上面|按刚才|就按这个|照这个|开始吧|做吧|生成吧|发出来吧|展开说说|详细说说|具体说说|怎么说|'
  + 'ok|okay|yes|sure|go\\s+ahead|continue|proceed|please\\s+do|do\\s+it|sounds\\s+good|tell\\s+me\\s+more)',
  'iu',
)

const OPEN_FLOOR_SOLICITATION_PATTERN = new RegExp(
  '(?:(?:其他人|别人|还有谁|另外几位|其余人|大家|各位|你们(?:几位|几个|三人|两人|俩|都)?)'
  + '[^。!！]{0,16}(?:有什么|怎么看|觉得|想说|补充|意见|看法|聊聊|说说|建议|想法|回应|表态|发言)|'
  + 'anyone\\s+else|any\\s+other\\s+(?:thoughts|views|comments)|what\\s+do\\s+(?:the\\s+rest|others|you\\s+all)\\s+think|'
  + 'does\\s+anyone\\s+(?:else\\s+)?have\\s+anything\\s+to\\s+add)',
  'iu',
)

const WHOLE_TEAM_COLLAB_PATTERN = new RegExp(
  '(?:(?:你们(?:几位|几个|三人|两人|俩|都|一起|协同|分工|合作)|大家一起|全员|团队一起|共同|协作|协同)|'
  + '(?:all\\s+of\\s+you|together|collaborate|team[,:\\s]))',
  'iu',
)

const OFFER_OR_QUESTION_TAIL = new RegExp(
  '(?:[?？]\\s*$|是否需要|要不要|请指示|需要我|可以吗|行吗|好吗|would\\s+you\\s+like|shall\\s+i|should\\s+i|do\\s+you\\s+want\\s+me\\s+to)',
  'iu',
)

const HUMAN_GATE_HINT = /(?:确认|审批|审核|拍板|签字|批准|把关|confirm|approve|review|sign\s*off|decide)/iu

const TRANSIENT_ERROR_NOTICE = new RegExp(
  '^(?:Unable to reply:|Stopped after reaching the maximum number of steps|'
  + 'Reply was (?:cancelled|interrupted) before completion)',
  'iu',
)

const llmRouteSchema = z.object({
  kind: z.enum(['human-only', 'direct-single', 'conversational-multi', 'collaborative-task']),
  agents: z.array(z.string().min(1)).default([]),
  rationale: z.string().optional(),
})

const ROUTER_TIMEOUT_MS = 15_000
const GOAL_COMMAND_PREFIX = /^\/goal(?:\s+|$)/iu

/**
 * Determine whether a message asks for substantive work (research, analysis, drafting, building, reviewing)
 * versus a lightweight conversational turn (check-in, open-floor question, brief reaction).
 * @param text - message text with `@mentions` stripped.
 * @returns true when the message warrants structured task planning/execution.
 */
export function isCollaborativeTaskPrompt(text: string): boolean {
  const trimmed = text.trim()
  if (trimmed === '' || CONVERSATIONAL_ONLY_PATTERN.test(trimmed)) return false
  if (COLLABORATIVE_TASK_VERB.test(trimmed)) return true
  return trimmed.length >= 60 && !OPEN_FLOOR_SOLICITATION_PATTERN.test(trimmed)
}

/**
 * Filter transient delivery-failure notices from recent turns so speaker selection ignores broken error rows.
 * @param turns - raw recent room messages.
 * @returns curated turns.
 */
export function filterCuratedTurns(turns: readonly RecentRoomTurn[]): RecentRoomTurn[] {
  return turns.filter(turn => !TRANSIENT_ERROR_NOTICE.test(turn.text.trim()))
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
}

/**
 * Find the roster names that occur in a text, longest name first. A Latin name must stand as a whole word.
 * @param text - text to search.
 * @param roster - agent profiles to look for.
 * @param minLength - shortest trimmed name that counts.
 * @returns one hit per resident with the matched range.
 */
export function findRosterNames(
  text: string,
  roster: readonly RoomAgentProfile[],
  minLength: number,
): { readonly id: string; readonly index: number; readonly end: number }[] {
  const sorted = [...roster]
    .filter(agent => agent.name.trim().length >= minLength)
    .sort((left, right) => right.name.length - left.name.length)
  const hits: { readonly id: string; readonly index: number; readonly end: number }[] = []
  const seen = new Set<string>()
  for (const agent of sorted) {
    const trimmed = agent.name.trim()
    const escaped = escapeRegExp(trimmed)
    const isAscii = /^[A-Za-z0-9._\-\s]+$/u.test(trimmed)
    const pattern = isAscii
      ? new RegExp(`(?<![A-Za-z0-9_-])${escaped}(?![A-Za-z0-9_-])`, 'iu')
      : new RegExp(escaped, 'iu')
    const match = pattern.exec(text)
    if (match !== null && !seen.has(agent.resident)) {
      seen.add(agent.resident)
      hits.push({ id: agent.resident, index: match.index, end: match.index + match[0].length })
    }
  }
  return hits
}

function findUnprefixedNameMentions(text: string, roster: readonly RoomAgentProfile[]): string[] {
  return findRosterNames(text, roster, 2).sort((left, right) => left.index - right.index).map(hit => hit.id)
}

function lastActiveAgentTurn(turns: readonly RecentRoomTurn[], eligibleIds: ReadonlySet<string>): RecentRoomTurn | undefined {
  for (let index = turns.length - 1; index >= 0; index -= 1) {
    const turn = turns[index]
    if (turn !== undefined && turn.authorKind === 'agent' && eligibleIds.has(turn.authorId)) {
      return turn
    }
  }
  return undefined
}

function pickAffinityAgent(
  text: string,
  roster: readonly RoomAgentProfile[],
  leadAgentId: string | undefined,
): string | undefined {
  const lower = text.toLowerCase()
  let bestId: string | undefined
  let bestScore = 0
  for (const agent of roster) {
    const hint = `${agent.name} ${agent.role ?? ''}`.toLowerCase()
    const tokens = hint.split(/[\s,，、/|-]+/u).filter(token => token.length >= 2)
    let score = 0
    for (const token of tokens) {
      if (lower.includes(token)) score += token.length
    }
    if (score > bestScore) {
      bestScore = score
      bestId = agent.resident
    }
  }
  if (bestId !== undefined) return bestId
  if (leadAgentId !== undefined && roster.some(agent => agent.resident === leadAgentId)) {
    return leadAgentId
  }
  return roster[0]?.resident
}

/**
 * Route an incoming group-chat message to zero, one, or multiple active agents with the appropriate
 * interaction mode (`human-only`, `direct-single`, `conversational-multi`, or `collaborative-task`).
 * @param ctx - Optional Host Cordis context for lightweight LLM semantic routing.
 * @param c - Optional communication context for model resolution.
 * @param request - Room roster, mentions, curated history, and incoming text.
 * @returns routing decision specifying target agents, target humans, and collaboration mode.
 */
export async function routeGroupTurn(
  ctx: Context | undefined,
  c: CommsContext | undefined,
  request: GroupTurnRouteRequest,
): Promise<GroupTurnRouteDecision> {
  const eligibleIds = new Set(request.rosterAgents.map(agent => agent.resident))
  const explicitAgents = [...new Set(request.explicitAgents.filter(id => eligibleIds.has(id)))]
  const mentionedHumans = request.mentionedHumans
  const curatedTurns = filterCuratedTurns(request.recentTurns)
  const rawStripped = request.strippedText.trim() || request.text.trim()
  const isGoalCommand = GOAL_COMMAND_PREFIX.test(rawStripped)
  const stripped = isGoalCommand ? rawStripped.replace(GOAL_COMMAND_PREFIX, '').trim() : rawStripped

  // 0a. Explicit `/goal <text>` forces a multi-agent collaborative wave across explicit targets or the full roster.
  if (isGoalCommand) {
    const targets = explicitAgents.length > 0
      ? explicitAgents
      : request.rosterAgents.map(agent => agent.resident)
    return {
      kind: targets.length === 0 ? 'human-only' : 'collaborative-task',
      targetAgents: targets,
      targetHumans: mentionedHumans,
      rationale: 'Explicit /goal command routed as a collaborative wave.',
    }
  }

  // 0b. Explicit `@everyone` / `@all` / `@所有人` targets every active agent sequentially.
  if (request.everyoneMentioned === true && request.rosterAgents.length > 0) {
    const allAgents = request.rosterAgents.map(agent => agent.resident)
    return {
      kind: isCollaborativeTaskPrompt(stripped) || mentionedHumans.length > 0
        ? 'collaborative-task'
        : 'conversational-multi',
      targetAgents: allAgents,
      targetHumans: mentionedHumans,
      rationale: 'Whole-room @everyone mention routed to all active agents.',
    }
  }

  // 1. Explicit human-only mentions with no agent mentioned: let humans talk unless a workflow gate is requested.
  if (mentionedHumans.length > 0 && explicitAgents.length === 0) {
    if (isCollaborativeTaskPrompt(stripped) || HUMAN_GATE_HINT.test(stripped)) {
      return {
        kind: 'collaborative-task',
        targetAgents: [],
        targetHumans: mentionedHumans,
        rationale: 'Explicit human gate or confirmation step requested.',
      }
    }
    return {
      kind: 'human-only',
      targetAgents: [],
      targetHumans: mentionedHumans,
      rationale: 'Human members addressed each other without calling an agent.',
    }
  }

  // 2. Explicit multi-agent mentions: separate lightweight conversation from multi-agent collaborative tasks.
  if (explicitAgents.length >= 2) {
    if (mentionedHumans.length === 0 && !isCollaborativeTaskPrompt(stripped)) {
      return {
        kind: 'conversational-multi',
        targetAgents: explicitAgents,
        targetHumans: [],
        rationale: 'Multiple agents addressed for a conversational exchange.',
      }
    }
    return {
      kind: 'collaborative-task',
      targetAgents: explicitAgents,
      targetHumans: mentionedHumans,
      rationale: 'Multiple agents addressed for a collaborative task.',
    }
  }

  // 3. Explicit single-agent mention.
  if (explicitAgents.length === 1) {
    if (mentionedHumans.length > 0) {
      return {
        kind: 'collaborative-task',
        targetAgents: explicitAgents,
        targetHumans: mentionedHumans,
        rationale: 'Mixed human-agent mention routed through collaborative DAG.',
      }
    }
    return {
      kind: 'direct-single',
      targetAgents: explicitAgents,
      targetHumans: [],
      rationale: 'Single agent explicitly mentioned.',
    }
  }

  // 4. Unmentioned message in a 0- or 1-agent room.
  if (request.rosterAgents.length === 0) {
    return { kind: 'human-only', targetAgents: [], targetHumans: [], rationale: 'No active agents in room.' }
  }
  const soleAgent = request.rosterAgents.length === 1 ? request.rosterAgents[0] : undefined
  if (soleAgent !== undefined) {
    return {
      kind: 'direct-single',
      targetAgents: [soleAgent.resident],
      targetHumans: [],
      rationale: 'Only one active agent in room.',
    }
  }

  const lastAgent = lastActiveAgentTurn(curatedTurns, eligibleIds)

  // 5a. Open-floor / peer solicitation ("其他人有什么想说的吗", "大家怎么看", "anyone else?").
  if (OPEN_FLOOR_SOLICITATION_PATTERN.test(stripped)) {
    const others = lastAgent === undefined
      ? request.rosterAgents.map(agent => agent.resident)
      : request.rosterAgents.filter(agent => agent.resident !== lastAgent.authorId).map(agent => agent.resident)
    const selected = others.length > 0 ? others : request.rosterAgents.map(agent => agent.resident)
    return {
      kind: isCollaborativeTaskPrompt(stripped) ? 'collaborative-task' : 'conversational-multi',
      targetAgents: selected,
      targetHumans: [],
      rationale: 'Open-floor solicitation routed to other active teammates.',
    }
  }

  // 5b. Natural unprefixed name references ("让 test role C 生成", "test role B 和 test role C 说说").
  const naturalNames = findUnprefixedNameMentions(stripped, request.rosterAgents)
  if (naturalNames.length === 1) {
    return {
      kind: 'direct-single',
      targetAgents: naturalNames,
      targetHumans: [],
      rationale: 'Single agent named naturally in message text.',
    }
  }
  if (naturalNames.length >= 2) {
    return {
      kind: isCollaborativeTaskPrompt(stripped) ? 'collaborative-task' : 'conversational-multi',
      targetAgents: naturalNames,
      targetHumans: [],
      rationale: 'Multiple agents named naturally in message text.',
    }
  }

  // 5c. Short follow-up / affirmation answering the immediately preceding agent (e.g. "好的，可以" -> test role C).
  if (
    lastAgent !== undefined
    && (CONVERSATIONAL_ONLY_PATTERN.test(stripped)
      || (FOLLOWUP_CONTINUATION_PATTERN.test(stripped) && stripped.length <= 40)
      || (OFFER_OR_QUESTION_TAIL.test(lastAgent.text) && stripped.length <= 30 && !WHOLE_TEAM_COLLAB_PATTERN.test(stripped)))
  ) {
    return {
      kind: 'direct-single',
      targetAgents: [lastAgent.authorId],
      targetHumans: [],
      rationale: `Follow-up response routed to previous speaker ${lastAgent.authorName}.`,
    }
  }

  // 5d. Whole-team collaborative task without explicit @mentions ("你们三人协同调研...").
  if (WHOLE_TEAM_COLLAB_PATTERN.test(stripped) && isCollaborativeTaskPrompt(stripped)) {
    return {
      kind: 'collaborative-task',
      targetAgents: request.rosterAgents.map(agent => agent.resident),
      targetHumans: [],
      rationale: 'Whole-team collaborative task dispatched across active agents.',
    }
  }

  // 5d-2. Sticky single-bot continuity (OpenMausBot `lastAddressedBot`): when the human just talked
  // to one specific agent and sends a follow-up without naming another agent, stay with that agent.
  if (
    request.lastAddressedAgentId !== undefined
    && eligibleIds.has(request.lastAddressedAgentId)
    && !WHOLE_TEAM_COLLAB_PATTERN.test(stripped)
    && (FOLLOWUP_CONTINUATION_PATTERN.test(stripped)
      || lastAgent?.authorId === request.lastAddressedAgentId)
  ) {
    return {
      kind: 'direct-single',
      targetAgents: [request.lastAddressedAgentId],
      targetHumans: [],
      rationale: 'Sticky follow-up continuity routed to last addressed agent.',
    }
  }

  // 5e. Lightweight LLM semantic speaker selector when available.
  if (request.enableLlmRouter !== false && ctx !== undefined && c !== undefined) {
    const preferredIds = [
      ...(request.leadAgentId === undefined ? [] : [request.leadAgentId]),
      ...request.rosterAgents.map(agent => agent.resident),
    ]
    const route = resolveCoordinatorModel(ctx, c, preferredIds)
    if (route !== undefined) {
      const rosterBlock = request.rosterAgents
        .map(agent => `- id="${agent.resident}" name="${agent.name}"${agent.role ? ` role="${agent.role}"` : ''}${agent.resident === request.leadAgentId ? ' (lead)' : ''}`)
        .join('\n')
      const historyBlock = curatedTurns.slice(-6)
        .map(turn => `[${turn.authorKind === 'human' ? 'Human' : 'Agent'}: ${turn.authorName}]: ${turn.text.slice(0, 260)}`)
        .join('\n')
      const system = [
        'You are a multi-party group-chat speaker selector.',
        'Decide which agent(s) should reply to the latest user message and in what mode.',
        'Output ONLY valid JSON: {"kind":"direct-single"|"conversational-multi"|"collaborative-task"|"human-only","agents":["<residentId>"],"rationale":"short reason"}.',
        'Rules:',
        '- If the user is confirming/answering the last agent who asked a question or made an offer, pick ONLY that agent with "direct-single".',
        '- If the user invites other teammates or asks for opinions from the group casually, pick the non-recent/relevant agents with "conversational-multi".',
        '- If the user assigns a multi-faceted research, analysis, design, or engineering task for the team, pick the relevant agents with "collaborative-task".',
        '- If a single specialist best matches the message, pick that one agent with "direct-single".',
        '- Only return agent ids from the provided roster.',
      ].join('\n')
      const user = [
        `Group: ${request.groupName} | Goal: ${request.groupOutcome}`,
        'Roster:',
        rosterBlock,
        ...(historyBlock === '' ? [] : ['Recent conversation:', historyBlock]),
        `Latest user message: ${stripped}`,
      ].join('\n\n')
      const raw = await invokeCoordinatorJson(ctx, route, system, user, ROUTER_TIMEOUT_MS)
      const parsed = llmRouteSchema.safeParse(raw)
      if (parsed.success) {
        const validAgents = [...new Set(parsed.data.agents.filter(id => eligibleIds.has(id)))]
        if (parsed.data.kind === 'human-only') {
          return { kind: 'human-only', targetAgents: [], targetHumans: [], rationale: parsed.data.rationale ?? 'LLM router yielded to humans.' }
        }
        if (validAgents.length > 0) {
          const effectiveKind: GroupTurnRouteKind = validAgents.length === 1 && parsed.data.kind !== 'direct-single'
            ? 'direct-single'
            : parsed.data.kind
          return {
            kind: effectiveKind,
            targetAgents: validAgents,
            targetHumans: [],
            rationale: parsed.data.rationale ?? 'Selected by semantic turn router.',
          }
        }
      }
    }
  }

  // 5f. Deterministic fallback: role-affinity match, else lead agent.
  const fallbackId = pickAffinityAgent(stripped, request.rosterAgents, request.leadAgentId)
  return {
    kind: fallbackId === undefined ? 'human-only' : 'direct-single',
    targetAgents: fallbackId === undefined ? [] : [fallbackId],
    targetHumans: [],
    rationale: 'Deterministic affinity/lead fallback.',
  }
}

/**
 * Helper to build {@link RoomAgentProfile} rows from active resident ids.
 * @param c - Communication context.
 * @param residentIds - Active resident ids in the channel.
 * @returns agent profiles with display names and role hints.
 */
export function roomAgentProfilesOf(c: CommsContext, residentIds: readonly string[]): RoomAgentProfile[] {
  return residentIds.map((resident) => {
    const view = c.residents.get(ResidentId(resident))
    const name = view?.name.trim() || resident
    const roleParts = view === undefined
      ? []
      : [view.charter.role?.title ?? '', view.charter.purpose].map(item => item.trim()).filter(Boolean)
    return {
      resident,
      name,
      ...(roleParts.length === 0 ? {} : { role: roleParts.join(' — ') }),
    }
  })
}
