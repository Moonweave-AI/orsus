/**
 * Browser-safe space-chat vocabulary: branded ids, channels, messages, and the
 * `ctx.spaceChat` Service Definition.
 * @module @moonweaveai/orsus-experimental-space-chat/types
 */

import type { SpaceChatError } from './errors.ts'
import type { ChatAttachmentId } from './ids.ts'
import type { ChatNotice, ChatTraceStep } from './notice.ts'
import type { Branded } from '@moonweaveai/orsus-brand'
import { brandString } from '@moonweaveai/orsus-brand'
import type { CircleId, EnvelopeId } from '@moonweaveai/orsus-experimental-agent-bus/types'
import type { BusEnvelope, BusThread, SendReceipt } from '@moonweaveai/orsus-experimental-agent-bus/types'
import type { MemberRef, ResidentId } from '@moonweaveai/orsus-experimental-resident/types'
import type { DropReason, TriggerEvent } from '@moonweaveai/orsus-experimental-duty/types'

export type { BusEnvelope, BusThread, CircleId, EnvelopeId, SendReceipt, ThreadId } from '@moonweaveai/orsus-experimental-agent-bus/types'
export type { MemberRef, ResidentId } from '@moonweaveai/orsus-experimental-resident/types'
export type { TriggerEvent } from '@moonweaveai/orsus-experimental-duty/types'
export { ChatAttachmentId } from './ids.ts'
export type { ChatNotice, ChatTraceStep } from './notice.ts'

/** Identifies one chat channel. */
export type ChannelId = Branded<'ChannelId'>

/**
 * Brand a chat channel id.
 * @param value - id minted by space-chat or read from storage.
 * @returns the same string with its compile-time brand.
 */
export function ChannelId(value: string): ChannelId {
  return brandString<ChannelId>(value)
}

/** Identifies one chat message. */
export type ChatMessageId = Branded<'ChatMessageId'>

/**
 * Brand a chat message id.
 * @param value - id minted by space-chat or read from storage.
 * @returns the same string with its compile-time brand.
 */
export function ChatMessageId(value: string): ChatMessageId {
  return brandString<ChatMessageId>(value)
}

/** Every channel scope kind. */
export const CHANNEL_SCOPE_KINDS = ['space', 'list', 'project', 'dm', 'group'] as const

/** Where a channel is attached. */
export type ChannelScopeKind = (typeof CHANNEL_SCOPE_KINDS)[number]

/** Space, list, project, DM, or group the channel belongs to. */
export interface ChannelScope {
  readonly kind: ChannelScopeKind
  readonly ref: string
}

/** Every chat reference kind. */
export const CHAT_REF_KINDS = ['task', 'page', 'signal', 'message', 'agent', 'session', 'person', 'file'] as const

/**
 * A chat or workspace entity linked from a message. An `agent` reference names a resident id.
 * Nothing creates `signal` references; stored messages and bus threads that hold one stay readable, and the
 * reference opens nothing.
 */
export interface ChatRef {
  /** A bounded, author-visible workspace excerpt shared with the recipients at send time. */
  readonly excerpt?: string | undefined
  /** UTF-16 starts of host-written user and assistant labels in a session excerpt, absent on older references. */
  readonly excerptRoleOffsets?: readonly number[] | undefined
  readonly kind: (typeof CHAT_REF_KINDS)[number]
  readonly id: string
}

/**
 * Who answers a group message that names no agent. `lead`: the lead agent. `mention`: nobody; only a mention,
 * a reply target, or a per-message route reaches an agent. `all`: every active agent member.
 */
export type ChatReplyMode = 'lead' | 'mention' | 'all'

/** Every {@link ChatReplyMode}. */
export const CHAT_REPLY_MODES = ['lead', 'mention', 'all'] as const

/**
 * Reply rules of a group: the stated outcome the members work toward and the lead agent that decides who
 * replies to a message that names no agent.
 */
export interface ChatGroup {
  /** Display name, 1 to 80 characters. */
  readonly name: string
  /** One-line outcome the group works toward, 1 to 280 characters. */
  readonly outcome: string
  /** Agent member that answers a message with no mention and no reply target. */
  readonly lead: ResidentId
  /** Who answers a message that names no agent. Absent on rows stored before the field existed: `lead`. */
  readonly replyMode?: ChatReplyMode | undefined
  /**
   * Agent envelopes one handoff thread of this group may hold before it is frozen. At most the configured
   * `maxHandoffHops`; absent means the configured default.
   */
  readonly maxHops?: number | undefined
  /** Human who created the group. Absent on older rows: the first member. Any human member may delete or restore the group. */
  readonly createdBy?: MemberRef | undefined
  /**
   * Human member who leads the group. It is a label for people: agent replies follow `replyMode`, and `lead` stays
   * the agent that answers in `lead` mode.
   */
  readonly humanLead?: Extract<MemberRef, { kind: 'human' }> | undefined
}

/** A member who left a group and keeps read-only access to its history. */
export interface ChatDeparture {
  readonly member: MemberRef
  /** Epoch milliseconds. */
  readonly at: number
}

/** One stored chat channel. */
export interface ChatChannel {
  /** Present for a group created through `createGroup`; other channels apply no group reply rules. */
  readonly group?: ChatGroup | undefined
  /** Optional channel topic displayed to members. */
  readonly topic?: string | undefined
  readonly id: ChannelId
  readonly scope: ChannelScope
  readonly members: readonly MemberRef[]
  /** Circle this channel projects, when it mirrors that circle's bus traffic. */
  readonly projectionOf?: CircleId | undefined
  /** Members who left. They read the history and receive nothing new. Groups only. */
  readonly left?: readonly ChatDeparture[] | undefined
  /** Epoch milliseconds when a group was deleted. A deleted group is hidden and is restorable until its retention ends. */
  readonly deletedAt?: number | undefined
  /** Extra handoffs members allowed single threads, oldest first. Absent means none. */
  readonly handoffGrants?: readonly ChatHandoffGrant[] | undefined
}

/** One member's allowance of more handoffs to one bus thread. */
export interface ChatHandoffGrant {
  readonly threadId: string
  /** Envelopes added to the group's limit for this thread. */
  readonly hops: number
  /** The member who allowed them. */
  readonly by: MemberRef & { readonly kind: 'human' }
  /** Epoch milliseconds of the grant. */
  readonly at: number
}

/** A work Session started from a conversation. Readable only by members of that conversation. */
export interface ChatSessionLink {
  readonly channelId: ChannelId
  /** Session id as the Session Controller names it. */
  readonly sessionId: string
  /** Epoch milliseconds when the member linked it. */
  readonly linkedAt: number
  /** The human who started the Session. */
  readonly linkedBy: MemberRef
}

/** One member's own list preferences for a channel. */
export interface ChatPreference {
  /** Last message hidden from this member's conversation view. */
  readonly clearedThrough?: { readonly at: number; readonly id: string } | undefined
  /** Messages this member deleted from their own view. */
  readonly removed?: readonly string[] | undefined
  /** Shown in the Pinned section. */
  readonly pinned: boolean
  /** Moved under the Hidden toggle. */
  readonly hidden: boolean
  /** The member's unread count of this channel stays out of notification totals. Needs-you items still notify. Absent: `false`. */
  readonly muted?: boolean | undefined
}

/** Who a group message was addressed to, which decides the agents that receive it. */
export type ChatAddressing = 'mention' | 'reply' | 'lead'

/** State of one agent-to-agent handoff shown in a group. */
export type ChatHandoffState = 'asking' | 'needs-you' | 'working' | 'done' | 'capped' | 'stopped'

/** One visible agent-to-agent exchange derived from a bus thread between group members. */
export interface ChatHandoff {
  /** Bus thread id; also the handle for {@link SpaceChatService.stopHandoff}. */
  readonly threadId: string
  readonly from: ResidentId
  readonly to: ResidentId
  readonly state: ChatHandoffState
  /** Envelopes agents sent in the thread. */
  readonly hops: number
  /** Agent envelopes the thread may hold: the group's limit plus its grants. */
  readonly cap: number
  /** Envelopes members added to the group's limit for this thread. */
  readonly granted: number
  /** Envelopes a member can still add now; 0 unless capped, or when the limit equals the deployment's. */
  readonly grantable: number
  /** The deployment's hop limit, which no group limit or grant passes. */
  readonly ceiling: number
}

/** Fields a caller supplies to create a group. */
export interface CreateGroupRequest {
  readonly name: string
  readonly outcome: string
  /** Lead agent; must be one of `members`. */
  readonly lead: ResidentId
  /** Recipients besides the creator, who is added automatically. */
  readonly members: readonly MemberRef[]
}

/** Fields of a group a member may change. */
export interface UpdateGroupRequest {
  readonly name?: string
  readonly outcome?: string
  readonly lead?: ResidentId
  /** Human member to lead the group; `null` clears it. */
  readonly humanLead?: Extract<MemberRef, { kind: 'human' }> | null
  readonly replyMode?: ChatReplyMode
  /** Per-group handoff cap, 1 to the configured `maxHandoffHops`; `null` returns to the configured default. */
  readonly maxHops?: number | null
}

/** Result of removing a member from a group. */
export interface RemoveMemberResult {
  readonly channel: ChatChannel
  /** Open handoff threads that involved the member; each was frozen. */
  readonly cancelled: readonly ChatHandoff[]
}

/** A deleted group that its creator can still restore. */
export interface DeletedGroup {
  readonly channel: ChatChannel
  /** The group name. */
  readonly name: string
  /** Epoch milliseconds of the deletion. */
  readonly deletedAt: number
  /** Epoch milliseconds after which the group is removed for good. */
  readonly restorableUntil: number
}

/** Result of leaving a group. */
export interface LeaveGroupResult extends RemoveMemberResult {}

/** One emoji reaction of one member. */
export interface ChatReaction {
  readonly emoji: string
  readonly by: MemberRef
}

/** Who deleted a message and when. */
export interface ChatTombstone {
  readonly by: MemberRef
  /** Epoch milliseconds. */
  readonly at: number
}

/** A previous text of an edited message. */
export interface ChatEdit {
  readonly content: string
  /** Epoch milliseconds of the edit that replaced it. */
  readonly at: number
}

/** The current direct message between a member and one peer. */
export interface ChatDirect {
  readonly peer: MemberRef
  readonly channel: ChatChannel
}

/** Fields a caller supplies to create a channel. The service mints the id. */
export interface CreateChannelRequest {
  /** Optional channel topic displayed to members. */
  readonly topic?: string | undefined
  readonly scope: ChannelScope
  readonly members: readonly MemberRef[]
  readonly projectionOf?: CircleId
}

/** Selected bytes kept with a channel message and read only by authorized members. */
export interface ChatFile {
  readonly fileName: string
  readonly mediaType: string
  /** Canonical base64, as submitted by the sender. */
  readonly data: string
}

/** Stored file bytes plus an id local to their message. */
export interface ChatAttachment extends ChatFile {
  readonly id: ChatAttachmentId
}

/** One stored chat message. */
export interface ChatMessage {
  /** Successful deliveries; each Session keeps its own access and turn history. */
  readonly runs?: readonly Pick<ChatDelivered, 'resident' | 'sessionId' | 'via'>[] | undefined
  /** Structured execution trace steps persisted on an Agent's reply message. */
  readonly traceSteps?: readonly ChatTraceStep[] | undefined
  readonly id: ChatMessageId
  readonly channelId: ChannelId
  readonly author: MemberRef
  readonly content: string
  /** Typed form of a Host-written request; an edited message reads as its content. */
  readonly notice?: ChatNotice | undefined
  /** Message this one is a forwarded copy of. */
  readonly forwardedFrom?: ChatMessageId | undefined
  /** Set while the original of a forwarded copy is deleted: the copy reads as empty. */
  readonly originalDeleted?: boolean | undefined
  /** Stored text and files of such a copy, kept for restoring the original and never returned by reads. */
  readonly withheld?: Pick<ChatMessage, 'content' | 'attachments'> | undefined
  readonly refs: readonly ChatRef[]
  /** Canonical content links, all verified for the author at send time. */
  readonly referenceUrls?: readonly string[] | undefined
  /** Files stored with this message. */
  readonly attachments?: readonly ChatAttachment[] | undefined
  /** Bus envelope this row mirrors, when it is a projection. */
  readonly envelopeId?: EnvelopeId | undefined
  /** Epoch milliseconds. */
  readonly createdAt: number
  /** Epoch milliseconds of the last edit, when the row was edited. */
  readonly editedAt?: number | undefined
  /** Earlier texts of an edited message, oldest first. Agents that received an earlier text keep it in their Session. */
  readonly edits?: readonly ChatEdit[] | undefined
  /** Agents the author routed this message to, overriding mentions and the group's reply mode. */
  readonly route?: readonly ResidentId[] | undefined
  /** Emoji reactions, one entry per member and emoji. */
  readonly reactions?: readonly ChatReaction[] | undefined
  /** Set when a member or agent pinned the message. */
  readonly pinned?: ChatTombstone | undefined
  /** Set when the message was deleted. Reads return it without content, files, or references until it is restored. */
  readonly deleted?: ChatTombstone | undefined
}

/** Fields a caller supplies to post a message. */
export interface PostMessageRequest {
  readonly channelId: ChannelId
  readonly content: string
  /** Original of a forwarded copy; deleting it withholds the copy's text. */
  readonly forwardedFrom?: ChatMessageId
  readonly refs?: readonly ChatRef[]
  /** Host-validated canonical content links. */
  readonly referenceUrls?: readonly string[]
  /** Host-validated selected file bytes. */
  readonly attachments?: readonly ChatFile[]
  /** Agent members that answer this message, overriding mentions and the group's reply mode. */
  readonly route?: readonly ResidentId[]
  /** Structured execution trace steps persisted onto an Agent reply message. */
  readonly traceSteps?: readonly ChatTraceStep[]
  /** Typed form of `content` for a Host-written request to a person. */
  readonly notice?: ChatNotice
  /**
   * The author's id of this send, the same on a retry. A second post with the same id in the same channel by the
   * same author returns the stored message and stores nothing.
   */
  readonly requestId?: string
}

/**
 * How a delivered message reached a resident thread. `steer` and `followup` are direct chat
 * deliveries. `activated` and `coalesced` are duty admission deliveries.
 */
export type ChatDeliveryMode = 'steer' | 'followup' | 'activated' | 'coalesced'

/**
 * Duty drop reason, quiet-hours deferral, unavailable duty admission for a duty-only target, or
 * `unavailable` when the agent of a direct message is missing or archived.
 */
export type ChatSkipReason = DropReason | 'deferred' | 'duties-unavailable' | 'unavailable'

/** Step at which a resident delivery failed. */
export type ChatFailurePhase = 'admission' | 'open-thread' | 'deliver'

/** The resident thread received the message. */
export interface ChatDelivered {
  readonly status: 'delivered'
  readonly resident: ResidentId
  readonly mode: ChatDeliveryMode
  /** `direct` when this package wrote the `chat` user message; `duty` when duty admission delivered it. */
  readonly via: 'direct' | 'duty'
  readonly sessionId: string
  /** Set when memory did not answer in time, so the turn starts without recalled memory. */
  readonly withoutMemory?: boolean | undefined
}

/** The resident was deliberately not delivered to. The stored message is unaffected. */
export interface ChatSkipped {
  readonly status: 'skipped'
  readonly resident: ResidentId
  readonly reason: ChatSkipReason
  /** Duty admission explanation, when it gave one. */
  readonly detail?: string | undefined
  /**
   * Epoch milliseconds when quiet hours end. Set when a direct message was deferred: nothing was
   * delivered and nothing retries.
   */
  readonly until?: number | undefined
}

/**
 * Delivery to the resident failed. `not-delivered` means no thread received the message.
 * `unknown` means the failing step may have delivered it already (duty admission or the
 * thread's own steer or followup threw), so a retry can duplicate.
 */
export interface ChatFailed {
  readonly status: 'failed'
  readonly resident: ResidentId
  readonly phase: ChatFailurePhase
  readonly outcome: 'not-delivered' | 'unknown'
  readonly message: string
  /** Typed failure preserving the underlying cause. Inspect phase and outcome before retrying. */
  readonly error: SpaceChatError
}

/** One resident's delivery result for a stored chat message. */
export type ChatDelivery = ChatDelivered | ChatSkipped | ChatFailed

/** Result of posting a message, including the TriggerEvent and per-resident delivery results. */
export interface PostedChat {
  readonly message: ChatMessage
  /** Aggregate event naming every target. Duty admission receives one event per resident instead. */
  readonly trigger: TriggerEvent
  /** One entry per target resident, in target order. */
  readonly deliveries: readonly ChatDelivery[]
  /** Set when the post asked for no delivery: the residents the message is for, in target order. */
  readonly pending?: readonly { readonly resident: ResidentId; readonly mentioned: boolean }[] | undefined
  /** Set when `requestId` named a message that was already stored. */
  readonly repeated?: boolean | undefined
}

/** Space task created from a chat message. */
export interface ChatTask {
  readonly id: string
  /** Originating Comms channel id when converted from a chat message. */
  readonly originChannelId?: ChannelId | undefined
  /** Originating Comms message id when converted from a chat message. */
  readonly originMessageId?: ChatMessageId | undefined
}

/** Creates and reassigns Space tasks from chat. The default adapter uses `ctx.spaceRegistry`. */
export interface ChatTaskStore {
  /**
   * Create a task whose body includes a backlink to the chat message.
   * @param input - title, body, space, actor, optional assignee, and structured Comms origin anchor.
   * @returns the created task id and optional origin anchor.
   */
  createTask(input: {
    readonly title: string
    readonly body: string
    readonly spaceId: string
    readonly actor: MemberRef
    readonly assignee?: MemberRef
    /** Originating Comms channel id for direct message-anchor deep links. */
    readonly originChannelId?: ChannelId | undefined
    /** Originating Comms message id for direct message-anchor deep links. */
    readonly originMessageId?: ChatMessageId | undefined
  }): Promise<ChatTask>

  /**
   * Change the task owner.
   * @param taskId - Space task page id.
   * @param owner - new owner. Agent owners use `assigneeAgentId`.
   * @param actor - human who commanded the change.
   */
  assignTask(taskId: string, owner: MemberRef, actor: MemberRef): Promise<void>
}

/** Result of converting a message to a task. */
export interface ConvertToTaskResult {
  readonly task: ChatTask
  /** The message with the task ref when `backlink` is `written`; otherwise the stored message unchanged. */
  readonly message: ChatMessage
  /** `existing` when the message already had a task and none was created. `failed` when the task exists but the ref write failed. */
  readonly backlink: 'written' | 'existing' | 'failed'
}

/** Result of a card reassignment. */
export interface ReassignResult {
  readonly receipt: SendReceipt
  readonly thread: BusThread
  readonly taskId: string | undefined
  /**
   * `not-linked` when no task is linked, `assigned` when the owner change succeeded, `failed` when
   * the handoff was sent but the task owner write failed (see `taskError`).
   */
  readonly taskWrite: 'not-linked' | 'assigned' | 'failed'
  readonly taskError?: SpaceChatError | undefined
}

/** Space-chat Service Definition. */
export interface SpaceChatService {
  /**
   * Queue the original channel request for another channel resident through its matching duty.
   * @param messageId - stored channel request.
   * @param resident - recipient of the handoff.
   * @param actor - human channel member operating the run.
   * @returns the actual admission result for the recipient.
   */
  handoffRun(messageId: ChatMessageId, resident: ResidentId, actor: MemberRef): Promise<ChatDelivery>
  /**
   * Store a channel.
   * @param request - scope, members, and optional circle projection.
   * @returns the stored channel.
   * @throws SpaceChatError `scope-invalid` when `scope.ref` is blank.
   * @throws SpaceChatError `members-invalid` when `members` is empty.
   * @throws SpaceChatError `stopped` when the service has stopped.
   */
  createChannel(request: CreateChannelRequest): Promise<ChatChannel>

  /**
   * Read the configured group limits.
   * @returns the recipient cap, the handoff hop cap, and the days a deleted group stays restorable.
   */
  groupLimits(): {
    readonly maxGroupRecipients: number
    readonly maxHandoffHops: number
    readonly defaultHandoffHops: number
    readonly groupRetentionDays: number
  }

  /**
   * Create a group: a `group` scope channel whose reply rules are {@link ChatGroup}.
   * @param creator - verified human who becomes the first member.
   * @param request - name, outcome, lead agent, and the other members.
   * @returns the stored group channel.
   * @throws SpaceChatError `members-invalid` when the recipients are fewer than 2, more than the configured cap,
   *   include the creator, or the lead is not an agent among them.
   * @throws SpaceChatError `group-invalid` when the name or outcome is blank or too long.
   * @throws SpaceChatError `actor-not-human` when `creator` is not a human.
   */
  createGroup(creator: MemberRef, request: CreateGroupRequest): Promise<ChatChannel>

  /**
   * Change a group's name, outcome, or lead.
   * @param channelId - group channel.
   * @param patch - fields to replace.
   * @param actor - verified channel member.
   * @returns the stored channel.
   * @throws SpaceChatError `not-group` when the channel has no group rules.
   * @throws SpaceChatError `group-invalid` for a blank or long field or a lead that is not an agent member.
   */
  updateGroup(channelId: ChannelId, patch: UpdateGroupRequest, actor: MemberRef): Promise<ChatChannel>

  /**
   * Add a member to a group. Earlier messages stay readable to the new member.
   * @param channelId - group channel.
   * @param member - member to add.
   * @param actor - verified channel member.
   * @returns the stored channel.
   * @throws SpaceChatError `members-invalid` when the group is at the configured recipient cap.
   */
  addMember(channelId: ChannelId, member: MemberRef, actor: MemberRef): Promise<ChatChannel>

  /**
   * Remove a member from a group and freeze the open handoff threads that involve them.
   * @param channelId - group channel.
   * @param member - member to remove.
   * @param actor - verified channel member.
   * @returns the stored channel and the handoffs that were cancelled.
   * @throws SpaceChatError `members-invalid` when the member leads the group, is absent, or removal leaves fewer
   *   than three members.
   */
  removeMember(channelId: ChannelId, member: MemberRef, actor: MemberRef): Promise<RemoveMemberResult>

  /**
   * Leave a group. The actor keeps read-only access to its history, is not a recipient of anything new, and
   * their open handoffs are frozen. The creator may leave; deleting stays with the creator.
   * @param channelId - group channel.
   * @param actor - verified human member.
   * @returns the stored channel and the handoffs that were cancelled.
   * @throws SpaceChatError `actor-not-human` when `actor` is not a human.
   * @throws SpaceChatError `members-invalid` when the actor is the last human member or leaving leaves fewer than three members.
   */
  leaveGroup(channelId: ChannelId, actor: MemberRef): Promise<LeaveGroupResult>

  /**
   * Delete a group. It leaves every list and refuses new messages, and stays restorable until `retentionDays` pass.
   * @param channelId - group channel.
   * @param actor - a member of the group, human or agent.
   * @returns the deleted group with its deletion time and the end of its retention.
   * @throws SpaceChatError `not-member` when `actor` is not a member of the group.
   * @throws SpaceChatError `group-deleted` when it is already deleted.
   */
  deleteGroup(channelId: ChannelId, actor: MemberRef): Promise<DeletedGroup>

  /**
   * Restore a deleted group inside its retention.
   * @param channelId - deleted group.
   * @param actor - a member of the group, human or agent.
   * @returns the restored channel.
   * @throws SpaceChatError `not-member` when `actor` is not a member of the group.
   * @throws SpaceChatError `channel-not-found` when the group is unknown, was not deleted, or its retention ended.
   */
  restoreGroup(channelId: ChannelId, actor: MemberRef): Promise<ChatChannel>

  /**
   * List the groups the actor created that were deleted and can still be restored.
   * @param actor - verified caller.
   * @returns deleted groups, newest deletion first.
   */
  deletedGroups(actor: MemberRef): readonly DeletedGroup[]

  /**
   * Move every archived agent out of the groups it belongs to. The agent keeps read-only access to the history
   * like a member who left, receives nothing new, and its open handoffs freeze. A group's lead record stays.
   * @returns the number of group memberships moved.
   */
  retireArchivedAgents(): Promise<number>

  /**
   * Permanently remove groups whose retention ended, with their messages, read positions, preferences, and links.
   * @returns the number of groups removed.
   */
  purgeExpiredGroups(): Promise<number>

  /**
   * Replace the text of the actor's own message. The previous text stays in `edits`.
   * @param messageId - message to edit.
   * @param content - new text; blank only when the message has files or content references.
   * @param actor - verified author.
   * @returns the edited message.
   * @throws SpaceChatError `message-forbidden` when `actor` is not the author or the message mirrors a bus envelope.
   * @throws SpaceChatError `message-deleted` when the message is deleted.
   * @throws SpaceChatError `content-invalid` when the new text is blank and nothing else remains.
   */
  editMessage(messageId: ChatMessageId, content: string, actor: MemberRef): Promise<ChatMessage>

  /**
   * Delete a message. Reads return a tombstone without content until {@link restoreMessage}. Agents that already
   * received the text keep it in their Session; the message is not retracted from them.
   * @param messageId - message to delete.
   * @param actor - the author, or the creator of the group.
   * @returns the stored message.
   * @throws SpaceChatError `message-forbidden` when `actor` may not delete it or it mirrors a bus envelope.
   */
  deleteMessage(messageId: ChatMessageId, actor: MemberRef): Promise<ChatMessage>

  /**
   * Undo {@link deleteMessage}.
   * @param messageId - deleted message.
   * @param actor - the member who deleted it, or the creator of the group.
   * @returns the restored message.
   * @throws SpaceChatError `message-forbidden` when `actor` may not restore it.
   */
  restoreMessage(messageId: ChatMessageId, actor: MemberRef): Promise<ChatMessage>
  /**
   * Remove a message its author has just posted, leaving no trace in the channel, so that a post to several channels
   * can be taken back when one of them fails. Agents that already received the text keep it in their Session.
   * @param messageId - message to remove; an id that is already gone changes nothing.
   * @param actor - the author.
   * @throws SpaceChatError `message-forbidden` when `actor` is not the author or it mirrors a bus envelope.
   */
  withdrawMessage(messageId: ChatMessageId, actor: MemberRef): Promise<void>

  /**
   * Add the actor's reaction, or remove it when it exists. A message holds at most eight distinct emoji.
   * @param messageId - message in a channel the actor belongs to.
   * @param emoji - one emoji of at most 16 characters.
   * @param actor - member or agent reacting.
   * @returns the stored message.
   * @throws SpaceChatError `reaction-invalid` when `emoji` is blank, longer than 16 characters, or the ninth distinct one.
   */
  toggleReaction(messageId: ChatMessageId, emoji: string, actor: MemberRef): Promise<ChatMessage>

  /**
   * Pin or unpin a message for the whole channel.
   * @param messageId - message in a channel the actor belongs to.
   * @param pinned - target state; pinning a pinned message keeps the first pin.
   * @param actor - member or agent.
   * @returns the stored message.
   */
  setPinned(messageId: ChatMessageId, pinned: boolean, actor: MemberRef): Promise<ChatMessage>

  /**
   * Record that the actor started a work Session from a conversation.
   * @param channelId - conversation the actor belongs to.
   * @param sessionId - the new Session; linking the same id again keeps the first record.
   * @param actor - verified human.
   * @returns the stored link.
   * @throws SpaceChatError `not-member` when the actor is not in the conversation.
   */
  linkSession(channelId: ChannelId, sessionId: string, actor: Extract<MemberRef, { kind: 'human' }>): Promise<ChatSessionLink>

  /**
   * List the work Sessions linked to a conversation.
   * @param channelId - conversation the actor belongs to.
   * @param actor - a member of the conversation.
   * @returns links oldest first.
   * @throws SpaceChatError `not-member` when the actor is not in the conversation.
   */
  sessionLinks(channelId: ChannelId, actor: MemberRef): readonly ChatSessionLink[]

  /**
   * Whether a Session belongs to a group conversation of `member`: one linked to it, or the thread in which one of
   * its agents answers. Permission checks use it to keep a shared conversation usable for everyone in it.
   * @param sessionId - Session to look for.
   * @param member - person who must be in the group.
   * @returns whether such a group exists.
   */
  groupHoldsSession(sessionId: string, member: Extract<MemberRef, { kind: 'human' }>): boolean

  /**
   * Read the actor's list preferences for every channel they changed.
   * @param actor - verified human.
   * @returns preferences by channel; channels without an entry are unpinned and visible.
   */
  preferences(actor: Extract<MemberRef, { kind: 'human' }>): ReadonlyMap<ChannelId, ChatPreference>

  /**
   * Pin, unpin, hide, or unhide a channel for the actor only.
   * @param channelId - channel the actor belongs to.
   * @param patch - fields to change.
   * @param actor - verified human.
   * @returns the stored preference.
   */
  setPreference(channelId: ChannelId, patch: Partial<ChatPreference>, actor: Extract<MemberRef, { kind: 'human' }>): Promise<ChatPreference>

  /**
   * List the visible agent-to-agent handoffs between members of a group.
   * @param channelId - group channel.
   * @param actor - verified channel member.
   * @returns handoffs derived from bus threads whose participants all belong to the group.
   */
  handoffs(channelId: ChannelId, actor: MemberRef): readonly ChatHandoff[]

  /**
   * Freeze one handoff thread.
   * @param channelId - group channel.
   * @param threadId - thread listed by {@link handoffs}.
   * @param actor - verified human channel member.
   * @returns the frozen thread.
   */
  stopHandoff(channelId: ChannelId, threadId: string, actor: MemberRef): Promise<BusThread>

  /**
   * Add up to two handoffs to one capped thread and open it again, recording who allowed them and when.
   * The deployment's hop limit stays the upper bound.
   * @param channelId - group channel.
   * @param threadId - thread listed by {@link handoffs} as capped.
   * @param actor - verified human channel member.
   * @returns the thread as listed afterwards.
   * @throws SpaceChatError `actor-not-human` for an agent.
   * @throws SpaceChatError `group-invalid` when the thread is not capped or no further handoff fits under the deployment limit.
   */
  allowHandoffs(channelId: ChannelId, threadId: string, actor: MemberRef): Promise<ChatHandoff>

  /**
   * Cancel the running turns of group agents in this channel. Queued work of those turns is cleared.
   * @param channelId - group or direct channel.
   * @param actor - verified human channel member.
   * @param resident - stop only this agent; omit to stop every agent member.
   * @returns the agents whose turn was running and is now cancelled.
   */
  stopAgents(channelId: ChannelId, actor: MemberRef, resident?: ResidentId): Promise<readonly ResidentId[]>

  /**
   * Find or create the direct message between two members. The pair is unordered, and concurrent calls
   * for one pair share one result. When several direct messages already exist for the pair, the one
   * with the newest message is returned (then the greatest channel id); none is deleted. A new
   * channel has scope kind `dm`; its ref is the agent's resident id when exactly one side is an
   * agent, and otherwise the first of the two ids in member-key order.
   * @param caller - verified caller. The service does not check who may message whom.
   * @param peer - the other member.
   * @returns the existing or new channel.
   * @throws SpaceChatError `members-invalid` when both sides are the same member.
   * @throws SpaceChatError `stopped` when the service has stopped.
   */
  openDirect(caller: MemberRef, peer: MemberRef): Promise<ChatChannel>

  /**
   * List the channel {@link openDirect} returns for each peer `actor` already has a direct message with.
   * @param actor - verified caller.
   * @returns one entry per peer, in no particular order.
   * @throws SpaceChatError `stopped` when the service has stopped.
   */
  directs(actor: MemberRef): readonly ChatDirect[]

  /**
   * Read one channel.
   * @param channelId - channel to read.
   * @param actor - verified caller. Only channel members can read.
   * @returns the channel, or `undefined` when none has that id or `actor` is not a member.
   */
  channel(channelId: ChannelId, actor: MemberRef): ChatChannel | undefined

  /**
   * List the channels `actor` belongs to, by id.
   * @param actor - verified caller.
   * @returns channels where `actor` is a member.
   */
  channels(actor: MemberRef): readonly ChatChannel[]

  /**
   * Store a message, then deliver to mentioned residents and residents whose `respond` duty covers
   * the channel. A human's message in a two-member `dm` channel also targets the agent on the other
   * side as if it were mentioned; each resident is targeted once, through one admission.
   * The message is stored before any delivery, and delivery never throws: each target's
   * outcome is in `deliveries`.
   *
   * With `ctx.duties` mounted, a human's message to the agent of a two-member `dm`, or a human's
   * mention of an agent member that has no `respond` duty covering the channel, goes through
   * `deliverDirectMessage`, which applies its own quiet-hours, daily-limit and repeat rules. Every
   * other target, including every target of an agent's message, goes through duty admission as its
   * own `chat` TriggerEvent. A target receives the message only when admitted (the duty pipeline
   * writes that delivery; this package writes none). Every dropped or deferred target is skipped,
   * including agent-authored mentions with no route. Without `ctx.duties`, direct mentions receive a `chat` message;
   * duty-only targets are skipped with `duties-unavailable` because admission cannot run.
   * @param author - verified caller. Stored as the author and the only identity trusted: nothing in
   *   `request` can set or override it. Must be a channel member.
   * @param request - channel, optional references and files, and text. At least one of text, file, or content reference is required.
   * @returns the stored message, the aggregate TriggerEvent, and per-resident results.
   * @throws SpaceChatError `channel-not-found` when the channel is unknown.
   * @throws SpaceChatError `not-member` when the author is not in the channel.
   * @throws SpaceChatError `content-invalid` when text, files, and content references are all absent.
   * @throws SpaceChatError `members-invalid` when `request.route` names an agent that is not an active channel member.
   * @throws SpaceChatError `group-deleted` when the channel is a deleted group.
   * @throws SpaceChatError `refs-invalid` when a reference id is blank or a `task` or `signal` ref is supplied.
   */
  postMessage(author: MemberRef, request: PostMessageRequest): Promise<PostedChat>

  /**
   * Read one message.
   * @param messageId - message to read.
   * @param actor - verified caller.
   * @returns the message, redacted when deleted, or undefined when it is unknown, its channel is deleted, or `actor`
   * may not read it (not a member, or the message is newer than the member's departure).
   */
  message(messageId: ChatMessageId, actor: MemberRef): ChatMessage | undefined

  /**
   * List messages in a channel, oldest first.
   * @param channelId - channel to read.
   * @param actor - verified caller. Must be a channel member.
   * @returns stored messages.
   * @throws SpaceChatError `channel-not-found` when the channel is unknown.
   * @throws SpaceChatError `not-member` when `actor` is not in the channel.
   */
  messages(channelId: ChannelId, actor: MemberRef): readonly ChatMessage[]

  /**
   * Count messages by other authors after the caller's read position in each of their channels.
   * @param actor - verified human whose own counts are read.
   * @returns current unread counts by accessible channel.
   */
  unreadCounts(actor: Extract<MemberRef, { kind: 'human' }>): ReadonlyMap<ChannelId, number>

  /**
   * Read the newest message of every channel the caller belongs to, for list previews.
   * @param actor - verified caller.
   * @returns the newest message by channel; channels with no message are absent.
   */
  latestMessages(actor: MemberRef): ReadonlyMap<ChannelId, ChatMessage>

  /**
   * Advance the caller's position through a message in their channel, including that message.
   * @param channelId - channel the caller has read.
   * @param through - message in that channel, ordered as in the timeline.
   * @param actor - verified human whose position can advance.
   * @param authorize - optional live authorization recheck at publication.
   * @returns remaining unread count in the acknowledged channel.
   */
  markRead(channelId: ChannelId, through: ChatMessageId, actor: Extract<MemberRef, { kind: 'human' }>, authorize?: () => void): Promise<number>

  /**
   * Create a task with a backlink to the message. This is the RPC entry. A message that already
   * has a task ref returns that task without creating another. If its backlink write fails, the
   * result is retained until this service stops; after restart, reconcile the task before retrying.
   * @param messageId - message to convert.
   * @param actor - human who commanded the conversion. Must be a member of the message's channel.
   * @param spaceId - Space that owns the new task page. Must equal the channel's space scope.
   * @param title - task title; defaults to a prefix of the message content.
   * @returns the task, the message, and whether the backlink write succeeded.
   * @throws SpaceChatError `actor-not-human` when `actor` is not a human.
   * @throws SpaceChatError `task-store-required` when no task store is mounted.
   * @throws SpaceChatError `space-invalid` when `spaceId` is blank.
   * @throws SpaceChatError `space-mismatch` when the channel scope is not `space` with `ref` equal to `spaceId`.
   * @throws SpaceChatError `message-not-found` when the message is unknown.
   * @throws SpaceChatError `not-member` when `actor` is not in the channel.
   */
  convertToTask(messageId: ChatMessageId, actor: MemberRef, spaceId: string, title?: string): Promise<ConvertToTaskResult>

  /**
   * Reassign from a projected envelope card: send `handoff` on the bus as the
   * human actor and change the linked task owner. The task write follows the send; when it fails the
   * handoff stays sent and the result reports `taskWrite: 'failed'` with a typed `taskError`.
   * The task write outcome is unknown; inspect the owner before retrying.
   * @param messageId - projected chat message with `envelopeId`.
   * @param owner - new owner.
   * @param actor - human actor passed to the bus. Must be a member of the message's channel.
   * @returns the bus send receipt, thread, task id when a task ref exists, and the task write outcome.
   * @throws SpaceChatError `actor-not-human` when `actor` is not a human.
   * @throws SpaceChatError `not-member` when `actor` is not in the channel.
   * @throws SpaceChatError `not-projection` when the message has no envelope.
   * @throws SpaceChatError `task-store-required` when a task ref exists and no store is mounted.
   * @throws SpaceChatError `task-owner-seam` when the new owner is a human principal.
   */
  reassign(messageId: ChatMessageId, owner: MemberRef, actor: MemberRef): Promise<ReassignResult>

  /**
   * Freeze the bus thread of a projected envelope card.
   * @param messageId - projected chat message with `envelopeId`.
   * @param reason - freeze reason stored on the thread.
   * @param actor - human actor passed to the bus. Must be a member of the message's channel.
   * @returns the frozen thread.
   * @throws SpaceChatError `not-member` when `actor` is not in the channel.
   */
  freeze(messageId: ChatMessageId, reason: string, actor: MemberRef): Promise<BusThread>

  /**
   * Send an `escalate` envelope on the bus thread of a projected envelope card.
   * @param messageId - projected chat message with `envelopeId`.
   * @param actor - human actor passed to the bus. Must be a member of the message's channel.
   * @returns the bus send receipt.
   * @throws SpaceChatError `not-member` when `actor` is not in the channel.
   */
  escalate(messageId: ChatMessageId, actor: MemberRef): Promise<SendReceipt>

  /**
   * Mirror a stored bus envelope into projecting channels.
   * The plugin registers this on `agentBus.onEnvelope`.
   * @param envelope - stored envelope after delivery records are written.
   */
  projectEnvelope(envelope: BusEnvelope): Promise<void>

  /**
   * Stop accepting calls.
   */
  stop(): void
}
