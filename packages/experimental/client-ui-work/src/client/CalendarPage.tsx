/** Calendar page: week grid with an all-day row, month grid, navigation, and a time block composer. */

import { useState, type FormEvent } from 'react'
import {
  IconCalendarOutlineRegular, IconChevronLeftOutlineRegular, IconChevronRightOutlineRegular, IconPlusOutlineRegular,
  IconTrashOutlineRegular, lab,
} from '@moonweaveai/dsh-client-ui-primitives'
import type { Translate } from './locales.ts'
import { dueOn, formatDay, liveTasks, monthGrid, occursOn, weekStartOf } from './model.ts'
import type { BlockEntity, MilestoneEntity, Notice, PageState, TaskEntity } from './types.ts'
import css from './CalendarPage.module.css'

const { Button, EmptyState, ErrorState, IconButton, PageHeader, Segmented, SkeletonRows } = lab

/** First hour and hour count of the week grid. */
const FIRST_HOUR = 8
const HOURS = 12

/** Calendar view mode. */
export type CalendarMode = 'week' | 'month'

/** New block as the composer submits it. */
export interface NewBlock {
  readonly title: string
  readonly day: number
  readonly from: number
  readonly to: number
  readonly kind: BlockEntity['kind']
}

/** Props of {@link CalendarPage}. */
export interface CalendarPageProps {
  readonly state: PageState
  readonly blocks: readonly BlockEntity[]
  readonly tasks: readonly TaskEntity[]
  readonly milestones: readonly MilestoneEntity[]
  /** Today as a UTC epoch day. */
  readonly today: number
  /** Any day inside the shown week or month. */
  readonly cursor: number
  readonly mode: CalendarMode
  readonly locale: string
  readonly sundayStart?: boolean
  readonly notice?: Notice | undefined
  readonly t: Translate
  readonly onMode: (mode: CalendarMode) => void
  /** Move the cursor by `-1`, `0` (today), or `1` pages. */
  readonly onNavigate: (step: -1 | 0 | 1) => void
  readonly onRetry: () => void
  readonly onCreateBlock: (block: NewBlock) => void
  readonly onDeleteBlock: (id: string) => void
}

function BlockComposer({ t, day, onSubmit }: { t: Translate; day: number; onSubmit: (block: NewBlock) => void }) {
  const [title, setTitle] = useState('')
  const [from, setFrom] = useState(9)
  const [to, setTo] = useState(10)
  const [kind, setKind] = useState<BlockEntity['kind']>('focus')
  const invalid = to <= from
  const send = (event: FormEvent): void => {
    event.preventDefault()
    const text = title.trim()
    if (text === '' || invalid) return
    onSubmit({ title: text, day, from, to, kind })
    setTitle('')
  }
  return (
    <form className={css.composer} onSubmit={send}>
      <input className={css.input} aria-label={t('block.title')} placeholder={t('block.new')} value={title}
        onChange={(event) => { setTitle(event.target.value) }} />
      <select className={css.input} aria-label={t('block.kind')} value={kind}
        onChange={(event) => { setKind(event.target.value === 'meeting' ? 'meeting' : event.target.value === 'run' ? 'run' : 'focus') }}>
        <option value="focus">{t('block.focus')}</option>
        <option value="run">{t('block.run')}</option>
        <option value="meeting">{t('block.meeting')}</option>
      </select>
      <input className={css.hour} type="number" min={0} max={24} step={0.5} aria-label={t('block.start')} value={from}
        onChange={(event) => { setFrom(Number(event.target.value)) }} />
      <input className={css.hour} type="number" min={0} max={24} step={0.5} aria-label={t('block.end')} value={to}
        onChange={(event) => { setTo(Number(event.target.value)) }} />
      <Button size="sm" icon={IconPlusOutlineRegular} type="submit" disabled={invalid}>{t('block.create')}</Button>
      {invalid && <span className={css.hint} role="alert">{t('block.invalid')}</span>}
    </form>
  )
}

/**
 * Render the Calendar page from props.
 * @param props - page data, handlers, and the translator.
 * @returns the page element.
 */
export function CalendarPage(props: CalendarPageProps) {
  const { state, t, mode, cursor, today } = props
  const tasks = liveTasks(props.tasks)
  const weekStart = weekStartOf(cursor, props.sundayStart === true)
  const days = mode === 'week' ? Array.from({ length: 7 }, (_, index) => weekStart + index) : monthGrid(cursor, props.sundayStart === true)
  const blocks = props.blocks.filter(block => days.some(day => occursOn(block, day)))
  const title = formatDay(cursor, props.locale, mode === 'week' ? { month: 'long', day: 'numeric', year: 'numeric' } : { month: 'long', year: 'numeric' })
  const weekday = (day: number): string => formatDay(day, props.locale, { weekday: 'short', day: 'numeric' })
  const blockButton = (block: BlockEntity) => (
    <button key={block.id} type="button" className={css.block} data-kind={block.kind} title={block.title}
      aria-label={t('block.delete', { title: block.title })} onClick={() => { props.onDeleteBlock(block.id) }}>
      <IconTrashOutlineRegular size={12} />{block.title}
    </button>
  )
  const body = (): React.ReactNode => {
    if (state === 'loading') return <SkeletonRows n={8} label={t('loading.label')} />
    if (state === 'error') {
      return <ErrorState title={t('error.title')} desc={t('error.desc')} retryLabel={t('error.retry')} onRetry={props.onRetry} />
    }
    if (blocks.length === 0 && days.every(day => dueOn(day, tasks, props.milestones).length === 0)) {
      return <EmptyState icon={IconCalendarOutlineRegular} title={t('empty.calendar.title')} desc={t('empty.calendar.desc')} />
    }
    if (mode === 'month') {
      return (
        <div className={css.month}>
          {days.map(day => (
            <div key={day} className={css.cell} data-today={day === today ? '' : undefined}
              data-outside={new Date(day * 86_400_000).getUTCMonth() === new Date(cursor * 86_400_000).getUTCMonth() ? undefined : ''}>
              <span className={css.num}>{formatDay(day, props.locale, { day: 'numeric' })}</span>
              {props.blocks.filter(block => occursOn(block, day)).slice(0, 3).map(blockButton)}
              {dueOn(day, tasks, props.milestones).slice(0, 2).map(item => <span key={item.id} className={css.due}>{item.title}</span>)}
            </div>
          ))}
        </div>
      )
    }
    return (
      <div className={css.week}>
        <div className={css.corner}>{t('calendar.allDay')}</div>
        {days.map(day => (
          <div key={day} className={css.head} data-today={day === today ? '' : undefined}>
            {weekday(day)}
            {dueOn(day, tasks, props.milestones).map(item => (
              <span key={item.id} className={css.due} data-milestone={item.milestone ? '' : undefined}>
                {item.milestone ? t('calendar.milestone', { title: item.title }) : item.title}
              </span>
            ))}
          </div>
        ))}
        <div className={css.hours}>
          {Array.from({ length: HOURS }, (_, hour) => <span key={hour} className={css.hourLabel}>{FIRST_HOUR + hour}:00</span>)}
        </div>
        {days.map(day => (
          <div key={day} className={css.col}>
            {props.blocks.filter(block => occursOn(block, day)).map(block => (
              <div key={block.id} className={css.slot} style={{
                top: `${(Math.max(block.from, FIRST_HOUR) - FIRST_HOUR) / HOURS * 100}%`,
                height: `${(Math.min(block.to, FIRST_HOUR + HOURS) - Math.max(block.from, FIRST_HOUR)) / HOURS * 100}%`,
              }}>{blockButton(block)}</div>
            ))}
          </div>
        ))}
      </div>
    )
  }
  return (
    <div className={css.page}>
      <PageHeader title={t('calendar.title')} desc={t('calendar.desc')} actions={(
        <>
          <Segmented value={mode} onChange={props.onMode} aria-label={t('calendar.title')}
            items={[{ id: 'week', label: t('calendar.week') }, { id: 'month', label: t('calendar.month') }]} />
          <IconButton icon={IconChevronLeftOutlineRegular} label={t('calendar.prev')} onClick={() => { props.onNavigate(-1) }} />
          <Button size="sm" v="secondary" onClick={() => { props.onNavigate(0) }}>{t('calendar.today')}</Button>
          <IconButton icon={IconChevronRightOutlineRegular} label={t('calendar.next')} onClick={() => { props.onNavigate(1) }} />
        </>
      )} />
      <h2 className={css.title}>{title}</h2>
      {state === 'ready' && <BlockComposer t={t} day={cursor} onSubmit={props.onCreateBlock} />}
      <div className={css.body}>{body()}</div>
      {props.notice !== undefined && (
        <div className={css.notice} role="status">
          {props.notice.text}
          {props.notice.undo !== undefined && <Button size="xs" v="ghost" onClick={props.notice.undo}>{t('notice.undo')}</Button>}
        </div>
      )}
    </div>
  )
}
