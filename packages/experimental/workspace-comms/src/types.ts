/**
 * Browser-safe field vocabulary of the communication kinds: groups, messages, work sessions, Inbox items,
 * allowances, checkpoints, and the thin `person` reader. Each interface lists the fields a kind adds to the base
 * entity (`id` and `rev`). Person ids are the Space principal id of a human or the resident id of an agent, so one id
 * names the same person in every kind.
 * @module @moonweaveai/orsus-experimental-workspace-comms/types
 */

import type { ChatNotice, ChatTraceStep } from '@moonweaveai/orsus-experimental-space-chat/notice'
import type { ApprovalSource, InboxActivity, InboxRequest, InboxRiskMode, InboxWording } from '@moonweaveai/orsus-experimental-human-inbox/types'
import type { JsonValue } from '@moonweaveai/orsus-util-values'

/** Section of the Messages rail a group sits in for the viewing member. */
export type GroupSection = 'needs' | 'pinned' | 'groups' | 'direct' | 'hidden'

/** One visible agent-to-agent handoff in a group. */
export interface GroupHandoff {
  readonly threadId: string
  readonly from: string
  readonly to: string
  readonly state: string
  readonly hops: number
  /** Agent envelopes the thread may hold, its grants included. */
  readonly cap: number
  /** Envelopes members added for this thread. */
  readonly granted: number
  /** Envelopes a member can still add now; 0 when the button is not offered. */
  readonly grantable: number
  /** The deployment's hop limit. */
  readonly ceiling: number
}

/** One work Session linked to a group or direct message. */
export interface GroupSessionLink {
  readonly sessionId: string
  readonly linkedAt: number
  readonly linkedBy: string
}

/** Execution phase of a Resident currently active in a conversation. */
export type GroupLiveActivityPhase = 'planning' | 'thinking' | 'tool' | 'waiting-approval' | 'streaming'

/** One Resident's live execution telemetry projected onto a `group` entity. */
export interface GroupLiveActivity {
  readonly agentId: string
  readonly agentName?: string
  readonly phase: GroupLiveActivityPhase
  readonly currentToolLabel?: string
  readonly partialText?: string
  readonly waveId?: string
  readonly stepTitle?: string
  readonly startedAt?: number
  readonly updatedAt: number
  /** Live execution trace steps accumulated during the active turn. */
  readonly traceSteps?: readonly MessageTraceStep[]
}

/** Status of a collaboration wave or one of its steps. */
export type GroupWaveStatus = 'todo' | 'running' | 'input-required' | 'verifying' | 'done' | 'stopped' | 'failed'

/** One step inside an active collaboration wave projected onto a `group` entity. */
export interface GroupWaveStepView {
  readonly stepId: string
  readonly title: string
  readonly assigneeKind: 'human' | 'agent'
  readonly assigneeId: string
  readonly assigneeName?: string
  readonly objective: string
  readonly status: GroupWaveStatus
  readonly humanPrompt?: string
  readonly dependsOn: readonly string[]
  /** When work on the step began; absent for a step that has not started. */
  readonly startedAt?: number
  /** When the step ended; absent while it is open. */
  readonly endedAt?: number
}

/** Active collaboration wave projected onto a `group` entity. */
export interface GroupActiveWave {
  readonly waveId: string
  readonly mode: 'direct-single' | 'parallel-split' | 'mixed-human-agent-dag'
  readonly summary: string
  readonly status: GroupWaveStatus
  readonly steps: readonly GroupWaveStepView[]
  /** When the wave began. */
  readonly startedAt?: number
  readonly updatedAt: number
}

/** Where one agent stands in the current round of a conversation. */
export type RoundAgentPhase = 'queued' | 'starting' | 'running' | 'waiting-approval' | 'done' | 'failed' | 'stopped' | 'interrupted'

/** Why an agent failed, was stopped or was interrupted: a stable code the page translates, never a raw error text. */
export type RoundReason = 'person-stopped' | 'no-answer' | 'start-failed' | 'model-failed' | 'process-lost' | 'restarted' | 'not-allowed'

/** One agent's turn in the current round. */
export interface RoundAgentState {
  readonly resident: string
  readonly phase: RoundAgentPhase
  /** Epoch milliseconds at which this phase began. */
  readonly since: number
  /** Session of the turn, once it exists. */
  readonly sessionId?: string
  /** Why it failed, was stopped or was interrupted. */
  readonly reason?: RoundReason
  /** The turn started without memory because recall did not answer in time. */
  readonly withoutMemory?: boolean
  /** What the delivery said when the turn could not start, for a person to act on. Not translated. */
  readonly detail?: string
}

/** Live round of a conversation projected onto a `group` entity. */
export interface GroupFloorQueue {
  /** First running agent of the round, when one is running. */
  readonly speaking?: string
  /** 1-based position of the first active agent in the round. */
  readonly position: number
  /** Total agents in the round. */
  readonly total: number
  /** Queued agents in the order they were named. */
  readonly waiting: readonly string[]
  /** Every agent of the round in the order they were named; terminal phases stay until the next round starts. */
  readonly agents: readonly RoundAgentState[]
  /** Identity of the round, for stop, retry and continue. */
  readonly round: string
}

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
  /** Agents a message that mentions and names nobody reaches next, by the reply rule. Groups only. */
  readonly nextRecipients?: readonly string[]
  /** Session in which each agent answers here, by agent id; absent while none has one. */
  readonly agentSessions?: Readonly<Record<string, string>>
  /** One-line outcome of the group. */
  readonly outcome?: string
  /** Person id of the creator. */
  readonly by?: string
  /** Who answers a message that names no agent. */
  readonly replyMode?: 'lead' | 'mention' | 'all'
  /** Handoffs per message before the group freezes the thread. */
  readonly maxHops?: number
  /** Authoritative maximum total members allowed in a group (including creator). */
  readonly maxMembers?: number
  /** Configured ceiling of {@link maxHops}. */
  readonly maxHopLimit?: number
  /** Limit in force for a group without {@link maxHops}. */
  readonly defaultHopLimit?: number
  /** Person ids of members who left and keep read access. */
  readonly left: readonly string[]
  /** True while a deleted group waits for restore. */
  readonly trashed: boolean
  /** True when the other side of a direct message was retired. */
  readonly readOnly: boolean
  readonly sec: GroupSection
  /** Latest message cleared from this viewer’s history. */
  readonly clearedThrough?: { readonly at: number; readonly id: string }
  /** Messages this viewer deleted from their own view. */
  readonly removed?: readonly string[]
  /** Unread messages for the viewer. */
  readonly unread: number
  /** The viewer muted the conversation. */
  readonly muted: boolean
  /** An agent in the conversation has an open Inbox item for the viewer. */
  readonly needs: boolean
  /** Person id of the agent that needs the viewer. */
  readonly attn?: string
  /** Active or recent agent-to-agent handoffs in the group. */
  readonly handoffs?: readonly GroupHandoff[]
  /** Work sessions linked to the conversation. */
  readonly sessionLinks?: readonly GroupSessionLink[]
  /** Resident ids currently generating a reply in this conversation. */
  readonly typingAgents?: readonly string[]
  /** Live execution telemetry of Residents active in this conversation. */
  readonly liveActivities?: readonly GroupLiveActivity[]
  /** Active collaboration wave running in this conversation, when any. */
  readonly activeWave?: GroupActiveWave
  /** Active sequential floor queue in this conversation, when one or more agents are speaking or queued. */
  readonly floorQueue?: GroupFloorQueue
}

/** One file attached to a message, without its bytes. */
export interface MessageFile {
  readonly name: string
  readonly mediaType: string
}

/** One file attachment on a message with its id and decoded byte size. */
export interface MessageAttachment {
  readonly id: string
  readonly name: string
  readonly mediaType: string
  readonly size: number
}

/** One successful agent delivery run triggered by a message. */
export interface MessageRun {
  readonly resident: string
  readonly sessionId: string
  readonly via: 'direct' | 'duty'
}

/** One persisted execution trace step attached to an Agent's reply message, as the chat store records it. */
export type MessageTraceStep = ChatTraceStep

/** One structured reference carried by a message. */
export interface MessageRef {
  /** Sender-confirmed session excerpt visible to recipients. */
  readonly excerpt?: string
  /** UTF-16 offsets of the role labels inserted by the Host. Older excerpts have no offsets. */
  readonly excerptRoleOffsets?: readonly number[]
  readonly kind: string
  readonly id: string
}

/** Bus envelope metadata projected onto a handoff card message. */
export interface MessageHandoff {
  readonly envelopeId: string
  readonly threadId?: string
  readonly act?: string
  readonly from?: string
  readonly to?: string
}

/** Fields of the `message` kind. */
export interface MessageFields {
  /** Id of the quoted message when this one was forwarded. */
  readonly forwardedFrom?: string
  /** The quoted message was deleted, so the copy has no text. */
  readonly originalDeleted?: boolean
  /** Group id of the conversation. */
  readonly conv: string
  /** Person id of the author. */
  readonly from: string
  /** Message text; empty for a deleted message. */
  readonly text: string
  /** Typed form of a Host-written request, rendered in the reader's language in place of `text`. */
  readonly notice?: ChatNotice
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
  /** Stored file attachments with ids and byte sizes. */
  readonly attachments: readonly MessageAttachment[]
  /** Agent runs triggered by this message. */
  readonly runs?: readonly MessageRun[]
  /** Structured execution trace steps persisted on an Agent's reply message. */
  readonly traceSteps?: readonly MessageTraceStep[]
  /** Bus envelope metadata when the message projects an agent-bus handoff. */
  readonly handoff?: MessageHandoff
  /** Structured references carried by the message. */
  readonly refs: readonly MessageRef[]
  /** Canonical reference URLs verified for the author. */
  readonly referenceUrls?: readonly string[]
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

/** Workspace domain category surfaced in the Inbox page (`task` | `project` | `goal` | `calendar`). */
export type InboxDomainCategory = 'task' | 'project' | 'goal' | 'calendar'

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
  /** The Host accepts only `once`: the item demands a fresh decision, or it is a draft no agent wrote. */
  readonly onceOnly?: true
  /** A draft that names no Session, so the Host refuses `session`. */
  readonly sessionless?: true
  /** A stored allowance gave the decision; `decidedBy` then names who granted it. */
  readonly storedAllowance?: boolean
  /** The chosen `session` allowance was not stored: the agent had no open Session. */
  readonly allowanceNotStored?: true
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
  /** Sandbox risk of an approval. `sandboxMode` is present when `note` is the fixed English sentence about that mode. */
  readonly risk?: {
    readonly level: 'low' | 'medium' | 'high'
    readonly note: string
    readonly sandboxMode?: InboxRiskMode
    readonly tier?: 0 | 1 | 2 | 3
  }
  /** The tool call an approval decides. */
  readonly toolCall?: {
    readonly toolName: string
    readonly arguments?: string
    readonly sessionId: string
    readonly pluginId?: string
    readonly freshApproval?: boolean
    readonly jobScoped?: boolean
    /** What a standing answer also allows; present only when the asker stores such an answer. */
    readonly similar?: { readonly en: string; readonly [locale: string]: string }
  }
  /** Chat channel id associated with this approval when triggered from a `chat:<channelId>` thread. */
  readonly channelId?: string
  /** Work session of an agent that works on its own and asked for a person. */
  readonly workSession?: string
  /** Inbox section the underlying item was filed under. */
  readonly section?: string
  /** Canonical navigation URI for opening the originating channel, Session, or Inbox item. */
  readonly targetHref?: string
  /** Structured content of a host notice; readers render it instead of `title` and `body`. */
  readonly activity?: InboxActivity
  /** What made the policy ask for this approval. */
  readonly askedBy?: ApprovalSource
  /** What an agent asks to run, as dictionary keys; readers render it instead of `title`, `body`, and `consequence`. */
  readonly request?: InboxRequest
  /** Title and body as keys with values when Orsus wrote them; shown in the reader's language in place of the text. */
  readonly wording?: InboxWording
  /** Drafted message of a draft item. */
  readonly draft?: { readonly to: readonly string[]; readonly subject?: string; readonly body: string }
  /** Evidence line of the item. */
  readonly basis?: string
  /** Workspace domain category when the item belongs to Tasks, Projects, Calendar, or Goals. */
  readonly category?: InboxDomainCategory
  /** Task a review item or task-triggered item concerns. */
  readonly task?: string
  /** Project a project-triggered item concerns. */
  readonly project?: string
  /** Calendar block or schedule a calendar-triggered item concerns. */
  readonly calendar?: string
  /** Goal or key result a goal-triggered item concerns. */
  readonly goal?: string
  /** Replay operation metadata for an approval item. */
  readonly op?: { readonly action: string; readonly input: Readonly<Record<string, JsonValue>>; readonly actor: string }
  /** Connector an alert asks to re-authorize. */
  readonly plugin?: string
  /** Automation or schedule whose failed run an alert reports; it can be run again. */
  readonly automation?: string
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
  /** Human-readable label supplied when granting the allowance. */
  readonly label?: string
  readonly scope: 'session' | 'hour' | 'once' | 'always'
  /** Person id of the member who granted it; absent when no member could be named. */
  readonly by?: string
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
  readonly status: 'open' | 'reverted' | 'discarded'
  readonly from?: string
  readonly by: string
  /** Id of the workspace snapshot taken with the record. A record without one holds no files and cannot be reverted to. */
  readonly snapshot?: string
  /**
   * Set when the checkpoint kept the files that a revert, or the undo of a revert, replaced. `title` then names the
   * checkpoint that was restored or left, and is empty when that one has no name.
   */
  readonly replacedBy?: 'revert' | 'undo'
  /** Set on the checkpoint saved automatically when a Session starts. */
  readonly auto?: true
  /** Set with `replacedBy` when the checkpoint restored or left was the one saved at the start of its Session. */
  readonly ofStart?: true
  /** Product Session of a record that had no work session when it was saved. */
  readonly productSession?: string
  /** Why a start checkpoint holds no files. */
  readonly failure?: { readonly code: string; readonly detail: string }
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

/** One downsampled time-bucket entry in the Swarm timeline activity histogram. */
export interface SwarmTimelineBucket {
  readonly startMs: number
  readonly endMs: number
  readonly activeAgents: number
  readonly spanCount: number
  readonly tokenCount: number
  readonly errorCount: number
}

/** One page of a `querySwarmTimeline` window; the Host and the client name their own record types. */
export interface SwarmTimelinePage<Wave, Span, Handoff, Transition, TaskEvent> {
  readonly spaceId: string
  readonly earliestMs: number | null
  readonly latestMs: number | null
  readonly totalWaves: number
  readonly totalSpans: number
  readonly totalHandoffs: number
  readonly totalStateTransitions: number
  readonly totalTaskEvents: number
  readonly windowFromMs: number | null
  readonly windowToMs: number | null
  readonly bucketMs: number
  readonly buckets: readonly SwarmTimelineBucket[]
  readonly waves: readonly Wave[]
  readonly spans: readonly Span[]
  readonly handoffs: readonly Handoff[]
  readonly stateTransitions: readonly Transition[]
  readonly taskEvents: readonly TaskEvent[]
  readonly nextCursor: string | null
}

export type * from './swarm-work-types.ts'
