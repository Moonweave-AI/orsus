/** Unified PostgreSQL + pgvector + ParadeDB BM25 memory engine facade and readiness probe. */

import { PgConnectionManager } from './connection.ts'
import { runMigrations } from './migrations/index.ts'
import type { MigrationRunSummary } from './migrations/index.ts'
import { DeletionRepository } from './repos/deletion.ts'
import { EpisodeRepository } from './repos/episodes.ts'
import { FactRepository } from './repos/facts.ts'
import { FeedbackRepository } from './repos/feedback.ts'
import { JobRepository } from './repos/jobs.ts'
import { ObservationRepository } from './repos/observations.ts'
import { PassageAndTrajectoryRepository } from './repos/passages.ts'
import { AuxiliaryRepository } from './repos/procedures.ts'
import { ProjectionRepository } from './repos/projections.ts'
import { ReadGateRepository } from './repos/read-gate.ts'
import { SearchRepository } from './repos/search.ts'
import { ScopeRepository } from './repos/scopes.ts'
import { MemCellAndMentalModelRepository } from './repos/v3-memcells.ts'
import { V9UnifiedClsRepository } from './repos/v9-unified-cls.ts'
import type { PgConnectionConfig } from './types.ts'

/** Readiness report returned by `PgMemoryEngine.healthReady()` (Sections 20.1 & 26.1). */
export interface PgHealthReport {
  readonly ready: boolean
  readonly serverVersion: string
  readonly extensions: Readonly<Record<string, string>>
  readonly appRole: {
    readonly roleName: string
    readonly isSuperuser: boolean
    readonly canBypassRls: boolean
  }
  readonly schemaMigrations: readonly string[]
  readonly missingRequirements: readonly string[]
}

/**
 * High-level facade coordinating all PostgreSQL memory repositories, schema migrations,
 * least-privilege RLS verification, and pool lifecycle management.
 */
export class PgMemoryEngine {
  /** Underlying pure-JS `pg` connection manager. */
  readonly conn: PgConnectionManager
  /** Scope control row repository (`scope_state`). */
  readonly scopes: ScopeRepository
  /** Stage 1 observation ingestion & working-state repository. */
  readonly observations: ObservationRepository
  /** Layer 0 lossless raw passage, neighbor window, and structured trajectory repository. */
  readonly passages: PassageAndTrajectoryRepository
  /** v3 MemCell, consolidated Mental Model, and Graphiti edge invalidation repository. */
  readonly v3: MemCellAndMentalModelRepository
  /** V9 Unified CLS (`v9_episodes`, `memory_entity_incidences`, `v9_syntheses`) repository. */
  readonly v9: V9UnifiedClsRepository
  /** Stage 2/3 episode span and episode repository. */
  readonly episodes: EpisodeRepository
  /** Stage 4 transactional consolidation & bitemporal fact repository. */
  readonly facts: FactRepository
  /** Durable job queue (`FOR UPDATE SKIP LOCKED`, leases, fences, reaper). */
  readonly jobs: JobRepository
  /** Namespace change log, contiguous projection offsets, and outbox repository. */
  readonly projections: ProjectionRepository
  /** ParadeDB BM25 and space-isolated pgvector HNSW and bounded candidate reranking repository. */
  readonly search: SearchRepository
  /** Final Read Linearization Gate & exposure receipt repository. */
  readonly readGate: ReadGateRepository
  /** Stage 7 locked feedback, utility ledger, and review replay repository. */
  readonly feedback: FeedbackRepository
  /** Stage 8 deletion closure (`D_closure`) and tombstone replay repository. */
  readonly deletion: DeletionRepository
  /** Procedures, entity aliases, graph projection, write policies, model runs, and audit repository. */
  readonly auxiliary: AuxiliaryRepository

  readonly #sourceSpanMaxCodePoints: number | undefined

  /**
   * Construct a PostgreSQL memory engine from connection settings.
   * @param config - PostgreSQL migrator and least-privilege application connection configuration.
   */
  constructor(config: PgConnectionConfig) {
    this.#sourceSpanMaxCodePoints = config.sourceSpanMaxCodePoints
    this.conn = new PgConnectionManager(config)
    this.scopes = new ScopeRepository(this.conn)
    this.observations = new ObservationRepository(this.conn, this.#sourceSpanMaxCodePoints)
    this.passages = new PassageAndTrajectoryRepository(this.conn, {}, config.denseSearch)
    this.v3 = new MemCellAndMentalModelRepository(this.conn, {}, config.denseSearch)
    this.v9 = new V9UnifiedClsRepository(this.conn)
    this.episodes = new EpisodeRepository(this.conn)
    this.facts = new FactRepository(this.conn)
    this.jobs = new JobRepository(this.conn)
    this.projections = new ProjectionRepository(this.conn)
    this.search = new SearchRepository(this.conn, config.denseSearch)
    this.readGate = new ReadGateRepository(this.conn)
    this.feedback = new FeedbackRepository(this.conn)
    this.deletion = new DeletionRepository(this.conn)
    this.auxiliary = new AuxiliaryRepository(this.conn)
  }

  /**
   * Run all pending schema and RLS migrations under the configured `memory_migrator` role.
   * @returns Applied and already-applied migration versions.
   */
  async migrate(): Promise<MigrationRunSummary> {
    return this.conn.withMigratorClient(client => runMigrations(client, this.#sourceSpanMaxCodePoints))
  }

  /**
   * Probe PostgreSQL readiness, verifying `vector`, `pg_search`, and `btree_gist` extensions,
   * applied migrations, and confirming that the runtime role is neither superuser nor `BYPASSRLS`
   * (Specification Section 26.1 step 4). Never leaks credentials.
   * @returns Machine-readable readiness report.
   */
  async healthReady(): Promise<PgHealthReport> {
    const versionRes = await this.conn.queryUnbound<{ version: string }>('SELECT version() AS version')
    const extRes = await this.conn.queryUnbound<{ extname: string; extversion: string }>(
      `SELECT extname, extversion FROM pg_extension
       WHERE extname IN ('vector', 'pg_search', 'btree_gist')
       ORDER BY extname ASC`,
    )
    const roleRes = await this.conn.queryUnbound<{
      rolname: string
      rolsuper: boolean
      rolbypassrls: boolean
    }>(
      `SELECT rolname, rolsuper, rolbypassrls
       FROM pg_roles
       WHERE rolname = current_user`,
    )
    const migRes = await this.conn.queryUnbound<{ version: string }>(
      'SELECT version FROM memory.schema_migrations ORDER BY version ASC',
    )

    const extensions: Record<string, string> = {}
    for (const row of extRes.rows) {
      extensions[row.extname] = row.extversion
    }

    const roleRow = roleRes.rows[0] ?? {
      rolname: this.conn.config.appUser,
      rolsuper: true,
      rolbypassrls: true,
    }
    const missingRequirements: string[] = []
    for (const required of ['vector', 'pg_search', 'btree_gist']) {
      if (extensions[required] === undefined) {
        missingRequirements.push(`missing_extension:${required}`)
      }
    }
    if (roleRow.rolsuper) {
      missingRequirements.push('app_role_must_not_be_superuser')
    }
    if (roleRow.rolbypassrls) {
      missingRequirements.push('app_role_must_have_nobypassrls')
    }
    if (migRes.rows.length === 0) {
      missingRequirements.push('no_schema_migrations_applied')
    }

    return {
      ready: missingRequirements.length === 0,
      serverVersion: versionRes.rows[0]?.version ?? 'unknown',
      extensions,
      appRole: {
        roleName: roleRow.rolname,
        isSuperuser: roleRow.rolsuper,
        canBypassRls: roleRow.rolbypassrls,
      },
      schemaMigrations: migRes.rows.map(r => r.version),
      missingRequirements,
    }
  }

  /**
   * Release all pooled PostgreSQL connections.
   */
  async close(): Promise<void> {
    await this.conn.close()
  }
}

/**
 * Convenience factory creating a `PgMemoryEngine` instance.
 * @param config - PostgreSQL connection configuration.
 * @returns Configured engine instance.
 */
export function createPgMemoryEngine(config: PgConnectionConfig): PgMemoryEngine {
  return new PgMemoryEngine(config)
}
