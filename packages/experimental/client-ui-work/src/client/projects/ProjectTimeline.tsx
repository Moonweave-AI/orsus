/**
 * Projects Timeline view (target: 09-projects.png):
 * grouped rows (`Active | Planned | Finished`) with coloured icon, name, one status line,
 * lead avatar, done percentage, bars with done share, hatched late part, milestone diamonds,
 * Today line & pill, and inline step bars for expanded projects.
 */

import { useMemo, useState } from 'react'
import { ChevronDown, ChevronRight } from 'lucide-react'
import { ChangeChip, hueStyle, kit } from '@moonweaveai/orsus-client-ui-primitives'
import { formatDay } from '../model.ts'
import { useFmtDate, useName, usePersonOf, useT, useWork, type Project } from './model.tsx'
import { ProjectRowActions, projectIcon, Who } from './parts.tsx'
import {
  buildStepNote,
  PROJECT_GROUP_ORDER,
  projectWeekChange,
  taskStepProgress,
  type ProjectGroupKind,
  type ProjectSummary,
} from './project-helpers.ts'
import css from './projects.module.css'

const { cx } = kit

/** Props of {@link ProjectTimeline}. */
export interface ProjectTimelineProps {
  /** Filtered project summaries to render. */
  readonly summaries: readonly ProjectSummary[]
  /** Timeline zoom level (`'week'` or `'month'`). */
  readonly zoom: 'week' | 'month'
  /** Opens the full Project page. */
  readonly onOpen: (project: Project) => void
  /** Switches to the Tasks tab filtered to this project. */
  readonly onViewTasks: (project: Project) => void
  /** Opens the project settings dialog. */
  readonly onEdit: (project: Project) => void
  /** Opens the milestones dialog for a project. */
  readonly onMilestones: (project: Project) => void
  /** Opens a task step in the task detail peek. */
  readonly onOpenTask: (taskId: string) => void
  /** True when the viewer cannot mutate records. */
  readonly ro?: boolean | undefined
}

const GROUP_LABEL_KEY: Readonly<Record<ProjectGroupKind, 'proj.group.active' | 'proj.group.planned' | 'proj.group.finished'>> = {
  active: 'proj.group.active',
  planned: 'proj.group.planned',
  finished: 'proj.group.finished',
}

/**
 * Render the Projects timeline split view with expandable project steps.
 * @param props - project summaries, zoom level, and action callbacks.
 * @returns the Projects timeline element.
 */
export function ProjectTimeline({
  summaries,
  zoom,
  onOpen,
  onViewTasks,
  onEdit,
  onMilestones,
  onOpenTask,
  ro = false,
}: ProjectTimelineProps) {
  const t = useT()
  const fmt = useFmtDate()
  const work = useWork()
  const personOf = usePersonOf()
  const personName = useName()

  const defaultExpandedId = useMemo(
    () => summaries.find(item => item.group === 'active' && item.datedTasks.length > 0)?.project.id ?? null,
    [summaries],
  )
  const [expandedIds, setExpandedIds] = useState<ReadonlySet<string> | null>(null)
  const openStepIds = useMemo<ReadonlySet<string>>(
    () => expandedIds ?? (defaultExpandedId === null ? new Set() : new Set([defaultExpandedId])),
    [expandedIds, defaultExpandedId],
  )
  const [collapsedGroups, setCollapsedGroups] = useState<ReadonlySet<ProjectGroupKind>>(() => new Set())
  const [hoveredKey, setHoveredKey] = useState<string | null>(null)
  const [openMenuKey, setOpenMenuKey] = useState<string | null>(null)

  const toggleSteps = (projectId: string): void => {
    const next = new Set(openStepIds)
    if (next.has(projectId)) next.delete(projectId)
    else next.add(projectId)
    setExpandedIds(next)
  }

  const toggleGroup = (group: ProjectGroupKind): void => {
    const next = new Set(collapsedGroups)
    if (next.has(group)) next.delete(group)
    else next.add(group)
    setCollapsedGroups(next)
  }

  const range = useMemo(() => {
    let minDay = zoom === 'week' ? -10 : -16
    let maxDay = zoom === 'week' ? 28 : 54
    for (const item of summaries) {
      minDay = Math.min(minDay, item.startDay - 2)
      maxDay = Math.max(maxDay, (item.lateEndDay ?? item.endDay) + 4)
      for (const ms of item.milestones) {
        minDay = Math.min(minDay, ms.at - 2)
        maxDay = Math.max(maxDay, ms.at + 3)
      }
    }
    const span = Math.max(14, maxDay - minDay + 1)
    return { minDay, maxDay, span }
  }, [summaries, zoom])

  const dayPx = zoom === 'week' ? 22 : 11
  const chartMinWidth = range.span * dayPx
  const pctOf = (day: number): number => ((day - range.minDay) / range.span) * 100
  const widthPctOf = (from: number, to: number): number => Math.max(1.2, ((to - from + 1) / range.span) * 100)
  const todayPct = pctOf(0.5)
  const todayLabel = formatDay(work.today, work.locale, { day: 'numeric', month: 'short' })

  const axis = useMemo(() => {
    const months: { readonly key: string; readonly label: string; readonly leftPct: number }[] = []
    const ticks: { readonly day: number; readonly leftPct: number; readonly label?: string }[] = []
    let lastMonth = ''
    for (let offset = range.minDay; offset <= range.maxDay; offset += 1) {
      const epochDay = work.today + offset
      const monthName = formatDay(epochDay, work.locale, { month: 'long' })
      const offsetPct = ((offset - range.minDay) / range.span) * 100
      if (monthName !== lastMonth) {
        lastMonth = monthName
        months.push({ key: `${epochDay}-${monthName}`, label: monthName, leftPct: offsetPct })
      }
      const weekday = ((epochDay % 7) + 11) % 7
      if (weekday === 1) {
        const dayNum = new Date(epochDay * 86_400_000).getUTCDate()
        ticks.push({
          day: offset,
          leftPct: offsetPct,
          ...(zoom === 'week' ? { label: String(dayNum) } : {}),
        })
      }
    }
    return { months, ticks }
  }, [range, work.today, work.locale, zoom])

  const groups = useMemo(
    () => PROJECT_GROUP_ORDER
      .map(group => ({ group, items: summaries.filter(item => item.group === group) }))
      .filter(entry => entry.items.length > 0),
    [summaries],
  )

  return (
    <div className={css['pj-pr-split']}>
      <div className={css['pj-pr-scroll']}>
        <div className={css['pj-pr-grid']} style={{ '--pj-pr-chart-min': `${chartMinWidth}px` } as React.CSSProperties}>
          <div className={css['pj-pr-head-l']}>
            <span>{t('proj.col.project')}</span>
            <span className={css['grow']} />
            <span>{t('proj.col.done')}</span>
          </div>
          <div className={css['pj-pr-head-r']}>
            {axis.months.map((m, idx) => {
              const nearToday = Math.abs(m.leftPct - todayPct) < 5
              return (
                <span
                  key={m.key}
                  className={css['pj-pr-month']}
                  style={{ left: `calc(${m.leftPct}% + ${nearToday && idx > 0 ? 38 : 10}px)` }}
                >
                  {m.label}
                </span>
              )
            })}
            {todayPct >= 0 && todayPct <= 100 && (
              <span className={css['pj-pr-today-pill']} style={{ left: `${todayPct}%` }}>
                {todayLabel}
              </span>
            )}
          </div>

          {groups.map(({ group, items }) => {
            const closed = collapsedGroups.has(group)
            return (
              <div key={group} className={css['pj-contents']}>
                <div className={css['pj-pr-group-l']}>
                  <button
                    type="button"
                    className={css['pj-pr-gtoggle']}
                    aria-expanded={!closed}
                    onClick={() => { toggleGroup(group) }}
                  >
                    <ChevronDown
                      size={14}
                      className={css['pj-pr-gchev']}
                      data-closed={closed || undefined}
                    />
                    <span>{t(GROUP_LABEL_KEY[group])}</span>
                    <span className={cx(css['c3'], css['tnum'])} style={{ fontWeight: 400 }}>{items.length}</span>
                  </button>
                </div>
                <div className={css['pj-pr-group-r']} aria-hidden="true">
                  <TimelineBackdrop ticks={axis.ticks} todayPct={todayPct} />
                </div>

                {!closed && items.map((s) => {
                  const p = s.project
                  const Icon = projectIcon(p.id)
                  const hasSteps = s.datedTasks.length > 0
                  const stepsOpen = hasSteps && openStepIds.has(p.id)
                  const rowKey = `p:${p.id}`
                  const hot = hoveredKey === rowKey || openMenuKey === rowKey
                  const barLeft = pctOf(s.startDay)
                  const barWidth = widthPctOf(s.startDay, s.endDay)
                  const lateLeft = pctOf(s.endDay + 1)
                  const lateWidth = s.lateEndDay === null ? 0 : widthPctOf(s.endDay + 1, s.lateEndDay)
                  const weekChange = projectWeekChange(s.weekPoints, t)
                  const rowSubtitle = s.nextMilestone !== undefined && !s.isLate && s.dotTone !== 'bad'
                    ? `${s.nextMilestone.title[0]} · ${fmt(s.nextMilestone.at)}`
                    : s.cardStatus

                  return (
                    <div key={p.id} className={css['pj-contents']}>
                      <div
                        className={css['pj-pr-row-l']}
                        data-hot={hot || undefined}
                        data-archived={s.archived || undefined}
                        onMouseEnter={() => { setHoveredKey(rowKey) }}
                        onMouseLeave={() => { setHoveredKey(prev => (prev === rowKey ? null : prev)) }}
                      >
                        <button
                          type="button"
                          className={css['pj-card-hit']}
                          aria-label={p.name[0]}
                          onClick={() => { onOpen(p) }}
                        />
                        <span className={css['pj-pr-iconcell']} style={hueStyle(s.hue)}>
                          {hasSteps ? (
                            <button
                              type="button"
                              className={css['pj-pr-stepbtn']}
                              aria-expanded={stepsOpen}
                              aria-label={t(stepsOpen ? 'proj.collapseSteps' : 'proj.expandSteps', { name: p.name[0] })}
                              onClick={(event) => { event.stopPropagation(); toggleSteps(p.id) }}
                            >
                              <Icon size={16} className={css['pj-pr-icglyph']} />
                              <ChevronRight
                                size={14}
                                className={css['pj-pr-icchev']}
                                data-open={stepsOpen || undefined}
                              />
                            </button>
                          ) : (
                            <Icon size={16} />
                          )}
                        </span>

                        <span className={css['pj-pr-meta']}>
                          <span className={cx(css['pj-pr-name'], css['trunc'])}>{p.name[0]}</span>
                          <span className={cx(css['pj-pr-sub'], css['trunc'])}>
                            {s.dotTone !== '' && <span className={css['pj-sdot']} data-tone={s.dotTone} aria-hidden="true" />}
                            <span className={css['trunc']}>{rowSubtitle}</span>
                          </span>
                        </span>

                        <span className={css['pj-pr-who']}><Who id={p.lead} size={22} /></span>
                        <span className={css['pj-pr-pct']}>
                          {s.totalCount > 0 ? `${s.pct}%` : ''}
                          {weekChange !== undefined && <span className={css['pj-pr-chg']}><ChangeChip {...weekChange} /></span>}
                        </span>

                        <ProjectRowActions
                          project={p}
                          onViewTasks={onViewTasks}
                          onMilestones={onMilestones}
                          onEdit={onEdit}
                          onOpenChange={(open) => { setOpenMenuKey(prev => (open ? rowKey : prev === rowKey ? null : prev)) }}
                          ro={ro}
                        />
                      </div>

                      <div
                        className={css['pj-pr-row-r']}
                        data-hot={hot || undefined}
                        onMouseEnter={() => { setHoveredKey(rowKey) }}
                        onMouseLeave={() => { setHoveredKey(prev => (prev === rowKey ? null : prev)) }}
                      >
                        <TimelineBackdrop ticks={axis.ticks} todayPct={todayPct} />
                        <button
                          type="button"
                          className={css['pj-pr-span']}
                          style={{ ...hueStyle(s.hue), left: `${barLeft}%`, width: `${barWidth}%` }}
                          data-finished={s.group === 'finished' || undefined}
                          onClick={() => { onOpen(p) }}
                          aria-label={`${p.name[0]} · ${rowSubtitle}`}
                        >
                          <i className={css['pj-pr-barfill']} style={{ width: `${s.pct}%` }} />
                          <span className={cx(css['pj-pr-barlbl'], css['trunc'])}>{s.barLabel}</span>
                        </button>
                        {s.lateEndDay !== null && (
                          <span
                            className={css['pj-pr-late']}
                            style={{ ...hueStyle(s.hue), left: `${lateLeft}%`, width: `${lateWidth}%` }}
                            aria-hidden="true"
                          />
                        )}
                        {s.milestones.map(ms => (
                          <button
                            key={ms.id}
                            type="button"
                            className={css['pj-pr-dm']}
                            data-done={ms.at < 0 && s.group === 'finished' || undefined}
                            style={{ ...hueStyle(s.hue), left: `${pctOf(ms.at + 0.5)}%` }}
                            title={`${ms.title[0]} · ${fmt(ms.at)}`}
                            aria-label={`${ms.title[0]} · ${fmt(ms.at)}`}
                            disabled={ro}
                            onClick={() => { onMilestones(p) }}
                          />
                        ))}
                      </div>

                      {stepsOpen && s.datedTasks.map((step) => {
                        const stepKey = `t:${step.id}`
                        const stepHot = hoveredKey === stepKey
                        const stepProg = taskStepProgress(step)
                        const note = buildStepNote(step, {
                          approvals: work.approvals,
                          waitingSessions: work.waitingSessions,
                          runs: work.runs,
                          personOf,
                          personName,
                          fmt,
                          t,
                        })
                        const isBlocked = step.blocked === true && step.status !== 'done' && step.status !== 'canceled'
                        const activeStep = stepProg.share > 0 || step.status === 'progress' || step.status === 'review'
                        return (
                          <div key={step.id} className={css['pj-contents']}>
                            <div
                              className={css['pj-pr-step-l']}
                              data-hot={stepHot || undefined}
                              onMouseEnter={() => { setHoveredKey(stepKey) }}
                              onMouseLeave={() => { setHoveredKey(prev => (prev === stepKey ? null : prev)) }}
                            >
                              <button
                                type="button"
                                className={css['pj-card-hit']}
                                aria-label={step.title[0]}
                                onClick={() => { onOpenTask(step.id) }}
                              />
                              <span />
                              <span className={cx(css['pj-pr-stepmeta'], css['trunc'])}>
                                <span className={css['pj-pr-steptitle']}>{step.title[0]}</span>
                                <span className={css['pj-pr-stepnote']} data-danger={note.danger || undefined}>
                                  {note.text}
                                </span>
                              </span>
                              <span className={css['pj-pr-who']}><Who id={step.assignee} size={20} /></span>
                              <span className={cx(css['pj-pr-steppct'], css['tnum'])}>
                                {stepProg.pct === null ? '–' : `${stepProg.pct}%`}
                              </span>
                            </div>

                            <div
                              className={css['pj-pr-step-r']}
                              data-hot={stepHot || undefined}
                              onMouseEnter={() => { setHoveredKey(stepKey) }}
                              onMouseLeave={() => { setHoveredKey(prev => (prev === stepKey ? null : prev)) }}
                            >
                              <TimelineBackdrop ticks={axis.ticks} todayPct={todayPct} />
                              <button
                                type="button"
                                className={css['pj-pr-stepbar']}
                                style={{
                                  ...hueStyle(s.hue),
                                  left: `${pctOf(step.start)}%`,
                                  width: `${widthPctOf(step.start, step.due)}%`,
                                }}
                                data-blocked={isBlocked || undefined}
                                data-outlined={(!isBlocked && !activeStep) || undefined}
                                aria-label={`${step.title[0]}, ${fmt(step.start)} - ${fmt(step.due)}`}
                                onClick={() => { onOpenTask(step.id) }}
                              >
                                {stepProg.share > 0 && (
                                  <i
                                    className={css['pj-pr-stepfill']}
                                    style={{ width: `${stepProg.share * 100}%` }}
                                  />
                                )}
                              </button>
                            </div>
                          </div>
                        )
                      })}
                    </div>
                  )
                })}
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}

function TimelineBackdrop({
  ticks,
  todayPct,
}: {
  readonly ticks: readonly { readonly day: number; readonly leftPct: number }[]
  readonly todayPct: number
}) {
  return (
    <>
      {ticks.map((tick, idx) => (
        <span
          key={tick.day}
          className={css['pj-pr-tick']}
          style={{ left: `${tick.leftPct}%`, opacity: idx === 0 ? 0 : 0.7 }}
        />
      ))}
      {todayPct >= 0 && todayPct <= 100 && (
        <span className={css['pj-pr-today-line']} style={{ left: `${todayPct}%` }} />
      )}
    </>
  )
}
