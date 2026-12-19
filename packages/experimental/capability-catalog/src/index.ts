/**
 * Capability catalog (`ctx.capabilities`): one ranked index of plugin market entries, allow-listed MCP registry
 * servers, skills, environment images, and domain packs, refreshed on a schedule and on demand.
 * @module @moonweaveai/orsus-experimental-capability-catalog
 */

import { existsSync, readFileSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import type { Context } from '@moonweaveai/cordis'
import { MAX_CLOCK_DELAY_MS, systemClock, type Clock } from '@moonweaveai/orsus-util-time'
import z from '@moonweaveai/schemastery'
import type {} from '@moonweaveai/orsus-experimental-bench'
import type {} from '@moonweaveai/orsus-agent-preset-registry'
import type {} from '@moonweaveai/orsus-experimental-environment'
import type {} from '@moonweaveai/orsus-experimental-human-inbox'
import type {} from '@moonweaveai/orsus-plugin-manager'
import type {} from '@moonweaveai/orsus-tools'
import type {} from '@moonweaveai/orsus-user-approval'
import type {} from '@moonweaveai/orsus-experimental-environment-images'
import type {} from '@moonweaveai/orsus-plugin-market'
import type {} from '@moonweaveai/orsus-skill'
import { ApprovalLedger } from './approvals.ts'
import { installFailure } from './errors.ts'
import { CapabilityInstallations } from './install-service.ts'
import type { CapabilityInstallService } from './install-types.ts'
import { createPackInstaller, type ResolvedPackOverlay } from './pack-installer.ts'
import {
  createMcpInstaller, createPluginInstaller, createResidentGrantBridge, createSkillInstaller,
  type CanonicalInstallerPorts, type ConfigEditorPort, type WorkspaceDomainInstallPort,
} from './plugin-installer.ts'
import { CapabilityCatalog } from './service.ts'
import { createFindTool, createRequestTool, registerRequestGate } from './tools.ts'
import { benchEvaluator } from './sources/evaluator.ts'
import { imagesSource } from './sources/images.ts'
import { marketSource } from './sources/market.ts'
import { packsSource } from './sources/packs.ts'
import { registrySource } from './sources/registry.ts'
import { skillsSource } from './sources/skills.ts'
import { fetchTransport, type RegistryTransport } from './transport.ts'
import { TRUST_LEVELS, type CapabilityCatalogService, type TrustLevel } from './types.ts'

export * from './types.ts'
export * from './errors.ts'
export * from './ids.ts'
export * from './rank.ts'
export * from './service.ts'
export * from './transport.ts'
export * from './install-types.ts'
export * from './install-service.ts'
export * from './pack-installer.ts'
export * from './plugin-installer.ts'
export * from './approvals.ts'
export * from './tools.ts'
import './session-events.ts'
export * from './sources/evaluator.ts'
export * from './sources/images.ts'
export * from './sources/market.ts'
export * from './sources/packs.ts'
export * from './sources/registry.ts'
export * from './sources/skills.ts'

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Ranked index of installable and enableable capabilities. */
    capabilities: CapabilityCatalogService
    /** Plans and applies approved installs of catalog entries. */
    capabilityInstalls: CapabilityInstallService
  }
}

/** Cordis plugin name. */
export const name = 'capability-catalog'

const PLUGIN = '@moonweaveai/orsus-experimental-capability-catalog'

/** Services required before `ctx.capabilities` starts; every source mounts when its own service is present. */
export const inject: string[] = []

/** MCP registry source settings. */
export interface RegistryConfig {
  /** Registry base URL, `https` without credentials, query, or fragment. */
  url: string
  /** Server names that may enter the catalog, for example `io.github.owner/server`. */
  allow: string[]
  /** Servers requested per page, 1 to 100. */
  pageSize: number
  /** Most pages one read follows. */
  maxPages: number
  /** Largest accepted page body in bytes. */
  maxBytes: number
}

/** Publisher trust settings. */
export interface TrustConfig {
  /** Trust level per publisher name. */
  publishers: Record<string, TrustLevel>
  /** Level of a publisher that is not listed. */
  defaultLevel: TrustLevel
  /** Score contribution of each level, between 0 and 1, never rising from `official` down to `unknown`. */
  weights: Record<TrustLevel, number>
}

/** Relevance of each field a query token matches; between 0 and 1, never rising from `nameToken` down to `publisher`. */
export interface FieldWeightsConfig {
  /** The token is a whole token of the entry name. */
  nameToken: number
  /** The token occurs inside the entry name. */
  nameSubstring: number
  /** The token occurs in the description or cost notes. */
  description: number
  /** The token occurs in the publisher name. */
  publisher: number
}

/** Weights of the three parts of an entry's score and of each matched field. */
export interface RankingConfig {
  /** Weight of the text relevance. */
  relevance: number
  /** Weight of the evaluator verdict. */
  evaluator: number
  /** Weight of the publisher trust. */
  trust: number
  /** Relevance of each matched field. */
  fields: FieldWeightsConfig
}

/** `capability_find` settings. */
export interface FindConfig {
  /** Largest number of entries one search returns. */
  maxResults: number
}

/** `capability_request` settings. */
export interface InstallConfig {
  /** Whether a request may name the `deployment` scope; the owner's choice. */
  allowDeploymentScope: boolean
  /** Seconds one install may last before it is aborted. */
  timeoutSeconds: number
}

/** Deployment configuration of `@moonweaveai/orsus-experimental-capability-catalog`. */
export interface Config {
  /** Seconds between scheduled refreshes. */
  refreshIntervalSeconds: number
  /** Seconds one source read may last before the catalog aborts it. */
  sourceTimeoutSeconds: number
  /** MCP registry source; absent leaves the registry out of the catalog. */
  registry: RegistryConfig | undefined
  /** Absolute directories of domain pack packages. */
  packs: string[]
  /** Publisher trust. */
  trust: TrustConfig
  /** Ranking weights. */
  ranking: RankingConfig
  /** `capability_find` settings. */
  find: FindConfig
  /** `capability_request` settings. */
  install: InstallConfig
}

/** Config as written in `cordis.yml`; absent fields receive the defaults of {@link Config}. */
export type ConfigInput = Partial<Config>

const trustLevel = z.union([z.const('official'), z.const('verified'), z.const('listed'), z.const('unknown')])
const MAX_TIMER_SECONDS = Math.floor(MAX_CLOCK_DELAY_MS / 1000)
const DEFAULT_TRUST: TrustConfig = {
  publishers: { orsus: 'official', moonweaveai: 'official' },
  defaultLevel: 'unknown',
  weights: { official: 1, verified: 0.75, listed: 0.4, unknown: 0 },
}
const DEFAULT_FIELD_WEIGHTS: FieldWeightsConfig = { nameToken: 1, nameSubstring: 0.8, description: 0.5, publisher: 0.4 }
const DEFAULT_RANKING: RankingConfig = { relevance: 0.6, evaluator: 0.2, trust: 0.2, fields: DEFAULT_FIELD_WEIGHTS }
const DEFAULT_FIND: FindConfig = { maxResults: 10 }
const DEFAULT_INSTALL: InstallConfig = { allowDeploymentScope: false, timeoutSeconds: 600 }

/** Validated loader configuration schema. */
export const Config: z<ConfigInput, Config> = z.object({
  refreshIntervalSeconds: z.number().step(1).min(1).max(MAX_TIMER_SECONDS).default(3600),
  sourceTimeoutSeconds: z.number().step(1).min(1).max(MAX_TIMER_SECONDS).default(30),
  registry: z.union([
    z.object({
      url: z.string().min(1).required(),
      allow: z.array(z.string().min(1)).required(),
      pageSize: z.number().step(1).min(1).max(100).default(100),
      maxPages: z.number().step(1).min(1).max(10_000).default(50),
      maxBytes: z.number().step(1).min(1).max(268_435_456).default(4_194_304),
    }),
    z.const(undefined),
  ]),
  packs: z.array(z.string().min(1)).default([]),
  trust: z.object({
    publishers: z.dict(trustLevel).default(DEFAULT_TRUST.publishers),
    defaultLevel: trustLevel.default(DEFAULT_TRUST.defaultLevel),
    weights: z.object({
      official: z.number().min(0).max(1).default(1),
      verified: z.number().min(0).max(1).default(0.75),
      listed: z.number().min(0).max(1).default(0.4),
      unknown: z.number().min(0).max(1).default(0),
    }).default(DEFAULT_TRUST.weights),
  }).default(DEFAULT_TRUST),
  ranking: z.object({
    relevance: z.number().min(0).max(1).default(0.6),
    evaluator: z.number().min(0).max(1).default(0.2),
    trust: z.number().min(0).max(1).default(0.2),
    fields: z.object({
      nameToken: z.number().min(0).max(1).default(1),
      nameSubstring: z.number().min(0).max(1).default(0.8),
      description: z.number().min(0).max(1).default(0.5),
      publisher: z.number().min(0).max(1).default(0.4),
    }).default(DEFAULT_FIELD_WEIGHTS),
  }).default(DEFAULT_RANKING),
  find: z.object({ maxResults: z.number().step(1).min(1).max(100).default(10) }).default(DEFAULT_FIND),
  install: z.object({
    allowDeploymentScope: z.boolean().default(false),
    timeoutSeconds: z.number().step(1).min(1).max(MAX_TIMER_SECONDS).default(600),
  }).default(DEFAULT_INSTALL),
})

const KNOWN_CONFIG_KEYS: readonly string[] = ['refreshIntervalSeconds', 'sourceTimeoutSeconds', 'registry', 'packs', 'trust', 'ranking', 'find', 'install']

function fail(message: string): never {
  throw new Error(`capability-catalog: ${message}`)
}

const FIELD_ORDER = ['nameToken', 'nameSubstring', 'description', 'publisher'] as const

/** Fail when a weight is below the weight of the entry after it, so a weaker match never outranks a stronger one. */
function failIfRising<K extends string>(path: string, order: readonly K[], weights: Readonly<Record<K, number>>): void {
  for (const [position, higher] of order.slice(0, -1).entries()) {
    const lower = order[position + 1]
    if (lower !== undefined && weights[higher] < weights[lower]) fail(`\`${path}.${higher}\` must not be below \`${path}.${lower}\``)
  }
}

function validateRegistry(registry: RegistryConfig): void {
  let url: URL
  try {
    url = new URL(registry.url)
  } catch {
    // The URL constructor's message quotes the input; the failure states the rule instead.
    return fail('`registry.url` must be an absolute URL')
  }
  if (url.protocol !== 'https:') fail('`registry.url` must use https')
  if (url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '') {
    fail('`registry.url` must not carry credentials, a query, or a fragment')
  }
  if (registry.allow.length === 0) fail('`registry.allow` must list at least one server name; an empty allow list admits nothing')
  if (new Set(registry.allow).size !== registry.allow.length) fail('`registry.allow` repeats a server name')
  if (registry.allow.some(entry => entry !== entry.trim())) fail('`registry.allow` entries must not carry surrounding whitespace')
}

function validateConfigAtLoad(config: Config): void {
  const unknownKey = Object.keys(config).find(key => !KNOWN_CONFIG_KEYS.includes(key))
  if (unknownKey !== undefined) fail(`unknown config key "${unknownKey}"`)
  if (config.registry !== undefined) validateRegistry(config.registry)
  if (config.packs.some(directory => !isAbsolute(directory))) fail('`packs` entries must be absolute directories')
  if (new Set(config.packs).size !== config.packs.length) fail('`packs` repeats a directory')
  failIfRising('trust.weights', TRUST_LEVELS, config.trust.weights)
  if (Object.keys(config.trust.publishers).some(publisher => publisher.trim() === '')) fail('`trust.publishers` names must not be empty')
  const { relevance, evaluator, trust, fields } = config.ranking
  if (relevance + evaluator + trust <= 0) fail('`ranking` weights must not all be zero')
  failIfRising('ranking.fields', FIELD_ORDER, fields)
  if (FIELD_ORDER.every(field => fields[field] === 0)) fail('`ranking.fields` weights must not all be zero')
}

/** Same-process dependencies of a catalog plugin with a test clock or recorded transport. */
export interface CapabilityCatalogPluginOptions {
  /** Time source for timestamps, the refresh timer, and source timeouts. */
  readonly clock: Clock
  /** HTTP read behind the registry source. */
  readonly transport: RegistryTransport
}

/** Cordis plugin structure of the catalog. */
export interface CapabilityCatalogPlugin {
  readonly name: typeof name
  readonly inject: typeof inject
  readonly Config: typeof Config
  apply(ctx: Context, config: Config): void
}

/* jscpd:ignore-start -- each package declares its own Cordis plugin exports; sharing them would need a new cross-package dependency. */
/**
 * Build the catalog plugin over an explicit clock and registry transport. The module itself uses `systemClock` and `fetch`.
 * @param options - same-process dependencies.
 * @returns Cordis plugin object.
 */
export function createCapabilityCatalogPlugin(options: CapabilityCatalogPluginOptions): CapabilityCatalogPlugin {
  return {
    name,
    inject,
    Config,
    apply: (ctx, config) => { start(ctx, config, options) },
  }
}

/**
 * Validate the configuration and mount `ctx.capabilities` with the system clock and `fetch`.
 * @param ctx - Host Cordis context.
 * @param config - validated plugin configuration.
 * @throws Error when the configuration is invalid; nothing registers.
 */
export function apply(ctx: Context, config: Config): void {
  start(ctx, config, { clock: systemClock, transport: fetchTransport })
}
/* jscpd:ignore-end */

function start(ctx: Context, config: Config, options: CapabilityCatalogPluginOptions): void {
  validateConfigAtLoad(config)
  const catalog = new CapabilityCatalog(options.clock, {
    ranking: {
      weights: { relevance: config.ranking.relevance, evaluator: config.ranking.evaluator, trust: config.ranking.trust },
      fieldWeights: config.ranking.fields,
      publishers: config.trust.publishers,
      defaultLevel: config.trust.defaultLevel,
      levelWeights: config.trust.weights,
    },
    refreshIntervalMs: config.refreshIntervalSeconds * 1000,
    sourceTimeoutMs: config.sourceTimeoutSeconds * 1000,
  })
  const approvals = new ApprovalLedger()
  const installs = new CapabilityInstallations(
    catalog,
    { allowDeploymentScope: config.install.allowDeploymentScope, timeoutMs: config.install.timeoutSeconds * 1000 },
    options.clock,
    {
      presetOf: agent => ctx.get('agentPresets')?.composedPreset(agent.ctx),
      environmentOf: agent => ctx.get('environmentBindings')?.current(agent)?.data.environmentId,
      audit: async (data, approval) => {
        const stream = ctx.get('humanInbox')?.auditStream
        if (stream === undefined) return
        try {
          await stream.append({
            kind: 'capability-install', actor: { kind: 'human', principal: approval.approver.id },
            subject: data.entry, summary: `Installed ${data.kind} ${data.name} ${data.installedVersion} for scope ${data.scope}.`,
            detail: { scope: data.scope, approval: data.approval, publisher: data.publisher, digest: data.digest },
          }, { redact: true })
        } catch (error: unknown) {
          ctx.logger.warn('capability-catalog: the install audit record was not stored.', error)
        }
      },
    },
  )
  const pendingAudits = new Map<string, () => Promise<void>>()
  const auditKey = (sessionId: string, callId: string): string => `${sessionId}\0${callId}`
  const flushAudit = (sessionId: string, callId: string): void => {
    const key = auditKey(sessionId, callId)
    const run = pendingAudits.get(key)
    if (run === undefined) return
    pendingAudits.delete(key)
    void run()
  }
  const handles = [
    ctx.inject(['tools'], (scope) => {
      scope.effect(function* () {
        const find = createFindTool(catalog, config.find.maxResults)
        const request = createRequestTool({
          installs,
          approvals,
          installCommitted: (plan, agent, approval, signal) => installs.installCommitted(plan, agent, approval, signal),
          deferAudit: (sessionId, callId, audit) => { pendingAudits.set(auditKey(sessionId, callId), audit) },
        })
        yield scope.tools.register(find)
        yield scope.tools.attestEffect(find, { plugin: PLUGIN, effect: 'read' })
        yield scope.tools.register(request)
        yield scope.tools.attestEffect(request, { plugin: PLUGIN, effect: 'write' })
        yield registerRequestGate(scope, installs, approvals, flushAudit)
        yield scope.on('session/event', (session, event) => { approvals.observe(session.id, event) })
      }, 'capability-catalog.tools')
    }),
    ctx.inject(['pluginMarket'], (scope) => {
      scope.effect(() => catalog.registerSource(marketSource(scope.pluginMarket)), 'capability-catalog.plugin-market')
    }),
    ctx.inject(['skills'], (scope) => {
      scope.effect(() => catalog.registerSource(skillsSource(scope.skills)), 'capability-catalog.skills')
    }),
    ctx.inject(['environmentImages'], (scope) => {
      scope.effect(() => catalog.registerSource(imagesSource(scope.environmentImages)), 'capability-catalog.environment-images')
    }),
  ]
  ctx.effect(function* () {
    catalog.start()
    yield () => catalog.dispose()
    yield ctx.provide('capabilities', catalog)
    yield async () => {
      for (const run of pendingAudits.values()) void run()
      pendingAudits.clear()
      await installs.dispose()
      approvals.clear()
    }
    yield ctx.provide('capabilityInstalls', installs)
    const hasResidentSurface = (): boolean => (
      ctx.get('residents' as string) !== undefined
      || ctx.get('workspaceDomain' as string) !== undefined
    )
    const residentGrants = createResidentGrantBridge(ctx)
    const canonicalPorts = createCanonicalPorts(ctx, residentGrants)
    yield installs.registerDefaultInstaller(createPluginInstaller({
      manager: () => ctx.get('pluginManager'),
      presets: () => ctx.get('agentPresets'),
      resolveAgentSpace: (sessionId) => {
        const owner = residentGrants.resolveAgentSpace?.(sessionId)
        if (owner === undefined) {
          throw installFailure('CAPABILITY_SCOPE_DENIED', {
            en: `Agent-scoped plugin install requires an active resident owning session '${sessionId}'.`,
            zh: `智能体范围插件安装需要拥有会话 '${sessionId}' 的活跃常驻智能体。`,
          })
        }
        return owner
      },
      grantResidents: (targets, request, resolvedOwner) => {
        if (request.scope === 'agent') {
          if (resolvedOwner === undefined) {
            return Promise.reject(installFailure('CAPABILITY_SCOPE_DENIED', {
              en: `Granting agent-scoped plugin ${request.entry.name}@${request.entry.version} requires a pinned owning resident.`,
              zh: `授权智能体范围插件 ${request.entry.name}@${request.entry.version} 需要已固定的所属常驻智能体。`,
            }))
          }
          if (request.approver === undefined) {
            return Promise.reject(installFailure('CAPABILITY_APPROVAL_REQUIRED', {
              en: `Granting plugin ${request.entry.name}@${request.entry.version} requires an authenticated human approver.`,
              zh: `授权插件 ${request.entry.name}@${request.entry.version} 需要已验证的人类审批人身份。`,
            }))
          }
          return residentGrants.grantPlugins(targets, resolvedOwner.spaceId, {
            approverId: request.approver.id,
            residentId: resolvedOwner.residentId,
          })
        }
        if (!hasResidentSurface()) return Promise.resolve(undefined)
        if (request.approver === undefined) {
          return Promise.reject(installFailure('CAPABILITY_APPROVAL_REQUIRED', {
            en: `Granting plugin ${request.entry.name}@${request.entry.version} requires an authenticated human approver.`,
            zh: `授权插件 ${request.entry.name}@${request.entry.version} 需要已验证的人类审批人身份。`,
          }))
        }
        return residentGrants.grantPlugins(targets, undefined, { approverId: request.approver.id })
      },
    }))
    yield installs.registerDefaultInstaller(createPackInstaller({
      presets: () => ctx.get('agentPresets'),
      resolvePack: entry => resolveConfiguredPackOverlay(config.packs, entry.name, entry.digest),
    }))
    yield installs.registerDefaultInstaller(createMcpInstaller(canonicalPorts))
    yield installs.registerDefaultInstaller(createSkillInstaller(canonicalPorts))
    if (config.registry !== undefined) {
      yield catalog.registerSource(registrySource({ ...config.registry, transport: options.transport }))
    }
    if (config.packs.length > 0) {
      yield catalog.registerSource(packsSource(config.packs, benchEvaluator(() => ctx.get('bench'))))
    }
    yield () => {
      for (const handle of handles) void handle.dispose()
    }
  }, 'capability-catalog.service')
}

function createCanonicalPorts(
  ctx: Context,
  residentGrants: ReturnType<typeof createResidentGrantBridge>,
): CanonicalInstallerPorts {
  const readWorkspaceDomain = (): WorkspaceDomainInstallPort | undefined => {
    const raw: unknown = ctx.get('workspaceDomain' as string)
    if (typeof raw !== 'object' || raw === null || !('act' in raw) || typeof raw.act !== 'function') return undefined
    return raw as WorkspaceDomainInstallPort
  }
  const readConfigEditor = (): ConfigEditorPort | undefined => {
    const raw: unknown = ctx.get('configEditor' as string)
    if (typeof raw !== 'object' || raw === null || !('entries' in raw) || !('addEntry' in raw) || !('removeEntry' in raw)) return undefined
    return raw as ConfigEditorPort
  }
  const defaultSpaceId = (): string | undefined => {
    const raw: unknown = ctx.get('spaceRegistry' as string)
    if (typeof raw !== 'object' || raw === null || !('listSpaces' in raw) || typeof raw.listSpaces !== 'function') return undefined
    const spaces = (raw as { listSpaces(): readonly { readonly id: string; readonly deleted?: unknown }[] }).listSpaces()
    return spaces.find(space => space.deleted == null)?.id ?? spaces[0]?.id
  }
  const defaultApproverId = (): string | undefined => {
    const spaceId = defaultSpaceId()
    if (spaceId === undefined) return undefined
    const raw: unknown = ctx.get('spaceRegistry' as string)
    if (typeof raw !== 'object' || raw === null || !('listMembers' in raw) || typeof raw.listMembers !== 'function') return undefined
    const registry = raw as {
      listMembers(id: string): readonly { readonly principalId: string; readonly role: string; readonly status: string }[]
    }
    const members = registry.listMembers(spaceId)
    const active = members.filter(member => member.status === 'active')
    return active.find(member => member.role === 'owner')?.principalId
      ?? active.find(member => member.role === 'admin')?.principalId
  }
  return {
    workspaceDomain: readWorkspaceDomain,
    configEditor: readConfigEditor,
    skills: () => ctx.get('skills'),
    emitSkillReload: (changedPath?: string) => {
      ;(ctx as { emit(event: string, ...args: unknown[]): void }).emit('skill-filesystem/reload', changedPath)
    },
    defaultSpaceId,
    defaultApproverId,
    residentGrants: () => residentGrants,
  }
}

function resolveConfiguredPackOverlay(
  packDirs: readonly string[],
  packName: string,
  expectedDigest: string | undefined,
): ResolvedPackOverlay | undefined {
  if (expectedDigest === undefined) return undefined
  for (const directory of packDirs) {
    const pkgPath = join(directory, 'package.json')
    if (!existsSync(pkgPath)) continue
    try {
      const pkg: unknown = JSON.parse(readFileSync(pkgPath, 'utf8'))
      if (typeof pkg !== 'object' || pkg === null || !('name' in pkg) || pkg.name !== packName) continue
      const patchJsonPath = join(directory, 'cordis.patch.json')
      if (existsSync(patchJsonPath)) {
        const parsed: unknown = JSON.parse(readFileSync(patchJsonPath, 'utf8'))
        if (Array.isArray(parsed)) {
          return { digest: expectedDigest, rows: parsed as ResolvedPackOverlay['rows'] }
        }
      }
      return { digest: expectedDigest, rows: [] }
    } catch (_err) {
      // Unreadable or malformed pack directory is skipped cleanly.
    }
  }
  return undefined
}
