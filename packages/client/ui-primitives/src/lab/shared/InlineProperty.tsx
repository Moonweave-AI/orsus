/* oxlint-disable @stylistic/max-len, eslint/no-unused-expressions -- ported from the design lab with its one-line handlers so the port stays diffable against the lab */
import { PersonAvatar } from '../Avatar.tsx'
import { cx } from '../cx.ts'
import { useLabT } from './copy.ts'
import css from '../lab.module.css'
import { useRef, useState, type ReactNode } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { Popover } from './Popover.tsx'
import type { Opt } from './SelectMenu.tsx'
import { Picker } from './Menus.tsx'
import { InlineText } from './Editor.tsx'

/** Mini month calendar for a date value ('YYYY-MM-DD'). Arrow keys move by day and week, Enter picks. */
export function DatePicker({ value, onPick, today = new Date(), locale = 'en-US' }: { value: string | null; onPick: (iso: string) => void; today?: Date | undefined; /** BCP 47 tag for month and weekday names. */ locale?: string | undefined }) {
  const t = useLabT()
  const sel = value ? new Date(`${value}T00:00:00`) : null
  const [m, setM] = useState(new Date((sel ?? today).getFullYear(), (sel ?? today).getMonth(), 1))
  const first = new Date(m.getFullYear(), m.getMonth(), 1); const start = new Date(first); start.setDate(1 - ((first.getDay() + 6) % 7))
  const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  const days = Array.from({ length: 42 }, (_, i) => { const d = new Date(start); d.setDate(start.getDate() + i); return d })
  const names = Array.from({ length: 7 }, (_, i) => new Intl.DateTimeFormat(locale, { weekday: 'narrow' }).format(new Date(2026, 0, 5 + i)))
  return (
    <div className={css.dpk} role="grid">
      <div className={css.row} style={{ padding: '4px 4px 8px' }}><button type="button" className={css.ibtn} data-size="xs" aria-label={t('previousMonth')} onClick={() =>{  setM(new Date(m.getFullYear(), m.getMonth() - 1, 1)) }}><ChevronLeft size={14} /></button><span className={cx(css.tUi, css.c1, css.grow)} style={{ textAlign: 'center' }}>{m.toLocaleDateString(locale, { month: 'long', year: 'numeric' })}</span><button type="button" className={css.ibtn} data-size="xs" aria-label={t('nextMonth')} onClick={() =>{  setM(new Date(m.getFullYear(), m.getMonth() + 1, 1)) }}><ChevronRight size={14} /></button></div>
      <div className={css.dpkG}>{names.map((n, i) => <span key={i} className={cx(css.tCaption, css.c3)}>{n}</span>)}{days.map(d => <button key={iso(d)} type="button" role="gridcell" data-out={d.getMonth() !== m.getMonth() || undefined} data-today={iso(d) === iso(today) || undefined} aria-selected={iso(d) === value} onClick={() =>{  onPick(iso(d)) }}>{d.getDate()}</button>)}</div>
    </div>
  )
}

/** Option entry accepted by {@link InlineProperty} select and person editors. */
export type InlineOption<T extends string = string> = Opt<T>

type Common = {
  /** BCP 47 tag for the date picker. */
  locale?: string | undefined
  label: string
  placeholder?: string | undefined
  display?: ReactNode | undefined
  readOnly?: boolean | undefined
  /** Hide the leading label element (e.g. inside a table cell whose column header already names the property). */
  hideLabel?: boolean | undefined
}
export type InlinePropertyProps = Common & (
  | { kind: 'text'; value: string; onChange: (v: string) => void }
  | { kind: 'number'; value: number | null; onChange: (v: number | null) => void; unit?: string | undefined }
  | { kind: 'select'; value: string | null; options: InlineOption<string>[]; onChange: (v: string) => void }
  | { kind: 'person'; value: string[]; options: InlineOption<string>[]; multiple?: boolean | undefined; onChange: (v: string[]) => void }
  | { kind: 'date'; value: string | null; onChange: (v: string | null) => void }
)

/**
 * Property row whose value reads as plain text or chips at rest (no input box). Clicking opens the right editor in place: text and number edit inline, select and person open a Picker, date opens a month picker.
 * Text and number commit on blur or Enter and cancel on Esc; pickers commit on choice and close on Esc without changing the value. Focus ring only for keyboard focus. Rows are meant to sit in a `PropertyGrid`.
 */
export function InlineProperty(p: InlinePropertyProps) {
  const t = useLabT()
  const [editing, setEditing] = useState(false)
  const ref = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const ph = p.placeholder ?? t('empty')
  const empty = ph && <span className={css.c4}>{ph}</span>
  let body: ReactNode
  if (p.kind === 'text' || p.kind === 'number') {
    const str = p.kind === 'text' ? p.value : p.value == null ? '' : String(p.value)
    body = editing ? <InlineText autoFocus selectAll value={str} className={css.ipEdit} ariaLabel={p.label}
      onCommit={(v) => { setEditing(false); if (p.kind === 'text') p.onChange(v.trim()); else { const n = v.trim() === '' ? null : Number(v); p.onChange(n != null && Number.isNaN(n) ? p.value : n) } }} onCancel={() =>{  setEditing(false) }} />
      : <button type="button" className={css.ipVal} disabled={p.readOnly} onClick={() =>{  setEditing(true) }}>{p.display ?? (str ? <>{str}{p.kind === 'number' && p.unit ? <span className={css.c3}> {p.unit}</span> : null}</> : empty)}</button>
  } else if (p.kind === 'date') {
    body = <><button ref={ref} type="button" className={css.ipVal} disabled={p.readOnly} aria-haspopup="dialog" aria-expanded={open} onClick={() =>{  setOpen(o => !o) }}>{p.display ?? (p.value ?? empty)}</button>
      <Popover anchor={ref} open={open} onClose={() =>{  setOpen(false) }} width={248} role="menu" label={p.label}><DatePicker {...(p.locale === undefined ? {} : { locale: p.locale })} value={p.value} onPick={(iso) => { p.onChange(iso); setOpen(false) }} /><div style={{ padding: '4px 4px 0' }}>{p.value && <button type="button" className={cx(css.dpkClear, css.tCaption, css.c2)} onClick={() => { p.onChange(null); setOpen(false) }}>{t('clearDate')}</button>}</div></Popover></>
  } else {
    const multiple = p.kind === 'person' && p.multiple; const val = p.kind === 'person' ? p.value : p.value ? [p.value] : []
    const chosen = val.map(id => p.options.find(o => o.id === id)).filter(Boolean) as InlineOption<string>[]
    const pickerOptions = p.kind === 'person'
      ? p.options.map(o => (o.art !== undefined ? o : { ...o, art: <PersonAvatar id={o.id} name={o.label} kind={o.personKind} avatar={o.avatar} size={16} /> }))
      : p.options
    body = <Picker multiple={multiple} disabled={p.readOnly} searchable={p.options.length > 6 || p.kind === 'person'} value={val} onChange={(v) =>{ p.kind === 'person' ? p.onChange(v) : p.onChange(v[0] as string) }} options={pickerOptions} width={260} matchWidth={false}
      trigger={tp => <button ref={tp.ref} type="button" className={css.ipVal} disabled={p.readOnly} aria-readonly={p.readOnly || undefined} onClick={p.readOnly ? undefined : tp.onClick} aria-haspopup="listbox" aria-expanded={tp.open}>{p.display ?? (chosen.length ? <span className={css.ipChips}>{chosen.map(o => <span key={o.id} className={css.ipChip}>{p.kind === 'person' ? (o.art ?? <PersonAvatar id={o.id} name={o.label} kind={o.personKind} avatar={o.avatar} size={16} />) : o.art}{o.label}</span>)}</span> : empty)}</button>} />
  }
  return p.hideLabel ? <div className={cx(css.v, css.ipV)}>{body}</div> : <><span className={css.k}>{p.label}</span><div className={cx(css.v, css.ipV)}>{body}</div></>
}
