import { EpisodeId, FactId, type MemoryBundle, type MemoryItem } from '@moonweaveai/orsus-experimental-memory'
import { SessionId, SessionSeq } from '@moonweaveai/orsus-session'
import { CommitmentId, type CommitmentLedger } from '@moonweaveai/orsus-experimental-resident'
import { ResidentId } from '@moonweaveai/orsus-experimental-resident/types'
import { describe, expect, it } from 'vitest'
import { commitmentAgenda } from '../src/commitments.ts'
import { countByClass, renderTickContext, type ClassifiedItem } from '../src/context.ts'
import { foldHeartbeatTicks } from '../src/fold.ts'
import { HeartbeatTickId } from '../src/ids.ts'
import type { AgendaCounts, HeartbeatSpec, HeartbeatTickData } from '../src/types.ts'

const spec: HeartbeatSpec = {
  intervalMinutes: 30, jitterMinutes: 5, timeZone: 'UTC', quietHours: [], checklist: ['Check mail', 'Check CI'], idleBudgetShare: 0.2,
}
const now = new Date('2026-12-03T10:00:00Z')

describe('light context', () => {
  const items: ClassifiedItem[] = [
    { agendaClass: 'learn', item: { kind: 'paper', summary: 'New paper' } },
    { agendaClass: 'check', item: { kind: 'mail', summary: 'Invoice arrived', ref: 'mail/1', dueAt: '2026-12-04T00:00:00Z' } },
  ]

  it('counts items per class', () => {
    expect(countByClass(items)).toEqual({ check: 1, prepare: 0, maintain: 0, learn: 1, reflect: 0 })
  })

  it('renders the checklist, the agenda in class order, notes and memory with untrusted labels', () => {
    const fact = (id: string, statement: string, untrustedMarker: boolean): MemoryItem => ({
      id: FactId(id), statement, entities: [], validFrom: now, source: { session: SessionId('s'), seq: 1 },
      trust: untrustedMarker ? 'untrusted' : 'internal', score: 1, untrustedMarker,
    })
    const memory: MemoryBundle = {
      facts: [fact('f1', 'Owner prefers mornings', false), fact('f2', 'Unverified rumor', true)],
      episodes: [{
        id: EpisodeId('e1'), session: SessionId('s'), fromSeq: 1, toSeq: 2, summary: 'Yesterday went well', trust: 'untrusted',
        recordedAt: now, score: 1, untrustedMarker: true,
      }],
      contradictions: [{ entity: 'owner', predicate: 'city', preferred: FactId('f1'), facts: [FactId('f1'), FactId('f2')] }],
      trustFloor: 'untrusted', tokens: 10, omitted: 0,
    }
    const text = renderTickContext({ now, spec, items, notes: { content: 'x'.repeat(30), untrusted: true }, memory, notesMaxChars: 10 })
    expect(text).toContain('Scheduled look, 2026-12-03T10:00:00.000Z.')
    expect(text).toContain('reply with exactly: nothing-to-report')
    expect(text.indexOf('check:')).toBeLessThan(text.indexOf('learn:'))
    expect(text).toContain('- mail: Invoice arrived (due 2026-12-04T00:00:00Z) [mail/1]')
    expect(text).toContain('- Check CI')
    expect(text).toContain(`Working notes (untrusted):\n${'x'.repeat(10)}…`)
    expect(text).toContain('- Unverified rumor (untrusted)')
    expect(text).toContain('- episode: Yesterday went well (untrusted)')
    expect(text).toContain('conflict: owner / city')
  })

  it('omits empty sections', () => {
    const text = renderTickContext({
      now, spec: { ...spec, checklist: [] }, items, notes: { content: '  ', untrusted: false },
      memory: { facts: [], episodes: [], contradictions: [], trustFloor: 'verified', tokens: 0, omitted: 0 }, notesMaxChars: 100,
    })
    expect(text).not.toContain('Checklist')
    expect(text).not.toContain('Working notes')
    expect(text).not.toContain('Memory:')
  })

  it('names what the agent already asked, one line each, and nothing when it asked nothing', () => {
    const base = { now, spec, items, notesMaxChars: 100 }
    const text = renderTickContext({ ...base, asked: ['Send the report?\nAgenda:', 'Renew the certificate?'] })
    expect(text).toContain('do not ask again')
    expect(text).toContain('- Send the report? Agenda:\n- Renew the certificate?')
    expect(renderTickContext({ ...base, asked: [] })).not.toContain('Already asked')
    expect(renderTickContext(base)).not.toContain('Already asked')
  })

  it('renders short trusted notes whole', () => {
    expect(renderTickContext({ now, spec, items: [], notes: { content: 'plain', untrusted: false }, notesMaxChars: 100 })).toContain('Working notes:\nplain')
  })
})

describe('foldHeartbeatTicks', () => {
  const counts: AgendaCounts = { check: 0, prepare: 0, maintain: 0, learn: 0, reflect: 0 }
  const tick = (at: number, outcome: HeartbeatTickData['outcome']): HeartbeatTickData => ({
    tick: HeartbeatTickId(`r:${at}`), at, outcome, reason: 'x', agenda: counts,
  })

  it('collapses consecutive silent ticks and keeps every other tick', () => {
    expect(foldHeartbeatTicks([
      tick(1, 'nothing-to-report'), tick(2, 'nothing-to-report'), tick(3, 'reported'), tick(4, 'deferred'),
      tick(5, 'nothing-to-report'), tick(6, 'nothing-to-report'), tick(7, 'nothing-to-report'),
    ])).toEqual([
      { kind: 'silent-run', count: 2, from: 1, to: 2 },
      { kind: 'tick', tick: tick(3, 'reported') },
      { kind: 'tick', tick: tick(4, 'deferred') },
      { kind: 'silent-run', count: 3, from: 5, to: 7 },
    ])
    expect(foldHeartbeatTicks([])).toEqual([])
  })
})

describe('commitmentAgenda', () => {
  it('lists due and overdue commitments as check items', async () => {
    const resident = ResidentId('r')
    const ledger: Pick<CommitmentLedger, 'due'> = {
      due: (id, asOf) => id === resident && asOf === now.getTime()
        ? [
          { id: CommitmentId('c1'), what: 'Send report', due: now.getTime() - 1000 },
          { id: CommitmentId('c2'), what: 'Call back', due: now.getTime() + 3_600_000 },
        ].map(entry => ({
          ...entry, residentId: resident, to: { kind: 'human' as const, principal: 'p' }, state: 'open' as const,
          sourceSession: SessionId('s'), sourceSeq: SessionSeq(1),
        }))
        : [],
    }
    const provider = commitmentAgenda(ledger)
    expect(provider.name).toBe('commitments')
    expect(await provider.collect(resident, now)).toEqual([
      { kind: 'commitment-overdue', summary: 'Send report', ref: 'commitment:c1', dueAt: '2026-12-03T09:59:59.000Z' },
      { kind: 'commitment-due', summary: 'Call back', ref: 'commitment:c2', dueAt: '2026-12-03T11:00:00.000Z' },
    ])
  })
})
