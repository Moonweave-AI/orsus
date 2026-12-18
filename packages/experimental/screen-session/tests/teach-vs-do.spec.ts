/**
 * Fake-clock unit tests for CU-13 teach-vs-do in `@moonweaveai/orsus-experimental-screen-session`:
 * full-screen system prompt section registration & KV-cache latch, structured first-step
 * classification validation, automatic 20 s `cua.annotate` mark lifetime (configurable via Config),
 * mark refresh and clearing, `cua/activity` bridge, and `"Do it, and …"` target-reusing handoff.
 */

import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import {
  createFakeClock,
  mountAgentLoopTestDependencies,
  type FakeClock,
} from '@moonweaveai/orsus-agent-loop-testkit'
import SessionStore, { SessionId } from '@moonweaveai/orsus-session'
import SystemPrompt, { renderPrompt } from '@moonweaveai/orsus-system-prompt'
import {
  Config,
  createScreenSessionPlugin,
  FakeDisplayProvider,
  parseScreenFirstStepClassification,
  SCREEN_TEACH_OR_DO_GUIDANCE,
  SCREEN_TEACH_OR_DO_SECTION_NAME,
  validateConfigAtLoad,
  type ConfigInput,
  type ScreenMark,
  type ScreenSessionActor,
  type ScreenStateEvent,
} from '../src/index.ts'

const HUMAN_ACTOR: ScreenSessionActor = { kind: 'human', id: 'human-1' }

const TEACH_MARKS: readonly ScreenMark[] = [
  { n: 1, x: 64, y: 284, w: 292, h: 48, label: 'Export To', kind: 'teach' },
  { n: 2, x: 364, y: 284, w: 252, h: 48, label: 'PDF…', kind: 'teach' },
]

describe('CU-13 teach-vs-do prompt, mark lifetime, and handoff', () => {
  const disposables: Context[] = []

  afterEach(async () => {
    while (disposables.length > 0) {
      const ctx = disposables.pop()
      if (ctx !== undefined) await ctx.fiber.dispose()
    }
  })

  async function mount(configInput: ConfigInput = {}): Promise<{
    ctx: Context
    clock: FakeClock
    provider: FakeDisplayProvider
    stateEvents: ScreenStateEvent[]
  }> {
    const ctx = new Context()
    disposables.push(ctx)
    const clock = createFakeClock(new Date('2026-12-16T12:00:00Z'))
    const stateEvents: ScreenStateEvent[] = []
    await ctx.plugin(SessionStore)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(createScreenSessionPlugin({ clock }), Config(configInput))
    ctx.on('screen/state', (event) => { stateEvents.push(event) })
    const provider = new FakeDisplayProvider({ clock })
    ctx.screenSession.registerDisplayProvider(provider)
    return { ctx, clock, provider, stateEvents }
  }

  it('validates structured first-step teach/do classification without keyword heuristics', () => {
    expect(parseScreenFirstStepClassification({ mode: 'teach' })).toEqual({ mode: 'teach' })
    expect(parseScreenFirstStepClassification({ mode: 'do', summary: '  Export PDF  ' })).toEqual({
      mode: 'do',
      summary: 'Export PDF',
    })
    expect(() => parseScreenFirstStepClassification(null)).toThrow(/object/)
    expect(() => parseScreenFirstStepClassification({ mode: 'other' })).toThrow(/teach.*do/i)
    expect(() => parseScreenFirstStepClassification({ mode: 'teach', summary: 42 })).toThrow(/summary/)
  })

  it('rejects invalid teachMarkLifetimeMs values at config load', () => {
    expect(() => Config({ teachMarkLifetimeMs: 0 })).toThrow()
    const base = Config({})
    expect(() => {
      validateConfigAtLoad(Object.assign({}, base, { teachMarkLifetimeMs: Number.NaN }))
    }).toThrow(/teachMarkLifetimeMs/)
  })

  it('registers screen-session:teach-or-do section only for full-screen sessions and keeps prompt stable across teach -> do', async () => {
    const ctx = new Context()
    disposables.push(ctx)
    const clock = createFakeClock(new Date('2026-12-16T12:00:00Z'))
    await mountAgentLoopTestDependencies(ctx)
    await ctx.plugin(createScreenSessionPlugin({ clock }), Config({}))
    ctx.screenSession.registerDisplayProvider(new FakeDisplayProvider({ clock }))

    // Non-screen conversation receives zero full-screen prompt tokens.
    const plainSession = ctx.sessions.create(SessionId('plain-conv'))
    const plainAgent = { id: plainSession.id, session: plainSession } as never
    const plainAssembly = await ctx.systemPrompt.assemble({ agent: plainAgent })
    expect(plainAssembly.sections.find(s => s.name === SCREEN_TEACH_OR_DO_SECTION_NAME)?.text).toBe('')
    expect(renderPrompt(plainAssembly)).not.toContain('Full-screen mode on this computer')

    // Full-screen session opened in `ready` includes the section on Turn 1 and keeps it latched into `working`.
    const spec = ctx.screenSession.resolve({})
    const handle = await ctx.screenSession.open(spec, HUMAN_ACTOR)
    const screenSession = ctx.sessions.get(spec.session)!
    const screenAgent = { id: screenSession.id, session: screenSession } as never

    const readyAssembly = await ctx.systemPrompt.assemble({ agent: screenAgent })
    expect(readyAssembly.sections.find(s => s.name === SCREEN_TEACH_OR_DO_SECTION_NAME)?.text).toBe(
      SCREEN_TEACH_OR_DO_GUIDANCE,
    )
    const readyPrompt = renderPrompt(readyAssembly)
    expect(readyPrompt).toContain('`teach`')
    expect(readyPrompt).toContain('`annotate`')

    ctx.screenSession.startTeaching(handle.id, TEACH_MARKS)
    ctx.screenSession.continueFromTeaching(handle.id, { followUp: 'Do it, and email it to Yuki' })
    const workingAssembly = await ctx.systemPrompt.assemble({ agent: screenAgent })
    expect(renderPrompt(workingAssembly)).toBe(readyPrompt)
    await handle.close()

    const next = await ctx.screenSession.open(ctx.screenSession.resolve({ session: screenSession.id }), HUMAN_ACTOR)
    ctx.screenSession.startWorking(next.id)
    const firstWorking = await ctx.systemPrompt.assemble({ agent: screenAgent })
    expect(firstWorking.sections.find(s => s.name === SCREEN_TEACH_OR_DO_SECTION_NAME)?.text).toBe(SCREEN_TEACH_OR_DO_GUIDANCE)
    ctx.screenSession.finish(next.id, 'done')
    const finished = await ctx.systemPrompt.assemble({ agent: screenAgent })
    expect(finished.sections.find(s => s.name === SCREEN_TEACH_OR_DO_SECTION_NAME)?.text).toBe('')
  })

  it('automatically expires cua.annotate teach marks after configurable 20 s lifetime and clears overlay marks', async () => {
    const { ctx, clock, provider, stateEvents } = await mount()
    const spec = ctx.screenSession.resolve({})
    const handle = await ctx.screenSession.open(spec, HUMAN_ACTOR)
    const t0 = clock.now().getTime()

    ctx.screenSession.startTeaching(handle.id, TEACH_MARKS)
    expect(ctx.screenSession.get(handle.id)?.state).toEqual({ kind: 'teaching', marks: TEACH_MARKS })
    expect(ctx.screenSession.get(handle.id)?.teachMarksExpiresAt).toBe(t0 + 20_000)
    expect(stateEvents.at(-1)?.teachMarksExpiresAt).toBe(t0 + 20_000)
    expect(provider.annotations).toHaveLength(1)
    expect(provider.annotations[0]?.marks).toEqual(TEACH_MARKS)
    expect(clock.pendingTimers).toBe(1)

    // Still teaching 1 ms before the 20 s mark lifetime elapses.
    await clock.advance(19_999)
    expect(ctx.screenSession.get(handle.id)?.state.kind).toBe('teaching')

    // At exactly 20_000 ms, marks expire back to `ready` and overlay marks clear.
    await clock.advance(1)
    expect(ctx.screenSession.get(handle.id)?.state).toEqual({ kind: 'ready' })
    expect(ctx.screenSession.get(handle.id)?.teachMarksExpiresAt).toBeUndefined()
    expect(ctx.screenSession.get(handle.id)?.lastTeachMarks).toEqual(TEACH_MARKS)
    expect(provider.annotations).toHaveLength(2)
    expect(provider.annotations[1]?.marks).toEqual([])
    expect(clock.pendingTimers).toBe(0)
  })

  it('honors custom teachMarkLifetimeMs config, supports mark refresh, and clears marks on clearTeachingMarks / exit', async () => {
    const { ctx, clock, provider } = await mount({ teachMarkLifetimeMs: 8_000 })
    const spec = ctx.screenSession.resolve({})
    const handle = await ctx.screenSession.open(spec, HUMAN_ACTOR)

    ctx.screenSession.startTeaching(handle.id, [TEACH_MARKS[0]!])
    await clock.advance(6_000)
    expect(ctx.screenSession.get(handle.id)?.state.kind).toBe('teaching')

    // Refresh extends lifetime by a fresh 8_000 ms window.
    ctx.screenSession.refreshTeachingMarks(handle.id, TEACH_MARKS)
    await clock.advance(6_000)
    expect(ctx.screenSession.get(handle.id)?.state).toEqual({ kind: 'teaching', marks: TEACH_MARKS })

    // Explicit "Got it" clear cancels the timer and returns to `ready`.
    ctx.screenSession.clearTeachingMarks(handle.id)
    expect(ctx.screenSession.get(handle.id)?.state).toEqual({ kind: 'ready' })
    expect(clock.pendingTimers).toBe(0)
    expect(provider.annotations.at(-1)?.marks).toEqual([])

    // Refreshing with empty marks also clears cleanly.
    ctx.screenSession.startTeaching(handle.id, TEACH_MARKS)
    ctx.screenSession.refreshTeachingMarks(handle.id, [])
    expect(ctx.screenSession.get(handle.id)?.state).toEqual({ kind: 'ready' })
    expect(clock.pendingTimers).toBe(0)

    // Invalid marks fail loudly.
    expect(() => {
      ctx.screenSession.startTeaching(handle.id, [{ n: 0, x: 1, y: 2, w: 10, h: 10, label: 'Bad' }])
    }).toThrow(
      expect.objectContaining({ code: 'SCREEN_SESSION_INPUT_INVALID' }),
    )
    expect(() => {
      ctx.screenSession.startTeaching(handle.id, [{ n: 1, x: Number.NaN, y: 2, w: 10, h: 10, label: 'Bad' }])
    }).toThrow(
      expect.objectContaining({ code: 'SCREEN_SESSION_INPUT_INVALID' }),
    )
    expect(() => {
      ctx.screenSession.startTeaching(handle.id, [{ n: 1, x: 1, y: 2, w: 10, h: 10, label: '   ' }])
    }).toThrow(
      expect.objectContaining({ code: 'SCREEN_SESSION_INPUT_INVALID' }),
    )
  })

  it('transitions cleanly on "Do it, and …" reusing teach marks and synchronizes root-bus cua/activity events', async () => {
    const { ctx, clock, provider } = await mount()
    const spec = ctx.screenSession.resolve({})
    const handle = await ctx.screenSession.open(spec, HUMAN_ACTOR)

    // Root-bus `cua/activity` with method `annotate` enters `teaching` and arms the 20 s timer.
    const rootEmitter = ctx.root as Context & { emit(name: string, payload: unknown): void }
    rootEmitter.emit('cua/activity', {
      sessionId: spec.session,
      method: 'annotate',
      marks: [
        { n: 1, x: 64, y: 284, w: 292, h: 48, label: 'Export To' },
        { n: 2, x: 364, y: 284, w: 252, h: 48, label: 'PDF…' },
      ],
      at: clock.now().getTime(),
    })
    expect(ctx.screenSession.get(handle.id)?.state).toEqual({ kind: 'teaching', marks: TEACH_MARKS })
    expect(clock.pendingTimers).toBe(1)

    // "Do it, and email it to Yuki" transitions from `teaching` to `working`, clears active overlay marks, and hands back marks.
    const transition = ctx.screenSession.continueFromTeaching(handle.id, {
      followUp: 'Do it, and email it to Yuki',
    })
    expect(transition).toEqual({
      reusedMarks: TEACH_MARKS,
      followUp: 'Do it, and email it to Yuki',
      state: { kind: 'working', step: { label: 'Do it, and email it to Yuki' } },
    })
    expect(ctx.screenSession.get(handle.id)?.state).toEqual(transition.state)
    expect(clock.pendingTimers).toBe(0)
    expect(provider.annotations.at(-1)?.marks).toEqual([])

    // Re-enter teaching, then an acting `cua/activity` clears stale teach marks automatically.
    ctx.screenSession.startTeaching(handle.id, TEACH_MARKS)
    expect(ctx.screenSession.get(handle.id)?.state.kind).toBe('teaching')
    rootEmitter.emit('cua/activity', {
      sessionId: spec.session,
      method: 'click',
      x: 210,
      y: 308,
      at: clock.now().getTime(),
    })
    expect(ctx.screenSession.get(handle.id)?.state.kind).toBe('working')
    expect(clock.pendingTimers).toBe(0)

    // After marks expire naturally back to `ready`, `"Do it, and …"` can still reuse `lastTeachMarks`.
    ctx.screenSession.startTeaching(handle.id, TEACH_MARKS)
    await clock.advance(20_000)
    expect(ctx.screenSession.get(handle.id)?.state.kind).toBe('ready')
    const afterExpiry = ctx.screenSession.continueFromTeaching(handle.id, { followUp: 'Do it now' })
    expect(afterExpiry.reusedMarks).toEqual(TEACH_MARKS)
    expect(ctx.screenSession.get(handle.id)?.state.kind).toBe('working')

    // Rejects invalid states and blank follow-ups.
    expect(() => ctx.screenSession.continueFromTeaching(handle.id)).toThrow(
      expect.objectContaining({ code: 'SCREEN_SESSION_INVALID_STATE' }),
    )
    ctx.screenSession.startTeaching(handle.id, TEACH_MARKS)
    expect(() => ctx.screenSession.continueFromTeaching(handle.id, { followUp: '   ' })).toThrow(
      expect.objectContaining({ code: 'SCREEN_SESSION_INPUT_INVALID' }),
    )
  })
})
