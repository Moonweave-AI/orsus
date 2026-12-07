/**
 * Bus causal-chain loop detection: similarity, evaluation, freeze, alert, and failure handling.
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentBusService } from '@moonweaveai/cantilune-experimental-agent-bus'
import { EnvelopeId, ThreadId } from '@moonweaveai/cantilune-experimental-agent-bus/types'
import { ResidentId } from '@moonweaveai/cantilune-experimental-resident/types'
import { WatchdogConfigError } from '../src/errors.ts'
import * as root from '../src/index.ts'
import {
  BUS_LOOP_FREEZE_REASON,
  BUS_LOOP_RULE,
  DEFAULT_CONTENT_SIMILARITY_THRESHOLD,
  DEFAULT_LOOP_REPEAT_THRESHOLD,
  DEFAULT_LOOP_WINDOW_MINUTES,
  WATCHDOG_BUS_FREEZE_ACTOR,
  busLoopMemberKey,
  evaluateBusCausalLoop,
  installBusLoopDetector,
  resolveBusLoopDetectorOptions,
  tokenCosineSimilarity,
  type BusLoopBus,
  type BusLoopContext,
  type BusLoopDetectorOptions,
  type BusLoopEnvelope,
  type BusLoopFailure,
  type BusLoopMember,
  type BusLoopThread,
  type BusLoopWatchdog,
} from '../src/loops.ts'

const agentA: BusLoopMember = { kind: 'agent', resident: ResidentId('a') }
const agentB: BusLoopMember = { kind: 'agent', resident: ResidentId('b') }
const human: BusLoopMember = { kind: 'human', principal: 'ada' }
const T1 = ThreadId('thread-1')
const E = EnvelopeId

/** The Host service must stay assignable to the detector's bus view. */
export function busView(bus: AgentBusService): BusLoopBus {
  return bus
}

afterEach(() => {
  vi.restoreAllMocks()
})

function openThread(id: ThreadId = T1): BusLoopThread {
  return { id, state: 'open', participants: [agentA, agentB], starter: agentA }
}

const exactMatch = (left: string, right: string): number => left === right ? 1 : 0

function resolved(overrides: Partial<BusLoopDetectorOptions> = {}) {
  return resolveBusLoopDetectorOptions({
    report: () => undefined,
    loopRepeatThreshold: 3,
    windowMinutes: 15,
    contentSimilarity: exactMatch,
    ...overrides,
  })
}

function envelope(partial: Partial<Omit<BusLoopEnvelope, 'id'>> & { readonly id: string }): BusLoopEnvelope {
  const { id, causedBy, ...rest } = partial
  return {
    threadId: T1,
    from: agentA,
    content: 'ping status please',
    createdAt: 1_000,
    ...rest,
    id: EnvelopeId(id),
    ...(causedBy === undefined ? {} : { causedBy }),
  }
}

class FakeBus implements BusLoopBus {
  readonly threads = new Map<ThreadId, BusLoopThread>()
  readonly envelopes = new Map<ThreadId, BusLoopEnvelope[]>()
  readonly listeners = new Set<(item: BusLoopEnvelope) => void>()
  readonly frozen: { threadId: ThreadId; reason: string; actor: BusLoopMember }[] = []
  reads = 0
  threadImpl?: ((threadId: ThreadId) => BusLoopThread | undefined) | undefined
  readImpl?: (() => { envelopes: readonly BusLoopEnvelope[] }) | undefined
  freezeImpl?: (() => Promise<unknown>) | undefined

  onEnvelope(listener: (item: BusLoopEnvelope) => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  async freeze(threadId: ThreadId, reason: string, actor: BusLoopMember): Promise<unknown> {
    if (this.freezeImpl !== undefined) return this.freezeImpl()
    this.frozen.push({ threadId, reason, actor })
    const thread = this.threads.get(threadId)
    if (thread !== undefined) this.threads.set(threadId, { ...thread, state: 'frozen' })
    return { state: 'frozen' }
  }

  thread(threadId: ThreadId): BusLoopThread | undefined {
    if (this.threadImpl !== undefined) return this.threadImpl(threadId)
    return this.threads.get(threadId)
  }

  read(threadId: ThreadId, _reader: BusLoopMember): { readonly envelopes: readonly BusLoopEnvelope[] } {
    this.reads += 1
    if (this.readImpl !== undefined) return this.readImpl()
    return { envelopes: this.envelopes.get(threadId) ?? [] }
  }

  deliver(item: BusLoopEnvelope): void {
    const list = this.envelopes.get(item.threadId) ?? []
    list.push(item)
    this.envelopes.set(item.threadId, list)
    for (const listener of this.listeners) listener(item)
  }
}

function host(bus: FakeBus, watchdog?: BusLoopWatchdog, extra: Partial<BusLoopDetectorOptions> = {}) {
  const failures: BusLoopFailure[] = []
  const ctx: BusLoopContext = {
    agentBus: bus,
    watchdog,
    effect: factory => factory(),
  }
  const detector = installBusLoopDetector(ctx, {
    loopRepeatThreshold: 3,
    contentSimilarity: exactMatch,
    report: (failure) => { failures.push(failure) },
    ...extra,
  })
  return { detector, failures }
}

function pingPong(count: number, content = 'ping status please', start = 0): BusLoopEnvelope[] {
  const items: BusLoopEnvelope[] = []
  for (let index = start; index < start + count; index++) {
    items.push(envelope({
      id: `e${index + 1}`,
      from: index % 2 === 0 ? agentA : agentB,
      content,
      causedBy: index === 0 ? undefined : EnvelopeId(`e${index}`),
      createdAt: 10_000 + index * 1_000,
    }))
  }
  return items
}

function onThread(items: readonly BusLoopEnvelope[], threadId: ThreadId, prefix: string): BusLoopEnvelope[] {
  return items.map(item => ({
    ...item,
    threadId,
    id: EnvelopeId(`${prefix}${item.id}`),
    ...(item.causedBy === undefined ? {} : { causedBy: EnvelopeId(`${prefix}${item.causedBy}`) }),
  }))
}

function deliverAll(bus: FakeBus, items: readonly BusLoopEnvelope[]): void {
  for (const item of items) bus.deliver(item)
}

describe('tokenCosineSimilarity', () => {
  it('scores identical, empty, disjoint, and overlapping bodies', () => {
    expect(tokenCosineSimilarity('same body', 'same body')).toBe(1)
    expect(tokenCosineSimilarity('', '')).toBe(1)
    expect(tokenCosineSimilarity('', 'hello')).toBe(0)
    expect(tokenCosineSimilarity('   ', '\t')).toBe(1)
    expect(tokenCosineSimilarity('alpha', 'omega')).toBeLessThan(0.2)
    expect(tokenCosineSimilarity('the status is green', 'the status is green today'))
      .toBeGreaterThan(DEFAULT_CONTENT_SIMILARITY_THRESHOLD)
    expect(tokenCosineSimilarity('ab', 'ab')).toBe(1)
    expect(tokenCosineSimilarity('a', 'b')).toBe(0)
    expect(tokenCosineSimilarity('ab', 'ac')).toBe(0)
    expect(tokenCosineSimilarity('你好世界', '你好世界')).toBe(1)
  })
})

describe('busLoopMemberKey', () => {
  it('keys residents and humans and rejects an unknown kind', () => {
    expect(busLoopMemberKey(agentA)).toBe('agent:a')
    expect(busLoopMemberKey(human)).toBe('human:ada')
    expect(() => { Reflect.apply(busLoopMemberKey, undefined, [{ kind: 'ghost' }]) })
      .toThrow(/BusLoopMember.kind/)
  })
})

describe('package export', () => {
  it('exposes the installer from the package root', () => {
    expect(root.installBusLoopDetector).toBe(installBusLoopDetector)
    expect(root.evaluateBusCausalLoop).toBe(evaluateBusCausalLoop)
  })
})

describe('resolveBusLoopDetectorOptions', () => {
  it('applies defaults and rejects out-of-range tunables', () => {
    const report = () => undefined
    const defaults = resolveBusLoopDetectorOptions({ report })
    expect(defaults.loopRepeatThreshold).toBe(DEFAULT_LOOP_REPEAT_THRESHOLD)
    expect(defaults.windowMs).toBe(DEFAULT_LOOP_WINDOW_MINUTES * 60_000)
    expect(defaults.similarityThreshold).toBe(DEFAULT_CONTENT_SIMILARITY_THRESHOLD)
    expect(defaults.freezeActor).toEqual(WATCHDOG_BUS_FREEZE_ACTOR)
    expect(defaults.report).toBe(report)
    expect(defaults.contentSimilarity('same text here', 'same text here')).toBe(1)
    const bad = (overrides: Partial<BusLoopDetectorOptions>) => () => resolveBusLoopDetectorOptions({ report, ...overrides })
    expect(bad({ loopRepeatThreshold: 1 })).toThrow(WatchdogConfigError)
    expect(bad({ windowMinutes: 0 })).toThrow(WatchdogConfigError)
    expect(bad({ minContentLength: 0 })).toThrow(WatchdogConfigError)
    expect(bad({ maxChainEnvelopes: 3 })).toThrow(WatchdogConfigError)
    expect(bad({ failureBackoffSeconds: 0 })).toThrow(WatchdogConfigError)
    expect(bad({ maxTrackedThreads: 0 })).toThrow(WatchdogConfigError)
    expect(bad({ similarityThreshold: 0 })).toThrow(WatchdogConfigError)
    expect(bad({ similarityThreshold: 1.1 })).toThrow(WatchdogConfigError)
    expect(bad({ similarityThreshold: Number.NaN })).toThrow(WatchdogConfigError)
    expect(bad({ windowMinutes: 1.5 })).toThrow(WatchdogConfigError)
    expect(bad({ similarityThreshold: Number.POSITIVE_INFINITY })).toThrow(WatchdogConfigError)
    expect(resolveBusLoopDetectorOptions({ report, similarityThreshold: 1 }).similarityThreshold).toBe(1)
    expect(resolveBusLoopDetectorOptions({ report, freezeActor: human }).freezeActor).toEqual(human)
    expect(resolveBusLoopDetectorOptions({ report, failureBackoffSeconds: 2 }).failureBackoffMs).toBe(2_000)
  })

  it('fails loud when a custom similarity returns NaN or a value outside [0, 1]', () => {
    for (const value of [Number.NaN, -0.1, 1.5, Number.POSITIVE_INFINITY]) {
      const options = resolveBusLoopDetectorOptions({ report: () => undefined, contentSimilarity: () => value })
      expect(() => options.contentSimilarity('a', 'b')).toThrow(WatchdogConfigError)
    }
    const ok = resolveBusLoopDetectorOptions({ report: () => undefined, contentSimilarity: () => 0.5 })
    expect(ok.contentSimilarity('a', 'b')).toBe(0.5)
  })
})

describe('evaluateBusCausalLoop', () => {
  it('trips when a causal chain repeats similar content loopRepeatThreshold times', () => {
    const verdict = evaluateBusCausalLoop(openThread(), pingPong(3), E('e3'), resolved())
    expect(verdict.triggered).toBe(true)
    expect(verdict.rule).toBe(BUS_LOOP_RULE)
    expect(verdict.action).toBe('freeze-thread')
    expect(verdict.evidence.count).toBe(3)
    expect(verdict.evidence.similarEnvelopeIds).toEqual(['e1', 'e2', 'e3'])
    expect(verdict.evidence.participantSet).toEqual(['agent:a', 'agent:b'])
    expect(verdict.evidence.lastSimilarity).toBe(1)
  })

  it('reports only the senders in the loop as the participant set', () => {
    const items = [
      envelope({ id: 'e1', from: agentA, createdAt: 1_000 }),
      envelope({ id: 'e2', from: agentA, causedBy: E('e1'), createdAt: 2_000 }),
      envelope({ id: 'e3', from: agentA, causedBy: E('e2'), createdAt: 3_000 }),
    ]
    const verdict = evaluateBusCausalLoop(openThread(), items, E('e3'), resolved())
    expect(verdict.evidence.participantSet).toEqual(['agent:a'])
  })

  it('does not trip below the threshold or off the causal chain', () => {
    expect(evaluateBusCausalLoop(openThread(), pingPong(2), E('e2'), resolved()).triggered).toBe(false)
    const sibling = [
      ...pingPong(3),
      envelope({ id: 'orphan', from: agentA, content: 'ping status please', createdAt: 20_000 }),
    ]
    const orphan = evaluateBusCausalLoop(openThread(), sibling, E('orphan'), resolved())
    expect(orphan.triggered).toBe(false)
    expect(orphan.evidence.lastSimilarity).toBeNull()
    expect(orphan.evidence.count).toBe(0)
    expect(orphan.evidence.participantSet).toEqual([])
  })

  it('keeps counting through one dissimilar envelope in the middle of the chain', () => {
    const items = [
      envelope({ id: 'e1', createdAt: 1_000 }),
      envelope({ id: 'e2', from: agentB, causedBy: E('e1'), createdAt: 2_000 }),
      envelope({ id: 'e3', content: 'something entirely different', causedBy: E('e2'), createdAt: 3_000 }),
      envelope({ id: 'e4', from: agentB, causedBy: E('e3'), createdAt: 4_000 }),
      envelope({ id: 'e5', causedBy: E('e4'), createdAt: 5_000 }),
    ]
    const verdict = evaluateBusCausalLoop(openThread(), items, E('e5'), resolved({ loopRepeatThreshold: 4 }))
    expect(verdict.triggered).toBe(true)
    expect(verdict.evidence.similarEnvelopeIds).toEqual(['e1', 'e2', 'e4', 'e5'])
    expect(verdict.evidence.count).toBe(4)
    const lone = evaluateBusCausalLoop(openThread(), items.slice(0, 3), E('e3'), resolved())
    expect(lone.triggered).toBe(false)
    expect(lone.evidence.lastSimilarity).toBe(0)
  })

  it('trips an alternating loop where each sender varies its wording', () => {
    const items = [
      envelope({ id: 'e1', from: agentA, content: 'please send the latest project status update now', createdAt: 1_000 }),
      envelope({ id: 'e2', from: agentB, content: 'the build is blocked waiting on the review approval', causedBy: E('e1'), createdAt: 2_000 }),
      envelope({ id: 'e3', from: agentA, content: 'please send the latest project status update today', causedBy: E('e2'), createdAt: 3_000 }),
      envelope({ id: 'e4', from: agentB, content: 'the build is blocked still waiting on the review approval', causedBy: E('e3'), createdAt: 4_000 }),
    ]
    const options = resolveBusLoopDetectorOptions({ report: () => undefined, loopRepeatThreshold: 4 })
    const verdict = evaluateBusCausalLoop(openThread(), items, E('e4'), options)
    expect(verdict.triggered).toBe(true)
    expect(verdict.evidence.count).toBe(4)
    expect(verdict.evidence.participantSet).toEqual(['agent:a', 'agent:b'])
    expect(verdict.evidence.lastSimilarity).toBeGreaterThanOrEqual(DEFAULT_CONTENT_SIMILARITY_THRESHOLD)
    expect(evaluateBusCausalLoop(openThread(), items, E('e4'), resolveBusLoopDetectorOptions({
      report: () => undefined,
      loopRepeatThreshold: 4,
      minContentLength: 200,
    })).triggered).toBe(false)
  })

  it('ignores unrelated bodies and bodies shorter than minContentLength', () => {
    const unrelated = [
      envelope({ id: 'e1', from: agentA, content: 'the reactor is stable and all checks passed', createdAt: 1_000 }),
      envelope({ id: 'e2', from: agentB, content: 'please file the expense report for travel', causedBy: E('e1'), createdAt: 2_000 }),
      envelope({ id: 'e3', from: agentA, content: 'schedule the all-hands meeting for friday', causedBy: E('e2'), createdAt: 3_000 }),
    ]
    const defaults = resolveBusLoopDetectorOptions({ report: () => undefined, loopRepeatThreshold: 3 })
    expect(evaluateBusCausalLoop(openThread(), unrelated, E('e3'), defaults).triggered).toBe(false)

    const shortItems = pingPong(4, 'ok thanks')
    const verdict = evaluateBusCausalLoop(openThread(), shortItems, E('e4'), resolved())
    expect(verdict.triggered).toBe(false)
    expect(verdict.evidence.count).toBe(0)
    expect(verdict.evidence.lastSimilarity).toBeNull()
    expect(evaluateBusCausalLoop(openThread(), shortItems, E('e4'), resolved({ minContentLength: 5 })).triggered).toBe(true)
  })

  it('ignores envelopes outside the window, other threads, missing tips, and non-open threads', () => {
    const old = pingPong(2).map(item => ({ ...item, createdAt: item.createdAt - 20 * 60_000 }))
    const tip = envelope({ id: 'e3', from: agentA, causedBy: E('e2'), createdAt: 10_000 })
    expect(evaluateBusCausalLoop(openThread(), [...old, tip], E('e3'), resolved()).triggered).toBe(false)

    const other = envelope({ id: 'x', threadId: ThreadId('other') })
    expect(evaluateBusCausalLoop(openThread(), [other, ...pingPong(3)], E('e3'), resolved()).triggered).toBe(true)
    expect(evaluateBusCausalLoop(openThread(), pingPong(3), E('missing'), resolved()).triggered).toBe(false)
    expect(evaluateBusCausalLoop({ ...openThread(), state: 'frozen' }, pingPong(3), E('e3'), resolved()).triggered).toBe(false)
    expect(evaluateBusCausalLoop({ ...openThread(), state: 'closed' }, pingPong(3), E('e3'), resolved()).triggered).toBe(false)
  })

  it('ignores envelopes at or before notBefore and caps the compared chain', () => {
    const items = pingPong(5)
    expect(evaluateBusCausalLoop(openThread(), items, E('e5'), resolved(), 11_000).evidence.count).toBe(3)
    expect(evaluateBusCausalLoop(openThread(), items, E('e5'), resolved(), 12_000).triggered).toBe(false)
    const capped = evaluateBusCausalLoop(openThread(), items, E('e5'), resolved({ maxChainEnvelopes: 3 }))
    expect(capped.evidence.similarEnvelopeIds).toEqual(['e3', 'e4', 'e5'])
  })

  it('breaks a causedBy cycle and rejects an unknown thread state', () => {
    const cyclic = [
      envelope({ id: 'e1', causedBy: E('e2'), createdAt: 1_000 }),
      envelope({ id: 'e2', from: agentB, causedBy: E('e1'), createdAt: 2_000 }),
    ]
    expect(evaluateBusCausalLoop(openThread(), cyclic, E('e2'), resolved({ loopRepeatThreshold: 2 })).triggered).toBe(true)
    expect(() => {
      Reflect.apply(evaluateBusCausalLoop, undefined, [
        { ...openThread(), state: 'bogus' },
        pingPong(3),
        E('e3'),
        resolved(),
      ])
    }).toThrow(/BusLoopThread.state/)
  })

  it('propagates an invalid custom similarity result', () => {
    expect(() => evaluateBusCausalLoop(openThread(), pingPong(3), E('e3'), resolved({ contentSimilarity: () => Number.NaN })))
      .toThrow(WatchdogConfigError)
  })
})

describe('installBusLoopDetector', () => {
  it('rejects invalid tunables before attaching a listener', () => {
    const bus = new FakeBus()
    expect(() => installBusLoopDetector({
      agentBus: bus,
      effect: factory => factory(),
    }, { report: () => undefined, loopRepeatThreshold: 1 })).toThrow(WatchdogConfigError)
    expect(bus.listeners.size).toBe(0)
  })

  it('freezes the bus thread and posts a watchdog alert', async () => {
    const bus = new FakeBus()
    bus.threads.set(T1, openThread())
    const alerts: unknown[] = []
    const records: unknown[] = []
    const watchdog: BusLoopWatchdog = {
      freezeThread: async (params) => { records.push(params) },
      notify: async (params) => { alerts.push(params) },
    }
    const { detector, failures } = host(bus, watchdog)
    deliverAll(bus, pingPong(3))
    await detector.idle()
    expect(bus.frozen).toEqual([{ threadId: T1, reason: BUS_LOOP_FREEZE_REASON, actor: WATCHDOG_BUS_FREEZE_ACTOR }])
    expect(records).toEqual([{ threadId: T1, reason: BUS_LOOP_FREEZE_REASON }])
    expect(alerts).toEqual([{
      item: {
        title: 'Bus causal loop frozen',
        body: 'Thread thread-1: 3 similar envelopes among agent:a, agent:b; the detector froze it.',
        kind: 'alert',
        rule: BUS_LOOP_RULE,
        action: 'freeze-thread',
        target: T1,
        evidence: {
          count: 3,
          threshold: 3,
          participantSet: ['agent:a', 'agent:b'],
          similarEnvelopeIds: ['e1', 'e2', 'e3'],
        },
      },
    }])
    bus.deliver(envelope({ id: 'e4', from: agentB, causedBy: E('e3'), createdAt: 14_000 }))
    await detector.idle()
    expect(bus.frozen).toHaveLength(1)
    expect(failures).toEqual([])
    detector.dispose()
    detector.dispose()
    bus.deliver(envelope({ id: 'e5', threadId: ThreadId('thread-2'), causedBy: E('e4') }))
    await detector.idle()
    expect(bus.frozen).toHaveLength(1)
  })

  it('freezes without a watchdog or freezeThread, skips unknown threads and root envelopes', async () => {
    const bus = new FakeBus()
    bus.threads.set(T1, openThread())
    const { detector, failures } = host(bus)
    bus.deliver(envelope({ id: 'lone', threadId: ThreadId('ghost'), causedBy: E('none') }))
    bus.deliver(envelope({ id: 'root', createdAt: 500 }))
    expect(bus.reads).toBe(0)
    deliverAll(bus, pingPong(3))
    await detector.idle()
    expect(bus.frozen).toHaveLength(1)
    const alerts: unknown[] = []
    const second = new FakeBus()
    second.threads.set(T1, openThread())
    const withoutRecord = host(second, { notify: async (params) => { alerts.push(params) } })
    deliverAll(second, pingPong(3))
    await withoutRecord.detector.idle()
    expect(alerts).toHaveLength(1)
    expect(failures).toEqual([])
  })

  it('reports a thread lookup failure once and backs off without re-reading', async () => {
    const bus = new FakeBus()
    const boom = new Error('thread lookup')
    bus.threadImpl = () => { throw boom }
    const { detector, failures } = host(bus, undefined, { failureBackoffSeconds: 60 })
    bus.deliver(envelope({ id: 'a', causedBy: E('z'), createdAt: 1_000 }))
    bus.deliver(envelope({ id: 'b', causedBy: E('a'), createdAt: 2_000 }))
    await detector.idle()
    expect(failures).toHaveLength(1)
    expect(failures[0]).toMatchObject({ stage: 'thread', threadId: T1, error: boom })
    bus.deliver(envelope({ id: 'c', causedBy: E('b'), createdAt: 62_000 }))
    await detector.idle()
    expect(failures).toHaveLength(2)
  })

  it('reports read and evaluation failures with their stage', async () => {
    const read = new FakeBus()
    read.threads.set(T1, openThread())
    read.readImpl = () => { throw new Error('read lookup') }
    const readHost = host(read)
    read.deliver(envelope({ id: 'r', causedBy: E('q') }))
    await readHost.detector.idle()
    expect(readHost.failures.map(f => f.stage)).toEqual(['read'])

    const evaluate = new FakeBus()
    evaluate.threads.set(T1, openThread())
    const evaluateHost = host(evaluate, undefined, { contentSimilarity: () => Number.NaN })
    deliverAll(evaluate, pingPong(3))
    await evaluateHost.detector.idle()
    expect(evaluateHost.failures.map(f => f.stage)).toEqual(['evaluate'])
    expect(evaluateHost.failures[0]!.error).toBeInstanceOf(WatchdogConfigError)
  })

  it('reports a refused freeze, keeps the thread open, and does not re-run until the backoff passes', async () => {
    const bus = new FakeBus()
    bus.threads.set(T1, openThread())
    const forbidden = Object.assign(new Error('freeze-forbidden'), { code: 'freeze-forbidden' })
    bus.freezeImpl = async () => { throw forbidden }
    const alerts: unknown[] = []
    const { detector, failures } = host(bus, { notify: async (p) => { alerts.push(p) } }, { failureBackoffSeconds: 60 })
    deliverAll(bus, pingPong(3))
    await detector.idle()
    expect(failures).toHaveLength(1)
    expect(failures[0]).toMatchObject({ stage: 'freeze', threadId: T1, error: forbidden })
    expect(failures[0]!.outcome).toContain('still open')
    expect(alerts).toEqual([])
    const reads = bus.reads
    for (let index = 3; index < 8; index++) {
      bus.deliver(envelope({ id: `e${index + 1}`, causedBy: E(`e${index}`), createdAt: 10_000 + index * 1_000 }))
    }
    await detector.idle()
    expect(bus.reads).toBe(reads)
    expect(failures).toHaveLength(1)
    bus.freezeImpl = undefined
    bus.deliver(envelope({ id: 'e9', causedBy: E('e8'), createdAt: 80_000 }))
    await detector.idle()
    expect(bus.frozen).toHaveLength(1)
    expect(alerts).toHaveLength(1)
    expect(failures).toHaveLength(1)
  })

  it('alerts with an accurate title when the bus reports the thread frozen or closed', async () => {
    const bus = new FakeBus()
    bus.threads.set(T1, openThread())
    bus.threads.set(ThreadId('thread-2'), openThread(ThreadId('thread-2')))
    const titles: string[] = []
    const { detector, failures } = host(bus, { notify: async (p) => { titles.push(p.item.title) } })
    bus.freezeImpl = async () => { throw Object.assign(new Error('frozen'), { code: 'thread-frozen' }) }
    deliverAll(bus, pingPong(3))
    await detector.idle()
    bus.freezeImpl = async () => { throw Object.assign(new Error('closed'), { code: 'thread-closed' }) }
    deliverAll(bus, onThread(pingPong(3), ThreadId('thread-2'), 'n'))
    await detector.idle()
    expect(titles).toEqual(['Bus causal loop on a frozen thread', 'Bus causal loop on a closed thread'])
    expect(failures).toEqual([])
  })

  it('treats non-object and code-less freeze rejections as refusals', async () => {
    for (const thrown of ['nope', null, { message: 'x' }, { code: 'other' }]) {
      const bus = new FakeBus()
      bus.threads.set(T1, openThread())
      bus.freezeImpl = async () => { throw thrown }
      const { detector, failures } = host(bus)
      deliverAll(bus, pingPong(3))
      await detector.idle()
      expect(failures.map(f => f.stage)).toEqual(['freeze'])
      expect(failures[0]!.error).toBe(thrown)
    }
  })

  it('still alerts when the freeze record fails, and reports each failure', async () => {
    const bus = new FakeBus()
    bus.threads.set(T1, openThread())
    const recordError = new Error('freezeThread boom')
    const alerts: unknown[] = []
    const { detector, failures } = host(bus, {
      freezeThread: async () => { throw recordError },
      notify: async (p) => { alerts.push(p) },
    })
    deliverAll(bus, pingPong(3))
    await detector.idle()
    expect(bus.frozen).toHaveLength(1)
    expect(alerts).toHaveLength(1)
    expect(failures).toHaveLength(1)
    expect(failures[0]).toMatchObject({ stage: 'record', error: recordError })
  })

  it('reports an unknown alert state after a notify failure and does not retry it', async () => {
    const bus = new FakeBus()
    bus.threads.set(T1, openThread())
    const notifyError = new Error('notify boom')
    let notifies = 0
    const { detector, failures } = host(bus, { notify: async () => { notifies += 1; throw notifyError } })
    deliverAll(bus, pingPong(3))
    bus.deliver(envelope({ id: 'e4', from: agentB, causedBy: E('e3'), createdAt: 14_000 }))
    await detector.idle()
    expect(notifies).toBe(1)
    expect(failures).toHaveLength(1)
    expect(failures[0]).toMatchObject({ stage: 'notify', error: notifyError })
    expect(failures[0]!.outcome).toContain('unknown')
  })

  it('does not freeze twice while a freeze is in flight', async () => {
    const bus = new FakeBus()
    bus.threads.set(T1, openThread())
    let release: () => void = () => undefined
    bus.freezeImpl = () => new Promise((resolve) => { release = () => { resolve(undefined) } })
    const alerts: unknown[] = []
    const { detector } = host(bus, { notify: async (p) => { alerts.push(p) } })
    deliverAll(bus, pingPong(3))
    bus.deliver(envelope({ id: 'e4', from: agentB, causedBy: E('e3'), createdAt: 14_000 }))
    const reads = bus.reads
    release()
    await detector.idle()
    expect(bus.reads).toBe(reads)
    expect(alerts).toHaveLength(1)
  })

  it('clears a failure backoff once the thread is seen frozen or the check succeeds', async () => {
    const bus = new FakeBus()
    bus.threads.set(T1, openThread())
    const { detector, failures } = host(bus, undefined, { failureBackoffSeconds: 600 })
    bus.readImpl = () => { throw new Error('read lookup') }
    bus.deliver(envelope({ id: 'a', causedBy: E('z'), createdAt: 1_000 }))
    await detector.idle()
    bus.readImpl = undefined
    bus.threads.set(T1, { ...openThread(), state: 'frozen' })
    bus.deliver(envelope({ id: 'b', causedBy: E('a'), createdAt: 700_000 }))
    await detector.idle()
    bus.threads.set(T1, openThread())
    bus.deliver(envelope({ id: 'c', causedBy: E('b'), createdAt: 701_000 }))
    await detector.idle()
    expect(failures).toHaveLength(1)
    expect(bus.reads).toBe(2)
  })

  it('detects a resumed loop after the thread is unfrozen without ignoring it forever', async () => {
    const bus = new FakeBus()
    bus.threads.set(T1, openThread())
    const { detector, failures } = host(bus)
    deliverAll(bus, pingPong(3))
    await detector.idle()
    expect(bus.frozen).toHaveLength(1)
    bus.threads.set(T1, openThread())
    const resumed = pingPong(6).slice(3)
    bus.deliver(resumed[0]!)
    bus.deliver(resumed[1]!)
    await detector.idle()
    expect(bus.frozen).toHaveLength(1)
    bus.deliver(resumed[2]!)
    await detector.idle()
    expect(bus.frozen).toHaveLength(2)
    expect(failures).toEqual([])
  })

  it('bounds the remembered threads', async () => {
    const bus = new FakeBus()
    const { detector } = host(bus, undefined, { maxTrackedThreads: 1 })
    for (const name of ['t-a', 't-b']) {
      const id = ThreadId(name)
      bus.threads.set(id, openThread(id))
      deliverAll(bus, onThread(pingPong(3), id, `${name}-`))
      await detector.idle()
    }
    expect(bus.frozen.map(item => item.threadId)).toEqual(['t-a', 't-b'])
    bus.threads.set(ThreadId('t-a'), openThread(ThreadId('t-a')))
    const again = onThread(pingPong(4), ThreadId('t-a'), 't-a-')
    bus.deliver(again[3]!)
    await detector.idle()
    expect(bus.frozen).toHaveLength(3)
  })
  it('keeps running when report throws at the freeze, record, and notify stages', async () => {
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    const throwing = (): void => { throw new Error('sink down') }

    const freeze = new FakeBus()
    freeze.threads.set(T1, openThread())
    freeze.freezeImpl = async () => { throw new Error('freeze boom') }
    const freezeHost = host(freeze, undefined, { report: throwing })
    deliverAll(freeze, pingPong(3))
    await expect(freezeHost.detector.idle()).resolves.toBeUndefined()

    const record = new FakeBus()
    record.threads.set(T1, openThread())
    const alerts: unknown[] = []
    const recordHost = host(record, {
      freezeThread: async () => { throw new Error('record boom') },
      notify: async (p) => { alerts.push(p) },
    }, { report: throwing })
    deliverAll(record, pingPong(3))
    await expect(recordHost.detector.idle()).resolves.toBeUndefined()
    expect(alerts).toHaveLength(1)

    const notify = new FakeBus()
    notify.threads.set(T1, openThread())
    const notifyHost = host(notify, { notify: async () => { throw new Error('notify boom') } }, { report: throwing })
    deliverAll(notify, pingPong(3))
    await expect(notifyHost.detector.idle()).resolves.toBeUndefined()

    const written = stderr.mock.calls.map(call => String(call[0]))
    expect(written).toHaveLength(3)
    expect(written[0]).toContain('freeze failure')
    expect(written[1]).toContain('record failure')
    expect(written[2]).toContain('notify failure')
  })
})
