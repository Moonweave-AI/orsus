/**
 * Rows of the Home lists: a compact waiting request row below the warm card, and one entry of Today's due tasks.
 * @module @moonweaveai/orsus-experimental-client-ui-home-inbox/home/Rows
 */

import type { ReactNode } from 'react'
import {
  Button, EntityRichText, IconAlarmClockOutlineRegular, IconCheckOutlineMedium, IconCheckOutlineRegular,
  IconCloseOutlineRegular, IconEllipsisOutlineRegular, kit,
} from '@moonweaveai/orsus-client-ui-primitives'
import { SenderMark } from '../sender.tsx'
import type { HomeAgendaRow, HomeNeed } from './entity.ts'
import { actorNameOf, agoText, kindKey, RISK_TONE, sourceText, timeText, type HomeTranslate } from './model.ts'
import css from './Home.module.css'

/** Props of {@link NeedRow}. */
export interface NeedRowProps {
  readonly t: HomeTranslate
  readonly need: HomeNeed
  readonly now: number
  readonly onOpen: (id: string) => void
  readonly onLater: (need: HomeNeed) => void
  /** Title in the reader's language. */
  readonly title: string
  /** Optional inline allow handler for approval rows. */
  readonly onAllow?: ((need: HomeNeed) => void) | undefined
  /** Optional inline refuse handler for approval rows. */
  readonly onDeny?: ((need: HomeNeed) => void) | undefined
  /** Viewer lock message; hides write actions when defined. */
  readonly locked?: string | undefined
}

/**
 * Render one compact waiting item row below the featured warm card.
 * @param props - request, copy, and open, snooze, or inline approval callbacks.
 * @returns the listitem row.
 */
export function NeedRow({ t, need, title, now, onOpen, onLater, onAllow, onDeny, locked }: NeedRowProps): ReactNode {
  const canApproveInline = need.kind === 'approval' && locked === undefined && onAllow !== undefined && onDeny !== undefined
  const canSnooze = need.snoozable && locked === undefined
  const actorName = actorNameOf(t, need.from)
  return (
    <div className={css.needw} role="listitem" data-has-actions={(canApproveInline || canSnooze) || undefined}>
      <button type="button" className={css.need} onClick={() => { onOpen(need.id) }}>
        <SenderMark id={need.from.id} kind={need.from.kind} name={actorName} size={24} />
        <span className={`${css.ui} ${css.c1} ${css.trunc} ${css.grow}`}>
          <EntityRichText text={title} interactive={false} />
        </span>
        <span className={`${css.caption} ${css.c3} ${css.needMeta}`}>
          {t(kindKey(need.kind))} · {agoText(t, need.at, now)}
        </span>
        {need.risk !== undefined && need.risk !== 'low' && (
          <span className={css.st} data-v={RISK_TONE[need.risk]}>{t(`risk.${need.risk}`)}</span>
        )}
      </button>
      {(canApproveInline || canSnooze) && (
        <span className={css.rowAct}>
          {canApproveInline && (
            <>
              <Button size="xs" variant="secondary" onClick={() => { onAllow(need) }}>{t('needs.allow')}</Button>
              <kit.IconButton icon={IconCloseOutlineRegular} label={t('needs.deny')} size="xs" onClick={() => { onDeny(need) }} />
            </>
          )}
          {!canApproveInline && canSnooze && (
            <kit.IconButton icon={IconAlarmClockOutlineRegular} label={t('needs.later')} size="xs" onClick={() => { onLater(need) }} />
          )}
        </span>
      )}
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
  readonly menu?: kit.MenuEntry[] | undefined
  /** Why this member cannot change the task; the checkbox is then off. */
  readonly locked?: string | undefined
}

/**
 * Render one due task or block entry of Today's agenda list.
 * @param props - row, copy, reading time, and task mutation handlers.
 * @returns the listitem row.
 */
export function AgendaItem({ t, row, now, onToggle, menu, locked }: AgendaItemProps): ReactNode {
  const status = row.running ? 'running' : row.done ? 'done' : undefined
  const showCheckbox = row.type === 'task' && !row.running && onToggle !== undefined
  const hasMenu = menu !== undefined && menu.length > 0
  return (
    <div className={css.today} role="listitem" data-status={status}
      data-has-menu={hasMenu ? '' : undefined}
      data-has-check={showCheckbox ? '' : undefined}>
      <span className={`${css.time} ${css.uiReg} ${css.tnum}`}>{timeText(t, row, now)}</span>
      <kit.PersonAvatar id={row.who?.id} kind={row.who?.kind ?? 'human'} name={row.who?.name ?? '?'} size={20} />
      <span className={css.col} style={{ flex: 1 }}>
        <span className={`${css.ui} ${css.c1} ${css.trunc} ${css.title}`}>{row.title}</span>
        <span className={`${css.caption} ${css.c3} ${css.trunc}`}>{sourceText(t, row)}</span>
      </span>
      {row.running && <span className={css.st} data-v="info">{t('today.running')}</span>}
      {showCheckbox && (
        <button type="button" className={css.chk} role="checkbox" aria-checked={row.done}
          aria-label={row.done ? t('task.reopen') : t('task.markDone')} onClick={onToggle} disabled={locked !== undefined} title={locked}>
          {row.done && <IconCheckOutlineRegular size={12} />}
        </button>
      )}
      {!showCheckbox && row.done && !row.running && <IconCheckOutlineMedium size={14} className={css.doneMark} />}
      {menu !== undefined && menu.length > 0 && (
        <span className={css.todayMenu}>
          <kit.Menu width={220} align="end" label={t('task.more')} items={menu}
            trigger={({ ref, onClick }) => <kit.IconButton ref={ref} icon={IconEllipsisOutlineRegular} size="xs" label={t('task.more')} onClick={onClick} />} />
        </span>
      )}
    </div>
  )
}
