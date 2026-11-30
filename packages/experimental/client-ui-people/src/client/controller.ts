/* oxlint-disable @stylistic/max-len -- one-line handlers keep the port diffable against the design lab page */
/**
 * State and commands of the organization page over one workspace store. Components read {@link OrgModel} and call the
 * commands; nothing here touches React.
 * @module @moonweaveai/dsh-experimental-client-ui-people/controller
 */

import type { EntityOf, KindView, Source, StoreResult, WorkspaceStore } from '@moonweaveai/dsh-experimental-client-workspace-store/client'
import { brandString } from '@moonweaveai/dsh-brand'
import type { ActivityEntry, EntityId, I18nText } from '@moonweaveai/dsh-experimental-workspace-domain/types'
import type { JsonValue } from '@moonweaveai/dsh-util-values'
import type { PeopleKey } from './locales.ts'
import type { AllowanceEntity, Duty, PersonEntity, RoleEntity, TeamEntity } from './types.ts'

type EntityView<K extends 'person' | 'team' | 'role' | 'allowance'> = KindView<EntityOf<K>>

/** What the organization page reads. */
export interface OrgModel {
  readonly status: 'loading' | 'error' | 'ready'
  readonly people: readonly PersonEntity[]
  readonly teams: readonly TeamEntity[]
  readonly roles: readonly RoleEntity[]
  /** Allowances of every agent; empty until {@link OrgController.loadAllowances} ran. */
  readonly allowances: readonly AllowanceEntity[]
  /** False while the change stream is down; the page shows its offline notice. */
  readonly online: boolean
}

/** Fields of the New-agent dialog. */
export interface NewAgent {
  readonly name: string
  readonly model: string
  readonly about: string
  readonly roleId?: string
  readonly autonomy?: 'ask' | 'full'
  readonly duties: readonly Duty[]
}

/** Result of reading the activity log. */
export type ActivityRead = { readonly ok: true; readonly items: readonly ActivityEntry[]; readonly nextCursor: string | null } | { readonly ok: false }

/** Result of an action as the components need it. */
export type Outcome =
  | { readonly ok: true; readonly value: JsonValue; readonly undo?: () => Promise<Outcome> }
  | { readonly ok: false; readonly key: PeopleKey }
  | { readonly ok: false; readonly key: 'reason.in-use'; readonly bindings: readonly string[] }

const REASONS = new Set<string>(['role.not-found', 'person.not-found', 'person.retired', 'people.human-only', 'team.name-taken'])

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
  if (result.status === 'in-use') return { ok: false, key: 'reason.in-use', bindings: result.bindings.map(binding => binding.label ?? binding.id) }
  return { ok: false, key: reasonKey(result.reason) }
}

/**
 * Pick the dictionary key for a refusal.
 * @param reason - Host reason.
 * @returns `reason.<key>` for a known reason, otherwise the generic key.
 */
export function reasonKey(reason: I18nText): PeopleKey {
  return REASONS.has(reason.key) ? `reason.${reason.key}` as PeopleKey : 'reason.generic'
}

type Views = readonly [EntityView<'person'>, EntityView<'team'>, EntityView<'role'>, EntityView<'allowance'>]

/** Commands and state of the organization page over one workspace store. */
export class OrgController {
  private last: { readonly views: Views; readonly online: boolean; readonly value: OrgModel } | undefined

  /** @param store - the workspace store. */
  constructor(private readonly store: WorkspaceStore) {}

  /** The model source the page reads. */
  readonly source: Source<OrgModel> = {
    getSnapshot: () => this.read(),
    subscribe: listener => this.store.subscribe(listener),
  }

  private read(): OrgModel {
    const views: Views = [this.store.view('person'), this.store.view('team'), this.store.view('role'), this.store.view('allowance')]
    const online = this.store.getSnapshot().link === 'live'
    const last = this.last
    if (last !== undefined && last.online === online && last.views.every((view, index) => view === views[index])) return last.value
    const [people, teams, roles, allowances] = views
    const required = [people, teams, roles]
    const pending = (view: Views[number]): boolean => view.status === 'idle' || (view.status === 'loading' && view.items.length === 0)
    const failed = (view: Views[number]): boolean => view.status === 'error' && view.items.length === 0
    const status = required.some(pending) ? 'loading' : required.some(failed) ? 'error' : 'ready'
    const value: OrgModel = { status, people: people.items, teams: teams.items, roles: roles.items, allowances: allowances.items, online }
    this.last = { views, online, value }
    return value
  }

  /** Load the three kinds. */
  start(): void {
    for (const kind of ['person', 'team', 'role', 'allowance'] as const) void this.store.load(kind)
  }

  /** Reload the kinds after a failed read. */
  reload(): void {
    for (const kind of ['person', 'team', 'role', 'allowance'] as const) void this.store.refetch(kind)
  }

  /**
   * Give a role to a person, or vacate it.
   * @param role - role id.
   * @param holder - person id, or null to vacate.
   * @returns the outcome with an undo when the Host recorded one.
   */
  async assign(role: string, holder: string | null): Promise<Outcome> {
    return outcomeOf(await this.store.act('assignRole', { role, holder }))
  }

  /**
   * Create an agent.
   * @param agent - dialog fields.
   * @returns the outcome; the value is the Host's creation result.
   */
  async createAgent(agent: NewAgent): Promise<Outcome> {
    const input = {
      name: agent.name, model: agent.model, ...agent.about === '' ? {} : { about: agent.about },
      ...agent.roleId === undefined ? {} : { roleId: agent.roleId }, ...agent.autonomy === undefined ? {} : { autonomy: agent.autonomy },
      ...agent.duties.length === 0 ? {} : { duties: agent.duties.map(duty => ({ ...duty })) },
    }
    return outcomeOf(await this.store.act('createAgent', input))
  }

  /**
   * Create a vacant role in a team.
   * @param role - name, team id, and optional description.
   * @returns the outcome.
   */
  async createRole(role: { readonly name: string; readonly team: string; readonly desc?: string }): Promise<Outcome> {
    return outcomeOf(await this.store.act('createRole', { name: role.name, team: role.team, ...role.desc === undefined ? {} : { desc: role.desc } }))
  }

  /**
   * Create a team.
   * @param team - name and the person who coordinates it.
   * @returns the outcome.
   */
  async createTeam(team: { readonly name: string; readonly owner?: string }): Promise<Outcome> {
    return outcomeOf(await this.store.act('createTeam', { name: team.name, ...team.owner === undefined ? {} : { owner: team.owner } }))
  }

  /**
   * Invite a member by email.
   * @param email - the address to invite.
   * @returns the outcome; the value carries the member id and the one-time `tempPassword`.
   */
  async invite(email: string): Promise<Outcome> {
    return outcomeOf(await this.store.act('inviteMember', { email }))
  }

  /**
   * Retire an agent.
   * @param id - agent id.
   * @param reassignTo - person who receives its objectives, or null.
   * @param force - run although the agent still holds work ("Stop and retire").
   * @returns the outcome; an `in-use` refusal lists what the agent still holds.
   */
  async retire(id: string, reassignTo: string | null, force = false): Promise<Outcome> {
    return outcomeOf(await this.store.act('retireAgent', { id, reassignTo }, { force }))
  }

  /**
   * Bring a retired agent back with its configuration only.
   * @param id - agent id.
   * @returns the outcome.
   */
  async restore(id: string): Promise<Outcome> {
    return outcomeOf(await this.store.act('restoreAgent', { id }))
  }

  /**
   * Delete a retired agent permanently.
   * @param id - agent id.
   * @returns the outcome; it has no undo.
   */
  async purge(id: string): Promise<Outcome> {
    return outcomeOf(await this.store.act('purge', { kind: 'person', id }))
  }

  /**
   * Set or clear an agent's own autonomy.
   * @param agent - agent id.
   * @param autonomy - the choice, or null to follow the workspace default.
   * @returns the outcome.
   */
  async setAutonomy(agent: string, autonomy: 'ask' | 'full' | null): Promise<Outcome> {
    return outcomeOf(await this.store.act('setAutonomy', { agent, autonomy }))
  }

  /**
   * Change an agent's access to one plugin.
   * @param agent - agent id.
   * @param plugin - plugin id.
   * @param level - the new level.
   * @returns the outcome.
   */
  async setAccess(agent: string, plugin: string, level: 'off' | 'read' | 'ask' | 'write'): Promise<Outcome> {
    return outcomeOf(await this.store.act('setAccess', { agent, plugin, level }))
  }

  /**
   * Update an agent's profile fields.
   * @param id - agent id.
   * @param patch - changed fields.
   * @returns the outcome.
   */
  async updateAgent(id: string, patch: { readonly about?: string; readonly model?: string; readonly duties?: readonly Duty[] }): Promise<Outcome> {
    const { duties, ...rest } = patch
    return outcomeOf(await this.store.act('updateAgent', { id, patch: { ...rest, ...duties === undefined ? {} : { duties: duties.map(duty => ({ ...duty })) } } }))
  }

  /**
   * End an allowance.
   * @param id - allowance id.
   * @returns the outcome.
   */
  async revokeAllowance(id: string): Promise<Outcome> {
    return outcomeOf(await this.store.act('revokeAllowance', { id }))
  }

  /**
   * Read one page of the organization's activity.
   * @param entityId - limit the page to one entity, or read the whole log.
   * @param cursor - `nextCursor` of the previous page.
   * @returns the page, or a failure the view reports.
   */
  async activity(entityId?: string, cursor?: string): Promise<ActivityRead> {
    const read = await this.store.activity({ limit: 30, ...entityId === undefined ? {} : { entityId: brandString<EntityId>(entityId) }, ...cursor === undefined ? {} : { cursor } })
    return read.ok ? { ok: true, items: read.value.items, nextCursor: read.value.nextCursor } : { ok: false }
  }
}
