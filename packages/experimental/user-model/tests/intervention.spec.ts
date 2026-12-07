import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { createFakeClock } from '@moonweaveai/cantilune-agent-loop-testkit'
import type { InterventionService, HumanContextSource } from '@moonweaveai/cantilune-experimental-intervention'
import type { ResidentChangeListener, ResidentService, ResidentView } from '@moonweaveai/cantilune-experimental-resident'
import { createUserModelPlugin, createBoundarySource, UserModelServiceImpl, Config, BOUNDARY_COST } from '../src/index.ts'
import { createRig, strong, resident } from '../../intervention/tests/harness.ts'
import { InMemoryMemory } from '../../memory/tests/in-memory-memory.ts'
import { NOW, alice, human, setup, source, teardown } from './harness.ts'

afterEach(teardown)

async function impl() {
  const fixture = await setup()
  const model = new UserModelServiceImpl(
    { memory: fixture.memory, clock: createFakeClock(NOW), inAgentTurn: () => false, onConfirmed: () => {}, onMirrorLost: () => {} },
    { maxTextChars: 400, pageSize: 100, sensitiveTerms: [] },
  )
  return { ...fixture, model }
}

describe('boundaries in notify decisions under the plugin defaults', () => {
  const maximal = { ...strong, value: 1, urgency: 1, confidence: 1 }

  async function mount(start = NOW) {
    const rig = await createRig()
    const clock = createFakeClock(start)
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(start)
    const ctx = new Context()
    const residents: Pick<ResidentService, 'list' | 'onChange'> = { list: () => [{ id: resident }] as ResidentView[], onChange: () => () => {} }
    await ctx.plugin(class extends InMemoryMemory { constructor(inner: Context) { super(inner, () => new Date()) } })
    await ctx.plugin(createUserModelPlugin({ clock }), Config({}))
    ctx.provide('residents', residents as ResidentService)
    ctx.provide('intervention', rig.service)
    const model = ctx.userModel
    if (!(model instanceof UserModelServiceImpl)) throw new Error('the plugin provides the implementation')
    await vi.waitFor(() => { expect(model.boundariesNow(resident, {})).toEqual([]) })
    return { ctx, rig, clock }
  }

  it('keeps a maximal signal out of the inbox when its text names a stated topic', async () => {
    const { ctx, rig } = await mount()
    expect((await rig.service.notify(strong)).outcome).toBe('delivered')
    await ctx.userModel.setBoundary({ resident, key: 'travel', rule: { kind: 'topics', topics: ['flight'] }, reason: 'no travel news', statedBy: human, source })
    const held = await rig.service.notify(maximal)
    expect(held.outcome).not.toBe('delivered')
    expect(held.score).toBeLessThanOrEqual(0)
    expect(rig.posted.filter(item => item.title === maximal.title)).toHaveLength(1)
    await ctx.fiber.dispose()
  })

  it('holds a message inside an hours boundary and delivers it again outside', async () => {
    const { ctx, rig, clock } = await mount()
    await ctx.userModel.setBoundary({ resident, key: 'noon', rule: { kind: 'hours', windows: [{ start: '11:00', end: '13:00' }], timeZone: 'UTC' }, statedBy: human, source })
    const quiet = { ...maximal, title: 'Hello', body: 'Update' }
    expect((await rig.service.notify(quiet)).outcome).not.toBe('delivered')
    await clock.advance(3 * 3_600_000)
    expect((await rig.service.notify(quiet)).outcome).toBe('delivered')
    await ctx.fiber.dispose()
  })

  it('match the agenda class and spare a member audience', async () => {
    const { model } = await impl()
    await model.setBoundary({ resident: alice, key: 'work', rule: { kind: 'topics', topics: ['learn'] }, statedBy: human, source })
    await model.refreshBoundaries(alice)
    const source1 = createBoundarySource(model)
    const request = { ...strong, resident: alice, title: 'x', body: 'y' }
    expect(source1.boundaries?.('p', { ...request, agendaClass: 'learn' })).toEqual([{ reason: 'work: topic', cost: BOUNDARY_COST }])
    expect(source1.boundaries?.('p', request)).toEqual([])
    expect(source1.boundaries?.('p', { ...request, audience: 'member', agendaClass: 'learn' })).toEqual([])
  })

  it('fail loud for a resident whose boundaries were never loaded', async () => {
    const { model } = await impl()
    expect(() => model.boundariesNow(alice, { topic: 'x' })).toThrow(expect.objectContaining({ code: 'USER_MODEL_NOT_FOUND' }))
  })

  it('stay current through writes of the service', async () => {
    const { model } = await impl()
    await model.refreshBoundaries(alice)
    const stated = await model.setBoundary({ resident: alice, key: 'a', rule: { kind: 'topics', topics: ['x'] }, statedBy: human, source })
    expect(model.boundariesNow(alice, { topic: 'x' })).toHaveLength(1)
    await model.retract({ resident: alice, item: stated.id, actor: human, reason: 'changed' })
    expect(model.boundariesNow(alice, { topic: 'x' })).toEqual([])
  })
})

describe('plugin wiring', () => {
  async function boot() {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
    const clock = createFakeClock(NOW)
    const ctx = new Context()
    const listeners: ResidentChangeListener[] = []
    const views = [{ id: alice }, { id: 'bob' as typeof alice }] as ResidentView[]
    const residents: Pick<ResidentService, 'list' | 'onChange'> = {
      list: () => views,
      onChange: (listener) => { listeners.push(listener); return () => { listeners.splice(listeners.indexOf(listener), 1) } },
    }
    const sources: HumanContextSource[] = []
    const intervention: Pick<InterventionService, 'registerContext'> = {
      registerContext: (added) => { sources.push(added); return () => { sources.splice(sources.indexOf(added), 1) } },
    }
    await ctx.plugin(class extends InMemoryMemory { constructor(inner: Context) { super(inner, () => new Date()) } })
    await ctx.plugin(createUserModelPlugin({ clock }), Config({ boundaryRefreshSeconds: 30 }))
    ctx.provide('residents', residents as ResidentService)
    ctx.provide('intervention', intervention as InterventionService)
    return { ctx, clock, sources, listeners }
  }

  it('registers a source once intervention exists and loads every resident, then removes it', async () => {
    const { ctx, sources, listeners } = await boot()
    await vi.waitFor(() => { expect(sources).toHaveLength(1) })
    await vi.waitFor(() => { expect(sources[0]?.boundaries?.('p', { ...strong, resident: alice, title: 't', body: 'b' })).toEqual([]) })
    expect(listeners).toHaveLength(1)
    await ctx.fiber.dispose()
    vi.useRealTimers()
    expect(sources).toHaveLength(0)
    expect(listeners).toHaveLength(0)
  })

  it('rereads boundaries on a resident change and on the period, and refuses a resident whose boundaries cannot be reread until they can', async () => {
    const { ctx, clock, sources, listeners } = await boot()
    await vi.waitFor(() => { expect(sources).toHaveLength(1) })
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    const model = ctx.userModel
    await model.setBoundary({ resident: alice, key: 'a', rule: { kind: 'topics', topics: ['tea'] }, statedBy: human, source })
    const read = () => sources[0]?.boundaries?.('p', { ...strong, resident: alice, title: 'tea time', body: 'b' })
    await vi.waitFor(() => { expect(read()).toHaveLength(1) })
    const bad = await ctx.memory.remember({
      resident: alice, statement: 'bad', entities: ['user-model'], entity: 'user-model/preference', predicate: 'k', validFrom: new Date(), source, trust: 'verified',
    })
    await listeners[0]?.({ kind: 'provisioned', resident: { id: alice } as ResidentView })
    expect(warn).toHaveBeenCalled()
    warn.mockClear()
    await clock.advance(30_000)
    await vi.waitFor(() => { expect(warn).toHaveBeenCalled() })
    expect(read).toThrow(expect.objectContaining({ code: 'USER_MODEL_NOT_FOUND' }))
    await ctx.memory.correctFact(alice, bad, new Date(), 'repaired', { kind: 'human', principal: 'owner' })
    await clock.advance(30_000)
    await vi.waitFor(() => { expect(read()).toHaveLength(1) })
  })
})

describe('overlapping rereads', () => {
  it('lets the newest reread decide the mirror, whether an older one fails or succeeds late', async () => {
    const { model, memory } = await impl()
    const original = memory.listCurrent.bind(memory)
    const reads: Array<{ readonly release: () => void; readonly fail: () => void }> = []
    vi.spyOn(memory, 'listCurrent').mockImplementation((...args) => new Promise((resolve, reject) => {
      reads.push({ release: () => { resolve(original(...args)) }, fail: () => { reject(new Error('late failure')) } })
    }))
    const older = model.refreshBoundaries(alice)
    const newer = model.refreshBoundaries(alice)
    await vi.waitFor(() => { expect(reads).toHaveLength(2) })
    reads[1]?.release()
    await newer
    reads[0]?.fail()
    await expect(older).rejects.toThrow('late failure')
    expect(model.boundariesNow(alice, {})).toEqual([])
    const olderAgain = model.refreshBoundaries(alice)
    const newerAgain = model.refreshBoundaries(alice)
    await vi.waitFor(() => { expect(reads).toHaveLength(4) })
    reads[3]?.fail()
    await expect(newerAgain).rejects.toThrow('late failure')
    reads[2]?.release()
    await olderAgain
    expect(() => model.boundariesNow(alice, {})).toThrow(expect.objectContaining({ code: 'USER_MODEL_NOT_FOUND' }))
  })
})
