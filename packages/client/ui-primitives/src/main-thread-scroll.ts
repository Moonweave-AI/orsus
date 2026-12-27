/**
 * Scroll a list of costly glyphs, such as colour emoji, from the main thread. A browser scrolls on its compositor
 * ahead of rasterizing, so a fast scroll over such content shows empty rows. When a script moves `scrollTop`,
 * the next frame is shown only after its visible content is drawn: a slow machine drops frames instead.
 * The native scrollbar, keyboard and focus scrolling stay as they are.
 */

/** Pixels one wheel line stands for when the event counts lines. */
const LINE = 32
/** Share of the finger's speed kept after each frame of a released swipe. */
const FRICTION = 0.95

/**
 * Take over wheel and one-finger touch scrolling of `element`. An input that cannot move the list is left to the
 * browser, so it still reaches the surfaces around the list, and pinch or Ctrl+wheel zoom is untouched.
 * @param element - vertically scrolling list.
 * @returns removes the listeners and stops a running swipe.
 */
export function scrollOnMainThread(element: HTMLElement): () => void {
  let finger: { y: number; at: number } | undefined
  let speed = 0
  let frame = 0
  const move = (dy: number): boolean => {
    const end = element.scrollHeight - element.clientHeight
    if (dy === 0 || (dy < 0 ? element.scrollTop <= 0 : element.scrollTop >= end - 1)) return false
    element.scrollTop += dy
    return true
  }
  const stop = (): void => {
    cancelAnimationFrame(frame)
    speed = 0
  }
  const glide = (): void => {
    speed *= FRICTION
    if (Math.abs(speed) >= 1 && move(speed)) frame = requestAnimationFrame(glide)
  }
  const onWheel = (event: WheelEvent): void => {
    stop()
    if (event.ctrlKey || !event.cancelable) return
    const unit = event.deltaMode === 1 ? LINE : event.deltaMode === 2 ? element.clientHeight : 1
    if (move(event.deltaY * unit)) event.preventDefault()
  }
  const onTouchStart = (event: TouchEvent): void => {
    stop()
    const touch = event.touches.length === 1 ? event.touches[0] : undefined
    finger = touch === undefined ? undefined : { y: touch.clientY, at: event.timeStamp }
  }
  const onTouchMove = (event: TouchEvent): void => {
    const touch = event.touches.length === 1 ? event.touches[0] : undefined
    if (finger === undefined || touch === undefined || !event.cancelable) return
    const dy = finger.y - touch.clientY
    // Distance per 16 ms frame.
    speed = dy * 16 / Math.max(16, event.timeStamp - finger.at)
    finger = { y: touch.clientY, at: event.timeStamp }
    if (move(dy)) event.preventDefault()
  }
  const onTouchEnd = (event: TouchEvent): void => {
    // A finger that rested before lifting does not throw the list.
    if (finger !== undefined && event.timeStamp - finger.at < 100) frame = requestAnimationFrame(glide)
    finger = undefined
  }
  const active = { passive: false }
  element.addEventListener('wheel', onWheel, active)
  element.addEventListener('touchstart', onTouchStart, { passive: true })
  element.addEventListener('touchmove', onTouchMove, active)
  element.addEventListener('touchend', onTouchEnd)
  element.addEventListener('touchcancel', onTouchEnd)
  element.addEventListener('pointerdown', stop)
  return () => {
    stop()
    element.removeEventListener('wheel', onWheel)
    element.removeEventListener('touchstart', onTouchStart)
    element.removeEventListener('touchmove', onTouchMove)
    element.removeEventListener('touchend', onTouchEnd)
    element.removeEventListener('touchcancel', onTouchEnd)
    element.removeEventListener('pointerdown', stop)
  }
}
