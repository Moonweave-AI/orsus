/**
 * Phase 1 Multi-Scale Parallel Map Extraction (`extract_window.v9`).
 * Partitions ordered session discourse units into contiguous token-budgeted windows, negotiates
 * live model context limits via `planStructuredRequest` (with recursive bisection on overflow or
 * truncated output), isolates per-row validation errors, runs bounded parallel extraction, and
 * batch-embeds L0/L1/L2 records in the pinned embedding space.
 * @module @moonweaveai/orsus-experimental-memory-pipeline/src/extract
 */

import { randomUUID } from 'node:crypto'
import type {
  V9CommitEpisodeInput,
  V9RelationTriple,
} from '@moonweaveai/orsus-experimental-memory-embedded'
import { EXTRACT_WINDOW_V9_SCHEMA } from './adapters/structured-task.ts'
import { partitionDiscourseUnits } from './discourse.ts'
import { embedInSelectedSpace, type EmbeddingDependencies } from './embedding-selection.ts'
import { isRecoverableStructuredOutputError, MemoryPipelineError } from './errors.ts'
import type { CompleteMemoryStoragePort } from './ports.ts'
import { buildExtractWindowPrompt, PROMPT_VERSIONS } from './prompts.ts'
import type { MemoryTelemetry } from './telemetry.ts'
import type {
  ObservationRecord,
  QualifiedNamespace,
  RawPassageRecord,
  SourceRef,
} from './types.ts'
import {
  estimateTokensConservative,
  isLlmNotConfiguredError,
  withTransientRetry,
} from './utils.ts'
import { WRITER_REJECTED_TRACE, type WriterDiagnostic } from './writer-diagnostics.ts'

/** One atomic discourse unit (`L0`) prepared for Phase 1 extraction. */
export interface ExtractionDiscourseUnit {
  readonly unit_id: string
  readonly observation_id: string
  readonly passage_id?: string | undefined
  readonly session_id: string
  readonly sequence: number
  readonly speaker_id: string
  readonly speaker_role: ObservationRecord['speaker_role']
  readonly event_time: string | null
  readonly received_at: string
  readonly start_code_point: number
  readonly end_code_point: number
  readonly source_content_hash: string
  readonly source_coordinate_space: 'canonical_v1' | 'literal_v2'
  readonly original_source_id: string
  readonly evidence_family_id: string
  readonly text: string
  readonly token_count: number
}

/** One contiguous extraction window paired with its preceding read-only coreference context. */
export interface ExtractionWindowSlice {
  readonly window_index: number
  readonly seq_start: number
  readonly seq_end: number
  readonly observations: readonly ObservationRecord[]
  readonly units: readonly ExtractionDiscourseUnit[]
  readonly recent_context: readonly ExtractionDiscourseUnit[]
  readonly total_tokens: number
}

/** Validated L2 assertion extracted during Phase 1 before Phase 2 state reconciliation. */
export interface ExtractedV9Assertion {
  readonly fact_id: string
  readonly statement: string
  readonly valid_from: string
  readonly valid_to: string | null
  readonly relations: readonly V9RelationTriple[]
  readonly source_refs: readonly SourceRef[]
  readonly cited_sequences: readonly number[]
  readonly embedding_vector?: readonly number[] | undefined
}

/** Validated L1 episode extracted during Phase 1 before Phase 2 commit. */
export interface ExtractedV9Episode {
  readonly episode_id: string
  readonly session_id: string
  readonly seq_start: number
  readonly seq_end: number
  readonly valid_from: string
  readonly valid_to: string | null
  readonly narrative_text: string
  readonly support_groups: readonly (readonly SourceRef[])[]
  readonly cited_sequences: readonly number[]
  readonly embedding_vector?: readonly number[] | undefined
}

/** Outcome of Phase 1 extraction for one contiguous window. */
export type ExtractedWindowOutcome =
  | {
    readonly status: 'ok'
    readonly window: ExtractionWindowSlice
    readonly episodes: readonly ExtractedV9Episode[]
    readonly assertions: readonly ExtractedV9Assertion[]
    readonly model_run_ids: readonly string[]
    readonly rejected_rows: number
  }
  | {
    readonly status: 'failed'
    readonly window: ExtractionWindowSlice
    readonly error: unknown
    readonly is_not_configured: boolean
    readonly model_run_ids: readonly string[]
  }

/** Dependencies required for Phase 1 parallel extraction. */
export interface ExtractDeps extends EmbeddingDependencies {
  readonly storage: CompleteMemoryStoragePort
  readonly telemetry: MemoryTelemetry
  readonly now?: (() => Date) | undefined
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function normalizeIsoOrNull(raw: unknown): { readonly ok: boolean; readonly value: string | null } {
  if (raw === null || raw === undefined) return { ok: true, value: null }
  if (typeof raw !== 'string') return { ok: false, value: null }
  const trimmed = raw.trim()
  if (trimmed.length === 0) return { ok: true, value: null }
  const ms = Date.parse(trimmed)
  if (!Number.isFinite(ms)) return { ok: false, value: null }
  return { ok: true, value: new Date(ms).toISOString() }
}

function sourceRefFromUnit(unit: ExtractionDiscourseUnit): SourceRef {
  return {
    observation_id: unit.observation_id,
    ...(unit.passage_id === undefined ? {} : { passage_id: unit.passage_id }),
    start: unit.start_code_point,
    end: unit.end_code_point,
    source_content_hash: unit.source_content_hash,
    source_coordinate_space: unit.source_coordinate_space,
    original_source_id: unit.original_source_id,
    evidence_family_id: unit.evidence_family_id,
  }
}

function unitFallbackTimestamp(units: readonly ExtractionDiscourseUnit[]): string {
  let earliestMs = Number.POSITIVE_INFINITY
  let earliestIso: string | undefined
  for (const unit of units) {
    const candidate = unit.event_time ?? unit.received_at
    const ms = Date.parse(candidate)
    if (Number.isFinite(ms) && ms < earliestMs) {
      earliestMs = ms
      earliestIso = new Date(ms).toISOString()
    }
  }
  return earliestIso ?? new Date().toISOString()
}

/**
 * Load materialized `L0` discourse units (`raw_passages`) for ordered session observations,
 * falling back to lossless UAX #29 segmentation when an observation has no stored passages.
 * @param deps - Pipeline storage, model port, and config.
 * @param tenantId - Owning tenant identifier.
 * @param namespace - Target qualified namespace.
 * @param observations - Ordered observations to convert into discourse units.
 * @param nowIso - Recorded-time read cutoff for loading stored source passages.
 * @returns Ordered discourse units paired with a lookup of passages missing embeddings.
 */
export async function loadExtractionDiscourseUnits(
  deps: ExtractDeps,
  tenantId: string,
  namespace: QualifiedNamespace,
  observations: readonly ObservationRecord[],
  nowIso: string,
): Promise<{
  readonly unitsByObsId: ReadonlyMap<string, readonly ExtractionDiscourseUnit[]>
  readonly storedPassagesById: ReadonlyMap<string, RawPassageRecord>
}> {
  const countTokens = (text: string): number => deps.models.countTokens?.(text) ?? estimateTokensConservative(text)
  const storedPassages = observations.length === 0
    ? []
    : await deps.storage.getSourcePassages({
      tenant_id: tenantId,
      namespaces: [namespace],
      sources: observations.map(obs => ({ namespace, observation_id: obs.observation_id })),
      source_time: { kind: 'event', valid_time: { relation: 'any' } },
      recorded_time_cutoff: nowIso,
      limit: Math.max(8192, observations.length * 512),
    })

  const passagesByObs = new Map<string, RawPassageRecord[]>()
  const storedPassagesById = new Map<string, RawPassageRecord>()
  for (const passage of storedPassages) {
    storedPassagesById.set(passage.passage_id, passage)
    const list = passagesByObs.get(passage.observation_id) ?? []
    list.push(passage)
    passagesByObs.set(passage.observation_id, list)
  }

  const unitsByObsId = new Map<string, readonly ExtractionDiscourseUnit[]>()
  for (const obs of observations) {
    const coordSpace: 'canonical_v1' | 'literal_v2' = obs.schema_version === 'observation.v2'
      ? 'literal_v2'
      : 'canonical_v1'
    const obsPassages = (passagesByObs.get(obs.observation_id) ?? [])
      .slice()
      .sort((a, b) => a.start_code_point - b.start_code_point || a.passage_ordinal - b.passage_ordinal)
    if (obsPassages.length > 0) {
      unitsByObsId.set(obs.observation_id, obsPassages.map(p => ({
        unit_id: p.passage_id,
        observation_id: obs.observation_id,
        passage_id: p.passage_id,
        session_id: obs.session_id,
        sequence: obs.sequence,
        speaker_id: obs.speaker_id,
        speaker_role: obs.speaker_role,
        event_time: obs.event_time,
        received_at: obs.received_at,
        start_code_point: p.start_code_point,
        end_code_point: p.end_code_point,
        source_content_hash: obs.content_sha256,
        source_coordinate_space: coordSpace,
        original_source_id: obs.original_source_id,
        evidence_family_id: obs.evidence_family_id,
        text: p.text,
        token_count: Math.max(1, countTokens(p.text)),
      })))
      continue
    }

    const literal = obs.content ?? (obs.object_uri !== null ? `[attachment: ${obs.object_uri}]` : '')
    if (literal.length === 0) {
      unitsByObsId.set(obs.observation_id, [])
      continue
    }
    const spans = partitionDiscourseUnits(
      literal,
      deps.config.retain.passage_max_tokens,
      countTokens,
      deps.config.retain.source_span_max_codepoints,
    )
    unitsByObsId.set(obs.observation_id, spans.map(span => ({
      unit_id: `source:${obs.observation_id}:${String(span.start_code_point)}:${String(span.end_code_point)}`,
      observation_id: obs.observation_id,
      session_id: obs.session_id,
      sequence: obs.sequence,
      speaker_id: obs.speaker_id,
      speaker_role: obs.speaker_role,
      event_time: obs.event_time,
      received_at: obs.received_at,
      start_code_point: span.start_code_point,
      end_code_point: span.end_code_point,
      source_content_hash: obs.content_sha256,
      source_coordinate_space: coordSpace,
      original_source_id: obs.original_source_id,
      evidence_family_id: obs.evidence_family_id,
      text: span.text,
      token_count: Math.max(1, countTokens(span.text)),
    })))
  }

  return { unitsByObsId, storedPassagesById }
}

/**
 * Partition ordered session observations and their `L0` discourse units into contiguous extraction
 * windows targeting `window_target_tokens` (`6,000`) and capped at `window_max_tokens` (`12,000`),
 * attaching `recent_context_units` preceding units as read-only coreference context.
 * @param observations - Ordered session observations.
 * @param unitsByObsId - Discourse units keyed by `observation_id`.
 * @param priorContextUnits - Optional preceding units from earlier committed turns.
 * @param config - Retain windowing parameters.
 * @returns Ordered contiguous extraction windows.
 */
export function partitionExtractionWindows(
  observations: readonly ObservationRecord[],
  unitsByObsId: ReadonlyMap<string, readonly ExtractionDiscourseUnit[]>,
  priorContextUnits: readonly ExtractionDiscourseUnit[],
  config: {
    readonly window_target_tokens: number
    readonly window_max_tokens: number
    readonly window_max_spans?: number | undefined
    readonly recent_context_units: number
    readonly pinned_first_window_end_seq?: number | undefined
  },
): readonly ExtractionWindowSlice[] {
  if (observations.length === 0) return []
  const windows: ExtractionWindowSlice[] = []
  let currentObs: ObservationRecord[] = []
  let currentUnits: ExtractionDiscourseUnit[] = []
  let currentTokens = 0
  const historyTrail: ExtractionDiscourseUnit[] = [...priorContextUnits]

  const flushCurrent = (): void => {
    if (currentObs.length === 0) return
    const first = currentObs[0]
    const last = currentObs[currentObs.length - 1]
    if (first === undefined || last === undefined) return
    const ctxCount = config.recent_context_units
    const recentContext = ctxCount > 0 ? historyTrail.slice(-ctxCount) : []
    windows.push({
      window_index: windows.length,
      seq_start: first.sequence,
      seq_end: last.sequence,
      observations: currentObs,
      units: currentUnits,
      recent_context: recentContext,
      total_tokens: currentTokens,
    })
    for (const unit of currentUnits) historyTrail.push(unit)
    currentObs = []
    currentUnits = []
    currentTokens = 0
  }

  for (const obs of observations) {
    const prevObs = currentObs[currentObs.length - 1]
    if (prevObs !== undefined && obs.sequence !== prevObs.sequence + 1) {
      // Never combine noncontiguous observations across a cancelled or missing sequence into one window.
      flushCurrent()
    }
    const obsUnits = unitsByObsId.get(obs.observation_id) ?? []
    const obsTokens = obsUnits.reduce((sum, u) => sum + u.token_count, 0) + 12
    const pinningFirst = windows.length === 0 && config.pinned_first_window_end_seq !== undefined
    if (pinningFirst) {
      currentObs.push(obs)
      for (const u of obsUnits) currentUnits.push(u)
      currentTokens += obsTokens
      if (obs.sequence >= config.pinned_first_window_end_seq) {
        flushCurrent()
      }
      continue
    }
    const exceedsTarget = currentObs.length > 0 && (currentTokens + obsTokens > config.window_target_tokens)
    const exceedsMax = currentObs.length > 0 && (currentTokens + obsTokens > config.window_max_tokens)
    const exceedsSpans = currentObs.length > 0
      && config.window_max_spans !== undefined
      && config.window_max_spans > 0
      && (currentUnits.length + obsUnits.length > config.window_max_spans)
    if (exceedsMax || exceedsTarget || exceedsSpans) {
      flushCurrent()
    }
    currentObs.push(obs)
    for (const u of obsUnits) currentUnits.push(u)
    currentTokens += obsTokens
  }
  flushCurrent()
  return windows
}

function serializeExtractPayload(
  rollingSummary: string,
  recentContext: readonly ExtractionDiscourseUnit[],
  units: readonly ExtractionDiscourseUnit[],
): string {
  const sourceIndexByKey = new Map<string, number>()
  const sources: {
    readonly src: number
    readonly speaker: string
    readonly role: string
    readonly event_time: string
  }[] = []
  const registerSource = (u: ExtractionDiscourseUnit): number => {
    const eventTime = u.event_time ?? u.received_at
    const key = `${u.speaker_id}\0${u.speaker_role}\0${eventTime}`
    const existing = sourceIndexByKey.get(key)
    if (existing !== undefined) return existing
    const src = sources.length
    sourceIndexByKey.set(key, src)
    sources.push({ src, speaker: u.speaker_id, role: u.speaker_role, event_time: eventTime })
    return src
  }
  const encodedRecent = recentContext.map(u => ({
    src: registerSource(u),
    text: u.text,
  }))
  const encodedUnits = units.map((u, index) => ({
    index,
    src: registerSource(u),
    text: u.text,
  }))
  return JSON.stringify({
    rolling_summary: rollingSummary,
    sources,
    recent_context: encodedRecent,
    units: encodedUnits,
  })
}

function parseExtractWindowResponse(
  raw: unknown,
  units: readonly ExtractionDiscourseUnit[],
  sessionId: string,
  maxDiagRows: number,
): {
  readonly episodes: ExtractedV9Episode[]
  readonly assertions: ExtractedV9Assertion[]
  readonly diagnostics: WriterDiagnostic[]
} {
  const episodes: ExtractedV9Episode[] = []
  const assertions: ExtractedV9Assertion[] = []
  const diagnostics: WriterDiagnostic[] = []
  const pushDiag = (diag: WriterDiagnostic): void => {
    if (diagnostics.length < maxDiagRows) diagnostics.push(diag)
  }

  if (!isPlainRecord(raw)) {
    pushDiag({ reason: 'invalid_envelope', path: '$' })
    return { episodes, assertions, diagnostics }
  }

  const rawEpisodes = raw['episodes']
  if (Array.isArray(rawEpisodes)) {
    for (let row = 0; row < rawEpisodes.length; row += 1) {
      const item: unknown = rawEpisodes[row]
      if (!isPlainRecord(item)) {
        pushDiag({ reason: 'invalid_envelope', path: '$/episodes/*', row })
        continue
      }
      const text = typeof item['narrative_text'] === 'string' ? item['narrative_text'].trim() : ''
      if (text.length === 0) {
        pushDiag({ reason: 'invalid_envelope', path: '$/episodes/*/narrative_text', row })
        continue
      }
      const indicesRaw = item['unit_indices']
      if (!Array.isArray(indicesRaw)) {
        pushDiag({ reason: 'citation_mismatch', path: '$/episodes/*/unit_indices', row })
        continue
      }
      const citedUnits: ExtractionDiscourseUnit[] = []
      const seenIndices = new Set<number>()
      let badIndex = false
      for (const idx of indicesRaw) {
        if (typeof idx !== 'number' || !Number.isSafeInteger(idx) || idx < 0 || idx >= units.length) {
          badIndex = true
          continue
        }
        if (seenIndices.has(idx)) continue
        seenIndices.add(idx)
        const unit = units[idx]
        if (unit !== undefined) citedUnits.push(unit)
      }
      if (citedUnits.length === 0) {
        pushDiag({ reason: 'citation_mismatch', path: '$/episodes/*/unit_indices', row })
        continue
      }
      if (badIndex) {
        pushDiag({ reason: 'citation_mismatch', path: '$/episodes/*/unit_indices', row })
      }
      const validFromParsed = normalizeIsoOrNull(item['valid_from'])
      const validToParsed = normalizeIsoOrNull(item['valid_to'])
      if (!validFromParsed.ok || !validToParsed.ok) {
        pushDiag({ reason: 'invalid_validity_interval', path: '$/episodes/*/valid_from', row })
        continue
      }
      const validFrom = validFromParsed.value ?? unitFallbackTimestamp(citedUnits)
      const validTo = validToParsed.value
      if (validTo !== null && Date.parse(validTo) <= Date.parse(validFrom)) {
        pushDiag({ reason: 'invalid_validity_interval', path: '$/episodes/*/valid_to', row })
        continue
      }
      const seqs = citedUnits.map(u => u.sequence)
      episodes.push({
        episode_id: `ep_${randomUUID()}`,
        session_id: sessionId,
        seq_start: Math.min(...seqs),
        seq_end: Math.max(...seqs),
        valid_from: validFrom,
        valid_to: validTo,
        narrative_text: text,
        support_groups: [citedUnits.map(sourceRefFromUnit)],
        cited_sequences: [...new Set(seqs)],
      })
    }
  } else if (rawEpisodes !== undefined) {
    pushDiag({ reason: 'invalid_envelope', path: '$/episodes' })
  }

  const rawAssertions = raw['assertions']
  if (Array.isArray(rawAssertions)) {
    for (let row = 0; row < rawAssertions.length; row += 1) {
      const item: unknown = rawAssertions[row]
      if (!isPlainRecord(item)) {
        pushDiag({ reason: 'invalid_envelope', path: '$/assertions/*', row })
        continue
      }
      const statement = typeof item['statement'] === 'string' ? item['statement'].trim() : ''
      if (statement.length === 0) {
        pushDiag({ reason: 'invalid_envelope', path: '$/assertions/*/statement', row })
        continue
      }
      const indicesRaw = item['unit_indices']
      if (!Array.isArray(indicesRaw)) {
        pushDiag({ reason: 'citation_mismatch', path: '$/assertions/*/unit_indices', row })
        continue
      }
      const citedUnits: ExtractionDiscourseUnit[] = []
      const seenIndices = new Set<number>()
      for (const idx of indicesRaw) {
        if (typeof idx !== 'number' || !Number.isSafeInteger(idx) || idx < 0 || idx >= units.length) continue
        if (seenIndices.has(idx)) continue
        seenIndices.add(idx)
        const unit = units[idx]
        if (unit !== undefined) citedUnits.push(unit)
      }
      if (citedUnits.length === 0) {
        pushDiag({ reason: 'citation_mismatch', path: '$/assertions/*/unit_indices', row })
        continue
      }
      const validFromParsed = normalizeIsoOrNull(item['valid_from'])
      const validToParsed = normalizeIsoOrNull(item['valid_to'])
      if (!validFromParsed.ok || !validToParsed.ok) {
        pushDiag({ reason: 'invalid_validity_interval', path: '$/assertions/*/valid_from', row })
        continue
      }
      const validFrom = validFromParsed.value ?? unitFallbackTimestamp(citedUnits)
      const validTo = validToParsed.value
      if (validTo !== null && Date.parse(validTo) <= Date.parse(validFrom)) {
        pushDiag({ reason: 'invalid_validity_interval', path: '$/assertions/*/valid_to', row })
        continue
      }
      const relationsRaw = item['relations']
      const relations: V9RelationTriple[] = []
      if (Array.isArray(relationsRaw)) {
        for (const rel of relationsRaw) {
          if (!isPlainRecord(rel)) continue
          const source = typeof rel['source'] === 'string' ? rel['source'].trim() : ''
          const relation = typeof rel['relation'] === 'string' ? rel['relation'].trim() : ''
          const target = typeof rel['target'] === 'string' ? rel['target'].trim() : ''
          if (source.length > 0 && relation.length > 0 && target.length > 0) {
            relations.push({ source, relation, target })
          }
        }
      }
      assertions.push({
        fact_id: `fact_${randomUUID()}`,
        statement,
        valid_from: validFrom,
        valid_to: validTo,
        relations,
        source_refs: citedUnits.map(sourceRefFromUnit),
        cited_sequences: [...new Set(citedUnits.map(u => u.sequence))],
      })
    }
  } else if (rawAssertions !== undefined) {
    pushDiag({ reason: 'invalid_envelope', path: '$/assertions' })
  }

  return { episodes, assertions, diagnostics }
}

async function extractUnitsRecursive(
  deps: ExtractDeps,
  tenantId: string,
  namespace: QualifiedNamespace,
  sessionId: string,
  rollingSummary: string,
  recentContext: readonly ExtractionDiscourseUnit[],
  units: readonly ExtractionDiscourseUnit[],
  depth: number,
): Promise<{
  readonly episodes: ExtractedV9Episode[]
  readonly assertions: ExtractedV9Assertion[]
  readonly modelRunIds: string[]
  readonly rejectedRows: number
}> {
  if (units.length === 0) {
    return { episodes: [], assertions: [], modelRunIds: [], rejectedRows: 0 }
  }
  const maxSpans = deps.config.retain.window_max_spans
  if (depth === 0 && maxSpans > 0 && units.length > maxSpans) {
    const slices: {
      readonly sliceUnits: readonly ExtractionDiscourseUnit[]
      readonly sliceContext: readonly ExtractionDiscourseUnit[]
    }[] = []
    for (let start = 0; start < units.length; start += maxSpans) {
      const sliceUnits = units.slice(start, start + maxSpans)
      const sliceContext = [...recentContext, ...units.slice(0, start)].slice(-deps.config.retain.recent_context_units)
      slices.push({ sliceUnits, sliceContext })
    }
    const parts = await runBoundedParallel(
      slices,
      deps.config.retain.max_parallel_windows,
      slice => extractUnitsRecursive(
        deps,
        tenantId,
        namespace,
        sessionId,
        rollingSummary,
        slice.sliceContext,
        slice.sliceUnits,
        depth + 1,
      ),
    )
    return {
      episodes: parts.flatMap(p => p.episodes),
      assertions: parts.flatMap(p => p.assertions),
      modelRunIds: parts.flatMap(p => p.modelRunIds),
      rejectedRows: parts.reduce((sum, p) => sum + p.rejectedRows, 0),
    }
  }
  const filterLiveContextUnits = async (
    contextUnits: readonly ExtractionDiscourseUnit[],
  ): Promise<readonly ExtractionDiscourseUnit[]> => {
    if (contextUnits.length === 0) return contextUnits
    const contextSourceIds = [...new Set(contextUnits.map(u => u.observation_id))]
    const [cancelledCtx, liveCtxRows] = await Promise.all([
      deps.storage.listCancelledRetainObservationIds(tenantId, namespace, contextSourceIds),
      deps.storage.getObservationsByIds(tenantId, contextSourceIds, [namespace]),
    ])
    const liveCtxIds = new Set(liveCtxRows.map(obs => obs.observation_id))
    return contextUnits.filter(u => !cancelledCtx.has(u.observation_id) && liveCtxIds.has(u.observation_id))
  }
  const inputSourceIds = [...new Set(units.map(u => u.observation_id))]
  let activeSummary = rollingSummary
  let activeContext = await filterLiveContextUnits(recentContext)
  let prompt = buildExtractWindowPrompt(serializeExtractPayload(activeSummary, activeContext, units))

  // Negotiate live input token budget against the bound model without double-charging schema tokens.
  if (deps.models.planStructuredRequest !== undefined) {
    const plan = await deps.models.planStructuredRequest({
      role: 'writer_llm',
      task_type: 'extract_window',
      prompt_version: PROMPT_VERSIONS.extract_window,
      schema_version: 'extract_window.v9',
      response_schema: EXTRACT_WINDOW_V9_SCHEMA,
      system: prompt.system,
      user: prompt.user,
      max_output_tokens: deps.config.runtime.retain_max_output_tokens,
    })
    if (!plan.within_budget) {
      if (units.length > 1 && depth < 12) {
        const mid = Math.floor(units.length / 2)
        const leftUnits = units.slice(0, mid)
        const rightUnits = units.slice(mid)
        const rightContext = [...activeContext, ...leftUnits].slice(-deps.config.retain.recent_context_units)
        const [left, right] = await Promise.all([
          extractUnitsRecursive(deps, tenantId, namespace, sessionId, activeSummary, activeContext, leftUnits, depth + 1),
          extractUnitsRecursive(deps, tenantId, namespace, sessionId, activeSummary, rightContext, rightUnits, depth + 1),
        ])
        return {
          episodes: [...left.episodes, ...right.episodes],
          assertions: [...left.assertions, ...right.assertions],
          modelRunIds: [...left.modelRunIds, ...right.modelRunIds],
          rejectedRows: left.rejectedRows + right.rejectedRows,
        }
      }
      // Singleton unit overflow: drop optional read-only context before dispatching.
      activeSummary = ''
      activeContext = []
      prompt = buildExtractWindowPrompt(serializeExtractPayload(activeSummary, activeContext, units))
    }
  }

  try {
    const generated = await withTransientRetry(
      async () => {
        const cancelledBeforeInference = await deps.storage.listCancelledRetainObservationIds(
          tenantId,
          namespace,
          inputSourceIds,
        )
        if (cancelledBeforeInference.size > 0) {
          throw new MemoryPipelineError({
            code: 'SOURCE_REVOKED',
            message: 'Retain job was cancelled before model inference',
          })
        }
        if (activeContext.length > 0) {
          const filteredContext = await filterLiveContextUnits(activeContext)
          if (filteredContext.length !== activeContext.length) {
            activeContext = filteredContext
            prompt = buildExtractWindowPrompt(serializeExtractPayload(activeSummary, activeContext, units))
          }
        }
        return deps.models.generateJson({
          role: 'writer_llm',
          task_type: 'extract_window',
          prompt_version: PROMPT_VERSIONS.extract_window,
          schema_version: 'extract_window.v9',
          response_schema: EXTRACT_WINDOW_V9_SCHEMA,
          system: prompt.system,
          user: prompt.user,
          input_source_ids: inputSourceIds,
          max_output_tokens: deps.config.runtime.retain_max_output_tokens,
          deadline_ms: deps.config.runtime.llm_deadline_ms,
        })
      },
      {
        maxRetries: deps.config.runtime.transient_retry_attempts,
        baseMs: deps.config.runtime.transient_retry_base_ms,
      },
    )
    await deps.storage.recordModelRun({ ...generated.model_run, tenant_id: tenantId })
    const parsed = parseExtractWindowResponse(
      generated.data,
      units,
      sessionId,
      deps.config.runtime.writer_diagnostic_max_rows,
    )
    if (parsed.diagnostics.length > 0) {
      deps.telemetry.trace(WRITER_REJECTED_TRACE, {
        count: parsed.diagnostics.length,
        paths: parsed.diagnostics.map(d => d.path).join(','),
      }, () => Promise.resolve()).catch(() => {
        // Telemetry span failure must never fail extraction.
      })
    }
    return {
      episodes: parsed.episodes,
      assertions: parsed.assertions,
      modelRunIds: [generated.model_run.run_id],
      rejectedRows: parsed.diagnostics.length,
    }
  } catch (error: unknown) {
    if (isRecoverableStructuredOutputError(error) && units.length > 1 && depth < 12) {
      const mid = Math.floor(units.length / 2)
      const leftUnits = units.slice(0, mid)
      const rightUnits = units.slice(mid)
      const rightContext = [...activeContext, ...leftUnits].slice(-deps.config.retain.recent_context_units)
      const [left, right] = await Promise.all([
        extractUnitsRecursive(deps, tenantId, namespace, sessionId, activeSummary, activeContext, leftUnits, depth + 1),
        extractUnitsRecursive(deps, tenantId, namespace, sessionId, activeSummary, rightContext, rightUnits, depth + 1),
      ])
      return {
        episodes: [...left.episodes, ...right.episodes],
        assertions: [...left.assertions, ...right.assertions],
        modelRunIds: [...left.modelRunIds, ...right.modelRunIds],
        rejectedRows: left.rejectedRows + right.rejectedRows,
      }
    }
    throw error
  }
}

/**
 * Execute an async worker across an ordered list with bounded concurrency while preserving input order.
 * @param items - Ordered input items to process.
 * @param concurrency - Maximum number of concurrent in-flight workers (clamped to >= 1).
 * @param worker - Async callback receiving each item and its original index.
 * @returns Results aligned one-to-one with `items`.
 */
export async function runBoundedParallel<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<readonly R[]> {
  if (items.length === 0) return []
  const limit = Math.max(1, Math.min(concurrency, items.length))
  const results = new Array<R>(items.length)
  let nextIndex = 0

  const runWorker = async (): Promise<void> => {
    while (nextIndex < items.length) {
      const current = nextIndex
      nextIndex += 1
      const item = items[current]
      if (item === undefined) continue
      results[current] = await worker(item, current)
    }
  }

  const workers: Promise<void>[] = []
  for (let i = 0; i < limit; i += 1) {
    workers.push(runWorker())
  }
  await Promise.all(workers)
  return results
}

function normalizeUnitVector(vector: readonly number[], expectedDim: number): readonly number[] | undefined {
  if (vector.length !== expectedDim) return undefined
  let normSq = 0
  for (const v of vector) {
    if (!Number.isFinite(v)) return undefined
    normSq += v * v
  }
  const norm = Math.sqrt(normSq)
  if (norm <= 1e-12) return undefined
  return vector.map(v => v / norm)
}

/**
 * Execute Phase 1 bounded parallel Map extraction across all session windows and batch-embed
 * all newly extracted `L1` episodes, `L2` assertions, and unembedded `L0` passages in the pinned
 * embedding space.
 * @param deps - Storage, model runtime, config, and telemetry.
 * @param input - Tenant, namespace, session, windows, stored passages, and read-only scope summary.
 * @returns Ordered window extraction outcomes aligned 1-to-1 with `input.windows`.
 */
export async function runParallelWindowExtraction(
  deps: ExtractDeps,
  input: {
    readonly tenant_id: string
    readonly namespace: QualifiedNamespace
    readonly session_id: string
    readonly windows: readonly ExtractionWindowSlice[]
    readonly stored_passages_by_id: ReadonlyMap<string, RawPassageRecord>
    readonly rolling_summary: string
    readonly expected_scope_epoch: number
    readonly expected_acl_version: number
  },
): Promise<readonly ExtractedWindowOutcome[]> {
  if (input.windows.length === 0) return []

  const rawOutcomes = await runBoundedParallel(
    input.windows,
    deps.config.retain.max_parallel_windows,
    async (window): Promise<ExtractedWindowOutcome> => {
      if (window.units.length === 0) {
        return {
          status: 'ok',
          window,
          episodes: [],
          assertions: [],
          model_run_ids: [],
          rejected_rows: 0,
        }
      }
      try {
        const windowSessionId = window.observations[0]?.session_id ?? input.session_id
        const extracted = await extractUnitsRecursive(
          deps,
          input.tenant_id,
          input.namespace,
          windowSessionId,
          input.rolling_summary,
          window.recent_context,
          window.units,
          0,
        )
        return {
          status: 'ok',
          window,
          episodes: extracted.episodes,
          assertions: extracted.assertions,
          model_run_ids: extracted.modelRunIds,
          rejected_rows: extracted.rejectedRows,
        }
      } catch (error: unknown) {
        return {
          status: 'failed',
          window,
          error,
          is_not_configured: isLlmNotConfiguredError(error),
          model_run_ids: [],
        }
      }
    },
  )

  // Batch embed all extracted L1 episodes, L2 assertions, and unembedded L0 passages in one pass.
  const spaceId = deps.embeddingSelection?.id ?? deps.config.runtime.embedding_space_id
  const expectedDim = deps.embeddingSelection?.dimensions ?? deps.config.runtime.embedding_dim
  const encoder = deps.embeddingSelection?.encoder
  const fingerprint = encoder === undefined
    ? 'v9-unified-cls'
    : `${encoder.modelId}@${encoder.modelRevision}:${encoder.documentTemplateVersion}`

  const textsToEmbed: string[] = []
  const l0PassageIds: string[] = []
  const epTargets: { readonly outcomeIdx: number; readonly epIdx: number; readonly textIdx: number }[] = []
  const assertTargets: { readonly outcomeIdx: number; readonly assertIdx: number; readonly textIdx: number }[] = []

  const seenPassages = new Set<string>()
  for (let oIdx = 0; oIdx < rawOutcomes.length; oIdx += 1) {
    const outcome = rawOutcomes[oIdx]
    if (outcome === undefined || outcome.status !== 'ok') continue
    for (const unit of outcome.window.units) {
      if (unit.passage_id !== undefined && !seenPassages.has(unit.passage_id)) {
        seenPassages.add(unit.passage_id)
        const stored = input.stored_passages_by_id.get(unit.passage_id)
        if (stored !== undefined && stored.embedding_space_id !== spaceId && unit.text.trim().length > 0) {
          l0PassageIds.push(unit.passage_id)
          textsToEmbed.push(unit.text)
        }
      }
    }
    for (let eIdx = 0; eIdx < outcome.episodes.length; eIdx += 1) {
      const ep = outcome.episodes[eIdx]
      if (ep === undefined) continue
      epTargets.push({ outcomeIdx: oIdx, epIdx: eIdx, textIdx: textsToEmbed.length })
      textsToEmbed.push(ep.narrative_text)
    }
    for (let aIdx = 0; aIdx < outcome.assertions.length; aIdx += 1) {
      const assertion = outcome.assertions[aIdx]
      if (assertion === undefined) continue
      assertTargets.push({ outcomeIdx: oIdx, assertIdx: aIdx, textIdx: textsToEmbed.length })
      textsToEmbed.push(assertion.statement)
    }
  }

  if (textsToEmbed.length === 0) return rawOutcomes

  let vectors: readonly (readonly number[] | undefined)[] = []
  try {
    const batchSize = 64
    const collected: (readonly number[] | undefined)[] = []
    for (let offset = 0; offset < textsToEmbed.length; offset += batchSize) {
      const slice = textsToEmbed.slice(offset, offset + batchSize)
      const res = await embedInSelectedSpace(deps, {
        texts: slice,
        role: 'document',
        deadline_ms: deps.config.runtime.rerank_deadline_ms,
        bypass_cache: true,
      })
      for (const vec of res.vectors) {
        collected.push(normalizeUnitVector(vec, expectedDim))
      }
    }
    vectors = collected
  } catch {
    // Graceful degradation when embedding worker is unavailable: keep textual/BM25/graph extraction intact.
    deps.telemetry.incrementCounter('memory_v9_extract_embedding_unavailable_total', textsToEmbed.length)
    return rawOutcomes
  }

  // Persist freshly computed L0 passage vectors in storage.
  if (l0PassageIds.length > 0) {
    const l0Items: { readonly passage_id: string; readonly vector: readonly number[] }[] = []
    for (let i = 0; i < l0PassageIds.length; i += 1) {
      const pid = l0PassageIds[i]
      const vec = vectors[i]
      if (pid !== undefined && vec !== undefined) {
        l0Items.push({ passage_id: pid, vector: vec })
      }
    }
    if (l0Items.length > 0) {
      try {
        await deps.storage.upsertPassageEmbeddings({
          tenant_id: input.tenant_id,
          namespace: input.namespace,
          embedding_space_id: spaceId,
          model_fingerprint: fingerprint,
          embeddings: l0Items,
          expected_scope_epoch: input.expected_scope_epoch,
          expected_acl_version: input.expected_acl_version,
        })
      } catch {
        // Passage embedding upsert failure does not block extraction commit; encoder worker retries.
      }
    }
  }

  const epVecByKey = new Map<string, readonly number[]>()
  for (const target of epTargets) {
    const vec = vectors[target.textIdx]
    if (vec !== undefined) epVecByKey.set(`${String(target.outcomeIdx)}:${String(target.epIdx)}`, vec)
  }
  const assertVecByKey = new Map<string, readonly number[]>()
  for (const target of assertTargets) {
    const vec = vectors[target.textIdx]
    if (vec !== undefined) assertVecByKey.set(`${String(target.outcomeIdx)}:${String(target.assertIdx)}`, vec)
  }

  return rawOutcomes.map((outcome, oIdx) => {
    if (outcome.status !== 'ok') return outcome
    return {
      ...outcome,
      episodes: outcome.episodes.map((ep, eIdx) => {
        const vec = epVecByKey.get(`${String(oIdx)}:${String(eIdx)}`)
        return vec === undefined ? ep : { ...ep, embedding_vector: vec }
      }),
      assertions: outcome.assertions.map((assertion, aIdx) => {
        const vec = assertVecByKey.get(`${String(oIdx)}:${String(aIdx)}`)
        return vec === undefined ? assertion : { ...assertion, embedding_vector: vec }
      }),
    }
  })
}

/**
 * Convert an {@link ExtractedV9Episode} into the storage commit shape {@link V9CommitEpisodeInput}.
 * @param episode - Extracted L1 episode with optional unit vector.
 * @returns Storage commit episode payload.
 */
export function toCommitEpisodeInput(episode: ExtractedV9Episode): V9CommitEpisodeInput {
  return {
    episode_id: episode.episode_id,
    session_id: episode.session_id,
    seq_start: episode.seq_start,
    seq_end: episode.seq_end,
    valid_from: episode.valid_from,
    valid_to: episode.valid_to,
    narrative_text: episode.narrative_text,
    support_groups: episode.support_groups,
    ...(episode.embedding_vector === undefined ? {} : { embedding_vector: episode.embedding_vector }),
  }
}
