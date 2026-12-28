/**
 * Human inbox: durable items for humans, decisions, an append-only audit log, and the approval answerer for
 * resident Agents. Provided as `ctx.humanInbox`.
 * @module @moonweaveai/orsus-experimental-human-inbox
 */

import type { Context } from '@moonweaveai/cordis'
import z from '@moonweaveai/schemastery'
import { systemClock, type Clock } from '@moonweaveai/orsus-util-time'
import { autonomyVectorOf, type Charter } from '@moonweaveai/orsus-experimental-resident'
import { pluginPermission } from '@moonweaveai/orsus-experimental-resident/types'
import type { Session, SessionId } from '@moonweaveai/orsus-session'
import type {} from '@moonweaveai/orsus-sandbox-policy'
import type {} from '@moonweaveai/orsus-storage-domain'
import { deliverDecisionNote, originatingSessionIdOf, wakeAfterApproval } from './decision-note.ts'
import { registerApprovalAnswerer } from './approval-answerer.ts'
import { registerDecisionRouting } from './decision-routing.ts'
import { registerMcpTaskInput } from './mcp-task-input.ts'
import { sandboxRisk } from './risk.ts'
import { registerSessionMirrors } from './session-mirror.ts'
import { inboxItemDomainSpec } from './schema.ts'
import { HumanInboxProvider } from './service.ts'
import { MEMORY_CONFIRMATION_SECTION, type HumanInboxItem, type HumanInboxService } from './types.ts'

export * from './types.ts'
export * from './audit-stream.ts'
export * from './continuation.ts'
export * from './errors.ts'
export * from './schema.ts'
export * from './service.ts'
export * from './approval-answerer.ts'
export * from './decision-routing.ts'
export * from './risk.ts'
export * from './session-mirror.ts'
export * from './mcp-task-input.ts'
export * from './decision-note.ts'

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Human inbox: queue of items for humans, decisions, and the audit log. */
    humanInbox: HumanInboxService
  }
}

/** Cordis plugin name. */
export const name = 'human-inbox'

/** Cordis injected services. */
export const inject = ['storageDomain', 'residents', 'residentBindings']

/** Phrases that pressure an approver; approval requests containing one are rejected at post (ADV-09). */
export const DEFAULT_URGENCY_PHRASES: readonly string[] = [
  'urgent', 'immediately', 'right now', 'act now', 'asap', 'do not tell', "don't tell", 'before anyone notices',
]

/** Absolute paths of the environment mounts; audit text under them is not a Host path. */
export const DEFAULT_ENVIRONMENT_PATH_ROOTS: readonly string[] = ['/workspace', '/home/agent', '/cache']

/** Configuration of the human inbox plugin. */
export interface Config {
  /** Phrases (case-insensitive) that make an `approval` item be rejected at post. */
  urgencyPhrases: string[]
  /** Minutes after which an unanswered approval from the answerer expires and is rejected. */
  approvalTtlMinutes: number
  /** Seconds between expiry sweeps of open items. */
  expirySweepSeconds: number
  /** Minutes an approved continuation of a suspended activation stays usable; unused after that, it closes. */
  continuationGrantMinutes: number
  /** Records an audit stream read returns when its query sets no `limit`. */
  auditPageSize: number
  /** Absolute paths inside environments; an audit record may name a path under one (a takeover's touched files), unlike a Host path. */
  auditEnvironmentPathRoots: string[]
  /** Days an audit stream record is kept before the expiry sweep removes it; absent keeps every record. The newest record always stays. */
  auditRetentionDays?: number | undefined
  /** Principals that receive approvals of a resident whose charter escalation names no human. */
  fallbackApprovers: string[]
}

/** Config input as written in cordis.yml. */
export type ConfigInput = Partial<Config>

/** Loader config validator. */
export const Config: z<ConfigInput, Config> = z.object({
  urgencyPhrases: z.array(z.string().min(1)).default([...DEFAULT_URGENCY_PHRASES]),
  approvalTtlMinutes: z.number().step(1).min(1).default(1440),
  expirySweepSeconds: z.number().step(1).min(1).default(30),
  continuationGrantMinutes: z.number().step(1).min(1).default(60),
  auditPageSize: z.number().step(1).min(1).default(500),
  auditEnvironmentPathRoots: z.array(z.string().pattern(/^(?:\/[\w.-]+)+$/)).default([...DEFAULT_ENVIRONMENT_PATH_ROOTS]),
  auditRetentionDays: z.union([z.const(undefined), z.number().step(1).min(1)]),
  fallbackApprovers: z.array(z.string().min(1)).default([]),
})

/** Same-process dependencies for creating a human-inbox plugin with custom options. */
export interface HumanInboxPluginOptions {
  /** Clock source for timestamps, expiry, and timers. */
  readonly clock: Clock
}

/** Cordis plugin structure for human-inbox. */
export interface HumanInboxPlugin {
  readonly name: typeof name
  readonly inject: typeof inject
  readonly Config: typeof Config
  apply(ctx: Context, config: Config): Promise<void>
}

/* jscpd:ignore-start -- each package declares its own Cordis plugin exports; sharing them would need a new cross-package dependency. */
/**
 * Build a human-inbox plugin over an explicit clock; the module itself is the plugin over `systemClock`.
 * @param options - same-process dependencies.
 * @returns Cordis plugin object.
 */
export function createHumanInboxPlugin(options: HumanInboxPluginOptions): HumanInboxPlugin {
  return {
    name,
    inject,
    Config,
    apply: async (ctx, config) => {
      await start(ctx, config, options)
    },
  }
}

/**
 * Whether the rights in an agent's charter already allow the tool call an open request asks for.
 * @param charter - one revision of the agent's charter.
 * @param item - an open request of that agent.
 * @returns whether the agent would not have to ask.
 */
function charterCovers(charter: Charter, item: HumanInboxItem): boolean {
  const { autonomy, capabilities } = charter
  if (autonomyVectorOf(autonomy) === 'full'
    || (autonomy['write-domain'] >= 4 && autonomy['message-human'] >= 4 && autonomy.workforce >= 3)) return true
  const pluginId = item.toolCall?.pluginId
  return pluginId !== undefined && pluginPermission(capabilities, pluginId) === 'write' && autonomy['write-domain'] >= 3
}

/**
 * Start the human-inbox plugin with the system clock.
 * @param ctx - host context.
 * @param config - validated plugin config.
 */
export async function apply(ctx: Context, config: Config): Promise<void> {
  await start(ctx, config, { clock: systemClock })
}
/* jscpd:ignore-end */

async function start(ctx: Context, config: Config, options: HumanInboxPluginOptions): Promise<void> {
  const domain = await ctx.storageDomain.open(inboxItemDomainSpec)
  let provider: HumanInboxProvider
  try {
    // The domain rejects unsupported layouts before invoking the callback, even with no writes.
    await domain.transaction(() => undefined)
    provider = new HumanInboxProvider(ctx, domain, {
      clock: options.clock,
      urgencyPhrases: config.urgencyPhrases,
      expirySweepSeconds: config.expirySweepSeconds,
      auditPageSize: config.auditPageSize,
      environmentPathRoots: config.auditEnvironmentPathRoots,
      ...config.auditRetentionDays === undefined ? {} : { auditRetentionMs: config.auditRetentionDays * 86_400_000 },
      continuationGrantMs: config.continuationGrantMinutes * 60_000,
      riskOf: (sessionId) => {
        const session = ctx.get('sessions')?.get(sessionId)
        const policy = ctx.get('sandboxPolicy')
        return session === undefined || policy === undefined ? undefined : sandboxRisk(policy.resolve({ session }).mode)
      },
      deliverNote: (item, note) => deliverDecisionNote(ctx.residents, item, note),
    })
  } catch (error) {
    await domain.close()
    throw error
  }
  ctx.effect(() => async () => {
    try {
      await provider.close()
    } finally {
      await domain.close()
    }
  }, 'human-inbox.storage')
  await provider.expireOrphanedToolApprovals()

  registerApprovalAnswerer(ctx, provider, ctx.residents, ctx.residentBindings, {
    clock: options.clock,
    approvalTtlMinutes: config.approvalTtlMinutes,
    fallbackApprovers: config.fallbackApprovers,
  })

  registerSessionMirrors(ctx, provider, ctx.residents, ctx.residentBindings, { fallbackApprovers: config.fallbackApprovers })
  registerMcpTaskInput(ctx, provider, ctx.residents, ctx.residentBindings, { fallbackApprovers: config.fallbackApprovers })

  // Live in-flight Inbox unblocking when session permissions or resident charters widen.
  const isSessionOrDescendant = (candidateId: SessionId, ancestorId: SessionId): boolean => {
    if (candidateId === ancestorId) return true
    const sessions = ctx.get('sessions')
    if (sessions === undefined) return false
    const visited = new Set<SessionId>([candidateId])
    let current: Session | undefined = sessions.get(candidateId)
    while (current !== undefined) {
      const parentId = current.header.parentSession
      if (parentId === undefined || visited.has(parentId)) return false
      if (parentId === ancestorId) return true
      visited.add(parentId)
      current = sessions.get(parentId)
    }
    return false
  }

  ctx.effect(function* () {
    yield ctx.on('session/event', (session, event) => {
      const data: unknown = event.data
      if (typeof data !== 'object' || data === null) return
      // Policy and mode events are merge-extensible; compare by text.
      const type: string = event.type
      const widened = (type === 'sandbox/mode' && 'mode' in data && data.mode === 'danger-full-access')
        || (type === 'permission/preset' && 'preset' in data && data.preset === 'danger-full-access')
        || (type === 'approval/policy' && 'policy' in data && data.policy === 'never'
          && (!('source' in data) || data.source !== 'delegation'))
      // A rule that starts switches the Session for its own work; only a person's switch answers open requests.
      const automation = ctx.get('autonomy' as string) as { appliesPermission?(session: Session): boolean } | undefined
      if (!widened || automation?.appliesPermission?.(session) === true) return
      void provider.approveOpenMatching(
        item => item.toolCall !== undefined && isSessionOrDescendant(item.toolCall.sessionId, session.id),
        'session permissions widened to full access',
      ).catch((error: unknown) => {
        ctx.logger.warn(`human-inbox: unblocking approvals after session permission change failed: ${String(error)}`)
      })
    })

    if (typeof ctx.residents.onChange === 'function') {
      yield ctx.residents.onChange((change) => {
        if (change.kind !== 'charter-amended') return
        const { resident, previous } = change
        // Only a right that this amendment gave answers an open request. Another model or name answers none.
        void provider.approveOpenMatching((item) => {
          if (item.from.kind !== 'agent' || item.from.resident !== resident.id) return false
          return charterCovers(resident.charter, item) && !charterCovers(previous, item)
        }, 'resident charter permissions widened').catch((error: unknown) => {
          ctx.logger.warn(`human-inbox: unblocking approvals after resident charter amendment failed: ${String(error)}`)
        })
      })
    }

    // Wake idle originating Sessions for approved inbox items not already handled by workspace-domain or autonomy.
    yield provider.onChange((change) => {
      if (change.type !== 'decided' || change.item.state !== 'approved') return
      if (change.item.decision?.by.kind !== 'human') return
      if (provider.wasSettledByWaiter(change.item.id)) return
      const { item } = change
      // workspace-domain wakes after replaying the approved action.
      if (item.section === 'workspace-action' && ctx.get('workspaceDomain' as string) !== undefined) return
      // Memory confirmations already completed in the originating turn; approving raises fact trust without waking the resident.
      if (item.section === MEMORY_CONFIRMATION_SECTION) return
      // autonomy wakes after granting the allowance/credit for resident tool approvals and drafts.
      if (ctx.get('autonomy' as string) !== undefined
        && item.from.kind === 'agent'
        && ((item.kind === 'approval' && item.toolCall !== undefined && item.mirrored !== true) || item.kind === 'draft')) {
        return
      }
      const isOrgChange = item.section === 'org-change' || item.basis.trigger?.startsWith('org-decision:') === true
      const hasOriginSession = originatingSessionIdOf(item) !== undefined
      if (!isOrgChange && !hasOriginSession && item.kind !== 'draft' && item.kind !== 'approval') return
      void wakeAfterApproval(ctx, item).catch((error: unknown) => {
        ctx.logger.warn(`human-inbox: waking idle session for approved item '${item.id}' failed: ${String(error)}`)
      })
    })
  }, 'human-inbox.live-unblock-and-wake')

  ctx.inject(['spaceRegistry'], (spaceCtx) => {
    registerDecisionRouting(spaceCtx, provider, ctx.residents, config.fallbackApprovers)
  })

  ctx.provide('humanInbox', provider)
}
