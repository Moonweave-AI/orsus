/** Current-profile plugin and bundle management over shared orsus plugin operations. */
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { readFile, realpath, rm } from 'node:fs/promises'
import { isAbsolute, join, relative } from 'node:path'
import { pathToFileURL } from 'node:url'
import { withFileLock, writeFileAtomic } from '@moonweaveai/orsus-atomic-write'
import { Context } from '@moonweaveai/cordis'
import type { EntryOptions } from '@moonweaveai/cordis-plugin-loader'
import type { PatchOptions } from '@moonweaveai/cordis-plugin-include'
import z from '@moonweaveai/schemastery'
import { TypertRemoteService, Remote } from '@moonweaveai/orsus-typert-protocol'
import { pluginEntryId, readPluginInventory } from '@moonweaveai/orsus-host-plugin-inventory'
import {
  readPluginMeta, readProfileManifest, resolveBundleDir, loadOverlayPatches, loadOptionalPatches, composeEntries,
  readProfilePatches, COVERED_BY_WORKSPACE_BUNDLES, OPTIONAL_BUNDLES, WORKSPACE_BUNDLES, bundlePatchPaths,
  evaluatePluginCompatibility, readProfileCompatibility, readProfileVersionExemptions,
  setProfileVersionExemption, PROFILE_COMPATIBILITY_FILENAME,
  OFFICIAL_ON_DEMAND_CATALOG, getOrsusRuntimeVersion, ResolutionRestartRequired,
} from '@moonweaveai/orsus-app-boot'
import type {} from '@moonweaveai/orsus-hmr'
import type { ProfileContext, ProfileManifest } from '@moonweaveai/orsus-app-boot'
import { bundleManifest, readProfileRegistry, registryArguments, runProfilePnpm, saveManifest, viewProfilePackage } from './operations.ts'
import { classifyInstallFailure } from './install-failure.ts'
import { hasInvalidSignature, importPublisherKeys, type PublisherKeys } from './signature.ts'
import { officialBundleInstallTarget } from './official-install-target.ts'
import { dependencySpec, InvalidInstallSpecError, parseInstallSpec, type ParsedInstallSpec } from './install-spec.ts'
import { attributeFailure, normalizeRegistry, NPMMIRROR_REGISTRY, registryPlan } from './registry.ts'
import { flatten, profilePatchRowIds, writePluginEnabled } from './patch.ts'
import { diffPermissions, parsePermissions } from '@moonweaveai/orsus-package-manifest'
import type { OrsusPermissionsManifest } from '@moonweaveai/orsus-package-manifest'
import { incompatiblePlugin, ManagementFailure } from './failure.ts'
import { approveBuilds, recordPendingBuilds } from './build-approval.ts'
import { checkGithubConnection } from './github-connection.ts'
import { lockedPinMatches, parsePin } from './pin.ts'
import type {
  BundleInfo, BundleRowInfo, ChangeResult, InspectOptions, InstallBundleOptions, ManagementError, PackageResult, PluginChange,
  PluginEntryId, PluginInfo, PluginInspectProblem, PluginInstallCancellation, PluginInstallProgress, PluginInstallRequestId,
  PluginRegistries, PluginSpecInspection, PluginToolInfo, PluginUpdateReview, Registry,
} from './types.ts'
export type * from './types.ts'
export { classifyInstallFailure, type InstallFailureFacts } from './install-failure.ts'
export {
  InvalidInstallSpecError,
  parseInstallSpec,
  parseInternetSource,
  type ParsedInstallSpec,
  type ParsedInternetSource,
  type PastedManifestKind,
  type RawFileUrlKind,
} from './install-spec.ts'
export {
  AGENT_PLUGINS_HOOK_EVENTS,
  AGENT_PLUGINS_HOOKS_SCHEMA,
  AGENT_PLUGINS_MCP_SCHEMA,
  AGENT_PLUGINS_PLUGIN_SCHEMA,
  AGENT_PLUGINS_VERSION,
  activateAgentPlugin,
  agentPluginDisplayName,
  computeAgentPluginDigest,
  expandPluginPlaceholders,
  isValidAgentPluginName,
  loadAgentPlugin,
  mergeAgentPluginMcpHeaders,
  readAgentPluginPointer,
  rollbackAgentPlugin,
  setAgentPluginEnabled,
  stageAndActivateAgentPlugin,
  uninstallAgentPlugin,
  validateAgentPluginManifest,
  type ActivatedAgentPlugin,
  type AgentPluginActivationHooks,
  type AgentPluginAuthor,
  type AgentPluginDiagnostic,
  type AgentPluginDiagnosticScope,
  type AgentPluginHookEvent,
  type AgentPluginHookHandler,
  type AgentPluginLoadResult,
  type AgentPluginManifest,
  type AgentPluginMcpServer,
  type AgentPluginMcpTransport,
  type AgentPluginPointer,
  type AgentPluginRemoteMcpServer,
  type AgentPluginSkillEntry,
  type AgentPluginStdioMcpServer,
  type LoadAgentPluginOptions,
  type LoadedAgentPlugin,
  type RollbackAgentPluginResult,
  type SetAgentPluginEnabledResult,
  type StageAgentPluginOptions,
  type StageAgentPluginResult,
  type UninstallAgentPluginOptions,
  type UninstallAgentPluginResult,
} from './agent-plugin.ts'

/** The pnpm executable, registries, and limits for diagnostics, lookups and connection checks. */
export interface Config {
  /** The pnpm executable name or path; resolved through `PATH` like the `orsus plugin` command. */
  pnpmCommand?: string
  /** Maximum retained package-operation diagnostic bytes. */
  outputBytes?: number
  /** Maximum time to wait for another process's profile package operation. */
  lockWaitMs?: number
  /** Bound on one registry lookup an inspection runs, in milliseconds. */
  inspectTimeoutMs?: number
  /** Maximum duration of the GitHub repository connection check before installation, in milliseconds. */
  githubConnectionTimeoutMs?: number
  /** Maximum time one captured package run may print nothing before the manager terminates it, in milliseconds. */
  idleTimeoutMs?: number
  /** The registry lookups and installations ask first, as an http(s) URL; absent, the one pnpm's own configuration names. */
  registry?: string
  /**
   * Registries asked in turn, as http(s) URLs, while the one before is unreachable or holds no copy of the package.
   * A registry outside this set and `registry` is asked alone, and so is the one pnpm's own configuration names
   * unless that is npm's own registry or one of these.
   */
  fallbackRegistries?: string[]
  /** Trusted publishers: id to the base64 SPKI DER ed25519 public key that verifies their permission signatures. */
  publishers?: Record<string, string>
}

/** An http(s) URL, as pnpm's `--registry` takes it. */
const REGISTRY_URL = /^https?:\/\/\S+$/

const protectedModules = new Set([
  '@moonweaveai/orsus-plugin-manager', '@moonweaveai/cordis-plugin-loader',
  '@moonweaveai/cordis-plugin-include', '@moonweaveai/orsus-api-gateway',
  '@moonweaveai/orsus-host-webserver', '@moonweaveai/orsus-client-modules',
  '@moonweaveai/orsus-client-ui-plugin-manager',
  '@moonweaveai/orsus-host-plugin-inventory', '@moonweaveai/orsus-typert-registry',
  '@moonweaveai/orsus-api-remotes', '@moonweaveai/orsus-api-remote-access',
  '@moonweaveai/cordis-plugin-timer', '@moonweaveai/orsus-client-connection',
  '@moonweaveai/orsus-host-frontend-static', '@moonweaveai/orsus-tools',
  '@moonweaveai/orsus-hmr',
])

/** The profile files an installation writes and a failed or cancelled one restores. */
const RESTORED_FILES = ['package.json', 'pnpm-lock.yaml'] as const

/** pnpm's colour escapes, which a JSON answer may be wrapped in. */
const ANSI_SEQUENCE = /\x1b\[[0-9;]*m/g

/** Preserve the exact observed diagnostic, including non-Error failures. */
function messageOf(error: unknown): string { return error instanceof Error ? error.message : String(error) }

/** An expected refusal keeps its code; anything else becomes an operation error carrying its exact diagnostic. */
function managementError(error: unknown): ManagementError {
  if (!(error instanceof ManagementFailure)) return { code: 'operation-error', diagnostic: messageOf(error) }
  return { code: error.code, ...error.incompatible === undefined ? {} : { incompatible: error.incompatible } }
}

/** The caller stopped an installation; its files are restored before this is thrown. */
class InstallCancelledError extends Error {
  constructor() {
    super('Installation cancelled')
    this.name = 'InstallCancelledError'
  }
}

/** One installation the manager owns until its call settles. */
interface InstallControl {
  readonly abort: AbortController
  /** `applying` once pnpm has exited and the bundle is being selected and loaded, which cannot be stopped. */
  phase: 'installing' | 'applying'
  /** The active install's result, shared with clients recovering a lost response. */
  result: Promise<ChangeResult | null>
}

/** A manifest field that is a string, when the manifest carries one. */
function stringField(manifest: object, field: string): string | undefined {
  const value = (manifest as Record<string, unknown>)[field]
  return typeof value === 'string' ? value : undefined
}

/** The fields of the orsus installation's own manifest the manager reads. */
interface InstallationManifest {
  dependencies?: Record<string, string>
}

/** What a package manifest says about the package: identity, one-liner, and whether it is a bundle. */
function inspectionOf(kind: 'registry' | 'path', manifest: object, registry: Registry): Extract<PluginSpecInspection, { status: 'accepted' }> {
  const meta = (manifest as { orsus?: unknown; dsh?: unknown }).orsus ?? (manifest as { dsh?: unknown }).dsh
  const declared = typeof meta === 'object' && meta !== null ? meta as { bundle?: unknown } : undefined
  const bundle = declared !== undefined && typeof declared.bundle === 'object' && declared.bundle !== null
  const name = stringField(manifest, 'name')
  const version = stringField(manifest, 'version')
  const description = stringField(manifest, 'description')
  const declaredPermissions = (declared as { permissions?: unknown } | undefined)?.permissions
  const permissions = permissionsOf(declaredPermissions)
  return {
    status: 'accepted', kind, bundle, registry,
    ...permissions.permissions === undefined ? {} : { permissions: permissions.permissions },
    ...permissions.problem === undefined ? {} : { permissionsProblem: permissions.problem },
    ...name === undefined ? {} : { name },
    ...version === undefined ? {} : { version },
    ...description === undefined || description === '' ? {} : { description },
  }
}

/** The valid permissions a manifest declares, or why the declaration is unreadable; no declaration is neither. */
function permissionsOf(value: unknown): { permissions?: OrsusPermissionsManifest; problem?: string } {
  if (value === undefined) return {}
  try {
    return { permissions: parsePermissions(value) }
  } catch (error) {
    return { problem: messageOf(error) }
  }
}

function refused(problem: PluginInspectProblem, reason: string): PluginSpecInspection {
  return { status: 'refused', problem, reason }
}

/** The refusal `pnpm view --json` prints on stdout, `{ error: { code, message } }`, as one log line; empty for anything else. */
function printedError(printed: string): string {
  let parsed: unknown
  try { parsed = JSON.parse(printed || 'null') }
  catch { return '' /* not JSON: nothing pnpm printed as a refusal */ }
  const error = typeof parsed === 'object' && parsed !== null ? (parsed as { error?: unknown }).error : undefined
  if (typeof error !== 'object' || error === null) return ''
  const { code, message } = error as { code?: unknown; message?: unknown }
  return [code, message].filter((part): part is string => typeof part === 'string').join('  ')
}

/** What applying the saved profile reports into a change result. */
type Reload = Pick<ChangeResult, 'warnings' | 'restartReason'>

/** The bundles a profile manifest selects. */
function bundleSelection(manifest: ProfileManifest): readonly string[] {
  return (manifest.orsus ?? manifest.dsh)?.profile?.bundles ?? []
}

/**
 * The package an installation spec names before pnpm runs: a registry name, a local directory's manifest name, or the
 * dependency saved with this git or tarball spec, compared as the plugin list shows saved specs.
 * @param spec The installation spec.
 * @param dependencies The profile's saved dependencies.
 * @param profileDir The profile directory saved local paths are relative to.
 * @returns The package name, or `undefined` when only the installation tells it.
 */
function specPackageName(spec: string, dependencies: Readonly<Record<string, string>>, profileDir: string): string | undefined {
  const parsed = parsedForRegistry(spec)
  if (parsed.kind === 'registry') return parsed.name
  if (parsed.kind === 'path') return packageName(parsed.path)
  const specs = parsed.kind === 'tarball' && parsed.path !== undefined ? [spec, `file:${parsed.path}`] : [spec]
  return Object.entries(dependencies).find(([dependency, saved]) => specs.includes(dependencySpec(dependency, saved, profileDir)))?.[0]
}

/** The package name a local directory declares, or `undefined` without a readable manifest. */
function packageName(dir: string): string | undefined {
  try {
    return readProfileManifest('orsus', dir).name
  } catch (_error) {
    // pnpm reports the unreadable directory itself.
    return undefined
  }
}

/** The spec's form, for deciding whether a failed attempt was the registry's; a form the parser refuses has no host of its own. */
function parsedForRegistry(spec: string): ParsedInstallSpec {
  try {
    return parseInstallSpec(spec)
  } catch (error) {
    /* v8 ignore next -- parseInstallSpec throws nothing but its own refusal */
    if (!(error instanceof InvalidInstallSpecError)) throw error
    return { kind: 'registry', spec, name: spec }
  }
}

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Persistent management of the current profile's composition and packages. */
    pluginManager: PluginManager
  }
}

/** Manage profile files and apply their declared reload lifecycle. */
export class PluginManager extends TypertRemoteService {
  static inject = ['loader', 'profileContext']
  static Config: z<Config> = z.object({
    pnpmCommand: z.string().default('pnpm'),
    outputBytes: z.number().step(1).min(1).default(16384),
    lockWaitMs: z.number().step(1).min(0).default(120000),
    inspectTimeoutMs: z.number().step(1).min(1000).default(20000),
    githubConnectionTimeoutMs: z.number().step(1).min(1000).default(5000),
    idleTimeoutMs: z.number().step(1).min(1000).default(600000),
    registry: z.string().pattern(REGISTRY_URL),
    fallbackRegistries: z.array(z.string().pattern(REGISTRY_URL)).default([NPMMIRROR_REGISTRY]),
    publishers: z.dict(z.string().pattern(/^[A-Za-z0-9+/]+={0,2}$/u)).default({}),
  })
  /** Management bundles remain protected if their files become unreadable. */
  private readonly managementBundles = new Set<string>()
  /**
   * The registry each package was last installed from by this manager in this process. pnpm verifies lockfile tarball
   * URLs against its default registry unless they belong to a named registry, so a later removal names it again.
   */
  private readonly installedFrom = new Map<string, Registry>()
  private readonly ownerEntryId: string | undefined
  private readonly packageOperations = new Set<Promise<unknown>>()
  private readonly profile: ProfileContext
  private readonly outputBytes: number
  private readonly lockWaitMs: number
  private readonly inspectTimeoutMs: number
  private readonly githubConnectionTimeoutMs: number
  private readonly idleTimeoutMs: number
  private readonly pnpmCommand: string
  private readonly configuredRegistries: Omit<PluginRegistries, 'resolved'>
  private readonly ownerContext: Context
  private readonly publishers: PublisherKeys
  private readonly abort = new AbortController()
  /** Installations by request id, from their call until it settles. */
  private readonly installs = new Map<PluginInstallRequestId, InstallControl>()
  /** Stat-guarded cache of parsed installation manifest. */
  private installationCache: { readonly stamp: string; readonly value: InstallationManifest } | undefined
  /** Stat-guarded cache of each bundle's declared insert rows and override ids. */
  private readonly bundlePatchCache = new Map<string, {
    readonly stamp: string
    readonly declared: readonly { readonly rowId: string; readonly moduleName: string }[]
    readonly overrides: readonly string[]
  }>()
  /** Stat-guarded cache of each bundle's flattened entry rows. */
  private readonly bundleAllRowsCache = new Map<string, {
    readonly stamp: string
    readonly rows: readonly EntryOptions[]
  }>()
  /** Stat-guarded cache of the profile's composed flattened rows for `listPlugins()`. */
  private profileRowsCache: { readonly stamp: string; readonly rows: readonly EntryOptions[] } | undefined

  constructor(ctx: Context, config: Config) {
    super(ctx, 'pluginManager')
    this.ownerEntryId = ctx.fiber.entry?.id
    this.ownerContext = ctx
    this.profile = ctx.profileContext
    for (const name of this.profile.startedBundles) this.protectsManager(name)
    this.outputBytes = (config as Required<Config>).outputBytes
    this.lockWaitMs = (config as Required<Config>).lockWaitMs
    this.inspectTimeoutMs = (config as Required<Config>).inspectTimeoutMs
    this.githubConnectionTimeoutMs = (config as Required<Config>).githubConnectionTimeoutMs
    this.idleTimeoutMs = (config as Required<Config>).idleTimeoutMs
    this.pnpmCommand = (config as Required<Config>).pnpmCommand
    this.publishers = importPublisherKeys((config as Required<Config>).publishers)
    this.configuredRegistries = {
      registry: config.registry === undefined ? null : normalizeRegistry(config.registry),
      fallbackRegistries: (config as Required<Config>).fallbackRegistries.map(normalizeRegistry),
    }
    ctx.effect(() => async () => {
      this.abort.abort()
      await Promise.allSettled([...this.packageOperations])
    }, 'plugin-manager: package cancellation')
  }

  /** Read exact plugin-version exemptions saved in this profile.
   * @returns Accepted package-name@version keys with the runtime versions they may run on, and any
   * record or file problem the reader rejected, which the caller reports instead of failing.
   */
  @Remote
  listVersionExemptions(): { exemptions: Record<string, string[]>; warnings: string[] } {
    const { exemptions, warnings } = readProfileCompatibility(this.profile.dir)
    return { exemptions, warnings }
  }

  /** Grant or revoke one exact plugin/runtime exemption and reevaluate live plugins.
   * @param packageVersion Exact manifest package name followed by @ and its version; never an installation spec or alias.
   * @param runtimeVersion Exact current Orsus version for grants; revocation may name a previous runtime.
   * @param enabled Whether to grant rather than revoke the exemption.
   * @param acceptRisk Required true for grants after the user accepts possible crashes and data loss.
   * @returns Saved and runtime outcomes. Startup-only profiles require restart.
   */
  @Remote
  setVersionExemption(packageVersion: string, runtimeVersion: string, enabled: boolean, acceptRisk?: boolean): Promise<ChangeResult> {
    return this.change(result => this.configure(async () => {
      await setProfileVersionExemption(this.profile.dir, packageVersion, runtimeVersion, enabled, acceptRisk === true)
      Object.assign(result, await this.reload())
    }), { stage: 'enable', target: packageVersion, enabled }, 'bundle')
  }

  /** Read current plugins, including why a row cannot be changed through the profile patch.
   * @returns Current runtime entries with persistent patch targets.
   */
  @Remote
  async listPlugins(): Promise<PluginInfo[]> {
    const rows = this.cachedProfileRows()
    const snapshot = await readPluginInventory(this.ctx)
    const loaderById = new Map([...this.ctx.loader.entries()].map(row => [row.id, row]))
    const rowsById = new Map<string, EntryOptions[]>()
    for (const row of rows) {
      if (typeof row.id !== 'string') continue
      const bucket = rowsById.get(row.id)
      if (bucket === undefined) rowsById.set(row.id, [row])
      else bucket.push(row)
    }
    return snapshot.entries.map((entry) => {
      const actual = loaderById.get(entry.entryId)
      const services = entry.fiberPhase === 'active' && actual?.fiber !== undefined
        ? { serviceAccess: Object.keys(actual.fiber.inject).sort() } : {}
      const actualOptionId = actual?.options.id
      const candidates = typeof actualOptionId === 'string' ? (rowsById.get(actualOptionId) ?? []) : []
      const candidate = candidates[0]
      if (protectedModules.has(entry.moduleName) || entry.entryId === this.ownerEntryId) {
        return { ...entry, ...services, readOnlyReason: 'management-required' as const }
      }
      if (candidate === undefined || candidates.length > 1 || candidate.name !== entry.moduleName
        || actual?.parent.tree.ctx.fiber.entry?.id !== 'include') {
        return { ...entry, ...services, readOnlyReason: 'unaddressable' as const }
      }
      return { ...entry, ...services, patchId: candidate.id }
    })
  }

  /** Read installed, installation-provided, and offline Official catalog bundles, plus selected non-bundle names.
   * A dependency without a bundle patch is listed, as a `not-bundle` problem, only while it is selected.
   * @returns Package versions, manifest descriptions, the installable spec of profile dependencies, rows, optional
   * display metadata, activation selections, whether the installation offers the bundle, and removal availability.
   */
  @Remote
  listBundles(): Promise<BundleInfo[]> {
    const manifest = readProfileManifest('orsus', this.profile.dir)
    const exemptions = readProfileVersionExemptions(this.profile.dir)
    const selected = bundleSelection(manifest)
    const recorded = manifest.dependencies ?? {}
    const dependencies = Object.keys(recorded)
    const installation = this.cachedInstallationManifest()
    const catalog = new Map(OFFICIAL_ON_DEMAND_CATALOG.map(entry => [entry.packageName, entry]))
    // The workspace layer already runs these; the profile drops an earlier selection of them at its next start.
    const covered = WORKSPACE_BUNDLES.every(name => selected.includes(name)) ? COVERED_BY_WORKSPACE_BUNDLES : new Set<string>()
    const names = [...new Set([...selected, ...dependencies, ...Object.keys(installation.dependencies ?? {}), ...catalog.keys()])]
      .filter(name => !covered.has(name))
    const live = new Map<string, { entryId: PluginEntryId; baseUrl: string | undefined }>()
    for (const entry of this.ctx.loader.entries()) {
      /* v8 ignore next -- the Loader gives every entry an id before it is listed */
      if (typeof entry.options.id === 'string') live.set(entry.options.id, {
        entryId: pluginEntryId(entry.id), baseUrl: entry.parent.tree.ctx.baseUrl,
      })
    }
    const profileOverrideSet = new Set((loadOptionalPatches('orsus', this.profile.patchPath) ?? [])
      .flatMap(item => item.insert === undefined && typeof item.id === 'string' ? [item.id] : []))
    const bundles: BundleInfo[] = []
    const runtimeVersion = getOrsusRuntimeVersion()
    for (const name of names) {
      const installed = dependencies.includes(name)
      const optional = OPTIONAL_BUNDLES.includes(name)
      const enabled = selected.includes(name)
      const shipped = Object.hasOwn(installation.dependencies ?? {}, name)
      const offered = catalog.get(name)
      const official = optional || offered !== undefined
      let target: Pick<BundleInfo, 'installTarget'> = {}
      let targetError: ManagementError | undefined
      if (offered !== undefined) {
        try { target = { installTarget: officialBundleInstallTarget(name, this.profile.installAnchor, runtimeVersion) } }
        catch (error) { targetError = managementError(error) }
      }
      const catalogMeta = offered === undefined ? {} : { meta: offered.meta }
      if (offered !== undefined && !installed && !shipped) {
        bundles.push({ name, official, availability: 'missing', ...catalogMeta, ...target, enabled, installed, optional,
          removable: enabled, rows: [], overrides: [], profileOverrides: [],
          ...targetError !== undefined ? { error: targetError } : enabled ? { error: { code: 'not-bundle' } } : {} })
        continue
      }
      // Installation-owned copies remain protected even if a profile also declares their names.
      const owned = installed && !shipped
      const removable = owned || (enabled && !installed && !shipped)
      const sourceOf = (packageName?: string): { source?: string } =>
        owned ? { source: dependencySpec(name, recorded[name] as string, this.profile.dir, packageName) } : {}
      const readOnlyReason = this.protectsManager(name) ? 'management-required' as const : undefined
      let availability: BundleInfo['availability'] = 'missing'
      let version: string | undefined
      try {
        const info = bundleManifest(name, this.profile.dir, this.profile.installAnchor)
        availability = shipped ? 'installation' : 'profile'
        if (info === undefined) {
          if (enabled || offered !== undefined) bundles.push({ name, official, availability, ...catalogMeta, ...target,
            ...sourceOf(), enabled, installed, optional, removable: removable && readOnlyReason === undefined,
            ...(readOnlyReason === undefined ? {} : { readOnlyReason }), error: targetError ?? { code: 'not-bundle' }, rows: [], overrides: [], profileOverrides: [] })
          continue
        }
        version = info.version
        const compatibility = evaluatePluginCompatibility(info, exemptions)
        if (compatibility !== undefined && !compatibility.exempted) throw new ManagementFailure('incompatible-version', [incompatiblePlugin(compatibility)])
        const dir = resolveBundleDir('orsus', name, this.profile.installAnchor, this.profile.dir)
        const meta = offered?.meta ?? readPluginMeta(info.name ?? name, pathToFileURL(join(dir, 'package.json')).href)
        const declaredPermissions = permissionsOf((info.orsus ?? info.dsh)?.permissions).permissions
        bundles.push({ name, official, availability, ...target, ...(version === undefined ? {} : { version }),
          ...(info.description === undefined || info.description === '' ? {} : { description: info.description }),
          ...meta === undefined ? {} : { meta },
          ...sourceOf(info.name), enabled, installed, optional, removable: removable && readOnlyReason === undefined,
          ...(readOnlyReason === undefined ? {} : { readOnlyReason }),
          ...this.declaredRows(name, info, live, profileOverrideSet),
          ...declaredPermissions === undefined ? {} : { permissions: declaredPermissions },
          ...targetError === undefined ? {} : { error: targetError } })
      } catch (error) {
        if (enabled || installed || optional || offered !== undefined) {
          bundles.push({ name, official, availability, ...catalogMeta, ...target, ...(version === undefined ? {} : { version }),
            ...sourceOf(), enabled, installed, optional, removable: removable && readOnlyReason === undefined,
            ...(readOnlyReason === undefined ? {} : { readOnlyReason }),
            error: targetError ?? managementError(error), rows: [], overrides: [], profileOverrides: [] })
        }
      }
    }
    return Promise.resolve(bundles)
  }

  /**
   * List the tools plugins register, with the effect each plugin attested, so a plugin's capabilities can be shown
   * beside its switch. Reads the tool registry; plugins whose tools are scoped to one agent are not listed.
   * @returns one row per globally visible tool, in registration order; empty without the tool registry.
   */
  @Remote
  listPluginTools(): PluginToolInfo[] {
    const tools = this.ctx.get('tools')
    if (tools === undefined) return []
    return tools.schemas().flatMap(({ name, description }) => {
      const definition = tools.get(name)
      /* v8 ignore next -- schemas() lists only visible definitions */
      if (definition === undefined) return []
      const attested = tools.attestedEffect(definition)
      return [attested === undefined
        ? { name, description, effect: 'unattested' as const }
        : { plugin: attested.plugin, name, description, effect: attested.effect }]
    })
  }

  /**
   * Compare an installed bundle's declared permissions with those of an update target, before anything installs.
   * @param spec - the target spec, as `inspect` accepts it; it must name the installed package.
   * @param options - the registry asked first.
   * @param signal - ends a registry lookup early.
   * @returns the permission differences, or why the target could not be read or is not an update of an installed bundle.
   */
  @Remote
  async reviewUpdate(spec: string, options?: InspectOptions, signal?: AbortSignal): Promise<PluginUpdateReview> {
    const target = await this.inspect(spec, { ...options, update: true }, signal)
    if (target.status === 'refused') return { status: 'refused', reason: target.reason, problem: target.problem }
    if (target.name === undefined) return { status: 'refused', reason: 'the spec names no package before it is fetched' }
    const info = (await this.listBundles()).find(bundle => bundle.name === target.name && bundle.installed)
    if (info === undefined) return { status: 'refused', reason: `${target.name} is not an installed bundle` }
    const installedManifest = bundleManifest(info.name, this.profile.dir, this.profile.installAnchor)
    const installed = permissionsOf((installedManifest?.orsus ?? installedManifest?.dsh)?.permissions)
    const problems = [
      ...installed.problem === undefined ? [] : [`installed: ${installed.problem}`],
      ...target.permissionsProblem === undefined ? [] : [`target: ${target.permissionsProblem}`],
    ]
    return {
      status: 'reviewed', name: target.name,
      installed: {
        ...info.version === undefined ? {} : { version: info.version },
        ...installed.permissions === undefined ? {} : { permissions: installed.permissions },
      },
      target: {
        ...target.version === undefined ? {} : { version: target.version },
        ...target.permissions === undefined ? {} : { permissions: target.permissions },
      },
      diff: diffPermissions(installed.permissions, target.permissions), problems,
    }
  }

  /** Read the registries this manager asks: the configured first one, its fallbacks in order, and what pnpm's own configuration names.
   * @returns The registries in pnpm's comparison form; null is the one pnpm's own configuration names, `resolved` as pnpm reads it now.
   */
  @Remote
  async registries(): Promise<PluginRegistries> {
    return {
      ...this.configuredRegistries, fallbackRegistries: [...this.configuredRegistries.fallbackRegistries],
      resolved: await readProfileRegistry(this.profile.dir, {
        ...this.profile.packageManager ?? { command: this.pnpmCommand }, timeoutMs: this.inspectTimeoutMs,
      }),
    }
  }

  /** Read what a spec names before installing it.
   * @param spec One package spec: a registry name, an absolute path, a git address, or a tarball.
   * @param options The registry asked first.
   * @param signal Ends a registry lookup early.
   * @returns The package the spec names, or why it is refused.
   */
  @Remote
  async inspect(spec: string, options?: InspectOptions, signal?: AbortSignal): Promise<PluginSpecInspection> {
    let parsed
    try {
      parsed = parseInstallSpec(spec)
    } catch (error) {
      /* v8 ignore next 2 -- parseInstallSpec throws nothing but its own refusal */
      if (!(error instanceof InvalidInstallSpecError)) throw error
      return refused('invalid-spec', error.reason)
    }
    const manifest = readProfileManifest('orsus', this.profile.dir)
    const installation = JSON.parse(readFileSync(this.profile.installAnchor, 'utf8')) as InstallationManifest
    const known = new Set([
      ...bundleSelection(manifest), ...Object.keys(manifest.dependencies ?? {}), ...Object.keys(installation.dependencies ?? {}),
    ])
    const plan = registryPlan(options?.registry, await this.registries())
    const registry = plan[0] as Registry
    switch (parsed.kind) {
      case 'git': return { status: 'accepted', kind: 'git', bundle: null, registry, host: parsed.host }
      case 'tarball':
        if (parsed.path !== undefined && !existsSync(parsed.path)) return refused('not-a-package', 'the tarball does not exist')
        return { status: 'accepted', kind: 'tarball', bundle: null, registry, ...parsed.host === undefined ? {} : { host: parsed.host } }
      case 'path': {
        if (!existsSync(parsed.path)) return refused('not-a-package', 'the path does not exist')
        let read: object
        try {
          const rootReal = await realpath(parsed.path)
          const pkgReal = await realpath(join(parsed.path, 'package.json'))
          const rel = relative(rootReal, pkgReal)
          if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) {
            return refused('not-a-package', 'package.json escapes the package directory')
          }
          read = JSON.parse(await readFile(pkgReal, 'utf8')) as object
        } catch (error) {
          return refused('not-a-package', `no readable package.json at the path: ${messageOf(error)}`)
        }
        if (hasInvalidSignature(read, this.publishers)) return refused('invalid-signature', 'the declared permissions do not match the publisher signature')
        const inspection = inspectionOf('path', read, registry)
        if (inspection.name === undefined) return refused('not-a-package', 'the package.json names no package')
        if (known.has(inspection.name) && options?.update !== true) return refused('already-installed', `${inspection.name} is already installed`)
        if (!inspection.bundle) return refused('not-a-bundle', `${inspection.name} declares no orsus.bundle`)
        return inspection
      }
      case 'registry': {
        if (known.has(parsed.name) && options?.update !== true) return refused('already-installed', `${parsed.name} is already installed`)
        const registries: Registry[] = []
        const refusedBy = (problem: PluginInspectProblem, reason: string): PluginSpecInspection =>
          ({ status: 'refused', problem, reason, registries })
        for (const current of plan) {
          registries.push(current)
          const view = await viewProfilePackage(this.profile.dir, spec.trim(), {
            ...this.profile.packageManager ?? { command: this.pnpmCommand },
            timeoutMs: this.inspectTimeoutMs, ...signal === undefined ? {} : { signal }, registry: current,
          })
          const printed = view.stdout.replace(ANSI_SEQUENCE, '').trim()
          if (view.exitCode !== 0 || view.cause !== undefined || view.timedOut) {
            // pnpm prints a refusal as `{ error: { code, message } }` on stdout, with nothing on stderr.
            const log = [view.stderr.trim(), printedError(printed), view.cause === undefined ? '' : messageOf(view.cause)].filter(Boolean).join('\n')
            const kind = classifyInstallFailure({ log, timedOut: view.timedOut, ...view.cause === undefined ? {} : { cause: view.cause } })
            // A lookup the caller dropped is not carried to the next registry.
            if (registries.length < plan.length && signal?.aborted !== true && attributeFailure(kind, log, parsed) === 'registry') continue
            const reason = view.timedOut ? `pnpm view timed out after ${String(this.inspectTimeoutMs)}ms` : log || printed || `pnpm view exited with ${String(view.exitCode)}`
            if (kind === 'not-found' || kind === 'no-matching-version') return refusedBy('not-found', reason)
            if (kind === 'network' || kind === 'timeout') return refusedBy('network', reason)
            return refusedBy('unknown', reason)
          }
          let answer: unknown
          try {
            answer = JSON.parse(printed || 'null')
          } catch (error) {
            return refusedBy('unknown', `unreadable pnpm view output: ${messageOf(error)}`)
          }
          // A range answers one object per matching version, oldest first.
          const latest: unknown = Array.isArray(answer) ? answer.at(-1) : answer
          if (typeof latest !== 'object' || latest === null) return refusedBy('unknown', 'pnpm view answered no package')
          if (hasInvalidSignature(latest, this.publishers)) return refusedBy('invalid-signature', 'the declared permissions do not match the publisher signature')
          const inspection = inspectionOf('registry', latest, current)
          const named = inspection.name === undefined ? { ...inspection, name: parsed.name } : inspection
          if (!named.bundle) return refusedBy('not-a-bundle', `${named.name} declares no orsus.bundle`)
          return named
        }
        /* v8 ignore next -- the plan is never empty: every attempt returns or continues to the next */
        throw new Error('no registry was asked')
      }
    }
  }

  /** Persist a plugin entry's desired enablement and apply it on live profiles.
   * @param id Loader entry identity returned by listPlugins.
   * @param enabled Whether the plugin should run.
   * @returns Saved and runtime outcomes, including higher-priority overrides.
   */
  @Remote
  setPluginEnabled(id: PluginEntryId, enabled: boolean): Promise<ChangeResult> {
    return this.change(result => this.configure(async () => {
      const row = (await this.listPlugins()).find(item => item.entryId === id)
      if (row === undefined) throw new ManagementFailure('unknown-plugin')
      if (row.readOnlyReason !== undefined) throw new ManagementFailure(row.readOnlyReason)
      await writePluginEnabled(this.profile, row.patchId, row.moduleName, enabled)
      Object.assign(result, await this.reload(enabled ? [row.patchId] : []))
      const current = (await this.listPlugins()).find(item => item.entryId === id)
      return current?.enabled !== enabled && this.ownerContext.get('hmr') !== undefined ? 'overridden' : undefined
    }), { stage: 'enable', target: id, enabled }, 'plugin')
  }

  /** Select or remove a bundle layer while retaining installed dependencies.
   * @param name Bundle package name.
   * @param enabled Whether the bundle contributes its patch layer.
   * @returns Persisted and runtime outcomes.
   */
  @Remote
  setBundleEnabled(name: string, enabled: boolean): Promise<ChangeResult> {
    return this.change(result => this.configure(async () => {
      await this.selectBundle(name, enabled)
      Object.assign(result, enabled ? await this.publishAndReload(this.bundleRows(name).map(row => row.id)) : await this.reload())
    }), { stage: 'enable', target: name, enabled }, 'bundle')
  }

  /**
   * Install a package using the same pnpm implementation as orsus plugin. GitHub
   * repositories get a connection check bounded by githubConnectionTimeoutMs before pnpm starts;
   * only network failures or timeouts stop installation, while pnpm owns authentication and transport fallback. A run
   * that fails, is cancelled, or adds a package without a bundle patch restores
   * `package.json` and `pnpm-lock.yaml` as they were; downloaded files can stay.
   * @param spec One package spec, including local paths relative to the invocation directory.
   * @param options Whether to activate the installed bundle (defaults to true), the request id a cancellation names,
   * the pending build scripts to allow, whether to save an exact dependency, the registry asked first, and the
   * content pin the installed package must match before it is selected.
   * @returns Package-manager diagnostics, the registries asked, and the observed activation outcome.
   */
  @Remote
  installBundle(spec: string, options?: InstallBundleOptions): Promise<ChangeResult> {
    const requestId = options?.requestId
    const control: InstallControl = { abort: new AbortController(), phase: 'installing', result: Promise.resolve(null) }
    const stopped = (): boolean => control.abort.signal.aborted || this.abort.signal.aborted
    if (requestId !== undefined) this.installs.set(requestId, control)
    const announce = (phase: PluginInstallProgress['phase'], attempt?: PluginInstallProgress['attempt']): void => {
      if (requestId !== undefined) this.ownerContext.emit('plugin-manager/install-state', { requestId, phase, ...attempt === undefined ? {} : { attempt } })
    }
    const result = this.change(async (result) => {
      if (spec.trim() === '' || spec.startsWith('-')) throw new ManagementFailure('invalid-spec')
      if (options?.pin !== undefined) parsePin(options.pin)
      if (stopped()) throw new InstallCancelledError()
      const before = readProfileManifest('orsus', this.profile.dir).dependencies ?? {}
      // With HMR, an installed package is removed before another version is installed, so its plugins stop first.
      const known = specPackageName(spec, before, this.profile.dir)
      if (this.ownerContext.get('hmr') !== undefined && known !== undefined && Object.hasOwn(before, known)) {
        throw new ManagementFailure('already-installed')
      }
      if (options?.approvedBuilds !== undefined) {
        await approveBuilds(this.profile.dir, options.approvedBuilds)
        result.approvedBuilds = options.approvedBuilds
      }
      const files = await this.readRestoredFiles()
      let name: string
      let version: string | undefined
      try {
        result.registries = []
        const connection = checkGithubConnection(parsedForRegistry(spec), this.profile.dir, {
          timeoutMs: this.githubConnectionTimeoutMs, outputBytes: this.outputBytes,
          signal: AbortSignal.any([this.abort.signal, control.abort.signal]),
          ...this.profile.packageManager?.env === undefined ? {} : { env: this.profile.packageManager.env },
        })
        this.packageOperations.add(connection)
        let connectionFailure: PackageResult | undefined
        try { connectionFailure = await connection }
        finally { this.packageOperations.delete(connection) }
        if (stopped()) throw new InstallCancelledError()
        if (connectionFailure?.kind === 'network' || connectionFailure?.kind === 'timeout') {
          result.packageResult = connectionFailure
          result.failedAt = 'spec-host'
          throw new Error(connectionFailure.output)
        }
        // The last run is the result's; the registries asked stay listed whatever the outcome.
        const plan = registryPlan(options?.registry, await this.registries())
        let run: PackageResult | undefined
        let used: Registry = null
        for (const [index, registry] of plan.entries()) {
          if (index > 0) await this.restoreFiles(files)
          // A stop that landed while the files went back, or before the first run, starts no run with a dead signal.
          if (stopped()) throw new InstallCancelledError()
          result.registries.push(registry)
          used = registry
          announce('installing', { registry, index: index + 1, total: plan.length })
          run = await this.runPnpm(['add', spec, ...options?.saveExact === true ? ['--save-exact'] : [], ...registryArguments(registry)], control.abort.signal, requestId)
          result.packageResult = run
          if (stopped()) throw new InstallCancelledError()
          // A compatibility refusal is the package's own answer, so no other registry is asked.
          if (run.incompatible !== undefined) throw new ManagementFailure('incompatible-version', run.incompatible)
          // A run this manager terminated is not a success, even when pnpm trapped the signal and exited 0.
          if (run.exitCode === 0 && run.timedOut !== true) break
          /* v8 ignore next 2 -- runPnpm classifies every run it does not report as succeeded */
          if (run.kind === undefined) break
          // What the last failed run could not reach; a later run that succeeds leaves nothing to say.
          delete result.failedAt
          // A run this manager terminated got no answer from the registry at all, so no registry explains it.
          if (run.timedOut === true) break
          const failedAt = attributeFailure(run.kind, run.output, parsedForRegistry(spec))
          if (failedAt !== 'other') result.failedAt = failedAt
          if (failedAt !== 'registry' || index === plan.length - 1) break
        }
        /* v8 ignore next -- the plan is never empty, so a run always settled */
        if (run === undefined) throw new Error('no registry was asked')
        // A terminated run reports no usable exit status, so neither its files nor its bundle are trusted.
        const succeeded = run.exitCode === 0 && run.timedOut !== true
        if (succeeded) delete result.failedAt
        if (!succeeded) {
          // pnpm-workspace.yaml is not restored, so the names it left undecided, or reported as ignored, are offered for approval.
          try { result.pendingBuilds = await recordPendingBuilds(this.profile.dir, run.output) }
          catch (error) {
            this.ownerContext.logger.warn('Could not read pending build approvals after pnpm failed', error)
          }
          throw new Error(run.output)
        }
        const after = readProfileManifest('orsus', this.profile.dir).dependencies ?? {}
        const installed = Object.keys(after).filter(name => before[name] !== after[name])
        // Without HMR a repeated installation can leave the saved dependency as it was.
        if (installed.length === 0) {
          const local = specPackageName(spec, after, this.profile.dir)
          if (local !== undefined && Object.hasOwn(after, local)) installed.push(local)
        }
        const target = installed[0]
        if (installed.length !== 1 || target === undefined) throw new ManagementFailure('ambiguous-install')
        name = target
        if (options?.pin !== undefined && !lockedPinMatches(this.profile.dir, name, options.pin)) throw new ManagementFailure('content-mismatch')
        const dir = resolveBundleDir('orsus', name, this.profile.installAnchor, this.profile.dir)
        const manifest = bundleManifest(name, this.profile.dir, this.profile.installAnchor)
        const bundle = (manifest?.orsus ?? manifest?.dsh)?.bundle
        if (manifest === undefined || bundle === undefined) throw new ManagementFailure('not-bundle')
        if (hasInvalidSignature(manifest, this.publishers)) throw new ManagementFailure('invalid-signature')
        const compatibility = evaluatePluginCompatibility(manifest, readProfileVersionExemptions(this.profile.dir))
        if (compatibility !== undefined && !compatibility.exempted) throw new ManagementFailure('incompatible-version', [incompatiblePlugin(compatibility)])
        for (const file of bundlePatchPaths(dir, bundle)) loadOverlayPatches('orsus', file)
        version = manifest.version
        this.installedFrom.set(name, used)
      } catch (error) {
        // pnpm has exited by now, so the files it rewrote go back as they were.
        await this.restoreFiles(files)
        throw error
      }
      control.phase = 'applying'
      announce('applying')
      result.bundle = name
      if (version !== undefined) result.version = version
      result.target = name
      result.stage = 'enable'
      return this.configure(async () => {
        if (options?.enabled !== false) await this.selectBundle(name, true)
        // Without HMR the replaced package's plugins keep running until the restart the result already reports.
        if (Object.hasOwn(before, name) && this.ownerContext.get('hmr') === undefined) return
        // A selected bundle's own rows must start.
        const selected = bundleSelection(readProfileManifest('orsus', this.profile.dir)).includes(name)
        Object.assign(result, await this.publishAndReload(selected ? this.bundleRows(name).map(row => row.id) : []))
      })
    }, { stage: 'install', target: spec, enabled: options?.enabled !== false }, 'install')
    control.result = result
    return result.finally(() => { if (requestId !== undefined) this.installs.delete(requestId) })
  }

  /** Recover the result of an active installation without cancelling it.
   * @param requestId The id supplied when installation started.
   * @returns The installation's outcome after it settles, or null if no active request has that id.
   * Completed results are not retained; null establishes neither success nor cancellation.
   */
  @Remote
  async waitForInstall(requestId: PluginInstallRequestId): Promise<ChangeResult | null> {
    return this.installs.get(requestId)?.result ?? null
  }

  /** Stop an installation this manager owns and wait until its files are back.
   * @param requestId The id the installation was started with.
   * @returns `cancelled` once the Git check or pnpm exited and the files are restored, `too-late` once the bundle is being
   * applied, `not-running` for any other id.
   */
  @Remote
  async cancelInstall(requestId: PluginInstallRequestId): Promise<PluginInstallCancellation> {
    const control = this.installs.get(requestId)
    if (control === undefined) return { status: 'not-running' }
    if (control.phase === 'applying') return { status: 'too-late' }
    this.ownerContext.emit('plugin-manager/install-state', { requestId, phase: 'cancelling' })
    control.abort.abort()
    /* v8 ignore next -- change() folds every failure into its result; only a lock or disposal error rejects */
    await control.result.then(() => undefined, () => undefined)
    return { status: 'cancelled' }
  }

  /** Unload and remove a profile-owned bundle dependency through orsus plugin's pnpm path; a selected name no
   * dependency holds is only deselected.
   * @param name Installed dependency or selected bundle name.
   * @returns Removal diagnostics and the remaining profile state.
   */
  @Remote
  removeBundle(name: string): Promise<ChangeResult> {
    return this.change(async (result) => {
      const installed = await this.configure(async () => {
        const bundle = (await this.listBundles()).find(item => item.name === name)
        if (bundle === undefined || !bundle.removable) throw new ManagementFailure('not-removable')
        if (this.ownerContext.get('hmr') === undefined && (this.profile.startedBundles.includes(name)
          || (bundle.error === undefined && this.bundleRows(name).some(row => [...this.ctx.loader.entries()]
            .some(entry => entry.options.id === row.id && entry.fiber !== undefined))))) {
          throw new ManagementFailure('stop-profile')
        }
        const contributions = bundle.error === undefined ? this.bundleRows(name) : []
        // Removal edits no patch file, so the profile's overrides of the bundle's rows outlive it.
        result.keptPatchRows = profilePatchRowIds(this.profile, contributions.map(row => row.id))
        if (bundle.enabled) {
          await this.selectBundle(name, false)
          Object.assign(result, await this.reload())
        }
        if ([...this.ctx.loader.entries()].some(entry => entry.fiber?.uid != null
          && contributions.some(row => row.id === entry.options.id && row.name === entry.options.name))) {
          throw new ManagementFailure('bundle-in-use')
        }
        return bundle.installed
      })
      if (!installed) return
      // `pnpm remove` takes no `--registry` option; the generic configuration flag sets the same setting. A package
      // installed before this process started is removed with the registry an installation asks first.
      const registry = this.installedFrom.has(name) ? this.installedFrom.get(name) : this.configuredRegistries.registry
      result.packageResult = await this.runPnpm(['remove', name, ...typeof registry === 'string' ? [`--config.registry=${registry}`] : []])
      if (result.packageResult.exitCode !== 0 || result.packageResult.timedOut === true) {
        throw new Error(result.packageResult.output)
      }
      this.installedFrom.delete(name)
      Object.assign(result, await this.configure(() => this.publishAndReload()))
    }, { stage: 'remove', target: name }, 'remove')
  }

  /** The rows a bundle's patch inserts and the existing rows it changes; an unreadable patch throws. */
  private declaredRows(
    name: string,
    info: ProfileManifest,
    live: ReadonlyMap<string, { entryId: PluginEntryId; baseUrl: string | undefined }>,
    profileOverrideSet: ReadonlySet<string>,
  ): Pick<BundleInfo, 'rows' | 'overrides' | 'profileOverrides'> {
    const bundle = (info.orsus ?? info.dsh)?.bundle
    /* v8 ignore next -- bundleManifest answers only manifests that declare a patch */
    if (bundle === undefined) return { rows: [], overrides: [], profileOverrides: [] }
    const dir = resolveBundleDir('orsus', name, this.profile.installAnchor, this.profile.dir)
    const patchPaths = bundlePatchPaths(dir, bundle)
    const cacheKey = `${dir}\0${patchPaths.join('\0')}`
    const stamp = this.filesStamp(patchPaths)
    let cached = this.bundlePatchCache.get(cacheKey)
    if (cached === undefined || cached.stamp !== stamp) {
      const patches: PatchOptions[] = patchPaths.flatMap(file => loadOverlayPatches('orsus', file))
      const declared: { readonly rowId: string; readonly moduleName: string }[] = []
      for (const row of flatten(composeEntries([patches.filter(item => item.insert !== undefined)]))) {
        // Group rows are containers without a plugin inventory entry; their children carry the switches.
        if (typeof row.id !== 'string' || typeof row.name !== 'string' || row.group === true) continue
        declared.push({ rowId: row.id, moduleName: row.name })
      }
      const declaredSet = new Set(declared.map(row => row.rowId))
      const overrides = [...new Set(patches.flatMap(item =>
        item.insert === undefined && typeof item.id === 'string' && !declaredSet.has(item.id) ? [item.id] : []))]
      cached = { stamp, declared, overrides }
      this.bundlePatchCache.set(cacheKey, cached)
    }
    const packages = this.ctx.get('pluginPackages')
    const baseFallback = pathToFileURL(join(dir, 'package.json')).href
    const rows: BundleRowInfo[] = cached.declared.map(({ rowId, moduleName }) => {
      const active = live.get(rowId)
      const entryId = active?.entryId
      const base = active?.baseUrl ?? baseFallback
      const meta = packages?.metaOf(moduleName, base)
      return {
        rowId,
        moduleName,
        ...entryId === undefined ? {} : { entryId },
        ...meta === undefined ? {} : { meta },
      }
    })
    return {
      rows,
      overrides: [...cached.overrides],
      profileOverrides: cached.declared.map(row => row.rowId).filter(id => profileOverrideSet.has(id)),
    }
  }

  /** Run one pnpm command in the profile, streaming its output as install-log chunks. */
  private async runPnpm(
    args: readonly string[], signal?: AbortSignal, requestId?: PluginInstallRequestId,
  ): Promise<PackageResult> {
    const jobId = randomUUID()
    const argv = ['pnpm', ...args]
    const cwd = this.profile.dir
    const identity = requestId === undefined ? {} : { requestId }
    const task = runProfilePnpm({ ...this.profile, profile: this.profile.name }, args, {
      execution: 'service', ...this.profile.packageManager ?? { command: this.pnpmCommand },
      signal: signal === undefined ? this.abort.signal : AbortSignal.any([this.abort.signal, signal]),
      outputBytes: this.outputBytes, activateNewBundles: false, idleTimeoutMs: this.idleTimeoutMs,
      lookupTimeoutMs: this.inspectTimeoutMs,
      onOutput: (text, stream) => {
        this.ownerContext.emit('plugin-manager/install-log', { ...identity, jobId, argv, cwd, stream, text })
      },
    })
    this.packageOperations.add(task)
    try {
      const result = await task
      this.ownerContext.emit('plugin-manager/install-log', {
        ...identity, jobId, argv, cwd, stream: 'stdout', text: '', exitCode: signal?.aborted === true ? null : result.exitCode,
      })
      // A terminated run keeps its own kind even when pnpm trapped the signal and exited 0.
      if (result.exitCode === 0 && result.timedOut !== true) return result
      return {
        ...result,
        kind: classifyInstallFailure({ log: result.output, ...result.timedOut === true ? { timedOut: true } : {} }),
      }
    } catch (error) {
      this.ownerContext.emit('plugin-manager/install-log', { ...identity, jobId, argv, cwd, stream: 'stderr', text: messageOf(error), exitCode: null })
      throw error
    } finally {
      this.packageOperations.delete(task)
    }
  }

  /** The profile files an installation may rewrite, as they are now; absent files read as undefined. */
  private async readRestoredFiles(): Promise<Map<string, string | undefined>> {
    const files = new Map<string, string | undefined>()
    for (const name of RESTORED_FILES) {
      const path = join(this.profile.dir, name)
      files.set(path, existsSync(path) ? await readFile(path, 'utf8') : undefined)
    }
    return files
  }

  /** Put the profile files back; pnpm has exited by the time this runs. */
  private async restoreFiles(files: Map<string, string | undefined>): Promise<void> {
    for (const [path, content] of files) {
      if (content === undefined) await rm(path, { force: true })
      else await writeFileAtomic(path, content, { mode: 0o600 })
    }
  }

  private async selectBundle(name: string, enabled: boolean): Promise<void> {
    const manifest = readProfileManifest('orsus', this.profile.dir)
    const previous = bundleSelection(manifest)
    if (enabled || !previous.includes(name)) {
      const metadata = bundleManifest(name, this.profile.dir, this.profile.installAnchor)
      if (metadata === undefined) throw new ManagementFailure('not-bundle')
      if (enabled) {
        const compatibility = evaluatePluginCompatibility(metadata, readProfileVersionExemptions(this.profile.dir))
        if (compatibility !== undefined && !compatibility.exempted) throw new ManagementFailure('incompatible-version', [incompatiblePlugin(compatibility)])
        this.bundleRows(name)
      }
    }
    if (!enabled && previous.includes(name)) {
      if (this.protectsManager(name)) throw new ManagementFailure('management-required')
    }
    const bundles = enabled ? [...previous, ...previous.includes(name) ? [] : [name]] : previous.filter(item => item !== name)
    if (JSON.stringify(previous) === JSON.stringify(bundles)) return
    const current = manifest.orsus ?? manifest.dsh
    delete manifest.dsh
    manifest.orsus = { ...current, profile: { ...current?.profile, bundles } }
    await saveManifest(this.profile.dir, manifest)
    if (enabled) this.protectsManager(name)
  }

  /**
   * Read the plugin rows an installed bundle declares, with module names resolved, so one caller can mount them in a
   * single Agent's composition instead of enabling the bundle for the whole profile.
   * @param name - installed bundle package name; it may be disabled.
   * @returns the bundle's top-level rows in declaration order.
   * @throws ManagementFailure `not-bundle` when the package declares no bundle patch, `management-required` when the
   *   bundle carries plugin management itself; any patch read failure is thrown as it occurred.
   */
  scopedRows(name: string): EntryOptions[] {
    const info = bundleManifest(name, this.profile.dir, this.profile.installAnchor)
    const bundle = (info?.orsus ?? info?.dsh)?.bundle
    if (bundle === undefined) throw new ManagementFailure('not-bundle')
    if (this.protectsManager(name)) throw new ManagementFailure('management-required')
    const dir = resolveBundleDir('orsus', name, this.profile.installAnchor, this.profile.dir)
    return composeEntries([bundlePatchPaths(dir, bundle).flatMap(file => loadOverlayPatches('orsus', file))])
  }

  /**
   * Check an installed bundle against a content pin without changing anything, so a caller never reuses a package that
   * is already in the profile on trust.
   * @param name - installed bundle package name; it may be disabled.
   * @param pin - `git:<40 hex commit>` the profile's lockfile must record for the dependency.
   * @returns `true` only when the lockfile records exactly that commit; a dependency without a record, a registry
   *   resolution, or a missing lockfile answers `false`.
   * @throws ManagementFailure `invalid-spec` when `pin` is not a commit pin.
   */
  verifyBundlePin(name: string, pin: string): boolean {
    return lockedPinMatches(this.profile.dir, name, pin)
  }

  private bundleRows(name: string): EntryOptions[] {
    const info = bundleManifest(name, this.profile.dir, this.profile.installAnchor)
    const bundle = (info?.orsus ?? info?.dsh)?.bundle
    if (bundle === undefined) return []
    const dir = resolveBundleDir('orsus', name, this.profile.installAnchor, this.profile.dir)
    const patchPaths = bundlePatchPaths(dir, bundle)
    const cacheKey = `${dir}\0${patchPaths.join('\0')}`
    const stamp = this.filesStamp(patchPaths)
    const cached = this.bundleAllRowsCache.get(cacheKey)
    if (cached !== undefined && cached.stamp === stamp) return [...cached.rows]
    const rows = flatten(composeEntries([patchPaths.flatMap(file => loadOverlayPatches('orsus', file))]))
    this.bundleAllRowsCache.set(cacheKey, { stamp, rows })
    return [...rows]
  }

  private fileStamp(path: string): string {
    try {
      const info = statSync(path, { bigint: true })
      return `${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return ''
      return `err:${(error as NodeJS.ErrnoException).code ?? 'unknown'}`
    }
  }

  private filesStamp(paths: readonly string[]): string {
    return paths.map(path => `${path}=${this.fileStamp(path)}`).join('\0')
  }

  private cachedInstallationManifest(): InstallationManifest {
    const stamp = this.fileStamp(this.profile.installAnchor)
    if (this.installationCache !== undefined && this.installationCache.stamp === stamp) {
      return this.installationCache.value
    }
    const value = JSON.parse(readFileSync(this.profile.installAnchor, 'utf8')) as InstallationManifest
    this.installationCache = { stamp, value }
    return value
  }

  private cachedProfileRows(): readonly EntryOptions[] {
    const manifest = readProfileManifest('orsus', this.profile.dir)
    const selected = bundleSelection(manifest)
    const trackedPaths: string[] = [
      join(this.profile.dir, 'package.json'),
      this.profile.patchPath,
    ]
    for (const name of selected) {
      try {
        const info = bundleManifest(name, this.profile.dir, this.profile.installAnchor)
        const bundle = (info?.orsus ?? info?.dsh)?.bundle
        if (bundle === undefined) continue
        const dir = resolveBundleDir('orsus', name, this.profile.installAnchor, this.profile.dir)
        trackedPaths.push(join(dir, 'package.json'), ...bundlePatchPaths(dir, bundle))
      } catch (_bundleLookupErr) {
        // Fall back to uncached composition when a selected bundle path is invalid.
        return flatten(composeEntries([readProfilePatches('orsus', this.profile)]))
      }
    }
    const stamp = this.filesStamp(trackedPaths)
    if (this.profileRowsCache !== undefined && this.profileRowsCache.stamp === stamp) {
      return this.profileRowsCache.rows
    }
    const rows = flatten(composeEntries([readProfilePatches('orsus', this.profile)]))
    this.profileRowsCache = { stamp, rows }
    return rows
  }

  private protectsManager(name: string): boolean {
    if (this.managementBundles.has(name)) return true
    let rows: EntryOptions[]
    try { rows = this.bundleRows(name) } catch (_error) {
      // Unreadable bundles contribute no new rows; listBundles reports their diagnostics.
      return false
    }
    const protectedBundle = rows.some(row => protectedModules.has(row.name) || `include:${row.id}` === this.ownerEntryId)
    if (protectedBundle) this.managementBundles.add(name)
    return protectedBundle
  }

  private configure<T>(operation: () => Promise<T>): Promise<T> {
    const hmr = this.ownerContext.get('hmr')
    const apply = () => { this.abort.signal.throwIfAborted(); return operation() }
    return hmr === undefined ? apply() : hmr.runExclusive(apply)
  }

  /**
   * Publish the profile's runtime resolution without HMR, unless a deselected startup bundle still runs and needs the
   * current table. A publication that needs a restart waits for the restart the result already reports.
   */
  private async refreshPackages(): Promise<void> {
    const selected = bundleSelection(readProfileManifest('orsus', this.profile.dir))
    if (this.profile.startedBundles.some(name => !selected.includes(name))) return
    try {
      const packages = this.ownerContext.get('pluginPackages')
      // A dropped mapping's bundle is not running: the guard above keeps the table while a deselected startup bundle runs.
      if (packages?.resolution !== undefined) await packages.refresh()
    } catch (error) {
      if (!(error instanceof ResolutionRestartRequired)) throw error
    }
  }

  /**
   * Apply a package change: without HMR, publish the runtime resolution when that is safe, then {@link reload}.
   * @param requiredIds Entry ids that must start.
   * @returns The reload's outcome.
   */
  private async publishAndReload(requiredIds: readonly string[] = []): Promise<Reload> {
    if (this.ownerContext.get('hmr') === undefined) await this.refreshPackages()
    return this.reload(requiredIds)
  }

  /**
   * Apply the saved profile; with HMR it recomposes live, including the runtime resolution.
   * @param requiredIds Entry ids that must start.
   * @returns Warnings about entries that were already inactive, and why the change waits for a restart, if it does.
   */
  private async reload(requiredIds: readonly string[] = []): Promise<Reload> {
    const hmr = this.ownerContext.get('hmr')
    if (hmr === undefined) {
      // Startup-only profiles recompose at restart; the saved patches still have to compose.
      composeEntries([readProfilePatches('orsus', this.profile)])
      return { warnings: [] }
    }
    const { warnings, pending, restartReason } = await hmr.reconcileProfile(requiredIds)
    const restart = restartReason ?? pending[0]?.reason
    return restart === undefined ? { warnings } : { warnings, restartReason: restart }
  }

  private async change(
    operation: (result: ChangeResult) => Promise<ChangeResult['application'] | void>,
    request: Pick<ChangeResult, 'stage' | 'target' | 'enabled'>,
    reason: PluginChange['reason'],
  ): Promise<ChangeResult> {
    return withFileLock(join(this.profile.dir, 'package.json'), async () => {
      this.abort.signal.throwIfAborted()
      const before = this.diskState()
      const result: ChangeResult = { ...request, changed: false,
        ...this.ownerContext.get('hmr') !== undefined ? { application: 'applied' } : { application: 'restart-required', restartReason: 'no-hmr' } }
      try {
        const outcome = await operation(result)
        if (outcome !== undefined) result.application = outcome
        // A reload that waits for a restart leaves the change saved but not applied.
        else if (result.application === 'applied' && result.restartReason !== undefined) result.application = 'restart-required'
      } catch (error) {
        if (error instanceof InstallCancelledError) {
          result.application = 'cancelled'
        } else {
          result.application = 'failed'
          result.error = managementError(error)
        }
      }
      if (result.application !== 'restart-required') delete result.restartReason
      result.changed = before !== this.diskState()
      this.ownerContext.emit('plugin-manager/changed', { reason })
      return result
    }, { waitMs: this.lockWaitMs })
  }

  private diskState(): string {
    return ['package.json', 'cordis.patch.yml', 'pnpm-workspace.yaml', PROFILE_COMPATIBILITY_FILENAME].map((file) => {
      try { return readFileSync(join(this.profile.dir, file), 'utf8') }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return ''
        throw error
      }
    }).join('\0')
  }
}

export default PluginManager
