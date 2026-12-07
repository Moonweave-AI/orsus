/** As-of visibility, trust weighting, ordering, and request resolution. */
import { SessionId } from '@moonweaveai/cantilune-session'
import { describe, expect, it } from 'vitest'
import {
  FactId, MemoryError, ResidentId, TRUST_LEVELS, compareListedFacts, compareRecallItems, formatActor,
  isCurrentAt, isTrustAtLeast, leastTrusted, resolveRecallQuery, scoreFact, selectRecall,
  type MemoryFact, type MemoryItem, type RecallSpec, type Trust,
} from '../src/index.ts'

const resident = ResidentId('r1')
const at = (day: number): Date => new Date(Date.UTC(2026, 10, day))

function fact(id: string, validFrom: number, extra: Partial<MemoryFact> = {}): MemoryFact {
  return { id: FactId(id), statement: id, entities: [], validFrom: at(validFrom), source: { session: SessionId('s'), seq: 1 }, trust: 'internal', ...extra }
}
function item(id: string, score: number, validFrom = 1, extra: Partial<MemoryFact> = {}): MemoryItem {
  return { ...fact(id, validFrom, extra), score, untrustedMarker: extra.trust === 'untrusted' }
}
const spec = (extra: Partial<RecallSpec> = {}): RecallSpec => ({ resident, text: '', entities: [], asOf: at(10), recordedBy: at(10), limit: 10, minTrust: 'untrusted', recordUse: true, ...extra })

describe('isCurrentAt', () => {
  it('holds from validFrom inclusive until invalidAt exclusive', () => {
    const f = fact('a', 5, { invalidAt: at(8) })
    expect(isCurrentAt(f, at(4))).toBe(false)
    expect(isCurrentAt(f, at(5))).toBe(true)
    expect(isCurrentAt(f, at(7))).toBe(true)
    expect(isCurrentAt(f, at(8))).toBe(false)
    expect(isCurrentAt(f, at(9))).toBe(false)
  })
  it('holds indefinitely without an invalidAt', () => {
    expect(isCurrentAt(fact('a', 5), at(30))).toBe(true)
  })
})

describe('trust', () => {
  it('orders levels from most to least trusted', () => {
    expect(TRUST_LEVELS).toEqual(['verified', 'internal', 'untrusted'])
    const admitted = (minimum: Trust): Trust[] => TRUST_LEVELS.filter(level => isTrustAtLeast(level, minimum))
    expect(admitted('verified')).toEqual(['verified'])
    expect(admitted('internal')).toEqual(['verified', 'internal'])
    expect(admitted('untrusted')).toEqual(['verified', 'internal', 'untrusted'])
  })

  it('weights and marks untrusted facts only', () => {
    expect(scoreFact(fact('a', 1, { trust: 'untrusted' }), 0.8, 0.5)).toMatchObject({ score: 0.4, untrustedMarker: true, trust: 'untrusted' })
    expect(scoreFact(fact('b', 1, { trust: 'internal' }), 0.8, 0.5)).toMatchObject({ score: 0.8, untrustedMarker: false })
    expect(scoreFact(fact('c', 1, { trust: 'verified' }), 0.8, 0.5)).toMatchObject({ score: 0.8, untrustedMarker: false })
  })

  it('copies exactly the fact fields, keeping invalidAt only when present', () => {
    const open = scoreFact(fact('d', 1), 1, 1)
    expect(Object.keys(open).sort()).toEqual(['entities', 'id', 'score', 'source', 'statement', 'trust', 'untrustedMarker', 'validFrom'])
    const closed = scoreFact({ ...fact('e', 1), invalidAt: at(5), extra: 'dropped' } as MemoryFact, 1, 1)
    expect(closed.invalidAt).toEqual(at(5))
    expect(Object.keys(closed)).not.toContain('extra')
  })
})

describe('resolveRecallQuery', () => {
  const now = at(12)
  it('fills every omitted field explicitly', () => {
    expect(resolveRecallQuery({ resident, text: 'q', limit: 3 }, now)).toEqual({ resident, text: 'q', entities: [], asOf: now, recordedBy: now, limit: 3, minTrust: 'untrusted', recordUse: true })
  })
  it('keeps supplied fields', () => {
    expect(resolveRecallQuery({ resident, text: 'q', entities: ['x'], asOf: at(2), limit: 1, minTrust: 'verified', recordUse: false }, now))
      .toEqual({ resident, text: 'q', entities: ['x'], asOf: at(2), recordedBy: at(2), limit: 1, minTrust: 'verified', recordUse: false })
  })
  it('defaults the knowledge cutoff to asOf and keeps an explicit one', () => {
    expect(resolveRecallQuery({ resident, text: 'q', limit: 1, asOf: at(2) }, now).recordedBy).toEqual(at(2))
    expect(resolveRecallQuery({ resident, text: 'q', limit: 1, asOf: at(2), recordedBy: at(9) }, now).recordedBy).toEqual(at(9))
  })
  it('rejects an invalid recordedBy date', () => {
    expect(() => resolveRecallQuery({ resident, text: 'q', limit: 1, recordedBy: new Date(Number.NaN) }, now))
      .toThrow(expect.objectContaining({ code: 'MEMORY_INVALID_REQUEST' }))
  })
  it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1])('rejects limit %s', (limit) => {
    expect(() => resolveRecallQuery({ resident, text: 'q', limit }, now)).toThrow(expect.objectContaining({ code: 'MEMORY_INVALID_REQUEST' }))
  })
  it('rejects an invalid asOf date', () => {
    const error = (() => { try { resolveRecallQuery({ resident, text: 'q', limit: 1, asOf: new Date(Number.NaN) }, now) } catch (e) { return e } })()
    expect(error).toBeInstanceOf(MemoryError)
    expect(error).toMatchObject({ code: 'MEMORY_INVALID_REQUEST', name: 'MemoryError' })
  })
})

describe('ordering', () => {
  it('ranks by score, then later validFrom, then smaller id', () => {
    const ranked = [item('c', 1, 1), item('b', 1, 3), item('a', 1, 3), item('top', 2, 1)].sort(compareRecallItems)
    expect(ranked.map(entry => entry.id)).toEqual(['top', 'a', 'b', 'c'])
    expect(compareRecallItems(item('a', 1), item('a', 1))).toBe(0)
  })
  it('lists later validFrom first, then smaller id', () => {
    const listed = [fact('c', 1), fact('b', 2), fact('a', 2)].sort(compareListedFacts)
    expect(listed.map(entry => entry.id)).toEqual(['a', 'b', 'c'])
    expect(compareListedFacts(fact('a', 1), fact('a', 1))).toBe(0)
    expect(compareListedFacts(fact('a', 1), fact('b', 1))).toBeLessThan(0)
    expect(compareListedFacts(fact('b', 1), fact('a', 1))).toBeGreaterThan(0)
  })
})

describe('selectRecall', () => {
  it('drops facts that do not hold at asOf, even when the index returned them', () => {
    const candidates = [
      item('future', 9, 11), item('expired', 9, 1, { invalidAt: at(10) }), item('expires-later', 5, 1, { invalidAt: at(11) }),
      item('open', 3, 1), item('starts-now', 4, 10),
    ]
    expect(selectRecall(candidates, spec()).map(entry => entry.id)).toEqual(['expires-later', 'starts-now', 'open'])
  })
  it('reads the past: an invalidated fact is visible before its invalidAt and hidden from it', () => {
    const candidates = [item('old', 2, 1, { invalidAt: at(5) })]
    expect(selectRecall(candidates, spec({ asOf: at(4) })).map(entry => entry.id)).toEqual(['old'])
    expect(selectRecall(candidates, spec({ asOf: at(5) }))).toEqual([])
  })
  it('applies minTrust, then truncates to limit without mutating the input', () => {
    const candidates = [item('u', 9, 1, { trust: 'untrusted' }), item('i', 5), item('v', 4, 1, { trust: 'verified' }), item('i2', 3)]
    const before = candidates.map(entry => entry.id)
    expect(selectRecall(candidates, spec({ minTrust: 'internal' })).map(entry => entry.id)).toEqual(['i', 'v', 'i2'])
    expect(selectRecall(candidates, spec({ minTrust: 'verified' })).map(entry => entry.id)).toEqual(['v'])
    expect(selectRecall(candidates, spec({ limit: 2 })).map(entry => entry.id)).toEqual(['u', 'i'])
    expect(candidates.map(entry => entry.id)).toEqual(before)
  })
})

describe('formatActor', () => {
  it('renders each actor kind', () => {
    expect(formatActor({ kind: 'human', principal: 'p1' })).toBe('human:p1')
    expect(formatActor({ kind: 'agent', resident })).toBe('agent:r1')
    expect(formatActor({ kind: 'system', job: 'consolidation' })).toBe('system:consolidation')
    expect(formatActor({ kind: 'system', job: 'supersession' })).toBe('system:supersession')
  })
  it('fails on an actor kind outside the union', () => {
    expect(() => formatActor({ kind: 'robot' } as never)).toThrow('unreachable variant in memory actor kind')
  })
})

describe('leastTrusted', () => {
  const cases: [readonly [Trust, ...Trust[]], Trust][] = [
    [['internal'], 'internal'],
    [['internal', 'untrusted'], 'untrusted'],
    [['untrusted', 'verified', 'internal'], 'untrusted'],
    [['verified', 'internal'], 'internal'],
    [['verified'], 'verified'],
  ]
  it.each(cases)('combines %j into %s', (levels, expected) => {
    expect(leastTrusted(levels)).toBe(expected)
  })
})
