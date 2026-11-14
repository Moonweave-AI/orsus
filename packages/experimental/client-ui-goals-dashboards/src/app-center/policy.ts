/**
 * App center policy checks. The saved document names MCP action classes, allowed residents, and the owning side of
 * each external project field. It has no command, header, token, or key field.
 */

/** Action classes stored for an MCP server. They match the resident autonomy classes. */
export const ACTION_CLASSES = [
  'read', 'write-domain', 'task', 'message-agent', 'message-human',
  'external-send', 'merge-deploy', 'spend', 'workforce',
] as const

/** One autonomy class an MCP server may declare. */
export type McpActionClass = (typeof ACTION_CLASSES)[number]

/** Which side owns one synchronized project field. */
export const OWNING_SIDES = ['space', 'external'] as const

/** Owning side of one external project field. */
export type OwningSide = (typeof OWNING_SIDES)[number]

/** Stable rejection codes. Callers switch on these, not on prose. */
export const POLICY_ISSUES = [
  'not-object', 'unknown-field', 'revision', 'servers-shape', 'too-many-servers', 'server-name',
  'duplicate-server', 'action-class', 'residents-shape', 'resident-id', 'duplicate-resident',
  'too-many-residents', 'sync-shape', 'too-many-sync', 'sync-tool', 'sync-field', 'owning-side',
  'duplicate-sync',
] as const

/** One policy rejection. */
export type PolicyIssue = (typeof POLICY_ISSUES)[number]

/** Caps applied to one document. */
export interface AppCenterLimits {
  /** Most MCP server rows. */
  readonly maxServers: number
  /** Most resident ids on one server. */
  readonly maxResidents: number
  /** Most sync rows. */
  readonly maxSyncFields: number
}

/** Action class and residents allowed to use one MCP server name. */
export interface McpServerPolicy {
  /** `serverName` of an MCP client instance. */
  readonly serverName: string
  /** Class applied to that server's tools. */
  readonly actionClass: McpActionClass
  /** Resident ids allowed to use the server. An empty list allows every resident; otherwise the autonomy gate denies other residents. */
  readonly allowedResidents: readonly string[]
}

/** One external project field and the side that owns it. */
export interface SyncFieldPolicy {
  /** External tool name. */
  readonly tool: string
  /** Field name inside that tool. */
  readonly field: string
  /** Side whose value wins. */
  readonly owner: OwningSide
}

/** The two lists the owner may edit. */
export interface AppCenterPolicy {
  /** MCP server rows. */
  readonly mcpServers: readonly McpServerPolicy[]
  /** Sync declarations. */
  readonly syncFields: readonly SyncFieldPolicy[]
}

/** A policy document, or the code that rejected it. */
export type PolicyResult =
  | { readonly ok: true; readonly value: AppCenterPolicy }
  | { readonly ok: false; readonly issue: PolicyIssue }

/** A replace call, or the code that rejected it. */
export type ReplaceResult =
  | { readonly ok: true; readonly revision: string; readonly value: AppCenterPolicy }
  | { readonly ok: false; readonly issue: PolicyIssue }

const SERVER_NAME = /^[A-Za-z0-9_-]{1,32}$/
const IDENTIFIER = /^[A-Za-z0-9._-]{1,64}$/
const REVISION = /^(?:withheld|[1-9][0-9]{0,7}:[0-9a-f]{1,8}|0:[0-9a-f]{1,8})$/
const ISSUE_SET = new Set<string>(POLICY_ISSUES)

/**
 * Whether a string is a known policy rejection.
 * @param value - candidate code.
 * @returns true when the code is one of {@link POLICY_ISSUES}.
 */
export function isPolicyIssue(value: string): value is PolicyIssue {
  return ISSUE_SET.has(value)
}

/**
 * Fingerprint a policy so a later replace can detect a newer document.
 * @param policy - the document currently shown.
 * @returns length and FNV-1a of its JSON, or `withheld` is never produced here.
 */
export function revisionOf(policy: AppCenterPolicy): string {
  const text = JSON.stringify(policy)
  let hash = 2166136261
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index)
    hash = Math.imul(hash, 16777619)
  }
  return `${text.length}:${(hash >>> 0).toString(16)}`
}

/**
 * Accept a replace body and its revision fence.
 * @param input - untrusted JSON.
 * @param limits - deployment caps.
 * @returns the policy, or the first rejection.
 */
export function parseReplace(input: unknown, limits: AppCenterLimits): ReplaceResult {
  if (!isRecord(input)) return reject('not-object')
  if (!sameKeys(input, ['expectedRevision', 'mcpServers', 'syncFields'])) return reject('unknown-field')
  const revision = input.expectedRevision
  if (typeof revision !== 'string' || !REVISION.test(revision)) return reject('revision')
  const policy = parsePolicy({ mcpServers: input.mcpServers, syncFields: input.syncFields }, limits)
  if (!policy.ok) return policy
  return { ok: true, revision, value: policy.value }
}

/**
 * Accept the two editable lists.
 * @param input - untrusted JSON object.
 * @param limits - deployment caps.
 * @returns a detached policy, or the first rejection.
 */
export function parsePolicy(input: unknown, limits: AppCenterLimits): PolicyResult {
  if (!isRecord(input)) return reject('not-object')
  if (!sameKeys(input, ['mcpServers', 'syncFields'])) return reject('unknown-field')
  const servers = parseServers(input.mcpServers, limits)
  if (!servers.ok) return servers
  const fields = parseSync(input.syncFields, limits)
  if (!fields.ok) return fields
  return { ok: true, value: { mcpServers: servers.value, syncFields: fields.value } }
}

function parseServers(input: unknown, limits: AppCenterLimits): PolicyResultOf<readonly McpServerPolicy[]> {
  if (!Array.isArray(input)) return reject('servers-shape')
  if (input.length > limits.maxServers) return reject('too-many-servers')
  const names = new Set<string>()
  const value: McpServerPolicy[] = []
  for (const row of input) {
    const parsed = parseServer(row, limits, names)
    if (!parsed.ok) return parsed
    value.push(parsed.value)
  }
  return { ok: true, value }
}

function parseServer(
  input: unknown, limits: AppCenterLimits, names: Set<string>,
): PolicyResultOf<McpServerPolicy> {
  if (!isRecord(input)) return reject('servers-shape')
  if (!sameKeys(input, ['serverName', 'actionClass', 'allowedResidents'])) return reject('unknown-field')
  if (typeof input.serverName !== 'string' || !SERVER_NAME.test(input.serverName)) return reject('server-name')
  if (names.has(input.serverName)) return reject('duplicate-server')
  const actionClass = actionOf(input.actionClass)
  if (actionClass === undefined) return reject('action-class')
  const residents = parseResidents(input.allowedResidents, limits)
  if (!residents.ok) return residents
  names.add(input.serverName)
  return { ok: true, value: { serverName: input.serverName, actionClass, allowedResidents: residents.value } }
}

function parseResidents(input: unknown, limits: AppCenterLimits): PolicyResultOf<readonly string[]> {
  if (!Array.isArray(input)) return reject('residents-shape')
  if (input.length > limits.maxResidents) return reject('too-many-residents')
  const seen = new Set<string>()
  const value: string[] = []
  for (const resident of input) {
    if (typeof resident !== 'string' || !IDENTIFIER.test(resident)) return reject('resident-id')
    if (seen.has(resident)) return reject('duplicate-resident')
    seen.add(resident)
    value.push(resident)
  }
  return { ok: true, value }
}

function parseSync(input: unknown, limits: AppCenterLimits): PolicyResultOf<readonly SyncFieldPolicy[]> {
  if (!Array.isArray(input)) return reject('sync-shape')
  if (input.length > limits.maxSyncFields) return reject('too-many-sync')
  const keys = new Set<string>()
  const value: SyncFieldPolicy[] = []
  for (const row of input) {
    const parsed = parseSyncRow(row, keys)
    if (!parsed.ok) return parsed
    value.push(parsed.value)
  }
  return { ok: true, value }
}

function parseSyncRow(input: unknown, keys: Set<string>): PolicyResultOf<SyncFieldPolicy> {
  if (!isRecord(input)) return reject('sync-shape')
  if (!sameKeys(input, ['tool', 'field', 'owner'])) return reject('unknown-field')
  if (typeof input.tool !== 'string' || !IDENTIFIER.test(input.tool)) return reject('sync-tool')
  if (typeof input.field !== 'string' || !IDENTIFIER.test(input.field)) return reject('sync-field')
  const owner = ownerOf(input.owner)
  if (owner === undefined) return reject('owning-side')
  const key = `${input.tool}\0${input.field}`
  if (keys.has(key)) return reject('duplicate-sync')
  keys.add(key)
  return { ok: true, value: { tool: input.tool, field: input.field, owner } }
}

function actionOf(value: unknown): McpActionClass | undefined {
  if (typeof value !== 'string') return undefined
  for (const action of ACTION_CLASSES) if (action === value) return action
  return undefined
}

function ownerOf(value: unknown): OwningSide | undefined {
  if (typeof value !== 'string') return undefined
  for (const owner of OWNING_SIDES) if (owner === value) return owner
  return undefined
}

type PolicyResultOf<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly issue: PolicyIssue }

function reject(issue: PolicyIssue): { readonly ok: false; readonly issue: PolicyIssue } {
  return { ok: false, issue }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function sameKeys(value: Record<string, unknown>, expected: readonly string[]): boolean {
  const actual = Object.keys(value)
  if (actual.length !== expected.length) return false
  return expected.every(key => actual.includes(key))
}
