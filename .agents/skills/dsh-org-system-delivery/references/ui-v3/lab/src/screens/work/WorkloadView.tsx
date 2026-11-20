/** Workload (C7): open tasks per person and agent split by status, with capacity and overdue counts. Rows filter the task list. */
import { useMemo } from 'react'
import { Avatar, Button, StatusChip } from '../../ds/index.ts'
import { loc, useLang, useT } from '../../i18n/index.ts'
import { usePeople, type Task } from '../../store/index.ts'
import { navigate } from '../../app/router.ts'
import { ROUTES } from '../../app/routes.ts'
import { effStatus, isOpen, isOverdue } from './model.ts'
import css from './views.module.css'

const CAPACITY = { human: 6, agent: 8 } as const

export function WorkloadView({ tasks }: { tasks: Task[] }) {
  const t = useT()
  const lang = useLang()
  const people = usePeople()
  const rows = useMemo(() => {
    const list = people.map((p) => {
      const mine = tasks.filter((x) => x.assigneeId === p.id && isOpen(x))
      const by = { review: mine.filter((x) => effStatus(x) === 'review').length, doing: mine.filter((x) => effStatus(x) === 'doing').length, todo: mine.filter((x) => effStatus(x) === 'todo').length }
      return { p, open: mine.length, by, overdue: mine.filter(isOverdue).length, cap: CAPACITY[p.kind] }
    })
    return list.sort((a, b) => b.open / b.cap - a.open / a.cap)
  }, [people, tasks])
  const unassigned = tasks.filter((x) => !x.assigneeId && isOpen(x)).length
  const max = Math.max(...rows.map((r) => Math.max(r.open, r.cap)), 1)
  return (
    <div className={css.wl} role="table" aria-label={t('work.view.workload')}>
      <div className={css.wlHead} role="row"><span role="columnheader">{t('work.wl.person')}</span><span role="columnheader">{t('work.wl.load')}</span><span role="columnheader" className={css.num}>{t('work.wl.open')}</span><span role="columnheader" className={css.num}>{t('work.wl.overdue')}</span></div>
      {rows.map(({ p, open, by, overdue, cap }) => (
        <button key={p.id} type="button" className={css.wlRow} role="row" onClick={() => { navigate(`${ROUTES.work}?assignee=${p.id}`) }} aria-label={t('work.wl.filter', { name: loc(p.name, lang) })}>
          <span className={css.wlWho} role="cell"><Avatar kind={p.kind} name={loc(p.name, lang)} size={24} /><span>{loc(p.name, lang)}</span>{open > cap && <StatusChip status="needs-you" label={t('work.wl.over')} />}</span>
          <span className={css.wlBar} role="cell" aria-label={t('work.wl.barLabel', { open, cap })}>
            <span className={css.wlSeg} data-s="review" style={{ '--g': by.review } as React.CSSProperties} />
            <span className={css.wlSeg} data-s="doing" style={{ '--g': by.doing } as React.CSSProperties} />
            <span className={css.wlSeg} data-s="todo" style={{ '--g': by.todo } as React.CSSProperties} />
            <span className={css.wlRest} style={{ '--g': Math.max(max - open, 0) } as React.CSSProperties} />
            <i className={css.wlCap} style={{ '--x': `${(cap / max) * 100}%` } as React.CSSProperties} aria-hidden="true" />
          </span>
          <span className={css.num} role="cell">{open}<small>/{cap}</small></span>
          <span className={css.num} role="cell" data-bad={overdue > 0 || undefined}>{overdue}</span>
        </button>
      ))}
      <div className={css.wlLegend}>
        <span data-s="review">{t('common.status_review')}</span><span data-s="doing">{t('common.status_doing')}</span><span data-s="todo">{t('common.status_todo')}</span><span data-s="cap">{t('work.wl.capacity')}</span>
        {unassigned > 0 && <Button size="sm" variant="ghost" onClick={() => { navigate(`${ROUTES.work}?assignee=none`) }}>{t('work.wl.unassigned', { n: unassigned })}</Button>}
      </div>
    </div>
  )
}
