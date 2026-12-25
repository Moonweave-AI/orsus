/**
 * Anchored floating popover for an event block, agent run, or planned `schedule` automation occurrence,
 * exposing every block and run action of today (edit, open task, open/start/stop session, duplicate, delete).
 */

import { useRef, useState } from 'react'
import { Copy, Ellipsis, ExternalLink, FileText, Pencil, Play, Square, Trash2, TriangleAlert, X } from 'lucide-react'
import { Button, ConfirmDialog, IconButton, hueStyle, kit } from '@moonweaveai/orsus-client-ui-primitives'
import { StatusIcon, Who } from '../projects/parts.tsx'
import {
  actions,
  displayBlockTitle,
  useDo,
  useFmtDate,
  useL,
  useName,
  usePersonOf,
  useT,
  useWork,
  type Block,
  type Task,
} from '../projects/model.tsx'
import { blockCategoryHue, blockSubtaskProgress, effectiveBlockRunState, type PlannedScheduleRun } from './schedules.ts'
import { findOwnerConflicts, fmtHour, isEditableBlock } from './slots.ts'
import css from './calendar.module.css'

/** Target displayed by {@link EventPopover}. */
export type PopoverTarget =
  | { readonly kind: 'block'; readonly block: Block; readonly dayOff: number; readonly anchor: HTMLElement }
  | { readonly kind: 'schedule'; readonly schedule: PlannedScheduleRun; readonly anchor: HTMLElement }

/** Props of {@link EventPopover}. */
export interface EventPopoverProps {
  readonly target: PopoverTarget | null
  readonly allBlocks: readonly Block[]
  readonly tasks: readonly Task[]
  readonly nowHour: number
  readonly onClose: () => void
  /** Edit the stored block; `day` is the clicked occurrence. */
  readonly onEdit: (block: Block, day: number) => void
  /** Copy the clicked occurrence; `block.day` is that occurrence's day. */
  readonly onDuplicate: (block: Block) => void
  readonly onDelete: (block: Block) => void
  readonly onOpenTask: (taskId: string) => void
}

/**
 * Render the anchored EventPopover for a selected calendar block or planned automation run.
 * @param props - selected target, siblings for conflict checks, and action callbacks.
 * @returns the portaled popover or confirmation dialog.
 */
export function EventPopover({
  target,
  allBlocks,
  tasks,
  nowHour,
  onClose,
  onEdit,
  onDuplicate,
  onDelete,
  onOpenTask,
}: EventPopoverProps) {
  const t = useT()
  const l = useL()
  const work = useWork()
  const fmtDate = useFmtDate()
  const nm = useName()
  const personOf = usePersonOf()
  const dx = useDo()
  const [confirmDelete, setConfirmDelete] = useState<Block | null>(null)
  const [runningNow, setRunningNow] = useState(false)
  const anchorRef = useRef<HTMLElement | null>(null)
  anchorRef.current = target?.anchor ?? null

  if (confirmDelete !== null) {
    const isSeries = confirmDelete.repeat !== undefined
    return (
      <ConfirmDialog
        title={isSeries ? t('cal.deleteSeriesTitle') : t('cal.deleteBlockTitle')}
        confirmLabel={isSeries ? t('cal.deleteSeries') : t('cal.delete')}
        cancelLabel={t('cal.cancel')}
        closeLabel={t('cal.close')}
        onClose={() => { setConfirmDelete(null) }}
        onConfirm={() => {
          const gone = confirmDelete
          setConfirmDelete(null)
          onDelete(gone)
          onClose()
        }}
      >
        {t(isSeries ? 'cal.deleteSeriesBody' : 'cal.deleteBlockBody', { p1: displayBlockTitle(confirmDelete) })}
      </ConfirmDialog>
    )
  }

  if (target === null) return null

  const formatDayLabel = (off: number): string =>
    off === 0 ? t('cal.today') : fmtDate(off, { weekday: 'short', month: 'short', day: 'numeric' })

  if (target.kind === 'schedule') {
    const { schedule } = target
    const ownerPerson = personOf(schedule.owner)
    const proj = schedule.project === undefined ? undefined : work.projects.find(p => p.id === schedule.project)
    return (
      <kit.Popover anchor={anchorRef} open onClose={onClose} role="presentation" width={328}>
        <div className={css['popoverCard']} role="dialog" aria-label={schedule.title}>
          <div className={css['popHead']}>
            <Who id={schedule.owner} size={22} />
            <span className={css['popTitle']}>{schedule.title}</span>
            <IconButton icon={X} size="xs" label={t('cal.close')} onClick={onClose} />
          </div>
          <div className={css['popSub']}>
            {formatDayLabel(schedule.day)}
            {', '}
            {t('cal.timeRangeTo', { p1: fmtHour(schedule.from), p2: fmtHour(schedule.to) })}
            {' · '}
            {schedule.every}
          </div>
          <div className={css['popRow']}>
            <span style={{ color: 'var(--dsw-text-2)' }}>{nm(ownerPerson)}</span>
            {proj !== undefined && <span style={{ color: 'var(--dsw-text-3)' }}>· {l(proj.name)}</span>}
          </div>
          {schedule.instruction !== undefined && schedule.instruction.trim() !== '' && (
            <div className={css['popNote']}>{schedule.instruction}</div>
          )}
          {!work.readOnly && (
            <div className={css['popActions']}>
              <Button
                variant="primary"
                size="sm"
                icon={<Play size={14} />}
                disabled={runningNow}
                onClick={() => {
                  setRunningNow(true)
                  void dx.act(() => ({ action: 'runNow', input: { kind: 'schedule', id: schedule.scheduleId } }), {
                    ok: t('cal.scheduleTriggered'),
                    onOk: () => { onClose() },
                  }).finally(() => { setRunningNow(false) })
                }}
              >
                {t('cal.runNow')}
              </Button>
            </div>
          )}
        </div>
      </kit.Popover>
    )
  }

  const { block, dayOff } = target
  const title = displayBlockTitle(block)
  const hue = blockCategoryHue(block, work.projects, tasks)
  const editable = !work.readOnly && isEditableBlock(block)
  const runState = block.kind === 'run' ? effectiveBlockRunState(block, work.runs) : undefined
  const history = block.kind === 'run' && (runState === 'running' || runState === 'done' || runState === 'stopped')
  const owner = personOf(block.who)
  const linkedTask = block.task === undefined ? undefined : tasks.find(item => item.id === block.task)
  const matchedRun = block.run === undefined ? undefined : work.runs.find(item => item.id === block.run)
  const sessionId = block.session ?? matchedRun?.session ?? linkedTask?.sessionId
  const sessionTitle = block.sessionTitle ?? matchedRun?.sessionTitle
  const subProgress = block.kind === 'run' ? blockSubtaskProgress(block, tasks) : undefined
  const passed = dayOff < 0 || (dayOff === 0 && block.from < nowHour)
  const conflicts = findOwnerConflicts(block, allBlocks, dayOff, work.today)
  const repeatText = block.repeat === 'weekly'
    ? ` · ${t('cal.everyWeekday', { p1: fmtDate(dayOff, { weekday: 'long' }) })}`
    : block.repeat === 'weekdays'
      ? ` · ${t('cal.everyWorkday')}`
      : ''

  const openSession = (overrides?: { readonly runId?: string | undefined; readonly sessionId?: string | undefined }): void => {
    void work.openTaskSession?.({
      ...(block.who === null ? {} : { agent: block.who }),
      task: block.task ?? '',
      project: block.project ?? linkedTask?.project ?? '',
      title,
      blockId: block.id,
      ...(overrides?.runId !== undefined ? { runId: overrides.runId } : block.run === undefined ? {} : { runId: block.run }),
      ...(overrides?.sessionId !== undefined ? { sessionId: overrides.sessionId } : sessionId === undefined ? {} : { sessionId }),
    })
  }

  const startPlannedRun = (): void => {
    setRunningNow(true)
    void (async () => {
      try {
        const started = await dx.act(() => actions.startRun({ block: block.id }), { ok: t('runStarted') })
        if (!started.ok) return
        const val = started.value
        const runId = val !== null && typeof val === 'object' && 'id' in val && typeof (val as { id?: unknown }).id === 'string'
          ? (val as { id: string }).id
          : undefined
        const sesId = val !== null && typeof val === 'object' && 'session' in val && typeof (val as { session?: unknown }).session === 'string'
          ? (val as { session: string }).session
          : undefined
        openSession({ runId, sessionId: sesId })
        onClose()
      } finally {
        setRunningNow(false)
      }
    })()
  }

  const menuItems: kit.MenuEntry[] = []
  if (linkedTask !== undefined) {
    menuItems.push({ id: 'open-task', icon: ExternalLink, label: t('cal.openTask'), onSelect: () => { onOpenTask(linkedTask.id); onClose() } })
  }
  if (block.kind === 'run' && work.openTaskSession !== undefined) {
    if (sessionId !== undefined) {
      menuItems.push({
        id: 'open-session',
        icon: ExternalLink,
        label: sessionTitle !== undefined ? `${t('cal.openSession')} · ${sessionTitle}` : t('cal.openSession'),
        onSelect: () => { openSession(); onClose() },
      })
    } else if (!history && !work.readOnly) {
      menuItems.push({ id: 'run-now', icon: Play, label: t('cal.runNowAndOpenSession'), disabled: runningNow, onSelect: startPlannedRun })
    }
  }
  if (editable) {
    menuItems.push({ id: 'duplicate', icon: Copy, label: t('cal.duplicateToNextDay'), onSelect: () => { onDuplicate({ ...block, day: dayOff }); onClose() } })
    menuItems.push({
      id: 'delete',
      icon: Trash2,
      danger: true,
      label: block.repeat === undefined ? t('cal.delete') : t('cal.deleteSeries'),
      onSelect: () => { setConfirmDelete(block) },
    })
  }

  return (
    <kit.Popover anchor={anchorRef} open onClose={onClose} role="presentation" width={328}>
      <div className={css['popoverCard']} role="dialog" aria-label={title}>
        <div className={css['popHead']}>
          {block.kind === 'run' ? <Who id={block.who} size={22} /> : <span className={css['popSwatch']} style={hueStyle(hue)} />}
          <span className={css['popTitle']}>{title}</span>
          {!work.readOnly && (
            <IconButton icon={Pencil} size="xs" label={t('cal.editTimeBlock')} onClick={() => { onEdit(block, dayOff); onClose() }} />
          )}
          {menuItems.length > 0 && (
            <kit.Menu
              align="end"
              label={t('cal.blockActions')}
              items={menuItems}
              trigger={({ ref, onClick }) => <IconButton ref={ref} icon={Ellipsis} size="xs" label={t('cal.blockActions')} onClick={onClick} />}
            />
          )}
          <IconButton icon={X} size="xs" label={t('cal.close')} onClick={onClose} />
        </div>

        <div className={css['popSub']}>
          {formatDayLabel(dayOff)}
          {', '}
          {t('cal.timeRangeTo', { p1: fmtHour(block.from), p2: fmtHour(block.to) })}
          {repeatText}
        </div>

        <div className={css['popRow']}>
          {owner !== undefined && (
            <>
              {block.kind !== 'run' && <Who id={block.who} size={22} />}
              <span className={css['trunc']} style={{ color: 'var(--dsw-text-2)' }}>{nm(owner)}</span>
            </>
          )}
          {block.by !== undefined && block.by !== work.actor && block.by !== block.who && (
            <span className={css['trunc']} style={{ color: 'var(--dsw-text-3)', fontSize: 'var(--dsw-font-size-12)' }}>
              {t('cal.addedBy')}{nm(personOf(block.by))}
            </span>
          )}
          <span className={css['barSpacer']} />
          {block.kind === 'run' && sessionId !== undefined && work.openTaskSession !== undefined && (
            <Button variant="primary" size="xs" icon={<ExternalLink size={14} />} onClick={() => { openSession(); onClose() }}>
              {sessionTitle !== undefined ? `${t('cal.openSession')} · ${sessionTitle}` : t('cal.openSession')}
            </Button>
          )}
          {block.kind === 'run' && sessionId === undefined && !history && !work.readOnly && work.openTaskSession !== undefined && (
            <Button variant="primary" size="xs" icon={<Play size={14} />} disabled={runningNow} onClick={startPlannedRun}>
              {t('cal.runNowAndOpenSession')}
            </Button>
          )}
        </div>

        {linkedTask !== undefined && (
          <button
            type="button"
            className={css['popLinkRow']}
            onClick={() => { onOpenTask(linkedTask.id); onClose() }}
          >
            <StatusIcon status={linkedTask.status} size={14} />
            <span className={css['trunc']}>{l(linkedTask.title)}</span>
          </button>
        )}

        {linkedTask === undefined && sessionTitle !== undefined && work.openTaskSession !== undefined && (
          <button
            type="button"
            className={css['popLinkRow']}
            onClick={() => { openSession(); onClose() }}
          >
            <FileText size={14} />
            <span className={css['trunc']}>{sessionTitle}</span>
          </button>
        )}

        {conflicts[0] !== undefined && (
          <div className={css['popNote']} data-tone="warn">
            <TriangleAlert size={14} />
            <span className={css['trunc']}>{t('cal.conflictWith', { p1: displayBlockTitle(conflicts[0]) })}</span>
          </div>
        )}

        {block.kind === 'run' && !history && (
          <div className={css['popNote']} data-tone={passed ? 'warn' : undefined}>
            {passed ? <TriangleAlert size={14} /> : <Play size={14} />}
            <span>{passed ? t('cal.runDidNotStart') : t('cal.runStartsByItself', { p1: fmtHour(block.from) })}</span>
          </div>
        )}

        {block.kind === 'run' && history && (
          <div className={css['popNote']}>
            <Who id={block.who} size={18} />
            <span className={css['trunc']}>
              {runState === 'running'
                ? t('cal.isRunningNowThisBlock', { p1: nm(owner) })
                : runState === 'stopped'
                  ? t('cal.thisRecordsAStoppedRun')
                  : t('cal.thisRecordsAFinishedRun')}
              {subProgress !== undefined && ` (${t('entity.subtasksProgress', { done: subProgress.done, total: subProgress.total })})`}
            </span>
            {runState === 'running' && block.run !== undefined && !work.readOnly && (
              <Button
                size="xs"
                variant="secondary"
                icon={<Square size={12} />}
                onClick={() => {
                  void dx.act(() => actions.stopRun({ id: block.run }), { ok: t('runStoppedToast'), onOk: onClose })
                }}
              >
                {t('cal.stopRun')}
              </Button>
            )}
          </div>
        )}
      </div>
    </kit.Popover>
  )
}
