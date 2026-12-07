/** Compact phase-grouped calendar over recorded task and milestone dates. */
import { appLocale } from './format-locale.ts'
import { useId, useMemo, useRef, useState, type CSSProperties } from 'react'
import { Button, Tooltip, IconChevronLeftOutlineRegular, IconChevronRightOutlineRegular,
  IconChevronDownOutlineRegular, IconChecklistOutlineRegular, IconGoalOutlineRegular } from '@moonweaveai/cantilune-client-ui-primitives'
import type { SpaceTranslate } from './SpacePage.tsx'
import type { ProjectMap, ProjectMapNode } from './project-map.ts'
import { projectNodeStatus } from './project-map-labels.ts'
import { projectTimelineAnchor, projectTimelineDates, projectTimelineDay, projectTimelineEdges, projectTimelineGroups,
  projectTimelineRows, projectTimelineWindow,
  type ProjectTimelineRows, type ProjectTimelineScale, type ProjectTimelineWindow } from './project-timeline.ts'
import css from './SpaceProjectTimeline.module.css'

type TimelineProps = {
  readonly model: ProjectMap
  readonly selected: string | null
  readonly t: SpaceTranslate
  readonly onSelect: (id: string) => void
}
type BarPosition = { readonly left: number; readonly width: number; readonly point: number | null; readonly outside: boolean }
type TimelinePosition = BarPosition & { readonly y: number }
const UNDATED_HEADER_HEIGHT = 64
const FULL_MONTH_LABEL_WIDTH = 104
const date = (at: number): string => new Date(at).toLocaleDateString(appLocale(), { month: 'short', day: 'numeric', year: 'numeric' })
const month = (at: number): string => new Date(at).toLocaleDateString(appLocale(), { month: 'long', year: 'numeric' })

/**
 * Explore recorded dates and undated dependency stages in independently collapsible phase groups.
 * @param props - Authorized diagram facts, current selection, localized labels, and selection callback.
 * @returns A compact calendar with month navigation, factual date markers, and bounded internal scrolling.
 */
export function SpaceProjectTimeline({ model, selected, t, onSelect }: TimelineProps) {
  const [today, setToday] = useState(() => Date.now())
  const [anchor, setAnchor] = useState(() => projectTimelineAnchor(model.nodes, today))
  const [scale, setScale] = useState<ProjectTimelineScale>('month')
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set())
  const viewport = useRef<HTMLDivElement>(null)
  const calendar = useMemo(() => projectTimelineWindow(anchor, scale), [anchor, scale])
  const dated = useMemo(() => projectTimelineRows(projectTimelineGroups(model.nodes, true), collapsed), [model, collapsed])
  const undated = useMemo(() => projectTimelineRows(projectTimelineGroups(model.nodes, false), collapsed), [model, collapsed])
  const todayIndex = projectTimelineDay(today) - calendar.start
  const todayVisible = todayIndex >= 0 && todayIndex < calendar.days.length
  const datedHeight = Math.max(dated.headers.length === 0 ? 48 : 110, dated.height)
  const navigate = (offset: number): void => {
    const current = new Date(anchor)
    const targetMonth = current.getMonth() + offset * (scale === 'month' ? 1 : 3)
    const lastDay = new Date(current.getFullYear(), targetMonth + 1, 0).getDate()
    setAnchor(new Date(current.getFullYear(), targetMonth, Math.min(current.getDate(), lastDay)).getTime())
    if (viewport.current !== null) viewport.current.scrollLeft = 0
  }
  const jump = (at: number): void => {
    setAnchor(at)
    if (viewport.current !== null) viewport.current.scrollLeft = 0
  }
  const toggle = (id: string): void => {
    setCollapsed((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id); else next.add(id)
      return next
    })
  }
  return <div className={css.root} style={{ '--undated-header-height': `${UNDATED_HEADER_HEIGHT}px` } as CSSProperties}>
    <div className={css.toolbar}>
      <span className={css.period}>{month(anchor)}{scale === 'quarter'
        ? ` — ${month(calendar.months.at(-1)?.at ?? anchor)}` : ''}</span>
      <div className={css.navigation}>
        <select aria-label={t('workbench.projectMap.scale')} value={scale} onChange={(event) => {
          setScale(event.target.value === 'quarter' ? 'quarter' : 'month')
          if (viewport.current !== null) viewport.current.scrollLeft = 0
        }}>
          <option value="month">{t('workbench.projectMap.month')}</option>
          <option value="quarter">{t('workbench.projectMap.quarter')}</option>
        </select>
        <Tooltip label={t('workbench.projectMap.previousPeriod')}><Button size="sm" variant="ghost"
          aria-label={t('workbench.projectMap.previousPeriod')} onClick={() => { navigate(-1) }}>
          <IconChevronLeftOutlineRegular size={14} /></Button></Tooltip>
        <Button size="sm" variant="ghost" onClick={() => {
          const now = Date.now(); setToday(now); jump(now)
        }}>{t('workbench.projectMap.today')}</Button>
        <Tooltip label={t('workbench.projectMap.nextPeriod')}><Button size="sm" variant="ghost"
          aria-label={t('workbench.projectMap.nextPeriod')} onClick={() => { navigate(1) }}>
          <IconChevronRightOutlineRegular size={14} /></Button></Tooltip>
      </div>
    </div>
    <div className={css.viewport} role="region" aria-label={t('workbench.projectMap.gantt')} tabIndex={0} ref={viewport}>
      <div className={css.calendar} style={{ width: calendar.width, '--day-width': `${calendar.dayWidth}px` } as CSSProperties}>
        <div className={css.axis}>
          <div className={css.months}>{calendar.months.map((item) => {
            const width = item.count * calendar.dayWidth
            const narrow = width < FULL_MONTH_LABEL_WIDTH
            const label = month(item.at)
            const text = narrow ? new Date(item.at).toLocaleDateString(appLocale(), { month: 'short' }) : label
            return <span key={item.at} title={label} data-narrow={narrow}
              style={{ left: item.start * calendar.dayWidth, width }}>{text}</span>
          })}</div>
          <div className={css.days}>{calendar.days.map((day, index) => <time key={day.at} dateTime={new Date(day.at).toISOString()}
            data-weekend={day.weekend} data-today={index === todayIndex} style={{ width: calendar.dayWidth }}>
            <span>{scale === 'month' || day.number === 1 || day.number % 3 === 0 ? day.number : ''}</span>
          </time>)}</div>
        </div>
        <div className={css.dated} style={{ height: datedHeight }}>
          <div className={css.calendarGrid} aria-hidden="true">{calendar.days.flatMap((day, index) => day.weekend
            ? [<i key={day.at} style={{ left: index * calendar.dayWidth, width: calendar.dayWidth }} />] : [])}</div>
          {todayVisible ? <div className={css.todayLine} style={{ left: (todayIndex + 0.5) * calendar.dayWidth }}
            role="img" aria-label={t('workbench.projectMap.today')} /> : null}
          <TimelineRows rows={dated} model={model} calendar={calendar} selected={selected} t={t}
            onSelect={onSelect} onToggle={toggle} onJump={jump} dated />
          <CrossSectionDependencies model={model} dated={dated} undated={undated} calendar={calendar}
            selected={selected} offset={datedHeight + UNDATED_HEADER_HEIGHT} />
          {dated.items.length === 0 && dated.headers.length === 0
            ? <p className={css.empty}>{t('workbench.projectMap.unscheduled')}</p> : null}
        </div>
      </div>
      {undated.headers.length === 0 ? null : <div className={css.unscheduled}
        style={{ width: Math.max(calendar.width, model.stages * 220 + 32) }}>
        <div className={css.undatedHeader}><strong>{t('workbench.projectMap.unscheduled')}</strong>
          <span>{t('workbench.projectMap.dependencyOrder')}</span></div>
        <div className={css.stages} aria-hidden="true">{Array.from({ length: model.stages }, (_, stage) =>
          <span key={stage} style={{ left: stage * 220 + 16, width: 208 }}>{t('workbench.projectMap.stage', { stage: stage + 1 })}</span>)}</div>
        <div className={css.undatedRows} style={{ height: undated.height }}>
          <TimelineRows rows={undated} model={model} calendar={calendar} selected={selected} t={t}
            onSelect={onSelect} onToggle={toggle} onJump={jump} dated={false} />
        </div>
      </div>}
    </div>
  </div>
}

function TimelineRows({ rows, model, calendar, selected, t, onSelect, onToggle, onJump, dated }: TimelineProps & {
  readonly rows: ProjectTimelineRows
  readonly calendar: ProjectTimelineWindow
  readonly onToggle: (id: string) => void
  readonly onJump: (at: number) => void
  readonly dated: boolean
}) {
  const positions = new Map(rows.items.map(item => [item.node.id,
    { ...barPosition(item.node, calendar, dated), y: item.y + 18 }] as const))
  return <>
    <DependencyLines edges={model.edges} positions={positions} selected={selected}
      height={rows.height} width={dated ? calendar.width : Math.max(calendar.width, model.stages * 220 + 32)} />
    {rows.headers.map(({ group, y, expanded }) => <div key={group.id} className={css.groupHeader} style={{ top: y }} data-tone={group.tone}>
      <button type="button" aria-expanded={expanded} onClick={() => { onToggle(group.id) }}>
        <IconChevronDownOutlineRegular size={12} /><span>{group.title ?? t('workbench.projectMap.unassigned')}</span>
        <small>{group.nodes.length}</small></button>
    </div>)}
    {rows.items.map(({ node, y }) => {
      const position = barPosition(node, calendar, dated), dates = projectTimelineDates(node)
      const status = projectNodeStatus(node, t), label = `${node.title} · ${status}`
      const dueAt = node.dueAt
      const due = dueAt === null ? null : projectTimelineDay(dueAt) - calendar.start
      const recorded = dates === null ? null : node.startedAt !== null && node.finishedAt !== null && dates.start !== dates.end
        ? t('work.timeline.recordedRange', { start: date(node.startedAt), end: date(node.finishedAt) })
        : node.dueAt !== null && node.startedAt === null && node.finishedAt === null
          ? t('workbench.projectMap.due', { date: date(node.dueAt) }) : t('workbench.projectMap.recordedDate', { date: date(dates.at) })
      if (position.outside && dates !== null) return <div key={node.id} className={css.outsideRow} style={{ top: y }}>
        <Tooltip label={t('workbench.projectMap.goToDate', { date: date(dates.at) })}>
          <button type="button" className={css.outside} aria-label={label} data-tone={node.tone}
            onClick={() => { onSelect(node.id); onJump(dates.at) }}>
            <span className={css.outsideTitle}>{node.title}</span><small>{recorded}</small>
            <span className={css.outsideNote}>{t('workbench.projectMap.outsidePeriod')}</span><IconChevronRightOutlineRegular size={12} />
          </button></Tooltip></div>
      return <div key={node.id} className={css.itemRow} style={{ top: y }} data-tone={node.tone} data-kind={node.kind}>
        {position.point === null ? null : <span className={css.datePin} style={{ left: position.point }}
          role="img" aria-label={recorded ?? label} />}
        <Tooltip label={recorded === null ? label : `${label} · ${recorded}`}>
          <button type="button" className={css.bar} style={{ left: position.left, width: position.width }}
            data-point={position.point !== null} data-undated={!dated} data-selected={node.id === selected}
            data-short={position.width < 240}
            data-complete={node.completion === 1 && !node.attention} data-attention={node.attention} data-cycle={node.cycle}
            aria-label={label} aria-pressed={selected === node.id} onClick={() => { onSelect(node.id) }}>
            {node.kind === 'task' ? <IconChecklistOutlineRegular size={14} /> : <IconGoalOutlineRegular size={14} />}
            <span className={css.itemTitle}>{node.title}</span>{position.width < 240 ? null : <small>{status}</small>}
          </button>
        </Tooltip>
        {!dated || dueAt === null || due === null || due < 0 || due >= calendar.days.length
          || node.startedAt === null && node.finishedAt === null ? null : <span className={css.dueMarker}
            style={{ left: (due + 0.5) * calendar.dayWidth }} role="img"
            aria-label={t('workbench.projectMap.due', { date: date(dueAt) })} />}
      </div>
    })}
  </>
}

function CrossSectionDependencies({ model, dated, undated, calendar, selected, offset }: {
  readonly model: ProjectMap
  readonly dated: ProjectTimelineRows
  readonly undated: ProjectTimelineRows
  readonly calendar: ProjectTimelineWindow
  readonly selected: string | null
  readonly offset: number
}) {
  const datedIds = new Set(dated.items.map(item => item.node.id)), undatedIds = new Set(undated.items.map(item => item.node.id))
  const positions = new Map<string, TimelinePosition>([
    ...dated.items.map(item => [item.node.id, { ...barPosition(item.node, calendar, true), y: item.y + 18 }] as const),
    ...undated.items.map(item => [item.node.id, { ...barPosition(item.node, calendar, false), y: offset + item.y + 18 }] as const),
  ])
  const edges = model.edges.filter(edge => datedIds.has(edge.source) && undatedIds.has(edge.target)
    || undatedIds.has(edge.source) && datedIds.has(edge.target))
  if (edges.length === 0) return null
  return <DependencyLines edges={edges} positions={positions} selected={selected} height={offset + undated.height}
    width={Math.max(calendar.width, model.stages * 220 + 32)} />
}

function DependencyLines({ edges, positions, selected, height, width }: {
  readonly edges: ProjectMap['edges']
  readonly positions: ReadonlyMap<string, TimelinePosition>
  readonly selected: string | null
  readonly height: number
  readonly width: number
}) {
  const arrow = `${useId().replaceAll(':', '')}-arrow`
  return <svg className={css.links} width={width} height={height} aria-hidden="true">
    <defs><marker id={arrow} viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto">
      <path d="M 1 1 L 9 5 L 1 9" className={css.arrow} /></marker></defs>
    {projectTimelineEdges(edges, selected).map((edge) => {
      const source = positions.get(edge.source), target = positions.get(edge.target)
      if (source === undefined || target === undefined || source.outside || target.outside) return null
      const x1 = source.left + source.width, x2 = target.left
      const bend = Math.max(18, Math.min(72, Math.abs(x2 - x1) / 2))
      const from = Math.min(width - 4, x1 + bend), to = Math.max(4, x2 - bend)
      return <path key={edge.id} data-kind={edge.kind} data-selected={edge.source === selected || edge.target === selected}
        d={`M ${x1} ${source.y} C ${from} ${source.y}, ${to} ${target.y}, ${x2} ${target.y}`}
        markerEnd={`url(#${arrow})`} />
    })}
  </svg>
}

function barPosition(node: ProjectMapNode, calendar: ProjectTimelineWindow, dated: boolean): BarPosition {
  if (!dated) return { left: node.stage * 220 + 16, width: 208, point: null, outside: false }
  const dates = projectTimelineDates(node)
  if (dates === null || dates.end < calendar.start || dates.start >= calendar.end) {
    return { left: 16, width: 208, point: null, outside: true }
  }
  if (dates.start === dates.end) {
    const point = (dates.start - calendar.start + 0.5) * calendar.dayWidth
    return { left: point - 12, width: 24, point, outside: false }
  }
  const left = Math.max(0, dates.start - calendar.start) * calendar.dayWidth + 4
  const right = Math.min(calendar.days.length, dates.end - calendar.start + 1) * calendar.dayWidth - 4
  return { left, width: right - left, point: null, outside: false }
}
