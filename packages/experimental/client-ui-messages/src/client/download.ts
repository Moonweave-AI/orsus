/** Browser download ownership: incomplete streams never create a Blob or trigger a download. */
export interface Downloads<Epoch> {
  /** Collect one complete JSONL stream; cancellation or failure leaves no downloadable partial archive. */
  run: (account: string, epoch: Epoch) => Promise<void>
  /** Abort active streams and wait for their consumers before Remote withdrawal. */
  close: () => Promise<void>
}
/**
 * Own archive streams and temporary object URLs for one browser plugin lifetime.
 * @param open - fixed message export stream, already authenticated by the Remote owner.
 * @returns awaited download operations and cleanup.
 */
export function downloads<Epoch>(open: (account: string, epoch: Epoch, signal: AbortSignal) => AsyncIterable<string>): Downloads<Epoch> {
  const pending = new Map<AbortController, Promise<void>>()
  const urls = new Set<string>()
  const timers = new Set<ReturnType<typeof setTimeout>>()
  let closed = false
  const consume = async (account: string, epoch: Epoch, signal: AbortSignal) => {
    const parts: string[] = []
    for await (const chunk of open(account, epoch, signal)) { signal.throwIfAborted(); parts.push(chunk) }
    signal.throwIfAborted()
    const url = URL.createObjectURL(new Blob(parts, { type: 'application/x-ndjson;charset=utf-8' }))
    urls.add(url)
    const link = document.createElement('a')
    link.href = url; link.download = 'cantilune-messages.jsonl'; link.click()
    const timer = setTimeout(() => { URL.revokeObjectURL(url); urls.delete(url); timers.delete(timer) }, 0)
    timers.add(timer)
  }
  return {
    run(account, epoch) {
      if (closed) return Promise.reject(new Error('message_downloads_closed'))
      const controller = new AbortController()
      const result = consume(account, epoch, controller.signal).finally(() => { pending.delete(controller) })
      pending.set(controller, result)
      return result
    },
    async close() {
      closed = true
      for (const controller of pending.keys()) controller.abort()
      await Promise.allSettled(pending.values())
      for (const timer of timers) clearTimeout(timer)
      timers.clear()
      for (const url of urls) URL.revokeObjectURL(url)
      urls.clear()
    },
  }
}
