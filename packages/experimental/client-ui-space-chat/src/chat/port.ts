/**
 * Remote namespace used by the chat page. The Host controller `chatPage` serves it; every method resolves to a
 * Remote result instead of throwing.
 */

import type { RemoteResult } from '@moonweaveai/dsh-typert-protocol'
import type {
  ChatChannelList, ChatConvertRequest, ChatConvertResult, ChatEscalateRequest, ChatEscalateResult, ChatFreezeRequest,
  ChatFreezeResult, ChatPostRequest, ChatPostResult, ChatReassignRequest, ChatReassignResult, ChatTimeline, ChatTimelineRequest,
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
   * Read one channel with its latest messages and bus cards.
   * @param request - the channel id.
   * @param signal - cancels the call when the channel changes or the page unmounts.
   * @returns the timeline, or the failure the controller reported.
   */
  getTimeline(request: ChatTimelineRequest, signal?: AbortSignal): Promise<RemoteResult<ChatTimeline>>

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
