/** Home decisions map to workspace inbox actions. */
import { describe, expect, it, vi } from 'vitest'
import { workspaceDecider } from '../src/home/workspace-decider.ts'

describe('workspaceDecider', () => {
  it('allows an approval once, denies a rejection, and reports refused ids', async () => {
    const act = vi.fn((_name: string, input: { id: string }) => Promise.resolve(input.id === 'bad' ? { ok: false } : { ok: true }))
    const decider = workspaceDecider({ act } as never)
    expect(await decider.decide({ ids: ['a', 'bad'], decision: 'approved' })).toEqual({
      ok: true, value: { settled: ['a'], failed: [{ id: 'bad', code: 'action-failed' }] },
    })
    expect(act).toHaveBeenCalledWith('allowRequest', { id: 'a', scope: 'once' })
    expect(await decider.decide({ ids: ['b'], decision: 'rejected' })).toEqual({ ok: true, value: { settled: ['b'], failed: [] } })
    expect(act).toHaveBeenCalledWith('denyRequest', { id: 'b' })
  })
})
