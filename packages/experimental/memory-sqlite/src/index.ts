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
  DEFAULT_MMR_LAMBDA, FactId, MemoryEdgeId, MemoryError, MemoryService, NotesSnapshotId, ProcedureId, ResidentId,
  TRUST_LEVELS, conflictingGroups, defaultScopeForResident, ebbinghausBoost, estimateTokens, extractSpaceIdFromCwd,
  formatActor, formatCompiledMemoryPrompt, isTrustAtLeast, packBundle, rerankWithMmr, resolveCanonicalMemoryScopes,
  resolveCompile, resolveRecallQuery, resolveScopeChain, rrfFuseScores, scoreFact, selectEpisodes, selectProcedures,
  selectRecall,
  type CompileOptions, type CompileQuery, type CompileSpec, type ConsolidationOptions, type ConsolidationReport,
  type ConsolidationRunRecord, type ConsolidationWindow, type MaintenanceReport, type MaintenanceRequest,
  type MemoryActor, type MemoryBackfillOptions, type MemoryBackfillResult, type MemoryBatchAction,
  type MemoryBatchResult, type MemoryBundle, type MemoryClientAcl, type MemoryClientAclUpdate,
  type MemoryClientAnalytics, type MemoryCommunity, type MemoryEdge, type MemoryEdgeQuery, type MemoryEdgeWrite,
  type MemoryEntityAlias, type MemoryEntitySummary, type MemoryEntitySummaryPatch, type MemoryEntitySummaryQuery,
  type MemoryEpisode, type MemoryEpisodeItem, type MemoryEpisodeQuery, type MemoryExtraction,
  type MemoryExtractionReceipt, type MemoryFact, type MemoryFactHistory, type MemoryFactUpdate,
  type MemoryForgetFilter, type MemoryGovernanceProposal, type MemoryGovernanceQuery,
  type MemoryGovernanceResolutionAction, type MemoryItem, type MemoryLifecycleEvent, type MemoryLifecycleQuery,
  type MemoryListQuery, type MemoryNotes, type MemoryPage, type MemoryPageRequest, type MemoryProcedure,
  type MemoryReconciliationOutcome, type MemoryScope, type MemoryScopeLayer, type MemoryWrite, type NotesReceipt,
  type NotesWrite, type ProcedureOutcome, type ProcedureQuery, type ProcedureWrite, type RecallQuery,
  type RecallScoreBreakdown, type RecallSpec, type RecallWithTraceResult, type RetrievalTrace,
  type TurnExtractionInput, type TurnExtractionResult,
} from '@moonweaveai/orsus-experimental-memory'
import type { Agent } from '@moonweaveai/orsus-agent'
import type { Session, SessionEvent } from '@moonweaveai/orsus-session'
import type {} from '@moonweaveai/orsus-system-prompt'
import { backfillWorkspaceMemory, type LiveSpaceBackfillReader } from './backfill.ts'
import { consolidationJob } from './consolidation-job.ts'
import { consolidateSummary, type ConsolidationSummaryConfig } from './consolidation-summary.ts'
import { MemorySqliteError } from './errors.ts'
import { isOpaqueIdentifier, sanitizeReadableText } from './extraction.ts'
import { HttpMemoryEmbedder } from './http-embedder.ts'
import {
  extractTurnWithLlm,
  resetLlmExtractionCircuitBreaker,
  synthesizeEntitySummaryWithLlm,
} from './llm-extraction.ts'
import { LOCAL_SEMANTIC_DIMENSIONS, LOCAL_VECTOR_MIN_SIMILARITY, LocalSemanticEmbedder } from './local-embedder.ts'
import { DEFAULT_PPR_DAMPING, DEFAULT_PPR_ITERATIONS } from './ppr.ts'
import { openMemoryDatabase, type JournalMode } from './schema.ts'
import { blendRelevance, conflictKey, entityKey, ftsQuery, recencyScore, unitVector } from './search.ts'
import { ConsolidationSchedule, nextOccurrence, systemClock, type CronRule, type MemoryClock } from './schedule.ts'
import { MemoryStore, type DecayPolicy, type RecallPlan, type StoredVector } from './store.ts'

export { detectMemoryCommunities, filterEdgesAsOf, rerankWithMmr, rrfFuseScores, weightedLabelPropagation } from '@moonweaveai/orsus-experimental-memory'
export { backfillWorkspaceMemory } from './backfill.ts'
export type { BackfillLogger, LiveSpaceBackfillReader, WorkspaceBackfillDeps } from './backfill.ts'
export type { ConsolidationSummaryConfig } from './consolidation-summary.ts'
export { MemorySqliteError } from './errors.ts'
export type { MemorySqliteErrorCode } from './errors.ts'
export { cleanEntityName, isOpaqueIdentifier, sanitizeReadableText, stripMarkdownFormatting, VALID_ENTITY_TYPES } from './extraction.ts'
export type {
  DocumentExtractionInput, DocumentSourceKind, ExtractedDocumentSignals, ExtractedEntityMention, ExtractedEntityType,
  ExtractedFactCandidate, ExtractedProcedureCandidate, ExtractedTurnSignals,
} from './extraction.ts'
export {
  LOCAL_SEMANTIC_DIMENSIONS, LOCAL_SEMANTIC_MODEL, LOCAL_VECTOR_MIN_SIMILARITY, LocalSemanticEmbedder,
} from './local-embedder.ts'
export { HttpMemoryEmbedder } from './http-embedder.ts'
export type { HttpEmbeddingConfig } from './http-embedder.ts'
export {
  extractDocumentWithLlm,
  extractTurnWithLlm,
  isLlmExtractionCircuitOpen,
  resetLlmExtractionCircuitBreaker,
  resolveLightweightLlmRoute,
  synthesizeEntitySummaryWithLlm,
} from './llm-extraction.ts'
export type {
  ExistingFactContext,
  LlmDocumentExtractionInput,
  LlmExtractedFact,
  LlmExtractionLogger,
  LlmExtractionOptions,
  LlmTurnExtractionInput,
  ResolvedLlmRoute,
} from './llm-extraction.ts'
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
  /** Optional OpenAI-compatible base URL enabling YAML-configured HTTP embeddings without custom code wiring. */
  baseUrl?: string
  /** Optional env variable carrying the bearer API key for `baseUrl` (defaults to `CANTILUNE_API_KEY`). */
  apiKeyEnv?: string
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
  /** Automatically inject budgeted 5-layer memories into live system-prompt assembly. Defaults to `true`. */
  injectIntoSystemPrompt?: boolean
  /** Token budget used for live prompt-compile memory injection. Defaults to `1200`. */
  promptMemoryTokenBudget?: number
  /** Minimum interval in milliseconds between lightweight idle-tick consolidations. Defaults to `300000` (5m). */
  idleConsolidationIntervalMs?: number
  /** Automatically backfill existing Space pages, Comms, Tasks, Goals, and Sessions on startup. Defaults to `true`. */
  autoBackfillOnStart?: boolean
  /** Subscribe to live workspace `space/changed` and `domain/changed` events for incremental sync. Defaults to `true`. */
  realtimeWorkspaceSync?: boolean
  /** Enable lightweight `ctx.llm` semantic distillation, denoising, reconciliation, and entity synthesis. Defaults to `true`. */
  llmExtraction?: boolean
  /** Optional explicit `provider/model` route for LLM extraction. */
  llmExtractionModel?: string
  /** Per-call timeout in milliseconds for LLM semantic distillation calls. Defaults to `20000`. */
  llmExtractionTimeoutMs?: number
  /** Maximum concurrent LLM distillation requests during workspace backfill. Defaults to `4`. */
  llmBackfillConcurrency?: number
  /** Maximum un-watermarked workspace sources distilled by the LLM per backfill pass. Defaults to `60`. */
  llmBackfillMaxSources?: number
  /** Maximum entities receiving Zep narrative LLM summary synthesis per backfill pass. Defaults to `20`. */
  llmEntitySynthesisLimit?: number
  /** MMR relevance-vs-diversity trade-off parameter in `[0, 1]`. Defaults to `0.7`. */
  mmrLambda?: number
}

interface ResolvedConfig {
  readonly dshHome: string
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
  readonly injectIntoSystemPrompt: boolean
  readonly promptMemoryTokenBudget: number
  readonly idleConsolidationIntervalMs: number
  readonly autoBackfillOnStart: boolean
  readonly realtimeWorkspaceSync: boolean
  readonly llmExtraction: boolean
  readonly llmExtractionModel: string | undefined
  readonly llmExtractionTimeoutMs: number
  readonly llmBackfillConcurrency: number
  readonly llmBackfillMaxSources: number
  readonly llmEntitySynthesisLimit: number
  readonly mmrLambda: number
}

function resolveConfig(config: Config): ResolvedConfig {
  const path = config.path ?? DEFAULT_MEMORY_PATH
  const dshHome = resolveDshHome(config.dshHome)
  return {
    dshHome,
    location: path === ':memory:' || isAbsolute(path) ? path : join(dshHome, path),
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
    injectIntoSystemPrompt: config.injectIntoSystemPrompt ?? true,
    promptMemoryTokenBudget: config.promptMemoryTokenBudget ?? 1200,
    idleConsolidationIntervalMs: config.idleConsolidationIntervalMs ?? 300_000,
    autoBackfillOnStart: config.autoBackfillOnStart ?? true,
    realtimeWorkspaceSync: config.realtimeWorkspaceSync ?? true,
    llmExtraction: config.llmExtraction ?? true,
    llmExtractionModel: config.llmExtractionModel,
    llmExtractionTimeoutMs: config.llmExtractionTimeoutMs ?? 20_000,
    llmBackfillConcurrency: config.llmBackfillConcurrency ?? 4,
    llmBackfillMaxSources: config.llmBackfillMaxSources ?? 60,
    llmEntitySynthesisLimit: config.llmEntitySynthesisLimit ?? 20,
    mmrLambda: config.mmrLambda ?? DEFAULT_MMR_LAMBDA,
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
      z.object({
        model: z.string().min(1).required(),
        dimensions: z.number().step(1).min(1).required(),
        baseUrl: z.string(),
        apiKeyEnv: z.string(),
      }),
      z.const(undefined),
    ]),
    localSemanticEmbedding: z.boolean().default(true),
    localEmbeddingDimensions: z.number().step(1).min(16).default(LOCAL_SEMANTIC_DIMENSIONS),
    pprDamping: z.number().min(0.05).max(0.99).default(DEFAULT_PPR_DAMPING),
    pprIterations: z.number().step(1).min(1).max(100).default(DEFAULT_PPR_ITERATIONS),
    autoExtractOnTurnEnd: z.boolean().default(true),
    injectIntoSystemPrompt: z.boolean().default(true),
    promptMemoryTokenBudget: z.number().step(1).min(64).default(1200),
    idleConsolidationIntervalMs: z.number().step(1).min(1000).default(300_000),
    autoBackfillOnStart: z.boolean().default(true),
    realtimeWorkspaceSync: z.boolean().default(true),
    llmExtraction: z.boolean().default(true),
    llmExtractionModel: z.string(),
    llmExtractionTimeoutMs: z.number().step(1).min(1000).max(120_000).default(20_000),
    llmBackfillConcurrency: z.number().step(1).min(1).max(16).default(4),
    llmBackfillMaxSources: z.number().step(1).min(1).max(500).default(60),
    llmEntitySynthesisLimit: z.number().step(1).min(0).max(200).default(20),
    mmrLambda: z.number().min(0).max(1).default(DEFAULT_MMR_LAMBDA),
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
  private lastIdleConsolidationMs = 0
  private activeBackfill: Promise<MemoryBackfillResult> | undefined
  private realtimeSyncTimer: ReturnType<typeof setTimeout> | undefined
  private adapterReadyBackfillTimer: ReturnType<typeof setTimeout> | undefined
  private backfillCompletedWithLlm = false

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
      const resolvedEmbedder = options.embedder
        ?? (embedding.baseUrl !== undefined && embedding.baseUrl.trim() !== ''
          ? new HttpMemoryEmbedder({ baseUrl: embedding.baseUrl, apiKeyEnv: embedding.apiKeyEnv })
          : undefined)
      if (resolvedEmbedder === undefined) {
        throw new MemorySqliteError(
          `memory-sqlite: embedding route "${embedding.model}" is configured but no embedder was supplied; remove \`embedding\` or construct the provider with an embedder`,
          'MEMORY_SQLITE_EMBEDDER_MISSING',
        )
      }
      this.vectors = { kind: 'external', config: embedding, embedder: resolvedEmbedder }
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
    if (this.config.injectIntoSystemPrompt) {
      ctx.on('system-prompt/assemble', async (assembly, request, next) => {
        if (!this.abort.signal.aborted && !assembly.contexts.some(entry => entry.name === 'memory:layered')) {
          try {
            const memoryText = await this.compilePromptMemoryForAssembly(request)
            if (memoryText !== '') {
              assembly.contexts.push({
                name: 'memory:layered',
                text: memoryText,
                interpolate: false,
              })
            }
          } catch (error: unknown) {
            this.ctx.logger.warn(`memory-sqlite: live prompt memory compilation failed: ${String(error)}`)
          }
        }
        return next()
      })
    }
    if (this.config.mode === 'nightly') {
      (ctx as { on(event: string, listener: () => void): () => void }).on('heartbeat/tick', () => {
        this.maybeTriggerIdleConsolidation()
      })
    }
    if (this.config.realtimeWorkspaceSync && this.config.location !== ':memory:') {
      const scheduleSync = (): void => {
        if (this.abort.signal.aborted) return
        if (this.realtimeSyncTimer !== undefined) clearTimeout(this.realtimeSyncTimer)
        this.realtimeSyncTimer = setTimeout(() => {
          this.realtimeSyncTimer = undefined
          if (this.abort.signal.aborted) return
          void this.backfillWorkspaceMemory().catch((error: unknown) => {
            if (!this.abort.signal.aborted) {
              this.ctx.logger.warn(`memory-sqlite: incremental workspace sync failed: ${String(error)}`)
            }
          })
        }, 2_500)
      }
      const bus = ctx as { on(event: string, listener: (...args: unknown[]) => void): () => void }
      bus.on('space/changed', () => { scheduleSync() })
      bus.on('domain/changed', (event: unknown) => {
        const rawDomain = typeof event === 'object' && event !== null && 'domain' in event
          ? (event as { readonly domain?: unknown }).domain
          : undefined
        const domainName = typeof rawDomain === 'string' ? rawDomain : ''
        if (
          domainName === 'space'
          || domainName === 'chat'
          || domainName === 'workspace-work'
          || domainName === 'objective'
        ) {
          scheduleSync()
        }
      })
    }
    if (this.config.llmExtraction) {
      const llmBus = ctx as { on(event: string, listener: () => void): () => void }
      llmBus.on('llm/adapters-updated', () => {
        resetLlmExtractionCircuitBreaker(this.ctx)
        if (
          this.abort.signal.aborted
          || !this.config.autoBackfillOnStart
          || this.config.location === ':memory:'
          || this.backfillCompletedWithLlm
        ) {
          return
        }
        if (this.adapterReadyBackfillTimer !== undefined) clearTimeout(this.adapterReadyBackfillTimer)
        this.adapterReadyBackfillTimer = setTimeout(() => {
          this.adapterReadyBackfillTimer = undefined
          if (this.abort.signal.aborted || this.backfillCompletedWithLlm) return
          void this.backfillWorkspaceMemory().catch((error: unknown) => {
            if (!this.abort.signal.aborted) {
              this.ctx.logger.warn(`memory-sqlite: adapter-ready LLM backfill failed: ${String(error)}`)
            }
          })
        }, 1_500)
      })
    }
    ctx.effect(() => async () => {
      this.abort.abort()
      if (this.realtimeSyncTimer !== undefined) {
        clearTimeout(this.realtimeSyncTimer)
        this.realtimeSyncTimer = undefined
      }
      if (this.adapterReadyBackfillTimer !== undefined) {
        clearTimeout(this.adapterReadyBackfillTimer)
        this.adapterReadyBackfillTimer = undefined
      }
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
    if (this.config.autoBackfillOnStart && this.config.location !== ':memory:') {
      setImmediate(() => {
        if (this.abort.signal.aborted) return
        void this.backfillWorkspaceMemory().catch((error: unknown) => {
          if (!this.abort.signal.aborted) {
            this.ctx.logger.warn(`memory-sqlite: startup workspace backfill failed: ${String(error)}`)
          }
        })
      })
    }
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
    this.assertClientWriteAllowed(write.clientId, write.scope?.layer)
    return this.track(this.insert(write))
  }

  /** @inheritDoc */
  override async recordFact(write: MemoryWrite): Promise<MemoryReconciliationOutcome> {
    assertDate(write.validFrom, 'validFrom')
    this.assertClientWriteAllowed(write.clientId, write.scope?.layer)
    return this.track((async () => {
      const vector = write.retract === true ? undefined : await this.embed(write.statement)
      return this.store.reconcileFact(FactId(randomUUID()), write, this.clock.now().getTime(), vector, this.localEmbedder)
    })())
  }

  private assertClientWriteAllowed(clientId: string | undefined, layer: MemoryScopeLayer | undefined): void {
    if (clientId === undefined) return
    const acl = this.store.getClientAcl(clientId)
    if (acl === undefined) return
    if (acl.paused || !acl.canWrite) {
      throw new MemoryError(`memory: client "${acl.clientId}" is not allowed to write memories`, 'MEMORY_FORBIDDEN')
    }
    if (layer !== undefined && acl.allowedLayers !== undefined && !acl.allowedLayers.includes(layer)) {
      throw new MemoryError(`memory: client "${acl.clientId}" cannot write to layer "${layer}"`, 'MEMORY_FORBIDDEN')
    }
  }

  /** @inheritDoc */
  // oxlint-disable-next-line typescript/require-await -- async turns synchronous SQL failures into rejections
  override async pauseFact(
    resident: ResidentId,
    fact: FactId,
    paused: boolean,
    clientId?: string,
  ): Promise<void> {
    this.store.pauseFact(resident, fact, paused, clientId, this.clock.now().getTime())
  }

  /** @inheritDoc */
  // oxlint-disable-next-line typescript/require-await -- async turns synchronous SQL failures into rejections
  override async listLifecycleEvents(query: MemoryLifecycleQuery): Promise<readonly MemoryLifecycleEvent[]> {
    if (!Number.isSafeInteger(query.limit) || query.limit < 1) {
      throw new MemoryError(`memory: lifecycle event limit must be a positive safe integer, got ${query.limit}`, 'MEMORY_INVALID_REQUEST')
    }
    return this.store.listLifecycleEvents(query)
  }

  /** @inheritDoc */
  // oxlint-disable-next-line typescript/require-await -- async turns synchronous SQL failures into rejections
  override async getClientAccessAnalytics(
    query?: Omit<MemoryLifecycleQuery, 'limit' | 'operation'>,
  ): Promise<readonly MemoryClientAnalytics[]> {
    return this.store.getClientAccessAnalytics(query)
  }

  /** @inheritDoc */
  // oxlint-disable-next-line typescript/require-await -- async turns synchronous SQL failures into rejections
  override async listGovernanceProposals(query: MemoryGovernanceQuery): Promise<readonly MemoryGovernanceProposal[]> {
    if (!Number.isSafeInteger(query.limit) || query.limit < 1) {
      throw new MemoryError(`memory: governance proposal limit must be a positive safe integer, got ${query.limit}`, 'MEMORY_INVALID_REQUEST')
    }
    return this.store.listGovernanceProposals(query)
  }

  /** @inheritDoc */
  override async resolveGovernanceProposal(
    resident: ResidentId,
    proposalId: string,
    action: MemoryGovernanceResolutionAction,
    actor: MemoryActor,
    at: Date,
  ): Promise<FactId | undefined> {
    assertDate(at, 'governance resolution instant')
    return this.track((async () => {
      const proposal = this.store.getGovernanceProposal(proposalId)
      const vector = action === 'approve' && proposal?.candidateStatement !== undefined && proposal.kind !== 'deletion-request'
        ? await this.embed(proposal.candidateStatement)
        : undefined
      return this.store.resolveGovernanceProposal(
        resident,
        proposalId,
        action,
        actor,
        at.getTime(),
        this.clock.now().getTime(),
        FactId(randomUUID()),
        vector,
      )
    })())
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
    options?: ConsolidationOptions,
  ): Promise<ConsolidationReport> {
    return await this.track(this.consolidateResident(resident, window, this.abort.signal, options))
  }

  private async consolidateResident(
    resident: ResidentId,
    window: ConsolidationWindow,
    signal: AbortSignal,
    options?: ConsolidationOptions,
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
      const existing = this.store.getFactById(fact)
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
    scope?: MemoryScope,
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
    const now = input.at ?? this.clock.now()
    const canonical = resolveCanonicalMemoryScopes({
      principalId: input.principalId,
      spaceId: input.spaceId ?? (input.scope?.layer === 'space' ? input.scope.id : undefined),
      projectId: input.projectId ?? (input.scope?.layer === 'project' ? input.scope.id : undefined),
      residentId: input.scope?.layer === 'agent'
        ? input.scope.id
        : (String(input.resident).startsWith('session:') ? undefined : input.resident),
      sessionId: String(input.session),
      cwd: input.cwd,
    })
    const baseScope = input.scope ?? canonical.defaultWriteScope
    const trust = input.trust ?? 'internal'
    const source = { session: input.session, seq: input.seq }

    let signals = undefined
    if (this.config.llmExtraction && !this.abort.signal.aborted) {
      const existing = this.store.listFacts(
        { resident: input.resident, scopes: canonical.readScopes, includeArchived: false, limit: 20 },
        now.getTime(),
      ).facts.map(f => ({ id: f.id, statement: f.statement, entities: f.entities }))
      signals = await extractTurnWithLlm(this.ctx, {
        userText: input.userText,
        assistantText: input.assistantText,
        nowIso: now.toISOString(),
        existingFacts: existing,
        model: this.config.llmExtractionModel,
        timeoutMs: this.config.llmExtractionTimeoutMs,
        signal: this.abort.signal,
        logger: this.ctx.logger,
      })
    }

    // When no LLM route is available or LLM extraction is disabled, never fabricate regex facts;
    // record only a clean episodic trace when the turn contains readable text.
    if (signals === undefined) {
      const userSnippet = sanitizeReadableText(input.userText).slice(0, 140)
      const assistantSnippet = sanitizeReadableText(input.assistantText).slice(0, 140)
      const episodeExcerpt = [userSnippet, assistantSnippet].filter(s => s.length > 0).join(' -> ').slice(0, 260)
      let episodeRecorded = false
      if (episodeExcerpt.length >= 12) {
        this.store.insertEpisode(randomUUID(), {
          resident: input.resident,
          scope: baseScope,
          session: input.session,
          fromSeq: input.seq,
          toSeq: input.seq,
          summary: episodeExcerpt,
          commitments: [],
          trust,
        }, now.getTime())
        episodeRecorded = true
      }
      return {
        factIds: [],
        edgeIds: [],
        procedureIds: [],
        episodeRecorded,
        skippedDuplicates: 0,
        operations: [],
      }
    }

    const factIds: FactId[] = []
    const edgeIds: MemoryEdgeId[] = []
    const procedureIds: ProcedureId[] = []
    const operations: MemoryReconciliationOutcome[] = []
    const governanceProposalIds: string[] = []
    const touchedEntities = new Map<string, { readonly scopeId: string; readonly name: string; readonly type?: string }>()
    let skippedDuplicates = 0

    for (const candidate of signals.facts) {
      const targetScope: MemoryScope = candidate.suggestedLayer === undefined
        ? baseScope
        : candidate.suggestedLayer === 'global'
          ? { layer: 'global', id: baseScope.layer === 'global' ? baseScope.id : canonical.globalId }
          : candidate.suggestedLayer === 'space'
            ? (canonical.spaceId !== undefined ? canonical.writeScopes.space : baseScope)
            : candidate.suggestedLayer === 'project'
              ? (canonical.projectId !== undefined ? canonical.writeScopes.project : baseScope)
              : candidate.suggestedLayer === 'agent'
                ? (canonical.residentId !== undefined ? canonical.writeScopes.agent : baseScope)
                : canonical.writeScopes.session

      const candidateValidFrom = candidate.validFromIso !== undefined
        ? new Date(candidate.validFromIso)
        : now
      const effectiveValidFrom = Number.isNaN(candidateValidFrom.getTime()) ? now : candidateValidFrom

      const writePayload: MemoryWrite = {
        resident: input.resident,
        scope: targetScope,
        kind: candidate.kind,
        statement: candidate.statement,
        entities: candidate.entities,
        ...(candidate.entity === undefined ? {} : { entity: candidate.entity }),
        ...(candidate.predicate === undefined ? {} : { predicate: candidate.predicate }),
        validFrom: effectiveValidFrom,
        source,
        trust,
        relations: candidate.relations,
        metadata: { distiller: 'llm' },
        ...(input.clientId === undefined ? {} : { clientId: input.clientId }),
        ...(canonical.spaceId === undefined ? {} : { spaceId: canonical.spaceId }),
        ...(candidate.retract === true ? { retract: true } : {}),
        ...(candidate.targetFactId === undefined ? {} : { supersedes: FactId(candidate.targetFactId) }),
      }

      const id = FactId(randomUUID())
      const vector = candidate.retract === true ? undefined : await this.embed(candidate.statement)
      const outcome = this.store.reconcileFact(id, writePayload, now.getTime(), vector, this.localEmbedder)
      operations.push(outcome)
      if (outcome.governanceProposalId !== undefined) {
        governanceProposalIds.push(outcome.governanceProposalId)
      }
      if (outcome.operation === 'NOOP') {
        skippedDuplicates += 1
        continue
      }
      if (outcome.operation === 'DELETE') {
        continue
      }
      if (outcome.factId !== undefined) {
        factIds.push(outcome.factId)
        for (const ent of candidate.entities) {
          if (!isOpaqueIdentifier(ent)) {
            touchedEntities.set(`${targetScope.id}\0${ent.toLowerCase()}`, { scopeId: targetScope.id, name: ent })
          }
        }
        if (candidate.relations.length > 0) {
          const recentEdges = this.store.listEdges(input.resident, {
            scope: targetScope,
            includeInvalidated: false,
            limit: candidate.relations.length + 4,
          })
          for (const edge of recentEdges) {
            if (edge.factId === outcome.factId) edgeIds.push(edge.id)
          }
        }
      }
    }

    const summaryScopeId = canonical.spaceId ?? baseScope.id
    const nowIso = now.toISOString()
    for (const mention of signals.entityMentions) {
      if (isOpaqueIdentifier(mention.name)) continue
      const cleanContext = sanitizeReadableText(mention.context)
      if (cleanContext.length === 0) continue
      this.store.upsertEntitySummary(summaryScopeId, mention.name, mention.type, cleanContext, nowIso)
      touchedEntities.set(`${summaryScopeId}\0${mention.name.toLowerCase()}`, {
        scopeId: summaryScopeId,
        name: mention.name,
        type: mention.type,
      })
    }

    // Refresh Zep entity narrative profiles for up to 3 entities updated in this turn with >= 2 active facts.
    if (this.config.llmEntitySynthesisLimit > 0 && !this.abort.signal.aborted) {
      let synthesized = 0
      for (const target of touchedEntities.values()) {
        if (synthesized >= Math.min(3, this.config.llmEntitySynthesisLimit)) break
        const activeStatements = this.store.getEntityActiveStatements(target.scopeId, target.name, 12)
        if (activeStatements.length < 2) continue
        synthesized += 1
        const profile = await synthesizeEntitySummaryWithLlm(this.ctx, target.name, activeStatements, {
          model: this.config.llmExtractionModel,
          timeoutMs: this.config.llmExtractionTimeoutMs,
          signal: this.abort.signal,
          logger: this.ctx.logger,
        })
        if (profile !== undefined) {
          this.store.setSynthesizedEntitySummary(target.scopeId, target.name, target.type, profile, nowIso)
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

    return {
      factIds,
      edgeIds,
      procedureIds,
      episodeRecorded,
      skippedDuplicates,
      operations,
      ...(governanceProposalIds.length > 0 ? { governanceProposalIds } : {}),
    }
  }

  /** @inheritDoc */
  // oxlint-disable-next-line typescript/require-await -- async turns synchronous SQL failures into rejections
  override async listEntitySummaries(query?: MemoryEntitySummaryQuery): Promise<readonly MemoryEntitySummary[]> {
    return this.store.listEntitySummaries(query)
  }

  /** @inheritDoc */
  // oxlint-disable-next-line typescript/require-await -- async turns synchronous SQL failures into rejections
  override async hasIngestionWatermarks(): Promise<boolean> {
    return this.config.llmExtraction
      ? this.store.countLlmWatermarks() > 0
      : this.store.countWatermarks() > 0
  }

  /** @inheritDoc */
  // oxlint-disable-next-line typescript/require-await -- async turns synchronous SQL failures into rejections
  override async getFactHistory(resident: ResidentId, factId: FactId, scopes?: readonly MemoryScope[]): Promise<MemoryFactHistory> {
    return this.store.getFactHistory(resident, factId, scopes)
  }

  /** @inheritDoc */
  override async batchMutateFacts(
    resident: ResidentId,
    factIds: readonly FactId[],
    action: MemoryBatchAction,
    actor: MemoryActor,
    at: Date,
    reason?: string,
  ): Promise<MemoryBatchResult> {
    assertDate(at, 'batch mutation instant')
    return super.batchMutateFacts(resident, factIds, action, actor, at, reason)
  }

  /** @inheritDoc */
  // oxlint-disable-next-line typescript/require-await -- async turns synchronous SQL failures into rejections
  override async forgetByFilter(
    resident: ResidentId,
    filter: MemoryForgetFilter,
    actor: MemoryActor,
    at: Date,
  ): Promise<number> {
    assertDate(at, 'selective forget instant')
    return this.store.forgetByFilter(resident, filter, formatActor(actor), at.getTime(), this.clock.now().getTime())
  }

  /** @inheritDoc */
  // oxlint-disable-next-line typescript/require-await -- async turns synchronous SQL failures into rejections
  override async mergeEntities(
    scopeId: string,
    canonicalName: string,
    aliasNames: readonly string[],
  ): Promise<number> {
    return this.store.mergeEntities(scopeId, canonicalName, aliasNames, this.clock.now().toISOString())
  }

  /** @inheritDoc */
  // oxlint-disable-next-line typescript/require-await -- async turns synchronous SQL failures into rejections
  override async listEntityAliases(scopeId: string): Promise<readonly MemoryEntityAlias[]> {
    return this.store.listEntityAliases(scopeId)
  }

  /** @inheritDoc */
  // oxlint-disable-next-line typescript/require-await -- async turns synchronous SQL failures into rejections
  override async updateEntitySummary(
    scopeId: string,
    entityName: string,
    patch: MemoryEntitySummaryPatch,
  ): Promise<MemoryEntitySummary> {
    return this.store.updateEntitySummary(scopeId, entityName, patch, this.clock.now().toISOString())
  }

  /** @inheritDoc */
  // oxlint-disable-next-line typescript/require-await -- async turns synchronous SQL failures into rejections
  override async invalidateEdge(
    resident: ResidentId,
    edgeId: MemoryEdgeId,
    at: Date,
    _reason?: string,
    scopes?: readonly MemoryScope[],
  ): Promise<void> {
    assertDate(at, 'edge invalidation instant')
    this.store.invalidateEdge(edgeId, at.getTime(), this.clock.now().getTime(), scopes ?? resolveScopeChain(resident))
  }

  /** @inheritDoc */
  // oxlint-disable-next-line typescript/require-await -- async turns synchronous SQL failures into rejections
  override async listClientAcls(): Promise<readonly MemoryClientAcl[]> {
    return this.store.listClientAcls()
  }

  /** @inheritDoc */
  // oxlint-disable-next-line typescript/require-await -- async turns synchronous SQL failures into rejections
  override async setClientAcl(clientId: string, update: MemoryClientAclUpdate): Promise<MemoryClientAcl> {
    return this.store.setClientAcl(clientId, update, this.clock.now().toISOString())
  }

  /**
   * List persisted semantic community clusters.
   * @param scopeKeyFilter - optional scope key restricting returned communities.
   * @returns stored semantic community summaries.
   */
  // oxlint-disable-next-line typescript/require-await -- async turns synchronous SQL failures into rejections
  override async listCommunities(scopeKeyFilter?: string): Promise<readonly MemoryCommunity[]> {
    return this.store.listCommunities(scopeKeyFilter)
  }

  /** @inheritDoc */
  override async backfillWorkspaceMemory(options: MemoryBackfillOptions = {}): Promise<MemoryBackfillResult> {
    if (this.abort.signal.aborted) {
      return {
        processedSources: 0,
        ingestedFacts: 0,
        ingestedEdges: 0,
        ingestedEpisodes: 0,
        updatedEntities: 0,
        skippedWatermarks: 0,
      }
    }
    if (this.activeBackfill !== undefined) return this.activeBackfill
    const primarySpaceId = options.spaceId ?? this.resolvePrimarySpaceId()
    const principalId = this.resolveOwnerPrincipalId(options.principalId, primarySpaceId)
    const run = this.track(backfillWorkspaceMemory({
      store: this.store,
      dshHome: this.config.dshHome,
      embed: text => this.embed(text),
      localEmbedder: this.localEmbedder,
      now: () => this.clock.now(),
      signal: this.abort.signal,
      logger: this.ctx.logger,
      ctx: this.ctx,
      llmExtraction: this.config.llmExtraction,
      llmExtractionModel: this.config.llmExtractionModel,
      llmExtractionTimeoutMs: this.config.llmExtractionTimeoutMs,
      llmConcurrency: this.config.llmBackfillConcurrency,
      llmMaxSources: this.config.llmBackfillMaxSources,
      llmEntitySynthesisLimit: this.config.llmEntitySynthesisLimit,
      liveSpaceReader: this.buildLiveSpaceReader(),
    }, {
      ...options,
      ...(primarySpaceId === undefined ? {} : { spaceId: primarySpaceId }),
      ...(principalId === undefined ? {} : { principalId }),
    })).then((result) => {
      if (result.processedSources > 0 || result.skippedWatermarks > 0) {
        this.backfillCompletedWithLlm = true
      }
      return result
    }).finally(() => {
      this.activeBackfill = undefined
    })
    this.activeBackfill = run
    return run
  }

  private buildLiveSpaceReader(): LiveSpaceBackfillReader | undefined {
    const registry = readSpaceRegistryService(this.ctx)
    if (registry === undefined || typeof registry.listSpaces !== 'function' || typeof registry.listPages !== 'function') {
      return undefined
    }
    return {
      listSpaces: () => (registry.listSpaces?.() ?? []).map(space => ({ id: space.id, title: space.title })),
      listPages: spaceId => (registry.listPages?.(spaceId) ?? []).map(page => ({
        id: page.id,
        spaceId: page.spaceId,
        title: page.title,
        kind: page.kind,
        lifecycle: page.lifecycle,
        headRevisionId: page.headRevisionId,
        updatedAt: page.updatedAt,
      })),
      getRevisionText: (pageId, revisionId) => {
        const rev = registry.getRevision?.(pageId, revisionId) ?? registry.resolveReadableRevision?.(pageId, 'owner', revisionId)
        return typeof rev?.text === 'string' ? rev.text : undefined
      },
    }
  }

  private resolvePrimarySpaceId(): string | undefined {
    const registry = readSpaceRegistryService(this.ctx)
    const spaces = registry?.listSpaces?.()
    if (spaces === undefined || spaces.length === 0) return undefined
    const active = spaces.find(space => space.archived !== true && space.lifecycle !== 'archived')
    const chosen = active ?? spaces[0]
    return typeof chosen?.id === 'string' && chosen.id.trim().length > 0 ? chosen.id.trim() : undefined
  }

  private resolveOwnerPrincipalId(explicitPrincipal: string | undefined, spaceId: string | undefined): string | undefined {
    const cleaned = explicitPrincipal?.trim()
    if (cleaned !== undefined && cleaned.length > 0 && cleaned !== 'default') return cleaned
    if (spaceId === undefined) return cleaned
    const registry = readSpaceRegistryService(this.ctx)
    const members = registry?.listMembers?.(spaceId)
    const owner = members?.find(m => m.status === 'active' && m.role === 'owner')
      ?? members?.find(m => m.status === 'active')
    return typeof owner?.principalId === 'string' && owner.principalId.trim().length > 0
      ? owner.principalId.trim()
      : cleaned
  }

  private resolveSessionSpaceId(session: Session): string | undefined {
    const registry = readSpaceRegistryService(this.ctx)
    const bound = registry?.sessionBindingForSession?.(String(session.id))?.spaceId
    if (typeof bound === 'string' && bound.trim().length > 0) return bound.trim()
    const meta = (session as { readonly meta?: { readonly cwd?: string; readonly spaceId?: string } }).meta
    if (typeof meta?.spaceId === 'string' && meta.spaceId.trim().length > 0) return meta.spaceId.trim()
    const cwd = typeof meta?.cwd === 'string' ? meta.cwd : undefined
    const fromCwd = extractSpaceIdFromCwd(cwd)
    if (fromCwd !== undefined) return fromCwd
    if (cwd !== undefined && registry?.listSpaces !== undefined) {
      const wsRegistry = readWorkspaceRegistryService(this.ctx)
      const spaces = registry.listSpaces()
      for (const space of spaces) {
        if (space.mountWorkspaceId == null) continue
        const ws = wsRegistry?.get?.(space.mountWorkspaceId)
        const rootPath = ws?.path ?? ws?.rootPath
        if (typeof rootPath === 'string' && rootPath.length > 0 && cwd.startsWith(rootPath)) {
          return space.id
        }
      }
    }
    return this.resolvePrimarySpaceId()
  }

  private sessionCwd(session: Session): string | undefined {
    const meta = (session as { readonly meta?: { readonly cwd?: string } }).meta
    return typeof meta?.cwd === 'string' ? meta.cwd : undefined
  }

  private latestTurnQueryForSession(session: Session, agent: Agent | undefined): {
    readonly query: string
    readonly principalId?: string | undefined
    readonly isConsolidation: boolean
  } {
    if (agent !== undefined) {
      for (let i = agent.inbox.nextTurn.length - 1; i >= 0; i -= 1) {
        const msg = agent.inbox.nextTurn[i]
        if (msg === undefined) continue
        const source = msg.source as { readonly kind?: string; readonly principal?: string } | undefined
        if (source?.kind === 'resident-consolidation') {
          return { query: '', isConsolidation: true }
        }
        const text = messagePlainText(msg.content)
        if (text !== '') {
          return {
            query: text,
            ...(typeof source?.principal === 'string' ? { principalId: source.principal } : {}),
            isConsolidation: false,
          }
        }
      }
    }
    // oxlint-disable-next-line typescript/no-deprecated -- synchronous turn-query inspection during prompt assembly
    const events = session.snapshotEvents()
    for (let i = events.length - 1; i >= 0; i -= 1) {
      const event = events[i]
      if (event === undefined || event.type !== 'user/message') continue
      const source = event.data.source as { readonly kind?: string; readonly principal?: string }
      if (source.kind === 'runtime-context') continue
      if (source.kind === 'resident-consolidation' || source.kind === 'resident-extraction') {
        return { query: '', isConsolidation: true }
      }
      const text = messagePlainText(event.data.content)
      if (text !== '') {
        return {
          query: text,
          ...(typeof source.principal === 'string' ? { principalId: source.principal } : {}),
          isConsolidation: false,
        }
      }
    }
    return { query: '', isConsolidation: false }
  }

  private async compilePromptMemoryForAssembly(request: {
    readonly agent?: Agent | undefined
    readonly session?: Session | undefined
  }): Promise<string> {
    const agent = request.agent
    const session = request.session ?? agent?.session
    if (session === undefined) return ''
    const turnInfo = this.latestTurnQueryForSession(session, agent)
    if (turnInfo.isConsolidation || turnInfo.query === '') return ''
    const link = this.ctx.get('residentMemory') as { residentOf(sessionId: Session['id']): Promise<ResidentId | undefined> } | undefined
    const residentId = link === undefined ? undefined : await link.residentOf(session.id)
    const spaceId = this.resolveSessionSpaceId(session)
    const principalId = this.resolveOwnerPrincipalId(turnInfo.principalId, spaceId)
    const cwd = this.sessionCwd(session)
    const bundle = await this.compileLayered({
      principalId,
      spaceId,
      primarySpaceId: this.resolvePrimarySpaceId(),
      residentId,
      sessionId: String(session.id),
      cwd,
      query: turnInfo.query,
      limit: 12,
      tokenBudget: this.config.promptMemoryTokenBudget,
      recordUse: false,
      includeProcedures: true,
    })
    return formatCompiledMemoryPrompt(bundle)
  }

  private onSessionEvent(session: Session, event: SessionEvent): void {
    if (event.type !== 'turn/end' || event.data.reason.kind !== 'completed') return
    if (this.abort.signal.aborted) return
    const turn = event.data.turn
    // oxlint-disable-next-line typescript/no-deprecated -- synchronous turn-end extraction reads committed turn events
    const events = session.snapshotEvents()
    let userEvent: SessionEvent<'user/message'> | undefined
    let assistantEvent: SessionEvent<'assistant/message'> | undefined
    for (let i = events.length - 1; i >= 0; i -= 1) {
      const item = events[i]
      if (item === undefined) continue
      if (assistantEvent === undefined && item.type === 'assistant/message' && item.data.turn === turn) {
        assistantEvent = item
      } else if (userEvent === undefined && item.type === 'user/message') {
        if (item.data.source.kind === 'runtime-context') continue
        userEvent = item
        if (assistantEvent !== undefined) break
      }
    }
    if (userEvent === undefined || assistantEvent === undefined || assistantEvent.data.interrupted) return
    // Never recursively extract from resident maintenance turns.
    if (
      userEvent.data.source.kind === 'resident-consolidation'
      || userEvent.data.source.kind === 'resident-extraction'
    ) return
    const userText = messagePlainText(userEvent.data.content)
    const assistantText = messagePlainText(assistantEvent.data.message.content)
    if (userText === '' && assistantText === '') return

    const userSource = userEvent.data.source as { readonly principal?: string }
    const spaceId = this.resolveSessionSpaceId(session)
    const principalId = this.resolveOwnerPrincipalId(
      typeof userSource.principal === 'string' ? userSource.principal : undefined,
      spaceId,
    )
    const cwd = this.sessionCwd(session)

    const task = (async () => {
      const link = this.ctx.get('residentMemory') as { residentOf(session: Session['id']): Promise<ResidentId | undefined> } | undefined
      const residentId = link === undefined ? undefined : await link.residentOf(session.id)
      if (this.abort.signal.aborted) return
      const canonical = resolveCanonicalMemoryScopes({
        principalId,
        spaceId,
        primarySpaceId: this.resolvePrimarySpaceId(),
        residentId,
        sessionId: String(session.id),
        cwd,
      })
      await this.runTurnExtraction({
        resident: canonical.ownerId,
        scope: canonical.defaultWriteScope,
        session: session.id,
        seq: Number(event.seq),
        userText,
        assistantText,
        trust: 'internal',
        at: this.clock.now(),
        principalId,
        spaceId: canonical.spaceId,
        projectId: canonical.projectId,
        cwd,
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

  private queueMaintenance(
    request: MaintenanceRequest,
    signal: AbortSignal,
    options?: ConsolidationOptions,
  ): Promise<MaintenanceReport> {
    const { resident } = request
    const previous = this.maintenanceTails.get(resident) ?? Promise.resolve()
    const run = previous.then(() => this.maintainResident(request, signal, options))
    const tail = run.then(() => undefined, () => undefined)
    this.maintenanceTails.set(resident, tail)
    void tail.then(() => { if (this.maintenanceTails.get(resident) === tail) this.maintenanceTails.delete(resident) })
    return run
  }

  private async maintainResident(
    request: MaintenanceRequest,
    signal: AbortSignal,
    options?: ConsolidationOptions,
  ): Promise<MaintenanceReport> {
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
      ? await this.consolidate(resident, window, options)
      : await this.consolidateResident(resident, window, signal, options)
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
    let scopes = resolveScopeChain(spec.resident, spec.scope, spec.scopes, spec.layers)
    if (spec.clientId !== undefined) {
      const acl = this.store.getClientAcl(spec.clientId)
      if (acl !== undefined) {
        if (acl.paused || !acl.canRead) {
          return {
            items: [],
            trace: {
              query: spec.text,
              scopesSearched: [],
              seedEntities: [],
              pprHops: 0,
              candidatesEvaluated: 0,
              scoreBreakdown: [],
              contradictionsDetected: 0,
              tokenBudgetUsed: 0,
              tokenBudgetMax,
              durationMs: 0,
            },
          }
        }
        if (acl.allowedLayers !== undefined) {
          const allowed = new Set(acl.allowedLayers)
          scopes = scopes.filter(scope => allowed.has(scope.layer))
        }
      }
    }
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
      entityKeys: this.store.expandEntities(spec.resident, [...new Set(spec.entities.map(entityKey))], scopes.map(s => s.id)),
      query,
      minVectorSimilarity: this.vectors?.kind === 'local' ? LOCAL_VECTOR_MIN_SIMILARITY : 0,
      candidateLimit: this.config.candidateLimit,
      pprDamping: this.config.pprDamping,
      pprIterations: this.config.pprIterations,
    }
    const { candidates, seedEntities, pprHops, pprPaths } = this.store.candidates(plan)
    // MIN_VALUE keeps the divisor nonzero when no candidate has a positive rank, so such scores are 0.
    const maxRank = Math.max(Number.MIN_VALUE, ...candidates.map(candidate => candidate.rank))
    const rrfScores = rrfFuseScores(
      candidates.map(candidate => ({
        id: candidate.fact.id,
        lexScore: candidate.rank,
        semScore: candidate.similarity,
        graphScore: candidate.ppr,
        ageDays: Math.max(0, (plan.asOf - candidate.fact.validFrom.getTime()) / MS_PER_DAY),
      })),
      { halfLifeDays: this.config.recencyHalfLifeDays },
    )
    const maxRrf = Math.max(0, ...rrfScores.values())
    const fallbackScope = defaultScopeForResident(spec.resident)
    const breakdownById = new Map<FactId, RecallScoreBreakdown>()
    const vectorById = new Map<FactId, Float32Array>()
    const items = candidates.map((candidate) => {
      if (candidate.vector !== undefined) vectorById.set(candidate.fact.id, candidate.vector)
      const recency = recencyScore(candidate.fact.validFrom.getTime(), plan.asOf, this.config.recencyHalfLifeDays)
      const ftsNorm = candidate.rank / maxRank
      const blended = blendRelevance({
        rank: candidate.rank,
        maxRank,
        similarity: candidate.similarity,
        recency,
        ppr: candidate.ppr,
        entityHit: candidate.entityHit,
        recallWeight: candidate.recallWeight,
      })
      const rrfRaw = rrfScores.get(candidate.fact.id) ?? 0
      const rrfNorm = maxRrf > 0 ? (rrfRaw / maxRrf) * candidate.recallWeight : 0
      const baseRelevance = candidate.entityHit
        ? blended + 0.15 * rrfNorm
        : maxRrf > 0
          ? 0.55 * blended + 0.45 * rrfNorm
          : blended
      const relevance = baseRelevance * ebbinghausBoost(candidate.fact.accessCount)
      const scored = scoreFact(candidate.fact, relevance, this.config.untrustedRecallWeight)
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
    const mmrPoolLimit = Math.min(items.length, Math.max(spec.limit * 2, 24))
    const preRanked = selectRecall(items, { ...spec, limit: Math.max(1, mmrPoolLimit) })
    const mmrSelected = rerankWithMmr(
      preRanked.map(item => ({
        id: item.id,
        text: item.statement,
        score: item.score,
        vector: vectorById.get(item.id),
        item,
      })),
      { lambda: this.config.mmrLambda, limit: spec.limit },
    )
    const selected = mmrSelected.map(entry => entry.item)
    const nowMs = this.clock.now().getTime()
    if (recordUse) this.store.markUsed(selected.map(item => item.id), nowMs)
    if (recordUse || spec.clientId !== undefined) {
      this.store.logRecallEvent(scopes, selected.map(item => item.id), spec.text, spec.clientId, nowMs)
    }
    const scoreBreakdown: RecallScoreBreakdown[] = selected.flatMap((item) => {
      const entry = breakdownById.get(item.id)
      return entry === undefined ? [] : [entry]
    })
    const layerTokenUsage: Partial<Record<MemoryScopeLayer, number>> = {}
    let tokenBudgetUsed = 0
    for (const fact of selected) {
      const layer = fact.scope?.layer ?? fallbackScope.layer
      const tokens = estimateTokens(fact.statement, this.config.charsPerToken)
      layerTokenUsage[layer] = (layerTokenUsage[layer] ?? 0) + tokens
      tokenBudgetUsed += tokens
    }
    const trace: RetrievalTrace = {
      query: spec.text,
      scopesSearched: scopes,
      seedEntities,
      pprHops,
      ...(pprPaths.length > 0 ? { pprPaths } : {}),
      candidatesEvaluated: candidates.length,
      scoreBreakdown,
      contradictionsDetected: 0,
      tokenBudgetUsed,
      tokenBudgetMax,
      layerTokenUsage,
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
    const { items: facts, trace: recallTrace } = await this.searchWithTrace(
      { ...query, clientId: undefined },
      false,
      tokenBudget,
    )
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
    const compileNowMs = this.clock.now().getTime()
    if (query.recordUse) this.store.markUsed(bundle.facts.map(item => item.id), compileNowMs)
    if (query.recordUse || query.clientId !== undefined) {
      this.store.logRecallEvent(scopes, bundle.facts.map(item => item.id), query.text, query.clientId, compileNowMs)
    }
    const includedIds = new Set(bundle.facts.map(item => item.id))
    const layerTokenUsage: Partial<Record<MemoryScopeLayer, number>> = {}
    for (const fact of bundle.facts) {
      const layer = fact.scope?.layer ?? defaultScopeForResident(query.resident).layer
      layerTokenUsage[layer] = (layerTokenUsage[layer] ?? 0) + estimateTokens(fact.statement, this.config.charsPerToken)
    }
    const trace: RetrievalTrace = {
      ...recallTrace,
      scoreBreakdown: recallTrace.scoreBreakdown.filter(entry => includedIds.has(entry.factId)),
      contradictionsDetected: bundle.contradictions.length,
      tokenBudgetUsed: bundle.tokens,
      tokenBudgetMax: tokenBudget,
      layerTokenUsage,
      durationMs: roundTrace(Math.max(0, performance.now() - startedMs)),
    }
    return { ...bundle, trace }
  }

  private promotionTargetForOwner(owner: ResidentId): ConsolidationOptions | undefined {
    const raw = String(owner)
    if (raw.startsWith('session:')) {
      const sessionId = raw.slice('session:'.length)
      const registry = readSpaceRegistryService(this.ctx)
      const boundSpace = registry?.sessionBindingForSession?.(sessionId)?.spaceId
      const target: MemoryScope = typeof boundSpace === 'string' && boundSpace.trim().length > 0
        ? { layer: 'project', id: boundSpace.trim() }
        : { layer: 'global', id: 'default' }
      return {
        scope: { layer: 'session', id: sessionId },
        promoteToScope: target,
        minAccessCountForPromotion: 2,
      }
    }
    if (raw.startsWith('project:')) {
      const projectId = raw.slice('project:'.length)
      return {
        scope: { layer: 'project', id: projectId },
        promoteToScope: { layer: 'space', id: projectId },
        minAccessCountForPromotion: 3,
      }
    }
    const residentRegistry = this.ctx.get('residents')
    const view = residentRegistry?.list().find(item => item.id === owner && item.state !== 'archived')
    const spaceId = view?.charter.personaPage.spaceId
    if (spaceId !== undefined && spaceId.trim().length > 0) {
      return {
        scope: { layer: 'agent', id: owner },
        promoteToScope: { layer: 'space', id: spaceId.trim() },
        minAccessCountForPromotion: 3,
      }
    }
    return undefined
  }

  private maybeTriggerIdleConsolidation(): void {
    if (this.abort.signal.aborted) return
    const nowMs = this.clock.now().getTime()
    if (nowMs - this.lastIdleConsolidationMs < this.config.idleConsolidationIntervalMs) return
    this.lastIdleConsolidationMs = nowMs
    void this.track(this.consolidateAll(new Date(nowMs)).catch((error: unknown) => {
      this.ctx.logger.warn(`memory-sqlite: idle consolidation failed: ${String(error)}`)
    }))
  }

  /**
   * Run sleep-time consolidation across the union of all active registered residents and all stored scope owners
   * (`session:*`, `space:*`, `project:*`, `global:*`, and agent scopes), with automatic cross-layer promotion.
   * @param at - pass end timestamp; defaults to the provider clock.
   */
  async consolidateAllScopes(at: Date = this.clock.now()): Promise<void> {
    await this.consolidateAll(at)
  }

  private async consolidateAll(at: Date): Promise<void> {
    this.lastIdleConsolidationMs = Math.max(this.lastIdleConsolidationMs, at.getTime())
    const registry = this.ctx.get('residents')
    const registered = registry === undefined
      ? []
      : registry.list().filter(resident => resident.state !== 'archived').map(resident => resident.id)
    const archived = new Set(
      registry === undefined
        ? []
        : registry.list().filter(resident => resident.state === 'archived').map(resident => resident.id),
    )
    const stored = this.store.residents().filter(id => !archived.has(id))
    const allOwners = [...new Set<ResidentId>([...registered, ...stored])]
    for (const resident of allOwners) {
      const promotionOptions = this.promotionTargetForOwner(resident)
      try {
        await consolidationJob(this.ctx, resident, this.abort.signal, async signal =>
          (await this.track(this.queueMaintenance({ resident, at }, signal, promotionOptions))).consolidation)
      } catch (error: unknown) {
        this.ctx.logger.warn(`memory-sqlite: consolidating resident "${resident}" failed: ${String(error)}`)
      }
    }
  }
}

interface OptionalSpaceRegistry {
  sessionBindingForSession?(sessionId: string): { readonly spaceId?: string } | undefined
  listSpaces?(): readonly {
    readonly id: string
    readonly title?: string
    readonly archived?: boolean
    readonly lifecycle?: string
    readonly mountWorkspaceId?: string | null
  }[]
  listMembers?(spaceId: string): readonly {
    readonly principalId: string
    readonly role?: string
    readonly status?: string
  }[]
  listPages?(spaceId: string): readonly {
    readonly id: string
    readonly spaceId: string
    readonly title: string
    readonly kind?: string
    readonly lifecycle?: string
    readonly headRevisionId?: string
    readonly updatedAt?: string
  }[]
  getRevision?(pageId: string, revisionId?: string): { readonly text?: string | null } | undefined
  resolveReadableRevision?(pageId: string, principalId: string, revisionId?: string): { readonly text?: string | null } | undefined
}

interface OptionalWorkspaceRegistry {
  get?(id: string): { readonly path?: string; readonly rootPath?: string } | undefined
}

function readSpaceRegistryService(ctx: Context): OptionalSpaceRegistry | undefined {
  return (ctx as { get(name: string): OptionalSpaceRegistry | undefined }).get('spaceRegistry')
}

function readWorkspaceRegistryService(ctx: Context): OptionalWorkspaceRegistry | undefined {
  return (ctx as { get(name: string): OptionalWorkspaceRegistry | undefined }).get('workspaceRegistry')
}

function roundTrace(value: number): number {
  return Math.round(value * 10_000) / 10_000
}

export default SqliteMemory
