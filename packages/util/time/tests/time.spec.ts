import { afterEach, describe, expect, it, vi } from 'vitest'
import { canonicalClientTimeZone, localDayOf } from '@moonweaveai/orsus-util-time'

describe('localDayOf', () => {
  afterEach(() => { vi.unstubAllEnvs() })

  it.each([
    ['America/Los_Angeles', '2026-12-25T00:03:00Z', '2026-12-24'],
    ['Asia/Shanghai', '2026-12-24T23:30:00Z', '2026-12-25'],
    ['Asia/Kolkata', '2026-03-01T18:29:59Z', '2026-03-01'],
    ['UTC', '2026-12-25T00:00:00Z', '2026-12-25'],
  ])('names the calendar date people see in %s', (zone, instant, date) => {
    vi.stubEnv('TZ', zone)
    expect(localDayOf(Date.parse(instant))).toBe(Date.parse(`${date}T00:00:00Z`) / 86_400_000)
  })
})

describe('canonicalClientTimeZone', () => {
  it('accepts UTC and Area/Location names unchanged', () => {
    expect(canonicalClientTimeZone('UTC')).toBe('UTC')
    expect(canonicalClientTimeZone('Asia/Shanghai')).toBe('Asia/Shanghai')
    expect(canonicalClientTimeZone('Europe/London')).toBe('Europe/London')
  })

  it('answers the platform-canonical name rather than the alias asked for', () => {
    // A durable record is compared against the zone a later reader derives, so
    // an alias must not survive the boundary. Which name each alias group
    // resolves to is the runtime's ICU data, not this library's choice.
    const canonical = canonicalClientTimeZone('Asia/Chongqing')
    expect(canonical).not.toBe('Asia/Chongqing')
    expect(canonicalClientTimeZone(canonical ?? '')).toBe(canonical)
  })

  it('refuses blank, padded, abbreviated, and single-segment names', () => {
    for (const value of ['', ' ', ' UTC', 'UTC ', 'CST', 'GMT+8', 'Asia', 'utc']) {
      expect(canonicalClientTimeZone(value)).toBeUndefined()
    }
  })

  it('refuses a well-formed name the platform does not support', () => {
    expect(canonicalClientTimeZone('Not/A_Real_Zone')).toBeUndefined()
  })
})
