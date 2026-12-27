/**
 * Resident agents: durable identities with revisioned charters and their
 * threads, served as `ctx.residents` over the `resident` storage domain.
 * @module @moonweaveai/orsus-experimental-resident
 */

import type { Context } from '@moonweaveai/cordis'
import z from '@moonweaveai/schemastery'
import type {} from '@moonweaveai/orsus-storage-domain'
import type {} from '@moonweaveai/orsus-session-persistence'
import type {} from '@moonweaveai/orsus-tools'
import { ResidentMaintenance } from './maintenance.ts'
import { ResidentControls } from './controls.ts'
import { ResidentEpisodes, type EpisodeExtractionConfig } from './episodes.ts'
import { systemClock } from '@moonweaveai/orsus-util-time'
import type { Clock } from '@moonweaveai/orsus-util-time'
import { residentBindingForSession, ResidentSessionAncestry } from './binding.ts'
import { installAdmissionOwnerGate } from './owner-gate.ts'
import type { ResidentDisplayNameResolver } from './context.ts'
import { openResidentDomain } from './charter-migration.ts'
import { installResidentReadIsolation } from './read-isolation.ts'
import { validateResidentStore } from './integrity.ts'
import { ResidentMemoryProvider } from './memory-link.ts'
import { primeResidentModelCache } from './model-resolution.ts'
import { ResidentRegistry } from './registry.ts'
import type { ResidentAdmissionOwner } from './service.ts'
import { ResidentThreads } from './threads.ts'
import { ResidentToolPolicySeat } from './tool-policy.ts'
import type { ResidentId } from './types.ts'

export { ResidentMaintenance, type MaintenanceRequest } from './maintenance.ts'
export { admitsEvidenceText, collectSources as collectSessionEvidence } from './episodes.ts'
export { residentBindingForSession, storedResidentOf, type ResidentBindingService } from './binding.ts'
export { admitResidentModelCall } from './model-gate.ts'
export {
  latestSessionModelSelection,
  parseModelRoute,
  primeResidentModelCache,
  prioritizeProviders,
  resolveResidentCallConfig,
  resolveResidentModel,
  resolveResidentModelAsync,
} from './model-resolution.ts'
export { ResidentToolPolicySeat } from './tool-policy.ts'
export type { ResidentAdmissionRestrictions, ResidentAdmittedDefinition, ResidentAdmittedTool, ResidentToolAdmission,
  ResidentToolGuard, ResidentToolPolicy } from './tool-policy.ts'
export * from './charter-errors.ts'
export * from './controls-errors.ts'
export type * from './controls-types.ts'
export { CharterProposalId } from './charter-proposal.ts'
export { charterPatchSchema } from './schema.ts'
export type { CharterResolver } from './charter-resolvers.ts'
export type { ApprovalVerdict, CharterIssue, CharterIssueKind, ProtectedField, RejectedApprovalVerdict } from './charter-types.ts'
export { AUTONOMY_CAPS, PROTECTED_FIELDS } from './charter-types.ts'
export { AUTONOMY_MODES, AUTONOMY_VECTORS, AUTONOMY_VECTOR_NAMES, autonomyVectorOf, isAutoAutonomyMatrix, normalizeAutonomyMode } from './autonomy-vectors.ts'
export type { AutonomyMode, AutonomyVectorName } from './autonomy-vectors.ts'
export { agentCapabilityConfigSchema, environmentSectionSchema } from './schema.ts'
export type { ResidentDisplayNameResolver, ResidentIdentityFields, ResidentIdentityMessageReader, ResidentRoleTitleSource } from './context.ts'
export { residentIdentityFields, unlessAborted } from './context.ts'
export * from './errors.ts'
export { ForgetRequestId, ResidentMemoryLink } from './memory-link.ts'
export type { ConversationMemoryBinding, ForgetReceipt, ForgetRequest, ForgetRequestStatus } from './memory-link.ts'
export type * from './service.ts'
export { serializeByKey } from './serialize.ts'
export { memberRefSchema } from './schema.ts'
export { omitPriorMaintenanceTurns } from './maintenance-history.ts'
export * from './threads-errors.ts'
export { classifyTopicKey, MAIN_TOPIC_KEY, threadKindOf } from './threads-schema.ts'
export type { TopicKeyClass } from './threads-schema.ts'
export * from './threads-types.ts'
export * from './commitments-types.ts'
export * from './commitments-schema.ts'
export * from './commitments.ts'
export * from './commitment-evidence.ts'
export * from './commitments-promotion.ts'
export * from './types.ts'
export type * from './charter-attachment.ts'
export * from './templates/knowledge.ts'

/** Cordis plugin name. */
export const name = 'resident'

/** Services the registry needs before it starts. */
export const inject = ['storageDomain']

/** Deployment limits of the resident registry. */
export interface Config {
  /** Most non-archived residents a deployment can hold; provisioning beyond it fails. */
  maxResidents: number
  /** Minutes a work thread may stay idle before it closes. */
  threadIdleCloseMinutes: number
  /** Longest a resident's model request waits for its memory lookup before it goes without, in milliseconds. */
  memoryRecallBudgetMs: number
  /** Require a mounted tool policy before bound resident calls can run. */
  requireToolPolicy: boolean
  /** Refuse every resident tool call while no sandbox policy enforces read isolation; requires `requireToolPolicy`. */
  requireReadIsolation: boolean
  /** Refuse resident admission, model requests, and credential access while no budget admission is registered. */
  requireBudgetAdmission: boolean
  /** Refuse resident admission, model requests, and credential access while no Workforce admission is registered. */
  requireWorkforceAdmission: boolean
  /** Enable bounded automatic episode extraction with a dedicated model route. */
  episodeExtraction?: EpisodeExtractionConfig | undefined
}

/** Limits as written in cordis.yml; absent fields take the defaults of {@link Config}. */
export type ConfigInput = Partial<Omit<Config, 'episodeExtraction'>> & {
  episodeExtraction?: (Pick<EpisodeExtractionConfig, 'provider' | 'model'> & Partial<EpisodeExtractionConfig>) | undefined
}

/** Loader config. */
export const Config: z<ConfigInput, Config> = z.object({
  maxResidents: z.number().step(1).min(1).default(24),
  threadIdleCloseMinutes: z.number().step(1).min(1).default(120),
  memoryRecallBudgetMs: z.number().step(1).min(100).default(15_000),
  requireToolPolicy: z.boolean().default(false),
  requireReadIsolation: z.boolean().default(false),
  requireBudgetAdmission: z.boolean().default(false),
  requireWorkforceAdmission: z.boolean().default(false),
  episodeExtraction: z.union([z.object({
    provider: z.string().min(1).required(),
    model: z.string().min(1).required(),
    turnMinChars: z.number().step(1).min(1).default(12_000),
    excerptMaxChars: z.number().step(1).min(128).default(24_000),
    maxOutputTokens: z.number().step(1).min(1).default(2_048),
    maxFacts: z.number().step(1).min(1).default(16),
    maxCommitments: z.number().step(1).min(1).default(8),
  }), z.const(undefined)]),
})

/** Same-process dependencies of a resident plugin built by {@link createResidentPlugin}. */
export interface ResidentPluginOptions {
  /** Time source and scheduler of thread idle close. */
  readonly clock: Clock
  /** Optional Host resolver for human escalation names in the authorized persona Space. */
  readonly humanDisplayName?: ResidentDisplayNameResolver | undefined
}

/** A Cordis plugin object serving `ctx.residents`. */
export interface ResidentPlugin {
  /** Cordis plugin name. */
  readonly name: typeof name
  /** Services the registry needs before it starts. */
  readonly inject: typeof inject
  /** Loader config. */
  readonly Config: typeof Config
  /**
   * Start the registry.
   * @param ctx - host context with the domain data form.
   * @param config - validated limits.
   * @returns after the service is provided.
   */
  apply(ctx: Context, config: Config): Promise<void>
}

/**
 * Build the resident plugin over an explicit clock; the module itself is the
 * plugin over `systemClock`.
 * @param options - same-process dependencies.
 * @returns a plugin object with the module's name, inject list, and Config.
 */
export function createResidentPlugin(options: ResidentPluginOptions): ResidentPlugin {
  return {
    name,
    inject,
    Config,
    apply: async (ctx, config) => { await start(ctx, config, options) },
  }
}

/**
 * Open the `resident` domain, verify its records, and provide `ctx.residents`.
 * @param ctx - host context with the domain data form.
 * @param config - validated limits.
 * @returns after the service is provided.
 * @throws ResidentStoreInvalid when stored residents or charter revisions reference records that are not stored;
 *   nothing is provided and nothing is written.
 * @throws ThreadStoreInvalid when stored threads break a thread invariant; nothing is provided and nothing is written.
 */
export async function apply(ctx: Context, config: Config): Promise<void> {
  await start(ctx, config, { clock: systemClock })
}

async function start(ctx: Context, config: Config, options: ResidentPluginOptions): Promise<void> {
  const policyTools = config.requireToolPolicy ? ctx.get('tools') : undefined
  if (config.requireToolPolicy && (policyTools === undefined || ctx.get('sessions') === undefined)) {
    throw new Error('Resident tool policy requires ctx.tools and ctx.sessions.')
  }
  if (config.requireReadIsolation && !config.requireToolPolicy) {
    throw new Error('Resident read isolation requires requireToolPolicy.')
  }
  const extraction = config.episodeExtraction
  if (extraction !== undefined) {
    const llm = ctx.get('llm')
    if (llm === undefined) throw new Error('Resident episode extraction requires ctx.llm.')
    for (const service of ['agents', 'agentPresets', 'agentDefaultModel', 'sessions', 'sessionPersistence', 'systemPrompt', 'tools'] as const) {
      if (ctx.get(service) === undefined) throw new Error(`Resident episode extraction requires ctx.${service}.`)
    }
    if (!ctx.get('memory')?.supportsExtraction) throw new Error('Resident episode extraction requires replay-safe memory extraction support.')
    await llm.resolveCallConfig({
      provider: extraction.provider, model: extraction.model, maxTokens: extraction.maxOutputTokens,
    })
  }
  const domain = await openResidentDomain(ctx.storageDomain)
  const lifecycle: {
    threads?: ResidentThreads
    controls?: ResidentControls
    memory?: ResidentMemoryProvider
    registry?: ResidentRegistry
    episodes?: ResidentEpisodes
    maintenance?: ResidentMaintenance
  } = {}
  const maintenance = extraction === undefined ? undefined : {
    config: extraction,
    owner: ctx.plugin({ name: 'resident-maintenance-owner', apply: () => undefined }),
  }
  let stopping: Promise<void> | undefined
  const stopExtraction = () => stopping ??= lifecycle.episodes?.close()
  if (maintenance !== undefined) {
    ctx.effect(function* () {
      // The worker aborts and drains before the factory owner unwinds its effects.
      yield maintenance.owner.dispose
      yield stopExtraction
    }, 'resident.maintenance')
  }
  const triageOwner = ctx.plugin({ name: 'resident-triage-owner', apply: () => undefined })
  let toolPolicy: ResidentToolPolicySeat | undefined
  const access = ctx.inject(['sessions'], (accessCtx) => {
    return accessCtx.sessions.registerUseAuthority('resident', (request) => {
      const claim = lifecycle.threads?.authorizeSessionUse(request)
      if (request.operation === 'execute-tool' && claim?.allowed === true && config.requireToolPolicy && toolPolicy?.active !== true) {
        return { allowed: false, reason: 'Resident tool policy is unavailable.' }
      }
      return claim
    })
  })
  ctx.effect(function* () {
    yield () => domain.close()
    yield access.dispose
    yield triageOwner.dispose
    yield async () => {
      await Promise.all([
        stopExtraction(), lifecycle.maintenance?.close(), lifecycle.threads?.dispose(), lifecycle.controls?.dispose(),
        lifecycle.memory?.close(),
        lifecycle.registry?.closeCharters(),
      ])
      lifecycle.registry?.dispose()
    }
  }, 'resident.storage')
  validateResidentStore(domain.table('residents'), domain.table('charter_revisions'), domain.table('resident_thread'))
  const bindings = new ResidentSessionAncestry(
    id => domain.table('resident_thread').get(id)?.residentId,
    async (id, signal) => ctx.get('sessions')?.get(id)?.header
      ?? (await ctx.get('sessionPersistence')?.stat(id, { signal }))?.header,
  )
  ctx.on('session/prepare-agent-use', (session, signal) => bindings.prepare(session, signal))
  void primeResidentModelCache(ctx)
  ctx.on('llm/adapters-updated', () => { void primeResidentModelCache(ctx) })
  const readIsolationInstalled = installResidentReadIsolation(ctx, bindings)
  const requiredOwners: ResidentAdmissionOwner[] = []
  if (config.requireBudgetAdmission) requiredOwners.push('budget')
  if (config.requireWorkforceAdmission) requiredOwners.push('workforce')
  const registry: ResidentRegistry = new ResidentRegistry(domain, config.maxResidents, ctx.logger, {
    openThread: (id, topic) => threads.openThread(id, topic),
    threads: id => threads.threads(id),
    registerIdentityMessage: reader => threads.registerIdentityMessage(reader),
    registerRoleTitles: source => threads.registerRoleTitles(source),
    roleTitles: id => threads.roleTitles(id),
  }, requiredOwners, session => bindings.boundResidentId(session))
  if (requiredOwners.length > 0) installAdmissionOwnerGate(ctx, bindings, () => registry.missingAdmissionOwner())
  const threads: ResidentThreads = new ResidentThreads({
    ctx,
    domain,
    bindings,
    resident: id => registry.get(id),
    idleCloseMs: config.threadIdleCloseMinutes * 60_000,
    memoryRecallBudgetMs: config.memoryRecallBudgetMs,
    clock: options.clock,
    humanDisplayName: options.humanDisplayName,
    extractionEnabled: extraction !== undefined,
    triageOwner: triageOwner.ctx,
    denyAdmission: id => registry.denyAdmission(id),
    denyThreadAdmission: id => registry.denyThreadAdmission(id),
  })
  lifecycle.maintenance = new ResidentMaintenance(domain, threads)
  ctx.provide('residentMaintenance', lifecycle.maintenance)
  lifecycle.threads = threads
  lifecycle.registry = registry
  const controls = new ResidentControls({
    ctx,
    domain,
    bindings,
    clock: options.clock,
    resident: id => registry.get(id),
    verifyEditor: (id, approval) => registry.verifyEditor(id, approval),
    authorizedHumans: principals => registry.authorizedHumans(principals),
    activated: (id) => { registry.announceActivation(id) },
  })
  lifecycle.controls = controls
  const mayAdopt = (id: ResidentId) => domain.table('residents').get(id)?.state === 'active' && !controls.isResidentFrozen(id)
  lifecycle.memory = new ResidentMemoryProvider(ctx, domain, bindings.boundResidentId, mayAdopt)
  ctx.inject(['sessions'], accessCtx => accessCtx.sessions.registerUsePolicy((request) => {
    const session = request.operation === 'publish' || request.operation === 'execute-tool'
      ? request.session : accessCtx.sessions.get(request.sessionId)
    if (session === undefined) return undefined
    const binding = residentBindingForSession(bindings, session, id => accessCtx.sessions.get(id))
    if (binding !== undefined) {
      const denial = registry.denyAdmission(binding.residentId)
      if (denial !== undefined) return denial
    }
    if (binding !== undefined && binding.sessionId !== request.sessionId && (controls.isResidentFrozen(binding.residentId)
      || registry.get(binding.residentId)?.state === 'archived')) return 'Resident admissions are frozen.'
    return undefined
  }))
  if (policyTools !== undefined) {
    // oxlint-disable-next-line typescript/no-non-null-assertion -- requireToolPolicy checks sessions before installing the policy
    const seat = new ResidentToolPolicySeat(bindings, id => ctx.get('sessions')!.get(id),
      id => controls.isResidentFrozen(id) || registry.get(id)?.state === 'archived',
      () => !config.requireReadIsolation || readIsolationInstalled())
    toolPolicy = seat
    ctx.effect(function* () {
      yield policyTools.guardBody(seat.guard)
      yield seat.activate()
    }, 'resident.toolPolicy')
    ctx.provide('residentToolPolicy', seat)
  }
  ctx.provide('residentBindings', bindings)
  ctx.provide('residents', registry)
  ctx.provide('residentTriage', {
    resolveModel: route => threads.resolveTriageModel(route),
    openThread: (id, day, request) => threads.openTriage(id, day, request),
  })
  ctx.provide('residentCharters', registry)
  ctx.provide('residentControls', controls)
  if (maintenance !== undefined) {
    lifecycle.episodes = new ResidentEpisodes(ctx, maintenance.owner.ctx, domain, threads, options.clock, maintenance.config, mayAdopt)
  } else {
    ctx.inject(['memory', 'sessions', 'sessionPersistence'], (sourceCtx) => {
      const memory = sourceCtx.memory
      if (memory.adoptWorkSessionSources === undefined || memory.registerWorkSourceProjection === undefined) return
      const stopProjection = memory.registerWorkSourceProjection(() => [...domain.table('residents').entries()]
        .map(([, resident]) => resident.id).filter(mayAdopt))
      const sources = new ResidentEpisodes(sourceCtx, sourceCtx, domain, threads, options.clock, undefined, mayAdopt)
      return async () => {
        await sources.close()
        await stopProjection()
      }
    })
  }
}
