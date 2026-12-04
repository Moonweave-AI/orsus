import { describe, expect, it } from 'vitest'
import { assertRule, hoursMatch, topicMatches } from '../src/index.ts'

describe('topic boundaries', () => {
  it('match a topic exactly or as a child, ignoring case', () => {
    expect(topicMatches(['Finance'], ' finance ')).toBe(true)
    expect(topicMatches(['travel'], 'Travel/flights')).toBe(true)
    expect(topicMatches(['travel'], 'travelogue')).toBe(false)
    expect(topicMatches(['travel'], 'work')).toBe(false)
  })
})

describe('hours boundaries', () => {
  const night = [{ start: '22:00', end: '07:00' }]

  it('hold inside a same-day window and not at its end', () => {
    const day = [{ start: '09:00', end: '17:00' }]
    expect(hoursMatch(day, 'UTC', new Date('2026-12-04T09:00:00Z'))).toBe(true)
    expect(hoursMatch(day, 'UTC', new Date('2026-12-04T16:59:00Z'))).toBe(true)
    expect(hoursMatch(day, 'UTC', new Date('2026-12-04T17:00:00Z'))).toBe(false)
    expect(hoursMatch(day, 'UTC', new Date('2026-12-04T08:59:00Z'))).toBe(false)
  })

  it('cross midnight on both sides', () => {
    expect(hoursMatch(night, 'UTC', new Date('2026-12-04T23:30:00Z'))).toBe(true)
    expect(hoursMatch(night, 'UTC', new Date('2026-12-05T06:59:00Z'))).toBe(true)
    expect(hoursMatch(night, 'UTC', new Date('2026-12-05T07:00:00Z'))).toBe(false)
    expect(hoursMatch(night, 'UTC', new Date('2026-12-04T12:00:00Z'))).toBe(false)
  })

  it('belong to the starting day when days are listed', () => {
    const fridayNight = [{ days: ['fri' as const], start: '22:00', end: '07:00' }]
    expect(hoursMatch(fridayNight, 'UTC', new Date('2026-12-04T23:00:00Z'))).toBe(true)
    expect(hoursMatch(fridayNight, 'UTC', new Date('2026-12-05T03:00:00Z'))).toBe(true)
    expect(hoursMatch(fridayNight, 'UTC', new Date('2026-12-05T23:00:00Z'))).toBe(false)
    expect(hoursMatch(fridayNight, 'UTC', new Date('2026-12-06T03:00:00Z'))).toBe(false)
  })

  it('wrap from Monday back to Sunday', () => {
    const sundayNight = [{ days: ['sun' as const], start: '22:00', end: '07:00' }]
    expect(hoursMatch(sundayNight, 'UTC', new Date('2026-12-07T03:00:00Z'))).toBe(true)
  })

  it('are evaluated in the rule time zone', () => {
    const at = new Date('2026-12-05T06:30:00Z')
    expect(hoursMatch(night, 'UTC', at)).toBe(true)
    expect(hoursMatch(night, 'Asia/Tokyo', at)).toBe(false)
    expect(hoursMatch(night, 'America/Los_Angeles', at)).toBe(true)
  })
})

describe('rule validation', () => {
  it.each([
    ['no topics', { kind: 'topics' as const, topics: [] }],
    ['a blank topic', { kind: 'topics' as const, topics: [' '] }],
    ['no windows', { kind: 'hours' as const, windows: [], timeZone: 'UTC' }],
    ['an unknown zone', { kind: 'hours' as const, windows: [{ start: '09:00', end: '10:00' }], timeZone: 'Mars/Base' }],
    ['a malformed time', { kind: 'hours' as const, windows: [{ start: '9:00', end: '10:00' }], timeZone: 'UTC' }],
    ['an empty window', { kind: 'hours' as const, windows: [{ start: '09:00', end: '09:00' }], timeZone: 'UTC' }],
    ['an empty day list', { kind: 'hours' as const, windows: [{ days: [], start: '09:00', end: '10:00' }], timeZone: 'UTC' }],
  ])('rejects %s', (_label, rule) => {
    expect(() => { assertRule(rule) }).toThrow(expect.objectContaining({ code: 'USER_MODEL_INVALID_REQUEST' }))
  })

  it('accepts valid rules', () => {
    expect(() => { assertRule({ kind: 'topics', topics: ['finance'] }) }).not.toThrow()
    expect(() => { assertRule({ kind: 'hours', windows: [{ start: '22:00', end: '07:00' }], timeZone: 'UTC' }) }).not.toThrow()
  })
})
