import { useCallback, useEffect, useState, type ReactNode } from 'react'
import {
  Button, IconRefreshOutlineRegular, SegmentedTabs, Tooltip,
} from '@moonweaveai/dsh-client-ui-primitives'
import type { RemoteFailure, RemoteResult } from '@moonweaveai/dsh-typert-protocol'
import { ArchivedTab } from './ArchivedTab.tsx'
import { RequisitionsTab } from './RequisitionsTab.tsx'
import { ResidentsTab } from './ResidentsTab.tsx'
import { resolveLongListThreshold } from './long-list.ts'
import { failureKey, transportFailureKey, type WorkforceTranslate } from './model.ts'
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
  /**
   * Tab shown first. `residents` also titles the page Residents, which is how the Residents entry of the Organization
   * group opens the lifecycle list. Defaults to `requisitions`.
   */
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
export type WorkforceTab = 'requisitions' | 'residents' | 'archived'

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
 * Show requisitions, residents with lifecycle details, and archived residents in three tabs. The first load centers
 * a spinner; a later failure keeps the page and offers a retry. Every successful change reloads all three lists.
 * @param props - the Remote port, translator, optional long-list threshold, and first tab.
 * @returns the page, a centered spinner, or a failure with a retry.
 */
export function Workforce({ port, t, longListThreshold, initialTab = 'requisitions' }: WorkforceProps): ReactNode {
  const threshold = resolveLongListThreshold(longListThreshold)
  const [load, setLoad] = useState<Load>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const [tab, setTab] = useState<Tab>(initialTab)
  const reload = useCallback(() => { setAttempt(value => value + 1) }, [])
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
  const items = [
    { value: 'requisitions', label: t('tab.requisitions'), id: 'wf-tab-requisitions', panelId: 'wf-panel-requisitions' },
    { value: 'residents', label: t('tab.residents'), id: 'wf-tab-residents', panelId: 'wf-panel-residents' },
    { value: 'archived', label: t('tab.archived'), id: 'wf-tab-archived', panelId: 'wf-panel-archived' },
  ] as const
  return (
    <article className={css.column} aria-labelledby="workforce-title">
      <header className={`${css.heading} ${css.inset}`}>
        <h1 id="workforce-title" className={css.title}>{t(initialTab === 'residents' ? 'nav.residents' : 'panel')}</h1>
        <Tooltip label={t('page.refresh')} side="bottom">
          <Button variant="ghost" size="sm" className={css.iconButton} aria-label={t('page.refresh')} onClick={reload} disabled={load.refreshing}>
            <IconRefreshOutlineRegular size={16} />
          </Button>
        </Tooltip>
      </header>
      {load.failure === undefined ? null : (
        <div className={css.notice}>
          <p className={css.failure} role="alert">{t(load.failure)}</p>
          <Button variant="outline" size="sm" onClick={reload} disabled={load.refreshing}>{t('page.retry')}</Button>
        </div>
      )}
      <SegmentedTabs items={items} value={tab} onChange={setTab} label={t('tab.label')} appearance="line" className={css.tabs} />
      <div role="tabpanel" id={`wf-panel-${tab}`} aria-labelledby={`wf-tab-${tab}`} className={css.panel} data-long={data[tab].length > threshold ? 'true' : undefined}>
        {tab === 'requisitions'
          ? <RequisitionsTab port={port} t={t} rows={data.requisitions} circles={data.circles} onChanged={reload} />
          : tab === 'residents'
            ? <ResidentsTab port={port} t={t} rows={data.residents} onChanged={reload} />
            : <ArchivedTab port={port} t={t} rows={data.archived} onChanged={reload} />}
      </div>
    </article>
  )
}
