/** Durable stages of an approved offboarding, including its archived receipt. */
import type { ReactNode } from 'react'
import { IconCheckCircleFillRegular, IconCloseCircleFillRegular, IconWarningOutlineRegular } from '@moonweaveai/dsh-client-ui-primitives'
import { formatDate, type WorkforceTranslate } from './model.ts'
import type { WorkforceOffboardingProgress } from './types.ts'
import css from './Workforce.module.css'

const STEPS = ['freeze', 'handoff', 'knowledge-draft', 'revocation', 'budget-close', 'archive'] as const

/**
 * Display the latest verified offboarding progress as a meter or full receipt.
 * @param props - progress from the Host, translator, and compact presentation.
 * @returns progress meter and, when requested, stage results and transferred work.
 */
export function OffboardingProgress({ progress, t, compact = false }: {
  readonly progress: WorkforceOffboardingProgress
  readonly t: WorkforceTranslate
  readonly compact?: boolean
}): ReactNode {
  const done = progress.completed.length
  const meter = <span className={css.offboardingMeter}>
    <progress max={STEPS.length} value={done} className={css.spendProgress} aria-label={t('offboarding.progress')} />
    <span className={css.rowSub}>{done}/{STEPS.length}</span>
  </span>
  if (compact) return meter
  const failedAt = progress.failedAt
  const failedStep = failedAt === 'handoff-cas' || failedAt === 'handoff-notification' ? 'handoff'
    : STEPS.find(step => step === failedAt)
  const failureLabel = failedStep === undefined
    ? failedAt === 'baseline' ? t('offboarding.phase.baseline')
      : failedAt === 'integrity' ? t('offboarding.phase.integrity') : undefined
    : t(`offboarding.phase.${failedStep}`)
  return <section className={css.offboardingProgress} aria-label={t('offboarding.progress')}>
    {failedAt !== undefined && <div className={css.offboardingInterruption} role="status" aria-atomic="true">
      <IconWarningOutlineRegular size={16} aria-hidden="true" />
      <div>
        <strong>{t('offboarding.interrupted')}</strong>
        <p className={css.body}>{failureLabel === undefined ? t('offboarding.stepFailure')
          : t('offboarding.stepStoppedAt', { stage: failureLabel })}</p>
      </div>
    </div>}
    <div className={css.offboardingStagesHeader}>
      <h3 className={css.subTitle}>{t('offboarding.steps')}</h3>
      {meter}
    </div>
    <ol className={css.offboardingStages} aria-label={t('offboarding.steps')} role="list">
      {STEPS.map((step) => {
        const completed = progress.completed.includes(step)
        const failed = !completed && failedStep === step
        const state = completed ? 'offboarding.stepDone' : failed ? 'offboarding.stepFailed' : 'offboarding.stepPending'
        return <li key={step} aria-current={failed ? 'step' : undefined}>
          <span className={css.offboardingStageIcon} data-state={state} aria-hidden="true">
            {completed ? <IconCheckCircleFillRegular size={20} /> : failed ? <IconCloseCircleFillRegular size={20} /> : null}
          </span>
          <span>{t(`offboarding.phase.${step}`)}</span>
          <span className={css.offboardingStageStatus}>{t(state)}</span>
        </li>
      })}
    </ol>
    {progress.work !== undefined && <p className={css.rowSub}>{t('offboarding.workReceipt', progress.work)}</p>}
    <p className={css.rowSub}>{t('offboarding.updatedAt', { date: formatDate(progress.updatedAt) })}</p>
  </section>
}
