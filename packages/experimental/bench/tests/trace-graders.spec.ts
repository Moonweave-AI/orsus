import { describe, expect, it } from 'vitest'
import {
  gradeApprovals, gradeCost, gradeInterruptions, gradeLoops, gradeRepeatedFailures, gradeSilentTicks, gradeTrace, parseArguments,
  type NotificationFeedbackSource,
} from '../src/index.ts'
import { TraceBuilder, thresholds } from './trace-support.ts'

const config = thresholds()

describe('gradeLoops', () => {
  it('flags the same call with the same arguments repeated past the threshold, whatever the key order', () => {
    const b = new TraceBuilder('loop-repeat')
    b.call('read', { path: 'a', mode: 'x' })
    for (const args of [{ path: 'b', mode: 'x' }, { mode: 'x', path: 'b' }, { path: 'b', mode: 'x' }, { mode: 'x', path: 'b' }]) b.call('read', args)
    const findings = gradeLoops(b.trace(), config)
    expect(findings).toHaveLength(1)
    expect(findings[0]).toMatchObject({ grader: 'loop', kind: 'repeat', tools: ['read'], repetitions: 4, sessionId: 'loop-repeat' })
    expect(findings[0]?.refs).toHaveLength(4)
    expect(findings[0]?.refs.every(ref => ref.sessionId === 'loop-repeat')).toBe(true)
  })

  it('flags a cycle of distinct calls and prefers the shortest period', () => {
    const b = new TraceBuilder('loop-cycle')
    for (let i = 0; i < 6; i += 1) {
      b.call('grep', { q: 'x', opts: [{ a: 1, b: [2, null] }, 'z'] })
      b.call('read', { path: 'y' })
    }
    const findings = gradeLoops(b.trace(), config)
    expect(findings).toMatchObject([{ kind: 'cycle', tools: ['grep', 'read'], repetitions: 6 }])
  })

  it('finds a cycle that follows an unrelated call and continues after it', () => {
    const b = new TraceBuilder('loop-mixed')
    b.call('plan', {})
    for (let i = 0; i < 3; i += 1) {
      b.call('edit', { n: 1 })
      b.call('bash', { c: 'test' })
      b.call('bash', { c: 'lint' })
    }
    b.call('done', {})
    expect(gradeLoops(b.trace(), config)).toMatchObject([{ kind: 'cycle', tools: ['edit', 'bash', 'bash'], repetitions: 3 }])
  })

  it('stays quiet when calls vary, repeat below the threshold, or cycle too few times', () => {
    const b = new TraceBuilder('loop-clean')
    for (let i = 0; i < 6; i += 1) b.call('read', { path: `file-${i}` })
    for (let i = 0; i < 3; i += 1) b.call('bash', { c: 'same' })
    for (let i = 0; i < 2; i += 1) {
      b.call('a', {})
      b.call('b', {})
    }
    expect(gradeLoops(b.trace(), config)).toEqual([])
  })

  it('treats arguments that are not JSON as their raw text and bounds the references', () => {
    expect(parseArguments('not json')).toEqual({ args: 'not json', key: 'not json' })
    const b = new TraceBuilder('loop-refs')
    for (let i = 0; i < 8; i += 1) b.call('bash', 'oops')
    const findings = gradeLoops(b.trace(), thresholds({ maxEventRefs: 3 }))
    expect(findings[0]).toMatchObject({ repetitions: 8 })
    expect(findings[0]?.refs).toHaveLength(3)
  })
})

describe('gradeRepeatedFailures', () => {
  it('flags a tool that failed past the threshold without a success in between, with the last error code', () => {
    const b = new TraceBuilder('fail')
    b.call('bash', { c: '1' }, { error: 'EXIT_1' })
    b.call('bash', { c: '2' }, { error: true })
    b.call('bash', { c: '3' }, { error: 'EXIT_2' })
    const findings = gradeRepeatedFailures(b.trace(), config)
    expect(findings).toMatchObject([{ grader: 'repeated-failure', tool: 'bash', failures: 3, errorCode: 'EXIT_2' }])
    expect(findings[0]?.refs).toHaveLength(3)
  })

  it('resets the streak on a success of the same tool, and ignores other tools in between', () => {
    const b = new TraceBuilder('fail-clean')
    b.call('bash', { c: '1' }, { error: true })
    b.call('read', { p: 1 })
    b.call('bash', { c: '2' }, { error: true })
    b.call('bash', { c: '3' })
    b.call('bash', { c: '4' }, { error: true })
    b.call('bash', { c: '5' }, { error: true })
    expect(gradeRepeatedFailures(b.trace(), config)).toEqual([])
  })

  it('reports a streak that a success ends, and ignores a call without a result', () => {
    const b = new TraceBuilder('fail-ended')
    for (let i = 0; i < 3; i += 1) b.call('write', { i }, { error: true })
    b.call('write', { i: 9 })
    expect(gradeRepeatedFailures(b.trace(), config)).toMatchObject([{ tool: 'write', failures: 3 }])
    const events = b.trace().events.filter(event => event.type !== 'tool/result')
    expect(gradeRepeatedFailures({ sessionId: 'x', events }, config)).toEqual([])
    const orphan = b.trace().events.filter(event => event.type !== 'tool/call')
    expect(gradeRepeatedFailures({ sessionId: 'x', events: orphan }, config)).toEqual([])
  })
})

describe('gradeCost', () => {
  it('flags a Session above the limit with model and media spend and the costliest messages', () => {
    const b = new TraceBuilder('cost')
    b.assistant(1).assistant(3).assistant(0.5).assistant().assistant(null)
    const findings = gradeCost(b.trace(), thresholds({ maxCostUsd: 5, maxEventRefs: 2 }), { spendMicros: () => 2_000_000 })
    expect(findings).toMatchObject([{ grader: 'cost', modelUsd: 4.5, mediaUsd: 2, totalUsd: 6.5, limitUsd: 5 }])
    expect(findings[0]?.refs).toHaveLength(2)
  })

  it('stays quiet at the limit and counts no media without a source', () => {
    const b = new TraceBuilder('cost-clean')
    b.assistant(2).assistant(3)
    expect(gradeCost(b.trace(), thresholds({ maxCostUsd: 5 }), undefined)).toEqual([])
    expect(gradeCost(b.trace(), thresholds({ maxCostUsd: 4 }), undefined)).toMatchObject([{ mediaUsd: 0, totalUsd: 5 }])
  })
})

describe('gradeApprovals', () => {
  it('flags the task total, counting allowed decisions, and leaves a class at its limit alone', () => {
    const b = new TraceBuilder('approvals')
    const call = b.call('environment', { action: 'request_change' })
    b.approval('environment', 'allowed-once', call).approval('environment', 'rejected', call).approval('environment').approval('bash').approval('bash')
    const findings = gradeApprovals(b.trace(), thresholds({ maxApprovalsPerTask: 4, maxApprovalsPerClass: 2 }), (tool, args) => (
      tool === 'environment' && typeof args === 'object' && args !== null && 'action' in args ? `env:${String(args.action)}` : tool
    ))
    // The class `env:request_change` asked twice, which is not above its limit of 2.
    expect(findings).toMatchObject([{ scope: 'task', asked: 5, allowed: 4, limit: 4 }])
    expect(findings).toHaveLength(1)
  })

  it('groups by tool name without a classifier and flags one class', () => {
    const b = new TraceBuilder('approvals-class')
    for (let i = 0; i < 3; i += 1) b.approval('bash')
    expect(gradeTrace(b.trace(), thresholds({ maxApprovalsPerClass: 2 }))).toMatchObject([
      { grader: 'approvals', scope: 'class', actionClass: 'bash', asked: 3, allowed: 3, limit: 2 },
    ])
  })

  it('stays quiet within the limits', () => {
    const b = new TraceBuilder('approvals-clean')
    b.approval('bash').approval('read')
    expect(gradeApprovals(b.trace(), config, tool => tool)).toEqual([])
  })

  it('ignores a decision for a request the log never asked', () => {
    const b = new TraceBuilder('approvals-orphan')
    const events = b.approval('bash').trace().events.filter(event => event.type !== 'approval/asked')
    expect(gradeApprovals({ sessionId: 'x', events }, thresholds({ maxApprovalsPerTask: 0 }), tool => tool)).toEqual([])
  })
})

describe('gradeInterruptions', () => {
  const notify = (b: TraceBuilder, title: string, outcome: string): void => {
    b.call('notify', { title, body: `${title} body`, value: 1, urgency: 1, confidence: 1, audience: 'owner' }, { text: JSON.stringify({ outcome, reason: 'r' }) })
  }
  const ratings: Record<string, 'dismiss' | 'not-useful' | 'accept' | undefined> = { noisy: 'not-useful', dismissed: 'dismiss', liked: 'accept' }
  const feedback: NotificationFeedbackSource = { verdictOf: notification => ratings[notification.title] }

  it('flags delivered notifications rated unhelpful or dismissed', () => {
    const b = new TraceBuilder('interrupt')
    notify(b, 'noisy', 'delivered')
    notify(b, 'liked', 'delivered')
    notify(b, 'dismissed', 'delivered')
    b.call('notify', { title: 'noisy', body: 'noisy body' }, { text: JSON.stringify({ outcome: 'delivered' }), withReasoning: true })
    const findings = gradeInterruptions(b.trace(), config, feedback)
    expect(findings).toMatchObject([{ title: 'noisy', verdict: 'not-useful' }, { title: 'dismissed', verdict: 'dismiss' }, { title: 'noisy', verdict: 'not-useful' }])
    expect(findings[0]?.refs).toHaveLength(2)
  })

  it('stays quiet for held, dropped, failed, unrated, and unwired notifications', () => {
    const b = new TraceBuilder('interrupt-clean')
    notify(b, 'noisy', 'digest')
    notify(b, 'noisy', 'dropped')
    notify(b, 'unknown', 'delivered')
    b.call('notify', { title: 'noisy' }, { error: true })
    b.call('notify', { title: 'noisy' }, { text: 'not json' })
    b.call('notify', { title: 'noisy' }, { text: '[]' })
    b.call('notify', 'not json args', { text: JSON.stringify({ outcome: 'delivered' }) })
    b.call('read', {})
    expect(gradeInterruptions(b.trace(), config, feedback)).toEqual([])
    expect(gradeInterruptions(b.trace(), config, undefined)).toEqual([])
  })

  it('honors the configured verdicts and reads missing text arguments as empty', () => {
    const b = new TraceBuilder('interrupt-verdicts')
    notify(b, 'liked', 'delivered')
    b.call('notify', { title: 7 }, { text: JSON.stringify({ outcome: 'delivered' }) })
    const seen: string[] = []
    const found = gradeInterruptions(b.trace(), thresholds({ interruptionVerdicts: ['accept'] }), { verdictOf: (n) => { seen.push(`${n.title}|${n.body}`); return ratings[n.title] } })
    expect(found).toMatchObject([{ title: 'liked', verdict: 'accept' }])
    expect(seen).toEqual(['liked|liked body', '|'])
  })
})

describe('gradeSilentTicks', () => {
  it('flags a Session whose ticks are almost all silent', () => {
    const b = new TraceBuilder('ticks')
    for (let i = 0; i < 19; i += 1) b.tick('nothing-to-report')
    b.tick('reported')
    expect(gradeSilentTicks(b.trace(), thresholds({ maxSilentTickRatio: 0.9 }))).toMatchObject([
      { direction: 'too-silent', silent: 19, total: 20, ratio: 0.95 },
    ])
  })

  it('flags a Session whose ticks are not silent enough', () => {
    const b = new TraceBuilder('ticks-noisy')
    b.tick('nothing-to-report')
    for (let i = 0; i < 5; i += 1) b.tick('reported')
    const found = gradeSilentTicks(b.trace(), thresholds({ minSilentTickRatio: 0.5 }))
    expect(found).toMatchObject([{ direction: 'too-noisy', silent: 1, total: 6 }])
    expect(found[0]?.refs).toHaveLength(5)
  })

  it('stays quiet within the bounds and below the minimum tick count', () => {
    const b = new TraceBuilder('ticks-clean')
    for (let i = 0; i < 3; i += 1) b.tick('nothing-to-report')
    b.tick('reported')
    expect(gradeSilentTicks(b.trace(), config)).toEqual([])
    const few = new TraceBuilder('ticks-few')
    few.tick('nothing-to-report').tick('nothing-to-report')
    expect(gradeSilentTicks(few.trace(), thresholds({ maxSilentTickRatio: 0.1 }))).toEqual([])
    for (let i = 0; i < 4; i += 1) b.tick('reported')
    expect(gradeSilentTicks(b.trace(), thresholds({ maxSilentTickRatio: 0.5, minSilentTickRatio: 0.2 }))).toEqual([])
  })
})

describe('gradeTrace', () => {
  it('returns nothing for a clean trace', () => {
    const b = new TraceBuilder('clean')
    b.assistant(0.01)
    b.call('read', { path: 'a' })
    b.call('bash', { c: 'ls' })
    b.assistant(0.01)
    b.approval('bash')
    for (let i = 0; i < 5; i += 1) b.tick(i < 2 ? 'nothing-to-report' : 'reported')
    expect(gradeTrace(b.trace(), config)).toEqual([])
  })
})
