/**
 * Animation frames of every window that shows application content. A hidden window gets no frames, so work that
 * waits for the application's own window would stall content shown in a second one.
 * @module @moonweaveai/orsus-client-store/frames
 */

/** The frame clock of one window. */
type FrameWindow = Pick<Window, 'requestAnimationFrame' | 'cancelAnimationFrame'> & {
  readonly performance?: { readonly timeOrigin?: number }
}

const windows = new Set<FrameWindow>()

function normalizeFrameTime(source: FrameWindow, time: number): number {
  if (source === (globalThis as FrameWindow)) return time
  const sourceOrigin = source.performance?.timeOrigin
  const mainOrigin = (globalThis as FrameWindow).performance?.timeOrigin
  return typeof sourceOrigin === 'number' && typeof mainOrigin === 'number'
    ? time + (sourceOrigin - mainOrigin)
    : time
}

/**
 * Count a second window as a place where application content is visible.
 * @param extra - window that application content is rendered into.
 * @returns the disposer; call it when the window closes.
 */
export function addFrameWindow(extra: FrameWindow): () => void {
  windows.add(extra)
  return () => { windows.delete(extra) }
}

/**
 * Run a callback once, on the next animation frame of any window that shows application content.
 * Requires `requestAnimationFrame`; callers choose their own fallback where the runtime has none.
 * @param callback - work to run, receiving a timestamp aligned with the application window's clock.
 * @returns the disposer that cancels a callback that has not run.
 */
export function requestNextFrame(callback: (time: number) => void): () => void {
  const requests: { readonly source: FrameWindow; readonly handle: number }[] = []
  let settled = false
  const cancelExcept = (fired: FrameWindow | undefined): void => {
    settled = true
    for (const { source, handle } of requests) if (source !== fired) source.cancelAnimationFrame(handle)
  }
  for (const source of [globalThis as FrameWindow, ...windows]) {
    const handle = source.requestAnimationFrame((time) => {
      if (settled) return
      cancelExcept(source)
      callback(normalizeFrameTime(source, time))
    })
    requests.push({ source, handle })
  }
  return () => { if (!settled) cancelExcept(undefined) }
}

/** How long a publication waits for a frame; a hidden window delivers none. */
const NO_FRAME_WAIT_MS = 100

/**
 * Run a publication once: on the next animation frame, after a short wait where no frame arrives (a hidden
 * window), or in a microtask where the runtime has no frame clock.
 * @param publish - publication to run.
 * @returns the disposer that cancels a publication that has not run.
 */
export function requestPublication(publish: () => void): () => void {
  let settled = false
  let cancelFrame: (() => void) | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  const cancel = (): void => {
    settled = true
    cancelFrame?.()
    if (timer !== undefined) clearTimeout(timer)
  }
  const run = (): void => {
    if (settled) return
    cancel()
    publish()
  }
  if (typeof requestAnimationFrame !== 'function') queueMicrotask(run)
  else {
    cancelFrame = requestNextFrame(run)
    timer = setTimeout(run, NO_FRAME_WAIT_MS)
  }
  return cancel
}
