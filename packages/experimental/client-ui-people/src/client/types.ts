/**
 * Entity vocabulary of the People pages: the `person`, `team`, and `role` kinds as the Host serves them.
 * @module @moonweaveai/orsus-experimental-client-ui-people/client
 */

import type { EntityBase } from '@moonweaveai/orsus-experimental-client-workspace-store/client'

/** Execution environment section projected from an agent's charter. */
export interface AgentEnvironment {
  readonly mode: 'own' | 'project' | 'host' | 'ephemeral'
  readonly profile?: 'gui' | 'core'
  readonly request?: {
    readonly provider?: string
    readonly image?: string
  }
}

/** A Space member or an agent. */
export interface PersonEntity extends EntityBase {
  readonly kind: 'human' | 'agent'
  readonly name: string
  readonly status: 'active' | 'invited' | 'retired' | 'removed'
  readonly email?: string
  /** Optional account handle (for example a GitHub username). */
  readonly handle?: string | undefined
  /** Linked authentication providers (`google`, `github`, `apple`, `email`). */
  readonly providers?: readonly ('google' | 'github' | 'apple' | 'email')[] | undefined
  /** Shareable invite token for pending email invitations. */
  readonly inviteToken?: string | undefined
  readonly title?: string
  readonly about?: string
  /** Optional persisted bot silhouette & color specification (`"<shape>:<color>"`). */
  readonly avatar?: string
  readonly roleId?: string
  readonly reportsTo?: string
  readonly model?: string
  readonly prompt?: string
  readonly skills?: readonly string[]
  readonly environment?: AgentEnvironment
  readonly by?: string
  readonly createdBy?: string
  readonly state?: 'working' | 'thinking' | 'waiting' | 'blocked' | 'online' | 'idle' | 'none'
  readonly self?: boolean | undefined
  /** Space membership role of a human; `guest` may only read. */
  readonly spaceRole?: string | undefined
  readonly paused?: boolean
  /** State of the agent's own computer; absent when it has none yet. */
  readonly computer?: 'running' | 'stopped'
  readonly admin?: boolean
  /** The agent's own permission mode; null follows the workspace default. */
  readonly autonomy?: 'ask' | 'auto' | 'full' | null
  /** Plugin id to access level. */
  readonly perms?: Readonly<Record<string, 'off' | 'read' | 'ask' | 'write'>>
  /** Open Inbox items this agent posted and a human has to answer; absent when none. */
  readonly waiting?: readonly Waiting[]
}

/** One Inbox item an agent waits on. */
export interface Waiting {
  readonly id: string
  readonly title: string
  /** Epoch milliseconds the item was posted. */
  readonly at: number
}

/** A grant that lets an agent run one capability without asking, within a scope and a time. */
export interface AllowanceEntity extends EntityBase {
  readonly agent: string
  readonly capability: string
  readonly scope: string
  readonly by?: string
  readonly status: 'active' | 'revoked' | 'expired' | 'ended'
  readonly createdAt: number
  readonly expiresAt?: number | undefined
  readonly uses: number
}

/** An organization team. `owner` is the person who holds its coordinator role. */
export interface TeamEntity extends EntityBase {
  readonly name: string
  readonly purpose: string
  readonly owner?: string
  readonly parent?: string
  /** True for the team designated by the Space's default-team record. */
  readonly isDefault?: boolean | undefined
  /** Client locale key for a recorded default team with a provisioning name. */
  readonly nameKey?: 'team.default'
}

/** A role of a team. `holder` is absent while the role is vacant. */
export interface RoleEntity extends EntityBase {
  readonly name: string
  readonly team: string
  readonly desc: string
  readonly holder?: string
}

declare module '@moonweaveai/orsus-experimental-client-workspace-store/client' {
  interface WorkspaceKinds {
    /** Members and agents. */
    person: PersonEntity
    /** Organization teams. */
    team: TeamEntity
    /** Autonomy allowances of agents. */
    allowance: AllowanceEntity
    /** Roles of the teams. */
    role: RoleEntity
  }
}
