/** The abstract service registers as ctx.memory and a conforming provider upholds the as-of contract through it. */
import { Context } from '@moonweaveai/cordis'
import { SessionId } from '@moonweaveai/cantilune-session'
import { describe, expect, it } from 'vitest'
import { ExtractionId, FactId, MemoryError, MemoryService, ResidentId, type MemoryWrite } from '../src/index.ts'
import { InMemoryMemory } from './in-memory-memory.ts'

const alice = ResidentId('alice')
const bob = ResidentId('bob')
const human = { kind: 'human', principal: 'owner' } as const
const at = (day: number): Date => new Date(Date.UTC(2026, 10, day))
const source = { session: SessionId('s1'), seq: 7 }
const write = (statement: string, extra: Partial<MemoryWrite> = {}): MemoryWrite =>
  ({ resident: alice, statement, entities: [], validFrom: at(1), source, trust: 'internal', ...extra })

async function failure(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run()
  } catch (error: unknown) {
    if (error instanceof MemoryError) return [error.code, error.fact]
    throw error
  }
  return 'resolved'
}

async function provider(now = { value: at(10) }, untrustedWeight = 0.3) {
  const ctx = new Context()
  const fiber = ctx.plugin(class extends InMemoryMemory {
    constructor(c: Context) { super(c, () => now.value, untrustedWeight) }
  })
  await fiber
  return { ctx, fiber, memory: ctx.get('memory') as InMemoryMemory, now }
}

it('diagnoses providers that inherit the unsupported exact lookup', async () => {
  const { memory, fiber } = await provider()
  try {
    const id = FactId('check')
    await expect(MemoryService.prototype.hasCurrentFact.call(memory, alice, id))
      .rejects.toMatchObject({ code: 'MEMORY_INVALID_REQUEST', fact: id })
  } finally {
    await fiber.dispose()
  }
})

it('refuses an extraction on a provider without atomic extraction support', async () => {
  const { memory, fiber } = await provider()
  try {
    expect(memory.supportsExtraction).toBe(false)
    await expect(memory.commitExtraction({
      id: ExtractionId('unsupported'),
      episode: { resident: alice, session: source.session, fromSeq: 1, toSeq: 7, summary: 'Work', commitments: [] },
      facts: [],
    })).rejects.toMatchObject({ code: 'MEMORY_INVALID_REQUEST' })
  } finally {
    await fiber.dispose()
  }
})

describe('service registration', () => {
  it('registers a MemoryService provider under ctx.memory and unregisters it on disposal', async () => {
    const { ctx, fiber, memory } = await provider()
    expect(memory instanceof MemoryService).toBe(true)
    await ctx.get('memory')!.remember(write('registered'))
    expect(memory.rows.size).toBe(1)
    await fiber.dispose()
    expect(ctx.get('memory') === undefined).toBe(true)
  })
})

describe('as-of recall through a provider', () => {
  it('hides an invalidated fact now and still returns it for an earlier instant', async () => {
    const { memory } = await provider()
    const id = await memory.remember(write('alice lives in paris', { validFrom: at(1) }))
    await memory.invalidate(id, at(5), 'moved', human)
    expect(await memory.recall({ resident: alice, text: 'paris', limit: 5 })).toEqual([])
    expect((await memory.recall({ resident: alice, text: 'paris', limit: 5, asOf: at(4), recordedBy: at(10) })).map(entry => entry.id)).toEqual([id])
    expect(await memory.recall({ resident: alice, text: 'paris', limit: 5, asOf: at(5), recordedBy: at(10) })).toEqual([])
  })

  it('does not return a fact before its validFrom', async () => {
    const { memory } = await provider()
    await memory.remember(write('alice starts a job', { validFrom: at(20) }))
    expect(await memory.recall({ resident: alice, text: 'job', limit: 5 })).toEqual([])
    expect(await memory.recall({ resident: alice, text: 'job', limit: 5, asOf: at(20) })).toHaveLength(1)
  })

  it('supersession invalidates the old fact at the new validFrom', async () => {
    const { memory } = await provider()
    const old = await memory.remember(write('alice lives in paris', { validFrom: at(1) }))
    const next = await memory.remember(write('alice lives in rome', { validFrom: at(6), supersedes: old }))
    const city = async (asOf: Date): Promise<string[]> => (await memory.recall({ resident: alice, text: 'alice', limit: 5, asOf, recordedBy: at(10) })).map(entry => entry.statement)
    expect(await city(at(5))).toEqual(['alice lives in paris'])
    expect(await city(at(6))).toEqual(['alice lives in rome'])
    expect(memory.rows.get(old)?.invalidatedBy).toBe('system:supersession')
    expect(next).not.toBe(old)
  })

  it('stores no fact when the superseded fact is unknown, foreign, or already invalid', async () => {
    const { memory } = await provider()
    const foreign = await memory.remember(write('bob fact', { resident: bob }))
    const closed = await memory.remember(write('closed fact'))
    await memory.invalidate(closed, at(4), 'done', human)
    const before = memory.rows.size
    const attempt = (supersedes: FactId) => failure(() => memory.remember(write('replacement', { validFrom: at(6), supersedes })))
    expect(await attempt(FactId('missing'))).toEqual(['MEMORY_FACT_NOT_FOUND', 'missing'])
    expect(await attempt(foreign)).toEqual(['MEMORY_FORBIDDEN', foreign])
    expect(await attempt(closed)).toEqual(['MEMORY_FACT_ALREADY_INVALID', closed])
    expect(memory.rows.size).toBe(before)
    expect(memory.rows.get(foreign)?.fact.invalidAt).toBeUndefined()
  })

  it('weights and marks untrusted facts and honors minTrust', async () => {
    const { memory } = await provider(undefined, 0.5)
    await memory.remember(write('deploy key is rotated weekly', { trust: 'untrusted' }))
    await memory.remember(write('deploy key is stored in vault', { trust: 'verified' }))
    const all = await memory.recall({ resident: alice, text: 'deploy key', limit: 5 })
    expect(all.map(entry => [entry.trust, entry.score, entry.untrustedMarker])).toEqual([['verified', 2, false], ['untrusted', 1, true]])
    expect((await memory.recall({ resident: alice, text: 'deploy key', limit: 5, minTrust: 'internal' })).map(entry => entry.trust)).toEqual(['verified'])
  })

  it('matches entities case-insensitively', async () => {
    const { memory } = await provider()
    await memory.remember(write('quarterly plan', { entities: ['Q4'] }))
    expect(await memory.recall({ resident: alice, text: 'unrelated', entities: ['q4'], limit: 5 })).toHaveLength(1)
  })

  it('returns only the addressed resident facts and honors entities', async () => {
    const { memory } = await provider()
    await memory.remember(write('quarterly plan', { entities: ['q4'] }))
    await memory.remember(write('quarterly plan', { resident: bob }))
    const items = await memory.recall({ resident: alice, text: 'plan', entities: ['q4'], limit: 5 })
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({ score: 2, entities: ['q4'], source })
  })

  it('rejects an invalid limit with a typed error', async () => {
    const { memory } = await provider()
    await expect(memory.recall({ resident: alice, text: 'x', limit: 0 })).rejects.toBeInstanceOf(MemoryError)
  })
})

describe('invalidate failures', () => {
  it('names the code and the fact, and leaves the fact unchanged', async () => {
    const { memory } = await provider()
    const id = await memory.remember(write('fact', { validFrom: at(3) }))
    const code = failure
    expect(await code(() => memory.invalidate(FactId('missing'), at(5), 'x', human))).toEqual(['MEMORY_FACT_NOT_FOUND', 'missing'])
    expect(await code(() => memory.invalidate(id, at(5), 'x', { kind: 'agent', resident: bob }))).toEqual(['MEMORY_FORBIDDEN', id])
    expect(await code(() => memory.invalidate(id, at(2), 'x', human))).toEqual(['MEMORY_INVALID_INTERVAL', id])
    expect(memory.rows.get(id)?.fact.invalidAt).toBeUndefined()
    await memory.invalidate(id, at(5), 'wrong', human)
    expect(await code(() => memory.invalidate(id, at(9), 'again', human))).toEqual(['MEMORY_FACT_ALREADY_INVALID', id])
    expect(memory.rows.get(id)?.fact.invalidAt).toEqual(at(5))
    expect(memory.rows.get(id)).toMatchObject({ invalidatedBy: 'human:owner', reason: 'wrong' })
  })
})

describe('listing and episodes', () => {
  it('pages current facts newest first and continues after the last item', async () => {
    const { memory } = await provider()
    const a = await memory.remember(write('a', { validFrom: at(1) }))
    const b = await memory.remember(write('b', { validFrom: at(2) }))
    const c = await memory.remember(write('c', { validFrom: at(3) }))
    await memory.remember(write('future', { validFrom: at(20) }))
    const first = await memory.listCurrent(alice, { limit: 2 })
    expect(first.items.map(entry => entry.id)).toEqual([c, b])
    expect(first.next).toBe(b)
    const second = await memory.listCurrent(alice, { limit: 2, after: b })
    expect(second.items.map(entry => entry.id)).toEqual([a])
    expect(second.next).toBeUndefined()
  })

  it('keeps the cursor valid when the cursor fact is invalidated between pages', async () => {
    const { memory } = await provider()
    const a = await memory.remember(write('a', { validFrom: at(1) }))
    const b = await memory.remember(write('b', { validFrom: at(2) }))
    await memory.remember(write('c', { validFrom: at(3) }))
    await memory.invalidate(b, at(4), 'wrong', human)
    expect((await memory.listCurrent(alice, { limit: 5, after: b })).items.map(entry => entry.id)).toEqual([a])
  })

  it('rejects an unknown or foreign cursor and a non-positive limit', async () => {
    const { memory } = await provider()
    const foreign = await memory.remember(write('bob fact', { resident: bob }))
    expect(await failure(() => memory.listCurrent(alice, { limit: 2, after: FactId('missing') }))).toEqual(['MEMORY_FACT_NOT_FOUND', 'missing'])
    expect(await failure(() => memory.listCurrent(alice, { limit: 2, after: foreign }))).toEqual(['MEMORY_FACT_NOT_FOUND', foreign])
    expect(await failure(() => memory.listCurrent(alice, { limit: 0 }))).toEqual(['MEMORY_INVALID_REQUEST', undefined])
  })

  it('accepts episodes and consolidation windows', async () => {
    const { memory } = await provider()
    const episode = { resident: alice, session: SessionId('s1'), fromSeq: 1, toSeq: 9, summary: 'did things', commitments: [{ to: 'bob', what: 'send report', due: at(12) }] }
    await memory.recordEpisode(episode)
    expect(memory.episodes).toEqual([episode])
    expect(await memory.consolidate(alice, { from: at(1), to: at(2) })).toMatchObject({ resident: alice, merged: 0, invalidated: [] })
  })
})

describe('confirmFact', () => {
  it('replaces a current fact with a verified copy that keeps its statement, entities, entity/predicate, and source', async () => {
    const { memory, fiber } = await provider()
    try {
      const id = await memory.remember(write('Acme pays on net 30', {
        entities: ['Acme'], entity: 'Acme', predicate: 'payment_terms', trust: 'internal',
      }))
      const confirmed = await memory.confirmFact(alice, id, at(5))
      expect(memory.rows.get(id)?.fact.invalidAt).toEqual(at(5))
      expect(memory.rows.get(confirmed)?.fact).toMatchObject({
        statement: 'Acme pays on net 30', entities: ['Acme'], entity: 'Acme', predicate: 'payment_terms',
        source, trust: 'verified', validFrom: at(5),
      })
      const current = await memory.listCurrent(alice, { limit: 10 })
      expect(current.items.map(fact => fact.id)).toEqual([confirmed])
    } finally {
      await fiber.dispose()
    }
  })

  it('clamps confirmation time to validFrom on clock skew and scans across pages', async () => {
    const { memory, fiber } = await provider()
    try {
      const target = await memory.remember(write('Oldest fact on second page', { validFrom: at(2), trust: 'internal' }))
      for (let i = 0; i < 105; i += 1) {
        await memory.remember(write(`Newer fact ${i}`, { validFrom: at(3), trust: 'internal' }))
      }
      const confirmed = await memory.confirmFact(alice, target, at(1))
      expect(memory.rows.get(target)?.fact.invalidAt).toEqual(at(2))
      expect(memory.rows.get(confirmed)?.fact).toMatchObject({
        statement: 'Oldest fact on second page', trust: 'verified', validFrom: at(2),
      })
    } finally {
      await fiber.dispose()
    }
  })

  it('rejects an invalid confirmation time before looking for the fact', async () => {
    const { memory, fiber } = await provider()
    try {
      const id = await memory.remember(write('A fact'))
      expect(await failure(() => memory.confirmFact(alice, FactId('missing'), new Date(Number.NaN)))).toEqual(['MEMORY_INVALID_REQUEST', 'missing'])
      expect(await failure(() => memory.confirmFact(alice, id, new Date(Number.NaN)))).toEqual(['MEMORY_INVALID_REQUEST', id])
      expect(memory.rows.size).toBe(1)
    } finally {
      await fiber.dispose()
    }
  })

  it('rejects a missing, foreign, or already replaced fact and changes nothing', async () => {
    const { memory, fiber } = await provider()
    try {
      const id = await memory.remember(write('A fact'))
      expect(await failure(() => memory.confirmFact(alice, FactId('missing'), at(5)))).toEqual(['MEMORY_FACT_NOT_FOUND', 'missing'])
      expect(await failure(() => memory.confirmFact(bob, id, at(5)))).toEqual(['MEMORY_FACT_NOT_FOUND', id])
      await memory.confirmFact(alice, id, at(5))
      expect(await failure(() => memory.confirmFact(alice, id, at(6)))).toEqual(['MEMORY_FACT_NOT_FOUND', id])
      expect(memory.rows.size).toBe(2)
    } finally {
      await fiber.dispose()
    }
  })
})

describe('knowledge cutoff', () => {
  it('hides a fact recorded after asOf even when its validFrom is earlier, unless the cutoff is moved', async () => {
    const { memory, now } = await provider({ value: at(2) })
    const early = await memory.remember(write('alice uses tea', { validFrom: at(1) }))
    now.value = at(9)
    const late = await memory.remember(write('alice uses coffee', { validFrom: at(1) }))
    const seen = async (extra: { recordedBy?: Date } = {}) =>
      (await memory.recall({ resident: alice, text: 'alice uses', limit: 5, asOf: at(3), ...extra })).map(item => item.id)
    expect(await seen()).toEqual([early])
    expect((await seen({ recordedBy: at(9) })).sort()).toEqual([early, late].sort())
  })

  it('ignores an invalidation recorded after the cutoff', async () => {
    const { memory, now } = await provider({ value: at(2) })
    const id = await memory.remember(write('alice lives in paris', { validFrom: at(1) }))
    now.value = at(9)
    await memory.invalidate(id, at(3), 'backdated correction', human)
    const seen = async (recordedBy?: Date) =>
      (await memory.recall({ resident: alice, text: 'paris', limit: 5, asOf: at(5), ...recordedBy === undefined ? {} : { recordedBy } })).length
    expect(await seen()).toBe(1)
    expect(await seen(at(9))).toBe(0)
  })

  it('applies the cutoff to episodes and contradictions in compile', async () => {
    const { memory, now } = await provider({ value: at(2) })
    await memory.recordEpisode({ resident: alice, session: source.session, fromSeq: 1, toSeq: 2, summary: 'early tea notes', commitments: [] })
    now.value = at(9)
    await memory.recordEpisode({ resident: alice, session: source.session, fromSeq: 3, toSeq: 4, summary: 'late tea notes', commitments: [] })
    const bundle = await memory.compile({ resident: alice, text: 'tea', limit: 5 }, { asOf: at(3), tokenBudget: 100 })
    expect(bundle.episodes.map(item => item.summary)).toEqual(['early tea notes'])
    const wider = await memory.compile({ resident: alice, text: 'tea', limit: 5 }, { asOf: at(3), recordedBy: at(9), tokenBudget: 100 })
    expect(wider.episodes).toHaveLength(2)
  })
})
