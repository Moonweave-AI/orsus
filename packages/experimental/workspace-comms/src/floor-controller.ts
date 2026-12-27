/**
 * Per-conversation round controller and group-room mechanics: quote/code-safe `@mention`, `@everyone`, and `stop`
 * parsing, `(pass)` suppression, bounded peer `@mention` hand-overs (`RoomPostBudget`), and the round itself.
 * A round delivers stored messages to Agents in the background, several at a time, brings the results of a hand-over
 * back to the Agent that made it, and is stored so that a restart shows what was interrupted.
 * @module @moonweaveai/orsus-experimental-workspace-comms/floor-controller
 */

import { randomUUID } from 'node:crypto'
import type { Context } from '@moonweaveai/cordis'
import type { MemberRef } from '@moonweaveai/orsus-experimental-human-inbox'
import { ResidentId, TopicKey } from '@moonweaveai/orsus-experimental-resident/types'
import {
  ChannelId, ChatMessageId, SpaceChat,
  type ChatDelivery, type ChatFloorState,
} from '@moonweaveai/orsus-experimental-space-chat'
import type { Session } from '@moonweaveai/orsus-session'
import type { SessionEvent } from '@moonweaveai/orsus-session/types'
import { bumpPatch, nameOf, refuse, spacesOf, type CommsContext } from './core.ts'
import { GROUP_KIND } from './groups.ts'
import type { RoundJob, RoundRecord } from './schema.ts'
import { cancelLiveTurn, type TurnWatch } from './turn-watch.ts'
import type { GroupFloorQueue, RoundAgentPhase, RoundAgentState, RoundReason } from './types.ts'

const DUPLICATE_REPLY_WINDOW_MS = 60_000
const MAX_UNANSWERED_BOT_POSTS = 10
const MAX_PAIR_EXCHANGES = 3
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
  private readonly recentPosts = new Map<string, { readonly text: string; readonly at: number; readonly turn: string }>()
  /** Messages from people that reached an Agent and have no answering turn yet, by Agent. */
  private readonly openQuestions = new Map<string, number>()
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
   * Record that a person's message goes to an Agent, whose answer to it may repeat its previous one.
   * @param agentId - addressed resident id.
   */
  askedByPerson(agentId: string): void {
    this.openQuestions.set(agentId, (this.openQuestions.get(agentId) ?? 0) + 1)
  }

  /**
   * Check whether an agent reply may be posted and record it. The same words within 60 seconds are a repeat,
   * unless they are the first reply of a turn that answers another message from a person.
   * @param agentId - posting resident id.
   * @param text - reply text.
   * @param turn - identity of the Session turn that wrote the reply.
   * @param now - current epoch milliseconds.
   * @returns false when the reply only repeats what the same agent just posted.
   */
  canPostReply(agentId: string, text: string, turn: string, now: number): boolean {
    const normalized = text.replace(/\s+/gu, ' ').trim().toLowerCase()
    if (normalized === '') return false
    const previous = this.recentPosts.get(agentId)
    const open = previous?.turn === turn ? 0 : this.openQuestions.get(agentId) ?? 0
    if (open > 0) this.openQuestions.set(agentId, open - 1)
    const repeats = previous !== undefined && previous.text === normalized && now - previous.at < DUPLICATE_REPLY_WINDOW_MS
    if (repeats && open === 0) return false
    this.recentPosts.set(agentId, { text: normalized, at: now, turn })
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

/** One Agent a stored message is for. */
export interface RoundTarget {
  readonly resident: ResidentId
  /** The message asked this Agent, rather than reaching it through a duty that covers the channel. */
  readonly mentioned: boolean
}

/** A person's stored message and the Agents it is for. */
export interface StartRoundRequest {
  readonly channelId: ChannelId
  readonly messageId: ChatMessageId
  readonly targets: readonly RoundTarget[]
  readonly sponsorHuman?: Extract<MemberRef, { kind: 'human' }> | undefined
  readonly humanNames?: Readonly<Record<string, string>> | undefined
  /** Optional callback invoked right before each delivery to sync permission presets. */
  readonly beforeDeliver?: ((resident: ResidentId) => void) | undefined
}

/** An Agent's stored message that names other Agents. */
export interface HandOverRequest {
  readonly channelId: ChannelId
  readonly from: ResidentId
  readonly messageId: ChatMessageId
  readonly targets: readonly RoundTarget[]
}

/** How the turn of an Agent ended. */
export type TurnOutcome =
  | { readonly phase: 'done' }
  | { readonly phase: 'failed' | 'stopped' | 'interrupted'; readonly reason: RoundReason; readonly detail?: string | undefined }

/** Live handle of the round controller. No method waits for an Agent, memory, or a model. */
export interface FloorController {
  /**
   * Start a new round for a person's message. Turns still queued or running carry over into it.
   * @param request - stored message, its targets, and the person the round runs for.
   */
  startRound(request: StartRoundRequest): void
  /**
   * Add the Agents an Agent asked with a message it sent itself, without ending the current round.
   * @param request - stored message, its author, and its targets.
   */
  handOver(request: HandOverRequest): void
  /**
   * Hand over to the peers an Agent's reply mentions, within the anti-loop budget. The peers start after the
   * author's turn ends; the author gets one turn with the results when all of them finished.
   * @param channelId - channel where the Agent posted.
   * @param fromResident - Agent that wrote the reply.
   * @param replyMessageId - stored message id of the reply.
   * @param candidates - mentioned peer resident ids in appearance order.
   */
  enqueuePeerHandoffs(
    channelId: ChannelId,
    fromResident: ResidentId,
    replyMessageId: ChatMessageId,
    candidates: readonly ResidentId[],
  ): void
  /**
   * Check whether a reply from `resident` is allowed: it does not repeat its previous one within 60 seconds, or
   * it answers another message from a person.
   * @param channelId - channel id.
   * @param resident - posting resident id.
   * @param text - reply text.
   * @param turn - identity of the Session turn that wrote the reply.
   * @returns true when the reply should be posted.
   */
  canPostReply(channelId: string, resident: string, text: string, turn: string): boolean
  /**
   * Record the end of an Agent's turn and start what waited for it.
   * @param sessionId - settled session id.
   * @param channelId - channel id.
   * @param resident - resident whose turn ended.
   * @param outcome - how the turn ended.
   */
  onAgentTurnSettled(sessionId: string, channelId: ChannelId, resident: ResidentId, outcome: TurnOutcome): void
  /**
   * Note that a person wrote a message that starts no turn: the anti-loop budget starts over.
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
   * Stop the round, or one Agent of it. On return nothing of it is queued, every delivery under way is aborted,
   * and every live turn has its stop signal.
   * @param channelId - channel id.
   * @param resident - stop only this Agent.
   * @returns resident ids whose turn or queue slot was stopped.
   */
  stopChannel(channelId: ChannelId, resident?: ResidentId): readonly string[]
  /**
   * Start the interrupted, failed, or stopped turns of the current round again.
   * @param channelId - channel id.
   * @param round - round the caller saw.
   * @param resident - continue only this Agent.
   * @returns resident ids queued again.
   * @throws WorkspaceActionInvalid `round.superseded` when a newer round exists, `round.nothing-to-continue` when
   * no turn of the round ended early.
   */
  continueRound(channelId: ChannelId, round: string, resident?: ResidentId): readonly string[]
  /**
   * Read the round projected onto the `group` entity.
   * @param channelId - channel id.
   * @returns the current round, or undefined before the first one.
   */
  snapshot(channelId: string): GroupFloorQueue | undefined
  /**
   * Resolve once every change of a round is stored.
   * @returns a promise that resolves when no writes remain pending.
   */
  flush(): Promise<void>
  /** Abort deliveries under way and release listeners. Stored rounds stay as they are. */
  dispose(): void
}

/** One Agent's turn. A stop or a continue replaces the object, which ends the work of the replaced one. */
interface Turn {
  readonly resident: ResidentId
  phase: RoundAgentPhase
  since: number
  sessionId?: string | undefined
  reason?: RoundReason | undefined
  /** What the delivery said when the turn could not start. */
  detail?: string | undefined
  withoutMemory?: boolean | undefined
  /** Agent whose running turn this turn waits for. */
  after?: string | undefined
  /** Deliveries not made yet, in message order. */
  jobs: RoundJob[]
  /** Delivery made last. */
  last?: RoundJob | undefined
  /** Deliveries that joined the running turn since it started. */
  unread: RoundJob[]
  /** A later message could not be delivered into the running turn. */
  missed?: { readonly reason: RoundReason; readonly detail: string } | undefined
  /** The turn ended while its delivery had not returned yet. */
  early?: TurnOutcome | undefined
  delivering?: boolean | undefined
  abort?: AbortController | undefined
  unwatch?: (() => void) | undefined
}

/** Agents one Agent asked together. It gets their results once all of them finished. */
interface HandOver {
  readonly id: string
  readonly by: string
  readonly messageId: string
  readonly members: string[]
  closed?: 'returned' | 'stopped' | undefined
}

interface Round {
  readonly id: string
  readonly turns: Map<string, Turn>
  handOvers: HandOver[]
}

interface ChannelState {
  round?: Round | undefined
  sponsorHuman?: Extract<MemberRef, { kind: 'human' }> | undefined
  humanNames?: Readonly<Record<string, string>> | undefined
  beforeDeliver?: ((resident: ResidentId) => void) | undefined
  lastAddressedAgent?: string | undefined
  readonly budget: RoomPostBudget
  /** Agents stopped by the person whose late messages hand nothing over. */
  readonly halted: Set<string>
}

const ACTIVE_PHASES: ReadonlySet<RoundAgentPhase> = new Set(['queued', 'starting', 'running', 'waiting-approval'])
const isActive = (turn: Turn | undefined): boolean => turn !== undefined && ACTIVE_PHASES.has(turn.phase)
/** Phases that take one of the places Agents work in; a turn waiting for a person takes none. */
const holdsPlace = (turn: Turn): boolean => turn.phase === 'starting' || turn.phase === 'running'

/**
 * Create the round controller bound to `ctx` and `c`. Rounds stored by an earlier Host process come back with every
 * unfinished turn marked interrupted.
 * @param ctx - Host Cordis context.
 * @param c - communication context.
 * @param watch - guard of live turns.
 * @returns live {@link FloorController} handle.
 */
export function createFloorController(ctx: Context, c: CommsContext, watch: TurnWatch): FloorController {
  const channels = new Map<string, ChannelState>()
  const writes = new Map<string, Promise<void>>()
  /** Sessions this controller cancelled, whose closing turn must not settle the turn that follows. */
  const cancelled = new Set<string>()
  let disposed = false

  const stateOf = (channelId: string): ChannelState => {
    let state = channels.get(channelId)
    if (state === undefined) {
      state = { budget: new RoomPostBudget(), halted: new Set() }
      channels.set(channelId, state)
    }
    return state
  }

  const recordOf = (channelId: string, state: ChannelState, round: Round): RoundRecord => ({
    channelId,
    round: round.id,
    ...(state.sponsorHuman === undefined ? {} : { sponsor: state.sponsorHuman.principal }),
    ...(state.humanNames === undefined ? {} : { humanNames: { ...state.humanNames } }),
    agents: [...round.turns.values()].map(turn => ({
      ...publicState(turn),
      ...(turn.after === undefined ? {} : { after: turn.after }),
      jobs: [...turn.jobs],
      ...(turn.last === undefined ? {} : { last: turn.last }),
    })),
    handOvers: round.handOvers.map(item => ({
      id: item.id, by: item.by, messageId: item.messageId, members: [...item.members],
      ...(item.closed === undefined ? {} : { closed: item.closed }),
    })),
  })

  const publicState = (turn: Turn): RoundAgentState => ({
    resident: turn.resident,
    phase: turn.phase,
    since: turn.since,
    ...(turn.sessionId === undefined ? {} : { sessionId: turn.sessionId }),
    ...(turn.reason === undefined ? {} : { reason: turn.reason }),
    ...(turn.detail === undefined ? {} : { detail: turn.detail }),
    ...(turn.withoutMemory === true ? { withoutMemory: true } : {}),
  })

  const channelOf = (channelId: ChannelId) => {
    const sponsor = stateOf(channelId).sponsorHuman
    if (sponsor !== undefined) return c.chat.channel(channelId, sponsor)
    for (const resident of c.residents.list()) {
      const found = c.chat.channel(channelId, { kind: 'agent', resident: resident.id })
      if (found !== undefined) return found
    }
    return undefined
  }

  /** Store the round and announce the conversation after any change of it. */
  const changed = (channelId: ChannelId): void => {
    if (disposed) return
    const state = stateOf(channelId)
    if (state.round === undefined) return
    const record = recordOf(channelId, state, state.round)
    const write = (writes.get(channelId) ?? Promise.resolve())
      .then(() => c.domain.table('round').put(channelId, record))
      .catch((error: unknown) => { ctx.logger.warn(`workspace-comms: storing the round of ${channelId} failed: ${String(error)}`) })
      .finally(() => {
        if (writes.get(channelId) === write) writes.delete(channelId)
      })
    writes.set(channelId, write)
    const channel = channelOf(channelId)
    if (channel === undefined) return
    const patch = bumpPatch(c, GROUP_KIND, channelId)
    for (const space of spacesOf(c, channel.members)) {
      c.workspace.announce(space, [patch])
    }
  }

  const setPhase = (turn: Turn, phase: RoundAgentPhase, reason?: RoundReason, detail?: string): void => {
    turn.phase = phase
    turn.reason = reason
    turn.detail = detail
    turn.since = c.now()
  }

  const newTurn = (resident: ResidentId, jobs: RoundJob[], after?: string): Turn => (
    { resident, phase: 'queued', since: c.now(), jobs, unread: [], after }
  )

  const hasMessage = (turn: Turn | undefined, messageId: string): boolean =>
    turn !== undefined && [turn.last, ...turn.jobs].some(job => job?.messageId === messageId && job.turnKey === undefined)

  const cancelSession = (sessionId: string, onlyRunning = false): boolean => {
    const signalled = cancelLiveTurn(ctx, sessionId, onlyRunning)
    if (signalled) cancelled.add(sessionId)
    return signalled
  }

  const release = (turn: Turn): void => {
    turn.unwatch?.()
    turn.unwatch = undefined
  }

  /** Queue a delivery for an Agent, joining its current turn when it has one. */
  const addJob = (channelId: ChannelId, round: Round, resident: ResidentId, job: RoundJob, after?: string): void => {
    const turn = round.turns.get(resident)
    if (turn === undefined || !isActive(turn)) {
      round.turns.set(resident, newTurn(resident, [job], after))
      return
    }
    turn.jobs.push(job)
    if (turn.phase !== 'queued') void run(channelId, turn)
  }

  const floorStateOf = (state: ChannelState, turn: Turn, job: RoundJob): ChatFloorState | undefined => {
    const round = state.round
    if (round === undefined) return undefined
    if (round.turns.size < 2 && job.handOver === undefined && job.returnOf === undefined) return undefined
    const others = [...round.turns.values()].filter(item => item.resident !== turn.resident)
    const names = (phases: readonly RoundAgentPhase[]): string[] =>
      others.filter(item => phases.includes(item.phase)).map(item => nameOf(c, item.resident))
    const previousSpeakers = names(['done'])
    const handedOverBy = round.handOvers.find(item => item.id === job.handOver)?.by
    const returned = round.handOvers.find(item => item.id === job.returnOf)
    return {
      turnPosition: [...round.turns.keys()].indexOf(turn.resident) + 1,
      turnTotal: round.turns.size,
      previousSpeakers,
      concurrentSpeakers: names(['starting', 'running', 'waiting-approval']),
      upcomingSpeakers: names(['queued']),
      allowPass: returned === undefined && previousSpeakers.length > 0,
      ...(handedOverBy === undefined ? {} : { handedOverBy: nameOf(c, handedOverBy) }),
      ...(returned === undefined ? {} : {
        returned: returned.members.map((member): NonNullable<ChatFloorState['returned']>[number] => {
          const phase = round.turns.get(member)?.phase
          return {
            name: nameOf(c, member),
            outcome: phase === undefined || phase === 'done' ? 'replied' : phase === 'stopped' ? 'stopped' : 'no-reply',
          }
        }),
      }),
    }
  }

  const deliver = (
    channelId: ChannelId, state: ChannelState, turn: Turn, job: RoundJob, signal: AbortSignal,
  ): Promise<ChatDelivery> => {
    const floorState = floorStateOf(state, turn, job)
    const messageId = ChatMessageId(job.messageId)
    if (c.chat instanceof SpaceChat) {
      return c.chat.deliverFloorTurn({
        channelId,
        messageId,
        resident: turn.resident,
        mentioned: job.mentioned,
        signal,
        ...(job.turnKey === undefined ? {} : { turnKey: job.turnKey }),
        ...(floorState === undefined ? {} : { floorState }),
        ...(state.humanNames === undefined ? {} : { humanNames: state.humanNames }),
        ...(state.sponsorHuman === undefined ? {} : { sponsorHuman: state.sponsorHuman }),
      })
    }
    const author: MemberRef = state.sponsorHuman ?? { kind: 'agent', resident: turn.resident }
    const stored = c.chat.message(messageId, author)
    return c.chat.postMessage(author, { channelId, content: stored?.content ?? '', route: [turn.resident] })
      .then(posted => posted.deliveries.find(item => item.resident === turn.resident)
        ?? { status: 'skipped', resident: turn.resident, reason: 'unavailable' })
  }

  /** A duty thread outside the conversation posts nothing here, so the round does not follow it. */
  const leavesConversation = (channelId: string, resident: ResidentId, sessionId: string): boolean => {
    const thread = c.residents.threads?.(resident).find(item => item.sessionId === sessionId)
    return thread !== undefined && thread.topicKey !== TopicKey(`chat:${channelId}`)
  }

  /** Watch a live turn: it gives its place free while it waits for a person, and is cancelled when silent. */
  const guard = (channelId: ChannelId, turn: Turn, sessionId: string): void => {
    release(turn)
    turn.unwatch = watch.watch(channelId, turn.resident, sessionId, {
      waiting: (waiting) => {
        if (turn.phase !== (waiting ? 'running' : 'waiting-approval')) return
        setPhase(turn, waiting ? 'waiting-approval' : 'running')
        advance(channelId)
      },
      silenced: () => {
        const state = stateOf(channelId)
        if (state.round?.turns.get(turn.resident) !== turn) return
        turn.abort?.abort()
        cancelSession(sessionId)
        const unread = turn.unread.map(job => ({ ...job, turnKey: `resent-${randomUUID()}` }))
        const jobs = [...turn.jobs, ...unread]
        release(turn)
        setPhase(turn, 'failed', 'no-answer')
        // A message that reached the silent turn after it started is delivered to a fresh one.
        if (jobs.length > 0) state.round.turns.set(turn.resident, newTurn(turn.resident, jobs))
        advance(channelId)
      },
    })
  }

  /** End a turn, keeping its undelivered messages for the next one. */
  const settle = (channelId: ChannelId, turn: Turn, outcome: TurnOutcome): void => {
    release(turn)
    turn.unread = []
    if (outcome.phase === 'done' && turn.jobs.length > 0) setPhase(turn, 'queued')
    else if (outcome.phase === 'done' && turn.missed !== undefined) setPhase(turn, 'failed', turn.missed.reason, turn.missed.detail)
    else if (outcome.phase === 'done') setPhase(turn, 'done')
    else setPhase(turn, outcome.phase, outcome.reason, outcome.detail)
    advance(channelId)
  }

  /** Give the results of every finished hand-over back to the Agent that made it. */
  const returnResults = (channelId: ChannelId, round: Round): void => {
    for (const handOver of round.handOvers) {
      if (handOver.closed !== undefined) continue
      const author = round.turns.get(handOver.by)
      if (author === undefined || (author.phase !== 'done' && author.phase !== 'failed')) continue
      const open = handOver.members.some(member => isActive(round.turns.get(member))
        || round.handOvers.some(item => item.closed === undefined && item.by === member))
      if (open) continue
      handOver.closed = 'returned'
      addJob(channelId, round, author.resident, {
        messageId: handOver.messageId, mentioned: true, returnOf: handOver.id, turnKey: `return-${randomUUID()}`,
      })
    }
  }

  /** Fill free places with queued turns, then store and announce. */
  const advance = (channelId: ChannelId): void => {
    if (disposed) return
    const state = stateOf(channelId)
    const round = state.round
    if (round === undefined) return
    returnResults(channelId, round)
    let holders = [...round.turns.values()].filter(holdsPlace).length
    const starting: Turn[] = []
    for (const turn of round.turns.values()) {
      if (holders >= c.limits.agentsAtOnce) break
      if (turn.phase !== 'queued') continue
      const author = turn.after === undefined ? undefined : round.turns.get(turn.after)
      if (author !== undefined && holdsPlace(author)) continue
      setPhase(turn, 'starting')
      turn.after = undefined
      holders += 1
      starting.push(turn)
    }
    changed(channelId)
    for (const turn of starting) void run(channelId, turn)
  }

  /** Make the pending deliveries of one turn, one after another. */
  const run = async (channelId: ChannelId, turn: Turn): Promise<void> => {
    if (turn.delivering === true) return
    turn.delivering = true
    const current = (): boolean => !disposed && stateOf(channelId).round?.turns.get(turn.resident) === turn
    try {
      while (current() && turn.jobs.length > 0 && turn.phase !== 'queued' && isActive(turn)) {
        const state = stateOf(channelId)
        const job = turn.jobs.shift() as RoundJob
        const starting = turn.phase === 'starting'
        const abort = new AbortController()
        turn.last = job
        turn.abort = abort
        let delivery: ChatDelivery
        try {
          state.beforeDeliver?.(turn.resident)
          delivery = await deliver(channelId, state, turn, job, abort.signal)
        } catch (error: unknown) {
          ctx.logger.warn(`workspace-comms: delivery for ${turn.resident} in ${channelId} threw: ${String(error)}`)
          delivery = { status: 'skipped', resident: turn.resident, reason: 'unavailable' }
        }
        if (abort.signal.aborted || !current()) {
          // The stop came while the message was on its way in; the turn it started must not run.
          if (delivery.status === 'delivered') cancelSession(delivery.sessionId)
          return
        }
        if (delivery.status === 'delivered') {
          c.onDelivered?.(channelId, delivery.resident, delivery.sessionId)
          if (leavesConversation(channelId, turn.resident, delivery.sessionId)) {
            stateOf(channelId).round?.turns.delete(turn.resident)
            advance(channelId)
            return
          }
          if (delivery.withoutMemory === true) turn.withoutMemory = true
          if (!starting) {
            turn.unread.push(job)
            changed(channelId)
            continue
          }
          turn.sessionId = delivery.sessionId
          setPhase(turn, 'running')
          const early = turn.early
          turn.early = undefined
          if (early !== undefined && ctx.get('agents')?.get(turn.sessionId as never)?.status !== 'running') {
            settle(channelId, turn, early)
            return
          }
          guard(channelId, turn, delivery.sessionId)
          changed(channelId)
          continue
        }
        const reason: RoundReason = delivery.status === 'skipped' && delivery.reason !== 'unavailable'
          ? 'not-allowed'
          : 'start-failed'
        const duplicate = delivery.status === 'skipped' && delivery.reason === 'duplicate'
        const detail = delivery.status === 'failed' ? delivery.message : delivery.detail ?? delivery.reason
        if (!starting) {
          // The running turn goes on; the loss of the later message shows when it ends.
          if (!duplicate) turn.missed = { reason, detail }
          continue
        }
        if (!job.mentioned && delivery.status === 'skipped') {
          // A covering duty decided that nobody needs to answer.
          stateOf(channelId).round?.turns.delete(turn.resident)
          advance(channelId)
          return
        }
        settle(channelId, turn, duplicate ? { phase: 'done' } : { phase: 'failed', reason, detail })
        return
      }
    } finally {
      turn.delivering = false
      // `advance` may have started this turn again while the delivery above still counted as running.
      if (current() && turn.jobs.length > 0 && holdsPlace(turn)) void run(channelId, turn)
    }
  }

  const handOverTo = (request: HandOverRequest): void => {
    if (disposed || request.targets.length === 0) return
    const state = stateOf(request.channelId)
    const author = state.round?.turns.get(request.from)
    if (state.halted.has(request.from) || author?.phase === 'stopped') return
    const round: Round = state.round ?? { id: `round-${randomUUID()}`, turns: new Map(), handOvers: [] }
    const handOver: HandOver | undefined = author === undefined ? undefined : {
      id: `over-${randomUUID()}`, by: request.from, messageId: request.messageId, members: [],
    }
    for (const target of request.targets) {
      if (target.resident === request.from) continue
      const turn = round.turns.get(target.resident)
      if (hasMessage(turn, request.messageId)) continue
      handOver?.members.push(target.resident)
      if (turn?.phase === 'queued') continue
      addJob(request.channelId, round, target.resident, {
        messageId: request.messageId,
        mentioned: target.mentioned,
        ...(handOver === undefined ? {} : { handOver: handOver.id }),
      }, author === undefined ? undefined : request.from)
    }
    if (handOver !== undefined && handOver.members.length > 0) round.handOvers.push(handOver)
    if (round.turns.size === 0) return
    state.round = round
    advance(request.channelId)
  }

  const onSessionEvent = (session: Session, event: SessionEvent): void => {
    if (disposed || event.type !== 'turn/start') return
    cancelled.delete(session.id)
    for (const [channelId, state] of channels) {
      for (const turn of state.round?.turns.values() ?? []) {
        if (turn.sessionId !== session.id) continue
        turn.unread = []
        // A message queued behind the finished turn starts the next one.
        if (turn.phase === 'done' || turn.phase === 'failed') {
          setPhase(turn, 'running')
          guard(ChannelId(channelId), turn, session.id)
          changed(ChannelId(channelId))
        }
      }
    }
  }

  const stops: Array<() => void> = [
    ctx.on('session/event', onSessionEvent),
    ctx.on('agent/disposed', ({ agent }) => {
      for (const [channelId, state] of channels) {
        for (const turn of state.round?.turns.values() ?? []) {
          if (turn.sessionId === agent.id && (turn.phase === 'running' || turn.phase === 'waiting-approval')) {
            settle(ChannelId(channelId), turn, { phase: 'interrupted', reason: 'process-lost' })
          }
        }
      }
    }),
  ]

  const restore = (): void => {
    for (const [channelId, record] of c.domain.table('round').entries()) {
      const state = stateOf(channelId)
      state.sponsorHuman = record.sponsor === undefined ? undefined : { kind: 'human', principal: record.sponsor }
      state.humanNames = record.humanNames
      const turns = new Map<string, Turn>()
      let interrupted = false
      for (const stored of record.agents) {
        const turn: Turn = { ...stored, resident: ResidentId(stored.resident), jobs: [...stored.jobs], unread: [] }
        if (ACTIVE_PHASES.has(turn.phase)) {
          setPhase(turn, 'interrupted', 'restarted')
          interrupted = true
        }
        turns.set(turn.resident, turn)
      }
      state.round = { id: record.round, turns, handOvers: record.handOvers.map(item => ({ ...item, members: [...item.members] })) }
      if (interrupted) changed(ChannelId(channelId))
    }
  }
  restore()

  return {
    startRound(request) {
      if (disposed || request.targets.length === 0) return
      const state = stateOf(request.channelId)
      state.budget.onHumanTurn()
      state.halted.clear()
      state.sponsorHuman = request.sponsorHuman
      state.humanNames = request.humanNames
      state.beforeDeliver = request.beforeDeliver
      const unique = [...new Map(request.targets.map(target => [target.resident, target])).values()]
      state.lastAddressedAgent = unique.length === 1 ? unique[0]?.resident : undefined
      const previous = state.round
      // The same message sent again starts nothing twice.
      const fresh = unique.filter(target => !hasMessage(previous?.turns.get(target.resident), request.messageId))
      if (fresh.length === 0) return
      // A hand-over still under way keeps its author and every member, finished ones included, for its results.
      const pending = (previous?.handOvers ?? []).filter(item => item.closed === undefined
        && [item.by, ...item.members].some(id => isActive(previous?.turns.get(id))))
      const involved = new Set(pending.flatMap(item => [item.by, ...item.members]))
      const round: Round = {
        id: `round-${randomUUID()}`,
        turns: new Map([...previous?.turns ?? []].filter(([id, turn]) => isActive(turn) || involved.has(id))),
        handOvers: pending,
      }
      state.round = round
      for (const target of fresh) {
        state.budget.askedByPerson(target.resident)
        addJob(request.channelId, round, target.resident, { messageId: request.messageId, mentioned: target.mentioned })
      }
      advance(request.channelId)
    },

    handOver: handOverTo,

    enqueuePeerHandoffs(channelId, fromResident, replyMessageId, candidates) {
      if (disposed || candidates.length === 0) return
      const state = stateOf(channelId)
      const round = state.round
      // A mention of the Agent that waits for this one's results is its way back, which the return already covers.
      const awaiting = new Set(round?.handOvers
        .filter(item => item.closed === undefined && item.members.includes(fromResident))
        .map(item => item.by))
      const asked = round?.turns.get(fromResident)?.last?.messageId
      // A teammate working on the same message beside the author only hears a remark about shared work; one busy
      // with something else gets the new work in its running turn.
      const accepted = state.budget.filterPeerHandoffs(fromResident, candidates.filter(id => !awaiting.has(id)))
        .filter((id) => {
          const turn = round?.turns.get(id)
          return turn === undefined || !isActive(turn) || turn.phase === 'queued' || turn.last?.messageId !== asked
        })
      handOverTo({
        channelId,
        from: fromResident,
        messageId: replyMessageId,
        targets: accepted.map(id => ({ resident: ResidentId(id), mentioned: true })),
      })
    },

    canPostReply(channelId, resident, text, turn) {
      return stateOf(channelId).budget.canPostReply(resident, text, turn, c.now())
    },

    onAgentTurnSettled(sessionId, channelId, resident, outcome) {
      if (disposed || cancelled.delete(sessionId)) return
      const state = stateOf(channelId)
      state.budget.recordSpeaker(resident)
      const turn = state.round?.turns.get(resident)
      if (turn === undefined) return
      // Another Session of the same Agent in this conversation says nothing about this turn.
      if (turn.phase !== 'starting' && turn.sessionId !== sessionId) return
      if (turn.phase === 'starting') {
        turn.early = outcome
        return
      }
      if (turn.phase === 'running' || turn.phase === 'waiting-approval') settle(channelId, turn, outcome)
    },

    recordHumanTurn(channelId, singleAddressedAgent) {
      const state = stateOf(channelId)
      state.budget.onHumanTurn()
      state.halted.clear()
      state.lastAddressedAgent = singleAddressedAgent
    },

    lastAddressedAgent(channelId) {
      return channels.get(channelId)?.lastAddressedAgent
    },

    stopChannel(channelId, resident) {
      const state = stateOf(channelId)
      const round = state.round
      const stopped = new Set<string>()
      const sessions = new Set<string>()
      const wanted = (id: string): boolean => resident === undefined || id === resident
      for (const [id, turn] of round?.turns ?? []) {
        if (!wanted(id)) continue
        if (turn.sessionId !== undefined) sessions.add(turn.sessionId)
        if (!isActive(turn)) continue
        stopped.add(id)
        turn.abort?.abort()
        release(turn)
        const replaced: Turn = { ...turn, unread: [], delivering: false, abort: undefined, early: undefined }
        setPhase(replaced, 'stopped', 'person-stopped')
        round?.turns.set(id, replaced)
      }
      for (const handOver of round?.handOvers ?? []) {
        if (handOver.closed === undefined && (resident === undefined || handOver.by === resident)) handOver.closed = 'stopped'
      }
      for (const id of stopped) state.halted.add(id)
      for (const sessionId of sessions) cancelSession(sessionId)
      const topic = TopicKey(`chat:${channelId}`)
      for (const agent of c.residents.list()) {
        if (!wanted(agent.id)) continue
        for (const thread of c.residents.threads?.(agent.id) ?? []) {
          if (thread.topicKey !== topic || sessions.has(thread.sessionId)) continue
          // A thread outside the round is stopped only while it runs; a cold one is never opened.
          if (cancelSession(thread.sessionId, true)) {
            stopped.add(agent.id)
            state.halted.add(agent.id)
          }
        }
      }
      advance(channelId)
      return [...stopped]
    },

    continueRound(channelId, roundId, resident) {
      const state = stateOf(channelId)
      const round = state.round
      if (round === undefined || round.id !== roundId) refuse('round.superseded')
      const ended = [...round.turns.values()].filter(turn => (resident === undefined || turn.resident === resident)
        && (turn.phase === 'interrupted' || turn.phase === 'failed' || turn.phase === 'stopped'))
      const continued: string[] = []
      for (const turn of ended) {
        const again = turn.last ?? turn.jobs[0]
        if (again === undefined) continue
        state.halted.delete(turn.resident)
        round.turns.set(turn.resident, newTurn(turn.resident, [
          { ...again, turnKey: `again-${randomUUID()}` },
          ...turn.jobs.filter(job => job !== again),
        ]))
        continued.push(turn.resident)
      }
      if (continued.length === 0) refuse('round.nothing-to-continue')
      // A hand-over with a member working again owes its author the results again.
      for (const handOver of round.handOvers) {
        if (handOver.members.some(member => continued.includes(member))) handOver.closed = undefined
        if (handOver.closed !== undefined) continue
        const author = round.turns.get(handOver.by)
        if (author === undefined) continue
        // Results not yet delivered would be incomplete; they come back once every member finished.
        author.jobs = author.jobs.filter(job => job.returnOf !== handOver.id)
        if (author.phase === 'queued' && author.jobs.length === 0) setPhase(author, 'done')
      }
      advance(channelId)
      return continued
    },

    snapshot(channelId) {
      const round = channels.get(channelId)?.round
      if (round === undefined || round.turns.size === 0) return undefined
      const turns = [...round.turns.values()]
      const speaking = turns.find(turn => turn.phase === 'running')
        ?? turns.find(turn => turn.phase === 'starting')
        ?? turns.find(turn => turn.phase === 'waiting-approval')
      return {
        ...(speaking === undefined ? {} : { speaking: speaking.resident }),
        position: speaking === undefined
          ? Math.min(turns.length, turns.filter(turn => !isActive(turn)).length + 1)
          : turns.indexOf(speaking) + 1,
        total: turns.length,
        waiting: turns.filter(turn => turn.phase === 'queued').map(turn => turn.resident),
        agents: turns.map(publicState),
        round: round.id,
      }
    },

    async flush() {
      while (writes.size > 0) await Promise.all([...writes.values()])
    },

    dispose() {
      disposed = true
      for (const stop of stops) stop()
      for (const state of channels.values()) {
        for (const turn of state.round?.turns.values() ?? []) {
          turn.abort?.abort()
          release(turn)
        }
      }
      channels.clear()
    },
  }
}
