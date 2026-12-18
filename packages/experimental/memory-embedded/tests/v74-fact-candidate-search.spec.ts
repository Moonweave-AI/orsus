/** Fact-only lexical ranking excludes closed world-time and nonfact decoys before the hit limit. */

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { createEmbeddedMemoryStorage, type ProposedKnowledgeAction } from '../src/index.ts'

const tenant = 'fact-search'
const namespace = 'project:fact-search'
const recorded = '2026-01-01T00:00:00.000Z'
const revised = '2026-02-01T00:00:00.000Z'
const begin = '2025-06-01T00:00:00.000Z'
const probe = '2025-06-15T00:00:00.000Z'
const transition = '2025-08-01T00:00:00.000Z'
const end = '2025-09-01T00:00:00.000Z'

function claim(label: string, validTo: string | null): ProposedKnowledgeAction {
  return {
    kind: 'new',
    target_fact_id: null,
    proposition: {
      subject_id: label, predicate: 'inspection', value: 'verified',
      statement: 'The quartz inspection was verified.',
      polarity: 'positive', modality: 'fact', qualifiers: {}, category: 'fact',
      cardinality: 'multiple', epistemic_kind: 'reported_fact',
    },
    relation_to_prior: 'independent',
    valid_from: begin,
    valid_to: validTo,
    time_precision: 'instant',
    time_basis: 'event_timestamp',
    source_refs: [],
    reason_code: 'new_evidence',
    brief_justification: 'Synthetic inspection reading.',
    uncertainty: 'low',
  }
}

it('upgrades a schema 18 store and seeks existing facts across namespaces in validity order', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'validity-page-'))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  const dbPath = join(dir, 'memory.sqlite')
  const previous = createEmbeddedMemoryStorage({ dbPath })
  try {
    const scope = await previous.getScopeState(tenant, namespace)
    await previous.commitConsolidation({
      tenant_id: tenant, namespace, episode_id: null, pipeline_version: 'validity-page-fixture',
      expected_scope_epoch: scope.deletion_epoch, source_observation_ids: [], now_iso: recorded,
      actions: [begin, transition].map((valid_from, index) => {
        const key = `inspection-${String(index)}`
        return {
          action: { ...claim(key, null), valid_from }, new_fact_id: key, slot_key: key, proposition_key: key,
          independent_families: [], model_run_id: null,
        }
      }),
    })
    previous.runInTransaction((db) => {
      db.exec(`
        DROP INDEX fact_versions_validity_page_idx;
        DROP INDEX fact_versions_predecessor;
        DROP INDEX fact_versions_literal_page_idx;
        DELETE FROM schema_migrations WHERE version > 18;
        UPDATE meta SET schema_version = 18;
      `)
    })
  } finally {
    previous.close()
  }
  const storage = createEmbeddedMemoryStorage({ dbPath })
  onTestFinished(() => { storage.close() })
  storage.runInTransaction((db) => {
    const plan = db.prepare(`
      EXPLAIN QUERY PLAN SELECT record_json FROM fact_versions
      WHERE tenant_id = ? AND namespace IN (?, ?) AND retention_status = 'active'
        AND unixepoch(valid_from, 'subsec') <= unixepoch(?, 'subsec')
      ORDER BY unixepoch(valid_from, 'subsec') DESC, fact_id ASC LIMIT 1
    `).all(tenant, namespace, 'project:other', recorded)
    expect(plan.some(row => String(row['detail']).includes('fact_versions_validity_page_idx'))).toBe(true)
    expect(db.prepare("SELECT name FROM sqlite_schema WHERE name = 'fact_versions_predecessor'").get()).toBeDefined()
  })
  const request = {
    tenant_id: tenant, namespaces: [namespace, 'project:other'], recorded_time_cutoff: recorded,
    valid_time: { relation: 'at', at_utc: recorded }, limit: 1,
  } as const
  const [first] = await storage.listFacts({ ...request, listing: {} })
  if (!first) throw new Error('Missing first page')
  expect(first.fact_id).toBe('inspection-1')
  expect(await storage.listFacts({ ...request, listing: { search: 'inspection-0' } })).toMatchObject([{ fact_id: 'inspection-0' }])
  expect(await storage.listFacts({ ...request, namespaces: ['project:other'], listing: { search: 'inspection-0' } })).toEqual([])
  expect(await storage.listFacts({ ...request, listing: { after: first } })).toMatchObject([{ fact_id: 'inspection-0' }])
})

it('applies kind and both time cutoffs before a one-hit limit', async () => {
  const storage = createEmbeddedMemoryStorage({
    dbPath: ':memory:', ftsTokenizer: { bm25CandidateFloor: 1, bm25CandidateMultiplier: 1 },
  })
  onTestFinished(() => { storage.close() })
  const scope = await storage.getScopeState(tenant, namespace)
  const write = async (actions: readonly ProposedKnowledgeAction[], at: string) => storage.commitConsolidation({
    tenant_id: tenant, namespace, episode_id: null, pipeline_version: 'fact-search-fixture',
    expected_scope_epoch: scope.deletion_epoch, source_observation_ids: [], now_iso: at,
    actions: actions.map(action => ({
      action, slot_key: action.proposition.subject_id, proposition_key: action.proposition.subject_id,
      independent_families: [], model_run_id: null,
    })),
  })
  const expired = Array.from({ length: 20 }, (_, index) => claim(`old-${String(index)}`, '2025-06-02T00:00:00.000Z'))
  const [target] = await write([claim('target', end), ...expired], recorded)
  if (target === undefined) throw new Error('Expected a finite fact')
  for (let index = 0; index < 20; index += 1) {
    await storage.saveProcedure({
      tenant_id: tenant, namespace, procedure_id: `proc_quartz_${String(index)}`, revision: 1,
      goal_type: 'quartz', steps: ['quartz quartz quartz'], preconditions: [], postconditions: [],
      environment_fingerprint: 'synthetic', tool_contract: {}, failure_signals: [], recovery: [],
      support_runs: [], counterexamples: [], validation_status: 'candidate', validated_by_principal_id: null,
      cost_estimate: { estimated_tokens: 1, estimated_ms: 1, source: 'fixture' }, policy_requirements: [],
      retention_status: 'active', created_at: recorded, updated_at: recorded,
    })
  }
  const request = {
    tenant_id: tenant, namespaces: [namespace], query: 'quartz',
    valid_time: { relation: 'at', at_utc: probe },
    recorded_time_cutoff: recorded,
    limit: 1,
  } as const
  expect(await storage.searchBm25({ ...request, factCandidates: 'current_revision' })).toMatchObject([
    { object_kind: 'fact', object_id: target.fact_id, revision: target.revision },
  ])
  expect(await storage.searchBm25({ ...request, factCandidates: 'active' })).toEqual([])
  expect((await storage.searchBm25({ ...request, limit: 30 })).some(hit => hit.object_kind === 'procedure')).toBe(true)

  const successor = claim('target', null)
  await write([{
    ...successor,
    kind: 'update',
    target_fact_id: target.fact_id,
    expected_target_revision: target.revision,
    relation_to_prior: 'temporally_supersedes',
    change_type: 'supersedes',
    valid_from: transition,
  }], revised)
  expect(await storage.searchBm25({ ...request, factCandidates: 'current_revision' })).toMatchObject([
    { object_kind: 'fact', object_id: target.fact_id, revision: target.revision },
  ])
  expect(await storage.searchBm25({ ...request, factCandidates: 'active' })).toEqual([])
  expect((await storage.searchBm25({ ...request, limit: 30 })).some(hit =>
    hit.object_id === target.fact_id && hit.revision === target.revision)).toBe(true)
  expect(await storage.searchBm25({
    ...request, factCandidates: 'current_revision', recorded_time_cutoff: revised,
  })).toMatchObject([{ object_kind: 'fact', object_id: target.fact_id, revision: target.revision + 1 }])
})
