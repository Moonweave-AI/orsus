/**
 * Intervention policy (`ctx.intervention`) and the `notify` tool: a resident's proactive message is delivered now,
 * held for a digest, or dropped by `value * urgency * confidence` against the cost of interrupting the human, a daily
 * budget, and per resident and class thresholds that learn from feedback.
 * @module @moonweaveai/cantilune-experimental-intervention
 */

import type { Context } from '@moonweaveai/cordis'
import { ChannelThreadId } from '@moonweaveai/cantilune-experimental-channels'
import type {} from '@moonweaveai/cantilune-experimental-autonomy'
import type {} from '@moonweaveai/cantilune-experimental-human-inbox'
import type {} from '@moonweaveai/cantilune-experimental-resident'
import type {} from '@moonweaveai/cantilune-storage-domain'
import { systemClock, type Clock } from '@moonweaveai/cantilune-util-time'
import { Config, resolveInterventionSpec, type ConfigInput } from './config.ts'
import { InterventionError } from './errors.ts'
import { interventionDomainSpec } from './schema.ts'
import { InterventionServiceImpl } from './service.ts'
import { createNotifyTool, NOTIFY_TOOL_NAME } from './tool.ts'
import type { InterventionService } from './types.ts'

export * from './ids.ts'
export * from './errors.ts'
export * from './types.ts'
export * from './config.ts'
export * from './policy.ts'
export * from './schema.ts'
export * from './service.ts'
export * from './tool.ts'

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Intervention policy, thresholds, digest, and notification log. */
    intervention: InterventionService
  }
}

const PLUGIN = '@moonweaveai/cantilune-experimental-intervention'

/** Cordis plugin name. */
export const name = 'intervention'

/** Cordis injected services. */
export const inject = ['storageDomain', 'tools', 'residentCharters', 'humanInbox']

export { Config, type ConfigInput }

/** Same-process dependencies for creating an intervention plugin with a custom clock. */
export interface InterventionPluginOptions {
  /** Clock source for time and timers. */
  readonly clock: Clock
}

/** Cordis plugin structure for intervention. */
export interface InterventionPlugin {
  readonly name: typeof name
  readonly inject: typeof inject
  readonly Config: typeof Config
  apply(ctx: Context, config: Config): Promise<void>
}

/* jscpd:ignore-start -- each package declares its own Cordis plugin exports; sharing them would need a new cross-package dependency. */
/**
 * Build an intervention plugin over an explicit clock; the module itself is the plugin over the system clock.
 * @param options - same-process dependencies.
 * @returns Cordis plugin object.
 */
export function createInterventionPlugin(options: InterventionPluginOptions): InterventionPlugin {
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
 * Start the intervention plugin over the system clock.
 * @param ctx - host context.
 * @param config - validated plugin config.
 */
export async function apply(ctx: Context, config: Config): Promise<void> {
  await start(ctx, config, { clock: systemClock })
}
/* jscpd:ignore-end */

async function start(ctx: Context, config: Config, options: InterventionPluginOptions): Promise<void> {
  resolveInterventionSpec(config)
  const channels = config.channelThreads.length === 0 ? undefined : ctx.get('channels')
  if (config.channelThreads.length > 0 && channels === undefined) {
    throw new InterventionError(
      'intervention channelThreads needs @moonweaveai/cantilune-experimental-channels to be mounted before this plugin',
      'INTERVENTION_INVALID_CONFIG',
    )
  }
  const domain = await ctx.storageDomain.open(interventionDomainSpec)
  ctx.effect(function* () {
    yield () => domain.close()
    const service = new InterventionServiceImpl({
      clock: options.clock,
      domain,
      config,
      post: item => ctx.humanInbox.post(item),
      ...channels === undefined ? {} : {
        sendToChannel: async (thread: string, text: string) => {
          const result = await channels.send({ threadId: ChannelThreadId(thread), text })
          return result.status === 'sent'
        },
      },
      warn: (message, error) => { ctx.logger.warn(message, error) },
    })
    yield ctx.provide('intervention', service)
    service.start()
    yield () => service.stop()
    const tool = createNotifyTool(ctx.residentCharters, service)
    ctx.tools.register(tool)
    ctx.tools.attestEffect(tool, { plugin: PLUGIN, effect: 'write' })
  }, 'intervention.service')
  ctx.inject(['autonomy'], (scope) => {
    scope.effect(() => scope.autonomy.registerClassifier(call => call.toolName === NOTIFY_TOOL_NAME
      ? { kind: 'class', actionClass: audienceOf(call.input) === 'owner' ? 'message-human' : 'external-send' }
      : undefined), 'intervention.classifier')
  })
}

function audienceOf(input: unknown): string | undefined {
  if (typeof input !== 'object' || input === null || !('audience' in input)) return undefined
  return typeof input.audience === 'string' ? input.audience : undefined
}
