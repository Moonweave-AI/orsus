/**
 * SQLite provider for `ctx.memory`: 5-layer scoped valid-time facts, bi-temporal knowledge graph with HippoRAG
 * multi-hop Personalized PageRank, active local semantic vector embeddings (pluggable for external embedders),
 * automatic turn-end extraction, and sleep-time consolidation.
 * @module @moonweaveai/orsus-experimental-memory-sqlite
 */

import { createHash, randomUUID } from 'node:crypto'
import { isAbsolute, join } from 'node:path'
import { Context } from '@moonweaveai/cordis'
import z from '@moonweaveai/schemastery'
import { resolveDshHome } from '@moonweaveai/orsus-home-paths'
import {
  FactId, MemoryEdgeId, MemoryError, MemoryService, NotesSnapshotId, ProcedureId, ResidentId, TRUST_LEVELS,
  conflictingGroups, defaultScopeForResident, formatActor, isTrustAtLeast, packBundle, resolveCompile,
  resolveRecallQuery, resolveScopeChain, scoreFact, selectEpisodes, selectProcedures, selectRecall,
  type CompileOptions, type CompileQuery, type CompileSpec, type ConsolidationOptions, type ConsolidationReport,
  type ConsolidationRunRecord, type ConsolidationWindow, type MaintenanceReport, type MaintenanceRequest,
  type MemoryActor, type MemoryBundle, type MemoryEdge, type MemoryEdgeQuery, type MemoryEdgeWrite,
  type MemoryEpisode, type MemoryEpisodeItem, type MemoryEpisodeQuery, type MemoryExtraction,
  type MemoryExtractionReceipt, type MemoryFact, type MemoryFactUpdate, type MemoryItem, type MemoryListQuery,
  type MemoryNotes, type MemoryPage, type MemoryPageRequest, type MemoryProcedure, type MemoryScope,
  type MemoryWrite, type NotesReceipt, type NotesWrite, type ProcedureOutcome, type ProcedureQuery,
  type ProcedureWrite, type RecallQuery, type RecallScoreBreakdown, type RecallSpec, type RecallWithTraceResult,
  type RetrievalTrace, type TurnExtractionInput, type TurnExtractionResult,
} from '@moonweaveai/orsus-experimental-memory'
import type { Session, SessionEvent } from '@moonweaveai/orsus-session'
import { consolidationJob } from './consolidation-job.ts'
import { consolidateSummary, type ConsolidationSummaryConfig } from './consolidation-summary.ts'
import { MemorySqliteError } from './errors.ts'
import { extractTurnSignals } from './extraction.ts'
import { LOCAL_SEMANTIC_DIMENSIONS, LOCAL_VECTOR_MIN_SIMILARITY, LocalSemanticEmbedder } from './local-embedder.ts'
import { DEFAULT_PPR_DAMPING, DEFAULT_PPR_ITERATIONS } from './ppr.ts'
import { openMemoryDatabase, type JournalMode } from './schema.ts'
import { blendRelevance, conflictKey, entityKey, ftsQuery, recencyScore, unitVector } from './search.ts'
import { ConsolidationSchedule, nextOccurrence, systemClock, type CronRule, type MemoryClock } from './schedule.ts'
import { MemoryStore, type DecayPolicy, type RecallPlan, type StoredVector } from './store.ts'

export type { ConsolidationSummaryConfig } from './consolidation-summary.ts'
export { MemorySqliteError } from './errors.ts'
export type { MemorySqliteErrorCode } from './errors.ts'
export { extractTurnSignals } from './extraction.ts'
export type { ExtractedFactCandidate, ExtractedProcedureCandidate, ExtractedTurnSignals } from './extraction.ts'
export {
  LOCAL_SEMANTIC_DIMENSIONS, LOCAL_SEMANTIC_MODEL, LOCAL_VECTOR_MIN_SIMILARITY, LocalSemanticEmbedder,
} from './local-embedder.ts'
export { DEFAULT_PPR_DAMPING, DEFAULT_PPR_ITERATIONS, runPersonalizedPageRank } from './ppr.ts'
export type { GraphEntityEdge, GraphFactEntityLink, PprGraph, PprOptions, PprResult } from './ppr.ts'
export { MEMORY_SQLITE_SCHEMA_VERSION } from './schema.ts'
export type { JournalMode } from './schema.ts'
export { PPR_FUSION_WEIGHT, RECALL_WEIGHTS } from './search.ts'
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
 * {@link MemorySqliteOptions}. When omitted, the provider falls back to {@link LocalSemanticEmbedder}.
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
  /** Explicit Harness home; omitted follows `ORSUS_HOME`, then `~/.dsh`. */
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
  /** Maximum candidates each of the text, vector, and graph indexes contributes to one recall. Defaults to 200. */
  candidateLimit?: number
  /** Age in days at which the recency term of the recall blend halves. Defaults to 30. */
  recencyHalfLifeDays?: number
  /** A fact must be created and last recalled at least this many days before the pass to decay. Defaults to 60. */
  decayAfterDays?: number
  /** Factor in [0.01, 1] multiplied into a decaying fact's recall weight at each decay. Defaults to 0.5. */
  decayFactor?: number
  /** Minimum hours between successive decays of the same fact. Defaults to 20. */
  decayIntervalHours?: number
  /** Lowest recall weight decay reaches, in [0.01, 1]. Defaults to 0.1. */
  decayFloor?: number
  /** Minimum name similarity for alias discovery supported by two distinct, alone-attributable statements. Defaults to 0.85. */
  aliasSimilarity?: number
  /** Enable logged self-summary maintenance turns; requires jobs and resident maintenance services. */
  consolidationSummary?: ConsolidationSummaryConfig | undefined
  /** Enables an external dense vector index through the named model route. */
  embedding?: EmbeddingConfig | undefined
  /** Enables the zero-dependency built-in local semantic vector embedder when `embedding` is omitted. Defaults to `true`. */
  localSemanticEmbedding?: boolean
  /** Dimensionality of the built-in local semantic vector embedder. Defaults to 384. */
  localEmbeddingDimensions?: number
  /** Personalized PageRank damping factor in (0, 1). Defaults to 0.85. */
  pprDamping?: number
  /** Personalized PageRank power-iteration count. Defaults to 20. */
  pprIterations?: number
  /** Automatically extract high-signal memories on completed session turns. Defaults to `true`. */
  autoExtractOnTurnEnd?: boolean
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
  readonly localSemanticEmbedding: boolean
  readonly localEmbeddingDimensions: number
  readonly pprDamping: number
  readonly pprIterations: number
  readonly autoExtractOnTurnEnd: boolean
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
    localSemanticEmbedding: config.localSemanticEmbedding ?? true,
    localEmbeddingDimensions: config.localEmbeddingDimensions ?? LOCAL_SEMANTIC_DIMENSIONS,
    pprDamping: config.pprDamping ?? DEFAULT_PPR_DAMPING,
    pprIterations: config.pprIterations ?? DEFAULT_PPR_ITERATIONS,
    autoExtractOnTurnEnd: config.autoExtractOnTurnEnd ?? true,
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

function messagePlainText(content: readonly { readonly type: string; readonly text?: string }[]): string {
  return content.flatMap(part => part.type === 'text' && typeof part.text === 'string' ? [part.text] : []).join('\n').trim()
}

type VectorRuntime =
  | { readonly kind: 'external'; readonly config: EmbeddingConfig; readonly embedder: MemoryEmbedder }
  | { readonly kind: 'local'; readonly embedder: LocalSemanticEmbedder }

/**
 * SQLite implementation of {@link MemoryService}.
 *
 * Supports the unified 5-layer scope hierarchy (`session -> agent -> project -> space -> global`), bi-temporal
 * knowledge graph edges with HippoRAG multi-hop Personalized PageRank, active local semantic vector embeddings
 * (or pluggable external dense embeddings), automatic turn-end extraction, and sleep-time consolidation.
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
    localSemanticEmbedding: z.boolean().default(true),
    localEmbeddingDimensions: z.number().step(1).min(16).default(LOCAL_SEMANTIC_DIMENSIONS),
    pprDamping: z.number().min(0.05).max(0.99).default(DEFAULT_PPR_DAMPING),
    pprIterations: z.number().step(1).min(1).max(100).default(DEFAULT_PPR_ITERATIONS),
    autoExtractOnTurnEnd: z.boolean().default(true),
  })

  /** Validated and defaulted configuration. */
  readonly config: ResolvedConfig

  private readonly store: MemoryStore
  private readonly clock: MemoryClock
  private readonly localEmbedder: LocalSemanticEmbedder
  private readonly vectors: VectorRuntime | undefined
  private readonly abort = new AbortController()
  private readonly pending = new Set<Promise<unknown>>()
  private readonly maintenanceTails = new Map<ResidentId, Promise<void>>()
  private readonly schedule: ConsolidationSchedule

  /**
   * @param ctx - plugin context; `ctx.memory` is registered on it.
   * @param config - provider configuration.
   * @param options - clock and optional external embedder, supplied by code.
   */
  constructor(ctx: Context, config: Config, options: MemorySqliteOptions = {}) {
    super(ctx)
    this.config = resolveConfig(config)
    this.clock = options.clock ?? systemClock
    this.localEmbedder = new LocalSemanticEmbedder(this.config.localEmbeddingDimensions)
    const { embedding } = this.config
    if (embedding !== undefined) {
      if (options.embedder === undefined) {
        throw new MemorySqliteError(
          `memory-sqlite: embedding route "${embedding.model}" is configured but no embedder was supplied; remove \`embedding\` or construct the provider with an embedder`,
          'MEMORY_SQLITE_EMBEDDER_MISSING',
        )
      }
      this.vectors = { kind: 'external', config: embedding, embedder: options.embedder }
    } else if (this.config.localSemanticEmbedding) {
      this.vectors = { kind: 'local', embedder: this.localEmbedder }
    } else {
      this.vectors = undefined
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
    const db = openMemoryDatabase(this.config.location, this.config.journalMode, this.vectors !== undefined)
    this.store = new MemoryStore(db)
    this.schedule = new ConsolidationSchedule(
      this.clock,
      this.config.cron,
      at => this.consolidateAll(at),
      (error) => { this.ctx.logger.warn(`memory-sqlite: nightly consolidation failed: ${String(error)}`) },
    )
    if (this.config.autoExtractOnTurnEnd) {
      ctx.on('session/event', (session, event) => { this.onSessionEvent(session, event) })
    }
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
    return this.track(this.searchWithTrace(spec, spec.recordUse, 0).then(res => res.items))
  }

  /** @inheritDoc */
  override async recallWithTrace(query: RecallQuery): Promise<RecallWithTraceResult> {
    const spec = resolveRecallQuery(query, this.clock.now())
    return this.track(this.searchWithTrace(spec, spec.recordUse, 0))
  }

  /** @inheritDoc */
  override async compile(query: CompileQuery, options: CompileOptions): Promise<MemoryBundle> {
    return this.track(this.compileBundle(resolveCompile(query, options, this.clock.now()), query.includeProcedures !== false))
  }

  /** @inheritDoc */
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

  /** @inheritDoc */
  async consolidate(
    resident: ResidentId,
    window: ConsolidationWindow,
    options?: ConsolidationOptions | undefined,
  ): Promise<ConsolidationReport> {
    return await this.track(this.consolidateResident(resident, window, this.abort.signal, options))
  }

  private async consolidateResident(
    resident: ResidentId,
    window: ConsolidationWindow,
    signal: AbortSignal,
    options?: ConsolidationOptions | undefined,
  ): Promise<ConsolidationReport> {
    signal.throwIfAborted()
    const from = window.from.getTime()
    const to = window.to.getTime()
    if (!(from < to)) {
      throw new MemoryError('memory: the consolidation window is empty, reversed, or has an invalid date', 'MEMORY_INVALID_REQUEST')
    }
    const result = this.store.consolidate(
      resident, from, to, this.config.decay, this.config.aliasSimilarity, this.clock.now().getTime(),
      options, this.localEmbedder,
    )
    const includeExtended = options !== undefined || result.promoted > 0 || result.contradictions.length > 0
    const baseReport: ConsolidationReport = {
      resident,
      window,
      merged: result.merged,
      invalidated: result.invalidated,
      decayed: result.decayed,
      ...(includeExtended ? {
        runId: result.runId,
        promoted: result.promoted,
        contradictions: result.contradictions,
        summary: result.summary,
      } : {}),
    }
    const summary = this.config.summary
    if (summary === undefined) return baseReport
    const facts = this.store.listCurrent(resident, to, summary.maxFacts, undefined).facts
    const selfSummary = await consolidateSummary(this.ctx, resident, window.to, summary, facts, signal)
    return { ...baseReport, selfSummary }
  }

  /** @inheritDoc */
  override confirmFact(resident: ResidentId, fact: FactId, at: Date): Promise<FactId> {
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
  override async listFacts(query: MemoryListQuery): Promise<MemoryPage<MemoryFact>> {
    if (!Number.isSafeInteger(query.limit) || query.limit < 1) {
      throw new MemoryError(`memory: page limit must be a positive safe integer, got ${query.limit}`, 'MEMORY_INVALID_REQUEST')
    }
    const { facts, next } = this.store.listFacts(query, this.clock.now().getTime())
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

  /** @inheritDoc */
  // oxlint-disable-next-line typescript/require-await -- async turns synchronous SQL failures into rejections
  override async listEpisodes(resident: ResidentId, query: MemoryEpisodeQuery): Promise<readonly MemoryEpisodeItem[]> {
    if (!Number.isSafeInteger(query.limit) || query.limit < 1) {
      throw new MemoryError(`memory: episode limit must be a positive safe integer, got ${query.limit}`, 'MEMORY_INVALID_REQUEST')
    }
    return this.store.listEpisodes(resident, query)
  }

  /** @inheritDoc */
  // oxlint-disable-next-line typescript/require-await -- async turns synchronous SQL failures into rejections
  override async recordEdge(write: MemoryEdgeWrite): Promise<MemoryEdgeId> {
    assertDate(write.validFrom, 'edge validFrom')
    if (write.validTo !== undefined) assertDate(write.validTo, 'edge validTo')
    const id = MemoryEdgeId(randomUUID())
    this.store.insertEdge(id, write, this.clock.now().getTime())
    return id
  }

  /** @inheritDoc */
  // oxlint-disable-next-line typescript/require-await -- async turns synchronous SQL failures into rejections
  override async listEdges(resident: ResidentId, query: MemoryEdgeQuery): Promise<readonly MemoryEdge[]> {
    if (!Number.isSafeInteger(query.limit) || query.limit < 1) {
      throw new MemoryError(`memory: edge limit must be a positive safe integer, got ${query.limit}`, 'MEMORY_INVALID_REQUEST')
    }
    return this.store.listEdges(resident, query)
  }

  /** @inheritDoc */
  override async updateFact(resident: ResidentId, fact: FactId, update: MemoryFactUpdate): Promise<FactId> {
    if (update.at !== undefined) assertDate(update.at, 'update instant')
    return this.track((async () => {
      const vector = await this.embed(update.statement)
      return this.store.updateFact(resident, fact, update, FactId(randomUUID()), this.clock.now().getTime(), vector)
    })())
  }

  /** @inheritDoc */
  // oxlint-disable-next-line typescript/require-await -- async turns synchronous SQL failures into rejections
  override async setFactPinned(resident: ResidentId, fact: FactId, pinned: boolean): Promise<void> {
    this.store.setFactPinned(resident, fact, pinned)
  }

  /** @inheritDoc */
  override async restoreFact(resident: ResidentId, fact: FactId, at: Date): Promise<FactId> {
    assertDate(at, 'restore instant')
    return this.track((async () => {
      const existing = this.store.listFacts({ resident, includeArchived: true, limit: 500 }, this.clock.now().getTime())
        .facts.find(item => item.id === fact)
      const vector = existing === undefined ? undefined : await this.embed(existing.statement)
      return this.store.restoreFact(resident, fact, FactId(randomUUID()), at.getTime(), this.clock.now().getTime(), vector)
    })())
  }

  /** @inheritDoc */
  // oxlint-disable-next-line typescript/require-await -- async turns synchronous SQL failures into rejections
  override async resolveContradiction(
    resident: ResidentId,
    winnerFactId: FactId,
    loserFactIds: readonly FactId[],
    at: Date,
    actor: MemoryActor,
  ): Promise<void> {
    assertDate(at, 'resolution instant')
    this.store.resolveContradiction(resident, winnerFactId, loserFactIds, at.getTime(), actor, this.clock.now().getTime())
  }

  /** @inheritDoc */
  // oxlint-disable-next-line typescript/require-await -- async turns synchronous SQL failures into rejections
  override async listConsolidationRuns(
    resident: ResidentId,
    limit: number,
    scope?: MemoryScope | undefined,
  ): Promise<readonly ConsolidationRunRecord[]> {
    if (!Number.isSafeInteger(limit) || limit < 1) {
      throw new MemoryError(`memory: consolidation run limit must be a positive safe integer, got ${limit}`, 'MEMORY_INVALID_REQUEST')
    }
    return this.store.listConsolidationRuns(resident, limit, scope)
  }

  /** @inheritDoc */
  override async extractFromTurn(input: TurnExtractionInput): Promise<TurnExtractionResult> {
    return this.track(this.runTurnExtraction(input))
  }

  private async runTurnExtraction(input: TurnExtractionInput): Promise<TurnExtractionResult> {
    const signals = extractTurnSignals(input.userText, input.assistantText)
    const now = input.at ?? this.clock.now()
    const baseScope = input.scope ?? defaultScopeForResident(input.resident)
    const trust = input.trust ?? 'internal'
    const source = { session: input.session, seq: input.seq }
    const factIds: FactId[] = []
    const edgeIds: MemoryEdgeId[] = []
    const procedureIds: ProcedureId[] = []
    let skippedDuplicates = 0

    for (const candidate of signals.facts) {
      const targetScope: MemoryScope = candidate.suggestedLayer === 'global'
        ? { layer: 'global', id: baseScope.layer === 'global' ? baseScope.id : input.resident }
        : baseScope
      if (this.store.hasSimilarFactInScope(targetScope, candidate.statement, this.localEmbedder)) {
        skippedDuplicates += 1
        continue
      }
      const id = FactId(randomUUID())
      const vector = await this.embed(candidate.statement)
      this.store.insertFact(id, {
        resident: input.resident,
        scope: targetScope,
        kind: candidate.kind,
        statement: candidate.statement,
        entities: candidate.entities,
        ...(candidate.entity === undefined ? {} : { entity: candidate.entity }),
        ...(candidate.predicate === undefined ? {} : { predicate: candidate.predicate }),
        validFrom: now,
        source,
        trust,
        relations: candidate.relations,
      }, now.getTime(), vector)
      factIds.push(id)
      if (candidate.relations.length > 0) {
        const recentEdges = this.store.listEdges(input.resident, {
          scope: targetScope,
          includeInvalidated: false,
          limit: candidate.relations.length + 4,
        })
        for (const edge of recentEdges) {
          if (edge.factId === id) edgeIds.push(edge.id)
        }
      }
    }

    for (const proc of signals.procedures) {
      const existing = this.store.listProcedures(input.resident, { limit: 100 })
      if (existing.some(item => item.name.toLowerCase() === proc.name.toLowerCase())) {
        skippedDuplicates += 1
        continue
      }
      const procId = ProcedureId(randomUUID())
      this.store.insertProcedure(procId, {
        resident: input.resident,
        scope: baseScope,
        name: proc.name,
        skill: proc.skill,
        description: proc.description,
        source,
        trust,
      }, now.getTime())
      procedureIds.push(procId)
    }

    let episodeRecorded = false
    if (signals.episodeSummary !== undefined) {
      this.store.insertEpisode(randomUUID(), {
        resident: input.resident,
        scope: baseScope,
        session: input.session,
        fromSeq: input.seq,
        toSeq: input.seq,
        summary: signals.episodeSummary,
        commitments: signals.commitments,
        trust,
      }, now.getTime())
      episodeRecorded = true
    }

    return { factIds, edgeIds, procedureIds, episodeRecorded, skippedDuplicates }
  }

  private onSessionEvent(session: Session, event: SessionEvent): void {
    if (event.type !== 'turn/end' || event.data.reason.kind !== 'completed') return
    if (this.abort.signal.aborted) return
    const turn = event.data.turn
    const events = session.snapshotEvents()
    let userEvent: SessionEvent<'user/message'> | undefined
    let assistantEvent: SessionEvent<'assistant/message'> | undefined
    for (let i = events.length - 1; i >= 0; i -= 1) {
      const item = events[i]
      if (item === undefined) continue
      if (assistantEvent === undefined && item.type === 'assistant/message' && item.data.turn === turn) {
        assistantEvent = item
      } else if (userEvent === undefined && item.type === 'user/message') {
        userEvent = item
        if (assistantEvent !== undefined) break
      }
    }
    if (userEvent === undefined || assistantEvent === undefined || assistantEvent.data.interrupted) return
    // Never recursively extract from self-summary maintenance turns.
    if (userEvent.data.source.kind === 'resident-consolidation') return
    const userText = messagePlainText(userEvent.data.content)
    const assistantText = messagePlainText(assistantEvent.data.message.content)
    if (userText === '' && assistantText === '') return

    const task = (async () => {
      const link = this.ctx.get('residentMemory') as { residentOf(session: Session['id']): Promise<ResidentId | undefined> } | undefined
      const residentId = link === undefined ? undefined : await link.residentOf(session.id)
      if (this.abort.signal.aborted) return
      const resident = residentId ?? ResidentId(`session:${session.id}`)
      const scope: MemoryScope = residentId !== undefined
        ? { layer: 'agent', id: residentId }
        : { layer: 'session', id: session.id }
      await this.runTurnExtraction({
        resident,
        scope,
        session: session.id,
        seq: Number(event.seq),
        userText,
        assistantText,
        trust: 'internal',
        at: this.clock.now(),
      })
    })().catch((error: unknown) => {
      this.ctx.logger.warn(`memory-sqlite: automatic turn extraction failed: ${String(error)}`)
    })
    void this.track(task)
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
   * Replace the alias list of an entity.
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

  /** @inheritDoc */
  override maintain(request: MaintenanceRequest): Promise<MaintenanceReport> {
    return this.track(this.queueMaintenance(request, this.abort.signal))
  }

  private queueMaintenance(request: MaintenanceRequest, signal: AbortSignal): Promise<MaintenanceReport> {
    const { resident } = request
    const previous = this.maintenanceTails.get(resident) ?? Promise.resolve()
    const run = previous.then(() => this.maintainResident(request, signal))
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
    if (this.vectors.kind === 'local') {
      const vector = this.vectors.embedder.embedText(text)
      return vector === undefined ? undefined : { model: this.vectors.embedder.model, vector }
    }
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

  private async searchWithTrace(spec: RecallSpec, recordUse: boolean, tokenBudgetMax: number): Promise<RecallWithTraceResult> {
    const startedMs = performance.now()
    const scopes = resolveScopeChain(spec.resident, spec.scope, spec.scopes, spec.layers)
    const query = spec.text.trim() === '' ? undefined : await this.embed(spec.text)
    const plan: RecallPlan = {
      resident: spec.resident,
      scopes,
      ...(spec.kinds === undefined ? {} : { kinds: spec.kinds }),
      text: spec.text,
      asOf: spec.asOf.getTime(),
      recordedBy: spec.recordedBy.getTime(),
      trusts: TRUST_LEVELS.filter(level => isTrustAtLeast(level, spec.minTrust)),
      match: ftsQuery(spec.text),
      entityKeys: this.store.expandEntities(spec.resident, [...new Set(spec.entities.map(entityKey))]),
      query,
      minVectorSimilarity: this.vectors?.kind === 'local' ? LOCAL_VECTOR_MIN_SIMILARITY : 0,
      candidateLimit: this.config.candidateLimit,
      pprDamping: this.config.pprDamping,
      pprIterations: this.config.pprIterations,
    }
    const { candidates, seedEntities, pprHops } = this.store.candidates(plan)
    // MIN_VALUE keeps the divisor nonzero when no candidate has a positive rank, so such scores are 0.
    const maxRank = Math.max(Number.MIN_VALUE, ...candidates.map(candidate => candidate.rank))
    const breakdownById = new Map<FactId, RecallScoreBreakdown>()
    const items = candidates.map((candidate) => {
      const recency = recencyScore(candidate.fact.validFrom.getTime(), plan.asOf, this.config.recencyHalfLifeDays)
      const ftsNorm = candidate.rank / maxRank
      const relevance = blendRelevance({
        rank: candidate.rank,
        maxRank,
        similarity: candidate.similarity,
        recency,
        ppr: candidate.ppr,
        entityHit: candidate.entityHit,
        recallWeight: candidate.recallWeight,
      })
      const scored = scoreFact(candidate.fact, relevance, this.config.untrustedRecallWeight)
      const fallbackScope = defaultScopeForResident(spec.resident)
      breakdownById.set(scored.id, {
        factId: scored.id,
        statement: scored.statement,
        scopeLayer: scored.scope?.layer ?? fallbackScope.layer,
        scopeId: scored.scope?.id ?? fallbackScope.id,
        trust: scored.trust,
        ppr: roundTrace(candidate.ppr),
        fts: roundTrace(ftsNorm),
        vector: roundTrace(candidate.similarity),
        recency: roundTrace(recency),
        entityBonus: candidate.entityHit ? 1 : 0,
        trustWeight: scored.untrustedMarker ? this.config.untrustedRecallWeight : 1,
        total: roundTrace(scored.score),
      })
      return scored
    })
    const selected = selectRecall(items, spec)
    if (recordUse) this.store.markUsed(selected.map(item => item.id), this.clock.now().getTime())
    const scoreBreakdown: RecallScoreBreakdown[] = selected.flatMap((item) => {
      const entry = breakdownById.get(item.id)
      return entry === undefined ? [] : [entry]
    })
    const trace: RetrievalTrace = {
      query: spec.text,
      scopesSearched: scopes,
      seedEntities,
      pprHops,
      candidatesEvaluated: candidates.length,
      scoreBreakdown,
      contradictionsDetected: 0,
      tokenBudgetUsed: 0,
      tokenBudgetMax,
      durationMs: roundTrace(Math.max(0, performance.now() - startedMs)),
    }
    return { items: selected, trace }
  }

  private async compileBundle({ query, tokenBudget }: CompileSpec, includeProcedures: boolean): Promise<MemoryBundle> {
    const startedMs = performance.now()
    const asOf = query.asOf.getTime()
    const recordedBy = query.recordedBy.getTime()
    const trusts = TRUST_LEVELS.filter(level => isTrustAtLeast(level, query.minTrust))
    const scopes = resolveScopeChain(query.resident, query.scope, query.scopes, query.layers)
    const { items: facts, trace: recallTrace } = await this.searchWithTrace(query, false, tokenBudget)
    const candidates = this.store.episodeCandidates(scopes, recordedBy, trusts, ftsQuery(query.text), this.config.candidateLimit)
    const maxRank = Math.max(Number.MIN_VALUE, ...candidates.map(candidate => candidate.rank))
    const scored: MemoryEpisodeItem[] = candidates.map(({ rank, ...episode }) => ({
      ...episode,
      score: (rank / maxRank) * (episode.trust === 'untrusted' ? this.config.untrustedRecallWeight : 1),
      untrustedMarker: episode.trust === 'untrusted',
    }))
    const procCandidates = includeProcedures
      ? this.store.procedureCandidates(scopes, recordedBy, trusts, query.text, this.config.untrustedRecallWeight, query.limit)
      : []
    const procedures = selectProcedures(procCandidates, query.minTrust, query.limit)
    const keys = [...new Set(facts.flatMap(({ entity, predicate }) =>
      entity === undefined || predicate === undefined ? [] : [conflictKey(entity, predicate)]))]
    const bundle = packBundle({
      facts,
      groups: conflictingGroups(this.store.factsForConflictKeys(scopes, asOf, recordedBy, trusts, keys)),
      episodes: selectEpisodes(scored, query.minTrust, query.limit),
      ...(procedures.length > 0 ? { procedures } : {}),
      tokenBudget,
      charsPerToken: this.config.charsPerToken,
      untrustedWeight: this.config.untrustedRecallWeight,
    })
    if (query.recordUse) this.store.markUsed(bundle.facts.map(item => item.id), this.clock.now().getTime())
    const includedIds = new Set(bundle.facts.map(item => item.id))
    const trace: RetrievalTrace = {
      ...recallTrace,
      scoreBreakdown: recallTrace.scoreBreakdown.filter(entry => includedIds.has(entry.factId)),
      contradictionsDetected: bundle.contradictions.length,
      tokenBudgetUsed: bundle.tokens,
      tokenBudgetMax: tokenBudget,
      durationMs: roundTrace(Math.max(0, performance.now() - startedMs)),
    }
    return { ...bundle, trace }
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

function roundTrace(value: number): number {
  return Math.round(value * 10_000) / 10_000
}

export default SqliteMemory
