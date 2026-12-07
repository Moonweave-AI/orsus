/**
 * OpenTofu / Terraform JSON plan parser and security/safety reviewer: detects destructive replacements and
 * deletions, wide-open ingress rules (`0.0.0.0/0`, `::/0`), IAM wildcards, missing encryption, and missing
 * required tags, returning structured findings and evidence claim drafts.
 * @module @moonweaveai/cantilune-experimental-pack-systems/iac/analyzer
 */

import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { ResolvedConfig } from '../config.ts'
import { PackSystemsError } from '../errors.ts'
import type {
  IacChangeAction,
  IacEvidenceClaimDraft,
  IacFindingSeverity,
  IacPlanFinding,
  IacPlanReviewResult,
  IacRuleId,
} from './types.ts'

const CHANGE_ACTION_SCHEMA = z.enum(['no-op', 'create', 'read', 'update', 'delete', 'forget'])

const RESOURCE_CHANGE_SCHEMA = z.object({
  address: z.string().min(1),
  module_address: z.string().optional(),
  mode: z.string().optional(),
  type: z.string().min(1),
  name: z.string().min(1),
  provider_name: z.string().optional(),
  change: z.object({
    actions: z.array(CHANGE_ACTION_SCHEMA).min(1),
    before: z.record(z.string(), z.unknown()).nullable().optional(),
    after: z.record(z.string(), z.unknown()).nullable().optional(),
    after_unknown: z.record(z.string(), z.unknown()).nullable().optional(),
    replace_paths: z.array(z.array(z.union([z.string(), z.number()]))).optional(),
  }),
})

const PLAN_SCHEMA = z.object({
  format_version: z.string().optional(),
  terraform_version: z.string().optional(),
  resource_changes: z.array(RESOURCE_CHANGE_SCHEMA).optional(),
})

type ParsedResourceChange = z.infer<typeof RESOURCE_CHANGE_SCHEMA>

const SEVERITY_RANK: Readonly<Record<IacFindingSeverity, number>> = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
}

/** Resource types that represent policy/rule attachments or non-taggable helper objects. */
const NON_TAGGABLE_SUFFIXES: readonly string[] = [
  '_policy',
  '_policy_attachment',
  '_role_policy',
  '_bucket_policy',
  '_bucket_acl',
  '_bucket_versioning',
  '_bucket_server_side_encryption_configuration',
  '_bucket_public_access_block',
  '_security_group_rule',
  '_security_group_ingress_rule',
  '_security_group_egress_rule',
  '_route',
  '_route_table_association',
  '_iam_member',
  '_iam_binding',
  '_role_assignment',
  '_security_rule',
  '_attachment',
  '_association',
]

const INGRESS_RESOURCE_TYPES: ReadonlySet<string> = new Set([
  'aws_security_group',
  'aws_security_group_rule',
  'aws_vpc_security_group_ingress_rule',
  'aws_network_acl_rule',
  'google_compute_firewall',
  'azurerm_network_security_group',
  'azurerm_network_security_rule',
])

const IAM_POLICY_RESOURCE_TYPES: ReadonlySet<string> = new Set([
  'aws_iam_policy',
  'aws_iam_role_policy',
  'aws_iam_user_policy',
  'aws_iam_group_policy',
  'aws_s3_bucket_policy',
  'aws_sqs_queue_policy',
  'aws_sns_topic_policy',
  'aws_kms_key',
])

const GCP_IAM_RESOURCE_TYPES: ReadonlySet<string> = new Set([
  'google_project_iam_member',
  'google_project_iam_binding',
  'google_organization_iam_member',
  'google_organization_iam_binding',
  'google_storage_bucket_iam_member',
  'google_storage_bucket_iam_binding',
])

const K8S_RBAC_RESOURCE_TYPES: ReadonlySet<string> = new Set([
  'kubernetes_cluster_role',
  'kubernetes_cluster_role_v1',
  'kubernetes_role',
  'kubernetes_role_v1',
])

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function asArray(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : []
}

function asStringArray(value: unknown): string[] {
  if (typeof value === 'string') return [value]
  if (!Array.isArray(value)) return []
  return value.filter((item): item is string => typeof item === 'string')
}

function asNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && /^\d+$/u.test(value.trim())) return Number(value.trim())
  return undefined
}

function sha256Hex(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

function makeFindingId(rule: IacRuleId, address: string, ordinal: number): string {
  return `${rule}:${address}:${String(ordinal)}`
}

function isReplace(actions: readonly IacChangeAction[]): boolean {
  return actions.includes('delete') && actions.includes('create')
}

function isDeleteOnly(actions: readonly IacChangeAction[]): boolean {
  return actions.includes('delete') && !actions.includes('create')
}

function isMutatingKeep(actions: readonly IacChangeAction[]): boolean {
  return actions.includes('create') || actions.includes('update')
}

function parsePortsFromRange(fromPort: unknown, toPort: unknown): readonly number[] | 'all' | undefined {
  const start = asNumber(fromPort)
  const end = asNumber(toPort)
  if (start === undefined && end === undefined) return undefined
  if (start === 0 && (end === 0 || end === 65_535)) return 'all'
  if (start === -1 || end === -1) return 'all'
  const low = start ?? end ?? 0
  const high = end ?? start ?? low
  if (high < low || high - low > 32) return 'all'
  const ports: number[] = []
  for (let port = low; port <= high; port += 1) ports.push(port)
  return ports
}

function ingressSeverity(ports: readonly number[] | 'all' | undefined, config: ResolvedConfig): IacFindingSeverity {
  if (ports === undefined || ports === 'all' || ports.length === 0) return 'critical'
  if (ports.every(port => config.wideOpenAllowedPortSet.has(port))) return 'medium'
  return 'critical'
}

function matchingWideOpenCidrs(cidrs: readonly string[], config: ResolvedConfig): string[] {
  return cidrs.filter((cidr) => {
    const normalized = cidr.trim().toLowerCase()
    return config.wideOpenCidrSet.has(normalized) || normalized === '*' || normalized === 'internet'
  })
}

function checkDestructiveChanges(
  change: ParsedResourceChange,
  config: ResolvedConfig,
  emit: (rule: IacRuleId, severity: IacFindingSeverity, summary: string, detail: string, remediation: string) => void,
): void {
  const actions = change.change.actions
  const sensitive = config.sensitiveResourceSet.has(change.type)
  if (isReplace(actions)) {
    const paths = (change.change.replace_paths ?? []).map(path => path.map(String).join('.'))
    const trigger = paths.length > 0 ? ` triggered by ${paths.join(', ')}` : ''
    emit(
      'iac/destructive-replace',
      sensitive ? 'critical' : 'high',
      `Destructive replacement planned for ${change.address} (${change.type}).`,
      `Actions [${actions.join(', ')}] will destroy and recreate ${change.address}${trigger}.`,
      sensitive
        ? 'Snapshot or back up data, verify lifecycle create_before_destroy or blue/green migration, and obtain explicit human approval before apply.'
        : 'Confirm replacement is intentional and check whether an in-place update or create_before_destroy avoids downtime.',
    )
    return
  }
  if (isDeleteOnly(actions)) {
    emit(
      'iac/resource-delete',
      sensitive ? 'critical' : 'high',
      `Resource deletion planned for ${change.address} (${change.type}).`,
      `Actions [${actions.join(', ')}] will permanently destroy ${change.address}.`,
      sensitive
        ? 'Confirm backup retention or final snapshot exists before approving destruction of this stateful resource.'
        : 'Confirm no live workload or downstream module still depends on this resource before apply.',
    )
  }
}

function checkWideOpenIngress(
  change: ParsedResourceChange,
  after: Record<string, unknown>,
  config: ResolvedConfig,
  emit: (rule: IacRuleId, severity: IacFindingSeverity, summary: string, detail: string, remediation: string) => void,
): void {
  if (!INGRESS_RESOURCE_TYPES.has(change.type)) return

  const reportRule = (matched: readonly string[], ports: readonly number[] | 'all' | undefined, label: string): void => {
    if (matched.length === 0) return
    const severity = ingressSeverity(ports, config)
    const portDesc = ports === 'all' ? 'all ports' : ports === undefined ? 'unspecified ports' : `port(s) ${ports.join(', ')}`
    emit(
      'iac/wide-open-ingress',
      severity,
      `Wide-open ingress (${matched.join(', ')}) on ${change.address} (${label}).`,
      `${change.type} allows inbound traffic from ${matched.join(', ')} on ${portDesc}.`,
      'Restrict source CIDR blocks to trusted VPC subnets, bastion ranges, or explicit load-balancer security groups.',
    )
  }

  if (change.type === 'aws_security_group') {
    const ingressList = asArray(after['ingress'])
    for (let index = 0; index < ingressList.length; index += 1) {
      const rule = ingressList[index]
      if (!isRecord(rule)) continue
      const cidrs = [...asStringArray(rule['cidr_blocks']), ...asStringArray(rule['ipv6_cidr_blocks'])]
      const matched = matchingWideOpenCidrs(cidrs, config)
      reportRule(matched, parsePortsFromRange(rule['from_port'], rule['to_port']), `ingress[${String(index)}]`)
    }
    return
  }

  if (change.type === 'aws_security_group_rule' || change.type === 'aws_vpc_security_group_ingress_rule') {
    const direction = typeof after['type'] === 'string' ? after['type'].toLowerCase() : 'ingress'
    if (change.type === 'aws_security_group_rule' && direction !== 'ingress') return
    const cidrs = [
      ...asStringArray(after['cidr_blocks']),
      ...asStringArray(after['ipv6_cidr_blocks']),
      ...asStringArray(after['cidr_ipv4']),
      ...asStringArray(after['cidr_ipv6']),
    ]
    reportRule(matchingWideOpenCidrs(cidrs, config), parsePortsFromRange(after['from_port'], after['to_port']), 'ingress rule')
    return
  }

  if (change.type === 'aws_network_acl_rule') {
    if (after['egress'] === true) return
    const action = typeof after['rule_action'] === 'string' ? after['rule_action'].toLowerCase() : 'allow'
    if (action !== 'allow') return
    const cidrs = [...asStringArray(after['cidr_block']), ...asStringArray(after['ipv6_cidr_block'])]
    reportRule(matchingWideOpenCidrs(cidrs, config), parsePortsFromRange(after['from_port'], after['to_port']), 'NACL ingress')
    return
  }

  if (change.type === 'google_compute_firewall') {
    const direction = typeof after['direction'] === 'string' ? after['direction'].toUpperCase() : 'INGRESS'
    if (direction === 'EGRESS') return
    const matched = matchingWideOpenCidrs(asStringArray(after['source_ranges']), config)
    const allowList = asArray(after['allow'])
    const parsedPorts: number[] = []
    let allPorts = allowList.length === 0
    for (const entry of allowList) {
      if (!isRecord(entry)) continue
      const ports = asStringArray(entry['ports'])
      if (ports.length === 0) {
        allPorts = true
        break
      }
      for (const spec of ports) {
        const single = asNumber(spec)
        if (single === undefined) {
          allPorts = true
          break
        }
        parsedPorts.push(single)
      }
    }
    reportRule(matched, allPorts ? 'all' : parsedPorts, 'firewall ingress')
    return
  }

  if (change.type === 'azurerm_network_security_group') {
    const rules = asArray(after['security_rule'])
    for (let index = 0; index < rules.length; index += 1) {
      const rule = rules[index]
      if (!isRecord(rule)) continue
      const direction = typeof rule['direction'] === 'string' ? rule['direction'].toLowerCase() : ''
      const access = typeof rule['access'] === 'string' ? rule['access'].toLowerCase() : ''
      if (direction !== 'inbound' || access !== 'allow') continue
      const cidrs = [...asStringArray(rule['source_address_prefix']), ...asStringArray(rule['source_address_prefixes'])]
      const portRange = typeof rule['destination_port_range'] === 'string' ? rule['destination_port_range'] : undefined
      const ports = portRange === '*' ? 'all' : parsePortsFromRange(portRange, portRange)
      reportRule(matchingWideOpenCidrs(cidrs, config), ports, `security_rule[${String(index)}]`)
    }
    return
  }

  if (change.type === 'azurerm_network_security_rule') {
    const direction = typeof after['direction'] === 'string' ? after['direction'].toLowerCase() : ''
    const access = typeof after['access'] === 'string' ? after['access'].toLowerCase() : ''
    if (direction !== 'inbound' || access !== 'allow') return
    const cidrs = [...asStringArray(after['source_address_prefix']), ...asStringArray(after['source_address_prefixes'])]
    const portRange = typeof after['destination_port_range'] === 'string' ? after['destination_port_range'] : undefined
    const ports = portRange === '*' ? 'all' : parsePortsFromRange(portRange, portRange)
    reportRule(matchingWideOpenCidrs(cidrs, config), ports, 'inbound security rule')
  }
}

function inspectAwsPolicyDocument(
  rawPolicy: unknown,
  fieldLabel: string,
  change: ParsedResourceChange,
  emit: (rule: IacRuleId, severity: IacFindingSeverity, summary: string, detail: string, remediation: string) => void,
): void {
  let doc: unknown = rawPolicy
  if (typeof rawPolicy === 'string') {
    try {
      doc = JSON.parse(rawPolicy)
    } catch (_error: unknown) {
      // Non-JSON or unresolved template string cannot be statically expanded as an IAM JSON document.
      return
    }
  }
  if (!isRecord(doc)) return
  const rawStatements = doc['Statement']
  const statements: readonly unknown[] = Array.isArray(rawStatements) ? rawStatements : isRecord(rawStatements) ? [rawStatements] : []
  for (let index = 0; index < statements.length; index += 1) {
    const stmt = statements[index]
    if (!isRecord(stmt)) continue
    const effect = typeof stmt['Effect'] === 'string' ? stmt['Effect'].toLowerCase() : ''
    if (effect !== 'allow') continue
    const actions = asStringArray(stmt['Action'])
    const resources = asStringArray(stmt['Resource'])
    const fullWildcardAction = actions.includes('*')
    const serviceWildcardAction = actions.some(action => action.endsWith(':*'))
    const wildcardResource = resources.includes('*')
    if (fullWildcardAction && wildcardResource) {
      emit(
        'iac/iam-wildcard',
        'critical',
        `Wildcard IAM Allow (* on *) in ${change.address} (${fieldLabel}[${String(index)}]).`,
        'Statement allows Action=["*"] on Resource=["*"].',
        'Replace wildcard Action and Resource entries with least-privilege service actions and explicit ARNs.',
      )
    } else if (fullWildcardAction || serviceWildcardAction || wildcardResource) {
      const detailParts: string[] = []
      if (fullWildcardAction || serviceWildcardAction) detailParts.push(`Action=${JSON.stringify(actions)}`)
      if (wildcardResource) detailParts.push(`Resource=${JSON.stringify(resources)}`)
      emit(
        'iac/iam-wildcard',
        'high',
        `Overly broad IAM wildcard in ${change.address} (${fieldLabel}[${String(index)}]).`,
        `Allow statement uses wildcard permissions: ${detailParts.join(', ')}.`,
        'Scope IAM actions and target resource ARNs to the narrowest set required by the workload.',
      )
    }
  }
}

function checkIamWildcards(
  change: ParsedResourceChange,
  after: Record<string, unknown>,
  emit: (rule: IacRuleId, severity: IacFindingSeverity, summary: string, detail: string, remediation: string) => void,
): void {
  if (IAM_POLICY_RESOURCE_TYPES.has(change.type)) {
    inspectAwsPolicyDocument(after['policy'], 'policy', change, emit)
    inspectAwsPolicyDocument(after['assume_role_policy'], 'assume_role_policy', change, emit)
    return
  }

  if (change.type === 'aws_iam_role') {
    inspectAwsPolicyDocument(after['assume_role_policy'], 'assume_role_policy', change, emit)
    const inlinePolicies = asArray(after['inline_policy'])
    for (let index = 0; index < inlinePolicies.length; index += 1) {
      const entry = inlinePolicies[index]
      if (isRecord(entry)) inspectAwsPolicyDocument(entry['policy'], `inline_policy[${String(index)}]`, change, emit)
    }
    return
  }

  if (GCP_IAM_RESOURCE_TYPES.has(change.type)) {
    const role = typeof after['role'] === 'string' ? after['role'] : ''
    const members = [...asStringArray(after['member']), ...asStringArray(after['members'])]
    const broadRole = role === 'roles/owner' || role === 'roles/editor'
    const publicMember = members.some(member => member === 'allUsers' || member === 'allAuthenticatedUsers')
    if (broadRole || publicMember) {
      emit(
        'iac/iam-wildcard',
        publicMember ? 'critical' : 'high',
        `Overly broad GCP IAM binding on ${change.address}.`,
        `Role "${role}" granted to ${JSON.stringify(members)}.`,
        'Use a narrow predefined or custom IAM role and avoid public principals (allUsers, allAuthenticatedUsers).',
      )
    }
    return
  }

  if (change.type === 'azurerm_role_definition') {
    const perms = asArray(after['permissions'])
    for (let index = 0; index < perms.length; index += 1) {
      const perm = perms[index]
      if (!isRecord(perm)) continue
      const actions = asStringArray(perm['actions'])
      if (actions.includes('*')) {
        emit(
          'iac/iam-wildcard',
          'critical',
          `Wildcard Azure role permission (*) in ${change.address} (permissions[${String(index)}]).`,
          'Role definition grants actions=["*"].',
          'List only the explicit resource provider actions required by the role.',
        )
      }
    }
    return
  }

  if (K8S_RBAC_RESOURCE_TYPES.has(change.type)) {
    const rules = asArray(after['rule'])
    for (let index = 0; index < rules.length; index += 1) {
      const rule = rules[index]
      if (!isRecord(rule)) continue
      const verbs = asStringArray(rule['verbs'])
      const resources = asStringArray(rule['resources'])
      if (verbs.includes('*') || resources.includes('*')) {
        emit(
          'iac/iam-wildcard',
          verbs.includes('*') && resources.includes('*') ? 'critical' : 'high',
          `Wildcard Kubernetes RBAC rule in ${change.address} (rule[${String(index)}]).`,
          `RBAC rule grants verbs=${JSON.stringify(verbs)} on resources=${JSON.stringify(resources)}.`,
          'Restrict Kubernetes RBAC verbs and resources to the exact API objects the controller needs.',
        )
      }
    }
  }
}

function checkMissingEncryption(
  change: ParsedResourceChange,
  after: Record<string, unknown>,
  afterUnknown: Record<string, unknown>,
  s3EncryptedBuckets: ReadonlySet<string>,
  config: ResolvedConfig,
  emit: (rule: IacRuleId, severity: IacFindingSeverity, summary: string, detail: string, remediation: string) => void,
): void {
  if (!config.encryptedResourceSet.has(change.type)) return

  const report = (detail: string, remediation: string): void => {
    emit(
      'iac/missing-encryption',
      'high',
      `Missing or disabled encryption on ${change.address} (${change.type}).`,
      detail,
      remediation,
    )
  }

  switch (change.type) {
    case 'aws_db_instance':
    case 'aws_rds_cluster': {
      if (afterUnknown['storage_encrypted'] === true) return
      if (after['storage_encrypted'] !== true) {
        report('storage_encrypted is not set to true.', 'Set storage_encrypted = true and attach a customer-managed kms_key_id.')
      }
      return
    }
    case 'aws_ebs_volume':
    case 'aws_efs_file_system': {
      if (afterUnknown['encrypted'] === true) return
      if (after['encrypted'] !== true) {
        report('encrypted is not set to true.', 'Set encrypted = true and configure a KMS key.')
      }
      return
    }
    case 'aws_s3_bucket': {
      const bucketName = typeof after['bucket'] === 'string' ? after['bucket'] : undefined
      const inlineConfig = after['server_side_encryption_configuration']
      const hasInline = Array.isArray(inlineConfig) ? inlineConfig.length > 0 : isRecord(inlineConfig)
      const hasCompanion = (bucketName !== undefined && s3EncryptedBuckets.has(bucketName)) || s3EncryptedBuckets.has(change.name)
      if (!hasInline && !hasCompanion) {
        report(
          'No server_side_encryption_configuration is configured inline or via an aws_s3_bucket_server_side_encryption_configuration resource in this plan.',
          'Add an aws_s3_bucket_server_side_encryption_configuration resource using aws:kms or AES256.',
        )
      }
      return
    }
    case 'aws_dynamodb_table': {
      const sse = after['server_side_encryption']
      const entries = Array.isArray(sse) ? sse : isRecord(sse) ? [sse] : []
      const enabled = entries.some(entry => isRecord(entry) && entry['enabled'] === true)
      if (!enabled) {
        report('server_side_encryption.enabled is not true.', 'Configure server_side_encryption { enabled = true } on the DynamoDB table.')
      }
      return
    }
    case 'google_storage_bucket': {
      const encryption = after['encryption']
      const hasEncryption = Array.isArray(encryption) ? encryption.length > 0 : isRecord(encryption)
      if (!hasEncryption) {
        report('encryption block with default_kms_key_name is absent.', 'Configure encryption { default_kms_key_name = ... } on the bucket.')
      }
      return
    }
    case 'azurerm_storage_account': {
      const httpsOnly = after['https_traffic_only_enabled'] ?? after['enable_https_traffic_only']
      if (httpsOnly === false) {
        report('HTTPS-only traffic enforcement is explicitly disabled.', 'Set https_traffic_only_enabled = true and min_tls_version = "TLS1_2".')
      }
      return
    }
    default: {
      const explicitEncrypted = after['encrypted'] ?? after['storage_encrypted']
      if (explicitEncrypted === false) {
        report('Encryption flag is explicitly false.', 'Enable encryption at rest on this resource.')
      }
    }
  }
}

function isTaggableResource(type: string, config: ResolvedConfig): boolean {
  if (!config.taggableResourcePrefixes.some(prefix => type.startsWith(prefix))) return false
  return !NON_TAGGABLE_SUFFIXES.some(suffix => type.endsWith(suffix))
}

function checkMissingTags(
  change: ParsedResourceChange,
  after: Record<string, unknown>,
  afterUnknown: Record<string, unknown>,
  config: ResolvedConfig,
  emit: (rule: IacRuleId, severity: IacFindingSeverity, summary: string, detail: string, remediation: string) => void,
): void {
  if (config.requiredTags.length === 0) return
  if (!isTaggableResource(change.type, config)) return
  if (afterUnknown['tags'] === true || afterUnknown['tags_all'] === true || afterUnknown['labels'] === true) return

  const merged = new Map<string, string>()
  for (const field of ['tags', 'tags_all', 'labels'] as const) {
    const raw = after[field]
    if (!isRecord(raw)) continue
    for (const [key, value] of Object.entries(raw)) {
      if (typeof value === 'string' && value.trim() !== '') merged.set(key.toLowerCase(), value)
    }
  }
  const missing = config.requiredTags.filter(tag => !merged.has(tag.toLowerCase()))
  if (missing.length > 0) {
    emit(
      'iac/missing-tags',
      'medium',
      `Missing required tag(s) [${missing.join(', ')}] on ${change.address}.`,
      `${change.type} lacks required operational tags: ${missing.join(', ')}.`,
      `Add ${missing.join(', ')} to the resource tags/labels or provider default_tags.`,
    )
  }
}

function collectEncryptedS3Buckets(changes: readonly ParsedResourceChange[]): Set<string> {
  const buckets = new Set<string>()
  for (const change of changes) {
    if (change.type !== 'aws_s3_bucket_server_side_encryption_configuration') continue
    if (!isMutatingKeep(change.change.actions) && !change.change.actions.includes('no-op')) continue
    const after = change.change.after
    if (isRecord(after) && typeof after['bucket'] === 'string' && after['bucket'].trim() !== '') {
      buckets.add(after['bucket'])
    }
    buckets.add(change.name)
  }
  return buckets
}

/**
 * Parse and review an OpenTofu / Terraform JSON execution plan (`tofu show -json` / `terraform show -json`).
 * @param planJson - raw JSON text of the execution plan.
 * @param config - resolved systems-pack configuration supplying limits, required tags, and security rules.
 * @returns structured findings, summary counts, pass/fail verdict, and evidence claim drafts.
 * @throws PackSystemsError `IAC_PLAN_TOO_LARGE` when the input exceeds `maxPlanBytes` or `maxPlanResources`, or
 *   `IAC_PLAN_INVALID` when the JSON is malformed or does not match the OpenTofu / Terraform plan format.
 */
export function reviewIacPlan(planJson: string, config: ResolvedConfig): IacPlanReviewResult {
  if (planJson.length > config.maxPlanBytes) {
    throw new PackSystemsError(
      `IaC plan JSON (${String(planJson.length)} chars) exceeds maxPlanBytes (${String(config.maxPlanBytes)}).`,
      'IAC_PLAN_TOO_LARGE',
    )
  }
  let parsedJson: unknown
  try {
    parsedJson = JSON.parse(planJson)
  } catch (error: unknown) {
    throw new PackSystemsError('IaC plan input is not valid JSON.', 'IAC_PLAN_INVALID', { cause: error })
  }
  const parsed = PLAN_SCHEMA.safeParse(parsedJson)
  if (!parsed.success) {
    const first = parsed.error.issues[0]
    const where = first === undefined ? 'root' : first.path.map(String).join('.') || 'root'
    throw new PackSystemsError(`IaC plan JSON is invalid at "${where}": ${first?.message ?? 'unexpected fields'}.`, 'IAC_PLAN_INVALID')
  }

  const changes = parsed.data.resource_changes ?? []
  if (changes.length > config.maxPlanResources) {
    throw new PackSystemsError(
      `IaC plan contains ${String(changes.length)} resource changes, exceeding maxPlanResources (${String(config.maxPlanResources)}).`,
      'IAC_PLAN_TOO_LARGE',
    )
  }

  const planHash = sha256Hex(planJson)
  const s3EncryptedBuckets = collectEncryptedS3Buckets(changes)
  const allFindings: IacPlanFinding[] = []

  let creates = 0
  let updates = 0
  let deletes = 0
  let replaces = 0

  for (const change of changes) {
    const actions = change.change.actions
    if (isReplace(actions)) replaces += 1
    else if (isDeleteOnly(actions)) deletes += 1
    else if (actions.includes('create')) creates += 1
    else if (actions.includes('update')) updates += 1

    let ordinal = 0
    const emit = (
      rule: IacRuleId,
      severity: IacFindingSeverity,
      summary: string,
      detail: string,
      remediation: string,
    ): void => {
      ordinal += 1
      allFindings.push({
        id: makeFindingId(rule, change.address, ordinal),
        rule,
        severity,
        address: change.address,
        resourceType: change.type,
        actions,
        summary,
        detail,
        remediation,
      })
    }

    checkDestructiveChanges(change, config, emit)

    if (isMutatingKeep(actions) && isRecord(change.change.after)) {
      const after = change.change.after
      const afterUnknown = isRecord(change.change.after_unknown) ? change.change.after_unknown : {}
      checkWideOpenIngress(change, after, config, emit)
      checkIamWildcards(change, after, emit)
      checkMissingEncryption(change, after, afterUnknown, s3EncryptedBuckets, config, emit)
      checkMissingTags(change, after, afterUnknown, config, emit)
    }
  }

  allFindings.sort((left, right) => {
    const sevDiff = SEVERITY_RANK[left.severity] - SEVERITY_RANK[right.severity]
    if (sevDiff !== 0) return sevDiff
    const addrDiff = left.address.localeCompare(right.address)
    if (addrDiff !== 0) return addrDiff
    return left.id.localeCompare(right.id)
  })

  let critical = 0
  let high = 0
  let medium = 0
  let low = 0
  for (const finding of allFindings) {
    switch (finding.severity) {
      case 'critical':
        critical += 1
        break
      case 'high':
        high += 1
        break
      case 'medium':
        medium += 1
        break
      case 'low':
        low += 1
        break
    }
  }

  const truncated = allFindings.length > config.maxFindings
  const findings = truncated ? allFindings.slice(0, config.maxFindings) : allFindings
  const evidenceClaims: IacEvidenceClaimDraft[] = findings.map(finding => ({
    text: `[${finding.severity.toUpperCase()} ${finding.rule}] ${finding.address}: ${finding.summary}`,
    kind: 'fact',
    confidence: 1,
    verifier: 'pack-systems/iac-plan-reviewer',
    rule: finding.rule,
    address: finding.address,
    severity: finding.severity,
    sourceHash: planHash,
  }))

  return {
    ...(parsed.data.format_version === undefined ? {} : { formatVersion: parsed.data.format_version }),
    ...(parsed.data.terraform_version === undefined ? {} : { terraformVersion: parsed.data.terraform_version }),
    planHash,
    summary: {
      totalChanges: changes.length,
      creates,
      updates,
      deletes,
      replaces,
      critical,
      high,
      medium,
      low,
      passed: critical === 0 && high === 0,
    },
    findings,
    truncated,
    evidenceClaims,
  }
}
