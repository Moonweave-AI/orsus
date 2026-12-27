/**
 * Host half of client plugin change delivery. Graph changes and rebuilt bundles
 * become the `client-hmr/graph-changed` and `client-hmr/rebuilt` events, which
 * the page's forwarded-event stream delivers; `GET /api/plugins/graph` answers
 * the current graph. Bundle files are checked when the graph gains a row and
 * when plugin management reports a change. With `watch`, filesystem events on
 * the bundle files also report rebuilds.
 */
import { statSync, watch as watchFile, type FSWatcher } from 'node:fs'
import type { Context } from '@moonweaveai/cordis'
import z from '@moonweaveai/schemastery'
// Type imports carry the clientModules, connection and plugin-manager merges.
import type { ClientArtifactBaseline } from '@moonweaveai/orsus-client-modules'
import type {} from '@moonweaveai/orsus-client-connection'
import type {} from '@moonweaveai/orsus-plugin-manager/types'
import type {} from './types.ts'
import { GRAPH_ENDPOINT } from './events.ts'

export { GRAPH_ENDPOINT } from './events.ts'

/** Cordis plugin name. */
export const name = 'client-hmr'

/** Required services: the client graph and the authenticated route registry. */
export const inject = ['clientModules', 'connection']

/** Quiet time after a filesystem event before bundles are checked, so one build is read once. */
const SETTLE_MS = 50
/** Delay before a missing bundle or a failed watcher is looked at again. */
const RETRY_MS = 500

/** Plugin config, validated by the same-named schemastery schema. */
export interface Config {
  /** Watch bundle files and reload open pages when a build rewrites a bundle. For development. */
  watch?: boolean
  /**
   * With `watch`, also check every bundle on this interval in milliseconds, for filesystems that
   * deliver no change events (some network mounts). Unset means events only.
   */
  pollIntervalMs?: number
}

export const Config: z<Config> = z.object({
  watch: z.boolean().default(false),
  pollIntervalMs: z.number().step(1).min(1),
})

type WatchedBundleStat = Omit<ClientArtifactBaseline, 'path'>

type WatchedBundle = {
  -readonly [K in keyof ClientArtifactBaseline]: ClientArtifactBaseline[K]
} & { dirty: boolean }

/** Snapshot the executable bundle metadata that drives reloads. */
function bundleStat(path: string): WatchedBundleStat {
  const bundle = statSync(path)
  return { mtimeMs: bundle.mtimeMs, ctimeMs: bundle.ctimeMs, size: bundle.size }
}

/** Whether the executable bundle metadata is unchanged since its last publication. */
function sameBundleStat(left: WatchedBundleStat, right: WatchedBundleStat): boolean {
  return left.mtimeMs === right.mtimeMs
    && left.ctimeMs === right.ctimeMs
    && left.size === right.size
}

/**
 * Publish graph changes and rebuilt bundles, and serve the current graph.
 * @param ctx - host plugin context carrying clientModules and connection.
 * @param config - validated {@link Config}.
 */
export function apply(ctx: Context, config: Config): void {
  const watched = new Map<string, WatchedBundle>()

  const publish = (id: string, watch: WatchedBundle, current: WatchedBundleStat): void => {
    try {
      ctx.clientModules.rebuilt(id)
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code === 'ENOENT') {
        watch.dirty = true
        return
      }
      ctx.logger.warn(error)
    }
    watch.mtimeMs = current.mtimeMs
    watch.ctimeMs = current.ctimeMs
    watch.size = current.size
    watch.dirty = false
  }

  const checkRow = (id: string, watch: WatchedBundle): void => {
    let current: WatchedBundleStat
    try {
      current = bundleStat(watch.path)
    } catch (error) {
      watch.dirty = true
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') ctx.logger.warn(error)
      return
    }
    // Stat-before-publication preserves a detectable older baseline for writes
    // that land during the read. The preset stamps the entry after sibling
    // chunks, so a completed build supplies the final change.
    if (watch.dirty || !sameBundleStat(current, watch)) publish(id, watch, current)
  }

  const checkRows = (): void => {
    for (const [id, watch] of watched) checkRow(id, watch)
  }

  // Diff the rows against the current graph: forget removed rows (or rows whose
  // bundle path moved), and check each new row once. The module host captured
  // its baseline before reading the bytes, so only a mismatch publishes.
  const syncRows = (): void => {
    const rows = new Map<string, ClientArtifactBaseline>()
    for (const row of ctx.clientModules.graph().entries) {
      const baseline = ctx.clientModules.artifactBaseline(row.id)
      if (baseline !== undefined) rows.set(row.id, baseline)
    }
    for (const [id, watch] of watched) {
      if (rows.get(id)?.path === watch.path) continue
      watched.delete(id)
    }
    for (const [id, baseline] of rows) {
      if (watched.has(id)) continue
      const watch: WatchedBundle = { ...baseline, dirty: false }
      watched.set(id, watch)
      checkRow(id, watch)
    }
  }

  ctx.effect(() => {
    // One watcher per bundle file, bound to the inode it opened.
    const watchers = new Map<string, { watcher: FSWatcher; ino: number }>()
    let pending: NodeJS.Timeout | undefined
    let disposed = false

    const schedule = (delayMs: number): void => {
      if (disposed || pending !== undefined) return
      pending = setTimeout(() => {
        pending = undefined
        checkRows()
        syncWatchers()
      }, delayMs)
    }

    const close = (path: string): void => {
      watchers.get(path)?.watcher.close()
      watchers.delete(path)
    }

    const open = (path: string, ino: number): void => {
      const failed = (error: unknown): void => {
        ctx.logger.warn(`client-hmr: cannot watch ${path}; rebuilding it reloads no page. `
          + `Set pollIntervalMs on client-hmr if this filesystem delivers no change events. ${String(error)}`)
      }
      try {
        const watcher = watchFile(path, () => { schedule(SETTLE_MS) })
        watcher.on('error', (error) => {
          failed(error)
          close(path)
          schedule(RETRY_MS)
        })
        watchers.set(path, { watcher, ino })
        // A write between the last check and this watcher produced no event.
        schedule(SETTLE_MS)
      } catch (error) {
        failed(error)
      }
    }

    function syncWatchers(): void {
      if (config.watch !== true) return
      const wanted = new Set<string>()
      for (const { path } of watched.values()) {
        wanted.add(path)
        let ino: number
        try {
          ino = statSync(path).ino
        } catch (error) {
          // A build removes a bundle for a moment; look again until it is back.
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') ctx.logger.warn(error)
          close(path)
          schedule(RETRY_MS)
          continue
        }
        // A replaced file has another inode, and its old watcher hears nothing.
        if (watchers.get(path)?.ino === ino) continue
        close(path)
        open(path, ino)
      }
      for (const path of [...watchers.keys()]) {
        if (!wanted.has(path)) close(path)
      }
    }

    const graphChanged = (): void => {
      syncRows()
      syncWatchers()
      ctx.emit('client-hmr/graph-changed')
    }
    // The initial sync covers rows already in the graph; the subscription
    // covers rows arriving later, this plugin's own row included.
    syncRows()
    syncWatchers()
    const unsubscribeRebuilt = ctx.clientModules.onRebuilt((id, rev) => { ctx.emit('client-hmr/rebuilt', id, rev) })
    const unsubscribeGraph = ctx.clientModules.onGraphChanged(graphChanged)
    // An update can rewrite a bundle in place, which leaves the graph rows unchanged.
    const unsubscribeManager = ctx.on('plugin-manager/changed', checkRows)
    const poll = config.watch === true && config.pollIntervalMs !== undefined
      ? setInterval(() => {
        checkRows()
        syncWatchers()
      }, config.pollIntervalMs)
      : undefined
    poll?.unref()

    return () => {
      disposed = true
      unsubscribeRebuilt()
      unsubscribeGraph()
      unsubscribeManager()
      clearTimeout(pending)
      clearInterval(poll)
      for (const path of [...watchers.keys()]) close(path)
      watched.clear()
    }
  }, 'client-hmr: bundle changes')

  ctx.connection.fetch.register({
    path: GRAPH_ENDPOINT,
    methods: ['GET'],
    requestBody: 'buffered',
    fetch: () => Promise.resolve(Response.json(ctx.clientModules.graph(), { headers: { 'cache-control': 'no-store' } })),
  })
}
