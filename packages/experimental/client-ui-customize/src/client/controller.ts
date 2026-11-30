/**
 * State and commands of the Customize page over one workspace store. Components read {@link CustomizeModel} and call
 * the commands; nothing here touches React.
 * @module @moonweaveai/dsh-experimental-client-ui-customize/controller
 */

import type { EntityOf, KindView, Source, StoreResult, WorkspaceStore } from '@moonweaveai/dsh-experimental-client-workspace-store/client'
import type { I18nText } from '@moonweaveai/dsh-experimental-workspace-domain/types'
import type { JsonValue } from '@moonweaveai/dsh-util-values'
import type { CustomizeKey } from './locales.ts'
import type { PluginEntity, SkillEntity } from './types.ts'

/** An agent as the skill editor and the plugin peek list it. */
export interface AgentRef {
  readonly id: string
  readonly name: string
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
  readonly agents: readonly AgentRef[]
  /** False while the change stream is down; the page shows its offline notice. */
  readonly online: boolean
}

/** Result of an action as the components need it. */
export type Outcome =
  | { readonly ok: true; readonly value: JsonValue; readonly undo?: () => Promise<Outcome> }
  | { readonly ok: false; readonly key: CustomizeKey }

const REASONS = new Set<string>(['plugin.not-found', 'plugin.is-connector', 'plugin.change-failed', 'plugin.manager-absent', 'skill.not-found'])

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
  if (result.ok) {
    const { undo } = result
    if (undo === undefined) return { ok: true, value: result.value }
    return { ok: true, value: result.value, undo: async () => outcomeOf(await undo.undo()) }
  }
  if (result.status === 'pending') return { ok: false, key: 'reason.pending' }
  if (result.status === 'unavailable') return { ok: false, key: 'reason.unavailable' }
  if (result.status === 'in-use') return { ok: false, key: 'reason.in-use' }
  return { ok: false, key: reasonKey(result.reason) }
}

/** Fields of a skill the editor writes. */
export interface SkillDraft {
  readonly name: string
  readonly desc: string
  readonly body: string
  readonly scope: 'space' | 'personal'
  readonly agents: readonly string[]
}

type Views = readonly [KindView<EntityOf<'plugin'>>, KindView<EntityOf<'skill'>>, KindView<EntityOf<'person'>>]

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
    const views: Views = [this.store.view('plugin'), this.store.view('skill'), this.store.view('person')]
    const online = this.store.getSnapshot().link === 'live'
    const last = this.last
    if (last !== undefined && last.online === online && last.views.every((view, index) => view === views[index])) return last.value
    const [plugins, skills, people] = views
    const pending = (view: Views[number]): boolean => view.status === 'idle' || (view.status === 'loading' && view.items.length === 0)
    const failed = (view: Views[number]): boolean => view.status === 'error' && view.items.length === 0
    // People only name agents; the page works without them.
    const status = [plugins, skills].some(pending) ? 'loading' : [plugins, skills].some(failed) ? 'error' : 'ready'
    const value: CustomizeModel = {
      status,
      plugins: plugins.items.filter(item => item.kind === 'plugin'),
      connectors: plugins.items.filter(item => item.kind === 'connector'),
      skills: skills.items.filter(item => item.trashed !== true),
      trashed: skills.items.filter(item => item.trashed === true),
      agents: people.items.filter(item => item.kind === 'agent' && item.status === 'active').map(item => ({ id: item.id, name: item.name })),
      online,
    }
    this.last = { views, online, value }
    return value
  }

  /** Load the kinds. */
  start(): void {
    for (const kind of ['plugin', 'skill', 'person'] as const) void this.store.load(kind)
  }

  /** Reload the kinds after a failed read. */
  reload(): void {
    for (const kind of ['plugin', 'skill', 'person'] as const) void this.store.refetch(kind)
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
   * Install a plugin or connect a connector from the catalog.
   * @param id - plugin id.
   * @returns the outcome.
   */
  async install(id: string): Promise<Outcome> {
    return outcomeOf(await this.store.act('installPlugin', { id }))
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
}
