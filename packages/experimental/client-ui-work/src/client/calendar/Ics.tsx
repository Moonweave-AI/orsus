/* oxlint-disable @stylistic/max-len -- ported from the design lab with its one-line handlers so the port stays diffable against the lab */
/** Calendar import and export dialog: iCalendar text for the visible blocks, and a paste importer with per-event problems. */

import { useMemo, useState } from 'react'
import { Copy, Download, TriangleAlert } from 'lucide-react'
import { Dialog, QuietArea, kit, Button } from '@moonweaveai/orsus-client-ui-primitives'
import { useDo, useT, useWork, type Block } from '../projects/model.tsx'
import css from '../projects/projects.module.css'

const { Segmented, SettingRow, cx } = kit
const DAY_MS = 86_400_000
/** Example event shown as the paste placeholder. */
const ICS_SAMPLE = 'BEGIN:VEVENT\nDTSTART:20261203T100000\nDTEND:20261203T110000\nSUMMARY:Planning\nEND:VEVENT'
const pad = (n: number): string => String(n).padStart(2, '0')

/**
 * ISO date of an epoch day.
 * @param day - UTC epoch day.
 * @returns `YYYYMMDD`.
 */
const compact = (day: number): string => new Date(day * DAY_MS).toISOString().slice(0, 10).replace(/-/g, '')
const stamp = (day: number, hour: number): string => `${compact(day)}T${pad(Math.floor(hour))}${pad(Math.round((hour % 1) * 60))}00`

/**
 * iCalendar text for time blocks; agent runs carry a CATEGORIES line.
 * @param blocks - blocks with `day` as an offset from today.
 * @param today - epoch day of today.
 * @returns the text, CRLF separated.
 */
export const toIcs = (blocks: readonly Block[], today: number): string => ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Orsus//Calendar//EN', ...blocks.flatMap(b => ['BEGIN:VEVENT', `UID:${b.id}@orsus`, `DTSTART:${stamp(today + b.day, b.from)}`, `DTEND:${stamp(today + b.day, b.to)}`, `SUMMARY:${b.title[0]}`, `CATEGORIES:${b.kind}`, ...(b.repeat === undefined ? [] : [`RRULE:FREQ=${b.repeat === 'weekly' ? 'WEEKLY' : 'DAILY;BYDAY=MO,TU,WE,TH,FR'}`]), 'END:VEVENT']), 'END:VCALENDAR'].join('\r\n')

/** One parsed event; `error` names why it cannot be placed on the grid. */
export interface IcsEvent { summary: string; day: number; from: number; to: number; error?: string }

/**
 * Parse pasted iCalendar text.
 * @param src - text with VEVENT sections.
 * @param today - epoch day of today.
 * @returns one entry per event with `day` as an offset from today.
 */
export function parseIcs(src: string, today: number): IcsEvent[] {
  return src.split('BEGIN:VEVENT').slice(1).map((chunk) => {
    const field = (key: string): string => new RegExp(`^${key}[^:\\n]*:(.*)$`, 'm').exec(chunk)?.[1]?.trim() ?? ''
    const point = (value: string): { day: number; h: number } | null => {
      const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})/.exec(value)
      return m === null ? null : { day: Math.round(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / DAY_MS) - today, h: Number(m[4]) + Number(m[5]) / 60 }
    }
    const a = point(field('DTSTART')); const b = point(field('DTEND')); const summary = field('SUMMARY')
    const error = summary === '' ? 'no SUMMARY' : a === null ? 'bad DTSTART' : b === null ? 'bad DTEND' : a.day !== b.day ? 'spans several days' : b.h <= a.h ? 'ends before it starts' : a.h < 8 || b.h > 20.5 ? 'outside 08:00-20:30' : undefined
    return { summary, day: a?.day ?? 0, from: a?.h ?? 0, to: b?.h ?? 0, ...(error === undefined ? {} : { error }) }
  })
}

/**
 * Export the visible blocks as .ics, or import events from pasted .ics text; rows that cannot be placed are listed with the reason.
 * @param props.onClose - closes the dialog.
 * @returns the dialog.
 */
export function IcsDialog({ onClose }: { onClose: () => void }) {
  const t = useT(); const d = useDo(); const work = useWork(); const push = kit.useLabToast()
  const blocks = work.blocks.filter(b => b.state !== 'canceled')
  const [mode, setMode] = useState<'export' | 'import'>('export')
  const [src, setSrc] = useState('')
  const text = useMemo(() => toIcs(blocks, work.today), [blocks, work.today])
  const ev = useMemo(() => (src.trim() === '' ? [] : parseIcs(src, work.today)), [src, work.today])
  const ok = ev.filter(e => e.error === undefined)
  const download = (): void => {
    try { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type: 'text/calendar' })); a.download = 'orsus.ics'; a.click() } catch (error) { void error } // a blocked download still reports below
    push({ v: 'success', title: t('cal.calendarExported') })
    onClose()
  }
  const importAll = (): void => {
    ok.forEach((e) => { void d.act(() => ({ action: 'createBlock', input: { title: e.summary, day: e.day, from: e.from, to: e.to, kind: 'focus' } })) })
    push({ v: 'success', title: t('cal.importedEvents', { length: ok.length }) })
    onClose()
  }
  return (
    <Dialog title={t('cal.calendarImportAndExport')} description={t('cal.icsFilesExchangeWithOther')} size="md" closeLabel={t('cal.close')} onClose={onClose}
      footer={mode === 'export' ? (
        <>
          <Button variant="ghost" icon={<Copy size={16} />} onClick={() => { void navigator.clipboard.writeText(text).catch(() => undefined); push({ v: 'success', title: t('cal.copied') }) }}>{t('cal.copy')}</Button>
          <span className={css['grow']} /><Button variant="ghost" onClick={onClose}>{t('cal.close')}</Button><Button variant="primary" icon={<Download size={16} />} onClick={download}>{t('cal.downloadIcs')}</Button>
        </>
      ) : (
        <>
          <span className={cx(css['grow'], css['t-caption'], css['c3'], css['tnum'])}>{ev.length > 0 ? t('cal.readyWithProblems', { length: ok.length, p2: ev.length - ok.length }) : ''}</span>
          <Button variant="ghost" onClick={onClose}>{t('cal.cancel')}</Button><Button variant="primary" disabled={ok.length === 0} onClick={importAll}>{t('cal.import', { length: ok.length })}</Button>
        </>
      )}>
      <SettingRow label={t('cal.direction')} control={<Segmented variant="light" aria-label={t('cal.direction')} value={mode} onChange={setMode} items={[{ id: 'export', label: t('cal.export') }, { id: 'import', label: t('cal.import2') }]} />} />
      {mode === 'export' ? <pre className={cx(css['pj-pre'], css['mono'])} aria-label={t('cal.preview')}>{text.split('\r\n').slice(0, 12).join('\n')}{'\n…'}</pre> : (
        <>
          <QuietArea value={src} onChange={setSrc} rows={7} maxRows={12} label={t('cal.icsFile')} placeholder={ICS_SAMPLE} />
          {ev.some(e => e.error !== undefined) && <ul className={cx(css['pj-errlist'], css['t-caption'])}>{ev.map((e, i) => (e.error === undefined ? null : <li key={i}>{`#${i + 1} ${e.summary}: ${e.error}`}</li>))}</ul>}
          {src.trim() !== '' && ev.length === 0 && <p className={cx(css['t-caption'], css['pj-perr'])} role="alert"><TriangleAlert size={12} />{t('cal.noVeventFound')}</p>}
        </>
      )}
    </Dialog>
  )
}
