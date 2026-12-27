/**
 * Unified anchored preview card for every Calendar entry kind (focus/event block, agent run, planned schedule,
 * due/unscheduled task, and project milestone or phase): layer swatch, wrapping title, time, people (with agent
 * "for <member>" attribution), state, rich-text short summary (rendering entity links as chips), "Open" to the
 * full view, and quick actions.
 */

import { useRef, useState, type ReactNode } from 'react'
import {
  CalendarClock, Check, Clock, Copy, Diamond, Ellipsis, ExternalLink,
  Pencil, Play, RotateCcw, Square, Trash2, TriangleAlert, X,
} from 'lucide-react'
import { Button, ConfirmDialog, EntityRichText, IconButton, hueStyle, kit, type CategoryHue } from '@moonweaveai/orsus-client-ui-primitives'
import { statusLabel } from '../projects/cells.tsx'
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
import { LAYER_HUE, blockSubtaskProgress, effectiveBlockRunState } from './schedules.ts'
import { findOwnerConflicts, fmtHour, isEditableBlock } from './slots.ts'
import css from './calendar.module.css'

/** Target displayed by {@link EventPopover}. */
export type PopoverTarget = import('./TimeGridView.tsx').PopoverSelection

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
  readonly onOpenMilestone: (projectId: string) => void
  readonly onOpenProject?: ((projectId: string) => void) | undefined
  readonly onOpenSchedule?: ((scheduleId: string) => void) | undefined
  readonly onOpenDayView?: ((dayOff: number) => void) | undefined
  readonly onReserveTaskToday?: ((task: Task) => void) | undefined
}

interface UnifiedCardSpec {
  readonly hue: CategoryHue
  readonly title: string
  readonly timeText: string
  readonly peopleNode: ReactNode
  readonly stateNode: ReactNode
  readonly shortText?: string | undefined
  readonly warnText?: string | undefined
  readonly primaryAction: ReactNode
  readonly quickActions?: ReactNode | undefined
  readonly menuItems?: kit.MenuEntry[] | undefined
}

/**
 * Render the unified anchored preview card for any selected calendar entry.
 * @param props - selected target, siblings for conflict checks, and action callbacks.
 * @returns the portaled preview card or delete confirmation dialog.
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
  onOpenMilestone,
  onOpenProject,
  onOpenSchedule,
  onOpenDayView,
  onReserveTaskToday,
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

  const renderPeople = (
    primaryId: string | null | undefined,
    byId?: string,
    byAgent?: boolean,
    forMember?: string,
  ): ReactNode => {
    const primary = personOf(primaryId)
    const primaryLabel = primary === undefined ? t('entity.unassigned') : nm(primary)
    const creator = byId === undefined ? undefined : personOf(byId)
    const isAgentCreator = byAgent === true || creator?.kind === 'agent'
    const forId = forMember
    const forName = forId !== undefined && forId !== '' ? (nm(personOf(forId)) || forId) : undefined
    let secondary: string | undefined
    if (isAgentCreator) {
      const agentLabel = byAgent === true && creator?.kind !== 'agent' ? t('agent') : (nm(creator) || t('agent'))
      secondary = primaryId === byId && !byAgent
        ? (forName === undefined ? undefined : t('forMember', { name: forName }))
        : forName !== undefined
          ? `${t('cal.addedBy')}${agentLabel} · ${t('forMember', { name: forName })}`
          : `${t('cal.addedBy')}${agentLabel}`
    } else if (byId !== undefined && byId !== work.actor && byId !== primaryId) {
      secondary = `${t('cal.addedBy')}${nm(creator)}`
    }
    return (
      <>
        <Who id={primaryId ?? null} size={20} />
        <span className={css['popPersonName']}>{primaryLabel}</span>
        {secondary !== undefined && <span className={css['popSecondary']}>{secondary}</span>}
      </>
    )
  }

  const buildSpec = (): UnifiedCardSpec => {
    if (target.kind === 'task') {
      const { task } = target
      const title = l(task.title)
      const proj = work.projects.find(p => p.id === task.project)
      const subs = task.subs ?? []
      const doneSubs = subs.filter(s => s.done).length
      const hasBlock = allBlocks.some(b => b.task === task.id)
      const timeText = task.due !== null
        ? `${t('dueDate')} · ${formatDayLabel(task.due)}`
        : t('cal.unscheduled')
      const isDone = task.status === 'done'
      return {
        hue: LAYER_HUE.due,
        title,
        timeText,
        peopleNode: renderPeople(task.assignee, task.by, task.byAgent, task.forMember),
        stateNode: (
          <>
            <StatusIcon status={task.status} size={14} />
            <span>{statusLabel(t, task.status)}</span>
            {proj !== undefined && <span className={css['popSecondary']}>· {l(proj.name)}</span>}
            {subs.length > 0 && (
              <span className={css['popSecondary']}>
                · {t('entity.subtasksProgress', { done: doneSubs, total: subs.length })}
              </span>
            )}
          </>
        ),
        shortText: task.desc !== undefined && task.desc[0].trim() !== '' ? task.desc[0].trim() : undefined,
        primaryAction: (
          <Button variant="primary" size="xs" onClick={() => { onClose(); onOpenTask(task.id) }}>
            {t('entity.openFull')}
          </Button>
        ),
        quickActions: !work.readOnly ? (
          <>
            <Button
              variant="secondary"
              size="xs"
              icon={isDone ? <RotateCcw size={12} /> : <Check size={12} />}
              onClick={() => {
                void dx.patch(task.id, { status: isDone ? 'todo' : 'done' })
                onClose()
              }}
            >
              {t(isDone ? 'cal.reopenTask' : 'cal.markDone')}
            </Button>
            {!hasBlock && !isDone && onReserveTaskToday !== undefined && (
              <Button
                variant="ghost"
                size="xs"
                onClick={() => { onReserveTaskToday(task); onClose() }}
              >
                {t('cal.reserveTime')}
              </Button>
            )}
          </>
        ) : undefined,
      }
    }

    if (target.kind === 'milestone') {
      const proj = work.projects.find(p => p.id === target.projectId)
      const healthKey = proj?.health === 'off' ? 'health.off' : proj?.health === 'risk' ? 'health.risk' : 'health.on'
      const timeText = target.at !== undefined
        ? `${t('cal.milestones')} · ${formatDayLabel(target.at)}`
        : proj !== undefined
          ? `${t('cal.projectPhase')} · ${formatDayLabel(proj.due)}`
          : t('cal.milestones')
      return {
        hue: LAYER_HUE.milestone,
        title: target.title,
        timeText,
        peopleNode: renderPeople(proj?.lead ?? null, proj?.by, proj?.byAgent, proj?.forMember),
        stateNode: (
          <>
            <Diamond size={13} className={css['popStateIcon']} />
            <span>{t(healthKey)}</span>
            {proj !== undefined && <span className={css['popSecondary']}>· {l(proj.name)}</span>}
          </>
        ),
        shortText: proj?.description !== undefined && proj.description.trim() !== '' ? proj.description.trim() : undefined,
        primaryAction: (
          <Button
            variant="primary"
            size="xs"
            onClick={() => {
              onClose()
              if (target.at === undefined && onOpenProject !== undefined) onOpenProject(target.projectId)
              else onOpenMilestone(target.projectId)
            }}
          >
            {t('entity.openFull')}
          </Button>
        ),
        quickActions: (
          <>
            {target.at !== undefined && onOpenProject !== undefined && (
              <Button variant="ghost" size="xs" onClick={() => { onClose(); onOpenProject(target.projectId) }}>
                {t('cal.openProject')}
              </Button>
            )}
            {target.at === undefined && !work.readOnly && (
              <Button variant="ghost" size="xs" onClick={() => { onClose(); onOpenMilestone(target.projectId) }}>
                {t('milestones2')}
              </Button>
            )}
          </>
        ),
      }
    }

    if (target.kind === 'schedule') {
      const { schedule, extraRunsCount } = target
      const proj = schedule.project === undefined ? undefined : work.projects.find(p => p.id === schedule.project)
      const storedSched = work.schedules?.find(s => s.id === schedule.scheduleId)
      const isPaused = storedSched?.paused === true
      return {
        hue: LAYER_HUE.run,
        title: schedule.title,
        timeText: `${formatDayLabel(schedule.day)}, ${t('cal.timeRangeTo', { p1: fmtHour(schedule.from), p2: fmtHour(schedule.to) })} · ${schedule.every}`,
        peopleNode: renderPeople(schedule.owner),
        stateNode: (
          <>
            <CalendarClock size={13} className={css['popStateIcon']} />
            <span>{t(isPaused ? 'entity.paused' : 'entity.active')}</span>
            {proj !== undefined && <span className={css['popSecondary']}>· {l(proj.name)}</span>}
          </>
        ),
        shortText: schedule.instruction !== undefined && schedule.instruction.trim() !== '' ? schedule.instruction.trim() : undefined,
        primaryAction: (
          <Button
            variant="primary"
            size="xs"
            onClick={() => {
              onClose()
              if (onOpenSchedule !== undefined) onOpenSchedule(schedule.scheduleId)
              else if (onOpenDayView !== undefined) onOpenDayView(schedule.day)
            }}
          >
            {t('entity.openFull')}
          </Button>
        ),
        quickActions: (
          <>
            {!work.readOnly && (
              <Button
                variant="secondary"
                size="xs"
                icon={<Play size={12} />}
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
            )}
            {extraRunsCount !== undefined && extraRunsCount > 1 && onOpenDayView !== undefined && (
              <Button variant="ghost" size="xs" onClick={() => { onClose(); onOpenDayView(schedule.day) }}>
                {t('cal.viewDayRuns', { p1: extraRunsCount })}
              </Button>
            )}
          </>
        ),
      }
    }

    const { block, dayOff, extraRunsCount } = target
    const title = displayBlockTitle(block)
    const hue = LAYER_HUE[block.kind === 'run' ? 'run' : 'own']
    const editable = !work.readOnly && isEditableBlock(block)
    const runState = block.kind === 'run' ? (effectiveBlockRunState(block, work.runs) ?? 'planned') : undefined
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
    if (block.kind === 'run' && work.openTaskSession !== undefined && sessionId !== undefined) {
      menuItems.push({
        id: 'open-session',
        icon: ExternalLink,
        label: sessionTitle !== undefined ? `${t('cal.openSession')} · ${sessionTitle}` : t('cal.openSession'),
        onSelect: () => { openSession(); onClose() },
      })
    }
    if (editable) {
      menuItems.push({ id: 'edit', icon: Pencil, label: t('cal.editTimeBlock'), onSelect: () => { onEdit(block, dayOff); onClose() } })
      menuItems.push({ id: 'duplicate', icon: Copy, label: t('cal.duplicateToNextDay'), onSelect: () => { onDuplicate({ ...block, day: dayOff }); onClose() } })
      menuItems.push({
        id: 'delete',
        icon: Trash2,
        danger: true,
        label: block.repeat === undefined ? t('cal.delete') : t('cal.deleteSeries'),
        onSelect: () => { setConfirmDelete(block) },
      })
    }

    const runSummary = matchedRun?.result?.summary?.trim()
    const taskDesc = linkedTask?.desc?.[0]?.trim()
    const fallbackRunText = block.kind === 'run'
      ? (history
        ? (runState === 'running'
          ? t('cal.isRunningNowThisBlock', { p1: nm(owner) })
          : runState === 'stopped'
            ? t('cal.thisRecordsAStoppedRun')
            : t('cal.thisRecordsAFinishedRun'))
        : (passed ? undefined : t('cal.runStartsByItself', { p1: fmtHour(block.from) })))
      : undefined
    const shortText = (runSummary !== undefined && runSummary !== '' ? runSummary : undefined)
      ?? (taskDesc !== undefined && taskDesc !== '' ? taskDesc : undefined)
      ?? fallbackRunText

    const stateLabel = block.kind === 'run' && runState !== undefined
      ? t(`entity.runStatus.${runState}`)
      : block.state !== undefined
        ? t(`entity.blockState.${block.state}`)
        : t(block.kind === 'meeting' ? 'cal.event' : 'cal.focus2')

    const handlePrimaryOpen = (): void => {
      if (block.kind === 'run' && sessionId !== undefined && work.openTaskSession !== undefined) {
        openSession()
        onClose()
        return
      }
      if (linkedTask !== undefined && work.readOnly) {
        onOpenTask(linkedTask.id)
        onClose()
        return
      }
      if (!work.readOnly) {
        onEdit(block, dayOff)
        onClose()
        return
      }
      if (linkedTask !== undefined) {
        onOpenTask(linkedTask.id)
        onClose()
      }
    }

    return {
      hue,
      title,
      timeText: `${formatDayLabel(dayOff)}, ${t('cal.timeRangeTo', { p1: fmtHour(block.from), p2: fmtHour(block.to) })}${repeatText}`,
      peopleNode: renderPeople(block.who, block.by, block.byAgent, block.forMember),
      stateNode: (
        <>
          <span className={css['popStateDot']} data-state={runState ?? block.state ?? 'planned'} aria-hidden="true" />
          <span>{stateLabel}</span>
          {linkedTask !== undefined && <span className={css['popSecondary']}>· {l(linkedTask.title)}</span>}
          {subProgress !== undefined && (
            <span className={css['popSecondary']}>
              · {t('entity.subtasksProgress', { done: subProgress.done, total: subProgress.total })}
            </span>
          )}
        </>
      ),
      shortText,
      warnText: conflicts[0] !== undefined
        ? t('cal.conflictWith', { p1: displayBlockTitle(conflicts[0]) })
        : (block.kind === 'run' && !history && passed ? t('cal.runDidNotStart') : undefined),
      primaryAction: (
        <Button variant="primary" size="xs" onClick={handlePrimaryOpen}>
          {t('entity.openFull')}
        </Button>
      ),
      quickActions: (
        <>
          {block.kind === 'run' && sessionId === undefined && !history && !work.readOnly && work.openTaskSession !== undefined && (
            <Button variant="secondary" size="xs" icon={<Play size={12} />} disabled={runningNow} onClick={startPlannedRun}>
              {t('cal.runNow')}
            </Button>
          )}
          {block.kind === 'run' && runState === 'running' && block.run !== undefined && !work.readOnly && (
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
          {linkedTask !== undefined && (
            <Button variant="ghost" size="xs" onClick={() => { onOpenTask(linkedTask.id); onClose() }}>
              {t('cal.openTask')}
            </Button>
          )}
          {editable && (
            <Button variant="ghost" size="xs" onClick={() => { onEdit(block, dayOff); onClose() }}>
              {t('cal.editTimeBlock')}
            </Button>
          )}
          {extraRunsCount !== undefined && extraRunsCount > 1 && onOpenDayView !== undefined && (
            <Button variant="ghost" size="xs" onClick={() => { onClose(); onOpenDayView(dayOff) }}>
              {t('cal.viewDayRuns', { p1: extraRunsCount })}
            </Button>
          )}
        </>
      ),
      menuItems,
    }
  }

  const spec = buildSpec()

  return (
    <kit.Popover anchor={anchorRef} open onClose={onClose} role="presentation" width={332}>
      <div className={css['popoverCard']} role="dialog" aria-label={spec.title}>
        <div className={css['popHead']}>
          <span className={css['popSwatch']} style={hueStyle(spec.hue)} aria-hidden="true" />
          <span className={css['popTitle']}>{spec.title}</span>
          {spec.menuItems !== undefined && spec.menuItems.length > 0 && (
            <kit.Menu
              align="end"
              label={t('cal.blockActions')}
              items={spec.menuItems}
              trigger={({ ref, onClick, open }) => (
                <IconButton ref={ref} aria-expanded={open} icon={Ellipsis} size="xs" label={t('cal.blockActions')} onClick={onClick} />
              )}
            />
          )}
          <IconButton icon={X} size="xs" label={t('cal.close')} onClick={onClose} />
        </div>

        <div className={css['popMetaRow']}>
          <Clock size={13} className={css['popStateIcon']} aria-hidden="true" />
          <span className={css['popSub']}>{spec.timeText}</span>
        </div>

        <div className={css['popMetaRow']}>
          {spec.peopleNode}
        </div>

        <div className={css['popMetaRow']}>
          {spec.stateNode}
        </div>

        {spec.shortText !== undefined && spec.shortText !== '' && (
          <div className={css['popShortText']}>
            <EntityRichText text={spec.shortText} />
          </div>
        )}

        {spec.warnText !== undefined && (
          <div className={css['popNote']} data-tone="warn">
            <TriangleAlert size={14} className={css['popStateIcon']} />
            <span>{spec.warnText}</span>
          </div>
        )}

        <div className={css['popActions']}>
          {spec.primaryAction}
          {spec.quickActions}
        </div>
      </div>
    </kit.Popover>
  )
}
