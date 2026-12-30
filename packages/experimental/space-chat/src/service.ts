/**
 * Space-chat provider: channels, messages, resident delivery, bus projection, and card actions.
 * @module @moonweaveai/orsus-experimental-space-chat/service
 */

import { createHash } from 'node:crypto'
import type { Agent } from '@moonweaveai/orsus-agent'
import type { AgentBusService, BusEnvelope } from '@moonweaveai/orsus-experimental-agent-bus/types'
import { dedupeMembers, deliverToAgent, memberKey } from '@moonweaveai/orsus-experimental-agent-bus'
import { brandString } from '@moonweaveai/orsus-brand'
import type { AdmissionDecision, DirectMessageDecision, DutyService, TriggerEventId, TriggerPrincipalId, TriggerTrust } from '@moonweaveai/orsus-experimental-duty/types'
import type { ResidentService } from '@moonweaveai/orsus-experimental-resident'
import { ResidentId, TopicKey, type DutySpec, type MemberRef } from '@moonweaveai/orsus-experimental-resident/types'
import { createUserMessage, type UserMessage } from '@moonweaveai/orsus-llm'
import type { Domain } from '@moonweaveai/orsus-storage-domain'
import type { Clock } from '@moonweaveai/orsus-util-time'
import type { LoggedChatMessage } from './deliveries.ts'
import { SpaceChatError } from './errors.ts'
import {
  chatSource, frameChatMessage,
  type ChatFloorState, type ChatGroupFrame, type ChatMissionDirective, type ChatTranscriptEntry,
  type ChatWaveContext, type ChatWaveLedgerEntry,
} from './frame.ts'
import type { chatChannelDomainSpec, chatLinkDomainSpec, chatMessageDomainSpec, chatPreferenceDomainSpec, chatReadDomainSpec } from './schema.ts'
import {
  ChannelId, ChatAttachmentId, ChatMessageId,
  type ChatAddressing, type ChatChannel, type ChatDelivery, type ChatDirect, type ChatHandoff, ChatHandoffGrant, type ChatHandoffState,
  type ChatMessage, type ChatPreference, type ChatRef, type ChatSessionLink,
  type ChatTaskStore, type CreateGroupRequest, type DeletedGroup, type LeaveGroupResult, type RemoveMemberResult, type UpdateGroupRequest,
  type ChatDeliveryMode, type ChatFailurePhase, type ConvertToTaskResult, type CreateChannelRequest, type PostedChat,
  type PostMessageRequest,
  type ReassignResult, type SpaceChatService, type TriggerEvent,
} from './types.ts'
import type { BusThread, SendReceipt } from '@moonweaveai/orsus-experimental-agent-bus/types'

type ChannelDomain = Domain<typeof chatChannelDomainSpec>
type MessageDomain = Domain<typeof chatMessageDomainSpec>
type ReadDomain = Domain<typeof chatReadDomainSpec>
type PreferenceDomain = Domain<typeof chatPreferenceDomainSpec>
type LinkDomain = Domain<typeof chatLinkDomainSpec>

/** Stored freeze reasons; a thread's state is read back from them. */
const HOP_CAP_REASON = 'Hop limit reached in the group'
const STOPPED_REASON = 'Stopped from the group'
/** Handoffs one grant adds. */
const HANDOFF_GRANT = 2

/** Limits validated by the plugin Config and passed to the service. */
export interface SpaceChatLimits {
  /** Most recipients besides the creator in one group. */
  readonly maxGroupRecipients: number
  /** Agent envelopes in one handoff thread before it is frozen and shown as capped. A group may lower this. */
  readonly maxHandoffHops: number
  readonly defaultHandoffHops: number
  /** Days a deleted group stays restorable before it is permanently removed. */
  readonly groupRetentionDays: number
}

/** Per-delivery wave slicing and room-blackboard options accepted by `postMessage`, `deliverStep`, and `deliverFloorTurn`. */
export interface ChatWaveDeliveryOptions {
  /** When `false`, stores the message without delivering it to channel agents. Defaults to `true`. */
  readonly deliver?: boolean | undefined
  /** Exclusive slice assigned to the targeted agent, or a per-resident map keyed by resident id. */
  readonly assignedSlice?: string | Readonly<Record<string, string>> | undefined
  /** Active wave ledger entries describing teammates' slices and statuses. */
  readonly waveLedger?: readonly ChatWaveLedgerEntry[] | undefined
  /** Optional map of human principal ids to display names for blackboard transcript labels. */
  readonly humanNames?: Readonly<Record<string, string>> | undefined
  /** Sequential floor-control state injected into `<floor_control>` for ordered group speaking turns. */
  readonly floorState?: ChatFloorState | undefined
  /** Structured cybernetic mission directive injected cleanly without upstream conversational noise. */
  readonly missionDirective?: ChatMissionDirective | undefined
  /** When true, include replies posted after the referenced trigger message in `<room_blackboard>`. */
  readonly includeAfterCurrent?: boolean | undefined
  /** Human member sponsoring an agent-to-agent continuation so owner trust carries through. */
  readonly sponsorHuman?: Extract<MemberRef, { kind: 'human' }> | undefined
  /** Aborted when the delivery must not start a turn anymore. */
  readonly signal?: AbortSignal | undefined
  /** Distinguishes a repeated delivery of the same message to the same resident. */
  readonly turnKey?: string | undefined
}

/** Targeted per-step delivery request used by a collaboration coordinator to deliver an isolated slice. */
export interface DeliverStepRequest {
  readonly channelId: ChannelId
  readonly resident: ResidentId
  readonly author: MemberRef
  readonly content: string
  readonly messageId?: ChatMessageId | undefined
  readonly assignedSlice: string
  readonly waveLedger?: readonly ChatWaveLedgerEntry[] | undefined
  readonly humanNames?: Readonly<Record<string, string>> | undefined
  readonly floorState?: ChatFloorState | undefined
  /** Aborted when the delivery must not start a turn anymore. */
  readonly signal?: AbortSignal | undefined
}

/** Targeted sequential floor-turn delivery request for one active agent member of a channel. */
export interface DeliverFloorTurnRequest {
  readonly channelId: ChannelId
  readonly messageId: ChatMessageId
  readonly resident: ResidentId
  /** Set for a turn that shares a round with teammates; the room blackboard then includes their later replies. */
  readonly floorState?: ChatFloorState | undefined
  readonly missionDirective?: ChatMissionDirective | undefined
  readonly humanNames?: Readonly<Record<string, string>> | undefined
  readonly sponsorHuman?: Extract<MemberRef, { kind: 'human' }> | undefined
  /** Whether the message asks this resident, rather than reaching it through a covering duty. Defaults to `true`. */
  readonly mentioned?: boolean | undefined
  /** Aborted when the delivery must not start a turn anymore. */
  readonly signal?: AbortSignal | undefined
  /** Distinguishes a repeated delivery of the same message to the same resident. */
  readonly turnKey?: string | undefined
}

/** Suffix that makes a repeated or later-positioned delivery of one message its own delivery. */
function turnSuffixOf(options: ChatWaveDeliveryOptions | undefined): string {
  if (options?.turnKey !== undefined) return `:floor:${options.turnKey}`
  const position = options?.floorState?.turnPosition
  return position !== undefined && position > 1 ? `:floor:${position}` : ''
}

const TEST_LIMITS: SpaceChatLimits = { maxGroupRecipients: 5, maxHandoffHops: 8, defaultHandoffHops: 6, groupRetentionDays: 30 }
const DAY_MS = 86_400_000
const MAX_REACTION_EMOJI = 16
const MAX_REACTIONS_PER_MESSAGE = 8
const MAX_GROUP_NAME = 80
const MAX_GROUP_OUTCOME = 280
const ROOM_BLACKBOARD_LIMIT = 20

const MENTION_AT = /(?:^|(?<=[\s(（【「『,，.。!！?？:：;；]))@/gu
const TRAILING_MENTION_PUNCT = /[,，.。!！?？:：;；)）】」』]+$/u

/**
 * Stored space chat. Card actions call `ctx.agentBus` with the human actor.
 */
export class SpaceChat implements SpaceChatService {
  private stopped = false
  /** Threads whose allowance is being written. */
  private readonly granting = new Set<string>()
  private readonly converting = new Map<ChatMessageId, Promise<ConvertToTaskResult>>()
  /** Posts with a request id that are still being stored. */
  private readonly posting = new Map<ChatMessageId, Promise<PostedChat>>()
  /** One find-or-create in flight per member pair. */
  private readonly opening = new Map<string, Promise<ChatChannel>>()

  /**
   * @param channelDomain - open `chat_channel` domain.
   * @param messageDomain - open `chat_message` domain.
   * @param readDomain - open `chat_read` domain.
   * @param residents - resident threads that receive chat deliveries.
   * @param bus - agent bus for projection and card actions.
   * @param clock - clock for timestamps.
   * @param createId - id source. The service prefixes channel and message ids.
   * @param taskStore - Space task create and owner change, when mounted.
   * @param duties - duty admission or a resolver for the currently mounted service. It gates every resident delivery when present.
   * @param report - receives each contained failure (delivery, task write, backlink write) that is also in the result.
   * @param preferenceDomain - open `chat_preference` domain; preference calls fail without it.
   * @param limits - group size and handoff hop caps from the validated plugin config.
   * @param linkDomain - open `chat_link` domain; link calls fail without it.
   * @param humanName - optional principal-id to display-name resolver for room blackboard labels.
   * @param isOwnerPrincipal - verifies whether a human principal currently holds active owner standing; omitted fails closed.
   */
  constructor(
    private readonly channelDomain: ChannelDomain,
    private readonly messageDomain: MessageDomain,
    private readonly readDomain: ReadDomain,
    private readonly residents: ResidentService,
    private readonly bus: AgentBusService,
    private readonly clock: Clock,
    private readonly createId: () => string,
    private readonly taskStore: ChatTaskStore | undefined,
    private readonly duties: DutyService | (() => DutyService | undefined) | undefined,
    private readonly report: (error: unknown) => void,
    private readonly preferenceDomain?: PreferenceDomain,
    private readonly limits: SpaceChatLimits = TEST_LIMITS,
    private readonly linkDomain?: LinkDomain,
    private readonly humanName?: (principal: string) => string | undefined,
    private readonly isOwnerPrincipal?: (principal: string, spaceId?: string) => boolean,
    private readonly announce?: (message: ChatMessage, channel: ChatChannel) => void,
  ) {}

  /**
   * Stop accepting calls.
   */
  stop(): void {
    this.stopped = true
  }

  async createChannel(request: CreateChannelRequest): Promise<ChatChannel> {
    this.assertRunning()
    requireText(request.scope.ref, 'scope-invalid', 'A channel scope ref must not be empty.')
    if (request.members.length === 0) {
      throw new SpaceChatError('members-invalid', 'A channel must have at least one member.')
    }
    const members = dedupeMembers(request.members)
    const channel: ChatChannel = {
      id: ChannelId(`channel-${this.createId()}`),
      scope: request.scope,
      ...(request.topic?.trim() ? { topic: request.topic.trim() } : {}),
      members,
      ...(request.projectionOf === undefined ? {} : { projectionOf: request.projectionOf }),
    }
    await this.channelDomain.table('channel').put(channel.id, channel)
    return channel
  }

  groupLimits(): SpaceChatLimits {
    return { ...this.limits, defaultHandoffHops: this.unchosenHops() }
  }

  async createGroup(creator: MemberRef, request: CreateGroupRequest): Promise<ChatChannel> {
    this.assertRunning()
    this.assertHuman(creator)
    const recipients = dedupeMembers(request.members).filter(member => memberKey(member) !== memberKey(creator))
    if (recipients.length < 2 || recipients.length > this.limits.maxGroupRecipients) {
      throw new SpaceChatError('members-invalid', `A group needs 2 to ${this.limits.maxGroupRecipients} recipients besides you.`)
    }
    const group = this.groupFields(
      { name: request.name, outcome: request.outcome, lead: request.lead, replyMode: 'lead', createdBy: creator },
      [creator, ...recipients],
    )
    const channel: ChatChannel = {
      id: ChannelId(`channel-${this.createId()}`),
      scope: { kind: 'group', ref: `group-${this.createId()}` },
      members: [creator, ...recipients],
      group,
    }
    await this.channelDomain.table('channel').put(channel.id, channel)
    return channel
  }

  async updateGroup(channelId: ChannelId, patch: UpdateGroupRequest, actor: MemberRef): Promise<ChatChannel> {
    this.assertRunning()
    const channel = this.requireGroup(channelId, actor)
    const { humanLead: heldLead, maxHops: heldHops, ...held } = channel.group
    const maxHops = patch.maxHops === undefined ? heldHops : patch.maxHops ?? undefined
    const humanLead = patch.humanLead === undefined ? heldLead : patch.humanLead ?? undefined
    const group = this.groupFields({
      ...held,
      name: patch.name ?? channel.group.name,
      outcome: patch.outcome ?? channel.group.outcome,
      lead: patch.lead ?? channel.group.lead,
      ...humanLead === undefined ? {} : { humanLead },
      replyMode: patch.replyMode ?? channel.group.replyMode ?? 'lead',
      ...(maxHops === undefined ? {} : { maxHops }),
    }, channel.members)
    const next: ChatChannel = { ...channel, group }
    await this.channelDomain.table('channel').put(next.id, next)
    return next
  }

  async addMember(channelId: ChannelId, member: MemberRef, actor: MemberRef): Promise<ChatChannel> {
    this.assertRunning()
    const channel = this.requireGroup(channelId, actor)
    if (isMember(channel, member)) return channel
    const maxMembers = this.limits.maxGroupRecipients + 1
    if (channel.members.length >= maxMembers) {
      throw new SpaceChatError(
        'members-invalid',
        `A group holds at most ${maxMembers} members (${this.limits.maxGroupRecipients} recipients besides its creator).`,
      )
    }
    const left = channel.left?.filter(item => memberKey(item.member) !== memberKey(member))
    const { left: _previous, ...rest } = channel
    const next: ChatChannel = {
      ...rest, members: [...channel.members, member], ...(left === undefined || left.length === 0 ? {} : { left }),
    }
    await this.channelDomain.table('channel').put(next.id, next)
    return next
  }

  async removeMember(channelId: ChannelId, member: MemberRef, actor: MemberRef): Promise<RemoveMemberResult> {
    this.assertRunning()
    const channel = this.requireGroup(channelId, actor)
    if (!isMember(channel, member)) throw new SpaceChatError('members-invalid', 'The member is not in this group.')
    if (channel.members.length <= 3) throw new SpaceChatError('members-invalid', 'A group keeps at least three members.')
    if (member.kind !== 'agent' || member.resident !== channel.group.lead) return this.detach(channel, member, actor, false)
    // The next agent member takes over, so a group always has a lead.
    const heir = channel.members.flatMap(item => item.kind === 'agent' && item.resident !== member.resident ? [item.resident] : [])[0]
    if (heir === undefined) throw new SpaceChatError('members-invalid', 'The last agent in a group cannot be removed.')
    return this.detach({ ...channel, group: { ...channel.group, lead: heir } }, member, actor, false)
  }

  async leaveGroup(channelId: ChannelId, actor: MemberRef): Promise<LeaveGroupResult> {
    this.assertRunning()
    this.assertHuman(actor)
    const channel = this.requireGroup(channelId, actor)
    if (!channel.members.some(item => item.kind === 'human' && memberKey(item) !== memberKey(actor))) {
      throw new SpaceChatError('members-invalid', 'The last person in a group cannot leave it; delete it instead.')
    }
    if (channel.members.length <= 3) throw new SpaceChatError('members-invalid', 'A group keeps at least three members.')
    return this.detach(channel, actor, actor, true)
  }

  async deleteGroup(channelId: ChannelId, actor: MemberRef): Promise<DeletedGroup> {
    this.assertRunning()
    const channel = this.requireStoredGroup(channelId)
    this.assertGroupMember(channel, actor)
    if (channel.deletedAt !== undefined) throw new SpaceChatError('group-deleted', 'This group is already deleted.')
    await this.freezeHandoffs(this.handoffsOf(channel), actor, 'The group was deleted')
    const deletedAt = this.clock.now().getTime()
    const next: ChatChannel = { ...channel, deletedAt }
    await this.channelDomain.table('channel').put(next.id, next)
    return { channel: next, name: channel.group.name, deletedAt, restorableUntil: deletedAt + this.limits.groupRetentionDays * DAY_MS }
  }

  async restoreGroup(channelId: ChannelId, actor: MemberRef): Promise<ChatChannel> {
    this.assertRunning()
    const channel = this.requireStoredGroup(channelId)
    this.assertGroupMember(channel, actor)
    if (channel.deletedAt === undefined || this.retentionEnded(channel.deletedAt)) {
      throw new SpaceChatError('channel-not-found', 'This group is not deleted or can no longer be restored.')
    }
    const { deletedAt: _deleted, ...next } = channel
    await this.channelDomain.table('channel').put(next.id, next)
    return next
  }

  deletedGroups(actor: MemberRef): readonly DeletedGroup[] {
    this.assertRunning()
    return [...this.channelDomain.table('channel').entries()].flatMap(([, channel]) =>
      channel.group !== undefined && channel.deletedAt !== undefined && !this.retentionEnded(channel.deletedAt) && isMember(channel, actor)
        ? [{
          channel, name: channel.group.name, deletedAt: channel.deletedAt,
          restorableUntil: channel.deletedAt + this.limits.groupRetentionDays * DAY_MS,
        }] : [])
      .sort((left, right) => right.deletedAt - left.deletedAt)
  }

  async retireArchivedAgents(): Promise<number> {
    this.assertRunning()
    let moved = 0
    for (const [, stored] of [...this.channelDomain.table('channel').entries()]) {
      if (stored.group === undefined || stored.deletedAt !== undefined) continue
      let channel: ChatChannel = stored
      for (const member of stored.members) {
        if (member.kind !== 'agent' || this.residents.get(member.resident)?.state !== 'archived') continue
        // The retired agent acts as itself: its open handoffs freeze, and it keeps reading the history.
        channel = (await this.detach(channel, member, member, true)).channel
        moved += 1
      }
    }
    return moved
  }

  async purgeExpiredGroups(): Promise<number> {
    this.assertRunning()
    const expired = [...this.channelDomain.table('channel').entries()].map(([, channel]) => channel)
      .filter(channel => channel.deletedAt !== undefined && this.retentionEnded(channel.deletedAt))
    for (const channel of expired) {
      await this.deleteChannelCascade(channel)
    }
    return expired.length
  }

  /**
   * Remove legacy auto-bridged messaging channels (`scope.kind === 'group'` and `scope.ref` prefixed with `'integration:'`)
   * created by the retired chat-messages bridge, together with their messages, read cursors, preferences, and links.
   * User-created groups and direct messages are untouched.
   * @returns number of purged legacy integration channels.
   */
  async purgeLegacyIntegrationGroups(): Promise<number> {
    this.assertRunning()
    const legacy = [...this.channelDomain.table('channel').entries()].map(([, channel]) => channel)
      .filter(channel => channel.scope.kind === 'group' && channel.scope.ref.startsWith('integration:'))
    for (const channel of legacy) {
      await this.deleteChannelCascade(channel)
    }
    return legacy.length
  }

  private async deleteChannelCascade(channel: ChatChannel): Promise<void> {
    // Rows keyed by the channel go first: a crash leaves the channel, and the next sweep finishes.
    for (const [id, message] of [...this.messageDomain.table('message').entries()]) {
      if (message.channelId !== channel.id) continue
      // A deleted original goes for good here, so its copies drop the text they were keeping for a restore.
      if (message.deleted !== undefined) await this.forEachCopy(id, ({ withheld: _withheld, ...copy }) => copy)
      await this.messageDomain.table('message').delete(id)
    }
    await deleteChannelRows(this.readDomain.table('cursor'), channel.id)
    if (this.preferenceDomain !== undefined) await deleteChannelRows(this.preferenceDomain.table('preference'), channel.id)
    if (this.linkDomain !== undefined) await deleteChannelRows(this.linkDomain.table('link'), channel.id)
    await this.channelDomain.table('channel').delete(channel.id)
  }

  async linkSession(channelId: ChannelId, sessionId: string, actor: Extract<MemberRef, { kind: 'human' }>): Promise<ChatSessionLink> {
    this.assertRunning()
    this.assertMember(this.requireChannel(channelId), actor)
    requireText(sessionId, 'session-invalid', 'A Session id must not be empty.')
    const table = this.requireLinks().table('link')
    const key = JSON.stringify([channelId, sessionId])
    const existing = table.get(key)
    if (existing !== undefined) return existing
    const link: ChatSessionLink = { channelId, sessionId, linkedAt: this.clock.now().getTime(), linkedBy: actor }
    await table.put(key, link)
    return link
  }

  sessionLinks(channelId: ChannelId, actor: MemberRef): readonly ChatSessionLink[] {
    this.assertRunning()
    this.assertMember(this.requireChannel(channelId), actor)
    return [...this.requireLinks().table('link').entries()].map(([, link]) => link)
      .filter(link => link.channelId === channelId).sort((left, right) => left.linkedAt - right.linkedAt)
  }

  groupHoldsSession(sessionId: string, member: Extract<MemberRef, { kind: 'human' }>): boolean {
    return this.channels(member).some((channel) => {
      if (channel.scope.kind !== 'group') return false
      if (this.sessionLinks(channel.id, member).some(link => link.sessionId === sessionId)) return true
      const topic = TopicKey(`chat:${channel.id}`)
      return channel.members.some(participant => participant.kind === 'agent'
        && this.residents.threads(participant.resident).some(thread => thread.topicKey === topic && thread.sessionId === sessionId))
    })
  }

  preferences(actor: Extract<MemberRef, { kind: 'human' }>): ReadonlyMap<ChannelId, ChatPreference> {
    this.assertRunning()
    const found = new Map<ChannelId, ChatPreference>()
    for (const channel of this.channels(actor)) {
      const row = this.requirePreferences().table('preference').get(readPositionKey(channel.id, actor.principal))
      if (row !== undefined) found.set(channel.id, row)
    }
    return found
  }

  async setPreference(
    channelId: ChannelId, patch: Partial<ChatPreference>, actor: Extract<MemberRef, { kind: 'human' }>,
  ): Promise<ChatPreference> {
    this.assertRunning()
    this.assertMember(this.requireChannel(channelId), actor)
    const key = readPositionKey(channelId, actor.principal)
    return this.requirePreferences().transaction((tx) => {
      this.assertRunning()
      this.assertMember(this.requireChannel(channelId), actor)
      const table = tx.table('preference')
      const previous = table.get(key)
      const cutoff = previous?.clearedThrough
      const requested = patch.clearedThrough
      const retain = cutoff !== undefined && requested !== undefined
        && (cutoff.at > requested.at || (cutoff.at === requested.at && cutoff.id.localeCompare(requested.id) > 0))
      const next: ChatPreference = {
        pinned: false, hidden: false, ...previous, ...patch,
        ...(patch.pinned === true && patch.hidden === undefined ? { hidden: false } : {}),
        ...(retain ? { clearedThrough: cutoff } : {}),
      }
      table.put(key, next)
      return next
    })
  }

  /**
   * Take deleted messages out of what one Session sends to its model from now on. A delivery that carried a deleted
   * message is replaced, and a later delivery that quoted one in its room history loses that line. The replacement is
   * a Session event, so the request is still rebuilt from the log.
   * @param session - the Session about to start a model step.
   * @param deliveries - chat messages in its log.
   */
  redactDeleted(session: Agent['session'], deliveries: readonly LoggedChatMessage[]): void {
    if (deliveries.length === 0) return
    const table = this.messageDomain.table('message')
    let removed: ReadonlyMap<ChannelId, readonly ChatMessage[]> | undefined
    const messageAt = new Map(deliveries.map(delivery => [delivery.seq, delivery.message]))
    const messages = new Map(session.deriveMessages().map(message => [message.id as string, message]))
    for (const seq of [...session.surface.nodes]) {
      const delivered = messages.get(messageAt.get(seq) ?? '')
      if (delivered?.role !== 'user' || delivered.source.kind !== 'chat') continue
      const source = delivered.source
      const channelId = source.channelId as ChannelId
      removed ??= this.removedMessages()
      const gone = removed.get(channelId) ?? []
      const text = delivered.content.map(block => block.type === 'text' ? block.text : '').join('')
      if (text === DELETED_DELIVERY) continue
      const own = gone.some(message => message.id === source.messageId) || table.get(ChatMessageId(source.messageId)) === undefined
      const kept = own ? DELETED_DELIVERY : withoutQuoted(text, gone.map(message => message.content))
      if (kept === text) continue
      session.append('user/message', createUserMessage({ content: [{ type: 'text', text: kept }], source }), {
        surfaceOp: { op: 'replace', startSeq: seq, endSeq: seq }, sourceEventSeqs: [seq],
      })
    }
  }

  /** Messages that agents must no longer read: deleted ones, and those a person cleared from their direct message. */
  private removedMessages(): ReadonlyMap<ChannelId, readonly ChatMessage[]> {
    const out = new Map<ChannelId, ChatMessage[]>()
    const preferences = this.requirePreferences().table('preference')
    for (const [, message] of this.messageDomain.table('message').entries()) {
      const channel = this.channelDomain.table('channel').get(message.channelId)
      const cleared = channel !== undefined && channel.group === undefined && channel.members.some((member) => {
        if (member.kind !== 'human') return false
        const preference = preferences.get(readPositionKey(channel.id, member.principal))
        const cut = preference?.clearedThrough
        return preference?.removed?.includes(message.id) === true
          || (cut !== undefined && (message.createdAt < cut.at || (message.createdAt === cut.at && message.id.localeCompare(cut.id) <= 0)))
      })
      if (message.deleted === undefined && !cleared) continue
      const list = out.get(message.channelId)
      if (list === undefined) out.set(message.channelId, [message])
      else list.push(message)
    }
    return out
  }

  handoffs(channelId: ChannelId, actor: MemberRef): readonly ChatHandoff[] {
    this.assertRunning()
    const channel = this.requireChannel(channelId)
    this.assertMember(channel, actor)
    return this.handoffsOf(channel)
  }

  private handoffsOf(channel: ChatChannel): readonly ChatHandoff[] {
    if (channel.group === undefined) return []
    const out: ChatHandoff[] = []
    const seen = new Set<string>()
    for (const member of channel.members) {
      for (const thread of this.bus.threads(member)) {
        if (seen.has(thread.id) || !allBelong(thread.participants, channel.members)) continue
        seen.add(thread.id)
        const handoff = this.handoffOf(thread, member, channel)
        if (handoff !== undefined) out.push(handoff)
      }
    }
    return out
  }

  /** Agent envelopes one handoff thread of the channel may hold: the group's choice, else the configured default. */
  private hopCap(channel: ChatChannel): number {
    const chosen = channel.group?.maxHops
    return chosen === undefined ? this.unchosenHops() : Math.min(chosen, this.limits.maxHandoffHops)
  }

  /** The limit in force without a group's choice: the configured default, within the bus's hop limit. */
  private unchosenHops(): number {
    return Math.min(this.limits.defaultHandoffHops, this.limits.maxHandoffHops, this.bus.hopLimit())
  }

  /**
   * The most agent envelopes allowances may carry a thread of the channel to: the group's chosen limit, or the
   * configured default within the bus's hop limit.
   */
  private handoffCeiling(channel: ChatChannel): number {
    return Math.max(this.unchosenHops(), Math.min(channel.group?.maxHops ?? 0, this.limits.maxHandoffHops))
  }

  /**
   * The hop limit people chose for a thread, for the bus to honour. Only a thread whose every holding group set a
   * limit has one, and the strictest of those applies.
   * @param thread - bus thread being sent on.
   * @returns the chosen limit, or undefined to leave the bus at its own.
   */
  chosenHopLimit(thread: BusThread): number | undefined {
    if (this.stopped) return undefined
    const holding = this.allChannels().filter(channel => channel.group !== undefined && channel.deletedAt === undefined
      && allBelong(thread.participants, channel.members))
    if (holding.length === 0 || holding.some(channel => channel.group?.maxHops === undefined)) return undefined
    const granted = this.grantedHops(thread.id)
    return Math.min(...holding.map(channel => this.threadCap(channel, granted)))
  }

  /** Envelopes members added to one thread, whichever group they allowed them from. */
  private grantedHops(threadId: string): number {
    let total = 0
    for (const [, channel] of this.channelDomain.table('channel').entries()) {
      for (const grant of channel.handoffGrants ?? []) if (grant.threadId === threadId) total += grant.hops
    }
    return total
  }

  /** The group's cap for one thread; grants never carry it past the deployment's. */
  private threadCap(channel: ChatChannel, granted: number): number {
    const cap = this.hopCap(channel)
    return Math.max(cap, Math.min(cap + granted, this.handoffCeiling(channel)))
  }

  /** Freeze the open handoffs `involving` selects, before the change that makes them unreachable is stored. */
  private async freezeHandoffs(handoffs: readonly ChatHandoff[], actor: MemberRef, reason: string): Promise<readonly ChatHandoff[]> {
    const open = handoffs.filter(handoff => handoff.state === 'asking' || handoff.state === 'needs-you' || handoff.state === 'working')
    for (const handoff of open) await this.bus.freeze(handoff.threadId as BusThread['id'], reason, actor)
    return open
  }

  private async detach(channel: ChatChannel, member: MemberRef, actor: MemberRef, keepHistory: boolean): Promise<RemoveMemberResult> {
    const involved = this.handoffsOf(channel).filter(handoff => member.kind === 'agent'
      && (handoff.from === member.resident || handoff.to === member.resident))
    const cancelled = await this.freezeHandoffs(involved, actor, 'A member left the group')
    const left = [...(channel.left ?? []).filter(item => memberKey(item.member) !== memberKey(member)),
      ...(keepHistory ? [{ member, at: this.clock.now().getTime() }] : [])]
    const { left: _previous, ...rest } = channel
    const currentGroup = channel.group as NonNullable<ChatChannel['group']>
    const { humanLead: lead, ...group } = currentGroup
    const next: ChatChannel = {
      ...rest, members: channel.members.filter(item => memberKey(item) !== memberKey(member)), ...(left.length === 0 ? {} : { left }),
      group: lead !== undefined && memberKey(lead) === memberKey(member) ? group : currentGroup,
    }
    await this.channelDomain.table('channel').put(next.id, next)
    return { channel: next, cancelled }
  }

  private retentionEnded(deletedAt: number): boolean {
    return this.clock.now().getTime() - deletedAt > this.limits.groupRetentionDays * DAY_MS
  }

  async stopHandoff(channelId: ChannelId, threadId: string, actor: MemberRef): Promise<BusThread> {
    this.assertRunning()
    this.assertHuman(actor)
    if (!this.handoffs(channelId, actor).some(handoff => handoff.threadId === threadId)) {
      throw new SpaceChatError('message-not-found', 'No handoff in this group has that thread.')
    }
    const id = threadId as BusThread['id']
    const thread = this.bus.thread(id)
    // Taking over a capped thread replaces the limit's freeze, so the record names the member's stop.
    if (thread?.state === 'frozen' && thread.frozenReason === HOP_CAP_REASON) await this.bus.unfreeze(id, actor)
    return this.bus.freeze(id, STOPPED_REASON, actor)
  }

  async allowHandoffs(channelId: ChannelId, threadId: string, actor: MemberRef): Promise<ChatHandoff> {
    this.assertRunning()
    if (actor.kind !== 'human') throw new SpaceChatError('actor-not-human', 'Only a member can allow more handoffs.')
    this.requireGroup(channelId, actor)
    const listed = (): ChatHandoff => {
      const found = this.handoffs(channelId, actor).find(handoff => handoff.threadId === threadId)
      if (found === undefined) throw new SpaceChatError('message-not-found', 'No handoff in this group has that thread.')
      return found
    }
    // A second call while one is writing would add the same allowance twice.
    if (this.granting.has(threadId)) throw new SpaceChatError('group-invalid', 'More handoffs are already being allowed.')
    const handoff = listed()
    if (handoff.state !== 'capped') throw new SpaceChatError('group-invalid', 'Only a handoff that reached its limit can be continued.')
    if (handoff.grantable === 0) {
      throw new SpaceChatError('group-invalid', `No more handoffs can be allowed: the limit is ${handoff.ceiling}.`)
    }
    const stored = this.requireStoredChannel(channelId)
    const grant: ChatHandoffGrant = { threadId, hops: handoff.grantable, by: actor, at: this.clock.now().getTime() }
    this.granting.add(threadId)
    try {
      await this.channelDomain.table('channel').put(stored.id, { ...stored, handoffGrants: [...stored.handoffGrants ?? [], grant] })
      const id = threadId as BusThread['id']
      if (this.bus.thread(id)?.state === 'frozen') {
        try {
          await this.bus.unfreeze(id, actor)
        } catch (error) {
          // The allowance and the open thread are recorded together or not at all.
          await this.channelDomain.table('channel').put(stored.id, stored)
          throw error
        }
      }
    } finally {
      this.granting.delete(threadId)
    }
    return listed()
  }

  async stopAgents(channelId: ChannelId, actor: MemberRef, resident?: ResidentId): Promise<readonly ResidentId[]> {
    this.assertRunning()
    this.assertHuman(actor)
    const channel = this.requireChannel(channelId)
    this.assertMember(channel, actor)
    const topic = TopicKey(`chat:${channel.id}`)
    const stopped: ResidentId[] = []
    for (const member of channel.members) {
      if (member.kind !== 'agent' || (resident !== undefined && member.resident !== resident)) continue
      if (!this.residents.threads(member.resident).some(thread => thread.topicKey === topic)) continue
      try {
        const agent = await this.residents.openThread(member.resident, topic)
        if (agent.status !== 'running') continue
        agent.cancel({ kind: 'user' })
        stopped.push(member.resident)
      } catch (error: unknown) {
        // A resident that cannot open its thread has no turn to stop; the rest still stop.
        this.reportFailure(error)
      }
    }
    return stopped
  }

  async openDirect(caller: MemberRef, peer: MemberRef): Promise<ChatChannel> {
    this.assertRunning()
    if (memberKey(caller) === memberKey(peer)) {
      throw new SpaceChatError('members-invalid', 'A direct message needs two different members.')
    }
    const pair = [caller, peer].sort((left, right) => memberKey(left).localeCompare(memberKey(right)))
    const key = JSON.stringify(pair.map(memberKey))
    const pending = this.opening.get(key)
    if (pending !== undefined) return pending
    const run = Promise.resolve(this.directs(caller).find(direct => memberKey(direct.peer) === memberKey(peer))?.channel
      ?? this.createChannel({ scope: { kind: 'dm', ref: directRef(pair) }, members: [caller, peer] }))
    this.opening.set(key, run)
    try {
      return await run
    } finally {
      this.opening.delete(key)
    }
  }

  directs(actor: MemberRef): readonly ChatDirect[] {
    const newest = new Map<ChannelId, ChatMessage>()
    // Oldest first, so the last write for a channel is its newest message.
    const ordered = [...this.messageDomain.table('message').entries()].map(([, message]) => message).sort(compareMessages)
    for (const message of ordered) newest.set(message.channelId, message)
    const activity = (channel: ChatChannel): number => newest.get(channel.id)?.createdAt ?? -1
    const current = new Map<string, ChatDirect>()
    for (const channel of this.allChannels()) {
      if (channel.scope.kind !== 'dm' || channel.projectionOf !== undefined || channel.members.length !== 2
        || !isMember(channel, actor)) continue
      const peer = channel.members.find(member => memberKey(member) !== memberKey(actor))
      /* v8 ignore next -- Stored members are deduplicated, so a two-member channel has one other member. */
      if (peer === undefined) continue
      const held = current.get(memberKey(peer))
      // Channels arrive in id order, so an equally active later channel wins.
      if (held === undefined || activity(channel) >= activity(held.channel)) current.set(memberKey(peer), { peer, channel })
    }
    return [...current.values()]
  }

  channel(channelId: ChannelId, actor: MemberRef): ChatChannel | undefined {
    this.assertRunning()
    const channel = this.channelDomain.table('channel').get(channelId)
    return channel !== undefined && channel.deletedAt === undefined && isReader(channel, actor) ? channel : undefined
  }

  channels(actor: MemberRef): readonly ChatChannel[] {
    return this.allChannels().filter(channel => isReader(channel, actor))
  }

  async postMessage(author: MemberRef, request: PostMessageRequest & ChatWaveDeliveryOptions): Promise<PostedChat> {
    this.assertRunning()
    if (request.requestId === undefined) return this.post(author, request)
    const id = ChatMessageId(`msg-${createHash('sha256')
      .update(JSON.stringify([request.channelId, memberKey(author), request.requestId])).digest('hex').slice(0, 32)}`)
    const pending = this.posting.get(id)
    if (pending !== undefined) return { ...await pending, deliveries: [], repeated: true }
    const run = this.post(author, request, id)
    this.posting.set(id, run)
    try {
      return await run
    } finally {
      this.posting.delete(id)
    }
  }

  private async post(
    author: MemberRef,
    request: PostMessageRequest & ChatWaveDeliveryOptions,
    requested?: ChatMessageId,
  ): Promise<PostedChat> {
    const channel = this.requireChannel(request.channelId)
    this.assertMember(channel, author)
    const attachments = request.attachments?.map((file, index) => ({ ...file, id: ChatAttachmentId(String(index + 1)) }))
    const referenceUrls = request.referenceUrls
    const content = attachments?.length || referenceUrls?.length ? request.content : requireText(request.content, 'content-invalid', 'content must not be empty.')
    const refs = this.refsOf(request.refs)
    const route = this.routeOf(channel, request.route)
    const { forwardedFrom } = request
    if (forwardedFrom !== undefined && this.messageDomain.table('message').get(forwardedFrom)?.deleted !== undefined) {
      throw new SpaceChatError('message-deleted', 'The forwarded message was deleted.')
    }
    const traceSteps = request.traceSteps?.filter(step => step.tool.trim() !== '')
    const stored = requested === undefined ? undefined : this.messageDomain.table('message').get(requested)
    const message: ChatMessage = stored ?? {
      id: requested ?? ChatMessageId(`msg-${this.createId()}`),
      channelId: channel.id,
      author,
      content,
      ...(request.notice === undefined ? {} : { notice: request.notice }),
      ...(forwardedFrom === undefined ? {} : { forwardedFrom }),
      refs,
      ...(referenceUrls?.length ? { referenceUrls } : {}),
      ...(attachments?.length ? { attachments } : {}),
      ...(route.length === 0 ? {} : { route }),
      ...(traceSteps !== undefined && traceSteps.length > 0 ? { traceSteps } : {}),
      createdAt: this.clock.now().getTime(),
    }
    const known = new Set(channel.members.flatMap((member) => {
      if (member.kind !== 'agent') return []
      const resident = this.residents.get(member.resident)
      return resident !== undefined && resident.state !== 'archived' ? [member.resident] : []
    }))
    const agentNames = this.channelAgentNames(channel)
    const mentioned = mentionedResidents(content, known, agentNames)
    const covered = respondResidents(this.residents, channel)
    const notAuthor = (id: ResidentId): boolean => author.kind !== 'agent' || author.resident !== id
    const direct = directRecipient(channel, author)
    let routed: { readonly residents: readonly ResidentId[] } | undefined
    if (channel.group !== undefined) {
      if (author.kind === 'human') {
        routed = this.groupTargets(channel.group, mentioned, request.refs, known, route)
      } else {
        const delegated = uniqueResidents([...route, ...mentioned]).filter(notAuthor)
        routed = {
          residents: delegated.length > 0 && this.consecutiveAgentMessages(channel.id) < this.hopCap(channel)
            ? delegated
            : [],
        }
      }
    }
    const addressed = routed !== undefined ? routed.residents
      : direct !== undefined && known.has(direct) ? [direct, ...mentioned, ...route] : [...mentioned, ...route]
    // A group's reply rules replace duty coverage: the lead, owner, or reply target answers, never every duty.
    const targets = uniqueResidents([...addressed, ...(routed === undefined ? covered : [])].filter(notAuthor))
    const mentionedSet = new Set<ResidentId>(addressed)
    const trigger = this.triggerFor(message, channel, targets)
    if (stored === undefined) {
      await this.messageDomain.table('message').put(message.id, message)
      this.announce?.(message, channel)
    }
    const repeated = stored === undefined ? {} : { repeated: true }
    const unavailable: ChatDelivery[] = direct === undefined || known.has(direct) ? []
      : [{ status: 'skipped', resident: direct, reason: 'unavailable' }]
    if (request.deliver === false) {
      const pending = targets.map(resident => ({ resident, mentioned: mentionedSet.has(resident) }))
      return { message: this.requireMessage(message.id), trigger, deliveries: unavailable, pending, ...repeated }
    }
    if (stored !== undefined) return { message: this.requireMessage(message.id), trigger, deliveries: [], repeated: true }
    const waveOptions: ChatWaveDeliveryOptions | undefined =
      request.assignedSlice !== undefined || request.waveLedger !== undefined || request.humanNames !== undefined
        ? {
          ...(request.assignedSlice === undefined ? {} : { assignedSlice: request.assignedSlice }),
          ...(request.waveLedger === undefined ? {} : { waveLedger: request.waveLedger }),
          ...(request.humanNames === undefined ? {} : { humanNames: request.humanNames }),
        }
        : undefined
    const deliveries: ChatDelivery[] = [...unavailable]
    for (const resident of targets) {
      const delivery = await this.deliverResident(message, channel, resident, mentionedSet.has(resident), undefined, waveOptions)
      deliveries.push(delivery)
      if (delivery.status === 'delivered') {
        const { sessionId, via } = delivery
        await this.messageDomain.table('message').update(message.id, current => ({
          ...current, runs: [...(current.runs ?? []), { resident, sessionId, via }],
        }))
      }
    }
    return { message: this.requireMessage(message.id), trigger, deliveries }
  }

  /** Whether an agent member can receive a turn: known, not archived, and in the channel. */
  private isDeliverable(channel: ChatChannel, resident: DeliverStepRequest['resident']): boolean {
    const view = this.residents.get(resident)
    return view !== undefined && view.state !== 'archived' && isMember(channel, { kind: 'agent', resident })
  }

  /** Attach the delivered Session to the stored message, once per resident and Session. */
  private async recordRun(
    messageId: ChatMessage['id'],
    resident: DeliverStepRequest['resident'],
    delivery: Extract<ChatDelivery, { status: 'delivered' }>,
  ): Promise<void> {
    const { sessionId, via } = delivery
    await this.messageDomain.table('message').update(messageId, current =>
      current.runs?.some(run => run.resident === resident && run.sessionId === sessionId)
        ? current
        : { ...current, runs: [...(current.runs ?? []), { resident, sessionId, via }] })
  }

  /**
   * Deliver one isolated collaboration wave slice to a specific active agent member of a channel
   * without duplicating a chat message in the channel timeline.
   * @param request - target channel, resident, originating author, slice objective, and wave ledger.
   * @returns the resident delivery outcome.
   */
  async deliverStep(request: DeliverStepRequest): Promise<ChatDelivery> {
    this.assertRunning()
    const channel = this.requireChannel(request.channelId)
    if (!this.isDeliverable(channel, request.resident)) {
      return { status: 'skipped', resident: request.resident, reason: 'unavailable' }
    }
    const stored = request.messageId === undefined ? undefined : this.messageDomain.table('message').get(request.messageId)
    const deliveryMessage: ChatMessage = stored === undefined
      ? {
        id: ChatMessageId(`step-${this.createId()}`),
        channelId: channel.id,
        author: request.author,
        content: request.content,
        refs: [],
        createdAt: this.clock.now().getTime(),
      }
      : { ...stored, content: request.content }
    const waveOptions: ChatWaveDeliveryOptions = {
      assignedSlice: request.assignedSlice,
      includeAfterCurrent: true,
      ...(request.waveLedger === undefined ? {} : { waveLedger: request.waveLedger }),
      ...(request.humanNames === undefined ? {} : { humanNames: request.humanNames }),
      ...(request.floorState === undefined ? {} : { floorState: request.floorState }),
      ...(request.signal === undefined ? {} : { signal: request.signal }),
    }
    const delivery = await this.deliverResident(deliveryMessage, channel, request.resident, true, undefined, waveOptions)
    if (stored !== undefined && delivery.status === 'delivered') {
      await this.recordRun(stored.id, request.resident, delivery)
    }
    return delivery
  }

  /**
   * Deliver one round turn for a stored channel message to a single active agent member. With a floor state the
   * frame carries `<floor_control>`, and `<room_blackboard>` includes replies committed after `messageId`.
   * @param request - target channel, stored trigger message id, resident, floor state, and optional owner sponsor.
   * @returns the resident delivery outcome.
   */
  async deliverFloorTurn(request: DeliverFloorTurnRequest): Promise<ChatDelivery> {
    this.assertRunning()
    const channel = this.requireChannel(request.channelId)
    if (!this.isDeliverable(channel, request.resident)) {
      return { status: 'skipped', resident: request.resident, reason: 'unavailable' }
    }
    const stored = this.requireMessage(request.messageId)
    const waveOptions: ChatWaveDeliveryOptions = {
      ...(request.floorState === undefined ? {} : { floorState: request.floorState, includeAfterCurrent: true }),
      ...(request.missionDirective === undefined ? {} : { missionDirective: request.missionDirective }),
      ...(request.humanNames === undefined ? {} : { humanNames: request.humanNames }),
      ...(request.sponsorHuman === undefined ? {} : { sponsorHuman: request.sponsorHuman }),
      ...(request.signal === undefined ? {} : { signal: request.signal }),
      ...(request.turnKey === undefined ? {} : { turnKey: request.turnKey }),
    }
    const delivery = await this.deliverResident(
      stored, channel, request.resident, request.mentioned ?? true, undefined, waveOptions)
    if (delivery.status === 'delivered') {
      await this.recordRun(stored.id, request.resident, delivery)
    }
    return delivery
  }

  message(messageId: ChatMessageId, actor: MemberRef): ChatMessage | undefined {
    this.assertRunning()
    const message = this.messageDomain.table('message').get(messageId)
    const channel = message === undefined ? undefined : this.channelDomain.table('channel').get(message.channelId)
    if (message === undefined || channel === undefined || channel.deletedAt !== undefined || !isReader(channel, actor)) return undefined
    const until = departedAt(channel, actor)
    return until === undefined || message.createdAt <= until ? redactDeleted(message) : undefined
  }

  messages(channelId: ChannelId, actor: MemberRef): readonly ChatMessage[] {
    this.assertRunning()
    const channel = this.requireChannel(channelId)
    if (!isReader(channel, actor)) throw new SpaceChatError('not-member', 'The member is not in this channel.')
    const until = departedAt(channel, actor)
    return [...this.messageDomain.table('message').entries()]
      .map(([, message]) => message)
      .filter(message => message.channelId === channelId && (until === undefined || message.createdAt <= until))
      .sort(compareMessages)
      .map(redactDeleted)
  }

  latestMessages(actor: MemberRef): ReadonlyMap<ChannelId, ChatMessage> {
    this.assertRunning()
    const mine = new Map(this.channels(actor).map(channel => [channel.id, departedAt(channel, actor)]))
    const latest = new Map<ChannelId, ChatMessage>()
    for (const [, message] of this.messageDomain.table('message').entries()) {
      const held = latest.get(message.channelId)
      const until = mine.get(message.channelId)
      if (mine.has(message.channelId) && (until === undefined || message.createdAt <= until)
        && (held === undefined || compareMessages(message, held) > 0)) latest.set(message.channelId, redactDeleted(message))
    }
    return latest
  }

  unreadCounts(actor: Extract<MemberRef, { kind: 'human' }>): ReadonlyMap<ChannelId, number> {
    const counts = new Map<ChannelId, number>()
    const positions = new Map<ChannelId, ChatMessage | undefined>()
    const reads = this.readDomain.table('cursor')
    const messages = this.messageDomain.table('message')
    for (const channel of this.channels(actor)) {
      counts.set(channel.id, 0)
      if (!isMember(channel, actor)) continue
      const cursor = reads.get(readPositionKey(channel.id, actor.principal))
      positions.set(channel.id, cursor === undefined ? undefined : messages.get(cursor))
    }
    for (const [, message] of messages.entries()) {
      const count = counts.get(message.channelId)
      if (count === undefined || !positions.has(message.channelId) || memberKey(message.author) === memberKey(actor)) continue
      const position = positions.get(message.channelId)
      if (position === undefined || compareMessages(message, position) > 0) counts.set(message.channelId, count + 1)
    }
    return counts
  }

  async markRead(
    channelId: ChannelId, through: ChatMessageId, actor: Extract<MemberRef, { kind: 'human' }>, authorize?: () => void,
  ): Promise<number> {
    this.assertRunning()
    this.assertMember(this.requireChannel(channelId), actor)
    const message = this.requireMessage(through)
    if (message.channelId !== channelId) throw new SpaceChatError('message-not-found', 'The read position is not in this channel.')
    const key = readPositionKey(channelId, actor.principal)
    await this.readDomain.transaction((tx) => {
      this.assertRunning()
      authorize?.()
      this.assertMember(this.requireChannel(channelId), actor)
      const cursors = tx.table('cursor')
      const position = cursors.get(key)
      const previous = position === undefined ? undefined : this.messageDomain.table('message').get(position)
      if (previous === undefined || compareMessages(message, previous) > 0) cursors.put(key, through)
    })
    /* v8 ignore next -- Membership was just verified, so the channel has a count. */
    return this.unreadCounts(actor).get(channelId) ?? 0
  }

  async convertToTask(messageId: ChatMessageId, actor: MemberRef, spaceId: string, title?: string): Promise<ConvertToTaskResult> {
    this.assertRunning()
    this.assertHuman(actor)
    if (spaceId.trim().length === 0) throw new SpaceChatError('space-invalid', 'spaceId must not be empty.')
    const store = this.requireTaskStore()
    const message = this.requireMessage(messageId)
    const channel = this.requireChannel(message.channelId)
    this.assertMember(channel, actor)
    if (channel.scope.kind !== 'space' || channel.scope.ref !== spaceId) {
      throw new SpaceChatError(
        'space-mismatch',
        'Only a channel scoped to a space converts messages, and spaceId must be that space.',
      )
    }
    const pending = this.converting.get(messageId)
    if (pending !== undefined) return pending
    const run = this.createLinkedTask(store, message, actor, spaceId, title)
    this.converting.set(messageId, run)
    const forget = (): void => { this.converting.delete(messageId) }
    void run.then((result) => { if (result.backlink !== 'failed') forget() }, forget)
    return run
  }

  async reassign(messageId: ChatMessageId, owner: MemberRef, actor: MemberRef): Promise<ReassignResult> {
    this.assertRunning()
    this.assertHuman(actor)
    const projected = this.requireProjected(messageId, actor)
    const threadId = projected.envelope.threadId
    const taskId = taskIdOf(projected.message, projected.envelope)
    if (taskId !== undefined && owner.kind === 'human') {
      throw new SpaceChatError(
        'task-owner-seam',
        'Human task owner writes use ctx.spaceRegistry.saveTask(pageId, expectedRevision, { ownerPrincipalId }). This package calls ctx.spaceRegistry.updatePage(pageId, { assigneeAgentId }) for agent owners only.',
      )
    }
    const store = taskId === undefined ? undefined : this.requireTaskStore()
    const refs = taskId === undefined ? projected.envelope.refs : [{ kind: 'task' as const, id: taskId }]
    const receipt = await this.bus.send(actor, {
      to: owner,
      act: 'handoff',
      content: `Reassigned from chat ${projected.message.id}`,
      threadId,
      refs,
    })
    if (store === undefined || taskId === undefined) {
      return { receipt, thread: receipt.thread, taskId, taskWrite: 'not-linked' }
    }
    try {
      await store.assignTask(taskId, owner, actor)
    } catch (error: unknown) {
      const taskError = new SpaceChatError(
        'task-write-failed',
        'The handoff was sent; the task owner write has an unknown outcome. Inspect the task before retrying.',
        { cause: error },
      )
      this.reportFailure(taskError)
      return { receipt, thread: receipt.thread, taskId, taskWrite: 'failed', taskError }
    }
    return { receipt, thread: receipt.thread, taskId, taskWrite: 'assigned' }
  }

  async handoffRun(messageId: ChatMessageId, resident: ResidentId, actor: MemberRef): Promise<ChatDelivery> {
    this.assertRunning()
    this.assertHuman(actor)
    const message = this.requireMessage(messageId)
    const channel = this.requireChannel(message.channelId)
    this.assertMember(channel, actor)
    const recipient = this.residents.get(resident)
    const duty = recipient?.state === 'archived' ? undefined : recipient?.charter.duties.find(spec => dutyCoversChannel(spec, channel))
    if (duty === undefined || !isMember(channel, { kind: 'agent', resident })) {
      return { status: 'skipped', resident, reason: 'no-route' }
    }
    if (message.runs?.some(run => run.resident === resident)) {
      return { status: 'skipped', resident, reason: 'duplicate' }
    }
    const delivery = await this.deliverResident(message, channel, resident, false, duty.id)
    if (delivery.status === 'delivered') {
      const { sessionId, via } = delivery
      await this.messageDomain.table('message').update(message.id, current => current.runs?.some(run => run.resident === resident)
        ? current
        : { ...current, runs: [...(current.runs ?? []), { resident, sessionId, via }] })
    }
    return delivery
  }

  async freeze(messageId: ChatMessageId, reason: string, actor: MemberRef): Promise<BusThread> {
    this.assertRunning()
    this.assertHuman(actor)
    const projected = this.requireProjected(messageId, actor)
    return this.bus.freeze(projected.envelope.threadId, reason, actor)
  }

  async escalate(messageId: ChatMessageId, actor: MemberRef): Promise<SendReceipt> {
    this.assertRunning()
    this.assertHuman(actor)
    const projected = this.requireProjected(messageId, actor)
    const thread = this.bus.thread(projected.envelope.threadId)
    const extra = projected.envelope.to.kind === 'circle' ? undefined : projected.envelope.to
    const target = escalateTarget(
      thread?.participants ?? [],
      thread?.starter ?? projected.envelope.from,
      actor,
      extra,
    )
    return this.bus.send(actor, {
      to: target,
      act: 'escalate',
      content: `Escalated from chat ${projected.message.id}`,
      threadId: projected.envelope.threadId,
      refs: projected.envelope.refs,
    })
  }

  async editMessage(messageId: ChatMessageId, content: string, actor: MemberRef): Promise<ChatMessage> {
    this.assertRunning()
    const message = this.requireOperable(messageId, actor)
    if (!isSame(message.author, actor) || message.envelopeId !== undefined) {
      throw new SpaceChatError('message-forbidden', 'Only the author can edit a message, and a bus card cannot be edited.')
    }
    if (message.originalDeleted === true) throw new SpaceChatError('message-deleted', 'The forwarded message was deleted.')
    // Readers are served the original's text, so a change to the copy would be stored and never shown.
    if (message.forwardedFrom !== undefined) throw new SpaceChatError('message-forbidden', 'A forwarded message cannot be edited.')
    if (content.trim().length === 0 && (message.attachments?.length ?? 0) === 0 && (message.referenceUrls?.length ?? 0) === 0) {
      throw new SpaceChatError('content-invalid', 'content must not be empty.')
    }
    const at = this.clock.now().getTime()
    return this.messageDomain.table('message').update(messageId, current => current.content === content ? current : {
      ...current, content, editedAt: at, edits: [...(current.edits ?? []), { content: current.content, at }],
    })
  }

  async deleteMessage(messageId: ChatMessageId, actor: MemberRef): Promise<ChatMessage> {
    this.assertRunning()
    const { message, channel } = this.requireOperableIn(messageId, actor)
    if (message.envelopeId !== undefined || !(isSame(message.author, actor) || isCreator(channel, actor))) {
      throw new SpaceChatError('message-forbidden', 'Only the author or the group creator can delete a message, and a bus card cannot be deleted.')
    }
    const at = this.clock.now().getTime()
    const deleted = await this.messageDomain.table('message').update(messageId, current => ({ ...current, deleted: { by: actor, at } }))
    await this.forEachCopy(messageId, ({ content, attachments, ...copy }) => copy.originalDeleted === true ? undefined : {
      ...copy, content: '', originalDeleted: true, withheld: { content, ...(attachments === undefined ? {} : { attachments }) },
    })
    return redactDeleted(deleted)
  }

  async withdrawMessage(messageId: ChatMessageId, actor: MemberRef): Promise<void> {
    this.assertRunning()
    const table = this.messageDomain.table('message')
    const message = table.get(messageId)
    if (message === undefined) return
    if (!isSame(message.author, actor) || message.envelopeId !== undefined) {
      throw new SpaceChatError('message-forbidden', 'Only the author can withdraw a message, and a bus card cannot be withdrawn.')
    }
    const earlier = [...table.entries()].map(([, row]) => row)
      .filter(row => row.channelId === message.channelId && compareMessages(row, message) < 0)
      .sort(compareMessages).at(-1)
    // A read position on the removed row would count the whole channel as unread again.
    await this.readDomain.transaction((tx) => {
      const cursors = tx.table('cursor')
      for (const [key, position] of [...cursors.entries()]) {
        if (position !== messageId) continue
        if (earlier === undefined) cursors.delete(key)
        else cursors.put(key, earlier.id)
      }
    })
    await table.delete(messageId)
  }

  async restoreMessage(messageId: ChatMessageId, actor: MemberRef): Promise<ChatMessage> {
    this.assertRunning()
    const message = this.requireMessage(messageId)
    const channel = this.requireChannel(message.channelId)
    this.assertMember(channel, actor)
    if (message.deleted === undefined) return message
    if (!(isSame(message.deleted.by, actor) || isCreator(channel, actor))) {
      throw new SpaceChatError('message-forbidden', 'Only who deleted the message or the group creator can restore it.')
    }
    const restored = await this.messageDomain.table('message').update(messageId, ({ deleted: _deleted, ...current }) => current)
    await this.forEachCopy(messageId, ({ originalDeleted: _gone, withheld, ...copy }) =>
      withheld === undefined ? undefined : { ...copy, ...withheld })
    return redactDeleted(restored)
  }

  async toggleReaction(messageId: ChatMessageId, emoji: string, actor: MemberRef): Promise<ChatMessage> {
    this.assertRunning()
    this.requireOperable(messageId, actor)
    const symbol = emoji.trim()
    if (symbol === '' || Array.from(symbol).length > MAX_REACTION_EMOJI) {
      throw new SpaceChatError('reaction-invalid', `A reaction is 1 to ${MAX_REACTION_EMOJI} characters.`)
    }
    return redactDeleted(await this.messageDomain.table('message').update(messageId, (current) => {
      const held = current.reactions ?? []
      if (held.some(item => item.emoji === symbol && isSame(item.by, actor))) {
        return { ...current, reactions: held.filter(item => !(item.emoji === symbol && isSame(item.by, actor))) }
      }
      if (!held.some(item => item.emoji === symbol) && new Set(held.map(item => item.emoji)).size >= MAX_REACTIONS_PER_MESSAGE) {
        throw new SpaceChatError('reaction-invalid', `A message holds at most ${MAX_REACTIONS_PER_MESSAGE} different reactions.`)
      }
      return { ...current, reactions: [...held, { emoji: symbol, by: actor }] }
    }))
  }

  async setPinned(messageId: ChatMessageId, pinned: boolean, actor: MemberRef): Promise<ChatMessage> {
    this.assertRunning()
    this.requireOperable(messageId, actor)
    const at = this.clock.now().getTime()
    return redactDeleted(await this.messageDomain.table('message').update(messageId, ({ pinned: held, ...current }) =>
      pinned ? { ...current, pinned: held ?? { by: actor, at } } : current))
  }

  async projectEnvelope(envelope: BusEnvelope): Promise<void> {
    if (this.stopped) return
    const thread = this.bus.thread(envelope.threadId)
    if (thread === undefined) return
    await this.capHandoff(thread, envelope)
    const targetChannelId = envelope.refs.find((ref) => {
      const kind: string = ref.kind
      return kind === 'channel'
    })?.id
    for (const channel of this.allChannels()) {
      const isProjection = channel.projectionOf !== undefined
      const isGroup = channel.group !== undefined
      if (!isProjection && !isGroup) continue
      if (isGroup && !isProjection && targetChannelId !== undefined && channel.id !== targetChannelId) continue
      if (!allBelong(thread.participants, channel.members)) continue
      if (this.hasEnvelope(channel.id, envelope.id)) continue
      const message: ChatMessage = {
        id: ChatMessageId(`msg-env-${channel.id}-${envelope.id}`),
        channelId: channel.id,
        author: envelope.from,
        content: envelope.content,
        refs: envelope.refs.map(ref => ({ kind: ref.kind, id: ref.id })),
        envelopeId: envelope.id,
        createdAt: envelope.createdAt,
      }
      await this.messageDomain.table('message').put(message.id, message)
    }
  }

  /** Agents that receive a human's group message: named owners, else the reply target's author, else those the reply mode names. */
  private groupTargets(
    group: NonNullable<ChatChannel['group']>, mentioned: readonly ResidentId[], refs: readonly ChatRef[] | undefined,
    known: ReadonlySet<ResidentId>, route: readonly ResidentId[],
  ): { readonly residents: readonly ResidentId[] } {
    if (route.length > 0) return { residents: route }
    if (mentioned.length > 0) return { residents: mentioned }
    const replied = this.replyTargetOf(refs)
    if (replied !== undefined && known.has(replied)) return { residents: [replied] }
    if (group.replyMode === 'all') return { residents: [...known] }
    return { residents: group.replyMode !== 'mention' && known.has(group.lead) ? [group.lead] : [] }
  }

  /** The per-message route: each named agent must be an active member of the channel. */
  private routeOf(channel: ChatChannel, route: readonly ResidentId[] | undefined): readonly ResidentId[] {
    const named = uniqueResidents(route ?? [])
    for (const resident of named) {
      const active = this.residents.get(resident)
      if (active === undefined || active.state === 'archived' || !isMember(channel, { kind: 'agent', resident })) {
        throw new SpaceChatError('members-invalid', 'A message can be routed only to active agent members of the channel.')
      }
    }
    return named
  }

  private replyTargetOf(refs: readonly ChatRef[] | undefined): ResidentId | undefined {
    const id = refs?.find(ref => ref.kind === 'message')?.id
    const author = id === undefined ? undefined : this.messageDomain.table('message').get(ChatMessageId(id))?.author
    return author?.kind === 'agent' ? author.resident : undefined
  }

  private channelAgentNames(channel: ChatChannel): ReadonlyMap<string, string> {
    const names = new Map<string, string>()
    for (const member of channel.members) {
      if (member.kind !== 'agent') continue
      const resident = this.residents.get(member.resident)
      if (resident === undefined || resident.state === 'archived') continue
      names.set(member.resident, resident.name.trim())
    }
    return names
  }

  /** Consecutive non-deleted chat messages written by agents in `channelId` since the latest human message. */
  private consecutiveAgentMessages(channelId: ChannelId): number {
    const ordered = [...this.messageDomain.table('message').entries()]
      .map(([, message]) => message)
      .filter(message => message.channelId === channelId && message.deleted === undefined && message.envelopeId === undefined)
      .sort(compareMessages)
    let count = 0
    for (let index = ordered.length - 1; index >= 0; index -= 1) {
      const item = ordered[index]
      if (item === undefined || item.author.kind === 'human') break
      count += 1
    }
    return count
  }

  /** Human member of a group who sponsors duty admission for an agent-delegated group message. */
  private groupHumanSponsor(channel: ChatChannel): Extract<MemberRef, { kind: 'human' }> | undefined {
    const ordered = [...this.messageDomain.table('message').entries()]
      .map(([, message]) => message)
      .filter(message => message.channelId === channel.id && message.deleted === undefined && message.author.kind === 'human')
      .sort(compareMessages)
    for (let index = ordered.length - 1; index >= 0; index -= 1) {
      const author = ordered[index]?.author
      if (author !== undefined && author.kind === 'human' && isMember(channel, author)) return author
    }
    const creator = groupCreator(channel)
    if (creator !== undefined && creator.kind === 'human' && isMember(channel, creator)) return creator
    return channel.members.find((member): member is Extract<MemberRef, { kind: 'human' }> => member.kind === 'human')
  }

  /** How a stored group message reached `resident`, for the frame the agent reads. */
  private addressingOf(channel: ChatChannel, message: ChatMessage, resident: ResidentId): ChatAddressing {
    const names = this.channelAgentNames(channel)
    const known = new Set<string>(names.keys())
    known.add(resident)
    if (message.route?.includes(resident) || mentionedResidents(message.content, known, names).includes(resident)) return 'mention'
    return this.replyTargetOf(message.refs) === resident ? 'reply' : 'lead'
  }

  private safeResidentName(resident: ResidentId): string {
    try {
      return this.residents.get(resident)?.name ?? resident
    } catch (error: unknown) {
      // Test stubs may throw for unknown residents; keep the raw resident id as the label.
      void error
      return resident
    }
  }

  /** Filter transient system failure notices out of model-facing blackboard history (AC3 context curation). */
  private isTransientSystemErrorNotice(content: string): boolean {
    const trimmed = content.trim()
    return /^Unable to reply:/iu.test(trimmed)
      || /^Stopped after reaching the maximum number of steps/iu.test(trimmed)
      || /^Reply was (?:cancelled|interrupted) before completion/iu.test(trimmed)
  }

  private recentTranscriptOf(
    channel: ChatChannel,
    currentMessage: ChatMessage,
    humanNames?: Readonly<Record<string, string>>,
    recipient?: ResidentId,
    includeAfterCurrent = false,
  ): readonly ChatTranscriptEntry[] {
    return [...this.messageDomain.table('message').entries()]
      .map(([, item]) => item)
      .filter(item =>
        item.channelId === channel.id
        && item.deleted === undefined
        && item.id !== currentMessage.id
        && (includeAfterCurrent || compareMessages(item, currentMessage) < 0)
        && !this.isTransientSystemErrorNotice(item.content))
      .sort(compareMessages)
      .slice(-ROOM_BLACKBOARD_LIMIT)
      .map((item) => {
        if (item.author.kind === 'human') {
          const authorLabel = `[Human: ${humanNames?.[item.author.principal] ?? this.humanName?.(item.author.principal) ?? item.author.principal}]`
          return { at: item.createdAt, authorLabel, content: item.content }
        }
        const name = this.safeResidentName(item.author.resident)
        const selfTag = recipient !== undefined && item.author.resident === recipient ? ' (you)' : ''
        return { at: item.createdAt, authorLabel: `[Agent: ${name}${selfTag}]`, content: item.content }
      })
  }

  private resolvedSliceOf(
    resident: ResidentId,
    waveOptions?: ChatWaveDeliveryOptions,
  ): string | undefined {
    const raw = waveOptions?.assignedSlice
    if (raw === undefined) return undefined
    return typeof raw === 'string' ? raw : raw[resident]
  }

  private waveContextFor(
    channel: ChatChannel,
    message: ChatMessage,
    resident: ResidentId,
    waveOptions?: ChatWaveDeliveryOptions,
  ): ChatWaveContext | undefined {
    if (channel.group !== undefined) return undefined
    const assignedSlice = this.resolvedSliceOf(resident, waveOptions)
    const waveLedger = waveOptions?.waveLedger
    const floorState = waveOptions?.floorState
    const missionDirective = waveOptions?.missionDirective
    if (assignedSlice === undefined && (waveLedger === undefined || waveLedger.length === 0)
      && floorState === undefined && missionDirective === undefined) return undefined
    const includeAfter = waveOptions?.includeAfterCurrent === true
    const recentTranscript = this.recentTranscriptOf(channel, message, waveOptions?.humanNames, resident, includeAfter)
    return {
      ...(recentTranscript.length === 0 ? {} : { recentTranscript }),
      ...(assignedSlice === undefined ? {} : { assignedSlice }),
      ...(waveLedger === undefined ? {} : { waveLedger }),
      ...(floorState === undefined ? {} : { floorState }),
      ...(missionDirective === undefined ? {} : { missionDirective }),
    }
  }

  private groupFrame(
    channel: ChatChannel,
    message: ChatMessage,
    resident: ResidentId,
    waveOptions?: ChatWaveDeliveryOptions,
  ): ChatGroupFrame | undefined {
    if (channel.group === undefined) return undefined
    const includeAfter = waveOptions?.includeAfterCurrent === true
    const recentTranscript = this.recentTranscriptOf(channel, message, waveOptions?.humanNames, resident, includeAfter)
    const assignedSlice = this.resolvedSliceOf(resident, waveOptions)
    const waveLedger = waveOptions?.waveLedger
    const floorState = waveOptions?.floorState
    const selfName = this.safeResidentName(resident)
    let selfRole: string | undefined
    try {
      const view = this.residents.get(resident)
      const roleTitle = view?.charter.role?.title.trim()
      const purpose = view?.charter.purpose.trim()
      selfRole = roleTitle !== undefined && roleTitle !== '' ? roleTitle : (purpose !== undefined && purpose !== '' ? purpose : undefined)
    } catch (error: unknown) {
      // Resident directory lookup can fail for a partially removed resident; omit optional role metadata.
      void error
    }
    return {
      name: channel.group.name,
      outcome: channel.group.outcome,
      lead: channel.group.lead,
      members: channel.members.flatMap(member => member.kind === 'agent' ? [{ resident: member.resident, name: this.safeResidentName(member.resident) }] : []),
      addressed: this.addressingOf(channel, message, resident),
      self: {
        resident,
        name: selfName,
        ...(selfRole === undefined ? {} : { role: selfRole }),
        isLead: channel.group.lead === resident,
      },
      ...(recentTranscript.length === 0 ? {} : { recentTranscript }),
      ...(assignedSlice === undefined ? {} : { assignedSlice }),
      ...(waveLedger === undefined || waveLedger.length === 0 ? {} : { waveLedger }),
      ...(floorState === undefined ? {} : { floorState }),
      ...(waveOptions?.missionDirective === undefined ? {} : { missionDirective: waveOptions.missionDirective }),
    }
  }

  private requireGroup(channelId: ChannelId, actor: MemberRef): ChatChannel & { readonly group: NonNullable<ChatChannel['group']> } {
    const channel = this.requireChannel(channelId)
    this.assertMember(channel, actor)
    if (channel.group === undefined) throw new SpaceChatError('not-group', 'This channel has no group settings.')
    return { ...channel, group: channel.group }
  }

  private groupFields(
    fields: Required<Pick<NonNullable<ChatChannel['group']>, 'name' | 'outcome' | 'lead' | 'replyMode'>>
      & Pick<NonNullable<ChatChannel['group']>, 'maxHops' | 'createdBy' | 'humanLead'>,
    members: readonly MemberRef[],
  ): NonNullable<ChatChannel['group']> {
    const name = fields.name.trim()
    const outcome = fields.outcome.trim()
    if (name === '' || name.length > MAX_GROUP_NAME || outcome === '' || outcome.length > MAX_GROUP_OUTCOME) {
      throw new SpaceChatError('group-invalid', `A group needs a name of up to ${MAX_GROUP_NAME} and an outcome of up to ${MAX_GROUP_OUTCOME} characters.`)
    }
    if (!members.some(member => member.kind === 'agent' && member.resident === fields.lead)) {
      throw new SpaceChatError('group-invalid', 'The lead must be an agent member of the group.')
    }
    const { humanLead, maxHops } = fields
    if (humanLead !== undefined && !members.some(member => memberKey(member) === memberKey(humanLead))) {
      throw new SpaceChatError('group-invalid', 'The lead must be a member of the group.')
    }
    if (maxHops !== undefined && (!Number.isInteger(maxHops) || maxHops < 1 || maxHops > this.limits.maxHandoffHops)) {
      throw new SpaceChatError('group-invalid', `Handoffs per message must be a whole number from 1 to ${this.limits.maxHandoffHops}.`)
    }
    return {
      name, outcome, lead: fields.lead, replyMode: fields.replyMode,
      ...(humanLead === undefined ? {} : { humanLead }),
      ...(maxHops === undefined ? {} : { maxHops }),
      ...(fields.createdBy === undefined ? {} : { createdBy: fields.createdBy }),
    }
  }

  private requireLinks(): LinkDomain {
    if (this.linkDomain === undefined) throw new SpaceChatError('stopped', 'Chat session links are not mounted.')
    return this.linkDomain
  }

  private requirePreferences(): PreferenceDomain {
    if (this.preferenceDomain === undefined) throw new SpaceChatError('stopped', 'Chat preferences are not mounted.')
    return this.preferenceDomain
  }

  private handoffOf(thread: BusThread, viewer: MemberRef, channel: ChatChannel): ChatHandoff | undefined {
    const envelopes = this.bus.read(thread.id, viewer).envelopes
    const agentEnvelopes = envelopes.filter(envelope => envelope.from.kind === 'agent')
    const first = envelopes[0]
    const last = envelopes.at(-1)
    if (first?.from.kind !== 'agent' || last === undefined) return undefined
    const recipient = thread.participants.find(member => member.kind === 'agent' && memberKey(member) !== memberKey(first.from))
    if (recipient?.kind !== 'agent') return undefined
    const hops = agentEnvelopes.length
    const granted = this.grantedHops(thread.id)
    const cap = this.threadCap(channel, granted)
    let state: ChatHandoffState
    if (thread.state === 'frozen') {
      state = thread.frozenReason !== STOPPED_REASON && (thread.frozenReason === HOP_CAP_REASON || hops > cap) ? 'capped' : 'stopped'
    }
    else if (thread.state === 'closed') state = 'done'
    else if (hops > cap) state = 'capped'
    else if (last.act === 'escalate') state = 'needs-you'
    else if (last.act === 'request' || last.act === 'handoff') state = 'asking'
    else if (last.act === 'accept' || last.act === 'bid' || last.act === 'award') state = 'working'
    else state = 'done'
    // A thread the bus froze for its budget or a loop stays frozen: more handoffs would not be the cause lifted.
    const liftable = state === 'capped' && (thread.state !== 'frozen' || thread.frozenReason === HOP_CAP_REASON)
    const grantable = liftable ? Math.max(0, Math.min(HANDOFF_GRANT, this.handoffCeiling(channel) - cap)) : 0
    return {
      threadId: thread.id, from: first.from.resident, to: recipient.resident, state, hops, cap, granted, grantable,
      ceiling: this.handoffCeiling(channel),
    }
  }

  /** Freeze an agent-to-agent thread inside a group once its agent envelopes pass the configured hop cap. */
  private async capHandoff(thread: BusThread, envelope: BusEnvelope): Promise<void> {
    if (envelope.from.kind !== 'agent' || thread.state !== 'open') return
    const group = this.allChannels().find(channel => channel.group !== undefined && allBelong(thread.participants, channel.members))
    const human = group?.members.find(member => member.kind === 'human')
    if (group === undefined || human === undefined) return
    const hops = this.bus.read(thread.id, envelope.from).envelopes.filter(item => item.from.kind === 'agent').length
    if (hops <= this.threadCap(group, this.grantedHops(thread.id))) return
    try {
      await this.bus.freeze(thread.id, HOP_CAP_REASON, human)
    } catch (error: unknown) {
      this.reportFailure(error)
    }
  }

  private allChannels(): readonly ChatChannel[] {
    this.assertRunning()
    return [...this.channelDomain.table('channel').entries()]
      .map(([, channel]) => channel)
      .filter(channel => channel.deletedAt === undefined)
      .sort((left, right) => left.id.localeCompare(right.id))
  }

  private async createLinkedTask(
    store: ChatTaskStore,
    message: ChatMessage,
    actor: MemberRef,
    spaceId: string,
    title: string | undefined,
  ): Promise<ConvertToTaskResult> {
    const existing = message.refs.find(ref => ref.kind === 'task')
    if (existing !== undefined) {
      return {
        task: { id: existing.id, originChannelId: message.channelId, originMessageId: message.id },
        message,
        backlink: 'existing',
      }
    }
    const heading = title === undefined || title.trim().length === 0 ? taskTitle(message.content) : title.trim()
    const created = await store.createTask({
      title: heading,
      body: `${message.content}\n\nchat_message:${message.id}`,
      spaceId,
      actor,
      originChannelId: message.channelId,
      originMessageId: message.id,
      ...(message.author.kind === 'agent' ? { assignee: message.author } : {}),
    })
    const task = {
      ...created,
      originChannelId: created.originChannelId ?? message.channelId,
      originMessageId: created.originMessageId ?? message.id,
    }
    const next: ChatMessage = {
      ...message,
      refs: [...message.refs, { kind: 'task', id: task.id }],
      editedAt: this.clock.now().getTime(),
    }
    try {
      await this.messageDomain.table('message').put(next.id, next)
    } catch (error: unknown) {
      this.reportFailure(error)
      return { task, message, backlink: 'failed' }
    }
    return { task, message: next, backlink: 'written' }
  }

  private assertRunning(): void {
    if (this.stopped) throw new SpaceChatError('stopped', 'Space chat has stopped.')
  }

  private assertHuman(actor: MemberRef): void {
    if (actor.kind !== 'human') {
      throw new SpaceChatError('actor-not-human', 'Card actions and task conversion require a human actor.')
    }
  }

  private requireChannel(channelId: ChannelId): ChatChannel {
    const channel = this.requireStoredChannel(channelId)
    if (channel.deletedAt !== undefined) throw new SpaceChatError('group-deleted', 'This group was deleted.')
    return channel
  }

  private requireStoredChannel(channelId: ChannelId): ChatChannel {
    const channel = this.channelDomain.table('channel').get(channelId)
    if (channel === undefined) throw new SpaceChatError('channel-not-found', `No chat channel has id ${channelId}.`)
    return channel
  }

  private requireStoredGroup(channelId: ChannelId): ChatChannel & { readonly group: NonNullable<ChatChannel['group']> } {
    const channel = this.requireStoredChannel(channelId)
    if (channel.group === undefined) throw new SpaceChatError('not-group', 'This channel has no group settings.')
    return { ...channel, group: channel.group }
  }

  private assertGroupMember(channel: ChatChannel, actor: MemberRef): void {
    if (!isMember(channel, actor)) throw new SpaceChatError('not-member', 'Only a member of the group can do this.')
  }

  /** Rewrite the stored forwarded copies of one message; `change` returns undefined to leave a copy as it is. */
  private async forEachCopy(original: ChatMessageId, change: (copy: ChatMessage) => ChatMessage | undefined): Promise<void> {
    const table = this.messageDomain.table('message')
    for (const [id, message] of [...table.entries()]) {
      if (message.forwardedFrom === original) await table.update(id, current => change(current) ?? current)
    }
  }

  private requireMessage(messageId: ChatMessageId): ChatMessage {
    const message = this.messageDomain.table('message').get(messageId)
    if (message === undefined) throw new SpaceChatError('message-not-found', `No chat message has id ${messageId}.`)
    return message
  }

  /** A stored, undeleted message in a live channel the actor belongs to. */
  private requireOperable(messageId: ChatMessageId, actor: MemberRef): ChatMessage {
    return this.requireOperableIn(messageId, actor).message
  }

  private requireOperableIn(messageId: ChatMessageId, actor: MemberRef): { message: ChatMessage; channel: ChatChannel } {
    const message = this.requireMessage(messageId)
    const channel = this.requireChannel(message.channelId)
    this.assertMember(channel, actor)
    if (message.deleted !== undefined) throw new SpaceChatError('message-deleted', 'This message was deleted.')
    return { message, channel }
  }

  private requireProjected(messageId: ChatMessageId, actor: MemberRef): { message: ChatMessage; envelope: BusEnvelope } {
    const message = this.requireMessage(messageId)
    this.assertMember(this.requireChannel(message.channelId), actor)
    if (message.envelopeId === undefined) {
      throw new SpaceChatError('not-projection', 'Card actions require a chat message that mirrors a bus envelope.')
    }
    for (const channel of this.allChannels()) {
      if (channel.id !== message.channelId) continue
      for (const member of channel.members) {
        for (const thread of this.bus.threads(member)) {
          const envelope = this.bus.read(thread.id, member).envelopes.find(item => item.id === message.envelopeId)
          if (envelope !== undefined) return { message, envelope }
        }
      }
    }
    throw new SpaceChatError('not-projection', `No bus envelope has id ${message.envelopeId}.`)
  }

  private requireTaskStore(): ChatTaskStore {
    if (this.taskStore === undefined) {
      throw new SpaceChatError(
        'task-store-required',
        'Task create uses ctx.spaceRegistry.createPage({ kind: \'task\' }). Agent owner change uses ctx.spaceRegistry.updatePage(pageId, { assigneeAgentId }).',
      )
    }
    return this.taskStore
  }

  private assertMember(channel: ChatChannel, member: MemberRef): void {
    if (!isMember(channel, member)) {
      throw new SpaceChatError('not-member', 'The member is not in this channel.')
    }
  }

  private refsOf(refs: readonly ChatRef[] | undefined): readonly ChatRef[] {
    const list = refs ?? []
    for (const ref of list) {
      if (ref.id.trim().length === 0) throw new SpaceChatError('refs-invalid', 'A reference id must not be empty.')
      if (ref.kind === 'task') {
        throw new SpaceChatError('refs-invalid', 'A task reference is written by convertToTask, not supplied by a poster.')
      }
      if (ref.kind === 'signal' && !ref.id.startsWith('elicitation:')) {
        throw new SpaceChatError('refs-invalid', 'A signal reference is read from stored messages only.')
      }
    }
    return list
  }

  private triggerSpaceIds(channel: ChatChannel, targets: readonly ResidentId[]): readonly string[] {
    if (channel.scope.kind === 'space') return [channel.scope.ref]
    const spaces = new Set<string>()
    for (const residentId of targets) {
      try {
        const spaceId = this.residents.get(residentId)?.charter.personaPage.spaceId
        if (spaceId !== undefined) spaces.add(spaceId)
      } catch (_error: unknown) {
        // Missing resident records are skipped; duty admission still verifies each resident's Space.
      }
    }
    return [...spaces]
  }

  private isHumanOwner(principal: string, channel: ChatChannel, targets: readonly ResidentId[]): boolean {
    if (this.isOwnerPrincipal === undefined) return false
    const spaces = this.triggerSpaceIds(channel, targets)
    return spaces.length === 0
      ? this.isOwnerPrincipal(principal, undefined)
      : spaces.every(spaceId => this.isOwnerPrincipal?.(principal, spaceId) === true)
  }

  private triggerFor(message: ChatMessage, channel: ChatChannel, targets: readonly ResidentId[]): TriggerEvent {
    if (message.author.kind === 'agent') {
      return {
        id: brandString<TriggerEventId>(`chat:${message.id}`),
        kind: 'chat',
        origin: { source: 'space-chat', ref: channel.id },
        trust: 'internal',
        authorResident: message.author.resident,
        dedupeKey: message.id,
        occurredAt: new Date(message.createdAt),
        payload: [{ type: 'text', text: message.content }],
        ...(targets.length === 0 ? {} : { targets }),
        topicHint: channel.id,
      }
    }
    const principal = brandString<TriggerPrincipalId>(message.author.principal)
    const isOwner = this.isHumanOwner(message.author.principal, channel, targets)
    return {
      id: brandString<TriggerEventId>(`chat:${message.id}`),
      kind: 'chat',
      origin: { source: 'space-chat', ref: channel.id },
      trust: isOwner ? 'verified' : 'untrusted',
      principal,
      dedupeKey: message.id,
      occurredAt: new Date(message.createdAt),
      payload: [{ type: 'text', text: message.content }],
      ...(targets.length === 0 ? {} : { targets }),
      topicHint: channel.id,
    }
  }

  /**
   * Deliver to one resident without throwing. One delivery path per resident: when duties are mounted,
   * the direct-message route for {@link directSender} and duty admission otherwise; without duties only
   * direct mentions receive a `chat` message.
   */
  private async deliverResident(
    message: ChatMessage,
    channel: ChatChannel,
    resident: ResidentId,
    mentioned: boolean,
    targetDutyId?: DutySpec['id'],
    waveOptions?: ChatWaveDeliveryOptions,
  ): Promise<ChatDelivery> {
    const duties = typeof this.duties === 'function' ? this.duties() : this.duties
    if (duties === undefined) {
      return mentioned
        ? this.deliverDirect(message, channel, resident, waveOptions)
        : { status: 'skipped', resident, reason: 'duties-unavailable' }
    }
    let decision: AdmissionDecision | DirectMessageDecision
    try {
      const sender = targetDutyId === undefined
        ? this.directSender(channel, message.author, resident, mentioned, waveOptions?.sponsorHuman)
        : undefined
      if (sender !== undefined) {
        const turnSuffix = turnSuffixOf(waveOptions)
        const dedupeMessageId = turnSuffix === '' ? message.id : ChatMessageId(`${message.id}${turnSuffix}`)
        decision = await duties.deliverDirectMessage({
          eventId: brandString<TriggerEventId>(`chat:${message.id}:${resident}${turnSuffix}`),
          residentId: resident,
          sender,
          conversationId: channel.id,
          messageId: dedupeMessageId,
          occurredAt: new Date(message.createdAt),
          content: message.content,
          ...(waveOptions?.signal === undefined ? {} : { signal: waveOptions.signal }),
          message: chatUserMessage(
            message,
            this.groupFrame(channel, message, resident, waveOptions),
            this.waveContextFor(channel, message, resident, waveOptions),
            this.deliveryTrust(message, channel, resident, waveOptions?.sponsorHuman),
          ),
        })
      } else {
        const base = this.triggerForResident(message, channel, resident)
        // A repeated delivery is its own event, so admission does not drop it as already seen.
        const event = waveOptions?.turnKey === undefined
          ? base
          : {
            ...base,
            id: brandString<TriggerEventId>(`${base.id}:floor:${waveOptions.turnKey}`),
            dedupeKey: `${base.dedupeKey}:floor:${waveOptions.turnKey}`,
          }
        const routed = targetDutyId === undefined ? event : { ...event, targetDutyId }
        decision = waveOptions?.signal === undefined
          ? await duties.deliver(routed)
          : await duties.deliver(routed, { signal: waveOptions.signal })
      }
    } catch (error: unknown) {
      return this.failed(resident, 'admission', 'unknown', error)
    }
    if (decision.decision === 'activated' || decision.decision === 'coalesced') {
      return {
        status: 'delivered', resident, mode: decision.decision, via: 'duty', sessionId: decision.sessionId,
        ...(decision.withoutMemory === true ? { withoutMemory: true } : {}),
      }
    }
    if (decision.decision === 'deferred') {
      // The direct-message route does not retry, so its sender is told when to send again.
      return {
        status: 'skipped', resident, reason: 'deferred',
        ...('route' in decision ? { until: decision.until.getTime() } : {}),
      }
    }
    return { status: 'skipped', resident, reason: decision.reason, detail: decision.message }
  }

  /**
   * The person whose message reaches this agent by the direct-message route: a post in their two-member
   * direct message with it, a mention of it in a channel that no `respond` duty of it covers, or an
   * agent-delegated group mention sponsored by the group's human member within the hop cap.
   * Direct-message channels between two agents never receive a direct-message route.
   */
  private directSender(
    channel: ChatChannel, author: MemberRef, resident: ResidentId, mentioned: boolean,
    sponsorHuman?: Extract<MemberRef, { kind: 'human' }>,
  ): Extract<MemberRef, { kind: 'human' }> | undefined {
    if (author.kind === 'human') {
      if (directRecipient(channel, author) === resident) return author
      return mentioned && !respondResidents(this.residents, channel).includes(resident) ? author : undefined
    }
    if (channel.group !== undefined && mentioned && !respondResidents(this.residents, channel).includes(resident)) {
      return sponsorHuman ?? this.groupHumanSponsor(channel)
    }
    return undefined
  }

  /**
   * Standing stamped on the delivered chat message: a human is `verified` only with active owner standing,
   * and an agent is `internal` only while its resident record is active (or `verified` when continuing an
   * active owner-sponsored round).
   */
  private deliveryTrust(
    message: ChatMessage,
    channel: ChatChannel,
    resident: ResidentId,
    sponsorHuman?: Extract<MemberRef, { kind: 'human' }>,
  ): TriggerTrust {
    if (message.author.kind === 'human') return this.triggerFor(message, channel, [resident]).trust
    try {
      const state = this.residents.get(message.author.resident)?.state
      if (state === undefined || state === 'archived') return 'untrusted'
      if (sponsorHuman !== undefined && this.isHumanOwner(sponsorHuman.principal, channel, [resident])) {
        return 'verified'
      }
      return 'internal'
    } catch (_error: unknown) {
      // An unreadable resident record gives no evidence of active standing.
      return 'untrusted'
    }
  }

  private triggerForResident(message: ChatMessage, channel: ChatChannel, resident: ResidentId): TriggerEvent {
    return { ...this.triggerFor(message, channel, [resident]), id: brandString<TriggerEventId>(`chat:${message.id}:${resident}`) }
  }

  private async deliverDirect(
    message: ChatMessage,
    channel: ChatChannel,
    resident: ResidentId,
    waveOptions?: ChatWaveDeliveryOptions,
  ): Promise<ChatDelivery> {
    let agent: Agent
    try {
      agent = await this.residents.openThread(resident, TopicKey(`chat:${message.channelId}`))
    } catch (error: unknown) {
      return this.failed(resident, 'open-thread', 'not-delivered', error)
    }
    if (waveOptions?.signal?.aborted === true) {
      return { status: 'skipped', resident, reason: 'unavailable', detail: 'The delivery was cancelled before the turn started.' }
    }
    let mode: ChatDeliveryMode
    try {
      mode = deliverToAgent(agent, chatUserMessage(
        message,
        this.groupFrame(channel, message, resident, waveOptions),
        this.waveContextFor(channel, message, resident, waveOptions),
        this.deliveryTrust(message, channel, resident, waveOptions?.sponsorHuman),
      ))
    } catch (error: unknown) {
      return this.failed(resident, 'deliver', 'unknown', error)
    }
    return { status: 'delivered', resident, mode, via: 'direct', sessionId: agent.id }
  }

  private failed(
    resident: ResidentId,
    phase: ChatFailurePhase,
    outcome: 'not-delivered' | 'unknown',
    error: unknown,
  ): ChatDelivery {
    const failure = new SpaceChatError('delivery-failed', errorMessage(error), { cause: error })
    this.reportFailure(failure)
    return { status: 'failed', resident, phase, outcome, message: failure.message, error: failure }
  }

  private reportFailure(error: unknown): void {
    try {
      this.report(error)
    } catch (reportError: unknown) {
      // The structured operation result remains the caller's failure report if logging fails.
      void reportError
    }
  }

  private hasEnvelope(channelId: ChannelId, envelopeId: BusEnvelope['id']): boolean {
    return [...this.messageDomain.table('message').entries()]
      .some(([, message]) => message.channelId === channelId && message.envelopeId === envelopeId)
  }
}

/** Rows keyed by `JSON.stringify([channelId, ...])`. */
async function deleteChannelRows(
  table: { entries(): IterableIterator<[string, unknown]>; delete(key: string): Promise<boolean> }, channelId: ChannelId,
): Promise<void> {
  for (const [key] of [...table.entries()]) {
    if ((JSON.parse(key) as unknown[])[0] === channelId) await table.delete(key)
  }
}

function isSame(left: MemberRef, right: MemberRef): boolean {
  return memberKey(left) === memberKey(right)
}

/**
 * The member who created a group; rows stored before `createdBy` existed name their first member.
 * @param channel - any stored channel.
 * @returns the creator, or `undefined` for a channel without group rules.
 */
export function groupCreator(channel: ChatChannel): MemberRef | undefined {
  return channel.group === undefined ? undefined : channel.group.createdBy ?? channel.members[0]
}

function isCreator(channel: ChatChannel, member: MemberRef): channel is ChatChannel & { readonly group: NonNullable<ChatChannel['group']> } {
  const creator = groupCreator(channel)
  return creator !== undefined && isSame(creator, member)
}

/** A member, or a person who left a group and keeps its history. */
function isReader(channel: ChatChannel, member: MemberRef): boolean {
  return isMember(channel, member) || departedAt(channel, member) !== undefined
}

function departedAt(channel: ChatChannel, member: MemberRef): number | undefined {
  return isMember(channel, member) ? undefined : channel.left?.find(item => isSame(item.member, member))?.at
}

/** A deleted message is read without its content, files, references, or reactions. */
function redactDeleted(stored: ChatMessage): ChatMessage {
  const { withheld: _withheld, ...message } = stored
  if (message.deleted === undefined) return message
  const { attachments: _files, referenceUrls: _urls, reactions: _reactions, pinned: _pinned, edits: _edits, ...rest } = message
  return { ...rest, content: '', refs: [] }
}

function compareMessages(left: ChatMessage, right: ChatMessage): number {
  return left.createdAt - right.createdAt || left.id.localeCompare(right.id)
}

function readPositionKey(channelId: ChannelId, principal: string): string {
  return JSON.stringify([channelId, principal])
}

function isMember(channel: ChatChannel, member: MemberRef): boolean {
  return channel.members.some(item => memberKey(item) === memberKey(member))
}

/** The agent when a person posts in their two-member direct message with that agent. */
function directRecipient(channel: ChatChannel, author: MemberRef): ResidentId | undefined {
  if (channel.scope.kind !== 'dm' || channel.projectionOf !== undefined || channel.members.length !== 2
    || author.kind !== 'human') return undefined
  const peer = channel.members.find(member => memberKey(member) !== memberKey(author))
  return peer?.kind === 'agent' ? peer.resident : undefined
}

/** The logged user message a resident thread receives for one chat message. */
/** What a model reads in place of a delivery whose message was deleted. */
const DELETED_DELIVERY = '[CHAT MESSAGE]\n(This message was deleted.)'

/**
 * Drop the room-history lines that quote a deleted message.
 * @param text - one delivered frame.
 * @param quoted - contents of deleted messages of the channel.
 * @returns the frame without those lines.
 */
function withoutQuoted(text: string, quoted: readonly string[]): string {
  const endings = quoted.map(content => ` ${content.replace(/\s+/gu, ' ').trim()}`).filter(ending => ending.length > 1)
  if (endings.length === 0) return text
  let inside = false
  return text.split('\n').filter((line) => {
    if (line === '<room_blackboard>') inside = true
    else if (line === '</room_blackboard>') inside = false
    else if (inside) return !endings.some(ending => line.endsWith(ending))
    return true
  }).join('\n')
}

function chatUserMessage(
  message: ChatMessage, group: ChatGroupFrame | undefined, wave: ChatWaveContext | undefined, trust: TriggerTrust,
): UserMessage {
  return createUserMessage({ content: [{ type: 'text', text: frameChatMessage(message, group, wave) }], source: chatSource(message, trust) })
}

/** Scope ref of a new direct message, for a pair already in member-key order. */
function directRef(pair: readonly MemberRef[]): string {
  const agents = pair.filter(member => member.kind === 'agent')
  const named = agents.length === 1 ? agents[0] : pair[0]
  /* v8 ignore next -- openDirect always passes two members. */
  if (named === undefined) return ''
  return named.kind === 'agent' ? named.resident : named.principal
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function requireText(value: string, code: 'content-invalid' | 'scope-invalid' | 'session-invalid', message: string): string {
  if (value.trim().length === 0) throw new SpaceChatError(code, message)
  return value
}

function uniqueResidents(ids: readonly ResidentId[]): ResidentId[] {
  const seen = new Set<string>()
  const out: ResidentId[] = []
  for (const id of ids) {
    if (seen.has(id)) continue
    seen.add(id)
    out.push(id)
  }
  return out
}

function allBelong(participants: readonly MemberRef[], members: readonly MemberRef[]): boolean {
  const allowed = new Set(members.map(memberKey))
  return participants.every(participant => allowed.has(memberKey(participant)))
}

function endsOnAsciiWordBoundary(token: string, nextChar: string): boolean {
  return !(/[A-Za-z0-9._-]$/u.test(token) && /^[A-Za-z0-9._-]/u.test(nextChar))
}

/**
 * Resolve both human and agent `@mentions` symmetrically from message text using `@(human|agent):<id>`
 * and longest display-name or id match, preserving appearance order without duplicates.
 * @param content - raw message text to scan.
 * @param members - eligible channel members to match against.
 * @param names - optional alias map keyed by `memberKey(member)` or raw id (`principal` / `resident`).
 * @returns matched members in appearance order, deduplicated by member key.
 */
export function mentionedMembers(
  content: string,
  members: readonly MemberRef[],
  names?: ReadonlyMap<string, string | readonly string[]>,
): MemberRef[] {
  if (members.length === 0) return []
  const byTypedKey = new Map<string, MemberRef>()
  interface MentionCandidate {
    readonly member: MemberRef
    readonly key: string
    readonly alias: string
    readonly lower: string
    readonly isDisplay: boolean
  }
  const candidates: MentionCandidate[] = []
  const addAlias = (member: MemberRef, raw: string, isDisplay: boolean): void => {
    const alias = raw.trim()
    if (alias === '') return
    candidates.push({ member, key: memberKey(member), alias, lower: alias.toLowerCase(), isDisplay })
  }
  for (const member of members) {
    const key = memberKey(member)
    const rawId = member.kind === 'agent' ? member.resident : member.principal
    byTypedKey.set(`${member.kind}:${rawId}`, member)
    const extra = names?.get(key) ?? names?.get(rawId)
    if (typeof extra === 'string') {
      addAlias(member, extra, true)
    } else if (extra !== undefined) {
      for (const alias of extra) addAlias(member, alias, true)
    }
    addAlias(member, rawId, false)
  }
  candidates.sort((left, right) =>
    right.alias.length - left.alias.length || Number(right.isDisplay) - Number(left.isDisplay))

  const seen = new Set<string>()
  const matched: MemberRef[] = []
  const record = (member: MemberRef): void => {
    const key = memberKey(member)
    if (seen.has(key)) return
    seen.add(key)
    matched.push(member)
  }

  MENTION_AT.lastIndex = 0
  for (const match of content.matchAll(MENTION_AT)) {
    const rest = content.slice(match.index + 1)
    const typed = /^(agent|human):(\S+)/u.exec(rest)
    if (typed !== null) {
      const kind = typed[1]
      const rawToken = typed[2]
      if (kind !== undefined && rawToken !== undefined) {
        const direct = byTypedKey.get(`${kind}:${rawToken}`)
          ?? byTypedKey.get(`${kind}:${rawToken.replace(TRAILING_MENTION_PUNCT, '')}`)
        if (direct !== undefined) {
          record(direct)
          continue
        }
      }
      continue
    }
    const restLower = rest.toLowerCase()
    for (const candidate of candidates) {
      if (restLower.startsWith(candidate.lower) && endsOnAsciiWordBoundary(candidate.alias, rest.charAt(candidate.alias.length))) {
        record(candidate.member)
        break
      }
    }
  }
  return matched
}

function mentionedResidents(
  content: string,
  known: ReadonlySet<string>,
  names?: ReadonlyMap<string, string>,
): ResidentId[] {
  const members: MemberRef[] = [...known].map(id => ({ kind: 'agent', resident: ResidentId(id) }))
  return uniqueResidents(
    mentionedMembers(content, members, names)
      .filter((member): member is Extract<MemberRef, { kind: 'agent' }> => member.kind === 'agent')
      .map(member => member.resident),
  )
}

function respondResidents(residents: ResidentService, channel: ChatChannel): ResidentId[] {
  const ids: ResidentId[] = []
  for (const member of channel.members) {
    if (member.kind !== 'agent') continue
    const resident = residents.get(member.resident)
    if (resident === undefined || resident.state === 'archived') continue
    if (resident.charter.duties.some(duty => dutyCoversChannel(duty, channel))) ids.push(resident.id)
  }
  return ids
}

function dutyCoversChannel(duty: DutySpec, channel: ChatChannel): boolean {
  if (duty.kind !== 'respond') return false
  return duty.triggers.some((trigger) => {
    if (trigger.kind !== 'chat') return false
    const config = trigger.config
    const channelId = config['channelId']
    if (typeof channelId === 'string') return channelId === channel.id
    const ref = config['ref']
    if (typeof ref === 'string') return ref === channel.id
    const scopeKind = config['scopeKind']
    const scopeRef = config['scopeRef']
    if (typeof scopeKind === 'string' && typeof scopeRef === 'string') {
      return scopeKind === channel.scope.kind && scopeRef === channel.scope.ref
    }
    return channelId === undefined && ref === undefined && scopeKind === undefined && scopeRef === undefined
  })
}

function taskTitle(content: string): string {
  const trimmed = content.trim()
  const newline = trimmed.indexOf('\n')
  const line = newline === -1 ? trimmed : trimmed.slice(0, newline)
  return line.length <= 80 ? line : `${line.slice(0, 79)}…`
}

function taskIdOf(message: ChatMessage, envelope: BusEnvelope): string | undefined {
  const fromMessage = [...message.refs].reverse().find(ref => ref.kind === 'task')
  if (fromMessage !== undefined) return fromMessage.id
  return envelope.refs.find(ref => ref.kind === 'task')?.id
}

/**
 * Pick the escalate recipient: another participant when present, otherwise the starter.
 * @param participants - thread members.
 * @param starter - thread starter.
 * @param actor - human who commanded the escalate.
 * @param extra - envelope recipient when it is a member and not the actor.
 * @returns the bus target.
 */
export function escalateTarget(
  participants: readonly MemberRef[],
  starter: MemberRef,
  actor: MemberRef,
  extra?: MemberRef,
): MemberRef {
  const other = participants.find(member => memberKey(member) !== memberKey(actor))
  if (other !== undefined) return other
  if (extra !== undefined && memberKey(extra) !== memberKey(actor)) return extra
  return starter
}
