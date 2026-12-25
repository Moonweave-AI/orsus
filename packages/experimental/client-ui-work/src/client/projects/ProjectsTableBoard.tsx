/**
 * Projects tab Table and Board views (`Active | Planned | Finished` grouped rows and columns).
 */

import { useState } from 'react'
import { ChevronDown, Diamond, ExternalLink, Plus, Target } from 'lucide-react'
import {
  Button,
  ChangeChip,
  Figure,
  IconTile,
  ProgressTrack,
  StatusChip,
  kit,
} from '@moonweaveai/orsus-client-ui-primitives'
import { personFace, useFmtDate, useName, usePersonOf, useT, type Project } from './model.tsx'
import { ProjectRowActions, projectIcon } from './parts.tsx'
import { ProjectCardItem } from './ProjectCards.tsx'
import {
  PROJECT_GROUP_ORDER,
  projectWeekChange,
  type ProjectGroupKind,
  type ProjectSummary,
} from './project-helpers.ts'
import css from './projects.module.css'

const { cx } = kit

const GROUP_LABEL_KEY: Readonly<Record<ProjectGroupKind, 'proj.group.active' | 'proj.group.planned' | 'proj.group.finished'>> = {
  active: 'proj.group.active',
  planned: 'proj.group.planned',
  finished: 'proj.group.finished',
}

/** Shared props of {@link ProjectsTable} and {@link ProjectsBoard}. */
export interface ProjectsListLayoutProps {
  /** Filtered project summaries to render. */
  readonly summaries: readonly ProjectSummary[]
  /** Opens a project's full page. */
  readonly onOpen: (project: Project) => void
  /** Switches to the Tasks tab filtered to this project. */
  readonly onViewTasks: (project: Project) => void
  /** Opens the project settings dialog. */
  readonly onEdit: (project: Project) => void
  /** Opens the milestones dialog for a project. */
  readonly onMilestones: (project: Project) => void
  /** Opens the New Project dialog from empty group actions. */
  readonly onNewProject?: (() => void) | undefined
  /** True when mutations are disabled. */
  readonly ro: boolean
}

/**
 * Render the Projects Table view grouped by `Active`, `Planned`, and `Finished`.
 * @param props - project summaries and action callbacks.
 * @returns the table view element.
 */
export function ProjectsTable({
  summaries,
  onOpen,
  onViewTasks,
  onEdit,
  onMilestones,
  ro,
}: ProjectsListLayoutProps) {
  const t = useT()
  const fmt = useFmtDate()
  const name = useName()
  const personOf = usePersonOf()
  const [collapsed, setCollapsed] = useState<ReadonlySet<ProjectGroupKind>>(() => new Set())

  const groups = PROJECT_GROUP_ORDER
    .map(group => ({ group, items: summaries.filter(s => s.group === group) }))
    .filter(g => g.items.length > 0)

  const toggle = (group: ProjectGroupKind): void => {
    const next = new Set(collapsed)
    if (next.has(group)) next.delete(group)
    else next.add(group)
    setCollapsed(next)
  }

  return (
    <div className={css['pj-scroll']}>
      <div className={css['pj-ptbl']}>
        <div className={css['pj-ptbl-head']}>
          <span>{t('proj.col.project')}</span>
          <span className={css['pj-ptbl-goal']}>{t('proj.col.goal')}</span>
          <span className={css['pj-ptbl-team']}>{t('proj.col.team')}</span>
          <span className={css['pj-ptbl-prog']}>{t('proj.col.done')}</span>
          <span className={css['pj-ptbl-due']}>{t('proj.col.dates')}</span>
        </div>

        {groups.map(({ group, items }) => {
          const closed = collapsed.has(group)
          return (
            <section key={group} className={css['pj-ptbl-sec']}>
              <button
                type="button"
                className={css['pj-pr-gtoggle']}
                aria-expanded={!closed}
                onClick={() => { toggle(group) }}
              >
                <ChevronDown size={14} className={css['pj-pr-gchev']} data-closed={closed || undefined} />
                <span>{t(GROUP_LABEL_KEY[group])}</span>
                <span className={css['c3']} style={{ fontWeight: 400 }}>{items.length}</span>
              </button>

              {!closed && items.map((s) => {
                const p = s.project
                const Icon = projectIcon(p.id)
                const stackPeople = p.members.map(memberId => personFace(memberId, personOf(memberId), name))
                const weekChange = projectWeekChange(s.weekPoints, t)
                const subtitle = s.nextMilestone !== undefined && !s.isLate && s.dotTone !== 'bad'
                  ? `${s.nextMilestone.title[0]} · ${fmt(s.nextMilestone.at)}`
                  : s.cardStatus
                return (
                  <div key={p.id} className={css['pj-ptbl-row']} data-archived={s.archived || undefined}>
                    <button
                      type="button"
                      className={css['pj-card-hit']}
                      aria-label={p.name[0]}
                      onClick={() => { onOpen(p) }}
                    />
                    <span className={cx(css['row'], css['gap3'])} style={{ minWidth: 0 }}>
                      <IconTile icon={<Icon size={16} />} hue={s.hue} size={28} />
                      <span className={css['col']} style={{ minWidth: 0, gap: 2 }}>
                        <span className={cx(css['row'], css['gap2'])}>
                          <span className={cx(css['pj-pr-name'], css['trunc'])}>{p.name[0]}</span>
                          {s.archived && <StatusChip status="archived" label={t('archived')} />}
                        </span>
                        <span className={cx(css['pj-pr-sub'], css['trunc'])}>
                          {s.nextMilestone !== undefined && !s.isLate && s.dotTone !== 'bad' ? (
                            <Diamond size={12} style={{ flex: 'none' }} />
                          ) : (
                            s.dotTone !== '' && <span className={css['pj-sdot']} data-tone={s.dotTone} aria-hidden="true" />
                          )}
                          <span className={css['trunc']}>{subtitle}</span>
                        </span>
                      </span>
                    </span>

                    <span className={css['pj-ptbl-goal']} style={{ position: 'relative', minWidth: 0 }}>
                      {p.goal !== undefined && p.goalId !== null && p.goalId !== undefined ? (
                        <a className={css['pj-goal']} href={`#/projects/goals/${encodeURIComponent(p.goalId)}`}>
                          <Target size={14} />
                          <span className={cx(css['t-ui-reg'], css['trunc'])}>{p.goal[0]}</span>
                          <ExternalLink size={12} />
                        </a>
                      ) : null}
                    </span>

                    <span className={css['pj-ptbl-team']}>
                      {stackPeople.length > 0 && <kit.AvatarStack people={stackPeople} max={4} size={20} presence />}
                      <span className={css['sr']}>{name(personOf(p.lead))}</span>
                    </span>

                    <span className={css['pj-ptbl-prog']}>
                      {s.totalCount > 0 ? (
                        <>
                          <span className={cx(css['row'], css['gap2'])}>
                            <Figure parts={[{ value: `${s.pct}%` }]} size="sm" />
                            {weekChange !== undefined && <ChangeChip {...weekChange} />}
                          </span>
                          <ProgressTrack
                            value={s.doneCount / s.totalCount}
                            expected={s.expectedShare}
                            tone="data"
                            label={p.name[0]}
                            valueText={`${s.pct}%`}
                          />
                        </>
                      ) : null}
                    </span>

                    <span className={cx(css['pj-ptbl-due'], css['t-caption'], css['c2'])}>
                      {s.nextMilestone !== undefined ? `${s.nextMilestone.title[0]} · ${fmt(s.nextMilestone.at)}` : fmt(p.due)}
                    </span>

                    <ProjectRowActions
                      project={p}
                      onViewTasks={onViewTasks}
                      onMilestones={onMilestones}
                      onEdit={onEdit}
                      ro={ro}
                    />
                  </div>
                )
              })}
            </section>
          )
        })}
      </div>
    </div>
  )
}

/**
 * Render the Projects Board view with `Active`, `Planned`, and `Finished` columns.
 * @param props - project summaries and action callbacks.
 * @returns the board view element.
 */
export function ProjectsBoard({
  summaries,
  onOpen,
  onViewTasks,
  onEdit,
  onMilestones,
  onNewProject,
  ro,
}: ProjectsListLayoutProps) {
  const t = useT()
  return (
    <div className={cx(css['pj-scroll'], css['pj-scroll-x'])}>
      <div className={css['pj-pboard']}>
        {PROJECT_GROUP_ORDER.map((group) => {
          const items = summaries.filter(s => s.group === group)
          return (
            <section key={group} className={css['pj-pbcol']} aria-label={t(GROUP_LABEL_KEY[group])}>
              <div className={css['bcol-h']}>
                <span className={cx(css['grow'], css['trunc'])}>{t(GROUP_LABEL_KEY[group])}</span>
                <span className={cx(css['t-ui-reg'], css['c3'])}>{items.length}</span>
              </div>
              <div className={css['pj-bcards']}>
                {items.map(summary => (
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
                {items.length === 0 && (
                  <div className={css['pj-emptyLine']}>
                    <span className={cx(css['t-caption'], css['c3'])}>{t('proj.emptyGroup')}</span>
                    {!ro && onNewProject !== undefined && group !== 'finished' && (
                      <Button variant="ghost" size="xs" icon={<Plus size={12} />} onClick={onNewProject}>
                        {t('newProject')}
                      </Button>
                    )}
                  </div>
                )}
              </div>
            </section>
          )
        })}
      </div>
    </div>
  )
}
