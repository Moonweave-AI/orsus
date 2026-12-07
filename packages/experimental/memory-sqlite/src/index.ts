/**
 * SQLite provider for `ctx.memory`: valid-time facts with their recording time, entities, episode summaries, FTS5
 * recall, nightly consolidation, and an optional vector index. Load it as a plugin; it registers the service.
 * @module @moonweaveai/cantilune-experimental-memory-sqlite
 */

import { createHash, randomUUID } from 'node:crypto'
import { isAbsolute, join } from 'node:path'
import { Context } from '@moonweaveai/cordis'
import z from '@moonweaveai/schemastery'
import { resolveDshHome } from '@moonweaveai/cantilune-home-paths'
import {
  FactId, MemoryError, MemoryService, NotesSnapshotId, ProcedureId, TRUST_LEVELS, conflictingGroups, formatActor, isTrustAtLeast,
  packBundle, resolveCompile, resolveRecallQuery, scoreFact, selectEpisodes, selectRecall,
  type CompileOptions, type CompileQuery, type CompileSpec, type ConsolidationReport, type ConsolidationWindow, type MaintenanceReport,
  type MaintenanceRequest, type MemoryActor, type MemoryBundle, type MemoryEpisode, type MemoryEpisodeItem,
  type MemoryExtraction, type MemoryExtractionReceipt, type MemoryFact, type MemoryItem, type MemoryNotes,
  type MemoryPage, type MemoryPageRequest, type MemoryProcedure, type MemoryWrite, type NotesReceipt, type NotesWrite,
  type ProcedureOutcome, type ProcedureQuery, type ProcedureWrite, type RecallQuery, type RecallSpec, type ResidentId,
} from '@moonweaveai/cantilune-experimental-memory'
import { consolidationJob } from './consolidation-job.ts'
import { consolidateSummary, type ConsolidationSummaryConfig } from './consolidation-summary.ts'
import { MemorySqliteError } from './errors.ts'
import { openMemoryDatabase, type JournalMode } from './schema.ts'
import { blendRelevance, conflictKey, entityKey, ftsQuery, recencyScore, unitVector } from './search.ts'
import { ConsolidationSchedule, nextOccurrence, systemClock, type CronRule, type MemoryClock } from './schedule.ts'
import { MemoryStore, type DecayPolicy, type RecallPlan, type StoredVector } from './store.ts'

export type { ConsolidationSummaryConfig } from './consolidation-summary.ts'
export { MemorySqliteError } from './errors.ts'
export type { MemorySqliteErrorCode } from './errors.ts'
export { MEMORY_SQLITE_SCHEMA_VERSION } from './schema.ts'
export type { JournalMode } from './schema.ts'
export { RECALL_WEIGHTS } from './search.ts'
export { systemClock } from './schedule.ts'
export type { MemoryClock } from './schedule.ts'

/** Default file below the Harness home, used when `path` is omitted. */
export const DEFAULT_MEMORY_PATH = 'memory/memory.sqlite'
/** Default `untrustedRecallWeight`. */
export const DEFAULT_UNTRUSTED_RECALL_WEIGHT = 0.3
/** Default `consolidationCron`: every day at 03:00. */
export const DEFAULT_CONSOLIDATION_CRON = '0 3 * * *'
/** Default `charsPerToken` of the compile budget estimate. */
export const DEFAULT_CHARS_PER_TOKEN = 4
/** Default `maxNotesChars`. */
export const DEFAULT_MAX_NOTES_CHARS = 65_536

/**
 * Who runs idle-time consolidation: the provider's own cron job (`nightly`) or a scheduler that calls
 * `MemoryService.maintain` (`external`, which starts no job).
 */
export type ConsolidationMode = 'nightly' | 'external'

const MS_PER_HOUR = 3_600_000
const MS_PER_DAY = 24 * MS_PER_HOUR

/** Names the model route that embeds statements and queries, and the length of its vectors. */
export interface EmbeddingConfig {
  /** Model route passed to the {@link MemoryEmbedder}. */
  model: string
  /** Number of entries in every vector the route returns. */
  dimensions: number
}

/**
 * Turns text into vectors. The provider does not call a model itself; the composition supplies an embedder through
 * {@link MemorySqliteOptions}, because the harness has no shared embedding service yet.
 */
export interface MemoryEmbedder {
  /**
   * Embed texts with one model route.
   * @param model - route named by {@link EmbeddingConfig.model}.
   * @param texts - texts to embed.
   * @param signal - aborted when the provider is disposed; honor it to end a pending request.
   * @returns one vector per text, in order.
   */
  embed(model: string, texts: readonly string[], signal: AbortSignal): Promise<readonly (readonly number[])[]>
}

/** Code-level inputs that a `cordis.yml` row cannot carry. */
export interface MemorySqliteOptions {
  /** Time source and one-shot timers. Defaults to the provider's {@link systemClock}. */
  clock?: MemoryClock | undefined
  /** Required exactly when `embedding` is configured. */
  embedder?: MemoryEmbedder | undefined
}

/** Provider configuration. */
export interface Config {
  /** Explicit Harness home; omitted follows `DSH_HOME`, then `~/.dsh`. */
  dshHome?: string
  /**
   * SQLite file. A relative path resolves below the Harness home, an absolute path is used as given, and `:memory:`
   * opens an in-process database. Defaults to `memory/memory.sqlite`.
   */
  path?: string
  /** SQLite journal mode; `wal` suits local disks and the others suit filesystems without shared memory. Defaults to `wal`. */
  journalMode?: JournalMode
  /** Factor in [0, 1] applied to the score of `untrusted` facts at recall. Defaults to 0.3. */
  untrustedRecallWeight?: number
  /**
   * `nightly` runs the cron job below; `external` starts no job and leaves consolidation to callers of `maintain`, such
   * as a heartbeat. Defaults to `nightly`.
   */
  consolidationMode?: ConsolidationMode
  /** Five-field cron rule for the nightly consolidation of every resident. Defaults to `0 3 * * *`. */
  consolidationCron?: string
  /** IANA time zone that `consolidationCron` is evaluated in. Defaults to `UTC`. */
  consolidationTimeZone?: string
  /** Characters per estimated token when `compile` measures statements and summaries against its budget. Defaults to 4. */
  charsPerToken?: number
  /** Longest notes snapshot, in UTF-16 code units. Defaults to 65536. */
  maxNotesChars?: number
  /** Maximum candidates each of the text and vector indexes contributes to one recall. Defaults to 200. */
  candidateLimit?: number
  /** Age in days at which the recency term of the recall blend halves. Defaults to 30. */
  recencyHalfLifeDays?: number
  /** A fact must be created and last recalled at least this many days before the pass to decay. Defaults to 60. */
  decayAfterDays?: number
  /** Factor in [0.01, 1] multiplied into a decaying fact's recall weight at each decay. Defaults to 0.5. */
  decayFactor?: number
  /**
   * A fact decays at most once in this many hours, however often passes run, so recall ranking does not depend on how
   * often a scheduler calls `maintain`. Defaults to 20, which lets a nightly pass decay every night despite clock
   * changes of an hour or two.
   */
  decayIntervalHours?: number
  /** Lowest recall weight decay reaches, in [0.01, 1]. Defaults to 0.1. */
  decayFloor?: number
  /** Minimum name similarity for alias discovery supported by two distinct, alone-attributable statements. Defaults to 0.85. */
  aliasSimilarity?: number
  /** Enable logged self-summary maintenance turns; requires jobs and resident maintenance services. */
  consolidationSummary?: ConsolidationSummaryConfig | undefined
  /** Enables the vector index through the named model route; omitted, no vector table exists. */
  embedding?: EmbeddingConfig | undefined
}

interface ResolvedConfig {
  readonly location: string
  readonly journalMode: JournalMode
  readonly untrustedRecallWeight: number
  readonly mode: ConsolidationMode
  readonly cron: CronRule
  readonly charsPerToken: number
  readonly maxNotesChars: number
  readonly candidateLimit: number
  readonly recencyHalfLifeDays: number
  readonly decay: DecayPolicy
  readonly summary: ConsolidationSummaryConfig | undefined
  readonly aliasSimilarity: number
  readonly embedding: EmbeddingConfig | undefined
}

function resolveConfig(config: Config): ResolvedConfig {
  const path = config.path ?? DEFAULT_MEMORY_PATH
  return {
    location: path === ':memory:' || isAbsolute(path) ? path : join(resolveDshHome(config.dshHome), path),
    journalMode: config.journalMode ?? 'wal',
    untrustedRecallWeight: config.untrustedRecallWeight ?? DEFAULT_UNTRUSTED_RECALL_WEIGHT,
    mode: config.consolidationMode ?? 'nightly',
    charsPerToken: config.charsPerToken ?? DEFAULT_CHARS_PER_TOKEN,
    maxNotesChars: config.maxNotesChars ?? DEFAULT_MAX_NOTES_CHARS,
    cron: { expression: config.consolidationCron ?? DEFAULT_CONSOLIDATION_CRON, timeZone: config.consolidationTimeZone ?? 'UTC' },
    candidateLimit: config.candidateLimit ?? 200,
    recencyHalfLifeDays: config.recencyHalfLifeDays ?? 30,
    decay: {
      afterMs: (config.decayAfterDays ?? 60) * MS_PER_DAY,
      factor: config.decayFactor ?? 0.5,
      floor: config.decayFloor ?? 0.1,
      intervalMs: (config.decayIntervalHours ?? 20) * MS_PER_HOUR,
    },
    summary: config.consolidationSummary,
    aliasSimilarity: config.aliasSimilarity ?? 0.85,
    embedding: config.embedding,
  }
}

function assertDate(date: Date, what: string): void {
  if (Number.isNaN(date.getTime())) throw new MemoryError(`memory: ${what} is an invalid date`, 'MEMORY_INVALID_REQUEST')
}

function extractionDigest({ episode, facts }: MemoryExtraction): string {
  return createHash('sha256').update(JSON.stringify([
    episode.resident, episode.session, episode.fromSeq, episode.toSeq, episode.summary,
    episode.commitments.map(item => [item.to, item.what, item.due?.toISOString()]),
    facts.map(fact => [fact.statement, fact.entities, fact.validFrom.toISOString(), fact.trust, fact.supersedes,
      ...(fact.entity === undefined && fact.predicate === undefined ? [] : [fact.entity, fact.predicate])]),
  ])).digest('hex')
}

/**
 * SQLite implementation of {@link MemoryService}.
 *
 * Each fact holds from `valid_from` until `invalid_at`; `created_at` records when the row was written. Invalidation
 * sets `invalid_at`, `invalidated_by`, and `invalid_reason` and never deletes. Recall blends FTS5 text rank, optional
 * vector similarity, and recency, adds 1 for an exact entity match, multiplies by the fact's decay weight, and applies
 * the shared trust weighting. Every write is one transaction; a rejected call changes nothing.
 *
 * Disposal aborts pending embedding requests, stops the nightly schedule, waits for in-flight calls, and closes the file.
 */
export class SqliteMemory extends MemoryService {
  static Config: z<Config> = z.object({
    dshHome: z.string(),
    path: z.string().default(DEFAULT_MEMORY_PATH),
    journalMode: z.union(['wal', 'delete', 'truncate', 'persist'] as const).default('wal'),
    untrustedRecallWeight: z.number().min(0).max(1).default(DEFAULT_UNTRUSTED_RECALL_WEIGHT),
    consolidationMode: z.union(['nightly', 'external'] as const).default('nightly'),
    consolidationCron: z.string().default(DEFAULT_CONSOLIDATION_CRON),
    consolidationTimeZone: z.string().default('UTC'),
    charsPerToken: z.number().min(0.01).default(DEFAULT_CHARS_PER_TOKEN),
    maxNotesChars: z.number().step(1).min(1).default(DEFAULT_MAX_NOTES_CHARS),
    candidateLimit: z.number().step(1).min(1).default(200),
    recencyHalfLifeDays: z.number().min(1).default(30),
    decayAfterDays: z.number().min(1).default(60),
    decayFactor: z.number().min(0.01).max(1).default(0.5),
    decayFloor: z.number().min(0.01).max(1).default(0.1),
    decayIntervalHours: z.number().min(1).default(20),
    aliasSimilarity: z.number().min(0).max(1).default(0.85),
    consolidationSummary: z.union([z.object({
      provider: z.string().min(1).required(), model: z.string().min(1).required(),
      maxOutputTokens: z.number().step(1).min(1).default(512),
      maxInputChars: z.number().step(1).min(256).default(24000),
      maxFacts: z.number().step(1).min(1).default(200),
    }), z.const(undefined)]),
    embedding: z.union([
      z.object({ model: z.string().min(1).required(), dimensions: z.number().step(1).min(1).required() }),
      z.const(undefined),
    ]),
  })

  /** Validated and defaulted configuration. */
  readonly config: ResolvedConfig

  private readonly store: MemoryStore
  private readonly clock: MemoryClock
  private readonly vectors: { readonly config: EmbeddingConfig; readonly embedder: MemoryEmbedder } | undefined
  private readonly abort = new AbortController()
  private readonly pending = new Set<Promise<unknown>>()
  private readonly maintenanceTails = new Map<ResidentId, Promise<void>>()
  private readonly schedule: ConsolidationSchedule

  /**
   * @param ctx - plugin context; `ctx.memory` is registered on it.
   * @param config - provider configuration.
   * @param options - clock and embedder, supplied by code.
   * @throws {MemorySqliteError} `MEMORY_SQLITE_CONFIG` for an invalid cron rule or zone,
   * `MEMORY_SQLITE_EMBEDDER_MISSING` when `embedding` has no embedder, and the schema codes of the open sequence.
   * Nothing is left open.
   */
  constructor(ctx: Context, config: Config, options: MemorySqliteOptions = {}) {
    super(ctx)
    this.config = resolveConfig(config)
    this.clock = options.clock ?? systemClock
    const { embedding } = this.config
    if (embedding === undefined) {
      this.vectors = undefined
    } else if (options.embedder === undefined) {
      throw new MemorySqliteError(
        `memory-sqlite: embedding route "${embedding.model}" is configured but no embedder was supplied; remove \`embedding\` or construct the provider with an embedder`,
        'MEMORY_SQLITE_EMBEDDER_MISSING',
      )
    } else {
      this.vectors = { config: embedding, embedder: options.embedder }
    }
    try {
      nextOccurrence(this.config.cron, this.clock.now())
    } catch (cause: unknown) {
      throw new MemorySqliteError(`memory-sqlite: consolidationCron "${this.config.cron.expression}" in zone "${this.config.cron.timeZone}" is not a valid five-field rule`, 'MEMORY_SQLITE_CONFIG', { cause })
    }
    if (this.config.summary !== undefined) {
      for (const service of ['jobs', 'sessions', 'sessionPersistence', 'llm'] as const) {
        if (ctx.get(service) === undefined) {
          throw new MemorySqliteError(`Self-summary requires ctx.${service}; load it before memory-sqlite.`, 'MEMORY_SQLITE_CONFIG')
        }
      }
    }
    const jobs = ctx.get('jobs')
    if (jobs !== undefined) ctx.effect(() => jobs.attachController('memory-consolidation'), 'memorySqlite.jobs')
    const db = openMemoryDatabase(this.config.location, this.config.journalMode, embedding !== undefined)
    this.store = new MemoryStore(db)
    this.schedule = new ConsolidationSchedule(
      this.clock,
      this.config.cron,
      at => this.consolidateAll(at),
      (error) => { this.ctx.logger.warn(`memory-sqlite: nightly consolidation failed: ${String(error)}`) },
    )
    ctx.effect(() => async () => {
      this.abort.abort()
      await this.schedule.stop()
      await Promise.allSettled([...this.pending])
      db.close()
    }, 'memorySqlite.close')
    if (this.config.mode === 'nightly') this.schedule.start()
    else ctx.logger.warn('memory-sqlite: consolidationMode is external, so no job is armed; nothing consolidates, decays, or snapshots notes until a scheduler calls memory.maintain')
    ctx.provide('memoryExtractionEvidence', {
      // oxlint-disable-next-line typescript/require-await -- async turns synchronous SQL failures into rejections
      verifyCommittedExtraction: async expected => this.store.verifyCommittedExtraction(expected, extractionDigest(expected)),
    })
  }

  /** @inheritDoc */
  async recall(query: RecallQuery): Promise<readonly MemoryItem[]> {
    const spec = resolveRecallQuery(query, this.clock.now())
    return this.track(this.search(spec, spec.recordUse))
  }

  /**
   * Facts are ranked as in {@link recall}; episodes recorded by the instant are ranked by text match, with untrusted
   * ones weighted like untrusted facts. Facts come first, then episodes, each unit placed only when it fits the remaining
   * budget. `recordUse` marks only the facts that fit.
   * @inheritDoc
   */
  override async compile(query: CompileQuery, options: CompileOptions): Promise<MemoryBundle> {
    return this.track(this.compileBundle(resolveCompile(query, options, this.clock.now())))
  }

  /**
   * A `supersedes` fact must share at least one entity with the write, compared case- and space-insensitively without
   * aliases, unless neither fact names any entity; otherwise the call rejects with {@link MemorySqliteError}
   * `MEMORY_SQLITE_SUPERSEDES_UNRELATED` and changes nothing.
   * @inheritDoc
   */
  async remember(write: MemoryWrite): Promise<FactId> {
    assertDate(write.validFrom, 'validFrom')
    return this.track(this.insert(write))
  }

  /** @inheritDoc */
  // oxlint-disable-next-line typescript/require-await -- async turns synchronous SQL failures into rejections
  async invalidate(id: FactId, at: Date, reason: string, actor: MemoryActor): Promise<void> {
    assertDate(at, 'invalidation instant')
    this.store.invalidate(id, at.getTime(), reason, actor, this.clock.now().getTime())
  }

  /** @inheritDoc */
  // oxlint-disable-next-line typescript/require-await -- async turns synchronous SQL failures into rejections
  async correctFact(resident: ResidentId, fact: FactId, at: Date, reason: string, actor: MemoryActor): Promise<void> {
    assertDate(at, 'invalidation instant')
    this.store.correctFact(resident, fact, at.getTime(), reason, formatActor(actor), this.clock.now().getTime())
  }

  /**
   * Commit alias discovery, explicit predicate conflict invalidations, duplicate folding, and decay atomically.
   * An optional maintenance turn publishes the summary afterwards; a rejected turn retains the prior summary
   * while the SQL pass remains committed. The report is returned only after all enabled work completes.
   * @inheritDoc
   */
  async consolidate(resident: ResidentId, window: ConsolidationWindow): Promise<ConsolidationReport> {
    return await this.track(this.consolidateResident(resident, window, this.abort.signal))
  }

  private async consolidateResident(
    resident: ResidentId, window: ConsolidationWindow, signal: AbortSignal,
  ): Promise<ConsolidationReport> {
    signal.throwIfAborted()
    const from = window.from.getTime()
    const to = window.to.getTime()
    if (!(from < to)) throw new MemoryError('memory: the consolidation window is empty, reversed, or has an invalid date',
      'MEMORY_INVALID_REQUEST')
    const result = this.store.consolidate(resident, from, to, this.config.decay, this.config.aliasSimilarity, this.clock.now().getTime())
    const summary = this.config.summary
    if (summary === undefined) return { resident, window, ...result }
    const facts = this.store.listCurrent(resident, to, summary.maxFacts, undefined).facts
    const selfSummary = await consolidateSummary(this.ctx, resident, window.to, summary, facts, signal)
    return { resident, window, ...result, selfSummary }
  }

  /** @inheritDoc */
  override confirmFact(resident: ResidentId, fact: FactId, at: Date): Promise<FactId> {
    // The read and the replacing write are separate awaits; tracking the whole call keeps the file open between them.
    return this.track(super.confirmFact(resident, fact, at))
  }

  /** @inheritDoc */
  // oxlint-disable-next-line typescript/require-await -- async turns synchronous SQL failures into rejections
  async listCurrent(resident: ResidentId, page: MemoryPageRequest): Promise<MemoryPage<MemoryFact>> {
    if (!Number.isSafeInteger(page.limit) || page.limit < 1) {
      throw new MemoryError(`memory: page limit must be a positive safe integer, got ${page.limit}`, 'MEMORY_INVALID_REQUEST')
    }
    const { facts, next } = this.store.listCurrent(resident, this.clock.now().getTime(), page.limit, page.after)
    return next === undefined ? { items: facts } : { items: facts, next }
  }

  /** @inheritDoc */
  // oxlint-disable-next-line typescript/require-await -- async turns synchronous SQL failures into rejections
  override async hasCurrentFact(resident: ResidentId, fact: FactId): Promise<boolean> {
    return this.store.hasCurrentFact(resident, fact, this.clock.now().getTime())
  }

  /** @inheritDoc */
  // oxlint-disable-next-line typescript/require-await -- async turns synchronous SQL failures into rejections
  async recordEpisode(episode: MemoryEpisode): Promise<void> {
    this.store.insertEpisode(randomUUID(), episode, this.clock.now().getTime())
  }

  /** This provider commits episode and fact bundles in one SQLite transaction. */
  override readonly supportsExtraction = true

  /**
   * Commit one atomic extraction or return its original receipt.
   * @param input - validated episode, facts, and idempotency key.
   * @returns fact ids committed under the extraction key.
   */
  override async commitExtraction(input: MemoryExtraction): Promise<MemoryExtractionReceipt> {
    return this.track(this.writeExtraction(structuredClone(input)))
  }

  private async writeExtraction(input: MemoryExtraction): Promise<MemoryExtractionReceipt> {
    const { episode, facts } = input
    const digest = extractionDigest(input)
    const previous = this.store.extractionReceipt(input.id, digest)
    if (previous !== undefined) return previous
    const prepared = []
    for (const fact of facts) {
      const vector = await this.embed(fact.statement)
      prepared.push({
        id: FactId(randomUUID()), vector,
        write: { ...fact, resident: episode.resident, source: { session: episode.session, seq: episode.toSeq } },
      })
    }
    return this.store.commitExtraction(input, digest, prepared, this.clock.now().getTime())
  }

  /**
   * Replace the alias list of an entity. Recall treats a query entity, the entity that lists it as an alias, and all
   * their aliases as one name. This is a provider method, not part of `ctx.memory`.
   * @param resident - whose entity.
   * @param name - entity as written in facts.
   * @param aliases - alternative names; case and surrounding space are ignored.
   */
  setEntityAliases(resident: ResidentId, name: string, aliases: readonly string[]): void {
    this.store.setAliases(resident, name, aliases)
  }

  /** @inheritDoc */
  override snapshotNotes(notes: NotesWrite): Promise<NotesReceipt> {
    return this.track(this.writeNotes(notes))
  }

  // oxlint-disable-next-line typescript/require-await -- async turns synchronous SQL failures into rejections
  private async writeNotes(notes: NotesWrite): Promise<NotesReceipt> {
    assertDate(notes.takenAt, 'notes snapshot instant')
    if (notes.content.length > this.config.maxNotesChars) {
      throw new MemoryError(
        `memory: the notes are ${notes.content.length} characters; the limit is ${this.config.maxNotesChars}`,
        'MEMORY_INVALID_REQUEST',
      )
    }
    return this.store.insertNotes(NotesSnapshotId(randomUUID()), notes, this.clock.now().getTime())
  }

  /** @inheritDoc */
  // oxlint-disable-next-line typescript/require-await -- async turns synchronous SQL failures into rejections
  override async latestNotes(resident: ResidentId, asOf: Date): Promise<MemoryNotes | undefined> {
    assertDate(asOf, 'notes instant')
    return this.store.latestNotes(resident, asOf.getTime())
  }

  /** @inheritDoc */
  // oxlint-disable-next-line typescript/require-await -- async turns synchronous SQL failures into rejections
  override async recordProcedure(write: ProcedureWrite): Promise<ProcedureId> {
    const id = ProcedureId(randomUUID())
    this.store.insertProcedure(id, write, this.clock.now().getTime())
    return id
  }

  /** @inheritDoc */
  // oxlint-disable-next-line typescript/require-await -- async turns synchronous SQL failures into rejections
  override async recordProcedureOutcome(resident: ResidentId, procedure: ProcedureId, outcome: ProcedureOutcome, at: Date): Promise<void> {
    assertDate(at, 'procedure outcome instant')
    this.store.recordProcedureOutcome(resident, procedure, outcome, at.getTime())
  }

  /** @inheritDoc */
  // oxlint-disable-next-line typescript/require-await -- async turns synchronous SQL failures into rejections
  override async listProcedures(resident: ResidentId, query: ProcedureQuery): Promise<readonly MemoryProcedure[]> {
    if (!Number.isSafeInteger(query.limit) || query.limit < 1) {
      throw new MemoryError(`memory: procedure limit must be a positive safe integer, got ${query.limit}`, 'MEMORY_INVALID_REQUEST')
    }
    return this.store.listProcedures(resident, query)
  }

  /**
   * The window starts where this resident's previous pass ended (the epoch before the first pass) and ends at `at`. The
   * pass takes the notes snapshot, then consolidates; the cursor moves only after both succeed, so a failed pass is
   * retried over the same window.
   * @inheritDoc
   */
  override maintain(request: MaintenanceRequest): Promise<MaintenanceReport> {
    return this.track(this.queueMaintenance(request, this.abort.signal))
  }

  /** Passes for one resident run one after another, so the cursor read, the pass, and the cursor write never interleave. */
  private queueMaintenance(request: MaintenanceRequest, signal: AbortSignal): Promise<MaintenanceReport> {
    const { resident } = request
    const previous = this.maintenanceTails.get(resident) ?? Promise.resolve()
    const run = previous.then(() => this.maintainResident(request, signal))
    // A failed pass reports to its own caller; the next queued pass starts either way.
    const tail = run.then(() => undefined, () => undefined)
    this.maintenanceTails.set(resident, tail)
    void tail.then(() => { if (this.maintenanceTails.get(resident) === tail) this.maintenanceTails.delete(resident) })
    return run
  }

  private async maintainResident(request: MaintenanceRequest, signal: AbortSignal): Promise<MaintenanceReport> {
    signal.throwIfAborted()
    const { resident, at } = request
    assertDate(at, 'maintenance instant')
    const previous = this.store.maintenanceCursor(resident) ?? 0
    if (!(previous < at.getTime())) {
      throw new MemoryError(`memory: maintenance instant must follow the previous pass of resident "${resident}"`, 'MEMORY_INVALID_REQUEST')
    }
    const notes = request.notes === undefined ? undefined : await this.writeNotes({ resident, takenAt: at, ...request.notes })
    const window = { from: new Date(previous), to: at }
    const consolidation = this.config.summary === undefined
      ? await this.consolidate(resident, window)
      : await this.consolidateResident(resident, window, signal)
    this.store.setMaintenanceCursor(resident, at.getTime())
    return { resident, consolidation, ...notes === undefined ? {} : { notes } }
  }

  private track<T>(operation: Promise<T>): Promise<T> {
    this.pending.add(operation)
    return operation.finally(() => { this.pending.delete(operation) })
  }

  private async embed(text: string): Promise<StoredVector | undefined> {
    if (this.vectors === undefined) return undefined
    const { config, embedder } = this.vectors
    const [values] = await embedder.embed(config.model, [text], this.abort.signal)
    return { model: config.model, vector: unitVector(values ?? [], config.dimensions) }
  }

  private async insert(write: MemoryWrite): Promise<FactId> {
    const vector = await this.embed(write.statement)
    const id = FactId(randomUUID())
    this.store.insertFact(id, write, this.clock.now().getTime(), vector)
    return id
  }

  private async search(spec: RecallSpec, recordUse: boolean): Promise<readonly MemoryItem[]> {
    const query = spec.text.trim() === '' ? undefined : await this.embed(spec.text)
    const plan: RecallPlan = {
      resident: spec.resident,
      asOf: spec.asOf.getTime(),
      recordedBy: spec.recordedBy.getTime(),
      trusts: TRUST_LEVELS.filter(level => isTrustAtLeast(level, spec.minTrust)),
      match: ftsQuery(spec.text),
      entityKeys: this.store.expandEntities(spec.resident, [...new Set(spec.entities.map(entityKey))]),
      query,
      candidateLimit: this.config.candidateLimit,
    }
    const candidates = this.store.candidates(plan)
    // MIN_VALUE keeps the divisor nonzero when no candidate has a positive rank, so such scores are 0.
    const maxRank = Math.max(Number.MIN_VALUE, ...candidates.map(candidate => candidate.rank))
    const items = candidates.map(candidate => scoreFact(candidate.fact, blendRelevance({
      rank: candidate.rank,
      maxRank,
      similarity: candidate.similarity,
      recency: recencyScore(candidate.fact.validFrom.getTime(), plan.asOf, this.config.recencyHalfLifeDays),
      entityHit: candidate.entityHit,
      recallWeight: candidate.recallWeight,
    }), this.config.untrustedRecallWeight))
    const selected = selectRecall(items, spec)
    if (recordUse) this.store.markUsed(selected.map(item => item.id), this.clock.now().getTime())
    return selected
  }

  private async compileBundle({ query, tokenBudget }: CompileSpec): Promise<MemoryBundle> {
    const asOf = query.asOf.getTime()
    const recordedBy = query.recordedBy.getTime()
    const trusts = TRUST_LEVELS.filter(level => isTrustAtLeast(level, query.minTrust))
    const facts = await this.search(query, false)
    const candidates = this.store.episodeCandidates(query.resident, recordedBy, trusts, ftsQuery(query.text), this.config.candidateLimit)
    // MIN_VALUE keeps the divisor nonzero when no candidate has a positive rank, so such scores are 0.
    const maxRank = Math.max(Number.MIN_VALUE, ...candidates.map(candidate => candidate.rank))
    const scored: MemoryEpisodeItem[] = candidates.map(({ rank, ...episode }) => ({
      ...episode,
      score: (rank / maxRank) * (episode.trust === 'untrusted' ? this.config.untrustedRecallWeight : 1),
      untrustedMarker: episode.trust === 'untrusted',
    }))
    const keys = [...new Set(facts.flatMap(({ entity, predicate }) =>
      entity === undefined || predicate === undefined ? [] : [conflictKey(entity, predicate)]))]
    const bundle = packBundle({
      facts,
      groups: conflictingGroups(this.store.factsForConflictKeys(query.resident, asOf, recordedBy, trusts, keys)),
      episodes: selectEpisodes(scored, query.minTrust, query.limit),
      tokenBudget,
      charsPerToken: this.config.charsPerToken,
      untrustedWeight: this.config.untrustedRecallWeight,
    })
    if (query.recordUse) this.store.markUsed(bundle.facts.map(item => item.id), this.clock.now().getTime())
    return bundle
  }

  private async consolidateAll(at: Date): Promise<void> {
    const registry = this.ctx.get('residents')
    const residents = registry === undefined ? this.store.residents()
      : registry.list().filter(resident => resident.state !== 'archived').map(resident => resident.id)
    for (const resident of residents) {
      try {
        await consolidationJob(this.ctx, resident, this.abort.signal, async signal =>
          (await this.track(this.queueMaintenance({ resident, at }, signal))).consolidation)
      } catch (error: unknown) {
        this.ctx.logger.warn(`memory-sqlite: consolidating resident "${resident}" failed: ${String(error)}`)
      }
    }
  }
}

export default SqliteMemory
