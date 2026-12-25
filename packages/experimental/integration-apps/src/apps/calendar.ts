/**
 * CalDAV calendars and events (RFC 4791, RFC 6578, RFC 5545).
 * @module
 */

import { randomUUID } from 'node:crypto'
import type { AppPresentation, StateField } from '@moonweaveai/orsus-experimental-integrations'
import { basicAuth, clip, defineApp, operation } from '@moonweaveai/orsus-experimental-integrations/define'
import { IntegrationError } from '@moonweaveai/orsus-experimental-integrations/errors'
import type { AppContext, AppEvent, CheckResult, LocalText } from '@moonweaveai/orsus-experimental-integrations/types'
import { z } from 'zod'
import {
  davDiscoverHome, davHasResourceType, davPropfind, davRelativePath, davReport, davSafePath, davTarget, davText,
  davTrimmedText, escapeXml, trimSlashes,
} from '../protocols/dav.ts'
import {
  buildIcsEvent, editIcsEvent, formatIcsUtc, parseIcsEvent, parseIcsOccurrences, type CalendarEventData,
} from '../protocols/ical.ts'

const CALDAV_NS = 'urn:ietf:params:xml:ns:caldav'
const CS_NS = 'http://calendarserver.org/ns/'
const CALENDAR_PROPS = '<D:displayname/><D:resourcetype/><C:calendar-description/><CS:getctag/><D:sync-token/>'
const CALENDAR_NS = `xmlns:C="${CALDAV_NS}" xmlns:CS="${CS_NS}"`

interface CalendarCollection {
  readonly id: string
  readonly name: string
  readonly description: string
  readonly ctag: string
  readonly syncToken: string
}

const CalendarCursorSchema = z.object({
  calendars: z.record(z.string(), z.object({
    syncToken: z.string().optional(),
    ctag: z.string().optional(),
    etags: z.record(z.string(), z.string()).optional(),
  })),
})

type CalendarCursor = z.infer<typeof CalendarCursorSchema>

async function listCalendarCollections(context: AppContext): Promise<{
  readonly calendars: readonly CalendarCollection[]
  readonly displayName?: string
}> {
  const discovery = await davDiscoverHome(context.http, context.connection.baseUrl, 'calendar-home-set', CALDAV_NS)
  const listing = await davPropfind(context.http, discovery.homePath, '1', CALENDAR_PROPS, CALENDAR_NS)
  const calendars: CalendarCollection[] = []
  for (const entry of listing.responses) {
    if (!davHasResourceType(entry.props, 'calendar')) continue
    const rel = davRelativePath(context.connection.baseUrl, entry.href)
    const id = rel.endsWith('/') || rel === '' ? rel : `${rel}/`
    calendars.push({
      id,
      name: davTrimmedText(entry.props['displayname']) ?? (trimSlashes(rel).split('/').at(-1) || 'Calendar'),
      description: davTrimmedText(entry.props['calendar-description']) ?? '',
      ctag: davTrimmedText(entry.props['getctag']) ?? '',
      syncToken: davTrimmedText(entry.props['sync-token']) ?? '',
    })
  }
  return { calendars, ...discovery.displayName === undefined ? {} : { displayName: discovery.displayName } }
}

function calendarPrefixOf(eventPath: string): string {
  const slash = eventPath.lastIndexOf('/')
  return slash < 0 ? '' : eventPath.slice(0, slash + 1)
}

function eventRow(path: string, event: CalendarEventData, etag: string | undefined, calendarId?: string) {
  return {
    calendar: calendarId ?? calendarPrefixOf(path),
    event: path,
    uid: event.uid,
    title: event.title,
    start: event.start,
    end: event.end,
    allDay: event.allDay,
    location: event.location,
    description: clip(event.description, 4_000),
    organizer: event.organizer,
    attendees: [...event.attendees],
    // Update and delete act on the stored resource, which holds every occurrence of a series.
    ...event.recurring ? { recurring: true, editScope: 'whole-series' } : {},
    ...event.occurrence === undefined ? {} : { occurrence: event.occurrence },
    // A called-off or unconfirmed event stays in the calendar; only its status tells.
    ...['', 'CONFIRMED'].includes(event.status.toUpperCase()) ? {} : { status: event.status.toLowerCase() },
    ...event.recurrence === undefined ? {} : { recurrence: event.recurrence, seriesStart: event.seriesStart },
    ...etag === undefined ? {} : { etag },
  }
}

/** Event states worth a word; a confirmed event has none. */
const EVENT_STATE: StateField = {
  field: 'status',
  values: {
    cancelled: { label: { en: 'Cancelled', zh: '已取消' }, tone: 'bad' },
    tentative: { label: { en: 'Tentative', zh: '待定' }, tone: 'neutral' },
  },
}

/** Answers of servers that do not support `CALDAV:expand` (RFC 4791 §9.6.5) and refuse the whole query. */
const EXPAND_REFUSED = [400, 403, 409, 415, 422, 500, 501] as const

async function queryCalendarRange(
  context: AppContext,
  calendarPath: string,
  fromIso: string,
  toIso: string,
): Promise<readonly ReturnType<typeof eventRow>[]> {
  const normalizedCalendar = davSafePath(calendarPath)
  const calendarId = normalizedCalendar.endsWith('/') ? normalizedCalendar : `${normalizedCalendar}/`
  const startUtc = formatIcsUtc(fromIso)
  const endUtc = formatIcsUtc(toIso)
  const query = (data: string): string => '<?xml version="1.0" encoding="utf-8"?>'
    + `<C:calendar-query xmlns:D="DAV:" xmlns:C="${CALDAV_NS}">`
    + `<D:prop><D:getetag/>${data}</D:prop>`
    + '<C:filter><C:comp-filter name="VCALENDAR"><C:comp-filter name="VEVENT">'
    + `<C:time-range start="${startUtc}" end="${endUtc}"/>`
    + '</C:comp-filter></C:comp-filter></C:filter></C:calendar-query>'
  const expanded = `<C:calendar-data><C:expand start="${startUtc}" end="${endUtc}"/></C:calendar-data>`
  let report = await davReport(context.http, calendarId, '1', query(expanded), EXPAND_REFUSED)
  // Ask again for the stored series, whose occurrences are computed here; a refusal of this one is the real answer.
  if (report.multistatus === undefined) report = await davReport(context.http, calendarId, '1', query('<C:calendar-data/>'))
  const rows: ReturnType<typeof eventRow>[] = []
  for (const entry of report.multistatus?.responses ?? []) {
    const ics = davText(entry.props['calendar-data'])
    if (ics === undefined) continue
    const rel = davRelativePath(context.connection.baseUrl, entry.href)
    for (const occurrence of parseIcsOccurrences(ics, Date.parse(fromIso), Date.parse(toIso))) {
      rows.push(eventRow(rel, occurrence, davTrimmedText(entry.props['getetag']), calendarId))
    }
  }
  return rows
}

/** Order by instant, since starts carry different offsets; rows without a computed start come last. */
function byStart(left: { readonly start: string }, right: { readonly start: string }): number {
  const instant = (start: string): number => {
    const ms = Date.parse(start)
    return Number.isNaN(ms) ? Number.MAX_SAFE_INTEGER : ms
  }
  return instant(left.start) - instant(right.start)
}

async function fetchObjectEtags(context: AppContext, calendarId: string): Promise<Record<string, string>> {
  const listing = await davPropfind(context.http, calendarId, '1', '<D:getetag/><D:resourcetype/>')
  const calendarKey = trimSlashes(calendarId)
  const etags: Record<string, string> = {}
  for (const entry of listing.responses) {
    if (davHasResourceType(entry.props, 'collection')) continue
    const rel = davRelativePath(context.connection.baseUrl, entry.href)
    if (trimSlashes(rel) === calendarKey) continue
    etags[rel] = davTrimmedText(entry.props['getetag']) ?? ''
  }
  return etags
}

async function multigetEvents(
  context: AppContext,
  calendarId: string,
  relativePaths: readonly string[],
): Promise<readonly { readonly path: string; readonly etag: string; readonly event: CalendarEventData }[]> {
  if (relativePaths.length === 0) return []
  const basePath = new URL(context.connection.baseUrl).pathname.replace(/\/+$/u, '')
  const hrefsXml = relativePaths
    .map((rel) => {
      const encoded = rel.split('/').map(encodeURIComponent).join('/')
      return `<D:href>${escapeXml(`${basePath}/${encoded}`)}</D:href>`
    })
    .join('')
  const body = '<?xml version="1.0" encoding="utf-8"?>'
    + `<C:calendar-multiget xmlns:D="DAV:" xmlns:C="${CALDAV_NS}">`
    + `<D:prop><D:getetag/><C:calendar-data/></D:prop>${hrefsXml}</C:calendar-multiget>`
  const report = await davReport(context.http, calendarId, '1', body)
  const out: { readonly path: string; readonly etag: string; readonly event: CalendarEventData }[] = []
  for (const entry of report.multistatus?.responses ?? []) {
    const ics = davText(entry.props['calendar-data'])
    if (ics === undefined) continue
    const parsed = parseIcsEvent(ics)
    if (parsed === undefined) continue
    out.push({
      path: davRelativePath(context.connection.baseUrl, entry.href),
      etag: davTrimmedText(entry.props['getetag']) ?? '',
      event: parsed,
    })
  }
  return out
}

const EmailAddress = z.string().regex(/^[^\s<>@,;"()[\]\\]+@[^\s<>@,;"()[\]\\]+$/u, 'Plain email address')
const DavPath = z.string().min(1).describe('Calendar or event path returned by this app')

const CreateEventInput = z.strictObject({
  calendar: DavPath.describe('Calendar path from calendars.list'),
  title: z.string().min(1).max(500).describe('Event summary or title'),
  start: z.string().min(1).describe('ISO 8601 start date or timestamp'),
  end: z.string().min(1).describe('ISO 8601 end date or timestamp'),
  allDay: z.boolean().default(false).describe('True for a date-only all-day event'),
  location: z.string().max(500).optional().describe('Optional event location'),
  description: z.string().max(20_000).optional().describe('Optional event notes'),
  attendees: z.array(EmailAddress).default([]).describe('Attendee email addresses'),
})

const UpdateEventInput = z.strictObject({
  event: DavPath.describe('Event path from events.list or events.create'),
  title: z.string().min(1).max(500).optional().describe('New event title'),
  start: z.string().min(1).optional().describe('New ISO 8601 start date or timestamp'),
  end: z.string().min(1).optional().describe('New ISO 8601 end date or timestamp'),
  allDay: z.boolean().optional().describe('Toggle date-only all-day mode'),
  location: z.string().max(500).optional().describe('New location; empty string clears it'),
  description: z.string().max(20_000).optional().describe('New description; empty string clears it'),
  attendees: z.array(EmailAddress).optional().describe('Replacement list of attendee email addresses'),
  etag: z.string().optional().describe('Optional ETag for conditional update'),
})

function formatCreatePreview(input: z.infer<typeof CreateEventInput>): string {
  const lines = [
    `Create calendar event in ${input.calendar}`,
    `Title: ${input.title}`,
    `Start: ${input.start}`,
    `End: ${input.end}`,
    ...input.allDay ? ['All day: yes'] : [],
    ...input.location !== undefined && input.location !== '' ? [`Location: ${input.location}`] : [],
    ...input.attendees.length > 0 ? [`Attendees: ${input.attendees.join(', ')}`] : [],
    ...input.description !== undefined && input.description !== '' ? ['', input.description] : [],
  ]
  return lines.join('\n')
}

function formatUpdatePreview(input: z.infer<typeof UpdateEventInput>): string {
  const lines = [`Update calendar event ${input.event}`]
  if (input.title !== undefined) lines.push(`Title: ${input.title}`)
  if (input.start !== undefined) lines.push(`Start: ${input.start}`)
  if (input.end !== undefined) lines.push(`End: ${input.end}`)
  if (input.allDay !== undefined) lines.push(`All day: ${input.allDay ? 'yes' : 'no'}`)
  if (input.location !== undefined) lines.push(`Location: ${input.location}`)
  if (input.attendees !== undefined) lines.push(`Attendees: ${input.attendees.join(', ')}`)
  if (input.description !== undefined) lines.push('', input.description)
  return lines.join('\n')
}

const CHANGED_FIELDS = {
  calendar: { en: 'Calendar', zh: '日历' },
  event: { en: 'Event path', zh: '日程路径' },
  uid: { en: 'Event UID', zh: '日程编号' },
  title: { en: 'Title', zh: '标题' },
  start: { en: 'Start', zh: '开始时间' },
  end: { en: 'End', zh: '结束时间' },
  location: { en: 'Location', zh: '地点' },
} as const satisfies Record<string, LocalText>

const REMOVED_FIELDS = {
  calendar: { en: 'Calendar', zh: '日历' },
  event: { en: 'Event path', zh: '日程路径' },
} as const satisfies Record<string, LocalText>

function changedAppEvent(calendarId: string, path: string, event: CalendarEventData, version: string): AppEvent {
  const startMs = Date.parse(event.start)
  return {
    id: `event.changed/${path}/${version}`,
    trigger: 'event.changed',
    title: event.title === '' ? '(untitled event)' : event.title,
    subject: path,
    at: Number.isNaN(startMs) ? Date.now() : startMs,
    ...event.organizer === '' ? {} : { actor: event.organizer },
    data: {
      calendar: calendarId,
      event: path,
      uid: event.uid,
      title: event.title,
      start: event.start,
      end: event.end,
      location: event.location,
    },
  }
}

function removedAppEvent(calendarId: string, path: string, version: string): AppEvent {
  return {
    id: `event.removed/${path}/${version}`,
    trigger: 'event.removed',
    title: `Removed ${path}`,
    subject: path,
    at: Date.now(),
    data: { calendar: calendarId, event: path },
  }
}

async function checkCalendar(context: AppContext): Promise<CheckResult> {
  const { calendars, displayName } = await listCalendarCollections(context)
  const user = (context.secret('user') ?? '').trim()
  const account = displayName ?? (user !== '' ? user : new URL(context.connection.baseUrl).hostname)
  return {
    account,
    detail: { en: `${calendars.length} calendars`, zh: `${calendars.length} 个日历` },
  }
}

/** The Calendar (CalDAV) app. */
export const calendar = defineApp({
  id: 'calendar',
  name: 'Calendar (CalDAV)',
  mark: 'generic:calendar',
  summary: { en: 'Calendars and events on any CalDAV server', zh: '任意 CalDAV 服务器上的日历与日程' },
  family: 'office',
  cost: 'free',
  server: { kind: 'self-hosted', placeholder: 'https://cal.example.com/dav/' },
  auth: [basicAuth({
    help: {
      en: 'Enter your CalDAV user name and password or app password.',
      zh: '填写 CalDAV 服务器的用户名和密码或应用密码。',
    },
  })],
  operations: [
    operation({
      id: 'calendars.list',
      title: { en: 'List calendars', zh: '列出日历' },
      description: 'List calendars available to the signed-in account. Returns each calendar path, display name, description, and sync metadata.',
      effect: 'read',
      input: z.strictObject({}),
      async run(context) {
        const { calendars } = await listCalendarCollections(context)
        const more = calendars.length > context.maxItems
        return {
          more,
          data: calendars.slice(0, context.maxItems).map(cal => ({
            id: cal.id, name: cal.name, description: cal.description, ctag: cal.ctag, syncToken: cal.syncToken,
          })),
        }
      },
    }),
    operation({
      id: 'events.upcoming',
      title: { en: 'List upcoming events', zh: '列出近期日程' },
      description: 'List upcoming calendar events starting from today across all calendars or one chosen calendar, sorted by start time.',
      effect: 'read',
      input: z.strictObject({
        calendar: DavPath.optional().describe('Optional calendar path from calendars.list; queries all calendars when omitted'),
        days: z.number().int().min(1).max(90).default(7).describe('Number of days starting from the beginning of today (UTC)'),
      }),
      async run(context, input) {
        const targets = input.calendar !== undefined
          ? [davSafePath(input.calendar)]
          : (await listCalendarCollections(context)).calendars.map(cal => cal.id)
        const now = new Date()
        const startOfDay = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()))
        const endWindow = new Date(startOfDay.getTime() + input.days * 86_400_000)
        const fromIso = startOfDay.toISOString()
        const toIso = endWindow.toISOString()
        const rows: ReturnType<typeof eventRow>[] = []
        for (const target of targets) {
          rows.push(...await queryCalendarRange(context, target, fromIso, toIso))
        }
        rows.sort(byStart)
        const more = rows.length > context.maxItems
        return { more, data: rows.slice(0, context.maxItems) }
      },
    }),
    operation({
      id: 'events.list',
      title: { en: 'List events', zh: '列出日程' },
      description: 'List calendar events overlapping an ISO 8601 date-time range using a CalDAV calendar-query report. Returns events sorted by start time.',
      effect: 'read',
      input: z.strictObject({
        calendar: DavPath.describe('Calendar path from calendars.list'),
        from: z.string().min(1).describe('ISO 8601 start of the time range'),
        to: z.string().min(1).describe('ISO 8601 end of the time range'),
      }),
      async run(context, input) {
        const rows = [...await queryCalendarRange(context, input.calendar, input.from, input.to)]
        rows.sort(byStart)
        const more = rows.length > context.maxItems
        return { more, data: rows.slice(0, context.maxItems) }
      },
    }),
    operation({
      id: 'events.read',
      title: { en: 'Read an event', zh: '查看日程' },
      description: 'Read one calendar event by its path. Returns title, times, location, attendees, description, and ETag.',
      effect: 'read',
      input: z.strictObject({ event: DavPath.describe('Event path from events.list or events.create') }),
      async run(context, input) {
        const eventPath = davSafePath(input.event)
        const response = await context.http.send({ ...davTarget(eventPath), headers: { accept: 'text/calendar' } })
        const parsed = parseIcsEvent(response.text())
        if (parsed === undefined) {
          throw new IntegrationError('The server answered in an unknown format', 'INTEGRATION_BAD_ANSWER', { problem: 'bad-answer', status: response.status })
        }
        return { data: eventRow(eventPath, parsed, response.headers['etag']) }
      },
    }),
    operation({
      id: 'events.create',
      title: { en: 'Create an event', zh: '新建日程' },
      description: 'Create a new event in a calendar collection using iCalendar PUT. Returns the event path, UID, and ETag.',
      effect: 'write',
      input: CreateEventInput,
      preview: formatCreatePreview,
      async run(context, input) {
        const calendarDir = davSafePath(input.calendar).replace(/\/+$/u, '')
        const uid = randomUUID()
        const eventPath = `${calendarDir}/${uid}.ics`
        const ics = buildIcsEvent({
          uid,
          title: input.title,
          start: input.start,
          end: input.end,
          allDay: input.allDay,
          ...input.location === undefined ? {} : { location: input.location },
          ...input.description === undefined ? {} : { description: input.description },
          attendees: input.attendees,
        })
        const response = await context.http.send({
          ...davTarget(eventPath),
          method: 'PUT',
          headers: { 'if-none-match': '*' },
          body: { type: 'text/calendar; charset=utf-8', data: ics },
        })
        const locationHeader = response.headers['location']
        const finalPath = locationHeader === undefined ? eventPath : davRelativePath(context.connection.baseUrl, locationHeader)
        const etag = response.headers['etag']
        return {
          data: {
            event: finalPath,
            uid,
            title: input.title,
            start: input.start,
            end: input.end,
            ...etag === undefined ? {} : { etag },
          },
        }
      },
    }),
    operation({
      id: 'events.update',
      title: { en: 'Update an event', zh: '修改日程' },
      description: 'Update fields of an existing calendar event while preserving its UID and all other properties. '
        + 'For a recurring event the change applies to the whole series: give new start and end relative to the first '
        + 'occurrence, as events.read shows them.',
      effect: 'write',
      input: UpdateEventInput,
      preview: formatUpdatePreview,
      async run(context, input) {
        const eventPath = davSafePath(input.event)
        const existingRes = await context.http.send({ ...davTarget(eventPath), headers: { accept: 'text/calendar' } })
        const ics = editIcsEvent(existingRes.text(), {
          title: input.title,
          start: input.start,
          end: input.end,
          allDay: input.allDay,
          location: input.location,
          description: input.description,
          attendees: input.attendees,
        })
        const updated = parseIcsEvent(ics)
        if (updated === undefined) {
          throw new IntegrationError(
            'The server answered in an unknown format',
            'INTEGRATION_BAD_ANSWER',
            { problem: 'bad-answer', status: existingRes.status },
          )
        }
        const ifMatch = input.etag ?? existingRes.headers['etag']
        const putRes = await context.http.send({
          ...davTarget(eventPath),
          method: 'PUT',
          headers: ifMatch === undefined ? {} : { 'if-match': ifMatch },
          body: { type: 'text/calendar; charset=utf-8', data: ics },
        })
        const etag = putRes.headers['etag']
        return {
          data: {
            event: eventPath,
            uid: updated.uid,
            title: updated.title,
            start: updated.start,
            end: updated.end,
            ...updated.recurring ? { recurring: true, editScope: 'whole-series' } : {},
            ...etag === undefined ? {} : { etag },
          },
        }
      },
    }),
    operation({
      id: 'events.delete',
      title: { en: 'Delete an event', zh: '删除日程' },
      description: 'Permanently delete a calendar event from the CalDAV server.',
      effect: 'delete',
      input: z.strictObject({
        event: DavPath.describe('Event path from events.list'),
        etag: z.string().optional().describe('Optional ETag for conditional delete'),
      }),
      preview: input => `Delete calendar event ${input.event}`,
      async run(context, input) {
        const eventPath = davSafePath(input.event)
        await context.http.send({
          ...davTarget(eventPath),
          method: 'DELETE',
          headers: input.etag === undefined ? {} : { 'if-match': input.etag },
        })
        return { data: { event: eventPath, deleted: true } }
      },
    }),
  ],
  events: {
    triggers: [
      { id: 'event.changed', title: { en: 'A calendar event is added or changed', zh: '日程已新增或修改' }, fields: CHANGED_FIELDS },
      { id: 'event.removed', title: { en: 'A calendar event is removed', zh: '日程已删除' }, fields: REMOVED_FIELDS },
    ],
    async poll(context, cursor) {
      const { calendars } = await listCalendarCollections(context)
      if (cursor === undefined) {
        const state: CalendarCursor = { calendars: {} }
        for (const cal of calendars) {
          if (cal.syncToken !== '') {
            state.calendars[cal.id] = { syncToken: cal.syncToken, ...cal.ctag === '' ? {} : { ctag: cal.ctag } }
          } else {
            const etags = await fetchObjectEtags(context, cal.id)
            state.calendars[cal.id] = { ...cal.ctag === '' ? {} : { ctag: cal.ctag }, etags }
          }
        }
        return { events: [], cursor: JSON.stringify(state) }
      }

      let previous: CalendarCursor = { calendars: {} }
      try {
        previous = CalendarCursorSchema.parse(JSON.parse(cursor))
      } catch (error: unknown) {
        // Re-seed from current server state if a stored cursor is malformed.
        void error
      }

      const events: AppEvent[] = []
      const nextState: CalendarCursor = { calendars: {} }

      for (const cal of calendars) {
        const prior = previous.calendars[cal.id]
        if (prior?.syncToken !== undefined && prior.syncToken !== '') {
          const syncXml = '<?xml version="1.0" encoding="utf-8"?>'
            + `<D:sync-collection xmlns:D="DAV:" xmlns:C="${CALDAV_NS}">`
            + `<D:sync-token>${escapeXml(prior.syncToken)}</D:sync-token>`
            + '<D:sync-level>1</D:sync-level><D:prop><D:getetag/><C:calendar-data/></D:prop></D:sync-collection>'
          const report = await davReport(context.http, cal.id, '0', syncXml, [403, 410])
          if (report.multistatus !== undefined) {
            const nextToken = report.multistatus.syncToken || cal.syncToken || prior.syncToken
            const calKey = trimSlashes(cal.id)
            const needFetch: string[] = []
            for (const entry of report.multistatus.responses) {
              const rel = davRelativePath(context.connection.baseUrl, entry.href)
              if (trimSlashes(rel) === calKey) continue
              if (entry.status === 404) {
                events.push(removedAppEvent(cal.id, rel, nextToken))
                continue
              }
              const ics = davText(entry.props['calendar-data'])
              const parsed = ics === undefined ? undefined : parseIcsEvent(ics)
              if (parsed !== undefined) {
                events.push(changedAppEvent(cal.id, rel, parsed, davTrimmedText(entry.props['getetag']) ?? nextToken))
              } else if (ics === undefined) {
                needFetch.push(rel)
              }
            }
            for (const item of await multigetEvents(context, cal.id, needFetch)) {
              events.push(changedAppEvent(cal.id, item.path, item.event, item.etag === '' ? nextToken : item.etag))
            }
            nextState.calendars[cal.id] = { syncToken: nextToken, ...cal.ctag === '' ? {} : { ctag: cal.ctag } }
            continue
          }
        }

        // Fallback to ctag / ETag comparison when sync-token is absent or expired.
        if (prior !== undefined && cal.ctag !== '' && prior.ctag === cal.ctag && prior.etags !== undefined) {
          nextState.calendars[cal.id] = prior
          continue
        }
        const currentEtags = await fetchObjectEtags(context, cal.id)
        const oldEtags = prior?.etags ?? {}
        if (prior !== undefined) {
          const changedPaths = Object.entries(currentEtags)
            .filter(([path, etag]) => oldEtags[path] === undefined || oldEtags[path] !== etag)
            .map(([path]) => path)
          for (const item of await multigetEvents(context, cal.id, changedPaths)) {
            events.push(changedAppEvent(cal.id, item.path, item.event, item.etag === '' ? cal.ctag : item.etag))
          }
          for (const oldPath of Object.keys(oldEtags)) {
            if (currentEtags[oldPath] === undefined) {
              events.push(removedAppEvent(cal.id, oldPath, cal.ctag === '' ? String(Date.now()) : cal.ctag))
            }
          }
        }
        nextState.calendars[cal.id] = {
          ...cal.syncToken === '' ? {} : { syncToken: cal.syncToken },
          ...cal.ctag === '' ? {} : { ctag: cal.ctag },
          etags: currentEtags,
        }
      }

      return { events, cursor: JSON.stringify(nextState) }
    },
  },
  presentation: {
    accent: '#4285f4',
    views: [
      {
        id: 'today',
        title: { en: 'Today', zh: '今天' },
        operation: 'events.upcoming',
        input: { days: 1 },
        empty: { en: 'No events today', zh: '今天没有日程' },
      },
      {
        id: 'upcoming',
        title: { en: 'Upcoming', zh: '近期日程' },
        operation: 'events.upcoming',
        input: { days: 7 },
        empty: { en: 'No upcoming events', zh: '近期没有日程' },
      },
      {
        id: 'calendars',
        title: { en: 'Calendars', zh: '日历' },
        operation: 'calendars.list',
        input: {},
        empty: { en: 'No calendars', zh: '暂无日历' },
      },
    ],
    results: {
      'calendars.list': { kind: 'items', title: 'name', details: ['description'] },
      'events.upcoming': { kind: 'agenda', title: 'title', start: 'start', end: 'end', place: 'location', state: EVENT_STATE },
      'events.list': { kind: 'agenda', title: 'title', start: 'start', end: 'end', place: 'location', state: EVENT_STATE },
      'events.read': { kind: 'document', title: 'title', text: 'description', format: 'plain' },
    },
    drafts: {
      'events.create': { kind: 'event', title: 'title', start: 'start', end: 'end', place: 'location' },
    },
    scope: {
      title: { en: 'Calendars', zh: '日历' },
      operation: 'calendars.list',
      input: {},
      value: 'id',
      label: 'name',
      parameter: 'calendar',
    },
  } satisfies AppPresentation,
  examples: [
    { en: 'What meetings do I have tomorrow and where are they?', zh: '我明天有哪些会议，分别在哪里？' },
    { en: 'Schedule a 45-minute design review on Friday at 2 pm in Work', zh: '在工作日程本安排周五下午两点 45 分钟的设计评审' },
    { en: 'Watch my calendar for changed or cancelled meetings', zh: '关注日历中变动或取消的会议' },
  ],
  tested: 'Radicale 3.9.4',
  check: checkCalendar,
})
