import { describe, expect, it } from 'vitest'
import { ExtractionId } from '@moonweaveai/cantilune-experimental-memory'
import { SessionId, SessionSeq } from '@moonweaveai/cantilune-session'
import { commitmentDomainSpec } from '../src/commitments-schema.ts'
import { CommitmentLedger } from '../src/commitments.ts'
import { ResidentId } from '../src/types.ts'
import type { CommitmentSpec } from '../src/commitments-types.ts'
import { bootStorage, makeRoot } from './harness.ts'

const owner = ResidentId('owner')
const asOf = Date.parse('2026-11-10T11:00:00Z')
const day = 24 * 60 * 60 * 1_000
const spec: CommitmentSpec = {
  residentId: owner,
  to: { kind: 'human', principal: 'member-id' },
  what: 'Publish the incident timeline',
  due: asOf,
  sourceSession: SessionId('thread-id'),
  sourceSeq: SessionSeq(17),
}
const candidate = { extraction: ExtractionId('extraction-id'), ordinal: 0 }

async function setup() {
  const { facility } = await bootStorage(await makeRoot())
  const domain = await facility.open(commitmentDomainSpec)
  return { domain, facility, ledger: new CommitmentLedger(domain) }
}

describe('commitment ledger', () => {
  it('records an authorized obligation with the verified member and exact Session evidence', async () => {
    const { domain, ledger } = await setup()
    const record = await ledger.record(spec)
    expect(record).toMatchObject({ ...spec, state: 'open' })
    expect(domain.table('commitments').get(record.id)).toEqual(record)
    expect(domain.table('promotions').size).toBe(0)
  })

  it('consumes an exact extraction and ordinal once across concurrent attempts and reopen', async () => {
    const { domain, facility, ledger } = await setup()
    const [first, repeated] = await Promise.all([ledger.record(spec, candidate), ledger.record(spec, candidate)])
    expect(repeated).toEqual(first)
    expect(domain.table('promotions').size).toBe(1)
    expect(domain.table('commitments').size).toBe(1)

    const second = await ledger.record(spec, { ...candidate, ordinal: 1 })
    const third = await ledger.record(spec, { ...candidate, extraction: ExtractionId('another-extraction') })
    expect(new Set([first.id, second.id, third.id]).size).toBe(3)

    await domain.close()
    const reopened = await facility.open(commitmentDomainSpec)
    const afterRestart = await new CommitmentLedger(reopened).record(spec, candidate)
    expect(afterRestart).toEqual(first)
    expect(reopened.table('promotions').size).toBe(3)
    expect(reopened.table('commitments').size).toBe(3)
  })

  it('refuses a conflicting obligation or an invalid candidate position without adding a row', async () => {
    const { domain, ledger } = await setup()
    const first = await ledger.record(spec, candidate)
    await expect(ledger.record({ ...spec, residentId: ResidentId('foreign') }, candidate))
      .rejects.toMatchObject({ code: 'commitment-promotion-conflict' })
    await expect(ledger.record(spec, { ...candidate, ordinal: -1 }))
      .rejects.toMatchObject({ code: 'input-invalid' })
    await expect(ledger.record(spec, { ...candidate, extraction: ExtractionId('') }))
      .rejects.toMatchObject({ code: 'input-invalid' })
    await expect(ledger.record({ ...spec, what: '  ' }, { ...candidate, ordinal: 1 }))
      .rejects.toMatchObject({ code: 'input-invalid' })
    expect([...domain.table('commitments').entries()]).toEqual([[first.id, first]])
    expect(domain.table('promotions').size).toBe(1)
  })

  it('halts a retry when a stored promotion references a missing obligation', async () => {
    const { domain, ledger } = await setup()
    const first = await ledger.record(spec, candidate)
    await domain.table('commitments').delete(first.id)
    await expect(ledger.record(spec, candidate)).rejects.toThrow('refers to missing commitment')
    expect(domain.table('promotions').size).toBe(1)
    expect(domain.table('commitments').size).toBe(0)
  })

  it('includes overdue and exactly 24-hour deadlines and excludes other residents and closed commitments', async () => {
    const { domain, ledger } = await setup()
    const overdue = await ledger.record({ ...spec, due: asOf - 1 })
    const due = await ledger.record({ ...spec, due: asOf + day })
    const sameDeadline = await ledger.record({ ...spec, due: asOf + day, what: 'Send the update' })
    await ledger.record({ ...spec, due: asOf + day + 1 })
    await ledger.record({ ...spec, residentId: ResidentId('another-resident') })
    const completed = await ledger.record(spec)
    await domain.table('commitments').put(completed.id, { ...completed, state: 'done' })
    expect(ledger.due(owner, asOf)).toEqual([overdue, ...[due, sameDeadline].sort((a, b) => a.id.localeCompare(b.id))])
  })
})

it('hands a future commitment to a new resident without changing its counterparty or Session evidence', async () => {
  const { ledger, domain } = await setup()
  const original = await ledger.record({ ...spec, due: asOf + 100 * day })
  const successor = ResidentId('successor')
  expect(ledger.due(owner, asOf)).toEqual([])
  expect(ledger.open(owner)).toEqual([original])
  await ledger.handoff('handoff', original, { kind: 'agent', resident: successor })
  expect(ledger.open(owner)).toEqual([])
  expect(ledger.open(successor)).toEqual([{ ...original, owner: { kind: 'agent', resident: successor } }])
  expect(ledger.due(successor, asOf + 100 * day)).toHaveLength(1)
  await ledger.handoff('handoff', original, { kind: 'agent', resident: successor })
  await expect(ledger.handoff('handoff', original, { kind: 'human', principal: 'other' })).rejects.toThrow()
  await domain.close()
})

it('replays the original promoted candidate after ownership changes without creating or replacing an obligation', async () => {
  const { ledger, domain } = await setup()
  const original = await ledger.record(spec, candidate)
  await ledger.handoff('handoff', original, { kind: 'human', principal: 'coordinator' })
  const replayed = await ledger.record(spec, candidate)
  expect(replayed).toEqual({ ...original, owner: { kind: 'human', principal: 'coordinator' } })
  expect(domain.table('commitments').size).toBe(1)
  await expect(ledger.record({ ...spec, what: 'different obligation' }, candidate)).rejects.toThrow()
  await domain.close()
})
