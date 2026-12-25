/** Hero card and secondary Goal card components rendered on the Goals Overview. */
import type { ReactNode } from 'react'
import {
  Button, ChangeChip, EntityRichText, Figure, IconTile, Tag, TrendChart, kit,
} from '@moonweaveai/orsus-client-ui-primitives'
import { buildGoalTrend } from './chart.ts'
import type { GoalFields } from './entity.ts'
import {
  goalVisualOf, PaceStatus, PeopleStrip,
  type GoalApprovalItem, type GoalProjectInfo, type GoalTaskInfo,
} from './GoalParts.tsx'
import {
  formatCardKrMetric, formatKeyResultMetric, goalHealth, goalPaceOf,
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

/** Props of {@link HeroGoalCard}. */
export interface HeroGoalCardProps {
  readonly t: GoalsTranslate
  readonly goal: CardGoalRow
  readonly now: number
  readonly readOnly: boolean
  readonly peopleMap: ReadonlyMap<string, GoalPersonOption>
  readonly approvals: readonly GoalApprovalItem[]
  readonly goalSessions: Readonly<Record<string, string>>
  readonly personOf: (id: string | null | undefined) => GoalPersonOption | undefined
  readonly nameOf: (id: string | null | undefined) => string
  readonly onOpenGoal: (goalId: string, focusCheckIn?: boolean) => void
  readonly onPublishDraft: (goalId: string, checkInId: string) => void
  readonly onAdvanceAgent?: ((goal: CardGoalRow) => void) | undefined
}

/**
 * Render the Hero card for the active goal that needs help most.
 * @param props - hero goal, lookups, permissions, and callbacks.
 * @returns Hero card element.
 */
export function HeroGoalCard({
  t, goal, now, readOnly, peopleMap, approvals, goalSessions,
  personOf, nameOf, onOpenGoal, onPublishDraft, onAdvanceAgent,
}: HeroGoalCardProps): ReactNode {
  const heroHealth = goalHealth(goal)
  const heroPace = goalPaceOf(goal, now, t)
  const heroVis = goalVisualOf(goal, heroPace.needsHelp, heroHealth)
  const heroTrend = buildGoalTrend(goal, now, t, { detailedTicks: true })
  const draftCi = goal.checkins.find(ci => ci.draft === true)
  const lastCi = goal.checkins.find(ci => !ci.draft)
  const notedPoint = goal.krs.flatMap(kr => kr.history ?? []).reverse().find(pt => pt.note !== undefined)
  const lowKr = goal.krs.filter(kr => kr.progress < 1).sort((a, b) => a.progress - b.progress)[0]
  const heroApproval = approvals.find(item => item.goalId === goal.id)
  const heroSession = goalSessions[goal.id]
  const agentCandidate = [goal.owner, ...goal.people]
    .map(id => personOf(id))
    .find(person => person?.kind === 'agent')
    ?? [...peopleMap.values()].find(person => person.kind === 'agent')

  const reasonContent: ReactNode = lastCi !== undefined
    ? <EntityRichText text={lastCi.text} interactive={false} />
    : notedPoint?.note !== undefined
      ? notedPoint.note
      : lowKr !== undefined
        ? t('hero.krReason', { name: lowKr.name, metric: formatKeyResultMetric(lowKr) })
        : goal.desc !== undefined && goal.desc.trim() !== ''
          ? <EntityRichText text={goal.desc} interactive={false} />
          : t('hero.noCheckIn')

  const primaryAction: { readonly label: string; readonly run: () => void } | undefined = heroApproval !== undefined
    ? { label: t('hero.reviewApproval'), run: () => { onOpenGoal(goal.id) } }
    : !readOnly && draftCi !== undefined
      ? { label: t('hero.publishDraft'), run: () => { onPublishDraft(goal.id, draftCi.id) } }
      : onAdvanceAgent !== undefined && (!readOnly || heroSession !== undefined) && agentCandidate !== undefined
        ? {
          label: heroSession !== undefined ? t('agentSession.open') : t('agentSession.advanceWith', { name: agentCandidate.name }),
          run: () => { onAdvanceAgent(goal) },
        }
        : !readOnly
          ? { label: t('checkIn.button'), run: () => { onOpenGoal(goal.id, true) } }
          : undefined

  return (
    <section className={css.heroCard}>
      <div className={css.heroLeft}>
        <button type="button" className={css.heroHeadBtn} data-goal-row="" role="option" aria-selected={false}
          onClick={() => { onOpenGoal(goal.id) }}>
          <IconTile icon={heroVis.icon} hue={heroVis.hue} size={36} />
          <span className={`${css.heroTitle} ${css.trunc}`}>{goal.title}</span>
          {draftCi !== undefined && <Tag tone="warning">{t('checkIn.hasDraft')}</Tag>}
        </button>

        <div className={css.heroMetricRow}>
          <GoalFigure t={t} progress={goal.progress} weekPoints={heroTrend.weekPoints} size="lg" />
          <PaceStatus dot={heroPace.dot} text={heroPace.fullText} />
        </div>

        <div className={css.heroReason}>{reasonContent}</div>

        <div className={css.heroActions}>
          {primaryAction !== undefined && (
            <Button variant="primary" size="md" onClick={primaryAction.run}>{primaryAction.label}</Button>
          )}
          <Button variant={primaryAction === undefined ? 'primary' : 'secondary'} size="md" onClick={() => { onOpenGoal(goal.id) }}>
            {t('openGoal')}
          </Button>
        </div>

        <PeopleStrip ownerId={goal.owner} peopleIds={goal.people} personOf={personOf} nameOf={nameOf} t={t} size={22} />
      </div>

      <div className={css.heroRight}>
        <TrendChart
          points={heroTrend.points}
          plan={heroTrend.plan}
          planLabel={t('chart.plan')}
          forecast={heroTrend.forecast}
          forecastLabel={heroTrend.forecastPct === undefined || heroTrend.forecastPct === 100 ? undefined : `${heroTrend.forecastPct}%`}
          scale={GOAL_SCALE}
          ticks={heroTrend.ticks}
          height={184}
          label={t('chart.aria', { title: goal.title, pct: Math.round(goal.progress * 100) })}
        />
      </div>
    </section>
  )
}

/** Props of {@link SecondaryGoalCard}. */
export interface SecondaryGoalCardProps {
  readonly t: GoalsTranslate
  readonly goal: CardGoalRow
  readonly now: number
  readonly projectMap: ReadonlyMap<string, GoalProjectInfo>
  readonly tasks: readonly GoalTaskInfo[]
  readonly personOf: (id: string | null | undefined) => GoalPersonOption | undefined
  readonly nameOf: (id: string | null | undefined) => string
  readonly onOpenGoal: (goalId: string) => void
}

/**
 * Render one compact Goal card with tile, status, share done, line against the plan, key results, and the latest note.
 * @param props - goal record, lookups, and open callback.
 * @returns Goal card element.
 */
export function SecondaryGoalCard({
  t, goal, now, projectMap, tasks, personOf, nameOf, onOpenGoal,
}: SecondaryGoalCardProps): ReactNode {
  const h = goalHealth(goal)
  const pace = goalPaceOf(goal, now, t)
  const vis = goalVisualOf(goal, pace.needsHelp, h)
  const trend = buildGoalTrend(goal, now, t)
  const hasDraft = goal.checkins.some(ci => ci.draft === true)
  const lastCheckIn = goal.checkins.find(ci => !ci.draft)
  const linkedTask = tasks.find(task => goal.projects.includes(task.project) && task.status !== 'done')
  const nextKr = goal.krs.find(kr => kr.progress < 1)
  const footActorId = lastCheckIn?.who ?? linkedTask?.assignee ?? goal.owner
  const footActor = personOf(footActorId)
  const footText = lastCheckIn !== undefined
    ? <EntityRichText text={lastCheckIn.text} interactive={false} />
    : linkedTask !== undefined
      ? linkedTask.title
      : nextKr !== undefined
        ? t('card.nextKr', { name: nextKr.name, metric: formatKeyResultMetric(nextKr) })
        : goal.projects.map(id => projectMap.get(id)?.name).find(Boolean) ?? nameOf(goal.owner)

  return (
    <article className={css.goalCard}>
      <button type="button" className={css.cardHeadBtn} data-goal-row="" role="option" aria-selected={false}
        onClick={() => { onOpenGoal(goal.id) }}>
        <IconTile icon={vis.icon} hue={vis.hue} size={36} />
        <span className={css.cardTitleCol}>
          <span className={css.cardTitleLine}>
            <span className={`${css.cardTitle} ${css.trunc}`}>{goal.title}</span>
            {hasDraft && <Tag tone="warning">{t('checkIn.hasDraft')}</Tag>}
          </span>
          <PaceStatus dot={pace.dot} text={pace.fullText} />
        </span>
      </button>

      <div className={css.cardMetricRow} onClick={() => { onOpenGoal(goal.id) }}>
        <GoalFigure t={t} progress={goal.progress} weekPoints={trend.weekPoints} size="md" />
      </div>

      <div className={css.cardChartWrap} onClick={() => { onOpenGoal(goal.id) }}>
        <TrendChart points={trend.points} plan={trend.plan} ticks={trend.ticks} height={72}
          label={t('chart.aria', { title: goal.title, pct: Math.round(goal.progress * 100) })} />
      </div>

      <div className={css.cardKrList}>
        {goal.krs.length === 0 ? (
          <span className={css.metaMuted}>{t('kr.noneShort')}</span>
        ) : (
          goal.krs.slice(0, 2).map(kr => (
            <div key={kr.id} className={css.cardKrLabels}>
              <span className={css.trunc}>{kr.name}</span>
              <span className={`${css.cardKrVal} ${css.tnum}`}>{formatCardKrMetric(t, kr)}</span>
            </div>
          ))
        )}
      </div>

      <div className={css.cardFoot}>
        {footActorId !== null && (
          <kit.PersonAvatar id={footActorId} kind={footActor?.kind ?? 'human'} name={nameOf(footActorId)} avatar={footActor?.avatar} size={22} />
        )}
        <span className={css.trunc}>{footText}</span>
      </div>
    </article>
  )
}
