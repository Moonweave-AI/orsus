// @vitest-environment jsdom
/**
 * Client tests for Capability 4 Img 43 & Img 44 UI and OS Presence Sensing:
 * - Top-right `sidebar.right.chrome.leading` `[🕒]` Activity trigger (`AmbientStatusDot`) & portalled `活动` popover
 * - Filter switching (`All` / `In progress` / `Completed` / `Needs review`), chronological weekday grouping,
 *   absence of raw developer debug telemetry, and direct click-to-jump navigation
 * - Top-right `sidebar.right.chrome.leading` `[⊶]` Agent Presence drawer (`AgentPresenceTrigger` / `AgentPresencePanel`)
 *   with `lab.PersonAvatar`, browser launcher, `Devices` access matrix toggle, `Outputs` deliverables, and Comms DM bridge
 * - Real OS presence telemetry (`window.orsusDesktop.getSystemIdleTime` & `getForegroundWindowState`)
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { LocaleRuntime } from '@moonweaveai/orsus-client-locale/client'
import { createSnapshotStore } from '@moonweaveai/orsus-client-store'
import { SlotTestRuntime, bindSnapshotSelector } from '@moonweaveai/orsus-client-test-runtime'
import { BreadcrumbRegistry } from '@moonweaveai/orsus-client-ui-layout/src/client/breadcrumbs.ts'
import { SidePeekController } from '@moonweaveai/orsus-client-ui-layout/src/client/side-peek.ts'
import type { PanelInfo } from '@moonweaveai/orsus-client-ui-layout/client'
import { pagesInject as inject, registerPages as apply } from '../src/client/pages.ts'
import { Home } from '../src/home/Home.tsx'
import { en } from '../src/home/locales.ts'
import { AmbientStatusDot, AmbientStatusSvg, type AmbientVisualPhase } from '../src/proactive/AmbientStatusDot.tsx'
import {
  AGENT_PRESENCE_PANEL_BRIDGE_SYMBOL, AgentPresencePanel, AgentPresenceTrigger,
  type AgentPresenceBridgeRenderer,
} from '../src/proactive/AgentPresencePanel.tsx'
import type { HomeOutcome } from '../src/home/outcome.ts'
import type { ProactiveView } from '../src/proactive/outcome.ts'
import { ProactiveActivityPanel } from '../src/proactive/ProactiveActivityPanel.tsx'
import { startPresenceReporter } from '../src/proactive/presence-reporter.ts'
import type { ProactiveSnapshot } from '../src/proactive/types.ts'
import { home, t as translate } from './home.support.client.ts'
import { workspaceStoreStub } from './workspace-store.support.client.ts'

const runtimes: SlotTestRuntime[] = []

afterEach(async () => {
  cleanup()
  vi.useRealTimers()
  for (const runtime of runtimes.splice(0)) await runtime.dispose()
})

const NOW = Date.parse('2026-12-08T10:00:00.000Z')
const DAY_MS = 86_400_000

function snapshotFixture(patch: Partial<ProactiveSnapshot> = {}): ProactiveSnapshot {
  return {
    now: NOW,
    phase: 'needs-attention',
    paused: false,
    presence: {
      state: 'idle',
      idleSeconds: 95,
      windowVisible: true,
      windowFocused: true,
      typing: false,
      fullscreen: false,
      withinActiveHours: true,
      environmentBusy: false,
      busyReasons: [],
      canInterrupt: true,
      gateReason: 'ready',
      activeHoursLabel: '09:00–18:00',
      idleOnly: false,
    },
    silentTickCount: 4,
    foldedTicks: [
      { kind: 'silent-run', id: 'silent:1', count: 4, fromAt: NOW - 120_000, toAt: NOW - 30_000, reason: 'model-acknowledged' },
      { kind: 'tick', id: 't-rep', residentId: 'scout', at: NOW - 300_000, state: 'reported', reason: 'model-reported' },
    ],
    digests: [
      {
        id: 'dg-1',
        residentId: 'scout',
        agendaClass: 'check',
        title: 'Held CI Summary',
        body: '2 builds succeeded while you focused.',
        reason: 'below-threshold',
        score: 0.35,
        decidedAt: NOW - 60_000,
      },
    ],
    thoughts: [
      {
        id: 'th-1',
        source: 'dreamer',
        topic: 'Test flake',
        summary: 'Auth spec retried twice.',
        salience: 0.85,
        urgency: 0.6,
        effectiveScore: 0.72,
        suppressionReason: 'below-threshold',
        createdAt: NOW - 45_000,
      },
    ],
    dreamStatus: { dreaming: false, totalCycles: 2, unconsumedNotes: 1, lastRunAt: NOW - DAY_MS },
    dreamNotes: [
      {
        id: 'dn-1',
        revision: 2,
        topic: 'Workspace Briefing',
        summary: 'Indexed workspace metadata cleanly.',
        findings: ['package.json verified'],
        createdAt: NOW - DAY_MS,
        consumed: false,
      },
    ],
    icebreaker: {
      id: 'ice-1',
      title: 'Workspace check-in',
      summary: 'Ready to review 1 held summary.',
      highlights: ['Indexed workspace metadata cleanly.'],
      createdAt: NOW - 20_000,
    },
    asyncTasks: [
      {
        id: 'task-1',
        residentId: 'scout',
        subSessionId: 'sub-ses-1',
        title: 'GPT Conversation Design',
        state: 'running',
        revision: 3,
        checkpointSummary: 'Synced 6 of 10 pages',
        artifacts: [{ id: 'a-1', label: 'design-spec.md', kind: 'file', target: '/tmp/design-spec.md' }],
        updatedAt: NOW - 10_000,
      },
      {
        id: 'task-2',
        residentId: 'scout',
        subSessionId: 'sub-ses-2',
        title: 'Release Checklist Export',
        state: 'completed',
        revision: 4,
        checkpointSummary: 'Exported release report',
        artifacts: [{ id: 'a-2', label: 'release-report.pdf', kind: 'file', target: '/tmp/release-report.pdf' }],
        updatedAt: NOW - 3 * DAY_MS,
      },
      {
        id: 'task-3',
        residentId: 'scout',
        subSessionId: 'sub-ses-3',
        title: 'Broken Migration Sync',
        state: 'failed',
        revision: 2,
        checkpointSummary: 'Exited with code 1',
        artifacts: [],
        updatedAt: NOW - 20_000,
      },
      {
        id: 'task-4',
        residentId: 'scout',
        subSessionId: 'sub-ses-4',
        title: 'Aborted Crawl Run',
        state: 'cancelled',
        revision: 1,
        checkpointSummary: 'Stopped by user',
        artifacts: [],
        updatedAt: NOW - 25_000,
      },
    ],
    environments: [
      { id: 'env-1', sessionId: 'env-ses-1', environmentId: 'e1', surface: 'browser', startedAt: NOW - 15_000 },
    ],
    circuitBreakers: [
      { key: 'scout:check', state: 'open', consecutiveFailures: 3, burstCount: 0, backoffMs: 4000, nextAllowedAt: NOW + 4000, reason: 'timeout' },
    ],
    agents: [
      {
        id: 'scout',
        name: 'Nova',
        role: 'Research Assistant',
        running: false,
        lastActiveAt: NOW - 10 * 60_000,
        activeSessionId: 'sub-ses-1',
        dmChannelId: 'dm-scout',
        browserSessionId: 'env-ses-1',
        channels: [{ id: 'telegram', label: 'Telegram', connected: true }],
      },
    ],
    devices: [
      { id: 'local-host', name: 'MacBook-Pro', kind: 'host', online: true, defaultAllowed: true, allowedByAgent: { scout: true } },
      { id: 'virtual-desktop', name: 'Virtual Desktop', kind: 'container', online: true, defaultAllowed: true, allowedByAgent: { scout: true } },
      { id: 'ssh:prod', name: 'prod-box', kind: 'ssh', detail: '10.0.0.12', online: true, defaultAllowed: false, allowedByAgent: { scout: false } },
      { id: 'ssh:gpu', name: 'gpu-node', kind: 'ssh', detail: '10.0.0.99', online: false, defaultAllowed: false, allowedByAgent: { scout: false } },
    ],
    deliverables: [
      { id: 'del-1', agentId: 'scout', title: 'design-spec.md', kind: 'md', target: '/tmp/design-spec.md', updatedAt: NOW - 10_000 },
      { id: 'del-2', agentId: 'scout', title: 'release-report.pdf', kind: 'pdf', target: '/tmp/release-report.pdf', updatedAt: NOW - 20_000 },
      { id: 'del-3', agentId: 'scout', title: 'preview.html', kind: 'html', target: '/tmp/preview.html', updatedAt: NOW - 30_000 },
      { id: 'del-4', agentId: 'scout', title: 'archive.zip', kind: 'zip', target: '/tmp/archive.zip', updatedAt: NOW - 40_000 },
      { id: 'del-5', agentId: 'scout', title: 'Architecture Doc', kind: 'page', target: 'orsus://doc/arch-1', updatedAt: NOW - 50_000 },
    ],
    ...patch,
  }
}

describe('Img 43: top-right Activity trigger and chronological Activity popover', () => {
  it.each<AmbientVisualPhase>(['idle', 'dreaming', 'heartbeating', 'acting', 'needs-attention', 'paused'])(
    'renders crisp geometric morphing SVG for phase %s',
    (phase) => {
      const { container } = render(<AmbientStatusSvg phase={phase} />)
      const svg = container.querySelector('svg')
      expect(svg?.getAttribute('data-ambient-svg')).toBe(phase)
      expect(svg?.querySelector('circle')).not.toBeNull()
    },
  )

  it('explains an empty Activity popover, and a filter that hides everything can be cleared', () => {
    const { icebreaker: _none, ...calm } = snapshotFixture()
    const quiet = { ...calm, environments: [], asyncTasks: [], digests: [], thoughts: [], dreamNotes: [] }
    const panel = (snapshot: typeof quiet | typeof calm) => (
      <ProactiveActivityPanel
        t={translate}
        snapshot={{ id: 'me', rev: 1, ...snapshot } as never}
        run={vi.fn(async () => ({ ok: true as const, value: {} }))}
        onClose={vi.fn()}
      />
    )
    render(panel(quiet))
    expect(screen.getByRole('heading', { name: en['proactive.activity.empty'] })).toBeTruthy()
    expect(screen.queryByRole('button', { name: en['proactive.activity.showAll'] })).toBeNull()
    cleanup()
    render(panel({ ...quiet, dreamNotes: calm.dreamNotes }))
    fireEvent.click(screen.getByRole('button', { name: en['proactive.activity.filterAria'] }))
    fireEvent.click(screen.getByRole('menuitemradio', { name: en['proactive.activity.filter.pending'] }))
    expect(screen.getByRole('heading', { name: en['proactive.activity.noMatch'] })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en['proactive.activity.showAll'] }))
    expect(screen.queryByRole('heading', { name: en['proactive.activity.noMatch'] })).toBeNull()
  })

  it('opens the Activity popover, groups by Today/Yesterday/weekday, filters cleanly, omits debug telemetry, and jumps on click', async () => {
    const store = createSnapshotStore<ProactiveView>({
      status: 'ready',
      snapshot: { id: 'me', rev: 1, ...snapshotFixture() } as never,
    })
    const run = vi.fn(async () => ({ ok: true as const, value: {} }))
    const onOpenTarget = vi.fn()
    render(
      <AmbientStatusDot
        t={translate}
        useProactive={bindSnapshotSelector(store)}
        run={run}
        onOpenTarget={onOpenTarget}
      />,
    )

    const trigger = screen.getByRole('button', { name: /Needs attention/ })
    expect(trigger.getAttribute('data-phase')).toBe('needs-attention')
    fireEvent.click(trigger)

    const dialog = screen.getByRole('dialog', { name: en['proactive.activity.title'] })
    expect(dialog).toBeTruthy()
    expect(screen.getByText(en['proactive.activity.day.today'])).toBeTruthy()
    expect(screen.getByText(en['proactive.activity.day.yesterday'])).toBeTruthy()
    expect(screen.getByText('GPT Conversation Design')).toBeTruthy()
    expect(screen.getByText('Held CI Summary')).toBeTruthy()
    const failedCard = screen.getByText('Broken Migration Sync').closest('article')!
    const cancelledCard = screen.getByText('Aborted Crawl Run').closest('article')!
    expect(failedCard.getAttribute('data-activity-status')).toBe('failed')
    expect(failedCard.textContent).toContain(`${en['proactive.tasks.state.failed']} · Exited with code 1`)
    expect(cancelledCard.getAttribute('data-activity-status')).toBe('cancelled')
    expect(cancelledCard.textContent).toContain(`${en['proactive.tasks.state.cancelled']} · Stopped by user`)

    // Zero raw developer debug telemetry floats or manual debug buttons.
    expect(screen.queryByText(/HEARTBEAT_OK/)).toBeNull()
    expect(screen.queryByText(/Circuit breakers/)).toBeNull()
    expect(screen.queryByText(/Run Dreamer/)).toBeNull()
    expect(screen.queryByText(/Synthesize check-in/)).toBeNull()
    expect(screen.queryByText(/Checkpoint r3/)).toBeNull()
    expect(screen.queryByText('72%')).toBeNull()

    // Switch filter to Completed: failed and cancelled tasks are excluded.
    fireEvent.click(screen.getByRole('button', { name: en['proactive.activity.filterAria'] }))
    fireEvent.click(screen.getByRole('menuitemradio', { name: en['proactive.activity.filter.completed'] }))
    expect(screen.getByText('Release Checklist Export')).toBeTruthy()
    expect(screen.queryByText('Broken Migration Sync')).toBeNull()
    expect(screen.queryByText('Aborted Crawl Run')).toBeNull()
    expect(screen.queryByText('Held CI Summary')).toBeNull()

    // Switch filter to Needs review and confirm both newest thought and digest.
    fireEvent.click(screen.getByRole('button', { name: en['proactive.activity.filterAria'] }))
    fireEvent.click(screen.getByRole('menuitemradio', { name: en['proactive.activity.filter.pending'] }))
    const confirmButtons = screen.getAllByRole('button', { name: en['proactive.activity.confirm'] })
    await act(async () => { fireEvent.click(confirmButtons[0] as HTMLElement) })
    expect(run).toHaveBeenCalledWith('promoteThought', { id: 'th-1' })
    await act(async () => { fireEvent.click(confirmButtons[1] as HTMLElement) })
    expect(run).toHaveBeenCalledWith('promoteDigest', { id: 'dg-1' })

    // Switch back to All and click an active task card to jump directly.
    fireEvent.click(screen.getByRole('button', { name: en['proactive.activity.filterAria'] }))
    fireEvent.click(screen.getByRole('menuitemradio', { name: en['proactive.activity.filter.all'] }))
    fireEvent.click(screen.getByText('GPT Conversation Design'))
    expect(onOpenTarget).toHaveBeenCalledWith({ kind: 'session', sessionId: 'sub-ses-1' })
    expect(screen.queryByRole('dialog')).toBeNull()

    // Escape closes the popover cleanly.
    fireEvent.click(trigger)
    expect(screen.getByRole('dialog')).toBeTruthy()
    // Escape that cancels an input method candidate leaves the popover open.
    fireEvent.keyDown(window, { key: 'Escape', keyCode: 229 })
    expect(screen.getByRole('dialog')).toBeTruthy()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})

describe('Img 44: AgentPresencePanel (browser launcher, device access matrix, and deliverables)', () => {
  it.each(['refused', 'throws'] as const)('keeps the device popover retryable after a %s opening', async (failure) => {
    let resolve!: (outcome: HomeOutcome) => void
    let reject!: (error: Error) => void
    const pending = new Promise<HomeOutcome>((done, fail) => { resolve = done; reject = fail })
    const onOpenSurface = vi.fn<() => Promise<HomeOutcome>>()
      .mockImplementationOnce(() => pending).mockResolvedValue({ ok: true, value: null })
    const report = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const store = createSnapshotStore<ProactiveView>({ status: 'ready', snapshot: { id: 'me', rev: 1, ...snapshotFixture() } as never })
      render(<AmbientStatusDot t={translate} useProactive={bindSnapshotSelector(store)}
        run={async () => ({ ok: true, value: null })} onOpenSurface={onOpenSurface} />)
      const trigger = screen.getByRole('button', { name: /Needs attention/ })
      fireEvent.click(trigger)
      fireEvent.click(screen.getByRole('tab', { name: en['proactive.tabs.agents'] }))
      const launcher = screen.getByRole('button', { name: "Nova's browser" })
      fireEvent.click(launcher)
      expect(launcher.hasAttribute('disabled')).toBe(true)
      expect(trigger.hasAttribute('disabled')).toBe(false)
      await act(async () => {
        if (failure === 'refused') resolve({ ok: false, key: 'reason.proactive.container-unavailable' })
        else reject(new Error('transport closed'))
      })
      expect(launcher.hasAttribute('disabled')).toBe(false)
      expect(screen.getByRole('alert').textContent).toBe(en[failure === 'refused' ? 'reason.proactive.container-unavailable' : 'reason.generic'])
      expect(trigger.getAttribute('aria-expanded')).toBe('true')
      await act(async () => { fireEvent.click(launcher) })
      expect(onOpenSurface).toHaveBeenCalledTimes(2)
      expect(trigger.getAttribute('aria-expanded')).toBe('false')
    } finally { report.mockRestore() }
  })

  it('selects each Agent in the embedded devices panel and hides the switcher for a fixed Agent entry', async () => {
    const primary = snapshotFixture().agents![0]!
    const snapshot = snapshotFixture({ agents: [primary, { ...primary, id: 'other', name: 'Other agent' }] })
    const run = vi.fn(async (): Promise<HomeOutcome> => ({ ok: true, value: null }))
    const onOpenSurface = vi.fn(async (): Promise<HomeOutcome> => ({ ok: true, value: null }))
    const view = render(<AgentPresencePanel t={translate} snapshot={snapshot} run={run} onOpenSurface={onOpenSurface} embedded />)
    fireEvent.click(screen.getByRole('tab', { name: 'Other agent' }))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: "Other agent's browser" })) })
    expect(onOpenSurface).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'other' }), 'browser')
    fireEvent.click(screen.getByRole('tab', { name: 'Nova' }))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: "Nova's browser" })) })
    expect(onOpenSurface).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'scout' }), 'browser')
    view.rerender(<AgentPresencePanel t={translate} snapshot={snapshot} run={run} onOpenSurface={onOpenSurface} agentId="scout" />)
    expect(screen.queryByRole('tablist')).toBeNull()
  })

  it.each(['switch', 'unmount'] as const)('discards a device result after the owning Agent view changes by %s', async (change) => {
    let resolve!: (outcome: HomeOutcome) => void
    const pending = new Promise<HomeOutcome>((done) => { resolve = done })
    const onOpened = vi.fn()
    const snap = snapshotFixture()
    const agents = snap.agents ?? []
    const first = agents[0]
    if (first === undefined) throw new Error('Device fixture requires an Agent')
    const second = { ...first, id: 'other', name: 'Other agent' }
    const snapshot = { ...snap, agents: [...agents, second] }
    const props = { t: translate, snapshot, run: async () => ({ ok: true as const, value: null }), onOpened,
      onOpenSurface: () => pending }
    const view = render(<AgentPresencePanel {...props} agentId="scout" />)
    fireEvent.click(screen.getByRole('button', { name: "Nova's browser" }))
    if (change === 'switch') view.rerender(<AgentPresencePanel {...props} agentId="other" />)
    else view.unmount()
    await act(async () => { resolve(change === 'unmount' ? { ok: true, value: null } : { ok: false, key: 'reason.proactive.container-unavailable' }) })
    expect(onOpened).not.toHaveBeenCalled()
    expect(screen.queryByRole('alert')).toBeNull()
    if (change === 'switch') expect(screen.getByRole('button', { name: "Other agent's browser" }).hasAttribute('disabled')).toBe(false)
  })

  it('renders avatar, status, reachability pills, browser launcher, device access toggle, and outputs', async () => {
    const run = vi.fn(async () => ({ ok: true as const, value: {} }))
    const onOpenDm = vi.fn()
    const onStartCollab = vi.fn()
    const onOpenBrowser = vi.fn()
    const onOpenDeliverable = vi.fn()
    render(
      <AgentPresencePanel
        t={translate}
        snapshot={snapshotFixture()}
        run={run}
        onOpenDm={onOpenDm}
        onStartCollab={onStartCollab}
        onOpenBrowser={onOpenBrowser}
        onOpenDeliverable={onOpenDeliverable}
      />,
    )

    expect(screen.getByText('Nova')).toBeTruthy()
    expect(screen.getByText(/Last active: 10 min ago/)).toBeTruthy()
    expect(screen.queryByText('Telegram')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: en['proactive.agentDrawer.sendMessage'] }))
    expect(onOpenDm).toHaveBeenCalledWith(expect.objectContaining({ id: 'scout' }))

    fireEvent.click(screen.getByRole('button', { name: en['proactive.agentDrawer.collaborate'] }))
    expect(onStartCollab).toHaveBeenCalledWith(expect.objectContaining({ id: 'scout' }))

    fireEvent.click(screen.getByRole('button', { name: "Nova's browser" }))
    expect(onOpenBrowser).toHaveBeenCalledWith(expect.objectContaining({ id: 'scout', browserSessionId: 'env-ses-1' }))

    // Confusing fake device access toggle ("No access") is retired in favor of truthful Cloud Computer card.
    expect(screen.queryByRole('button', { name: en['proactive.agentDrawer.accessDenied'] })).toBeNull()

    // Deliverables show first 4 and expand on Show more; clicking opens deliverable.
    expect(screen.getByText('design-spec.md')).toBeTruthy()
    expect(screen.queryByText('Architecture Doc')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: en['proactive.agentDrawer.showMore'] }))
    expect(screen.getByText('Architecture Doc')).toBeTruthy()
    fireEvent.click(screen.getByText('Architecture Doc'))
    expect(onOpenDeliverable).toHaveBeenCalledWith(expect.objectContaining({ id: 'del-5', target: 'orsus://doc/arch-1' }))
  })

  it('renders the Cloud Computer 16:10 Live PiP workstation card, telemetry pills, and Quick-Launch App Dock', async () => {
    const run = vi.fn(async () => ({ ok: true as const, value: {} }))
    const onOpenSurface = vi.fn()
    const onOpenBrowser = vi.fn()

    const { rerender } = render(
      <AgentPresencePanel
        t={translate}
        snapshot={snapshotFixture()}
        run={run}
        onOpenBrowser={onOpenBrowser}
        onOpenSurface={onOpenSurface}
      />,
    )

    // Workstation header, 16:10 Live PiP preview, active execution surface, and status pill.
    expect(screen.getByText("Nova's Cloud Computer")).toBeTruthy()
    expect(screen.getByText(en['proactive.agentDrawer.computer.surfaceContainer'])).toBeTruthy()
    expect(screen.getByText('GPT Conversation Design')).toBeTruthy()
    expect(screen.getByText(en['proactive.agentDrawer.computer.statusRunning'])).toBeTruthy()

    const preview = screen.getByRole('button', { name: "Nova's browser" })
    expect(preview.hasAttribute('data-agent-browser-launcher')).toBe(true)
    expect(preview.getAttribute('data-surface-kind')).toBe('container')
    expect(preview.getAttribute('data-status')).toBe('running')

    // Clicking each Quick-Launch App Dock surface dispatches onOpenSurface with the exact surface id.
    const dockSurfaces = [
      ['browser', en['proactive.agentDrawer.computer.dock.browser']],
      ['desktop', en['proactive.agentDrawer.computer.dock.desktop']],
      ['terminal', en['proactive.agentDrawer.computer.dock.terminal']],
      ['files', en['proactive.agentDrawer.computer.dock.files']],
    ] as const
    for (const [surface, label] of dockSurfaces) {
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: label })) })
      expect(onOpenSurface).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'scout' }), surface)
    }
    expect(onOpenSurface).toHaveBeenCalledTimes(4)

    // Graceful fallback to onOpenBrowser when onOpenSurface is omitted, plus SSH surface & standby state.
    rerender(
      <AgentPresencePanel
        t={translate}
        snapshot={snapshotFixture({
          asyncTasks: [],
          environments: [],
          devices: [
            { id: 'ssh:prod', name: 'prod-box', kind: 'ssh', detail: '10.0.0.12', online: true, defaultAllowed: true, allowedByAgent: { scout: true } },
          ],
        })}
        run={run}
        onOpenBrowser={onOpenBrowser}
      />,
    )
    expect(screen.getByText(en['proactive.agentDrawer.computer.surfaceSsh'])).toBeTruthy()
    expect(screen.getByText(en['proactive.agentDrawer.computer.statusRunning'])).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en['proactive.agentDrawer.computer.dock.terminal'] }))
    expect(onOpenBrowser).toHaveBeenCalledWith(expect.objectContaining({ id: 'scout' }))

    // Non-SSH agents stay on Local Workstation even when an SSH profile is configured or connected.
    rerender(
      <AgentPresencePanel
        t={translate}
        snapshot={snapshotFixture({
          asyncTasks: [],
          environments: [],
          agents: [{ ...snapshotFixture().agents![0]!, executionSurface: 'host' }],
          devices: [
            { id: 'ssh:prod', name: 'prod-box', kind: 'ssh', detail: '10.0.0.12', online: true, defaultAllowed: false, allowedByAgent: { scout: false } },
          ],
        })}
        run={run}
        onOpenBrowser={onOpenBrowser}
      />,
    )
    expect(screen.getByText(en['proactive.agentDrawer.computer.surfaceHost'])).toBeTruthy()
  })
})

describe('browser and desktop OS presence telemetry reporter', () => {
  it('consumes getSystemIdleTime and getForegroundWindowState fullscreen sensing with clean disposal', async () => {
    vi.useFakeTimers()
    let nowMs = 10_000
    const reported: unknown[] = []
    let osIdle = 0
    let fullscreen = false
    const handle = startPresenceReporter({
      isEnabled: () => true,
      report: (sample) => { reported.push(sample) },
      now: () => nowMs,
      idleThresholdSeconds: 60,
      heartbeatMs: 10_000,
      typingHoldMs: 2_000,
      minEmitGapMs: 1_000,
      desktopBridge: {
        getSystemIdleTime: () => osIdle,
        getForegroundWindowState: () => ({ fullscreen, appName: fullscreen ? 'Keynote' : 'Orsus Desktop' }),
      },
    })

    await handle.flush()
    expect(reported.at(-1)).toMatchObject({
      state: 'active',
      fullscreen: false,
      source: 'electron-power-monitor',
      activeApp: 'Orsus Desktop',
      typing: false,
    })

    fullscreen = true
    nowMs += 2_000
    await handle.flush()
    expect(reported.at(-1)).toMatchObject({
      state: 'focus',
      fullscreen: true,
      activeApp: 'Keynote',
    })

    fullscreen = false
    const input = document.createElement('input')
    document.body.appendChild(input)
    fireEvent.keyDown(input, { key: 'a' })
    await vi.waitFor(() => {
      expect(reported.at(-1)).toMatchObject({ state: 'active', typing: true })
    })

    nowMs += 3_000
    vi.advanceTimersByTime(2_100)
    await vi.waitFor(() => {
      expect(reported.at(-1)).toMatchObject({ typing: false })
    })

    osIdle = 120
    nowMs += 10_000
    vi.advanceTimersByTime(10_000)
    await vi.waitFor(() => {
      expect(reported.at(-1)).toMatchObject({ state: 'idle', idleSeconds: 120 })
    })

    const countBeforeDispose = reported.length
    handle.dispose()
    vi.advanceTimersByTime(30_000)
    expect(reported).toHaveLength(countBeforeDispose)
    input.remove()
  })
})

describe('the trigger popovers', () => {
  const ready = () => createSnapshotStore<ProactiveView>({ status: 'ready', snapshot: { id: 'me', rev: 1, ...snapshotFixture() } as never })
  const run = async (): Promise<HomeOutcome> => ({ ok: true, value: null })

  it('opens the Agent drawer before the snapshot arrives and closes it after each navigation', () => {
    const store = createSnapshotStore<ProactiveView>({ status: 'loading' })
    const opened = { dm: vi.fn(), collab: vi.fn(), deliverable: vi.fn() }
    render(<AgentPresenceTrigger t={translate} useProactive={bindSnapshotSelector(store)} run={run}
      onOpenDm={opened.dm} onStartCollab={opened.collab} onOpenDeliverable={opened.deliverable} />)
    const trigger = screen.getByRole('button', { name: en['proactive.agentDrawer.buttonAria'] })
    fireEvent.click(trigger)
    expect(screen.queryByText('Nova')).toBeNull()
    act(() => { store.set({ status: 'ready', snapshot: { id: 'me', rev: 1, ...snapshotFixture() } as never }) })
    for (const [name, callback] of [
      [en['proactive.agentDrawer.sendMessage'], opened.dm],
      [en['proactive.agentDrawer.collaborate'], opened.collab],
      [/design-spec\.md/, opened.deliverable],
    ] as const) {
      if (trigger.getAttribute('aria-expanded') === 'false') fireEvent.click(trigger)
      fireEvent.click(screen.getAllByRole('button', { name })[0]!)
      expect(callback).toHaveBeenCalledOnce()
      expect(trigger.getAttribute('aria-expanded')).toBe('false')
    }
  })

  it('stays open for a press on the window or inside it, and closes for a press elsewhere', () => {
    render(<AgentPresenceTrigger t={translate} useProactive={bindSnapshotSelector(ready())} run={run} />)
    const trigger = screen.getByRole('button', { name: en['proactive.agentDrawer.buttonAria'] })
    fireEvent.click(trigger)
    for (const inside of [window, trigger, screen.getByText('Nova')]) {
      fireEvent.pointerDown(inside)
      expect(trigger.getAttribute('aria-expanded')).toBe('true')
    }
    fireEvent.keyDown(window, { key: 'a' })
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
    fireEvent.pointerDown(document.body)
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
  })

  it('shows only the activity list where no Agent can be opened', () => {
    const store = createSnapshotStore<ProactiveView>({
      status: 'ready', snapshot: { id: 'me', rev: 1, ...snapshotFixture({ agents: [] }) } as never,
    })
    render(<AmbientStatusDot t={translate} useProactive={bindSnapshotSelector(store)} run={run} />)
    fireEvent.click(screen.getByRole('button', { name: /Needs attention/ }))
    expect(screen.queryByRole('tablist', { name: en['proactive.panelTitle'] })).toBeNull()
    expect(screen.getByText('GPT Conversation Design')).toBeTruthy()
  })
})

describe('sidebar.right.chrome.leading mounts, Comms bridge, and Home proactive integration', () => {
  it('mounts Activity and Agent Presence triggers in sidebar.right.chrome.leading, wires environmentViewTab, and registers DM bridge', async () => {
    const runtime = await SlotTestRuntime.create()
    runtimes.push(runtime)
    const store = workspaceStoreStub()
    store.act.mockResolvedValue({ ok: true, value: { sessionId: 'env-ses-1' }, id: 'a', patches: [] })
    const panels = createSnapshotStore<PanelInfo>({ activePanelId: null })
    const breadcrumbs = new BreadcrumbRegistry(panels)
    const sidePeek = new SidePeekController({ claim: () => () => {} } as never, () => false)
    const locale = new LocaleRuntime(runtime.ctx)
    const openEnv = vi.fn(async () => undefined)
    const openSessionTab = vi.fn()
    const memberSignal = new AbortController().signal

    runtime.ctx.provide('uiSpaceMemberAccess', {
      getSnapshot: () => ({ signal: memberSignal, revision: 1 }),
      getIdentity: () => memberSignal,
      subscribe: () => () => undefined,
    })
    runtime.ctx.provide('workspaceStore', store as never)
    runtime.ctx.provide('breadcrumbs', breadcrumbs)
    runtime.ctx.provide('sidePeek', sidePeek)
    runtime.ctx.provide('locale', locale)
    runtime.ctx.provide('environmentViewTab' as never, { open: openEnv } as never)
    runtime.ctx.provide('sidebarRight' as never, { openSessionTab } as never)
    runtime.slots.installLocale(locale)
    locale.setLocale('en')

    await runtime.declare({
      'main': { kind: 'keyed', scope: 'root' },
      'sidebar.panellist': { kind: 'list', scope: 'root' },
      'sidebar.onboarding': { kind: 'single', scope: 'root' },
      'sidebar.right.chrome.leading': { kind: 'list', scope: 'root' },
      'shell.overlay': { kind: 'list', scope: 'root' },
      'shell.ambient': { kind: 'list', scope: 'root' },
      'shell.peek': { kind: 'keyed', scope: 'root' },
    })

    const handle = await runtime.mount({ inject: [...inject], apply })
    expect(runtime.slots.entries('shell.ambient')).toHaveLength(0)
    expect(runtime.slots.entries('sidebar.right.chrome.leading')).toHaveLength(1)

    runtime.renderSlot('sidebar.right.chrome.leading', {})
    act(() => {
      store.publish('proactive', {
        status: 'ready',
        refreshing: false,
        byId: new Map(),
        items: [{ id: 'me', rev: 1, ...snapshotFixture() }],
      })
    })

    // Click unified top-right Activity/Agents trigger and jump to active browser environment.
    const activityTrigger = await screen.findByRole('button', { name: /Needs attention/ })
    fireEvent.click(activityTrigger)
    fireEvent.click(screen.getByText('Active environment · Browser'))
    expect(openEnv).toHaveBeenCalledWith({ sessionId: 'env-ses-1', surface: 'browser' })

    // A refused container recovery must not open the stale resident Session.
    store.act.mockResolvedValueOnce({ ok: false, status: 'refused', reason: { key: 'proactive.container-unavailable' } } as never)
    fireEvent.click(activityTrigger)
    fireEvent.click(screen.getByRole('tab', { name: en['proactive.tabs.agents'] }))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: "Nova's browser" })) })
    expect(screen.getByRole('alert').textContent).toBe(en['reason.proactive.container-unavailable'])
    expect(openEnv).toHaveBeenCalledTimes(1)
    fireEvent.click(activityTrigger)

    // Re-open unified popover, switch to Agents tab, and launch Nova's browser.
    fireEvent.click(activityTrigger)
    fireEvent.click(screen.getByRole('tab', { name: en['proactive.tabs.agents'] }))
    fireEvent.click(screen.getByRole('button', { name: "Nova's browser" }))
    await vi.waitFor(() => { expect(openEnv).toHaveBeenCalledTimes(2) })

    for (const surface of ['terminal', 'files']) {
      fireEvent.click(activityTrigger)
      fireEvent.click(screen.getByRole('tab', { name: en['proactive.tabs.agents'] }))
      const launcher = document.querySelector(`[data-computer-surface="${surface}"]`)
      if (!(launcher instanceof HTMLElement)) throw new Error(`Missing ${surface} launcher`)
      fireEvent.click(launcher)
      await vi.waitFor(() => { expect(openSessionTab).toHaveBeenLastCalledWith('env-ses-1', surface) })
    }

    // Comms 1:1 Agent DM bridge is registered and cleans up on dispose.
    const bridgeHost = globalThis as Record<symbol, AgentPresenceBridgeRenderer | undefined>
    expect(typeof bridgeHost[AGENT_PRESENCE_PANEL_BRIDGE_SYMBOL]).toBe('function')
    cleanup()
    render(<>{bridgeHost[AGENT_PRESENCE_PANEL_BRIDGE_SYMBOL]!({ agentId: 'scout', agentName: 'Nova' })}</>)
    expect(screen.getByText('Nova')).toBeTruthy()
    expect(screen.queryByText('Telegram')).toBeNull()
    act(() => { store.publish('proactive', { status: 'loading', refreshing: false, byId: new Map(), items: [] }) })
    expect(screen.getByText('Nova')).toBeTruthy()

    await handle.dispose()
    expect(runtime.slots.entries('sidebar.right.chrome.leading')).toHaveLength(0)
    expect(bridgeHost[AGENT_PRESENCE_PANEL_BRIDGE_SYMBOL]).toBeUndefined()
  })

  it('renders proactive digests and thoughts cleanly inside Home and promotes on click', async () => {
    const snap = snapshotFixture()
    const homeStore = createSnapshotStore({
      status: 'ready' as const,
      home: {
        id: 'me',
        rev: 1,
        ...home({
          proactive: {
            phase: 'needs-attention',
            paused: false,
            ...(snap.icebreaker === undefined ? {} : { icebreaker: snap.icebreaker }),
            digests: snap.digests,
            thoughts: snap.thoughts,
            runningTasks: 1,
          },
        }),
      } as never,
    })
    const localeStore = createSnapshotStore<string | undefined>('en')
    const run = vi.fn(async () => ({ ok: true as const, value: {} }))
    const view = render(
      <Home
        t={translate}
        useView={bindSnapshotSelector(homeStore)}
        useLocale={bindSnapshotSelector(localeStore)}
        run={run}
        reload={() => undefined}
        openItem={() => undefined}
        activityTitle={() => 'Notice'}
        requestTitle={() => 'Request'}
      />,
    )

    expect(view.getByText(en['proactive.home.title'])).toBeTruthy()
    expect(view.getByText('Workspace check-in')).toBeTruthy()
    expect(view.getByText('Held CI Summary')).toBeTruthy()
    const promoteButtons = view.getAllByRole('button', { name: en['proactive.action.promote'] })
    fireEvent.click(promoteButtons[0] as HTMLElement)
    await vi.waitFor(() => { expect(run).toHaveBeenCalledWith('promoteDigest', { id: 'dg-1' }) })
    for (const dismiss of view.getAllByRole('button', { name: en['proactive.action.dismiss'] })) {
      await act(async () => { fireEvent.click(dismiss) })
    }
    expect(run).toHaveBeenCalledWith('dismissDigest', { id: 'dg-1' })
    expect(run).toHaveBeenCalledWith('dismissThought', { id: 'th-1' })
  })
})
