/**
 * One read of the `integrations` directory shared by every part of this browser that shows it. The answer carries the
 * whole catalogue, so concurrent reads join, and while the Host reports changes the last answer is kept until one.
 */

import type { DirectoryView } from '@moonweaveai/orsus-experimental-integrations'
import type { RemoteResult } from '@moonweaveai/orsus-typert-protocol'

/** The answer of `integrations.directory`. */
export type DirectoryAnswer = RemoteResult<DirectoryView>

/** The part of the Remote client that keeps a Host stream open across reconnects. */
export interface DirectoryStreams {
  readonly $stream?: <T>(options: {
    readonly name: string
    readonly open: (signal: AbortSignal) => AsyncIterable<T>
    readonly ended: () => Error
  }) => AsyncIterable<{ readonly value: T; accept(): void }> & { dispose(): Promise<void> }
}

/** The change stream of the `integrations` namespace; absent where the Host reports no changes. */
export interface DirectoryChanges {
  readonly changes?: (signal: AbortSignal) => AsyncIterable<number>
}

/** Joins and keeps directory reads. */
export class SharedDirectory {
  private kept: Promise<DirectoryAnswer> | undefined
  private reading: Promise<DirectoryAnswer> | undefined
  private generation = 0
  private revision: number | undefined
  private watching = false
  private readonly listeners = new Set<() => void>()

  /**
   * Read the directory.
   * @param fetch - performs the request when no kept or running read answers it.
   * @returns the answer; a failed one is never kept.
   */
  read(fetch: () => Promise<DirectoryAnswer>): Promise<DirectoryAnswer> {
    if (this.watching && this.kept !== undefined) return this.kept
    if (this.reading !== undefined) return this.reading
    const generation = this.generation
    const reading: Promise<DirectoryAnswer> = fetch().then((answer) => {
      if (answer.ok && generation === this.generation) this.kept = reading
      return answer
    }).finally(() => {
      if (this.reading === reading) this.reading = undefined
    })
    this.reading = reading
    return reading
  }

  /** Forget the answer, after a command of this window or a reconnect: the next read asks again. */
  invalidate(): void {
    this.generation += 1
    this.kept = undefined
    this.reading = undefined
  }

  /**
   * Follow changes made by others, such as a second window.
   * @param listener - called after the kept answer became outdated.
   * @returns a disposer.
   */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /**
   * Follow the Host's change stream. Without one, answers are only joined, never kept.
   * @param streams - Remote client that supervises the stream.
   * @param integrations - mounted `integrations` namespace.
   * @returns a disposer that ends the stream.
   */
  watch(streams: DirectoryStreams, integrations: DirectoryChanges): () => void {
    const { changes } = integrations
    if (changes === undefined || streams.$stream === undefined) return () => {}
    const stream = streams.$stream<number>({
      name: 'integration changes',
      open: signal => changes.call(integrations, signal),
      ended: () => new Error('The integrations change stream ended.'),
    })
    const stopped = new AbortController()
    const stop = (): void => {
      stopped.abort()
      this.watching = false
      this.kept = undefined
    }
    void (async () => {
      try {
        for await (const item of stream) {
          if (stopped.signal.aborted) return
          this.changed(item.value)
          item.accept()
        }
      } catch (_lost: unknown) {
        // The stream failed for good: answers are no longer kept, so every page open reads the directory again.
      }
      stop()
    })()
    return () => {
      stop()
      void stream.dispose()
    }
  }

  private changed(revision: number): void {
    this.watching = true
    if (revision === this.revision) return
    const first = this.revision === undefined
    this.revision = revision
    this.invalidate()
    // Reads made before the first revision are already under way and need no repeat.
    if (first) return
    for (const listener of this.listeners) listener()
  }
}
