/** Rows of the Home lists: a request that waits for the member, and one entry of the Today timeline. */
import type { ReactNode } from 'react'
import { EntityRichText, IconAlarmClockOutlineRegular, IconChevronRightOutlineRegular, IconCheckOutlineRegular, IconEllipsisOutlineRegular, lab } from '@moonweaveai/orsus-client-ui-primitives'
import type { HomeAgendaRow, HomeNeed } from './entity.ts'
import { agoText, kindKey, RISK_TONE, sourceText, timeText, type HomeTranslate } from './model.ts'
import css from './Home.module.css'

/** Props of {@link NeedRow}. */
export interface NeedRowProps {
  readonly t: HomeTranslate
  readonly need: HomeNeed
  readonly now: number
  readonly onOpen: (id: string) => void
  readonly onLater: (need: HomeNeed) => void
}

/**
 * One request that waits for the member.
 * @param props - request, copy, and the open and snooze callbacks.
 * @returns the row with its optional reminder button.
 */
export function NeedRow({ t, need, now, onOpen, onLater }: NeedRowProps): ReactNode {
  return (
    <div className={css.needw} role="listitem">
      <button type="button" className={css.need} onClick={() => { onOpen(need.id) }}>
        <lab.PersonAvatar id={need.from.id} kind={need.from.kind} name={need.from.name} size={28} />
        <span className={css.col} style={{ gap: 1, flex: 1 }}>
          <span className={`${css.ui} ${css.c1} ${css.trunc}`}><EntityRichText text={need.title} interactive={false} /></span>
          <span className={`${css.caption} ${css.c3} ${css.trunc}`}>{t(kindKey(need.kind))} · {agoText(t, need.at, now)}</span>
        </span>
        {need.risk !== undefined && need.risk !== 'low' && <span className={css.st} data-v={RISK_TONE[need.risk]}>{t(`risk.${need.risk}`)}</span>}
        <span className={`${css.go} ${css.uiReg}`}>{t('needs.review')}<lab.I icon={IconChevronRightOutlineRegular} size={14} /></span>
      </button>
      {need.snoozable && <lab.IconButton icon={IconAlarmClockOutlineRegular} label={t('needs.later')} size="xs" onClick={() => { onLater(need) }} />}
    </div>
  )
}

/** Props of {@link AgendaItem}. */
export interface AgendaItemProps {
  readonly t: HomeTranslate
  readonly row: HomeAgendaRow
  readonly now: number
  /** Toggle completion for a task row; when present on a non-running task, renders the interactive checkbox. */
  readonly onToggle?: (() => void) | undefined
  /** Optional context menu entries for a task row (mark done, reschedule, reassign, open in Projects, delete). */
  readonly menu?: lab.MenuEntry[] | undefined
}

/**
 * One entry of the Today timeline: a calendar block or a task.
 * @param props - the row, copy, and the reading time.
 * @returns the timeline row.
 */
export function AgendaItem({ t, row, now, onToggle, menu }: AgendaItemProps): ReactNode {
  const status = row.running ? 'running' : row.done ? 'done' : undefined
  const showCheckbox = row.type === 'task' && !row.running && onToggle !== undefined
  return (
    <div className={css.today} role="listitem" data-status={status}>
      <span className={`${css.time} ${css.uiReg} ${css.tnum}`}>{timeText(t, row, now)}</span>
      <lab.PersonAvatar id={row.who?.id} kind={row.who?.kind ?? 'human'} name={row.who?.name ?? '?'} size={20} />
      <span className={css.col} style={{ flex: 1 }}>
        <span className={`${css.ui} ${css.c1} ${css.trunc} ${css.title}`}>{row.title}</span>
        <span className={`${css.caption} ${css.c3} ${css.trunc}`}>{sourceText(t, row)}</span>
      </span>
      {row.running && <span className={css.st} data-v="info">{t('today.running')}</span>}
      {showCheckbox && (
        <button type="button" className={css.chk} role="checkbox" aria-checked={row.done}
          aria-label={row.done ? t('task.reopen') : t('task.markDone')} onClick={onToggle}>
          {row.done && <IconCheckOutlineRegular size={12} />}
        </button>
      )}
      {!showCheckbox && row.done && !row.running && <IconCheckOutlineRegular size={14} />}
      {menu !== undefined && menu.length > 0 && (
        <span className={css.todayMenu}>
          <lab.Menu width={220} align="end" label={row.title} items={menu}
            trigger={({ ref, onClick }) => <lab.IconButton ref={ref} icon={IconEllipsisOutlineRegular} size="xs" label={row.title} onClick={onClick} />} />
        </span>
      )}
    </div>
  )
}
