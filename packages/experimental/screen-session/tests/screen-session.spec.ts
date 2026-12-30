/**
 * Fake-clock unit tests for `ctx.screenSession` (`@moonweaveai/orsus-experimental-screen-session`):
 * config validation, explicit `resolve()`, work Session binding, every state transition,
 * pointer travel threshold, keyboard pause, auto-resume timing, timer reset on continued input,
 * pinning, double-Escape chord timing, Esc never deciding review, stop during review,
 * stop during unverified tier-3 drag ("nothing is retried"), hide/show orb, close while working,
 * plugin disposal, and FakeDisplayProvider.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { createFakeClock, type FakeClock } from '@moonweaveai/orsus-agent-loop-testkit'
import { ResidentId } from '@moonweaveai/orsus-experimental-resident/types'
import LlmRuntime, { LlmAdapter, type GenerateOptions, type LlmModelInfo, type LlmResolvedModelInfo, type StreamChunk } from '@moonweaveai/orsus-llm'
import SessionStore, { SessionId, SessionSeq, type SessionEvent } from '@moonweaveai/orsus-session'
import { ApprovalRequestId } from '@moonweaveai/orsus-user-approval/types'
import {
  Config,
  createScreenSessionPlugin,
  DEFAULT_FAKE_DISPLAY,
  DisplayId,
  FAKE_DISPLAY_FRAME_PNG_BASE64,
  FakeDisplayProvider,
  ScreenSessionError,
  ScreenSessionId,
  validateConfigAtLoad,
  type ConfigInput,
  type DisplayInfo,
  type ScreenSessionActor,
  type ScreenStateEvent,
} from '../src/index.ts'

const HUMAN_ACTOR: ScreenSessionActor = { kind: 'human', id: 'human-1' }

const SECOND_DISPLAY: DisplayInfo = {
  id: DisplayId('display-2'),
  name: 'External 4K Display',
  bounds: { x: 1440, y: 0, width: 2560, height: 1440 },
  scaleFactor: 2,
  primary: false,
}

class StubModalityAdapter extends LlmAdapter {
  constructor(private readonly modalitiesByModel: Record<string, readonly ('text' | 'image')[]>) {
    super()
  }

  override listModels(provider: string): Promise<readonly LlmModelInfo[]> {
    return Promise.resolve(Object.entries(this.modalitiesByModel).map(([id, inputModalities]) => ({
      provider,
      id,
      name: id,
      inputModalities: [...inputModalities],
    })))
  }

  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    const modalities = this.modalitiesByModel[model]
    return Promise.resolve({
      provider,
      id: model,
      name: model,
      ...(modalities === undefined ? {} : { inputModalities: [...modalities] }),
    })
  }

  override async *stream(_options: GenerateOptions): AsyncIterable<StreamChunk> {
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

function sessionEvents(ctx: Context, sessionId: SessionId): SessionEvent[] {
  const session = ctx.sessions.get(sessionId)
  if (session === undefined) return []
  const events: SessionEvent[] = []
  for (let seq = 0; seq < session.seq; seq += 1) {
    const event = session.eventAt(SessionSeq(seq))
    if (event !== undefined) events.push(event)
  }
  return events
}

describe('screen-session configuration', () => {
  it('applies documented defaults for speed profiles, takeover, and stop chord', () => {
    const parsed = Config({})
    expect(parsed).toEqual({
      defaultSpeed: 'balanced',
      speedProfiles: {
        deliberate: { interStepDelayMs: 600, verifyCadence: 'every-step' },
        balanced: { interStepDelayMs: 250, verifyCadence: 'commit-and-every-third' },
        fast: { interStepDelayMs: 0, verifyCadence: 'change-or-commit' },
      },
      takeover: { thresholdPx: 40, resumeAfterMs: 2500, afterReviewGraceMs: 1500, travelResetMs: 500 },
      stopChordMs: 1000,
      teachMarkLifetimeMs: 20_000,
      preferences: { scopeId: 'default', maxFacts: 32, includeProfileSummary: true },
      defaultAgent: 'default',
      computerUseProvider: 'computer-use-host-screen',
    })
    expect(() => { validateConfigAtLoad(parsed) }).not.toThrow()
  })

  it('rejects unknown config keys, blank identifiers, and out-of-range timings at load', () => {
    const base = Config({})
    const withOverride = (patch: Record<string, unknown>): Config => Object.assign({}, base, patch)
    expect(() => { validateConfigAtLoad(withOverride({ extra: 1 })) }).toThrow(/unknown config key "extra"/)
    expect(() => {
      validateConfigAtLoad(withOverride({
        takeover: { ...base.takeover, extra: 2 },
      }))
    }).toThrow(/unknown config key "takeover\.extra"/)
    expect(() => {
      validateConfigAtLoad(withOverride({
        speedProfiles: { ...base.speedProfiles, turbo: { interStepDelayMs: 0, verifyCadence: 'every-step' } },
      }))
    }).toThrow(/unknown speed profile "turbo"/)
    expect(() => {
      validateConfigAtLoad(withOverride({ defaultAgent: '   ' }))
    }).toThrow(/defaultAgent/)
    expect(() => {
      validateConfigAtLoad(withOverride({ computerUseProvider: ' ' }))
    }).toThrow(/computerUseProvider/)
    expect(() => {
      validateConfigAtLoad(withOverride({
        takeover: { thresholdPx: Number.NaN, resumeAfterMs: 2500 },
      }))
    }).toThrow(/thresholdPx/)
    expect(() => Config({ takeover: { thresholdPx: 0 } })).toThrow()
    expect(() => Config({ stopChordMs: 0 })).toThrow()
  })
})

describe('ctx.screenSession service', () => {
  let ctx: Context
  let clock: FakeClock
  let displayProvider: FakeDisplayProvider
  let stateEvents: ScreenStateEvent[]

  async function mountContext(
    configInput: ConfigInput = {},
    options?: {
      readonly registerDisplay?: boolean
      readonly checkModelImageInput?: (provider: string, model: string) => boolean | undefined
    },
  ): Promise<void> {
    ctx = new Context()
    clock = createFakeClock(new Date('2026-12-15T12:00:00Z'))
    stateEvents = []
    await ctx.plugin(SessionStore)
    await ctx.plugin(createScreenSessionPlugin({
      clock,
      ...(options?.checkModelImageInput === undefined ? {} : { checkModelImageInput: options.checkModelImageInput }),
    }), Config(configInput))
    ctx.on('screen/state', (event) => {
      stateEvents.push(event)
    })
    displayProvider = new FakeDisplayProvider({
      displays: [DEFAULT_FAKE_DISPLAY, SECOND_DISPLAY],
      clock,
    })
    if (options?.registerDisplay !== false) {
      ctx.screenSession.registerDisplayProvider(displayProvider)
    }
  }

  beforeEach(async () => {
    await mountContext()
  })

  afterEach(async () => {
    await ctx.fiber.dispose()
  })

  it('resolves explicit defaults from validated config and fails loud on missing/invalid inputs', async () => {
    const spec = ctx.screenSession.resolve({})
    expect(Object.isFrozen(spec)).toBe(true)
    expect(spec.sessionBinding).toBe('new')
    expect(spec.agent).toBe(ResidentId('default'))
    expect(spec.display).toEqual(DEFAULT_FAKE_DISPLAY)
    expect(spec.speed).toEqual({
      preset: 'balanced',
      interStepDelayMs: 250,
      verifyCadence: 'commit-and-every-third',
    })
    expect(spec.takeover).toEqual({ thresholdPx: 40, resumeAfterMs: 2500 })
    expect(spec.stopChordMs).toBe(1000)
    expect(spec.executionTarget).toBe('host')
    expect(spec.computerUseProvider).toBe('computer-use-host-screen')

    // Explicit overrides pick the requested display, speed profile, and existing Session.
    const existing = ctx.sessions.create(SessionId('conv-existing'))
    const explicit = ctx.screenSession.resolve({
      session: existing.id,
      agent: ResidentId('yuki'),
      display: SECOND_DISPLAY.id,
      speed: 'deliberate',
      modelRoute: { provider: 'orsus-official', model: 'orsus-v4-flash', inputModalities: ['text', 'image'] },
    })
    expect(explicit.session).toBe(existing.id)
    expect(explicit.sessionBinding).toBe('existing')
    expect(explicit.agent).toBe(ResidentId('yuki'))
    expect(explicit.display).toEqual(SECOND_DISPLAY)
    expect(explicit.speed).toEqual({
      preset: 'deliberate',
      interStepDelayMs: 600,
      verifyCadence: 'every-step',
    })
    expect(explicit.modelRoute).toEqual({
      provider: 'orsus-official',
      model: 'orsus-v4-flash',
      imageInputVerified: true,
    })

    // Unknown existing Session fails loud.
    expect(() => ctx.screenSession.resolve({ session: SessionId('missing-session') })).toThrow(ScreenSessionError)
    expect(() => ctx.screenSession.resolve({ session: SessionId('missing-session') })).toThrow(
      expect.objectContaining({ code: 'SCREEN_SESSION_NOT_FOUND' }),
    )

    // Unknown display fails loud.
    expect(() => ctx.screenSession.resolve({ display: DisplayId('display-99') })).toThrow(
      expect.objectContaining({ code: 'SCREEN_DISPLAY_NOT_FOUND', displayId: DisplayId('display-99') }),
    )

    // Text-only model route fails loud naming the setting to change.
    expect(() => ctx.screenSession.resolve({
      modelRoute: { provider: 'acme', model: 'text-only-1', inputModalities: ['text'] },
    })).toThrow(expect.objectContaining({
      code: 'SCREEN_MODEL_NO_IMAGE_INPUT',
      provider: 'acme',
      model: 'text-only-1',
      settingToChange: 'Settings › Models',
    }))

    // Missing display provider fails loud.
    await ctx.fiber.dispose()
    await mountContext({}, { registerDisplay: false })
    expect(() => ctx.screenSession.resolve({})).toThrow(
      expect.objectContaining({ code: 'SCREEN_DISPLAY_UNAVAILABLE' }),
    )
  })

  it('prepares the active display only on demand and rejects cancelled or replaced displays', async () => {
    const controller = new AbortController()
    let attempts = 0
    Object.assign(displayProvider, {
      prepareDisplays: async (signal?: AbortSignal) => {
        attempts++
        if (signal) controller.abort()
        if (attempts === 3) ctx.screenSession.registerDisplayProvider(new FakeDisplayProvider({ clock }))
      },
    })
    expect(ctx.screenSession.resolve({}).display).toEqual(DEFAULT_FAKE_DISPLAY)
    expect(attempts).toBe(0)
    await expect(ctx.screenSession.resolveWithModelCheck({}, controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
    await expect(ctx.screenSession.resolveWithModelCheck({}, controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
    expect(attempts).toBe(1)
    expect((await ctx.screenSession.resolveWithModelCheck({})).display).toEqual(DEFAULT_FAKE_DISPLAY)
    await expect(ctx.screenSession.resolveWithModelCheck({})).rejects.toMatchObject({ code: 'SCREEN_DISPLAY_UNAVAILABLE' })
  })

  it('checks model route image input via ctx.llm in resolveWithModelCheck() and open()', async () => {
    await ctx.fiber.dispose()
    ctx = new Context()
    clock = createFakeClock(new Date('2026-12-15T12:00:00Z'))
    await ctx.plugin(SessionStore)
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(createScreenSessionPlugin({ clock }), Config({}))
    ctx.llm.registerAdapter(['stub-provider'], new StubModalityAdapter({
      'vision-model': ['text', 'image'],
      'text-model': ['text'],
    }))
    ctx.screenSession.registerDisplayProvider(new FakeDisplayProvider({ clock }))

    await expect(ctx.screenSession.resolveWithModelCheck({
      modelRoute: { provider: 'stub-provider', model: 'text-model' },
    })).rejects.toMatchObject({
      code: 'SCREEN_MODEL_NO_IMAGE_INPUT',
      settingToChange: 'Settings › Models',
    })

    const visionSpec = await ctx.screenSession.resolveWithModelCheck({
      modelRoute: { provider: 'stub-provider', model: 'vision-model' },
    })
    expect(visionSpec.modelRoute).toEqual({
      provider: 'stub-provider',
      model: 'vision-model',
      imageInputVerified: true,
    })

    // Sync resolve without pre-checked modalities still fails loud in open() when ctx.llm reports no image input.
    const uncheckedTextSpec = ctx.screenSession.resolve({
      modelRoute: { provider: 'stub-provider', model: 'text-model' },
    })
    await expect(ctx.screenSession.open(uncheckedTextSpec, HUMAN_ACTOR)).rejects.toMatchObject({
      code: 'SCREEN_MODEL_NO_IMAGE_INPUT',
    })
  })

  it('keeps an existing work Session available for retry when screen/opened cannot be recorded', async () => {
    const session = ctx.sessions.create(SessionId('retry-opening'))
    const spec = ctx.screenSession.resolve({ session: session.id })
    const error = new Error('cannot record screen/opened')
    const append = vi.spyOn(session, 'append').mockImplementationOnce(() => { throw error })
    try {
      await expect(ctx.screenSession.open(spec, HUMAN_ACTOR)).rejects.toBe(error)
      expect(ctx.screenSession.list()).toEqual([])
      expect(ctx.screenSession.findBySession(session.id)).toBeUndefined()
    } finally {
      append.mockRestore()
    }
    const handle = await ctx.screenSession.open(spec, HUMAN_ACTOR)
    expect(handle.snapshot()?.state.kind).toBe('ready')
  })

  it('refuses and stops screen sessions while a person has switched them off, and takes their speed as the default', async () => {
    const service = ctx.screenSession
    await service.configure({ speed: 'fast' })
    const spec = service.resolve({})
    expect(spec.speed).toEqual(service.resolve({ speed: 'fast' }).speed)
    const handle = await service.open(spec, HUMAN_ACTOR)
    await service.configure({ enabled: false })
    expect(handle.signal.aborted).toBe(true)
    await expect(service.open(service.resolve({}), HUMAN_ACTOR)).rejects.toMatchObject({ code: 'SCREEN_SESSION_DISABLED' })
    await service.configure({ enabled: true })
    await expect(service.open(service.resolve({}), HUMAN_ACTOR)).resolves.toBeDefined()
  })

  it('binds to a newly created or existing work Session, logs screen/opened & screen/closed, and emits screen/state', async () => {
    const newSpec = ctx.screenSession.resolve({ speed: 'fast' })
    expect(ctx.sessions.get(newSpec.session)).toBeUndefined()

    const handle = await ctx.screenSession.open(newSpec, HUMAN_ACTOR)
    expect(ctx.sessions.get(newSpec.session)).toBeDefined()
    expect(handle.signal.aborted).toBe(false)
    expect(handle.snapshot()?.state).toEqual({ kind: 'ready' })
    expect(ctx.screenSession.list()).toHaveLength(1)

    // Opening a second screen session on the same work Session fails loud.
    await expect(ctx.screenSession.open(newSpec, HUMAN_ACTOR)).rejects.toMatchObject({
      code: 'SCREEN_SESSION_ALREADY_OPEN',
    })

    // Teaching -> working -> updateStep -> finish('done').
    const marks = [{ n: 1, x: 120, y: 40, w: 80, h: 24, label: 'File › Export', kind: 'teach' as const }]
    ctx.screenSession.startTeaching(handle.id, marks)
    expect(ctx.screenSession.get(handle.id)?.state).toEqual({ kind: 'teaching', marks })

    ctx.screenSession.startWorking(handle.id, { label: 'Opening Export menu', stepIndex: 1 })
    expect(ctx.screenSession.get(handle.id)?.state).toEqual({
      kind: 'working',
      step: { label: 'Opening Export menu', stepIndex: 1 },
    })

    ctx.screenSession.updateStep(handle.id, { label: 'Selecting PDF', detail: 'Keynote', stepIndex: 2 })
    expect(ctx.screenSession.get(handle.id)?.state).toEqual({
      kind: 'working',
      step: { label: 'Selecting PDF', detail: 'Keynote', stepIndex: 2 },
    })

    ctx.screenSession.finish(handle.id, 'done', 'Exported slides.pdf')
    expect(ctx.screenSession.get(handle.id)?.state).toEqual({
      kind: 'finished',
      outcome: 'done',
      summary: 'Exported slides.pdf',
    })

    await handle.close()
    // Closing twice is idempotent and never logs duplicate screen/closed.
    await handle.close()
    expect(ctx.screenSession.get(handle.id)).toBeUndefined()

    const events = sessionEvents(ctx, newSpec.session)
    expect(events.map(event => event.type)).toEqual(['screen/opened', 'screen/closed'])
    expect(events[0]?.type === 'screen/opened' ? events[0].data : undefined).toEqual({
      screenSessionId: handle.id,
      spec: newSpec,
      actor: HUMAN_ACTOR,
    })
    expect(events[1]?.type === 'screen/closed' ? events[1].data : undefined).toEqual({
      screenSessionId: handle.id,
      outcome: 'done',
      summary: 'Exported slides.pdf',
    })
    expect(stateEvents.map(event => event.state.kind)).toEqual([
      'ready',
      'teaching',
      'working',
      'working',
      'finished',
    ])
  })

  it('pauses only when pointer travel crosses thresholdPx and auto-resumes after resumeAfterMs stillness', async () => {
    const spec = ctx.screenSession.resolve({})
    const handle = await ctx.screenSession.open(spec, HUMAN_ACTOR)
    ctx.screenSession.startWorking(handle.id, { label: 'Clicking Save' })

    // Sub-threshold movement (< 40px) keeps working.
    ctx.screenSession.personInput(handle.id, { kind: 'pointer-move', dx: 20, dy: 0 })
    ctx.screenSession.personInput(handle.id, { kind: 'pointer-move', dx: 0, dy: 19 })
    expect(ctx.screenSession.get(handle.id)?.state.kind).toBe('working')
    expect(clock.pendingTimers).toBe(0)

    // Crossing >= 40px pauses immediately and arms the 2500ms stillness timer.
    ctx.screenSession.personInput(handle.id, { kind: 'pointer-move', dx: 1, dy: 0 })
    const paused = ctx.screenSession.get(handle.id)
    expect(paused?.state).toEqual({
      kind: 'paused',
      by: 'mouse',
      pinned: false,
      since: clock.now().getTime(),
    })
    expect(clock.pendingTimers).toBe(1)

    let resumed = false
    const waitPromise = ctx.screenSession.waitUntilNotPaused(handle.id).then(() => {
      resumed = true
    })

    // 2499ms elapsed: still paused.
    await clock.advance(2499)
    expect(resumed).toBe(false)
    expect(ctx.screenSession.get(handle.id)?.state.kind).toBe('paused')

    // 1ms more (total 2500ms stillness): auto-resumes to working with prior step caption.
    await clock.advance(1)
    await waitPromise
    expect(resumed).toBe(true)
    const afterResume = ctx.screenSession.get(handle.id)
    expect(afterResume?.state).toEqual({ kind: 'working', step: { label: 'Clicking Save' } })
    expect(afterResume?.takeoverCount).toBe(1)
    expect(afterResume?.totalTakeoverMs).toBe(2500)
    expect(clock.pendingTimers).toBe(0)
  })

  it('resets stillness timer on continued person input and pauses immediately on keyboard input', async () => {
    const spec = ctx.screenSession.resolve({})
    const handle = await ctx.screenSession.open(spec, HUMAN_ACTOR)
    ctx.screenSession.startWorking(handle.id)

    // Any key press pauses immediately regardless of pointer threshold.
    ctx.screenSession.personInput(handle.id, { kind: 'key', key: 'a', pressed: true })
    expect(ctx.screenSession.get(handle.id)?.state).toEqual({
      kind: 'paused',
      by: 'keyboard',
      pinned: false,
      since: clock.now().getTime(),
    })

    // Advance 2000ms, then more person input resets the 2500ms stillness window.
    await clock.advance(2000)
    ctx.screenSession.personInput(handle.id, { kind: 'pointer-move', dx: 5, dy: 0 })
    await clock.advance(2000)
    expect(ctx.screenSession.get(handle.id)?.state.kind).toBe('paused')

    // Another key press pushes resume out another 2500ms.
    ctx.screenSession.personInput(handle.id, { kind: 'key', key: 'b', pressed: true })
    await clock.advance(2499)
    expect(ctx.screenSession.get(handle.id)?.state.kind).toBe('paused')

    await clock.advance(1)
    expect(ctx.screenSession.get(handle.id)?.state.kind).toBe('working')
    expect(ctx.screenSession.get(handle.id)?.totalTakeoverMs).toBe(6500)
  })

  it('holds pause indefinitely when pinned and resumes immediately when unpinned', async () => {
    const spec = ctx.screenSession.resolve({})
    const handle = await ctx.screenSession.open(spec, HUMAN_ACTOR)
    ctx.screenSession.startWorking(handle.id, { label: 'Drafting reply' })

    ctx.screenSession.personInput(handle.id, { kind: 'pointer-button', button: 'left', pressed: true })
    expect(ctx.screenSession.get(handle.id)?.state).toMatchObject({ kind: 'paused', by: 'mouse', pinned: false })

    // Pin cancels auto-resume timer and keeps paused forever.
    ctx.screenSession.pin(handle.id, true)
    expect(ctx.screenSession.get(handle.id)?.state).toMatchObject({ kind: 'paused', by: 'mouse', pinned: true })
    expect(clock.pendingTimers).toBe(0)

    await clock.advance(60_000)
    expect(ctx.screenSession.get(handle.id)?.state).toMatchObject({ kind: 'paused', pinned: true })

    // Unpin resumes immediately to working.
    ctx.screenSession.pin(handle.id, false)
    expect(ctx.screenSession.get(handle.id)?.state).toEqual({
      kind: 'working',
      step: { label: 'Drafting reply' },
    })

    // Pinning directly from working enters a manual pinned pause.
    ctx.screenSession.pin(handle.id, true)
    expect(ctx.screenSession.get(handle.id)?.state).toMatchObject({
      kind: 'paused',
      by: 'manual',
      pinned: true,
    })
    ctx.screenSession.pin(handle.id, false)
    expect(ctx.screenSession.get(handle.id)?.state.kind).toBe('working')
  })

  it('handles double-Esc chord timing: single-Esc hint, 2nd Esc stop within stopChordMs, and expired window reset', async () => {
    const spec = ctx.screenSession.resolve({})
    const handle = await ctx.screenSession.open(spec, HUMAN_ACTOR)
    ctx.screenSession.startWorking(handle.id, { label: 'Navigating toolbar' })

    // 1st Esc emits hint within 1000ms window without stopping.
    const first = await ctx.screenSession.escPress(handle.id)
    expect(first).toEqual({ kind: 'hint', expiresAt: clock.now().getTime() + 1000 })
    expect(ctx.screenSession.get(handle.id)?.state.kind).toBe('working')
    expect(ctx.screenSession.get(handle.id)?.stopHint).toBe(true)
    expect(handle.signal.aborted).toBe(false)

    // Letting the 1000ms window expire clears the hint and resets the chord.
    await clock.advance(1000)
    expect(ctx.screenSession.get(handle.id)?.stopHint).toBe(false)
    expect(ctx.screenSession.get(handle.id)?.state.kind).toBe('working')

    // Next Esc starts a fresh 1st-Esc hint instead of stopping.
    const secondWindowFirst = await ctx.screenSession.escPress(handle.id)
    expect(secondWindowFirst).toEqual({ kind: 'hint', expiresAt: clock.now().getTime() + 1000 })
    expect(ctx.screenSession.get(handle.id)?.state.kind).toBe('working')

    // 2nd Esc inside stopChordMs (at +999ms) stops cleanly.
    await clock.advance(999)
    const stopped = await ctx.screenSession.escPress(handle.id, HUMAN_ACTOR)
    expect(stopped).toEqual({ kind: 'stopped' })
    expect(handle.signal.aborted).toBe(true)
    expect(ctx.screenSession.get(handle.id)?.state).toEqual({
      kind: 'finished',
      outcome: 'stopped',
    })
    expect(clock.pendingTimers).toBe(0)

    const closedEvent = sessionEvents(ctx, spec.session).find(event => event.type === 'screen/closed')
    expect(closedEvent?.type === 'screen/closed' ? closedEvent.data : undefined).toEqual({
      screenSessionId: handle.id,
      outcome: 'stopped',
      stopReason: { kind: 'esc-chord' },
      actor: HUMAN_ACTOR,
    })
  })

  it('routes review approvals, never lets Esc decide review, and supports stop during review', async () => {
    const spec = ctx.screenSession.resolve({})
    const handle = await ctx.screenSession.open(spec, HUMAN_ACTOR)
    ctx.screenSession.startWorking(handle.id, { label: 'Sending email' })

    const approvalId = ApprovalRequestId('appr-send-1')
    ctx.screenSession.enterReview(handle.id, approvalId)
    expect(ctx.screenSession.get(handle.id)?.state).toEqual({ kind: 'review', approval: approvalId })

    // Esc during review NEVER decides approval or stops.
    expect(await ctx.screenSession.escPress(handle.id)).toEqual({ kind: 'ignored', reason: 'review' })
    expect(await ctx.screenSession.escPress(handle.id)).toEqual({ kind: 'ignored', reason: 'review' })
    expect(ctx.screenSession.get(handle.id)?.state).toEqual({ kind: 'review', approval: approvalId })
    expect(handle.signal.aborted).toBe(false)

    // Mismatched approval id fails loud.
    expect(() => {
      ctx.screenSession.resolveReview(handle.id, ApprovalRequestId('wrong-id'), 'allowed-once')
    }).toThrow(
      expect.objectContaining({ code: 'SCREEN_REVIEW_MISMATCH' }),
    )

    // Resolving the shared approval resumes working with the preserved step caption.
    ctx.screenSession.resolveReview(handle.id, approvalId, 'allowed-once')
    expect(ctx.screenSession.get(handle.id)?.state).toEqual({
      kind: 'working',
      step: { label: 'Sending email' },
    })

    // "I'll do it" (cancelled with handControlToPerson) enters pinned manual pause.
    const approvalId2 = ApprovalRequestId('appr-send-2')
    ctx.screenSession.enterReview(handle.id, approvalId2)
    ctx.screenSession.resolveReview(handle.id, approvalId2, 'cancelled', { handControlToPerson: true })
    expect(ctx.screenSession.get(handle.id)?.state).toMatchObject({
      kind: 'paused',
      by: 'manual',
      pinned: true,
    })
    ctx.screenSession.pin(handle.id, false)

    // Explicit stop during review aborts and transitions to finished/stopped.
    const approvalId3 = ApprovalRequestId('appr-send-3')
    ctx.screenSession.enterReview(handle.id, approvalId3)
    await ctx.screenSession.stop(handle.id, HUMAN_ACTOR, { kind: 'bar-button' })
    expect(handle.signal.aborted).toBe(true)
    expect(ctx.screenSession.get(handle.id)?.state).toEqual({
      kind: 'finished',
      outcome: 'stopped',
    })
  })

  it('records "nothing is retried" notice when stopped during an unverified tier-3 drag', async () => {
    const spec = ctx.screenSession.resolve({})
    const handle = await ctx.screenSession.open(spec, HUMAN_ACTOR)
    ctx.screenSession.startWorking(handle.id, { label: 'Dragging slide thumbnail' })

    ctx.screenSession.markInputDispatched(handle.id, {
      action: 'drag',
      tier: 3,
      label: 'Drag slide 2 to slot 1',
    })
    expect(ctx.screenSession.get(handle.id)?.inFlightInput).toMatchObject({
      action: 'drag',
      tier: 3,
      label: 'Drag slide 2 to slot 1',
    })

    await ctx.screenSession.stop(handle.id, HUMAN_ACTOR, { kind: 'esc-chord' })
    const finalState = ctx.screenSession.get(handle.id)?.state
    expect(finalState?.kind).toBe('finished')
    if (finalState?.kind !== 'finished') throw new Error('expected finished state')
    expect(finalState.outcome).toBe('stopped')
    expect(finalState.unverifiedInputNotice).toContain('drag')
    expect(finalState.unverifiedInputNotice).toContain('tier 3')
    expect(finalState.unverifiedInputNotice).toContain('nothing is retried')

    const closed = sessionEvents(ctx, spec.session).find(event => event.type === 'screen/closed')
    expect(closed?.type === 'screen/closed' ? closed.data.unverifiedInputNotice : undefined).toBe(
      finalState.unverifiedInputNotice,
    )

    // Once verified before stop, no unverified notice is attached.
    const spec2 = ctx.screenSession.resolve({})
    const handle2 = await ctx.screenSession.open(spec2, HUMAN_ACTOR)
    ctx.screenSession.startWorking(handle2.id)
    ctx.screenSession.markInputDispatched(handle2.id, { action: 'click', tier: 1 })
    ctx.screenSession.markInputVerified(handle2.id)
    await ctx.screenSession.stop(handle2.id, HUMAN_ACTOR, { kind: 'bar-button' })
    expect(ctx.screenSession.get(handle2.id)?.state).toEqual({ kind: 'finished', outcome: 'stopped' })
  })

  it('preserves state and timers when hiding/showing the orb', async () => {
    const spec = ctx.screenSession.resolve({})
    const handle = await ctx.screenSession.open(spec, HUMAN_ACTOR)
    ctx.screenSession.startWorking(handle.id, { label: 'Exporting deck' })

    ctx.screenSession.personInput(handle.id, { kind: 'key', key: 'x', pressed: true })
    expect(ctx.screenSession.get(handle.id)?.state.kind).toBe('paused')
    expect(ctx.screenSession.get(handle.id)?.hidden).toBe(false)

    ctx.screenSession.setHidden(handle.id, true)
    expect(ctx.screenSession.get(handle.id)?.hidden).toBe(true)
    expect(ctx.screenSession.get(handle.id)?.state.kind).toBe('paused')
    expect(stateEvents.at(-1)).toMatchObject({ id: handle.id, hidden: true, state: { kind: 'paused' } })

    // Timer continues undisturbed while collapsed to the orb.
    await clock.advance(2500)
    expect(ctx.screenSession.get(handle.id)?.hidden).toBe(true)
    expect(ctx.screenSession.get(handle.id)?.state).toEqual({
      kind: 'working',
      step: { label: 'Exporting deck' },
    })

    ctx.screenSession.setHidden(handle.id, false)
    expect(ctx.screenSession.get(handle.id)?.hidden).toBe(false)
    expect(ctx.screenSession.get(handle.id)?.state.kind).toBe('working')
  })

  it('cleans up timers and logs screen/closed on close while working and on plugin disposal', async () => {
    const spec = ctx.screenSession.resolve({})
    const handle = await ctx.screenSession.open(spec, HUMAN_ACTOR)
    ctx.screenSession.startWorking(handle.id)
    await ctx.screenSession.escPress(handle.id)
    expect(clock.pendingTimers).toBe(1)

    await ctx.screenSession.close(handle.id)
    expect(handle.signal.aborted).toBe(true)
    expect(clock.pendingTimers).toBe(0)
    expect(ctx.screenSession.get(handle.id)).toBeUndefined()
    expect(sessionEvents(ctx, spec.session).map(event => event.type)).toEqual(['screen/opened', 'screen/closed'])

    // Open another session paused with a pending waiter, then dispose the entire context.
    const spec2 = ctx.screenSession.resolve({})
    const handle2 = await ctx.screenSession.open(spec2, HUMAN_ACTOR)
    ctx.screenSession.startWorking(handle2.id)
    ctx.screenSession.personInput(handle2.id, { kind: 'key', key: 'k', pressed: true })
    expect(clock.pendingTimers).toBe(1)

    const waitRejection = ctx.screenSession.waitUntilNotPaused(handle2.id)
    const service = ctx.screenSession
    await ctx.fiber.dispose()

    await expect(waitRejection).rejects.toMatchObject({ code: 'SCREEN_SESSION_CLOSED' })
    expect(handle2.signal.aborted).toBe(true)
    expect(clock.pendingTimers).toBe(0)
    expect(() => service.resolve({})).toThrow(expect.objectContaining({ code: 'SCREEN_SESSION_CLOSED' }))
  })

  it('rejects waitUntilNotPaused when caller signal aborts and contains throwing screen/state listeners', async () => {
    ctx.on('screen/state', () => {
      throw new Error('listener boom')
    })
    const spec = ctx.screenSession.resolve({})
    const handle = await ctx.screenSession.open(spec, HUMAN_ACTOR)
    ctx.screenSession.startWorking(handle.id)
    ctx.screenSession.personInput(handle.id, { kind: 'key', key: 'z', pressed: true })

    const abortController = new AbortController()
    const waitPromise = ctx.screenSession.waitUntilNotPaused(handle.id, abortController.signal)
    abortController.abort(new Error('caller cancelled'))
    await expect(waitPromise).rejects.toThrow('caller cancelled')
    expect(ctx.screenSession.get(handle.id)?.state.kind).toBe('paused')
  })

  it('supports custom config overrides via Cordis Config', async () => {
    await ctx.fiber.dispose()
    await mountContext({
      defaultSpeed: 'fast',
      takeover: { thresholdPx: 100, resumeAfterMs: 500 },
      stopChordMs: 400,
      defaultAgent: 'aria',
      computerUseProvider: 'custom-host-driver',
    })

    const spec = ctx.screenSession.resolve({})
    expect(spec.agent).toBe(ResidentId('aria'))
    expect(spec.computerUseProvider).toBe('custom-host-driver')
    expect(spec.speed).toEqual({ preset: 'fast', interStepDelayMs: 0, verifyCadence: 'change-or-commit' })
    expect(spec.takeover).toEqual({ thresholdPx: 100, resumeAfterMs: 500 })
    expect(spec.stopChordMs).toBe(400)

    const handle = await ctx.screenSession.open(spec, HUMAN_ACTOR)
    ctx.screenSession.startWorking(handle.id)

    // 99px stays working under custom 100px threshold.
    ctx.screenSession.personInput(handle.id, { kind: 'pointer-move', dx: 99, dy: 0 })
    expect(ctx.screenSession.get(handle.id)?.state.kind).toBe('working')

    // +1px pauses and resumes after custom 500ms stillness.
    ctx.screenSession.personInput(handle.id, { kind: 'pointer-move', dx: 1, dy: 0 })
    expect(ctx.screenSession.get(handle.id)?.state.kind).toBe('paused')
    await clock.advance(500)
    expect(ctx.screenSession.get(handle.id)?.state.kind).toBe('working')

    // Custom 400ms Esc chord window.
    await ctx.screenSession.escPress(handle.id)
    await clock.advance(400)
    expect(ctx.screenSession.get(handle.id)?.stopHint).toBe(false)
  })

  it('records captures, inputs, and annotations deterministically in FakeDisplayProvider', async () => {
    const frame = await displayProvider.capture(DEFAULT_FAKE_DISPLAY.id)
    expect(frame).toEqual({
      displayId: DEFAULT_FAKE_DISPLAY.id,
      mimeType: 'image/png',
      dataBase64: FAKE_DISPLAY_FRAME_PNG_BASE64,
      width: 2880,
      height: 1800,
      scaleFactor: 2,
      capturedAt: clock.now().getTime(),
    })

    const receipt = await displayProvider.dispatchInput(DEFAULT_FAKE_DISPLAY.id, {
      kind: 'click',
      x: 420,
      y: 180,
      tier: 1,
      intent: 'send',
      label: 'Send button',
    })
    expect(receipt).toEqual({ dispatched: true, verified: false, tier: 1 })
    expect(displayProvider.captures).toEqual([DEFAULT_FAKE_DISPLAY.id])
    expect(displayProvider.inputs).toHaveLength(1)
    expect(displayProvider.inputs[0]?.action).toMatchObject({ kind: 'click', intent: 'send', label: 'Send button' })

    const marks = [{ n: 1, x: 400, y: 160, w: 64, h: 32, label: 'Send', kind: 'target' as const }]
    const echoed = await displayProvider.annotate(DEFAULT_FAKE_DISPLAY.id, marks)
    expect(echoed).toEqual(marks)
    expect(displayProvider.annotations).toHaveLength(1)

    displayProvider.setPointerDisplay(SECOND_DISPLAY.id)
    expect(displayProvider.displayUnderPointer()).toEqual(SECOND_DISPLAY)
    await expect(displayProvider.capture(DisplayId('missing'))).rejects.toMatchObject({
      code: 'SCREEN_DISPLAY_NOT_FOUND',
    })
  })

  it('unregisters a display provider immediately when its disposer is invoked', () => {
    const secondProvider = new FakeDisplayProvider({ name: 'override-provider', clock })
    const dispose = ctx.screenSession.registerDisplayProvider(secondProvider)
    expect(ctx.screenSession.displayProvider()?.name).toBe('override-provider')
    dispose()
    // Calling disposer again is idempotent and restores the prior provider.
    dispose()
    expect(ctx.screenSession.displayProvider()?.name).toBe('fake-display')
    expect(() => ctx.screenSession.get(ScreenSessionId('nonexistent'))).not.toThrow()
    expect(ctx.screenSession.get(ScreenSessionId('nonexistent'))).toBeUndefined()
  })

  it('ignores pointer moves within afterReviewGraceMs, still pauses on clicks/keys, decays pointer travel after 500ms stillness, and accepts review->review transitions', async () => {
    const spec = ctx.screenSession.resolve({})
    const handle = await ctx.screenSession.open(spec, HUMAN_ACTOR)
    ctx.screenSession.startWorking(handle.id, { label: 'Sending message' })

    // review -> review transition with a new queued approval id.
    const approvalA = ApprovalRequestId('appr-q-1')
    const approvalB = ApprovalRequestId('appr-q-2')
    ctx.screenSession.enterReview(handle.id, approvalA)
    expect(ctx.screenSession.get(handle.id)?.state).toEqual({ kind: 'review', approval: approvalA })
    ctx.screenSession.enterReview(handle.id, approvalB)
    expect(ctx.screenSession.get(handle.id)?.state).toEqual({ kind: 'review', approval: approvalB })

    // Resolving review starts the 1500ms pointer-move grace window.
    ctx.screenSession.resolveReview(handle.id, approvalB, 'allowed-once')
    expect(ctx.screenSession.get(handle.id)?.state.kind).toBe('working')

    // 100px of pointer movement within 1500ms stays working.
    await clock.advance(400)
    ctx.screenSession.personInput(handle.id, { kind: 'pointer-move', dx: 60, dy: 80 })
    expect(ctx.screenSession.get(handle.id)?.state.kind).toBe('working')

    // A mouse click inside the grace window still pauses immediately.
    ctx.screenSession.personInput(handle.id, { kind: 'pointer-button', button: 'left', pressed: true })
    expect(ctx.screenSession.get(handle.id)?.state).toMatchObject({ kind: 'paused', by: 'mouse', pinned: false })
    await clock.advance(2500)
    expect(ctx.screenSession.get(handle.id)?.state.kind).toBe('working')

    // Sub-threshold movement (30px) decays after 500ms without movement instead of accumulating forever.
    ctx.screenSession.personInput(handle.id, { kind: 'pointer-move', dx: 30, dy: 0 })
    expect(ctx.screenSession.get(handle.id)?.state.kind).toBe('working')
    await clock.advance(500)
    ctx.screenSession.personInput(handle.id, { kind: 'pointer-move', dx: 30, dy: 0 })
    expect(ctx.screenSession.get(handle.id)?.state.kind).toBe('working')

    // Moving another 15px immediately (< 500ms) crosses 40px and pauses.
    await clock.advance(100)
    ctx.screenSession.personInput(handle.id, { kind: 'pointer-move', dx: 15, dy: 0 })
    expect(ctx.screenSession.get(handle.id)?.state.kind).toBe('paused')
  })
})
