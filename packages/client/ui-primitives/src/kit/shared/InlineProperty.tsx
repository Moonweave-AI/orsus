/* oxlint-disable @stylistic/max-len -- ported from the design lab with its one-line handlers so the port stays diffable against the lab */
import { Button } from '../../Button.tsx'
import { PersonAvatar } from '../../ds/Avatar.tsx'
import { Badge } from '../Badge.tsx'
import { cx } from '../cx.ts'
import { useLabT } from './copy.ts'
import css from '../kit.module.css'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { Popover } from './Popover.tsx'
import type { Opt } from './SelectMenu.tsx'
import { Picker } from './Menus.tsx'
import { PersonPicker, type PersonPickerItem } from './PersonPicker.tsx'
import { InlineText } from './Editor.tsx'

/** First day of week preference read from `document.documentElement.dataset.weekStart` / `document.body.dataset.weekStart`. */
export type WeekStartDay = 'sunday' | 'monday' | 'saturday'

function parseWeekStart(raw: string | undefined): WeekStartDay {
  if (raw === 'sunday' || raw === 'saturday' || raw === 'monday') return raw
  return 'monday'
}

function readDomWeekStart(): WeekStartDay {
  if (typeof document === 'undefined') return 'monday'
  const raw = document.documentElement.dataset['weekStart'] ?? document.body.dataset['weekStart']
  return parseWeekStart(raw)
}

function weekStartOffset(day: WeekStartDay): number {
  if (day === 'sunday') return 0
  if (day === 'saturday') return 6
  return 1
}

function useWeekStart(explicit?: WeekStartDay  ): WeekStartDay {
  const [domValue, setDomValue] = useState<WeekStartDay>(readDomWeekStart)
  useEffect(() => {
    if (explicit !== undefined || typeof document === 'undefined' || typeof MutationObserver === 'undefined') return
    const sync = () => { setDomValue(readDomWeekStart()) }
    sync()
    const observer = new MutationObserver(sync)
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-week-start'] })
    observer.observe(document.body, { attributes: true, attributeFilter: ['data-week-start'] })
    return () => { observer.disconnect() }
  }, [explicit])
  return explicit ?? domValue
}

/**
 * Mini month calendar for a date value (`'YYYY-MM-DD'`). Respects `data-week-start` (`sunday` / `monday` / `saturday`).
 * @param props - date value, pick callback, reference today, BCP 47 locale, and optional weekStart override.
 * @returns calendar grid element.
 */
export function DatePicker({ value, onPick, today = new Date(), locale = 'en-US', weekStart }: { value: string | null; onPick: (iso: string) => void; today?: Date | undefined; /** BCP 47 tag for month and weekday names. */ locale?: string | undefined; /** Override week start day; defaults to `document.documentElement.dataset.weekStart`. */ weekStart?: WeekStartDay | undefined }) {
  const t = useLabT()
  const activeWeekStart = useWeekStart(weekStart)
  const startDow = weekStartOffset(activeWeekStart)
  const sel = value ? new Date(`${value}T00:00:00`) : null
  const [m, setM] = useState(new Date((sel ?? today).getFullYear(), (sel ?? today).getMonth(), 1))
  const first = new Date(m.getFullYear(), m.getMonth(), 1)
  const leading = (first.getDay() - startDow + 7) % 7
  const start = new Date(first)
  start.setDate(1 - leading)
  const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  const days = Array.from({ length: 42 }, (_, i) => { const d = new Date(start); d.setDate(start.getDate() + i); return d })
  // Jan 4, 2026 is a Sunday (day 0). Adding `startDow + i` aligns headers with the configured first day of week.
  const names = Array.from({ length: 7 }, (_, i) => new Intl.DateTimeFormat(locale, { weekday: 'narrow' }).format(new Date(2026, 0, 4 + startDow + i)))
  return (
    <div className={css.dpk} role="grid" data-week-start={activeWeekStart}>
      <div className={css.row} style={{ padding: '4px 4px 8px' }}><button type="button" className={css.ibtn} data-size="xs" aria-label={t('previousMonth')} onClick={() =>{  setM(new Date(m.getFullYear(), m.getMonth() - 1, 1)) }}><ChevronLeft size={14} /></button><span className={cx(css.tUi, css.c1, css.grow)} style={{ textAlign: 'center' }}>{m.toLocaleDateString(locale, { month: 'long', year: 'numeric' })}</span><button type="button" className={css.ibtn} data-size="xs" aria-label={t('nextMonth')} onClick={() =>{  setM(new Date(m.getFullYear(), m.getMonth() + 1, 1)) }}><ChevronRight size={14} /></button></div>
      <div className={css.dpkG}>{names.map((n, i) => <span key={i} className={cx(css.tCaption, css.c3)}>{n}</span>)}{days.map(d => <button key={iso(d)} type="button" role="gridcell" data-out={d.getMonth() !== m.getMonth() || undefined} data-today={iso(d) === iso(today) || undefined} aria-selected={iso(d) === value} onClick={() =>{  onPick(iso(d)) }}>{d.getDate()}</button>)}</div>
    </div>
  )
}

/** Option entry accepted by {@link InlineProperty} select and person editors. */
export type InlineOption<T extends string = string> = Opt<T> & {
  /** Optional online status indicator for `kind="person"` options. */
  readonly online?: boolean | undefined
}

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
  | { kind: 'select'; value: string | null; options: InlineOption[]; onChange: (v: string) => void }
  | { kind: 'person'; value: string[]; options: InlineOption[]; multiple?: boolean | undefined; onChange: (v: string[]) => void }
  | { kind: 'date'; value: string | null; onChange: (v: string | null) => void }
)

/**
 * Property row whose value reads as plain text or chips at rest (no input box). Clicking opens the right editor in place: text and number edit inline, select opens a Picker, person opens a {@link PersonPicker}, date opens a month picker.
 * Text and number commit on blur or Enter and cancel on Esc; pickers commit on choice and close on Esc without changing the value. Focus ring only for keyboard focus. Rows are meant to sit in a `PropertyGrid`.
 * @param p - inline property kind, label, value, options, and change handler.
 * @returns property label/value pair or bare value cell when `hideLabel` is set.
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
      : <button type="button" className={css.ipVal} aria-label={`${p.label} · ${str || ph}`} disabled={p.readOnly} onClick={() =>{  setEditing(true) }}>{p.display ?? (str ? <>{str}{p.kind === 'number' && p.unit ? <span className={css.c3}> {p.unit}</span> : null}</> : empty)}</button>
  } else if (p.kind === 'date') {
    body = <><button ref={ref} type="button" className={css.ipVal} disabled={p.readOnly} aria-haspopup="dialog" aria-expanded={open} onClick={(e) =>{ e.stopPropagation(); setOpen(o => !o) }}>{p.display ?? (p.value ?? empty)}</button>
      <Popover anchor={ref} open={open} onClose={() =>{  setOpen(false) }} width={248} role="menu" label={p.label}><DatePicker {...(p.locale === undefined ? {} : { locale: p.locale })} value={p.value} onPick={(iso) => { p.onChange(iso); setOpen(false) }} /><div style={{ padding: '4px 4px 0' }}>{p.value && <Button size="xs" onClick={() => { p.onChange(null); setOpen(false) }}>{t('clearDate')}</Button>}</div></Popover></>
  } else if (p.kind === 'person') {
    const people: PersonPickerItem[] = p.options.map(o => ({
      id: o.id,
      name: o.label,
      kind: o.personKind ?? (o.group?.toLowerCase().includes('agent') ? 'agent' : 'human'),
      avatar: o.avatar,
      online: o.online,
      subtitle: o.sub,
      disabled: o.disabled,
      disabledReason: o.disabledReason,
    }))
    const byId = new Map(p.options.map(o => [o.id, o]))
    const renderTrigger = (tp: { ref: React.RefObject<HTMLButtonElement>; onClick: (event?: React.MouseEvent) => void; open: boolean; selected: readonly PersonPickerItem[] }) => (
      <button
        ref={tp.ref}
        type="button"
        className={css.ipVal}
        aria-label={[p.label, ...tp.selected.map(person => person.name)].join(' · ')}
        disabled={p.readOnly}
        aria-readonly={p.readOnly || undefined}
        onClick={p.readOnly ? undefined : tp.onClick}
        aria-haspopup="listbox"
        aria-expanded={tp.open}
      >
        {p.display ?? (tp.selected.length > 0 ? (
          <span className={css.ipChips}>
            {tp.selected.map((person) => {
              const rawOpt = byId.get(person.id)
              return (
                <span key={person.id} className={css.ipChip}>
                  {rawOpt?.art ?? <PersonAvatar id={person.id} name={person.name} kind={person.kind} avatar={person.avatar} online={person.online} size={16} />}
                  <span>{person.name}</span>
                  {person.kind === 'agent' && <Badge>{t('agentBadge')}</Badge>}
                </span>
              )
            })}
          </span>
        ) : empty)}
      </button>
    )
    body = p.multiple ? (
      <PersonPicker
        multiple
        people={people}
        value={p.value}
        onChange={p.onChange}
        disabled={p.readOnly}
        ariaLabel={p.label}
        width={268}
        trigger={renderTrigger}
      />
    ) : (
      <PersonPicker
        people={people}
        value={p.value[0] ?? null}
        onChange={(id) => { p.onChange(id === null ? [] : [id]) }}
        allowUnassigned
        disabled={p.readOnly}
        ariaLabel={p.label}
        width={268}
        trigger={renderTrigger}
      />
    )
  } else {
    const val = p.value ? [p.value] : []
    const chosen = val.map(id => p.options.find(o => o.id === id)).filter(Boolean) as InlineOption[]
    body = <Picker disabled={p.readOnly} searchable={p.options.length > 6} value={val} onChange={(v) =>{ p.onChange(v[0] as string) }} options={p.options} width={260} matchWidth={false}
      trigger={tp => <button ref={tp.ref} type="button" className={css.ipVal} aria-label={[p.label, ...chosen.length > 0 ? chosen.map(o => o.label) : val].join(' · ')} disabled={p.readOnly} aria-readonly={p.readOnly || undefined} onClick={p.readOnly ? undefined : tp.onClick} aria-haspopup="listbox" aria-expanded={tp.open}>{p.display ?? (chosen.length ? <span className={css.ipChips}>{chosen.map(o => <span key={o.id} className={css.ipChip}>{o.art}{o.label}</span>)}</span> : empty)}</button>} />
  }
  return p.hideLabel ? <div className={cx(css.v, css.ipV)}>{body}</div> : <><span className={css.k}>{p.label}</span><div className={cx(css.v, css.ipV)}>{body}</div></>
}
