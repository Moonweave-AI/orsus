/**
 * Fake-clock unit tests for host `InputLease` wiring, `computer/takeover` Session logging,
 * shared `ctx.environments` lease delegation, and model-visible runtime-context takeover
 * notices in `@moonweaveai/orsus-experimental-screen-session`.
 */

import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import {
  createFakeClock,
  MemoryStorageMedia,
  mountAgentLoopTestDependencies,
  mountMemoryStorageDomain,
  type FakeClock,
} from '@moonweaveai/orsus-agent-loop-testkit'
import {
  Config as EnvironmentConfig,
  createEnvironmentPlugin,
  EnvironmentError,
} from '@moonweaveai/orsus-experimental-environment'
import { createAssistantMessage, createUserMessage } from '@moonweaveai/orsus-llm'
import SessionStore, { SessionId, SessionSeq } from '@moonweaveai/orsus-session'
import SystemPrompt from '@moonweaveai/orsus-system-prompt'
import { ApprovalRequestId } from '@moonweaveai/orsus-user-approval/types'
import {
  Config,
  createScreenSessionPlugin,
  FakeDisplayProvider,
  formatHostTakeoverSummary,
  pendingHostTakeoverNotice,
  SCREEN_TAKEOVER_NOTICE_CONTEXT_NAME,
  type HostTakeoverEventData,
  type ScreenSessionActor,
} from '../src/index.ts'

const HUMAN_ACTOR: ScreenSessionActor = { kind: 'human', id: 'human-1' }

function readTakeoverEvents(ctx: Context, sessionId: SessionId): HostTakeoverEventData[] {
  const session = ctx.sessions.get(sessionId)
  if (session === undefined) return []
  const events: HostTakeoverEventData[] = []
  for (let seq = 0; seq < session.seq; seq += 1) {
    const event = session.eventAt(SessionSeq(seq)) as { readonly type: string; readonly data: unknown } | undefined
    if (event?.type === 'computer/takeover') {
      events.push(event.data as HostTakeoverEventData)
    }
  }
  return events
}

describe('screen-session host InputLease & computer/takeover integration', () => {
  const disposables: Context[] = []

  afterEach(async () => {
    while (disposables.length > 0) {
      const ctx = disposables.pop()
      if (ctx !== undefined) await ctx.fiber.dispose()
    }
  })

  async function mountStandalone(): Promise<{ ctx: Context; clock: FakeClock }> {
    const ctx = new Context()
    disposables.push(ctx)
    const clock = createFakeClock(new Date('2026-12-16T10:00:00Z'))
    await ctx.plugin(SessionStore)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(createScreenSessionPlugin({ clock }), Config({}))
    ctx.screenSession.registerDisplayProvider(new FakeDisplayProvider({ clock }))
    return { ctx, clock }
  }

  async function mountWithEnvironments(): Promise<{ ctx: Context; clock: FakeClock }> {
    const ctx = new Context()
    disposables.push(ctx)
    const clock = createFakeClock(new Date('2026-12-16T10:00:00Z'))
    await mountMemoryStorageDomain(ctx, { media: new MemoryStorageMedia() })
    await ctx.plugin(SessionStore)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(createEnvironmentPlugin({ clock }), EnvironmentConfig({ inputDrainTimeoutMs: 500 }))
    await ctx.plugin(createScreenSessionPlugin({ clock }), Config({}))
    ctx.screenSession.registerDisplayProvider(new FakeDisplayProvider({ clock }))
    return { ctx, clock }
  }

  it('acquires host InputLease on pause, blocks shared guards, logs computer/takeover started & returned, and exposes model-visible notice', async () => {
    const { ctx, clock } = await mountStandalone()
    const emitted: Array<{ readonly sessionId: SessionId; readonly data: HostTakeoverEventData }> = []
    ;(ctx as Context & { on(name: 'computer/takeover', cb: (sid: SessionId, data: HostTakeoverEventData) => void): () => void })
      .on('computer/takeover', (sessionId, data) => { emitted.push({ sessionId, data }) })

    const spec = ctx.screenSession.resolve({})
    const handle = await ctx.screenSession.open(spec, HUMAN_ACTOR)
    expect(ctx.screenSession.findBySession(spec.session)?.id).toBe(handle.id)
    expect(ctx.screenSession.hostInputTarget(handle.id)).toEqual({ kind: 'host', displayId: spec.display.id })
    expect(ctx.screenSession.isHostInputBlocked(handle.id)).toBe(false)
    expect(ctx.screenSession.activeHostInputLease(handle.id)).toBeUndefined()

    ctx.screenSession.startWorking(handle.id, { label: 'Editing document' })
    const t0 = clock.now().getTime()

    // Sub-threshold pointer motion does not pause or acquire a host lease.
    ctx.screenSession.personInput(handle.id, { kind: 'pointer-move', dx: 25, dy: 0 })
    expect(ctx.screenSession.isHostInputBlocked(handle.id)).toBe(false)
    expect(readTakeoverEvents(ctx, spec.session)).toEqual([])

    // Crossing 40px acquires host InputLease immediately and logs computer/takeover started.
    ctx.screenSession.personInput(handle.id, { kind: 'pointer-move', dx: 15, dy: 0 })
    expect(ctx.screenSession.isHostInputBlocked(handle.id)).toBe(true)
    const activeLease = ctx.screenSession.activeHostInputLease(handle.id)
    expect(activeLease).toMatchObject({
      target: { kind: 'host', displayId: spec.display.id },
      reason: 'mouse',
      phase: 'granted',
      pinned: false,
      expiresAt: t0 + 2500,
    })

    // Shared agent guard fails closed with ENVIRONMENT_INPUT_LEASED while paused.
    expect(() => ctx.screenSession.acquireHostInputGuard(handle.id, { provider: 'computer-use-host-screen' }))
      .toThrow(EnvironmentError)
    expect(() => ctx.screenSession.acquireHostInputGuard(handle.id, { provider: 'computer-use-host-screen' }))
      .toThrow(expect.objectContaining({ code: 'ENVIRONMENT_INPUT_LEASED' }))

    const startedEvents = readTakeoverEvents(ctx, spec.session)
    expect(startedEvents).toHaveLength(1)
    expect(startedEvents[0]).toEqual({
      phase: 'started',
      takeoverId: activeLease?.owner,
      target: 'host',
      reason: 'mouse',
      startedAt: t0,
    })

    // Advance 2500ms stillness -> auto-resumes, releases host lease, logs computer/takeover returned.
    await clock.advance(2500)
    expect(ctx.screenSession.get(handle.id)?.state.kind).toBe('working')
    expect(ctx.screenSession.isHostInputBlocked(handle.id)).toBe(false)
    expect(ctx.screenSession.activeHostInputLease(handle.id)).toBeUndefined()

    const allEvents = readTakeoverEvents(ctx, spec.session)
    expect(allEvents).toHaveLength(2)
    const returned = allEvents[1]
    expect(returned).toEqual({
      phase: 'returned',
      takeoverId: activeLease?.owner,
      target: 'host',
      reason: 'mouse',
      returnReason: 'timeout',
      startedAt: t0,
      endedAt: t0 + 2500,
      durationMs: 2500,
      summary: formatHostTakeoverSummary('mouse', 2500),
    })
    expect(returned?.phase === 'returned' ? returned.summary : '').toContain('3 seconds')
    expect(returned?.phase === 'returned' ? returned.summary : '').toContain('cua screenshot')
    expect(emitted).toHaveLength(2)

    // Model-visible pending notice reconstructs cleanly from the Session log and clears after a delivered turn.
    const session = ctx.sessions.get(spec.session)!
    const notice = pendingHostTakeoverNotice(session)
    expect(notice).toBe(formatHostTakeoverSummary('mouse', 2500))

    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: notice! }],
      source: {
        kind: 'runtime-context',
        form: 'snapshot',
        sections: [{ name: SCREEN_TAKEOVER_NOTICE_CONTEXT_NAME, text: notice! }],
      },
    }), { surfaceOp: 'append' })
    session.append('assistant/message', {
      turn: 1,
      step: 1,
      message: createAssistantMessage({
        content: [{ type: 'text', text: 'Taking a fresh screenshot now.' }],
        source: { kind: 'model', provider: 'fixture', model: 'vision' },
      }),
      stream: [],
    }, { surfaceOp: 'append' })
    expect(pendingHostTakeoverNotice(session)).toBe(notice)
    session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    expect(pendingHostTakeoverNotice(session)).toBeUndefined()
  })

  it('delegates host InputLease to ctx.environments when mounted and drains in-flight shared guards before arming stillness timer', async () => {
    const { ctx, clock } = await mountWithEnvironments()
    const spec = ctx.screenSession.resolve({})
    const handle = await ctx.screenSession.open(spec, HUMAN_ACTOR)
    ctx.screenSession.startWorking(handle.id)

    const hostTarget = ctx.screenSession.hostInputTarget(handle.id)
    const guard = ctx.screenSession.acquireHostInputGuard(handle.id, {
      provider: 'computer-use-host-screen',
      holderId: spec.session,
    })
    expect(ctx.environments.activeTargetInputCount(hostTarget)).toBe(1)

    // Keyboard press during an in-flight guard blocks host input immediately on ctx.environments in draining phase.
    ctx.screenSession.personInput(handle.id, { kind: 'key', key: 'a', pressed: true })
    expect(ctx.environments.isTargetInputBlocked(hostTarget)).toBe(true)
    expect(ctx.environments.activeTargetExclusiveInput(hostTarget)?.phase).toBe('draining')

    await clock.advance(100)
    guard.release()
    expect(ctx.environments.activeTargetExclusiveInput(hostTarget)?.phase).toBe('granted')
    expect(ctx.environments.activeTargetExclusiveInput(hostTarget)?.reason).toBe('keyboard')

    // Pinning ("Stay paused") suspends auto-timeout indefinitely on ctx.environments.
    ctx.screenSession.pin(handle.id, true)
    expect(ctx.environments.activeTargetExclusiveInput(hostTarget)?.pinned).toBe(true)
    expect(ctx.environments.activeTargetExclusiveInput(hostTarget)?.expiresAt).toBeUndefined()

    await clock.advance(60_000)
    expect(ctx.environments.isTargetInputBlocked(hostTarget)).toBe(true)
    expect(ctx.screenSession.get(handle.id)?.state.kind).toBe('paused')

    // Unpinning releases immediately with returnReason: 'human'.
    ctx.screenSession.pin(handle.id, false)
    expect(ctx.environments.isTargetInputBlocked(hostTarget)).toBe(false)
    expect(ctx.screenSession.get(handle.id)?.state.kind).toBe('working')

    const events = readTakeoverEvents(ctx, spec.session)
    expect(events).toHaveLength(2)
    expect(events[1]).toMatchObject({
      phase: 'returned',
      target: 'host',
      reason: 'keyboard',
      returnReason: 'human',
      durationMs: 60_100,
    })
  })

  it('releases active host InputLease and logs returned with returnReason "released" on enterReview, stop, and close', async () => {
    const { ctx, clock } = await mountWithEnvironments()
    const spec = ctx.screenSession.resolve({})
    const handle = await ctx.screenSession.open(spec, HUMAN_ACTOR)
    ctx.screenSession.startWorking(handle.id)

    const hostTarget = ctx.screenSession.hostInputTarget(handle.id)
    ctx.screenSession.pin(handle.id, true)
    expect(ctx.environments.isTargetInputBlocked(hostTarget)).toBe(true)

    await clock.advance(1000)
    const approval = ApprovalRequestId('appr-review-1')
    ctx.screenSession.enterReview(handle.id, approval)
    expect(ctx.environments.isTargetInputBlocked(hostTarget)).toBe(false)
    expect(ctx.screenSession.get(handle.id)?.state).toEqual({ kind: 'review', approval })

    const afterReview = readTakeoverEvents(ctx, spec.session)
    expect(afterReview).toHaveLength(2)
    expect(afterReview[1]).toMatchObject({
      phase: 'returned',
      target: 'host',
      reason: 'manual',
      returnReason: 'released',
      durationMs: 1000,
    })
    expect(afterReview[1]?.phase === 'returned' ? afterReview[1].summary : '').toContain('1 second')

    // Resolve review handing control back to person, then stop while paused.
    ctx.screenSession.resolveReview(handle.id, approval, 'cancelled', { handControlToPerson: true })
    expect(ctx.environments.isTargetInputBlocked(hostTarget)).toBe(true)
    await ctx.screenSession.stop(handle.id, HUMAN_ACTOR, { kind: 'bar-button' })
    expect(ctx.environments.isTargetInputBlocked(hostTarget)).toBe(false)
    expect(readTakeoverEvents(ctx, spec.session)).toHaveLength(4)

    // External host lease without screenSession pause also blocks waitUntilNotPaused.
    const spec2 = ctx.screenSession.resolve({})
    const handle2 = await ctx.screenSession.open(spec2, HUMAN_ACTOR)
    ctx.screenSession.startWorking(handle2.id)
    const externalLease = await ctx.environments.beginTargetExclusiveInput(
      ctx.screenSession.hostInputTarget(handle2.id),
      'external-owner',
      { reason: 'manual' },
    )
    let waited = false
    const waitPromise = ctx.screenSession.waitUntilNotPaused(handle2.id).then(() => { waited = true })
    await Promise.resolve()
    expect(waited).toBe(false)
    externalLease.release('human')
    await waitPromise
    expect(waited).toBe(true)
  })

  it('injects screen-session:takeover-notice via ctx.systemPrompt and suppresses duplication when environmentTakeover is mounted', async () => {
    const ctx = new Context()
    disposables.push(ctx)
    const clock = createFakeClock(new Date('2026-12-16T10:00:00Z'))
    await mountAgentLoopTestDependencies(ctx)
    await ctx.plugin(createScreenSessionPlugin({ clock }), Config({}))
    ctx.screenSession.registerDisplayProvider(new FakeDisplayProvider({ clock }))

    const session = ctx.sessions.create(SessionId('notice-session'))
    const spec = ctx.screenSession.resolve({ session: session.id })
    const handle = await ctx.screenSession.open(spec, HUMAN_ACTOR)
    ctx.screenSession.startWorking(handle.id)

    const fakeAgent = { id: session.id, session } as NonNullable<Parameters<typeof ctx.systemPrompt.assemble>[0]>['agent']
    const before = await ctx.systemPrompt.assemble({ agent: fakeAgent })
    expect(before.contexts.find(s => s.name === SCREEN_TAKEOVER_NOTICE_CONTEXT_NAME)?.text ?? '').toBe('')

    ctx.screenSession.personInput(handle.id, { kind: 'pointer-button', button: 'left', pressed: true })
    await clock.advance(2500)

    const after = await ctx.systemPrompt.assemble({ agent: fakeAgent })
    const section = after.contexts.find(s => s.name === SCREEN_TAKEOVER_NOTICE_CONTEXT_NAME)
    expect(section?.text).toBe(formatHostTakeoverSummary('mouse', 2500))

    // Mounting environmentTakeover suppresses the duplicate screen-session section.
    ctx.provide('environmentTakeover' as never, {} as never)
    const deduped = await ctx.systemPrompt.assemble({ agent: fakeAgent })
    expect(deduped.contexts.find(s => s.name === SCREEN_TAKEOVER_NOTICE_CONTEXT_NAME)?.text ?? '').toBe('')
  })

  it('contains throwing computer/takeover listeners without rolling back state or session log', async () => {
    const { ctx, clock } = await mountStandalone()
    ;(ctx as Context & { on(name: 'computer/takeover', cb: () => void): () => void }).on('computer/takeover', () => {
      throw new Error('listener boom')
    })

    const spec = ctx.screenSession.resolve({})
    const handle = await ctx.screenSession.open(spec, HUMAN_ACTOR)
    ctx.screenSession.startWorking(handle.id)

    expect(() => {
      ctx.screenSession.personInput(handle.id, { kind: 'key', key: 'Enter', pressed: true })
    }).not.toThrow()
    expect(ctx.screenSession.get(handle.id)?.state.kind).toBe('paused')
    expect(readTakeoverEvents(ctx, spec.session)).toHaveLength(1)

    await clock.advance(2500)
    expect(ctx.screenSession.get(handle.id)?.state.kind).toBe('working')
    expect(readTakeoverEvents(ctx, spec.session)).toHaveLength(2)
  })
})
