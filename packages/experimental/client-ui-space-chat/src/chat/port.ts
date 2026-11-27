/**
 * Remote namespace used by the chat page. The Host controller `chatPage` serves it; every method resolves to a
 * Remote result instead of throwing.
 */

import type { RemoteResult } from '@moonweaveai/dsh-typert-protocol'
import type {
  ChatAttachmentRequest, ChatFileInput, ChatReferencesRequest, ChatReferencesResult, ChatChannelList, ChatChannelView,
  ChatConvertRequest, ChatConvertResult, ChatCreateChannelRequest,
  ChatEscalateRequest, ChatEscalateResult, ChatFreezeRequest, ChatFreezeResult, ChatPostRequest, ChatPostResult,
  ChatMarkReadRequest, ChatMarkReadResult, ChatReassignRequest, ChatReassignResult, ChatRunReply, ChatRunReplyRequest,
  ChatTimeline, ChatTimelineRequest, ChatOpenDirectRequest, ChatWorkContext, ChatWorkContextRequest,
} from './types.ts'

/** Client-side view of the `chatPage` Remote namespace. */
export interface SpaceChatPort {
  /**
   * List the channels the signed-in member belongs to.
   * @param signal - cancels the call when the page unmounts or reloads.
   * @returns the channel list, or the failure the controller reported.
   */
  listChannels(signal?: AbortSignal): Promise<RemoteResult<ChatChannelList>>

  /**
   * Create a channel that includes the signed-in member and optional additional members.
   * @param request - scope kind, scope ref, and optional resident/human member ids.
   * @param signal - cancels the call before the channel is stored.
   * @returns the created channel view, or the failure the controller reported.
   */
  createChannel(request: ChatCreateChannelRequest, signal?: AbortSignal): Promise<RemoteResult<ChatChannelView>>

  /**
   * Find or create the direct message between the signed-in member and one contact.
   * @param request - the contact.
   * @param signal - cancels the call before a channel is stored.
   * @returns the conversation, or the failure the controller reported.
   */
  openDirect(request: ChatOpenDirectRequest, signal?: AbortSignal): Promise<RemoteResult<ChatChannelView>>

  /**
   * Quote messages the signed-in member can read, for a new work Session.
   * @param request - the conversation, and optionally one message.
   * @param signal - cancels the read.
   * @returns the draft text, or a refusal.
   */
  workContext(request: ChatWorkContextRequest, signal?: AbortSignal): Promise<RemoteResult<ChatWorkContext>>

  /**
   * Read one channel with its latest messages and bus cards.
   * @param request - the channel id.
   * @param signal - cancels the call when the channel changes or the page unmounts.
   * @returns the timeline, or the failure the controller reported.
   */
  getTimeline(request: ChatTimelineRequest, signal?: AbortSignal): Promise<RemoteResult<ChatTimeline>>

  /**
   * Read assistant output attributed to one authorized channel message.
   * @param request - channel, message, and delivered Session.
   * @param signal - cancels the storage read.
   * @returns completed text or its current availability.
   */
  readonly getRunReply?: (request: ChatRunReplyRequest, signal?: AbortSignal) => Promise<RemoteResult<ChatRunReply>>

  /**
   * Advance the member's read position through a delivered channel message.
   * @param request - channel and message to acknowledge.
   * @param signal - cancels the call before the position is stored.
   * @returns the channel's remaining unread count or a refusal.
   */
  markRead(request: ChatMarkReadRequest, signal?: AbortSignal): Promise<RemoteResult<ChatMarkReadResult>>

  /**
   * Read selected file bytes under current channel membership.
   * @param request - channel, message, and attachment.
   * @param signal - cancels the read.
   * @returns the file bytes and metadata, or a refusal.
   */
  getAttachment(request: ChatAttachmentRequest, signal?: AbortSignal): Promise<RemoteResult<ChatFileInput>>

  /**
   * Discover content the current member may reference.
   * @param request - channel and search query.
   * @param signal - cancels the search.
   * @returns bounded content references or a refusal.
   */
  listReferences(request: ChatReferencesRequest, signal?: AbortSignal): Promise<RemoteResult<ChatReferencesResult>>

  /**
   * Post a message as the signed-in member.
   * @param request - channel id and text.
   * @param signal - cancels the call before the message is stored.
   * @returns the stored message with per-resident delivery results, or the failure.
   */
  post(request: ChatPostRequest, signal?: AbortSignal): Promise<RemoteResult<ChatPostResult>>

  /**
   * Turn a message into a task in the signed-in member's Space.
   * @param request - the message id.
   * @param signal - cancels the call before the conversion starts.
   * @returns the task and link outcome, or the failure.
   */
  convertToTask(request: ChatConvertRequest, signal?: AbortSignal): Promise<RemoteResult<ChatConvertResult>>

  /**
   * Hand a card's work to a resident.
   * @param request - card message id and the new owner.
   * @param signal - cancels the call before the handoff is sent.
   * @returns the handoff and task write outcome, or the failure.
   */
  reassign(request: ChatReassignRequest, signal?: AbortSignal): Promise<RemoteResult<ChatReassignResult>>

  /**
   * Freeze the thread behind a card.
   * @param request - card message id and reason.
   * @param signal - cancels the call before the freeze.
   * @returns the thread after the freeze, or the failure.
   */
  freeze(request: ChatFreezeRequest, signal?: AbortSignal): Promise<RemoteResult<ChatFreezeResult>>

  /**
   * Escalate the thread behind a card.
   * @param request - card message id.
   * @param signal - cancels the call before the escalation.
   * @returns the thread and escalation target, or the failure.
   */
  escalate(request: ChatEscalateRequest, signal?: AbortSignal): Promise<RemoteResult<ChatEscalateResult>>
}

declare module '@moonweaveai/dsh-api-gateway/client' {
  interface ClientRemote {
    /** Chat namespace, present when the Host mounts the chat controller. */
    chatPage: SpaceChatPort
  }
}
