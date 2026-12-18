/** Live sidebar browser and isolated desktop. The pane owns its title and window controls. */

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react'
import {
  ArrowLeft, ArrowRight, Camera, ChevronRight, FolderOpen, Globe, History, Monitor, MoreHorizontal,
  Plus, RotateCw, ShieldAlert, Sparkles, Terminal,
} from 'lucide-react'
import { Button, MenuSurface } from '@moonweaveai/orsus-client-ui-primitives'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@moonweaveai/orsus-client-ui-slots'
import type {} from '@moonweaveai/orsus-client-ui-sidebar-right/client'
import { MAX_BROWSER_VIEWPORT_EDGE, type ExecutionTargetSummary } from '../types.ts'
import { DeskStrip } from './DeskStrip.tsx'
import { DockChip } from './DockChip.tsx'
import { MIN_CONVERSATION_COLUMN_PX } from './dock-layout.ts'
import { hasNativeSignIn, type EnvironmentViewModel, type EnvironmentViewState } from './model.ts'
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

type EnvironmentTitleProps = PropsRuntime<'sidebar.right.pane.tab.title'> & PropsLocale<typeof NS>
  & InjectFace<Pick<EnvironmentTabInjected, 'hooks'>>

/**
 * Show the active page title in the pane tab, withholding private sign-in details.
 * @param props - Session view and translator.
 * @returns The current surface icon and label.
 */
export function EnvironmentTitle({ useView, t }: EnvironmentTitleProps): ReactNode {
  const browser = useView(state => state.surface === 'browser' && !state.previewOnly)
  const title = useView(state => hasNativeSignIn(state) || state.browserMeta?.url === 'about:blank' ? '' : state.browserMeta?.title)
  return browser
    ? <><Globe size={14} aria-hidden="true" />{title || t('surface.browser')}</>
    : <><Monitor size={14} aria-hidden="true" />{t('surface.desktop')}</>
}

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
    onOpenSidebarTab, t,
  } = props
  const translate = useCallback<EnvironmentTranslate>((key: EnvironmentViewKey, params) => t(key, params), [t])
  const state = props.useView(value => value)
  const [sshOpen, setSshOpen] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [advancedOpen, setAdvancedOpen] = useState(false)
  const [selectedSnapshot, setSelectedSnapshot] = useState('')
  const stageRef = useRef<HTMLDivElement>(null)
  const [urlDraft, setUrlDraft] = useState('')
  const [urlEditing, setUrlEditing] = useState(false)
  const menuRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!menuOpen) return
    const dismiss = (): void => {
      setMenuOpen(false)
      setAdvancedOpen(false)
    }
    const outside = (event: PointerEvent): void => {
      if (event.target instanceof Element && event.target.closest('[role="dialog"], [role="alertdialog"]') !== null) return
      if (event.target instanceof Node && !menuRef.current?.contains(event.target)) dismiss()
    }
    const escape = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      event.preventDefault()
      dismiss()
      menuRef.current?.querySelector('button')?.focus()
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('keydown', escape)
    }
  }, [menuOpen])

  useEffect(() => model.retain(), [model])

  const browserMetaUrl = state.browserMeta?.url === 'about:blank' ? '' : state.browserMeta?.url ?? ''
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
  const showDockerBanner = showContainerControls && controlPlane !== undefined && !controlPlane.dockerRunning
  const desksSnapshot = useMemo(() => {
    const { desks, browserMeta, signIn } = state
    if (desks === undefined) return undefined
    const title = browserMeta?.agentTab?.active === true || signIn?.active === true ? '' : browserMeta?.title
    return {
      ...desks,
      desks: desks.desks.filter(desk => desk.place !== 'mine').map(desk =>
        desk.place === 'tab' && title !== undefined ? { ...desk, title, label: title } : desk),
    }
  }, [state.desks, state.browserMeta, state.signIn])
  const activeDeskId = state.activeDeskId ?? desksSnapshot?.activeDeskId ?? 'mine'
  const activeDesk = desksSnapshot?.desks.find(item => item.id === activeDeskId)
  const viewingThisComputer = state.previewOnly ? activeDesk?.place === 'mine'
    : state.surface === 'desktop' && environment?.provider === 'host'
  const preview = activeDesk === undefined ? undefined : state.thumbnails[activeDesk.id] ?? activeDesk.thumbnail
  const signingIn = hasNativeSignIn(state)

  const canSwitchSurface = environment?.provider !== 'host' && surfaces.length > 1 && !state.previewOnly
  const browserMeta = state.browserMeta
  const tabs = browserMeta?.tabs ?? []
  const showBrowser = state.surface === 'browser' && !state.previewOnly && !signingIn

  const fitBrowser = showBrowser && connected && browserMeta?.agentTab !== undefined
  useEffect(() => {
    const stage = stageRef.current
    if (!fitBrowser || stage === null || typeof ResizeObserver === 'undefined') return
    let update = 0
    let lastWidth = 0
    let lastHeight = 0
    const observer = new ResizeObserver(([entry]) => {
      if (entry === undefined) return
      cancelAnimationFrame(update)
      const width = Math.min(MAX_BROWSER_VIEWPORT_EDGE, Math.round(entry.contentRect.width))
      const height = Math.min(MAX_BROWSER_VIEWPORT_EDGE, Math.round(entry.contentRect.height))
      if (width < 1 || height < 1 || (width === lastWidth && height === lastHeight)) return
      update = requestAnimationFrame(() => {
        lastWidth = width
        lastHeight = height
        model.send({ type: 'viewport', width, height })
      })
    })
    observer.observe(stage)
    return () => {
      observer.disconnect()
      cancelAnimationFrame(update)
    }
  }, [model, fitBrowser])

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

  const renderDeskStrip = (): ReactNode => desksSnapshot === undefined ? null : (
    <DeskStrip
      snapshot={desksSnapshot}
      activeDeskId={activeDeskId}
      dockSize={state.dockSize}
      unified
      switchingLocked={takenOver || state.busy || state.deskBusy || signingIn}
      visible
      thumbnails={state.thumbnails}
      busy={state.deskBusy}
      error={state.deskError}
      onSelectDesk={(deskId) => {
        if (!model.selectDesk(deskId)) return
        setMenuOpen(false)
        setAdvancedOpen(false)
      }}
      onPollThumbnails={ids => model.refreshVisibleThumbnails(ids)}
      onLifecycleAction={req => model.runDeskLifecycle(req)}
      onReprobeRuntime={() => model.reprobeContainerRuntime()}
      t={translate}
    />
  )

  const renderThisComputerCard = (): ReactNode => (
    <div className={css.thisComputerCard} role="region" aria-label={t('dock.thisComputer.emptyTitle')} data-this-computer-card="">
      <div className={css.startMark}><Monitor size={28} strokeWidth={1.5} aria-hidden="true" /></div>
      <p className={css.emptyTitle}>{t('dock.thisComputer.emptyTitle')}</p>
      <p className={css.emptyBody}>{t('dock.thisComputer.emptyBody')}</p>
      <Button
        size="sm"
        variant="primary"
        disabled={state.deskBusy}
        data-this-computer-open=""
        onClick={() => { void model.openFullScreen() }}
      >
        {state.deskBusy ? t('dock.thisComputer.opening') : t('dock.thisComputer.openCta')}
      </Button>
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
          thumbnail={preview}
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

  const telemetry = controlPlane?.cuaTelemetry
  const hasActivity = telemetry !== undefined && telemetry.l0Hits + telemetry.l1Hits + telemetry.l2Fallbacks > 0
  const renderAdvancedPanel = (): ReactNode => {
    return (
      <div className={css.advancedPanel} data-advanced-panel="">
        {renderDeskStrip()}
        {renderWorkstationTools()}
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

  const menuAvailable = controlPlane !== undefined || sshProfiles !== undefined || desksSnapshot !== undefined
    || onOpenSidebarTab !== undefined || state.paused || (showBrowser && (browserMeta?.agentTab === undefined || browserMetaUrl !== ''))
  const renderOverflowMenu = (): ReactNode => !menuAvailable ? null : (
    <div className={css.headerActions}>
      <div className={css.menuWrap} ref={menuRef}>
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
            {showBrowser && browserMeta?.agentTab !== undefined && browserMetaUrl !== '' && (
              <button
                type="button"
                role="menuitem"
                className={css.menuItem}
                data-signin-begin=""
                disabled={!connected || state.deskBusy || state.busy || (takenOver && !controlling)}
                onClick={() => {
                  setMenuOpen(false)
                  const rect = stageRef.current?.getBoundingClientRect()
                  void model.beginBrowserTabSignIn(rect === undefined || rect.width <= 0 || rect.height <= 0 ? null : {
                    x: Math.round(rect.left), y: Math.round(rect.top), width: Math.round(rect.width), height: Math.round(rect.height),
                  })
                }}
              >
                {t('signIn.begin')}
              </button>
            )}
            {showBrowser && browserMeta?.agentTab === undefined && (
              <button type="button" role="menuitem" className={css.menuItem} disabled={!connected}
                onClick={() => { setMenuOpen(false); model.browserNav('new-tab') }}>
                <Plus size={14} aria-hidden="true" />{t('omnibox.newTab')}
              </button>
            )}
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
            {(controlPlane !== undefined || sshProfiles !== undefined || desksSnapshot !== undefined || onOpenSidebarTab !== undefined) && (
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
        <header className={css.toolbar}>{renderOverflowMenu()}</header>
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
              : returnError
  const failureText = state.failure === 'display' ? t('connection.display')
    : state.failure === 'runtime' ? t('connection.runtime') : t('connection.failed')
  const connection = state.connection === 'connecting' ? t('connection.connecting')
    : state.connection === 'waiting' ? t('connection.waiting')
      : state.connection === 'ended' ? t('connection.ended')
        : state.connection === 'failed' ? failureText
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
  const routineNotice = state.routineResult?.kind === 'compiled'
    ? t(state.routineResult.pendingReview ? 'dock.routinePendingReview' : 'dock.routineCompiled', {
      name: state.routineResult.skillName ?? '', steps: state.routineResult.stepCount ?? 0,
    })
    : state.routineResult?.kind === 'empty'
      ? t('dock.routineEmpty')
      : state.routineResult?.kind === 'failed'
        ? t('dock.routineFailed')
        : undefined

  function renderWorkstationTools(): ReactNode {
    if (onOpenSidebarTab === undefined && controlPlane === undefined) return null
    return (
      <div className={css.workstationDock} role="toolbar" aria-label={t('dock.aria')} data-workstation-dock="">
        <div className={css.dockModes}>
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
          {hasActivity && (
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
    )
  }

  const blankTab = showBrowser && connected && !stepInActive && !browserMeta?.canGoBack && !browserMeta?.canGoForward
    && browserMetaUrl === '' && (browserMeta !== undefined || (environment.provider === 'host' && state.screen === undefined))
  const agentBusy = state.cursor !== undefined && state.cursor.status !== 'idle'
  const showControl = !viewingThisComputer && !state.previewOnly && !signingIn && !stepInActive
    && (takenOver || state.paused || (connected && !blankTab && (environment.provider !== 'host' || agentBusy)))

  const inlineControl = showBrowser && environment.provider === 'host' && showControl && !blankTab
    && claimableTakeover === undefined && !state.paused

  const handleOmniboxSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault()
    const target = urlDraft.trim()
    if (target === '') return
    if (!connected || state.busy || state.awaitingInput) return
    setUrlEditing(false)
    model.navigate(target)
  }

  const renderAddressForm = (): ReactNode => (
    <form className={css.omniboxForm} onSubmit={handleOmniboxSubmit} data-browser-omnibox="">
      {blankTab && <Globe size={16} aria-hidden="true" />}
      <input
        type="text"
        className={css.omniboxInput}
        aria-label={t('omnibox.urlLabel')}
        placeholder={t('omnibox.urlPlaceholder')}
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        value={urlDraft}
        onFocus={() => { setUrlEditing(!blankTab) }}
        onBlur={() => { setUrlEditing(false) }}
        onChange={(event) => { setUrlDraft(event.target.value) }}
      />
      {blankTab && (
        <button
          type="submit"
          className={css.startGo}
          aria-label={t('omnibox.go')}
          disabled={urlDraft.trim() === '' || state.busy || state.awaitingInput}
        >
          <ArrowRight size={16} aria-hidden="true" />
        </button>
      )}
    </form>
  )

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
      {!signingIn && (canSwitchSurface || menuAvailable || showBrowser) && (
        <header className={css.toolbar} data-environment-header="" data-compact={!showBrowser || blankTab || undefined}>
          {showBrowser && !blankTab && (
            <div className={css.omniboxRow} role="region" aria-label={t('omnibox.aria')}>
              <div className={css.navGroup}>
                <button type="button" className={css.omniboxNavBtn} aria-label={t('omnibox.back')}
                  disabled={!connected || browserMeta?.canGoBack !== true} onClick={() => { model.browserNav('back') }}>
                  <ArrowLeft size={15} aria-hidden="true" />
                </button>
                <button type="button" className={css.omniboxNavBtn} aria-label={t('omnibox.forward')}
                  disabled={!connected || browserMeta?.canGoForward !== true} onClick={() => { model.browserNav('forward') }}>
                  <ArrowRight size={15} aria-hidden="true" />
                </button>
                <button type="button" className={css.omniboxNavBtn} aria-label={t('omnibox.reload')}
                  disabled={!connected} onClick={() => { model.browserNav('reload') }}>
                  <RotateCw size={14} aria-hidden="true" />
                </button>
              </div>
              {renderAddressForm()}
            </div>
          )}
          {inlineControl && (
            <Button size="sm" variant={takenOver ? 'outline' : 'primary'} className={css.inlineControl}
              aria-pressed={takenOver} disabled={state.busy || (!takenOver && !connected)}
              data-environment-control-bar="" onClick={() => { void (takenOver ? model.giveBack() : model.takeOver()) }}>
              {t(takenOver ? 'action.return' : 'action.takeover')}
            </Button>
          )}
          {canSwitchSurface && (
            <button type="button" className={css.omniboxNavBtn} data-surface-switch=""
              aria-label={t(showBrowser ? 'surface.desktop' : 'surface.browser')}
              title={t(showBrowser ? 'surface.desktop' : 'surface.browser')}
              disabled={takenOver || state.busy || state.deskBusy}
              onClick={() => { model.select(showBrowser ? 'desktop' : 'browser') }}>
              {showBrowser ? <Monitor size={16} aria-hidden="true" /> : <Globe size={16} aria-hidden="true" />}
            </button>
          )}
          {renderOverflowMenu()}
        </header>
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
      {viewingThisComputer && hostDesktopNotice !== undefined && (
        <p className={css.notice} role="status" data-host-desktop-status={state.hostDesktopStatus?.code}>
          {hostDesktopNotice}
        </p>
      )}
      {showBrowser && tabs.length > 1 && (
        <div className={css.omniboxTabs} role="group" aria-label={t('omnibox.tabsLabel')} data-omnibox-tabs="">
          {tabs.map(tab => (
            <button key={tab.targetId} type="button" className={css.omniboxTabPill}
              data-active={tab.active ? '' : undefined} aria-pressed={tab.active} title={tab.url || tab.title}
              onClick={() => { model.selectTab(tab.targetId) }}>
              <span className={css.omniboxTabTitle}>{tab.title || tab.url || t('omnibox.untitledTab')}</span>
            </button>
          ))}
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
      <div ref={stageRef} className={css.stage} data-control-glow={controlGlow} data-native-signin={signingIn || undefined}>
        {signingIn ? null : blankTab ? (
          <div className={css.browserStart} data-browser-start="" role="region" aria-label={t('omnibox.aria')}>
            <div className={css.startMark} aria-hidden="true"><Globe size={30} strokeWidth={1.5} /></div>
            <h2>{t('header.agentBrowser', { agent: displayAgentName })}</h2>
            {renderAddressForm()}
          </div>
        ) : state.previewOnly && !viewingThisComputer ? (
          <div role="status" className={css.deskPreview} data-readonly-preview="">
            {preview === undefined
              ? <p>{t(activeDesk?.runState === 'asleep' ? 'strip.state.asleep' : 'strip.emptyThumb')}</p>
              : <img className={css.frame} src={`data:${preview.mimeType};base64,${preview.data}`} alt={activeDesk?.label ?? ''} />}
            <span>{t('strip.previewOnly')}</span>
          </div>
        ) : viewingThisComputer && state.screen === undefined && state.connection !== 'live'
          ? renderThisComputerCard()
          : state.surface === 'browser' || state.vnc === undefined
            ? (
              <ScreencastSurface
                screen={state.screen} label={label} controlling={controlling}
                autoStepIn={!viewingThisComputer && connected
                  && (state.takeover === null || state.takeover.claimable === true || state.awaitingInput === true)}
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
        {(!signingIn && !blankTab && !state.previewOnly && connection !== undefined && !(state.connection === 'waiting' && state.screen !== undefined)
          && !(viewingThisComputer && state.screen === undefined && state.connection !== 'live')) && (
          <div className={css.overlay}>
            <p>{connection}</p>
            {failed && <Button size="sm" variant="ghost" onClick={() => { model.reconnect() }}>{t('action.reconnect')}</Button>}
          </div>
        )}
      </div>
      {showControl && !inlineControl && (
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
      )}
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
