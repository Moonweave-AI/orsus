/** Check exact grouped source authority at the store's recorded-time boundary. */

import { randomUUID } from 'node:crypto'
import { createEmbeddedMemoryStorage, groupAssertionSourceRefs } from '@moonweaveai/orsus-experimental-memory-embedded'
import { expect, it, onTestFinished } from 'vitest'
import { createMigratedTestEngine } from '../../memory-pg/tests/helpers/pg-test-env.ts'
import { PgStorageAdapter } from '../src/adapters/pg-storage.ts'
import type { ProposedKnowledgeAction, SourceRef } from '../src/types.ts'
import { computePropositionKey, computeSlotKey } from '../src/utils.ts'
import { createTestPipeline, makePrincipal } from './helpers.ts'

const namespace = 'project:calibration-log'
const received = '2026-02-01T00:00:00.000Z'
const recorded = '2026-02-02T00:00:00.000Z'
const delayed = '2026-02-03T00:00:00.000Z'
const text = 'The gauge is clear. 🧪'
const end = Array.from(text).length

it.each(['SQLite', 'PostgreSQL'] as const)('requires exact immutable source ranges in grouped assertions on %s', async (backend) => {
  const engine = backend === 'PostgreSQL' ? await createMigratedTestEngine() : undefined
  const local = engine === undefined ? createEmbeddedMemoryStorage({ dbPath: ':memory:' }) : undefined
  const storage = engine === undefined ? local : new PgStorageAdapter(engine)
  if (storage === undefined) throw new Error('Expected fixture storage')
  onTestFinished(async () => {
    local?.close()
    await engine?.close()
  })
  const tenant = 'writer15-authority-' + randomUUID()
  const principal = makePrincipal(tenant, [namespace])
  let clock = received
  const { pipeline } = createTestPipeline({ storage, now: () => new Date(clock) })
  const ingest = (id: string, parent?: string) => pipeline.ingest(principal, {
    namespace, session_id: 'gauges', source_id: 'fixture', source_event_id: id, idempotency_key: id,
    speaker_id: 'Verifier', speaker_role: 'user', content: text, event_time: received,
    parent_observation_id: parent,
  })
  const source = await ingest('original')
  const [ref] = groupAssertionSourceRefs([{
    observation_id: source.observation_id, source_content_hash: source.content_sha256, start: 0, end,
  }])
  if (ref === undefined) throw new Error('Expected grouped source')
  const proposition = {
    subject_id: 'gauge', predicate: 'display_state', value: 'clear', statement: 'The gauge is clear.',
    qualifiers: {}, polarity: 'positive', modality: 'fact', category: 'fact', epistemic_kind: 'reported_fact', cardinality: 'multiple',
  } as const
  const action: ProposedKnowledgeAction = {
    kind: 'new', target_fact_id: null, relation_to_prior: 'independent', proposition,
    valid_from: received, valid_to: null, time_precision: 'instant', time_basis: 'event_timestamp',
    reason_code: 'new_evidence', brief_justification: 'Fixture statement', uncertainty: 'low', source_refs: [ref],
  }
  const slot = computeSlotKey(tenant, namespace, proposition.subject_id, proposition.predicate, proposition.qualifiers)
  const [fact] = await storage.commitConsolidation({
    tenant_id: tenant, namespace, episode_id: null, pipeline_version: pipeline.config.pipeline_version,
    expected_scope_epoch: 0, source_observation_ids: [source.observation_id], now_iso: recorded,
    actions: [{
      action, slot_key: slot, proposition_key: computePropositionKey(slot, proposition.value, proposition.polarity, proposition.modality),
      model_run_id: null, independent_families: [],
    }],
  })
  if (fact === undefined) throw new Error('Expected an exact source-backed fact')
  const read = () => storage.listFacts({
    tenant_id: tenant, namespaces: [namespace], fact_id: fact.fact_id, recorded_time_cutoff: recorded,
    valid_time: { relation: 'at', at_utc: received }, limit: 1,
  })
  expect(await read()).toHaveLength(1)
  if (local !== undefined) {
    local.runInTransaction(db => db.prepare(
      "UPDATE fact_versions SET record_json = json_set(record_json, '$.source_refs[0].end', ?) WHERE tenant_id = ? AND fact_id = ?",
    ).run(end + 1, tenant, fact.fact_id))
    expect(await read()).toEqual([])
  }
  if (engine !== undefined) {
    clock = delayed
    const parent = await ingest('later-parent')
    clock = received
    const child = await ingest('earlier-child', parent.observation_id)
    const [passage] = await engine.passages.getSourcePassages({ tenantId: tenant, scopeSet: [namespace] }, {
      scopes: [namespace], sources: [{ namespace, observation_id: source.observation_id }],
      recordedAt: recorded, requireOffsets: false, limit: 1,
    })
    if (passage === undefined) throw new Error('Expected the original source passage')
    const toPg = (value: Pick<SourceRef, 'observation_id' | 'source_content_hash' | 'start' | 'end'>) => ({
      observationId: value.observation_id, sourceContentHash: value.source_content_hash, start: value.start, end: value.end,
    })
    await engine.conn.withTenantTransaction({ tenantId: tenant, scopeSet: [namespace] }, async (client) => {
      const check = async (candidate: ReturnType<typeof toPg> & { readonly passageId?: string }) => {
        const result = await client.query<{ readonly available: boolean }>(
          'SELECT memory.fact_assertion_ref_is_live($1, $2, $3::jsonb, $4, true) AS available',
          [tenant, namespace, JSON.stringify(candidate), recorded],
        )
        return result.rows[0]?.available
      }
      expect(await check(toPg(ref))).toBe(true)
      expect(await check(toPg({ ...ref, end: end + 1 }))).toBe(false)
      expect(await check(toPg({ ...ref, start: 0.5 }))).toBe(false)
      expect(await check(toPg({ ...ref, observation_id: child.observation_id, source_content_hash: child.content_sha256 }))).toBe(false)
      const passageRef = {
        ...toPg(ref),
        start: passage.startCodePoint,
        end: passage.endCodePoint,
        passageId: passage.passageId,
      }
      expect(await check(passageRef)).toBe(true)
      await client.query(
        'UPDATE memory.raw_passages SET recorded_at = $4 WHERE tenant_id = $1 AND namespace = $2 AND passage_id = $3',
        [tenant, namespace, passage.passageId, delayed],
      )
      expect(await check(passageRef)).toBe(false)
    })
  }
})
