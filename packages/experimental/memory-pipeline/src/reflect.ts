/**
 * Orsus Memory v3 Primitive 2 — `Reflect`:
 * Synthesizes evolving consolidated **Mental Models** (`scope_profile` plus recurring `entity:<canonical>`
 * pages) grounded strictly in active facts, MemCells, and source observations so `D_closure` deletion
 * propagates 100% into every Mental Model with zero resurrection.
 * @module @moonweaveai/orsus-experimental-memory-pipeline/src/reflect
 */

import { randomUUID } from 'node:crypto'
import { MemoryPipelineError } from './errors.ts'
import type { MemoryModelPort, MemoryStoragePort } from './ports.ts'
import { buildReflectMentalModelPrompt, PROMPT_VERSIONS } from './prompts.ts'
import { type RetainSessionBuffer, validateAndNormalizeEmbedding } from './retain.ts'
import type { MemoryTelemetry } from './telemetry.ts'
import type {
  FactVersionRecord,
  MemCellRecord,
  MentalModelKind,
  MentalModelRecord,
  PipelineConfig,
  PrincipalContext,
  QualifiedNamespace,
  ReflectScopeResult,
} from './types.ts'
import { authorizeNamespace, sha256Hex } from './utils.ts'

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

const RECOVERABLE_STRUCTURED_OUTPUT_CODES: ReadonlySet<string> = new Set([
  'TRUNCATED_OUTPUT',
  'OUTPUT_TRUNCATED',
  'VALIDATION_FAILED',
  'SCHEMA_VALIDATION_FAILED',
  'INVALID_JSON',
])

function isRecoverableStructuredOutputError(err: unknown): boolean {
  if (err instanceof MemoryPipelineError) {
    return err.code === 'VALIDATION_FAILED'
  }
  if (isPlainRecord(err)) {
    const code = err['code']
    return typeof code === 'string' && RECOVERABLE_STRUCTURED_OUTPUT_CODES.has(code)
  }
  return false
}

function slugifyEntityKey(subjectId: string): string {
  const cleaned = subjectId
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\p{L}\p{N}_-]+/gu, '_')
    .replace(/^_+|_+$/gu, '')
  return cleaned.length > 0 ? cleaned.slice(0, 64) : 'general'
}

/** Dependencies required to execute v3 Reflect consolidation. */
export interface ReflectDeps {
  readonly storage: MemoryStoragePort
  readonly models: MemoryModelPort
  readonly config: PipelineConfig
  readonly telemetry: MemoryTelemetry
  readonly buffer: RetainSessionBuffer
  readonly now?: () => Date
}

/** Options controlling one `reflectScope` run. */
export interface ReflectScopeInput {
  readonly tenant_id?: string | undefined
  readonly namespace: QualifiedNamespace
  /** When true, run consolidation even if fewer than `config.reflect.min_new_facts` accumulated. */
  readonly force?: boolean | undefined
}

async function synthesizeAndUpsertModel(
  deps: ReflectDeps,
  tenantId: string,
  namespace: QualifiedNamespace,
  spec: {
    readonly model_kind: MentalModelKind
    readonly model_key: string
    readonly default_title: string
    readonly previous: MentalModelRecord | undefined
    readonly facts: readonly FactVersionRecord[]
    readonly memcells: readonly MemCellRecord[]
  },
  nowIso: string,
): Promise<{ readonly model: MentalModelRecord; readonly model_run_id: string } | null> {
  if (spec.facts.length === 0 || deps.storage.upsertMentalModel === undefined) return null

  const factIds = spec.facts.map(f => f.fact_id)
  const memcellIds = [
    ...new Set([
      ...spec.memcells.map(m => m.memcell_id),
      ...spec.facts.map(f => f.source_memcell_id).filter((id): id is string => typeof id === 'string' && id.length > 0),
    ]),
  ]
  const observationIds = [
    ...new Set([
      ...spec.facts.flatMap(f => f.source_refs.map(r => r.observation_id)),
      ...spec.memcells.flatMap(m => m.observation_ids),
    ]),
  ]

  const prompt = buildReflectMentalModelPrompt(
    JSON.stringify({
      model_kind: spec.model_kind,
      model_key: spec.model_key,
      title: spec.previous?.title ?? spec.default_title,
      previous_content: spec.previous?.content ?? null,
      active_facts: spec.facts.slice(0, 60).map(f => ({
        fact_id: f.fact_id,
        subject_id: f.subject_id,
        predicate: f.predicate,
        statement: f.statement,
        valid_from: f.valid_from,
        memory_kind: f.memory_kind ?? f.category,
      })),
      recent_memcells: spec.memcells.slice(0, 8).map(m => ({
        time_start: m.time_start,
        time_end: m.time_end,
        text: m.text.slice(0, 500),
      })),
    }),
  )

  let generated: Awaited<ReturnType<MemoryModelPort['generateJson']>>
  try {
    generated = await deps.models.generateJson<unknown>({
      role: 'writer_llm',
      task_type: 'reflect_mental_model',
      prompt_version: PROMPT_VERSIONS.reflect_mental_model,
      schema_version: 'reflect_mental_model.v3',
      system: prompt.system,
      user: prompt.user,
      input_source_ids: factIds.slice(0, 40),
      max_output_tokens: deps.config.runtime.reflect_max_output_tokens,
      deadline_ms: deps.config.runtime.llm_deadline_ms,
    })
  } catch (err: unknown) {
    if (!isRecoverableStructuredOutputError(err)) throw err
    // Per-model structured output truncation/validation error skips this Mental Model without aborting reflect().
    deps.telemetry.incrementCounter('memory_v3_reflect_model_skipped_total', 1, { model_kind: spec.model_kind })
    return null
  }
  await deps.storage.recordModelRun({ ...generated.model_run, tenant_id: tenantId })

  if (!isPlainRecord(generated.data)) return null
  const content = typeof generated.data['content'] === 'string' ? generated.data['content'].trim() : ''
  if (content.length === 0) return null
  const title = typeof generated.data['title'] === 'string' && generated.data['title'].trim().length > 0
    ? generated.data['title'].trim()
    : spec.previous?.title ?? spec.default_title

  let vector: readonly number[] | undefined
  try {
    const emb = await deps.models.embed({
      texts: [`${title}\n${content}`],
      role: 'document',
      embedding_space_id: deps.config.runtime.embedding_space_id,
      deadline_ms: deps.config.runtime.rerank_deadline_ms,
    })
    const first = emb.vectors[0]
    if (first !== undefined) {
      vector = validateAndNormalizeEmbedding(first, deps.config.runtime.embedding_dim)
    }
  } catch {
    vector = undefined
  }

  const record: MentalModelRecord = {
    model_id: spec.previous?.model_id ?? `mm_${randomUUID().replaceAll('-', '').slice(0, 20)}`,
    tenant_id: tenantId,
    namespace,
    model_key: spec.model_key,
    model_kind: spec.model_kind,
    title,
    content,
    source_fact_ids: factIds,
    source_memcell_ids: memcellIds,
    source_observation_ids: observationIds,
    version: (spec.previous?.version ?? 0) + 1,
    dirty: false,
    content_hash: sha256Hex(`${tenantId}|${namespace}|${spec.model_key}|${content}`),
    embedding_space_id: deps.config.runtime.embedding_space_id,
    ...(vector === undefined ? {} : { embedding_vector: vector }),
    updated_at: nowIso,
  }

  const saved = await deps.storage.upsertMentalModel(record)
  return { model: saved, model_run_id: generated.model_run.run_id }
}

/**
 * Run structured LLM `Reflect` consolidation over a namespace, updating the scope's `scope_profile`
 * Mental Model and recurring `entity:<canonical>` Mental Models (`>= config.reflect.entity_min_facts`).
 * @param deps - storage, models, config, telemetry, buffer, and clock.
 * @param principal - server-authenticated principal.
 * @param input - target namespace and optional `force` override.
 * @returns updated Mental Models, optional skip reason, and audited model run IDs.
 */
export async function reflectScope(
  deps: ReflectDeps,
  principal: PrincipalContext,
  input: ReflectScopeInput,
): Promise<ReflectScopeResult> {
  const scope = authorizeNamespace(principal, input.namespace, 'write', input.tenant_id)
  const nowIso = (deps.now ?? (() => new Date()))().toISOString()

  return deps.telemetry.trace(
    'memory.v3.reflect',
    { namespace: scope.namespace, force: input.force === true },
    async () => {
      if (deps.storage.upsertMentalModel === undefined || deps.storage.listMentalModels === undefined) {
        return {
          namespace: scope.namespace,
          updated_models: [],
          skipped_reason: 'storage_missing_mental_model_port',
          model_run_ids: [],
        }
      }

      const [activeFacts, existingModels] = await Promise.all([
        deps.storage.listFacts({
          tenant_id: scope.tenant_id,
          namespaces: [scope.namespace],
          activeOnly: true,
          recorded_time_cutoff: nowIso,
          limit: 400,
        }),
        deps.storage.listMentalModels({
          tenant_id: scope.tenant_id,
          namespaces: [scope.namespace],
          limit: 100,
        }),
      ])

      if (activeFacts.length === 0) {
        return {
          namespace: scope.namespace,
          updated_models: [],
          skipped_reason: 'no_active_facts',
          model_run_ids: [],
        }
      }

      const newFactCount = deps.buffer.getNewFactCount(scope.tenant_id, scope.namespace)
      const hasDirtyModel = existingModels.some(m => m.dirty)
      if (
        input.force !== true
        && !hasDirtyModel
        && newFactCount < deps.config.reflect.min_new_facts
        && existingModels.some(m => m.model_key === 'scope_profile')
      ) {
        return {
          namespace: scope.namespace,
          updated_models: [],
          skipped_reason: 'below_min_new_facts',
          model_run_ids: [],
        }
      }

      const existingByKey = new Map(existingModels.map(m => [m.model_key, m]))
      const memcellIdsNeeded = [
        ...new Set(
          activeFacts
            .map(f => f.source_memcell_id)
            .filter((id): id is string => typeof id === 'string' && id.length > 0),
        ),
      ].slice(-16)
      const recentMemCells: readonly MemCellRecord[] =
        memcellIdsNeeded.length > 0 && deps.storage.getMemCellsByIds !== undefined
          ? await deps.storage.getMemCellsByIds(scope.tenant_id, [scope.namespace], memcellIdsNeeded, nowIso)
          : []

      const updatedModels: MentalModelRecord[] = []
      const modelRunIds: string[] = []

      // 1. Update scope_profile Mental Model
      const profileRes = await synthesizeAndUpsertModel(
        deps,
        scope.tenant_id,
        scope.namespace,
        {
          model_kind: 'profile',
          model_key: 'scope_profile',
          default_title: 'Scope Profile & Consolidated Knowledge',
          previous: existingByKey.get('scope_profile'),
          facts: activeFacts,
          memcells: recentMemCells,
        },
        nowIso,
      )
      if (profileRes !== null) {
        updatedModels.push(profileRes.model)
        modelRunIds.push(profileRes.model_run_id)
      }

      // 2. Group active facts by canonical entity and update recurring entity Mental Models
      const factsByEntity = new Map<string, { readonly label: string; readonly facts: FactVersionRecord[] }>()
      for (const fact of activeFacts) {
        const key = slugifyEntityKey(fact.subject_id)
        if (key === 'general') continue
        const bucket = factsByEntity.get(key)
        if (bucket !== undefined) {
          bucket.facts.push(fact)
        } else {
          factsByEntity.set(key, { label: fact.subject_id.trim(), facts: [fact] })
        }
      }

      const recurringEntities = [...factsByEntity.entries()]
        .filter(([, bucket]) => bucket.facts.length >= deps.config.reflect.entity_min_facts)
        .sort((a, b) => b[1].facts.length - a[1].facts.length || a[0].localeCompare(b[0]))
        .slice(0, deps.config.reflect.max_entity_models_per_run)

      for (const [slug, bucket] of recurringEntities) {
        const modelKey = `entity:${slug}`
        const entityRes = await synthesizeAndUpsertModel(
          deps,
          scope.tenant_id,
          scope.namespace,
          {
            model_kind: 'entity',
            model_key: modelKey,
            default_title: bucket.label,
            previous: existingByKey.get(modelKey),
            facts: bucket.facts,
            memcells: recentMemCells.filter(mc =>
              bucket.facts.some(f => f.source_memcell_id === mc.memcell_id),
            ),
          },
          nowIso,
        )
        if (entityRes !== null) {
          updatedModels.push(entityRes.model)
          modelRunIds.push(entityRes.model_run_id)
        }
      }

      deps.buffer.resetNewFactCount(scope.tenant_id, scope.namespace)
      deps.telemetry.incrementCounter('memory_v3_reflect_runs_total', 1, {
        updated_count: updatedModels.length,
      })

      return {
        namespace: scope.namespace,
        updated_models: updatedModels,
        model_run_ids: modelRunIds,
      }
    },
  )
}
