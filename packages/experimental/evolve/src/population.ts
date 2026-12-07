/**
 * Environment-persisted population store with MAP-Elites niche archiving, multi-island diversity
 * partitioning, lineage tracking, and strict schema validation on load.
 * @module @moonweaveai/cantilune-experimental-evolve/population
 */

import { ClaimId, ContentHash, RunId } from '@moonweaveai/cantilune-experimental-evidence'
import { z } from 'zod'
import { EvolveError } from './errors.ts'
import { CandidateId, EvolutionRunId, NicheKey, nicheKeyOf } from './ids.ts'
import type { EliteSummary, FilePort } from './ports.ts'
import type {
  CandidateRecord,
  FeatureDescriptor,
  MeasurementReport,
  PopulationSnapshot,
} from './types.ts'

/** Configuration parameters governing {@link PopulationStore} diversity and retention. */
export interface PopulationOptions {
  /** Number of islands in the MAP-Elites archive. */
  readonly islandCount: number
  /** Maximum elites retained per island-and-feature niche. */
  readonly elitesPerNiche: number
  /** Maximum candidates retained in persisted history (seed, elites, and ancestors are never dropped). */
  readonly maxPopulationSize: number
  /** Generations between cross-island elite sharing during parent selection. */
  readonly migrationInterval: number
}

const metricSummarySchema = z.object({
  samples: z.array(z.number()).min(1),
  min: z.number(),
  max: z.number(),
  mean: z.number(),
  median: z.number(),
  relativeSpread: z.number(),
})

const measurementSampleSchema = z.object({
  instructions: z.number().positive(),
  peakRssBytes: z.number().positive(),
  rssSource: z.enum(['cgroup-file', 'cgroup-output', 'time-v', 'time-l']),
  wallClockMs: z.number().min(0).optional(),
})

const stabilityFindingSchema = z.object({
  metric: z.enum(['instructions', 'peakRssBytes']),
  observedSpread: z.number(),
  tolerance: z.number().positive(),
  message: z.string().min(1),
})

const correctnessResultSchema = z.object({
  passed: z.boolean(),
  failureStage: z.enum(['property-test', 'differential-oracle', 'benchmark']).optional(),
  exitCode: z.number().int().nullable().optional(),
  timedOut: z.boolean().optional(),
  message: z.string().optional(),
})

const measurementReportSchema = z.object({
  correctness: correctnessResultSchema,
  stable: z.boolean(),
  samples: z.array(measurementSampleSchema),
  instructions: metricSummarySchema.optional(),
  peakRssBytes: metricSummarySchema.optional(),
  wallClockMs: metricSummarySchema.optional(),
  stabilityFindings: z.array(stabilityFindingSchema),
  startedAt: z.number(),
  endedAt: z.number(),
})

const candidateRecordSchema = z.object({
  id: z.string().min(1),
  runId: z.string().min(1),
  parentId: z.string().min(1).nullable(),
  generation: z.number().int().min(0),
  island: z.number().int().min(0),
  nicheKey: z.string().min(1),
  features: z.array(z.number()),
  patch: z.string(),
  patchHash: z.string().regex(/^[0-9a-f]{64}$/),
  sourceHash: z.string().regex(/^[0-9a-f]{64}$/),
  rationale: z.string(),
  status: z.enum(['accepted', 'rejected-correctness', 'rejected-unstable', 'rejected-patch']),
  score: z.number().nullable(),
  measurement: measurementReportSchema.nullable(),
  evidenceClaimId: z.string().min(1).nullable(),
  evidenceRunId: z.string().min(1).nullable(),
  costUsd: z.number().min(0),
  createdAt: z.number(),
})

const populationSnapshotSchema = z.object({
  version: z.literal(1),
  candidates: z.array(candidateRecordSchema),
  archive: z.record(z.string().min(1), z.array(z.string().min(1))),
})

function compareCandidatesBetterFirst(a: CandidateRecord, b: CandidateRecord): number {
  const scoreDiff = (b.score ?? Number.NEGATIVE_INFINITY) - (a.score ?? Number.NEGATIVE_INFINITY)
  if (scoreDiff !== 0) return scoreDiff
  const aIns = a.measurement?.instructions?.median ?? Number.POSITIVE_INFINITY
  const bIns = b.measurement?.instructions?.median ?? Number.POSITIVE_INFINITY
  if (aIns !== bIns) return aIns - bIns
  return a.id.localeCompare(b.id)
}

function hydrateCandidate(raw: z.infer<typeof candidateRecordSchema>): CandidateRecord {
  return {
    id: CandidateId(raw.id),
    runId: EvolutionRunId(raw.runId),
    parentId: raw.parentId === null ? null : CandidateId(raw.parentId),
    generation: raw.generation,
    island: raw.island,
    nicheKey: NicheKey(raw.nicheKey),
    features: raw.features,
    patch: raw.patch,
    patchHash: ContentHash(raw.patchHash),
    sourceHash: ContentHash(raw.sourceHash),
    rationale: raw.rationale,
    status: raw.status,
    score: raw.score,
    measurement: raw.measurement,
    evidenceClaimId: raw.evidenceClaimId === null ? null : ClaimId(raw.evidenceClaimId),
    evidenceRunId: raw.evidenceRunId === null ? null : RunId(raw.evidenceRunId),
    costUsd: raw.costUsd,
    createdAt: raw.createdAt,
  }
}

/**
 * Parse and validate a serialized population store JSON string from the environment.
 * @param rawJson - UTF-8 JSON document read from `populationPath`.
 * @returns validated snapshot with branded identifiers.
 * @throws EvolveError `EVOLVE_STORE_CORRUPT` when JSON syntax or schema validation fails.
 */
export function parsePopulationSnapshot(rawJson: string): PopulationSnapshot {
  let decoded: unknown
  try {
    decoded = JSON.parse(rawJson)
  } catch (cause) {
    throw new EvolveError('population store is not valid JSON', 'EVOLVE_STORE_CORRUPT', { cause })
  }
  const parsed = populationSnapshotSchema.safeParse(decoded)
  if (!parsed.success) {
    const fields = parsed.error.issues.slice(0, 5).map(issue => issue.path.map(String).join('.') || '(root)').join(', ')
    throw new EvolveError(`population store failed schema validation at: ${fields}`, 'EVOLVE_STORE_CORRUPT')
  }
  const candidates = parsed.data.candidates.map(hydrateCandidate)
  const candidateIds = new Set<string>(candidates.map(candidate => candidate.id))
  const archive: Record<string, readonly CandidateId[]> = {}
  for (const [key, ids] of Object.entries(parsed.data.archive)) {
    for (const id of ids) {
      if (!candidateIds.has(id)) {
        throw new EvolveError(`population archive niche "${key}" references unknown candidate "${id}"`, 'EVOLVE_STORE_CORRUPT')
      }
    }
    archive[key] = ids.map(id => CandidateId(id))
  }
  return { version: 1, candidates, archive }
}

/**
 * Default behavioral descriptor for MAP-Elites niche placement, partitioning candidates by
 * memory footprint ratio relative to seed, source size bucket, and optional proposer strategy tag.
 * @param input - candidate source, measurement, seed baseline, and optional strategy tag.
 * @returns ordered bin labels and numeric feature coordinates.
 */
export function defaultFeatureDescriptor(input: {
  readonly source: string
  readonly patch: string
  readonly strategyTag?: string | undefined
  readonly measurement: MeasurementReport
  readonly seedMeasurement: MeasurementReport
}): FeatureDescriptor {
  const seedRss = input.seedMeasurement.peakRssBytes?.median ?? 1
  const candRss = input.measurement.peakRssBytes?.median ?? seedRss
  const rssRatio = candRss / seedRss
  const memBin = rssRatio <= 0.85 ? 'mem-low' : rssRatio <= 1.15 ? 'mem-mid' : 'mem-high'

  const lineCount = input.source.split('\n').length
  const sizeBin = lineCount <= 25 ? 'size-compact' : lineCount <= 80 ? 'size-medium' : 'size-large'

  const seedIns = input.seedMeasurement.instructions?.median ?? 1
  const candIns = input.measurement.instructions?.median ?? seedIns
  const insRatio = candIns / seedIns

  const rawTag = input.strategyTag?.trim().toLowerCase().replace(/[^a-z0-9-]+/g, '-') ?? ''
  const bins: [string, ...string[]] = rawTag.length > 0 ? [memBin, sizeBin, rawTag] : [memBin, sizeBin]
  return {
    bins,
    vector: [insRatio, rssRatio, lineCount],
  }
}

/** Result of inserting a candidate into {@link PopulationStore}. */
export interface AddCandidateOutcome {
  /** Whether the candidate entered or replaced an elite slot in its niche. */
  readonly admittedToArchive: boolean
  /** Whether the candidate became the new highest-scoring candidate overall. */
  readonly newGlobalBest: boolean
}

/** In-memory view of the environment-persisted MAP-Elites population store. */
export class PopulationStore {
  private readonly byId = new Map<CandidateId, CandidateRecord>()
  private readonly order: CandidateId[] = []
  private readonly archive = new Map<NicheKey, CandidateId[]>()
  private selectionCursor = 0

  /**
   * @param options - diversity, niche capacity, and history retention settings.
   * @param initial - optional snapshot hydrated from the environment.
   */
  constructor(
    private readonly options: PopulationOptions,
    initial?: PopulationSnapshot,
  ) {
    if (initial !== undefined) {
      for (const candidate of initial.candidates) {
        this.byId.set(candidate.id, candidate)
        this.order.push(candidate.id)
      }
      for (const [key, ids] of Object.entries(initial.archive)) {
        this.archive.set(NicheKey(key), [...ids])
      }
    }
  }

  /**
   * Load an existing population store from the environment, or initialize an empty store when absent.
   * @param files - environment file port.
   * @param path - relative POSIX store path inside `cwd`.
   * @param cwd - working directory inside the environment.
   * @param signal - cancellation signal.
   * @param options - diversity and retention settings.
   * @returns hydrated population store.
   * @throws EvolveError `EVOLVE_STORE_CORRUPT` when the persisted store fails validation.
   */
  static async load(
    files: FilePort,
    path: string,
    cwd: string,
    signal: AbortSignal,
    options: PopulationOptions,
  ): Promise<PopulationStore> {
    const raw = await files.readTextOptional(path, cwd, signal)
    if (raw === undefined) return new PopulationStore(options)
    return new PopulationStore(options, parsePopulationSnapshot(raw))
  }

  /**
   * Persist the current population and MAP-Elites archive to the environment as formatted JSON.
   * @param files - environment file port.
   * @param path - relative POSIX store path inside `cwd`.
   * @param cwd - working directory inside the environment.
   * @param signal - cancellation signal.
   * @returns resolution once written.
   */
  async save(files: FilePort, path: string, cwd: string, signal: AbortSignal): Promise<void> {
    const serialized = `${JSON.stringify(this.toSnapshot(), null, 2)}\n`
    await files.writeText(path, serialized, cwd, signal)
  }

  /**
   * Export the store as a serializable {@link PopulationSnapshot}.
   * @returns snapshot of retained candidates and active archive niches.
   */
  toSnapshot(): PopulationSnapshot {
    const candidates: CandidateRecord[] = []
    for (const id of this.order) {
      const record = this.byId.get(id)
      if (record !== undefined) candidates.push(record)
    }
    const archiveRecord: Record<string, readonly CandidateId[]> = {}
    for (const key of [...this.archive.keys()].sort((a, b) => a.localeCompare(b))) {
      const ids = this.archive.get(key)
      if (ids !== undefined && ids.length > 0) archiveRecord[key] = [...ids]
    }
    return {
      version: 1,
      candidates,
      archive: archiveRecord,
    }
  }

  /**
   * Insert an evaluated candidate into history and, when accepted, into its MAP-Elites niche.
   * @param candidate - evaluated candidate record.
   * @returns whether the candidate entered its niche archive and whether it set a new global best.
   */
  addCandidate(candidate: CandidateRecord): AddCandidateOutcome {
    const previousBest = this.best(candidate.runId)
    if (!this.byId.has(candidate.id)) {
      this.order.push(candidate.id)
    }
    this.byId.set(candidate.id, candidate)

    let admittedToArchive = false
    if (candidate.status === 'accepted' && candidate.score !== null) {
      const nicheIds = this.archive.get(candidate.nicheKey) ?? []
      const pool: CandidateRecord[] = []
      for (const existingId of nicheIds) {
        if (existingId === candidate.id) continue
        const existing = this.byId.get(existingId)
        if (existing !== undefined) pool.push(existing)
      }
      pool.push(candidate)
      pool.sort(compareCandidatesBetterFirst)
      const kept = pool.slice(0, this.options.elitesPerNiche).map(item => item.id)
      this.archive.set(candidate.nicheKey, kept)
      admittedToArchive = kept.includes(candidate.id)
    }

    this.pruneHistory()

    const currentBest = this.best(candidate.runId)
    const newGlobalBest =
      candidate.status === 'accepted' &&
      candidate.score !== null &&
      currentBest?.id === candidate.id &&
      (previousBest === undefined || previousBest.score === null || candidate.score > previousBest.score)

    return { admittedToArchive, newGlobalBest }
  }

  /**
   * Look up one candidate by id.
   * @param id - branded candidate id.
   * @returns candidate record, or `undefined` when absent.
   */
  get(id: CandidateId): CandidateRecord | undefined {
    return this.byId.get(id)
  }

  /**
   * Return active MAP-Elites archive elites, optionally scoped to one evolution run, best first.
   * When `runId` is supplied, computes the top `elitesPerNiche` accepted candidates per niche within that run
   * so earlier runs sharing the same store file cannot starve a new run's seed or niches.
   * @param runId - optional run id filter.
   * @returns ordered elite candidates across retained niches.
   */
  elites(runId?: EvolutionRunId): readonly CandidateRecord[] {
    if (runId !== undefined) {
      const byNiche = new Map<NicheKey, CandidateRecord[]>()
      for (const id of this.order) {
        const candidate = this.byId.get(id)
        if (candidate === undefined || candidate.runId !== runId) continue
        if (candidate.status !== 'accepted' || candidate.score === null) continue
        const bucket = byNiche.get(candidate.nicheKey)
        if (bucket === undefined) {
          byNiche.set(candidate.nicheKey, [candidate])
        } else {
          bucket.push(candidate)
        }
      }
      const result: CandidateRecord[] = []
      for (const bucket of byNiche.values()) {
        bucket.sort(compareCandidatesBetterFirst)
        result.push(...bucket.slice(0, this.options.elitesPerNiche))
      }
      return result.sort(compareCandidatesBetterFirst)
    }

    const seen = new Set<CandidateId>()
    const result: CandidateRecord[] = []
    for (const ids of this.archive.values()) {
      for (const id of ids) {
        if (seen.has(id)) continue
        const candidate = this.byId.get(id)
        if (candidate === undefined) continue
        seen.add(id)
        result.push(candidate)
      }
    }
    return result.sort(compareCandidatesBetterFirst)
  }

  /**
   * Return compact summaries of active archive elites for the diff proposer.
   * @param runId - optional run id filter.
   * @returns elite summaries sorted best first.
   */
  eliteSummaries(runId?: EvolutionRunId): readonly EliteSummary[] {
    const summaries: EliteSummary[] = []
    for (const candidate of this.elites(runId)) {
      const instructions = candidate.measurement?.instructions
      const peakRssBytes = candidate.measurement?.peakRssBytes
      if (candidate.score === null || instructions === undefined || peakRssBytes === undefined) continue
      summaries.push({
        id: candidate.id,
        island: candidate.island,
        nicheKey: candidate.nicheKey,
        score: candidate.score,
        medianInstructions: instructions.median,
        medianPeakRssBytes: peakRssBytes.median,
        rationale: candidate.rationale,
      })
    }
    return summaries
  }

  /**
   * Return the highest-scoring accepted candidate, optionally scoped to one run.
   * @param runId - optional run id filter.
   * @returns best accepted candidate, or `undefined` when none exist.
   */
  best(runId?: EvolutionRunId): CandidateRecord | undefined {
    const active = this.elites(runId)
    return active[0]
  }

  /**
   * Reconstruct the ordered lineage chain from seed (`parentId === null`) to `candidateId`.
   * @param candidateId - terminal candidate id.
   * @returns ordered lineage from seed to `candidateId`.
   */
  lineageOf(candidateId: CandidateId): readonly CandidateRecord[] {
    const chain: CandidateRecord[] = []
    const visited = new Set<CandidateId>()
    let cursor: CandidateId | null = candidateId
    while (cursor !== null && !visited.has(cursor)) {
      visited.add(cursor)
      const record = this.byId.get(cursor)
      if (record === undefined) break
      chain.push(record)
      cursor = record.parentId
    }
    return chain.reverse()
  }

  /**
   * Select diverse parent candidates for a generation using island partitioning, cross-island
   * migration every `migrationInterval` generations, and round-robin coverage across distinct niches.
   * @param runId - owning evolution run id.
   * @param generation - positive generation number.
   * @param count - number of parent slots to pick.
   * @returns selected `{ parent, targetIsland }` assignments.
   */
  selectParents(
    runId: EvolutionRunId,
    generation: number,
    count: number,
  ): readonly { readonly parent: CandidateRecord; readonly targetIsland: number }[] {
    const allElites = this.elites(runId)
    if (allElites.length === 0) return []

    const migrating = generation % this.options.migrationInterval === 0
    const selections: { readonly parent: CandidateRecord; readonly targetIsland: number }[] = []

    for (let slot = 0; slot < count; slot++) {
      const targetIsland = (generation - 1 + slot) % this.options.islandCount
      const islandPool = migrating
        ? allElites
        : allElites.filter(candidate => candidate.island === targetIsland)
      const pool = islandPool.length > 0 ? islandPool : allElites

      // Rotate across distinct niches before repeating the same niche so search preserves diversity.
      const byNiche = new Map<NicheKey, CandidateRecord>()
      for (const candidate of pool) {
        if (!byNiche.has(candidate.nicheKey)) byNiche.set(candidate.nicheKey, candidate)
      }
      const nicheReps = [...byNiche.values()]
      const chosen = nicheReps[this.selectionCursor % nicheReps.length]
      if (chosen === undefined) continue
      this.selectionCursor += 1
      selections.push({ parent: chosen, targetIsland })
    }

    return selections
  }

  /**
   * Compute a branded niche key for an island and feature descriptor.
   * @param island - zero-based island index.
   * @param descriptor - behavioral feature descriptor.
   * @returns branded niche key.
   */
  nicheKeyFor(island: number, descriptor: FeatureDescriptor): NicheKey {
    return nicheKeyOf(island, descriptor.bins)
  }

  private pruneHistory(): void {
    if (this.order.length <= this.options.maxPopulationSize) return
    const protectedIds = new Set<CandidateId>()
    for (const ids of this.archive.values()) {
      for (const eliteId of ids) {
        for (const ancestor of this.lineageOf(eliteId)) {
          protectedIds.add(ancestor.id)
        }
      }
    }
    let idx = 0
    while (this.order.length > this.options.maxPopulationSize && idx < this.order.length) {
      const candidateId = this.order[idx]
      if (candidateId === undefined) break
      const record = this.byId.get(candidateId)
      if (record === undefined || (!protectedIds.has(candidateId) && record.parentId !== null)) {
        this.order.splice(idx, 1)
        this.byId.delete(candidateId)
      } else {
        idx += 1
      }
    }
  }
}
