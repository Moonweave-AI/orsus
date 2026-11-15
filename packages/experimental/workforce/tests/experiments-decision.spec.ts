import { describe, expect, it } from 'vitest'
import { CircleId } from '@moonweaveai/dsh-experimental-org'
import { DutyId, ResidentId } from '@moonweaveai/dsh-experimental-resident/types'
import { decisionProposal, requireOutcome } from '../src/experiments-decision.ts'
import { ExperimentInvalid } from '../src/experiments-errors.ts'
import { ExperimentId } from '../src/experiments-types.ts'
import type { Experiment } from '../src/experiments-types.ts'

function trial(outcome: Experiment['outcome']): Experiment {
  return {
    id: ExperimentId('exp-1'), residentId: ResidentId('resident-1'), dutyId: DutyId('duty-1'), circleId: CircleId('circle-1'),
    subject: { kind: 'skill', a: 'alpha', b: 'beta', baseline: 'write it' },
    startedAt: 0, endsAt: 1, state: outcome === undefined ? 'running' : 'settling', assignments: [], truncated: false,
    ...(outcome === undefined ? {} : { outcome }),
  }
}

describe('decision proposals', () => {
  it('requires a frozen outcome', () => {
    expect(requireOutcome(trial({
      comparison: 'tie', kept: 'baseline', reason: 'tied', metrics: [],
    })).comparison).toBe('tie')
    expect(() => { requireOutcome(trial(undefined)) }).toThrow(ExperimentInvalid)
  })

  it('names the kept version and prints n/a for a missing score', () => {
    const baseline = decisionProposal(trial({
      comparison: 'inconclusive', kept: 'baseline', reason: 'no paired reading', metrics: [],
    }), { comparison: 'inconclusive', kept: 'baseline', reason: 'no paired reading', metrics: [] })
    expect(baseline).toContain('the charter captured at the start')
    expect(baseline).toContain('No metric scores.')
    expect(baseline).toContain('exp-1')
    const scored = decisionProposal(trial({
      comparison: 'winner', kept: 'a', reason: 'version A won 1 metrics to 0',
      metrics: [
        { metric: 'firstPassAcceptance', a: 1.23456, aSample: 3 },
        { metric: 'costPerAcceptedTask', b: 2 },
      ],
    }), {
      comparison: 'winner', kept: 'a', reason: 'version A won 1 metrics to 0',
      metrics: [
        { metric: 'firstPassAcceptance', a: 1.23456, aSample: 3 },
        { metric: 'costPerAcceptedTask', b: 2 },
      ],
    })
    expect(scored).toContain('version a')
    expect(scored).toContain('firstPassAcceptance A=1.2346 n=3 B=n/a')
    expect(scored).toContain('costPerAcceptedTask A=n/a B=2')
  })
})
