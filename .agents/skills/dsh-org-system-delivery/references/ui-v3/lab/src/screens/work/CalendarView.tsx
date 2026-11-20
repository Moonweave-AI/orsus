/** Task calendar (C7): month grid of due dates with the selected day's agenda below. Week start follows Settings. */
import { useMemo, useState } from 'react'
import { Button, EmptyState, IconChevronLeft, IconChevronRight, ListRow, StatusChip, cx } from '../../ds/index.ts'
import { loc, locale, useFormat, useLang, useT } from '../../i18n/index.ts'
import { useStore, type Task } from '../../store/index.ts'
import { navigate } from '../../app/router.ts'
import { ROUTES } from '../../app/routes.ts'
import { CHIP, catVars, effStatus, todayIso, workHref } from './model.ts'
import { DueBadge, useTaskCard, useTaskCat } from './parts.tsx'
import css from './views.module.css'

const iso = (d: Date): string => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

/** Month and selected day survive the remount that opening a task peek causes (the peek is a separate route). */
const memo: { cursor?: Date; selected?: string } = {}

export function CalendarView({ tasks }: { tasks: Task[] }) {
  const t = useT()
  const f = useFormat()
  const lang = useLang()
  const card = useTaskCard()
  const catOf = useTaskCat()
  const weekStart = useStore((s) => s.settings.weekStartsOn)
  const [cursor, setCursorState] = useState(() => memo.cursor ?? (() => { const d = new Date(); d.setDate(1); return d })())
  const [selected, setSelectedState] = useState(memo.selected ?? todayIso())
  const setCursor = (d: Date): void => { memo.cursor = d; setCursorState(d) }
  const setSelected = (k: string): void => { memo.selected = k; setSelectedState(k) }
  const byDay = useMemo(() => { const m = new Map<string, Task[]>(); for (const x of tasks) if (x.due && x.status !== 'cancelled') m.set(x.due, [...(m.get(x.due) ?? []), x]); return m }, [tasks])
  const cells = useMemo(() => {
    const first = new Date(cursor.getFullYear(), cursor.getMonth(), 1)
    const lead = (first.getDay() - weekStart + 7) % 7
    const start = new Date(first); start.setDate(1 - lead)
    return Array.from({ length: 42 }, (_, i) => { const d = new Date(start); d.setDate(start.getDate() + i); return d })
  }, [cursor, weekStart])
  const heads = Array.from({ length: 7 }, (_, i) => new Intl.DateTimeFormat(locale(lang), { weekday: 'short' }).format(new Date(2024, 0, 7 + weekStart + i)))
  const shift = (n: number): void => { const d = new Date(cursor); d.setMonth(d.getMonth() + n); setCursor(d) }
  const agenda = byDay.get(selected) ?? []
  const noDue = tasks.filter((x) => !x.due && x.status !== 'cancelled' && effStatus(x) !== 'done').length
  return (
    <div className={css.cal}>
      <div className={css.calBar}>
        <h2 className={css.calTitle} aria-live="polite">{f.date(cursor, 'month')}</h2>
        <div className={css.calNav}>
          <Button size="sm" variant="ghost" iconOnly icon={<IconChevronLeft size={16} />} aria-label={t('work.cal.prev')} onClick={() => { shift(-1) }} />
          <Button size="sm" variant="ghost" onClick={() => { const d = new Date(); d.setDate(1); setCursor(d); setSelected(todayIso()) }}>{t('common.today')}</Button>
          <Button size="sm" variant="ghost" iconOnly icon={<IconChevronRight size={16} />} aria-label={t('work.cal.next')} onClick={() => { shift(1) }} />
        </div>
      </div>
      <div className={css.calGrid} role="grid" aria-label={f.date(cursor, 'month')}>
        {heads.map((h) => <div key={h} className={css.calHead} role="columnheader">{h}</div>)}
        {cells.map((d) => {
          const key = iso(d)
          const items = byDay.get(key) ?? []
          const inMonth = d.getMonth() === cursor.getMonth()
          return (
            <button key={key} type="button" role="gridcell" className={cx(css.day, !inMonth && css.dim, key === todayIso() && css.todayCell, key === selected && css.daySel)} aria-selected={key === selected}
              aria-label={`${f.date(d, 'long')} · ${t('work.cal.count', { n: items.length })}`} onClick={() => { setSelected(key) }}>
              <span className={css.dayNum}>{d.getDate()}</span>
              <span className={css.chips}>
                {items.slice(0, 2).map((x) => <span key={x.id} className={css.chip} data-status={effStatus(x)} style={catVars(catOf(x))}>{loc(x.title, lang)}</span>)}
                {items.length > 2 && <span className={css.more}>{t('work.cal.more', { n: items.length - 2 })}</span>}
              </span>
              {items.length > 0 && <span className={css.dots} aria-hidden="true">{items.slice(0, 4).map((x) => <i key={x.id} data-status={effStatus(x)} />)}</span>}
            </button>
          )
        })}
      </div>
      <section className={css.agenda} aria-live="polite">
        <h3 className={css.agendaTitle}>{f.date(selected, 'long')}</h3>
        {agenda.length === 0 ? <EmptyState compact illustration="inbox-zero" title={t('work.cal.none')} /> : (
          <div className={css.agendaRows}>{agenda.map((x) => (
            <ListRow key={x.id} onClick={() => { navigate(workHref(`${ROUTES.work}/task/${x.id}`)) }} leading={<StatusChip status={CHIP[effStatus(x)]} label={t(`common.status_${effStatus(x)}`)} />}
              title={loc(x.title, lang)} subtitle={card(x).project ?? t('work.noProject')} trailing={<DueBadge task={x} />} />
          ))}</div>
        )}
        {noDue > 0 && <p className={css.muted}>{t('work.cal.noDue', { n: noDue })}</p>}
      </section>
    </div>
  )
}
