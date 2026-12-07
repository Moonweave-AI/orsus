// @vitest-environment jsdom
/**
 * Client tests for Global Ambient Status Dot (`AmbientStatusDot`), Proactive Activity Feed
 * (`ProactiveActivityPanel`), Browser/Electron presence telemetry (`startPresenceReporter`),
 * `shell.ambient` slot registration, and Home integrated proactive insights.
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render } from '@testing-library/react'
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
import type { ProactiveView } from '../src/proactive/outcome.ts'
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

const NOW = 1_730_000_000_000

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
    dreamStatus: { dreaming: false, totalCycles: 2, unconsumedNotes: 1, lastRunAt: NOW - 90_000 },
    dreamNotes: [
      {
        id: 'dn-1',
        revision: 2,
        topic: 'cold-start',
        summary: 'Indexed workspace metadata cleanly.',
        findings: ['package.json verified'],
        createdAt: NOW - 90_000,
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
        title: 'Background doc sync',
        state: 'running',
        revision: 3,
        checkpointSummary: 'Synced 6 of 10 pages',
        artifacts: [{ id: 'a-1', label: 'sync-report.md', kind: 'file', target: '/tmp/sync-report.md' }],
        updatedAt: NOW - 10_000,
      },
    ],
    environments: [
      { id: 'env-1', sessionId: 'env-ses-1', environmentId: 'e1', surface: 'browser', startedAt: NOW - 15_000 },
    ],
    circuitBreakers: [
      { key: 'scout:check', state: 'open', consecutiveFailures: 3, burstCount: 0, backoffMs: 4000, nextAllowedAt: NOW + 4000, reason: 'timeout' },
    ],
    ...patch,
  }
}

describe('morphing SVG ambient status dot and proactive activity panel', () => {
  it.each<AmbientVisualPhase>(['idle', 'dreaming', 'heartbeating', 'acting', 'needs-attention', 'paused'])(
    'renders crisp geometric morphing SVG for phase %s',
    (phase) => {
      const { container } = render(<AmbientStatusSvg phase={phase} />)
      const svg = container.querySelector('svg')
      expect(svg?.getAttribute('data-ambient-svg')).toBe(phase)
      expect(svg?.querySelector('circle')).not.toBeNull()
    },
  )

  it('opens the proactive activity panel on click, wires every control, and closes on Escape', async () => {
    const store = createSnapshotStore<ProactiveView>({
      status: 'ready',
      snapshot: { id: 'me', rev: 1, ...snapshotFixture() } as never,
    })
    const run = vi.fn(async () => ({ ok: true as const, value: {} }))
    const onTakeControl = vi.fn()
    const view = render(
      <AmbientStatusDot
        t={translate}
        useProactive={bindSnapshotSelector(store)}
        run={run}
        onTakeControl={onTakeControl}
      />,
    )

    const trigger = view.getByRole('button', { name: /Needs attention/ })
    expect(trigger.getAttribute('data-phase')).toBe('needs-attention')
    fireEvent.click(trigger)

    const dialog = view.getByRole('dialog', { name: en['proactive.panelTitle'] })
    expect(dialog).toBeTruthy()
    expect(view.getByText('4 silent ticks (HEARTBEAT_OK)')).toBeTruthy()
    expect(view.getByText('Held CI Summary')).toBeTruthy()
    expect(view.getByText('Workspace check-in')).toBeTruthy()
    expect(view.getByText('Background doc sync')).toBeTruthy()
    expect(view.getByText('sync-report.md')).toBeTruthy()

    const pauseButtons = view.getAllByRole('button', { name: en['proactive.pause'] })
    await act(async () => { fireEvent.click(pauseButtons[0] as HTMLElement) })
    expect(run).toHaveBeenCalledWith('setProactivePaused', { paused: true })

    await act(async () => { fireEvent.click(view.getByRole('button', { name: en['proactive.action.dream'] })) })
    expect(run).toHaveBeenCalledWith('runDreamCycle', {})

    await act(async () => { fireEvent.click(view.getByRole('button', { name: en['proactive.action.synthesize'] })) })
    expect(run).toHaveBeenCalledWith('synthesizeIcebreaker', { force: true })

    await act(async () => { fireEvent.click(view.getByRole('button', { name: en['proactive.action.resetBreaker'] })) })
    expect(run).toHaveBeenCalledWith('resetCircuitBreaker', { key: 'scout:check' })

    const promoteButtons = view.getAllByRole('button', { name: en['proactive.action.promote'] })
    await act(async () => { fireEvent.click(promoteButtons[0] as HTMLElement) })
    expect(run).toHaveBeenCalledWith('promoteDigest', { id: 'dg-1' })

    const takeControlButtons = view.getAllByRole('button', { name: en['proactive.action.takeControl'] })
    fireEvent.click(takeControlButtons[0] as HTMLElement)
    expect(onTakeControl).toHaveBeenCalledWith({ sessionId: 'env-ses-1', surface: 'browser' })
    expect(view.queryByRole('dialog')).toBeNull()

    fireEvent.click(trigger)
    expect(view.getByRole('dialog')).toBeTruthy()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(view.queryByRole('dialog')).toBeNull()
  })
})

describe('browser and desktop presence telemetry reporter', () => {
  it('tracks live typing, idle transitions, and Electron powerMonitor bridge with clean disposal', async () => {
    vi.useFakeTimers()
    let nowMs = 10_000
    const reported: unknown[] = []
    let osIdle = 0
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
        getActiveApp: () => 'Orsus Desktop',
      },
    })

    await handle.flush()
    expect(reported.at(-1)).toMatchObject({ state: 'active', source: 'electron-power-monitor', activeApp: 'Orsus Desktop', typing: false })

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

describe('shell.ambient slot mount and Home proactive integration', () => {
  it('mounts AmbientStatusDot into shell.ambient and routes Take Control to environmentViewTab', async () => {
    const runtime = await SlotTestRuntime.create()
    runtimes.push(runtime)
    const store = workspaceStoreStub()
    const panels = createSnapshotStore<PanelInfo>({ activePanelId: null })
    const breadcrumbs = new BreadcrumbRegistry(panels)
    const sidePeek = new SidePeekController({ claim: () => () => {} } as never, () => false)
    const locale = new LocaleRuntime(runtime.ctx)
    const openEnv = vi.fn(async () => undefined)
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
    runtime.slots.installLocale(locale)
    locale.setLocale('en')

    await runtime.declare({
      'main': { kind: 'keyed', scope: 'root' },
      'sidebar.panellist': { kind: 'list', scope: 'root' },
      'sidebar.onboarding': { kind: 'single', scope: 'root' },
      'shell.overlay': { kind: 'list', scope: 'root' },
      'shell.ambient': { kind: 'list', scope: 'root' },
      'shell.peek': { kind: 'keyed', scope: 'root' },
    })

    const handle = await runtime.mount({ inject: [...inject], apply })
    expect(runtime.slots.entries('shell.ambient')).toHaveLength(1)

    const slot = runtime.renderSlot('shell.ambient', {})
    act(() => {
      store.publish('proactive', {
        status: 'ready',
        refreshing: false,
        byId: new Map(),
        items: [{ id: 'me', rev: 1, ...snapshotFixture() }],
      })
    })

    const trigger = await slot.view.findByRole('button', { name: /Needs attention/ })
    fireEvent.click(trigger)
    const takeButtons = slot.view.getAllByRole('button', { name: en['proactive.action.takeControl'] })
    fireEvent.click(takeButtons[0] as HTMLElement)
    expect(openEnv).toHaveBeenCalledWith({ sessionId: 'env-ses-1', surface: 'browser' })

    await handle.dispose()
    expect(runtime.slots.entries('shell.ambient')).toHaveLength(0)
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
      />,
    )

    expect(view.getByText(en['proactive.home.title'])).toBeTruthy()
    expect(view.getByText('Workspace check-in')).toBeTruthy()
    expect(view.getByText('Held CI Summary')).toBeTruthy()
    const promoteButtons = view.getAllByRole('button', { name: en['proactive.action.promote'] })
    fireEvent.click(promoteButtons[0] as HTMLElement)
    await vi.waitFor(() => { expect(run).toHaveBeenCalledWith('promoteDigest', { id: 'dg-1' }) })
  })
})
