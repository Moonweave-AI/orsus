import { describe, expect, it } from 'vitest'
import { planProgress } from '../src/client/plan-steps.ts'

describe('planProgress', () => {
  it('maps todo statuses to display states and counts them', () => {
    expect(planProgress([
      { content: 'read', status: 'completed' },
      { content: 'edit', status: 'in_progress' },
      { content: 'test', status: 'pending' },
    ])).toEqual({
      steps: [
        { content: 'read', status: 'done' },
        { content: 'edit', status: 'running' },
        { content: 'test', status: 'pending' },
      ],
      done: 1,
      running: 1,
      total: 3,
    })
  })

  it('is empty before the first write', () => {
    expect(planProgress(null)).toEqual({ steps: [], done: 0, running: 0, total: 0 })
    expect(planProgress(undefined).total).toBe(0)
  })
})
