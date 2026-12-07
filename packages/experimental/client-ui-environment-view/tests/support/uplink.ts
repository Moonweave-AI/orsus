/** A hand-driven uplink and a frame collector for stream tests. */
import { brandString } from '@moonweaveai/cantilune-brand'
import type { PeerId, RemoteInvocation } from '@moonweaveai/cantilune-typert-protocol'
import { fakeOf } from './helpers.ts'

/** Uplink the test feeds item by item. */
export class FakeUplink<T> implements AsyncIterable<T> {
  private readonly queue: T[] = []
  private waiting: PromiseWithResolvers<IteratorResult<T>> | undefined
  private done = false
  /** Number of times the consumer returned the iterator. */
  returned = 0

  /** Deliver one item. */
  push(item: T): void {
    if (this.waiting === undefined) {
      this.queue.push(item)
      return
    }
    this.waiting.resolve({ value: item, done: false })
    this.waiting = undefined
  }

  /** End the uplink. */
  end(): void {
    this.done = true
    this.waiting?.resolve({ value: undefined, done: true })
    this.waiting = undefined
  }

  [Symbol.asyncIterator](): AsyncIterator<T> {
    return {
      next: () => {
        const item = this.queue.shift()
        if (item !== undefined) return Promise.resolve({ value: item, done: false })
        if (this.done) return Promise.resolve({ value: undefined, done: true })
        this.waiting = Promise.withResolvers<IteratorResult<T>>()
        return this.waiting.promise
      },
      return: () => { this.returned += 1; this.end(); return Promise.resolve({ value: undefined, done: true }) },
    }
  }
}

/**
 * Build the invocation a Remote stream method reads its uplink from.
 * @param uplink - the test's uplink.
 * @param peer - identity shared across a viewer's calls.
 * @returns the invocation.
 */
export function invocationOf<T>(uplink: AsyncIterable<T>, peer = 'viewer'): RemoteInvocation {
  return fakeOf<RemoteInvocation>({ peer: { id: brandString<PeerId>(peer) }, uplink: () => uplink })
}

/** Reads a stream in the background so a test can wait for what it needs. */
export class Collector<T> {
  readonly items: T[] = []
  error: unknown
  finished = false
  private readonly task: Promise<void>

  constructor(stream: AsyncIterable<T>) {
    this.task = (async () => {
      try {
        for await (const item of stream) this.items.push(item)
      } catch (error) {
        this.error = error
      } finally {
        this.finished = true
      }
    })()
  }

  /** Wait until the stream ended. */
  async settled(): Promise<void> { await this.task }
}
