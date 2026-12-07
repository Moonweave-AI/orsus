/**
 * Audit ledger writer for the operations that an Agent runs through the `canti_*` tools: one Space activity row per
 * executed operation, with its authority kind, outcome, permitting member, issuing tool call, and stored undo.
 * @module dsh-api-space-controller/operation-audit
 */

import type { Context } from '@moonweaveai/cordis'
import { pageMutationRevision, SpaceStateError } from '@moonweaveai/cantilune-space'
import type SpaceRegistry from '@moonweaveai/cantilune-space'
import type { ActivityEntry } from '@moonweaveai/cantilune-space/types'
import type { CantiluneOperationAudit, OperationAuditEntry } from '@moonweaveai/cantilune-cantilune-tools'
import type { JsonValue } from '@moonweaveai/cantilune-util-values'

/** The member an Agent's operations are recorded under and the member that permitted them. */
export interface OperationAuditScope {
  /** Principal recorded as the actor: the local owner, or the AI member of a delegated task attempt. */
  readonly actorId: string
  /** Member whose permissions govern the operation; recorded as `allowedBy` for sensitive operations. */
  readonly authorizedBy: string
}

/** Stored page that the operation names. */
type PageOfSpace = NonNullable<ReturnType<SpaceRegistry['getPage']>>

const PAGE_ARGUMENTS = ['targetId', 'nodeId', 'taskId', 'projectId', 'pageId'] as const

function field(value: JsonValue | undefined, key: string): JsonValue | undefined {
  return value !== undefined && value !== null && typeof value === 'object' && !Array.isArray(value) ? value[key] : undefined
}

/** Read the first string field among `keys` of an arguments record or result. */
function firstString(value: JsonValue | undefined, keys: readonly string[]): string | undefined {
  for (const key of keys) {
    const found = field(value, key)
    if (typeof found === 'string') return found
  }
  return undefined
}

/**
 * Resolve the Space and target page of an operation from its arguments, then its result.
 * @returns the Space, or undefined when neither names one; the page is null when no argument or result names a page of that Space.
 */
function target(registry: SpaceRegistry, entry: OperationAuditEntry): { spaceId: string; page: PageOfSpace | null } | undefined {
  const pageId = firstString(entry.args, PAGE_ARGUMENTS) ?? firstString(entry.value, ['nodeId', 'pageId', 'taskId', 'projectId'])
  const page = pageId === undefined ? undefined : registry.getPage(pageId)
  const spaceId = firstString(entry.args, ['spaceId']) ?? firstString(entry.value, ['spaceId']) ?? page?.spaceId
  if (spaceId === undefined) return undefined
  return { spaceId, page: page?.spaceId === spaceId ? page : null }
}

/** The stored undo of an operation whose inverse is a page trash or restore. */
function inverseOf(entry: OperationAuditEntry, page: PageOfSpace | null): ActivityEntry['inverse'] {
  if (entry.outcome !== 'applied' || page === null) return undefined
  const inverse = (operation: 'page.trash' | 'page.untrash') =>
    ({ operation, input: { pageId: page.id, expectedStateRevision: pageMutationRevision(page) } })
  switch (entry.operation) {
    case 'canti_content_edit.create': return inverse('page.trash')
    case 'canti_content_organize.trash': return inverse('page.untrash')
    case 'canti_content_organize.restore': return inverse('page.trash')
    default: return undefined
  }
}

/**
 * Build the audit sink of one Agent installation.
 * @param ctx - Host context for failure logging.
 * @param registry - Space ledger that owns the activity rows.
 * @param scope - current actor and permitting member; read for every operation because delegation can change.
 * @returns the sink {@link CantiluneToolRegistry.install} records operations through.
 */
export function createOperationAudit(ctx: Context, registry: SpaceRegistry, scope: () => OperationAuditScope): CantiluneOperationAudit {
  return {
    async record(entry) {
      const resolved = target(registry, entry)
      if (resolved === undefined) throw new SpaceStateError('page/not-found', `no Space could be resolved for ${entry.operation}`)
      const { actorId, authorizedBy } = scope()
      const refused = entry.outcome === 'refused' || (entry.error instanceof SpaceStateError
        && (entry.error.code === 'page/forbidden' || entry.error.code === 'forbidden' || entry.error.code === 'space/not-member'))
      const inverse = inverseOf(entry, resolved.page)
      await registry.recordActivity({
        spaceId: resolved.spaceId, actorId, action: entry.operation, pageId: resolved.page?.id ?? null,
        detail: entry.outcome === 'applied' ? entry.tool : `${entry.tool}: ${entry.error instanceof Error ? entry.error.message : 'failed'}`,
        kind: entry.kind, result: entry.outcome === 'applied' ? 'applied' : refused ? 'denied' : 'refused', source: 'agent',
        origin: entry.origin, ...entry.kind === 'sensitive' && entry.outcome === 'applied' ? { allowedBy: authorizedBy } : {},
        ...inverse === undefined ? {} : { inverse },
      })
    },
    failed(error, entry) {
      ctx.logger.error(`The audit row of ${entry.operation} could not be written; the operation itself ran.`, error)
    },
  }
}
