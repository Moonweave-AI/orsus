/** Durable progress is resumed through account-scoped pages, independently of total backlog size. */
import { expect, it, vi } from 'vitest'
import { readSourceCheckpoints } from '../src/source-checkpoints.ts'

it('follows pages while preserving account and source filters', async () => {
  const control = vi.fn(async (_method: string, params: Readonly<Record<string, unknown>>) =>
    params.after === null ? { sources: [{ accountId: 'a', sourceId: 'retry-1', checkpoint: 'pending' }], hasMore: true, nextCursor: 'retry-1' }
      : { sources: [{ accountId: 'a', sourceId: 'retry-2', checkpoint: 'complete' }], hasMore: false, nextCursor: null })
  const rows = await readSourceCheckpoints({ control, sourceCheckpointPaging: true }, 'a', 'retry-', new AbortController().signal)
  expect(rows.map(row => row.sourceId)).toEqual(['retry-1', 'retry-2'])
  expect(control.mock.calls).toEqual([
    ['source_checkpoint_page', { account: 'a', prefix: 'retry-', after: null, limit: 1000 }],
    ['source_checkpoint_page', { account: 'a', prefix: 'retry-', after: 'retry-1', limit: 1000 }],
  ])
})

it.each(['stalled', 'account', 'prefix'])('refuses a %s page before continuing', async (kind) => {
  const row = { accountId: kind === 'account' ? 'b' : 'a', sourceId: kind === 'prefix' ? 'other' : 'retry-1', checkpoint: 'pending' }
  const control = vi.fn(async () => ({ sources: [row], hasMore: true, nextCursor: 'retry-1' }))
  await expect(readSourceCheckpoints({ control, sourceCheckpointPaging: true }, 'a', 'retry-', new AbortController().signal)).rejects.toThrow('invalid_source_checkpoint_page')
  expect(control.mock.calls.length).toBeLessThanOrEqual(2)
})
