/** Summary figure cards built strictly from recorded memories, sources, and pending review items. */
import type { ReactElement, ReactNode } from 'react'
import { localDayOf, Spark, StatCard, StatRow, type ChangeChipProps } from '@moonweaveai/orsus-client-ui-primitives'
import type { MemoryExplorerEpisode, MemoryExplorerFact } from '../../../types.ts'
import type { KnowledgeTranslate } from '../../QuestionMode.tsx'
import { MemoryIcon } from '../design/icons.tsx'
import { firstRecorded, formatMemoryDate, localDateFromDay, versionChains } from './data.ts'

const MAX_WEEKS = 16
const MIN_WEEKS = 4

/** One seven-day count bucket ending on `endDay`. */
export interface WeeklyBucket {
  readonly startDay: number
  readonly endDay: number
  readonly count: number
}

/**
 * Group recorded timestamps into seven-day buckets ending on the local calendar day of `nowMs`.
 * @param stampsMs - epoch milliseconds of recorded events.
 * @param nowMs - current epoch milliseconds.
 * @returns chronological weekly buckets, oldest first, or empty when no recent week holds a record.
 */
export function weeklyCounts(stampsMs: readonly number[], nowMs: number): readonly WeeklyBucket[] {
  const todayDay = localDayOf(nowMs)
  const days = stampsMs.filter(ms => Number.isFinite(ms) && ms > 0).map(localDayOf).filter(day => day <= todayDay)
  if (days.length === 0) return []
  const minDay = Math.min(...days)
  const spanWeeks = Math.floor((todayDay - minDay) / 7) + 1
  const weekCount = Math.min(MAX_WEEKS, Math.max(MIN_WEEKS, spanWeeks))
  const buckets: WeeklyBucket[] = []
  for (let idx = 0; idx < weekCount; idx += 1) {
    const endDay = todayDay - (weekCount - 1 - idx) * 7
    const startDay = endDay - 6
    const count = days.filter(day => day >= startDay && day <= endDay).length
    buckets.push({ startDay, endDay, count })
  }
  return buckets.some(bucket => bucket.count > 0) ? buckets : []
}

/** Props for {@link SummaryFigures}. */
export interface SummaryFiguresProps {
  readonly t: KnowledgeTranslate
  readonly now?: number | undefined
  readonly facts: readonly MemoryExplorerFact[]
  /** Older memories are not loaded yet, so the kept count is a lower bound. */
  readonly more?: boolean | undefined
  readonly history: readonly MemoryExplorerFact[]
  readonly episodes: readonly MemoryExplorerEpisode[]
  /** Pending check items when the review queue has loaded; `undefined` when details failed. */
  readonly waitingCount?: number | undefined
  readonly onOpenAll?: (() => void) | undefined
  readonly onOpenSources?: (() => void) | undefined
  readonly onOpenReview?: (() => void) | undefined
}

/**
 * Render the recorded figures row under the Summary search field.
 * Unrecorded quantities (such as zero answer-use records) are omitted rather than shown as zero.
 * @param props - active facts, version history, episodes, review count, and navigation callbacks.
 * @returns the figure row, or `null` when nothing has been recorded yet.
 */
export function SummaryFigures({
  t,
  now = Date.now(),
  facts,
  more = false,
  history,
  episodes,
  waitingCount,
  onOpenAll,
  onOpenSources,
  onOpenReview,
}: SummaryFiguresProps): ReactElement | null {
  const hasAnyRecord = facts.length > 0 || episodes.length > 0 || (waitingCount ?? 0) > 0
  if (!hasAnyRecord) return null

  const locale = t('memory.page.locale')
  const amount = new Intl.NumberFormat(locale)
  const formatUnit = (value: number, oneKey: 'memory.figure.unitMemory' | 'memory.figure.unitSource' | 'memory.figure.unitItem',
    manyKey: 'memory.figure.unitMemories' | 'memory.figure.unitSources' | 'memory.figure.unitItems'): string =>
    `${amount.format(value)} ${t(value === 1 ? oneKey : manyKey)}`

  const dayLabel = (day: number): string => formatMemoryDate(t, localDateFromDay(day).toISOString(), now)

  const weeklyChange = (
    buckets: readonly WeeklyBucket[],
    writeAmount: (n: number) => string,
  ): ChangeChipProps | undefined => {
    if (buckets.length < 2) return undefined
    const latest = buckets.at(-1)?.count ?? 0
    const before = buckets.at(-2)?.count ?? 0
    if (latest === 0 && before === 0) return undefined
    const diff = latest - before
    const trend = diff > 0 ? 'up' : diff < 0 ? 'down' : 'flat'
    const text = trend === 'flat' ? t('memory.figure.sameAsWeekBefore') : writeAmount(Math.abs(diff))
    return {
      trend,
      text,
      sentiment: diff > 0 ? 'positive' : 'neutral',
      label: trend === 'flat'
        ? t('memory.figure.sameAsWeekBefore')
        : t(diff > 0 ? 'memory.figure.moreWeek' : 'memory.figure.lessWeek', { amount: text }),
    }
  }

  const renderSpark = (
    buckets: readonly WeeklyBucket[],
    cardLabel: string,
    writeAmount: (n: number) => string,
  ): ReactNode => {
    const first = buckets[0]
    if (buckets.length < 2 || first === undefined) return undefined
    return (
      <Spark
        form="columns"
        label={t('memory.figure.sparkLabel', { label: cardLabel })}
        from={dayLabel(first.startDay)}
        to={t('memory.group.today')}
        points={buckets.map(bucket => ({
          value: bucket.count,
          text: t('memory.figure.weekPoint', {
            date: dayLabel(bucket.startDay),
            amount: writeAmount(bucket.count),
          }),
        }))}
      />
    )
  }

  const chainOf = versionChains([...facts, ...history])
  const learnedStamps = facts.map((fact) => {
    const earliest = chainOf(fact).at(-1) ?? fact
    const iso = firstRecorded(earliest) ?? earliest.recordedFrom ?? earliest.validFrom
    return Date.parse(iso)
  })
  const learnedWeeks = weeklyCounts(learnedStamps, now)
  const writeMemories = (n: number): string => formatUnit(n, 'memory.figure.unitMemory', 'memory.figure.unitMemories')
  const keptChange = weeklyChange(learnedWeeks, writeMemories)

  const sourceStamps = episodes.map(ep => Date.parse(ep.recordedAt))
  const sourceWeeks = weeklyCounts(sourceStamps, now)
  const writeSources = (n: number): string => formatUnit(n, 'memory.figure.unitSource', 'memory.figure.unitSources')
  const sourceChange = weeklyChange(sourceWeeks, writeSources)

  const usedFacts = facts.filter(fact => fact.accessCount > 0)
  const totalUses = usedFacts.reduce((sum, fact) => sum + fact.accessCount, 0)

  const cards: ReactElement[] = []

  if (facts.length > 0 || episodes.length > 0) {
    const label = t('memory.figure.kept')
    cards.push(
      <StatCard
        key="kept"
        icon={<MemoryIcon name="layers" size={16} />}
        label={label}
        parts={[{
          value: `${amount.format(facts.length)}${more ? '+' : ''}`,
          unit: t(facts.length === 1 ? 'memory.figure.unitMemory' : 'memory.figure.unitMemories'),
        }]}
        change={keptChange}
        note={keptChange === undefined ? t('memory.figure.learnedPerWeek') : t('memory.figure.vsWeekBefore')}
        openLabel={t('memory.figure.openAll')}
        onOpen={onOpenAll}
      >
        {renderSpark(learnedWeeks, label, writeMemories)}
      </StatCard>,
    )
  }

  if (episodes.length > 0) {
    const label = t('memory.figure.sources')
    cards.push(
      <StatCard
        key="sources"
        icon={<MemoryIcon name="doc" size={16} />}
        label={label}
        parts={[{
          value: amount.format(episodes.length),
          unit: t(episodes.length === 1 ? 'memory.figure.unitSource' : 'memory.figure.unitSources'),
        }]}
        change={sourceChange}
        note={sourceChange === undefined ? t('memory.figure.recordedPerWeek') : t('memory.figure.vsWeekBefore')}
        openLabel={t('memory.figure.openSources')}
        onOpen={onOpenSources}
      >
        {renderSpark(sourceWeeks, label, writeSources)}
      </StatCard>,
    )
  }

  if (usedFacts.length > 0) {
    cards.push(
      <StatCard
        key="used"
        icon={<MemoryIcon name="message-square" size={16} />}
        label={t('memory.figure.used')}
        parts={[{
          value: amount.format(usedFacts.length),
          unit: t(usedFacts.length === 1 ? 'memory.figure.unitMemory' : 'memory.figure.unitMemories'),
        }]}
        note={t(totalUses === 1 ? 'memory.figure.usedOnceTotal' : 'memory.figure.usedTimesTotal', {
          count: amount.format(totalUses),
        })}
        openLabel={t('memory.figure.openAll')}
        onOpen={onOpenAll}
      />,
    )
  }

  if (waitingCount !== undefined) {
    cards.push(
      <StatCard
        key="waiting"
        icon={<MemoryIcon name="inbox" size={16} />}
        label={t('memory.figure.waiting')}
        parts={[{
          value: amount.format(waitingCount),
          unit: t(waitingCount === 1 ? 'memory.figure.unitItem' : 'memory.figure.unitItems'),
        }]}
        note={t(waitingCount > 0 ? 'memory.figure.needsCheck' : 'memory.figure.allChecked')}
        openLabel={t('memory.figure.openReview')}
        onOpen={onOpenReview}
      />,
    )
  }

  if (cards.length === 0) return null
  return (
    <div data-summary-figures="">
      <StatRow label={t('memory.figure.group')}>{cards}</StatRow>
    </div>
  )
}
