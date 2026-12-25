/** Recall state of the source passages of a fact a person decided against, and of one restored after that. */
import type { DatabaseSync } from 'node:sqlite'
import { uncitedPassages, type CitablePassage, type PassageCitation } from '@moonweaveai/orsus-experimental-memory-math'
import { colNumber, colString, parseJsonGuarded, queryAllRows } from './row-parsers.ts'
import type { SourceRef } from './types.ts'

const citation = (ref: SourceRef): PassageCitation =>
  ({ observationId: ref.observation_id, passageId: ref.passage_id, start: ref.start, end: ref.end })

/** Passages a fact cites by id, and every passage of a declared write, whose source is the statement itself. */
function passagesOfFact(db: DatabaseSync, tenantId: string, namespace: string, refs: readonly SourceRef[]): CitablePassage[] {
  const passageIds = refs.flatMap(ref => ref.passage_id ?? [])
  const observationIds = refs.map(ref => ref.observation_id)
  return queryAllRows(
    db,
    `SELECT p.passage_id, p.observation_id, p.start_code_point, p.end_code_point FROM raw_passages p
     JOIN observations o ON o.tenant_id = p.tenant_id AND o.observation_id = p.observation_id
     WHERE p.tenant_id = ? AND p.namespace = ? AND p.retention_status = 'active'
       AND (p.passage_id IN (SELECT value FROM json_each(?))
         OR (p.observation_id IN (SELECT value FROM json_each(?)) AND o.source_id = 'orsus-bridge'))`,
    tenantId, namespace, JSON.stringify(passageIds), JSON.stringify(observationIds),
  ).map(row => ({
    passage_id: colString(row['passage_id']), observation_id: colString(row['observation_id']),
    start: colNumber(row['start_code_point']), end: colNumber(row['end_code_point']),
  }))
}

function isCitingRecord(value: unknown): value is { readonly source_refs: readonly SourceRef[] } {
  return typeof value === 'object' && value !== null && 'source_refs' in value && Array.isArray(value.source_refs)
}

/**
 * Stop recalling the passages of a decided-against fact that no other current fact cites.
 * @param db - database inside the caller's transaction.
 * @param tenantId - tenant.
 * @param namespace - scope of the fact.
 * @param refs - source references of the fact.
 * @param factId - the fact decided against.
 * @param effectiveAt - time the fact ended.
 */
export function retireDecidedPassagesInTx(
  db: DatabaseSync, tenantId: string, namespace: string, refs: readonly SourceRef[], factId: string, effectiveAt: string,
): void {
  const passages = passagesOfFact(db, tenantId, namespace, refs)
  if (passages.length === 0) return
  const current = queryAllRows(
    db,
    `SELECT f.record_json FROM fact_versions f
     WHERE f.tenant_id = ? AND f.namespace = ? AND f.fact_id <> ? AND f.recorded_to IS NULL AND f.retention_status = 'active'
       AND f.epistemic_status NOT IN ('superseded', 'invalidated') AND (f.valid_to IS NULL OR f.valid_to > ?)
       AND EXISTS (SELECT 1 FROM json_each(f.record_json, '$.source_refs') ref
         WHERE json_extract(ref.value, '$.observation_id') IN (SELECT value FROM json_each(?)))`,
    tenantId, namespace, factId, effectiveAt, JSON.stringify(passages.map(passage => passage.observation_id)),
  ).flatMap(row => parseJsonGuarded(row['record_json'], 'fact_versions.record_json', isCitingRecord).source_refs.map(citation))
  const uncited = uncitedPassages(passages, current)
  db.prepare(
    `UPDATE raw_passages SET superseded_at = ?, superseded_by_fact_id = ?, active_claim_ref_count = 0
     WHERE tenant_id = ? AND namespace = ? AND superseded_at IS NULL AND passage_id IN (SELECT value FROM json_each(?))`,
  ).run(effectiveAt, factId, tenantId, namespace, JSON.stringify(uncited))
}

/**
 * Recall again the passages of a restored fact.
 * @param db - database inside the caller's transaction.
 * @param tenantId - tenant.
 * @param namespace - scope of the fact.
 * @param refs - source references of the fact.
 */
export function reviveDecidedPassagesInTx(
  db: DatabaseSync, tenantId: string, namespace: string, refs: readonly SourceRef[],
): void {
  const passageIds = passagesOfFact(db, tenantId, namespace, refs).map(passage => passage.passage_id)
  db.prepare(
    `UPDATE raw_passages SET superseded_at = NULL, superseded_by_fact_id = NULL, active_claim_ref_count = 1
     WHERE tenant_id = ? AND namespace = ? AND superseded_at IS NOT NULL
       AND passage_id IN (SELECT value FROM json_each(?))`,
  ).run(tenantId, namespace, JSON.stringify(passageIds))
}
