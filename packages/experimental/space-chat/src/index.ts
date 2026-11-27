/**
 * Space chat channels and messages, provided as `ctx.spaceChat`.
 * @module @moonweaveai/dsh-experimental-space-chat
 */

import { randomUUID } from 'node:crypto'
import type { Context } from '@moonweaveai/cordis'
import z from '@moonweaveai/schemastery'
import { systemClock, type Clock } from '@moonweaveai/dsh-util-time'
import type {} from '@moonweaveai/dsh-storage-domain'
import type {} from '@moonweaveai/dsh-experimental-resident'
import type {} from '@moonweaveai/dsh-experimental-agent-bus'
import type {} from '@moonweaveai/dsh-experimental-duty'
import type {} from '@moonweaveai/dsh-space'
import type { BusEnvelope } from './types.ts'
import { chatChannelDomainSpec, chatMessageDomainSpec, chatMessageMigration, chatReadDomainSpec } from './schema.ts'
import { SpaceChat } from './service.ts'
import { spaceRegistryTaskStore } from './task-store.ts'
import type { ChatTaskStore, SpaceChatService } from './types.ts'

export * from './types.ts'
export * from './errors.ts'
export * from './schema.ts'
export { frameChatMessage, frameChatContext, chatSource } from './frame.ts'
export type { ChatContextMessage, ChatContextSource } from './frame.ts'
export { spaceRegistryTaskStore } from './task-store.ts'
export type { SpaceTaskHost } from './task-store.ts'
export { SpaceChat, escalateTarget } from './service.ts'

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Chat channels, messages, bus projection, and card actions. */
    spaceChat: SpaceChatService
  }
}

/** Cordis plugin name. */
export const name = 'space-chat'

/** Cordis injected services. */
export const inject = ['storageDomain', 'residents', 'agentBus']

/** Configuration of space-chat. The plugin has no deployment tunables. */
export interface Config {}

/** Config input as written in cordis.yml. */
export type ConfigInput = Partial<Config>

/** Loader config validator. */
export const Config: z<ConfigInput, Config> = z.object({})

/**
 * Reject a config the loader did not validate. Space-chat has no tunables.
 * @param config - resolved plugin config.
 */
export function assertSpaceChatConfig(config: Config): void {
  void config
}

/**
 * Run one bus-envelope projection and report a rejection.
 * The plugin registers this on `agentBus.onEnvelope`. A rejection does not undo the stored envelope.
 * @param project - chat projection.
 * @param envelope - stored envelope after delivery records are written.
 * @param report - receives a rejected projection.
 */
export function watchProjection(
  project: (envelope: BusEnvelope) => Promise<void>,
  envelope: BusEnvelope,
  report: (error: unknown) => void,
): void {
  void project(envelope).catch((error: unknown) => {
    report(error)
  })
}

/** Same-process dependencies for a space-chat plugin with a test clock or id source. */
export interface SpaceChatPluginOptions {
  /** Clock for timestamps. */
  readonly clock: Clock
  /** Id source. The service prefixes channel and message ids. Defaults to a random UUID. */
  readonly createId?: () => string
  /** Task create and owner change. Defaults to `ctx.spaceRegistry` when that service is mounted. */
  readonly taskStore?: ChatTaskStore
}

/** Cordis plugin structure for space-chat. */
export interface SpaceChatPlugin {
  readonly name: typeof name
  readonly inject: typeof inject
  readonly Config: typeof Config
  apply(ctx: Context, config: Config): Promise<void>
}

/* jscpd:ignore-start -- each package declares its own Cordis plugin exports; sharing them would need a new cross-package dependency. */
/**
 * Build a space-chat plugin over an explicit clock. The module itself uses `systemClock`.
 * @param options - same-process dependencies.
 * @returns Cordis plugin object.
 */
export function createSpaceChatPlugin(options: SpaceChatPluginOptions): SpaceChatPlugin {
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
 * Start space-chat with the system clock.
 * @param ctx - host context.
 * @param config - validated plugin config.
 */
export async function apply(ctx: Context, config: Config): Promise<void> {
  await start(ctx, config, { clock: systemClock })
}
/* jscpd:ignore-end */

async function start(ctx: Context, config: Config, options: SpaceChatPluginOptions): Promise<void> {
  assertSpaceChatConfig(config)
  const channels = await ctx.storageDomain.open(chatChannelDomainSpec)
  ctx.effect(() => () => channels.close(), 'space-chat.channels')
  const messages = await ctx.storageDomain.open(chatMessageDomainSpec, chatMessageMigration)
  ctx.effect(() => () => messages.close(), 'space-chat.messages')
  const reads = await ctx.storageDomain.open(chatReadDomainSpec)
  ctx.effect(() => () => reads.close(), 'space-chat.reads')
  const space = ctx.get('spaceRegistry')
  const taskStore = options.taskStore ?? (space === undefined ? undefined : spaceRegistryTaskStore({
    createPage: input => space.createPage(input),
    updatePage: (pageId, input) => space.updatePage(pageId, input),
  }))
  const chat = new SpaceChat(
    channels,
    messages,
    reads,
    ctx.residents,
    ctx.agentBus,
    options.clock,
    options.createId ?? randomUUID,
    taskStore,
    () => ctx.get('duties'),
    (error) => { ctx.logger.error(error) },
  )
  ctx.effect(function* () {
    yield ctx.agentBus.onEnvelope((envelope) => {
      watchProjection(item => chat.projectEnvelope(item), envelope, (error) => {
        ctx.logger.error(error)
      })
    })
    yield ctx.provide('spaceChat', chat)
    yield () => { chat.stop() }
  }, 'space-chat.service')
}
