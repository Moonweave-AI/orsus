/** Sidebar entry for the Space setup checklist and on-demand guided tour. */
import { useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import {
  BrandMark, IconBookOpenOutlineRegular, IconCheckOutlineRegular, IconChevronDownOutlineRegular, IconCloseOutlineRegular,
  IconEnhanceOutlineRegular, IconNewChatOutlineRegular, IconWarningTriangleOutlineRegular, kit, Button,
  Toast } from '@moonweaveai/orsus-client-ui-primitives'
import type { SnapshotSelectorHook } from '@moonweaveai/orsus-client-ui-slots'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import type { HomeStep } from './entity.ts'
import { stepsLeft, type HomeTranslate } from './model.ts'
import type { HomeKey } from './locales.ts'
import type { HomeOutcome, HomeView } from './outcome.ts'
import type { TourSpaceStatus, TourState } from './tour.ts'
import css from './OnboardingPill.module.css'

/** Props of {@link OnboardingPill}. */
export interface OnboardingPillProps {
  readonly t: HomeTranslate
  readonly useView: SnapshotSelectorHook<HomeView>
  readonly useTour: SnapshotSelectorHook<TourState>
  readonly useStatus: SnapshotSelectorHook<TourSpaceStatus>
  readonly run: (action: string, input: JsonValue) => Promise<HomeOutcome>
  /** Open the place where a step is done; a step without a destination is not clickable. */
  readonly open: Readonly<Partial<Record<HomeStep['id'], () => void>>>
  /** Whether the sidebar renders wide content. */
  readonly wide: boolean
  /** Element that holds the expanded checklist; the checklist renders in place without one. */
  readonly checklistHost?: HTMLElement | null | undefined
  /** Refresh readiness when opening the checklist. */
  readonly onOpenChecklist?: (() => void) | undefined
  /** Open the guided tour from the checklist or after checklist dismissal. */
  readonly onOpenTour?: (() => void) | undefined
}

/** A passing confirmation with the action that takes it back, or the reason a change was refused, which has none. */
interface PillNotice {
  readonly text: string
  readonly undo?: () => void
}

/**
 * The Getting started entry with its confirmations, which outlive the entry it hides.
 * @param props - copy, live onboarding status, actions, and step destinations.
 * @returns the entry or checklist and the latest confirmation.
 */
export function OnboardingPill(props: OnboardingPillProps): ReactNode {
  const [notice, setNotice] = useState<PillNotice>()
  return (
    <>
      <OnboardingEntry {...props} notify={setNotice} />
      {notice !== undefined && (
        <Toast key={notice.text} text={notice.text} onDone={() => { setNotice(undefined) }}
          {...notice.undo === undefined
            ? { icon: <IconWarningTriangleOutlineRegular />, holdMs: 8000 }
            : { actions: [{ prefix: ' ', label: props.t('onboarding.undo'), onClick: () => { setNotice(undefined); notice.undo?.() } }] }} />
      )}
    </>
  )
}

/**
 * Render a compact entry until the member asks to see the checklist, which opens above the account row.
 * @param props - copy, live onboarding status, actions, and step destinations.
 * @returns the entry or checklist, with neither visible while the tour is open.
 */
function OnboardingEntry({
  t, useView, useTour, useStatus, run, open, wide, checklistHost, onOpenChecklist, onOpenTour, notify,
}: OnboardingPillProps & { readonly notify: (notice: PillNotice | undefined) => void }): ReactNode {
  const view = useView(current => current)
  const tourOpen = useTour(tour => tour.open)
  const { modelsConfigured, modelCount } = useStatus(status => status)
  const [minimized, setMinimized] = useState(true)
  if (tourOpen || !wide) return null
  if (view.status !== 'ready') {
    // The entry holds its place beside the account button until the steps are known.
    return onOpenTour === undefined ? null
      : <kit.IconButton icon={IconBookOpenOutlineRegular} label={t('onboarding.title')} side="top" onClick={onOpenTour} />
  }
  if (view.home.onboarding.dismissed) {
    return onOpenTour === undefined ? null : (
      <kit.IconButton icon={IconEnhanceOutlineRegular} label={t('tour.reopenButton')} side="top" onClick={onOpenTour} />
    )
  }
  const homeSteps = view.home.onboarding.steps
  const modelDone = modelsConfigured || homeSteps.some(step => step.id === 'model' && step.done)
  const steps: HomeStep[] = homeSteps.filter(step => step.id !== 'model')
  if (modelDone || (modelCount === 0 && (open.model !== undefined || homeSteps.some(step => step.id === 'model')))) {
    steps.unshift({ id: 'model', done: modelDone })
  }
  const left = stepsLeft(steps)
  if (minimized) {
    if (left === 0 && onOpenTour === undefined) return null
    return <kit.IconButton icon={IconBookOpenOutlineRegular} label={t('onboarding.title')} side="top" aria-expanded={false}
      onClick={() => { onOpenChecklist?.(); setMinimized(false) }} />
  }
  const dismissChecklist = (doneKey: 'onboarding.skipped' | 'onboarding.dismissed'): void => {
    notify(undefined)
    const refused = (key: HomeKey) => { notify({ text: t(key) }) }
    void run('dismissOnboarding', { dismissed: true }).then((outcome) => {
      if (!outcome.ok) { refused(outcome.key); return }
      notify({
        text: t(doneKey),
        undo: () => {
          void run('dismissOnboarding', { dismissed: false }).then((restored) => {
            if (!restored.ok) refused(restored.key)
          }).catch(() => { refused('reason.unavailable') })
        },
      })
    }).catch(() => { refused('reason.unavailable') })
  }
  const checklist = (
    <section className={css.onboard} aria-label={t('onboarding.title')}>
      <div className={css.head}>
        <BrandMark size={20} label="" />
        <span className={`${css.title} ${css.grow}`}>{t('onboarding.title')}</span>
        {left > 0 && (
          <kit.IconButton icon={IconNewChatOutlineRegular} label={t('onboarding.skip')} size="xs"
            onClick={() => { dismissChecklist('onboarding.skipped') }} />
        )}
        <kit.IconButton icon={IconChevronDownOutlineRegular} label={t('onboarding.minimize')} size="xs" onClick={() => { setMinimized(true) }} />
        <kit.IconButton icon={IconCloseOutlineRegular} label={t('onboarding.dismiss')} size="xs"
          onClick={() => { dismissChecklist('onboarding.dismissed') }} />
      </div>
      {steps.length > 0 && <div className={css.bar}><i style={{ width: `${((steps.length - left) / steps.length) * 100}%` }} /></div>}
      <ul className={css.steps}>
        {steps.map(step => (
          <li key={step.id}>
            <button type="button" className={css.step} disabled={step.done || open[step.id] === undefined} onClick={open[step.id]}>
              <span className={css.check} data-on={step.done} aria-hidden="true">{step.done && <IconCheckOutlineRegular size={12} />}</span>
              <span data-done={step.done}>{t(`step.${step.id}`)}</span>
            </button>
          </li>
        ))}
      </ul>
      {left === 0 && <p className={css.doneText}>{t('onboarding.done')}</p>}
      {onOpenTour !== undefined && (
        <div className={css.tourAction}>
          <Button variant="ghost" size="xs" icon={<IconEnhanceOutlineRegular size={14} />} onClick={onOpenTour}>
            {t('tour.startButton')}
          </Button>
        </div>
      )}
    </section>
  )
  return checklistHost === undefined || checklistHost === null ? checklist : createPortal(checklist, checklistHost)
}
