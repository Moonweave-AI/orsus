import { describe, expect, it } from 'vitest'
import { parseScheduleCadence } from '../src/cadence.ts'

const weekly = (days: number[], minute = 540) => ({ kind: 'schedule', weekly: { days, minute } })
const cron = (expression: string) => ({ kind: 'schedule', cron: expression })
const EVERY_DAY = [0, 1, 2, 3, 4, 5, 6]
const WEEKDAYS = [1, 2, 3, 4, 5]

describe('parseScheduleCadence', () => {
  it.each([
    ['Daily 09:00', weekly(EVERY_DAY)],
    ['Every day at 08:30', weekly(EVERY_DAY, 510)],
    ['每天 09:00', weekly(EVERY_DAY)],
    ['每日', weekly(EVERY_DAY)],
    ['Weekdays at 18:00', weekly(WEEKDAYS, 1080)],
    ['工作日 18:00', weekly(WEEKDAYS, 1080)],
    ['Mondays', weekly([1])],
    ['Fridays at 16:00', weekly([5], 960)],
    ['Mon, Wed 09:00', weekly([1, 3])],
    ['Weekly on Saturday and Sunday', weekly([0, 6])],
    ['每周一', weekly([1])],
    ['每周五 16:00', weekly([5], 960)],
    ['每周 一、三 09:00', weekly([1, 3])],
    ['周二、周四', weekly([2, 4])],
    ['星期天 10：15', weekly([0], 615)],
    ['1st of the month', cron('0 9 1 * *')],
    ['1st of the month at 10:00', cron('0 10 1 * *')],
    ['Monthly on the 15th 07:05', cron('5 7 15 * *')],
    ['每月 1 日', cron('0 9 1 * *')],
    ['每月1号 10:00', cron('0 10 1 * *')],
    ['Every 30m', { kind: 'schedule', everyMinutes: 30 }],
    ['Every 2 hours', { kind: 'schedule', everyMinutes: 120 }],
    ['每 2 小时', { kind: 'schedule', everyMinutes: 120 }],
    ['15 8 * * 1-5', cron('15 8 * * 1-5')],
    ['Cron 0 9 * * 1', cron('0 9 * * 1')],
  ])('reads %s', (text, expected) => {
    expect(parseScheduleCadence(text)).toEqual(expected)
  })

  it.each(['', 'Weekly', 'Monthly', '每周', '每月', '每月 32 日', 'Daily 25:00', 'every 0m', 'Manual only', 'fortnightly on Monday', 'Mondays at noon', '每两周周一'])(
    'refuses %j instead of picking another schedule',
    (text) => {
      expect(parseScheduleCadence(text)).toBeUndefined()
    },
  )
})

it('reads Chinese day lists and both interval units', () => {
  expect(parseScheduleCadence('每周一、三 09:30')).toMatchObject({ weekly: { days: [1, 3], minute: 570 } })
  expect(parseScheduleCadence('每隔 2 小时')).toMatchObject({ everyMinutes: 120 })
  expect(parseScheduleCadence('every 15 minutes')).toMatchObject({ everyMinutes: 15 })
})

it('states no offset for a written time, so the engine reads it in a zone', () => {
  for (const text of ['daily 09:00', '0 9 * * *', 'monthly on the 3rd']) {
    expect(parseScheduleCadence(text)).not.toHaveProperty('utcOffsetMinutes')
  }
})
