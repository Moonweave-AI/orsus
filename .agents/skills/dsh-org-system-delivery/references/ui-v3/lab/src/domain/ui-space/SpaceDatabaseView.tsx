/** SpaceDatabaseView: renderers for the saved view kinds (table, board, calendar, timeline, gallery) and the row form used by form views. */
import { useState, type DragEvent } from 'react'
import { BoardCard, BoardColumn, Button, Checkbox, EmptyState, Field, IconChevronLeft, IconChevronRight, Select, TextInput, cx, type Column, DataTable } from '../../ds/index.ts'
import { loc as locText, useFormat, useLang, useT } from '../../i18n/index.ts'
import { usePeople } from '../../store/index.ts'
import { dbText, type Database, type DbProp, type DbRow, type DbValue, type DbView, type SelectOpt } from '../../store/domains/space.ts'
import css from './database.module.css'

export const titleProp = (db: Database): DbProp | undefined => db.props.find((p) => p.title) ?? db.props[0]
export const rowTitle = (db: Database, r: DbRow, lang: 'en' | 'zh'): string => { const p = titleProp(db); return p ? locText(r.values[p.id] as string, lang) : '' }

/** One cell, read-only. */
export function CellValue({ prop, value }: { prop: DbProp; value: DbValue | undefined }) {
  const t = useT()
  const lang = useLang()
  const fmt = useFormat()
  const people = usePeople()
  if (value == null || value === '' || (Array.isArray(value) && value.length === 0)) return <span className={css.empty}>—</span>
  const opt = (id: string): SelectOpt | undefined => prop.options?.find((o) => o.id === id)
  switch (prop.kind) {
    case 'select': { const o = opt(String(value)); return <span className={css.opt} data-tone={o?.tone ?? 'neutral'}>{o ? locText(o.label, lang) : String(value)}</span> }
    case 'multiselect': return <span className={css.opts}>{(value as string[]).map((v) => { const o = opt(v); return <span key={v} className={css.opt} data-tone={o?.tone ?? 'neutral'}>{o ? locText(o.label, lang) : v}</span> })}</span>
    case 'date': return <span className={css.num}>{fmt.date(String(value), 'monthDay')}</span>
    case 'number': return <span className={css.num}>{fmt.num(Number(value))}</span>
    case 'checkbox': return <span aria-label={value ? t('space.db.yes') : t('space.db.no')}>{value ? '✓' : '—'}</span>
    case 'person': { const p = people.find((x) => x.id === value); return <span>{p ? locText(p.name, lang) : String(value)}</span> }
    case 'url': return <a href={String(value)} target="_blank" rel="noreferrer" onClick={(e) => { e.stopPropagation() }}>{String(value).replace(/^https?:\/\//, '')}</a>
    default: return <span>{locText(value as string, lang)}</span>
  }
}

/** Editor for one property value. */
export function CellEditor({ prop, value, onChange }: { prop: DbProp; value: DbValue | undefined; onChange: (v: DbValue) => void }) {
  const t = useT()
  const lang = useLang()
  const people = usePeople()
  const opts = (prop.options ?? []).map((o) => ({ value: o.id, label: locText(o.label, lang) }))
  switch (prop.kind) {
    case 'select': return <Select value={String(value ?? '')} onChange={onChange} options={[{ value: '', label: t('space.db.none') }, ...opts]} />
    case 'multiselect': return (
      <div className={css.multi} role="group">{opts.map((o) => { const on = Array.isArray(value) && value.includes(o.value); return <button key={o.value} type="button" aria-pressed={on} className={css.multiBtn} onClick={() => { const cur = Array.isArray(value) ? value : []; onChange(on ? cur.filter((x) => x !== o.value) : [...cur, o.value]) }}>{o.label}</button> })}</div>)
    case 'checkbox': return <Checkbox checked={value === true} onChange={onChange} label={locText(prop.name, lang)} hideLabel />
    case 'person': return <Select value={String(value ?? '')} onChange={onChange} options={[{ value: '', label: t('common.unassigned') }, ...people.map((p) => ({ value: p.id, label: locText(p.name, lang) }))]} />
    case 'number': return <TextInput type="number" inputMode="decimal" value={value == null ? '' : String(value)} onChange={(e) => { onChange(e.target.value === '' ? null : Number(e.target.value)) }} />
    case 'date': return <TextInput type="date" value={String(value ?? '')} onChange={(e) => { onChange(e.target.value || null) }} />
    case 'url': return <TextInput type="url" inputMode="url" value={String(value ?? '')} placeholder="https://" onChange={(e) => { onChange(e.target.value || null) }} />
    default: return <TextInput value={value == null ? '' : dbText(value)} onChange={(e) => { onChange(e.target.value) }} />
  }
}

/** Row form (form view and the New row sheet). */
export function RowForm({ db, props, values, onChange, errors }: { db: Database; props: DbProp[]; values: Record<string, DbValue>; onChange: (id: string, v: DbValue) => void; errors?: Record<string, string> }) {
  const lang = useLang()
  return (
    <div className={css.form}>
      {props.map((p) => (
        <Field key={p.id} label={locText(p.name, lang)} error={errors?.[p.id]} required={p.id === titleProp(db)?.id}>
          <CellEditor prop={p} value={values[p.id]} onChange={(v) => { onChange(p.id, v) }} />
        </Field>))}
    </div>
  )
}

interface ViewProps { db: Database; view: DbView; rows: DbRow[]; onOpen: (r: DbRow) => void; onPatch: (r: DbRow, values: Record<string, DbValue>) => void }

export function TableView({ db, rows, onOpen, onPatch }: ViewProps) {
  const t = useT()
  const lang = useLang()
  const cols: Column<DbRow>[] = db.props.map((p) => ({
    key: p.id, header: locText(p.name, lang), numeric: p.kind === 'number', width: p.title ? 168 : p.kind === 'checkbox' ? 64 : 120, ...(p.title ? { strong: true } : {}),
    render: (r: DbRow) => p.kind === 'checkbox'
      ? <Checkbox checked={r.values[p.id] === true} label={locText(p.name, lang)} hideLabel onChange={(v) => { onPatch(r, { [p.id]: v }) }} />
      : p.title ? <span>{rowTitle(db, r, lang)}</span> : <CellValue prop={p} value={r.values[p.id]} />,
  }))
  return <div className={css.tableMin}><DataTable columns={cols} rows={rows} onRowClick={onOpen} empty={<EmptyState compact title={t('space.db.noRows')} body={t('space.db.noRowsBody')} />} /></div>
}

export function BoardView({ db, view, rows, onOpen, onPatch }: ViewProps) {
  const t = useT()
  const lang = useLang()
  const prop = db.props.find((p) => p.id === view.groupBy)
  const [over, setOver] = useState<string | null>(null)
  const [drag, setDrag] = useState<string | null>(null)
  if (!prop?.options) return <EmptyState compact title={t('space.db.needSelect')} body={t('space.db.needSelectBody')} />
  const cols: { id: string; label: string }[] = [...prop.options.map((o) => ({ id: o.id, label: locText(o.label, lang) })), { id: '', label: t('space.db.noValue') }]
  const drop = (e: DragEvent, id: string): void => { e.preventDefault(); setOver(null); setDrag(null); const rid = e.dataTransfer.getData('text/plain'); const r = rows.find((x) => x.id === rid); if (r && (r.values[prop.id] ?? '') !== id) onPatch(r, { [prop.id]: id || null }) }
  const nonTitle = db.props.filter((p) => !p.title && p.id !== prop.id).slice(0, 2)
  return (
    <div className={css.board}>
      {cols.map((c) => {
        const items = rows.filter((r) => (r.values[prop.id] ?? '') === c.id)
        if (c.id === '' && items.length === 0) return null
        return (
          <BoardColumn key={c.id || 'none'} title={c.label} count={items.length} className={cx(over === c.id && css.over)}
            onDragOver={(e: DragEvent) => { e.preventDefault(); setOver(c.id) }} onDragLeave={() => { setOver(null) }} onDrop={(e: DragEvent) => { drop(e, c.id) }}>
            {items.map((r) => (
              <BoardCard key={r.id} title={rowTitle(db, r, lang)} dragging={drag === r.id} draggable onClick={() => { onOpen(r) }}
                onDragStart={(e: DragEvent) => { e.dataTransfer.setData('text/plain', r.id); setDrag(r.id) }} onDragEnd={() => { setDrag(null) }}
                onKeyDown={(e) => { if (e.altKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) { const i = cols.findIndex((x) => x.id === c.id); const to = cols[i + (e.key === 'ArrowRight' ? 1 : -1)]; if (to) { e.preventDefault(); onPatch(r, { [prop.id]: to.id || null }) } } }}
                meta={<span className={css.cardMeta}>{nonTitle.map((p) => r.values[p.id] != null && r.values[p.id] !== '' ? <CellValue key={p.id} prop={p} value={r.values[p.id]} /> : null)}</span>} />))}
          </BoardColumn>)
      })}
    </div>
  )
}

export function CalendarView({ db, view, rows, onOpen }: ViewProps) {
  const t = useT()
  const fmt = useFormat()
  const lang = useLang()
  const [month, setMonth] = useState(() => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), 1) })
  const prop = db.props.find((p) => p.id === view.dateProp)
  if (!prop) return <EmptyState compact title={t('space.db.needDate')} body={t('space.db.needDateBody')} />
  const first = new Date(month); const lead = (first.getDay() + 6) % 7
  const days = Array.from({ length: 42 }, (_, i) => new Date(month.getFullYear(), month.getMonth(), 1 - lead + i))
  const iso = (d: Date): string => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  const today = iso(new Date())
  const wk = days.slice(0, 7).map((d) => new Intl.DateTimeFormat(lang === 'zh' ? 'zh-CN' : 'en', { weekday: 'short' }).format(d))
  const undated = rows.filter((r) => !r.values[prop.id]).length
  return (
    <div className={css.cal}>
      <div className={css.calHead}>
        <Button iconOnly size="sm" variant="ghost" aria-label={t('space.db.prevMonth')} icon={<IconChevronLeft size={14} />} onClick={() => { setMonth(new Date(month.getFullYear(), month.getMonth() - 1, 1)) }} />
        <strong>{fmt.date(month, 'month')}</strong>
        <Button iconOnly size="sm" variant="ghost" aria-label={t('space.db.nextMonth')} icon={<IconChevronRight size={14} />} onClick={() => { setMonth(new Date(month.getFullYear(), month.getMonth() + 1, 1)) }} />
        {undated > 0 && <span className={css.muted}>{t('space.db.undated', { n: undated })}</span>}
      </div>
      <div className={css.calGrid} role="grid">
        {wk.map((w) => <div key={w} className={css.calDow} role="columnheader">{w}</div>)}
        {days.map((d) => {
          const key = iso(d); const items = rows.filter((r) => r.values[prop.id] === key)
          return (
            <div key={key} className={css.calDay} role="gridcell" data-out={d.getMonth() !== month.getMonth() ? '' : undefined} data-today={key === today ? '' : undefined}>
              <span className={css.calNum}>{d.getDate()}</span>
              {items.slice(0, 3).map((r) => <button key={r.id} type="button" className={css.calItem} onClick={() => { onOpen(r) }}>{rowTitle(db, r, lang)}</button>)}
              {items.length > 3 && <span className={css.muted}>{t('space.db.more', { n: items.length - 3 })}</span>}
            </div>)
        })}
      </div>
    </div>
  )
}

export function TimelineView({ db, view, rows, onOpen }: ViewProps) {
  const t = useT()
  const lang = useLang()
  const fmt = useFormat()
  const prop = db.props.find((p) => p.id === view.dateProp)
  if (!prop) return <EmptyState compact title={t('space.db.needDate')} body={t('space.db.needDateBody')} />
  const dated = rows.filter((r) => r.values[prop.id]).map((r) => ({ r, end: new Date(String(r.values[prop.id]) + 'T00:00:00').getTime(), start: Math.min(r.createdAt, new Date(String(r.values[prop.id]) + 'T00:00:00').getTime() - 3 * 864e5) })).sort((a, b) => a.end - b.end)
  if (dated.length === 0) return <EmptyState compact title={t('space.db.noDated')} body={t('space.db.needDateBody')} />
  const lo = Math.min(...dated.map((d) => d.start)); const hi = Math.max(...dated.map((d) => d.end)); const span = Math.max(hi - lo, 864e5)
  const now = Date.now()
  return (
    <div className={css.timeline} role="list">
      <div className={css.tlAxis}><span>{fmt.date(lo, 'monthDay')}</span><span>{fmt.date(hi, 'monthDay')}</span></div>
      {dated.map(({ r, start, end }) => (
        <div key={r.id} className={css.tlRow} role="listitem">
          <button type="button" className={css.tlLabel} onClick={() => { onOpen(r) }}>{rowTitle(db, r, lang)}</button>
          <div className={css.tlTrack}>
            {now >= lo && now <= hi && <i className={css.tlNow} style={{ left: `${((now - lo) / span) * 100}%` }} />}
            <span className={css.tlBar} data-late={end < now ? '' : undefined} style={{ left: `${((start - lo) / span) * 100}%`, width: `${Math.max(((end - start) / span) * 100, 2)}%` }} title={fmt.date(end, 'short')} />
          </div>
          <span className={css.tlDate}>{fmt.date(end, 'monthDay')}</span>
        </div>))}
    </div>
  )
}

export function GalleryView({ db, rows, onOpen }: ViewProps) {
  const t = useT()
  const lang = useLang()
  if (rows.length === 0) return <EmptyState compact title={t('space.db.noRows')} body={t('space.db.noRowsBody')} />
  const extra = db.props.filter((p) => !p.title).slice(0, 3)
  return (
    <div className={css.gallery}>
      {rows.map((r) => (
        <button key={r.id} type="button" className={css.gCard} onClick={() => { onOpen(r) }}>
          <strong>{rowTitle(db, r, lang)}</strong>
          {extra.map((p) => <span key={p.id} className={css.gLine}><span className={css.muted}>{locText(p.name, lang)}</span><CellValue prop={p} value={r.values[p.id]} /></span>)}
        </button>))}
    </div>
  )
}
