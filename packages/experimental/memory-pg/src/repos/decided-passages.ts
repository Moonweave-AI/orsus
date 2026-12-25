/** Recall state of the source passages of a fact a person decided against, and of one restored after that. */

import { uncitedPassages, type CitablePassage, type PassageCitation } from '@moonweaveai/orsus-experimental-memory-math'
import type { PoolClient } from 'pg'

function citationsOf(refs: unknown): PassageCitation[] {
  if (!Array.isArray(refs)) return []
  return refs.flatMap((ref: unknown) => {
    if (typeof ref !== 'object' || ref === null || !('observationId' in ref) || typeof ref.observationId !== 'string') return []
    return [{
      observationId: ref.observationId,
      passageId: 'passageId' in ref && typeof ref.passageId === 'string' ? ref.passageId : undefined,
      start: 'start' in ref && typeof ref.start === 'number' ? ref.start : undefined,
      end: 'end' in ref && typeof ref.end === 'number' ? ref.end : undefined,
    }]
  })
}

/** Passages a fact cites by id, and every passage of a declared write, whose source is the statement itself. */
async function passagesOfFact(
  client: PoolClient, tenantId: string, namespace: string, refs: unknown,
): Promise<CitablePassage[]> {
  const citations = citationsOf(refs)
  const passageIds = citations.flatMap(ref => ref.passageId ?? [])
  const result = await client.query<CitablePassage>(
    `SELECT p.passage_id, p.observation_id, p.start_code_point AS start, p.end_code_point AS end
     FROM memory.raw_passages p
     JOIN memory.observations o ON o.tenant_id = p.tenant_id AND o.observation_id = p.observation_id
     WHERE p.tenant_id = $1 AND p.namespace = $2 AND p.retention_status = 'active'
       AND (p.passage_id = ANY($3::text[])
         OR (p.observation_id = ANY($4::text[]) AND o.source_id = 'orsus-bridge'))`,
    [tenantId, namespace, passageIds, citations.map(ref => ref.observationId)],
  )
  return result.rows
}

/**
 * Stop recalling the passages of a decided-against fact that no other current fact cites.
 * @param client - connection inside the caller's transaction.
 * @param tenantId - tenant.
 * @param namespace - scope of the fact.
 * @param refs - stored source references of the fact.
 * @param factId - the fact decided against.
 * @param effectiveAtIso - time the fact ended.
 */
export async function retireDecidedPassagesInTx(
  client: PoolClient, tenantId: string, namespace: string, refs: unknown, factId: string, effectiveAtIso: string,
): Promise<void> {
  const passages = await passagesOfFact(client, tenantId, namespace, refs)
  if (passages.length === 0) return
  const current = await client.query<{ source_refs: unknown }>(
    `SELECT source_refs FROM memory.fact_versions f
     WHERE tenant_id = $1 AND namespace = $2 AND fact_id <> $3 AND recorded_to IS NULL AND retention_status = 'active'
       AND epistemic_status NOT IN ('superseded', 'invalidated') AND (valid_to IS NULL OR valid_to > $4::timestamptz)
       AND EXISTS (SELECT 1 FROM jsonb_array_elements(f.source_refs) ref WHERE ref->>'observationId' = ANY($5::text[]))`,
    [tenantId, namespace, factId, effectiveAtIso, passages.map(passage => passage.observation_id)],
  )
  await client.query(
    `UPDATE memory.raw_passages SET superseded_at = $4::timestamptz, superseded_by_fact_id = $5, active_claim_ref_count = 0
     WHERE tenant_id = $1 AND namespace = $2 AND passage_id = ANY($3::text[]) AND superseded_at IS NULL`,
    [tenantId, namespace, uncitedPassages(passages, current.rows.flatMap(row => citationsOf(row.source_refs))),
      effectiveAtIso, factId],
  )
}

/**
 * Recall again the passages of a restored fact.
 * @param client - connection inside the caller's transaction.
 * @param tenantId - tenant.
 * @param namespace - scope of the fact.
 * @param refs - stored source references of the fact.
 */
export async function reviveDecidedPassagesInTx(
  client: PoolClient, tenantId: string, namespace: string, refs: unknown,
): Promise<void> {
  const passages = await passagesOfFact(client, tenantId, namespace, refs)
  await client.query(
    `UPDATE memory.raw_passages SET superseded_at = NULL, superseded_by_fact_id = NULL, active_claim_ref_count = 1
     WHERE tenant_id = $1 AND namespace = $2 AND passage_id = ANY($3::text[]) AND superseded_at IS NOT NULL`,
    [tenantId, namespace, passages.map(passage => passage.passage_id)],
  )
}
