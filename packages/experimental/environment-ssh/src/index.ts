/**
 * SSH environment provider: binds static SSH aliases and dynamic SSH profiles as persistent
 * `isolation: 'remote'` environments of `ctx.environments` and mounts `ctx.sshProfiles`.
 * @module @moonweaveai/orsus-experimental-environment-ssh
 */

import type { Context } from '@moonweaveai/cordis'
import { hydrateProviderRecords } from '@moonweaveai/orsus-experimental-environment'
import { SshSessionPool, validateSshConnectionOptions } from '@moonweaveai/orsus-ssh'
import z from '@moonweaveai/schemastery'
import { z as zod } from 'zod'
import { SSH_ALIAS_PATTERN, type SshAliasConfig } from './alias.ts'
import { createProfileSshLinkFactory, sshConnectionLinks, type SshHelperLinkFactory, type SshProfileLinkFactory } from './link.ts'
import { OverlayPeerDiscovery } from './overlay-discovery.ts'
import { SshProfileStore } from './profile-store.ts'
import { SshProfilesService, type SshProfilesServiceOptions } from './profiles-service.ts'
import { SshEnvironmentProvider } from './provider.ts'

export * from './alias.ts'
export * from './hosts.ts'
export * from './key-file.ts'
export { SSH_IMAGE_DIGEST, SSH_IMAGE_REPOSITORY_PREFIX } from './types.ts'
export * from './link.ts'
export * from './overlay-discovery.ts'
export * from './provider.ts'
export * from './ssh-config-parser.ts'
export * from './profile-store.ts'
export * from './profiles-service.ts'
export * from './profile-target.ts'
export type * from './types.ts'

/** Cordis plugin name. */
export const name = 'environment-ssh'

/** Services required before the provider registers (`storageDomain` synchronizes dynamically when mounted). */
export const inject = ['environments']

/** Array-form static SSH alias entry accepted in `cordis.yml`. */
export type SshAliasEntry = SshAliasConfig & {
  /** OpenSSH alias name. */
  alias: string
}

/** How long a released connection stays open unless the deployment says otherwise. */
const DEFAULT_IDLE_CONNECTION_SECONDS = 300

/** Deployment configuration of `@moonweaveai/orsus-experimental-environment-ssh`. */
export interface Config {
  /**
   * Static SSH host aliases bound as environments, as a record keyed by alias or an array of entries.
   * May be omitted or empty (`{}` / `[]`) when profiles are managed dynamically via `ctx.sshProfiles`.
   */
  aliases: Record<string, SshAliasConfig> | SshAliasEntry[]
  /** Optional explicit JSON fallback path for {@link SshProfileStore} when `ctx.storageDomain` is absent. */
  profilesJsonPath?: string | undefined
  /** Trusted Host file containing verified OpenSSH keys for direct connections. */
  knownHostsFile?: string | undefined
  /** Optional override path to `~/.ssh/config` used by `sshProfiles.importSshConfig`. */
  sshConfigPath?: string | undefined
  /** Seconds a released connection stays open for the next use of the same host; `0` closes it at once. Defaults to 300. */
  idleConnectionSeconds?: number | undefined
  /** Milliseconds discovered Tailscale/NetBird overlay peer snapshots stay fresh before background refresh. */
  overlayCacheTtlMs?: number | undefined
  /** Per-CLI timeout in milliseconds when refreshing Tailscale/NetBird overlay peer snapshots in the background. */
  overlayTimeoutMs?: number | undefined
}

/** Config as written in `cordis.yml`; `aliases` may be omitted, `{}`, or `[]`. */
export type ConfigInput = Partial<Config>

const aliasFields = {
  launch: z.union([
    z.object({
      kind: z.const('node-script').required(),
      node: z.string().required(),
      bootstrapPath: z.string(),
      bootstrapHash: z.string(),
    }),
    z.object({ kind: z.const('executable').required() }),
  ]).required(),
  helper: z.string().required(),
  helperHash: z.string().required(),
  workspace: z.string().required(),
  requestTimeoutMs: z.number(),
  maxFrameBytes: z.number(),
  maxPending: z.number(),
  leaseMs: z.number(),
  gpus: z.number(),
}

const aliasConfig: z<SshAliasConfig> = z.object(aliasFields)

const aliasEntryConfig: z<SshAliasEntry> = z.object({
  alias: z.string().required(),
  ...aliasFields,
})

/** Validated loader configuration schema. Defaults `aliases` to `{}` so empty deployments load cleanly. */
export const Config: z<ConfigInput, Config> = z.object({
  aliases: z.union([z.dict(aliasConfig), z.array(aliasEntryConfig)]).default({}),
  knownHostsFile: z.union([z.string().min(1), z.const(undefined)]),
  idleConnectionSeconds: z.union([z.natural().max(86_400), z.const(undefined)]),
  overlayCacheTtlMs: z.union([z.natural().max(3_600_000), z.const(undefined)]),
  overlayTimeoutMs: z.union([z.natural().min(100).max(60_000), z.const(undefined)]),
  profilesJsonPath: z.union([z.string().min(1), z.const(undefined)]),
  sshConfigPath: z.union([z.string().min(1), z.const(undefined)]),
})

/** Same-process dependencies accepted by {@link createEnvironmentSshPlugin}. */
export interface EnvironmentSshPluginOptions {
  /** Opens helper links for static aliases; defaults to {@link sshConnectionLinks}. */
  readonly links: SshHelperLinkFactory
  /** Optional link factory for dynamic SSH profiles; defaults to {@link createProfileSshLinkFactory}. */
  readonly profileLinks?: SshProfileLinkFactory | undefined
  /** Optional overrides forwarded to {@link SshProfilesService}. */
  readonly profiles?: Omit<SshProfilesServiceOptions, 'store' | 'provider'> | undefined
}

/** Cordis plugin object registering the `ssh` environment provider and `ctx.sshProfiles`. */
export interface EnvironmentSshPlugin {
  /** Cordis plugin name. */
  readonly name: typeof name
  /** Required Cordis services. */
  readonly inject: typeof inject
  /** Validated configuration schema. */
  readonly Config: typeof Config
  /**
   * Register the `ssh` provider, mount `ctx.sshProfiles`, and rehydrate persisted records.
   * @param ctx - Host Cordis context with `environments`.
   * @param config - validated plugin configuration.
   * @throws Error when the configuration is invalid, before anything registers.
   */
  apply(ctx: Context, config: ConfigInput): void
}

const HEX_64 = /^[0-9a-f]{64}$/
const KNOWN_CONFIG_KEYS = new Set([
  'aliases',
  'profilesJsonPath',
  'sshConfigPath',
  'knownHostsFile',
  'idleConnectionSeconds',
  'overlayCacheTtlMs',
  'overlayTimeoutMs',
])

/*
 * Mirrors the field checks `SshConnection` applies when it constructs, so an alias that would fail on
 * its first lease fails at load. Unknown keys are rejected because Schemastery keeps them.
 */
const absolutePath = zod.string().startsWith('/', 'must be an absolute remote path')
const sha256 = zod.string().regex(HEX_64, 'must be a lowercase SHA-256')
const aliasSchema = zod.object({
  launch: zod.discriminatedUnion('kind', [
    zod.object({
      kind: zod.literal('node-script'),
      node: absolutePath,
      bootstrapPath: absolutePath.optional(),
      bootstrapHash: sha256.optional(),
    }).strict(),
    zod.object({ kind: zod.literal('executable') }).strict(),
  ]),
  helper: absolutePath,
  helperHash: sha256,
  workspace: absolutePath,
  requestTimeoutMs: zod.number().int().positive().max(2_147_483_647).optional(),
  maxFrameBytes: zod.number().int().positive().max(64 * 1024 * 1024).optional(),
  maxPending: zod.number().int().positive().max(128).optional(),
  leaseMs: zod.number().int().min(3000).max(600_000).optional(),
  gpus: zod.number().int().min(0).max(1024).optional(),
}).strict()

function validateAlias(alias: string, config: SshAliasConfig): void {
  const where = `environment-ssh: alias "${alias}"`
  if (!SSH_ALIAS_PATTERN.test(alias)) {
    throw new Error(`${where} must start with a letter or digit and contain only letters, digits, '_', '.', and '-'`)
  }
  const parsed = aliasSchema.safeParse(config)
  if (!parsed.success) {
    const issue = parsed.error.issues[0] as (typeof parsed.error.issues)[number]
    const field = issue.path.join('.')
    if (issue.code === 'unrecognized_keys') {
      throw new Error(`${where}: unknown key ${issue.keys.map(key => `"${field === '' ? key : `${field}.${key}`}"`).join(', ')}`)
    }
    throw new Error(`${where}: \`${field}\` ${issue.message}`)
  }
  if (config.launch.kind === 'node-script') {
    const { bootstrapPath, bootstrapHash } = config.launch
    if ((bootstrapPath === undefined) !== (bootstrapHash === undefined)) {
      throw new Error(`${where}: \`launch.bootstrapPath\` and \`launch.bootstrapHash\` must be set together`)
    }
  }
}

function validateConfigAtLoad(config: ConfigInput, platform?: NodeJS.Platform): ReadonlyMap<string, SshAliasConfig> {
  const unknownKey = Object.keys(config).find(key => !KNOWN_CONFIG_KEYS.has(key))
  if (unknownKey !== undefined) throw new Error(`environment-ssh: unknown config key "${unknownKey}"`)
  const rawAliases = config.aliases ?? {}
  const entries: Array<[string, SshAliasConfig]> = Array.isArray(rawAliases)
    ? rawAliases.map(({ alias, ...rest }) => [alias, rest])
    : Object.entries(rawAliases)
  for (const [alias, aliasEntry] of entries) validateAlias(alias, aliasEntry)
  if (new Map(entries).size !== entries.length) throw new Error('environment-ssh: duplicate static alias')
  const { knownHostsFile } = config
  if (knownHostsFile !== undefined) {
    validateSshConnectionOptions({ host: 'localhost', knownHostsFile, platform })
    return new Map(entries.map(([alias, entry]) => [alias, { ...entry, knownHostsFile }] as const))
  }
  return new Map(entries)
}

/* jscpd:ignore-start -- each package declares its own Cordis plugin exports; sharing them would need a new cross-package dependency. */
/**
 * Build the plugin over an explicit link factory; the module itself is the plugin over
 * {@link sshConnectionLinks}.
 * @param options - same-process dependencies.
 * @returns Cordis plugin object.
 */
export function createEnvironmentSshPlugin(options: EnvironmentSshPluginOptions): EnvironmentSshPlugin {
  return {
    name,
    inject,
    Config,
    apply: (ctx, config) => {
      start(ctx, config, options)
    },
  }
}

/**
 * Register the `ssh` environment provider with `ctx.environments` and mount `ctx.sshProfiles`.
 * Loads cleanly even with empty `aliases: []` or `aliases: {}`.
 * @param ctx - Host Cordis context with `environments`.
 * @param config - validated plugin configuration.
 * @throws Error when the configuration is invalid, before anything registers.
 */
export function apply(ctx: Context, config: ConfigInput = {}): void {
  start(ctx, config, { links: sshConnectionLinks })
}
/* jscpd:ignore-end */

function start(ctx: Context, config: ConfigInput, options: EnvironmentSshPluginOptions): void {
  const platform = options.profiles?.platform
  const aliases = validateConfigAtLoad(config, platform)
  const sessions = new SshSessionPool()
  ctx.effect(() => () => { sessions.close() }, 'environment-ssh.sessions')
  const profileLinks = options.profileLinks ?? createProfileSshLinkFactory({
    hostCtx: ctx,
    sessions,
    idleMs: (config.idleConnectionSeconds ?? DEFAULT_IDLE_CONNECTION_SECONDS) * 1000,
    knownHostsFile: config.knownHostsFile,
    sshConfigFile: config.sshConfigPath ?? options.profiles?.defaultSshConfigPath,
    platform,
    executor: options.profiles?.executor,
  })
  const provider: SshEnvironmentProvider = new SshEnvironmentProvider({
    aliases,
    links: options.links,
    loadProfiles: (): Promise<void> => profilesService.ensureLoaded(),
    profileLinks,
    platform,
    onConnectionStateChange: (alias) => {
      profilesService.notifyConnectionChanged(alias)
    },
  })

  hydrateProviderRecords(ctx.environments.list({ provider: provider.kind }), provider)

  const store = new SshProfileStore({
    storageDomain: config.profilesJsonPath !== undefined ? undefined : ctx.get('storageDomain'),
    jsonPath: config.profilesJsonPath,
  })
  const overlayDiscovery = options.profiles?.overlayDiscovery ?? (
    config.overlayCacheTtlMs !== undefined || config.overlayTimeoutMs !== undefined
      ? new OverlayPeerDiscovery({
        cacheTtlMs: config.overlayCacheTtlMs,
        timeoutMs: config.overlayTimeoutMs,
      })
      : undefined
  )
  const profilesService: SshProfilesService = new SshProfilesService(ctx, {
    store,
    provider,
    sessions,
    knownHostsFile: config.knownHostsFile,
    defaultSshConfigPath: config.sshConfigPath ?? options.profiles?.defaultSshConfigPath,
    homeDir: options.profiles?.homeDir,
    probe: options.profiles?.probe,
    executor: options.profiles?.executor,
    platform: options.profiles?.platform,
    overlayDiscovery,
  })
  // Hydrate stored dynamic profiles in the background without blocking synchronous registration.
  void profilesService.ensureLoaded().catch((error: unknown) => {
    ctx.logger.warn('environment-ssh: failed to hydrate dynamic SSH profiles', error)
  })

  // Cordis runs the yielded disposers in reverse: the provider unregisters before its links are released.
  ctx.effect(function* () {
    yield () => provider.dispose()
    yield ctx.environments.registerProvider(provider)
    if (config.profilesJsonPath === undefined) {
      yield ctx.inject(['storageDomain'], (storageCtx) => {
        void profilesService.ensureLoaded()
          .then(() => store.attachStorageDomain(storageCtx.storageDomain))
          .then((profiles) => { profilesService.syncProfiles(profiles) })
          .catch((error: unknown) => {
            ctx.logger.warn('environment-ssh: failed to synchronize SSH profiles with SQLite storageDomain', error)
          })
      }).dispose
    }
  }, 'environment-ssh.provider')
}
