/** Calendar model: settings, time zones, week start, grids, item building, caps, and day buckets. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SpaceViewOwnerProps, SpaceViewRow } from '@moonweaveai/dsh-client-ui-space/client'
import { parseDay } from '../src/gantt/model.ts'
import {
  CALENDAR_DAY_LIST_CAP, CALENDAR_ITEM_CAP, CALENDAR_MAX_DAY, CALENDAR_MIN_DAY,
  bucketItems, buildCalendar, buildGrid, calendarSettings, clampDay, dayDate, navigationTarget, resolveZone,
  shiftMonth, validWeekStart, viewerZone, weekdayOf,
  type CalendarOccurrence, type CalendarSettings,
} from '../src/calendar/model.ts'

afterEach(() => {
  vi.restoreAllMocks()
})

type View = SpaceViewOwnerProps['view']
type Property = SpaceViewOwnerProps['properties'][number]

function makeView(config: View['config']): View {
  return {
    id: 'v1', spaceId: 's', databasePageId: 'db', name: 'Cal', kind: 'calendar', config,
    titleName: null, titleIcon: null, showAssignee: false, chartType: 'bar', chartPropertyId: null,
    filterPropertyId: null, filterEquals: null, sortPropertyId: null, groupPropertyId: null,
  }
}

function makeRow(id: string, title: string, extra: Partial<SpaceViewRow> = {}): SpaceViewRow {
  return {
    id, spaceId: 's', parentId: 'db', title, status: null, assigneeAgentId: null, createdBy: null,
    createdAt: '', updatedAt: '', lifecycle: 'active', ...extra,
  } as SpaceViewRow
}

function cell(pageId: string, propertyId: string, text: string): SpaceViewOwnerProps['values'][number] {
  return { id: `${pageId}-${propertyId}`, pageId, propertyId, text }
}

const day = (text: string): number => parseDay(text) ?? Number.NaN
const properties: Property[] = [
  { id: 'start', name: 'Start', type: 'date' },
  { id: 'end', name: 'End', type: 'date' },
  { id: 'kind', name: 'Kind', type: 'select' },
  { id: 'made', name: 'Made', type: 'created-time' },
  { id: 'edited', name: 'Edited', type: 'last-edited' },
]
const settings: CalendarSettings = { start: 'start', end: null, colorBy: null, includeRituals: true }
const NOW = Date.UTC(2026, 10, 13, 15, 0)

function build(patch: Partial<Parameters<typeof buildCalendar>[0]> = {}): ReturnType<typeof buildCalendar> {
  return buildCalendar({
    settings, properties, rows: [], values: [], occurrences: [], timeZone: 'UTC', weekStart: 1, now: NOW, ...patch,
  })
}

function occurrence(id: string, at: number, title = id): CalendarOccurrence {
  return { id, kind: 'standup', title, at }
}

describe('calendarSettings', () => {
  it('reads a single date, a date pair, and optional color', () => {
    expect(calendarSettings(makeView({ date: 'due', includeRituals: true }))).toEqual({ start: 'due', end: null, colorBy: null, includeRituals: true })
    expect(calendarSettings(makeView({ date: ['start', 'end'], colorBy: 'kind', includeRituals: false })))
      .toEqual({ start: 'start', end: 'end', colorBy: 'kind', includeRituals: false })
  })

  it('rejects unreadable configurations', () => {
    expect(calendarSettings(makeView(null))).toBeNull()
    expect(calendarSettings(makeView({ includeRituals: true }))).toBeNull()
    expect(calendarSettings(makeView({ date: '', includeRituals: true }))).toBeNull()
    expect(calendarSettings(makeView({ date: ['a', ''], includeRituals: true }))).toBeNull()
    expect(calendarSettings(makeView({ date: ['a', 'b', 'c'], includeRituals: true }))).toBeNull()
    expect(calendarSettings(makeView({ date: 'a' }))).toBeNull()
    expect(calendarSettings(makeView({ date: 'a', includeRituals: 'yes' }))).toBeNull()
    expect(calendarSettings(makeView({ date: 'a', colorBy: 3, includeRituals: true }))).toBeNull()
  })
})

describe('time zones', () => {
  it('places an instant on the local day of its zone around the month boundary', () => {
    const instant = Date.UTC(2026, 0, 31, 23, 30)
    expect(resolveZone('UTC')?.localDay(instant)).toBe(day('2026-01-31'))
    expect(resolveZone('Asia/Tokyo')?.localDay(instant)).toBe(day('2026-02-01'))
    expect(resolveZone('America/Los_Angeles')?.localDay(instant)).toBe(day('2026-01-31'))
    expect(resolveZone('America/Los_Angeles')?.localDay(Date.UTC(2026, 2, 1, 3, 0))).toBe(day('2026-02-28'))
  })

  it('handles the spring-forward gap and the fall-back repeat in New York', () => {
    const zone = resolveZone('America/New_York')
    expect(zone?.localDay(Date.UTC(2026, 2, 8, 4, 59))).toBe(day('2026-03-07'))
    expect(zone?.localTime(Date.UTC(2026, 2, 8, 4, 59))).toBe('23:59')
    expect(zone?.localDay(Date.UTC(2026, 2, 8, 6, 59))).toBe(day('2026-03-08'))
    expect(zone?.localTime(Date.UTC(2026, 2, 8, 6, 59))).toBe('01:59')
    expect(zone?.localTime(Date.UTC(2026, 2, 8, 7, 0))).toBe('03:00')
    expect(zone?.localTime(Date.UTC(2026, 10, 1, 5, 30))).toBe('01:30')
    expect(zone?.localTime(Date.UTC(2026, 10, 1, 6, 30))).toBe('01:30')
    expect(zone?.localDay(Date.UTC(2026, 10, 1, 6, 30))).toBe(day('2026-11-01'))
    expect(zone?.localDay(Date.UTC(2026, 10, 1, 3, 59))).toBe(day('2026-10-31'))
  })

  it('rejects unknown zones and instants outside the supported years', () => {
    expect(resolveZone('Mars/Olympus')).toBeNull()
    const zone = resolveZone('UTC')
    expect(zone?.localDay(Number.NaN)).toBeNull()
    expect(zone?.localDay(1e17)).toBeNull()
    expect(zone?.localDay(Date.parse('0050-06-01T00:00:00Z'))).toBeNull()
    expect(zone?.localDay(Date.parse('+010000-01-01T00:00:00Z'))).toBeNull()
    expect(zone?.localDay(Date.parse('0100-01-01T00:00:00Z'))).toBe(CALENDAR_MIN_DAY)
    expect(zone?.localDay(Date.parse('9999-12-31T23:59:59Z'))).toBe(CALENDAR_MAX_DAY)
  })

  it('reads the viewer zone and falls back to UTC when the runtime reports none', () => {
    expect(viewerZone()).not.toBe('')
    vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockReturnValue({ timeZone: '' } as Intl.ResolvedDateTimeFormatOptions)
    expect(viewerZone()).toBe('UTC')
  })
})

describe('week start and weekdays', () => {
  it('accepts only ISO weekdays 1 to 7', () => {
    expect([1, 7].every(validWeekStart)).toBe(true)
    expect([0, 8, 1.5, Number.NaN].some(validWeekStart)).toBe(false)
  })

  it('numbers weekdays from Monday', () => {
    expect(weekdayOf(0)).toBe(4)
    expect(weekdayOf(day('2026-11-09'))).toBe(1)
    expect(weekdayOf(day('2026-11-15'))).toBe(7)
    expect(weekdayOf(-1)).toBe(3)
  })
})

describe('grids', () => {
  it('builds a six-week month grid for a Monday start and five weeks for a Sunday start', () => {
    const monday = buildGrid(day('2026-11-13'), 'month', 1)
    expect(monday.weeks).toHaveLength(6)
    expect(monday.first).toBe(day('2026-10-26'))
    expect(monday.last).toBe(day('2026-12-06'))
    expect(monday.monthFirst).toBe(day('2026-11-01'))
    expect(monday.monthLast).toBe(day('2026-11-30'))
    expect(monday.columns).toEqual(monday.weeks[0])
    const sunday = buildGrid(day('2026-11-13'), 'month', 7)
    expect(sunday.weeks).toHaveLength(5)
    expect(sunday.first).toBe(day('2026-11-01'))
  })

  it('fits February to four or five weeks and counts leap years', () => {
    expect(buildGrid(day('2026-02-10'), 'month', 7).weeks).toHaveLength(4)
    expect(buildGrid(day('2026-02-10'), 'month', 1).weeks).toHaveLength(5)
    expect(buildGrid(day('2028-02-10'), 'month', 1).monthLast).toBe(day('2028-02-29'))
  })

  it('builds one week around the focused day', () => {
    const week = buildGrid(day('2026-11-13'), 'week', 1)
    expect(week.weeks).toEqual([[20766, 20767, 20768, 20769, 20770, 20771, 20772]])
    expect(week.first).toBe(day('2026-11-09'))
    expect(week.last).toBe(day('2026-11-15'))
    expect(buildGrid(day('2026-11-15'), 'week', 7).first).toBe(day('2026-11-15'))
  })

  it('clamps and shifts days', () => {
    expect(clampDay(CALENDAR_MIN_DAY - 5)).toBe(CALENDAR_MIN_DAY)
    expect(clampDay(CALENDAR_MAX_DAY + 5)).toBe(CALENDAR_MAX_DAY)
    expect(clampDay(5)).toBe(5)
    expect(shiftMonth(day('2026-01-31'), 1)).toBe(day('2026-02-28'))
    expect(shiftMonth(day('2028-02-29'), 12)).toBe(day('2029-02-28'))
    expect(shiftMonth(day('2026-01-15'), -1)).toBe(day('2025-12-15'))
    expect(shiftMonth(CALENDAR_MAX_DAY, 1)).toBe(CALENDAR_MAX_DAY)
    expect(dayDate(0).toISOString()).toBe('1970-01-01T00:00:00.000Z')
  })

  it('maps navigation keys', () => {
    const focus = day('2026-11-13')
    expect(navigationTarget('ArrowLeft', focus, 'month', 1)).toBe(focus - 1)
    expect(navigationTarget('ArrowRight', focus, 'month', 1)).toBe(focus + 1)
    expect(navigationTarget('ArrowUp', focus, 'month', 1)).toBe(focus - 7)
    expect(navigationTarget('ArrowDown', focus, 'month', 1)).toBe(focus + 7)
    expect(navigationTarget('Home', focus, 'month', 1)).toBe(day('2026-11-09'))
    expect(navigationTarget('End', focus, 'month', 1)).toBe(day('2026-11-15'))
    expect(navigationTarget('Home', focus, 'month', 7)).toBe(day('2026-11-08'))
    expect(navigationTarget('PageDown', focus, 'month', 1)).toBe(day('2026-12-13'))
    expect(navigationTarget('PageUp', focus, 'month', 1)).toBe(day('2026-10-13'))
    expect(navigationTarget('PageDown', focus, 'week', 1)).toBe(focus + 7)
    expect(navigationTarget('PageUp', focus, 'week', 1)).toBe(focus - 7)
    expect(navigationTarget('a', focus, 'month', 1)).toBeNull()
    expect(navigationTarget('ArrowLeft', CALENDAR_MIN_DAY, 'month', 1)).toBe(CALENDAR_MIN_DAY)
    expect(navigationTarget('ArrowRight', CALENDAR_MAX_DAY, 'month', 1)).toBe(CALENDAR_MAX_DAY)
  })
})

describe('buildCalendar problems', () => {
  it('reports an unreadable configuration, a bad zone, a bad week start, and a missing date property', () => {
    expect(build({ settings: null }).problem).toBe('invalid')
    expect(build({ timeZone: 'Nowhere/Land' }).problem).toBe('time-zone')
    expect(build({ weekStart: 0 }).problem).toBe('week-start')
    expect(build({ weekStart: 2.5 }).problem).toBe('week-start')
    expect(build({ settings: { ...settings, start: 'gone' } }).problem).toBe('missing-dates')
  })

  it('keeps today for problem models, with the current time as fallback', () => {
    expect(build({ timeZone: 'Nowhere/Land' }).today).toBe(day('2026-11-13'))
    vi.spyOn(Date, 'now').mockReturnValue(Date.UTC(2026, 5, 1, 12))
    expect(build({ now: Number.NaN }).today).toBe(day('2026-06-01'))
    expect(build({ now: 1e17, timeZone: 'Nowhere/Land' }).today).toBe(Math.floor(1e17 / 86_400_000))
  })
})

describe('buildCalendar rows', () => {
  it('places dated rows, orders them, and counts undated rows', () => {
    const model = build({
      rows: [
        makeRow('b', 'Beta'), makeRow('a', 'Alpha'), makeRow('c', 'Alpha'), makeRow('d', 'Late'),
        makeRow('e', 'Empty'), makeRow('f', 'Bad'), makeRow('g', 'Feb 30'), makeRow('h', 'Old'), makeRow('i', 'Far'),
      ],
      values: [
        cell('a', 'start', '2026-11-05'), cell('b', 'start', '2026-11-05'), cell('c', 'start', '2026-11-05'),
        cell('d', 'start', '2026-12-01'), cell('f', 'start', 'soon'), cell('g', 'start', '2026-02-30'),
        cell('h', 'start', '0050-01-01'), cell('i', 'start', '10000-01-01'),
      ],
    })
    expect(model.problem).toBeNull()
    expect(model.items.map(item => item.id)).toEqual(['a', 'c', 'b', 'd'])
    expect(model.undated).toBe(5)
    expect(model.items[0]).toMatchObject({ kind: 'row', startDay: day('2026-11-05'), endDay: day('2026-11-05'), time: '', ritualKind: null, label: null })
  })

  it('spans start to end, and keeps a reversed or unreadable end on the start day', () => {
    const model = build({
      settings: { ...settings, end: 'end' },
      rows: [makeRow('a', 'Span'), makeRow('b', 'Reversed'), makeRow('c', 'Bad end'), makeRow('d', 'No end')],
      values: [
        cell('a', 'start', '2026-10-30'), cell('a', 'end', '2026-11-02'),
        cell('b', 'start', '2026-11-10'), cell('b', 'end', '2026-11-01'),
        cell('c', 'start', '2026-11-10'), cell('c', 'end', 'later'),
        cell('d', 'start', '2026-11-12'),
      ],
    })
    expect(model.items.map(item => [item.id, item.startDay, item.endDay])).toEqual([
      ['a', day('2026-10-30'), day('2026-11-02')],
      ['c', day('2026-11-10'), day('2026-11-10')],
      ['b', day('2026-11-10'), day('2026-11-10')],
      ['d', day('2026-11-12'), day('2026-11-12')],
    ])
    expect(model.missingEnd).toBe(false)
  })

  it('flags a removed end property and reads the color property as a label', () => {
    const model = build({
      settings: { ...settings, end: 'gone', colorBy: 'kind' },
      rows: [makeRow('a', 'Tagged'), makeRow('b', 'Blank')],
      values: [cell('a', 'start', '2026-11-05'), cell('a', 'kind', ' Launch '), cell('b', 'start', '2026-11-06'), cell('b', 'kind', ' ')],
    })
    expect(model.missingEnd).toBe(true)
    expect(model.items.map(item => item.label)).toEqual(['Launch', null])
    expect(build({ settings: { ...settings, colorBy: 'gone' }, rows: [makeRow('a', 'A')], values: [cell('a', 'start', '2026-11-05')] }).items[0]?.label).toBeNull()
  })

  it('reads created and edited timestamps in the calendar zone', () => {
    const rows = [makeRow('a', 'Created', { createdAt: '2026-03-08T04:59:00Z', updatedAt: '2026-03-08T07:00:00.000Z' })]
    const created = build({ settings: { ...settings, start: 'made' }, rows, timeZone: 'America/New_York' })
    expect(created.items[0]?.startDay).toBe(day('2026-03-07'))
    const edited = build({ settings: { ...settings, start: 'edited' }, rows, timeZone: 'America/New_York' })
    expect(edited.items[0]?.startDay).toBe(day('2026-03-08'))
    const offset = build({ rows: [makeRow('a', 'Offset')], values: [cell('a', 'start', '2026-03-08T23:30:00-05:00')], timeZone: 'Asia/Tokyo' })
    expect(offset.items[0]?.startDay).toBe(day('2026-03-09'))
    const local = build({ rows: [makeRow('a', 'Local')], values: [cell('a', 'start', '2026-03-08T23:30:00')], timeZone: 'Asia/Tokyo' })
    expect(local.items[0]?.startDay).toBe(day('2026-03-08'))
    const spaced = build({ rows: [makeRow('a', 'Spaced')], values: [cell('a', 'start', '2026-03-08 23:30:00-05:00')], timeZone: 'Asia/Tokyo' })
    expect(spaced.items[0]?.startDay).toBe(day('2026-03-09'))
    for (const text of ['2026-02-30T10:00:00Z', '2026-04-31T10:00:00Z', '2027-02-29T10:00:00Z', '2026-02-30 10:00:00+01:00', '2026-03-08T25:99:00Z']) {
      const rolled = build({ rows: [makeRow('a', 'Rolled')], values: [cell('a', 'start', text)] })
      expect(rolled.items).toEqual([])
      expect(rolled.undated).toBe(1)
    }
    expect(build({ rows: [makeRow('a', 'Leap')], values: [cell('a', 'start', '2028-02-29T10:00:00Z')] }).items[0]?.startDay).toBe(day('2028-02-29'))
    const impossible = build({ rows: [makeRow('a', 'Bad')], values: [cell('a', 'start', '2026-13-45T10:00:00Z')] })
    expect(impossible.items).toEqual([])
    expect(impossible.undated).toBe(1)
  })
})

describe('buildCalendar rituals', () => {
  it('places occurrences on local days, orders them by time, and skips unusable instants', () => {
    const model = build({
      timeZone: 'America/New_York',
      occurrences: [
        occurrence('late', Date.UTC(2026, 10, 13, 20, 0), 'Late'),
        { id: 'circle', kind: 'weekly-review', title: 'Weekly', at: Date.UTC(2026, 10, 13, 14, 0), circleName: 'Product' },
        occurrence('b', Date.UTC(2026, 10, 13, 14, 0), 'Same'),
        occurrence('a', Date.UTC(2026, 10, 13, 14, 0), 'Same'),
        occurrence('night', Date.UTC(2026, 10, 14, 3, 30), 'Night'),
        occurrence('broken', Number.NaN),
        occurrence('huge', 1e17),
      ],
    })
    expect(model.skipped).toBe(2)
    expect(model.items.map(item => [item.id, item.time])).toEqual([
      ['a', '09:00'], ['b', '09:00'], ['circle', '09:00'], ['late', '15:00'], ['night', '22:30'],
    ])
    expect(model.items.find(item => item.id === 'night')?.startDay).toBe(day('2026-11-13'))
    expect(model.items.find(item => item.id === 'circle')).toMatchObject({ kind: 'ritual', ritualKind: 'weekly-review', label: 'Product', key: 'ritual:circle' })
  })

  it('draws no occurrence when the view excludes rituals', () => {
    const model = build({ settings: { ...settings, includeRituals: false }, occurrences: [occurrence('a', NOW)] })
    expect(model.items).toEqual([])
    expect(model.skipped).toBe(0)
  })

  it('lists rows before occurrences', () => {
    const model = build({ rows: [makeRow('r', 'Row')], values: [cell('r', 'start', '2026-11-14')], occurrences: [occurrence('o', NOW)] })
    expect(model.items.map(item => item.kind)).toEqual(['row', 'ritual'])
  })
})

describe('item cap', () => {
  it('drops rows beyond the cap and counts them', () => {
    const rows = Array.from({ length: CALENDAR_ITEM_CAP + 3 }, (_value, index) => makeRow(`r${String(index)}`, 'Row'))
    const values = rows.map(row => cell(row.id, 'start', '2026-11-05'))
    const model = build({ rows, values })
    expect(model.items).toHaveLength(CALENDAR_ITEM_CAP)
    expect(model.dropped).toBe(3)
  })

  it('counts undated rows and unusable occurrences past the cap as such, not as dropped', () => {
    const rows = Array.from({ length: CALENDAR_ITEM_CAP + 2 }, (_value, index) => makeRow(`r${String(index)}`, 'Row'))
    const values = rows.slice(0, CALENDAR_ITEM_CAP).map(row => cell(row.id, 'start', '2026-11-05'))
    const model = build({ rows, values, occurrences: [occurrence('bad', Number.NaN), occurrence('ok', NOW)] })
    expect(model.items).toHaveLength(CALENDAR_ITEM_CAP)
    expect(model.undated).toBe(2)
    expect(model.skipped).toBe(1)
    expect(model.dropped).toBe(1)
  })

  it('drops occurrences once rows and occurrences reach the cap', () => {
    const rows = Array.from({ length: CALENDAR_ITEM_CAP - 1 }, (_value, index) => makeRow(`r${String(index)}`, 'Row'))
    const values = rows.map(row => cell(row.id, 'start', '2026-11-05'))
    const model = build({ rows, values, occurrences: [occurrence('a', NOW), occurrence('b', NOW), occurrence('c', NOW)] })
    expect(model.items).toHaveLength(CALENDAR_ITEM_CAP)
    expect(model.dropped).toBe(2)
  })
})

describe('bucketItems', () => {
  it('puts a row that spans a month boundary on each day it covers inside the range', () => {
    const model = build({
      settings: { ...settings, end: 'end' },
      rows: [makeRow('a', 'Span'), makeRow('b', 'Long')],
      values: [
        cell('a', 'start', '2026-10-30'), cell('a', 'end', '2026-11-02'),
        cell('b', 'start', '2020-01-01'), cell('b', 'end', '2030-01-01'),
      ],
      occurrences: [occurrence('o', Date.UTC(2026, 10, 1, 9, 0)), occurrence('out', Date.UTC(2027, 0, 1))],
    })
    const buckets = bucketItems(model.items, day('2026-11-01'), day('2026-11-30'))
    expect(buckets.rows).toBe(2)
    expect(buckets.rituals).toBe(1)
    expect(buckets.days.size).toBe(30)
    expect(buckets.days.get(day('2026-11-01'))?.entries.map(entry => [entry.item.id, entry.continued])).toEqual([
      ['b', true], ['a', true], ['o', false],
    ])
    expect(buckets.days.get(day('2026-11-02'))?.rows).toBe(2)
    expect(buckets.days.get(day('2026-11-03'))?.rows).toBe(1)
    const october = bucketItems(model.items, day('2026-10-01'), day('2026-10-31'))
    expect(october.days.get(day('2026-10-30'))?.entries.find(entry => entry.item.id === 'a')).toMatchObject({ continued: false })
    expect(october.rituals).toBe(0)
  })

  it('caps listed entries per day but counts every item', () => {
    const rows = Array.from({ length: CALENDAR_DAY_LIST_CAP + 40 }, (_value, index) => makeRow(`r${String(index)}`, 'Row'))
    const model = build({ rows, values: rows.map(row => cell(row.id, 'start', '2026-11-05')) })
    const bucket = bucketItems(model.items, day('2026-11-01'), day('2026-11-30')).days.get(day('2026-11-05'))
    expect(bucket?.entries).toHaveLength(CALENDAR_DAY_LIST_CAP)
    expect(bucket?.rows).toBe(CALENDAR_DAY_LIST_CAP + 40)
  })
})
