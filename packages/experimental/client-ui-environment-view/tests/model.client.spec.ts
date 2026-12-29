// @vitest-environment jsdom
/** The view model: status, attach, takeover commands, input gating, and VNC byte hand-off. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RemoteError } from '@moonweaveai/orsus-typert-protocol'
import { base64Of, bytesOf, DESK_IN_USE, EnvironmentViewModel } from '../src/client/model.ts'
import type { ViewInput, ViewSurface } from '../src/types.ts'
import { BOTH, failure, FakeRemote, ok, SESSION, takeoverOf, VIEW } from './support/client-fakes.client.ts'

const move: ViewInput = { type: 'pointer', action: 'move', x: 1, y: 1, button: 'none', clicks: 0, modifiers: 0 }

describe('EnvironmentViewModel', () => {
  let remote: FakeRemote
  let remembered: ViewSurface[]
  let model: EnvironmentViewModel
  const state = () => model.state.getSnapshot()

  beforeEach(() => {
    remote = new FakeRemote()
    remembered = []
    model = new EnvironmentViewModel(SESSION, remote, 'browser', (surface) => { remembered.push(surface) })
  })
  afterEach(() => { model.dispose() })

  const ready = async (): Promise<void> => {
    model.start()
    await vi.waitFor(() => { expect(state().phase).toBe('ready'); expect(remote.handles).toHaveLength(1) })
  }

  const browserReady = async (): Promise<void> => {
    await ready()
    remote.handle.emit({ type: 'ready', surface: 'browser', viewId: VIEW, takeover: null, controlling: false })
    await vi.waitFor(() => { expect(state().connection).toBe('waiting') })
  }

  it('keeps a refusal to put a used computer to sleep for the view to word', async () => {
    await ready()
    Object.assign(remote, {
      deskLifecycle: async () => ({ ok: false, error: { code: 'environmentView/in-use', message: 'raw Host words' } }),
    })
    expect(await model.runDeskLifecycle({ action: 'sleep', environmentId: 'env-1' })).toBe(false)
    expect(state().deskError).toBe(DESK_IN_USE)
  })

  it('encodes and decodes bytes', () => {
    const bytes = new Uint8Array(70_000).map((_, index) => index % 251)
    expect(bytesOf(base64Of(bytes))).toEqual(bytes)
  })

  it('reattaches after a host browser mode switch and waits for input authority before forwarding input', async () => {
    await browserReady()
    const previous = remote.handle
    previous.emit({ type: 'closed', reason: 'browser-mode' })
    await vi.waitFor(() => { expect(remote.handles).toHaveLength(2) })
    expect(previous.disposed).toBe(1)
    remote.handle.emit({ type: 'ready', surface: 'browser', viewId: VIEW, takeover: null, controlling: false })
    await vi.waitFor(() => { expect(state().connection).toBe('waiting') })
    remote.startTakeover.mockResolvedValueOnce(ok(takeoverOf()))
    model.send({ type: 'text', text: 'hello' })
    await vi.waitFor(() => { expect(state().takeover).toEqual(takeoverOf()) })
    expect(remote.handle.sent).toEqual([])
    model.send({ type: 'text', text: ' world' })
    expect(remote.startTakeover).toHaveBeenCalledOnce()
    remote.handle.emit({ type: 'takeover', takeover: takeoverOf(), controlling: true })
    await vi.waitFor(() => {
      expect(remote.handle.sent).toEqual([{ type: 'text', text: 'hello' }, { type: 'text', text: ' world' }])
    })
  })

  it('shares a connection until the final view releases it', async () => {
    const first = model.retain()
    const second = model.retain()
    await vi.waitFor(() => { expect(remote.handles).toHaveLength(1) })
    first()
    first()
    expect(remote.handle.disposed).toBe(0)
    second()
    expect(remote.handle.disposed).toBe(1)
  })

  it('loads the status, attaches the surface, and follows ready, waiting, frames, and takeover changes', async () => {
    expect(state()).toMatchObject({ phase: 'loading', connection: 'idle', surface: 'browser' })
    await ready()
    expect(state().connection).toBe('connecting')
    remote.handle.emit({ type: 'ready', surface: 'browser', viewId: VIEW, takeover: null, controlling: false })
    await vi.waitFor(() => { expect(state().connection).toBe('waiting') })
    remote.handle.emit({ type: 'frame', data: 'IMG', width: 800, height: 600 })
    await vi.waitFor(() => { expect(state().screen).toEqual({ data: 'IMG', width: 800, height: 600 }) })
    expect(state().connection).toBe('live')
    remote.handle.emit({ type: 'waiting' })
    await vi.waitFor(() => { expect(state().screen).toBeUndefined() })
    remote.handle.emit({ type: 'takeover', takeover: takeoverOf(), controlling: true })
    await vi.waitFor(() => { expect(state().takeover).toEqual(takeoverOf()) })
  })

  it.each(['already active', 'starts while watching'] as const)('opens the browser when a takeover %s on a remembered desktop view', async (when) => {
    model = new EnvironmentViewModel(SESSION, remote, 'desktop', (surface) => { remembered.push(surface) })
    const takeover = { ...takeoverOf(), claimable: true as const }
    if (when === 'already active') remote.status.mockResolvedValue(ok({ environment: BOTH.environment, takeover }))
    await ready()
    if (when === 'starts while watching') {
      expect(remote.attached).toEqual(['desktop'])
      remote.handle.emit({ type: 'takeover', takeover, controlling: false })
    }
    await vi.waitFor(() => { expect(remote.attached.at(-1)).toBe('browser') })
    expect(state()).toMatchObject({ surface: 'browser', takeover })
    await model.giveBack()
    expect(remote.returnTakeover).toHaveBeenCalledOnce()
  })

  it('waits for the desktop handshake and starts on the first surface the environment offers', async () => {
    remote.status.mockResolvedValue(ok({ environment: { provider: 'docker', os: 'linux', surfaces: ['desktop'] }, takeover: takeoverOf('desktop') }))
    await ready()
    expect(state()).toMatchObject({ surface: 'desktop', takeover: takeoverOf('desktop') })
    expect(remote.attached).toEqual(['desktop'])
    remote.handle.emit({ type: 'ready', surface: 'desktop', viewId: VIEW, takeover: takeoverOf('desktop'), controlling: false })
    await vi.waitFor(() => { expect(state().connection).toBe('connecting') })
    model.desktopReady()
    expect(state().connection).toBe('live')
  })

  it('shows the empty state without attaching when no environment or display exists', async () => {
    remote.status.mockResolvedValue(ok({ environment: null, takeover: null }))
    model.start()
    await vi.waitFor(() => { expect(state().phase).toBe('ready') })
    expect(remote.handles).toHaveLength(0)
  })

  it.each([
    ['a refused read', () => Promise.resolve(failure('environmentView/unavailable'))],
    ['a carrier failure', () => Promise.reject(new Error('offline'))],
  ])('reports %s and recovers on reload', async (_, outcome) => {
    remote.status.mockImplementationOnce(outcome)
    model.start()
    await vi.waitFor(() => { expect(state().phase).toBe('error') })
    model.reload()
    await vi.waitFor(() => { expect(state().phase).toBe('ready') })
  })

  it('drops a status read that finishes after the tab closed', async () => {
    const pending = Promise.withResolvers<ReturnType<typeof ok<typeof BOTH>>>()
    remote.status.mockReturnValueOnce(pending.promise)
    model.start()
    model.dispose()
    pending.resolve(ok(BOTH))
    await Promise.resolve()
    expect(state().phase).toBe('loading')
    expect(remote.handles).toHaveLength(0)
  })

  it('switches surfaces, remembers the choice, and ignores a switch to the current or unavailable surface', async () => {
    await ready()
    model.select('browser')
    expect(remembered).toEqual([])
    model.select('desktop')
    expect(remembered).toEqual(['desktop'])
    expect(remote.attached).toEqual(['browser', 'desktop'])
    expect(remote.handles[0]?.disposed).toBe(1)
    expect(state().screen).toBeUndefined()
  })

  it('switches the label without attaching when the environment does not offer the surface, and auto-starts on select when idle', async () => {
    remote.status.mockResolvedValue(ok({ environment: { provider: 'docker', os: 'linux', surfaces: [] }, takeover: null }))
    const idle = new EnvironmentViewModel(SESSION, remote, 'browser', () => {})
    idle.select('desktop')
    expect(idle.state.getSnapshot().surface).toBe('desktop')
    await vi.waitFor(() => { expect(idle.state.getSnapshot().phase).toBe('ready') })
    expect(remote.handles).toHaveLength(0)
    idle.dispose()
    model.start()
    await vi.waitFor(() => { expect(state().phase).toBe('ready') })
    model.select('desktop')
    expect(state().surface).toBe('desktop')
    expect(remote.handles).toHaveLength(0)
  })

  it('takes over and returns control, and blocks switching while the human controls the surface', async () => {
    await browserReady()
    await model.takeOver()
    expect(remote.startTakeover).toHaveBeenCalledWith(SESSION, 'browser', VIEW, expect.any(AbortSignal))
    expect(state()).toMatchObject({ takeover: takeoverOf(), busy: false, notice: undefined })
    model.select('desktop')
    expect(state().surface).toBe('browser')
    await model.giveBack()
    expect(state().takeover).toBeNull()
  })

  it.each([
    ['another window already has control', () => Promise.resolve(failure('environmentView/takeover-active')), 'takeover-active'],
    ['the Host refuses', () => Promise.resolve(failure('environmentView/unavailable')), 'takeover-failed'],
    ['the call fails', () => Promise.reject(new Error('offline')), 'takeover-failed'],
  ])('keeps the agent in control when %s', async (_, outcome, notice) => {
    await browserReady()
    remote.startTakeover.mockImplementationOnce(outcome)
    await model.takeOver()
    expect(state()).toMatchObject({ takeover: null, busy: false, notice })
  })

  it('ignores a command before start, while another is in flight, and after the tab closed', async () => {
    await model.takeOver()
    expect(remote.startTakeover).not.toHaveBeenCalled()
    await browserReady()
    const pending = Promise.withResolvers<ReturnType<typeof ok<ReturnType<typeof takeoverOf>>>>()
    remote.startTakeover.mockReturnValueOnce(pending.promise)
    const first = model.takeOver()
    await model.takeOver()
    expect(remote.startTakeover).toHaveBeenCalledOnce()
    model.dispose()
    pending.resolve(ok(takeoverOf()))
    await first
    expect(state().takeover).toBeNull()
  })

  it('sends input only while the human controls the viewed surface', async () => {
    await browserReady()
    model.send(move)
    expect(remote.handle.sent).toEqual([])
    // Resting the pointer on the picture is no request, so nothing asks for a takeover.
    expect(state().notice).toBeUndefined()
    await model.takeOver()
    model.send(move)
    expect(remote.handle.sent).toEqual([move])
    remote.handle.sendError = new Error('stream ended')
    model.send(move)
    expect(state().connection).toBe('failed')
    model.blocked()
    expect(state().notice).toBe('refused')
  })

  it('ends and fails the connection from the stream, and reconnects', async () => {
    await ready()
    remote.handle.emit({ type: 'closed', reason: 'unavailable' })
    await vi.waitFor(() => { expect(state().connection).toBe('unavailable') })
    remote.handle.emit({ type: 'closed', reason: 'failed' })
    await vi.waitFor(() => { expect(state().connection).toBe('failed') })
    remote.handle.emit({ type: 'closed', reason: 'ended' })
    await vi.waitFor(() => { expect(state().connection).toBe('ended') })
    model.reconnect()
    expect(remote.handles).toHaveLength(2)
    remote.handle.emit({ type: 'refused' })
    await vi.waitFor(() => { expect(state().notice).toBe('refused') })
    remote.handle.finish()
    await vi.waitFor(() => { expect(state().connection).toBe('ended') })
    model.reconnect()
    remote.handle.fail(new Error('carrier lost'))
    await vi.waitFor(() => { expect(state().connection).toBe('failed') })
    const before = remote.handles.length
    model.dispose()
    model.reconnect()
    await vi.waitFor(() => { expect(remote.handles.length).toBeGreaterThan(before) })
  })

  it('auto-steps in and delivers click/key/navigation input when human interacts while agent is controlling', async () => {
    await browserReady()
    expect(state().controlling).toBe(false)
    model.send({ type: 'navigate', url: 'climate news' })
    await vi.waitFor(() => { expect(state().controlling).toBe(true) })
    expect(remote.startTakeover).toHaveBeenCalledWith(SESSION, 'browser', VIEW, expect.any(AbortSignal))
    expect(remote.handle.sent).toEqual([{ type: 'navigate', url: 'climate news' }])
  })

  it('wakes a disposed model cleanly on selectOnOpen', async () => {
    await browserReady()
    const handlesBefore = remote.handles.length
    model.dispose()
    model.selectOnOpen('desktop')
    await vi.waitFor(() => { expect(remote.handles.length).toBeGreaterThan(handlesBefore) })
    expect(state().surface).toBe('desktop')
    expect(remote.attached.at(-1)).toBe('desktop')
  })

  it('does not overwrite a settled connection when the stream ends afterwards', async () => {
    await ready()
    remote.handle.emit({ type: 'closed', reason: 'unavailable' })
    await vi.waitFor(() => { expect(state().connection).toBe('unavailable') })
    remote.handle.finish()
    await Promise.resolve()
    expect(state().connection).toBe('unavailable')
  })

  it('hands VNC bytes to the viewer, replaying those that arrived first, and sends the viewer\'s bytes up', async () => {
    remote.status.mockResolvedValue(ok({ environment: { provider: 'docker', os: 'linux', surfaces: ['desktop'] }, takeover: null }))
    await ready()
    remote.handle.emit({ type: 'vnc', data: base64Of(new Uint8Array([1, 2])) })
    await vi.waitFor(() => { expect(state().connection).not.toBe('idle') })
    const first = vi.fn()
    const pipe = state().vnc
    if (pipe === undefined) throw new Error('desktop pipe did not attach')
    const stop = pipe.onBytes(first)
    await vi.waitFor(() => { expect(first).toHaveBeenCalledWith(new Uint8Array([1, 2])) })
    remote.handle.emit({ type: 'vnc', data: base64Of(new Uint8Array([3])) })
    await vi.waitFor(() => { expect(first).toHaveBeenCalledWith(new Uint8Array([3])) })
    stop()
    pipe.send(new Uint8Array([9]))
    expect(remote.handle.sent).toEqual([{ type: 'vnc', data: base64Of(new Uint8Array([9])) }])
  })

  it.each(['start', 'return'] as const)('re-enables control when a pending %s settles after close and reopen', async (action) => {
    const takeover = takeoverOf()
    const starting = Promise.withResolvers<ReturnType<typeof ok<typeof takeover>>>()
    const returning = Promise.withResolvers<ReturnType<typeof ok<undefined>>>()
    await browserReady()
    if (action === 'start') remote.startTakeover.mockReturnValueOnce(starting.promise)
    else remote.returnTakeover.mockReturnValueOnce(returning.promise)
    const pending = action === 'start' ? model.takeOver() : model.giveBack()
    expect(state().busy).toBe(true)
    model.dispose()
    remote.status.mockResolvedValueOnce(ok({ ...BOTH, takeover }))
    model.start()
    await vi.waitFor(() => { expect(state()).toMatchObject({ phase: 'ready', busy: false, takeover }) })
    starting.resolve(ok(takeover))
    returning.resolve(ok(undefined))
    await pending
    expect(state()).toMatchObject({ busy: false, takeover, controlling: false })
    await model.giveBack()
    await vi.waitFor(() => { expect(state().takeover).toBeNull() })
  })

  it('reconnects the desktop with a new pipe and keeps late bytes and writes on the old stream', async () => {
    model = new EnvironmentViewModel(SESSION, remote, 'desktop', () => {})
    await ready()
    const old = state().vnc
    if (old === undefined) throw new Error('desktop pipe did not attach')
    const oldListener = vi.fn()
    old.onBytes(oldListener)
    model.reconnect()
    const fresh = state().vnc
    if (fresh === undefined) throw new Error('desktop pipe did not reconnect')
    expect(fresh).not.toBe(old)
    remote.handle.emit({ type: 'vnc', data: base64Of(new Uint8Array([4])) })
    old.send(new Uint8Array([9]))
    const newListener = vi.fn()
    fresh.onBytes(newListener)
    await vi.waitFor(() => { expect(newListener).toHaveBeenCalledWith(new Uint8Array([4])) })
    expect(oldListener).not.toHaveBeenCalled()
    expect(remote.handle.sent).toEqual([])
  })

  it('maps an unexpected error code as a failed takeover', async () => {
    await browserReady()
    remote.startTakeover.mockResolvedValueOnce({ ok: false, error: new RemoteError('environmentView/not-bound', 'x', {}) })
    await model.takeOver()
    expect(state().notice).toBe('takeover-failed')
  })

  it('ignores frames and failures of a stream it already left', async () => {
    await ready()
    const old = remote.handle
    vi.spyOn(old, 'dispose').mockImplementation(() => {})
    model.reconnect()
    expect(remote.handles).toHaveLength(2)
    old.emit({ type: 'frame', data: 'LATE', width: 1, height: 1 })
    await Promise.resolve()
    expect(state().screen).toBeUndefined()
    const other = new FakeRemote()
    const second = new EnvironmentViewModel(SESSION, other, 'browser', () => {})
    second.start()
    await vi.waitFor(() => { expect(other.handles).toHaveLength(1) })
    const first = other.handle
    vi.spyOn(first, 'dispose').mockImplementation(() => {})
    second.reconnect()
    first.fail(new Error('late failure'))
    await Promise.resolve()
    await Promise.resolve()
    expect(second.state.getSnapshot().connection).toBe('connecting')
    second.dispose()
  })

  it('records the container runtime a re-probe finds and leaves the busy state', async () => {
    const reprobeContainerRuntime = vi.fn(async () => ok({ available: true, canProvisionLocalContainer: true }))
    Object.assign(remote, { reprobeContainerRuntime })
    await model.reprobeContainerRuntime()
    expect(reprobeContainerRuntime).toHaveBeenCalledWith(SESSION, expect.any(AbortSignal))
    expect(state().deskBusy).toBe(false)
  })

  it('moves the sign-in view with the dock only while a sign-in runs, and ignores a failed move', async () => {
    const browserTabSignIn = vi.fn(async (_id: string, action: string) => {
      if (action === 'bounds') throw new Error('window closed')
      return ok({ active: true, reparentedToDock: true })
    })
    Object.assign(remote, { browserTabSignIn })
    const bounds = { x: 1, y: 2, width: 3, height: 4 }
    await model.updateBrowserTabSignInBounds(bounds)
    expect(browserTabSignIn).not.toHaveBeenCalled()
    await model.beginBrowserTabSignIn(null)
    await expect(model.updateBrowserTabSignInBounds(bounds)).resolves.toBeUndefined()
    expect(browserTabSignIn).toHaveBeenLastCalledWith(SESSION, 'bounds', bounds, expect.any(AbortSignal))
  })
})
