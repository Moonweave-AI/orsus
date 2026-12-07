/**
 * Per-key ordering of asynchronous operations with a drain for disposal.
 * @module @moonweaveai/cantilune-experimental-resident-profile-controller/src/keyed-serializer
 */

import { agentUnavailable } from './errors.ts'

/** Runs operations of one key in order. A failure reaches only its own caller. */
export class KeyedSerializer {
  private readonly tails = new Map<string, Promise<undefined>>()
  private readonly admitted = new Set<Promise<unknown>>()
  private closed = false

  /**
   * Run an operation after earlier operations of the same key settle. An operation may run another key inside.
   * @param key - ordering key.
   * @param operation - work to run.
   * @returns the operation's result.
   */
  async run<T>(key: string, operation: () => Promise<T>): Promise<T> {
    const result = (this.tails.get(key) ?? Promise.resolve()).then(operation)
    const tail = result.then(() => undefined, (_failure: unknown) => undefined)
    this.tails.set(key, tail)
    this.admitted.add(tail)
    try {
      return await result
    } finally {
      this.admitted.delete(tail)
      if (this.tails.get(key) === tail) this.tails.delete(key)
    }
  }

  /**
   * Check that new outer work may start. Callers check before their first {@link KeyedSerializer.run}.
   * @throws RemoteError `resident-profile/agent-unavailable` after {@link KeyedSerializer.close}.
   */
  assertOpen(): void {
    if (this.closed) throw agentUnavailable('journal')
  }

  /** Refuse new work and wait for every admitted operation. */
  async close(): Promise<void> {
    this.closed = true
    await this.drain()
  }

  /** Wait until no admitted operation is running. */
  async drain(): Promise<void> {
    while (this.admitted.size > 0) await Promise.all(this.admitted)
  }
}
