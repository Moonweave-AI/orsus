/** Ordered hand-off from producers to one stream consumer, with latest-wins coalescing of screencast frames. @module */

import type { ViewFrame } from './types.ts'

/** Frames waiting for a consumer, in arrival order; at most one screencast frame waits, and it is the newest. */
export class FrameMailbox {
  private readonly queue: ViewFrame[] = []
  private waiting: PromiseWithResolvers<void> | undefined
  private failure: { readonly error: Error } | undefined
  private done = false

  /** @param onLow - runs when the consumer drained the queue below the low-water mark after `high()` reported pressure. */
  constructor(private readonly highWater: number, private readonly onLow: () => void) {}

  /** Number of frames waiting. */
  get size(): number {
    return this.queue.length
  }

  /**
   * Add a frame. A screencast frame replaces the screencast frame already waiting.
   * @param frame - the frame to deliver.
   * @returns `true` when the queue reached its high-water mark, so the producer should pause.
   */
  push(frame: ViewFrame): boolean {
    if (this.done) return false
    if (frame.type === 'frame') {
      const index = this.queue.findIndex(waiting => waiting.type === 'frame')
      if (index >= 0) this.queue[index] = frame
      else this.queue.push(frame)
    } else {
      this.queue.push(frame)
    }
    this.waiting?.resolve()
    return this.queue.length >= this.highWater
  }

  /**
   * Drop queued frames and replace the stream's outcome with a final frame.
   * @param frame - the final frame from the stream owner.
   */
  endWith(frame: Extract<ViewFrame, { type: 'closed' }>): void {
    this.queue.length = 0
    this.queue.push(frame)
    this.failure = undefined
    this.end()
  }

  /**
   * Finish the stream after the queued frames; later pushes are dropped. Idempotent.
   * @param error - makes the consumer throw once it has read the queued frames.
   */
  end(error?: Error): void {
    if (this.done) return
    this.done = true
    if (error !== undefined) this.failure = { error }
    this.waiting?.resolve()
  }

  /**
   * Deliver frames until the mailbox ends or the signal aborts.
   * @param signal - ends delivery; frames still queued are dropped.
   * @yields the queued frames in order.
   * @returns when the mailbox ends or the signal aborts.
   * @throws the error passed to {@link FrameMailbox.end} after the queue drained.
   */
  async *drain(signal: AbortSignal): AsyncGenerator<ViewFrame> {
    while (!signal.aborted) {
      const frame = this.queue.shift()
      if (frame !== undefined) {
        if (this.queue.length === 0) this.onLow()
        yield frame
        continue
      }
      if (this.done) break
      this.waiting = Promise.withResolvers<void>()
      const wake = (): void => { this.waiting?.resolve() }
      signal.addEventListener('abort', wake, { once: true })
      await this.waiting.promise
      signal.removeEventListener('abort', wake)
    }
    if (this.failure !== undefined) throw this.failure.error
  }
}
