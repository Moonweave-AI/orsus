/** W04 DST-aware next-3 scheduling, idempotent catch-up window, and Automations vs Customize separation tests. */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { firesBetween, nextFireInTimeZone, nextFiresInTimeZone } from '../src/index.ts'

describe('W04 DST-aware next-fire and preview', () => {
  it('skips nonexistent spring-forward wall times in America/New_York and returns exact next-3 UTC instants', () => {
    // 2026-03-08 02:00 EST jumps to 03:00 EDT; 02:30 does not exist on 2026-03-08.
    const timing = { cron: '30 2 * * *', utcOffsetMinutes: 0 }
    const start = Date.UTC(2026, 2, 7, 6, 0, 0) // 2026-03-07 01:00 EST
    const preview = nextFiresInTimeZone(timing, start, 3, 'America/New_York')
    expect(preview).toEqual([
      Date.UTC(2026, 2, 7, 7, 30, 0), // 2026-03-07 02:30 EST (-5h)
      Date.UTC(2026, 2, 9, 6, 30, 0), // 2026-03-09 02:30 EDT (-4h); 03-08 skipped
      Date.UTC(2026, 2, 10, 6, 30, 0), // 2026-03-10 02:30 EDT (-4h)
    ])
  })

  it('fires once on fall-back ambiguous wall times in America/New_York without duplicating the second pass', () => {
    // 2026-11-01 01:30 occurs twice (05:30 UTC EDT and 06:30 UTC EST); fire once on 05:30 UTC only.
    const timing = { cron: '30 1 * * *', utcOffsetMinutes: 0 }
    const start = Date.UTC(2026, 9, 31, 4, 0, 0) // 2026-10-31 00:00 EDT
    const preview = nextFiresInTimeZone(timing, start, 3, 'America/New_York')
    expect(preview).toEqual([
      Date.UTC(2026, 9, 31, 5, 30, 0), // 2026-10-31 01:30 EDT (-4h)
      Date.UTC(2026, 10, 1, 5, 30, 0), // 2026-11-01 01:30 EDT (-4h, first occurrence only)
      Date.UTC(2026, 10, 2, 6, 30, 0), // 2026-11-02 01:30 EST (-5h)
    ])
  })

  it('supports non-DST IANA zones, interval delegation, bounded catch-up, and rejects invalid zones', () => {
    const start = Date.UTC(2026, 10, 13, 0, 0, 0)
    const shanghai = nextFiresInTimeZone({ weekly: { days: [5], minute: 9 * 60 }, utcOffsetMinutes: 0 }, start, 3, 'Asia/Shanghai')
    expect(shanghai).toEqual([
      Date.UTC(2026, 10, 13, 1, 0, 0),
      Date.UTC(2026, 10, 20, 1, 0, 0),
      Date.UTC(2026, 10, 27, 1, 0, 0),
    ])

    expect(nextFireInTimeZone({ everyMinutes: 15 }, start, 'UTC')).toBe(start + 15 * 60_000)
    expect(() => nextFireInTimeZone({ everyMinutes: 15 }, start, 'Mars/Olympus')).toThrow(RangeError)

    // Bounded catch-up window never floods past `limit`.
    const caughtUp = firesBetween({ everyMinutes: 5 }, start, start + 60 * 60_000, 3)
    expect(caughtUp).toEqual([start + 5 * 60_000, start + 10 * 60_000, start + 15 * 60_000])
  })

  it('keeps Automations and Customize routes and sidebar order strictly distinct', () => {
    const src = readFileSync(
      resolve(import.meta.dirname, '../../client-ui-customize/src/client/index.ts'),
      'utf8',
    )
    expect(src).toContain("export const AUTOMATIONS_PANEL_ID = 'automations'")
    expect(src).toContain('id: AUTOMATIONS_PANEL_ID, order: 40')
    expect(src).toContain('id: PANEL_ID, order: 44')
  })
})
