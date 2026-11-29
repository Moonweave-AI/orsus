/**
 * Human inbox: durable items for humans, decisions, an append-only audit log, and the approval answerer for
 * resident Agents. Provided as `ctx.humanInbox`.
 * @module @moonweaveai/dsh-experimental-human-inbox
 */

import type { Context } from '@moonweaveai/cordis'
import z from '@moonweaveai/schemastery'
import { systemClock, type Clock } from '@moonweaveai/dsh-util-time'
import type {} from '@moonweaveai/dsh-sandbox-policy'
import type {} from '@moonweaveai/dsh-storage-domain'
import { deliverDecisionNote } from './decision-note.ts'
import { registerApprovalAnswerer } from './approval-answerer.ts'
import { registerDecisionRouting } from './decision-routing.ts'
import { sandboxRisk } from './risk.ts'
import { registerSessionMirrors } from './session-mirror.ts'
import { inboxItemDomainSpec } from './schema.ts'
import { HumanInboxProvider } from './service.ts'
import type { HumanInboxService } from './types.ts'

export * from './types.ts'
export * from './errors.ts'
export * from './schema.ts'
export * from './service.ts'
export * from './approval-answerer.ts'
export * from './decision-routing.ts'
export * from './risk.ts'
export * from './session-mirror.ts'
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

/** Configuration of the human inbox plugin. */
export interface Config {
  /** Phrases (case-insensitive) that make an `approval` item be rejected at post. */
  urgencyPhrases: string[]
  /** Minutes after which an unanswered approval from the answerer expires and is rejected. */
  approvalTtlMinutes: number
  /** Seconds between expiry sweeps of open items. */
  expirySweepSeconds: number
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

  ctx.inject(['spaceRegistry'], (spaceCtx) => {
    registerDecisionRouting(spaceCtx, provider, ctx.residents, config.fallbackApprovers)
  })

  ctx.provide('humanInbox', provider)
}
