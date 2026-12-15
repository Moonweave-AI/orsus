/** Archived timeline rows must not compete with eligible navigation models. */

import { randomUUID } from 'node:crypto'
import { createEmbeddedMemoryStorage } from '@moonweaveai/orsus-experimental-memory-embedded'
import { expect, it, onTestFinished } from 'vitest'
import { createMigratedTestEngine } from '../../memory-pg/tests/helpers/pg-test-env.ts'
import { PgStorageAdapter } from '../src/adapters/pg-storage.ts'
import type { CompleteMemoryStoragePort } from '../src/ports.ts'
import type { MentalModelRecord, QualifiedNamespace } from '../src/types.ts'
import { sha256Hex } from '../src/utils.ts'

const namespace: QualifiedNamespace = 'project:model-navigation'
const hiddenNamespace: QualifiedNamespace = 'project:private-model-navigation'
const updatedAt = '2026-06-05T12:00:00.000Z'
const space = 'model-navigation-fixture'
const queryVector = [1, 0, 0, 0]

async function verifyLegacyTimelineExclusion(storage: CompleteMemoryStoragePort): Promise<string> {
  const tenant = 'model-navigation-' + randomUUID()
  await storage.ensureManagedEmbeddingSpace?.(tenant, {
    id: space, modelId: 'fixture', modelRevision: '1', dimensions: queryVector.length, maxInputTokens: 64,
    pooling: 'mean_token', queryTemplateVersion: '1', documentTemplateVersion: '1',
  })
  async function save(
    id: string,
    kind: MentalModelRecord['model_kind'],
    scope: QualifiedNamespace,
    content: string,
    vector: readonly number[],
    dirty = false,
  ) {
    return storage.upsertMentalModel({
      model_id: id, tenant_id: tenant, namespace: scope, model_key: id, model_kind: kind,
      title: 'Facility notes', content, source_fact_ids: [], source_memcell_ids: [], source_observation_ids: [],
      version: 1, dirty, content_hash: sha256Hex(content), embedding_space_id: space,
      embedding_vector: vector, updated_at: updatedAt,
    })
  }
  const crowdedText = 'spectrometer spectrometer spectrometer spectrometer spectrometer'
  for (let index = 0; index < 40; index += 1) {
    await save(`archive-${String(index).padStart(2, '0')}`, 'timeline', namespace, crowdedText, queryVector)
  }
  const profile = await save(
    'z-profile', 'profile', namespace, 'A spectrometer is available in the south storeroom.', [1, 0.01, 0, 0],
  )
  await save('z-hidden', 'profile', hiddenNamespace, crowdedText, queryVector)
  const scope = { tenant_id: tenant, namespaces: [namespace], recorded_time_cutoff: updatedAt, limit: 1 }
  const lexical = { ...scope, query: 'spectrometer' }
  const dense = { ...scope, embedding_space_id: space, query_vector: queryVector }

  const [lexicalArchive, denseArchive] = await Promise.all([
    storage.searchMentalModelsBm25(lexical), storage.searchMentalModelsDense(dense),
  ])
  expect(lexicalArchive.map(hit => hit.model_kind)).toEqual(['timeline'])
  expect(denseArchive.map(hit => hit.model_kind)).toEqual(['timeline'])

  const exclude = { exclude_model_kinds: ['timeline'] as const }
  const [lexicalHits, denseHits] = await Promise.all([
    storage.searchMentalModelsBm25({ ...lexical, ...exclude }),
    storage.searchMentalModelsDense({ ...dense, ...exclude }),
  ])
  expect(lexicalHits.map(hit => hit.model_id)).toEqual([profile.model_id])
  expect(denseHits.map(hit => hit.model_id)).toEqual([profile.model_id])

  const archive = await storage.listMentalModels({ ...scope, model_kind: 'timeline', limit: 40 })
  expect(archive).toHaveLength(40)
  const scene = await save('topic:scene:usable', 'topic', namespace, 'The spectrometer scene is clean.', queryVector)
  await save('topic:scene:dirty', 'topic', namespace, crowdedText, queryVector, true)
  await save('topic:scene:hidden', 'topic', hiddenNamespace, crowdedText, queryVector)
  const sceneOnly = await storage.searchMentalModelsBm25({ ...lexical, scene_documents_only: true })
  expect(sceneOnly.map(hit => hit.model_id)).toEqual([scene.model_id])
  const noScenes = await storage.searchMentalModelsBm25({ ...lexical, ...exclude, exclude_scene_documents: true })
  expect(noScenes.map(hit => hit.model_id)).toEqual([profile.model_id])
  return tenant
}

it('excludes archived timeline competitors from SQLite navigation candidates', async () => {
  const storage = createEmbeddedMemoryStorage({
    dbPath: ':memory:',
    angularSearch: { probesPerSide: 4, candidateLimit: 8 },
    ftsTokenizer: { bm25CandidateFloor: 4, bm25CandidateMultiplier: 1 },
  })
  onTestFinished(() => { storage.close() })
  await verifyLegacyTimelineExclusion(storage)
})

it('excludes archived timeline competitors from PostgreSQL navigation candidates', async () => {
  const engine = await createMigratedTestEngine()
  onTestFinished(() => engine.close())
  const tenantId = await verifyLegacyTimelineExclusion(new PgStorageAdapter(engine))
  const query = `SELECT model_id FROM memory.search_mental_model_navigation_bm25(
    'spectrometer', 'spectrometer', $1::text[], 'topic', NULL, 5, '{}'::text[], true, false)`
  await engine.conn.withTenantTransaction({ tenantId, scopeSet: [namespace] }, async (client) => {
    await client.query('SET LOCAL plan_cache_mode = force_generic_plan')
    const visible = await client.query<{ model_id: string }>(query, [[namespace, hiddenNamespace]])
    expect(visible.rows.map(row => row.model_id)).toEqual(['topic:scene:usable'])
    expect((await client.query('SHOW plan_cache_mode')).rows).toEqual([{ plan_cache_mode: 'force_generic_plan' }])
    expect((await client.query(query, [[hiddenNamespace]])).rowCount).toBe(0)
    await client.query('SELECT set_config($1, $2, true)', ['app.tenant_id', ''])
    expect((await client.query(query, [[namespace, hiddenNamespace]])).rowCount).toBe(0)
  })
})
