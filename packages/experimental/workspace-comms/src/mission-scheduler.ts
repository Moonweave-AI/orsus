/**
 * Cybernetic Blackboard Multi-Agent Scheduler & Ground-Truth Delta Verifier.
 * Replaces brittle intent regexes and fixed multi-slice templates with a single
 * feedback-driven control loop:
 * - Tracks verified upstream findings, claimed URLs, and real Space artifacts (`pageId`).
 * - Dispatches one agent per tick with clean `<blackboard_state>` + `<atomic_execution_directive>`.
 * - Keeps standby / handoff-waiting roles silent until upstream deliverables are verified.
 * - Buffers substantive replies and rejects unfilled placeholders (`[待填充]`), zero-tool
 *   meta-pledges, and hallucinated Space writes via in-place self-healing retries (max 2).
 * @module @moonweaveai/orsus-experimental-workspace-comms/mission-scheduler
 */

import { randomUUID } from 'node:crypto'
import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/orsus-agent'
import { z } from 'zod'
import { deliverToAgent } from '@moonweaveai/orsus-experimental-agent-bus'
import type { InboxChange, MemberRef } from '@moonweaveai/orsus-experimental-human-inbox'
import { ResidentId, TopicKey } from '@moonweaveai/orsus-experimental-resident/types'
import {
  ChannelId, SpaceChat, type ChatNotice,
  type ChatDelivery, type ChatFloorState, type ChatMessageId, type ChatMissionDirective, type ChatRef,
} from '@moonweaveai/orsus-experimental-space-chat'
import {
  EntityId,
  type ActionDefinition, type ActorRef, type CollabCoordinatorService, type CollabDispatchRequest,
  type CollabHumanDecision, type CollabHumanVerdict, type CollabWaveListener, type CollabWaveMode,
  type CollabWavePlan, type CollabWaveSnapshot, type CollabWaveStep, type ExecuteWorkNodeRequest,
  type ResumeHumanStepRequest, type WorkNodeStatus, type WorkspaceDomainService,
} from '@moonweaveai/orsus-experimental-workspace-domain'
import { createUserMessage } from '@moonweaveai/orsus-llm'
import type { Session } from '@moonweaveai/orsus-session'
import type { SessionEvent, SessionId } from '@moonweaveai/orsus-session/types'
import { canTransitionTaskState, FencingToken, type TaskState } from '@moonweaveai/orsus-storage-domain'
import { extractAssistantText } from './chat-reply-bridge.ts'
import { bumpPatch, nameOf, plain, refuse, spacesOf, type CommsContext } from './core.ts'
import { planDynamicWorkSlices } from './dynamic-planner.ts'
import { GROUP_KIND } from './groups.ts'
import { invokeCoordinatorJson, resolveCoordinatorModel } from './llm-json.ts'
import type { SwarmTimelineQuery, SwarmTimelineResult } from './swarm-history.ts'
import { findRosterNames, filterCuratedTurns, type RecentRoomTurn, type RoomAgentProfile } from './turn-router.ts'
import type { GroupActiveWave, GroupFloorQueue, GroupWaveStepView, RoundAgentState } from './types.ts'
import {
  COLLAB_INBOX_TRIGGER_PREFIX, MAX_FANOUT_AGENTS, MAX_STEP_SUMMARY_CHARS, MAX_STORED_WAVES,
  actorRawId, computeWaveStatus, isSettledStepStatus, isTerminalWaveStatus, planCollabWave,
  snapshotOf, stepPlanFields, toGroupActiveWave, toMemberRef, truncateText, validateWaveDag, waveRequestActivity,
  type InternalStepState, type InternalWaveRecord, type SessionStepBinding,
} from './wave-planner.ts'
import { cancelLiveTurn, createTurnWatch, type TurnWatch } from './turn-watch.ts'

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
  /** When the reported turn began; absent when the agent never ran. */
  readonly startedAt?: number | undefined
  /** When the reported turn ended. */
  readonly endedAt?: number | undefined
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
  /** When the mission began. */
  readonly startedAt?: number | undefined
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

/** Extended dispatch options used by internal message routing to link a stored chat message. */
export interface CollabDispatchOptions {
  /** Stored chat message id whose `runs` array records each delivered step. */
  readonly sourceMessageId?: ChatMessageId | undefined
}

/** One work run that ended, as {@link CollabCoordinatorHandle.endRunWaves} reads it. */
export interface EndedWorkRun {
  readonly spaceId: string
  /** Task the run worked on, or the run's own id. */
  readonly sourceId: string
  /** Session the run worked in, or `sourceId` without one. */
  readonly threadId: string
  readonly status: 'done' | 'stopped'
  readonly startedAt: number
  /** Absent when the end was not recorded. */
  readonly endedAt?: number | undefined
  readonly summary?: string | undefined
}

/** Live collaboration wave handle served by the unified coordinator returned by {@link createMissionScheduler}. */
export interface CollabCoordinatorHandle extends CollabCoordinatorService {
  /**
   * Plan and dispatch a collaboration wave with optional message-linkage metadata.
   * @param req - collaboration dispatch request.
   * @param options - optional stored message id linkage.
   * @returns wave snapshot after initial ready steps are dispatched.
   */
  dispatch(req: CollabDispatchRequest, options?: CollabDispatchOptions): Promise<CollabWaveSnapshot>
  /**
   * Read per-resident delivery outcomes produced by the initial dispatch of `waveId`.
   * @param waveId - wave identifier.
   * @returns recorded delivery outcomes, or an empty list when none exist.
   */
  deliveriesForWave(waveId: string): readonly ChatDelivery[]
  /**
   * Record an agent's public channel reply text as summary context for its running step in that channel.
   * @param channelId - channel where the agent posted.
   * @param residentId - resident id of the posting agent.
   * @param text - message content posted by the agent.
   */
  observeAgentMessage(channelId: string, residentId: string, text: string): void
  /**
   * Immediately stop any active non-terminal wave running on `threadId`.
   * @param threadId - channel or thread id.
   * @param reason - optional stop reason recorded on cancelled steps.
   * @returns true when an active wave was stopped.
   */
  abortThreadWave(threadId: string, reason?: string): boolean
  /**
   * End the waves a work run started, once the run itself has ended.
   * @param run - the ended run.
   */
  endRunWaves(run: EndedWorkRun): void
  /**
   * Stop the stored waves an earlier process left unfinished; nothing continues them.
   * A wave ends as its run did when `runs` names that run, and otherwise when it was last recorded.
   * @param spaceId - Space whose stored waves are read.
   * @param runs - ended work runs of the Space.
   */
  endInterruptedWaves(spaceId: string, runs: readonly EndedWorkRun[]): void
  /**
   * Query the durable Swarm timeline for one Space when `swarmHistory` is mounted.
   * @param query - time-window and pagination options.
   * @returns historical bounds, downsampled activity buckets, and paginated records, or undefined when unavailable.
   */
  querySwarmTimeline?(query: SwarmTimelineQuery): SwarmTimelineResult
  /** Remove every event subscription, workspace action, and tracked state. */
  dispose(): void
}

/** Live handle of the unified Cybernetic Blackboard & DAG Wave Coordinator. */
export interface MissionScheduler {
  /** Start a new mission on `request.channelId`, superseding any prior running mission or wave. */
  startMission(request: StartMissionRequest): Promise<readonly ChatDelivery[]>
  /** Whether replies from `resident` in `channelId` should be buffered until `turn/end` delta verification. */
  shouldBufferTurn(channelId: string, resident: string): boolean
  /** Record a verified Space/workspace tool side effect observed during a live session. */
  observeToolResult(sessionId: string, channelId: ChannelId, resident: ResidentId, toolName: string, data: unknown): void
  /** Verify a settled mission turn, rejecting stale fencing tokens without mutating blackboard state. */
  handleTurnSettled(
    sessionId: string,
    channelId: ChannelId,
    resident: ResidentId,
    bufferedText: string,
    metrics: TurnExecutionMetrics,
    fencingToken?: FencingToken,
  ): Promise<MissionTurnSettlement>
  /** Clear the active tick when the dispatched Resident turn ends with an error or interruption. */
  handleTurnFailed(
    sessionId: string,
    channelId: ChannelId,
    resident: ResidentId,
    detail: string,
    fencingToken?: FencingToken,
  ): void
  /** Advance the channel's mission after a published reply has committed to `spaceChat`. */
  advanceAfterPublish(channelId: ChannelId): Promise<void>
  /** Immediately halt any active mission and collaboration wave in `channelId`. */
  stopChannel(channelId: ChannelId): Promise<readonly string[]>
  /** Active wave view projected onto the `group` entity for live UI capsules. */
  activeWave(channelId: string): GroupActiveWave | undefined
  /** Active sequential floor view projected onto the `group` entity. */
  floorQueue(channelId: string): GroupFloorQueue | undefined
  /** Active blackboard for inspection/testing. */
  blackboard(channelId: string): MissionBlackboard | undefined
  /** Current monotonic fencing token issued for `channelId`, if any dispatch or stop occurred. */
  currentFencingToken(channelId: string): FencingToken | undefined
  /** Dispose timers, listeners, actions, and state. */
  dispose(): void
}

/** Combined single coordinator handle implementing both mission scheduling and DAG wave coordination. */
export type UnifiedMissionCoordinator = MissionScheduler & CollabCoordinatorHandle

const ACTIVE_COORDINATORS = new WeakMap<WorkspaceDomainService, UnifiedMissionCoordinator>()

/**
 * Look up the active unified coordinator attached to a workspace domain, if any.
 * @param workspace - workspace domain service.
 * @returns the mounted coordinator handle, or undefined when none is registered.
 */
export function lookupCollabCoordinator(workspace: WorkspaceDomainService): UnifiedMissionCoordinator | undefined {
  return ACTIVE_COORDINATORS.get(workspace)
}

const MAX_MISSION_TICKS = 8
const MAX_SELF_HEAL_RETRIES = 2
const SCHEDULER_LLM_TIMEOUT_MS = 12_000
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
  const hits = findRosterNames(text, roster, 1)
  const seen = new Set(hits.map(hit => hit.id))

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
  readonly fencingToken: FencingToken
  readonly startedAt: number
  sessionId?: string | undefined
  retries: number
  readonly turnArtifacts: VerifiedArtifact[]
  /** Ends the watch of this tick's turn. */
  unwatch?: (() => void) | undefined
  /** Set while the turn waits for a person. */
  waiting?: boolean | undefined
}

interface ChannelMissionState {
  epoch: number
  fencingToken: FencingToken
  abortController: AbortController
  blackboard: MissionBlackboard
  activeTick?: ActiveMissionTick | undefined
  beforeDeliver?: ((resident: ResidentId) => void) | undefined
}

interface LiveWaveRecord extends InternalWaveRecord {
  readonly fencingToken: FencingToken
  readonly abortController: AbortController
}

interface LiveSessionStepBinding extends SessionStepBinding {
  readonly fencingToken: FencingToken
}

const respondCollabStepInput = z.object({
  waveId: z.string().min(1),
  stepId: z.string().min(1),
  verdict: z.enum(['confirm', 'revise', 'abort']),
  note: z.string().optional(),
})

function missionStatusToTaskState(status: MissionBlackboard['status']): TaskState {
  return status === 'running' ? 'running' : 'terminal'
}

function waveStatusToTaskState(status: WorkNodeStatus): TaskState {
  switch (status) {
    case 'todo':
      return 'queued'
    case 'running':
    case 'verifying':
      return 'running'
    case 'input-required':
      return 'waiting_input_or_approval'
    case 'done':
    case 'failed':
    case 'stopped':
      return 'terminal'
  }
}

function canTransitionWaveStatus(current: WorkNodeStatus, next: WorkNodeStatus): boolean {
  return canTransitionTaskState(waveStatusToTaskState(current), waveStatusToTaskState(next))
}

function countDistinctAgentSteps(steps: readonly CollabWaveStep[]): number {
  const seen = new Set<string>()
  for (const step of steps) {
    if (step.assignee.kind === 'agent') seen.add(step.assignee.resident)
  }
  return seen.size
}

function assertWithinFanoutCap(agentCount: number, label: string): void {
  if (agentCount > MAX_FANOUT_AGENTS) {
    throw new Error(`${label} fanout exceeds maximum of ${MAX_FANOUT_AGENTS} distinct agents (got ${agentCount}).`)
  }
}

/**
 * Create the unified Cybernetic Blackboard & DAG Wave Coordinator bound to `ctx` and `c`.
 * Enforces one active coordinator per workspace, per-channel mutual exclusion between
 * blackboard missions and DAG waves, monotonic fencing tokens, terminal-state immutability,
 * abort propagation, and fanout caps.
 * @param ctx - Host Cordis context.
 * @param c - communication context.
 * @param turnWatch - guard of live turns; omit for a coordinator that owns one.
 * @returns live {@link UnifiedMissionCoordinator} handle.
 */
export function createMissionScheduler(ctx: Context, c: CommsContext, turnWatch?: TurnWatch): UnifiedMissionCoordinator {
  const ownWatch = turnWatch === undefined
  const watch = turnWatch ?? createTurnWatch(ctx, c)
  /** Ends the watch of a running wave step, by wave and step. */
  const stepWatches = new Map<string, () => void>()
  const channels = new Map<string, ChannelMissionState>()
  const channelFencingTokens = new Map<string, number>()
  const channelAbortControllers = new Map<string, AbortController>()
  const waves = new Map<string, LiveWaveRecord>()
  const threadActiveWave = new Map<string, string>()
  const sessionBindings = new Map<string, LiveSessionStepBinding[]>()
  const listeners = new Set<CollabWaveListener>()
  let waveCounter = 0
  let disposed = false

  const nextFencingToken = (channelId: string): FencingToken => {
    const next = (channelFencingTokens.get(channelId) ?? 0) + 1
    channelFencingTokens.set(channelId, next)
    return FencingToken(next)
  }

  const abortChannelController = (channelId: string, reason: string): void => {
    const controller = channelAbortControllers.get(channelId)
    if (controller !== undefined && !controller.signal.aborted) {
      controller.abort(reason)
    }
  }

  const resetAbortController = (channelId: string, reason = 'Superseded.'): AbortController => {
    abortChannelController(channelId, reason)
    const controller = new AbortController()
    channelAbortControllers.set(channelId, controller)
    return controller
  }

  const transitionMissionStatus = (blackboard: MissionBlackboard, next: MissionBlackboard['status']): boolean => {
    if (blackboard.status === next) return true
    if (!canTransitionTaskState(missionStatusToTaskState(blackboard.status), missionStatusToTaskState(next))) {
      return false
    }
    blackboard.status = next
    return true
  }

  const releaseTick = (state: ChannelMissionState): void => {
    state.activeTick?.unwatch?.()
    if (state.activeTick !== undefined) state.activeTick.unwatch = undefined
  }

  const announceChannel = (channelId: ChannelId, spaceId: string): void => {
    if (disposed) return
    const patch = bumpPatch(c, GROUP_KIND, channelId)
    const sponsor = channels.get(channelId)?.blackboard.sponsorHuman
    const channel = sponsor === undefined ? undefined : c.chat.channel(channelId, sponsor)
    const spaces = channel === undefined ? [spaceId] : spacesOf(c, channel.members)
    for (const space of spaces) c.workspace.announce(space, [patch])
  }

  const isRunningState = (state: ChannelMissionState, expectedEpoch: number, expectedToken: FencingToken): boolean =>
    !disposed
    && state.epoch === expectedEpoch
    && state.fencingToken === expectedToken
    && !state.abortController.signal.aborted
    && state.blackboard.status === 'running'

  const watchTick = (
    channelId: ChannelId,
    state: ChannelMissionState,
    expectedEpoch: number,
    expectedToken: FencingToken,
    tick: ActiveMissionTick,
    sessionId: string,
  ): void => {
    releaseTick(state)
    tick.unwatch = watch.watch(channelId, tick.resident, sessionId, {
      waiting: (waiting) => {
        if (state.activeTick !== tick) return
        tick.waiting = waiting
        announceChannel(channelId, state.blackboard.spaceId)
      },
      silenced: () => {
        if (!isRunningState(state, expectedEpoch, expectedToken) || state.activeTick !== tick) return
        state.activeTick = undefined
        // The mission moves on, so the silent turn must not keep running beside the next one.
        cancelLiveTurn(ctx, sessionId)
        state.blackboard.findings.push({
          seq: state.blackboard.findings.length + 1,
          agentId: tick.resident,
          agentName: nameOf(c, tick.resident),
          summary: '(turn timed out)',
          toolCallsCount: 0,
          claimedUrls: [],
          artifactIds: [],
          startedAt: tick.startedAt,
          endedAt: c.now(),
        })
        announceChannel(channelId, state.blackboard.spaceId)
        void pumpNextTick(channelId, expectedEpoch, expectedToken)
      },
    })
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

  const buildDirective = (
    blackboard: MissionBlackboard,
    command: Extract<SchedulerCommand, { readonly op: 'dispatch' }>,
  ): ChatMissionDirective => {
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

  const canPumpTick = (state: ChannelMissionState, expectedEpoch: number, expectedToken: FencingToken): boolean =>
    isRunningState(state, expectedEpoch, expectedToken) && state.activeTick === undefined

  const pumpNextTick = async (
    channelId: ChannelId,
    expectedEpoch: number,
    expectedToken: FencingToken,
  ): Promise<ChatDelivery[]> => {
    const state = channels.get(channelId)
    if (state === undefined || !canPumpTick(state, expectedEpoch, expectedToken)) {
      return []
    }

    const deliveries: ChatDelivery[] = []
    while (canPumpTick(state, expectedEpoch, expectedToken)) {
      const command = await decideNextTick(ctx, c, state.blackboard)
      if (!isRunningState(state, expectedEpoch, expectedToken)) break

      if (command.op !== 'dispatch') {
        transitionMissionStatus(state.blackboard, 'completed')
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
        fencingToken: expectedToken,
        startedAt: c.now(),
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
            signal: state.abortController.signal,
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
        if (!isRunningState(state, expectedEpoch, expectedToken)) break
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
      if (!isRunningState(state, expectedEpoch, expectedToken)) {
        // A stop that arrived while the message was on its way in must reach the turn it started.
        if (delivery.status === 'delivered' && delivery.mode === 'activated' && state.abortController.signal.aborted) {
          cancelLiveTurn(ctx, delivery.sessionId)
        }
        break
      }

      if (delivery.status === 'delivered') {
        tick.sessionId = delivery.sessionId
        c.onDelivered?.(channelId, delivery.resident, delivery.sessionId)
        watchTick(channelId, state, expectedEpoch, expectedToken, tick, delivery.sessionId)
        announceChannel(channelId, state.blackboard.spaceId)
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

  const stopMissionInternal = (channelId: ChannelId, reason: string): string[] => {
    const state = channels.get(channelId)
    if (state === undefined) return []
    releaseTick(state)
    state.abortController.abort(reason)
    const stopped: string[] = []
    if (state.activeTick !== undefined) {
      stopped.push(state.activeTick.resident)
      const sessionId = state.activeTick.sessionId
      state.activeTick = undefined
      if (sessionId !== undefined) cancelLiveTurn(ctx, sessionId)
    }
    if (transitionMissionStatus(state.blackboard, 'stopped')) {
      state.epoch += 1
      state.fencingToken = nextFencingToken(channelId)
      state.blackboard.updatedAt = c.now()
      announceChannel(channelId, state.blackboard.spaceId)
    }
    return stopped
  }

  const stepKey = (waveId: string, stepId: string): string => JSON.stringify([waveId, stepId])
  const releaseStep = (waveId: string, stepId: string): void => {
    stepWatches.get(stepKey(waveId, stepId))?.()
    stepWatches.delete(stepKey(waveId, stepId))
  }

  /** Stop the waves of a thread. `cancelTurns` also stops the turns of their running steps. */
  const endThreadWaves = (threadId: string, reason: string, cancelTurns: boolean): boolean => {
    let stoppedAny = false
    const now = c.now()
    for (const wave of waves.values()) {
      if (wave.threadId !== threadId || isTerminalWaveStatus(wave.status)) continue
      if (!wave.abortController.signal.aborted) {
        wave.abortController.abort(reason)
      }
      const running: string[] = []
      for (const step of wave.steps) {
        releaseStep(wave.waveId, step.stepId)
        if (step.sessionId !== undefined) unbindSession(step.sessionId, wave.waveId, step.stepId)
        if (!isSettledStepStatus(step.status)) {
          if (step.status === 'running' && step.sessionId !== undefined) running.push(step.sessionId)
          step.status = 'stopped'
          step.endedAt = now
          step.resultSummary = reason
        }
      }
      if (cancelTurns) for (const sessionId of running) cancelLiveTurn(ctx, sessionId)
      if (canTransitionWaveStatus(wave.status, 'stopped')) {
        wave.status = 'stopped'
      }
      wave.updatedAt = now
      if (threadActiveWave.get(threadId) === wave.waveId) {
        threadActiveWave.delete(threadId)
      }
      nextFencingToken(threadId)
      emitWave(wave)
      stoppedAny = true
    }
    return stoppedAny
  }

  const abortThreadWave = (threadId: string, reason = 'Stopped by user.'): boolean =>
    endThreadWaves(threadId, reason, true)

  const startedByRun = (wave: LiveWaveRecord | CollabWaveSnapshot, run: EndedWorkRun): boolean =>
    wave.sourceKind === 'task' && wave.spaceId === run.spaceId && wave.sourceId === run.sourceId && wave.threadId === run.threadId
    && wave.createdAt >= run.startedAt && (run.endedAt === undefined || wave.createdAt <= run.endedAt)

  const endRunWaves = (run: EndedWorkRun): void => {
    for (const wave of waves.values()) {
      if (isTerminalWaveStatus(wave.status) || !startedByRun(wave, run)) continue
      for (const step of wave.steps) {
        releaseStep(wave.waveId, step.stepId)
        if (step.sessionId !== undefined) unbindSession(step.sessionId, wave.waveId, step.stepId)
        if (isSettledStepStatus(step.status)) continue
        step.status = step.status === 'running' ? run.status : 'stopped'
        step.endedAt = run.endedAt ?? c.now()
        if (run.summary !== undefined) step.resultSummary = truncateText(run.summary, MAX_STEP_SUMMARY_CHARS)
      }
      emitWave(wave)
    }
  }

  const endInterruptedWaves = (spaceId: string, runs: readonly EndedWorkRun[]): void => {
    for (const stored of c.swarmHistory?.listCollabWaves(spaceId) ?? []) {
      if (waves.has(stored.waveId) || isTerminalWaveStatus(stored.status)) continue
      const run = runs.filter(candidate => startedByRun(stored, candidate)).toSorted((a, b) => b.startedAt - a.startedAt)[0]
      const endedAt = run?.endedAt ?? stored.updatedAt
      c.swarmHistory?.recordCollabWave({
        ...stored,
        status: run?.status ?? 'stopped',
        updatedAt: Math.max(endedAt, stored.updatedAt),
        steps: stored.steps.map(step => isSettledStepStatus(step.status)
          ? step
          : { ...step, status: step.status === 'running' ? run?.status ?? 'stopped' : 'stopped', endedAt }),
      })
    }
  }

  const resolveActorName = (actor: ActorRef): string => nameOf(c, actorRawId(actor))

  const roleHintOf = (residentId: string): string | undefined => {
    const view = c.residents.get(ResidentId(residentId))
    if (view === undefined) return undefined
    const parts = [
      view.charter.role?.title ?? '',
      view.charter.purpose,
      ...view.charter.accountabilities,
      ...view.charter.domains.map(domain => typeof domain === 'string' ? domain : domain.id),
    ].filter(part => part.trim() !== '')
    return parts.length === 0 ? undefined : parts.join(' ')
  }

  const emitWave = (wave: LiveWaveRecord): CollabWaveSnapshot => {
    if (!isTerminalWaveStatus(wave.status)) {
      const nextStatus = computeWaveStatus(wave.steps)
      if (wave.status === nextStatus || canTransitionWaveStatus(wave.status, nextStatus)) {
        wave.status = nextStatus
      }
    }
    wave.updatedAt = c.now()
    if (isTerminalWaveStatus(wave.status) && threadActiveWave.get(wave.threadId) === wave.waveId) {
      threadActiveWave.delete(wave.threadId)
    }
    const snap = snapshotOf(wave)
    c.swarmHistory?.recordCollabWave(snap)
    for (const listener of listeners) {
      try {
        listener(snap)
      } catch (error: unknown) {
        ctx.logger.warn(`workspace-comms: collab wave listener failed: ${String(error)}`)
      }
    }
    return snap
  }

  const storeWave = (record: LiveWaveRecord): void => {
    waves.set(record.waveId, record)
    if (!isTerminalWaveStatus(record.status)) {
      threadActiveWave.set(record.threadId, record.waveId)
    }
    // Never delete completed waves from durable history; only bound the live in-memory map
    // once durable `swarmHistory` owns historical retention.
    if (c.swarmHistory !== undefined && waves.size > MAX_STORED_WAVES) {
      for (const [candidateId, candidate] of waves.entries()) {
        if (candidateId === record.waveId) continue
        if (isTerminalWaveStatus(candidate.status)) {
          waves.delete(candidateId)
          if (waves.size <= MAX_STORED_WAVES) break
        }
      }
    }
  }

  const humanNamesForChannel = (channelId: ChannelId, viewer: MemberRef): Record<string, string> => {
    const channel = c.chat.channel(channelId, viewer)
    if (channel === undefined) return {}
    const map: Record<string, string> = {}
    for (const member of channel.members) {
      if (member.kind !== 'human') continue
      const displayName = c.registry.getPrincipal(member.principal)?.displayName.trim()
      map[member.principal] = displayName && displayName !== '' ? displayName : member.principal
    }
    return map
  }

  const waveLedgerOf = (wave: LiveWaveRecord) => wave.steps.map(step => ({
    assigneeName: step.assigneeName ?? resolveActorName(step.assignee),
    slice: step.objective,
    status: step.status,
  }))

  const bindSession = (sessionId: string, binding: LiveSessionStepBinding): void => {
    const list = sessionBindings.get(sessionId) ?? []
    if (!list.some(item => item.waveId === binding.waveId && item.stepId === binding.stepId)) {
      list.push(binding)
      sessionBindings.set(sessionId, list)
    }
  }

  const unbindSession = (sessionId: string, waveId: string, stepId: string): void => {
    const list = sessionBindings.get(sessionId)
    if (list === undefined) return
    const next = list.filter(item => !(item.waveId === waveId && item.stepId === stepId))
    if (next.length === 0) sessionBindings.delete(sessionId)
    else sessionBindings.set(sessionId, next)
  }

  const buildUpstreamContext = (wave: LiveWaveRecord, step: InternalStepState): string => {
    if (step.dependsOn.length === 0) return step.objective
    const notes: string[] = []
    for (const depId of step.dependsOn) {
      const dep = wave.steps.find(candidate => candidate.stepId === depId)
      if (dep === undefined) continue
      const who = dep.assigneeName ?? resolveActorName(dep.assignee)
      if (dep.assignee.kind === 'human' && dep.humanDecision !== undefined) {
        const note = dep.humanDecision.note ?? dep.humanDecision.verdict
        const line = `[Human Confirmation from ${who}]: (${dep.humanDecision.verdict}) ${note}`
        if (!step.objective.includes(line)) notes.push(line)
      } else if (dep.status === 'failed' || dep.status === 'stopped') {
        const detail = dep.resultSummary?.trim() || dep.status
        notes.push(`[Failed by ${who}]: ${detail}`)
      } else if (dep.resultSummary !== undefined && dep.resultSummary.trim() !== '') {
        notes.push(`[Completed by ${who}]: ${dep.resultSummary}`)
      }
    }
    return notes.length === 0 ? step.objective : `${step.objective}\n\n${notes.join('\n')}`
  }

  const activateHumanGate = async (wave: LiveWaveRecord, step: InternalStepState): Promise<void> => {
    if (step.assignee.kind !== 'human') return
    step.status = 'input-required'
    step.startedAt = c.now()
    emitWave(wave)

    const humanName = step.assigneeName ?? resolveActorName(step.assignee)
    const upstreamSummaries = step.dependsOn
      .map(depId => wave.steps.find(candidate => candidate.stepId === depId))
      .filter((dep): dep is InternalStepState => dep !== undefined)
      .flatMap<NonNullable<ChatNotice['slices']>[number]>((dep) => {
        const who = dep.assigneeName ?? resolveActorName(dep.assignee)
        if (dep.status === 'failed' || dep.status === 'stopped') {
          return [{ who, summary: dep.resultSummary?.trim() ?? '', state: dep.status }]
        }
        const summary = dep.resultSummary
        return summary === undefined || summary.trim() === '' ? [] : [{ who, summary }]
      })

    const promptBody = [
      `@${humanName} ${step.humanPrompt ?? step.objective}`,
      ...(upstreamSummaries.length === 0 ? [] : ['', 'Completed slices:', ...upstreamSummaries.map(slice => 'state' in slice
        ? `- ${slice.who} (${slice.state}): ${slice.summary || slice.state}`
        : `- ${slice.who}: ${slice.summary}`)]),
    ].join('\n')

    const activity = waveRequestActivity(step.title, step.humanPrompt ?? step.objective, humanName, upstreamSummaries)

    const posterRef: MemberRef = wave.coordinatorAgentId !== ''
      ? { kind: 'agent', resident: ResidentId(wave.coordinatorAgentId) }
      : toMemberRef(wave.author)

    // Post interactive elicitation notice into the channel when the thread maps to a space-chat channel.
    const channelId = ChannelId(wave.threadId)
    const channel = c.chat.channel(channelId, posterRef) ?? c.chat.channel(channelId, toMemberRef(wave.author))
    if (channel !== undefined) {
      const effectivePoster = channel.members.some(member =>
        (posterRef.kind === 'agent' && member.kind === 'agent' && member.resident === posterRef.resident)
        || (posterRef.kind === 'human' && member.kind === 'human' && member.principal === posterRef.principal))
        ? posterRef
        : toMemberRef(wave.author)
      const elicitationRef = { kind: 'signal' as const, id: `elicitation:${wave.waveId}:${step.stepId}` }
      try {
        if (c.chat instanceof SpaceChat) {
          await c.chat.postMessage(effectivePoster, {
            channelId,
            content: promptBody,
            refs: [elicitationRef],
            ...(activity === undefined ? {} : { notice: activity }),
            deliver: false,
          })
        } else {
          await c.chat.postMessage(effectivePoster, {
            channelId,
            content: promptBody,
            refs: [elicitationRef],
            ...(activity === undefined ? {} : { notice: activity }),
          })
        }
        const patch = bumpPatch(c, GROUP_KIND, wave.threadId)
        for (const space of spacesOf(c, channel.members)) {
          c.workspace.announce(space, [patch])
        }
      } catch (error: unknown) {
        ctx.logger.warn(`workspace-comms: failed to post collab elicitation for ${wave.waveId}/${step.stepId}: ${String(error)}`)
      }
    }

    // Post an open Human Inbox approval item linked by basis.trigger.
    try {
      const item = await c.inbox.post({
        kind: 'approval',
        to: [step.assignee.principal],
        from: posterRef,
        title: step.title,
        body: promptBody,
        ...(activity === undefined ? {} : { activity }),
        section: 'collab-wave',
        basis: { trigger: `${COLLAB_INBOX_TRIGGER_PREFIX}${wave.waveId}:${step.stepId}` },
      })
      step.inboxItemId = item.id
    } catch (error: unknown) {
      ctx.logger.warn(`workspace-comms: failed to post collab inbox item for ${wave.waveId}/${step.stepId}: ${String(error)}`)
    }
  }

  const executeAgentStep = async (
    wave: LiveWaveRecord,
    step: InternalStepState,
    ledger: readonly { readonly assigneeName: string; readonly slice: string; readonly status: string }[],
    isInitial: boolean,
  ): Promise<void> => {
    if (step.assignee.kind !== 'agent') return
    const resident = ResidentId(step.assignee.resident)
    const authorRef = toMemberRef(wave.author)
    if (disposed || wave.abortController.signal.aborted || isTerminalWaveStatus(wave.status)) {
      return
    }
    const channelId = ChannelId(wave.threadId)
    const channel = c.chat.channel(channelId, authorRef) ?? c.chat.channel(channelId, { kind: 'agent', resident })
    if (channel === undefined) {
      return
    }
    const content = buildUpstreamContext(wave, step)
    const humanNames = humanNamesForChannel(channelId, authorRef)
    const agentSteps = wave.steps.filter(item => item.assignee.kind === 'agent')
    const stepIndex = agentSteps.indexOf(step)
    const floorState: ChatFloorState | undefined = agentSteps.length >= 2 && stepIndex !== -1
      ? {
        turnPosition: stepIndex + 1,
        turnTotal: agentSteps.length,
        previousSpeakers: agentSteps
          .slice(0, stepIndex)
          .filter(item => item.status === 'done')
          .map(item => item.assigneeName ?? resolveActorName(item.assignee)),
        upcomingSpeakers: agentSteps
          .slice(stepIndex + 1)
          .filter(item => item.status === 'todo')
          .map(item => item.assigneeName ?? resolveActorName(item.assignee)),
        allowPass: false,
        isFinalTurn: stepIndex === agentSteps.length - 1,
      }
      : undefined
    /** Read again after the delivery, during which the wave may have been stopped. */
    const ended = (): boolean => disposed || wave.abortController.signal.aborted
    let delivery: ChatDelivery
    try {
      if (c.chat instanceof SpaceChat) {
        delivery = await c.chat.deliverStep({
          channelId,
          resident,
          author: authorRef,
          content,
          ...(wave.sourceMessageId === undefined ? {} : { messageId: wave.sourceMessageId }),
          assignedSlice: step.objective,
          waveLedger: ledger,
          humanNames,
          ...(floorState === undefined ? {} : { floorState }),
          signal: wave.abortController.signal,
        })
      } else {
        const posted = await c.chat.postMessage(authorRef, {
          channelId,
          content,
          route: [resident],
        })
        delivery = posted.deliveries.find(item => item.resident === resident)
          ?? { status: 'skipped', resident, reason: 'unavailable' }
      }
    } catch (error: unknown) {
      step.status = 'failed'
      step.endedAt = c.now()
      step.resultSummary = error instanceof Error ? error.message : String(error)
      emitWave(wave)
      return
    }

    if (isInitial) wave.initialDeliveries.push(delivery)
    if (ended()) {
      // The wave ended while the message was on its way in; a turn it started must not run.
      if (delivery.status === 'delivered' && delivery.mode === 'activated') cancelLiveTurn(ctx, delivery.sessionId)
      return
    }

    if (delivery.status === 'delivered') {
      step.sessionId = delivery.sessionId
      bindSession(delivery.sessionId, {
        waveId: wave.waveId,
        stepId: step.stepId,
        resident: step.assignee.resident,
        fencingToken: wave.fencingToken,
      })
      c.onDelivered?.(channelId, delivery.resident, delivery.sessionId)
      releaseStep(wave.waveId, step.stepId)
      stepWatches.set(stepKey(wave.waveId, step.stepId), watch.watch(channelId, resident, delivery.sessionId, {
        silenced: () => {
          cancelLiveTurn(ctx, delivery.sessionId)
          settleAgentStep(wave, step, 'failed', 'The turn stayed silent past the limit and was cancelled.')
        },
      }))
      emitWave(wave)
      return
    }
    if (delivery.status === 'failed') {
      step.status = 'failed'
      step.endedAt = c.now()
      step.resultSummary = delivery.message
      emitWave(wave)
      return
    }
    step.status = delivery.reason === 'unavailable' ? 'failed' : 'stopped'
    step.endedAt = c.now()
    step.resultSummary = delivery.detail ?? delivery.reason
    emitWave(wave)
  }

  const advanceWave = async (waveId: string, isInitial = false): Promise<CollabWaveSnapshot> => {
    const wave = waves.get(waveId)
    if (wave === undefined) {
      throw new Error(`Unknown collab wave "${waveId}".`)
    }
    if (disposed || wave.abortController.signal.aborted || isTerminalWaveStatus(wave.status)) {
      return snapshotOf(wave)
    }
    const stepById = new Map(wave.steps.map(step => [step.stepId, step] as const))
    // Cascade-settle unreachable downstream steps whose upstream dependencies all failed or stopped.
    let cascaded = true
    while (cascaded) {
      cascaded = false
      for (const step of wave.steps) {
        if (step.status !== 'todo' || step.dependsOn.length === 0) continue
        const depStatuses = step.dependsOn.map(depId => stepById.get(depId)?.status ?? 'stopped')
        if (!depStatuses.every(isSettledStepStatus)) continue
        if (depStatuses.some(status => status === 'done')) continue
        step.status = depStatuses.some(status => status === 'failed') ? 'failed' : 'stopped'
        step.endedAt = c.now()
        step.resultSummary = 'Skipped because all prerequisite steps failed or stopped.'
        cascaded = true
      }
    }

    const ready = wave.steps.filter((step) => {
      if (step.status !== 'todo') return false
      if (step.dependsOn.length === 0) return true
      const depStatuses = step.dependsOn.map(depId => stepById.get(depId)?.status ?? 'stopped')
      return depStatuses.every(isSettledStepStatus) && depStatuses.some(status => status === 'done')
    })

    if (ready.length === 0) {
      return emitWave(wave)
    }

    const readyHumans = ready.filter(step => step.assignee.kind === 'human')
    const readyAgents = ready.filter(step => step.assignee.kind === 'agent')

    // Mark ready agent steps running up front so the shared ledger shows every concurrent slice cleanly.
    const startedAt = c.now()
    for (const step of readyAgents) {
      step.status = 'running'
      step.startedAt = startedAt
    }
    const ledger = waveLedgerOf(wave)
    if (readyAgents.length > 0) {
      emitWave(wave)
    }

    await Promise.all([
      ...readyHumans.map(step => activateHumanGate(wave, step)),
      ...readyAgents.map(step => executeAgentStep(wave, step, ledger, isInitial)),
    ])

    return emitWave(wave)
  }

  const settleAgentStep = (
    wave: LiveWaveRecord,
    step: InternalStepState,
    status: 'done' | 'failed' | 'stopped',
    summary?: string,
  ): void => {
    if (step.status !== 'running' || isTerminalWaveStatus(wave.status)) return
    releaseStep(wave.waveId, step.stepId)
    const settledSessionId = step.sessionId
    if (settledSessionId !== undefined) unbindSession(settledSessionId, wave.waveId, step.stepId)
    step.status = status
    step.endedAt = c.now()
    if (summary !== undefined && summary.trim() !== '') {
      step.resultSummary = truncateText(summary, MAX_STEP_SUMMARY_CHARS)
    }
    emitWave(wave)
    const pendingReply = settledSessionId === undefined ? undefined : c.awaitPendingReply?.(settledSessionId)
    const runAdvance = (): void => {
      if (disposed || wave.abortController.signal.aborted || isTerminalWaveStatus(wave.status)) return
      void advanceWave(wave.waveId).catch((error: unknown) => {
        ctx.logger.warn(`workspace-comms: failed to advance collab wave ${wave.waveId}: ${String(error)}`)
      })
    }
    if (pendingReply !== undefined) {
      void pendingReply.finally(runAdvance)
    } else {
      runAdvance()
    }
  }

  const onWaveSessionEvent = (session: Session, event: SessionEvent): void => {
    if (disposed) return
    const binding = sessionBindings.get(session.id)?.[0]
    if (binding === undefined) return
    const wave = waves.get(binding.waveId)
    const step = wave?.steps.find(candidate => candidate.stepId === binding.stepId)
    if (
      wave === undefined
      || step === undefined
      || step.status !== 'running'
      || isTerminalWaveStatus(wave.status)
      || wave.abortController.signal.aborted
      || binding.fencingToken !== wave.fencingToken
    ) {
      unbindSession(session.id, binding.waveId, binding.stepId)
      return
    }
    const eventType: string = event.type
    if (eventType === 'assistant/message') {
      const data = event.data as { readonly message?: unknown } | undefined
      const text = extractAssistantText(data?.message)
      if (text !== '') {
        step.resultSummary = truncateText(text, MAX_STEP_SUMMARY_CHARS)
        emitWave(wave)
      }
      return
    }
    if (eventType === 'turn/end') {
      const data = event.data as { readonly reason?: { readonly kind?: string; readonly error?: unknown } } | undefined
      const kind = data?.reason?.kind
      if (kind === 'error') {
        const err = data?.reason?.error
        const detail = err instanceof Error ? err.message : typeof err === 'string' ? err : 'Turn ended with error'
        settleAgentStep(wave, step, 'failed', detail)
        return
      }
      if (kind === 'aborted' || kind === 'interrupted') {
        settleAgentStep(wave, step, 'stopped', `Turn ${kind}`)
        return
      }
      settleAgentStep(wave, step, 'done')
      return
    }
    if (eventType === 'turn/error') {
      const data = event.data as { readonly error?: unknown; readonly message?: unknown } | undefined
      const raw = data?.error ?? data?.message
      const detail = raw instanceof Error ? raw.message : typeof raw === 'string' ? raw : 'Turn error'
      settleAgentStep(wave, step, 'failed', detail)
    }
  }

  const resumeHumanStep = async (req: ResumeHumanStepRequest): Promise<CollabWaveSnapshot> => {
    const wave = waves.get(req.waveId)
    if (wave === undefined) refuse('collab.wave-not-found', { waveId: req.waveId })
    if (isTerminalWaveStatus(wave.status)) refuse('collab.step-not-waiting', { stepId: req.stepId, status: wave.status })
    const step = wave.steps.find(candidate => candidate.stepId === req.stepId)
    if (step === undefined) refuse('collab.step-not-found', { stepId: req.stepId })
    if (step.assignee.kind !== 'human') refuse('collab.step-not-human', { stepId: req.stepId })
    if (step.assignee.principal !== req.actor.id) refuse('collab.actor-mismatch', { stepId: req.stepId })
    if (step.status !== 'input-required') refuse('collab.step-not-waiting', { stepId: req.stepId, status: step.status })

    const now = c.now()
    const trimmedNote = req.note?.trim()
    const decision: CollabHumanDecision = {
      verdict: req.verdict,
      ...(trimmedNote === undefined || trimmedNote === '' ? {} : { note: trimmedNote }),
      by: req.actor.id,
      at: now,
    }
    step.humanDecision = decision
    step.endedAt = now

    if (step.inboxItemId !== undefined) {
      const item = c.inbox.get(step.inboxItemId)
      if (item !== undefined && item.state === 'open') {
        try {
          await c.inbox.decide(
            step.inboxItemId,
            req.verdict === 'abort' ? 'rejected' : 'approved',
            { kind: 'human', principal: req.actor.id },
            trimmedNote,
          )
        } catch (error: unknown) {
          // The inbox item may already be settled concurrently; step state stays authoritative.
          void error
        }
      }
    }

    if (req.verdict === 'abort') {
      step.status = 'stopped'
      step.resultSummary = trimmedNote && trimmedNote !== '' ? trimmedNote : 'Aborted by human'
      for (const remaining of wave.steps) {
        if (remaining.status === 'todo' || remaining.status === 'input-required') {
          remaining.status = 'stopped'
          remaining.endedAt = now
        }
      }
      return emitWave(wave)
    }

    step.status = 'done'
    step.resultSummary = trimmedNote && trimmedNote !== ''
      ? truncateText(trimmedNote, MAX_STEP_SUMMARY_CHARS)
      : req.verdict === 'confirm' ? 'Confirmed' : 'Revision requested'

    const humanName = step.assigneeName ?? resolveActorName(step.assignee)
    const noteBody = trimmedNote && trimmedNote !== ''
      ? trimmedNote
      : req.verdict === 'confirm' ? 'Confirmed to proceed.' : 'Please revise based on feedback.'
    const confirmationLine = `[Human Confirmation from ${humanName}]: (${req.verdict}) ${noteBody}`

    for (const downstream of wave.steps) {
      if (downstream.dependsOn.includes(step.stepId) && !downstream.objective.includes(confirmationLine)) {
        downstream.objective = `${downstream.objective}\n${confirmationLine}`
      }
    }

    emitWave(wave)
    return advanceWave(wave.waveId)
  }

  const onInboxChange = (change: InboxChange): void => {
    if (disposed || change.type !== 'decided') return
    const trigger = change.item.basis.trigger
    if (typeof trigger !== 'string' || !trigger.startsWith(COLLAB_INBOX_TRIGGER_PREFIX)) return
    const rest = trigger.slice(COLLAB_INBOX_TRIGGER_PREFIX.length)
    const sep = rest.indexOf(':')
    if (sep <= 0) return
    const waveId = rest.slice(0, sep)
    const stepId = rest.slice(sep + 1)
    const wave = waves.get(waveId)
    const step = wave?.steps.find(candidate => candidate.stepId === stepId)
    if (wave === undefined || step === undefined || step.status !== 'input-required' || step.assignee.kind !== 'human') return
    const decidedBy = change.item.decision?.by
    if (decidedBy?.kind !== 'human' || decidedBy.principal !== step.assignee.principal) return
    const verdict: CollabHumanVerdict = change.item.state === 'rejected' ? 'abort' : 'confirm'
    void resumeHumanStep({
      waveId,
      stepId,
      actor: { kind: 'human', id: decidedBy.principal, spaceId: wave.spaceId },
      verdict,
    }).catch((error: unknown) => {
      ctx.logger.warn(`workspace-comms: failed to resume collab step from inbox decision: ${String(error)}`)
    })
  }

  const planWave = (req: CollabDispatchRequest): CollabWavePlan => planCollabWave(req, {
    resolveName: resolveActorName,
    nextId: () => `${++waveCounter}-${randomUUID().slice(0, 6)}`,
    roleHint: roleHintOf,
  })

  const createWaveRecord = (
    plan: CollabWavePlan,
    meta: {
      readonly spaceId: string
      readonly threadId: string
      readonly sourceKind: CollabWaveSnapshot['sourceKind']
      readonly sourceId: string
      readonly sourceLabel: string
      readonly author: ActorRef
      readonly sourceMessageId?: ChatMessageId | undefined
    },
  ): LiveWaveRecord => {
    const now = c.now()
    const steps: InternalStepState[] = plan.steps.map(step => ({
      ...stepPlanFields(step),
      status: 'todo',
    }))
    const fencingToken = nextFencingToken(meta.threadId)
    const abortController = resetAbortController(meta.threadId)
    return {
      waveId: plan.waveId,
      spaceId: meta.spaceId,
      threadId: meta.threadId,
      sourceKind: meta.sourceKind,
      sourceId: meta.sourceId,
      sourceLabel: meta.sourceLabel,
      mode: plan.mode,
      coordinatorAgentId: plan.coordinatorAgentId,
      summary: plan.summary,
      synthesisMode: plan.synthesisMode,
      author: meta.author,
      ...(meta.sourceMessageId === undefined ? {} : { sourceMessageId: meta.sourceMessageId }),
      steps,
      initialDeliveries: [],
      status: steps.length === 0 ? 'done' : 'running',
      createdAt: now,
      updatedAt: now,
      fencingToken,
      abortController,
    }
  }

  const enrichPlanDynamically = async (plan: CollabWavePlan, req: CollabDispatchRequest): Promise<CollabWavePlan> => {
    if (plan.mode !== 'parallel-split') return plan
    if (ctx.get('llm') === undefined) return plan
    const synthStepId = plan.synthesisMode === 'coordinator-synthesis' ? plan.steps.at(-1)?.stepId : undefined
    const workerSteps = plan.steps.filter(step => step.assignee.kind === 'agent' && step.stepId !== synthStepId)
    if (workerSteps.length < 2) return plan
    const workerStepIds = new Set(workerSteps.map(step => step.stepId))

    const agents: RoomAgentProfile[] = workerSteps.map((step) => {
      const resident = (step.assignee as Extract<ActorRef, { kind: 'agent' }>).resident
      return {
        resident,
        name: step.assigneeName ?? resolveActorName(step.assignee),
        role: roleHintOf(resident),
      }
    })

    const authorRef = toMemberRef(req.author)
    const channelId = ChannelId(req.threadId)
    const channel = c.chat.channel(channelId, authorRef)
    const groupName = channel?.group?.name ?? req.sourceLabel ?? req.threadId
    const groupOutcome = channel?.group?.outcome ?? ''
    let recentContext: string | undefined
    if (channel !== undefined) {
      const recentRaw: RecentRoomTurn[] = c.chat.messages(channelId, authorRef)
        .filter(msg => msg.deleted === undefined && msg.content.trim() !== '')
        .slice(-8)
        .map(msg => ({
          authorKind: msg.author.kind,
          authorId: msg.author.kind === 'agent' ? msg.author.resident : msg.author.principal,
          authorName: msg.author.kind === 'agent' ? nameOf(c, msg.author.resident) : nameOf(c, msg.author.principal),
          text: msg.content,
        }))
      const curated = filterCuratedTurns(recentRaw).slice(-6)
      if (curated.length > 0) {
        recentContext = curated
          .map(turn => `[${turn.authorKind === 'agent' ? 'Agent' : 'Human'}: ${turn.authorName}] ${truncateText(turn.text, 220)}`)
          .join('\n')
      }
    }

    const dynamic = await planDynamicWorkSlices(ctx, c, {
      text: req.text,
      groupName,
      groupOutcome,
      agents,
      ...(recentContext === undefined ? {} : { recentContext }),
    })
    if (dynamic === undefined) return plan

    const byResident = new Map(dynamic.assignments.map(item => [item.resident, item] as const))
    const nextSteps: CollabWaveStep[] = plan.steps.map((step) => {
      if (step.stepId === synthStepId) {
        return {
          ...step,
          objective: `Synthesize the team's findings for: ${truncateText(dynamic.summary, 180)}. Integrate complementary evidence and source URLs from teammates, reconcile overlaps or gaps, and present one cohesive final answer in the user's language without mentioning internal workflow tags.`,
        }
      }
      if (!workerStepIds.has(step.stepId) || step.assignee.kind !== 'agent') return step
      const matched = byResident.get(step.assignee.resident)
      if (matched === undefined) return step
      const agentName = step.assigneeName ?? resolveActorName(step.assignee)
      return {
        ...step,
        title: truncateText(`${agentName}: ${matched.title}`, 64),
        objective: matched.objective,
      }
    })

    let synthesisMode = plan.synthesisMode
    if (dynamic.wantsSynthesis && plan.coordinatorAgentId !== '' && synthesisMode !== 'coordinator-synthesis') {
      const coordinatorRef: ActorRef = { kind: 'agent', resident: plan.coordinatorAgentId }
      const coordinatorName = resolveActorName(coordinatorRef)
      const lastWorker = workerSteps.at(-1)
      const tailDep = req.executionOrder === 'sequential' && lastWorker !== undefined
        ? [lastWorker.stepId]
        : workerSteps.map(step => step.stepId)
      nextSteps.push({
        stepId: `step-${nextSteps.length + 1}`,
        title: `Synthesize results (${coordinatorName})`,
        assignee: coordinatorRef,
        assigneeName: coordinatorName,
        objective: `Synthesize the team's findings for: ${truncateText(dynamic.summary, 180)}. Integrate complementary evidence and source URLs from teammates, reconcile overlaps or gaps, and present one cohesive final answer in the user's language without mentioning internal workflow tags.`,
        dependsOn: tailDep,
      })
      synthesisMode = 'coordinator-synthesis'
    }

    return {
      ...plan,
      summary: truncateText(dynamic.summary, 120),
      steps: validateWaveDag(nextSteps),
      synthesisMode,
    }
  }

  const dispatch = async (req: CollabDispatchRequest, options?: CollabDispatchOptions): Promise<CollabWaveSnapshot> => {
    const plan = await enrichPlanDynamically(planWave(req), req)
    assertWithinFanoutCap(countDistinctAgentSteps(plan.steps), 'collab wave')
    // Mutual exclusion per channel: starting a DAG wave halts any running mission or prior wave.
    stopMissionInternal(ChannelId(req.threadId), 'Superseded by collaboration wave.')
    endThreadWaves(req.threadId, 'Superseded by collaboration wave.', false)
    const record = createWaveRecord(plan, {
      spaceId: req.spaceId,
      threadId: req.threadId,
      sourceKind: req.threadKind,
      sourceId: req.parentWorkNodeId ?? req.threadId,
      sourceLabel: req.sourceLabel ?? req.threadId,
      author: req.author,
      ...(options?.sourceMessageId === undefined ? {} : { sourceMessageId: options.sourceMessageId }),
    })
    storeWave(record)
    emitWave(record)
    return advanceWave(record.waveId, true)
  }

  const executeWorkNode = async (req: ExecuteWorkNodeRequest): Promise<CollabWaveSnapshot> => {
    const threadId = req.threadId ?? req.sourceId
    let plan: CollabWavePlan
    if (req.steps !== undefined && req.steps.length > 0) {
      const ordered = validateWaveDag(req.steps)
      const hasHuman = ordered.some(step => step.assignee.kind === 'human')
      const agentSteps = ordered.filter(step => step.assignee.kind === 'agent')
      const mode: CollabWaveMode = hasHuman
        ? 'mixed-human-agent-dag'
        : agentSteps.length <= 1 ? 'direct-single' : 'parallel-split'
      const firstAgent = agentSteps[0]?.assignee
      const coordinatorAgentId = req.leadAgentId ?? (firstAgent?.kind === 'agent' ? firstAgent.resident : '')
      plan = {
        waveId: `wave-${++waveCounter}-${randomUUID().slice(0, 6)}`,
        mode,
        coordinatorAgentId,
        summary: truncateText(req.title || req.objective, 120),
        steps: ordered,
        synthesisMode: 'per-member',
      }
    } else {
      plan = planWave({
        spaceId: req.spaceId,
        threadId,
        threadKind: req.sourceKind,
        author: req.author,
        text: req.objective,
        mentionedActors: req.assignees,
        roomRoster: req.assignees,
        ...(req.leadAgentId === undefined ? {} : { leadAgentId: req.leadAgentId }),
        ...(req.workspaceDir === undefined ? {} : { workspaceDir: req.workspaceDir }),
        parentWorkNodeId: req.parentWorkNodeId ?? req.sourceId,
        sourceLabel: req.sourceLabel,
      })
    }
    assertWithinFanoutCap(countDistinctAgentSteps(plan.steps), 'work node wave')
    stopMissionInternal(ChannelId(threadId), 'Superseded by collaboration wave.')
    endThreadWaves(threadId, 'Superseded by collaboration wave.', false)
    const record = createWaveRecord(plan, {
      spaceId: req.spaceId,
      threadId,
      sourceKind: req.sourceKind,
      sourceId: req.sourceId,
      sourceLabel: req.sourceLabel,
      author: req.author,
    })
    storeWave(record)
    emitWave(record)
    return advanceWave(record.waveId, true)
  }


  const activeWaveForThread = (threadId: string): CollabWaveSnapshot | undefined => {
    const activeId = threadActiveWave.get(threadId)
    if (activeId !== undefined) {
      const wave = waves.get(activeId)
      if (wave !== undefined && !isTerminalWaveStatus(wave.status)) return snapshotOf(wave)
    }
    let latest: LiveWaveRecord | undefined
    for (const wave of waves.values()) {
      if (wave.threadId === threadId && !isTerminalWaveStatus(wave.status)) {
        if (latest === undefined || wave.updatedAt >= latest.updatedAt) latest = wave
      }
    }
    return latest === undefined ? undefined : snapshotOf(latest)
  }

  const stops: Array<() => void> = [
    ctx.on('session/event', (session: Session, event: SessionEvent) => {
      if (disposed) return
      onWaveSessionEvent(session, event)
    }),
    c.workspace.registerAction('respondCollabStep', {
      authority: 'routine',
      input: respondCollabStepInput,
      plan(input, actor) {
        if (actor.kind !== 'human') refuse('collab.human-required')
        const wave = waves.get(input.waveId)
        if (wave === undefined) refuse('collab.wave-not-found', { waveId: input.waveId })
        const step = wave.steps.find(candidate => candidate.stepId === input.stepId)
        if (step === undefined) refuse('collab.step-not-found', { stepId: input.stepId })
        if (step.assignee.kind !== 'human' || step.assignee.principal !== actor.id) {
          refuse('collab.actor-mismatch', { stepId: input.stepId })
        }
        if (step.status !== 'input-required') {
          refuse('collab.step-not-waiting', { stepId: input.stepId, status: step.status })
        }
        const humanActor = { kind: 'human' as const, id: actor.id, spaceId: actor.spaceId }
        return {
          target: { kind: GROUP_KIND, id: EntityId(wave.threadId), label: step.title },
          text: { key: 'collab.step.responded', params: { verdict: input.verdict } },
          async apply() {
            const snapshot = await resumeHumanStep({
              waveId: input.waveId,
              stepId: input.stepId,
              actor: humanActor,
              verdict: input.verdict,
              ...(input.note === undefined ? {} : { note: input.note }),
            })
            return {
              value: plain(snapshot),
              patches: [bumpPatch(c, GROUP_KIND, wave.threadId)],
            }
          },
        }
      },
    } satisfies ActionDefinition<z.infer<typeof respondCollabStepInput>>),
  ]

  const inbox = ctx.get('humanInbox') ?? c.inbox
  stops.push(inbox.onChange(onInboxChange))

  const { swarmHistory } = c
  const handle: UnifiedMissionCoordinator = {
    async startMission(request: StartMissionRequest): Promise<readonly ChatDelivery[]> {
      if (disposed) return []
      const { members, leadAgentId } = parseMissionRoster(
        request.userGoal,
        request.roster,
        request.explicitTargets,
        request.defaultLeadId,
      )
      assertWithinFanoutCap(members.length, 'mission')
      // Mutual exclusion per channel: starting a mission halts any active DAG wave or prior mission.
      endThreadWaves(request.channelId, 'Superseded by mission.', false)
      stopMissionInternal(request.channelId, 'Superseded by mission.')
      const previous = channels.get(request.channelId)
      const nextEpoch = (previous?.epoch ?? 0) + 1
      const fencingToken = nextFencingToken(request.channelId)
      const abortController = resetAbortController(request.channelId)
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
        startedAt: c.now(),
        updatedAt: c.now(),
      }
      const state: ChannelMissionState = {
        epoch: nextEpoch,
        fencingToken,
        abortController,
        blackboard,
        ...(request.beforeDeliver === undefined ? {} : { beforeDeliver: request.beforeDeliver }),
      }
      channels.set(request.channelId, state)
      announceChannel(request.channelId, request.spaceId)
      return await pumpNextTick(request.channelId, nextEpoch, fencingToken)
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
      fencingToken?: FencingToken,
    ): Promise<MissionTurnSettlement> {
      const state = channels.get(channelId)
      if (fencingToken !== undefined && (state === undefined || state.fencingToken !== fencingToken)) {
        return { action: 'drop' }
      }
      if (state === undefined || state.blackboard.status !== 'running' || state.abortController.signal.aborted) {
        return { action: 'publish', text: bufferedText, refs: [] }
      }
      const tick = state.activeTick
      if (tick === undefined || tick.resident !== resident) {
        return { action: 'publish', text: bufferedText, refs: [] }
      }
      if (tick.fencingToken !== state.fencingToken || (fencingToken !== undefined && tick.fencingToken !== fencingToken)) {
        return { action: 'drop' }
      }
      if (tick.sessionId !== undefined && tick.sessionId !== sessionId) {
        return { action: 'publish', text: bufferedText, refs: [] }
      }
      const expectedEpoch = state.epoch
      const expectedToken = state.fencingToken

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
          if (!isRunningState(state, expectedEpoch, expectedToken) || state.activeTick !== tick) {
            return { action: 'drop' }
          }
          if (liveAgent !== undefined) {
            for (let wait = 0; wait < 10 && liveAgent.status === 'running'; wait += 1) {
              await new Promise<void>(resolve => setTimeout(resolve, 15))
              if (!isRunningState(state, expectedEpoch, expectedToken) || state.activeTick !== tick) {
                return { action: 'drop' }
              }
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

      if (!isRunningState(state, expectedEpoch, expectedToken) || state.activeTick !== tick) {
        return { action: 'drop' }
      }
      releaseTick(state)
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
          startedAt: tick.startedAt,
          endedAt: c.now(),
        })
        state.blackboard.updatedAt = c.now()
        announceChannel(channelId, state.blackboard.spaceId)
        void pumpNextTick(channelId, expectedEpoch, expectedToken)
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
        startedAt: tick.startedAt,
        endedAt: c.now(),
      })
      state.blackboard.updatedAt = c.now()
      announceChannel(channelId, state.blackboard.spaceId)

      if (cleanText === '' && pageRefs.length === 0) {
        void pumpNextTick(channelId, expectedEpoch, expectedToken)
        return { action: 'drop' }
      }
      return { action: 'publish', text: cleanText, refs: pageRefs }
    },

    handleTurnFailed(
      sessionId: string,
      channelId: ChannelId,
      resident: ResidentId,
      detail: string,
      fencingToken?: FencingToken,
    ): void {
      const state = channels.get(channelId)
      if (fencingToken !== undefined && (state === undefined || state.fencingToken !== fencingToken)) return
      if (state === undefined || state.blackboard.status !== 'running' || state.abortController.signal.aborted) return
      const tick = state.activeTick
      if (tick === undefined || tick.resident !== resident) return
      if (tick.fencingToken !== state.fencingToken || (fencingToken !== undefined && tick.fencingToken !== fencingToken)) return
      if (tick.sessionId !== undefined && tick.sessionId !== sessionId) return
      releaseTick(state)
      state.activeTick = undefined
      state.blackboard.findings.push({
        seq: state.blackboard.findings.length + 1,
        agentId: resident,
        agentName: nameOf(c, resident),
        summary: `(failed: ${detail.slice(0, 120)})`,
        toolCallsCount: 0,
        claimedUrls: [],
        artifactIds: [],
        startedAt: tick.startedAt,
        endedAt: c.now(),
      })
      state.blackboard.updatedAt = c.now()
      announceChannel(channelId, state.blackboard.spaceId)
    },

    async advanceAfterPublish(channelId: ChannelId): Promise<void> {
      const state = channels.get(channelId)
      if (disposed || state === undefined || state.blackboard.status !== 'running' || state.activeTick !== undefined) {
        return
      }
      await pumpNextTick(channelId, state.epoch, state.fencingToken)
    },

    stopChannel(channelId: ChannelId): Promise<readonly string[]> {
      const stoppedMission = stopMissionInternal(channelId, 'Stopped by user.')
      abortThreadWave(channelId, 'Stopped by user.')
      abortChannelController(channelId, 'Stopped by user.')
      return Promise.resolve(stoppedMission)
    },

    activeWave(channelId: string): GroupActiveWave | undefined {
      const state = channels.get(channelId)
      if (state !== undefined && state.blackboard.status === 'running') {
        const { blackboard, activeTick } = state
        const spokenIds = new Set(blackboard.findings.map(item => item.agentId))
        const steps: GroupWaveStepView[] = blackboard.roster.map((member, index) => {
          const isRunning = activeTick?.resident === member.id
          const isDone = !isRunning && spokenIds.has(member.id)
          const turn = blackboard.findings.findLast(item => item.agentId === member.id && item.startedAt !== undefined)
          const startedAt = isRunning ? activeTick.startedAt : turn?.startedAt
          const endedAt = isRunning ? undefined : turn?.endedAt
          return {
            stepId: `mission-step-${index + 1}`,
            title: member.stance === 'standby' ? `${member.name} (handoff)` : member.name,
            assigneeKind: 'agent',
            assigneeId: member.id,
            assigneeName: member.name,
            objective: isRunning ? activeTick.microDirective : (member.clause ?? blackboard.userGoal.slice(0, 120)),
            status: isRunning ? 'running' : isDone ? 'done' : 'todo',
            dependsOn: [],
            ...(startedAt === undefined ? {} : { startedAt }),
            ...(endedAt === undefined ? {} : { endedAt }),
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
          ...(blackboard.startedAt === undefined ? {} : { startedAt: blackboard.startedAt }),
          updatedAt: blackboard.updatedAt,
        }
      }
      const wave = activeWaveForThread(channelId)
      return wave === undefined ? undefined : toGroupActiveWave(wave)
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
      const agents = blackboard.roster.map((member): RoundAgentState => {
        if (member.id === activeTick.resident) {
          return {
            resident: member.id,
            phase: activeTick.sessionId === undefined ? 'starting' : activeTick.waiting === true ? 'waiting-approval' : 'running',
            since: activeTick.startedAt,
            ...(activeTick.sessionId === undefined ? {} : { sessionId: activeTick.sessionId }),
          }
        }
        const spoken = blackboard.findings.findLast(item => item.agentId === member.id)
        return {
          resident: member.id,
          phase: spoken === undefined ? 'queued' : 'done',
          since: spoken?.endedAt ?? blackboard.startedAt ?? blackboard.updatedAt,
        }
      })
      return {
        speaking: activeTick.resident,
        position: Math.max(1, blackboard.findings.length + 1),
        total: Math.max(blackboard.roster.length, blackboard.findings.length + 1 + waiting.length),
        waiting,
        agents,
        round: blackboard.missionId,
      }
    },

    blackboard(channelId: string): MissionBlackboard | undefined {
      return channels.get(channelId)?.blackboard
    },

    currentFencingToken(channelId: string): FencingToken | undefined {
      const raw = channelFencingTokens.get(channelId)
      return raw === undefined ? undefined : FencingToken(raw)
    },

    planWave,
    dispatch,
    resumeHumanStep,
    executeWorkNode,
    activeWaveForThread,
    listWaves(spaceId?: string): readonly CollabWaveSnapshot[] {
      const merged = new Map<string, CollabWaveSnapshot>()
      if (c.swarmHistory !== undefined) {
        for (const persisted of c.swarmHistory.listCollabWaves(spaceId)) {
          merged.set(persisted.waveId, persisted)
        }
      }
      for (const wave of waves.values()) {
        if (spaceId === undefined || wave.spaceId === spaceId) {
          merged.set(wave.waveId, snapshotOf(wave))
        }
      }
      return [...merged.values()]
        .sort((left, right) => right.createdAt - left.createdAt || right.updatedAt - left.updatedAt)
    },
    ...(swarmHistory === undefined
      ? {}
      : {
        querySwarmTimeline(query: SwarmTimelineQuery): SwarmTimelineResult {
          return swarmHistory.querySwarmTimeline(query)
        },
      }),
    onWaveChange(listener: CollabWaveListener): () => void {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    deliveriesForWave(waveId: string): readonly ChatDelivery[] {
      return waves.get(waveId)?.initialDeliveries ?? []
    },
    observeAgentMessage(channelId: string, residentId: string, text: string): void {
      if (disposed || text.trim() === '') return
      for (const wave of waves.values()) {
        if (wave.threadId !== channelId || isTerminalWaveStatus(wave.status) || wave.abortController.signal.aborted) continue
        const running = wave.steps.find(step =>
          step.status === 'running' && step.assignee.kind === 'agent' && step.assignee.resident === residentId)
        if (running !== undefined) {
          running.resultSummary = truncateText(text, MAX_STEP_SUMMARY_CHARS)
          emitWave(wave)
        }
      }
    },
    abortThreadWave,
    endRunWaves,
    endInterruptedWaves,

    dispose(): void {
      disposed = true
      if (ACTIVE_COORDINATORS.get(c.workspace) === handle) {
        ACTIVE_COORDINATORS.delete(c.workspace)
      }
      for (const stop of stops) stop()
      for (const release of stepWatches.values()) release()
      stepWatches.clear()
      if (ownWatch) watch.dispose()
      for (const state of channels.values()) {
        releaseTick(state)
        state.abortController.abort('Coordinator disposed.')
      }
      for (const controller of channelAbortControllers.values()) {
        if (!controller.signal.aborted) controller.abort('Coordinator disposed.')
      }
      channels.clear()
      channelAbortControllers.clear()
      channelFencingTokens.clear()
      listeners.clear()
      sessionBindings.clear()
      threadActiveWave.clear()
      waves.clear()
    },
  }

  ACTIVE_COORDINATORS.set(c.workspace, handle)
  return handle
}
