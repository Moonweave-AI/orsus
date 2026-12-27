// @vitest-environment jsdom
/** The Environment tab: empty, loading, error, and live states, the Take over toggle, and the narrow layout rules. */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, waitFor, within } from '@testing-library/react'
import { bindSnapshotSelector, makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { RemoteError } from '@moonweaveai/orsus-typert-protocol'
import { EnvironmentTab, type EnvironmentTabProps } from '../src/client/EnvironmentTab.tsx'
import { EnvironmentViewModel } from '../src/client/model.ts'
import { en } from '../src/client/locales.ts'
import { failure, FakeRemote, ok, SESSION, takeoverOf, VIEW } from './support/client-fakes.client.ts'

afterEach(cleanup)

function mount(setup: (remote: FakeRemote) => void = () => {}, surface: 'browser' | 'desktop' = 'browser', viewerFails = false) {
  const remote = new FakeRemote()
  setup(remote)
  const model = new EnvironmentViewModel(SESSION, remote, surface, () => {})
  const props = {
    model, useView: bindSnapshotSelector(model.state), t: makeTranslate(en), sessionId: SESSION,
    createViewer: () => new Promise<never>(() => {}),
  } as EnvironmentTabProps
  const failing = { ...props, createViewer: () => Promise.reject(new Error('no viewer')) } as EnvironmentTabProps
  const view = render(<EnvironmentTab {...(viewerFails ? failing : props)} />)
  return { remote, model, view }
}

const desktopOnly = { environment: { provider: 'docker', os: 'linux', surfaces: ['desktop'] }, takeover: null } as const

describe('EnvironmentTab states', () => {
  it('reads Done in the status row once the computer task finished', async () => {
    const remote = new FakeRemote()
    const model = new EnvironmentViewModel(SESSION, remote, 'browser', () => {})
    const props = {
      model, useView: bindSnapshotSelector(model.state), t: makeTranslate(en), sessionId: SESSION,
      createViewer: () => new Promise<never>(() => {}),
      finishedTask: { subscribe: () => () => {}, getSnapshot: () => true },
    } as EnvironmentTabProps
    const view = render(<EnvironmentTab {...props} />)
    await waitFor(() => { expect(view.getByText(en['control.done'])).toBeTruthy() })
  })

  it('says it is loading, then shows the empty state for a Session without an environment', async () => {
    const { view } = mount(remote => remote.status.mockResolvedValue(ok({ environment: null, takeover: null })))
    expect(view.getByRole('status', { name: en.loading })).toBeTruthy()
    await view.findByText(en['empty.title'])
    expect(view.getByText(en['empty.body'])).toBeTruthy()
    expect(view.queryByRole('button')).toBeNull()
  })

  it('explains an environment without a display', async () => {
    const { view } = mount(remote => remote.status.mockResolvedValue(ok({ environment: { provider: 'docker', os: 'linux', surfaces: [] }, takeover: null })))
    await view.findByText(en['noDisplay.title'])
  })

  it('can retry Return control after the old environment has detached', async () => {
    const { view, remote } = mount(remote => remote.status.mockResolvedValue(ok({ environment: null, takeover: takeoverOf() })))
    remote.returnTakeover.mockResolvedValue(ok(undefined))
    fireEvent.click(await view.findByRole('button', { name: en['action.return'] }))
    await waitFor(() => { expect(view.queryByRole('button', { name: en['action.return'] })).toBeNull() })
    expect(remote.returnTakeover).toHaveBeenCalledOnce()
  })

  it('shows a read failure with a retry that reads again', async () => {
    const { view, remote } = mount(remote => remote.status.mockResolvedValueOnce(failure('environmentView/unavailable')))
    await view.findByText(en['error.status'])
    fireEvent.click(view.getByRole('button', { name: en['action.retry'] }))
    await waitFor(() => { expect(view.queryByText(en['error.status'])).toBeNull() })
    expect(remote.status).toHaveBeenCalledTimes(2)
  })
})

describe('EnvironmentTab live view', () => {
  it('offers both surfaces, shows the browser, and says who is in control', async () => {
    const { view, remote } = mount()
    await view.findByRole('button', { name: en['surface.desktop'] })
    expect(view.queryByRole('button', { name: en['surface.browser'] })).toBeNull()
    expect(view.queryByText(en['control.agent'])).toBeNull()
    expect(view.getByText(en['connection.connecting'])).toBeTruthy()
    act(() => { remote.handle.emit({ type: 'ready', surface: 'browser', viewId: VIEW, takeover: null, controlling: false }) })
    await view.findByText(en['connection.waiting'])
    act(() => { remote.handle.emit({ type: 'frame', data: 'IMG', width: 10, height: 10 }) })
    await waitFor(() => { expect(view.container.querySelector('img')?.getAttribute('src')).toContain('IMG') })
    expect(view.queryByText(en['connection.waiting'])).toBeNull()
    expect(view.getByText(en['control.agent'])).toBeTruthy()
    expect(view.getByRole('application', { name: en['screen.browser'] })).toBeTruthy()
  })

  it('switches to the desktop surface', async () => {
    const { view, remote } = mount()
    fireEvent.click(await view.findByRole('button', { name: en['surface.desktop'] }))
    await waitFor(() => { expect(remote.attached).toEqual(['browser', 'desktop']) })
    expect(view.getByRole('application', { name: en['screen.desktop'] })).toBeTruthy()
  })

  it('hides the surface switch when the environment offers one surface', async () => {
    const { view } = mount(remote => remote.status.mockResolvedValue(ok(desktopOnly)), 'desktop')
    await view.findByText(en['connection.connecting'])
    expect(view.queryByRole('tablist')).toBeNull()
  })

  it('toggles control with aria-pressed, says the agent waits, and returns control', async () => {
    const { view, remote, model } = mount()
    await view.findByText(en['connection.connecting'])
    act(() => { remote.handle.emit({ type: 'ready', surface: 'browser', viewId: VIEW, takeover: null, controlling: false }) })
    await view.findByText(en['connection.waiting'])
    const take = await view.findByRole('button', { name: en['action.takeover'] })
    expect(take.getAttribute('aria-pressed')).toBe('false')
    fireEvent.click(take)
    const back = await view.findByRole('button', { name: en['action.return'] })
    expect(back.getAttribute('aria-pressed')).toBe('true')
    expect(view.getByText(en['control.human'])).toBeTruthy()
    expect(view.queryByText(en['notice.paused'])).toBeNull()
    expect(view.getByRole('button', { name: en['surface.desktop'] }).hasAttribute('disabled')).toBe(true)
    fireEvent.click(back)
    await view.findByRole('button', { name: en['action.takeover'] })
    expect(remote.returnTakeover).toHaveBeenCalledOnce()
    expect(model.state.getSnapshot().takeover).toBeNull()
  })

  it('reflects a takeover started elsewhere and an input refusal', async () => {
    const { view, remote } = mount()
    await view.findByText(en['connection.connecting'])
    act(() => { remote.handle.emit({ type: 'ready', surface: 'browser', viewId: VIEW, takeover: null, controlling: false }) })
    await view.findByRole('button', { name: en['action.takeover'] })
    act(() => { remote.handle.emit({ type: 'takeover', takeover: takeoverOf(), controlling: false }) })
    await view.findByText(en['control.paused'])
    fireEvent.keyDown(view.getByRole('application'), { key: 'a', code: 'KeyA' })
    await view.findByText(en['notice.refused'])
    expect(remote.handle.sent).toEqual([])
    act(() => { remote.handle.emit({ type: 'takeover', takeover: null, controlling: false }) })
    await view.findByText(en['control.agent'])
  })

  it('waits for explicit confirmation on the controlling desktop and allows early revocation', async () => {
    const { remote, model, view } = mount(remote => remote.status.mockResolvedValue(ok({
      ...desktopOnly, environment: { ...desktopOnly.environment, supportsTakeoverBrowsing: true },
    })), 'desktop')
    await waitFor(() => { expect(remote.attached).toContain('desktop') })
    const takeover = takeoverOf('desktop')
    act(() => { remote.handle.emit({ type: 'ready', surface: 'desktop', viewId: VIEW, takeover, controlling: false }) })
    await view.findByText(en['control.paused'])
    expect(view.queryByText(en['web.allow'])).toBeNull()
    act(() => {
      model.desktopReady()
      remote.handle.emit({ type: 'takeover', takeover, controlling: true })
    })
    fireEvent.click(await view.findByText(en['web.allow']))
    await view.findByText(en['web.body'])
    expect(remote.setTakeoverBrowsing).not.toHaveBeenCalled()
    fireEvent.click(view.getByText(en['lifecycle.cancel']))
    expect(remote.setTakeoverBrowsing).not.toHaveBeenCalled()
    fireEvent.click(view.getByText(en['web.allow']))
    fireEvent.click(within(await view.findByRole('dialog')).getByText(en['web.allow']))
    fireEvent.click(await view.findByText(en['web.stop']))
    expect(remote.setTakeoverBrowsing).toHaveBeenNthCalledWith(1, SESSION, VIEW, takeover.id, true, expect.any(AbortSignal))
    expect(remote.setTakeoverBrowsing).toHaveBeenNthCalledWith(2, SESSION, VIEW, takeover.id, false, expect.any(AbortSignal))
    await view.findByText(en['web.allow'])
  })

  it('offers Take over and Return control for an approved browser takeover awaiting its viewer', async () => {
    const { remote, view } = mount()
    await view.findByText(en['connection.connecting'])
    act(() => { remote.handle.emit({
      type: 'ready', surface: 'browser', viewId: VIEW, takeover: { ...takeoverOf(), claimable: true }, controlling: false,
    }) })
    await view.findByText(en['control.paused'])
    const take = view.getByRole('button', { name: en['action.takeover'] })
    expect(view.getByRole('button', { name: en['action.return'] })).toBeTruthy()
    fireEvent.click(take)
    await view.findByText(en['control.human'])
    expect(remote.startTakeover).toHaveBeenCalledWith(SESSION, 'browser', VIEW, expect.any(AbortSignal))
  })

  it('offers Sign in, then the hand-back, when the agent stops at a page sign-in', async () => {
    const { view, remote } = mount()
    remote.returnTakeover.mockResolvedValue(ok(undefined))
    remote.startTakeover.mockImplementation(() => {
      const claimed = { ...takeoverOf(), signin: true as const }
      remote.handle.emit({ type: 'takeover', takeover: claimed, controlling: true })
      return Promise.resolve(ok(claimed))
    })
    await view.findByText(en['connection.connecting'])
    const takeover = { ...takeoverOf(), signin: true as const, claimable: true as const }
    act(() => { remote.handle.emit({ type: 'ready', surface: 'browser', viewId: VIEW, takeover, controlling: false }) })
    const signIn = await view.findByRole('button', { name: en['signIn.begin'] })
    expect(view.queryByRole('button', { name: en['action.return'] })).toBeNull()
    fireEvent.click(signIn)
    fireEvent.click(await view.findByRole('button', { name: en['signIn.finish'] }))
    await waitFor(() => { expect(remote.returnTakeover).toHaveBeenCalledOnce() })
  })

  it('shows copy for each failed takeover', async () => {
    const { view, remote } = mount()
    await view.findByText(en['connection.connecting'])
    act(() => { remote.handle.emit({ type: 'ready', surface: 'browser', viewId: VIEW, takeover: null, controlling: false }) })
    await view.findByText(en['connection.waiting'])
    const take = await view.findByRole('button', { name: en['action.takeover'] })
    remote.startTakeover.mockResolvedValueOnce(failure('environmentView/takeover-active'))
    fireEvent.click(take)
    await view.findByText(en['error.takeoverActive'])
    remote.startTakeover.mockResolvedValueOnce(failure('environmentView/unavailable'))
    fireEvent.click(view.getByRole('button', { name: en['action.takeover'] }))
    await view.findByText(en['error.takeover'])
  })

  it('explains why the Agent stays paused when Return cannot release a desktop button', async () => {
    const { view, remote } = mount(
      remote => remote.status.mockResolvedValue(ok({ ...desktopOnly, takeover: takeoverOf('desktop') })), 'desktop',
    )
    remote.returnTakeover.mockResolvedValueOnce({
      ok: false, error: new RemoteError('environmentView/input-release-failed', 'release failed', {}),
    })
    fireEvent.click(await view.findByRole('button', { name: en['action.return'] }))
    await view.findByText(en['error.inputRelease'])
    expect(view.getByText(en['control.paused'])).toBeTruthy()
    expect(view.getByRole('button', { name: en['action.return'] }).hasAttribute('disabled')).toBe(false)
  })

  it('offers reconnecting when the view ended or failed, and hides the toggle for a surface that is not running', async () => {
    const { view, remote } = mount()
    await view.findByText(en['connection.connecting'])
    act(() => { remote.handle.emit({ type: 'closed', reason: 'failed' }) })
    await view.findByText(en['connection.failed'])
    fireEvent.click(view.getByRole('button', { name: en['action.reconnect'] }))
    expect(remote.handles).toHaveLength(2)
    act(() => { remote.handle.emit({ type: 'closed', reason: 'ended' }) })
    await view.findByText(en['connection.ended'])
    act(() => { remote.handle.emit({ type: 'closed', reason: 'unavailable' }) })
    await view.findByText(en['connection.unavailable'])
    expect(view.queryByRole('button', { name: en['action.takeover'] })).toBeNull()
  })

  it('starts a fresh viewer after desktop reconnect', async () => {
    const remote = new FakeRemote()
    remote.status.mockResolvedValue(ok(desktopOnly))
    const model = new EnvironmentViewModel(SESSION, remote, 'desktop', () => {})
    const createViewer = vi.fn<NonNullable<EnvironmentTabProps['createViewer']>>((_element, _channel, ready) => {
      ready()
      return Promise.resolve({ viewOnly: true, disconnect: vi.fn() })
    })
    const props = {
      model, useView: bindSnapshotSelector(model.state), t: makeTranslate(en), sessionId: SESSION, createViewer,
    } as EnvironmentTabProps
    const view = render(<EnvironmentTab {...props} />)
    await waitFor(() => { expect(createViewer).toHaveBeenCalledOnce() })
    act(() => { model.reconnect() })
    await waitFor(() => { expect(createViewer).toHaveBeenCalledTimes(2) })
    expect(createViewer.mock.calls[0]?.[1]).not.toBe(createViewer.mock.calls[1]?.[1])
    expect(view.getByRole('application', { name: en['screen.desktop'] })).toBeTruthy()
  })

  it('shows a desktop whose viewer cannot start as failed and detaches the stream when the tab closes', async () => {
    const { view, remote, model } = mount(remote => remote.status.mockResolvedValue(ok(desktopOnly)), 'desktop', true)
    await view.findByText(en['connection.failed'])
    expect(remote.handle.disposed).toBe(1)
    view.unmount()
    expect(model.state.getSnapshot().vnc).toBeUndefined()
  })
})

describe('EnvironmentTab input', () => {
  it('forwards the human\'s keys to the Host once they took over', async () => {
    const { view, remote } = mount()
    await view.findByText(en['connection.connecting'])
    act(() => { remote.handle.emit({ type: 'ready', surface: 'browser', viewId: VIEW, takeover: null, controlling: false }) })
    await view.findByText(en['connection.waiting'])
    fireEvent.click(view.getByRole('button', { name: en['action.takeover'] }))
    await view.findByRole('button', { name: en['action.return'] })
    fireEvent.keyDown(view.getByRole('application'), { key: 'a', code: 'KeyA' })
    expect(remote.handle.sent).toEqual([{ type: 'key', action: 'down', key: 'a', code: 'KeyA', modifiers: 0, text: 'a' }])
  })

  it('only offers takeover on an attached container and clears startup details on retry', async () => {
    const { view, remote } = mount()
    await view.findByText(en['connection.connecting'])
    act(() => { remote.handle.emit({ type: 'closed', reason: 'failed', failure: 'display' }) })
    await view.findByText(en['connection.display'])
    expect(view.container.querySelector('[data-environment-control-bar]')).toBeNull()
    fireEvent.click(view.getByRole('button', { name: en['action.reconnect'] }))
    await view.findByText(en['connection.connecting'])
    act(() => { remote.handle.emit({ type: 'closed', reason: 'failed' }) })
    await view.findByText(en['connection.failed'])
    expect(view.queryByText(en['connection.display'])).toBeNull()
  })

  it('offers a fresh connection when the desktop viewer cannot start', async () => {
    const { view, remote } = mount(remote => remote.status.mockResolvedValue(ok(desktopOnly)), 'desktop', true)
    const reconnect = await view.findByRole('button', { name: en['action.reconnect'] })
    expect(remote.handles).toHaveLength(1)
    fireEvent.click(reconnect)
    expect(remote.handles).toHaveLength(2)
  })
})

describe('layout rules', () => {
  const css = readFileSync(join(process.cwd(), 'packages/experimental/client-ui-environment-view/src/client/environment-view.module.css'), 'utf8')

  it('keeps navigation in one row and enlarges the narrow takeover target', () => {
    const narrow = css.slice(css.indexOf('@media (max-width: 480px)'))
    expect(narrow).toContain('@media (max-width: 480px)')
    expect(css).toContain('container-type: inline-size;')
    expect(css).toContain('@container (max-width: 480px)')
    expect(css).toContain('width: 264px;')
    expect(css).toMatch(/\.omniboxRow \{[^}]*min-width: 0/u)
    expect(narrow).toContain('min-height: 36px')
    expect(css).not.toMatch(/\.toolbar \{[^}]*flex-wrap: wrap/u)
  })

  it('labels the pointer with the accent foreground on the accent fill and keeps tags on accent-text', () => {
    const overlaySource = readFileSync(join(process.cwd(), 'packages/experimental/client-ui-environment-view/src/client/VirtualCursorOverlay.tsx'), 'utf8')
    expect(overlaySource).not.toContain('--dsw-accent-fg')
    expect(css).toMatch(/\.cursorBadge \{[^}]*background: var\(--dsw-accent\); color: var\(--dsw-accent-fg\)/u)
    expect(css).toMatch(/\.recordedStepTag \{[^}]*--dsw-accent-text/u)
    expect(css).not.toMatch(/\.cursor(?:Highlight|TargetPill|Svg|Ripple|Status)[^}]*--dsw-accent-fg/u)
  })

  it('takes every color from the theme tokens, so light and dark need no rules of their own', () => {
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b/iu)
    expect(css).not.toMatch(/rgba?\(/u)
    expect(css).not.toContain('prefers-color-scheme')
    // A drop shadow is allowed only as a theme token.
    expect(css).not.toMatch(/box-shadow: (?!inset |initial;|var\(--dsw-)/u)
  })
})

describe('EnvironmentTab menu keys', () => {
  it('keeps the menu open for the Escape that cancels an input-method composition', async () => {
    const { view } = mount()
    await view.findByText(en['connection.connecting'])
    const trigger = view.container.querySelector('[data-environment-menu-trigger]')
    if (trigger === null) throw new Error('the pane has no menu')
    fireEvent.click(trigger)
    fireEvent.keyDown(document, { key: 'Escape', isComposing: true })
    fireEvent.keyDown(document, { key: 'Escape', keyCode: 229 })
    expect(view.container.querySelector('[data-environment-menu]')).not.toBeNull()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(view.container.querySelector('[data-environment-menu]')).toBeNull()
  })
})
