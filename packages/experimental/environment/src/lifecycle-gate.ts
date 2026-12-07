/**
 * Per-key serialization of asynchronous lifecycle operations.
 * @module @moonweaveai/cantilune-experimental-environment/lifecycle-gate
 */

/**
 * Runs operations for one key strictly one after another in call order; operations for different
 * keys run concurrently. One gate owns every start, suspend, destroy, restore, snapshot, and update
 * of an environment, so each observes the state the previous one committed.
 */
export class LifecycleGate<K> {
  private readonly tails = new Map<K, Promise<void>>()

  /**
   * Run `operation` after every earlier operation on `key` has settled.
   * @param key - serialization key.
   * @param operation - work that owns `key` until its promise settles.
   * @returns the operation's result; a rejection does not block later operations.
   */
  async run<T>(key: K, operation: () => Promise<T>): Promise<T> {
    const previous = this.tails.get(key)
    const settled = Promise.withResolvers<void>()
    const tail = (previous ?? Promise.resolve()).then(() => settled.promise)
    this.tails.set(key, tail)
    try {
      await previous
      return await operation()
    } finally {
      settled.resolve()
      void tail.then(() => {
        if (this.tails.get(key) === tail) this.tails.delete(key)
      })
    }
  }
}
