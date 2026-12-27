/**
 * Specialized database views used by {@link DatabaseSurface}: List, Feed, Dashboard, Timeline,
 * interactive Charts (Bar, Line, Donut, Pie with persisted `chartConfig` & aggregations),
 * and live Form submission view.
 * @module @moonweaveai/orsus-experimental-client-ui-docs/DatabaseViews
 */

import { useMemo, useRef, useState, type ReactNode } from 'react'
import {
  CircleAlert, BarChart3, Calculator, CircleCheck, ChevronLeft, ChevronRight, Clock, FileText, PieChart, Plus,
  Send, Table2, TrendingUp,
} from 'lucide-react'
import { EmptyState,
  Button, CATEGORY_HUES, EntityRichText, ProgressTrack, RankBars, SplitBar, StatCard, StatRow, TrayCard,
  TrendChart, kit, type RankRow, type SharePart, type TrendPoint, type TrendTick,
} from '@moonweaveai/orsus-client-ui-primitives'
import { addDays } from './calendar.ts'
import { COMPUTED_COL_TYPES, isFixedChoice, splitList } from './database-csv.ts'
import {
  OptionPill, evaluateDbFormula, evaluateDbRollup, parseDbFileEntry, readDateMeta, resolveRelationLabel,
} from './database-helpers.tsx'
import css from './Docs.module.css'
import type { DocsT } from './locales.ts'
import { personOf, pickerItems } from './people.ts'
import { docIcon } from './tree.ts'
import type {
  DbCellValue, DbChartAggregation, DbChartConfigEntity, DbChartType, DbPropertyEntity, DbRowEntity,
  DbRowRisk, DbRowStatus, DocEntity, Person,
} from './types.ts'

const { Badge, IconButton, PersonAvatar, PersonPicker, SelectMenu } = kit

const STATUS_ORDER: readonly DbRowStatus[] = ['todo', 'progress', 'review', 'blocked', 'done']
const RISK_ORDER: readonly DbRowRisk[] = ['low', 'medium', 'high']
const CHART_TYPES: readonly DbChartType[] = ['bar', 'line', 'donut', 'pie']
const CHART_AGGREGATIONS: readonly DbChartAggregation[] = ['count', 'sum', 'avg', 'min', 'max']
const ISO_RE = /^(\d{4})-(\d{2})-(\d{2})$/
const DAY_MS = 86_400_000

/** Three marks from zero to the top of a value axis. */
function valueScale(top: number, amount: Intl.NumberFormat): TrendTick[] {
  return [{ at: 0, label: '0' }, { at: 0.5, label: amount.format(top / 2) }, { at: 1, label: amount.format(top) }]
}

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
  return (
    <PersonAvatar
      id={person.id}
      name={person.name}
      kind={person.kind}
      avatar={person.avatar}
      online={person.kind === 'agent' && person.online}
      size={size}
      presence
    />
  )
}

/** Group descriptor passed to grouped Table, List, Gallery, and Board views. */
export interface DbRowGroupBucket {
  readonly key: string
  readonly label: ReactNode
  readonly rows: readonly DbRowEntity[]
  readonly initForAdd: () => Partial<DbRowEntity>
}

/** Shared props for specialized database views. */
export interface DbViewSharedProps {
  readonly t: DocsT
  readonly lang: string
  readonly now: number
  readonly rows: readonly DbRowEntity[]
  readonly schema: readonly DbPropertyEntity[]
  readonly docs?: readonly DocEntity[] | undefined
  readonly people: readonly Person[]
  readonly groups?: readonly DbRowGroupBucket[] | undefined
  readonly renderStatusBadge: (status: DbRowStatus) => ReactNode
  readonly onSelectRow: (id: string) => void
  readonly onOpenRowPage: (row: DbRowEntity) => void
  /** The reader may not write. */
  readonly readOnly?: boolean
  readonly onAddRow: (init?: Partial<DbRowEntity>) => void
  readonly onAddDateColumn?: (() => void) | undefined
  readonly onPatchRow?: ((id: string, patch: Partial<Omit<DbRowEntity, 'values'>> & { readonly values?: Readonly<Record<string, DbCellValue | null>> }) => void) | undefined
}

/**
 * Compact single-line List view with page icon, title, property pills, optional group sections, and open action.
 * @param props - view data and row handlers.
 * @returns the list view element.
 */
export function ListDbView(props: DbViewSharedProps): ReactNode {
  const { t, lang, rows, schema, docs = [], people, groups, renderStatusBadge, onSelectRow, onOpenRowPage, onAddRow, readOnly } = props
  const hasBuiltinStatus = schema.some(c => c.id === 'status')
  const hasBuiltinArea = schema.some(c => c.id === 'area')
  const hasBuiltinDate = schema.some(c => c.id === 'date')
  const hasBuiltinOwner = schema.some(c => c.id === 'owner')
  const customCols = schema.filter(c => !['name', 'status', 'area', 'date', 'owner', 'risk'].includes(c.id) && c.show).slice(0, 3)

  const renderRow = (row: DbRowEntity): ReactNode => {
    const owner = hasBuiltinOwner && row.owner ? personOf(people, row.owner) : null
    return (
      <div key={row.id} role="listitem" className={css.dbListRow} onClick={() => { onSelectRow(row.id) }}>
        <span className={css.dbListIcon}>{row.icon ? docIcon({ kind: 'page', icon: row.icon }, 14) : <FileText size={14} />}</span>
        <span className={`${css.name} ${css.grow} ${css.trunc}`}><EntityRichText text={row.title} size="sm" /></span>
        <div className={css.dbListMeta}>
          {hasBuiltinArea && row.area.slice(0, 2).map(tag => <Badge key={tag}>{tag}</Badge>)}
          {hasBuiltinStatus && renderStatusBadge(row.status)}
          {hasBuiltinDate && row.date && <span className={css.dbDate}>{formatDayShort(row.date, lang)}</span>}
          {customCols.map((col) => {
            if (col.type === 'formula') {
              const expr = col.format ?? (typeof row.values?.[col.id] === 'string' ? (row.values[col.id] as string) : (col.options?.[0] ?? ''))
              const computed = expr !== ''
                ? evaluateDbFormula(expr, row, schema, people, {
                  docs,
                  selfColId: col.id,
                  cycleText: t('db.formula.cycle'),
                  deletedPageText: t('db.deletedPage'),
                })
                : ''
              return computed === '' ? null : <Badge key={col.id}>{computed}</Badge>
            }
            if (col.type === 'rollup') {
              const rolled = evaluateDbRollup(col, row, schema, docs, people, {
                cycleText: t('db.formula.cycle'),
                deletedPageText: t('db.deletedPage'),
              })
              return rolled === '' ? null : <Badge key={col.id}>{rolled}</Badge>
            }
            const val = row.values?.[col.id]
            if (val === undefined || val === '' || val === false) return null
            if ((col.type === 'select' || col.type === 'status') && typeof val === 'string') {
              return <OptionPill key={col.id} col={col} option={val} />
            }
            if ((col.type === 'multi' || col.type === 'multi_select') && Array.isArray(val)) {
              return val.slice(0, 2).map(tag => <OptionPill key={`${col.id}:${String(tag)}`} col={col} option={String(tag)} />)
            }
            if (col.type === 'date' && typeof val === 'string') {
              return <span key={col.id} className={css.dbDate}>{formatDayShort(val, lang)}</span>
            }
            if (col.type === 'person' && typeof val === 'string') {
              return <span key={col.id}>{renderAvatar(personOf(people, val), 18)}</span>
            }
            if (col.type === 'relation') {
              const ids = Array.isArray(val) ? val.map(String).filter(Boolean) : typeof val === 'string' ? splitList(val) : []
              return ids.slice(0, 2).map((id, idx) => (
                <Badge key={`${col.id}:${id}:${idx}`}>{resolveRelationLabel(id, docs, t('db.deletedPage')).label}</Badge>
              ))
            }
            if (col.type === 'files') {
              const items = Array.isArray(val) ? val.map(String) : [String(val)]
              const names = items.map(item => parseDbFileEntry(item).name).filter(Boolean)
              return names.length === 0 ? null : <Badge key={col.id}>{names.join(', ')}</Badge>
            }
            return <Badge key={col.id}>{Array.isArray(val) ? val.join(', ') : String(val)}</Badge>
          })}
          {owner && renderAvatar(owner, 18)}
          <Button
            variant="secondary"
            size="xs"
            className={css.dbOpenPill}
            onClick={(e) => { e.stopPropagation(); onOpenRowPage(row) }}
          >
            {t('db.open')}<ChevronRight size={12} />
          </Button>
        </div>
      </div>
    )
  }

  if (groups !== undefined && groups.length > 0) {
    return (
      <div className={css.dbGroupStack}>
        {groups.map(group => (
          <div key={group.key} className={css.dbGroupSection}>
            <div className={css.dbGroupHead}>
              {group.label}
              <span className={css.dbColCount}>{group.rows.length}</span>
              <span className={css.grow} />
              {!readOnly && (
                <IconButton icon={Plus} size="xs" label={t('db.newRow')} onClick={() => { onAddRow(group.initForAdd()) }} />
              )}
            </div>
            <div className={css.dbList} role="list">
              {group.rows.map(renderRow)}
            </div>
          </div>
        ))}
      </div>
    )
  }

  return (
    <div className={css.dbList} role="list">
      {rows.map(renderRow)}
      {!readOnly && (
        <button type="button" className={css.dbAddRow} onClick={() => { onAddRow() }}>
          <Plus size={14} />{t('db.newRow')}
        </button>
      )}
    </div>
  )
}

/**
 * Editorial Feed view showing author avatar, date, title, property tags, and note snippet.
 * @param props - view data and row handlers.
 * @returns the feed view element.
 */
export function FeedDbView(props: DbViewSharedProps): ReactNode {
  const { t, lang, rows, schema, people, renderStatusBadge, onSelectRow, onOpenRowPage } = props
  const has = (id: string): boolean => schema.some(c => c.id === id)
  return (
    <div className={css.dbFeed}>
      {rows.map((row) => {
        const owner = row.owner ? personOf(people, row.owner) : null
        return (
          <article key={row.id} className={css.dbFeedCard} onClick={() => { onSelectRow(row.id) }}>
            <div className={css.dbFeedHead}>
              {owner !== null && renderAvatar(owner, 24)}
              <div className={css.dbFeedAuthor}>
                <span className={css.name}>{owner !== null ? owner.name : t('prop.empty')}</span>
                <span className={css.caption}>{row.date ? formatDayShort(row.date, lang) : t('prop.empty')}</span>
              </div>
              <span className={css.grow} />
              {has('status') && renderStatusBadge(row.status)}
              <Button variant="ghost" size="xs" onClick={(e) => { e.stopPropagation(); onOpenRowPage(row) }}>{t('db.open')}</Button>
            </div>
            <h3 className={css.dbFeedTitle}><EntityRichText text={row.title} size="sm" /></h3>
            {row.note && <p className={css.dbFeedNote}><EntityRichText text={row.note} size="sm" /></p>}
            <div className={css.dbFeedTags}>
              {has('risk') && <Badge>{t(`db.risk.${row.risk}`)}</Badge>}
              {row.area.map(tag => <Badge key={tag}>{tag}</Badge>)}
            </div>
          </article>
        )
      })}
    </div>
  )
}

/**
 * Database dashboard using shared StatCard, SplitBar, RankBars, and TrendChart primitives.
 * @param props - view data and row handlers.
 * @returns the dashboard view element.
 */
export function DashboardDbView(props: DbViewSharedProps): ReactNode {
  const { t, lang, rows, schema, people, readOnly, onAddRow } = props
  const locale = lang.startsWith('zh') ? 'zh-CN' : 'en-US'
  const amount = useMemo(() => new Intl.NumberFormat(locale), [locale])
  const share = useMemo(() => new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 0 }), [locale])
  const dateFmt = useMemo(() => new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric' }), [locale])

  if (rows.length === 0) {
    return (
      <EmptyState
        compact
        illustration="tasks"
        title={t('db.dash.emptyTitle')}
        body={t('db.dash.emptyBody')}
        action={readOnly ? undefined : (
          <Button variant="primary" icon={<Plus size={16} />} onClick={() => { onAddRow() }}>{t('db.newRow')}</Button>
        )}
      />
    )
  }

  const total = rows.length
  const doneCount = rows.filter(r => r.status === 'done').length
  const doneShare = doneCount / total
  const inProgressCount = rows.filter(r => r.status === 'progress').length
  const blockedCount = rows.filter(r => r.status === 'blocked').length

  const numCol = schema.find(c => c.type === 'number')
  const numValues = numCol
    ? rows.map(r => r.values?.[numCol.id]).filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
    : []
  const numSum = numValues.reduce((acc, n) => acc + n, 0)
  const numAvg = numValues.length > 0 ? Math.round((numSum / numValues.length) * 10) / 10 : 0

  const statusParts: SharePart[] = STATUS_ORDER.flatMap((status, idx) => {
    const count = rows.filter(r => r.status === status).length
    if (count === 0) return []
    return [{
      id: status,
      name: t(`db.status.${status}`),
      value: count,
      text: amount.format(count),
      hue: CATEGORY_HUES[idx % CATEGORY_HUES.length],
    }]
  })

  const ownerCounts = new Map<string, number>()
  const areaCounts = new Map<string, number>()
  for (const row of rows) {
    if (row.owner !== '') ownerCounts.set(row.owner, (ownerCounts.get(row.owner) ?? 0) + 1)
    for (const tag of row.area) {
      if (tag !== '') areaCounts.set(tag, (areaCounts.get(tag) ?? 0) + 1)
    }
  }

  let rankTitle = t('db.dash.byRisk')
  let rankRows: RankRow[]
  if (ownerCounts.size > 0) {
    rankTitle = t('db.dash.byOwner')
    rankRows = [...ownerCounts.entries()]
      .toSorted((a, b) => b[1] - a[1])
      .slice(0, 6)
      .map(([ownerId, count]) => {
        const person = personOf(people, ownerId)
        return {
          id: ownerId,
          mark: renderAvatar(person, 18),
          name: person.name,
          value: count,
          text: amount.format(count),
        }
      })
  } else if (areaCounts.size > 0) {
    rankTitle = t('db.dash.byArea')
    rankRows = [...areaCounts.entries()]
      .toSorted((a, b) => b[1] - a[1])
      .slice(0, 6)
      .map(([tag, count]) => ({ id: tag, name: tag, value: count, text: amount.format(count) }))
  } else {
    rankRows = RISK_ORDER
      .map(risk => ({ id: risk, name: t(`db.risk.${risk}`), value: rows.filter(r => r.risk === risk).length }))
      .filter(entry => entry.value > 0)
      .toSorted((a, b) => b.value - a.value)
      .map(entry => ({ ...entry, text: amount.format(entry.value) }))
  }

  const datedBuckets = new Map<number, number>()
  for (const row of rows) {
    const parsed = parseIsoDay(row.date)
    if (parsed !== null) {
      const ms = parsed.getTime()
      datedBuckets.set(ms, (datedBuckets.get(ms) ?? 0) + 1)
    }
  }
  const datedDays = [...datedBuckets.entries()].toSorted((a, b) => a[0] - b[0])
  let trendCard: ReactNode = null
  const firstEntry = datedDays[0]
  const lastEntry = datedDays.at(-1)
  if (datedDays.length >= 2 && firstEntry !== undefined && lastEntry !== undefined) {
    const firstMs = firstEntry[0]
    const lastMs = lastEntry[0]
    const spanMs = Math.max(1, lastMs - firstMs)
    let running = 0
    const cumulative = datedDays.map(([ms, count]) => {
      running += count
      return { ms, total: running }
    })
    const topVal = Math.max(2, Math.ceil(running / 2) * 2)
    const points: TrendPoint[] = cumulative.map(entry => ({
      x: (entry.ms - firstMs) / spanMs,
      y: entry.total / topVal,
      text: `${dateFmt.format(entry.ms)}: ${amount.format(entry.total)} ${t('db.rowsUnit')}`,
    }))
    const midMs = firstMs + spanMs / 2
    const ticks: TrendTick[] = [
      { at: 0, label: dateFmt.format(firstMs) },
      ...(datedDays.length >= 3 ? [{ at: 0.5, label: dateFmt.format(midMs) }] : []),
      { at: 1, label: dateFmt.format(lastMs) },
    ]
    trendCard = (
      <TrayCard icon={<TrendingUp size={16} />} title={t('db.dash.timeline')}>
        <TrendChart
          label={t('db.dash.timeline')}
          height={112}
          points={points}
          scale={valueScale(topVal, amount)}
          ticks={ticks}
        />
      </TrayCard>
    )
  }

  return (
    <div className={css.dbDash}>
      <StatRow label={t('db.dashboard')}>
        <StatCard
          icon={<Table2 size={16} />}
          label={t('db.dash.total')}
          parts={[{ value: amount.format(total), unit: t('db.rowsUnit') }]}
        />
        <StatCard
          icon={<CircleCheck size={16} />}
          label={t('db.dash.completion')}
          parts={[{ value: share.format(doneShare) }]}
          note={t('db.dash.doneOf', { done: doneCount, total })}
        >
          <ProgressTrack
            value={doneShare}
            label={t('db.dash.completion')}
            valueText={t('db.dash.doneOf', { done: doneCount, total })}
          />
        </StatCard>
        {numCol !== undefined && numValues.length > 0 ? (
          <StatCard
            icon={<Calculator size={16} />}
            label={`${numCol.name} · ${t('db.calc.sum')}`}
            parts={[{ value: amount.format(numSum) }]}
          />
        ) : (
          <StatCard
            icon={<Clock size={16} />}
            label={t('db.dash.active')}
            parts={[{ value: amount.format(inProgressCount), unit: t('db.rowsUnit') }]}
          />
        )}
        {numCol !== undefined && numValues.length > 0 ? (
          <StatCard
            icon={<TrendingUp size={16} />}
            label={`${numCol.name} · ${t('db.calc.avg')}`}
            parts={[{ value: amount.format(numAvg) }]}
          />
        ) : (
          <StatCard
            icon={<CircleAlert size={16} />}
            label={t('db.dash.blocked')}
            parts={[{ value: amount.format(blockedCount), unit: t('db.rowsUnit') }]}
          />
        )}
      </StatRow>

      <div className={css.dbDashPair}>
        <TrayCard icon={<PieChart size={16} />} title={t('db.dash.breakdown')}>
          <SplitBar
            label={t('db.dash.breakdown')}
            formatShare={value => share.format(value)}
            parts={statusParts}
          />
        </TrayCard>
        <TrayCard icon={<BarChart3 size={16} />} title={rankTitle}>
          <RankBars label={rankTitle} rows={rankRows} />
        </TrayCard>
      </div>

      {trendCard}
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
 * Interactive horizontal Timeline view with Week / Month / Quarter zoom, true-length date bars,
 * window navigation, and right-edge duration resize handles.
 * @param props - view data and row handlers.
 * @returns the timeline view element.
 */
export function TimelineDbView(props: DbViewSharedProps): ReactNode {
  const { t, lang, now, rows, schema, readOnly, onSelectRow, onAddDateColumn, onPatchRow } = props
  // The database's own date column comes first, as in the calendar; another date column stands in without it.
  const dateCol = useMemo(
    () => schema.find(c => c.id === 'date' && c.type === 'date') ?? schema.find(c => c.type === 'date'),
    [schema],
  )
  const customDateCol = dateCol?.id === 'date' ? undefined : dateCol
  const [zoom, setZoom] = useState<'week' | 'month' | 'quarter'>('month')
  const [offsetDays, setOffsetDays] = useState(0)
  const [dragState, setDragState] = useState<{ readonly id: string; readonly startMs: number; readonly endMs: number } | null>(null)
  const movedRef = useRef(false)
  const spanDays = zoom === 'week' ? 14 : zoom === 'month' ? 35 : 90
  const todayDate = new Date(now)
  const todayMidnightMs = new Date(todayDate.getFullYear(), todayDate.getMonth(), todayDate.getDate()).getTime()
  const originMs = new Date(
    todayDate.getFullYear(),
    todayDate.getMonth(),
    todayDate.getDate() - Math.floor(spanDays * 0.25) + offsetDays,
  ).getTime()
  const totalMs = spanDays * DAY_MS
  const windowEndMs = originMs + totalMs

  const ticks = useMemo(() => {
    const count = zoom === 'week' ? 7 : zoom === 'month' ? 5 : 6
    const step = Math.floor(spanDays / count)
    const fmt = new Intl.DateTimeFormat(lang.startsWith('zh') ? 'zh-CN' : 'en-US', { month: 'short', day: 'numeric' })
    return Array.from({ length: count }, (_, idx) => fmt.format(new Date(addDays(originMs, idx * step))))
  }, [zoom, spanDays, originMs, lang])

  const todayRatio = (todayMidnightMs - originMs) / totalMs
  const todayPct = todayRatio >= 0 && todayRatio <= 1 ? todayRatio * 100 : null

  const startBarDrag = (
    row: DbRowEntity,
    mode: 'move' | 'resize',
    startMs: number,
    endExclusiveMs: number,
    hasEnd: boolean,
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
    let latestEnd = endExclusiveMs

    const onMove = (ev: PointerEvent): void => {
      const dx = ev.clientX - originX
      if (Math.abs(dx) >= 4) movedRef.current = true
      const deltaDays = Math.round((dx / trackWidth) * spanDays)
      if (mode === 'move') {
        latestStart = addDays(startMs, deltaDays)
        latestEnd = addDays(endExclusiveMs, deltaDays)
      } else {
        latestEnd = Math.max(addDays(startMs, 1), addDays(endExclusiveMs, deltaDays))
      }
      setDragState({ id: row.id, startMs: latestStart, endMs: latestEnd })
    }

    const onUp = (): void => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      setDragState(null)
      if (movedRef.current) {
        const nextStartIso = toIsoDay(latestStart)
        const nextEndIso = hasEnd || mode === 'resize' ? toIsoDay(addDays(latestEnd, -1)) : undefined
        if (customDateCol !== undefined) {
          const prevMeta = readDateMeta(row, customDateCol.id)
          const nextMeta = { ...prevMeta, ...(nextEndIso === undefined ? {} : { endDate: nextEndIso }) }
          onPatchRow(row.id, {
            values: {
              [customDateCol.id]: nextStartIso,
              ...(Object.keys(nextMeta).length === 0 ? {} : { [`${customDateCol.id}__meta`]: JSON.stringify(nextMeta) }),
            },
          })
        } else {
          onPatchRow(row.id, {
            date: nextStartIso,
            ...(nextEndIso === undefined ? {} : { endDate: nextEndIso }),
          })
        }
      }
    }

    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }

  const datedRows = dateCol === undefined
    ? []
    : rows.flatMap((row) => {
      const rawStart = customDateCol !== undefined
        ? (typeof row.values?.[customDateCol.id] === 'string' ? (row.values[customDateCol.id] as string) : '')
        : (typeof row.values?.['date'] === 'string' ? (row.values['date']) : row.date)
      const parsedStart = parseIsoDay(rawStart.slice(0, 10))
      if (parsedStart === null) return []
      const rawEnd = customDateCol !== undefined
        ? readDateMeta(row, customDateCol.id).endDate
        : (row.endDate ?? readDateMeta(row, 'date').endDate)
      const parsedEnd = rawEnd ? parseIsoDay(rawEnd.slice(0, 10)) : null
      const baseStart = parsedStart.getTime()
      const baseEndExclusive = parsedEnd !== null
        ? Math.max(addDays(baseStart, 1), addDays(parsedEnd.getTime(), 1))
        : addDays(baseStart, 1)
      return [{ row, baseStart, baseEndExclusive, hasEnd: parsedEnd !== null }]
    })

  if (dateCol === undefined) {
    return (
      <EmptyState
        compact
        illustration="tasks"
        title={t('db.dateView.needDateTitle')}
        body={t('db.dateView.needDateDesc')}
        action={readOnly || onAddDateColumn === undefined ? undefined : (
          <Button variant="primary" icon={<Plus size={16} />} onClick={onAddDateColumn}>
            {t('db.dateView.addDateCol')}
          </Button>
        )}
      />
    )
  }

  const stepDays = Math.max(7, Math.round(spanDays / 2))

  return (
    <div className={css.dbTimeline}>
      <div className={css.dbTimelineBar}>
        <span className={css.caption}>{t('db.timeline')}</span>
        {onPatchRow !== undefined && <span className={css.caption}>{t('db.timeline.dragHint')}</span>}
        <span className={css.grow} />
        <IconButton
          size="xs"
          icon={ChevronLeft}
          label={t('db.timeline.prev')}
          onClick={() => { setOffsetDays(d => d - stepDays) }}
        />
        <Button variant="ghost" size="xs" onClick={() => { setOffsetDays(0) }}>{t('db.today')}</Button>
        <IconButton
          size="xs"
          icon={ChevronRight}
          label={t('db.timeline.next')}
          onClick={() => { setOffsetDays(d => d + stepDays) }}
        />
        <div className={css.dbZoomGroup} role="group" aria-label={t('db.timeline.zoom')}>
          {(['week', 'month', 'quarter'] as const).map(z => (
            <Button
              variant="ghost"
              size="xs"
              key={z}
              className={css.dbZoomBtn}
              data-active={zoom === z || undefined}
              onClick={() => { setZoom(z) }}
            >
              {t(`db.timeline.${z}`)}
            </Button>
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
        {datedRows.length === 0 ? (
          <div className={css.dbTimelineEmpty}>{t('db.timeline.noDates')}</div>
        ) : (
          datedRows.map(({ row, baseStart, baseEndExclusive, hasEnd }) => {
            const start = dragState?.id === row.id ? dragState.startMs : baseStart
            const endExclusive = dragState?.id === row.id ? dragState.endMs : baseEndExclusive
            const visStart = Math.max(originMs, start)
            const visEnd = Math.min(windowEndMs, endExclusive)
            const visible = visEnd > visStart
            const leftPct = visible ? ((visStart - originMs) / totalMs) * 100 : 0
            const widthPct = visible ? ((visEnd - visStart) / totalMs) * 100 : 0
            const endInclusiveMs = addDays(endExclusive, -1)
            const rangeText = hasEnd || dragState?.id === row.id
              ? `${toIsoDay(start)} → ${toIsoDay(endInclusiveMs)}`
              : toIsoDay(start)
            return (
              <div key={row.id} className={css.dbTimelineRow}>
                <button
                  type="button"
                  className={`${css.dbTimelineName} ${css.trunc}`}
                  onClick={() => { onSelectRow(row.id) }}
                >
                  {row.title}
                </button>
                <div className={css.dbTimelineTrack} data-timeline-track="">
                  {todayPct !== null && (
                    <span className={css.dbTimelineToday} style={{ left: `${todayPct}%` }} aria-hidden="true" />
                  )}
                  {visible && (
                    <div
                      role="button"
                      tabIndex={0}
                      className={css.dbTimelinePill}
                      data-timeline-bar={row.id}
                      style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
                      title={`${row.title} (${rangeText})`}
                      onPointerDown={(e) => { startBarDrag(row, 'move', baseStart, baseEndExclusive, hasEnd, e) }}
                      onClick={() => { if (!movedRef.current) onSelectRow(row.id) }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault()
                          onSelectRow(row.id)
                        }
                      }}
                    >
                      <span className={`${css.trunc} ${css.grow}`}>{row.title}</span>
                      {onPatchRow !== undefined && (
                        <span
                          className={css.dbTimelineResize}
                          data-timeline-resize={row.id}
                          onPointerDown={(e) => { startBarDrag(row, 'resize', baseStart, baseEndExclusive, hasEnd, e) }}
                        />
                      )}
                    </div>
                  )}
                </div>
              </div>
            )
          })
        )}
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
 * Interactive chart view supporting Bar (`RankBars`), Line (`TrendChart`), Donut, and Pie charts
 * with persisted `chartConfig`, fixed `CATEGORY_HUES` order for multi-group wholes, and single-mention shares.
 * @param props - chart kind, rows, schema, people, persisted chartConfig, and change handler.
 * @returns responsive chart card.
 */
export function ChartDbView(props: ChartDbViewProps): ReactNode {
  const { t, lang, kind, rows, schema, people, chartConfig, onChartConfigChange } = props
  const locale = lang.startsWith('zh') ? 'zh-CN' : 'en-US'
  const amount = useMemo(() => new Intl.NumberFormat(locale), [locale])

  const groupableCols = useMemo(() => [
    { id: 'status', label: t('db.col.status') },
    { id: 'risk', label: t('db.col.risk') },
    { id: 'owner', label: t('db.col.owner') },
    ...schema
      .filter(c => (c.type === 'select' || c.type === 'status' || c.type === 'person')
        && c.id !== 'status' && c.id !== 'risk' && c.id !== 'owner')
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
        const text = typeof raw === 'string' && raw.trim() !== '' ? raw : ''
        key = text === '' ? t('prop.empty') : schema.some(c => c.id === xProperty && c.type === 'person') ? personOf(people, text).name : text
      }
      if (aggregation === 'count' || yProperty === undefined) {
        const list = buckets.get(key) ?? []
        list.push(1)
        buckets.set(key, list)
      } else {
        const rawNum = row.values?.[yProperty]
        if (typeof rawNum === 'number' && Number.isFinite(rawNum)) {
          const list = buckets.get(key) ?? []
          list.push(rawNum)
          buckets.set(key, list)
        }
      }
    }
    return [...buckets.entries()].map(([label, vals], idx) => {
      let value: number
      if (aggregation === 'count' || yProperty === undefined) value = vals.length
      else if (aggregation === 'sum') value = vals.reduce((a, b) => a + b, 0)
      else if (aggregation === 'avg') value = Math.round((vals.reduce((a, b) => a + b, 0) / Math.max(1, vals.length)) * 100) / 100
      else if (aggregation === 'min') value = Math.min(...vals)
      else value = Math.max(...vals)
      const hue = CATEGORY_HUES[idx % CATEGORY_HUES.length] ?? 'indigo'
      return {
        label,
        value,
        hue,
        color: `var(--dsw-cat-${hue})`,
      }
    })
  }, [rows, schema, xProperty, yProperty, aggregation, people, t])

  const visibleSeries = useMemo(() => series.filter(item => !hiddenLabels.has(item.label)), [series, hiddenLabels])
  const allSeriesLabels = useMemo(() => series.map(item => item.label), [series])
  const maxVal = Math.max(1, ...visibleSeries.map(s => s.value))
  const totalVal = visibleSeries.reduce((acc, s) => acc + s.value, 0)
  const isPartOfWhole = (chartType === 'donut' || chartType === 'pie')
    && (aggregation === 'count' || aggregation === 'sum')

  const renderInteractiveLegend = (): ReactNode => showLegend ? (
    <div className={css.dbChartLegend} title={t('db.chart.legendHint')}>
      {series.map((item) => {
        const isHidden = hiddenLabels.has(item.label)
        const sharePct = !isHidden && totalVal > 0 ? Math.round((item.value / totalVal) * 100) : 0
        const valueLabel = isPartOfWhole
          ? `${amount.format(item.value)} (${sharePct}%)`
          : amount.format(item.value)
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
            {showValues && <span className={css.caption}>{valueLabel}</span>}
          </button>
        )
      })}
      {hiddenLabels.size > 0 && (
        <Button variant="ghost" size="xs" onClick={() => { setHiddenLabels(new Set()) }}>{t('db.chart.resetSeries')}</Button>
      )}
    </div>
  ) : null

  const controls = (
    <div className={css.dbChartHead}>
      <span className={css.caption}>{t('db.chart.type')}</span>
      <SelectMenu<DbChartType>
        size="sm"
        triggerWidth="sm"
        ariaLabel={t('db.chart.type')}
        value={chartType}
        matchWidth={false}
        options={CHART_TYPES.map(ct => ({ id: ct, label: t(`db.chart.type.${ct}`) }))}
        onChange={(next) => { patchConfig({ type: next }) }}
      />
      <span className={css.caption}>{t('db.chart.groupBy')}</span>
      <SelectMenu
        size="sm"
        triggerWidth="md"
        ariaLabel={t('db.chart.groupBy')}
        value={xProperty}
        matchWidth={false}
        options={groupableCols.map(c => ({ id: c.id, label: c.label }))}
        onChange={(next) => { patchConfig({ xProperty: next, groupProperty: next }) }}
      />
      <SelectMenu<DbChartAggregation>
        size="sm"
        triggerWidth="sm"
        ariaLabel={t('db.chart.aggregation')}
        value={aggregation}
        matchWidth={false}
        options={CHART_AGGREGATIONS.map(agg => ({ id: agg, label: t(`db.chart.agg.${agg}`) }))}
        onChange={(next) => { patchConfig({ aggregation: next }) }}
      />
      {aggregation !== 'count' && numericCols.length > 0 && (
        <SelectMenu
          size="sm"
          triggerWidth="md"
          ariaLabel={t('db.chart.yAxis')}
          value={yProperty ?? ''}
          matchWidth={false}
          options={numericCols.map(c => ({ id: c.id, label: c.name }))}
          onChange={(next) => { patchConfig({ yProperty: next }) }}
        />
      )}
    </div>
  )

  return (
    <TrayCard
      icon={chartType === 'bar' ? <BarChart3 size={16} /> : chartType === 'line' ? <TrendingUp size={16} /> : <PieChart size={16} />}
      title={t(`db.chart.type.${chartType}`)}
    >
      <div className={css.dbChartBody}>
        {controls}

        {chartType === 'bar' && (
          <RankBars
            label={t('db.chart_bar')}
            rows={visibleSeries.map(item => ({
              id: item.label,
              name: item.label,
              value: item.value,
              text: showValues ? amount.format(item.value) : '',
            }))}
          />
        )}

        {chartType === 'line' && (() => {
          const topVal = Math.max(2, Math.ceil(maxVal / 2) * 2)
          const points: TrendPoint[] = visibleSeries.map((item, idx) => ({
            x: visibleSeries.length <= 1 ? 0.5 : idx / (visibleSeries.length - 1),
            y: item.value / topVal,
            text: `${item.label}: ${amount.format(item.value)}`,
          }))
          const ticks: TrendTick[] = visibleSeries.map((item, idx) => ({
            at: visibleSeries.length <= 1 ? 0.5 : idx / (visibleSeries.length - 1),
            label: item.label,
          }))
          return (
            <TrendChart
              label={t('db.chart_line')}
              height={140}
              points={points}
              scale={valueScale(topVal, amount)}
              ticks={ticks}
            />
          )
        })()}

        {(chartType === 'donut' || chartType === 'pie') && (() => {
          const radius = 64
          const circ = 2 * Math.PI * radius
          let acc = 0
          let angleAcc = 0
          return (
            <div className={css.dbDonutLayout}>
              <svg
                viewBox="0 0 180 180"
                className={css.dbDonutSvg}
                role="img"
                aria-label={t(chartType === 'pie' ? 'db.chart_pie' : 'db.chart_donut')}
              >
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
                          strokeWidth={active ? 25 : 22}
                          strokeDasharray={`${dash} ${circ - dash}`}
                          strokeDashoffset={offset}
                          transform="rotate(-90 90 90)"
                          opacity={hovered && !active ? 0.35 : 1}
                          onMouseEnter={() => { setHovered(item.label) }}
                          onMouseLeave={() => { setHovered(null) }}
                        />
                      )
                    })}
                    <text
                      x="90"
                      y="88"
                      textAnchor="middle"
                      fill="var(--dsw-text-1)"
                      fontSize="22"
                      fontWeight="600"
                    >
                      {amount.format(totalVal)}
                    </text>
                    <text x="90" y="106" textAnchor="middle" fill="var(--dsw-text-3)" fontSize="11">
                      {t('db.dash.total')}
                    </text>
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
                        d={pieSlicePath(90, 90, active ? 77 : 74, startAngle, endAngle)}
                        fill={item.color}
                        stroke="var(--dsw-bg-canvas)"
                        strokeWidth="1.5"
                        opacity={hovered && !active ? 0.35 : 1}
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
    </TrayCard>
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
    readonly status?: DbRowStatus
    readonly owner?: string
    readonly date?: string
    readonly risk?: DbRowRisk
    readonly note?: string
    readonly values?: Readonly<Record<string, DbCellValue>>
  }) => Promise<boolean>
}

/**
 * Live Form view auto-generated from the database schema; uses canonical {@link PersonPicker}
 * and submitting appends a real row.
 * @param props - database title, schema, people, and submit handler.
 * @returns form view element.
 */
export function FormDbView(props: FormDbViewProps): ReactNode {
  const { t, title, schema, people, onSubmitRow } = props
  const [rowTitle, setRowTitle] = useState('')
  const [status, setStatus] = useState<DbRowStatus>('todo')
  const [chosenOwner, setOwner] = useState<string>()
  const owner = chosenOwner ?? people[0]?.id ?? ''
  const [date, setDate] = useState('')
  const [risk, setRisk] = useState<DbRowRisk>('low')
  const [note, setNote] = useState('')
  const [customValues, setCustomValues] = useState<Record<string, DbCellValue>>({})
  const [submitted, setSubmitted] = useState(false)
  const [submitting, setSubmitting] = useState(false)

  const has = (id: string): boolean => schema.some(c => c.id === id)
  // The form asks only for the database's own properties, and never for a computed one.
  const asksStatus = schema.some(c => c.id === 'status' && isFixedChoice(c))
  const asksRisk = schema.some(c => c.id === 'risk' && isFixedChoice(c))
  const customCols = schema.filter(c => !['name', 'owner', 'date', 'area'].includes(c.id)
    && !isFixedChoice(c) && !COMPUTED_COL_TYPES.has(c.type))
  const pickerPeople: readonly kit.PersonPickerItem[] = pickerItems(people)

  const handleSubmit = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault()
    const cleanTitle = rowTitle.trim()
    if (cleanTitle === '' || submitting) return
    setSubmitting(true)
    const values: Record<string, DbCellValue> = Object.fromEntries(Object.entries(customValues).map((entry): [string, DbCellValue] => {
      const [id, value] = entry
      const type = customCols.find(col => col.id === id)?.type
      return [id, typeof value === 'string' && (type === 'multi' || type === 'multi_select') ? splitList(value) : value]
    }).filter(([, value]) => value !== ''))
    const ok = await onSubmitRow({
      title: cleanTitle,
      ...(asksStatus ? { status } : {}),
      ...(has('owner') ? { owner } : {}),
      ...(has('date') ? { date } : {}),
      ...(asksRisk ? { risk } : {}),
      ...(note.trim() === '' ? {} : { note: note.trim() }),
      ...(Object.keys(values).length === 0 ? {} : { values }),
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
          <CircleCheck size={16} />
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
        {asksStatus && <div className={css.dbFormField}>
          <span className={css.dbFormLabel}>{t('db.col.status')}</span>
          <SelectMenu<DbRowStatus>
            ariaLabel={t('db.col.status')}
            value={status}
            options={STATUS_ORDER.map(item => ({ id: item, label: t(`db.status.${item}`) }))}
            onChange={setStatus}
          />
        </div>}
        {asksRisk && <div className={css.dbFormField}>
          <span className={css.dbFormLabel}>{t('db.col.risk')}</span>
          <SelectMenu<DbRowRisk>
            ariaLabel={t('db.col.risk')}
            value={risk}
            options={RISK_ORDER.map(item => ({ id: item, label: t(`db.risk.${item}`) }))}
            onChange={setRisk}
          />
        </div>}
        {has('owner') && <div className={css.dbFormField}>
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
        </div>}
        {has('date') && <label className={css.dbFormField}>
          <span className={css.dbFormLabel}>{t('db.col.date')}</span>
          <input type="date" className={css.dbFormInput} value={date} onChange={(e) => { setDate(e.target.value) }} />
        </label>}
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
                const rawVal = e.target.value.trim()
                setCustomValues((prev) => {
                  if (rawVal === '') {
                    const { [col.id]: _dropped, ...rest } = prev
                    return rest
                  }
                  const n = Number(rawVal)
                  return Number.isNaN(n) ? prev : { ...prev, [col.id]: n }
                })
              }}
            />
          ) : col.type === 'person' ? (
            <PersonPicker
              people={pickerPeople}
              value={typeof customValues[col.id] === 'string' ? customValues[col.id] as string : null}
              allowUnassigned
              unassignedLabel={t('prop.empty')}
              ariaLabel={col.name}
              agentBadgeLabel={t('person.agent')}
              matchWidth
              onChange={(next) => { setCustomValues(prev => ({ ...prev, [col.id]: next ?? '' })) }}
            />
          ) : (col.type === 'select' || col.type === 'status') && (col.options?.length ?? 0) > 0 ? (
            <SelectMenu
              ariaLabel={col.name}
              value={typeof customValues[col.id] === 'string' ? customValues[col.id] as string : ''}
              options={[{ id: '', label: t('prop.empty') }, ...(col.options ?? []).map(option => ({ id: option, label: option }))]}
              onChange={(next) => { setCustomValues(prev => ({ ...prev, [col.id]: next })) }}
            />
          ) : (
            <input
              type={col.type === 'date' ? 'date' : 'text'}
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
