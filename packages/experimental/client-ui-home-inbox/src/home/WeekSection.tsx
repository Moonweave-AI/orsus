/** Home section with four figures of the last seven days, each with its own small picture. */
import type { ReactNode } from 'react'
import { countWriting, durationWriting, Skeleton, StatRow, WeekCard, type WeekFigureWords } from '@moonweaveai/orsus-client-ui-primitives'
import type { HomeFigures } from './figures.ts'
import css from './Home.module.css'
import { IconAgent, IconCheckCircle, IconClock, IconHourglass } from './icons.tsx'
import type { HomeTranslate } from './model.ts'

/** Props of {@link WeekSection}. */
export interface WeekSectionProps {
  readonly t: HomeTranslate
  readonly locale: string | undefined
  readonly loading: boolean
  readonly now: number
  readonly figures: HomeFigures
  readonly onOpenAgents?: (() => void) | undefined
  readonly onOpenTasks?: (() => void) | undefined
  readonly onOpenInbox?: (() => void) | undefined
}

/**
 * Render the section. A quantity without a record is left out; without any record one sentence says when figures appear.
 * @param props - translator, language, figures, and page openers.
 * @returns the section.
 */
export function WeekSection({ t, locale, loading, now, figures, onOpenAgents, onOpenTasks, onOpenInbox }: WeekSectionProps): ReactNode {
  const words: WeekFigureWords = {
    hours: t('week.hours'), minutes: t('week.minutes'), today: t('section.today'), same: t('week.same'),
    more: amount => t('week.more', { amount }), less: amount => t('week.less', { amount }),
    last: t('week.last'), before: t('week.before'), picture: label => t('week.picture', { label }),
  }
  const shared = { words, locale, now }
  const duration = durationWriting(locale, words)
  const empty = Object.values(figures).every(figure => figure === undefined)
  return (
    <section className={css.secFull} aria-labelledby="hm-week">
      <div className={css.secH}>
        <h2 id="hm-week" className={css.heading}>{t('section.week')}</h2>
      </div>
      {loading
        ? <div className={css.weekLoading} aria-label={t('loading')}>{[0, 1, 2, 3].map(at => <Skeleton key={at} height={176} width="100%" />)}</div>
        : empty
          ? <p className={css.weekEmpty}>{t('week.empty')}</p>
          : (
            <StatRow label={t('section.week')}>
              <WeekCard
                {...shared} figure={figures.finished} label={t('week.finished')} icon={<IconAgent size={16} />}
                writing={countWriting(locale, t('week.run'), t('week.runs'))} onOpen={onOpenAgents} openLabel={t('week.openAgents')}
              />
              <WeekCard
                {...shared} figure={figures.worked} label={t('week.worked')} icon={<IconClock size={16} />}
                writing={duration} onOpen={onOpenAgents} openLabel={t('week.openAgents')}
              />
              <WeekCard
                {...shared} figure={figures.tasks} label={t('week.done')} icon={<IconCheckCircle size={16} />} better="more"
                writing={countWriting(locale, t('week.task'), t('week.tasks'))} onOpen={onOpenTasks} openLabel={t('week.openTasks')}
              />
              <WeekCard
                {...shared} figure={figures.answer} label={t('week.answer')} icon={<IconHourglass size={16} />} better="less" form="line"
                writing={duration} onOpen={onOpenInbox} openLabel={t('week.openInbox')}
              />
            </StatRow>
          )}
    </section>
  )
}
