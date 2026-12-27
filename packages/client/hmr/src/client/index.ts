/** Page half of client plugin change delivery: forwarded Host events drive the page's module controller. */
import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/orsus-api-gateway/client'
import type { ConnectionHandle, ConnectionHttp } from '@moonweaveai/orsus-client-connection/client'
import type {} from '@moonweaveai/orsus-client-modules/client'
import type {} from '../types.ts'
import { GRAPH_ROUTE } from '../events.ts'

/** Cordis plugin name. */
export const name = 'client-hmr'

/** Required services: the module system, the connection carrier and forwarded Host events. */
export const inject = ['modules', 'connection', 'remote']

/**
 * Reconcile the page with the Host's graph after every connection and graph change, and reload rebuilt bundles.
 * The page holds no request of its own open: news arrives on the connection's event stream.
 * @param ctx - Plugin context with the client module system.
 */
export function apply(ctx: Context): void {
  const entries = ctx.modules.entries
  // The assertion holds in programs that also see the Host's `ctx.connection` declaration.
  const connection = ctx.get('connection') as ConnectionHandle
  const lifetime = new AbortController()
  let reading = false
  let stale = false
  const report = (error: unknown): void => {
    if (!lifetime.signal.aborted) ctx.logger.error(error)
  }

  const read = async (http: ConnectionHttp): Promise<void> => {
    const response = await http.fetch(GRAPH_ROUTE, { method: 'GET', signal: lifetime.signal })
    if (!response.ok) {
      throw new Error(`client-hmr: ${GRAPH_ROUTE} answered ${String(response.status)}; plugin changes reach this page at the next change or reconnect`)
    }
    const graph: unknown = await response.json()
    // A change announced during the read makes this answer old; the next read replaces it.
    if (!stale && !lifetime.signal.aborted) void entries.sync(graph).catch(report)
  }

  // One read at a time; changes arriving during it cost one more read.
  const refresh = (): void => {
    const http = connection.http
    if (http === undefined || lifetime.signal.aborted) return
    if (reading) {
      stale = true
      return
    }
    reading = true
    stale = false
    void read(http).catch(report).finally(() => {
      reading = false
      if (stale) refresh()
    })
  }

  ctx.effect(() => () => { lifetime.abort() }, 'client-hmr: graph reads')
  if (connection.interactions !== 'answer') {
    // No event stream exists on this page; it follows the graph from this one read.
    refresh()
    return
  }
  ctx.on('connection/reset', refresh)
  ctx.remote.$on('client-hmr/graph-changed', refresh)
  ctx.remote.$on('client-hmr/rebuilt', (id, rev) => { void entries.reload(id, rev).catch(report) })
  if (connection.generation.getSnapshot() !== undefined) refresh()
}
