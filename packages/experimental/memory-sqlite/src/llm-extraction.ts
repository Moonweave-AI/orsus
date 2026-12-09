/**
 * Lightweight LLM-first semantic memory distiller for Zep/Graphiti + Mem0/OpenMemory.
 * Routes through `ctx.llm` (preferring fast/lightweight models with minimal reasoning overhead) to perform
 * noise filtering, atomic fact distillation, Mem0 `ADD | UPDATE | DELETE | NOOP` reconciliation,
 * temporal/coreference resolution, Zep typed entity ontology & directed bi-temporal edges, and entity narrative synthesis.
 * @module @moonweaveai/orsus-experimental-memory-sqlite/src/llm-extraction
 */

import type { Context } from '@moonweaveai/cordis'
import {
  createUserMessage,
  type LlmResolvedModelInfo,
  type PreparedLlmCall,
  type ReasoningEffortId,
  type StreamChunk,
} from '@moonweaveai/orsus-llm'
import type {
  EpisodeCommitment,
  MemoryKind,
  MemoryRelationLink,
  MemoryScopeLayer,
} from '@moonweaveai/orsus-experimental-memory'
import {
  VALID_ENTITY_TYPES,
  cleanEntityName,
  isOpaqueIdentifier,
  sanitizeReadableText,
  stripMarkdownFormatting,
  type DocumentExtractionInput,
  type ExtractedDocumentSignals,
  type ExtractedEntityMention,
  type ExtractedEntityType,
  type ExtractedFactCandidate,
  type ExtractedProcedureCandidate,
  type ExtractedTurnSignals,
} from './extraction.ts'

/** Minimal logger surface accepted by LLM distillation helpers. */
export interface LlmExtractionLogger {
  warn(message: string): void
}

/** Resolved `(provider, model)` pair selected for lightweight memory distillation. */
export interface ResolvedLlmRoute {
  readonly provider: string
  readonly model: string
}

/** Existing active fact context supplied to LLM semantic reconciliation. */
export interface ExistingFactContext {
  readonly id: string
  readonly statement: string
  readonly entities: readonly string[]
}

/** One LLM-extracted semantic fact with optional temporal validity and Mem0 reconciliation hint. */
export type LlmExtractedFact = ExtractedFactCandidate

/** Shared execution options for LLM distillation and synthesis calls. */
export interface LlmExtractionOptions {
  /** Optional explicit `provider/model` override. */
  readonly model?: string | undefined
  /** Per-call timeout in milliseconds. Defaults to `20000`. */
  readonly timeoutMs?: number | undefined
  /** Cancellation signal propagated from the caller. */
  readonly signal?: AbortSignal | undefined
  /** Optional logger for diagnostic warnings. */
  readonly logger?: LlmExtractionLogger | undefined
}

/** Input passed to {@link extractTurnWithLlm}. */
export interface LlmTurnExtractionInput extends LlmExtractionOptions {
  readonly userText: string
  readonly assistantText: string
  readonly nowIso: string
  readonly existingFacts: readonly ExistingFactContext[]
}

/** Input passed to {@link extractDocumentWithLlm}. */
export interface LlmDocumentExtractionInput extends DocumentExtractionInput, LlmExtractionOptions {
  readonly nowIso: string
  readonly existingFacts: readonly ExistingFactContext[]
}

interface ProviderEntryLike {
  readonly id: string
}

interface ModelEntryLike {
  readonly provider?: string | undefined
  readonly id: string
  readonly name?: string | undefined
}

interface StreamChunkLike {
  readonly type?: string
  readonly text?: string
  readonly reason?: {
    readonly kind?: string
    readonly failure?: { readonly message?: string; readonly code?: string }
  }
}

interface LlmRuntimeLike {
  prepareCall?: (
    request: { readonly provider: string; readonly model: string; readonly maxTokens?: number },
    signal: AbortSignal,
    configure?: (
      controls: { readonly maxTokens?: number; readonly reasoningEffort?: ReasoningEffortId },
      model: Readonly<LlmResolvedModelInfo>,
    ) => { readonly maxTokens?: number; readonly reasoningEffort?: ReasoningEffortId },
  ) => Promise<PreparedLlmCall>
  stream?: (options: {
    readonly provider: string
    readonly model: string
    readonly system?: string
    readonly messages: readonly {
      readonly role: 'user'
      readonly content: readonly { readonly type: 'text'; readonly text: string }[]
    }[]
    readonly temperature?: number
    readonly maxTokens?: number
    readonly signal?: AbortSignal
  }) => AsyncIterable<StreamChunkLike>
  listProviders?: () => readonly ProviderEntryLike[]
  listModels?: (provider: string) => Promise<readonly ModelEntryLike[]> | readonly ModelEntryLike[]
}

interface DefaultModelSelectionLike {
  readonly provider: string
  readonly model: string
}

interface DefaultModelServiceLike {
  currentSelection?: () => DefaultModelSelectionLike | undefined
}

interface CircuitState {
  consecutiveFailures: number
  openUntilMs: number
  loggedWarning: boolean
}

const VALID_KINDS = new Set<MemoryKind>(['fact', 'preference', 'episode', 'procedure'])
const VALID_LAYERS = new Set<MemoryScopeLayer>(['session', 'agent', 'project', 'space', 'global'])
const DEFAULT_TIMEOUT_MS = 20_000
const DEFAULT_MAX_OUTPUT_TOKENS = 1_800
const CIRCUIT_COOLDOWN_MS = 60_000
const CIRCUIT_FAILURE_THRESHOLD = 3

const DIRECT_PROVIDERS = ['openai', 'anthropic', 'google', 'deepseek'] as const
const DEPRIORITIZED_PROVIDERS = new Set(['orsus-official', 'orsus-account'])
const FAST_MODEL_STRONG_RE = /(?:flash-lite|nano|mini|flash|haiku|lite|micro)/iu
const FAST_MODEL_LIGHT_RE = /(?:small|fast|instant|turbo|chat)/iu
const HEAVY_MODEL_RE = /(?:^|[-_/\s])(?:opus|o1|o3|o4|reasoner|r1|thinking|pro|max|ultra)(?:$|[-_/\s.0-9])/iu
const MINIMAL_REASONING_RE = /^(?:off|none|disabled|0|minimal|low)$/iu
const FATAL_LLM_ERROR_CODES = new Set([
  'AUTH',
  'INVALID_CREDENTIAL',
  'NO_ADAPTER',
  'PERMISSION_DENIED',
  'QUOTA',
  'BILLING',
  'PAYMENT_REQUIRED',
  'UNAUTHENTICATED',
])

const circuitStates = new WeakMap<object, CircuitState>()

function circuitFor(ctx: Context): CircuitState {
  const key = ctx.root
  let state = circuitStates.get(key)
  if (state === undefined) {
    state = { consecutiveFailures: 0, openUntilMs: 0, loggedWarning: false }
    circuitStates.set(key, state)
  }
  return state
}

/**
 * Reset the per-context LLM extraction failure circuit breaker (for example after LLM adapters update).
 * @param ctx - Host Cordis context.
 */
export function resetLlmExtractionCircuitBreaker(ctx: Context): void {
  const state = circuitFor(ctx)
  state.consecutiveFailures = 0
  state.openUntilMs = 0
  state.loggedWarning = false
}

/**
 * Check whether the per-context LLM extraction circuit breaker is currently cooling down after repeated failures.
 * @param ctx - Host Cordis context.
 * @returns true when calls should pause until the cooldown expires or adapters update.
 */
export function isLlmExtractionCircuitOpen(ctx: Context): boolean {
  const state = circuitFor(ctx)
  return state.openUntilMs > Date.now()
}

function recordLlmSuccess(ctx: Context): void {
  resetLlmExtractionCircuitBreaker(ctx)
}

function recordLlmFailure(ctx: Context, code: string | undefined, message: string, logger?: LlmExtractionLogger): void {
  const state = circuitFor(ctx)
  state.consecutiveFailures += 1
  const fatal = code !== undefined && FATAL_LLM_ERROR_CODES.has(code.toUpperCase())
  if (fatal || state.consecutiveFailures >= CIRCUIT_FAILURE_THRESHOLD) {
    state.openUntilMs = Date.now() + CIRCUIT_COOLDOWN_MS
    if (!state.loggedWarning) {
      state.loggedWarning = true
      logger?.warn(`memory-sqlite: LLM semantic distillation paused for ${Math.round(CIRCUIT_COOLDOWN_MS / 1000)}s after provider error${code ? ` (${code})` : ''}: ${message}`)
    }
  }
}

function getLlmRuntime(ctx: Context): LlmRuntimeLike | undefined {
  return (ctx as Context & { get(key: 'llm'): LlmRuntimeLike | undefined }).get('llm')
}

function getDefaultModelSelection(ctx: Context): DefaultModelSelectionLike | undefined {
  const svc = (ctx as Context & { get(key: 'agentDefaultModel'): DefaultModelServiceLike | undefined }).get('agentDefaultModel')
  const selection = svc?.currentSelection?.()
  if (selection === undefined) return undefined
  const provider = selection.provider.trim()
  const model = selection.model.trim()
  if (provider.length === 0 || model.length === 0) return undefined
  return { provider, model }
}

function parseExplicitRoute(explicitModel: string | undefined): ResolvedLlmRoute | undefined {
  if (explicitModel === undefined) return undefined
  const trimmed = explicitModel.trim()
  const slash = trimmed.indexOf('/')
  if (slash <= 0 || slash >= trimmed.length - 1) return undefined
  const provider = trimmed.slice(0, slash).trim()
  const model = trimmed.slice(slash + 1).trim()
  if (provider.length === 0 || model.length === 0) return undefined
  return { provider, model }
}

function rankLightweightModel(model: ModelEntryLike, preferredModelId: string | undefined): number {
  const probe = `${model.id} ${model.name ?? ''}`
  const isHeavy = HEAVY_MODEL_RE.test(probe)
  let score = isHeavy ? 20 : 0
  if (FAST_MODEL_STRONG_RE.test(probe) && !isHeavy) score -= 12
  else if (FAST_MODEL_LIGHT_RE.test(probe) && !isHeavy) score -= 6
  if (preferredModelId !== undefined && model.id === preferredModelId && !isHeavy) score -= 2
  return score
}

function pickLightestModel(
  providerId: string,
  models: readonly ModelEntryLike[],
  preferredModelId: string | undefined,
): ResolvedLlmRoute | undefined {
  const valid = models.filter(m => typeof m.id === 'string' && m.id.trim().length > 0)
  if (valid.length === 0) return undefined
  const ranked = [...valid].sort((left, right) =>
    rankLightweightModel(left, preferredModelId) - rankLightweightModel(right, preferredModelId),
  )
  const chosen = ranked[0]
  if (chosen === undefined) return undefined
  const provider = (chosen.provider ?? providerId).trim()
  const model = chosen.id.trim()
  return provider.length > 0 && model.length > 0 ? { provider, model } : undefined
}

function orderCandidateProviders(
  providers: readonly ProviderEntryLike[],
  defaultProvider: string | undefined,
): readonly ProviderEntryLike[] {
  const rank = (id: string): number => {
    if (defaultProvider !== undefined && id === defaultProvider) return -10
    const directIdx = (DIRECT_PROVIDERS as readonly string[]).indexOf(id)
    if (directIdx !== -1) return directIdx
    if (DEPRIORITIZED_PROVIDERS.has(id)) return 100
    return 20
  }
  return [...providers].sort((left, right) => rank(left.id) - rank(right.id))
}

/**
 * Asynchronously resolve the fastest lightweight `(provider, model)` route available on `ctx.llm`.
 * Honors explicit `provider/model` overrides first, then inspects `agentDefaultModel` and registered `ctx.llm`
 * providers (awaiting `listModels`), preferring low-latency models (`flash`, `mini`, `haiku`, `nano`, `lite`, `chat`)
 * over heavy reasoning models.
 * @param ctx - Host Cordis context.
 * @param explicitModel - optional `provider/model` override from configuration.
 * @returns resolved route, or `undefined` when no callable LLM provider is currently configured.
 */
export async function resolveLightweightLlmRoute(
  ctx: Context,
  explicitModel?: string,
): Promise<ResolvedLlmRoute | undefined> {
  const llm = getLlmRuntime(ctx)
  if (llm === undefined || (typeof llm.prepareCall !== 'function' && typeof llm.stream !== 'function')) {
    return undefined
  }

  let registeredProviders: readonly ProviderEntryLike[] | undefined
  if (typeof llm.listProviders === 'function') {
    try {
      registeredProviders = llm.listProviders()
    } catch {
      registeredProviders = undefined
    }
  }

  const explicit = parseExplicitRoute(explicitModel)
  if (explicit !== undefined) {
    if (registeredProviders === undefined || registeredProviders.some(p => p.id === explicit.provider)) {
      return explicit
    }
    return undefined
  }

  const defaultSelection = getDefaultModelSelection(ctx)

  if (registeredProviders !== undefined && registeredProviders.length > 0 && typeof llm.listModels === 'function') {
    const ordered = orderCandidateProviders(registeredProviders, defaultSelection?.provider)
    for (const provider of ordered) {
      try {
        const models = await Promise.resolve(llm.listModels(provider.id))
        const preferred = defaultSelection?.provider === provider.id ? defaultSelection.model : undefined
        const picked = pickLightestModel(provider.id, models, preferred)
        if (picked !== undefined) return picked
      } catch {
        // Provider catalog unavailable or unconfigured; try the next provider.
      }
    }
  }

  if (
    defaultSelection !== undefined
    && (registeredProviders === undefined || registeredProviders.some(p => p.id === defaultSelection.provider))
  ) {
    return defaultSelection
  }

  return undefined
}

function selectMinimalReasoningEffort(model: Readonly<LlmResolvedModelInfo>): ReasoningEffortId | undefined {
  const efforts = model.reasoning?.efforts
  if (efforts === undefined || efforts.length === 0) return undefined
  const minimal = efforts.find(entry => MINIMAL_REASONING_RE.test(entry.id))
  return minimal?.id ?? efforts[0]?.id
}

async function invokeLlmText(
  ctx: Context,
  system: string,
  user: string,
  options: LlmExtractionOptions & { readonly maxTokens?: number | undefined },
): Promise<string | undefined> {
  if (options.signal?.aborted) return undefined
  if (isLlmExtractionCircuitOpen(ctx)) return undefined

  const route = await resolveLightweightLlmRoute(ctx, options.model)
  if (route === undefined) return undefined

  const llm = getLlmRuntime(ctx)
  if (llm === undefined) return undefined

  const controller = new AbortController()
  const timeout = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const timer = setTimeout(() => { controller.abort() }, timeout)
  const signal = options.signal === undefined
    ? controller.signal
    : AbortSignal.any([options.signal, controller.signal])
  const maxTokens = options.maxTokens ?? DEFAULT_MAX_OUTPUT_TOKENS

  try {
    let text = ''
    let streamErrorCode: string | undefined
    let streamErrorMessage: string | undefined

    if (typeof llm.prepareCall === 'function') {
      const prepared = await llm.prepareCall(
        { provider: route.provider, model: route.model, maxTokens },
        signal,
        (controls, modelInfo) => {
          const effort = selectMinimalReasoningEffort(modelInfo)
          return {
            ...controls,
            ...(effort === undefined ? {} : { reasoningEffort: effort }),
          }
        },
      )
      const userMessage = createUserMessage({
        content: [{ type: 'text', text: user }],
        source: { kind: 'user' },
      })
      const stream: AsyncIterable<StreamChunk> = prepared.stream({
        ...prepared.config,
        system,
        messages: [userMessage],
        signal,
      })
      for await (const chunk of stream) {
        if (chunk.type === 'text-delta') {
          text += chunk.text
        } else if (chunk.type === 'finish' && (chunk.reason.kind === 'error' || chunk.reason.kind === 'aborted')) {
          streamErrorCode = chunk.reason.failure.code
          streamErrorMessage = chunk.reason.failure.message
        }
      }
    } else if (typeof llm.stream === 'function') {
      for await (const chunk of llm.stream({
        provider: route.provider,
        model: route.model,
        system,
        messages: [{ role: 'user', content: [{ type: 'text', text: user }] }],
        temperature: 0,
        maxTokens,
        signal,
      })) {
        if (chunk.type === 'text-delta' && typeof chunk.text === 'string') {
          text += chunk.text
        } else if (
          chunk.type === 'finish'
          && (chunk.reason?.kind === 'error' || chunk.reason?.kind === 'aborted')
        ) {
          streamErrorCode = chunk.reason.failure?.code
          streamErrorMessage = chunk.reason.failure?.message
        }
      }
    } else {
      return undefined
    }

    if (streamErrorMessage !== undefined) {
      if (!options.signal?.aborted) {
        recordLlmFailure(ctx, streamErrorCode, streamErrorMessage, options.logger)
      }
      return undefined
    }

    recordLlmSuccess(ctx)
    const trimmed = text.trim()
    return trimmed.length > 0 ? trimmed : undefined
  } catch (err: unknown) {
    if (!options.signal?.aborted) {
      const code = typeof err === 'object' && err !== null && 'code' in err && typeof err.code === 'string'
        ? err.code
        : (controller.signal.aborted ? 'TIMEOUT' : undefined)
      const message = err instanceof Error ? err.message : String(err)
      recordLlmFailure(ctx, code, message, options.logger)
    }
    return undefined
  } finally {
    clearTimeout(timer)
  }
}

function extractJsonObject(raw: string): Record<string, unknown> | undefined {
  const trimmed = raw.trim()
  if (trimmed === '') return undefined
  const fenced = /```(?:json)?\s*([\s\S]*?)```/iu.exec(trimmed)
  const candidate = fenced?.[1]?.trim() ?? trimmed
  const start = candidate.indexOf('{')
  const end = candidate.lastIndexOf('}')
  if (start === -1 || end <= start) return undefined
  const slice = candidate.slice(start, end + 1)
  for (const attempt of [slice, slice.replace(/,\s*([}\]])/gu, '$1')]) {
    try {
      const parsed: unknown = JSON.parse(attempt)
      if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>
      }
    } catch {
      // Retry with trailing-comma cleanup or reject malformed JSON.
    }
  }
  return undefined
}

function asCleanString(value: unknown, maxLen: number): string | undefined {
  if (typeof value !== 'string') return undefined
  const cleaned = sanitizeReadableText(value)
  if (cleaned.length === 0) return undefined
  return cleaned.slice(0, maxLen)
}

function asRelationLabel(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const normalized = value.normalize('NFC').trim().toLowerCase()
    .replace(/[\s-]+/gu, '_')
    .replace(/[^\p{L}\p{N}_]/gu, '')
    .slice(0, 48)
  return normalized.length >= 2 ? normalized : undefined
}

function parseRelations(value: unknown): MemoryRelationLink[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  const result: MemoryRelationLink[] = []
  for (const item of value.slice(0, 8)) {
    if (typeof item !== 'object' || item === null) continue
    const rec = item as Record<string, unknown>
    const sourceEntity = typeof rec['sourceEntity'] === 'string' ? cleanEntityName(rec['sourceEntity']).slice(0, 80) : ''
    const relation = asRelationLabel(rec['relation'])
    const targetEntity = typeof rec['targetEntity'] === 'string' ? cleanEntityName(rec['targetEntity']).slice(0, 80) : ''
    if (
      sourceEntity.length === 0
      || relation === undefined
      || targetEntity.length === 0
      || sourceEntity.toLowerCase() === targetEntity.toLowerCase()
    ) {
      continue
    }
    const dedupeKey = `${sourceEntity.toLowerCase()}|${relation}|${targetEntity.toLowerCase()}`
    if (seen.has(dedupeKey)) continue
    seen.add(dedupeKey)
    const multiValued = typeof rec['multiValued'] === 'boolean' ? rec['multiValued'] : undefined
    result.push({
      sourceEntity,
      relation,
      targetEntity,
      weight: 1,
      ...(multiValued === undefined ? {} : { multiValued }),
    })
  }
  return result
}

function parseEntityMentions(value: unknown): ExtractedEntityMention[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  const mentions: ExtractedEntityMention[] = []
  for (const item of value.slice(0, 16)) {
    if (typeof item !== 'object' || item === null) continue
    const rec = item as Record<string, unknown>
    const name = typeof rec['name'] === 'string' ? cleanEntityName(rec['name']).slice(0, 80) : ''
    if (name.length === 0) continue
    const key = name.toLowerCase()
    if (seen.has(key)) continue
    const rawType = typeof rec['type'] === 'string' ? rec['type'].trim().toLowerCase() : 'concept'
    const type: ExtractedEntityType = VALID_ENTITY_TYPES.has(rawType as ExtractedEntityType)
      ? (rawType as ExtractedEntityType)
      : 'concept'
    const context = asCleanString(rec['context'], 220) ?? name
    seen.add(key)
    mentions.push({ name, type, context })
  }
  return mentions
}

function parseProcedures(value: unknown): ExtractedProcedureCandidate[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  const procedures: ExtractedProcedureCandidate[] = []
  for (const item of value.slice(0, 4)) {
    if (typeof item !== 'object' || item === null) continue
    const rec = item as Record<string, unknown>
    const name = asCleanString(rec['name'], 80)
    const description = asCleanString(rec['description'], 360)
    if (name === undefined || description === undefined || description.length < 8) continue
    const key = name.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    const rawSkill = asCleanString(rec['skill'], 64)
    const skill = rawSkill !== undefined
      ? rawSkill.toLowerCase().replace(/[^a-z0-9\p{Script=Han}_-]+/gu, '-').replace(/^-+|-+$/gu, '') || 'workflow'
      : name.toLowerCase().replace(/[^a-z0-9\p{Script=Han}_-]+/gu, '-').replace(/^-+|-+$/gu, '').slice(0, 48) || 'workflow'
    procedures.push({ name, skill, description })
  }
  return procedures
}

function parseCommitments(value: unknown): EpisodeCommitment[] {
  if (!Array.isArray(value)) return []
  const commitments: EpisodeCommitment[] = []
  for (const item of value.slice(0, 6)) {
    if (typeof item !== 'object' || item === null) continue
    const rec = item as Record<string, unknown>
    const what = asCleanString(rec['what'], 220)
    if (what === undefined || what.length < 4) continue
    const to = asCleanString(rec['to'], 64) ?? 'owner'
    const rawDue = typeof rec['dueIso'] === 'string' ? rec['dueIso'].trim() : undefined
    const due = rawDue !== undefined && !Number.isNaN(Date.parse(rawDue)) ? new Date(rawDue) : undefined
    commitments.push({ to, what, ...(due === undefined ? {} : { due }) })
  }
  return commitments
}

function parseFacts(
  value: unknown,
  existingIds: ReadonlySet<string>,
  defaultLayer?: MemoryScopeLayer,
): ExtractedFactCandidate[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  const results: ExtractedFactCandidate[] = []
  for (const rawItem of value.slice(0, 10)) {
    if (typeof rawItem !== 'object' || rawItem === null) continue
    const rec = rawItem as Record<string, unknown>
    const rawAction = typeof rec['action'] === 'string' ? rec['action'].trim().toUpperCase() : 'ADD'
    if (rawAction === 'NOOP') continue

    const statement = asCleanString(rec['statement'], 320)
    if (statement === undefined || statement.length < 4 || isOpaqueIdentifier(statement)) continue
    const dedupeKey = statement.toLowerCase()
    if (seen.has(dedupeKey)) continue
    seen.add(dedupeKey)

    const rawKind = typeof rec['kind'] === 'string' ? rec['kind'].trim().toLowerCase() : 'fact'
    const kind: MemoryKind = VALID_KINDS.has(rawKind as MemoryKind) ? (rawKind as MemoryKind) : 'fact'

    const rawLayer = typeof rec['layer'] === 'string' ? rec['layer'].trim().toLowerCase() : undefined
    const suggestedLayer: MemoryScopeLayer | undefined = rawLayer !== undefined && VALID_LAYERS.has(rawLayer as MemoryScopeLayer)
      ? (rawLayer as MemoryScopeLayer)
      : defaultLayer

    const entitySet = new Set<string>()
    const entities: string[] = []
    if (Array.isArray(rec['entities'])) {
      for (const rawEnt of rec['entities']) {
        if (typeof rawEnt !== 'string') continue
        const clean = cleanEntityName(rawEnt).slice(0, 80)
        if (clean.length === 0) continue
        const key = clean.toLowerCase()
        if (entitySet.has(key)) continue
        entitySet.add(key)
        entities.push(clean)
        if (entities.length >= 10) break
      }
    }

    const entity = typeof rec['entity'] === 'string' ? cleanEntityName(rec['entity']).slice(0, 80) || undefined : undefined
    if (entity !== undefined && !entitySet.has(entity.toLowerCase())) {
      entitySet.add(entity.toLowerCase())
      entities.unshift(entity)
    }

    const predicate = asRelationLabel(rec['predicate'])
    const relations = parseRelations(rec['relations'])
    for (const rel of relations) {
      for (const endpoint of [rel.sourceEntity, rel.targetEntity]) {
        const key = endpoint.toLowerCase()
        if (!entitySet.has(key) && entities.length < 12) {
          entitySet.add(key)
          entities.push(endpoint)
        }
      }
    }

    const retract = rawAction === 'DELETE' || rec['retract'] === true
    const rawTarget = typeof rec['targetFactId'] === 'string' ? rec['targetFactId'].trim() : undefined
    const targetFactId = rawTarget !== undefined && existingIds.has(rawTarget) ? rawTarget : undefined
    const rawValidFrom = typeof rec['validFromIso'] === 'string' ? rec['validFromIso'].trim() : undefined
    const validFromIso = rawValidFrom !== undefined && !Number.isNaN(Date.parse(rawValidFrom)) ? rawValidFrom : undefined

    results.push({
      statement,
      kind,
      entities,
      ...(entity === undefined ? {} : { entity }),
      ...(predicate === undefined ? {} : { predicate }),
      relations,
      ...(suggestedLayer === undefined ? {} : { suggestedLayer }),
      ...(retract ? { retract: true } : {}),
      ...(targetFactId === undefined ? {} : { targetFactId }),
      ...(validFromIso === undefined ? {} : { validFromIso }),
    })
  }
  return results
}

function buildExistingFactsBlock(existingFacts: readonly ExistingFactContext[]): string {
  if (existingFacts.length === 0) return 'existingActiveFacts: (none)'
  const lines = existingFacts
    .slice(0, 20)
    .map(f => `- [${f.id}] ${f.statement}`)
    .join('\n')
  return `existingActiveFacts:\n${lines}`
}

const SHARED_DISTILLATION_RULES = [
  'You are the semantic memory distillation engine for a Zep/Graphiti + Mem0 bi-temporal knowledge graph.',
  'Extract ONLY durable, high-value atomic memories: user preferences/habits, architectural/product decisions, team norms/policies, concrete project/task/system facts, reusable multi-step workflows, commitments, or explicit retractions.',
  'STRICT DENOISING: Drop greetings, acknowledgements ("好的", "OK", "thanks"), small talk, raw debug logs, stack traces, shell output, boilerplate checklists, and transient filler. If nothing durable should be stored, return empty arrays.',
  'LANGUAGE: Write statements, entity contexts, procedures, and episodeSummary in the primary language of the source text (natural Chinese for Chinese content, natural English for English content).',
  'HUMAN READABILITY: NEVER include raw UUIDs, hex hashes, or internal cantilune:// URIs in any field. Refer to people, agents, projects, tasks, and documents by their human names.',
  'COREFERENCE & TIME: Resolve pronouns ("it", "they", "这个", "他") to concrete entity names and resolve relative dates against referenceTime into ISO-8601 `validFromIso` when stated.',
  'MEM0 RECONCILIATION against existingActiveFacts:',
  '  - If a candidate is already covered with the same meaning -> omit it (or action="NOOP").',
  '  - If it updates, refines, or supersedes an existing fact -> set action="UPDATE", targetFactId="<exact id>", and canonical entity + predicate.',
  '  - If the source explicitly retracts or invalidates an existing fact -> set action="DELETE", retract=true, targetFactId="<exact id>".',
  '  - Otherwise -> action="ADD".',
  'SCOPE LAYERS: global (personal user preferences/profile), space (team/org rules, shared docs, goals), project (project architecture, tech stack, task status/blockers), agent (agent role/responsibilities), session (task-local working fact).',
  'ZEP ENTITY ONTOLOGY & EDGES:',
  '  - Classify key entities in `entityMentions` with type in "person"|"agent"|"project"|"document"|"technology"|"concept" and a crisp 1-sentence factual context.',
  '  - Emit directed `relations` with snake_case `relation` (e.g. uses, depends_on, owns, assigned_to, blocked_by, deploys_on, belongs_to, prefers, migrated_to) and boolean `multiValued` (false for single-valued 1:1 slots like deploys_on/lead/preferred_database, true for many-to-many links like depends_on/blocked_by/collaborates_with).',
].join('\n')

/**
 * Use a lightweight `ctx.llm` model to distill one completed conversation turn into denoised atomic facts,
 * Mem0 reconciliation actions, Zep typed entities and directed edges, procedures, commitments, and a crisp episode summary.
 * Returns `undefined` when no LLM route is available, the call times out, or JSON validation fails.
 * @param ctx - Host Cordis context.
 * @param input - Turn text, reference timestamp, existing active facts, and optional execution overrides.
 * @returns validated structured distillation output, or `undefined` when LLM distillation cannot run.
 */
export async function extractTurnWithLlm(
  ctx: Context,
  input: LlmTurnExtractionInput,
): Promise<ExtractedTurnSignals | undefined> {
  const cleanUser = sanitizeReadableText(input.userText).slice(0, 2_400)
  const cleanAssistant = sanitizeReadableText(input.assistantText).slice(0, 2_400)
  if (cleanUser.length === 0 && cleanAssistant.length === 0) {
    return { facts: [], procedures: [], commitments: [], entityMentions: [] }
  }

  const system = [
    SHARED_DISTILLATION_RULES,
    'Return STRICT JSON ONLY with this exact structure:',
    '{"facts":[{"action":"ADD"|"UPDATE"|"DELETE"|"NOOP","statement":string,"kind":"fact"|"preference"|"procedure","layer":"global"|"space"|"project"|"agent"|"session","entities":string[],"entity"?:string,"predicate"?:string,"relations":[{"sourceEntity":string,"relation":string,"targetEntity":string,"multiValued"?:boolean}],"retract"?:boolean,"targetFactId"?:string,"validFromIso"?:string}],"entityMentions":[{"name":string,"type":"person"|"agent"|"project"|"document"|"technology"|"concept","context":string}],"procedures":[{"name":string,"skill":string,"description":string}],"commitments":[{"to":string,"what":string,"dueIso"?:string}],"episodeSummary":string|null}',
  ].join('\n')

  const user = [
    `referenceTime: ${input.nowIso}`,
    buildExistingFactsBlock(input.existingFacts),
    `user:\n${cleanUser || '(empty)'}`,
    `assistant:\n${cleanAssistant || '(empty)'}`,
  ].join('\n\n')

  const raw = await invokeLlmText(ctx, system, user, {
    model: input.model,
    timeoutMs: input.timeoutMs,
    signal: input.signal,
    logger: input.logger,
    maxTokens: DEFAULT_MAX_OUTPUT_TOKENS,
  })
  if (raw === undefined) return undefined

  const parsed = extractJsonObject(raw)
  if (parsed === undefined) return undefined
  if (!Array.isArray(parsed['facts'])) return undefined

  const existingIds = new Set(input.existingFacts.map(f => f.id))
  const facts = parseFacts(parsed['facts'], existingIds)
  const entityMentions = parseEntityMentions(parsed['entityMentions'])
  const procedures = parseProcedures(parsed['procedures'])
  const commitments = parseCommitments(parsed['commitments'])
  const episodeSummary = asCleanString(parsed['episodeSummary'], 280)

  return {
    facts,
    procedures,
    commitments,
    entityMentions,
    ...(episodeSummary === undefined ? {} : { episodeSummary }),
  }
}

/**
 * Use a lightweight `ctx.llm` model to distill one workspace Space page, Comms channel transcript, Project, Task,
 * Goal, or persisted Session transcript into high-signal atomic memories, typed entities, bi-temporal relations,
 * reusable procedures, and a 1-sentence episode summary.
 * Returns `undefined` when no LLM route is available, the call fails, or output is invalid JSON.
 * @param ctx - Host Cordis context.
 * @param input - Workspace source metadata, cleaned body text, reference timestamp, and existing active facts.
 * @returns validated structured distillation output, or `undefined` when LLM distillation cannot run.
 */
export async function extractDocumentWithLlm(
  ctx: Context,
  input: LlmDocumentExtractionInput,
): Promise<ExtractedDocumentSignals | undefined> {
  const cleanTitle = sanitizeReadableText(input.title).slice(0, 160)
  const cleanBody = sanitizeReadableText(stripMarkdownFormatting(input.body)).slice(0, 6_000)
  const hasStructured = input.structuredFields !== undefined && Object.keys(input.structuredFields).length > 0
  if (cleanTitle.length === 0 && cleanBody.length < 8 && !hasStructured) {
    return { facts: [], procedures: [], entityMentions: [] }
  }

  const system = [
    SHARED_DISTILLATION_RULES,
    'You are distilling a workspace artifact (Space page, Comms channel, Project, Task, Goal, or Session transcript).',
    'Synthesize ONLY durable, meaningful knowledge into concise atomic facts. For structured Projects, Tasks, or Goals, summarize substantive ownership, status, dependencies, blockers, milestones, and technical decisions naturally in the artifact\'s language — skip empty placeholders or raw test harness boilerplate.',
    'Return STRICT JSON ONLY with this exact structure:',
    '{"facts":[{"action":"ADD"|"UPDATE"|"DELETE"|"NOOP","statement":string,"kind":"fact"|"preference"|"procedure","layer":"global"|"space"|"project"|"agent"|"session","entities":string[],"entity"?:string,"predicate"?:string,"relations":[{"sourceEntity":string,"relation":string,"targetEntity":string,"multiValued"?:boolean}],"retract"?:boolean,"targetFactId"?:string,"validFromIso"?:string}],"entityMentions":[{"name":string,"type":"person"|"agent"|"project"|"document"|"technology"|"concept","context":string}],"procedures":[{"name":string,"skill":string,"description":string}],"episodeSummary":string|null}',
  ].join('\n')

  const structuredLines = hasStructured
    ? `structuredRecord:\n${JSON.stringify(input.structuredFields, null, 2)}`
    : undefined
  const extraEntities = (input.extraEntities ?? [])
    .map(cleanEntityName)
    .filter(name => name.length > 0)

  const user = [
    `referenceTime: ${input.nowIso}`,
    `sourceKind: ${input.sourceKind}`,
    `defaultLayer: ${input.defaultLayer ?? 'space'}`,
    `title: ${cleanTitle || '(untitled)'}`,
    ...(extraEntities.length > 0 ? [`knownParticipantsOrTags: ${extraEntities.join(', ')}`] : []),
    ...(structuredLines === undefined ? [] : [structuredLines]),
    buildExistingFactsBlock(input.existingFacts),
    `content:\n${cleanBody || '(none)'}`,
  ].join('\n\n')

  const raw = await invokeLlmText(ctx, system, user, {
    model: input.model,
    timeoutMs: input.timeoutMs,
    signal: input.signal,
    logger: input.logger,
    maxTokens: DEFAULT_MAX_OUTPUT_TOKENS,
  })
  if (raw === undefined) return undefined

  const parsed = extractJsonObject(raw)
  if (parsed === undefined) return undefined
  if (!Array.isArray(parsed['facts'])) return undefined

  const existingIds = new Set(input.existingFacts.map(f => f.id))
  const facts = parseFacts(parsed['facts'], existingIds, input.defaultLayer)
  const entityMentions = parseEntityMentions(parsed['entityMentions'])
  const procedures = parseProcedures(parsed['procedures'])
  const episodeSummary = asCleanString(parsed['episodeSummary'], 280)

  return {
    facts,
    procedures,
    entityMentions,
    ...(episodeSummary === undefined ? {} : { episodeSummary }),
  }
}

/**
 * Synthesize a crisp Zep-style 1-2 sentence narrative profile for one canonical entity grounded strictly
 * in its active fact statements.
 * @param ctx - Host Cordis context.
 * @param entityName - canonical entity display name.
 * @param statements - active fact statements mentioning the entity.
 * @param optionsOrSignal - execution options or a bare cancellation signal.
 * @returns concise 1-2 sentence narrative profile, or `undefined` when LLM synthesis is unavailable.
 */
export async function synthesizeEntitySummaryWithLlm(
  ctx: Context,
  entityName: string,
  statements: readonly string[],
  optionsOrSignal?: LlmExtractionOptions | AbortSignal,
): Promise<string | undefined> {
  const cleanName = cleanEntityName(entityName)
  if (cleanName.length === 0 || statements.length === 0) return undefined
  const opts: LlmExtractionOptions = optionsOrSignal instanceof AbortSignal
    ? { signal: optionsOrSignal }
    : (optionsOrSignal ?? {})

  const system = 'Write a crisp, factual 1-2 sentence profile summary for the named entity strictly grounded in the provided facts. Match the language of the facts. Output plain text only, under 260 characters, with no markdown bullets and no raw UUIDs.'
  const user = `Entity: ${cleanName}\nFacts:\n${statements.slice(0, 12).map(s => `- ${sanitizeReadableText(s)}`).join('\n')}`
  const text = await invokeLlmText(ctx, system, user, {
    model: opts.model,
    timeoutMs: opts.timeoutMs ?? 12_000,
    signal: opts.signal,
    logger: opts.logger,
    maxTokens: 240,
  })
  if (text === undefined) return undefined
  const cleaned = sanitizeReadableText(text).slice(0, 320)
  return cleaned.length > 0 ? cleaned : undefined
}
