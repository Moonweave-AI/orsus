/** Per-key operation ordering shared by resident-scoped stores. */

/**
 * Run `run` after earlier calls with the same key settle; a failure reaches only its own caller.
 * @param queues - the caller's tail per key; a key is removed when its last call settles.
 * @param key - calls sharing this key run one at a time.
 * @param run - operation to run in turn.
 * @returns the operation's result.
 */
export async function serializeByKey<K, T>(queues: Map<K, Promise<undefined>>, key: K, run: () => Promise<T>): Promise<T> {
  const result = (queues.get(key) ?? Promise.resolve()).then(run)
  const tail = result.then(() => undefined, (_failure: unknown) => undefined)
  queues.set(key, tail)
  try {
    return await result
  } finally {
    if (queues.get(key) === tail) queues.delete(key)
  }
}
