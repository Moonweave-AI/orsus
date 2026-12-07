/** Five-layer scope hierarchy, procedure bundle packing, and retrieval trace defaults. */
import { Context } from '@moonweaveai/cordis'
import { SessionId } from '@moonweaveai/orsus-session'
import { describe, expect, it } from 'vitest'
import {
  MEMORY_SCOPE_LAYERS, ProcedureId, ResidentId, defaultScopeForResident, packBundle, resolveScopeChain,
  scopeKey, selectProcedures, type MemoryProcedureItem,
} from '../src/index.ts'
import { InMemoryMemory } from './in-memory-memory.ts'

const alice = ResidentId('alice')
const at = (day: number): Date => new Date(Date.UTC(2026, 10, day))

function procedure(id: string, name: string, score: number, trust: MemoryProcedureItem['trust'] = 'internal', successes = 1): MemoryProcedureItem {
  return {
    id: ProcedureId(id),
    name,
    skill: `skill-${id}`,
    description: `Procedure ${name}`,
    trust,
    successes,
    failures: 0,
    score,
    untrustedMarker: trust === 'untrusted',
  }
}

describe('five-layer scope hierarchy', () => {
  it('orders layers from session through global and formats canonical scope keys', () => {
    expect(MEMORY_SCOPE_LAYERS).toEqual(['session', 'agent', 'project', 'space', 'global'])
    expect(defaultScopeForResident(alice)).toEqual({ layer: 'agent', id: alice })
    expect(scopeKey({ layer: 'project', id: 'proj-1' })).toBe('project:proj-1')
  })

  it('deduplicates hierarchical scope chains and filters by requested layers', () => {
    const chain = resolveScopeChain(
      alice,
      undefined,
      [
        { layer: 'session', id: 's-1' },
        { layer: 'agent', id: 'alice' },
        { layer: 'project', id: 'p-1' },
        { layer: 'agent', id: 'alice' },
        { layer: 'space', id: 'sp-1' },
        { layer: 'global', id: 'user' },
      ],
    )
    expect(chain).toEqual([
      { layer: 'session', id: 's-1' },
      { layer: 'agent', id: 'alice' },
      { layer: 'project', id: 'p-1' },
      { layer: 'space', id: 'sp-1' },
      { layer: 'global', id: 'user' },
    ])
    expect(resolveScopeChain(alice, undefined, chain, ['project', 'global'])).toEqual([
      { layer: 'project', id: 'p-1' },
      { layer: 'global', id: 'user' },
    ])
    expect(resolveScopeChain(alice)).toEqual([{ layer: 'agent', id: 'alice' }])
  })
})

describe('procedure bundle packing', () => {
  it('filters by minimum trust, sorts by score then successes, and packs within tokenBudget', () => {
    const ranked = selectProcedures([
      procedure('p1', 'deploy', 0.8, 'internal', 2),
      procedure('p2', 'triage', 0.8, 'verified', 5),
      procedure('p3', 'scrape', 0.99, 'untrusted', 10),
    ], 'internal', 5)
    expect(ranked.map(item => item.id)).toEqual(['p2', 'p1'])

    const bundle = packBundle({
      facts: [],
      groups: [],
      episodes: [],
      procedures: ranked,
      tokenBudget: 8,
      charsPerToken: 4,
      untrustedWeight: 0.3,
    })
    expect(bundle.procedures?.map(item => item.id)).toEqual(['p2'])
    expect(bundle.omitted).toBe(1)
    expect(bundle.trustFloor).toBe('verified')
  })
})

describe('recallWithTrace default', () => {
  it('returns ranked items and structured retrieval trace metadata', async () => {
    const ctx = new Context()
    const fiber = ctx.plugin(class extends InMemoryMemory {
      constructor(c: Context) { super(c, () => at(10)) }
    })
    await fiber
    try {
      const memory = ctx.get('memory') as InMemoryMemory
      await memory.remember({
        resident: alice,
        statement: 'Staging deploys on Tuesday',
        entities: ['staging'],
        validFrom: at(1),
        source: { session: SessionId('s1'), seq: 1 },
        trust: 'verified',
      })
      const result = await memory.recallWithTrace({ resident: alice, text: 'staging', limit: 5 })
      expect(result.items).toHaveLength(1)
      expect(result.trace.query).toBe('staging')
      expect(result.trace.scopesSearched).toEqual([{ layer: 'agent', id: 'alice' }])
      expect(result.trace.scoreBreakdown).toHaveLength(1)
      expect(result.trace.scoreBreakdown[0]?.trust).toBe('verified')
    } finally {
      await fiber.dispose()
    }
  })
})
