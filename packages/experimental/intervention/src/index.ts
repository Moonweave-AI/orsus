/**
 * Canonical Social Attention Interrupt Gate (`ctx.intervention`), Inner Thoughts thought reservoir, presence &
 * busy-probe sensing, and the `notify` model tool.
 * @module @moonweaveai/orsus-experimental-intervention
 */

import type { Context } from '@moonweaveai/cordis'
import { ChannelThreadId } from '@moonweaveai/orsus-experimental-channels'
import type {} from '@moonweaveai/orsus-experimental-autonomy'
import type {} from '@moonweaveai/orsus-experimental-duty'
import type {} from '@moonweaveai/orsus-experimental-heartbeat'
import type {} from '@moonweaveai/orsus-experimental-human-inbox'
import type {} from '@moonweaveai/orsus-experimental-resident'
import type { Session, SessionEvent, SessionId } from '@moonweaveai/orsus-session'
import type {} from '@moonweaveai/orsus-storage-domain'
import { systemClock, type Clock } from '@moonweaveai/orsus-util-time'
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
export * from './reservoir.ts'
export * from './presence.ts'
export * from './schema.ts'
export * from './service.ts'
export * from './tool.ts'

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Canonical Social Attention Interrupt Gate, thought reservoir, presence sensing, digest, and notification log. */
    intervention: InterventionService
  }
}

const PLUGIN = '@moonweaveai/orsus-experimental-intervention'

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

interface OptionalTakeoverHostContext {
  get(key: 'environmentTakeover'): { list(): readonly unknown[] } | undefined
}

interface OptionalDutyGateHost {
  setInterruptGate?(gate: InterventionService): () => void
}

interface OptionalSessionEventContext {
  on(event: 'session/event', listener: (session: Session, event: SessionEvent) => void): () => void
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
      'intervention channelThreads needs @moonweaveai/orsus-experimental-channels to be mounted before this plugin',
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

    // Automatically guard against interrupting during human environment takeover or active interactive turns.
    const takeoverHost: OptionalTakeoverHostContext = ctx
    yield service.registerBusyProbe({
      name: 'environment-takeover',
      isBusy: () => (takeoverHost.get('environmentTakeover')?.list().length ?? 0) > 0,
    })
    const activeInteractiveSessions = new Set<SessionId>()
    const dutyTriggerSessions = new Set<SessionId>()
    const sessionEvents: OptionalSessionEventContext = ctx
    yield sessionEvents.on('session/event', (session, event) => {
      if (event.type === 'user/message') {
        if (event.data.source.kind === 'duty-trigger') {
          dutyTriggerSessions.add(session.id)
        } else {
          dutyTriggerSessions.delete(session.id)
          activeInteractiveSessions.add(session.id)
        }
      } else if (event.type === 'turn/start' && !dutyTriggerSessions.has(session.id)) {
        activeInteractiveSessions.add(session.id)
      } else if (event.type === 'turn/end') {
        activeInteractiveSessions.delete(session.id)
        dutyTriggerSessions.delete(session.id)
      }
    })
    yield service.registerBusyProbe({
      name: 'interactive-turn',
      isBusy: (_human, options) => {
        if (options?.excludeSessionId === undefined) return activeInteractiveSessions.size > 0
        for (const sessionId of activeInteractiveSessions) {
          if (sessionId !== options.excludeSessionId) return true
        }
        return false
      },
    })

    const tool = createNotifyTool(ctx.residentCharters, service)
    ctx.tools.register(tool)
    ctx.tools.attestEffect(tool, { plugin: PLUGIN, effect: 'write' })
  }, 'intervention.service')

  ctx.inject(['duties', 'intervention'], (scope) => {
    const duties: OptionalDutyGateHost = scope.duties
    if (typeof duties.setInterruptGate === 'function') {
      scope.effect(() => duties.setInterruptGate?.(scope.intervention) ?? (() => {}), 'intervention.duty-gate')
    }
  })

  ctx.inject(['heartbeat', 'intervention'], (scope) => {
    scope.effect(() => scope.heartbeat.registerBusyProbe({
      name: 'social-attention-busy',
      isBusy: () => scope.intervention.isEnvironmentBusy('$local').busy,
    }), 'intervention.heartbeat-busy-probe')
  })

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
