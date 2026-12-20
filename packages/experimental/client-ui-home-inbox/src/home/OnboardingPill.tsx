/** Getting started: the sidebar pill that lists the setup steps still open, from the Host's reading of the Space. */
import { useState, type ReactNode } from 'react'
import {
  BrandMark, IconCheckOutlineRegular, IconChevronDownOutlineRegular, IconCloseOutlineRegular,
  IconEnhanceOutlineRegular, IconNewChatOutlineRegular, kit, Button,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { SnapshotSelectorHook } from '@moonweaveai/orsus-client-ui-slots'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import type { HomeStep } from './entity.ts'
import { stepsLeft, type HomeTranslate } from './model.ts'
import type { HomeOutcome, HomeView } from './outcome.ts'
import css from './OnboardingPill.module.css'

/** Props of {@link OnboardingPill}. */
export interface OnboardingPillProps {
  readonly t: HomeTranslate
  readonly useView: SnapshotSelectorHook<HomeView>
  readonly run: (action: string, input: JsonValue) => Promise<HomeOutcome>
  /** Open the place where a step is done; a step without a destination is not clickable. */
  readonly open: Readonly<Partial<Record<HomeStep['id'], () => void>>>
  /** Whether the sidebar renders wide content. */
  readonly wide: boolean
  /** Optional callback to open or re-open the interactive 5-step guided tour. */
  readonly onOpenTour?: (() => void) | undefined
}

/**
 * Render the pill, minimized by default, and the expanded checklist.
 * @param props - copy, the view source, the action runner, and the step destinations.
 * @returns the pill, or nothing while setup is complete, dismissed, or unread.
 */
export function OnboardingPill({ t, useView, run, open, wide, onOpenTour }: OnboardingPillProps): ReactNode {
  const view = useView(current => current)
  const [minimized, setMinimized] = useState(true)
  const [skipped, setSkipped] = useState<readonly HomeStep['id'][]>([])
  if (view.status !== 'ready' || view.home.onboarding.dismissed || !wide) return null
  const steps = view.home.onboarding.steps.map(step => (
    step.done || skipped.includes(step.id) ? { ...step, done: true } : step
  ))
  const left = stepsLeft(steps)
  if (left === 0 && minimized) return null
  return (
    <section className={css.onboard} data-min={minimized || undefined} aria-label={t('onboarding.title')}>
      {minimized
        ? (
          <button type="button" className={css.min} onClick={() => { setMinimized(false); onOpenTour?.() }}>
            <BrandMark size={16} label="" />
            <span className={css.grow}>{left === 1 ? t('onboarding.leftOne') : t('onboarding.left', { count: left })}</span>
          </button>
        )
        : (
          <div>
            <div className={css.head}>
              <BrandMark size={20} label="" />
              <span className={`${css.title} ${css.grow}`}>{t('onboarding.title')}</span>
              {left > 0 && (
                <kit.IconButton icon={IconNewChatOutlineRegular} label={t('onboarding.skip')} size="xs"
                  onClick={() => { setSkipped(steps.filter(step => !step.done).map(step => step.id)) }} />
              )}
              <kit.IconButton icon={IconChevronDownOutlineRegular} label={t('onboarding.minimize')} size="xs" onClick={() => { setMinimized(true) }} />
              <kit.IconButton icon={IconCloseOutlineRegular} label={t('onboarding.dismiss')} size="xs" onClick={() => { void run('dismissOnboarding', { dismissed: true }) }} />
            </div>
            <div className={css.bar}><i style={{ width: `${((steps.length - left) / steps.length) * 100}%` }} /></div>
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
                <Button variant="secondary" size="xs" icon={<IconEnhanceOutlineRegular size={14} />} onClick={onOpenTour}>
                  {t('tour.startButton')}
                </Button>
              </div>
            )}
          </div>
        )}
    </section>
  )
}
