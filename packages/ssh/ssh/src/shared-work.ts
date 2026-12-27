/**
 * One run of a slow job for every caller that asks for the same thing while it runs.
 * @module @moonweaveai/orsus-ssh/shared-work
 */

interface Job<T, P> {
  readonly done: Promise<T>
  readonly listeners: Set<(progress: P) => void>
  readonly stop: AbortController
  waiters: number
  last?: P
}

/** Jobs running now, by what they produce. */
export class SharedWork<T, P> {
  private readonly jobs = new Map<string, Job<T, P>>()

  /**
   * Join the job for `key`, starting it when none runs. A caller that cancels leaves it; the job itself is
   * cancelled only when every caller has left.
   * @param key - what the job produces.
   * @param signal - this caller's cancellation.
   * @param listener - told this job's progress, from the last report on.
   * @param work - the job; it receives its own cancellation and a progress sink.
   * @returns the job's result.
   */
  async join(
    key: string,
    signal: AbortSignal | undefined,
    listener: (progress: P) => void,
    work: (signal: AbortSignal, report: (progress: P) => void) => Promise<T>,
  ): Promise<T> {
    signal?.throwIfAborted()
    const job = this.jobs.get(key) ?? this.start(key, work)
    job.waiters++
    job.listeners.add(listener)
    if (job.last !== undefined) listener(job.last)
    const left = Promise.withResolvers<never>()
    const leave = (): void => { left.reject(signal?.reason) }
    signal?.addEventListener('abort', leave, { once: true })
    try {
      return await Promise.race([job.done, left.promise])
    } finally {
      signal?.removeEventListener('abort', leave)
      job.listeners.delete(listener)
      job.waiters--
      if (job.waiters === 0 && signal?.aborted === true) {
        this.forget(key, job)
        job.stop.abort(signal.reason)
      }
    }
  }

  private start(key: string, work: (signal: AbortSignal, report: (progress: P) => void) => Promise<T>): Job<T, P> {
    const stop = new AbortController()
    const listeners = new Set<(progress: P) => void>()
    const done = Promise.resolve().then(() => work(stop.signal, (progress) => {
      job.last = progress
      for (const listener of listeners) listener(progress)
    }))
    const job: Job<T, P> = { done, listeners, stop, waiters: 0 }
    this.jobs.set(key, job)
    const over = (): void => { this.forget(key, job) }
    void done.then(over, over)
    return job
  }

  private forget(key: string, job: Job<T, P>): void {
    if (this.jobs.get(key) === job) this.jobs.delete(key)
  }
}
