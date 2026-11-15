import { describe, expect, it } from 'vitest'
import { ACTION_CLASSES, DutyId, ResidentId } from '@moonweaveai/dsh-experimental-resident/types'
import type { AutonomyLevel, Charter, CharterPatch, DutySpec } from '@moonweaveai/dsh-experimental-resident/types'
import {
  baselineOf, charterMatches, keepsDuty, protectedFieldsChanged, sameJson, variantPatch,
} from '../src/experiments-apply.ts'

function autonomy(level: AutonomyLevel = 1): Charter['autonomy'] {
  return Object.fromEntries(ACTION_CLASSES.map(action => [action, level])) as Charter['autonomy']
}

function duty(id: DutyId, procedure: DutySpec['procedure'] = 'write it'): DutySpec {
  return {
    id, kind: 'routine', triggers: [{ kind: 'schedule', config: {} }], procedure, output: 'message', autonomy: 1,
    topicKey: { template: 'work' }, cooldownMs: 0, maxActivationsPerDay: 1,
  }
}

function charter(): Charter {
  const residentId = ResidentId('resident-1')
  return {
    residentId, revision: 3,
    role: { title: 'Analyst' },
    purpose: 'Original purpose',
    domains: [{ kind: 'space-page', id: 'page-1' }],
    accountabilities: ['Summarize'],
    duties: [duty(DutyId('duty-1')), duty(DutyId('duty-2'), { skill: 'kept' })],
    autonomy: autonomy(),
    budget: { dailyTokenLimit: 1000 },
    scopes: [{ scope: { kind: 'space-page', id: 'page-1' }, access: 'read' }],
    escalation: [{ kind: 'human', principal: 'ada' }],
    quietHours: [{ cron: '0 22 * * *', durationMinutes: 60, timeZone: 'UTC' }],
    presetId: 'default',
    personaPage: { spaceId: 'space-1', pageId: 'page-1' },
    kpis: [{ metric: 'digests', target: 1 }],
  }
}

describe('charter comparison', () => {
  const current = charter()

  it('compares JSON without regard to key order and drops undefined object fields', () => {
    expect(sameJson(1, 1)).toBe(true)
    expect(sameJson(1, 2)).toBe(false)
    expect(sameJson('a', 'a')).toBe(true)
    expect(sameJson(true, false)).toBe(false)
    expect(sameJson(null, null)).toBe(true)
    expect(sameJson(null, 0)).toBe(false)
    expect(sameJson(undefined, undefined)).toBe(true)
    expect(sameJson(undefined, null)).toBe(false)
    expect(sameJson({ b: 1, a: 2 }, { a: 2, b: 1 })).toBe(true)
    expect(sameJson({ z: { b: 1, a: 2 }, a: 1 }, { a: 1, z: { a: 2, b: 1 } })).toBe(true)
    expect(sameJson([1, { b: 1, a: 2 }], [1, { a: 2, b: 1 }])).toBe(true)
    expect(sameJson([undefined], [null])).toBe(false)
    expect(sameJson({ a: 1, b: undefined }, { a: 1 })).toBe(true)
    expect(sameJson(() => 1, () => 2)).toBe(true)
    expect(sameJson(Symbol('left'), Symbol('right'))).toBe(true)
  })

  it('lists protected fields that would change and matches a patch only when every field is unchanged', () => {
    expect(protectedFieldsChanged(current, { purpose: 'Next' })).toEqual([])
    expect(protectedFieldsChanged(current, { budget: { dailyTokenLimit: 1000 } })).toEqual([])
    expect(protectedFieldsChanged(current, { budget: { dailyTokenLimit: 2 }, purpose: 'Next' })).toEqual(['budget'])
    expect(charterMatches(current, {})).toBe(true)
    expect(charterMatches(current, { purpose: current.purpose })).toBe(true)
    expect(charterMatches(current, { purpose: current.purpose, domains: [] })).toBe(false)
    expect(charterMatches(current, { purpose: 'Next' })).toBe(false)
  })

  it('copies every charter field either version replaces', () => {
    const left: CharterPatch = {
      role: { title: 'Other' }, purpose: 'Other', domains: [], accountabilities: ['Other'],
      duties: [duty(DutyId('duty-1'))], autonomy: autonomy(2), budget: { dailyTokenLimit: 2 },
    }
    const right: CharterPatch = {
      budget: { dailyTokenLimit: 3 }, scopes: [], escalation: [{ kind: 'human', principal: 'other' }],
      quietHours: [], presetId: 'other', personaPage: { spaceId: 's', pageId: 'p' }, kpis: [],
    }
    const captured = baselineOf(current, left, right)
    expect(captured).toEqual({
      role: current.role, purpose: current.purpose, domains: current.domains, accountabilities: current.accountabilities,
      duties: current.duties, autonomy: current.autonomy, budget: current.budget, scopes: current.scopes,
      escalation: current.escalation, quietHours: current.quietHours, presetId: current.presetId,
      personaPage: current.personaPage, kpis: current.kpis,
    })
    expect(baselineOf(current, { purpose: 'Other' }, {})).toEqual({ purpose: current.purpose })
    expect(baselineOf(current, {}, { scopes: [] })).toEqual({ scopes: current.scopes })
  })

  it('keeps a duty when the patch omits duties or still names it', () => {
    const id = DutyId('duty-1')
    expect(keepsDuty(current, { purpose: 'Next' }, id)).toBe(true)
    expect(keepsDuty(current, { duties: current.duties }, id)).toBe(true)
    expect(keepsDuty(current, { duties: [] }, id)).toBe(false)
  })

  it('builds the patch for a charter version, a skill version, or a missing duty', () => {
    const id = DutyId('duty-1')
    const subject = {
      kind: 'charter' as const,
      a: { purpose: 'A' },
      b: { purpose: 'B' },
      baseline: { purpose: current.purpose },
    }
    expect(variantPatch(current, id, subject, 'a')).toEqual(subject.a)
    expect(variantPatch(current, id, subject, 'b')).toEqual(subject.b)
    expect(variantPatch(current, id, subject, 'baseline')).toEqual(subject.baseline)
    const skill = { kind: 'skill' as const, a: 'alpha', b: 'beta', baseline: 'write it' as const }
    expect(variantPatch(current, id, skill, 'a')?.duties?.[0]?.procedure).toEqual({ skill: 'alpha' })
    expect(variantPatch(current, id, skill, 'b')?.duties?.[0]?.procedure).toEqual({ skill: 'beta' })
    expect(variantPatch(current, id, skill, 'b')?.duties?.[1]?.procedure).toEqual({ skill: 'kept' })
    expect(variantPatch(current, id, skill, 'baseline')?.duties?.[0]?.procedure).toBe('write it')
    const restored = { kind: 'skill' as const, a: 'alpha', b: 'beta', baseline: { skill: 'kept' } }
    expect(variantPatch(current, id, restored, 'baseline')?.duties?.[0]?.procedure).toEqual({ skill: 'kept' })
    expect(variantPatch({ ...current, duties: [] }, id, skill, 'a')).toBeUndefined()
  })

  it('applies a charter version over fields only the other version changes', () => {
    const id = DutyId('duty-1')
    const contaminated = {
      ...current,
      purpose: 'left behind by A',
      accountabilities: ['left behind by A'],
    }
    const subject = {
      kind: 'charter' as const,
      a: { purpose: 'Version A' },
      b: { accountabilities: ['Version B'] },
      baseline: { purpose: current.purpose, accountabilities: current.accountabilities },
    }
    expect(variantPatch(contaminated, id, subject, 'b')).toEqual({
      purpose: current.purpose,
      accountabilities: ['Version B'],
    })
    expect(variantPatch(contaminated, id, subject, 'a')).toEqual({
      purpose: 'Version A',
      accountabilities: current.accountabilities,
    })
    expect(variantPatch(contaminated, id, subject, 'baseline')).toEqual(subject.baseline)
  })
})
