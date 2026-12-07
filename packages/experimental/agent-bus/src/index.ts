/**
 * Agent bus for resident, circle, and human envelopes, provided as `ctx.agentBus`.
 * @module @moonweaveai/cantilune-experimental-agent-bus
 */

import { randomUUID } from 'node:crypto'
import type { Context } from '@moonweaveai/cordis'
import z from '@moonweaveai/schemastery'
import { systemClock, type Clock } from '@moonweaveai/cantilune-util-time'
import type { SessionEvent } from '@moonweaveai/cantilune-session'
import type {} from '@moonweaveai/cantilune-storage-domain'
import type {} from '@moonweaveai/cantilune-experimental-resident'
import type {} from '@moonweaveai/cantilune-experimental-org'
import type {} from '@moonweaveai/cantilune-experimental-human-inbox'
import { BusError } from './errors.ts'
import { orgBusDirectory } from './org-directory.ts'
import { busEnvelopeDomainSpec, busThreadDomainSpec } from './schema.ts'
import { AgentBus } from './service.ts'
import type { AgentBusService, BusLimits, BusSessionRef } from './types.ts'

export * from './types.ts'
export * from './errors.ts'
export * from './schema.ts'
export { dedupeMembers, frameEnvelope, frameJson, memberKey, publicMember, unicodeEscape } from './frame.ts'
export { billableTokens } from './tokens.ts'
export { deliverToAgent } from './deliver.ts'
export { orgBusDirectory } from './org-directory.ts'

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Envelopes between residents, circles, and humans. */
    agentBus: AgentBusService
  }
}

/** Cordis plugin name. */
export const name = 'agent-bus'

/** Cordis injected services. */
export const inject = ['storageDomain', 'residents', 'humanInbox']

/** Configuration of the agent bus. Misconfiguration fails when the loader reads it. */
export interface Config extends BusLimits {}

/** Config input as written in cordis.yml. Absent fields take the defaults. */
export type ConfigInput = Partial<Config>

/** Loader config validator. */
export const Config: z<ConfigInput, Config> = z.object({
  maxHop: z.number().step(1).min(1).default(6),
  perThreadTokenBudget: z.number().step(1).min(1).default(200_000),
  perPairMessagesPerHour: z.number().step(1).min(1).default(30),
})

/**
 * Reject a config the loader did not validate.
 * @param config - limits the plugin will enforce.
 * @throws BusError `config-invalid` when a limit is not a positive integer.
 */
export function assertBusConfig(config: BusLimits): void {
  assertPositiveInteger('maxHop', config.maxHop)
  assertPositiveInteger('perThreadTokenBudget', config.perThreadTokenBudget)
  assertPositiveInteger('perPairMessagesPerHour', config.perPairMessagesPerHour)
}

/**
 * Run one session observation and report a rejection.
 * The plugin registers this on `session/event`. A rejection does not undo the committed event.
 * @param observe - bus observation.
 * @param session - session that appended the event.
 * @param event - the appended event.
 * @param report - receives a rejected observation.
 */
export function watchSessionEvent(
  observe: (session: BusSessionRef, event: SessionEvent) => Promise<void>,
  session: BusSessionRef,
  event: SessionEvent,
  report: (error: unknown) => void,
): void {
  void observe(session, event).catch((error: unknown) => {
    report(error)
  })
}

/** Same-process dependencies for a bus plugin with a test clock or id source. */
export interface AgentBusPluginOptions {
  /** Clock for timestamps and the pair-rate window. */
  readonly clock: Clock
  /** Id source. The service prefixes thread and envelope ids. Defaults to a random UUID. */
  readonly createId?: () => string
}

/** Cordis plugin structure for the agent bus. */
export interface AgentBusPlugin {
  readonly name: typeof name
  readonly inject: typeof inject
  readonly Config: typeof Config
  apply(ctx: Context, config: Config): Promise<void>
}

/* jscpd:ignore-start -- each package declares its own Cordis plugin exports; sharing them would need a new cross-package dependency. */
/**
 * Build an agent-bus plugin over an explicit clock. The module itself uses `systemClock`.
 * @param options - same-process dependencies.
 * @returns Cordis plugin object.
 */
export function createAgentBusPlugin(options: AgentBusPluginOptions): AgentBusPlugin {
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
 * Start the agent bus with the system clock.
 * @param ctx - host context.
 * @param config - validated plugin config.
 */
export async function apply(ctx: Context, config: Config): Promise<void> {
  await start(ctx, config, { clock: systemClock })
}
/* jscpd:ignore-end */

function assertPositiveInteger(field: string, value: number): void {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new BusError('config-invalid', `${field} must be a positive integer.`)
  }
}

async function start(ctx: Context, config: Config, options: AgentBusPluginOptions): Promise<void> {
  assertBusConfig(config)
  const threads = await ctx.storageDomain.open(busThreadDomainSpec)
  const envelopes = await ctx.storageDomain.open(busEnvelopeDomainSpec)
  const bus = new AgentBus(
    threads,
    envelopes,
    ctx.residents,
    ctx.humanInbox,
    ctx.get('residentBindings'),
    options.clock,
    config,
    options.createId ?? randomUUID,
    (error) => { ctx.logger.error(error) },
  )
  const directory = ctx.inject(['org'], (scope) => {
    scope.effect(() => bus.registerDirectory(orgBusDirectory(scope.org)), 'agent-bus.org-directory')
  })
  ctx.effect(function* () {
    yield () => threads.close()
    yield () => envelopes.close()
    yield ctx.on('session/event', (session, event) => {
      watchSessionEvent((item, recorded) => bus.observe(item, recorded), session, event, (error) => {
        ctx.logger.error(error)
      })
    })
    yield ctx.provide('agentBus', bus)
    yield () => { bus.stop() }
    yield () => { void directory.dispose() }
  }, 'agent-bus.service')
}
