/** Small input rules of the pipeline: model timestamps, exported Writer traces, and the text shown for open conflicts. */
import { createEmbeddedMemoryStorage } from '@moonweaveai/orsus-experimental-memory-embedded'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { groupOpenConflicts, renderOpenConflicts } from '../src/conflicts.ts'
import { describeRequestedTask } from '../src/adapters/structured-task.ts'
import { runWeightedLabelPropagation } from '../src/consolidate.ts'
import { proposeStructuredFacts } from '../src/retain.ts'
import { MemoryTelemetry } from '../src/telemetry.ts'
import type { FactVersionRecord } from '../src/types.ts'
import { normalizeIsoOrNull } from '../src/utils.ts'
import { isWriterDiagnostic, traceWriterRejections, WRITER_REJECTED_TRACE } from '../src/writer-diagnostics.ts'
import { createTestPipeline, makePrincipal } from './helpers.ts'

it('takes a model timestamp only when it names a real instant', () => {
  expect(normalizeIsoOrNull(' 2026-02-01T08:00:00+08:00 ')).toBe('2026-02-01T00:00:00.000Z')
  expect([normalizeIsoOrNull(5), normalizeIsoOrNull('  '), normalizeIsoOrNull('soon')]).toEqual([null, null, null])
})

describe('Writer rejection traces', () => {
  const recording = (result: () => Promise<void>) => {
    const spans: { name: string; attributes: unknown }[] = []
    const telemetry = new MemoryTelemetry()
    vi.spyOn(telemetry, 'trace').mockImplementation(async (name, attributes, run) => {
      spans.push({ name, attributes })
      const value = await run({ trace_id: 'trace', span_id: 'span' })
      await result()
      return value
    })
    return { spans, telemetry }
  }

  it('records the rejected field paths once, and nothing when there are none', async () => {
    const { spans, telemetry } = recording(() => Promise.reject(new Error('exporter down')))
    traceWriterRejections(telemetry, [])
    traceWriterRejections(telemetry, [{ reason: 'invalid_envelope', path: '$' }, { reason: 'invalid_operation', path: '$/claims' }])
    await new Promise(resolve => setImmediate(resolve))
    expect(spans).toEqual([{ name: WRITER_REJECTED_TRACE, attributes: { count: 2, paths: '$,$/claims' } }])
  })

  it('accepts a stored trace row only with known fields', () => {
    expect(isWriterDiagnostic({ reason: 'invalid_envelope', path: '$', row: 0 })).toBe(true)
    expect(isWriterDiagnostic({ reason: 'invalid_envelope', path: '$', value: 'secret' })).toBe(false)
  })
})

describe('open conflicts', () => {
  const row = (over: Partial<FactVersionRecord>): FactVersionRecord => ({
    fact_id: 'fact', revision: 1, tenant_id: 'tenant', namespace: 'project:a', subject_id: 'project', predicate: 'folder',
    value: 'blue', statement: 'The folder is blue.', qualifiers: {}, polarity: 'positive', modality: 'fact', category: 'work',
    cardinality: 'single', slot_key: 'slot', proposition_key: 'prop', epistemic_kind: 'reported_fact',
    epistemic_status: 'disputed', retention_status: 'active', valid_from: '2026-02-01T00:00:00.000Z', valid_to: null,
    time_precision: 'instant', time_basis: 'event_timestamp', recorded_from: '2026-02-01T00:00:00.000Z', recorded_to: null,
    source_refs: [], independent_evidence_families: [], fact_confidence: null, confidence_kind: 'not_calibrated',
    supersedes_fact_id: null, is_latest: true, mandatory_constraint: false, model_run_id: null, embedding_space_id: null,
    fsrs_state: null, ...over,
  })

  it('leaves out withdrawn and replaced rows, and says nothing without a conflict', () => {
    expect(groupOpenConflicts([
      row({ retention_status: 'archived' }), row({ recorded_to: '2026-03-01T00:00:00.000Z' }),
    ])).toEqual([])
    expect(renderOpenConflicts([])).toBe('')
  })

  it('shows a disputed statement that has no counterpart alone, without presenting it as fact', () => {
    const only = row({})
    const text = renderOpenConflicts([{ first: only, second: undefined, group: [only], reason: 'disputed' }])
    expect(text).toContain('Do not state either statement')
    expect(text).toContain('The folder is blue.')
  })
})

it('orders communities by their first member', () => {
  const linked = new Map([['b', new Map([['c', 1]])], ['c', new Map([['b', 1]])]])
  expect(runWeightedLabelPropagation(['z', 'b', 'c', 'a'], linked).map(cluster => cluster[0])).toEqual(['a', 'b', 'z'])
})

it('describes a requested task before an output ceiling is chosen', () => {
  const schema = { type: 'object' }
  expect(describeRequestedTask({
    role: 'writer_llm', task_type: 'reflect_mental_model', prompt_version: '1', schema_version: '2', system: 's', user: 'u',
    response_schema: schema,
  })).toEqual({ name: 'reflect_mental_model', version: '2', schema })
})

it('keeps one record when a claim arrives again from a later conversation', async () => {
  const embedded = createEmbeddedMemoryStorage({ dbPath: ':memory:' })
  onTestFinished(() => { embedded.close() })
  const { pipeline, storage } = createTestPipeline({
    storage: embedded,
    modelOptions: {
      customJsonHandler: input => input.task_type !== 'extract_window' ? undefined : {
        episodes: [],
        assertions: [{
          statement: 'Alice plays violin.', valid_from: '2026-01-10T00:00:00.000Z', valid_to: null,
          relations: [{ source: 'Alice', relation: 'plays', target: 'violin' }], unit_indices: [0],
        }],
      },
    },
  })
  const principal = makePrincipal('again', ['project:again'])
  for (const event of ['first', 'second']) {
    await pipeline.ingest(principal, {
      namespace: 'project:again', idempotency_key: event, source_event_id: event, session_id: event, source_id: 'chat',
      speaker_id: 'owner', speaker_role: 'user', content: `Alice plays violin, ${event}.`,
    })
    await pipeline.flushSession(principal, { namespace: 'project:again', session_id: event })
  }
  const facts = await storage.listFacts({ tenant_id: 'again', namespaces: ['project:again'], activeOnly: true })
  expect(facts.map(fact => fact.statement)).toEqual(['Alice plays violin.'])
})

it('refuses to restore a fact from anything but its exact prior revision', async () => {
  const { pipeline, storage, models } = createTestPipeline()
  const fact = {
    fact_id: 'fact', revision: 1, tenant_id: 'restore', namespace: 'project:restore',
  } as object as FactVersionRecord
  await expect(proposeStructuredFacts(
    { storage, models, config: pipeline.config, telemetry: pipeline.telemetry },
    makePrincipal('restore', ['project:restore']), { namespace: 'project:restore', actions: [] }, [], { fact },
  )).rejects.toMatchObject({ code: 'VALIDATION_FAILED' })
})
