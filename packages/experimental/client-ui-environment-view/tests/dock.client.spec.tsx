// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, within } from '@testing-library/react'
import { useSyncExternalStore } from 'react'
import type { TranslateNS } from '@moonweaveai/orsus-client-locale/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DeskListSnapshot, DeskThumbnailBatch } from '../src/types.ts'
import { computeComputerDockLayout, MIN_CONVERSATION_COLUMN_PX, nextComputerDockSize } from '../src/client/dock-layout.ts'
import { EnvironmentTab, type EnvironmentTabProps } from '../src/client/EnvironmentTab.tsx'
import { en } from '../src/client/locales.ts'
import { EnvironmentViewModel, type EnvironmentViewRemote } from '../src/client/model.ts'
import { FakeRemote, ok, SESSION } from './support/client-fakes.client.ts'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const enTable: Record<string, string> = en
const t = ((key: string, params?: Readonly<Record<string, string | number>>): string => {
  let text = enTable[key] ?? key
  if (params !== undefined) {
    for (const [k, v] of Object.entries(params)) {
      text = text.replaceAll(`{${k}}`, String(v))
    }
  }
  return text
}) as TranslateNS<'environmentView'>

function makeDeskSnapshot(overrides: Partial<DeskListSnapshot> = {}): DeskListSnapshot {
  return {
    desks: [
      {
        id: 'tab',
        place: 'tab',
        label: 'Sign in to GitHub',
        provider: 'electron-tab',
        status: 'running',
        runState: 'signin',
        url: 'https://github.com/login',
        title: 'Sign in to GitHub',
        signIn: {
          active: true,
          tabId: 'tab-1',
          kind: 'password',
          siteOrigin: 'https://github.com',
          cue: 'input[type=password]',
          startedAt: Date.now() - 5000,
          reparentedToDock: true,
        },
      },
      {
        id: 'mine',
        place: 'mine',
        label: 'This computer',
        provider: 'host',
        status: 'running',
        runState: 'idle',
      },
      {
        id: 'vm:res-scout',
        place: 'own',
        label: 'Scout’s computer',
        agentName: 'Scout',
        residentId: 'res-scout',
        environmentId: 'env-scout-1',
        provider: 'docker',
        sizePreset: 'medium',
        specSummary: '4 vCPU · 8 GiB',
        status: 'running',
        runState: 'idle',
      },
      {
        id: 'vm:res-writer',
        place: 'own',
        label: 'Writer’s computer',
        agentName: 'Writer',
        residentId: 'res-writer',
        environmentId: 'env-writer-1',
        provider: 'docker',
        sizePreset: 'small',
        specSummary: '2 vCPU · 4 GiB',
        status: 'suspended',
        runState: 'asleep',
      },
    ],
    activeDeskId: 'tab',
    agentsWithoutComputer: [{ residentId: 'res-analyst', name: 'Analyst', role: 'Data' }],
    containerRuntime: {
      available: false,
      errorCode: 'ENVIRONMENT_PROVIDER_UNAVAILABLE',
      platform: 'macos',
      message: 'No local container runtime was detected.',
      installOptions: [
        { id: 'orbstack', label: 'OrbStack', command: 'brew install --cask orbstack', recommended: true },
        { id: 'docker-desktop', label: 'Docker Desktop', command: 'brew install --cask docker' },
      ],
      canProvisionLocalContainer: false,
      hasAlternativeIsolatedProvider: true,
      otherProviders: ['ssh'],
      defaultSizePreset: 'medium',
    },
    thumbnailIntervalMs: 2000,
    thumbnailWidth: 152,
    thumbnailHeight: 95,
    ...overrides,
  }
}

function renderDock(model: EnvironmentViewModel) {
  function Harness() {
    const useView = <S,>(selector: (state: ReturnType<EnvironmentViewModel['state']['getSnapshot']>) => S): S =>
      useSyncExternalStore(
        listener => model.state.subscribe(listener),
        () => selector(model.state.getSnapshot()),
        () => selector(model.state.getSnapshot()),
      )
    const props = {
      sessionId: SESSION,
      model,
      useView,
      t,
    } as EnvironmentTabProps
    return <EnvironmentTab {...props} />
  }
  return render(<Harness />)
}

describe('DK-1 / DK-2 / DK-3 / BT-2 Computer Dock, Desktop Strip, Lifecycle, and Sign-In Handoff', () => {
  it('enforces the >= 400px conversation column invariant across all viewport widths and dock postures', () => {
    for (const viewport of [1600, 1280, 1024, 768, 560, 400]) {
      for (const size of ['chip', 'docked', 'expanded'] as const) {
        const layout = computeComputerDockLayout(viewport, size)
        expect(layout.conversationWidthPx, `${size} at ${viewport}px`).toBeGreaterThanOrEqual(MIN_CONVERSATION_COLUMN_PX)
        expect(layout.dockWidthPx + layout.conversationWidthPx).toBe(viewport)
      }
    }
    expect(computeComputerDockLayout(1280, 'expanded').dockWidthPx).toBeGreaterThan(
      computeComputerDockLayout(1280, 'docked').dockWidthPx,
    )
    expect(nextComputerDockSize('chip')).toBe('docked')
    expect(nextComputerDockSize('docked')).toBe('expanded')
    expect(nextComputerDockSize('expanded')).toBe('chip')
  })

  it('polls 152x95 thumbnails every 2s ONLY while visible and stops completely when collapsed to chip or hidden', async () => {
    vi.useFakeTimers()
    const base = new FakeRemote()
    const snapshot = makeDeskSnapshot({ activeDeskId: 'mine' })
    const captureDeskThumbnails = vi.fn<NonNullable<EnvironmentViewRemote['captureDeskThumbnails']>>(() =>
      Promise.resolve(ok<DeskThumbnailBatch>({
        frames: {
          mine: { deskId: 'mine', mimeType: 'image/jpeg', data: 'dGVzdA==', width: 152, height: 95, capturedAt: Date.now() },
        },
      })))
    const openFullScreen = vi.fn<NonNullable<EnvironmentViewRemote['openFullScreen']>>(() =>
      Promise.resolve(ok({ opened: true, screenSessionId: 'screen-9', state: 'ready' })))
    const remote: EnvironmentViewRemote = Object.assign(base, {
      listDesks: vi.fn<NonNullable<EnvironmentViewRemote['listDesks']>>(() => Promise.resolve(ok(snapshot))),
      captureDeskThumbnails,
      openFullScreen,
    })

    const model = new EnvironmentViewModel(SESSION, remote, 'desktop', () => {})
    const view = renderDock(model)
    await act(async () => { await vi.advanceTimersByTimeAsync(10) })

    // Accessible ARIA role="tablist" with 4 desks and immediate initial thumbnail sample.
    const tablist = view.getByRole('tablist', { name: en['strip.aria'] })
    const tabs = within(tablist).getAllByRole('tab')
    expect(tabs).toHaveLength(4)
    expect(captureDeskThumbnails).toHaveBeenCalledTimes(1)

    // Keyboard navigation across Desktop Strip tabs.
    const mineTab = tabs[1]!
    expect(mineTab.getAttribute('aria-selected')).toBe('true')
    fireEvent.keyDown(mineTab, { key: 'ArrowRight' })
    expect(tabs[2]!.getAttribute('aria-selected')).toBe('true')
    fireEvent.keyDown(tabs[2]!, { key: 'ArrowLeft' })
    expect(tabs[1]!.getAttribute('aria-selected')).toBe('true')

    // 2s visible polling cadence.
    await act(async () => { await vi.advanceTimersByTimeAsync(2000) })
    expect(captureDeskThumbnails).toHaveBeenCalledTimes(2)
    await act(async () => { await vi.advanceTimersByTimeAsync(2000) })
    expect(captureDeskThumbnails).toHaveBeenCalledTimes(3)

    // Clicking Expand while viewing "This computer" invokes openFullScreen cleanly, and trust footer + card are rendered.
    expect(view.container.querySelector('[data-dock-trust-foot]')?.textContent).toBe(en['dock.foot.mine'])
    expect(view.container.querySelector('[data-this-computer-card]')).not.toBeNull()
    fireEvent.click(view.getByLabelText(en['dockSize.openFullScreen']))
    await act(async () => { await vi.advanceTimersByTimeAsync(10) })
    expect(openFullScreen).toHaveBeenCalledTimes(1)

    // Focusing a recorded step frame renders the replay bar and clears cleanly on "Back to live".
    act(() => {
      model.focusStepFrame({
        callId: 'call-replay-1',
        surface: 'computer',
        method: 'click',
        caption: 'click · Notes · Save',
      })
    })
    expect(view.container.querySelector('[data-recorded-step-banner]')?.textContent).toContain('click · Notes · Save')
    fireEvent.click(view.container.querySelector('[data-recorded-step-back]')!)
    expect(view.container.querySelector('[data-recorded-step-banner]')).toBeNull()

    // Collapsing to 'chip' immediately detaches live stream and stops ALL thumbnail polling (0% background CPU).
    const handlesBeforeCollapse = base.handles.length
    fireEvent.click(view.getByLabelText(en['dockSize.collapse']))
    expect(view.container.querySelector('[data-dock-size="chip"]')).not.toBeNull()
    expect(base.handles[handlesBeforeCollapse - 1]?.disposed).toBeGreaterThanOrEqual(1)
    const countAtCollapse = captureDeskThumbnails.mock.calls.length
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000) })
    expect(captureDeskThumbnails).toHaveBeenCalledTimes(countAtCollapse)

    // Clicking the collapsed chip re-opens 'docked' and re-attaches live stream + resumes thumbnail polling.
    fireEvent.click(view.getByLabelText(en['dockSize.chipAria']))
    await act(async () => { await vi.advanceTimersByTimeAsync(10) })
    expect(view.container.querySelector('[data-dock-size="docked"]')).not.toBeNull()
    expect(base.handles.length).toBeGreaterThan(handlesBeforeCollapse)
    expect(captureDeskThumbnails.mock.calls.length).toBeGreaterThan(countAtCollapse)

    // Hiding the document also halts thumbnail polling to 0%.
    const countBeforeHide = captureDeskThumbnails.mock.calls.length
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' })
    fireEvent(document, new Event('visibilitychange'))
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000) })
    expect(captureDeskThumbnails).toHaveBeenCalledTimes(countBeforeHide)
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
  })

  it('renders BT-2 sign-in handoff banner, hands back on click, and handles DK-3 lifecycle menus and Give a computer onboarding', async () => {
    const base = new FakeRemote()
    let snapshot = makeDeskSnapshot({ activeDeskId: 'tab' })
    const deskLifecycle = vi.fn<NonNullable<EnvironmentViewRemote['deskLifecycle']>>(() => Promise.resolve(ok(snapshot)))
    const browserTabSignIn = vi.fn<NonNullable<EnvironmentViewRemote['browserTabSignIn']>>((_sid, action) => {
      if (action === 'handback') {
        snapshot = {
          ...snapshot,
          desks: snapshot.desks.map(d =>
            d.id === 'tab' ? { ...d, runState: 'idle', signIn: { active: false, reparentedToDock: false } } : d,
          ),
        }
      }
      return Promise.resolve(ok({ active: false, reparentedToDock: false }))
    })
    const reprobeContainerRuntime = vi.fn<NonNullable<EnvironmentViewRemote['reprobeContainerRuntime']>>(() =>
      Promise.resolve(ok({ ...snapshot.containerRuntime, available: true, canProvisionLocalContainer: true, runtime: 'OrbStack' })))
    const remote: EnvironmentViewRemote = Object.assign(base, {
      listDesks: vi.fn<NonNullable<EnvironmentViewRemote['listDesks']>>(() => Promise.resolve(ok(snapshot))),
      captureDeskThumbnails: vi.fn<NonNullable<EnvironmentViewRemote['captureDeskThumbnails']>>(() => Promise.resolve(ok({ frames: {} }))),
      deskLifecycle,
      browserTabSignIn,
      reprobeContainerRuntime,
    })

    const model = new EnvironmentViewModel(SESSION, remote, 'browser', () => {})
    const view = renderDock(model)
    await vi.waitFor(() => {
      expect(view.container.querySelector('[data-signin-banner]')).not.toBeNull()
    })

    // BT-2 calm banner shows "Sign in — Orsus paused" and "Hand back".
    expect(view.getByText(en['signIn.bannerTitle'])).toBeDefined()
    fireEvent.click(view.getByRole('button', { name: en['signIn.handBack'] }))
    await vi.waitFor(() => {
      expect(browserTabSignIn).toHaveBeenCalledWith(SESSION, 'handback', null, expect.any(AbortSignal))
      expect(view.container.querySelector('[data-signin-banner]')).toBeNull()
    })

    // DK-3 Desk "..." context menu -> destructive "Reset" requires ConfirmDialog confirmation.
    const menuTrigger = view.container.querySelector<HTMLButtonElement>('[data-desk-menu-trigger="vm:res-scout"]')!
    await vi.waitFor(() => { expect(menuTrigger.disabled).toBe(false) })
    fireEvent.click(menuTrigger)
    fireEvent.click(view.getByRole('menuitem', { name: en['lifecycle.reset'] }))
    const resetConfirmBtn = await view.findByRole('button', { name: en['lifecycle.resetConfirmAction'] })
    expect(deskLifecycle).not.toHaveBeenCalled()
    fireEvent.click(resetConfirmBtn)
    await vi.waitFor(() => {
      expect(deskLifecycle).toHaveBeenCalledWith(
        SESSION,
        { action: 'reset', environmentId: 'env-scout-1', confirmed: true },
        expect.any(AbortSignal),
      )
    })

    // DK-3 "+" Give a computer dialog shows DK-4 runtime onboarding and allows switching to Remote SSH or re-probing.
    fireEvent.click(view.getByRole('button', { name: en['strip.addComputer'] }))
    const sourceSelect = view.baseElement.querySelector<HTMLSelectElement>('[data-give-source-select]')!
    fireEvent.change(sourceSelect, { target: { value: 'local-docker' } })
    expect(view.baseElement.querySelector('[data-runtime-onboarding]')).not.toBeNull()
    const submitBtn = view.baseElement.querySelector<HTMLButtonElement>('[data-give-computer-submit]')!
    expect(submitBtn.disabled).toBe(true)

    // Switch to Remote SSH (Q3 multi-source) -> submit becomes enabled and sends give lifecycle request.
    fireEvent.change(sourceSelect, { target: { value: 'remote-ssh' } })
    expect(submitBtn.disabled).toBe(false)
    fireEvent.click(submitBtn)
    await vi.waitFor(() => {
      expect(deskLifecycle).toHaveBeenCalledWith(
        SESSION,
        expect.objectContaining({
          action: 'give',
          residentId: 'res-analyst',
          sizePreset: 'medium',
          source: 'remote-ssh',
        }),
        expect.any(AbortSignal),
      )
    })
  })
})
