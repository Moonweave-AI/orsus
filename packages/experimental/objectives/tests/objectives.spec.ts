import { CircleId } from '@moonweaveai/dsh-experimental-org/types'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  BindingSourceId, KeyResultId, ObjectiveCycle, ObjectiveDepthExceeded, ObjectiveId, ObjectiveNotFound, ObjectivesClosed,
  ObjectivesInvalid, ObjectivesLimitExceeded,
} from '../src/index.ts'
import { ada, alice, boot, contexts, objective, PERIOD, rawEngine } from './harness.ts'

afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(contexts.splice(0).map(context => context.fiber.dispose()))
})

describe('north star', () => {
  it('is absent until set, then stored with its author', async () => {
    const h = await boot()
    expect(h.objectives.northStar()).toBeUndefined()
    const stored = await h.objectives.setNorthStar({ title: 'Ship', statement: 'Ship useful software' }, ada)
    expect(stored).toEqual({ title: 'Ship', statement: 'Ship useful software', setBy: ada, updatedAt: h.clock.now().getTime() })
    expect(h.objectives.northStar()).toEqual(stored)
  })

  it('preserves a metric on ordinary updates and clears it explicitly', async () => {
    const h = await boot()
    await h.objectives.setNorthStar({ title: 'A', statement: 'Original', metric: 'Weekly releases' }, ada)
    await h.objectives.setNorthStar({ title: 'A', statement: 'Edited' }, ada)
    expect(h.objectives.northStar()).toMatchObject({ statement: 'Edited', metric: 'Weekly releases' })
    await h.objectives.setNorthStar({ title: 'A', statement: 'Edited', metric: null }, ada)
    expect(h.objectives.northStar()).not.toHaveProperty('metric')
  })

  it('lets an agent not overwrite a human north star, but a human may overwrite an agent one', async () => {
    const h = await boot()
    await h.objectives.setNorthStar({ title: 'A', statement: 'a' }, ada)
    await expect(h.objectives.setNorthStar({ title: 'B', statement: 'b' }, alice)).rejects.toMatchObject({ code: 'authority-denied' })
    expect(h.objectives.northStar()?.title).toBe('A')
    await h.objectives.setNorthStar({ title: 'C', statement: 'c' }, ada)
    const second = await boot()
    await second.objectives.setNorthStar({ title: 'A', statement: 'a' }, alice)
    await second.objectives.setNorthStar({ title: 'B', statement: 'b' }, alice)
    await second.objectives.setNorthStar({ title: 'C', statement: 'c' }, ada)
    expect(second.objectives.northStar()?.setBy).toEqual(ada)
  })

  it('rejects blank and oversized text', async () => {
    const h = await boot()
    await expect(h.objectives.setNorthStar({ title: ' ', statement: 's' }, ada)).rejects.toBeInstanceOf(ObjectivesInvalid)
    await expect(h.objectives.setNorthStar({ title: 't', statement: 'x'.repeat(2001) }, ada)).rejects.toBeInstanceOf(ObjectivesInvalid)
    await expect(h.objectives.setNorthStar({ title: 'x'.repeat(201), statement: 's' }, ada)).rejects.toBeInstanceOf(ObjectivesInvalid)
    expect(h.objectives.northStar()).toBeUndefined()
  })
})

describe('objectives', () => {
  it('creates, reads, lists in creation order, and defaults to draft', async () => {
    const h = await boot()
    const a = await objective(h, 'A')
    const owner = { kind: 'circle', circle: CircleId('c') } as const
    const b = await h.objectives.createObjective({ title: 'B', owner, period: PERIOD, state: 'active' })
    expect(a.state).toBe('draft')
    expect(b.state).toBe('active')
    expect(h.objectives.objective(a.id)).toEqual(a)
    expect(h.objectives.objective(ObjectiveId('nope'))).toBeUndefined()
    expect(h.objectives.objectives().map(o => o.title)).toEqual(['A', 'B'])
  })

  it('hides and restores a leaf with its confidence, and retains visible child objectives', async () => {
    const h = await boot()
    const parent = await objective(h, 'Group')
    const child = await objective(h, 'Child', parent.id)
    await expect(h.objectives.updateObjective(parent.id, { archived: true })).rejects.toBeInstanceOf(ObjectivesInvalid)
    await h.objectives.updateObjective(child.id, { confidence: 'at-risk', archived: true })
    expect(h.objectives.tree()[0]?.children).toEqual([])
    await h.objectives.updateObjective(child.id, { archived: false })
    expect(h.objectives.tree()[0]?.children[0]?.objective).toMatchObject({ id: child.id, confidence: 'at-risk' })
    expect(await h.objectives.updateObjective(child.id, { confidence: null })).not.toHaveProperty('confidence')
  })

  it('rejects blank titles, bad periods, a missing parent, and blank or duplicate id text', async () => {
    const h = await boot()
    await expect(objective(h, '')).rejects.toBeInstanceOf(ObjectivesInvalid)
    for (const period of [{ startsAt: 5, endsAt: 5 }, { startsAt: -1, endsAt: 5 }, { startsAt: 1.5, endsAt: 5 }]) {
      await expect(h.objectives.createObjective({ title: 't', owner: ada, period })).rejects.toBeInstanceOf(ObjectivesInvalid)
    }
    await expect(objective(h, 't', ObjectiveId('ghost'))).rejects.toBeInstanceOf(ObjectiveNotFound)
    const blank = await boot({ ids: () => ' ' })
    await expect(objective(blank)).rejects.toBeInstanceOf(ObjectivesInvalid)
    const same = await boot({ ids: () => 'same' })
    await objective(same)
    await expect(objective(same)).rejects.toMatchObject({ code: 'invalid' })
    expect(same.objectives.objectives()).toHaveLength(1)
  })

  it('bounds the number of objectives', async () => {
    const h = await boot({ config: { maxObjectives: 2 } })
    await objective(h)
    await objective(h)
    await expect(objective(h)).rejects.toBeInstanceOf(ObjectivesLimitExceeded)
    expect(h.objectives.objectives()).toHaveLength(2)
  })

  it('bounds the depth when creating', async () => {
    const h = await boot({ config: { maxDepth: 3 } })
    const one = await objective(h, '1')
    const two = await objective(h, '2', one.id)
    const three = await objective(h, '3', two.id)
    await expect(objective(h, '4', three.id)).rejects.toBeInstanceOf(ObjectiveDepthExceeded)
  })

  it('updates fields and keeps untouched ones', async () => {
    const h = await boot()
    const a = await objective(h, 'A')
    await h.clock.advance(5)
    const next = await h.objectives.updateObjective(a.id, {
      title: 'A2', owner: alice, period: { startsAt: 1, endsAt: 2 }, state: 'active',
    })
    expect(next).toMatchObject({ title: 'A2', owner: alice, period: { startsAt: 1, endsAt: 2 }, state: 'active', createdAt: a.createdAt })
    expect(await h.objectives.updateObjective(a.id, {})).toMatchObject({ title: 'A2' })
    await expect(h.objectives.updateObjective(a.id, { title: '' })).rejects.toBeInstanceOf(ObjectivesInvalid)
    await expect(h.objectives.updateObjective(a.id, { period: { startsAt: 3, endsAt: 3 } })).rejects.toBeInstanceOf(ObjectivesInvalid)
    await expect(h.objectives.updateObjective(ObjectiveId('x'), {})).rejects.toBeInstanceOf(ObjectiveNotFound)
  })

  it('moves an objective and returns it to the top level', async () => {
    const h = await boot()
    const a = await objective(h, 'A')
    const b = await objective(h, 'B')
    const moved = await h.objectives.updateObjective(b.id, { parent: a.id })
    expect(moved.parent).toBe(a.id)
    expect((await h.objectives.updateObjective(b.id, { title: 'B2' })).parent).toBe(a.id)
    expect((await h.objectives.updateObjective(b.id, { parent: null })).parent).toBeUndefined()
  })

  it('rejects a cycle: itself, a child, and a deeper descendant', async () => {
    const h = await boot()
    const a = await objective(h, 'A')
    const b = await objective(h, 'B', a.id)
    const c = await objective(h, 'C', b.id)
    for (const [id, parent] of [[a.id, a.id], [a.id, b.id], [a.id, c.id], [b.id, c.id]] as const) {
      await expect(h.objectives.updateObjective(id, { parent })).rejects.toBeInstanceOf(ObjectiveCycle)
    }
    expect(h.objectives.objective(a.id)?.parent).toBeUndefined()
    await expect(h.objectives.updateObjective(a.id, { parent: ObjectiveId('ghost') })).rejects.toBeInstanceOf(ObjectiveNotFound)
  })

  it('counts the moved subtree against the depth limit', async () => {
    const h = await boot({ config: { maxDepth: 3 } })
    const a = await objective(h, 'A')
    const b = await objective(h, 'B', a.id)
    const top = await objective(h, 'T')
    const deep = await objective(h, 'D', top.id)
    await objective(h, 'E', deep.id)
    await expect(h.objectives.updateObjective(top.id, { parent: b.id })).rejects.toBeInstanceOf(ObjectiveDepthExceeded)
    const shallow = await objective(h, 'S')
    expect((await h.objectives.updateObjective(shallow.id, { parent: b.id })).parent).toBe(b.id)
  })

  it('stops measuring a very deep stored subtree at the depth limit', async () => {
    const { engine, domain } = await rawEngine({ maxDepth: 2 })
    const base = { owner: ada, period: PERIOD, state: 'draft', createdAt: 1, updatedAt: 1 } as const
    await domain.transaction((tx) => {
      for (let i = 0; i < 6; i++) {
        const parent = i === 0 ? undefined : ObjectiveId(`n${i - 1}`)
        tx.table('objectives').put(ObjectiveId(`n${i}`), { ...base, id: ObjectiveId(`n${i}`), parent, title: 't' })
      }
      tx.table('objectives').put(ObjectiveId('x'), { ...base, id: ObjectiveId('x'), title: 'x' })
      tx.table('objectives').put(ObjectiveId('y'), { ...base, id: ObjectiveId('y'), title: 'y' })
    })
    await expect(engine.updateObjective(ObjectiveId('x'), { parent: ObjectiveId('n0') })).resolves.toBeDefined()
    await expect(engine.updateObjective(ObjectiveId('n0'), { parent: ObjectiveId('y') })).rejects.toBeInstanceOf(ObjectiveDepthExceeded)
  })

  it('rejects placement under stored data that already contains a cycle', async () => {
    const { engine, domain } = await rawEngine()
    const base = { owner: ada, period: PERIOD, state: 'draft', createdAt: 1, updatedAt: 1, title: 't' } as const
    await domain.transaction((tx) => {
      tx.table('objectives').put(ObjectiveId('p'), { ...base, id: ObjectiveId('p'), parent: ObjectiveId('q') })
      tx.table('objectives').put(ObjectiveId('q'), { ...base, id: ObjectiveId('q'), parent: ObjectiveId('p') })
    })
    await expect(engine.createObjective({ title: 'n', owner: ada, period: PERIOD, parent: ObjectiveId('p') }))
      .rejects.toBeInstanceOf(ObjectiveCycle)
  })

  it('removes only an empty leaf', async () => {
    const h = await boot()
    const a = await objective(h, 'A')
    const b = await objective(h, 'B', a.id)
    await h.objectives.createKeyResult({ objectiveId: b.id, title: 'k', target: { kind: 'boolean' } }, ada)
    await expect(h.objectives.removeObjective(a.id)).rejects.toBeInstanceOf(ObjectivesInvalid)
    await expect(h.objectives.removeObjective(b.id)).rejects.toBeInstanceOf(ObjectivesInvalid)
    const [kr] = h.objectives.keyResults(b.id)
    await h.objectives.removeKeyResult(kr!.id, ada)
    const lone = await objective(h, 'lone')
    const busy = await objective(h, 'busy')
    await h.objectives.createKeyResult({ objectiveId: busy.id, title: 'k', target: { kind: 'boolean' } }, ada)
    await h.objectives.removeObjective(lone.id)
    expect(h.objectives.objective(busy.id)).toBeDefined()
    await h.objectives.removeObjective(b.id)
    await h.objectives.removeObjective(a.id)
    expect(h.objectives.objectives().map(o => o.title)).toEqual(['busy'])
    await expect(h.objectives.removeObjective(a.id)).rejects.toBeInstanceOf(ObjectiveNotFound)
  })

  it('serializes concurrent creations against the limit', async () => {
    const h = await boot({ config: { maxObjectives: 3 } })
    const results = await Promise.allSettled(Array.from({ length: 8 }, (_, i) => objective(h, `o${i}`)))
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(3)
    expect(h.objectives.objectives()).toHaveLength(3)
  })
})

describe('tree and progress', () => {
  it('nests objectives with weighted progress and key results', async () => {
    const h = await boot()
    const root = await objective(h, 'Root')
    const child = await objective(h, 'Child', root.id)
    const ten = { kind: 'number', start: 0, goal: 10 } as const
    await h.objectives.createKeyResult({ objectiveId: root.id, title: 'big', target: ten, weight: 3, current: 10 }, ada)
    await h.objectives.createKeyResult({ objectiveId: root.id, title: 'small', target: { kind: 'boolean' } }, ada)
    expect(h.objectives.progress(root.id)).toBe(0.75)
    expect(h.objectives.progress(child.id)).toBe(0)
    const tree = h.objectives.tree()
    expect(tree).toHaveLength(1)
    expect(tree[0]).toMatchObject({ progress: 0.75 })
    expect(tree[0]?.keyResults.map(k => k.title)).toEqual(['big', 'small'])
    expect(tree[0]?.children.map(c => c.objective.id)).toEqual([child.id])
    expect(() => h.objectives.progress(ObjectiveId('x'))).toThrow(ObjectiveNotFound)
  })

  it('lists a stored orphan as a top-level objective and leaves out an unreachable cycle', async () => {
    const { engine, domain } = await rawEngine()
    const base = { owner: ada, period: PERIOD, state: 'draft', createdAt: 1, updatedAt: 1, title: 't' } as const
    await domain.transaction((tx) => {
      tx.table('objectives').put(ObjectiveId('orphan'), { ...base, id: ObjectiveId('orphan'), parent: ObjectiveId('gone') })
      tx.table('objectives').put(ObjectiveId('p'), { ...base, id: ObjectiveId('p'), parent: ObjectiveId('q') })
      tx.table('objectives').put(ObjectiveId('q'), { ...base, id: ObjectiveId('q'), parent: ObjectiveId('p') })
    })
    expect(engine.tree().map(node => node.objective.id)).toEqual(['orphan'])
  })

  it('builds a full-size tree of many objectives and key results', async () => {
    const { engine } = await rawEngine({ maxObjectives: 400, maxDepth: 6 })
    const owner = ada
    let previous: ObjectiveId | undefined
    const all: ObjectiveId[] = []
    for (let i = 0; i < 400; i++) {
      const parent: ObjectiveId | undefined = i % 5 === 0 ? undefined : previous
      const created = await engine.createObjective({ title: `o${i}`, owner, period: PERIOD, parent })
      previous = created.id
      all.push(created.id)
    }
    for (const id of all.slice(0, 20)) {
      await engine.createKeyResult({ objectiveId: id, title: 'k', target: { kind: 'boolean' } }, ada)
    }
    const flat = (nodes: readonly { children: readonly unknown[] }[]): number =>
      nodes.reduce((sum, node) => sum + 1 + flat(node.children as never), 0)
    expect(flat(engine.tree())).toBe(400)
  })
})

describe('closing', () => {
  it('rejects every call after close', async () => {
    const { engine, domain } = await rawEngine()
    const o = await engine.createObjective({ title: 'o', owner: ada, period: PERIOD })
    const k = await engine.createKeyResult({ objectiveId: o.id, title: 'k', target: { kind: 'boolean' } }, ada)
    engine.arm()
    await engine.close()
    const calls: (() => unknown)[] = [
      () => engine.northStar(), () => engine.setNorthStar({ title: 't', statement: 's' }, ada), () => engine.objective(o.id),
      () => engine.objectives(), () => engine.createObjective({ title: 'o', owner: ada, period: PERIOD }),
      () => engine.updateObjective(o.id, {}), () => engine.removeObjective(o.id), () => engine.keyResult(k.id),
      () => engine.keyResults(o.id), () => engine.createKeyResult({ objectiveId: o.id, title: 'k', target: { kind: 'boolean' } }, ada),
      () => engine.updateKeyResult(k.id, {}, ada), () => engine.recordValue(k.id, 1, ada), () => engine.removeKeyResult(k.id, ada),
      () => engine.progress(o.id), () => engine.tree(), () => engine.refresh(k.id), () => engine.refreshAll(),
      () => engine.notifyChanged({ kind: 'source', source: BindingSourceId('s') }),
    ]
    for (const call of calls) {
      let failure: unknown
      try { await call() } catch (error) { failure = error }
      expect(failure).toBeInstanceOf(ObjectivesClosed)
    }
    await domain.close()
    expect(KeyResultId('a')).toBe('a')
  })
})
