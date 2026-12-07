/**
 * Per-channel sequential floor controller and Grok Bot / OpenMausBot group-room mechanics:
 * quote/code-safe `@mention` & `@everyone` & `stop` parsing, `(pass)` suppression,
 * per-channel sequential 1-at-a-time speaking queue, bounded multi-turn peer `@mention`
 * dialogue (`RoomPostBudget` with duplicate suppression, pair cap, and ring-loop breaking),
 * sticky `lastAddressedAgent` continuity, and live `floorQueue` projection.
 * @module @moonweaveai/cantilune-experimental-workspace-comms/floor-controller
 */

import type { Context } from '@moonweaveai/cordis'
import type { MemberRef } from '@moonweaveai/cantilune-experimental-human-inbox'
import { ResidentId, TopicKey } from '@moonweaveai/cantilune-experimental-resident/types'
import {
  ChannelId, SpaceChat,
  type ChatDelivery, type ChatFloorState, type ChatMessageId,
} from '@moonweaveai/cantilune-experimental-space-chat'
import type { Session } from '@moonweaveai/cantilune-session'
import type { SessionEvent } from '@moonweaveai/cantilune-session/types'
import { bumpPatch, nameOf, spacesOf, type CommsContext } from './core.ts'
import { GROUP_KIND } from './groups.ts'
import type { GroupFloorQueue } from './types.ts'

const DUPLICATE_REPLY_WINDOW_MS = 60_000
const MAX_UNANSWERED_BOT_POSTS = 10
const MAX_PAIR_EXCHANGES = 3
const FLOOR_WATCHDOG_MS = 180_000
const WATCHDOG_PROGRESS_EVENTS: ReadonlySet<string> = new Set([
  'tool/start',
  'tool/call',
  'tool/result',
  'tool/end',
  'assistant/delta',
  'assistant/stream',
  'assistant/chunk',
])

interface OptionalApprovalListFace {
  listPending?(sessionId?: string): readonly unknown[]
}

function hasOpenApprovalForSession(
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
  const approval = (ctx as { get?(key: string): OptionalApprovalListFace | undefined }).get?.('approval')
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

const EVERYONE_PATTERN = /(?:^|(?<=[\s(（【「『,，.。!！?？:：;；]))@(?:everyone|all|所有人|全员|全体成员)(?=$|[\s)）】」』,，.。!！?？:：;；])/iu
const STOP_COMMAND_PATTERN = /^(?:\/?stop|\/?halt|\/?cancel|停止|停|别说了|暂停发言)[!！.。]*$/iu
const PASS_REPLY_PATTERN = /^\s*(?:\(\s*pass\s*\)|\[\s*pass\s*\]|（\s*pass\s*）|<pass>|NO_REPLY)\s*$/iu

/**
 * Mask fenced code blocks, Markdown blockquote lines, and inline backtick spans with equal-length
 * spaces so character offsets remain aligned while quoted or code `@mentions` and `stop` commands
 * never trigger room actions.
 * @param text - raw message content.
 * @returns masked string of identical length.
 */
export function maskQuotedAndCode(text: string): string {
  const blank = (segment: string): string => segment.replace(/[^\r\n]/gu, ' ')
  return text
    .replace(/```[\s\S]*?```/gu, blank)
    .replace(/^[ \t]*>.*$/gmu, blank)
    .replace(/`[^`\r\n]+`/gu, blank)
}

/**
 * Whether `text` explicitly addresses the entire room (`@everyone`, `@all`, `@所有人`, `@全员`, `@全体成员`)
 * outside quoted lines and code spans.
 * @param text - raw message content.
 * @returns true when a whole-room mention is present.
 */
export function addressesEveryone(text: string): boolean {
  return EVERYONE_PATTERN.test(maskQuotedAndCode(text))
}

/**
 * Whether `text` is a short, explicit human room-stop command (`stop`, `/stop`, `停止`, `别说了`, etc.)
 * outside quoted lines and code spans.
 * @param text - raw message content.
 * @returns true when the message instructs agents to stop speaking.
 */
export function isStopCommand(text: string): boolean {
  const masked = maskQuotedAndCode(text).trim()
  if (masked === '' || masked.length > 24) return false
  return STOP_COMMAND_PATTERN.test(masked)
}

/**
 * Whether an assistant reply is an explicit silence/pass token (`(pass)`, `[pass]`, `NO_REPLY`)
 * that should be suppressed from the room timeline while advancing the speaking floor cleanly.
 * @param text - raw assistant reply text.
 * @returns true when the reply should be suppressed.
 */
export function isPassReply(text: string): boolean {
  return PASS_REPLY_PATTERN.test(text)
}

/** Per-channel anti-loop, duplicate-suppression, and unanswered bot-turn budget (OpenMausBot `room-post-budget`). */
export class RoomPostBudget {
  private unansweredBotPosts = 0
  private readonly recentPosts = new Map<string, { readonly text: string; readonly at: number }>()
  private readonly pairCounts = new Map<string, number>()
  private readonly directedEdgeCounts = new Map<string, number>()
  private completedRings = 0
  private readonly recentSpeakers: string[] = []

  /** Reset all per-human-turn counters and speaker history when a human speaks. */
  onHumanTurn(): void {
    this.unansweredBotPosts = 0
    this.pairCounts.clear()
    this.directedEdgeCounts.clear()
    this.completedRings = 0
    this.recentSpeakers.length = 0
  }

  /**
   * Check whether an agent reply is non-duplicate within the 60-second window and record it.
   * @param agentId - posting resident id.
   * @param text - reply text.
   * @param now - current epoch milliseconds.
   * @returns false when the exact normalized reply was just posted by the same agent.
   */
  canPostReply(agentId: string, text: string, now: number): boolean {
    const normalized = text.replace(/\s+/gu, ' ').trim().toLowerCase()
    if (normalized === '') return false
    const previous = this.recentPosts.get(agentId)
    if (previous !== undefined && previous.text === normalized && now - previous.at < DUPLICATE_REPLY_WINDOW_MS) {
      return false
    }
    this.recentPosts.set(agentId, { text: normalized, at: now })
    return true
  }

  /**
   * Record that an agent finished speaking in the current human-initiated round.
   * @param agentId - resident id that spoke.
   */
  recordSpeaker(agentId: string): void {
    this.unansweredBotPosts += 1
    this.recentSpeakers.push(agentId)
    if (this.recentSpeakers.length > 16) this.recentSpeakers.shift()
  }

  private isThreeSpeakerCycle(fromAgentId: string, candidateId: string): boolean {
    const idx = this.recentSpeakers.lastIndexOf(candidateId)
    if (idx === -1) return false
    const cycle = this.recentSpeakers.slice(idx)
    if (cycle.at(-1) !== fromAgentId) cycle.push(fromAgentId)
    return new Set(cycle).size >= 3
  }

  /**
   * Detect whether handing off from `fromAgentId` to `candidateId` should be blocked as a loop:
   * allows returning to the round coordinator once (`C -> A -> B -> C` for synthesis), while blocking
   * repeating an already-traversed directed edge `from -> to` >= 2 times or closing a 2nd full loop.
   * @param fromAgentId - agent proposing the handoff.
   * @param candidateId - proposed next speaker.
   * @returns true when routing to `candidateId` would repeat a directed handoff edge or close a forbidden ring.
   */
  closesRing(fromAgentId: string, candidateId: string): boolean {
    const edgeKey = `${fromAgentId}\0${candidateId}`
    if ((this.directedEdgeCounts.get(edgeKey) ?? 0) >= 2) return true
    if (!this.isThreeSpeakerCycle(fromAgentId, candidateId)) return false
    const coordinator = this.recentSpeakers[0]
    if (candidateId === coordinator && this.completedRings === 0) return false
    return true
  }

  /**
   * Filter peer `@mention` handoff candidates against the unanswered bot-post cap, pair exchange cap,
   * directed handoff edge cap, and ring detector (allowing one synthesis return `C -> A -> B -> C`).
   * @param fromAgentId - agent proposing peer handoffs.
   * @param candidates - deduplicated candidate resident ids in mention order.
   * @returns accepted resident ids eligible to enter the sequential floor queue.
   */
  filterPeerHandoffs(fromAgentId: string, candidates: readonly string[]): string[] {
    if (this.unansweredBotPosts >= MAX_UNANSWERED_BOT_POSTS) return []
    const accepted: string[] = []
    for (const candidate of candidates) {
      if (candidate === fromAgentId) continue
      if (this.unansweredBotPosts + accepted.length >= MAX_UNANSWERED_BOT_POSTS) break
      if (this.closesRing(fromAgentId, candidate)) continue
      const pairKey = [fromAgentId, candidate].sort().join('\0')
      const count = this.pairCounts.get(pairKey) ?? 0
      if (count >= MAX_PAIR_EXCHANGES) continue
      const edgeKey = `${fromAgentId}\0${candidate}`
      const edgeCount = this.directedEdgeCounts.get(edgeKey) ?? 0
      if (edgeCount >= 2) continue
      this.pairCounts.set(pairKey, count + 1)
      this.directedEdgeCounts.set(edgeKey, edgeCount + 1)
      if (this.isThreeSpeakerCycle(fromAgentId, candidate)) {
        this.completedRings += 1
      }
      accepted.push(candidate)
    }
    return accepted
  }
}

interface QueuedFloorTurn {
  readonly resident: ResidentId
  readonly messageId: ChatMessageId
  readonly allowPass: boolean
}

interface ActiveSpeakerState {
  readonly resident: ResidentId
  readonly messageId: ChatMessageId
  readonly position: number
  readonly total: number
  readonly startedAt: number
  sessionId?: string | undefined
  timer?: ReturnType<typeof setTimeout> | undefined
}

interface ChannelFloorState {
  epoch: number
  active?: ActiveSpeakerState | undefined
  readonly queue: QueuedFloorTurn[]
  readonly completedInRound: string[]
  totalInRound: number
  sponsorHuman?: Extract<MemberRef, { kind: 'human' }> | undefined
  humanNames?: Readonly<Record<string, string>> | undefined
  lastAddressedAgent?: string | undefined
  readonly budget: RoomPostBudget
}

/** Input for starting a sequential human-initiated speaking round in a channel. */
export interface EnqueueFloorSequenceRequest {
  readonly channelId: ChannelId
  readonly messageId: ChatMessageId
  readonly residents: readonly ResidentId[]
  readonly sponsorHuman?: Extract<MemberRef, { kind: 'human' }> | undefined
  readonly humanNames?: Readonly<Record<string, string>> | undefined
  readonly allowPass?: boolean | undefined
  /** Optional callback invoked right before each resident's turn to sync permission presets. */
  readonly beforeDeliver?: ((resident: ResidentId) => void) | undefined
}

/** Live handle of the per-channel sequential floor controller. */
export interface FloorController {
  /**
   * Preempt any stale bot queue on `channelId`, start speaker #1 immediately, and queue speakers `2..N`
   * so agents speak strictly one at a time while reading prior teammates' replies.
   * @param request - target channel, stored trigger message id, ordered residents, and sponsorship metadata.
   * @returns delivery outcomes collected while launching the first reachable speaker.
   */
  enqueueSequence(request: EnqueueFloorSequenceRequest): Promise<readonly ChatDelivery[]>
  /**
   * Append bounded peer `@mention` follow-up speakers from an agent's reply onto the channel's floor queue.
   * @param channelId - channel where the agent posted.
   * @param fromResident - resident who authored the reply.
   * @param replyMessageId - stored message id of the agent's reply.
   * @param candidates - mentioned peer resident ids in appearance order.
   */
  enqueuePeerHandoffs(
    channelId: ChannelId,
    fromResident: ResidentId,
    replyMessageId: ChatMessageId,
    candidates: readonly ResidentId[],
  ): Promise<void>
  /**
   * Check whether a reply from `resident` is allowed (not a duplicate within 60 seconds).
   * @param channelId - channel id.
   * @param resident - posting resident id.
   * @param text - reply text.
   * @returns true when the reply should be posted.
   */
  canPostReply(channelId: string, resident: string, text: string): boolean
  /**
   * Advance the channel's floor queue when the currently active speaker settles (`turn/end` or `turn/error`).
   * @param sessionId - settled session id.
   * @param channelId - channel id.
   * @param resident - resident whose turn ended.
   */
  onAgentTurnSettled(sessionId: string, channelId: ChannelId, resident: ResidentId): Promise<void>
  /**
   * Reset room budgets and record human activity on a channel (e.g. direct single or wave start).
   * @param channelId - channel id.
   * @param singleAddressedAgent - when exactly one agent was targeted, remember it as sticky follow-up target.
   */
  recordHumanTurn(channelId: string, singleAddressedAgent?: string): void
  /**
   * Read the last single addressed agent in `channelId` for sticky unmentioned follow-up continuity.
   * @param channelId - channel id.
   * @returns resident id, or undefined when none is sticky.
   */
  lastAddressedAgent(channelId: string): string | undefined
  /**
   * Immediately clear the queued speakers and cancel any active resident turn in `channelId`.
   * @param channelId - channel id.
   * @param actor - human actor requesting the stop, when available.
   * @returns resident ids whose turn or queue slot was stopped.
   */
  stopChannel(channelId: ChannelId, actor?: MemberRef): Promise<readonly string[]>
  /**
   * Read the live sequential turn-order snapshot projected onto the `group` entity.
   * @param channelId - channel id.
   * @returns active floor snapshot, or undefined when idle.
   */
  snapshot(channelId: string): GroupFloorQueue | undefined
  /** Clear all timers and tracked channel state. */
  dispose(): void
}

/**
 * Create the per-channel sequential floor controller bound to `ctx` and `c`.
 * @param ctx - Host Cordis context.
 * @param c - communication context.
 * @returns live {@link FloorController} handle.
 */
export function createFloorController(ctx: Context, c: CommsContext): FloorController {
  const channels = new Map<string, ChannelFloorState>()
  let disposed = false

  const isDisposed = (): boolean => disposed

  const stateOf = (channelId: string): ChannelFloorState => {
    let state = channels.get(channelId)
    if (state === undefined) {
      state = {
        epoch: 0,
        queue: [],
        completedInRound: [],
        totalInRound: 0,
        budget: new RoomPostBudget(),
      }
      channels.set(channelId, state)
    }
    return state
  }

  const clearWatchdog = (state: ChannelFloorState): void => {
    if (state.active?.timer !== undefined) {
      clearTimeout(state.active.timer)
      state.active.timer = undefined
    }
  }

  const armWatchdog = (
    channelId: ChannelId,
    state: ChannelFloorState,
    expectedEpoch: number,
    active: ActiveSpeakerState,
  ): void => {
    clearWatchdog(state)
    active.timer = setTimeout(() => {
      if (disposed || state.epoch !== expectedEpoch || state.active !== active) return
      if (hasOpenApprovalForSession(ctx, c, channelId, active.resident, active.sessionId)) {
        armWatchdog(channelId, state, expectedEpoch, active)
        return
      }
      state.active = undefined
      state.completedInRound.push(active.resident)
      state.budget.recordSpeaker(active.resident)
      announceChannel(channelId)
      void pumpNext(channelId, expectedEpoch)
    }, FLOOR_WATCHDOG_MS)
    if (typeof active.timer.unref === 'function') active.timer.unref()
  }

  const stopSessionProgress = ctx.on('session/event', (session: Session, event: SessionEvent) => {
    if (disposed || !WATCHDOG_PROGRESS_EVENTS.has(event.type)) return
    for (const [channelId, state] of channels.entries()) {
      if (state.active !== undefined && state.active.sessionId === session.id) {
        armWatchdog(ChannelId(channelId), state, state.epoch, state.active)
      }
    }
  })

  const announceChannel = (channelId: ChannelId): void => {
    if (disposed) return
    const anyMember = stateOf(channelId).sponsorHuman
    const channel = anyMember !== undefined
      ? c.chat.channel(channelId, anyMember)
      : (() => {
        for (const resident of c.residents.list()) {
          const found = c.chat.channel(channelId, { kind: 'agent', resident: resident.id })
          if (found !== undefined) return found
        }
        return undefined
      })()
    if (channel === undefined) return
    const patch = bumpPatch(c, GROUP_KIND, channelId)
    for (const space of spacesOf(c, channel.members)) {
      c.workspace.announce(space, [patch])
    }
  }

  const deliverOne = async (
    channelId: ChannelId,
    turn: QueuedFloorTurn,
    floorState: ChatFloorState,
    state: ChannelFloorState,
  ): Promise<ChatDelivery> => {
    if (c.chat instanceof SpaceChat) {
      return c.chat.deliverFloorTurn({
        channelId,
        messageId: turn.messageId,
        resident: turn.resident,
        floorState,
        ...(state.humanNames === undefined ? {} : { humanNames: state.humanNames }),
        ...(state.sponsorHuman === undefined ? {} : { sponsorHuman: state.sponsorHuman }),
      })
    }
    const author: MemberRef = state.sponsorHuman ?? { kind: 'agent', resident: turn.resident }
    const stored = c.chat.message(turn.messageId, author)
    const posted = await c.chat.postMessage(author, {
      channelId,
      content: stored?.content ?? '',
      route: [turn.resident],
    })
    return posted.deliveries.find(item => item.resident === turn.resident)
      ?? { status: 'skipped', resident: turn.resident, reason: 'unavailable' }
  }

  const pumpNext = async (
    channelId: ChannelId,
    expectedEpoch: number,
    beforeDeliver?: (resident: ResidentId) => void,
  ): Promise<ChatDelivery[]> => {
    const state = stateOf(channelId)
    const deliveries: ChatDelivery[] = []
    while (!disposed && state.epoch === expectedEpoch && state.active === undefined && state.queue.length > 0) {
      const next = state.queue.shift()
      if (next === undefined) break
      const position = state.completedInRound.length + 1
      const total = Math.max(state.totalInRound, position + state.queue.length)
      state.totalInRound = total
      const previousSpeakers = state.completedInRound.map(id => nameOf(c, id))
      const upcomingSpeakers = state.queue.map(item => nameOf(c, item.resident))
      const floorState: ChatFloorState = {
        turnPosition: position,
        turnTotal: total,
        previousSpeakers,
        upcomingSpeakers,
        allowPass: next.allowPass && position > 1,
        isFinalTurn: upcomingSpeakers.length === 0 && total >= 2,
      }

      const active: ActiveSpeakerState = {
        resident: next.resident,
        messageId: next.messageId,
        position,
        total,
        startedAt: c.now(),
      }
      state.active = active
      beforeDeliver?.(next.resident)
      announceChannel(channelId)

      let delivery: ChatDelivery
      try {
        delivery = await deliverOne(channelId, next, floorState, state)
      } catch (error: unknown) {
        ctx.logger.warn(`workspace-comms: floor delivery for ${next.resident} in ${channelId} threw: ${String(error)}`)
        if (state.epoch === expectedEpoch && state.active === active) {
          state.active = undefined
        }
        continue
      }

      deliveries.push(delivery)
      if (isDisposed() || state.epoch !== expectedEpoch) break

      if (delivery.status === 'delivered') {
        active.sessionId = delivery.sessionId
        c.onDelivered?.(channelId, delivery.resident, delivery.sessionId)
        armWatchdog(channelId, state, expectedEpoch, active)
        announceChannel(channelId)
        break
      }

      // Synchronous skip/failure: clear active slot and continue to the next queued speaker without stalling.
      if (state.active === active) state.active = undefined
    }

    if (!disposed && state.epoch === expectedEpoch && state.active === undefined && state.queue.length === 0) {
      announceChannel(channelId)
    }
    return deliveries
  }

  return {
    async enqueueSequence(request: EnqueueFloorSequenceRequest): Promise<readonly ChatDelivery[]> {
      if (disposed) return []
      const state = stateOf(request.channelId)
      clearWatchdog(state)
      state.epoch += 1
      const epoch = state.epoch
      state.active = undefined
      state.queue.length = 0
      state.completedInRound.length = 0
      state.budget.onHumanTurn()
      state.sponsorHuman = request.sponsorHuman
      state.humanNames = request.humanNames

      const unique: ResidentId[] = []
      const seen = new Set<string>()
      for (const resident of request.residents) {
        if (seen.has(resident)) continue
        seen.add(resident)
        unique.push(resident)
      }
      state.lastAddressedAgent = unique.length === 1 ? unique[0] : undefined
      state.totalInRound = unique.length
      for (const resident of unique) {
        state.queue.push({
          resident,
          messageId: request.messageId,
          allowPass: request.allowPass ?? unique.length >= 2,
        })
      }
      return pumpNext(request.channelId, epoch, request.beforeDeliver)
    },

    async enqueuePeerHandoffs(
      channelId: ChannelId,
      fromResident: ResidentId,
      replyMessageId: ChatMessageId,
      candidates: readonly ResidentId[],
    ): Promise<void> {
      if (disposed || candidates.length === 0) return
      const state = stateOf(channelId)
      const epoch = state.epoch
      const queuedIds = new Set<string>(state.queue.map(item => item.resident))
      if (state.active !== undefined) queuedIds.add(state.active.resident)
      const filtered = state.budget.filterPeerHandoffs(fromResident, candidates)
        .filter(id => !queuedIds.has(id))
      if (filtered.length === 0) return
      for (const id of filtered) {
        state.queue.push({
          resident: ResidentId(id),
          messageId: replyMessageId,
          allowPass: true,
        })
      }
      state.totalInRound = Math.max(
        state.totalInRound + filtered.length,
        state.completedInRound.length + (state.active !== undefined ? 1 : 0) + state.queue.length,
      )
      announceChannel(channelId)
      if (state.active === undefined) {
        await pumpNext(channelId, epoch)
      }
    },

    canPostReply(channelId: string, resident: string, text: string): boolean {
      return stateOf(channelId).budget.canPostReply(resident, text, c.now())
    },

    async onAgentTurnSettled(sessionId: string, channelId: ChannelId, resident: ResidentId): Promise<void> {
      if (disposed) return
      const state = channels.get(channelId)
      if (state === undefined) return
      const active = state.active
      if (active === undefined) {
        state.budget.recordSpeaker(resident)
        return
      }
      if (active.resident !== resident && active.sessionId !== sessionId) return
      const epoch = state.epoch
      clearWatchdog(state)
      state.active = undefined
      state.completedInRound.push(active.resident)
      state.budget.recordSpeaker(active.resident)
      announceChannel(channelId)
      await pumpNext(channelId, epoch)
    },

    recordHumanTurn(channelId: string, singleAddressedAgent?: string): void {
      const state = stateOf(channelId)
      clearWatchdog(state)
      state.epoch += 1
      state.active = undefined
      state.queue.length = 0
      state.completedInRound.length = 0
      state.totalInRound = 0
      state.budget.onHumanTurn()
      state.lastAddressedAgent = singleAddressedAgent
    },

    lastAddressedAgent(channelId: string): string | undefined {
      return channels.get(channelId)?.lastAddressedAgent
    },

    async stopChannel(channelId: ChannelId, actor?: MemberRef): Promise<readonly string[]> {
      const state = stateOf(channelId)
      const stopped = new Set<string>()
      clearWatchdog(state)
      state.epoch += 1
      if (state.active !== undefined) {
        stopped.add(state.active.resident)
        const sessionId = state.active.sessionId
        if (sessionId !== undefined) {
          const liveAgent = (ctx as Context & {
            get(key: 'agents'): { get(id: string): { cancel?(): void } | undefined } | undefined
          }).get('agents')?.get(sessionId)
          liveAgent?.cancel?.()
        }
        state.active = undefined
      }
      for (const item of state.queue) stopped.add(item.resident)
      state.queue.length = 0
      state.completedInRound.length = 0
      state.totalInRound = 0

      if (actor !== undefined && actor.kind === 'human' && typeof c.chat.stopAgents === 'function') {
        try {
          const cancelled = await c.chat.stopAgents(channelId, actor)
          for (const id of cancelled) stopped.add(id)
        } catch (error: unknown) {
          ctx.logger.warn(`workspace-comms: stopAgents on ${channelId} failed: ${String(error)}`)
        }
      } else if (typeof c.residents.threads === 'function') {
        const topic = TopicKey(`chat:${channelId}`)
        const agentsService = (ctx as Context & {
          get(key: 'agents'): { get(id: string): { cancel?(): void } | undefined } | undefined
        }).get('agents')
        for (const resident of c.residents.list()) {
          for (const thread of c.residents.threads(resident.id)) {
            if (thread.topicKey === topic) {
              agentsService?.get(thread.sessionId)?.cancel?.()
              stopped.add(resident.id)
            }
          }
        }
      }

      announceChannel(channelId)
      return [...stopped]
    },

    snapshot(channelId: string): GroupFloorQueue | undefined {
      const state = channels.get(channelId)
      if (state === undefined) return undefined
      if (state.active === undefined && state.queue.length === 0) return undefined
      return {
        ...(state.active === undefined ? {} : { speaking: state.active.resident }),
        position: state.active?.position ?? (state.completedInRound.length + 1),
        total: Math.max(
          state.totalInRound,
          state.completedInRound.length + (state.active !== undefined ? 1 : 0) + state.queue.length,
        ),
        waiting: state.queue.map(item => item.resident),
      }
    },

    dispose(): void {
      disposed = true
      stopSessionProgress()
      for (const state of channels.values()) {
        clearWatchdog(state)
        state.queue.length = 0
      }
      channels.clear()
    },
  }
}
