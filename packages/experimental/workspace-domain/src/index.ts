/**
 * Workspace domain: the registries, authority, activity, undo, and change stream that product areas build entity
 * kinds and actions on. Provided as `ctx.workspaceDomain`; the Remote namespace is `workspace`.
 * @module @moonweaveai/orsus-experimental-workspace-domain
 */

import type { Context } from '@moonweaveai/cordis'
import z from '@moonweaveai/schemastery'
import { systemClock, type Clock } from '@moonweaveai/orsus-util-time'
import type {} from '@moonweaveai/orsus-storage-domain'
import { InboxItemId, wakeAfterApproval } from '@moonweaveai/orsus-experimental-human-inbox'
import type {} from '@moonweaveai/orsus-experimental-resident'
import type {} from '@moonweaveai/orsus-experimental-autonomy'
import type { SessionId } from '@moonweaveai/orsus-session'
import type {} from '@moonweaveai/orsus-space'
import { EntityBacklinkGraph, workspaceEntityGraphSpec } from './backlinks.ts'
import { WORKSPACE_BATCH_INVERSE_OPERATION } from './batch.ts'
import { WorkspaceController } from './controller.ts'
import type { WorkspaceDomainService } from './definition.ts'
import { ExecutionEnvelopeService } from './execution-envelope.ts'
import { registerForbidden } from './forbidden.ts'
import { registerLabels } from './labels.ts'
import { ActionReceiptStore, workspaceReceiptsSpec } from './receipts.ts'
import { workspaceDomainSpec } from './schema.ts'
import { WorkspaceDomain, WORKSPACE_INVERSE_OPERATION } from './service.ts'
import { registerWorkspaceTools } from './tools.ts'
import type { WorkspaceChange } from './types.ts'

export * from './types.ts'
export * from './collab-types.ts'
export * from './definition.ts'
export * from './errors.ts'
export * from './execution-envelope.ts'
export * from './schema.ts'
export * from './schema-kit.ts'
export * from './mutex.ts'
export * from './receipts.ts'
export * from './backlinks.ts'
export * from './ref-resolution.ts'
export * from './cursor-page.ts'
export * from './batch.ts'
export * from './controller.ts'
export { WorkspaceDomain, FULL_AUTONOMY_LEVEL, WORKSPACE_ACTION_SECTION, WORKSPACE_INVERSE_OPERATION } from './service.ts'
export type { WorkspaceDomainLimits, WorkspaceDomainPorts } from './service.ts'
export { LABEL_KIND, registerLabels } from './labels.ts'
export { NEVER_REASON, registerForbidden } from './forbidden.ts'
export { createWorkspaceTools, registerWorkspaceTools, resolveWorkspaceActor, WORKSPACE_DOMAIN_PLUGIN } from './tools.ts'

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Entity kind and action registries, authority, activity, undo, and the change stream of the workspace. */
    workspaceDomain: WorkspaceDomainService
  }

  interface Events {
    /**
     * One applied action or undo changed entities. The batch carries entity ids and revisions only; a reader fetches
     * the entity as its viewer may see it. It is a sibling of `space/changed`, which only invalidates a Space and has no
     * per-entity payload.
     * @param change - the batch.
     * @mode emit
     */
    'workspace/changed'(change: WorkspaceChange): void
  }
}

/** Cordis plugin name. */
export const name = 'workspace-domain'

/** Cordis injected services. */
export const inject = ['storageDomain', 'spaceRegistry', 'residents', 'humanInbox']

/** Configuration of the workspace domain. */
export interface Config {
  /** Minutes an unanswered approval stays open before the inbox expires it. */
  readonly approvalTtlMinutes: number
  /** Most activity rows one `activity` call returns. */
  readonly activityPageSize: number
  /** Most ledger rows one `activity` call reads while it looks for matching rows. */
  readonly activityScanLimit: number
}

/** Config input as written in cordis.yml. */
export type ConfigInput = Partial<Config>

/** Loader config validator. */
export const Config: z<ConfigInput, Config> = z.object({
  approvalTtlMinutes: z.number().step(1).min(1).default(1440),
  activityPageSize: z.number().step(1).min(1).max(500).default(50),
  activityScanLimit: z.number().step(1).min(1).default(2000),
})

/** Same-process dependencies of the plugin. */
export interface WorkspaceDomainPluginOptions {
  /** Clock source for approval timestamps. */
  readonly clock: Clock
}

/**
 * Open the storage domain, provide `ctx.workspaceDomain`, register the Space undo operation, watch the inbox for
 * approvals, and mount the Remote.
 * @param ctx - Host context.
 * @param config - validated settings.
 * @returns after the domain opened and the service is provided.
 */
export async function apply(ctx: Context, config: Config): Promise<void> {
  const domain = await ctx.storageDomain.open(workspaceDomainSpec)
  const receiptsDomain = await ctx.storageDomain.open(workspaceReceiptsSpec)
  const graphDomain = await ctx.storageDomain.open(workspaceEntityGraphSpec)
  const receipts = new ActionReceiptStore(receiptsDomain)
  const backlinks = new EntityBacklinkGraph(graphDomain)
  const service = new WorkspaceDomain({
    space: ctx.spaceRegistry,
    inbox: ctx.humanInbox,
    domain,
    receipts,
    backlinks,
    resident: id => ctx.residents.get(id),
    capped: id => ctx.get('autonomyCaps')?.capOf(id) !== undefined,
    isSessionFull: (sessionId) => {
      const sessions = (ctx as { get?: (key: string) => { readonly get?: (id: string) => unknown } | undefined }).get?.('sessions')
      const session = sessions?.get?.(sessionId)
      if (session === undefined) return false
      const sandboxPolicy = (ctx as {
        get?: (key: string) => { readonly resolve?: (input: { readonly session: unknown }) => { readonly mode?: string } } | undefined
      }).get?.('sandboxPolicy')
      return sandboxPolicy?.resolve?.({ session }).mode === 'danger-full-access'
    },
    turnPrompter: (sessionId, spaceId) => {
      const session = ctx.get('sessions')?.get(sessionId as SessionId)
      if (session === undefined || ctx.get('autonomy')?.promptedByOwner(session) !== true) return undefined
      const account = ctx.spaceRegistry.getAccountScope()
      if (account.mode === 'account') return account.principalId
      if (account.mode === 'signed-out') return undefined
      const [owner, ...others] = ctx.spaceRegistry.listMembers(spaceId)
        .filter(member => member.status === 'active' && member.role === 'owner')
      return others.length === 0 ? owner?.principalId : undefined
    },
    publish: (change) => { ctx.emit('workspace/changed', change) },
    subscribe: listener => ctx.on('workspace/changed', listener),
    now: () => systemClock.now().getTime(),
    logger: ctx.logger,
    limits: config,
    wakeApproved: async ({ itemId, action, sessionId }) => {
      const item = ctx.humanInbox.get(InboxItemId(itemId))
      if (item === undefined) return
      await wakeAfterApproval(ctx, item, {
        ...(sessionId === undefined ? {} : { sessionId: sessionId as SessionId }),
        detail: `Workspace action '${action}' has been applied.`,
      })
    },
  })
  const envelope = new ExecutionEnvelopeService(ctx)
  ctx.plugin(WorkspaceController)
  registerWorkspaceTools(ctx, service)
  ctx.effect(function* () {
    yield () => Promise.all([domain.close(), receiptsDomain.close(), graphDomain.close()]).then(() => undefined)
    yield () => service.flush()
    yield envelope.start()
    yield ctx.provide('executionEnvelope', envelope)
    yield ctx.spaceRegistry.registerUndoOperation(WORKSPACE_INVERSE_OPERATION, service.undoHandler())
    yield ctx.spaceRegistry.registerUndoOperation(WORKSPACE_BATCH_INVERSE_OPERATION, service.batchUndoHandler())
    yield ctx.spaceRegistry.registerActivityQuoteRule(service.quoteRule())
    yield ctx.humanInbox.registerApproverPolicy((item, principal) => service.mayDecide(item, principal))
    yield ctx.humanInbox.onChange((change) => { service.observeInbox(change) })
    yield registerLabels(service, domain)
    yield registerForbidden(service)
    yield ctx.provide('workspaceDomain', service)
  }, 'workspace-domain')
}
