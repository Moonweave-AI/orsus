/**
 * View-switching subbar of the Agent cluster page (`Live | Map | Queue` segmented control,
 * status filter chips, and scope & zoom menus).
 */

import {
  Button,
  IconChevronDownOutlineMedium,
  SegmentedControl,
  kit,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { TranslateNS } from '@moonweaveai/orsus-client-ui-slots'
import type { NS } from './locales.ts'
import type { ClusterDerivedView } from './cluster-model.ts'
import type {
  ClusterPageActions,
  ClusterPrimaryTab,
  ClusterStatusFilter,
  ClusterZoomWindow,
} from './cluster-types.ts'
import css from './ClusterPage.module.css'

/** Props for {@link ClusterSubbar}. */
export interface ClusterSubbarProps {
  readonly tab: ClusterPrimaryTab
  readonly zoomWindow: ClusterZoomWindow
  readonly statusFilter: ClusterStatusFilter
  readonly activeScopeLabel: string
  readonly scopeMenuItems: readonly ({ readonly id: string; readonly label: string; readonly checked?: boolean; readonly onSelect: () => void } | { readonly type: 'sep' })[]
  readonly derived: ClusterDerivedView
  readonly actions: ClusterPageActions
  readonly t: TranslateNS<typeof NS>
  /** While true the counts are not known and are not shown. */
  readonly loading: boolean
}

/**
 * Render the 52px secondary view bar below the page header.
 * @param props - Active tab, filter/zoom/scope state and translator.
 * @returns Subbar element.
 */
export function ClusterSubbar({
  tab,
  zoomWindow,
  statusFilter,
  activeScopeLabel,
  scopeMenuItems,
  derived,
  actions,
  t,
  loading,
}: ClusterSubbarProps) {
  const zoomMenuItems: {
    readonly id: ClusterZoomWindow
    readonly label: string
    readonly checked: boolean
    readonly role: 'menuitemradio'
    readonly onSelect: () => void
  }[] = [
    { id: '15m', label: t('cluster.last15Minutes'), checked: zoomWindow === '15m', role: 'menuitemradio', onSelect: () => { actions.setZoomWindow('15m') } },
    { id: '1h', label: t('cluster.lastHour'), checked: zoomWindow === '1h', role: 'menuitemradio', onSelect: () => { actions.setZoomWindow('1h') } },
    { id: '4h', label: t('cluster.last4Hours'), checked: zoomWindow === '4h', role: 'menuitemradio', onSelect: () => { actions.setZoomWindow('4h') } },
    { id: '24h', label: t('cluster.last24Hours'), checked: zoomWindow === '24h', role: 'menuitemradio', onSelect: () => { actions.setZoomWindow('24h') } },
  ]

  return (
    <div className={css.subbar}>
      <SegmentedControl
        id="cluster-tabs"
        className={css.tabControl}
        value={tab}
        label={t('cluster.views')}
        options={[
          { value: 'live', label: t('cluster.tabLive') },
          { value: 'map', label: t('cluster.tabMap') },
          { value: 'queue', label: t('cluster.tabQueue') },
        ]}
        onChange={(next) => { actions.setTab(next) }}
      />

      {tab === 'live' && (
        <>
          <div className={css.statusPills}>
            {!loading && ([
              ['waiting', 'warn', t('cluster.countWaiting', { count: String(derived.counts.waiting) })],
              ['working', 'info', t('cluster.countWorking', { count: String(derived.counts.working) })],
              ['free', 'idle', t('cluster.countFree', { count: String(derived.counts.free) })],
            ] as const).map(([id, dot, label]) => (
              <button
                key={id}
                type="button"
                className={statusFilter === id ? `${css.statusPill} ${css.statusPillActive}` : css.statusPill}
                aria-pressed={statusFilter === id}
                onClick={() => { actions.setStatusFilter(id) }}
              >
                <span className={css.statusDot} data-tone={dot} />
                <span>{label}</span>
              </button>
            ))}
            {derived.counts.error > 0 && (
              <span className={css.statusPill}>
                <span className={css.statusDot} data-tone="error" />
                <span>{`${t('cluster.error')} ${derived.counts.error}`}</span>
              </span>
            )}
          </div>
          <div className={css.subbarRight}>
            <kit.Menu
              label={t('cluster.scope')}
              align="end"
              width={220}
              items={scopeMenuItems as never}
              trigger={({ open: _open, ...btn }) => (
                <Button variant="ghost" size="sm" {...btn}>
                  <span>{activeScopeLabel}</span>
                  <IconChevronDownOutlineMedium size={14} />
                </Button>
              )}
            />
            <kit.Menu
              label={t('cluster.zoomAria')}
              align="end"
              width={168}
              items={zoomMenuItems}
              trigger={({ open: _open, ...btn }) => (
                <Button variant="ghost" size="sm" {...btn}>
                  <span>{zoomMenuItems.find(z => z.id === zoomWindow)?.label ?? t('cluster.lastHour')}</span>
                  <IconChevronDownOutlineMedium size={14} />
                </Button>
              )}
            />
          </div>
        </>
      )}

      {tab !== 'live' && (
        <div className={css.subbarRight}>
          <kit.Menu
            label={t('cluster.scope')}
            align="end"
            width={220}
            items={scopeMenuItems as never}
            trigger={({ open: _open, ...btn }) => (
              <Button variant="ghost" size="sm" {...btn}>
                <span>{activeScopeLabel}</span>
                <IconChevronDownOutlineMedium size={14} />
              </Button>
            )}
          />
        </div>
      )}
    </div>
  )
}
