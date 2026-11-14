import { describe, expect, it } from 'vitest'
import {
  CircleId, KeyResultId, ReplanInvalid, SignalId, classify, validateProposal,
  type NewReplanProposal, type ProposalLimits, type RoutePolicy,
} from '../src/index.ts'
import { AUTHOR } from './proposals-harness.ts'
import { ResidentId } from '@moonweaveai/dsh-experimental-resident/types'

const limits: ProposalLimits = {
  maxChanges: 3, maxPatchChars: 40, maxSummaryChars: 30, maxEvidenceSignals: 2, maxImpactEntries: 2, maxIdChars: 10,
}
const policy: RoutePolicy = { lowImpactMaxScheduleDeltaDays: 2, lowImpactMaxChanges: 2, untrustedRequiresOwner: true }

function input(extra: Partial<NewReplanProposal> = {}): NewReplanProposal {
  return {
    author: ResidentId(AUTHOR),
    circleId: CircleId('c'),
    impact: { keyResults: [], projects: ['p'], scheduleDeltaDays: 0 },
    changes: [{ op: 'update', target: { kind: 'task', id: 't' }, patch: { a: 1 } }],
    evidence: { signals: [SignalId('s')], summary: '  <b>Hello</b>\n world  ' },
    ...extra,
  }
}

function reason(value: NewReplanProposal, lim: ProposalLimits = limits): string {
  try {
    validateProposal(value, lim)
  } catch (error) {
    if (error instanceof ReplanInvalid) return error.reason
    throw error
  }
  return 'accepted'
}

describe('validateProposal', () => {
  it('flattens the summary and keeps every other field', () => {
    const result = validateProposal(input(), limits)
    expect(result.evidence.summary).toBe('Hello world')
    expect(result.changes).toEqual(input().changes)
  })

  it.each([
    ['a blank circle', input({ circleId: CircleId(' ') }), 'the circle id is blank'],
    ['an over-long circle', input({ circleId: CircleId('c'.repeat(11)) }), 'the circle id is longer than 10 characters'],
    ['no changes', input({ changes: [] }), 'the proposal has no changes'],
    ['too many changes', input({
      changes: ['a', 'b', 'c', 'd'].map(id => ({ op: 'cancel' as const, target: { kind: 'task' as const, id }, patch: {} })),
    }), 'the proposal has more than 3 changes'],
    ['a blank target id', input({ changes: [{ op: 'cancel', target: { kind: 'task', id: '' }, patch: {} }] }),
      'a change target id is blank'],
    ['an empty create patch', input({ changes: [{ op: 'create', target: { kind: 'task', id: 't' }, patch: {} }] }),
      "a create of task 't' has an empty patch"],
    ['an empty update patch', input({ changes: [{ op: 'update', target: { kind: 'task', id: 't' }, patch: {} }] }),
      "a update of task 't' has an empty patch"],
    ['a cancel with a patch', input({ changes: [{ op: 'cancel', target: { kind: 'task', id: 't' }, patch: { a: 1 } }] }),
      "a cancel of task 't' carries a patch"],
    ['an oversized patch', input({
      changes: [{ op: 'update', target: { kind: 'task', id: 't' }, patch: { a: 'x'.repeat(60) } }],
    }), "the patch of task 't' is over 40 characters"],
    ['a repeated target', input({
      changes: [
        { op: 'update', target: { kind: 'task', id: 't' }, patch: { a: 1 } },
        { op: 'cancel', target: { kind: 'task', id: 't' }, patch: {} },
      ],
    }), "task 't' is changed twice"],
    ['no project', input({ impact: { keyResults: [], projects: [], scheduleDeltaDays: 0 } }), 'the impact names no project'],
    ['too many projects', input({ impact: { keyResults: [], projects: ['a', 'b', 'c'], scheduleDeltaDays: 0 } }),
      'the impact names more than 2 projects'],
    ['too many key results', input({
      impact: { keyResults: [KeyResultId('a'), KeyResultId('b'), KeyResultId('c')], projects: ['p'], scheduleDeltaDays: 0 },
    }), 'the impact names more than 2 key results'],
    ['a repeated project', input({ impact: { keyResults: [], projects: ['p', 'p'], scheduleDeltaDays: 0 } }),
      "a project id 'p' is listed twice"],
    ['a blank key result', input({ impact: { keyResults: [KeyResultId('')], projects: ['p'], scheduleDeltaDays: 0 } }),
      'a key result id is blank'],
    ['a non-finite delta', input({ impact: { keyResults: [], projects: ['p'], scheduleDeltaDays: Number.NaN } }),
      'scheduleDeltaDays is not a finite number'],
    ['no evidence signal', input({ evidence: { signals: [], summary: 'x' } }), 'the evidence names no signal'],
    ['too many evidence signals', input({
      evidence: { signals: [SignalId('a'), SignalId('b'), SignalId('c')], summary: 'x' },
    }), 'the evidence names more than 2 signals'],
    ['a blank summary after flattening', input({ evidence: { signals: [SignalId('s')], summary: ' <b></b> ' } }),
      'the evidence summary is blank'],
  ])('rejects %s', (_name, value, expected) => {
    expect(reason(value)).toBe(expected)
  })

  it('accepts a cancel with an empty patch and a create with fields', () => {
    expect(reason(input({
      changes: [
        { op: 'cancel', target: { kind: 'task', id: 'a' }, patch: {} },
        { op: 'create', target: { kind: 'milestone', id: 'b' }, patch: { t: 1 } },
      ],
    }))).toBe('accepted')
  })

  it('caps a long summary at the configured code points', () => {
    const result = validateProposal(input({ evidence: { signals: [SignalId('s')], summary: 'y'.repeat(100) } }), limits)
    expect(result.evidence.summary).toHaveLength(30)
  })
})

describe('classify', () => {
  const none = { keyResults: [], scheduleDeltaDays: 0 }
  const task = [{ op: 'update' as const, target: { kind: 'task' as const, id: 't' }, patch: { title: 'renamed' } }]

  it('keeps a small task edit on the coordinator route', () => {
    expect(classify(none, task, 'internal', policy)).toEqual({ route: 'coordinator', reason: 'low-impact' })
  })

  it('sends a key result to the owner first', () => {
    expect(classify({ keyResults: [KeyResultId('k')], scheduleDeltaDays: 99 }, task, 'untrusted', policy))
      .toEqual({ route: 'owner', reason: 'key-result' })
  })

  it('looks at the changes, so an under-declared milestone still goes to the owner', () => {
    const milestone = [{ op: 'update' as const, target: { kind: 'milestone' as const, id: 'm' }, patch: { a: 1 } }]
    expect(classify(none, milestone, 'internal', policy)).toEqual({ route: 'owner', reason: 'milestone' })
  })

  it('allows a shift up to the limit in either direction and refuses more', () => {
    expect(classify({ keyResults: [], scheduleDeltaDays: -2 }, task, 'internal', policy).route).toBe('coordinator')
    expect(classify({ keyResults: [], scheduleDeltaDays: 2.5 }, task, 'internal', policy)).toEqual({ route: 'owner', reason: 'schedule' })
    expect(classify({ keyResults: [], scheduleDeltaDays: -3 }, task, 'internal', policy).reason).toBe('schedule')
  })

  it('refuses more changes than the coordinator limit', () => {
    const three = ['a', 'b', 'c'].map(id => ({ op: 'cancel' as const, target: { kind: 'task' as const, id }, patch: {} }))
    expect(classify(none, three, 'internal', policy)).toEqual({ route: 'owner', reason: 'size' })
  })

  it('sends untrusted evidence to the owner unless the policy allows it', () => {
    expect(classify(none, task, 'untrusted', policy)).toEqual({ route: 'owner', reason: 'untrusted' })
    expect(classify(none, task, 'untrusted', { ...policy, untrustedRequiresOwner: false }).route).toBe('coordinator')
  })
})
