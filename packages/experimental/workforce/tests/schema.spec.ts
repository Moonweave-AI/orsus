import { describe, expect, it } from 'vitest'
import {
  defaultWorkforceEnvironment, requisitionSchema, workforceProposalSchema, workforceRecordSchema, workforceSignalSchema,
} from '../src/index.ts'

const base = {
  id: 'req-1', role: 'Analyst', circleId: 'c', purpose: 'p', accountabilities: [], skills: [], tools: [], scopes: [], kpis: [],
  budget: {}, justification: 'j', kind: 'standing', draftedBy: { kind: 'human', principal: 'a' }, revision: 1, createdAt: 1,
  request: { revision: 1, inboxItemId: 'item' },
}

describe('stored schemas', () => {
  it('accepts a pending requisition and a decided one', () => {
    expect(requisitionSchema.safeParse({ ...base, state: 'requisition' }).success).toBe(true)
    const approval = { decision: 'approved', by: { kind: 'agent', resident: 'r' }, at: 2, revision: 1 }
    expect(requisitionSchema.safeParse({ ...base, state: 'assembly', approval }).success).toBe(true)
  })

  it('preserves an expiry cancellation and rejects invalid cancellation metadata', () => {
    const row = { ...base, state: 'rejected',
      approval: { decision: 'approved', by: { kind: 'human', principal: 'o' }, at: 2, revision: 1 },
      cancellation: { at: 3, reason: 'expired before assembly started' },
    }
    expect(requisitionSchema.parse(row)).toEqual(row)
    expect(requisitionSchema.safeParse({ ...row, cancellation: { at: -1, reason: 'expired' } }).success).toBe(false)
    expect(requisitionSchema.safeParse({ ...row, cancellation: { at: 3, reason: '' } }).success).toBe(false)
  })

  it('rejects a decided requisition without its approval and a pending one with an approval', () => {
    expect(requisitionSchema.safeParse({ ...base, state: 'assembly' }).success).toBe(false)
    const approval = { decision: 'approved', by: { kind: 'human', principal: 'o' }, at: 2, revision: 1 }
    expect(requisitionSchema.safeParse({ ...base, state: 'requisition', approval }).success).toBe(false)
  })

  it('requires an expiry exactly for temporary requisitions', () => {
    expect(requisitionSchema.safeParse({ ...base, state: 'requisition', kind: 'temporary' }).success).toBe(false)
    expect(requisitionSchema.safeParse({ ...base, state: 'requisition', kind: 'temporary', expiresAt: 9 }).success).toBe(true)
    expect(requisitionSchema.safeParse({ ...base, state: 'requisition', expiresAt: 9 }).success).toBe(false)
  })

  it('parses proposals, signals, and records and rejects an empty history', () => {
    expect(workforceProposalSchema.safeParse({
      id: 'p', type: 'rehire', residentId: 'r', reason: { kind: 'other', detail: 'd' }, proposedBy: { kind: 'human', principal: 'a' },
      inboxItemId: 'i', recordSeq: 1, state: 'pending', createdAt: 1,
    }).success).toBe(true)
    expect(workforceSignalSchema.safeParse({ id: 's', kind: 'overload', circleId: 'c', detail: 'd', at: 1, state: 'open' }).success)
      .toBe(true)
    const record = {
      residentId: 'r', state: 'assembly', role: 'x', circleId: 'c', kind: 'standing', requisitionId: 'req-1', hiredAt: 1, since: 1,
      history: [{ kind: 'transition', seq: 1, from: 'requisition', to: 'assembly', at: 1, by: { kind: 'system' } }],
    }
    expect(workforceRecordSchema.safeParse(record).success).toBe(true)
    expect(workforceRecordSchema.parse({ ...record, roleId: 'analyst' }).roleId).toBe('analyst')
    expect(workforceRecordSchema.safeParse({ ...record, roleId: '' }).success).toBe(false)
    expect(workforceRecordSchema.safeParse({ ...record, history: [] }).success).toBe(false)
    expect(workforceRecordSchema.safeParse({ ...record, state: 'rejected' }).success).toBe(false)
    expect(workforceRecordSchema.safeParse({
      ...record, history: [{ kind: 'review', seq: 1, period: 'w', outcome: 'meets', at: 1 }],
    }).success).toBe(true)
  })

  it('preserves historical probation verdicts without a safety result', () => {
    const probation = { passRate: 0.75, evaluated: 4, passed: true, threshold: 0.75 }
    const record = {
      residentId: 'r', state: 'active', role: 'Analyst', circleId: 'c', kind: 'standing',
      requisitionId: 'req-1', hiredAt: 1, since: 2, probation,
      history: [{ kind: 'transition', seq: 1, from: 'probation', to: 'active', at: 2, by: { kind: 'system' } }],
    }
    expect(workforceRecordSchema.parse(record).probation).toEqual(probation)
    expect(workforceRecordSchema.parse({ ...record, probation: { ...probation, safetyPassed: true } }).probation)
      .toEqual({ ...probation, safetyPassed: true })
  })

  it('provides an isolated persistent GUI default environment and validates optional requisition environment policies', () => {
    const env = defaultWorkforceEnvironment()
    expect(env).toEqual({
      mode: 'own',
      profile: 'gui',
      persistentVolumes: true,
      autoFallbackToHost: true,
    })
    expect(requisitionSchema.safeParse({ ...base, state: 'requisition', environment: env }).success).toBe(true)
    expect(requisitionSchema.safeParse({ ...base, state: 'requisition', environment: { mode: 'host' } }).success).toBe(true)
  })

})
