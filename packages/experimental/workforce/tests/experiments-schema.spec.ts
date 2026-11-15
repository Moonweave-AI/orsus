import { describe, expect, it } from 'vitest'
import { experimentTrialSchema } from '../src/experiments-schema.ts'

function trial(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'exp-1', residentId: 'resident-1', dutyId: 'duty-1', circleId: 'circle-1',
    subject: { kind: 'charter', a: { purpose: 'A' }, b: { purpose: 'B' }, baseline: { purpose: 'Start' } },
    startedAt: 10, endsAt: 20, state: 'running', assignments: [], truncated: false,
    ...overrides,
  }
}

describe('experiment records', () => {
  it('stores a running charter trial and a kept skill trial', () => {
    const running = experimentTrialSchema.parse(trial({
      assignments: [{ triggerId: 't-1', variant: 'a', at: 11 }],
      approval: { kind: 'human', principal: 'ada', at: 4, requestId: 'req-1' },
    }))
    expect(running.assignments[0]?.appliedAt).toBe(11)
    expect(experimentTrialSchema.parse(trial({
      assignments: [{ triggerId: 't-2', variant: 'b', at: 12, appliedAt: 15 }],
    })).assignments[0]?.appliedAt).toBe(15)
    expect(running.state).toBe('running')
    expect(running.outcome).toBeUndefined()
    expect(running.id).toBe('exp-1')
    const kept = experimentTrialSchema.parse(trial({
      state: 'kept',
      subject: { kind: 'skill', a: 'alpha', b: 'beta', baseline: { skill: 'alpha' } },
      outcome: {
        comparison: 'winner', kept: 'a', reason: 'version A won', decisionId: 'dec-1',
        metrics: [{ metric: 'utilization', a: 1, b: 0 }],
      },
    }))
    expect(kept.outcome?.decisionId).toBe('dec-1')
    expect(experimentTrialSchema.parse(trial({
      subject: { kind: 'skill', a: 'alpha', b: 'beta', baseline: 'write it' },
    })).subject).toMatchObject({ baseline: 'write it' })
    expect(experimentTrialSchema.parse(trial({
      state: 'settling',
      outcome: { comparison: 'winner', kept: 'b', reason: 'version B won', metrics: [] },
    })).state).toBe('settling')
    expect(experimentTrialSchema.parse(trial({
      state: 'awaiting-approval',
      outcome: { comparison: 'tie', kept: 'baseline', reason: 'tied', metrics: [] },
    })).state).toBe('awaiting-approval')
    expect(experimentTrialSchema.parse(trial({
      state: 'kept',
      outcome: { comparison: 'inconclusive', kept: 'baseline', reason: 'unclear', decisionId: 'dec-2', metrics: [] },
    })).outcome?.kept).toBe('baseline')
  })

  it('keeps the identity stored with an assignment and rejects an unknown identity field', () => {
    const identity = {
      name: 'Ada', roleTitle: 'Analyst', purpose: 'Version A', accountabilities: ['Summarize'],
      duties: [{ kind: 'routine', summary: 'write it' }], autonomy: 'read L1',
      escalation: [{ kind: 'human', principal: 'ada' }, { kind: 'agent', resident: 'resident-2' }],
      personaPage: { spaceId: 'space-1', pageId: 'page-1' },
    }
    const stored = experimentTrialSchema.parse(trial({
      assignments: [{ triggerId: 't-1', variant: 'a', at: 11, appliedAt: 12, identity }],
    }))
    expect(stored.assignments[0]).toEqual({ triggerId: 't-1', variant: 'a', at: 11, appliedAt: 12, identity })
    expect(() => {
      experimentTrialSchema.parse(trial({
        assignments: [{ triggerId: 't-1', variant: 'a', at: 11, identity: { ...identity, extra: true } }],
      }))
    }).toThrow()
  })

  it('rejects a record that cannot be applied or compared again', () => {
    expect(() => { experimentTrialSchema.parse(trial({ extra: true })) }).toThrow()
    expect(() => { experimentTrialSchema.parse(trial({ endsAt: 10 })) }).toThrow(/endsAt/)
    expect(() => { experimentTrialSchema.parse(trial({ endsAt: 9 })) }).toThrow(/endsAt/)
    expect(() => {
      experimentTrialSchema.parse(trial({ outcome: { comparison: 'tie', kept: 'baseline', reason: 'tied', metrics: [] } }))
    }).toThrow(/running/)
    expect(() => { experimentTrialSchema.parse(trial({ state: 'settling' })) }).toThrow(/outcome/)
    expect(() => {
      experimentTrialSchema.parse(trial({
        state: 'kept', outcome: { comparison: 'winner', kept: 'a', reason: 'won', metrics: [] },
      }))
    }).toThrow(/decision/)
    expect(() => {
      experimentTrialSchema.parse(trial({
        state: 'settling', outcome: { comparison: 'winner', kept: 'baseline', reason: 'won', metrics: [] },
      }))
    }).toThrow(/winner/)
    expect(() => {
      experimentTrialSchema.parse(trial({
        state: 'settling', outcome: { comparison: 'tie', kept: 'a', reason: 'tied', metrics: [] },
      }))
    }).toThrow(/starting charter/)
    expect(() => {
      experimentTrialSchema.parse(trial({
        state: 'settling', outcome: { comparison: 'inconclusive', kept: 'b', reason: 'unclear', metrics: [] },
      }))
    }).toThrow(/starting charter/)
    expect(() => {
      experimentTrialSchema.parse(trial({
        subject: { kind: 'charter', a: { purpose: 1 }, b: { purpose: 'B' }, baseline: { purpose: 'S' } },
      }))
    }).toThrow()
    expect(() => {
      experimentTrialSchema.parse(trial({ subject: { kind: 'skill', a: 'bad\nname', b: 'beta', baseline: 'write' } }))
    }).toThrow()
    expect(() => { experimentTrialSchema.parse(trial({ subject: { kind: 'skill', a: '', b: 'beta', baseline: 'write' } })) }).toThrow()
    expect(() => {
      experimentTrialSchema.parse(trial({
        state: 'settling',
        outcome: { comparison: 'tie', kept: 'baseline', reason: '', metrics: [{ metric: 'utilization', a: -1 }] },
      }))
    }).toThrow()
    expect(() => { experimentTrialSchema.parse(trial({ approval: { kind: 'human', principal: '', at: 1, requestId: 'r' } })) }).toThrow()
    const sampled = experimentTrialSchema.parse(trial({
      state: 'kept',
      outcome: {
        comparison: 'winner', kept: 'a', reason: 'won', decisionId: 'dec-3',
        metrics: [{ metric: 'firstPassAcceptance', a: 1, b: 0, aSample: 2, bSample: 2 }],
      },
    }))
    expect(sampled.outcome?.metrics[0]).toEqual({ metric: 'firstPassAcceptance', a: 1, b: 0, aSample: 2, bSample: 2 })
    expect(() => {
      experimentTrialSchema.parse(trial({
        state: 'kept',
        outcome: {
          comparison: 'winner', kept: 'a', reason: 'won',
          metrics: [{ metric: 'utilization', a: 1, b: 0, aSample: -1, bSample: 1.5 }],
        },
      }))
    }).toThrow()
  })
})
