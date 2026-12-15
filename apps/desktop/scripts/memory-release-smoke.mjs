/**
 * Cross-platform Release smoke for the Orsus zero-Docker embedded memory engine (`node:sqlite`).
 * Runs on macOS, Linux, and Windows (x64 & arm64) with zero Docker, zero Python, and zero API keys.
 *
 * Verifies 4 release invariants in an isolated temporary directory:
 * 1. Cold start: boots `OrsusMemoryEnginePlugin` in embedded mode and checks `getEngineStatus()` + `runDoctor()`.
 * 2. Legacy migration: seeds a v8 `memory.sqlite`, verifies backup-first `.bak.*` creation, multilingual migration,
 *    FTS5 BM25 searchability, and idempotency on repeat boot.
 * 3. Write / Read / Delete (`D_closure`): writes multilingual facts (`en`, `zh`, `ja`, code), reads back via
 *    `listCurrent()`, deletes via `forgetWithClosure()`, and confirms zero deleted leaks.
 * 4. Restart persistence & tombstone-safe backup/restore: closes and reopens on disk, confirms survivors persist,
 *    that recall requires a model route, and that backup restoration keeps tombstoned records absent.
 *
 * Usage:
 *   node apps/desktop/scripts/memory-release-smoke.mjs
 */

import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath, pathToFileURL } from 'node:url'

const REPO_ROOT = resolve(fileURLToPath(new URL('../../..', import.meta.url)))

async function loadModules() {
  const cordisUrl = pathToFileURL(join(REPO_ROOT, 'vendor/cordis/lib/index.js')).href
  const memoryUrl = pathToFileURL(join(REPO_ROOT, 'packages/experimental/memory/lib/index.js')).href
  const embeddedUrl = pathToFileURL(join(REPO_ROOT, 'packages/experimental/memory-embedded/lib/index.js')).href
  const pipelineUrl = pathToFileURL(join(REPO_ROOT, 'packages/experimental/memory-pipeline/lib/index.js')).href

  const [cordis, memory, embedded, pipeline] = await Promise.all([
    import(cordisUrl),
    import(memoryUrl),
    import(embeddedUrl),
    import(pipelineUrl),
  ])
  return { cordis, memory, embedded, pipeline }
}

/** Seed a realistic legacy v8 `memory.sqlite` database matching `memory-sqlite`'s schema. */
function seedLegacyV8Sqlite(filePath, residentId) {
  mkdirSync(dirname(filePath), { recursive: true })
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
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        success_count INTEGER NOT NULL DEFAULT 0,
        failure_count INTEGER NOT NULL DEFAULT 0,
        trust TEXT NOT NULL DEFAULT 'internal',
        scope_layer TEXT NOT NULL DEFAULT 'agent',
        scope_id TEXT NOT NULL DEFAULT '',
        source_session TEXT NOT NULL DEFAULT '',
        source_seq INTEGER NOT NULL DEFAULT 0
      ) STRICT;
      CREATE TABLE memory_edges (
        id TEXT PRIMARY KEY,
        resident TEXT NOT NULL,
        scope_layer TEXT NOT NULL DEFAULT 'agent',
        scope_id TEXT NOT NULL DEFAULT '',
        source_entity TEXT NOT NULL,
        relation TEXT NOT NULL,
        target_entity TEXT NOT NULL,
        weight REAL NOT NULL DEFAULT 1.0,
        valid_from INTEGER NOT NULL,
        invalid_at INTEGER,
        recorded_at INTEGER NOT NULL,
        source_fact_id TEXT
      ) STRICT;
    `)
    const now = Date.now()
    db.prepare(`
      INSERT INTO facts (
        id, resident, statement, valid_from, source_session, source_seq, trust, created_at,
        entity, predicate, scope_layer, scope_id, kind, pinned
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      'legacy-fact-1',
      residentId,
      'Orsus desktop release builds run embedded SQLite storage by default.',
      now - 60_000,
      'ses-legacy-1',
      1,
      'verified',
      now - 60_000,
      'Orsus',
      'default-storage',
      'agent',
      residentId,
      'fact',
      1,
    )
    db.prepare(`
      INSERT INTO facts (
        id, resident, statement, valid_from, source_session, source_seq, trust, created_at,
        entity, predicate, scope_layer, scope_id, kind, pinned
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      'legacy-fact-2',
      residentId,
      '发布安装包默认使用零依赖内嵌数据库，无需安装 Docker。',
      now - 30_000,
      'ses-legacy-1',
      2,
      'internal',
      now - 30_000,
      '发布安装包',
      'database-mode',
      'agent',
      residentId,
      'fact',
      0,
    )
    db.prepare('INSERT INTO fact_entities (fact_id, position, entity, entity_key) VALUES (?, ?, ?, ?)')
      .run('legacy-fact-1', 0, 'Orsus', 'orsus')
    db.prepare('INSERT INTO fact_entities (fact_id, position, entity, entity_key) VALUES (?, ?, ?, ?)')
      .run('legacy-fact-2', 0, '发布安装包', '发布安装包')
  } finally {
    db.close()
  }
}

async function main() {
  const started = Date.now()
  const root = mkdtempSync(join(tmpdir(), 'orsus-memory-release-smoke-'))
  try {
    const { cordis, memory, embedded, pipeline } = await loadModules()
    const { Context } = cordis
    const { ResidentId } = memory
    const { EmbeddedMemoryStorage, createEmbeddedMemoryStorage, migrateLegacyMemorySqlite } = embedded
    const { OrsusMemoryEnginePlugin } = pipeline

    const resident = ResidentId('smoke-resident')
    const coldDbPath = join(root, 'cold', 'agent-memory.sqlite')
    const legacyPath = join(root, 'mig', 'memory.sqlite')
    const migratedDbPath = join(root, 'mig', 'agent-memory.sqlite')
    const modelDir = join(root, 'models')

    // 1. Cold start (zero API keys, zero Docker, zero Python)
    const coldCtx = new Context()
    await coldCtx.plugin(OrsusMemoryEnginePlugin, {
      storageMode: 'embedded',
      path: coldDbPath,
      legacySqlitePath: join(root, 'cold', 'nonexistent.sqlite'),
      localModelDir: modelDir,
    })
    assert.ok(coldCtx.memory, 'cold start must provide ctx.memory')
    const coldEngine = coldCtx.get('memoryEngine')
    assert.ok(coldEngine, 'cold start must provide ctx.memoryEngine')
    const coldStatus = await coldEngine.getEngineStatus()
    assert.equal(coldStatus.storageMode, 'embedded')
    assert.equal(coldStatus.localModel?.tier, 'tier0_bm25')
    assert.equal(coldStatus.localModel?.rerankerActive, false)
    assert.equal(coldStatus.doctor.database.ready, true)
    assert.equal(coldStatus.doctor.indexes.ready, true)
    assert.equal(coldStatus.llm.configured, false, 'cold start without configured Orsus model must report llm.configured === false')
    if (typeof coldEngine.listMentalModels === 'function') {
      const initialModels = await coldEngine.listMentalModels(resident)
      assert.ok(Array.isArray(initialModels), 'listMentalModels must return an array on cold start')
      for (const kind of ['profile', 'timeline', 'topic', 'entity', 'environment']) {
        const filtered = await coldEngine.listMentalModels(resident, { kind })
        assert.ok(Array.isArray(filtered), `listMentalModels must accept v4 kind "${kind}"`)
      }
    }
    await coldCtx.fiber.dispose()

    // 2. Legacy v8 memory.sqlite backup-first migration + idempotency
    seedLegacyV8Sqlite(legacyPath, String(resident))
    const migStorage = createEmbeddedMemoryStorage({ dbPath: migratedDbPath })
    const firstMigration = await migrateLegacyMemorySqlite(legacyPath, migStorage, { tenantId: 'default' })
    assert.equal(firstMigration.alreadyMigrated, false)
    assert.equal(firstMigration.factsMigrated, 2)
    assert.ok(firstMigration.backupPath && existsSync(firstMigration.backupPath), 'backup-first .bak file must exist')
    const secondMigration = await migrateLegacyMemorySqlite(legacyPath, migStorage, { tenantId: 'default' })
    assert.equal(secondMigration.alreadyMigrated, true)
    migStorage.close()

    // 3. Write / Read / Delete (D_closure) across multilingual inputs + pre-delete backup
    const liveCtx = new Context()
    await liveCtx.plugin(OrsusMemoryEnginePlugin, {
      storageMode: 'embedded',
      path: migratedDbPath,
      legacySqlitePath: legacyPath,
      localModelDir: modelDir,
    })
    const liveEngine = liveCtx.get('memoryEngine')
    assert.ok(liveEngine)
    const now = new Date()
    const survivorFactId = await liveCtx.memory.remember({
      resident,
      statement: 'Release target matrix covers macOS, Linux, and Windows (x64 & arm64) with node:sqlite.',
      entities: ['Orsus', 'node:sqlite'],
      entity: 'Orsus',
      predicate: 'release-matrix',
      validFrom: now,
      trust: 'verified',
      source: { session: 'ses-smoke-1', seq: 1 },
    })
    const deleteFactId = await liveCtx.memory.remember({
      resident,
      statement: 'Ephemeral token smoke-secret-94821 should be completely purged by D_closure.',
      entities: ['smoke-secret-94821'],
      entity: 'smoke-secret',
      predicate: 'temporary',
      validFrom: now,
      trust: 'internal',
      source: { session: 'ses-smoke-1', seq: 2 },
    })
    const zhFactId = await liveCtx.memory.remember({
      resident,
      statement: '日本語と中文の混在テスト：ローカル内嵌索引支持离线检索。',
      entities: ['内嵌索引'],
      validFrom: now,
      trust: 'internal',
      source: { session: 'ses-smoke-1', seq: 3 },
    })
    assert.ok(survivorFactId && deleteFactId && zhFactId)

    const beforeDelete = await liveCtx.memory.listCurrent(resident, { limit: 20 })
    assert.ok(beforeDelete.items.some(f => f.id === survivorFactId), 'survivor fact must be readable')
    assert.ok(beforeDelete.items.some(f => f.id === deleteFactId), 'delete target must be readable before forget')
    assert.ok(beforeDelete.items.some(f => f.id === zhFactId), 'multilingual fact must be readable')

    // Take backup BEFORE deleting deleteFactId so restoreWithTombstoneReplay proves non-resurrection.
    const backupFile = join(root, 'backup-before-delete.sqlite')
    const snapshotDb = createEmbeddedMemoryStorage({ dbPath: migratedDbPath })
    snapshotDb.backupToFile(backupFile)
    snapshotDb.close()
    assert.ok(existsSync(backupFile), 'backupToFile must produce SQLite backup')

    const receipt = await liveEngine.forgetWithClosure(resident, {
      factIds: [String(deleteFactId)],
      reason: 'release smoke deletion verification',
    })
    assert.ok(receipt.purgedFactsCount >= 1, 'forgetWithClosure must purge the deleted fact')

    const afterDelete = await liveCtx.memory.listCurrent(resident, { limit: 20 })
    assert.equal(afterDelete.items.some(f => f.id === deleteFactId), false, 'deleted fact must vanish immediately')
    assert.equal(afterDelete.items.some(f => f.id === survivorFactId), true, 'survivor fact must remain')
    await liveCtx.fiber.dispose()

    // 4. Restart persistence + tombstone-safe restore verification
    const restartCtx = new Context()
    await restartCtx.plugin(OrsusMemoryEnginePlugin, {
      storageMode: 'embedded',
      path: migratedDbPath,
      legacySqlitePath: legacyPath,
      localModelDir: modelDir,
    })
    const afterRestart = await restartCtx.memory.listCurrent(resident, { limit: 20 })
    assert.equal(afterRestart.items.some(f => f.id === survivorFactId), true, 'survivor fact must persist across restart')
    assert.equal(afterRestart.items.some(f => f.id === zhFactId), true, 'multilingual fact must persist across restart')
    assert.equal(afterRestart.items.some(f => f.id === deleteFactId), false, 'deleted fact must not return after restart')
    const query = { resident, text: 'node:sqlite', limit: 10, kinds: ['fact'] }
    const options = { tokenBudget: 1024 }
    await assert.rejects(
      restartCtx.memory.compile(query, options),
      { code: 'LLM_NOT_CONFIGURED' },
      'memory recall requires a configured Orsus model route',
    )
    restartCtx.provide('agentDefaultModel', {
      currentSelection: () => ({ provider: 'smoke', model: 'resolver' }),
    })
    restartCtx.provide('llm', {
      async prepareCall() {
        assert.fail('memory recall must not invoke a generative model')
      },
    })
    const recalled = await restartCtx.memory.compile(query, options)
    assert.ok(recalled.facts.some(item => item.id === survivorFactId), 'recall must find the persisted fact')
    assert.ok(recalled.renderedContext?.includes('node:sqlite'), 'Compose must include the current fact')
    assert.equal(recalled.facts.some(item => item.id === deleteFactId), false, 'recall must omit the deleted fact')
    assert.ok(recalled.tokens <= options.tokenBudget, 'Compose must honor the requested token budget')

    const original = 'The micrometer measured a thickness of 2.14 mm for the brass shim. 📏'
    const digest = createHash('sha256').update(original).digest('hex')
    await restartCtx.memory.adoptWorkSessionSources(resident, 'ses-smoke-source', [{
      seq: 1, speaker: 'Ari', role: 'user', at: new Date(), text: original,
    }], false)
    const sources = await restartCtx.memory.compile({ resident, text: 'micrometer brass shim', limit: 10 }, options)
    const excerpt = sources.sourceEvidence?.find(item => item.sourceContentHash === digest)
    assert.ok(excerpt, 'Tier 0 must recall the original source with its digest')
    assert.equal(excerpt.ref.length > 0, true)
    assert.equal(excerpt.text, original)
    assert.equal(excerpt.start, 0)
    assert.equal(excerpt.end, Array.from(original).length)
    assert.equal(Array.from(sources.renderedContext).slice(excerpt.renderedStart, excerpt.renderedEnd).join(''), original)
    assert.ok(sources.readerReceipt?.presentedIds.includes(excerpt.memoryVersionId))
    assert.ok(sources.tokens <= options.tokenBudget, 'The source view must honor the requested token budget')
    await restartCtx.fiber.dispose()

    // Tombstone-safe restore replay against pre-delete backup
    const restoredPath = join(root, 'restored', 'agent-memory.sqlite')
    const liveForTombstones = createEmbeddedMemoryStorage({ dbPath: migratedDbPath })
    const tombstones = await liveForTombstones.exportTombstones('default')
    liveForTombstones.close()
    assert.ok(tombstones.length >= 1, 'durable tombstones must exist after deletion')
    const restoreReport = await EmbeddedMemoryStorage.restoreWithTombstoneReplay({
      backupPath: backupFile,
      targetPath: restoredPath,
      tombstones,
    })
    assert.equal(restoreReport.readBarrierLifted, true, 'read barrier must lift cleanly after restore')
    assert.ok(restoreReport.factsPurged >= 1, 'tombstoned facts must be purged on restore')
    const restoredVerify = createEmbeddedMemoryStorage({ dbPath: restoredPath })
    const restoredFacts = await restoredVerify.listFacts({
      tenant_id: 'default',
      namespaces: [`agent_private:${resident}`],
      include_superseded: true,
      limit: 50,
    })
    restoredVerify.close()
    assert.equal(
      restoredFacts.some(f => f.fact_id === String(deleteFactId)),
      false,
      'restored backup must never resurrect tombstoned facts',
    )
    assert.equal(
      restoredFacts.some(f => f.fact_id === String(survivorFactId)),
      true,
      'restored backup must preserve surviving facts',
    )

    console.log(JSON.stringify({
      ok: true,
      platform: process.platform,
      arch: process.arch,
      node: process.version,
      coldStart: true,
      legacyMigrationFacts: firstMigration.factsMigrated,
      idempotentReRun: secondMigration.alreadyMigrated,
      purgedFactsCount: receipt.purgedFactsCount,
      restoredFactsPurged: restoreReport.factsPurged,
      readBarrierLifted: restoreReport.readBarrierLifted,
      durationMs: Date.now() - started,
    }))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

await main()
