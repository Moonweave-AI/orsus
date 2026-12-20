/**
 * Specialized database views used by {@link DatabaseSurface}: List, Feed, Dashboard, Timeline (Gantt),
 * pure-SVG interactive Charts (Bar, Line, Donut, Pie with persisted `chartConfig` & aggregations),
 * and live Form submission view using canonical `PersonPicker` / `PersonAvatar` and `EntityRichText`.
 * @module @moonweaveai/orsus-experimental-client-ui-docs/DatabaseViews
 */

import { useMemo, useRef, useState, type ReactNode } from 'react'
import { CheckCircle2, ChevronRight, FileText, Plus, Send } from 'lucide-react'
import { EntityRichText, kit, Button } from '@moonweaveai/orsus-client-ui-primitives'
import type { DocsT } from './locales.ts'
import { personOf } from './people.ts'
import { docIcon } from './tree.ts'
import type {
  DbCellValue, DbChartAggregation, DbChartConfigEntity, DbChartType, DbPropertyEntity, DbRowEntity,
  DbRowRisk, DbRowStatus, Person,
} from './types.ts'
import css from './Docs.module.css'

const { Badge, PersonAvatar, PersonPicker } = kit

const CHART_PALETTE = ['#3b82f6', '#10b981', '#f59e0b', '#8b5cf6', '#ec4899', '#ef4444', '#06b6d4', '#84cc16'] as const
const STATUS_ORDER: readonly DbRowStatus[] = ['todo', 'progress', 'review', 'blocked', 'done']
const RISK_ORDER: readonly DbRowRisk[] = ['low', 'medium', 'high']
const CHART_TYPES: readonly DbChartType[] = ['bar', 'line', 'donut', 'pie']
const CHART_AGGREGATIONS: readonly DbChartAggregation[] = ['count', 'sum', 'avg', 'min', 'max']
const ISO_RE = /^(\d{4})-(\d{2})-(\d{2})$/

function parseIsoDay(iso: string): Date | null {
  const m = ISO_RE.exec(iso.trim())
  if (m === null) return null
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
}

function formatDayShort(iso: string, lang: string): string {
  const d = parseIsoDay(iso)
  if (d === null) return iso
  return new Intl.DateTimeFormat(lang.startsWith('zh') ? 'zh-CN' : 'en-US', { month: 'short', day: 'numeric' }).format(d)
}

function renderAvatar(person: Person, size: number): ReactNode {
  return <PersonAvatar id={person.id} name={person.name} kind={person.kind} avatar={person.avatar} online={person.online} size={size} />
}

/** Shared props for specialized database views. */
export interface DbViewSharedProps {
  readonly t: DocsT
  readonly lang: string
  readonly now: number
  readonly rows: readonly DbRowEntity[]
  readonly schema: readonly DbPropertyEntity[]
  readonly people: readonly Person[]
  readonly renderStatusBadge: (status: DbRowStatus) => ReactNode
  readonly onSelectRow: (id: string) => void
  readonly onOpenRowPage: (row: DbRowEntity) => void
  readonly onAddRow: (init?: Partial<DbRowEntity>) => void
  readonly onPatchRow?: (id: string, patch: Partial<DbRowEntity>) => void
}

/**
 * Compact Notion single-line List view with page icon, title, muted property pills, and hover open action.
 * @param props - view data and row handlers.
 * @returns the list view element.
 */
export function ListDbView(props: DbViewSharedProps): ReactNode {
  const { t, lang, rows, people, renderStatusBadge, onSelectRow, onOpenRowPage, onAddRow } = props
  return (
    <div className={css.dbList} role="list">
      {rows.map((row) => {
        const owner = row.owner ? personOf(people, row.owner) : null
        return (
          <div key={row.id} role="listitem" className={css.dbListRow} onClick={() => { onSelectRow(row.id) }}>
            <span className={css.dbListIcon}>{row.icon ? docIcon({ kind: 'page', icon: row.icon }, 15) : <FileText size={14} />}</span>
            <span className={`${css.name} ${css.grow} ${css.trunc}`}><EntityRichText text={row.title} size="sm" /></span>
            <div className={css.dbListMeta}>
              {row.area.slice(0, 2).map(tag => <Badge key={tag}>{tag}</Badge>)}
              {renderStatusBadge(row.status)}
              {row.date && <span className={css.dbDate}>{formatDayShort(row.date, lang)}</span>}
              {owner && renderAvatar(owner, 18)}
              <button
                type="button"
                className={css.dbOpenPill}
                onClick={(e) => { e.stopPropagation(); onOpenRowPage(row) }}
              >
                {t('db.open')}<ChevronRight size={12} />
              </button>
            </div>
          </div>
        )
      })}
      <button type="button" className={css.dbAddRow} onClick={() => { onAddRow() }}>
        <Plus size={14} />{t('db.newRow')}
      </button>
    </div>
  )
}

/**
 * Editorial Feed / Activity view showing author avatar, date, title, property tags, and `EntityRichText` snippet.
 * @param props - view data and row handlers.
 * @returns the feed view element.
 */
export function FeedDbView(props: DbViewSharedProps): ReactNode {
  const { t, lang, rows, people, renderStatusBadge, onSelectRow, onOpenRowPage } = props
  return (
    <div className={css.dbFeed}>
      {rows.map((row) => {
        const owner = personOf(people, row.owner)
        return (
          <article key={row.id} className={css.dbFeedCard} onClick={() => { onSelectRow(row.id) }}>
            <div className={css.dbFeedHead}>
              {renderAvatar(owner, 24)}
              <div className={css.dbFeedAuthor}>
                <span className={css.name}>{owner.name}</span>
                <span className={css.caption}>{row.date ? formatDayShort(row.date, lang) : t('prop.empty')}</span>
              </div>
              <span className={css.grow} />
              {renderStatusBadge(row.status)}
              <Button variant="ghost" size="xs" onClick={(e) => { e.stopPropagation(); onOpenRowPage(row) }}>{t('db.open')}</Button>
            </div>
            <h3 className={css.dbFeedTitle}><EntityRichText text={row.title} size="sm" /></h3>
            {row.note && <p className={css.dbFeedNote}><EntityRichText text={row.note} size="sm" /></p>}
            <div className={css.dbFeedTags}>
              <Badge>{t(`db.risk.${row.risk}`)}</Badge>
              {row.area.map(tag => <Badge key={tag}>{tag}</Badge>)}
            </div>
          </article>
        )
      })}
    </div>
  )
}

/**
 * Live KPI Dashboard view computing total items, completion %, numeric sum/avg, and group breakdown mini-bars.
 * @param props - view data and row handlers.
 * @returns the dashboard view element.
 */
export function DashboardDbView(props: DbViewSharedProps): ReactNode {
  const { t, rows, schema } = props
  const total = rows.length
  const doneCount = rows.filter(r => r.status === 'done').length
  const completionPct = total > 0 ? Math.round((doneCount / total) * 100) : 0
  const inProgressCount = rows.filter(r => r.status === 'progress').length
  const blockedCount = rows.filter(r => r.status === 'blocked').length

  const numCol = schema.find(c => c.type === 'number')
  const numValues = numCol
    ? rows.map(r => r.values?.[numCol.id]).filter((v): v is number => typeof v === 'number' && !Number.isNaN(v))
    : []
  const numSum = numValues.reduce((acc, n) => acc + n, 0)
  const numAvg = numValues.length > 0 ? Math.round((numSum / numValues.length) * 10) / 10 : 0

  const statusBreakdown = STATUS_ORDER.map((status, idx) => {
    const count = rows.filter(r => r.status === status).length
    const pct = total > 0 ? Math.round((count / total) * 100) : 0
    return { id: status, label: t(`db.status.${status}`), count, pct, color: CHART_PALETTE[idx % CHART_PALETTE.length] ?? '#3b82f6' }
  })

  return (
    <div className={css.dbDash}>
      <div className={css.dbDashKpis}>
        <div className={css.dbKpiCard}>
          <span className={css.caption}>{t('db.dash.total')}</span>
          <strong className={css.dbKpiVal}>{total}</strong>
        </div>
        <div className={css.dbKpiCard}>
          <span className={css.caption}>{t('db.dash.completion')}</span>
          <strong className={css.dbKpiVal}>{`${completionPct}%`}</strong>
          <div className={css.dbKpiBar}><span style={{ width: `${completionPct}%` }} /></div>
        </div>
        <div className={css.dbKpiCard}>
          <span className={css.caption}>{numCol ? `${numCol.name} · ${t('db.calc.sum')}` : t('db.dash.active')}</span>
          <strong className={css.dbKpiVal}>{numCol ? numSum.toLocaleString() : inProgressCount}</strong>
        </div>
        <div className={css.dbKpiCard}>
          <span className={css.caption}>{numCol ? `${numCol.name} · ${t('db.calc.avg')}` : t('db.dash.blocked')}</span>
          <strong className={css.dbKpiVal}>{numCol ? numAvg.toLocaleString() : blockedCount}</strong>
        </div>
      </div>

      <div className={css.dbDashPanel}>
        <div className={css.name}>{t('db.dash.breakdown')}</div>
        <div className={css.dbDashBars}>
          {statusBreakdown.map(item => (
            <div key={item.id} className={css.dbDashBarRow}>
              <span className={css.dbDashBarLabel}>{item.label}</span>
              <div className={css.dbDashBarTrack}>
                <div className={css.dbDashBarFill} style={{ width: `${item.pct}%`, background: item.color }} />
              </div>
              <span className={css.dbDashBarNum}>{`${item.count} (${item.pct}%)`}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}

function toIsoDay(ms: number): string {
  const d = new Date(ms)
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

/**
 * Interactive horizontal Gantt / Timeline view with Week / Month / Quarter zoom, draggable date bars,
 * and right-edge duration resize handles.
 * @param props - view data and row handlers.
 * @returns the timeline view element.
 */
export function TimelineDbView(props: DbViewSharedProps): ReactNode {
  const { t, lang, now, rows, onSelectRow, onPatchRow } = props
  const [zoom, setZoom] = useState<'week' | 'month' | 'quarter'>('month')
  const [dragState, setDragState] = useState<{ readonly id: string; readonly startMs: number; readonly endMs: number } | null>(null)
  const movedRef = useRef(false)
  const spanDays = zoom === 'week' ? 14 : zoom === 'month' ? 35 : 90
  const todayDate = new Date(now)
  const originMs = new Date(todayDate.getFullYear(), todayDate.getMonth(), todayDate.getDate() - Math.floor(spanDays * 0.25)).getTime()
  const dayMs = 86_400_000
  const totalMs = spanDays * dayMs

  const ticks = useMemo(() => {
    const count = zoom === 'week' ? 7 : zoom === 'month' ? 5 : 6
    const step = Math.floor(spanDays / count)
    return Array.from({ length: count }, (_, idx) => {
      const d = new Date(originMs + idx * step * dayMs)
      return new Intl.DateTimeFormat(lang.startsWith('zh') ? 'zh-CN' : 'en-US', { month: 'short', day: 'numeric' }).format(d)
    })
  }, [zoom, spanDays, originMs, lang])

  const todayPct = Math.max(0, Math.min(100, ((todayDate.getTime() - originMs) / totalMs) * 100))

  const startBarDrag = (
    row: DbRowEntity,
    mode: 'move' | 'resize',
    startMs: number,
    endMs: number,
    e: React.PointerEvent,
  ): void => {
    if (onPatchRow === undefined) return
    const trackEl = (e.currentTarget as HTMLElement).closest<HTMLElement>('[data-timeline-track]')
    const trackWidth = trackEl?.getBoundingClientRect().width ?? 0
    if (trackWidth <= 0) return
    e.preventDefault()
    e.stopPropagation()
    const originX = e.clientX
    movedRef.current = false
    let latestStart = startMs
    let latestEnd = endMs

    const onMove = (ev: PointerEvent): void => {
      const dx = ev.clientX - originX
      if (Math.abs(dx) >= 4) movedRef.current = true
      const deltaDays = Math.round((dx / trackWidth) * spanDays)
      if (mode === 'move') {
        latestStart = startMs + deltaDays * dayMs
        latestEnd = endMs + deltaDays * dayMs
      } else {
        latestEnd = Math.max(startMs + dayMs, endMs + deltaDays * dayMs)
      }
      setDragState({ id: row.id, startMs: latestStart, endMs: latestEnd })
    }

    const onUp = (): void => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      setDragState(null)
      if (movedRef.current) {
        onPatchRow(row.id, { date: toIsoDay(latestStart), endDate: toIsoDay(latestEnd) })
      }
    }

    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }

  return (
    <div className={css.dbTimeline}>
      <div className={css.dbTimelineBar}>
        <span className={css.caption}>{t('db.timeline')}</span>
        <span className={css.caption}>{t('db.timeline.dragHint')}</span>
        <span className={css.grow} />
        <div className={css.dbZoomGroup} role="group" aria-label={t('db.timeline.zoom')}>
          {(['week', 'month', 'quarter'] as const).map(z => (
            <button
              key={z}
              type="button"
              className={css.dbZoomBtn}
              data-active={zoom === z || undefined}
              onClick={() => { setZoom(z) }}
            >
              {t(`db.timeline.${z}`)}
            </button>
          ))}
        </div>
      </div>

      <div className={css.dbTimelineAxis}>
        <span className={css.dbTimelineNameHead}>{t('db.col.name')}</span>
        <div className={css.dbTimelineTicks}>
          {ticks.map((lbl, idx) => <span key={idx} className={css.caption}>{lbl}</span>)}
        </div>
      </div>

      <div className={css.dbTimelineRows}>
        {rows.map((row, idx) => {
          const baseStart = parseIsoDay(row.date)?.getTime() ?? todayDate.getTime()
          const baseEnd = (row.endDate ? parseIsoDay(row.endDate)?.getTime() : undefined) ?? (baseStart + 5 * dayMs)
          const start = dragState?.id === row.id ? dragState.startMs : baseStart
          const end = dragState?.id === row.id ? dragState.endMs : baseEnd
          const clampedStart = Math.max(0, Math.min(92, ((start - originMs) / totalMs) * 100))
          const rawWidth = Math.max(8, ((Math.max(end, start + dayMs) - start) / totalMs) * 100)
          const clampedWidth = Math.min(100 - clampedStart, rawWidth)
          const barColor = CHART_PALETTE[idx % CHART_PALETTE.length] ?? '#3b82f6'
          return (
            <div key={row.id} className={css.dbTimelineRow}>
              <button type="button" className={`${css.dbTimelineName} ${css.trunc}`} onClick={() => { onSelectRow(row.id) }}>
                {row.title}
              </button>
              <div className={css.dbTimelineTrack} data-timeline-track="">
                <span className={css.dbTimelineToday} style={{ left: `${todayPct}%` }} aria-hidden="true" />
                <div
                  role="button"
                  tabIndex={0}
                  className={css.dbTimelinePill}
                  data-timeline-bar={row.id}
                  style={{ left: `${clampedStart}%`, width: `${clampedWidth}%`, background: barColor }}
                  title={`${row.title} (${toIsoDay(start)} → ${toIsoDay(end)})`}
                  onPointerDown={(e) => { startBarDrag(row, 'move', baseStart, baseEnd, e) }}
                  onClick={() => { if (!movedRef.current) onSelectRow(row.id) }}
                  onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelectRow(row.id) } }}
                >
                  <span className={`${css.trunc} ${css.grow}`}>{row.title}</span>
                  {onPatchRow !== undefined && (
                    <span
                      className={css.dbTimelineResize}
                      data-timeline-resize={row.id}
                      onPointerDown={(e) => { startBarDrag(row, 'resize', baseStart, baseEnd, e) }}
                    />
                  )}
                </div>
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}

/** Props of {@link ChartDbView}. */
export interface ChartDbViewProps extends DbViewSharedProps {
  readonly kind: 'chart' | 'chart_bar' | 'chart_line' | 'chart_donut' | 'chart_pie'
  /** Optional persisted per-view chart settings (`chartConfig`). */
  readonly chartConfig?: DbChartConfigEntity
  /** Persists updated chart settings back onto the active database view. */
  readonly onChartConfigChange?: (next: DbChartConfigEntity) => void
}

function defaultChartType(kind: ChartDbViewProps['kind']): DbChartType {
  switch (kind) {
    case 'chart_line': return 'line'
    case 'chart_donut': return 'donut'
    case 'chart_pie': return 'pie'
    case 'chart':
    case 'chart_bar': return 'bar'
  }
}

function polarPoint(cx: number, cy: number, r: number, angleDeg: number): { readonly x: number; readonly y: number } {
  const rad = ((angleDeg - 90) * Math.PI) / 180
  return { x: cx + r * Math.cos(rad), y: cy + r * Math.sin(rad) }
}

function pieSlicePath(cx: number, cy: number, r: number, startAngle: number, endAngle: number): string {
  const delta = Math.min(359.99, Math.max(0.01, endAngle - startAngle))
  const start = polarPoint(cx, cy, r, startAngle)
  const end = polarPoint(cx, cy, r, startAngle + delta)
  const largeArc = delta > 180 ? 1 : 0
  return ['M', cx, cy, 'L', start.x, start.y, 'A', r, r, 0, largeArc, 1, end.x, end.y, 'Z'].join(' ')
}

/**
 * Pure-SVG interactive chart view supporting Bar, Line, Donut, and Pie charts with persisted `chartConfig`
 * (type, xProperty/groupProperty, yProperty, aggregation, showLegend, showValues), hover tooltips, and legend.
 * @param props - chart kind, rows, schema, people, persisted chartConfig, and change handler.
 * @returns responsive SVG chart card.
 */
export function ChartDbView(props: ChartDbViewProps): ReactNode {
  const { t, kind, rows, schema, people, chartConfig, onChartConfigChange } = props
  const groupableCols = useMemo(() => [
    { id: 'status', label: t('db.col.status') },
    { id: 'risk', label: t('db.col.risk') },
    { id: 'owner', label: t('db.col.owner') },
    ...schema
      .filter(c => (c.type === 'select' || c.type === 'status' || c.type === 'person') && c.id !== 'status' && c.id !== 'risk' && c.id !== 'owner')
      .map(c => ({ id: c.id, label: c.name })),
  ], [schema, t])
  const numericCols = useMemo(() => schema.filter(c => c.type === 'number'), [schema])

  const [localConfig, setLocalConfig] = useState<DbChartConfigEntity>(() => chartConfig ?? {})
  const effectiveConfig: DbChartConfigEntity = chartConfig ?? localConfig
  const chartType: DbChartType = effectiveConfig.type ?? defaultChartType(kind)
  const xProperty = effectiveConfig.xProperty ?? effectiveConfig.groupProperty ?? 'status'
  const yProperty = effectiveConfig.yProperty ?? numericCols[0]?.id
  const aggregation: DbChartAggregation = effectiveConfig.aggregation ?? 'count'
  const showLegend = effectiveConfig.showLegend !== false
  const showValues = effectiveConfig.showValues !== false

  const [hovered, setHovered] = useState<string | null>(null)
  const [hiddenLabels, setHiddenLabels] = useState<ReadonlySet<string>>(() => new Set())

  const toggleSeries = (label: string): void => {
    setHiddenLabels((prev) => {
      const next = new Set(prev)
      if (next.has(label)) next.delete(label)
      else next.add(label)
      return next
    })
  }

  const soloOrResetSeries = (label: string, allLabels: readonly string[]): void => {
    setHiddenLabels((prev) => {
      const others = allLabels.filter(item => item !== label)
      const alreadySolo = others.length > 0 && others.every(item => prev.has(item)) && !prev.has(label)
      return alreadySolo ? new Set() : new Set(others)
    })
  }

  const patchConfig = (patch: Partial<DbChartConfigEntity>): void => {
    const next: DbChartConfigEntity = {
      type: chartType,
      xProperty,
      ...(yProperty === undefined ? {} : { yProperty }),
      aggregation,
      showLegend,
      showValues,
      ...effectiveConfig,
      ...patch,
    }
    setLocalConfig(next)
    onChartConfigChange?.(next)
  }

  const series = useMemo(() => {
    const buckets = new Map<string, number[]>()
    for (const row of rows) {
      let key: string
      if (xProperty === 'status') key = t(`db.status.${row.status}`)
      else if (xProperty === 'risk') key = t(`db.risk.${row.risk}`)
      else if (xProperty === 'owner') key = row.owner ? personOf(people, row.owner).name : t('prop.empty')
      else {
        const raw = row.values?.[xProperty]
        key = typeof raw === 'string' && raw.trim() !== '' ? raw : t('prop.empty')
      }
      const list = buckets.get(key) ?? []
      const numVal = yProperty !== undefined && typeof row.values?.[yProperty] === 'number'
        ? (row.values[yProperty])
        : 1
      list.push(numVal)
      buckets.set(key, list)
    }
    return [...buckets.entries()].map(([label, vals], idx) => {
      let value: number
      if (aggregation === 'count' || yProperty === undefined) value = vals.length
      else if (aggregation === 'sum') value = vals.reduce((a, b) => a + b, 0)
      else if (aggregation === 'avg') value = Math.round((vals.reduce((a, b) => a + b, 0) / Math.max(1, vals.length)) * 100) / 100
      else if (aggregation === 'min') value = Math.min(...vals)
      else value = Math.max(...vals)
      return {
        label,
        value,
        color: CHART_PALETTE[idx % CHART_PALETTE.length] ?? '#3b82f6',
      }
    })
  }, [rows, xProperty, yProperty, aggregation, people, t])

  const visibleSeries = useMemo(() => series.filter(item => !hiddenLabels.has(item.label)), [series, hiddenLabels])
  const allSeriesLabels = useMemo(() => series.map(item => item.label), [series])
  const maxVal = Math.max(1, ...visibleSeries.map(s => s.value))
  const totalVal = visibleSeries.reduce((acc, s) => acc + s.value, 0)
  const hoveredItem = hovered === null ? null : visibleSeries.find(s => s.label === hovered) ?? null

  const renderInteractiveLegend = (): ReactNode => showLegend ? (
    <div className={css.dbChartLegend} title={t('db.chart.legendHint')}>
      {series.map((item) => {
        const isHidden = hiddenLabels.has(item.label)
        return (
          <button
            key={item.label}
            type="button"
            className={css.dbLegendRow}
            data-hidden={isHidden || undefined}
            aria-pressed={!isHidden}
            onClick={() => { toggleSeries(item.label) }}
            onDoubleClick={() => { soloOrResetSeries(item.label, allSeriesLabels) }}
            onMouseEnter={() => { if (!isHidden) setHovered(item.label) }}
            onMouseLeave={() => { setHovered(null) }}
          >
            <span className={css.dbLegendDot} style={{ background: item.color, opacity: isHidden ? 0.3 : 1 }} />
            <span className={css.grow}>{item.label}</span>
            {showValues && (
              <span className={css.caption}>{`${item.value} (${!isHidden && totalVal > 0 ? Math.round((item.value / totalVal) * 100) : 0}%)`}</span>
            )}
          </button>
        )
      })}
      {hiddenLabels.size > 0 && (
        <Button variant="ghost" size="xs" onClick={() => { setHiddenLabels(new Set()) }}>{t('db.chart.resetSeries')}</Button>
      )}
    </div>
  ) : null

  return (
    <div className={css.dbChartWrap}>
      <div className={css.dbChartHead}>
        <span className={css.caption}>{t('db.chart.type')}</span>
        <select
          className={css.dbChartSelect}
          aria-label={t('db.chart.type')}
          value={chartType}
          onChange={(e) => { patchConfig({ type: e.target.value as DbChartType }) }}
        >
          {CHART_TYPES.map(ct => <option key={ct} value={ct}>{t(`db.chart.type.${ct}`)}</option>)}
        </select>
        <span className={css.caption}>{t('db.chart.groupBy')}</span>
        <select
          className={css.dbChartSelect}
          aria-label={t('db.chart.groupBy')}
          value={xProperty}
          onChange={(e) => { patchConfig({ xProperty: e.target.value, groupProperty: e.target.value }) }}
        >
          {groupableCols.map(c => <option key={c.id} value={c.id}>{c.label}</option>)}
        </select>
        <select
          className={css.dbChartSelect}
          aria-label={t('db.chart.aggregation')}
          value={aggregation}
          onChange={(e) => { patchConfig({ aggregation: e.target.value as DbChartAggregation }) }}
        >
          {CHART_AGGREGATIONS.map(agg => <option key={agg} value={agg}>{t(`db.chart.agg.${agg}`)}</option>)}
        </select>
        {aggregation !== 'count' && numericCols.length > 0 && (
          <select
            className={css.dbChartSelect}
            aria-label={t('db.chart.yAxis')}
            value={yProperty ?? ''}
            onChange={(e) => { if (e.target.value !== '') patchConfig({ yProperty: e.target.value }) }}
          >
            {numericCols.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        )}
        <span className={css.grow} />
        {hoveredItem !== null && (
          <span className={css.dbChartTip} role="status">
            {`${hoveredItem.label}: ${hoveredItem.value} (${totalVal > 0 ? Math.round((hoveredItem.value / totalVal) * 100) : 0}%)`}
          </span>
        )}
      </div>

      {chartType === 'bar' && (
        <>
          <svg viewBox={`0 0 560 ${Math.max(120, visibleSeries.length * 40 + 24)}`} className={css.dbChartSvg} role="img" aria-label={t('db.chart_bar')}>
            {visibleSeries.map((item, idx) => {
              const y = 14 + idx * 40
              const barW = Math.max(8, (item.value / maxVal) * 360)
              const active = hovered === item.label
              return (
                <g key={item.label} onMouseEnter={() => { setHovered(item.label) }} onMouseLeave={() => { setHovered(null) }}>
                  <text x={118} y={y + 18} textAnchor="end" fill="var(--dsw-text-2)" fontSize="12">{item.label.slice(0, 14)}</text>
                  <rect x={130} y={y + 3} width={360} height={22} rx={6} fill="var(--dsw-bg-raised)" />
                  <rect x={130} y={y + 3} width={barW} height={22} rx={6} fill={item.color} opacity={hovered && !active ? 0.45 : 0.92} />
                  {showValues && <text x={138 + barW} y={y + 18} fill="var(--dsw-text-1)" fontSize="12" fontWeight="600">{item.value}</text>}
                </g>
              )
            })}
          </svg>
          {renderInteractiveLegend()}
        </>
      )}

      {chartType === 'line' && (() => {
        const w = 560
        const h = 210
        const padL = 44
        const padR = 24
        const padT = 20
        const padB = 34
        const plotW = w - padL - padR
        const plotH = h - padT - padB
        const pts = visibleSeries.map((item, idx) => ({
          ...item,
          x: padL + (visibleSeries.length <= 1 ? plotW / 2 : (idx / (visibleSeries.length - 1)) * plotW),
          y: padT + plotH - (item.value / maxVal) * plotH,
        }))
        const linePath = pts.map((p, idx) => `${idx === 0 ? 'M' : 'L'} ${p.x} ${p.y}`).join(' ')
        const firstPt = pts[0]
        const lastPt = pts[pts.length - 1]
        const areaPath = firstPt !== undefined && lastPt !== undefined
          ? `${linePath} L ${lastPt.x} ${padT + plotH} L ${firstPt.x} ${padT + plotH} Z`
          : ''
        return (
          <>
            <svg viewBox={`0 0 ${w} ${h}`} className={css.dbChartSvg} role="img" aria-label={t('db.chart_line')}>
              {[0, 0.5, 1].map((f, idx) => {
                const y = padT + plotH * (1 - f)
                return (
                  <g key={idx}>
                    <line x1={padL} y1={y} x2={w - padR} y2={y} stroke="var(--dsw-border-subtle)" strokeDasharray="3 3" />
                    <text x={padL - 8} y={y + 4} textAnchor="end" fill="var(--dsw-text-3)" fontSize="11">{Math.round(maxVal * f)}</text>
                  </g>
                )
              })}
              {areaPath && <path d={areaPath} fill="var(--dsw-accent, #3b82f6)" opacity="0.14" />}
              {linePath && <path d={linePath} fill="none" stroke="var(--dsw-accent, #3b82f6)" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />}
              {pts.map(p => (
                <g key={p.label} onMouseEnter={() => { setHovered(p.label) }} onMouseLeave={() => { setHovered(null) }}>
                  <circle cx={p.x} cy={p.y} r={hovered === p.label ? 6 : 4.5} fill={p.color} stroke="var(--dsw-bg-canvas)" strokeWidth="2" />
                  {showValues && <text x={p.x} y={p.y - 10} textAnchor="middle" fill="var(--dsw-text-1)" fontSize="11" fontWeight="600">{p.value}</text>}
                  <text x={p.x} y={h - 10} textAnchor="middle" fill="var(--dsw-text-2)" fontSize="11">{p.label.slice(0, 10)}</text>
                </g>
              ))}
            </svg>
            {renderInteractiveLegend()}
          </>
        )
      })()}

      {(chartType === 'donut' || chartType === 'pie') && (() => {
        const radius = 64
        const circ = 2 * Math.PI * radius
        let acc = 0
        let angleAcc = 0
        return (
          <div className={css.dbDonutLayout}>
            <svg viewBox="0 0 180 180" className={css.dbDonutSvg} role="img" aria-label={t(chartType === 'pie' ? 'db.chart_pie' : 'db.chart_donut')}>
              {chartType === 'donut' ? (
                <>
                  <circle cx="90" cy="90" r={radius} fill="none" stroke="var(--dsw-bg-raised)" strokeWidth="22" />
                  {visibleSeries.map((item) => {
                    const frac = totalVal > 0 ? item.value / totalVal : 0
                    const dash = frac * circ
                    const offset = -acc * circ
                    acc += frac
                    const active = hovered === item.label
                    return (
                      <circle
                        key={item.label}
                        cx="90"
                        cy="90"
                        r={radius}
                        fill="none"
                        stroke={item.color}
                        strokeWidth={active ? 26 : 22}
                        strokeDasharray={`${dash} ${circ - dash}`}
                        strokeDashoffset={offset}
                        transform="rotate(-90 90 90)"
                        opacity={hovered && !active ? 0.45 : 1}
                        onMouseEnter={() => { setHovered(item.label) }}
                        onMouseLeave={() => { setHovered(null) }}
                      />
                    )
                  })}
                  <text x="90" y="87" textAnchor="middle" fill="var(--dsw-text-1)" fontSize="22" fontWeight="700">{totalVal}</text>
                  <text x="90" y="105" textAnchor="middle" fill="var(--dsw-text-3)" fontSize="11">{t('db.dash.total')}</text>
                </>
              ) : (
                visibleSeries.map((item) => {
                  const frac = totalVal > 0 ? item.value / totalVal : 0
                  const startAngle = angleAcc * 360
                  const endAngle = (angleAcc + frac) * 360
                  angleAcc += frac
                  const active = hovered === item.label
                  return (
                    <path
                      key={item.label}
                      d={pieSlicePath(90, 90, active ? 78 : 74, startAngle, endAngle)}
                      fill={item.color}
                      stroke="var(--dsw-bg-canvas)"
                      strokeWidth="1.5"
                      opacity={hovered && !active ? 0.45 : 1}
                      onMouseEnter={() => { setHovered(item.label) }}
                      onMouseLeave={() => { setHovered(null) }}
                    />
                  )
                })
              )}
            </svg>
            {renderInteractiveLegend()}
          </div>
        )
      })()}
    </div>
  )
}

/** Props of {@link FormDbView}. */
export interface FormDbViewProps {
  readonly t: DocsT
  readonly title: string
  readonly schema: readonly DbPropertyEntity[]
  readonly people: readonly Person[]
  readonly onSubmitRow: (payload: {
    readonly title: string
    readonly status: DbRowStatus
    readonly owner: string
    readonly date: string
    readonly risk: DbRowRisk
    readonly note?: string
    readonly values?: Readonly<Record<string, DbCellValue>>
  }) => Promise<boolean>
}

/**
 * Live Notion-style Form view auto-generated from the database schema; uses canonical {@link PersonPicker}
 * and submitting appends a real row.
 * @param props - database title, schema, people, and submit handler.
 * @returns form view element.
 */
export function FormDbView(props: FormDbViewProps): ReactNode {
  const { t, title, schema, people, onSubmitRow } = props
  const [rowTitle, setRowTitle] = useState('')
  const [status, setStatus] = useState<DbRowStatus>('todo')
  const [owner, setOwner] = useState<string>(people[0]?.id ?? '')
  const [date, setDate] = useState('')
  const [risk, setRisk] = useState<DbRowRisk>('low')
  const [note, setNote] = useState('')
  const [customValues, setCustomValues] = useState<Record<string, DbCellValue>>({})
  const [submitted, setSubmitted] = useState(false)
  const [submitting, setSubmitting] = useState(false)

  const customCols = schema.filter(c => !['name', 'status', 'owner', 'date', 'area', 'risk'].includes(c.id))
  const pickerPeople: readonly kit.PersonPickerItem[] = people.map(p => ({
    id: p.id,
    name: p.name,
    kind: p.kind,
    ...(p.avatar === undefined ? {} : { avatar: p.avatar }),
    ...(p.online === undefined ? {} : { online: p.online }),
  }))

  const handleSubmit = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault()
    const cleanTitle = rowTitle.trim()
    if (cleanTitle === '' || submitting) return
    setSubmitting(true)
    const ok = await onSubmitRow({
      title: cleanTitle,
      status,
      owner,
      date,
      risk,
      ...(note.trim() === '' ? {} : { note: note.trim() }),
      ...(Object.keys(customValues).length === 0 ? {} : { values: customValues }),
    })
    setSubmitting(false)
    if (ok) {
      setRowTitle('')
      setNote('')
      setCustomValues({})
      setSubmitted(true)
    }
  }

  return (
    <form className={css.dbForm} onSubmit={(e) => { void handleSubmit(e) }}>
      <div className={css.dbFormHead}>
        <h3 className={css.dbFormTitle}>{title}</h3>
        <span className={css.caption}>{t('db.form.subtitle')}</span>
      </div>
      {submitted && (
        <div className={css.dbFormSuccess} role="status">
          <CheckCircle2 size={15} />
          <span>{t('db.form.submitted')}</span>
        </div>
      )}
      <label className={css.dbFormField}>
        <span className={css.dbFormLabel}>{t('db.col.name')} *</span>
        <input
          type="text"
          required
          className={css.dbFormInput}
          value={rowTitle}
          onChange={(e) => { setRowTitle(e.target.value); setSubmitted(false) }}
          placeholder={t('db.form.titlePh')}
        />
      </label>
      <div className={css.dbFormGrid}>
        <label className={css.dbFormField}>
          <span className={css.dbFormLabel}>{t('db.col.status')}</span>
          <select className={css.dbFormInput} value={status} onChange={(e) => { setStatus(e.target.value as DbRowStatus) }}>
            {STATUS_ORDER.map(s => <option key={s} value={s}>{t(`db.status.${s}`)}</option>)}
          </select>
        </label>
        <label className={css.dbFormField}>
          <span className={css.dbFormLabel}>{t('db.col.risk')}</span>
          <select className={css.dbFormInput} value={risk} onChange={(e) => { setRisk(e.target.value as DbRowRisk) }}>
            {RISK_ORDER.map(r => <option key={r} value={r}>{t(`db.risk.${r}`)}</option>)}
          </select>
        </label>
        <div className={css.dbFormField}>
          <span className={css.dbFormLabel}>{t('db.col.owner')}</span>
          <PersonPicker
            people={pickerPeople}
            value={owner || null}
            allowUnassigned
            unassignedLabel={t('prop.empty')}
            ariaLabel={t('db.col.owner')}
            agentBadgeLabel={t('person.agent')}
            matchWidth
            onChange={(next) => { setOwner(next ?? '') }}
          />
        </div>
        <label className={css.dbFormField}>
          <span className={css.dbFormLabel}>{t('db.col.date')}</span>
          <input type="date" className={css.dbFormInput} value={date} onChange={(e) => { setDate(e.target.value) }} />
        </label>
      </div>
      {customCols.map(col => (
        <label key={col.id} className={css.dbFormField}>
          <span className={css.dbFormLabel}>{col.name}</span>
          {col.type === 'checkbox' ? (
            <input
              type="checkbox"
              checked={customValues[col.id] === true}
              onChange={(e) => { setCustomValues(prev => ({ ...prev, [col.id]: e.target.checked })) }}
            />
          ) : col.type === 'number' ? (
            <input
              type="number"
              className={css.dbFormInput}
              value={typeof customValues[col.id] === 'number' ? String(customValues[col.id]) : ''}
              onChange={(e) => {
                const n = Number(e.target.value)
                setCustomValues(prev => ({ ...prev, [col.id]: Number.isNaN(n) ? 0 : n }))
              }}
            />
          ) : (
            <input
              type="text"
              className={css.dbFormInput}
              value={typeof customValues[col.id] === 'string' ? customValues[col.id] as string : ''}
              onChange={(e) => { setCustomValues(prev => ({ ...prev, [col.id]: e.target.value })) }}
            />
          )}
        </label>
      ))}
      <label className={css.dbFormField}>
        <span className={css.dbFormLabel}>{t('db.rowNote')}</span>
        <textarea
          className={css.dbFormInput}
          rows={3}
          value={note}
          onChange={(e) => { setNote(e.target.value) }}
          placeholder={t('db.rowNotePh')}
        />
      </label>
      <div className={css.dbFormFoot}>
        <Button variant="primary" size="sm" icon={<Send size={16} />} type="submit" disabled={rowTitle.trim() === '' || submitting}>
          {t('db.form.submit')}
        </Button>
      </div>
    </form>
  )
}
