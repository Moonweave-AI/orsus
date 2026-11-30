/**
 * State and commands of the organization page over one workspace store. Components read {@link OrgModel} and call the
 * commands; nothing here touches React.
 * @module @moonweaveai/dsh-experimental-client-ui-people/controller
 */

import type { EntityOf, KindView, Source, StoreResult, WorkspaceStore } from '@moonweaveai/dsh-experimental-client-workspace-store/client'
import type { I18nText } from '@moonweaveai/dsh-experimental-workspace-domain/types'
import type { JsonValue } from '@moonweaveai/dsh-util-values'
import type { PeopleKey } from './locales.ts'
import type { PersonEntity, RoleEntity, TeamEntity } from './types.ts'

type EntityView<K extends 'person' | 'team' | 'role'> = KindView<EntityOf<K>>

/** What the organization page reads. */
export interface OrgModel {
  readonly status: 'loading' | 'error' | 'ready'
  readonly people: readonly PersonEntity[]
  readonly teams: readonly TeamEntity[]
  readonly roles: readonly RoleEntity[]
  /** False while the change stream is down; the page shows its offline notice. */
  readonly online: boolean
}

/** Result of an action as the components need it. */
export type Outcome =
  | { readonly ok: true; readonly value: JsonValue; readonly undo?: () => Promise<Outcome> }
  | { readonly ok: false; readonly key: PeopleKey }
  | { readonly ok: false; readonly key: 'reason.in-use'; readonly bindings: readonly string[] }

const REASONS = new Set<string>(['role.not-found', 'person.not-found', 'person.retired', 'people.human-only'])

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

type Views = readonly [EntityView<'person'>, EntityView<'team'>, EntityView<'role'>]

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
    const views: Views = [this.store.view('person'), this.store.view('team'), this.store.view('role')]
    const online = this.store.getSnapshot().link === 'live'
    const last = this.last
    if (last !== undefined && last.online === online && last.views.every((view, index) => view === views[index])) return last.value
    const [people, teams, roles] = views
    const pending = (view: Views[number]): boolean => view.status === 'idle' || (view.status === 'loading' && view.items.length === 0)
    const failed = (view: Views[number]): boolean => view.status === 'error' && view.items.length === 0
    const status = views.some(pending) ? 'loading' : views.some(failed) ? 'error' : 'ready'
    const value: OrgModel = { status, people: people.items, teams: teams.items, roles: roles.items, online }
    this.last = { views, online, value }
    return value
  }

  /** Load the three kinds. */
  start(): void {
    for (const kind of ['person', 'team', 'role'] as const) void this.store.load(kind)
  }

  /** Reload the kinds after a failed read. */
  reload(): void {
    for (const kind of ['person', 'team', 'role'] as const) void this.store.refetch(kind)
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
}
