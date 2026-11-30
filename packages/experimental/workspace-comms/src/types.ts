/**
 * Browser-safe field vocabulary of the communication kinds: groups, messages, work sessions, Inbox items,
 * allowances, checkpoints, and the thin `person` reader. Each interface lists the fields a kind adds to the base
 * entity (`id` and `rev`). Person ids are the Space principal id of a human or the resident id of an agent, so one id
 * names the same person in every kind.
 * @module @moonweaveai/dsh-experimental-workspace-comms/types
 */

/** Section of the Messages rail a group sits in for the viewing member. */
export type GroupSection = 'needs' | 'pinned' | 'groups' | 'direct' | 'hidden'

/** Fields of the `group` kind: a direct message or a group, as the viewing member sees it. */
export interface GroupFields {
  readonly kind: 'dm' | 'group'
  /** Group name; the name of the other person for a direct message. */
  readonly name: string
  /** Person ids of the current members. */
  readonly members: readonly string[]
  /** Agent that answers in `lead` mode. Groups only. */
  readonly lead?: string
  /** Human member who leads the group. Groups only. */
  readonly humanLead?: string
  /** One-line outcome of the group. */
  readonly outcome?: string
  /** Person id of the creator. */
  readonly by?: string
  /** Who answers a message that names no agent. */
  readonly replyMode?: 'lead' | 'mention'
  /** Handoffs per message before the group freezes the thread. */
  readonly maxHops?: number
  /** Person ids of members who left and keep read access. */
  readonly left: readonly string[]
  /** True while a deleted group waits for restore. */
  readonly trashed: boolean
  /** True when the other side of a direct message was retired. */
  readonly readOnly: boolean
  readonly sec: GroupSection
  /** Unread messages for the viewer. */
  readonly unread: number
  /** The viewer muted the conversation. */
  readonly muted: boolean
  /** An agent in the conversation has an open Inbox item for the viewer. */
  readonly needs: boolean
  /** Person id of the agent that needs the viewer. */
  readonly attn?: string
}

/** One file attached to a message, without its bytes. */
export interface MessageFile {
  readonly name: string
  readonly mediaType: string
}

/** Fields of the `message` kind. */
export interface MessageFields {
  /** Group id of the conversation. */
  readonly conv: string
  /** Person id of the author. */
  readonly from: string
  /** Message text; empty for a deleted message. */
  readonly text: string
  /** Epoch milliseconds. */
  readonly at: number
  readonly edited: boolean
  readonly deleted: boolean
  /** Emoji to the person ids that reacted. */
  readonly rx: Readonly<Record<string, readonly string[]>>
  /** Person id of who pinned the message. */
  readonly pinnedBy?: string
  /** Id of the message this one answers. */
  readonly replyTo?: string
  /** Files stored with the message. */
  readonly files: readonly MessageFile[]
  /** True for a card projected from the agent bus; it cannot be edited or deleted. */
  readonly card: boolean
}

/** Status of a work session. */
export type SessionStatus = 'running' | 'waiting' | 'idle' | 'closed'

/** Fields of the `session` kind: a work session an agent runs for a member. */
export interface SessionFields {
  readonly title: string
  /** Person id of the agent. */
  readonly agent: string
  readonly status: SessionStatus
  readonly project?: string
  readonly task?: string
  /** Id of the product Session this work session follows. */
  readonly sessionId?: string
  /** Epoch milliseconds. */
  readonly created: number
}

/** Kind of an Inbox item. */
export type InboxKind = 'approval' | 'question' | 'decision' | 'review' | 'failure' | 'info' | 'mention'

/** Lifecycle of an Inbox item for the viewer. */
export type InboxStatus = 'open' | 'allowed' | 'denied' | 'withdrawn' | 'resolved'

/** One question of a `question` item. */
export interface InboxQuestion {
  readonly id: string
  readonly question: string
  readonly header?: string
  readonly detail?: string
  readonly options: readonly { readonly label: string; readonly description?: string }[]
  readonly multiSelect: boolean
}

/** Fields of the `inbox` kind, projected for the viewing member. */
export interface InboxFields {
  readonly kind: InboxKind
  /** Person id of the poster. */
  readonly agent: string
  /** Title as the poster wrote it. */
  readonly title: string
  /** One line on what approving causes. */
  readonly consequence?: string
  /** Full text of the item. */
  readonly body: string
  readonly status: InboxStatus
  /** Epoch milliseconds. */
  readonly at: number
  /** The viewer has not read it. */
  readonly unread: boolean
  /** Epoch milliseconds the item returns from the viewer's Later queue. */
  readonly snoozedUntil?: number
  /** The viewer put it in Later without a deadline. */
  readonly later: boolean
  /** An approval may be allowed for a session or an hour. */
  readonly repeatable: boolean
  readonly capability?: string
  /** Person id of the member who decided. */
  readonly decidedBy?: string
  /** Epoch milliseconds of the decision. */
  readonly decidedAt?: number
  /** Reach of the decision. */
  readonly scope?: 'once' | 'session' | 'hour' | 'always'
  /** The viewer's personal acknowledgement can be restored. */
  readonly dismissed: boolean
  /** Position of the acknowledgement; pass it to the restore. */
  readonly completion?: number
  /** Questions of a `question` item. */
  readonly questions: readonly InboxQuestion[]
  /** Whether a question was answered, and what. */
  readonly answer?: { readonly text: string; readonly choice?: string }
  /** Sandbox risk of an approval. */
  readonly risk?: { readonly level: 'low' | 'medium' | 'high'; readonly note: string }
  /** The tool call an approval decides. */
  readonly toolCall?: { readonly toolName: string; readonly arguments?: string; readonly sessionId: string }
  /** Drafted message of a draft item. */
  readonly draft?: { readonly to: readonly string[]; readonly subject?: string; readonly body: string }
  /** Evidence line of the item. */
  readonly basis?: string
  /** Task a review item concerns. */
  readonly task?: string
  /** Connector an alert asks to re-authorize. */
  readonly plugin?: string
  /** An alert offers actions such as retry. */
  readonly actions: number
}

/** Status of an allowance. */
export type AllowanceStatus = 'active' | 'revoked' | 'expired' | 'ended'

/** Fields of the `allowance` kind. */
export interface AllowanceFields {
  /** Person id of the agent. */
  readonly agent: string
  /** Tool name the allowance covers. */
  readonly capability: string
  readonly scope: 'session' | 'hour' | 'once'
  /** Person id of the member who granted it. */
  readonly by: string
  readonly createdAt: number
  readonly expiresAt?: number
  readonly session?: string
  readonly status: AllowanceStatus
  /** Inbox item that approved it. */
  readonly item?: string
  readonly uses: number
}

/** Kind of a checkpoint. */
export type CheckpointKind = 'checkpoint' | 'branch' | 'revert-request'

/** Fields of the `checkpoint` kind. */
export interface CheckpointFields {
  readonly session: string
  /** Name the member gave it; empty when unnamed. */
  readonly title: string
  readonly at: number
  readonly kind: CheckpointKind
  readonly status: 'open' | 'reverted'
  readonly from?: string
  readonly by: string
}

/** Fields of the thin `person` reader (replaced by the people area's kind when it lands). */
export interface PersonFields {
  readonly kind: 'human' | 'agent'
  readonly name: string
  readonly status: 'active' | 'retired'
  /** True for the person who views the entity. */
  readonly self: boolean
}

/** Names of the kinds this package serves. */
export const COMMS_KINDS = ['group', 'message', 'session', 'inbox', 'allowance', 'checkpoint'] as const

/** Kind name of the thin reader of people. */
export const PERSON_KIND = 'person'
