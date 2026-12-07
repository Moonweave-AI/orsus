/**
 * Seven simulated days of one resident's heartbeat on a fake clock. No model is called: a scripted rule answers each
 * tick, and the committed report pins how many ticks ran, stayed silent, reported, deferred, and what they spent.
 */
import { TriggerEventId, type AgendaItem, type DutyLedgerRecord } from '@moonweaveai/cantilune-experimental-duty'
import { TopicKey } from '@moonweaveai/cantilune-experimental-resident/types'
import { Session, SessionId } from '@moonweaveai/cantilune-session'
import { afterEach, describe, expect, it } from 'vitest'
import { beatEvent, createRig, runTurn, type Rig } from './harness.ts'

const STEP_MS = 30 * 60_000
const DAYS = 7
const SILENT_COST_USD = 0.02
const REPORT_COST_USD = 0.1
const TOKENS_PER_TICK = 800

interface Day {
  ticks: number
  silent: number
  reported: number
  empty: number
  deferred: Map<string, number>
  spendUsd: number
}

/** Deterministic pseudo-random sequence (linear congruential generator). */
function sequence(seed: number): () => number {
  let state = seed
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 0x1_0000_0000
  }
}

let rig: Rig | undefined
afterEach(async () => {
  await rig?.dispose()
  rig = undefined
})

async function simulate(): Promise<string> {
  const r = rig = await createRig()
  const random = sequence(20261207)
  const resident = r.addResident('sim', {
    heartbeat: {
      intervalMinutes: 30, jitterMinutes: 0, activeHours: { start: '08:00', end: '22:00' },
      quietHours: [{ start: '12:00', end: '13:00' }], checklist: ['Look for urgent mail'], idleBudgetShare: 0.2,
    },
    budget: { dailyCostLimitUsd: 2 },
  })
  const kinds = ['mail', 'calendar', 'urgent']
  r.service.registerAgenda('check', {
    name: 'inbox',
    collect: async () => {
      const roll = random()
      if (roll < 0.7) return []
      const kind = kinds[roll < 0.96 ? Math.floor((roll - 0.7) * 7.7) % 2 : 2] ?? 'mail'
      return [{ kind, summary: `${kind} item`, ref: `${kind}:${roll}` }]
    },
  })
  const days: Day[] = Array.from({ length: DAYS }, () => ({ ticks: 0, silent: 0, reported: 0, empty: 0, deferred: new Map(), spendUsd: 0 }))
  const beats = DAYS * 48
  for (let index = 0; index < beats; index++) {
    const now = r.clock.now()
    const day = days[Math.floor(index / 48)]!
    // Day 3 (index 2): a work thread holds the resident from 14:00 to 16:00.
    const hour = now.getUTCHours() + now.getUTCMinutes() / 60
    r.threads.set(resident, Math.floor(index / 48) === 2 && hour >= 14 && hour < 16
      ? [{ residentId: resident, topicKey: TopicKey('work-x'), sessionId: SessionId('w'), kind: 'work', state: 'open', lastActivityAt: 0 }]
      : [])
    // Day 5 (index 4): every reply is long, so the idle budget runs out.
    const heavy = Math.floor(index / 48) === 4
    const before = [...r.service.ticks(resident, { limit: 1 })]
    const verdict = await r.service.gate(resident, now)
    if (verdict.run) {
      const agenda: readonly AgendaItem[] = await r.service.agenda.collect(resident, now)
      if (agenda.length === 0) {
        await r.service.ledger.recordNoop(resident, beatEvent(resident, now))
        day.empty++
      } else {
        const payload = await r.service.compose(resident, agenda, now)
        const event = { ...beatEvent(resident, now), payload }
        await r.service.dispatch(event)
        const report = heavy || agenda.some(entry => entry.kind === 'urgent' || entry.kind === 'daily-retrospective')
        const session = Session.create(SessionId(`thread-${resident}`))
        runTurn(session, (e) => { r.service.observe(session, e) }, {
          eventIds: [event.id], answer: report ? 'Here is what needs your attention.' : 'nothing-to-report',
        })
        const cost = report ? REPORT_COST_USD * (heavy ? 4 : 1) : SILENT_COST_USD
        r.ledgerRows.push(ledgerRow(event.id, now.getTime(), cost))
        day.spendUsd += cost
        day.ticks++
        if (report) day.reported++
        else day.silent++
      }
    } else {
      await r.service.settled()
      const [latest] = r.service.ticks(resident, { limit: 1 })
      if (latest !== undefined && latest !== before[0]) day.deferred.set(latest.reason, (day.deferred.get(latest.reason) ?? 0) + 1)
    }
    await r.clock.advance(STEP_MS)
  }
  await r.service.settled()
  return render(days, r.service.spec(resident)?.idleBudgetShare ?? 0)
}

function ledgerRow(eventId: string, at: number, costUsd: number): DutyLedgerRecord {
  return {
    id: eventId, eventId: TriggerEventId(eventId), occurredAt: at, stageOutcomes: {},
    timings: { receivedAt: at, completedAt: at, durationMs: 0 },
    decision: { decision: 'dropped', reason: 'duplicate', eventId: TriggerEventId(eventId) },
    usage: [{ at, tokens: TOKENS_PER_TICK, costUsd, sessionId: SessionId('s'), turn: 1 }], createdAt: at,
  }
}

function render(days: readonly Day[], share: number): string {
  const lines = [
    'Heartbeat 7-day simulation (fake clock, scripted replies, no model calls)',
    `Resident: 30 minute ticks, active 08:00-22:00 UTC, quiet 12:00-13:00, daily cost limit 2.00 USD, idle share ${share}`,
    'Idle allowance per day: 0.40 USD',
    '',
    'day  ran  silent  reported  empty  deferred  spend-usd  deferral reasons',
  ]
  const total = { ran: 0, silent: 0, reported: 0, empty: 0, deferred: 0, spend: 0 }
  days.forEach((day, index) => {
    const deferred = [...day.deferred.values()].reduce((sum, count) => sum + count, 0)
    const reasons = [...day.deferred].sort(([a], [b]) => a.localeCompare(b)).map(([reason, count]) => `${reason}=${count}`).join(' ')
    lines.push([
      String(index + 1).padEnd(3), String(day.ticks).padStart(4), String(day.silent).padStart(7), String(day.reported).padStart(9),
      String(day.empty).padStart(6), String(deferred).padStart(9), day.spendUsd.toFixed(2).padStart(10), ` ${reasons}`,
    ].join(' ').trimEnd())
    total.ran += day.ticks
    total.silent += day.silent
    total.reported += day.reported
    total.empty += day.empty
    total.deferred += deferred
    total.spend += day.spendUsd
  })
  lines.push('', `total ran=${total.ran} silent=${total.silent} reported=${total.reported} empty=${total.empty} deferred=${total.deferred} spend-usd=${total.spend.toFixed(2)}`)
  return `${lines.join('\n')}\n`
}

describe('seven-day heartbeat simulation', () => {
  it('keeps messages few, defers when busy, and stays inside the idle budget', async () => {
    const report = await simulate()
    await expect(report).toMatchFileSnapshot('./simulation/seven-day-report.txt')
    const rows = report.split('\n').slice(5, 12).map(row => row.trim().split(/\s+/u).map(Number))
    for (const [, ran, , reported] of rows) {
      expect(ran).toBeLessThanOrEqual(28)
      expect(reported).toBeLessThanOrEqual(ran ?? 0)
    }
    for (const row of rows) expect(row[6]).toBeLessThanOrEqual(0.4 + REPORT_COST_USD * 4)
  })

  it('repeats the same report on a second run', async () => {
    const first = await simulate()
    await rig?.dispose()
    rig = undefined
    expect(await simulate()).toBe(first)
  })
})
