/**
 * A2A v1.0 adapter over the agent bus: serves Agent Cards and tasks for exposed residents and
 * provides `ctx.a2aPeers` for calls to external agents.
 * @module @moonweaveai/dsh-experimental-a2a
 */

import { createPrivateKey, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { Context } from '@moonweaveai/cordis'
import { ResidentId } from '@moonweaveai/dsh-experimental-resident/types'
import type {} from '@moonweaveai/dsh-experimental-agent-bus'
import type {} from '@moonweaveai/dsh-experimental-autonomy'
import type {} from '@moonweaveai/dsh-experimental-budget'
import type {} from '@moonweaveai/dsh-experimental-resident'
import type {} from '@moonweaveai/dsh-experimental-workforce'
import type {} from '@moonweaveai/dsh-storage-domain'
import { systemClock, type Clock } from '@moonweaveai/dsh-util-time'
import type { CardSigner } from './card.ts'
import { A2aPeers, type A2aPeerClient, type PeerAuthorizer } from './client.ts'
import { assertA2aConfig, Config, type CardSigningConfig } from './config.ts'
import { A2aError } from './errors.ts'
import { A2aGateway } from './gateway.ts'
import { close, listen } from './http.ts'
import { a2aTaskDomainSpec } from './schema.ts'

export * from './types.ts'
export * from './errors.ts'
export * from './schema.ts'
export * from './config.ts'
export * from './card.ts'
export * from './client.ts'
export { A2aGateway, callerMember, type GatewayConfig, type GatewayDeps } from './gateway.ts'
export { authenticate, createRequestHandler, type HttpDeps } from './http.ts'

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Calls to configured external A2A agents. */
    a2aPeers: A2aPeerClient
  }
}

/** Cordis plugin name. */
export const name = 'a2a'

/** Cordis injected services. */
export const inject = ['storageDomain', 'residents', 'agentBus']

/** What a started plugin exposes to its host and to tests. */
export interface A2aRuntime {
  /** Gateway of the exposed residents, present when `server` is configured. */
  readonly gateway: A2aGateway | undefined
  /** Bound address of the HTTP listener, present when `server` is configured. */
  readonly address: AddressInfo | undefined
  /** Client of the configured peers. */
  readonly peers: A2aPeerClient
}

/** Same-process dependencies of an A2A plugin with a test clock, transport, or id source. */
export interface A2aPluginOptions {
  /** Clock for task timestamps. */
  readonly clock: Clock
  /** Id source. Defaults to a random UUID. */
  readonly createId?: () => string
  /** Peer transport. Defaults to the global `fetch`. */
  readonly fetch?: typeof fetch
  /** Environment holding peer bearer tokens. Defaults to `process.env`. */
  readonly env?: Readonly<Record<string, string | undefined>>
  /** Called once after the plugin is started. */
  readonly onReady?: (runtime: A2aRuntime) => void
}

/** Cordis plugin structure for the A2A adapter. */
export interface A2aPlugin {
  readonly name: typeof name
  readonly inject: typeof inject
  readonly Config: typeof Config
  apply(ctx: Context, config: Config): Promise<void>
}

/**
 * Build an A2A plugin over explicit dependencies. The module itself uses `systemClock` and the process environment.
 * @param options - same-process dependencies.
 * @returns Cordis plugin object.
 */
export function createA2aPlugin(options: A2aPluginOptions): A2aPlugin {
  return {
    name,
    inject,
    Config,
    apply: async (ctx, config) => { await start(ctx, config, options) },
  }
}

/**
 * Start the adapter with the system clock.
 * @param ctx - host context.
 * @param config - validated plugin config.
 * @throws A2aError `config-invalid` when the config conflicts, an exposed resident is not active, or the signing key is unusable.
 */
export async function apply(ctx: Context, config: Config): Promise<void> {
  await start(ctx, config, { clock: systemClock })
}

/**
 * Read the card signing key and require a P-256 key.
 * @param signing - configured key file.
 * @returns the signer.
 * @throws A2aError `config-invalid` when the file cannot be read or does not hold a P-256 private key.
 */
export async function loadSigner(signing: CardSigningConfig): Promise<CardSigner> {
  let pem: string
  try {
    pem = await readFile(signing.privateKeyFile, 'utf8')
  } catch {
    // The file system error can name a path outside the config; the failure names the config field instead.
    throw new A2aError('config-invalid', 'cardSigning.privateKeyFile cannot be read.')
  }
  try {
    const privateKey = createPrivateKey(pem)
    if (privateKey.asymmetricKeyType !== 'ec' || privateKey.asymmetricKeyDetails?.namedCurve !== 'prime256v1') {
      throw new A2aError('config-invalid', 'cardSigning.privateKeyFile must hold a P-256 private key.')
    }
    return { keyId: signing.keyId, privateKey }
  } catch (error: unknown) {
    if (error instanceof A2aError) throw error
    throw new A2aError('config-invalid', 'cardSigning.privateKeyFile does not hold a PEM private key.')
  }
}

/**
 * Authorizer that applies the autonomy cap to outbound peer calls. Without `ctx.autonomyCaps` every call is allowed.
 * With it, a call needs a named calling resident and is denied while that resident is capped at level 1 (draft for review).
 * @param ctx - host context, read at each call so a later autonomy plugin takes effect.
 * @returns the authorizer for {@link A2aPeers}.
 */
export function autonomyAuthorizer(ctx: Context): PeerAuthorizer {
  return (request) => {
    const caps = ctx.get('autonomyCaps')
    if (caps === undefined) return undefined
    if (request.actor === undefined) return 'autonomy is active and no calling resident was named.'
    return caps.capOf(request.actor) === undefined ? undefined : 'the calling resident is capped at autonomy level 1.'
  }
}

/** The reason a resident may not take outside work now; a required but unmounted Workforce admission refuses. */
function outsideWorkRefusal(ctx: Context, config: Config, id: ResidentId): string | undefined {
  const workforce = ctx.get('workforceAdmission')
  if (workforce === undefined && config.requireWorkforceAdmission) {
    return 'Workforce admission is required and is not available.'
  }
  return workforce?.refusal(id, 'assignment') ?? ctx.get('budget')?.admissionRefusal(id)
}

async function start(ctx: Context, config: Config, options: A2aPluginOptions): Promise<void> {
  assertA2aConfig(config)
  const peers = new A2aPeers(config, {
    fetch: options.fetch ?? fetch,
    env: options.env ?? process.env,
    authorize: autonomyAuthorizer(ctx),
  })
  if (config.server === undefined) {
    ctx.effect(function* () {
      yield ctx.provide('a2aPeers', peers)
    }, 'a2a.peers')
    options.onReady?.({ gateway: undefined, address: undefined, peers })
    return
  }
  const server = config.server
  for (const exposed of config.residents) {
    const id = ResidentId(exposed.id)
    // Reconciliation is transient, so it refuses requests below without failing the configuration.
    const workforce = ctx.get('workforceAdmission')
    if (ctx.residents.get(id)?.state !== 'active'
      || (workforce?.reconciling() === false && workforce.refusal(id, 'assignment') !== undefined)) {
      throw new A2aError('config-invalid', `residents entry ${exposed.id} is not an active resident.`)
    }
  }
  const signer = config.cardSigning === undefined ? undefined : await loadSigner(config.cardSigning)
  const tasks = await ctx.storageDomain.open(a2aTaskDomainSpec)
  const report = (error: unknown): void => { ctx.logger.error(error) }
  const gateway = new A2aGateway({
    tasks,
    bus: ctx.agentBus,
    residents: ctx.residents,
    // Read per request: Workforce and budget may load, reconcile, or unload after this plugin starts.
    admissionRefusal: id => outsideWorkRefusal(ctx, config, id),
    clock: options.clock,
    createId: options.createId ?? randomUUID,
    config,
    endpoint: resident => `${server.publicUrl.replace(/\/$/, '')}${server.basePath}/${encodeURIComponent(resident)}`,
    signer,
    report,
  })
  let listener: { server: Server; address: AddressInfo }
  try {
    listener = await listen({ gateway, server, callers: config.callers, report })
  } catch (error: unknown) {
    gateway.stop()
    await gateway.drain()
    await tasks.close()
    throw error
  }
  ctx.effect(function* () {
    yield async () => {
      gateway.stop()
      await close(listener.server)
      await gateway.drain()
      await tasks.close()
    }
    yield ctx.provide('a2aPeers', peers)
  }, 'a2a.service')
  options.onReady?.({ gateway, address: listener.address, peers })
}
