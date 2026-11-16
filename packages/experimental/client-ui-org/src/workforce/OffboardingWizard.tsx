import { useEffect, useState, type ReactNode } from 'react'
import { Button, Input, StateDot } from '@moonweaveai/dsh-client-ui-primitives'
import { useAction } from './actions.ts'
import { useEscapeDismiss, useReturnFocus } from './dismiss.ts'
import { failureKey, transportFailureKey, type WorkforceTranslate } from './model.ts'
import type { WorkforceKey } from './locales.ts'
import type { WorkforcePort } from './port.ts'
import type { WorkforceOffboardingPreview, WorkforceOffboardingReason } from './types.ts'
import css from './Workforce.module.css'

const REASONS: readonly WorkforceOffboardingReason[] = ['dormancy-expired', 'failed-improvement', 'role-removed', 'other']

type Preview =
  | { readonly status: 'loading' }
  | { readonly status: 'failed'; readonly key: WorkforceKey }
  | { readonly status: 'ready'; readonly view: WorkforceOffboardingPreview }

/**
 * Offboarding wizard. Step one shows the handoff target, the knowledge export, and the revocations; step two asks
 * for a reason and sends the request to the owner's inbox. Nothing changes until the owner approves.
 * @param props - the port, translator, resident, and the callbacks for a sent request and for leaving.
 * @returns the wizard card.
 */
export function OffboardingWizard({ port, t, residentId, onDone, onCancel }: {
  readonly port: WorkforcePort
  readonly t: WorkforceTranslate
  readonly residentId: string
  readonly onDone: () => void
  readonly onCancel: () => void
}): ReactNode {
  const [preview, setPreview] = useState<Preview>({ status: 'loading' })
  const [step, setStep] = useState<'review' | 'reason'>('review')
  const [reason, setReason] = useState<WorkforceOffboardingReason>('other')
  const [detail, setDetail] = useState('')
  const send = useAction()
  const dismiss = useEscapeDismiss({ busy: send.busy, dirty: detail.trim() !== '', onDismiss: onCancel })
  useReturnFocus()
  useEffect(() => {
    const controller = new AbortController()
    void port.previewOffboarding({ residentId }, controller.signal).then((result) => {
      if (controller.signal.aborted) return
      setPreview(result.ok ? { status: 'ready', view: result.value } : { status: 'failed', key: failureKey(result.error) })
    }, (error: unknown) => {
      if (controller.signal.aborted) return
      setPreview({ status: 'failed', key: transportFailureKey(error) })
    })
    return () => { controller.abort() }
  }, [port, residentId])

  if (preview.status === 'loading') return <div className={css.card} role="status" aria-label={t('page.loading')}><StateDot state="ongoing" /></div>
  if (preview.status === 'failed') {
    return (
      <div className={css.card}>
        <p className={css.failure} role="alert">{t(preview.key)}</p>
        <div className={css.inline}><Button variant="ghost" size="sm" onClick={onCancel}>{t('page.cancel')}</Button></div>
      </div>
    )
  }
  const { view } = preview
  const submit = (): void => {
    send.run(() => port.startOffboarding({ residentId, reason, detail: detail.trim() }), onDone)
  }
  return (
    <form
      className={css.card}
      aria-label={t('offboarding.title', { name: view.name })}
      onKeyDown={dismiss.onKeyDown}
      onSubmit={(event) => { event.preventDefault(); submit() }}>
      <h2 className={css.cardTitle}>{t('offboarding.title', { name: view.name })}</h2>
      {dismiss.confirming ? <p className={css.notice} role="status">{t('escape.confirm')}</p> : null}
      {step === 'review'
        ? (
          <>
            <h3 className={css.subTitle}>{t('offboarding.handoff')}</h3>
            <p className={css.body}>
              {view.handoff.name === undefined
                ? t('offboarding.noHandoff')
                : t(view.handoff.kind === 'human' ? 'offboarding.handoffHuman' : 'offboarding.handoffAgent', { name: view.handoff.name })}
            </p>
            <h3 className={css.subTitle}>{t('offboarding.export')}</h3>
            <p className={css.body}>
              {t('offboarding.exportPage', { title: t('offboarding.exportTitle', { name: view.knowledgeExport.title }) })}
            </p>
            <p className={css.rowSub}>
              <span>{t('offboarding.exportAccountabilities', { count: view.knowledgeExport.accountabilities.length })}</span>
              <span>{t('offboarding.exportDuties', { count: view.knowledgeExport.duties })}</span>
              <span>{t('offboarding.exportKpis', { count: view.knowledgeExport.kpis.length })}</span>
            </p>
            <h3 className={css.subTitle}>{t('offboarding.revocations')}</h3>
            <ul className={css.bullets}>
              {view.revocations.scopes.map(grant => <li key={`${grant.kind}:${grant.id}`}>{t('offboarding.revokeScope', { access: grant.access, id: grant.id })}</li>)}
              <li>{t('offboarding.revokeDuties', { count: view.revocations.duties })}</li>
              <li>{t('offboarding.closeBudget')}</li>
            </ul>
            <div className={css.inline}>
              <Button variant="primary" size="sm" onClick={() => { setStep('reason') }}>{t('offboarding.next')}</Button>
              <Button variant="ghost" size="sm" onClick={onCancel}>{t('page.cancel')}</Button>
            </div>
          </>
        )
        : (
          <>
            <label className={css.field}>
              <span>{t('offboarding.reason')}</span>
              <select
                className={css.select}
                value={reason}
                onChange={(event) => { setReason(event.target.value as WorkforceOffboardingReason) }}
              >
                {REASONS.map(value => <option key={value} value={value}>{t(`offboarding.reason.${value}`)}</option>)}
              </select>
            </label>
            <label className={css.field}>
              <span>{t('offboarding.detail')}</span>
              <Input value={detail} onChange={(event) => { setDetail(event.target.value) }} />
            </label>
            {send.failure === undefined ? null : <p className={css.failure} role="alert">{t(send.failure)}</p>}
            <div className={css.inline}>
              <Button variant="primary" size="sm" type="submit" disabled={send.busy || detail.trim().length === 0}>{t('offboarding.submit')}</Button>
              <Button variant="ghost" size="sm" onClick={() => { setStep('review') }}>{t('offboarding.back')}</Button>
            </div>
          </>
        )}
    </form>
  )
}
