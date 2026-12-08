/**
 * Tests for Capability 4 unified Social Attention Interrupt Gate, Inner Thoughts reservoir,
 * real presence / active-hours / busy-probe sensing, digest promotion/dismissal, and
 * unification with `duty`'s InterruptionGate + `user-model` active-hours preference sync.
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { createFakeClock, MemoryStorageMedia, mountMemoryStorageDomain } from '@moonweaveai/orsus-agent-loop-testkit'
import { InterruptionGate, interruptionConfigSchema, interruptionDomainSpec } from '@moonweaveai/orsus-experimental-duty'
import { ResidentId } from '@moonweaveai/orsus-experimental-resident/types'
import { createUserModelPlugin, Config as UserModelConfig } from '@moonweaveai/orsus-experimental-user-model'
import { InMemoryMemory } from '../../memory/tests/in-memory-memory.ts'
import { ThoughtId } from '../src/index.ts'
import { createRig, human, middling, NOON, resident, strong } from './harness.ts'

afterEach(() => { vi.useRealTimers() })

describe('inner thoughts reservoir', () => {
  it('ranks thoughts by decayed salience/urgency, evicts lowest on overflow, and prunes expired items', async () => {
    const rig = await createRig({ config: { thoughtReservoirMaxItems: 2 } })

    const low = rig.service.pushThought({
      resident,
      human,
      source: 'dreamer',
      topic: 'Minor typo',
      summary: 'Small typo in old doc',
      salience: 0.3,
      urgency: 0.2,
      confidence: 0.8,
      decayHalfLifeMs: 60_000,
      suppressionReason: 'below-threshold',
    })
    const high = rig.service.pushThought({
      resident,
      human,
      source: 'heartbeat',
      topic: 'Build regression',
      summary: 'Nightly build failed twice',
      salience: 0.95,
      urgency: 0.9,
      confidence: 0.95,
      decayHalfLifeMs: 3_600_000,
    })
    const mid = rig.service.pushThought({
      resident,
      human,
      source: 'hook',
      topic: 'PR ready',
      summary: 'Review comments resolved',
      salience: 0.7,
      urgency: 0.6,
      confidence: 0.9,
      decayHalfLifeMs: 600_000,
    })

    const listed = rig.service.listThoughts({ human })
    expect(listed.map(item => item.id)).toEqual([high.id, mid.id])
    expect(listed.some(item => item.id === low.id)).toBe(false)
    const initialScore = listed[0]?.effectiveScore ?? 0

    await rig.clock.advance(3_600_000)
    const afterHalfLife = rig.service.listThoughts({ human })
    const decayedHigh = afterHalfLife.find(item => item.id === high.id)
    expect(decayedHigh?.effectiveScore ?? 1).toBeLessThan(initialScore * 0.6)

    const consumed = rig.service.consumeEligibleThoughts({ human, minScore: 0.2, limit: 2, ignorePresence: true })
    expect(consumed.map(item => item.id)).toContain(high.id)
    expect(rig.service.listThoughts({ human })).toHaveLength(0)

    rig.service.pushThought({
      resident,
      human,
      source: 'heartbeat',
      topic: 'Short-lived',
      summary: 'Expires quickly',
      salience: 0.6,
      urgency: 0.5,
      confidence: 0.8,
      expiresAt: rig.clock.now().getTime() + 1_000,
    })
    await rig.clock.advance(2_000)
    expect(rig.service.pruneExpiredThoughts()).toBe(1)
  })

  it('promotes and dismisses reservoir thoughts cleanly', async () => {
    const rig = await createRig()
    const thought = rig.service.pushThought({
      resident,
      human,
      source: 'dreamer',
      topic: 'Disk space',
      summary: 'Workspace cache exceeds 8 GB',
      salience: 0.9,
      urgency: 0.85,
      confidence: 0.95,
    })
    const result = await rig.service.promoteThought(thought.id, human)
    expect(result.outcome).toBe('delivered')
    expect(rig.posted).toHaveLength(1)
    expect(rig.service.listThoughts({ human })).toHaveLength(0)

    const thought2 = rig.service.pushThought({
      resident,
      human,
      source: 'dreamer',
      topic: 'Stale note',
      summary: 'Old branch can be deleted',
      salience: 0.4,
      urgency: 0.2,
      confidence: 0.7,
    })
    expect(rig.service.dismissThought(thought2.id)).toBe(true)
    expect(rig.service.dismissThought(ThoughtId('missing-thought'))).toBe(false)
    expect(rig.service.listThoughts({ human })).toHaveLength(0)
  })
})

describe('presence sensing, active hours, busy probes, and digest promotion', () => {
  it('never interrupts mid-keystroke, during environment takeover, outside active hours, or while active under idleOnly', async () => {
    const rig = await createRig()

    rig.service.reportPresence({
      human,
      state: 'active',
      idleSeconds: 0,
      windowVisible: true,
      windowFocused: true,
      typing: true,
      source: 'browser',
    })
    expect(rig.service.canInterruptNow(human)).toMatchObject({ allowed: false, reason: 'user-typing' })
    const heldTyping = await rig.service.notify(strong)
    expect(heldTyping.outcome).toBe('digest')
    expect(heldTyping.reason).toBe('user-typing')

    rig.service.reportPresence({
      human,
      state: 'idle',
      idleSeconds: 120,
      windowVisible: true,
      windowFocused: true,
      typing: false,
      source: 'electron',
    })
    expect(rig.service.isUserIdle(human)).toBe(true)
    expect(rig.service.canInterruptNow(human).allowed).toBe(true)

    const disposeTakeover = rig.service.registerBusyProbe({
      name: 'environment-takeover',
      isBusy: () => true,
    })
    expect(rig.service.isEnvironmentBusy(human)).toEqual({ busy: true, reasons: ['environment-takeover'] })
    expect(rig.service.canInterruptNow(human)).toMatchObject({ allowed: false, reason: 'environment-busy:environment-takeover' })
    disposeTakeover()

    rig.service.setActiveHours(human, { startHour: 14, endHour: 18, timeZone: 'UTC', idleOnly: false })
    expect(rig.service.isWithinActiveHours(human)).toBe(false)
    expect(rig.service.canInterruptNow(human)).toMatchObject({ allowed: false, reason: 'outside-active-hours' })

    rig.service.setActiveHours(human, { startHour: 9, endHour: 18, timeZone: 'UTC', idleOnly: true })
    rig.service.reportPresence({
      human,
      state: 'active',
      idleSeconds: 5,
      windowVisible: true,
      windowFocused: true,
      typing: false,
    })
    expect(rig.service.canInterruptNow(human)).toMatchObject({ allowed: false, reason: 'idle-only-active-user' })

    rig.service.reportPresence({
      human,
      state: 'idle',
      idleSeconds: 180,
      windowVisible: true,
      windowFocused: true,
      typing: false,
    })
    expect(rig.service.canInterruptNow(human).allowed).toBe(true)

    rig.service.reportPresence({
      human,
      state: 'focus',
      idleSeconds: 0,
      windowVisible: true,
      windowFocused: false,
      typing: false,
      fullscreen: true,
      activeApp: 'Keynote',
      source: 'electron',
    })
    expect(rig.service.canInterruptNow(human)).toMatchObject({ allowed: false, reason: 'fullscreen-window' })
  })

  it('enforces hourly caps, dedupeKey deduplication, and exponential backoff after rejections', async () => {
    const rig = await createRig({
      config: {
        dailyInterruptions: 20,
        hourlyInterruptions: 2,
        dedupeWindowMs: 60_000,
        backoffBaseMs: 30_000,
        backoffMaxMs: 120_000,
        sentCost: 0,
      },
    })

    const first = await rig.service.notify({ ...strong, dedupeKey: 'ci:main' })
    expect(first.outcome).toBe('delivered')

    const dup = await rig.service.notify({ ...strong, dedupeKey: 'ci:main' })
    expect(dup).toMatchObject({ outcome: 'dropped', reason: 'duplicate' })

    const second = await rig.service.notify({ ...strong, dedupeKey: 'ci:release' })
    expect(second.outcome).toBe('delivered')

    const capped = await rig.service.notify({ ...strong, dedupeKey: 'ci:third' })
    expect(capped).toMatchObject({ outcome: 'digest', reason: 'hourly-cap' })

    await rig.clock.advance(3_600_000)
    await rig.service.feedback(first.id, 'dismiss')
    const backedOff = await rig.service.notify({ ...strong, urgency: 0.7, dedupeKey: 'ci:after-dismiss' })
    expect(backedOff).toMatchObject({ outcome: 'digest', reason: 'backoff' })

    await rig.clock.advance(35_000)
    const afterBackoff = await rig.service.notify({ ...strong, urgency: 0.7, dedupeKey: 'ci:after-wait' })
    expect(afterBackoff.outcome).toBe('delivered')
  })

  it('promotes and dismisses held digest notifications and emits onChange events', async () => {
    const rig = await createRig()
    const changes = vi.fn()
    const stop = rig.service.onChange(changes)

    const held1 = await rig.service.notify(middling)
    const held2 = await rig.service.notify({ ...middling, title: 'Weekly summary' })
    expect(held1.outcome).toBe('digest')
    expect(held2.outcome).toBe('digest')

    const promoted = await rig.service.promoteDigest(held1.id)
    expect(promoted.outcome).toBe('delivered')
    expect(rig.posted.some(item => item.title === middling.title)).toBe(true)

    const dismissed = await rig.service.dismissDigest(held2.id)
    expect(dismissed.outcome).toBe('dropped')
    expect(dismissed.reason).toBe('dismissed')
    expect(changes).toHaveBeenCalled()
    stop()
  })
})

describe('canonical interrupt gate unification with duty and user-model', () => {
  it('delegates duty InterruptionGate decisions directly to ctx.intervention without duplicating logic', async () => {
    const rig = await createRig()
    const ctx = new Context()
    await mountMemoryStorageDomain(ctx, { media: new MemoryStorageMedia() })
    const dutyDomain = await ctx.storageDomain.open(interruptionDomainSpec)
    const legacyPost = vi.fn(async () => undefined)
    const gate = new InterruptionGate({
      clock: rig.clock,
      domain: dutyDomain,
      config: interruptionConfigSchema({}),
      residentCreatedAt: () => NOON.getTime() - 30 * 86_400_000,
      post: legacyPost,
      canonicalGate: rig.service,
    })

    rig.service.reportPresence({ human, state: 'active', idleSeconds: 0, typing: true })
    const outcome = await gate.submit(
      {
        kind: 'draft',
        to: [human],
        from: { kind: 'agent', resident },
        title: 'Status note',
        body: 'Important update',
      },
      { value: 0.9, urgency: 0.9, confidence: 0.9 },
    )
    expect(outcome.sent).toEqual([])
    expect(outcome.digested).toEqual([human])
    expect(outcome.verdicts[human]?.action).toBe('digest')
    expect(legacyPost).not.toHaveBeenCalled()
    expect(gate.pending(human)).toHaveLength(1)
  })

  it('syncs verified user-model proactive.active-hours and proactive.idle-only preferences into ctx.intervention', async () => {
    const rig = await createRig()
    const clock = createFakeClock(NOON)
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOON)

    const ctx = new Context()
    await ctx.plugin(class extends InMemoryMemory {
      constructor(inner: Context) { super(inner, () => new Date()) }
    })
    await ctx.plugin(createUserModelPlugin({ clock }), UserModelConfig({}))
    const residentView = {
      id: resident,
      charter: { escalation: [{ kind: 'human', principal: human }] },
    }
    ctx.provide('residents', {
      get: (id: string) => (id === resident ? residentView : undefined),
      list: () => [residentView],
      onChange: () => () => {},
    } as never)
    ctx.provide('intervention', rig.service)

    const source = { session: 'ses-1', seq: 1 } as never
    const statedBy = { kind: 'human' as const, principal: human }
    await ctx.userModel.setPreference({
      resident: ResidentId(resident),
      key: 'proactive.active-hours',
      value: '09:00-17:00 UTC',
      statedBy,
      source,
    })
    await ctx.userModel.setPreference({
      resident: ResidentId(resident),
      key: 'proactive.idle-only',
      value: 'true',
      statedBy,
      source,
    })

    await clock.advance(60_000)
    await vi.waitFor(() => {
      expect(rig.service.getActiveHours(human)).toEqual({
        startHour: 9,
        endHour: 17,
        timeZone: 'UTC',
        idleOnly: true,
      })
    })
    await ctx.fiber.dispose()
  })
})
