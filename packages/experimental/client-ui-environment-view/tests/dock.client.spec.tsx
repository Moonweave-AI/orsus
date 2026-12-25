// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, within } from '@testing-library/react'
import { useSyncExternalStore } from 'react'
import type { TranslateNS } from '@moonweaveai/orsus-client-locale/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DeskListSnapshot, DeskThumbnailBatch } from '../src/types.ts'
import { computeComputerDockLayout, MIN_CONVERSATION_COLUMN_PX, nextComputerDockSize } from '../src/client/dock-layout.ts'
import { EnvironmentTab, EnvironmentTitle, type EnvironmentTabProps } from '../src/client/EnvironmentTab.tsx'
import { en, zh } from '../src/client/locales.ts'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { EnvironmentViewModel, type EnvironmentViewRemote } from '../src/client/model.ts'
import { FakeRemote, ok, SESSION, VIEW } from './support/client-fakes.client.ts'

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
    newComputer: { sizePreset: 'medium', source: 'local-docker', registryMirror: '' },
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

function renderDock(model: EnvironmentViewModel, translate = t) {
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
      t: translate,
    } as EnvironmentTabProps
    return <><div data-testid="tab-title"><EnvironmentTitle {...{ useView, t: translate } as Parameters<typeof EnvironmentTitle>[0]} /></div><EnvironmentTab {...props} /></>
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

  it('uses compact localized desk names when the browser has no page title or preview', async () => {
    const snapshot = makeDeskSnapshot({ desks: [
      { id: 'tab', label: 'Agent browser tab', place: 'tab', provider: 'electron-tab', status: 'running', runState: 'working', title: '' },
      { id: 'mine', label: 'This computer', place: 'mine', provider: 'host', status: 'running', runState: 'idle' },
    ] })
    const remote = Object.assign(new FakeRemote(), { listDesks: async () => ok(snapshot) })
    const model = new EnvironmentViewModel(SESSION, remote, 'browser', () => {})
    const view = renderDock(model, makeTranslate(zh))
    await vi.waitFor(() => { expect(model.state.getSnapshot().desks).toBeDefined() })
    expect(view.getByTestId('tab-title').textContent).toBe(zh['surface.browser'])
    expect(view.queryByRole('tablist')).toBeNull()
    expect(view.queryByText('Agent browser tab')).toBeNull()
    act(() => { model.setDockSize('chip') })
    expect(view.getByText('浏览器标签页')).toBeTruthy()
  })

  it('shows the page title in the status row without probing desks and hides it during sign-in', async () => {
    const snapshot = makeDeskSnapshot({ desks: [
      { id: 'tab', label: 'Start', place: 'tab', provider: 'electron-tab', status: 'running', runState: 'working', title: 'Start' },
    ] })
    const listDesks = vi.fn(async () => ok(snapshot))
    const remote = Object.assign(new FakeRemote(), { listDesks })
    const model = new EnvironmentViewModel(SESSION, remote, 'browser', () => {})
    const view = renderDock(model)
    const title = view.getByTestId('tab-title')
    await vi.waitFor(() => { expect(remote.handles).toHaveLength(1) })
    const navigate = async (title: string, active = false) => {
      await act(async () => {
        remote.handle.emit({
          type: 'browser-meta', title, url: 'https://example.org/', tabs: [], canGoBack: true, canGoForward: false,
          agentTab: { active, reparentedToDock: active },
        })
      })
    }
    await navigate('First')
    const probes = listDesks.mock.calls.length
    await navigate('Second')
    expect(within(title).getByText(en['surface.browser'])).toBeTruthy()
    expect(view.getByTitle('Second')).toBeTruthy()
    expect(listDesks).toHaveBeenCalledTimes(probes)
    await navigate('', true)
    expect(within(title).getByText(en['surface.browser'])).toBeTruthy()
    expect(within(title).queryByText('Second')).toBeNull()
  })

  it('polls 152x95 thumbnails every 2s ONLY while visible and stops completely when collapsed to chip or hidden', async () => {
    vi.useFakeTimers()
    const base = new FakeRemote()
    base.status.mockResolvedValue(ok({ environment: { provider: 'host', os: 'macos', surfaces: ['browser', 'desktop'] }, takeover: null }))
    const switchTarget = vi.fn()
    Object.assign(base, { switchTarget })
    const snapshot = makeDeskSnapshot()
    const desks = snapshot.desks.map(desk => desk.place === 'tab' ? { ...desk, signIn: undefined } : desk)
    const captureDeskThumbnails = vi.fn<NonNullable<EnvironmentViewRemote['captureDeskThumbnails']>>(() =>
      Promise.resolve(ok<DeskThumbnailBatch>({
        frames: {
          tab: { deskId: 'tab', mimeType: 'image/jpeg', data: 'dGVzdA==', width: 152, height: 95, capturedAt: Date.now() },
        },
      })))
    const openFullScreen = vi.fn<NonNullable<EnvironmentViewRemote['openFullScreen']>>(() =>
      Promise.resolve(ok({ opened: true, screenSessionId: 'screen-9', state: 'ready' })))
    const remote: EnvironmentViewRemote = Object.assign(base, {
      listDesks: vi.fn<NonNullable<EnvironmentViewRemote['listDesks']>>(() => Promise.resolve(ok({ ...snapshot, desks }))),
      captureDeskThumbnails,
      openFullScreen,
    })

    const model = new EnvironmentViewModel(SESSION, remote, 'desktop', () => {})
    const view = renderDock(model)
    await act(async () => { await vi.advanceTimersByTimeAsync(10) })

    const openDesks = () => {
      fireEvent.click(view.getByRole('button', { name: en['header.moreActions'] }))
      const advanced = view.getByRole('menuitem', { name: en['header.advanced'] })
      if (advanced.getAttribute('aria-expanded') !== 'true') fireEvent.click(advanced)
      return within(view.getByRole('tablist', { name: en['strip.aria'] })).getAllByRole('tab')
    }
    expect(base.attached).toEqual(['browser'])
    expect(captureDeskThumbnails).not.toHaveBeenCalled()
    const tabs = openDesks()
    expect(tabs).toHaveLength(3)
    expect(captureDeskThumbnails).toHaveBeenCalledTimes(1)
    expect(captureDeskThumbnails.mock.calls[0]?.[1]).not.toContain('mine')
    expect(tabs[0]!.getAttribute('aria-selected')).toBe('true')
    fireEvent.keyDown(tabs[0]!, { key: 'ArrowRight' })
    expect(view.container.querySelector('[data-readonly-preview]')).not.toBeNull()
    expect(switchTarget).not.toHaveBeenCalled()
    expect(base.handle.disposed).toBe(1)
    const next = openDesks()
    expect(next[1]!.getAttribute('aria-selected')).toBe('true')
    fireEvent.keyDown(next[1]!, { key: 'ArrowLeft' })
    expect(view.queryByRole('menu')).toBeNull()
    const closed = captureDeskThumbnails.mock.calls.length
    await act(async () => { await vi.advanceTimersByTimeAsync(4000) })
    expect(captureDeskThumbnails).toHaveBeenCalledTimes(closed)
    openDesks()
    await act(async () => { await vi.advanceTimersByTimeAsync(4000) })
    expect(captureDeskThumbnails).toHaveBeenCalledTimes(closed + 3)
    expect(view.container.querySelector('[data-this-computer-card]')).toBeNull()
    expect(openFullScreen).not.toHaveBeenCalled()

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

    // Recorded positions are drawn on the screenshot in its own pixels; one outside it draws nothing.
    act(() => {
      model.focusStepFrame({
        callId: 'call-marks', surface: 'computer', method: 'click', caption: 'click', imageSrc: 'data:image/png;base64,AA==',
        marks: [
          { kind: 'point', x: 100, y: 50, w: 0, h: 0 },
          { kind: 'annotate', x: 20, y: 10, w: 40, h: 20, n: 3 },
          { kind: 'point', x: 900, y: 50, w: 0, h: 0 },
        ],
      })
    })
    expect(view.container.querySelector('[data-step-mark]')).toBeNull()
    const shot = view.container.querySelector<HTMLImageElement>('[data-recorded-step-banner] img')!
    Object.defineProperties(shot, { naturalWidth: { value: 200 }, naturalHeight: { value: 100 } })
    fireEvent.load(shot)
    const drawn = view.container.querySelectorAll<HTMLElement>('[data-step-mark]')
    expect(drawn).toHaveLength(2)
    expect((drawn[0]!.lastElementChild as HTMLElement).style).toMatchObject({ left: '50%', top: '50%' })
    expect(drawn[1]!.style).toMatchObject({ left: '10%', top: '10%', width: '20%', height: '20%' })
    expect(drawn[1]!.textContent).toBe('3')
    act(() => { model.clearFocusedStepFrame() })

    // Collapsing to 'chip' immediately detaches live stream and stops ALL thumbnail polling (0% background CPU).
    const handlesBeforeCollapse = base.handles.length
    act(() => { model.setDockSize('chip') })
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

  it('keeps the local desktop out of a blank host browser before, during and after handback', async () => {
    const base = new FakeRemote()
    base.status.mockResolvedValue(ok({ environment: { provider: 'host', os: 'macos', surfaces: ['browser', 'desktop'] }, takeover: null }))
    const snapshot = makeDeskSnapshot({ desks: [
      { id: 'tab', label: 'Agent browser tab', place: 'tab', provider: 'electron-tab', status: 'running', runState: 'working', title: '' },
      { id: 'mine', label: 'This computer', place: 'mine', provider: 'host', status: 'running', runState: 'idle' },
    ] })
    const model = new EnvironmentViewModel(SESSION, Object.assign(base, { listDesks: async () => ok(snapshot) }), 'browser', () => {})
    const view = renderDock(model)
    expect(view.queryByRole('tablist')).toBeNull()
    await vi.waitFor(() => { expect(base.handles).toHaveLength(1) })
    const meta = {
      type: 'browser-meta' as const, url: 'about:blank', title: '', tabs: [], canGoBack: false, canGoForward: false,
      agentTab: { active: false, reparentedToDock: false },
    }
    await act(async () => {
      base.handle.emit({ type: 'ready', surface: 'browser', viewId: VIEW, takeover: null, controlling: false })
      base.handle.emit(meta)
      base.handle.emit({ type: 'frame', data: 'AA==', width: 100, height: 90 })
    })
    expect(view.queryByRole('application')).toBeNull()
    model.send({ type: 'viewport', width: 375, height: 628 })
    expect(base.handle.sent).toEqual([{ type: 'viewport', width: 375, height: 628 }])
    expect(base.startTakeover).not.toHaveBeenCalled()
    expect(view.container.querySelector('[data-browser-start]')).toBeTruthy()
    const address = view.getByRole('textbox', { name: en['omnibox.urlLabel'] })
    const go = view.getByRole('button', { name: en['omnibox.go'] })
    expect(go.hasAttribute('disabled')).toBe(true)
    const url = 'https://example.org/'
    fireEvent.focus(address)
    fireEvent.change(address, { target: { value: url } })
    fireEvent.blur(address, { relatedTarget: go })
    fireEvent.click(go)
    await vi.waitFor(() => { expect(base.handle.sent).toContainEqual({ type: 'navigate', url }) })
    await act(async () => { base.handle.emit({ ...meta, url, title: 'Page' }) })
    expect(view.container.querySelector('[data-browser-start]')).toBeNull()
    expect(view.getByTestId('tab-title').textContent).toBe(en['surface.browser'])
    expect(model.selectDesk('mine')).toBe(false)
    fireEvent.click(view.getByRole('button', { name: en['action.return'] }))
    await vi.waitFor(() => { expect(view.container.querySelector('[data-environment-control-bar]')).toBeNull() })
    await act(async () => { base.handle.emit({ ...meta, url, agentTab: { active: true, reparentedToDock: true } }) })
    expect(model.stepDesk(1)).toBe(false)
    model.select('desktop')
    expect(model.state.getSnapshot().surface).toBe('browser')
    await act(async () => { base.handle.emit({ ...meta, url }) })
    expect(model.selectDesk('mine')).toBe(false)
    expect(model.stepDesk(1)).toBe(false)
    expect(base.attached).toEqual(['browser'])
    fireEvent.click(view.getByRole('button', { name: en['header.moreActions'] }))
    expect(view.getByRole('menu')).toBeTruthy()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(view.queryByRole('menu')).toBeNull()
    expect(view.container.querySelector('[data-this-computer-card]')).toBeNull()
  })

  it('replaces new tab with native sign-in and suppresses screencast input until handback', async () => {
    const base = new FakeRemote()
    const browserTabSignIn = vi.fn<NonNullable<EnvironmentViewRemote['browserTabSignIn']>>((_sid, action) =>
      Promise.resolve(ok({ active: action !== 'handback', reparentedToDock: action !== 'handback' })))
    const model = new EnvironmentViewModel(SESSION, Object.assign(base, { browserTabSignIn }), 'browser', () => {})
    const view = renderDock(model)
    await vi.waitFor(() => { expect(base.handles).toHaveLength(1) })
    const meta = {
      type: 'browser-meta' as const, url: 'https://example.org', title: 'Example', tabs: [], canGoBack: false, canGoForward: false,
      agentTab: { active: false, reparentedToDock: false },
    }
    await act(async () => {
      base.handle.emit({ type: 'ready', surface: 'browser', viewId: VIEW, takeover: null, controlling: false })
      base.handle.emit(meta)
    })
    expect(view.queryByLabelText(en['omnibox.newTab'])).toBeNull()
    expect(view.queryByText(en['signIn.begin'])).toBeNull()
    fireEvent.click(view.getByRole('button', { name: en['header.moreActions'] }))
    fireEvent.click(view.getByRole('menuitem', { name: en['signIn.begin'] }))
    await vi.waitFor(() => { expect(browserTabSignIn).toHaveBeenCalledWith(SESSION, 'begin', null, expect.any(AbortSignal)) })
    await act(async () => {
      base.handle.emit({ ...meta, agentTab: { active: true, reparentedToDock: true } })
      base.handle.emit({ type: 'frame', data: 'AA==', width: 100, height: 90 })
    })
    expect(view.queryByRole('application')).toBeNull()
    expect(model.state.getSnapshot().screen).toBeUndefined()
    model.send({ type: 'viewport', width: 420, height: 640 })
    expect(base.handle.sent).toEqual([])
    await act(async () => { await model.handBackBrowserTabSignIn() })
    await act(async () => { base.handle.emit(meta) })
    expect(browserTabSignIn).toHaveBeenCalledWith(SESSION, 'handback', null, expect.any(AbortSignal))
    expect(view.queryByRole('application')).not.toBeNull()
  })

  it('reserves the sign-in viewport, hands back, and handles DK-3 lifecycle menus and Give a computer onboarding', async () => {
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
      expect(view.container.querySelector('[data-signin-handoff]')).not.toBeNull()
    })

    await act(async () => { await model.handBackBrowserTabSignIn() })
    await vi.waitFor(() => {
      expect(browserTabSignIn).toHaveBeenCalledWith(SESSION, 'handback', null, expect.any(AbortSignal))
      expect(view.container.querySelector('[data-signin-handoff]')).toBeNull()
    })

    // DK-3 Desk "..." context menu -> destructive "Reset" requires ConfirmDialog confirmation.
    fireEvent.click(view.getByRole('button', { name: en['header.moreActions'] }))
    fireEvent.click(view.getByRole('menuitem', { name: en['header.advanced'] }))
    const menuTrigger = view.container.querySelector<HTMLButtonElement>('[data-desk-menu-trigger="vm:res-scout"]')!
    await vi.waitFor(() => { expect(menuTrigger.disabled).toBe(false) })
    fireEvent.click(menuTrigger)
    // Escape that belongs to an input method leaves the desk menu open; a plain Escape closes it.
    fireEvent.keyDown(window, { key: 'Escape', keyCode: 229 })
    expect(view.getByRole('menuitem', { name: en['lifecycle.reset'] })).toBeTruthy()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(view.queryByRole('menuitem', { name: en['lifecycle.reset'] })).toBeNull()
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
    const sourceSelect = view.baseElement.querySelector<HTMLSelectElement>('[data-give-source-select] select')!
    fireEvent.change(sourceSelect, { target: { value: 'local-docker' } })
    expect(view.baseElement.querySelector('[data-runtime-onboarding]')).not.toBeNull()
    const submitBtn = view.baseElement.querySelector<HTMLButtonElement>('[data-give-computer-submit]')!
    expect(submitBtn.disabled).toBe(true)
    fireEvent.change(view.getByPlaceholderText(en['lifecycle.registryMirrorPlaceholder']), { target: { value: ' mirror.example.com ' } })

    // A remote computer needs the SSH host it runs on.
    fireEvent.change(sourceSelect, { target: { value: 'remote-ssh' } })
    expect(submitBtn.disabled).toBe(true)
    fireEvent.change(view.getByLabelText(en['lifecycle.sshProfileLabel']), { target: { value: ' studio-01 ' } })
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
          sshProfileId: 'studio-01',
          registryMirror: 'mirror.example.com',
        }),
        expect.any(AbortSignal),
      )
    })

    // A mirror left as it was is not sent.
    await vi.waitFor(() => { expect(view.baseElement.querySelector('[data-give-source-select]')).toBeNull() })
    fireEvent.click(view.getByRole('button', { name: en['strip.addComputer'] }))
    const reopened = () => view.baseElement.querySelector<HTMLSelectElement>('[data-give-source-select] select')!
    fireEvent.change(reopened(), { target: { value: 'local-docker' } })
    fireEvent.change(view.getByPlaceholderText(en['lifecycle.registryMirrorPlaceholder']), { target: { value: '' } })
    fireEvent.change(reopened(), { target: { value: 'remote-ssh' } })
    fireEvent.click(view.baseElement.querySelector('[data-give-computer-submit]')!)
    await vi.waitFor(() => { expect(deskLifecycle.mock.calls.at(-1)?.[1]).toMatchObject({ action: 'give', source: 'remote-ssh' }) })
    expect(deskLifecycle.mock.calls.at(-1)?.[1]).not.toHaveProperty('registryMirror')
  })
})
