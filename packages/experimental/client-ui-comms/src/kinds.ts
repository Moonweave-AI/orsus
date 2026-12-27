/**
 * Entity types of the communication kinds as the workspace store caches them. Importing this module merges the kinds
 * into `WorkspaceKinds`, so `store.act`, `selectKind('group')`, and the other store methods are typed for them.
 * @module @moonweaveai/orsus-experimental-client-ui-comms/kinds
 */

import type { EntityBase } from '@moonweaveai/orsus-experimental-client-workspace-store/client'
import type {
  AllowanceFields, CheckpointFields, GroupActiveWave, GroupFields, GroupFloorQueue, GroupLiveActivity, GroupLiveActivityPhase,
  GroupWaveStatus, GroupWaveStepView, InboxFields, MessageFields, MessageTraceStep, PersonFields, SessionFields,
  RoundAgentPhase, RoundAgentState, RoundReason,
} from '@moonweaveai/orsus-experimental-workspace-comms/types'

export type {
  GroupActiveWave, GroupFloorQueue, GroupLiveActivity, GroupLiveActivityPhase, GroupWaveStatus, GroupWaveStepView,
  RoundAgentPhase, RoundAgentState, RoundReason,
  MessageTraceStep,
}

/** One `group` entity: a direct message or a group as the viewing member sees it. */
export interface GroupEntity extends EntityBase, GroupFields {
  /** Live execution telemetry of Residents active in this conversation. */
  readonly liveActivities?: readonly GroupLiveActivity[]
  /** Active collaboration wave running in this conversation, when any. */
  readonly activeWave?: GroupActiveWave
  /** Active sequential floor queue in this conversation, when one or more agents are speaking or queued. */
  readonly floorQueue?: GroupFloorQueue
}
/** One `message` entity. */
export interface MessageEntity extends EntityBase, MessageFields {}
/** One work `session` entity. */
export interface SessionEntity extends EntityBase, SessionFields {}
/** One `inbox` entity projected for the viewing member. */
export interface InboxEntity extends EntityBase, InboxFields {}
/** One `allowance` entity. */
export interface AllowanceEntity extends EntityBase, AllowanceFields {}
/** One `checkpoint` entity. */
export interface CheckpointEntity extends EntityBase, CheckpointFields {}
/** One `person` entity, owned by the people area once it lands. */
export interface PersonEntity extends EntityBase, PersonFields {
  /** The person's role in the Space, as the people area serves it; `guest` is a viewer. */
  readonly spaceRole?: string
  /** Sessions a viewer may act in through an approved edit request; served on the viewer's own record only. */
  readonly grantedSessions?: readonly string[]
  /** Whether the agent is on hold, as the people area serves it. */
  readonly paused?: boolean
  /** State of the agent's own computer, as the people area serves it; absent when it has none yet. */
  readonly computer?: 'running' | 'stopped'
  /** Where the agent's work runs, as the people area serves it; absent means it may have its own computer. */
  readonly environment?: { readonly mode?: string }
}

declare module '@moonweaveai/orsus-experimental-client-workspace-store/client' {
  interface WorkspaceKinds {
    group: GroupEntity
    message: MessageEntity
    session: SessionEntity
    inbox: InboxEntity
    allowance: AllowanceEntity
    checkpoint: CheckpointEntity
    person: PersonEntity
  }
}
