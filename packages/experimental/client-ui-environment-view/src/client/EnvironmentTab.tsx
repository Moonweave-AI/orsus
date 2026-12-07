/**
 * The Environment tab: unified Control Plane with Execution Target switcher, SSH Profile Manager modal,
 * container snapshot/restore/lifecycle controls, live noVNC/CDP stream with Virtual Cursor overlay,
 * standalone Pause/Resume, interactive Takeover, and CUA L0/L1/L2 telemetry.
 * @module @moonweaveai/orsus-experimental-client-ui-environment-view/client/EnvironmentTab
 */

import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Button, SegmentedControl } from '@moonweaveai/orsus-client-ui-primitives'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@moonweaveai/orsus-client-ui-slots'
import type {} from '@moonweaveai/orsus-client-ui-sidebar-right/client'
import type { ExecutionTargetSummary, ViewSurface } from '../types.ts'
import type { EnvironmentViewModel, EnvironmentViewState } from './model.ts'
import type { EnvironmentViewKey, NS } from './locales.ts'
import { ScreencastSurface } from './ScreencastSurface.tsx'
import { SshProfileModal, type EnvironmentTranslate } from './SshProfileModal.tsx'
import type { SshProfilesRemote } from './ssh-profiles.ts'
import type { VirtualCursorLabels } from './VirtualCursorOverlay.tsx'
import { VncSurface, type VncViewerFactory } from './VncSurface.tsx'
import css from './environment-view.module.css'

/** Values injected per Session into {@link EnvironmentTab}. */
export interface EnvironmentTabInjected {
  /** Commands and byte pipe of this Session's view. */
  readonly model: EnvironmentViewModel
  /** Viewer factory override for tests. */
  readonly createViewer?: VncViewerFactory | undefined
  /** Optional `sshProfiles` Remote adapter resolved from the Client context. */
  readonly sshProfiles?: SshProfilesRemote | undefined
  /** Reactive state read through `useView`. */
  readonly hooks: { readonly view: HostObservable<EnvironmentViewState> }
}

/** Props of {@link EnvironmentTab}. */
export type EnvironmentTabProps =
  & PropsRuntime<'sidebar.right.pane.tab'>
  & PropsLocale<typeof NS>
  & InjectFace<EnvironmentTabInjected>

function targetKindLabel(target: ExecutionTargetSummary, t: EnvironmentTranslate): string {
  if (target.kind === 'host') return t('targets.host')
  if (target.kind === 'ssh') return target.label || t('targets.ssh')
  return target.label || t('targets.container')
}

function targetMetaText(target: ExecutionTargetSummary): string | undefined {
  const parts: string[] = []
  if (target.latencyMs !== undefined) parts.push(`${target.latencyMs}ms`)
  if (target.cpuPercent !== undefined) parts.push(`${target.cpuPercent}%`)
  if (target.memoryMiB !== undefined) parts.push(`${target.memoryMiB}MB`)
  return parts.length > 0 ? parts.join(' · ') : undefined
}

/**
 * Render the Environment tab body and unified Execution Target Control Plane.
 * @param props - slot runtime props, locale, optional SSH profiles remote, and per-Session model.
 * @returns the control plane, toolbar, and live surface, or the empty, loading, or error state.
 */
export function EnvironmentTab(props: EnvironmentTabProps): ReactNode {
  const { model, createViewer, sshProfiles, t } = props
  const translate: EnvironmentTranslate = (key: EnvironmentViewKey, params) => t(key, params)
  const state = props.useView(value => value)
  const [sshOpen, setSshOpen] = useState(false)
  const [selectedSnapshot, setSelectedSnapshot] = useState('')

  useEffect(() => {
    model.start()
    return () => { model.dispose() }
  }, [model])

  const controlPlane = state.controlPlane
  const snapshots = controlPlane?.snapshots ?? []
  useEffect(() => {
    if (snapshots.length > 0 && !snapshots.some(item => item.id === selectedSnapshot)) {
      const latest = snapshots[snapshots.length - 1]
      if (latest !== undefined) setSelectedSnapshot(latest.id)
    }
  }, [snapshots, selectedSnapshot])

  const cursorLabels = useMemo<VirtualCursorLabels>(() => ({
    ariaLabel: t('cursor.aria'),
    status: {
      thinking: t('cursor.thinking'),
      clicking: t('cursor.clicking'),
      typing: t('cursor.typing'),
      scrolling: t('cursor.scrolling'),
      dragging: t('cursor.dragging'),
      hovering: t('cursor.hovering'),
      idle: t('cursor.idle'),
    },
  }), [t])

  const environment = state.status?.environment ?? null
  const surfaces = environment?.surfaces ?? []
  const { controlling } = state
  const takenOver = state.takeover !== null
  const connected = state.connection === 'live' || state.connection === 'waiting'
  const failed = state.connection === 'failed' || state.connection === 'ended'
  const activeTarget = controlPlane?.targets.find(target => target.active)
  const showContainerBar = activeTarget?.kind === 'container'
  const showDockerBanner = controlPlane !== undefined && !controlPlane.dockerRunning

  if (state.phase === 'loading') return <Empty title={t('loading')} loading />
  if (state.phase === 'error') {
    return (
      <Empty
        title={t('error.status')}
        action={<Button size="sm" variant="ghost" onClick={() => { model.reload() }}>{t('action.retry')}</Button>}
      />
    )
  }

  const returnError = state.notice === 'return-log-failed' ? t('error.returnLog')
    : state.notice === 'input-release-failed' ? t('error.inputRelease') : undefined

  const controlPlaneStrip = controlPlane === undefined ? null : (
    <div className={css.controlPlane} data-control-plane="">
      <div className={css.targetRow} role="group" aria-label={t('targets.label')}>
        {controlPlane.targets.map((target) => {
          const meta = targetMetaText(target)
          return (
            <button
              key={target.id}
              type="button"
              className={css.targetChip}
              data-target-id={target.id}
              data-target-kind={target.kind}
              data-active={target.active ? '' : undefined}
              data-health={target.health}
              disabled={state.controlBusy || target.active}
              onClick={() => { void model.switchTarget(target.id) }}
            >
              <span className={css.targetDot} aria-hidden="true" />
              <span className={css.targetName}>{targetKindLabel(target, translate)}</span>
              {meta !== undefined && <span className={css.targetMeta}>{meta}</span>}
            </button>
          )
        })}
        <Button
          size="sm"
          variant="ghost"
          className={css.sshTrigger}
          onClick={() => { setSshOpen(true) }}
        >
          {t('targets.manageSsh')}
        </Button>
      </div>
      {showDockerBanner && (
        <p className={css.dockerBanner} role="status" data-docker-banner="">
          {t('targets.dockerMissing')}
        </p>
      )}
      {showContainerBar && (
        <div className={css.containerBar} data-container-controls="">
          <Button
            size="sm"
            variant="ghost"
            disabled={state.controlBusy}
            onClick={() => { void model.runContainerAction('start') }}
          >
            {t('container.start')}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={state.controlBusy}
            onClick={() => { void model.runContainerAction('stop') }}
          >
            {t('container.stop')}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={state.controlBusy}
            onClick={() => { void model.runContainerAction('snapshot') }}
          >
            {t('container.snapshot')}
          </Button>
          {snapshots.length > 0 && (
            <>
              <select
                className={css.snapshotSelect}
                aria-label={t('container.snapshotsLabel')}
                value={selectedSnapshot}
                onChange={(event) => { setSelectedSnapshot(event.target.value) }}
              >
                {snapshots.map(snap => (
                  <option key={snap.id} value={snap.id}>{snap.label}</option>
                ))}
              </select>
              <Button
                size="sm"
                variant="ghost"
                disabled={state.controlBusy || selectedSnapshot === ''}
                onClick={() => { void model.runContainerAction('restore', { snapshotId: selectedSnapshot }) }}
              >
                {t('container.restore')}
              </Button>
            </>
          )}
          <Button
            size="sm"
            variant="ghost"
            disabled={state.controlBusy}
            onClick={() => { void model.runContainerAction('reset') }}
          >
            {t('container.reset')}
          </Button>
        </div>
      )}
    </div>
  )

  if (environment === null || surfaces.length === 0) {
    const emptyBody = environment === null ? t('empty.body') : t('noDisplay.body')
    const body = returnError ?? (state.notice === 'takeover-failed' ? t('error.takeover') : emptyBody)
    if (controlPlaneStrip === null) {
      return (
        <Empty
          title={environment === null ? t('empty.title') : t('noDisplay.title')}
          body={body}
          action={takenOver ? (
            <Button size="sm" variant="ghost" disabled={state.busy} onClick={() => { void model.giveBack() }}>
              {t('action.return')}
            </Button>
          ) : undefined}
        />
      )
    }
    return (
      <section className={css.tab} data-environment-view="">
        {controlPlaneStrip}
        <Empty
          title={environment === null ? t('empty.title') : t('noDisplay.title')}
          body={body}
          action={takenOver ? (
            <Button size="sm" variant="ghost" disabled={state.busy} onClick={() => { void model.giveBack() }}>
              {t('action.return')}
            </Button>
          ) : undefined}
        />
        <SshProfileModal
          open={sshOpen}
          onClose={() => { setSshOpen(false) }}
          sshProfiles={sshProfiles}
          onChanged={() => { void model.refreshControlPlane() }}
          t={translate}
        />
      </section>
    )
  }

  const notice = state.notice === 'refused' ? t('notice.refused')
    : state.notice === 'takeover-failed' ? t('error.takeover')
      : state.notice === 'takeover-active' ? t('error.takeoverActive')
        : state.notice === 'switch-failed' ? t('targets.switchFailed')
          : state.notice === 'container-failed' ? t('container.actionFailed')
            : state.notice === 'pause-failed' ? t('pause.failed')
              : returnError ?? (controlling ? t('notice.paused') : undefined)
  const connection = state.connection === 'connecting' ? t('connection.connecting')
    : state.connection === 'waiting' ? t('connection.waiting')
      : state.connection === 'ended' ? t('connection.ended')
        : state.connection === 'failed' ? t('connection.failed')
          : state.connection === 'unavailable' ? t('connection.unavailable') : undefined
  const label = t(state.surface === 'browser' ? 'screen.browser' : 'screen.desktop')
  const telemetry = controlPlane?.cuaTelemetry

  return (
    <section className={css.tab} data-environment-view="" data-controlling={controlling ? '' : undefined}>
      {controlPlaneStrip}
      <header className={css.toolbar}>
        {surfaces.length > 1 && (
          <SegmentedControl<ViewSurface>
            id="environment-surface" className={css.surfaces} label={t('surface.label')} value={state.surface} disabled={takenOver}
            options={surfaces.map(value => ({ value, label: t(value === 'browser' ? 'surface.browser' : 'surface.desktop') }))}
            onChange={(next) => { model.select(next) }}
          />
        )}
        <span className={css.control} role="status" data-state={takenOver || state.paused ? 'human' : 'agent'}>
          <span className={css.dot} aria-hidden="true" />
          {t(
            controlling ? 'control.human'
              : takenOver ? 'control.paused'
                : state.paused ? 'control.standalonePaused'
                  : 'control.agent',
          )}
        </span>
        {telemetry !== undefined && (
          <span
            className={css.telemetryPill}
            aria-label={t('telemetry.label')}
            data-cua-telemetry=""
          >
            {t('telemetry.summary', {
              l0: telemetry.l0Hits,
              l1: telemetry.l1Hits,
              l2: telemetry.l2Fallbacks,
              skills: telemetry.compiledSkillsCount,
            })}
          </span>
        )}
        {(controlPlane !== undefined || state.paused) && (
          <Button
            className={css.pauseToggle}
            size="sm"
            variant={state.paused ? 'primary' : 'outline'}
            aria-pressed={state.paused}
            disabled={state.controlBusy}
            onClick={() => { void model.togglePause() }}
          >
            {t(state.paused ? 'action.resume' : 'action.pause')}
          </Button>
        )}
        {state.takeover?.claimable === true && (
          <Button size="sm" variant="primary" disabled={state.busy || !connected || state.takeover.surface !== state.surface}
            onClick={() => { void model.takeOver() }}
          >
            {t('action.takeover')}
          </Button>
        )}
        <Button
          className={css.toggle} size="sm" variant={takenOver ? 'outline' : 'primary'} aria-pressed={takenOver}
          disabled={state.busy || (!takenOver && !connected)}
          onClick={() => { void (takenOver ? model.giveBack() : model.takeOver()) }}
        >
          {t(takenOver ? 'action.return' : 'action.takeover')}
        </Button>
      </header>
      {notice !== undefined && <p className={css.notice} role="status">{notice}</p>}
      <div className={css.stage}>
        {state.surface === 'browser' || state.vnc === undefined
          ? (
            <ScreencastSurface
              screen={state.screen} label={label} controlling={controlling}
              cursor={state.cursor} cursorLabels={cursorLabels}
              send={(input) => { model.send(input) }} blocked={() => { model.blocked() }}
            />
          )
          : (
            <VncSurface
              pipe={state.vnc} label={label} controlling={controlling} createViewer={createViewer}
              cursor={state.cursor} cursorLabels={cursorLabels}
              onReady={() => { model.desktopReady() }} onFailed={() => { model.desktopFailed() }}
            />
          )}
        {(connection !== undefined && !(state.connection === 'waiting' && state.screen !== undefined)) && (
          <div className={css.overlay}>
            <p>{connection}</p>
            {failed && <Button size="sm" variant="ghost" onClick={() => { model.reconnect() }}>{t('action.reconnect')}</Button>}
          </div>
        )}
      </div>
      <SshProfileModal
        open={sshOpen}
        onClose={() => { setSshOpen(false) }}
        sshProfiles={sshProfiles}
        onChanged={() => { void model.refreshControlPlane() }}
        t={translate}
      />
    </section>
  )
}

/** Centered state with a title, optional body and action. */
function Empty({ title, body, action, loading }: { title: string; body?: string; action?: ReactNode; loading?: boolean }): ReactNode {
  return (
    <div className={css.empty} role="status" aria-busy={loading === true ? true : undefined}>
      <p className={css.emptyTitle}>{title}</p>
      {body !== undefined && <p className={css.emptyBody}>{body}</p>}
      {action}
    </div>
  )
}
