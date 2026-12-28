/**
 * Calendar iCalendar (.ics) import and export dialog: exports non-canceled blocks with CATEGORIES and RRULE,
 * and parses pasted or uploaded .ics files, converting UTC and TZID times to local time, with per-event diagnostics.
 */

import { useMemo, useRef, useState } from 'react'
import { Copy, Download, Upload } from 'lucide-react'
import { ErrorBar, Button, Dialog, QuietArea, kit } from '@moonweaveai/orsus-client-ui-primitives'
import { storeResultError, useDo, useT, useWork, type Block } from '../projects/model.tsx'
import css from '../projects/projects.module.css'

const { Segmented, SettingRow, cx } = kit
const DAY_MS = 86_400_000
const ICS_SAMPLE = 'BEGIN:VEVENT\nDTSTART:20261203T100000\nDTEND:20261203T110000\nSUMMARY:Planning\nEND:VEVENT'
const pad = (n: number): string => String(n).padStart(2, '0')
const compact = (day: number): string => new Date(day * DAY_MS).toISOString().slice(0, 10).replace(/-/g, '')
const stamp = (day: number, hour: number): string =>
  `${compact(day)}T${pad(Math.floor(hour))}${pad(Math.round((hour % 1) * 60))}00`

/**
 * Serialize time blocks to iCalendar (.ics) text; agent runs carry a `CATEGORIES:run` line.
 * @param blocks - blocks with `day` as an offset from `today`.
 * @param today - UTC epoch day of today.
 * @returns CRLF-separated iCalendar text.
 */
export const toIcs = (blocks: readonly Block[], today: number): string => [
  'BEGIN:VCALENDAR',
  'VERSION:2.0',
  'PRODID:-//Orsus//Calendar//EN',
  ...blocks.flatMap(b => [
    'BEGIN:VEVENT',
    `UID:${b.id}@orsus`,
    `DTSTART:${stamp(today + b.day, b.from)}`,
    `DTEND:${stamp(today + b.day, b.to)}`,
    `SUMMARY:${b.title[0]}`,
    `CATEGORIES:${b.kind}`,
    ...(b.repeat === undefined ? [] : [`RRULE:FREQ=${b.repeat === 'weekly' ? 'WEEKLY' : 'DAILY;BYDAY=MO,TU,WE,TH,FR'}`]),
    'END:VEVENT',
  ]),
  'END:VCALENDAR',
].join('\r\n')

/** Validation problem code for an iCalendar event that cannot be placed directly on the calendar grid. */
export type IcsErrorCode =
  | 'missing-title'
  | 'invalid-start'
  | 'invalid-end'
  | 'multi-day'
  | 'end-before-start'
  | 'outside-hours'

/** One parsed event; `error` names why it cannot be placed on the grid. */
export interface IcsEvent {
  summary: string
  day: number
  from: number
  to: number
  error?: IcsErrorCode
  /** A `TZID` this runtime does not know; its times are read as local time. */
  unknownZone?: string
  /** How the event repeats, when the calendar has the same rule. */
  repeat?: NonNullable<Block['repeat']>
  /** The event repeats in a way the calendar cannot hold, so only its first date is imported. */
  firstOnly?: true
  /** The repeat would fit, but one of its dates was moved, which a repeating block cannot hold. */
  dateChanged?: true
}

const WORK_WEEK = 'FR,MO,TH,TU,WE'

/** The calendar's repeat rule of one event: undefined without a rule, `other` for a rule the calendar cannot hold. */
function readRepeat(chunk: string): IcsEvent['repeat'] | 'other' {
  const rule = property(chunk, 'RRULE').value
  if (rule === '') return property(chunk, 'RDATE').value === '' ? undefined : 'other'
  const parts = new Map(rule.toUpperCase().split(';').map(part => part.split('=', 2) as [string, string]))
  const [freq, days] = [parts.get('FREQ'), parts.get('BYDAY')?.split(',').toSorted().join(',')]
  const plain = [...parts.keys()].every(key => ['FREQ', 'BYDAY', 'INTERVAL', 'WKST'].includes(key))
    && (parts.get('INTERVAL') ?? '1') === '1' && property(chunk, 'EXDATE').value === ''
  if (plain && days === WORK_WEEK && (freq === 'DAILY' || freq === 'WEEKLY')) return 'weekdays'
  return plain && freq === 'WEEKLY' && (days === undefined || /^[A-Z]{2}$/.test(days)) ? 'weekly' : 'other'
}

/** A wall-clock time as if it were UTC, and the IANA zone it belongs to (`undefined`: floating local time). */
interface IcsPoint {
  readonly wall: number
  readonly zone?: string | undefined
  readonly unknownZone?: string | undefined
}

const zoneFormat = (timeZone: string): Intl.DateTimeFormat => new Intl.DateTimeFormat('en-US', {
  timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
})

/** Milliseconds the zone's wall clock is ahead of UTC at one instant. */
function zoneOffset(fmt: Intl.DateTimeFormat, instant: number): number {
  const part = Object.fromEntries(fmt.formatToParts(instant).map(p => [p.type, Number(p.value)]))
  return Date.UTC(part['year'] ?? 0, (part['month'] ?? 1) - 1, part['day'], part['hour'], part['minute'], part['second']) - instant
}

/** The instant of a zoned wall time: the earlier one when it occurs twice, shifted forward when it is skipped. */
function zonedInstant(wall: number, zone: string): number {
  const fmt = zoneFormat(zone)
  const before = zoneOffset(fmt, wall - DAY_MS)
  const real = [wall - before, wall - zoneOffset(fmt, wall + DAY_MS)].filter(at => zoneOffset(fmt, at) === wall - at)
  return real.length > 0 ? Math.min(...real) : wall - before
}

/** Day and hour on this device's clock for a wall time (floating) or an instant. */
function placeOnClock(time: number, floating: boolean, today: number): { day: number; h: number } {
  const local = new Date(time)
  const wall = floating ? time : Date.UTC(local.getFullYear(), local.getMonth(), local.getDate(), local.getHours(), local.getMinutes())
  const day = Math.floor(wall / DAY_MS)
  return { day: day - today, h: (wall - day * DAY_MS) / 3_600_000 }
}

/** The first `key` property of one event, with quoted parameters allowed to hold `:` and `;`. */
function property(chunk: string, key: string): { readonly params: string; readonly value: string } {
  const match = new RegExp(`^${key}((?:;(?:"[^"\\n]*"|[^":;\\n])*)*):(.*)$`, 'm').exec(chunk)
  return { params: match?.[1] ?? '', value: match?.[2]?.trim() ?? '' }
}

function readPoint(entry: { readonly params: string; readonly value: string }): IcsPoint | null {
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(?:\d{2})?(Z?)/.exec(entry.value)
  if (m === null) return null
  const wall = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]))
  if (m[6] === 'Z') return { wall, zone: 'UTC' }
  const tzid = /;TZID=(?:"([^"]*)"|([^;]*))/i.exec(entry.params)
  const zone = (tzid?.[1] ?? tzid?.[2])?.trim()
  if (zone === undefined || zone === '') return { wall }
  try {
    zoneFormat(zone)
    return { wall, zone }
  } catch (_unknownZone) {
    // Intl throws a RangeError for names outside the IANA database, such as Windows zone names.
    return { wall, unknownZone: zone }
  }
}

const place = (point: IcsPoint, today: number): { day: number; h: number } => point.zone === undefined
  ? placeOnClock(point.wall, true, today)
  : placeOnClock(zonedInstant(point.wall, point.zone), false, today)

/** End of an event given by `DURATION`: days and weeks move the start's calendar date, the rest is elapsed time. */
function afterDuration(start: IcsPoint, value: string, today: number): { day: number; h: number } | null {
  const m = /^\+?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(value)
  if (m === null || value.endsWith('P') || value.endsWith('T')) return null
  const [weeks = 0, days = 0, hours = 0, minutes = 0, seconds = 0] = m.slice(1).map((n: string | undefined) => Number(n ?? 0))
  const wall = start.wall + (weeks * 7 + days) * DAY_MS
  const elapsed = ((hours * 60 + minutes) * 60 + seconds) * 1000
  return start.zone === undefined
    ? placeOnClock(wall + elapsed, true, today)
    : placeOnClock(zonedInstant(wall, start.zone) + elapsed, false, today)
}

/**
 * Parse iCalendar text into placeable events on this device's clock. UTC (`Z`) and `TZID=` times are converted to
 * local time; floating times and unknown zone names are read as local time. `DURATION` stands in for a missing `DTEND`.
 * @param src - text containing `VEVENT` sections.
 * @param today - UTC epoch day of today.
 * @returns one entry per `VEVENT` with `day` as an offset from `today`.
 */
export function parseIcs(src: string, today: number): IcsEvent[] {
  const unfolded = src.replace(/\r\n?/g, '\n').replace(/\n[ \t]/g, '')
  const all = unfolded.split('BEGIN:VEVENT').slice(1)
    .map(section => (section.split('END:VEVENT')[0] ?? '').replace(/BEGIN:VALARM[\s\S]*?END:VALARM/g, ''))
  // One date of a series that was moved or changed is an event of its own with the UID of the series.
  const dateOf = (chunk: string, key: 'RECURRENCE-ID' | 'DTSTART'): string => `${property(chunk, 'UID').value} ${property(chunk, key).value}`
  const single = (chunk: string): boolean => property(chunk, 'RECURRENCE-ID').value !== ''
  const moved = new Set(all.filter(single).map(chunk => property(chunk, 'UID').value))
  const movedDates = new Set(all.filter(single).map(chunk => dateOf(chunk, 'RECURRENCE-ID')))
  // A series whose first date was moved starts with that moved event instead.
  const chunks = all.filter(chunk => single(chunk) || !movedDates.has(dateOf(chunk, 'DTSTART')))
  const firstDates = new Set(all.filter(chunk => !chunks.includes(chunk)).map(chunk => dateOf(chunk, 'DTSTART')))
  return chunks.map((chunk) => {
    const start = readPoint(property(chunk, 'DTSTART'))
    const endEntry = property(chunk, 'DTEND')
    const end = readPoint(endEntry)
    const a = start === null ? null : place(start, today)
    const b = end !== null
      ? place(end, today)
      : start === null || endEntry.value !== '' ? null : afterDuration(start, property(chunk, 'DURATION').value, today)
    const unknownZone = start?.unknownZone ?? end?.unknownZone
    const summary = property(chunk, 'SUMMARY').value
    const rule = readRepeat(chunk)
    const changed = single(chunk) ? firstDates.has(dateOf(chunk, 'RECURRENCE-ID')) : rule !== undefined && moved.has(property(chunk, 'UID').value)
    const repeat = changed ? 'other' : rule
    const error: IcsErrorCode | undefined = summary === ''
      ? 'missing-title'
      : a === null
        ? 'invalid-start'
        : b === null
          ? 'invalid-end'
          : a.day !== b.day
            ? 'multi-day'
            : b.h <= a.h
              ? 'end-before-start'
              : a.h < 8 || b.h > 20.5
                ? 'outside-hours'
                : undefined
    return {
      summary, day: a?.day ?? 0, from: a?.h ?? 0, to: b?.h ?? 0,
      ...(error === undefined ? {} : { error }), ...(unknownZone === undefined ? {} : { unknownZone }),
      ...(repeat === undefined ? {} : repeat === 'other' ? { firstOnly: true, ...(rule === 'other' ? {} : { dateChanged: true }) } : { repeat }),
    }
  })
}

/**
 * Dialog exporting blocks as `.ics` or importing pasted / uploaded `.ics` events.
 * @param props.onClose - closes the dialog.
 * @returns the modal dialog element.
 */
export function IcsDialog({ onClose }: { readonly onClose: () => void }) {
  const t = useT()
  const d = useDo()
  const work = useWork()
  const push = kit.useLabToast()
  const fileRef = useRef<HTMLInputElement>(null)
  const blocks = work.blocks.filter(b => b.state !== 'canceled')
  const [mode, setMode] = useState<'export' | 'import'>('export')
  const [src, setSrc] = useState('')
  const [actionErr, setActionErr] = useState('')
  const [importing, setImporting] = useState(false)
  const text = useMemo(() => toIcs(blocks, work.today), [blocks, work.today])
  const ev = useMemo(() => (src.trim() === '' ? [] : parseIcs(src, work.today)), [src, work.today])
  const ok = ev.filter(e => e.error === undefined)

  const download = (): void => {
    if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
      setActionErr(t('cal.exportFailed'))
      return
    }
    try {
      const url = URL.createObjectURL(new Blob([text], { type: 'text/calendar' }))
      const a = document.createElement('a')
      a.href = url
      a.download = 'orsus.ics'
      a.click()
      if (typeof URL.revokeObjectURL === 'function') {
        window.setTimeout(() => { URL.revokeObjectURL(url) }, 1_000)
      }
    } catch (_downloadErr) {
      setActionErr(t('cal.exportFailed'))
      return
    }
    setActionErr('')
    push({ v: 'success', title: t('cal.calendarExported') })
    onClose()
  }

  const importAll = (): void => {
    if (importing || ok.length === 0) return
    setImporting(true)
    setActionErr('')
    void Promise.all(
      ok.map(e => d.act(() => ({ action: 'createBlock', input: {
        title: e.summary, day: e.day, from: e.from, to: e.to, kind: 'focus', ...(e.repeat === undefined ? {} : { repeat: e.repeat }),
      } }))),
    ).then((results) => {
      const succeeded = results.filter(r => r.ok).length
      const failedCount = results.length - succeeded
      if (succeeded === 0) {
        const firstFail = results.find((r): r is Exclude<typeof r, { ok: true }> => !r.ok)
        if (firstFail !== undefined) setActionErr(storeResultError(firstFail, t))
        return
      }
      if (failedCount === 0) {
        push({ v: 'success', title: t('cal.importedEvents', { length: succeeded }) })
      } else {
        push({ v: 'warning', title: t('cal.importedEventsPartial', { ok: succeeded, failed: failedCount }) })
      }
      onClose()
    }).finally(() => { setImporting(false) })
  }

  return (
    <Dialog
      title={t('cal.calendarImportAndExport')}
      description={t('cal.icsFilesExchangeWithOther')}
      size="md"
      closeLabel={t('cal.close')}
      onClose={onClose}
      footer={mode === 'export' ? (
        <>
          <Button
            variant="ghost"
            icon={<Copy size={16} />}
            onClick={() => {
              void navigator.clipboard.writeText(text).then(
                () => { setActionErr(''); push({ v: 'success', title: t('cal.copied') }) },
                () => { setActionErr(t('cal.copyFailed')) },
              )
            }}
          >
            {t('cal.copy')}
          </Button>
          <span className={css['grow']} />
          <Button variant="ghost" onClick={onClose}>{t('cal.close')}</Button>
          <Button variant="primary" icon={<Download size={16} />} onClick={download}>{t('cal.downloadIcs')}</Button>
        </>
      ) : (
        <div className={css['pj-ics-foot']}>
          <input
            ref={fileRef}
            type="file"
            accept=".ics,text/calendar"
            hidden
            onChange={(event) => {
              const file = event.target.files?.[0]
              if (file !== undefined) {
                setActionErr('')
                void file.text().then(setSrc, () => { setActionErr(t('cal.icsReadFailed')) })
              }
            }}
          />
          <Button variant="ghost" icon={<Upload size={16} />} onClick={() => { fileRef.current?.click() }}>
            {t('cal.uploadIcs')}
          </Button>
          <span className={cx(css['grow'], css['t-caption'], css['c3'], css['tnum'])}>
            {ev.length > 0 ? t('cal.readyWithProblems', { length: ok.length, p2: ev.length - ok.length }) : ''}
          </span>
          <Button variant="ghost" onClick={onClose}>{t('cal.cancel')}</Button>
          <Button variant="primary" disabled={ok.length === 0 || importing} onClick={importAll}>{t('cal.import', { length: ok.length })}</Button>
        </div>
      )}
    >
      <SettingRow
        label={t('cal.direction')}
        control={<Segmented aria-label={t('cal.direction')} value={mode} onChange={(nextMode) => { setMode(nextMode); setActionErr('') }} items={[{ id: 'export', label: t('cal.export') }, { id: 'import', label: t('cal.import2') }]} />}
      />
      {actionErr !== '' && (
        <ErrorBar onDismiss={() => { setActionErr('') }}>{actionErr}</ErrorBar>
      )}
      {mode === 'export' ? (
        <pre className={cx(css['pj-pre'], css['mono'])} aria-label={t('cal.preview')}>
          {text.split('\r\n').slice(0, 12).join('\n')}{'\n…'}
        </pre>
      ) : (
        <>
          <QuietArea value={src} onChange={setSrc} rows={7} maxRows={12} label={t('cal.icsFile')} placeholder={ICS_SAMPLE} />
          {ev.some(e => e.error !== undefined) && (
            <ul className={cx(css['pj-errlist'], css['t-caption'])}>
              {ev.map((e, i) => {
                if (e.error === undefined) return null
                const values = { p1: i + 1, p2: e.summary }
                const message = e.error === 'missing-title'
                  ? t('cal.icsErr.missingTitle', { p1: i + 1 })
                  : e.error === 'invalid-start'
                    ? t('cal.icsErr.invalidStart', values)
                    : e.error === 'invalid-end'
                      ? t('cal.icsErr.invalidEnd', values)
                      : e.error === 'multi-day'
                        ? t('cal.icsErr.multiDay', values)
                        : e.error === 'end-before-start'
                          ? t('cal.icsErr.endBeforeStart', values)
                          : t('cal.icsErr.outsideHours', values)
                return <li key={i}>{message}</li>
              })}
            </ul>
          )}
          {ev.some(e => e.unknownZone !== undefined) && (
            <ul className={cx(css['pj-errlist'], css['t-caption'])}>
              {ev.map((e, i) => (e.unknownZone === undefined ? null : <li key={i}>{t('cal.unknownTimeZone', { p1: i + 1, p2: e.summary, p3: e.unknownZone })}</li>))}
            </ul>
          )}
          {ok.some(e => e.firstOnly) && (
            <ul className={cx(css['pj-errlist'], css['t-caption'])}>
              {ev.map((e, i) => (e.firstOnly === undefined || e.error !== undefined
                ? null
                : <li key={i}>{t(e.dateChanged ? 'cal.repeatDateChanged' : 'cal.repeatNotKept', { p1: i + 1, p2: e.summary })}</li>))}
            </ul>
          )}
          {src.trim() !== '' && ev.length === 0 && (
            <ErrorBar>{t('cal.noVeventFound')}</ErrorBar>
          )}
        </>
      )}
    </Dialog>
  )
}
