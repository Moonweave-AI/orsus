import { describe, expect, it } from 'vitest'
import {
  presentForgetCall,
  presentForgetResult,
  presentRecallCall,
  presentRecallResult,
  presentRememberCall,
  presentRememberResult,
} from '../src/presentation.ts'

const ok = (meta?: object) => ({ content: [], isError: false, ...meta === undefined ? {} : { meta: meta as never } })
const failed = { content: [], isError: true, meta: { count: 1 } }

describe('pending cards', () => {
  it('title a recall by its query and flatten whitespace', () => {
    expect(presentRecallCall({ query: 'who owns\n  staging' })).toEqual({
      card: 'generic', title: 'Recall: who owns staging', kind: 'search', rawInput: 'who owns\n  staging',
    })
  })

  it('clip a long statement to one line', () => {
    const view = presentRememberCall({ statement: 'a'.repeat(100) })
    expect(view).toMatchObject({ card: 'generic', kind: 'edit', rawInput: 'a'.repeat(100) })
    expect((view as { title: string }).title).toBe(`Remember: ${'a'.repeat(59)}…`)
  })

  it('name the fact and keep the reason as the input of a forget request', () => {
    expect(presentForgetCall({ factId: 'fact-3', reason: 'outdated' })).toEqual({
      card: 'generic', title: 'Request to forget fact-3', kind: 'delete', rawInput: 'outdated',
    })
  })
})

describe('completed cards', () => {
  it('count recalled facts from persisted metadata', () => {
    expect(presentRecallResult({ query: 'q' }, ok({ count: 1 }))).toEqual({ card: 'generic', title: 'Recalled 1 fact' })
    expect(presentRecallResult({ query: 'q' }, ok({ count: 0 }))).toEqual({ card: 'generic', title: 'Recalled 0 facts' })
  })

  it('name the stored fact', () => {
    expect(presentRememberResult({ statement: 's' }, ok({ id: 'fact-9' }))).toEqual({ card: 'generic', title: 'Remembered fact fact-9' })
  })

  it('report both forget request statuses', () => {
    const args = { factId: 'fact-2', reason: 'r' }
    expect(presentForgetResult(args, ok({ requestId: 'x', status: 'pending' }))).toEqual({ card: 'generic', title: 'Forget request for fact-2 is pending' })
    expect(presentForgetResult(args, ok({ requestId: 'x', status: 'already-pending' }))).toEqual({
      card: 'generic', title: 'Forget request for fact-2 was already pending',
    })
  })

  it.each([
    ['failed call', failed],
    ['missing metadata', ok()],
    ['metadata of another shape', ok({ count: 'many', id: 4, status: 'done' })],
    ['array metadata', { content: [], isError: false, meta: [1] }],
  ])('fall back to the raw result for %s', (_label, result) => {
    expect(presentRecallResult({ query: 'q' }, result)).toBeUndefined()
    expect(presentRememberResult({ statement: 's' }, result)).toBeUndefined()
    expect(presentForgetResult({ factId: 'f', reason: 'r' }, result)).toBeUndefined()
  })
})
