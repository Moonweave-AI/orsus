/** Durable stages of an approved offboarding, including its archived receipt. */
import type { ReactNode } from 'react'
import { Tag } from '@moonweaveai/dsh-client-ui-primitives'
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
  const meter = <span className={css.personTop}>
    <progress max={STEPS.length} value={done} className={css.spendProgress} aria-label={t('offboarding.progress')} />
    <span className={css.rowSub}>{done}/{STEPS.length}</span>
  </span>
  if (compact) return meter
  const failedStep = progress.failedAt === undefined ? undefined
    : STEPS.find(step => step === progress.failedAt) ?? STEPS.find(step => !progress.completed.includes(step))
  return <section className={css.offboardingProgress} aria-label={t('offboarding.progress')}>
    {meter}
    <ol className={css.offboardingStages}>
      {STEPS.map((step) => {
        const completed = progress.completed.includes(step)
        const failed = !completed && failedStep === step
        return <li key={step}>
          <span>{t(`offboarding.phase.${step}`)}</span>
          <Tag tone={completed ? 'success' : failed ? 'danger' : 'quiet'}>
            {t(completed ? 'offboarding.stepDone' : failed ? 'offboarding.stepFailed' : 'offboarding.stepPending')}
          </Tag>
        </li>
      })}
    </ol>
    {progress.work !== undefined && <p className={css.rowSub}>{t('offboarding.workReceipt', progress.work)}</p>}
    {progress.failedAt !== undefined && <p className={css.failure} role="status">{t('offboarding.stepFailure')}</p>}
    <p className={css.rowSub}>{t('offboarding.updatedAt', { date: formatDate(progress.updatedAt) })}</p>
  </section>
}
