/** Local usage charts for the signed-in account page. */
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Button, IconChevronDownOutlineRegular, Menu, SegmentedControl } from '@moonweaveai/orsus-client-ui-primitives'
import type { AccountKey } from './locales.ts'
import {
  PLOT, axisLabels, axisTicks, axisTop, callSeries, combined, messageSeries, percents, plotX, plotY, rankedChats,
  slotWidth, slots, stacked,
  type UsageChat, type UsageGrain, type UsageMode, type UsagePart, type UsageReport,
} from './usage-view.ts'
import css from './UsageBoard.module.css'

/** Chromatic ramps from the product semantics, in that document's order. */
const COLORS = [
  'var(--dsw-static-orsus-500)',
  'var(--dsw-static-blue-500)',
  'var(--dsw-static-red-500)',
  'var(--dsw-static-green-500)',
  'var(--dsw-static-amber-500)',
  'var(--dsw-static-neutral-500)',
]
const DAY = 24 * 60 * 60 * 1000

/** @param props - usage loader and localized copy. @returns the usage statistics board. */
export function UsageBoard({ loadUsage, t }: {
  loadUsage: () => Promise<UsageReport>
  t: (key: AccountKey) => string
}) {
  const [report, setReport] = useState<UsageReport | null>(null)
  const [failed, setFailed] = useState(false)
  const [end, setEnd] = useState(() => Date.now())
  const [span, setSpan] = useState<7 | 30>(7)
  const [mode, setMode] = useState<UsageMode>('model')
  const [hover, setHover] = useState<number | null>(null)
  const [chat, setChat] = useState<string | null>(null)
  const [grain, setGrain] = useState<UsageGrain>('day')
  const [messageMode, setMessageMode] = useState<'model' | 'cache'>('model')
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    let current = true
    setFailed(false)
    void loadUsage().then((value) => { if (current) setReport(value) }, () => { if (current) setFailed(true) })
    return () => { current = false }
  }, [loadUsage, attempt])
  if (failed) return <p className={css.status} role="alert">{t('usageFailed')} <Button variant="outline" size="sm" onClick={() => { setReport(null); setFailed(false); setAttempt(value => value + 1) }}>{t('usageRetry')}</Button></p>
  if (report === null) return <p className={css.status}>{t('usageLoading')}</p>
  const history = slots(end, span, 'day')
  const columns = history.map(start => stacked(report, start, start + DAY, mode))
  const legendParts = hover === null ? combined(columns) : columns[hover] as UsagePart[]
  const title = hover === null
    ? `${label(history[0] as number)} – ${label(history[history.length - 1] as number)}`
    : label(history[hover] as number)
  const toolSlots = slots(end, span, grain)
  const calls = callSeries(report.calls, toolSlots, slotWidth(grain))
  const lines = messageSeries(report.messages, toolSlots, slotWidth(grain), messageMode)
  const empty = report.points.length === 0 && report.calls.length === 0 && report.messages.length === 0
  return <div className={css.board}>
    <section className={css.card} aria-label={t('usageHistory')}>
      <div className={css.head}>
        <h2 className={css.title}>{title}</h2>
        <div className={css.controls}>
          <Button variant="toolbar" size="sm" aria-label={t('usagePrevious')} onClick={() => { setHover(null); setEnd(value => value - span * DAY) }}>{'‹'}</Button>
          <SegmentedControl id="usage-history-span" label={t('usageHistory')} value={String(span)} onChange={(value) => { setSpan(value === '30' ? 30 : 7); setHover(null) }} options={[
            { value: '7', label: t('usageDays7') }, { value: '30', label: t('usageDays30') },
          ]} />
          <Button variant="toolbar" size="sm" aria-label={t('usageNext')} disabled={end >= Date.now() - DAY} onClick={() => { setHover(null); setEnd(value => Math.min(Date.now(), value + span * DAY)) }}>{'›'}</Button>
          <Choice value={mode} onChange={(value) => { setMode(value); setHover(null) }} options={[
            { value: 'model', label: t('usageByModel') }, { value: 'cache', label: t('usageByCache') }, { value: 'purpose', label: t('usageByPurpose') },
          ]} />
        </div>
      </div>
      <p className={css.note}>{t('usageHistoryNote')}</p>
      {empty ? <p className={css.empty}>{t('usageEmpty')}</p> : <>
        <div className={css.chart}>
          {columns.map((parts, index) => <button key={history[index]} type="button" className={css.column}
            data-muted={hover !== null && hover !== index} aria-label={label(history[index] as number)}
            onMouseEnter={() => { setHover(index) }} onMouseLeave={() => { setHover(null) }}
            onFocus={() => { setHover(index) }} onBlur={() => { setHover(null) }}>
            <span className={css.stack} style={{ height: `${barHeight(parts, columns)}%` }}>{segments(parts, legendParts)}</span>
          </button>)}
        </div>
        <div className={css.axis}>
          <span>{label(history[0] as number)}</span>
          <span>{label(history[Math.floor((history.length - 1) / 2)] as number)}</span>
          <span>{label(history[history.length - 1] as number)}</span>
        </div>
        <Legend parts={legendParts} t={t} />
      </>}
    </section>
    <section className={css.card} aria-label={t('usageChats')}>
      <h2 className={css.title}>{t('usageChats')}</h2>
      <p className={css.note}>{t('usageChatsNote')}</p>
      {rankedChats(report).slice(0, 8).map(item => <ChatRank key={item.id} item={item} open={chat} setOpen={setChat} t={t} />)}
    </section>
    <SeriesCard id="usage-tools" title={t('usageTools')} note={t('usageToolsNote')} totalLabel={t('usageToolTotal')} total={report.calls.length}
      series={calls.map(row => ({ name: row.name, values: row.values }))} times={toolSlots} grain={grain} named
      span={span} setSpan={setSpan} t={t} extra={<Choice value={grain} onChange={setGrain} options={grainOptions(t)} />} />
    <SeriesCard id="usage-messages" title={t('usageMessages')} note={t('usageMessagesNote')} totalLabel={t('usageMessageTotal')} total={report.messages.length}
      series={lines} times={toolSlots} grain={grain}
      span={span} setSpan={setSpan} t={t} extra={<>
        <Choice value={messageMode} onChange={setMessageMode} options={[
          { value: 'model', label: t('usageByModel') }, { value: 'cache', label: t('usageByCache') },
        ]} />
        <Choice value={grain} onChange={setGrain} options={grainOptions(t)} />
      </>} />
  </div>
}

function grainOptions(t: (key: AccountKey) => string): { value: UsageGrain; label: string }[] {
  return [
    { value: 'day', label: t('usageGrainDay') },
    { value: 'hour', label: t('usageGrainHour') },
    { value: 'minute', label: t('usageGrainMinute') },
  ]
}

function Choice<Value extends string>({ value, options, onChange }: {
  value: Value
  options: readonly { value: Value; label: string }[]
  onChange: (value: Value) => void
}) {
  const [open, setOpen] = useState(false)
  const current = options.find(option => option.value === value) as { value: Value; label: string }
  return <Menu open={open} portal align="start" selectedId={value} onClose={() => { setOpen(false) }}
    items={options.map(option => ({ id: option.value, label: option.label }))}
    onSelect={(id) => { setOpen(false); onChange(id as Value) }}
    anchor={<button type="button" className={css.choice} aria-haspopup="menu" aria-expanded={open} onClick={() => { setOpen(next => !next) }}>
      {current.label}
      <IconChevronDownOutlineRegular className={css.chevron} />
    </button>} />
}

function ChatRank({ item, open, setOpen, t }: {
  item: UsageChat
  open: string | null
  setOpen: (id: string | null) => void
  t: (key: AccountKey) => string
}) {
  const displayTitle = item.title !== ''
    ? item.title
    : item.id.startsWith('resident-')
      ? t('usageAgentChat')
      : t('usageUntitledChat')
  return <div className={css.rank}>
    <button type="button" aria-expanded={open === item.id} onClick={() => { setOpen(open === item.id ? null : item.id) }}>
      <span>{displayTitle}</span><span>{item.tokens.toLocaleString()}</span>
    </button>
    {open === item.id && <div className={css.rankMeta}>
      {percents(item.models).map(part => <span key={part.key}>{part.key} {part.percent}%</span>)}
      <span>{t('usageCacheHit')} {share(item.cacheHit, item.cacheHit + item.cacheMiss)}%</span>
      <span>{t('usageCacheMiss')} {share(item.cacheMiss, item.cacheHit + item.cacheMiss)}%</span>
    </div>}
    {item.children.map(child => <ChatRank key={child.id} item={child} open={open} setOpen={setOpen} t={t} />)}
  </div>
}

function SeriesCard({ id, title, note, totalLabel, total, series, times, grain, span, setSpan, t, named = false, extra }: {
  id: string
  title: string
  note: string
  totalLabel: string
  total: number
  series: readonly { name: string; values: readonly number[] }[]
  times: readonly number[]
  grain: UsageGrain
  span: 7 | 30
  setSpan: (span: 7 | 30) => void
  t: (key: AccountKey) => string
  /** Tool lines keep the recorded tool name. Message lines translate cache keys. */
  named?: boolean
  extra?: ReactNode
}) {
  return <section className={css.card} aria-label={title}>
    <div className={css.head}>
      <h2 className={css.title}>{title}</h2>
      <div className={css.controls}>
        {extra}
        <SegmentedControl id={`${id}-span`} label={title} value={String(span)} onChange={(value) => { setSpan(value === '30' ? 30 : 7) }} options={[
          { value: '7', label: t('usageDays7') }, { value: '30', label: t('usageDays30') },
        ]} />
      </div>
    </div>
    <p className={css.note}>{note}</p>
    <p className={css.total}>{totalLabel}{total.toLocaleString()}</p>
    <Lines series={series} times={times} grain={grain} t={t} named={named} />
  </section>
}

function Lines({ series, times, grain, t, named }: {
  series: readonly { name: string; values: readonly number[] }[]
  times: readonly number[]
  grain: UsageGrain
  t: (key: AccountKey) => string
  named: boolean
}) {
  const [hidden, setHidden] = useState<ReadonlySet<string>>(() => new Set())
  const restoredFromSolo = useRef<{ readonly name: string; readonly at: number } | null>(null)
  const names = series.map(row => row.name)
  const activeHidden = new Set(names.filter(name => hidden.has(name)))
  const shown = series.filter(row => !activeHidden.has(row.name))
  const peak = Math.max(1, ...shown.flatMap(row => row.values))
  const top = axisTop(peak)
  const labels = axisLabels(times, grain)
  const choose = (name: string, detail: number) => {
    const isSoleVisible = names.length > 1 && activeHidden.size === names.length - 1 && !activeHidden.has(name)
    if (detail >= 2) {
      const justRestored = restoredFromSolo.current !== null
        && restoredFromSolo.current.name === name
        && Date.now() - restoredFromSolo.current.at < 500
      restoredFromSolo.current = null
      if (isSoleVisible || justRestored || names.length <= 1) {
        setHidden(new Set())
        return
      }
      setHidden(new Set(names.filter(item => item !== name)))
      return
    }
    if (isSoleVisible || names.length <= 1) {
      restoredFromSolo.current = { name, at: Date.now() }
      setHidden(new Set())
      return
    }
    restoredFromSolo.current = null
    setHidden((current) => {
      const next = new Set(names.filter(item => current.has(item)))
      if (next.has(name)) next.delete(name)
      else next.add(name)
      return next
    })
  }
  return <>
    <svg className={css.lines} viewBox={`0 0 ${PLOT.width} ${PLOT.height}`} role="img">
      {axisTicks(peak).map(tick => <g key={tick}>
        <line x1={PLOT.left} x2={PLOT.width - PLOT.right} y1={plotY(tick, top)} y2={plotY(tick, top)} stroke="var(--dsw-alias-border-l2)" strokeWidth="1" />
        <text x={PLOT.left - 8} y={plotY(tick, top)} className={css.tick}>{tick.toLocaleString()}</text>
      </g>)}
      {series.map((row, index) => activeHidden.has(row.name) ? null : <polyline key={row.name} fill="none" stroke={color(index)} strokeWidth="1.5"
        points={row.values.map((value, position) => `${plotX(position, row.values.length)},${plotY(value, top)}`).join(' ')} />)}
      {labels.map(item => <text key={item.index} x={plotX(item.index, times.length)}
        y={PLOT.height - 8} className={css.date}>{item.text}</text>)}
    </svg>
    {series.length === 0 ? null : <div className={css.legend}>
      {series.map((row, index) => <button key={row.name} type="button" className={css.legendItem}
        aria-pressed={!activeHidden.has(row.name)}
        onClick={(event) => { choose(row.name, event.detail) }}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault()
            choose(row.name, event.shiftKey ? 2 : 1)
          } else if (event.key === ' ' || event.key === 'Spacebar') {
            event.preventDefault()
            choose(row.name, 1)
          }
        }}>
        <i className={css.dot} style={{ background: color(index) }} />
        {named ? row.name : legendLabel(row.name, t)}
      </button>)}
      {activeHidden.size > 0 && <button type="button" className={css.legendReset} onClick={() => {
        restoredFromSolo.current = null
        setHidden(new Set())
      }}>{t('usageShowAll')}</button>}
    </div>}
  </>
}

function Legend({ parts, t }: { parts: readonly UsagePart[]; t: (key: AccountKey) => string }) {
  return <div className={css.legend}>{percents(parts).slice(0, 6).map((part, index) => <span key={part.key} className={css.legendItem}>
    <i className={css.swatch} style={{ background: COLORS[index % COLORS.length] }} />
    {legendLabel(part.key, t)} <span className={css.percent}>{part.percent}%</span>
  </span>)}</div>
}

function segments(parts: readonly UsagePart[], order: readonly UsagePart[]) {
  const keys = order.map(part => part.key)
  return parts.filter(part => part.value > 0).map(part => <span key={part.key} className={css.segment}
    style={{ flexGrow: part.value, background: COLORS[Math.max(0, keys.indexOf(part.key)) % COLORS.length] }} />)
}

function barHeight(parts: readonly UsagePart[], columns: readonly (readonly UsagePart[])[]): number {
  const height = parts.reduce((sum, part) => sum + part.value, 0)
  const max = Math.max(1, ...columns.map(column => column.reduce((sum, part) => sum + part.value, 0)))
  return height / max * 100
}

function share(value: number, total: number): number {
  if (total <= 0) return 0
  return Math.round(value / total * 1000) / 10
}

function label(time: number): string {
  return new Date(time).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

function color(index: number): string {
  return COLORS[index % COLORS.length] as string
}

function legendLabel(key: string, t: (key: AccountKey) => string): string {
  if (key === 'hit') return t('usageCacheHit')
  if (key === 'miss') return t('usageCacheMiss')
  if (key === 'output') return t('usagePurposeOutput')
  if (key === 'plugin') return t('usagePurposePlugin')
  if (key === 'skill') return t('usagePurposeSkill')
  if (key === 'thinking') return t('usagePurposeThinking')
  return key
}
