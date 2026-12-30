/**
 * Space chat channels and messages, provided as `ctx.spaceChat`.
 * @module @moonweaveai/orsus-experimental-space-chat
 */

import { randomUUID } from 'node:crypto'
import type { Context } from '@moonweaveai/cordis'
import z from '@moonweaveai/schemastery'
import { systemClock, type Clock } from '@moonweaveai/orsus-util-time'
import type {} from '@moonweaveai/orsus-storage-domain'
import type {} from '@moonweaveai/orsus-experimental-resident'
import { createOrderedRetryQueue, DEFAULT_MAX_HOP } from '@moonweaveai/orsus-experimental-agent-bus'
import type {} from '@moonweaveai/orsus-experimental-duty'
import type {} from '@moonweaveai/orsus-space'
import type { BusEnvelope } from './types.ts'
import {
  chatChannelDomainSpec, chatChannelMigration, chatLinkDomainSpec, chatMessageDomainSpec, chatMessageMigration, chatPreferenceDomainSpec,
  chatReadDomainSpec,
} from './schema.ts'
import { chatDeliveriesProjectionDefinition, withoutRepeatedHistory } from './deliveries.ts'
import { SpaceChat } from './service.ts'
import { spaceRegistryTaskStore } from './task-store.ts'
import type { ChatTaskStore, SpaceChatService } from './types.ts'

export * from './types.ts'
export * from './errors.ts'
export * from './schema.ts'
export { frameChatMessage, frameChatContext, frameMissionStep, chatSource } from './frame.ts'
export type {
  ChatContextMessage, ChatContextSource, ChatFloorState, ChatGroupFrame, ChatMissionArtifactSummary,
  ChatMissionDirective, ChatMissionFindingSummary, ChatSelfIdentity,
} from './frame.ts'
export { spaceRegistryTaskStore } from './task-store.ts'
export type { SpaceTaskHost } from './task-store.ts'
export { SpaceChat, escalateTarget, groupCreator } from './service.ts'
export type { ChatWaveDeliveryOptions, DeliverFloorTurnRequest, DeliverStepRequest, SpaceChatLimits } from './service.ts'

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

/** Configuration of space-chat. */
export interface Config {
  /** Most recipients besides the creator in one group. */
  readonly maxGroupRecipients: number
  /**
   * Highest handoff limit a group may choose. When set, it is also the limit of a group that chose none, unless
   * `defaultHandoffHops` names another.
   */
  readonly maxHandoffHops?: number
  /** Agent envelopes one handoff thread may hold in a group that chose no limit, before it is capped and frozen. */
  readonly defaultHandoffHops?: number
  /** Days a deleted group stays restorable before it is permanently removed. */
  readonly groupRetentionDays: number
}

/** Config input as written in cordis.yml. */
export type ConfigInput = Partial<Config>

/** Default maximum recipients besides the creator in one group (6 total members per C21). */
export const DEFAULT_MAX_GROUP_RECIPIENTS = 5

/** Default maximum total members in one group, including its creator (`C21`). */
export const DEFAULT_MAX_GROUP_MEMBERS = DEFAULT_MAX_GROUP_RECIPIENTS + 1

/** Default highest handoff limit a group may choose. */
export const DEFAULT_MAX_GROUP_HOPS = 8

/**
 * Resolve the two handoff limits. A group that chose none gets agent-bus {@link DEFAULT_MAX_HOP}, or the deployment's
 * configured limit, and never more than the highest a group may choose.
 * @param config - validated plugin config.
 * @returns the highest choice and the limit without one.
 */
export function resolveHandoffHops(config: Config): { readonly maxHandoffHops: number; readonly defaultHandoffHops: number } {
  const maxHandoffHops = config.maxHandoffHops ?? DEFAULT_MAX_GROUP_HOPS
  const unchosen = config.defaultHandoffHops ?? config.maxHandoffHops ?? DEFAULT_MAX_HOP
  return { maxHandoffHops, defaultHandoffHops: Math.min(unchosen, maxHandoffHops) }
}

/** Loader config validator. */
export const Config: z<ConfigInput, Config> = z.object({
  maxGroupRecipients: z.number().step(1).min(2).max(12).default(DEFAULT_MAX_GROUP_RECIPIENTS),
  maxHandoffHops: z.number().step(1).min(1).max(20),
  defaultHandoffHops: z.number().step(1).min(1).max(20),
  groupRetentionDays: z.number().step(1).min(1).max(365).default(30),
})

/**
 * Reject a config the loader did not validate.
 * @param config - resolved plugin config.
 * @throws Error when a limit is not an integer in its documented range.
 */
export function assertSpaceChatConfig(config: Config): void {
  const check = (name: string, value: number, min: number, max: number): void => {
    if (!Number.isInteger(value) || value < min || value > max) throw new Error(`space-chat ${name} must be an integer from ${min} to ${max}.`)
  }
  check('maxGroupRecipients', config.maxGroupRecipients, 2, 12)
  if (config.maxHandoffHops !== undefined) check('maxHandoffHops', config.maxHandoffHops, 1, 20)
  if (config.defaultHandoffHops !== undefined) check('defaultHandoffHops', config.defaultHandoffHops, 1, 20)
  check('groupRetentionDays', config.groupRetentionDays, 1, 365)
}

/** Failed bus-envelope projection retained for ordered replay recovery. */
export interface EnvelopeProjectionGap {
  readonly envelope: BusEnvelope
  readonly error: unknown
}

/** Per-thread FIFO projection watcher retaining failed envelopes for replay recovery. */
export interface OrderedProjectionWatcher {
  /** Enqueue one committed bus envelope in FIFO order for its thread. */
  enqueue(envelope: BusEnvelope): void
  /** Return retained failed projections in arrival order. */
  gaps(): readonly EnvelopeProjectionGap[]
  /** Replay retained failed projections in order, keeping only items that still fail. */
  replayGaps(): Promise<number>
  /** Wait for all queued projections to settle. */
  drain(): Promise<void>
  /** Clear pending queues and retained gap entries during plugin disposal. */
  clear(): void
}

const MAX_RETAINED_PROJECTION_GAPS = 1000

/**
 * Create a per-thread FIFO watcher over `project` so concurrent bus envelopes stay ordered
 * and rejected projections remain replayable instead of vanishing silently.
 * @param project - async chat projection handler.
 * @param report - receives each rejected projection error.
 * @param maxGaps - maximum retained failure gaps before dropping the oldest entry.
 * @returns ordered projection watcher handle.
 */
export function createOrderedProjectionWatcher(
  project: (envelope: BusEnvelope) => Promise<void>,
  report: (error: unknown) => void,
  maxGaps = MAX_RETAINED_PROJECTION_GAPS,
): OrderedProjectionWatcher {
  const queue = createOrderedRetryQueue<BusEnvelope, EnvelopeProjectionGap>(
    project,
    (envelope, error) => ({ envelope, error }),
    gap => gap.envelope,
    report,
    maxGaps,
  )
  return {
    enqueue: (envelope) => { queue.enqueue(String(envelope.threadId), envelope) },
    gaps: () => queue.gaps(),
    replayGaps: () => queue.replayGaps(),
    drain: () => queue.drain(),
    clear: () => { queue.clear() },
  }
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
  /**
   * Verifies whether a human author currently holds active owner standing in the target Space.
   * Omit it to check mounted Host services (`ctx.spaceRegistry`, `ctx.resolveLocalSpaceOwner`, and `ctx.org`),
   * failing closed when none confirms ownership.
   * @param principal - human principal id.
   * @param spaceId - Space id derived from the channel or target resident, when known.
   * @returns true only when the principal is a verified active owner.
   */
  readonly isOwnerPrincipal?: (principal: string, spaceId?: string) => boolean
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

interface OwnerLookupHost {
  get(key: 'organizationPagesSpace'): string | undefined
  get(key: 'resolveLocalSpaceOwner'): ((spaceId?: string) => { readonly principalId: string } | undefined) | undefined
  get(key: 'org'): { isOwner(principal: string): boolean } | undefined
  get(key: 'workspaceDomain'): WorkspaceDomainTaskPort | undefined
}

interface WorkspaceDomainTaskPort {
  listActions?(): readonly string[]
  act?(
    action: string,
    input: Record<string, unknown>,
    actor: { readonly kind: 'human' | 'agent'; readonly id: string; readonly spaceId: string },
  ): Promise<{ readonly ok: boolean; readonly value?: unknown }>
}

function hostTaskStore(ctx: Context, fallback: ChatTaskStore | undefined): ChatTaskStore | undefined {
  const host: OwnerLookupHost = ctx
  const getDomain = (): WorkspaceDomainTaskPort | undefined => host.get('workspaceDomain')
  const hasCreateTask = (domain: WorkspaceDomainTaskPort | undefined): boolean =>
    domain !== undefined
    && typeof domain.act === 'function'
    && (typeof domain.listActions !== 'function' || domain.listActions().includes('createTask'))

  if (fallback === undefined && !hasCreateTask(getDomain())) return undefined

  return {
    async createTask(input) {
      const domain = getDomain()
      if (hasCreateTask(domain) && domain?.act !== undefined) {
        const actor = input.actor.kind === 'human'
          ? { kind: 'human' as const, id: input.actor.principal, spaceId: input.spaceId }
          : { kind: 'agent' as const, id: input.actor.resident, spaceId: input.spaceId }
        const assignee = input.assignee === undefined
          ? undefined
          : input.assignee.kind === 'agent'
            ? input.assignee.resident
            : input.assignee.principal
        const res = await domain.act('createTask', {
          title: input.title,
          desc: input.body,
          ...(assignee === undefined ? {} : { assignee }),
          ...(input.originChannelId === undefined ? {} : { originChannelId: input.originChannelId }),
          ...(input.originMessageId === undefined ? {} : { originMessageId: input.originMessageId }),
        }, actor)
        if (res.ok && typeof res.value === 'string' && res.value !== '') {
          return {
            id: res.value,
            ...(input.originChannelId === undefined ? {} : { originChannelId: input.originChannelId }),
            ...(input.originMessageId === undefined ? {} : { originMessageId: input.originMessageId }),
          }
        }
      }
      if (fallback !== undefined) return await fallback.createTask(input)
      throw new Error('task create unavailable')
    },
    async assignTask(taskId, owner, actor) {
      if (fallback !== undefined) {
        await fallback.assignTask(taskId, owner, actor)
        return
      }
      throw new Error('task assign unavailable')
    },
  }
}

function isHostOwnerPrincipal(ctx: Context, principal: string, spaceId?: string): boolean {
  const host: OwnerLookupHost = ctx
  const registry = ctx.get('spaceRegistry')
  const hasRegistry = registry !== undefined && typeof registry.getSpace === 'function'
    && typeof registry.getPrincipal === 'function' && typeof registry.listMembers === 'function'
  const orgSpace = host.get('organizationPagesSpace')
  const spaces = hasRegistry
    ? [spaceId, typeof orgSpace === 'string' && orgSpace.trim() !== '' ? orgSpace : undefined]
      .filter((id): id is string => id !== undefined && registry.getSpace(id) !== undefined)
    : []
  if (hasRegistry && spaces.length > 0) {
    const kind = registry.getPrincipal(principal)?.kind
    if (kind !== 'local-user' && kind !== 'account') return false
    return spaces.some((id) => {
      const space = registry.getSpace(id)
      return space !== undefined && !space.deleted && !space.archived && space.lifecycle === 'active'
        && registry.listMembers(id).some(m => m.status === 'active' && m.role === 'owner' && m.principalId === principal)
    })
  }
  const localOwner = host.get('resolveLocalSpaceOwner')?.(spaceId)
  if (localOwner !== undefined) return localOwner.principalId === principal
  try {
    return host.get('org')?.isOwner(principal) === true
  } catch (_error: unknown) {
    // A closed or unavailable org registry fails closed for owner checks.
    return false
  }
}

async function start(ctx: Context, config: Config, options: SpaceChatPluginOptions): Promise<void> {
  assertSpaceChatConfig(config)
  const channels = await ctx.storageDomain.open(chatChannelDomainSpec, chatChannelMigration)
  ctx.effect(() => () => channels.close(), 'space-chat.channels')
  const messages = await ctx.storageDomain.open(chatMessageDomainSpec, chatMessageMigration)
  ctx.effect(() => () => messages.close(), 'space-chat.messages')
  const reads = await ctx.storageDomain.open(chatReadDomainSpec)
  ctx.effect(() => () => reads.close(), 'space-chat.reads')
  const preferences = await ctx.storageDomain.open(chatPreferenceDomainSpec)
  ctx.effect(() => () => preferences.close(), 'space-chat.preferences')
  const links = await ctx.storageDomain.open(chatLinkDomainSpec)
  ctx.effect(() => () => links.close(), 'space-chat.links')
  const space = ctx.get('spaceRegistry')
  const registryFallback = space === undefined ? undefined : spaceRegistryTaskStore({
    createPage: input => space.createPage(input),
    updatePage: (pageId, input) => space.updatePage(pageId, input),
  })
  const taskStore = options.taskStore ?? hostTaskStore(ctx, registryFallback)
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
    preferences,
    { maxGroupRecipients: config.maxGroupRecipients, ...resolveHandoffHops(config), groupRetentionDays: config.groupRetentionDays },
    links,
    undefined,
    options.isOwnerPrincipal ?? ((principal, spaceId) => isHostOwnerPrincipal(ctx, principal, spaceId)),
    (message, channel) => {
      // Automations answer people. A message of an agent or of the Host could start the rule that caused it.
      if (channel.group === undefined || message.author.kind !== 'human' || message.notice !== undefined) return
      ctx.emit('space/group-message', {
        messageId: message.id, groupId: channel.id, groupName: channel.group.name, authorId: message.author.principal,
        text: message.content, at: message.createdAt,
        memberIds: channel.members.map(member => member.kind === 'human' ? member.principal : member.resident),
      })
    },
  )
  ctx.effect(() => ctx.agentBus.registerHopLimit(thread => chat.chosenHopLimit(thread)), 'space-chat.hop-limit')
  // Deleted messages leave what a model is sent before its next step, whichever route delivered them.
  ctx.inject(['sessionProjections'], (scope) => {
    scope.sessionProjections.register(chatDeliveriesProjectionDefinition)
    scope.on('agent/pre-step', async ({ agent }, next) => {
      chat.redactDeleted(agent.session, scope.sessionProjections.stateOf(agent.session, 'chatDeliveries') ?? [])
      const decision = await next()
      if (decision.kind === 'reject' || !decision.messages.some(message => message.source.kind === 'chat')) return decision
      return { ...decision, messages: withoutRepeatedHistory(agent.session.deriveMessages(), decision.messages) }
    })
  })
  await chat.purgeExpiredGroups()
  await chat.purgeLegacyIntegrationGroups()
  await chat.retireArchivedAgents()
  const projectionWatcher = createOrderedProjectionWatcher(
    item => chat.projectEnvelope(item),
    (error) => { ctx.logger.error(error) },
  )
  ctx.effect(function* () {
    yield ctx.agentBus.onEnvelope((envelope) => {
      projectionWatcher.enqueue(envelope)
    })
    yield ctx.residents.onChange((change) => {
      if (change.kind === 'archived') return chat.retireArchivedAgents().then(() => undefined)
      return undefined
    })
    yield ctx.provide('spaceChat', chat)
    yield () => {
      projectionWatcher.clear()
      chat.stop()
    }
  }, 'space-chat.service')
}
