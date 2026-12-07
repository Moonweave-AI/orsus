import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { createFakeClock, MemoryStorageMedia, mountMemoryStorageDomain } from '@moonweaveai/cantilune-agent-loop-testkit'
import {
  apply, Config, createObjectivesPlugin, inject, KeyResultId, keyResultSchema, name, ObjectivesEngine, retainedNorthStarSchema,
  objectiveDomainSpec, objectiveSchema, ObjectiveId, LinkedProjectId, BindingSourceId, bindingSchema, targetSchema,
} from '../src/index.ts'
import { ada, alice, boot, contexts, keyResult, MINUTE, objective, PERIOD, START } from './harness.ts'

afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(contexts.splice(0).map(context => context.fiber.dispose()))
})

describe('plugin wiring', () => {
  it('declares the service name, injected services, and defaults', () => {
    expect(name).toBe('objectives')
    expect(inject).toEqual(['storageDomain'])
    expect(Config({})).toEqual({
      refreshMinutes: 15, refreshConcurrency: 4, resolveTimeoutSeconds: 30, maxDepth: 6, maxObjectives: 500,
      maxKeyResultsPerObjective: 20, maxHistory: 200,
      maxParticipantsPerObjective: 50,
      maxProjectsPerObjective: 20, maxCheckInsPerObjective: 200,
    })
  })

  it('rejects invalid tunables at load', () => {
    for (const bad of [
      { refreshMinutes: 0 }, { refreshMinutes: 35792 }, { refreshMinutes: 1.5 }, { refreshConcurrency: 0 }, { refreshConcurrency: 33 },
      { resolveTimeoutSeconds: 0 }, { maxDepth: 0 }, { maxDepth: 33 }, { maxObjectives: 0 }, { maxObjectives: 10_001 },
      { maxKeyResultsPerObjective: 0 }, { maxHistory: 0 }, { maxHistory: 2001 }, { maxParticipantsPerObjective: 0 },
      { maxParticipantsPerObjective: 501 }, { maxProjectsPerObjective: 0 }, { maxProjectsPerObjective: 201 },
      { maxCheckInsPerObjective: 0 }, { maxCheckInsPerObjective: 1001 },
    ]) {
      expect(() => Config(bad as never), JSON.stringify(bad)).toThrow()
    }
  })

  it('starts from the module plugin over the system clock and releases its timer on dispose', async () => {
    const ctx = new Context()
    await mountMemoryStorageDomain(ctx, { media: new MemoryStorageMedia() })
    await ctx.plugin({ name, inject, Config, apply }, Config({}))
    const created = await ctx.objectives.createObjective({ title: 'x', owner: ada, period: PERIOD })
    expect(ctx.objectives.objective(created.id)?.title).toBe('x')
    await ctx.fiber.dispose()
  })

  it('arms the refresh interval and stops it with the plugin', async () => {
    const h = await boot()
    expect(h.clock.pendingTimers).toBe(1)
    await h.ctx.fiber.dispose()
    contexts.splice(contexts.indexOf(h.ctx), 1)
    expect(h.clock.pendingTimers).toBe(0)
  })

  it('persists objectives, participants, and key results across a restart', async () => {
    const first = await boot({ prefix: 'a' })
    const o = await objective(first)
    const k = await keyResult(first, o.id, { binding: { kind: 'record-aggregate', source: BindingSourceId('s'), op: 'count' } }, alice)
    await first.objectives.updateObjective(o.id, { state: 'active', participants: [alice], projects: [LinkedProjectId('project-a')] })
    await first.ctx.fiber.dispose()
    contexts.splice(contexts.indexOf(first.ctx), 1)
    const second = await boot({ media: first.media, prefix: 'b' })
    expect(second.objectives.objective(o.id)?.participants).toEqual([alice])
    expect(second.objectives.objective(o.id)?.projects).toEqual(['project-a'])
    expect(second.objectives.objective(o.id)?.state).toBe('active')
    expect(second.objectives.keyResult(k.id)).toMatchObject({ setBy: alice, binding: { kind: 'record-aggregate', op: 'count' } })
    await expect(second.objectives.updateKeyResult(k.id, { weight: 2 }, alice)).resolves.toBeDefined()
  })

  it('rejects a backend without atomic batches and releases the domain', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    await mountMemoryStorageDomain(ctx, { media: new MemoryStorageMedia() })
    const facet = ctx.storage.backend.get('memory').kv
    if (facet === undefined) throw new Error('memory backend has no kv facet')
    const open = facet.open.bind(facet)
    vi.spyOn(facet, 'open').mockImplementationOnce(async (descriptor) => {
      const unit = await open(descriptor)
      return {
        loadAll: unit.loadAll.bind(unit), putRecord: unit.putRecord.bind(unit), deleteRecord: unit.deleteRecord.bind(unit),
        setGlobal: unit.setGlobal.bind(unit), close: unit.close.bind(unit),
      }
    })
    const plugin = createObjectivesPlugin({ clock: createFakeClock(START) })
    await expect(ctx.plugin(plugin, Config({}))).rejects.toMatchObject({ code: 'atomic-unsupported' })
    const domain = await ctx.storageDomain.open(objectiveDomainSpec)
    await domain.close()
  })

  it('reports nothing for a quiet timer and uses the injected clock for timestamps', async () => {
    const h = await boot()
    const o = await objective(h)
    await h.clock.advance(20 * MINUTE)
    expect(h.reported).toEqual([])
    expect(h.objectives.objective(o.id)?.createdAt).toBe(START.getTime())
  })

  it('refreshes bound task-rate key results with coalescing and announces updated goals when workspace/changed emits task patches', async () => {
    const h = await boot()
    const announcements: Array<{ spaceId: string; patches: readonly { kind: string; id: string; rev: number; op: string }[] }> = []
    h.ctx.provide('workspaceDomain' as never, {
      announce: (spaceId: string, patches: readonly { kind: string; id: string; rev: number; op: string }[]) => {
        announcements.push({ spaceId, patches })
      },
    } as never)

    const obj = await h.objectives.createObjective({
      spaceId: 'space-1',
      title: 'Ship Q4',
      owner: ada,
      period: PERIOD,
      state: 'active',
    })
    const kr = await keyResult(h, obj.id, {
      title: 'Project completion',
      target: { kind: 'task-rate' },
      binding: { kind: 'task-rate', scope: { kind: 'project', id: 'proj-1' } },
    })

    let rate = 0.25
    let resolveFirst!: (reading: { value: number; sampledAt: number }) => void
    let calls = 0
    h.objectives.registerResolver('task-rate', {
      resolve: () => {
        calls += 1
        if (calls === 1) {
          return new Promise((resolve) => { resolveFirst = resolve })
        }
        return Promise.resolve({ value: rate, sampledAt: h.clock.now().getTime() })
      },
    })

    const emit = h.ctx.emit.bind(h.ctx) as (event: string, ...args: unknown[]) => void

    // Non-task workspace/changed patches do not trigger task-rate refresh.
    emit('workspace/changed', { spaceId: 'space-1', patches: [{ kind: 'doc', id: 'd1', rev: 1, op: 'put' }] })
    await Promise.resolve()
    expect(calls).toBe(0)

    // Rapid consecutive task mutations coalesce into at most one in-flight + one queued follow-up.
    emit('workspace/changed', { spaceId: 'space-1', patches: [{ kind: 'task', id: 'CAN-1', rev: 2, op: 'put' }] })
    rate = 0.75
    emit('workspace/changed', { spaceId: 'space-1', patches: [{ kind: 'task', id: 'CAN-2', rev: 2, op: 'put' }] })
    emit('workspace/changed', { spaceId: 'space-1', patches: [{ kind: 'task', id: 'CAN-3', rev: 2, op: 'put' }] })

    await vi.waitFor(() => { expect(calls).toBe(1) })
    const firstSampledAt = h.clock.now().getTime()
    await h.clock.advance(1000)
    resolveFirst({ value: 0.25, sampledAt: firstSampledAt })

    await vi.waitFor(() => {
      expect(h.objectives.keyResult(kr.id)?.current).toBe(0.75)
    })
    expect(calls).toBe(2)
    expect(h.objectives.progress(obj.id)).toBe(0.75)
    const goalPatches = announcements
      .filter(item => item.spaceId === 'space-1')
      .flatMap(item => item.patches.filter(p => p.kind === 'goal' && p.id === obj.id && p.op === 'put'))
    expect(goalPatches.length).toBeGreaterThanOrEqual(2)
    expect(goalPatches[1]!.rev).toBeGreaterThan(goalPatches[0]!.rev)
  })

  it('backfills legacy unscoped objectives on startup, filters objectives/tree by spaceId, and enforces strict Space scope in refreshTaskRates', async () => {
    const media = new MemoryStorageMedia()
    const seedCtx = new Context()
    try {
      await mountMemoryStorageDomain(seedCtx, { media })
      const domain = await seedCtx.storageDomain.open(objectiveDomainSpec)
      await domain.table('objectives').put(ObjectiveId('legacy-obj'), {
        id: ObjectiveId('legacy-obj'),
        title: 'Legacy Objective',
        owner: ada,
        period: PERIOD,
        state: 'active',
        createdAt: START.getTime(),
        updatedAt: START.getTime(),
      })
      await domain.close()
    } finally {
      await seedCtx.fiber.dispose()
    }

    const ctx = new Context()
    contexts.push(ctx)
    await mountMemoryStorageDomain(ctx, { media })
    ctx.provide('spaceRegistry', {
      listSpaces: () => [{ id: 'space-archived', archived: true }, { id: 'space-a', archived: false }, { id: 'space-b', archived: false }],
    } as never)
    await ctx.plugin(createObjectivesPlugin({ clock: createFakeClock(START) }), Config({}))

    expect(ctx.objectives.objective(ObjectiveId('legacy-obj'))?.spaceId).toBe('space-a')

    const bObj = await ctx.objectives.createObjective({ spaceId: 'space-b', title: 'Space B Goal', owner: ada, period: PERIOD, state: 'active' })
    const unscoped = await ctx.objectives.createObjective({ title: 'Unscoped Goal', owner: ada, period: PERIOD, state: 'active' })

    expect(ctx.objectives.objectives('space-a').map(row => row.id)).toEqual([ObjectiveId('legacy-obj')])
    expect(ctx.objectives.objectives('space-b').map(row => row.id)).toEqual([bObj.id])
    expect(ctx.objectives.tree('space-a').map(node => node.objective.id)).toEqual([ObjectiveId('legacy-obj')])
    expect(ctx.objectives.tree('space-b').map(node => node.objective.id)).toEqual([bObj.id])

    const aKr = await ctx.objectives.createKeyResult({
      objectiveId: ObjectiveId('legacy-obj'),
      title: 'A rate',
      target: { kind: 'task-rate' },
      binding: { kind: 'task-rate', scope: { kind: 'project', id: 'p-a' } },
    }, ada)
    const bKr = await ctx.objectives.createKeyResult({
      objectiveId: bObj.id,
      title: 'B rate',
      target: { kind: 'task-rate' },
      binding: { kind: 'task-rate', scope: { kind: 'project', id: 'p-b' } },
    }, ada)
    await ctx.objectives.createKeyResult({
      objectiveId: unscoped.id,
      title: 'Unscoped rate',
      target: { kind: 'task-rate' },
      binding: { kind: 'task-rate', scope: { kind: 'project', id: 'p-u' } },
    }, ada)

    const resolved: string[] = []
    ctx.objectives.registerResolver('task-rate', {
      resolve: (binding) => {
        if (binding.kind === 'task-rate') resolved.push(binding.scope.id)
        return Promise.resolve({ value: 0.5, sampledAt: START.getTime() })
      },
    })

    if (!(ctx.objectives instanceof ObjectivesEngine)) throw new Error('expected ObjectivesEngine')
    const bOutcomes = await ctx.objectives.refreshTaskRates('space-b')
    expect(bOutcomes.map(item => item.id)).toEqual([bKr.id])
    expect(resolved).toEqual(['p-b'])
    expect(ctx.objectives.keyResult(aKr.id)?.current).toBe(0)
  })
})

describe('stored schemas', () => {
  const memberHuman = { kind: 'human', principal: 'ada' }
  const base = {
    id: 'k', objectiveId: 'o', title: 't', target: { kind: 'boolean' }, weight: 1, binding: { kind: 'manual' }, current: 0, state: 'ok',
    setBy: memberHuman, history: [{ at: 1, value: 1, state: 'ok', by: 'binding' }, { at: 2, value: 0, state: 'ok', by: memberHuman }],
    createdAt: 1, updatedAt: 1,
  }

  it('accepts a well-formed key result and brands its ids', () => {
    const parsed = keyResultSchema.parse(base)
    expect(parsed.id).toBe(KeyResultId('k'))
    expect(objectiveSchema.parse({
      id: 'o', title: 't', owner: { kind: 'circle', circle: 'c' }, period: { startsAt: 1, endsAt: 2 }, state: 'draft',
      createdAt: 1, updatedAt: 1, parent: 'p',
    }).parent).toBe(ObjectiveId('p'))
    expect(retainedNorthStarSchema.parse({ title: 't', statement: 's', setBy: memberHuman, updatedAt: 1 }).setBy).toEqual(memberHuman)
    expect(targetSchema.parse({ kind: 'currency', start: 0, goal: 1, currency: 'USD' })).toBeDefined()
    expect(bindingSchema.parse({ kind: 'record-aggregate', source: 's', op: 'avg', property: 'p' })).toBeDefined()
  })

  it('rejects stored rows that break an invariant', () => {
    expect(() => keyResultSchema.parse({ ...base, weight: 0 })).toThrow()
    expect(() => keyResultSchema.parse({ ...base, weight: 1e7 })).toThrow()
    expect(() => targetSchema.parse({ kind: 'number', start: -1e13, goal: 1 })).toThrow()
    expect(() => bindingSchema.parse({ kind: 'task-rate', scope: { kind: 'x'.repeat(201), id: 'a' } })).toThrow()
    expect(() => keyResultSchema.parse({ ...base, state: 'weird' })).toThrow()
    const counting = { kind: 'record-aggregate', source: 's', op: 'count', property: 'p' }
    expect(() => keyResultSchema.parse({ ...base, binding: counting })).toThrow()
    const blank = {
      id: 'o', title: '', owner: memberHuman, period: { startsAt: 1, endsAt: 2 }, state: 'draft', createdAt: 1, updatedAt: 1,
    }
    expect(() => objectiveSchema.parse(blank)).toThrow()
  })
})
