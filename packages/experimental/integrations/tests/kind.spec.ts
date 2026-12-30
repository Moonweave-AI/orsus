/** Connected accounts as entities: who sees which rows, page by page, and the changes other pages hear about. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { EntityPatch, KindAdapter, WorkspaceActor } from '@moonweaveai/orsus-experimental-workspace-domain'
import { CONNECTION_KIND } from '../src/kind.ts'
import { ada, bob, boot, eve, resident, TOKEN, type World } from './harness.ts'

let world: World
let kind: KindAdapter
let announced: { spaceId: string; patches: readonly EntityPatch[] }[]

beforeEach(async () => {
  world = await boot()
  announced = []
  const kinds = new Map<string, KindAdapter>()
  world.ctx.provide('workspaceDomain', {
    registerKind: (name: string, provider: KindAdapter) => {
      kinds.set(name, provider)
      return () => { kinds.delete(name) }
    },
    announce: (spaceId: string, patches: readonly EntityPatch[]) => { announced.push({ spaceId, patches }) },
  } as never)
  // The plugin registers the kind itself as soon as the domain exists.
  kind = await vi.waitFor(() => {
    const provider = kinds.get(CONNECTION_KIND)
    if (provider === undefined) throw new Error('The kind was not registered')
    return provider
  })
})
afterEach(() => world.dispose())

const labels = (actor: WorkspaceActor, filter = {}): unknown[] => kind.list(filter, actor).items.map(row => row['label'])

describe('connection entities', () => {
  it('shows an account only to those who may use it, and never its secret', async () => {
    await world.connect(ada, { label: 'Private', access: 'member' })
    await world.connect(ada, { label: 'Shared', access: 'space' })
    expect(labels(ada).toSorted()).toEqual(['Private', 'Shared'])
    expect(labels(bob)).toEqual(['Shared'])
    expect(labels(eve)).toEqual([])
    expect(JSON.stringify(kind.list({}, ada))).not.toContain(TOKEN)
  })

  it('pages through the rows and reads one of them by id under the same rule', async () => {
    const mine = await world.connect(ada, { label: 'One', access: 'member' })
    await world.connect(ada, { label: 'Two', access: 'member' })
    const first = kind.list({ limit: 1 }, ada)
    expect(first.items).toHaveLength(1)
    const second = kind.list({ limit: 1, cursor: first.nextCursor ?? '' }, ada)
    expect(second.nextCursor).toBeNull()
    expect([...first.items, ...second.items].map(row => row['label']).toSorted()).toEqual(['One', 'Two'])
    expect(kind.get(mine.id as never, ada)).toMatchObject({ label: 'One', app: 'demo' })
    expect(kind.get(mine.id as never, bob)).toBeUndefined()
    // An agent works for the member who started its Session, here the owner; one of another Space sees nothing.
    expect(kind.get(mine.id as never, resident)).toMatchObject({ label: 'One' })
    expect(kind.get(mine.id as never, { ...resident, spaceId: 's2' })).toBeUndefined()
  })

  it('describes a row with its name, its app, and an address', async () => {
    expect(kind.list({}, ada).items).toEqual([])
    const view = await world.connect(ada, { label: 'Forge' })
    const entity = kind.get(view.id as never, ada)
    if (entity === undefined) throw new Error('Missing entity')
    expect(kind.descriptor?.summarize?.(entity)).toEqual({
      title: 'Forge', subtitle: 'demo', href: `orsus://connection/${encodeURIComponent(view.id)}`,
    })
  })

  it('announces a new, a changed, and a removed account with a rising revision', async () => {
    const view = await world.connect(ada, { label: 'Forge' })
    const seen = (): readonly EntityPatch[] => announced.flatMap(item => item.patches)
    expect(seen().at(-1)).toMatchObject({ kind: 'connection', id: view.id, access: true })
    const before = seen().at(-1)?.rev ?? 0
    expect(kind.get(view.id as never, ada)?.rev).toBe(before)
    await world.service.disconnect(ada, view.id)
    expect(seen().at(-1)).toMatchObject({ id: view.id, op: 'drop' })
    expect(seen().at(-1)?.rev).toBeGreaterThan(before)
    expect(kind.get(view.id as never, ada)).toBeUndefined()
    expect(announced.every(item => item.spaceId === 's1')).toBe(true)
  })
})
