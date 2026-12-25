/** A conversation whose memory request the model could not serve stays pending and is derived by a later flush. */

import { describe, expect, it, vi } from 'vitest'
import { MemoryPipelineError } from '../src/errors.ts'
import { awaitTaskStorage } from '../src/model-task.ts'
import type { MemoryModelPort } from '../src/ports.ts'
import type { QualifiedNamespace } from '../src/types.ts'
import { createTestPipeline, makePrincipal, modelFixtureRows } from './helpers.ts'

type Task = Parameters<MemoryModelPort['generateJson']>[0]['task_type']

const namespace: QualifiedNamespace = 'project:outage'
const session = { namespace, session_id: 'conversation' }
const principal = makePrincipal('default', [namespace])

function conversation(failing: Task, error: Error) {
  const { pipeline, models, storage } = createTestPipeline({
    config: { runtime: { transient_retry_attempts: 0 } },
    modelOptions: {
      customJsonHandler: input => input.task_type !== 'extract_window' ? undefined : {
        episodes: [],
        assertions: modelFixtureRows(input, 'units').map((unit, index) => ({
          statement: unit['text'], valid_from: null, valid_to: null, change_unit_index: null, unit_indices: [index],
          relations: [{ source: 'Kai', relation: 'states', target: unit['text'] }],
        })),
      },
    },
  })
  const say = (event: string, content: string) => pipeline.ingest(principal, {
    ...session, source_id: 'chat', source_event_id: event, idempotency_key: event,
    event_time: '2026-12-01T10:00:00.000Z', speaker_id: 'kai', speaker_role: 'user', content,
  })
  const answer = models.generateJson.bind(models)
  let available = false
  vi.spyOn(models, 'generateJson').mockImplementation(async (input) => {
    if (input.task_type === failing && !available) throw error
    return answer(input)
  })
  const statements = async () => (await storage.listFacts({ tenant_id: 'default', namespaces: [namespace] })).map(fact => fact.statement)
  return { pipeline, storage, say, statements, recover: () => { available = true } }
}

const unavailable = new MemoryPipelineError({ code: 'DEPENDENCY_UNAVAILABLE', message: 'offline' })

describe('memory during a model outage', () => {
  it.each([
    ['is offline', unavailable, 'MODEL_UNAVAILABLE'],
    ['exceeds its deadline', new MemoryPipelineError({ code: 'DEADLINE_EXCEEDED', message: 'slow' }), 'MODEL_UNAVAILABLE'],
    ['limits the rate', new MemoryPipelineError({ code: 'RATE_LIMITED', message: 'busy' }), 'MODEL_UNAVAILABLE'],
    ['is not configured', new MemoryPipelineError({ code: 'LLM_NOT_CONFIGURED', message: 'none' }), 'LLM_NOT_CONFIGURED'],
  ] as const)('keeps the conversation pending while the model %s', async (_name, error, code) => {
    const chat = conversation('extract_window', error)
    await chat.say('one', 'Kai lives in Paris.')
    expect(await chat.pipeline.flushSession(principal, session)).toMatchObject({
      derivation_failure: { code, seq_start: 1, seq_end: 1 }, unresolved_transition_count: 0,
    })
    expect(await chat.statements()).toEqual([])
    chat.recover()
    expect(await chat.pipeline.flushSession(principal, session)).not.toHaveProperty('derivation_failure')
    expect(await chat.statements()).toEqual(['Kai lives in Paris.'])
  })

  it('keeps the message pending when the comparison with known facts fails', async () => {
    const chat = conversation('reconcile_state', unavailable)
    await chat.say('one', 'Kai lives in Paris.')
    await chat.pipeline.flushSession(principal, session)
    await chat.say('two', 'Kai lives in Lyon.')
    expect(await chat.pipeline.flushSession(principal, session)).toMatchObject({
      derivation_failure: { code: 'MODEL_UNAVAILABLE', seq_start: 2, seq_end: 2 },
    })
    expect(await chat.statements()).toEqual(['Kai lives in Paris.'])
    chat.recover()
    expect(await chat.pipeline.flushSession(principal, session)).not.toHaveProperty('derivation_failure')
    expect(await chat.statements()).toContain('Kai lives in Lyon.')
  })

  const locked = Object.assign(new Error('database is locked'), { code: 'ERR_SQLITE_ERROR' })

  it('keeps the message pending when the store cannot record the model run', async () => {
    const chat = conversation('extract_window', unavailable)
    chat.recover()
    await chat.say('one', 'Kai lives in Paris.')
    vi.spyOn(chat.storage, 'recordModelRun').mockRejectedValueOnce(locked)
    expect(await chat.pipeline.flushSession(principal, session)).toMatchObject({
      derivation_failure: { code: 'MODEL_UNAVAILABLE', seq_start: 1, seq_end: 1 }, unresolved_transition_count: 0,
    })
    await chat.pipeline.flushSession(principal, session)
    expect(await chat.statements()).toEqual(['Kai lives in Paris.'])
  })

  it('passes on a refusal of the store unchanged', async () => {
    const refused = new MemoryPipelineError({ code: 'FORBIDDEN_SCOPE', message: 'refused' })
    await expect(awaitTaskStorage(Promise.reject(refused))).rejects.toBe(refused)
  })

  it('loses no message when any one lookup of withdrawn messages fails', async () => {
    const lookups = async (failing?: number): Promise<number> => {
      const chat = conversation('extract_window', unavailable)
      chat.recover()
      await chat.say('one', 'Kai lives in Paris.')
      await chat.pipeline.flushSession(principal, session)
      await chat.say('two', 'Kai plays violin.')
      const lookup = chat.storage.listCancelledRetainObservationIds.bind(chat.storage)
      let calls = 0
      vi.spyOn(chat.storage, 'listCancelledRetainObservationIds').mockImplementation(async (...input) => {
        calls += 1
        if (calls === failing) throw locked
        return lookup(...input)
      })
      await chat.pipeline.flushSession(principal, session).catch((error: unknown) => {
        expect(error instanceof MemoryPipelineError ? error.cause : error).toBe(locked)
      })
      const count = calls
      await chat.pipeline.flushSession(principal, session)
      expect(await chat.statements(), `lookup ${String(failing)} failed`).toEqual(expect.arrayContaining(['Kai lives in Paris.', 'Kai plays violin.']))
      return count
    }
    const total = await lookups()
    expect(total).toBeGreaterThan(3)
    for (let failing = 1; failing <= total; failing += 1) await lookups(failing)
  })

  it.each([
    ['refuses to answer', new MemoryPipelineError({ code: 'DEPENDENCY_UNAVAILABLE', message: 'refused', details: { repeat_later: false } })],
    ['answers in a wrong form', new MemoryPipelineError({ code: 'VALIDATION_FAILED', message: 'malformed' })],
  ])('closes the interval as unresolved when the model %s, so later messages are derived', async (_name, error) => {
    const chat = conversation('extract_window', error)
    await chat.say('one', 'Kai lives in Paris.')
    const first = await chat.pipeline.flushSession(principal, session)
    expect(first).toMatchObject({ unresolved_transition_count: 1 })
    expect(first).not.toHaveProperty('derivation_failure')
    chat.recover()
    await chat.say('two', 'Kai plays violin.')
    await chat.pipeline.flushSession(principal, session)
    expect(await chat.statements()).toEqual(['Kai plays violin.'])
  })
})
