/**
 * Pure deterministic DAG wave planner and status helpers for multi-agent and
 * mixed human-agent collaboration waves.
 * @module @moonweaveai/orsus-experimental-workspace-comms/wave-planner
 */

import { randomUUID } from 'node:crypto'
import type { InboxActivity, InboxItemId, MemberRef } from '@moonweaveai/orsus-experimental-human-inbox'
import { ResidentId } from '@moonweaveai/orsus-experimental-resident/types'
import type { ChatDelivery, ChatMessageId, ChatNotice } from '@moonweaveai/orsus-experimental-space-chat'
import type {
  ActorRef, CollabDispatchRequest, CollabHumanDecision, CollabSynthesisMode,
  CollabWaveMode, CollabWavePlan, CollabWaveSnapshot, CollabWaveStep,
  CollabWaveStepState, WorkNodeStatus,
} from '@moonweaveai/orsus-experimental-workspace-domain'
import type { GroupActiveWave } from './types.ts'

/** Maximum distinct agents dispatched concurrently or in one wave/mission. */
export const MAX_FANOUT_AGENTS = 16

/** Maximum characters retained in one step summary string. */
export const MAX_STEP_SUMMARY_CHARS = 1800
/** Maximum completed waves retained in memory when `swarmHistory` persists history. */
export const MAX_STORED_WAVES = 200
/** Inbox `basis.trigger` prefix linking approval items to collaboration wave steps. */
export const COLLAB_INBOX_TRIGGER_PREFIX = 'collab-wave:'

/**
 * Describe a person's step of a planned wave so each reader renders the request in their own language.
 * @param title - stored step title.
 * @param prompt - stored step prompt.
 * @param person - display name of the person asked.
 * @param slices - results of the steps this one waited for.
 * @returns the notice content, or undefined for a title this planner did not write.
 */
export function waveRequestActivity(
  title: string, prompt: string, person: string, slices: NonNullable<ChatNotice['slices']>,
): (InboxActivity & ChatNotice) | undefined {
  if (!/^Human (?:gate|confirmation): /u.test(title)) return undefined
  const request = /^Please review and confirm before proceeding: (.+)$/su.exec(prompt)?.[1]
  const names = /^Review findings from (.+) and confirm next steps\.$/su.exec(prompt)?.[1]
  return {
    verb: request !== undefined ? 'waveGate' : names !== undefined ? 'waveReview' : 'waveRequest',
    actor: person,
    title: request ?? names ?? prompt,
    ...(slices.length === 0 ? {} : { slices }),
  }
}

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

/** Mutable runtime state of one collaboration wave step. */
export interface InternalStepState {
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

/** Mutable runtime state of one collaboration wave record. */
export interface InternalWaveRecord {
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

/** Binding from one active Session id to the wave step it executes. */
export interface SessionStepBinding {
  readonly waveId: string
  readonly stepId: string
  readonly resident: string
}

/**
 * Format a canonical string key distinguishing human and agent actors.
 * @param actor - actor reference to key.
 * @returns key prefixed with `human:` or `agent:`.
 */
export function actorKey(actor: ActorRef): string {
  return actor.kind === 'human' ? `human:${actor.principal}` : `agent:${actor.resident}`
}

/**
 * Extract the underlying principal or resident id from an actor reference.
 * @param actor - actor reference to unwrap.
 * @returns principal id for humans or resident id for agents.
 */
export function actorRawId(actor: ActorRef): string {
  return actor.kind === 'human' ? actor.principal : actor.resident
}

/**
 * Convert a workspace domain {@link ActorRef} to a space-chat/inbox {@link MemberRef}.
 * @param actor - actor reference to convert.
 * @returns branded member reference.
 */
export function toMemberRef(actor: ActorRef): MemberRef {
  return actor.kind === 'human'
    ? { kind: 'human', principal: actor.principal }
    : { kind: 'agent', resident: ResidentId(actor.resident) }
}

/**
 * Deduplicate actor references by canonical kind and id while preserving first-seen order.
 * @param actors - candidate actor list.
 * @returns unique actor list.
 */
export function dedupeActors(actors: readonly ActorRef[]): ActorRef[] {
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

/**
 * Collapse whitespace and truncate text to at most `maxChars` characters.
 * @param text - input string.
 * @param maxChars - maximum output character length.
 * @returns normalized text truncated with an ellipsis when exceeding `maxChars`.
 */
export function truncateText(text: string, maxChars: number): string {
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
export function stepPlanFields(step: CollabWaveStep): CollabWaveStep {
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

/**
 * Copy one step's plan and progress, leaving out what only the running planner tracks.
 * @param step - tracked or already published step.
 * @returns a detached step state.
 */
export function stepStateFields(step: CollabWaveStepState): CollabWaveStepState {
  return {
    ...stepPlanFields(step),
    status: step.status,
    ...(step.startedAt === undefined ? {} : { startedAt: step.startedAt }),
    ...(step.endedAt === undefined ? {} : { endedAt: step.endedAt }),
    ...(step.sessionId === undefined ? {} : { sessionId: step.sessionId }),
    ...(step.humanDecision === undefined ? {} : { humanDecision: { ...step.humanDecision } }),
    ...(step.resultSummary === undefined ? {} : { resultSummary: step.resultSummary }),
  }
}

/**
 * Test whether a wave status is terminal (`done`, `stopped`, or `failed`).
 * @param status - wave status to inspect.
 * @returns true when the wave accepts no further execution transitions.
 */
export function isTerminalWaveStatus(status: WorkNodeStatus): boolean {
  return status === 'done' || status === 'stopped' || status === 'failed'
}

/**
 * Derive aggregate wave status from its member steps.
 * @param steps - current step records of one wave.
 * @returns aggregate {@link WorkNodeStatus}.
 */
export function computeWaveStatus(steps: readonly InternalStepState[]): WorkNodeStatus {
  if (steps.length === 0) return 'done'
  if (steps.some(step => step.status === 'running')) return 'running'
  if (steps.some(step => step.status === 'input-required')) return 'input-required'
  if (steps.some(step => step.status === 'verifying')) return 'verifying'
  if (steps.every(step => step.status === 'done')) return 'done'
  if (steps.some(step => step.status === 'todo')) return 'running'
  if (steps.some(step => step.status === 'failed')) return 'failed'
  return 'stopped'
}

/**
 * Project a mutable wave record into an immutable {@link CollabWaveSnapshot}.
 * @param wave - mutable wave record.
 * @returns detached snapshot safe for event emission and persistence.
 */
export function snapshotOf(wave: InternalWaveRecord): CollabWaveSnapshot {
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
    steps: wave.steps.map(stepStateFields),
    createdAt: wave.createdAt,
    updatedAt: wave.updatedAt,
  }
}

/**
 * Test whether one step status is terminal (`done`, `failed`, or `stopped`).
 * @param status - step status to inspect.
 * @returns true when the step accepts no further execution transitions.
 */
export function isSettledStepStatus(status: WorkNodeStatus): boolean {
  return status === 'done' || status === 'failed' || status === 'stopped'
}

/**
 * Project a collaboration wave snapshot onto the compact `GroupActiveWave` UI view.
 * @param wave - live or persisted wave snapshot.
 * @returns compact active wave view for group entity payloads.
 */
export function toGroupActiveWave(wave: CollabWaveSnapshot): GroupActiveWave {
  return {
    waveId: wave.waveId,
    mode: wave.mode,
    summary: wave.summary,
    status: wave.status,
    updatedAt: wave.updatedAt,
    steps: wave.steps.map(step => ({
      stepId: step.stepId,
      title: step.title,
      assigneeKind: step.assignee.kind,
      assigneeId: step.assignee.kind === 'human' ? step.assignee.principal : step.assignee.resident,
      ...(step.assigneeName === undefined ? {} : { assigneeName: step.assigneeName }),
      objective: step.objective,
      status: step.status,
      ...(step.humanPrompt === undefined ? {} : { humanPrompt: step.humanPrompt }),
      dependsOn: step.dependsOn,
      ...(step.startedAt === undefined ? {} : { startedAt: step.startedAt }),
      ...(step.endedAt === undefined ? {} : { endedAt: step.endedAt }),
    })),
    startedAt: wave.createdAt,
  }
}
