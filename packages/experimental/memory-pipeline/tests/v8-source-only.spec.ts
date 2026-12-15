/** Source-only receipts distinguish raw acceptance from authored claims. */
import { expect, it } from 'vitest'
import { PROMPT_VERSIONS } from '../src/prompts.ts'
import { describeRetainProjection } from '../src/retain-projection.ts'
import { createTestPipeline, makePrincipal } from './helpers.ts'
import type { StubModelOptions } from './helpers.ts'

it('reports source-only construction after independent raw acceptance and replays the scoped receipt', async () => {
  const namespace = 'project:source-only'
  const session = { namespace, session_id: 'source-only' } as const
  const principal = makePrincipal('source-only-tests', [namespace])
  const { storage } = createTestPipeline()
  let writerCalls = 0
  const modelOptions = {
    customJsonHandler(input) {
      if (input.task_type !== 'extract_window') return {}
      writerCalls += 1
      expect(input.schema_version).toBe(PROMPT_VERSIONS.extract_window)
      return { episodes: [], assertions: [] }
    },
  } satisfies StubModelOptions
  const create = () => createTestPipeline({ storage, modelOptions }).pipeline
  const pipeline = create()
  const input = {
    ...session, idempotency_key: 'first', source_event_id: 'first', source_id: 'fixture',
    speaker_id: 'operator', speaker_role: 'user' as const, content: 'Checking in.',
  }
  const accepted = await pipeline.ingest(principal, input)
  expect(accepted.source_materialization).toBe('searchable_text')
  expect(accepted.source_disposition).toBeUndefined()
  expect(writerCalls).toBe(0)
  const completed = await pipeline.flushSession(principal, session)
  const receipt = {
    schema_version: 'retain-window-sources.v2', seq_start: 1, seq_end: 1,
    source_dispositions: [{ sequence: 1, disposition: 'source_only' }],
  }
  expect(completed.source_receipts).toEqual([receipt])
  expect(completed.session_source_summary).toMatchObject({
    schema_version: 'retain-session-sources.v2', source_only_source_count: 1, expected_source_count: 1,
    grounded_source_count: 0, nonassertion_source_count: 0, unsupported_source_count: 0, unresolved_source_count: 0,
  })
  expect(completed.added_facts).toEqual([])
  expect(describeRetainProjection(completed)).toEqual({ status: 'partial', reason: 'source_only' })
  expect((await create().flushSession(principal, session)).source_receipts).toEqual([receipt])
  expect(writerCalls).toBe(1)
})
