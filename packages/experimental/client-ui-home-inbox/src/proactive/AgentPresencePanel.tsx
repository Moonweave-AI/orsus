/**
 * Canonical Dots-style Agent Presence Drawer & Panel:
 * - Large `lab.PersonAvatar` + Agent Name + live running or `上次活跃：<relative time>` status
 * - Quick Reachability Pills (`发消息`, `发起协作`, active channel connectors)
 * - `<Agent Name> 的专属云电脑` card showing truthful container power status (`运行中` / `待机休眠` / `启动中…`),
 *   1-click 启动/打开 action, and 4-surface quick-launch dock (`浏览器` / `桌面` / `终端` / `文件`)
 * - `输出内容` deliverables (`.md`, `.html`, `.pdf`, `.zip`, Space pages) with `显示更多` and click-to-open
 * @module @moonweaveai/orsus-experimental-client-ui-home-inbox/proactive/AgentPresencePanel
 */

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { lab } from '@moonweaveai/orsus-client-ui-primitives'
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

/** Props of {@link AgentPresencePanel}. */
export interface AgentPresencePanelProps {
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
  /** Open the Agent's 1:1 DM conversation. */
  readonly onOpenDm?: ((agent: ProactiveAgentPresence) => void) | undefined
  /** Start a collaborative group conversation with this Agent. */
  readonly onStartCollab?: ((agent: ProactiveAgentPresence) => void) | undefined
  /** Open or focus the Agent's live browser / environment split-pane (Img 45). */
  readonly onOpenBrowser?: ((agent: ProactiveAgentPresence) => void) | undefined
  /** Open a specific Cloud Computer surface (`browser`, `desktop`, `terminal`, `files`, or `snapshot`). */
  readonly onOpenSurface?: ((agent: ProactiveAgentPresence, surface: AgentComputerSurface) =>
    void | HomeOutcome | Promise<void | HomeOutcome>) | undefined
  /** Close the containing popover after the current Agent's device opens successfully. */
  readonly onOpened?: (() => void) | undefined
  /** Open a deliverable file or Space page. */
  readonly onOpenDeliverable?: ((deliverable: ProactiveDeliverableEntry) => void) | undefined
  /** Optional embedded styling mode (removes floating drawer chrome when rendered inside Details). */
  readonly embedded?: boolean | undefined
  /** Optional positioning style for portalled drawer mode. */
  readonly style?: CSSProperties | undefined
}

/** Services injected into the `sidebar.right.chrome.leading` Agent Presence `[⊶]` trigger. */
export interface AgentPresenceTriggerInjected {
  readonly run: (action: string, input: JsonValue) => Promise<HomeOutcome>
  readonly onOpenDm?: ((agent: ProactiveAgentPresence) => void) | undefined
  readonly onStartCollab?: ((agent: ProactiveAgentPresence) => void) | undefined
  readonly onOpenBrowser?: ((agent: ProactiveAgentPresence) => void) | undefined
  readonly onOpenSurface?: ((agent: ProactiveAgentPresence, surface: AgentComputerSurface) =>
    void | HomeOutcome | Promise<void | HomeOutcome>) | undefined
  readonly onOpenDeliverable?: ((deliverable: ProactiveDeliverableEntry) => void) | undefined
}

/** Props of {@link AgentPresenceTrigger}. */
export interface AgentPresenceTriggerProps extends AgentPresenceTriggerInjected {
  readonly t: HomeTranslate
  readonly useProactive: SnapshotSelectorHook<ProactiveView>
}

interface PopoverAnchor {
  readonly top: number
  readonly right: number
  readonly maxHeight: number
}

const DEFAULT_VISIBLE_DELIVERABLES = 4

const FALLBACK_SNAPSHOT: ProactiveSnapshot = {
  now: 0,
  phase: 'idle',
  paused: false,
  presence: {
    state: 'unknown',
    idleSeconds: 0,
    windowVisible: true,
    windowFocused: true,
    typing: false,
    withinActiveHours: true,
    environmentBusy: false,
    busyReasons: [],
    canInterrupt: true,
    gateReason: 'ready',
    idleOnly: false,
  },
  silentTickCount: 0,
  foldedTicks: [],
  digests: [],
  thoughts: [],
  dreamStatus: { dreaming: false, totalCycles: 0, unconsumedNotes: 0 },
  dreamNotes: [],
  asyncTasks: [],
  environments: [],
  circuitBreakers: [],
  agents: [],
  devices: [],
  deliverables: [],
}

function relativeTime(t: HomeTranslate, at: number, now: number): string {
  const diffMin = Math.max(0, Math.floor((now - at) / 60_000))
  if (diffMin < 1) return t('ago.now')
  if (diffMin < 60) return t('ago.minutes', { count: diffMin })
  const diffHours = Math.floor(diffMin / 60)
  if (diffHours < 24) return t('ago.hours', { count: diffHours })
  return t('ago.days', { count: Math.floor(diffHours / 24) })
}

function measureAnchor(trigger: HTMLElement | null): PopoverAnchor {
  const viewportWidth = typeof window === 'undefined' ? 1280 : window.innerWidth
  const viewportHeight = typeof window === 'undefined' ? 800 : window.innerHeight
  if (trigger === null) {
    return { top: 48, right: 12, maxHeight: Math.max(260, viewportHeight - 64) }
  }
  const rect = trigger.getBoundingClientRect()
  const top = Math.min(Math.max(12, Math.round(rect.bottom + 8)), Math.max(12, viewportHeight - 180))
  const right = Math.max(12, Math.round(viewportWidth - rect.right))
  return { top, right, maxHeight: Math.max(240, viewportHeight - top - 16) }
}

/** Crisp 16x16 `[⊶]` Agent Presence & Devices chrome glyph. */
export function AgentPresenceGlyph(): ReactNode {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <circle cx="4.2" cy="8" r="2.2" stroke="currentColor" strokeWidth="1.4" />
      <circle cx="11.8" cy="4.2" r="2" stroke="currentColor" strokeWidth="1.4" />
      <circle cx="11.8" cy="11.8" r="2" stroke="currentColor" strokeWidth="1.4" />
      <path d="M6.2 7.1L9.9 5.1M6.2 8.9L9.9 10.9" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
    </svg>
  )
}

function GlobeGlyph(): ReactNode {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <circle cx="8" cy="8" r="6" stroke="currentColor" strokeWidth="1.35" />
      <ellipse cx="8" cy="8" rx="2.8" ry="6" stroke="currentColor" strokeWidth="1.25" />
      <path d="M2.4 8H13.6" stroke="currentColor" strokeWidth="1.25" />
    </svg>
  )
}

function DesktopGlyph(): ReactNode {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <rect x="2" y="2.6" width="12" height="8.2" rx="1.6" stroke="currentColor" strokeWidth="1.35" />
      <path d="M5.4 13.4H10.6M8 10.8V13.4" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
    </svg>
  )
}

function TerminalGlyph(): ReactNode {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <rect x="2" y="3" width="12" height="10" rx="2" stroke="currentColor" strokeWidth="1.35" />
      <path d="M4.8 6.5L7 8.2L4.8 9.9M8.4 9.9H11.2" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

function FolderGlyph(): ReactNode {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M2.2 4.6C2.2 3.8 2.8 3.2 3.6 3.2H6.4L7.7 4.7H12.4C13.2 4.7 13.8 5.3 13.8 6.1V11.4C13.8 12.2 13.2 12.8 12.4 12.8H3.6C2.8 12.8 2.2 12.2 2.2 11.4V4.6Z" stroke="currentColor" strokeWidth="1.35" strokeLinejoin="round" />
    </svg>
  )
}

function DockSurfaceGlyph({ surface }: { readonly surface: AgentComputerSurface }): ReactNode {
  switch (surface) {
    case 'browser': return <GlobeGlyph />
    case 'desktop': return <DesktopGlyph />
    case 'terminal': return <TerminalGlyph />
    case 'files': return <FolderGlyph />
  }
}

function FileGlyph({ kind }: { readonly kind: ProactiveDeliverableEntry['kind'] }): ReactNode {
  const label = kind === 'page' ? 'DOC' : kind.toUpperCase().slice(0, 4)
  return <span className={css.fileBadge} data-kind={kind}>{label}</span>
}

function ChevronRightGlyph(): ReactNode {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M6.2 4.2L10 8L6.2 11.8" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

function ChevronDownGlyph({ flipped }: { readonly flipped?: boolean }): ReactNode {
  return (
    <svg
      width="13"
      height="13"
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
      style={flipped ? { transform: 'rotate(180deg)' } : undefined}
    >
      <path d="M4.2 6.2L8 10L11.8 6.2" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

function MessageGlyph(): ReactNode {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M2.6 4.4C2.6 3.5 3.3 2.8 4.2 2.8H11.8C12.7 2.8 13.4 3.5 13.4 4.4V9.8C13.4 10.7 12.7 11.4 11.8 11.4H6.5L3.4 13.6V11.4H4.2C3.3 11.4 2.6 10.7 2.6 9.8V4.4Z" stroke="currentColor" strokeWidth="1.35" strokeLinejoin="round" />
    </svg>
  )
}

function CollabGlyph(): ReactNode {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <circle cx="8" cy="4.3" r="1.9" stroke="currentColor" strokeWidth="1.35" />
      <circle cx="4.2" cy="11.3" r="1.9" stroke="currentColor" strokeWidth="1.35" />
      <circle cx="11.8" cy="11.3" r="1.9" stroke="currentColor" strokeWidth="1.35" />
    </svg>
  )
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
    const matched = all.filter(item => item.agentId === undefined || item.agentId === activeAgent.id)
    return matched.length > 0 ? matched : all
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
  const sshDevice = devices.find(device => device.kind === 'ssh' && device.online)
  const effectiveContainerState = activeAgent.containerState
    ?? containerDevice?.powerState
    ?? (containerDevice === undefined ? 'unavailable' : containerDevice.online ? 'running' : 'suspended')
  const executionSurfaceKind: ProactiveDeviceEntry['kind'] = effectiveContainerState !== 'unavailable'
    ? 'container'
    : sshDevice !== undefined
      ? 'ssh'
      : 'host'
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
  const computerStatus: 'running' | 'provisioning' | 'standby' = launching || effectiveContainerState === 'provisioning'
    ? 'provisioning'
    : effectiveContainerState === 'running' || activeEnvironment !== undefined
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
        <div className={css.agentSwitcher} role="tablist" aria-label={t('proactive.agentDrawer.title')}>
          {agents.map(entry => (
            <button
              key={entry.id}
              type="button"
              role="tab"
              aria-selected={entry.id === activeAgent.id}
              className={css.agentTab}
              data-selected={entry.id === activeAgent.id ? 'true' : undefined}
              onClick={() => { setSelectedId(entry.id) }}
            >
              {entry.name}
            </button>
          ))}
        </div>
      )}

      <div className={css.scroll}>
        <header className={css.profile}>
          <lab.PersonAvatar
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
          <button
            type="button"
            className={css.pillButton}
            onClick={() => { onOpenDm?.(activeAgent) }}
          >
            <MessageGlyph />
            <span>{t('proactive.agentDrawer.sendMessage')}</span>
          </button>
          <button
            type="button"
            className={css.pillButton}
            onClick={() => { onStartCollab?.(activeAgent) }}
          >
            <CollabGlyph />
            <span>{t('proactive.agentDrawer.collaborate')}</span>
          </button>
          {activeAgent.channels.map(channel => (
            <span key={channel.id} className={css.channelPill} data-connected={channel.connected ? 'true' : undefined}>
              <span className={css.channelDot} aria-hidden="true" />
              <span>{channel.label}</span>
            </span>
          ))}
        </div>

        <section
          className={css.computerCard}
          aria-label={t('proactive.agentDrawer.cloudComputer', { name: activeAgent.name })}
          data-agent-cloud-computer={activeAgent.id}
        >
          <div className={css.computerHeader}>
            <span className={css.computerTitleRow}>
              <span className={css.browserIcon}><DesktopGlyph /></span>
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
                <ChevronRightGlyph />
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
                <span className={css.rowChevron}><ChevronRightGlyph /></span>
              </button>
            ))}
          </div>
          {agentDeliverables.length > DEFAULT_VISIBLE_DELIVERABLES && (
            <button
              type="button"
              className={css.expandBtn}
              onClick={() => { setDeliverablesExpanded(prev => !prev) }}
            >
              <ChevronDownGlyph flipped={deliverablesExpanded} />
              <span>
                {t(deliverablesExpanded ? 'proactive.agentDrawer.collapseDevices' : 'proactive.agentDrawer.showMore')}
              </span>
            </button>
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
  const [open, setOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const popoverHostRef = useRef<HTMLDivElement | null>(null)
  const [anchor, setAnchor] = useState<PopoverAnchor>(() => measureAnchor(null))

  useLayoutEffect(() => {
    if (!open) return undefined
    const update = (): void => { setAnchor(measureAnchor(triggerRef.current)) }
    update()
    window.addEventListener('resize', update)
    return () => { window.removeEventListener('resize', update) }
  }, [open])

  useEffect(() => {
    if (!open) return undefined
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        setOpen(false)
        triggerRef.current?.focus()
      }
    }
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target
      if (!(target instanceof Node)) return
      if (triggerRef.current?.contains(target) === true) return
      if (popoverHostRef.current?.contains(target) === true) return
      setOpen(false)
    }
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('pointerdown', onPointerDown)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('pointerdown', onPointerDown)
    }
  }, [open])

  const snapshot = view.status === 'ready' ? view.snapshot : FALLBACK_SNAPSHOT

  const drawer = open && typeof document !== 'undefined'
    ? createPortal(
      <div ref={popoverHostRef}>
        <AgentPresencePanel
          t={t}
          snapshot={snapshot}
          run={run}
          style={{ top: anchor.top, right: anchor.right, maxHeight: anchor.maxHeight }}
          onOpenDm={onOpenDm === undefined ? undefined : (agent) => {
            setOpen(false)
            onOpenDm(agent)
          }}
          onStartCollab={onStartCollab === undefined ? undefined : (agent) => {
            setOpen(false)
            onStartCollab(agent)
          }}
          onOpenBrowser={onOpenBrowser}
          onOpenSurface={onOpenSurface}
          onOpened={() => { setOpen(false) }}
          onOpenDeliverable={onOpenDeliverable === undefined ? undefined : (item) => {
            setOpen(false)
            onOpenDeliverable(item)
          }}
        />
      </div>,
      document.body,
    )
    : null

  return (
    <div className={css.triggerWrap}>
      <button
        ref={triggerRef}
        type="button"
        className={css.chromeTrigger}
        data-active={open ? 'true' : undefined}
        data-agent-presence-trigger=""
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label={t('proactive.agentDrawer.buttonAria')}
        onClick={() => { setOpen(prev => !prev) }}
      >
        <AgentPresenceGlyph />
      </button>
      {drawer}
    </div>
  )
}
