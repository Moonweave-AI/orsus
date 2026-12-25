/** Row of figure cards above the live view of the Agent cluster page. */
import type { ReactNode } from 'react'
import {
  IconCheckCircleOutlineRegular,
  IconClockOutlineRegular,
  IconFileSearchOutlineRegular,
  RankBars,
  Spark,
  StatCard,
  StatRow,
  type FigurePart,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { TranslateNS } from '@moonweaveai/orsus-client-ui-slots'
import { CLUSTER_FIGURE_DAYS, type ClusterFigureData } from './cluster-figures.ts'
import css from './ClusterPage.module.css'
import { formatCount } from './count-label.ts'
import type { NS } from './locales.ts'

/** Props of {@link ClusterFigures}. */
export interface ClusterFiguresProps {
  readonly figures: ClusterFigureData
  /** Agent names by resident id. */
  readonly names: ReadonlyMap<string, string>
  readonly now: number
  readonly t: TranslateNS<typeof NS>
}

/**
 * Render the cards of the quantities that have a record.
 * @param props - figures, agent names, present instant, and translator.
 * @returns the row, or nothing without any record.
 */
export function ClusterFigures({ figures, names, now, t }: ClusterFiguresProps): ReactNode {
  const { finished, time, files } = figures
  if (finished === undefined && time === undefined && files === undefined) return null
  const date = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' })
  const duration = (ms: number): FigurePart[] => {
    const minutes = Math.round(ms / 60_000)
    if (minutes < 60) return [{ value: minutes === 0 ? '<1' : String(minutes), unit: t('figures.minutes') }]
    return [
      { value: String(Math.floor(minutes / 60)), unit: t('figures.hours') },
      ...(minutes % 60 === 0 ? [] : [{ value: String(minutes % 60), unit: t('figures.minutes') }]),
    ]
  }
  const durationText = (ms: number): string => duration(ms).map(part => `${part.value} ${part.unit ?? ''}`).join(' ')
  const dayText = (day: number): string => now - day < 86_400_000 ? t('figures.today') : date.format(day)
  const firstDay = finished?.days[0]?.day ?? now
  const lines = [
    ...(files?.added === undefined ? [] : [`+${files.added}`]),
    ...(files?.deleted === undefined ? [] : [`−${files.deleted}`]),
  ].join(' ')
  return (
    <StatRow label={t('figures.label')} className={css.figures}>
      {finished !== undefined && (
        <StatCard
          icon={<IconCheckCircleOutlineRegular size={16} />} label={t('figures.finished')} picture="beside"
          parts={[{ value: String(finished.total) }]} note={t('figures.lastDays', { days: CLUSTER_FIGURE_DAYS })}
        >
          {finished.days.length >= 2
            ? (
              <Spark
                label={t('figures.finishedPicture', { days: CLUSTER_FIGURE_DAYS })} from={dayText(firstDay)} to={t('figures.today')}
                points={finished.days.map(day => ({ value: day.count, text: `${dayText(day.day)}: ${day.count}` }))}
              />
            )
            : undefined}
        </StatCard>
      )}
      {files !== undefined && (
        <StatCard
          icon={<IconFileSearchOutlineRegular size={16} />} label={t('figures.files')} parts={[{ value: String(files.count) }]}
          note={lines === '' ? undefined : t('figures.lines', { lines })}
        />
      )}
      {time !== undefined && (
        <StatCard
          icon={<IconClockOutlineRegular size={16} />} label={t('figures.time')} parts={duration(time.ms)} picture="beside"
          note={formatCount(t, 'count.agents', time.agents)}
        >
          <RankBars
            dense label={t('figures.timePicture')}
            rows={time.parts.map((part, index) => ({
              id: part.id ?? `rest-${index}`,
              name: part.id === undefined ? t('figures.others') : (names.get(part.id) ?? t('figures.unnamed')),
              value: part.ms,
              text: durationText(part.ms),
            }))}
          />
        </StatCard>
      )}
    </StatRow>
  )
}
