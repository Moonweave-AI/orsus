/** Space-scoped name projections and source-backed entity profiles for Memory Studio. */

import { randomUUID } from 'node:crypto'
import {
  MemoryError,
  type MemoryEntityAlias,
  type MemoryEntitySummary,
  type MemoryEntitySummaryPatch,
  type MemoryEntitySummaryQuery,
  type MemoryFact,
} from '@moonweaveai/orsus-experimental-memory'
import type { EntityAliasRow, ListFactsInput } from '@moonweaveai/orsus-experimental-memory-embedded'
import { MemoryPipelineError } from './errors.ts'
import type { CompleteMemoryStoragePort } from './ports.ts'
import type { FactVersionRecord, MentalModelRecord, ObservationRecord, QualifiedNamespace } from './types.ts'
import { compareStringsDeterministic, sha256Hex } from './utils.ts'

const profilePrefix = 'entity:studio:'

function nameKey(name: string): string {
  return name.normalize('NFKC').trim().toLowerCase()
}

function profileKey(name: string): string {
  return profilePrefix + sha256Hex(nameKey(name))
}

function space(scopeId: string): QualifiedNamespace {
  return `team:${scopeId}`
}

function aliasIndex(rows: readonly EntityAliasRow[], cutoff?: string): Map<string, EntityAliasRow> {
  const byName = new Map<string, EntityAliasRow>()
  for (const row of rows) {
    if (cutoff !== undefined && row.created_at > cutoff) continue
    const key = nameKey(row.raw_alias)
    if (!byName.has(key) && key !== nameKey(row.entity_id)) byName.set(key, row)
  }
  return byName
}

class EntityNames {
  constructor(
    private readonly storage: CompleteMemoryStoragePort,
    private readonly names: ReadonlyMap<QualifiedNamespace, ReadonlyMap<string, EntityAliasRow>>,
  ) {}

  resolve(namespace: QualifiedNamespace, name: string): string {
    return this.names.get(namespace)?.get(nameKey(name))?.entity_id ?? name
  }

  async listFacts(input: ListFactsInput): Promise<readonly FactVersionRecord[]> {
    const entity = input.listing?.entity
    if (!entity || this.names.size === 0) return this.storage.listFacts(input)
    // Seek each spelling with the same cursor. A global alias filter would match unrelated Spaces.
    const selectors = new Map<string, QualifiedNamespace[]>()
    for (const namespace of input.namespaces) {
      const target = nameKey(this.resolve(namespace, entity))
      const spellings = new Set([target])
      for (const [key, row] of this.names.get(namespace) ?? []) {
        if (nameKey(row.entity_id) === target) spellings.add(key)
      }
      for (const key of spellings) {
        const scopes = selectors.get(key) ?? []
        scopes.push(namespace)
        selectors.set(key, scopes)
      }
    }
    const pages = await Promise.all([...selectors].map(([key, namespaces]) =>
      this.storage.listFacts({ ...input, namespaces, listing: { ...input.listing, entity: key } })))
    const distinct = new Map(pages.flat().map(row => [row.fact_id, row]))
    return [...distinct.values()]
      .sort((a, b) => Date.parse(b.valid_from) - Date.parse(a.valid_from)
        || (a.fact_id < b.fact_id ? -1 : a.fact_id === b.fact_id ? 0 : 1))
      .slice(0, input.limit)
  }

  fact(item: MemoryFact): MemoryFact {
    if (item.scope?.layer !== 'space') return item
    const namespace = space(item.scope.id)
    if (!this.names.has(namespace)) return item
    return {
      ...item,
      entity: item.entity === undefined ? undefined : this.resolve(namespace, item.entity),
      entities: [...new Set(item.entities.map(name => this.resolve(namespace, name)))],
    }
  }

  hasAliases(entity: string): boolean {
    const key = nameKey(entity)
    for (const scoped of this.names.values()) {
      if (scoped.has(key)) return true
      for (const row of scoped.values()) {
        if (nameKey(row.entity_id) === key) return true
      }
    }
    return false
  }

  profileLimit(limit: number | undefined): number | undefined {
    if (limit === undefined) return undefined
    let count = limit
    for (const entries of this.names.values()) count += entries.size
    return count
  }
}

interface StoredProfile {
  readonly model: MentalModelRecord
  readonly summary: MemoryEntitySummary
}

/** Read and write Studio entity metadata using the current engine's deletion and revision controls. */
export class SpaceEntityDirectory {
  constructor(private readonly storage: CompleteMemoryStoragePort, private readonly tenantId: string) {}

  /**
   * Resolve display names without rewriting the source assertions.
   * @param namespaces - authorized scopes.
   * @param cutoff - optional recording cutoff.
   * @returns lookup for the current read.
   */
  async names(namespaces: readonly QualifiedNamespace[], cutoff?: string): Promise<EntityNames> {
    const names = new Map<QualifiedNamespace, Map<string, EntityAliasRow>>()
    await Promise.all([...new Set(namespaces)].filter(ns => ns.startsWith('team:')).map(async (namespace) => {
      const { rows } = await this.storage.transactEntityAliases(this.tenantId, namespace)
      const index = aliasIndex(rows, cutoff)
      if (index.size > 0) names.set(namespace, index)
    }))
    return new EntityNames(this.storage, names)
  }

  /**
   * List the latest explicit mappings in one Space.
   * @param scopeId - authorized Space ID.
   * @returns aliases ordered by canonical name and spelling.
   */
  async aliases(scopeId: string): Promise<readonly MemoryEntityAlias[]> {
    const { rows } = await this.storage.transactEntityAliases(this.tenantId, space(scopeId))
    return [...aliasIndex(rows).values()].map(row => ({
      scopeId, alias: row.raw_alias, canonicalName: row.entity_id, createdAt: row.created_at,
    })).sort((a, b) => compareStringsDeterministic(a.canonicalName, b.canonicalName) || compareStringsDeterministic(a.alias, b.alias))
  }

  /**
   * Redirect aliases and any previous names for the merged entities in one transaction.
   * @param scopeId - authorized Space ID.
   * @param canonicalName - surviving entity.
   * @param aliases - names to merge.
   * @returns number of live fact and graph references affected.
   */
  async merge(scopeId: string, canonicalName: string, aliases: readonly string[]): Promise<number> {
    const namespace = space(scopeId)
    const target = canonicalName.trim()
    const requested = new Map<string, string>()
    for (const name of aliases) {
      const key = nameKey(name)
      if (!key || key === nameKey(target)) throw new MemoryError('Expected a distinct alias.', 'MEMORY_INVALID_REQUEST')
      if (!requested.has(key)) requested.set(key, name.trim())
    }
    if (!target || !requested.size) throw new MemoryError('Expected a name and aliases.', 'MEMORY_INVALID_REQUEST')
    const changed = await this.storage.transactEntityAliases(this.tenantId, namespace, (rows) => {
      const current = aliasIndex(rows)
      if (current.has(nameKey(target))) {
        throw new MemoryError('The selected name is already an alias.', 'MEMORY_INVALID_REQUEST')
      }
      const created_at = new Date().toISOString()
      const updates: EntityAliasRow[] = []
      for (const [key, row] of current) {
        if (requested.has(nameKey(row.entity_id))) requested.set(key, row.raw_alias)
      }
      for (const [normalized_alias, raw_alias] of requested) {
        const previous = current.get(normalized_alias)
        if (previous !== undefined && nameKey(previous.entity_id) === nameKey(target)) continue
        updates.push({ normalized_alias, raw_alias, entity_id: target, created_at })
      }
      return updates
    })
    return changed.affected
  }

  private async profiles(
    namespaces: readonly QualifiedNamespace[], names: EntityNames, options: { limit?: number | undefined; entity?: string },
  ): Promise<StoredProfile[]> {
    const exact = options.entity !== undefined && !names.hasAliases(options.entity) ? profileKey(options.entity) : undefined
    const models = await this.storage.listMentalModels({
      tenant_id: this.tenantId, namespaces, model_kind: 'entity', model_key_prefix: profilePrefix, model_key: exact,
      limit: names.profileLimit(options.limit),
    })
    if (!models.length) return []
    const sources = await this.storage.getObservationsByIds(
      this.tenantId, models.flatMap(model => model.source_observation_ids), namespaces,
    )
    const byId = new Map(sources.map(source => [source.observation_id, source]))
    const result = new Map<string, StoredProfile>()
    for (const model of models) {
      const source = byId.get(model.source_observation_ids[0] ?? '')
      if (source?.namespace !== model.namespace) continue
      const entityName = names.resolve(model.namespace, model.title)
      const key = JSON.stringify([model.namespace, nameKey(entityName)])
      if (result.has(key) && entityName !== model.title) continue
      const type = source.metadata['entity_type']
      const count = source.metadata['mention_count']
      result.set(key, { model, summary: {
        scopeId: model.namespace.slice('team:'.length), entityName,
        entityType: typeof type === 'string' ? type : 'concept',
        summary: model.content, mentionCount: typeof count === 'number' ? count : 1, updatedAt: model.updated_at,
      } })
    }
    return [...result.values()]
  }

  /**
   * Restrict the directory to the intersection of authorized Spaces and requested Space IDs.
   * @param query - scope filters and optional result limit.
   * @returns live profiles ordered by latest edit.
   */
  async summaries(query: MemoryEntitySummaryQuery): Promise<readonly MemoryEntitySummary[]> {
    const scopeIds = query.scopes === undefined ? query.scopeIds ?? [] : query.scopes
      .filter(s => s.layer === 'space' && (query.scopeIds === undefined || query.scopeIds.includes(s.id)))
      .map(s => s.id)
    const namespaces = [...new Set(scopeIds.map(space))]
    if (!namespaces.length) return []
    const rows = await this.profiles(namespaces, await this.names(namespaces), { limit: query.limit })
    return rows.map(row => row.summary).sort((a, b) => compareStringsDeterministic(b.updatedAt, a.updatedAt)).slice(0, query.limit)
  }

  /**
   * Commit an explicit edit with its backing source and a compare-and-set version check.
   * @param scopeId - authorized Space ID.
   * @param entityName - name or alias.
   * @param patch - supplied fields, including an explicit empty summary.
   * @param record - persist the complete edited profile at the observed deletion epoch.
   * @returns the saved profile.
   */
  async update(
    scopeId: string, entityName: string, patch: MemoryEntitySummaryPatch,
    record: (summary: MemoryEntitySummary, epoch: number) => Promise<ObservationRecord>,
  ): Promise<MemoryEntitySummary> {
    const namespace = space(scopeId)
    const scope = await this.storage.getScopeState(this.tenantId, namespace)
    if (await this.storage.areAnyTombstoned(this.tenantId, [namespace])) {
      throw new MemoryPipelineError({ code: 'SOURCE_REVOKED', message: 'Cannot edit a profile in a deleted scope.' })
    }
    const names = await this.names([namespace])
    const name = names.resolve(namespace, entityName.trim())
    if (!name) throw new MemoryError('Expected an entity name.', 'MEMORY_INVALID_REQUEST')
    const profiles = await this.profiles([namespace], names, { entity: name })
    const prev = profiles.find(row => nameKey(row.summary.entityName) === nameKey(name))
    const next: MemoryEntitySummary = {
      scopeId, entityName: prev?.summary.entityName ?? name, entityType: patch.entityType ?? prev?.summary.entityType ?? 'concept',
      summary: patch.summary ?? prev?.summary.summary ?? '', mentionCount: prev?.summary.mentionCount ?? 1,
      updatedAt: new Date().toISOString(),
    }
    const source = await record(next, scope.deletion_epoch)
    const saved = await this.storage.upsertMentalModelIfCurrent({
      model_id: prev?.model.model_id ?? `mm_${randomUUID().replaceAll('-', '')}`, tenant_id: this.tenantId,
      namespace, model_kind: 'entity', model_key: prev?.model.model_key ?? profileKey(name),
      title: next.entityName, content: next.summary, source_fact_ids: [], source_memcell_ids: [],
      source_observation_ids: [source.observation_id], version: (prev?.model.version ?? 0) + 1,
      dirty: false, content_hash: sha256Hex(next.summary), embedding_space_id: '', updated_at: next.updatedAt,
    }, {
      scope_epoch: scope.deletion_epoch, scope_acl_version: scope.acl_version, previous_model: prev?.model ?? null,
      source_models: [], source_facts: [],
    })
    if (saved === null) {
      throw new MemoryPipelineError({ code: 'VERSION_CONFLICT', message: 'The profile changed. Reload it before saving.' })
    }
    return next
  }
}
