/** Conversion of store results and the cache of the goal kind. */
import { describe, expect, it, vi } from 'vitest'
import type { StoreResult, StoreUndo } from '@moonweaveai/cantilune-experimental-client-workspace-store/client'
import { outcomeOf, viewOf } from '../src/goals/outcome.ts'

const applied = (undo?: StoreUndo): StoreResult => ({ ok: true, value: null, id: 'a1' as never, patches: [], ...undo === undefined ? {} : { undo } })

describe('outcomeOf', () => {
  it('reports success, with an undo that reports the undo result', async () => {
    expect(outcomeOf(applied())).toEqual({ ok: true })
    const undo = vi.fn(async (): Promise<StoreResult<null>> => ({ ok: false, status: 'refused', reason: { key: 'undo.changed-since' } }))
    const outcome = outcomeOf(applied({ id: 'a1' as never, label: { key: 'x' }, undo }))
    expect(outcome.ok && outcome.undo !== undefined ? await outcome.undo() : null).toEqual({ ok: false, key: 'reason.undo.changed-since' })
  })

  it('names pending approval, a refusal, and an unreachable service', () => {
    expect(outcomeOf({ ok: false, status: 'pending', reason: { key: 'p' }, itemId: 'i' as never })).toEqual({ ok: false, key: 'reason.pending' })
    expect(outcomeOf({ ok: false, status: 'invalid', reason: { key: 'goal.limit' } })).toEqual({ ok: false, key: 'reason.goal.limit' })
    expect(outcomeOf({ ok: false, status: 'unavailable', reason: { key: 'u' }, error: { code: 'x', message: 'm' } })).toEqual({ ok: false, key: 'reason.unavailable' })
  })
})

describe('viewOf', () => {
  const kind = (status: 'idle' | 'loading' | 'ready' | 'error', items: readonly never[] = []) =>
    ({ status, refreshing: false, items, byId: new Map() })

  it('is loading before and during the first read', () => {
    expect(viewOf(undefined)).toEqual({ status: 'loading' })
    expect(viewOf(kind('idle'))).toEqual({ status: 'loading' })
    expect(viewOf(kind('loading'))).toEqual({ status: 'loading' })
  })

  it('is an error only while nothing is cached, and otherwise shows what is cached', () => {
    expect(viewOf(kind('error'))).toEqual({ status: 'error' })
    const goal = { id: 'g' } as never
    expect(viewOf(kind('error', [goal]))).toEqual({ status: 'ready', goals: [goal] })
    expect(viewOf(kind('ready'))).toEqual({ status: 'ready', goals: [] })
  })
})
