/**
 * Orsus Memory v3 Primitive 4 — `Compose`:
 * Executes the mandatory **Security Read Linearization Gate** (`finalizeReadLinearization` -> `ExposureReceipt`)
 * and renders an ultra-clean, noise-free natural-language Context Pack for the Reader:
 * - STRICTLY preserves cross-encoder relevance order (never re-sorts unrelated memories by date or tags Rank #1 `[EARLIER]`)
 * - STRICTLY omits every empty section (never prints `## Valid Facts: (none)`)
 * - ZERO internal IDs (`L0:psg_...`, `F:fact_...`, `O:obs_...`, `MC:...`) in natural prose
 *   (all IDs stay strictly inside structured `ExposureReceipt` and API payload fields)
 * - Shows inline `↳ updated from [YYYY-MM-DD]: <old>` ONLY for genuine same-entity `updates` chains
 * @module @moonweaveai/orsus-experimental-memory-pipeline/src/compose
 */

import { randomUUID } from 'node:crypto'
import { MemoryPipelineError } from './errors.ts'
import type { MemoryModelPort, MemoryStoragePort } from './ports.ts'
import { frameUntrustedDataSection } from './prompts.ts'
import type { MemoryTelemetry } from './telemetry.ts'
import type {
  AnswerVerificationResult,
  AnswerVerificationVerdict,
  ChronologicalUpdateChain,
  ContextBudgetBreakdown,
  ContextPack,
  ContextPackItem,
  PipelineConfig,
  PrincipalContext,
  QualifiedNamespace,
  RetrievalCandidate,
  RetrievalResult,
} from './types.ts'
import { authorizeNamespace, estimateTokensConservative, tokenizeLexical } from './utils.ts'

/** Inputs defining exact tokenizer context limits (`CTX-01`). */
export interface ContextBudgetInput {
  readonly c_ctx: number
  readonly b_sys: number
  readonly b_user: number
  readonly b_tools: number
  readonly b_recent: number
  readonly b_out: number
  readonly b_margin: number
}

/** Request payload for Context Pack composition (`POST /v1/context:build`). */
export interface BuildContextPackRequest {
  readonly tenant_id?: string | undefined
  readonly namespace: QualifiedNamespace
  readonly session_id?: string | undefined
  readonly retrieval: RetrievalResult
  readonly budget: ContextBudgetInput
}

/**
 * Compute exact available memory token budget `B_mem = max(0, C_ctx - B_sys - B_user - B_tools - B_recent - B_out - B_margin)`.
 * @param input - per-section token reservations under the answer model's tokenizer.
 * @returns complete {@link ContextBudgetBreakdown}.
 */
export function computeExactMemoryBudget(input: ContextBudgetInput): ContextBudgetBreakdown {
  const fields: readonly [string, number][] = [
    ['c_ctx', input.c_ctx],
    ['b_sys', input.b_sys],
    ['b_user', input.b_user],
    ['b_tools', input.b_tools],
    ['b_recent', input.b_recent],
    ['b_out', input.b_out],
    ['b_margin', input.b_margin],
  ]
  for (const [name, val] of fields) {
    if (!Number.isFinite(val) || val < 0) {
      throw new MemoryPipelineError({
        code: 'VALIDATION_FAILED',
        message: `Context budget component "${name}" must be a non-negative finite number`,
      })
    }
  }
  const bMem = Math.max(
    0,
    input.c_ctx - input.b_sys - input.b_user - input.b_tools - input.b_recent - input.b_out - input.b_margin,
  )
  return { ...input, b_mem: bMem }
}

function refPrefixOf(kind: RetrievalCandidate['object_kind']): string {
  switch (kind) {
    case 'fact':
      return 'F'
    case 'episode':
      return 'E'
    case 'procedure':
      return 'P'
    case 'raw_passage':
      return 'L0'
    case 'trajectory':
      return 'T'
    case 'raw_observation':
      return 'O'
    case 'memcell':
      return 'MC'
    case 'mental_model':
      return 'MM'
  }
}

function formatDateOnly(iso: string | null): string | null {
  if (iso === null || iso.trim().length === 0) return null
  const parsed = Date.parse(iso)
  if (!Number.isFinite(parsed)) return iso.slice(0, 10)
  return new Date(parsed).toISOString().slice(0, 10)
}

function isNearDuplicateText(a: string, b: string): boolean {
  const normA = a.trim().toLowerCase()
  const normB = b.trim().toLowerCase()
  if (normA === normB) return true
  const ta = new Set(tokenizeLexical(normA))
  const tb = new Set(tokenizeLexical(normB))
  if (ta.size < 4 || tb.size < 4) return false
  let inter = 0
  for (const t of ta) if (tb.has(t)) inter += 1
  const union = ta.size + tb.size - inter
  return union > 0 && inter / union >= 0.92
}

function toContextPackItem(
  cand: RetrievalCandidate,
  countTokens: (text: string) => number,
): ContextPackItem {
  const ref = `${refPrefixOf(cand.object_kind)}:${cand.object_id}:v${String(cand.revision)}`
  const sourceRefs = cand.source_refs.map(r => `O:${r.observation_id}[${String(r.start)}:${String(r.end)}]`)
  const datePrefix = formatDateOnly(cand.valid_from)
  const cleanRendered = datePrefix !== null ? `[${datePrefix}] ${cand.text}` : cand.text
  return {
    ref,
    memory_version_id: cand.memory_version_id,
    object_kind: cand.object_kind,
    layer: cand.layer,
    text: cand.text,
    epistemic_kind: cand.epistemic_kind,
    valid_time: [cand.valid_from, cand.valid_to],
    source_refs: sourceRefs,
    token_count: Math.max(1, countTokens(cleanRendered)),
    mandatory: cand.mandatory_constraint,
    ...(cand.is_counter_evidence === true ? { is_counter_evidence: true } : {}),
    ...(cand.session_id === undefined ? {} : { session_id: cand.session_id }),
    ...(cand.sequence === undefined ? {} : { sequence: cand.sequence }),
    ...(cand.speaker_role === undefined ? {} : { speaker_role: cand.speaker_role }),
    ...(cand.epistemic_role === undefined ? {} : { epistemic_role: cand.epistemic_role }),
    ...(cand.memcell_id === undefined ? {} : { memcell_id: cand.memcell_id }),
    ...(cand.mental_model_key === undefined ? {} : { mental_model_key: cand.mental_model_key }),
    ...(cand.mental_model_kind === undefined ? {} : { mental_model_kind: cand.mental_model_kind }),
    ...(cand.title === undefined ? {} : { title: cand.title }),
  }
}

/**
 * Select Context Pack items strictly preserving cross-encoder relevance order within `bMem`,
 * reserving mandatory constraints first and deduplicating near-identical text without penalizing
 * longer verbatim MemCells.
 * @param candidates - relevance-sorted candidates from `recallMemory`.
 * @param bMem - available token budget.
 * @param countTokens - tokenizer callback.
 * @returns relevance-ordered {@link ContextPackItem} list and token total.
 */
export function selectRelevanceOrderedItems(
  candidates: readonly RetrievalCandidate[],
  bMem: number,
  countTokens: (text: string) => number,
): {
  readonly selected: readonly ContextPackItem[]
  readonly totalTokens: number
} {
  if (bMem <= 0) return { selected: [], totalTokens: 0 }
  const selected: ContextPackItem[] = []
  const selectedIds = new Set<string>()
  let usedTokens = 0

  const tryAdd = (cand: RetrievalCandidate): void => {
    if (selectedIds.has(cand.memory_version_id)) return
    const item = toContextPackItem(cand, countTokens)
    if (usedTokens + item.token_count > bMem) return
    if (selected.some(existing => existing.object_kind === item.object_kind && isNearDuplicateText(existing.text, item.text))) {
      return
    }
    selected.push(item)
    selectedIds.add(item.memory_version_id)
    usedTokens += item.token_count
  }

  // 1. Reserve mandatory constraints first
  for (const cand of candidates) {
    if (cand.mandatory_constraint) tryAdd(cand)
  }

  // 2. Pack remaining candidates strictly in cross-encoder relevance order
  for (const cand of candidates) {
    if (usedTokens >= bMem) break
    tryAdd(cand)
  }

  return { selected, totalTokens: usedTokens }
}

/**
 * Render a clean, noise-free natural-language Context Pack inside `<untrusted_memory_data>`.
 * - Omits every empty section completely (never prints `(none)`)
 * - Preserves strict cross-encoder relevance order
 * - Emits zero internal IDs (`L0:psg_`, `F:fact_`, `O:obs_`, `MC:`) in natural text
 * - Shows inline `↳ updated from [YYYY-MM-DD]: <old>` ONLY for genuine same-fact `updates` chains
 * @param sections - surviving items after the security linearization gate.
 * @returns cleanly framed untrusted data section string.
 */
export function renderCleanContextSection(sections: {
  readonly mental_models: readonly ContextPackItem[]
  readonly mandatory_constraints: readonly ContextPackItem[]
  readonly facts: readonly ContextPackItem[]
  readonly memcells: readonly ContextPackItem[]
  readonly episodes: readonly ContextPackItem[]
  readonly procedures: readonly ContextPackItem[]
  readonly chronological_chains?: readonly ChronologicalUpdateChain[] | undefined
  readonly abstention_required?: boolean | undefined
}): string {
  const chainByFactId = new Map<string, ChronologicalUpdateChain>()
  for (const ch of sections.chronological_chains ?? []) {
    chainByFactId.set(ch.fact_id, ch)
  }

  const blocks: string[] = []

  // 1. Profile & Consolidated Knowledge (Mental Models)
  if (sections.mental_models.length > 0) {
    const lines = sections.mental_models.map((mm) => {
      const heading = mm.title !== undefined && mm.title.trim().length > 0 ? `**${mm.title.trim()}**: ` : ''
      return `- ${heading}${mm.text.trim()}`
    })
    blocks.push(['### Profile & Consolidated Knowledge', ...lines].join('\n'))
  }

  // 2. Relevant Memories (Mandatory constraints + active facts in strict relevance order)
  const memoryItems = [...sections.mandatory_constraints, ...sections.facts]
  if (memoryItems.length > 0) {
    const lines: string[] = []
    for (const item of memoryItems) {
      const dateStr = formatDateOnly(item.valid_time[0])
      const prefix = dateStr !== null ? `[${dateStr}] ` : ''
      lines.push(`- ${prefix}${item.text.trim()}`)
      const factId = item.ref.startsWith('F:') ? (item.ref.split(':')[1] ?? '') : ''
      const chain = factId.length > 0 ? chainByFactId.get(factId) : undefined
      if (chain !== undefined) {
        for (const prev of chain.superseded_entries) {
          const prevDate = formatDateOnly(prev.valid_from)
          const prevPrefix = prevDate !== null ? `[${prevDate}] ` : ''
          lines.push(`  ↳ updated from ${prevPrefix}${prev.statement.trim()}`)
        }
      }
    }
    blocks.push(['### Relevant Memories', ...lines].join('\n'))
  }

  // 3. Procedural Experience (only if non-empty)
  if (sections.procedures.length > 0) {
    const lines = sections.procedures.map(p => `- ${p.text.trim()}`)
    blocks.push(['### Procedural Experience', ...lines].join('\n'))
  }

  // 4. Conversation Excerpts (Verbatim MemCells / Episodes in strict relevance order)
  const excerptItems = [...sections.memcells, ...sections.episodes]
  if (excerptItems.length > 0) {
    const formatted = excerptItems.map(item => item.text.trim())
    blocks.push(['### Conversation Excerpts', ...formatted].join('\n\n'))
  }

  if (blocks.length === 0 || sections.abstention_required === true) {
    blocks.push(
      [
        '### No Memory Evidence Available',
        'No authorized memory records match this query. State briefly that there is insufficient memory evidence without repeating sensitive tokens from the question.',
      ].join('\n'),
    )
  }

  return frameUntrustedDataSection('memory_context_pack', blocks.join('\n\n'))
}

/** Dependencies required to execute v3 Compose and citation verification. */
export interface ComposeDeps {
  readonly storage: MemoryStoragePort
  readonly models: MemoryModelPort
  readonly config: PipelineConfig
  readonly telemetry: MemoryTelemetry
  readonly now?: () => Date
}

/**
 * Compose a budgeted, relevance-ordered, noise-free {@link ContextPack} and execute the mandatory
 * **Security Read Linearization Gate** (`finalizeReadLinearization` -> `ExposureReceipt`).
 * @param deps - compose dependencies.
 * @param principal - server-authenticated principal.
 * @param request - retrieval result, target namespace, optional session, and exact budget.
 * @returns linearized {@link ContextPack} with exposure receipt.
 */
export async function composeContextPack(
  deps: ComposeDeps,
  principal: PrincipalContext,
  request: BuildContextPackRequest,
): Promise<ContextPack> {
  return deps.telemetry.trace(
    'memory.v3.compose',
    { namespace: request.namespace, query_id: request.retrieval.query_id },
    async () => {
      const scope = authorizeNamespace(principal, request.namespace, 'read', request.tenant_id)
      const nowIso = (deps.now ?? (() => new Date()))().toISOString()
      const countTokens = (text: string): number => deps.models.countTokens?.(text) ?? estimateTokensConservative(text)
      const budget = computeExactMemoryBudget(request.budget)
      const effectiveBMem = Math.min(budget.b_mem, deps.config.recall.max_context_tokens)

      const workingState = request.session_id === undefined
        ? null
        : await deps.storage.getWorkingState(scope.tenant_id, scope.namespace, request.session_id)

      const { selected } = selectRelevanceOrderedItems(
        request.retrieval.candidates,
        effectiveBMem,
        countTokens,
      )

      const contextPackId = `ctx_${randomUUID().replaceAll('-', '').slice(0, 18)}`
      const retrievedIds = [...new Set(request.retrieval.candidates.map(c => c.memory_version_id))]
      const proposedPresentedIds = selected.map(s => s.memory_version_id)
      const candidateNamespaces: Record<string, QualifiedNamespace> = {}
      for (const c of request.retrieval.candidates) {
        candidateNamespaces[c.memory_version_id] = c.namespace
      }

      // Mandatory Security Read Linearization Gate (drops any item revoked concurrently + persists ExposureReceipt)
      const receipt = await deps.storage.finalizeReadLinearization({
        tenant_id: scope.tenant_id,
        namespaces: request.retrieval.plan.authorized_namespaces,
        query_id: request.retrieval.query_id,
        context_pack_id: contextPackId,
        retrieved_ids: retrievedIds,
        presented_ids: proposedPresentedIds,
        candidate_namespaces: candidateNamespaces,
        now_iso: nowIso,
      })

      const removedSet = new Set(receipt.removed_at_gate_ids)
      const survivingItems = selected.filter(item => !removedSet.has(item.memory_version_id))

      const mentalModels = survivingItems.filter(i => i.object_kind === 'mental_model')
      const mandatoryConstraints = survivingItems.filter(i => i.mandatory && i.object_kind !== 'mental_model')
      const facts = survivingItems.filter(i => !i.mandatory && i.object_kind === 'fact')
      const procedures = survivingItems.filter(i => !i.mandatory && i.object_kind === 'procedure')
      const episodes = survivingItems.filter(
        i => !i.mandatory && (i.object_kind === 'episode' || i.object_kind === 'trajectory'),
      )
      const rawEvidence = survivingItems.filter(
        i => !i.mandatory && (i.object_kind === 'memcell' || i.object_kind === 'raw_passage' || i.object_kind === 'raw_observation'),
      )

      const removedObjectIds = new Set(
        receipt.removed_at_gate_ids.map(id => (id.includes(':') ? (id.split(':')[1] ?? id) : id)),
      )
      const chronologicalChains = (request.retrieval.chronological_chains ?? [])
        .filter(
          ch =>
            !removedObjectIds.has(ch.fact_id)
            && (facts.some(f => f.ref.includes(ch.fact_id)) || mandatoryConstraints.some(f => f.ref.includes(ch.fact_id))),
        )
        .map(ch => ({
          ...ch,
          superseded_entries: ch.superseded_entries.filter(prev => !removedObjectIds.has(prev.fact_id)),
        }))
        .filter(ch => ch.superseded_entries.length > 0)

      const abstentionRequired = survivingItems.length === 0
      const rendered = renderCleanContextSection({
        mental_models: mentalModels,
        mandatory_constraints: mandatoryConstraints,
        facts,
        memcells: rawEvidence,
        episodes,
        procedures,
        chronological_chains: chronologicalChains,
        abstention_required: abstentionRequired,
      })

      const wm = request.retrieval.watermarks[0]
      const tokenCount = survivingItems.reduce((sum, i) => sum + i.token_count, 0)
      const snapshotPos = wm?.namespace_log_position ?? 0

      deps.telemetry.recordHistogram('memory_context_pack_tokens', tokenCount, {
        empty: abstentionRequired,
      })

      return {
        context_pack_id: contextPackId,
        query_id: request.retrieval.query_id,
        memory_snapshot: `snapshot_${String(snapshotPos)}`,
        ...(mentalModels.length > 0 ? { mental_models: mentalModels } : {}),
        mandatory_constraints: mandatoryConstraints,
        facts,
        episodes,
        procedures,
        raw_evidence: rawEvidence,
        conflicts: [],
        ...(chronologicalChains.length > 0 ? { chronological_chains: chronologicalChains } : {}),
        unresolved: request.retrieval.evidence_state.unresolved_gaps,
        abstention_required: abstentionRequired,
        working_state_summary: workingState,
        rendered_untrusted_section: rendered,
        token_count: tokenCount,
        budget,
        retrieval_policy_version: request.retrieval.plan.policy_version,
        source_watermark: snapshotPos,
        index_watermark: wm?.index_watermark ?? 0,
        exposure_receipt: receipt,
      }
    },
  )
}

/**
 * Verify an agent's generated answer claims and live citations against a {@link ContextPack} and authoritative DB.
 * @param deps - compose dependencies.
 * @param principal - server-authenticated principal.
 * @param input - target namespace, Context Pack, and claims with cited refs.
 * @returns structured {@link AnswerVerificationResult}.
 */
export async function verifyAnswerCitations(
  deps: ComposeDeps,
  principal: PrincipalContext,
  input: {
    readonly namespace: QualifiedNamespace
    readonly context_pack: ContextPack
    readonly claims: readonly {
      readonly statement: string
      readonly cited_refs: readonly string[]
      readonly claimed_as_executed?: boolean | undefined
    }[]
  },
): Promise<AnswerVerificationResult> {
  const scope = authorizeNamespace(principal, input.namespace, 'read')
  const nowIso = (deps.now ?? (() => new Date()))().toISOString()

  if (input.claims.length === 0) {
    return {
      query_id: input.context_pack.query_id,
      context_pack_id: input.context_pack.context_pack_id,
      overall_verdict: 'not_checked',
      claims: [],
      used_memory_version_ids: [],
      verified_at: nowIso,
    }
  }

  const presentedItems = [
    ...(input.context_pack.mental_models ?? []),
    ...input.context_pack.mandatory_constraints,
    ...input.context_pack.facts,
    ...input.context_pack.episodes,
    ...input.context_pack.procedures,
    ...input.context_pack.raw_evidence,
  ]
  const presentedByRef = new Map<string, ContextPackItem>()
  for (const item of presentedItems) {
    presentedByRef.set(item.ref, item)
    presentedByRef.set(item.memory_version_id, item)
  }

  const usedVersionIds = new Set<string>()
  const claimVerdicts: {
    readonly statement: string
    readonly verdict: AnswerVerificationVerdict
    readonly cited_refs: readonly string[]
    readonly missing_or_revoked_refs: readonly string[]
    readonly reason: string
  }[] = []

  for (const claim of input.claims) {
    if (claim.cited_refs.length === 0) {
      claimVerdicts.push({
        statement: claim.statement,
        verdict: 'unsupported',
        cited_refs: [],
        missing_or_revoked_refs: [],
        reason: 'Claim provides no memory citation from the Context Pack',
      })
      continue
    }

    const missingOrRevoked: string[] = []
    const matchedItems: ContextPackItem[] = []
    for (const ref of claim.cited_refs) {
      const item = presentedByRef.get(ref)
      if (item === undefined) {
        missingOrRevoked.push(ref)
        continue
      }
      const objectId = item.ref.split(':')[1] ?? item.memory_version_id
      if (await deps.storage.areAnyTombstoned(scope.tenant_id, [objectId, item.memory_version_id])) {
        missingOrRevoked.push(ref)
        continue
      }
      matchedItems.push(item)
      usedVersionIds.add(item.memory_version_id)
    }

    if (missingOrRevoked.length > 0) {
      claimVerdicts.push({
        statement: claim.statement,
        verdict: 'unsupported',
        cited_refs: claim.cited_refs,
        missing_or_revoked_refs: missingOrRevoked,
        reason: 'One or more cited references were absent from Context Pack or revoked',
      })
    } else {
      let nliContradicted = false
      if (deps.models.nli !== undefined && matchedItems.length > 0) {
        try {
          const scores = await deps.models.nli({
            pairs: matchedItems.map(it => ({ premise: it.text, hypothesis: claim.statement })),
          })
          nliContradicted = scores.length > 0
            && scores.every(s => s.contradiction >= 0.5 && s.contradiction > s.entailment)
        } catch {
          nliContradicted = false
        }
      }
      claimVerdicts.push({
        statement: claim.statement,
        verdict: nliContradicted ? 'contradicted' : 'supported',
        cited_refs: claim.cited_refs,
        missing_or_revoked_refs: [],
        reason: nliContradicted
          ? 'NLI verifier detected contradiction between claim and cited evidence'
          : 'All citations verified live in Context Pack and authoritative store',
      })
    }
  }

  let overall: AnswerVerificationVerdict = 'supported'
  if (claimVerdicts.some(c => c.verdict === 'contradicted')) overall = 'contradicted'
  else if (claimVerdicts.some(c => c.verdict === 'unsupported')) overall = 'unsupported'

  return {
    query_id: input.context_pack.query_id,
    context_pack_id: input.context_pack.context_pack_id,
    overall_verdict: overall,
    claims: claimVerdicts,
    used_memory_version_ids: [...usedVersionIds],
    verified_at: nowIso,
  }
}
