/**
 * Entity kind `connection` of the workspace domain: a read-only view of connected accounts without any secret, so
 * pages update when a connection changes. Changes go through the `integrations` namespace.
 * @module @moonweaveai/orsus-experimental-integrations/kind
 */

import type { Context } from '@moonweaveai/cordis'
import {
  EntityId, type EntityPage, type WorkspaceActor, type WorkspaceEntity,
} from '@moonweaveai/orsus-experimental-workspace-domain'
import type { IntegrationsServiceImpl } from './service.ts'
import type { ConnectionView } from './types.ts'

/** Entity kind of a connected account. */
export const CONNECTION_KIND = 'connection'

/**
 * Register the kind and announce changes.
 * @param ctx - owner with `ctx.workspaceDomain`.
 * @param service - connected apps.
 */
export function registerConnectionKind(ctx: Context, service: IntegrationsServiceImpl): void {
  const revisions = new Map<string, number>()
  const entity = ({ scope, agents, ...view }: ConnectionView): WorkspaceEntity => ({
    ...view,
    rules: { ...view.rules },
    ...scope === undefined ? {} : { scope: [...scope] },
    ...agents === undefined ? {} : { agents: [...agents] },
    id: EntityId(view.id),
    rev: revisions.get(view.id) ?? view.createdAt,
  })
  const initiatorSessionId = (): string | undefined => {
    try {
      const agent = ctx.get('agents')?.currentInitiator()
      return agent === undefined ? undefined : String(agent.session.id)
    } catch (_disposed: unknown) {
      // A disposed initiator registry means no live Agent tool call owns this read.
      return undefined
    }
  }
  const read = (actor: WorkspaceActor): WorkspaceEntity[] => service.connections(actor, initiatorSessionId()).map(entity)

  ctx.effect(() => ctx.workspaceDomain.registerKind(CONNECTION_KIND, {
    descriptor: {
      summary: 'A connected account of an outside app. Read only; members manage it on the page Plugins.',
      searchableFields: ['label', 'app', 'account'],
      summarize: row => ({
        title: typeof row['label'] === 'string' ? row['label'] : 'Connected account',
        ...typeof row['app'] === 'string' ? { subtitle: row['app'] } : {},
        href: `orsus://${CONNECTION_KIND}/${encodeURIComponent(row.id)}`,
      }),
    },
    list(filter, actor): EntityPage {
      const rows = read(actor).toSorted((a, b) => a.id.localeCompare(b.id))
      const after = filter.cursor
      const rest = after === undefined ? rows : rows.filter(row => row.id.localeCompare(after) > 0)
      const items = rest.slice(0, filter.limit ?? rest.length)
      const last = items.at(-1)
      return { items, nextCursor: last !== undefined && items.length < rest.length ? last.id : null }
    },
    get: (id, actor) => read(actor).find(row => row.id === id),
  }), 'integrations: connection kind')

  ctx.effect(() => service.onConnectionChange(({ id, spaceId, op }) => {
    const rev = Math.max((revisions.get(id) ?? 0) + 1, Date.now())
    revisions.set(id, rev)
    ctx.workspaceDomain.announce(spaceId, [{ kind: CONNECTION_KIND, id: EntityId(id), rev, op, access: true }])
  }), 'integrations: connection changes')
}
