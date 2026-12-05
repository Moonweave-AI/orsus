/**
 * Evidence ledger (`ctx.evidence`): content-addressed claims and sources, run reproducibility tuples,
 * PROV-O JSON-LD, RO-Crate 1.2, BibTeX, and CSL JSON exports over the `evidence` storage domain, and the model tools
 * `evidence_add`, `evidence_link`, `evidence_verify`, and `evidence_query`.
 * @module @moonweaveai/dsh-experimental-evidence
 */

import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/dsh-storage-domain'
import { systemClock, type Clock } from '@moonweaveai/dsh-util-time'
import z from '@moonweaveai/schemastery'
import { openEvidenceDomain } from './schema.ts'
import { createClaimReports } from './claim-reports.ts'
import { mountEvidenceTools } from './tool-plugin.ts'
import { EvidenceServiceImpl } from './service.ts'
import type { RunId } from './ids.ts'

export * from './ids.ts'
export * from './errors.ts'
export * from './schema.ts'
export * from './run-tuple.ts'
export * from './redact.ts'
export { createClaimReports } from './claim-reports.ts'
export { CallSeqs } from './call-seqs.ts'
export { createEvidenceTools, type EvidenceToolDeps, type EvidenceToolLimits } from './tools.ts'
export { mountEvidenceTools, type EvidenceRetrievalLimits } from './tool-plugin.ts'
export {
  verifyClaim,
  type CheckOutcome,
  type RerunOutcome,
  type RunRerunner,
  type SourceCheck,
  type VerifyMethod,
  type VerifyReaders,
  type VerifyReport,
  type VerifyRequest,
} from './verify-routine.ts'
export { RO_CRATE_CONTEXT, RO_CRATE_DESCRIPTOR_ID, RO_CRATE_SPECIFICATION } from './ro-crate.ts'
export { EvidenceServiceImpl, type EvidenceLimits, type EvidenceServiceOptions } from './service.ts'
export type * from './types.ts'

/** Cordis plugin name. */
export const name = 'evidence'

/** Services required before `ctx.evidence` mounts. */
export const inject = ['storageDomain']

/** Deployment configuration of `@moonweaveai/dsh-experimental-evidence`. */
export interface Config {
  /** Longest accepted claim text, in UTF-16 code units. */
  maxClaimTextChars: number
  /** Longest accepted source excerpt, in UTF-16 code units. */
  maxExcerptChars: number
  /** Longest accepted source locator, in UTF-16 code units. */
  maxLocatorChars: number
  /** Longest accepted section, figure, seed, or command text, in UTF-16 code units. */
  maxFieldChars: number
  /**
   * Absolute POSIX path prefixes (such as `/workspace`) that `file` and `dataset` locators may start with
   * because they name paths inside an agent environment; any other absolute path is refused as a Host path.
   */
  agentPathPrefixes: string[]
  /**
   * Case-insensitive names that refuse a URL locator carrying them as query or fragment parameters and whose values are
   * replaced with `[REDACTED]` in run commands, as `NAME=value` assignments and `--name value` arguments.
   */
  sensitiveParams: string[]
  /** Claims `evidence_query` lists when the call omits `limit`. */
  defaultQueryLimit: number
  /** Most claims one `evidence_query` may list. */
  maxQueryLimit: number
  /** Characters of claim text `evidence_query` shows per listed claim. */
  queryTextChars: number
  /** Most sources one `evidence_add` may cite and one `evidence_verify` may check. */
  maxToolSources: number
  /** Cooperative time budget of one `evidence_verify`, in milliseconds. */
  verifyTimeoutMs: number
  /** Largest file `evidence_verify` reads, in bytes. */
  maxVerifyBytes: number
  /** Most source characters `evidence_verify` converts from one fetched page. */
  maxVerifyChars: number
}

/** Config as written in `cordis.yml`; absent fields receive the defaults of {@link Config}. */
export type ConfigInput = Partial<Config>

const AGENT_PATH_PREFIX = /^\/[^\s\\/][^\s\\]*$/

/** Validated loader configuration schema. */
export const Config: z<ConfigInput, Config> = z.object({
  maxClaimTextChars: z.number().step(1).min(1).default(2000),
  maxExcerptChars: z.number().step(1).min(1).default(4000),
  maxLocatorChars: z.number().step(1).min(1).default(2048),
  maxFieldChars: z.number().step(1).min(1).default(2000),
  agentPathPrefixes: z.array(z.string().pattern(AGENT_PATH_PREFIX)).default(['/workspace']),
  sensitiveParams: z.array(z.string().min(1)).default([
    'access_token', 'api_key', 'apikey', 'auth', 'authorization', 'client_secret', 'id_token', 'key',
    'passwd', 'password', 'refresh_token', 'secret', 'sig', 'signature', 'token',
    'x-amz-credential', 'x-amz-security-token', 'x-amz-signature',
  ]),
  defaultQueryLimit: z.number().step(1).min(1).default(20),
  maxQueryLimit: z.number().step(1).min(1).default(50),
  queryTextChars: z.number().step(1).min(1).default(300),
  maxToolSources: z.number().step(1).min(1).default(8),
  verifyTimeoutMs: z.number().step(1).min(1).default(600_000),
  maxVerifyBytes: z.number().step(1).min(1).default(4_000_000),
  maxVerifyChars: z.number().step(1).min(1).default(400_000),
})

const KNOWN_CONFIG_KEYS: readonly string[] = [
  'maxClaimTextChars',
  'maxExcerptChars',
  'maxLocatorChars',
  'maxFieldChars',
  'agentPathPrefixes',
  'sensitiveParams',
  'defaultQueryLimit',
  'maxQueryLimit',
  'queryTextChars',
  'maxToolSources',
  'verifyTimeoutMs',
  'maxVerifyBytes',
  'maxVerifyChars',
]

/** Same-process dependencies accepted by {@link createEvidencePlugin}. */
export interface EvidencePluginOptions {
  /** Clock stamping records and crate publication; defaults to `systemClock`. */
  readonly clock?: Clock | undefined
  /** Run id minter; defaults to a random UUID. */
  readonly newRunId?: (() => RunId) | undefined
}

/** Cordis plugin object providing `ctx.evidence`. */
export interface EvidencePlugin {
  /** Cordis plugin name. */
  readonly name: typeof name
  /** Required Cordis services. */
  readonly inject: typeof inject
  /** Validated configuration schema. */
  readonly Config: typeof Config
  /**
   * Open the `evidence` domain and mount `ctx.evidence`.
   * @param ctx - Host Cordis context with `storageDomain`.
   * @param config - validated plugin configuration.
   * @returns resolution once `ctx.evidence` is provided.
   * @throws Error when the configuration holds an unknown key, before anything registers.
   */
  apply(ctx: Context, config: Config): Promise<void>
}

/* jscpd:ignore-start -- each package declares its own Cordis plugin exports; sharing them would need a new cross-package dependency. */
/**
 * Build the evidence plugin over explicit same-process dependencies; the module itself is the
 * plugin over the production defaults.
 * @param options - clock and run id minter.
 * @returns Cordis plugin object.
 */
export function createEvidencePlugin(options: EvidencePluginOptions): EvidencePlugin {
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
 * Open the `evidence` domain and mount `ctx.evidence`.
 * @param ctx - Host Cordis context with `storageDomain`.
 * @param config - validated plugin configuration.
 * @returns resolution once `ctx.evidence` is provided.
 * @throws Error when the configuration holds an unknown key, before anything registers.
 */
export async function apply(ctx: Context, config: Config): Promise<void> {
  await start(ctx, config, {})
}
/* jscpd:ignore-end */

async function start(ctx: Context, config: Config, options: EvidencePluginOptions): Promise<void> {
  const unknownKey = Object.keys(config).find(key => !KNOWN_CONFIG_KEYS.includes(key))
  if (unknownKey !== undefined) throw new Error(`evidence: unknown config key "${unknownKey}"`)
  const prefixes = config.agentPathPrefixes.map(prefix => prefix.replace(/\/+$/, ''))
  const unsafe = prefixes.find(prefix => prefix.split('/').includes('..'))
  if (unsafe !== undefined) throw new Error('evidence: agentPathPrefixes must not contain ".." segments')
  if (config.defaultQueryLimit > config.maxQueryLimit) throw new Error('evidence: defaultQueryLimit must not exceed maxQueryLimit')
  const domain = await openEvidenceDomain(ctx.storageDomain)
  const service = new EvidenceServiceImpl({
    domain,
    limits: {
      maxClaimTextChars: config.maxClaimTextChars,
      maxExcerptChars: config.maxExcerptChars,
      maxLocatorChars: config.maxLocatorChars,
      maxFieldChars: config.maxFieldChars,
      agentPathPrefixes: prefixes,
      sensitiveParams: config.sensitiveParams.map(name => name.toLowerCase()),
    },
    clock: options.clock ?? systemClock,
    newRunId: options.newRunId,
  })
  // Cordis runs yielded disposers in reverse: withdraw `ctx.evidence` first, then refuse calls and close the domain.
  ctx.effect(function* () {
    yield async () => {
      await service.dispose()
      await domain.close()
    }
    yield ctx.provide('evidence', service)
    yield ctx.provide('claimReports', createClaimReports(service))
  }, 'evidence.service')
  mountEvidenceTools(ctx, service, {
    defaultQueryLimit: config.defaultQueryLimit,
    maxQueryLimit: config.maxQueryLimit,
    queryTextChars: config.queryTextChars,
    maxSources: config.maxToolSources,
    verifyTimeoutMs: config.verifyTimeoutMs,
    maxVerifyBytes: config.maxVerifyBytes,
    maxVerifyChars: config.maxVerifyChars,
  })
}
