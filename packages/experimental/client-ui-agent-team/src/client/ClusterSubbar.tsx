/**
 * View-switching subbar of the Agent cluster page (`Live | Map | Queue` segmented control,
 * status filter chips, scope & zoom menus, and Map progress/zoom/fit toolbar).
 */

import {
  Button,
  IconButton,
  IconChevronDownOutlineMedium,
  IconMaximizeOutlineRegular,
  IconPlusOutlineMedium,
  ProgressTrack,
  SegmentedControl,
  Tooltip,
  kit,
  conceptIcons,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { TranslateNS } from '@moonweaveai/orsus-client-ui-slots'
import { Minus } from 'lucide-react'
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
  readonly onMapZoomIn: () => void
  readonly onMapZoomOut: () => void
  readonly onMapFit: () => void
  readonly t: TranslateNS<typeof NS>
  /** While true the counts are not known and are not shown. */
  readonly loading: boolean
}

/**
 * Render the 52px secondary view bar below the page header.
 * @param props - Active tab, filter/zoom/scope state, map zoom callbacks, and translator.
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
  onMapZoomIn,
  onMapZoomOut,
  onMapFit,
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
    { id: '15m', label: t('timeline.preset15m'), checked: zoomWindow === '15m', role: 'menuitemradio', onSelect: () => { actions.setZoomWindow('15m') } },
    { id: '1h', label: t('cluster.lastHour'), checked: zoomWindow === '1h', role: 'menuitemradio', onSelect: () => { actions.setZoomWindow('1h') } },
    { id: '4h', label: t('cluster.last4Hours'), checked: zoomWindow === '4h', role: 'menuitemradio', onSelect: () => { actions.setZoomWindow('4h') } },
    { id: '24h', label: t('timeline.preset24h'), checked: zoomWindow === '24h', role: 'menuitemradio', onSelect: () => { actions.setZoomWindow('24h') } },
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

      {tab === 'map' && (
        <>
          {derived.mapMissions.length > 0 && (
            <kit.Menu
              label={t('cluster.missionPickerAria')}
              width={240}
              items={derived.mapMissions.map(m => ({
                id: m.id,
                label: m.title,
                checked: derived.selectedMission?.id === m.id,
                role: 'menuitemradio',
                onSelect: () => { actions.selectMission(m.id) },
              }))}
              trigger={({ open: _open, ...btn }) => (
                <Button variant="secondary" size="sm" {...btn}>
                  <conceptIcons.cluster size={14} />
                  <span>{derived.selectedMission?.title ?? t('cluster.activeMission')}</span>
                  <IconChevronDownOutlineMedium size={14} />
                </Button>
              )}
            />
          )}
          <div className={css.subbarRight}>
            {derived.selectedMission !== undefined && derived.selectedMission.totalSteps > 0 && (
              <span className={css.mapProgressWrap}>
                <span className={css.mapProgressBar}>
                  <ProgressTrack
                    value={derived.selectedMission.doneSteps / derived.selectedMission.totalSteps}
                    label={derived.selectedMission.title}
                  />
                </span>
                <span className={css.mapProgressLabel}>
                  {t('cluster.stepsProgress', {
                    done: String(derived.selectedMission.doneSteps),
                    total: String(derived.selectedMission.totalSteps),
                  })}
                </span>
              </span>
            )}
            <Tooltip label={t('cluster.zoomOut')}>
              <IconButton icon={Minus} label={t('cluster.zoomOut')} size="xs" onClick={onMapZoomOut} />
            </Tooltip>
            <Tooltip label={t('cluster.zoomIn')}>
              <IconButton icon={IconPlusOutlineMedium} label={t('cluster.zoomIn')} size="xs" onClick={onMapZoomIn} />
            </Tooltip>
            <Tooltip label={t('cluster.fitMap')}>
              <IconButton icon={IconMaximizeOutlineRegular} label={t('cluster.fitMap')} size="xs" onClick={onMapFit} />
            </Tooltip>
          </div>
        </>
      )}

      {tab === 'queue' && (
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
