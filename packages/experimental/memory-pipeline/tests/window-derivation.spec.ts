/** Flushing a session window: oversized model requests are split, and each reconcile decision changes memory as named. */
import { describe, expect, it, vi } from 'vitest'
import { MemoryPipelineError } from '../src/errors.ts'
import type { MemoryModelPort } from '../src/ports.ts'
import { createTestPipeline, makePrincipal, modelFixtureRows } from './helpers.ts'

const tenant = 'derivation'
const namespace = 'project:derivation'
const principal = makePrincipal(tenant, [namespace])
const at = '2026-03-01T10:00:00.000Z'

type Request = Parameters<MemoryModelPort['generateJson']>[0]
type Decide = (statement: string) => { readonly op: string; readonly target?: string }

const texts = (request: Request, section: string) => modelFixtureRows(request, section).map(row => String(row['text']))

/** A pipeline whose Writer asserts each source turn verbatim and whose resolver follows `decide`. */
function fixture(options: { readonly config?: Readonly<Record<string, unknown>> } = {}) {
  const requests: Request[] = []
  const script: { decide: Decide; fail: (request: Request) => Error | undefined } = {
    decide: () => ({ op: 'ADD' }), fail: () => undefined,
  }
  const { pipeline, storage, models } = createTestPipeline({
    ...(options.config === undefined ? {} : { config: options.config }),
    modelOptions: {
      customJsonHandler: (request) => {
        requests.push(request)
        const failure = script.fail(request)
        if (failure !== undefined) throw failure
        if (request.task_type === 'extract_window') {
          return {
            episodes: [],
            assertions: texts(request, 'units').map((text, index) => ({
              statement: text, valid_from: at, valid_to: null, unit_indices: [index],
              relations: [{ source: 'Alice', relation: 'notes', target: text }],
            })),
          }
        }
        if (request.task_type !== 'reconcile_state') return undefined
        const facts = modelFixtureRows(request, 'existing_facts')
        return {
          decisions: modelFixtureRows(request, 'candidates').map((candidate) => {
            const { op, target } = script.decide(String(candidate['statement']))
            const found = facts.find(fact => fact['statement'] === target)
            return {
              assertion_index: candidate['assertion_index'], op, refined_statement: null, effective_at: null,
              target_fact_ids: found === undefined ? [] : [found['fact_id']],
            }
          }),
        }
      },
    },
  })
  let turn = 0
  const say = async (...contents: readonly string[]) => {
    const ids: string[] = []
    for (const content of contents) {
      turn += 1
      const receipt = await pipeline.ingest(principal, {
        namespace, session_id: 'chat', source_id: 'chat', source_event_id: `turn-${String(turn)}`,
        idempotency_key: `turn-${String(turn)}`, event_time: at, speaker_id: 'alice', speaker_role: 'user', content,
      })
      ids.push(receipt.observation_id)
    }
    return ids
  }
  const flush = () => pipeline.flushSession(principal, { namespace, session_id: 'chat' })
  const current = async () => (await storage.listFacts({ tenant_id: tenant, namespaces: [namespace], activeOnly: true }))
    .filter(fact => fact.valid_to === null).map(fact => fact.statement).toSorted()
  const sent = (task: string) => requests.filter(request => request.task_type === task)
  return { pipeline, storage, models, script, say, flush, current, sent }
}

const tooLarge = () => new MemoryPipelineError({ code: 'VALIDATION_FAILED', message: 'Truncated structured output' })

describe('reconcile decisions of a window', () => {
  const base = ['Alice lives in Austin.', 'Alice plays violin.', 'Alice owns a dog.', 'Alice drinks coffee.']

  it('adds an assertion whose UPDATE or EXTEND names no offered fact, and ignores a targetless INVALIDATE or NOOP', async () => {
    const { say, flush, current, script } = fixture()
    await say(...base)
    await flush()
    const decisions: Record<string, string> = {
      'Alice update.': 'UPDATE', 'Alice extend.': 'EXTEND', 'Alice invalidate.': 'INVALIDATE', 'Alice noop.': 'NOOP',
    }
    script.decide = statement => ({ op: decisions[statement] ?? 'ADD', target: 'No such fact.' })
    await say(...Object.keys(decisions))
    await flush()
    expect(await current()).toEqual([...base, 'Alice extend.', 'Alice update.'].toSorted())
  })

  it('keeps a replaced fact beside the new one, and extends, ends and leaves the other targets', async () => {
    const { say, flush, current, script } = fixture()
    await say(...base)
    await flush()
    const decisions: Record<string, ReturnType<Decide>> = {
      'Alice lives in Boston.': { op: 'UPDATE', target: 'Alice lives in Austin.' },
      'Alice plays violin nightly.': { op: 'EXTEND', target: 'Alice plays violin.' },
      'Alice gave the dog away.': { op: 'INVALIDATE', target: 'Alice owns a dog.' },
      'Alice still drinks coffee.': { op: 'NOOP', target: 'Alice drinks coffee.' },
    }
    script.decide = statement => decisions[statement] ?? { op: 'ADD' }
    await say(...Object.keys(decisions))
    const flushed = await flush()
    expect(flushed.invalidated_fact_ids).toHaveLength(1)
    const statements = await current()
    expect(statements).toContain('Alice lives in Boston.')
    expect(statements).toContain('Alice plays violin nightly.')
    expect(statements).toContain('Alice drinks coffee.')
    // A replacement is a conflict: a person decides which statement holds.
    expect(statements).toContain('Alice lives in Austin.')
    expect(statements).not.toContain('Alice owns a dog.')
    expect(statements).not.toContain('Alice still drinks coffee.')
  })

  it('records a window the resolver fails on as unresolved and keeps earlier facts', async () => {
    const { say, flush, current, script } = fixture()
    await say(...base)
    await flush()
    script.fail = request => request.task_type === 'reconcile_state' ? new Error('resolver broke') : undefined
    await say('Alice lives in Boston.')
    const flushed = await flush()
    expect(flushed).toMatchObject({
      unresolved_transition_count: 1,
      session_source_summary: { unresolved_source_count: 1, grounded_source_count: 4 },
    })
    expect(await current()).toEqual(base.toSorted())
  })

  it('asks again in halves when the resolver output for a batch cannot be recovered', async () => {
    const { say, flush, current, script, sent } = fixture()
    script.fail = request => request.task_type === 'reconcile_state' && modelFixtureRows(request, 'candidates').length > 1
      ? tooLarge() : undefined
    await say(...base.slice(0, 2))
    await flush()
    expect(await current()).toEqual(base.slice(0, 2).toSorted())
    expect(sent('reconcile_state').map(request => modelFixtureRows(request, 'candidates').length)).toEqual([2, 1, 1])
  })
})

describe('extraction requests of a window', () => {
  it('asks again in halves, the right half reading the left, when the Writer output cannot be recovered', async () => {
    const { say, flush, current, script, sent } = fixture()
    script.fail = request => request.task_type === 'extract_window' && texts(request, 'units').length > 1
      ? tooLarge() : undefined
    await say('Alice likes tea.', 'Alice likes jam.')
    await flush()
    expect(await current()).toEqual(['Alice likes jam.', 'Alice likes tea.'])
    const right = sent('extract_window').find(request => texts(request, 'units').join() === 'Alice likes jam.')
    expect(right === undefined ? [] : texts(right, 'recent_context')).toEqual(['Alice likes tea.'])
  })

  it('splits a request over budget, then drops earlier context from a single turn still over budget', async () => {
    const { say, flush, current, models, sent } = fixture()
    await say('Alice likes rain.')
    await flush()
    const planned: number[] = []
    Object.assign(models, {
      planStructuredRequest: (request: { readonly task_type: string; readonly user: string }) => {
        const units = request.task_type === 'extract_window' ? (request.user.match(/"index":/g) ?? []).length : 0
        if (units > 0) planned.push(units)
        return Promise.resolve({ within_budget: units === 0 })
      },
    })
    await say('Alice likes tea.', 'Alice likes jam.')
    await flush()
    expect(planned).toEqual([2, 1, 1])
    const singles = sent('extract_window').slice(1)
    expect(singles.map(request => texts(request, 'units'))).toEqual([['Alice likes tea.'], ['Alice likes jam.']])
    expect(singles.map(request => texts(request, 'recent_context'))).toEqual([[], []])
    expect(await current()).toEqual(['Alice likes jam.', 'Alice likes rain.', 'Alice likes tea.'])
  })
})

describe('a flush and the state around its window', () => {
  it('sends no earlier context once every earlier turn is cancelled', async () => {
    const { storage, say, flush, sent } = fixture()
    const earlier = await say('Alice likes rain.')
    await flush()
    vi.spyOn(storage, 'listCancelledRetainObservationIds').mockImplementation((_tenant, _namespace, ids) =>
      Promise.resolve(new Set(ids.filter(id => earlier.includes(id)))))
    await say('Alice likes tea.')
    await flush()
    const request = sent('extract_window').at(-1)
    expect(request === undefined ? undefined : texts(request, 'recent_context')).toEqual([])
  })

  it('stops before reserving a window whose turn is cancelled while it is prepared', async () => {
    const { storage, say, flush, sent } = fixture()
    const ids = await say('Alice likes rain.')
    const passages = storage.getSourcePassages.bind(storage)
    vi.spyOn(storage, 'getSourcePassages').mockImplementation((request) => {
      vi.spyOn(storage, 'listCancelledRetainObservationIds').mockResolvedValue(new Set(ids))
      return passages(request)
    })
    await expect(flush()).rejects.toMatchObject({ code: 'SOURCE_REVOKED' })
    expect(await storage.getRetainCheckpoint(tenant, namespace, 'chat')).toBeNull()
    expect(sent('extract_window')).toEqual([])
  })

  it('commits a window’s facts when their embeddings cannot be computed', async () => {
    const { models, say, flush, current } = fixture()
    await say('Alice likes rain.')
    vi.spyOn(models, 'embed').mockRejectedValue(new Error('encoder offline'))
    await flush()
    expect(await current()).toEqual(['Alice likes rain.'])
  })

  it('consolidates the scope once committed tokens reach the trigger', async () => {
    const { pipeline, storage, say, flush } = fixture({ config: { reflect: { consolidation_trigger_tokens: 1 } } })
    const scanned = vi.spyOn(storage, 'listActiveGraphForConsolidation')
    await say('Alice likes rain.')
    await flush()
    await pipeline.waitForConsolidation()
    expect(scanned).toHaveBeenCalledWith(tenant, namespace)
  })
})
