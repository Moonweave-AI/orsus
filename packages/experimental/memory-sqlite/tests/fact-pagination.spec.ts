/** Scope-filtered Explorer pages retain the provider's pinned/time/id ordering. */
import { describe, expect, it } from 'vitest'
import { FactId } from '@moonweaveai/orsus-experimental-memory'
import { alice, day, mount, write } from './support.ts'

describe('listFacts continuation', () => {
  it('traverses equal timestamps and the pinned boundary without repeating or dropping records', async () => {
    const { memory } = await mount()
    const scope = { layer: 'space' as const, id: 'workspace' }
    const ids = await Promise.all([
      memory.remember(write('page pinned earlier', { scope, pinned: true, validFrom: day(1) })),
      memory.remember(write('page pinned latest', { scope, pinned: true, validFrom: day(3) })),
      memory.remember(write('page pinned same time one', { scope, pinned: true, validFrom: day(2) })),
      memory.remember(write('page pinned same time two', { scope, pinned: true, validFrom: day(2) })),
      memory.remember(write('page ordinary latest', { scope, validFrom: day(5) })),
      memory.remember(write('page ordinary earlier', { scope, validFrom: day(1) })),
    ])
    await memory.remember(write('unrelated pinned fact', { scope, pinned: true, validFrom: day(6) }))
    await memory.remember(write('page in another workspace', { scope: { layer: 'space', id: 'foreign' }, pinned: true }))
    const query = { resident: alice, scope, search: 'page', limit: 2 }
    const first = await memory.listFacts(query)
    const second = await memory.listFacts({ ...query, after: first.next! })
    const third = await memory.listFacts({ ...query, after: second.next! })
    const ordered = [...first.items, ...second.items, ...third.items].map(fact => fact.id)
    expect(ordered).toEqual([ids[1], ...[ids[2], ids[3]].sort(), ids[0], ids[4], ids[5]])
    expect(third.next).toBeUndefined()
    expect((await memory.listFacts({ ...query, after: ids[5] })).items).toEqual([])
  })

  it('rejects missing cursors and cursors from a scope the query cannot read', async () => {
    const { memory } = await mount()
    const hidden = await memory.remember(write('hidden', { scope: { layer: 'space', id: 'hidden' } }))
    const query = { resident: alice, scope: { layer: 'space' as const, id: 'workspace' }, limit: 2 }
    await expect(memory.listFacts({ ...query, after: hidden })).rejects.toMatchObject({ code: 'MEMORY_FACT_NOT_FOUND' })
    await expect(memory.listFacts({ ...query, after: FactId('missing') })).rejects.toMatchObject({ code: 'MEMORY_FACT_NOT_FOUND' })
  })
})
