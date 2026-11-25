import type { LoadCapabilityOptions } from './capability-options.ts'
import { useCallback, useEffect, useState, type ReactNode } from 'react'
import {
  Avatar, Button, EmptyState, IconPlusOutlineRegular, IconRefreshOutlineRegular, PageFrame, SegmentedTabs, Tooltip,
} from '@moonweaveai/dsh-client-ui-primitives'
import type { RemoteFailure, RemoteResult } from '@moonweaveai/dsh-typert-protocol'
import { ArchivedTab } from './ArchivedTab.tsx'
import { RequisitionsTab } from './RequisitionsTab.tsx'
import { ResidentsTab } from './ResidentsTab.tsx'
import { resolveLongListThreshold } from './long-list.ts'
import { failureKey, OFFBOARDABLE, transportFailureKey, type WorkforceTranslate } from './model.ts'
import type { WorkforceKey } from './locales.ts'
import type { WorkforcePort } from './port.ts'
import type {
  WorkforceArchivedView, WorkforceCircleView, WorkforceRequisitionView, WorkforceResidentView,
} from './types.ts'
import css from './Workforce.module.css'

/** Port supplied by the registration owner. */
export interface WorkforceInjected {
  /** The `workforcePage` Remote namespace. */
  readonly port: WorkforcePort
  /** Reload the member's sidebar attention count after a Workforce change. */
  readonly refreshAttention?: (() => void) | undefined
  /** Host-backed choices for the requisition editor. */
  readonly loadCapabilities?: LoadCapabilityOptions | undefined
  /** Open a native Workspace Session with a hiring draft prompt. */
  readonly openDraft?: ((prompt: string, presetId: string) => void) | undefined
  /** Open a native hiring draft when Workspace navigation is available. */
  readonly openHiringCreator?: (() => boolean) | undefined
  /** Begin an offboarding draft in a native Creator conversation. */
  readonly openOffboardingCreator?: ((resident?: WorkforceResidentView) => void) | undefined
  /** Open a native conversation for one requisition's authorized review. */
  readonly openRequisitionCreator?: ((row: WorkforceRequisitionView) => Promise<boolean>) | undefined
  /** Requisition to restore when returning from a native review. */
  readonly initialRequisitionId?: string | undefined
  /** Open a native Session backing an authenticated Workforce approval. */
  readonly openApprovalSession?: ((sessionId: string, residentId: string) => void) | undefined
  /** Resident restored when the user returns from the approval Session. */
  readonly initialResidentId?: string | undefined
  /** Clear the pending navigation after this page has captured it. */
  readonly onRestore?: (() => void) | undefined
  /** Tab shown first. Defaults to `requisitions`. */
  readonly initialTab?: WorkforceTab
}

/** Props of the Workforce page: the injected port and the translator. */
export interface WorkforceProps extends WorkforceInjected {
  /** Translate in the Workforce namespace. */
  readonly t: WorkforceTranslate
  /** Rows above which off-screen rows skip layout. Positive integer; defaults to 100. */
  readonly longListThreshold?: number
}

interface Data {
  readonly circles: readonly WorkforceCircleView[]
  readonly requisitions: readonly WorkforceRequisitionView[]
  readonly residents: readonly WorkforceResidentView[]
  readonly archived: readonly WorkforceArchivedView[]
}

type Load =
  | { readonly status: 'loading' }
  | { readonly status: 'failed'; readonly key: WorkforceKey; readonly refreshing: boolean }
  | { readonly status: 'ready'; readonly data: Data; readonly refreshing: boolean; readonly failure?: WorkforceKey }

/** Tabs of the Workforce page. */
export type WorkforceTab = 'requisitions' | 'probation' | 'offboarding' | 'archived'

type Tab = WorkforceTab

type Fetched = readonly [
  RemoteResult<readonly WorkforceCircleView[]>,
  RemoteResult<readonly WorkforceRequisitionView[]>,
  RemoteResult<readonly WorkforceResidentView[]>,
  RemoteResult<readonly WorkforceArchivedView[]>,
]

async function fetchAll(port: WorkforcePort, signal: AbortSignal): Promise<Data | RemoteFailure> {
  const [circles, requisitions, residents, archived]: Fetched = await Promise.all([
    port.listCircles(signal), port.listRequisitions({}, signal), port.listResidents(signal), port.listArchived(signal),
  ])
  if (!circles.ok) return circles.error
  if (!requisitions.ok) return requisitions.error
  if (!residents.ok) return residents.error
  if (!archived.ok) return archived.error
  return { circles: circles.value, requisitions: requisitions.value, residents: residents.value, archived: archived.value }
}

/**
 * Show the hiring, probation, offboarding and archive pipeline. A failed refresh leaves the last page available.
 * @param props - the Remote port, translator, optional long-list threshold, and first tab.
 * @returns the page, a centered spinner, or a failure with a retry.
 */
export function Workforce({ port, t, longListThreshold, initialTab = 'requisitions', loadCapabilities, openDraft, initialResidentId, initialRequisitionId, openApprovalSession, openOffboardingCreator, openRequisitionCreator, openHiringCreator, onRestore, refreshAttention }: WorkforceProps): ReactNode {
  const threshold = resolveLongListThreshold(longListThreshold)
  const [load, setLoad] = useState<Load>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const [tab, setTab] = useState<Tab>(initialTab)
  const [creating, setCreating] = useState(false)
  const [offboardingPicker, setOffboardingPicker] = useState(false)
  const [openRequisition, setOpenRequisition] = useState(initialRequisitionId)
  const [openResident, setOpenResident] = useState(initialResidentId)
  const [savedReviews, setSavedReviews] = useState(0)
  useEffect(() => { onRestore?.() }, [onRestore])
  const reload = useCallback(() => { setAttempt(value => value + 1); refreshAttention?.() }, [refreshAttention])
  useEffect(() => {
    const controller = new AbortController()
    setLoad(current => current.status === 'loading' ? current : { ...current, refreshing: true })
    const fail = (key: WorkforceKey): void => {
      setLoad(current => current.status === 'ready'
        ? { status: 'ready', data: current.data, refreshing: false, failure: key }
        : { status: 'failed', key, refreshing: false })
    }
    void fetchAll(port, controller.signal).then((outcome) => {
      if (controller.signal.aborted) return
      if ('code' in outcome) fail(failureKey(outcome))
      else setLoad({ status: 'ready', data: outcome, refreshing: false })
    }, (error: unknown) => {
      if (controller.signal.aborted) return
      fail(transportFailureKey(error))
    })
    return () => { controller.abort() }
  }, [port, attempt])

  if (load.status === 'loading') {
    return (
      <div className={css.column}>
        <div className={`${css.loading} ${css.inset}`} role="status" aria-label={t('page.loading')}>
          <div className={css.skeleton} aria-hidden="true"><span /><span /><span /></div>
        </div>
      </div>
    )
  }
  if (load.status === 'failed') {
    return (
      <article className={css.column}>
        <div className={`${css.loading} ${css.inset}`}>
          <div className={css.failureBlock}>
            <p className={css.failure} role="alert">{t(load.key)}</p>
            <Button variant="outline" size="sm" onClick={reload} disabled={load.refreshing}>{t('page.retry')}</Button>
          </div>
        </div>
      </article>
    )
  }
  const { data } = load
  const pending = data.requisitions.filter(row => row.state === 'requisition')
  const assembling = data.requisitions.filter(row => row.state === 'assembly' && !row.assembled && row.cancellation === undefined)
  const probation = data.residents.filter(row => row.state === 'probation' || row.state === 'improvement')
  const offboarding = data.residents.filter(row => row.state === 'offboarding' || row.offboarding !== undefined)
  const receipts = data.archived.filter(row => row.offboardingProgress !== undefined)
  const eligibleOffboarding = data.residents.filter(row => OFFBOARDABLE.includes(row.state) && row.offboarding === undefined)
  const count = (label: string, value: number) => <>{label} {value > 0 && <span className={css.tabCount}>{value}</span>}</>
  const items = [
    { value: 'requisitions', label: count(t('tab.requisitions'), pending.length), id: 'wf-tab-requisitions', panelId: 'wf-panel-requisitions' },
    { value: 'probation', label: count(t('tab.probation'), probation.length), id: 'wf-tab-probation', panelId: 'wf-panel-probation' },
    { value: 'offboarding', label: count(t('tab.offboarding'), offboarding.length), id: 'wf-tab-offboarding', panelId: 'wf-panel-offboarding' },
    { value: 'archived', label: count(t('tab.archived'), data.archived.length), id: 'wf-tab-archived', panelId: 'wf-panel-archived' },
  ] as const
  const hire = (): void => {
    if (creating || openHiringCreator?.() === true) return
    setOpenRequisition(undefined); setCreating(true); setTab('requisitions')
  }
  const review = (id: string): void => { setOpenRequisition(id); setTab('requisitions') }
  const showOffboarding = (): void => {
    if (openOffboardingCreator !== undefined) openOffboardingCreator()
    else { setOpenResident(undefined); setOffboardingPicker(true); setTab('offboarding') }
  }
  const offboardingRows = offboardingPicker ? eligibleOffboarding : offboarding
  const visible = tab === 'requisitions' ? data.requisitions : tab === 'probation' ? probation : tab === 'offboarding' ? offboardingRows : data.archived
  const needsDecisions = pending.filter(row => row.canDecide)
  const needsOffboardingDecision = offboarding.filter(row => row.offboarding?.canDecide === true)
  const approved = data.requisitions.filter(row => row.decision?.decision === 'approved')
  const assembled = approved.filter(row => row.assembled === true)
  const pipeline = [
    { label: t('workforce.requested'), value: data.requisitions.length },
    { label: t('workforce.approved'), value: approved.length },
    { label: t('workforce.enteredProbation'), value: assembled.length },
    ...(data.requisitions.every(row => row.reachedActive !== undefined)
      ? [{ label: t('workforce.active'), value: assembled.filter(row => row.reachedActive === true).length }]
      : []),
  ]
  const pipelineTotal = data.requisitions.length
  const percent = new Intl.NumberFormat(undefined, { style: 'percent' })
  return (
    <article className={css.pageContainer} aria-label={t('panel')}>
      <PageFrame title={t('panel')} subtitle={t('workforce.subtitle')} width="full"
        actions={<>
          <Tooltip label={t('page.refresh')}><Button size="sm" variant="ghost" className={css.iconButton} aria-label={t('page.refresh')}
            disabled={load.refreshing} onClick={reload}><IconRefreshOutlineRegular size={16} /></Button></Tooltip>
          {eligibleOffboarding.length > 0 && <Button variant="ghost" onClick={showOffboarding}>{t('workforce.startOffboarding')}</Button>}
          <Button variant="accent" icon={<IconPlusOutlineRegular size={14} />} aria-disabled={creating} onClick={hire}>
            {t('requisition.new')}
          </Button>
        </>}
        tabs={<SegmentedTabs items={items} value={tab} onChange={(next) => {
          setTab(next); setOpenResident(undefined); setOffboardingPicker(false)
        }} label={t('tab.label')} appearance="line" className={css.tabs} />}
      >
        {load.failure === undefined ? null : (
          <div className={css.notice}>
            <p className={css.failure} role="alert">{t(load.failure)}</p>
            <Button variant="outline" size="sm" onClick={reload} disabled={load.refreshing}>{t('page.retry')}</Button>
          </div>
        )}
        <div role="tabpanel" id={`wf-panel-${tab}`} aria-labelledby={`wf-tab-${tab}`} className={css.panel} data-long={visible.length > threshold ? 'true' : undefined}>
          {tab === 'requisitions' && <>
            {data.requisitions.length + data.residents.length > 0 && <>
              <dl className={css.kpis}>
                <div><dt>{t('workforce.awaiting')}</dt><dd>{pending.length}</dd></div>
                <div><dt>{t('workforce.assembling')}</dt><dd>{assembling.length}</dd></div>
                <div><dt>{t('tab.probation')}</dt><dd>{probation.length}</dd></div>
                <div><dt>{t('tab.offboarding')}</dt><dd>{offboarding.length}</dd></div>
              </dl>
              <div className={css.workforceOverview}>
                <section aria-label={t('workforce.pipeline')}>
                  <h2 className={css.subTitle}>{t('workforce.pipeline')}</h2>
                  {pipelineTotal === 0 ? <p className={css.rowSub}>{t('requisition.empty')}</p> : <ol className={css.funnel}
                    style={{ gridTemplateColumns: `repeat(${pipeline.length}, minmax(0, 1fr))` }}>
                    {pipeline.map((stage, index) => {
                      const previous = pipeline[index - 1]?.value
                      const value = 100 * stage.value / pipelineTotal
                      const next = pipeline[index + 1]?.value
                      const connector = next === undefined ? undefined
                        : `polygon(0 ${100 - value}%, 100% ${100 - 100 * next / pipelineTotal}%, 100% 100%, 0 100%)`
                      const conversion = previous === undefined || previous === 0 ? undefined : percent.format(stage.value / previous)
                      return <li key={stage.label}>
                        <div className={css.funnelBar}>
                          <span style={{ height: `${value}%` }} />
                          {connector !== undefined && <span className={css.funnelLink} aria-hidden="true" style={{ clipPath: connector }} />}
                          <strong>{stage.value}</strong>
                        </div>
                        <span>{stage.label}</span>
                        {conversion !== undefined && <small title={t('workforce.conversion', { ratio: conversion })}>{conversion}</small>}
                      </li>
                    })}
                  </ol>}
                </section>
                <section>
                  <h2 className={css.subTitle}>{t('workforce.needs')}</h2>
                  {needsDecisions.length + needsOffboardingDecision.length === 0
                    ? <EmptyState compact illustration="inbox-zero" title={t('workforce.noDecisions')} />
                    : <ul className={css.list}>{needsDecisions.map(row => <li key={row.id}>
                      <Button variant="ghost" onClick={() => { review(row.id) }}><Avatar kind="agent" name={row.role} size={32} />{t('workforce.review', { role: row.role })}</Button>
                    </li>)}{needsOffboardingDecision.map(row => <li key={row.residentId}>
                      <Button variant="ghost" onClick={() => { setOpenResident(row.residentId); setTab('offboarding') }}>
                        <Avatar kind="agent" name={row.name} size={32} />{t('workforce.reviewOffboarding', { name: row.name })}
                      </Button>
                    </li>)}</ul>}
                </section>
              </div>
            </>}
            <RequisitionsTab port={port} t={t} rows={data.requisitions} circles={data.circles} loadCapabilities={loadCapabilities}
              openDraft={openDraft} openReview={openRequisitionCreator} onChanged={reload} creating={creating}
              onCreate={(open) => { if (open) hire(); else setCreating(false) }} openId={openRequisition} onOpen={setOpenRequisition} />
          </>}
          {tab === 'probation' && <>
            {savedReviews > 0 && <p key={savedReviews} className={css.notice} role="status">{t('probation.reviewSaved')}</p>}
            {probation.length === 0
              ? <EmptyState illustration="agents" title={t('probation.empty')}
                primary={<Button variant="primary" onClick={hire}>{t('requisition.new')}</Button>} />
              : <ResidentsTab key="probation" port={port} t={t} rows={probation} openApprovalSession={openApprovalSession}
                openOffboardingCreator={openOffboardingCreator} onChanged={reload}
                onDecision={() => { setSavedReviews(count => count + 1) }} />}
          </>}
          {tab === 'offboarding' && (offboardingRows.length === 0 && (offboardingPicker || receipts.length === 0)
            ? <EmptyState illustration="agents" title={t('workforce.noOffboarding')}
              primary={eligibleOffboarding.length === 0 ? undefined : <Button variant="outline" onClick={showOffboarding}>{t('workforce.startOffboarding')}</Button>} />
            : <ResidentsTab key={openResident ?? 'offboarding'} port={port} t={t} rows={offboardingRows}
              receipts={offboardingPicker ? undefined : receipts}
              initialResidentId={openResident} openApprovalSession={openApprovalSession}
              openOffboardingCreator={openOffboardingCreator} onChanged={reload} />)}
          {tab === 'archived' && <ArchivedTab port={port} t={t} rows={data.archived} onChanged={reload} />}
        </div>
      </PageFrame>
    </article>
  )
}
