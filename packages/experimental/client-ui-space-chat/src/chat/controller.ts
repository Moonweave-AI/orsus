/**
 * Host controller of the chat page: channels, timelines, posting, card actions, and message-to-task conversion for
 * the signed-in Space member, under the `chatPage` Remote namespace.
 * @module @moonweaveai/dsh-experimental-client-ui-space-chat/chat/controller
 */

import { Context } from '@moonweaveai/cordis'
import { BusError, type BusEnvelope, type BusTarget, type BusThread } from '@moonweaveai/dsh-experimental-agent-bus'
import type {} from '@moonweaveai/dsh-experimental-org'
import { ResidentId, type MemberRef } from '@moonweaveai/dsh-experimental-resident/types'
import {
  SpaceChatError, ChannelId, ChatMessageId,
  type ChatChannel, type ChatDelivery, type ChatMessage,
} from '@moonweaveai/dsh-experimental-space-chat'
import type { VerifiedSpaceMember } from '@moonweaveai/dsh-experimental-space-peer-auth'
import type {} from '@moonweaveai/dsh-space'
import { Remote, RemoteError, TypertRemoteService } from '@moonweaveai/dsh-typert-protocol'
import z from '@moonweaveai/schemastery'
import type {
  ChatCardView, ChatChannelList, ChatChannelView, ChatConvertRequest, ChatConvertResult, ChatDeliveryView,
  ChatEscalateRequest, ChatFreezeRequest, ChatMemberView, ChatMessageView, ChatPostRequest, ChatPostResult,
  ChatReassignRequest, ChatReassignResult, ChatFreezeResult, ChatEscalateResult, ChatTimeline, ChatTimelineRequest,
} from './types.ts'

/** Tunables of the chat page, set under `spaceChat` in the plugin configuration. */
export interface SpaceChatClientConfig {
  /** Most recent messages returned with one timeline. */
  messageLimit: number
  /** Longest message text, and longest freeze reason, in UTF-16 code units. */
  contentMaxChars: number
}

/** Plugin configuration after defaults are applied. */
export interface SpaceChatControllerConfig {
  /** Chat page tunables. */
  readonly spaceChat: SpaceChatClientConfig
}

/** Configuration as written in cordis.yml. Every field may be omitted. */
export interface SpaceChatControllerConfigInput {
  readonly spaceChat?: {
    readonly messageLimit?: number | null
    readonly contentMaxChars?: number | null
  } | null
}

/** Loader config validator. Absent fields use the defaults below. */
export const Config = z.object({
  spaceChat: z.object({
    messageLimit: z.number().step(1).min(1).default(200),
    contentMaxChars: z.number().step(1).min(1).default(4000),
  }).default({}),
})

/** Host services the controller reads. */
export const inject = ['spaceChat', 'agentBus', 'residents', 'org', 'spaceRegistry', 'verifiedSpaceMember']

interface Projected {
  readonly envelope: BusEnvelope
  readonly thread: BusThread
}

/**
 * Remote controller serving the chat page. Every call needs a verified Space member Peer, and the member is the only
 * actor: no request field names a person. Channel membership and card rules are enforced by `ctx.spaceChat`.
 */
export class SpaceChatController extends TypertRemoteService {
  static readonly inject = inject

  /**
   * @param ctx - Host context carrying the services in {@link inject}.
   * @param config - validated chat tunables.
   */
  constructor(ctx: Context, private readonly config: SpaceChatControllerConfig) {
    super(ctx, 'chatPage')
  }

  /**
   * List the channels the calling member belongs to.
   * @param signal - cancels the call when the page unmounts.
   * @returns channels with members, in channel id order.
   */
  @Remote
  async listChannels(signal: AbortSignal): Promise<ChatChannelList> {
    signal.throwIfAborted()
    const member = this.authenticate()
    const channels = await this.guard(() => this.ctx.spaceChat.channels(actorOf(member)))
    return {
      generatedAt: new Date().getTime(),
      viewerId: member.principalId,
      channels: channels.map(channel => this.channelView(channel, member)),
    }
  }

  /**
   * Read one channel with its most recent messages. Projected bus envelopes carry their card.
   * @param request - the channel id.
   * @param signal - cancels the call when the page unmounts.
   * @returns the channel and up to `messageLimit` messages, oldest first.
   */
  @Remote
  async getTimeline(request: ChatTimelineRequest, signal: AbortSignal): Promise<ChatTimeline> {
    signal.throwIfAborted()
    const member = this.authenticate()
    const actor = actorOf(member)
    const channelId = requireText(request, 'channelId', undefined)
    const channel = this.ctx.spaceChat.channel(ChannelId(channelId), actor)
    if (channel === undefined) {
      throw new RemoteError('space-chat/rejected', 'The channel does not exist or you are not a member.', { source: 'chat', code: 'channel-not-found' })
    }
    const stored = await this.guard(() => this.ctx.spaceChat.messages(channel.id, actor))
    const messages = stored.slice(-this.config.spaceChat.messageLimit)
    const projected = channel.projectionOf === undefined ? new Map<string, Projected>() : this.projected(channel)
    signal.throwIfAborted()
    return {
      generatedAt: new Date().getTime(),
      channel: this.channelView(channel, member),
      messages: messages.map(message => this.messageView(message, projected)),
      truncated: stored.length > messages.length,
    }
  }

  /**
   * Post a message as the calling member. The message is stored even when a resident delivery fails; every
   * resident's outcome is in the result and none is dropped.
   * @param request - channel id and message text.
   * @param signal - cancels the call before the message is stored.
   * @returns the stored message and per-resident delivery results.
   */
  @Remote
  async post(request: ChatPostRequest, signal: AbortSignal): Promise<ChatPostResult> {
    signal.throwIfAborted()
    const member = this.authenticate()
    const channelId = requireText(request, 'channelId', undefined)
    const content = requireText(request, 'content', this.config.spaceChat.contentMaxChars)
    const actor = actorOf(member)
    const channel = ChannelId(channelId)
    const reply = request.replyTo === undefined ? undefined : requireText(request, 'replyTo', 256)
    if (reply !== undefined) {
      const messages = await this.guard(() => this.ctx.spaceChat.messages(channel, actor))
      if (!messages.some(message => message.id === reply)) throw invalidRequest('replyTo')
      signal.throwIfAborted()
    }
    const posted = await this.guard(() => this.ctx.spaceChat.postMessage(actor, {
      channelId: channel, content, ...(reply === undefined ? {} : { refs: [{ kind: 'message' as const, id: reply }] }),
    }))
    return {
      message: this.messageView(posted.message, new Map()),
      deliveries: posted.deliveries.map(delivery => this.deliveryView(delivery)),
    }
  }

  /**
   * Turn a message into a task of the calling member's Space. A message that already has a task returns it.
   * @param request - the message id. The Space is the verified member's Space, never a request field.
   * @param signal - cancels the call before the conversion starts.
   * @returns the task id and whether the message link was written, already existed, or failed.
   */
  @Remote
  async convertToTask(request: ChatConvertRequest, signal: AbortSignal): Promise<ChatConvertResult> {
    signal.throwIfAborted()
    const member = this.authenticate()
    const messageId = requireText(request, 'messageId', undefined)
    const result = await this.guard(() => this.ctx.spaceChat.convertToTask(ChatMessageId(messageId), actorOf(member), member.spaceId))
    return { taskId: result.task.id, backlink: result.backlink }
  }

  /**
   * Hand a card's work to a resident through the bus and change the linked task owner. A sent handoff whose task
   * write failed is a normal result with `taskWrite: 'failed'`, not an error.
   * @param request - projected message id and the resident who becomes owner.
   * @param signal - cancels the call before the handoff is sent.
   * @returns the linked task and the task write outcome.
   */
  @Remote
  async reassign(request: ChatReassignRequest, signal: AbortSignal): Promise<ChatReassignResult> {
    signal.throwIfAborted()
    const member = this.authenticate()
    const messageId = requireText(request, 'messageId', undefined)
    const residentId = requireText(request, 'residentId', undefined)
    if (this.ctx.residents.get(ResidentId(residentId)) === undefined) throw invalidRequest('residentId')
    const owner: MemberRef = { kind: 'agent', resident: ResidentId(residentId) }
    const result = await this.guard(() => this.ctx.spaceChat.reassign(ChatMessageId(messageId), owner, actorOf(member)))
    if (result.taskWrite === 'not-linked') return { taskWrite: 'not-linked' }
    if (result.taskId === undefined) throw new Error(`Space chat reported ${result.taskWrite} without a task id.`)
    if (result.taskWrite === 'assigned') return { taskWrite: 'assigned', taskId: result.taskId }
    if (result.taskError === undefined) throw new Error('Space chat reported a failed task write without its error.')
    return { taskWrite: 'failed', taskId: result.taskId, taskError: { code: result.taskError.code, message: result.taskError.message } }
  }

  /**
   * Freeze the bus thread behind a card.
   * @param request - projected message id and the freeze reason.
   * @param signal - cancels the call before the freeze.
   * @returns the frozen thread.
   */
  @Remote
  async freeze(request: ChatFreezeRequest, signal: AbortSignal): Promise<ChatFreezeResult> {
    signal.throwIfAborted()
    const member = this.authenticate()
    const messageId = requireText(request, 'messageId', undefined)
    const reason = requireText(request, 'reason', this.config.spaceChat.contentMaxChars)
    const thread = await this.guard(() => this.ctx.spaceChat.freeze(ChatMessageId(messageId), reason, actorOf(member)))
    return { threadId: thread.id, threadState: thread.state }
  }

  /**
   * Send an `escalate` envelope on the bus thread behind a card.
   * @param request - projected message id.
   * @param signal - cancels the call before the escalation.
   * @returns the thread state and who received the escalation.
   */
  @Remote
  async escalate(request: ChatEscalateRequest, signal: AbortSignal): Promise<ChatEscalateResult> {
    signal.throwIfAborted()
    const member = this.authenticate()
    const messageId = requireText(request, 'messageId', undefined)
    const receipt = await this.guard(() => this.ctx.spaceChat.escalate(ChatMessageId(messageId), actorOf(member)))
    const target = receipt.disposition === 'escalated' ? this.memberView(receipt.target).name : this.targetName(receipt.envelope.to)
    return { threadId: receipt.thread.id, threadState: receipt.thread.state, target }
  }

  private authenticate(): VerifiedSpaceMember {
    const invocation = this.ctx.invocation
    if (invocation === undefined) throw unauthenticated('invocation context is missing')
    const member = this.ctx.verifiedSpaceMember(invocation.peer)
    if (member === undefined) throw unauthenticated('authenticated Space member peer is required')
    return member
  }

  private async guard<T>(run: () => T | Promise<T>): Promise<T> {
    try {
      return await run()
    } catch (error: unknown) {
      if (error instanceof SpaceChatError) throw new RemoteError('space-chat/rejected', error.message, { source: 'chat', code: error.code })
      if (error instanceof BusError) throw new RemoteError('space-chat/rejected', error.message, { source: 'bus', code: error.code })
      throw error
    }
  }

  private channelView(channel: ChatChannel, viewer: VerifiedSpaceMember): ChatChannelView {
    const circle = channel.projectionOf === undefined ? undefined : this.ctx.org.circle(channel.projectionOf)
    return {
      id: channel.id,
      name: circle?.name ?? channel.scope.ref,
      scopeKind: channel.scope.kind,
      members: channel.members.map(member => this.memberView(member)),
      projection: channel.projectionOf !== undefined,
      canConvert: channel.scope.kind === 'space' && channel.scope.ref === viewer.spaceId,
    }
  }

  private messageView(message: ChatMessage, projected: ReadonlyMap<string, Projected>): ChatMessageView {
    const taskId = message.refs.find(ref => ref.kind === 'task')?.id
    const source = message.envelopeId === undefined ? undefined : projected.get(message.envelopeId)
    return {
      id: message.id,
      author: this.memberView(message.author),
      content: message.content,
      createdAt: message.createdAt,
      refs: message.refs.map(ref => ({ kind: ref.kind, id: ref.id })),
      ...message.editedAt === undefined ? {} : { editedAt: message.editedAt },
      ...taskId === undefined ? {} : { taskId },
      ...source === undefined ? {} : { card: this.cardView(source) },
    }
  }

  private cardView({ envelope, thread }: Projected): ChatCardView {
    return {
      act: envelope.act,
      to: this.targetName(envelope.to),
      threadId: thread.id,
      threadState: thread.state,
      ...thread.frozenReason === undefined ? {} : { frozenReason: thread.frozenReason },
      ...envelope.priority === undefined ? {} : { priority: envelope.priority },
      ...envelope.deadline === undefined ? {} : { deadline: envelope.deadline },
    }
  }

  /** Envelopes of every bus thread a channel member takes part in, read once per thread. */
  private projected(channel: ChatChannel): ReadonlyMap<string, Projected> {
    const found = new Map<string, Projected>()
    const seen = new Set<string>()
    for (const member of channel.members) {
      for (const thread of this.ctx.agentBus.threads(member)) {
        if (seen.has(thread.id)) continue
        seen.add(thread.id)
        for (const envelope of this.ctx.agentBus.read(thread.id, member).envelopes) found.set(envelope.id, { envelope, thread })
      }
    }
    return found
  }

  private deliveryView(delivery: ChatDelivery): ChatDeliveryView {
    const resident = this.memberView({ kind: 'agent', resident: delivery.resident })
    switch (delivery.status) {
      case 'delivered': return { status: 'delivered', resident, mode: delivery.mode }
      case 'skipped': return { status: 'skipped', resident, reason: delivery.reason, ...delivery.detail === undefined ? {} : { detail: delivery.detail } }
      case 'failed': return { status: 'failed', resident, phase: delivery.phase, outcome: delivery.outcome, message: delivery.message }
    }
  }

  private targetName(target: BusTarget): string {
    if (target.kind === 'circle') return this.ctx.org.circle(target.id)?.name ?? target.id
    return this.memberView(target).name
  }

  private memberView(ref: MemberRef): ChatMemberView {
    if (ref.kind === 'agent') {
      const name = this.ctx.residents.get(ref.resident)?.name
      return { kind: 'agent', id: ref.resident, name: name === undefined || name.trim() === '' ? ref.resident : name }
    }
    return { kind: 'human', id: ref.principal, name: this.principalName(ref.principal) }
  }

  private principalName(principal: Extract<MemberRef, { kind: 'human' }>['principal']): string {
    try {
      const name = this.ctx.spaceRegistry.getPrincipal(principal)?.displayName
      return name === undefined || name.trim() === '' ? principal : name
    } catch (error: unknown) {
      // A principal the registry no longer holds is shown by id, as Inbox does.
      if (error instanceof Error && error.name === 'SpaceStateError') return principal
      throw error
    }
  }
}

function actorOf(member: VerifiedSpaceMember): MemberRef {
  return { kind: 'human', principal: member.principalId }
}

/** Read one non-blank string field of a Remote request, optionally bounded in length. */
function requireText(request: unknown, field: string, maxChars: number | undefined): string {
  const value = typeof request === 'object' && request !== null ? (request as Record<string, unknown>)[field] : undefined
  if (typeof value !== 'string' || value.trim() === '') throw invalidRequest(field)
  if (maxChars !== undefined && value.length > maxChars) throw invalidRequest(field)
  return value
}

function unauthenticated(reason: string): RemoteError<'space-chat/unauthenticated'> {
  return new RemoteError('space-chat/unauthenticated', `Space peer authentication required: ${reason}`, { reason })
}

function invalidRequest(reason: string): RemoteError<'space-chat/invalid-request'> {
  return new RemoteError('space-chat/invalid-request', `Chat request rejected: ${reason}.`, { reason })
}

export default SpaceChatController
