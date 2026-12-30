/**
 * Fake-clock unit tests for {@link HostScreenTakeoverCoordinator} and host-screen takeover
 * wiring in `@moonweaveai/orsus-experimental-computer-use-host-screen`:
 * sub-threshold pointer movement, crossing `thresholdPx` in `<= 50 ms`, immediate button/key
 * pause while ignoring synthetic-tagged events, mid-drag and multi-step Tier-3 cancellation
 * invoking `driver.releaseHeldInputs()`, agent dispatch blocking on `waitUntilNotPaused` with
 * `2500 ms` stillness auto-resume, `"Stay paused"` pinning, and logged `computer/takeover`
 * model-visible notice.
 */

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { describe, expect, it, onTestFinished } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import {
  createFakeClock,
  mountAgentLoopTestDependencies,
  mountAgentLoopTestHarness,
  type FakeClock,
} from '@moonweaveai/orsus-agent-loop-testkit'
import LocalAttachmentStore from '@moonweaveai/orsus-attachment-local'
import ComputerUseRegistry from '@moonweaveai/orsus-computer-use'
import {
  createScreenSessionPlugin,
  formatHostTakeoverSummary,
  pendingHostTakeoverNotice,
  SCREEN_TAKEOVER_NOTICE_CONTEXT_NAME,
  type HostTakeoverEventData,
  type ScreenSessionHandle,
} from '@moonweaveai/orsus-experimental-screen-session'
import { LlmAdapter, ToolCallId, type LlmResolvedModelInfo, type StreamChunk } from '@moonweaveai/orsus-llm'
import { SessionId, SessionSeq } from '@moonweaveai/orsus-session'
import Subprocess from '@moonweaveai/orsus-subprocess'
import UserQuestions from '@moonweaveai/orsus-user-questions'
import {
  createHostScreenPlugin,
  FakeHostScreenDriver,
  HostScreenTakeoverCoordinator,
  Tier3SequenceInterruptedError,
  type DriverInputAction,
  type DriverInputReceipt,
  type ReleasedHeldInputs,
} from '../src/index.ts'

class VisionAdapter extends LlmAdapter {
  stream(): AsyncIterable<StreamChunk> { return (async function* () {})() }
  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return Promise.resolve({ provider, id: model, name: model, inputModalities: ['text', 'image'] })
  }
}

/** Driver subclass allowing deterministic mid-drag pause injection between interpolated steps. */
class SteppedDragFakeDriver extends FakeHostScreenDriver {
  readonly completedDragSteps: number[] = []
  readonly releaseHistory: ReleasedHeldInputs[] = []
  private onDragStep: ((step: number, signal?: AbortSignal) => void) | undefined

  setDragStepHook(hook: ((step: number, signal?: AbortSignal) => void) | undefined): void {
    this.onDragStep = hook
  }

  override async dispatchInput(
    displayId: Parameters<FakeHostScreenDriver['dispatchInput']>[0],
    action: DriverInputAction,
    signal?: AbortSignal,
  ): Promise<DriverInputReceipt> {
    if (action.kind === 'drag' && this.onDragStep !== undefined) {
      const totalSteps = action.steps ?? 4
      this.setHeldInputs([action.mouseButton ?? 'left'], [55])
      for (let step = 1; step <= totalSteps; step += 1) {
        signal?.throwIfAborted()
        this.completedDragSteps.push(step)
        this.onDragStep(step, signal)
        await Promise.resolve()
        signal?.throwIfAborted()
      }
      this.setHeldInputs([], [])
      return await super.dispatchInput(displayId, action, signal)
    }
    return await super.dispatchInput(displayId, action, signal)
  }

  override async releaseHeldInputs(signal?: AbortSignal): Promise<ReleasedHeldInputs> {
    const released = await super.releaseHeldInputs(signal)
    this.releaseHistory.push(released)
    return released
  }
}

async function flushMicrotasks(turns = 12): Promise<void> {
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve()
  }
}

function readTakeoverEvents(ctx: Context, sessionId: SessionId): HostTakeoverEventData[] {
  const session = ctx.sessions.get(sessionId)
  if (session === undefined) return []
  const records: HostTakeoverEventData[] = []
  for (let seq = 0; seq < session.seq; seq += 1) {
    const event = session.eventAt(SessionSeq(seq)) as { readonly type: string; readonly data: unknown } | undefined
    if (event?.type === 'computer/takeover') {
      records.push(event.data as HostTakeoverEventData)
    }
  }
  return records
}

async function setupTakeoverHarness(options: {
  readonly driver?: SteppedDragFakeDriver
  readonly thresholdPx?: number
  readonly resumeAfterMs?: number
  readonly personInputPolicy?: 'takeover-on-input' | 'coexist'
} = {}) {
  const ctx = new Context()
  const clock: FakeClock = createFakeClock(new Date('2026-12-16T12:00:00Z'))
  const attachmentRoot = await mkdtemp(join(tmpdir(), 'orsus-takeover-'))
  onTestFinished(async () => {
    await ctx.fiber.dispose()
    await rm(attachmentRoot, { recursive: true, force: true })
  })

  await mountAgentLoopTestDependencies(ctx)
  await mountAgentLoopTestHarness(ctx)
  await ctx.plugin(ComputerUseRegistry)
  await ctx.plugin(Subprocess, [])
  await ctx.plugin(UserQuestions)
  ctx.llm.registerAdapter(['fixture'], new VisionAdapter())
  await ctx.plugin(LocalAttachmentStore, { orsusHome: attachmentRoot })
  await ctx.plugin(createScreenSessionPlugin({ clock }), {
    takeover: {
      thresholdPx: options.thresholdPx ?? 40,
      resumeAfterMs: options.resumeAfterMs ?? 2500,
    },
  })

  const driver = options.driver ?? new SteppedDragFakeDriver({ now: () => clock.now().getTime() })
  await ctx.plugin(createHostScreenPlugin({ driver, clock }), {
    captureFormat: 'png',
    dragSteps: 6,
    ...(options.personInputPolicy === undefined ? {} : { personInputPolicy: options.personInputPolicy }),
  })

  const handle = await ctx.agents.create({
    sessionId: SessionId('host-takeover-session'),
    agentOptions: { provider: 'fixture', model: 'vision' },
  })
  const spec = ctx.screenSession.resolve({ session: handle.agent.id })
  const screenHandle: ScreenSessionHandle = await ctx.screenSession.open(spec, { kind: 'human', id: 'person-1' })
  ctx.screenSession.startWorking(screenHandle.id, { label: 'Operating desktop' })

  let callIndex = 0
  const execute = (method: string, params: Record<string, unknown> = {}, signal?: AbortSignal) => ctx.tools.execute({
    agent: handle.agent,
    signal: signal ?? new AbortController().signal,
    callId: ToolCallId(`takeover-call-${++callIndex}`),
    name: 'cua',
    arguments: { method, params },
  })

  return { ctx, clock, driver, agent: handle.agent, screenHandle, execute }
}

describe('CU-10b HostScreenTakeoverCoordinator & provider takeover integration', () => {
  it('ignores sub-threshold pointer movement (< 40 px) and pauses + acquires host lease in <= 50 ms upon crossing thresholdPx', async () => {
    const h = await setupTakeoverHarness()
    const { driver, ctx, screenHandle, clock } = h

    // Sub-threshold movement: 18px + 21px = 39px (< 40px) keeps working.
    expect(driver.emitRawMonitorEvent({ kind: 'pointer-move', dx: 18, dy: 0 }, '0x0')).toBe(true)
    expect(driver.emitRawMonitorEvent({ kind: 'pointer-move', dx: 0, dy: 21 }, '0x0')).toBe(true)
    expect(ctx.screenSession.get(screenHandle.id)?.state.kind).toBe('working')
    expect(ctx.screenSession.isHostInputBlocked(screenHandle.id)).toBe(false)
    expect(clock.pendingTimers).toBe(0)

    // Crossing >= 40px triggers pause + host InputLease + held-input release in <= 50 ms.
    const startedAtMs = performance.now()
    driver.setHeldInputs(['left'], [55])
    driver.emitRawMonitorEvent({ kind: 'pointer-move', dx: 2, dy: 0 }, '0x0')
    await Promise.resolve()
    const elapsedMs = performance.now() - startedAtMs

    expect(elapsedMs).toBeLessThanOrEqual(50)
    expect(ctx.screenSession.get(screenHandle.id)?.state).toEqual({
      kind: 'paused',
      by: 'mouse',
      pinned: false,
      since: clock.now().getTime(),
    })
    expect(ctx.screenSession.isHostInputBlocked(screenHandle.id)).toBe(true)
    expect(ctx.screenSession.activeHostInputLease(screenHandle.id)?.reason).toBe('mouse')
    expect(driver.releaseHistory.at(-1)).toEqual({
      releasedButtons: ['left'],
      releasedModifiers: [55],
    })
  })

  it('pauses immediately on person mouse button or key press while ignoring synthetic-tagged events', async () => {
    const h = await setupTakeoverHarness()
    const { driver, ctx, screenHandle, clock } = h
    const syntheticTag = '0x4f525355535f4355'

    // Synthetic-tagged events are filtered out and NEVER pause.
    expect(driver.emitRawMonitorEvent({ kind: 'pointer-move', dx: 200, dy: 200 }, syntheticTag)).toBe(false)
    expect(driver.emitRawMonitorEvent({ kind: 'pointer-button', button: 'left', pressed: true }, syntheticTag)).toBe(false)
    expect(driver.emitRawMonitorEvent({ kind: 'key', key: 'a', pressed: true }, syntheticTag)).toBe(false)
    expect(ctx.screenSession.get(screenHandle.id)?.state.kind).toBe('working')
    expect(ctx.screenSession.isHostInputBlocked(screenHandle.id)).toBe(false)

    // Genuine person button press pauses immediately.
    driver.emitRawMonitorEvent({ kind: 'pointer-button', button: 'left', pressed: true }, '0x0')
    expect(ctx.screenSession.get(screenHandle.id)?.state).toMatchObject({ kind: 'paused', by: 'mouse', pinned: false })

    // Auto-resume after 2500ms stillness, then verify immediate pause on genuine person key press.
    await clock.advance(2500)
    expect(ctx.screenSession.get(screenHandle.id)?.state.kind).toBe('working')

    driver.emitRawMonitorEvent({ kind: 'key', key: 'k', pressed: true }, '0x0')
    expect(ctx.screenSession.get(screenHandle.id)?.state).toMatchObject({ kind: 'paused', by: 'keyboard', pinned: false })
  })

  it.each(['takeover-on-input', 'coexist'] as const)('cancels a drag on takeover, releases buttons and resumes after stillness under %s', async (personInputPolicy) => {
    const driver = new SteppedDragFakeDriver()
    const h = await setupTakeoverHarness({ driver, personInputPolicy })
    const { ctx, clock, screenHandle, agent, execute } = h

    expect((await execute('screenshot', {})).isError).toBe(false)

    // Person moves mouse past 40px right after step 2 of a 6-step Tier-3 drag.
    const step2Paused = Promise.withResolvers<undefined>()
    driver.setDragStepHook((step) => {
      if (step === 2) {
        driver.emitRawMonitorEvent({ kind: 'pointer-move', dx: 45, dy: 0 }, '0x0')
        step2Paused.resolve(undefined)
      }
    })

    const dragStartAt = clock.now().getTime()
    let settled = false
    const dragPromise = execute('drag', { fromX: 10, fromY: 10, toX: 120, toY: 80, intent: 'none' }).then((res) => {
      settled = true
      return res
    })

    // Wait deterministically until step 2 fires the person takeover, releaseHeldInputs settles,
    // and the shared host guard drains so the exclusive lease is granted and stillness timer armed.
    await step2Paused.promise
    await flushMicrotasks()

    // Remaining steps (3..6) MUST NOT execute; held mouse button + modifier MUST already be released.
    expect(driver.completedDragSteps).toEqual([1, 2])
    expect(driver.releaseHistory.some(r => r.releasedButtons.includes('left') && r.releasedModifiers.includes(55))).toBe(true)
    expect(ctx.screenSession.get(screenHandle.id)?.state).toMatchObject({ kind: 'paused', by: 'mouse', pinned: false })
    expect(ctx.screenSession.activeHostInputLease(screenHandle.id)?.phase).toBe('granted')
    expect(settled).toBe(false)

    // Still paused at 2499ms.
    await clock.advance(2499)
    expect(settled).toBe(false)
    expect(ctx.screenSession.get(screenHandle.id)?.state.kind).toBe('paused')

    // At 2500ms stillness: auto-resumes, logs computer/takeover returned, and settles without retrying the drag.
    await clock.advance(1)
    const dragResult = await dragPromise
    expect(settled).toBe(true)
    expect(dragResult.isError).toBe(false)
    expect(dragResult.value).toMatchObject({
      dispatched: false,
      delivery: 'partial',
      verified: false,
      interruptedByTakeover: true,
      note: 'Input may be partly sent; take a screenshot; do not repeat it blindly.',
    })
    expect(driver.completedDragSteps).toEqual([1, 2])

    const takeoverEvents = readTakeoverEvents(ctx, agent.id)
    expect(takeoverEvents).toHaveLength(2)
    expect(takeoverEvents[0]).toMatchObject({
      phase: 'started',
      target: 'host',
      reason: 'mouse',
      startedAt: dragStartAt,
    })
    expect(takeoverEvents[1]).toEqual({
      phase: 'returned',
      takeoverId: takeoverEvents[0]?.takeoverId,
      target: 'host',
      reason: 'mouse',
      returnReason: 'timeout',
      startedAt: dragStartAt,
      endedAt: dragStartAt + 2500,
      durationMs: 2500,
      summary: formatHostTakeoverSummary('mouse', 2500),
    })

    // Model-visible notice is reconstructed from the Session log and surfaced via systemPrompt context.
    expect(pendingHostTakeoverNotice(agent.session)).toBe(formatHostTakeoverSummary('mouse', 2500))
    const contextSnapshot = await ctx.systemPrompt.assemble({ agent })
    expect(contextSnapshot.contexts.find(s => s.name === SCREEN_TAKEOVER_NOTICE_CONTEXT_NAME)?.text)
      .toContain('call cua screenshot to look again before acting')
  })

  it('cancels multi-character typeText cleanly between characters when person types mid-sequence', async () => {
    const h = await setupTakeoverHarness()
    const { driver, clock, execute } = h

    expect((await execute('screenshot', {})).isError).toBe(false)

    const origDispatch = driver.dispatchInput.bind(driver)
    const secondCharPaused = Promise.withResolvers<undefined>()
    let typed = ''
    const requests: string[] = []
    driver.dispatchInput = async (displayId, action, signal) => {
      if (action.kind === 'typeText') {
        requests.push(action.text)
        for (const character of action.text) {
          signal?.throwIfAborted()
          typed += character
          if (typed === 'ab') {
            driver.setHeldInputs([], [56])
            driver.emitRawMonitorEvent({ kind: 'key', key: 'Escape', pressed: true }, '0x0')
            secondCharPaused.resolve(undefined)
          }
        }
      }
      return await origDispatch(displayId, action, signal)
    }

    const typingPromise = execute('typeText', { text: 'abcdef', intent: 'none' })
    await secondCharPaused.promise
    await flushMicrotasks()

    expect(typed).toBe('ab')
    expect(requests).toEqual(['abcdef'])
    expect(driver.releaseHistory.some(r => r.releasedModifiers.includes(56))).toBe(true)
    expect(h.ctx.screenSession.activeHostInputLease(h.screenHandle.id)?.phase).toBe('granted')

    await clock.advance(2500)
    const res = await typingPromise
    expect(res.isError).toBe(false)
    expect(res.value).toMatchObject({
      dispatched: false,
      delivery: 'partial',
      interruptedByTakeover: true,
      note: 'Input may be partly sent; take a screenshot; do not repeat it blindly.',
    })
    expect(typed).toBe('ab')
    expect(requests).toEqual(['abcdef'])
  })

  it('releases held inputs once on execution abort mid-drag and mid-typing (with and without coordinator) and marks guard-wait abort as not sent', async () => {
    // 1. Coordinator path: abort while waiting for the pause guard -> not sent (dispatched: false), driver untouched.
    const h = await setupTakeoverHarness()
    expect((await h.execute('screenshot', {})).isError).toBe(false)
    h.driver.emitRawMonitorEvent({ kind: 'pointer-move', dx: 50, dy: 0 }, '0x0')
    expect(h.ctx.screenSession.get(h.screenHandle.id)?.state.kind).toBe('paused')

    const dispatchesBeforeGuard = h.driver.dispatchedInputs.length
    const guardAbort = new AbortController()
    const waitingClick = h.ctx.tools.execute({
      agent: h.agent,
      signal: guardAbort.signal,
      callId: ToolCallId('tc-guard-abort'),
      name: 'cua',
      arguments: { method: 'click', params: { x: 40, y: 30, intent: 'none' } },
    })
    await flushMicrotasks()
    guardAbort.abort(new Error('Stopped during pause'))
    const guardRes = await waitingClick
    expect(guardRes.isError).toBe(true)
    expect(JSON.stringify(guardRes.content)).toContain('dispatched: false')
    expect(h.driver.dispatchedInputs).toHaveLength(dispatchesBeforeGuard)

    // Resume back to working, then abort execution mid-drag -> single releaseHeldInputs() and partial receipt.
    await h.clock.advance(2500)
    expect(h.ctx.screenSession.get(h.screenHandle.id)?.state.kind).toBe('working')
    const dragAbort = new AbortController()
    const releasesBeforeDrag = h.driver.releaseHistory.length
    h.driver.setDragStepHook((step) => {
      if (step === 2) {
        dragAbort.abort(new Error('Stop mid-drag'))
      }
    })
    const midDragRes = await h.ctx.tools.execute({
      agent: h.agent,
      signal: dragAbort.signal,
      callId: ToolCallId('tc-mid-drag-abort'),
      name: 'cua',
      arguments: { method: 'drag', params: { fromX: 10, fromY: 10, toX: 120, toY: 80, intent: 'none' } },
    })
    expect(midDragRes.isError).toBe(true)
    expect(JSON.stringify(midDragRes.content)).toContain('may be partly sent')
    expect(h.driver.completedDragSteps).toEqual([1, 2])
    expect(h.driver.releaseHistory.length - releasesBeforeDrag).toBe(1)

    // 2. No-coordinator path (no screenSession plugin): abort mid-typeText still calls releaseHeldInputs() once.
    const soloCtx = new Context()
    const soloClock = createFakeClock(new Date(1_700_000_000_000))
    const soloRoot = await mkdtemp(join(tmpdir(), 'orsus-no-coord-'))
    const soloDriver = new SteppedDragFakeDriver({ now: () => soloClock.now().getTime() })
    onTestFinished(async () => {
      await soloCtx.fiber.dispose()
      await rm(soloRoot, { recursive: true, force: true })
    })
    await mountAgentLoopTestDependencies(soloCtx)
    await mountAgentLoopTestHarness(soloCtx)
    await soloCtx.plugin(ComputerUseRegistry)
    await soloCtx.plugin(Subprocess, [])
    await soloCtx.plugin(UserQuestions)
    soloCtx.llm.registerAdapter(['fixture'], new VisionAdapter())
    await soloCtx.plugin(LocalAttachmentStore, { orsusHome: soloRoot })
    await soloCtx.plugin(createHostScreenPlugin({ driver: soloDriver, clock: soloClock }), {})
    const soloHandle = await soloCtx.agents.create({
      sessionId: SessionId('no-coord-session'),
      agentOptions: { provider: 'fixture', model: 'vision' },
    })

    const typeAbort = new AbortController()
    let typedPrefix = ''
    const origSoloDispatch = soloDriver.dispatchInput.bind(soloDriver)
    soloDriver.dispatchInput = async (displayId, action, signal) => {
      if (action.kind === 'typeText') {
        for (const ch of action.text) {
          signal?.throwIfAborted()
          typedPrefix += ch
          if (typedPrefix === 'hel') {
            soloDriver.setHeldInputs([], [17])
            typeAbort.abort(new Error('Stop mid-typing'))
          }
        }
      }
      return await origSoloDispatch(displayId, action, signal)
    }

    const soloRes = await soloCtx.tools.execute({
      agent: soloHandle.agent,
      signal: typeAbort.signal,
      callId: ToolCallId('no-coord-type-abort'),
      name: 'cua',
      arguments: { method: 'typeText', params: { text: 'hello world', intent: 'none' } },
    })
    expect(soloRes.isError).toBe(true)
    expect(JSON.stringify(soloRes.content)).toContain('may be partly sent')
    expect(typedPrefix).toBe('hel')
    expect(soloDriver.releaseHistory).toEqual([{ releasedButtons: [], releasedModifiers: [17] }])
  })

  it('cancels a waiting click if the paused screen session closes', async () => {
    const { driver, ctx, screenHandle, execute } = await setupTakeoverHarness()
    expect((await execute('screenshot')).isError).toBe(false)
    ctx.screenSession.pin(screenHandle.id, true)
    const click = execute('click', { x: 40, y: 30, intent: 'none' })
    await flushMicrotasks()
    await ctx.screenSession.stop(screenHandle.id, { kind: 'human', id: 'person-1' }, { kind: 'bar-button' })
    expect((await click).isError).toBe(true)
    expect(driver.dispatchedInputs).toHaveLength(0)
  })

  it('blocks new agent input dispatch on waitUntilNotPaused while paused and auto-resumes after 2500 ms stillness', async () => {
    const h = await setupTakeoverHarness()
    const { driver, ctx, clock, screenHandle, execute } = h

    expect((await execute('screenshot', {})).isError).toBe(false)
    const countBefore = driver.dispatchedInputs.length

    // Pause via person pointer move.
    driver.emitRawMonitorEvent({ kind: 'pointer-move', dx: 50, dy: 0 }, '0x0')
    expect(ctx.screenSession.get(screenHandle.id)?.state.kind).toBe('paused')

    let clickDone = false
    const clickPromise = execute('click', { x: 40, y: 30, intent: 'none' }).then((res) => {
      clickDone = true
      return res
    })

    await clock.advance(2499)
    expect(clickDone).toBe(false)
    expect(driver.dispatchedInputs).toHaveLength(countBefore)

    await clock.advance(1)
    const clickRes = await clickPromise
    expect(clickDone).toBe(true)
    expect(clickRes.isError).toBe(false)
    expect(driver.dispatchedInputs).toHaveLength(countBefore + 1)
  })

  it('holds pause indefinitely past 2500 ms when pinned ("Stay paused") until pin(false) unpins and resumes', async () => {
    const h = await setupTakeoverHarness()
    const { driver, ctx, clock, screenHandle, agent, execute } = h

    expect((await execute('screenshot', {})).isError).toBe(false)
    const countBefore = driver.dispatchedInputs.length

    // Pause via mouse, then pin ("Stay paused").
    driver.emitRawMonitorEvent({ kind: 'pointer-move', dx: 45, dy: 0 }, '0x0')
    ctx.screenSession.pin(screenHandle.id, true)
    expect(ctx.screenSession.get(screenHandle.id)?.state).toMatchObject({ kind: 'paused', by: 'mouse', pinned: true })

    let clickDone = false
    const clickPromise = execute('click', { x: 40, y: 30, intent: 'none' }).then((res) => {
      clickDone = true
      return res
    })

    // Advancing far past 2500ms keeps agent blocked indefinitely.
    await clock.advance(30_000)
    expect(clickDone).toBe(false)
    expect(driver.dispatchedInputs).toHaveLength(countBefore)
    expect(ctx.screenSession.isHostInputBlocked(screenHandle.id)).toBe(true)

    // Unpinning resumes immediately and delivers the blocked dispatch.
    ctx.screenSession.pin(screenHandle.id, false)
    const clickRes = await clickPromise
    expect(clickDone).toBe(true)
    expect(clickRes.isError).toBe(false)
    expect(driver.dispatchedInputs).toHaveLength(countBefore + 1)

    const events = readTakeoverEvents(ctx, agent.id)
    expect(events[1]).toMatchObject({
      phase: 'returned',
      target: 'host',
      reason: 'mouse',
      returnReason: 'human',
      durationMs: 30_000,
    })
  })

  it('exercises Tier3SequenceGate atomic boundaries, standalone coordinator disposal, and release error containment', async () => {
    const h = await setupTakeoverHarness()
    const { ctx, screenHandle } = h
    const releaseErrors: unknown[] = []
    const triggerEvents: string[] = []
    let releaseCalls = 0

    const coordinator = new HostScreenTakeoverCoordinator({
      screenSession: ctx.screenSession,
      hostScreen: {
        subscribePersonInput: () => () => {},
        releaseHeldInputs: () => {
          releaseCalls += 1
          return Promise.reject(new Error('driver release failed'))
        },
      },
      onReleaseError: (err) => { releaseErrors.push(err) },
      onTakeoverTriggered: (ev) => { triggerEvents.push(`${ev.cause}:${String(ev.cancelledGateCount)}`) },
    })

    const gate = coordinator.beginTier3Sequence(screenHandle.id, 'drag')
    expect(coordinator.activeGateCount(screenHandle.id)).toBe(1)
    expect(coordinator.activeGateCount()).toBe(1)
    gate.checkBetweenSteps()
    gate.recordStepCompleted()
    expect(gate.completedSteps).toBe(1)

    // Triggering a manual pause cancels the gate and contains releaseHeldInputs rejection.
    ctx.screenSession.pin(screenHandle.id, true)
    coordinator.handleScreenState({
      id: screenHandle.id,
      session: screenHandle.session,
      state: ctx.screenSession.get(screenHandle.id)!.state,
      hidden: false,
      stopHint: false,
    })
    expect(gate.cancelled).toBe(true)
    expect(() => { gate.checkBetweenSteps() }).toThrow(Tier3SequenceInterruptedError)
    expect(await gate.ensureReleased()).toEqual({ releasedButtons: [], releasedModifiers: [] })
    expect(await coordinator.lastReleaseFor(screenHandle.id)).toEqual({ releasedButtons: [], releasedModifiers: [] })
    expect(releaseCalls).toBe(1)
    expect(releaseErrors).toHaveLength(1)
    expect(triggerEvents).toEqual(['manual:1'])

    gate.finish()
    expect(coordinator.activeGateCount(screenHandle.id)).toBe(0)

    // Opening a gate while already paused cancels immediately.
    const alreadyPausedGate = coordinator.beginTier3Sequence(screenHandle.id, 'pressKey')
    expect(alreadyPausedGate.cancelled).toBe(true)
    alreadyPausedGate.finish()

    // Parent AbortSignal cancellation also cancels the gate cleanly.
    ctx.screenSession.pin(screenHandle.id, false)
    coordinator.handleScreenState({
      id: screenHandle.id,
      session: screenHandle.session,
      state: ctx.screenSession.get(screenHandle.id)!.state,
      hidden: false,
      stopHint: false,
    })
    const abort = new AbortController()
    const abortGate = coordinator.beginTier3Sequence(screenHandle.id, 'drag', abort.signal)
    abort.abort(new Error('caller aborted'))
    expect(abortGate.cancelled).toBe(true)
    abortGate.finish()

    coordinator.dispose()
    coordinator.dispose()
    expect(coordinator.activeGateCount()).toBe(0)
  })

  it('keeps working undisturbed under personInputPolicy="coexist" when the person uses their own mouse and keyboard while explicit pause/stop still act immediately', async () => {
    const h = await setupTakeoverHarness({ personInputPolicy: 'coexist' })
    const { driver, ctx, screenHandle, execute } = h

    // Large user mouse movement, clicks, and typing in their own window must NOT pause the agent.
    driver.emitRawMonitorEvent({ kind: 'pointer-move', dx: 120, dy: 90 }, '0x0')
    driver.emitRawMonitorEvent({ kind: 'pointer-button', button: 'left', pressed: true }, '0x0')
    driver.emitRawMonitorEvent({ kind: 'key', key: 'a', pressed: true }, '0x0')
    expect(ctx.screenSession.get(screenHandle.id)?.state.kind).toBe('working')
    expect(ctx.screenSession.isHostInputBlocked(screenHandle.id)).toBe(false)

    // Agent can still execute background CUA calls smoothly without being blocked by user input.
    await execute('screenshot', {})
    const clickResult = await execute('click', { x: 100, y: 120 })
    expect(clickResult).toMatchObject({ isError: false, value: { dispatched: true } })
    expect(ctx.screenSession.get(screenHandle.id)?.state.kind).toBe('working')

    // Explicit manual pause (bar Hand button) and stop still pause/stop immediately.
    ctx.screenSession.pin(screenHandle.id, true)
    expect(ctx.screenSession.get(screenHandle.id)?.state).toMatchObject({ kind: 'paused', by: 'manual', pinned: true })
    await ctx.screenSession.stop(screenHandle.id, { kind: 'human', id: 'person-1' }, { kind: 'bar-button' })
    expect(ctx.screenSession.get(screenHandle.id)?.state).toMatchObject({ kind: 'finished', outcome: 'stopped' })
  })
})
