/**
 * Unified mixed human-agent collaboration wave coordinator and deterministic DAG wave planner.
 * Plans single-agent fast paths, mutually exclusive multi-agent splits, and human-in-the-loop
 * elicitation gates, dispatches ready steps concurrently, tracks session settlements, and exposes
 * the `respondCollabStep` workspace action.
 * @module @moonweaveai/orsus-experimental-workspace-comms/collab-coordinator
 */

import { randomUUID } from 'node:crypto'
import type { Context } from '@moonweaveai/cordis'
import { z } from 'zod'
import type { InboxChange, InboxItemId, MemberRef } from '@moonweaveai/orsus-experimental-human-inbox'
import { ResidentId } from '@moonweaveai/orsus-experimental-resident/types'
import {
  ChannelId, SpaceChat,
  type ChatDelivery, type ChatFloorState, type ChatMessageId,
} from '@moonweaveai/orsus-experimental-space-chat'
import type { Session } from '@moonweaveai/orsus-session'
import type { SessionEvent } from '@moonweaveai/orsus-session/types'
import {
  EntityId,
  type ActionDefinition, type ActorRef, type CollabCoordinatorService, type CollabDispatchRequest,
  type CollabHumanDecision, type CollabHumanVerdict, type CollabSynthesisMode, type CollabWaveListener,
  type CollabWaveMode, type CollabWavePlan, type CollabWaveSnapshot, type CollabWaveStep,
  type CollabWaveStepState, type ExecuteWorkNodeRequest, type ResumeHumanStepRequest,
  type WorkNodeStatus, type WorkspaceDomainService,
} from '@moonweaveai/orsus-experimental-workspace-domain'
import { extractAssistantText } from './chat-reply-bridge.ts'
import { bumpPatch, nameOf, plain, refuse, spacesOf, type CommsContext } from './core.ts'
import { planDynamicWorkSlices } from './dynamic-planner.ts'
import { GROUP_KIND } from './groups.ts'
import type { SwarmTimelineQuery, SwarmTimelineResult } from './swarm-history.ts'
import { filterCuratedTurns, type RecentRoomTurn, type RoomAgentProfile } from './turn-router.ts'

const MAX_STEP_SUMMARY_CHARS = 1800
const MAX_STORED_WAVES = 200
const COLLAB_INBOX_TRIGGER_PREFIX = 'collab-wave:'

const HUMAN_GATE_KEYWORD = /(?:确认|审批|审核|拍板|签字|决定|批准|把关|过目|confirm|approve|review|sign\s*off|decide|verify|feedback|check\s*in)/iu
const UPFRONT_GATE_PATTERN = new RegExp(
  '(?:先(?:请|让|由|经)|首先(?:请|让|由)|开始前|执行前|调研前|'
  + 'before\\s+(?:starting|running|proceeding|researching)|'
  + 'first\\s+(?:ask|have|confirm|approve|decide)|upfront)',
  'iu',
)
const SYNTHESIS_KEYWORD = /(?:汇总|总结|整合|综合|统一输出|生成最终|最终方案|报告|synthesize|summarize|consolidate|finalize|combine|merge)/iu
const TRAILING_HUMAN_CLAUSE = new RegExp(
  '[，,；;。]?\\s*(?:并|并且|然后|之后|最后|再|and\\s+then|then|and)?\\s*'
  + '(?:请|让|由|ask|have|let)\\s+[^，,；;。]*?'
  + '(?:确认|审批|审核|拍板|签字|决定|批准|把关|过目|confirm|approve|review|sign\\s*off|decide|verify)[^。]*$',
  'iu',
)
const ACTION_PREFIX = new RegExp(
  '^(?:请|帮我|帮忙|麻烦)?\\s*(?:分别|各自|并行|同时)?\\s*'
  + '(调研|研究|分析|整理|撰写|实现|检查|评估|对比|设计|排查|处理|完成|调查|探索|核对|梳理|'
  + 'research|investigate|analyze|compare|review|implement|audit|explore|draft|build|check)\\s*[:：]?\\s*',
  'iu',
)
const NUMBERED_ITEM_MARKER = /(?:^|[\s;；,，])(?:\d+[.)）]|[（(]\d+[）)])\s*/gu
const STRONG_DELIMITER = /[、；;\n]+/u
const SECONDARY_DELIMITER = /(?:[，,]+|\s+(?:and|or)\s+|\s*(?:以及|以及还有|和|及)\s*)/iu

const ACTIVE_COORDINATORS = new WeakMap<WorkspaceDomainService, CollabCoordinatorHandle>()

/** Extended dispatch options used by internal message routing to link a stored chat message. */
export interface CollabDispatchOptions {
  /** Stored chat message id whose `runs` array records each delivered step. */
  readonly sourceMessageId?: ChatMessageId | undefined
}

/** Live handle returned by {@link createCollabCoordinator}. */
export interface CollabCoordinatorHandle extends CollabCoordinatorService {
  /**
   * Plan and dispatch a collaboration wave with optional message-linkage metadata.
   * @param req - collaboration dispatch request.
   * @param options - optional stored message id linkage.
   * @returns the wave snapshot after initial ready steps are dispatched.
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
   * Query the durable Swarm timeline for one Space when `swarmHistory` is mounted.
   * @param query - time-window and pagination options.
   * @returns historical bounds, downsampled activity buckets, and paginated records, or undefined when unavailable.
   */
  querySwarmTimeline?(query: SwarmTimelineQuery): SwarmTimelineResult
  /** Remove every event subscription, workspace action, and tracked state. */
  dispose(): void
}

/** Result of deterministic prompt decomposition into exclusive agent slices and human gate flags. */
export interface SplitRequestResult {
  readonly slices: readonly string[]
  readonly humanGatePrompt?: string | undefined
  readonly upfrontHumanGate: boolean
  readonly wantsSynthesis: boolean
}

/** Options for pure wave planning without a live Cordis host. */
export interface PlanCollabWaveOptions {
  readonly resolveName?: ((actor: ActorRef) => string) | undefined
  readonly nextId?: (() => string) | undefined
  readonly roleHint?: ((residentId: string) => string | undefined) | undefined
}

interface InternalStepState {
  readonly stepId: string
  readonly title: string
  readonly assignee: ActorRef
  readonly assigneeName?: string | undefined
  objective: string
  readonly dependsOn: readonly string[]
  readonly writeScopes?: readonly string[] | undefined
  readonly humanPrompt?: string | undefined
  readonly expectedArtifact?: string | undefined
  status: WorkNodeStatus
  startedAt?: number | undefined
  endedAt?: number | undefined
  sessionId?: string | undefined
  humanDecision?: CollabHumanDecision | undefined
  resultSummary?: string | undefined
  inboxItemId?: InboxItemId | undefined
}

interface InternalWaveRecord {
  readonly waveId: string
  readonly spaceId: string
  readonly threadId: string
  readonly sourceKind: CollabWaveSnapshot['sourceKind']
  readonly sourceId: string
  readonly sourceLabel: string
  readonly mode: CollabWaveMode
  readonly coordinatorAgentId: string
  readonly summary: string
  readonly synthesisMode: CollabSynthesisMode
  readonly author: ActorRef
  readonly sourceMessageId?: ChatMessageId | undefined
  readonly steps: InternalStepState[]
  readonly initialDeliveries: ChatDelivery[]
  status: WorkNodeStatus
  readonly createdAt: number
  updatedAt: number
}

interface SessionStepBinding {
  readonly waveId: string
  readonly stepId: string
  readonly resident: string
}

/**
 * Look up the active collaboration coordinator attached to a workspace domain, if any.
 * @param workspace - workspace domain service.
 * @returns the mounted coordinator handle, or undefined when none is registered.
 */
export function lookupCollabCoordinator(workspace: WorkspaceDomainService): CollabCoordinatorHandle | undefined {
  return ACTIVE_COORDINATORS.get(workspace)
}

function actorKey(actor: ActorRef): string {
  return actor.kind === 'human' ? `human:${actor.principal}` : `agent:${actor.resident}`
}

function actorRawId(actor: ActorRef): string {
  return actor.kind === 'human' ? actor.principal : actor.resident
}

function toMemberRef(actor: ActorRef): MemberRef {
  return actor.kind === 'human'
    ? { kind: 'human', principal: actor.principal }
    : { kind: 'agent', resident: ResidentId(actor.resident) }
}

function dedupeActors(actors: readonly ActorRef[]): ActorRef[] {
  const seen = new Set<string>()
  const out: ActorRef[] = []
  for (const actor of actors) {
    const key = actorKey(actor)
    if (seen.has(key)) continue
    seen.add(key)
    out.push(actor)
  }
  return out
}

function truncateText(text: string, maxChars: number): string {
  const collapsed = text.replace(/\s+/gu, ' ').trim()
  if (collapsed.length <= maxChars) return collapsed
  return `${collapsed.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
}

function stripMentions(text: string, mentionTokens: readonly string[]): string {
  let cleaned = text.replace(/@(?:agent|human):\S+/gu, ' ')
  const sortedTokens = [...new Set(mentionTokens.map(token => token.trim()).filter(token => token !== ''))]
    .sort((left, right) => right.length - left.length)
  for (const token of sortedTokens) {
    const pattern = new RegExp(`(?:^|(?<=[\\s(（【「『,，.。!！?？:：;；]))@${escapeRegExp(token)}(?=$|[\\s)）】」』,，.。!！?？:：;；])`, 'giu')
    cleaned = cleaned.replace(pattern, ' ')
  }
  cleaned = cleaned.replace(/^(?:[\s,，;；:：、()（）【】「」『』]+)+/u, '')
  return cleaned.replace(/\s+/gu, ' ').trim()
}

function extractTopics(workText: string): { readonly verb?: string | undefined; readonly topics: string[] } {
  const trimmed = workText.trim().replace(/^[，,、；;：:\s]+|[，,、；;：:。\s]+$/gu, '')
  if (trimmed === '') return { topics: [] }

  // Check for numbered list items first (`1. ... 2. ...` or `1) ... 2) ...`).
  const markerMatches = [...trimmed.matchAll(NUMBERED_ITEM_MARKER)]
  if (markerMatches.length >= 2) {
    const numbered: string[] = []
    for (let index = 0; index < markerMatches.length; index += 1) {
      const current = markerMatches[index]
      if (current === undefined) continue
      const start = current.index + current[0].length
      const next = markerMatches[index + 1]
      const end = next !== undefined ? next.index : trimmed.length
      const piece = trimmed.slice(start, end).replace(/^[，,、；;：:\s]+|[，,、；;：:。\s]+$/gu, '')
      if (piece !== '') numbered.push(piece)
    }
    if (numbered.length >= 2) {
      return { topics: dedupeStrings(numbered) }
    }
  }

  let verb: string | undefined
  let body = trimmed
  const prefixMatch = ACTION_PREFIX.exec(trimmed)
  if (prefixMatch !== null) {
    verb = prefixMatch[1]?.trim()
    const remainder = trimmed.slice(prefixMatch[0].length).trim()
    if (remainder !== '') body = remainder
  }

  let pieces = body.split(STRONG_DELIMITER).map(item => item.trim()).filter(item => item !== '')
  if (pieces.length < 2) {
    pieces = body.split(SECONDARY_DELIMITER).map(item => item.trim()).filter(item => item !== '')
  } else {
    // Also split trailing "A、B和C" / "A, B and C" items cleanly.
    pieces = pieces.flatMap((piece) => {
      const sub = piece.split(SECONDARY_DELIMITER).map(item => item.trim()).filter(item => item !== '')
      return sub.length > 1 ? sub : [piece]
    })
  }
  const cleanTopics = dedupeStrings(
    pieces.map(item => item.replace(/^[，,、；;：:\s]+|[，,、；;：:。\s]+$/gu, '')).filter(item => item !== ''),
  )
  return { ...(verb === undefined ? {} : { verb }), topics: cleanTopics }
}

function dedupeStrings(items: readonly string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of items) {
    const key = item.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(item)
  }
  return out
}

function isCjkDominant(text: string): boolean {
  const cjk = text.match(/[\u4e00-\u9fff]/gu)?.length ?? 0
  return cjk > 0
}

/**
 * Deterministically split a prompt into mutually exclusive slices across `agentCount` agents,
 * extracting any human confirmation clause and synthesis intent.
 * @param text - raw user request text.
 * @param agentCount - number of targeted agent workers.
 * @param mentionTokens - display names or ids that may appear after `@` to strip before splitting.
 * @returns exclusive per-agent slices and parsed human-gate metadata.
 */
export function splitRequestIntoSlices(
  text: string,
  agentCount: number,
  mentionTokens: readonly string[] = [],
): SplitRequestResult {
  const stripped = stripMentions(text, mentionTokens)
  const effectiveText = stripped === '' ? text.trim() : stripped
  const upfrontHumanGate = UPFRONT_GATE_PATTERN.test(effectiveText) && HUMAN_GATE_KEYWORD.test(effectiveText)
  const wantsSynthesis = SYNTHESIS_KEYWORD.test(effectiveText)

  let humanGatePrompt: string | undefined
  let workText = effectiveText
  const trailingMatch = TRAILING_HUMAN_CLAUSE.exec(effectiveText)
  if (trailingMatch !== null && !upfrontHumanGate) {
    const candidateWork = effectiveText.slice(0, trailingMatch.index).trim()
    if (candidateWork !== '') {
      humanGatePrompt = trailingMatch[0].replace(/^[，,；;。\s]+/u, '').trim()
      workText = candidateWork
    }
  } else if (upfrontHumanGate) {
    const firstClauseBoundary = effectiveText.search(/[，,；;。]/u)
    if (firstClauseBoundary > 0) {
      humanGatePrompt = effectiveText.slice(0, firstClauseBoundary).trim()
      const afterGate = effectiveText.slice(firstClauseBoundary + 1).replace(/^(?:再|然后|之后|并|then|and\s+then)\s*(?:由|让|请)?\s*/iu, '').trim()
      if (afterGate !== '') workText = afterGate
    } else {
      humanGatePrompt = effectiveText
    }
  }

  if (agentCount <= 0) {
    return { slices: [], ...(humanGatePrompt === undefined ? {} : { humanGatePrompt }), upfrontHumanGate, wantsSynthesis }
  }
  if (agentCount === 1) {
    return {
      slices: [workText === '' ? effectiveText : workText],
      ...(humanGatePrompt === undefined ? {} : { humanGatePrompt }),
      upfrontHumanGate,
      wantsSynthesis,
    }
  }

  const { verb, topics } = extractTopics(workText)
  const cjk = isCjkDominant(workText)
  const joiner = cjk ? '、' : ', '

  if (topics.length >= agentCount) {
    // Contiguous balanced partition: preserves order and guarantees mutually exclusive ownership.
    const slices: string[] = []
    const baseSize = Math.floor(topics.length / agentCount)
    const remainder = topics.length % agentCount
    let cursor = 0
    for (let index = 0; index < agentCount; index += 1) {
      const count = baseSize + (index < remainder ? 1 : 0)
      const chunk = topics.slice(cursor, cursor + count)
      cursor += count
      const joined = chunk.join(joiner)
      const formatted = verb === undefined
        ? joined
        : cjk ? `${verb}：${joined}` : `${verb}: ${joined}`
      slices.push(formatted)
    }
    return {
      slices,
      ...(humanGatePrompt === undefined ? {} : { humanGatePrompt }),
      upfrontHumanGate,
      wantsSynthesis,
    }
  }

  // Fewer explicit topics than agents: assign distinct Society-of-Mind specialist lenses (never corporate boilerplate).
  const baseTopic = topics.length === 1 ? (topics[0] ?? workText) : workText
  const cjkAngles = [
    '官方架构、核心机制与一手技术文档深潜（请使用工具核实最新事实与来源）',
    '最新论文、基准评测与反例边界核查（承接前序结论补充独立验证与证据）',
    '代表性开源项目实现对比与可落地工程模式（对照前序内容补充代码级参考）',
    '跨维度盲点补充与端到端实证校验',
  ]
  const enAngles = [
    'Primary architecture, official docs & core mechanisms (verify live sources with tools)',
    'Recent papers, empirical benchmarks & counter-evidence check (build on prior findings)',
    'Representative open-source implementations & concrete engineering patterns',
    'Cross-cutting gap check & end-to-end verification',
  ]
  const angles = cjk ? cjkAngles : enAngles
  const slices: string[] = []
  for (let index = 0; index < agentCount; index += 1) {
    const topic = topics.length > 1 ? topics[index] : undefined
    if (topic !== undefined) {
      slices.push(verb === undefined ? topic : cjk ? `${verb}：${topic}` : `${verb}: ${topic}`)
      continue
    }
    const angle = angles[index] ?? (cjk ? `专项视角 #${index + 1}` : `Specialized focus #${index + 1}`)
    slices.push(cjk ? `${angle}（${baseTopic}）` : `${angle}: ${baseTopic}`)
  }
  return {
    slices,
    ...(humanGatePrompt === undefined ? {} : { humanGatePrompt }),
    upfrontHumanGate,
    wantsSynthesis,
  }
}

/**
 * Topologically sort wave steps and reject duplicate ids, unknown dependencies, or dependency cycles.
 * @param steps - candidate DAG steps.
 * @returns steps ordered with every dependency before its dependents.
 * @throws Error when a duplicate step id, unknown dependency, self-dependency, or cycle is detected.
 */
export function validateWaveDag(steps: readonly CollabWaveStep[]): CollabWaveStep[] {
  const byId = new Map<string, CollabWaveStep>()
  for (const step of steps) {
    if (byId.has(step.stepId)) {
      throw new Error(`Duplicate collab wave step id "${step.stepId}".`)
    }
    byId.set(step.stepId, step)
  }
  for (const step of steps) {
    for (const dep of step.dependsOn) {
      if (dep === step.stepId) {
        throw new Error(`Collab wave step "${step.stepId}" cannot depend on itself.`)
      }
      if (!byId.has(dep)) {
        throw new Error(`Collab wave step "${step.stepId}" depends on unknown step "${dep}".`)
      }
    }
  }
  const visitState = new Map<string, 'visiting' | 'visited'>()
  const ordered: CollabWaveStep[] = []
  const visit = (stepId: string): void => {
    const state = visitState.get(stepId)
    if (state === 'visited') return
    if (state === 'visiting') {
      throw new Error(`Collab wave dependency cycle involving step "${stepId}".`)
    }
    const step = byId.get(stepId)
    if (step === undefined) return
    visitState.set(stepId, 'visiting')
    for (const dep of step.dependsOn) visit(dep)
    visitState.set(stepId, 'visited')
    ordered.push(step)
  }
  for (const step of steps) visit(step.stepId)
  return ordered
}

function pickBestRosterAgent(
  text: string,
  rosterAgents: readonly Extract<ActorRef, { kind: 'agent' }>[],
  leadAgentId: string | undefined,
  resolveName: (actor: ActorRef) => string,
  roleHint?: (residentId: string) => string | undefined,
): Extract<ActorRef, { kind: 'agent' }> | undefined {
  const firstAgent = rosterAgents[0]
  if (firstAgent === undefined) return undefined
  if (rosterAgents.length === 1) return firstAgent
  if (leadAgentId !== undefined) {
    const lead = rosterAgents.find(agent => agent.resident === leadAgentId)
    if (lead !== undefined) return lead
  }
  const lowerText = text.toLowerCase()
  let best: Extract<ActorRef, { kind: 'agent' }> = firstAgent
  let bestScore = -1
  for (const agent of rosterAgents) {
    const hint = `${resolveName(agent)} ${roleHint?.(agent.resident) ?? ''}`.toLowerCase()
    const tokens = hint.split(/[\s,，、/|-]+/u).filter(token => token.length >= 2)
    let score = 0
    for (const token of tokens) {
      if (lowerText.includes(token)) score += token.length
    }
    if (score > bestScore) {
      bestScore = score
      best = agent
    }
  }
  return best
}

/**
 * Plan a deterministic collaboration wave from a dispatch request.
 * Uses a 1-node zero-latency fast path (`direct-single`) for single-agent requests with no human gates,
 * parallel mutually-exclusive topic splitting (`parallel-split`) for multiple agents, and an acyclic
 * mixed human-agent DAG (`mixed-human-agent-dag`) whenever one or more humans are targeted.
 * @param request - dispatch request with mentions, roster, author, and prompt text.
 * @param options - optional actor name resolver, id generator, and role-hint lookup.
 * @returns validated acyclic {@link CollabWavePlan}.
 */
export function planCollabWave(request: CollabDispatchRequest, options: PlanCollabWaveOptions = {}): CollabWavePlan {
  const resolveName = options.resolveName ?? (actor => actorRawId(actor))
  const waveId = `wave-${options.nextId?.() ?? randomUUID().slice(0, 8)}`
  const mentioned = dedupeActors(request.mentionedActors)
  const roster = dedupeActors(request.roomRoster)
  const rosterAgents = roster.filter((actor): actor is Extract<ActorRef, { kind: 'agent' }> => actor.kind === 'agent')

  let requiredAgents: Extract<ActorRef, { kind: 'agent' }>[]
  let requiredHumans: Extract<ActorRef, { kind: 'human' }>[]

  if (mentioned.length > 0) {
    requiredAgents = mentioned.filter((actor): actor is Extract<ActorRef, { kind: 'agent' }> => actor.kind === 'agent')
    requiredHumans = mentioned.filter((actor): actor is Extract<ActorRef, { kind: 'human' }> => actor.kind === 'human')
  } else {
    requiredHumans = []
    if (request.threadKind === 'dm' || rosterAgents.length <= 1) {
      requiredAgents = rosterAgents.slice(0, 1)
    } else {
      const chosen = pickBestRosterAgent(request.text, rosterAgents, request.leadAgentId, resolveName, options.roleHint)
      requiredAgents = chosen === undefined ? [] : [chosen]
    }
  }

  const coordinatorAgentId =
    (request.leadAgentId !== undefined && request.leadAgentId.trim() !== '' ? request.leadAgentId : undefined)
    ?? requiredAgents[0]?.resident
    ?? rosterAgents[0]?.resident
    ?? ''

  // 1-node zero-latency fast path.
  const singleAgent = requiredAgents[0]
  if (requiredAgents.length === 1 && singleAgent !== undefined && requiredHumans.length === 0) {
    const agent = singleAgent
    const agentName = resolveName(agent)
    const objective = request.text.trim()
    const step: CollabWaveStep = {
      stepId: 'step-1',
      title: truncateText(objective || agentName, 64),
      assignee: agent,
      assigneeName: agentName,
      objective,
      dependsOn: [],
    }
    return {
      waveId,
      mode: 'direct-single',
      coordinatorAgentId: agent.resident,
      summary: truncateText(objective || `Direct request to ${agentName}`, 120),
      steps: [step],
      synthesisMode: 'per-member',
    }
  }

  const mentionTokens = [
    ...mentioned.flatMap(actor => [resolveName(actor), actorRawId(actor)]),
    ...roster.flatMap(actor => [resolveName(actor), actorRawId(actor)]),
  ]
  const split = splitRequestIntoSlices(request.text, requiredAgents.length, mentionTokens)
  const steps: CollabWaveStep[] = []
  let seq = 0
  const nextStepId = (): string => `step-${++seq}`

  if (requiredHumans.length > 0) {
    const mode: CollabWaveMode = 'mixed-human-agent-dag'
    if (split.upfrontHumanGate || requiredAgents.length === 0) {
      const humanStepIds: string[] = []
      for (const human of requiredHumans) {
        const humanName = resolveName(human)
        const stepId = nextStepId()
        humanStepIds.push(stepId)
        const prompt = split.humanGatePrompt ?? `Please review and confirm before proceeding: ${truncateText(request.text, 160)}`
        steps.push({
          stepId,
          title: `Human gate: ${humanName}`,
          assignee: human,
          assigneeName: humanName,
          objective: prompt,
          dependsOn: [],
          humanPrompt: prompt,
        })
      }
      for (const [index, agent] of requiredAgents.entries()) {
        const agentName = resolveName(agent)
        const slice = split.slices[index] ?? request.text.trim()
        steps.push({
          stepId: nextStepId(),
          title: truncateText(`${agentName}: ${slice}`, 64),
          assignee: agent,
          assigneeName: agentName,
          objective: slice,
          dependsOn: [...humanStepIds],
        })
      }
      const ordered = validateWaveDag(steps)
      return {
        waveId,
        mode,
        coordinatorAgentId,
        summary: truncateText(request.text, 120),
        steps: ordered,
        synthesisMode: 'per-member',
      }
    }

    // Parallel agent research steps first -> human confirmation gate -> optional coordinator synthesis.
    const agentStepIds: string[] = []
    for (const [index, agent] of requiredAgents.entries()) {
      const agentName = resolveName(agent)
      const slice = split.slices[index] ?? request.text.trim()
      const stepId = nextStepId()
      agentStepIds.push(stepId)
      steps.push({
        stepId,
        title: truncateText(`${agentName}: ${slice}`, 64),
        assignee: agent,
        assigneeName: agentName,
        objective: slice,
        dependsOn: [],
      })
    }

    const humanStepIds: string[] = []
    for (const human of requiredHumans) {
      const humanName = resolveName(human)
      const stepId = nextStepId()
      humanStepIds.push(stepId)
      const prompt = split.humanGatePrompt
        ?? `Review findings from ${requiredAgents.map(resolveName).join(', ')} and confirm next steps.`
      steps.push({
        stepId,
        title: `Human confirmation: ${humanName}`,
        assignee: human,
        assigneeName: humanName,
        objective: prompt,
        dependsOn: [...agentStepIds],
        humanPrompt: prompt,
      })
    }

    const shouldSynthesize = (split.wantsSynthesis || requiredAgents.length >= 2) && coordinatorAgentId !== ''
    const synthesisMode: CollabSynthesisMode = shouldSynthesize ? 'coordinator-synthesis' : 'per-member'
    if (shouldSynthesize) {
      const coordinatorRef: ActorRef = { kind: 'agent', resident: coordinatorAgentId }
      const coordinatorName = resolveName(coordinatorRef)
      steps.push({
        stepId: nextStepId(),
        title: `Synthesize confirmed results (${coordinatorName})`,
        assignee: coordinatorRef,
        assigneeName: coordinatorName,
        objective: `Synthesize the completed slices and incorporate the human confirmation for: ${truncateText(request.text, 180)}`,
        dependsOn: [...humanStepIds],
      })
    }
    const ordered = validateWaveDag(steps)
    return {
      waveId,
      mode,
      coordinatorAgentId,
      summary: truncateText(request.text, 120),
      steps: ordered,
      synthesisMode,
    }
  }

  // Multi-agent split (no human gate): sequential chain when requested for group rooms, else parallel split.
  const sequential = request.executionOrder === 'sequential' && requiredAgents.length >= 2
  const parallelStepIds: string[] = []
  for (const [index, agent] of requiredAgents.entries()) {
    const agentName = resolveName(agent)
    const rawSlice = split.slices[index] ?? request.text.trim()
    const roleHint = options.roleHint?.(agent.resident)?.trim()
    const slice = roleHint !== undefined && roleHint !== '' && !rawSlice.includes(roleHint)
      ? `${rawSlice} [${roleHint}]`
      : rawSlice
    const stepId = nextStepId()
    const prevStepId = sequential && index > 0 ? parallelStepIds[index - 1] : undefined
    parallelStepIds.push(stepId)
    steps.push({
      stepId,
      title: truncateText(`${agentName}: ${slice}`, 64),
      assignee: agent,
      assigneeName: agentName,
      objective: slice,
      dependsOn: prevStepId === undefined ? [] : [prevStepId],
    })
  }
  const wantsSequentialSynthesis = sequential && coordinatorAgentId !== '' && parallelStepIds.length >= 2
  const synthesisMode: CollabSynthesisMode = (split.wantsSynthesis || wantsSequentialSynthesis) && coordinatorAgentId !== '' && parallelStepIds.length >= 2
    ? 'coordinator-synthesis'
    : 'per-member'
  if (synthesisMode === 'coordinator-synthesis') {
    const coordinatorRef: ActorRef = { kind: 'agent', resident: coordinatorAgentId }
    const coordinatorName = resolveName(coordinatorRef)
    const lastStepId = parallelStepIds.at(-1)
    steps.push({
      stepId: nextStepId(),
      title: `Synthesize results (${coordinatorName})`,
      assignee: coordinatorRef,
      assigneeName: coordinatorName,
      objective: `Synthesize teammates' completed slices for: ${truncateText(request.text, 180)}. Integrate complementary evidence and source URLs, resolve overlaps or tensions, and deliver one cohesive final answer in the user's language.`,
      dependsOn: sequential && lastStepId !== undefined ? [lastStepId] : [...parallelStepIds],
    })
  }
  const ordered = validateWaveDag(steps)
  return {
    waveId,
    mode: ordered.length <= 1 ? 'direct-single' : 'parallel-split',
    coordinatorAgentId,
    summary: truncateText(request.text, 120),
    steps: ordered,
    synthesisMode,
  }
}

/** The plan fields of a wave step, copied so the tracked state shares no arrays with the plan. */
function stepPlanFields(step: CollabWaveStep): CollabWaveStep {
  return {
    stepId: step.stepId,
    title: step.title,
    assignee: step.assignee,
    ...(step.assigneeName === undefined ? {} : { assigneeName: step.assigneeName }),
    objective: step.objective,
    dependsOn: [...step.dependsOn],
    ...(step.writeScopes === undefined ? {} : { writeScopes: [...step.writeScopes] }),
    ...(step.humanPrompt === undefined ? {} : { humanPrompt: step.humanPrompt }),
    ...(step.expectedArtifact === undefined ? {} : { expectedArtifact: step.expectedArtifact }),
  }
}

function isTerminalWaveStatus(status: WorkNodeStatus): boolean {
  return status === 'done' || status === 'stopped' || status === 'failed'
}

function computeWaveStatus(steps: readonly InternalStepState[]): WorkNodeStatus {
  if (steps.length === 0) return 'done'
  if (steps.some(step => step.status === 'running')) return 'running'
  if (steps.some(step => step.status === 'input-required')) return 'input-required'
  if (steps.some(step => step.status === 'verifying')) return 'verifying'
  if (steps.every(step => step.status === 'done')) return 'done'
  if (steps.some(step => step.status === 'todo')) return 'running'
  if (steps.some(step => step.status === 'failed')) return 'failed'
  return 'stopped'
}

function snapshotOf(wave: InternalWaveRecord): CollabWaveSnapshot {
  return {
    waveId: wave.waveId,
    spaceId: wave.spaceId,
    threadId: wave.threadId,
    sourceKind: wave.sourceKind,
    sourceId: wave.sourceId,
    sourceLabel: wave.sourceLabel,
    mode: wave.mode,
    coordinatorAgentId: wave.coordinatorAgentId,
    summary: wave.summary,
    status: wave.status,
    synthesisMode: wave.synthesisMode,
    steps: wave.steps.map((step): CollabWaveStepState => ({
      ...stepPlanFields(step),
      status: step.status,
      ...(step.startedAt === undefined ? {} : { startedAt: step.startedAt }),
      ...(step.endedAt === undefined ? {} : { endedAt: step.endedAt }),
      ...(step.sessionId === undefined ? {} : { sessionId: step.sessionId }),
      ...(step.humanDecision === undefined ? {} : { humanDecision: { ...step.humanDecision } }),
      ...(step.resultSummary === undefined ? {} : { resultSummary: step.resultSummary }),
    })),
    createdAt: wave.createdAt,
    updatedAt: wave.updatedAt,
  }
}

const respondCollabStepInput = z.object({
  waveId: z.string().min(1),
  stepId: z.string().min(1),
  verdict: z.enum(['confirm', 'revise', 'abort']),
  note: z.string().optional(),
})

/**
 * Create the mixed human-agent collaboration wave coordinator, register the `respondCollabStep`
 * workspace action, and subscribe to session and inbox settlement events.
 * @param ctx - Host Cordis context emitting `session/event`.
 * @param c - communication context providing `chat`, `inbox`, `residents`, `registry`, and `workspace`.
 * @returns coordinator handle implementing {@link CollabCoordinatorService} plus `dispose()`.
 */
export function createCollabCoordinator(ctx: Context, c: CommsContext): CollabCoordinatorHandle {
  const waves = new Map<string, InternalWaveRecord>()
  const threadActiveWave = new Map<string, string>()
  const sessionBindings = new Map<string, SessionStepBinding[]>()
  const listeners = new Set<CollabWaveListener>()
  let waveCounter = 0
  let disposed = false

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

  const emitWave = (wave: InternalWaveRecord): CollabWaveSnapshot => {
    wave.status = computeWaveStatus(wave.steps)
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

  const storeWave = (record: InternalWaveRecord): void => {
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

  const waveLedgerOf = (wave: InternalWaveRecord) => wave.steps.map(step => ({
    assigneeName: step.assigneeName ?? resolveActorName(step.assignee),
    slice: step.objective,
    status: step.status,
  }))

  const bindSession = (sessionId: string, binding: SessionStepBinding): void => {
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

  const buildUpstreamContext = (wave: InternalWaveRecord, step: InternalStepState): string => {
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

  const activateHumanGate = async (wave: InternalWaveRecord, step: InternalStepState): Promise<void> => {
    if (step.assignee.kind !== 'human') return
    step.status = 'input-required'
    step.startedAt = c.now()
    emitWave(wave)

    const humanName = step.assigneeName ?? resolveActorName(step.assignee)
    const upstreamSummaries = step.dependsOn
      .map(depId => wave.steps.find(candidate => candidate.stepId === depId))
      .filter((dep): dep is InternalStepState => dep !== undefined && (
        (dep.resultSummary !== undefined && dep.resultSummary.trim() !== '')
        || dep.status === 'failed'
        || dep.status === 'stopped'
      ))
      .map((dep) => {
        const who = dep.assigneeName ?? resolveActorName(dep.assignee)
        if (dep.status === 'failed' || dep.status === 'stopped') {
          return `- ${who} (${dep.status}): ${dep.resultSummary?.trim() || dep.status}`
        }
        return `- ${who}: ${dep.resultSummary}`
      })

    const promptBody = [
      `@${humanName} ${step.humanPrompt ?? step.objective}`,
      ...(upstreamSummaries.length === 0 ? [] : ['', 'Completed slices:', ...upstreamSummaries]),
    ].join('\n')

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
            deliver: false,
          })
        } else {
          await c.chat.postMessage(effectivePoster, {
            channelId,
            content: promptBody,
            refs: [elicitationRef],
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
        section: 'collab-wave',
        basis: { trigger: `${COLLAB_INBOX_TRIGGER_PREFIX}${wave.waveId}:${step.stepId}` },
      })
      step.inboxItemId = item.id
    } catch (error: unknown) {
      ctx.logger.warn(`workspace-comms: failed to post collab inbox item for ${wave.waveId}/${step.stepId}: ${String(error)}`)
    }
  }

  const executeAgentStep = async (
    wave: InternalWaveRecord,
    step: InternalStepState,
    ledger: readonly { readonly assigneeName: string; readonly slice: string; readonly status: string }[],
    isInitial: boolean,
  ): Promise<void> => {
    if (step.assignee.kind !== 'agent') return
    const resident = ResidentId(step.assignee.resident)
    const authorRef = toMemberRef(wave.author)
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

    if (delivery.status === 'delivered') {
      step.sessionId = delivery.sessionId
      bindSession(delivery.sessionId, { waveId: wave.waveId, stepId: step.stepId, resident: step.assignee.resident })
      c.onDelivered?.(channelId, delivery.resident, delivery.sessionId)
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

  const isSettledStepStatus = (status: WorkNodeStatus): boolean =>
    status === 'done' || status === 'failed' || status === 'stopped'

  const advanceWave = async (waveId: string, isInitial = false): Promise<CollabWaveSnapshot> => {
    const wave = waves.get(waveId)
    if (wave === undefined) {
      throw new Error(`Unknown collab wave "${waveId}".`)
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
    wave: InternalWaveRecord,
    step: InternalStepState,
    status: 'done' | 'failed' | 'stopped',
    summary?: string,
  ): void => {
    if (step.status !== 'running') return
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
      if (disposed || isTerminalWaveStatus(wave.status)) return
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

  const onSessionEvent = (session: Session, event: SessionEvent): void => {
    if (disposed) return
    const binding = sessionBindings.get(session.id)?.[0]
    if (binding === undefined) return
    const wave = waves.get(binding.waveId)
    const step = wave?.steps.find(candidate => candidate.stepId === binding.stepId)
    if (wave === undefined || step === undefined || step.status !== 'running') {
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
  ): InternalWaveRecord => {
    const now = c.now()
    const steps: InternalStepState[] = plan.steps.map(step => ({
      ...stepPlanFields(step),
      status: 'todo',
    }))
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

  const stops: Array<() => void> = [
    ctx.on('session/event', onSessionEvent),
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
  const handle: CollabCoordinatorHandle = {
    planWave,
    dispatch,
    resumeHumanStep,
    executeWorkNode,
    activeWaveForThread(threadId: string): CollabWaveSnapshot | undefined {
      const activeId = threadActiveWave.get(threadId)
      if (activeId !== undefined) {
        const wave = waves.get(activeId)
        if (wave !== undefined && !isTerminalWaveStatus(wave.status)) return snapshotOf(wave)
      }
      // Fallback scan for any non-terminal wave targeting this thread.
      let latest: InternalWaveRecord | undefined
      for (const wave of waves.values()) {
        if (wave.threadId === threadId && !isTerminalWaveStatus(wave.status)) {
          if (latest === undefined || wave.updatedAt >= latest.updatedAt) latest = wave
        }
      }
      return latest === undefined ? undefined : snapshotOf(latest)
    },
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
        if (wave.threadId !== channelId || isTerminalWaveStatus(wave.status)) continue
        const running = wave.steps.find(step =>
          step.status === 'running' && step.assignee.kind === 'agent' && step.assignee.resident === residentId)
        if (running !== undefined) {
          running.resultSummary = truncateText(text, MAX_STEP_SUMMARY_CHARS)
          emitWave(wave)
        }
      }
    },
    abortThreadWave(threadId: string, reason = 'Stopped by user.'): boolean {
      let stoppedAny = false
      const now = c.now()
      for (const wave of waves.values()) {
        if (wave.threadId !== threadId || isTerminalWaveStatus(wave.status)) continue
        for (const step of wave.steps) {
          if (step.sessionId !== undefined) unbindSession(step.sessionId, wave.waveId, step.stepId)
          if (!isSettledStepStatus(step.status)) {
            step.status = 'stopped'
            step.endedAt = now
            step.resultSummary = reason
          }
        }
        wave.status = 'stopped'
        wave.updatedAt = now
        if (threadActiveWave.get(threadId) === wave.waveId) {
          threadActiveWave.delete(threadId)
        }
        emitWave(wave)
        stoppedAny = true
      }
      return stoppedAny
    },
    dispose(): void {
      disposed = true
      if (ACTIVE_COORDINATORS.get(c.workspace) === handle) {
        ACTIVE_COORDINATORS.delete(c.workspace)
      }
      for (const stop of stops) stop()
      listeners.clear()
      sessionBindings.clear()
      threadActiveWave.clear()
      waves.clear()
    },
  }

  ACTIVE_COORDINATORS.set(c.workspace, handle)
  return handle
}
