/**
 * Stage 3 Homogeneous Single-Pass Budget-Constrained CELF Submodular Packing &
 * Objective Chronological Rendering.
 * Optimizes facility-location coverage `F(S) = sum_{x in V_M} r_tilde(x) * max_{c in S} K(x, c)`
 * over homogeneous `L0 ∪ L1 ∪ L2 ∪ L3` candidates against exact reader tokens with lossless
 * Unicode interval union on overlapping `L0` spans, then renders in objective physical event-time
 * order without manual pinning, tiered quotas, or `[superseded_span]` string surgery.
 * @module @moonweaveai/orsus-experimental-memory-pipeline/src/submodular-pack
 */

import { escapeUntrustedMemoryDataTags, frameUntrustedDataSection } from './prompts.ts'
import type {
  ContextPackItem,
  PresentedSourceSpan,
  QualifiedNamespace,
  UnifiedMemoryCandidate,
} from './types.ts'
import { codePointLength, compareStringsDeterministic, sha256Hex } from './utils.ts'

/** Complete output produced by Stage 3 CELF packing and chronological rendering. */
export interface CelfPackResult {
  readonly selected_candidates: readonly UnifiedMemoryCandidate[]
  readonly raw_evidence: readonly ContextPackItem[]
  readonly facts: readonly ContextPackItem[]
  readonly episodes: readonly ContextPackItem[]
  readonly mental_models: readonly ContextPackItem[]
  readonly presented_source_spans: readonly PresentedSourceSpan[]
  readonly reader_presented_ids: readonly string[]
  readonly supporting_navigation_ids: readonly string[]
  readonly body: string
  readonly body_sha256: string
  readonly tokens: number
  readonly selected_by_granularity: Readonly<Record<'source_unit' | 'episode' | 'assertion' | 'synthesis', number>>
}

interface CelfHeapEntry {
  readonly candidateIndex: number
  gainPerCost: number
  round: number
  readonly tieBreak: string
}

class BinaryMaxHeap {
  readonly #items: CelfHeapEntry[] = []

  get size(): number {
    return this.#items.length
  }

  push(entry: CelfHeapEntry): void {
    this.#items.push(entry)
    this.#siftUp(this.#items.length - 1)
  }

  pop(): CelfHeapEntry | undefined {
    const first = this.#items[0]
    if (first === undefined) return undefined
    const last = this.#items.pop()
    if (this.#items.length > 0 && last !== undefined) {
      this.#items[0] = last
      this.#siftDown(0)
    }
    return first
  }

  #higher(a: CelfHeapEntry, b: CelfHeapEntry): boolean {
    if (Math.abs(a.gainPerCost - b.gainPerCost) > 1e-12) return a.gainPerCost > b.gainPerCost
    return compareStringsDeterministic(a.tieBreak, b.tieBreak) < 0
  }

  #siftUp(index: number): void {
    let i = index
    while (i > 0) {
      const parent = (i - 1) >> 1
      const cur = this.#items[i]
      const par = this.#items[parent]
      if (cur === undefined || par === undefined || !this.#higher(cur, par)) break
      this.#items[i] = par
      this.#items[parent] = cur
      i = parent
    }
  }

  #siftDown(index: number): void {
    let i = index
    const n = this.#items.length
    for (;;) {
      const left = i * 2 + 1
      const right = left + 1
      let best = i
      const bestItem = this.#items[best]
      const leftItem = this.#items[left]
      const rightItem = this.#items[right]
      if (left < n && bestItem !== undefined && leftItem !== undefined && this.#higher(leftItem, bestItem)) {
        best = left
      }
      const nextBest = this.#items[best]
      if (right < n && nextBest !== undefined && rightItem !== undefined && this.#higher(rightItem, nextBest)) {
        best = right
      }
      if (best === i) break
      const cur = this.#items[i]
      const target = this.#items[best]
      if (cur === undefined || target === undefined) break
      this.#items[i] = target
      this.#items[best] = cur
      i = best
    }
  }
}

function segmentWordSet(text: string): ReadonlySet<string> {
  const seg = new Intl.Segmenter('und', { granularity: 'word' })
  const out = new Set<string>()
  for (const part of seg.segment(text)) {
    if (!part.isWordLike) continue
    const norm = part.segment.normalize('NFC').trim().toLowerCase()
    if (norm.length > 0) out.add(norm)
  }
  return out
}

function similarityKernel(
  a: UnifiedMemoryCandidate,
  b: UnifiedMemoryCandidate,
  wordSets: ReadonlyMap<string, ReadonlySet<string>>,
): number {
  if (a.node_id === b.node_id) return 1
  if (a.embedding !== undefined && b.embedding !== undefined && a.embedding.length === b.embedding.length) {
    let dot = 0
    for (let i = 0; i < a.embedding.length; i += 1) {
      const av = a.embedding[i]
      const bv = b.embedding[i]
      if (av !== undefined && bv !== undefined) dot += av * bv
    }
    return Math.max(0, Math.min(1, (1 + dot) / 2))
  }
  const wa = wordSets.get(a.node_id)
  const wb = wordSets.get(b.node_id)
  if (wa === undefined || wb === undefined || wa.size === 0 || wb.size === 0) return 0
  let inter = 0
  for (const w of wa) {
    if (wb.has(w)) inter += 1
  }
  const union = wa.size + wb.size - inter
  return union > 0 ? inter / union : 0
}

function formatChronologicalStamp(validFrom: string, validTo: string | null, isUpdated = false): string {
  const fMs = Date.parse(validFrom)
  const start = Number.isFinite(fMs) ? new Date(fMs).toISOString().slice(0, 16).replace('T', ' ') : validFrom.slice(0, 16)
  if (validTo === null) return isUpdated ? `${start} | updated` : start
  const tMs = Date.parse(validTo)
  const end = Number.isFinite(tMs) ? new Date(tMs).toISOString().slice(0, 16).replace('T', ' ') : validTo.slice(0, 16)
  return `${start} .. ${end} | superseded`
}

interface SourceSpanMeta {
  readonly memory_version_id: string
  readonly namespace: QualifiedNamespace
  readonly observation_id: string
  readonly start: number
  readonly end: number
  readonly source_content_hash: string
  readonly source_coordinate_space?: 'canonical_v1' | 'literal_v2' | undefined
}

interface RenderedUnit {
  readonly sortValidFromMs: number
  readonly namespace: QualifiedNamespace
  readonly sessionId: string
  readonly sequence: number
  readonly startCodePoint: number
  readonly nodeId: string
  readonly headerSuffix: string
  readonly bodyText: string
  ref: string
  fullHeader: string
  line: string
  readonly granularity: UnifiedMemoryCandidate['granularity']
  readonly candidates: readonly UnifiedMemoryCandidate[]
  readonly spanMeta?: SourceSpanMeta | undefined
  span?: PresentedSourceSpan | undefined
  readonly speakerRole?: ContextPackItem['speaker_role'] | undefined
  readonly speakerIdentityKind?: ContextPackItem['speaker_identity_kind'] | undefined
}

/** Optional speaker attribution metadata resolved from the source observation row. */
export interface ObservationSpeakerMeta {
  readonly speaker_id?: string | undefined
  readonly speaker_role?: ContextPackItem['speaker_role'] | undefined
  readonly speaker_identity_kind?: ContextPackItem['speaker_identity_kind'] | undefined
}

function sliceCodePoints(literal: string, startCp: number, endCp: number): string {
  const points = Array.from(literal)
  return points.slice(Math.max(0, startCp), Math.min(points.length, endCp)).join('')
}

/**
 * Assemble lossless Unicode interval-unioned rendered entries sorted strictly in objective
 * physical event-time order `(valid_from, namespace, session_id, sequence, start_code_point, node_id)`.
 */
function buildChronologicalUnits(
  selected: readonly UnifiedMemoryCandidate[],
  observationTextById: ReadonlyMap<string, string>,
  includeSourceSpeaker: boolean,
  observationMetaById?: ReadonlyMap<string, ObservationSpeakerMeta>,
  includeEpistemicStatus = false,
): RenderedUnit[] {
  const l0ByObs = new Map<string, UnifiedMemoryCandidate[]>()
  const nonL0: UnifiedMemoryCandidate[] = []

  for (const cand of selected) {
    if (cand.granularity === 'source_unit' && cand.exact_span !== undefined) {
      const key = `${cand.namespace}\0${cand.exact_span.observation_id}`
      const list = l0ByObs.get(key) ?? []
      list.push(cand)
      l0ByObs.set(key, list)
    } else {
      nonL0.push(cand)
    }
  }

  const units: RenderedUnit[] = []

  // Merge overlapping or directly contiguous L0 spans within the same observation without duplicating text.
  for (const group of l0ByObs.values()) {
    const sorted = [...group].sort((a, b) => {
      const sa = a.exact_span?.start ?? 0
      const sb = b.exact_span?.start ?? 0
      return sa - sb || (a.exact_span?.end ?? 0) - (b.exact_span?.end ?? 0) || compareStringsDeterministic(a.node_id, b.node_id)
    })

    const mergedRuns: {
      start: number
      end: number
      members: UnifiedMemoryCandidate[]
    }[] = []

    for (const cand of sorted) {
      const span = cand.exact_span
      if (span === undefined) continue
      const prev = mergedRuns[mergedRuns.length - 1]
      if (prev !== undefined && span.start <= prev.end) {
        prev.end = Math.max(prev.end, span.end)
        prev.members.push(cand)
      } else {
        mergedRuns.push({ start: span.start, end: span.end, members: [cand] })
      }
    }

    for (const run of mergedRuns) {
      const anchor = run.members[0]
      if (anchor === undefined || anchor.exact_span === undefined) continue
      const obsId = anchor.exact_span.observation_id
      const literal = observationTextById.get(obsId)
      let mergedText: string
      if (literal !== undefined) {
        mergedText = sliceCodePoints(literal, run.start, run.end)
      } else {
        // Reconstruct non-overlapping tail pieces deterministically when full observation text is absent.
        let cursor = run.start
        const parts: string[] = []
        for (const m of run.members) {
          const ms = m.exact_span
          if (ms === undefined) continue
          if (ms.start >= cursor) {
            parts.push(m.raw_text)
            cursor = ms.end
          } else if (ms.end > cursor) {
            const skip = cursor - ms.start
            parts.push(Array.from(m.raw_text).slice(skip).join(''))
            cursor = ms.end
          }
        }
        mergedText = parts.join('')
      }
      const stamp = formatChronologicalStamp(anchor.valid_from, anchor.valid_to)
      const obsMeta = observationMetaById?.get(obsId)
      const speakerName = anchor.speaker_id ?? obsMeta?.speaker_id
      const speaker = includeSourceSpeaker && speakerName !== undefined && speakerName.trim().length > 0
        ? ` ${speakerName.trim()}`
        : ''
      const headerSuffix = `[${stamp}]${speaker}: `
      const validMs = Date.parse(anchor.valid_from)
      const spanMeta: SourceSpanMeta = {
        memory_version_id: anchor.node_id,
        namespace: anchor.namespace,
        observation_id: obsId,
        start: run.start,
        end: run.end,
        source_content_hash: anchor.exact_span.source_content_hash,
        ...(anchor.exact_span.source_coordinate_space === undefined
          ? {}
          : { source_coordinate_space: anchor.exact_span.source_coordinate_space }),
      }
      units.push({
        sortValidFromMs: Number.isFinite(validMs) ? validMs : 0,
        namespace: anchor.namespace,
        sessionId: anchor.session_id ?? '',
        sequence: anchor.sequence ?? 0,
        startCodePoint: run.start,
        nodeId: anchor.node_id,
        headerSuffix,
        bodyText: mergedText,
        ref: '',
        fullHeader: '',
        line: '',
        granularity: 'source_unit',
        candidates: run.members,
        spanMeta,
        ...(obsMeta?.speaker_role === undefined ? {} : { speakerRole: obsMeta.speaker_role }),
        ...(obsMeta?.speaker_identity_kind === undefined ? {} : { speakerIdentityKind: obsMeta.speaker_identity_kind }),
      })
    }
  }

  for (const cand of nonL0) {
    const isUpdated = cand.granularity === 'assertion' && cand.valid_to === null && cand.supersedes_ids.length > 0
    const stamp = formatChronologicalStamp(cand.valid_from, cand.valid_to, isUpdated)
    const label = cand.granularity === 'episode'
      ? 'Episode'
      : cand.granularity === 'assertion'
        ? 'Fact'
        : cand.granularity === 'synthesis'
          ? 'Summary'
          : (includeSourceSpeaker && cand.speaker_id ? cand.speaker_id : 'Source')
    const epistemicPrefix = includeEpistemicStatus
      && cand.granularity === 'assertion'
      && cand.epistemic_status !== undefined
      ? `epistemic_status=${cand.epistemic_status} `
      : ''
    const headerSuffix = `${epistemicPrefix}[${stamp}] [${label}] `
    const validMs = Date.parse(cand.valid_from)
    units.push({
      sortValidFromMs: Number.isFinite(validMs) ? validMs : 0,
      namespace: cand.namespace,
      sessionId: cand.session_id ?? '',
      sequence: cand.sequence ?? 0,
      startCodePoint: cand.exact_span?.start ?? 0,
      nodeId: cand.node_id,
      headerSuffix,
      bodyText: cand.raw_text,
      ref: '',
      fullHeader: '',
      line: '',
      granularity: cand.granularity,
      candidates: [cand],
    })
  }

  units.sort(
    (a, b) =>
      (a.sortValidFromMs - b.sortValidFromMs)
      || compareStringsDeterministic(a.namespace, b.namespace)
      || compareStringsDeterministic(a.sessionId, b.sessionId)
      || (a.sequence - b.sequence)
      || (a.startCodePoint - b.startCodePoint)
      || compareStringsDeterministic(a.nodeId, b.nodeId),
  )
  let sourceIdx = 0
  for (let i = 0; i < units.length; i += 1) {
    const unit = units[i]
    if (unit === undefined) continue
    let ref: string
    if (unit.granularity === 'source_unit') {
      sourceIdx += 1
      ref = `E${String(sourceIdx)}`
    } else {
      ref = unit.nodeId
    }
    const fullHeader = `[${ref}] ${unit.headerSuffix}`
    unit.ref = ref
    unit.fullHeader = fullHeader
    unit.line = `${fullHeader}${unit.bodyText}`
  }
  return units
}

const FRAMED_SECTION_LABEL = 'retrieved_memory_evidence'
const FRAMED_PREFIX_CP_LEN = codePointLength(`<untrusted_memory_data section="${FRAMED_SECTION_LABEL}" trust="data_only">\n`)

function renderFramedContext(units: readonly RenderedUnit[]): string {
  if (units.length === 0) return ''
  const rawBody = units.map(u => u.line).join('\n')
  return frameUntrustedDataSection(FRAMED_SECTION_LABEL, rawBody)
}

function attachVerifiedSourceSpans(units: readonly RenderedUnit[], renderedBody: string): void {
  if (units.length === 0 || renderedBody.length === 0) return
  const renderedPoints = Array.from(renderedBody)
  let cursor = FRAMED_PREFIX_CP_LEN
  for (let i = 0; i < units.length; i += 1) {
    const unit = units[i]
    if (unit === undefined) continue
    const escapedLine = escapeUntrustedMemoryDataTags(unit.line)
    const escapedLineLen = codePointLength(escapedLine)
    if (unit.spanMeta !== undefined && escapedLine === unit.line) {
      const headerStart = cursor
      const headerEnd = headerStart + codePointLength(unit.fullHeader)
      const renderedStart = headerEnd
      const renderedEnd = renderedStart + codePointLength(unit.bodyText)
      if (
        renderedEnd <= renderedPoints.length
        && renderedPoints.slice(renderedStart, renderedEnd).join('') === unit.bodyText
      ) {
        unit.span = {
          ref: unit.ref,
          memory_version_id: unit.spanMeta.memory_version_id,
          namespace: unit.spanMeta.namespace,
          observation_id: unit.spanMeta.observation_id,
          start: unit.spanMeta.start,
          end: unit.spanMeta.end,
          source_content_hash: unit.spanMeta.source_content_hash,
          offset_unit: 'unicode_code_point',
          source_coordinate_space: unit.spanMeta.source_coordinate_space ?? 'literal_v2',
          rendered_start: renderedStart,
          rendered_end: renderedEnd,
          header_start: headerStart,
          header_end: headerEnd,
          excerpt_sha256: sha256Hex(unit.bodyText),
        }
      }
    }
    cursor += escapedLineLen + (i + 1 < units.length ? 1 : 0)
  }
}

function toContextItem(unit: RenderedUnit, countTokens: (text: string) => number): ContextPackItem {
  const anchor = unit.candidates[0]
  if (anchor === undefined) {
    return {
      ref: unit.ref || unit.nodeId,
      memory_version_id: unit.nodeId,
      object_kind: 'raw_passage',
      text: unit.bodyText,
      epistemic_kind: 'source_record',
      valid_time: [null, null],
      source_refs: [],
      token_count: Math.max(1, countTokens(unit.line)),
      mandatory: false,
    }
  }
  const objectKind: ContextPackItem['object_kind'] = anchor.granularity === 'source_unit'
    ? 'raw_passage'
    : anchor.granularity === 'episode'
      ? 'episode'
      : anchor.granularity === 'assertion'
        ? 'fact'
        : 'mental_model'
  const layer: 0 | 1 | 2 = anchor.granularity === 'source_unit' ? 0 : anchor.granularity === 'episode' ? 1 : 2
  const sourceRefs = [...new Set(
    unit.candidates.flatMap(c =>
      c.support_groups.flatMap(g => g.map(r => `O:${r.observation_id}[${String(r.start)}:${String(r.end)}]`)),
    ),
  )]
  const supersededIds = [...new Set(unit.candidates.flatMap(c => c.supersedes_ids))]
  return {
    ref: unit.ref || anchor.node_id,
    memory_version_id: anchor.node_id,
    object_kind: objectKind,
    layer,
    namespace: anchor.namespace,
    object_id: anchor.node_id.split(':')[1] ?? anchor.node_id,
    text: unit.bodyText,
    epistemic_kind: anchor.epistemic_kind ?? (anchor.granularity === 'source_unit' ? 'source_record' : 'reported_fact'),
    ...(anchor.epistemic_status === undefined || anchor.epistemic_status === 'unassessed'
      ? {}
      : { epistemic_status: anchor.epistemic_status }),
    valid_time: [anchor.valid_from, anchor.valid_to],
    event_time: anchor.valid_from,
    recorded_at: anchor.recorded_from,
    source_refs: sourceRefs,
    token_count: Math.max(1, countTokens(unit.line)),
    mandatory: false,
    ...(anchor.session_id === undefined ? {} : { session_id: anchor.session_id }),
    ...(anchor.sequence === undefined ? {} : { sequence: anchor.sequence }),
    ...(anchor.speaker_id === undefined ? {} : { speaker_id: anchor.speaker_id }),
    ...(unit.speakerRole === undefined ? {} : { speaker_role: unit.speakerRole }),
    ...(unit.speakerIdentityKind === undefined ? {} : { speaker_identity_kind: unit.speakerIdentityKind }),
    ...(anchor.speaker_role === undefined ? {} : { epistemic_role: anchor.speaker_role }),
    ...(supersededIds.length === 0 ? {} : { superseded_fact_ids: supersededIds }),
    ...(unit.span === undefined ? {} : { source_span: unit.span }),
  }
}

/**
 * Select and render an optimal multi-scale subset of homogeneous {@link UnifiedMemoryCandidate}s
 * within exact reader token budget `budgetTokens` using single-pass CELF lazy-greedy submodular
 * facility-location optimization, lossless `L0` interval union, and objective event-time ordering.
 * @param input - Candidates, reader budget, tokenizer, optional observation texts, and CELF parameters.
 * @returns Budget-verified chronological pack with exact token counts and per-granularity telemetry.
 */
export function packUnifiedCandidatesCelf(input: {
  readonly candidates: readonly UnifiedMemoryCandidate[]
  readonly budget_tokens: number
  readonly count_tokens: (text: string) => number
  readonly observation_text_by_id?: ReadonlyMap<string, string> | undefined
  readonly observation_meta_by_id?: ReadonlyMap<string, ObservationSpeakerMeta> | undefined
  readonly include_source_speaker?: boolean | undefined
  readonly include_epistemic_status?: boolean | undefined
  readonly facet_count: number
  readonly cost_exponent: number
}): CelfPackResult {
  const emptyCounts = { source_unit: 0, episode: 0, assertion: 0, synthesis: 0 } as const
  if (input.budget_tokens <= 0 || input.candidates.length === 0) {
    return {
      selected_candidates: [],
      raw_evidence: [],
      facts: [],
      episodes: [],
      mental_models: [],
      presented_source_spans: [],
      reader_presented_ids: [],
      supporting_navigation_ids: [],
      body: '',
      body_sha256: sha256Hex(''),
      tokens: 0,
      selected_by_granularity: emptyCounts,
    }
  }

  // Deduplicate candidates while preserving top calibrated relevance order.
  const deduped: UnifiedMemoryCandidate[] = []
  const seenIds = new Set<string>()
  const sortedCandidates = [...input.candidates].sort(
    (a, b) => (b.calibrated_relevance - a.calibrated_relevance)
      || (b.rrf_score - a.rrf_score)
      || compareStringsDeterministic(a.node_id, b.node_id),
  )
  for (const cand of sortedCandidates) {
    if (seenIds.has(cand.node_id)) continue
    seenIds.add(cand.node_id)
    deduped.push(cand)
  }

  const facetCount = Math.min(deduped.length, Math.max(1, input.facet_count))
  const facets = deduped.slice(0, facetCount)
  const wordSets = new Map<string, ReadonlySet<string>>()
  for (const cand of deduped) {
    if (cand.embedding === undefined) wordSets.set(cand.node_id, segmentWordSet(cand.canonical_text))
  }

  // Precompute K(x, c) for x in V_M and c in deduped.
  const kernelMatrix: Float64Array[] = deduped.map((cand) => {
    const row = new Float64Array(facetCount)
    for (let xIdx = 0; xIdx < facetCount; xIdx += 1) {
      const facet = facets[xIdx]
      if (facet !== undefined) row[xIdx] = similarityKernel(facet, cand, wordSets)
    }
    return row
  })

  const obsTextMap = input.observation_text_by_id ?? new Map<string, string>()
  const obsMetaMap = input.observation_meta_by_id
  const includeSpeaker = input.include_source_speaker !== false
  const includeEpistemicStatus = input.include_epistemic_status === true
  const gamma = input.cost_exponent

  const coverage = new Float64Array(facetCount)
  const selected: UnifiedMemoryCandidate[] = []
  let currentUnits: RenderedUnit[] = []
  let currentBody = ''
  let currentTokens = 0

  const marginalGain = (candIdx: number): number => {
    const row = kernelMatrix[candIdx]
    if (row === undefined) return 0
    let gain = 0
    for (let xIdx = 0; xIdx < facetCount; xIdx += 1) {
      const facet = facets[xIdx]
      const sim = row[xIdx] ?? 0
      const curCov = coverage[xIdx] ?? 0
      if (facet !== undefined && sim > curCov) {
        gain += facet.calibrated_relevance * (sim - curCov)
      }
    }
    return gain
  }

  const measureDeltaTokens = (cand: UnifiedMemoryCandidate): { readonly nextTokens: number; readonly deltaTokens: number } => {
    const trialUnits = buildChronologicalUnits([...selected, cand], obsTextMap, includeSpeaker, obsMetaMap, includeEpistemicStatus)
    const trialBody = renderFramedContext(trialUnits)
    const nextTokens = input.count_tokens(trialBody)
    return { nextTokens, deltaTokens: Math.max(0, nextTokens - currentTokens) }
  }

  // Initialize CELF max-heap using singleton marginal gain / singleton token cost^gamma.
  const heap = new BinaryMaxHeap()
  const singletonTokenCache = new Int32Array(deduped.length)
  for (let i = 0; i < deduped.length; i += 1) {
    const cand = deduped[i]
    if (cand === undefined) continue
    const soloTok = Math.max(1, input.count_tokens(cand.canonical_text))
    singletonTokenCache[i] = soloTok
    const gain = marginalGain(i)
    const costDenom = gamma === 0 ? 1 : Math.pow(soloTok, gamma)
    heap.push({
      candidateIndex: i,
      gainPerCost: gain / costDenom,
      round: 0,
      tieBreak: cand.node_id,
    })
  }

  let iteration = 0
  while (heap.size > 0) {
    const top = heap.pop()
    if (top === undefined) break
    const cand = deduped[top.candidateIndex]
    if (cand === undefined) continue

    if (top.round === iteration) {
      const { nextTokens } = measureDeltaTokens(cand)
      if (nextTokens <= input.budget_tokens) {
        selected.push(cand)
        currentUnits = buildChronologicalUnits(selected, obsTextMap, includeSpeaker, obsMetaMap, includeEpistemicStatus)
        currentBody = renderFramedContext(currentUnits)
        currentTokens = nextTokens
        const row = kernelMatrix[top.candidateIndex]
        if (row !== undefined) {
          for (let xIdx = 0; xIdx < facetCount; xIdx += 1) {
            const sim = row[xIdx] ?? 0
            if (sim > (coverage[xIdx] ?? 0)) coverage[xIdx] = sim
          }
        }
        iteration += 1
      }
      // If `nextTokens > budget_tokens`, this candidate cannot fit now or in any future iteration.
      continue
    }

    // Lazy CELF recomputation against current coverage and exact interval-unioned delta tokens.
    const { nextTokens, deltaTokens } = measureDeltaTokens(cand)
    if (nextTokens > input.budget_tokens) continue
    const gain = marginalGain(top.candidateIndex)
    const effectiveCost = Math.max(1, deltaTokens)
    const costDenom = gamma === 0 ? 1 : Math.pow(effectiveCost, gamma)
    top.gainPerCost = gain / costDenom
    top.round = iteration
    heap.push(top)
  }

  attachVerifiedSourceSpans(currentUnits, currentBody)

  const rawEvidence: ContextPackItem[] = []
  const facts: ContextPackItem[] = []
  const episodes: ContextPackItem[] = []
  const mentalModels: ContextPackItem[] = []
  const presentedSpans: PresentedSourceSpan[] = []
  const readerPresentedIds: string[] = []
  const seenPresented = new Set<string>()
  const counts = { source_unit: 0, episode: 0, assertion: 0, synthesis: 0 }

  for (const unit of currentUnits) {
    const item = toContextItem(unit, input.count_tokens)
    for (const c of unit.candidates) {
      if (!seenPresented.has(c.node_id)) {
        seenPresented.add(c.node_id)
        readerPresentedIds.push(c.node_id)
      }
    }
    if (unit.granularity === 'source_unit') {
      rawEvidence.push(item)
      counts.source_unit += 1
      if (unit.span !== undefined) presentedSpans.push(unit.span)
    } else if (unit.granularity === 'assertion') {
      facts.push(item)
      counts.assertion += 1
    } else if (unit.granularity === 'episode') {
      episodes.push(item)
      counts.episode += 1
    } else {
      mentalModels.push(item)
      counts.synthesis += 1
    }
  }

  return {
    selected_candidates: selected,
    raw_evidence: rawEvidence,
    facts,
    episodes,
    mental_models: mentalModels,
    presented_source_spans: presentedSpans,
    reader_presented_ids: readerPresentedIds,
    supporting_navigation_ids: [],
    body: currentBody,
    body_sha256: sha256Hex(currentBody),
    tokens: currentTokens,
    selected_by_granularity: counts,
  }
}
