import { expect, it, onTestFinished } from 'vitest'
import { InMemoryStorageAdapter } from '../src/adapters/in-memory-storage.ts'
import type { ModelRunRecord } from '../src/types.ts'

it('keeps ephemeral model runs isolated, recent, and amendable until close', async () => {
  const store = new InMemoryStorageAdapter()
  const isolated = new InMemoryStorageAdapter()
  onTestFinished(() => {
    store.close()
    isolated.close()
  })

  const first: ModelRunRecord = {
    tenant_id: 'owner',
    run_id: 'first',
    task_type: 'observe_window',
    model_id: 'test',
    model_revision: '1',
    served_name: 'test',
    prompt_version: '1',
    schema_version: '1',
    input_source_ids: [],
    input_hash: '1',
    temperature: null,
    max_output_tokens: 200,
    attempt: 1,
    status: 'succeeded',
    validation_status: 'validated',
    usage: { input_tokens: 10, output_tokens: 20 },
    latency_ms: null,
    cache_hit: false,
    created_at: '2026-01-02T00:00:00.000Z',
  }
  const second = { ...first, run_id: 'second', created_at: '2026-01-01T00:00:00.000Z' }
  const updated = { ...first, usage: { input_tokens: 10, output_tokens: 30 } }
  const otherTenant = { ...first, tenant_id: 'other' }

  expect(store.getDatabasePath()).toBe(':memory:')
  expect(store.getResolvedSpec().journalMode).toBe('memory')
  await store.recordModelRun(first)
  await store.recordModelRun(otherTenant)
  await store.recordModelRun(second)
  await store.recordModelRun(updated)

  expect(await store.listModelRuns('owner')).toEqual([updated, second])
  expect(await store.listModelRuns('owner', 1)).toEqual([second])
  expect(await store.listModelRuns('owner', 0)).toEqual([second])
  expect(await store.listModelRuns('other')).toEqual([otherTenant])
  expect(await isolated.listModelRuns('owner')).toEqual([])

  store.close()
  store.close()
  await expect(store.listModelRuns('owner')).rejects.toMatchObject({ code: 'VALIDATION_FAILED' })
})
