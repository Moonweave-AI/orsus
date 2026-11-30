/**
 * Entity vocabulary of the Customize page: the `plugin` and `skill` kinds as the Host serves them. The `person` kind
 * comes from the People pages, which merge it into the same map.
 * @module @moonweaveai/dsh-experimental-client-ui-customize/client
 */

import type {} from '@moonweaveai/dsh-experimental-client-ui-people/client'
import type { EntityBase } from '@moonweaveai/dsh-experimental-client-workspace-store/client'

/** An installable bundle (`kind: 'plugin'`) or an MCP server (`kind: 'connector'`, id `mcp:<server>`). */
export interface PluginEntity extends EntityBase {
  readonly kind: 'plugin' | 'connector'
  readonly name: string
  readonly desc: string
  readonly tier: 'core' | 'official' | 'workspace'
  readonly installed: boolean
  readonly on: boolean
  readonly version?: string
  /** Ids of the active agents that hold a grant for it. */
  readonly agents?: readonly string[]
  readonly conn?: 'ok' | 'signin' | 'error'
  readonly connNote?: string
}

/** A written instruction an agent can load; `name` and `desc` are `[中文, English]`. */
export interface SkillEntity extends EntityBase {
  readonly name: readonly [string, string]
  readonly desc: readonly [string, string]
  readonly body: string
  readonly scope: 'space' | 'personal' | 'plugin'
  readonly on: boolean
  readonly agents: readonly string[]
  readonly updatedAt: number
  readonly by: string
  readonly from?: string
  readonly draft?: boolean
  readonly trashed?: boolean
}

/** A credential reference: the name agents and plugins hold, never the secret. */
export interface CredentialEntity extends EntityBase {
  readonly name: string
  readonly provider: string
  /** Ids of the plugins that reference it. */
  readonly usedBy: readonly string[]
  readonly rotatedAt: number
  readonly by: string
}

/** A grant that lets an agent use one capability for a session or an hour without asking again. */
export interface AllowanceEntity extends EntityBase {
  readonly agent: string
  readonly capability: string
  readonly scope: 'session' | 'hour' | 'once'
  readonly by: string
  readonly createdAt: number
  readonly expiresAt?: number
  readonly status: 'active' | 'revoked' | 'expired' | 'ended'
  readonly uses: number
}

declare module '@moonweaveai/dsh-experimental-client-workspace-store/client' {
  interface WorkspaceKinds {
    /** Credential references. */
    credential: CredentialEntity
    /** Allowances of agents. */
    allowance: AllowanceEntity
    /** Plugins and connectors. */
    plugin: PluginEntity
    /** Skills. */
    skill: SkillEntity
  }
}
