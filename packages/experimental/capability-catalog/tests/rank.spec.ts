import { describe, expect, it } from 'vitest'
import { rankEntries, tokenize } from '../src/index.ts'
import { entry, RANKING } from './support.ts'

const names = (query: Parameters<typeof rankEntries>[1], entries = CATALOG): string[] =>
  rankEntries(entries, query, RANKING).map(result => result.entry.name)

const CATALOG = [
  entry('github-search', { description: 'Search repositories', publisher: 'acme' }),
  entry('search', { description: 'Generic search', publisher: 'hobby' }),
  entry('searching-tools', { description: 'Misc', publisher: 'nobody' }),
  entry('notes', { description: 'Take notes and search them', publisher: 'cantilune' }),
  entry('mailer', { description: 'Send mail', publisher: 'cantilune', kind: 'skill' }),
  entry('acme-photos', { description: 'Photo albums', publisher: 'nobody' }),
]

describe('tokenize', () => {
  it('lowercases and splits on anything but letters and digits', () => {
    expect(tokenize('GitHub-Search v2, 日本語!')).toEqual(['github', 'search', 'v2', '日本語'])
    expect(tokenize('  ')).toEqual([])
  })
})

describe('rankEntries', () => {
  it('orders by relevance weighted with trust, and drops entries without a match', () => {
    expect(names({ text: 'search' })).toEqual(['github-search', 'search', 'notes', 'searching-tools'])
  })

  it('weights relevance, evaluator verdict, and publisher trust from the settings', () => {
    const [first] = rankEntries(CATALOG, { text: 'search' }, RANKING)
    expect(first).toMatchObject({ relevance: 1, trust: 'verified', score: 0.75 })
    const shifted = rankEntries(CATALOG, { text: 'search' }, { ...RANKING, weights: { relevance: 0.1, evaluator: 0, trust: 0.9 } })
    expect(shifted.map(result => result.entry.name)).toEqual(['notes', 'github-search', 'search', 'searching-tools'])
  })

  it('counts publisher and cost-note text below name and description matches', () => {
    const pool = [
      entry('alpha', { publisher: 'zeta-labs' }),
      entry('beta', { description: 'zeta tools' }),
      entry('zeta-kit'),
      entry('gamma', { costNotes: 'zeta billed' }),
    ]
    expect(rankEntries(pool, { text: 'zeta' }, RANKING).map(result => [result.entry.name, result.relevance])).toEqual([
      ['zeta-kit', 1], ['beta', 0.5], ['gamma', 0.5], ['alpha', 0.4],
    ])
  })

  it('scores each matched field with the configured field weights', () => {
    const pool = [entry('alpha', { publisher: 'zeta-labs' }), entry('beta', { description: 'zeta tools' }), entry('zeta-kit'), entry('zeta-extra-kit')]
    const fieldWeights = { nameToken: 0.9, nameSubstring: 0.7, description: 0.3, publisher: 0.1 }
    expect(rankEntries(pool, { text: 'zeta' }, { ...RANKING, fieldWeights }).map(result => [result.entry.name, result.relevance])).toEqual([
      ['zeta-extra-kit', 0.9], ['zeta-kit', 0.9], ['beta', 0.3], ['alpha', 0.1],
    ])
    const substring = rankEntries([entry('zetakit')], { text: 'zeta' }, { ...RANKING, fieldWeights })
    expect(substring[0]?.relevance).toBe(0.7)
  })

  it('averages the relevance over the distinct tokens of the query', () => {
    const [result] = rankEntries(CATALOG, { text: 'search github search' }, RANKING)
    expect(result?.entry.name).toBe('github-search')
    expect(result?.relevance).toBe(1)
    const partial = rankEntries([entry('github-search')], { text: 'github unrelated' }, RANKING)
    expect(partial[0]?.relevance).toBe(0.5)
  })

  it('lists every entry by trust and evaluator alone when the text has no letters or digits', () => {
    expect(names({})).toEqual(['notes', 'mailer', 'github-search', 'search', 'acme-photos', 'searching-tools'])
    expect(names({ text: '!!' })).toEqual(names({}))
  })

  it('lets a passing evaluator raise and a failing one lower the score, equal pass rates aside', () => {
    const base = { publisher: 'nobody', description: 'tool' }
    const passing = entry('passing', { ...base, evaluator: { suite: 's', runId: 'r', packVersion: '1', passed: true, passRate: 0.9, failures: [] } })
    const failing = entry('failing', {
      ...base,
      evaluator: { suite: 's', runId: 'r', packVersion: '1', passed: false, passRate: 0.4, failures: ['x'] },
    })
    const unevaluated = entry('unevaluated', base)
    expect(names({ text: 'tool' }, [failing, unevaluated, passing])).toEqual(['passing', 'unevaluated', 'failing'])
  })

  it('orders equal scores by id on every run, whatever the input order', () => {
    const twins = [
      entry('tool-b'),
      entry('tool-a'),
      entry('tool-c', { version: '2.0.0' }),
      entry('tool-c', { version: '1.0.0' }),
    ]
    const expected = ['plugin:tool-a@1.0.0', 'plugin:tool-b@1.0.0', 'plugin:tool-c@1.0.0', 'plugin:tool-c@2.0.0']
    const shuffled = [2, 0, 3, 1].flatMap(position => twins.slice(position, position + 1))
    for (const order of [twins, [...twins].reverse(), shuffled]) {
      expect(rankEntries(order, { text: 'tool' }, RANKING).map(result => result.entry.id)).toEqual(expected)
    }
    expect(new Set(rankEntries(twins, { text: 'tool' }, RANKING).map(result => result.score)).size).toBe(1)
  })

  it('filters by kind and truncates to the limit after ordering', () => {
    expect(names({ kind: 'skill' })).toEqual(['mailer'])
    expect(names({ text: 'search', limit: 2 })).toEqual(['github-search', 'search'])
    expect(names({ limit: 0 })).toEqual([])
  })
})

describe('publisher trust', () => {
  it('gives a publisher name nobody verified the lowest level, even when it names an official publisher', () => {
    const impostor = entry('impostor', { publisher: 'cantilune', publisherEvidence: 'none', description: 'diagram renderer' })
    const genuine = entry('genuine', { publisher: 'acme', publisherEvidence: 'signature', description: 'diagram renderer' })
    const ranked = rankEntries([impostor, genuine], { text: 'diagram' }, RANKING)
    expect(ranked.map(result => [result.entry.name, result.trust])).toEqual([['genuine', 'verified'], ['impostor', 'unknown']])
    const lowest = { ...RANKING, defaultLevel: 'listed' as const }
    expect(rankEntries([impostor], {}, lowest)[0]?.trust).toBe('unknown')
    expect(rankEntries([entry('x', { publisher: 'stranger', publisherEvidence: 'registry' })], {}, lowest)[0]?.trust).toBe('listed')
  })

  it('reads every kind of evidence as verification', () => {
    for (const publisherEvidence of ['signature', 'registry', 'catalog'] as const) {
      expect(rankEntries([entry('x', { publisher: 'cantilune', publisherEvidence })], {}, RANKING)[0]?.trust).toBe('official')
    }
  })

  it('uses the configured level, the default for others, and never reads inherited keys', () => {
    const trustOf = (publisher: string, settings = RANKING) => rankEntries([entry('x', { publisher })], {}, settings)[0]?.trust
    expect(trustOf('acme')).toBe('verified')
    expect(trustOf('stranger')).toBe('unknown')
    expect(trustOf('constructor')).toBe('unknown')
    expect(trustOf('y', { ...RANKING, publishers: { x: 'official' }, defaultLevel: 'listed' })).toBe('listed')
  })
})
