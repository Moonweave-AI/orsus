/** Compiled recall rules: request resolution, token estimate, contradiction grouping by trust, and budget packing. */
import { Context } from '@moonweaveai/cordis'
import { SessionId } from '@moonweaveai/orsus-session'
import { describe, expect, it } from 'vitest'
import {
  EpisodeId, FactId, MemoryService, ProcedureId, ResidentId, comparePreferred, conflictPart, conflictingGroups, describeConflict,
  estimateTokens, isValidRecallSize, packBundle, resolveCompile, selectEpisodes,
  type BundleInput, type MemoryEpisodeItem, type MemoryFact, type MemoryItem, type Trust,
  formatCompiledMemoryPrompt,
  recallTokenCeiling,
} from '../src/index.ts'
import { InMemoryMemory } from './in-memory-memory.ts'

const resident = ResidentId('r1')
const at = (day: number): Date => new Date(Date.UTC(2026, 10, day))
const source = { session: SessionId('s'), seq: 1 }

function fact(id: string, statement: string, trust: Trust, validFrom: number, key?: [string, string]): MemoryFact {
  return {
    id: FactId(id), statement, entities: [], validFrom: at(validFrom), source, trust,
    ...key === undefined ? {} : { entity: key[0], predicate: key[1] },
  }
}
const item = (f: MemoryFact, score = 1): MemoryItem => ({ ...f, score, untrustedMarker: f.trust === 'untrusted' })
function episode(id: string, summary: string, trust: Trust, score: number, recorded = 1): MemoryEpisodeItem {
  return { id: EpisodeId(id), session: SessionId('s'), fromSeq: 1, toSeq: 2, summary, trust, recordedAt: at(recorded), score, untrustedMarker: trust === 'untrusted' }
}
const input = (extra: Partial<BundleInput>): BundleInput =>
  ({ facts: [], groups: [], episodes: [], tokenBudget: 100, charsPerToken: 4, untrustedWeight: 0.3, ...extra })

describe('resolveCompile', () => {
  const query = { resident, text: 'x', limit: 5 }
  it('applies recall defaults and keeps the budget', () => {
    const spec = resolveCompile(query, { tokenBudget: 50 }, at(9))
    expect(spec.tokenBudget).toBe(50)
    expect(spec.query).toMatchObject({ asOf: at(9), minTrust: 'untrusted', recordUse: true, entities: [] })
  })
  it('honours an explicit asOf, minTrust, entities, and recordUse', () => {
    const spec = resolveCompile({ ...query, entities: ['a'], minTrust: 'internal', recordUse: false }, { tokenBudget: 1, asOf: at(2) }, at(9))
    expect(spec.query).toMatchObject({ asOf: at(2), minTrust: 'internal', recordUse: false, entities: ['a'] })
  })
  it.each([0, -1, 1.5, Number.NaN])('rejects a budget of %s', (tokenBudget) => {
    expect(() => resolveCompile(query, { tokenBudget }, at(9))).toThrow(expect.objectContaining({ code: 'MEMORY_INVALID_REQUEST' }))
  })
  it('rejects a non-positive limit through the recall rules', () => {
    expect(() => resolveCompile({ ...query, limit: 0 }, { tokenBudget: 5 }, at(9))).toThrow(expect.objectContaining({ code: 'MEMORY_INVALID_REQUEST' }))
  })
})

describe('estimateTokens', () => {
  it('rounds the character count up to whole tokens', () => {
    expect(estimateTokens('', 4)).toBe(0)
    expect(estimateTokens('abcd', 4)).toBe(1)
    expect(estimateTokens('abcde', 4)).toBe(2)
    expect(estimateTokens('abcde', 1)).toBe(5)
  })
})

describe('contradiction grouping', () => {
  const key: [string, string] = ['Acme', 'payout account']
  it('normalizes case, spacing, and Unicode form in the relationship key', () => {
    expect(conflictPart('  Payout   ACCOUNT ')).toBe('payout account')
    expect(conflictPart('é')).toBe('é')
  })
  it('groups only facts that state different things about one relationship', () => {
    const a = fact('a', 'Account is 1', 'internal', 1, key)
    const b = fact('b', 'Account is 2', 'internal', 2, ['acme', 'Payout  Account'])
    const unrelated = fact('c', 'Other', 'internal', 3, ['acme', 'owner'])
    const bare = fact('d', 'No key', 'internal', 4)
    expect(conflictingGroups([a, b, unrelated, bare]).map(group => group.map(f => f.id))).toEqual([[a.id, b.id]])
    expect(conflictingGroups([a, fact('e', 'ACCOUNT  is 1', 'untrusted', 5, key)])).toEqual([])
  })
  it('prefers higher trust, then the later validFrom, then the smaller id', () => {
    const verified = fact('v', 'V', 'verified', 1, key)
    const newerInternal = fact('n', 'N', 'internal', 5, key)
    const olderInternal = fact('o', 'O', 'internal', 4, key)
    const sameInstantA = fact('a', 'A', 'internal', 5, key)
    expect([newerInternal, olderInternal, verified].sort(comparePreferred).map(f => f.id)).toEqual(['v', 'n', 'o'])
    expect([newerInternal, sameInstantA].sort(comparePreferred).map(f => f.id)).toEqual(['a', 'n'])
    expect(comparePreferred(verified, verified)).toBe(0)
    expect(comparePreferred(newerInternal, sameInstantA)).toBeGreaterThan(0)
    expect(describeConflict([olderInternal, verified, newerInternal])).toEqual({
      entity: 'Acme', predicate: 'payout account', preferred: 'v', facts: ['v', 'n', 'o'],
    })
  })
  it('reports no conflict for fewer than two distinct statements or missing metadata', () => {
    expect(describeConflict([])).toBeUndefined()
    expect(describeConflict([fact('a', 'x', 'internal', 1, key)])).toBeUndefined()
    expect(describeConflict([fact('a', 'x', 'internal', 1, key), fact('b', ' X ', 'internal', 2, key)])).toBeUndefined()
    expect(describeConflict([fact('a', 'x', 'internal', 1), fact('b', 'y', 'internal', 2)])).toBeUndefined()
  })
})

describe('packBundle', () => {
  const key: [string, string] = ['Acme', 'payout account']
  const eight = (id: string, trust: Trust = 'internal') => fact(id, id.padEnd(8, '.'), trust, 1)

  it('returns an empty verified bundle for no candidates', () => {
    expect(packBundle(input({}))).toEqual({ facts: [], episodes: [], contradictions: [], trustFloor: 'verified', tokens: 0, omitted: 0 })
  })

  it('fits facts exactly at the budget and drops the next one one token below', () => {
    const facts = [item(eight('a')), item(eight('b'))]
    expect(packBundle(input({ facts, tokenBudget: 4 }))).toMatchObject({ tokens: 4, omitted: 0 })
    const tight = packBundle(input({ facts, tokenBudget: 3 }))
    expect(tight.facts.map(f => f.id)).toEqual(['a'])
    expect([tight.tokens, tight.omitted]).toEqual([2, 1])
  })

  it('returns nothing when even the first unit exceeds a tiny budget', () => {
    const bundle = packBundle(input({ facts: [item(eight('a'))], episodes: [episode('e1', 'abcdefgh', 'internal', 1)], tokenBudget: 1 }))
    expect(bundle).toMatchObject({ facts: [], episodes: [], tokens: 0, omitted: 2, trustFloor: 'verified' })
  })

  it('keeps trying smaller later units after one does not fit', () => {
    const big = item(fact('big', 'x'.repeat(40), 'internal', 1))
    const bundle = packBundle(input({ facts: [big, item(eight('small'))], tokenBudget: 5 }))
    expect(bundle.facts.map(f => f.id)).toEqual(['small'])
    expect(bundle.omitted).toBe(1)
  })

  it('places episodes after facts within the same budget', () => {
    const bundle = packBundle(input({
      facts: [item(eight('a'))],
      episodes: [episode('e1', 'abcdefgh', 'internal', 2), episode('e2', 'abcdefgh', 'internal', 1)],
      tokenBudget: 4,
    }))
    expect(bundle.facts).toHaveLength(1)
    expect(bundle.episodes.map(e => e.id)).toEqual(['e1'])
    expect([bundle.tokens, bundle.omitted]).toEqual([4, 1])
  })

  it('sets the trust floor to the least trusted returned item', () => {
    expect(packBundle(input({ facts: [item(eight('a', 'verified')), item(eight('b', 'internal'))] })).trustFloor).toBe('internal')
    expect(packBundle(input({ facts: [item(eight('a', 'verified'))], episodes: [episode('e', 'abc', 'untrusted', 1)] })).trustFloor).toBe('untrusted')
    expect(packBundle(input({ facts: [item(eight('a', 'verified'))] })).trustFloor).toBe('verified')
  })

  describe('contradictions by trust', () => {
    const verified = fact('v', 'Account is 1', 'verified', 1, key)
    const internal = fact('i', 'Account is 2', 'internal', 2, key)
    const untrusted = fact('u', 'Account is 3', 'untrusted', 3, key)

    it('reports a lower-trust newer fact against the higher-trust older one and prefers the higher', () => {
      const bundle = packBundle(input({ facts: [item(untrusted, 2), item(verified, 1)], groups: [[verified, untrusted]] }))
      expect(bundle.contradictions).toEqual([{ entity: 'Acme', predicate: 'payout account', preferred: 'v', facts: ['v', 'u'] }])
      expect(bundle.facts.map(f => f.id)).toEqual(['v', 'u'])
      expect(bundle.trustFloor).toBe('untrusted')
    })

    it('reports equal-trust facts and prefers the newer', () => {
      const other = fact('i2', 'Account is 4', 'internal', 5, key)
      const bundle = packBundle(input({ facts: [item(internal)], groups: [[internal, other]] }))
      expect(bundle.contradictions[0]).toMatchObject({ preferred: 'i2', facts: ['i2', 'i'] })
    })

    it('pulls non-candidate members in with score zero so the conflict is never shown one-sided', () => {
      const bundle = packBundle(input({ facts: [item(internal, 4)], groups: [[verified, internal]] }))
      expect(bundle.facts.map(f => [f.id, f.score])).toEqual([['v', 0], ['i', 4]])
    })

    it('includes or drops a contradiction as one unit', () => {
      const group = [verified, untrusted]
      const cost = estimateTokens(verified.statement, 4) + estimateTokens(untrusted.statement, 4)
      const fits = packBundle(input({ facts: [item(verified)], groups: [group], tokenBudget: cost }))
      expect(fits.facts).toHaveLength(2)
      const short = packBundle(input({ facts: [item(verified)], groups: [group], tokenBudget: cost - 1 }))
      expect(short).toMatchObject({ facts: [], contradictions: [], omitted: 1 })
    })

    it('ignores groups without two distinct statements', () => {
      const dup = fact('d', 'account is 1', 'internal', 3, key)
      const bundle = packBundle(input({ facts: [item(verified)], groups: [[verified, dup]] }))
      expect(bundle.contradictions).toEqual([])
      expect(bundle.facts.map(f => f.id)).toEqual(['v'])
    })
  })
})

describe('selectEpisodes', () => {
  it('filters by trust, orders by score then recency then id, and truncates', () => {
    const list = [
      episode('b', 's', 'internal', 1, 2), episode('a', 's', 'internal', 1, 2), episode('c', 's', 'internal', 1, 3),
      episode('hi', 's', 'verified', 2), episode('low', 's', 'untrusted', 9),
    ]
    expect(selectEpisodes(list, 'internal', 10).map(e => e.id)).toEqual(['hi', 'c', 'a', 'b'])
    expect(selectEpisodes(list, 'internal', 2).map(e => e.id)).toEqual(['hi', 'c'])
    expect(selectEpisodes([list[0]!, list[0]!], 'untrusted', 5)).toHaveLength(2)
    expect(selectEpisodes([list[0]!, list[1]!], 'untrusted', 5).map(e => e.id)).toEqual(['a', 'b'])
    expect(selectEpisodes([list[1]!, list[0]!], 'untrusted', 5).map(e => e.id)).toEqual(['a', 'b'])
  })
})

describe('a provider without compiled recall', () => {
  it('rejects every v2 operation with MEMORY_INVALID_REQUEST', async () => {
    const ctx = new Context()
    class Bare extends MemoryService {
      recall = () => Promise.resolve([])
      remember = () => Promise.resolve(FactId('x'))
      invalidate = () => Promise.resolve()
      correctFact = () => Promise.resolve()
      consolidate = () => Promise.reject(new Error('unused'))
      listCurrent = () => Promise.resolve({ items: [] })
      recordEpisode = () => Promise.resolve()
    }
    const fiber = ctx.plugin(Bare)
    await fiber
    const memory = ctx.get('memory') as Bare
    const refused = { code: 'MEMORY_INVALID_REQUEST' }
    await expect(memory.compile({ resident, text: 'q', limit: 1 }, { tokenBudget: 5 })).rejects.toMatchObject(refused)
    await expect(memory.snapshotNotes({ resident, content: 'n', takenAt: at(1), trust: 'internal' })).rejects.toMatchObject(refused)
    await expect(memory.latestNotes(resident, at(1))).rejects.toMatchObject(refused)
    await expect(memory.recordProcedure({ resident, name: 'n', skill: 's', description: 'd', source, trust: 'internal' })).rejects.toMatchObject(refused)
    await expect(memory.recordProcedureOutcome(resident, ProcedureId('p'), 'success', at(1))).rejects.toMatchObject(refused)
    await expect(memory.listProcedures(resident, { limit: 1 })).rejects.toMatchObject(refused)
    await expect(memory.maintain({ resident, at: at(1) })).rejects.toMatchObject(refused)
    await fiber.dispose()
  })
})

describe('the in-memory provider', () => {
  it('compiles facts and episodes recorded before the instant', async () => {
    const ctx = new Context()
    const now = { value: at(10) }
    const fiber = ctx.plugin(class extends InMemoryMemory {
      constructor(c: Context) { super(c, () => now.value) }
    })
    await fiber
    const memory = ctx.get('memory') as InMemoryMemory
    await memory.remember({ resident, statement: 'Deploys go out on Tuesday', entities: [], validFrom: at(1), source, trust: 'internal' })
    await memory.recordEpisode({ resident, session: SessionId('s'), fromSeq: 1, toSeq: 2, summary: 'Discussed deploys', commitments: [] })
    now.value = at(20)
    await memory.recordEpisode({ resident, session: SessionId('s'), fromSeq: 3, toSeq: 4, summary: 'Deploys moved', commitments: [], trust: 'untrusted' })
    const later = await memory.compile({ resident, text: 'deploys', limit: 5 }, { tokenBudget: 50 })
    expect(later.episodes.map(e => [e.summary, e.untrustedMarker])).toEqual([['Discussed deploys', false], ['Deploys moved', true]])
    const earlier = await memory.compile({ resident, text: 'deploys', limit: 5 }, { tokenBudget: 50, asOf: at(15) })
    expect(earlier.episodes.map(e => e.summary)).toEqual(['Discussed deploys'])
    expect(earlier.trustFloor).toBe('internal')
    await fiber.dispose()
  })
})

describe('the size of a recalled block', () => {
  it('follows the model window when automatic, named presets, and custom numeric token budgets', () => {
    expect([undefined, 32_000, 200_000, 1_000_000].map(window => recallTokenCeiling('auto', window))).toEqual([2000, 1500, 2000, 6000])
    expect((['small', 'medium', 'large'] as const).map(size => recallTokenCeiling(size, 1_000_000))).toEqual([800, 2000, 6000])
    expect(recallTokenCeiling(3500, 1_000_000)).toBe(3500)
    expect(recallTokenCeiling(10)).toBe(64)
    expect(recallTokenCeiling(500_000)).toBe(128_000)
    expect(recallTokenCeiling(Number.NaN)).toBe(2000)
    expect(isValidRecallSize('auto')).toBe(true)
    expect(isValidRecallSize(64)).toBe(true)
    expect(isValidRecallSize(128_000)).toBe(true)
    expect(isValidRecallSize(63)).toBe(false)
    expect(isValidRecallSize(128_001)).toBe(false)
    expect(isValidRecallSize(100.5)).toBe(false)
    expect(isValidRecallSize('huge')).toBe(false)
  })

  it('says how many matches were left out and how to read them', () => {
    const text = formatCompiledMemoryPrompt({
      facts: [], episodes: [], contradictions: [], tokens: 1, omitted: 3, trustFloor: 'verified', renderedContext: 'kept',
    })
    expect(text).toContain('kept\n\n[memory] 3 more matching memories did not fit here.')
  })
})
