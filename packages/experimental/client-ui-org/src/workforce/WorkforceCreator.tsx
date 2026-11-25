/** Structured Workforce actions hosted in their native Creator conversation. */
import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react'
import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/dsh-client-ui-space/client'
import { Button } from '@moonweaveai/dsh-client-ui-primitives'
import type { LoadCapabilityOptions } from './capability-options.ts'
import { OffboardingWizard } from './OffboardingWizard.tsx'
import { RequisitionDecision, RequisitionForm } from './RequisitionsTab.tsx'
import { failureKey, OFFBOARDABLE, transportFailureKey, type WorkforceTranslate } from './model.ts'
import type { WorkforceKey } from './locales.ts'
import type { WorkforcePort } from './port.ts'
import type { WorkforceCircleView, WorkforceHiringRole, WorkforceRequisitionView, WorkforceResidentView } from './types.ts'
import css from './Workforce.module.css'

/** The Workforce operation chosen by the member when entering one native conversation. */
export type WorkforceCreatorRequest =
  | { readonly kind: 'hire'; readonly role?: WorkforceHiringRole }
  | {
    readonly kind: 'offboarding'
    /** Target resident when the Creator was opened from a resident detail. */
    readonly residentId?: string
  }

/** Crew and requisition data are reread under the active member lease. */
interface CreatorProps {
  readonly sessionId: string
  readonly knownReview: boolean
  readonly request: WorkforceCreatorRequest | undefined
  readonly membershipRevision: number | undefined
  readonly port: WorkforcePort
  readonly t: WorkforceTranslate
  readonly memberAccess: Context['uiSpaceMemberAccess']
  readonly loadCapabilities: LoadCapabilityOptions
  readonly refreshAttention?: (() => void) | undefined
}

type CreatorLoad =
  | { readonly status: 'loading' | 'empty' }
  | { readonly status: 'refused'; readonly key: WorkforceKey }
  | { readonly status: 'hire'; readonly circles: readonly WorkforceCircleView[] }
  | { readonly status: 'residents'; readonly residents: readonly WorkforceResidentView[] }
  | { readonly status: 'requisition'; readonly requisition: WorkforceRequisitionView; readonly circles: readonly WorkforceCircleView[] }

/**
 * Render only for a Creator Session opened by the active Space member.
 * @param props - operation, remote port, lease and localized copy.
 * @returns the review or editor dock, or no content.
 */
export function WorkforceCreator({ request, membershipRevision, memberAccess, ...props }: CreatorProps): ReactNode {
  const access = useSyncExternalStore(memberAccess.subscribe, memberAccess.getSnapshot)
  if (access.signal === undefined || access.signal.aborted) return null
  const draft = access.revision === membershipRevision ? request : undefined
  if (draft === undefined && props.port.getRequisitionReview === undefined) return null
  return <CreatorBody key={`${props.sessionId}:${access.revision}`} {...props} request={draft} signal={access.signal} />
}

function CreatorBody({ request, sessionId, knownReview, port, t, signal, loadCapabilities, refreshAttention }: Pick<
  CreatorProps, 'port' | 't' | 'loadCapabilities' | 'request' | 'sessionId' | 'knownReview' | 'refreshAttention'
> & { readonly signal: AbortSignal }): ReactNode {
  const [load, setLoad] = useState<CreatorLoad>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const [editing, setEditing] = useState(false)
  const [submitted, setSubmitted] = useState(false)
  const [residentId, setResidentId] = useState(request?.kind === 'offboarding' ? request.residentId : undefined)
  const reload = (): void => { setAttempt(value => value + 1); refreshAttention?.() }
  useEffect(() => {
    const cleanup = new AbortController()
    const readSignal = AbortSignal.any([signal, cleanup.signal])
    const update = (value: CreatorLoad): void => {
      if (!readSignal.aborted) setLoad(value)
    }
    async function read(): Promise<void> {
      try {
        if (request?.kind === 'hire') {
          const result = await port.listCircles(readSignal)
          update(result.ok ? { status: 'hire', circles: result.value } : { status: 'refused', key: failureKey(result.error) })
        } else if (request?.kind === 'offboarding') {
          const result = await port.listResidents(readSignal)
          update(result.ok
            ? { status: 'residents', residents: result.value.filter(row => OFFBOARDABLE.includes(row.state) && row.offboarding === undefined) }
            : { status: 'refused', key: failureKey(result.error) })
        } else {
          if (port.getRequisitionReview === undefined) return
          const review = await port.getRequisitionReview({ sessionId }, readSignal)
          if (!review.ok) {
            update(knownReview ? { status: 'refused', key: failureKey(review.error) } : { status: 'empty' })
          } else if (review.value === null) update({ status: 'empty' })
          else {
            const circles = await port.listCircles(readSignal)
            update(circles.ok ? { status: 'requisition', requisition: review.value, circles: circles.value }
              : { status: 'refused', key: failureKey(circles.error) })
          }
        }
      } catch (error) {
        update(request !== undefined || knownReview
          ? { status: 'refused', key: transportFailureKey(error) } : { status: 'empty' })
      }
    }
    void read()
    return () => { cleanup.abort() }
  }, [attempt, knownReview, port, request, sessionId, signal])

  if (load.status === 'empty' || (load.status === 'loading' && request === undefined && !knownReview)) return null
  if (load.status === 'loading') return <div className={css.sessionApproval} role="status">{t('page.loading')}</div>
  if (load.status === 'refused') return <div className={css.sessionApproval}>
    <p role="alert">{t(load.key)}</p>
    <Button size="sm" variant="outline" onClick={reload}>{t('page.retry')}</Button>
  </div>
  if (load.status === 'hire') return <div className={css.sessionApproval}>
    <h3 className={css.subTitle}>{t('requisition.new')}</h3>
    {submitted
      ? <p role="status">{t('creator.hireSubmitted')}</p>
      : <Button size="sm" variant="accent" onClick={() => { setEditing(true) }}>{t('form.title')}</Button>}
    {editing && <RequisitionForm port={port} t={t} circles={load.circles} loadCapabilities={loadCapabilities}
      hiringRole={request?.kind === 'hire' ? request.role : undefined}
      onDone={() => { setEditing(false); setSubmitted(true); refreshAttention?.() }}
      onCancel={() => { setEditing(false) }} />}
  </div>
  if (load.status === 'requisition') {
    return <>
      <RequisitionDecision port={port} t={t} row={load.requisition} onChanged={reload} inConversation
        onClose={() => { setEditing(false) }}
        onRevise={load.requisition.state !== 'requisition' || port.reviseRequisition === undefined
          ? undefined : () => { setEditing(true) }} />
      {editing && <RequisitionForm port={port} t={t} existing={load.requisition} circles={load.circles} loadCapabilities={loadCapabilities}
        onDone={() => { setEditing(false); reload() }} onCancel={() => { setEditing(false) }} />}
    </>
  }
  if (load.status !== 'residents') return null
  const resident = load.residents.find(row => row.residentId === residentId)
  return <div className={css.sessionApproval}>
    <h3 className={css.subTitle}>{t('workforce.startOffboarding')}</h3>
    {submitted
      ? <p role="status">{t('creator.offboardingSubmitted')}</p>
      : <div className={css.inline}>
        {load.residents.length > 0
          ? <label className={css.field}>{t('creator.selectResident')}
            <select className={css.select} value={residentId ?? ''} onChange={(event) => { setResidentId(event.target.value || undefined) }}>
              <option value="">{t('creator.chooseResident')}</option>
              {load.residents.map(row => <option key={row.residentId} value={row.residentId}>{row.name}</option>)}
            </select>
          </label>
          : <p>{t('creator.noResidents')}</p>}
        {resident !== undefined && <Button size="sm" variant="accent" onClick={() => { setEditing(true) }}>{t('creator.prepareOffboarding')}</Button>}
      </div>}
    {editing && resident !== undefined && <OffboardingWizard port={port} t={t} residentId={resident.residentId} role={resident.role}
      onDone={() => { setEditing(false); setSubmitted(true); refreshAttention?.() }}
      onCancel={() => { setEditing(false) }} />}
  </div>
}
