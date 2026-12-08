/**
 * Browser-safe resident vocabulary: branded ids, the charter, and the read
 * view served to clients. Values here are plain JSON data; nothing imports
 * the Host runtime.
 * @module @moonweaveai/orsus-experimental-resident/types
 */

export type { ResidentThreadRecord } from './threads-types.ts'

import type { Branded } from '@moonweaveai/orsus-brand'
import type { JsonValue } from '@moonweaveai/orsus-util-values'

/** Identifies one resident across Sessions, restarts, and model changes. */
export type ResidentId = Branded<'ResidentId'>

/**
 * Brand a resident id.
 * @param value - id minted by the resident registry or read from storage.
 * @returns the same string with its compile-time brand.
 */
export function ResidentId(value: string): ResidentId {
  return value as ResidentId
}

/** Identifies one standing duty inside a charter. */
export type DutyId = Branded<'DutyId'>

/**
 * Brand a duty id.
 * @param value - id unique within one charter.
 * @returns the same string with its compile-time brand.
 */
export function DutyId(value: string): DutyId {
  return value as DutyId
}

/** Names one line of work; one work thread of a resident holds a topic key. */
export type TopicKey = Branded<'TopicKey'>

/**
 * Brand a topic key.
 * @param value - non-empty topic key derived from a duty's topic-key rule.
 * @returns the same string with its compile-time brand.
 */
export function TopicKey(value: string): TopicKey {
  return value as TopicKey
}

/** Id of a human principal; the Space member registry owns its spelling. */
export type PrincipalId = string

/** Id of an agent preset; the agent preset registry owns its spelling. */
export type PresetId = string

/** L0 observe, L1 suggest, L2 act after approval, L3 act then report, L4 autonomous. */
export type AutonomyLevel = 0 | 1 | 2 | 3 | 4

/** Every action class the autonomy matrix covers. */
export const ACTION_CLASSES = [
  'read', 'write-domain', 'task', 'message-agent', 'message-human',
  'external-send', 'merge-deploy', 'spend', 'workforce',
] as const

/** Category of an action that a tool declares and the autonomy matrix limits. */
export type ActionClass = (typeof ACTION_CLASSES)[number]

/** Reference to a member of the organization, human or resident. */
export type MemberRef =
  | { readonly kind: 'human'; readonly principal: PrincipalId }
  | { readonly kind: 'agent'; readonly resident: ResidentId }

/** Every duty kind. */
export const DUTY_KINDS = ['watch', 'patrol', 'routine', 'respond', 'steward'] as const

/** What a standing duty obliges its resident to do. */
export type DutyKind = (typeof DUTY_KINDS)[number]

/** Every duty output requirement. */
export const DUTY_OUTPUTS = ['report-page', 'message', 'task-proposal', 'memory-only'] as const

/** Where the result of a duty activation is delivered. */
export type DutyOutput = (typeof DUTY_OUTPUTS)[number]

/**
 * Approval by a human, supplied by the caller of an operation that needs one.
 * The resident registry checks it against the proposed persona page when
 * provisioning and the current persona page when amending or archiving.
 * A rejecting verdict raises `CharterApprovalRejected`. An unavailable or
 * failed approval check raises `CharterVerificationFailed`.
 * Provisioning and amendments record accepted approvals on the charter
 * revision. Archiving records the approval as `archivedBy` on the resident.
 */
export interface ApprovalRef {
  readonly kind: 'human'
  readonly principal: PrincipalId
  /** When the human approved. */
  readonly at: Date
  /** Id of the approval request this reference answers. */
  readonly requestId: string
}

/** An {@link ApprovalRef} as stored and served: plain JSON with `at` in epoch milliseconds. */
export interface ApprovalRecord {
  readonly kind: 'human'
  readonly principal: PrincipalId
  /** Epoch milliseconds. */
  readonly at: number
  readonly requestId: string
}

/** The role a resident fills; `roleId` is filled once the organization package assigns one. */
export interface RoleRef {
  readonly title: string
  readonly roleId?: string | undefined
}

/** A Space page or project-graph object that a charter names as a domain or grant. */
export interface ScopeRef {
  readonly kind: 'space-page' | 'project-object'
  readonly id: string
}

/** Access a charter grants on one scope. */
export interface ScopeGrant {
  readonly scope: ScopeRef
  readonly access: 'read' | 'write'
}

/** Spending limits of a resident; absent limits mean no limit from this policy. */
export interface BudgetPolicy {
  readonly dailyTokenLimit?: number | undefined
  readonly dailyCostLimitUsd?: number | undefined
}

/** A recurring time window, such as quiet hours: it opens at each cron match and lasts `durationMinutes`. */
export interface CronWindow {
  readonly cron: string
  readonly durationMinutes: number
  readonly timeZone?: string | undefined
}

/** A page in a Space. */
export interface PageRef {
  readonly spaceId: string
  readonly pageId: string
}

/** A key performance indicator tracked for the resident. */
export interface KpiBinding {
  readonly metric: string
  readonly target?: number | undefined
}

/** A skill, resolved by name through the skill registry. */
export interface SkillRef {
  readonly skill: string
}

/**
 * One trigger of a duty. The resident registry stores it without interpreting
 * it; the trigger source registered under `kind` defines `config`.
 */
export interface TriggerSpec {
  readonly kind: string
  readonly config: { readonly [key: string]: JsonValue }
}

/** Rule that derives a topic key from a trigger; interpreted by the duty package. */
export interface TopicKeyRule {
  readonly template: string
}

/** One standing obligation of a resident. */
export interface DutySpec {
  readonly id: DutyId
  readonly kind: DutyKind
  readonly triggers: readonly TriggerSpec[]
  readonly procedure: SkillRef | string
  readonly output: DutyOutput
  readonly autonomy: AutonomyLevel
  readonly topicKey: TopicKeyRule
  readonly cooldownMs: number
  readonly maxActivationsPerDay: number
  readonly responseDeadlineMs?: number | undefined
}

/** Every plugin permission level, from least to most access. */
export const PLUGIN_PERMISSIONS = ['read', 'ask', 'write'] as const

/** Access a resident has through one selected plugin: reads only, writes after a human approval, or writes. */
export type PluginPermission = (typeof PLUGIN_PERMISSIONS)[number]

/** Plugin id prefix of a selected MCP server. */
export const MCP_PLUGIN_PREFIX = 'mcp:'

/** Preset module that gives an agent the skill capability. */
export const SKILL_PLUGIN_ID = '@moonweaveai/orsus-tool-skill'

/** Built-in harness identifiers selectable per Resident agent. */
export const RESIDENT_HARNESS_IDS = [
  'orsus',
  'codex',
  'antigravity',
  'opencode',
  'claude-code',
  'gemini-cli',
] as const

/** Pattern matching a leading `[orsus:harness=<id>]` charter directive inside `systemPrompt`. */
const HARNESS_DIRECTIVE_RE = /^\[orsus:harness=([a-z0-9][a-z0-9_-]{0,47})\]\s*/iu

/** Model, instructions and capability selections approved for a resident. */
export interface AgentCapabilityConfig {
  readonly model: string
  readonly systemPrompt: string
  /**
   * Optional execution harness binding (`'orsus'`, `'codex'`, `'antigravity'`, `'opencode'`,
   * `'claude-code'`, `'gemini-cli'`, or custom id).
   */
  readonly harnessId?: string | undefined
  /**
   * Skill names the resident may load. An empty list admits no skill, except when `pluginPermissions`
   * names {@link SKILL_PLUGIN_ID}: then an empty list admits every skill the Agent can see.
   */
  readonly skills: readonly string[]
  readonly mcpServers: readonly string[]
  readonly plugins: readonly string[]
  /**
   * Permission per selected plugin id: a module name in `plugins`, or {@link MCP_PLUGIN_PREFIX}
   * followed by a name in `mcpServers`. An agent stored without this map reads every plugin; with the map,
   * a plugin id without an entry is unavailable. Read it through {@link pluginPermission}.
   */
  readonly pluginPermissions?: Readonly<Record<string, PluginPermission>> | undefined
}

/**
 * Extract an explicit `[orsus:harness=<id>]` binding directive from a persona prompt string.
 * @param systemPrompt - raw persona prompt text.
 * @returns normalized harness id (e.g. `'codex'`), or `undefined` when absent.
 */
export function extractHarnessDirective(systemPrompt: string | undefined): string | undefined {
  if (systemPrompt === undefined) return undefined
  const match = HARNESS_DIRECTIVE_RE.exec(systemPrompt.trimStart())
  return match?.[1]?.toLowerCase()
}

/**
 * Resolve the effective execution harness id bound to a resident charter.
 * Checks explicit `charter.harnessId`, then `charter.capabilities.harnessId`, then a leading
 * `[orsus:harness=<id>]` directive inside `charter.capabilities.systemPrompt`, defaulting to `'orsus'`.
 * @param charter - resident charter or partial capability fields.
 * @returns canonical harness id (default `'orsus'`).
 */
export function resolveResidentHarnessId(
  charter: Pick<Charter, 'harnessId' | 'capabilities'>,
): string {
  const explicit = charter.harnessId?.trim().toLowerCase()
  if (explicit !== undefined && explicit.length > 0) return explicit
  const capHarness = charter.capabilities?.harnessId?.trim().toLowerCase()
  if (capHarness !== undefined && capHarness.length > 0) return capHarness
  return extractHarnessDirective(charter.capabilities?.systemPrompt) ?? 'orsus'
}

/**
 * List the plugin ids a capability selection enables.
 * @param config - selected plugins and MCP servers.
 * @returns each preset module name, then each MCP server under its prefixed id, without duplicates.
 */
export function selectedPluginIds(config: Pick<AgentCapabilityConfig, 'plugins' | 'mcpServers'>): readonly string[] {
  return [...new Set([...config.plugins, ...config.mcpServers.map(server => `${MCP_PLUGIN_PREFIX}${server}`)])]
}

/**
 * Read the permission an agent has for one plugin.
 * @param config - the charter's capability selection; absent for an agent stored without one.
 * @param pluginId - a module name, or {@link MCP_PLUGIN_PREFIX} followed by an MCP server name.
 * @returns `read` without a stored map; otherwise the stored entry, or undefined when the plugin is unavailable.
 */
export function pluginPermission(config: AgentCapabilityConfig | undefined, pluginId: string): PluginPermission | undefined {
  const stored = config?.pluginPermissions
  if (stored === undefined) return 'read'
  return Object.hasOwn(stored, pluginId) ? stored[pluginId] : undefined
}

/**
 * Give every available selected plugin its permission.
 * @param config - a stored or proposed capability selection.
 * @returns one entry per selected plugin id that {@link pluginPermission} makes available.
 */
export function resolvePluginPermissions(config: AgentCapabilityConfig): Readonly<Record<string, PluginPermission>> {
  return Object.fromEntries(selectedPluginIds(config).flatMap((id) => {
    const permission = pluginPermission(config, id)
    return permission === undefined ? [] : [[id, permission] as const]
  }))
}

/** How a resident's Agent obtains its environment; the environment plugin gives each mode its meaning. */
export type CharterEnvironmentMode = 'own' | 'project' | 'host' | 'ephemeral'

/** Egress network policy of a {@link CharterEnvironmentRequest}. */
export interface CharterEnvironmentNetwork {
  /** Base egress posture. */
  readonly posture: 'balanced' | 'strict' | 'disabled'
  /** Optional policy identifier managed by `ctx.egress`. */
  readonly policyId?: string | undefined
  /** Additional explicitly allowed domains. */
  readonly allow?: readonly string[] | undefined
  /** Explicitly denied domains. */
  readonly deny?: readonly string[] | undefined
}

/** Desktop/container image profile for a resident environment. */
export type CharterEnvironmentProfile = 'gui' | 'core'

/** Request overrides stored in a charter `environment` section; fields it omits are filled when the environment is resolved. */
export interface CharterEnvironmentRequest {
  /** Explicit single provider kind; mutually exclusive with `providers`. */
  readonly provider?: string | undefined
  /** Explicit preference-ordered provider list; mutually exclusive with `provider`. */
  readonly providers?: readonly string[] | undefined
  /** Role profile used when neither `provider` nor `providers` is set. */
  readonly profile?: 'isolated' | 'session' | undefined
  /** Desktop or headless image profile hint (`'gui'` resolves `env-gui`; `'core'` resolves `env-core`). */
  readonly desktopProfile?: CharterEnvironmentProfile | undefined
  /** Digest-pinned OCI image reference. */
  readonly image?: string | undefined
  /** Volume mounts to attach. */
  readonly volumes?: readonly { readonly name: string; readonly mountPath: string; readonly readOnly: boolean }[] | undefined
  /** Egress network policy. */
  readonly network?: CharterEnvironmentNetwork | undefined
  /** Resource overrides. */
  readonly resources?: {
    readonly cpus?: number | undefined
    readonly memoryMiB?: number | undefined
    readonly gpus?: number | undefined
  } | undefined
  /** Idle suspend timeout override in minutes. */
  readonly idleSuspendMinutes?: number | undefined
  /** Idle destroy window override in days. */
  readonly destroyAfterDays?: number | undefined
  /** GUI idle stop timeout override in minutes. */
  readonly guiIdleStopMinutes?: number | undefined
}

/**
 * The `environment` section of a {@link Charter}.
 * `provider` and `providers` are ignored in `host` mode, which always selects the `host` provider.
 */
export interface CharterEnvironment {
  /** How the Agent obtains its environment. */
  readonly mode: CharterEnvironmentMode
  /** Desktop or headless image profile (`'gui'` provisions a virtual desktop with persistent Chromium). */
  readonly profile?: CharterEnvironmentProfile | undefined
  /** Whether per-agent persistent volumes (`/workspace`, `/workspace/.chromium-profile`) are retained across restarts. */
  readonly persistentVolumes?: boolean | undefined
  /** Whether to degrade gracefully to the Host world with a structured reason when no isolated container runtime is running. */
  readonly autoFallbackToHost?: boolean | undefined
  /** Request overrides: provider, image, resources, network policy, and lifecycle timers. */
  readonly request?: CharterEnvironmentRequest | undefined
}

/**
 * Default charter environment policy assigned to newly provisioned residents when no explicit
 * `environment` section is supplied: per-agent isolated persistent virtual desktop with safe Host fallback.
 */
export const DEFAULT_RESIDENT_CHARTER_ENVIRONMENT: CharterEnvironment = Object.freeze({
  mode: 'own',
  profile: 'gui',
  persistentVolumes: true,
  autoFallbackToHost: true,
})

/**
 * A daily local-time window from `start` (inclusive) to `end` (exclusive), each `HH:MM` on a 24-hour clock.
 * A `start` after `end` crosses midnight.
 */
export interface HeartbeatWindow {
  readonly start: string
  readonly end: string
}

/**
 * The `heartbeat` section of a {@link Charter}: how often the resident wakes without a human request, when it may,
 * what it checks, and how much of its daily budget idle work may spend. The heartbeat plugin resolves every omitted
 * field from its configuration.
 */
export interface CharterHeartbeat {
  /** Minutes between ticks. */
  readonly intervalMinutes?: number | undefined
  /** Maximum deviation in minutes either way; must be below the interval. */
  readonly jitterMinutes?: number | undefined
  /** IANA time zone that interprets the windows and the budget day. */
  readonly timeZone?: string | undefined
  /** Ticks run only inside this window. Absent means all day. */
  readonly activeHours?: HeartbeatWindow | undefined
  /** Windows in which a tick is deferred even inside the active hours. */
  readonly quietHours?: readonly HeartbeatWindow[] | undefined
  /** Short instructions that open every tick, such as `Check the release calendar`. */
  readonly checklist?: readonly string[] | undefined
  /** Share in [0, 1] of the daily cost limit that idle ticks may spend; the plugin also applies its daily idle cap. */
  readonly idleBudgetShare?: number | undefined
}

/** Definition of what a resident is, may do, and answers for. One revision of it is current at a time. */
export interface Charter {
  readonly capabilities?: AgentCapabilityConfig | undefined
  readonly residentId: ResidentId
  /** Starts at 1 and grows by exactly 1 per amendment. */
  readonly revision: number
  /** Role named when the charter was written. Absent for a resident whose charter names none. */
  readonly role?: RoleRef | undefined
  readonly purpose: string
  readonly domains: readonly ScopeRef[]
  readonly accountabilities: readonly string[]
  readonly duties: readonly DutySpec[]
  readonly autonomy: Readonly<Record<ActionClass, AutonomyLevel>>
  readonly budget: BudgetPolicy
  readonly scopes: readonly ScopeGrant[]
  readonly escalation: readonly MemberRef[]
  readonly quietHours: readonly CronWindow[]
  readonly presetId: PresetId
  readonly personaPage: PageRef
  readonly kpis: readonly KpiBinding[]
  /**
   * Environment the resident's tools run in. Absent keeps the resident in the Host world. A change is a protected
   * amendment: host mode, wider egress, GPUs, and host mounts need a human approval.
   */
  readonly environment?: CharterEnvironment | undefined
  /**
   * Idle-time behavior of the resident. Absent means the resident has no heartbeat. A change is a protected
   * amendment: the checklist steers unattended work and the idle share spends budget.
   */
  readonly heartbeat?: CharterHeartbeat | undefined
  /**
   * Optional execution harness identifier (`'orsus'`, `'codex'`, `'antigravity'`, `'opencode'`, `'claude-code'`,
   * `'gemini-cli'`, or a custom harness id). Absent defaults to `'orsus'`.
   */
  readonly harnessId?: string | undefined
}

/** Charter content supplied by a caller; the registry assigns the resident id and the revision. */
export type CharterDraft = Omit<Charter, 'residentId' | 'revision'>

/** Fields of a charter to replace in an amendment; absent fields keep their current value. */
export type CharterPatch = Partial<CharterDraft>

/**
 * Lifecycle state of a resident. Provisioning and reactivation produce `active`, and archiving produces
 * `archived`. `probation` and `dormant` occur only on rows written before storage domain version 4 that
 * had an admission freeze or offboarding fence when they were upgraded.
 */
export type ResidentState = 'probation' | 'active' | 'dormant' | 'archived'

/** A resident with its current charter, as served to Hosts and clients. */
export interface ResidentView {
  readonly id: ResidentId
  readonly name: string
  readonly state: ResidentState
  /** Equals `charter.revision`. */
  readonly charterRevision: number
  readonly charter: Charter
  /** Epoch milliseconds. */
  readonly createdAt: number
  /** Epoch milliseconds; present exactly when `state` is `archived`. */
  readonly archivedAt?: number | undefined
  /** The approval that archived the resident; present exactly when `state` is `archived`. */
  readonly archivedBy?: ApprovalRecord | undefined
}
