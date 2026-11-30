/**
 * Communication kinds of the workspace domain: groups, messages, work sessions, Inbox items, allowances, and
 * checkpoints, backed by space-chat, human-inbox, and autonomy, plus a thin read-only `person` kind.
 * @module @moonweaveai/dsh-experimental-workspace-comms
 */

import type { Context } from '@moonweaveai/cordis'
import z from '@moonweaveai/schemastery'
import { systemClock } from '@moonweaveai/dsh-util-time'
import type {} from '@moonweaveai/dsh-agent'
import type {} from '@moonweaveai/dsh-experimental-autonomy'
import type {} from '@moonweaveai/dsh-experimental-human-inbox'
import type {} from '@moonweaveai/dsh-experimental-resident'
import type {} from '@moonweaveai/dsh-experimental-space-chat'
import type {} from '@moonweaveai/dsh-experimental-workspace-domain'
import type {} from '@moonweaveai/dsh-space'
import type {} from '@moonweaveai/dsh-storage-domain'
import type {} from '@moonweaveai/dsh-user-questions'
import { grantSettled, registerAllowances } from './allowances.ts'
import type { CommsContext } from './core.ts'
import { registerGroups } from './groups.ts'
import { registerInbox } from './inbox.ts'
import { registerMessages } from './messages.ts'
import { registerScheduleReminderPolicy } from './reminder-policy.ts'
import { RevisionBook } from './revisions.ts'
import { workspaceCommsSpec } from './schema.ts'
import { registerSessions } from './sessions.ts'
import { watchChanges } from './sync.ts'

export * from './types.ts'
export { workspaceCommsSpec } from './schema.ts'
export { GROUP_KIND } from './groups.ts'
export { MESSAGE_KIND } from './messages.ts'
export { SESSION_KIND, CHECKPOINT_KIND } from './sessions.ts'
export { INBOX_KIND } from './inbox.ts'
export { ALLOWANCE_KIND, CAPABILITIES } from './allowances.ts'

/** Cordis plugin name. */
export const name = 'workspace-comms'

/** Cordis injected services. */
export const inject = ['workspaceDomain', 'spaceChat', 'humanInbox', 'autonomyAllowances', 'residents', 'spaceRegistry', 'storageDomain']

/** Configuration of the communication kinds. */
export interface Config {
  /** Most recent messages of a conversation that `query` lists. */
  readonly historyWindow: number
  /** Most Inbox items `query` lists for a member. */
  readonly inboxWindow: number
}

/** Config input as written in cordis.yml. */
export type ConfigInput = Partial<Config>

/** Loader config validator. */
export const Config: z<ConfigInput, Config> = z.object({
  historyWindow: z.number().step(1).min(1).default(200),
  inboxWindow: z.number().step(1).min(1).default(500),
})

/**
 * Register the communication kinds and actions on the workspace domain and announce changes of the owner services.
 * @param ctx - Host context.
 * @param config - validated settings.
 * @returns after the storage domain opened and every registration is an effect of the plugin.
 */
export async function apply(ctx: Context, config: Config): Promise<void> {
  const domain = await ctx.storageDomain.open(workspaceCommsSpec)
  const c: CommsContext = {
    chat: ctx.spaceChat,
    inbox: ctx.humanInbox,
    allowances: ctx.autonomyAllowances,
    residents: ctx.residents,
    registry: ctx.spaceRegistry,
    domain,
    revs: new RevisionBook(domain, (error) => { ctx.logger.warn(`workspace-comms: revision write failed: ${String(error)}`) }),
    workspace: ctx.workspaceDomain,
    deliverAnswer: (call, answer) => {
      const agent = ctx.agents.get(call.sessionId)
      return agent !== undefined && ctx.get('userQuestions')?.answer(agent, call.callId, answer) === true
    },
    now: () => systemClock.now().getTime(),
    limits: config,
  }
  ctx.effect(function* () {
    yield () => domain.close()
    yield registerGroups(c, c.workspace)
    yield registerMessages(c, c.workspace)
    yield registerSessions(c, c.workspace)
    yield registerInbox(c, c.workspace)
    yield registerAllowances(c, c.workspace)
    yield watchChanges(ctx, c)
    yield c.workspace.onSettled(async (settled) => { await grantSettled(c, settled) })
  }, 'workspace-comms')
  registerScheduleReminderPolicy(ctx)
}
