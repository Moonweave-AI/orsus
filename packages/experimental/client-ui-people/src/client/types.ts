/**
 * Entity vocabulary of the People pages: the `person`, `team`, and `role` kinds as the Host serves them.
 * @module @moonweaveai/dsh-experimental-client-ui-people/client
 */

import type { EntityBase } from '@moonweaveai/dsh-experimental-client-workspace-store/client'

/** A Space member or an agent. */
export interface PersonEntity extends EntityBase {
  readonly kind: 'human' | 'agent'
  readonly name: string
  readonly status: 'active' | 'invited' | 'retired'
  readonly email?: string
  readonly title?: string
  readonly about?: string
  readonly roleId?: string
  readonly model?: string
  readonly paused?: boolean
  readonly admin?: boolean
}

/** An organization team. `owner` is the person who holds its coordinator role. */
export interface TeamEntity extends EntityBase {
  readonly name: string
  readonly purpose: string
  readonly owner?: string
  readonly parent?: string
}

/** A role of a team. `holder` is absent while the role is vacant. */
export interface RoleEntity extends EntityBase {
  readonly name: string
  readonly team: string
  readonly desc: string
  readonly holder?: string
}

declare module '@moonweaveai/dsh-experimental-client-workspace-store/client' {
  interface WorkspaceKinds {
    /** Members and agents. */
    person: PersonEntity
    /** Organization teams. */
    team: TeamEntity
    /** Roles of the teams. */
    role: RoleEntity
  }
}
