/**
 * First-run onboarding checklist embedded on Home until the member completes or dismisses it.
 * @module @moonweaveai/dsh-experimental-client-ui-home-inbox/home/FirstRunChecklist
 */

import type { ReactElement } from 'react'
import { Button, IconCheckOutlineRegular } from '@moonweaveai/dsh-client-ui-primitives'
import type { HomeKey } from './locales.ts'
import type { HomeSetupProgress } from './types.ts'
import css from './Home.module.css'

/** One checkable item in the first-run checklist. */
export interface FirstRunStep {
  /** Stable step identifier. */
  readonly id: keyof HomeSetupProgress
  /** Whether the step is completed based on live workspace state. */
  readonly done: boolean
  /** Invoked when the member selects an incomplete step. */
  readonly onSelect?: (() => void) | undefined
}

/** Props for {@link FirstRunChecklist}. */
export interface FirstRunChecklistProps {
  /** Ordered list of onboarding steps. */
  readonly steps: readonly FirstRunStep[]
  /** Current Space title when the Host exposes it. */
  readonly space?: string | undefined
  /** Localized copy resolver. */
  readonly t: (key: HomeKey, params?: Record<string, string | number>) => string
  /** Optional callback to hide the checklist. */
  readonly onDismiss?: (() => void) | undefined
  /** Whether a dismissal write is still pending. */
  readonly saving?: boolean
  /** Render the standalone setup page's bare checklist and heading. */
  readonly standalone?: boolean
}

const STEP_KEYS: Readonly<Record<FirstRunStep['id'], HomeKey>> = {
  invite: 'firstRun.step.invite',
  project: 'firstRun.step.project',
  task: 'firstRun.step.task',
  agent: 'firstRun.step.agent',
  folder: 'firstRun.step.folder',
}

/**
 * Renders the member's first-run setup checklist with real completion progress.
 * @param props - steps, translator, and optional dismiss handler.
 * @returns checklist section element, or null when all steps are done.
 */
export function FirstRunChecklist({
  steps, space, t, onDismiss, saving = false, standalone = false,
}: FirstRunChecklistProps): ReactElement | null {
  const doneCount = steps.filter(step => step.done).length
  if (steps.length === 0 || doneCount === steps.length) return null

  const title = space && !standalone ? t('firstRun.setupSpace', { space }) : t('firstRun.title')
  const progress = t('firstRun.progress', { done: doneCount, total: steps.length })
  return (
    <section className={css.checklist} data-standalone={standalone || undefined} aria-label={title} data-testid="first-run-checklist">
      <div className={css.checklistHeader}>
        <progress className={css.checklistProgress} aria-label={progress} value={doneCount} max={steps.length} />
        <svg className={css.checklistRing} viewBox="0 0 32 32" width="32" height="32" aria-hidden="true">
          <circle cx="16" cy="16" r="14.5" />
          {doneCount > 0 && <circle className={css.checklistArc} cx="16" cy="16" r="14.5" pathLength="100"
            strokeDasharray={`${doneCount / steps.length * 100} 100`} transform="rotate(-90 16 16)" />}
        </svg>
        <div><h2>{title}</h2><p>{progress}</p></div>
        {onDismiss !== undefined && (
          <Button size="sm" variant="ghost" disabled={saving} onClick={onDismiss}>{t('firstRun.dismiss')}</Button>
        )}
      </div>
      <ul>
        {steps.map(step => (
          <li key={step.id} data-done={step.done ? 'true' : 'false'}>
            <span className={css.checklistState} aria-hidden="true">{step.done && <IconCheckOutlineRegular size={12} />}</span>
            <div><strong>{t(STEP_KEYS[step.id])}</strong><p>{t(`firstRun.description.${step.id}`)}</p></div>
            {step.done && <span className={css.checklistBadge}>{t('firstRun.done')}</span>}
            {!step.done && step.onSelect !== undefined && <Button size="sm" variant="ghost" aria-label={t('firstRun.startStep', { step: t(STEP_KEYS[step.id]) })} onClick={step.onSelect}>
              {t('firstRun.start')}
            </Button>}
          </li>
        ))}
      </ul>
    </section>
  )
}
