/**
 * RFC 5545 iCalendar and RFC 6350 / RFC 2426 vCard parsing and serialization with 75-octet line folding and escaping.
 * @module
 */

import { randomUUID } from 'node:crypto'
import { IntegrationError } from '@moonweaveai/orsus-experimental-integrations/errors'
import { localizedAppError, type IntegrationAppLocaleKey } from '../locales.ts'

const MAX_OCTETS = 75

/** One unfolded and parsed iCalendar or vCard content line. */
export interface ContentLine {
  /** Upper-case property name, such as `SUMMARY` or `EMAIL`. */
  readonly name: string
  /** Upper-case parameter names mapped to their unquoted values. */
  readonly params: Readonly<Record<string, string>>
  /** Raw property value after the first unquoted colon. */
  readonly value: string
}

/** Parsed fields of an iCalendar `VEVENT`. */
export interface CalendarEventData {
  /** Stable event UID. */
  readonly uid: string
  /** Event summary/title. */
  readonly title: string
  /** Start as ISO 8601 date (`YYYY-MM-DD`) or timestamp. */
  readonly start: string
  /** End as ISO 8601 date (`YYYY-MM-DD`) or timestamp. */
  readonly end: string
  /** True when the event uses date-only values. */
  readonly allDay: boolean
  /** Event location, empty when absent. */
  readonly location: string
  /** Event description, empty when absent. */
  readonly description: string
  /** Organizer address, empty when absent. */
  readonly organizer: string
  /** Attendee addresses. */
  readonly attendees: readonly string[]
  /** Event status such as `CONFIRMED`, empty when absent. */
  readonly status: string
  /** True for a series, one of its occurrences, or an override instance. */
  readonly recurring: boolean
  /** Original start of this occurrence of a series, when known. */
  readonly occurrence?: string
  /** Set with empty `start` and `end` when the occurrences of the rule cannot be computed here. */
  readonly recurrence?: 'not-computed'
  /** First start of the series, set together with `recurrence`. */
  readonly seriesStart?: string
}

/** Properties of an existing `VEVENT` to change; an absent field keeps the original lines. */
export interface CalendarEventChanges {
  /** New title. */
  readonly title?: string | undefined
  /** New start as ISO date or timestamp. */
  readonly start?: string | undefined
  /** New end as ISO date or timestamp. */
  readonly end?: string | undefined
  /** Switch between date-only and timed values. */
  readonly allDay?: boolean | undefined
  /** New location; empty removes it. */
  readonly location?: string | undefined
  /** New description; empty removes it. */
  readonly description?: string | undefined
  /** Replacement attendee addresses; entries that stay keep their parameters. */
  readonly attendees?: readonly string[] | undefined
}

/** Properties of an existing vCard to change; an absent field keeps the original lines. */
export interface ContactCardChanges {
  /** New formatted name. */
  readonly fullName?: string | undefined
  /** New given name component of `N`. */
  readonly givenName?: string | undefined
  /** New family name component of `N`. */
  readonly familyName?: string | undefined
  /** Replacement email addresses; entries that stay keep their parameters. */
  readonly emails?: readonly string[] | undefined
  /** Replacement phone numbers; entries that stay keep their parameters. */
  readonly phones?: readonly string[] | undefined
  /** New organization; units are separated by ` / `; empty removes it. */
  readonly organization?: string | undefined
  /** New job title; empty removes it. */
  readonly title?: string | undefined
  /** New note; empty removes it. */
  readonly note?: string | undefined
}

/** Input fields for serializing a `VEVENT`. */
export interface CalendarEventInput {
  /** Unique event UID. */
  readonly uid: string
  /** Event title. */
  readonly title: string
  /** Start ISO date or timestamp. */
  readonly start: string
  /** End ISO date or timestamp. */
  readonly end: string
  /** True to serialize date-only `VALUE=DATE` properties. */
  readonly allDay?: boolean
  /** Optional location. */
  readonly location?: string
  /** Optional description. */
  readonly description?: string
  /** Optional organizer email address. */
  readonly organizer?: string
  /** Optional attendee email addresses. */
  readonly attendees?: readonly string[]
  /** Optional status such as `CONFIRMED`. */
  readonly status?: string
}

/** Parsed fields of a vCard contact. */
export interface ContactCardData {
  /** Stable contact UID. */
  readonly uid: string
  /** Formatted full name (`FN`). */
  readonly fullName: string
  /** Given name from `N`. */
  readonly givenName: string
  /** Family name from `N`. */
  readonly familyName: string
  /** Email addresses. */
  readonly emails: readonly string[]
  /** Phone numbers. */
  readonly phones: readonly string[]
  /** Organization (`ORG`), empty when absent. */
  readonly organization: string
  /** Job title (`TITLE`), empty when absent. */
  readonly title: string
  /** Note (`NOTE`), empty when absent. */
  readonly note: string
}

/** Input fields for serializing a vCard 3.0 contact. */
export interface ContactCardInput {
  /** Unique contact UID. */
  readonly uid: string
  /** Formatted full name (`FN`). */
  readonly fullName: string
  /** Optional given name. */
  readonly givenName?: string
  /** Optional family name. */
  readonly familyName?: string
  /** Optional email addresses. */
  readonly emails?: readonly string[]
  /** Optional phone numbers. */
  readonly phones?: readonly string[]
  /** Optional organization. */
  readonly organization?: string
  /** Optional job title. */
  readonly title?: string
  /** Optional note. */
  readonly note?: string
}

/**
 * Unfold RFC 5545 / RFC 6350 folded content lines by removing CRLF or LF followed by a single space or horizontal tab.
 * @param text - raw iCalendar or vCard text.
 * @returns unfolded text.
 */
export function unfoldLines(text: string): string {
  return text.replace(/\r?\n[ \t]/gu, '')
}

/**
 * Fold one content line so no physical line exceeds 75 UTF-8 octets without splitting a multi-byte character.
 * @param line - single logical content line without line breaks.
 * @returns CRLF-folded content line.
 */
export function foldLine(line: string): string {
  if (Buffer.byteLength(line, 'utf8') <= MAX_OCTETS) return line
  const parts: string[] = []
  let current = ''
  let bytes = 0
  for (const char of line) {
    const charBytes = Buffer.byteLength(char, 'utf8')
    if (bytes + charBytes > MAX_OCTETS && current !== '') {
      parts.push(current)
      current = ` ${char}`
      bytes = 1 + charBytes
    } else {
      current += char
      bytes += charBytes
    }
  }
  if (current !== '') parts.push(current)
  return parts.join('\r\n')
}

/**
 * Escape a text value for iCalendar (RFC 5545 §3.3.11) and vCard (RFC 6350 §3.4).
 * @param value - plain text.
 * @returns escaped text.
 */
export function escapeText(value: string): string {
  return value
    .replace(/\\/gu, '\\\\')
    .replace(/\r\n|\r|\n/gu, '\\n')
    .replace(/;/gu, '\\;')
    .replace(/,/gu, '\\,')
}

/**
 * Unescape an iCalendar or vCard text value without corrupting escaped backslashes before `n`.
 * @param value - escaped property text.
 * @returns plain text.
 */
export function unescapeText(value: string): string {
  let out = ''
  for (let i = 0; i < value.length; i++) {
    const ch = value[i]
    if (ch === '\\' && i + 1 < value.length) {
      const next = value[i + 1]
      i++
      if (next === 'n' || next === 'N') out += '\n'
      else if (next === '\\' || next === ',' || next === ';' || next === ':') out += next
      else out += next ?? ''
    } else {
      out += ch ?? ''
    }
  }
  return out
}

/**
 * Split a structured property value on an unescaped delimiter and unescape each component.
 * @param value - raw structured value, such as `N` or `ORG`.
 * @param delimiter - single-character delimiter, typically `;` or `,`.
 * @returns unescaped components.
 */
export function splitEscaped(value: string, delimiter: string): string[] {
  const parts: string[] = []
  let current = ''
  for (let i = 0; i < value.length; i++) {
    const ch = value[i]
    if (ch === '\\' && i + 1 < value.length) {
      current += `${ch}${value[i + 1] ?? ''}`
      i++
    } else if (ch === delimiter) {
      parts.push(unescapeText(current))
      current = ''
    } else {
      current += ch ?? ''
    }
  }
  parts.push(unescapeText(current))
  return parts
}

function splitUnquoted(input: string, delimiter: string): string[] {
  const parts: string[] = []
  let current = ''
  let inQuotes = false
  for (const ch of input) {
    if (ch === '"') {
      inQuotes = !inQuotes
      current += ch
    } else if (ch === delimiter && !inQuotes) {
      parts.push(current)
      current = ''
    } else {
      current += ch
    }
  }
  parts.push(current)
  return parts
}

function findUnquotedColon(line: string): number {
  let inQuotes = false
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (ch === '"') inQuotes = !inQuotes
    else if (ch === ':' && !inQuotes) return i
  }
  return -1
}

function parseContentLine(raw: string): (ContentLine & { readonly group: string }) | undefined {
  const colon = findUnquotedColon(raw)
  if (colon <= 0) return undefined
  const tokens = splitUnquoted(raw.slice(0, colon), ';')
  const rawName = tokens[0]?.trim() ?? ''
  // A vCard group prefixes the property name, as in `item1.EMAIL`.
  const dot = rawName.indexOf('.')
  const params: Record<string, string> = {}
  for (const token of tokens.slice(1)) {
    const eq = token.indexOf('=')
    if (eq <= 0) continue
    const key = token.slice(0, eq).trim().toUpperCase()
    params[key] = token.slice(eq + 1).trim().replace(/^"(.*)"$/u, '$1')
  }
  return {
    name: rawName.slice(dot + 1).toUpperCase(),
    group: rawName.slice(0, Math.max(dot, 0)).toLowerCase(),
    params,
    value: raw.slice(colon + 1),
  }
}

/**
 * Parse unfolded iCalendar or vCard text into structured content lines.
 * @param text - raw RFC 5545 or RFC 6350 text.
 * @returns parsed lines in document order.
 */
export function parseContentLines(text: string): ContentLine[] {
  const lines: ContentLine[] = []
  for (const raw of unfoldLines(text).split(/\r?\n/u)) {
    const parsed = parseContentLine(raw)
    if (parsed !== undefined) lines.push({ name: parsed.name, params: parsed.params, value: parsed.value })
  }
  return lines
}

/** One logical line together with its original folded text, so untouched lines are written back as they were. */
interface SourceLine extends ContentLine {
  readonly raw: string
  readonly group: string
}

function sourceLine(raw: string): SourceLine {
  const parsed = parseContentLine(unfoldLines(raw))
  return { raw, ...parsed ?? { name: '', group: '', params: {}, value: '' } }
}

function newLine(content: string): SourceLine {
  return { ...sourceLine(content), raw: foldLine(content) }
}

function readSourceLines(text: string): SourceLine[] {
  const raws: string[] = []
  for (const physical of text.split(/\r\n|\n|\r/u)) {
    if (physical === '') continue
    if ((physical.startsWith(' ') || physical.startsWith('\t')) && raws.length > 0) raws.push(`${raws.pop() ?? ''}\r\n${physical}`)
    else raws.push(physical)
  }
  return raws.map(sourceLine)
}

/** The property name with its group and parameters, without the parameters named in `drop`. */
function linePrefix(line: SourceLine, drop: readonly string[] = []): string {
  const content = unfoldLines(line.raw)
  return splitUnquoted(content.slice(0, findUnquotedColon(content)), ';')
    .filter((token, index) => index === 0 || !drop.includes(token.split('=')[0]?.trim().toUpperCase() ?? ''))
    .join(';')
}

/** Parameters that describe the replaced value and would misdescribe a new one. */
const VALUE_PARAMS = ['ENCODING', 'CHARSET', 'ALTREP']

/** Replacements, removals, and additions over the lines of one component. */
class LineEdit {
  private readonly changed = new Map<number, readonly SourceLine[]>()
  private readonly added: SourceLine[] = []

  constructor(
    private readonly lines: readonly SourceLine[],
    private readonly own: readonly number[],
    private readonly insertAt: number,
  ) {}

  indexes(name: string): number[] {
    return this.own.filter(index => this.lines[index]?.name === name)
  }

  first(name: string): SourceLine | undefined {
    return this.own.map(index => this.lines[index]).find(line => line?.name === name)
  }

  replace(index: number, ...lines: readonly SourceLine[]): void {
    this.changed.set(index, lines)
  }

  add(content: string): void {
    this.added.push(newLine(content))
  }

  remove(name: string): void {
    for (const index of this.indexes(name)) this.replace(index)
  }

  /** Rewrite the value of the first `name` line and keep its parameters; add the line when there is none. */
  set(name: string, value: string): void {
    const index = this.indexes(name)[0]
    const line = index === undefined ? undefined : this.lines[index]
    if (index === undefined || line === undefined) this.add(`${name}:${value}`)
    else this.replace(index, newLine(`${linePrefix(line, VALUE_PARAMS)}:${value}`))
  }

  /** Change a text property: `undefined` keeps it and an empty string removes it. */
  text(name: string, next: string | undefined, current: string): void {
    if (next === undefined || next === current) return
    if (next === '') this.remove(name)
    else this.set(name, escapeText(next))
  }

  render(): string {
    const out: string[] = []
    this.lines.forEach((line, index) => {
      if (index === this.insertAt) out.push(...this.added.map(item => item.raw))
      out.push(...(this.changed.get(index) ?? [line]).map(item => item.raw))
    })
    return `${out.join('\r\n')}\r\n`
  }
}

/**
 * Format an ISO 8601 timestamp as an iCalendar UTC timestamp (`YYYYMMDDTHHMMSSZ`).
 * @param iso - ISO 8601 date-time string.
 * @returns iCalendar UTC timestamp.
 * @throws IntegrationError `INTEGRATION_INVALID_INPUT` when the timestamp is invalid.
 */
export function formatIcsUtc(iso: string): string {
  const ms = Date.parse(iso)
  if (Number.isNaN(ms)) {
    throw new IntegrationError('The time value must be a valid ISO 8601 timestamp', 'INTEGRATION_INVALID_INPUT')
  }
  return new Date(ms).toISOString().replace(/[-:]/gu, '').replace(/\.\d{3}Z$/u, 'Z')
}

/**
 * Format an ISO 8601 date (`YYYY-MM-DD` or timestamp) as an iCalendar date (`YYYYMMDD`).
 * @param iso - ISO 8601 date string.
 * @returns iCalendar `YYYYMMDD` value.
 * @throws IntegrationError `INTEGRATION_INVALID_INPUT` when the date is invalid.
 */
export function formatIcsDate(iso: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})/u.exec(iso.trim())
  if (match !== null) return `${match[1]}${match[2]}${match[3]}`
  const ms = Date.parse(iso)
  if (Number.isNaN(ms)) {
    throw new IntegrationError('The date value must be a valid ISO 8601 date', 'INTEGRATION_INVALID_INPUT')
  }
  return new Date(ms).toISOString().slice(0, 10).replace(/-/gu, '')
}

const DAY_MS = 86_400_000

/** UTC offsets of one time zone in milliseconds. */
type OffsetAt = (instant: number) => number

/** Common Windows zone names that Outlook and Exchange write as `TZID`. */
const WINDOWS_ZONES: Readonly<Record<string, string>> = {
  'UTC': 'UTC',
  'GMT Standard Time': 'Europe/London',
  'W. Europe Standard Time': 'Europe/Berlin',
  'Central Europe Standard Time': 'Europe/Budapest',
  'Central European Standard Time': 'Europe/Warsaw',
  'Romance Standard Time': 'Europe/Paris',
  'E. Europe Standard Time': 'Europe/Chisinau',
  'FLE Standard Time': 'Europe/Kyiv',
  'GTB Standard Time': 'Europe/Bucharest',
  'Russian Standard Time': 'Europe/Moscow',
  'Turkey Standard Time': 'Europe/Istanbul',
  'Israel Standard Time': 'Asia/Jerusalem',
  'South Africa Standard Time': 'Africa/Johannesburg',
  'Arabian Standard Time': 'Asia/Dubai',
  'India Standard Time': 'Asia/Kolkata',
  'SE Asia Standard Time': 'Asia/Bangkok',
  'China Standard Time': 'Asia/Shanghai',
  'Singapore Standard Time': 'Asia/Singapore',
  'Taipei Standard Time': 'Asia/Taipei',
  'Tokyo Standard Time': 'Asia/Tokyo',
  'Korea Standard Time': 'Asia/Seoul',
  'AUS Eastern Standard Time': 'Australia/Sydney',
  'New Zealand Standard Time': 'Pacific/Auckland',
  'Eastern Standard Time': 'America/New_York',
  'Central Standard Time': 'America/Chicago',
  'Mountain Standard Time': 'America/Denver',
  'US Mountain Standard Time': 'America/Phoenix',
  'Pacific Standard Time': 'America/Los_Angeles',
  'Alaskan Standard Time': 'America/Anchorage',
  'Hawaiian Standard Time': 'Pacific/Honolulu',
  'E. South America Standard Time': 'America/Sao_Paulo',
}

function intlZone(name: string): OffsetAt | undefined {
  let format: Intl.DateTimeFormat
  try {
    format = new Intl.DateTimeFormat('en-US', {
      timeZone: name, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    })
  } catch (error: unknown) {
    // A `RangeError` is how Intl answers a zone name it has no data for.
    void error
    return undefined
  }
  return (instant) => {
    const part: Record<string, number> = {}
    for (const { type, value } of format.formatToParts(instant)) part[type] = Number(value)
    const wall = Date.UTC(part['year'] ?? 0, (part['month'] ?? 1) - 1, part['day'], part['hour'], part['minute'], part['second'])
    return wall - Math.floor(instant / 1000) * 1000
  }
}

function parseOffset(value: string | undefined): number | undefined {
  const match = /^([+-])(\d{2})(\d{2})(\d{2})?$/u.exec(value?.trim() ?? '')
  if (match === null) return undefined
  const seconds = Number(match[2]) * 3600 + Number(match[3]) * 60 + Number(match[4] ?? '0')
  return (match[1] === '-' ? -seconds : seconds) * 1000
}

/** Wall-clock fields of `YYYYMMDD[THHMMSS[Z]]` expressed as UTC milliseconds. */
function wallOf(value: string): number | undefined {
  const match = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})Z?)?$/u.exec(value.trim())
  if (match === null) return undefined
  return Date.UTC(
    Number(match[1]), Number(match[2]) - 1, Number(match[3]),
    Number(match[4] ?? '0'), Number(match[5] ?? '0'), Number(match[6] ?? '0'),
  )
}

/** The offsets that a `VTIMEZONE` of the file defines, for zone names Intl does not know. */
function fileZone(tzid: string, lines: readonly SourceLine[]): OffsetAt | undefined {
  interface Observance { wall: number; from: number; to: number; month?: number; nth?: number; weekday?: number; until: number }
  const observances: Observance[] = []
  let inZone = false
  let matched = false
  let part: Record<string, string> | undefined
  for (const line of lines) {
    const component = line.value.trim().toUpperCase()
    if (line.name === 'BEGIN' && component === 'VTIMEZONE') { inZone = true; matched = false }
    else if (line.name === 'END' && component === 'VTIMEZONE') inZone = false
    else if (!inZone) continue
    else if (line.name === 'TZID' && part === undefined) matched = line.value.trim() === tzid
    else if (line.name === 'BEGIN') part = {}
    else if (line.name === 'END' && part !== undefined) {
      const wall = wallOf(part['DTSTART'] ?? '')
      const from = parseOffset(part['TZOFFSETFROM'])
      const to = parseOffset(part['TZOFFSETTO'])
      if (matched && wall !== undefined && from !== undefined && to !== undefined) {
        const rule = part['RRULE'] ?? ''
        const byDay = /BYDAY=(-?\d)(SU|MO|TU|WE|TH|FR|SA)/u.exec(rule)
        const month = /BYMONTH=(\d+)/u.exec(rule)
        observances.push({
          wall, from, to,
          until: wallOf(/UNTIL=([0-9TZ]+)/u.exec(rule)?.[1] ?? '') ?? Number.MAX_SAFE_INTEGER,
          ...byDay === null || month === null
            ? {}
            : { month: Number(month[1]) - 1, nth: Number(byDay[1]), weekday: WEEKDAYS.indexOf(byDay[2] ?? '') },
        })
      }
      part = undefined
    } else if (part !== undefined) part[line.name] = line.value.trim()
  }
  if (observances.length === 0) return undefined
  return (instant) => {
    let best = Number.NEGATIVE_INFINITY
    let offset = observances[0]?.from ?? 0
    for (const item of observances) {
      const year = new Date(instant).getUTCFullYear()
      const walls = [item.wall]
      if (item.month !== undefined && item.nth !== undefined && item.weekday !== undefined) {
        for (const y of [year - 1, year, year + 1]) {
          const day = nthWeekday(y, item.month, item.weekday, item.nth)
          const wall = day === undefined ? undefined : day * DAY_MS + item.wall % DAY_MS
          if (wall !== undefined && wall >= item.wall && wall <= item.until) walls.push(wall)
        }
      }
      for (const wall of walls) {
        const at = wall - item.from
        if (at <= instant && at > best) { best = at; offset = item.to }
      }
    }
    return offset
  }
}

function zoneOf(tzid: string, lines: readonly SourceLine[]): OffsetAt | undefined {
  // Some producers write a path such as `/mozilla.org/20050126_1/Europe/Berlin`.
  const segments = tzid.split('/')
  const names = tzid.startsWith('/') ? [segments.slice(-3).join('/'), segments.slice(-2).join('/')] : [tzid]
  for (const name of [...names, WINDOWS_ZONES[tzid]]) {
    const zone = name === undefined ? undefined : intlZone(name)
    if (zone !== undefined) return zone
  }
  return fileZone(tzid, lines)
}

/** The instant of a wall-clock time: the first of two when clocks go back, shifted forward when it is skipped. */
function instantOf(wall: number, offsetAt: OffsetAt): number {
  const before = offsetAt(wall - DAY_MS)
  const candidates = [before, offsetAt(wall + DAY_MS)].map(offset => wall - offset)
  const valid = candidates.filter(instant => wall - offsetAt(instant) === instant)
  return valid.length === 0 ? wall - before : Math.min(...valid)
}

/**
 * How one time value is written. `wall` holds its clock fields as UTC milliseconds and `instant` the moment it
 * names; the two are equal for dates, UTC, and floating times.
 */
interface TimeForm {
  readonly kind: 'date' | 'utc' | 'zone' | 'floating'
  readonly offsetAt?: OffsetAt
}

interface TimeValue extends TimeForm {
  readonly wall: number
  readonly instant: number
}

function atWall(form: TimeForm, wall: number): TimeValue {
  return { ...form, wall, instant: form.offsetAt === undefined ? wall : instantOf(wall, form.offsetAt) }
}

function atInstant(form: TimeForm, instant: number): TimeValue {
  return { ...form, instant, wall: instant + (form.offsetAt?.(instant) ?? 0) }
}

/** Parse one value of a `DTSTART`-like line; an unknown zone name gives floating time. */
function timeValue(value: string, params: Readonly<Record<string, string>>, lines: readonly SourceLine[]): TimeValue | undefined {
  const trimmed = value.trim()
  const wall = wallOf(trimmed)
  if (wall === undefined) return undefined
  if (!trimmed.includes('T')) return atWall({ kind: 'date' }, wall)
  if (trimmed.endsWith('Z')) return atWall({ kind: 'utc' }, wall)
  const tzid = params['TZID']
  const offsetAt = tzid === undefined ? undefined : zoneOf(tzid, lines)
  return atWall(offsetAt === undefined ? { kind: 'floating' } : { kind: 'zone', offsetAt }, wall)
}

function isoOf(time: TimeValue): string {
  const text = new Date(time.wall).toISOString()
  if (time.kind === 'date') return text.slice(0, 10)
  if (time.kind === 'utc') return `${text.slice(0, 19)}Z`
  if (time.kind === 'floating') return text.slice(0, 19)
  const minutes = Math.round((time.wall - time.instant) / 60_000)
  const pad = (part: number): string => String(part).padStart(2, '0')
  const size = Math.abs(minutes)
  return `${text.slice(0, 19)}${minutes < 0 ? '-' : '+'}${pad(Math.floor(size / 60))}:${pad(size % 60)}`
}

function icsValueOf(time: TimeValue): string {
  const text = new Date(time.wall).toISOString().replace(/[-:]/gu, '')
  if (time.kind === 'date') return text.slice(0, 8)
  return `${text.slice(0, 15)}${time.kind === 'utc' ? 'Z' : ''}`
}

const WEEKDAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA']

/** Day number (days since 1970-01-01) of the nth weekday of a month; negative `nth` counts from the end. */
function nthWeekday(year: number, month: number, weekday: number, nth: number): number | undefined {
  const days = weekdaysOfMonth(year, month, weekday)
  return days[nth > 0 ? nth - 1 : days.length + nth]
}

function weekdaysOfMonth(year: number, month: number, weekday: number): number[] {
  const first = Date.UTC(year, month, 1) / DAY_MS
  const next = Date.UTC(year, month + 1, 1) / DAY_MS
  const days: number[] = []
  for (let day = first + (weekday - weekdayOf(first) + 7) % 7; day < next; day += 7) days.push(day)
  return days
}

function weekdayOf(day: number): number {
  return new Date(day * DAY_MS).getUTCDay()
}

const COMPUTED_PARTS = new Set(['FREQ', 'INTERVAL', 'COUNT', 'UNTIL', 'BYDAY', 'BYMONTH', 'BYMONTHDAY', 'WKST'])
const MAX_PERIODS = 30_000
const MAX_OCCURRENCES = 1_000

function ruleParts(rule: string): Map<string, string> {
  return new Map(rule.trim().toUpperCase().split(';').filter(part => part !== '').map((part) => {
    const [key = '', value = ''] = part.split('=')
    return [key, value]
  }))
}

/**
 * Starts of an `RRULE` series that can fall inside the range, or `undefined` when the rule is not one computed here.
 * `DTSTART` is the first occurrence and counts toward `COUNT`.
 */
function ruleStarts(rule: string, start: TimeValue, fromMs: number, toMs: number, durationMs: number): TimeValue[] | undefined {
  const parts = ruleParts(rule)
  const freq = parts.get('FREQ') ?? ''
  const interval = Number(parts.get('INTERVAL') ?? '1')
  const count = Number(parts.get('COUNT') ?? String(Number.MAX_SAFE_INTEGER))
  const until = parts.get('UNTIL')
  const untilWall = until === undefined ? undefined : wallOf(until)
  const byMonth = parts.get('BYMONTH')?.split(',').map(Number)
  const byMonthDay = parts.get('BYMONTHDAY')?.split(',').map(Number)
  const byDay = parts.get('BYDAY')?.split(',').map((item) => {
    const match = /^([+-]?\d{1,2})?(SU|MO|TU|WE|TH|FR|SA)$/u.exec(item)
    return match === null ? undefined : { nth: Number(match[1] ?? '0'), weekday: WEEKDAYS.indexOf(match[2] ?? '') }
  })
  const days = byDay?.flatMap(item => item === undefined ? [] : [item])
  const unsupported = [...parts.keys()].some(key => !COMPUTED_PARTS.has(key))
    || !['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'].includes(freq)
    || !Number.isInteger(interval) || interval < 1 || Number.isNaN(count)
    || (until !== undefined && untilWall === undefined)
    || byDay?.length !== days?.length
    || ((freq === 'DAILY' || freq === 'WEEKLY') && days?.some(item => item.nth !== 0) === true)
    || (freq === 'WEEKLY' && byMonthDay !== undefined)
    || (freq === 'YEARLY' && days !== undefined && byMonth === undefined)
  if (unsupported) return undefined

  const origin = new Date(start.wall)
  const startDay = Math.floor(start.wall / DAY_MS)
  const clock = start.wall - startDay * DAY_MS
  const weekStart = Math.max(WEEKDAYS.indexOf(parts.get('WKST') ?? 'MO'), 0)
  const inMonthDay = (day: number): boolean => {
    if (byMonthDay === undefined) return true
    const date = new Date(day * DAY_MS)
    const length = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate()
    return byMonthDay.some(value => (value > 0 ? value : length + value + 1) === date.getUTCDate())
  }
  const monthDays = (year: number, month: number): number[] => {
    const first = Date.UTC(year, month, 1) / DAY_MS
    const length = Date.UTC(year, month + 1, 1) / DAY_MS - first
    let found: number[]
    if (days !== undefined) {
      found = days.flatMap(({ nth, weekday }) => {
        if (nth === 0) return weekdaysOfMonth(year, month, weekday)
        const day = nthWeekday(year, month, weekday, nth)
        return day === undefined ? [] : [day]
      })
    } else if (byMonthDay !== undefined) {
      found = Array.from({ length }, (_, index) => first + index)
    } else {
      found = origin.getUTCDate() <= length ? [first + origin.getUTCDate() - 1] : []
    }
    return found.filter(inMonthDay)
  }
  const period = (index: number): { readonly first: number; readonly days: number[] } => {
    const step = index * interval
    if (freq === 'DAILY') {
      const day = startDay + step
      const fits = (days === undefined || days.some(item => item.weekday === weekdayOf(day))) && inMonthDay(day)
      return { first: day, days: fits ? [day] : [] }
    }
    if (freq === 'WEEKLY') {
      const first = startDay - (weekdayOf(startDay) - weekStart + 7) % 7 + step * 7
      const wanted = days?.map(item => item.weekday) ?? [weekdayOf(startDay)]
      return { first, days: wanted.map(weekday => first + (weekday - weekStart + 7) % 7) }
    }
    if (freq === 'MONTHLY') {
      const first = Date.UTC(origin.getUTCFullYear(), origin.getUTCMonth() + step, 1)
      const date = new Date(first)
      return { first: first / DAY_MS, days: monthDays(date.getUTCFullYear(), date.getUTCMonth()) }
    }
    const year = origin.getUTCFullYear() + step
    const months = byMonth?.map(month => month - 1)
      ?? (byMonthDay === undefined ? [origin.getUTCMonth()] : Array.from({ length: 12 }, (_, month) => month))
    return { first: Date.UTC(year, 0, 1) / DAY_MS, days: months.flatMap(month => monthDays(year, month)) }
  }

  const found: TimeValue[] = []
  const near = 2 * DAY_MS
  let seen = 0
  const take = (wall: number): boolean => {
    if (untilWall !== undefined) {
      // A UTC `UNTIL` is compared with the instant; near the limit the two clocks differ by the zone offset.
      const value = until?.endsWith('Z') === true && wall > untilWall - near ? atWall(start, wall).instant : wall
      const limit = until?.includes('T') === false ? untilWall + DAY_MS - 1 : untilWall
      if (value > limit) return false
    }
    if (++seen > count || wall > toMs + near || found.length >= MAX_OCCURRENCES) return false
    if (wall + durationMs + near >= fromMs) found.push(atWall(start, wall))
    return true
  }
  if (!take(start.wall)) return found
  for (let index = 0; index < MAX_PERIODS; index++) {
    const current = period(index)
    if (current.first * DAY_MS > toMs + near) return found
    for (const day of [...new Set(current.days)].sort((left, right) => left - right)) {
      const wall = day * DAY_MS + clock
      if (wall <= start.wall) continue
      if (byMonth !== undefined && !byMonth.includes(new Date(wall).getUTCMonth() + 1)) continue
      if (!take(wall)) return found
    }
  }
  return undefined
}

function stripUriPrefix(value: string, prefix: string): string {
  const trimmed = value.trim()
  return trimmed.toLowerCase().startsWith(prefix) ? trimmed.slice(prefix.length) : trimmed
}

/** A `VEVENT`: the lines that belong to it directly, not to a subcomponent such as `VALARM`. */
interface EventBlock {
  readonly own: readonly number[]
  /** Line before which new properties go: the first subcomponent or the `END` line. */
  readonly insertAt: number
}

function eventBlocks(lines: readonly SourceLine[]): EventBlock[] {
  const blocks: EventBlock[] = []
  let open: { own: number[]; insertAt: number | undefined } | undefined
  let depth = 0
  lines.forEach((line, index) => {
    if (line.name === 'BEGIN') {
      if (open !== undefined) {
        open.insertAt ??= index
        depth++
      } else if (line.value.trim().toUpperCase() === 'VEVENT') open = { own: [], insertAt: undefined }
    } else if (line.name === 'END') {
      if (open === undefined) return
      if (depth > 0) depth--
      else {
        blocks.push({ own: open.own, insertAt: open.insertAt ?? index })
        open = undefined
      }
    } else if (open !== undefined && depth === 0) open.own.push(index)
  })
  return blocks
}

function ownLines(lines: readonly SourceLine[], block: EventBlock): SourceLine[] {
  return block.own.flatMap(index => lines[index] ?? [])
}

function lineNamed(props: readonly SourceLine[], name: string): SourceLine | undefined {
  return props.find(line => line.name === name)
}

function textOf(props: readonly SourceLine[], name: string): string {
  return unescapeText(lineNamed(props, name)?.value ?? '')
}

function lineTime(line: SourceLine | undefined, lines: readonly SourceLine[]): TimeValue | undefined {
  return line === undefined ? undefined : timeValue(line.value, line.params, lines)
}

function durationMs(value: string): number {
  const match = /^\+?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/u.exec(value.trim())
  if (match === null) return 0
  const [weeks, days, hours, minutes, seconds] = match.slice(1).map(part => Number(part || 0))
  return (((weeks ?? 0) * 7 + (days ?? 0)) * 86_400 + (hours ?? 0) * 3600 + (minutes ?? 0) * 60 + (seconds ?? 0)) * 1000
}

/** The end of an event from `DTEND` or `DURATION`; its start when it has neither. */
function eventEnd(props: readonly SourceLine[], start: TimeValue, lines: readonly SourceLine[]): TimeValue {
  const end = lineTime(lineNamed(props, 'DTEND'), lines)
  if (end !== undefined) return end
  return atInstant(start, start.instant + durationMs(lineNamed(props, 'DURATION')?.value ?? ''))
}

function isSeries(props: readonly SourceLine[]): boolean {
  return props.some(line => line.name === 'RRULE' || line.name === 'RDATE')
}

/** The series or single event of a resource: the `VEVENT` that is no override instance. */
function masterBlock(lines: readonly SourceLine[], blocks: readonly EventBlock[]): EventBlock | undefined {
  return blocks.find(block => lineNamed(ownLines(lines, block), 'RECURRENCE-ID') === undefined) ?? blocks[0]
}

function eventData(lines: readonly SourceLine[], block: EventBlock): CalendarEventData {
  const props = ownLines(lines, block)
  const startLine = lineNamed(props, 'DTSTART')
  const start = lineTime(startLine, lines)
  const recurrenceId = lineTime(lineNamed(props, 'RECURRENCE-ID'), lines)
  const startText = start === undefined ? startLine?.value.trim() ?? '' : isoOf(start)
  return {
    uid: textOf(props, 'UID'),
    title: textOf(props, 'SUMMARY'),
    start: startText,
    end: start === undefined ? startText : isoOf(eventEnd(props, start, lines)),
    allDay: start?.kind === 'date',
    location: textOf(props, 'LOCATION'),
    description: textOf(props, 'DESCRIPTION'),
    organizer: stripUriPrefix(lineNamed(props, 'ORGANIZER')?.value ?? '', 'mailto:'),
    attendees: props.filter(line => line.name === 'ATTENDEE')
      .map(line => stripUriPrefix(line.value, 'mailto:'))
      .filter(address => address !== ''),
    status: lineNamed(props, 'STATUS')?.value.trim() ?? '',
    recurring: isSeries(props) || recurrenceId !== undefined,
    ...recurrenceId === undefined ? {} : { occurrence: isoOf(recurrenceId) },
  }
}

/**
 * Parse the series or single `VEVENT` of an iCalendar text.
 * @param ics - iCalendar text.
 * @returns parsed event, or `undefined` when no `VEVENT` is present.
 */
export function parseIcsEvent(ics: string): CalendarEventData | undefined {
  const lines = readSourceLines(ics)
  const block = masterBlock(lines, eventBlocks(lines))
  return block === undefined ? undefined : eventData(lines, block)
}

function listTimes(props: readonly SourceLine[], name: string, lines: readonly SourceLine[]): (TimeValue | undefined)[] {
  return props.filter(line => line.name === name)
    .flatMap(line => line.value.split(',').map(value => timeValue(value, line.params, lines)))
}

/**
 * List the events of one calendar resource inside a range. A server that expands series returns one `VEVENT` per
 * occurrence; a series that arrives unexpanded is computed here for the common rules.
 * @param ics - iCalendar text.
 * @param fromMs - start of the range.
 * @param toMs - end of the range.
 * @returns one entry per event or occurrence.
 */
export function parseIcsOccurrences(ics: string, fromMs: number, toMs: number): CalendarEventData[] {
  const lines = readSourceLines(ics)
  const blocks = eventBlocks(lines)
  const master = blocks.find((block) => {
    const props = ownLines(lines, block)
    return isSeries(props) && lineNamed(props, 'RECURRENCE-ID') === undefined
  })
  if (master === undefined) return blocks.map(block => eventData(lines, block))

  const props = ownLines(lines, master)
  const data = eventData(lines, master)
  const inRange = (start: number, end: number): boolean => start < toMs && (end > fromMs || start >= fromMs)
  const overrides = blocks.filter(block => block !== master).map((block) => {
    const own = ownLines(lines, block)
    return { block, own, id: lineNamed(own, 'RECURRENCE-ID'), start: lineTime(lineNamed(own, 'DTSTART'), lines) }
  })
  const rows = overrides
    .filter(item => item.start !== undefined && inRange(item.start.instant, eventEnd(item.own, item.start, lines).instant))
    .map(item => eventData(lines, item.block))

  const start = lineTime(lineNamed(props, 'DTSTART'), lines)
  if (start === undefined) return [data]
  const end = eventEnd(props, start, lines)
  const length = end.instant - start.instant
  const rule = lineNamed(props, 'RRULE')?.value
  const fromRule = rule === undefined ? [start] : ruleStarts(rule, start, fromMs, toMs, length)
  const added = listTimes(props, 'RDATE', lines)
  const skipped = [
    ...listTimes(props, 'EXDATE', lines),
    ...overrides.map(item => lineTime(item.id, lines)),
  ]
  const computable = fromRule !== undefined && added.every(time => time !== undefined)
    && overrides.every(item => item.id?.params['RANGE'] === undefined)
  if (!computable) return [{ ...data, start: '', end: '', recurrence: 'not-computed', seriesStart: data.start }, ...rows]

  const excluded = new Set(skipped.map(time => time?.instant))
  for (const occurrence of [...fromRule, ...added]) {
    if (excluded.has(occurrence.instant) || !inRange(occurrence.instant, occurrence.instant + length)) continue
    excluded.add(occurrence.instant)
    rows.push({
      ...data,
      start: isoOf(occurrence),
      end: isoOf(atInstant(end, occurrence.instant + length)),
      occurrence: isoOf(occurrence),
    })
  }
  return rows
}

const SAFE_EMAIL = /^[^\s<>@,;"()[\]\\]+@[^\s<>@,;"()[\]\\]+$/u

function requireMailAddress(address: string): string {
  const trimmed = address.trim()
  if (!SAFE_EMAIL.test(trimmed)) {
    throw new IntegrationError('An email address must be a plain local@domain address', 'INTEGRATION_INVALID_INPUT')
  }
  return trimmed
}

/**
 * Serialize a calendar event as RFC 5545 iCalendar with 75-octet line folding and CRLF endings.
 * @param input - event fields.
 * @param nowIso - ISO timestamp for `DTSTAMP`; defaults to the current time.
 * @returns folded RFC 5545 iCalendar text.
 */
export function buildIcsEvent(input: CalendarEventInput, nowIso: string = new Date().toISOString()): string {
  const allDay = input.allDay ?? false
  const startLine = allDay ? `DTSTART;VALUE=DATE:${formatIcsDate(input.start)}` : `DTSTART:${formatIcsUtc(input.start)}`
  const endLine = allDay ? `DTEND;VALUE=DATE:${formatIcsDate(input.end)}` : `DTEND:${formatIcsUtc(input.end)}`
  const attendees = (input.attendees ?? []).map(requireMailAddress)
  const rawLines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Moonweave//Orsus//EN',
    'BEGIN:VEVENT',
    `UID:${escapeText(input.uid)}`,
    `DTSTAMP:${formatIcsUtc(nowIso)}`,
    startLine,
    endLine,
    `SUMMARY:${escapeText(input.title)}`,
    ...input.location !== undefined && input.location !== '' ? [`LOCATION:${escapeText(input.location)}`] : [],
    ...input.description !== undefined && input.description !== '' ? [`DESCRIPTION:${escapeText(input.description)}`] : [],
    ...input.status !== undefined && input.status !== '' ? [`STATUS:${escapeText(input.status)}`] : [],
    ...input.organizer !== undefined && input.organizer !== '' ? [`ORGANIZER:mailto:${requireMailAddress(input.organizer)}`] : [],
    ...attendees.map(address => `ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:${address}`),
    'END:VEVENT',
    'END:VCALENDAR',
  ]
  return `${rawLines.map(foldLine).join('\r\n')}\r\n`
}

function refuse(key: IntegrationAppLocaleKey): IntegrationError {
  return localizedAppError(key, 'INTEGRATION_INVALID_INPUT')
}

/** Read a new start or end in the form of the original value. */
function changedTime(input: string, form: TimeForm): TimeValue {
  if (form.kind === 'date') return atWall(form, wallOf(formatIcsDate(input)) ?? 0)
  const match = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/iu.exec(input.trim())
  if (form.kind === 'utc') return atWall(form, wallOf(formatIcsUtc(input)) ?? 0)
  if (match === null) throw new IntegrationError('The time value must be a valid ISO 8601 timestamp', 'INTEGRATION_INVALID_INPUT')
  if (match[7] !== undefined) {
    // A floating or unknown-zone value has no instant to convert from.
    if (form.kind === 'floating') throw refuse('error.eventFloating')
    return atInstant(form, Date.parse(input.trim()))
  }
  return atWall(form, Date.UTC(
    Number(match[1]), Number(match[2]) - 1, Number(match[3]), Number(match[4]), Number(match[5]), Number(match[6] ?? '0'),
  ))
}

/** Refuse the changes of a series that would move, drop, or multiply its occurrences. */
function checkSeriesTimes(
  props: readonly SourceLine[],
  hasOverrides: boolean,
  before: { readonly start: TimeValue; readonly end: TimeValue },
  after: { readonly start: TimeValue; readonly end: TimeValue },
): void {
  const moved = after.start.instant !== before.start.instant
  if (moved && (hasOverrides || props.some(line => line.name === 'EXDATE' || line.name === 'RDATE'))) {
    throw refuse('error.seriesExceptions')
  }
  const rule = lineNamed(props, 'RRULE')?.value
  if (rule === undefined) return
  const parts = ruleParts(rule)
  const dayMoved = Math.floor(after.start.wall / DAY_MS) !== Math.floor(before.start.wall / DAY_MS)
  const dayBound = ['BYDAY', 'BYMONTHDAY', 'BYMONTH', 'BYSETPOS', 'BYYEARDAY', 'BYWEEKNO'].some(key => parts.has(key))
  const clockBound = ['BYHOUR', 'BYMINUTE', 'BYSECOND'].some(key => parts.has(key))
  if ((dayMoved && dayBound) || (moved && clockBound)) throw refuse('error.seriesRule')
  const second = ruleStarts(rule, before.start, before.start.wall, before.start.wall + 1_500 * DAY_MS, 0)?.[1]
  if (second === undefined) {
    if (dayMoved && parts.get('COUNT') !== '1') throw refuse('error.seriesRule')
    return
  }
  const length = after.end.instant - after.start.instant
  const onLaterOccurrence = dayMoved && Math.floor(after.start.wall / DAY_MS) >= Math.floor(second.wall / DAY_MS)
  const overlapping = length > second.instant - before.start.instant && length > before.end.instant - before.start.instant
  if (onLaterOccurrence || overlapping) throw refuse('error.seriesOccurrence')
}

/** Write the new `DTSTART`, `DTEND`, and `UNTIL` lines; an unchanged start or end keeps its line. */
function editEventTimes(
  edit: LineEdit,
  lines: readonly SourceLine[],
  props: readonly SourceLine[],
  hasOverrides: boolean,
  changes: CalendarEventChanges,
): void {
  if (changes.start === undefined && changes.end === undefined && changes.allDay === undefined) return
  const startLine = lineNamed(props, 'DTSTART')
  const start = lineTime(startLine, lines)
  if (startLine === undefined || start === undefined) throw refuse('error.eventTimes')
  const end = eventEnd(props, start, lines)
  const endLine = lineNamed(props, 'DTEND')
  const series = isSeries(props) || hasOverrides
  const allDay = changes.allDay ?? start.kind === 'date'
  const toggled = allDay !== (start.kind === 'date')
  const writeAt = (name: string, line: SourceLine | undefined, content: string): void => {
    const index = line === undefined ? undefined : edit.indexes(name)[0]
    if (index === undefined) edit.add(content)
    else edit.replace(index, newLine(content))
  }

  if (toggled) {
    if (series) throw refuse('error.seriesAllDay')
    if (!allDay && (changes.start === undefined || changes.end === undefined)) throw refuse('error.eventBothTimes')
    const form: TimeForm = { kind: allDay ? 'date' : 'utc' }
    const day = (time: TimeValue): string => new Date(time.wall).toISOString().slice(0, 10)
    const nextStart = changedTime(changes.start ?? day(start), form)
    let nextEnd = changedTime(changes.end ?? day(end), form)
    if (allDay && changes.end === undefined && nextEnd.wall <= nextStart.wall) nextEnd = atWall(form, nextStart.wall + DAY_MS)
    if (nextEnd.instant < nextStart.instant) throw refuse('error.eventOrder')
    const suffix = allDay ? ';VALUE=DATE' : ''
    writeAt('DTSTART', startLine, `${linePrefix(startLine, ['TZID', 'VALUE'])}${suffix}:${icsValueOf(nextStart)}`)
    const endPrefix = endLine === undefined ? 'DTEND' : linePrefix(endLine, ['TZID', 'VALUE'])
    writeAt('DTEND', endLine, `${endPrefix}${suffix}:${icsValueOf(nextEnd)}`)
    edit.remove('DURATION')
    return
  }

  const endForm = endLine === undefined ? start : end
  const nextStart = changes.start === undefined ? start : changedTime(changes.start, start)
  const startMoved = nextStart.instant !== start.instant
  const askedEnd = changes.end === undefined ? undefined : changedTime(changes.end, endForm)
  // Without `DTEND` the duration travels with the start.
  const keptEnd = endLine === undefined ? atInstant(start, nextStart.instant + end.instant - start.instant) : end
  const endMoved = askedEnd !== undefined && askedEnd.instant !== keptEnd.instant
  const nextEnd = endMoved ? askedEnd : keptEnd
  if (!startMoved && !endMoved) return
  if (nextEnd.instant < nextStart.instant) throw refuse('error.eventOrder')
  if (series) checkSeriesTimes(props, hasOverrides, { start, end }, { start: nextStart, end: nextEnd })

  if (startMoved) {
    writeAt('DTSTART', startLine, `${linePrefix(startLine)}:${icsValueOf(nextStart)}`)
    const rule = lineNamed(props, 'RRULE')
    const until = /UNTIL=([0-9TZ]+)/iu.exec(rule?.value ?? '')?.[1]
    const untilWall = until === undefined ? undefined : wallOf(until)
    if (rule !== undefined && until !== undefined && untilWall !== undefined) {
      // `UNTIL` moves with the start so the series keeps its number of occurrences.
      const kind = !until.includes('T') ? 'date' : until.endsWith('Z') ? 'utc' : 'floating'
      const shifted = icsValueOf(atWall({ kind }, untilWall + nextStart.wall - start.wall))
      writeAt('RRULE', rule, `${linePrefix(rule)}:${rule.value.replace(until, shifted)}`)
    }
  }
  if (endMoved) {
    const prefix = endLine === undefined ? linePrefix(startLine).replace(/^DTSTART/iu, 'DTEND') : linePrefix(endLine)
    writeAt('DTEND', endLine, `${prefix}:${icsValueOf(nextEnd)}`)
    edit.remove('DURATION')
  }
}

function editAttendees(edit: LineEdit, props: readonly SourceLine[], attendees: readonly string[]): void {
  const wanted = new Map(attendees.map(address => [requireMailAddress(address).toLowerCase(), address]))
  const present = new Set<string>()
  const indexes = edit.indexes('ATTENDEE')
  props.filter(line => line.name === 'ATTENDEE').forEach((line, position) => {
    const address = [stripUriPrefix(line.value, 'mailto:'), line.params['EMAIL'] ?? '']
      .map(value => value.toLowerCase())
      .find(value => SAFE_EMAIL.test(value))
    // An attendee without an address cannot be named in the replacement list, so it stays.
    if (address === undefined) return
    const index = indexes[position]
    if (wanted.has(address)) present.add(address)
    else if (index !== undefined) edit.replace(index)
  })
  for (const [key, address] of wanted) {
    if (!present.has(key)) edit.add(`ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:${requireMailAddress(address)}`)
  }
}

/**
 * Change properties of the series or single `VEVENT` of a calendar resource. Every other line, including time
 * zones, override instances, alarms, and unknown properties, is written back as it was.
 * @param ics - original iCalendar text.
 * @param changes - properties to change.
 * @param nowIso - ISO timestamp for `DTSTAMP` and `LAST-MODIFIED`.
 * @returns the edited iCalendar text.
 * @throws IntegrationError `INTEGRATION_INVALID_INPUT` when a change of a series or a time cannot be made safely;
 * `INTEGRATION_BAD_ANSWER` when the text holds no `VEVENT`.
 */
export function editIcsEvent(ics: string, changes: CalendarEventChanges, nowIso: string = new Date().toISOString()): string {
  const lines = readSourceLines(ics)
  const blocks = eventBlocks(lines)
  const master = masterBlock(lines, blocks)
  if (master === undefined) {
    throw new IntegrationError('The server answered in an unknown format', 'INTEGRATION_BAD_ANSWER', { problem: 'bad-answer' })
  }
  const props = ownLines(lines, master)
  const current = eventData(lines, master)
  const edit = new LineEdit(lines, master.own, master.insertAt)
  editEventTimes(edit, lines, props, blocks.length > 1, changes)
  edit.text('SUMMARY', changes.title, current.title)
  edit.text('LOCATION', changes.location, current.location)
  edit.text('DESCRIPTION', changes.description, current.description)
  // Apple and Outlook display these copies in place of the plain property, so a stale copy would hide the change.
  if (changes.location !== undefined && changes.location !== current.location) edit.remove('X-APPLE-STRUCTURED-LOCATION')
  if (changes.description !== undefined && changes.description !== current.description) edit.remove('X-ALT-DESC')
  if (changes.attendees !== undefined) editAttendees(edit, props, changes.attendees)
  if (current.uid === '') edit.set('UID', randomUUID())
  const stamp = formatIcsUtc(nowIso)
  edit.set('DTSTAMP', stamp)
  edit.set('LAST-MODIFIED', stamp)
  edit.set('SEQUENCE', String((Number(lineNamed(props, 'SEQUENCE')?.value ?? '0') || 0) + 1))
  return edit.render()
}

/**
 * Parse the first `VCARD` inside a vCard 3.0 or 4.0 text.
 * @param vcf - vCard text.
 * @returns parsed contact, or `undefined` when no `VCARD` is present.
 */
export function parseVCard(vcf: string): ContactCardData | undefined {
  const lines = parseContentLines(vcf)
  let inCard = false
  let foundCard = false
  let uid = ''
  let fullName = ''
  let givenName = ''
  let familyName = ''
  let organization = ''
  let title = ''
  let note = ''
  const emails: string[] = []
  const phones: string[] = []

  for (const line of lines) {
    if (line.name === 'BEGIN' && line.value.trim().toUpperCase() === 'VCARD') {
      inCard = true
      foundCard = true
      continue
    }
    if (line.name === 'END' && line.value.trim().toUpperCase() === 'VCARD') {
      if (inCard) break
      continue
    }
    if (!inCard) continue
    switch (line.name) {
      case 'UID': uid = unescapeText(line.value); break
      case 'FN': fullName = unescapeText(line.value); break
      case 'N': {
        const parts = splitEscaped(line.value, ';')
        familyName = parts[0] ?? ''
        givenName = parts[1] ?? ''
        break
      }
      case 'EMAIL': {
        const value = stripUriPrefix(unescapeText(line.value), 'mailto:')
        if (value !== '') emails.push(value)
        break
      }
      case 'TEL': {
        const value = stripUriPrefix(unescapeText(line.value), 'tel:')
        if (value !== '') phones.push(value)
        break
      }
      case 'ORG': {
        const parts = splitEscaped(line.value, ';').filter(part => part !== '')
        organization = parts.join(' / ')
        break
      }
      case 'TITLE': title = unescapeText(line.value); break
      case 'NOTE': note = unescapeText(line.value); break
      default: break
    }
  }
  if (!foundCard) return undefined
  return { uid, fullName, givenName, familyName, emails, phones, organization, title, note }
}

/**
 * Serialize a contact as a vCard 3.0 payload (RFC 2426 / RFC 6352 §5.1) with 75-octet line folding and CRLF endings.
 * @param input - contact fields.
 * @returns folded vCard text.
 */
export function buildVCard(input: ContactCardInput): string {
  const family = input.familyName ?? ''
  const given = input.givenName ?? ''
  const rawLines = [
    'BEGIN:VCARD',
    'VERSION:3.0',
    'PRODID:-//Moonweave//Orsus//EN',
    `UID:${escapeText(input.uid)}`,
    `FN:${escapeText(input.fullName)}`,
    `N:${escapeText(family)};${escapeText(given)};;;`,
    ...(input.emails ?? []).map(email => `EMAIL;TYPE=INTERNET:${escapeText(email.trim())}`),
    ...(input.phones ?? []).map(phone => `TEL;TYPE=VOICE:${escapeText(phone.trim())}`),
    ...input.organization !== undefined && input.organization !== '' ? [`ORG:${escapeText(input.organization)}`] : [],
    ...input.title !== undefined && input.title !== '' ? [`TITLE:${escapeText(input.title)}`] : [],
    ...input.note !== undefined && input.note !== '' ? [`NOTE:${escapeText(input.note)}`] : [],
    'END:VCARD',
  ]
  return `${rawLines.map(foldLine).join('\r\n')}\r\n`
}

/** Split a structured value on unescaped `;` without unescaping, so untouched components stay as written. */
function splitComponents(value: string): string[] {
  const parts = ['']
  for (const token of value.match(/\\.|[^\\]|\\$/gu) ?? []) {
    if (token === ';') parts.push('')
    else parts.push(`${parts.pop() ?? ''}${token}`)
  }
  return parts
}

function phoneKey(value: string): string {
  return value.replace(/[\s().-]/gu, '')
}

/** Replace a list property: entries that stay keep their line, group, and parameters. */
function editList(
  edit: LineEdit,
  lines: readonly SourceLine[],
  name: 'EMAIL' | 'TEL',
  next: readonly string[],
  version4: boolean,
): void {
  const uriPrefix = name === 'EMAIL' ? 'mailto:' : 'tel:'
  const key = name === 'EMAIL' ? (value: string): string => value.toLowerCase() : phoneKey
  const wanted = next.map(value => value.trim()).filter(value => value !== '')
  const unused = new Set(wanted.keys())
  for (const index of edit.indexes(name)) {
    const line = lines[index]
    if (line === undefined) continue
    const text = unescapeText(line.value)
    const value = stripUriPrefix(text, uriPrefix)
    if (value === '') continue
    const found = [...unused].find(position => wanted[position] === value)
      ?? [...unused].find(position => key(wanted[position] ?? '') === key(value))
    if (found !== undefined) {
      unused.delete(found)
      const replacement = wanted[found] ?? ''
      if (replacement === value) continue
      const uri = text.toLowerCase().startsWith(uriPrefix)
      const written = uri ? `${uriPrefix}${replacement}` : escapeText(replacement)
      edit.replace(index, newLine(`${linePrefix(line, VALUE_PARAMS)}:${written}`))
      continue
    }
    edit.replace(index)
    if (line.group === '') continue
    // A group label such as `item1.X-ABLABEL` goes with its property when nothing else is left in the group.
    const rest = lines.map((other, position) => ({ other, position }))
      .filter(({ other, position }) => position !== index && other.group === line.group)
    if (rest.every(({ other }) => other.name.startsWith('X-AB'))) {
      for (const { position } of rest) edit.replace(position)
    }
  }
  const type = name === 'EMAIL' ? 'INTERNET' : 'VOICE'
  for (const position of unused) {
    edit.add(`${name}${version4 ? '' : `;TYPE=${type}`}:${escapeText(wanted[position] ?? '')}`)
  }
}

/**
 * Change properties of the first `VCARD` of a text. Every other line, including photos, addresses, birthdays,
 * groups, and type parameters, is written back as it was.
 * @param vcf - original vCard text.
 * @param changes - properties to change.
 * @param nowIso - ISO timestamp for an existing `REV`.
 * @returns the edited vCard text.
 * @throws IntegrationError `INTEGRATION_BAD_ANSWER` when the text holds no `VCARD`.
 */
export function editVCard(vcf: string, changes: ContactCardChanges, nowIso: string = new Date().toISOString()): string {
  const lines = readSourceLines(vcf)
  const is = (line: SourceLine, name: string): boolean => line.name === name && line.value.trim().toUpperCase() === 'VCARD'
  const begin = lines.findIndex(line => is(line, 'BEGIN'))
  const end = lines.findIndex((line, index) => index > begin && is(line, 'END'))
  const current = parseVCard(vcf)
  if (begin < 0 || end < 0 || current === undefined) {
    throw new IntegrationError('The server answered in an unknown format', 'INTEGRATION_BAD_ANSWER', { problem: 'bad-answer' })
  }
  const own = Array.from({ length: end - begin - 1 }, (_, offset) => begin + 1 + offset)
  const edit = new LineEdit(lines, own, end)
  const version4 = edit.first('VERSION')?.value.trim().startsWith('4') === true

  if (changes.fullName !== undefined && changes.fullName !== current.fullName) edit.set('FN', escapeText(changes.fullName))
  const family = changes.familyName ?? current.familyName
  const given = changes.givenName ?? current.givenName
  if (family !== current.familyName || given !== current.givenName) {
    const parts = splitComponents(edit.first('N')?.value ?? '')
    while (parts.length < 5) parts.push('')
    if (family !== current.familyName) parts[0] = escapeText(family)
    if (given !== current.givenName) parts[1] = escapeText(given)
    edit.set('N', parts.join(';'))
  }
  if (changes.emails !== undefined) editList(edit, lines, 'EMAIL', changes.emails, version4)
  if (changes.phones !== undefined) editList(edit, lines, 'TEL', changes.phones, version4)
  if (changes.organization !== undefined && changes.organization !== current.organization) {
    if (changes.organization === '') edit.remove('ORG')
    else edit.set('ORG', changes.organization.split(' / ').map(escapeText).join(';'))
  }
  edit.text('TITLE', changes.title, current.title)
  edit.text('NOTE', changes.note, current.note)
  if (current.uid === '') edit.set('UID', randomUUID())
  if (edit.first('REV') !== undefined) edit.set('REV', formatIcsUtc(nowIso))
  return edit.render()
}
