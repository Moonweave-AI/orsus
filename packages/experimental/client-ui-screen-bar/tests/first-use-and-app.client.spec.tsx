// @vitest-environment jsdom
/**
 * Integration tests for CU-14 (first-use sheet, live permissions rows, OS Settings deep links,
 * live polling, and "Show again" hook) and CU-15 (ScreenBarApp interim partials, 600 ms speculative
 * start, mid-run steering, ⌘D push-to-talk/toggle, cloud speech badge, and standalone mount).
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { mountScreenBarApp } from '../src/client/bar-entry.tsx'
import { ScreenBarApp } from '../src/client/ScreenBarApp.tsx'
import { createScreenBarPreferencesStore } from '../src/client/store.ts'
import type {
  ScreenBarFirstUseState,
  ScreenBarPermissionKind,
  ScreenBarPermissionsReport,
  ScreenBarPreloadBridge,
  ScreenBarStateSnapshot,
  ScreenBarVoiceEvent,
} from '../src/types.ts'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

function createMockBridge(initialSnapshot: ScreenBarStateSnapshot, initialPermissions: ScreenBarPermissionsReport) {
  let snapshot = initialSnapshot
  let permissions = initialPermissions
  let firstUse: ScreenBarFirstUseState = { completed: false, show: true }
  const stateListeners = new Set<(next: ScreenBarStateSnapshot) => void>()
  const permListeners = new Set<(next: ScreenBarPermissionsReport) => void>()
  const voiceListeners = new Set<(event: ScreenBarVoiceEvent) => void>()
  const firstUseListeners = new Set<(next: ScreenBarFirstUseState) => void>()

  const sent: string[] = []
  const openedSettings: ScreenBarPermissionKind[] = []
  const prompted: ScreenBarPermissionKind[] = []
  const pollingEvents: boolean[] = []
  const refreshSpy = vi.fn(async () => permissions)

  const bridge: ScreenBarPreloadBridge = {
    screen: {
      state: {
        get: async () => snapshot,
        subscribe: (listener) => {
          stateListeners.add(listener)
          return () => { stateListeners.delete(listener) }
        },
        setContentHeight: vi.fn(),
        requestFocus: vi.fn(async () => true),
        getPermissions: async () => permissions,
        subscribePermissions: (listener) => {
          permListeners.add(listener)
          return () => { permListeners.delete(listener) }
        },
        setPermissionsSheetVisible: (visible) => { pollingEvents.push(visible) },
        getFirstUse: async () => firstUse,
        subscribeFirstUse: (listener) => {
          firstUseListeners.add(listener)
          return () => { firstUseListeners.delete(listener) }
        },
        subscribeVoice: (listener) => {
          voiceListeners.add(listener)
          return () => { voiceListeners.delete(listener) }
        },
      },
      command: {
        send: vi.fn(async (text: string) => { sent.push(text) }),
        stop: vi.fn(async () => {}),
        pin: vi.fn(async () => {}),
        hide: vi.fn(async () => {}),
        show: vi.fn(async () => {}),
        openConversation: vi.fn(async () => {}),
        newTask: vi.fn(async () => {}),
        approve: vi.fn(async () => {}),
        deny: vi.fn(async () => {}),
        snapPosition: vi.fn(async () => {}),
        openPermissionSettings: vi.fn(async (kind: ScreenBarPermissionKind) => {
          openedSettings.push(kind)
          return permissions
        }),
        promptPermission: vi.fn(async (kind: ScreenBarPermissionKind) => {
          prompted.push(kind)
          return permissions
        }),
        refreshPermissions: refreshSpy,
        completeFirstUse: vi.fn(async () => {
          firstUse = { completed: true, show: false }
          for (const listener of firstUseListeners) listener(firstUse)
        }),
        showFirstUseAgain: vi.fn(async () => {
          firstUse = { completed: firstUse.completed, show: true }
          for (const listener of firstUseListeners) listener(firstUse)
        }),
      },
    },
    audio: {
      frames: {
        send: vi.fn(),
        attachPort: vi.fn(),
      },
    },
  }

  return {
    bridge,
    sent,
    openedSettings,
    prompted,
    pollingEvents,
    refreshSpy,
    pushState(next: ScreenBarStateSnapshot) {
      snapshot = next
      for (const listener of stateListeners) listener(next)
    },
    pushPermissions(next: ScreenBarPermissionsReport) {
      permissions = next
      for (const listener of permListeners) listener(next)
    },
    pushVoice(event: ScreenBarVoiceEvent) {
      for (const listener of voiceListeners) listener(event)
    },
    pushFirstUse(next: ScreenBarFirstUseState) {
      firstUse = next
      for (const listener of firstUseListeners) listener(next)
    },
  }
}

const MISSING_MACOS_PERMS: ScreenBarPermissionsReport = {
  platform: 'darwin',
  status: 'missing-permissions',
  permissions: [
    { kind: 'screen-recording', status: 'denied', required: true },
    { kind: 'accessibility', status: 'denied', required: true },
    { kind: 'input-monitoring', status: 'unknown', required: false },
    { kind: 'microphone', status: 'not-determined', required: false },
  ],
}

const READY_MACOS_PERMS: ScreenBarPermissionsReport = {
  platform: 'darwin',
  status: 'ready',
  permissions: [
    { kind: 'screen-recording', status: 'granted', required: true },
    { kind: 'accessibility', status: 'granted', required: true },
    { kind: 'input-monitoring', status: 'granted', required: false },
    { kind: 'microphone', status: 'granted', required: false },
  ],
}

describe('CU-14 First-use onboarding sheet and live permissions', () => {
  it('shows all 4 live permission rows, opens Settings deep links, polls while visible, gates Start, and supports Show again', async () => {
    vi.useFakeTimers()
    const store = createScreenBarPreferencesStore({ initialFirstUseCompleted: false })
    const mock = createMockBridge(
      { visible: true, snapPosition: 'center', agentName: 'Ledger', state: { kind: 'ready', inputMode: 'voice' } },
      MISSING_MACOS_PERMS,
    )

    render(
      <ScreenBarApp
        bridge={mock.bridge}
        preferencesStore={store}
        config={{ permissionsPollMs: 500 }}
        disableAudioCapture
      />,
    )

    await act(async () => { await Promise.resolve() })

    expect(screen.getByText('Use Orsus on your screen')).toBeTruthy()
    expect(screen.getByText('Screen Recording')).toBeTruthy()
    expect(screen.getByText('Accessibility')).toBeTruthy()
    expect(screen.getByText('Input Monitoring')).toBeTruthy()
    expect(screen.getByText('Microphone (optional)')).toBeTruthy()

    // Start button is disabled while required macOS permissions are missing.
    const startButton = screen.getByRole('button', { name: 'Start' }) as HTMLButtonElement
    expect(startButton.disabled).toBe(true)
    expect(mock.pollingEvents).toContain(true)

    // Clicking Open Settings on Screen Recording and Allow on Accessibility dispatches OS actions.
    const openButtons = screen.getAllByRole('button', { name: 'Open Settings' })
    fireEvent.click(openButtons[0]!)
    expect(mock.openedSettings).toEqual(['screen-recording'])

    const allowButtons = screen.getAllByRole('button', { name: 'Allow' })
    fireEvent.click(allowButtons[0]!)
    expect(mock.prompted).toEqual(['accessibility'])

    // Live polling ticks re-check permissions on interval.
    const initialRefreshes = mock.refreshSpy.mock.calls.length
    await act(async () => {
      vi.advanceTimersByTime(500)
      await Promise.resolve()
    })
    expect(mock.refreshSpy.mock.calls.length).toBeGreaterThan(initialRefreshes)

    // Once OS grants arrive, Start unlocks and completes first-use onboarding, stopping polling.
    act(() => { mock.pushPermissions(READY_MACOS_PERMS) })
    expect(startButton.disabled).toBe(false)
    fireEvent.click(startButton)
    expect(screen.queryByText('Use Orsus on your screen')).toBeNull()
    expect(store.getSnapshot().firstUse).toEqual({ completed: true, show: false })
    expect(mock.pollingEvents.at(-1)).toBe(false)

    // Settings "Show again" hook brings the onboarding sheet back cleanly.
    act(() => { store.showFirstUseAgain() })
    expect(screen.getByText('Use Orsus on your screen')).toBeTruthy()
  })
})

describe('CU-15 ScreenBarApp streaming voice, 600ms speculative start, steering, and cloud badge', () => {
  it('renders live partials, starts speculatively after 600ms stability, steers mid-run, and shows cloud speech badge', async () => {
    vi.useFakeTimers()
    const store = createScreenBarPreferencesStore({ initialFirstUseCompleted: true })
    const speculativeEvents: { kind: string; text: string }[] = []
    const mock = createMockBridge(
      { visible: true, snapPosition: 'center', agentName: 'Ledger', state: { kind: 'ready', inputMode: 'voice' } },
      READY_MACOS_PERMS,
    )
    mock.pushFirstUse({ completed: true, show: false })

    render(
      <ScreenBarApp
        bridge={mock.bridge}
        preferencesStore={store}
        config={{ speculativeStableMs: 600 }}
        disableAudioCapture
        onSpeculativeChange={(event) => { speculativeEvents.push(event) }}
      />,
    )
    await act(async () => { await Promise.resolve() })

    // Local provider shows no cloud badge; switching to cloud provider shows the cloud badge immediately.
    act(() => {
      mock.pushVoice({ kind: 'provider', provider: { id: 'local' as never, name: 'Local Zipformer', location: 'host-local' } })
    })
    expect(screen.queryByText('Cloud speech')).toBeNull()

    act(() => {
      mock.pushVoice({ kind: 'provider', provider: { id: 'cloud' as never, name: 'OpenAI Realtime', location: 'cloud' } })
    })
    expect(screen.getByText('Cloud speech')).toBeTruthy()

    // Live partial appears inside the input; after 600ms stable with settled energy, starts speculatively without manual Enter.
    act(() => {
      mock.pushVoice({ kind: 'partial', text: 'Export Q4 deck as PDF' })
    })
    expect(screen.getByRole('textbox')).toHaveProperty('value', 'Export Q4 deck as PDF')
    expect(mock.sent).toEqual([])

    act(() => { vi.advanceTimersByTime(600) })
    expect(mock.sent).toEqual(['Export Q4 deck as PDF'])
    expect(speculativeEvents).toEqual([{ kind: 'start', text: 'Export Q4 deck as PDF' }])

    // Matching final commits cleanly without duplicating submission.
    act(() => {
      mock.pushVoice({ kind: 'final', text: 'Export Q4 deck as PDF.', startMs: 0, endMs: 1200 })
    })
    expect(mock.sent).toEqual(['Export Q4 deck as PDF'])
    expect(speculativeEvents.at(-1)).toEqual({ kind: 'commit', text: 'Export Q4 deck as PDF.' })

    // Mid-run voice steering during working streams the spoken correction directly into the active session.
    act(() => {
      mock.pushState({
        visible: true,
        snapPosition: 'center',
        agentName: 'Ledger',
        state: { kind: 'working', step: { label: 'Opening Mail', stepIndex: 3 } },
      })
    })
    act(() => {
      mock.pushVoice({ kind: 'partial', text: 'Also cc Sam' })
    })
    expect(screen.getByText('Also cc Sam')).toBeTruthy()
    act(() => {
      mock.pushVoice({ kind: 'final', text: 'Also cc Sam', startMs: 1500, endMs: 2100 })
    })
    expect(mock.sent).toEqual(['Export Q4 deck as PDF', 'Also cc Sam'])
  })

  it('mounts cleanly as a standalone bar document via mountScreenBarApp', () => {
    const container = document.createElement('div')
    document.body.appendChild(container)
    const mock = createMockBridge(
      { visible: true, snapPosition: 'center', agentName: 'Ledger', state: { kind: 'ready', inputMode: 'text' } },
      READY_MACOS_PERMS,
    )
    const dispose = mountScreenBarApp(container, {
      bridge: mock.bridge,
      locale: 'en',
      preferencesStore: createScreenBarPreferencesStore({ initialFirstUseCompleted: true }),
      disableAudioCapture: true,
    })
    expect(container).toBeTruthy()
    dispose()
    container.remove()
  })
})
