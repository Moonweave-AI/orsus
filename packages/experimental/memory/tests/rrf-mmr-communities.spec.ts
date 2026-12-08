/** Mathematical unit tests for Graphiti RRF + temporal decay, MMR diversity reranking, and Weighted Label Propagation. */

import { describe, expect, it } from 'vitest'
import {
  DEFAULT_RRF_K,
  detectMemoryCommunities,
  exponentialDecay,
  rerankWithMmr,
  resolveCanonicalMemoryScopes,
  rrfFuseScores,
  textSimilarity,
  weightedLabelPropagation,
} from '../src/index.ts'

describe('Reciprocal Rank Fusion (RRF) with exponential temporal decay', () => {
  it('computes exact RRF formula weighted by exponential decay and rewards multi-modal consensus', () => {
    const scores = rrfFuseScores([
      { id: 'consensus', lexScore: 10, semScore: 0.9, graphScore: 0.8, ageDays: 0 },
      { id: 'lex-only', lexScore: 10, semScore: 0, graphScore: 0, ageDays: 0 },
      { id: 'older', lexScore: 10, semScore: 0.9, graphScore: 0.8, ageDays: 30 },
    ], { k: DEFAULT_RRF_K, halfLifeDays: 30 })

    const expectedConsensus = (1.0 + 0.9 + 1.1) / (60 + 1)
    expect(scores.get('consensus')).toBeCloseTo(expectedConsensus, 6)
    // Tied lexScore=10 shares competition rank 1
    expect(scores.get('lex-only')).toBeCloseTo(1.0 / 61, 6)
    expect(scores.get('consensus')!).toBeGreaterThan(scores.get('lex-only')!)
    // At ageDays = halfLifeDays, exp(-ln(2) * 1) = 0.5
    expect(scores.get('older')).toBeCloseTo(expectedConsensus * 0.5, 6)
    expect(exponentialDecay(30, 30)).toBeCloseTo(0.5, 6)
  })
})

describe('Maximal Marginal Relevance (MMR) reranking', () => {
  it('preserves the top-1 match and promotes diverse relevant facts over near-duplicate paraphrases', () => {
    const reranked = rerankWithMmr([
      { id: 'f1', text: 'Project Atlas uses PostgreSQL 16 as its primary transactional database', score: 0.95 },
      { id: 'f2', text: 'Project Atlas uses PostgreSQL 16 as primary transactional database cluster', score: 0.92 },
      { id: 'f3', text: 'Release signoff for Atlas requires security review by Elena before deploy', score: 0.84 },
    ], { lambda: 0.65, limit: 2 })

    expect(reranked.map(item => item.id)).toEqual(['f1', 'f3'])
    expect(textSimilarity('项目架构采用 SQLite 存储', '项目架构采用 SQLite 数据库存储')).toBeGreaterThan(0.5)
  })
})

describe('Graphiti Weighted Label Propagation communities', () => {
  it('partitions two dense clusters connected by a weak bridge deterministically', () => {
    const adj = new Map<string, Map<string, number>>([
      ['a', new Map([['b', 3], ['c', 3]])],
      ['b', new Map([['a', 3], ['c', 3]])],
      ['c', new Map([['a', 3], ['b', 3], ['d', 0.2]])],
      ['d', new Map([['c', 0.2], ['e', 3], ['f', 3]])],
      ['e', new Map([['d', 3], ['f', 3]])],
      ['f', new Map([['d', 3], ['e', 3]])],
    ])
    const clusters = weightedLabelPropagation(['a', 'b', 'c', 'd', 'e', 'f'], adj)
      .map(cluster => [...cluster].sort())
      .sort((x, y) => (x[0] ?? '').localeCompare(y[0] ?? ''))
    expect(clusters).toEqual([['a', 'b', 'c'], ['d', 'e', 'f']])

    const communities = detectMemoryCommunities([
      { sourceEntity: 'Atlas', targetEntity: 'Postgres', relation: 'uses', weight: 3 },
      { sourceEntity: 'Atlas', targetEntity: 'Redis', relation: 'uses', weight: 3 },
      { sourceEntity: 'Postgres', targetEntity: 'Redis', relation: 'paired_with', weight: 3 },
      { sourceEntity: 'Redis', targetEntity: 'Billing', relation: 'notifies', weight: 0.2 },
      { sourceEntity: 'Billing', targetEntity: 'Stripe', relation: 'uses', weight: 3 },
      { sourceEntity: 'Billing', targetEntity: 'Invoice', relation: 'generates', weight: 3 },
      { sourceEntity: 'Stripe', targetEntity: 'Invoice', relation: 'settles', weight: 3 },
    ], [])
    expect(communities).toHaveLength(2)
  })
})

describe('canonical scope resolver fallback', () => {
  it('uses primarySpaceId when spaceId and cwd are absent and includes legacy default workspace scopes when opted in', () => {
    const resolved = resolveCanonicalMemoryScopes({
      principalId: 'owner-1',
      primarySpaceId: 'space-main',
      includeDefaultWorkspaceFallback: true,
    })
    expect(resolved.spaceId).toBe('space-main')
    expect(resolved.readScopes).toContainEqual({ layer: 'project', id: 'space-main' })
    expect(resolved.readScopes).toContainEqual({ layer: 'project', id: 'default' })
    expect(resolved.readScopes).toContainEqual({ layer: 'space', id: 'space-main' })
    expect(resolved.readScopes).toContainEqual({ layer: 'space', id: 'default' })
  })
})
