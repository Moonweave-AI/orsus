/**
 * Project page (`#/projects/project/<id>`) and narrow container view:
 * header, editable title & description, top progress Figure with recorded 7-day ChangeChip and TrendChart
 * (0, 50, 100% scale), SplitBar of tasks by state, RankBars of top finishers, milestones, Next up tasks,
 * and {@link ProjectSidebar}.
 */

import { useEffect, useMemo, useState } from 'react'
import { CircleAlert, Diamond, ListChecks, Pencil, Play, Share2, TrendingUp, Users } from 'lucide-react'
import {
  Button,
  ChangeChip,
  ConfirmDialog,
  EntityRichText,
  Figure,
  RankBars,
  SplitBar,
  StatusChip,
  TrayCard,
  TrendChart,
  hueStyle,
  kit,
  type RankRow,
  type SharePart, formatUiPrimitiveText,
} from '@moonweaveai/orsus-client-ui-primitives'
import { useDueText } from './cells.tsx'
import { G } from './icons.tsx'
import {
  actions,
  primitiveLocaleHint,
  useDo,
  useFmtDate,
  useName,
  usePersonOf,
  useT,
  useWork,
  type Project,
  type Status,
  type Task,
} from './model.tsx'
import { projectIcon, StatusIcon, Who } from './parts.tsx'
import {
  computeProjectProgressCurve,
  projectWeekChange,
  rankProjectFinishers,
  startedRunIds,
  summarizeProject,
} from './project-helpers.ts'
import { ActorName } from './Activity.tsx'
import { ProjectSidebar } from './ProjectSidebar.tsx'
import { ProjectToolbar, useProjectWorkspace } from './Workspace.tsx'
import css from './projects.module.css'

const { cx } = kit

const PROJECT_SCALE = [
  { at: 0, label: '0%' },
  { at: 0.5, label: '50%' },
  { at: 1, label: '100%' },
] as const

const STATE_ORDER: readonly Exclude<Status, 'canceled'>[] = ['done', 'review', 'progress', 'todo', 'backlog']

/** Props of {@link ProjectPeek}. */
export interface ProjectPeekProps {
  /** Project being inspected. */
  readonly project: Project
  /** All non-trashed work tasks, filtered for this project via `isActiveWorkTask`. */
  readonly tasks: readonly Task[]
  /** Closes the project page or narrow container. */
  readonly onClose: () => void
  /** Moves to the next (`1`) or previous (`-1`) project. */
  readonly onNav: (dir: 1 | -1) => void
  /** Jumps to the Tasks tab filtered to this project. */
  readonly onViewTasks: (project: Project) => void
  /** Opens a specific task from the Next up list. */
  readonly onOpenTask: (taskId: string) => void
  /** Opens full project settings dialog. */
  readonly onEdit: (project: Project) => void
  /** Opens milestones dialog for this project. */
  readonly onMilestones: (project: Project) => void
  /** Optional handler opening New Task pre-scoped to this project. */
  readonly onNewTask?: ((project: Project) => void) | undefined
  /** Optional workspace document opener. */
  readonly openDoc?: ((ref: string) => void) | undefined
  /** Presentation host: `'page'` (default inside Projects workspace) or `'drawer'` in a narrow side container. */
  readonly mode?: 'page' | 'drawer' | undefined
  /** True when the viewer cannot mutate the project. */
  readonly ro?: boolean | undefined
}

/**
 * Render the Project page (or narrow drawer container using the same component tree and container queries).
 * @param props - project record, tasks, navigation callbacks, and read-only state.
 * @returns the full project page or narrow peek frame.
 */
export function ProjectPeek({
  project,
  tasks,
  onClose,
  onNav,
  onViewTasks,
  onOpenTask,
  onEdit,
  onMilestones,
  onNewTask,
  openDoc,
  mode = 'page',
  ro = false,
}: ProjectPeekProps) {
  const t = useT()
  const work = useWork()
  const d = useDo()
  const fmt = useFmtDate()
  const dueText = useDueText()
  const name = useName()
  const personOf = usePersonOf()
  const push = kit.useLabToast()
  const ws = useProjectWorkspace()
  const isFullPage = mode === 'page' && ws !== null

  const [confirmDelete, setConfirmDelete] = useState(false)
  const [editingDesc, setEditingDesc] = useState(false)

  useEffect(() => {
    if (!isFullPage) return undefined
    const onKey = (event: KeyboardEvent): void => {
      const el = event.target instanceof Element ? event.target : null
      const htmlEl = event.target instanceof HTMLElement ? event.target : null
      if (
        event.key !== 'Escape'
        || confirmDelete
        || document.querySelector('[role="dialog"],[data-popover-portal]') !== null
        || (htmlEl !== null && htmlEl.isContentEditable)
        || (el !== null && el.closest('input,textarea,select,[contenteditable]') !== null)
      ) return
      event.preventDefault()
      onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => { window.removeEventListener('keydown', onKey) }
  }, [isFullPage, confirmDelete, onClose])

  const summary = useMemo(
    () => summarizeProject(project, {
      tasks,
      milestones: work.milestones,
      runs: work.runs,
      approvals: work.approvals,
      personOf,
      personName: name,
      fmt,
      today: work.today,
      t,
    }),
    [project, tasks, work.milestones, work.runs, work.approvals, personOf, name, fmt, work.today, t],
  )

  const curve = useMemo(
    () => computeProjectProgressCurve(summary, work.runs, work.today, fmt, t),
    [summary, work.runs, work.today, fmt, t],
  )

  const amountFmt = useMemo(() => new Intl.NumberFormat(work.locale), [work.locale])
  const shareFmt = useMemo(
    () => new Intl.NumberFormat(work.locale, { style: 'percent', maximumFractionDigits: 0 }),
    [work.locale],
  )
  const weekChange = projectWeekChange(summary.weekPoints, t)

  const stateParts = useMemo((): readonly SharePart[] => {
    const out: SharePart[] = []
    for (const status of STATE_ORDER) {
      const count = summary.activeTasks.filter(item => item.status === status).length
      if (count > 0) {
        out.push({
          id: status,
          name: t(`status.${status}`),
          value: count,
          text: amountFmt.format(count),
        })
      }
    }
    return out
  }, [summary.activeTasks, amountFmt, t])

  const finisherRows = useMemo((): readonly RankRow[] => (
    rankProjectFinishers(summary.activeTasks, work.runs)
      .slice(0, 6)
      .map(entry => ({
        id: entry.personId,
        mark: <Who id={entry.personId} size={18} />,
        name: name(personOf(entry.personId)) || formatUiPrimitiveText('gone.person', undefined, primitiveLocaleHint(work.locale)),
        value: entry.count,
        text: amountFmt.format(entry.count),
      }))
  ), [summary.activeTasks, work.runs, name, personOf, amountFmt, work.locale])

  const archived = project.status === 'archived'
  const Icon = projectIcon(project.id)

  const blocksCountById = useMemo(() => {
    const counts = new Map<string, number>()
    for (const item of summary.activeTasks) {
      if (item.status === 'done') continue
      for (const blockerId of item.blockedBy ?? []) {
        counts.set(blockerId, (counts.get(blockerId) ?? 0) + 1)
      }
    }
    return counts
  }, [summary.activeTasks])

  const orderedTasks = useMemo(() => {
    const rank = (item: Task): number => {
      if (item.status === 'done') return 4
      if ((blocksCountById.get(item.id) ?? 0) > 0) return 0
      if (item.blocked === true) return 1
      if (item.status === 'progress' || item.status === 'review') return 2
      return 3
    }
    return [...summary.activeTasks]
      .sort((a, b) => (
        rank(a) - rank(b)
        || (a.prio === 0 ? 5 : a.prio) - (b.prio === 0 ? 5 : b.prio)
        || (a.due ?? 9999) - (b.due ?? 9999)
      ))
      .slice(0, 10)
  }, [summary.activeTasks, blocksCountById])

  const openTaskCount = summary.totalCount - summary.doneCount

  const copyLink = (): void => {
    void navigator.clipboard.writeText(`#/projects/project/${project.id}`)
    push({ v: 'success', title: t('linkCopied') })
  }

  const updateProject = (patch: Record<string, unknown>): void => {
    if (ro) return
    void d.act(() => actions.updateProject({ id: project.id, patch }), { ok: t('projectUpdated') })
  }

  const projectAgent = useMemo(() => {
    const lead = personOf(project.lead)
    if (lead?.kind === 'agent' && lead.status === 'active') return lead
    for (const memberId of project.members) {
      const member = personOf(memberId)
      if (member?.kind === 'agent' && member.status === 'active') return member
    }
    return work.people.find(person => person.kind === 'agent' && person.status === 'active')
  }, [project.lead, project.members, personOf, work.people])

  const projectLevelRuns = useMemo(
    () => work.runs
      .filter(run => run.project === project.id && run.task === undefined)
      .toSorted((a, b) => b.startedAt - a.startedAt),
    [work.runs, project.id],
  )
  const activeProjectRun = projectLevelRuns.find(run => run.status === 'running')
  const latestProjectRun = projectLevelRuns[0]
  const projectSessionId = activeProjectRun?.session ?? latestProjectRun?.session
  const shownProjectRunId = activeProjectRun?.id ?? latestProjectRun?.id

  const openProjectSession = (): void => {
    if (projectSessionId === undefined || work.openTaskSession === undefined) return
    void work.openTaskSession({
      ...(projectAgent === undefined ? {} : { agent: projectAgent.id }),
      task: '',
      project: project.id,
      title: project.name[0],
      ...(shownProjectRunId === undefined ? {} : { runId: shownProjectRunId }),
      sessionId: projectSessionId,
      createIfMissing: false,
    })
  }

  const advanceProjectWithAgent = (): void => {
    if (ro || projectAgent === undefined) return
    if (activeProjectRun !== undefined) {
      openProjectSession()
      return
    }
    void d.act(
      () => actions.startRun({
        agent: projectAgent.id,
        project: project.id,
        title: project.name[0],
      }),
      {
        ok: t('runStarted'),
        onOk: (result) => {
          const { sessionId, runId } = startedRunIds(result.value)
          void work.openTaskSession?.({
            agent: projectAgent.id,
            task: '',
            project: project.id,
            title: project.name[0],
            ...(runId === undefined ? {} : { runId }),
            ...(sessionId === undefined ? {} : { sessionId }),
            createIfMissing: true,
          })
        },
      },
    )
  }

  const menuItems: kit.MenuEntry[] = [
    ...(projectAgent !== undefined && !archived && (!ro || projectSessionId !== undefined) ? [{
      id: 'agent',
      label: activeProjectRun !== undefined
        ? t('openSession')
        : projectSessionId !== undefined
          ? t('proj.continueWith', { name: name(projectAgent) })
          : t('proj.advanceWith', { name: name(projectAgent) }),
      icon: Play,
      onSelect: () => {
        if (ro || activeProjectRun !== undefined) openProjectSession()
        else advanceProjectWithAgent()
      },
    }] : []),
    { id: 'tasks', label: t('viewTasks'), icon: G.external, onSelect: () => { onViewTasks(project) } },
    { id: 'ms', label: t('milestones'), icon: Diamond, disabled: ro, onSelect: () => { onMilestones(project) } },
    { id: 'edit', label: t('editProject'), icon: Pencil, disabled: ro, onSelect: () => { onEdit(project) } },
    { type: 'sep' },
    {
      id: 'archive',
      label: archived ? t('unarchive') : t('archiveProject'),
      icon: G.archive,
      disabled: ro,
      onSelect: () => {
        void d.act(
          () => (archived ? actions.restoreProject({ id: project.id }) : actions.archiveProject({ id: project.id })),
          { ok: archived ? t('projectRestored') : t('projectArchived') },
        )
      },
    },
    {
      id: 'del',
      label: t('delete2'),
      icon: G.trash,
      danger: true,
      disabled: ro,
      onSelect: () => { setConfirmDelete(true) },
    },
  ]

  let currentAssigned = false

  const content = (
    <div className={css['pj-pd-root']} data-ro={ro || undefined}>
      <div className={css['pj-pd-two']}>
        <div className={css['pj-pd-main']}>
          <div className={cx(css['row'], css['gap2'])}>
            <span className={css['pj-pd-heroicon']} style={hueStyle(summary.hue)} aria-hidden="true">
              <Icon size={28} />
            </span>
            {archived && <StatusChip status="archived" label={t('archived')} />}
            {(project.by !== undefined || project.byAgent === true) && (
              <>
                <span className={css['grow']} />
                <span className={cx(css['t-caption'], css['c3'], css['row'], css['gap1'])}>
                  {t('createdBy2')} <ActorName id={project.by} agentAuthored={project.byAgent} forMember={project.forMember} />
                </span>
              </>
            )}
          </div>

          <kit.InlineText
            as="h1"
            className={css['pj-pd-title']}
            value={project.name[0]}
            placeholder={t('projectName')}
            ariaLabel={t('projectName')}
            readOnly={ro}
            onCommit={(value) => {
              if (ro) return
              const clean = value.trim().slice(0, 120)
              if (clean !== '' && clean !== project.name[0]) {
                void d.act(() => actions.renameProject({ id: project.id, name: clean }), { ok: t('projectUpdated') })
              }
            }}
          />

          {!editingDesc && project.description !== undefined && project.description.trim() !== '' ? (
            <div
              className={css['pj-pd-desc']}
              onClick={(event) => {
                if (ro) return
                const target = event.target instanceof Element ? event.target : null
                if (target?.closest('a,button,[role="button"]') !== null) return
                setEditingDesc(true)
              }}
            >
              <EntityRichText text={project.description} />
            </div>
          ) : (
            <kit.InlineText
              multiline
              autoFocus={editingDesc}
              className={css['pj-pd-desc']}
              value={project.description ?? ''}
              placeholder={t('addADescription')}
              ariaLabel={t('description')}
              readOnly={ro}
              onCancel={() => { setEditingDesc(false) }}
              onCommit={(value) => {
                setEditingDesc(false)
                if (ro) return
                const clean = value.trim()
                if (clean !== (project.description ?? '')) updateProject({ description: clean })
              }}
            />
          )}

          {summary.totalCount > 0 && (
            <div className={css['pj-pd-figures']}>
              <section className={css['pj-pd-figcard']} aria-label={t('projectProgress')}>
                <div className={css['pj-pd-figlabel']}>
                  <TrendingUp size={16} aria-hidden="true" />
                  <span>{t('projectProgress')}</span>
                </div>
                <div className={css['pj-pd-figrow']}>
                  <Figure parts={[{ value: `${summary.pct}%` }]} size="lg" />
                  {weekChange !== undefined && <ChangeChip {...weekChange} />}
                  {weekChange !== undefined && (
                    <span className={cx(css['t-caption'], css['c3'])}>{t('proj.change.week')}</span>
                  )}
                </div>
                <TrendChart
                  points={curve.points}
                  plan={curve.plan}
                  planLabel={t('proj.curve.plan')}
                  forecast={curve.forecast}
                  ticks={curve.ticks}
                  height={140}
                  scale={PROJECT_SCALE}
                  label={t('proj.curve.label', { name: project.name[0] })}
                />
              </section>

              <div className={css['pj-pd-pair']} data-cols={stateParts.length > 0 && finisherRows.length > 0 ? '2' : undefined}>
                {stateParts.length > 0 && (
                  <TrayCard icon={<ListChecks size={16} />} title={t('proj.tasksByState')}>
                    <SplitBar
                      label={t('proj.tasksByState')}
                      formatShare={share => shareFmt.format(share)}
                      parts={stateParts}
                    />
                  </TrayCard>
                )}
                {finisherRows.length > 0 && (
                  <TrayCard icon={<Users size={16} />} title={t('proj.finishedMost')}>
                    <RankBars dense label={t('proj.finishedMost')} rows={finisherRows} />
                  </TrayCard>
                )}
              </div>
            </div>
          )}

          <section className={css['pj-pd-sec']} aria-label={t('milestones')}>
            <div className={css['pj-pd-sechead']}>
              <h2 className={css['pj-pd-h2']}>{t('milestones')}</h2>
              {summary.milestones.length > 0 && (
                <span className={cx(css['c3'], css['t-ui-reg'])}>{summary.milestones.length}</span>
              )}
              <span className={css['grow']} />
              {!ro && summary.milestones.length > 0 && (
                <Button variant="ghost" size="sm" icon={<G.plus size={14} />} onClick={() => { onMilestones(project) }}>
                  {t('proj.addMilestone')}
                </Button>
              )}
            </div>

            {summary.milestones.length === 0 ? (
              <div className={css['pj-emptyLine']}>
                <p className={cx(css['t-ui-reg'], css['c3'])}>{t('thisProjectHasNoMilestones')}</p>
                {!ro && (
                  <Button variant="secondary" size="xs" icon={<G.plus size={14} />} onClick={() => { onMilestones(project) }}>
                    {t('proj.addMilestone')}
                  </Button>
                )}
              </div>
            ) : (
              <div className={css['pj-pd-steps']}>
                {summary.milestones.map((ms) => {
                  const linked = summary.activeTasks.filter(item => item.milestone === ms.id)
                  const leftCount = linked.filter(item => item.status !== 'done').length
                  const isDone = ms.at < 0 && leftCount === 0
                  const isCurrent = !isDone && !currentAssigned
                  if (isCurrent) currentAssigned = true
                  return (
                    <button
                      key={ms.id}
                      type="button"
                      className={css['pj-pd-step']}
                      data-state={isDone ? 'done' : isCurrent ? 'current' : 'upcoming'}
                      disabled={ro}
                      onClick={() => { onMilestones(project) }}
                    >
                      <span className={cx(css['t-ui'], css['c1'], css['trunc'])}>{ms.title[0]}</span>
                      <span className={cx(css['t-caption'], css['c3'])}>
                        {fmt(ms.at)}
                        {leftCount > 0 && ` · ${t(leftCount === 1 ? 'proj.tasksLeft.one' : 'proj.tasksLeft', { n: leftCount })}`}
                      </span>
                    </button>
                  )
                })}
              </div>
            )}
          </section>

          <section className={css['pj-pd-sec']} aria-label={t('proj.nextUp')}>
            <div className={css['pj-pd-sechead']}>
              <h2 className={css['pj-pd-h2']}>{t('proj.nextUp')}</h2>
              <span className={cx(css['c3'], css['t-ui-reg'])}>
                {openTaskCount > 0 ? openTaskCount : summary.totalCount}
              </span>
              <span className={css['grow']} />
              <Button size="sm" variant="ghost" icon={<G.external size={14} />} onClick={() => { onViewTasks(project) }}>
                {t('viewProjectTasks')}
              </Button>
            </div>

            {orderedTasks.length === 0 ? (
              <div className={css['pj-emptyLine']}>
                <p className={cx(css['t-ui-reg'], css['c3'])}>{t('noTasksInProject')}</p>
                {!isFullPage && !ro && onNewTask !== undefined && (
                  <Button size="xs" variant="secondary" icon={<G.plus size={14} />} onClick={() => { onNewTask(project) }}>
                    {t('newTask')}
                  </Button>
                )}
              </div>
            ) : (
              <div className={css['pj-pd-tasks']}>
                {orderedTasks.map((item) => {
                  const blocksN = blocksCountById.get(item.id) ?? 0
                  const isAlert = (blocksN > 0 || item.blocked === true) && item.status !== 'done'
                  const subs = item.subs
                  const doneSubs = subs === undefined ? 0 : subs.filter(s => s.done).length
                  return (
                    <button
                      key={item.id}
                      type="button"
                      className={css['pj-pd-task']}
                      data-done={item.status === 'done' || undefined}
                      onClick={() => { onOpenTask(item.id) }}
                    >
                      {isAlert ? (
                        <span className={css['pj-del']} aria-hidden="true"><CircleAlert size={16} /></span>
                      ) : (
                        <StatusIcon status={item.status} size={15} />
                      )}
                      <span className={cx(css['mono'], css['c3'])}>{item.id}</span>
                      <span className={cx(css['t-ui'], css['c1'], css['trunc'], css['grow'])} style={{ textAlign: 'left' }}>
                        {item.title[0]}
                      </span>
                      {subs !== undefined && subs.length > 0 && (
                        <span className={css['pj-subquiet']}>{doneSubs}/{subs.length}</span>
                      )}
                      {blocksN > 0 && (
                        <span className={css['pj-pd-blockpill']}>
                          {t('proj.blocksCount', { n: blocksN })}
                        </span>
                      )}
                      {item.due !== null && (
                        <span className={cx(css['t-caption'], css['c3'])}>{dueText(item.due)}</span>
                      )}
                      <Who id={item.assignee} size={20} />
                    </button>
                  )
                })}
              </div>
            )}
          </section>
        </div>

        <ProjectSidebar
          project={project}
          summary={summary}
          onUpdateProject={updateProject}
          onOpenTask={onOpenTask}
          openDoc={openDoc}
          ro={ro}
          agentAction={projectAgent !== undefined && !archived && (!ro || projectSessionId !== undefined) ? {
            agentId: projectAgent.id,
            agentName: name(projectAgent),
            running: activeProjectRun !== undefined,
            hasSession: projectSessionId !== undefined,
            onRun: advanceProjectWithAgent,
            ...(projectSessionId === undefined ? {} : { onOpenSession: openProjectSession }),
            ...(activeProjectRun === undefined || ro ? {} : {
              onStop: () => { void d.act(() => actions.stopRun({ id: activeProjectRun.id }), { ok: t('runStoppedToast') }) },
            }),
          } : undefined}
        />
      </div>
    </div>
  )

  return (
    <>
      {isFullPage ? (
        <>
          <ProjectToolbar>
            <kit.IconButton icon={G.up} label={t('previousItem')} onClick={() => { onNav(-1) }} />
            <kit.IconButton icon={G.down} label={t('nextItem')} onClick={() => { onNav(1) }} />
            <Button variant="ghost" size="sm" icon={<Share2 size={14} />} onClick={copyLink}>
              {t('proj.share')}
            </Button>
            <kit.Menu
              align="end"
              label={t('projectActions')}
              width={220}
              trigger={({ ref, onClick }) => (
                <kit.IconButton ref={ref} icon={G.more} label={t('projectActions')} onClick={onClick} />
              )}
              items={menuItems}
            />
            {onNewTask !== undefined && (
              <Button
                variant="primary"
                size="sm"
                icon={<G.plus size={16} />}
                disabled={ro}
                onClick={() => { onNewTask(project) }}
              >
                {t('newTask')}
              </Button>
            )}
          </ProjectToolbar>
          {content}
        </>
      ) : (
        <kit.PeekFrame
          title={project.name[0]}
          onPrev={() => { onNav(-1) }}
          onNext={() => { onNav(1) }}
          onCopy={copyLink}
          onClose={onClose}
          items={menuItems}
        >
          {content}
        </kit.PeekFrame>
      )}

      {confirmDelete && (
        <ConfirmDialog
          title={t('proj.deleteTitle', { name: project.name[0] })}
          confirmLabel={t('deleteProject')}
          cancelLabel={t('cancel')}
          closeLabel={t('close')}
          onClose={() => { setConfirmDelete(false) }}
          onConfirm={() => {
            setConfirmDelete(false)
            void d.act(
              () => actions.deleteProject({ id: project.id }),
              { ok: t('deletedProject', { p1: project.name[0] }), onOk: onClose },
            )
          }}
        >
          <p style={{ margin: 0 }}>{t('tasksGoToTheTrash')}</p>
        </ConfirmDialog>
      )}
      {d.node}
    </>
  )
}
