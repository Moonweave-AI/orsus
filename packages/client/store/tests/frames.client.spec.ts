/** Frames of several windows: the first one that fires runs the work once and releases the others. */
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { addFrameWindow, createSnapshotStore, requestNextFrame, requestPublication } from '../src/index.ts'

afterEach(() => { vi.unstubAllGlobals() })

/** A window whose frames the test runs by hand; a hidden window is one the test never runs. */
function frameClock() {
  const pending = new Map<number, FrameRequestCallback>()
  let last = 0
  return {
    pending,
    requestAnimationFrame: (callback: FrameRequestCallback) => { pending.set(++last, callback); return last },
    cancelAnimationFrame: (handle: number) => { pending.delete(handle) },
    frame: () => {
      const callbacks = [...pending.values()]
      pending.clear()
      for (const callback of callbacks) callback(0)
    },
  }
}

function application() {
  const clock = frameClock()
  vi.stubGlobal('requestAnimationFrame', clock.requestAnimationFrame)
  vi.stubGlobal('cancelAnimationFrame', clock.cancelAnimationFrame)
  return clock
}

describe('frames across windows', () => {
  it('runs the work once, in whichever window draws first', () => {
    const main = application()
    const second = frameClock()
    onTestFinished(addFrameWindow(second))
    const work = vi.fn()

    requestNextFrame(work)
    second.frame()
    expect(work).toHaveBeenCalledOnce()
    expect(main.pending.size).toBe(0)

    requestNextFrame(work)
    main.frame()
    second.frame()
    expect(work).toHaveBeenCalledTimes(2)
  })

  it('reports the time of a second window on the clock of the first', () => {
    const main = application()
    const second = { ...frameClock(), performance: { timeOrigin: performance.timeOrigin + 250 } }
    const withoutClock = frameClock()
    onTestFinished(addFrameWindow(second))
    const work = vi.fn()

    requestNextFrame(work)
    second.frame()
    expect(work).toHaveBeenLastCalledWith(250)

    onTestFinished(addFrameWindow(withoutClock))
    requestNextFrame(work)
    withoutClock.frame()
    expect(work).toHaveBeenLastCalledWith(0)
    expect(main.pending.size).toBe(0)
  })

  it('cancels in every window, and ignores a frame that fires anyway', () => {
    const main = application()
    const second = frameClock()
    onTestFinished(addFrameWindow(second))
    const work = vi.fn()
    const cancel = requestNextFrame(work)
    const late = [...second.pending.values()]
    cancel()
    cancel()
    expect([main.pending.size, second.pending.size]).toEqual([0, 0])
    for (const callback of late) callback(0)
    expect(work).not.toHaveBeenCalled()
  })

  it('stops using a window once it is removed', () => {
    const main = application()
    const second = frameClock()
    addFrameWindow(second)()
    const work = vi.fn()
    requestNextFrame(work)
    expect(second.pending.size).toBe(0)
    main.frame()
    expect(work).toHaveBeenCalledOnce()
  })

  it('keeps a frame-driven store publishing while the application window is hidden', () => {
    application()
    const second = frameClock()
    onTestFinished(addFrameWindow(second))
    const store = createSnapshotStore({ n: 0 }, { flush: 'raf' })
    const seen: number[] = []
    store.subscribe(() => { seen.push(store.getSnapshot().n) })
    store.set({ n: 1 })
    second.frame()
    store.set({ n: 2 })
    second.frame()
    expect(seen).toEqual([1, 2])
  })
})

describe('publication', () => {
  it('runs once on the next frame and releases its wait', () => {
    vi.useFakeTimers()
    onTestFinished(() => { vi.useRealTimers() })
    const main = application()
    const publish = vi.fn()
    requestPublication(publish)
    expect(publish).not.toHaveBeenCalled()
    main.frame()
    expect(publish).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('runs after a short wait in a hidden window, and ignores the frame that fires later', () => {
    vi.useFakeTimers()
    onTestFinished(() => { vi.useRealTimers() })
    const main = application()
    const publish = vi.fn()
    requestPublication(publish)
    const late = [...main.pending.values()]
    vi.advanceTimersByTime(100)
    expect(publish).toHaveBeenCalledOnce()
    expect(main.pending.size).toBe(0)
    for (const callback of late) callback(0)
    expect(publish).toHaveBeenCalledOnce()
  })

  it('cancels both the frame and the wait', () => {
    vi.useFakeTimers()
    onTestFinished(() => { vi.useRealTimers() })
    const main = application()
    const publish = vi.fn()
    requestPublication(publish)()
    vi.advanceTimersByTime(100)
    expect([main.pending.size, vi.getTimerCount()]).toEqual([0, 0])
    expect(publish).not.toHaveBeenCalled()
  })

  it('runs in a microtask where the runtime has no frame clock', async () => {
    vi.stubGlobal('requestAnimationFrame', undefined)
    const publish = vi.fn()
    const cancelled = vi.fn()
    requestPublication(publish)
    requestPublication(cancelled)()
    await Promise.resolve()
    expect(publish).toHaveBeenCalledOnce()
    expect(cancelled).not.toHaveBeenCalled()
  })
})
