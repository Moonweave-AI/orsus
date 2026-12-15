import { expect, it, onTestFinished } from 'vitest'
import { InMemoryStorageAdapter } from '../src/adapters/in-memory-storage.ts'
import type { MemoryStoragePort } from '../src/ports.ts'
import type { EpisodeRecord, MentalModelRecord } from '../src/types.ts'
import { createTestPipeline, makePrincipal } from './helpers.ts'

const tenant = 'read-test'
const namespace = 'user:reader'
const otherNamespace = 'user:other'
const now = '2026-05-05T12:00:00.000Z'

it('records only existing in-scope versions with live sources as presented', async () => {
  const storage = new InMemoryStorageAdapter()
  onTestFinished(() => { storage.close() })
  const { pipeline } = createTestPipeline({ storage, now: () => new Date(now) })
  const principal = makePrincipal(tenant, [namespace])
  const ingested = await pipeline.ingest(principal, {
    namespace,
    session_id: 'session',
    source_id: 'dialogue',
    source_event_id: 'captured',
    idempotency_key: 'captured',
    event_time: now,
    speaker_role: 'user',
    speaker_id: 'Mara',
    content: 'Mara filed the transit receipt.',
  })
  const derived = await pipeline.ingest(principal, {
    namespace,
    session_id: 'session',
    source_id: 'derived-dialogue',
    source_event_id: 'derived',
    idempotency_key: 'derived',
    event_time: now,
    speaker_role: 'assistant',
    speaker_id: 'Agent',
    content: 'A receipt was filed.',
    parent_observation_id: ingested.observation_id,
  })
  const [observation] = await storage.getObservationsByIds(tenant, [ingested.observation_id])
  if (observation === undefined) throw new Error('Expected a committed observation')
  const source = {
    observation_id: observation.observation_id,
    start: 0,
    end: observation.content?.length ?? 0,
    source_content_hash: observation.content_sha256,
  }

  const [fact] = await storage.commitConsolidation({
    tenant_id: tenant,
    namespace,
    episode_id: null,
    pipeline_version: 'test',
    expected_scope_epoch: 0,
    source_observation_ids: [observation.observation_id],
    now_iso: now,
    actions: [{
      slot_key: 'mara:filing',
      proposition_key: 'mara:receipt',
      independent_families: [observation.evidence_family_id],
      model_run_id: null,
      action: {
        kind: 'new',
        target_fact_id: null,
        relation_to_prior: 'independent',
        valid_from: now,
        valid_to: null,
        time_precision: 'instant',
        time_basis: 'event_timestamp',
        source_refs: [source],
        reason_code: 'new_evidence',
        brief_justification: 'Directly observed.',
        uncertainty: 'low',
        proposition: {
          subject_id: 'mara',
          predicate: 'filed',
          value: 'transit receipt',
          statement: 'Mara filed the transit receipt.',
          polarity: 'positive',
          modality: 'fact',
          qualifiers: {},
          category: 'travel',
          cardinality: 'multiple',
          epistemic_kind: 'observed_fact',
        },
      },
    }],
  })
  if (fact === undefined) throw new Error('Expected a committed fact')

  const episode: EpisodeRecord = {
    episode_id: 'episode:receipt',
    revision: 2,
    tenant_id: tenant,
    namespace,
    session_id: 'session',
    span_id: 'receipt',
    start_seq: observation.sequence,
    end_seq: observation.sequence,
    observation_ids: [observation.observation_id],
    title: 'Receipt filing',
    prediction_cue_title: 'Receipt',
    summary: 'Mara filed the transit receipt.',
    summary_claims: [],
    entities: [],
    key_identifiers: [],
    time_anchors: [],
    unresolved: [],
    search_text: 'transit receipt',
    content_hash: 'episode-hash',
    processing_status: 'encoded',
    retention_status: 'active',
    embedding_space_id: null,
    chunks: [],
    multimodal_refs: [],
    fsrs_state: null,
    model_run_ids: [],
    event_start_time: now,
    event_end_time: now,
    created_at: now,
  }
  await storage.commitEpisode(episode, [])
  await storage.saveProcedure({
    procedure_id: 'procedure:receipt',
    revision: 2,
    tenant_id: tenant,
    namespace,
    goal_type: 'filing',
    preconditions: [],
    environment_fingerprint: 'test',
    tool_contract: {},
    steps: ['File the receipt'],
    postconditions: [],
    failure_signals: [],
    recovery: [],
    support_runs: [],
    counterexamples: [],
    validation_status: 'candidate',
    validated_by_principal_id: null,
    cost_estimate: { estimated_tokens: 0, estimated_ms: 0, source: 'test' },
    policy_requirements: [],
    retention_status: 'active',
    created_at: now,
    updated_at: now,
  })
  const trajectory = await storage.saveTrajectory({
    trajectory_id: 'trajectory:receipt',
    tenant_id: tenant,
    namespace,
    observation_id: observation.observation_id,
    episode_id: episode.episode_id,
    session_id: 'session',
    sequence: observation.sequence,
    environment_id: 'test',
    domain: 'travel',
    goal: 'Store receipts',
    action_taken: 'File the receipt',
    state_before: 'Received',
    state_after: 'Filed',
    outcome: 'succeeded',
    pitfall_or_constraint: null,
    preconditions: [],
    source_refs: [source],
    content_hash: 'trajectory-hash',
    retention_status: 'active',
    event_time: now,
    recorded_at: now,
  })
  const cell = await storage.commitMemCell({
    memcell_id: 'cell:receipt',
    tenant_id: tenant,
    namespace,
    session_id: 'session',
    seq_start: observation.sequence,
    seq_end: observation.sequence,
    observation_ids: [observation.observation_id],
    source_event_ids: ['captured'],
    time_start: now,
    time_end: now,
    text: 'Mara filed the transit receipt.',
    content_hash: 'cell-hash',
    retention_status: 'active',
    embedding_space_id: '',
    created_at: now,
  })
  const model: MentalModelRecord = {
    model_id: 'model:receipt',
    tenant_id: tenant,
    namespace,
    model_key: 'topic:receipts',
    model_kind: 'topic',
    title: 'Transit receipts',
    content: 'Mara filed the transit receipt.',
    source_fact_ids: [fact.fact_id],
    source_memcell_ids: [cell.memcell.memcell_id],
    source_observation_ids: [observation.observation_id],
    version: 1,
    dirty: false,
    content_hash: 'model-hash',
    embedding_space_id: '',
    updated_at: now,
  }
  await storage.upsertMentalModel(model)
  const text = observation.content
  if (text === null) throw new Error('Expected a text observation')
  const passageId = 'passage:receipt'
  await storage.commitRawPassages({
    tenant_id: tenant,
    namespace,
    observation_id: observation.observation_id,
    passages: [{
      passage_id: passageId,
      tenant_id: tenant,
      namespace,
      observation_id: observation.observation_id,
      session_id: observation.session_id,
      sequence: observation.sequence,
      passage_ordinal: 0,
      start_code_point: 0,
      end_code_point: Array.from(text).length,
      char_start: 0,
      char_end: text.length,
      speaker_id: observation.speaker_id,
      speaker_role: observation.speaker_role,
      source_kind: observation.source_kind,
      epistemic_role: 'user_stated',
      event_time: observation.event_time,
      recorded_at: observation.received_at,
      resolved_time_anchors: [],
      text,
      indexed_text: text,
      content_hash: observation.content_sha256,
      retention_status: 'active',
      embedding_space_id: 'test-space',
      created_at: now,
    }],
  })

  const modelId = `MM:${model.model_id}:v1`
  const procedureId = 'P:procedure:receipt:v2'
  const factVersionId = `F:${fact.fact_id}:v${fact.revision}`
  const candidateIds = [
    factVersionId,
    `E:${episode.episode_id}:v2`,
    `O:${observation.observation_id}:v1`,
    `O:${derived.observation_id}:v1`,
    `L0:${passageId}:v1`,
    `T:${trajectory.trajectory_id}:v1`,
    `MC:${cell.memcell.memcell_id}:v1`,
    modelId,
    procedureId,
  ]
  const absentIds = [
    ...candidateIds.map(id => id.replace(/:v\d+$/u, ':v9')),
    'F:missing:v1',
    'E:missing:v1',
    'P:missing:v1',
    'O:missing:v1',
    'L0:missing:v1',
    'T:missing:v1',
    'MC:missing:v1',
    'MM:missing:v1',
  ]
  const reader = { principal_id: 'fixture-reader', actor_type: 'user', namespace } as const
  const finalize = (
    queryId: string,
    ids: readonly string[],
    overrides: Partial<Parameters<MemoryStoragePort['finalizeReadLinearization']>[0]> = {},
  ) => storage.finalizeReadLinearization({
    tenant_id: tenant,
    namespaces: [namespace],
    query_id: queryId,
    context_pack_id: 'pack',
    reader,
    retrieved_ids: ids,
    presented_ids: ids,
    now_iso: now,
    ...overrides,
  })

  const receipt = await finalize('present', [...candidateIds, ...absentIds])
  expect(receipt.presented_ids).toEqual(candidateIds)
  expect(receipt.removed_at_gate_ids).toEqual(absentIds)
  expect(await storage.getExposureReceipt({
    tenant_id: tenant,
    query_id: 'present',
    context_pack_id: 'pack',
    namespaces: [namespace],
    reader,
  })).toEqual(receipt)

  const wrongScope = await finalize('wrong scope', candidateIds, {
    namespaces: [otherNamespace],
    reader: { ...reader, namespace: otherNamespace },
  })
  expect(wrongScope.presented_ids).toEqual([])
  expect(wrongScope.removed_at_gate_ids).toEqual(candidateIds)

  const mismatchedNamespace = await finalize('wrong namespace assertion', [procedureId], {
    namespaces: [namespace, otherNamespace],
    candidate_namespaces: { [procedureId]: otherNamespace },
  })
  expect(mismatchedNamespace.presented_ids).toEqual([])
  expect(mismatchedNamespace.removed_at_gate_ids).toEqual([procedureId])

  const notRetrieved = await finalize('unretrieved', [procedureId], { retrieved_ids: [] })
  expect(notRetrieved.presented_ids).toEqual([])
  expect(notRetrieved.removed_at_gate_ids).toEqual([procedureId])

  await expect(finalize('no scope', [procedureId], { namespaces: [] })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' })

  await storage.setRetentionStatus(tenant, 'procedure:receipt', 'archived')
  expect((await finalize('archived procedure', [procedureId])).removed_at_gate_ids).toEqual([procedureId])
  await storage.setRetentionStatus(tenant, 'procedure:receipt', 'active')

  const nextModel = await storage.upsertMentalModel({
    ...model,
    content: 'Mara filed two transit receipts.',
    content_hash: 'revised-model-hash',
    updated_at: '2026-05-05T12:01:00.000Z',
  })
  expect(nextModel.version).toBeGreaterThan(model.version)
  expect((await finalize('stale ranked model', [modelId], {
    candidate_revisions: { [modelId]: model.version },
  })).removed_at_gate_ids).toEqual([modelId])
  expect((await finalize('current ranked model', [modelId], {
    candidate_revisions: { [modelId]: nextModel.version },
  })).presented_ids).toEqual([modelId])

  const [invalidated] = await storage.commitConsolidation({
    tenant_id: tenant,
    namespace,
    episode_id: null,
    pipeline_version: 'test',
    expected_scope_epoch: 0,
    source_observation_ids: [observation.observation_id],
    now_iso: '2026-05-05T12:02:00.000Z',
    actions: [{
      slot_key: fact.slot_key,
      proposition_key: fact.proposition_key,
      independent_families: [],
      model_run_id: null,
      action: {
        kind: 'invalidate',
        target_fact_id: fact.fact_id,
        expected_target_revision: fact.revision,
        relation_to_prior: 'contradicts',
        valid_from: fact.valid_from,
        valid_to: null,
        time_precision: 'instant',
        time_basis: 'event_timestamp',
        source_refs: [source],
        reason_code: 'correction',
        brief_justification: 'The source was interpreted incorrectly.',
        uncertainty: 'low',
        proposition: {
          subject_id: fact.subject_id,
          predicate: fact.predicate,
          value: fact.value,
          statement: fact.statement,
          polarity: fact.polarity,
          modality: fact.modality,
          qualifiers: fact.qualifiers,
          category: fact.category,
          cardinality: fact.cardinality,
          epistemic_kind: fact.epistemic_kind,
        },
      },
    }],
  })
  expect(invalidated?.epistemic_status).toBe('invalidated')
  const invalidatedId = `F:${fact.fact_id}:v${String(fact.revision + 1)}`
  const historical = await finalize('historical', [factVersionId, invalidatedId])
  expect(historical.presented_ids).toEqual([factVersionId])
  expect(historical.removed_at_gate_ids).toEqual([invalidatedId])

  await storage.executeDeletionClosure({
    tenant_id: tenant,
    namespace,
    request_id: 'erase-receipt',
    observation_ids: [observation.observation_id],
    episode_ids: [],
    fact_ids: [],
    delete_entire_namespace: false,
    now_iso: now,
  })
  const afterDeletion = await finalize('deleted', candidateIds)
  expect(afterDeletion.presented_ids).toEqual([procedureId])
  expect(afterDeletion.removed_at_gate_ids).toEqual(candidateIds.filter(id => id !== procedureId))
})
