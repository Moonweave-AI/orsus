/**
 * Resident tool authorization and inbox drafts.
 * @module @moonweaveai/dsh-experimental-autonomy
 */

import type { Context } from '@moonweaveai/cordis'
import z from '@moonweaveai/schemastery'
import type {} from '@moonweaveai/dsh-experimental-human-inbox'
import type {} from '@moonweaveai/dsh-experimental-resident'
import type { PrincipalId, ResidentId } from '@moonweaveai/dsh-experimental-resident/types'
import type {} from '@moonweaveai/dsh-working-directory'
import { DEFAULT_MERGE_DEPLOY_PATTERNS } from './classifier.ts'
import { AutonomyConfigInvalid, AutonomyPolicySeatMissing } from './errors.ts'
import { registerAutonomyEnforcement } from './enforcement.ts'
import { createHumanInboxPort } from './inbox.ts'
import { AutonomyServiceImpl } from './service.ts'
import type { AutonomyService } from './types.ts'

export * from './classifier.ts'
export * from './enforcement.ts'
export * from './errors.ts'
export * from './inbox.ts'
export * from './service.ts'
export * from './types.ts'

/** Cordis plugin name. */
export const name = 'autonomy'

/** Services the gate needs before it starts. */
export const inject = ['tools', 'sessions', 'residentBindings', 'residentCharters', 'workingDirectory']

/** Deployment settings of the autonomy gate. */
export interface Config {
  /** Case-insensitive regular expressions; a shell command matching one is `merge-deploy`. */
  mergeDeployPatterns: string[]
  /** Principals that receive drafts and reports of a resident whose charter escalation names no human. */
  fallbackApprovers: string[]
  /** Longest JSON text of a call's arguments stored in a draft or report body; longer text is truncated. */
  maxArgumentChars: number
}

/** Settings as written in cordis.yml; absent fields take the defaults of {@link Config}. */
export type ConfigInput = Partial<Config>

/** Loader config. */
export const Config: z<ConfigInput, Config> = z.object({
  mergeDeployPatterns: z.array(z.string().min(1)).default([...DEFAULT_MERGE_DEPLOY_PATTERNS]),
  fallbackApprovers: z.array(z.string().min(1)).default([]),
  maxArgumentChars: z.number().step(1).min(16).default(2000),
})

/**
 * Provide `ctx.autonomy` and install resident tool policy.
 * @param ctx - host context.
 * @param config - validated settings.
 * @throws AutonomyConfigInvalid when a `mergeDeployPatterns` entry is not a valid regular expression.
 * @throws AutonomyPolicySeatMissing when the resident plugin did not mount `residentToolPolicy`.
 */
export function apply(ctx: Context, config: Config): void {
  for (const pattern of config.mergeDeployPatterns) {
    try {
      new RegExp(pattern, 'i')
    } catch (error) {
      throw new AutonomyConfigInvalid(pattern, error)
    }
  }
  if (ctx.get('residentToolPolicy') === undefined) throw new AutonomyPolicySeatMissing()
  const service = new AutonomyServiceImpl(
    config.mergeDeployPatterns,
    session => ctx.sessions.get(session.id) === session,
  )
  ctx.effect(() => service.registerWriteScope(agent => [ctx.workingDirectory.get(agent.session)]))
  ctx.provide('autonomy', service)
  ctx.inject(['humanInbox', 'residents'], (inboxCtx) => {
    const recipients = (resident: ResidentId): readonly PrincipalId[] =>
      inboxCtx.residents.get(resident)?.charter.escalation.flatMap(member => member.kind === 'human' ? [member.principal] : []) ?? []
    return service.registerInbox(createHumanInboxPort(inboxCtx.humanInbox, recipients, config.fallbackApprovers, config.maxArgumentChars))
  })
  ctx.effect(() => registerAutonomyEnforcement(ctx, service))
  ctx.on('session/event', (session, event) => { service.observeSessionEvent(session, event) })
  ctx.on('session/disposed', (session) => { service.disposeSession(session) })
}

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Action classification, turn context, and the inbox seam of the autonomy matrix. */
    autonomy: AutonomyService
  }
}
