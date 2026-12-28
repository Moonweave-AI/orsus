/**
 * Right-rail properties and linked sections of the Project page (`ProjectPeek`):
 * editable Status, Lead, Team, Target date, Linked goal, plus Working on it (people & agents),
 * Automations & schedules, Recent runs, and Linked pages.
 */

import { useCallback, useMemo } from 'react'
import {
  ArrowUpRight,
  CalendarClock,
  CalendarDays,
  ExternalLink,
  FileText,
  Play,
  Square,
  Target,
  Zap,
} from 'lucide-react'
import { Button, kit } from '@moonweaveai/orsus-client-ui-primitives'
import { isoOf, offsetOf } from './Dialogs.tsx'
import {
  personFace,
  useFmtDate,
  useName,
  usePersonOf,
  useT,
  useWork,
  type Project,
} from './model.tsx'
import { Who } from './parts.tsx'
import type { ProjectSummary } from './project-helpers.ts'
import css from './projects.module.css'

const { cx } = kit

const HEALTH_DOT: Readonly<
  Record<Project['health'], { readonly dot: 'ok' | 'warn' | 'bad'; readonly labelKey: 'health.on' | 'health.risk' | 'health.off' }>
> = {
  on: { dot: 'ok', labelKey: 'health.on' },
  risk: { dot: 'warn', labelKey: 'health.risk' },
  off: { dot: 'bad', labelKey: 'health.off' },
}

function projectAgentIdleLabel(t: ReturnType<typeof useT>, action: { readonly hasSession: boolean; readonly agentName: string }): string {
  return action.hasSession
    ? t('proj.continueWith', { name: action.agentName })
    : t('proj.advanceWith', { name: action.agentName })
}

/** Props of {@link ProjectSidebar}. */
export interface ProjectSidebarProps {
  /** Project being inspected. */
  readonly project: Project
  /** Computed summary for the project. */
  readonly summary: ProjectSummary
  /** Commits a partial project update when editable. */
  readonly onUpdateProject: (patch: Record<string, unknown>) => void
  /** Opens a task detail view from a worker or run row. */
  readonly onOpenTask: (taskId: string) => void
  /** Optional workspace document opener. */
  readonly openDoc?: ((ref: string) => void) | undefined
  /** True when mutations are disabled. */
  readonly ro: boolean
  /** Optional single reusable work-session control for the project's agent. */
  readonly agentAction?: {
    readonly agentId: string
    readonly agentName: string
    readonly running: boolean
    readonly hasSession: boolean
    readonly onRun: () => void
    readonly onOpenSession?: (() => void) | undefined
    readonly onStop?: (() => void) | undefined
  } | undefined
}

/**
 * Render the Project page right rail with editable properties and linked workspace entities.
 * @param props - project record, summary, mutation handler, and read-only flag.
 * @returns the `<aside>` rail element.
 */
export function ProjectSidebar({
  project,
  summary,
  onUpdateProject,
  onOpenTask,
  openDoc,
  ro,
  agentAction,
}: ProjectSidebarProps) {
  const t = useT()
  const work = useWork()
  const fmt = useFmtDate()
  const name = useName()
  const personOf = usePersonOf()

  const healthMeta = HEALTH_DOT[project.health]
  const leadPerson = personOf(project.lead)
  const leadLabel = leadPerson === undefined ? t('noLead') : name(leadPerson)
  const teamLabel = t(project.members.length === 1 ? 'p1People.one' : 'p1People', { p1: project.members.length })
  const activeGoals = work.goals.filter(goal => goal.archived !== true || goal.id === project.goalId)
  const pickerPeople = work.people.map(person => personFace(person.id, person, name, work.locale))
  const stackPeople = project.members.map(memberId => personFace(memberId, personOf(memberId), name, work.locale))
  const docOpener = openDoc ?? work.openDoc

  const openProjectRun = useCallback((run: (typeof work.runs)[number]): void => {
    if (run.session !== undefined && work.openTaskSession !== undefined) {
      void work.openTaskSession({
        agent: run.agent,
        task: run.task ?? '',
        project: project.id,
        title: run.title[0],
        runId: run.id,
        sessionId: run.session,
        createIfMissing: false,
      })
      return
    }
    if (run.task !== undefined) onOpenTask(run.task)
  }, [work.openTaskSession, project.id, onOpenTask])

  const workers = useMemo(() => {
    const seen = new Set<string>()
    const rows: {
      readonly personId: string
      readonly activity?: kit.Activity
      readonly detail: string
      readonly onClick?: () => void
    }[] = []

    const projectRuns = work.runs.filter(
      run => run.project === project.id || summary.activeTasks.some(task => task.id === run.task),
    )

    for (const approval of work.approvals) {
      const inProj = approval.project === project.id
        || (approval.task !== undefined && summary.activeTasks.some(task => task.id === approval.task))
      if (!inProj || seen.has(approval.agent)) continue
      seen.add(approval.agent)
      rows.push({
        personId: approval.agent,
        activity: 'approval',
        detail: approval.title,
        ...(work.openInboxItem === undefined ? {} : { onClick: () => { work.openInboxItem?.(approval.id) } }),
      })
    }

    for (const run of projectRuns) {
      if (run.status !== 'running' || seen.has(run.agent)) continue
      seen.add(run.agent)
      const waitingId = run.session === undefined ? undefined : work.waitingSessions.get(run.session)
      rows.push({
        personId: run.agent,
        activity: waitingId !== undefined ? 'approval' : 'tool',
        detail: run.sessionTitle ?? run.title[0],
        onClick: () => {
          if (waitingId !== undefined && work.openInboxItem !== undefined) {
            work.openInboxItem(waitingId)
            return
          }
          openProjectRun(run)
        },
      })
    }

    const activeAssignees = [...new Set(
      summary.activeTasks.flatMap(task => (task.status !== 'done' && task.assignee !== null ? [task.assignee] : [])),
    )]
    for (const personId of activeAssignees) {
      if (seen.has(personId)) continue
      seen.add(personId)
      const assigned = summary.activeTasks.filter(task => task.assignee === personId && task.status !== 'done')
      const inFlight = assigned.find(task => task.status === 'progress' || task.status === 'review')
      const firstAssigned = assigned[0]
      const person = personOf(personId)
      rows.push({
        personId,
        ...(person?.kind === 'agent' && inFlight !== undefined ? { activity: 'tool' as const } : {}),
        detail: inFlight !== undefined
          ? inFlight.title[0]
          : t(assigned.length === 1 ? 'proj.tasksAssigned.one' : 'proj.tasksAssigned', { n: assigned.length }),
        ...(firstAssigned === undefined ? {} : { onClick: () => { onOpenTask(firstAssigned.id) } }),
      })
    }

    return rows.slice(0, 6)
  }, [work, project.id, summary.activeTasks, personOf, t, onOpenTask, openProjectRun])

  const projectSchedules = useMemo(
    () => (work.schedules ?? []).filter(item => item.project === project.id),
    [work.schedules, project.id],
  )
  const projectAutomations = useMemo(
    () => (work.automations ?? []).filter(item => item.project === project.id),
    [work.automations, project.id],
  )
  const projectRuns = useMemo(
    () => work.runs
      .filter(run => run.project === project.id || summary.activeTasks.some(task => task.id === run.task))
      .toSorted((a, b) => b.startedAt - a.startedAt)
      .slice(0, 5),
    [work.runs, project.id, summary.activeTasks],
  )
  const projectPages = useMemo(() => {
    const byId = new Map<string, { readonly id: string; readonly title: string }>()
    for (const doc of work.projectDocs ?? []) {
      if (doc.project === project.id) byId.set(doc.id, { id: doc.id, title: doc.title })
    }
    for (const doc of work.docs) {
      if (doc.project === project.id) byId.set(doc.id, { id: doc.id, title: doc.title })
    }
    return [...byId.values()]
  }, [work.projectDocs, work.docs, project.id])

  return (
    <aside className={css['pj-pd-side']} aria-label={t('projectDetails')}>
      <div className={cx(css['pj-pd-props'], css['pj-propgrid'])}>
        <kit.PropertyGrid flush>
          <kit.InlineProperty
            kind="select"
            label={t('proj.col.status')}
            readOnly={ro}
            value={project.health}
            options={[
              { id: 'on', label: t('onTrack') },
              { id: 'risk', label: t('atRisk') },
              { id: 'off', label: t('attention') },
            ]}
            onChange={(nextHealth) => { onUpdateProject({ health: nextHealth }) }}
            display={(
              <span className={cx(css['row'], css['gap2'])}>
                <span className={css['pj-sdot']} data-tone={healthMeta.dot} aria-hidden="true" />
                <span>{t(healthMeta.labelKey)}</span>
              </span>
            )}
          />

          <kit.PropertyRow label={t('lead')}>
            <kit.PersonPicker
              presence
              people={pickerPeople}
              value={project.lead}
              onChange={(nextLead) => { onUpdateProject({ lead: nextLead }) }}
              allowUnassigned
              unassignedLabel={t('noLead')}
              ariaLabel={t('lead')}
              disabled={ro}
              trigger={({ ref, onClick, open }) => (
                <button
                  ref={ref}
                  type="button"
                  className={css['pj-ipval']}
                  aria-label={`${t('lead')} · ${leadLabel}`}
                  aria-haspopup="listbox"
                  aria-expanded={open}
                  disabled={ro}
                  onClick={onClick}
                >
                  <span className={cx(css['row'], css['gap2'], css['pj-ipwho'])}>
                    <Who id={project.lead} size={20} live />
                    <span className={css['pj-ipname']} title={leadLabel}>{leadLabel}</span>
                  </span>
                </button>
              )}
            />
          </kit.PropertyRow>

          <kit.PropertyRow label={t('proj.col.team')}>
            <kit.PersonPicker
              presence
              people={pickerPeople}
              multiple
              value={project.members}
              onChange={(nextMembers) => { onUpdateProject({ members: nextMembers }) }}
              ariaLabel={t('members')}
              disabled={ro}
              trigger={({ ref, onClick, open }) => (
                <button
                  ref={ref}
                  type="button"
                  className={css['pj-ipval']}
                  aria-label={`${t('proj.col.team')} · ${teamLabel}`}
                  aria-haspopup="listbox"
                  aria-expanded={open}
                  disabled={ro}
                  onClick={onClick}
                >
                  <span className={cx(css['row'], css['gap2'])}>
                    {stackPeople.length > 0 ? (
                      <span aria-hidden="true" style={{ display: 'inline-flex' }}>
                        <kit.AvatarStack people={stackPeople} max={5} size={20} presence />
                      </span>
                    ) : <span className={css['c3']}>{teamLabel}</span>}
                  </span>
                </button>
              )}
            />
          </kit.PropertyRow>

          <kit.InlineProperty
            kind="date"
            label={t('targetDate')}
            readOnly={ro}
            value={isoOf(work.today, project.due)}
            locale={work.locale}
            onChange={(iso) => {
              if (iso !== null) onUpdateProject({ due: offsetOf(work.today, iso) })
            }}
            display={(
              <span className={cx(css['row'], css['gap1'], css['tnum'])}>
                <span className={css['sr']}>{t('targetDate')} · </span>
                <CalendarDays size={14} />
                <span>{fmt(project.due)}</span>
              </span>
            )}
          />

          <kit.PropertyRow label={t('linkedGoal')}>
            <span className={css['pj-pd-goalcell']}>
              <kit.InlineProperty
                kind="select"
                hideLabel
                label={t('linkedGoal')}
                readOnly={ro}
                value={project.goalId ?? 'none'}
                options={[
                  { id: 'none', label: t('noGoalLinked') },
                  ...activeGoals.map(goal => ({ id: goal.id, label: goal.title })),
                ]}
                onChange={(nextGoal) => { onUpdateProject({ goalId: nextGoal === 'none' ? null : nextGoal }) }}
                display={(
                  <span className={cx(css['row'], css['gap2'])}>
                    <Target size={14} />
                    <span className={project.goal === undefined ? css['c3'] : undefined}>
                      {project.goal ? project.goal[0] : t('noGoalLinked')}
                    </span>
                  </span>
                )}
              />
              {project.goalId !== null && project.goalId !== undefined && project.goal !== undefined && (
                <a
                  className={css['pj-pd-goallink']}
                  href={`#/projects/goals/${encodeURIComponent(project.goalId)}`}
                  aria-label={`${t('proj.openGoal')}: ${project.goal[0]}`}
                  title={t('proj.openGoal')}
                >
                  <ExternalLink size={14} />
                </a>
              )}
            </span>
          </kit.PropertyRow>
        </kit.PropertyGrid>
      </div>

      <section className={css['pj-pd-sidesec']} aria-label={t('proj.workingOnIt')}>
        <h3 className={css['pj-pd-h3']}>{t('proj.workingOnIt')}</h3>
        {agentAction !== undefined && (
          <div className={css['pj-run']} data-state={agentAction.running ? 'running' : 'idle'} style={{ marginBottom: workers.length > 0 ? 10 : 0 }}>
            <div className={css['pj-run-h']}>
              <Who id={agentAction.agentId} size={26} live {...(agentAction.running ? { activity: 'tool' as const } : {})} />
              <div className={cx(css['col'], css['grow'])} style={{ minWidth: 0 }}>
                <span className={cx(css['t-ui'], css['c1'], css['trunc'])}>
                  {agentAction.running
                    ? t('proj.workingSession', { name: agentAction.agentName })
                    : projectAgentIdleLabel(t, agentAction)}
                </span>
              </div>
            </div>
            <div className={css['pj-run-f']} style={{ paddingTop: 8 }}>
              {agentAction.running ? (
                agentAction.onStop !== undefined && (
                  <Button size="xs" variant="secondary" icon={<Square size={14} />} onClick={agentAction.onStop}>
                    {t('stop')}
                  </Button>
                )
              ) : (
                !ro && (
                  <Button size="xs" variant="secondary" icon={<Play size={14} />} onClick={agentAction.onRun}>
                    {projectAgentIdleLabel(t, agentAction)}
                  </Button>
                )
              )}
              {agentAction.onOpenSession !== undefined && (
                <Button size="xs" variant="ghost" icon={<ArrowUpRight size={14} />} onClick={agentAction.onOpenSession}>
                  {t('openSession')}
                </Button>
              )}
            </div>
          </div>
        )}
        {workers.length === 0 ? (
          agentAction === undefined ? <p className={cx(css['t-caption'], css['c3'])}>{t('proj.noActiveWorkers')}</p> : null
        ) : (
          <div className={css['pj-pd-workers']}>
            {workers.map((w) => {
              const person = personOf(w.personId)
              return (
                <button
                  key={w.personId}
                  type="button"
                  className={css['pj-pd-worker']}
                  disabled={w.onClick === undefined}
                  onClick={w.onClick}
                >
                  <Who id={w.personId} size={32} live {...(w.activity === undefined ? {} : { activity: w.activity })} />
                  <span className={css['col']} style={{ minWidth: 0, gap: 1 }}>
                    <span className={cx(css['t-ui'], css['c1'], css['trunc'])}>{name(person) || w.personId}</span>
                    <span className={cx(css['t-caption'], css['c3'], css['trunc'])}>{w.detail}</span>
                  </span>
                </button>
              )
            })}
          </div>
        )}
      </section>

      {(projectSchedules.length > 0 || projectAutomations.length > 0) && (
        <section className={css['pj-pd-sidesec']} aria-label={t('proj.automationsSection')}>
          <h3 className={css['pj-pd-h3']}>{t('proj.automationsSection')}</h3>
          <div className={css['pj-pd-sidelist']}>
            {projectSchedules.map(item => (
              <a
                key={`sc-${item.id}`} className={cx(css['pj-pd-siderow'], css['pj-pd-sidebtn'])}
                href={`#/automations/${encodeURIComponent(item.id)}`}
              >
                <CalendarClock size={14} className={css['c3']} />
                <span className={css['col']} style={{ minWidth: 0 }}>
                  <span className={cx(css['t-ui-reg'], css['c1'], css['trunc'])}>{item.title}</span>
                  <span className={cx(css['t-caption'], css['c3'], css['trunc'])}>
                    {item.every}
                  </span>
                </span>
                <span className={css['grow']} />
                <span className={css['pj-sdot']} data-tone={item.paused ? '' : 'ok'} aria-hidden="true" />
              </a>
            ))}
            {projectAutomations.map(item => (
              <a
                key={`au-${item.id}`} className={cx(css['pj-pd-siderow'], css['pj-pd-sidebtn'])}
                href={`#/automations/${encodeURIComponent(item.id)}`}
              >
                <Zap size={14} className={css['c3']} />
                <span className={css['col']} style={{ minWidth: 0 }}>
                  <span className={cx(css['t-ui-reg'], css['c1'], css['trunc'])}>{item.title}</span>
                  <span className={cx(css['t-caption'], css['c3'], css['trunc'])}>
                    {item.trigger}
                  </span>
                </span>
                <span className={css['grow']} />
                <span className={css['pj-sdot']} data-tone={item.on ? 'ok' : ''} aria-hidden="true" />
              </a>
            ))}
          </div>
        </section>
      )}

      {projectRuns.length > 0 && (
        <section className={css['pj-pd-sidesec']} aria-label={t('proj.runsSection')}>
          <h3 className={css['pj-pd-h3']}>{t('proj.runsSection')}</h3>
          <div className={css['pj-pd-sidelist']}>
            {projectRuns.map((run) => {
              const canJump = (run.session !== undefined && work.openTaskSession !== undefined) || run.task !== undefined
              return (
                <button
                  key={run.id}
                  type="button"
                  className={css['pj-pd-sidebtn']}
                  disabled={!canJump}
                  onClick={() => { openProjectRun(run) }}
                >
                  <Who id={run.agent} size={20} />
                  <span className={cx(css['t-ui-reg'], css['c1'], css['trunc'], css['grow'])}>
                    {run.sessionTitle ?? run.title[0]}
                  </span>
                  <span className={cx(css['t-caption'], css['c3'])}>
                    {t(`entity.runStatus.${run.status}`)}
                  </span>
                </button>
              )
            })}
          </div>
        </section>
      )}

      {projectPages.length > 0 && (
        <section className={css['pj-pd-sidesec']} aria-label={t('proj.pagesSection')}>
          <h3 className={css['pj-pd-h3']}>{t('proj.pagesSection')}</h3>
          <div className={css['pj-pd-sidelist']}>
            {projectPages.map(page => (
              <button
                key={page.id}
                type="button"
                className={css['pj-pd-sidebtn']}
                disabled={docOpener === undefined}
                onClick={() => { docOpener?.(page.id) }}
              >
                <FileText size={16} className={css['c3']} />
                <span className={cx(css['t-ui-reg'], css['c1'], css['trunc'])}>{page.title}</span>
              </button>
            ))}
          </div>
        </section>
      )}
    </aside>
  )
}
