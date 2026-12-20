/** Witnessed fact closure preserves the independently grounded older assertion across deletion and restore. */
import { execFile } from 'node:child_process'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { expect, it, onTestFinished } from 'vitest'
import { registerMemoryObjectVersion } from '../src/connection.ts'
import { createPgMemoryEngine } from '../src/engine.ts'
import { computeContentSha256, computeDedupKey, sha256Hex } from '../src/hashing.ts'
import { MEMORY_PG_MIGRATIONS } from '../src/migrations/index.ts'
import type { FactEvidenceLink, IngestObservationInput, SourceOffsetRef, TenantContext } from '../src/types.ts'
import { createIsolatedTestDatabase, createMigratedTestEngine, createTestTenant, getTestPgConfig, getTestPgContainer } from './helpers/pg-test-env.ts'

const exec = promisify(execFile)
const infra = fileURLToPath(new URL('../../../../memory-system/infra/', import.meta.url))

async function runToPreviousSchema(
  engine: ReturnType<typeof createPgMemoryEngine>,
  firstExcludedVersion = '017',
): Promise<void> {
  await engine.conn.withMigratorClient(async (client) => {
    await client.query(`CREATE TABLE memory.schema_migrations (
      version text PRIMARY KEY, name text NOT NULL, checksum_sha256 text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now()
    )`)
    for (const migration of MEMORY_PG_MIGRATIONS) {
      if (migration.version === firstExcludedVersion) return
      await client.query(migration.sql)
      await migration.backfill?.(client)
      await client.query('INSERT INTO memory.schema_migrations (version, name, checksum_sha256) VALUES ($1, $2, $3)',
        [migration.version, migration.name, sha256Hex(migration.sql)])
    }
  })
}
async function seedBeforeClaimSlots<T>(
  engine: ReturnType<typeof createPgMemoryEngine>,
  seed: () => Promise<T>,
): Promise<T> {
  // The current repository binds this column on write. The historical catalog must omit it when archived or upgraded.
  await engine.conn.withMigratorClient(async (client) => {
    await client.query('ALTER TABLE memory.fact_versions ADD COLUMN canonical_claim_slot_key text')
  })
  try {
    return await seed()
  } finally {
    await engine.conn.withMigratorClient(async (client) => {
      await client.query('ALTER TABLE memory.fact_versions DROP COLUMN canonical_claim_slot_key')
    })
  }
}

async function seedLegacyObservation(
  engine: ReturnType<typeof createPgMemoryEngine>,
  ctx: TenantContext,
  input: IngestObservationInput & { readonly observationId: string },
): Promise<{ readonly observationId: string; readonly contentSha256: string }> {
  const contentSha256 = computeContentSha256(input.content, input.objectUri ?? null)
  await engine.conn.withTenantTransaction(ctx, async (client) => {
    await registerMemoryObjectVersion(client, {
      tenantId: ctx.tenantId, scopeId: input.namespace, objectType: 'observation',
      objectId: input.observationId, objectRevision: 1, contentHash: contentSha256, retentionStatus: 'active',
    })
    await client.query(
      `INSERT INTO memory.observations (
         tenant_id, namespace, owner_id, session_id, seq, observation_id, source_id, source_event_id,
         dedup_key, speaker_id, speaker_role, source_kind, content, content_sha256, event_time, received_at, metadata, parent_observation_id
       ) VALUES ($1, $2, $3, $4, (
         SELECT COALESCE(max(seq),0) + 1 FROM memory.observations WHERE tenant_id = $1 AND namespace = $2 AND session_id = $4
       ), $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, COALESCE($15::timestamptz, now()), $16::jsonb, $17)`,
      [ctx.tenantId, input.namespace, input.ownerId, input.sessionId, input.observationId, input.sourceId,
        input.sourceEventId, computeDedupKey(ctx.tenantId, input.sourceId, input.sourceEventId), input.speakerId,
        input.speakerRole, input.sourceKind, input.content, contentSha256, input.eventTime ?? null, input.receivedAt ?? null,
        JSON.stringify(input.metadata ?? {}), input.parentObservationId ?? null],
    )
  })
  return { observationId: input.observationId, contentSha256 }
}

const scope = 'project:witnessed-closure'
const started = '2026-01-01T00:00:00.000Z'
const closed = '2026-01-02T00:00:00.000Z'
const after = '2026-01-03T00:00:00.000Z'

interface ExplainPlanNode {
  readonly 'Index Name'?: string
  readonly 'Index Cond'?: string
  readonly Plans?: readonly ExplainPlanNode[]
}

function indexConditions(node: ExplainPlanNode, name: string): readonly string[] {
  const current = node['Index Name'] === name && node['Index Cond'] !== undefined ? [node['Index Cond']] : []
  return [...current, ...(node.Plans ?? []).flatMap(child => indexConditions(child, name))]
}

it.each([['update', 'closure-source'], ['invalidate', 'closure-parent'], ['update', 'closure-origin']] as const)(
  'retires only the witnessed revision on deletion and replay after %s via %s', async (kind, revokedId) => {
    const isolated = await createIsolatedTestDatabase('v73')
    const db = isolated.engine
    onTestFinished(() => isolated.cleanup())
    const ctx = createTestTenant('witness', [scope])
    const prepare = async (engine: typeof db, legacy = false) => {
      await engine.scopes.ensureScope(ctx, { scopeId: scope, namespaceKind: 'project' })
      const seed = async (name: string, parentObservationId?: string, originalSourceId?: string) => {
        const content = name === 'closure-source' ? '🚉 Café closes.' : name
        const input = {
          namespace: scope, ownerId: 'resident', sessionId: 'witness', sourceId: 'test', speakerId: 'resident',
          sourceEventId: name, observationId: name, speakerRole: 'user', sourceKind: 'direct_statement',
          content, enqueueSegmentation: false,
          ...(parentObservationId === undefined ? {} : { parentObservationId }),
          ...(originalSourceId === undefined ? {} : { metadata: { original_source_id: originalSourceId } }),
        } as const
        const observation = legacy ? await seedLegacyObservation(engine, ctx, input)
          : (await engine.observations.ingest(ctx, input)).observation
        const source: SourceOffsetRef = {
          observationId: name, start: 0, end: Array.from(content).length, sourceContentHash: observation.contentSha256,
        }
        const link: FactEvidenceLink = {
          parentType: 'observation', parentId: name, parentRevision: 1, originalSourceId: name,
          evidenceFamilyId: name, relation: 'supports', sourceOffsets: source,
        }
        return { source, link }
      }
      const assertion = await seed('assertion-source')
      await seed('closure-origin')
      await seed('closure-parent', undefined, 'closure-origin')
      const witness = await seed('closure-source', 'closure-parent')
      const successor = await seed('successor-source')
      await engine.facts.commitConsolidation(ctx, {
        expectedScopeEpochs: { [scope]: 0 }, actorId: 'resident', actions: [{
          kind: 'new', factId: 'old-fact', namespace: scope, subjectId: 'old operator', predicate: 'covers',
          cardinality: 'single', value: 'night', statement: 'Original assertion', epistemicKind: 'reported_fact',
          validFrom: started, recordedAt: started, sourceRefs: [assertion.source], evidenceLinks: [assertion.link],
        }],
      })
      return { assertion, witness, successor }
    }
    const { assertion, witness, successor } = await prepare(db)
    const common = {
      targetFactId: 'old-fact', expectedRevision: 1, recordedAt: closed, namespace: scope, closureSourceRefs: [witness.source],
    }
    const rejectedWitnesses = [
      { ...witness.source, sourceContentHash: 'not-the-stored-hash' },
      { ...witness.source, end: Array.from('🚉 Café closes.').length + 1 },
    ]
    for (const revoked of rejectedWitnesses) {
      await expect(db.facts.commitConsolidation(ctx, {
        expectedScopeEpochs: { [scope]: 0 }, actorId: 'resident',
        actions: [{ ...common, kind: 'invalidate', reason: 'bad witness', closureSourceRefs: [revoked] }],
      })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    }
    await db.facts.commitConsolidation(ctx, {
      expectedScopeEpochs: { [scope]: 0 }, actorId: 'resident', actions: kind === 'update' ? [{
        ...common, kind, newFactId: 'new-fact', subjectId: 'new operator', predicate: 'manages', qualifiers: { shift: 'spring' },
        cardinality: 'single', value: 'day', statement: 'Independent successor', epistemicKind: 'reported_fact',
        changeValidAt: closed, relationToPrior: 'supersedes', sourceRefs: [successor.source], evidenceLinks: [successor.link],
      }] : [{ ...common, kind, reason: 'retracted', changeValidAt: closed }],
    })
    expect(await db.facts.getFactHistory(ctx, 'old-fact')).toMatchObject([
      { revision: 1, sourceRefs: [assertion.source], closureSourceRefs: [], recordedTo: new Date(closed) },
      { revision: 2, sourceRefs: [assertion.source], closureSourceRefs: [witness.source], validTo: new Date(closed) },
    ])
    const projection = {
      scopeId: scope, objectType: 'fact' as const, objectId: 'old-fact', objectRevision: 2, searchText: 'Original assertion',
    }
    await db.search.upsertSearchDocument(ctx, projection)
    await db.deletion.executeDeletion(ctx, {
      authorizedRequestId: 'withdraw closure witness', targets: [{ scopeId: scope, targetType: 'observation', targetId: revokedId }],
      stopAfterTombstonePhase: true,
    })
    expect(await db.facts.queryAsOf(ctx, { namespace: scope, validAt: started, recordedAt: started }))
      .toMatchObject([{ factId: 'old-fact', revision: 1, sourceRefs: [assertion.source] }])
    expect(await db.facts.queryAsOf(ctx, { namespace: scope, validAt: started, recordedAt: after })).toEqual([])
    expect(await db.facts.getFactHistory(ctx, 'old-fact')).toMatchObject([
      { revision: 1, statement: 'Original assertion', retentionStatus: 'active' },
      { revision: 2, statement: '[PURGED]', retentionStatus: 'purged', validTo: null, closureSourceRefs: [] },
    ])
    if (kind === 'update') {
      expect(await db.facts.queryAsOf(ctx, { namespace: scope, validAt: after, recordedAt: after })).toMatchObject([{
        factId: 'new-fact', subjectId: 'new operator', predicate: 'manages', qualifiers: { shift: 'spring' },
        sourceRefs: [successor.source],
      }])
    }
    await db.search.upsertSearchDocument(ctx, projection)
    const documents = await db.conn.withTenantTransaction(ctx, client => client.query(
      "SELECT object_revision FROM memory.search_documents WHERE tenant_id = $1 AND object_id = 'old-fact' AND object_revision = 2",
      [ctx.tenantId],
    ))
    expect(documents.rows).toEqual([])
    const ledger = await db.deletion.exportTombstones(ctx)
    expect(ledger).toMatchObject([{
      targetId: revokedId, closureFences: [{ fact_id: 'old-fact', prior_revision: 1, revised_revision: 2 }],
    }])

    const oldDatabase = 'v73_before_' + ctx.tenantId.slice(-10)
    const container = await getTestPgContainer()
    await exec('docker', ['exec', container, 'createdb', '-U', 'postgres', oldDatabase])
    const old = createPgMemoryEngine(getTestPgConfig({ database: oldDatabase }))
    onTestFinished(async () => {
      await old.close()
      await exec('docker', ['exec', container, 'dropdb', '-U', 'postgres', '--force', oldDatabase])
    })
    await exec('docker', ['exec', container, 'psql', '-U', 'postgres', '-d', oldDatabase, '-v', 'ON_ERROR_STOP=1',
      '-f', '/docker-entrypoint-initdb.d/01-extensions-and-roles.sql'])
    let restored = old
    let restoredAssertion = assertion.source
    if (revokedId === 'closure-origin') {
      await runToPreviousSchema(old)
      const archived = await seedBeforeClaimSlots(old, () => prepare(old, true))
      restoredAssertion = archived.assertion.source
      expect(restoredAssertion.sourceContentHash).toBe(computeContentSha256('assertion-source', null))
      expect(assertion.source.sourceContentHash).toBe(sha256Hex('assertion-source'))
      const legacyTrajectory = 'trajectory_before_postings'
      await old.conn.withTenantTransaction(ctx, client => client.query(`
        INSERT INTO memory.trajectories (
          doc_id, tenant_id, trajectory_id, namespace, observation_id, session_id, sequence, environment_id,
          domain, goal, state_before, action_taken, state_after, outcome, preconditions, content_hash, search_text, recorded_at
        ) VALUES ($1, $2, $3, $4, 'assertion-source', 'witness', 0, 'legacy', 'procedure',
          'Legacy step', '', 'Act', 'Done', 'succeeded', ARRAY[' ΟΣ '], $5, 'Legacy step', $6)
      `, [`${ctx.tenantId}:${legacyTrajectory}`, ctx.tenantId, legacyTrajectory, scope, sha256Hex(legacyTrajectory), started]))
      const snapshot = await mkdtemp(join(tmpdir(), 'fact-closure-snapshot-'))
      const latest = await mkdtemp(join(tmpdir(), 'fact-closure-ledger-'))
      const reexport = await mkdtemp(join(tmpdir(), 'fact-closure-reexport-'))
      const restoredDatabase = oldDatabase + '_restored'
      const roundTripDatabase = oldDatabase + '_roundtrip'
      restored = createPgMemoryEngine(getTestPgConfig({ database: restoredDatabase }))
      const restoredEngine = restored
      const roundTrip = createPgMemoryEngine(getTestPgConfig({ database: roundTripDatabase }))
      onTestFinished(async () => {
        await restoredEngine.close()
        await roundTrip.close()
        for (const database of [restoredDatabase, roundTripDatabase]) {
          await exec('docker', ['exec', container, 'dropdb', '-U', 'postgres', '--force', '--if-exists', database])
        }
        for (const directory of [snapshot, latest, reexport]) await rm(directory, { recursive: true, force: true })
      })
      const env = { ...process.env, MEMORY_PG_CONTAINER: container, POSTGRES_USER: 'postgres' }
      await exec('bash', [join(infra, 'backup.sh'), snapshot], { env: { ...env, POSTGRES_DB: oldDatabase } })
      await exec('bash', [join(infra, 'backup.sh'), latest], { env: { ...env, POSTGRES_DB: isolated.database } })
      const archive = (await readdir(snapshot)).find(name => name.endsWith('.dump'))
      const tombstones = (await readdir(latest)).find(name => name.endsWith('.jsonl'))
      if (archive === undefined || tombstones === undefined) throw new Error('Closure backup did not export the archive and ledger')
      const restoreTool = join(infra, 'restore_with_tombstones.sh')
      await exec('bash', [restoreTool, join(snapshot, archive), join(latest, tombstones), restoredDatabase], { env })
      expect((await restored.migrate()).applied).toEqual(MEMORY_PG_MIGRATIONS.filter(item => item.version >= '017').map(item => item.version))
      const trajectorySearch = { scopeIds: [scope], query: 'irrelevantxyz', recordedAt: after, topK: 1 }
      expect((await restored.passages.searchTrajectories(ctx, { ...trajectorySearch, preconditions: ['ος'] }))
        .map(row => row.trajectoryId)).toEqual([legacyTrajectory])
      expect(await restored.passages.searchTrajectories(ctx, { ...trajectorySearch, preconditions: ['οσ'] })).toEqual([])
      expect(await restored.deletion.exportTombstones(ctx)).toMatchObject(ledger)
      await exec('bash', [join(infra, 'backup.sh'), reexport], { env: { ...env, POSTGRES_DB: restoredDatabase } })
      const roundTripLedger = (await readdir(reexport)).find(name => name.endsWith('.jsonl'))
      if (roundTripLedger === undefined) throw new Error('Migrated restore did not re-export the closure ledger')
      await exec('bash', [restoreTool, join(snapshot, archive), join(reexport, roundTripLedger), roundTripDatabase], { env })
      expect((await roundTrip.migrate()).applied).toEqual(MEMORY_PG_MIGRATIONS.filter(item => item.version >= '017').map(item => item.version))
      expect(await roundTrip.facts.queryAsOf(ctx, { namespace: scope, validAt: started, recordedAt: after })).toEqual([])
      expect(await roundTrip.facts.queryAsOf(ctx, { namespace: scope, validAt: started, recordedAt: started }))
        .toMatchObject([{ factId: 'old-fact', revision: 1, recordedTo: new Date(closed) }])
    } else {
      await old.migrate()
      await prepare(old)
      if (revokedId === 'closure-parent') {
        await old.facts.commitConsolidation(ctx, {
          expectedScopeEpochs: { [scope]: 0 }, actorId: 'resident',
          actions: [{
            kind: 'invalidate', targetFactId: 'old-fact', expectedRevision: 1, namespace: scope,
            recordedAt: after, changeValidAt: after, reason: 'independently recorded later closure',
          }],
        })
        const beforeReplay = await old.facts.getFactHistory(ctx, 'old-fact')
        await old.deletion.replayExternalTombstones(ctx, ledger)
        expect(await old.facts.getFactHistory(ctx, 'old-fact')).toEqual(beforeReplay)
        return
      }
      await old.deletion.replayExternalTombstones(ctx, ledger)
    }
    expect(await restored.facts.queryAsOf(ctx, { namespace: scope, validAt: started, recordedAt: started }))
      .toMatchObject([{ factId: 'old-fact', revision: 1, sourceRefs: [restoredAssertion], recordedTo: new Date(closed) }])
    expect(await restored.facts.queryAsOf(ctx, { namespace: scope, validAt: after, recordedAt: after })).toEqual([])
    expect(await restored.facts.getFactHistory(ctx, 'new-fact')).toEqual([])
    await restored.search.upsertSearchDocument(ctx, { ...projection, objectRevision: 1, recordedFrom: started, recordedTo: null })
    const projectedOld = await restored.conn.withTenantTransaction(ctx, client => client.query(
      "SELECT recorded_to FROM memory.search_documents WHERE tenant_id = $1 AND object_id = 'old-fact' AND object_revision = 1",
      [ctx.tenantId],
    ))
    expect(projectedOld.rows).toEqual([{ recorded_to: new Date(closed) }])
  }, 30_000)

it('persists one unresolved transition count per completed checkpoint and resets counts on a deletion epoch', async () => {
  const engine = await createMigratedTestEngine()
  onTestFinished(() => engine.close())
  const ctx = createTestTenant('transition_counts', [scope])
  await engine.scopes.ensureScope(ctx, { scopeId: scope, namespaceKind: 'project' })
  const { observation } = await engine.observations.ingest(ctx, {
    namespace: scope, ownerId: 'resident', sessionId: 'count-probe', sourceId: 'fixture',
    sourceEventId: 'retire', speakerId: 'resident', speakerRole: 'user', sourceKind: 'direct_statement',
    content: 'Scoped source', enqueueSegmentation: false,
  })
  const empty = {
    tenant_id: ctx.tenantId, namespace: scope, session_id: 'sequence',
    seq_start: 1, seq_end: 2, passage_target_tokens: 128, passage_max_tokens: 256, completed_memcell_ids: null,
  } as const
  const complete = { ...empty, completed_memcell_ids: [], unresolved_transition_count: 2, window_unresolved_transition_count: 2 }
  expect(await engine.v3.saveRetainCheckpoint(ctx, empty, 0, [])).not.toMatchObject({ unresolved_transition_count: 0 })
  expect(await engine.v3.saveRetainCheckpoint(ctx, complete, 0, [])).toMatchObject({
    unresolved_transition_count: 2, window_unresolved_transition_count: 2,
  })
  expect(await engine.v3.saveRetainCheckpoint(ctx, { ...complete, unresolved_transition_count: 4 }, 0, [])).toMatchObject({
    unresolved_transition_count: 2, window_unresolved_transition_count: 2,
  })
  const next = { ...empty, seq_start: 3, seq_end: 4 }
  expect(await engine.v3.saveRetainCheckpoint(ctx, next, 0, [])).toMatchObject({
    unresolved_transition_count: 2, window_unresolved_transition_count: undefined,
  })
  await engine.v3.saveRetainCheckpoint(ctx, {
    ...next, completed_memcell_ids: [], unresolved_transition_count: 3, window_unresolved_transition_count: 1,
  }, 0, [])
  await engine.deletion.executeDeletion(ctx, {
    authorizedRequestId: 'new epoch', targets: [{ scopeId: scope, targetType: 'observation', targetId: observation.observationId }],
  })
  const reset = await engine.v3.getRetainCheckpoint(ctx, scope, 'sequence')
  expect(reset?.unresolved_transition_count).toBeUndefined()
  expect(reset?.window_unresolved_transition_count).toBeUndefined()
  const fresh = { ...empty, seq_start: 5, seq_end: 6 }
  await expect(engine.v3.saveRetainCheckpoint(ctx, fresh, 0, [])).rejects.toMatchObject({ code: 'DELETION_EPOCH_CONFLICT' })
  await engine.v3.saveRetainCheckpoint(ctx, fresh, 1, [])
  expect(await engine.v3.saveRetainCheckpoint(ctx, {
    ...fresh, completed_memcell_ids: [], unresolved_transition_count: 1, window_unresolved_transition_count: 1,
  }, 1, [])).toMatchObject({ unresolved_transition_count: 1, window_unresolved_transition_count: 1 })
})

it('backfills the scoped witness equality index from migration 017 and retires the exact entry', async () => {
  const ctx = createTestTenant('witness_index', [scope])
  const container = await getTestPgContainer()
  const database = 'v73_witness_index_' + ctx.tenantId.slice(-10)
  await exec('docker', ['exec', container, 'createdb', '-U', 'postgres', database])
  const engine = createPgMemoryEngine(getTestPgConfig({ database }))
  onTestFinished(async () => {
    await engine.close()
    await exec('docker', ['exec', container, 'dropdb', '-U', 'postgres', '--force', database])
  })
  await exec('docker', ['exec', container, 'psql', '-U', 'postgres', '-d', database, '-v', 'ON_ERROR_STOP=1',
    '-f', '/docker-entrypoint-initdb.d/01-extensions-and-roles.sql'])
  await runToPreviousSchema(engine, '018')
  await engine.scopes.ensureScope(ctx, { scopeId: scope, namespaceKind: 'project' })
  const observation = await seedLegacyObservation(engine, ctx, {
    namespace: scope, ownerId: 'resident', sessionId: 'index', sourceId: 'fixture', observationId: 'indexed-witness',
    sourceEventId: 'indexed-witness', speakerId: 'resident', speakerRole: 'user', sourceKind: 'direct_statement',
    content: 'Witness', enqueueSegmentation: false,
  })
  // Seed the two recorded revisions in the migration 017 schema before its witness table exists.
  const witness: SourceOffsetRef = {
    observationId: observation.observationId, start: 0, end: 7, sourceContentHash: observation.contentSha256,
  }
  await engine.conn.withTenantTransaction(ctx, async (client) => {
    await client.query(
      `INSERT INTO memory.memory_object_versions (tenant_id, scope_id, object_type, object_id, object_revision, content_hash)
       VALUES ($1, $2, 'fact', 'indexed-fact', 1, $3), ($1, $2, 'fact', 'indexed-fact', 2, $3)`,
      [ctx.tenantId, scope, sha256Hex('Original')],
    )
    await client.query(
      `INSERT INTO memory.fact_versions (
         tenant_id, namespace, fact_id, revision, slot_key, proposition_key, cardinality,
         subject_id, predicate, value, polarity, epistemic_kind, epistemic_status, statement,
         valid_from, valid_to, recorded_from, recorded_to, is_latest, closure_source_refs, closure_dependency_ids
       ) SELECT $1, $2, 'indexed-fact', version.rev, 'indexed-slot', 'indexed-proposition', 'single',
           'fixture', 'status', '"open"'::jsonb, 'positive', 'reported_fact', 'supported', 'Original',
           $3, version.valid_to, version.recorded_from, version.recorded_to, false, version.refs, version.dependencies
         FROM (VALUES
           (1, NULL::timestamptz, $3::timestamptz, $4::timestamptz, '[]'::jsonb, ARRAY[]::text[]),
           (2, $4::timestamptz, $4::timestamptz, NULL::timestamptz, $5::jsonb, ARRAY[$6]::text[])
         ) AS version(rev, valid_to, recorded_from, recorded_to, refs, dependencies)`,
      [ctx.tenantId, scope, started, closed, JSON.stringify([witness]), observation.observationId],
    )
    await client.query(
      `INSERT INTO memory.fact_versions (
        tenant_id, namespace, fact_id, revision, slot_key, proposition_key, cardinality, subject_id, predicate,
        value, polarity, epistemic_kind, epistemic_status, statement, valid_from, recorded_from, closure_dependency_ids
      ) SELECT $1, $2, 'fixture-' || n, 1, 'fixture-' || n, 'fixture-' || n, 'multiple', 'fixture item', 'exists',
          to_jsonb(n), 'positive', 'reported_fact', 'supported', 'Unrelated indexing fixture',
          $3, $3, ARRAY['fixture-witness-' || n]
        FROM generate_series(1, 384) AS seed(n)`,
      [ctx.tenantId, scope, started],
    )
  })
  expect((await engine.migrate()).applied).toEqual(MEMORY_PG_MIGRATIONS.filter(item => item.version >= '018').map(item => item.version))
  await engine.conn.withMigratorClient(async (client) => {
    await client.query('ANALYZE memory.fact_closure_witnesses')
  })
  const sql = `SELECT fact_id, revision FROM memory.fact_closure_witnesses
    WHERE tenant_id = $1 AND scope_id = $2 AND witness_id = $3`
  const parameters = [ctx.tenantId, scope, observation.observationId]
  const indexed = await engine.conn.withTenantTransaction(ctx, async (client) => {
    const rows = await client.query(sql, parameters)
    const plan = await client.query<{ 'QUERY PLAN': readonly { Plan: ExplainPlanNode }[] }>(
      'EXPLAIN (FORMAT JSON, COSTS OFF) ' + sql, parameters,
    )
    return { rows: rows.rows, plan: plan.rows[0]?.['QUERY PLAN'][0]?.Plan }
  })
  expect(indexed.rows).toEqual([{ fact_id: 'indexed-fact', revision: '2' }])
  if (indexed.plan === undefined) throw new Error('Expected a PostgreSQL query plan')
  const conditions = indexConditions(indexed.plan, 'fact_closure_witnesses_pkey').join(' ')
  expect(conditions).toContain('tenant_id =')
  expect(conditions).toContain('scope_id =')
  expect(conditions).toContain('witness_id =')
  expect((await engine.conn.queryUnbound(sql, parameters)).rows).toEqual([])
  expect((await engine.conn.withTenantTransaction({ ...ctx, scopeSet: ['project:other'] },
    client => client.query(sql, parameters))).rows).toEqual([])
  expect((await engine.conn.withTenantTransaction(createTestTenant('witness_other_tenant', [scope]),
    client => client.query(sql, parameters))).rows).toEqual([])

  const representedScope = 'project:already-replayed'
  const restoreCtx = { ...ctx, scopeSet: [scope, representedScope] }
  await engine.scopes.ensureScope(restoreCtx, { scopeId: representedScope, namespaceKind: 'project' })
  const represented = await engine.observations.ingest(restoreCtx, {
    namespace: representedScope, ownerId: 'resident', sessionId: 'old', sourceId: 'fixture',
    sourceEventId: 'already-revoked', speakerId: 'resident', speakerRole: 'user', sourceKind: 'direct_statement',
    content: 'The snapshot already records this deletion.', enqueueSegmentation: false,
  })
  await engine.deletion.executeDeletion(restoreCtx, {
    authorizedRequestId: 'already replayed',
    targets: [{ scopeId: representedScope, targetType: 'observation', targetId: represented.observation.observationId }],
  })
  await engine.conn.withTenantTransaction(restoreCtx, async (client) => {
    await client.query(
      `INSERT INTO memory.retain_checkpoints (
         tenant_id, namespace, session_id, seq_start, seq_end, passage_target_tokens, passage_max_tokens,
         completed_memcell_ids, unresolved_transition_count, window_unresolved_transition_count, source_summary_json, source_summary_epoch
       )
       SELECT tenant_id, scope_id, 'checkpoint', 1, 1, 128, 256, '{}'::text[], 2, 1, '{"status":"partial"}'::jsonb, deletion_epoch
       FROM memory.scope_state WHERE tenant_id = $1 AND scope_id = ANY($2::text[])`,
      [ctx.tenantId, restoreCtx.scopeSet],
    )
    await client.query(
      `INSERT INTO memory.retain_window_source_receipts (tenant_id, namespace, session_id, scope_epoch, seq_start, seq_end, receipt_json)
       SELECT tenant_id, scope_id, 'checkpoint', deletion_epoch, 1, 1, '{}'::jsonb
       FROM memory.scope_state WHERE tenant_id = $1 AND scope_id = ANY($2::text[])`,
      [ctx.tenantId, restoreCtx.scopeSet],
    )
  })

  const snapshot = await mkdtemp(join(tmpdir(), 'fact-closure-index-snapshot-'))
  const latest = await mkdtemp(join(tmpdir(), 'fact-closure-index-ledger-'))
  const restoredDatabase = database + '_restored'
  const restored = createPgMemoryEngine(getTestPgConfig({ database: restoredDatabase }))
  onTestFinished(async () => {
    await restored.close()
    await exec('docker', ['exec', container, 'dropdb', '-U', 'postgres', '--force', '--if-exists', restoredDatabase])
    for (const directory of [snapshot, latest]) await rm(directory, { recursive: true, force: true })
  })
  const env = { ...process.env, MEMORY_PG_CONTAINER: container, POSTGRES_USER: 'postgres', POSTGRES_DB: database }
  await exec('bash', [join(infra, 'backup.sh'), snapshot], { env })
  await engine.deletion.executeDeletion(ctx, {
    authorizedRequestId: 'revoke indexed witness',
    targets: [{ scopeId: scope, targetType: 'observation', targetId: observation.observationId }],
  })
  expect((await engine.conn.withTenantTransaction(ctx, client => client.query(sql, parameters))).rows).toEqual([])
  const expectedHistory = [
    { revision: 1, statement: 'Original', retentionStatus: 'active', recordedTo: new Date(closed) },
    { revision: 2, retentionStatus: 'purged' },
  ]
  expect(await engine.facts.getFactHistory(ctx, 'indexed-fact')).toMatchObject(expectedHistory)

  await exec('bash', [join(infra, 'backup.sh'), latest], { env })
  const archive = (await readdir(snapshot)).find(name => name.endsWith('.dump'))
  const tombstones = (await readdir(latest)).find(name => name.endsWith('.jsonl'))
  if (archive === undefined || tombstones === undefined) throw new Error('Missing indexed closure backup')
  const restoreTool = join(infra, 'restore_with_tombstones.sh')
  await exec('bash', [restoreTool, join(snapshot, archive), join(latest, tombstones), restoredDatabase], { env })
  expect((await restored.migrate()).applied).toEqual([])
  expect(await restored.facts.getFactHistory(ctx, 'indexed-fact')).toMatchObject(expectedHistory)
  expect((await restored.conn.withTenantTransaction(ctx, client => client.query(sql, parameters))).rows).toEqual([])
  const checkpoints = await restored.conn.withTenantTransaction(restoreCtx, client => client.query(
    `SELECT c.namespace, s.deletion_epoch, c.unresolved_transition_count, c.window_unresolved_transition_count,
            c.source_summary_json, c.source_summary_epoch, r.scope_epoch AS receipt_epoch
     FROM memory.retain_checkpoints c
     JOIN memory.scope_state s ON s.tenant_id = c.tenant_id AND s.scope_id = c.namespace
     LEFT JOIN memory.retain_window_source_receipts r
       ON r.tenant_id = c.tenant_id AND r.namespace = c.namespace AND r.session_id = c.session_id
     WHERE c.tenant_id = $1 AND c.session_id = 'checkpoint' ORDER BY c.namespace`,
    [ctx.tenantId],
  ))
  expect(checkpoints.rows).toEqual([{
    namespace: representedScope, deletion_epoch: '1', unresolved_transition_count: '2', window_unresolved_transition_count: '1',
    source_summary_json: { status: 'partial' }, source_summary_epoch: '1', receipt_epoch: '1',
  }, {
    namespace: scope, deletion_epoch: '2', unresolved_transition_count: null, window_unresolved_transition_count: null,
    source_summary_json: null, source_summary_epoch: null, receipt_epoch: null,
  }])
  const grants = await restored.conn.queryUnbound(`SELECT
    has_table_privilege('memory_app', 'memory.fact_closure_witnesses', 'UPDATE') AS app_update,
    has_table_privilege('memory_app', 'memory.fact_closure_witnesses', 'INSERT') AS app_insert,
    has_table_privilege('memory_readonly', 'memory.fact_closure_witnesses', 'INSERT') AS readonly_insert`)
  expect(grants.rows).toEqual([{ app_update: false, app_insert: true, readonly_insert: false }])
}, 20_000)

it('upgrades both observation indexes from the original scoped receipt clock', async () => {
  const ctx = createTestTenant('observation_projection_receipt_clock', [scope])
  const container = await getTestPgContainer()
  const database = 'observation_clock_' + ctx.tenantId.slice(-10)
  await exec('docker', ['exec', container, 'createdb', '-U', 'postgres', database])
  const engine = createPgMemoryEngine(getTestPgConfig({ database }))
  onTestFinished(async () => {
    await engine.close()
    await exec('docker', ['exec', container, 'dropdb', '-U', 'postgres', '--force', database])
  })
  await exec('docker', ['exec', container, 'psql', '-U', 'postgres', '-d', database, '-v', 'ON_ERROR_STOP=1',
    '-f', '/docker-entrypoint-initdb.d/01-extensions-and-roles.sql'])
  await runToPreviousSchema(engine, '022')
  await engine.scopes.ensureScope(ctx, { scopeId: scope, namespaceKind: 'project' })
  const space = 'legacy-projection-receipt-clock'
  const vector = [1, 0, 0, 0]
  await engine.search.registerEmbeddingSpace(ctx, {
    embeddingSpaceId: space, modelId: 'fixture', modelRevision: '1', tokenizerRevision: '1',
    dimensions: 4, storageType: 'vector_generic', pooling: 'mean', normalize: true,
    queryTemplateVersion: '1', documentTemplateVersion: '1', maxInputTokens: 100,
    outputDtype: 'float32', distanceMetric: 'cosine', status: 'active',
  })
  const sources = ['earlyclock', 'lateclock']
  for (const [index, observationId] of sources.entries()) {
    const recordedAt = index === 0 ? started : '2031-01-01T00:00:00Z'
    await seedLegacyObservation(engine, ctx, {
      namespace: scope, ownerId: 'owner', sessionId: observationId, sourceId: 'fixture', observationId,
      sourceEventId: observationId, speakerId: 'owner', speakerRole: 'user', sourceKind: 'direct_statement',
      content: 'calibration ' + observationId, eventTime: started, receivedAt: after, metadata: { recorded_at: recordedAt },
      enqueueSegmentation: false,
    })
    await engine.search.upsertSearchDocument(ctx, {
      scopeId: scope, objectType: 'observation', objectId: observationId, objectRevision: 1, searchText: 'calibration',
      validFrom: recordedAt, recordedFrom: recordedAt,
    })
    await engine.search.upsertEmbedding(ctx, {
      namespace: scope, objectType: 'observation', objectId: observationId, objectRevision: 1,
      embeddingSpaceId: space, vector, chunkTextHash: sha256Hex('calibration'),
      validFrom: recordedAt, recordedFrom: recordedAt,
    })
  }
  const lookup = async (recordedAt: string) => {
    const query = { scopeIds: [scope], validAt: closed, recordedAt, topK: 4, objectTypes: ['observation'] as const }
    const [lexical, dense] = await Promise.all([
      engine.search.searchBm25(ctx, { ...query, query: 'calibration' }),
      engine.search.searchDense(ctx, { ...query, embeddingSpaceId: space, queryVector: vector }),
    ])
    return [lexical.map(hit => hit.objectId).sort(), dense.map(hit => hit.objectId).sort()]
  }
  await engine.conn.withTenantTransaction(ctx, client => client.query(
    `INSERT INTO memory.raw_passages (
       doc_id, tenant_id, passage_id, namespace, observation_id, session_id, sequence, passage_ordinal,
       start_code_point, end_code_point, char_start, char_end, speaker_id, speaker_role, source_kind,
       epistemic_role, event_time, recorded_at, text, indexed_text, content_hash, created_at
     ) SELECT tenant_id || ':released-passage', tenant_id, 'released-passage', namespace, observation_id, session_id, seq, 0,
              0, length(content), 0, length(content), speaker_id, speaker_role, source_kind,
              'user_stated', event_time, received_at, content, 'owner: ' || content, content_sha256, received_at
       FROM memory.observations WHERE tenant_id = $1 AND namespace = $2 AND observation_id = 'earlyclock'`,
    [ctx.tenantId, scope],
  ))
  const rawBefore = await engine.observations.getLiveByIds(ctx, sources)
  expect(rawBefore).toHaveLength(2)
  expect(await lookup(closed)).toEqual([['earlyclock'], ['earlyclock']])
  expect((await engine.migrate()).applied).toEqual(
    MEMORY_PG_MIGRATIONS.filter(item => item.version >= '022').map(item => item.version),
  )
  expect(await lookup(closed)).toEqual([[], []])
  expect(await lookup(after)).toEqual([sources, sources])
  const canonical = await engine.passages.getSourcePassages(ctx, {
    scopes: [scope], sources: sources.map(observation_id => ({ namespace: scope, observation_id })),
    recordedAt: after, requireOffsets: false, limit: 2,
  })
  expect(canonical).toMatchObject(sources.map(observationId => ({
    observationId, text: 'calibration ' + observationId, recordedAt: new Date(after), eventTime: new Date(started),
  })))
  expect(canonical[0]?.passageId).toBe('released-passage')
  const rawAfter = await engine.observations.getLiveByIds(ctx, sources)
  expect(rawAfter).toHaveLength(rawBefore.length)
  expect(rawAfter).toEqual(expect.arrayContaining([...rawBefore]))
  expect((await engine.migrate()).applied).toEqual([])
  const policies = await engine.conn.withMigratorClient(client => client.query(
    "SELECT policyname FROM pg_policies WHERE schemaname = 'memory' AND policyname LIKE 'migration_observation_clock%'",
  ))
  expect(policies.rows).toEqual([])
})
