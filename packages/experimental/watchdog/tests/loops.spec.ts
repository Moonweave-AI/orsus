/**
 * Bus causal-chain loop detection: similarity, evaluation, freeze, and alert.
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { WatchdogConfigError } from '../src/errors.ts'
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
  type BusLoopEnvelope,
  type BusLoopMember,
  type BusLoopThread,
  type BusLoopWatchdog,
} from '../src/loops.ts'

const agentA: BusLoopMember = { kind: 'agent', resident: 'a' }
const agentB: BusLoopMember = { kind: 'agent', resident: 'b' }
const human: BusLoopMember = { kind: 'human', principal: 'ada' }

afterEach(() => {
  vi.restoreAllMocks()
})

function openThread(id = 'thread-1'): BusLoopThread {
  return { id, state: 'open', participants: [agentA, agentB], starter: agentA }
}

function resolved(overrides: Parameters<typeof resolveBusLoopDetectorOptions>[0] = {}) {
  return resolveBusLoopDetectorOptions({
    loopRepeatThreshold: 3,
    windowMinutes: 15,
    contentSimilarity: (left, right) => left === right ? 1 : 0,
    ...overrides,
  })
}

function envelope(partial: Partial<BusLoopEnvelope> & Pick<BusLoopEnvelope, 'id'>): BusLoopEnvelope {
  return {
    threadId: 'thread-1',
    from: agentA,
    content: 'ping status please',
    createdAt: 1_000,
    ...partial,
  }
}

class FakeBus implements BusLoopBus {
  readonly threads = new Map<string, BusLoopThread>()
  readonly envelopes = new Map<string, BusLoopEnvelope[]>()
  readonly listeners = new Set<(item: BusLoopEnvelope) => void>()
  readonly frozen: { threadId: string; reason: string; actor: BusLoopMember }[] = []
  threadImpl?: (threadId: string) => BusLoopThread | undefined
  readImpl?: () => { envelopes: readonly BusLoopEnvelope[] }
  freezeImpl?: () => Promise<unknown>

  onEnvelope(listener: (item: BusLoopEnvelope) => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  async freeze(threadId: string, reason: string, actor: BusLoopMember): Promise<unknown> {
    if (this.freezeImpl !== undefined) return this.freezeImpl()
    this.frozen.push({ threadId, reason, actor })
    const thread = this.threads.get(threadId)
    if (thread !== undefined) this.threads.set(threadId, { ...thread, state: 'frozen' })
    return { state: 'frozen' }
  }

  thread(threadId: string): BusLoopThread | undefined {
    if (this.threadImpl !== undefined) return this.threadImpl(threadId)
    return this.threads.get(threadId)
  }

  read(threadId: string, _reader: BusLoopMember): { readonly envelopes: readonly BusLoopEnvelope[] } {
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

function host(bus: FakeBus, watchdog?: BusLoopWatchdog, report?: (error: unknown) => void) {
  const ctx: BusLoopContext = {
    agentBus: bus,
    watchdog,
    effect: factory => factory(),
  }
  return installBusLoopDetector(ctx, {
    loopRepeatThreshold: 3,
    contentSimilarity: (left, right) => left === right ? 1 : 0,
    report,
  })
}

function pingPong(count: number, content = 'ping status please'): BusLoopEnvelope[] {
  const items: BusLoopEnvelope[] = []
  for (let index = 0; index < count; index++) {
    items.push(envelope({
      id: `e${index + 1}`,
      from: index % 2 === 0 ? agentA : agentB,
      content,
      causedBy: index === 0 ? undefined : `e${index}`,
      createdAt: 10_000 + index * 1_000,
    }))
  }
  return items
}

function onThread(items: readonly BusLoopEnvelope[], threadId: string, prefix: string): BusLoopEnvelope[] {
  return items.map(item => ({
    ...item,
    threadId,
    id: `${prefix}${item.id}`,
    causedBy: item.causedBy === undefined ? undefined : `${prefix}${item.causedBy}`,
  }))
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
    expect(() => busLoopMemberKey({ kind: 'ghost' } as BusLoopMember))
      .toThrow(/BusLoopMember.kind/)
  })
})

describe('resolveBusLoopDetectorOptions', () => {
  it('applies defaults and rejects out-of-range tunables', () => {
    const defaults = resolveBusLoopDetectorOptions()
    expect(defaults.loopRepeatThreshold).toBe(DEFAULT_LOOP_REPEAT_THRESHOLD)
    expect(defaults.windowMs).toBe(DEFAULT_LOOP_WINDOW_MINUTES * 60_000)
    expect(defaults.similarityThreshold).toBe(DEFAULT_CONTENT_SIMILARITY_THRESHOLD)
    expect(defaults.freezeActor).toEqual(WATCHDOG_BUS_FREEZE_ACTOR)
    expect(() => resolveBusLoopDetectorOptions({ loopRepeatThreshold: 1 })).toThrow(WatchdogConfigError)
    expect(() => resolveBusLoopDetectorOptions({ windowMinutes: 0 })).toThrow(WatchdogConfigError)
    expect(() => resolveBusLoopDetectorOptions({ similarityThreshold: 0 })).toThrow(WatchdogConfigError)
    expect(() => resolveBusLoopDetectorOptions({ similarityThreshold: 1.1 })).toThrow(WatchdogConfigError)
    expect(() => resolveBusLoopDetectorOptions({ similarityThreshold: Number.NaN })).toThrow(WatchdogConfigError)
    expect(resolveBusLoopDetectorOptions({ similarityThreshold: 1 }).similarityThreshold).toBe(1)
    expect(resolveBusLoopDetectorOptions({ freezeActor: human }).freezeActor).toEqual(human)
    expect(() => resolveBusLoopDetectorOptions({ windowMinutes: 1.5 })).toThrow(WatchdogConfigError)
    expect(() => resolveBusLoopDetectorOptions({ similarityThreshold: Number.POSITIVE_INFINITY })).toThrow(WatchdogConfigError)
    defaults.report(new Error('unused'))
  })
})

describe('evaluateBusCausalLoop', () => {
  it('trips when a causal chain repeats similar content loopRepeatThreshold times', () => {
    const items = pingPong(3)
    const verdict = evaluateBusCausalLoop(openThread(), items, 'e3', resolved())
    expect(verdict.triggered).toBe(true)
    expect(verdict.rule).toBe(BUS_LOOP_RULE)
    expect(verdict.action).toBe('freeze-thread')
    expect(verdict.evidence.count).toBe(3)
    expect(verdict.evidence.similarEnvelopeIds).toEqual(['e1', 'e2', 'e3'])
    expect(verdict.evidence.participantSet).toEqual(['agent:a', 'agent:b'])
    expect(verdict.evidence.lastSimilarity).toBe(1)
  })

  it('does not trip below the threshold, after a dissimilar reset, or off the causal chain', () => {
    const short = pingPong(2)
    expect(evaluateBusCausalLoop(openThread(), short, 'e2', resolved()).triggered).toBe(false)

    const reset = [
      ...pingPong(2),
      envelope({ id: 'e3', from: agentA, content: 'totally different', causedBy: 'e2', createdAt: 12_000 }),
    ]
    const resetVerdict = evaluateBusCausalLoop(openThread(), reset, 'e3', resolved())
    expect(resetVerdict.triggered).toBe(false)
    expect(resetVerdict.evidence.count).toBe(1)
    expect(resetVerdict.evidence.lastSimilarity).toBe(0)

    const sibling = [
      ...pingPong(3),
      envelope({ id: 'orphan', from: agentA, content: 'ping status please', createdAt: 20_000 }),
    ]
    const orphan = evaluateBusCausalLoop(openThread(), sibling, 'orphan', resolved())
    expect(orphan.triggered).toBe(false)
    expect(orphan.evidence.lastSimilarity).toBeNull()
    expect(orphan.evidence.count).toBe(1)
  })

  it('trips paraphrases under token cosine and ignores unrelated bodies', () => {
    const similar = [
      envelope({ id: 'e1', from: agentA, content: 'please send the latest project status update now', createdAt: 1_000 }),
      envelope({
        id: 'e2', from: agentB, content: 'please send the latest project status update today',
        causedBy: 'e1', createdAt: 2_000,
      }),
      envelope({
        id: 'e3', from: agentA, content: 'please send the latest project status update soon',
        causedBy: 'e2', createdAt: 3_000,
      }),
    ]
    const similarVerdict = evaluateBusCausalLoop(openThread(), similar, 'e3', resolveBusLoopDetectorOptions({
      loopRepeatThreshold: 3,
    }))
    expect(similarVerdict.triggered).toBe(true)
    expect(similarVerdict.evidence.lastSimilarity).toBeGreaterThanOrEqual(DEFAULT_CONTENT_SIMILARITY_THRESHOLD)

    const unrelated = [
      envelope({ id: 'e1', from: agentA, content: 'the reactor is stable and all checks passed', createdAt: 1_000 }),
      envelope({
        id: 'e2', from: agentB, content: 'please file the expense report for travel',
        causedBy: 'e1', createdAt: 2_000,
      }),
      envelope({
        id: 'e3', from: agentA, content: 'schedule the all-hands meeting for friday',
        causedBy: 'e2', createdAt: 3_000,
      }),
    ]
    expect(evaluateBusCausalLoop(openThread(), unrelated, 'e3', resolveBusLoopDetectorOptions({
      loopRepeatThreshold: 3,
    })).triggered).toBe(false)
  })

  it('ignores envelopes outside the window, other threads, missing tips, and frozen threads', () => {
    const old = pingPong(2).map(item => ({ ...item, createdAt: item.createdAt - 20 * 60_000 }))
    const tip = envelope({
      id: 'e3', from: agentA, content: 'ping status please', causedBy: 'e2', createdAt: 10_000,
    })
    expect(evaluateBusCausalLoop(openThread(), [...old, tip], 'e3', resolved()).triggered).toBe(false)

    const other = envelope({ id: 'x', threadId: 'other', content: 'ping status please' })
    expect(evaluateBusCausalLoop(openThread(), [other, ...pingPong(3)], 'e3', resolved()).triggered).toBe(true)
    expect(evaluateBusCausalLoop(openThread(), pingPong(3), 'missing', resolved()).triggered).toBe(false)
    expect(evaluateBusCausalLoop({ ...openThread(), state: 'frozen' }, pingPong(3), 'e3', resolved()).triggered).toBe(false)
    expect(evaluateBusCausalLoop({ ...openThread(), state: 'closed' }, pingPong(3), 'e3', resolved()).triggered).toBe(false)
  })

  it('breaks a causedBy cycle and rejects an unknown thread state', () => {
    const cyclic = [
      envelope({ id: 'e1', causedBy: 'e2', createdAt: 1_000 }),
      envelope({ id: 'e2', from: agentB, causedBy: 'e1', createdAt: 2_000 }),
    ]
    expect(evaluateBusCausalLoop(openThread(), cyclic, 'e2', resolved({ loopRepeatThreshold: 2 })).triggered).toBe(true)
    expect(() => evaluateBusCausalLoop(
      { ...openThread(), state: 'bogus' as BusLoopThread['state'] },
      pingPong(3),
      'e3',
      resolved(),
    )).toThrow(/BusLoopThread.state/)
  })
})

describe('installBusLoopDetector', () => {
  it('rejects invalid tunables before attaching a listener', () => {
    const bus = new FakeBus()
    expect(() => installBusLoopDetector({
      agentBus: bus,
      effect: factory => factory(),
    }, { loopRepeatThreshold: 1 })).toThrow(WatchdogConfigError)
    expect(bus.listeners.size).toBe(0)
  })

  it('reports freezeThread failure after a successful bus freeze', async () => {
    const reports: unknown[] = []
    const bus = new FakeBus()
    bus.threads.set('thread-1', openThread())
    const freezeThreadError = new Error('freezeThread boom')
    const detector = installBusLoopDetector({
      agentBus: bus,
      watchdog: {
        freezeThread: async () => { throw freezeThreadError },
        notify: async () => undefined,
      },
      effect: factory => factory(),
    }, { loopRepeatThreshold: 3, report: (error) => { reports.push(error) } })
    for (const item of pingPong(3)) bus.deliver(item)
    await detector.idle()
    expect(bus.frozen).toHaveLength(1)
    expect(reports).toEqual([freezeThreadError])
    detector.dispose()
  })

  it('freezes the bus thread and posts a watchdog alert', async () => {
    const bus = new FakeBus()
    bus.threads.set('thread-1', openThread())
    const alerts: unknown[] = []
    const records: unknown[] = []
    const watchdog: BusLoopWatchdog = {
      freezeThread: async (params) => { records.push(params) },
      notify: async (params) => { alerts.push(params) },
    }
    const detector = host(bus, watchdog)
    for (const item of pingPong(3)) bus.deliver(item)
    await detector.idle()
    expect(bus.frozen).toEqual([{
      threadId: 'thread-1', reason: BUS_LOOP_FREEZE_REASON, actor: WATCHDOG_BUS_FREEZE_ACTOR,
    }])
    expect(records).toEqual([{ threadId: 'thread-1', reason: BUS_LOOP_FREEZE_REASON }])
    expect(alerts).toEqual([{
      item: {
        title: 'Bus causal loop frozen',
        body: 'Thread thread-1 repeated similar envelopes 3 times.',
        kind: 'alert',
        rule: BUS_LOOP_RULE,
        action: 'freeze-thread',
        target: 'thread-1',
        evidence: {
          count: 3,
          threshold: 3,
          participantSet: ['agent:a', 'agent:b'],
          similarEnvelopeIds: ['e1', 'e2', 'e3'],
        },
      },
    }])
    bus.deliver(envelope({ id: 'e4', from: agentB, content: 'ping status please', causedBy: 'e3', createdAt: 14_000 }))
    await detector.idle()
    expect(bus.frozen).toHaveLength(1)
    detector.dispose()
    detector.dispose()
    bus.deliver(envelope({ id: 'e5', threadId: 'thread-2', content: 'ping status please' }))
    await detector.idle()
    expect(bus.frozen).toHaveLength(1)
  })

  it('freezes without a watchdog and skips unknown threads', async () => {
    const bus = new FakeBus()
    bus.threads.set('thread-1', openThread())
    const detector = host(bus)
    bus.deliver(envelope({ id: 'lone', threadId: 'ghost', content: 'ping status please' }))
    for (const item of pingPong(3)) bus.deliver(item)
    await detector.idle()
    expect(bus.frozen).toHaveLength(1)
    detector.dispose()
  })

  it('reports thread, read, freeze, and notify failures and ignores an already-frozen bus', async () => {
    const reports: unknown[] = []
    const report = (error: unknown) => { reports.push(error) }

    const throwingThread = new FakeBus()
    throwingThread.threadImpl = () => { throw new Error('thread lookup') }
    const threadDetector = host(throwingThread, undefined, report)
    throwingThread.deliver(envelope({ id: 't' }))
    await threadDetector.idle()

    const throwingRead = new FakeBus()
    throwingRead.threads.set('thread-1', openThread())
    throwingRead.readImpl = () => { throw new Error('read lookup') }
    const readDetector = host(throwingRead, undefined, report)
    throwingRead.deliver(envelope({ id: 'r' }))
    await readDetector.idle()

    const frozenCode = Object.assign(new Error('frozen'), { code: 'thread-frozen' })
    const closedCode = Object.assign(new Error('closed'), { code: 'thread-closed' })
    const boom = new Error('freeze boom')
    const freezeBus = new FakeBus()
    freezeBus.threads.set('thread-1', openThread())
    freezeBus.freezeImpl = async () => { throw frozenCode }
    const freezeDetector = host(freezeBus, {
      notify: async () => { throw new Error('notify boom') },
    }, report)
    for (const item of pingPong(3)) freezeBus.deliver(item)
    await freezeDetector.idle()

    freezeBus.freezeImpl = async () => { throw closedCode }
    freezeBus.threads.set('thread-2', { ...openThread(), id: 'thread-2' })
    for (const item of onThread(pingPong(3), 'thread-2', 'n')) freezeBus.deliver(item)
    await freezeDetector.idle()

    freezeBus.freezeImpl = async () => { throw boom }
    freezeBus.threads.set('thread-3', { ...openThread(), id: 'thread-3' })
    for (const item of onThread(pingPong(3), 'thread-3', 'b')) freezeBus.deliver(item)
    await freezeDetector.idle()

    expect(reports.map(String)).toEqual([
      'Error: thread lookup',
      'Error: read lookup',
      'Error: notify boom',
      'Error: notify boom',
      'Error: freeze boom',
    ])
    threadDetector.dispose()
    readDetector.dispose()
    freezeDetector.dispose()
  })

  it('retries freeze after a reportable freeze failure', async () => {
    const reports: unknown[] = []
    const bus = new FakeBus()
    bus.threads.set('thread-1', openThread())
    bus.freezeImpl = async () => { throw new Error('freeze boom') }
    const detector = host(bus, undefined, (error) => { reports.push(error) })
    for (const item of pingPong(3)) bus.deliver(item)
    await detector.idle()
    expect(bus.frozen).toEqual([])
    bus.freezeImpl = undefined
    bus.deliver(envelope({
      id: 'e4', from: agentB, content: 'ping status please', causedBy: 'e3', createdAt: 14_000,
    }))
    await detector.idle()
    expect(reports.map(String)).toEqual(['Error: freeze boom'])
    expect(bus.frozen).toEqual([{
      threadId: 'thread-1', reason: BUS_LOOP_FREEZE_REASON, actor: WATCHDOG_BUS_FREEZE_ACTOR,
    }])
    detector.dispose()
  })

  it('treats a non-object freeze rejection as reportable and skips freezeThread when absent', async () => {
    const reports: unknown[] = []
    const bus = new FakeBus()
    bus.threads.set('thread-1', openThread())
    bus.freezeImpl = async () => { throw 'nope' }
    const detector = host(bus, { notify: async () => undefined }, (error) => { reports.push(error) })
    for (const item of pingPong(3)) bus.deliver(item)
    await detector.idle()
    expect(reports).toEqual(['nope'])
    const noCode = { message: 'x' }
    const otherCode = { code: 'other' }
    bus.freezeImpl = async () => { throw noCode }
    bus.threads.set('thread-4', { ...openThread(), id: 'thread-4' })
    for (const item of onThread(pingPong(3), 'thread-4', 'c')) bus.deliver(item)
    await detector.idle()
    expect(reports).toContain(noCode)
    bus.freezeImpl = async () => { throw otherCode }
    bus.threads.set('thread-5', { ...openThread(), id: 'thread-5' })
    for (const item of onThread(pingPong(3), 'thread-5', 'd')) bus.deliver(item)
    await detector.idle()
    expect(reports).toContain(otherCode)
    bus.freezeImpl = async () => { throw null }
    bus.threads.set('thread-6', { ...openThread(), id: 'thread-6' })
    for (const item of onThread(pingPong(3), 'thread-6', 'f')) bus.deliver(item)
    await detector.idle()
    expect(reports).toContain(null)
    detector.dispose()
  })
})
