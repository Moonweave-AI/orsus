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
  ChatCreateGroupRequest, ChatGroupMemberRequest, ChatPreference, ChatPreferenceRequest, ChatSearchRequest, ChatSearchResult,
  ChatStopHandoffRequest, ChatStopRequest, ChatStopResult, ChatUpdateGroupRequest, ChatLinkedSessionView, ChatLinkSessionRequest,
  ChatDetachResult, ChatEditMessageRequest, ChatGroupRequest, ChatMessageRequest, ChatMessageView, ChatPinRequest, ChatReactRequest,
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
   * Create a group with a stated outcome and a lead agent.
   * @param request - name, outcome, lead, and recipients.
   * @param signal - cancels the call before the group is stored.
   * @returns the group, or the failure the controller reported.
   */
  createGroup(request: ChatCreateGroupRequest, signal?: AbortSignal): Promise<RemoteResult<ChatChannelView>>

  /**
   * Change a group's name, outcome, lead, reply mode, or handoff cap.
   * @param request - group and changed fields.
   * @param signal - cancels the call before the change is stored.
   * @returns the group after the change, or the failure.
   */
  updateGroup(request: ChatUpdateGroupRequest, signal?: AbortSignal): Promise<RemoteResult<ChatChannelView>>

  /**
   * Add a member to a group.
   * @param request - group and member.
   * @param signal - cancels the call before the member is stored.
   * @returns the group after the change, or the failure.
   */
  addMember(request: ChatGroupMemberRequest, signal?: AbortSignal): Promise<RemoteResult<ChatChannelView>>

  /**
   * Remove a member from a group and freeze the open handoffs that involved them.
   * @param request - group and member.
   * @param signal - cancels the call before the removal is stored.
   * @returns the group after the change and the number of frozen handoffs, or the failure.
   */
  removeMember(request: ChatGroupMemberRequest, signal?: AbortSignal): Promise<RemoteResult<ChatDetachResult>>

  /**
   * Leave a group; the history up to leaving stays readable.
   * @param request - the group.
   * @param signal - cancels the call before the member is removed.
   * @returns the read-only group and the number of frozen handoffs, or the failure.
   */
  leaveGroup(request: ChatGroupRequest, signal?: AbortSignal): Promise<RemoteResult<ChatDetachResult>>

  /**
   * Delete a group the member created. It stays restorable for the configured retention.
   * @param request - the group.
   * @param signal - cancels the call before the group is deleted.
   * @returns the deletion time, or the failure.
   */
  deleteGroup(request: ChatGroupRequest, signal?: AbortSignal): Promise<RemoteResult<{ readonly deletedAt: number }>>

  /**
   * Restore a deleted group the member created, inside its retention.
   * @param request - the group.
   * @param signal - cancels the call before the group is restored.
   * @returns the restored group, or the failure.
   */
  restoreGroup(request: ChatGroupRequest, signal?: AbortSignal): Promise<RemoteResult<ChatChannelView>>

  /**
   * Replace the text of the member's own message.
   * @param request - message and new text.
   * @param signal - cancels the call before the edit is stored.
   * @returns the edited message, or the failure.
   */
  editMessage(request: ChatEditMessageRequest, signal?: AbortSignal): Promise<RemoteResult<ChatMessageView>>

  /**
   * Delete a message: a tombstone replaces it until it is restored.
   * @param request - the message.
   * @param signal - cancels the call before the deletion is stored.
   * @returns the tombstone, or the failure.
   */
  deleteMessage(request: ChatMessageRequest, signal?: AbortSignal): Promise<RemoteResult<ChatMessageView>>

  /**
   * Undo a message deletion.
   * @param request - the deleted message.
   * @param signal - cancels the call before the restore is stored.
   * @returns the restored message, or the failure.
   */
  restoreMessage(request: ChatMessageRequest, signal?: AbortSignal): Promise<RemoteResult<ChatMessageView>>

  /**
   * Add the member's reaction to a message, or remove it when it exists.
   * @param request - message and emoji.
   * @param signal - cancels the call before the reaction is stored.
   * @returns the message after the change, or the failure.
   */
  reactMessage(request: ChatReactRequest, signal?: AbortSignal): Promise<RemoteResult<ChatMessageView>>

  /**
   * Pin or unpin a message for the whole conversation.
   * @param request - message and target state.
   * @param signal - cancels the call before the pin is stored.
   * @returns the message after the change, or the failure.
   */
  pinMessage(request: ChatPinRequest, signal?: AbortSignal): Promise<RemoteResult<ChatMessageView>>

  /**
   * Pin, unpin, hide, unhide, mute, or unmute a conversation for the signed-in member.
   * @param request - conversation and flags.
   * @param signal - cancels the call before the flags are stored.
   * @returns the stored flags, or the failure.
   */
  setPreference(request: ChatPreferenceRequest, signal?: AbortSignal): Promise<RemoteResult<ChatPreference>>

  /**
   * Cancel the running turns of one agent or every agent of a conversation.
   * @param request - conversation and optional resident.
   * @param signal - cancels the call before agents are cancelled.
   * @returns the agents that were running, or the failure.
   */
  stopAgents(request: ChatStopRequest, signal?: AbortSignal): Promise<RemoteResult<ChatStopResult>>

  /**
   * Freeze one agent-to-agent exchange of a group.
   * @param request - group and exchange thread.
   * @param signal - cancels the call before the freeze.
   * @returns the thread state, or the failure.
   */
  stopHandoff(request: ChatStopHandoffRequest, signal?: AbortSignal): Promise<RemoteResult<ChatFreezeResult>>
  /**
   * Record a work Session started from a conversation, so every member sees its status chip.
   * @param request - conversation and the new Session id.
   * @param signal - cancels the call when the page unmounts.
   * @returns the stored link, or the failure.
   */
  linkSession(request: ChatLinkSessionRequest, signal?: AbortSignal): Promise<RemoteResult<ChatLinkedSessionView>>

  /**
   * Search messages of every conversation the member belongs to, or of one.
   * @param request - query text, optional conversation, and optional cursor of an earlier page.
   * @param signal - cancels the search.
   * @returns the newest matches, or the failure.
   */
  searchMessages(request: ChatSearchRequest, signal?: AbortSignal): Promise<RemoteResult<ChatSearchResult>>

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
