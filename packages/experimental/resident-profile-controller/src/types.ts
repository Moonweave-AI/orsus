/**
 * Wire types and error mappings for resident profile controller RPCs.
 * @module @moonweaveai/dsh-experimental-resident-profile-controller/types
 */

import type { Branded, BrandedNumber } from '@moonweaveai/dsh-brand'
import type { Trust } from '@moonweaveai/dsh-experimental-memory'
import type {
  Charter,
  CharterPatch,
  ResidentState,
  ResidentThreadRecord,
  TriggerSpec,
} from '@moonweaveai/dsh-experimental-resident/types'

/**
 * Wire form of a domain value: branded strings and numbers become plain primitives and literal unions stay.
 * A {@link TriggerSpec} keeps its named JSON type. Typert Remote payloads cannot carry symbol-keyed brands.
 */
export type Unbranded<T> = T extends Branded<string>
  ? string
  : T extends BrandedNumber<string>
    ? number
    : T extends readonly (infer Item)[]
      ? readonly Unbranded<Item>[]
      : T extends TriggerSpec
        ? T
        : T extends object
          ? { readonly [Key in keyof T]: Unbranded<T[Key]> }
          : T

/** Request payload to read a resident's profile and active duties. */
export interface GetProfileRequest {
  /** The resident to inspect. */
  readonly residentId: string
}

/** Complete projection of a resident's charter, status, and active threads. */
export interface ResidentProfileView {
  /** The resident identity. */
  readonly residentId: string
  /** Human-readable resident name. */
  readonly name: string
  /** Current lifecycle state. */
  readonly state: ResidentState
  /** Effective duty admission pause, available when Duty is mounted. */
  readonly paused?: boolean
  /** Whether the current member may pause or resume this resident. */
  readonly canSetPaused?: boolean
  /** Currently applied charter revision number. */
  readonly revision: number
  /** Applied charter definition. */
  readonly charter: Unbranded<Charter>
  /** Effective duty specifications. */
  readonly duties: Unbranded<Charter['duties']>
  /** Effective autonomy matrix. */
  readonly autonomy: Unbranded<Charter['autonomy']>
  /** Latest applicable charter proposal addressed to the member. */
  readonly pendingCharter?: PendingCharterDraft
  /** Lifecycle status shown to people. */
  readonly status: AgentStatus
  /** Current roles in circles the viewer may read. */
  readonly roles: readonly RosterRole[]
  /** Editable configuration, absent for an agent stored without one. */
  readonly config?: AgentConfigurationView
  /** Whether the viewer may configure, archive, and restore this agent. */
  readonly canManage: boolean
  /** Current thread records for this resident. */
  readonly threads: Unbranded<readonly ResidentThreadRecord[]>
  /** Model spend recorded against the resident's own budget account, when it exists. */
  readonly spend?: ResidentProfileSpend
  /** Visible Space task executions attributed to the resident's threads. */
  readonly activity?: ResidentProfileActivity
}

/** Budget-ledger totals in US dollars for Host-local calendar periods. */
export interface ResidentProfileSpend {
  /** Recorded cost since the start of the Host's day. */
  readonly dailyUsd: number
  /** Recorded cost today and over the preceding 29 calendar days. */
  readonly last30DaysUsd: number
  /** Consecutive Host-local days from oldest to newest. Zero is a recorded account total for that day. */
  readonly dailyHistory?: readonly { readonly day: string; readonly costUsd: number }[]
  /** IANA name of the Host time zone used to assign charges to calendar days. */
  readonly historyTimeZone?: string
}

/** Recent authorized task execution records belonging to one resident. */
export interface ResidentProfileActivity {
  /** Recent executions, newest start first. */
  readonly recentRuns: readonly ResidentProfileRun[]
  /** Whether the latest list omits earlier executions within the coverage window. */
  readonly truncated?: boolean
}

/** One Space task execution bound to a Session of the resident. */
export interface ResidentProfileRun {
  readonly id: string
  readonly taskId: string
  readonly title: string
  readonly phase: 'starting' | 'running' | 'waiting' | 'paused' | 'failed' | 'cancelled' | 'submitted'
  readonly startedAt: number
  readonly endedAt?: number
}

/** Request to change resident duty admission. */
export interface SetResidentPausedRequest {
  /** Resident whose duties are affected. */
  readonly residentId: string
  /** Desired admission pause for this resident. */
  readonly paused: boolean
}

/** Effective duty admission after applying the resident-level change. */
export interface SetResidentPausedResult {
  /** True if a resident or global pause remains active. */
  readonly paused: boolean
}

/** Request payload to list valid facts for a resident. */
export interface ListFactsRequest {
  /** The resident whose facts to read. */
  readonly residentId: string
  /** Maximum number of facts to return. */
  readonly limit?: number
  /** Fact cursor to paginate after. */
  readonly after?: string
}

/** One current fact of a resident with instants in epoch milliseconds. */
export interface ResidentFactView {
  /** Fact id; the cursor for the next page. */
  readonly id: string
  /** What the fact states. */
  readonly statement: string
  /** Names the statement is about. */
  readonly entities: string[]
  /** Epoch milliseconds from which the fact holds. */
  readonly validFrom: number
  /** Epoch milliseconds from which the fact no longer holds, when a future invalidation is scheduled. */
  readonly invalidAt?: number
  /** Session event the fact was derived from. */
  readonly source: { readonly session: string; readonly seq: number }
  /** Trust level of the fact. */
  readonly trust: Trust
}

/** One page of current facts. */
export interface ResidentFactPage {
  /** Facts in recall list order. */
  readonly items: ResidentFactView[]
  /** The `after` value that continues the list; absent on the last page. */
  readonly next?: string
}

/** Request payload to invalidate a flawed fact. */
export interface CorrectFactRequest {
  /** The resident who owns the fact. */
  readonly residentId: string
  /** The fact to invalidate. */
  readonly factId: string
  /** Reason for the human correction. */
  readonly reason: string
}

/** Result confirming a fact invalidation. */
export interface CorrectFactResult {
  /** Invalidation confirmation marker. */
  readonly ok: true
}

/** Request payload to draft a charter proposal without applying it. */
export interface DraftCharterRequest {
  /** The resident whose charter to draft changes for. */
  readonly residentId: string
  /** Base revision the patch applies over. */
  readonly baseRevision: number
  /** Changes to the resident charter. */
  readonly patch: Unbranded<CharterPatch>
  /** Explanation for the proposed charter revision. */
  readonly reason: string
}

/** Result of drafting a charter revision. */
export interface DraftCharterResult {
  /** Staged charter revision proposal identifier. */
  readonly proposalId: string
  /** Proposal status. */
  readonly state: 'draft'
  /** Inbox approval attached to the draft when the Human Inbox is available. */
  readonly approvalId?: string
}

/** Stored charter proposal and approval used to restore an interrupted review. */
export interface PendingCharterDraft extends DraftCharterResult {
  /** Proposed next charter. */
  readonly charter: Unbranded<Charter>
  /** Original reason for the change. */
  readonly reason: string
}

/** Host-registered capabilities selected by stable id. */
export interface CapabilityInventory {
  /** Skills available in the unscoped Host skill registry. */
  readonly skills: readonly { readonly id: string; readonly label: string }[]
  /** Configured MCP server names. */
  readonly mcpServers: readonly { readonly id: string; readonly label: string }[]
}

/** Request to open the main thread of a resident. */
export interface OpenResidentThreadRequest {
  /** Resident to contact. */
  readonly residentId: string
}

/** Native Session backing the resident's main thread. */
export interface OpenResidentThreadResult {
  /** Session id to open in Workspace. */
  readonly sessionId: string
}

/** Request payload to apply an approved charter proposal. */
export interface ApplyCharterProposalRequest {
  /** The resident whose charter is updated. */
  readonly residentId: string
  /** Staged charter proposal identifier to apply. */
  readonly proposalId: string
  /** Approval reference recording the human decision. */
  readonly approvalId: string
}

/** Result of applying a charter proposal. */
export interface ApplyCharterProposalResult {
  /** Resident id whose charter was updated. */
  readonly residentId: string
  /** Newly applied charter revision number. */
  readonly revision: number
}

/** A Host service group that an agent operation depends on. */
export type AgentCapabilityName =
  | 'approval' | 'journal' | 'model' | 'organization' | 'plugins' | 'revocation'

/** Why an agent's lifecycle refuses an operation. */
export type AgentLifecycleRefusal =
  | 'creation-incomplete' | 'archive-incomplete' | 'restore-incomplete' | 'archived' | 'offboarding' | 'workforce-refused'

/** Access an agent has through one plugin: reads only, writes after a human approval, or writes. */
export type AgentPluginPermission = 'read' | 'ask' | 'write'

/** The configuration a human edits for an agent. An unlisted plugin is unavailable to it. */
export interface AgentConfigurationView {
  /** Model route as `provider/model`. */
  readonly model: string
  /** Instructions given to the agent. */
  readonly systemPrompt: string
  /** Permission of every plugin the agent can use, keyed by plugin id. */
  readonly pluginPermissions: Readonly<Record<string, AgentPluginPermission>>
}

/** Create an agent directly. */
export interface CreateAgentRequest {
  /** Caller-minted id of this creation; retry a failed response with the same id and identical fields. */
  readonly requestId: string
  /** Display name. */
  readonly name: string
  /** Vacant role to assign. Omitted, the agent has no role. */
  readonly roleId?: string
  /** Model route as `provider/model`. */
  readonly model: string
  /** Instructions given to the agent. */
  readonly systemPrompt: string
  /** Selected plugins and their permissions, using ids from `pluginCatalog`. */
  readonly pluginPermissions: Readonly<Record<string, AgentPluginPermission>>
}

/** A created agent. */
export interface CreateAgentResult {
  readonly residentId: string
  readonly personaPageId: string
  /** Current charter revision, the `expectedRevision` of the next update. */
  readonly revision: number
}

/** Change an agent's name or configuration at one observed revision. */
export interface UpdateAgentRequest {
  readonly residentId: string
  /** Revision the editor read. */
  readonly expectedRevision: number
  readonly name?: string
  readonly model?: string
  readonly systemPrompt?: string
  /** Replaces the whole plugin selection and its permissions. */
  readonly pluginPermissions?: Readonly<Record<string, AgentPluginPermission>>
}

/** The revision an update committed. */
export interface UpdateAgentResult {
  readonly residentId: string
  readonly revision: number
}

/** Name the agent to archive. */
export interface ArchiveAgentRequest {
  readonly residentId: string
}

/** An archived agent: its access is revoked and its identity, memory, and history stay readable. */
export interface ArchiveAgentResult {
  readonly residentId: string
  readonly status: 'archived'
}

/** Name the agent to restore. */
export interface RestoreAgentRequest {
  readonly residentId: string
}

/** A restored agent. Credential grants, scopes, and roles are not restored. */
export interface RestoreAgentResult {
  readonly residentId: string
  readonly status: 'active'
  readonly revision: number
}

/** One plugin that can be granted to an agent. */
export interface AgentPluginView {
  /** The id its tools attest, used as the `pluginPermissions` key. */
  readonly id: string
  /** `preset`: mounted into the agent when selected; `host`: provided by the Host; `mcp`: a connected MCP server. */
  readonly kind: 'preset' | 'host' | 'mcp'
  /** MCP server name, or the plugin id. */
  readonly label: string
  /** Tools that can run with `read`. A tool whose effect depends on its arguments is in both lists. */
  readonly readTools: readonly string[]
  /** Tools that change something; they need `ask` or `write`. */
  readonly writeTools: readonly string[]
  /** Permissions that make a difference for this plugin. MCP writes still ask under the external-send limit. */
  readonly permissions: readonly AgentPluginPermission[]
}

/** Something present in the Host that no permission can make available to an agent. */
export interface UngrantablePlugin {
  /** Tool name, preset module name, or `mcp:<server>`. */
  readonly id: string
  readonly kind: 'tool' | 'preset' | 'mcp'
  readonly reason: 'unattested-tool' | 'no-attested-tools' | 'mcp-not-connected'
}

/** Grantable plugins of the preset that directly created agents use. */
export interface PluginCatalog {
  readonly presetId: string
  readonly plugins: readonly AgentPluginView[]
  readonly unavailable: readonly UngrantablePlugin[]
}

/** One current role of a roster member, limited to circles the viewer may read. */
export interface RosterRole {
  readonly roleId: string
  readonly role: string
  readonly circleId: string
  readonly circle: string
}

/** `creating`, `archiving`, and `restoring` agents are refused every use until the operation finishes. */
export type AgentStatus = 'active' | 'creating' | 'archiving' | 'archived' | 'restoring'

/** One agent of the viewer's organization, with zero or more roles. */
export interface RosterAgent {
  readonly residentId: string
  readonly name: string
  readonly status: AgentStatus
  /** Whether a freeze or an unfinished lifecycle operation currently refuses the agent. */
  readonly frozen: boolean
  /** Charter revision, the `expectedRevision` of the next update. */
  readonly revision: number
  readonly personaPageId: string
  /** Selected model, absent for an agent stored without a configuration. */
  readonly model?: string
  /** Effective duty pause, when Duty is mounted. */
  readonly paused?: boolean
  /** State of the agent's Workforce record, when one exists. */
  readonly workforceState?: string
  readonly roles: readonly RosterRole[]
  readonly dailySpendUsd?: number
  readonly dailyBudgetUsd?: number
}

/** One human member of the viewer's Space. */
export interface RosterHuman {
  readonly principalId: string
  readonly name: string
  readonly spaceRole: string
  readonly roles: readonly RosterRole[]
}

/** Humans and agents of the organization, archived agents included. */
export interface AgentRoster {
  readonly humans: readonly RosterHuman[]
  /** Agents whose persona page the viewer may read, oldest first. */
  readonly agents: readonly RosterAgent[]
  /** Whether the viewer may create, configure, archive, and restore agents. */
  readonly canManage: boolean
}

declare module '@moonweaveai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** The call lacked a valid Space-authenticated Peer. */
    'resident-profile/unauthenticated': {
      readonly reason: string
    }
    /** The caller lacks permission or persona Space match. */
    'resident-profile/forbidden': {
      readonly reason: string
    }
    /** The resident was not found. */
    'resident-profile/not-found': {
      readonly residentId: string
    }
    /** The fact was absent, foreign to the resident, or already inactive. */
    'resident-profile/fact-not-found': {
      readonly residentId: string
      readonly factId: string
    }
    /** A service this operation needs is not mounted, so nothing was changed by the refused step. */
    'resident-profile/agent-unavailable': {
      readonly capability: AgentCapabilityName
    }
    /** An agent configuration field was refused before anything was written. */
    'resident-profile/invalid-agent': {
      readonly field: 'name' | 'model' | 'systemPrompt' | 'pluginPermissions' | 'charter'
      readonly pluginId?: string
    }
    /** The creation request id already identifies a different request. */
    'resident-profile/request-conflict': {
      readonly requestId: string
    }
    /** The requested role does not exist or already has a member. */
    'resident-profile/role-unavailable': {
      readonly roleId: string
      readonly reason: 'not-found' | 'occupied'
      /** Present when the creation already stored its agent, which stays refused until retried or archived. */
      readonly residentId?: string
    }
    /** The agent's current lifecycle refuses this operation. */
    'resident-profile/lifecycle-conflict': {
      readonly residentId: string
      readonly reason: AgentLifecycleRefusal
    }
    /** The deployment already has its maximum number of unarchived agents. */
    'resident-profile/agent-limit': {
      readonly limit: number
    }
    /** The charter draft conflicted with the current applied revision. */
    'resident-profile/revision-conflict': {
      readonly residentId: string
      readonly expectedRevision: number
      readonly currentRevision: number
    }
  }
}
