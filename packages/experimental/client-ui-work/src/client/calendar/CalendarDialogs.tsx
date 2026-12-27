/**
 * Secondary modals and Task Peek panel mounted by CalendarPage: Task side peek, EventPopover,
 * CalendarBlockDialog, Delete/Cancel Task dialogs, ICS import/export, Milestones, Activity, Labels, and New Task.
 */

import { kit } from '@moonweaveai/orsus-client-ui-primitives'
import { ActivityDialog } from '../projects/Activity.tsx'
import { CancelTaskDialog, MilestonesDialog } from '../projects/Dialogs.tsx'
import { DeleteTaskDialog, NewTaskDialog, taskDrawerMenuItems } from '../projects/Flows.tsx'
import { ManageLabelsDialog } from '../projects/ManageLabels.tsx'
import { Peek } from '../projects/Peek.tsx'
import {
  actions, useDo, useName, usePersonOf, useT, useWork,
  type Block, type Id, type Task,
} from '../projects/model.tsx'
import { ProjectPeekSlot } from '../projects/Workspace.tsx'
import sharedCss from '../projects/projects.module.css'
import { CalendarBlockDialog } from './CalendarBlockDialog.tsx'
import { EventPopover, type PopoverTarget } from './EventPopover.tsx'
import { IcsDialog } from './Ics.tsx'

/** Props of {@link CalendarOverlays}. */
export interface CalendarOverlaysProps {
  readonly useShared: boolean
  readonly cursor: number
  readonly nowHour: number
  readonly soleProject: Id | undefined
  readonly tasks: readonly Task[]
  readonly allBlocks: readonly Block[]
  readonly peekId: string | null
  readonly popover: PopoverTarget | null
  readonly editBlock: Block | null
  /** Day of the occurrence of `editBlock` the member opened. */
  readonly editDay?: number | undefined
  readonly del: string[] | null
  readonly cancel: string[] | null
  readonly more: null | 'ics' | 'task' | 'milestones' | 'activity' | 'labels'
  readonly msProject: Id
  readonly openDoc?: ((ref: string) => void) | undefined
  readonly onSetPeekId: (id: string | null) => void
  readonly onSetPopover: (target: PopoverTarget | null) => void
  readonly onSetEditBlock: (block: Block | null, day?: number) => void
  readonly onSetDel: (ids: string[] | null) => void
  readonly onSetCancel: (ids: string[] | null) => void
  readonly onSetMore: (more: null | 'ics' | 'task' | 'milestones' | 'activity' | 'labels') => void
  readonly onSetMsProject: (projectId: Id) => void
  readonly onOpenDayView?: ((dayOff: number) => void) | undefined
  readonly onReserveTaskToday?: ((task: Task) => void) | undefined
}

/**
 * Render all overlays, side-peek drawers, and dialogs owned by CalendarPage.
 * @param props - active overlay states and state setters.
 * @returns fragment of active overlays and `useDo` binding confirmation dialog.
 */
export function CalendarOverlays({
  useShared, cursor, nowHour, soleProject, tasks, allBlocks, peekId, popover, editBlock, editDay,
  del, cancel, more, msProject, openDoc, onSetPeekId, onSetPopover, onSetEditBlock,
  onSetDel, onSetCancel, onSetMore, onSetMsProject, onOpenDayView, onReserveTaskToday,
}: CalendarOverlaysProps) {
  const t = useT(); const d = useDo(); const nm = useName(); const personOf = usePersonOf(); const work = useWork()
  const peeked = tasks.find(x => x.id === peekId)
  const blockExists = (id: string): boolean => allBlocks.some(b => b.id === id)

  const duplicateBlock = (b: Block): void => {
    void d.act(() => actions.createBlock({
      title: b.title[0], day: b.day + 1, from: b.from, to: b.to, who: b.who, kind: b.kind,
      ...(b.task === undefined ? {} : { task: b.task }),
    }), { ok: t('cal.duplicatedToTheNextDay') })
  }

  const deleteBlock = (gone: Block): void => {
    const ok = gone.repeat === undefined ? t('cal.timeBlockDeleted') : t('cal.seriesDeleted')
    void d.act(() => actions.deleteBlock({ id: gone.id }), { ok })
  }

  const peekPanel = (
    <kit.OverlayPanel
      className={sharedCss['pj-dockpeek']} open={peeked !== undefined}
      onClose={() => { onSetPeekId(null) }} dockKey="peek.calendar" label={t('taskDetails')}
    >
      {peeked !== undefined && (
        <Peek
          key={peeked.id} task={peeked} all={tasks} onPatch={p => d.patch(peeked.id, p)}
          onClose={() => { onSetPeekId(null) }} onOpen={onSetPeekId}
          menu={work.readOnly ? undefined : taskDrawerMenuItems(peeked, {
            dup: () => {
              void d.create(t('p1Copy', { p1: peeked.title[0] }), {
                project: peeked.project, status: peeked.status, assignee: peeked.assignee,
                labels: peeked.labels, prio: peeked.prio, due: peeked.due, start: peeked.start,
              }, { quiet: true })
            },
            cancel: () => { onSetCancel([peeked.id]) },
            archive: () => { void d.act(() => actions.archiveTask({ id: peeked.id }), { ok: t('taskArchived') }) },
            del: () => { onSetDel([peeked.id]) },
            patch: (p) => { void d.patch(peeked.id, p) },
          }, { t, personOf, labels: work.labels })}
          onManageLabels={() => { onSetMore('labels') }}
          onMilestones={() => { onSetMsProject(peeked.project); onSetMore('milestones') }}
          openDoc={openDoc}
        />
      )}
    </kit.OverlayPanel>
  )

  return (
    <>
      {useShared ? <ProjectPeekSlot>{peekPanel}</ProjectPeekSlot> : peekPanel}

      <EventPopover
        target={popover} allBlocks={allBlocks} tasks={tasks} nowHour={nowHour}
        onClose={() => { onSetPopover(null) }} onEdit={onSetEditBlock}
        onDuplicate={duplicateBlock} onDelete={deleteBlock} onOpenTask={onSetPeekId}
        onOpenMilestone={(pid) => { onSetMsProject(pid); onSetMore('milestones') }}
        onOpenProject={(pid) => {
          if (typeof window !== 'undefined') window.location.hash = `#/projects/project/${encodeURIComponent(pid)}`
        }}
        onOpenSchedule={(sid) => {
          if (typeof window !== 'undefined') window.location.hash = `#/automations/${encodeURIComponent(sid)}`
        }}
        onOpenDayView={onOpenDayView}
        onReserveTaskToday={onReserveTaskToday}
      />

      {!work.readOnly && editBlock !== null && (
        <CalendarBlockDialog
          block={editBlock} isNew={!blockExists(editBlock.id)} others={allBlocks} tasks={tasks} nowHour={nowHour}
          onClose={() => { onSetEditBlock(null) }}
          onSave={nb => blockExists(nb.id)
            ? d.act(() => actions.updateBlock({
              id: nb.id,
              patch: {
                title: nb.title[0], day: nb.day, from: nb.from, to: nb.to, who: nb.who,
                task: nb.task ?? null, kind: nb.kind, repeat: nb.repeat ?? null,
              },
            }), { ok: t('cal.timeBlockSaved') })
            : d.act(() => actions.createBlock({
              title: nb.title[0], day: nb.day, from: nb.from, to: nb.to, who: nb.who, kind: nb.kind,
              ...(nb.state === undefined ? {} : { state: nb.state }), ...(nb.task === undefined ? {} : { task: nb.task }),
              ...(nb.session === undefined ? {} : { session: nb.session }), ...(nb.repeat === undefined ? {} : { repeat: nb.repeat }),
            }), { ok: nb.kind === 'run' ? t('cal.runScheduledFor2', { p1: nm(personOf(nb.who)) }) : t('cal.timeBlockCreated') })}
          {...(blockExists(editBlock.id) ? { onDelete: () => { deleteBlock(editBlock) } } : {})}
          onDuplicate={duplicateBlock}
          occurrenceDay={editDay}
          {...(editBlock.task === undefined ? {} : { onOpenTask: () => { onSetPeekId(editBlock.task as string) } })}
        />
      )}

      {del !== null && (
        <DeleteTaskDialog
          tasks={tasks.filter(x => del.includes(x.id))}
          onClose={() => { onSetDel(null) }}
          onConfirm={() => {
            void d.remove(del)
            if (peekId !== null && del.includes(peekId)) onSetPeekId(null)
          }}
        />
      )}
      {cancel !== null && <CancelTaskDialog tasks={tasks.filter(x => cancel.includes(x.id))} onClose={() => { onSetCancel(null) }} />}
      {more === 'ics' && <IcsDialog onClose={() => { onSetMore(null) }} />}
      {more === 'milestones' && <MilestonesDialog project={msProject} onClose={() => { onSetMore(null) }} />}
      {more === 'activity' && <ActivityDialog onClose={() => { onSetMore(null) }} onOpenTask={onSetPeekId} />}
      {more === 'labels' && <ManageLabelsDialog onClose={() => { onSetMore(null) }} onShow={() => { work.openProjects?.() }} />}
      {more === 'task' && (
        <NewTaskDialog
          preset={{ due: cursor, ...(soleProject === undefined ? {} : { project: soleProject }) }}
          onClose={() => { onSetMore(null) }}
          onCreate={(title, def) => { void d.create(title, def, { onId: onSetPeekId }) }}
        />
      )}
      {d.node}
    </>
  )
}
