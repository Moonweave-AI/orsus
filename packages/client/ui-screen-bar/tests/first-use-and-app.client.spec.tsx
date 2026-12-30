// @vitest-environment jsdom
/**
 * Integration tests for CU-14 (first-use sheet, live permissions rows, OS Settings deep links,
 * live polling, and "Show again" hook) and CU-15 (ScreenBarApp interim partials, 600 ms speculative
 * start, mid-run steering, ⌘D push-to-talk/toggle, cloud speech badge, and standalone mount).
 */

import { afterEach, describe, expect, it, vi, beforeEach } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { ScreenBarVoiceCapture } from '../src/client/audio-worklet.ts'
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
  vi.restoreAllMocks()
  vi.useRealTimers()
})

function createMockBridge(initialSnapshot: ScreenBarStateSnapshot, initialPermissions: ScreenBarPermissionsReport) {
  const pin = vi.fn(async (_pinned: boolean) => {})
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
  const counters = { revealed: 0, relaunched: 0, stopped: 0 }

  const bridge: ScreenBarPreloadBridge = {
    screen: {
      state: {
        get: async () => snapshot,
        subscribe: (listener) => {
          stateListeners.add(listener)
          return () => { stateListeners.delete(listener) }
        },
        setContentHeight: vi.fn(),
        setOrbMode: vi.fn(),
        expandDock: vi.fn(),
        collapseDock: vi.fn(),
        setDockHold: vi.fn(),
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
        stop: vi.fn(async () => { counters.stopped++ }),
        pin,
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
        revealApp: vi.fn(async () => {
          counters.revealed++
          return permissions
        }),
        relaunchApp: vi.fn(async () => {
          counters.relaunched++
          return permissions
        }),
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
    pin,
    sent,
    openedSettings,
    prompted,
    pollingEvents,
    refreshSpy,
    get revealed() { return counters.revealed },
    get relaunched() { return counters.relaunched },
    get stopped() { return counters.stopped },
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
  appBundlePath: '/Applications/Orsus.app',
  permissions: [
    { kind: 'screen-recording', status: 'denied', required: true },
    { kind: 'accessibility', status: 'denied', required: true, stale: true },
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
  it('uses the Desktop locale on first load and switches in place without reconnecting or claiming to listen', async () => {
    const ready = { visible: true, snapPosition: 'center', state: { kind: 'ready', inputMode: 'voice' } } as const
    const mock = createMockBridge({ ...ready, locale: 'zh' }, MISSING_MACOS_PERMS)
    const subscribe = vi.spyOn(mock.bridge.screen.state, 'subscribe')
    const subscribeVoice = vi.spyOn(mock.bridge.screen.state, 'subscribeVoice')
    render(<ScreenBarApp bridge={mock.bridge} locale="en" disableAudioCapture />)
    await act(async () => { await Promise.resolve() })
    expect(document.documentElement.lang).toBe('zh-CN')
    expect(screen.getByText('在你的屏幕上使用 Orsus')).toBeTruthy()
    const input = screen.getByRole('textbox') as HTMLInputElement
    expect(input.placeholder).toBe('输入要 Orsus 做的事')
    fireEvent.change(input, { target: { value: 'Draft' } })
    act(() => { mock.pushVoice({ kind: 'error', code: 'component-blocked', message: 'component-blocked' }) })
    act(() => { mock.pushState({ ...ready, locale: 'en' }) })
    expect(document.documentElement.lang).toBe('en')
    expect(screen.getByText('Use Orsus on your screen')).toBeTruthy()
    expect(screen.getByRole('alert').textContent).toContain('did not run')
    expect(screen.getByRole('textbox')).toBe(input)
    expect(input.value).toBe('Draft')
    expect(input.placeholder).toBe('Type what Orsus should do')
    expect(screen.getByRole('region', { name: 'System permissions' }).tabIndex).toBe(0)
    expect(subscribe).toHaveBeenCalledOnce()
    expect(subscribeVoice).toHaveBeenCalledOnce()
    expect(mock.pollingEvents).toEqual([true])
  })

  it('shows one plain sentence, one action and the technical text behind details for a named reason', async () => {
    const mock = createMockBridge({ visible: true, snapPosition: 'center', state: { kind: 'idle' } }, MISSING_MACOS_PERMS)
    const show = vi.spyOn(mock.bridge.screen.command, 'show')
    render(<ScreenBarApp bridge={mock.bridge} locale="en" disableAudioCapture />)
    await act(async () => { await Promise.resolve() })
    act(() => { mock.pushVoice({ kind: 'error', code: 'preparing', message: 'preparing' }) })
    expect(screen.getByText(/It opens by itself/).closest('[role="status"]')).toBeTruthy()
    act(() => { mock.pushVoice({ kind: 'error', code: 'no-display', message: 'no-display', detail: 'EnumDisplayDevicesW' }) })
    expect(screen.getByRole('alert').textContent).toContain('No usable display')
    expect(screen.getByRole('alert').textContent).not.toMatch(/permission/i)
    expect(screen.getByText('EnumDisplayDevicesW').closest('details')?.open).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(show).toHaveBeenCalledOnce()
  })

  it('keeps the microphone off while dismissing setup and shows setup on the next open', async () => {
    const ready = { visible: true, snapPosition: 'center', state: { kind: 'ready', inputMode: 'voice' } } as const
    const mock = createMockBridge({ ...ready, locale: 'en' }, READY_MACOS_PERMS)
    const hide = vi.spyOn(mock.bridge.screen.command, 'hide')
    const start = vi.spyOn(ScreenBarVoiceCapture.prototype, 'start').mockResolvedValue(undefined)
    render(<ScreenBarApp bridge={mock.bridge} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Not now' }))
    await act(async () => { await Promise.resolve() })
    expect(hide).toHaveBeenCalledOnce()
    expect(start).not.toHaveBeenCalled()
    act(() => { mock.pushState({ ...ready, visible: false }) })
    act(() => { mock.pushState(ready) })
    expect(screen.getByRole('button', { name: 'Not now' })).toBeTruthy()
    expect(start).not.toHaveBeenCalled()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(hide).toHaveBeenCalledTimes(2)
  })

  it('announces listening only after capture starts and keeps the live microphone across language changes', async () => {
    const ready = { visible: true, snapPosition: 'center', state: { kind: 'ready', inputMode: 'voice' } } as const
    const mock = createMockBridge({ ...ready, locale: 'en' }, READY_MACOS_PERMS)
    mock.pushFirstUse({ completed: true, show: false })
    const permission = Promise.withResolvers<boolean>()
    const start = vi.spyOn(ScreenBarVoiceCapture.prototype, 'start').mockImplementation(async () => { await permission.promise })
    const active = vi.spyOn(ScreenBarVoiceCapture.prototype, 'isActive', 'get').mockReturnValue(true)
    const dispose = vi.spyOn(ScreenBarVoiceCapture.prototype, 'dispose').mockResolvedValue(undefined)
    const view = render(<ScreenBarApp bridge={mock.bridge} />)
    await act(async () => { await Promise.resolve() })
    expect(start).toHaveBeenCalledOnce()
    expect(active).not.toHaveBeenCalled()
    expect(screen.getByPlaceholderText('Type what Orsus should do')).toBeTruthy()
    await act(async () => { permission.resolve(true) })
    expect(screen.getByPlaceholderText('Listening… say or type what Orsus should do')).toBeTruthy()
    act(() => { mock.pushState({ ...ready, locale: 'zh' }) })
    expect(screen.getByPlaceholderText('在听… 说出或输入要 Orsus 做的事')).toBeTruthy()
    expect(start).toHaveBeenCalledOnce()
    expect(dispose).not.toHaveBeenCalled()
    view.unmount()
    expect(dispose).toHaveBeenCalledOnce()
  })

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

    // Each missing permission opens its exact pane; Accessibility also raises the system prompt first.
    const openButtons = screen.getAllByRole('button', { name: 'Open Settings' })
    fireEvent.click(openButtons[0]!)
    expect(mock.openedSettings).toEqual(['screen-recording'])
    fireEvent.click(openButtons[1]!)
    expect(mock.prompted).toEqual(['accessibility'])

    // The running bundle path and the stale-entry instructions are visible with Finder and relaunch actions.
    expect(screen.getByText('This copy of Orsus: /Applications/Orsus.app')).toBeTruthy()
    expect(screen.getByText(/already listed and on but still does not work/u)).toBeTruthy()
    expect(screen.getByText('Add again')).toBeTruthy()
    expect(screen.getByText(/An earlier build of Orsus was allowed/u)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Show Orsus in Finder' }))
    expect(mock.revealed).toBe(1)
    expect(mock.relaunched).toBe(0)
    fireEvent.click(screen.getByRole('button', { name: 'Quit and reopen' }))
    expect(mock.relaunched).toBe(1)

    // The renderer reads once on mount; main pushes later changes, so no renderer interval re-checks.
    const initialRefreshes = mock.refreshSpy.mock.calls.length
    await act(async () => {
      vi.advanceTimersByTime(5000)
      await Promise.resolve()
    })
    expect(mock.refreshSpy.mock.calls.length).toBe(initialRefreshes)

    // Cancel ends the session; Not now only hides the sheet.
    fireEvent.click(screen.getByRole('button', { name: 'Cancel and end' }))
    expect(mock.stopped).toBe(1)

    act(() => { mock.pushVoice({ kind: 'final', text: 'Late command', startMs: 0, endMs: 800 }) })
    expect(mock.sent).toEqual([])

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

describe('Task progress in the floating bar', () => {
  beforeEach(() => { window.localStorage.clear() })
  const initial: ScreenBarStateSnapshot = {
    visible: true, snapPosition: 'center', sessionId: 's1', locale: 'en', state: { kind: 'working' },
    live: { task: 'Sort files', thought: 'Checking files', operation: { kind: 'click', target: 'Private label' } },
  }

  async function start() {
    const mock = createMockBridge(initial, READY_MACOS_PERMS)
    mock.pushFirstUse({ completed: true, show: false })
    render(<ScreenBarApp bridge={mock.bridge} disableAudioCapture />)
    await screen.findByPlaceholderText('Sort files')
    fireEvent.click(screen.getByRole('button', { name: 'Show task progress' }))
    await screen.findByText('Checking files')
    return mock
  }

  it('keeps public steps through collapse, orb updates and pause, naming what each step acted on', async () => {
    const mock = await start()
    fireEvent.click(screen.getByRole('button', { name: 'Hide task details' }))
    const paused: ScreenBarStateSnapshot = {
      ...initial, state: { kind: 'paused', by: 'mouse', pinned: true, since: 1 },
      live: { task: 'Sort files', thought: 'Checking results', operation: { kind: 'look' } },
    }
    act(() => {
      mock.pushState({ ...initial, orbMode: true, live: { ...initial.live, thought: 'Sorting' } })
      mock.pushState({ ...paused, orbMode: true })
      mock.pushState(paused)
    })
    expect(screen.queryByText('Sorting')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Show task progress' }))
    expect(screen.getByText('Checking results')).toBeTruthy()
    const earlier = screen.getByRole('list', { name: 'Earlier steps' })
    expect(Array.from(earlier.children, item => item.querySelector('span:not([data-activity])')?.textContent))
      .toEqual(['Sorting', 'Clicking “Private label”', 'Checking files'])
    expect(mock.stopped).toBe(0)
    act(() => { mock.pushState({ ...paused, locale: 'zh' }) })
    expect(screen.getByRole('list', { name: '此前步骤' }).textContent).toContain('点击')
  })

  it('bounds the history and resets it across turns, tasks, sessions and completion', async () => {
    const mock = await start()
    const step = (n: number) => ({ ...initial, live: { task: 'Sort files', thought: `File ${n}` } })
    act(() => {
      for (let n = 1; n <= 65; n++) mock.pushState(step(n))
    })
    expect(screen.getByRole('list', { name: 'Earlier steps' }).children).toHaveLength(63)
    expect(screen.queryByText('File 1')).toBeNull()
    expect(screen.getByText('File 2')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Hide task details' }))
    act(() => {
      mock.pushState({ ...initial, live: { task: 'Sort files' } })
      mock.pushState(step(1))
    })
    // A folded list stays folded for the next task, until the person opens it again.
    expect(screen.queryByText('File 1')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Show task progress' }))
    expect(screen.getByText('File 1')).toBeTruthy()
    expect(screen.queryByText('File 65')).toBeNull()
    act(() => { mock.pushState({ ...initial, live: { task: 'Other task', thought: 'Other step' } }) })
    expect(screen.queryByText('File 1')).toBeNull()
    act(() => { mock.pushState({ ...initial, sessionId: 's2', live: { task: 'Other task', thought: 'Started' } }) })
    expect(screen.queryByText('Other step')).toBeNull()
    act(() => {
      mock.pushState({ ...initial, state: { kind: 'finished', outcome: 'done' }, sessionId: 's2' })
      mock.pushState({ ...initial, sessionId: 's2', live: { task: 'Other task', thought: 'Reopened' } })
    })
    expect(screen.queryByText('Started')).toBeNull()
  })
})

describe('Steps, take-over and limits in the floating bar', () => {
  // The folded choice is remembered across bars.
  beforeEach(() => { window.localStorage.clear() })
  const working: ScreenBarStateSnapshot = {
    visible: true, snapPosition: 'center', sessionId: 's1', locale: 'en', state: { kind: 'working' },
    live: { task: 'File the report', operation: { kind: 'capture' } },
  }

  async function start(permissions: ScreenBarPermissionsReport = READY_MACOS_PERMS) {
    const mock = createMockBridge(working, permissions)
    mock.pushFirstUse({ completed: true, show: false })
    const view = render(<ScreenBarApp bridge={mock.bridge} disableAudioCapture />)
    await screen.findByPlaceholderText('File the report')
    fireEvent.click(screen.getByRole('button', { name: /Show task progress|展开任务进度/iu }))
    await screen.findByRole('group', { name: /progress|step/iu })
    return { mock, view }
  }

  it('gives a screenshot to its step, opens it large and keeps it in the finished review', async () => {
    const { mock } = await start()
    act(() => { mock.pushState({ ...working, live: { ...working.live, picture: { id: 'a1', url: 'data:image/png;base64,AA==' } } }) })
    const open = screen.getByRole('button', { name: 'Show the picture large' })
    fireEvent.click(open)
    expect(screen.getByRole('button', { name: 'Close the large picture' }).getAttribute('aria-expanded')).toBe('true')
    const { live: _live, ...idle } = working
    act(() => { mock.pushState({ ...idle, state: { kind: 'finished', outcome: 'failed' } }) })
    fireEvent.click(screen.getByRole('button', { name: /review steps/iu }))
    expect(screen.getByRole('button', { name: 'Show the picture large' })).toBeTruthy()
  })

  it('records what the person did while in control, by mouse or keyboard', async () => {
    const { mock } = await start()
    act(() => {
      mock.pushState({ ...working, state: { kind: 'paused', by: 'keyboard', pinned: true, since: Date.now() - 4000 } })
      mock.pushState(working)
    })
    expect(screen.getByRole('list', { name: 'Earlier steps' }).textContent).toMatch(/You used the keyboard for \d+ s/u)
  })

  it('shows a waiting question with a way to answer even when steps are folded', async () => {
    const { mock } = await start()
    fireEvent.click(screen.getByRole('button', { name: 'Hide task details' }))
    act(() => { mock.pushState({ ...working, live: { task: 'File the report', operation: { kind: 'ask', target: 'Which folder?' } } }) })
    expect(screen.getByText('Needs your answer: Which folder?')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Answer' })).toBeTruthy()
  })

  it('says what Wayland does not allow and names Ctrl keys outside macOS', async () => {
    await start({
      platform: 'linux', status: 'degraded', sessionType: 'wayland', permissions: [],
      portals: { globalShortcuts: false, screenCast: true, remoteDesktop: true },
    })
    expect(screen.getByText(/Wayland does not let this bar stay on top/u)).toBeTruthy()
    expect(screen.getByText('This system offers no global shortcut. Use the buttons on the bar.')).toBeTruthy()
    expect(screen.getByText('Linux cannot hide this bar from screenshots.')).toBeTruthy()
  })

  it('opens a resting bar when Stop or take-over fails, so the failure is not hidden in the icon', async () => {
    const { mock } = await start()
    const expand = vi.spyOn(mock.bridge.screen.state, 'expandDock')
    vi.spyOn(mock.bridge.screen.command, 'pin').mockRejectedValue(new Error('offline'))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Take over' })) })
    expect(expand).not.toHaveBeenCalled()
    act(() => { mock.pushState({ ...working, orbMode: false, docked: true }) })
    expect(expand).toHaveBeenCalled()
  })

  it('words the first-use system notice in the bar language, not in the English of the shell', async () => {
    const { mock } = await start({
      platform: 'linux', status: 'unavailable', sessionType: 'unknown', permissions: [],
      portals: { globalShortcuts: false, screenCast: false, remoteDesktop: false },
      notice: 'Unable to determine Linux display session type (XDG_SESSION_TYPE).',
    })
    act(() => { mock.pushState({ ...working, locale: 'zh', state: { kind: 'ready' } }) })
    expect(screen.getByText('无法识别当前的 Linux 桌面类型，这里不能全屏操作电脑。')).toBeTruthy()
    expect(screen.queryByText(/XDG_SESSION_TYPE/u)).toBeNull()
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
      mock.pushVoice({ kind: 'provider', provider: { id: 'local', name: 'Local Zipformer', location: 'host-local' } })
    })
    expect(screen.queryByText('Cloud speech')).toBeNull()

    act(() => {
      mock.pushVoice({ kind: 'provider', provider: { id: 'cloud', name: 'OpenAI Realtime', location: 'cloud' } })
    })
    expect(screen.getByText('Cloud speech')).toBeTruthy()

    // Live partial appears inside the input; after 600ms stable with settled energy, starts speculatively without manual Enter.
    act(() => {
      mock.pushVoice({ kind: 'partial', text: 'Export Q4 deck as PDF' })
    })
    expect(screen.getByRole('textbox')).toHaveProperty('value', 'Export Q4 deck as PDF')
    expect(mock.sent).toEqual([])

    act(() => { vi.advanceTimersByTime(600) })
    expect(mock.sent).toEqual([])
    expect(speculativeEvents).toEqual([{ kind: 'start', text: 'Export Q4 deck as PDF' }])

    // Matching final commits cleanly without duplicating submission.
    act(() => {
      mock.pushVoice({ kind: 'final', text: 'Export Q4 deck as PDF.', startMs: 0, endMs: 1200 })
    })
    expect(mock.sent).toEqual(['Export Q4 deck as PDF.'])
    expect(speculativeEvents.at(-1)).toEqual({ kind: 'commit', text: 'Export Q4 deck as PDF.' })

    act(() => { mock.pushVoice({ kind: 'error', code: 'prompt-failed', message: 'internal' }) })
    expect(screen.getByRole('alert').textContent).toContain('Check the conversation')
    expect(screen.queryByText('internal')).toBeNull()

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
    expect(mock.sent).toEqual(['Export Q4 deck as PDF.', 'Also cc Sam'])
  })

  it('does not echo window size acknowledgements or reopen a finished task when expanding', async () => {
    const initial: ScreenBarStateSnapshot = {
      visible: true, snapPosition: 'center', agentName: 'Ledger',
      state: { kind: 'working', step: { label: 'Reading', stepIndex: 1 } },
    }
    const mock = createMockBridge(initial, READY_MACOS_PERMS)
    mock.pushFirstUse({ completed: true, show: false })
    const hideCommand = vi.spyOn(mock.bridge.screen.command, 'hide')
    const showCommand = vi.spyOn(mock.bridge.screen.command, 'show')
    const changeSize = vi.spyOn(mock.bridge.screen.state, 'setOrbMode')
    render(<ScreenBarApp bridge={mock.bridge} locale="en" disableAudioCapture />)
    const hide = await screen.findByRole('button', { name: 'Minimize controls' })
    fireEvent.click(hide)
    expect(hideCommand).toHaveBeenCalledOnce()
    act(() => { mock.pushState({ ...initial, orbMode: true }) })
    fireEvent.click(screen.getByRole('button', { name: /Point at or click to open/ }))
    expect(showCommand).toHaveBeenCalledOnce()
    for (const orbMode of [false, true, false]) act(() => { mock.pushState({ ...initial, orbMode }) })
    expect(changeSize).not.toHaveBeenCalled()
    expect(hideCommand).toHaveBeenCalledOnce()
    expect(showCommand).toHaveBeenCalledOnce()
    const finished: ScreenBarStateSnapshot = { ...initial, state: { kind: 'finished', outcome: 'done' } }
    act(() => { mock.pushState(finished) })
    fireEvent.click(screen.getByRole('button', { name: 'Minimize controls' }))
    act(() => { mock.pushState({ ...finished, orbMode: true }) })
    fireEvent.click(screen.getByRole('button', { name: /Point at or click to open/ }))
    expect(changeSize).toHaveBeenCalledTimes(2)
    expect(changeSize).toHaveBeenNthCalledWith(1, true)
    expect(changeSize).toHaveBeenNthCalledWith(2, false)
    expect(showCommand).toHaveBeenCalledOnce()
  })

  it('opens a hover-docked icon locally, holds the bar while typing, and opens on heard speech', async () => {
    const initial: ScreenBarStateSnapshot = {
      visible: true, snapPosition: 'center', agentName: 'Ledger', docked: false,
      state: { kind: 'working', step: { label: 'Reading', stepIndex: 1 } },
    }
    const mock = createMockBridge({ ...initial, state: { kind: 'ready', inputMode: 'voice' } }, READY_MACOS_PERMS)
    mock.pushFirstUse({ completed: true, show: false })
    const expandDock = vi.spyOn(mock.bridge.screen.state, 'expandDock')
    const collapseDock = vi.spyOn(mock.bridge.screen.state, 'collapseDock')
    const setDockHold = vi.spyOn(mock.bridge.screen.state, 'setDockHold')
    const showCommand = vi.spyOn(mock.bridge.screen.command, 'show')
    const hideCommand = vi.spyOn(mock.bridge.screen.command, 'hide')
    render(<ScreenBarApp bridge={mock.bridge} locale="en" disableAudioCapture />)
    const input = await screen.findByRole('textbox')
    await vi.waitFor(() => { expect(setDockHold).toHaveBeenCalled() })

    // A draft or a focused input holds the open bar; the ready input starts focused.
    fireEvent.blur(input)
    expect(setDockHold).toHaveBeenLastCalledWith(false)
    fireEvent.change(input, { target: { value: 'also cc Sam' } })
    expect(setDockHold).toHaveBeenLastCalledWith(true)
    fireEvent.change(input, { target: { value: '' } })
    expect(setDockHold).toHaveBeenLastCalledWith(false)
    fireEvent.focus(input)
    expect(setDockHold).toHaveBeenLastCalledWith(true)
    fireEvent.blur(input)
    expect(setDockHold).toHaveBeenLastCalledWith(false)
    act(() => { mock.pushState(initial) })

    // Hover-docked: the icon and the in-bar shortcut open it without a Host command.
    act(() => { mock.pushState({ ...initial, docked: true }) })
    const icon = screen.getByRole('button', { name: 'Ledger is working · Point at or click to open (⌃⌥Space)' })
    expect(icon.getAttribute('data-dock-status')).toBe('working')
    fireEvent.click(icon)
    fireEvent.keyDown(window, { ctrlKey: true, altKey: true, code: 'Space' })
    expect(expandDock).toHaveBeenCalledTimes(2)
    expect(showCommand).not.toHaveBeenCalled()

    // Interim speech opens the icon so the words are visible.
    act(() => { mock.pushVoice({ kind: 'partial', text: 'Stop after this' }) })
    expect(expandDock).toHaveBeenCalledTimes(3)

    // Collapsed explicitly and opened by hover: the shortcut docks it locally.
    act(() => { mock.pushState({ ...initial, orbMode: true, docked: false }) })
    expect(screen.getByRole('button', { name: 'Minimize controls' })).toBeTruthy()
    fireEvent.keyDown(window, { ctrlKey: true, altKey: true, code: 'Space' })
    expect(collapseDock).toHaveBeenCalledOnce()
    expect(hideCommand).not.toHaveBeenCalled()
  })

  it('keeps provider failures local and allows a typed retry', async () => {
    const mock = createMockBridge(
      { visible: true, snapPosition: 'center', state: { kind: 'ready', inputMode: 'voice' } },
      READY_MACOS_PERMS,
    )
    mock.pushFirstUse({ completed: true, show: false })
    render(<ScreenBarApp bridge={mock.bridge} disableAudioCapture />)
    await act(async () => { await Promise.resolve() })
    act(() => { mock.pushVoice({ kind: 'error', code: 'speech-stream-unavailable', message: 'backend detail' }) })
    expect(screen.getByRole('alert').textContent).toContain('Voice recognition is not enabled yet')
    expect(screen.queryByText(/backend detail/)).toBeNull()
    const input = screen.getByRole('textbox')
    fireEvent.change(input, { target: { value: 'Open the folder' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(mock.sent).toEqual(['Open the folder'])
  })

  it('ends a held voice shortcut when the bar window loses focus', async () => {
    const mock = createMockBridge(
      { visible: true, snapPosition: 'center', state: { kind: 'ready', inputMode: 'text' } },
      READY_MACOS_PERMS,
    )
    mock.pushFirstUse({ completed: true, show: false })
    const start = vi.spyOn(ScreenBarVoiceCapture.prototype, 'start').mockResolvedValue(undefined)
    const dispose = vi.spyOn(ScreenBarVoiceCapture.prototype, 'dispose').mockResolvedValue(undefined)
    render(<ScreenBarApp bridge={mock.bridge} />)
    await act(async () => { await Promise.resolve() })
    start.mockClear()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1000)
    fireEvent.keyDown(window, { key: 'd', metaKey: true })
    expect(start).toHaveBeenCalledOnce()
    dispose.mockClear()
    clock.mockReturnValue(5000)
    fireEvent.blur(window)
    expect(dispose).toHaveBeenCalledOnce()
    clock.mockRestore()
    start.mockRestore()
    dispose.mockRestore()
  })

  it('returns an undelivered instruction to the text field, after a new task when the bar shows none', async () => {
    const ready: ScreenBarStateSnapshot = {
      visible: true, snapPosition: 'center', agentName: 'Ledger', state: { kind: 'ready', inputMode: 'text' },
    }
    const mock = createMockBridge(ready, READY_MACOS_PERMS)
    mock.pushFirstUse({ completed: true, show: false })
    render(<ScreenBarApp
      bridge={mock.bridge}
      locale="en"
      preferencesStore={createScreenBarPreferencesStore({ initialFirstUseCompleted: true })}
      disableAudioCapture
    />)
    await act(async () => {})
    act(() => { mock.pushState({ ...ready, state: { kind: 'finished', outcome: 'failed' } }) })
    act(() => { mock.pushVoice({ kind: 'error', code: 'prompt-failed', message: 'internal', text: 'Export the deck' }) })
    expect(screen.getByRole('alert').textContent).toContain('Your text is kept')
    expect(screen.getByText('Export the deck')).toBeTruthy()
    act(() => { mock.pushState({ ...ready, state: { kind: 'idle' } }) })
    act(() => { mock.pushState(ready) })
    expect(screen.getByRole<HTMLInputElement>('textbox').value).toBe('Export the deck')
  })

  it('keeps a restored instruction when the running task ends before it is sent again', async () => {
    const working: ScreenBarStateSnapshot = {
      visible: true, snapPosition: 'center', agentName: 'Ledger', state: { kind: 'working' },
    }
    const mock = createMockBridge(working, READY_MACOS_PERMS)
    mock.pushFirstUse({ completed: true, show: false })
    render(<ScreenBarApp
      bridge={mock.bridge}
      locale="en"
      preferencesStore={createScreenBarPreferencesStore({ initialFirstUseCompleted: true })}
      disableAudioCapture
    />)
    await act(async () => {})
    act(() => { mock.pushVoice({ kind: 'error', code: 'prompt-failed', message: 'internal', text: 'Only page one' }) })
    expect(screen.getByRole<HTMLInputElement>('textbox').value).toBe('Only page one')
    act(() => { mock.pushState({ ...working, state: { kind: 'finished', outcome: 'done' } }) })
    act(() => { mock.pushState({ ...working, state: { kind: 'ready', inputMode: 'text' } }) })
    expect(screen.getByRole<HTMLInputElement>('textbox').value).toBe('Only page one')
  })

  it('keeps every instruction that failed while the bar showed no text field', async () => {
    const ready: ScreenBarStateSnapshot = {
      visible: true, snapPosition: 'center', agentName: 'Ledger', state: { kind: 'ready', inputMode: 'text' },
    }
    const mock = createMockBridge(ready, READY_MACOS_PERMS)
    mock.pushFirstUse({ completed: true, show: false })
    render(<ScreenBarApp
      bridge={mock.bridge}
      locale="en"
      preferencesStore={createScreenBarPreferencesStore({ initialFirstUseCompleted: true })}
      disableAudioCapture
    />)
    await act(async () => {})
    act(() => { mock.pushState({ ...ready, state: { kind: 'finished', outcome: 'failed' } }) })
    act(() => { mock.pushVoice({ kind: 'error', code: 'prompt-failed', message: 'internal', text: 'Export the deck' }) })
    act(() => { mock.pushVoice({ kind: 'error', code: 'prompt-failed', message: 'internal', text: 'and mail it' }) })
    act(() => { mock.pushState({ ...ready, state: { kind: 'idle' } }) })
    act(() => { mock.pushState(ready) })
    expect(screen.getByRole<HTMLInputElement>('textbox').value).toBe('Export the deck and mail it')
  })

  it('reports a rejected send and returns the typed instruction to the field', async () => {
    const working: ScreenBarStateSnapshot = {
      visible: true, snapPosition: 'center', agentName: 'Ledger', state: { kind: 'working' },
    }
    const mock = createMockBridge(working, READY_MACOS_PERMS)
    mock.pushFirstUse({ completed: true, show: false })
    const send = vi.spyOn(mock.bridge.screen.command, 'send').mockRejectedValue(new Error('channel closed'))
    render(<ScreenBarApp
      bridge={mock.bridge}
      locale="en"
      preferencesStore={createScreenBarPreferencesStore({ initialFirstUseCompleted: true })}
      disableAudioCapture
    />)
    await act(async () => {})
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Use the blue template' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Send instruction' })) })
    expect(send).toHaveBeenCalledExactlyOnceWith('Use the blue template')
    expect(screen.getByRole('alert').textContent).toContain('Your text is kept')
    expect(screen.getByRole<HTMLInputElement>('textbox').value).toBe('Use the blue template')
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

  it('replaces macOS modifier glyphs on Windows and ignores IME 229 and AltGr shortcuts', async () => {
    const winPerms: ScreenBarPermissionsReport = {
      platform: 'win32',
      status: 'not-required',
      message: 'nothing to grant',
      permissions: [{ kind: 'screen-recording', status: 'granted', required: true }],
    }
    const mock = createMockBridge(
      { visible: true, snapPosition: 'center', shortcutLabel: '⌥Space', state: { kind: 'ready', inputMode: 'voice' } },
      winPerms,
    )
    mock.pushFirstUse({ completed: true, show: false })
    render(<ScreenBarApp
      bridge={mock.bridge}
      locale="zh"
      preferencesStore={createScreenBarPreferencesStore({ initialFirstUseCompleted: true })}
      disableAudioCapture
    />)
    await act(async () => { await Promise.resolve() })
    expect(document.body.textContent).not.toMatch(/[⌘⌥⌃]/u)

    const setOrbMode = vi.spyOn(mock.bridge.screen.state, 'setOrbMode')
    // AltGraph+Space and IME 229 must not toggle orb mode or voice mode
    const altGrSpace = new KeyboardEvent('keydown', {
      code: 'Space', key: ' ', ctrlKey: true, altKey: true, bubbles: true, cancelable: true,
    })
    vi.spyOn(altGrSpace, 'getModifierState').mockImplementation(mod => mod === 'AltGraph')
    window.dispatchEvent(altGrSpace)
    fireEvent.keyDown(window, { code: 'Space', key: ' ', ctrlKey: true, altKey: true, keyCode: 229 })
    expect(setOrbMode).not.toHaveBeenCalled()
    // AltGr+D (ctrlKey + altKey) must not trigger Ctrl+D push-to-talk
    const altGrD = new KeyboardEvent('keydown', {
      key: 'd', ctrlKey: true, altKey: true, bubbles: true, cancelable: true,
    })
    window.dispatchEvent(altGrD)
    expect(altGrD.defaultPrevented).toBe(false)
  })

  it('guides speech-model download with progress and cancel, auto-starts listening when ready, supports device chooser, pauses on stop words, and runs post-approval recovery actions', async () => {
    const store = createScreenBarPreferencesStore({ initialFirstUseCompleted: true })
    const mock = createMockBridge(
      {
        visible: true,
        snapPosition: 'center',
        agentName: 'Ledger',
        speechReadiness: { kind: 'readiness', phase: 'unprepared', totalBytes: 245_000_000 },
        state: { kind: 'working', step: { label: 'Editing document', stepIndex: 1 } },
      },
      READY_MACOS_PERMS,
    )
    mock.pushFirstUse({ completed: true, show: false })
    const prepareSpeech = vi.fn(async () => {})
    const cancelSpeechPreparation = vi.fn(async () => {})
    const continueNow = vi.fn(async () => {})
    const askAgain = vi.fn(async () => {})
    Object.assign(mock.bridge.screen.command, {
      prepareSpeech,
      cancelSpeechPreparation,
      continueNow,
      askAgain,
    })

    const startSpy = vi.spyOn(ScreenBarVoiceCapture.prototype, 'start').mockResolvedValue(undefined)
    vi.spyOn(ScreenBarVoiceCapture.prototype, 'isActive', 'get').mockReturnValue(true)
    vi.spyOn(ScreenBarVoiceCapture.prototype, 'dispose').mockResolvedValue(undefined)

    const originalMediaDevices = navigator.mediaDevices
    Object.defineProperty(navigator, 'mediaDevices', {
      value: {
        enumerateDevices: vi.fn(async () => [
          { kind: 'audioinput', deviceId: 'usb-shure', label: 'Shure MV7' },
        ]),
      },
      configurable: true,
    })

    try {
      render(<ScreenBarApp bridge={mock.bridge} locale="en" preferencesStore={store} />)
      await act(async () => { await Promise.resolve() })

      // Model is unprepared -> capture does NOT start yet; one plain sentence + one Download button is shown.
      expect(startSpy).not.toHaveBeenCalled()
      expect(screen.getByText(/Download the speech model \(~245 MB\)/u)).toBeTruthy()
      fireEvent.click(screen.getByRole('button', { name: 'Download speech model' }))
      expect(prepareSpeech).toHaveBeenCalledOnce()

      // Byte progress updates live with Cancel button.
      act(() => {
        mock.pushVoice({ kind: 'readiness', phase: 'preparing', completedBytes: 84_000_000, totalBytes: 245_000_000 })
      })
      expect(screen.getByText(/Downloading speech model \(84 MB \/ 245 MB\)/u)).toBeTruthy()
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
      expect(cancelSpeechPreparation).toHaveBeenCalledOnce()

      // As soon as readiness becomes 'ready', microphone capture starts automatically without another click!
      act(() => {
        mock.pushVoice({ kind: 'readiness', phase: 'ready' })
      })
      await vi.waitFor(() => { expect(startSpy).toHaveBeenCalledOnce() })

      // Whole-utterance stop word from a partial pauses immediately via pin(true) without sending a steering prompt.
      act(() => { mock.pushVoice({ kind: 'partial', text: '停' }) })
      expect(mock.pin).toHaveBeenCalledWith(true)
      expect(screen.getByText('Paused: heard “停”')).toBeTruthy()
      act(() => { mock.pushVoice({ kind: 'final', text: '停', startMs: 0, endMs: 250 }) })
      expect(mock.sent).toEqual([])

      // Post-approval notices invoke continueNow and askAgain in one click.
      act(() => { mock.pushVoice({ kind: 'error', code: 'paused-after-approval', message: 'paused-after-approval' }) })
      fireEvent.click(screen.getByRole('button', { name: 'Continue now' }))
      expect(continueNow).toHaveBeenCalledOnce()

      act(() => { mock.pushVoice({ kind: 'error', code: 'target-changed', message: 'target-changed' }) })
      fireEvent.click(screen.getByRole('button', { name: 'Ask again' }))
      expect(askAgain).toHaveBeenCalledOnce()

      // OS-denied microphone shows single-button fix to Open Microphone Settings.
      act(() => {
        mock.pushPermissions({
          ...READY_MACOS_PERMS,
          permissions: READY_MACOS_PERMS.permissions.map(row =>
            row.kind === 'microphone' ? { ...row, status: 'denied' } : row),
        })
      })
      expect(screen.getByText('Microphone access is turned off in system settings.')).toBeTruthy()
      fireEvent.click(screen.getByRole('button', { name: 'Open Microphone Settings' }))
      expect(mock.openedSettings).toContain('microphone')

      // Typing in the bar while working holds agent OS input via pin(true) and releases via pin(false) after sending.
      mock.pin.mockClear()
      act(() => {
        mock.pushState({
          visible: true,
          snapPosition: 'center',
          agentName: 'Ledger',
          state: { kind: 'working', step: { label: 'Typing in Notes', stepIndex: 2 } },
        })
      })
      const barInput = screen.getByRole('textbox')
      fireEvent.focus(barInput)
      fireEvent.change(barInput, { target: { value: 'Add bullet points' } })
      expect(mock.pin).toHaveBeenCalledExactlyOnceWith(true)
      act(() => {
        mock.pushState({
          visible: true,
          snapPosition: 'center',
          agentName: 'Ledger',
          state: { kind: 'paused', by: 'manual', pinned: true, since: 10 },
        })
      })
      fireEvent.keyDown(barInput, { key: 'Enter' })
      expect(mock.pin).toHaveBeenLastCalledWith(false)
      expect(mock.sent).toContain('Add bullet points')
    } finally {
      Object.defineProperty(navigator, 'mediaDevices', { value: originalMediaDevices, configurable: true })
    }
  })
})
