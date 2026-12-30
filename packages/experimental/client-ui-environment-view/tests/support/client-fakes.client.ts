/** Fakes of the generated Client namespace and its stream handle. */
import { vi } from 'vitest'
import { RemoteError, type RemoteResult, type RemoteStreamHandle } from '@moonweaveai/orsus-typert-protocol'
import { brandString } from '@moonweaveai/orsus-brand'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import type { EnvironmentViewRemote } from '../../src/client/model.ts'
import type { EnvironmentViewStatus, TakeoverId, TakeoverView, ViewFrame, ViewId, ViewInput, ViewSurface } from '../../src/types.ts'

export const VIEW = brandString<ViewId>('view-1')

export const SESSION = brandString<SessionId>('session-1')

export const takeoverOf = (surface: ViewSurface = 'browser'): TakeoverView => ({ id: brandString<TakeoverId>('t1'), surface, startedAt: 1 })

export const ok = <T>(value: T): RemoteResult<T> => ({ ok: true, value })
export const failure = (code: 'environmentView/takeover-active' | 'environmentView/unavailable'): RemoteResult<never> => ({
  ok: false,
  error: code === 'environmentView/takeover-active'
    ? new RemoteError('environmentView/takeover-active', 'refused', {})
    : new RemoteError('environmentView/unavailable', 'refused', {}),
})

export const BOTH: EnvironmentViewStatus = { environment: { provider: 'docker', os: 'linux', surfaces: ['browser', 'desktop'] }, takeover: null }

/** A stream handle the test feeds frames into. */
export class FakeHandle implements RemoteStreamHandle<ViewFrame, ViewInput> {
  readonly sent: ViewInput[] = []
  disposed = 0
  sendError: Error | undefined
  private readonly queue: Array<IteratorResult<ViewFrame> | Error> = []
  private waiting: PromiseWithResolvers<IteratorResult<ViewFrame>> | undefined

  emit(frame: ViewFrame): void { this.deliver({ value: frame, done: false }) }
  finish(): void { this.deliver({ value: undefined, done: true }) }
  fail(error: Error): void { this.deliver(error) }

  send(item: ViewInput): void {
    if (this.sendError !== undefined) throw this.sendError
    this.sent.push(item)
  }

  end(): void { this.finish() }
  dispose(): void { this.disposed += 1; this.finish() }

  [Symbol.asyncIterator](): AsyncIterator<ViewFrame> {
    return {
      next: () => {
        const next = this.queue.shift()
        if (next instanceof Error) return Promise.reject(next)
        if (next !== undefined) return Promise.resolve(next)
        this.waiting = Promise.withResolvers<IteratorResult<ViewFrame>>()
        return this.waiting.promise
      },
    }
  }

  private deliver(item: IteratorResult<ViewFrame> | Error): void {
    const waiting = this.waiting
    if (waiting === undefined) { this.queue.push(item); return }
    this.waiting = undefined
    if (item instanceof Error) waiting.reject(item); else waiting.resolve(item)
  }
}

/** A Client namespace over scripted results. */
export class FakeRemote implements EnvironmentViewRemote {
  status = vi.fn<EnvironmentViewRemote['status']>(() => Promise.resolve(ok(BOTH)))
  startTakeover = vi.fn<EnvironmentViewRemote['startTakeover']>((_id, surface) => {
    const takeover = takeoverOf(surface)
    this.handle.emit({ type: 'takeover', takeover, controlling: true })
    return Promise.resolve(ok(takeover))
  })
  setTakeoverBrowsing = vi.fn<NonNullable<EnvironmentViewRemote['setTakeoverBrowsing']>>(
    (_session, _view, _takeover, enabled) => Promise.resolve(ok(enabled)),
  )
  returnTakeover = vi.fn<EnvironmentViewRemote['returnTakeover']>(() => {
    this.handle.emit({ type: 'takeover', takeover: null, controlling: false })
    return Promise.resolve(ok(undefined))
  })
  readonly handles: FakeHandle[] = []
  readonly attached: ViewSurface[] = []

  attach(_id: SessionId, surface: ViewSurface): FakeHandle {
    const handle = new FakeHandle()
    this.handles.push(handle)
    this.attached.push(surface)
    return handle
  }

  get handle(): FakeHandle {
    const handle = this.handles.at(-1)
    if (handle === undefined) throw new Error('no stream attached')
    return handle
  }
}

/**
 * Build a fake that provides only the members a test exercises.
 * @param members - the members the code under test reads.
 * @returns the fake, typed as the full interface.
 */
export function fakeOf<T>(members: { [K in keyof T]?: unknown }): T {
  return members as T
}

/**
 * Brand a string as a Session id.
 * @param value - the id text.
 * @returns the branded id.
 */
export const sid = (value: string): SessionId => brandString<SessionId>(value)
