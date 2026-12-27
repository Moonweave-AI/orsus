/** Bottom split of the Goals Overview: Moved this week (real value changes) and Check in (in-place stepper + note). */
import { useEffect, useState, type ReactNode } from 'react'
import { Button, EntityRichText, IconPlusOutlineRegular, QuietField, kit } from '@moonweaveai/orsus-client-ui-primitives'
import type { GoalKeyResultEntity } from './entity.ts'
import { IconMinus } from './icons.tsx'
import {
  clampKrMagnitude, fmtNumber, formatCardKrMetric, krStepOf, movementDayText,
  normalizeKeyResultDisplay, type DueKeyResultItem, type GoalMovement, type GoalsTranslate,
} from './model.ts'
import type { GoalPersonOption } from './NewGoalDialog.tsx'
import css from './Goals.module.css'

/** Props of {@link OverviewBottom}. */
export interface OverviewBottomProps {
  readonly t: GoalsTranslate
  readonly now: number
  readonly readOnly: boolean
  readonly allMovements: readonly GoalMovement[]
  readonly dueItems: readonly DueKeyResultItem[]
  readonly personOf: (id: string | null | undefined) => GoalPersonOption | undefined
  readonly nameOf: (id: string | null | undefined) => string
  readonly onOpenGoal: (goalId: string) => void
  readonly onQuickCheckIn: (goalId: string, kr: GoalKeyResultEntity, current: number, note?: string) => void
}

function QuickCheckInCard({
  t, goalTitle, kr, readOnly, onSave,
}: {
  readonly t: GoalsTranslate
  readonly goalTitle: string
  readonly kr: GoalKeyResultEntity
  readonly readOnly: boolean
  readonly onSave: (current: number, note?: string) => void
}): ReactNode {
  const display = normalizeKeyResultDisplay(kr)
  const scaleFactor = display.isPercentScale && kr.target === 1 ? 0.01 : 1
  const step = krStepOf(kr)
  const [val, setVal] = useState(display.current)
  const [note, setNote] = useState('')

  useEffect(() => {
    setVal(display.current)
    setNote('')
  }, [kr.id, display.current])

  const nudge = (dir: -1 | 1): void => {
    setVal(clampKrMagnitude(Math.round((val + dir * step) * 10) / 10))
  }

  const changed = val !== display.current || note.trim() !== ''
  const submit = (): void => {
    if (!changed || readOnly) return
    const raw = scaleFactor === 1 ? val : Math.round(val * scaleFactor * 10_000) / 10_000
    const cleanNote = note.trim()
    onSave(raw, cleanNote === '' ? undefined : cleanNote)
    setNote('')
  }

  return (
    <div className={css.quickCard}>
      <span className={`${css.metaMuted} ${css.trunc}`}>{goalTitle}</span>
      <div className={css.quickTopRow}>
        <span className={`${css.quickKrName} ${css.trunc}`}>{kr.name}</span>
        <span className={css.stepper}>
          <kit.IconButton icon={IconMinus} size="xs" label={t('quickCheckIn.decrease', { name: kr.name })}
            disabled={readOnly} onClick={() => { nudge(-1) }} />
          <span className={`${css.stepperVal} ${css.tnum}`}>{formatCardKrMetric(t, kr, val)}</span>
          <kit.IconButton icon={IconPlusOutlineRegular} size="xs" label={t('quickCheckIn.increase', { name: kr.name })}
            disabled={readOnly} onClick={() => { nudge(1) }} />
        </span>
      </div>
      {readOnly ? (
        <p className={css.metaMuted}>{t('quickCheckIn.readonly')}</p>
      ) : (
        <form className={css.quickNoteRow} onSubmit={(event) => { event.preventDefault(); submit() }}>
          <div className={css.grow}>
            <QuietField size="sm" value={note} maxLength={300} label={t('quickCheckIn.noteLabel', { name: kr.name })}
              placeholder={t('quickCheckIn.placeholder')} onChange={setNote} />
          </div>
          <Button variant="primary" size="sm" type="submit" disabled={!changed}>{t('save')}</Button>
        </form>
      )}
    </div>
  )
}

/**
 * Render the Overview bottom split: Moved this week and Quick Check in.
 * @param props - recorded movements, due manual key results, permissions, and callbacks.
 * @returns bottom two-column section.
 */
export function OverviewBottom({
  t, now, readOnly, allMovements, dueItems, personOf, nameOf, onOpenGoal, onQuickCheckIn,
}: OverviewBottomProps): ReactNode {
  const [allChanges, setAllChanges] = useState(false)
  const visibleMovements = allChanges
    ? allMovements.slice(0, 20)
    : allMovements.filter(item => item.withinWeek).slice(0, 6)
  const overdueCount = dueItems.filter(item => item.overdue).length
  const topDue = dueItems[0]

  return (
    <div className={css.bottomSplit}>
      <section className={css.movedSection}>
        <div className={css.sectionHead}>
          <h2 className={css.sectionTitle}>{t(allChanges ? 'moved.allTitle' : 'moved.title')}</h2>
          {allMovements.length > 0 && (
            <Button variant="ghost" size="sm" onClick={() => { setAllChanges(v => !v) }}>
              {t(allChanges ? 'moved.thisWeek' : 'moved.allChanges')}
            </Button>
          )}
        </div>
        {visibleMovements.length === 0 ? (
          <p className={css.emptyInline}>{t('moved.empty')}</p>
        ) : (
          <div className={css.movedList}>
            {visibleMovements.map((item) => {
              const rawActor = item.by === undefined ? undefined : personOf(item.by)
              const isAgent = item.agentAuthored === true || rawActor?.kind === 'agent'
              const actor = item.agentAuthored === true && rawActor?.kind !== 'agent' ? undefined : rawActor
              const actorName = item.agentAuthored === true && rawActor?.kind !== 'agent'
                ? t('agent')
                : item.by === undefined ? t('result.auto') : (rawActor?.name ?? nameOf(item.by))
              const forId = item.forMember
              const forName = isAgent && forId !== undefined && forId !== ''
                ? (personOf(forId)?.name ?? nameOf(forId))
                : undefined
              const summary = item.note ?? t('moved.krSummary', { name: item.krName, value: `${fmtNumber(item.to)}${item.unit}` })
              return (
                <button key={item.key} type="button" className={css.movedRow} onClick={() => { onOpenGoal(item.goalId) }}>
                  <kit.PersonAvatar
                    id={item.agentAuthored === true && rawActor?.kind !== 'agent' ? undefined : item.by}
                    kind={isAgent ? 'agent' : (actor?.kind ?? 'human')}
                    name={actorName}
                    avatar={actor?.avatar}
                    size={24}
                  />
                  <span className={css.movedGoal}>
                    {item.goalTitle}
                    {forName !== undefined && <span className={css.metaMuted}> · {t('forMember', { name: forName })}</span>}
                  </span>
                  <span className={`${css.movedSummary} ${css.trunc}`}><EntityRichText text={summary} interactive={false} /></span>
                  <span className={`${css.movedDelta} ${css.tnum}`} data-good={item.improved || undefined}>{item.deltaText}</span>
                  <span className={`${css.movedDate} ${css.tnum}`}>{movementDayText(t, item.at, now)}</span>
                </button>
              )
            })}
          </div>
        )}
      </section>

      <section className={css.quickSection}>
        <div className={css.sectionHead}>
          <h2 className={css.sectionTitle}>
            {t('quickCheckIn.title')}
            <span className={`${css.sectionCount} ${css.tnum}`}>
              {overdueCount > 0 ? t('quickCheckIn.dueCount', { count: overdueCount }) : t('quickCheckIn.upToDate')}
            </span>
          </h2>
        </div>
        {topDue === undefined ? (
          <p className={css.emptyInline}>{t('quickCheckIn.empty')}</p>
        ) : (
          <QuickCheckInCard
            t={t}
            goalTitle={topDue.goalTitle}
            kr={topDue.kr}
            readOnly={readOnly}
            onSave={(current, note) => { onQuickCheckIn(topDue.goalId, topDue.kr, current, note) }}
          />
        )}
      </section>
    </div>
  )
}
