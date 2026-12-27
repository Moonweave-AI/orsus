/** What rejected model answers, identical requests and the hourly limit may cost. */
import { describe, expect, it, vi } from 'vitest'
import { HOURLY_LIMIT_REASON, MemoryPipelineError } from '../src/errors.ts'
import { gateModelPort, InvalidAnswerBudget, ModelRequestGate } from '../src/model-budget.ts'
import type { MemoryModelPort } from '../src/ports.ts'
import { createTestPipeline, makePrincipal, modelFixtureRows } from './helpers.ts'

const tenant = 'bounds'
const namespace = 'project:bounds'
const principal = makePrincipal(tenant, [namespace])
const worker = makePrincipal(tenant, [namespace], { actorType: 'service' })
const at = '2026-03-01T10:00:00.000Z'

type Request = Parameters<MemoryModelPort['generateJson']>[0]
type Answer = Awaited<ReturnType<MemoryModelPort['generateJson']>>

const rejection = () => new MemoryPipelineError({ code: 'VALIDATION_FAILED', message: 'Truncated structured output' })

function fixture(handler: (request: Request) => unknown, runtime: Readonly<Record<string, number>> = {}) {
  const requests: Request[] = []
  const { pipeline, storage } = createTestPipeline({
    config: { runtime: { transient_retry_base_ms: 1, ...runtime } },
    modelOptions: {
      customJsonHandler: (request) => {
        requests.push(request)
        return handler(request)
      },
    },
  })
  let turn = 0
  const say = async (content: string) => {
    turn += 1
    await pipeline.ingest(principal, {
      namespace, session_id: 'chat', source_id: 'chat', source_event_id: `turn-${String(turn)}`,
      idempotency_key: `turn-${String(turn)}`, event_time: at, speaker_id: 'alice', speaker_role: 'user', content,
    })
  }
  const flush = () => pipeline.flushSession(principal, { namespace, session_id: 'chat' })
  return { pipeline, storage, requests, say, flush }
}

const extractVerbatim = (request: Request) => request.task_type === 'extract_window'
  ? {
    episodes: [],
    assertions: modelFixtureRows(request, 'units').map((row, index) => ({
      statement: String(row['text']), valid_from: at, valid_to: null, unit_indices: [index],
      relations: [{ source: 'Alice', relation: 'notes', target: String(row['text']) }],
    })),
  }
  : undefined

describe('a Writer whose answers are always rejected', () => {
  it.each([
    ['distinct', (message: number, line: number) => `Alice notes item ${String(message)}-${String(line)}.`],
    ['repeated', () => 'Alice keeps the same line.'],
  ])('costs a bounded number of requests for five long messages of %s lines, then none', async (_kind, text) => {
    const { say, flush, requests } = fixture(() => { throw rejection() })
    for (let message = 0; message < 5; message += 1) {
      await say(Array.from({ length: 40 }, (_, line) => text(message, line)).join('\n'))
    }
    const flushed = await flush()
    expect(flushed.unresolved_transition_count).toBe(5)
    // Splitting down to single lines would take about 400 requests.
    expect(requests.length).toBeLessThanOrEqual(32)
    const sent = requests.length
    await flush()
    expect(requests).toHaveLength(sent)
  }, 60_000)

  it('stops the resolver after the same number of rejected answers', async () => {
    const { say, flush, requests } = fixture((request) => {
      if (request.task_type === 'reconcile_state') throw rejection()
      return extractVerbatim(request)
    }, { invalid_answer_limit: 3 })
    await say(Array.from({ length: 16 }, (_, line) => `Alice notes item ${String(line)}.`).join('\n'))
    const flushed = await flush()
    expect(flushed.unresolved_transition_count).toBe(1)
    expect(requests.filter(request => request.task_type === 'reconcile_state')).toHaveLength(3)
  })
})

describe('the tries of one window', () => {
  it('pauses twice as long after each rejected answer, up to thirty seconds, and then throws it', async () => {
    const pauses: number[] = []
    const budget = new InvalidAnswerBudget(8, 1000, async (ms) => { pauses.push(ms) })
    for (let index = 0; index < 7; index += 1) await budget.rejected(rejection())
    expect(pauses).toEqual([1000, 2000, 4000, 8000, 16_000, 30_000, 30_000])
    const last = rejection()
    await expect(budget.rejected(last)).rejects.toBe(last)
    expect(() => { budget.assertOpen() }).toThrow(last)
    expect(pauses).toHaveLength(7)
  })
})

const request = (user: string, sources: readonly string[] = []): Request => ({
  role: 'writer_llm', task_type: 'extract_window', prompt_version: 'p', schema_version: 's',
  system: 'system', user, input_source_ids: sources,
})

const answer = (attempt = 1): Answer => ({
  data: { ok: true },
  model_run: {
    run_id: 'mrun_1', task_type: 'extract_window', model_id: 'm', model_revision: 'r', served_name: 'm',
    prompt_version: 'p', schema_version: 's', input_source_ids: ['a'], input_hash: 'h', temperature: 0,
    max_output_tokens: 1, attempt, status: 'succeeded', validation_status: 'validated',
    usage: { input_tokens: 60, output_tokens: 40 }, latency_ms: 1, cache_hit: false, created_at: at,
  },
})

describe('identical requests', () => {
  it('are sent once while the first is in flight, and the second caller is charged nothing', async () => {
    const gate = new ModelRequestGate({ requestsPerHour: 100, tokensPerHour: 100_000 })
    const reply = Promise.withResolvers<Answer>()
    const dispatch = vi.fn(() => reply.promise)
    const first = gate.run(request('same', ['a']), dispatch)
    const second = gate.run(request('same', ['b']), dispatch)
    reply.resolve(answer())
    expect((await first).model_run.usage).toEqual({ input_tokens: 60, output_tokens: 40 })
    expect((await second).model_run).toMatchObject({
      input_source_ids: ['b'], usage: { input_tokens: 0, output_tokens: 0 }, cache_hit: true,
    })
    expect((await second).model_run.run_id).not.toBe('mrun_1')
    expect(dispatch).toHaveBeenCalledTimes(1)
    await gate.run(request('same'), dispatch)
    expect(dispatch).toHaveBeenCalledTimes(2)
  })
})

describe('the hourly limit', () => {
  it.each([
    ['requests', { requestsPerHour: 2, tokensPerHour: 100_000 }],
    ['tokens', { requestsPerHour: 100, tokensPerHour: 150 }],
  ])('refuses without sending once the %s are used up, and admits again an hour later', async (_kind, limits) => {
    let now = 0
    const gate = new ModelRequestGate(limits, () => now)
    const dispatch = vi.fn(() => Promise.resolve(answer()))
    await gate.run(request('one'), dispatch)
    now = 1000
    await gate.run(request('two'), dispatch)
    await expect(gate.run(request('three'), dispatch)).rejects.toMatchObject({
      code: 'RATE_LIMITED', details: { reason: HOURLY_LIMIT_REASON },
    })
    expect(dispatch).toHaveBeenCalledTimes(2)
    expect(gate.blockedForMs()).toBe(3_599_000)
    now = 3_600_000
    expect(gate.blockedForMs()).toBe(0)
    await gate.run(request('three'), dispatch)
    expect(dispatch).toHaveBeenCalledTimes(3)
  })

  it('counts the repair request of an answer that was still rejected', async () => {
    const gate = new ModelRequestGate({ requestsPerHour: 2, tokensPerHour: 100_000 }, () => 0)
    const failed = new MemoryPipelineError({ code: 'VALIDATION_FAILED', message: 'bad', details: { attempts: 2 } })
    await expect(gate.run(request('one'), () => Promise.reject(failed))).rejects.toBe(failed)
    expect(gate.blockedForMs()).toBeGreaterThan(0)
  })

  it('leaves the other operations of the model port as they are', async () => {
    const { pipeline } = createTestPipeline()
    const gated = gateModelPort(pipeline.models, new ModelRequestGate({ requestsPerHour: 1, tokensPerHour: 1 }))
    expect(await gated.checkHealth()).toEqual(await pipeline.models.checkHealth())
    expect(gated.countTokens?.('four words of text')).toBe(pipeline.models.countTokens?.('four words of text'))
  })

  it('keeps messages waiting instead of marking them, and the worker claims no segment job meanwhile', async () => {
    const { pipeline, storage, say, flush, requests } = fixture(extractVerbatim, { model_requests_per_hour: 1 })
    await say('Alice likes rain.')
    await flush()
    await say('Alice likes tea.')
    const flushed = await flush()
    expect(flushed.derivation_failure?.code).toBe('MODEL_UNAVAILABLE')
    expect(flushed.unresolved_transition_count).toBe(0)
    expect(requests).toHaveLength(1)
    const claimed = vi.spyOn(storage, 'claimRetainJob')
    expect(await pipeline.processNextRetainJob(worker, 'host', { jobType: 'segment' })).toBe(false)
    expect(claimed).not.toHaveBeenCalled()
    await pipeline.processNextRetainJob(worker, 'host')
    expect(claimed.mock.calls.map(([claim]) => claim.job_types)).toEqual([['encode']])
  })
})

describe('an interval whose answers were rejected', () => {
  const embeddedFixture = () => {
    let broken = true
    const built = fixture((request) => {
      if (broken) throw rejection()
      return extractVerbatim(request)
    }, { invalid_answer_limit: 1 })
    return { ...built, repair: () => { broken = false } }
  }

  it('is listed, stays listed while the model still fails, and is organised by a later retry', async () => {
    const { pipeline, storage, say, flush, repair } = embeddedFixture()
    await say('Alice likes rain.')
    expect((await flush()).unresolved_transition_count).toBe(1)
    expect(await storage.listRejectedPieces?.(tenant, 10)).toMatchObject([
      { namespace, session_id: 'chat', seq_start: 1, seq_end: 1 },
    ])
    expect(await pipeline.organisingBacklog(tenant)).toEqual({ rejectedPieces: 1, modelBlockedForMs: 0 })

    expect(await pipeline.retryRejectedPieces(worker)).toEqual({ organised: 0, rejected: 1 })
    expect(await storage.listRejectedPieces?.(tenant, 10)).toHaveLength(1)

    repair()
    expect(await pipeline.retryRejectedPieces(worker)).toEqual({ organised: 1, rejected: 0 })
    const facts = await storage.listFacts({ tenant_id: tenant, namespaces: [namespace], activeOnly: true })
    expect(facts.map(fact => fact.statement)).toEqual(['Alice likes rain.'])
    expect(await storage.listRejectedPieces?.(tenant, 10)).toEqual([])
    expect(await pipeline.retryRejectedPieces(worker)).toEqual({ organised: 0, rejected: 0 })
  })

  it('stays listed and says why when the model cannot be asked', async () => {
    const { pipeline, say, flush, models } = (() => {
      const built = embeddedFixture()
      return { ...built, models: built.pipeline.models }
    })()
    await say('Alice likes rain.')
    await flush()
    vi.spyOn(models, 'generateJson').mockRejectedValue(
      new MemoryPipelineError({ code: 'DEPENDENCY_UNAVAILABLE', message: 'offline' }),
    )
    expect(await pipeline.retryRejectedPieces(worker)).toEqual({ organised: 0, rejected: 0, stopped: 'MODEL_UNAVAILABLE' })
    expect((await pipeline.organisingBacklog(tenant)).rejectedPieces).toBe(1)
  })
})

describe('the model calls of a recall', () => {
  const searchFixture = () => {
    const built = createTestPipeline()
    const generate = vi.spyOn(built.models, 'generateJson')
    const embed = vi.spyOn(built.models, 'embed')
    const search = (options: Parameters<typeof built.pipeline.search>[2] = {}, deadline?: number) =>
      built.pipeline.search(principal, {
        namespace, query: 'What does Alice like?', ...deadline === undefined ? {} : { budget: { deadline_ms: deadline } },
      }, { evidenceMode: 'fact', ...options })
    return { ...built, generate, embed, search }
  }
  const unanswered = () => Promise.withResolvers<never>().promise

  it('embeds the query without waiting for the time the question asks about', async () => {
    const { generate, embed, search } = searchFixture()
    const resolved = Promise.withResolvers<Answer>()
    generate.mockReturnValueOnce(resolved.promise)
    const result = search()
    await vi.waitFor(() => { expect(embed).toHaveBeenCalled() })
    resolved.resolve({ ...answer(), data: { mode: 'longitudinal' } })
    await result
  })

  it('stops at its deadline and returns what was found without the model', async () => {
    const { generate, search } = searchFixture()
    generate.mockImplementation(unanswered)
    const result = await search({}, 100)
    expect(result.query_temporal_mode).toBe('current')
    expect(generate.mock.calls[0]?.[0].signal?.aborted).toBe(true)
  })

  it('asks no more once its caller cancels', async () => {
    const { generate, search } = searchFixture()
    generate.mockImplementation(unanswered)
    const cancel = new AbortController()
    const result = search({ signal: cancel.signal })
    await vi.waitFor(() => { expect(generate).toHaveBeenCalledTimes(1) })
    cancel.abort()
    await result
    expect(generate).toHaveBeenCalledTimes(1)
  })

  it('sends a second identical request when the caller of the first gave up', async () => {
    const gate = new ModelRequestGate({ requestsPerHour: 100, tokensPerHour: 100_000 })
    const gaveUp = new AbortController()
    const reply = Promise.withResolvers<Answer>()
    const first = gate.run({ ...request('same'), signal: gaveUp.signal }, () => reply.promise)
    const second = gate.run(request('same'), () => Promise.resolve(answer()))
    gaveUp.abort()
    reply.reject(new Error('aborted'))
    await expect(first).rejects.toThrow('aborted')
    await expect(second).resolves.toMatchObject({ data: { ok: true } })
  })
})
