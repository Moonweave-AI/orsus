import { useEffect, useState, type ReactNode } from 'react'
import { Button, Input, Sheet, Tag } from '@moonweaveai/dsh-client-ui-primitives'
import { useAction } from './actions.ts'
import { useEscapeDismiss } from './dismiss.ts'
import { failureKey, transportFailureKey, type WorkforceTranslate } from './model.ts'
import type { WorkforceKey } from './locales.ts'
import type { WorkforcePort } from './port.ts'
import type { WorkforceOffboardingPreview, WorkforceOffboardingReason, WorkforceProposalView } from './types.ts'
import css from './Workforce.module.css'

const REASONS: readonly WorkforceOffboardingReason[] = ['dormancy-expired', 'failed-improvement', 'role-removed', 'other']
const STEPS = ['offboarding.reason', 'offboarding.handoff', 'offboarding.revocations', 'offboarding.export', 'offboarding.confirm'] as const

type Preview =
  | { readonly status: 'loading' }
  | { readonly status: 'failed'; readonly key: WorkforceKey }
  | { readonly status: 'ready'; readonly view: WorkforceOffboardingPreview }

/**
 * Review the reason, handoff, revocations, and knowledge export, then request owner approval.
 * @param props - the port, translator, resident, and callbacks for leaving or completing the request.
 * @returns the wizard and its summary.
 */
export function OffboardingWizard({ port, t, residentId, role, onDone, onCancel }: {
  readonly port: WorkforcePort
  readonly t: WorkforceTranslate
  readonly residentId: string
  readonly role: string
  readonly onDone: (proposal: WorkforceProposalView) => void
  readonly onCancel: () => void
}): ReactNode {
  const [preview, setPreview] = useState<Preview>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const [step, setStep] = useState(0)
  const [reason, setReason] = useState<WorkforceOffboardingReason>()
  const [detail, setDetail] = useState('')
  const [confirmation, setConfirmation] = useState('')
  const send = useAction()
  const dismiss = useEscapeDismiss({ busy: send.busy, dirty: reason !== undefined || detail.trim() !== '', onDismiss: onCancel })
  useEffect(() => {
    const controller = new AbortController()
    setPreview({ status: 'loading' })
    void port.previewOffboarding({ residentId }, controller.signal).then((result) => {
      if (controller.signal.aborted) return
      setPreview(result.ok ? { status: 'ready', view: result.value } : { status: 'failed', key: failureKey(result.error) })
    }, (error: unknown) => {
      if (controller.signal.aborted) return
      setPreview({ status: 'failed', key: transportFailureKey(error) })
    })
    return () => { controller.abort() }
  }, [port, residentId, attempt])

  if (preview.status === 'loading') {
    return <Sheet open title={t('offboarding.start')} closeLabel={t('page.close')} onClose={onCancel}>
      <div className={css.skeleton} role="status" aria-label={t('page.loading')}><span /><span /><span /></div>
    </Sheet>
  }
  if (preview.status === 'failed') {
    return (
      <Sheet open title={t('offboarding.start')} closeLabel={t('page.close')} onClose={onCancel}>
        <div className={css.card}>
          <p className={css.failure} role="alert">{t(preview.key)}</p>
          <div className={css.inline}>
            <Button variant="outline" size="sm" onClick={() => { setAttempt(value => value + 1) }}>{t('page.retry')}</Button>
            <Button variant="ghost" size="sm" onClick={onCancel}>{t('page.cancel')}</Button>
          </div>
        </div>
      </Sheet>
    )
  }

  const { view } = preview
  const last = step === STEPS.length - 1
  const readyToContinue = step !== 0 || (reason !== undefined && detail.trim() !== '')
  const handoff = view.handoff.name === undefined
    ? t('offboarding.noHandoff')
    : t(view.handoff.kind === 'human' ? 'offboarding.handoffHuman' : 'offboarding.handoffAgent', { name: view.handoff.name })
  const knowledge = t('offboarding.exportPage', { title: t('offboarding.exportTitle', { name: view.knowledgeExport.title }) })

  function advance(): void {
    if (!readyToContinue || send.busy) return
    if (last) {
      if (reason !== undefined && confirmation.trim() === view.name) {
        const selectedReason = reason
        send.run(() => port.startOffboarding({ residentId, reason: selectedReason, detail: detail.trim() }), onDone)
      }
    } else setStep(value => value + 1)
  }

  return (
    <Sheet open title={t('offboarding.title', { name: view.name })} closeLabel={t('page.close')}
      onClose={() => { if (!send.busy) onCancel() }}>
      <form className={css.wizard} aria-label={t('offboarding.title', { name: view.name })}
        onKeyDown={dismiss.onKeyDown} onSubmit={(event) => { event.preventDefault(); advance() }}>
        {dismiss.confirming ? <p className={css.notice} role="status">{t('escape.confirm')}</p> : null}
        <ol className={css.steps} aria-label={t('offboarding.steps')}>
          {STEPS.map((label, index) => <li key={label} aria-current={step === index ? 'step' : undefined}>
            <button type="button" disabled={step <= index || send.busy} onClick={() => { setStep(index) }}>
              <span aria-hidden="true">{step > index ? '✓' : index + 1}</span>{t(label)}
            </button>
          </li>)}
        </ol>
        <div className={css.wizardBody}>
          <section className={css.wizardStage} aria-labelledby="offboarding-step-heading">
            <h3 id="offboarding-step-heading" className={css.subTitle}>{t(STEPS[step] ?? STEPS[0])}</h3>
            {step === 0 && <>
              <fieldset className={css.reasonOptions} aria-label={t('offboarding.reason')}>
                {REASONS.map(value => <label key={value}>
                  <input type="radio" name="workforce-offboarding-reason" value={value} checked={value === reason}
                    onChange={() => { setReason(value) }} />
                  <span>{t(`offboarding.reason.${value}`)}</span>
                </label>)}
              </fieldset>
              <label className={css.field}>{t('offboarding.detail')}
                <textarea className={css.textarea} rows={3} value={detail} onChange={(event) => { setDetail(event.target.value) }} />
              </label>
            </>}
            {step === 1 && <p className={css.body}>{handoff}</p>}
            {step === 2 && <ul className={css.bullets}>
              {view.revocations.scopes.map(grant => <li key={`${grant.kind}:${grant.id}`}>{t('offboarding.revokeScope', { access: grant.access, id: grant.id })}</li>)}
              <li>{t('offboarding.revokeDuties', { count: view.revocations.duties })}</li>
              <li>{t('offboarding.closeBudget')}</li>
            </ul>}
            {step === 3 && <>
              <p className={css.body}>{knowledge}</p>
              <ul className={css.bullets}>
                <li>{t('offboarding.exportAccountabilities', { count: view.knowledgeExport.accountabilities.length })}</li>
                <li>{t('offboarding.exportDuties', { count: view.knowledgeExport.duties })}</li>
                <li>{t('offboarding.exportKpis', { count: view.knowledgeExport.kpis.length })}</li>
              </ul>
            </>}
            {last && <>
              <p className={css.body}>{t('offboarding.approvalHint')}</p>
              <label className={css.field}>{t('offboarding.confirmName', { name: view.name })}
                <Input value={confirmation} disabled={send.busy} onChange={(event) => { setConfirmation(event.target.value) }} />
              </label>
            </>}
            {send.failure === undefined ? null : <p className={css.failure} role="alert">{t(send.failure)}</p>}
          </section>
          <aside className={css.wizardSummary} aria-label={t('offboarding.summary')}>
            <div className={css.residentIdentity}>
              <span className={css.residentAvatar} aria-hidden="true">{Array.from(view.name)[0]}</span>
              <div><strong>{view.name}</strong><p className={css.rowSub}>{role}</p></div>
            </div>
            <dl className={css.facts}>
              <dt>{t('offboarding.reason')}</dt><dd>{reason === undefined ? t('value.none') : t(`offboarding.reason.${reason}`)}</dd>
              <dt>{t('offboarding.handoff')}</dt><dd>{view.handoff.name ?? t('value.none')}</dd>
              <dt>{t('offboarding.revocations')}</dt><dd>{t('offboarding.revokeDuties', { count: view.revocations.duties })}</dd>
              <dt>{t('offboarding.export')}</dt><dd>{t('offboarding.exportAccountabilities', { count: view.knowledgeExport.accountabilities.length })}</dd>
            </dl>
            <Tag tone="outline">{t('offboarding.ownerApproval')}</Tag>
          </aside>
        </div>
        <div className={css.wizardFooter}>
          <Button variant="ghost" size="sm" disabled={send.busy} onClick={onCancel}>{t('page.cancel')}</Button>
          <div className={css.inline}>
            {step > 0 && <Button variant="outline" size="sm" disabled={send.busy} onClick={() => { setStep(value => value - 1) }}>{t('offboarding.back')}</Button>}
            <Button variant="primary" size="sm" type="submit"
              disabled={send.busy || !readyToContinue || (last && confirmation.trim() !== view.name)}>
              {t(last ? 'offboarding.submit' : 'offboarding.next')}
            </Button>
          </div>
        </div>
      </form>
    </Sheet>
  )
}
