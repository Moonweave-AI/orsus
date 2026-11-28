/** Source-safe dashboard panel registration, owned by the plugin fiber. */
import type { Context } from '@moonweaveai/cordis'
import { useCallback, useState, useSyncExternalStore, type ReactNode } from 'react'
import type {} from '@moonweaveai/dsh-client-locale/client'
import type { MainPanelId, PeekId, PeekKind, PeekOwnerProps } from '@moonweaveai/dsh-client-ui-layout/client'
import { IconDataOutlineRegular, Toast } from '@moonweaveai/dsh-client-ui-primitives'
import type {} from '@moonweaveai/dsh-client-ui-renderer/client'
import type {} from '@moonweaveai/dsh-client-ui-sidebar/client'
import type {} from '@moonweaveai/dsh-client-ui-space/client'
import type {} from '@moonweaveai/dsh-client-ui-workspace/client'
import { memberPage } from '../client/member-page.ts'
import { dashboardBreadcrumbs } from './breadcrumbs.ts'
import { isPulseMetric, PulseRecords, type PulseMetric } from './Pulse.tsx'
import { Dashboards, type DashboardsInjected, type DashboardsProps } from './Dashboards.tsx'
import { en, zh, NS, type DashboardKey } from './locales.ts'
import { failureKey } from './model.ts'
import type { DashboardTrashRequest } from './types.ts'
import type {} from '@moonweaveai/dsh-experimental-client-ui-goals-dashboards/remote'

declare module '@moonweaveai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Dashboard page copy. */
    dashboards: DashboardKey
  }
}

/** Dashboard main-panel identity. */
export const PANEL_ID = 'dashboards' as MainPanelId

/** Side-peek kind of the pulse drill-downs; each id is a pulse metric. */
export const PULSE_PEEK = 'dashboard-pulse' as PeekKind

/** Browser services required before the page is mounted. */
export const inject = ['slots', 'locale', 'remote.dashboardPage', 'uiSpaceMemberAccess', 'sidePeek', 'breadcrumbs']

/**
 * Register the dashboard page, its dictionaries, and its sidebar entry through reversible contributions.
 * @param ctx - browser context with the declared services.
 */
export function registerDashboards(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { en, zh }), 'client-ui-goals-dashboards: dashboard dictionaries')
  const t = ctx.locale.bind(NS)
  const Authorized = memberPage(ctx.uiSpaceMemberAccess, Dashboards, () => t('error.unauthenticated'))
  const port = ctx.get('remote.dashboardPage') as NonNullable<Context['remote']['dashboardPage']>
  const target: Record<PulseMetric, string> = { tasks: 'teams', goals: 'goals', automations: 'schedules', load: 'org-chart' }
  const subscribePulse: NonNullable<DashboardsInjected['subscribePulse']> = refresh =>
    ctx.remote.$on('space/changed', refresh)
  let returnDashboard: string | null = null
  const path = dashboardBreadcrumbs(() => t('panel'))
  ctx.effect(() => ctx.locale.subscribe(path.refresh), 'client-ui-goals-dashboards: dashboard path copy')
  ctx.effect(() => ctx.breadcrumbs.register(PANEL_ID, path.source), 'client-ui-goals-dashboards: dashboard path')
  const metricOf = (id: PeekId): PulseMetric => {
    const value = String(id)
    if (!isPulseMetric(value)) throw new Error(`dashboards: unknown pulse metric "${value}"`)
    return value
  }
  // One stable snapshot per metric and language, as the peek header observes it.
  const peekPaths = new Map<PeekId, ReturnType<typeof dashboardBreadcrumbs>>()
  ctx.effect(() => ctx.locale.subscribe(() => { for (const entry of peekPaths.values()) entry.refresh() }),
    'client-ui-goals-dashboards: pulse peek copy')
  ctx.effect(() => ctx.sidePeek.register(PULSE_PEEK, {
    crumbs: (id) => {
      const metric = metricOf(id)
      const known = peekPaths.get(id) ?? dashboardBreadcrumbs(() => t(`pulse.${metric}`))
      peekPaths.set(id, known)
      return known.source
    },
    expand: (id) => {
      const panel = target[metricOf(id)] as MainPanelId
      const layout = ctx.get('layout')
      if (layout === undefined || !ctx.slots.entries('main').some(entry => entry.options.key === panel)) {
        throw new Error(t('pulse.panelUnavailable'))
      }
      layout.selectPanel(panel)
    },
  }), 'client-ui-goals-dashboards: pulse peek kind')
  function PulsePeek({ id }: PeekOwnerProps): ReactNode {
    const access = ctx.uiSpaceMemberAccess
    const subscribe = useCallback((listener: () => void) => access.subscribe(listener), [access])
    const { signal } = useSyncExternalStore(subscribe, () => access.getSnapshot())
    if (signal === undefined || signal.aborted) return <p role="alert">{t('error.unauthenticated')}</p>
    return <PulseRecords key={String(id)} metric={metricOf(id)} port={port} t={t} accessSignal={signal}
      subscribe={subscribePulse} />
  }
  ctx.slots.inject('shell.peek', () => ctx.slots.register({ name: 'shell.peek', key: PULSE_PEEK }, PulsePeek))
  const injected = (): DashboardsInjected => ({
    returnDashboardId: () => returnDashboard,
    openSummaryDraft: (pageId, title, prompt) => {
      const workspace = ctx.get('uiWorkspace')
      const layout = ctx.get('layout')
      if (workspace === undefined || layout === undefined) return false
      workspace.startSession(undefined, {
        prompt, fresh: true, label: t('summary.draft'),
        source: { id: PANEL_ID, label: title, restore: () => {
          returnDashboard = pageId
          layout.selectPanel(PANEL_ID)
        } },
      })
      return true
    },
    subscribePulse,
    port,
    onShowDashboard: path.showDetail,
    openPulsePeek: metric => ctx.sidePeek.open({ kind: PULSE_PEEK, id: metric as string as PeekId }),
  })
  function DashboardPanel(props: DashboardsProps): ReactNode {
    const [undo, setUndo] = useState<DashboardTrashRequest | null>(null)
    const [restoreError, setRestoreError] = useState<DashboardKey>()
    const [refresh, setRefresh] = useState(0)
    const [reopenShare, setReopenShare] = useState(false)
    const edit = props.port.edit
    const share: DashboardsInjected['onSetSharing'] = edit === undefined ? undefined : async (request, signal) => {
      signal?.throwIfAborted()
      // Publishing the new audience invalidates the active Space read lease before the reply.
      const result = await edit(request)
      if (result.ok) {
        returnDashboard = result.value.page.id
        setReopenShare(true)
        setRefresh(value => value + 1)
      }
      return result
    }
    const shareProps = {
      ...(share === undefined ? {} : { onSetSharing: share }),
      reopenShare,
      onShareClosed: () => { setReopenShare(false) },
    }
    const change = props.port.setTrashed
    if (change === undefined) return <Authorized {...props} {...shareProps} key={refresh} />
    const trash: typeof change = async (request, signal) => {
      signal?.throwIfAborted()
      // The Space event withdraws the old dashboard before its confirmed write reply.
      const result = await change(request)
      // The page only moves dashboards to Trash through this command; restoring goes through `restore`.
      if (result.ok) {
        setRestoreError(undefined)
        setUndo({ pageId: result.value.id, expectedHeadId: result.value.headRevisionId, trashed: false })
      }
      return result
    }
    const restore = async (request: DashboardTrashRequest): Promise<void> => {
      setUndo(null)
      const { signal } = ctx.uiSpaceMemberAccess.getSnapshot()
      if (signal === undefined || signal.aborted) return
      try {
        const result = await change(request)
        if (!result.ok) { setRestoreError(failureKey(result.error)); return }
        returnDashboard = result.value.id
        setRefresh(value => value + 1)
      } catch {
        setRestoreError('error.transport')
      }
    }
    return <>
      <Authorized {...props} {...shareProps} key={refresh} onSetTrashed={trash} />
      {restoreError === undefined ? null : <p role="alert">{props.t(restoreError)}</p>}
      {undo === null ? null : <Toast tone="success" text={props.t('delete.done')} holdMs={8000}
        actions={[{ label: props.t('undo'), onClick: () => { void restore(undo) } }]} onDone={() => { setUndo(null) }} />}
    </>
  }
  ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: PANEL_ID, locale: NS, inject: injected }, DashboardPanel))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist', id: PANEL_ID, order: 14, locale: NS, label: () => t('panel'),
  }, IconDataOutlineRegular))
}
