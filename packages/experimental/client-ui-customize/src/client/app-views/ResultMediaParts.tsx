/**
 * Grid and timeline renderers for `files`, `agenda`, and `figures` result views.
 * @module @moonweaveai/orsus-experimental-client-ui-customize/app-views/ResultMediaParts
 */

import type { ReactNode } from 'react'
import { File, FileCode, FileText, Folder, Image, Table2 } from 'lucide-react'
import { Spark, StatCard, Tag, fileSizeText } from '@moonweaveai/orsus-client-ui-primitives'
import type { ResultView } from '@moonweaveai/orsus-experimental-integrations'
import { formatShortTime, readField, readNumber, readSeries, readText, safeResultUrl, type JsonObject } from './fields.ts'
import type { AppViewsT } from './locales.ts'
import { mapTagTone, resolveRowState, SafeExternalLink } from './ResultParts.tsx'
import css from './app-views.module.css'

type FileTileKind = 'folder' | 'doc' | 'image' | 'sheet' | 'code' | 'other'

function classifyTile(name: string, row: JsonObject): FileTileKind {
  const rowType = (readText(row, 'type') ?? readText(row, 'kind') ?? '').toLowerCase()
  if (name.endsWith('/') || rowType === 'folder' || rowType === 'dir' || rowType === 'directory' || rowType === 'collection') {
    return 'folder'
  }
  const dot = name.lastIndexOf('.')
  const ext = dot >= 0 ? name.slice(dot + 1).toLowerCase() : ''
  if (['md', 'txt', 'pdf', 'doc', 'docx', 'rtf', 'odt', 'epub'].includes(ext)) return 'doc'
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'avif', 'fig'].includes(ext)) return 'image'
  if (['xlsx', 'xls', 'csv', 'tsv', 'ods', 'parquet', 'sql'].includes(ext)) return 'sheet'
  if (['ts', 'tsx', 'js', 'jsx', 'py', 'rs', 'go', 'json', 'yml', 'yaml', 'toml', 'sh', 'zip', 'tar', 'gz'].includes(ext)) {
    return 'code'
  }
  return 'other'
}

function tileGlyph(kind: FileTileKind): ReactNode {
  switch (kind) {
    case 'folder': return <Folder size={20} aria-hidden="true" />
    case 'doc': return <FileText size={20} aria-hidden="true" />
    case 'image': return <Image size={20} aria-hidden="true" />
    case 'sheet': return <Table2 size={20} aria-hidden="true" />
    case 'code': return <FileCode size={20} aria-hidden="true" />
    case 'other': return <File size={20} aria-hidden="true" />
  }
}

/**
 * Render the `files` form: kind-coloured icon tiles with file name, folder, formatted size, and date.
 * @param props - `files` view spec, rows, translator, and link settings.
 * @returns responsive file tile grid.
 */
export function FilesView({ view, rows, t, baseUrl, onOpen }: {
  readonly view: Extract<ResultView, { readonly kind: 'files' }>
  readonly rows: readonly JsonObject[]
  readonly t: AppViewsT
  readonly baseUrl?: string | undefined
  readonly onOpen?: ((url: string) => void) | undefined
}): ReactNode {
  return (
    <div className={css.filesGrid}>
      {rows.map((row, index) => {
        const name = readText(row, view.name) ?? ''
        const kind = classifyTile(name, row)
        const folder = readText(row, view.folder)
        const rawBytes = readNumber(row, view.size)
        const sizeLabel = rawBytes !== undefined && rawBytes >= 0 ? fileSizeText(rawBytes) : readText(row, view.size)
        const when = view.at === undefined ? undefined : formatShortTime(readField(row, view.at), t)
        const meta = [folder, sizeLabel, when].filter((item): item is string => item !== undefined)
        const href = view.url === undefined ? undefined : safeResultUrl(readField(row, view.url), baseUrl)
        return (
          <div key={index} className={css.fileCard}>
            <div className={css.fileTile} data-kind={kind}>{tileGlyph(kind)}</div>
            {name !== '' && (
              <div className={css.fileName} title={name}>
                {href === undefined ? name : <SafeExternalLink href={href} onOpen={onOpen}>{name}</SafeExternalLink>}
              </div>
            )}
            {meta.length > 0 && <div className={css.fileMeta} title={meta.join(' · ')}>{meta.join(' · ')}</div>}
          </div>
        )
      })}
    </div>
  )
}

const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/

function formatAgendaSlot(startRaw: string | undefined, endRaw: string | undefined, zh: boolean, t: AppViewsT): {
  readonly day: string
  readonly time: string
} {
  if (startRaw === undefined) return { day: '', time: '' }
  if (DATE_ONLY_RE.test(startRaw)) return { day: startRaw, time: t('view.allDay') }
  const startMs = Date.parse(startRaw)
  if (Number.isNaN(startMs)) return { day: startRaw, time: endRaw ?? '' }
  const locale = zh ? 'zh-CN' : 'en-US'
  const day = new Intl.DateTimeFormat(locale, { weekday: 'short', month: 'short', day: 'numeric' }).format(new Date(startMs))
  const timeFmt = new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit', hour12: false })
  const startClock = timeFmt.format(new Date(startMs))
  if (endRaw === undefined || DATE_ONLY_RE.test(endRaw)) return { day, time: startClock }
  const endMs = Date.parse(endRaw)
  return { day, time: Number.isNaN(endMs) ? `${startClock} – ${endRaw}` : `${startClock} – ${timeFmt.format(new Date(endMs))}` }
}

/**
 * Render the `agenda` form: appointments grouped by day with time ranges, titles, and locations.
 * @param props - `agenda` view spec, rows, locale helpers, and link settings.
 * @returns day-grouped agenda list.
 */
export function AgendaView({ view, rows, t, zh, baseUrl, onOpen }: {
  readonly view: Extract<ResultView, { readonly kind: 'agenda' }>
  readonly rows: readonly JsonObject[]
  readonly t: AppViewsT
  readonly zh: boolean
  readonly baseUrl?: string | undefined
  readonly onOpen?: ((url: string) => void) | undefined
}): ReactNode {
  const days = new Map<string, { readonly row: JsonObject; readonly time: string; readonly index: number }[]>()
  rows.forEach((row, index) => {
    const { day, time } = formatAgendaSlot(readText(row, view.start), readText(row, view.end), zh, t)
    const bucket = days.get(day)
    const item = { row, time, index }
    if (bucket === undefined) days.set(day, [item])
    else bucket.push(item)
  })
  return (
    <div>
      {[...days].map(([day, entries], dayIdx) => (
        <div key={day === '' ? `day-${String(dayIdx)}` : day} className={css.agendaDay}>
          {day !== '' && <h3 className={css.groupHead}>{day}</h3>}
          {entries.map(({ row, time, index }) => {
            const title = readText(row, view.title) ?? ''
            const place = readText(row, view.place)
            const state = resolveRowState(row, view.state, zh)
            const href = view.url === undefined ? undefined : safeResultUrl(readField(row, view.url), baseUrl)
            return (
              <div key={index} className={css.agendaRow}>
                <span className={css.agendaTime}>{time}</span>
                <span className={css.agendaBar} aria-hidden="true" />
                <div className={css.itemMain}>
                  {title !== '' && (
                    <div className={css.itemTitle}>
                      {href === undefined ? title : <SafeExternalLink href={href} onOpen={onOpen}>{title}</SafeExternalLink>}
                    </div>
                  )}
                  {place !== undefined && <div className={css.itemDetails}>{place}</div>}
                </div>
                {state.kind === 'tag' && <Tag tone={mapTagTone(state.tone)}>{state.label}</Tag>}
              </div>
            )
          })}
        </div>
      ))}
    </div>
  )
}

/**
 * Render the `figures` form using the shared {@link StatCard} and {@link Spark} primitives.
 * @param props - `figures` view spec, rows, and active language flag.
 * @returns responsive grid of figure cards.
 */
export function FiguresView({ view, rows, zh }: {
  readonly view: Extract<ResultView, { readonly kind: 'figures' }>
  readonly rows: readonly JsonObject[]
  readonly zh: boolean
}): ReactNode {
  return (
    <div className={css.figuresGrid}>
      {rows.map((row, index) => {
        const name = readText(row, view.name) ?? ''
        const value = readText(row, view.value) ?? ''
        const unit = readText(row, view.unit)
        const series = readSeries(row, view.series)
        const state = resolveRowState(row, view.state, zh)
        const stateLabel = state.kind === 'none' || state.label === '' ? undefined : state.label
        return (
          <StatCard
            key={index}
            label={name}
            parts={value === '' ? [] : [{ value, ...(unit === undefined ? {} : { unit }) }]}
            note={stateLabel}
          >
            {series !== undefined
              ? (
                <Spark
                  form="line"
                  label={name}
                  points={series.map(pt => ({ value: pt, text: `${name}: ${String(pt)}${unit === undefined ? '' : ` ${unit}`}` }))}
                />
              )
              : undefined}
          </StatCard>
        )
      })}
    </div>
  )
}
