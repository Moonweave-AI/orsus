/**
 * Cybernetic Blackboard Multi-Agent Scheduler & Ground-Truth Delta Verifier.
 * Replaces brittle intent regexes and fixed multi-slice templates with a single
 * feedback-driven control loop:
 * - Tracks verified upstream findings, claimed URLs, and real Space artifacts (`pageId`).
 * - Dispatches one agent per tick with clean `<blackboard_state>` + `<atomic_execution_directive>`.
 * - Keeps standby / handoff-waiting roles silent until upstream deliverables are verified.
 * - Buffers substantive replies and rejects unfilled placeholders (`[待填充]`), zero-tool
 *   meta-pledges, and hallucinated Space writes via in-place self-healing retries (max 2).
 * @module @moonweaveai/cantilune-experimental-workspace-comms/mission-scheduler
 */

import { randomUUID } from 'node:crypto'
import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/cantilune-agent'
import { z } from 'zod'
import { deliverToAgent } from '@moonweaveai/cantilune-experimental-agent-bus'
import type { MemberRef } from '@moonweaveai/cantilune-experimental-human-inbox'
import { ResidentId, TopicKey } from '@moonweaveai/cantilune-experimental-resident/types'
import {
  ChannelId, SpaceChat,
  type ChatDelivery, type ChatFloorState, type ChatMessageId, type ChatMissionDirective, type ChatRef,
} from '@moonweaveai/cantilune-experimental-space-chat'
import { createUserMessage } from '@moonweaveai/cantilune-llm'
import type { Session } from '@moonweaveai/cantilune-session'
import type { SessionEvent, SessionId } from '@moonweaveai/cantilune-session/types'
import { bumpPatch, nameOf, spacesOf, type CommsContext } from './core.ts'
import { GROUP_KIND } from './groups.ts'
import { invokeCoordinatorJson, resolveCoordinatorModel } from './llm-json.ts'
import type { RoomAgentProfile } from './turn-router.ts'
import type { GroupActiveWave, GroupFloorQueue, GroupWaveStepView } from './types.ts'

/** Ground-truth delta obligation required from one dispatched mission turn. */
export type MissionExpectedDelta = 'chat-reply' | 'tool-grounded-findings' | 'space-artifact'

/** Verified persistent Space or workspace artifact observed on the storage layer. */
export interface VerifiedArtifact {
  readonly kind: 'space-page' | 'space-row' | 'file' | 'render'
  readonly id: string
  readonly title: string
  readonly hasBody: boolean
  readonly bodyText?: string | undefined
  readonly createdBy: string
  readonly at: number
}

/** Verified agent contribution recorded on the shared mission blackboard. */
export interface BlackboardFinding {
  readonly seq: number
  readonly agentId: string
  readonly agentName: string
  readonly summary: string
  readonly toolCallsCount: number
  readonly claimedUrls: readonly string[]
  readonly artifactIds: readonly string[]
}

/** Role stance of one room agent within an active mission. */
export type MissionMemberStance = 'lead' | 'contributor' | 'standby' | 'participant'

/** Member specification tracked on {@link MissionBlackboard}. */
export interface MissionMemberSpec {
  readonly id: ResidentId
  readonly name: string
  readonly role?: string | undefined
  readonly stance: MissionMemberStance
  readonly clause?: string | undefined
}

/** Live ground-truth blackboard state for one active group mission. */
export interface MissionBlackboard {
  readonly missionId: string
  readonly channelId: ChannelId
  readonly spaceId: string
  readonly triggerMessageId: ChatMessageId
  readonly userGoal: string
  requiresSpaceArtifact: boolean
  readonly requiresResearch: boolean
  readonly leadAgentId: ResidentId
  readonly roster: readonly MissionMemberSpec[]
  readonly sponsorHuman?: Extract<MemberRef, { kind: 'human' }> | undefined
  readonly humanNames?: Readonly<Record<string, string>> | undefined
  readonly findings: BlackboardFinding[]
  readonly verifiedArtifacts: VerifiedArtifact[]
  readonly deletedDocIds?: Set<string> | undefined
  spaceSynthesized?: boolean | undefined
  leadClosedOut?: boolean | undefined
  readonly dispatchedCounts: Map<string, number>
  tickCount: number
  status: 'running' | 'completed' | 'stopped'
  updatedAt: number
}

/** Single atomic control command produced by {@link decideNextTick}. */
export type SchedulerCommand =
  | { readonly op: 'noop'; readonly reason: string }
  | {
    readonly op: 'dispatch'
    readonly agentId: ResidentId
    readonly roleLabel: string
    readonly microDirective: string
    readonly expectedDelta: MissionExpectedDelta
    readonly capabilityHints: readonly string[]
  }
  | { readonly op: 'ask-human'; readonly question: string }
  | { readonly op: 'complete'; readonly summary?: string | undefined }

/** Execution telemetry observed during one Resident turn before releasing its reply. */
export interface TurnExecutionMetrics {
  readonly toolCallsCount: number
  readonly successfulTools: readonly string[]
  readonly researchToolsAvailable: boolean
  readonly turnArtifacts: readonly VerifiedArtifact[]
}

/** Verification outcome returned by {@link verifyMissionTurnDelta}. */
export type DeltaVerificationResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: string; readonly correctivePrompt: string }

/** Settlement instruction returned to the chat reply bridge when a mission turn completes. */
export type MissionTurnSettlement =
  | { readonly action: 'publish'; readonly text: string; readonly refs: readonly ChatRef[] }
  | { readonly action: 'retry' }
  | { readonly action: 'drop' }

/** Request to start a cybernetic mission in a group channel. */
export interface StartMissionRequest {
  readonly channelId: ChannelId
  readonly spaceId: string
  readonly triggerMessageId: ChatMessageId
  readonly userGoal: string
  readonly roster: readonly RoomAgentProfile[]
  readonly explicitTargets: readonly string[]
  readonly defaultLeadId?: string | undefined
  readonly sponsorHuman?: Extract<MemberRef, { kind: 'human' }> | undefined
  readonly humanNames?: Readonly<Record<string, string>> | undefined
  readonly beforeDeliver?: ((resident: ResidentId) => void) | undefined
}

/** Live handle of the Cybernetic Blackboard Mission Scheduler. */
export interface MissionScheduler {
  /** Start a new mission on `request.channelId`, superseding any prior running mission. */
  startMission(request: StartMissionRequest): Promise<readonly ChatDelivery[]>
  /** Whether replies from `resident` in `channelId` should be buffered until `turn/end` delta verification. */
  shouldBufferTurn(channelId: string, resident: string): boolean
  /** Record a verified Space/workspace tool side effect observed during a live session. */
  observeToolResult(sessionId: string, channelId: ChannelId, resident: ResidentId, toolName: string, data: unknown): void
  /** Verify a settled mission turn, triggering up to 2 in-place self-healing retries or releasing verified output. */
  handleTurnSettled(
    sessionId: string,
    channelId: ChannelId,
    resident: ResidentId,
    bufferedText: string,
    metrics: TurnExecutionMetrics,
  ): Promise<MissionTurnSettlement>
  /** Clear the active tick when the dispatched Resident turn ends with an error or interruption. */
  handleTurnFailed(sessionId: string, channelId: ChannelId, resident: ResidentId, detail: string): void
  /** Advance the channel's mission after a published reply has committed to `spaceChat`. */
  advanceAfterPublish(channelId: ChannelId): Promise<void>
  /** Immediately halt any active mission in `channelId`. */
  stopChannel(channelId: ChannelId): Promise<readonly string[]>
  /** Active wave view projected onto the `group` entity for live UI capsules. */
  activeWave(channelId: string): GroupActiveWave | undefined
  /** Active sequential floor view projected onto the `group` entity. */
  floorQueue(channelId: string): GroupFloorQueue | undefined
  /** Active blackboard for inspection/testing. */
  blackboard(channelId: string): MissionBlackboard | undefined
  /** Dispose timers and state. */
  dispose(): void
}

const MAX_MISSION_TICKS = 8
const MAX_SELF_HEAL_RETRIES = 2
const MISSION_WATCHDOG_MS = 180_000
const SCHEDULER_LLM_TIMEOUT_MS = 12_000
const MISSION_PROGRESS_EVENTS: ReadonlySet<string> = new Set([
  'tool/start',
  'tool/call',
  'tool/result',
  'tool/end',
  'assistant/delta',
  'assistant/stream',
  'assistant/chunk',
])

interface OptionalMissionApprovalFace {
  listPending?(sessionId?: string): readonly unknown[]
}

function isTickWaitingApproval(
  ctx: Context,
  c: CommsContext,
  channelId: string,
  resident: string,
  sessionId: string | undefined,
): boolean {
  if (c.liveActivities?.(channelId).some(item => item.agentId === resident && item.phase === 'waiting-approval') === true) {
    return true
  }
  if (sessionId === undefined) return false
  const approval = (ctx as { get?(key: string): OptionalMissionApprovalFace | undefined }).get?.('approval')
  if (typeof approval?.listPending === 'function' && approval.listPending(sessionId).length > 0) {
    return true
  }
  const channel = c.chat.channel(ChannelId(channelId), { kind: 'agent', resident: ResidentId(resident) })
  if (channel !== undefined) {
    for (const member of channel.members) {
      if (member.kind !== 'human') continue
      const openItems = c.inbox.list(member.principal, undefined, {
        limit: c.limits.inboxWindow,
        states: ['open'],
      }).items
      if (openItems.some(item =>
        item.state === 'open'
        && (item.kind === 'approval' || item.kind === 'draft' || item.kind === 'proposal' || item.kind === 'requisition')
        && (item.toolCall?.sessionId === sessionId || (item.from.kind === 'agent' && item.from.resident === resident)))) {
        return true
      }
    }
  }
  return false
}

const SPACE_ARTIFACT_PATTERN = new RegExp(
  '(?:(?:放在|放到|写入|写进|存到|存入|保存到|建在|合并到|汇总到|更新到|整理到).{0,24}(?:空间|文档|页面)|'
  + '(?:空间|本地空间|已有文档|现有文档|本地文档).{0,24}(?:写入|写进|更新|合并|整理|保存|新建|创建|生成|去重|清除|删除)|'
  + '创建.{0,12}空间文档|'
  + '(?:清除|清理|删除|合并|去掉).{0,16}重复.{0,12}(?:文档|内容|页面)|'
  + 'put\\s+(?:it\\s+)?in\\s+(?:the\\s+)?space|save\\s+(?:it\\s+)?to\\s+(?:the\\s+)?space|'
  + 'create\\s+a\\s+space\\s+(?:doc|page|document)|write\\s+.{0,20}(?:existing|space)\\s+(?:doc|page|document)|'
  + 'dedup\\w*\\s+.{0,16}(?:doc|page|document))',
  'iu',
)

const RESEARCH_TASK_PATTERN = new RegExp(
  '(?:调研|调查|研究|最新进展|最新成果|进展表|对比表|汇总表|分析|检索|查一下|梳理|汇总|总结|报告|论文|财报|行情|表格|'
  + 'research|investigate|latest|compare|table|report|synthesize|analyze|benchmark|summary|findings)',
  'iu',
)

const STANDBY_CLAUSE_PATTERN = /(?:等待交接|等交接|待命|等待接手|等候交接|先等待|暂不发言|先待命|standby|wait\s+for\s+handoff|await\s+handoff)/iu

const PLACEHOLDER_PATTERNS: readonly { readonly re: RegExp; readonly label: string }[] = [
  { re: /\[(?:待填充|待补充|待完善|待填写|此处填入|待调研|待汇总|占位符|TBD|TODO|placeholder)\]/iu, label: 'unfilled bracket placeholder ([待填充]/TBD)' },
  { re: /\[[^\]]{1,24}(?:的发现|的结果|待补|待填|填写|补充)[^\]]{0,12}\]/u, label: 'unfilled teammate placeholder cell' },
  { re: /\|\s*(?:待填充|待补充|TBD|TODO|\.\.\.|…+)\s*\|/iu, label: 'unfilled Markdown table cell' },
  { re: /（(?:待填充|待补充|待完善|待调研)）/u, label: 'unfilled parenthetical placeholder' },
]

const EMPTY_PLEDGE_PATTERN = new RegExp(
  '^(?:收到|好的|明白|了解|没问题|我会|我将|我来|接下来我将|接下来我会)[^\\n]{0,120}'
  + '(?:配合|协助|等待|开始调研|跟进|负责|汇报|整理|待命|查一下|去做)[^。！!\\n]{0,24}[。！!.\\s]*$',
  'iu',
)

const IDLE_ONLINE_CHECK_PATTERN = /(?:确认在线|随时告诉我|我会积极推动|等待您的指示|有需要请随时|如果需要进行.{0,24}请随时)/iu

const MANUAL_COPY_PASTE_PATTERN = /(?:请直接复制以下内容|供你们快速粘贴|需要我把.{0,24}粘贴)/iu

const DEDUP_SPACE_DOCS_PATTERN = /(?:(?:清除|清理|删除|去掉|合并).{0,16}重复.{0,12}(?:文档|内容|页面)|去重|dedup)/iu

const VERBAL_SPACE_CLAIM_PATTERN = /(?:已在空间|已经在空间|已创建.{0,16}(?:文档|页面)|已写入空间|已保存到空间|created\s+(?:the\s+)?(?:doc|page)\s+in\s+space)/iu

const URL_PATTERN = /https?:\/\/[^\s)）\]】>,"'`]+/giu

const llmTickSchema = z.object({
  op: z.enum(['noop', 'dispatch', 'ask-human', 'complete']),
  agentId: z.string().optional(),
  roleLabel: z.string().optional(),
  microDirective: z.string().optional(),
  expectedDelta: z.enum(['chat-reply', 'tool-grounded-findings', 'space-artifact']).optional(),
  requiresSpaceArtifact: z.boolean().optional(),
  capabilityHints: z.array(z.string()).optional(),
  question: z.string().optional(),
  reason: z.string().optional(),
})

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
}

/**
 * Detect whether a user prompt asks for a deliverable to be persisted in Space (document/page/table).
 * @param text - user prompt text.
 * @returns true when the prompt requests a persistent Space artifact.
 */
export function requiresSpaceArtifactIntent(text: string): boolean {
  return SPACE_ARTIFACT_PATTERN.test(text)
}

/**
 * Extract all named roster agents in appearance order, supporting both full display names
 * (e.g. `test role C`) and unique shared-prefix shorthands (e.g. `test role C 和 B、A`).
 * @param text - user prompt text.
 * @param roster - active room agent profiles.
 * @returns deduplicated resident ids in appearance order with their matched text offset.
 */
export function matchNamedRosterAgents(
  text: string,
  roster: readonly RoomAgentProfile[],
): { readonly id: string; readonly index: number; readonly end: number }[] {
  const hits: { readonly id: string; readonly index: number; readonly end: number }[] = []
  const seen = new Set<string>()
  const sorted = [...roster]
    .filter(agent => agent.name.trim().length > 0)
    .sort((left, right) => right.name.length - left.name.length)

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

  // If at least one member of a shared-prefix naming family (e.g. "test role C") was named,
  // also resolve unique trailing tokens (e.g. "B", "A" in "test role C 和 B、A").
  if (hits.length > 0 && seen.size < roster.length) {
    const tokenCounts = new Map<string, number>()
    const suffixOf = (name: string): { readonly prefix: string; readonly suffix: string } | undefined => {
      const parts = name.trim().split(/\s+/u)
      if (parts.length < 2) return undefined
      const suffix = parts.at(-1)
      if (suffix === undefined || suffix.length === 0) return undefined
      return { prefix: parts.slice(0, -1).join(' ').toLowerCase(), suffix }
    }
    const matchedPrefixes = new Set<string>()
    for (const hit of hits) {
      const profile = roster.find(agent => agent.resident === hit.id)
      const parsed = profile === undefined ? undefined : suffixOf(profile.name)
      if (parsed !== undefined) matchedPrefixes.add(parsed.prefix)
    }
    for (const agent of roster) {
      const parsed = suffixOf(agent.name)
      if (parsed === undefined || !matchedPrefixes.has(parsed.prefix)) continue
      const key = parsed.suffix.toLowerCase()
      tokenCounts.set(key, (tokenCounts.get(key) ?? 0) + 1)
    }
    for (const agent of roster) {
      if (seen.has(agent.resident)) continue
      const parsed = suffixOf(agent.name)
      if (parsed === undefined || !matchedPrefixes.has(parsed.prefix)) continue
      if (tokenCounts.get(parsed.suffix.toLowerCase()) !== 1) continue
      const escaped = escapeRegExp(parsed.suffix)
      const pattern = new RegExp(`(?<![A-Za-z0-9_-])${escaped}(?![A-Za-z0-9_-])`, 'u')
      const match = pattern.exec(text)
      if (match !== null) {
        seen.add(agent.resident)
        hits.push({ id: agent.resident, index: match.index, end: match.index + match[0].length })
      }
    }
  }

  hits.sort((left, right) => left.index - right.index)
  return hits
}

/**
 * Parse a user goal and room roster into ordered {@link MissionMemberSpec} stances
 * (`lead`, `contributor`, `standby`, `participant`), recognizing explicit standby/handoff clauses.
 * @param userGoal - user message text.
 * @param roster - active room agents.
 * @param explicitTargets - explicitly targeted resident ids (from `@mentions` or router).
 * @param defaultLeadId - room default lead resident id.
 * @returns ordered mission member specs and the resolved mission lead agent id.
 */
export function parseMissionRoster(
  userGoal: string,
  roster: readonly RoomAgentProfile[],
  explicitTargets: readonly string[],
  defaultLeadId?: string,
): { readonly members: readonly MissionMemberSpec[]; readonly leadAgentId: ResidentId } {
  const named = matchNamedRosterAgents(userGoal, roster)
  const clauseById = new Map<string, string>()
  for (let i = 0; i < named.length; i += 1) {
    const current = named[i]
    if (current === undefined) continue
    const nextStart = named[i + 1]?.index ?? userGoal.length
    const clause = userGoal.slice(current.end, Math.min(nextStart, current.end + 80)).trim()
    clauseById.set(current.id, clause)
  }

  const orderedIds: string[] = []
  const pushId = (id: string): void => {
    if (!orderedIds.includes(id) && roster.some(agent => agent.resident === id)) orderedIds.push(id)
  }
  for (const hit of named) pushId(hit.id)
  for (const id of explicitTargets) pushId(id)
  if (orderedIds.length === 0) {
    for (const agent of roster) pushId(agent.resident)
  }

  const standbyIds = new Set<string>()
  for (const id of orderedIds) {
    const clause = clauseById.get(id)
    if (clause !== undefined && STANDBY_CLAUSE_PATTERN.test(clause)) {
      standbyIds.add(id)
    }
  }

  const firstActive = orderedIds.find(id => !standbyIds.has(id))
  const resolvedLead = firstActive
    ?? (defaultLeadId !== undefined && orderedIds.includes(defaultLeadId) ? defaultLeadId : orderedIds[0])
    ?? roster[0]?.resident
    ?? ''

  const members: MissionMemberSpec[] = orderedIds.map((id) => {
    const profile = roster.find(agent => agent.resident === id)
    const clause = clauseById.get(id)
    const stance: MissionMemberStance = standbyIds.has(id)
      ? 'standby'
      : id === resolvedLead
        ? 'lead'
        : 'contributor'
    return {
      id: ResidentId(id),
      name: profile?.name ?? id,
      ...(profile?.role === undefined ? {} : { role: profile.role }),
      stance,
      ...(clause === undefined || clause === '' ? {} : { clause }),
    }
  })

  return { members, leadAgentId: ResidentId(resolvedLead) }
}

/**
 * Inspect text for unfilled template placeholders (`[待填充]`, `TBD`, etc.) or empty meta-pledges.
 * @param text - assistant reply or document body text.
 * @returns diagnostic reason string when rejected, or `undefined` when clean.
 */
export function detectPlaceholderOrFluff(text: string): string | undefined {
  const trimmed = text.trim()
  if (trimmed === '') return 'empty reply'
  for (const check of PLACEHOLDER_PATTERNS) {
    if (check.re.test(trimmed)) return `contains ${check.label}`
  }
  if (trimmed.length < 180 && EMPTY_PLEDGE_PATTERN.test(trimmed)) {
    return 'pure meta-pledge without substantive findings'
  }
  if (trimmed.length < 240 && IDLE_ONLINE_CHECK_PATTERN.test(trimmed)) {
    return 'idle online-check chatter without concrete task progress'
  }
  if (MANUAL_COPY_PASTE_PATTERN.test(trimmed)) {
    return 'asked the user to manually copy-paste instead of writing directly to Space'
  }
  return undefined
}

/**
 * Extract deduplicated HTTP(S) URLs cited in text.
 * @param text - assistant reply text.
 * @returns up to 16 unique URLs.
 */
export function extractUrls(text: string): string[] {
  const urls: string[] = []
  const seen = new Set<string>()
  for (const match of text.matchAll(URL_PATTERN)) {
    const cleaned = match[0].replace(/[.,;:!?。，；：！？]+$/u, '')
    if (cleaned !== '' && !seen.has(cleaned)) {
      seen.add(cleaned)
      urls.push(cleaned)
      if (urls.length >= 16) break
    }
  }
  return urls
}

/**
 * Verify a completed mission turn against Ground-Truth Delta obligations before publishing to chat.
 * @param options - expected delta, candidate reply text, turn execution metrics, and mission artifacts.
 * @returns verification pass or rejection with a concrete corrective prompt for in-place self-healing retry.
 */
export function verifyMissionTurnDelta(options: {
  readonly expectedDelta: MissionExpectedDelta
  readonly replyText: string
  readonly metrics: TurnExecutionMetrics
  readonly missionArtifacts: readonly VerifiedArtifact[]
  readonly userGoal: string
  readonly existingSpaceDocsCount?: number | undefined
  readonly deletedDocCount?: number | undefined
}): DeltaVerificationResult {
  const { expectedDelta, replyText, metrics, missionArtifacts, userGoal, existingSpaceDocsCount, deletedDocCount } = options
  const trimmed = replyText.trim()

  const fluffProblem = detectPlaceholderOrFluff(trimmed)
  if (expectedDelta === 'chat-reply') {
    if (fluffProblem !== undefined && metrics.toolCallsCount === 0) {
      return {
        ok: false,
        reason: fluffProblem,
        correctivePrompt: [
          `[SYSTEM VERIFIER] Your previous draft was NOT posted because it ${fluffProblem}.`,
          'Provide a concise, concrete synthesis or substantive response directly grounded in the verified findings on <blackboard_state>.',
        ].join('\n'),
      }
    }
    return { ok: true }
  }

  if (fluffProblem !== undefined) {
    return {
      ok: false,
      reason: fluffProblem,
      correctivePrompt: [
        `[SYSTEM VERIFIER] Your previous draft was NOT posted because it ${fluffProblem}.`,
        'Do NOT apologize, do NOT output template placeholders ([待填充]/TBD), do NOT ask the user to copy-paste manually, and do NOT output idle online-checks.',
        expectedDelta === 'space-artifact'
          ? 'Immediately synthesize ALL verified findings into complete deduplicated Markdown and call `workspace_act` (`writeDoc` on the target existing doc + `deleteDoc` on duplicates, or `createDoc` then `writeDoc` if creating a new page).'
          : 'Immediately invoke your research or workspace tools (`web_search`, `web_fetch`, `scholar_search`, `workspace_list`, or `workspace_get`) RIGHT NOW in THIS turn to gather fresh verifiable facts and URLs.',
      ].join('\n'),
    }
  }

  if (expectedDelta === 'tool-grounded-findings') {
    if (metrics.researchToolsAvailable && metrics.toolCallsCount === 0) {
      return {
        ok: false,
        reason: 'no fresh research or workspace tool calls executed in this turn',
        correctivePrompt: [
          '[SYSTEM VERIFIER] Your previous draft was NOT posted because you made ZERO tool calls in this turn (do NOT merely recycle memory from earlier turns or ask the user to copy-paste).',
          `Call \`web_search\`, \`scholar_search\`, or \`workspace_list\`/\`workspace_get\` RIGHT NOW for: "${userGoal.slice(0, 140)}".`,
          'Then reply with concise, freshly verified facts, concrete names/dates/metrics, and source URLs.',
        ].join('\n'),
      }
    }
    return { ok: true }
  }

  // expectedDelta === 'space-artifact'
  const allArtifacts = [...missionArtifacts, ...metrics.turnArtifacts]
  const spacePages = allArtifacts.filter(item => item.kind === 'space-page' || item.kind === 'space-row')
  if (spacePages.length === 0) {
    const lied = VERBAL_SPACE_CLAIM_PATTERN.test(trimmed)
    return {
      ok: false,
      reason: lied
        ? 'claimed Space document write without calling workspace_act'
        : 'no Space document was written in storage',
      correctivePrompt: [
        '[SYSTEM VERIFIER] Ground-truth storage check failed: NO Space document has been written yet in this mission.',
        'You MUST call `workspace_act` right now (do NOT ask the user to copy-paste):',
        '- If updating/merging an EXISTING doc shown in <blackboard_state>: read it with `workspace_get` (`{ "kind": "doc", "id": "<id>" }`), write the complete deduplicated Markdown with `workspace_act` (`{ "action": "writeDoc", "input": { "id": "<keptDocId>", "text": "<complete filled markdown>" } }`), and trash any duplicate pages with `workspace_act` (`{ "action": "deleteDoc", "input": { "id": "<duplicateDocId>" } }`).',
        '- If creating a NEW doc: call `workspace_act` (`createDoc`) then `workspace_act` (`writeDoc`).',
        'Execute the tool calls now, then reply briefly summarizing the saved document and any duplicates removed.',
      ].join('\n'),
    }
  }

  const withBody = spacePages.find(
    item => item.hasBody && (item.bodyText === undefined || detectPlaceholderOrFluff(item.bodyText) === undefined),
  )
  if (withBody === undefined) {
    const latestPage = spacePages.at(-1)
    const targetId = latestPage?.id ?? '<pageId>'
    return {
      ok: false,
      reason: `Space page "${targetId}" is empty or contains unfilled placeholders`,
      correctivePrompt: [
        `[SYSTEM VERIFIER] Ground-truth storage check failed: Space page "${targetId}" exists, but its body is empty or still contains [待填充] placeholders.`,
        `Immediately call \`workspace_act\` with \`{ "action": "writeDoc", "input": { "id": "${targetId}", "text": "<complete filled Markdown table and summary from verified findings>" } }\`.`,
        'After `writeDoc` succeeds, reply concisely summarizing the completed Space document.',
      ].join('\n'),
    }
  }

  if (
    DEDUP_SPACE_DOCS_PATTERN.test(userGoal)
    && (existingSpaceDocsCount ?? 0) >= 2
    && (deletedDocCount ?? 0) === 0
  ) {
    return {
      ok: false,
      reason: 'duplicate Space documents remain uncleaned after deduplication request',
      correctivePrompt: [
        `[SYSTEM VERIFIER] Ground-truth storage check failed: the user explicitly requested removing duplicate Space documents, and ${existingSpaceDocsCount} active Space documents still exist with ZERO \`deleteDoc\` calls executed.`,
        'Keep the single canonical merged document you wrote (`writeDoc`) and immediately call `workspace_act` with `{ "action": "deleteDoc", "input": { "id": "<duplicateDocId>" } }` for each redundant duplicate document.',
        'Do NOT use `archiveDoc` — the exact action name is `"deleteDoc"` with `"input": { "id": "<duplicateDocId>" }`. After deleting duplicates, reply concisely naming the kept document and the trashed duplicate IDs.',
      ].join('\n'),
    }
  }

  return { ok: true }
}

function listActiveSpaceDocs(
  ctx: Context | undefined,
  c: CommsContext | undefined,
  spaceId: string,
): readonly { readonly id: string; readonly title: string }[] {
  const registry = ctx?.get('spaceRegistry')
  if (registry === undefined || typeof registry.listPages !== 'function') return []
  const personaPageIds = new Set<string>()
  if (c !== undefined && typeof c.residents.list === 'function') {
    for (const resident of c.residents.list()) {
      const pid = resident.charter.personaPage.pageId
      if (pid !== '') personaPageIds.add(pid)
    }
  }
  try {
    return registry.listPages(spaceId)
      .filter(page => page.lifecycle === 'active' && page.kind === 'content' && !personaPageIds.has(page.id))
      .slice(0, 16)
      .map(page => ({ id: page.id, title: page.title || page.id }))
  } catch (_spaceUnavailable) {
    // Space registry may not be initialized in lightweight unit tests.
    return []
  }
}

/**
 * Decide the next single atomic command on `blackboard`.
 * Uses a fast structured LLM decision when `ctx.llm` is mounted, guarded by deterministic
 * Ground-Truth invariants (standby ordering and required Space artifact completion), and
 * falls back cleanly to a deterministic state machine when `ctx.llm` is absent.
 * @param ctx - optional Host Cordis context.
 * @param c - optional communication context.
 * @param blackboard - current live mission blackboard.
 * @returns the next {@link SchedulerCommand}.
 */
export async function decideNextTick(
  ctx: Context | undefined,
  c: CommsContext | undefined,
  blackboard: MissionBlackboard,
): Promise<SchedulerCommand> {
  if (blackboard.status !== 'running' || blackboard.tickCount >= MAX_MISSION_TICKS) {
    return { op: 'complete' }
  }

  const activeMembers = blackboard.roster.filter(member => member.stance !== 'standby')
  const standbyMembers = blackboard.roster.filter(member => member.stance === 'standby')
  const spokenIds = new Set(blackboard.findings.map(item => item.agentId))
  const unservedActive = activeMembers.filter(member => !spokenIds.has(member.id))
  const unservedStandby = standbyMembers.filter(member => !spokenIds.has(member.id))
  const hasVerifiedSpacePage = blackboard.verifiedArtifacts.some(
    item => (item.kind === 'space-page' || item.kind === 'space-row') && item.hasBody,
  )
  const needsSpaceSynthesis = blackboard.requiresSpaceArtifact
    && (activeMembers.length >= 2 ? blackboard.spaceSynthesized !== true : !hasVerifiedSpacePage)

  // Try structured LLM coordinator when available AND multiple choices remain.
  if (ctx !== undefined && c !== undefined && ctx.get('llm') !== undefined) {
    const route = resolveCoordinatorModel(ctx, c, [blackboard.leadAgentId, ...blackboard.roster.map(m => m.id)])
    if (route !== undefined) {
      const rosterText = blackboard.roster.map(member =>
        `- id="${member.id}" name="${member.name}" stance="${member.stance}"`
        + (member.role ? ` role="${member.role}"` : '')
        + (member.clause ? ` userClause="${member.clause}"` : '')
        + ` spoken=${spokenIds.has(member.id) ? 'yes' : 'no'}`,
      ).join('\n')
      const findingsText = blackboard.findings.length === 0
        ? 'None yet.'
        : blackboard.findings.map(item => `- ${item.agentName} (${item.agentId}): ${item.summary.slice(0, 260)}`).join('\n')
      const artifactsText = blackboard.verifiedArtifacts.length === 0
        ? 'None yet.'
        : blackboard.verifiedArtifacts.map(item => `- [${item.kind}] id="${item.id}" title="${item.title}" hasBody=${item.hasBody}`).join('\n')
      const existingDocs = listActiveSpaceDocs(ctx, c, blackboard.spaceId)
      const existingDocsText = existingDocs.length === 0
        ? 'None.'
        : existingDocs.map(doc => `- id="${doc.id}" title="${doc.title}"`).join('\n')
      const system = [
        'You are the Cybernetic Blackboard Mission Scheduler for a multi-agent group chat.',
        'Pick ONLY the single next agent to act right now, or return {"op":"complete"}.',
        'Output ONLY valid JSON: {"op":"dispatch"|"complete","agentId":"<id>","roleLabel":"<short role>","microDirective":"<specific task for THIS single turn>","expectedDelta":"chat-reply"|"tool-grounded-findings"|"space-artifact","requiresSpaceArtifact":true|false,"capabilityHints":["web","workspace"]}.',
        'Hard rules:',
        '1. NEVER dispatch a member with stance="standby" while any non-standby member has spoken=no.',
        '2. For research/investigation/table/analysis goals, dispatch EVERY non-standby member sequentially with expectedDelta="tool-grounded-findings" and distinct non-overlapping angles (NEVER assign "chat-reply" to an active researcher).',
        '3. If the user asks to write, update, merge, deduplicate, or clean up ANY Space/local document, set requiresSpaceArtifact=true. After all researchers finish, dispatch the lead agent with expectedDelta="space-artifact" to execute `writeDoc` (and `deleteDoc` for duplicates if requested).',
        '4. Once all required research, handoffs, and Space writes/cleanups are complete, return {"op":"complete"}.',
      ].join('\n')
      const user = [
        `User goal: ${blackboard.userGoal}`,
        `Lead agent: ${blackboard.leadAgentId} | requiresResearch=${blackboard.requiresResearch} | requiresSpaceArtifact=${blackboard.requiresSpaceArtifact}`,
        `Existing Space docs:\n${existingDocsText}`,
        `Roster:\n${rosterText}`,
        `Verified findings:\n${findingsText}`,
        `Verified Space mutations in this mission:\n${artifactsText}`,
      ].join('\n\n')
      const raw = await invokeCoordinatorJson(ctx, route, system, user, SCHEDULER_LLM_TIMEOUT_MS)
      const parsed = llmTickSchema.safeParse(raw)
      if (parsed.success) {
        const data = parsed.data
        if (data.requiresSpaceArtifact === true) {
          blackboard.requiresSpaceArtifact = true
        }
        if (data.op === 'complete') {
          if (unservedActive.length === 0 && unservedStandby.length === 0 && !needsSpaceSynthesis) {
            return { op: 'complete' }
          }
        } else if (data.op === 'dispatch' && data.agentId !== undefined) {
          const member = blackboard.roster.find(item => item.id === data.agentId)
          const standbyViolation = member?.stance === 'standby' && unservedActive.length > 0
          if (member !== undefined && !standbyViolation) {
            const mustSynthesizeSpace = needsSpaceSynthesis
              && unservedActive.length === 0
              && unservedStandby.length === 0
            const mustRunResearch = blackboard.requiresResearch
              && member.stance !== 'standby'
              && !spokenIds.has(member.id)
              && !mustSynthesizeSpace
            const desiredDelta: MissionExpectedDelta = mustSynthesizeSpace
              ? 'space-artifact'
              : mustRunResearch
                ? 'tool-grounded-findings'
                : data.expectedDelta ?? 'chat-reply'
            return {
              op: 'dispatch',
              agentId: member.id,
              roleLabel: mustSynthesizeSpace ? 'space-synthesizer' : (data.roleLabel?.trim() || member.stance),
              microDirective: mustSynthesizeSpace
                ? defaultDirectiveFor(blackboard, member, 'space-artifact')
                : (data.microDirective?.trim() || defaultDirectiveFor(blackboard, member, desiredDelta)),
              expectedDelta: desiredDelta,
              capabilityHints: mustSynthesizeSpace
                ? ['workspace-domain']
                : (data.capabilityHints ?? (desiredDelta === 'space-artifact' ? ['workspace-domain'] : ['web', 'scholar'])),
            }
          }
        }
      }
    }
  }

  // Deterministic state-machine fallback (guaranteed Ground-Truth invariants).
  const nextActive = unservedActive[0]
  if (nextActive !== undefined) {
    const isSoleSpaceBuilder = activeMembers.length === 1
      && standbyMembers.length === 0
      && blackboard.requiresSpaceArtifact
      && !hasVerifiedSpacePage
    const expectedDelta: MissionExpectedDelta = isSoleSpaceBuilder
      ? 'space-artifact'
      : blackboard.requiresResearch
        ? 'tool-grounded-findings'
        : 'chat-reply'
    return {
      op: 'dispatch',
      agentId: nextActive.id,
      roleLabel: nextActive.stance === 'lead' ? 'lead' : 'contributor',
      microDirective: defaultDirectiveFor(blackboard, nextActive, expectedDelta),
      expectedDelta,
      capabilityHints: expectedDelta === 'space-artifact' ? ['workspace-domain', 'web', 'scholar'] : ['web', 'scholar'],
    }
  }

  const nextStandby = unservedStandby[0]
  if (nextStandby !== undefined) {
    const needsSpaceNow = needsSpaceSynthesis && unservedStandby.length === 1
    const expectedDelta: MissionExpectedDelta = needsSpaceNow ? 'space-artifact' : 'chat-reply'
    return {
      op: 'dispatch',
      agentId: nextStandby.id,
      roleLabel: 'handoff-receiver',
      microDirective: defaultDirectiveFor(blackboard, nextStandby, expectedDelta),
      expectedDelta,
      capabilityHints: needsSpaceNow ? ['workspace-domain'] : [],
    }
  }

  if (needsSpaceSynthesis) {
    const leadMember = blackboard.roster.find(member => member.id === blackboard.leadAgentId) ?? blackboard.roster[0]
    if (leadMember !== undefined) {
      return {
        op: 'dispatch',
        agentId: leadMember.id,
        roleLabel: 'space-synthesizer',
        microDirective: defaultDirectiveFor(blackboard, leadMember, 'space-artifact'),
        expectedDelta: 'space-artifact',
        capabilityHints: ['workspace-domain'],
      }
    }
  }

  if (
    blackboard.requiresResearch
    && standbyMembers.length === 0
    && activeMembers.length >= 2
    && blackboard.leadClosedOut !== true
    && blackboard.findings.at(-1)?.agentId !== blackboard.leadAgentId
  ) {
    const leadMember = blackboard.roster.find(member => member.id === blackboard.leadAgentId)
    if (leadMember !== undefined) {
      blackboard.leadClosedOut = true
      return {
        op: 'dispatch',
        agentId: leadMember.id,
        roleLabel: 'lead-synthesizer',
        microDirective: `Synthesize all teammates' verified findings on <blackboard_state> for "${blackboard.userGoal.trim()}" into a concise unified conclusion without repeating raw prose.`,
        expectedDelta: 'chat-reply',
        capabilityHints: [],
      }
    }
  }

  return { op: 'complete' }
}

function defaultDirectiveFor(
  blackboard: MissionBlackboard,
  member: MissionMemberSpec,
  expectedDelta: MissionExpectedDelta,
): string {
  const goal = blackboard.userGoal.trim()
  if (expectedDelta === 'space-artifact') {
    return `Synthesize all verified findings on <blackboard_state> for "${goal}" into clean, deduplicated Markdown with zero placeholders. Inspect existing Space docs listed in <blackboard_state> via workspace_get; if updating an existing doc or deduplicating duplicates, call workspace_act(writeDoc) on the kept doc and workspace_act(deleteDoc) on redundant duplicates, otherwise call workspace_act(createDoc) then workspace_act(writeDoc). Never ask the user to copy-paste manually.`
  }
  if (member.stance === 'standby') {
    return `Upstream teammates have completed their research (see <blackboard_state>). Confirm handoff receipt for "${goal}", highlight any open risks or next actions concisely, and close out the handoff cleanly.`
  }
  if (expectedDelta === 'tool-grounded-findings') {
    const deferSpace = blackboard.requiresSpaceArtifact
      ? ' Do NOT call workspace_act(createDoc/writeDoc/deleteDoc) yet — Space writing and duplicate cleanup happen in the dedicated final turn after all teammates finish.'
      : ''
    if (blackboard.findings.length === 0) {
      return `Lead the initial tool-grounded research for "${goal}". Use web_search / web_fetch / scholar_search right now to gather 2-3 concrete latest results, dates, metrics, and URLs.${deferSpace}`
    }
    return `Supplement the verified findings already on <blackboard_state> for "${goal}" with 2-3 NEW, non-overlapping tool-grounded findings, benchmarks, or primary URLs via web_search / scholar_search. Do NOT repeat points or URLs already covered.${deferSpace}`
  }
  return `Respond concisely in your own voice to "${goal}" building naturally on any verified context in <blackboard_state>.`
}

interface ParsedWorkspaceActResult {
  readonly action?: string
  readonly id?: string
  readonly title?: string
  readonly hasBody?: boolean
  readonly bodyText?: string
}

function parseWorkspaceActResult(data: unknown): ParsedWorkspaceActResult | undefined {
  if (typeof data !== 'object' || data === null) return undefined
  const rec = data as {
    readonly message?: { readonly content?: unknown }
    readonly meta?: unknown
    readonly args?: unknown
    readonly arguments?: unknown
  }
  const content = rec.message?.content
  let rawText = ''
  if (typeof content === 'string') {
    rawText = content
  } else if (Array.isArray(content)) {
    for (const block of content) {
      if (typeof block === 'object' && block !== null && (block as { readonly type?: unknown }).type === 'text') {
        const text = (block as { readonly text?: unknown }).text
        if (typeof text === 'string') rawText += `${text}\n`
      }
    }
  }
  const trimmed = rawText.trim()
  if (trimmed === '') return undefined
  try {
    const parsed = JSON.parse(trimmed) as {
      readonly ok?: unknown
      readonly action?: unknown
      readonly value?: unknown
      readonly target?: { readonly id?: unknown; readonly label?: unknown; readonly kind?: unknown }
      readonly patches?: readonly { readonly kind?: unknown; readonly id?: unknown }[]
    }
    if (parsed.ok === false) return undefined
    const action = typeof parsed.action === 'string' ? parsed.action : undefined
    const value = typeof parsed.value === 'object' && parsed.value !== null
      ? parsed.value as { readonly id?: unknown; readonly headRevisionId?: unknown }
      : undefined
    let docPatchId: string | undefined
    if (Array.isArray(parsed.patches)) {
      const patches: readonly { readonly kind?: unknown; readonly id?: unknown }[] = parsed.patches
      for (const patch of patches) {
        if (patch.kind === 'doc' && typeof patch.id === 'string' && patch.id !== '') {
          docPatchId = patch.id
          break
        }
      }
    }
    const id = typeof value?.id === 'string' && value.id !== ''
      ? value.id
      : typeof parsed.target?.id === 'string' && parsed.target.id !== ''
        ? parsed.target.id
        : docPatchId
    const title = typeof parsed.target?.label === 'string' && parsed.target.label !== ''
      ? parsed.target.label
      : undefined
    if (action === 'createDoc' && id !== undefined) {
      return { action, id, title: title ?? id, hasBody: false }
    }
    if (action === 'writeDoc' && id !== undefined) {
      return { action, id, title: title ?? id, hasBody: true }
    }
    if (action === 'deleteDoc' && id !== undefined) {
      return { action, id, title: title ?? id, hasBody: false }
    }
    if ((action === 'createDbRow' || action === 'importDbCsv') && id !== undefined) {
      return { action, id, title: title ?? id, hasBody: true }
    }
  } catch (error: unknown) {
    // Non-JSON tool output is not a structured workspace_act result; ignore safely.
    void error
  }
  return undefined
}

interface ActiveMissionTick {
  readonly resident: ResidentId
  readonly expectedDelta: MissionExpectedDelta
  readonly roleLabel: string
  readonly microDirective: string
  sessionId?: string | undefined
  retries: number
  readonly turnArtifacts: VerifiedArtifact[]
  timer?: ReturnType<typeof setTimeout> | undefined
}

interface ChannelMissionState {
  epoch: number
  blackboard: MissionBlackboard
  activeTick?: ActiveMissionTick | undefined
  beforeDeliver?: ((resident: ResidentId) => void) | undefined
}

/**
 * Create the Cybernetic Blackboard Mission Scheduler bound to `ctx` and `c`.
 * @param ctx - Host Cordis context.
 * @param c - communication context.
 * @returns live {@link MissionScheduler} handle.
 */
export function createMissionScheduler(ctx: Context, c: CommsContext): MissionScheduler {
  const channels = new Map<string, ChannelMissionState>()
  let disposed = false

  const clearTimer = (state: ChannelMissionState): void => {
    if (state.activeTick?.timer !== undefined) {
      clearTimeout(state.activeTick.timer)
      state.activeTick.timer = undefined
    }
  }

  const armTickWatchdog = (
    channelId: ChannelId,
    state: ChannelMissionState,
    expectedEpoch: number,
    tick: ActiveMissionTick,
  ): void => {
    clearTimer(state)
    tick.timer = setTimeout(() => {
      if (disposed || state.epoch !== expectedEpoch || state.activeTick !== tick) return
      if (isTickWaitingApproval(ctx, c, channelId, tick.resident, tick.sessionId)) {
        armTickWatchdog(channelId, state, expectedEpoch, tick)
        return
      }
      state.activeTick = undefined
      state.blackboard.findings.push({
        seq: state.blackboard.findings.length + 1,
        agentId: tick.resident,
        agentName: nameOf(c, tick.resident),
        summary: '(turn timed out)',
        toolCallsCount: 0,
        claimedUrls: [],
        artifactIds: [],
      })
      announceChannel(channelId, state.blackboard.spaceId)
      void pumpNextTick(channelId, expectedEpoch)
    }, MISSION_WATCHDOG_MS)
    if (typeof tick.timer.unref === 'function') tick.timer.unref()
  }

  const stopProgressListener = ctx.on('session/event', (session: Session, event: SessionEvent) => {
    if (disposed || !MISSION_PROGRESS_EVENTS.has(event.type)) return
    for (const [channelId, state] of channels.entries()) {
      if (state.activeTick !== undefined && state.activeTick.sessionId === session.id) {
        armTickWatchdog(ChannelId(channelId), state, state.epoch, state.activeTick)
      }
    }
  })

  const announceChannel = (channelId: ChannelId, spaceId: string): void => {
    if (disposed) return
    const patch = bumpPatch(c, GROUP_KIND, channelId)
    const sponsor = channels.get(channelId)?.blackboard.sponsorHuman
    const channel = sponsor === undefined ? undefined : c.chat.channel(channelId, sponsor)
    const spaces = channel === undefined ? [spaceId] : spacesOf(c, channel.members)
    for (const space of spaces) c.workspace.announce(space, [patch])
  }

  const enrichArtifactFromSpace = (artifact: VerifiedArtifact): VerifiedArtifact => {
    const registry = ctx.get('spaceRegistry')
    if (registry === undefined || typeof registry.getPage !== 'function') return artifact
    try {
      const page = registry.getPage(artifact.id)
      if (page === undefined) return artifact
      const revisions = typeof registry.listRevisions === 'function' ? registry.listRevisions(artifact.id) : []
      const latest = revisions.find(rev => rev.id === page.headRevisionId) ?? revisions.at(-1)
      const bodyText = typeof latest?.text === 'string' ? latest.text : undefined
      const hasBody = artifact.hasBody || (bodyText !== undefined && bodyText.trim().length > 0)
      return {
        ...artifact,
        title: page.title || artifact.title,
        hasBody,
        ...(bodyText === undefined ? {} : { bodyText }),
      }
    } catch (error: unknown) {
      // Fall back to observed tool artifact metadata if spaceRegistry lookup is unavailable.
      void error
      return artifact
    }
  }

  const upsertArtifact = (list: VerifiedArtifact[], incoming: VerifiedArtifact): void => {
    const enriched = enrichArtifactFromSpace(incoming)
    const idx = list.findIndex(item => item.id === enriched.id)
    if (idx >= 0) {
      const existing = list[idx]
      const resolvedBodyText = enriched.bodyText ?? existing?.bodyText
      list[idx] = {
        ...existing,
        ...enriched,
        hasBody: (existing?.hasBody === true) || enriched.hasBody,
        ...(resolvedBodyText === undefined ? {} : { bodyText: resolvedBodyText }),
      }
      return
    }
    list.push(enriched)
  }

  const buildDirective = (blackboard: MissionBlackboard, command: Extract<SchedulerCommand, { readonly op: 'dispatch' }>): ChatMissionDirective => {
    const existingSpaceDocs = command.expectedDelta === 'space-artifact'
      ? listActiveSpaceDocs(ctx, c, blackboard.spaceId)
      : []
    return {
      missionId: blackboard.missionId,
      role: command.roleLabel,
      microDirective: command.microDirective,
      expectedDelta: command.expectedDelta,
      verifiedFindings: blackboard.findings.map(item => ({
        agentName: item.agentName,
        summary: item.summary,
        urls: item.claimedUrls,
      })),
      verifiedArtifacts: blackboard.verifiedArtifacts.map(item => ({
        kind: item.kind,
        id: item.id,
        title: item.title,
      })),
      ...(existingSpaceDocs.length === 0 ? {} : { existingSpaceDocs }),
      suppressRawTranscript: command.expectedDelta !== 'chat-reply',
    }
  }

  const isRunningState = (state: ChannelMissionState, expectedEpoch: number): boolean =>
    !disposed && state.epoch === expectedEpoch && state.blackboard.status === 'running'

  const canPumpTick = (state: ChannelMissionState, expectedEpoch: number): boolean =>
    isRunningState(state, expectedEpoch) && state.activeTick === undefined

  const pumpNextTick = async (channelId: ChannelId, expectedEpoch: number): Promise<ChatDelivery[]> => {
    const state = channels.get(channelId)
    if (state === undefined || !canPumpTick(state, expectedEpoch)) {
      return []
    }

    const deliveries: ChatDelivery[] = []
    while (canPumpTick(state, expectedEpoch)) {
      const command = await decideNextTick(ctx, c, state.blackboard)
      if (!isRunningState(state, expectedEpoch)) break

      if (command.op !== 'dispatch') {
        state.blackboard.status = 'completed'
        state.blackboard.updatedAt = c.now()
        announceChannel(channelId, state.blackboard.spaceId)
        break
      }

      state.blackboard.tickCount += 1
      state.blackboard.updatedAt = c.now()
      state.blackboard.dispatchedCounts.set(
        command.agentId,
        (state.blackboard.dispatchedCounts.get(command.agentId) ?? 0) + 1,
      )

      const tick: ActiveMissionTick = {
        resident: command.agentId,
        expectedDelta: command.expectedDelta,
        roleLabel: command.roleLabel,
        microDirective: command.microDirective,
        retries: 0,
        turnArtifacts: [],
      }
      state.activeTick = tick
      state.beforeDeliver?.(command.agentId)
      announceChannel(channelId, state.blackboard.spaceId)

      const previousSpeakers = state.blackboard.findings.map(item => item.agentName)
      const remainingSpeakers = state.blackboard.roster
        .filter(member => member.id !== command.agentId && !state.blackboard.findings.some(f => f.agentId === member.id))
        .map(member => member.name)
      const floorState: ChatFloorState = {
        turnPosition: state.blackboard.tickCount,
        turnTotal: Math.max(state.blackboard.tickCount, state.blackboard.roster.length),
        previousSpeakers,
        upcomingSpeakers: remainingSpeakers,
        allowPass: false,
        isFinalTurn: remainingSpeakers.length === 0 && command.expectedDelta !== 'tool-grounded-findings',
      }
      const directive = buildDirective(state.blackboard, command)

      let delivery: ChatDelivery
      try {
        if (c.chat instanceof SpaceChat) {
          delivery = await c.chat.deliverFloorTurn({
            channelId,
            messageId: state.blackboard.triggerMessageId,
            resident: command.agentId,
            floorState,
            missionDirective: directive,
            ...(state.blackboard.humanNames === undefined ? {} : { humanNames: state.blackboard.humanNames }),
            ...(state.blackboard.sponsorHuman === undefined ? {} : { sponsorHuman: state.blackboard.sponsorHuman }),
          })
        } else {
          const author: MemberRef = state.blackboard.sponsorHuman ?? { kind: 'agent', resident: command.agentId }
          const posted = await c.chat.postMessage(author, {
            channelId,
            content: state.blackboard.userGoal,
            route: [command.agentId],
          })
          delivery = posted.deliveries.find(item => item.resident === command.agentId)
            ?? { status: 'skipped', resident: command.agentId, reason: 'unavailable' }
        }
      } catch (error: unknown) {
        ctx.logger.warn(`workspace-comms: mission dispatch for ${command.agentId} in ${channelId} failed: ${String(error)}`)
        state.activeTick = undefined
        state.blackboard.findings.push({
          seq: state.blackboard.findings.length + 1,
          agentId: command.agentId,
          agentName: nameOf(c, command.agentId),
          summary: '(delivery failed)',
          toolCallsCount: 0,
          claimedUrls: [],
          artifactIds: [],
        })
        continue
      }

      deliveries.push(delivery)
      if (!isRunningState(state, expectedEpoch)) break

      if (delivery.status === 'delivered') {
        tick.sessionId = delivery.sessionId
        c.onDelivered?.(channelId, delivery.resident, delivery.sessionId)
        armTickWatchdog(channelId, state, expectedEpoch, tick)
        break
      }

      state.activeTick = undefined
      state.blackboard.findings.push({
        seq: state.blackboard.findings.length + 1,
        agentId: command.agentId,
        agentName: nameOf(c, command.agentId),
        summary: `(skipped: ${delivery.status === 'skipped' ? delivery.reason : delivery.phase})`,
        toolCallsCount: 0,
        claimedUrls: [],
        artifactIds: [],
      })
    }

    return deliveries
  }

  return {
    async startMission(request: StartMissionRequest): Promise<readonly ChatDelivery[]> {
      if (disposed) return []
      const previous = channels.get(request.channelId)
      const nextEpoch = (previous?.epoch ?? 0) + 1
      if (previous !== undefined) {
        clearTimer(previous)
        const prevSessionId = previous.activeTick?.sessionId
        previous.activeTick = undefined
        previous.blackboard.status = 'stopped'
        if (prevSessionId !== undefined) {
          try {
            ctx.get('agents')?.get(prevSessionId as SessionId)?.cancel({ kind: 'user' })
          } catch (error: unknown) {
            // Live agent may already have ended or been disposed before superseding.
            void error
          }
        }
      }

      const { members, leadAgentId } = parseMissionRoster(
        request.userGoal,
        request.roster,
        request.explicitTargets,
        request.defaultLeadId,
      )
      const requiresSpaceArtifact = requiresSpaceArtifactIntent(request.userGoal)
      const requiresResearch = requiresSpaceArtifact || RESEARCH_TASK_PATTERN.test(request.userGoal)
      const blackboard: MissionBlackboard = {
        missionId: `mission-${randomUUID().slice(0, 8)}`,
        channelId: request.channelId,
        spaceId: request.spaceId,
        triggerMessageId: request.triggerMessageId,
        userGoal: request.userGoal,
        requiresSpaceArtifact,
        requiresResearch,
        leadAgentId,
        roster: members,
        ...(request.sponsorHuman === undefined ? {} : { sponsorHuman: request.sponsorHuman }),
        ...(request.humanNames === undefined ? {} : { humanNames: request.humanNames }),
        findings: [],
        verifiedArtifacts: [],
        deletedDocIds: new Set(),
        spaceSynthesized: false,
        leadClosedOut: false,
        dispatchedCounts: new Map(),
        tickCount: 0,
        status: 'running',
        updatedAt: c.now(),
      }
      const state: ChannelMissionState = {
        epoch: nextEpoch,
        blackboard,
        ...(request.beforeDeliver === undefined ? {} : { beforeDeliver: request.beforeDeliver }),
      }
      channels.set(request.channelId, state)
      announceChannel(request.channelId, request.spaceId)
      return await pumpNextTick(request.channelId, nextEpoch)
    },

    shouldBufferTurn(channelId: string, resident: string): boolean {
      const state = channels.get(channelId)
      if (state === undefined || state.blackboard.status !== 'running') return false
      const tick = state.activeTick
      return tick !== undefined
        && tick.resident === resident
        && (state.blackboard.requiresResearch || state.blackboard.requiresSpaceArtifact || tick.expectedDelta !== 'chat-reply')
    },

    observeToolResult(
      _sessionId: string,
      channelId: ChannelId,
      resident: ResidentId,
      toolName: string,
      data: unknown,
    ): void {
      if (toolName !== 'workspace_act') return
      const state = channels.get(channelId)
      if (state === undefined || state.blackboard.status !== 'running') return
      const parsed = parseWorkspaceActResult(data)
      if (parsed === undefined || parsed.id === undefined) return
      if (parsed.action === 'deleteDoc') {
        state.blackboard.deletedDocIds?.add(parsed.id)
        state.blackboard.updatedAt = c.now()
        announceChannel(channelId, state.blackboard.spaceId)
        return
      }
      const artifact: VerifiedArtifact = {
        kind: parsed.action === 'createDbRow' || parsed.action === 'importDbCsv' ? 'space-row' : 'space-page',
        id: parsed.id,
        title: parsed.title ?? parsed.id,
        hasBody: parsed.hasBody === true,
        ...(parsed.bodyText === undefined ? {} : { bodyText: parsed.bodyText }),
        createdBy: resident,
        at: c.now(),
      }
      upsertArtifact(state.blackboard.verifiedArtifacts, artifact)
      if (state.activeTick !== undefined && state.activeTick.resident === resident) {
        upsertArtifact(state.activeTick.turnArtifacts, artifact)
      }
      state.blackboard.updatedAt = c.now()
      announceChannel(channelId, state.blackboard.spaceId)
    },

    async handleTurnSettled(
      sessionId: string,
      channelId: ChannelId,
      resident: ResidentId,
      bufferedText: string,
      metrics: TurnExecutionMetrics,
    ): Promise<MissionTurnSettlement> {
      const state = channels.get(channelId)
      if (state === undefined || state.blackboard.status !== 'running') {
        return { action: 'publish', text: bufferedText, refs: [] }
      }
      const tick = state.activeTick
      if (tick === undefined || tick.resident !== resident) {
        return { action: 'publish', text: bufferedText, refs: [] }
      }
      if (tick.sessionId !== undefined && tick.sessionId !== sessionId) {
        return { action: 'publish', text: bufferedText, refs: [] }
      }

      // Refresh artifact body state directly from SpaceRegistry before verifying.
      for (let i = 0; i < state.blackboard.verifiedArtifacts.length; i += 1) {
        const current = state.blackboard.verifiedArtifacts[i]
        if (current !== undefined) state.blackboard.verifiedArtifacts[i] = enrichArtifactFromSpace(current)
      }
      for (let i = 0; i < tick.turnArtifacts.length; i += 1) {
        const current = tick.turnArtifacts[i]
        if (current !== undefined) tick.turnArtifacts[i] = enrichArtifactFromSpace(current)
      }

      const existingSpaceDocsCount = tick.expectedDelta === 'space-artifact'
        ? listActiveSpaceDocs(ctx, c, state.blackboard.spaceId).length
        : undefined
      const check = verifyMissionTurnDelta({
        expectedDelta: tick.expectedDelta,
        replyText: bufferedText,
        metrics: { ...metrics, turnArtifacts: tick.turnArtifacts },
        missionArtifacts: state.blackboard.verifiedArtifacts,
        userGoal: state.blackboard.userGoal,
        existingSpaceDocsCount,
        deletedDocCount: state.blackboard.deletedDocIds?.size ?? 0,
      })

      if (!check.ok && tick.retries < MAX_SELF_HEAL_RETRIES) {
        tick.retries += 1
        try {
          const liveAgent = ctx.get('agents')?.get(sessionId as SessionId)
            ?? (typeof ctx.residents.openThread === 'function'
              ? await ctx.residents.openThread(resident, TopicKey(`chat:${channelId}`))
              : undefined)
          if (liveAgent !== undefined) {
            // Wait briefly for the ending turn's finally block to flip liveAgent.status from 'running' to 'idle'
            // so followup() cleanly starts a new self-healing retry turn instead of throwing inside steer().
            for (let wait = 0; wait < 10 && liveAgent.status === 'running'; wait += 1) {
              await new Promise<void>(resolve => setTimeout(resolve, 15))
            }
            const retryMsg = createUserMessage({
              content: [{ type: 'text', text: check.correctivePrompt }],
              source: {
                kind: 'chat',
                messageId: state.blackboard.triggerMessageId,
                channelId,
                author: state.blackboard.sponsorHuman === undefined
                  ? `agent:${resident}`
                  : `human:${state.blackboard.sponsorHuman.principal}`,
                trust: state.blackboard.sponsorHuman === undefined ? 'internal' : 'verified',
              },
            })
            if (liveAgent.status !== 'running') {
              liveAgent.followup(retryMsg)
            } else {
              deliverToAgent(liveAgent, retryMsg)
            }
            return { action: 'retry' }
          }
        } catch (error: unknown) {
          ctx.logger.warn(`workspace-comms: self-healing retry failed for ${resident} in ${channelId}: ${String(error)}`)
        }
      }

      clearTimer(state)
      state.activeTick = undefined

      const cleanText = bufferedText.trim()
      if (!check.ok && detectPlaceholderOrFluff(cleanText) !== undefined) {
        state.blackboard.findings.push({
          seq: state.blackboard.findings.length + 1,
          agentId: resident,
          agentName: nameOf(c, resident),
          summary: `(suppressed rejected draft: ${check.reason})`,
          toolCallsCount: metrics.toolCallsCount,
          claimedUrls: [],
          artifactIds: [],
        })
        state.blackboard.updatedAt = c.now()
        announceChannel(channelId, state.blackboard.spaceId)
        void pumpNextTick(channelId, state.epoch)
        return { action: 'drop' }
      }

      if (tick.expectedDelta === 'space-artifact') {
        state.blackboard.spaceSynthesized = true
      }

      const deletedIds = state.blackboard.deletedDocIds
      const pageRefs: ChatRef[] = []
      const seenRefIds = new Set<string>()
      const artifactSource = tick.turnArtifacts.length > 0 ? tick.turnArtifacts : state.blackboard.verifiedArtifacts
      if (tick.expectedDelta === 'space-artifact' || tick.turnArtifacts.length > 0) {
        for (const artifact of artifactSource) {
          if (artifact.kind === 'space-page' && !seenRefIds.has(artifact.id) && deletedIds?.has(artifact.id) !== true) {
            seenRefIds.add(artifact.id)
            pageRefs.push({ kind: 'page', id: artifact.id })
          }
        }
      }

      state.blackboard.findings.push({
        seq: state.blackboard.findings.length + 1,
        agentId: resident,
        agentName: nameOf(c, resident),
        summary: cleanText.slice(0, 600),
        toolCallsCount: metrics.toolCallsCount,
        claimedUrls: extractUrls(cleanText),
        artifactIds: pageRefs.map(ref => ref.id),
      })
      state.blackboard.updatedAt = c.now()
      announceChannel(channelId, state.blackboard.spaceId)

      if (cleanText === '' && pageRefs.length === 0) {
        void pumpNextTick(channelId, state.epoch)
        return { action: 'drop' }
      }
      return { action: 'publish', text: cleanText, refs: pageRefs }
    },

    handleTurnFailed(sessionId: string, channelId: ChannelId, resident: ResidentId, detail: string): void {
      const state = channels.get(channelId)
      if (state === undefined || state.blackboard.status !== 'running') return
      const tick = state.activeTick
      if (tick === undefined || tick.resident !== resident) return
      if (tick.sessionId !== undefined && tick.sessionId !== sessionId) return
      clearTimer(state)
      state.activeTick = undefined
      state.blackboard.findings.push({
        seq: state.blackboard.findings.length + 1,
        agentId: resident,
        agentName: nameOf(c, resident),
        summary: `(failed: ${detail.slice(0, 120)})`,
        toolCallsCount: 0,
        claimedUrls: [],
        artifactIds: [],
      })
      state.blackboard.updatedAt = c.now()
      announceChannel(channelId, state.blackboard.spaceId)
    },

    async advanceAfterPublish(channelId: ChannelId): Promise<void> {
      const state = channels.get(channelId)
      if (disposed || state === undefined || state.blackboard.status !== 'running' || state.activeTick !== undefined) {
        return
      }
      await pumpNextTick(channelId, state.epoch)
    },

    stopChannel(channelId: ChannelId): Promise<readonly string[]> {
      const state = channels.get(channelId)
      if (state === undefined) return Promise.resolve([])
      clearTimer(state)
      const stopped: string[] = []
      if (state.activeTick !== undefined) {
        stopped.push(state.activeTick.resident)
        const sessionId = state.activeTick.sessionId
        state.activeTick = undefined
        if (sessionId !== undefined) {
          const liveAgent = ctx.get('agents')?.get(sessionId as SessionId)
          if (liveAgent !== undefined) {
            try {
              liveAgent.cancel({ kind: 'user' })
            } catch (error: unknown) {
              ctx.logger.warn(`workspace-comms: cancelling mission agent ${sessionId} failed: ${String(error)}`)
            }
          }
        }
      }
      state.epoch += 1
      state.blackboard.status = 'stopped'
      state.blackboard.updatedAt = c.now()
      announceChannel(channelId, state.blackboard.spaceId)
      return Promise.resolve(stopped)
    },

    activeWave(channelId: string): GroupActiveWave | undefined {
      const state = channels.get(channelId)
      if (state === undefined || state.blackboard.status !== 'running') return undefined
      const { blackboard, activeTick } = state
      const spokenIds = new Set(blackboard.findings.map(item => item.agentId))
      const steps: GroupWaveStepView[] = blackboard.roster.map((member, index) => {
        const isRunning = activeTick?.resident === member.id
        const isDone = !isRunning && spokenIds.has(member.id)
        return {
          stepId: `mission-step-${index + 1}`,
          title: member.stance === 'standby' ? `${member.name} (handoff)` : member.name,
          assigneeKind: 'agent',
          assigneeId: member.id,
          assigneeName: member.name,
          objective: isRunning ? activeTick.microDirective : (member.clause ?? blackboard.userGoal.slice(0, 120)),
          status: isRunning ? 'running' : isDone ? 'done' : 'todo',
          dependsOn: [],
        }
      })
      const artifactBadge = blackboard.verifiedArtifacts.length > 0
        ? ` · ${blackboard.verifiedArtifacts.length} Space doc`
        : ''
      return {
        waveId: blackboard.missionId,
        mode: 'parallel-split',
        summary: `${blackboard.userGoal.slice(0, 80)}${artifactBadge}`,
        status: 'running',
        steps,
        updatedAt: blackboard.updatedAt,
      }
    },

    floorQueue(channelId: string): GroupFloorQueue | undefined {
      const state = channels.get(channelId)
      if (state === undefined || state.blackboard.status !== 'running' || state.activeTick === undefined) {
        return undefined
      }
      const { blackboard, activeTick } = state
      const spokenIds = new Set(blackboard.findings.map(item => item.agentId))
      const waiting = blackboard.roster
        .filter(member => member.id !== activeTick.resident && !spokenIds.has(member.id))
        .map(member => member.id)
      return {
        speaking: activeTick.resident,
        position: Math.max(1, blackboard.findings.length + 1),
        total: Math.max(blackboard.roster.length, blackboard.findings.length + 1 + waiting.length),
        waiting,
      }
    },

    blackboard(channelId: string): MissionBlackboard | undefined {
      return channels.get(channelId)?.blackboard
    },

    dispose(): void {
      disposed = true
      stopProgressListener()
      for (const state of channels.values()) clearTimer(state)
      channels.clear()
    },
  }
}
