/** Goal detail page (`W4.goal`): progress curve, key results with history, check-ins, What happened, and side rail. */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ErrorBar,
  Button, IconArchiveOutlineRegular, IconCheckCircleOutlineRegular, IconChevronDownOutlineRegular,
  IconChevronRightOutlineRegular, IconChevronUpOutlineRegular, IconCloseOutlineRegular, IconCopyOutlineRegular,
  IconEllipsisOutlineRegular, IconPlusOutlineRegular, IconTrashOutlineRegular, QuietArea, QuietField, TrendChart, kit,
} from '@moonweaveai/orsus-client-ui-primitives'
import { buildGoalTrend } from './chart.ts'
import type { GoalFields } from './entity.ts'
import { GoalCheckInComposer, GoalWhatHappened } from './GoalCheckIns.tsx'
import { GoalKrRow } from './GoalKrRow.tsx'
import { GoalMarkdownDescription } from './GoalMarkdown.tsx'
import {
  GoalBanners, HealthBadge, PaceStatus, ProjectGlyph,
  type GoalActivityItem, type GoalApprovalItem, type GoalEdit, type GoalPeekOps, type GoalProjectInfo,
  type GoalTaskInfo, type KeyResultEdit,
} from './GoalParts.tsx'
import { GoalSideRail } from './GoalSideRail.tsx'
import { clampKrMagnitude, goalDate, goalNextStepOf, goalPaceOf, type GoalsTranslate } from './model.ts'
import type { GoalPersonOption } from './NewGoalDialog.tsx'
import { GOAL_SCALE, GoalFigure } from './OverviewCards.tsx'
import css from './Goals.module.css'

export {
  GoalBanners, HealthBadge, ProjectGlyph,
  type GoalActivityItem, type GoalApprovalItem, type GoalEdit, type GoalPeekOps, type GoalProjectInfo,
  type GoalTaskInfo, type KeyResultEdit,
}

/** Props of {@link GoalPeek} (full two-column Goal detail page). */
export interface GoalPeekProps {
  /** Entries the page adds above the goal's own actions in the menu. */
  readonly menuExtra?: readonly kit.MenuEntry[] | undefined
  readonly t: GoalsTranslate
  readonly goal: GoalFields & { readonly id: string }
  readonly now: number
  readonly readOnly?: boolean | undefined
  readonly people: readonly GoalPersonOption[]
  readonly personOf: (id: string | null | undefined) => GoalPersonOption | undefined
  readonly nameOf: (id: string) => string
  readonly projects: readonly GoalProjectInfo[]
  readonly tasks?: readonly GoalTaskInfo[] | undefined
  readonly approvals: readonly GoalApprovalItem[]
  readonly activity: readonly GoalActivityItem[]
  readonly focusCheckIn?: boolean | undefined
  readonly agentCard?: { readonly agent: GoalPersonOption; readonly label: string; readonly onRun: () => void } | undefined
  readonly onBack?: (() => void) | undefined
  readonly onStep?: ((delta: -1 | 1) => void) | undefined
  readonly onOpenProject?: ((projectId: string) => void) | undefined
  readonly ops: GoalPeekOps
}

const MAX_KR_MAGNITUDE = 1e12

/**
 * Render the two-column Goal detail page: chart, key results with history, check-in composer, What happened feed, and side facts.
 * @param props - goal record, workspace lookups, permissions, navigation callbacks, and mutations.
 * @returns Goal detail page element.
 */
export function GoalPeek({
  t, goal, now, readOnly = false, people, personOf, nameOf, projects, tasks = [], approvals, activity,
  focusCheckIn = false, agentCard, onBack, onStep, onOpenProject, ops, menuExtra = [],
}: GoalPeekProps): ReactNode {
  const [addingKr, setAddingKr] = useState(false)
  const [krName, setKrName] = useState('')
  const [krStart, setKrStart] = useState('0')
  const [krTarget, setKrTarget] = useState('')
  const [krUnit, setKrUnit] = useState('')
  const [krErr, setKrErr] = useState<string | null>(null)
  const [editingDesc, setEditingDesc] = useState(false)
  const [descDraft, setDescDraft] = useState(goal.desc ?? '')
  const composerRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    setAddingKr(false)
    setKrName('')
    setKrStart('0')
    setKrTarget('')
    setKrUnit('')
    setKrErr(null)
    setEditingDesc(false)
    setDescDraft(goal.desc ?? '')
  }, [goal.id])

  const focusCheckInBox = (): void => {
    composerRef.current?.querySelector<HTMLTextAreaElement>('textarea')?.focus()
  }

  useEffect(() => {
    if (focusCheckIn) focusCheckInBox()
  }, [focusCheckIn, goal.id])

  const submitKr = (): void => {
    const trimmed = krName.trim()
    const startVal = Number(krStart)
    const targetVal = Number(krTarget)
    if (trimmed === '') { setKrErr(t('result.errName')); return }
    if (goal.krs.some(item => item.name.toLowerCase() === trimmed.toLowerCase())) { setKrErr(t('result.errDup')); return }
    if (krTarget.trim() === '' || !Number.isFinite(startVal) || !Number.isFinite(targetVal)
      || Math.abs(startVal) > MAX_KR_MAGNITUDE || Math.abs(targetVal) > MAX_KR_MAGNITUDE || startVal === targetVal) {
      setKrErr(t('result.errRange'))
      return
    }
    ops.addKr(trimmed, clampKrMagnitude(startVal), clampKrMagnitude(targetVal), krUnit.trim())
    setAddingKr(false)
    setKrName('')
    setKrStart('0')
    setKrTarget('')
    setKrUnit('')
    setKrErr(null)
  }

  const pace = goalPaceOf(goal, now, t)
  const projectMap = useMemo(() => new Map(projects.map(project => [project.id, project])), [projects])
  const nextStep = goalNextStepOf(goal, { tasks, projectMap, approvals, t })
  const trend = useMemo(() => buildGoalTrend(goal, now, t, { readCheckIns: true, detailedTicks: true }), [goal, now, t])

  const menuItems: kit.MenuEntry[] = [
    ...menuExtra,
    ...(readOnly ? [] : [
      ...(menuExtra.length > 0 ? [{ type: 'sep' as const }] : []),
      {
        id: 'done',
        icon: IconCheckCircleOutlineRegular,
        label: goal.state === 'achieved' ? t('reopenGoal') : t('markAchieved'),
        onSelect: () => { ops.updateGoal({ done: goal.state !== 'achieved' }) },
      },
      { id: 'duplicate', icon: IconCopyOutlineRegular, label: t('duplicate'), onSelect: ops.duplicate },
      {
        id: 'archive',
        icon: IconArchiveOutlineRegular,
        label: goal.archived === true ? t('restore') : t('archive'),
        onSelect: ops.toggleArchive,
      },
      { type: 'sep' as const },
      { id: 'delete', icon: IconTrashOutlineRegular, label: t('deleteEllipsis'), danger: true, onSelect: ops.requestDelete },
    ]),
  ]

  return (
    <article className={css.detailPage} aria-label={t('peek.label')}>
      <header className={css.detailBar}>
        <div className={css.crumbRow}>
          {onBack !== undefined && (
            <>
              <Button variant="ghost" size="sm" onClick={onBack}>{t('backToGoals')}</Button>
              <IconChevronRightOutlineRegular size={14} className={css.metaMuted} />
            </>
          )}
          <span className={`${css.crumbCurrent} ${css.trunc}`}>{goal.title}</span>
        </div>
        <span className={css.grow} />
        {onStep !== undefined && (
          <>
            <kit.IconButton icon={IconChevronUpOutlineRegular} label={t('peek.previous')} kbd="K" onClick={() => { onStep(-1) }} />
            <kit.IconButton icon={IconChevronDownOutlineRegular} label={t('peek.next')} kbd="J" onClick={() => { onStep(1) }} />
          </>
        )}
        {!readOnly && goal.state !== 'achieved' && (
          <Button variant="primary" size="sm" onClick={focusCheckInBox}>{t('checkIn.button')}</Button>
        )}
        {menuItems.length > 0 && (
          <kit.Menu width={220} align="end" label={t('moreActions')} items={menuItems}
            trigger={({ open, ...button }) => (
              <kit.IconButton icon={IconEllipsisOutlineRegular} label={t('moreActions')} pressed={open} {...button} />
            )} />
        )}
        {onBack !== undefined && (
          <kit.IconButton icon={IconCloseOutlineRegular} label={t('close')} onClick={onBack} />
        )}
      </header>

      <div className={css.detailTwoCol}>
        <div className={css.detailMain}>
          <GoalBanners approvals={approvals} goalId={goal.id} />
          {readOnly && <div className={css.roBanner} role="status">{t('readonly.banner')}</div>}

          <kit.InlineText
            as="h2"
            className={css.detailTitle}
            key={goal.id}
            value={goal.title}
            readOnly={readOnly}
            ariaLabel={t('goalTitle')}
            placeholder={t('goalTitle')}
            onCommit={(value) => {
              const trimmed = value.trim().slice(0, 120)
              if (trimmed !== '' && trimmed !== goal.title) ops.updateGoal({ title: trimmed })
            }}
          />

          {editingDesc && !readOnly ? (
            <div className={css.descEditorWrap}>
              <QuietArea
                autoFocus
                rows={4}
                maxRows={12}
                maxLength={2000}
                value={descDraft}
                onChange={setDescDraft}
                placeholder={t('goalDesc.placeholder')}
                label={t('goalDesc')}
              />
              <div className={css.krAddBtns}>
                <Button size="xs" variant="primary" onClick={() => {
                  setEditingDesc(false)
                  const trimmed = descDraft.trim()
                  if (trimmed !== (goal.desc ?? '')) ops.updateGoal({ desc: trimmed })
                }}>{t('save')}</Button>
                <Button size="xs" variant="ghost" onClick={() => {
                  setEditingDesc(false)
                  setDescDraft(goal.desc ?? '')
                }}>{t('cancel')}</Button>
                <span className={css.grow} />
                <span className={`${css.metaMuted} ${css.tnum}`}>{descDraft.length}/2000</span>
              </div>
            </div>
          ) : (
            <GoalMarkdownDescription
              key={`desc-${goal.id}`}
              text={goal.desc ?? ''}
              readOnly={readOnly}
              ariaLabel={t('goalDesc')}
              placeholder={t('goalDesc.placeholder')}
              showMoreLabel={t('desc.showMore')}
              showLessLabel={t('desc.showLess')}
              onEdit={() => {
                setDescDraft(goal.desc ?? '')
                setEditingDesc(true)
              }}
            />
          )}

          <div className={css.detailChartHead}>
            <GoalFigure t={t} progress={goal.progress} weekPoints={trend.weekPoints} size="lg" />
            <PaceStatus dot={pace.dot} text={pace.fullText} />
            <span className={`${css.detailNextStep} ${css.trunc}`}>{nextStep}</span>
            <span className={css.grow} />
            {trend.forecastPct !== undefined && trend.forecastAt !== undefined && (
              <span className={`${css.forecastNote} ${css.tnum}`}>
                {t('pace.forecast', { pct: trend.forecastPct, date: goalDate(t, trend.forecastAt) })}
              </span>
            )}
          </div>

          <div className={css.detailChartWrap}>
            <TrendChart
              points={trend.points} plan={trend.plan} planLabel={t('chart.plan')} forecast={trend.forecast}
              scale={GOAL_SCALE} ticks={trend.ticks} height={200}
              label={t('chart.aria', { title: goal.title, pct: Math.round(goal.progress * 100) })}
            />
          </div>

          <section className={css.detailSection}>
            <div className={css.sectionHead}>
              <h3 className={css.sectionTitle}>
                {t('results')}
                <span className={`${css.sectionCount} ${css.tnum}`}>{goal.krs.length}</span>
              </h3>
              {!readOnly && (
                <Button size="xs" variant="ghost" icon={<IconPlusOutlineRegular size={14} />} onClick={() => { setAddingKr(true) }}>
                  {t('result.addShort')}
                </Button>
              )}
            </div>

            {addingKr && (
              <form className={css.krAdd} onSubmit={(event) => { event.preventDefault(); submitKr() }}>
                <QuietField autoFocus value={krName} maxLength={80} invalid={krErr !== null}
                  label={t('result.name')} placeholder={t('result.namePlaceholder')}
                  onChange={(value) => { setKrName(value); setKrErr(null) }} />
                <div className={css.krAddNums}>
                  <QuietField size="sm" width={84} value={krStart} label={t('result.start')} placeholder={t('result.start')}
                    onChange={(value) => { setKrStart(value); setKrErr(null) }} />
                  <span className={css.metaMuted}>→</span>
                  <QuietField size="sm" width={84} value={krTarget} label={t('result.targetValue')} placeholder={t('result.target')}
                    onChange={(value) => { setKrTarget(value); setKrErr(null) }} />
                  <QuietField size="sm" width={72} value={krUnit} maxLength={6} label={t('result.unit')} placeholder={t('result.unitPlaceholder')}
                    onChange={setKrUnit} />
                </div>
                {krErr !== null && <ErrorBar onDismiss={() => { setKrErr(null) }}>{krErr}</ErrorBar>}
                <div className={css.krAddBtns}>
                  <Button size="xs" variant="primary" type="submit">{t('result.add')}</Button>
                  <Button size="xs" variant="ghost" type="button" onClick={() => { setAddingKr(false); setKrErr(null) }}>{t('cancel')}</Button>
                </div>
              </form>
            )}

            {goal.krs.length === 0 && !addingKr ? (
              <p className={css.emptyInline}>{t('results.empty')}</p>
            ) : (
              <div>
                {goal.krs.map((kr, index) => (
                  <GoalKrRow
                    key={kr.id} t={t} kr={kr} index={index} count={goal.krs.length}
                    expectedShare={goal.state === 'active' && now >= goal.startsAt ? pace.expectedShare : undefined}
                    now={now} readOnly={readOnly} personOf={personOf} nameOf={nameOf} ops={ops}
                  />
                ))}
              </div>
            )}
          </section>

          {goal.state !== 'achieved' && !readOnly && (
            <GoalCheckInComposer
              t={t} goalId={goal.id} defaultHealth={goal.confidence ?? 'on'}
              people={people} projects={projects} composerRef={composerRef} onPost={ops.postCheckIn}
            />
          )}

          <GoalWhatHappened
            t={t} goal={goal} now={now} readOnly={readOnly} activity={activity}
            personOf={personOf} nameOf={nameOf} ops={ops}
          />
        </div>

        <GoalSideRail
          t={t} goal={goal} now={now} readOnly={readOnly} people={people} personOf={personOf} nameOf={nameOf}
          projects={projects} tasks={tasks} agentCard={agentCard} onOpenProject={onOpenProject} ops={ops}
        />
      </div>
    </article>
  )
}
