/**
 * Calendar (CalDAV) against a real local Radicale server. Runs only when `DAV_URL`, `DAV_USER`, and `DAV_PASSWORD` are
 * set (the account needs one calendar named `Team`).
 */

import type { ResultView } from '@moonweaveai/orsus-experimental-integrations'
import { describe, expect, it } from 'vitest'
import { calendar } from '../../src/apps/calendar.ts'
import { appContext, run } from '../support/app-server.ts'

const env = (name: string): string => process.env[name] ?? ''

const present = (item: string | undefined): readonly string[] => item === undefined ? [] : [item]

function resultFields(view: ResultView): readonly string[] {
  switch (view.kind) {
    case 'items':
      return [
        view.title, ...(view.details ?? []), ...present(view.state?.field),
        ...present(view.person), ...present(view.at), ...present(view.tags), ...present(view.url), ...present(view.group),
      ]
    case 'messages': return [view.author, view.text, ...present(view.at), ...present(view.place), ...present(view.url)]
    case 'files': return [view.name, ...present(view.folder), ...present(view.size), ...present(view.at), ...present(view.url)]
    case 'agenda': return [view.title, view.start, ...present(view.end), ...present(view.place), ...present(view.url)]
    case 'figures': return [view.name, view.value, ...present(view.unit), ...present(view.series), ...present(view.state?.field)]
    case 'table': return (view.columns ?? []).map(column => column.field)
    case 'document': return [view.text, ...present(view.title), ...present(view.url)]
    case 'image': return [view.svg, ...present(view.title)]
  }
}

function readField(target: unknown, path: string): unknown {
  let current: unknown = target
  for (const part of path.split('.')) {
    if (current === null || typeof current !== 'object' || Array.isArray(current) || !Object.hasOwn(current, part)) return undefined
    current = (current as Record<string, unknown>)[part]
  }
  return current
}

const isoDay = (utcDate: Date): string => utcDate.toISOString().slice(0, 10)

interface CalendarRow {
  readonly id: string
  readonly name: string
  readonly description: string
  readonly ctag: string
  readonly syncToken: string
}

interface CreatedEventRow {
  readonly event: string
  readonly uid: string
  readonly title: string
  readonly start: string
  readonly end: string
  readonly etag?: string
}

interface ListedEventRow {
  readonly calendar: string
  readonly event: string
  readonly uid: string
  readonly title: string
  readonly start: string
  readonly end: string
  readonly allDay: boolean
  readonly location: string
  readonly description: string
  readonly organizer: string
  readonly attendees: readonly string[]
  readonly etag?: string
}

describe.skipIf(env('DAV_URL') === '' || env('DAV_USER') === '' || env('DAV_PASSWORD') === '')('a real CalDAV server', () => {
  const baseUrl = () => env('DAV_URL').replace(/\/+$/u, '')
  const context = (user = env('DAV_USER'), password = env('DAV_PASSWORD'), maxItems = 50) =>
    appContext(calendar, { baseUrl: baseUrl(), values: { user, password }, maxItems })

  it('checks sign-in, covers every read and write, slicing, not-found, presentation, and polling', async () => {
    // Sign-in accepted and refused.
    const checked = await calendar.check(context())
    expect(checked.account).toBe(env('DAV_USER'))
    expect(checked.detail?.en).toMatch(/^\d+ calendars$/u)
    expect(checked.detail?.zh).toMatch(/^\d+ 个日历$/u)
    await expect(calendar.check(context(env('DAV_USER'), 'wrong-password-check'))).rejects.toMatchObject({
      problem: 'signed-out',
      status: 401,
    })
    await expect(calendar.check(context('nonexistent-user-check', env('DAV_PASSWORD')))).rejects.toMatchObject({
      problem: 'signed-out',
      status: 401,
    })

    // calendars.list discovers Team and excludes non-calendar collections (such as address books).
    const listedCalendars = await run(calendar, 'calendars.list', {}, context())
    const calendars = listedCalendars.data as object[] as readonly CalendarRow[]
    const team = calendars.find(item => item.name === 'Team')
    expect(team, 'expected a calendar named "Team"').toBeDefined()
    if (team === undefined) return
    expect(team.id.endsWith('/')).toBe(true)
    expect(team.ctag).not.toBe('')
    expect(team.syncToken).not.toBe('')
    expect(calendars.some(item => item.name === 'People')).toBe(false)

    // Empty REPORT calendar-query must return an empty list (Radicale sends self-closing <multistatus xmlns="DAV:" />).
    const emptyRange = await run(calendar, 'events.list', {
      calendar: team.id,
      from: '2031-01-01T00:00:00Z',
      to: '2031-01-02T00:00:00Z',
    }, context())
    expect(emptyRange).toEqual({ data: [], more: false })
    const emptyUpcoming = await run(calendar, 'events.upcoming', { calendar: team.id, days: 1 }, context())
    expect(emptyUpcoming).toEqual({ data: [], more: false })

    // Compute UTC dates relative to today so events.upcoming and Today/Upcoming live views stay deterministic.
    const now = new Date()
    const todayUtc = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()))
    const plusDays = (days: number, hour = 0, minute = 0): Date =>
      new Date(todayUtc.getTime() + days * 86_400_000 + hour * 3_600_000 + minute * 60_000)

    const stamp = Date.now()
    const createdPaths = new Set<string>()
    const track = (path: string): string => {
      createdPaths.add(path)
      return path
    }

    try {
      // Automation polling: first poll returns empty with a cursor.
      const pollStart = await calendar.events?.poll?.(context(), undefined)
      expect(pollStart?.events).toEqual([])
      expect(pollStart?.cursor).toBeTruthy()
      const pollQuietBefore = await calendar.events?.poll?.(context(), pollStart?.cursor)
      expect(pollQuietBefore?.events).toEqual([])

      // events.create (timed event with special characters, quotes, XML entities, CJK >75-octet folding, location, description, attendees).
      const todayStart = plusDays(0, 12, 0).toISOString().replace('.000Z', 'Z')
      const todayEnd = plusDays(0, 13, 0).toISOString().replace('.000Z', 'Z')
      const richTitle = `Review "Q4", 'A'; A & B <Sync> ${stamp} ${'测'.repeat(20)}`
      const richLocation = 'Room "4"\\B & \'East\''
      const richDescription = `Line 1\nLine 2 with "quotes", 'apos', & <xml> and long UTF-8 folding 会议说明 ${'你'.repeat(35)}`
      const createdTimed = await run(calendar, 'events.create', {
        calendar: team.id,
        title: richTitle,
        start: todayStart,
        end: todayEnd,
        location: richLocation,
        description: richDescription,
        attendees: ['alice@example.com', 'bob@example.com'],
      }, context())
      expect(createdTimed.preview).toBe([
        `Create calendar event in ${team.id}`,
        `Title: ${richTitle}`,
        `Start: ${todayStart}`,
        `End: ${todayEnd}`,
        `Location: ${richLocation}`,
        'Attendees: alice@example.com, bob@example.com',
        '',
        richDescription,
      ].join('\n'))
      const timedRow = createdTimed.data as object as CreatedEventRow
      track(timedRow.event)
      expect(timedRow.uid).not.toBe('')
      expect(timedRow.etag).toBeTruthy()

      // Read back via events.read.
      const readTimed = await run(calendar, 'events.read', { event: timedRow.event }, context())
      expect(readTimed.data).toMatchObject({
        calendar: team.id,
        event: timedRow.event,
        uid: timedRow.uid,
        title: richTitle,
        start: todayStart,
        end: todayEnd,
        allDay: false,
        location: richLocation,
        description: richDescription,
        attendees: ['alice@example.com', 'bob@example.com'],
        etag: timedRow.etag,
      })

      // Automation polling: second poll returns ONLY the newly created event, then nothing.
      const pollAfterCreate = await calendar.events?.poll?.(context(), pollQuietBefore?.cursor)
      expect(pollAfterCreate?.events).toHaveLength(1)
      expect(pollAfterCreate?.events[0]).toMatchObject({
        trigger: 'event.changed',
        title: richTitle,
        subject: timedRow.event,
        data: {
          calendar: team.id,
          event: timedRow.event,
          uid: timedRow.uid,
          title: richTitle,
          start: todayStart,
          end: todayEnd,
          location: richLocation,
        },
      })
      const pollQuietAfterCreate = await calendar.events?.poll?.(context(), pollAfterCreate?.cursor)
      expect(pollQuietAfterCreate?.events).toEqual([])

      // events.create (all-day event tomorrow) + read back.
      const tomorrowDate = isoDay(plusDays(1))
      const dayAfterDate = isoDay(plusDays(2))
      const allDayTitle = `Offsite ${stamp}`
      const createdAllDay = await run(calendar, 'events.create', {
        calendar: team.id,
        title: allDayTitle,
        start: tomorrowDate,
        end: dayAfterDate,
        allDay: true,
        location: 'Campus',
      }, context())
      expect(createdAllDay.preview).toBe([
        `Create calendar event in ${team.id}`,
        `Title: ${allDayTitle}`,
        `Start: ${tomorrowDate}`,
        `End: ${dayAfterDate}`,
        'All day: yes',
        'Location: Campus',
      ].join('\n'))
      const allDayRow = createdAllDay.data as object as CreatedEventRow
      track(allDayRow.event)

      const readAllDay = await run(calendar, 'events.read', { event: allDayRow.event }, context())
      expect(readAllDay.data).toMatchObject({
        calendar: team.id,
        event: allDayRow.event,
        uid: allDayRow.uid,
        title: allDayTitle,
        start: tomorrowDate,
        end: dayAfterDate,
        allDay: true,
        location: 'Campus',
      })

      // Also create an event 10 days out to verify events.upcoming window filtering.
      const farStart = plusDays(10, 9, 0).toISOString().replace('.000Z', 'Z')
      const farEnd = plusDays(10, 10, 0).toISOString().replace('.000Z', 'Z')
      const farCreated = await run(calendar, 'events.create', {
        calendar: team.id,
        title: `Far Event ${stamp}`,
        start: farStart,
        end: farEnd,
      }, context())
      const farRow = farCreated.data as object as CreatedEventRow
      track(farRow.event)

      // events.upcoming (days: 1, days: 7, calendar filter, and maxItems slicing).
      const upcomingToday = await run(calendar, 'events.upcoming', { days: 1 }, context())
      const todayRows = upcomingToday.data as object[] as readonly ListedEventRow[]
      expect(todayRows.map(row => row.event)).toContain(timedRow.event)
      expect(todayRows.map(row => row.event)).not.toContain(allDayRow.event)
      expect(todayRows.map(row => row.event)).not.toContain(farRow.event)

      const upcomingWeek = await run(calendar, 'events.upcoming', { calendar: team.id, days: 7 }, context())
      const weekRows = upcomingWeek.data as object[] as readonly ListedEventRow[]
      expect(weekRows.map(row => row.event)).toEqual(expect.arrayContaining([timedRow.event, allDayRow.event]))
      expect(weekRows.map(row => row.event)).not.toContain(farRow.event)

      const upcomingSliced = await run(calendar, 'events.upcoming', { calendar: team.id, days: 7 }, context(undefined, undefined, 1))
      expect(upcomingSliced.more).toBe(true)
      expect(upcomingSliced.data).toHaveLength(1)

      // events.list with and without a trailing slash on the calendar path, verifying XML calendar-data decoding.
      const listedRange = await run(calendar, 'events.list', {
        calendar: team.id.replace(/\/+$/u, ''),
        from: todayUtc.toISOString(),
        to: plusDays(3).toISOString(),
      }, context())
      const listedRows = listedRange.data as object[] as readonly ListedEventRow[]
      expect(listedRows.map(row => row.event)).toEqual(expect.arrayContaining([timedRow.event, allDayRow.event]))
      expect(listedRows.every(row => row.calendar === team.id)).toBe(true)
      expect(listedRows.find(row => row.event === timedRow.event)).toMatchObject({
        calendar: team.id,
        event: timedRow.event,
        uid: timedRow.uid,
        title: richTitle,
        start: todayStart,
        end: todayEnd,
        allDay: false,
        location: richLocation,
        description: richDescription,
        attendees: ['alice@example.com', 'bob@example.com'],
        etag: timedRow.etag,
      })

      // Presentation: all live views, result forms, and scope list against real server data.
      const { presentation } = calendar
      expect(presentation).toBeDefined()
      if (presentation !== undefined) {
        for (const view of presentation.views) {
          const out = await run(calendar, view.operation, view.input, context())
          expect(Array.isArray(out.data) && out.data.length > 0, `view ${view.id} returned no rows`).toBe(true)
          const form = presentation.results[view.operation]
          expect(form, `missing result form for ${view.operation}`).toBeDefined()
          if (form !== undefined) {
            const row = (out.data as readonly unknown[])[0]
            for (const field of resultFields(form)) {
              expect(readField(row, field), `view ${view.id} (${view.operation}) missing ${field}`).toBeDefined()
            }
          }
        }

        const readResults: Readonly<Record<string, unknown>> = {
          'calendars.list': listedCalendars.data,
          'events.upcoming': upcomingWeek.data,
          'events.list': listedRange.data,
          'events.read': readTimed.data,
        }
        for (const [opId, form] of Object.entries(presentation.results)) {
          const data = readResults[opId]
          const row: unknown = Array.isArray(data) ? (data as readonly unknown[])[0] : data
          for (const field of resultFields(form)) {
            expect(readField(row, field), `${opId} missing ${field}`).toBeDefined()
          }
        }

        const { scope } = presentation
        expect(scope).toBeDefined()
        if (scope !== undefined) {
          const choices = await run(calendar, scope.operation, scope.input, context())
          const rows = choices.data as readonly unknown[]
          expect(rows.length).toBeGreaterThan(0)
          for (const row of rows) {
            expect(readField(row, scope.value)).toBeDefined()
            if (scope.label !== undefined) expect(readField(row, scope.label)).toBeDefined()
          }
          expect(rows.map(row => readField(row, scope.value))).toContain(team.id)
        }
      }

      // Advance poll cursor past allDay + far event creation before testing update & delete notifications.
      const pollBeforeUpdate = await calendar.events?.poll?.(context(), pollQuietAfterCreate?.cursor)
      expect(pollBeforeUpdate?.events.map(ev => ev.subject)).toEqual(expect.arrayContaining([allDayRow.event, farRow.event]))

      // events.update: stale ETag rejected (412), valid update preserves UID and clears optional fields.
      await expect(run(calendar, 'events.update', {
        event: timedRow.event,
        title: 'Should fail',
        etag: '"stale-etag"',
      }, context())).rejects.toMatchObject({ problem: 'rejected', status: 412 })

      const updatedTitle = `Review Updated ${stamp}`
      const updatedTimed = await run(calendar, 'events.update', {
        event: timedRow.event,
        title: updatedTitle,
        location: '',
        description: '',
        attendees: [],
      }, context())
      expect(updatedTimed.preview).toBe(
        `Update calendar event ${timedRow.event}\nTitle: ${updatedTitle}\nLocation: \nAttendees: \n\n`,
      )
      const updatedRow = updatedTimed.data as object as CreatedEventRow
      expect(updatedRow.uid).toBe(timedRow.uid)
      expect(updatedRow.etag).toBeTruthy()
      expect(updatedRow.etag).not.toBe(timedRow.etag)

      const readUpdated = await run(calendar, 'events.read', { event: timedRow.event }, context())
      expect(readUpdated.data).toMatchObject({
        event: timedRow.event,
        uid: timedRow.uid,
        title: updatedTitle,
        start: todayStart,
        end: todayEnd,
        location: '',
        description: '',
        attendees: [],
        etag: updatedRow.etag,
      })

      // Poll detects the update with a fresh event id, then goes quiet.
      const pollAfterUpdate = await calendar.events?.poll?.(context(), pollBeforeUpdate?.cursor)
      expect(pollAfterUpdate?.events).toHaveLength(1)
      expect(pollAfterUpdate?.events[0]).toMatchObject({
        trigger: 'event.changed',
        title: updatedTitle,
        subject: timedRow.event,
      })
      expect(pollAfterUpdate?.events[0]?.id).not.toBe(pollAfterCreate?.events[0]?.id)
      const pollQuietAfterUpdate = await calendar.events?.poll?.(context(), pollAfterUpdate?.cursor)
      expect(pollQuietAfterUpdate?.events).toEqual([])

      // Expired sync-token recovery falls back to ETag + calendar-multiget cleanly on Radicale (403 valid-sync-token).
      const expiredCursor = JSON.stringify({
        calendars: { [team.id]: { syncToken: 'http://radicale.org/ns/sync/000000', ctag: 'stale-ctag' } },
      })
      const pollRecovered = await calendar.events?.poll?.(context(), expiredCursor)
      expect(pollRecovered?.events.map(ev => ev.subject)).toContain(timedRow.event)
      const pollQuietAfterRecovery = await calendar.events?.poll?.(context(), pollRecovered?.cursor)
      expect(pollQuietAfterRecovery?.events).toEqual([])

      // events.delete: stale ETag rejected (412), matching ETag deletes and triggers event.removed on poll.
      await expect(run(calendar, 'events.delete', {
        event: timedRow.event,
        etag: '"stale-etag"',
      }, context())).rejects.toMatchObject({ problem: 'rejected', status: 412 })

      const deletedTimed = await run(calendar, 'events.delete', {
        event: timedRow.event,
        etag: updatedRow.etag,
      }, context())
      expect(deletedTimed.preview).toBe(`Delete calendar event ${timedRow.event}`)
      expect(deletedTimed.data).toEqual({ event: timedRow.event, deleted: true })
      createdPaths.delete(timedRow.event)

      await expect(run(calendar, 'events.read', { event: timedRow.event }, context())).rejects.toMatchObject({
        problem: 'not-found',
        status: 404,
      })

      const pollAfterDelete = await calendar.events?.poll?.(context(), pollQuietAfterUpdate?.cursor)
      expect(pollAfterDelete?.events).toHaveLength(1)
      expect(pollAfterDelete?.events[0]).toMatchObject({
        trigger: 'event.removed',
        subject: timedRow.event,
        data: { calendar: team.id, event: timedRow.event },
      })
      const pollQuietAfterDelete = await calendar.events?.poll?.(context(), pollAfterDelete?.cursor)
      expect(pollQuietAfterDelete?.events).toEqual([])

      // Not-found paths across reads, updates, deletes, and missing collections.
      const missingEvent = `${team.id}does-not-exist-${stamp}.ics`
      const missingCalendar = `${env('DAV_USER')}/no-such-calendar-${stamp}/`
      await expect(run(calendar, 'events.read', { event: missingEvent }, context())).rejects.toMatchObject({
        problem: 'not-found',
        status: 404,
      })
      await expect(run(calendar, 'events.update', { event: missingEvent, title: 'Missing' }, context())).rejects.toMatchObject({
        problem: 'not-found',
        status: 404,
      })
      await expect(run(calendar, 'events.delete', { event: missingEvent }, context())).rejects.toMatchObject({
        problem: 'not-found',
        status: 404,
      })
      await expect(run(calendar, 'events.list', {
        calendar: missingCalendar,
        from: '2028-06-01T00:00:00Z',
        to: '2028-06-02T00:00:00Z',
      }, context())).rejects.toMatchObject({ problem: 'not-found', status: 404 })
      await expect(run(calendar, 'events.upcoming', { calendar: missingCalendar, days: 1 }, context())).rejects.toMatchObject({
        problem: 'not-found',
        status: 404,
      })
      await expect(run(calendar, 'events.create', {
        calendar: missingCalendar,
        title: 'Should fail',
        start: '2028-06-01T10:00:00Z',
        end: '2028-06-01T11:00:00Z',
      }, context())).rejects.toMatchObject({ problem: 'rejected', status: 409 })

      // Large result set (>50 items) to verify sorting and maxItems slicing (more: true / more: false).
      const bulkBaseMs = Date.UTC(2028, 5, 1, 0, 0, 0)
      const bulkCount = 52
      for (let index = 0; index < bulkCount; index++) {
        const start = new Date(bulkBaseMs + index * 3_600_000).toISOString().replace('.000Z', 'Z')
        const end = new Date(bulkBaseMs + index * 3_600_000 + 1_800_000).toISOString().replace('.000Z', 'Z')
        const res = await run(calendar, 'events.create', {
          calendar: team.id,
          title: `Bulk ${stamp}-${String(index + 1).padStart(2, '0')}`,
          start,
          end,
        }, context())
        track((res.data as object as CreatedEventRow).event)
      }

      const bulkFrom = new Date(bulkBaseMs).toISOString()
      const bulkTo = new Date(bulkBaseMs + (bulkCount + 1) * 3_600_000).toISOString()
      const pagedBulk = await run(calendar, 'events.list', { calendar: team.id, from: bulkFrom, to: bulkTo }, context(undefined, undefined, 50))
      const pagedRows = pagedBulk.data as object[] as readonly ListedEventRow[]
      expect(pagedBulk.more).toBe(true)
      expect(pagedRows).toHaveLength(50)
      expect(new Set(pagedRows.map(row => row.uid)).size).toBe(50)
      expect(pagedRows[0]?.title).toBe(`Bulk ${stamp}-01`)
      expect(pagedRows[49]?.title).toBe(`Bulk ${stamp}-50`)

      const allBulk = await run(calendar, 'events.list', { calendar: team.id, from: bulkFrom, to: bulkTo }, context(undefined, undefined, 100))
      const allBulkRows = allBulk.data as object[] as readonly ListedEventRow[]
      expect(allBulk.more).toBe(false)
      expect(allBulkRows).toHaveLength(bulkCount)
      expect(allBulkRows[51]?.title).toBe(`Bulk ${stamp}-52`)
    } finally {
      for (const path of [...createdPaths]) {
        try {
          await run(calendar, 'events.delete', { event: path }, context())
        } catch (error: unknown) {
          // Best-effort cleanup of test events.
          void error
        }
      }
    }
  })
})
