/** Work dashboard summaries and project cards from the authorized Space snapshot. */
import { appLocale } from './format-locale.ts'
import { useState } from 'react'
import { Button, EmptyState, IconGoalOutlineRegular, IconFolderOpenOutlineRegular } from '@moonweaveai/dsh-client-ui-primitives'
import type { ProjectOverview, TeamTask } from '@moonweaveai/dsh-space/types'
import type { SpaceTranslate } from './SpacePage.tsx'
import type { SpaceScreen } from './store.ts'
import { teamMembers } from '@moonweaveai/dsh-space/types'
import { AvatarStack, StatusChip } from './SpaceWorkVisuals.tsx'
import { healthTone, nextMilestone, participantAvatars } from './team-view.ts'
import { workMetricHistory } from './work-metric-history.ts'
import css from './SpaceWorkPages.module.css'

type Snapshot = NonNullable<SpaceScreen['snapshot']>
type Metrics = { open: number; done: number; review: number; overdue: number }

/** @param task - recorded task. @returns whether the task is open. */
export function workTaskOpen(task: TeamTask): boolean {
  return task.status !== 'done' && task.status !== 'cancelled'
}

/**
 * @param tasks - tasks in scope.
 * @param pages - authorized pages.
 * @param now - current time in milliseconds.
 * @returns counts for the project metrics.
 */
export function workTaskMetrics(tasks: readonly TeamTask[], pages: Snapshot['pages'], now: number): Metrics {
  const dueDates = new Map(pages.filter(page => page.dueAt !== null).map(page => [page.id, Date.parse(page.dueAt ?? '')]))
  return {
    open: tasks.filter(workTaskOpen).length,
    done: tasks.filter(task => task.status === 'done').length,
    review: tasks.filter(task => task.status === 'review').length,
    overdue: tasks.filter(task => workTaskOpen(task) && (dueDates.get(task.id) ?? Infinity) < now).length,
  }
}

/** @param props - task scope, display clock and translator. @returns a 21-day scope and acceptance chart. */
export function WorkBurnUp({ tasks, now, t }: { tasks: readonly TeamTask[]; now: number; t: SpaceTranslate }) {
  const [showScope, setShowScope] = useState(true)
  const [showDone, setShowDone] = useState(true)
  const today = new Date(now)
  const days = Array.from({ length: 21 }, (_, index) => new Date(today.getFullYear(), today.getMonth(), today.getDate() + index - 20))
  const events = tasks.filter(task => task.status !== 'cancelled').map(task => ({
    created: Date.parse(task.createdAt), accepted: task.acceptedAt === null ? Infinity : Date.parse(task.acceptedAt),
  }))
  const counts = days.map((day) => {
    const end = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1).getTime()
    return { scope: events.filter(task => task.created < end).length, done: events.filter(task => task.accepted < end).length }
  })
  const step = Math.max(1, Math.ceil(Math.max(...counts.map(day => day.scope)) / 4))
  const max = step * 4
  const points = (series: 'scope' | 'done'): string => counts.map((value, index) => `${index * 40},${174 - value[series] / max * 174}`).join(' ')
  const labels = days.filter((_, index) => index % 2 === 0)
  return <section className={css.chart} aria-label={t('work.page.burn')}>
    <h2>{t('work.page.burn')}</h2><p>{t('work.page.burnHint')}</p>
    <div className={css.chartPlot}>
      <div className={css.chartValues} aria-hidden="true">{[4, 3, 2, 1, 0].map(line => <span key={line}>{line * step}</span>)}</div>
      <svg viewBox="0 -2 800 178" preserveAspectRatio="none" role="img" aria-label={t('work.page.burnSummary', { total: counts.at(-1)?.scope ?? 0, done: counts.at(-1)?.done ?? 0 })}>
        {[0, 1, 2, 3, 4].map(line => <line key={line} x1="0" x2="800" y1={line * 43.5} y2={line * 43.5} className={css.chartGrid} />)}
        {showScope ? <polyline points={points('scope')} className={css.chartScope} /> : null}
        {showDone ? <polyline points={points('done')} className={css.chartDone} /> : null}
      </svg>
    </div>
    <div className={css.chartDates} aria-hidden="true">{labels.map(day => <time key={day.getTime()}>{day.toLocaleDateString(appLocale(), { month: 'short', day: 'numeric' })}</time>)}</div>
    <div className={css.legend}>
      <Button size="sm" variant="ghost" data-tone="scope" aria-pressed={showScope} onClick={() => { setShowScope(value => !value) }}>{t('work.page.total')}</Button>
      <Button size="sm" variant="ghost" aria-pressed={showDone} onClick={() => { setShowDone(value => !value) }}>{t('work.page.done')}</Button>
    </div>
  </section>
}

/** @param props - filtered and complete project lists, Space records and callbacks. @returns dashboard metrics, chart and projects. */
export function workProjectDashboard({ projects, shown, tasks, snapshot, avatars, now, t, onOpen }: {
  projects: readonly ProjectOverview[]
  shown: readonly ProjectOverview[]
  tasks: readonly TeamTask[]
  snapshot: Snapshot
  avatars: SpaceScreen['avatars']
  now: number
  t: SpaceTranslate
  onOpen: (project: ProjectOverview) => void
}) {
  const active = projects.filter(project => project.status === 'active')
  const activeTaskIds = new Set(active.flatMap(project => project.taskIds))
  const activeTasks = tasks.filter(task => activeTaskIds.has(task.id))
  const totals = workTaskMetrics(activeTasks, snapshot.pages, now)
  const risks = active.filter(project => project.health === 'needs_attention' || project.health === 'at_risk').length
  const history = workMetricHistory(projects, activeTasks, now)
  const mix = [
    { key: 'todo', count: activeTasks.filter(task => workTaskOpen(task) && !['running', 'waiting', 'paused', 'review'].includes(task.status)).length, tone: 'scope' },
    { key: 'active', count: activeTasks.filter(task => ['running', 'waiting', 'paused'].includes(task.status)).length, tone: 'active' },
    { key: 'review', count: totals.review, tone: 'review' },
    { key: 'done', count: totals.done, tone: 'done' },
  ] as const
  const colors = { scope: 'var(--dsw-alias-label-tertiary)', active: 'var(--dsw-alias-info-default, #0ea5e9)',
    review: 'var(--dsw-alias-state-warn-primary)', done: 'var(--dsw-alias-state-success-primary)' }
  const total = mix.reduce((sum, item) => sum + item.count, 0)
  let angle = 0
  const stops = mix.flatMap(({ count, tone }) => {
    const start = angle
    angle += total === 0 ? 0 : count / total * 100
    return count === 0 ? [] : [`${colors[tone]} ${start}% ${angle}%`]
  })
  const people = teamMembers(snapshot)
  return {
    metrics: <><div className={css.kpis}>
      <div><span><IconGoalOutlineRegular size={14} />{t('work.page.activeProjects')}</span><strong>{active.length}</strong>
        <small>{t('work.page.archivedCount', { count: projects.length - active.length })}</small>
        <WorkTrend values={history.map(sample => sample.active)} tone="projects" label={t('work.page.activeProjects')} t={t} /></div>
      <div><span>{t('work.page.openTasks')}</span><strong>{totals.open}</strong><small>{t('work.page.reviewCount', { count: totals.review })}</small>
        <WorkTrend values={history.map(sample => sample.open)} tone="open" label={t('work.page.openTasks')} t={t} /></div>
      <div><span>{t('work.page.doneTasks')}</span><strong>{totals.done}</strong>
        <small>{t('work.page.share', { percent: total === 0 ? 0 : Math.round(totals.done / total * 100) })}</small>
        <WorkTrend values={history.map(sample => sample.done)} tone="done" label={t('work.page.doneTasks')} t={t} /></div>
      <div><span>{t('work.page.risk')}</span><strong>{risks}</strong>
        <WorkTrend values={history.map(sample => sample.risk)} tone="risk" label={t('work.page.risk')} t={t} /></div>
    </div><div className={css.charts}>
      <WorkBurnUp tasks={activeTasks} now={now} t={t} />
      <section className={css.chart} aria-label={t('work.page.mix')}>
        <h2>{t('work.page.mix')}</h2><p>{t('work.page.mixHint')}</p>
        <div className={css.donut} style={stops.length === 0 ? undefined : { background: `conic-gradient(${stops.join(', ')})` }}>
          <div><strong>{total}</strong><span>{t('teams.tasks')}</span></div>
        </div>
        <div className={css.donutLegend}>{mix.map(item => <span key={item.key} data-tone={item.tone}>{t(`work.page.taskStatus.${item.key}`)}</span>)}</div>
      </section>
    </div></>,
    cards: shown.length === 0 ? <EmptyState title={t(projects.length === 0 ? 'workbench.noProjects' : 'workbench.noMatches')}
      body={t(projects.length === 0 ? 'workbench.noProjectsHint' : 'work.page.clearHint')} /> : <ul className={css.cards}>{shown.map((project) => {
      const peopleInProject = participantAvatars(project, people, avatars)
      const counts = workTaskMetrics(tasks.filter(task => project.taskIds.includes(task.id)), snapshot.pages, now)
      const scope = counts.open + counts.done
      const ratio = scope === 0 ? 0 : Math.round(counts.done / scope * 100)
      return <li key={project.projectId}>
        <Button variant="ghost" className={css.projectCard} onClick={() => { onOpen(project) }}>
          <span className={css.cardHead}><span className={css.projectTile}><IconFolderOpenOutlineRegular size={17} /></span>
            <strong>{project.title}</strong><StatusChip tone={healthTone(project.health)}>{t(`workbench.health.${project.health}`)}</StatusChip>
          </span>
          {project.description.trim() === '' ? null : <span className={css.cardGoal}>{project.description}</span>}
          <span className={css.cardProgress}><progress value={ratio} max={100} aria-label={t('workbench.progressPercent', { percent: ratio })} /><span>{ratio}%</span></span>
          <span className={css.cardCounts}><span>{t('work.page.incompleteCount', { count: counts.open })}</span>
            <span>{t('work.page.overdueCount', { count: counts.overdue })}</span><span>{t('work.page.completeCount', { count: counts.done })}</span></span>
          <span className={css.cardFoot}><AvatarStack people={peopleInProject} label={t('workbench.participantsLabel', { names: peopleInProject.map(person => person.name).join(', ') })} />
            <span>{nextMilestone(project) ?? t('work.page.noMilestones')}</span></span>
        </Button>
      </li>
    })}</ul>,
  }
}

function WorkTrend({ values, tone, label, t }: {
  values: readonly (number | null)[]
  tone: 'projects' | 'open' | 'done' | 'risk'
  label: string
  t: SpaceTranslate
}) {
  const max = Math.max(1, ...values.map(value => value ?? 0))
  type Point = { x: number; y: number }
  const segments: [Point, ...Point[]][] = []
  let current: [Point, ...Point[]] | null = null
  values.forEach((value, index) => {
    if (value === null) {
      current = null
      return
    }
    const point = { x: 2 + index / (values.length - 1) * 196, y: 27 - value / max * 23 }
    if (current === null) {
      current = [point]
      segments.push(current)
    } else current.push(point)
  })
  return <svg className={css.kpiTrend} data-tone={tone} viewBox="0 0 200 30" preserveAspectRatio="none"
    role="img" aria-label={t('work.page.metricTrendLabel', { metric: label })}>
    {segments.map((segment) => {
      const [first] = segment
      return segment.length === 1 ? <circle key={first.x} cx={first.x} cy={first.y} r={2} />
        : <polyline key={first.x} points={segment.map(({ x, y }) => `${x},${y}`).join(' ')} />
    })}
  </svg>
}
