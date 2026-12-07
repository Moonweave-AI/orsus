/**
 * SSH environment provider: binds configured SSH aliases as persistent
 * `isolation: 'remote'` environments of `ctx.environments`.
 * @module @moonweaveai/cantilune-experimental-environment-ssh
 */

import type { Context } from '@moonweaveai/cordis'
import { hydrateProviderRecords } from '@moonweaveai/cantilune-experimental-environment'
import z from '@moonweaveai/schemastery'
import { z as zod } from 'zod'
import { SSH_ALIAS_PATTERN, type SshAliasConfig } from './alias.ts'
import { sshConnectionLinks, type SshHelperLinkFactory } from './link.ts'
import { SshEnvironmentProvider } from './provider.ts'

export * from './alias.ts'
export * from './link.ts'
export * from './provider.ts'

/** Cordis plugin name. */
export const name = 'environment-ssh'

/** Services required before the provider registers. */
export const inject = ['environments']

/** Deployment configuration of `@moonweaveai/cantilune-experimental-environment-ssh`. */
export interface Config {
  /** SSH host aliases bound as environments, keyed by the OpenSSH alias; at least one entry. */
  aliases: Record<string, SshAliasConfig>
}

/** Config as written in `cordis.yml`. */
export type ConfigInput = Config

const aliasConfig: z<SshAliasConfig> = z.object({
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
})

/** Validated loader configuration schema. */
export const Config: z<ConfigInput, Config> = z.object({
  aliases: z.dict(aliasConfig).required(),
})

/** Same-process dependencies accepted by {@link createEnvironmentSshPlugin}. */
export interface EnvironmentSshPluginOptions {
  /** Opens helper links; defaults to {@link sshConnectionLinks}. */
  readonly links: SshHelperLinkFactory
}

/** Cordis plugin object registering the `ssh` environment provider. */
export interface EnvironmentSshPlugin {
  /** Cordis plugin name. */
  readonly name: typeof name
  /** Required Cordis services. */
  readonly inject: typeof inject
  /** Validated configuration schema. */
  readonly Config: typeof Config
  /**
   * Register the `ssh` provider and rehydrate its persisted records.
   * @param ctx - Host Cordis context with `environments`.
   * @param config - validated plugin configuration.
   * @throws Error when the configuration is invalid, before anything registers.
   */
  apply(ctx: Context, config: Config): void
}

const HEX_64 = /^[0-9a-f]{64}$/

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

function validateConfigAtLoad(config: Config): ReadonlyMap<string, SshAliasConfig> {
  const unknownKey = Object.keys(config).find(key => key !== 'aliases')
  if (unknownKey !== undefined) throw new Error(`environment-ssh: unknown config key "${unknownKey}"`)
  const entries = Object.entries(config.aliases)
  if (entries.length === 0) throw new Error('environment-ssh: `aliases` must bind at least one SSH alias')
  for (const [alias, aliasEntry] of entries) validateAlias(alias, aliasEntry)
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
 * Register the `ssh` environment provider with `ctx.environments`.
 * @param ctx - Host Cordis context with `environments`.
 * @param config - validated plugin configuration.
 * @throws Error when the configuration is invalid, before anything registers.
 */
export function apply(ctx: Context, config: Config): void {
  start(ctx, config, { links: sshConnectionLinks })
}
/* jscpd:ignore-end */

function start(ctx: Context, config: Config, options: EnvironmentSshPluginOptions): void {
  const aliases = validateConfigAtLoad(config)
  const provider = new SshEnvironmentProvider({ aliases, links: options.links })

  hydrateProviderRecords(ctx.environments.list({ provider: provider.kind }), provider)

  // Cordis runs the yielded disposers in reverse: the provider unregisters before its links are released.
  ctx.effect(function* () {
    yield () => provider.dispose()
    yield ctx.environments.registerProvider(provider)
  }, 'environment-ssh.provider')
}
