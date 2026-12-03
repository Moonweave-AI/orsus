/**
 * Helpers shared by the people kinds: revision counters, failure translation, and the entity references that cross
 * kinds (a person as an organization member, the manager gate).
 * @module @moonweaveai/dsh-experimental-workspace-people/support
 */

import type { Context } from '@moonweaveai/cordis'
import type { Domain } from '@moonweaveai/dsh-storage-domain'
import { MemberPreferencesError } from '@moonweaveai/dsh-member-preferences'
import { OrgError, type MemberRef } from '@moonweaveai/dsh-experimental-org'
import { ResidentId, type AutonomyMode } from '@moonweaveai/dsh-experimental-resident'
import { DocsStateError, SpaceStateError } from '@moonweaveai/dsh-space'
import {
  EntityId, WorkspaceActionForbidden, WorkspaceActionInvalid,
  type EntityFilter, type EntityPage, type EntityRef, type EntityPatch,
  type I18nParam, type KindAdapter, type WorkspaceActor, type WorkspaceEntity,
} from '@moonweaveai/dsh-experimental-workspace-domain'
import type { peopleDomainSpec } from './schema.ts'

/** The open storage domain of the people kinds. */
export type PeopleDomain = Domain<typeof peopleDomainSpec>

/** Host Context the people kinds read services from; the plugin injects every service they use. */
export type PeopleContext = Context

/** Configured values the actions read. */
export interface PeopleSettings {
  /** Model route of an agent created without one; empty requires the caller to name it. */
  readonly defaultAgentModel: string
  /** Autonomy of agents without an override until `setDefaultAutonomy` stores another. */
  readonly defaultAutonomy: AutonomyMode
}

/** What every registration of this package needs: the services and the revision counters. */
export interface PeopleEnv {
  readonly ctx: PeopleContext
  readonly domain: PeopleDomain
}

/** Kind name of members and agents. */
export const PERSON_KIND = 'person'
/** Kind name of organization teams. */
export const TEAM_KIND = 'team'
/** Kind name of organization roles. */
export const ROLE_KIND = 'role'
/** Kind name of Spaces. */
export const SPACE_KIND = 'space'
/** Kind name of member themes. */
export const THEME_KIND = 'theme'
/** Kind name of plugin bundles and MCP connectors. */
export const PLUGIN_KIND = 'plugin'
/** Kind name of workspace skills. */
export const SKILL_KIND = 'skill'
/** Kind name of the credential inventory. */
export const CREDENTIAL_KIND = 'credential'

/**
 * Build a refusal result.
 * @param key - dictionary key of the reason.
 * @param params - values the text interpolates.
 * @returns the error an action throws from `plan` or `apply`.
 */
export function invalid(key: string, params?: Readonly<Record<string, I18nParam>>): WorkspaceActionInvalid {
  return new WorkspaceActionInvalid(params === undefined ? { key } : { key, params })
}

/**
 * Build a refusal for an action the actor may never run, which the domain logs and returns as `forbidden`.
 * @param key - dictionary key of the reason; the activity row carries it too.
 * @param target - entity the refused action named.
 * @returns the error an action throws from `plan`.
 */
export function forbidden(key: string, target: EntityRef): WorkspaceActionForbidden {
  return new WorkspaceActionForbidden({ key }, target, { key })
}

/**
 * Build a read-only kind adapter backed by one Space-scoped table of `PeopleDomain`.
 * @param table - storage table holding rows with a `spaceId` field.
 * @param rowOf - Space-scoped lookup for one row id.
 * @param toEntity - converts a stored row into a workspace entity.
 * @returns kind adapter for `registerKind`.
 */
export function spaceTableKind<Row extends { readonly spaceId: string }>(
  table: { entries(): Iterable<[string, Row]> },
  rowOf: (actor: WorkspaceActor, id: string) => Row | undefined,
  toEntity: (id: string, row: Row) => WorkspaceEntity,
): KindAdapter {
  return {
    list: (filter, actor) => pageOf(
      [...table.entries()].filter(([, row]) => row.spaceId === actor.spaceId).map(([id, row]) => toEntity(id, row)),
      filter,
    ),
    get: (id, actor) => {
      const row = rowOf(actor, id)
      return row === undefined ? undefined : toEntity(id, row)
    },
  }
}

/**
 * Current revision counter of an entity.
 * @param domain - the people storage domain.
 * @param kind - entity kind.
 * @param id - entity id.
 * @returns the counter, 0 when no action of this package changed the entity yet.
 */
export function revOf(domain: PeopleDomain, kind: string, id: string): number {
  return domain.table('rev').get(`${kind}:${id}`)?.rev ?? 0
}

/**
 * Raise the revision counter of an entity by one.
 * @param domain - the people storage domain.
 * @param kind - entity kind.
 * @param id - entity id.
 * @returns the new counter.
 */
export function bump(domain: PeopleDomain, kind: string, id: string): Promise<number> {
  return domain.transaction((tx) => {
    const next = (tx.table('rev').get(`${kind}:${id}`)?.rev ?? 0) + 1
    tx.table('rev').put(`${kind}:${id}`, { rev: next })
    return next
  })
}

/**
 * Run an owner service call and report its refusals as `invalid` results.
 * @param work - the owner call.
 * @returns the call's value.
 * @throws WorkspaceActionInvalid for a refusal of the Space registry, the organization registry, or an agent lifecycle
 * Remote error; any other failure propagates.
 */
export async function translate<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work()
  } catch (error) {
    if (error instanceof SpaceStateError || error instanceof DocsStateError) throw invalid(`error.space.${error.code}`, { detail: error.message })
    if (error instanceof MemberPreferencesError) throw invalid(`error.preferences.${error.code}`, { detail: error.message })
    if (error instanceof OrgError) throw invalid(`error.org.${error.code}`, { detail: error.message })
    if (typeof error === 'object' && error !== null && 'isDSHRemoteError' in error && 'code' in error && typeof error.code === 'string') {
      throw invalid(`error.${error.code}`, { detail: error instanceof Error ? error.message : error.code })
    }
    throw error
  }
}

/**
 * Require the actor to manage the organization: a human Space owner or admin, or an agent (whose standing the
 * lifecycle services check themselves).
 * @param ctx - Host services.
 * @param actor - who acts.
 * @throws WorkspaceActionInvalid `people.manager-only` for any other member.
 */
export function requireManager(ctx: PeopleContext, actor: WorkspaceActor): void {
  if (actor.kind === 'agent') return
  const role = ctx.spaceRegistry.listMembers(actor.spaceId).find(row => row.principalId === actor.id)?.role
  if (role !== 'owner' && role !== 'admin') throw invalid('people.manager-only')
}

/**
 * Resolve a person id to an organization member.
 * @param ctx - Host services.
 * @param actor - viewer; its Space bounds the lookup.
 * @param id - person id, a resident id or a Space principal id.
 * @returns the member reference.
 * @throws WorkspaceActionInvalid `person.not-found` when no active person of the Space has the id.
 */
export function memberRef(ctx: PeopleContext, actor: WorkspaceActor, id: string): MemberRef {
  const resident = ctx.residents.get(ResidentId(id))
  if (resident !== undefined) {
    if (resident.charter.personaPage.spaceId !== actor.spaceId || resident.state === 'archived') throw invalid('person.not-found', { id })
    return { kind: 'agent', resident: resident.id }
  }
  const human = ctx.spaceRegistry.listMembers(actor.spaceId).some(row => row.principalId === id)
  if (!human) throw invalid('person.not-found', { id })
  return { kind: 'human', principal: id }
}

/**
 * The put patch of an entity.
 * @param kind - entity kind.
 * @param entity - the entity after the change.
 * @returns the patch.
 */
export function putPatch(kind: string, entity: WorkspaceEntity): EntityPatch {
  return { kind, id: EntityId(entity.id), rev: entity.rev, op: 'put' }
}

/**
 * The drop patch of an entity that is no longer served.
 * @param kind - entity kind.
 * @param id - entity id.
 * @param rev - revision of the removal.
 * @returns the patch.
 */
export function dropPatch(kind: string, id: string, rev: number): EntityPatch {
  return { kind, id: EntityId(id), rev, op: 'drop' }
}

/**
 * Put patches for the entities that exist.
 * @param kind - entity kind.
 * @param entities - entities after the change; undefined entries are skipped.
 * @returns one put patch per defined entity.
 */
export function putPatches(kind: string, entities: readonly (WorkspaceEntity | undefined)[]): EntityPatch[] {
  return entities.filter((entity): entity is WorkspaceEntity => entity !== undefined).map(entity => putPatch(kind, entity))
}

/**
 * Order rows by id and cut one page after the filter's cursor.
 * @param rows - every entity the actor can read.
 * @param filter - cursor and limit of the page.
 * @returns the page and the cursor of the next one, or null on the last page.
 */
export function pageOf(rows: readonly WorkspaceEntity[], filter: EntityFilter): EntityPage {
  const sorted = rows.toSorted((a, b) => a.id.localeCompare(b.id))
  const after = filter.cursor
  const rest = after === undefined ? sorted : sorted.filter(row => row.id > after)
  const items = rest.slice(0, filter.limit ?? rest.length)
  const last = items.at(-1)
  return { items, nextCursor: last !== undefined && items.length < rest.length ? last.id : null }
}

/**
 * Cut one page after the filter's cursor while preserving the caller's insertion order.
 * @param rows - entities in insertion order.
 * @param filter - cursor and limit of the page.
 * @returns the page and the cursor of the next one, or null on the last page.
 */
export function orderedPageOf(rows: readonly WorkspaceEntity[], filter: EntityFilter): EntityPage {
  const start = filter.cursor === undefined ? 0 : rows.findIndex(row => row.id === filter.cursor) + 1
  const rest = start <= 0 ? rows : rows.slice(start)
  const items = rest.slice(0, filter.limit ?? rest.length)
  const last = items.at(-1)
  return { items, nextCursor: last !== undefined && items.length < rest.length ? last.id : null }
}
