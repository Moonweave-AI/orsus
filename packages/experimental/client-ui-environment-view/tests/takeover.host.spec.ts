/** Takeover state: start and return seam, tool gate, timeout, release, and the logged events. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { brandString } from '@moonweaveai/orsus-brand'
import { Context, type Events } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import { createFakeClock, type FakeClock, MemoryStorageMedia } from '@moonweaveai/orsus-agent-loop-testkit'
import { bootAuditInbox } from '../../human-inbox/tests/audit-harness.ts'
import { Config } from '../src/config.ts'
import type { ViewId } from '../src/types.ts'
import { EnvironmentTakeover, takeoverView } from '../src/takeover.ts'
import type { ToolDispatchExecution, ToolExecutionResult } from '@moonweaveai/orsus-tools'
import type { EnvironmentChangedData } from '@moonweaveai/orsus-experimental-environment'
import { agentOf, bindingsOf, eid, environmentsOf, fakeOf, provideRequestContext, sid, type FakeAgent, type Place } from './support/helpers.ts'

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
    ctx.provide('environments', environmentsOf(clock).service)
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
    ctx.on('computer/takeover', emitted)
    const record = service.start(fake.agent, 'browser')
    const startedAt = clock.now().getTime()
    expect(record).toMatchObject({
      sessionId: 's1',
      target: 'environment',
      reason: 'manual',
      environmentId: 'env-a',
      surface: 'browser',
      startedAt,
    })
    expect(service.current(sid('s1'))).toBe(record)
    expect(service.list()).toEqual([record])
    expect(takeoverView(record)).toEqual({ id: record.id, surface: 'browser', startedAt: record.startedAt })
    const started = {
      phase: 'started',
      takeoverId: record.id,
      target: 'environment',
      reason: 'manual',
      startedAt,
      surface: 'browser',
      environmentId: 'env-a',
    }
    expect(fake.appended).toEqual([{ type: 'computer/takeover', data: started }])
    expect(emitted).toHaveBeenCalledWith(sid('s1'), started)
  })

  it('logs target and reason overrides for host and tab takeovers without environmentId', async () => {
    await ctx.fiber.dispose()
    await mount({ allowHostBrowser: true })
    const hostAgent = agentOf('s-host')
    places.set(hostAgent.agent, { isolation: 'same-world', display: 'none' })
    const t0 = clock.now().getTime()
    const hostRecord = service.start(hostAgent.agent, 'browser', undefined, { reason: 'mouse' })
    expect(hostRecord).toMatchObject({ target: 'host', reason: 'mouse', startedAt: t0 })
    expect(hostAgent.appended[0]).toEqual({
      type: 'computer/takeover',
      data: { phase: 'started', takeoverId: hostRecord.id, target: 'host', reason: 'mouse', startedAt: t0, surface: 'browser' },
    })
    await clock.advance(1_500)
    await service.returnControl(hostAgent.agent.id, 'timeout')
    expect(hostAgent.appended[1]).toEqual({
      type: 'computer/takeover',
      data: {
        phase: 'returned',
        takeoverId: hostRecord.id,
        target: 'host',
        reason: 'mouse',
        returnReason: 'timeout',
        startedAt: t0,
        endedAt: t0 + 1_500,
        durationMs: 1_500,
        surface: 'browser',
      },
    })

    const tabAgent = agentOf('s-tab')
    places.set(tabAgent.agent, { isolation: 'same-world', display: 'none' })
    const tabStart = clock.now().getTime()
    const tabRecord = service.start(tabAgent.agent, 'browser', undefined, { target: 'tab', reason: 'signin' })
    expect(tabRecord).toMatchObject({ target: 'tab', reason: 'signin', startedAt: tabStart })
    expect(tabAgent.appended[0]).toEqual({
      type: 'computer/takeover',
      data: { phase: 'started', takeoverId: tabRecord.id, target: 'tab', reason: 'signin', startedAt: tabStart, surface: 'browser' },
    })
    await clock.advance(500)
    await service.returnControl(tabAgent.agent.id, 'human')
    expect(tabAgent.appended[1]).toEqual({
      type: 'computer/takeover',
      data: {
        phase: 'returned',
        takeoverId: tabRecord.id,
        target: 'tab',
        reason: 'signin',
        returnReason: 'human',
        startedAt: tabStart,
        endedAt: tabStart + 500,
        durationMs: 500,
        surface: 'browser',
      },
    })
  })

  it('lets an attached view claim a page sign-in, but not a Desktop tab sign-in', async () => {
    await mount({ allowHostBrowser: true })
    const page = agentOf('s-page')
    places.set(page.agent, { isolation: 'same-world', display: 'none' })
    const record = service.start(page.agent, 'browser', undefined, { reason: 'signin' })
    expect(service.view(page.agent.id)).toMatchObject({ signin: true, claimable: true })
    const viewId = brandString<ViewId>('view-page')
    expect(service.start(page.agent, 'browser', viewId)).toBe(record)

    const tab = agentOf('s-native')
    places.set(tab.agent, { isolation: 'same-world', display: 'none' })
    service.start(tab.agent, 'browser', undefined, { target: 'tab', reason: 'signin' })
    expect(service.view(tab.agent.id)).not.toHaveProperty('signin')
    expect(service.view(tab.agent.id)).not.toHaveProperty('claimable')
    expect(() => service.start(tab.agent, 'browser', viewId)).toThrow()
  })

  it('tells start listeners about the new takeover, survives one that throws, and stops after disposal', () => {
    const seen: unknown[] = []
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    ctx.effect(() => service.onStart(() => { throw new Error('listener down') }), 'test-failing-listener')
    const off = service.onStart((started) => { seen.push(started.id) })
    const record = service.start(fake.agent, 'browser')
    expect(seen).toEqual([record.id])
    expect(warn).toHaveBeenCalledWith('A takeover start listener failed.')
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

  it('holds human input until the registered baseline settles', async () => {
    const baseline = Promise.withResolvers<undefined>()
    service.onStart(() => baseline.promise)
    const applied = vi.fn(() => Promise.resolve())
    const viewId = brandString<ViewId>('viewer')
    const record = service.start(fake.agent, 'browser', viewId)
    expect(service.inputAuthority(fake.agent.id, viewId)).toBeUndefined()
    await expect(service.applyInput(fake.agent.id, viewId, applied)).resolves.toBe(false)
    expect(applied).not.toHaveBeenCalled()
    const ready = Promise.withResolvers<undefined>()
    ctx.on('environment/takeover-input-ready', (sessionId) => {
      if (sessionId === fake.agent.id) ready.resolve(undefined)
    })
    baseline.resolve(undefined)
    await ready.promise
    expect(service.inputAuthority(fake.agent.id, viewId)).toBe(record.id)
    await expect(service.applyInput(fake.agent.id, viewId, applied)).resolves.toBe(true)
    expect(applied).toHaveBeenCalledOnce()
  })

  it('lets one attached browser view claim an approved takeover without a second start record', () => {
    const record = service.start(fake.agent, 'browser')
    const owner = brandString<ViewId>('viewer')
    const other = brandString<ViewId>('other')
    expect(service.view(fake.agent.id)).toMatchObject({ claimable: true })
    expect(service.inputAuthority(fake.agent.id, owner)).toBeUndefined()
    expect(service.start(fake.agent, 'browser', owner)).toBe(record)
    expect(service.inputAuthority(fake.agent.id, owner)).toBe(record.id)
    expect(service.inputAuthority(fake.agent.id, other)).toBeUndefined()
    expect(() => service.start(fake.agent, 'browser', other)).toThrow(expect.objectContaining({ code: 'VIEW_TAKEOVER_ACTIVE' }))
    expect(fake.appended).toHaveLength(1)
  })

  it('keeps a takeover whose view ended and lets the next view claim it', () => {
    const record = service.start(fake.agent, 'browser')
    const lost = brandString<ViewId>('lost')
    const next = brandString<ViewId>('next')
    service.start(fake.agent, 'browser', lost)
    service.releaseView(fake.agent.id, next)
    expect(service.inputAuthority(fake.agent.id, lost)).toBe(record.id)
    service.releaseView(fake.agent.id, lost)
    expect(service.inputAuthority(fake.agent.id, lost)).toBeUndefined()
    expect(service.view(fake.agent.id)).toMatchObject({ id: record.id, claimable: true })
    expect(service.start(fake.agent, 'browser', next)).toBe(record)
    expect(service.inputAuthority(fake.agent.id, next)).toBe(record.id)
    expect(fake.appended).toHaveLength(1)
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
      {
        phase: 'returned',
        takeoverId: record.id,
        target: 'environment',
        reason: 'manual',
        returnReason: 'human',
        startedAt: record.startedAt,
        endedAt: record.startedAt + 2500,
        durationMs: 2500,
        surface: 'desktop',
        environmentId: 'env-a',
      },
    ])
    expect(service.current(sid('s1'))).toBeUndefined()
    await expect(service.returnControl(sid('s1'), 'human')).rejects.toMatchObject({ code: 'VIEW_NO_TAKEOVER' })
  })

  it('keeps successful observations in registration order and reports failed or timed-out observations as unknown', async () => {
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
    expect(fake.appended.at(-1)?.data).toMatchObject({ phase: 'returned', summary: 'first\nsecond\nSome takeover observations are unknown.' })
    dropOne()
    dropSlow()
    service.start(fake.agent, 'browser')
    await service.returnControl(sid('s1'), 'human')
    expect(fake.appended.at(-1)?.data).toMatchObject({ phase: 'returned', summary: 'second\nSome takeover observations are unknown.' })
  })

  it('drains already accepted human input before summarizing and refuses any new input', async () => {
    const viewId = brandString<ViewId>('viewer')
    const id = sid('s1')
    const dispatched = Promise.withResolvers<undefined>()
    const summarize = vi.fn(() => 'input settled')
    service.registerSummarizer(summarize)
    service.start(fake.agent, 'browser', viewId)
    const input = service.applyInput(id, viewId, () => dispatched.promise)
    const returning = service.returnControl(id, 'human')
    expect(service.inputAuthority(id, viewId)).toBeUndefined()
    await expect(service.applyInput(id, viewId, () => Promise.reject(new Error('unexpected input')))).resolves.toBe(false)
    expect(summarize).not.toHaveBeenCalled()
    dispatched.resolve(undefined)
    await expect(input).resolves.toBe(true)
    await returning
    expect(summarize).toHaveBeenCalledOnce()
  })

  it('stores takeover audit phases and summary in the mounted human inbox', async () => {
    await ctx.fiber.dispose()
    const inbox = await bootAuditInbox(new MemoryStorageMedia(), clock)
    ctx = inbox.ctx
    ctx.provide('environments', environmentsOf(clock).service)
    ctx.provide('environmentBindings', bindingsOf(places))
    provideRequestContext(ctx)
    service = new EnvironmentTakeover(ctx, Config({}), clock)
    service.registerSummarizer(() => 'Opened the sign-in page.\nCreated sign-in.txt.')
    const record = service.start(fake.agent, 'browser')
    await service.returnControl(record.sessionId, 'human')
    const stream = ctx.humanInbox.auditStream
    if (stream === undefined) throw new Error('The human inbox audit stream did not mount.')
    const entries = stream.read({ kind: 'environment-takeover', subject: 'env-a' })
    expect(entries).toMatchObject([
      { seq: 1, detail: { phase: 'started', takeoverId: record.id } },
      { seq: 2, detail: { phase: 'ended', takeoverId: record.id }, summary: 'Opened the sign-in page. Created sign-in.txt.' },
    ])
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
    expect(fake.appended.at(-1)?.data).toMatchObject({ phase: 'returned', returnReason: 'timeout', durationMs: 120_000 })
  })

  it('releases the takeover when the environment binding changes or the Agent is disposed', async () => {
    service.start(fake.agent, 'browser')
    ctx.emit('environment/changed', sid('s1'), CHANGED)
    await vi.waitFor(() => { expect(service.current(sid('s1'))).toBeUndefined() })
    expect(fake.appended.at(-1)?.data).toMatchObject({ returnReason: 'released' })
    ctx.emit('environment/changed', sid('s1'), CHANGED)
    service.start(fake.agent, 'browser')
    ctx.emit(fakeOf<ThisParameterType<Events['agent/disposed']>>({}), 'agent/disposed', { agent: fake.agent })
    await vi.waitFor(() => { expect(service.current(sid('s1'))).toBeUndefined() })
  })

  it('leaves the Agent running and starts no timer when the start append fails', async () => {
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    const saved = vi.spyOn(fake.agent.session, 'append').mockImplementationOnce(() => { throw new Error('disk full') })
    expect(() => service.start(fake.agent, 'browser')).toThrow(expect.objectContaining({ code: 'VIEW_LOG_FAILED' }))
    expect(service.current(sid('s1'))).toBeUndefined()
    await expect(execute('browser', fake.agent)).resolves.toBe(RAN)
    await clock.advance(60 * 60_000)
    expect(saved).toHaveBeenCalledTimes(1)
    expect(warn).not.toHaveBeenCalled()
    expect(service.start(fake.agent, 'browser')).toBeDefined()
  })

  it('keeps tools paused after a failed quiet return and releases them only after the same return is logged', async () => {
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    const started = service.start(fake.agent, 'browser')
    const summarized = vi.fn(() => 'observed work')
    service.registerSummarizer(summarized)
    const saved = vi.spyOn(fake.agent.session, 'append').mockImplementationOnce(() => { throw new Error('disk full') })
    const ran = vi.fn()
    const held = execute('browser', fake.agent).then(ran)
    ctx.emit('environment/changed', sid('s1'), CHANGED)
    await vi.waitFor(() => {
      expect(warn).toHaveBeenCalledWith(
        'A takeover could not be recorded as returned. Environment actions remain paused. Retry Return control.',
        { sessionId: 's1' },
      )
    })
    expect(service.current(sid('s1'))).toBe(started)
    expect(ran).not.toHaveBeenCalled()
    const failedRecord = saved.mock.calls[0]?.[1]
    await service.returnControl(sid('s1'), 'human')
    await held
    expect(fake.appended.at(-1)?.data).toEqual(failedRecord)
    expect(fake.appended.at(-1)?.data).toMatchObject({ phase: 'returned', returnReason: 'released', summary: 'observed work' })
    expect(summarized).toHaveBeenCalledOnce()
    expect(ran).toHaveBeenCalledWith(RAN)
  })

  it('returns every takeover when the plugin stops and refuses new ones meanwhile', async () => {
    const second = agentOf('s2')
    places.set(second.agent, { isolation: 'vm', display: 'available', environmentId: eid('env-b') })
    service.start(fake.agent, 'browser')
    service.start(second.agent, 'desktop')
    await ctx.fiber.dispose()
    expect(fake.appended.at(-1)?.data).toMatchObject({ phase: 'returned', returnReason: 'released' })
    expect(second.appended.at(-1)?.data).toMatchObject({ phase: 'returned', returnReason: 'released' })
    expect(() => service.start(fake.agent, 'browser')).toThrow(expect.objectContaining({ code: 'VIEW_CLOSED' }))
  })

  it('warns and still stops when a return cannot be recorded at shutdown', async () => {
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    service.start(fake.agent, 'browser')
    fakeOf<{ session: { append: unknown } }>(fake.agent).session.append = () => { throw new Error('disk full') }
    const waiting = execute('browser', fake.agent)
    const refused = expect(waiting).rejects.toMatchObject({ code: 'VIEW_LOG_FAILED' })
    await ctx.fiber.dispose()
    await refused
    expect(warn).toHaveBeenCalledWith('A takeover could not be recorded as returned while the plugin stopped.')
  })
})
