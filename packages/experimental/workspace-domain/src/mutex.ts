/**
 * Keyed per-entity async mutex preventing lost updates when multiple agents concurrently mutate
 * the same document, database table, file tree, or entity.
 * @module @moonweaveai/cantilune-experimental-workspace-domain/mutex
 */

/**
 * FIFO keyed async lock supporting single-key and deadlock-free sorted multi-key acquisition.
 */
export class KeyedEntityMutex {
  private readonly tails = new Map<string, Promise<void>>()

  /**
   * Run `fn` exclusively for one lock key. Subsequent callers on the same key wait in FIFO order.
   * @param key - opaque lock key (e.g. `doc:<spaceId>:<docId>`).
   * @param fn - critical section to execute.
   * @returns result of `fn`.
   */
  async withLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const previous = this.tails.get(key) ?? Promise.resolve()
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const tail = previous.then(() => gate, () => gate)
    this.tails.set(key, tail)
    try {
      await previous
      return await fn()
    } finally {
      release()
      if (this.tails.get(key) === tail) this.tails.delete(key)
    }
  }

  /**
   * Acquire a deduplicated, lexicographically sorted set of lock keys to prevent circular deadlocks,
   * then run `fn` and release all keys in reverse order.
   * @param keys - one or more lock keys.
   * @param fn - critical section to execute.
   * @returns result of `fn`.
   */
  withLocks<T>(keys: readonly string[], fn: () => Promise<T>): Promise<T> {
    const unique = [...new Set(keys.filter(k => k.trim() !== ''))].sort()
    if (unique.length === 0) return fn()
    const run = (index: number): Promise<T> => {
      const key = unique[index]
      if (key === undefined) return fn()
      return this.withLock(key, () => run(index + 1))
    }
    return run(0)
  }
}
