/**
 * The goal card above the composer. Its phase and round budget come from the
 * Session projection, and its continuation state comes from the activation hook.
 * Goal creation belongs to `/goal`.
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import type { GoalActivation, GoalRef, GoalSnapshot } from '@moonweaveai/orsus-goal/client'
import {
  Button, IconCheckOutlineRegular, IconCloseOutlineRegular, IconEditOutlineRegular, IconEllipsisOutlineRegular,
  IconGoalOutlineRegular, IconPauseOutlineRegular, IconPlayOutlineRegular, IconTrashOutlineRegular, InlineEditor, Menu, Modal, Tooltip,
  ProgressTrack,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { InjectFace, PropsLocale, TranslateNS } from '@moonweaveai/orsus-client-ui-slots'
import type { GoalActionResult, GoalBarActions, GoalBarInjected } from './slots.ts'
import type { GoalKey } from './locales.ts'
import css from './GoalBar.module.css'

export interface GoalBarProps extends GoalBarActions {
  /** Current goal snapshot; undefined = capability absent or loading, null = no goal set. */
  goal: GoalSnapshot | null | undefined
  /** Process-local continuation activation; absent while the live read is pending. */
  activation?: GoalActivation
  /** Error message when reading live activation from the Host fails. */
  activationError?: string
  /** Admitted goal rounds from the durable Session projection. */
  roundsStarted?: number
}

/** Strip label keys per visible phase. */
const PHASE_LABELS = {
  active: 'phase.active',
  paused: 'phase.paused',
  blocked: 'phase.blocked',
  complete: 'phase.complete',
} as const satisfies Record<string, GoalKey>

/** Strip label for an active goal using its process-local activation. */
function activeLabel(activation: GoalActivation | undefined, t: TranslateNS<'goal'>): string {
  if (activation === 'armed') return t(PHASE_LABELS.active)
  if (activation === 'disarmed') return t('phase.active.disarmed')
  return t('phase.active.unknown')
}

/** Render the current editable Session objective and its round budget.
 * @param props - projected goal, live activation, and exact mutation callbacks.
 * @returns the goal dock card while a goal is current.
 */
export function GoalBar({
  goal, activation, activationError, roundsStarted, onEdit, onPause, onResume, onComplete, onClear, t,
}: GoalBarProps & PropsLocale<'goal'>) {
  const [editing, setEditing] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [clearTarget, setClearTarget] = useState<GoalRef>()
  const [draft, setDraft] = useState('')
  const [pending, setPending] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const [clearedGoalId, setClearedGoalId] = useState<GoalSnapshot['id'] | null>(null)
  const pendingRef = useRef(false)
  const menuAnchor = useRef<HTMLButtonElement>(null)

  // An edit or confirmation belongs to the goal that opened it.
  const goalId = goal?.id
  useEffect(() => {
    setEditing(false)
    setMenuOpen(false)
    setClearTarget(undefined)
    setActionError(null)
    setClearedGoalId(null)
  }, [goalId])

  // React state disables the controls on the next render; the ref closes the
  // same-render window so rapid clicks cannot submit the same CAS twice.
  const runAction = useCallback(async (action: () => Promise<GoalActionResult>): Promise<GoalActionResult | undefined> => {
    if (pendingRef.current) return undefined
    pendingRef.current = true
    setPending(true)
    setActionError(null)
    try {
      const result = await action()
      if (!result.ok) setActionError(`${result.error.message} (${result.error.code})`)
      return result
    } catch {
      setActionError(t('action.error'))
      return undefined
    } finally {
      pendingRef.current = false
      setPending(false)
    }
  }, [t])

  const handleEdit = useCallback(async () => {
    const trimmed = draft.trim()
    if (trimmed === '') return
    const result = await runAction(() => onEdit(trimmed))
    if (result?.ok) setEditing(false)
  }, [draft, onEdit, runAction])

  const handleClear = useCallback(async (target: GoalRef) => {
    setClearTarget(undefined)
    const result = await runAction(() => onClear(target))
    if (result?.ok) setClearedGoalId(target.id)
  }, [onClear, runAction])

  if (goal === undefined || goal === null || goal.id === clearedGoalId) return null
  const complete = goal.phase === 'complete'
  const visibleError = actionError ?? (activationError === undefined ? null : t('activation.error', { message: activationError }))

  if (editing && !complete) {
    return (
      <div className={css.dock} data-goal-bar>
        <div className={`${css.bar} ${css.editBar}`}>
          <InlineEditor
            value={draft}
            label={t('objective.aria')}
            onChange={setDraft}
            onSave={() => { void handleEdit() }}
            onCancel={() => { setEditing(false) }}
          />
          {visibleError !== null && <span className={css.error} role="alert">{visibleError}</span>}
          <div className={css.actions}>
            <Tooltip portal label={t('action.save')} side="bottom" delayMs={500}>
              <Button variant="ghost" size="sm"
                className={css.iconBtn}
                onClick={() => { void handleEdit() }}
                disabled={pending || draft.trim() === ''}
                aria-label={t('action.save')}
              >
                <IconCheckOutlineRegular size={14} />
              </Button>
            </Tooltip>
            <Tooltip portal label={t('action.cancel')} side="bottom" delayMs={500}>
              <Button variant="ghost" size="sm"
                className={css.iconBtn}
                onClick={() => { setEditing(false) }}
                disabled={pending}
                aria-label={t('action.cancel')}
              >
                <IconCloseOutlineRegular size={14} />
              </Button>
            </Tooltip>
          </div>
        </div>
      </div>
    )
  }

  const title = goal.phase === 'blocked' ? goal.blockedReason?.message : undefined
  const label = goal.phase === 'active' ? activeLabel(activation, t) : t(PHASE_LABELS[goal.phase])
  const showResume = goal.phase === 'paused'
    || (goal.phase === 'active' && activation === 'disarmed')
  const showPause = goal.phase === 'active' && activation === 'armed'
  const confirming = clearTarget?.id === goal.id && clearTarget.revision === goal.revision ? clearTarget : undefined
  const dismissClear = () => { setClearTarget(undefined) }
  return (
    <div className={css.dock} data-goal-bar>
      <div className={css.bar} data-state={goal.phase} data-activation={activation} title={title}>
        <span className={css.goalGlyph}><IconGoalOutlineRegular size={16} /></span>
        <div className={css.main}>
          <span className={css.objective} title={goal.objective}>{goal.objective}</span>
          <div className={css.rounds}>
            <span className={css.label} aria-live="polite">{label}</span>
            {roundsStarted === undefined ? null : <>
              <span>{t('rounds.count', { started: roundsStarted, total: goal.maxGoalRounds })}</span>
              <ProgressTrack className={css.track} value={roundsStarted / goal.maxGoalRounds} label={t('rounds.progress')}
                valueText={t('rounds.count', { started: roundsStarted, total: goal.maxGoalRounds })} />
            </>}
          </div>
        </div>
        {visibleError !== null && <span className={css.error} role="alert">{visibleError}</span>}
        <div className={css.actions}>
          {(showPause || showResume) && (
            <Tooltip portal label={t('action.pause')} side="bottom" delayMs={500} disabled={showResume}>
              <Button size="sm" variant={showResume ? 'secondary' : 'ghost'} className={showResume ? css.continueBtn : css.iconBtn}
                disabled={pending} aria-label={t(showResume ? 'action.resume' : 'action.pause')}
                icon={showResume ? <IconPlayOutlineRegular size={14} /> : <IconPauseOutlineRegular size={14} />}
                onClick={() => { void runAction(showResume ? onResume : onPause) }}>
                {showResume ? t('action.continue') : null}
              </Button>
            </Tooltip>
          )}
          <Menu open={menuOpen} onClose={() => { setMenuOpen(false) }} portal autoFocus align="end" side="top"
            items={[
              ...(complete ? [] : [{ id: 'edit', label: t('action.edit'), icon: <IconEditOutlineRegular size={14} /> }]),
              ...(complete || onComplete === undefined ? [] : [{ id: 'complete', label: t('action.complete'), icon: <IconCheckOutlineRegular size={14} /> }]),
              { id: 'clear', label: t('action.clear'), icon: <IconTrashOutlineRegular size={14} />, danger: true },
            ]}
            onSelect={(id) => {
              setMenuOpen(false)
              if (id === 'edit') { setDraft(goal.objective); setEditing(true) }
              else if (id === 'complete' && onComplete !== undefined) void runAction(onComplete)
              else if (id === 'clear') {
                menuAnchor.current?.focus({ preventScroll: true })
                setClearTarget({ id: goal.id, revision: goal.revision })
              }
            }}
            anchor={<Tooltip portal label={t('action.more')} side="bottom" delayMs={500}>
              <Button variant="ghost" size="sm" ref={menuAnchor} className={css.iconBtn} disabled={pending} aria-label={t('action.more')}
                aria-haspopup="menu" aria-expanded={menuOpen} onClick={() => { setMenuOpen(value => !value) }}>
                <IconEllipsisOutlineRegular size={14} />
              </Button>
            </Tooltip>}
          />
        </div>
      </div>
      <Modal open={confirming !== undefined} title={t('action.clear')} description={t('confirm.clear.description')}
        closeLabel={t('close')} onClose={dismissClear}
        footer={<>
          <Button variant="ghost" data-modal-autofocus onClick={dismissClear}>{t('confirm.cancel')}</Button>
          <Button variant="danger-solid" disabled={pending || confirming === undefined}
            onClick={() => { if (confirming !== undefined) void handleClear(confirming) }}>
            {t('confirm.clear.action')}
          </Button>
        </>}
      >
        <p className={css.removeObjective}>{goal.objective}</p>
      </Modal>
    </div>
  )
}

/** Full props of the dock entry: InputZone owner share + injected verbs/activation hook + the locale seat. */
export type GoalDockProps =
  import('@moonweaveai/orsus-client-ui-slots').PropsRuntime<'conversation.input.dock'>
  & InjectFace<GoalBarInjected>
  & PropsLocale<'goal'>

/** Overlay process-local activation on the durable goal projection.
 * @param props - Session projection, mutation callbacks, and translated labels.
 * @returns the current Session's goal dock.
 */
export function GoalDock({
  useProjection, useGoalActivation, onEdit, onPause, onResume, onComplete, onClear, t,
}: GoalDockProps) {
  const projection = useProjection('goal')
  const goal = projection === undefined || projection === null ? projection : projection.goal
  const goalId = goal?.id
  const revision = goal?.revision
  const matched = useGoalActivation(next => (
    next.id === goalId && next.revision === revision ? next : undefined
  ))
  const activation = matched?.activation
  const activationError = matched?.error

  return (
    <GoalBar
      goal={goal}
      {...activation === undefined ? {} : { activation }}
      {...activationError === undefined ? {} : { activationError }}
      {...projection == null ? {} : { roundsStarted: projection.roundsStarted }}
      {...onComplete === undefined ? {} : { onComplete }}
      onEdit={onEdit}
      onPause={onPause}
      onResume={onResume}
      onClear={onClear}
      t={t}
    />
  )
}
