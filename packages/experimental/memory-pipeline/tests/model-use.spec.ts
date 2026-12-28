/** What memory asks its models for: the person's own limit, work a person waits on, and no repeated summaries. */

import { describe, expect, it, vi } from 'vitest'
import { MemoryPipelineError } from '../src/errors.ts'
import { createModelGate, ModelRequestGate } from '../src/model-budget.ts'
import type { MemoryModelPort } from '../src/ports.ts'
import { createTestPipeline, makePrincipal, modelFixtureRows } from './helpers.ts'

type Request = Parameters<MemoryModelPort['generateJson']>[0]
type Answer = Awaited<ReturnType<MemoryModelPort['generateJson']>>

const request = (user: string, task = 'extract_window'): Request => ({
  role: 'writer_llm', task_type: task, prompt_version: 'v', schema_version: 'v', system: 's', user, input_source_ids: [],
})

const answer = (): Answer => ({
  data: {},
  model_run: {
    run_id: 'mrun_1', task_type: 'extract_window', model_id: 'm', model_revision: 'r', served_name: 'm', prompt_version: 'v',
    schema_version: 'v', input_source_ids: [], input_hash: 'h', temperature: 0, max_output_tokens: 1, attempt: 1,
    status: 'succeeded', validation_status: 'validated', usage: { input_tokens: 6, output_tokens: 4 }, latency_ms: 1,
    cache_hit: false, created_at: '2026-12-01T00:00:00.000Z',
  },
})

const reply = () => Promise.resolve(answer())
const runtime = { runtime: { model_requests_per_hour: 1, model_tokens_per_hour: 1000 } }

describe('the person\'s hourly limit', () => {
  it('replaces the configured one, and zero removes it', async () => {
    const person: { limit?: number } = {}
    const gate = createModelGate(runtime, () => 0, () => person.limit)
    await gate.run(request('one'), reply)
    await expect(gate.run(request('two'), reply)).rejects.toMatchObject({ code: 'RATE_LIMITED' })
    person.limit = 0
    await gate.run(request('two'), reply)
    expect(gate.blockedForMs()).toBe(0)
    expect(gate.usage()).toMatchObject({ limit: 0, requests: 2, byTask: { extract_window: 2 } })
  })

  it('does not stop work a person is waiting on, which still counts', async () => {
    const gate = new ModelRequestGate({ requestsPerHour: 1, tokensPerHour: 1000 }, () => 0)
    await gate.run(request('one'), reply)
    await gate.forPerson(() => gate.run(request('refresh', 'synthesize_community'), reply))
    expect(gate.usage()).toMatchObject({ requests: 2, byTask: { extract_window: 1, synthesize_community: 1 } })
    await expect(gate.run(request('background'), reply)).rejects.toMatchObject({ code: 'RATE_LIMITED' })
  })

  it.each(['LLM_NOT_CONFIGURED', 'DEPENDENCY_UNAVAILABLE'] as const)(
    'does not count a try that got no answer (%s)', async (code) => {
      const gate = new ModelRequestGate({ requestsPerHour: 1, tokensPerHour: 1000 }, () => 0)
      const failure = new MemoryPipelineError({ code, message: 'no answer' })
      await expect(gate.run(request('one'), () => Promise.reject(failure))).rejects.toBe(failure)
      expect(gate.usage().requests).toBe(0)
      await gate.run(request('one'), reply)
    })
})

describe('background summaries', () => {
  it('ask the model again only when what they summarise has changed', async () => {
    const at = '2026-03-01T10:00:00.000Z'
    const { pipeline, models } = createTestPipeline({
      modelOptions: {
        customJsonHandler: input => input.task_type !== 'extract_window' ? undefined : {
          episodes: [],
          assertions: modelFixtureRows(input, 'units').map((row, index) => ({
            statement: String(row['text']), valid_from: at, valid_to: null, unit_indices: [index],
            relations: [{ source: 'Alice', relation: 'likes', target: 'rain' }],
          })),
        },
      },
    })
    const namespace = 'project:use'
    const principal = makePrincipal('use', [namespace])
    const say = (text: string, sequence: number) => pipeline.ingest(principal, {
      namespace, session_id: 's1', source_id: 'chat', source_event_id: `e${String(sequence)}`,
      idempotency_key: `e${String(sequence)}`, event_time: '2026-03-01T10:00:00.000Z',
      speaker_id: 'u', speaker_role: 'user', content: text,
    })
    await say('Alice likes rain.', 1)
    await pipeline.flushSession(principal, { namespace, session_id: 's1' })
    const asked = vi.spyOn(models, 'generateJson')
    const summaries = () => asked.mock.calls.filter(([input]) => input.task_type === 'synthesize_community').length

    await pipeline.reflect(principal, { namespace, force: false })
    const first = summaries()
    expect(first).toBeGreaterThan(0)
    // The log moves, but nothing that is summarised does.
    await say('Bob waits.', 2)
    await pipeline.reflect(principal, { namespace, force: false })

    expect(summaries()).toBe(first)
  })
})
