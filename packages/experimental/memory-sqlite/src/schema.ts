/**
 * SQLite schema, forward-only migrations, and the open sequence of the memory file. Tables hold valid-time facts with
 * their recording time, entities, episodes, and FTS5 indexes; rows are never deleted.
 * @module @moonweaveai/orsus-experimental-memory-sqlite/src/schema
 */

import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { MemorySqliteError } from './errors.ts'

/**
 * Schema version this build writes. It only increases: a new release appends one {@link Migration} to
 * {@link MIGRATIONS} and raises this constant by one. A file with a larger stored version is refused, never opened.
 */
export const MEMORY_SQLITE_SCHEMA_VERSION = 8

/** Supported SQLite journal modes; `wal` is the default and the others serve filesystems without shared memory. */
export type JournalMode = 'wal' | 'delete' | 'truncate' | 'persist'

/** One forward step of the schema. */
export interface Migration {
  /** The version the file has after this step; steps are numbered 1, 2, 3, and so on without gaps. */
  readonly version: number
  /**
   * Apply the step. It runs inside the migration transaction together with the version stamp, so a throw leaves the
   * file at its previous version.
   * @param db - the open connection.
   */
  up(db: DatabaseSync): void
}

/** Every schema step in order; index `n - 1` takes a file from version `n - 1` to `n`. */
export const MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    up(db) {
      db.exec(`
        CREATE TABLE meta (
          singleton      INTEGER PRIMARY KEY CHECK (singleton = 1),
          schema_version INTEGER NOT NULL
        ) STRICT;
        INSERT INTO meta (singleton, schema_version) VALUES (1, 0);
        CREATE TABLE schema_migrations (
          version    INTEGER PRIMARY KEY,
          applied_at INTEGER NOT NULL
        ) STRICT;
        CREATE TABLE facts (
          id             TEXT PRIMARY KEY,
          resident       TEXT NOT NULL,
          statement      TEXT NOT NULL,
          valid_from     INTEGER NOT NULL,
          invalid_at     INTEGER,
          source_session TEXT NOT NULL,
          source_seq     INTEGER NOT NULL,
          trust          TEXT NOT NULL CHECK (trust IN ('verified', 'internal', 'untrusted')),
          created_at     INTEGER NOT NULL,
          invalidated_by TEXT,
          invalid_reason TEXT,
          recall_weight  REAL NOT NULL DEFAULT 1.0,
          last_used_at   INTEGER,
          CHECK ((invalid_at IS NULL) = (invalidated_by IS NULL)),
          CHECK (invalid_at IS NULL OR invalid_at >= valid_from)
        ) STRICT;
        CREATE INDEX facts_by_resident ON facts (resident, valid_from DESC, id);
        CREATE TABLE fact_entities (
          fact_id    TEXT NOT NULL REFERENCES facts (id),
          position   INTEGER NOT NULL,
          entity     TEXT NOT NULL,
          entity_key TEXT NOT NULL,
          PRIMARY KEY (fact_id, position)
        ) STRICT;
        CREATE INDEX fact_entities_by_key ON fact_entities (entity_key, fact_id);
        CREATE TABLE entities (
          resident TEXT NOT NULL,
          name     TEXT NOT NULL,
          aliases  TEXT NOT NULL DEFAULT '[]',
          PRIMARY KEY (resident, name)
        ) STRICT;
        CREATE TABLE episodes (
          id          TEXT PRIMARY KEY,
          resident    TEXT NOT NULL,
          session     TEXT NOT NULL,
          from_seq    INTEGER NOT NULL,
          to_seq      INTEGER NOT NULL,
          summary     TEXT NOT NULL,
          created_at  INTEGER NOT NULL,
          commitments TEXT NOT NULL DEFAULT '[]'
        ) STRICT;
        CREATE INDEX episodes_by_session ON episodes (resident, session, from_seq);
        CREATE VIRTUAL TABLE facts_fts USING fts5 (statement, fact_id UNINDEXED, tokenize = 'trigram');
        CREATE VIRTUAL TABLE episodes_fts USING fts5 (summary, episode_id UNINDEXED, tokenize = 'trigram');
      `)
    },
  },
  {
    version: 2,
    up(db) {
      db.exec(`
        CREATE TABLE extraction_receipts (
          id          TEXT PRIMARY KEY,
          input_hash  TEXT NOT NULL,
          fact_ids    TEXT NOT NULL
        ) STRICT;
      `)
    },
  },
  {
    version: 3,
    up(db) {
      db.exec('ALTER TABLE facts ADD COLUMN entity TEXT; ALTER TABLE facts ADD COLUMN predicate TEXT;')
    },
  },
  {
    version: 4,
    up(db) {
      db.exec(`
        ALTER TABLE facts ADD COLUMN conflict_key TEXT;
        ALTER TABLE facts ADD COLUMN invalidation_recorded_at INTEGER;
        ALTER TABLE facts ADD COLUMN last_decayed_at INTEGER;
        CREATE INDEX facts_by_conflict_key ON facts (resident, conflict_key) WHERE conflict_key IS NOT NULL;
        ALTER TABLE episodes ADD COLUMN trust TEXT NOT NULL DEFAULT 'internal' CHECK (trust IN ('verified', 'internal', 'untrusted'));
        CREATE TABLE notes_snapshots (
          id           TEXT PRIMARY KEY,
          resident     TEXT NOT NULL,
          content      TEXT NOT NULL,
          content_hash TEXT NOT NULL,
          taken_at     INTEGER NOT NULL,
          trust        TEXT NOT NULL CHECK (trust IN ('verified', 'internal', 'untrusted')),
          created_at   INTEGER NOT NULL
        ) STRICT;
        CREATE INDEX notes_snapshots_by_resident ON notes_snapshots (resident, taken_at DESC, created_at DESC, id);
        CREATE TABLE procedures (
          id              TEXT PRIMARY KEY,
          resident        TEXT NOT NULL,
          name            TEXT NOT NULL,
          skill           TEXT NOT NULL,
          description     TEXT NOT NULL,
          source_session  TEXT NOT NULL,
          source_seq      INTEGER NOT NULL,
          trust           TEXT NOT NULL CHECK (trust IN ('verified', 'internal', 'untrusted')),
          successes       INTEGER NOT NULL DEFAULT 0,
          failures        INTEGER NOT NULL DEFAULT 0,
          last_outcome_at INTEGER,
          created_at      INTEGER NOT NULL,
          UNIQUE (resident, name)
        ) STRICT;
        CREATE TABLE maintenance_cursor (
          resident   TEXT PRIMARY KEY,
          window_end INTEGER NOT NULL
        ) STRICT;
      `)
      // Episodes stored before this step were summarized from transcripts that included tool results, and the step
      // that stored them recorded no trust, so none of them may be treated as more than untrusted.
      db.exec("UPDATE episodes SET trust = 'untrusted'")
      // The recording time of an earlier invalidation is unknown; the later of the fact's recording and the
      // invalidation instant never claims knowledge earlier than it can have existed.
      db.exec('UPDATE facts SET invalidation_recorded_at = MAX(created_at, invalid_at) WHERE invalid_at IS NOT NULL')
      // Facts written before this step carry entity and predicate but no grouping key. The normalization is a frozen
      // copy of the one this version wrote: NFC, collapsed whitespace, trimmed, lower case, as a JSON pair.
      const keyed = db.prepare('SELECT id, entity, predicate FROM facts WHERE entity IS NOT NULL AND predicate IS NOT NULL').all()
      const update = db.prepare('UPDATE facts SET conflict_key = ? WHERE id = ?')
      const part = (name: string): string => name.normalize('NFC').replace(/\s+/gu, ' ').trim().toLowerCase()
      for (const row of keyed) update.run(JSON.stringify([part(String(row['entity'])), part(String(row['predicate']))]), String(row['id']))
    },
  },
  {
    version: 5,
    up(db) {
      db.exec(`
        ALTER TABLE facts ADD COLUMN scope_layer TEXT NOT NULL DEFAULT 'agent'
          CHECK (scope_layer IN ('session', 'agent', 'project', 'space', 'global'));
        ALTER TABLE facts ADD COLUMN scope_id TEXT NOT NULL DEFAULT '';
        ALTER TABLE facts ADD COLUMN kind TEXT NOT NULL DEFAULT 'fact'
          CHECK (kind IN ('fact', 'episode', 'procedure', 'preference'));
        ALTER TABLE facts ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE facts ADD COLUMN access_count INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE facts ADD COLUMN archived_at INTEGER;
        UPDATE facts SET scope_id = resident WHERE scope_id = '';
        CREATE INDEX facts_by_scope ON facts (scope_layer, scope_id, valid_from DESC, id);

        ALTER TABLE episodes ADD COLUMN scope_layer TEXT NOT NULL DEFAULT 'agent'
          CHECK (scope_layer IN ('session', 'agent', 'project', 'space', 'global'));
        ALTER TABLE episodes ADD COLUMN scope_id TEXT NOT NULL DEFAULT '';
        UPDATE episodes SET scope_id = resident WHERE scope_id = '';
        CREATE INDEX episodes_by_scope ON episodes (scope_layer, scope_id, created_at DESC);

        ALTER TABLE procedures ADD COLUMN scope_layer TEXT NOT NULL DEFAULT 'agent'
          CHECK (scope_layer IN ('session', 'agent', 'project', 'space', 'global'));
        ALTER TABLE procedures ADD COLUMN scope_id TEXT NOT NULL DEFAULT '';
        UPDATE procedures SET scope_id = resident WHERE scope_id = '';
        CREATE INDEX procedures_by_scope ON procedures (scope_layer, scope_id, created_at DESC);

        CREATE TABLE memory_edges (
          id                    TEXT PRIMARY KEY,
          scope_layer           TEXT NOT NULL CHECK (scope_layer IN ('session', 'agent', 'project', 'space', 'global')),
          scope_id              TEXT NOT NULL,
          resident              TEXT NOT NULL,
          source_entity         TEXT NOT NULL,
          source_entity_key     TEXT NOT NULL,
          relation              TEXT NOT NULL,
          relation_key          TEXT NOT NULL,
          target_entity         TEXT NOT NULL,
          target_entity_key     TEXT NOT NULL,
          fact_id               TEXT REFERENCES facts (id),
          weight                REAL NOT NULL DEFAULT 1.0,
          valid_from            INTEGER NOT NULL,
          valid_to              INTEGER,
          recorded_at           INTEGER NOT NULL,
          invalidated_at        INTEGER,
          superseded_by_edge_id TEXT REFERENCES memory_edges (id)
        ) STRICT;
        CREATE INDEX memory_edges_by_scope ON memory_edges (scope_layer, scope_id, valid_from DESC);
        CREATE INDEX memory_edges_by_source ON memory_edges (source_entity_key, relation_key);
        CREATE INDEX memory_edges_by_target ON memory_edges (target_entity_key, relation_key);
        CREATE INDEX memory_edges_by_fact ON memory_edges (fact_id) WHERE fact_id IS NOT NULL;

        CREATE TABLE consolidation_runs (
          id                  TEXT PRIMARY KEY,
          scope_key           TEXT NOT NULL,
          resident            TEXT NOT NULL,
          started_at          INTEGER NOT NULL,
          finished_at         INTEGER NOT NULL,
          promoted_count      INTEGER NOT NULL DEFAULT 0,
          merged_count        INTEGER NOT NULL DEFAULT 0,
          invalidated_count   INTEGER NOT NULL DEFAULT 0,
          contradictions_json TEXT NOT NULL DEFAULT '[]',
          summary             TEXT NOT NULL DEFAULT ''
        ) STRICT;
        CREATE INDEX consolidation_runs_by_resident ON consolidation_runs (resident, finished_at DESC);
        CREATE INDEX consolidation_runs_by_scope ON consolidation_runs (scope_key, finished_at DESC);
      `)
    },
  },
  {
    version: 6,
    up(db) {
      const factCols = db.prepare('PRAGMA table_info(facts)').all()
      if (!factCols.some(col => col['name'] === 'paused_at')) {
        db.exec('ALTER TABLE facts ADD COLUMN paused_at TEXT;')
      }
      db.exec(`
        CREATE TABLE IF NOT EXISTS memory_lifecycle_events (
          id                 TEXT PRIMARY KEY,
          space_id           TEXT,
          scope_layer        TEXT,
          scope_id           TEXT,
          fact_id            TEXT,
          operation          TEXT NOT NULL,
          client_id          TEXT NOT NULL,
          previous_statement TEXT,
          new_statement      TEXT,
          reason             TEXT,
          recorded_at        TEXT NOT NULL
        ) STRICT;
        CREATE INDEX IF NOT EXISTS memory_lifecycle_events_by_scope
          ON memory_lifecycle_events (scope_layer, scope_id, recorded_at DESC);
        CREATE INDEX IF NOT EXISTS memory_lifecycle_events_by_client
          ON memory_lifecycle_events (client_id, recorded_at DESC);
        CREATE INDEX IF NOT EXISTS memory_lifecycle_events_by_recorded
          ON memory_lifecycle_events (recorded_at DESC);

        CREATE TABLE IF NOT EXISTS memory_governance_proposals (
          id                  TEXT PRIMARY KEY,
          space_id            TEXT,
          scope_layer         TEXT,
          scope_id            TEXT,
          kind                TEXT NOT NULL,
          target_fact_id      TEXT,
          candidate_statement TEXT,
          entity              TEXT,
          predicate           TEXT,
          reason              TEXT,
          status              TEXT NOT NULL DEFAULT 'pending',
          created_at          TEXT NOT NULL,
          resolved_at         TEXT
        ) STRICT;
        CREATE INDEX IF NOT EXISTS memory_governance_proposals_by_status
          ON memory_governance_proposals (status, created_at DESC);
        CREATE INDEX IF NOT EXISTS memory_governance_proposals_by_scope
          ON memory_governance_proposals (scope_layer, scope_id, status);
      `)
    },
  },
  {
    version: 7,
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS memory_ingestion_watermarks (
          source_kind TEXT NOT NULL,
          source_id   TEXT NOT NULL,
          revision    TEXT NOT NULL,
          ingested_at TEXT NOT NULL,
          PRIMARY KEY (source_kind, source_id)
        ) STRICT;
        CREATE INDEX IF NOT EXISTS memory_ingestion_watermarks_by_kind
          ON memory_ingestion_watermarks (source_kind, ingested_at DESC);

        CREATE TABLE IF NOT EXISTS entity_summaries (
          scope_id      TEXT NOT NULL,
          entity_name   TEXT NOT NULL,
          entity_type   TEXT NOT NULL,
          summary       TEXT NOT NULL,
          mention_count INTEGER NOT NULL DEFAULT 1,
          updated_at    TEXT NOT NULL,
          PRIMARY KEY (scope_id, entity_name)
        ) STRICT;
        CREATE INDEX IF NOT EXISTS entity_summaries_by_scope
          ON entity_summaries (scope_id, mention_count DESC, updated_at DESC);
      `)
    },
  },
  {
    version: 8,
    up(db) {
      const factCols = db.prepare('PRAGMA table_info(facts)').all()
      if (!factCols.some(col => col['name'] === 'supersedes_fact_id')) {
        db.exec('ALTER TABLE facts ADD COLUMN supersedes_fact_id TEXT;')
      }
      if (!factCols.some(col => col['name'] === 'tags_json')) {
        db.exec("ALTER TABLE facts ADD COLUMN tags_json TEXT NOT NULL DEFAULT '[]';")
      }
      if (!factCols.some(col => col['name'] === 'metadata_json')) {
        db.exec("ALTER TABLE facts ADD COLUMN metadata_json TEXT NOT NULL DEFAULT '{}';")
      }
      const edgeCols = db.prepare('PRAGMA table_info(memory_edges)').all()
      if (!edgeCols.some(col => col['name'] === 'invalidation_recorded_at')) {
        db.exec('ALTER TABLE memory_edges ADD COLUMN invalidation_recorded_at INTEGER;')
      }
      if (!edgeCols.some(col => col['name'] === 'multi_valued')) {
        db.exec('ALTER TABLE memory_edges ADD COLUMN multi_valued INTEGER NOT NULL DEFAULT 0;')
      }
      db.exec(`
        CREATE INDEX IF NOT EXISTS facts_by_supersedes
          ON facts (supersedes_fact_id) WHERE supersedes_fact_id IS NOT NULL;
        UPDATE memory_edges
          SET invalidation_recorded_at = MAX(recorded_at, invalidated_at)
          WHERE invalidated_at IS NOT NULL AND invalidation_recorded_at IS NULL;

        CREATE TABLE IF NOT EXISTS entity_aliases (
          scope_id       TEXT NOT NULL,
          alias_key      TEXT NOT NULL,
          alias_name     TEXT NOT NULL,
          canonical_name TEXT NOT NULL,
          canonical_key  TEXT NOT NULL,
          created_at     TEXT NOT NULL,
          PRIMARY KEY (scope_id, alias_key)
        ) STRICT;
        CREATE INDEX IF NOT EXISTS entity_aliases_by_canonical
          ON entity_aliases (scope_id, canonical_key);

        CREATE TABLE IF NOT EXISTS memory_communities (
          id                   TEXT PRIMARY KEY,
          scope_key            TEXT NOT NULL,
          label                TEXT NOT NULL,
          summary              TEXT NOT NULL,
          color_index          INTEGER NOT NULL DEFAULT 0,
          member_entities_json TEXT NOT NULL DEFAULT '[]',
          fact_count           INTEGER NOT NULL DEFAULT 0,
          active_edge_count    INTEGER NOT NULL DEFAULT 0,
          updated_at           TEXT NOT NULL
        ) STRICT;
        CREATE INDEX IF NOT EXISTS memory_communities_by_scope
          ON memory_communities (scope_key, active_edge_count DESC, fact_count DESC);

        CREATE TABLE IF NOT EXISTS memory_client_acl (
          client_id           TEXT PRIMARY KEY,
          paused              INTEGER NOT NULL DEFAULT 0,
          can_read            INTEGER NOT NULL DEFAULT 1,
          can_write           INTEGER NOT NULL DEFAULT 1,
          allowed_layers_json TEXT,
          updated_at          TEXT NOT NULL
        ) STRICT;
      `)
    },
  },
]

/**
 * Run synchronous work in `BEGIN IMMEDIATE`, or a savepoint inside an existing transaction. A failure rolls
 * back only this invocation; failed rollback reports both causes because connection state is unknown.
 * @param db - connection to run on.
 * @param body - synchronous work; it must not await.
 * @returns what `body` returned, after the commit.
 */
export function runInTransaction<T>(db: Pick<DatabaseSync, 'exec' | 'isTransaction'>, body: () => T): T {
  const nested = db.isTransaction
  db.exec(nested ? 'SAVEPOINT memory_nested_transaction' : 'BEGIN IMMEDIATE')
  try {
    const result = body()
    db.exec(nested ? 'RELEASE SAVEPOINT memory_nested_transaction' : 'COMMIT')
    return result
  } catch (error: unknown) {
    if (db.isTransaction) {
      try {
        db.exec(nested ? 'ROLLBACK TO SAVEPOINT memory_nested_transaction' : 'ROLLBACK')
        if (nested) db.exec('RELEASE SAVEPOINT memory_nested_transaction')
      } catch (rollbackError: unknown) {
        throw new AggregateError([error, rollbackError], 'memory-sqlite: rollback failed after an error; the connection state is unknown')
      }
    }
    throw error
  }
}

function readVersion(db: DatabaseSync, location: string): number {
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all()
  if (tables.length === 0) return 0
  if (!tables.some(table => table['name'] === 'meta')) {
    throw new MemorySqliteError(
      `memory-sqlite: "${location}" holds tables this provider did not create; point the path at a new file`,
      'MEMORY_SQLITE_SCHEMA_UNRECOGNIZED',
      { path: location },
    )
  }
  const row = db.prepare('SELECT schema_version FROM meta WHERE singleton = 1').get()
  if (row === undefined) {
    throw new MemorySqliteError(
      `memory-sqlite: "${location}" has no schema version row; restore the file from a backup`,
      'MEMORY_SQLITE_SCHEMA_UNRECOGNIZED',
      { path: location },
    )
  }
  return Number(row['schema_version'])
}

/**
 * Bring a file to the newest version of `migrations` in one transaction, so a failure leaves the file at its previous
 * version. An empty file takes every step.
 * @param db - connection to migrate.
 * @param location - file path used in failure messages.
 * @param migrations - ordered steps numbered from 1 without gaps; defaults to {@link MIGRATIONS}.
 * @throws {MemorySqliteError} `MEMORY_SQLITE_MIGRATIONS_INVALID` for a gap or reorder, `MEMORY_SQLITE_SCHEMA_NEWER`
 * when the file's version exceeds the last step, `MEMORY_SQLITE_SCHEMA_UNRECOGNIZED` for a foreign file. The file is
 * unchanged in each case.
 */
export function migrate(db: DatabaseSync, location: string, migrations: readonly Migration[] = MIGRATIONS): void {
  migrations.forEach((migration, index) => {
    if (migration.version !== index + 1) {
      throw new MemorySqliteError(
        `memory-sqlite: migration ${index + 1} is numbered ${migration.version}; steps must run 1, 2, 3 without gaps`,
        'MEMORY_SQLITE_MIGRATIONS_INVALID',
        { path: location },
      )
    }
  })
  runInTransaction(db, () => {
    const stored = readVersion(db, location)
    if (stored > migrations.length) {
      throw new MemorySqliteError(
        `memory-sqlite: "${location}" has schema version ${stored}, newer than this build (${migrations.length}); open it with the newer release`,
        'MEMORY_SQLITE_SCHEMA_NEWER',
        { path: location },
      )
    }
    for (const migration of migrations.slice(stored)) {
      migration.up(db)
      db.prepare('UPDATE meta SET schema_version = ? WHERE singleton = 1').run(migration.version)
      db.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)').run(migration.version, Date.now())
    }
  })
}

/**
 * Open the memory file, creating missing directories (`0o700`) and the file (`0o600`), and migrate it.
 * @param path - absolute file path, or `:memory:` for an in-process database.
 * @param journalMode - journal pragma; ignored by SQLite for `:memory:`.
 * @param vectors - whether to create the optional vector table.
 * @param migrations - schema steps; defaults to {@link MIGRATIONS}.
 * @returns the open, migrated connection; the caller owns closing it.
 * @throws {MemorySqliteError} as {@link migrate}; the connection is closed first.
 */
export function openMemoryDatabase(
  path: string,
  journalMode: JournalMode,
  vectors: boolean,
  migrations: readonly Migration[] = MIGRATIONS,
): DatabaseSync {
  if (path !== ':memory:') {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
    // The append flag creates a missing file owner-only and never truncates an existing one.
    writeFileSync(path, '', { flag: 'a', mode: 0o600 })
  }
  const db = new DatabaseSync(path)
  try {
    db.exec('PRAGMA foreign_keys = ON')
    // journalMode is a closed union, not caller text, so interpolating it is safe for a non-bindable PRAGMA.
    db.exec(`PRAGMA journal_mode = ${journalMode.toUpperCase()}`)
    migrate(db, path, migrations)
    if (vectors) ensureVectorTable(db)
    return db
  } catch (error: unknown) {
    db.close()
    throw error
  }
}

/**
 * Create the optional vector table. It exists only while `embedding` is configured; vectors are unit-normalized
 * little-endian float32 blobs keyed by fact and model route.
 * @param db - open connection.
 */
export function ensureVectorTable(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS fact_vectors (
      fact_id    TEXT NOT NULL REFERENCES facts (id),
      model      TEXT NOT NULL,
      dimensions INTEGER NOT NULL,
      embedding  BLOB NOT NULL,
      PRIMARY KEY (fact_id, model)
    ) STRICT
  `)
}
