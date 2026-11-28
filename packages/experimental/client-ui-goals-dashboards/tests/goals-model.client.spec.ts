/** Numeric, currency, boolean, task rate, and discontinuous value-history behavior. */
import { describe, expect, it } from 'vitest'
import { makeTranslate } from '@moonweaveai/dsh-client-test-runtime'
import { en, zh } from '../src/goals/locales.ts'
import { failureKey, ownerId, targetValue } from '../src/goals/model.ts'
import type { GoalsTranslate } from '../src/goals/model.ts'
import { RemoteError } from '@moonweaveai/dsh-typert-protocol'
import { result } from './goals.support.client.ts'

const t: GoalsTranslate = makeTranslate(en)

describe('Goals presentation model', () => {
  it('keeps locale keys paired and maps safe failure copy', () => {
    expect(Object.keys(en)).toEqual(Object.keys(zh))
    for (const code of ['goals/unauthenticated', 'goals/forbidden', 'gateway/internal'] as const) {
      expect(failureKey(new RemoteError(code, 'secret', {}))).toBe(
        code === 'gateway/internal' ? 'error.generic' : code.replace('goals/', 'error.'),
      )
    }
  })

  it('formats all target types, decreasing targets, and missing measurements', () => {
    expect(targetValue(result(), t)).toBe('50 / 100 people')
    expect(targetValue(result({ target: { kind: 'number', start: 100, goal: 0 } }), t)).toBe('50 / 0')
    expect(targetValue(result({ target: { kind: 'currency', start: 0, goal: 10, currency: 'USD' } }), t)).toBe('50 / 10 USD')
    expect(targetValue(result({ target: { kind: 'boolean' }, current: 1 }), t)).toBe('Complete')
    expect(targetValue(result({ target: { kind: 'boolean' }, current: 0 }), t)).toBe('Incomplete')
    expect(targetValue(result({ target: { kind: 'task-rate' }, current: 0.5 }), t)).toBe('50%')
    expect(targetValue(result({ state: 'no-data' }), t)).toBe('No data yet')
  })

  it('reads all owner identities', () => {
    expect(ownerId({ kind: 'human', principal: 'human' })).toBe('human')
    expect(ownerId({ kind: 'agent', resident: 'agent' as never })).toBe('agent')
    expect(ownerId({ kind: 'circle', circle: 'circle' as never })).toBe('circle')
  })
})
