/**
 * Browser-safe space-chat vocabulary: branded ids, channels, messages, and the
 * `ctx.spaceChat` Service Definition.
 * @module @moonweaveai/dsh-experimental-space-chat/types
 */

import type { Branded } from '@moonweaveai/dsh-brand'
import { brandString } from '@moonweaveai/dsh-brand'
import type { CircleId, EnvelopeId } from '@moonweaveai/dsh-experimental-agent-bus/types'
import type { BusEnvelope, BusThread, SendReceipt } from '@moonweaveai/dsh-experimental-agent-bus/types'
import type { MemberRef, ResidentId } from '@moonweaveai/dsh-experimental-resident/types'
import type { TriggerEvent } from '@moonweaveai/dsh-experimental-duty/types'

export type { BusEnvelope, BusThread, CircleId, EnvelopeId, SendReceipt, ThreadId } from '@moonweaveai/dsh-experimental-agent-bus/types'
export type { MemberRef, ResidentId } from '@moonweaveai/dsh-experimental-resident/types'
export type { TriggerEvent } from '@moonweaveai/dsh-experimental-duty/types'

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
export const CHAT_REF_KINDS = ['task', 'page', 'signal', 'message'] as const

/** A task, page, signal, or message a chat message points at. */
export interface ChatRef {
  readonly kind: (typeof CHAT_REF_KINDS)[number]
  readonly id: string
}

/** One stored chat channel. */
export interface ChatChannel {
  readonly id: ChannelId
  readonly scope: ChannelScope
  readonly members: readonly MemberRef[]
  /** Circle this channel projects, when it mirrors that circle's bus traffic. */
  readonly projectionOf?: CircleId | undefined
}

/** Fields a caller supplies to create a channel. The service mints the id. */
export interface CreateChannelRequest {
  readonly scope: ChannelScope
  readonly members: readonly MemberRef[]
  readonly projectionOf?: CircleId
}

/** One stored chat message. */
export interface ChatMessage {
  readonly id: ChatMessageId
  readonly channelId: ChannelId
  readonly author: MemberRef
  readonly content: string
  readonly refs: readonly ChatRef[]
  /** Bus envelope this row mirrors, when it is a projection. */
  readonly envelopeId?: EnvelopeId | undefined
  /** Epoch milliseconds. */
  readonly createdAt: number
  /** Epoch milliseconds of the last edit, when the row was edited. */
  readonly editedAt?: number | undefined
}

/** Fields a caller supplies to post a message. */
export interface PostMessageRequest {
  readonly channelId: ChannelId
  readonly content: string
  readonly refs?: readonly ChatRef[]
}

/** How a resident thread accepted a chat delivery. */
export type ChatDeliveryMode = 'steer' | 'followup'

/** One resident's delivery of a chat message. */
export interface ChatDelivery {
  readonly resident: ResidentId
  readonly mode: ChatDeliveryMode
  readonly sessionId: string
}

/** Result of posting a message, including the TriggerEvent and resident deliveries. */
export interface PostedChat {
  readonly message: ChatMessage
  readonly trigger: TriggerEvent
  readonly deliveries: readonly ChatDelivery[]
}

/** Space task created from a chat message. */
export interface ChatTask {
  readonly id: string
}

/** Creates and reassigns Space tasks from chat. The default adapter uses `ctx.spaceRegistry`. */
export interface ChatTaskStore {
  /**
   * Create a task whose body includes a backlink to the chat message.
   * @param input - title, body, space, actor, and optional assignee.
   * @returns the created task id.
   */
  createTask(input: {
    readonly title: string
    readonly body: string
    readonly spaceId: string
    readonly actor: MemberRef
    readonly assignee?: MemberRef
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
  readonly message: ChatMessage
}

/** Result of a card reassignment. */
export interface ReassignResult {
  readonly receipt: SendReceipt
  readonly thread: BusThread
  readonly taskId: string | undefined
}

/** Space-chat Service Definition. */
export interface SpaceChatService {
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
   * Read one channel.
   * @param channelId - channel to read.
   * @returns the channel, or `undefined` when none has that id.
   */
  channel(channelId: ChannelId): ChatChannel | undefined

  /**
   * List stored channels, newest id last.
   * @returns every channel.
   */
  channels(): readonly ChatChannel[]

  /**
   * Store a message, deliver TriggerEvent kind `chat` to mentioned residents and
   * residents whose `respond` duty covers the channel, and return the event.
   * @param author - member who posted.
   * @param request - channel, content, and optional refs.
   * @returns the stored message, the TriggerEvent, and resident deliveries.
   * @throws SpaceChatError `channel-not-found` when the channel is unknown.
   * @throws SpaceChatError `not-member` when the author is not in the channel.
   * @throws SpaceChatError `content-invalid` when content is blank.
   * @throws SpaceChatError `refs-invalid` when a reference id is blank.
   */
  postMessage(author: MemberRef, request: PostMessageRequest): Promise<PostedChat>

  /**
   * List messages in a channel, oldest first.
   * @param channelId - channel to read.
   * @returns stored messages.
   */
  messages(channelId: ChannelId): readonly ChatMessage[]

  /**
   * Create a task with a backlink to the message. This is the RPC entry.
   * @param messageId - message to convert.
   * @param actor - human who commanded the conversion.
   * @param spaceId - Space that owns the new task page.
   * @param title - task title; defaults to a prefix of the message content.
   * @returns the task and the message with a task ref.
   * @throws SpaceChatError `actor-not-human` when `actor` is not a human.
   * @throws SpaceChatError `task-store-required` when no task store is mounted.
   * @throws SpaceChatError `space-invalid` when `spaceId` is blank.
   * @throws SpaceChatError `message-not-found` when the message is unknown.
   */
  convertToTask(messageId: ChatMessageId, actor: MemberRef, spaceId: string, title?: string): Promise<ConvertToTaskResult>

  /**
   * Reassign from a projected envelope card: send `handoff` on the bus as the
   * human actor and change the linked task owner.
   * @param messageId - projected chat message with `envelopeId`.
   * @param owner - new owner.
   * @param actor - human actor passed to the bus.
   * @returns the bus send receipt, thread, and task id when a task ref exists.
   * @throws SpaceChatError `actor-not-human` when `actor` is not a human.
   * @throws SpaceChatError `not-projection` when the message has no envelope.
   * @throws SpaceChatError `task-store-required` when a task ref exists and no store is mounted.
   * @throws SpaceChatError `task-owner-seam` when the new owner is a human principal.
   */
  reassign(messageId: ChatMessageId, owner: MemberRef, actor: MemberRef): Promise<ReassignResult>

  /**
   * Freeze the bus thread of a projected envelope card.
   * @param messageId - projected chat message with `envelopeId`.
   * @param reason - freeze reason stored on the thread.
   * @param actor - human actor passed to the bus.
   * @returns the frozen thread.
   */
  freeze(messageId: ChatMessageId, reason: string, actor: MemberRef): Promise<BusThread>

  /**
   * Send an `escalate` envelope on the bus thread of a projected envelope card.
   * @param messageId - projected chat message with `envelopeId`.
   * @param actor - human actor passed to the bus.
   * @returns the bus send receipt.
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
