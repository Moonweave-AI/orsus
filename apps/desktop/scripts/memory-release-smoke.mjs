/**
 * Cross-platform Release smoke for the Orsus zero-Docker embedded memory engine (`pipeline.v9` on `node:sqlite`).
 * Runs on macOS, Linux, and Windows (x64 & arm64) with zero Docker, zero Python, and zero API keys.
 *
 * Verifies 5 release invariants in an isolated temporary directory:
 * 1. Desktop runtime package-set exclusion: confirms `@moonweaveai/orsus-experimental-memory-sqlite` is absent
 *    from the Desktop production package closure (and from an inspected `--desktop-dir`, when provided) while
 *    all required `orsusMem` packages are present.
 * 2. Cold start: boots `OrsusMemoryEnginePlugin` (`pipeline.v9`) in embedded mode and checks `getEngineStatus()`,
 *    `runDoctor()`, and all 5 Mental Model kinds.
 * 3. Legacy migration: seeds a v8 `memory.sqlite`, verifies backup-first `.bak.*` creation, multilingual migration,
 *    `listFacts()` readability, and idempotency on repeat boot without loading `memory-sqlite`.
 * 4. Write / Read / Delete (`D_closure`): writes multilingual facts (`en`, `zh`, `ja`, code), reads back via
 *    `listFacts()` and `listCurrent()`, deletes via `forgetWithClosure()`, and confirms zero deleted leaks.
 * 5. Restart persistence, `pipeline.v9` query-time resolution (`resolve_query_time.v9` / `assess_evidence_gap.v9`),
 *    `searchWithEvidenceGaps()`, lossless L0 source evidence, and tombstone-safe backup restore.
 *
 * Usage:
 *   node apps/desktop/scripts/memory-release-smoke.mjs [--desktop-dir <prepared-desktop-dir>] [--check-closure-only]
 */

import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'

const REPO_ROOT = resolve(fileURLToPath(new URL('../../..', import.meta.url)))
const SCRIPT_PATH = resolve(fileURLToPath(import.meta.url))

/** Legacy SQLite provider retired from the shipped Desktop runtime closure. */
export const EXCLUDED_LEGACY_MEMORY_PACKAGE = '@moonweaveai/orsus-experimental-memory-sqlite'

/** Required `orsusMem` packages that must remain reachable in the Desktop production closure. */
export const REQUIRED_DESKTOP_MEMORY_PACKAGES = [
  '@moonweaveai/orsus-experimental-memory',
  '@moonweaveai/orsus-experimental-memory-embedded',
  '@moonweaveai/orsus-experimental-memory-math',
  '@moonweaveai/orsus-experimental-memory-models',
  '@moonweaveai/orsus-experimental-memory-pg',
  '@moonweaveai/orsus-experimental-memory-pipeline',
  '@moonweaveai/orsus-experimental-tool-memory',
  '@moonweaveai/orsus-experimental-client-ui-knowledge',
  '@moonweaveai/orsus-experimental-org-system-profile',
]

const DESKTOP_CLOSURE_ROOTS = [
  '@moonweaveai/orsus',
  '@moonweaveai/orsus-desktop-host',
]

function discoverWorkspaceManifests(repoRoot) {
  const manifests = new Map()
  const addManifest = (manifestPath) => {
    if (!existsSync(manifestPath)) return
    const parsed = JSON.parse(readFileSync(manifestPath, 'utf8'))
    if (typeof parsed.name === 'string' && parsed.name.length > 0) {
      manifests.set(parsed.name, { path: manifestPath, manifest: parsed })
    }
  }
  for (const top of ['apps', 'vendor']) {
    const dir = join(repoRoot, top)
    if (!existsSync(dir)) continue
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) addManifest(join(dir, entry.name, 'package.json'))
    }
  }
  const packagesDir = join(repoRoot, 'packages')
  if (existsSync(packagesDir)) {
    for (const group of readdirSync(packagesDir, { withFileTypes: true })) {
      if (!group.isDirectory()) continue
      const groupDir = join(packagesDir, group.name)
      for (const pkg of readdirSync(groupDir, { withFileTypes: true })) {
        if (pkg.isDirectory()) addManifest(join(groupDir, pkg.name, 'package.json'))
      }
    }
  }
  addManifest(join(repoRoot, 'native', 'system', 'package.json'))
  const nativePackagesDir = join(repoRoot, 'native', 'system', 'packages')
  if (existsSync(nativePackagesDir)) {
    for (const entry of readdirSync(nativePackagesDir, { withFileTypes: true })) {
      if (entry.isDirectory()) addManifest(join(nativePackagesDir, entry.name, 'package.json'))
    }
  }
  return manifests
}

/**
 * Walk the Desktop production workspace closure rooted at `@moonweaveai/orsus` and
 * `@moonweaveai/orsus-desktop-host` and verify that the legacy `memory-sqlite` package is excluded
 * while all `orsusMem` packages remain present.
 * @param {string} [repoRoot] - Repository root containing `apps/`, `packages/`, and `vendor/`.
 * @returns {{ closureSize: number, requiredVerified: number, legacyExcluded: boolean }}
 */
export function verifyWorkspaceDesktopMemoryClosure(repoRoot = REPO_ROOT) {
  const manifests = discoverWorkspaceManifests(repoRoot)
  const visited = new Set()
  const queue = []
  for (const rootPkg of DESKTOP_CLOSURE_ROOTS) {
    assert.ok(manifests.has(rootPkg), `Desktop closure root ${rootPkg} must exist in workspace`)
    queue.push(rootPkg)
  }
  while (queue.length > 0) {
    const name = queue.shift()
    if (visited.has(name)) continue
    visited.add(name)
    const entry = manifests.get(name)
    if (!entry) continue
    for (const section of ['dependencies', 'peerDependencies', 'optionalDependencies']) {
      const deps = entry.manifest[section]
      if (!deps || typeof deps !== 'object') continue
      for (const dep of Object.keys(deps)) {
        if (manifests.has(dep) && !visited.has(dep)) queue.push(dep)
      }
    }
  }
  assert.equal(
    visited.has(EXCLUDED_LEGACY_MEMORY_PACKAGE),
    false,
    `Desktop production closure must exclude ${EXCLUDED_LEGACY_MEMORY_PACKAGE}`,
  )
  for (const required of REQUIRED_DESKTOP_MEMORY_PACKAGES) {
    assert.ok(visited.has(required), `Desktop production closure must include ${required}`)
  }
  return {
    closureSize: visited.size,
    requiredVerified: REQUIRED_DESKTOP_MEMORY_PACKAGES.length,
    legacyExcluded: true,
  }
}

/**
 * Inspect a prepared Desktop package-set or runtime directory and verify that
 * `@moonweaveai/orsus-experimental-memory-sqlite` is absent from descriptors, tarballs, and `node_modules`.
 * @param {string} desktopDir - Prepared Desktop package-set or runtime directory.
 * @returns {{ inspected: string, checks: string[] }}
 */
export function verifyPreparedDesktopDirExcludesLegacyMemory(desktopDir) {
  const targetDir = resolve(desktopDir)
  assert.ok(existsSync(targetDir), `Desktop directory does not exist: ${targetDir}`)
  const checks = []

  const packageSetPath = join(targetDir, 'desktop-packages.json')
  if (existsSync(packageSetPath)) {
    const descriptor = JSON.parse(readFileSync(packageSetPath, 'utf8'))
    assert.ok(Array.isArray(descriptor.packages), 'desktop-packages.json must declare a packages array')
    const legacyEntry = descriptor.packages.find(entry => entry?.name === EXCLUDED_LEGACY_MEMORY_PACKAGE)
    assert.equal(legacyEntry, undefined, `${packageSetPath} must exclude ${EXCLUDED_LEGACY_MEMORY_PACKAGE}`)
    checks.push('desktop-packages.json')
  }

  const tarballsDir = join(targetDir, 'desktop-packages')
  if (existsSync(tarballsDir)) {
    const legacyTarballs = readdirSync(tarballsDir).filter(file => file.includes('memory-sqlite'))
    assert.deepEqual(legacyTarballs, [], `${tarballsDir} must contain no memory-sqlite tarballs`)
    checks.push('desktop-packages/')
  }

  const runtimeDescriptorPath = join(targetDir, 'desktop-runtime.json')
  if (existsSync(runtimeDescriptorPath)) {
    const runtime = JSON.parse(readFileSync(runtimeDescriptorPath, 'utf8'))
    assert.ok(Array.isArray(runtime.sharedPackages), 'desktop-runtime.json must declare a sharedPackages array')
    const legacyShared = runtime.sharedPackages.find(entry => entry?.name === EXCLUDED_LEGACY_MEMORY_PACKAGE)
    assert.equal(legacyShared, undefined, `${runtimeDescriptorPath} must exclude ${EXCLUDED_LEGACY_MEMORY_PACKAGE}`)
    if (Array.isArray(runtime.files)) {
      const legacyFile = runtime.files.find(entry => typeof entry?.path === 'string' && entry.path.includes('orsus-experimental-memory-sqlite'))
      assert.equal(legacyFile, undefined, `${runtimeDescriptorPath} file inventory must exclude ${EXCLUDED_LEGACY_MEMORY_PACKAGE}`)
    }
    checks.push('desktop-runtime.json')
  }

  const nodeModulesDir = join(targetDir, 'node_modules')
  if (existsSync(nodeModulesDir)) {
    const legacyModulePath = join(nodeModulesDir, ...EXCLUDED_LEGACY_MEMORY_PACKAGE.split('/'))
    assert.equal(existsSync(legacyModulePath), false, `${nodeModulesDir} must not contain ${EXCLUDED_LEGACY_MEMORY_PACKAGE}`)
    checks.push('node_modules/')
  }

  assert.ok(
    checks.length > 0,
    `Desktop directory ${targetDir} must contain desktop-packages.json, desktop-runtime.json, or node_modules/`,
  )
  return { inspected: targetDir, checks }
}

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

/**
 * Create a deterministic keyless `ctx.llm` stub for `pipeline.v9` recall structured tasks
 * (`resolve_query_time.v9` and `assess_evidence_gap.v9`) that makes zero network/API calls.
 * @param {string[]} invokedTasks - Collector recording every structured task invoked during recall.
 */
function createKeylessV9RecallLlmStub(invokedTasks) {
  return {
    listProviders: () => [{ id: 'smoke', name: 'Smoke Keyless Resolver' }],
    listModels: () => [{ id: 'resolver', name: 'Pipeline V9 Smoke Resolver', provider: 'smoke' }],
    async prepareCall(input) {
      return {
        config: { provider: input.provider, model: input.model },
        async *stream(request) {
          const text = request?.messages?.[0]?.content?.[0]?.text ?? ''
          const [section, body] = text.split('\n', 2)
          assert.ok(section && body, 'pipeline.v9 recall request must include a framed JSON payload')
          const payload = JSON.parse(body)
          assert.equal(typeof payload, 'object')

          let response
          if (section.includes('resolve_query_time')) {
            invokedTasks.push('resolve_query_time')
            response = { mode: 'longitudinal', start_utc: null, end_utc: null }
          } else if (section.includes('assess_evidence_gap')) {
            invokedTasks.push('assess_evidence_gap')
            response = { sufficient: true, gap_queries: [] }
          } else {
            assert.fail(`memory recall invoked unexpected generative task: ${section}`)
          }

          yield { type: 'text-delta', text: JSON.stringify(response) }
          yield { type: 'finish', reason: { kind: 'stop' }, usage: { inputTokens: 16, outputTokens: 12 } }
        },
      }
    },
  }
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
    db.prepare(`
      INSERT INTO facts (
        id, resident, statement, valid_from, source_session, source_seq, trust, created_at,
        scope_layer, scope_id, kind, tags_json, paused_at, metadata_json, access_count
      ) VALUES ('legacy-global', ?, 'Preferred theme 🌕', ?, 'ses-legacy-1', 3, 'untrusted', ?,
         'global', 'smoke:local', 'preference', '["theme"]', ?, '{"device":"desktop"}', 5)
    `).run(residentId, now - 10_000, now - 10_000, new Date(now - 5_000).toISOString())
  } finally {
    db.close()
  }
}

/**
 * Parse CLI arguments for the memory release smoke script.
 * @param {string[]} argv - CLI argument vector after the script path.
 * @returns {{ desktopDir: string | undefined }}
 */
export function parseSmokeArgs(argv) {
  const { values } = parseArgs({
    args: argv.filter(arg => arg !== '--'),
    options: {
      'desktop-dir': { type: 'string' },
      'check-closure-only': { type: 'boolean', default: false },
    },
    allowPositionals: false,
  })
  return {
    desktopDir: values['desktop-dir'] ?? (process.env.ORSUS_DESKTOP_RUNTIME_DIR || undefined),
    checkClosureOnly: values['check-closure-only'] === true,
  }
}

/**
 * Execute all release smoke invariants in an isolated temporary directory.
 * @param {{ desktopDir?: string, checkClosureOnly?: boolean }} [cliOptions] - Optional prepared Desktop directory and closure-only mode.
 */
export async function runMemoryReleaseSmoke(cliOptions = {}) {
  const started = Date.now()
  // 0. Desktop runtime closure exclusion check (legacy `memory-sqlite` must not ship).
  const closureCheck = verifyWorkspaceDesktopMemoryClosure(REPO_ROOT)
  const desktopDirCheck = cliOptions.desktopDir !== undefined
    ? verifyPreparedDesktopDirExcludesLegacyMemory(cliOptions.desktopDir)
    : undefined
  if (cliOptions.checkClosureOnly === true) {
    return {
      ok: true,
      platform: process.platform,
      arch: process.arch,
      node: process.version,
      desktopClosureVerified: true,
      desktopClosureSize: closureCheck.closureSize,
      legacySqliteExcluded: closureCheck.legacyExcluded,
      ...(desktopDirCheck === undefined ? {} : { inspectedDesktopDir: desktopDirCheck }),
      durationMs: Date.now() - started,
    }
  }

  const root = mkdtempSync(join(tmpdir(), 'orsus-memory-release-smoke-'))
  try {
    const { cordis, memory, embedded, pipeline } = await loadModules()
    const { Context } = cordis
    const { ResidentId } = memory
    const { EmbeddedMemoryStorage, createEmbeddedMemoryStorage, migrateLegacyMemorySqlite } = embedded
    const { DEFAULT_PIPELINE_CONFIG, OrsusMemoryEnginePlugin } = pipeline

    assert.equal(DEFAULT_PIPELINE_CONFIG.schema_version, 'memory-system.v3')
    assert.equal(DEFAULT_PIPELINE_CONFIG.pipeline_version, 'pipeline.v9')

    const resident = ResidentId('smoke-resident')
    const coldDbPath = join(root, 'cold', 'agent-memory.sqlite')
    const legacyPath = join(root, 'mig', 'memory.sqlite')
    const migratedDbPath = join(root, 'mig', 'agent-memory.sqlite')
    const modelDir = join(root, 'models')

    // 1. Cold start (pipeline.v9, zero API keys, zero Docker, zero Python)
    const coldCtx = new Context()
    try {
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
      const coldDoctor = await coldEngine.runDoctor()
      assert.equal(coldDoctor.database.ready, true)
      assert.equal(coldDoctor.indexes.ready, true)
      if (typeof coldEngine.listMentalModels === 'function') {
        const initialModels = await coldEngine.listMentalModels(resident)
        assert.ok(Array.isArray(initialModels), 'listMentalModels must return an array on cold start')
        for (const kind of ['profile', 'timeline', 'topic', 'entity', 'environment']) {
          const filtered = await coldEngine.listMentalModels(resident, { kind })
          assert.ok(Array.isArray(filtered), `listMentalModels must accept v4 kind "${kind}"`)
        }
      }
    } finally {
      await coldCtx.fiber.dispose()
    }

    // 2. Legacy v8 memory.sqlite backup-first migration + idempotency (without loading `memory-sqlite`)
    seedLegacyV8Sqlite(legacyPath, String(resident))
    const migStorage = createEmbeddedMemoryStorage({ dbPath: migratedDbPath })
    let firstMigration
    let secondMigration
    try {
      firstMigration = await migrateLegacyMemorySqlite(legacyPath, migStorage, { tenantId: 'default' })
      assert.equal(firstMigration.alreadyMigrated, false)
      assert.equal(firstMigration.factsMigrated, 3)
      assert.ok(firstMigration.backupPath && existsSync(firstMigration.backupPath), 'backup-first .bak file must exist')
      const migratedStorageFacts = await migStorage.listFacts({
        tenant_id: 'default',
        namespaces: [`agent_private:${resident}`],
        limit: 20,
      })
      assert.ok(
        migratedStorageFacts.some(f => f.statement.includes('embedded SQLite storage by default')),
        'migrated English legacy fact must be readable from embedded storage',
      )
      assert.ok(
        migratedStorageFacts.some(f => f.statement.includes('零依赖内嵌数据库')),
        'migrated Chinese legacy fact must be readable from embedded storage',
      )
      secondMigration = await migrateLegacyMemorySqlite(legacyPath, migStorage, { tenantId: 'default' })
      assert.equal(secondMigration.alreadyMigrated, true)
    } finally {
      migStorage.close()
    }

    // 3. Write / Read (`listFacts` + `listCurrent`) / Delete (`D_closure`) across multilingual inputs + pre-delete backup
    let survivorFactId
    let deleteFactId
    let zhFactId
    let receipt
    const backupFile = join(root, 'backup-before-delete.sqlite')
    const liveCtx = new Context()
    try {
      await liveCtx.plugin(OrsusMemoryEnginePlugin, {
        storageMode: 'embedded',
        path: migratedDbPath,
        legacySqlitePath: legacyPath,
        localModelDir: modelDir,
      })
      const liveEngine = liveCtx.get('memoryEngine')
      assert.ok(liveEngine)
      const globalScope = { layer: 'global', id: 'smoke:local' }
      const preferences = await liveCtx.memory.listFacts({
        resident, scopes: [globalScope], kinds: ['preference'], tags: ['theme'], pausedOnly: true, limit: 10,
      })
      assert.equal(preferences.items.length, 1, 'legacy preferences must be readable under their original global scope')
      const preference = preferences.items[0]
      assert.equal(preference.trust, 'untrusted')
      assert.deepEqual(preference.metadata, { device: 'desktop' })
      assert.equal(preference.accessCount, 5)
      assert.deepEqual(preference.source, { session: 'ses-legacy-1', seq: 3 })
      assert.equal(preference.paused, true)
      assert.equal(preference.archivedAt, undefined)
      const history = await liveEngine.getBitemporalHistory(resident, preference.id, { scope: globalScope })
      assert.equal(history.versions[0].sourceCitations[0].excerpt, preference.statement)
      await liveCtx.memory.pauseFact(resident, preference.id, false, 'orsus', [globalScope])
      await liveCtx.memory.setFactPinned(resident, 'legacy-fact-1', false)
      const now = new Date()
      survivorFactId = await liveCtx.memory.remember({
        resident,
        statement: 'Release target matrix covers macOS, Linux, and Windows (x64 & arm64) with node:sqlite.',
        entities: ['Orsus', 'node:sqlite'],
        entity: 'Orsus',
        predicate: 'release-matrix',
        validFrom: now,
        trust: 'verified',
        source: { session: 'ses-smoke-1', seq: 1 },
      })
      deleteFactId = await liveCtx.memory.remember({
        resident,
        statement: 'Ephemeral token smoke-secret-94821 should be completely purged by D_closure.',
        entities: ['smoke-secret-94821'],
        entity: 'smoke-secret',
        predicate: 'temporary',
        validFrom: now,
        trust: 'internal',
        source: { session: 'ses-smoke-1', seq: 2 },
      })
      zhFactId = await liveCtx.memory.remember({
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
      assert.ok(
        beforeDelete.items.some(f => f.statement.includes('embedded SQLite storage by default')),
        'migrated legacy fact must be readable via listCurrent()',
      )

      const listedBeforeDelete = await liveCtx.memory.listFacts({ resident, limit: 20 })
      assert.ok(listedBeforeDelete.items.some(f => f.id === survivorFactId), 'survivor fact must appear in listFacts()')
      assert.ok(listedBeforeDelete.items.some(f => f.id === deleteFactId), 'delete target must appear in listFacts() before forget')

      // Take backup BEFORE deleting deleteFactId so restoreWithTombstoneReplay proves non-resurrection.
      const snapshotDb = createEmbeddedMemoryStorage({ dbPath: migratedDbPath })
      try {
        snapshotDb.backupToFile(backupFile)
      } finally {
        snapshotDb.close()
      }
      assert.ok(existsSync(backupFile), 'backupToFile must produce SQLite backup')

      receipt = await liveEngine.forgetWithClosure(resident, {
        factIds: [String(deleteFactId)],
        reason: 'release smoke deletion verification',
      })
      assert.ok(receipt.purgedFactsCount >= 1, 'forgetWithClosure must purge the deleted fact')

      const afterDelete = await liveCtx.memory.listFacts({ resident, limit: 20 })
      assert.equal(afterDelete.items.some(f => f.id === deleteFactId), false, 'deleted fact must vanish immediately')
      assert.equal(afterDelete.items.some(f => f.id === survivorFactId), true, 'survivor fact must remain')
    } finally {
      await liveCtx.fiber.dispose()
    }

    // 4. Restart persistence + pipeline.v9 query-time resolution + searchWithEvidenceGaps + L0 source evidence
    const invokedModelTasks = []
    const restartCtx = new Context()
    try {
      await restartCtx.plugin(OrsusMemoryEnginePlugin, {
        storageMode: 'embedded',
        path: migratedDbPath,
        legacySqlitePath: legacyPath,
        localModelDir: modelDir,
      })
      const restartEngine = restartCtx.get('memoryEngine')
      assert.ok(restartEngine, 'restart must provide ctx.memoryEngine')

      const afterRestart = await restartCtx.memory.listFacts({ resident, limit: 20 })
      assert.equal(afterRestart.items.find(item => item.id === 'legacy-fact-1')?.pinned, false)
      assert.equal(afterRestart.items.some(item => item.id === 'legacy-global'), false)
      const restoredPreferences = await restartCtx.memory.listFacts({
        resident, scopes: [{ layer: 'global', id: 'smoke:local' }], includePaused: false, limit: 10,
      })
      assert.equal(restoredPreferences.items[0]?.id, 'legacy-global')
      assert.equal(restoredPreferences.items[0]?.paused, false)
      assert.equal(afterRestart.items.some(f => f.id === survivorFactId), true, 'survivor fact must persist across restart')
      assert.equal(afterRestart.items.some(f => f.id === zhFactId), true, 'multilingual fact must persist across restart')
      assert.equal(afterRestart.items.some(f => f.id === deleteFactId), false, 'deleted fact must not return after restart')
      assert.equal(
        afterRestart.items.some(f => f.statement.includes('零依赖内嵌数据库')),
        true,
        'migrated legacy fact must persist across restart',
      )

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
      restartCtx.provide('llm', createKeylessV9RecallLlmStub(invokedModelTasks))

      const recalled = await restartCtx.memory.compile(query, options)
      assert.ok(
        invokedModelTasks.includes('resolve_query_time'),
        'pipeline.v9 recall must execute resolve_query_time query-time resolution',
      )
      assert.ok(
        invokedModelTasks.includes('assess_evidence_gap'),
        'pipeline.v9 recall must execute assess_evidence_gap evidence reflection',
      )
      assert.ok(recalled.facts.some(item => item.id === survivorFactId), 'recall must find the persisted fact')
      assert.ok(recalled.renderedContext?.includes('node:sqlite'), 'Compose must include the current fact')
      assert.equal(recalled.facts.some(item => item.id === deleteFactId), false, 'recall must omit the deleted fact')
      assert.ok(recalled.tokens <= options.tokenBudget, 'Compose must honor the requested token budget')

      const gapSearch = await restartEngine.searchWithEvidenceGaps(resident, {
        query: 'node:sqlite',
        tokenBudget: 1024,
      })
      assert.ok(
        gapSearch.candidates.some(item => item.objectId === String(survivorFactId))
          || gapSearch.renderedContext.includes('node:sqlite'),
        'searchWithEvidenceGaps must surface the persisted fact',
      )
      assert.equal(
        gapSearch.candidates.some(item => item.objectId === String(deleteFactId)),
        false,
        'searchWithEvidenceGaps must omit tombstoned facts',
      )
      assert.equal(
        gapSearch.renderedContext.includes('smoke-secret-94821'),
        false,
        'searchWithEvidenceGaps renderedContext must never leak deleted content',
      )
      assert.ok(Array.isArray(gapSearch.unresolvedGaps), 'searchWithEvidenceGaps must return unresolvedGaps array')
      assert.ok(gapSearch.tokenBudgetUsed <= 1024, 'searchWithEvidenceGaps must honor tokenBudget')

      const legacyGapSearch = await restartEngine.searchWithEvidenceGaps(resident, {
        query: '零依赖内嵌数据库',
        tokenBudget: 1024,
      })
      assert.ok(
        legacyGapSearch.candidates.some(item => item.text.includes('零依赖内嵌数据库'))
          || legacyGapSearch.renderedContext.includes('零依赖内嵌数据库'),
        'searchWithEvidenceGaps must recall migrated multilingual legacy facts',
      )

      const original = 'The micrometer 📏 measured a thickness of 2.14 mm for the brass shim.'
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
    } finally {
      await restartCtx.fiber.dispose()
    }

    // 5. Tombstone-safe restore replay against pre-delete backup
    const restoredPath = join(root, 'restored', 'agent-memory.sqlite')
    const liveForTombstones = createEmbeddedMemoryStorage({ dbPath: migratedDbPath })
    let tombstones
    try {
      tombstones = await liveForTombstones.exportTombstones('default')
    } finally {
      liveForTombstones.close()
    }
    assert.ok(tombstones.length >= 1, 'durable tombstones must exist after deletion')
    const restoreReport = await EmbeddedMemoryStorage.restoreWithTombstoneReplay({
      backupPath: backupFile,
      targetPath: restoredPath,
      tombstones,
    })
    assert.equal(restoreReport.readBarrierLifted, true, 'read barrier must lift cleanly after restore')
    assert.ok(restoreReport.factsPurged >= 1, 'tombstoned facts must be purged on restore')
    const restoredVerify = createEmbeddedMemoryStorage({ dbPath: restoredPath })
    let restoredFacts
    try {
      restoredFacts = await restoredVerify.listFacts({
        tenant_id: 'default',
        namespaces: [`agent_private:${resident}`],
        include_superseded: true,
        limit: 50,
      })
    } finally {
      restoredVerify.close()
    }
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
    assert.equal(
      restoredFacts.some(f => f.statement.includes('embedded SQLite storage by default')),
      true,
      'restored backup must preserve migrated legacy facts',
    )

    return {
      ok: true,
      platform: process.platform,
      arch: process.arch,
      node: process.version,
      schemaVersion: DEFAULT_PIPELINE_CONFIG.schema_version,
      pipelineVersion: DEFAULT_PIPELINE_CONFIG.pipeline_version,
      desktopClosureVerified: true,
      desktopClosureSize: closureCheck.closureSize,
      legacySqliteExcluded: closureCheck.legacyExcluded,
      ...(desktopDirCheck === undefined ? {} : { inspectedDesktopDir: desktopDirCheck }),
      coldStart: true,
      legacyMigrationFacts: firstMigration.factsMigrated,
      idempotentReRun: secondMigration.alreadyMigrated,
      queryTimeTasks: [...new Set(invokedModelTasks)],
      searchWithEvidenceGapsOk: true,
      purgedFactsCount: receipt.purgedFactsCount,
      restoredFactsPurged: restoreReport.factsPurged,
      readBarrierLifted: restoreReport.readBarrierLifted,
      durationMs: Date.now() - started,
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === SCRIPT_PATH) {
  const summary = await runMemoryReleaseSmoke(parseSmokeArgs(process.argv.slice(2)))
  console.log(JSON.stringify(summary))
}
