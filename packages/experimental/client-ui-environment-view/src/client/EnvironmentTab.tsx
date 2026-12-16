/**
 * The Environment tab: clean Img-45 browser/desktop split-pane chrome with overflow `[...]` menu
 * (`Pause`/`Resume`, `Close <Agent>'s Browser`, `Advanced >` target switcher, container snapshot/restore/reset,
 * and SSH Profile Manager modal), live noVNC/CDP stream with Virtual Cursor overlay, and sleek bottom control bar.
 * @module @moonweaveai/orsus-experimental-client-ui-environment-view/client/EnvironmentTab
 */

import { useCallback, useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react'
import {
  ArrowLeft, ArrowRight, Camera, ChevronRight, FolderOpen, Globe, History, Maximize2, Minimize2, Monitor, MoreHorizontal,
  Plus, RotateCw, ShieldAlert, Sparkles, Terminal, X,
} from 'lucide-react'
import { Button, MenuSurface, SegmentedControl } from '@moonweaveai/orsus-client-ui-primitives'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@moonweaveai/orsus-client-ui-slots'
import type {} from '@moonweaveai/orsus-client-ui-sidebar-right/client'
import type { ExecutionTargetSummary, ViewSurface } from '../types.ts'
import { DeskStrip } from './DeskStrip.tsx'
import { DockChip } from './DockChip.tsx'
import { MIN_CONVERSATION_COLUMN_PX } from './dock-layout.ts'
import type { EnvironmentViewModel, EnvironmentViewState } from './model.ts'
import type { EnvironmentViewKey, NS } from './locales.ts'
import { ScreencastSurface } from './ScreencastSurface.tsx'
import { SignInHandoffBanner } from './SignInHandoffBanner.tsx'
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
  /** Optional display name of the owning Agent shown in the browser header and control bar. */
  readonly agentName?: string | undefined
  /** Optional callback to expand/maximize the split pane. */
  readonly onExpand?: (() => void) | undefined
  /** Optional callback notifying the layout controller when the Computer Dock toggles expanded width (`~70%` / reset). */
  readonly onSetDockExpanded?: ((expanded: boolean) => void) | undefined
  /** Optional callback to close the split pane tab. */
  readonly onClose?: (() => void) | undefined
  /** Optional callback opening another right-sidebar tab (`terminal` or `files`) from the workstation dock. */
  readonly onOpenSidebarTab?: ((kind: 'terminal' | 'files') => void) | undefined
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
 * Render the Environment tab body with clean split-pane chrome, overflow `[...]` menu,
 * live viewport with Virtual Cursor overlay, and bottom ownership control bar.
 * @param props - slot runtime props, locale, optional SSH profiles remote, and per-Session model.
 * @returns the live browser/desktop view or the empty, loading, or error state.
 */
export function EnvironmentTab(props: EnvironmentTabProps): ReactNode {
  const {
    model, createViewer, sshProfiles, agentName: injectedAgentName,
    onExpand, onSetDockExpanded, onClose, onOpenSidebarTab, t,
  } = props
  const translate = useCallback<EnvironmentTranslate>((key: EnvironmentViewKey, params) => t(key, params), [t])
  const state = props.useView(value => value)
  const [sshOpen, setSshOpen] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [advancedOpen, setAdvancedOpen] = useState(false)
  const [selectedSnapshot, setSelectedSnapshot] = useState('')
  const [urlDraft, setUrlDraft] = useState('')
  const [urlEditing, setUrlEditing] = useState(false)

  useEffect(() => model.retain(), [model])

  const browserMetaUrl = state.browserMeta?.url ?? ''
  useEffect(() => {
    if (!urlEditing) setUrlDraft(browserMetaUrl)
  }, [browserMetaUrl, urlEditing])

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

  const displayAgentName = injectedAgentName ?? state.cursor?.agentName ?? t('agent.defaultName')
  const environment = state.status?.environment ?? null
  const surfaces = environment?.surfaces ?? []
  const { controlling } = state
  const takenOver = state.takeover !== null
  const connected = state.connection === 'live' || state.connection === 'waiting'
  const failed = state.connection === 'failed' || state.connection === 'ended'
  const activeTarget = controlPlane?.targets.find(target => target.active)
  const showContainerControls = activeTarget?.kind === 'container'
  const showDockerBanner = controlPlane !== undefined && !controlPlane.dockerRunning
  const desksSnapshot = state.desks
  const activeDeskId = state.activeDeskId ?? desksSnapshot?.activeDeskId ?? 'mine'
  const activeDesk = desksSnapshot?.desks.find(item => item.id === activeDeskId)
  const viewingThisComputer = state.surface === 'desktop'
    && (activeDesk?.place === 'mine' || (activeDesk === undefined && environment?.provider === 'host'))

  const handleExpandClick = (): void => {
    if (viewingThisComputer) {
      void model.openFullScreen()
      return
    }
    if (state.dockSize === 'expanded') {
      model.setDockSize('docked')
      onSetDockExpanded?.(false)
    } else {
      model.setDockSize('expanded')
      onSetDockExpanded?.(true)
      onExpand?.()
    }
  }

  const handleCollapseChipClick = (): void => {
    model.setDockSize('chip')
    onSetDockExpanded?.(false)
    onClose?.()
  }

  const trustFooterText = activeDesk?.place === 'mine' || viewingThisComputer
    ? t('dock.foot.mine')
    : activeDesk?.place === 'own'
      ? t('dock.foot.own', { agent: activeDesk.agentName ?? displayAgentName })
      : activeDesk?.place === 'tab' || state.surface === 'browser'
        ? t('dock.foot.tab')
        : t('dock.foot.own', { agent: displayAgentName })

  const renderRecordedStepBanner = (): ReactNode => {
    const step = state.focusedStepFrame
    if (step === null) return null
    return (
      <div className={css.recordedStepShell} role="region" aria-label={t('dock.recordedStep.label')} data-recorded-step-banner="">
        <div className={css.recordedStepHead}>
          <div className={css.recordedStepMeta}>
            <span className={css.recordedStepTag}>{t('dock.recordedStep.label')}</span>
            <span className={css.recordedStepCaption}>{step.caption}</span>
          </div>
          <Button
            size="sm"
            variant="ghost"
            data-recorded-step-back=""
            onClick={() => { model.clearFocusedStepFrame() }}
          >
            {t('dock.recordedStep.backToLive')}
          </Button>
        </div>
        {step.imageSrc !== undefined && (
          <div className={css.recordedStepPreview}>
            <img className={css.recordedStepImage} src={step.imageSrc} alt={step.caption} />
          </div>
        )}
      </div>
    )
  }

  const renderThisComputerCard = (): ReactNode => (
    <div className={css.thisComputerCard} role="region" aria-label={t('dock.thisComputer.emptyTitle')} data-this-computer-card="">
      <Monitor size={24} className={css.thisComputerIcon} aria-hidden="true" />
      <p className={css.emptyTitle}>{t('dock.thisComputer.emptyTitle')}</p>
      <p className={css.emptyBody}>{t('dock.thisComputer.emptyBody')}</p>
      <Button
        size="sm"
        variant="primary"
        disabled={state.deskBusy}
        data-this-computer-open=""
        onClick={() => { void model.openFullScreen() }}
      >
        {t('dock.thisComputer.openCta')}
      </Button>
    </div>
  )

  const renderTrustFooter = (): ReactNode => (
    <div className={css.dockTrustFoot} data-dock-trust-foot="">
      {trustFooterText}
    </div>
  )

  if (state.dockSize === 'chip') {
    return (
      <div
        className={css.chipContainer}
        data-environment-view=""
        data-dock-size="chip"
        data-min-conversation-px={MIN_CONVERSATION_COLUMN_PX}
      >
        <DockChip
          activeDesk={activeDesk}
          signIn={state.signIn}
          thumbnail={activeDesk === undefined ? undefined : state.thumbnails[activeDesk.id] ?? activeDesk.thumbnail}
          onOpenDock={() => { model.setDockSize('docked') }}
          t={translate}
        />
      </div>
    )
  }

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

  const renderAdvancedPanel = (): ReactNode => {
    if (controlPlane === undefined && sshProfiles === undefined) return null
    return (
      <div className={css.advancedPanel} data-advanced-panel="">
        {controlPlane !== undefined && (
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
          </div>
        )}
        {showContainerControls && (
          <div className={css.containerBar} data-container-controls="">
            <Button size="sm" variant="ghost" disabled={state.controlBusy} onClick={() => { void model.runContainerAction('start') }}>
              {t('container.start')}
            </Button>
            <Button size="sm" variant="ghost" disabled={state.controlBusy} onClick={() => { void model.runContainerAction('stop') }}>
              {t('container.stop')}
            </Button>
            <Button size="sm" variant="ghost" disabled={state.controlBusy} onClick={() => { void model.runContainerAction('snapshot') }}>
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
            <Button size="sm" variant="ghost" disabled={state.controlBusy} onClick={() => { void model.runContainerAction('reset') }}>
              {t('container.reset')}
            </Button>
          </div>
        )}
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            setMenuOpen(false)
            setAdvancedOpen(false)
            setSshOpen(true)
          }}
        >
          {t('targets.manageSsh')}
        </Button>
      </div>
    )
  }

  const renderOverflowMenu = (): ReactNode => (
    <div className={css.headerActions}>
      <div className={css.menuWrap}>
        <Button
          size="sm"
          variant="ghost"
          aria-label={t('header.moreActions')}
          aria-expanded={menuOpen}
          data-environment-menu-trigger=""
          onClick={() => {
            setMenuOpen(prev => !prev)
            if (menuOpen) setAdvancedOpen(false)
          }}
        >
          <MoreHorizontal size={15} aria-hidden="true" />
        </Button>
        {menuOpen && (
          <MenuSurface className={css.menuPopover} role="menu" compact data-environment-menu="">
            {(controlPlane !== undefined || state.paused) && (
              <button
                type="button"
                role="menuitem"
                className={css.menuItem}
                aria-pressed={state.paused}
                disabled={state.controlBusy}
                onClick={() => { void model.togglePause() }}
              >
                <span>{t(state.paused ? 'action.resume' : 'action.pause')}</span>
              </button>
            )}
            {environment !== null && surfaces.length > 0 && (
              <button
                type="button"
                role="menuitem"
                className={css.menuItem}
                onClick={() => {
                  setMenuOpen(false)
                  if (onClose !== undefined) onClose()
                  else model.dispose()
                }}
              >
                <span>{t('header.closeBrowser', { agent: displayAgentName })}</span>
              </button>
            )}
            {(controlPlane !== undefined || sshProfiles !== undefined) && (
              <button
                type="button"
                role="menuitem"
                className={css.menuItem}
                aria-expanded={advancedOpen}
                data-environment-advanced-trigger=""
                onClick={() => { setAdvancedOpen(prev => !prev) }}
              >
                <span>{t('header.advanced')}</span>
                <ChevronRight size={14} aria-hidden="true" />
              </button>
            )}
            {advancedOpen && renderAdvancedPanel()}
          </MenuSurface>
        )}
      </div>
      {(desksSnapshot !== undefined || onExpand !== undefined) && (
        <>
          {desksSnapshot !== undefined && (
            <Button
              size="sm"
              variant="ghost"
              aria-label={t('dockSize.collapse')}
              data-dock-collapse-chip=""
              onClick={handleCollapseChipClick}
            >
              <Minimize2 size={14} aria-hidden="true" />
            </Button>
          )}
          <Button
            size="sm"
            variant="ghost"
            aria-label={
              viewingThisComputer
                ? t('dockSize.openFullScreen')
                : state.dockSize === 'expanded'
                  ? t('dockSize.backToSidePanel')
                  : t('header.expand')
            }
            data-dock-expand=""
            onClick={handleExpandClick}
          >
            {state.dockSize === 'expanded' && !viewingThisComputer
              ? <Minimize2 size={14} aria-hidden="true" />
              : <Maximize2 size={14} aria-hidden="true" />}
          </Button>
        </>
      )}
      {onClose !== undefined && (
        <Button size="sm" variant="ghost" aria-label={t('header.close')} onClick={onClose}>
          <X size={14} aria-hidden="true" />
        </Button>
      )}
    </div>
  )

  const handleConnectSshProfile = async (profileId: string): Promise<void> => {
    if (sshProfiles?.bindSession !== undefined) {
      await sshProfiles.bindSession(props.sessionId, profileId)
      await model.refreshControlPlane()
      model.reload()
      return
    }
    await model.switchTarget(`ssh:${profileId}`)
  }

  if (environment === null || surfaces.length === 0) {
    const emptyBody = environment === null ? t('empty.body') : t('noDisplay.body')
    const body = returnError ?? (state.notice === 'takeover-failed' ? t('error.takeover') : emptyBody)
    if (controlPlane === undefined && sshProfiles === undefined && desksSnapshot === undefined) {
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
      <section
        className={css.tab}
        data-environment-view=""
        data-dock-size={state.dockSize}
        data-min-conversation-px={MIN_CONVERSATION_COLUMN_PX}
      >
        <header className={css.toolbar}>
          <span className={css.headerTitle}>
            <Globe size={14} className={css.headerIcon} aria-hidden="true" />
            <span>{t('header.agentBrowser', { agent: displayAgentName })}</span>
          </span>
          {renderOverflowMenu()}
        </header>
        {desksSnapshot !== undefined && (
          <DeskStrip
            snapshot={desksSnapshot}
            activeDeskId={activeDeskId}
            dockSize={state.dockSize}
            visible
            thumbnails={state.thumbnails}
            busy={state.deskBusy}
            error={state.deskError}
            onSelectDesk={(deskId) => { model.selectDesk(deskId) }}
            onPollThumbnails={ids => model.refreshVisibleThumbnails(ids)}
            onLifecycleAction={req => model.runDeskLifecycle(req)}
            onReprobeRuntime={() => model.reprobeContainerRuntime()}
            t={translate}
          />
        )}
        {state.signIn?.active === true && (
          <SignInHandoffBanner
            signIn={state.signIn}
            busy={state.deskBusy}
            onHandBack={() => model.handBackBrowserTabSignIn()}
            onDockBoundsChange={(bounds) => { void model.updateBrowserTabSignInBounds(bounds) }}
            t={translate}
          />
        )}
        {showDockerBanner && (
          <p className={css.dockerBanner} role="status" data-docker-banner="">
            {t('targets.dockerMissing')}
          </p>
        )}
        {renderRecordedStepBanner()}
        {viewingThisComputer ? (
          renderThisComputerCard()
        ) : (
          <Empty
            title={environment === null ? t('empty.title') : t('noDisplay.title')}
            body={body}
            action={takenOver ? (
              <Button size="sm" variant="ghost" disabled={state.busy} onClick={() => { void model.giveBack() }}>
                {t('action.return')}
              </Button>
            ) : undefined}
          />
        )}
        {desksSnapshot !== undefined && renderTrustFooter()}
        <SshProfileModal
          open={sshOpen}
          onClose={() => { setSshOpen(false) }}
          sshProfiles={sshProfiles}
          onChanged={() => { void model.refreshControlPlane() }}
          onConnectProfile={handleConnectSshProfile}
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
  const claimableTakeover = state.takeover?.claimable === true && !controlling ? state.takeover : undefined
  const activeStepIn = state.stepIn?.active === true ? state.stepIn : undefined
  const stepInActive = activeStepIn !== undefined
  const controlGlow: 'agent' | 'step-in' | 'human' | 'paused' = stepInActive
    ? 'step-in'
    : controlling
      ? 'human'
      : (takenOver || state.paused)
        ? 'paused'
        : 'agent'
  const cuaSurfaceBadgeKey: EnvironmentViewKey = state.surface === 'browser'
    ? 'cuaSurface.browser'
    : environment.provider === 'host'
      ? 'cuaSurface.hostDesktop'
      : 'cuaSurface.containerDesktop'
  const browserMeta = state.browserMeta
  const tabs = browserMeta?.tabs ?? []
  const telemetry = controlPlane?.cuaTelemetry
  const routineNotice = state.routineResult?.kind === 'compiled'
    ? t('dock.routineCompiled', { name: state.routineResult.skillName ?? '', steps: state.routineResult.stepCount ?? 0 })
    : state.routineResult?.kind === 'empty'
      ? t('dock.routineEmpty')
      : state.routineResult?.kind === 'failed'
        ? t('dock.routineFailed')
        : undefined

  const handleOmniboxSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault()
    const target = urlDraft.trim()
    if (target === '') return
    model.navigate(target)
  }

  const hostDesktopNotice = state.hostDesktopStatus?.code === 'HOST_SCREEN_PERMISSION_REQUIRED'
    ? t('dockSize.hostPermissionRequired')
    : state.hostDesktopStatus?.code === 'HOST_SCREEN_UNAVAILABLE'
      ? t('dockSize.hostUnavailable')
      : undefined

  return (
    <section
      className={css.tab}
      data-environment-view=""
      data-dock-size={state.dockSize}
      data-min-conversation-px={MIN_CONVERSATION_COLUMN_PX}
      data-controlling={controlling ? '' : undefined}
    >
      <header className={css.toolbar} data-environment-header="">
        <span className={css.headerTitle}>
          {state.surface === 'browser'
            ? <Globe size={14} className={css.headerIcon} aria-hidden="true" />
            : <Monitor size={14} className={css.headerIcon} aria-hidden="true" />}
          <span>{t(state.surface === 'browser' ? 'header.agentBrowser' : 'header.agentDesktop', { agent: displayAgentName })}</span>
        </span>
        <span className={css.cuaSurfaceBadge} data-cua-surface-badge="" data-surface-mode={cuaSurfaceBadgeKey}>
          {t(cuaSurfaceBadgeKey)}
        </span>
        {surfaces.length > 1 && (
          <SegmentedControl<ViewSurface>
            id="environment-surface" className={css.surfaces} label={t('surface.label')} value={state.surface} disabled={takenOver}
            options={surfaces.map(value => ({ value, label: t(value === 'browser' ? 'surface.browser' : 'surface.desktop') }))}
            onChange={(next) => { model.select(next) }}
          />
        )}
        {renderOverflowMenu()}
      </header>
      {desksSnapshot !== undefined && (
        <DeskStrip
          snapshot={desksSnapshot}
          activeDeskId={activeDeskId}
          dockSize={state.dockSize}
          visible
          thumbnails={state.thumbnails}
          busy={state.deskBusy}
          error={state.deskError}
          onSelectDesk={(deskId) => { model.selectDesk(deskId) }}
          onPollThumbnails={ids => model.refreshVisibleThumbnails(ids)}
          onLifecycleAction={req => model.runDeskLifecycle(req)}
          onReprobeRuntime={() => model.reprobeContainerRuntime()}
          t={translate}
        />
      )}
      {state.signIn?.active === true && (
        <SignInHandoffBanner
          signIn={state.signIn}
          busy={state.deskBusy}
          onHandBack={() => model.handBackBrowserTabSignIn()}
          onDockBoundsChange={(bounds) => { void model.updateBrowserTabSignInBounds(bounds) }}
          t={translate}
        />
      )}
      {hostDesktopNotice !== undefined && (
        <p className={css.notice} role="status" data-host-desktop-status={state.hostDesktopStatus?.code}>
          {hostDesktopNotice}
        </p>
      )}
      <div className={css.workstationDock} role="toolbar" aria-label={t('dock.aria')} data-workstation-dock="">
        <div className={css.dockModes}>
          <button
            type="button"
            className={css.dockModeBtn}
            aria-pressed={state.surface === 'browser'}
            disabled={!surfaces.includes('browser') || takenOver}
            data-dock-mode="browser"
            onClick={() => { model.select('browser') }}
          >
            <Globe size={12} aria-hidden="true" />
            <span>{t('surface.browser')}</span>
          </button>
          <button
            type="button"
            className={css.dockModeBtn}
            aria-pressed={state.surface === 'desktop'}
            disabled={!surfaces.includes('desktop') || takenOver}
            data-dock-mode="desktop"
            onClick={() => { model.select('desktop') }}
          >
            <Monitor size={12} aria-hidden="true" />
            <span>{t('surface.desktop')}</span>
          </button>
          {onOpenSidebarTab !== undefined && (
            <>
              <button
                type="button"
                className={css.dockModeBtn}
                data-dock-mode="terminal"
                onClick={() => { onOpenSidebarTab('terminal') }}
              >
                <Terminal size={12} aria-hidden="true" />
                <span>{t('surface.terminal')}</span>
              </button>
              <button
                type="button"
                className={css.dockModeBtn}
                data-dock-mode="files"
                onClick={() => { onOpenSidebarTab('files') }}
              >
                <FolderOpen size={12} aria-hidden="true" />
                <span>{t('surface.files')}</span>
              </button>
            </>
          )}
        </div>
        <div className={css.dockRight}>
          {telemetry !== undefined && (
            <span className={css.zeroTokenBadge} data-zero-token-badge="">
              {t('telemetry.zeroToken', { pct: Math.round(telemetry.zeroTokenRatio * 100) })}
            </span>
          )}
          {showContainerControls && (
            <>
              <button
                type="button"
                className={css.dockActionBtn}
                disabled={state.controlBusy}
                aria-label={t('dock.quickSnapshot')}
                title={t('dock.quickSnapshot')}
                data-quick-snapshot=""
                onClick={() => { void model.runContainerAction('snapshot') }}
              >
                <Camera size={12} aria-hidden="true" />
                <span>{t('dock.quickSnapshot')}</span>
              </button>
              {snapshots.length > 0 && (
                <button
                  type="button"
                  className={css.dockActionBtn}
                  disabled={state.controlBusy || selectedSnapshot === ''}
                  aria-label={t('dock.quickRestore')}
                  title={t('dock.quickRestore')}
                  data-quick-restore=""
                  onClick={() => { void model.runContainerAction('restore', { snapshotId: selectedSnapshot }) }}
                >
                  <History size={12} aria-hidden="true" />
                  <span>{t('dock.quickRestore')}</span>
                </button>
              )}
            </>
          )}
          {controlPlane !== undefined && (
            <button
              type="button"
              className={css.dockActionBtn}
              disabled={state.controlBusy}
              data-compile-routine=""
              onClick={() => { void model.compileRoutine() }}
            >
              <Sparkles size={12} aria-hidden="true" />
              <span>{t(state.controlBusy ? 'dock.compilingRoutine' : 'dock.compileRoutine')}</span>
            </button>
          )}
        </div>
      </div>
      {state.surface === 'browser' && (
        <div className={css.omniboxWrap} role="region" aria-label={t('omnibox.aria')} data-browser-omnibox="">
          <div className={css.omniboxRow}>
            <button
              type="button"
              className={css.omniboxNavBtn}
              aria-label={t('omnibox.back')}
              disabled={!connected || browserMeta?.canGoBack !== true}
              onClick={() => { model.browserNav('back') }}
            >
              <ArrowLeft size={13} aria-hidden="true" />
            </button>
            <button
              type="button"
              className={css.omniboxNavBtn}
              aria-label={t('omnibox.forward')}
              disabled={!connected || browserMeta?.canGoForward !== true}
              onClick={() => { model.browserNav('forward') }}
            >
              <ArrowRight size={13} aria-hidden="true" />
            </button>
            <button
              type="button"
              className={css.omniboxNavBtn}
              aria-label={t('omnibox.reload')}
              disabled={!connected}
              onClick={() => { model.browserNav('reload') }}
            >
              <RotateCw size={13} aria-hidden="true" />
            </button>
            <form className={css.omniboxForm} onSubmit={handleOmniboxSubmit}>
              <input
                type="text"
                className={css.omniboxInput}
                aria-label={t('omnibox.urlLabel')}
                placeholder={browserMeta?.title ? browserMeta.title : t('omnibox.urlPlaceholder')}
                value={urlDraft}
                onFocus={() => { setUrlEditing(true) }}
                onBlur={() => { setUrlEditing(false) }}
                onChange={(event) => { setUrlDraft(event.target.value) }}
              />
            </form>
            <button
              type="button"
              className={css.omniboxNavBtn}
              aria-label={t('omnibox.newTab')}
              disabled={!connected}
              onClick={() => { model.browserNav('new-tab') }}
            >
              <Plus size={13} aria-hidden="true" />
            </button>
          </div>
          {tabs.length > 1 && (
            <div className={css.omniboxTabs} role="group" aria-label={t('omnibox.tabsLabel')} data-omnibox-tabs="">
              {tabs.map(tab => (
                <button
                  key={tab.targetId}
                  type="button"
                  className={css.omniboxTabPill}
                  data-active={tab.active ? '' : undefined}
                  aria-pressed={tab.active}
                  title={tab.url || tab.title}
                  onClick={() => { model.selectTab(tab.targetId) }}
                >
                  <span className={css.omniboxTabTitle}>{tab.title || tab.url || t('omnibox.untitledTab')}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}
      {showDockerBanner && (
        <p className={css.dockerBanner} role="status" data-docker-banner="">
          {t('targets.dockerMissing')}
        </p>
      )}
      {routineNotice !== undefined && <p className={css.notice} role="status" data-routine-status="">{routineNotice}</p>}
      {notice !== undefined && <p className={css.notice} role="status">{notice}</p>}
      {renderRecordedStepBanner()}
      <div className={css.stage} data-control-glow={controlGlow}>
        {viewingThisComputer && state.screen === undefined && state.connection !== 'live'
          ? renderThisComputerCard()
          : state.surface === 'browser' || state.vnc === undefined
            ? (
              <ScreencastSurface
                screen={state.screen} label={label} controlling={controlling}
                autoStepIn={connected && (state.takeover === null || state.takeover.claimable === true)}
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
        {activeStepIn !== undefined && (
          <div className={css.stepInBanner} role="region" aria-label={t('stepIn.aria')} data-step-in-banner="">
            <div className={css.stepInLead}>
              <ShieldAlert size={15} className={css.stepInIcon} aria-hidden="true" />
              <div className={css.stepInCopy}>
                <strong className={css.stepInTitle}>{t('stepIn.title')}</strong>
                <p className={css.stepInReason}>{activeStepIn.reason ?? t('stepIn.defaultReason')}</p>
              </div>
            </div>
            <div className={css.stepInActions}>
              {!controlling ? (
                <Button
                  size="sm"
                  variant="primary"
                  disabled={state.busy || !connected}
                  data-step-in-takeover=""
                  onClick={() => { void model.takeOver() }}
                >
                  {t('stepIn.takeOver')}
                </Button>
              ) : (
                <Button
                  size="sm"
                  variant="primary"
                  disabled={state.busy}
                  data-step-in-complete=""
                  onClick={() => { void model.giveBack() }}
                >
                  {t('stepIn.complete')}
                </Button>
              )}
            </div>
          </div>
        )}
        {(connection !== undefined && !(state.connection === 'waiting' && state.screen !== undefined)
          && !(viewingThisComputer && state.screen === undefined && state.connection !== 'live')) && (
          <div className={css.overlay}>
            <p>{connection}</p>
            {failed && <Button size="sm" variant="ghost" onClick={() => { model.reconnect() }}>{t('action.reconnect')}</Button>}
          </div>
        )}
      </div>
      {desksSnapshot !== undefined && renderTrustFooter()}
      <footer className={css.controlBar} data-environment-control-bar="">
        <span className={css.control} role="status" data-state={takenOver || state.paused ? 'human' : 'agent'}>
          <span className={css.dot} aria-hidden="true" />
          {controlling
            ? t('control.human')
            : takenOver
              ? t('control.paused')
              : state.paused
                ? t('control.standalonePaused')
                : injectedAgentName !== undefined
                  ? t('control.agentOwns', { agent: displayAgentName })
                  : t('control.agent')}
        </span>
        <div className={css.controlBarActions}>
          {claimableTakeover !== undefined && (
            <Button
              size="sm"
              variant="primary"
              disabled={state.busy || !connected || claimableTakeover.surface !== state.surface}
              onClick={() => { void model.takeOver() }}
            >
              {t('action.takeover')}
            </Button>
          )}
          <Button
            className={css.toggle}
            size="sm"
            variant={takenOver ? 'outline' : 'primary'}
            aria-pressed={takenOver}
            disabled={state.busy || (!takenOver && !connected)}
            onClick={() => { void (takenOver ? model.giveBack() : model.takeOver()) }}
          >
            {t(takenOver ? 'action.return' : 'action.takeover')}
          </Button>
        </div>
      </footer>
      <SshProfileModal
        open={sshOpen}
        onClose={() => { setSshOpen(false) }}
        sshProfiles={sshProfiles}
        onChanged={() => { void model.refreshControlPlane() }}
        onConnectProfile={handleConnectSshProfile}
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
