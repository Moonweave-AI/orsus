/**
 * Project cards: IconTile with name, one progress Figure with recorded 7-day ChangeChip,
 * one picture (TrendChart when completion history exists, otherwise ProgressTrack), and next milestone.
 */

import { useMemo, useState } from 'react'
import { CalendarDays, Diamond, ExternalLink, Pencil, Target } from 'lucide-react'
import {
  ChangeChip,
  Figure,
  IconTile,
  ProgressTrack,
  StatusChip,
  TrendChart,
  kit,
} from '@moonweaveai/orsus-client-ui-primitives'
import { projectIcon } from './parts.tsx'
import {
  computeProjectProgressCurve,
  projectWeekChange,
  summarizeProject,
  type ProjectSummary,
} from './project-helpers.ts'
import { personFace, useFmtDate, useName, usePersonOf, useT, useWork, type Project, type Task } from './model.tsx'
import { G } from './icons.tsx'
import css from './projects.module.css'

const { cx } = kit

/** Props for rendering a single project card. */
export interface ProjectCardItemProps {
  /** Derived project summary. */
  readonly summary: ProjectSummary
  /** Opens the full Project page. */
  readonly onOpen: (project: Project) => void
  /** Switches to the Tasks tab filtered to this project. */
  readonly onViewTasks?: ((project: Project) => void) | undefined
  /** Opens the project settings dialog. */
  readonly onEdit: (project: Project) => void
  /** Opens the milestones dialog for this project. */
  readonly onMilestones: (project: Project) => void
  /** True when the viewer has read-only access. */
  readonly ro?: boolean | undefined
}

/**
 * Render one project card for the Board view or standalone card grids.
 * @param props - project summary and action callbacks.
 * @returns the project card element.
 */
export function ProjectCardItem({
  summary,
  onOpen,
  onViewTasks,
  onEdit,
  onMilestones,
  ro,
}: ProjectCardItemProps) {
  const t = useT()
  const fmt = useFmtDate()
  const name = useName()
  const personOf = usePersonOf()
  const work = useWork()
  const {
    project: p, hue, archived, doneCount, totalCount, pct, weekPoints,
    expectedShare, dotTone, cardStatus, nextMilestone,
  } = summary
  const [menuOpen, setMenuOpen] = useState(false)
  const Icon = projectIcon(p.id)
  const stackPeople = p.members.map(memberId => personFace(memberId, personOf(memberId), name, work.locale))
  const weekChange = projectWeekChange(weekPoints, t)
  const curve = useMemo(
    () => computeProjectProgressCurve(summary, work.runs, work.today, fmt, t),
    [summary, work.runs, work.today, fmt, t],
  )

  return (
    <div className={css['pj-pwrap']} data-archived={archived || undefined} data-expanded={menuOpen || undefined}>
      <div className={css['pj-pcard']}>
        <button type="button" className={css['pj-card-hit']} onClick={() => { onOpen(p) }} aria-label={p.name[0]} />
        <span className={cx(css['row'], css['gap3'])} style={{ width: '100%' }}>
          <IconTile icon={<Icon size={20} />} hue={hue} size={36} />
          <span className={cx(css['col'], css['grow'])} style={{ minWidth: 0, gap: 2 }}>
            <span className={cx(css['pj-pcard-name'], css['trunc'])}>{p.name[0]}</span>
            <span className={cx(css['row'], css['gap1'], css['t-caption'], css['c3'], css['trunc'])}>
              {dotTone !== '' && <span className={css['pj-sdot']} data-tone={dotTone} aria-hidden="true" />}
              <span className={css['trunc']}>{cardStatus}</span>
            </span>
          </span>
          {archived && <span className={css['pj-phealth']}><StatusChip status="archived" label={t('archived')} /></span>}
        </span>

        {totalCount > 0 ? (
          <>
            <span className={css['pj-pfig']}>
              <Figure parts={[{ value: `${pct}%` }]} size="md" />
              {weekChange !== undefined && <ChangeChip {...weekChange} />}
              {weekChange !== undefined && <span className={cx(css['t-caption'], css['c3'])}>{t('proj.change.week')}</span>}
            </span>

            {/* The picture lies above the card's button, so a click on it opens the project too. */}
            <div className={css['pj-ppic']} onClick={() => { onOpen(p) }}>
              {curve.points.length >= 2 ? (
                <TrendChart
                  points={curve.points}
                  plan={curve.plan}
                  ticks={curve.ticks}
                  height={56}
                  label={t('proj.curve.label', { name: p.name[0] })}
                />
              ) : (
                <ProgressTrack
                  value={doneCount / totalCount}
                  expected={expectedShare}
                  tone="data"
                  label={p.name[0]}
                  valueText={`${pct}%`}
                />
              )}
            </div>
          </>
        ) : (
          <span className={cx(css['t-caption'], css['c3'])}>{t('noTasksInProject')}</span>
        )}

        {p.goal !== undefined && p.goalId !== null && p.goalId !== undefined && (
          <a className={css['pj-goal']} href={`#/projects/goals/${encodeURIComponent(p.goalId)}`}>
            <Target size={14} />
            <span className={cx(css['t-ui-reg'], css['trunc'], css['grow'])}>{p.goal[0]}</span>
            <ExternalLink size={12} />
          </a>
        )}

        <span className={cx(css['row'], css['gap3'], css['pj-pfoot'])}>
          {nextMilestone !== undefined ? (
            <span className={cx(css['t-caption'], css['c2'], css['row'], css['gap1'], css['trunc'])}>
              <Diamond size={12} style={{ flex: 'none' }} />
              <span className={css['trunc']}>{nextMilestone.title[0]} · {fmt(nextMilestone.at)}</span>
            </span>
          ) : (
            <span className={cx(css['t-caption'], css['c3'], css['row'], css['gap1'])}>
              <CalendarDays size={12} />
              <span>{fmt(p.due)}</span>
            </span>
          )}
          <span className={css['grow']} />
          {stackPeople.length > 0 && <kit.AvatarStack people={stackPeople} max={4} size={20} presence />}
        </span>
        <span className={css['sr']}>{name(personOf(p.lead))}</span>
      </div>

      <span className={css['pj-pmenu']} onClick={(event) => { event.stopPropagation() }}>
        <kit.Menu
          align="end"
          label={t('projectActions')}
          onOpenChange={setMenuOpen}
          trigger={({ ref, onClick, open }) => (
            <kit.IconButton aria-expanded={open} icon={G.more} size="xs" label={t('projectActions')} onClick={onClick} ref={ref} />
          )}
          items={[
            { id: 'open', label: t('viewTasks'), icon: G.external, onSelect: () => { (onViewTasks ?? onOpen)(p) } },
            { id: 'ms', label: t('milestones'), icon: Diamond, disabled: ro === true, onSelect: () => { onMilestones(p) } },
            { id: 'edit', label: t('editProject'), icon: Pencil, disabled: ro === true, onSelect: () => { onEdit(p) } },
          ]}
        />
      </span>
    </div>
  )
}

/**
 * Grid of project cards.
 * @param props.tasks - visible tasks, for progress calculation.
 * @param props.onOpen - opens the project page.
 * @param props.onViewTasks - optional shortcut that switches to the Tasks tab filtered to this project.
 * @param props.onEdit - opens the project settings dialog.
 * @param props.onMilestones - opens the milestones dialog.
 * @param props.ro - true when the viewer cannot edit.
 * @returns the card grid element.
 */
export function ProjectCards({
  tasks,
  onOpen,
  onViewTasks,
  onEdit,
  onMilestones,
  ro,
}: {
  readonly tasks: readonly Task[]
  readonly onOpen: (p: Project) => void
  readonly onViewTasks?: ((p: Project) => void) | undefined
  readonly onEdit: (p: Project) => void
  readonly onMilestones: (p: Project) => void
  readonly ro?: boolean | undefined
}) {
  const t = useT()
  const fmt = useFmtDate()
  const personName = useName()
  const personOf = usePersonOf()
  const work = useWork()
  const summaries = work.projects
    .filter(item => item.status !== 'trashed')
    .map(project => summarizeProject(project, {
      tasks,
      milestones: work.milestones,
      runs: work.runs,
      approvals: work.approvals,
      personOf,
      personName,
      fmt,
      today: work.today,
      t,
    }))

  return (
    <div className={css['pj-pgrid']}>
      {summaries.map(summary => (
        <ProjectCardItem
          key={summary.project.id}
          summary={summary}
          onOpen={onOpen}
          onViewTasks={onViewTasks}
          onEdit={onEdit}
          onMilestones={onMilestones}
          ro={ro}
        />
      ))}
    </div>
  )
}
