/**
 * Wire types and error mappings for resident profile controller RPCs.
 * @module @moonweaveai/orsus-experimental-resident-profile-controller/types
 */

import type { LocalizedText } from '@moonweaveai/orsus-package-manifest'
import type { Branded, BrandedNumber } from '@moonweaveai/orsus-brand'
import type { Trust } from '@moonweaveai/orsus-experimental-memory'
import type {
  Charter,
  ResidentState,
  ResidentThreadRecord,
  TriggerSpec,
} from '@moonweaveai/orsus-experimental-resident/types'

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

/** Kinds of access and ownership an archive removes or hands over. */
export type RevokedKind =
  | 'credential-grants' | 'scopes' | 'roles' | 'budget' | 'duties' | 'objectives' | 'schedules' | 'automations'
  | 'chat' | 'allowances'

/**
 * One consequence of archiving an agent.
 * `revoked`, `reassigned`, `paused`, and `read-only` took effect on `count` records; `unavailable` means the
 * service that owns that kind is not mounted or does not support the step, so the records are unchanged.
 */
export interface RevokedItem {
  readonly kind: RevokedKind
  readonly outcome: 'revoked' | 'reassigned' | 'paused' | 'read-only' | 'unavailable'
  /** Records affected. */
  readonly count: number
  /** Who received reassigned records, or why the step was unavailable. */
  readonly detail?: string
}

/** An archived agent: its access is revoked and its identity, memory, and history stay readable. */
export interface ArchiveAgentResult {
  readonly residentId: string
  readonly status: 'archived'
  /** What the archive revoked, reassigned, or paused; repeating a finished archive lists nothing. */
  readonly revoked: readonly RevokedItem[]
}

/** Name the agent to restore. */
export interface RestoreAgentRequest {
  readonly residentId: string
}

/** What a person or agent must give a restored agent again before it works as it did. */
export interface RegrantItem {
  /** `credential-grants`, `scopes`, and `roles` are granted again; `schedules` and `automations` are resumed. */
  readonly kind: 'credential-grants' | 'scopes' | 'roles' | 'schedules' | 'automations'
  readonly action: 'grant-again' | 'resume'
  /** Records that were revoked or paused and are still not back; absent when the count is not known. */
  readonly count?: number
}

/** A restored agent. Credential grants, scopes, and roles are not restored. */
export interface RestoreAgentResult {
  readonly residentId: string
  readonly status: 'active'
  readonly revision: number
  /** What must be granted again or resumed. */
  readonly regrant: readonly RegrantItem[]
}

/** One plugin that can be granted to an agent. */
export interface AgentPluginView {
  /** The id its tools attest, used as the `pluginPermissions` key. */
  readonly id: string
  /** `preset`: mounted into the agent when selected; `host`: provided by the Host; `mcp`: a connected MCP server. */
  readonly kind: 'preset' | 'host' | 'mcp'
  /** MCP server name, or the plugin id. */
  readonly label: string
  /** Package display title as the plugin pages show it; absent for MCP servers and modules without metadata. */
  readonly title?: LocalizedText
  /** Tools that can run with `read`. A tool whose effect depends on its arguments is in both lists. */
  readonly readTools: readonly string[]
  /** Tools that change something; they need `ask` or `write`. */
  readonly writeTools: readonly string[]
  /** Permissions that make a difference for this plugin. MCP writes still ask under the external-send limit. */
  readonly permissions: readonly AgentPluginPermission[]
  /** One-line description from the package metadata; absent for MCP servers and modules without metadata. */
  readonly blurb?: LocalizedText
  /** True when the plugin has a tool that changes something, so granting `ask` or `write` needs care. */
  readonly risky: boolean
  /** Where this plugin sends data outside the Host, such as the MCP server's name. Empty for Host plugins. */
  readonly dataDestinations: readonly LocalizedText[]
}

/** Names of the permission presets the catalog offers. */
export type PermissionPresetId = 'careful' | 'balanced' | 'hands-off'

/**
 * A named selection of one permission per plugin: `careful` reads only, `balanced` reads and asks before writing,
 * `hands-off` writes where a plugin offers it. A plugin without a fitting permission is not in the selection.
 */
export interface PermissionPreset {
  readonly id: PermissionPresetId
  readonly permissions: Readonly<Record<string, AgentPluginPermission>>
}

/** Something present in the Host that no permission can make available to an agent. */
export interface UngrantablePlugin {
  /** Tool name, preset module name, or `mcp:<server>`. */
  readonly id: string
  readonly kind: 'tool' | 'preset' | 'mcp'
  readonly reason: 'unattested-tool' | 'no-attested-tools' | 'mcp-not-connected'
  /** Package display title of a preset module. */
  readonly title?: LocalizedText
}

/** Grantable plugins of the preset that directly created agents use. */
export interface PluginCatalog {
  readonly presetId: string
  readonly plugins: readonly AgentPluginView[]
  readonly unavailable: readonly UngrantablePlugin[]
  /** Per-plugin permission vectors over `plugins`. */
  readonly presets: readonly PermissionPreset[]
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

/** What an agent is doing now, the same everywhere in the product. `offline` is an archived agent. */
export type AgentStateKind = 'idle' | 'thinking' | 'tool' | 'waiting' | 'paused' | 'failed' | 'offline'

/** The shared state of one agent. */
export interface AgentStateView {
  /** Resident id, or the built-in agent's id for plain Sessions. */
  readonly agentId: string
  readonly state: AgentStateKind
  /** Name of the tool in use, while `state` is `tool`. */
  readonly tool?: string
  /** Session the state comes from, when a live one is behind it. */
  readonly sessionId?: string
  /** Epoch milliseconds since which the state holds; 0 when unknown. */
  readonly since: number
  readonly task?: AgentActivityTask
}

/** What one live Session is doing, for every page that shows the same work. */
export interface LiveSessionView {
  readonly sessionId: string
  /** Resident id, or the built-in agent's id for a plain Session. */
  readonly agentId: string
  readonly state: 'thinking' | 'tool' | 'waiting'
  /** Name of the tool in use, while `state` is `tool`. */
  readonly tool?: string
  /** Epoch milliseconds at which the running turn was first seen. */
  readonly since: number
  /** Step of the running turn. */
  readonly step?: number
  /** Start of the newest text the model wrote in this turn, only for the Session's own person. */
  readonly text?: string
  readonly task?: AgentActivityTask
}

/** One complete answer of the followed live state; each replaces the one before. */
export interface AgentStatesFrame {
  /** Counts the changes the Host saw; every reader receives the same number for the same change. */
  readonly revision: number
  /** State of every agent the viewer may read, and of the built-in agent. */
  readonly agents: readonly AgentStateView[]
  /** The same state of the residents in the task vocabulary of `agentActivity`. */
  readonly activities: readonly AgentActivity[]
  /** Running Sessions of readable residents and the viewer's own plain Sessions. */
  readonly sessions: readonly LiveSessionView[]
}

/** What an agent is doing now. `refused` covers an unfinished lifecycle operation and a freeze. */
export type AgentActivityState = 'working' | 'idle' | 'paused' | 'refused' | 'archived'

/** The task an agent's open run belongs to. */
export interface AgentActivityTask {
  readonly runId: string
  readonly taskId: string
  readonly title: string
}

/** Read-only activity of one agent: its state and, while it works, the task. */
export interface AgentActivity {
  readonly residentId: string
  readonly state: AgentActivityState
  readonly task?: AgentActivityTask
  /** Live Session the agent works in. */
  readonly sessionId?: string
  /** Set while the agent works but needs the viewer to decide. */
  readonly waiting?: true
}

/** The plugin and MCP assignment of one agent. */
export interface AgentAssignment {
  readonly residentId: string
  /** Charter revision, the `expectedRevision` of the next assignment write. */
  readonly revision: number
  /** Permission of every plugin or MCP server (`mcp:<server>`) the agent can use. */
  readonly pluginPermissions: Readonly<Record<string, AgentPluginPermission>>
}

/** Replace the plugin and MCP assignment of one agent at the revision the editor read. */
export interface SetAgentAssignmentRequest {
  readonly residentId: string
  readonly expectedRevision: number
  readonly pluginPermissions: Readonly<Record<string, AgentPluginPermission>>
}

/** Humans and agents of the organization, archived agents included. */
export interface AgentRoster {
  readonly humans: readonly RosterHuman[]
  /** Agents whose persona page the viewer may read, oldest first. */
  readonly agents: readonly RosterAgent[]
  /** Whether the viewer may create, configure, archive, and restore agents. */
  readonly canManage: boolean
}

declare module '@moonweaveai/orsus-typert-protocol' {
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
    /** The creating agent already created its configured number of unarchived agents. */
    'resident-profile/creator-limit': {
      readonly creator: string
      readonly limit: number
    }
    /** A model-tool call needs the accountable owner's Inbox decision; repeating it after the decision completes it. */
    'resident-profile/approval-required': {
      readonly itemId: string
    }
    /** The charter changed after the editor read the revision it asked to update. */
    'resident-profile/revision-conflict': {
      readonly residentId: string
      readonly expectedRevision: number
      readonly currentRevision: number
    }
  }
}

/** What an agent may do without asking when it works on its own. */
export type WorksAloneAllow = 'tell' | 'ask' | 'act'

/** A change in the Space that makes an agent look, besides its interval. */
export type WorksAloneEvent = 'task' | 'comment'

/** The "Works on its own" setting of one agent. */
export interface WorksAloneSettings {
  readonly enabled: boolean
  /** What to look after, in the person's words; one thing per line. */
  readonly instructions: string
  /** Minutes between looks. */
  readonly everyMinutes: number
  readonly events: readonly WorksAloneEvent[]
  /** Local `HH:MM` window; `null` means all day. */
  readonly hours: { readonly start: string; readonly end: string } | null
  /** IANA time zone of {@link hours}. */
  readonly timeZone: string
  readonly allow: WorksAloneAllow
  /** Most looks in one day. */
  readonly dailyLimit: number
}

/** The setting with what the agent did last. */
export interface WorksAloneView extends WorksAloneSettings {
  /** False when this Host runs no heartbeat. */
  readonly available: boolean
  readonly canManage: boolean
  /** The newest look that ran or is running. */
  readonly last?: WorksAloneLook | undefined
}

/** One look of an agent. */
export interface WorksAloneLook {
  readonly at: number
  readonly state: 'running' | 'quiet' | 'reported' | 'needs-you' | 'failed'
  readonly summary?: string | undefined
  readonly sessionId?: string | undefined
}

/** Request to store the setting. */
export interface SetWorksAloneRequest {
  readonly residentId: string
  readonly settings: WorksAloneSettings
}

/** Result of one look started by a person. */
export interface TryWorksAloneResult {
  readonly started: boolean
  /** Why nothing started: `off`, `daily-cap`, `paused`, `previous-tick-running`, or another admission reason. */
  readonly reason?: string | undefined
  readonly sessionId?: string | undefined
}
