/**
 * Resident tool authorization and inbox drafts.
 * @module @moonweaveai/dsh-experimental-autonomy
 */

import { FiberState, type Context } from '@moonweaveai/cordis'
import z from '@moonweaveai/schemastery'
import { systemClock, type Clock } from '@moonweaveai/dsh-util-time'
import type {} from '@moonweaveai/dsh-api-session-controller/types'
import type {} from '@moonweaveai/dsh-experimental-human-inbox'
import type {} from '@moonweaveai/dsh-experimental-resident'
import type {} from '@moonweaveai/dsh-session-projection'
import type {} from '@moonweaveai/dsh-storage-domain'
import type { PrincipalId, ResidentId } from '@moonweaveai/dsh-experimental-resident/types'
import type {} from '@moonweaveai/dsh-working-directory'
import { AllowanceController } from './allowance-controller.ts'
import { AutonomyAllowances } from './allowances.ts'
import { AutonomyCaps } from './caps.ts'
import { autonomyCapDomainMigration, autonomyCapDomainSpec } from './caps-schema.ts'
import { DEFAULT_MERGE_DEPLOY_PATTERNS } from './classifier.ts'
import { AutonomyConfigInvalid, AutonomyPolicySeatMissing } from './errors.ts'
import { registerAutonomyEnforcement } from './enforcement.ts'
import { createHumanInboxPort } from './inbox.ts'
import { residentInputTrustProjection } from './input-trust.ts'
import { AutonomyServiceImpl } from './service.ts'
import type { AutonomyService } from './types.ts'

export * from './allowance-controller.ts'
export * from './allowance-scope.ts'
export * from './allowance-schema.ts'
export * from './allowance-types.ts'
export * from './allowances.ts'
export * from './caps-schema.ts'
export * from './caps-types.ts'
export * from './caps.ts'
export * from './classifier.ts'
export * from './enforcement.ts'
export * from './errors.ts'
export * from './inbox.ts'
export * from './input-trust.ts'
export * from './service.ts'
export * from './types.ts'

/** Cordis plugin name. */
export const name = 'autonomy'

/** Services the gate needs before it starts. */
export const inject = [
  'tools', 'sessions', 'storageDomain', 'residentBindings', 'residentCharters', 'residentControls', 'residents', 'workingDirectory',
]

/** Deployment settings of the autonomy gate. */
export interface Config {
  /** Case-insensitive regular expressions; a shell command matching one is `merge-deploy`. */
  mergeDeployPatterns: string[]
  /** Principals that receive drafts and reports of a resident whose charter escalation names no human. */
  fallbackApprovers: string[]
  /** Longest JSON text of a call's arguments stored in a draft or report body; longer text is truncated. */
  maxArgumentChars: number
  /**
   * Longest JSON text of a call's arguments a human can approve. An approval item carries the whole text,
   * so a longer call is refused instead of being approved unseen.
   */
  maxApprovalArgumentChars: number
  /**
   * Whether a prompt the Host owner submits in a resident's own thread lifts the untrusted-input limit for
   * that turn, while the Session log holds no unverified input. When false, only a Host producer that calls
   * `noteInput` lifts it.
   */
  verifyHumanPrompts: boolean
  /** Minutes a `session` allowance lasts at most, so a Session left open does not hold one forever. */
  sessionAllowanceMinutes: number
  /** Seconds between sweeps that record expired allowances and delete old ended ones. */
  allowanceSweepSeconds: number
  /** Days an ended allowance stays listed before the sweep deletes it. */
  allowanceRetentionDays: number
}

/** Settings as written in cordis.yml; absent fields take the defaults of {@link Config}. */
export type ConfigInput = Partial<Config>

/** Loader config. */
export const Config: z<ConfigInput, Config> = z.object({
  mergeDeployPatterns: z.array(z.string().min(1)).default([...DEFAULT_MERGE_DEPLOY_PATTERNS]),
  fallbackApprovers: z.array(z.string().min(1)).default([]),
  maxArgumentChars: z.number().step(1).min(16).default(2000),
  maxApprovalArgumentChars: z.number().step(1).min(16).default(100_000),
  verifyHumanPrompts: z.boolean().default(false),
  sessionAllowanceMinutes: z.number().step(1).min(1).default(480),
  allowanceSweepSeconds: z.number().step(1).min(1).default(60),
  allowanceRetentionDays: z.number().step(1).min(1).default(30),
})

/** Same-process dependencies of an autonomy plugin built by {@link createAutonomyPlugin}. */
export interface AutonomyPluginOptions {
  /** Time source of cap timestamps. */
  readonly clock: Clock
}

/** A Cordis plugin object serving `ctx.autonomy` and `ctx.autonomyCaps`. */
export interface AutonomyPlugin {
  /** Cordis plugin name. */
  readonly name: typeof name
  /** Services the gate needs before it starts. */
  readonly inject: typeof inject
  /** Loader config. */
  readonly Config: typeof Config
  /**
   * Start the gate.
   * @param ctx - host context.
   * @param config - validated settings.
   * @returns after the services are provided.
   */
  apply(ctx: Context, config: Config): Promise<void>
}

/**
 * Build the autonomy plugin over an explicit clock; the module itself is the plugin over `systemClock`.
 * @param options - same-process dependencies.
 * @returns a plugin object with the module's name, inject list, and Config.
 */
export function createAutonomyPlugin(options: AutonomyPluginOptions): AutonomyPlugin {
  return { name, inject, Config, apply: (ctx, config) => start(ctx, config, options) }
}

/**
 * Provide `ctx.autonomy` and `ctx.autonomyCaps`, and install resident tool policy.
 * @param ctx - host context.
 * @param config - validated settings.
 * @returns after the caps domain is open, the tool policy is installed, and the services are provided.
 * @throws AutonomyConfigInvalid when a `mergeDeployPatterns` entry is not a valid regular expression.
 * @throws AutonomyPolicySeatMissing when the resident plugin did not mount `residentToolPolicy`.
 */
export const apply = (ctx: Context, config: Config): Promise<void> =>
  start(ctx, config, { clock: systemClock })

function start(ctx: Context, config: Config, options: AutonomyPluginOptions): Promise<void> {
  for (const pattern of config.mergeDeployPatterns) {
    try {
      new RegExp(pattern, 'i')
    } catch (error) {
      throw new AutonomyConfigInvalid(pattern, error)
    }
  }
  if (ctx.get('residentToolPolicy') === undefined) throw new AutonomyPolicySeatMissing()
  return startPolicy(ctx, config, options)
}

async function startPolicy(ctx: Context, config: Config, options: AutonomyPluginOptions): Promise<void> {
  const policy = await ctx.inject(['residentToolPolicy'], policyCtx => mount(policyCtx, config, options))
  if (policy.state !== FiberState.ACTIVE) throw new AutonomyPolicySeatMissing()
}

async function mount(ctx: Context, config: Config, options: AutonomyPluginOptions): Promise<void> {
  const seat = ctx.residentToolPolicy
  const domain = await ctx.storageDomain.open(autonomyCapDomainSpec, autonomyCapDomainMigration)
  if (ctx.get('residentToolPolicy') !== seat) {
    await domain.close()
    return
  }
  const caps = new AutonomyCaps({
    domain,
    clock: options.clock,
    resident: id => ctx.residents.get(id),
    boundResident: session => ctx.residentBindings.boundResidentId(session),
    verifyEditor: (id, approval) => ctx.residentControls.verifyEditor(id, approval),
  })
  const allowances = new AutonomyAllowances({
    domain,
    clock: options.clock,
    resident: id => ctx.residents.get(id),
    boundResident: session => ctx.residentBindings.boundResidentId(session),
    sessionLifetimeMs: config.sessionAllowanceMinutes * 60_000,
    retentionMs: config.allowanceRetentionDays * 86_400_000,
    notify: (change) => { ctx.emit('autonomy/allowance-changed', change) },
  })
  const service = new AutonomyServiceImpl(
    config.mergeDeployPatterns,
    session => ctx.sessions.get(session.id) === session,
    resident => caps.capOf(resident),
    // A delegated child takes its prompt from the parent Agent, so only the resident's own thread qualifies.
    session => config.verifyHumanPrompts && session.header.parentSession === undefined
      && session.header.origin !== 'subagent' && ctx.residentBindings.boundResidentId(session.id) !== undefined,
    // Without the projection registry nothing shows that the log is clean, so no prompt verifies.
    session => ctx.get('sessionProjections')?.stateOf(session, 'residentInputTrust')?.unverified !== false,
  )
  // Waits for the Space services; hosts without them serve no Remote.
  ctx.plugin(AllowanceController)
  ctx.effect(function* () {
    yield () => domain.close()
    yield () => caps.dispose()
    yield () => allowances.dispose()
    const sweep = options.clock.setInterval(() => allowances.sweep().then(() => undefined, (error: unknown) => {
      ctx.logger.warn(`autonomy: allowance sweep failed: ${String(error)}`)
    }), config.allowanceSweepSeconds * 1000)
    yield () => { options.clock.clearInterval(sweep) }
    yield service.registerWriteScope(agent => [ctx.workingDirectory.get(agent.session)])
    yield ctx.inject(['humanInbox', 'residents'], (inboxCtx) => {
      const recipients = (resident: ResidentId): readonly PrincipalId[] =>
        inboxCtx.residents.get(resident)?.charter.escalation.flatMap(member => member.kind === 'human' ? [member.principal] : []) ?? []
      return service.registerInbox(createHumanInboxPort(inboxCtx.humanInbox, recipients, config.fallbackApprovers, config.maxArgumentChars))
    }).dispose
    yield registerAutonomyEnforcement(ctx, service, { maxApprovalArgumentChars: config.maxApprovalArgumentChars, allowances })
    yield ctx.inject(['sessionProjections'], (projectionCtx) => {
      projectionCtx.sessionProjections.register(residentInputTrustProjection)
    }).dispose
    // Recorded whether or not prompts verify, so turning verification on does not reject earlier owner prompts.
    yield ctx.on('api-session/records-owner-prompt', (sessionId, next) => ctx.residentBindings.boundResidentId(sessionId) !== undefined || next())
    yield ctx.on('session/event', (session, event) => { service.observeSessionEvent(session, event) })
    yield ctx.on('session/disposed', (session) => { service.disposeSession(session) })
    yield ctx.provide('autonomy', service)
    yield ctx.provide('autonomyCaps', caps)
    yield ctx.provide('autonomyAllowances', allowances)
  }, 'autonomy.policy')
}

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Action classification, turn context, and the inbox seam of the autonomy matrix. */
    autonomy: AutonomyService
  }

  interface Events {
    /**
     * A resident turn that carried untrusted input attempted an external send and the call was stored as an inbox draft
     * without running. Observers must not block: the tool denial does not wait for them.
     * @param residentId - resident that attempted the send.
     * @param sessionId - calling Session id.
     * @param toolName - the drafted external-send tool.
     * @mode emit
     */
    'autonomy/untrusted-send-drafted'(residentId: ResidentId, sessionId: string, toolName: string): void
  }
}
