/**
 * State and commands of the Customize page over one workspace store. Components read {@link CustomizeModel} and call
 * the commands; nothing here touches React.
 * @module @moonweaveai/orsus-experimental-client-ui-customize/controller
 */

import { kit } from '@moonweaveai/orsus-client-ui-primitives'
import type { EntityOf, KindView, Source, StoreResult, WorkspaceStore } from '@moonweaveai/orsus-experimental-client-workspace-store/client'
import type { I18nText } from '@moonweaveai/orsus-experimental-workspace-domain/types'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import type { UniversalInstallInput } from '@moonweaveai/orsus-experimental-workspace-people/extension-types'
import type { CustomizeKey } from './locales.ts'
import type {
  AutomationEntity, ExtensionDomainCategory, PluginEntity, ProjectEntity, ScheduleEntity, SkillEntity,
} from './types.ts'

/** Per-agent permission level for a plugin or MCP connector. */
export type PluginAccessLevel = 'off' | 'read' | 'ask' | 'write'

/** An agent as the skill editor and the plugin detail page list it. */
export interface AgentRef {
  readonly id: string
  readonly name: string
  readonly avatar?: string | undefined
  readonly perms?: Readonly<Record<string, PluginAccessLevel>> | undefined
}

/** A visible group that can supply a human message to a reply draft. */
export interface ReplyGroup {
  readonly id: string
  readonly name: string
  readonly members: readonly string[]
}

/** A project reference shown on automations. */
export interface ProjectRef {
  readonly id: string
  readonly name: string
}

/** One action execution receipt recorded inside a run history row. */
export interface ActionReceiptView {
  readonly index: number
  readonly kind: string
  readonly status: string
  readonly detail?: string | undefined
  readonly inboxItem?: string | undefined
  readonly durationMs?: number | undefined
  readonly sessionId?: string | undefined
  readonly createdPageId?: string | undefined
  /** The step asks for Full access that its rule's authorizer cannot give, so it ran as "Approve for me". */
  readonly fullAccessRefused?: boolean | undefined
}

/** One execution log entry of a schedule or automation. */
export interface AutomationHistoryEntry {
  readonly id: string
  readonly at: number
  readonly status: 'ok' | 'failed'
  readonly outcome?: string | undefined
  readonly by: string
  readonly manual?: boolean | undefined
  readonly durationMs?: number | undefined
  /** Why the run was skipped, refused, or cancelled. */
  readonly reason?: string | undefined
  readonly receipts?: readonly ActionReceiptView[] | undefined
}

/** Unified view of a schedule or event-driven automation row. */
export interface AutomationItem {
  readonly kind: 'schedule' | 'automation'
  readonly id: string
  readonly title: string
  readonly owner: string
  readonly cadence: string
  readonly project?: string | undefined
  readonly on: boolean
  readonly instruction?: string | undefined
  readonly overlap: 'skip' | 'queue' | 'allow'
  readonly notify: boolean
  readonly triggerSpec?: Readonly<Record<string, JsonValue>> | undefined
  readonly actions?: readonly Readonly<Record<string, JsonValue>>[] | undefined
  readonly history: readonly AutomationHistoryEntry[]
  /** Stored condition tree. */
  readonly conditions?: Readonly<Record<string, JsonValue>> | undefined
  /** Member whose access the runs use; only this member may change the rule. */
  readonly authorizer?: string | undefined
  /** Latest run and runs of the last 30 days, kept by the Host after old history is gone. */
  readonly lastRun?: { readonly at: number; readonly outcome: string } | undefined
  readonly runs30d?: number | undefined
  /** Runs started per local calendar day, keyed by days from 1970-01-01 to that date, in the last 30 days. */
  readonly runDays?: Readonly<Record<string, number>> | undefined
  /** Name of the team the rule works for. */
  readonly team?: string | undefined
  readonly createdAt?: number | undefined
  /** Where the rule was made, when it was made in a conversation or by an agent. */
  readonly origin?: { readonly sessionId?: string | undefined; readonly residentId?: string | undefined } | undefined
  /** Why a rule that uses a connected app cannot run now. */
  readonly unavailable?: string | undefined
  /** The agent step asks first, because of the rule's limit or the agent's permissions. */
  readonly holds?: 'rule' | 'agent' | undefined
  /** Runs the agent took today and its daily limit; `own` marks the limit of the agent's own duty. */
  readonly today?: { readonly used: number; readonly limit: number; readonly own?: true | undefined } | undefined
}

/** Fields written by the automation editor. */
export interface AutomationDraft {
  readonly kind: 'schedule' | 'automation'
  readonly title: string
  readonly owner?: string | undefined
  readonly cadence: string
  readonly project?: string | undefined
  readonly instruction?: string | undefined
  readonly overlap: 'skip' | 'queue' | 'allow'
  readonly notify: boolean
  readonly triggerSpec?: Readonly<Record<string, JsonValue>> | undefined
  readonly actions?: readonly Readonly<Record<string, JsonValue>>[] | undefined
  readonly conditions?: Readonly<Record<string, JsonValue>> | undefined
  readonly approveExternal?: boolean | undefined
  /** False saves a new rule switched off. */
  readonly on?: boolean | undefined
}

/** What the Customize page reads. */
export interface CustomizeModel {
  /** The signed-in member may only read this Space. */
  readonly viewer?: boolean | undefined
  readonly status: 'loading' | 'error' | 'ready'
  /** Bundles, installed or not. */
  readonly plugins: readonly PluginEntity[]
  readonly connectors: readonly PluginEntity[]
  /** Skills that are not in the trash. */
  readonly skills: readonly SkillEntity[]
  /** Skills in the trash, restorable. */
  readonly trashed: readonly SkillEntity[]
  readonly automations: readonly AutomationItem[]
  readonly projects: readonly ProjectRef[]
  readonly replyGroups?: readonly ReplyGroup[]
  readonly agents: readonly AgentRef[]
  /** False while the change stream is down; the page shows its offline notice. */
  readonly online: boolean
  /** True until the first answer for schedules and automation rules arrived. */
  readonly rulesPending?: boolean | undefined
  /** The signed-in member. */
  readonly selfId?: string | undefined
  /** Everybody an automation can name as owner. */
  readonly people?: readonly { readonly id: string; readonly name: string }[] | undefined
}

/** Result of an action as the components need it. */
export type Outcome =
  | { readonly ok: true; readonly value: JsonValue; readonly undo?: () => Promise<Outcome> }
  | {
    readonly ok: false
    readonly key: CustomizeKey
    /** Pending Inbox approval or draft identifier when one is available. */
    readonly draftId?: string | undefined
    /** True when the UI may safely offer a retry or re-inspect affordance. */
    readonly retryable?: boolean | undefined
    /** Packages whose install scripts wait for permission. */
    readonly pendingBuilds?: readonly string[] | undefined
    /** Optional rollback handle when a staged install failed after partial work. */
    readonly rollback?: (() => Promise<Outcome>) | undefined
  }

const REASONS = new Set<string>([
  'plugin.not-found', 'plugin.is-connector', 'plugin.change-failed', 'plugin.manager-absent',
  'plugin.installed', 'plugin.protected', 'plugin.not-installed', 'plugin.builds-pending',
  'skill.not-found', 'agent.model-required', 'agent.name-taken',
  'connector.runtime-absent', 'automation.invalid', 'automation.schedule-unparsed', 'people.manager-only', 'act.viewer',
  'extension.invalid-source', 'extension.fetch-failed', 'extension.empty-import', 'extension.hidden-value',
  'CAPABILITY_APPROVAL_REQUIRED', 'CAPABILITY_DIGEST_MISMATCH', 'CAPABILITY_SCOPE_DENIED',
])

const RETRYABLE_REASONS = new Set<CustomizeKey>([
  'reason.CAPABILITY_APPROVAL_REQUIRED',
  'reason.CAPABILITY_DIGEST_MISMATCH',
  'reason.extension.fetch-failed',
  'reason.plugin.change-failed',
])

function readDraftId(result: StoreResult): string | undefined {
  if (result.ok) return undefined
  if (result.status === 'pending' && 'itemId' in result && typeof result.itemId === 'string' && result.itemId.trim() !== '') {
    return result.itemId.trim()
  }
  if ('reason' in result) {
    const params = result.reason.params
    const raw = params?.['draftId'] ?? params?.['drafts']
    if (typeof raw === 'string' && raw.trim() !== '') return raw.trim()
  }
  return undefined
}

/** Package names of a refused install, which the Host joins with commas. */
function readPendingBuilds(result: StoreResult): readonly string[] {
  if (result.ok || !('reason' in result) || result.reason.key !== 'plugin.builds-pending') return []
  const builds = result.reason.params?.['builds']
  return typeof builds === 'string' ? builds.split(',').filter(name => name !== '') : []
}

/**
 * Pick the dictionary key for a refusal.
 * @param reason - Host refusal text.
 * @returns `reason.<key>` for a known Host reason, otherwise the generic key.
 */
export const reasonKey: (reason: I18nText) => CustomizeKey = kit.knownReasonKey<CustomizeKey>(REASONS, 'reason.generic')

/**
 * Convert a store result into an outcome.
 * @param result - result of `act` or `undo`.
 * @returns success with an undo callback when the action can be reversed, otherwise the dictionary key that explains it.
 */
export function outcomeOf(result: StoreResult): Outcome {
  const mapped = kit.mapStoreOutcome(result, reasonKey)
  if (mapped.ok) return mapped
  const draftId = readDraftId(result)
  const pendingBuilds = readPendingBuilds(result)
  const retryable = RETRYABLE_REASONS.has(mapped.key)
  return {
    ok: false,
    key: mapped.key,
    ...(draftId === undefined ? {} : { draftId }),
    ...(pendingBuilds.length === 0 ? {} : { pendingBuilds }),
    ...(retryable ? { retryable: true } : {}),
  }
}

/** Fields of a skill the editor writes. */
export interface SkillDraft {
  readonly name: string
  readonly desc: string
  readonly body: string
  readonly scope: 'space' | 'personal'
  readonly agents: readonly string[]
  readonly category?: ExtensionDomainCategory | undefined
}

/** Input passed to `installExtensionFromSource` for universal one-click internet installation. */
export type UniversalExtensionInstallInput = Omit<UniversalInstallInput, 'approvedBuilds'> & {
  readonly approvedBuilds?: readonly string[] | undefined
}

type Views = readonly [
  KindView<EntityOf<'plugin'>>,
  KindView<EntityOf<'skill'>>,
  KindView<EntityOf<'person'>>,
  KindView<ScheduleEntity>,
  KindView<AutomationEntity>,
  KindView<ProjectEntity>,
  KindView<EntityOf<'group'>>,
]

type RichScheduleEntity = ScheduleEntity & {
  readonly triggerSpec?: Readonly<Record<string, JsonValue>>
  readonly actions?: readonly Readonly<Record<string, JsonValue>>[]
  readonly history?: readonly AutomationHistoryEntry[]
} & RuleFacts

type RichAutomationEntity = AutomationEntity & {
  readonly triggerSpec?: Readonly<Record<string, JsonValue>>
  readonly actions?: readonly Readonly<Record<string, JsonValue>>[]
  readonly history?: readonly AutomationHistoryEntry[]
} & RuleFacts

type RuleFacts = Pick<
  AutomationItem, 'conditions' | 'authorizer' | 'lastRun' | 'runs30d' | 'runDays' | 'team' | 'origin' | 'unavailable' | 'holds' | 'today'
>

function createdAtOf(item: object): number {
  return 'createdAt' in item && typeof item.createdAt === 'number' ? item.createdAt : 0
}

function byCreation(a: object, b: object): number {
  return createdAtOf(a) - createdAtOf(b)
}

function mapAutomationBase(
  kind: 'schedule' | 'automation',
  item: RichScheduleEntity | RichAutomationEntity,
  cadence: string,
  on: boolean,
): AutomationItem {
  return {
    kind, id: item.id, title: item.title, owner: item.owner, cadence,
    project: item.project, on, instruction: item.instruction,
    overlap: item.overlap ?? 'skip', notify: item.notify ?? true,
    ...(item.triggerSpec === undefined ? {} : { triggerSpec: item.triggerSpec }),
    ...(item.actions === undefined ? {} : { actions: item.actions }),
    history: item.history ?? [],
    ...(item.conditions === undefined ? {} : { conditions: item.conditions }),
    ...(item.authorizer === undefined ? {} : { authorizer: item.authorizer }),
    ...(item.lastRun === undefined ? {} : { lastRun: item.lastRun }),
    ...(item.runs30d === undefined ? {} : { runs30d: item.runs30d }),
    ...(item.runDays === undefined ? {} : { runDays: item.runDays }),
    ...(item.team === undefined ? {} : { team: item.team }),
    ...(item.origin === undefined ? {} : { origin: item.origin }),
    ...(item.unavailable === undefined ? {} : { unavailable: item.unavailable }),
    ...(item.holds === undefined ? {} : { holds: item.holds }),
    ...(item.today === undefined ? {} : { today: item.today }),
    createdAt: createdAtOf(item),
  }
}

function mapSchedule(item: RichScheduleEntity): AutomationItem {
  return mapAutomationBase('schedule', item, item.every, !item.paused)
}

function mapAutomation(item: RichAutomationEntity): AutomationItem {
  return mapAutomationBase('automation', item, item.trigger, item.on)
}

function buildPluginActionPayload(
  id: string,
  options: InstallPluginOptions | undefined,
  includeSpec: boolean,
): Record<string, JsonValue> {
  if (options === undefined) return { id }
  return {
    id,
    ...(includeSpec && options.spec !== undefined ? { spec: options.spec } : {}),
    ...(options.approvedBuilds === undefined ? {} : { approvedBuilds: [...options.approvedBuilds] }),
    ...(options.auth === undefined ? {} : { auth: options.auth }),
    ...(options.transport === undefined ? {} : { transport: options.transport }),
    ...(options.target === undefined ? {} : { target: options.target }),
    ...(options.args === undefined ? {} : { args: [...options.args] }),
    ...(options.headers === undefined ? {} : { headers: { ...options.headers } }),
    ...(options.env === undefined ? {} : { env: { ...options.env } }),
    ...(options.cwd === undefined || options.cwd.trim() === '' ? {} : { cwd: options.cwd.trim() }),
    ...(options.category === undefined ? {} : { category: options.category }),
  }
}

/** Optional install parameters for external source specs or MCP connectors. */
export interface InstallPluginOptions {
  /** External package spec when installing from source or a marketplace entry. */
  readonly spec?: string
  /** Packages whose install scripts the member allows to run on this computer. */
  readonly approvedBuilds?: readonly string[]
  /** Authentication mode when adding an MCP connector. */
  readonly auth?: 'oauth' | 'apikey' | 'local'
  /** Explicit MCP transport mode. */
  readonly transport?: 'stdio' | 'streamable-http'
  /** Endpoint URL or launch command when adding an MCP connector. */
  readonly target?: string
  /** Explicit stdio arguments when adding a local MCP connector. */
  readonly args?: readonly string[]
  /** Extra HTTP headers when adding a streamable-http MCP connector. */
  readonly headers?: Readonly<Record<string, string>>
  /** Environment variables injected into a local stdio MCP server process. */
  readonly env?: Readonly<Record<string, string>>
  /** Working directory for a local stdio MCP server process. */
  readonly cwd?: string
  /** Explicit semantic domain category override. */
  readonly category?: ExtensionDomainCategory
}

/** Editor fields that a schedule and an event automation share, as the workspace actions take them. */
function commonFields(draft: AutomationDraft) {
  return {
    title: draft.title,
    ...(draft.owner === undefined || draft.owner === '' ? {} : { owner: draft.owner }),
    overlap: draft.overlap,
    notify: draft.notify,
    ...(draft.project === undefined || draft.project === '' ? {} : { project: draft.project }),
    ...(draft.instruction === undefined || draft.instruction === '' ? {} : { instruction: draft.instruction }),
    ...(draft.triggerSpec === undefined ? {} : { triggerSpec: { ...draft.triggerSpec } }),
    ...(draft.actions === undefined ? {} : { actions: draft.actions.map(action => ({ ...action })) }),
    ...(draft.conditions === undefined ? {} : { conditions: { ...draft.conditions } }),
    ...(draft.approveExternal === undefined ? {} : { approveExternal: draft.approveExternal }),
  }
}

/** Commands and state of the Customize page over one workspace store. */
export class CustomizeController {
  private last: { readonly views: Views; readonly online: boolean; readonly value: CustomizeModel } | undefined

  /** @param store - the workspace store. */
  constructor(private readonly store: WorkspaceStore) {}

  /** The model source the page reads. */
  readonly source: Source<CustomizeModel> = {
    getSnapshot: () => this.read(),
    subscribe: listener => this.store.subscribe(listener),
  }

  private read(): CustomizeModel {
    const views: Views = [
      this.store.view('plugin'),
      this.store.view('skill'),
      this.store.view('person'),
      this.store.view('schedule'),
      this.store.view('automation'),
      this.store.view('project'),
      this.store.view('group'),
    ]
    // The first connection is not an outage: only a lost or closed stream is offline.
    const link = this.store.getSnapshot().link
    const online = link !== 'reconnecting' && link !== 'closed'
    const last = this.last
    if (last !== undefined && last.online === online && last.views.every((view, index) => view === views[index])) return last.value
    const [plugins, skills, people, schedules, automations, projects, groups] = views
    const pending = (view: KindView<EntityOf<'plugin'>> | KindView<EntityOf<'skill'>>): boolean => view.status === 'idle' || (view.status === 'loading' && view.items.length === 0)
    const failed = (view: KindView<EntityOf<'plugin'>> | KindView<EntityOf<'skill'>>): boolean => view.status === 'error' && view.items.length === 0
    // People, schedules, automations, and projects are optional enrichment; the page stays ready once plugins and skills load.
    const status = [plugins, skills].some(pending) ? 'loading' : [plugins, skills].some(failed) ? 'error' : 'ready'
    const value: CustomizeModel = {
      status,
      plugins: plugins.items.filter(item => item.kind === 'plugin'),
      connectors: plugins.items.filter(item => item.kind === 'connector'),
      skills: skills.items.filter(item => item.trashed !== true),
      trashed: skills.items.filter(item => item.trashed === true),
      // The store lists rules by id; the page shows each kind in the order the rules were made.
      automations: [...schedules.items.toSorted(byCreation).map(mapSchedule), ...automations.items.toSorted(byCreation).map(mapAutomation)],
      replyGroups: groups.status === 'ready' ? groups.items
        .filter(group => group.kind === 'group' && !group.trashed && group.members.some(id => people.byId.get(id)?.self === true))
        .map(({ id, name, members }) => ({ id, name, members })) : [],
      projects: projects.items.filter(item => item.status === 'active').map(item => ({ id: item.id, name: item.name })),
      agents: people.items
        .filter(item => item.kind === 'agent' && item.status === 'active')
        .map(item => ({
          id: item.id,
          name: item.name,
          ...(item.avatar === undefined ? {} : { avatar: item.avatar }),
          ...(item.perms === undefined ? {} : { perms: item.perms }),
        })),
      online,
      rulesPending: [schedules, automations].some(view => view.status === 'idle' || (view.status === 'loading' && view.items.length === 0)),
      selfId: people.items.find(item => item.self === true)?.id,
      people: people.items.map(item => ({ id: item.id, name: item.name })),
      viewer: people.items.some(item => item.self === true && 'spaceRole' in item && item.spaceRole === 'guest'),
    }
    this.last = { views, online, value }
    return value
  }

  /** Load the kinds. */
  start(): void {
    for (const kind of ['plugin', 'skill', 'person', 'schedule', 'automation', 'project', 'group'] as const) void this.store.load(kind)
  }

  /**
   * Read the schedule and automation rules again, for a card that names a rule the loaded list does not hold.
   * @returns resolves once both reads settled; a failed read is recorded in the store.
   */
  async refreshRules(): Promise<void> {
    await Promise.all([this.store.refetch('schedule'), this.store.refetch('automation')])
  }

  /** Reload the kinds after a failed read. */
  reload(): void {
    for (const kind of ['plugin', 'skill', 'person', 'schedule', 'automation', 'project', 'group'] as const) void this.store.refetch(kind)
  }

  /**
   * Switch a plugin or connector on or off.
   * @param id - plugin id.
   * @param on - the new state.
   * @returns the outcome with an undo when the Host recorded one.
   */
  async setEnabled(id: string, on: boolean): Promise<Outcome> {
    return outcomeOf(await this.store.act('setPluginEnabled', { id, on }))
  }

  /**
   * Install a plugin or connect a connector from the catalog, external source, or MCP configuration.
   * @param id - plugin or connector id.
   * @param options - optional external spec or MCP connector parameters.
   * @returns the outcome.
   */
  async install(id: string, options?: InstallPluginOptions): Promise<Outcome> {
    return outcomeOf(await this.store.act('installPlugin', buildPluginActionPayload(id, options, true)))
  }

  /**
   * Test an existing or draft MCP connector through `mcpResources.test`.
   * @param id - connector id (`mcp:<name>`).
   * @param options - optional draft transport/target/auth parameters.
   * @returns the outcome carrying the probe response.
   */
  async testConnector(id: string, options?: InstallPluginOptions): Promise<Outcome> {
    return outcomeOf(await this.store.act('testConnector', buildPluginActionPayload(id, options, false)))
  }

  /**
   * Remove a plugin; agents lose their grant for it.
   * @param id - plugin id.
   * @returns the outcome.
   */
  async remove(id: string): Promise<Outcome> {
    return outcomeOf(await this.store.act('removePlugin', { id }))
  }

  /**
   * Reconnect a connector whose authorization expired.
   * @param id - connector id.
   * @returns the outcome.
   */
  async reauth(id: string): Promise<Outcome> {
    return outcomeOf(await this.store.act('reauthConnector', { id }))
  }

  /**
   * Set one active agent's permission level for a plugin or MCP connector.
   * @param agent - agent id.
   * @param plugin - plugin or connector id.
   * @param level - target access level (`off`, `read`, `ask`, or `write`).
   * @returns the outcome.
   */
  async setAccess(agent: string, plugin: string, level: PluginAccessLevel): Promise<Outcome> {
    return outcomeOf(await this.store.act('setAccess', { agent, plugin, level }))
  }

  /**
   * Inspect any pasted URL, GitHub repo/subpath, npm/npx/uvx spec, SKILL.md URL, Claude plugin, or MCP JSON.
   * @param source - raw user input.
   * @returns outcome carrying an {@link ExtensionInspectionPreview} JSON payload.
   */
  async inspectExtensionSource(source: string): Promise<Outcome> {
    return outcomeOf(await this.store.act('inspectExtensionSource', { source }))
  }

  /**
   * Normalize and install any internet extension into canonical Orsus plugin, MCP server, or skill format.
   * @param input - raw source and optional overrides (`env`, `cwd`, `category`, `headers`, `name`, `agents`).
   * @returns outcome carrying the install receipts.
   */
  async installExtensionFromSource(input: UniversalExtensionInstallInput): Promise<Outcome> {
    return outcomeOf(await this.store.act('installExtensionFromSource', {
      source: input.source,
      ...(input.name === undefined || input.name.trim() === '' ? {} : { name: input.name.trim() }),
      ...(input.category === undefined ? {} : { category: input.category }),
      ...(input.env === undefined ? {} : { env: { ...input.env } }),
      ...(input.cwd === undefined || input.cwd.trim() === '' ? {} : { cwd: input.cwd.trim() }),
      ...(input.headers === undefined ? {} : { headers: { ...input.headers } }),
      ...(input.auth === undefined ? {} : { auth: input.auth }),
      ...(input.transport === undefined ? {} : { transport: input.transport }),
      ...(input.agents === undefined ? {} : { agents: [...input.agents] }),
      ...(input.grantAgents === undefined ? {} : { grantAgents: input.grantAgents }),
      ...(input.approvedBuilds === undefined ? {} : { approvedBuilds: [...input.approvedBuilds] }),
    }))
  }

  /**
   * Import one or more MCP servers from a standard `{ "mcpServers": { ... } }` JSON payload.
   * @param json - raw JSON string.
   * @param category - optional semantic domain override.
   * @returns outcome carrying the imported server receipts.
   */
  async importMcpServersJson(json: string, category?: ExtensionDomainCategory): Promise<Outcome> {
    return outcomeOf(await this.store.act('importMcpServersJson', {
      json,
      ...(category === undefined ? {} : { category }),
    }))
  }

  /**
   * Switch a skill on or off.
   * @param id - skill id.
   * @param on - the new state.
   * @returns the outcome.
   */
  async setSkillOn(id: string, on: boolean): Promise<Outcome> {
    return outcomeOf(await this.store.act('updateSkill', { id, on }))
  }

  /**
   * Assign or unassign one active agent on a skill.
   * @param id - skill id.
   * @param agent - agent id.
   * @param assign - true to enable for this agent, false to disable.
   * @returns the outcome.
   */
  async assignSkill(id: string, agent: string, assign: boolean): Promise<Outcome> {
    return outcomeOf(await this.store.act('assignSkill', { id, agent, assign }))
  }

  /**
   * Read `SKILL.md` or a companion text file belonging to a skill.
   * @param id - skill id.
   * @param path - relative file path inside the skill directory.
   * @returns outcome carrying the UTF-8 file text.
   */
  async readSkillFile(id: string, path: string): Promise<Outcome> {
    return outcomeOf(await this.store.act('readSkillFile', { id, path }))
  }

  /**
   * Create a skill, or save the fields of an existing one and reconcile its agents.
   * @param draft - editor fields.
   * @param current - the skill being edited, absent for a new one.
   * @returns the outcome of the last write.
   */
  async saveSkill(draft: SkillDraft, current?: SkillEntity): Promise<Outcome> {
    const fields = {
      desc: [draft.desc, draft.desc] as [string, string],
      body: draft.body,
      scope: draft.scope,
      ...(draft.category === undefined ? {} : { category: draft.category }),
    }
    if (current === undefined) return outcomeOf(await this.store.act('createSkill', { name: draft.name, agents: [...draft.agents], ...fields }))
    for (const agent of draft.agents.filter(id => !current.agents.includes(id))) await this.store.act('assignSkill', { id: current.id, agent })
    for (const agent of current.agents.filter(id => !draft.agents.includes(id))) await this.store.act('assignSkill', { id: current.id, agent, assign: false })
    return outcomeOf(await this.store.act('updateSkill', { id: current.id, ...fields }))
  }

  /**
   * Move a skill to the trash.
   * @param id - skill id.
   * @returns the outcome.
   */
  async deleteSkill(id: string): Promise<Outcome> {
    return outcomeOf(await this.store.act('deleteSkill', { id }))
  }

  /**
   * Bring a trashed skill back.
   * @param id - skill id.
   * @returns the outcome.
   */
  async restoreSkill(id: string): Promise<Outcome> {
    return outcomeOf(await this.store.act('restoreSkill', { id }))
  }

  /**
   * Pause/resume a schedule or toggle an event automation on or off.
   * @param kind - schedule or automation.
   * @param id - entity id.
   * @param on - desired active state.
   * @param approveExternal - whether the member confirmed standing approval for outside actions.
   * @returns the outcome.
   */
  async setAutomationActive(
    kind: 'schedule' | 'automation',
    id: string,
    on: boolean,
    approveExternal?: boolean,
  ): Promise<Outcome> {
    if (kind === 'schedule') {
      if (on && approveExternal === true) {
        const approved = await this.store.act('updateSchedule', { id, patch: { approveExternal: true } })
        if (!approved.ok) return outcomeOf(approved)
      }
      return outcomeOf(await this.store.act('setSchedulePaused', { id, paused: !on }))
    }
    return outcomeOf(await this.store.act('setAutomationOn', {
      id,
      on,
      ...(on && approveExternal === true ? { approveExternal: true } : {}),
    }))
  }

  /**
   * Trigger a manual run of a schedule or automation.
   * @param kind - schedule or automation.
   * @param id - entity id.
   * @returns the outcome.
   */
  async runNow(kind: 'schedule' | 'automation', id: string): Promise<Outcome> {
    return outcomeOf(await this.store.act('runNow', { kind, id }))
  }

  /**
   * Create or update a schedule or event automation.
   * @param draft - editor fields.
   * @param current - existing item when editing.
   * @returns the outcome.
   */
  async saveAutomation(draft: AutomationDraft, current?: AutomationItem): Promise<Outcome> {
    const common = commonFields(draft)
    // A schedule's time of day is read in the zone of the member who saves it.
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone
    if (current === undefined) {
      if (draft.kind === 'schedule') return outcomeOf(await this.store.act('createSchedule', { ...common, every: draft.cadence, timeZone, ...(draft.on === false ? { paused: true } : {}) }))
      return outcomeOf(await this.store.act('createAutomation', { ...common, trigger: draft.cadence, ...(draft.on === false ? { on: false } : {}) }))
    }
    const patch = {
      ...common,
      project: draft.project === undefined || draft.project === '' ? null : draft.project,
      // An instruction is sent with the actions it belongs to; on its own the Host would rebuild them.
      ...(draft.actions === undefined ? {} : { instruction: draft.instruction === undefined || draft.instruction === '' ? null : draft.instruction }),
      ...(current.kind === 'schedule' ? { every: draft.cadence, timeZone } : { trigger: draft.cadence }),
    }
    return outcomeOf(await this.store.act(current.kind === 'schedule' ? 'updateSchedule' : 'updateAutomation', { id: current.id, patch }))
  }

  /**
   * Check a rule that is not stored; nothing is saved, delivered, or sent.
   * @param draft - editor fields.
   * @param data - sample values of the event the rule waits for.
   * @returns whether it would run, which steps, and whether one of them asks first.
   */
  async dryRunDraft(draft: AutomationDraft, data: Record<string, string>): Promise<Outcome> {
    return outcomeOf(await this.store.act('dryRunAutomation', {
      ...commonFields(draft),
      kind: draft.kind,
      ...(draft.kind === 'schedule'
        ? { every: draft.cadence, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone }
        : { trigger: draft.cadence, data }),
    }))
  }

  /**
   * Create the secret of this Space's webhooks, or replace it.
   * @param renew - replace an existing secret.
   * @returns the outcome; its value carries the secret only when this call created it.
   */
  async createWebhookSecret(renew: boolean): Promise<Outcome> {
    return outcomeOf(await this.store.act('createWebhookSecret', { renew }))
  }

  /**
   * Rename a schedule or automation; nothing else changes.
   * @param kind - schedule or automation.
   * @param id - rule id.
   * @param title - new name.
   * @returns the outcome.
   */
  async renameAutomation(kind: 'schedule' | 'automation', id: string, title: string): Promise<Outcome> {
    return outcomeOf(await this.store.act(kind === 'schedule' ? 'updateSchedule' : 'updateAutomation', { id, patch: { title } }))
  }

  /**
   * Dry-run an automation rule against a sample event without side effects.
   * @param id - rule id.
   * @param eventKind - optional sample event kind.
   * @param data - optional sample scalar payload.
   * @returns the outcome.
   */
  async testAutomation(id: string, eventKind?: string, data?: Record<string, string | number | boolean>): Promise<Outcome> {
    return outcomeOf(await this.store.act('testAutomation', {
      id,
      ...(eventKind === undefined ? {} : { eventKind }),
      ...(data === undefined ? {} : { data }),
    }))
  }

  /**
   * Copy a schedule or automation; the copy starts paused.
   * @param kind - schedule or automation.
   * @param id - entity id.
   * @returns the outcome.
   */
  async duplicateAutomationItem(kind: 'schedule' | 'automation', id: string): Promise<Outcome> {
    return outcomeOf(await this.store.act(kind === 'schedule' ? 'duplicateSchedule' : 'duplicateAutomation', { id }))
  }

  /**
   * Delete a schedule or automation with its run history.
   * @param kind - schedule or automation.
   * @param id - entity id.
   * @returns the outcome.
   */
  async deleteAutomationItem(kind: 'schedule' | 'automation', id: string): Promise<Outcome> {
    return outcomeOf(await this.store.act(kind === 'schedule' ? 'deleteSchedule' : 'deleteAutomation', { id }))
  }
}
