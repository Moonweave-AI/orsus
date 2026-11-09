/** The optional vector index and the disposal rules around pending embedding requests. */
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { MemoryEmbedder } from '../src/index.ts'
import { decodeVector } from '../src/search.ts'
import { alice, deferred, failure, inspect, mount, tempHome, write } from './support.ts'

/** Two-dimensional toy embedding: cats along the first axis, felines near it, everything else opposite. */
function embed(text: string): number[] {
  const lower = text.toLowerCase()
  if (/(cat|kitten)/u.test(lower)) return [1, 0.0001]
  if (/feline/u.test(lower)) return [0.9, 0.5]
  return [-1, 1]
}

function fakeEmbedder(): MemoryEmbedder & { embed: ReturnType<typeof vi.fn> } {
  return { embed: vi.fn(async (_model: string, texts: readonly string[]) => texts.map(embed)) }
}

const embedding = { model: 'embed-1', dimensions: 2 }
const statements = (items: readonly { statement: string }[]): string[] => items.map(item => item.statement)

describe('vector index', () => {
  it('stores a unit vector per fact under the configured route and finds a fact the text index cannot', async () => {
    const home = await tempHome()
    const embedder = fakeEmbedder()
    const { memory } = await mount({ dshHome: home, path: 'm.sqlite', embedding }, { embedder })
    await memory.remember(write('my cat sleeps all day'))
    await memory.remember(write('the truck needs new tires'))
    expect(embedder.embed).toHaveBeenCalledWith('embed-1', ['my cat sleeps all day'], expect.any(AbortSignal))
    const rows = inspect(join(home, 'm.sqlite')).prepare('SELECT model, dimensions, embedding FROM fact_vectors').all()
    expect(rows.map(row => [row['model'], row['dimensions']])).toEqual([['embed-1', 2], ['embed-1', 2]])
    const stored = decodeVector(rows[0]!['embedding'] as Uint8Array)
    expect(Math.hypot(...stored)).toBeCloseTo(1)
    expect(statements(await memory.recall({ resident: alice, text: 'kitten', limit: 5 }))[0]).toBe('my cat sleeps all day')
  })

  it('adds the vector term to the text rank and caps the vector candidates at the candidate limit', async () => {
    for (const [candidateLimit, expected] of [[5, ['the cat sat', 'another feline fact']], [1, ['the cat sat']]] as const) {
      const { memory } = await mount({ embedding, candidateLimit }, { embedder: fakeEmbedder() })
      await memory.remember(write('the cat sat'))
      await memory.remember(write('another feline fact'))
      await memory.remember(write('car park notes'))
      const hit = await memory.recall({ resident: alice, text: 'cat', limit: 5 })
      expect(statements(hit)).toEqual(expected)
      expect(hit[0]!.score).toBeGreaterThan(0.95)
    }
  })

  it('ignores vectors written for another model route', async () => {
    const home = await tempHome()
    const first = await mount({ dshHome: home, embedding }, { embedder: fakeEmbedder() })
    await first.memory.remember(write('my cat sleeps all day'))
    await first.fiber.dispose()
    const second = await mount({ dshHome: home, embedding: { model: 'embed-2', dimensions: 2 } }, { embedder: fakeEmbedder() })
    expect(await second.memory.recall({ resident: alice, text: 'kitten', limit: 5 })).toEqual([])
  })

  it('ignores vectors of another dimension under the same model route', async () => {
    const home = await tempHome()
    const first = await mount({ dshHome: home, embedding }, { embedder: fakeEmbedder() })
    await first.memory.remember(write('my cat sleeps all day'))
    await first.fiber.dispose()
    const wider: MemoryEmbedder = { embed: async (_model, texts) => texts.map(() => [1, 0, 0]) }
    const second = await mount({ dshHome: home, embedding: { model: 'embed-1', dimensions: 3 } }, { embedder: wider })
    expect(await second.memory.recall({ resident: alice, text: 'kitten', limit: 5 })).toEqual([])
  })

  it('does not embed an empty query', async () => {
    const embedder = fakeEmbedder()
    const { memory } = await mount({ embedding }, { embedder })
    await memory.remember(write('my cat sleeps', { entities: ['Tom'] }))
    embedder.embed.mockClear()
    expect(await memory.recall({ resident: alice, text: '  ', entities: ['tom'], limit: 5 })).toHaveLength(1)
    expect(embedder.embed).not.toHaveBeenCalled()
  })

  it.each([
    ['a wrong dimension', async () => [[1, 2, 3]]],
    ['no vector', async () => []],
    ['a non-finite entry', async () => [[1, Number.NaN]]],
  ])('stores nothing and reports MEMORY_SQLITE_EMBEDDING_INVALID when the embedder returns %s', async (_label, result) => {
    const home = await tempHome()
    const { memory } = await mount({ dshHome: home, path: 'm.sqlite', embedding }, { embedder: { embed: result } })
    expect(await failure(() => memory.remember(write('my cat sleeps')))).toEqual(['MEMORY_SQLITE_EMBEDDING_INVALID', undefined])
    expect(Number(inspect(join(home, 'm.sqlite')).prepare('SELECT count(*) AS n FROM facts').get()?.['n'])).toBe(0)
  })

  it('reports an embedder failure from recall and keeps the facts', async () => {
    const calls = { n: 0 }
    const embedder: MemoryEmbedder = { embed: async () => { if (calls.n++ > 0) throw new Error('route down'); return [[1, 0]] } }
    const { memory } = await mount({ embedding }, { embedder })
    await memory.remember(write('my cat sleeps'))
    await expect(memory.recall({ resident: alice, text: 'cat', limit: 5 })).rejects.toThrow('route down')
    expect((await memory.listCurrent(alice, { limit: 5 })).items).toHaveLength(1)
  })
})

describe('disposal', () => {
  it('aborts a pending embedding request and rejects the write that waited for it', async () => {
    const started = deferred()
    const embedder: MemoryEmbedder = {
      embed: (_model, _texts, signal) => new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => { reject(new Error('aborted')) })
        started.resolve()
      }),
    }
    const home = await tempHome()
    const { memory, fiber } = await mount({ dshHome: home, path: 'm.sqlite', embedding }, { embedder })
    const pending = memory.remember(write('my cat sleeps'))
    const settled = pending.then(() => 'stored', (error: unknown) => String(error))
    await started.promise
    await fiber.dispose()
    expect(await settled).toBe('Error: aborted')
    expect(Number(inspect(join(home, 'm.sqlite')).prepare('SELECT count(*) AS n FROM facts').get()?.['n'])).toBe(0)
  })

  it('lets an in-flight write finish before closing the file', async () => {
    const release = deferred<number[][]>()
    const started = deferred()
    const embedder: MemoryEmbedder = { embed: () => { started.resolve(); return release.promise } }
    const home = await tempHome()
    const { memory, fiber } = await mount({ dshHome: home, path: 'm.sqlite', embedding }, { embedder })
    const pending = memory.remember(write('my cat sleeps'))
    await started.promise
    let disposed = false
    const disposing = fiber.dispose().then(() => { disposed = true })
    await Promise.resolve()
    expect(disposed).toBe(false)
    release.resolve([[1, 0]])
    await expect(pending).resolves.toBeTruthy()
    await disposing
    expect(Number(inspect(join(home, 'm.sqlite')).prepare('SELECT count(*) AS n FROM facts').get()?.['n'])).toBe(1)
  })
})
