/**
 * Helpers shared by the people kinds: revision counters, failure translation, and the entity references that cross
 * kinds (a person as an organization member, the manager gate).
 * @module @moonweaveai/orsus-experimental-workspace-people/support
 */

import type { Context } from '@moonweaveai/cordis'
import { scopedKey, scopedTable, scopedTxTable, type Domain, type KvTable } from '@moonweaveai/orsus-storage-domain'
import { MemberPreferencesError } from '@moonweaveai/orsus-member-preferences'
import { OrgError, type MemberRef } from '@moonweaveai/orsus-experimental-org'
import { ResidentId, normalizeAutonomyMode, type AutonomyMode } from '@moonweaveai/orsus-experimental-resident'
import { DocsStateError, SpaceStateError } from '@moonweaveai/orsus-space'
import {
  EntityId, WorkspaceActionForbidden, WorkspaceActionInvalid, resolveEntityRefAmong,
  type EntityFilter, type EntityPage, type EntityPatch, type EntityRef, type EntityRefResolution, type EntitySummary,
  type I18nParam, type KindAdapter, type KindDescriptor, type SemanticField, type WorkspaceActor, type WorkspaceEntity,
} from '@moonweaveai/orsus-experimental-workspace-domain'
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

/** What every registration of this package needs: the services, revision counters, and in-flight person mutation set. */
export interface PeopleEnv {
  readonly ctx: PeopleContext
  readonly domain: PeopleDomain
  /** Scoped `${spaceId}\0${id}` keys of persons currently being mutated by an action apply, suppressing duplicate onChange bumps. */
  readonly inFlightPersons?: Set<string> | undefined
}

/**
 * Run `work` while marking `(spaceId, id)` as in-flight so `residents.onChange` does not race to bump the entity revision.
 * @param inFlightPersons - optional shared in-flight tracking set.
 * @param spaceId - Space owning the person.
 * @param id - logical person id (or sentinel marker during creation).
 * @param work - mutation callback.
 * @returns result of `work`.
 */
export async function withInFlightPerson<T>(
  inFlightPersons: Set<string> | undefined,
  spaceId: string,
  id: string,
  work: () => Promise<T>,
): Promise<T> {
  if (inFlightPersons === undefined) return await work()
  const key = scopedKey(spaceId, id)
  const already = inFlightPersons.has(key)
  if (!already) inFlightPersons.add(key)
  try {
    return await work()
  } finally {
    if (!already) inFlightPersons.delete(key)
  }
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
 * @param descriptor - optional kind descriptor for summaries and reference resolution.
 * @returns kind adapter for `registerKind`.
 */
export function spaceTableKind<Row extends { readonly spaceId: string }>(
  table: KvTable<string, Row>,
  rowOf: (actor: WorkspaceActor, id: string) => Row | undefined,
  toEntity: (id: string, row: Row, spaceId: string) => WorkspaceEntity,
  descriptor?: KindDescriptor,
): KindAdapter {
  return {
    ...(descriptor === undefined ? {} : { descriptor }),
    list: (filter, actor) => pageOf(
      [...scopedTable(table, actor.spaceId).entries()].map(([id, row]) => toEntity(id, row, actor.spaceId)),
      filter,
    ),
    get: (id, actor) => {
      const row = rowOf(actor, id)
      return row === undefined ? undefined : toEntity(id, row, actor.spaceId)
    },
  }
}

/**
 * Current revision counter of an entity within a Space.
 * @param domain - the people storage domain.
 * @param spaceId - Space owning the entity.
 * @param kind - entity kind.
 * @param id - entity id.
 * @returns the counter, 0 when no action of this package changed the entity yet.
 */
export function revOf(domain: PeopleDomain, spaceId: string, kind: string, id: string): number {
  return scopedTable(domain.table('rev'), spaceId).get(`${kind}:${id}`)?.rev ?? 0
}

/**
 * Raise the revision counter of an entity within a Space by one.
 * @param domain - the people storage domain.
 * @param spaceId - Space owning the entity.
 * @param kind - entity kind.
 * @param id - entity id.
 * @returns the new counter.
 */
export function bump(domain: PeopleDomain, spaceId: string, kind: string, id: string): Promise<number> {
  return domain.transaction((tx) => {
    const revs = scopedTxTable(tx.table('rev'), spaceId)
    const next = (revs.get(`${kind}:${id}`)?.rev ?? 0) + 1
    revs.put(`${kind}:${id}`, { spaceId, rev: next })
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
    if (typeof error === 'object' && error !== null && 'isOrsusRemoteError' in error && 'code' in error && typeof error.code === 'string') {
      throw invalid(`error.${error.code}`, { detail: error instanceof Error ? error.message : error.code })
    }
    throw error
  }
}

/**
 * Whether a person is the owner or an admin of the Space they act in. An agent is never one.
 * @param ctx - Host services.
 * @param actor - viewer or actor.
 * @returns true for a member with the `owner` or `admin` role.
 */
export function managesSpace(ctx: PeopleContext, actor: WorkspaceActor): boolean {
  if (actor.kind === 'agent') return false
  const role = ctx.spaceRegistry.listMembers(actor.spaceId).find(row => row.principalId === actor.id)?.role
  return role === 'owner' || role === 'admin'
}

/**
 * Require the actor to manage the organization: a human Space owner or admin, or an agent (whose standing the
 * lifecycle services check themselves).
 * @param ctx - Host services.
 * @param actor - who acts.
 * @throws WorkspaceActionInvalid `people.manager-only` for any other member.
 */
export function requireManager(ctx: PeopleContext, actor: WorkspaceActor): void {
  if (actor.kind !== 'agent' && !managesSpace(ctx, actor)) throw invalid('people.manager-only')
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

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu
const OPAQUE_PREFIX_RE = /^(?:res|usr|spc|tm|rl|skl|crd|plg|thm|ses|msg)[_-][0-9a-z_-]{6,}$/iu
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u
const HARNESS_DIRECTIVE_RE = /^\[orsus:harness=([a-z0-9][a-z0-9_-]{0,47})\]\s*/iu

/** Valid canonical execution harness identifier pattern (`orsus`, `codex`, `claude-code`, etc.). */
export const HARNESS_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,47}$/u

/**
 * Normalize a raw execution harness identifier to canonical lowercase form.
 * @param raw - raw harness identifier string.
 * @returns canonical lowercase harness id, or `undefined` when invalid.
 */
export function normalizeHarnessId(raw: string): string | undefined {
  const normalized = raw.trim().toLowerCase()
  return HARNESS_ID_PATTERN.test(normalized) ? normalized : undefined
}

/**
 * Extract a normalized harness identifier from a leading `[orsus:harness=<id>]` prompt directive when present.
 * @param prompt - optional agent persona prompt text.
 * @returns canonical lowercase harness id, or `undefined` when absent or invalid.
 */
export function extractHarnessDirective(prompt: string | undefined): string | undefined {
  if (prompt === undefined) return undefined
  const match = HARNESS_DIRECTIVE_RE.exec(prompt.trimStart())
  return match?.[1] === undefined ? undefined : normalizeHarnessId(match[1])
}

/**
 * Format a canonical `orsus://<kind>/<id>` entity URI without extra runtime package imports.
 * @param kind - entity kind name.
 * @param id - entity identifier.
 * @returns canonical URI string.
 */
export function entityHref(kind: string, id: string): string {
  return `orsus://${kind}/${encodeURIComponent(id)}`
}

/**
 * Pick a human-readable display title, falling back when the candidate is empty, equals the raw id, or looks opaque.
 * @param candidate - raw title or name field.
 * @param entityId - entity id to avoid echoing verbatim.
 * @param fallback - non-empty human fallback label.
 * @returns normalized display title.
 */
export function humanTitle(candidate: unknown, entityId: string, fallback: string): string {
  if (typeof candidate !== 'string') return fallback
  const trimmed = candidate.trim()
  if (trimmed === '' || trimmed === entityId || UUID_RE.test(trimmed) || OPAQUE_PREFIX_RE.test(trimmed)) return fallback
  return trimmed
}

/**
 * Resolve a reference query against visible entities by exact id, `orsus://` (or legacy `dsh://`) URI, extra keys, or title match.
 * @param kind - entity kind name.
 * @param entities - visible entities of that kind.
 * @param summarize - summary projector for matching entities.
 * @param query - raw user or model query string.
 * @param options - optional extra URI prefixes (e.g. `agent`) and extra keys per entity.
 * @returns exact match, ambiguous candidate list, or none.
 */
export function resolveFromEntities(
  kind: string,
  entities: readonly WorkspaceEntity[],
  summarize: (entity: WorkspaceEntity) => EntitySummary,
  query: string,
  options?: {
    readonly altKinds?: readonly string[]
    readonly stripAt?: boolean
    readonly extraKeys?: (entity: WorkspaceEntity) => readonly string[]
  },
): EntityRefResolution {
  return resolveEntityRefAmong(kind, entities, summarize, query, { ...options, partialExtraKeys: true })
}

/**
 * Semantic field accepting canonical (`ask` | `auto` | `full`) and legacy autonomy mode names.
 * @param opts - optional field aliases and description.
 * @returns semantic field yielding a normalized {@link AutonomyMode}.
 */
export function autonomyField(
  opts: { readonly aliases?: readonly string[]; readonly description?: string } = {},
): SemanticField<AutonomyMode> {
  return {
    meta: {
      type: 'enum',
      required: true,
      enumValues: ['ask', 'auto', 'full'],
      aliases: opts.aliases,
      description: opts.description ?? 'Agent autonomy mode (ask, auto, or full).',
      example: 'auto',
    },
    parse(raw, fieldName) {
      if (typeof raw !== 'string') return { ok: false, message: `Field '${fieldName}' must be a valid autonomy mode.` }
      const normalized = normalizeAutonomyMode(raw)
      if (normalized === undefined) return { ok: false, message: `Unsupported autonomy mode '${raw}'.` }
      return { ok: true, value: normalized }
    },
  }
}

/**
 * Semantic field validating an email address string (and optionally empty string to clear a profile email).
 * @param opts - optional empty-string allowance and aliases.
 * @returns semantic email field.
 */
export function emailField(opts: { readonly allowEmpty?: boolean; readonly aliases?: readonly string[] } = {}): SemanticField<string> {
  return {
    meta: {
      type: 'string',
      required: true,
      aliases: opts.aliases,
      description: 'Email address.',
      example: 'member@example.com',
    },
    parse(raw, fieldName) {
      if (typeof raw !== 'string') return { ok: false, message: `Field '${fieldName}' must be a string.` }
      if (opts.allowEmpty === true && raw === '') return { ok: true, value: '' }
      if (!EMAIL_RE.test(raw)) return { ok: false, message: `Field '${fieldName}' must be a valid email address.` }
      return { ok: true, value: raw }
    },
  }
}

/**
 * Semantic field validating an execution harness identifier (for example `orsus`, `codex`,
 * `claude-code`, `antigravity`, `gemini-cli`, or `opencode`), normalized to lowercase.
 * @param opts - optional empty-string allowance and field aliases.
 * @returns semantic harness id field.
 */
export function harnessIdField(
  opts: { readonly allowEmpty?: boolean; readonly aliases?: readonly string[] } = {},
): SemanticField<string> {
  return {
    meta: {
      type: 'string',
      required: true,
      aliases: opts.aliases,
      description: 'Agent execution harness identifier (orsus, codex, claude-code, antigravity, gemini-cli, opencode).',
      example: 'orsus',
    },
    parse(raw, fieldName) {
      if (typeof raw !== 'string') return { ok: false, message: `Field '${fieldName}' must be a harness identifier string.` }
      const trimmed = raw.trim()
      if (opts.allowEmpty === true && trimmed === '') return { ok: true, value: '' }
      const normalized = normalizeHarnessId(trimmed)
      if (normalized === undefined) {
        return { ok: false, message: `Field '${fieldName}' must match ${HARNESS_ID_PATTERN.source}.` }
      }
      return { ok: true, value: normalized }
    },
  }
}

const RESIDENT_PROFILE_CONTROLLER_MODULE = '@moonweaveai/orsus-experimental-resident-profile-controller'
const DEFAULT_RESIDENT_PRESET_ID = 'resident'

/**
 * Preset id new Residents get, read from the mounted resident profile controller's configuration.
 * @param ctx - Host services.
 * @returns the configured preset id, or the built-in one when the loader or the setting is absent.
 */
export function configuredResidentPresetId(ctx: PeopleContext): string {
  const rawLoader: unknown = ctx.get('loader' as string)
  if (typeof rawLoader !== 'object' || rawLoader === null || !('entries' in rawLoader)) return DEFAULT_RESIDENT_PRESET_ID
  const entriesFn = rawLoader.entries
  if (typeof entriesFn !== 'function') return DEFAULT_RESIDENT_PRESET_ID
  const entries = Reflect.apply(entriesFn, rawLoader, []) as Iterable<{
    readonly disabled?: unknown
    readonly options?: { readonly name?: unknown; readonly config?: unknown }
  }>
  for (const entry of entries) {
    if (entry.disabled === true || entry.options?.name !== RESIDENT_PROFILE_CONTROLLER_MODULE) continue
    const config: unknown = entry.options.config
    if (typeof config !== 'object' || config === null || !('agentDefaults' in config)) continue
    const defaults: unknown = config.agentDefaults
    if (typeof defaults !== 'object' || defaults === null || !('presetId' in defaults)) continue
    if (typeof defaults.presetId === 'string' && defaults.presetId.trim() !== '') {
      return defaults.presetId.trim()
    }
  }
  return DEFAULT_RESIDENT_PRESET_ID
}

/**
 * Run work with the tools and skills of the preset residents use.
 * @param ctx - Host Context.
 * @param work - receives the preset's scope key.
 * @returns the work's value, or `undefined` when no preset registry is mounted, the preset is broken, or its scope is
 * not ready during startup.
 */
export async function inResidentPresetScope<T>(
  ctx: PeopleContext, work: (scopeKey: unknown) => T | Promise<T>,
): Promise<{ readonly value: T } | undefined> {
  const presets: unknown = ctx.get('agentPresets' as string)
  if (
    typeof presets !== 'object' || presets === null
    || !('compositionInventory' in presets) || typeof presets.compositionInventory !== 'function'
    || !('acquireScope' in presets) || typeof presets.acquireScope !== 'function'
  ) return undefined
  try {
    const presetId = configuredResidentPresetId(ctx)
    type PresetEntry = { readonly id?: unknown; readonly broken?: unknown }
    const inventory = await (Reflect.apply(presets.compositionInventory, presets, []) as Promise<readonly PresetEntry[]>)
    const preset = inventory.find(entry => entry.id === presetId)
    if (preset === undefined || preset.broken !== undefined) return undefined
    type AcquiredScope = { readonly key: unknown } & AsyncDisposable
    await using scope = await (Reflect.apply(presets.acquireScope, presets, [presetId]) as Promise<AcquiredScope>)
    return { value: await work(scope.key) }
  } catch (_presetNotReady) {
    // The preset scope may not exist yet during startup; callers continue with the global registrations.
    return undefined
  }
}

/**
 * The person whose approval an actor's charter change is recorded under.
 * @param env - Host services.
 * @param actor - acting member or agent.
 * @returns the acting member; for an agent the member its Session works for, else the Space owner, else an admin, else undefined.
 */
export function approverPrincipalFor(env: PeopleEnv, actor: WorkspaceActor): string | undefined {
  if (actor.kind === 'human') return actor.id
  const members = env.ctx.spaceRegistry.listMembers(actor.spaceId).filter(member => member.status === 'active')
  // A member's Session changes a charter only as that member could: the owner does not stand in for them.
  const behind = actor.forMember === undefined ? undefined : members.find(member => member.principalId === actor.forMember)
  if (behind !== undefined) return behind.principalId
  const owner = members.find(member => member.role === 'owner')
  if (owner !== undefined) return owner.principalId
  return members.find(member => member.role === 'admin')?.principalId
}

/**
 * Store a person's profile row, removing it once it holds nothing besides its Space.
 * @param profiles - Space-scoped profile table of the open transaction.
 * @param id - person id.
 * @param row - the row after the change.
 */
export function storeProfileRow<R extends { readonly spaceId: string }>(
  profiles: { delete(id: string): unknown; put(id: string, row: R): unknown }, id: string, row: R,
): void {
  if (Object.keys(row).every(key => key === 'spaceId')) profiles.delete(id)
  else profiles.put(id, row)
}
