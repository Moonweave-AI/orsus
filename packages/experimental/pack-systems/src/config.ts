/**
 * Validated configuration of the systems pack: IaC plan reviewer bounds and policies, OpenTelemetry trace
 * anomaly thresholds, and sensitive deploy/publish command classifiers.
 * @module @moonweaveai/cantilune-experimental-pack-systems/config
 */

import z from '@moonweaveai/schemastery'
import { PackSystemsError } from './errors.ts'

/** Deployment configuration of `@moonweaveai/cantilune-experimental-pack-systems`; every field has a default. */
export interface Config {
  /** Largest IaC JSON plan accepted in UTF-16 code units. */
  maxPlanBytes: number
  /** Most resource changes inspected in one IaC plan. */
  maxPlanResources: number
  /** Tag keys required on taggable cloud resources; empty disables missing-tag findings. */
  requiredTags: string[]
  /** Cloud resource type prefixes checked for required tags. */
  taggableResourcePrefixes: string[]
  /** Stateful or high-impact resource types whose replacement or destruction is flagged as critical. */
  sensitiveResourceTypes: string[]
  /** CIDR blocks flagged as wide-open ingress when matched in security or firewall rules. */
  wideOpenCidrs: string[]
  /** Ports allowed on wide-open ingress rules at reduced severity; empty flags every port as critical. */
  wideOpenAllowedPorts: number[]
  /** Resource types checked for explicit encryption-at-rest settings. */
  encryptedResourceTypes: string[]
  /** Largest OTLP JSON trace export accepted in UTF-16 code units. */
  maxTraceBytes: number
  /** Most spans inspected in one trace export. */
  maxTraceSpans: number
  /** Multiple of per-operation median duration above which a span is flagged as a latency anomaly. */
  latencyAnomalyMultiplier: number
  /** Absolute span duration threshold in milliseconds above which a span is flagged as slow. */
  latencyAbsoluteMs: number
  /** Minimum repeated calls to the same `(service, operation)` inside one window to flag a retry storm. */
  retryStormMinCount: number
  /** Sliding time window in milliseconds for grouping repeated calls into a retry storm. */
  retryStormWindowMs: number
  /** Minimum failing parent-to-child span chain depth to flag an error cascade. */
  cascadeMinDepth: number
  /** Shell tool names whose command arguments are inspected for sensitive apply, deploy, and push operations. */
  shellToolNames: string[]
  /** Regular expression sources matching shell commands classified as `deploy`. */
  deployCommandPatterns: string[]
  /** Regular expression sources matching shell commands classified as `publish`. */
  publishCommandPatterns: string[]
  /** Dedicated tool names classified directly as `deploy`. */
  deployToolNames: string[]
  /** Dedicated tool names classified directly as `publish`. */
  publishToolNames: string[]
  /** Most findings returned in one IaC or trace analysis result. */
  maxFindings: number
}

/** Configuration as written in `cordis.yml`; absent fields receive the defaults of {@link Config}. */
export type ConfigInput = Partial<Config>

/** Validated loader configuration schema. */
export const Config: z<ConfigInput, Config> = z.object({
  maxPlanBytes: z.number().step(1).default(5_000_000),
  maxPlanResources: z.number().step(1).default(5_000),
  requiredTags: z.array(z.string()).default(['owner', 'env']),
  taggableResourcePrefixes: z.array(z.string()).default(['aws_', 'azurerm_', 'google_']),
  sensitiveResourceTypes: z.array(z.string()).default([
    'aws_db_instance',
    'aws_rds_cluster',
    'aws_s3_bucket',
    'aws_ebs_volume',
    'aws_kms_key',
    'aws_dynamodb_table',
    'google_sql_database_instance',
    'azurerm_mssql_database',
    'azurerm_storage_account',
  ]),
  wideOpenCidrs: z.array(z.string()).default(['0.0.0.0/0', '::/0']),
  wideOpenAllowedPorts: z.array(z.number().step(1)).default([]),
  encryptedResourceTypes: z.array(z.string()).default([
    'aws_s3_bucket',
    'aws_ebs_volume',
    'aws_db_instance',
    'aws_rds_cluster',
    'aws_dynamodb_table',
    'aws_efs_file_system',
    'google_storage_bucket',
    'azurerm_storage_account',
  ]),
  maxTraceBytes: z.number().step(1).default(10_000_000),
  maxTraceSpans: z.number().step(1).default(20_000),
  latencyAnomalyMultiplier: z.number().default(3),
  latencyAbsoluteMs: z.number().default(1_000),
  retryStormMinCount: z.number().step(1).default(4),
  retryStormWindowMs: z.number().step(1).default(5_000),
  cascadeMinDepth: z.number().step(1).default(2),
  shellToolNames: z.array(z.string()).default(['bash', 'pwsh', 'terminal_exec', 'run_command']),
  deployCommandPatterns: z.array(z.string()).default([
    String.raw`\b(?:terraform|tofu)\b[^;&|\n]*?\b(?:apply|destroy)\b`,
    String.raw`\bkubectl\b[^;&|\n]*?\b(?:apply|delete|rollout|replace|patch|scale)\b`,
    String.raw`\bhelm\b[^;&|\n]*?\b(?:install|upgrade|uninstall|delete|rollback)\b`,
    String.raw`\bpulumi\b[^;&|\n]*?\b(?:up|destroy)\b`,
    String.raw`\bargocd\s+app\s+sync\b`,
    String.raw`\bflux\s+reconcile\b`,
    String.raw`\bcdk\s+deploy\b`,
  ]),
  publishCommandPatterns: z.array(z.string()).default([
    String.raw`\bgit\b[^;&|\n]*?\bpush\b`,
    String.raw`\b(?:docker|podman|helm|crane|oras)\b[^;&|\n]*?\bpush\b`,
    String.raw`\bgh\s+release\s+create\b`,
  ]),
  deployToolNames: z.array(z.string()).default([
    'terraform_apply',
    'tofu_apply',
    'kubectl_apply',
    'helm_upgrade',
    'helm_install',
    'systems_deploy',
  ]),
  publishToolNames: z.array(z.string()).default([
    'git_push',
    'image_push',
    'helm_push',
    'systems_publish',
  ]),
  maxFindings: z.number().step(1).default(200),
})

/** Validated configuration with compiled command patterns and lookup sets. */
export interface ResolvedConfig extends Config {
  /** Normalized set of sensitive resource types. */
  readonly sensitiveResourceSet: ReadonlySet<string>
  /** Normalized set of wide-open CIDR blocks. */
  readonly wideOpenCidrSet: ReadonlySet<string>
  /** Normalized set of ports allowed on wide-open ingress at reduced severity. */
  readonly wideOpenAllowedPortSet: ReadonlySet<number>
  /** Normalized set of resource types checked for encryption. */
  readonly encryptedResourceSet: ReadonlySet<string>
  /** Normalized set of shell tool names inspected by the safety classifier. */
  readonly shellToolSet: ReadonlySet<string>
  /** Compiled {@link Config.deployCommandPatterns}. */
  readonly deployCommands: readonly RegExp[]
  /** Compiled {@link Config.publishCommandPatterns}. */
  readonly publishCommands: readonly RegExp[]
  /** Normalized set of dedicated deploy tool names. */
  readonly deployToolSet: ReadonlySet<string>
  /** Normalized set of dedicated publish tool names. */
  readonly publishToolSet: ReadonlySet<string>
}

function failConfig(key: string, rule: string): never {
  throw new PackSystemsError(`pack-systems: ${key} ${rule}`, 'PACK_SYSTEMS_CONFIG')
}

function requirePositiveInt(key: string, value: number, min = 1): void {
  if (!Number.isInteger(value) || value < min) failConfig(key, `must be an integer >= ${String(min)}`)
}

function requirePositiveFinite(key: string, value: number, min: number): void {
  if (!Number.isFinite(value) || value < min) failConfig(key, `must be a finite number >= ${String(min)}`)
}

function requireNonBlankStrings(key: string, values: readonly string[]): void {
  for (const entry of values) {
    if (entry.trim() === '') failConfig(key, 'entries must not be empty')
  }
}

function compilePattern(key: string, source: string): RegExp {
  if (source.trim() === '') failConfig(key, 'entries must not be empty')
  try {
    return new RegExp(source, 'i')
  } catch (error: unknown) {
    throw new PackSystemsError(`pack-systems: ${key} entry is not a valid regular expression: ${source}`, 'PACK_SYSTEMS_CONFIG', { cause: error })
  }
}

/**
 * Validate a systems-pack configuration and compile its pattern lists and lookup sets.
 * @param config - configuration with schema defaults applied.
 * @returns the resolved configuration with compiled regular expressions and lookup sets.
 * @throws PackSystemsError `PACK_SYSTEMS_CONFIG` when any numeric bound, port, list entry, or regular expression is invalid.
 */
export function resolveConfig(config: Config): ResolvedConfig {
  requirePositiveInt('maxPlanBytes', config.maxPlanBytes, 1)
  requirePositiveInt('maxPlanResources', config.maxPlanResources, 1)
  requirePositiveInt('maxTraceBytes', config.maxTraceBytes, 1)
  requirePositiveInt('maxTraceSpans', config.maxTraceSpans, 1)
  requirePositiveFinite('latencyAnomalyMultiplier', config.latencyAnomalyMultiplier, 1)
  requirePositiveFinite('latencyAbsoluteMs', config.latencyAbsoluteMs, 0)
  requirePositiveInt('retryStormMinCount', config.retryStormMinCount, 2)
  requirePositiveInt('retryStormWindowMs', config.retryStormWindowMs, 1)
  requirePositiveInt('cascadeMinDepth', config.cascadeMinDepth, 2)
  requirePositiveInt('maxFindings', config.maxFindings, 1)

  for (const port of config.wideOpenAllowedPorts) {
    if (!Number.isInteger(port) || port < 1 || port > 65_535) {
      failConfig('wideOpenAllowedPorts', `port ${String(port)} must be an integer in 1..65535`)
    }
  }

  requireNonBlankStrings('requiredTags', config.requiredTags)
  requireNonBlankStrings('taggableResourcePrefixes', config.taggableResourcePrefixes)
  requireNonBlankStrings('sensitiveResourceTypes', config.sensitiveResourceTypes)
  requireNonBlankStrings('wideOpenCidrs', config.wideOpenCidrs)
  requireNonBlankStrings('encryptedResourceTypes', config.encryptedResourceTypes)
  requireNonBlankStrings('shellToolNames', config.shellToolNames)
  requireNonBlankStrings('deployToolNames', config.deployToolNames)
  requireNonBlankStrings('publishToolNames', config.publishToolNames)

  const deployCommands = config.deployCommandPatterns.map(source => compilePattern('deployCommandPatterns', source))
  const publishCommands = config.publishCommandPatterns.map(source => compilePattern('publishCommandPatterns', source))

  return Object.assign({}, config, {
    sensitiveResourceSet: new Set(config.sensitiveResourceTypes),
    wideOpenCidrSet: new Set(config.wideOpenCidrs.map(cidr => cidr.toLowerCase())),
    wideOpenAllowedPortSet: new Set(config.wideOpenAllowedPorts),
    encryptedResourceSet: new Set(config.encryptedResourceTypes),
    shellToolSet: new Set(config.shellToolNames),
    deployCommands,
    publishCommands,
    deployToolSet: new Set(config.deployToolNames),
    publishToolSet: new Set(config.publishToolNames),
  })
}
