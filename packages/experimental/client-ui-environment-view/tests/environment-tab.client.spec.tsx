// @vitest-environment jsdom
/** The Computer panel's address bar, page tabs, ending captions, and the pane for an environment without a display. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { createSnapshotStore } from '@moonweaveai/orsus-client-store'
import { bindSnapshotSelector, makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { ComputerDockHeaderChip, DockChip, type ComputerDockHeaderChipProps } from '../src/client/DockChip.tsx'
import { EnvironmentTab, type EnvironmentTabProps } from '../src/client/EnvironmentTab.tsx'
import { EnvironmentViewModel, type EnvironmentViewRemote } from '../src/client/model.ts'
import { en } from '../src/client/locales.ts'
import type { DeskListSnapshot, ViewFrame, ViewSurface } from '../src/types.ts'
import { FakeRemote, ok, SESSION, takeoverOf, VIEW } from './support/client-fakes.client.ts'

afterEach(cleanup)

const HOST = { environment: { provider: 'host', os: 'macos', surfaces: ['browser', 'desktop'] }, takeover: null } as const
const NO_DISPLAY = { environment: { provider: 'host', os: 'macos', surfaces: [] }, takeover: null } as const

const desks = (extra: Partial<DeskListSnapshot> = {}): DeskListSnapshot => ({
  desks: [], activeDeskId: 'mine', agentsWithoutComputer: [],
  containerRuntime: { canProvisionLocalContainer: true, runtime: 'docker', otherProviders: [] },
  newComputer: { sizePreset: 'medium', source: 'local-docker', registryMirror: '' },
  ...extra,
} as DeskListSnapshot)

interface MountOptions {
  readonly surface?: ViewSurface
  readonly setup?: (remote: FakeRemote) => void
  readonly props?: Partial<EnvironmentTabProps>
}

function mount({ surface = 'browser', setup = () => {}, props = {} }: MountOptions = {}) {
  const remote = new FakeRemote()
  setup(remote)
  const model = new EnvironmentViewModel(SESSION, remote, surface, () => {})
  const view = render(<EnvironmentTab {...{
    model, useView: bindSnapshotSelector(model.state), t: makeTranslate(en), sessionId: SESSION,
    createViewer: () => new Promise<never>(() => {}), ...props,
  } as EnvironmentTabProps} />)
  return { remote, model, view }
}

const page = (extra: Partial<Extract<ViewFrame, { type: 'browser-meta' }>> = {}): ViewFrame => ({
  type: 'browser-meta', url: 'https://example.com/a', title: 'Example', canGoBack: true, canGoForward: true, tabs: [], ...extra,
})

/** Deliver the stream's first frames once the panel has attached. */
async function live(b: ReturnType<typeof mount>, ...frames: ViewFrame[]): Promise<void> {
  await waitFor(() => { expect(b.remote.handles.length).toBeGreaterThan(0) })
  act(() => {
    b.remote.handle.emit({ type: 'ready', surface: b.model.state.getSnapshot().surface, viewId: VIEW, takeover: null, controlling: false })
    for (const frame of frames) b.remote.handle.emit(frame)
  })
  await waitFor(() => { expect(b.model.state.getSnapshot().connection).toBe('waiting') })
}

describe('the step list of an agent computer', () => {
  it('words the recorded steps like the screen bar does', async () => {
    const computerSteps = {
      subscribe: () => () => {},
      getSnapshot: () => STEPS,
    }
    const b = mount({ props: { computerSteps } })
    await live(b)
    const list = b.view.getByRole('list', { name: en['steps.title'] })
    expect(list.textContent).toContain('You had control for 12 s')
    expect(list.textContent).toContain(en['steps.op.look'])
  })
})

const STEPS = [
  { id: 'tk-1', at: 4, operation: 'takeover', seconds: 12 },
  { id: 'c1', at: 1, operation: 'look' },
] as const

describe('the address bar', () => {
  it('opens a blank tab on this computer with an address to type, and ignores an empty one', async () => {
    const b = mount({ setup: remote => remote.status.mockResolvedValue(ok(HOST)) })
    await live(b)
    const navigate = vi.spyOn(b.model, 'navigate')
    const field = b.view.getByRole('textbox', { name: en['omnibox.urlLabel'] })
    expect(b.view.getByRole('button', { name: en['omnibox.go'] }).hasAttribute('disabled')).toBe(true)
    fireEvent.submit(field.closest('form')!)
    expect(navigate).not.toHaveBeenCalled()
    fireEvent.change(field, { target: { value: 'example.com' } })
    fireEvent.submit(field.closest('form')!)
    expect(navigate).toHaveBeenCalledExactlyOnceWith('example.com')
  })

  it('goes forward and reloads, and keeps a typed address while the view is not connected', async () => {
    const b = mount()
    await live(b, page())
    const navigate = vi.spyOn(b.model, 'navigate')
    const move = vi.spyOn(b.model, 'browserNav')
    fireEvent.click(b.view.getByRole('button', { name: en['omnibox.forward'] }))
    fireEvent.click(b.view.getByRole('button', { name: en['omnibox.reload'] }))
    expect(move.mock.calls).toEqual([['forward'], ['reload']])
    act(() => { b.remote.handle.emit({ type: 'closed', reason: 'failed' }) })
    await waitFor(() => { expect(b.view.getByRole('button', { name: en['omnibox.reload'] }).hasAttribute('disabled')).toBe(true) })
    const field = b.view.getByRole('textbox', { name: en['omnibox.urlLabel'] })
    fireEvent.change(field, { target: { value: 'example.org' } })
    fireEvent.submit(field.closest('form')!)
    expect(navigate).not.toHaveBeenCalled()
  })

  it('names a page tab by its title, its address, or as untitled', async () => {
    const b = mount()
    await live(b, page({ tabs: [
      { targetId: 'a', title: 'Docs', url: '', active: true },
      { targetId: 'b', title: '', url: 'https://example.com/b', active: false },
      { targetId: 'c', title: '', url: '', active: false },
    ] }))
    const group = b.view.getByRole('group', { name: en['omnibox.tabsLabel'] })
    const buttons = [...group.querySelectorAll('button')]
    expect(buttons.map(button => [button.textContent, button.title])).toEqual([
      ['Docs', 'Docs'], ['https://example.com/b', 'https://example.com/b'], [en['omnibox.untitledTab'], ''],
    ])
  })

  it('switches from the desktop back to the browser', async () => {
    const b = mount({ surface: 'desktop' })
    fireEvent.click(await b.view.findByRole('button', { name: en['surface.browser'] }))
    await waitFor(() => { expect(b.remote.attached).toEqual(['desktop', 'browser']) })
  })
})

describe('what the status row says', () => {
  it('asks to sign in at the site of the page the agent stopped on', async () => {
    const b = mount()
    await live(b, page({ url: 'https://accounts.example.com/login' }))
    act(() => { b.remote.handle.emit({ type: 'takeover', takeover: { ...takeoverOf(), signin: true }, controlling: false }) })
    await b.view.findByText(en['control.signInNeededAt'].replace('{site}', 'accounts.example.com'))
    act(() => { b.remote.handle.emit(page({ url: 'not an address' })) })
    await b.view.findByText(en['control.signInNeeded'])
  })

  it('says a stopped computer task stopped', async () => {
    const b = mount({ props: { stoppedTask: createSnapshotStore(true) } })
    await live(b, page())
    expect(b.view.getByText(en['control.stopped'])).toBeTruthy()
  })

  it('keeps this computer ready while an approval waits on something the Session has not operated here', async () => {
    const b = mount({
      setup: remote => remote.status.mockResolvedValue(ok(HOST)),
      props: { pendingApproval: createSnapshotStore(true), operatesThisComputer: createSnapshotStore(false) },
    })
    await waitFor(() => { expect(b.model.state.getSnapshot().phase).toBe('ready') })
    act(() => { b.model.showDesktop() })
    await waitFor(() => { expect(b.view.getByText(en['control.thisComputerReady'])).toBeTruthy() })
    expect(b.view.queryByText(en['control.awaitingApproval'])).toBeNull()
  })
})

describe('how an agent computer reaches the internet', () => {
  it('is told above the picture only when the computer has no internet', async () => {
    const runtime = desks().containerRuntime
    const lineOf = async (network: DeskListSnapshot['containerRuntime']['network']): Promise<string | undefined> => {
      const b = mount({ setup: (remote) => {
        remote.status.mockResolvedValue(ok({ environment: { provider: 'docker', os: 'linux', surfaces: ['desktop'] }, takeover: null } as never))
        Object.assign(remote, { listDesks: vi.fn(async () => ok(desks({ containerRuntime: { ...runtime, network } }))) })
      } })
      await act(async () => { await b.model.refreshDesks() })
      const line = b.view.container.querySelector('[data-network]')?.textContent
      cleanup()
      return line
    }
    expect(await lineOf({ route: 'proxy', vpnConsent: false })).toBeUndefined()
    expect(await lineOf({ route: 'none', cause: 'offline', vpnConsent: false })).toContain(en['network.cause.offline'])
  })
})

describe('an environment without a display', () => {
  it('offers to open the controls of this computer, and shows that they are opening', async () => {
    const answer = Promise.withResolvers<Awaited<ReturnType<NonNullable<EnvironmentViewRemote['openFullScreen']>>>>()
    const openFullScreen = vi.fn(() => answer.promise)
    const b = mount({
      surface: 'desktop',
      setup: (remote) => {
        remote.status.mockResolvedValue(ok(NO_DISPLAY))
        Object.assign(remote, { listDesks: vi.fn(async () => ok(desks())), openFullScreen })
      },
    })
    fireEvent.click(await b.view.findByRole('button', { name: en['dock.thisComputer.openCta'] }))
    const opening = await b.view.findByRole('button', { name: en['dock.thisComputer.opening'] })
    expect(opening.hasAttribute('disabled')).toBe(true)
    expect(openFullScreen).toHaveBeenCalledOnce()
    await act(async () => { answer.resolve(ok({ opened: true })) })
    expect(b.view.getByRole('button', { name: en['dock.thisComputer.openCta'] })).toBeTruthy()
  })

  it('keeps the place for a browser sign-in that is waiting', async () => {
    const signIn = { active: true, tabId: 'tab-1', url: 'https://example.com/login', title: 'Sign in' }
    const b = mount({
      setup: (remote) => {
        remote.status.mockResolvedValue(ok({ environment: null, takeover: null }))
        Object.assign(remote, { listDesks: vi.fn(async () => ok(desks({
          desks: [{ id: 'tab', place: 'tab', title: 'Tab', label: 'Tab', signIn }] as never,
        }))) })
      },
    })
    await waitFor(() => { expect(b.view.container.querySelector('[data-signin-handoff]')).not.toBeNull() })
  })

  it('reports a refused desk action where no computer strip would list it', async () => {
    const b = mount({ setup: (remote) => {
      Object.assign(remote, {
        controlPlane: vi.fn(async () => ok({ targets: [], activeTargetId: '', paused: false, dockerRunning: true })),
        openFullScreen: vi.fn(async () => ({ ok: false, error: { code: 'environmentView/unavailable', message: 'Screen busy' } })),
      })
    } })
    await live(b)
    await act(async () => { await b.model.openFullScreen() })
    expect(b.view.getByRole('alert').textContent).toBe('Screen busy')
  })
})

describe('a recorded step', () => {
  it('draws no positions on a step without them or on a picture that reports no size', async () => {
    const b = mount()
    await live(b)
    const step = { callId: 'c', surface: 'computer', method: 'click', caption: 'click', imageSrc: 'data:image/png;base64,AA==' } as const
    act(() => { b.model.focusStepFrame(step) })
    const shot = () => b.view.getByRole('img', { name: 'click' })
    Object.defineProperties(shot(), { naturalWidth: { value: 200, configurable: true }, naturalHeight: { value: 100, configurable: true } })
    fireEvent.load(shot())
    expect(b.view.container.querySelector('[data-step-mark]')).toBeNull()
    act(() => { b.model.clearFocusedStepFrame() })
    act(() => { b.model.focusStepFrame({ ...step, marks: [{ kind: 'point', x: 0, y: 0, w: 0, h: 0 }] }) })
    fireEvent.load(shot())
    expect(b.view.container.querySelector('[data-step-mark]')).toBeNull()
  })
})

describe('the Session header chip', () => {
  it('asks for the panel on the surface the Session operates', () => {
    const onComputerSession = vi.fn()
    const state = createSnapshotStore({ dockSize: 'docked' })
    const inTab = createSnapshotStore(false)
    const onDesktop = createSnapshotStore(false)
    const view = render(<ComputerDockHeaderChip {...{
      onOpenDock: vi.fn(), onComputerSession, t: makeTranslate(en),
      useView: bindSnapshotSelector(state),
      useOperatesTab: bindSnapshotSelector(inTab), useOperatesDesktop: bindSnapshotSelector(onDesktop),
    } as never as ComputerDockHeaderChipProps} />)
    expect(onComputerSession).not.toHaveBeenCalled()
    act(() => { onDesktop.set(true) })
    act(() => { inTab.set(true) })
    expect(onComputerSession.mock.calls).toEqual([['desktop'], ['browser']])
    expect(view.container.textContent).toBe('')
  })
})

describe('the collapsed dock chip', () => {
  it.each([
    ['working', en['dockSize.chipStatusLive'], 'thinking'],
    ['asking', en['strip.state.asking'], 'needsYou'],
    ['paused', en['strip.state.paused'], 'paused'],
    ['idle', en['dockSize.chipStatusIdle'], undefined],
  ] as const)('names and draws the %s state', (runState, words, activity) => {
    const view = render(<DockChip activeDesk={{ id: 'd', place: 'own', label: 'Atlas', runState } as never}
      onOpenDock={vi.fn()} t={makeTranslate(en)} />)
    expect(view.container.textContent).toContain(words)
    expect(view.container.querySelector('[data-activity]')?.getAttribute('data-activity')).toBe(activity)
  })
})

describe('controls on this computer and target switching', () => {
  const model = (extra: object = {}) => {
    const remote = Object.assign(new FakeRemote(), extra)
    return { remote, model: new EnvironmentViewModel(SESSION, remote, 'browser', () => {}) }
  }

  it('reports no problem when the controls opened', async () => {
    const b = model({ openFullScreen: vi.fn(async () => ok({ opened: true })) })
    await expect(b.model.openFullScreen()).resolves.toEqual({ opened: true })
    expect(b.model.state.getSnapshot()).toMatchObject({ deskBusy: false, deskError: undefined })
    b.model.dispose()
  })

  it('hands a page sign-in back as an ordinary return of control', async () => {
    const b = model()
    b.remote.status.mockResolvedValue(ok({ ...HOST, takeover: { ...takeoverOf(), signin: true } }))
    b.model.start()
    await waitFor(() => { expect(b.model.state.getSnapshot().takeover?.signin).toBe(true) })
    await b.model.handBackBrowserTabSignIn()
    expect(b.remote.returnTakeover).toHaveBeenCalledOnce()
    b.model.dispose()
  })

  it('switches nothing on a Host without target switching, and reports a thrown value as text', async () => {
    const without = model()
    await expect(without.model.switchTarget('host')).resolves.toBeUndefined()
    without.model.dispose()
    const failing = model({ switchTarget: vi.fn().mockRejectedValue('link down') })
    await expect(failing.model.switchTarget('host')).resolves.toBe('link down')
    expect(failing.model.state.getSnapshot()).toMatchObject({ controlBusy: false, notice: 'switch-failed' })
    failing.model.dispose()
    const broken = model({ switchTarget: vi.fn().mockRejectedValue(new Error('no route')) })
    await expect(broken.model.switchTarget('host')).resolves.toBe('no route')
    broken.model.dispose()
  })

  it('clears deskError when dismissed so a repeated failure shows again', () => {
    const b = model()
    b.model.state.set({ ...b.model.state.getSnapshot(), deskError: 'Engine offline' })
    b.model.clearDeskError()
    expect(b.model.state.getSnapshot().deskError).toBeUndefined()
    b.model.dispose()
  })
})

describe('an agent computer whose screen is late or lost', () => {
  const COMPUTER = { environment: { provider: 'docker', os: 'linux', surfaces: ['browser', 'desktop'] }, takeover: null } as const
  const desk = { id: 'vm:scout', place: 'own', label: '', agentName: 'Scout', environmentId: 'env_a', status: 'running', runState: 'idle', activeSessionId: SESSION }

  it('names the running step, then restarts the computer from one button when the screen does not answer', async () => {
    const lifecycle = vi.fn(async () => ok(desks({ desks: [desk] } as never)))
    const b = mount({ surface: 'desktop', setup: (remote) => {
      remote.status.mockResolvedValue(ok(COMPUTER))
      Object.assign(remote, { listDesks: vi.fn(async () => ok(desks({ desks: [desk] } as never))), deskLifecycle: lifecycle })
    } })
    await waitFor(() => { expect(b.remote.handles.length).toBe(1) })
    act(() => { b.remote.handle.emit({ type: 'progress', step: 'screen' }) })
    await b.view.findByText(en['connection.step.screen'])
    act(() => { b.remote.handle.emit({ type: 'closed', reason: 'failed', failure: 'screen' }) })
    await b.view.findByText(en['connection.screen'])
    fireEvent.click(b.view.getByRole('button', { name: en['action.repair'] }))
    await waitFor(() => { expect(lifecycle).toHaveBeenCalledWith(SESSION, { action: 'restart', environmentId: 'env_a' }, expect.any(AbortSignal)) })
    await waitFor(() => { expect(b.remote.handles.length).toBe(2) })
  })

  it('reconnects by itself after a picture that was on screen stops', async () => {
    const b = mount({ surface: 'desktop', setup: remote => remote.status.mockResolvedValue(ok(COMPUTER)) })
    await waitFor(() => { expect(b.remote.handles.length).toBe(1) })
    act(() => { b.remote.handle.emit({ type: 'ready', surface: 'desktop', viewId: VIEW, takeover: null, controlling: false }) })
    await waitFor(() => { expect(b.model.state.getSnapshot().step).toBe('picture') })
    act(() => { b.model.desktopReady() })
    act(() => { b.remote.handle.emit({ type: 'closed', reason: 'failed' }) })
    await b.view.findByText(en['connection.step.retry'])
    await waitFor(() => { expect(b.remote.handles.length).toBe(2) }, { timeout: 3000 })
  })

  it('keeps trying and keeps the last picture until the screen is back, then returns control to the person who had it', async () => {
    vi.useFakeTimers()
    try {
      const b = mount({ surface: 'desktop', setup: remote => remote.status.mockResolvedValue(ok(COMPUTER)) })
      await vi.waitFor(() => { expect(b.remote.handles.length).toBe(1) })
      const mine = takeoverOf('desktop')
      const shown = () => b.model.state.getSnapshot()
      act(() => { b.remote.handle.emit({ type: 'ready', surface: 'desktop', viewId: VIEW, takeover: mine, controlling: true }) })
      await vi.waitFor(() => { expect(shown().controlling).toBe(true) })
      act(() => { b.model.desktopReady() })
      act(() => { b.remote.handle.emit({ type: 'closed', reason: 'ended' }) })
      await vi.waitFor(() => { expect(shown().step).toBe('retry') })
      act(() => { b.model.keepPicture({ data: 'cGlj', width: 4, height: 3 }) })
      // Every attempt until the computer answers again ends in the next one, not in an error.
      for (const [index, delay] of [1000, 3000, 8000].entries()) {
        await act(async () => { await vi.advanceTimersByTimeAsync(delay) })
        expect(b.remote.handles.length).toBe(index + 2)
        expect(shown().screen).toMatchObject({ data: 'cGlj' })
        if (index < 2) {
          act(() => { b.remote.handle.emit({ type: 'closed', reason: 'failed', failure: 'runtime' }) })
          await vi.waitFor(() => { expect(shown().step).toBe('retry') })
        }
      }
      expect(b.view.container.querySelector('[data-kept-picture]')).not.toBeNull()
      act(() => { b.remote.handle.emit({ type: 'ready', surface: 'desktop', viewId: VIEW, takeover: { ...mine, claimable: true }, controlling: false }) })
      await vi.waitFor(() => { expect(b.remote.startTakeover).toHaveBeenCalledOnce() })
      act(() => { b.model.desktopReady() })
      expect(shown()).toMatchObject({ connection: 'live', screen: undefined })
    } finally {
      vi.useRealTimers()
    }
  })

  it('offers to connect again first and to restart the computer only when that did not help', async () => {
    const b = mount({ surface: 'desktop', setup: (remote) => {
      remote.status.mockResolvedValue(ok(COMPUTER))
      Object.assign(remote, { listDesks: vi.fn(async () => ok(desks({ desks: [desk] } as never))) })
    } })
    await waitFor(() => { expect(b.remote.handles.length).toBe(1) })
    act(() => { b.remote.handle.emit({ type: 'closed', reason: 'failed' }) })
    fireEvent.click(await b.view.findByRole('button', { name: en['action.reconnect'] }))
    await waitFor(() => { expect(b.remote.handles.length).toBe(2) })
    act(() => { b.remote.handle.emit({ type: 'closed', reason: 'failed' }) })
    await b.view.findByRole('button', { name: en['action.repair'] })
  })
})
