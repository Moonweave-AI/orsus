/** Live sidebar browser and isolated desktop. The pane owns its title and window controls. */

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode, useSyncExternalStore } from 'react'
import {
  ArrowLeft, ArrowRight, Globe, Laptop, Monitor, Ellipsis, Hand,
  MonitorUp, Plus, RefreshCw, ShieldAlert, SquareTerminal,
} from 'lucide-react'
import { ErrorBar,
  Button, ConfirmDialog, MenuSurface, isComposingKey, EmptyState, ErrorState, IconButton, SkeletonRows, StepList,
  type AgentActivityKind,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@moonweaveai/orsus-client-ui-slots'
import type {} from '@moonweaveai/orsus-client-ui-sidebar-right/client'
import type { ComputerStep } from '../types.ts'
import { MAX_BROWSER_VIEWPORT_EDGE, type TakeoverId } from '../types.ts'
import { NetworkLine } from './DeskOptions.tsx'
import { deskTitle } from './desk-title.ts'
import { DockChip } from './DockChip.tsx'
import { HOST_DESKTOP_NOTICES } from './host-desktop-notices.ts'
import { MIN_CONVERSATION_COLUMN_PX } from './dock-layout.ts'
import { DESK_IN_USE, FULL_SCREEN_OFF, hasNativeSignIn, type EnvironmentViewModel, type EnvironmentViewState, type FocusedStepFrame } from './model.ts'
import type { EnvironmentViewKey, NS } from './locales.ts'
import { ScreencastSurface, type ScreencastSurfaceProps } from './ScreencastSurface.tsx'
import { signInSite, SignInViewportSlot } from './SignInHandoffBanner.tsx'
import { SshHostStatus, SshProfileModal, sshProblemText, type EnvironmentTranslate } from './SshProfileModal.tsx'
import { connectSshProfile, type SshProfilesRemote } from './ssh-profiles.ts'
import type { VirtualCursorLabels } from './VirtualCursorOverlay.tsx'
import { withoutFrames } from './steady-state.ts'
import { VncSurface, type VncViewerFactory } from './VncSurface.tsx'
import { EnvironmentTargetPill, type EnvironmentTargetPillInjected } from './EnvironmentTargetPill.tsx'
import css from './environment-view.module.css'

/** How often an open pane of an isolated computer reads how it reaches the internet. */
const NETWORK_REFRESH_MS = 5000

const NO_STEPS: readonly ComputerStep[] = []

/** The icon of each step, matching the screen bar's. */
const STEP_ACTIVITIES = {
  click: 'click', type: 'type', key: 'type', scroll: 'scroll', move: 'move', drag: 'drag', open: 'open', focus: 'read',
  capture: 'screenshot', wait: 'waiting', page: 'open', look: 'read', select: 'select', takeover: 'paused', other: 'move',
} as const satisfies Record<ComputerStep['operation'], AgentActivityKind>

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
  /** Optional callback opening the environment-scoped Terminal tab in the sidebar. */
  readonly onOpenTerminal?: (() => void) | undefined
  /** Optional callback cancelling the running turn during sign-in handoff. */
  readonly onStopTask?: (() => void) | undefined
  /** Whether the Session waits on an unanswered approval; absent without a Session activity projection. */
  /** Whether the Session's latest computer operation ran on this computer; the tab then opens on it. */
  readonly operatesThisComputer?: HostObservable<boolean> | undefined
  readonly pendingApproval?: HostObservable<boolean> | undefined
  /** Whether the Session's computer task ended completed; absent without the projection. */
  readonly finishedTask?: HostObservable<boolean> | undefined
  /** Whether the Session's computer task was cut short; absent without the projection. */
  readonly stoppedTask?: HostObservable<boolean> | undefined
  /** The Session's latest computer operations, newest first; absent without the projection. */
  readonly computerSteps?: HostObservable<readonly ComputerStep[]> | undefined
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
  & Partial<Pick<EnvironmentTargetPillInjected, 'model' | 'sshProfiles' | 'onOpenWorkstation' | 'onOpenBrowser'>>

/**
 * Name the surface in the pane tab; the page title is shown in the status row.
 * @param props - Session view and translator.
 * @returns The current surface icon and label.
 */
export function EnvironmentTitle({
  useView, t, sessionId, model, sshProfiles, onOpenWorkstation, onOpenBrowser,
}: EnvironmentTitleProps): ReactNode {
  const browser = useView(state => state.surface === 'browser' && !state.previewOnly)
  const local = useView(state => state.status?.environment?.provider === 'host')
  const label = browser
    ? <><Globe size={16} aria-hidden="true" /><span className={css.targetPillLabel} data-dockkit-tab-narrow="">{t('surface.browser')}</span></>
    : <>{local ? <Laptop size={16} aria-hidden="true" /> : <Monitor size={16} aria-hidden="true" />}<span className={css.targetPillLabel} data-dockkit-tab-narrow="">{t(local ? 'targetPill.local' : 'surface.desktop')}</span></>
  if (model === undefined || onOpenWorkstation === undefined) return label
  return (
    <EnvironmentTargetPill
      sessionId={sessionId} model={model} sshProfiles={sshProfiles} useView={useView} title={label}
      onOpenWorkstation={onOpenWorkstation} onOpenBrowser={onOpenBrowser}
      t={(key, params) => t(key, params)}
    />
  )
}

/**
 * Render the Environment tab body with clean split-pane chrome, overflow `[...]` menu,
 * live viewport with Virtual Cursor overlay, and bottom ownership control bar.
 * @param props - slot runtime props, locale, optional SSH profiles remote, and per-Session model.
 * @returns the live browser/desktop view or the empty, loading, or error state.
 */
export function EnvironmentTab(props: EnvironmentTabProps): ReactNode {
  const {
    model, createViewer, sshProfiles, agentName: injectedAgentName, onOpenTerminal, onStopTask,
    t,
  } = props
  const translate = useCallback<EnvironmentTranslate>((key: EnvironmentViewKey, params) => t(key, params), [t])
  const [steady] = useState(withoutFrames)
  const state = props.useView(steady)
  const deskError = state.deskError === FULL_SCREEN_OFF ? t('dock.fullScreenOff')
    : state.deskError === DESK_IN_USE ? t('lifecycle.sleepInUse') : state.deskError
  const [webPrompt, setWebPrompt] = useState<TakeoverId>()
  const [sshOpen, setSshOpen] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [confirmDeskAction, setConfirmDeskAction] = useState<'reset' | 'remove' | null>(null)
  const [selectedSnapshot, setSelectedSnapshot] = useState('')
  const stageRef = useRef<HTMLDivElement>(null)
  const [urlDraft, setUrlDraft] = useState('')
  const [urlEditing, setUrlEditing] = useState(false)
  const menuRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!menuOpen) return
    const dismiss = (): void => { setMenuOpen(false) }
    const outside = (event: PointerEvent): void => {
      if (event.target instanceof Element && event.target.closest('[role="dialog"], [role="alertdialog"]') !== null) return
      if (event.target instanceof Node && !menuRef.current?.contains(event.target)) dismiss()
    }
    const escape = (event: KeyboardEvent): void => {
      if (isComposingKey(event)) return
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
  // A sleeping PC or a changed network stops the picture; its return connects again without a click.
  useEffect(() => {
    const resume = (): void => { if (document.visibilityState !== 'hidden') model.resume() }
    window.addEventListener('online', resume)
    document.addEventListener('visibilitychange', resume)
    return () => {
      window.removeEventListener('online', resume)
      document.removeEventListener('visibilitychange', resume)
    }
  }, [model])
  const { operatesThisComputer } = props
  const onThisComputer = useSyncExternalStore(
    useCallback((listener: () => void) => operatesThisComputer?.subscribe(listener) ?? (() => {}), [operatesThisComputer]),
    () => operatesThisComputer?.getSnapshot() ?? false,
  )
  useEffect(() => { model.followThisComputer(onThisComputer) }, [model, onThisComputer])
  const { pendingApproval } = props
  const awaitingApproval = useSyncExternalStore(
    useCallback((listener: () => void) => pendingApproval?.subscribe(listener) ?? (() => {}), [pendingApproval]),
    () => pendingApproval?.getSnapshot() ?? false,
  )
  const { finishedTask, computerSteps } = props
  const steps = useSyncExternalStore(
    useCallback((listener: () => void) => computerSteps?.subscribe(listener) ?? (() => {}), [computerSteps]),
    () => computerSteps?.getSnapshot() ?? NO_STEPS,
  )
  const taskFinished = useSyncExternalStore(
    useCallback((listener: () => void) => finishedTask?.subscribe(listener) ?? (() => {}), [finishedTask]),
    () => finishedTask?.getSnapshot() ?? false,
  )
  const { stoppedTask } = props
  const taskStopped = useSyncExternalStore(
    useCallback((listener: () => void) => stoppedTask?.subscribe(listener) ?? (() => {}), [stoppedTask]),
    () => stoppedTask?.getSnapshot() ?? false,
  )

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
  const viewingThisComputer = state.previewOnly ? activeDeskId === 'mine'
    : state.surface === 'desktop' && environment?.provider === 'host'
  const preview = activeDesk === undefined ? undefined : state.thumbnails[activeDesk.id] ?? activeDesk.thumbnail
  const signingIn = hasNativeSignIn(state)
  // A proxy or VPN changes outside the app, so an isolated computer's route is read again while its pane is open.
  const followsNetwork = environment?.provider === 'docker' && state.dockSize !== 'chip'
  useEffect(() => {
    if (!followsNetwork) return undefined
    const timer = setInterval(() => {
      if (document.visibilityState !== 'hidden') void model.refreshDesks()
    }, NETWORK_REFRESH_MS)
    return () => { clearInterval(timer) }
  }, [model, followsNetwork])

  const canSwitchSurface = environment?.provider !== 'host' && surfaces.length > 1 && !state.previewOnly
  const browserMeta = state.browserMeta
  const tabs = browserMeta?.tabs ?? []
  const showBrowser = state.surface === 'browser' && !state.previewOnly && !signingIn

  const blankTab = showBrowser && connected && state.stepIn?.active !== true
    && !browserMeta?.canGoBack && !browserMeta?.canGoForward && browserMetaUrl === ''
    && (browserMeta !== undefined || (environment?.provider === 'host' && state.screen === undefined))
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
            <RecordedStepPicture key={step.imageSrc} src={step.imageSrc} step={step} initial={displayAgentName.slice(0, 1)} />
          </div>
        )}
      </div>
    )
  }

  const renderThisComputerCard = (withAction: boolean): ReactNode => (
    <div className={css.thisComputerCard} role="region" aria-label={t('dock.thisComputer.emptyTitle')} data-this-computer-card="">
      <EmptyState
        compact centered illustration="computer" title={t('dock.thisComputer.emptyTitle')} body={t('dock.thisComputer.emptyBody')}
        action={withAction ? (
          <Button size="sm" variant="primary" disabled={state.deskBusy} data-this-computer-open=""
            onClick={() => { void model.openFullScreen() }}>
            {state.deskBusy ? t('dock.thisComputer.opening') : t('dock.thisComputer.openCta')}
          </Button>
        ) : undefined}
      />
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

  if (state.phase === 'loading') return <SkeletonRows className={css.loadingRows ?? ''} label={t('loading')} />
  if (state.phase === 'error') {
    return (
      <ErrorState
        compact centered illustration="computer" title={t('error.status')} desc={t('error.statusBody')} retryLabel={t('action.retry')}
        onRetry={() => { model.reload() }}
      />
    )
  }

  const returnError = state.notice === 'return-log-failed' ? t('error.returnLog')
    : state.notice === 'input-release-failed' ? t('error.inputRelease') : undefined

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
        <Button
          type="submit"
          variant="primary"
          size="sm"
          className={css.startGo}
          aria-label={t('omnibox.go')}
          disabled={urlDraft.trim() === '' || state.busy || state.awaitingInput}
          icon={<ArrowRight size={16} aria-hidden="true" />}
        />
      )}
    </form>
  )

  const renderOmnibox = (): ReactNode => (
    <div className={css.omniboxRow} role="region" aria-label={t('omnibox.aria')}>
      <div className={css.navGroup}>
        <IconButton icon={ArrowLeft} size="xs" label={t('omnibox.back')}
          disabled={!connected || browserMeta?.canGoBack !== true} onClick={() => { model.browserNav('back') }} />
        <IconButton icon={ArrowRight} size="xs" label={t('omnibox.forward')}
          disabled={!connected || browserMeta?.canGoForward !== true} onClick={() => { model.browserNav('forward') }} />
        <IconButton icon={RefreshCw} size="xs" label={t('omnibox.reload')}
          disabled={!connected} onClick={() => { model.browserNav('reload') }} />
      </div>
      {renderAddressForm()}
    </div>
  )

  const renderTabPills = (): ReactNode => tabs.length <= 1 ? null : (
    <div className={css.omniboxTabs} role="group" aria-label={t('omnibox.tabsLabel')} data-omnibox-tabs="">
      {tabs.map(tab => (
        <Button key={tab.targetId} size="xs" className={css.omniboxTabPill}
          data-active={tab.active ? '' : undefined} aria-pressed={tab.active} title={tab.url || tab.title}
          onClick={() => { model.selectTab(tab.targetId) }}>
          <span className={css.omniboxTabTitle}>{tab.title || tab.url || t('omnibox.untitledTab')}</span>
        </Button>
      ))}
    </div>
  )

  const renderSurfaceSwitch = (): ReactNode => {
    if (!canSwitchSurface) return null
    const next = t(showBrowser ? 'surface.desktop' : 'surface.browser')
    return (
      <IconButton icon={showBrowser ? Monitor : Globe} label={next} data-surface-switch=""
        disabled={takenOver || state.busy || state.deskBusy}
        onClick={() => { model.select(showBrowser ? 'desktop' : 'browser') }} />
    )
  }

  const canOpenScopedTerminal = onOpenTerminal !== undefined && !signingIn && !viewingThisComputer
    && (activeTarget?.kind === 'container' || activeTarget?.kind === 'ssh'
      || environment?.provider === 'docker' || environment?.provider === 'apple-container' || environment?.provider === 'ssh')
  const renderTerminalAction = (): ReactNode => !canOpenScopedTerminal ? null : (
    <Button
      size="xs"
      variant="ghost"
      data-environment-open-terminal=""
      onClick={() => { onOpenTerminal() }}
    >
      <SquareTerminal size={14} aria-hidden="true" />
      {t('action.openTerminal')}
    </Button>
  )

  const activeAgentComputerDesk = activeDesk?.place === 'own' && activeDesk.environmentId !== undefined
    ? activeDesk
    : desksSnapshot?.desks.find(item => item.place === 'own' && item.environmentId !== undefined
      && (item.activeSessionId === props.sessionId || item.environmentId === activeTarget?.id))
  const deskEnvironmentId = activeAgentComputerDesk?.environmentId

  const network = desksSnapshot?.containerRuntime.network
  const hasPrimaryMenuItems = controlPlane !== undefined || network?.vpnConsent === true || state.paused
    || (showBrowser && (browserMeta?.agentTab === undefined || browserMetaUrl !== ''))
  const menuAvailable = hasPrimaryMenuItems || deskEnvironmentId !== undefined
  const renderOverflowMenu = (): ReactNode => !menuAvailable ? null : (
    <div className={css.headerActions}>
      <div className={css.menuWrap} ref={menuRef}>
        <Button
          size="xs"
          variant="ghost"
          aria-label={t('header.moreActions')}
          aria-expanded={menuOpen}
          data-environment-menu-trigger=""
          onClick={() => { setMenuOpen(prev => !prev) }}
        >
          <Ellipsis size={16} aria-hidden="true" />
        </Button>
        {menuOpen && (
          <MenuSurface className={css.menuPopover} role="menu" compact data-environment-menu="">
            {showBrowser && !blankTab && browserMeta?.agentTab !== undefined && (
              <>
                {renderOmnibox()}
                {renderTabPills()}
              </>
            )}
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
            {controlPlane !== undefined && (
              <button type="button" role="menuitem" className={css.menuItem} disabled={state.controlBusy} data-compile-routine=""
                onClick={() => { setMenuOpen(false); void model.compileRoutine() }}>
                <span>{t(state.controlBusy ? 'dock.compilingRoutine' : 'dock.compileRoutine')}</span>
              </button>
            )}
            {showContainerControls && (
              <button type="button" role="menuitem" className={css.menuItem} disabled={state.controlBusy} data-snapshot=""
                onClick={() => { setMenuOpen(false); void model.runContainerAction('snapshot') }}>
                <span>{t('container.snapshot')}</span>
              </button>
            )}
            {showContainerControls && snapshots.length > 0 && (
              <div className={css.containerBar} data-container-controls="">
                {/* Native: the menu closes on a press outside itself, which a portaled list would be. */}
                <select className={css.snapshotSelect} aria-label={t('container.snapshotsLabel')} value={selectedSnapshot}
                  onChange={(event) => { setSelectedSnapshot(event.target.value) }}>
                  {snapshots.map(snap => <option key={snap.id} value={snap.id}>{snap.label}</option>)}
                </select>
                <Button size="sm" variant="ghost" disabled={state.controlBusy || selectedSnapshot === ''}
                  onClick={() => { setMenuOpen(false); void model.runContainerAction('restore', { snapshotId: selectedSnapshot }) }}>
                  {t('container.restore')}
                </Button>
              </div>
            )}
            {network?.vpnConsent === true && (
              <button type="button" role="menuitem" className={css.menuItem} disabled={state.deskBusy} data-network-stop=""
                onClick={() => { setMenuOpen(false); void model.runDeskLifecycle({ action: 'vpn-access', allowed: false }) }}>
                <span>{t('network.vpnStop')}</span>
              </button>
            )}
            {deskEnvironmentId !== undefined && activeAgentComputerDesk !== undefined && (
              <>
                {hasPrimaryMenuItems && <div className={css.menuDivider} role="separator" />}
                {activeAgentComputerDesk.status !== 'running' ? (
                  <button
                    type="button"
                    role="menuitem"
                    className={css.menuItem}
                    disabled={state.deskBusy}
                    data-desk-action="wake"
                    onClick={() => { setMenuOpen(false); void model.runDeskLifecycle({ action: 'wake', environmentId: deskEnvironmentId }) }}
                  >
                    <span>{t('lifecycle.wake')}</span>
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      role="menuitem"
                      className={css.menuItem}
                      disabled={state.deskBusy}
                      data-desk-action="sleep"
                      onClick={() => { setMenuOpen(false); void model.runDeskLifecycle({ action: 'sleep', environmentId: deskEnvironmentId }) }}
                    >
                      <span>{t('lifecycle.sleep')}</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      className={css.menuItem}
                      disabled={state.deskBusy}
                      data-desk-action="restart"
                      onClick={() => { setMenuOpen(false); void model.runDeskLifecycle({ action: 'restart', environmentId: deskEnvironmentId }) }}
                    >
                      <span>{t('lifecycle.restart')}</span>
                    </button>
                  </>
                )}
                <div className={css.deskMenuDivider} role="separator" />
                <button
                  type="button"
                  role="menuitem"
                  className={css.menuItem}
                  disabled={state.deskBusy}
                  data-desk-action="reset"
                  onClick={() => { setMenuOpen(false); setConfirmDeskAction('reset') }}
                >
                  <span>{t('lifecycle.reset')}</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className={`${css.menuItem} ${css.menuItemDanger}`}
                  disabled={state.deskBusy}
                  data-desk-action="remove"
                  onClick={() => { setMenuOpen(false); setConfirmDeskAction('remove') }}
                >
                  <span>{t('lifecycle.remove')}</span>
                </button>
              </>
            )}
          </MenuSurface>
        )}
      </div>
    </div>
  )

  const renderDeskConfirmDialogs = (): ReactNode => {
    if (confirmDeskAction === null || activeAgentComputerDesk === undefined || deskEnvironmentId === undefined) return null
    if (confirmDeskAction === 'reset') {
      return (
        <ConfirmDialog
          title={t('lifecycle.resetConfirmTitle', { label: deskTitle(activeAgentComputerDesk, t) })}
          confirmLabel={t('lifecycle.resetConfirmAction')}
          cancelLabel={t('lifecycle.cancel')}
          closeLabel={t('lifecycle.close')}
          danger
          onClose={() => { setConfirmDeskAction(null) }}
          onConfirm={() => {
            setConfirmDeskAction(null)
            void model.runDeskLifecycle({ action: 'reset', environmentId: deskEnvironmentId, confirmed: true })
          }}
        >
          {t('lifecycle.resetConfirmBody')}
        </ConfirmDialog>
      )
    }
    return (
      <ConfirmDialog
        title={t('lifecycle.removeConfirmTitle', { label: deskTitle(activeAgentComputerDesk, t) })}
        confirmLabel={t('lifecycle.removeConfirmAction')}
        cancelLabel={t('lifecycle.cancel')}
        closeLabel={t('lifecycle.close')}
        danger
        onClose={() => { setConfirmDeskAction(null) }}
        onConfirm={() => {
          setConfirmDeskAction(null)
          void model.runDeskLifecycle({
            action: 'remove',
            ...(activeAgentComputerDesk.residentId === undefined ? {} : { residentId: activeAgentComputerDesk.residentId }),
            environmentId: deskEnvironmentId,
            confirmed: true,
          })
        }}
      >
        {t('lifecycle.removeConfirmBody')}
      </ConfirmDialog>
    )
  }

  // Report refused desk actions directly in the pane.
  const deskFailure = deskError === undefined ? null
    : <ErrorBar data-desk-action-error="" onDismiss={() => { model.clearDeskError() }}>{deskError}</ErrorBar>
  // Above the picture the route is told only when the computer has no internet; the device menu and Settings always carry it.
  const asksRoute = network?.cause === 'vpn-consent' || network?.cause === 'proxy-dns-consent'
  const networkLine = !(asksRoute || (environment?.provider === 'docker' && network?.route === 'none')) ? null
    : <NetworkLine network={network} busy={state.deskBusy} t={translate} className={css.notice}
      onLifecycle={(request) => { void model.runDeskLifecycle(request) }} />

  const handleConnectSshProfile = (profileId: string): Promise<void> => connectSshProfile(model, sshProfiles, props.sessionId, profileId, t)

  // The host being connected, else the one in use.
  const sshTarget = controlPlane?.targets.find(target => target.setup !== undefined)
    ?? (activeTarget?.kind === 'ssh' ? activeTarget : undefined)
  const sshStatus = sshTarget === undefined ? null : (
    <SshHostStatus target={sshTarget} t={translate} className={css.notice}
      onCancel={sshProfiles?.cancelConnect === undefined ? undefined
        : () => { void sshProfiles.cancelConnect?.(sshTarget.label).then(() => model.refreshControlPlane(true)) }} />
  )

  if (environment === null || surfaces.length === 0) {
    const emptyBody = environment === null ? t('empty.body') : t('noDisplay.body')
    const body = returnError ?? (state.notice === 'takeover-failed' ? t('error.takeover') : emptyBody)
    const emptyState = (
      <Empty
        title={environment === null ? t('empty.title') : t('noDisplay.title')}
        body={body}
        action={takenOver ? (
          <Button size="sm" variant="ghost" disabled={state.busy} onClick={() => { void model.giveBack() }}>
            {t('action.return')}
          </Button>
        ) : environment === null && sshProfiles !== undefined ? (
          <Button size="sm" variant="primary" onClick={() => { setSshOpen(true) }}>{t('targets.manageSsh')}</Button>
        ) : undefined}
      />
    )
    if (controlPlane === undefined && sshProfiles === undefined && desksSnapshot === undefined) {
      return emptyState
    }
    return (
      <section
        className={css.tab}
        data-environment-view=""
        data-dock-size={state.dockSize}
        data-min-conversation-px={MIN_CONVERSATION_COLUMN_PX}
      >
        <header className={css.toolbar}>
          {renderTerminalAction()}
          {renderOverflowMenu()}
        </header>
        {state.signIn?.active === true && (
          <SignInViewportSlot
            signIn={state.signIn}
            onDockBoundsChange={(bounds) => { void model.updateBrowserTabSignInBounds(bounds) }}
            t={translate}
          />
        )}
        {showDockerBanner && (
          <p className={css.dockerBanner} role="status" data-docker-banner="">
            {t('targets.dockerMissing')}
          </p>
        )}
        {deskFailure}
        {networkLine}
        {sshStatus}
        {renderRecordedStepBanner()}
        {viewingThisComputer ? (
          renderThisComputerCard(true)
        ) : (
          emptyState
        )}
        <SshProfileModal
          open={sshOpen}
          onClose={() => { setSshOpen(false) }}
          sshProfiles={sshProfiles}
          onChanged={() => { void model.refreshControlPlane() }}
          onConnectProfile={handleConnectSshProfile}
          t={translate}
        />
        {renderDeskConfirmDialogs()}
      </section>
    )
  }

  const switchErrorText = (): string => {
    if (state.switchFailure !== undefined) return sshProblemText(translate, state.switchFailure)
    switch (state.switchErrorCode) {
      case 'ENVIRONMENT_PROVIDER_UNAVAILABLE': return t('targets.switchError.ENVIRONMENT_PROVIDER_UNAVAILABLE')
      case 'IMAGE_NOT_PINNED': return t('targets.switchError.IMAGE_NOT_PINNED')
      case 'ENVIRONMENT_CAPACITY': return t('targets.switchError.ENVIRONMENT_CAPACITY')
      case 'ENVIRONMENT_EXEC_FAILED': return t('targets.switchError.ENVIRONMENT_EXEC_FAILED')
      case 'ENVIRONMENT_INVALID_STATE': return t('targets.switchError.ENVIRONMENT_INVALID_STATE')
      default: return state.switchErrorMessage || t('targets.switchFailed')
    }
  }
  const notice = state.notice === 'refused' ? t('notice.refused')
    : state.notice === 'browsing-failed' ? t('web.error')
      : state.notice === 'takeover-failed' ? t('error.takeover')
        : state.notice === 'takeover-active' ? t('error.takeoverActive')
          : state.notice === 'switch-queued' ? t('ssh.queued')
            : state.notice === 'switch-failed'
              ? switchErrorText()
              : state.notice === 'container-failed' ? t('container.actionFailed')
                : state.notice === 'pause-failed' ? t('pause.failed')
                  : returnError
  const repairs = state.failure !== 'runtime' && model.repairTarget() !== undefined
  const failureText = state.failure === 'display' ? t('connection.display')
    : state.failure === 'screen' ? t('connection.screen')
      : state.failure === 'runtime' ? t('connection.runtime') : t(repairs ? 'connection.failedComputer' : 'connection.failed')
  const retry = (): void => {
    if (repairs) void model.repair()
    else model.reconnect()
  }
  const retryLabel = t(repairs ? 'action.repair' : 'action.reconnect')
  const connection = state.connection === 'connecting' ? t(state.step === undefined ? 'connection.connecting' : `connection.step.${state.step}`)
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

  const agentBusy = state.cursor !== undefined && state.cursor.status !== 'idle'
  const showControl = !viewingThisComputer && !state.previewOnly && !signingIn && !stepInActive
    && (takenOver || state.paused || (connected && !blankTab && (environment.provider !== 'host' || agentBusy)))

  // The built-in agent tab has no address bar of its own; navigation sits in the status row's menu.
  const headerOmnibox = showBrowser && !blankTab && browserMeta?.agentTab === undefined
  const showHeaderToolbar = !signingIn && (
    headerOmnibox
    || canOpenScopedTerminal
    || activeAgentComputerDesk !== undefined
    || (blankTab && (canSwitchSurface || menuAvailable))
  )
  const footerControls = !signingIn && !showHeaderToolbar && !blankTab
  const pageTitle = showBrowser ? browserMeta?.title ?? '' : ''
  const signIn = state.signIn?.active === true ? state.signIn : undefined
  const signInHost = signIn === undefined ? undefined : signInSite(signIn)
  // An approval for something else leaves this computer ready while the Session has not operated it.
  const approvalPending = awaitingApproval && !takenOver && signIn === undefined && !(viewingThisComputer && !onThisComputer)
  const desktopControl = controlling && state.surface === 'desktop' && environment.provider === 'docker'
    && environment.supportsTakeoverBrowsing && !state.takeover?.signin ? state.takeover?.id : undefined
  const pageSignIn = state.takeover?.signin === true && state.surface === 'browser'
  // The log's ending outranks a cursor left working by the last operation.
  const ended = (taskFinished || taskStopped) && !takenOver && !state.paused && signIn === undefined && !approvalPending
  const pageUrl = browserMeta?.url ?? ''
  const pageSignInHost = URL.canParse(pageUrl) ? new URL(pageUrl).host : ''
  const caption = signIn !== undefined || (pageSignIn && !controlling)
    ? (signInHost ?? (pageSignInHost || undefined)) === undefined
      ? t('control.signInNeeded')
      : t('control.signInNeededAt', { site: signInHost ?? pageSignInHost })
    : approvalPending ? t('control.awaitingApproval')
      : ended ? t(taskFinished ? 'control.done' : 'control.stopped')
        : showControl
          ? controlling ? t('control.human')
            : takenOver ? t('control.paused')
              : state.paused ? t('control.standalonePaused')
                : agentBusy ? t('control.agentOwns', { agent: displayAgentName }) : t('control.agent')
          : viewingThisComputer ? t('control.thisComputerReady') : pageTitle
  const tone = signIn !== undefined || approvalPending || (pageSignIn && !controlling) ? 'warning'
    : ended ? taskFinished ? 'success' : undefined
      : controlling ? 'info' : takenOver || state.paused || stepInActive ? 'warning' : agentBusy ? 'info' : undefined

  const hostDesktopCode = state.hostDesktopStatus?.code
  const hostDesktopNotice = hostDesktopCode === undefined || hostDesktopCode === 'HOST_SCREEN_READY'
    ? undefined
    : t(HOST_DESKTOP_NOTICES[hostDesktopCode])

  return (
    <section
      className={css.tab}
      data-environment-view=""
      data-connection={state.connection}
      data-dock-size={state.dockSize}
      data-min-conversation-px={MIN_CONVERSATION_COLUMN_PX}
      data-controlling={controlling ? '' : undefined}
    >
      {showHeaderToolbar && (
        <header className={css.toolbar} data-environment-header="" data-compact={!headerOmnibox || undefined}>
          {headerOmnibox && renderOmnibox()}
          {renderTerminalAction()}
          {renderSurfaceSwitch()}
          {renderOverflowMenu()}
        </header>
      )}
      {state.signIn?.active === true && (
        <SignInViewportSlot
          signIn={state.signIn}
          onDockBoundsChange={(bounds) => { void model.updateBrowserTabSignInBounds(bounds) }}
          t={translate}
        />
      )}
      {viewingThisComputer && hostDesktopNotice !== undefined && (
        <p className={css.notice} role="status" data-host-desktop-status={state.hostDesktopStatus?.code}>
          {hostDesktopNotice}
        </p>
      )}
      {headerOmnibox && renderTabPills()}
      {showDockerBanner && (
        <p className={css.dockerBanner} role="status" data-docker-banner="">
          {t('targets.dockerMissing')}
        </p>
      )}
      {routineNotice !== undefined && <p className={css.notice} role="status" data-routine-status="">{routineNotice}</p>}
      {notice !== undefined && <p className={css.notice} role="status">{notice}</p>}
      {deskFailure}
      {networkLine}
      {sshStatus}
      {renderRecordedStepBanner()}
      <div ref={stageRef} className={css.stage} data-control-glow={controlGlow} data-native-signin={signingIn || undefined}>
        {signingIn ? null : blankTab ? (
          <div className={css.browserStart} data-browser-start="" role="region" aria-label={t('omnibox.aria')}>
            <div className={css.startMark} aria-hidden="true"><Globe size={30} /></div>
            <h2>{t('surface.browser')}</h2>
            {renderAddressForm()}
          </div>
        ) : state.previewOnly && !viewingThisComputer ? (
          <div role="status" className={css.deskPreview} data-readonly-preview="">
            {preview === undefined
              ? (
                <EmptyState
                  compact centered illustration="computer" body={t('strip.previewOnly')}
                  title={t(activeDesk?.runState === 'asleep' ? 'strip.state.asleep' : 'strip.emptyThumb')}
                />
              )
              : (
                <>
                  <img className={css.frame} src={`data:${preview.mimeType};base64,${preview.data}`} alt={activeDesk === undefined ? '' : deskTitle(activeDesk, t)} />
                  <span>{t('strip.previewOnly')}</span>
                </>
              )}
          </div>
        ) : viewingThisComputer && state.screen === undefined && state.connection !== 'live'
          ? renderThisComputerCard(false)
          : state.surface === 'browser' || state.vnc === undefined
            ? (
              <LiveScreencast
                useView={props.useView} label={label} controlling={controlling}
                autoStepIn={!viewingThisComputer && connected
                  && (state.takeover === null || state.takeover.claimable === true || state.awaitingInput === true)}
                cursor={state.cursor} cursorLabels={cursorLabels}
                send={(input) => { model.send(input) }} blocked={() => { model.blocked() }}
              />
            )
            : (
              <>
                <VncSurface
                  pipe={state.vnc} label={label} controlling={controlling} createViewer={createViewer}
                  cursor={state.cursor} cursorLabels={cursorLabels}
                  onReady={() => { model.desktopReady() }} onFailed={() => { model.desktopFailed() }}
                  onLastPicture={(picture) => { model.keepPicture(picture) }}
                  onPress={() => {
                    if (!connected || state.busy) return
                    if (state.takeover === null || state.takeover.claimable === true) void model.takeOver()
                    else model.blocked()
                  }}
                />
                {state.screen !== undefined && (
                  <img className={css.keptPicture} src={`data:image/jpeg;base64,${state.screen.data}`} alt="" aria-hidden="true" data-kept-picture="" />
                )}
              </>
            )}
        {activeStepIn !== undefined && (
          <div className={css.stepInBanner} role="region" aria-label={t('stepIn.aria')} data-step-in-banner="">
            <div className={css.stepInLead}>
              <ShieldAlert size={16} className={css.stepInIcon} aria-hidden="true" />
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
          <div className={css.overlay} data-over-picture={state.screen === undefined ? undefined : ''}>
            {state.screen === undefined && failed ? (
              <ErrorState
                compact centered illustration="offline" title={t('connection.lostTitle')} desc={connection} retryLabel={retryLabel}
                onRetry={retry}
              />
            ) : state.screen === undefined && state.connection === 'unavailable' ? (
              <EmptyState compact centered illustration="offline" title={t('connection.lostTitle')} body={connection} />
            ) : (
              <>
                <p>{connection}</p>
                {failed && <Button size="sm" variant="ghost" onClick={retry}>{retryLabel}</Button>}
              </>
            )}
          </div>
        )}
      </div>
      {steps.length > 0 && !viewingThisComputer && !signingIn && (
        <details className={css.steps}>
          <summary>{t('steps.title')}</summary>
          <StepList label={t('steps.title')} steps={steps.map(step => ({
            id: step.id,
            at: step.at,
            kind: STEP_ACTIVITIES[step.operation],
            text: step.operation === 'takeover' ? t('steps.takeover', { seconds: step.seconds ?? 0 })
              : step.target === undefined ? t(`steps.op.${step.operation}`)
                : t('steps.pageAt', { target: step.target }),
          }))} />
        </details>
      )}
      {(showControl || viewingThisComputer || signIn !== undefined || approvalPending || ended
        || (footerControls && (menuAvailable || canSwitchSurface))) && (
        <footer className={css.controlBar} data-environment-control-bar={showControl ? '' : undefined}>
          <span className={css.dot} data-tone={tone} aria-hidden="true" />
          <span className={css.control} role="status" title={caption}>{caption}</span>
          {/* Before the actions, so the state's primary action stays at the bar's end. */}
          {footerControls && renderSurfaceSwitch()}
          {footerControls && renderOverflowMenu()}
          {signIn !== undefined && (
            <>
              <Button
                size="xs"
                variant="primary"
                disabled={state.deskBusy}
                data-signin-handback=""
                onClick={() => { void model.handBackBrowserTabSignIn() }}
              >
                {t(state.deskBusy ? 'signIn.handingBack' : 'signIn.doneHandBack')}
              </Button>
              {onStopTask !== undefined && (
                <Button
                  size="xs"
                  variant="ghost"
                  data-signin-stop=""
                  onClick={() => { onStopTask() }}
                >
                  {t('signIn.stop')}
                </Button>
              )}
            </>
          )}
          {pageSignIn && (
            <Button size="xs" variant="primary" disabled={state.busy || !connected || (!controlling && claimableTakeover === undefined)}
              onClick={() => { void (controlling ? model.giveBack() : model.takeOver()) }}>
              {t(controlling ? 'signIn.finish' : 'signIn.begin')}
            </Button>
          )}
          {showControl && desktopControl !== undefined && (
            <Button size="xs" variant={state.browsing === desktopControl ? 'outline' : 'ghost'}
              disabled={!connected || state.busy}
              onClick={() => {
                if (state.browsing === desktopControl) void model.setTakeoverBrowsing(desktopControl, false)
                else setWebPrompt(desktopControl)
              }}>
              {t(state.browsing === desktopControl ? 'web.stop' : 'web.allow')}
            </Button>
          )}
          {showControl && connected && desktopControl !== undefined && webPrompt === desktopControl && (
            <ConfirmDialog title={t('web.title')} confirmLabel={t('web.allow')} cancelLabel={t('lifecycle.cancel')}
              closeLabel={t('lifecycle.close')} onClose={() => { setWebPrompt(undefined) }}
              onConfirm={() => {
                setWebPrompt(undefined)
                void model.setTakeoverBrowsing(desktopControl, true)
              }}>
              {t('web.body')}
            </ConfirmDialog>
          )}
          {showControl && !pageSignIn && claimableTakeover !== undefined && (
            <Button
              size="xs"
              variant="primary"
              disabled={state.busy || !connected || claimableTakeover.surface !== state.surface}
              onClick={() => { void model.takeOver() }}
            >
              {t('action.takeover')}
            </Button>
          )}
          {showControl && !pageSignIn && (
            <Button
              size="xs"
              variant={takenOver ? 'outline' : 'ghost'}
              aria-pressed={takenOver}
              disabled={state.busy || (!takenOver && !connected)}
              onClick={() => { void (takenOver ? model.giveBack() : model.takeOver()) }}
            >
              {!takenOver && <Hand size={14} aria-hidden="true" />}
              {t(takenOver ? 'action.return' : 'action.takeover')}
            </Button>
          )}
          {viewingThisComputer && (
            <Button size="xs" variant="ghost" disabled={state.deskBusy} data-this-computer-open=""
              onClick={() => { void model.openFullScreen() }}>
              <MonitorUp size={14} aria-hidden="true" />
              {state.deskBusy ? t('dock.thisComputer.opening') : t(onThisComputer ? 'dock.thisComputer.openControls' : 'dock.thisComputer.openCta')}
            </Button>
          )}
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
      {renderDeskConfirmDialogs()}
    </section>
  )
}

/**
 * The recorded screenshot with the positions its step recorded on it, placed in the screenshot's own pixels.
 * A position outside the picture draws nothing.
 */
function RecordedStepPicture({ src, step, initial }: { src: string; step: FocusedStepFrame; initial: string }): ReactNode {
  const [size, setSize] = useState<{ readonly width: number; readonly height: number }>()
  const marks = size === undefined ? []
    : (step.marks ?? []).filter(mark => mark.x >= 0 && mark.y >= 0 && mark.x + mark.w <= size.width && mark.y + mark.h <= size.height)
  return (
    <div className={css.recordedStepPicture}>
      <img className={css.recordedStepImage} src={src} alt={step.caption}
        onLoad={(event) => {
          const { naturalWidth: width, naturalHeight: height } = event.currentTarget
          if (width > 0 && height > 0) setSize({ width, height })
        }} />
      {size !== undefined && marks.map((mark, index) => {
        const left = `${(mark.x / size.width) * 100}%`
        const top = `${(mark.y / size.height) * 100}%`
        if (mark.kind !== 'point') {
          return (
            <span key={index} className={css.stepBox} data-step-mark={mark.kind} style={{
              left, top, width: `${(mark.w / size.width) * 100}%`, height: `${(mark.h / size.height) * 100}%`,
            }}>
              {mark.n !== undefined && <b className={css.stepNumber}>{mark.n}</b>}
            </span>
          )
        }
        return (
          <span key={index} data-step-mark="point">
            {/click/i.test(step.method) && <span className={css.stepRipple} style={{ left, top }} aria-hidden="true" />}
            <span className={css.stepPointer} style={{ left, top }} data-end={mark.x > size.width * 0.75 || undefined} aria-hidden="true">
              <svg viewBox="0 0 16 16"><path d="M2 1.5 13.5 8.2 8.4 9.3 6 14.5Z" /></svg>
              <b>{initial}</b>
            </span>
          </span>
        )
      })}
    </div>
  )
}

/** Centered state with a title, optional body and action. */
function Empty({ title, body, action }: { title: string; body?: string; action?: ReactNode }): ReactNode {
  return (
    <div className={css.empty} role="status">
      <EmptyState compact centered illustration="computer" title={title} body={body} action={action} />
    </div>
  )
}

/** The picture of the browser: the only part of the tab that draws again for each new frame. */
function LiveScreencast({ useView, ...props }: Omit<ScreencastSurfaceProps, 'screen'> & Pick<EnvironmentTabProps, 'useView'>): ReactNode {
  return <ScreencastSurface {...props} screen={useView(state => state.screen)} />
}
