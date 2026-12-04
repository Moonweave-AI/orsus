import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { createFakeClock } from '@moonweaveai/dsh-agent-loop-testkit'
import type { InterventionService, HumanContextSource } from '@moonweaveai/dsh-experimental-intervention'
import type { ResidentChangeListener, ResidentService, ResidentView } from '@moonweaveai/dsh-experimental-resident'
import { createUserModelPlugin, createBoundarySource, UserModelServiceImpl, Config } from '../src/index.ts'
import { createRig, strong, resident } from '../../intervention/tests/harness.ts'
import { InMemoryMemory } from '../../memory/tests/in-memory-memory.ts'
import { NOW, alice, human, setup, source, teardown } from './harness.ts'

afterEach(teardown)

async function impl() {
  const fixture = await setup()
  const model = new UserModelServiceImpl(
    { memory: fixture.memory, clock: createFakeClock(NOW), inAgentTurn: () => false, onConfirmed: () => {} },
    { maxTextChars: 400, pageSize: 100, sensitiveTerms: [] },
  )
  return { ...fixture, model }
}

describe('boundaries in notify decisions', () => {
  it('hold a message that would be delivered, by topic words in its text', async () => {
    const rig = await createRig()
    const { model } = await impl()
    await model.refreshBoundaries(resident)
    rig.service.registerContext(createBoundarySource(model, 1))
    expect((await rig.service.notify(strong)).outcome).toBe('delivered')
    await model.setBoundary({ resident, key: 'travel', rule: { kind: 'topics', topics: ['flight'] }, reason: 'no travel news', statedBy: human, source })
    const held = await rig.service.notify(strong)
    expect(held.outcome).not.toBe('delivered')
    expect(held.score).toBeLessThan(0.2)
  })

  it('hold a message inside an hours boundary and release it outside', async () => {
    const rig = await createRig()
    const { model } = await impl()
    await model.setBoundary({ resident, key: 'noon', rule: { kind: 'hours', windows: [{ start: '11:00', end: '13:00' }], timeZone: 'UTC' }, statedBy: human, source })
    await model.refreshBoundaries(resident)
    rig.service.registerContext(createBoundarySource(model, 1))
    expect((await rig.service.notify({ ...strong, title: 'Hello', body: 'Update' })).outcome).not.toBe('delivered')
    await rig.clock.advance(3 * 3_600_000)
  })

  it('match the agenda class and spare a member audience', async () => {
    const { model } = await impl()
    await model.setBoundary({ resident: alice, key: 'work', rule: { kind: 'topics', topics: ['learn'] }, statedBy: human, source })
    await model.refreshBoundaries(alice)
    const source1 = createBoundarySource(model, 0.3)
    const request = { ...strong, resident: alice, title: 'x', body: 'y' }
    expect(source1.boundaries?.('p', { ...request, agendaClass: 'learn' })).toEqual([{ reason: 'work: topic', cost: 0.3 }])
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

  it('rereads boundaries on a resident change and on the period, and survives a failing resident', async () => {
    const { ctx, clock, sources, listeners } = await boot()
    await vi.waitFor(() => { expect(sources).toHaveLength(1) })
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    const model = ctx.userModel
    await model.setBoundary({ resident: alice, key: 'a', rule: { kind: 'topics', topics: ['tea'] }, statedBy: human, source })
    const read = () => sources[0]?.boundaries?.('p', { ...strong, resident: alice, title: 'tea time', body: 'b' })
    await vi.waitFor(() => { expect(read()).toHaveLength(1) })
    await ctx.memory.remember({
      resident: alice, statement: 'bad', entities: ['user-model'], entity: 'user-model/preference', predicate: 'k', validFrom: new Date(), source, trust: 'verified',
    })
    await listeners[0]?.({ kind: 'provisioned', resident: { id: alice } as ResidentView })
    expect(warn).toHaveBeenCalled()
    warn.mockClear()
    await clock.advance(30_000)
    await vi.waitFor(() => { expect(warn).toHaveBeenCalled() })
    expect(read()).toHaveLength(1)
  })
})
