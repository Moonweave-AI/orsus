import { describe, expect, it } from 'vitest'
import { ResidentId } from '@moonweaveai/dsh-experimental-resident/types'
import { ESTIMATE_FLOOR_MICROS, awardScore, pickAwardee, skillMatch, scoreBids } from '../src/score.ts'
import { sameMember, ownerPrincipalOf } from '../src/members.ts'
import { assertCallState } from '../src/service.ts'
import { TaskCallId } from '../src/types.ts'
import type { TaskBid } from '../src/types.ts'

const bid = (resident: string, load: number, estimate = 10, rate = 1, skills: string[] = []): TaskBid => ({
  resident: ResidentId(resident),
  estimateMicros: estimate,
  load,
  acceptanceRate: rate,
  skills,
  history: '',
  at: 0,
})

describe('award score', () => {
  it('matches required skills, uses the estimate floor, and breaks ties by load then id', () => {
    expect(skillMatch([], ['x'])).toBe(1)
    expect(skillMatch(['a', 'b'], ['b'])).toBe(0.5)
    expect(awardScore(1, bid('a', 0, 0))).toBe(1 / ESTIMATE_FLOOR_MICROS)
    const lowLoad = { bid: bid('z', 0.1, 10), score: 1 }
    const highLoad = { bid: bid('a', 0.9, 10), score: 1 }
    expect(pickAwardee([{ bid: bid('a', 0), score: 1 }, { bid: bid('b', 0), score: 2 }])?.bid.resident)
      .toBe(ResidentId('b'))
    expect(pickAwardee([highLoad, lowLoad])?.bid.resident).toBe(ResidentId('z'))
    const first = { bid: bid('a', 0.2, 10), score: 1 }
    const second = { bid: bid('b', 0.2, 10), score: 1 }
    expect(pickAwardee([second, first])?.bid.resident).toBe(ResidentId('a'))
    expect(pickAwardee([])).toBeUndefined()
    const scored = scoreBids(['typescript'], [bid('r', 0, 10, 1, ['typescript'])], new Map())
    expect(scored[0]?.score).toBeGreaterThan(0)
    const extras = scoreBids(['x'], [bid('r', 0, 10, 1, [])], new Map([[ResidentId('r'), ['x']]]))
    expect(extras[0]?.score).toBeGreaterThan(0)
    expect(ownerPrincipalOf('res-1')).toBe('res-1')
    expect(sameMember({ kind: 'human', principal: 'ada' }, { kind: 'human', principal: 'ada' })).toBe(true)
    expect(sameMember({ kind: 'human', principal: 'ada' }, { kind: 'agent', resident: ResidentId('r') })).toBe(false)
    expect(sameMember({ kind: 'agent', resident: ResidentId('r') }, { kind: 'agent', resident: ResidentId('r') })).toBe(true)
    expect(sameMember({ kind: 'agent', resident: ResidentId('r') }, { kind: 'agent', resident: ResidentId('q') })).toBe(false)
    expect(assertCallState('open')).toBe('open')
    expect(assertCallState('awarded')).toBe('awarded')
    expect(assertCallState('expired')).toBe('expired')
    expect(() => assertCallState('other' as 'open')).toThrow()
    expect(TaskCallId('call-1')).toBe('call-1')
  })
})
