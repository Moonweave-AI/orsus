/**
 * Wire types of the `chatPage` Remote namespace. The file has no value imports, so the browser bundle and the
 * Host controller share it.
 * @module @moonweaveai/dsh-experimental-client-ui-space-chat/types
 */

import type { ChatAttachmentId } from '@moonweaveai/dsh-experimental-space-chat/ids'

/** A native Session whose channel-specific resident thread is available in this client. */
export interface ChatRunView {
  /** Native Session that received the delivery. */
  readonly sessionId: string
  /** Resident who received the channel message. */
  readonly resident: ChatMemberView
  /** The direct channel Session may take the approval seat. */
  readonly canApprove: boolean
  /** True for a viewer who can operate this resident's channel Session. */
  readonly canManage?: boolean
  /** Persistent reason when the resident Session is frozen. */
  readonly frozenReason?: string
  /** This Host serves a channel-scoped reply without exposing the full resident history. */
  readonly scopedReply?: true
}

/** Identifies the exact native Session delivered for a message in its channel. */
export interface ChatRunIdentity {
  readonly channelId: string
  readonly sessionId: string
}

/** Exact stored channel message and associated resident Session. */
export interface ChatRunReplyRequest extends ChatRunIdentity {
  readonly messageId: string
}

/** Completed assistant text from a turn opened by this message, or its current availability. */
export type ChatRunReply =
  | { readonly status: 'pending' | 'unavailable' }
  | { readonly status: 'ready'; readonly markdown: string }

/** A human or a resident, named for display. */
export interface ChatMemberView {
  /** `agent` is a resident and can be mentioned or reassigned to. */
  readonly kind: 'agent' | 'human'
  /** Resident id or human principal id. */
  readonly id: string
  /** Display name when the Host can resolve it; otherwise the id. */
  readonly name: string
}

/** Where a channel is attached. */
export type ChatScopeKind = 'space' | 'list' | 'project' | 'dm' | 'group'

/** `dm` is a two-member direct message, `group` has a lead agent and a stated outcome; the rest are `channel`s. */
export type ChatConversationKind = 'channel' | 'dm' | 'group'

/** Who answers a group message that names no agent: the lead, or nobody. */
export type ChatReplyMode = 'lead' | 'mention'

/** Reply rules of a group. */
export interface ChatGroupView {
  /** Stated outcome of the group. */
  readonly outcome: string
  /** Resident id of the lead agent, who answers a message that names nobody. */
  readonly leadId: string
  /** Who answers a message that names nobody. */
  readonly replyMode: ChatReplyMode
  /** Handoffs one message may start before the thread freezes; at most `maxHandoffHops` of the list. */
  readonly maxHops: number
  /** Principal id of the person who created the group, the only one who may delete it. */
  readonly createdById: string
}

/** One channel the signed-in member belongs to. */
export interface ChatChannelView {
  /** Channel id. */
  readonly id: string
  /** Whether this is a channel or a direct message. */
  readonly kind: ChatConversationKind
  /**
   * The other member's name for a direct message; otherwise the circle name of a channel that projects a circle,
   * the Space title of the viewer's Space channel, or the scope reference.
   */
  readonly name: string
  /** Topic shown to channel members when set. */
  readonly topic?: string
  /** Scope kind of the channel. */
  readonly scopeKind: ChatScopeKind
  /** Members in stored order. */
  readonly members: readonly ChatMemberView[]
  /** Whether the channel mirrors circle bus traffic as cards. */
  readonly projection: boolean
  /** Whether a message of this channel can become a task in the member's Space. */
  readonly canConvert: boolean
  /** Other members' messages after the viewer's read position. */
  readonly unreadCount: number
  /** Present for a group. */
  readonly group?: ChatGroupView
  /** The viewer pinned this conversation. */
  readonly pinned: boolean
  /** The viewer hid this conversation. */
  readonly hidden: boolean
  /** The viewer muted this conversation: its unread count stays out of the sidebar total; Needs-you items still count. */
  readonly muted: boolean
  /** The viewer left this group: history up to leaving stays readable and nothing can be posted. */
  readonly readOnly: boolean
  /** Epoch milliseconds of the newest message, when there is one. */
  readonly lastAt?: number
  /** Start of the newest message text, at most 120 characters, with mentions resolved to names. */
  readonly lastPreview?: string
  /** A handoff of this group waits for the viewer, or one of its agents is frozen. */
  readonly needsYou: boolean
}

/** A deleted group its creator can restore. */
export interface ChatDeletedGroupView {
  readonly id: string
  readonly name: string
  /** Epoch milliseconds of the deletion. */
  readonly deletedAt: number
  /** Epoch milliseconds after which the group is removed for good. */
  readonly restorableUntil: number
}

/** Someone the signed-in member can message directly. */
export interface ChatContactView {
  readonly member: ChatMemberView
  /** The current direct message with this member, when one exists. */
  readonly channelId?: string
}

/** Channels of the signed-in member. */
export interface ChatChannelList {
  /** Epoch milliseconds when the Host assembled the list. */
  readonly generatedAt: number
  /** Principal id of the signed-in member. */
  readonly viewerId: string
  /** Active members of the caller’s Space who can be added to a channel. */
  readonly candidates: readonly ChatMemberView[]
  /** Most recipients besides the member in one group. */
  readonly maxGroupRecipients: number
  /** Most handoffs one group message may start; a group's own cap never exceeds it. */
  readonly maxHandoffHops: number
  /** Milliseconds between reads of the agent activity projection while an agent works. */
  readonly agentStepPollMs: number
  /** Days a deleted group stays restorable. */
  readonly groupRetentionDays: number
  /** Groups the member deleted that can still be restored, newest deletion first. */
  readonly deleted: readonly ChatDeletedGroupView[]
  /** Everyone the member can message directly, agents first. */
  readonly contacts: readonly ChatContactView[]
  /** Channels in channel id order. */
  readonly channels: readonly ChatChannelView[]
}

/** Every bus act a card can show. */
export type ChatCardAct = 'inform' | 'request' | 'accept' | 'reject' | 'handoff' | 'cfp' | 'bid' | 'award' | 'escalate' | 'meeting'

/** Envelope priority shown on a card. */
export type ChatCardPriority = 'low' | 'normal' | 'high' | 'urgent'

/** The bus envelope behind a projected message. */
export interface ChatCardView {
  /** Envelope act. */
  readonly act: ChatCardAct
  /** Display name of the target: a circle name or a member name. */
  readonly to: string
  /** Bus thread id. */
  readonly threadId: string
  /** Thread state. Freeze, reassign, and escalate need an `open` thread. */
  readonly threadState: 'open' | 'frozen' | 'closed'
  /** Why the thread is frozen, when it is. */
  readonly frozenReason?: string
  /** Envelope priority, when the sender set one. */
  readonly priority?: ChatCardPriority
  /** Deadline text the sender supplied. */
  readonly deadline?: string
}

/** A task, page, signal, or message a chat message points at. */
export interface ChatRefView {
  /** Reference kind. `agent` names a resident by id. */
  readonly kind: 'task' | 'page' | 'signal' | 'message' | 'reference' | 'agent'
  /** Reference id. */
  readonly id: string
  /** Visible title resolved under the current member's access. */
  readonly label?: string
}

/** Maximum number of files supported by one Chat post. */
export const CHAT_MAX_ATTACHMENTS = 6

/** Maximum total decoded file bytes in one Chat post. */
export const CHAT_MAX_ATTACHMENT_BYTES = 1024 * 1024

/** Browser-selected, encoded file. */
export interface ChatFileInput {
  readonly fileName: string
  readonly mediaType: string
  readonly data: string
}

/** Authorized attachment metadata in a message timeline. */
export interface ChatAttachmentView {
  readonly id: ChatAttachmentId
  readonly fileName: string
  readonly mediaType: string
  readonly byteSize: number
}

/** Request for an attachment on a particular message. */
export interface ChatAttachmentRequest {
  readonly channelId: string
  readonly messageId: string
  readonly attachmentId: ChatAttachmentId
}

/** Search for currently readable content to reference in a channel. */
export interface ChatReferencesRequest {
  readonly channelId: string
  readonly query: string
}

/** Authorized file, page, and Session references for the picker. */
export interface ChatReferencesResult {
  readonly items: readonly {
    readonly url: string
    readonly label: string
    readonly kind: 'file' | 'session'
  }[]
  /** Active agents of the member's Space that match the query, referenced by resident id. */
  readonly agents: readonly ChatMemberView[]
}

/** One message in a channel. */
export interface ChatMessageView {
  /** Message id. */
  readonly id: string
  /** Author. */
  readonly author: ChatMemberView
  /** Message text. `@agent:<residentId>` marks a mention. */
  readonly content: string
  /** Epoch milliseconds. */
  readonly createdAt: number
  /** Epoch milliseconds of the last edit. */
  readonly editedAt?: number
  /** References stored on the message. */
  readonly refs: readonly ChatRefView[]
  /** Files available to the current channel member. */
  readonly attachments?: readonly ChatAttachmentView[]
  /** Task this message became, when it has a task reference. */
  readonly taskId?: string
  /** Present for a projected bus envelope the viewer can act on. */
  readonly card?: ChatCardView
  /** Successful channel-bound resident deliveries the current caller may open. */
  readonly runs?: readonly ChatRunView[]
  /** Reactions grouped by emoji, in the order each emoji was first used. */
  readonly reactions?: readonly ChatReactionView[]
  /** Set when a member or agent pinned the message for the channel. */
  readonly pinned?: { readonly by: ChatMemberView; readonly at: number }
  /** Set for a deleted message. Its content, files, and references are not sent. */
  readonly deleted?: { readonly by: ChatMemberView; readonly at: number }
  /** The viewer may edit this message. */
  readonly canEdit?: true
  /** The viewer may delete this message. */
  readonly canDelete?: true
}

/** One emoji and who used it on a message. */
export interface ChatReactionView {
  readonly emoji: string
  readonly by: readonly ChatMemberView[]
}

/** An agent of a group is blocked on a decision, and where the viewer makes it. */
export interface ChatAttentionView {
  readonly agent: ChatMemberView
  /** Open decision, shown by title. Approval details stay in the agent's direct message and the Inbox. */
  readonly title: string
  /** Inbox item that holds the decision. */
  readonly inboxItemId: string
  /** The viewer's direct message with the agent, when one exists. */
  readonly directChannelId?: string
}

/** A channel with its most recent messages. */
export interface ChatTimeline {
  /** Epoch milliseconds when the Host assembled the timeline. */
  readonly generatedAt: number
  /** The channel. */
  readonly channel: ChatChannelView
  /** Messages, oldest first. */
  readonly messages: readonly ChatMessageView[]
  /** Whether older messages were left out by the Host's message limit. */
  readonly truncated: boolean
  /** Visible agent-to-agent exchanges of a group; empty elsewhere. */
  readonly handoffs: readonly ChatHandoffView[]
  /** Work Sessions started from this conversation, oldest first. */
  readonly sessions: readonly ChatLinkedSessionView[]
  /** Group agents that wait on a decision of the viewer; always empty outside a group. */
  readonly attention: readonly ChatAttentionView[]
}

/** A work Session started from a conversation. */
export interface ChatLinkedSessionView {
  /** Session id as the Session Controller names it. */
  readonly sessionId: string
  /** Epoch milliseconds when it was linked. */
  readonly linkedAt: number
  /** The member who started it. */
  readonly by: ChatMemberView
}

/** Link a work Session the member just started from a conversation. */
export interface ChatLinkSessionRequest {
  readonly channelId: string
  readonly sessionId: string
}

/** Which of the two states a visible agent-to-agent exchange is in, for its pill. */
export type ChatHandoffState = 'asking' | 'needs-you' | 'working' | 'done' | 'capped' | 'stopped'

/** One agent-to-agent exchange in a group. */
export interface ChatHandoffView {
  /** Thread id; the handle for stopping the exchange. */
  readonly threadId: string
  readonly from: ChatMemberView
  readonly to: ChatMemberView
  readonly state: ChatHandoffState
  /** Envelopes the agents sent in the exchange. */
  readonly hops: number
}

/** Request for one channel's timeline. */
export interface ChatTimelineRequest {
  /** Channel to read. */
  readonly channelId: string
}

/** Acknowledge the timeline through a channel message as the signed-in member. */
export interface ChatMarkReadRequest {
  /** Channel the caller read. */
  readonly channelId: string
  /** Latest message delivered in that channel's timeline. */
  readonly throughMessageId: string
}

/** Read acknowledgment for the signed-in member. */
export interface ChatMarkReadResult {
  /** Messages still unread after the acknowledged position. */
  readonly unreadCount: number
}

/** Request to post a message as the signed-in member. */
export interface ChatPostRequest {
  /** Channel to post in. */
  readonly channelId: string
  /** Message text. */
  readonly content: string
  /** Optional message in this same channel that the post replies to. */
  readonly replyTo?: string
  /** Resident ids that answer this message, overriding mentions and the group's reply mode. */
  readonly route?: readonly string[]
  /** Resident ids of agents the message references, shown as agent chips. */
  readonly agentRefs?: readonly string[]
  /** Selected files to store with the message. */
  readonly attachments?: readonly ChatFileInput[]
  /** Canonical links for currently readable content. */
  readonly references?: readonly string[]
}

/** A resident thread received the message. */
export interface ChatDeliveredView {
  readonly status: 'delivered'
  readonly resident: ChatMemberView
  /** How it arrived: `steer`, `followup`, `activated`, or `coalesced`. */
  readonly mode: 'steer' | 'followup' | 'activated' | 'coalesced'
}

/** A resident was deliberately not delivered to. */
export interface ChatSkippedView {
  readonly status: 'skipped'
  readonly resident: ChatMemberView
  /** Duty drop reason, `deferred`, `duties-unavailable`, or `unavailable`. */
  readonly reason: string
  /** Duty admission explanation, when it gave one. */
  readonly detail?: string
  /** Epoch milliseconds when quiet hours end, for a direct message that was not delivered because of them. */
  readonly until?: number
}

/** Delivery to a resident failed. */
export interface ChatFailedView {
  readonly status: 'failed'
  readonly resident: ChatMemberView
  /** Step that failed. */
  readonly phase: 'admission' | 'open-thread' | 'deliver'
  /** `unknown` means the resident may have received the message already. */
  readonly outcome: 'not-delivered' | 'unknown'
  /** Failure text the service reports. */
  readonly message: string
}

/** One resident's delivery result. */
export type ChatDeliveryView = ChatDeliveredView | ChatSkippedView | ChatFailedView

/** Result of posting a message. The message is stored even when a delivery failed. */
export interface ChatPostResult {
  /** The stored message. */
  readonly message: ChatMessageView
  /** One entry per target resident. */
  readonly deliveries: readonly ChatDeliveryView[]
}

/** Request to create a channel scoped to a space, list, project, dm, or group. */
export interface ChatCreateChannelRequest {
  /** Scope kind of the channel. */
  readonly scopeKind: ChatScopeKind
  /** Non-empty scope reference (for example, a group slug or project id). */
  readonly scopeRef: string
  /** Optional channel topic, at most 200 characters. */
  readonly topic?: string
  /** Optional resident ids to include alongside the caller. */
  readonly residentIds?: readonly string[]
  /** Optional human principal ids to include alongside the caller. */
  readonly humanIds?: readonly string[]
}

/** The signed-in member's list flags for one conversation. */
export interface ChatPreference {
  readonly pinned: boolean
  readonly hidden: boolean
  readonly muted: boolean
}

/** Text to find in the messages of every conversation of the signed-in member. */
export interface ChatSearchRequest {
  /** 2 to 200 characters. */
  readonly query: string
  /** Search only this conversation. Omit it to search every conversation of the member. */
  readonly channelId?: string
  /** Continue after the last message of an earlier page: only older messages are searched. */
  readonly before?: ChatSearchCursor
}

/** Position of the oldest message of a search page. */
export interface ChatSearchCursor {
  readonly createdAt: number
  readonly messageId: string
}

/** The newest matching messages, at most the Host's fixed bound. */
export interface ChatSearchResult {
  readonly items: readonly {
    readonly channelId: string
    readonly channelName: string
    readonly messageId: string
    readonly author: ChatMemberView
    readonly snippet: string
    readonly createdAt: number
  }[]
  /** More messages matched than are listed. */
  readonly hasMore: boolean
  /** Pass as `before` to read the next older page. Present when `hasMore` is true. */
  readonly next?: ChatSearchCursor
}

/** Request to create a group of 2 to the configured cap of recipients. */
export interface ChatCreateGroupRequest {
  readonly name: string
  readonly outcome: string
  /** Resident id of the lead agent; must be among `members`. */
  readonly leadId: string
  readonly members: readonly { readonly kind: ChatMemberView['kind']; readonly id: string }[]
}

/** Request to change a group's name, outcome, lead, reply mode, or handoff cap. */
export interface ChatUpdateGroupRequest {
  readonly channelId: string
  readonly name?: string
  readonly outcome?: string
  readonly leadId?: string
  readonly replyMode?: ChatReplyMode
  /** Whole number from 1 to the list's `maxHandoffHops`. */
  readonly maxHops?: number
}

/** Result of removing a member or leaving: the group and the handoffs that were frozen. */
export interface ChatDetachResult {
  /** The group after the change; for a person who left, the read-only view. */
  readonly channel: ChatChannelView
  /** Open handoffs that involved the member and were frozen. */
  readonly cancelledHandoffs: number
}

/** Request naming one group for leave, delete, or restore. */
export interface ChatGroupRequest {
  readonly channelId: string
}

/** Request to replace the text of one of the member's own messages. */
export interface ChatEditMessageRequest {
  readonly messageId: string
  readonly content: string
}

/** Request to act on one message. */
export interface ChatMessageRequest {
  readonly messageId: string
}

/** Request to add or remove the member's reaction. */
export interface ChatReactRequest {
  readonly messageId: string
  /** One emoji of at most 16 characters. */
  readonly emoji: string
}

/** Request to pin or unpin a message for the channel. */
export interface ChatPinRequest {
  readonly messageId: string
  readonly pinned: boolean
}

/** Request to add or remove one member of a group. */
export interface ChatGroupMemberRequest {
  readonly channelId: string
  readonly member: { readonly kind: ChatMemberView['kind']; readonly id: string }
}

/** Request to pin, unpin, hide, or unhide a conversation for the signed-in member. */
export interface ChatPreferenceRequest {
  readonly channelId: string
  readonly pinned?: boolean
  readonly hidden?: boolean
  readonly muted?: boolean
}

/** Cancel running agent turns of a conversation. Omit `residentId` to stop every agent. */
export interface ChatStopRequest {
  readonly channelId: string
  readonly residentId?: string
}

/** Agents whose running turn was cancelled. */
export interface ChatStopResult {
  readonly stopped: readonly ChatMemberView[]
}

/** Freeze one visible handoff. */
export interface ChatStopHandoffRequest {
  readonly channelId: string
  readonly threadId: string
}

/** The member to open a direct message with. */
export interface ChatOpenDirectRequest {
  readonly peerKind: ChatMemberView['kind']
  /** Resident id or human principal id. */
  readonly peerId: string
}

/** Conversation, and optionally one message of it, to quote into a work Session. */
export interface ChatWorkContextRequest {
  readonly channelId: string
  /** Quote only this message. Omit it to quote the most recent messages. */
  readonly messageId?: string
}

/** Draft text for a work Session. It reaches a model only when the member sends it as their own message. */
export interface ChatWorkContext {
  readonly prompt: string
}

/** Request to turn a message into a Space task. */
export interface ChatConvertRequest {
  /** Message to convert. */
  readonly messageId: string
}

/** Result of converting a message to a task. */
export interface ChatConvertResult {
  /** Task id. */
  readonly taskId: string
  /** `existing`: already converted, nothing created. `failed`: the task exists but the message link was not saved. */
  readonly backlink: 'written' | 'existing' | 'failed'
}

/** Request to hand a card's work to a resident. */
export interface ChatReassignRequest {
  /** Projected message to act on. */
  readonly messageId: string
  /** Resident who becomes the owner. */
  readonly residentId: string
  /** Act on a native Session instead of the message's projected envelope. */
  readonly run?: ChatRunIdentity
}

/** Failure of the linked task write after the handoff was sent. */
export interface ChatTaskWriteFailure {
  /** Stable failure code. */
  readonly code: string
  /** Failure text the service reports. */
  readonly message: string
}

/**
 * Result of a reassignment. The handoff is sent in every result. `failed` means the task owner write failed after the
 * handoff was sent and the owner may or may not have changed.
 */
export type ChatReassignResult =
  | { readonly taskWrite: 'not-linked' }
  | { readonly taskWrite: 'assigned'; readonly taskId: string }
  | { readonly taskWrite: 'failed'; readonly taskId: string; readonly taskError: ChatTaskWriteFailure }
  | { readonly taskWrite: 'channel'; readonly delivery: ChatDeliveryView }

/** Request to freeze a card's bus thread. */
export interface ChatFreezeRequest {
  /** Projected message to act on. */
  readonly messageId: string
  /** Why the thread is frozen. */
  readonly reason: string
  /** Act on a native Session instead of the message's projected envelope. */
  readonly run?: ChatRunIdentity
}

/** Request to escalate a card. */
export interface ChatEscalateRequest {
  /** Projected message to act on. */
  readonly messageId: string
  /** Act on a native Session instead of the message's projected envelope. */
  readonly run?: ChatRunIdentity
}

/** Result of freezing: the thread state after the action. */
export interface ChatFreezeResult {
  /** Bus thread id. */
  readonly threadId: string
  /** Thread state after the action. */
  readonly threadState: 'open' | 'frozen' | 'closed'
}

/** Result of escalating: the thread state and who received the escalation. */
export interface ChatEscalateResult extends ChatFreezeResult {
  /** Display name of who received the escalation. */
  readonly target: string
}

declare module '@moonweaveai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** The call lacked a verified Space member Peer. */
    'space-chat/unauthenticated': {
      readonly reason: string
    }
    /** The request fields were malformed. */
    'space-chat/invalid-request': {
      readonly reason: string
    }
    /** The chat service or the agent bus refused the call. `message` is safe to show to the member. */
    'space-chat/rejected': {
      readonly source: 'chat' | 'bus'
      readonly code: string
    }
  }
}
