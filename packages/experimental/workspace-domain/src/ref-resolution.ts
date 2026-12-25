/**
 * Name-or-id resolution of a model or person's reference against the entities of one kind.
 * @module @moonweaveai/orsus-experimental-workspace-domain/ref-resolution
 */

import type { EntityRefResolution, EntitySummary, WorkspaceEntity } from './types.ts'

/** Most entities an ambiguous resolution lists. */
const AMBIGUOUS_CANDIDATE_LIMIT = 8

/** What a kind accepts besides its entities' ids and titles. */
export interface EntityRefOptions {
  /** Other kind names whose `orsus://` prefix is stripped from the query. */
  readonly altKinds?: readonly string[] | undefined
  /** Strip one leading `@` from the query. */
  readonly stripAt?: boolean | undefined
  /** Extra keys that match an entity exactly, such as a Session id. */
  readonly extraKeys?: ((entity: WorkspaceEntity) => readonly string[]) | undefined
  /** Also match a part of an extra key when no id, key, or title matches exactly. */
  readonly partialExtraKeys?: boolean | undefined
}

/**
 * Resolve a reference query by exact id, `orsus://` (or legacy `cantilune://` and `dsh://`) URI, extra key, exact title, then
 * part of a title.
 * @param kind - entity kind name.
 * @param entities - visible entities of that kind.
 * @param summarize - summary projector for matching entities.
 * @param query - raw user or model query string.
 * @param options - extra URI kinds and keys of this kind.
 * @returns the one match, the ambiguous candidates, or none.
 */
export function resolveEntityRefAmong(
  kind: string,
  entities: readonly WorkspaceEntity[],
  summarize: (entity: WorkspaceEntity) => EntitySummary,
  query: string,
  options: EntityRefOptions = {},
): EntityRefResolution {
  const trimmed = query.trim()
  if (trimmed === '') return { status: 'none' }
  const kinds = [kind, ...(options.altKinds ?? [])]
  const prefixes = kinds.flatMap(k => [`orsus://${k}/`, `cantilune://${k}/`, `dsh://${k}/`])
  let normalized = trimmed
  for (const prefix of prefixes) {
    if (trimmed.startsWith(prefix)) {
      const rawId = trimmed.slice(prefix.length)
      try {
        normalized = decodeURIComponent(rawId)
      } catch (_err: unknown) {
        // Keep raw suffix when URI percent-encoding is malformed.
        normalized = rawId
      }
      break
    }
  }
  if (options.stripAt === true && normalized.startsWith('@')) {
    normalized = normalized.slice(1).trim()
  }
  const keysOf = (entity: WorkspaceEntity): readonly string[] => options.extraKeys?.(entity) ?? []
  const byId = entities.find(entity =>
    String(entity.id) === normalized
    || String(entity.id) === trimmed
    || keysOf(entity).some(key => key === normalized || key === trimmed))
  if (byId !== undefined) {
    return { status: 'exact', id: byId.id, summary: summarize(byId) }
  }
  const lower = normalized.toLowerCase()
  const projected = entities.map(entity => ({ entity, summary: summarize(entity) }))
  type Projected = (typeof projected)[number]
  const settle = (matches: readonly Projected[]): EntityRefResolution | undefined => {
    const [first] = matches
    if (first === undefined) return undefined
    if (matches.length === 1) return { status: 'exact', id: first.entity.id, summary: first.summary }
    const candidates = matches.slice(0, AMBIGUOUS_CANDIDATE_LIMIT).map(item => ({ id: item.entity.id, summary: item.summary }))
    return { status: 'ambiguous', candidates }
  }
  const exact = projected.filter(item =>
    item.summary.title.toLowerCase() === lower
    || keysOf(item.entity).some(key => key.toLowerCase() === lower))
  const partial = (): readonly Projected[] => projected.filter(item =>
    item.summary.title.toLowerCase().includes(lower)
    || (options.partialExtraKeys === true && keysOf(item.entity).some(key => key.toLowerCase().includes(lower))))
  return settle(exact) ?? settle(partial()) ?? { status: 'none' }
}
