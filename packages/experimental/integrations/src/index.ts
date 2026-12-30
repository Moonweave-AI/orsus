/**
 * Connected apps, provided as `ctx.integrations`: the catalogue, connections with their secrets, the calls agents and
 * automations make, receipts, and the changes a server reports. Apps are registered by other plugins.
 * @module @moonweaveai/orsus-experimental-integrations
 */

import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/cordis-plugin-loader'
import type { Agent } from '@moonweaveai/orsus-agent'
import type {} from '@moonweaveai/orsus-experimental-space-peer-auth'
import type {} from '@moonweaveai/orsus-experimental-workspace-domain'
import type {} from '@moonweaveai/orsus-host-webserver'
import type {} from '@moonweaveai/orsus-settings'
import type {} from '@moonweaveai/orsus-space'
import type {} from '@moonweaveai/orsus-storage-domain'
import type {} from '@moonweaveai/orsus-tools'
import { systemClock } from '@moonweaveai/orsus-util-time'
import { hostDirectory, inActivePrincipalScope, sessionMember, type Directory } from './access.ts'
import { mountSignInCallback } from './callback.ts'
import { readCatalogue } from './catalogue.ts'
import type { Config } from './config.ts'
import { IntegrationsController } from './controller.ts'
import { createEventHub, DELIVERY_PATH, mountDeliveryRoute } from './events.ts'
import type { Vault } from './internal.ts'
import { registerConnectionKind } from './kind.ts'
import { createSignIn, OAUTH_CALLBACK_PATH } from './oauth.ts'
import { IntegrationsServiceImpl } from './service.ts'
import { createSettings } from './settings.ts'
import { openIntegrationStore } from './store.ts'
import { CALL_TOOL, FIND_TOOL, registerIntegrationTools, type Caller } from './tools.ts'
import type { ConnectionView } from './types.ts'
import { createVault, vaultKey, VAULT_SCOPE } from './vault.ts'

export { Config } from './config.ts'
export * from './errors.ts'
export { assertServerHost, type HostResolver, type ResolvedHostAddress } from './http.ts'
export type * from './presentation.ts'
export type * from './types.ts'
export type * from './views.ts'

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Connected apps: catalogue, connections, calls, receipts, and changes. */
    integrations: import('./types.ts').IntegrationsService
  }
}

/** Plugin name. */
export const name = 'integrations'

/** Services the plugin needs; everything else is used when present. */
export const inject = ['storageDomain', 'credentials', 'spaceRegistry', 'tools', 'agents']

const MAX_SESSION_DEPTH = 16
const CONNECTED_APPS_SECTION = 'integrations:connected-apps'

function formatConnectedAppsSection(
  service: IntegrationsServiceImpl,
  connections: readonly ConnectionView[],
): string {
  const ready = connections.filter(row => row.status === 'ready')
  if (ready.length === 0) return ''
  const lines = ready.map((row) => {
    const appName = service.app(row.app)?.name ?? row.app
    const label = row.label !== '' && row.label !== appName ? ` — ${row.label}` : ''
    const account = row.account !== '' && row.account !== row.label ? ` (${row.account})` : ''
    return `- ${row.app} (${appName})${label}${account} [connection: ${row.id}]`
  })
  return [
    '<connected_apps>',
    'The following connected Apps are ready in this session:',
    ...lines,
    'When the user asks to read, search, or act on any of these apps, call `connector_find({ app: "<appId>" })` first to discover operations and input schemas, then call `connector_call({ connection, operation, input })`.',
    '</connected_apps>',
  ].join('\n')
}

function fallbackLocalSpaceId(ctx: Context): string | undefined {
  const bound = ctx.get('localOrganizationSpace')?.readOwner()?.spaceId
  if (bound !== undefined) return bound
  const host: { get(key: 'resolveLocalSpaceOwner'): ((spaceId?: string) => { readonly spaceId: string } | undefined) | undefined } = ctx
  const localOwnerSpace = host.get('resolveLocalSpaceOwner')?.()?.spaceId
  if (localOwnerSpace !== undefined) return localOwnerSpace
  const registry = ctx.get('spaceRegistry')
  if (registry === undefined || typeof registry.listSpaces !== 'function') return undefined
  const active = registry.listSpaces().filter(space => !space.archived && !space.deleted)
  return active.length === 1 ? active[0]?.id : undefined
}

function createDirectory(ctx: Context): Directory {
  const base = hostDirectory(ctx)
  const parentOf = (sessionId: string): string | undefined => {
    const header: { readonly parentSession?: unknown; readonly parentSessionId?: unknown } | undefined =
      ctx.get('sessions')?.get(sessionId as never)?.header
      ?? ctx.get('agents')?.get(sessionId as never)?.session.header
    const parent = header?.parentSession ?? header?.parentSessionId
    return typeof parent === 'string' && parent !== '' ? parent : undefined
  }
  /** The first fact found for a Session or one of its parents, guarding against cycles. */
  const inherited = (sessionId: string, read: (id: string) => string | undefined): string | undefined => {
    const seen = new Set<string>()
    let current: string | undefined = sessionId
    while (current !== undefined && seen.size < MAX_SESSION_DEPTH && !seen.has(current)) {
      seen.add(current)
      const found = read(current)
      if (found !== undefined) return found
      current = parentOf(current)
    }
    return undefined
  }
  return {
    ...base,
    parentSession: parentOf,
    starter: sessionId => inherited(sessionId, id => base.starter(id)),
    sessionSpace: sessionId => inherited(sessionId, id => base.sessionSpace(id)),
  }
}

/** Whom an agent works for: its resident, else the member of its Session. */
function callerOf(ctx: Context, directory: Directory, agent: Agent): Caller | undefined {
  const sessionId = String(agent.session.id)
  const envelopes = ctx.get('executionEnvelope')
  let spaceId: string | undefined
  if (envelopes !== undefined) {
    try {
      const envelope = envelopes.resolve({ agent })
      if (envelope.actor.kind === 'agent') return { actor: envelope.actor, sessionId }
      spaceId = envelope.spaceId
    } catch (error: unknown) {
      // Fall back to direct Session Space and single local Space lookups before giving up.
      ctx.logger.warn('integrations: executionEnvelope.resolve failed; falling back to direct Space lookup', error)
    }
  }
  spaceId = directory.sessionSpace(sessionId) ?? spaceId ?? fallbackLocalSpaceId(ctx)
  if (spaceId === undefined) return undefined
  const member = sessionMember(directory, spaceId, sessionId)
  return member === undefined ? undefined : { actor: { kind: 'human', id: member, spaceId }, sessionId }
}

/**
 * The vault as the Host itself. A resident may use a connection by the access rules of this package, which were checked
 * before a secret is read; the secret goes into the request and never to the agent. Without this, the credential grant
 * of the resident, which names model keys, would refuse every read.
 */
function hostVault(ctx: Context, vault: Vault): Vault {
  return {
    ...vault.scope === undefined ? {} : { scope: () => vault.scope?.() ?? null },
    read: id => ctx.agents.withoutInitiator(() => vault.read(id)),
    modify: (id, change, expectedScope) => ctx.agents.withoutInitiator(() => vault.modify(id, change, expectedScope)),
    remove: id => ctx.agents.withoutInitiator(() => vault.remove(id)),
  }
}

/** Wait, ending early with the signal's reason. */
function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted()
    const onAbort = (): void => {
      clearTimeout(timer)
      reject(signal.reason instanceof Error ? signal.reason : new Error('The wait was cancelled'))
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

/**
 * Open the store, mount `ctx.integrations`, and add the tools, routes, entity kind, and Remote controller.
 * @param ctx - Host context.
 * @param config - validated configuration.
 */
export async function apply(ctx: Context, config: Config): Promise<void> {
  const catalogue = readCatalogue()
  const store = await openIntegrationStore(ctx.storageDomain)
  const directory = createDirectory(ctx)
  const vault = hostVault(ctx, createVault(ctx.credentials))
  const report = (message: string, error?: unknown): void => { ctx.logger.error(message, ...error === undefined ? [] : [error]) }
  const address = (path: string): string => {
    const server = ctx.get('webServer')
    if (server === undefined) throw new Error('integrations: this Host serves no web address')
    return `${server.getOrigin()}${path}`
  }
  const signIn = createSignIn({
    redirectUri: () => address(OAUTH_CALLBACK_PATH),
    vault,
    now: () => systemClock.now().getTime(),
    flowTtlMs: config.signInTtlMs,
    refreshBeforeMs: config.refreshBeforeMs,
    timeoutMs: config.requestTimeoutMs,
    maxBytes: config.maxBodyBytes,
    report: (error) => { report('integrations: a sign-in step failed', error) },
  })
  const settings = createSettings(config, () => {
    const writer = ctx.get('settings')
    const entry = ctx.fiber.entry?.options.id
    return writer === undefined || entry === undefined ? undefined : { writer, entry }
  }, store.overrides)
  const service = new IntegrationsServiceImpl({
    store,
    vault,
    signIn,
    directory,
    settings,
    catalogue,
    limits: config,
    clock: systemClock,
    sleep,
    report,
    deliveryUrl: id => address(`${DELIVERY_PATH}/${id}`),
  })
  const hub = createEventHub({
    ctx,
    clock: systemClock,
    store,
    vault,
    directory,
    app: id => service.app(id),
    context: (row, signal) => service.context(row, signal),
    settle: (id, problem) => service.settle(id, problem),
    pollSeconds: () => settings.read().pollSeconds,
    maxBackoffSeconds: config.maxBackoffSeconds,
    maxDeliveryBytes: config.maxDeliveryBytes,
    maxEventsPerDelivery: config.maxEventsPerDelivery,
    maxAttempts: config.deliveryAttempts,
    retrySeconds: config.retrySeconds,
    deliveryDays: config.deliveryDays,
    maxDeliveries: config.deliveryCount,
    startDelayMs: config.startDelayMs,
  })
  const close = async (): Promise<void> => {
    service.close()
    signIn.close()
    await hub.close()
    await store.close()
  }
  try {
    service.attach(hub)
    await service.start()
    // Cordis runs yielded disposers in reverse: withdraw `ctx.integrations` first, then close what it used.
    ctx.effect(function* () {
      yield close
      yield ctx.provide('integrations', service)
    }, 'integrations: service')
  } catch (error: unknown) {
    await close()
    throw error
  }

  ctx.effect(() => ctx.credentials.registerUsageReporter({
    report: () => {
      const activeScope = vault.scope?.() ?? null
      if (activeScope === 'signed-out') return []
      return store.connections.all()
        .filter(row => inActivePrincipalScope(row, activeScope, directory))
        .map(row => ({
          credential: vaultKey(row.id),
          consumer: { kind: VAULT_SCOPE, id: row.id, label: `${service.app(row.app)?.name ?? row.app} · ${row.label}` },
        }))
    },
  }), 'integrations: credential use')
  registerIntegrationTools(ctx, service, {
    caller: agent => callerOf(ctx, directory, agent),
    findOperations: config.findOperations,
    resultChars: config.resultChars,
    approvalChars: config.approvalChars,
  })
  ctx.on('system-prompt/assemble', async (_assembly, context, next) => {
    const resolved = await next()
    const agent = context.agent
    if (agent === undefined) return resolved
    const toolNames = new Set(resolved.tools.map(tool => tool.name))
    if (!toolNames.has(FIND_TOOL) || !toolNames.has(CALL_TOOL)) return resolved
    const caller = callerOf(ctx, directory, agent)
    if (caller === undefined) return resolved
    const text = formatConnectedAppsSection(service, service.connections(caller.actor, caller.sessionId))
    if (text === '' || resolved.sections.some(section => section.name === CONNECTED_APPS_SECTION)) return resolved
    return {
      ...resolved,
      sections: [...resolved.sections, { name: CONNECTED_APPS_SECTION, text, interpolate: false }],
    }
  })
  mountSignInCallback(ctx, signIn)
  mountDeliveryRoute(ctx, hub, config.maxDeliveryBytes)
  ctx.inject(['workspaceDomain'], (scope) => { registerConnectionKind(scope, service) })
  // Members change the three settings on the Plugins page, so no generated settings page is offered.
  ctx.inject(['settings'], (scope) => {
    scope.effect(() => scope.settings.configure({ auto: false }, ctx.fiber), 'integrations: own settings page')
  })
  ctx.plugin(IntegrationsController, { service })
}
