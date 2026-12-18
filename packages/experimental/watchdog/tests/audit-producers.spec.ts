import { describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import type { EgressAuditEvent } from '@moonweaveai/orsus-experimental-environment-egress'
import { EnvironmentId, EnvironmentSnapshotId, type EnvironmentLifecycleEvent } from '@moonweaveai/orsus-experimental-environment'
import type { AuditStreamService, NewAuditStreamRecord } from '@moonweaveai/orsus-experimental-human-inbox/types'
import { egressRecord, lifecycleRecord, registerAuditProducers } from '../src/audit-producers.ts'

const id = EnvironmentId('env-1')
const base = { environmentId: id, owner: { kind: 'project', id: 'p1' }, at: 5 } as const
const snapshotId = EnvironmentSnapshotId('snap-1')

describe('lifecycleRecord', () => {
  it.each<[EnvironmentLifecycleEvent, Record<string, string | number | boolean>]>([
    [{ ...base, kind: 'suspended', reason: 'idle' }, { reason: 'idle' }],
    [{ ...base, kind: 'suspended', reason: 'requested', heldBy: 'watchdog' }, { reason: 'requested', heldBy: 'watchdog' }],
    [{ ...base, kind: 'hold-released', releasedBy: 'alice' }, { releasedBy: 'alice' }],
    [{ ...base, kind: 'resumed', from: 'stopped' }, { from: 'stopped' }],
    [{ ...base, kind: 'destroyed', reason: 'requested', keepVolumes: true }, { reason: 'requested', keepVolumes: true }],
    [{ ...base, kind: 'snapshot-created', snapshotId, label: 'before' }, { snapshotId }],
    [{ ...base, kind: 'snapshot-created', snapshotId, label: 'before', beforeAction: 'environment-destroy' }, { snapshotId, beforeAction: 'environment-destroy' }],
    [{ ...base, kind: 'restored', snapshotId, label: 'before' }, { snapshotId }],
    [{ ...base, kind: 'restore-refused', snapshotId, outcome: 'rejected' }, { snapshotId, outcome: 'rejected' }],
    [{ ...base, kind: 'gui-started', services: ['display', 'vnc'] }, { services: 'display,vnc' }],
    [{ ...base, kind: 'gui-stopped', reason: 'idle' }, { reason: 'idle' }],
  ])('records %j with ids and kinds only', (event, facts) => {
    expect(lifecycleRecord(event)).toEqual({
      kind: 'environment-lifecycle',
      actor: { kind: 'system', source: 'environment' },
      subject: id,
      summary: `environment ${event.kind}`,
      detail: { kind: event.kind, ownerKind: 'project', ownerId: 'p1', eventAt: 5, ...facts },
    })
  })
})

describe('egressRecord', () => {
  const event = (overrides: Partial<EgressAuditEvent> = {}): EgressAuditEvent => ({
    seq: 3, timestamp: 9, component: 'gateway', environmentId: id, action: 'http-forward', target: 'example.com:443',
    decision: 'allow', posture: 'balanced', tainted: false, reason: 'allowed by policy', ...overrides,
  })

  it('leaves out allowed traffic unless asked and keeps denials and policy changes', () => {
    expect(egressRecord(event(), false)).toBeUndefined()
    expect(egressRecord(event({ action: 'policy-update' }), false)).toMatchObject({ summary: 'egress allow policy-update' })
    expect(egressRecord(event({ action: 'taint-change' }), false)).toBeDefined()
    expect(egressRecord(event({ action: 'browsing-change' }), false)).toBeDefined()
    expect(egressRecord(event({ action: 'tunnel-revoke' }), false)).toBeDefined()
    expect(egressRecord(event(), true)).toMatchObject({ summary: 'egress allow http-forward' })
  })

  it('names the agent and method of a request', () => {
    expect(egressRecord(event({ agentId: 'agent-7', method: 'CONNECT' }), true)?.detail).toMatchObject({ agentId: 'agent-7', method: 'CONNECT' })
    expect(egressRecord(event(), true)?.detail).not.toHaveProperty('agentId')
    expect(egressRecord(event(), true)?.detail).not.toHaveProperty('method')
  })

  it('records a denial with its code and target', () => {
    expect(egressRecord(event({ decision: 'deny', errorCode: 'EGRESS_DENIED', reason: 'host not allowed' }), false)).toEqual({
      kind: 'egress-decision',
      actor: { kind: 'system', source: 'environment-egress' },
      subject: id,
      summary: 'egress deny http-forward',
      detail: {
        egressSeq: 3, component: 'gateway', action: 'http-forward', target: 'example.com:443', decision: 'deny', posture: 'balanced',
        tainted: false, errorCode: 'EGRESS_DENIED', reason: 'host not allowed',
      },
    })
  })
})

describe('registerAuditProducers', () => {
  const lifecycle: EnvironmentLifecycleEvent = { ...base, kind: 'suspended', reason: 'idle' }

  function setup(stream: () => AuditStreamService | undefined) {
    const ctx = new Context()
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => undefined)
    registerAuditProducers(ctx, { includeEgressAllows: false, stream })
    return { ctx, warn }
  }

  it('appends lifecycle events and recorded egress events to the stream', () => {
    const appended: NewAuditStreamRecord[] = []
    const appendOptions: unknown[] = []
    const { ctx } = setup(() => ({
      append: (record, options) => {
        appended.push(record)
        appendOptions.push(options)
        return Promise.resolve({ ...record, seq: 1, at: 0, detail: record.detail ?? {} })
      },
      read: () => [],
    }))
    ctx.emit('environment/lifecycle', lifecycle)
    ctx.emit('egress/audit', {
      seq: 1, timestamp: 1, component: 'dns', environmentId: id, action: 'dns-resolve', target: 'a.example', decision: 'allow',
      posture: 'balanced', tainted: false, reason: 'ok',
    })
    ctx.emit('egress/audit', {
      seq: 2, timestamp: 2, component: 'dns', environmentId: id, action: 'dns-resolve', target: 'b.example', decision: 'deny',
      posture: 'strict', tainted: true, reason: 'no', errorCode: 'EGRESS_DENIED',
    })
    expect(appended.map(record => record.summary)).toEqual(['environment suspended', 'egress deny dns-resolve'])
    expect(appendOptions).toEqual([{ redact: true }, { redact: true }])
  })

  it('logs one warning while the stream is missing and a warning for a failed append', async () => {
    let stream: AuditStreamService | undefined
    const { ctx, warn } = setup(() => stream)
    ctx.emit('environment/lifecycle', lifecycle)
    ctx.emit('environment/lifecycle', lifecycle)
    expect(warn).toHaveBeenCalledOnce()
    stream = { append: () => Promise.reject(new Error('disk full')), read: () => [] }
    ctx.emit('environment/lifecycle', lifecycle)
    await vi.waitFor(() => { expect(warn).toHaveBeenCalledTimes(2) })
    expect(warn.mock.calls[1]?.[0]).toContain("environment-lifecycle for 'env-1'")
    stream = undefined
    ctx.emit('environment/lifecycle', lifecycle)
    expect(warn).toHaveBeenCalledTimes(3)
  })
})
