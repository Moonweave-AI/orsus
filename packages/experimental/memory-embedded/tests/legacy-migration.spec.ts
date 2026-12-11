/**
 * Real-file legacy `memory.sqlite` (schema v8) migration tests verifying backup-first safety,
 * zero data loss across facts/episodes/procedures/edges/aliases/watermarks, zero raw UUID leaks,
 * FTS5 searchability after migration, and strict idempotency on repeat invocations.
 */

import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import {
  createEmbeddedMemoryStorage,
  migrateLegacyMemorySqlite,
  sanitizeLegacyMemoryText,
} from '../src/index.ts'

const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/iu
const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'orsus-legacy-mig-'))
  tempDirs.push(dir)
  return dir
}

/** Create a realistic legacy v8 `memory.sqlite` file matching `packages/experimental/memory-sqlite/src/schema.ts`. */
function seedLegacyV8Sqlite(filePath: string): void {
  const db = new DatabaseSync(filePath)
  try {
    db.exec('PRAGMA journal_mode = WAL;')
    db.exec(`
      CREATE TABLE meta (singleton INTEGER PRIMARY KEY CHECK (singleton = 1), schema_version INTEGER NOT NULL) STRICT;
      INSERT INTO meta (singleton, schema_version) VALUES (1, 8);
      CREATE TABLE facts (
        id TEXT PRIMARY KEY,
        resident TEXT NOT NULL,
        statement TEXT NOT NULL,
        valid_from INTEGER NOT NULL,
        invalid_at INTEGER,
        source_session TEXT NOT NULL,
        source_seq INTEGER NOT NULL,
        trust TEXT NOT NULL CHECK (trust IN ('verified', 'internal', 'untrusted')),
        created_at INTEGER NOT NULL,
        invalidated_by TEXT,
        invalid_reason TEXT,
        recall_weight REAL NOT NULL DEFAULT 1.0,
        last_used_at INTEGER,
        entity TEXT,
        predicate TEXT,
        conflict_key TEXT,
        invalidation_recorded_at INTEGER,
        last_decayed_at INTEGER,
        scope_layer TEXT NOT NULL DEFAULT 'agent',
        scope_id TEXT NOT NULL DEFAULT '',
        kind TEXT NOT NULL DEFAULT 'fact',
        pinned INTEGER NOT NULL DEFAULT 0,
        access_count INTEGER NOT NULL DEFAULT 0,
        archived_at INTEGER,
        paused_at TEXT,
        supersedes_fact_id TEXT,
        tags_json TEXT NOT NULL DEFAULT '[]',
        metadata_json TEXT NOT NULL DEFAULT '{}'
      ) STRICT;
      CREATE TABLE fact_entities (
        fact_id TEXT NOT NULL,
        position INTEGER NOT NULL,
        entity TEXT NOT NULL,
        entity_key TEXT NOT NULL,
        PRIMARY KEY (fact_id, position)
      ) STRICT;
      CREATE TABLE entities (
        resident TEXT NOT NULL,
        name TEXT NOT NULL,
        aliases TEXT NOT NULL DEFAULT '[]',
        PRIMARY KEY (resident, name)
      ) STRICT;
      CREATE TABLE episodes (
        id TEXT PRIMARY KEY,
        resident TEXT NOT NULL,
        session TEXT NOT NULL,
        from_seq INTEGER NOT NULL,
        to_seq INTEGER NOT NULL,
        summary TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        commitments TEXT NOT NULL DEFAULT '[]',
        trust TEXT NOT NULL DEFAULT 'internal',
        scope_layer TEXT NOT NULL DEFAULT 'agent',
        scope_id TEXT NOT NULL DEFAULT ''
      ) STRICT;
      CREATE TABLE procedures (
        id TEXT PRIMARY KEY,
        resident TEXT NOT NULL,
        name TEXT NOT NULL,
        skill TEXT NOT NULL,
        description TEXT NOT NULL,
        source_session TEXT NOT NULL,
        source_seq INTEGER NOT NULL,
        trust TEXT NOT NULL,
        successes INTEGER NOT NULL DEFAULT 0,
        failures INTEGER NOT NULL DEFAULT 0,
        last_outcome_at INTEGER,
        created_at INTEGER NOT NULL,
        scope_layer TEXT NOT NULL DEFAULT 'agent',
        scope_id TEXT NOT NULL DEFAULT ''
      ) STRICT;
      CREATE TABLE memory_edges (
        id TEXT PRIMARY KEY,
        scope_layer TEXT NOT NULL,
        scope_id TEXT NOT NULL,
        resident TEXT NOT NULL,
        source_entity TEXT NOT NULL,
        source_entity_key TEXT NOT NULL,
        relation TEXT NOT NULL,
        relation_key TEXT NOT NULL,
        target_entity TEXT NOT NULL,
        target_entity_key TEXT NOT NULL,
        fact_id TEXT,
        weight REAL NOT NULL DEFAULT 1.0,
        valid_from INTEGER NOT NULL,
        valid_to INTEGER,
        recorded_at INTEGER NOT NULL,
        invalidated_at INTEGER,
        superseded_by_edge_id TEXT,
        invalidation_recorded_at INTEGER,
        multi_valued INTEGER NOT NULL DEFAULT 0
      ) STRICT;
      CREATE TABLE entity_aliases (
        scope_id TEXT NOT NULL,
        alias_key TEXT NOT NULL,
        alias_name TEXT NOT NULL,
        canonical_name TEXT NOT NULL,
        canonical_key TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (scope_id, alias_key)
      ) STRICT;
      CREATE TABLE memory_ingestion_watermarks (
        source_kind TEXT NOT NULL,
        source_id TEXT NOT NULL,
        revision TEXT NOT NULL,
        ingested_at TEXT NOT NULL,
        PRIMARY KEY (source_kind, source_id)
      ) STRICT;
    `)

    const t1 = Date.parse('2026-05-01T08:00:00.000Z')
    const t2 = Date.parse('2026-05-10T08:00:00.000Z')

    // 1) Active pinned verified fact containing raw legacy Task UUID and assigned-to UUID!
    db.prepare(
      `INSERT INTO facts (
         id, resident, statement, valid_from, invalid_at, source_session, source_seq, trust, created_at,
         entity, predicate, conflict_key, scope_layer, scope_id, kind, pinned
       ) VALUES (?, ?, ?, ?, NULL, 'sess_1', 1, 'verified', ?, ?, 'status', '["t5","status"]', 'project', 'orsus', 'fact', 1)`,
    ).run(
      'legacy_fact_1',
      'alice',
      'Task 794612b8-7edb-4cd6-9e80-bbe64ef5eaea "T-5 独立评审层报告" is currently backlog, assigned to 11111111-2222-3333-4444-555555555555.',
      t1,
      t1,
      '794612b8-7edb-4cd6-9e80-bbe64ef5eaea',
    )

    // 2) Historical invalidated fact superseded by fact 3.
    db.prepare(
      `INSERT INTO facts (
         id, resident, statement, valid_from, invalid_at, source_session, source_seq, trust, created_at,
         invalidated_by, invalid_reason, entity, predicate, conflict_key, invalidation_recorded_at,
         scope_layer, scope_id, kind, pinned
       ) VALUES (?, ?, ?, ?, ?, 'sess_1', 2, 'internal', ?, 'legacy_fact_3', 'upgraded', 'Orsus', 'runtime', '["orsus","runtime"]', ?, 'project', 'orsus', 'fact', 0)`,
    ).run('legacy_fact_2', 'alice', 'Orsus uses legacy memory-sqlite.', t1, t2, t1, t2)

    // 3) Superseding active fact.
    db.prepare(
      `INSERT INTO facts (
         id, resident, statement, valid_from, invalid_at, source_session, source_seq, trust, created_at,
         entity, predicate, conflict_key, scope_layer, scope_id, kind, pinned, supersedes_fact_id
       ) VALUES (?, ?, ?, ?, NULL, 'sess_2', 1, 'verified', ?, 'Orsus', 'runtime', '["orsus","runtime"]', 'project', 'orsus', 'fact', 0, 'legacy_fact_2')`,
    ).run('legacy_fact_3', 'alice', 'Orsus uses memory-embedded with FTS5 BM25.', t2, t2)

    // 4) Archived fact.
    db.prepare(
      `INSERT INTO facts (
         id, resident, statement, valid_from, invalid_at, source_session, source_seq, trust, created_at,
         entity, predicate, scope_layer, scope_id, kind, pinned, archived_at
       ) VALUES (?, ?, ?, ?, NULL, 'sess_3', 1, 'internal', ?, 'Draft', 'note', 'agent', 'alice', 'fact', 0, ?)`,
    ).run('legacy_fact_4', 'alice', 'Temporary sprint draft archived after launch.', t1, t1, t2)

    // Episode containing a raw session UUID & cantilune:// link.
    db.prepare(
      `INSERT INTO episodes (id, resident, session, from_seq, to_seq, summary, created_at, scope_layer, scope_id)
       VALUES ('legacy_ep_1', 'alice', 'sess_1', 1, 5, ?, ?, 'project', 'orsus')`,
    ).run(
      'Reviewed [Architecture Spec](cantilune://doc/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee) in Session 99999999-8888-7777-6666-555555555555 and approved Memory Studio.',
      t2,
    )

    // Verified procedure & candidate procedure.
    db.prepare(
      `INSERT INTO procedures (id, resident, name, skill, description, source_session, source_seq, trust, created_at, scope_layer, scope_id)
       VALUES ('legacy_proc_1', 'alice', 'release_build', 'Run pnpm build and smoke test', 'Verified desktop release checklist', 'sess_1', 3, 'verified', ?, 'project', 'orsus')`,
    ).run(t2)
    db.prepare(
      `INSERT INTO procedures (id, resident, name, skill, description, source_session, source_seq, trust, created_at, scope_layer, scope_id)
       VALUES ('legacy_proc_2', 'alice', 'draft_script', 'Try experimental flag', 'Unverified draft procedure', 'sess_1', 4, 'internal', ?, 'project', 'orsus')`,
    ).run(t2)

    // Graph edge, entity aliases, and ingestion watermark.
    db.prepare(
      `INSERT INTO memory_edges (
         id, scope_layer, scope_id, resident, source_entity, source_entity_key, relation, relation_key,
         target_entity, target_entity_key, fact_id, weight, valid_from, recorded_at
       ) VALUES ('legacy_edge_1', 'project', 'orsus', 'alice', 'Orsus', 'orsus', 'supports', 'supports', 'Memory Studio', 'memory studio', 'legacy_fact_3', 1.0, ?, ?)`,
    ).run(t2, t2)

    db.prepare(
      `INSERT INTO entity_aliases (scope_id, alias_key, alias_name, canonical_name, canonical_key, created_at)
       VALUES ('alice', 'orsus_app', 'Orsus App', 'Orsus', 'orsus', '2026-05-10T08:00:00.000Z')`,
    ).run()
    db.prepare(
      'INSERT INTO entities (resident, name, aliases) VALUES (\'alice\', \'PostgreSQL 17\', \'["PG17","ParadeDB"]\')',
    ).run()
    db.prepare(
      `INSERT INTO memory_ingestion_watermarks (source_kind, source_id, revision, ingested_at)
       VALUES ('doc', 'spec_v1', 'rev_42', '2026-05-10T08:00:00.000Z')`,
    ).run()
  } finally {
    db.close()
  }
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true })
  }
})

describe('migrateLegacyMemorySqlite (legacy memory.sqlite v1-v8 -> memory-embedded)', () => {
  it('backs up legacy DB first, migrates all tables with zero raw UUID leaks, indexes into FTS5, and stays idempotent', async () => {
    const dir = makeTempDir()
    const legacyPath = join(dir, 'memory.sqlite')
    const targetPath = join(dir, 'orsus-memory-embedded.sqlite')
    seedLegacyV8Sqlite(legacyPath)

    const target = createEmbeddedMemoryStorage({ dbPath: targetPath })
    try {
      const report = await migrateLegacyMemorySqlite(legacyPath, target, {
        tenantId: 'tenant_orsus',
        nowIso: '2026-06-15T12:00:00.000Z',
      })

      expect(report.alreadyMigrated).toBe(false)
      expect(report.legacySchemaVersion).toBe(8)
      expect(report.backupPath).not.toBeNull()
      expect(report.backupPath !== null && existsSync(report.backupPath)).toBe(true)
      expect(report.factsMigrated).toBe(4)
      expect(report.episodesMigrated).toBe(1)
      expect(report.proceduresMigrated).toBe(2)
      expect(report.edgesMigrated).toBe(1)
      expect(report.aliasesMigrated).toBe(3)
      expect(report.watermarksMigrated).toBe(1)

      // Verify every migrated fact preserves metadata and has ZERO raw UUID leaks!
      const projectFacts = await target.listFacts({
        tenant_id: 'tenant_orsus',
        namespaces: ['project:orsus', 'agent_private:alice'],
        include_superseded: true,
      })
      expect(projectFacts).toHaveLength(4)
      for (const f of projectFacts) {
        expect(UUID_RE.test(f.statement)).toBe(false)
        expect(UUID_RE.test(f.subject_id)).toBe(false)
      }

      const pinnedFact = projectFacts.find(f => f.fact_id === 'legacy_fact_1')
      expect(pinnedFact?.mandatory_constraint).toBe(true)
      expect(pinnedFact?.epistemic_kind).toBe('observed_fact')
      expect(pinnedFact?.statement).toContain('T-5 独立评审层报告')
      expect(pinnedFact?.statement).not.toContain('794612b8')
      expect(pinnedFact?.statement).not.toContain('11111111')

      const supersededFact = projectFacts.find(f => f.fact_id === 'legacy_fact_2')
      expect(supersededFact?.epistemic_status).toBe('superseded')
      expect(supersededFact?.valid_to).not.toBeNull()

      const successorFact = projectFacts.find(f => f.fact_id === 'legacy_fact_3')
      expect(successorFact?.supersedes_fact_id).toBe('legacy_fact_2')

      const archivedFact = projectFacts.find(f => f.fact_id === 'legacy_fact_4')
      expect(archivedFact?.retention_status).toBe('archived')

      // Episodes sanitized with zero raw UUIDs or cantilune:// URLs.
      const episodes = await target.listEpisodes('tenant_orsus', ['project:orsus'], 10)
      expect(episodes).toHaveLength(1)
      expect(UUID_RE.test(episodes[0]?.summary ?? '')).toBe(false)
      expect(episodes[0]?.summary).not.toContain('cantilune://')
      expect(episodes[0]?.summary).toContain('Memory Studio')

      // Verified vs candidate procedures respected.
      const validatedProcs = await target.listProcedures({
        tenant_id: 'tenant_orsus',
        namespaces: ['project:orsus'],
        include_unvalidated: false,
      })
      expect(validatedProcs.map(p => p.procedure_id)).toEqual(['legacy_proc_1'])
      expect(validatedProcs[0]?.validated_by_principal_id).toBe('legacy_migration_verified')

      const allProcs = await target.listProcedures({
        tenant_id: 'tenant_orsus',
        namespaces: ['project:orsus'],
        include_unvalidated: true,
      })
      expect(allProcs).toHaveLength(2)

      // Migrated CJK & English facts are immediately searchable via SQLite FTS5 BM25!
      const cjkSearch = await target.searchBm25({
        tenant_id: 'tenant_orsus',
        namespaces: ['project:orsus'],
        query: '独立评审层报告',
        valid_time: { relation: 'at', at_utc: '2026-06-15T12:00:00.000Z' },
        recorded_time_cutoff: '2026-06-15T12:00:00.000Z',
        limit: 5,
      })
      expect(cjkSearch[0]?.object_id).toBe('legacy_fact_1')

      // Graph edges migrated and queryable.
      const graph = await target.getGraphProjection({
        tenant_id: 'tenant_orsus',
        namespace: 'project:orsus',
        center_id: 'Orsus',
        max_hops: 2,
        max_nodes: 10,
      })
      expect(graph.edges.map(e => e.edge_id)).toEqual(['legacy_edge_1'])

      // Second invocation is idempotent (alreadyMigrated === true, zero duplicate rows).
      const secondRun = await migrateLegacyMemorySqlite(legacyPath, target, {
        tenantId: 'tenant_orsus',
        nowIso: '2026-06-16T00:00:00.000Z',
      })
      expect(secondRun.alreadyMigrated).toBe(true)
      expect(secondRun.backupPath).toBe(report.backupPath)
      expect(secondRun.factsMigrated).toBe(4)

      const factsAfterSecond = await target.listFacts({
        tenant_id: 'tenant_orsus',
        namespaces: ['project:orsus', 'agent_private:alice'],
        include_superseded: true,
      })
      expect(factsAfterSecond).toHaveLength(4)
    } finally {
      target.close()
    }
  })

  it('sanitizes CJK and English dangling UUID clauses cleanly', () => {
    const cleaned = sanitizeLegacyMemoryText(
      '任务 794612b8-7edb-4cd6-9e80-bbe64ef5eaea "发布评审" 状态为进行中，指派给 account-11111111-2222-3333-4444-555555555555。',
    )
    expect(UUID_RE.test(cleaned)).toBe(false)
    expect(cleaned).toContain('发布评审')
    expect(cleaned).toContain('状态为进行中')
  })
})
