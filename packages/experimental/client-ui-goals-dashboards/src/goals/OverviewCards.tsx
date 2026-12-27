/** Uniform Goal card component and shared figure rendered on the Goals Overview and Goal detail page. */
import type { ReactNode } from 'react'
import {
  ChangeChip, Figure, IconTile, Tag, TrendChart,
} from '@moonweaveai/orsus-client-ui-primitives'
import { buildGoalTrend } from './chart.ts'
import type { GoalFields } from './entity.ts'
import {
  goalVisualOf, PaceStatus,
  type GoalApprovalItem, type GoalProjectInfo, type GoalTaskInfo,
} from './GoalParts.tsx'
import {
  goalHealth, goalNextStepOf, goalPaceOf,
  type GoalsTranslate,
} from './model.ts'
import type { GoalPersonOption } from './NewGoalDialog.tsx'
import css from './Goals.module.css'

/** Goal entity with id as rendered in Overview cards. */
export type CardGoalRow = GoalFields & { readonly id: string }

const pct = (value: number): string => `${Math.round(Math.min(1, Math.max(0, value)) * 100)}%`

/**
 * Render how a goal stands: its share done and what the last seven days added.
 * @param props - Translator, share done, points gained in seven days, and size.
 * @returns The number with its change.
 */
export function GoalFigure({ t, progress, weekPoints, size }: {
  readonly t: GoalsTranslate
  readonly progress: number
  readonly weekPoints: number | undefined
  readonly size: 'md' | 'lg'
}): ReactNode {
  return (
    <span className={css.goalFigure}>
      <Figure parts={[{ value: pct(progress) }]} size={size} />
      {weekPoints !== undefined && (
        <ChangeChip
          trend={weekPoints > 0 ? 'up' : weekPoints < 0 ? 'down' : 'flat'}
          sentiment={weekPoints > 0 ? 'positive' : weekPoints < 0 ? 'negative' : 'neutral'}
          text={t('change.points', { points: Math.abs(weekPoints) })}
          label={t(weekPoints < 0 ? 'change.lost' : 'change.gained', { points: Math.abs(weekPoints) })}
        />
      )}
      {weekPoints !== undefined && <span className={css.metaMuted}>{t('change.week')}</span>}
    </span>
  )
}

/** Lines of the scale of every full goal chart. */
export const GOAL_SCALE = [{ at: 0, label: '0%' }, { at: 0.5, label: '50%' }, { at: 1, label: '100%' }] as const

/** Props of {@link SecondaryGoalCard}. */
export interface SecondaryGoalCardProps {
  readonly t: GoalsTranslate
  readonly goal: CardGoalRow
  readonly now: number
  readonly projectMap: ReadonlyMap<string, GoalProjectInfo>
  readonly tasks: readonly GoalTaskInfo[]
  readonly approvals?: readonly GoalApprovalItem[] | undefined
  readonly personOf: (id: string | null | undefined) => GoalPersonOption | undefined
  readonly nameOf: (id: string | null | undefined) => string
  readonly onOpenGoal: (goalId: string) => void
}

/**
 * Render one calm Goal card on the Overview: name, state, percent, small curve, and single-line next step.
 * @param props - goal record, lookups, and open callback.
 * @returns Goal card element.
 */
export function SecondaryGoalCard({
  t, goal, now, projectMap, tasks, approvals, onOpenGoal,
}: SecondaryGoalCardProps): ReactNode {
  const h = goalHealth(goal)
  const pace = goalPaceOf(goal, now, t)
  const vis = goalVisualOf(goal, pace.needsHelp, h)
  const trend = buildGoalTrend(goal, now, t)
  const hasDraft = goal.checkins.some(ci => ci.draft === true)
  const nextStep = goalNextStepOf(goal, { tasks, projectMap, approvals, t })

  return (
    <article className={css.goalCard} onClick={() => { onOpenGoal(goal.id) }}>
      <button
        type="button"
        className={css.cardHit}
        data-goal-row=""
        role="option"
        aria-selected={false}
        aria-label={goal.title}
        onClick={(event) => { event.stopPropagation(); onOpenGoal(goal.id) }}
      />
      <div className={css.cardHeadRow}>
        <IconTile icon={vis.icon} hue={vis.hue} size={36} />
        <span className={css.cardTitleCol}>
          <span className={css.cardTitleLine}>
            <span className={`${css.cardTitle} ${css.trunc}`}>{goal.title}</span>
            {hasDraft && <Tag tone="warning">{t('checkIn.hasDraft')}</Tag>}
          </span>
          <PaceStatus dot={pace.dot} text={pace.fullText} />
        </span>
      </div>

      <div className={css.cardMetricRow}>
        <GoalFigure t={t} progress={goal.progress} weekPoints={trend.weekPoints} size="md" />
      </div>

      <div className={css.cardChartWrap}>
        <TrendChart
          points={trend.points}
          plan={trend.plan}
          ticks={trend.ticks}
          height={68}
          label={t('chart.aria', { title: goal.title, pct: Math.round(goal.progress * 100) })}
        />
      </div>

      <div className={css.cardFoot}>
        <span className={css.trunc} title={nextStep}>{nextStep}</span>
      </div>
    </article>
  )
}

/** Props of {@link HeroGoalCard}, aliased to the uniform Overview card layout. */
export interface HeroGoalCardProps extends SecondaryGoalCardProps {
  readonly readOnly?: boolean | undefined
  readonly peopleMap?: ReadonlyMap<string, GoalPersonOption> | undefined
  readonly goalSessions?: Readonly<Record<string, string>> | undefined
  readonly onPublishDraft?: ((goalId: string, checkInId: string) => void) | undefined
  readonly onAdvanceAgent?: ((goal: CardGoalRow) => void) | undefined
}

/**
 * Alias for the uniform Goal overview card so callers importing `HeroGoalCard` render the same calm 5-fact card.
 * @param props - goal card props.
 * @returns Goal card element.
 */
export function HeroGoalCard(props: HeroGoalCardProps): ReactNode {
  return <SecondaryGoalCard {...props} />
}
