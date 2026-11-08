/** Authorized relationship projections; grouping never widens the visibility of an owner's claims. */
import type { ReferenceClaimId, ReferenceClaimRecord, ReferenceClaimView, ReferenceRelationId, ReferenceRelationRecord,
  ReferenceSourceGroup, ReferenceView } from './reference-spec.ts'

/** Bounded semantic filters for current or explicitly requested historical claims. */
export interface ReferenceQuery {
  readonly fromPageId?: string
  readonly toPageId?: string
  readonly kind?: ReferenceRelationRecord['kind']
  readonly history?: boolean
}
/** Read-only relation and claim rows supplied by their owning domain. */
export interface ReferenceReadStore {
  readonly relations: { get(id: ReferenceRelationId): ReferenceRelationRecord | undefined }
  readonly claims: { entries(): IterableIterator<[ReferenceClaimId, ReferenceClaimRecord]> }
}
/** Live scope, owner selection and mutation policy; relations themselves confer no authorization. */
export interface ReferenceQueryHost {
  readonly readable: (pageId: string, actorId: string, revisionId?: string) => boolean
  readonly current: (claim: ReferenceClaimRecord, relation: ReferenceRelationRecord) => boolean
  readonly canRetract: (claim: ReferenceClaimRecord, relation: ReferenceRelationRecord, actorId: string) => boolean
  readonly title: (pageId: string) => string
}

/**
 * Group exact canonical relations only after every visible claim and fixed version is authorized.
 * @param store - Domain-owned rows.
 * @param host - Current principal and owner policies.
 * @param actorId - Actual observing principal.
 * @param query - Current by default; history includes retained inactive assertions.
 * @returns detached canonical views with only authorized assertions and counts.
 */
export function projectReferences(
  store: ReferenceReadStore, host: ReferenceQueryHost, actorId: string, query: ReferenceQuery,
): ReferenceView[] {
  const grouped = new Map<ReferenceRelationId, { relation: ReferenceRelationRecord; claims: ReferenceClaimView[] }>()
  for (const [id, claim] of store.claims.entries()) {
    const relation = store.relations.get(claim.relationId)
    if (relation === undefined || query.fromPageId !== undefined && relation.fromPageId !== query.fromPageId
      || query.toPageId !== undefined && relation.toPageId !== query.toPageId
      || query.kind !== undefined && relation.kind !== query.kind) continue
    const sourceRevision = claim.owner.kind === 'body' ? claim.owner.sourceRevisionId : undefined
    if (!host.readable(relation.fromPageId, actorId, sourceRevision)
      || !host.readable(relation.toPageId, actorId, relation.pin === 'head' ? undefined : relation.pin)) continue
    const current = claim.retractedAt === null && host.current(claim, relation)
    if (query.history !== true && !current) continue
    const view: ReferenceClaimView = { id, ...structuredClone(claim), current,
      canRetract: claim.retractedAt === null && host.canRetract(claim, relation, actorId) }
    const group = grouped.get(claim.relationId) ?? { relation, claims: [] }
    group.claims.push(view); grouped.set(claim.relationId, group)
  }
  return [...grouped].sort(([a], [b]) => a.localeCompare(b)).map(([relationId, group]) => {
    group.claims.sort((a, b) => Number(b.canRetract) - Number(a.canRetract) || a.id.localeCompare(b.id))
    const representative = group.claims[0]
    if (representative === undefined) throw new Error('A visible relation requires at least one authorized assertion')
    return { id: representative.id, ...structuredClone(group.relation), relationId,
      createdAt: representative.createdAt, createdBy: representative.createdBy, claims: group.claims }
  })
}

/**
 * Group incoming sources once without duplicating document rows for roles, claims or revisions.
 * @param references - Already authorized relation views.
 * @param title - Authorized source-page title lookup.
 * @returns one source/target group with visible-only counts and exact relation details.
 */
export function groupReferenceSources(references: readonly ReferenceView[], title: (pageId: string) => string): ReferenceSourceGroup[] {
  const groups = new Map<string, { fromPageId: string; fromSpaceId: string; toPageId: string; title: string; relations: ReferenceView[] }>()
  for (const relation of references) {
    const key = JSON.stringify([relation.fromSpaceId, relation.fromPageId, relation.toSpaceId, relation.toPageId])
    const group = groups.get(key) ?? { fromPageId: relation.fromPageId, fromSpaceId: relation.fromSpaceId, toPageId: relation.toPageId,
      title: title(relation.fromPageId), relations: [] }
    group.relations.push(relation); groups.set(key, group)
  }
  return [...groups.values()].map(group => ({ ...group,
    claimCount: group.relations.reduce((count, relation) => count + relation.claims.length, 0),
    versionCount: new Set(group.relations.map(relation => relation.pin)).size }))
}
