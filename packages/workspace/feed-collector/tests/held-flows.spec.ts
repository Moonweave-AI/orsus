import { describe, expect, it } from 'vitest'
import { heldFeedFlows } from '../src/held-flows.ts'

describe('held feed flows', () => {
  it('has zero remaining held flows now that all requested flows are wired', () => {
    expect(heldFeedFlows).toEqual([])
  })
})
