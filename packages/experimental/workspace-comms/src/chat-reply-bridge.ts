/**
 * Bridges Resident chat thread sessions (`chat:<channelId>`) back into space-chat:
 * posts Resident `assistant/message` replies, surfaces `turn/end` errors / `turn/error`
 * notices so threads never hang silently, and publishes live `typingAgents` state on
 * `group` entities while a Resident is thinking.
 * @module @moonweaveai/orsus-experimental-workspace-comms/chat-reply-bridge
 */

import type { Context } from '@moonweaveai/cordis'
import type { Agent, AgentStatus, AssistantStreamFrame } from '@moonweaveai/orsus-agent'
import { HumanInboxProvider, wakeAfterApproval } from '@moonweaveai/orsus-experimental-human-inbox'
import type { InboxChange } from '@moonweaveai/orsus-experimental-human-inbox/types'
import { ResidentId } from '@moonweaveai/orsus-experimental-resident/types'
import { ChannelId, SpaceChat, type ChatRef, type ChatTraceStep } from '@moonweaveai/orsus-experimental-space-chat'
import type { Session } from '@moonweaveai/orsus-session'
import type { SessionEvent } from '@moonweaveai/orsus-session/types'
import { lookupCollabCoordinator } from './mission-scheduler.ts'
import { isSessionWithin } from './approval-wait.ts'
import { bumpPatch, isRetired, nameOf, spacesOf, type CommsContext } from './core.ts'
import { isPassReply, maskQuotedAndCode, type TurnOutcome } from './floor-controller.ts'
import { GROUP_KIND } from './groups.ts'
import type { GroupLiveActivity, GroupLiveActivityPhase } from './types.ts'

const CHAT_TOPIC_PREFIX = 'chat:'
const MAX_POSTED_KEYS = 1000
const MAX_SUMMARY_CHARS = 240
const MAX_PARTIAL_TEXT_CHARS = 600
const STREAM_DEBOUNCE_MS = 120
const MAX_PEER_HANDOFF_HOPS = 2
const MAX_PEERS_PER_HANDOFF = 2
const TRANSIENT_ERROR_NOTICE = new RegExp(
  '^(?:Unable to reply:|Stopped after reaching the maximum number of steps|'
  + 'Reply was (?:cancelled|interrupted) before completion)',
  'iu',
)
const PEER_MENTION_AT = /(?:^|[^\p{L}\p{N}_.-])@/gu
const PEER_TRAILING_PUNCT = /[.,!?;:，。！？；：、)\]）】》」』'"`]+$/u

const ORSUS_URI_RE = /\borsus:\/\/[a-z0-9._-]+(?:\/[^\s)\]`"'<>，。！？；：]+)+/giu
const MAX_TRACE_STEPS_PER_MESSAGE = 40

interface InFlightToolCall {
  readonly tool: string
  readonly startedAt: number
  readonly entityUris: readonly string[]
}

interface ActiveTurnState {
  postedText: boolean
  presentedSummary: string | undefined
  lastToolSummary: string | undefined
  toolCallsCount: number
  readonly successfulTools: string[]
  readonly bufferedTexts: string[]
  readonly toolNamesByCallId: Map<string, string>
  readonly inFlightCalls: Map<string, InFlightToolCall>
  readonly traceSteps: ChatTraceStep[]
  readonly collaboratingResidents: Set<string>
}

function extractOrsusUris(value: unknown, into: Set<string> = new Set(), depth = 0): readonly string[] {
  if (depth > 4 || into.size >= 12 || value === null || value === undefined) return [...into]
  if (typeof value === 'string') {
    for (const match of value.matchAll(ORSUS_URI_RE)) {
      if (into.size >= 12) break
      const uri = match[0].replace(/[.,;:!?)\]}]+$/u, '')
      if (uri !== '') into.add(uri)
    }
    return [...into]
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      if (into.size >= 12) break
      extractOrsusUris(item, into, depth + 1)
    }
    return [...into]
  }
  if (typeof value === 'object') {
    for (const entry of Object.values(value as Record<string, unknown>)) {
      if (into.size >= 12) break
      extractOrsusUris(entry, into, depth + 1)
    }
  }
  return [...into]
}

function extractWorkSessionRef(value: unknown): { readonly workSessionId: string; readonly turnSeq?: number } | undefined {
  if (value === null || typeof value !== 'object') return undefined
  const rec = value as {
    readonly workSessionId?: unknown
    readonly sessionId?: unknown
    readonly childSessionId?: unknown
    readonly turnSeq?: unknown
    readonly seq?: unknown
    readonly meta?: unknown
  }
  const candidates = [rec.workSessionId, rec.childSessionId, rec.sessionId]
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim() !== '' && !candidate.startsWith('resident-')) {
      const turnSeq = typeof rec.turnSeq === 'number' && Number.isInteger(rec.turnSeq) && rec.turnSeq >= 0
        ? rec.turnSeq
        : typeof rec.seq === 'number' && Number.isInteger(rec.seq) && rec.seq >= 0
          ? rec.seq
          : undefined
      return {
        workSessionId: candidate.trim(),
        ...(turnSeq === undefined ? {} : { turnSeq }),
      }
    }
  }
  if (rec.meta !== undefined && typeof rec.meta === 'object' && rec.meta !== null) {
    return extractWorkSessionRef(rec.meta)
  }
  return undefined
}

/** Route mapping one live Resident session back to its Resident id and chat channel. */
export interface ChatSessionRoute {
  readonly resident: ResidentId
  readonly channelId: ChannelId
}

/** Live handle of the Resident chat reply bridge. */
export interface ChatReplyBridge {
  /** Residents currently generating a reply in the given channel. */
  typingAgents(channelId: string): readonly string[]
  /** Live execution activity of Residents active in the given channel. */
  liveActivities(channelId: string): readonly GroupLiveActivity[]
  /** Record a delivered session route immediately so events before thread-list refresh are matched. */
  trackDelivery(channelId: ChannelId, resident: ResidentId, sessionId: string): void
  /** Reset bounded agent-to-agent handoff counters for a channel when a human posts a new turn. */
  resetChannelHandoffs(channelId: string): void
  /** Await any in-flight assistant reply write for `sessionId` so downstream turns see it in SpaceChat. */
  awaitPendingReply(sessionId: string): Promise<void> | undefined
  /** Remove every event listener and release tracked state. */
  dispose(): void
}

/**
 * Extract plain text from an assistant message payload.
 * @param message - assistant message object from a `session/event` payload.
 * @returns trimmed concatenated text blocks, or empty string when none exist.
 */
export function extractAssistantText(message: unknown): string {
  if (message === null || typeof message !== 'object') return ''
  const content = (message as { readonly content?: unknown }).content
  if (typeof content === 'string') return content.trim()
  if (!Array.isArray(content)) return ''
  const parts: string[] = []
  for (const block of content) {
    if (block !== null && typeof block === 'object' && (block as { readonly type?: unknown }).type === 'text') {
      const text = (block as { readonly text?: unknown }).text
      if (typeof text === 'string' && text.trim() !== '') parts.push(text.trim())
    }
  }
  return parts.join('\n').trim()
}

function formatErrorDetail(error: unknown): string {
  if (error instanceof Error && error.message.trim() !== '') return error.message.trim()
  if (typeof error === 'string' && error.trim() !== '') return error.trim()
  if (error !== null && typeof error === 'object') {
    const rec = error as { readonly message?: unknown; readonly detail?: unknown; readonly code?: unknown }
    if (typeof rec.message === 'string' && rec.message.trim() !== '') return rec.message.trim()
    if (typeof rec.detail === 'string' && rec.detail.trim() !== '') return rec.detail.trim()
    if (typeof rec.code === 'string' && rec.code.trim() !== '') return rec.code.trim()
  }
  return 'The agent could not complete this reply.'
}

/** What people in the room read for a failure class; the provider's own text stays in the agent's Session. */
const FAILURE_SENTENCES: Readonly<Record<string, string>> = {
  QUOTA: 'The model account has no balance left.',
  ACCOUNT_QUOTA: 'The model account has no balance left.',
  AUTH: 'The model service refused the API key.',
  MISSING_CREDENTIAL: 'There is no API key for the model yet.',
  INVALID_CREDENTIAL: 'There is no API key for the model yet.',
  UNKNOWN_MODEL: 'The chosen model is not available.',
  NO_ADAPTER: 'The chosen model is not available.',
  CONTEXT_WINDOW_EXCEEDED: 'The conversation is too long for the model.',
  TRANSPORT: 'The model service cannot be reached.',
  TIMEOUT: 'The model service cannot be reached.',
  STREAM_CLOSED: 'The model service cannot be reached.',
  LLM_STREAM_IDLE_TIMEOUT: 'The model service cannot be reached.',
  RATE_LIMIT: 'The model service is busy.',
  SERVER: 'The model service had a problem.',
  EMPTY_RESPONSE: 'The model service had a problem.',
  MALFORMED_RESPONSE: 'The model service had a problem.',
}

/** Word a failed turn: one sentence and the stable code for a known class, otherwise the reported text. */
function formatTurnErrorNotice(error: unknown): string {
  const code = error !== null && typeof error === 'object' && 'code' in error && typeof error.code === 'string' ? error.code : ''
  const sentence = Object.hasOwn(FAILURE_SENTENCES, code) ? FAILURE_SENTENCES[code] : undefined
  return `Unable to reply: ${sentence === undefined ? formatErrorDetail(error) : `${sentence} (${code})`}`
}

/** How the round sees the end of a turn, from the kind of its `turn/end` reason and the cause of an abort. */
function turnOutcomeOf(kind: string | undefined, cause: string | undefined): TurnOutcome {
  switch (kind) {
    case 'error':
    case 'max-steps':
    case 'step-cap':
      return { phase: 'failed', reason: 'model-failed' }
    case 'blocked':
      return { phase: 'failed', reason: 'not-allowed' }
    case 'aborted':
      return cause === 'disposed'
        ? { phase: 'interrupted', reason: 'process-lost' }
        : { phase: 'stopped', reason: 'person-stopped' }
    case 'interrupted':
      return { phase: 'interrupted', reason: 'process-lost' }
    default:
      return { phase: 'done' }
  }
}

function formatNonCompleteTurnNotice(kind: string): string | undefined {
  switch (kind) {
    case 'max-steps':
      return 'Stopped after reaching the maximum number of steps before finishing the reply.'
    case 'aborted':
      return 'Reply was cancelled before completion.'
    case 'interrupted':
      return 'Reply was interrupted before completion.'
    default:
      return undefined
  }
}

function truncateSummary(text: string): string {
  const singleLine = text.replace(/\s+/gu, ' ').trim()
  if (singleLine.length <= MAX_SUMMARY_CHARS) return singleLine
  return `${singleLine.slice(0, MAX_SUMMARY_CHARS - 1)}…`
}

function summarizeDeliverablesEvent(data: unknown): string | undefined {
  if (data === null || typeof data !== 'object') return undefined
  const rec = data as {
    readonly summary?: unknown
    readonly files?: unknown
  }
  if (typeof rec.summary === 'string' && rec.summary.trim() !== '') {
    return truncateSummary(rec.summary)
  }
  if (Array.isArray(rec.files) && rec.files.length > 0) {
    const files: readonly { readonly path?: unknown; readonly title?: unknown }[] = rec.files
    const labels = files
      .map(file => typeof file.title === 'string' && file.title.trim() !== ''
        ? file.title.trim()
        : typeof file.path === 'string' && file.path.trim() !== ''
          ? file.path.trim()
          : '')
      .filter(label => label !== '')
    if (labels.length > 0) return truncateSummary(`Presented deliverables: ${labels.join(', ')}`)
  }
  return undefined
}

function summarizeToolResult(
  toolName: string | undefined,
  data: { readonly message?: { readonly content?: unknown }; readonly meta?: unknown } | undefined,
): string | undefined {
  if (data?.meta !== null && typeof data?.meta === 'object' && 'summary' in data.meta) {
    const summary = (data.meta as { readonly summary?: unknown }).summary
    if (typeof summary === 'string' && summary.trim() !== '') {
      return truncateSummary(toolName === undefined || toolName === 'present' ? summary : `${toolName}: ${summary}`)
    }
  }
  const text = extractAssistantText(data?.message)
  if (text === '') return undefined
  const firstLine = text.split('\n').map(line => line.trim()).find(line => line !== '') ?? ''
  if (firstLine === '') return undefined
  return truncateSummary(toolName === undefined || toolName === 'present' ? firstLine : `Completed ${toolName}: ${firstLine}`)
}

function trimPartialText(text: string): string {
  if (text.length <= MAX_PARTIAL_TEXT_CHARS) return text
  return text.slice(text.length - MAX_PARTIAL_TEXT_CHARS)
}

function extractStreamDelta(data: unknown): string {
  if (typeof data === 'string') return data
  if (data === null || typeof data !== 'object') return ''
  const rec = data as {
    readonly delta?: unknown
    readonly text?: unknown
    readonly chunk?: { readonly type?: unknown; readonly text?: unknown } | null
  }
  if (typeof rec.delta === 'string') return rec.delta
  if (typeof rec.text === 'string') return rec.text
  if (rec.chunk !== null && typeof rec.chunk === 'object' && rec.chunk.type === 'text-delta' && typeof rec.chunk.text === 'string') {
    return rec.chunk.text
  }
  return ''
}

function extractToolName(data: unknown): string | undefined {
  if (data === null || typeof data !== 'object') return undefined
  const rec = data as { readonly name?: unknown; readonly toolName?: unknown }
  if (typeof rec.name === 'string' && rec.name.trim() !== '') return rec.name.trim()
  if (typeof rec.toolName === 'string' && rec.toolName.trim() !== '') return rec.toolName.trim()
  return undefined
}

/**
 * Subscribe to Resident `chat:<channelId>` session, stream, agent status, and Human Inbox events, posting
 * replies, deliverable/tool summaries, approval notices, and error notices back into `spaceChat`,
 * and publishing live `typingAgents` and `liveActivities`.
 * @param ctx - Host context emitting `session/event`, `agent/assistant-stream`, `agent/status`, and `agent/disposed`.
 * @param c - communication context.
 * @returns handle exposing `typingAgents`, `liveActivities`, `trackDelivery`, and `dispose`.
 */
export function createChatReplyBridge(ctx: Context, c: CommsContext): ChatReplyBridge {
  const sessionRoutes = new Map<string, ChatSessionRoute>()
  const typingByChannel = new Map<string, Set<string>>()
  const activitiesByChannel = new Map<string, Map<string, GroupLiveActivity>>()
  const debounceTimers = new Map<string, ReturnType<typeof setTimeout>>()
  const turnStates = new Map<string, ActiveTurnState>()
  const pendingPosts = new Map<string, Promise<void>>()
  /** Turns begun per Session, so that the end of an earlier turn never settles a later one. */
  const turnsBegun = new Map<string, number>()
  const postedKeys = new Set<string>()
  let disposed = false

  const ensureTurnState = (sessionId: string): ActiveTurnState => {
    let state = turnStates.get(sessionId)
    if (state === undefined) {
      state = {
        postedText: false,
        presentedSummary: undefined,
        lastToolSummary: undefined,
        toolCallsCount: 0,
        successfulTools: [],
        bufferedTexts: [],
        toolNamesByCallId: new Map(),
        inFlightCalls: new Map(),
        traceSteps: [],
        collaboratingResidents: new Set(),
      }
      turnStates.set(sessionId, state)
    }
    return state
  }

  const syncLiveTraceSteps = (channelId: ChannelId, resident: ResidentId, state: ActiveTurnState, patch?: Partial<Pick<GroupLiveActivity, 'phase' | 'currentToolLabel'>>): void => {
    const liveSteps: ChatTraceStep[] = [...state.traceSteps]
    for (const active of state.inFlightCalls.values()) {
      if (liveSteps.length >= MAX_TRACE_STEPS_PER_MESSAGE) break
      liveSteps.push({
        tool: active.tool,
        ...(active.entityUris.length === 0 ? {} : { entityUris: active.entityUris }),
      })
    }
    const existing = activitiesByChannel.get(channelId)?.get(resident)
    const phase = patch?.phase ?? existing?.phase ?? 'thinking'
    const currentToolLabel = patch && 'currentToolLabel' in patch
      ? patch.currentToolLabel
      : existing?.currentToolLabel
    setLiveActivity(
      channelId,
      resident,
      {
        phase,
        ...(currentToolLabel === undefined ? {} : { currentToolLabel }),
        ...(liveSteps.length === 0 ? {} : { traceSteps: liveSteps }),
      },
      'immediate',
    )
  }

  const rememberKey = (key: string): boolean => {
    if (postedKeys.has(key)) return false
    postedKeys.add(key)
    if (postedKeys.size > MAX_POSTED_KEYS) {
      const oldest = postedKeys.values().next().value
      if (oldest !== undefined) postedKeys.delete(oldest)
    }
    return true
  }

  const resolveRoute = (sessionId: string): ChatSessionRoute | undefined => {
    const cached = sessionRoutes.get(sessionId)
    if (cached !== undefined) return cached
    if (typeof c.residents.threads !== 'function') return undefined
    for (const resident of c.residents.list()) {
      for (const thread of c.residents.threads(resident.id)) {
        if (thread.sessionId !== sessionId) continue
        if (!thread.topicKey.startsWith(CHAT_TOPIC_PREFIX)) return undefined
        const channelId = ChannelId(thread.topicKey.slice(CHAT_TOPIC_PREFIX.length))
        const route: ChatSessionRoute = { resident: resident.id, channelId }
        sessionRoutes.set(sessionId, route)
        return route
      }
    }
    return undefined
  }

  const cancelDebounce = (channelId: string): void => {
    const timer = debounceTimers.get(channelId)
    if (timer !== undefined) {
      clearTimeout(timer)
      debounceTimers.delete(channelId)
    }
  }

  const announceGroup = (channelId: ChannelId, resident: ResidentId): void => {
    if (disposed) return
    const channel = c.chat.channel(channelId, { kind: 'agent', resident })
    if (channel === undefined) return
    const patch = bumpPatch(c, GROUP_KIND, channelId)
    for (const space of spacesOf(c, channel.members)) {
      c.workspace.announce(space, [patch])
    }
  }

  const announceGroupImmediate = (channelId: ChannelId, resident: ResidentId): void => {
    cancelDebounce(channelId)
    announceGroup(channelId, resident)
  }

  const scheduleAnnounceGroup = (channelId: ChannelId, resident: ResidentId): void => {
    if (disposed || debounceTimers.has(channelId)) return
    const timer = setTimeout(() => {
      debounceTimers.delete(channelId)
      announceGroup(channelId, resident)
    }, STREAM_DEBOUNCE_MS)
    debounceTimers.set(channelId, timer)
  }

  const updateTyping = (channelId: ChannelId, resident: ResidentId, active: boolean): boolean => {
    const current = typingByChannel.get(channelId)
    if (active) {
      if (current?.has(resident) === true) return false
      const next = current ?? new Set<string>()
      next.add(resident)
      typingByChannel.set(channelId, next)
      return true
    }
    if (current === undefined || !current.has(resident)) return false
    current.delete(resident)
    if (current.size === 0) typingByChannel.delete(channelId)
    return true
  }

  const setTyping = (channelId: ChannelId, resident: ResidentId, active: boolean): void => {
    if (updateTyping(channelId, resident, active)) {
      announceGroupImmediate(channelId, resident)
    }
  }

  const setLiveActivity = (
    channelId: ChannelId,
    resident: ResidentId,
    patch: {
      readonly phase: GroupLiveActivityPhase
      readonly currentToolLabel?: string
      readonly partialText?: string
      readonly waveId?: string
      readonly stepTitle?: string
      readonly traceSteps?: readonly ChatTraceStep[]
    },
    mode: 'immediate' | 'debounced',
  ): void => {
    const byResident = activitiesByChannel.get(channelId) ?? new Map<string, GroupLiveActivity>()
    const existing = byResident.get(resident)
    const now = c.now()
    const traceSteps = patch.traceSteps ?? existing?.traceSteps
    const next: GroupLiveActivity = {
      agentId: resident,
      agentName: nameOf(c, resident),
      phase: patch.phase,
      ...(patch.currentToolLabel === undefined ? {} : { currentToolLabel: patch.currentToolLabel }),
      ...(patch.partialText === undefined ? {} : { partialText: patch.partialText }),
      ...(patch.waveId === undefined ? {} : { waveId: patch.waveId }),
      ...(patch.stepTitle === undefined ? {} : { stepTitle: patch.stepTitle }),
      ...(traceSteps === undefined || traceSteps.length === 0 ? {} : { traceSteps }),
      startedAt: existing?.startedAt ?? now,
      updatedAt: now,
    }
    byResident.set(resident, next)
    activitiesByChannel.set(channelId, byResident)
    if (mode === 'debounced') scheduleAnnounceGroup(channelId, resident)
    else announceGroupImmediate(channelId, resident)
  }

  const removeLiveActivity = (channelId: ChannelId, resident: ResidentId): boolean => {
    const byResident = activitiesByChannel.get(channelId)
    if (byResident === undefined || !byResident.has(resident)) return false
    byResident.delete(resident)
    if (byResident.size === 0) activitiesByChannel.delete(channelId)
    return true
  }

  const clearResidentProgress = (channelId: ChannelId, resident: ResidentId, clearTypingFlag: boolean): void => {
    const activityRemoved = removeLiveActivity(channelId, resident)
    const typingChanged = clearTypingFlag && updateTyping(channelId, resident, false)
    const hadTimer = debounceTimers.has(channelId)
    if (activityRemoved || typingChanged || hadTimer) {
      announceGroupImmediate(channelId, resident)
    }
  }

  const appendPartialDelta = (channelId: ChannelId, resident: ResidentId, delta: string): void => {
    if (delta === '') return
    const existing = activitiesByChannel.get(channelId)?.get(resident)?.partialText ?? ''
    const partialText = trimPartialText(`${existing}${delta}`)
    updateTyping(channelId, resident, true)
    setLiveActivity(channelId, resident, { phase: 'streaming', partialText }, 'debounced')
  }

  const handoffsByChannel = new Map<string, { hops: number; readonly visited: Set<string> }>()

  const resolvePeerAgentMentions = (channelId: ChannelId, selfResident: ResidentId, text: string): ResidentId[] => {
    const masked = maskQuotedAndCode(text)
    if (!masked.includes('@')) return []
    const channel = c.chat.channel(channelId, { kind: 'agent', resident: selfResident })
    if (channel === undefined || channel.scope.kind !== 'group') return []
    const eligible = new Map<string, ResidentId>()
    const candidates: { readonly id: ResidentId; readonly alias: string; readonly lower: string }[] = []
    for (const member of channel.members) {
      if (member.kind !== 'agent' || member.resident === selfResident || isRetired(c, member.resident)) continue
      eligible.set(member.resident, member.resident)
      const displayName = c.residents.get(member.resident)?.name.trim()
      if (displayName !== undefined && displayName !== '') {
        candidates.push({ id: member.resident, alias: displayName, lower: displayName.toLowerCase() })
      }
      candidates.push({ id: member.resident, alias: member.resident, lower: member.resident.toLowerCase() })
    }
    if (eligible.size === 0) return []
    candidates.sort((left, right) => right.alias.length - left.alias.length)
    const found: ResidentId[] = []
    const seen = new Set<string>()
    for (const match of masked.matchAll(PEER_MENTION_AT)) {
      const rest = masked.slice(match.index + match[0].length)
      const typed = /^agent:(\S+)/u.exec(rest)
      if (typed?.[1] !== undefined) {
        const clean = typed[1].replace(PEER_TRAILING_PUNCT, '')
        const resident = eligible.get(typed[1]) ?? eligible.get(clean)
        if (resident !== undefined && !seen.has(resident)) {
          seen.add(resident)
          found.push(resident)
        }
        continue
      }
      const restLower = rest.toLowerCase()
      for (const candidate of candidates) {
        if (!restLower.startsWith(candidate.lower)) continue
        const nextChar = rest.charAt(candidate.alias.length)
        const endsAscii = /[A-Za-z0-9_]$/u.test(candidate.alias)
        if (endsAscii && /[A-Za-z0-9_-]/u.test(nextChar)) continue
        if (!seen.has(candidate.id)) {
          seen.add(candidate.id)
          found.push(candidate.id)
        }
        break
      }
    }
    return found
  }

  const trackPendingPost = (sessionId: string, work: Promise<void>): void => {
    const previous = pendingPosts.get(sessionId)
    const chained = (previous === undefined ? work : previous.then(() => work, () => work)).finally(() => {
      if (pendingPosts.get(sessionId) === chained) pendingPosts.delete(sessionId)
    })
    pendingPosts.set(sessionId, chained)
  }

  const postAgentReply = async (
    resident: ResidentId,
    channelId: ChannelId,
    content: string,
    refs: readonly ChatRef[] = [],
    traceSteps?: readonly ChatTraceStep[],
  ): Promise<void> => {
    if (disposed || (content.trim() === '' && refs.length === 0)) return
    try {
      const isErrorNotice = TRANSIENT_ERROR_NOTICE.test(content.trim())
      const mentionedPeers = !isErrorNotice
        ? resolvePeerAgentMentions(channelId, resident, content)
        : []

      let legacyHandoffTargets: ResidentId[] = []
      if (c.floorController === undefined && mentionedPeers.length > 0) {
        let state = handoffsByChannel.get(channelId)
        if (state === undefined) {
          state = { hops: 0, visited: new Set<string>() }
          handoffsByChannel.set(channelId, state)
        }
        if (state.hops < MAX_PEER_HANDOFF_HOPS) {
          const eligiblePeers = mentionedPeers
            .filter(peer => peer !== resident && !state.visited.has(peer))
            .slice(0, MAX_PEERS_PER_HANDOFF)
          if (eligiblePeers.length > 0) {
            state.hops += 1
            state.visited.add(resident)
            for (const peer of eligiblePeers) state.visited.add(peer)
            legacyHandoffTargets = eligiblePeers
          }
        }
      }

      const validTraceSteps = traceSteps !== undefined && traceSteps.length > 0 ? traceSteps : undefined
      const posted = c.chat instanceof SpaceChat
        ? await c.chat.postMessage({ kind: 'agent', resident }, {
          channelId,
          content,
          ...(refs.length === 0 ? {} : { refs }),
          ...(validTraceSteps === undefined ? {} : { traceSteps: validTraceSteps }),
          ...(legacyHandoffTargets.length > 0 ? { route: legacyHandoffTargets } : { deliver: false }),
        })
        : await c.chat.postMessage({ kind: 'agent', resident }, {
          channelId,
          content,
          ...(refs.length === 0 ? {} : { refs }),
          ...(validTraceSteps === undefined ? {} : { traceSteps: validTraceSteps }),
          ...(legacyHandoffTargets.length > 0 ? { route: legacyHandoffTargets } : {}),
        })

      if (!isErrorNotice) {
        lookupCollabCoordinator(c.workspace)?.observeAgentMessage(channelId, resident, content)
      }

      for (const delivery of posted.deliveries) {
        if (delivery.status === 'delivered') {
          sessionRoutes.set(delivery.sessionId, { resident: delivery.resident, channelId })
          c.onDelivered?.(channelId, delivery.resident, delivery.sessionId)
        }
      }

      if (c.floorController !== undefined && mentionedPeers.length > 0) {
        c.floorController.enqueuePeerHandoffs(channelId, resident, posted.message.id, mentionedPeers)
      }
    } catch (error: unknown) {
      ctx.logger.warn(`workspace-comms: failed to post agent reply to ${channelId}: ${String(error)}`)
    }
  }

  /** Run `work` once the replies of this Session are posted, so a hand-over they name is known first. */
  const afterPosts = (sessionId: string, work: () => void): void => {
    const pending = pendingPosts.get(sessionId)
    if (pending !== undefined) void pending.finally(work)
    else work()
  }

  /** Report the end of the turn current now to the round, unless the Session began another one meanwhile. */
  const floorSettler = (sessionId: string, route: ChatSessionRoute, outcome: TurnOutcome): () => void => {
    const turn = turnsBegun.get(sessionId)
    return () => {
      if (turnsBegun.get(sessionId) !== turn) return
      c.floorController?.onAgentTurnSettled(sessionId, route.channelId, route.resident, outcome)
    }
  }

  const settleFloor = (sessionId: string, route: ChatSessionRoute, outcome: TurnOutcome): void => {
    afterPosts(sessionId, floorSettler(sessionId, route, outcome))
  }

  const settleFloorAndMission = (sessionId: string, route: ChatSessionRoute, outcome: TurnOutcome): void => {
    const settle = floorSettler(sessionId, route, outcome)
    afterPosts(sessionId, () => {
      settle()
      if (c.missionScheduler?.blackboard(route.channelId)?.status === 'running') {
        void c.missionScheduler.advanceAfterPublish(route.channelId)
      }
    })
  }

  const onSessionEvent = (session: Session, event: SessionEvent): void => {
    if (disposed) return
    const route = resolveRoute(session.id)
    if (route === undefined) return
    const eventType = event.type as string
    if (eventType === 'turn/start') {
      turnsBegun.set(session.id, (turnsBegun.get(session.id) ?? 0) + 1)
      turnStates.set(session.id, {
        postedText: false,
        presentedSummary: undefined,
        lastToolSummary: undefined,
        toolCallsCount: 0,
        successfulTools: [],
        bufferedTexts: [],
        toolNamesByCallId: new Map(),
        inFlightCalls: new Map(),
        traceSteps: [],
        collaboratingResidents: new Set(),
      })
      updateTyping(route.channelId, route.resident, true)
      setLiveActivity(route.channelId, route.resident, { phase: 'thinking' }, 'immediate')
      return
    }
    if (eventType === 'assistant/delta' || eventType === 'assistant/stream' || eventType === 'assistant/chunk') {
      appendPartialDelta(route.channelId, route.resident, extractStreamDelta(event.data))
      return
    }
    if (eventType === 'assistant/message') {
      const data = event.data as { readonly message?: { readonly id?: string; readonly content?: unknown } } | undefined
      const text = extractAssistantText(data?.message)
      if (text === '') return
      const state = ensureTurnState(session.id)
      // Keep the live activity mounted in 'thinking' phase (clearing only partialText) until turn/end
      // so intermediate tool calls never blink out the Agent Cluster.
      syncLiveTraceSteps(route.channelId, route.resident, state, { phase: 'thinking' })
      if (isPassReply(text)) {
        state.postedText = true
        return
      }
      if (c.missionScheduler?.shouldBufferTurn(route.channelId, route.resident) === true) {
        state.bufferedTexts.push(text)
        return
      }
      state.postedText = true
      const msgId = typeof data?.message?.id === 'string' && data.message.id !== '' ? data.message.id : String(event.seq)
      if (!rememberKey(`${session.id}:msg:${msgId}`)) return
      const turn = `${session.id}:${turnsBegun.get(session.id) ?? 0}`
      if (c.floorController !== undefined && !c.floorController.canPostReply(route.channelId, route.resident, text, turn)) {
        return
      }
      const attachedTraceSteps = state.traceSteps.length > 0 ? state.traceSteps.splice(0, state.traceSteps.length) : undefined
      trackPendingPost(session.id, postAgentReply(route.resident, route.channelId, text, [], attachedTraceSteps))
      return
    }
    if (eventType === 'tool/start' || eventType === 'tool/call') {
      const data = event.data as
        | {
          readonly callId?: unknown
          readonly name?: unknown
          readonly toolName?: unknown
          readonly arguments?: unknown
        }
        | undefined
      const toolName = extractToolName(data)
      const state = ensureTurnState(session.id)
      state.toolCallsCount += 1
      const callId = typeof data?.callId === 'string' ? data.callId : `call-${state.toolCallsCount}`
      if (toolName !== undefined) {
        state.toolNamesByCallId.set(callId, toolName)
        state.inFlightCalls.set(callId, {
          tool: toolName,
          startedAt: typeof event.time === 'number' && event.time > 0 ? event.time : Date.now(),
          entityUris: extractOrsusUris(data?.arguments ?? data),
        })
      }
      updateTyping(route.channelId, route.resident, true)
      syncLiveTraceSteps(
        route.channelId,
        route.resident,
        state,
        { phase: 'tool', ...(toolName === undefined ? {} : { currentToolLabel: toolName }) },
      )
      return
    }
    if (eventType === 'deliverables/presented') {
      const summary = summarizeDeliverablesEvent(event.data)
      const state = ensureTurnState(session.id)
      if (summary !== undefined) state.presentedSummary = summary
      if (state.traceSteps.length < MAX_TRACE_STEPS_PER_MESSAGE) {
        const uris = extractOrsusUris(event.data)
        state.traceSteps.push({
          tool: 'present',
          ...(summary === undefined ? {} : { summary }),
          ...(uris.length === 0 ? {} : { entityUris: uris }),
          status: 'done',
        })
        syncLiveTraceSteps(route.channelId, route.resident, state)
      }
      return
    }
    if (eventType === 'tool/result' || eventType === 'tool/end') {
      if (eventType === 'tool/result') {
        const data = event.data as {
          readonly name?: unknown
          readonly meta?: unknown
          readonly message?: { readonly toolCallId?: unknown; readonly content?: unknown; readonly isError?: unknown }
        } | undefined
        const state = ensureTurnState(session.id)
        const callId = typeof data?.message?.toolCallId === 'string' ? data.message.toolCallId : undefined
        const inFlight = callId === undefined ? undefined : state.inFlightCalls.get(callId)
        if (callId !== undefined) state.inFlightCalls.delete(callId)
        const toolName = typeof data?.name === 'string'
          ? data.name
          : inFlight?.tool ?? (callId === undefined ? undefined : state.toolNamesByCallId.get(callId))
        const isError = data?.message?.isError === true
        const summary = summarizeToolResult(toolName, data)
        if (!isError) {
          if (toolName !== undefined) {
            state.successfulTools.push(toolName)
            c.missionScheduler?.observeToolResult(session.id, route.channelId, route.resident, toolName, data)
          }
          if (summary !== undefined) {
            if (toolName === 'present') state.presentedSummary = summary
            else state.lastToolSummary = summary
          }
        }
        if (toolName !== undefined && state.traceSteps.length < MAX_TRACE_STEPS_PER_MESSAGE) {
          const nowMs = typeof event.time === 'number' && event.time > 0 ? event.time : Date.now()
          const durationMs = inFlight !== undefined && nowMs >= inFlight.startedAt ? nowMs - inFlight.startedAt : undefined
          const uriSet = new Set<string>(inFlight?.entityUris ?? [])
          extractOrsusUris(data?.meta, uriSet)
          extractOrsusUris(data?.message?.content, uriSet)
          const workRef = extractWorkSessionRef(data?.meta) ?? extractWorkSessionRef(data)
          const collaborators = [...state.collaboratingResidents]
          state.traceSteps.push({
            tool: toolName,
            ...(summary === undefined ? {} : { summary }),
            ...(uriSet.size === 0 ? {} : { entityUris: [...uriSet] }),
            ...(durationMs === undefined ? {} : { durationMs }),
            ...(collaborators.length === 0 ? {} : { collaboratingResidents: collaborators }),
            ...(workRef === undefined ? {} : workRef),
            status: isError ? 'error' : 'done',
          })
        }
        syncLiveTraceSteps(route.channelId, route.resident, state, { phase: 'thinking' })
        return
      }
      setLiveActivity(route.channelId, route.resident, { phase: 'thinking' }, 'immediate')
      return
    }
    if (eventType === 'turn/end') {
      clearResidentProgress(route.channelId, route.resident, true)
      const state = turnStates.get(session.id)
      turnStates.delete(session.id)
      const data = event.data as {
        readonly turn?: number
        readonly reason?: { readonly kind?: string; readonly error?: unknown; readonly reason?: { readonly kind?: string } }
      } | undefined
      const kind = data?.reason?.kind
      const outcome = turnOutcomeOf(kind, data?.reason?.reason?.kind)
      const settle = (): void => { settleFloorAndMission(session.id, route, outcome) }
      if (kind === 'error') {
        const turnKey = `${session.id}:err:${data?.turn ?? event.seq}`
        const notice = formatTurnErrorNotice(data?.reason?.error)
        c.missionScheduler?.handleTurnFailed(session.id, route.channelId, route.resident, notice)
        if (rememberKey(turnKey)) {
          trackPendingPost(session.id, postAgentReply(route.resident, route.channelId, notice))
        }
        settle()
        return
      }
      if (kind !== undefined) {
        const nonCompleteNotice = formatNonCompleteTurnNotice(kind)
        if (nonCompleteNotice !== undefined) {
          c.missionScheduler?.handleTurnFailed(session.id, route.channelId, route.resident, nonCompleteNotice)
          const noticeKey = `${session.id}:end:${data?.turn ?? event.seq}`
          if (rememberKey(noticeKey)) {
            trackPendingPost(session.id, postAgentReply(route.resident, route.channelId, nonCompleteNotice))
          }
          settle()
          return
        }
      }
      if ((kind === 'completed' || kind === 'complete')
        && c.missionScheduler?.blackboard(route.channelId)?.status === 'running'
        && c.missionScheduler.shouldBufferTurn(route.channelId, route.resident)) {
        const candidateText = (state?.bufferedTexts.at(-1) ?? state?.presentedSummary ?? state?.lastToolSummary ?? '').trim()
        const researchToolsAvailable = (ctx.get('tools')?.schemas() ?? []).some(
          schema => schema.name === 'web_search' || schema.name === 'web_fetch' || schema.name.startsWith('scholar'),
        )
        const settleWork = c.missionScheduler.handleTurnSettled(
          session.id,
          route.channelId,
          route.resident,
          candidateText,
          {
            toolCallsCount: state?.toolCallsCount ?? 0,
            successfulTools: state?.successfulTools ?? [],
            researchToolsAvailable,
            turnArtifacts: [],
          },
        ).then(async (settlement) => {
          if (settlement.action === 'publish') {
            const attached = state !== undefined && state.traceSteps.length > 0 ? [...state.traceSteps] : undefined
            await postAgentReply(route.resident, route.channelId, settlement.text, settlement.refs, attached)
            await c.missionScheduler?.advanceAfterPublish(route.channelId)
          }
        })
        trackPendingPost(session.id, settleWork)
        settleFloor(session.id, route, outcome)
        return
      }
      if ((kind === 'completed' || kind === 'complete') && state !== undefined && !state.postedText) {
        const fallback = state.presentedSummary ?? state.lastToolSummary
        if (fallback !== undefined && rememberKey(`${session.id}:summary:${data?.turn ?? event.seq}`)) {
          const attached = state.traceSteps.length > 0 ? [...state.traceSteps] : undefined
          trackPendingPost(session.id, postAgentReply(route.resident, route.channelId, fallback, [], attached))
        }
      }
      if ((kind === 'completed' || kind === 'complete')
        && c.missionScheduler?.blackboard(route.channelId)?.status === 'running') {
        const candidateText = state?.presentedSummary ?? state?.lastToolSummary ?? ''
        const settleWork = c.missionScheduler.handleTurnSettled(
          session.id,
          route.channelId,
          route.resident,
          candidateText,
          {
            toolCallsCount: state?.toolCallsCount ?? 0,
            successfulTools: state?.successfulTools ?? [],
            researchToolsAvailable: false,
            turnArtifacts: [],
          },
        ).then(async () => {
          await c.missionScheduler?.advanceAfterPublish(route.channelId)
        })
        trackPendingPost(session.id, settleWork)
        settleFloor(session.id, route, outcome)
        return
      }
      settle()
      return
    }
    if (eventType === 'turn/error') {
      clearResidentProgress(route.channelId, route.resident, true)
      turnStates.delete(session.id)
      const data = event.data as { readonly turn?: number; readonly error?: unknown; readonly message?: unknown } | undefined
      const turnKey = `${session.id}:err:${data?.turn ?? event.seq}`
      const notice = formatTurnErrorNotice(data?.error ?? data?.message)
      c.missionScheduler?.handleTurnFailed(session.id, route.channelId, route.resident, notice)
      if (rememberKey(turnKey)) {
        trackPendingPost(session.id, postAgentReply(route.resident, route.channelId, notice))
      }
      settleFloorAndMission(session.id, route, { phase: 'failed', reason: 'model-failed' })
    }
  }

  const onAssistantStream = ({ agent, frame }: { readonly agent: Agent; readonly frame: AssistantStreamFrame }): void => {
    if (disposed) return
    const route = resolveRoute(agent.id)
    if (route === undefined) return
    if (frame.type === 'start') {
      const existing = activitiesByChannel.get(route.channelId)?.get(route.resident)
      if (existing === undefined) {
        updateTyping(route.channelId, route.resident, true)
        setLiveActivity(route.channelId, route.resident, { phase: 'thinking' }, 'debounced')
      }
      return
    }
    if (frame.type === 'chunk') {
      if (frame.chunk.type === 'text-delta') {
        appendPartialDelta(route.channelId, route.resident, frame.chunk.text)
        return
      }
      if (frame.chunk.type === 'reasoning-delta') {
        const existing = activitiesByChannel.get(route.channelId)?.get(route.resident)
        if (existing?.phase !== 'streaming') {
          updateTyping(route.channelId, route.resident, true)
          setLiveActivity(route.channelId, route.resident, { phase: 'thinking' }, 'debounced')
        }
        return
      }
      if (frame.chunk.type === 'tool-call-delta' && typeof frame.chunk.name === 'string' && frame.chunk.name.trim() !== '') {
        updateTyping(route.channelId, route.resident, true)
        setLiveActivity(
          route.channelId,
          route.resident,
          { phase: 'tool', currentToolLabel: frame.chunk.name.trim() },
          'immediate',
        )
      }
      return
    }
    if (frame.outcome.kind === 'abandoned') {
      clearResidentProgress(route.channelId, route.resident, false)
    }
  }

  const routesForInboxItem = (item: InboxChange['item']): ChatSessionRoute[] => {
    const routes: ChatSessionRoute[] = []
    const toolSessionId = item.toolCall?.sessionId
    if (typeof toolSessionId === 'string' && toolSessionId !== '') {
      const matched = resolveRoute(toolSessionId)
      if (matched !== undefined) routes.push(matched)
      // A subagent Session belongs to the conversation of its parent. Another Session of the same Agent does not.
      else {
        for (const [sessionId, route] of sessionRoutes) {
          if (isSessionWithin(ctx, toolSessionId, sessionId)) routes.push(route)
        }
      }
    } else if (item.from.kind === 'agent') {
      const resident = item.from.resident
      const typingRoutes: ChatSessionRoute[] = []
      for (const [channelId, typing] of typingByChannel.entries()) {
        if (typing.has(resident)) typingRoutes.push({ resident, channelId: ChannelId(channelId) })
      }
      routes.push(...typingRoutes)
      if (typingRoutes.length === 0) {
        for (const route of sessionRoutes.values()) {
          if (route.resident === resident && !routes.some(existing => existing.channelId === route.channelId)) {
            routes.push(route)
          }
        }
      }
    }
    return routes
  }

  const onInboxChange = (change: InboxChange): void => {
    if (disposed) return
    const { item } = change
    if (change.type === 'posted') {
      if ((item.kind !== 'approval' && item.kind !== 'draft' && item.kind !== 'proposal' && item.kind !== 'requisition') || item.state !== 'open') {
        return
      }
      for (const route of routesForInboxItem(item)) {
        // Clear typing indicator and publish waiting-approval telemetry so inline ChannelApprovalBar shows the pending request cleanly.
        updateTyping(route.channelId, route.resident, false)
        setLiveActivity(route.channelId, route.resident, { phase: 'waiting-approval' }, 'immediate')
      }
      return
    }
    if (change.type === 'decided') {
      const routes = routesForInboxItem(item)
      if (routes.length === 0) return
      if (item.state === 'approved') {
        for (const route of routes) {
          updateTyping(route.channelId, route.resident, true)
          setLiveActivity(route.channelId, route.resident, { phase: 'thinking' }, 'immediate')
        }
        const sessionId = item.toolCall?.sessionId
        const provider = inbox instanceof HumanInboxProvider ? inbox : undefined
        const settledByWaiter = provider?.wasSettledByWaiter(item.id) === true
        // When no live waiter resumed the call (and autonomy/human-inbox did not already claim it), wake the chat session cleanly.
        if (!settledByWaiter && sessionId !== undefined && ctx.get('autonomy' as string) === undefined && ctx.get('agents') !== undefined) {
          void wakeAfterApproval(ctx, item, { sessionId }).catch((error: unknown) => {
            ctx.logger.warn(`workspace-comms: waking chat session after approval '${item.id}' failed: ${String(error)}`)
          })
        }
      } else {
        for (const route of routes) {
          clearResidentProgress(route.channelId, route.resident, true)
          announceGroupImmediate(route.channelId, route.resident)
        }
      }
    }
  }

  const onAgentStatus = ({ agent, status }: { readonly agent: Agent; readonly status: AgentStatus }): void => {
    if (disposed) return
    const route = resolveRoute(agent.id)
    if (route === undefined) return
    if (status === 'running') {
      setTyping(route.channelId, route.resident, true)
      return
    }
    clearResidentProgress(route.channelId, route.resident, true)
  }

  const onAgentDisposed = ({ agent }: { readonly agent: Agent }): void => {
    const route = sessionRoutes.get(agent.id) ?? resolveRoute(agent.id)
    if (route !== undefined) clearResidentProgress(route.channelId, route.resident, true)
    sessionRoutes.delete(agent.id)
    turnStates.delete(agent.id)
  }

  const inbox = ctx.get('humanInbox') ?? c.inbox
  const stops: Array<() => void> = [
    ctx.on('session/event', onSessionEvent),
    ctx.on('agent/assistant-stream', onAssistantStream),
    ctx.on('agent/status', onAgentStatus),
    ctx.on('agent/disposed', onAgentDisposed),
  ]
  stops.push(inbox.onChange(onInboxChange))

  return {
    typingAgents(channelId: string): readonly string[] {
      const set = typingByChannel.get(channelId)
      return set === undefined ? [] : [...set].sort()
    },
    liveActivities(channelId: string): readonly GroupLiveActivity[] {
      const byResident = activitiesByChannel.get(channelId)
      if (byResident === undefined || byResident.size === 0) return []
      return [...byResident.values()].sort((left, right) => left.agentId.localeCompare(right.agentId))
    },
    trackDelivery(channelId: ChannelId, resident: ResidentId, sessionId: string): void {
      if (disposed) return
      sessionRoutes.set(sessionId, { resident, channelId })
    },
    resetChannelHandoffs(channelId: string): void {
      handoffsByChannel.delete(channelId)
    },
    awaitPendingReply(sessionId: string): Promise<void> | undefined {
      return pendingPosts.get(sessionId)
    },
    dispose(): void {
      disposed = true
      for (const timer of debounceTimers.values()) clearTimeout(timer)
      debounceTimers.clear()
      for (const stop of stops) stop()
      sessionRoutes.clear()
      typingByChannel.clear()
      activitiesByChannel.clear()
      turnStates.clear()
      pendingPosts.clear()
      turnsBegun.clear()
      postedKeys.clear()
      handoffsByChannel.clear()
    },
  }
}
