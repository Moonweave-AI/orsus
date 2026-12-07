/** Atomic Space v1-to-v2 import preserving every legacy row, owner assertion and evidence ledger. */
import type { KvMigration, KvMutation } from '@moonweaveai/cantilune-storage'
import { acceptanceRecord, pageRecord, revisionRecord, runRecord } from './spec.ts'
import { referenceRecord, type ReferenceAliasRecord, type ReferenceClaimRecord, type ReferenceOwner,
  type ReferenceRelationRecord, ReferenceRelationId, ReferenceClaimId } from './reference-spec.ts'
import { referenceDigest, stageReferenceClaim, type ReferenceWriteStore } from './reference-ledger.ts'
import { pageReferenceOccurrences } from './references.ts'

/**
 * Import old reference identities without changing their rows, execution facts or approval decisions.
 * Unknown ownership remains explicitly legacy; only exact retained acceptance artifacts establish protected ownership.
 */
export const spaceReferenceMigration: KvMigration = { fromVersion: 1, prepare(snapshot) {
  const mutations: KvMutation[] = []
  const relations = new Map<ReferenceRelationId, ReferenceRelationRecord>(), claims = new Map<ReferenceClaimId, ReferenceClaimRecord>()
  const aliases = new Map<string, ReferenceAliasRecord>()
  const store: ReferenceWriteStore = {
    relations: { get: key => relations.get(key), entries: () => relations.entries(), put: (key, value) => { relations.set(key, value) },
      delete: key => relations.delete(key) },
    claims: { get: key => claims.get(key), entries: () => claims.entries(), put: (key, value) => { claims.set(key, value) },
      delete: key => claims.delete(key) },
    aliases: { get: key => aliases.get(key), entries: () => aliases.entries(), put: (key, value) => { aliases.set(key, value) },
      delete: key => aliases.delete(key) },
  }
  const pages = new Map(Object.entries(snapshot.tables['pages'] ?? {}).map(([key, value]) => [key, pageRecord.parse(value)]))
  const revisions = new Map(Object.entries(snapshot.tables['revisions'] ?? {}).map(([key, value]) => [key, revisionRecord.parse(value)]))
  const runs = new Map(Object.entries(snapshot.tables['runs'] ?? {}).map(([key, value]) => [key, runRecord.parse(value)]))
  const receipts = new Map(Object.entries(snapshot.tables['acceptances'] ?? {}).map(([key, value]) => [key, acceptanceRecord.parse(value)]))
  const legacy = snapshot.tables['references'] ?? {}
  for (const [legacyId, raw] of Object.entries(legacy)) {
    const row = referenceRecord.parse(raw), fromSpaceId = row.fromSpaceId || pages.get(row.fromPageId)?.spaceId || ''
    const toSpaceId = row.toSpaceId || pages.get(row.toPageId)?.spaceId || ''
    const relation: ReferenceRelationRecord = { fromPageId: row.fromPageId, fromSpaceId, toPageId: row.toPageId, toSpaceId,
      kind: row.kind, pin: row.pin, anchor: row.anchor, anchorKind: row.anchor === null ? null : 'legacy',
      ...(fromSpaceId === '' || toSpaceId === '' ? { unresolvedLegacyId: legacyId } : {}) }
    let owner: ReferenceOwner = { kind: 'legacy', legacyId }
    for (const [decisionId, receipt] of receipts) {
      if (legacyId !== `${decisionId}:${row.toPageId}` || row.kind !== 'output' || row.anchor !== null
        || runs.get(receipt.runId)?.taskPageId !== row.fromPageId
        || !receipt.artifacts?.some(artifact => artifact.pageId === row.toPageId && artifact.revisionId === row.pin)) continue
      owner = { kind: 'acceptance', decisionId, runId: receipt.runId, taskId: row.fromPageId }
      break
    }
    const claim = stageReferenceClaim(store, relation, owner, { createdAt: row.createdAt, createdBy: row.createdBy, legacyIds: [legacyId] })
    aliases.set(legacyId, { claimId: claim.id, relationId: claim.relationId, legacyDigest: referenceDigest({ record: raw }) })
  }
  for (const [runId, run] of runs) for (const artifact of run.artifacts) {
    stageReferenceClaim(store, { fromPageId: run.taskPageId, fromSpaceId: run.spaceId, toPageId: artifact.pageId,
      toSpaceId: run.spaceId, kind: 'output', pin: artifact.revisionId, anchor: null, anchorKind: null },
    { kind: 'run', runId, taskId: run.taskPageId, role: 'artifact' }, { createdAt: artifact.submittedAt, createdBy: artifact.submittedBy })
  }
  for (const [revisionId, revision] of revisions) {
    const source = pages.get(revision.pageId)
    if (source === undefined || revision.text === null) continue
    for (const occurrence of pageReferenceOccurrences(revision.text)) {
      const target = pages.get(occurrence.pageId)
      if (target === undefined || target === source || occurrence.spaceId !== undefined && occurrence.spaceId !== target.spaceId) continue
      const pin = occurrence.revisionId ?? 'head'
      if (pin !== 'head' && revisions.get(pin)?.pageId !== occurrence.pageId) continue
      const anchor = occurrence.anchor === undefined ? null : JSON.stringify(occurrence.anchor)
      stageReferenceClaim(store, { fromPageId: revision.pageId, fromSpaceId: source.spaceId, toPageId: occurrence.pageId,
        toSpaceId: target.spaceId, kind: 'cite', pin, anchor, anchorKind: anchor === null ? null : 'content' },
      { kind: 'body', sourcePageId: revision.pageId, sourceRevisionId: revisionId, occurrenceId: `${occurrence.offset}:${occurrence.ordinal}` },
      { createdAt: revision.createdAt, createdBy: revision.authorPrincipalId,
        occurrence: { sourceRevisionId: revisionId, offset: occurrence.offset, length: occurrence.length, ordinal: occurrence.ordinal } })
    }
  }
  for (const [key, value] of relations) mutations.push({ operation: 'put', table: 'reference_relations', key, value })
  for (const [key, value] of claims) mutations.push({ operation: 'put', table: 'reference_claims', key, value })
  for (const [key, value] of aliases) mutations.push({ operation: 'put', table: 'reference_aliases', key, value })
  mutations.push({ operation: 'put', table: 'reference_migrations', key: 'v2', value: { version: 2, legacyDigest: referenceDigest(legacy),
    legacyCount: Object.keys(legacy).length, relationCount: relations.size, claimCount: claims.size } })
  return mutations
} }
