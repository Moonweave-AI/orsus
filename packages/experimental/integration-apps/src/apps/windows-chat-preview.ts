/** Read-only notification history and local update hints for QQ and WeChat. */
import { watch } from 'node:fs'
import { dirname } from 'node:path'
import {
  readWindowsNotificationMessages, type WindowsNotificationApp, type WindowsNotificationMessage,
} from './windows-notification-reader.ts'

type Profiles = (app: WindowsNotificationApp) => Promise<ReadonlyMap<string, string>>
type Read = (app: WindowsNotificationApp, signal: AbortSignal) => Promise<readonly WindowsNotificationMessage[]>

async function capture(app: WindowsNotificationApp, signal: AbortSignal): Promise<readonly WindowsNotificationMessage[]> {
  signal.throwIfAborted()
  return readWindowsNotificationMessages(app, { limit: 200 })
}

type Snapshot = { readonly at: number; readonly rows: readonly WindowsNotificationMessage[] }

/** Shares a bounded, memory-only preview history across reads of the same local account. */
export class WindowsChatPreviews {
  private readonly snapshots = new Map<string, Snapshot>()
  private readonly pending = new Map<string, Promise<readonly WindowsNotificationMessage[]>>()
  private readonly lifetime = new AbortController()

  private readonly releases = new Set<() => void>()

  constructor(
    private readonly collect: Read = capture,
    readonly profiles?: Profiles,
    private readonly refreshMs = 1_500,
    private readonly unavailable?: (app: WindowsNotificationApp) => void,
    private readonly notifications?: string,
  ) {}

  /**
   * Watch file names in one account directory. A change only requests another read of the authorized source.
   * @param app - local desktop product.
   * @param account - account selected by the connection.
   * @param changed - ask the host for a fresh poll after a burst of writes.
   * @returns a disposer that also cancels pending registration and timers.
   */
  observe(app: WindowsNotificationApp, account: string, changed: () => void): () => void {
    const controller = new AbortController()
    const { signal } = controller
    let timer: ReturnType<typeof setTimeout> | undefined
    const stop = (): void => {
      controller.abort()
      clearTimeout(timer)
      this.releases.delete(stop)
    }
    const unavailable = (): void => {
      if (!signal.aborted) this.unavailable?.(app)
    }
    this.lifetime.signal.throwIfAborted()
    this.releases.add(stop)
    const subscribe = (directory: string, relevant: RegExp): void => {
      if (signal.aborted) return
      try {
        const watcher = watch(directory, { signal, persistent: false }, (_event, name) => {
          if (signal.aborted || timer || (name !== null && !relevant.test(name))) return
          timer = setTimeout(() => {
            timer = undefined
            if (!signal.aborted) changed()
          }, this.refreshMs)
          timer.unref()
        })
        watcher.once('error', unavailable)
      } catch (error: unknown) {
        void error
        unavailable()
      }
    }
    if (this.notifications) subscribe(dirname(this.notifications), /^wpndatabase\.db(?:-wal)?$/iu)
    const relevant = app === 'qq' ? /^nt_msg\.db(?:-wal)?$/iu : /^(?:biz_)?message_\d+\.db(?:-wal)?$/iu
    void this.profiles?.(app).then((paths) => {
      const directory = paths.get(account)
      if (directory) subscribe(directory, relevant)
      else unavailable()
    }).catch(unavailable)
    return stop
  }

  /**
   * Coalesce list, message, and health reads. A watch checks notifications even when a recent snapshot exists.
   * @param app - QQ or WeChat.
   * @param account - unambiguous local account selected by the host.
   * @param refresh - start a fresh scan unless one is already in progress.
   * @param connection - the connection that owns this in-memory history.
   * @returns recent previews in descending order, newest observation first for equal times.
   */
  async read(app: WindowsNotificationApp, account: string, refresh = false, connection = ''): Promise<readonly WindowsNotificationMessage[]> {
    const { signal } = this.lifetime
    signal.throwIfAborted()
    const key = `${connection}/${app}:${account}`
    const pending = this.pending.get(key)
    if (pending) return pending
    const previous = this.snapshots.get(key)
    if (!refresh && previous && Date.now() - previous.at < this.refreshMs) return previous.rows
    const request = this.collect(app, signal).then((fresh) => {
      signal.throwIfAborted()
      const seen = new Set<string>()
      const history = [...fresh, ...previous?.rows ?? []]
      const rows = history.filter((row) => {
        if (seen.has(row.id)) return false
        seen.add(row.id)
        return true
      }).sort((a, b) => b.occurredAt.localeCompare(a.occurredAt)).slice(0, 500)
      if (this.pending.get(key) === request) this.snapshots.set(key, { at: Date.now(), rows })
      return rows
    }).finally(() => {
      if (this.pending.get(key) === request) this.pending.delete(key)
    })
    this.pending.set(key, request)
    return request
  }

  /**
   * Discard this connection's previews, including the result of a pending capture.
   * @param connection - disconnected account's connection ID.
   */
  forget(connection: string): void {
    for (const cache of [this.pending, this.snapshots]) {
      for (const key of cache.keys()) if (key.startsWith(`${connection}/`)) cache.delete(key)
    }
  }

  /** End notification subscriptions and discard all message text on plugin unload. */
  dispose(): void {
    this.lifetime.abort()
    for (const stop of this.releases) stop()
    this.pending.clear()
    this.snapshots.clear()
  }
}
