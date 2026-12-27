/** Token use recorded on this computer: four figures, what the tokens were for, when they were used, and by what. */
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import {
  EmptyState, ErrorState,
  HourGrid, IconChevronLeftOutlineRegular, IconChevronRightOutlineRegular, kit, ProgressTrack, RankBars, SegmentedControl,
  SkeletonRows, Spark, SplitBar, StatCard, StatRow, TrayCard, type ChangeChipProps, type FigurePart, type SharePart, toolDisplayName,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { AccountKey } from './locales.ts'
import { rankedChats, usageHours, usageWindow, type UsageDaily, type UsageReport } from './usage-view.ts'
import css from './UsageBoard.module.css'

const DAY = 24 * 60 * 60 * 1000
/** Days the loaded report reaches back. */
const RECORDED_DAYS = 30
/** Rows a list shows before the rest is joined. */
const ROWS = 6
/** Parts of one bar that stay easy to tell apart. */
const PARTS = 4

/** Translator of the account texts. */
export type UsageTranslate = (key: AccountKey, params?: Readonly<Record<string, string | number>>) => string

const ICONS = {
  tokens: <kit.StrokeIcon size={16}><circle cx="8" cy="8" r="6" /><path d="M18.09 10.37A6 6 0 1 1 10.34 18" /><path d="M7 6h1v4" /><path d="m16.71 13.88.7.71-2.82 2.82" /></kit.StrokeIcon>,
  answers: <kit.StrokeIcon size={16}><path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z" /></kit.StrokeIcon>,
  tools: <kit.StrokeIcon size={16}><path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z" /></kit.StrokeIcon>,
  cache: <kit.StrokeIcon size={16}><ellipse cx="12" cy="5" rx="9" ry="3" /><path d="M3 5v14a9 3 0 0 0 18 0V5" /><path d="M3 12a9 3 0 0 0 18 0" /></kit.StrokeIcon>,
  model: <kit.StrokeIcon size={16}><path d="M12 8V4H8" /><rect width="16" height="12" x="4" y="8" rx="2" /><path d="M2 14h2" /><path d="M20 14h2" /><path d="M15 13v2" /><path d="M9 13v2" /></kit.StrokeIcon>,
  purpose: <kit.StrokeIcon size={16}><path d="M21 12c.55 0 1-.45.95-1a10 10 0 0 0-8.95-8.95c-.55-.05-1 .4-1 .95v8a1 1 0 0 0 1 1z" /><path d="M21.21 15.89A10 10 0 1 1 8 2.83" /></kit.StrokeIcon>,
  hours: <kit.StrokeIcon size={16}><circle cx="12" cy="12" r="10" /><path d="M12 6v6l4 2" /></kit.StrokeIcon>,
} as const

/**
 * Render the usage statistics of the last 30 days.
 * @param props - usage loader and localized copy.
 * @returns the usage board.
 */
export function UsageBoard({ loadUsage, t }: { loadUsage: () => Promise<UsageReport>; t: UsageTranslate }): ReactNode {
  const [report, setReport] = useState<UsageReport | null>(null)
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    let current = true
    setFailed(false)
    void loadUsage().then((value) => { if (current) setReport(value) }, () => { if (current) setFailed(true) })
    return () => { current = false }
  }, [loadUsage, attempt])
  if (failed) return (
    <ErrorState
      compact
      illustration="history"
      title={t('usageFailed')}
      desc={t('usageFailedBody')}
      retryLabel={t('usageRetry')}
      onRetry={() => { setReport(null); setAttempt(value => value + 1) }}
    />
  )
  if (report === null) return <SkeletonRows rows={3} label={t('usageLoading')} />
  return <Board report={report} t={t} />
}

function Board({ report, t }: { report: UsageReport; t: UsageTranslate }): ReactNode {
  const [now] = useState(() => Date.now())
  const [span, setSpan] = useState<7 | 30>(7)
  const [back, setBack] = useState(0)
  const shown = useMemo(() => usageWindow(report, now, span, back), [report, now, span, back])
  const before = useMemo(
    () => (back + 2) * span <= RECORDED_DAYS ? usageWindow(report, now, span, back + 1) : undefined,
    [report, now, span, back],
  )
  const language = document.documentElement.lang || undefined
  const amount = new Intl.NumberFormat(language)
  const short = new Intl.NumberFormat(language, { notation: 'compact', maximumFractionDigits: 1 })
  const share = new Intl.NumberFormat(language, { style: 'percent', maximumFractionDigits: 0 })
  const date = new Intl.DateTimeFormat(language, { month: 'short', day: 'numeric' })
  const inFull = (value: number): string => amount.format(value)
  const inPercent = (value: number): string => share.format(value)
  const first = shown.days[0]?.day ?? now
  const last = shown.days.at(-1)?.day ?? now
  const dayName = (day: number): string => now - day < DAY ? t('usageToday') : date.format(day)

  const change = (value: number, earlier: number | undefined): ChangeChipProps | undefined => {
    if (earlier === undefined || earlier === 0) return undefined
    const ratio = value / earlier - 1
    const text = share.format(Math.abs(ratio))
    const trend = Math.round(ratio * 100) === 0 ? 'flat' : ratio > 0 ? 'up' : 'down'
    return { trend, text, label: t(trend === 'flat' ? 'usageSame' : trend === 'up' ? 'usageMore' : 'usageLess', { amount: text }) }
  }
  const card = (
    id: string, label: string, icon: ReactNode, value: number, parts: FigurePart[], earlier: number | undefined,
    read: (day: UsageDaily) => number, write: (value: number) => string,
  ): ReactNode => {
    const chip = change(value, earlier)
    return (
      <StatCard key={id} icon={icon} label={label} parts={parts} change={chip} note={t(chip === undefined ? 'usageInRange' : 'usageBefore')}>
        <Spark
          label={t('usagePerDay', { label })} from={dayName(first)} to={dayName(last)}
          points={shown.days.map(day => ({ value: read(day), text: `${dayName(day.day)}: ${write(read(day))}` }))}
        />
      </StatCard>
    )
  }
  const partsOf = (rows: readonly { readonly key: string; readonly value: number }[], name: (key: string) => string): SharePart[] => {
    const kept = rows.length > PARTS ? rows.slice(0, PARTS - 1) : rows
    const rest = rows.slice(kept.length).reduce((sum, row) => sum + row.value, 0)
    return [...kept, ...(rest === 0 ? [] : [{ key: '', value: rest }])].map(row => ({
      id: row.key === '' ? 'others' : row.key, name: row.key === '' ? t('usageOthers') : name(row.key), value: row.value, text: short.format(row.value),
    }))
  }
  const chats = rankedChats(shown.report).slice(0, ROWS)
  // Several wire names can share one title (two memory tools), so rows add up by what the person reads.
  const named = new Map<string, number>()
  for (const tool of shown.tools) {
    const name = toolDisplayName(tool.key)
    named.set(name, (named.get(name) ?? 0) + tool.value)
  }
  const tools = [...named].map(([name, value]) => ({ name, value })).sort((a, b) => b.value - a.value).slice(0, ROWS)
  const empty = shown.tokens === 0 && shown.answers === 0 && shown.tools.length === 0
  const weekday = new Intl.DateTimeFormat(language, { weekday: 'short' })
  const hours = usageHours(shown.report)
  return (
    <section className={css.board} aria-label={t('usageTitle')}>
      <header className={css.head}>
        <div className={css.copy}>
          <h2 className={css.title}>{t('usageTitle')}</h2>
          <p className={css.note}>{t('usageNote')}</p>
        </div>
        <div className={css.controls}>
          <kit.IconButton size="xs" icon={IconChevronLeftOutlineRegular} label={t('usagePrevious')} disabled={before === undefined}
            onClick={() => { setBack(value => value + 1) }} />
          <span className={css.range}>{date.formatRange(first, last)}</span>
          <kit.IconButton size="xs" icon={IconChevronRightOutlineRegular} label={t('usageNext')} disabled={back === 0}
            onClick={() => { setBack(value => value - 1) }} />
          <SegmentedControl id="usage-span" label={t('usageSpan')} value={String(span)} onChange={(value) => { setSpan(value === '30' ? 30 : 7); setBack(0) }} options={[
            { value: '7', label: t('usageDays7') }, { value: '30', label: t('usageDays30') },
          ]} />
        </div>
      </header>
      {empty ? <EmptyState compact illustration="history" title={t('usageEmpty')} body={t('usageEmptyBody')} /> : <>
        <StatRow label={t('usageTitle')}>
          {card('tokens', t('usageTokens'), ICONS.tokens, shown.tokens, [{ value: short.format(shown.tokens) }], before?.tokens, day => day.tokens, inFull)}
          {card('answers', t('usageAnswers'), ICONS.answers, shown.answers, [{ value: amount.format(shown.answers) }], before?.answers, day => day.answers, inFull)}
          {card('tools', t('usageToolCalls'), ICONS.tools, shown.calls, [{ value: amount.format(shown.calls) }], before?.calls, day => day.calls, inFull)}
          {shown.input > 0 && (
            <StatCard icon={ICONS.cache} label={t('usageCached')} parts={[{ value: share.format(shown.cached / shown.input) }]} note={t('usageCachedNote')}>
              <ProgressTrack value={shown.cached / shown.input} label={t('usageCached')} valueText={share.format(shown.cached / shown.input)} />
            </StatCard>
          )}
        </StatRow>
        <div className={css.pair}>
          <TrayCard icon={ICONS.model} title={t('usageByModel')}>
            <SplitBar label={t('usageByModel')} formatShare={inPercent} parts={partsOf(shown.models, key => key === 'unknown' ? t('usageUnknownModel') : key)} />
          </TrayCard>
          <TrayCard icon={ICONS.purpose} title={t('usageByPurpose')}>
            <SplitBar label={t('usageByPurpose')} formatShare={inPercent} parts={shown.purposes.map(part => ({
              id: part.key, name: t(`usagePart_${part.key}`), value: part.value, text: short.format(part.value),
            }))} />
          </TrayCard>
        </div>
        <TrayCard icon={ICONS.hours} title={t('usageHours')} hint={t('usageHoursNote')}>
          <HourGrid
            label={t('usageHours')} ticks={[0, 6, 12, 18, 24].map(hour => ({ at: hour / 24, label: String(hour) }))}
            rows={hours.map((cells, index) => {
              // 4 January 2026 is a Sunday; the rows start on Monday.
              const name = weekday.format(new Date(2026, 0, 5 + index))
              return { id: String(index), head: name, cells: cells.map((value, hour) => ({ value, text: t('usageHourCell', { day: name, hour, tokens: amount.format(value) }) })) }
            })}
          />
        </TrayCard>
        <div className={css.pair}>
          <TrayCard icon={ICONS.answers} title={t('usageChats')}>
            {chats.length === 0 ? <p className={css.empty}>{t('usageNoChats')}</p> : (
              <RankBars label={t('usageChats')} rows={chats.map((chat) => {
                const inside = chat.children.reduce((sum, child) => sum + child.tokens, 0)
                return {
                  id: chat.id, name: chat.title !== '' ? chat.title : t(chat.id.startsWith('resident-') ? 'usageAgentChat' : 'usageUntitledChat'),
                  value: chat.tokens + inside, text: short.format(chat.tokens + inside),
                }
              })} />
            )}
          </TrayCard>
          <TrayCard icon={ICONS.tools} title={t('usageTools')}>
            {tools.length === 0 ? <p className={css.empty}>{t('usageNoTools')}</p> : (
              <RankBars label={t('usageTools')} rows={tools.map(tool => ({ id: tool.name, name: tool.name, value: tool.value, text: amount.format(tool.value) }))} />
            )}
          </TrayCard>
        </div>
      </>}
    </section>
  )
}
