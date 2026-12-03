/**
 * State and commands of the Customize page over one workspace store. Components read {@link CustomizeModel} and call
 * the commands; nothing here touches React.
 * @module @moonweaveai/dsh-experimental-client-ui-customize/controller
 */

import { lab } from '@moonweaveai/dsh-client-ui-primitives'
import type { EntityOf, KindView, Source, StoreResult, WorkspaceStore } from '@moonweaveai/dsh-experimental-client-workspace-store/client'
import type { I18nText } from '@moonweaveai/dsh-experimental-workspace-domain/types'
import type { JsonValue } from '@moonweaveai/dsh-util-values'
import type { CustomizeKey } from './locales.ts'
import type { AutomationEntity, PluginEntity, ProjectEntity, ScheduleEntity, SkillEntity } from './types.ts'

/** Per-agent permission level for a plugin or MCP connector. */
export type PluginAccessLevel = 'off' | 'read' | 'ask' | 'write'

/** An agent as the skill editor and the plugin detail page list it. */
export interface AgentRef {
  readonly id: string
  readonly name: string
  readonly avatar?: string | undefined
  readonly perms?: Readonly<Record<string, PluginAccessLevel>> | undefined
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
}

/** What the Customize page reads. */
export interface CustomizeModel {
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
  readonly agents: readonly AgentRef[]
  /** False while the change stream is down; the page shows its offline notice. */
  readonly online: boolean
}

/** Result of an action as the components need it. */
export type Outcome =
  | { readonly ok: true; readonly value: JsonValue; readonly undo?: () => Promise<Outcome> }
  | { readonly ok: false; readonly key: CustomizeKey }

const REASONS = new Set<string>([
  'plugin.not-found', 'plugin.is-connector', 'plugin.change-failed', 'plugin.manager-absent',
  'plugin.installed', 'plugin.protected', 'plugin.not-installed',
  'skill.not-found', 'agent.model-required', 'agent.name-taken',
  'connector.runtime-absent', 'automation.invalid', 'people.manager-only',
])

/**
 * Pick the dictionary key for a refusal.
 * @param reason - Host reason.
 * @returns `reason.<key>` for a known reason, otherwise the generic key.
 */
export function reasonKey(reason: I18nText): CustomizeKey {
  return REASONS.has(reason.key) ? `reason.${reason.key}` as CustomizeKey : 'reason.generic'
}

/**
 * Convert a store result into an outcome.
 * @param result - result of `act` or `undo`.
 * @returns success with an undo callback when the action can be reversed, otherwise the dictionary key that explains it.
 */
export function outcomeOf(result: StoreResult): Outcome {
  return lab.mapStoreOutcome(result, reasonKey)
}

/** Fields of a skill the editor writes. */
export interface SkillDraft {
  readonly name: string
  readonly desc: string
  readonly body: string
  readonly scope: 'space' | 'personal'
  readonly agents: readonly string[]
}

type Views = readonly [
  KindView<EntityOf<'plugin'>>,
  KindView<EntityOf<'skill'>>,
  KindView<EntityOf<'person'>>,
  KindView<ScheduleEntity>,
  KindView<AutomationEntity>,
  KindView<ProjectEntity>,
]

type RichScheduleEntity = ScheduleEntity & {
  readonly triggerSpec?: Readonly<Record<string, JsonValue>>
  readonly actions?: readonly Readonly<Record<string, JsonValue>>[]
  readonly history?: readonly AutomationHistoryEntry[]
}

type RichAutomationEntity = AutomationEntity & {
  readonly triggerSpec?: Readonly<Record<string, JsonValue>>
  readonly actions?: readonly Readonly<Record<string, JsonValue>>[]
  readonly history?: readonly AutomationHistoryEntry[]
}

function mapSchedule(item: RichScheduleEntity): AutomationItem {
  return {
    kind: 'schedule', id: item.id, title: item.title, owner: item.owner, cadence: item.every,
    project: item.project, on: !item.paused, instruction: item.instruction,
    overlap: item.overlap ?? 'skip', notify: item.notify ?? true,
    ...(item.triggerSpec === undefined ? {} : { triggerSpec: item.triggerSpec }),
    ...(item.actions === undefined ? {} : { actions: item.actions }),
    history: item.history ?? [],
  }
}

function mapAutomation(item: RichAutomationEntity): AutomationItem {
  return {
    kind: 'automation', id: item.id, title: item.title, owner: item.owner, cadence: item.trigger,
    project: item.project, on: item.on, instruction: item.instruction,
    overlap: item.overlap ?? 'skip', notify: item.notify ?? true,
    ...(item.triggerSpec === undefined ? {} : { triggerSpec: item.triggerSpec }),
    ...(item.actions === undefined ? {} : { actions: item.actions }),
    history: item.history ?? [],
  }
}

/** Optional install parameters for external source specs or MCP connectors. */
export interface InstallPluginOptions {
  /** External package spec when installing from source or a marketplace entry. */
  readonly spec?: string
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
    ]
    const online = this.store.getSnapshot().link === 'live'
    const last = this.last
    if (last !== undefined && last.online === online && last.views.every((view, index) => view === views[index])) return last.value
    const [plugins, skills, people, schedules, automations, projects] = views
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
      automations: [...schedules.items.map(mapSchedule), ...automations.items.map(mapAutomation)],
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
    }
    this.last = { views, online, value }
    return value
  }

  /** Load the kinds. */
  start(): void {
    for (const kind of ['plugin', 'skill', 'person', 'schedule', 'automation', 'project'] as const) void this.store.load(kind)
  }

  /** Reload the kinds after a failed read. */
  reload(): void {
    for (const kind of ['plugin', 'skill', 'person', 'schedule', 'automation', 'project'] as const) void this.store.refetch(kind)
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
    const payload = options === undefined
      ? { id }
      : {
        id,
        ...(options.spec === undefined ? {} : { spec: options.spec }),
        ...(options.auth === undefined ? {} : { auth: options.auth }),
        ...(options.transport === undefined ? {} : { transport: options.transport }),
        ...(options.target === undefined ? {} : { target: options.target }),
        ...(options.args === undefined ? {} : { args: [...options.args] }),
        ...(options.headers === undefined ? {} : { headers: { ...options.headers } }),
      }
    return outcomeOf(await this.store.act('installPlugin', payload))
  }

  /**
   * Test an existing or draft MCP connector through `mcpResources.test`.
   * @param id - connector id (`mcp:<name>`).
   * @param options - optional draft transport/target/auth parameters.
   * @returns the outcome carrying the probe response.
   */
  async testConnector(id: string, options?: InstallPluginOptions): Promise<Outcome> {
    const payload = options === undefined
      ? { id }
      : {
        id,
        ...(options.auth === undefined ? {} : { auth: options.auth }),
        ...(options.transport === undefined ? {} : { transport: options.transport }),
        ...(options.target === undefined ? {} : { target: options.target }),
        ...(options.args === undefined ? {} : { args: [...options.args] }),
        ...(options.headers === undefined ? {} : { headers: { ...options.headers } }),
      }
    return outcomeOf(await this.store.act('testConnector', payload))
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
   * Switch a skill on or off.
   * @param id - skill id.
   * @param on - the new state.
   * @returns the outcome.
   */
  async setSkillOn(id: string, on: boolean): Promise<Outcome> {
    return outcomeOf(await this.store.act('updateSkill', { id, on }))
  }

  /**
   * Create a skill, or save the fields of an existing one and reconcile its agents.
   * @param draft - editor fields.
   * @param current - the skill being edited, absent for a new one.
   * @returns the outcome of the last write.
   */
  async saveSkill(draft: SkillDraft, current?: SkillEntity): Promise<Outcome> {
    const fields = { desc: [draft.desc, draft.desc] as [string, string], body: draft.body, scope: draft.scope }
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
   * @returns the outcome.
   */
  async setAutomationActive(kind: 'schedule' | 'automation', id: string, on: boolean): Promise<Outcome> {
    if (kind === 'schedule') return outcomeOf(await this.store.act('setSchedulePaused', { id, paused: !on }))
    return outcomeOf(await this.store.act('setAutomationOn', { id, on }))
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
    const common = {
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
    if (current === undefined) {
      if (draft.kind === 'schedule') return outcomeOf(await this.store.act('createSchedule', { ...common, every: draft.cadence }))
      return outcomeOf(await this.store.act('createAutomation', { ...common, trigger: draft.cadence }))
    }
    const patch = {
      ...common,
      project: draft.project === undefined || draft.project === '' ? null : draft.project,
      instruction: draft.instruction === undefined || draft.instruction === '' ? null : draft.instruction,
      ...(current.kind === 'schedule' ? { every: draft.cadence } : { trigger: draft.cadence }),
    }
    return outcomeOf(await this.store.act(current.kind === 'schedule' ? 'updateSchedule' : 'updateAutomation', { id: current.id, patch }))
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
   * Delete a schedule or automation.
   * @param kind - schedule or automation.
   * @param id - entity id.
   * @returns the outcome.
   */
  async deleteAutomationItem(kind: 'schedule' | 'automation', id: string): Promise<Outcome> {
    return outcomeOf(await this.store.act(kind === 'schedule' ? 'deleteSchedule' : 'deleteAutomation', { id }))
  }
}
