// @vitest-environment jsdom
/** The view model: status, attach, takeover commands, input gating, and VNC byte hand-off. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RemoteError } from '@moonweaveai/dsh-typert-protocol'
import { base64Of, bytesOf, EnvironmentViewModel } from '../src/client/model.ts'
import type { ViewInput, ViewSurface } from '../src/types.ts'
import { BOTH, failure, FakeRemote, ok, SESSION, takeoverOf } from './support/client-fakes.client.ts'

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

  it('encodes and decodes bytes', () => {
    const bytes = new Uint8Array(70_000).map((_, index) => index % 251)
    expect(bytesOf(base64Of(bytes))).toEqual(bytes)
  })

  it('loads the status, attaches the surface, and follows ready, waiting, frames, and takeover changes', async () => {
    expect(state()).toMatchObject({ phase: 'loading', connection: 'idle', surface: 'browser' })
    await ready()
    expect(state().connection).toBe('connecting')
    remote.handle.emit({ type: 'ready', surface: 'browser', takeover: null })
    await vi.waitFor(() => { expect(state().connection).toBe('waiting') })
    remote.handle.emit({ type: 'frame', data: 'IMG', width: 800, height: 600 })
    await vi.waitFor(() => { expect(state().screen).toEqual({ data: 'IMG', width: 800, height: 600 }) })
    expect(state().connection).toBe('live')
    remote.handle.emit({ type: 'waiting' })
    await vi.waitFor(() => { expect(state().screen).toBeUndefined() })
    remote.handle.emit({ type: 'takeover', takeover: takeoverOf() })
    await vi.waitFor(() => { expect(state().takeover).toEqual(takeoverOf()) })
  })

  it('goes live as soon as a desktop is ready, and starts on the first surface the environment offers', async () => {
    remote.status.mockResolvedValue(ok({ environment: { provider: 'docker', os: 'linux', surfaces: ['desktop'] }, takeover: takeoverOf('desktop') }))
    await ready()
    expect(state()).toMatchObject({ surface: 'desktop', takeover: takeoverOf('desktop') })
    expect(remote.attached).toEqual(['desktop'])
    remote.handle.emit({ type: 'ready', surface: 'desktop', takeover: takeoverOf('desktop') })
    await vi.waitFor(() => { expect(state().connection).toBe('live') })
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

  it('switches the label without attaching when the environment does not offer the surface, and does nothing before start', async () => {
    const idle = new EnvironmentViewModel(SESSION, remote, 'browser', () => {})
    idle.select('desktop')
    expect(idle.state.getSnapshot().surface).toBe('browser')
    remote.status.mockResolvedValue(ok({ environment: { provider: 'docker', os: 'linux', surfaces: [] }, takeover: null }))
    model.start()
    await vi.waitFor(() => { expect(state().phase).toBe('ready') })
    model.select('desktop')
    expect(state().surface).toBe('desktop')
    expect(remote.handles).toHaveLength(0)
  })

  it('takes over and returns control, and blocks switching while the human controls the surface', async () => {
    await ready()
    await model.takeOver()
    expect(remote.startTakeover).toHaveBeenCalledWith(SESSION, 'browser', expect.any(AbortSignal))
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
    await ready()
    remote.startTakeover.mockImplementationOnce(outcome)
    await model.takeOver()
    expect(state()).toMatchObject({ takeover: null, busy: false, notice })
  })

  it('ignores a command before start, while another is in flight, and after the tab closed', async () => {
    await model.takeOver()
    expect(remote.startTakeover).not.toHaveBeenCalled()
    await ready()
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
    await ready()
    model.send(move)
    expect(remote.handle.sent).toEqual([])
    expect(state().notice).toBe('refused')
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
    expect(remote.handles).toHaveLength(before)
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
    const stop = model.vnc.onBytes(first)
    await vi.waitFor(() => { expect(first).toHaveBeenCalledWith(new Uint8Array([1, 2])) })
    remote.handle.emit({ type: 'vnc', data: base64Of(new Uint8Array([3])) })
    await vi.waitFor(() => { expect(first).toHaveBeenCalledWith(new Uint8Array([3])) })
    stop()
    model.vnc.send(new Uint8Array([9]))
    expect(remote.handle.sent).toEqual([{ type: 'vnc', data: base64Of(new Uint8Array([9])) }])
  })

  it('maps an unexpected error code as a failed takeover', async () => {
    await ready()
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
})
