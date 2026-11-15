import { describe, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import type { Context as ContextType } from '@moonweaveai/cordis'
import { ResidentId } from '@moonweaveai/dsh-experimental-resident/types'
import { dutyActivationReader, parseDutyActivations, readDutyActivations } from '../src/experiments-ledger.ts'
import { ExperimentLedgerFailed } from '../src/experiments-errors.ts'

const residentId = ResidentId('resident-1')

function contextReturning(value: unknown): ContextType {
  const ctx = new Context()
  ctx.provide('duties', value)
  return ctx
}

describe('duty ledger pages', () => {
  it('returns an empty page when duties are absent, not an object, or have no ledger function', async () => {
    const empty = { rows: [], truncated: false, untrusted: false }
    expect(await readDutyActivations(new Context(), residentId, 0, 1, 10)).toEqual(empty)
    expect(await readDutyActivations(contextReturning(null), residentId, 0, 1, 10)).toEqual(empty)
    expect(await readDutyActivations(contextReturning(1), residentId, 0, 1, 10)).toEqual(empty)
    expect(await readDutyActivations(contextReturning({}), residentId, 0, 1, 10)).toEqual(empty)
    expect(await readDutyActivations(contextReturning({ ledger: 1 }), residentId, 0, 1, 10)).toEqual(empty)
  })

  it('wraps a ledger failure and a non-list', async () => {
    const failing = contextReturning({ ledger: () => Promise.reject(new Error('down')) })
    await expect(readDutyActivations(failing, residentId, 0, 1, 10)).rejects.toMatchObject({
      code: 'experiment-ledger-failed', cause: expect.any(Error) as Error,
    })
    const odd = contextReturning({ ledger: () => ({ rows: [] }) })
    await expect(readDutyActivations(odd, residentId, 0, 1, 10)).rejects.toBeInstanceOf(ExperimentLedgerFailed)
    expect(new ExperimentLedgerFailed(residentId).cause).toBeUndefined()
  })

  it('keeps admitted triggers and marks a malformed admitted trigger untrusted', () => {
    const page = parseDutyActivations([
      { decision: { decision: 'activated' }, eventId: 'e1', dutyId: 'duty-1', occurredAt: 1 },
      { decision: { decision: 'coalesced' }, eventId: 'e2', dutyId: 'duty-1', occurredAt: 2 },
      { decision: { decision: 'dropped' }, eventId: 'e3', dutyId: 'duty-1', occurredAt: 3 },
      { decision: { decision: 'deferred' }, eventId: 'e4', dutyId: 'duty-1', occurredAt: 4 },
      { decision: { decision: 'activated' } },
      { decision: { decision: 'activated' }, eventId: '', dutyId: 'duty-1', occurredAt: 5 },
      { decision: { decision: 'activated' }, eventId: 'ok', dutyId: '', occurredAt: 5 },
      { decision: { decision: 'activated' }, eventId: 'ok2', dutyId: 'duty-1', occurredAt: -1 },
      { decision: { decision: 'activated' }, eventId: 'ok3', dutyId: 'duty-1', occurredAt: 1.5 },
      { decision: { decision: 'activated' }, eventId: 'ok4', dutyId: 'duty-1', occurredAt: '5' },
      { decision: { decision: 'activated' }, eventId: 'bad\n', dutyId: 'duty-1', occurredAt: 6 },
      { decision: { decision: 'activated' }, eventId: 'x'.repeat(201), dutyId: 'duty-1', occurredAt: 7 },
      { decision: 1, eventId: 'n', dutyId: 'duty-1', occurredAt: 8 },
      { decision: null, eventId: 'n2', dutyId: 'duty-1', occurredAt: 8 },
      { decision: { decision: 'nope' }, eventId: 'n3', dutyId: 'duty-1', occurredAt: 8 },
      { decision: {}, eventId: 'n4', dutyId: 'duty-1', occurredAt: 8 },
      4,
      null,
    ], residentId, 100)
    expect(page.truncated).toBe(false)
    expect(page.untrusted).toBe(true)
    expect(page.rows).toEqual([
      { triggerId: 'e1', dutyId: 'duty-1', at: 1 },
      { triggerId: 'e2', dutyId: 'duty-1', at: 2 },
    ])
  })

  it('marks a page truncated when the ledger returns more rows than the limit', () => {
    const rows = [
      { decision: { decision: 'activated' }, eventId: 'e1', dutyId: 'duty-1', occurredAt: 1 },
      { decision: { decision: 'activated' }, eventId: 'e2', dutyId: 'duty-1', occurredAt: 2 },
    ]
    expect(parseDutyActivations(rows, residentId, 1)).toMatchObject({ truncated: true, untrusted: false })
    expect(parseDutyActivations(rows, residentId, 2).truncated).toBe(false)
    expect(() => { parseDutyActivations({}, residentId, 1) }).toThrow(ExperimentLedgerFailed)
  })

  it('asks the ledger for one extra row and returns admitted triggers', async () => {
    const seen: { since: number; until: number; limit: number }[] = []
    const ctx = contextReturning({
      ledger: (_resident: ResidentId, range: { since: Date; until: Date; limit: number }) => {
        seen.push({ since: range.since.getTime(), until: range.until.getTime(), limit: range.limit })
        return [{ decision: { decision: 'activated' }, eventId: 'e', dutyId: 'duty-1', occurredAt: 5 }]
      },
    })
    const page = await dutyActivationReader(ctx, 3)(residentId, 1, 9)
    expect(seen).toEqual([{ since: 1, until: 9, limit: 4 }])
    expect(page.rows).toEqual([{ triggerId: 'e', dutyId: 'duty-1', at: 5 }])
  })
})
