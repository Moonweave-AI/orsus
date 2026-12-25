/**
 * Canonical Dots-style Agent Presence Drawer & Panel:
 * - Large `lab.PersonAvatar` + Agent Name + live running or `上次活跃：<relative time>` status
 * - Quick Reachability Pills (`发消息`, `发起协作`, active channel connectors)
 * - `<Agent Name> 的专属云电脑` card showing truthful container power status (`运行中` / `待机休眠` / `启动中…`),
 *   1-click 启动/打开 action, and 4-surface quick-launch dock (`浏览器` / `桌面` / `终端` / `文件`)
 * - `输出内容` deliverables (`.md`, `.html`, `.pdf`, `.zip`, Space pages) with `显示更多` and click-to-open
 * @module @moonweaveai/orsus-experimental-client-ui-home-inbox/proactive/AgentPresencePanel
 */

import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import {
  Button, IconChevronDownOutlineRegular, IconChevronRightOutlineRegular, IconChevronUpOutlineRegular, IconGlobeOutlineRegular,
  IconMonitorOutlineRegular, Tabs, conceptIcons, kit,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { SnapshotSelectorHook } from '@moonweaveai/orsus-client-ui-slots'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import type { HomeKey } from '../home/locales.ts'
import type { HomeTranslate } from '../home/model.ts'
import type { HomeOutcome } from '../home/outcome.ts'
import type { ProactiveView } from './outcome.ts'
import type {
  ProactiveAgentPresence,
  ProactiveDeliverableEntry,
  ProactiveDeviceEntry,
  ProactiveSnapshot,
} from './types.ts'
import css from './AgentPresencePanel.module.css'
import { FALLBACK_SNAPSHOT, closing, useTriggerPopover } from './popover.ts'

/** Global symbol key used by Comms 1:1 Agent DM `Details.tsx` to embed the live {@link AgentPresencePanel}. */
export const AGENT_PRESENCE_PANEL_BRIDGE_SYMBOL: symbol = Symbol.for('orsus.agentPresencePanel')

/** Arguments passed from Comms 1:1 Agent DM `Details.tsx` into the registered bridge renderer. */
export interface AgentPresenceBridgeParams {
  readonly agentId: string
  readonly agentName: string
  readonly dmChannelId?: string | undefined
  readonly onClose?: (() => void) | undefined
}

/** Renderer function registered on `globalThis[AGENT_PRESENCE_PANEL_BRIDGE_SYMBOL]`. */
export type AgentPresenceBridgeRenderer = (params: AgentPresenceBridgeParams) => ReactNode

/** Launchable surface inside the Agent's Cloud Computer quick-launch app dock. */
export type AgentComputerSurface = 'browser' | 'desktop' | 'terminal' | 'files'

/** Navigation an agent's row can offer; each is absent when the composition cannot perform it. */
export interface AgentNavigation {
  /** Open the Agent's 1:1 DM conversation. */
  readonly onOpenDm?: ((agent: ProactiveAgentPresence) => void) | undefined
  /** Start a collaborative group conversation with this Agent. */
  readonly onStartCollab?: ((agent: ProactiveAgentPresence) => void) | undefined
  /** Open or focus the Agent's live browser / environment split-pane (Img 45). */
  readonly onOpenBrowser?: ((agent: ProactiveAgentPresence) => void) | undefined
  /** Open a specific Cloud Computer surface (`browser`, `desktop`, `terminal`, `files`, or `snapshot`). */
  readonly onOpenSurface?: ((agent: ProactiveAgentPresence, surface: AgentComputerSurface) =>
    void | HomeOutcome | Promise<void | HomeOutcome>) | undefined
  /** Open a deliverable file or Space page. */
  readonly onOpenDeliverable?: ((deliverable: ProactiveDeliverableEntry) => void) | undefined
}

/** Props of {@link AgentPresencePanel}. */
export interface AgentPresencePanelProps extends AgentNavigation {
  readonly t: HomeTranslate
  readonly snapshot: ProactiveSnapshot
  /** Optional locked agent id (for example when embedded inside Comms 1:1 Agent DM Details). */
  readonly agentId?: string | undefined
  /** Optional fallback display name when `agentId` is not yet in `snapshot.agents`. */
  readonly agentName?: string | undefined
  /** Optional current DM channel id. */
  readonly dmChannelId?: string | undefined
  /** Run a proactive workspace action (such as `ensureAgentSession`). */
  readonly run: (action: string, input: JsonValue) => Promise<HomeOutcome>
  /** Close the containing popover after the current Agent's device opens successfully. */
  readonly onOpened?: (() => void) | undefined
  /** Optional embedded styling mode (removes floating drawer chrome when rendered inside Details). */
  readonly embedded?: boolean | undefined
  /** Optional positioning style for portalled drawer mode. */
  readonly style?: CSSProperties | undefined
}

/** Services injected into the `sidebar.right.chrome.leading` Agent Presence `[⊶]` trigger. */
export interface AgentPresenceTriggerInjected extends AgentNavigation {
  readonly run: (action: string, input: JsonValue) => Promise<HomeOutcome>
}

/** Props of {@link AgentPresenceTrigger}. */
export interface AgentPresenceTriggerProps extends AgentPresenceTriggerInjected {
  readonly t: HomeTranslate
  readonly useProactive: SnapshotSelectorHook<ProactiveView>
}

const DEFAULT_VISIBLE_DELIVERABLES = 4

function relativeTime(t: HomeTranslate, at: number, now: number): string {
  const diffMin = Math.max(0, Math.floor((now - at) / 60_000))
  if (diffMin < 1) return t('ago.now')
  if (diffMin < 60) return t('ago.minutes', { count: diffMin })
  const diffHours = Math.floor(diffMin / 60)
  if (diffHours < 24) return t('ago.hours', { count: diffHours })
  return t('ago.days', { count: Math.floor(diffHours / 24) })
}

/** Crisp 16x16 `[⊶]` Agent Presence & Devices chrome glyph. */
export function AgentPresenceGlyph(): ReactNode {
  return <conceptIcons.cluster size={16} />
}

function DockSurfaceGlyph({ surface }: { readonly surface: AgentComputerSurface }): ReactNode {
  switch (surface) {
    case 'browser': return <IconGlobeOutlineRegular size={14} />
    case 'desktop': return <IconMonitorOutlineRegular size={14} />
    case 'terminal': return <conceptIcons.terminal size={14} />
    case 'files': return <conceptIcons.folder size={14} />
  }
}

function FileGlyph({ kind }: { readonly kind: ProactiveDeliverableEntry['kind'] }): ReactNode {
  const label = kind === 'page' ? 'DOC' : kind.toUpperCase().slice(0, 4)
  return <span className={css.fileBadge} data-kind={kind}>{label}</span>
}

function ChevronDownGlyph({ flipped }: { readonly flipped?: boolean }): ReactNode {
  return flipped === true ? <IconChevronUpOutlineRegular size={14} /> : <IconChevronDownOutlineRegular size={14} />
}

/**
 * Canonical Agent Presence Panel rendered inside the top-right `[⊶]` drawer and Comms 1:1 Agent DM `Details.tsx`.
 * @param props - translator, live proactive snapshot, optional locked agent, and action/navigation callbacks.
 * @returns complete Agent presence, browser launcher, device access matrix, and deliverables panel.
 */
export function AgentPresencePanel({
  t,
  snapshot,
  agentId,
  agentName,
  dmChannelId,
  run: _run,
  onOpenDm,
  onStartCollab,
  onOpenBrowser,
  onOpenSurface,
  onOpened,
  onOpenDeliverable,
  embedded = false,
  style,
}: AgentPresencePanelProps): ReactNode {
  const agents = snapshot.agents ?? []
  const [selectedId, setSelectedId] = useState<string | undefined>(agentId ?? agents[0]?.id)
  const [deliverablesExpanded, setDeliverablesExpanded] = useState(false)
  const [launching, setLaunching] = useState(false)
  const [launchError, setLaunchError] = useState<HomeKey | undefined>()
  const launchEpoch = useRef(0)

  const activeAgent: ProactiveAgentPresence = useMemo(() => {
    const targetId = agentId ?? selectedId ?? agents[0]?.id
    const found = targetId === undefined ? undefined : agents.find(entry => entry.id === targetId)
    if (found !== undefined) {
      return {
        ...found,
        ...(dmChannelId !== undefined && found.dmChannelId === undefined ? { dmChannelId } : {}),
      }
    }
    const latestTask = snapshot.asyncTasks[0]
    return {
      id: targetId ?? 'personal',
      name: agentName ?? t('proactive.agentDrawer.defaultAgent'),
      running: snapshot.phase === 'acting' || snapshot.phase === 'dreaming' || latestTask?.state === 'running',
      ...(latestTask !== undefined ? { lastActiveAt: latestTask.updatedAt, activeSessionId: latestTask.subSessionId } : {}),
      ...(dmChannelId === undefined ? {} : { dmChannelId }),
      ...(snapshot.environments[0] === undefined ? {} : { browserSessionId: snapshot.environments[0].sessionId }),
      channels: [],
    }
  }, [agentId, agentName, agents, dmChannelId, selectedId, snapshot.asyncTasks, snapshot.environments, snapshot.phase, t])

  useLayoutEffect(() => {
    launchEpoch.current++
    setLaunching(false)
    setLaunchError(undefined)
    return () => { launchEpoch.current++ }
  }, [activeAgent.id])

  const devices: readonly ProactiveDeviceEntry[] = snapshot.devices ?? []

  const agentDeliverables = useMemo(() => {
    const all = snapshot.deliverables ?? []
    return all.filter(item => item.agentId === undefined || item.agentId === activeAgent.id)
  }, [activeAgent.id, snapshot.deliverables])
  const visibleDeliverables = deliverablesExpanded
    ? agentDeliverables
    : agentDeliverables.slice(0, DEFAULT_VISIBLE_DELIVERABLES)

  const nowMs = snapshot.now > 0 ? snapshot.now : Date.now()
  const statusLine = activeAgent.running
    ? t('proactive.agentDrawer.running')
    : activeAgent.lastActiveAt !== undefined
      ? t('proactive.agentDrawer.lastActive', { time: relativeTime(t, activeAgent.lastActiveAt, nowMs) })
      : t('proactive.agentDrawer.standby')

  const containerDevice = devices.find(device => device.kind === 'container')
  const agentSshDevice = devices.find(device => device.kind === 'ssh' && device.allowedByAgent[activeAgent.id] === true)
  const effectiveContainerState = activeAgent.containerState
    ?? containerDevice?.powerState
    ?? (containerDevice === undefined ? 'unavailable' : containerDevice.online ? 'running' : 'suspended')
  const executionSurfaceKind: ProactiveDeviceEntry['kind'] = activeAgent.executionSurface
    ?? (effectiveContainerState !== 'unavailable'
      ? 'container'
      : agentSshDevice !== undefined && agentSshDevice.online
        ? 'ssh'
        : 'host')
  const executionSurfaceLabel = executionSurfaceKind === 'container'
    ? t('proactive.agentDrawer.computer.surfaceContainer')
    : executionSurfaceKind === 'ssh'
      ? t('proactive.agentDrawer.computer.surfaceSsh')
      : t('proactive.agentDrawer.computer.surfaceHost')

  const activeAgentTasks = snapshot.asyncTasks.filter(
    task => task.residentId === activeAgent.id && task.state === 'running',
  )
  const activeEnvironment = snapshot.environments.find(env =>
    env.sessionId === activeAgent.residentSessionId || env.sessionId === activeAgent.browserSessionId)
  const surfaceProvisioning = executionSurfaceKind === 'ssh'
    ? agentSshDevice?.powerState === 'provisioning'
    : effectiveContainerState === 'provisioning'
  const surfaceRunning = executionSurfaceKind === 'ssh'
    ? agentSshDevice?.online === true
    : effectiveContainerState === 'running'
  const computerStatus: 'running' | 'provisioning' | 'standby' = launching || surfaceProvisioning
    ? 'provisioning'
    : surfaceRunning || activeEnvironment !== undefined
      ? 'running'
      : 'standby'
  const computerSubtitle = activeAgentTasks[0]?.title
    ?? (activeEnvironment !== undefined
      ? t('proactive.env.active', {
        surface: t(activeEnvironment.surface === 'desktop' ? 'proactive.env.desktop' : 'proactive.env.browser'),
      })
      : t('proactive.agentDrawer.computer.idleSubtitle'))
  const computerStatusLabel = computerStatus === 'running'
    ? t('proactive.agentDrawer.computer.statusRunning')
    : computerStatus === 'provisioning'
      ? t('proactive.agentDrawer.computer.statusProvisioning')
      : t('proactive.agentDrawer.computer.statusStandby')
  const primaryCtaLabel = launching
    ? t('proactive.agentDrawer.computer.starting')
    : computerStatus === 'running'
      ? t('proactive.agentDrawer.computer.openLive')
      : t('proactive.agentDrawer.computer.startAndOpen')

  const launchSurface = (surface: AgentComputerSurface): void => {
    if (onOpenSurface === undefined && onOpenBrowser === undefined) return
    const epoch = ++launchEpoch.current
    setLaunching(true)
    setLaunchError(undefined)
    void (async () => {
      try {
        const outcome = await (onOpenSurface === undefined ? onOpenBrowser?.(activeAgent) : onOpenSurface(activeAgent, surface))
        if (launchEpoch.current !== epoch) return
        if (outcome !== undefined && !outcome.ok) setLaunchError(outcome.key)
        else onOpened?.()
      } catch (error: unknown) {
        console.error('Agent device launch failed:', error)
        if (launchEpoch.current === epoch) setLaunchError('reason.generic')
      } finally {
        if (launchEpoch.current === epoch) setLaunching(false)
      }
    })()
  }

  const dockItems: readonly { readonly surface: AgentComputerSurface; readonly label: string }[] = [
    { surface: 'browser', label: t('proactive.agentDrawer.computer.dock.browser') },
    { surface: 'desktop', label: t('proactive.agentDrawer.computer.dock.desktop') },
    { surface: 'terminal', label: t('proactive.agentDrawer.computer.dock.terminal') },
    { surface: 'files', label: t('proactive.agentDrawer.computer.dock.files') },
  ]

  return (
    <section
      className={embedded ? css.embedded : css.panel}
      role={embedded ? 'region' : 'dialog'}
      aria-label={t('proactive.agentDrawer.title')}
      data-agent-presence-panel={activeAgent.id}
      style={style}
    >
      {agentId === undefined && agents.length > 1 && (
        <Tabs variant="line" className={css.agentSwitcher} ariaLabel={t('proactive.agentDrawer.title')} value={activeAgent.id}
          onChange={setSelectedId} tabs={agents.map(entry => ({ id: entry.id, label: entry.name }))} />
      )}

      <div className={css.scroll}>
        <header className={css.profile}>
          <kit.PersonAvatar
            id={activeAgent.id}
            name={activeAgent.name}
            kind="agent"
            avatar={activeAgent.avatar}
            online={activeAgent.running}
            size={48}
          />
          <div className={css.profileMeta}>
            <div className={css.nameRow}>
              <h2 className={css.name}>{activeAgent.name}</h2>
              <span className={css.agentTag}>{t('proactive.agentDrawer.agentBadge')}</span>
            </div>
            <p className={css.status} data-running={activeAgent.running ? 'true' : undefined}>
              <span className={css.statusDot} aria-hidden="true" />
              <span>{statusLine}</span>
            </p>
          </div>
        </header>

        <div className={css.pillRow}>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => { onOpenDm?.(activeAgent) }}
          >
            <conceptIcons.message size={14} />
            <span>{t('proactive.agentDrawer.sendMessage')}</span>
          </Button>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => { onStartCollab?.(activeAgent) }}
          >
            <conceptIcons.team size={14} />
            <span>{t('proactive.agentDrawer.collaborate')}</span>
          </Button>
        </div>

        <section
          className={css.computerCard}
          aria-label={t('proactive.agentDrawer.cloudComputer', { name: activeAgent.name })}
          data-agent-cloud-computer={activeAgent.id}
        >
          <div className={css.computerHeader}>
            <span className={css.computerTitleRow}>
              <span className={css.browserIcon}><IconMonitorOutlineRegular size={14} /></span>
              <span className={css.computerTitle}>
                {t('proactive.agentDrawer.cloudComputer', { name: activeAgent.name })}
              </span>
            </span>
            <span className={css.computerStatusPill} data-status={computerStatus}>
              <span className={css.computerPulseDot} aria-hidden="true" />
              <span>{computerStatusLabel}</span>
            </span>
          </div>

          <button
            type="button"
            className={css.pipPreview}
            data-agent-browser-launcher=""
            data-cloud-computer-preview=""
            data-surface-kind={executionSurfaceKind}
            data-status={computerStatus}
            disabled={launching}
            aria-label={t('proactive.agentDrawer.browser', { name: activeAgent.name })}
            onClick={() => { launchSurface('browser') }}
          >
            <span className={css.pipChrome}>
              <span className={css.pipTraffic} aria-hidden="true">
                <span className={css.pipTrafficDot} />
                <span className={css.pipTrafficDot} />
                <span className={css.pipTrafficDot} />
              </span>
              <span className={css.pipSurfaceBadge}>{executionSurfaceLabel}</span>
            </span>

            <span className={css.pipCanvas} aria-hidden="true">
              <span className={css.pipGrid} />
              <span className={css.pipWindowMock}>
                <span className={css.pipMockBar} />
                <span className={css.pipMockLineShort} />
                <span className={css.pipMockLineLong} />
              </span>
            </span>

            <span className={css.pipFooter}>
              <span className={css.pipSubtitle}>{computerSubtitle}</span>
              <span className={css.pipOpenCue}>
                <span>{primaryCtaLabel}</span>
                <IconChevronRightOutlineRegular size={14} />
              </span>
            </span>
          </button>

          {launchError !== undefined && <p className={css.deviceError} role="alert">{t(launchError)}</p>}

          <div
            className={css.appDock}
            role="toolbar"
            aria-label={t('proactive.agentDrawer.computer.dockAria')}
            data-cloud-computer-dock=""
          >
            {dockItems.map(item => (
              <button
                key={item.surface}
                type="button"
                className={css.dockButton}
                data-computer-surface={item.surface}
                disabled={launching}
                onClick={() => { launchSurface(item.surface) }}
              >
                <span className={css.dockIcon}><DockSurfaceGlyph surface={item.surface} /></span>
                <span className={css.dockLabel}>{item.label}</span>
              </button>
            ))}
          </div>
        </section>

        <section className={css.section} aria-label={t('proactive.agentDrawer.outputs')}>
          <div className={css.sectionHead}>
            <h3 className={css.sectionTitle}>{t('proactive.agentDrawer.outputs')}</h3>
            {agentDeliverables.length > 0 && <span className={css.sectionCount}>{agentDeliverables.length}</span>}
          </div>
          {agentDeliverables.length === 0 && (
            <p className={css.empty}>{t('proactive.agentDrawer.outputsEmpty')}</p>
          )}
          <div className={css.list}>
            {visibleDeliverables.map(item => (
              <button
                key={item.id}
                type="button"
                className={css.outputRow}
                data-deliverable-id={item.id}
                onClick={() => { onOpenDeliverable?.(item) }}
              >
                <FileGlyph kind={item.kind} />
                <span className={css.outputTitle}>{item.title}</span>
                <span className={css.rowChevron}><IconChevronRightOutlineRegular size={14} /></span>
              </button>
            ))}
          </div>
          {agentDeliverables.length > DEFAULT_VISIBLE_DELIVERABLES && (
            <Button
              size="xs"
              variant="ghost"
              className={css.expandBtn}
              onClick={() => { setDeliverablesExpanded(prev => !prev) }}
            >
              <ChevronDownGlyph flipped={deliverablesExpanded} />
              <span>
                {t(deliverablesExpanded ? 'proactive.agentDrawer.collapseDevices' : 'proactive.agentDrawer.showMore')}
              </span>
            </Button>
          )}
        </section>
      </div>
    </section>
  )
}

/**
 * Top-right `[⊶]` chrome button mounted in `sidebar.right.chrome.leading` that opens the portalled
 * {@link AgentPresencePanel} drawer.
 * @param props - translator, live proactive store hook, action runner, and navigation callbacks.
 * @returns top-right chrome button and portalled Agent Presence drawer.
 */
export function AgentPresenceTrigger({
  t,
  useProactive,
  run,
  onOpenDm,
  onStartCollab,
  onOpenBrowser,
  onOpenSurface,
  onOpenDeliverable,
}: AgentPresenceTriggerProps): ReactNode {
  const view = useProactive(current => current)
  const { open, setOpen, anchor, triggerRef, popoverHostRef } = useTriggerPopover(240)

  const snapshot = view.status === 'ready' ? view.snapshot : FALLBACK_SNAPSHOT

  const drawer = open && typeof document !== 'undefined'
    ? createPortal(
      <div ref={popoverHostRef}>
        <AgentPresencePanel
          t={t}
          snapshot={snapshot}
          run={run}
          style={{ top: anchor.top, right: anchor.right, maxHeight: anchor.maxHeight }}
          onOpenDm={closing(() => { setOpen(false) }, onOpenDm)}
          onStartCollab={closing(() => { setOpen(false) }, onStartCollab)}
          onOpenBrowser={onOpenBrowser}
          onOpenSurface={onOpenSurface}
          onOpened={() => { setOpen(false) }}
          onOpenDeliverable={closing(() => { setOpen(false) }, onOpenDeliverable)}
        />
      </div>,
      document.body,
    )
    : null

  return (
    <div className={css.triggerWrap}>
      <Button
        ref={triggerRef}
        variant="ghost"
        size="sm"
        className={css.chromeTrigger}
        data-active={open ? 'true' : undefined}
        data-agent-presence-trigger=""
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label={t('proactive.agentDrawer.buttonAria')}
        onClick={() => { setOpen(prev => !prev) }}
      >
        <AgentPresenceGlyph />
      </Button>
      {drawer}
    </div>
  )
}
