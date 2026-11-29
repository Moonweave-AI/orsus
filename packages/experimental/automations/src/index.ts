/**
 * Space automation engine: triggers, conditions, and data, agent, and external actions, with the
 * authorizer's access rechecked at dispatch. Provided as `ctx.automations`.
 * @module @moonweaveai/dsh-experimental-automations
 */

import { randomUUID } from 'node:crypto'
import type { Context } from '@moonweaveai/cordis'
import z from '@moonweaveai/schemastery'
import { systemClock, type Clock } from '@moonweaveai/dsh-util-time'
import type {} from '@moonweaveai/dsh-storage-domain'
import type {} from '@moonweaveai/dsh-experimental-duty'
import type {} from '@moonweaveai/dsh-experimental-human-inbox'
import type {} from '@moonweaveai/dsh-space'
import type {} from '@moonweaveai/dsh-credentials'
import type {} from '@moonweaveai/dsh-experimental-autonomy'
import type {} from '@moonweaveai/dsh-experimental-resident'
import type {} from '@moonweaveai/dsh-tools'
import type {} from '@moonweaveai/dsh-schedule'
import { createA2aCallExecutor } from './a2a-call.ts'
import { createAutomationAutonomy } from './autonomy-gate.ts'
import { createHttpExecutor, resolveConfiguredCredential } from './http-call.ts'
import { createMcpCallExecutor } from './mcp-call.ts'
import { ruleDomainMigration, ruleDomainSpec, runDomainMigration, runDomainSpec } from './schema.ts'
import { AutomationsEngine } from './service.ts'
import { fromMention, fromRecordEvent } from './space-events.ts'
import { scheduleReminderItem } from './schedule-reminders.ts'
import { createSpacePort } from './space-port.ts'
import type { AutomationsService } from './types.ts'

export * from './types.ts'
export * from './errors.ts'
export * from './schema.ts'
export * from './conditions.ts'
export * from './legacy.ts'
export * from './validate.ts'
export * from './dispatch.ts'
export * from './a2a-call.ts'
export * from './autonomy-gate.ts'
export * from './http-call.ts'
export * from './mcp-call.ts'
export * from './space-events.ts'
export * from './space-port.ts'
export * from './schedule-reminders.ts'
export { AutomationsEngine } from './service.ts'
export type { AutomationsEngineOptions, RuleDomain, RunDomain } from './service.ts'

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Space automation rules, run history, and event dispatch. */
    automations: AutomationsService
  }
}

/** Cordis plugin name. */
export const name = 'automations'

/** Services the engine needs before it starts. */
export const inject = ['storageDomain', 'duties', 'humanInbox', 'spaceRegistry']

/** Deployment settings. Every field is a tunable with a validated default. */
export interface Config {
  /** Most stored rules. */
  maxRules: number
  /** Most stored rules per scope page. */
  maxRulesPerScope: number
  /** Most actions in one rule. */
  maxActionsPerRule: number
  /** Most condition nodes in one rule, counting groups. */
  maxConditionNodes: number
  /** Most nested condition groups. */
  maxConditionDepth: number
  /** Most characters of one free-text field of a rule. */
  maxTextChars: number
  /** Most characters of serialized `mcp-call` arguments. */
  maxArgsChars: number
  /** Most stored runs. The oldest finished runs are removed first. */
  maxRunsRetained: number
  /** Most ancestors examined when matching a record to a rule's scope. */
  maxScopeDepth: number
  /** Seconds in the window that bounds how often one rule fires for one record. */
  loopWindowSeconds: number
  /** Most times one rule starts for one record within the window; further events are recorded as skipped. */
  maxFiresPerRecordInWindow: number
  /** Seconds between checks for schedule rules. */
  scheduleTickSeconds: number
  /** Minutes between scans for due records. */
  dueScanMinutes: number
  /** Most due records examined for one rule in one scan. */
  maxDueRecordsPerScan: number
  /** Seconds an external executor may run. */
  externalTimeoutSeconds: number
  /** Hours before an approval request for an external action lapses. */
  approvalExpiryHours: number
  /** Minutes in which failed runs of one rule revision with one cause share one open Inbox alert. */
  failureAlertWindowMinutes: number
  /** Hostnames an `http` action may call. Empty denies every host. */
  httpAllowedHosts: string[]
  /** Seconds before an `http` action is aborted. */
  httpTimeoutSeconds: number
  /** Largest `http` request or response body, in bytes. */
  httpMaxBodyBytes: number
  /** Credential reference sent as a bearer token. Empty sends no credential. */
  httpCredentialRef: string
}

/** Config input as written in cordis.yml. Every field has a default. */
export type ConfigInput = Partial<Config>

/** Loader config validator. */
export const Config: z<ConfigInput, Config> = z.object({
  maxRules: z.number().step(1).min(1).max(100_000).default(1000),
  maxRulesPerScope: z.number().step(1).min(1).max(10_000).default(100),
  maxActionsPerRule: z.number().step(1).min(1).max(100).default(10),
  maxConditionNodes: z.number().step(1).min(1).max(1000).default(50),
  maxConditionDepth: z.number().step(1).min(1).max(16).default(4),
  maxTextChars: z.number().step(1).min(1).max(100_000).default(8000),
  maxArgsChars: z.number().step(1).min(1).max(100_000).default(8000),
  maxRunsRetained: z.number().step(1).min(1).max(1_000_000).default(5000),
  maxScopeDepth: z.number().step(1).min(1).max(64).default(16),
  loopWindowSeconds: z.number().step(1).min(1).max(3600).default(60),
  maxFiresPerRecordInWindow: z.number().step(1).min(1).max(1000).default(5),
  scheduleTickSeconds: z.number().step(1).min(1).max(3600).default(60),
  dueScanMinutes: z.number().step(1).min(1).max(1440).default(15),
  maxDueRecordsPerScan: z.number().step(1).min(1).max(100_000).default(500),
  externalTimeoutSeconds: z.number().step(1).min(1).max(3600).default(30),
  approvalExpiryHours: z.number().step(1).min(1).max(8760).default(72),
  failureAlertWindowMinutes: z.number().step(1).min(1).max(525_600).default(1440),
  httpAllowedHosts: z.array(z.string().pattern(/^[A-Za-z0-9.-]+$/).min(1).max(253)).max(100).default([]),
  httpTimeoutSeconds: z.number().step(1).min(1).max(3600).default(30),
  httpMaxBodyBytes: z.number().step(1).min(1).max(10_000_000).default(1_000_000),
  httpCredentialRef: z.string().pattern(/^$|^[A-Za-z_][A-Za-z0-9_]*$/).default(''),
})

/** Same-process dependencies for creating an automations plugin with a custom clock or id source. */
export interface AutomationsPluginOptions {
  /** Clock source for timestamps, timers, and external call limits. */
  readonly clock: Clock
  /** Mints raw id text. Omit it to use random UUID text. */
  readonly ids?: () => string
}

/** Cordis plugin structure for the automation engine. */
export interface AutomationsPlugin {
  readonly name: typeof name
  readonly inject: typeof inject
  readonly Config: typeof Config
  apply(ctx: Context, config: Config): Promise<void>
}

/* jscpd:ignore-start -- each package declares its own Cordis plugin exports; sharing them would need a new cross-package dependency. */
/**
 * Build an automations plugin over an explicit clock. The module itself is the plugin over `systemClock`.
 * @param options - clock and optional id source.
 * @returns Cordis plugin object.
 */
export function createAutomationsPlugin(options: AutomationsPluginOptions): AutomationsPlugin {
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
 * Start the automations plugin with the system clock and random ids.
 * @param ctx - host context.
 * @param config - validated plugin config.
 */
export async function apply(ctx: Context, config: Config): Promise<void> {
  await start(ctx, config, { clock: systemClock })
}
/* jscpd:ignore-end */

function optionalService(ctx: Context, key: 'autonomy' | 'residents' | 'tools' | 'credentials'): unknown {
  if (key === 'autonomy') return ctx.get('autonomy')
  if (key === 'residents') return ctx.get('residents')
  if (key === 'tools') return ctx.get('tools')
  return ctx.get('credentials')
}

async function start(ctx: Context, config: Config, options: AutomationsPluginOptions): Promise<void> {
  const ruleDomain = await ctx.storageDomain.open(ruleDomainSpec, ruleDomainMigration)
  let runDomain: Awaited<ReturnType<typeof ctx.storageDomain.open<typeof runDomainSpec>>> | undefined
  try {
    runDomain = await ctx.storageDomain.open(runDomainSpec, runDomainMigration)
  } catch (error) {
    await ruleDomain.close()
    throw error
  }
  const runs = runDomain
  const ids = options.ids ?? randomUUID
  const engine = new AutomationsEngine(ruleDomain, runs, {
    clock: options.clock,
    ids,
    space: createSpacePort(ctx.spaceRegistry),
    duties: ctx.duties,
    inbox: ctx.humanInbox,
    limits: {
      maxActions: config.maxActionsPerRule,
      maxConditionNodes: config.maxConditionNodes,
      maxConditionDepth: config.maxConditionDepth,
      maxTextChars: config.maxTextChars,
      maxArgsChars: config.maxArgsChars,
    },
    maxRules: config.maxRules,
    maxRulesPerScope: config.maxRulesPerScope,
    maxRunsRetained: config.maxRunsRetained,
    maxScopeDepth: config.maxScopeDepth,
    loopWindowSeconds: config.loopWindowSeconds,
    maxFiresPerRecordInWindow: config.maxFiresPerRecordInWindow,
    scheduleTickSeconds: config.scheduleTickSeconds,
    dueScanMinutes: config.dueScanMinutes,
    maxDueRecordsPerScan: config.maxDueRecordsPerScan,
    externalTimeoutSeconds: config.externalTimeoutSeconds,
    approvalExpiryHours: config.approvalExpiryHours,
    failureAlertWindowMinutes: config.failureAlertWindowMinutes,
    report: (error) => { ctx.logger.error(error) },
    autonomy: createAutomationAutonomy(() => optionalService(ctx, 'autonomy'), () => optionalService(ctx, 'residents')),
  })
  engine.registerExecutor('a2a-call', createA2aCallExecutor(() => ctx.get('a2aPeers')))
  engine.registerExecutor('mcp-call', createMcpCallExecutor(() => optionalService(ctx, 'tools')))
  engine.registerExecutor('http', createHttpExecutor({
    allowedHosts: config.httpAllowedHosts,
    timeoutSeconds: config.httpTimeoutSeconds,
    maxBodyBytes: config.httpMaxBodyBytes,
    credentialRef: config.httpCredentialRef,
    fetch: (input, init) => globalThis.fetch(input, init),
    resolveCredential: ref => resolveConfiguredCredential(optionalService(ctx, 'credentials'), ref),
  }))
  try {
    await engine.recover()
  } catch (error) {
    await engine.close()
    await runs.close()
    await ruleDomain.close()
    throw error
  }
  const forward = (event: Parameters<AutomationsService['ingest']>[0]): void => {
    void engine.ingest(event).catch((error: unknown) => { ctx.logger.error(error) })
  }
  ctx.effect(function* () {
    yield async () => {
      await engine.close()
      await runs.close()
      await ruleDomain.close()
    }
    engine.arm()
    yield ctx.on('space/record-event', (event) => { forward(fromRecordEvent(event, ids(), options.clock.now().getTime())) })
    yield ctx.on('space/comment-mentioned', (mention) => { forward(fromMention(mention, ids(), options.clock.now().getTime())) })
    yield ctx.on('schedule/reminder-delivered', (delivery) => {
      ctx.humanInbox.post(scheduleReminderItem(delivery)).catch((error: unknown) => { ctx.logger.error(error) })
    })
    yield ctx.provide('automations', engine)
  }, 'automations.service')
}
