/** Takeover state: start and return seam, tool gate, timeout, release, and the logged events. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Context, type Events } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/dsh-agent'
import { createFakeClock, type FakeClock } from '@moonweaveai/dsh-agent-loop-testkit'
import { Config } from '../src/config.ts'
import { EnvironmentTakeover, takeoverView } from '../src/takeover.ts'
import type { ToolDispatchExecution, ToolExecutionResult } from '@moonweaveai/dsh-tools'
import type { EnvironmentChangedData } from '@moonweaveai/dsh-experimental-environment'
import { agentOf, bindingsOf, fakeOf, provideRequestContext, sid, type FakeAgent, type Place } from './support/helpers.ts'

const RAN = fakeOf<ToolExecutionResult>({ isError: false, value: 'ran' })
const CHANGED = fakeOf<EnvironmentChangedData>({})


describe('EnvironmentTakeover', () => {
  let ctx: Context
  let clock: FakeClock
  let places: Map<Agent, Place>
  let fake: FakeAgent
  let service: EnvironmentTakeover

  async function mount(config: Parameters<typeof Config>[0] = {}): Promise<void> {
    ctx = new Context()
    ctx.provide('environmentBindings', bindingsOf(places))
    provideRequestContext(ctx)
    service = new EnvironmentTakeover(ctx, Config(config), clock)
  }

  /** Run the `tools/execute` waterfall the way the tool pipeline does. */
  function execute(name: string, agent: Agent | undefined, signal = new AbortController().signal): Promise<ToolExecutionResult> {
    const exec = fakeOf<ToolDispatchExecution>({ agent, name, signal })
    return ctx.waterfall('tools/execute', exec, () => Promise.resolve(RAN))
  }

  beforeEach(async () => {
    clock = createFakeClock(new Date('2026-12-05T00:00:00Z'))
    places = new Map()
    fake = agentOf('s1')
    places.set(fake.agent, { isolation: 'container', display: 'available' })
    await mount()
  })
  afterEach(async () => { await ctx?.fiber.dispose() })

  it('starts a takeover, logs it, and exposes the view and the list', () => {
    const emitted = vi.fn()
    ctx.on('environment/takeover', emitted)
    const record = service.start(fake.agent, 'browser')
    expect(record).toMatchObject({ sessionId: 's1', environmentId: 'env-a', surface: 'browser', startedAt: clock.now().getTime() })
    expect(service.current(sid('s1'))).toBe(record)
    expect(service.list()).toEqual([record])
    expect(takeoverView(record)).toEqual({ id: record.id, surface: 'browser', startedAt: record.startedAt })
    const started = { phase: 'started', takeoverId: record.id, surface: 'browser', environmentId: 'env-a' }
    expect(fake.appended).toEqual([{ type: 'environment/takeover', data: started }])
    expect(emitted).toHaveBeenCalledWith(sid('s1'), started)
  })

  it('tells start listeners about the new takeover, survives one that throws, and stops after disposal', () => {
    const seen: unknown[] = []
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    ctx.effect(() => service.onStart(() => { throw new Error('listener down') }), 'test-failing-listener')
    const off = service.onStart((started) => { seen.push(started.id) })
    const record = service.start(fake.agent, 'browser')
    expect(seen).toEqual([record.id])
    expect(warn).toHaveBeenCalledWith('A takeover start listener failed.', { error: new Error('listener down') })
    off()
    return service.returnControl(sid('s1'), 'human').then(() => {
      service.start(fake.agent, 'browser')
      expect(seen).toHaveLength(1)
    })
  })

  it.each<[string, Place | undefined, string]>([
    ['unbound', undefined, 'VIEW_NOT_BOUND'],
    ['in the Host world', { isolation: 'same-world', display: 'none' }, 'VIEW_UNSUPPORTED'],
  ])('refuses a Session that is %s', (_, place, code) => {
    const other = agentOf('s2')
    if (place !== undefined) places.set(other.agent, place)
    expect(() => service.start(other.agent, 'browser')).toThrow(expect.objectContaining({ code }))
    expect(other.appended).toEqual([])
  })

  it('refuses a second takeover of one Session', () => {
    service.start(fake.agent, 'browser')
    expect(() => service.start(fake.agent, 'desktop')).toThrow(expect.objectContaining({ code: 'VIEW_TAKEOVER_ACTIVE' }))
  })

  it('holds the Agent\'s tool calls until control returns, and lets other Sessions and exempt tools through', async () => {
    await ctx.fiber.dispose()
    await mount({ exemptTools: ['ask_user'] })
    service.start(fake.agent, 'browser')
    const other = agentOf('s2')
    await expect(execute('click', other.agent)).resolves.toBe(RAN)
    await expect(execute('click', undefined)).resolves.toBe(RAN)
    await expect(execute('ask_user', fake.agent)).resolves.toBe(RAN)
    let released = false
    const held = execute('click', fake.agent).then((value) => { released = true; return value })
    await clock.advance(1000)
    expect(released).toBe(false)
    await service.returnControl(sid('s1'), 'human')
    await expect(held).resolves.toBe(RAN)
  })

  it('stops a waiting tool call when its signal aborts, before and during the wait', async () => {
    service.start(fake.agent, 'browser')
    const abort = new AbortController()
    const waiting = service.waitForReturn(sid('s1'), abort.signal)
    abort.abort(new Error('cancelled'))
    await expect(waiting).rejects.toThrow('cancelled')
    await expect(service.waitForReturn(sid('s1'), abort.signal)).rejects.toThrow('cancelled')
    expect(service.current(sid('s1'))).toBeDefined()
  })

  it('returns control with the duration, logs it once, and shares concurrent returns', async () => {
    const record = service.start(fake.agent, 'desktop')
    await clock.advance(2500)
    const [first, second] = await Promise.all([service.returnControl(sid('s1'), 'human'), service.returnControl(sid('s1'), 'human')])
    expect(first).toBe(second)
    expect(first).toBe(record)
    expect(fake.appended.map(event => event.data)).toEqual([
      expect.objectContaining({ phase: 'started' }),
      { phase: 'returned', takeoverId: record.id, surface: 'desktop', environmentId: 'env-a', reason: 'human', durationMs: 2500 },
    ])
    expect(service.current(sid('s1'))).toBeUndefined()
    await expect(service.returnControl(sid('s1'), 'human')).rejects.toMatchObject({ code: 'VIEW_NO_TAKEOVER' })
  })

  it('joins the summarizer texts in registration order and omits a failed, empty, or slow one', async () => {
    const fails = vi.fn(() => { throw new Error('boom') })
    const slow = vi.fn((_: unknown, signal: AbortSignal) => new Promise<string>((_resolve, reject) => {
      signal.addEventListener('abort', () => { reject(signal.reason as Error) })
    }))
    const dropOne = service.registerSummarizer(() => 'first')
    service.registerSummarizer(() => undefined)
    service.registerSummarizer(() => '')
    service.registerSummarizer(fails)
    service.registerSummarizer(async () => 'second')
    const dropSlow = service.registerSummarizer(slow)
    service.start(fake.agent, 'browser')
    const returning = service.returnControl(sid('s1'), 'human')
    await clock.advance(5000)
    await returning
    expect(fake.appended.at(-1)?.data).toMatchObject({ phase: 'returned', summary: 'first\nsecond' })
    dropOne()
    dropSlow()
    service.start(fake.agent, 'browser')
    await service.returnControl(sid('s1'), 'human')
    expect(fake.appended.at(-1)?.data).toMatchObject({ phase: 'returned', summary: 'second' })
  })

  it('omits the summary when no summarizer reports anything', async () => {
    service.registerSummarizer(() => undefined)
    service.start(fake.agent, 'browser')
    await service.returnControl(sid('s1'), 'human')
    expect(fake.appended.at(-1)?.data).not.toHaveProperty('summary')
  })

  it('returns control by itself after the configured maximum duration', async () => {
    await ctx.fiber.dispose()
    await mount({ maxTakeoverMinutes: 2 })
    service.start(fake.agent, 'browser')
    await clock.advance(119_000)
    expect(service.current(sid('s1'))).toBeDefined()
    await clock.advance(1000)
    await vi.waitFor(() => { expect(service.current(sid('s1'))).toBeUndefined() })
    expect(fake.appended.at(-1)?.data).toMatchObject({ phase: 'returned', reason: 'timeout', durationMs: 120_000 })
  })

  it('releases the takeover when the environment binding changes or the Agent is disposed', async () => {
    service.start(fake.agent, 'browser')
    ctx.emit('environment/changed', sid('s1'), CHANGED)
    await vi.waitFor(() => { expect(service.current(sid('s1'))).toBeUndefined() })
    expect(fake.appended.at(-1)?.data).toMatchObject({ reason: 'released' })
    ctx.emit('environment/changed', sid('s1'), CHANGED)
    service.start(fake.agent, 'browser')
    ctx.emit(fakeOf<ThisParameterType<Events['agent/disposed']>>({}), 'agent/disposed', { agent: fake.agent })
    await vi.waitFor(() => { expect(service.current(sid('s1'))).toBeUndefined() })
  })

  it('logs and survives a failing log write during a quiet return', async () => {
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    service.start(fake.agent, 'browser')
    fakeOf<{ session: { append: unknown } }>(fake.agent).session.append = () => { throw new Error('disk full') }
    ctx.emit('environment/changed', sid('s1'), CHANGED)
    await vi.waitFor(() => { expect(warn).toHaveBeenCalledWith('A takeover could not be recorded as returned.', expect.anything()) })
    expect(service.current(sid('s1'))).toBeUndefined()
  })

  it('returns every takeover when the plugin stops and refuses new ones meanwhile', async () => {
    const second = agentOf('s2')
    places.set(second.agent, { isolation: 'vm', display: 'available' })
    service.start(fake.agent, 'browser')
    service.start(second.agent, 'desktop')
    await ctx.fiber.dispose()
    expect(fake.appended.at(-1)?.data).toMatchObject({ phase: 'returned', reason: 'released' })
    expect(second.appended.at(-1)?.data).toMatchObject({ phase: 'returned', reason: 'released' })
    expect(() => service.start(fake.agent, 'browser')).toThrow(expect.objectContaining({ code: 'VIEW_CLOSED' }))
  })

  it('warns and still stops when a return cannot be recorded at shutdown', async () => {
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    service.start(fake.agent, 'browser')
    fakeOf<{ session: { append: unknown } }>(fake.agent).session.append = () => { throw new Error('disk full') }
    await ctx.fiber.dispose()
    expect(warn).toHaveBeenCalledWith('A takeover could not be recorded as returned while the plugin stopped.', expect.anything())
  })
})
