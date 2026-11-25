/** Human approval for a Workforce proposal inside its bound native Session. */
import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/dsh-client-ui-space/client'
import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react'
import type {} from '@moonweaveai/dsh-client-ui-approval/client'
import { Button } from '@moonweaveai/dsh-client-ui-primitives'
import { OffboardingProgress } from './OffboardingProgress.tsx'
import { useAction } from './actions.ts'
import type { WorkforceKey } from './locales.ts'
import { failureKey, transportFailureKey, type WorkforceTranslate } from './model.ts'
import type { WorkforcePort } from './port.ts'
import type { WorkforceOffboardingApprovalView } from './types.ts'
import css from './Workforce.module.css'

interface OffboardingApprovalCardProps {
  readonly port: WorkforcePort
  readonly sessionId: string
  readonly knownApproval: boolean
  readonly memberAccess: Context['uiSpaceMemberAccess']
  readonly DecisionCard: Context['approvalDecisionCard']
  readonly t: WorkforceTranslate
  readonly refreshAttention?: (() => void) | undefined
}

type Load =
  | { readonly status: 'loading' }
  | { readonly status: 'empty' }
  | { readonly status: 'failed'; readonly failure: WorkforceKey }
  | { readonly status: 'ready'; readonly view: WorkforceOffboardingApprovalView }

/**
 * Render the authorized proposal attached to this Session and send explicit human decisions through Workforce.
 * @param props - session identity, verified Remote port, and localized copy.
 * @returns the approval card, relevant feedback, or no content on ordinary sessions.
 */
export function OffboardingApprovalCard(props: OffboardingApprovalCardProps): ReactNode {
  const access = useSyncExternalStore(props.memberAccess.subscribe, props.memberAccess.getSnapshot)
  if (access.signal === undefined || access.signal.aborted) return null
  return <BoundApproval key={`${props.sessionId}:${access.revision}`} {...props} accessSignal={access.signal} />
}

function BoundApproval({ port, sessionId, knownApproval, DecisionCard, t, accessSignal, refreshAttention }: OffboardingApprovalCardProps & {
  readonly accessSignal: AbortSignal
}): ReactNode {
  const [load, setLoad] = useState<Load>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const action = useAction()
  useEffect(() => {
    const read = port.getOffboardingApproval
    if (read === undefined) return
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, accessSignal])
    setLoad({ status: 'loading' })
    void read.call(port, { sessionId }, signal).then((result) => {
      if (signal.aborted) return
      if (result.ok) setLoad(result.value === null ? { status: 'empty' } : { status: 'ready', view: result.value })
      else if (knownApproval || attempt > 0) setLoad({ status: 'failed', failure: failureKey(result.error) })
    }, (error: unknown) => {
      if (!signal.aborted && (knownApproval || attempt > 0)) setLoad({ status: 'failed', failure: transportFailureKey(error) })
    })
    return () => { controller.abort() }
  }, [port, sessionId, knownApproval, attempt, accessSignal])

  if (load.status === 'failed') return <section className={css.card}>
    <p role="alert">{t(load.failure)}</p>
    <Button variant="outline" size="sm" onClick={() => { setAttempt(value => value + 1) }}>{t('page.retry')}</Button>
  </section>
  if (load.status !== 'ready') return null
  const { view } = load
  const decide = (decision: 'approved' | 'rejected'): void => {
    action.run(() => port.decideProposal({ proposalId: view.proposalId, decision }, accessSignal), () => {}, () => {
      if (accessSignal.aborted) return
      setLoad({ status: 'loading' })
      setAttempt(value => value + 1)
      refreshAttention?.()
    })
  }
  return <div className={css.sessionApproval}>
    <h3 className={css.subTitle}>{t('offboarding.nativeTitle', { name: view.name })}</h3>
    {view.pending && view.state === 'open'
      ? <DecisionCard reason={view.reason} allowLabel={t('decision.approve')} rejectLabel={t('decision.reject')}
        disabled={action.busy} onAllow={() => { decide('approved') }} onReject={() => { decide('rejected') }} />
      : <p role="status">{t(`offboarding.nativeState.${view.state}`)}</p>}
    {view.offboardingProgress !== undefined && <OffboardingProgress progress={view.offboardingProgress} t={t} />}
    {view.pending && view.state === 'approved' && <Button variant="outline" size="sm" disabled={action.busy}
      onClick={() => { decide('approved') }}>{t('offboarding.resume')}</Button>}
    {action.failure !== undefined && <p className={css.failure} role="alert">{t(action.failure)}</p>}
  </div>
}
