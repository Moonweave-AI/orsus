/**
 * Host controller of the chat page: channels, timelines, posting, card actions, and message-to-task conversion for
 * the signed-in Space member, under the `chatPage` Remote namespace.
 * @module @moonweaveai/dsh-experimental-client-ui-space-chat/chat/controller
 */

import { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/dsh-api-space-controller'
import type { HumanInboxItem } from '@moonweaveai/dsh-experimental-human-inbox'
import { BusError, type BusEnvelope, type BusTarget, type BusThread } from '@moonweaveai/dsh-experimental-agent-bus'
import type {} from '@moonweaveai/dsh-experimental-org'
import { ResidentId, type MemberRef } from '@moonweaveai/dsh-experimental-resident/types'
import {
  SpaceChatError, ChannelId, ChatMessageId, frameChatContext, groupCreator,
  type ChatChannel, type ChatContextMessage, type ChatDelivery, type ChatDirect, type ChatMessage,
  type ChatPreference as StoredPreference, type ChatSessionLink,
} from '@moonweaveai/dsh-experimental-space-chat'
import type { VerifiedSpaceMember } from '@moonweaveai/dsh-experimental-space-peer-auth'
import { SpaceStateError } from '@moonweaveai/dsh-space'
import { contentReferenceLink, parseContentReferenceLink } from '@moonweaveai/dsh-space/references'
import { Remote, RemoteError, TypertRemoteService, principalOf } from '@moonweaveai/dsh-typert-protocol'
import z from '@moonweaveai/schemastery'
import { CHAT_MAX_ATTACHMENTS, CHAT_MAX_ATTACHMENT_BYTES } from './types.ts'
import { channelReply } from './run-reply.ts'
import type {
  ChatAttachmentRequest, ChatFileInput, ChatReferencesRequest, ChatReferencesResult, ChatRefView, ChatCardView, ChatChannelList,
  ChatChannelView, ChatConvertRequest, ChatConvertResult, ChatCreateChannelRequest, ChatCreateGroupRequest, ChatGroupMemberRequest,
  ChatHandoffView, ChatLinkedSessionView, ChatLinkSessionRequest, ChatPreference, ChatPreferenceRequest,
  ChatAttentionView, ChatDeletedGroupView, ChatDetachResult, ChatEditMessageRequest, ChatGroupRequest, ChatMessageRequest, ChatPinRequest,
  ChatReactRequest, ChatReactionView,
  ChatSearchRequest, ChatSearchResult, ChatStopHandoffRequest, ChatStopRequest,
  ChatStopResult, ChatUpdateGroupRequest,
  ChatDeliveryView, ChatEscalateRequest, ChatFreezeRequest, ChatMarkReadRequest, ChatMarkReadResult, ChatMemberView,
  ChatMessageView, ChatPostRequest,
  ChatPostResult, ChatReassignRequest, ChatReassignResult, ChatFreezeResult, ChatEscalateResult, ChatTimeline,
  ChatTimelineRequest, ChatRunIdentity, ChatRunReply, ChatRunReplyRequest, ChatRunView,
  ChatContactView, ChatOpenDirectRequest, ChatWorkContext, ChatWorkContextRequest,
} from './types.ts'

/** Tunables of the chat page, set under `spaceChat` in the plugin configuration. */
export interface SpaceChatClientConfig {
  /** Most recent messages returned with one timeline. */
  messageLimit: number
  /** Longest message text, and longest freeze reason, in UTF-16 code units. */
  contentMaxChars: number
  /** Most recent messages quoted into a work Session started from a whole conversation. */
  workContextMessages: number
  /** Most quoted message text in one work Session draft, in UTF-16 code units. */
  workContextMaxChars: number
  /** Milliseconds between reads of the agent activity projection while an agent works in the open conversation. */
  agentStepPollMs: number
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
    readonly workContextMessages?: number | null
    readonly workContextMaxChars?: number | null
    readonly agentStepPollMs?: number | null
  } | null
}

/** Loader config validator. Absent fields use the defaults below. */
export const Config = z.object({
  spaceChat: z.object({
    messageLimit: z.number().step(1).min(1).default(200),
    contentMaxChars: z.number().step(1).min(1).default(4000),
    workContextMessages: z.number().step(1).min(1).max(200).default(20),
    // The ceiling keeps one draft below what a single message to a model can reasonably carry.
    workContextMaxChars: z.number().step(1).min(1).max(64_000).default(16_000),
    // The projection has no change feed, so the page polls; the floor keeps one open page from flooding the Host.
    agentStepPollMs: z.number().step(1).min(1000).default(4000),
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
    const actor = actorOf(member)
    const [channels, unread, preferences, latest, deleted] = await this.guard(() => [
      this.ctx.spaceChat.channels(actor), this.ctx.spaceChat.unreadCounts(actor),
      this.ctx.spaceChat.preferences(actor), this.ctx.spaceChat.latestMessages(actor), this.ctx.spaceChat.deletedGroups(actor),
    ] as const)
    signal.throwIfAborted()
    this.assertCurrentMember(member)
    const candidates = this.channelCandidates(member)
    const limits = this.ctx.spaceChat.groupLimits()
    const approvals = this.openApprovals(member)
    return {
      candidates,
      contacts: this.contacts(candidates, await this.guard(() => this.ctx.spaceChat.directs(actor))),
      generatedAt: new Date().getTime(),
      viewerId: member.principalId,
      maxGroupRecipients: limits.maxGroupRecipients,
      maxHandoffHops: limits.maxHandoffHops,
      agentStepPollMs: this.config.spaceChat.agentStepPollMs,
      groupRetentionDays: limits.groupRetentionDays,
      deleted: deleted.map((row): ChatDeletedGroupView => ({
        id: row.channel.id, name: row.name,
        deletedAt: row.deletedAt, restorableUntil: row.restorableUntil,
      })),
      channels: channels.map(channel => this.channelView(
        channel, member, unread.get(channel.id) ?? 0, preferences.get(channel.id), latest.get(channel.id), approvals,
      )),
    }
  }

  /**
   * Create a channel with the calling member and selected members of the same Space.
   * @param request - channel scope and optional additional resident or human members.
   * @param signal - cancels the call before the channel is stored.
   * @returns the created channel view.
   */
  @Remote
  async createChannel(request: ChatCreateChannelRequest, signal: AbortSignal): Promise<ChatChannelView> {
    signal.throwIfAborted()
    const member = this.authenticate()
    const scopeRef = requireText(request, 'scopeRef', this.config.spaceChat.contentMaxChars)
    const topic = request.topic
    if (topic !== undefined && (typeof topic !== 'string' || topic.trim().length > 200)) throw invalidRequest('topic')
    const scopeKind = request.scopeKind
    switch (scopeKind) {
      case 'space':
        if (scopeRef !== member.spaceId) throw invalidRequest('scopeRef')
        break
      case 'list':
      case 'project': {
        const page = this.ctx.spaceRegistry.getPage(scopeRef)
        if (page?.spaceId !== member.spaceId || page.lifecycle !== 'active') throw invalidRequest('scopeRef')
        if (scopeKind === 'project' && page.project === undefined) throw invalidRequest('scopeRef')
        if (scopeKind === 'list' && page.organizationRole !== 'collection') throw invalidRequest('scopeRef')
        this.ctx.spaceRegistry.assertPageAction(scopeRef, member.principalId, 'read')
        break
      }
      case 'group':
        if (!/^[a-z0-9][a-z0-9-]{0,31}$/.test(scopeRef)) throw invalidRequest('scopeRef')
        break
      case 'dm':
        break
      default:
        throw new RemoteError('gateway/bad-request', 'Invalid channel scopeKind.', {})
    }
    const candidates = this.channelCandidates(member)
    const getMembers = (ids: unknown, kind: ChatMemberView['kind']): MemberRef[] => {
      if (ids === undefined) return []
      if (!Array.isArray(ids) || !ids.every(id => typeof id === 'string')) throw invalidRequest('members')
      return [...new Set(ids)].map((id) => {
        if (!candidates.some(candidate => candidate.kind === kind && candidate.id === id)) throw invalidRequest('members')
        return kind === 'agent' ? { kind, resident: ResidentId(id) } : { kind, principal: id }
      })
    }
    const peers = [...getMembers(request.residentIds, 'agent'), ...getMembers(request.humanIds, 'human')]
    const peer = peers[0]
    if (scopeKind === 'dm' && (peers.length !== 1 || peer === undefined
      || scopeRef !== (peer.kind === 'agent' ? peer.resident : peer.principal))) {
      throw invalidRequest('scopeRef')
    }
    if (scopeKind === 'dm' && peer !== undefined) return this.direct(member, peer)
    const members = [actorOf(member), ...peers]
    if (scopeKind === 'group' && this.ctx.spaceChat.channels(actorOf(member))
      .some(channel => channel.scope.kind === scopeKind && channel.scope.ref === scopeRef)) {
      throw invalidRequest('scopeRef')
    }
    const created = await this.guard(() => this.ctx.spaceChat.createChannel({
      scope: { kind: scopeKind, ref: scopeRef },
      ...(topic === undefined ? {} : { topic: topic.trim() }),
      members,
    }))
    return this.channelView(created, member, 0)
  }

  /**
   * Find or create the calling member's direct message with one contact of the same Space.
   * @param request - the contact.
   * @param signal - cancels the call before a channel is stored.
   * @returns the conversation.
   */
  @Remote
  async openDirect(request: ChatOpenDirectRequest, signal: AbortSignal): Promise<ChatChannelView> {
    signal.throwIfAborted()
    const member = this.authenticate()
    const peerId = requireText(request, 'peerId', 256)
    const contact = this.channelCandidates(member)
      .find(candidate => candidate.id === peerId && candidate.kind === request.peerKind)
    if (contact === undefined) throw invalidRequest('peerId')
    return this.direct(member, contact.kind === 'agent'
      ? { kind: 'agent', resident: ResidentId(contact.id) } : { kind: 'human', principal: contact.id })
  }


  /**
   * Create a group of 2 to the configured cap of recipients, each from the caller's Space, with a stated outcome and a
   * lead agent.
   * @param request - name, outcome, lead resident id, and recipients.
   * @param signal - cancels the call before the group is stored.
   * @returns the created group.
   */
  @Remote
  async createGroup(request: ChatCreateGroupRequest, signal: AbortSignal): Promise<ChatChannelView> {
    signal.throwIfAborted()
    const member = this.authenticate()
    const name = requireText(request, 'name', 80)
    const outcome = requireText(request, 'outcome', 280)
    const leadId = requireText(request, 'leadId', 256)
    if (!Array.isArray(request.members)) throw invalidRequest('members')
    const members = request.members.map(row => this.candidateRef(member, row))
    const created = await this.guard(() => this.ctx.spaceChat.createGroup(
      actorOf(member), { name, outcome, lead: ResidentId(leadId), members },
    ))
    return this.channelView(created, member, 0)
  }

  /**
   * Change a group's name, outcome, lead agent, reply mode, or handoff cap.
   * @param request - group and the fields to replace.
   * @param signal - cancels the call before the change is stored.
   * @returns the group after the change.
   */
  @Remote
  async updateGroup(request: ChatUpdateGroupRequest, signal: AbortSignal): Promise<ChatChannelView> {
    signal.throwIfAborted()
    const member = this.authenticate()
    const channelId = ChannelId(requireText(request, 'channelId', undefined))
    const field = (key: 'name' | 'outcome' | 'leadId', max: number): string | undefined =>
      request[key] === undefined ? undefined : requireText(request, key, max)
    const name = field('name', 80)
    const outcome = field('outcome', 280)
    const leadId = field('leadId', 256)
    const { replyMode, maxHops } = request
    // oxlint-disable-next-line typescript/no-unnecessary-condition -- Remote callers can submit untyped JSON.
    if (replyMode !== undefined && replyMode !== 'lead' && replyMode !== 'mention') throw invalidRequest('replyMode')
    if (maxHops !== undefined && typeof maxHops !== 'number') throw invalidRequest('maxHops')
    const updated = await this.guard(() => this.ctx.spaceChat.updateGroup(channelId, {
      ...(name === undefined ? {} : { name }), ...(outcome === undefined ? {} : { outcome }),
      ...(leadId === undefined ? {} : { lead: ResidentId(leadId) }),
      ...(replyMode === undefined ? {} : { replyMode }), ...(maxHops === undefined ? {} : { maxHops }),
    }, actorOf(member)))
    return this.channelView(updated, member, this.ctx.spaceChat.unreadCounts(actorOf(member)).get(updated.id) ?? 0)
  }

  /**
   * Add a person or agent of the caller's Space to a group.
   * @param request - group and member.
   * @param signal - cancels the call before the member is stored.
   * @returns the group after the change.
   */
  @Remote
  async addMember(request: ChatGroupMemberRequest, signal: AbortSignal): Promise<ChatChannelView> {
    signal.throwIfAborted()
    const member = this.authenticate()
    const channelId = ChannelId(requireText(request, 'channelId', undefined))
    const ref = this.candidateRef(member, request.member)
    const updated = await this.guard(() => this.ctx.spaceChat.addMember(channelId, ref, actorOf(member)))
    return this.channelView(updated, member, this.ctx.spaceChat.unreadCounts(actorOf(member)).get(updated.id) ?? 0)
  }

  /**
   * Remove a member from a group and freeze the open handoffs that involved them. The lead and the third-to-last
   * member stay.
   * @param request - group and member.
   * @param signal - cancels the call before the removal is stored.
   * @returns the group after the change and how many handoffs were frozen.
   */
  @Remote
  async removeMember(request: ChatGroupMemberRequest, signal: AbortSignal): Promise<ChatDetachResult> {
    signal.throwIfAborted()
    const member = this.authenticate()
    const channelId = ChannelId(requireText(request, 'channelId', undefined))
    const kind = (request.member as { kind?: unknown } | null)?.kind
    const id = (request.member as { id?: unknown } | null)?.id
    if ((kind !== 'agent' && kind !== 'human') || typeof id !== 'string' || id === '') throw invalidRequest('member')
    const ref: MemberRef = kind === 'agent' ? { kind, resident: ResidentId(id) } : { kind, principal: id }
    const removed = await this.guard(() => this.ctx.spaceChat.removeMember(channelId, ref, actorOf(member)))
    return this.detachView(removed, member)
  }

  /**
   * Leave a group. The history up to leaving stays readable and nothing new arrives.
   * @param request - the group.
   * @param signal - cancels the call before the member is removed.
   * @returns the read-only group and how many handoffs were frozen.
   */
  @Remote
  async leaveGroup(request: ChatGroupRequest, signal: AbortSignal): Promise<ChatDetachResult> {
    signal.throwIfAborted()
    const member = this.authenticate()
    const left = await this.guard(() => this.ctx.spaceChat.leaveGroup(ChannelId(requireText(request, 'channelId', undefined)), actorOf(member)))
    return this.detachView(left, member)
  }

  /**
   * Delete a group its creator made. It leaves every member's list and can be restored until the retention ends.
   * @param request - the group.
   * @param signal - cancels the call before the group is deleted.
   * @returns the deletion time.
   */
  @Remote
  async deleteGroup(request: ChatGroupRequest, signal: AbortSignal): Promise<{ readonly deletedAt: number }> {
    signal.throwIfAborted()
    const member = this.authenticate()
    const deleted = await this.guard(() => this.ctx.spaceChat.deleteGroup(ChannelId(requireText(request, 'channelId', undefined)), actorOf(member)))
    return { deletedAt: deleted.deletedAt }
  }

  /**
   * Restore a deleted group its creator made, while its retention lasts.
   * @param request - the group.
   * @param signal - cancels the call before the group is restored.
   * @returns the restored group.
   */
  @Remote
  async restoreGroup(request: ChatGroupRequest, signal: AbortSignal): Promise<ChatChannelView> {
    signal.throwIfAborted()
    const member = this.authenticate()
    const restored = await this.guard(() => this.ctx.spaceChat.restoreGroup(ChannelId(requireText(request, 'channelId', undefined)), actorOf(member)))
    return this.channelView(restored, member, this.ctx.spaceChat.unreadCounts(actorOf(member)).get(restored.id) ?? 0)
  }

  /**
   * Replace the text of the calling member's own message. Earlier text is kept in the stored edit history.
   * @param request - message and new text.
   * @param signal - cancels the call before the edit is stored.
   * @returns the edited message.
   */
  @Remote
  async editMessage(request: ChatEditMessageRequest, signal: AbortSignal): Promise<ChatMessageView> {
    signal.throwIfAborted()
    const member = this.authenticate()
    const content = request.content
    if (typeof content !== 'string' || content.length > this.config.spaceChat.contentMaxChars) throw invalidRequest('content')
    const edited = await this.guard(() => this.ctx.spaceChat.editMessage(ChatMessageId(requireText(request, 'messageId', undefined)), content, actorOf(member)))
    return this.actedMessage(edited, member)
  }

  /**
   * Delete a message of the member's own, or any message of a group the member created. A tombstone replaces it.
   * @param request - the message.
   * @param signal - cancels the call before the deletion is stored.
   * @returns the tombstone.
   */
  @Remote
  async deleteMessage(request: ChatMessageRequest, signal: AbortSignal): Promise<ChatMessageView> {
    signal.throwIfAborted()
    const member = this.authenticate()
    const deleted = await this.guard(() => this.ctx.spaceChat.deleteMessage(ChatMessageId(requireText(request, 'messageId', undefined)), actorOf(member)))
    return this.actedMessage(deleted, member)
  }

  /**
   * Undo a message deletion made by the member, or by anyone in a group the member created.
   * @param request - the deleted message.
   * @param signal - cancels the call before the restore is stored.
   * @returns the restored message.
   */
  @Remote
  async restoreMessage(request: ChatMessageRequest, signal: AbortSignal): Promise<ChatMessageView> {
    signal.throwIfAborted()
    const member = this.authenticate()
    const restored = await this.guard(() => this.ctx.spaceChat.restoreMessage(ChatMessageId(requireText(request, 'messageId', undefined)), actorOf(member)))
    return this.actedMessage(restored, member)
  }

  /**
   * Add the member's reaction to a message, or remove it when it exists.
   * @param request - message and one emoji.
   * @param signal - cancels the call before the reaction is stored.
   * @returns the message after the change.
   */
  @Remote
  async reactMessage(request: ChatReactRequest, signal: AbortSignal): Promise<ChatMessageView> {
    signal.throwIfAborted()
    const member = this.authenticate()
    const emoji = requireText(request, 'emoji', 64)
    const reacted = await this.guard(() => this.ctx.spaceChat.toggleReaction(ChatMessageId(requireText(request, 'messageId', undefined)), emoji, actorOf(member)))
    return this.actedMessage(reacted, member)
  }

  /**
   * Pin or unpin a message for everyone in the conversation.
   * @param request - message and target state.
   * @param signal - cancels the call before the pin is stored.
   * @returns the message after the change.
   */
  @Remote
  async pinMessage(request: ChatPinRequest, signal: AbortSignal): Promise<ChatMessageView> {
    signal.throwIfAborted()
    const member = this.authenticate()
    if (typeof request.pinned !== 'boolean') throw invalidRequest('pinned')
    const pinned = await this.guard(() => this.ctx.spaceChat.setPinned(ChatMessageId(requireText(request, 'messageId', undefined)), request.pinned, actorOf(member)))
    return this.actedMessage(pinned, member)
  }

  /**
   * Pin, unpin, hide, unhide, mute, or unmute a conversation for the caller only.
   * @param request - conversation and the flags to change.
   * @param signal - cancels the call before the preference is stored.
   * @returns the stored flags.
   */
  @Remote
  async setPreference(request: ChatPreferenceRequest, signal: AbortSignal): Promise<ChatPreference> {
    signal.throwIfAborted()
    const member = this.authenticate()
    const channelId = ChannelId(requireText(request, 'channelId', undefined))
    const flags = { pinned: request.pinned, hidden: request.hidden, muted: request.muted }
    if (Object.values(flags).some(value => value !== undefined && typeof value !== 'boolean')) throw invalidRequest('preference')
    const stored = await this.guard(() => this.ctx.spaceChat.setPreference(channelId, {
      ...(flags.pinned === undefined ? {} : { pinned: flags.pinned }), ...(flags.hidden === undefined ? {} : { hidden: flags.hidden }),
      ...(flags.muted === undefined ? {} : { muted: flags.muted }),
    }, actorOf(member)))
    return { pinned: stored.pinned, hidden: stored.hidden, muted: stored.muted === true }
  }

  /**
   * Cancel the running turns of one agent, or of every agent, in a conversation. A new turn the member starts later is
   * unaffected.
   * @param request - conversation and optional resident.
   * @param signal - cancels the call before agents are cancelled.
   * @returns the agents whose turn was running.
   */
  @Remote
  async stopAgents(request: ChatStopRequest, signal: AbortSignal): Promise<ChatStopResult> {
    signal.throwIfAborted()
    const member = this.authenticate()
    const channelId = ChannelId(requireText(request, 'channelId', undefined))
    const residentId = request.residentId === undefined ? undefined : ResidentId(requireText(request, 'residentId', 256))
    const stopped = await this.guard(() => this.ctx.spaceChat.stopAgents(channelId, actorOf(member), residentId))
    return { stopped: stopped.map(resident => this.memberView({ kind: 'agent', resident })) }
  }

  /**
   * Freeze one agent-to-agent exchange shown in a group.
   * @param request - group and exchange thread.
   * @param signal - cancels the call before the freeze.
   * @returns the thread id and its state.
   */
  @Remote
  async stopHandoff(request: ChatStopHandoffRequest, signal: AbortSignal): Promise<ChatFreezeResult> {
    signal.throwIfAborted()
    const member = this.authenticate()
    const channelId = ChannelId(requireText(request, 'channelId', undefined))
    const threadId = requireText(request, 'threadId', 256)
    const thread = await this.guard(() => this.ctx.spaceChat.stopHandoff(channelId, threadId, actorOf(member)))
    return { threadId: thread.id, threadState: thread.state }
  }

  /**
   * Record a work Session the calling member started from a conversation they belong to.
   * @param request - conversation and Session id.
   * @param signal - cancels the call before the link is stored.
   * @returns the stored link.
   */
  @Remote
  async linkSession(request: ChatLinkSessionRequest, signal: AbortSignal): Promise<ChatLinkedSessionView> {
    signal.throwIfAborted()
    const member = this.authenticate()
    const channelId = ChannelId(requireText(request, 'channelId', undefined))
    const sessionId = requireText(request, 'sessionId', 256)
    return this.sessionView(await this.guard(() => this.ctx.spaceChat.linkSession(channelId, sessionId, actorOf(member))))
  }

  /**
   * Find messages of every conversation the calling member belongs to, or of one of them. Each call returns the newest
   * matches below the cursor; pass `next` as `before` to read older ones.
   * @param request - query of 2 to 200 characters matched case-insensitively, optional conversation, optional cursor.
   * @param signal - cancels the search.
   * @returns one page of matches, newest first, and the cursor of the next page when more matched.
   */
  @Remote
  async searchMessages(request: ChatSearchRequest, signal: AbortSignal): Promise<ChatSearchResult> {
    signal.throwIfAborted()
    const member = this.authenticate()
    const actor = actorOf(member)
    const query = requireText(request, 'query', 200).trim().toLowerCase()
    if (query.length < 2) throw invalidRequest('query')
    const scope = request.channelId === undefined ? undefined : ChannelId(requireText(request, 'channelId', undefined))
    const before = request.before
    if (before !== undefined && (typeof before.createdAt !== 'number' || typeof before.messageId !== 'string')) throw invalidRequest('before')
    if (scope !== undefined) this.readableChannel(scope, member)
    const hits: (ChatSearchResult['items'][number])[] = []
    for (const channel of await this.guard(() => this.ctx.spaceChat.channels(actor))) {
      if (scope !== undefined && channel.id !== scope) continue
      const view = this.channelView(channel, member, 0)
      for (const message of await this.guard(() => this.ctx.spaceChat.messages(channel.id, actor))) {
        if (before !== undefined && !olderThan(message, before)) continue
        const text = message.content.replace(/@agent:(\S+)/g, (token, id: string) =>
          view.members.find(row => row.kind === 'agent' && row.id === id) === undefined ? token : `@${this.memberView({ kind: 'agent', resident: ResidentId(id) }).name}`)
        const at = text.toLowerCase().indexOf(query)
        if (at === -1) continue
        hits.push({
          channelId: channel.id, channelName: view.name, messageId: message.id, author: this.memberView(message.author),
          snippet: text.slice(Math.max(0, at - 40), at + 80), createdAt: message.createdAt,
        })
      }
    }
    signal.throwIfAborted()
    this.assertCurrentMember(member)
    const ordered = hits.sort((left, right) => right.createdAt - left.createdAt || right.messageId.localeCompare(left.messageId))
    const items = ordered.slice(0, SEARCH_LIMIT)
    const last = items.at(-1)
    return ordered.length > SEARCH_LIMIT && last !== undefined
      ? { items, hasMore: true, next: { createdAt: last.createdAt, messageId: last.messageId } }
      : { items, hasMore: false }
  }

  /**
   * Quote messages of a conversation the calling member belongs to, as draft text for a new work Session. Nothing is
   * sent to a model here: the member reviews the draft and sends it, which logs it as their message in that Session.
   * Attachments and content references are not quoted.
   * @param request - the conversation, and optionally one message of it.
   * @param signal - cancels the read.
   * @returns the draft text, naming the source channel and message ids.
   */
  @Remote
  async workContext(request: ChatWorkContextRequest, signal: AbortSignal): Promise<ChatWorkContext> {
    signal.throwIfAborted()
    const member = this.authenticate()
    const channel = this.readableChannel(ChannelId(requireText(request, 'channelId', undefined)), member)
    const messageId = request.messageId === undefined ? undefined : requireText(request, 'messageId', 256)
    const stored = await this.guard(() => this.ctx.spaceChat.messages(channel.id, actorOf(member)))
    signal.throwIfAborted()
    this.assertCurrentMember(member)
    const selected = messageId === undefined ? stored.slice(-this.config.spaceChat.workContextMessages)
      : stored.filter(message => message.id === messageId)
    if (messageId !== undefined && selected.length === 0) throw invalidRequest('messageId')
    const quoted = this.quote(selected)
    const view = this.channelView(channel, member, 0)
    const first = quoted[0]
    const omittedEarlier = first === undefined ? 0 : stored.findIndex(message => message.id === first.messageId)
    return { prompt: `${frameChatContext({ channelId: channel.id, kind: view.kind, name: view.name, omittedEarlier }, quoted)}\n\n` }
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
    const channel = this.readableChannel(ChannelId(requireText(request, 'channelId', undefined)), member)
    const [stored, unread, handoffs, preference, links] = await this.guard(() => [
      this.ctx.spaceChat.messages(channel.id, actor),
      this.ctx.spaceChat.unreadCounts(actor).get(channel.id) ?? 0,
      this.ctx.spaceChat.handoffs(channel.id, actor),
      this.ctx.spaceChat.preferences(actor).get(channel.id),
      this.ctx.spaceChat.sessionLinks(channel.id, actor),
    ] as const)
    const messages = stored.slice(-this.config.spaceChat.messageLimit)
    const projected = channel.projectionOf === undefined ? new Map<string, Projected>() : this.projected(channel)
    const references = new Map<string, ChatRefView | undefined>()
    const visible: ChatMessageView[] = []
    for (const message of messages) {
      const candidates: ChatRefView[] = []
      for (const url of message.referenceUrls ?? []) {
        signal.throwIfAborted()
        if (!references.has(url)) references.set(url, await this.visibleContentReference(url, member))
        const reference = references.get(url)
        if (reference !== undefined) candidates.push(reference)
      }
      visible.push(this.messageView(message, projected, member, candidates, channel))
    }
    signal.throwIfAborted()
    this.assertCurrentMember(member)
    return {
      generatedAt: new Date().getTime(),
      channel: this.channelView(channel, member, unread, preference, stored.at(-1)),
      messages: visible,
      truncated: stored.length > messages.length,
      sessions: links.map(link => this.sessionView(link)),
      attention: this.attention(channel, member),
      handoffs: handoffs.map((handoff): ChatHandoffView => ({
        threadId: handoff.threadId, state: handoff.state, hops: handoff.hops,
        from: this.memberView({ kind: 'agent', resident: handoff.from }), to: this.memberView({ kind: 'agent', resident: handoff.to }),
      })),
    }
  }

  /**
   * Read the reply belonging to one delivered channel message and named resident Session.
   * @param request - channel, message, and Session.
   * @param signal - cancels the read.
   * @returns only the completed assistant output authorized for this channel message.
   */
  @Remote
  async getRunReply(request: ChatRunReplyRequest, signal: AbortSignal): Promise<ChatRunReply> {
    signal.throwIfAborted()
    const member = this.authenticate()
    const messageId = requireText(request, 'messageId', undefined)
    const { sessionId, run: admitted } = this.runTarget(request, messageId, member)
    if (admitted.scopedReply !== true) return { status: 'unavailable' }
    const persistence = this.ctx.get('sessionPersistence')
    if (persistence === undefined) return { status: 'unavailable' }
    await using handle = await persistence.open(sessionId, 'read', { signal })
    const { events } = await handle.read(0, undefined, { signal })
    signal.throwIfAborted()
    this.assertCurrentMember(member)
    const { run } = this.runTarget(request, messageId, member)
    const reply = channelReply(events, request, run.resident.id)
    return reply.status === 'pending' && run.frozenReason !== undefined ? { status: 'unavailable' } : reply
  }

  /**
   * Advance the verified member's read position through an existing message in their channel.
   * @param request - channel and most recent delivered message.
   * @param signal - cancels the call before the position is stored.
   * @returns unread count after acknowledgment.
   */
  @Remote
  async markRead(request: ChatMarkReadRequest, signal: AbortSignal): Promise<ChatMarkReadResult> {
    signal.throwIfAborted()
    const admitted = this.authenticate()
    const actor = actorOf(admitted)
    const channelId = ChannelId(requireText(request, 'channelId', undefined))
    const through = ChatMessageId(requireText(request, 'throughMessageId', undefined))
    this.readableChannel(channelId, admitted)
    const unreadCount = await this.guard(() => this.ctx.spaceChat.markRead(channelId, through, actor, () => {
      signal.throwIfAborted()
      this.assertCurrentMember(admitted)
    }))
    return { unreadCount }
  }

  /**
   * Discover readable Space content that can be referenced in this channel.
   * @param request - channel and search query.
   * @param signal - cancels the search.
   * @returns current readable file, page, and bound Session candidates, and the Space's agents that match.
   */
  @Remote
  async listReferences(request: ChatReferencesRequest, signal: AbortSignal): Promise<ChatReferencesResult> {
    signal.throwIfAborted()
    const member = this.authenticate()
    this.readableChannel(ChannelId(requireText(request, 'channelId', undefined)), member)
    if (typeof request.query !== 'string' || request.query.length > 256) throw invalidRequest('query')
    const space = this.ctx.get('spaceController')
    if (space === undefined) throw invalidRequest('references')
    const result = await space.referenceCandidates({ query: request.query, actorId: member.principalId, spaceId: member.spaceId })
    signal.throwIfAborted()
    this.assertCurrentMember(member)
    const needle = request.query.trim().toLowerCase()
    return {
      items: result.candidates.flatMap(candidate => candidate.kind === 'project' ? [] : [{
        url: candidate.url, label: candidate.label, kind: candidate.kind === 'session' ? 'session' : 'file',
      }]),
      agents: this.channelCandidates(member).filter(row => row.kind === 'agent' && row.name.toLowerCase().includes(needle))
        .slice(0, REFERENCE_AGENT_LIMIT),
    }
  }

  /**
   * Return a file stored with a message visible to this channel member.
   * @param request - channel, message, and attachment identities.
   * @param signal - cancels the read.
   * @returns the selected bytes and their file metadata.
   */
  @Remote
  async getAttachment(request: ChatAttachmentRequest, signal: AbortSignal): Promise<ChatFileInput> {
    signal.throwIfAborted()
    const member = this.authenticate()
    const channel = this.readableChannel(ChannelId(requireText(request, 'channelId', undefined)), member)
    const messageId = requireText(request, 'messageId', undefined)
    const attachmentId = requireText(request, 'attachmentId', undefined)
    const messages = await this.guard(() => this.ctx.spaceChat.messages(channel.id, actorOf(member)))
    const attachment = messages.find(item => item.id === messageId)?.attachments?.find(item => item.id === attachmentId)
    signal.throwIfAborted()
    this.assertCurrentMember(member)
    if (attachment === undefined) throw invalidRequest('attachment')
    return { fileName: attachment.fileName, mediaType: attachment.mediaType, data: attachment.data }
  }

  /**
   * Post a message as the calling member. The message is stored even when a resident delivery fails; every
   * resident's outcome is in the result and none is dropped.
   * @param request - channel, text, selected files, and optional reply or content references.
   * @param signal - cancels the call before the message is stored.
   * @returns the stored message and per-resident delivery results.
   */
  @Remote
  async post(request: ChatPostRequest, signal: AbortSignal): Promise<ChatPostResult> {
    signal.throwIfAborted()
    const member = this.authenticate()
    const channel = ChannelId(requireText(request, 'channelId', undefined))
    const actor = actorOf(member)
    const attachments = selectedFiles(request.attachments)
    const urls = request.references ?? []
    if (!Array.isArray(urls) || urls.length > CHAT_MAX_ATTACHMENTS || urls.some(url => typeof url !== 'string' || url.length > 4096)) {
      throw invalidRequest('references')
    }
    const content = request.content
    if (typeof content !== 'string' || content.length > this.config.spaceChat.contentMaxChars
      || (content.trim() === '' && attachments.length === 0 && urls.length === 0)) throw invalidRequest('content')
    this.readableChannel(channel, member)
    const references: ChatRefView[] = []
    for (const url of new Set<string>(urls)) {
      const reference = await this.visibleContentReference(url, member)
      if (reference === undefined) throw invalidRequest('references')
      references.push(reference)
    }
    const route = this.residentIds(request.route, member)
    const agentRefs = this.residentIds(request.agentRefs, member)
    const reply = request.replyTo === undefined ? undefined : requireText(request, 'replyTo', 256)
    if (reply !== undefined) {
      const messages = await this.guard(() => this.ctx.spaceChat.messages(channel, actor))
      if (!messages.some(message => message.id === reply)) throw invalidRequest('replyTo')
      signal.throwIfAborted()
    }
    signal.throwIfAborted()
    this.assertCurrentMember(member)
    const posted = await this.guard(() => this.ctx.spaceChat.postMessage(actor, {
      channelId: channel, content,
      ...(reply === undefined && agentRefs.length === 0 ? {} : { refs: [
        ...(reply === undefined ? [] : [{ kind: 'message' as const, id: reply }]),
        ...agentRefs.map(id => ({ kind: 'agent' as const, id })),
      ] }),
      ...(route.length === 0 ? {} : { route }),
      ...(attachments.length === 0 ? {} : { attachments }),
      ...(references.length === 0 ? {} : { referenceUrls: references.map(reference => reference.id) }),
    }))
    return {
      message: this.messageView(posted.message, new Map(), member, references, this.readableChannel(channel, member)),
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
    if (request.run !== undefined) {
      const { channel, run } = this.operableRun(request.run, messageId, member)
      if (run.frozenReason !== undefined || run.resident.id === residentId) throw invalidRequest('residentId')
      const target = this.ctx.residents.get(owner.resident)
      if (target?.charter.personaPage.spaceId !== member.spaceId
        || !channel.members.some(item => item.kind === 'agent' && item.resident === target.id)) throw invalidRequest('residentId')
      this.ctx.spaceRegistry.assertPageAction(target.charter.personaPage.pageId, member.principalId, 'write')
      const delivery = await this.guard(() => this.ctx.spaceChat.handoffRun(ChatMessageId(messageId), target.id, actorOf(member)))
      return { taskWrite: 'channel', delivery: this.deliveryView(delivery) }
    }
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
    if (request.run !== undefined) {
      const { run, sessionId } = this.operableRun(request.run, messageId, member)
      const controls = this.ctx.get('residentControls')
      if (controls === undefined) throw invalidRequest('run')
      await controls.freezeThread({ sessionId, residentId: ResidentId(run.resident.id), reason })
      return { threadId: sessionId, threadState: 'frozen' }
    }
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
    if (request.run !== undefined) {
      const { channel, run, sessionId, message } = this.operableRun(request.run, messageId, member)
      const controls = this.ctx.get('residentControls')
      const inbox = this.ctx.get('humanInbox')
      if (controls === undefined || inbox === undefined || run.frozenReason !== undefined) throw invalidRequest('run')
      const approved = await controls.escalationRecipients(ResidentId(run.resident.id))
      signal.throwIfAborted()
      this.assertCurrentMember(member)
      this.operableRun(request.run, messageId, member)
      const active = this.ctx.spaceRegistry.listMembers(member.spaceId)
      const target = approved.find(id => id !== member.principalId
        && active.some(row => row.principalId === id && row.status === 'active')
        && channel.members.some(row => row.kind === 'human' && row.principal === id))
      if (target === undefined) throw new RemoteError('space-chat/rejected', 'No eligible channel supervisor.', {
        source: 'chat', code: 'no-channel-supervisor',
      })
      const receipt = await inbox.postSystemAlert({
        source: 'space-chat', incidentId: JSON.stringify([messageId, sessionId]), to: [target],
        title: `Channel review requested: ${this.channelView(channel, member, 0).name}`,
        body: `Review the channel request sent to ${run.resident.name}.\n\n${message.content}`,
        basis: { trigger: `chat:${messageId}` },
      })
      return { threadId: sessionId, threadState: 'open', target: receipt.item.to.map(id => this.memberView({ kind: 'human', principal: id }).name).join(', ') }
    }
    const receipt = await this.guard(() => this.ctx.spaceChat.escalate(ChatMessageId(messageId), actorOf(member)))
    const target = receipt.disposition === 'escalated' ? this.memberView(receipt.target).name : this.targetName(receipt.envelope.to)
    return { threadId: receipt.thread.id, threadState: receipt.thread.state, target }
  }

  /** Resident ids named by a request, each an active agent of the viewer's Space. */
  private residentIds(value: unknown, viewer: VerifiedSpaceMember): readonly ResidentId[] {
    if (value === undefined) return []
    if (!Array.isArray(value) || value.length > MAX_REQUEST_AGENTS || !value.every(id => typeof id === 'string')) throw invalidRequest('agents')
    const agents = new Set(this.channelCandidates(viewer).filter(row => row.kind === 'agent').map(row => row.id))
    return [...new Set<string>(value)].map((id) => {
      if (!agents.has(id)) throw invalidRequest('agents')
      return ResidentId(id)
    })
  }

  /** Open tool approvals addressed to the viewer, by the Session each one waits in. */
  private openApprovals(viewer: VerifiedSpaceMember): ReadonlyMap<string, HumanInboxItem> {
    const found = new Map<string, HumanInboxItem>()
    const inbox = this.ctx.get('humanInbox')
    if (inbox === undefined) return found
    for (const item of inbox.list(viewer.principalId, undefined, { limit: OPEN_APPROVAL_LIMIT, states: ['open'] }).items) {
      if (item.kind === 'approval' && item.toolCall !== undefined) found.set(item.toolCall.sessionId, item)
    }
    return found
  }

  /** The `chat:` thread Session of one channel member agent. */
  private threadSession(resident: ResidentId, channelId: string): string | undefined {
    return this.ctx.residents.threads(resident).find(thread => thread.topicKey === `chat:${channelId}`)?.sessionId
  }

  private detachView(
    result: { readonly channel: ChatChannel; readonly cancelled: readonly unknown[] }, viewer: VerifiedSpaceMember,
  ): ChatDetachResult {
    return {
      channel: this.channelView(result.channel, viewer, this.ctx.spaceChat.unreadCounts(actorOf(viewer)).get(result.channel.id) ?? 0),
      cancelledHandoffs: result.cancelled.length,
    }
  }

  private actedMessage(message: ChatMessage, viewer: VerifiedSpaceMember): ChatMessageView {
    return this.messageView(message, new Map(), viewer, [], this.readableChannel(message.channelId, viewer))
  }

  private channelCandidates(viewer: VerifiedSpaceMember): ChatMemberView[] {
    const people = this.ctx.spaceRegistry.listMembers(viewer.spaceId).flatMap((member): ChatMemberView[] => {
      if (member.principalId === viewer.principalId || member.status !== 'active') return []
      const principal = this.ctx.spaceRegistry.getPrincipal(member.principalId)
      if (principal?.kind !== 'local-user' && principal?.kind !== 'account') return []
      return [{ kind: 'human', id: principal.id, name: principal.displayName }]
    })
    const residents = this.ctx.residents.list().filter(resident =>
      resident.state !== 'archived' && resident.charter.personaPage.spaceId === viewer.spaceId)
      .map(resident => this.memberView({ kind: 'agent', resident: resident.id }))
    return [...people, ...residents]
  }

  private contacts(candidates: readonly ChatMemberView[], directs: readonly ChatDirect[]): readonly ChatContactView[] {
    const current = new Map(directs.map(direct => [
      direct.peer.kind === 'agent' ? `agent:${direct.peer.resident}` : `human:${direct.peer.principal}`, direct.channel.id,
    ]))
    return [...candidates.filter(row => row.kind === 'agent'), ...candidates.filter(row => row.kind === 'human')].map((row) => {
      const channelId = current.get(`${row.kind}:${row.id}`)
      return channelId === undefined ? { member: row } : { member: row, channelId }
    })
  }

  private async direct(member: VerifiedSpaceMember, peer: MemberRef): Promise<ChatChannelView> {
    const actor = actorOf(member)
    const channel = await this.guard(() => this.ctx.spaceChat.openDirect(actor, peer))
    return this.channelView(channel, member, this.ctx.spaceChat.unreadCounts(actor).get(channel.id) ?? 0)
  }

  /** Keeps the newest messages that fit the quotation limit; a single oversized message is cut to it. */
  private quote(messages: readonly ChatMessage[]): readonly ChatContextMessage[] {
    const quoted: ChatContextMessage[] = []
    let room = this.config.spaceChat.workContextMaxChars
    for (const message of messages.toReversed()) {
      const fits = message.content.length <= room
      if (!fits && quoted.length > 0) break
      const { kind, name } = this.memberView(message.author)
      quoted.unshift({
        messageId: message.id, author: { kind, name }, createdAt: message.createdAt,
        content: fits ? message.content : message.content.slice(0, room), ...(fits ? {} : { truncated: true as const }),
      })
      room -= message.content.length
      if (!fits) break
    }
    return quoted
  }

  private authenticate(): VerifiedSpaceMember {
    const invocation = this.ctx.invocation
    if (invocation === undefined) throw unauthenticated('invocation context is missing')
    const member = this.ctx.verifiedSpaceMember(invocation.peer)
    if (member === undefined) throw unauthenticated('authenticated Space member peer is required')
    return member
  }

  private assertCurrentMember(admitted: VerifiedSpaceMember): void {
    const current = this.authenticate()
    if (current.principalId !== admitted.principalId || current.spaceId !== admitted.spaceId) {
      throw unauthenticated('authenticated Space member peer changed')
    }
  }

  private readableChannel(id: ReturnType<typeof ChannelId>, member: VerifiedSpaceMember): ChatChannel {
    const channel = this.ctx.spaceChat.channel(id, actorOf(member))
    if (channel === undefined) {
      throw new RemoteError('space-chat/rejected', 'The channel does not exist or you are not a member.', { source: 'chat', code: 'channel-not-found' })
    }
    return channel
  }

  private async visibleContentReference(url: string, viewer: VerifiedSpaceMember): Promise<ChatRefView | undefined> {
    const target = parseContentReferenceLink(url)
    const space = this.ctx.get('spaceController')
    if (target === null || space === undefined || contentReferenceLink(target) !== url) return undefined
    if (target.type === 'session') {
      const bound = this.ctx.spaceRegistry.sessionBindings(viewer.principalId)
        .some(binding => binding.sessionId === target.sessionId && binding.spaceId === viewer.spaceId)
      if (!bound) return undefined
    } else if (target.spaceId !== viewer.spaceId) return undefined
    try {
      const resolved = await space.resolveContentReference({ actorId: viewer.principalId, reference: target })
      return { kind: 'reference', id: resolved.url, label: resolved.title }
    } catch (error) {
      if (error instanceof RemoteError && error.code === 'space-reference/unavailable') return undefined
      throw error
    }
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

  /** Resolve a request member against the Space directory, so only people and agents the caller can see are added. */
  private candidateRef(viewer: VerifiedSpaceMember, row: unknown): MemberRef {
    const kind = (row as { kind?: unknown } | null)?.kind
    const id = (row as { id?: unknown } | null)?.id
    if ((kind !== 'agent' && kind !== 'human') || typeof id !== 'string'
      || !this.channelCandidates(viewer).some(candidate => candidate.kind === kind && candidate.id === id)) throw invalidRequest('members')
    return kind === 'agent' ? { kind, resident: ResidentId(id) } : { kind, principal: id }
  }

  private sessionView(link: ChatSessionLink): ChatLinkedSessionView {
    return { sessionId: link.sessionId, linkedAt: link.linkedAt, by: this.memberView(link.linkedBy) }
  }

  private needsYou(channel: ChatChannel, viewer: VerifiedSpaceMember, approvals: ReadonlyMap<string, HumanInboxItem>): boolean {
    const actor = actorOf(viewer)
    if (this.ctx.spaceChat.handoffs(channel.id, actor).some(handoff => handoff.state === 'needs-you' || handoff.state === 'capped')) return true
    if (this.pendingApprovals(channel, approvals).length > 0) return true
    const controls = this.ctx.get('residentControls')
    return controls !== undefined && channel.members.some(member => member.kind === 'agent' && controls.frozenThreads(member.resident)
      .some(frozen => this.ctx.residents.threads(member.resident)
        .some(thread => thread.sessionId === frozen.sessionId && thread.topicKey === `chat:${channel.id}`)))
  }

  /** Open approvals waiting in a Session that one of the channel's agents holds for this channel. */
  private pendingApprovals(
    channel: ChatChannel, approvals: ReadonlyMap<string, HumanInboxItem>,
  ): readonly { readonly resident: ResidentId; readonly item: HumanInboxItem }[] {
    return channel.members.flatMap((member) => {
      if (member.kind !== 'agent') return []
      const session = this.threadSession(member.resident, channel.id)
      const item = session === undefined ? undefined : approvals.get(session)
      return item === undefined ? [] : [{ resident: member.resident, item }]
    })
  }

  /** The group's agents that wait on this viewer, each with a way to reach the decision outside the group. */
  private attention(channel: ChatChannel, viewer: VerifiedSpaceMember): readonly ChatAttentionView[] {
    if (channel.group === undefined) return []
    const directs = this.ctx.spaceChat.directs(actorOf(viewer))
    return this.pendingApprovals(channel, this.openApprovals(viewer)).map(({ resident, item }): ChatAttentionView => {
      const direct = directs.find(row => row.peer.kind === 'agent' && row.peer.resident === resident)
      return {
        agent: this.memberView({ kind: 'agent', resident }), title: item.title, inboxItemId: item.id,
        ...(direct === undefined ? {} : { directChannelId: direct.channel.id }),
      }
    })
  }

  private channelView(
    channel: ChatChannel, viewer: VerifiedSpaceMember, unreadCount: number, preference?: StoredPreference, latest?: ChatMessage,
    approvals: ReadonlyMap<string, HumanInboxItem> = this.openApprovals(viewer),
  ): ChatChannelView {
    const circle = channel.projectionOf === undefined ? undefined : this.ctx.org.circle(channel.projectionOf)
    const ownSpace = channel.scope.kind === 'space' && channel.scope.ref === viewer.spaceId
    const spaceTitle = ownSpace ? this.ctx.spaceRegistry.getSpace(viewer.spaceId)?.title : undefined
    const limits = this.ctx.spaceChat.groupLimits()
    const members = channel.members.map(member => this.memberView(member))
    const direct = channel.scope.kind === 'dm' && channel.projectionOf === undefined && members.length === 2
    const peer = direct ? members.find(row => row.kind !== 'human' || row.id !== viewer.principalId) : undefined
    const preview = latest === undefined ? undefined : latest.content.replace(/@agent:(\S+)/g, (token, id: string) =>
      members.find(row => row.kind === 'agent' && row.id === id) === undefined ? token : `@${this.memberView({ kind: 'agent', resident: ResidentId(id) }).name}`)
    return {
      id: channel.id,
      kind: channel.group === undefined ? peer === undefined ? 'channel' : 'dm' : 'group',
      name: channel.group?.name ?? peer?.name ?? circle?.name ?? spaceTitle ?? channel.scope.ref,
      ...(channel.group === undefined ? {} : { group: {
        outcome: channel.group.outcome, leadId: channel.group.lead, replyMode: channel.group.replyMode ?? 'lead',
        maxHops: Math.min(channel.group.maxHops ?? limits.maxHandoffHops, limits.maxHandoffHops),
        createdById: principalIdOf(groupCreator(channel)),
      } }),
      pinned: preference?.pinned ?? false,
      hidden: preference?.hidden ?? false,
      muted: preference?.muted ?? false,
      readOnly: !channel.members.some(member => member.kind === 'human' && member.principal === viewer.principalId),
      needsYou: this.needsYou(channel, viewer, approvals),
      ...(latest === undefined ? {} : { lastAt: latest.createdAt }),
      ...(preview === undefined ? {} : { lastPreview: preview.slice(0, 120) }),
      ...(channel.topic === undefined ? {} : { topic: channel.topic }),
      scopeKind: channel.scope.kind,
      members,
      projection: channel.projectionOf !== undefined,
      canConvert: ownSpace,
      unreadCount,
    }
  }

  private visibleRuns(message: ChatMessage, viewer: VerifiedSpaceMember): readonly ChatRunView[] {
    if (principalOf(this.ctx.invocation) !== undefined) return []
    return (message.runs ?? []).flatMap((run): ChatRunView[] => {
      const resident = this.ctx.residents.get(run.resident)
      if (resident?.charter.personaPage.spaceId !== viewer.spaceId) return []
      const thread = this.ctx.residents.threads(run.resident)
        .find(candidate => candidate.sessionId === run.sessionId && candidate.topicKey === `chat:${message.channelId}`)
      if (thread === undefined) return []
      const controls = this.ctx.get('residentControls')
      const frozen = controls?.frozenThreads(run.resident).find(row => row.sessionId === run.sessionId)
      const inGroup = this.ctx.spaceChat.channel(message.channelId, actorOf(viewer))?.group !== undefined
      // Approvals and secret requests stay in the agent's own direct message and the Inbox, never in a group.
      return [{ sessionId: thread.sessionId, resident: this.memberView({ kind: 'agent', resident: run.resident }),
        canApprove: run.via === 'direct' && frozen === undefined && !inGroup,
        ...(run.via === 'duty' && this.ctx.get('sessionPersistence') !== undefined ? { scopedReply: true } : {}),
        ...(controls !== undefined && resident.state !== 'archived'
          && this.canEditPersona(resident.charter.personaPage.pageId, viewer) ? { canManage: true } : {}),
        ...(frozen === undefined ? {} : { frozenReason: frozen.reason }) }]
    })
  }

  private operableRun(identity: ChatRunIdentity, messageId: string, viewer: VerifiedSpaceMember) {
    const target = this.runTarget(identity, messageId, viewer)
    if (target.run.canManage !== true) {
      throw new RemoteError('space-chat/rejected', 'The channel Session cannot be managed by this member.', { source: 'chat', code: 'run-unavailable' })
    }
    return target
  }

  private runTarget(identity: ChatRunIdentity, messageId: string, viewer: VerifiedSpaceMember) {
    const channelId = ChannelId(requireText(identity, 'channelId', undefined))
    const sessionId = requireText(identity, 'sessionId', undefined)
    const channel = this.readableChannel(channelId, viewer)
    const message = this.ctx.spaceChat.messages(channelId, actorOf(viewer)).find(row => row.id === messageId)
    const run = message === undefined ? undefined : this.visibleRuns(message, viewer).find(row => row.sessionId === sessionId)
    const thread = run === undefined ? undefined : this.ctx.residents.threads(ResidentId(run.resident.id))
      .find(row => row.sessionId === sessionId && row.topicKey === `chat:${channelId}`)
    if (run === undefined || message === undefined || thread === undefined) {
      throw new RemoteError('space-chat/rejected', 'The channel Session is unavailable.', { source: 'chat', code: 'run-unavailable' })
    }
    return { channel, message, run, sessionId: thread.sessionId }
  }

  private canEditPersona(pageId: string, viewer: VerifiedSpaceMember): boolean {
    try {
      this.ctx.spaceRegistry.assertPageAction(pageId, viewer.principalId, 'write')
      return true
    } catch (error) {
      if (error instanceof SpaceStateError) return false
      throw error
    }
  }

  private messageView(
    message: ChatMessage, projected: ReadonlyMap<string, Projected>, viewer: VerifiedSpaceMember, references: readonly ChatRefView[],
    channel: ChatChannel,
  ): ChatMessageView {
    const own = message.author.kind === 'human' && message.author.principal === viewer.principalId
    const moderator = principalIdOf(groupCreator(channel)) === viewer.principalId
    const live = message.deleted === undefined
    const taskId = message.refs.find(ref => ref.kind === 'task')?.id
    const runs = this.visibleRuns(message, viewer)
    const source = message.envelopeId === undefined ? undefined : projected.get(message.envelopeId)
    return {
      id: message.id,
      author: this.memberView(message.author),
      content: message.content,
      createdAt: message.createdAt,
      refs: [...message.refs.map(ref => ({ kind: ref.kind, id: ref.id })), ...references],
      ...(message.attachments === undefined ? {} : { attachments: message.attachments.map(({ id, fileName, mediaType, data }) => ({
        id, fileName, mediaType, byteSize: Buffer.byteLength(data, 'base64'),
      })) }),
      ...(runs.length === 0 ? {} : { runs }),
      ...message.editedAt === undefined ? {} : { editedAt: message.editedAt },
      ...reactionViews(message, ref => this.memberView(ref)),
      ...message.pinned === undefined ? {} : { pinned: { by: this.memberView(message.pinned.by), at: message.pinned.at } },
      ...message.deleted === undefined ? {} : { deleted: { by: this.memberView(message.deleted.by), at: message.deleted.at } },
      ...live && own && message.envelopeId === undefined ? { canEdit: true as const } : {},
      ...(own || moderator) && message.envelopeId === undefined ? { canDelete: true as const } : {},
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
      case 'skipped': return {
        status: 'skipped', resident, reason: delivery.reason,
        ...delivery.detail === undefined ? {} : { detail: delivery.detail },
        ...delivery.until === undefined ? {} : { until: delivery.until },
      }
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

/** The principal id of a member that is a person, and an empty string for an agent or no one. */
function principalIdOf(member: MemberRef | undefined): string {
  return member?.kind === 'human' ? member.principal : ''
}

/** Reactions grouped by emoji in first-use order; no fields when the message has none. */
function reactionViews(
  message: ChatMessage, name: (member: MemberRef) => ChatMemberView,
): { readonly reactions?: readonly ChatReactionView[] } {
  const grouped = new Map<string, ChatMemberView[]>()
  for (const reaction of message.reactions ?? []) {
    grouped.set(reaction.emoji, [...grouped.get(reaction.emoji) ?? [], name(reaction.by)])
  }
  return grouped.size === 0 ? {} : { reactions: [...grouped].map(([emoji, by]) => ({ emoji, by })) }
}

/** Whether a message sorts before a search cursor: older, or the same time with a smaller id. */
function olderThan(message: ChatMessage, cursor: { readonly createdAt: number; readonly messageId: string }): boolean {
  return message.createdAt < cursor.createdAt
    || (message.createdAt === cursor.createdAt && message.id.localeCompare(cursor.messageId) < 0)
}

/** Most search matches one call returns. */
const SEARCH_LIMIT = 30

/** Most agents the reference picker lists. */
const REFERENCE_AGENT_LIMIT = 8

/** Most agents one request may name as a route or a reference. */
const MAX_REQUEST_AGENTS = 12

/** Open approvals read to find which conversations wait on the viewer. */
const OPEN_APPROVAL_LIMIT = 200

function selectedFiles(value: unknown): readonly ChatFileInput[] {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > CHAT_MAX_ATTACHMENTS) throw invalidRequest('attachments')
  let size = 0
  return value.map((item: unknown) => {
    if (item === null || typeof item !== 'object' || !('fileName' in item) || !('mediaType' in item) || !('data' in item)) {
      throw invalidRequest('attachments')
    }
    const { fileName, mediaType, data } = item
    if (typeof fileName !== 'string' || fileName.trim() === '' || fileName.length > 255 || /[\x00-\x1f\x7f/\\]/.test(fileName)
      || typeof mediaType !== 'string' || mediaType.length > 128 || !/^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/i.test(mediaType)
      || typeof data !== 'string' || data.length > Math.ceil(CHAT_MAX_ATTACHMENT_BYTES / 3) * 4) {
      throw invalidRequest('attachments')
    }
    const bytes = Buffer.from(data, 'base64')
    size += bytes.length
    if (size > CHAT_MAX_ATTACHMENT_BYTES || bytes.toString('base64') !== data) throw invalidRequest('attachments')
    return { fileName, mediaType, data }
  })
}

function actorOf(member: VerifiedSpaceMember): Extract<MemberRef, { kind: 'human' }> {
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
