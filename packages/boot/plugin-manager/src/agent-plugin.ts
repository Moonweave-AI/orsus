/**
 * Canonical Agent Plugins 1.1.0 loader, validator, component isolator, and atomic staging installer.
 * Bundles immutable local schema rules (never fetches `$schema` over the network) and enforces strict
 * filesystem root containment, per-component failure isolation, and zero-residue teardown.
 * @module @moonweaveai/orsus-plugin-manager/agent-plugin
 */

import { createHash, randomUUID } from 'node:crypto'
import { cp, lstat, mkdir, readdir, readFile, readlink, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { renameWithRetry } from '@moonweaveai/orsus-atomic-write'

/** Pinned Agent Plugins specification version implemented by this module. */
export const AGENT_PLUGINS_VERSION = '1.1.0'

/** Canonical `$schema` identifier for Agent Plugins 1.1.0 `plugin.json`. */
export const AGENT_PLUGINS_PLUGIN_SCHEMA = 'https://agent-plugins.org/schemas/1.1.0/plugin.schema.json'

/** Canonical `$schema` identifier for Agent Plugins 1.1.0 `mcp.json`. */
export const AGENT_PLUGINS_MCP_SCHEMA = 'https://agent-plugins.org/schemas/1.1.0/mcp.schema.json'

/** Canonical `$schema` identifier for Agent Plugins 1.1.0 `hooks.json`. */
export const AGENT_PLUGINS_HOOKS_SCHEMA = 'https://agent-plugins.org/schemas/1.1.0/hooks.schema.json'

/** Closed set of portable hook event names defined by Agent Plugins 1.1.0. */
export const AGENT_PLUGINS_HOOK_EVENTS = [
  'SessionStart',
  'UserPromptSubmit',
  'PreToolUse',
  'PostToolUse',
  'Stop',
] as const

/** One portable hook event name defined by Agent Plugins 1.1.0. */
export type AgentPluginHookEvent = (typeof AGENT_PLUGINS_HOOK_EVENTS)[number]

/** Supported MCP transport discriminants defined by Agent Plugins 1.1.0. */
export type AgentPluginMcpTransport = 'stdio' | 'streamable-http' | 'sse'

/** Failure/warning scope matching Agent Plugins 1.1.0 §4.1, §5.2, §6.2, §7, and §11.3 boundaries. */
export type AgentPluginDiagnosticScope =
  | 'plugin'
  | 'manifest'
  | 'skills'
  | 'skill'
  | 'mcp'
  | 'mcp-server'
  | 'hooks'
  | 'hook-event'
  | 'hook'
  | 'assets'
  | 'icon'
  | 'extension'

/** Structured diagnostic produced while validating, loading, or activating an Agent Plugin. */
export interface AgentPluginDiagnostic {
  readonly severity: 'warning' | 'error'
  readonly scope: AgentPluginDiagnosticScope
  readonly code: string
  readonly path: string
  readonly message: string
}

/** Optional `author` metadata object in Agent Plugins 1.1.0 `plugin.json`. */
export interface AgentPluginAuthor {
  readonly name?: string
  readonly email?: string
  readonly url?: string
}

/** Validated Agent Plugins 1.1.0 `plugin.json` manifest. */
export interface AgentPluginManifest {
  readonly $schema: typeof AGENT_PLUGINS_PLUGIN_SCHEMA
  readonly name: string
  readonly displayName?: string
  readonly version?: string
  readonly description?: string
  readonly author?: AgentPluginAuthor
  readonly homepage?: string
  readonly repository?: string
  readonly license?: string
  readonly privacyPolicyUrl?: string
  readonly termsOfServiceUrl?: string
  readonly keywords?: readonly string[]
  readonly extensions?: Readonly<Record<string, Readonly<Record<string, unknown>>>>
}

/** Validated stdio MCP server entry from `mcp.json`. */
export interface AgentPluginStdioMcpServer {
  readonly name: string
  readonly type: 'stdio'
  readonly command: string
  readonly resolvedCommand: string
  readonly args: readonly string[]
  readonly env: Readonly<Record<string, string>>
  readonly cwd: string
  readonly extensions?: Readonly<Record<string, Readonly<Record<string, unknown>>>>
}

/** Validated remote MCP server entry (`streamable-http` or legacy `sse`) from `mcp.json`. */
export interface AgentPluginRemoteMcpServer {
  readonly name: string
  readonly type: 'streamable-http' | 'sse'
  readonly url: string
  readonly headers: Readonly<Record<string, string>>
  readonly extensions?: Readonly<Record<string, Readonly<Record<string, unknown>>>>
}

/** Closed union of validated MCP server entries from `mcp.json`. */
export type AgentPluginMcpServer = AgentPluginStdioMcpServer | AgentPluginRemoteMcpServer

/** Validated portable hook handler entry from `hooks.json`. */
export interface AgentPluginHookHandler {
  readonly command: string
  readonly resolvedCommand: string
  readonly args: readonly string[]
  readonly extensions?: Readonly<Record<string, Readonly<Record<string, unknown>>>>
}

/** Discovered immediate-child skill entry inside `skills/<name>/SKILL.md`. */
export interface AgentPluginSkillEntry {
  readonly name: string
  readonly dir: string
  readonly skillMdPath: string
}

/** Fully isolated load snapshot of an Agent Plugins 1.1.0 directory. */
export interface LoadedAgentPlugin {
  readonly root: string
  readonly pluginDataDir: string
  readonly manifest: AgentPluginManifest
  readonly skills: readonly AgentPluginSkillEntry[]
  readonly mcpServers: readonly AgentPluginMcpServer[]
  readonly hooks: Readonly<Partial<Record<AgentPluginHookEvent, readonly AgentPluginHookHandler[]>>>
  readonly iconPath?: string
  readonly extensionDirs: Readonly<Record<string, string>>
  readonly diagnostics: readonly AgentPluginDiagnostic[]
}

/** Result of loading an Agent Plugin directory; fatal manifest/root violations return `ok: false`. */
export type AgentPluginLoadResult =
  | { readonly ok: true; readonly plugin: LoadedAgentPlugin }
  | { readonly ok: false; readonly diagnostics: readonly AgentPluginDiagnostic[] }

/** Options controlling local Agent Plugin discovery and validation. */
export interface LoadAgentPluginOptions {
  /** Writable client-managed `PLUGIN_DATA` directory; defaults to `<pluginDir>/.plugin-data` when omitted. */
  readonly pluginDataDir?: string
  /** Enabled portable component types; omitted types are ignored without error per §11.2. */
  readonly components?: {
    readonly skills?: boolean
    readonly mcp?: boolean
    readonly hooks?: boolean
    readonly icons?: boolean
  }
  /** MCP transports supported by the host; defaults to `['stdio', 'streamable-http']` (§7.2.1). */
  readonly supportedTransports?: readonly AgentPluginMcpTransport[]
  /** Recognized lowercase icon extensions beyond mandatory PNG (defaults to `['png', 'svg', 'webp']`). */
  readonly supportedIconExtensions?: readonly string[]
  /** Maximum JSON/SKILL file bytes read during loading (defaults to 2 MiB). */
  readonly maxFileBytes?: number
  /** Optional `ctx.skills`-owned validator; returning an error string skips only that skill. */
  readonly validateSkill?: (skill: AgentPluginSkillEntry) => string | undefined | Promise<string | undefined>
}

/** Active pointer written atomically when staging succeeds. */
export interface AgentPluginPointer {
  readonly name: string
  readonly version?: string
  readonly activeRoot: string
  readonly pluginDataDir: string
  readonly updatedAt: string
  /** Immutable `sha256:<hex>` tree digest of the active release. */
  readonly digest?: string
  /** Persisted activation state; defaults to `true` when absent for older pointers. */
  readonly enabled?: boolean
  /** Verified origin identifier (for example marketplace, git URL, or local path). */
  readonly source?: string
  /** Prior release directory retained for atomic rollback after an update. */
  readonly previousRoot?: string
  /** Prior release version retained for atomic rollback after an update. */
  readonly previousVersion?: string
  /** Prior release `sha256:<hex>` digest verified before rollback restores it. */
  readonly previousDigest?: string
}

/** Options controlling atomic staging, drift checks, source stability, and isolated health checks. */
export interface StageAgentPluginOptions extends Omit<LoadAgentPluginOptions, 'pluginDataDir'> {
  /** Cancellation signal checked before staging, before release rename, and before pointer swap. */
  readonly signal?: AbortSignal
  /** Expected `plugin.json` name; rejects cross-name installs or updates. */
  readonly expectedName?: string
  /** Expected `plugin.json` version; rejects version drift before switching `active.json`. */
  readonly expectedVersion?: string
  /** Expected `sha256:<hex>` release tree digest; rejects content drift before and after release rename. */
  readonly expectedDigest?: string
  /** Origin identifier recorded in `active.json`; cross-source updates require `allowSourceChange: true`. */
  readonly source?: string
  /** Explicit approval to replace an active plugin from a different `source`. */
  readonly allowSourceChange?: boolean
  /** Initial persisted `enabled` flag; defaults to the prior pointer's `enabled` value or `true`. */
  readonly enabled?: boolean
  /** Isolated pre-swap health check invoked on the staged release before updating `active.json`. */
  readonly healthCheck?: (plugin: LoadedAgentPlugin) => void | Promise<void>
}

/** Result of staging, validating, and atomically activating an Agent Plugin package. */
export type StageAgentPluginResult =
  | { readonly ok: true; readonly pointer: AgentPluginPointer; readonly plugin: LoadedAgentPlugin }
  | { readonly ok: false; readonly diagnostics: readonly AgentPluginDiagnostic[]; readonly rolledBack: true }

/** Result of rolling back `active.json` to the retained previous release. */
export type RollbackAgentPluginResult =
  | { readonly ok: true; readonly pointer: AgentPluginPointer; readonly plugin: LoadedAgentPlugin }
  | { readonly ok: false; readonly diagnostics: readonly AgentPluginDiagnostic[] }

/** Result of persisting `enabled` in `active.json` under the install lock. */
export type SetAgentPluginEnabledResult =
  | { readonly ok: true; readonly pointer: AgentPluginPointer }
  | { readonly ok: false; readonly diagnostics: readonly AgentPluginDiagnostic[] }

/** Options controlling reference-checked Agent Plugin uninstallation. */
export interface UninstallAgentPluginOptions {
  /** Active caller references (for example schedules, threads, or Agents) that block removal while non-empty. */
  readonly activeReferences?: readonly string[]
  /** Remove client-managed `data/` (`PLUGIN_DATA`) alongside releases; defaults to `false`. */
  readonly removeData?: boolean
}

/** Result of reference-checked Agent Plugin uninstallation. */
export type UninstallAgentPluginResult =
  | { readonly ok: true; readonly removedReleases: boolean; readonly removedData: boolean }
  | { readonly ok: false; readonly diagnostics: readonly AgentPluginDiagnostic[] }

type AgentPluginDisposer = () => void | Promise<void>

/** Registration callbacks invoked per loaded component when activating an Agent Plugin. */
export interface AgentPluginActivationHooks {
  /** Register one discovered skill and return its cleanup disposer. */
  readonly registerSkill?: (skill: AgentPluginSkillEntry, plugin: LoadedAgentPlugin) => AgentPluginDisposer | Promise<AgentPluginDisposer>
  /** Register one validated MCP server and return its cleanup disposer. */
  readonly registerMcpServer?: (
    server: AgentPluginMcpServer,
    plugin: LoadedAgentPlugin,
  ) => AgentPluginDisposer | Promise<AgentPluginDisposer>
  /** Register one validated hook handler and return its cleanup disposer. */
  readonly registerHook?: (
    event: AgentPluginHookEvent,
    handler: AgentPluginHookHandler,
    plugin: LoadedAgentPlugin,
  ) => AgentPluginDisposer | Promise<AgentPluginDisposer>
}

/** Handle returned by {@link activateAgentPlugin} for deterministic zero-residue teardown. */
export interface ActivatedAgentPlugin {
  readonly plugin: LoadedAgentPlugin
  readonly diagnostics: readonly AgentPluginDiagnostic[]
  /** Run every registered disposer in reverse order so zero listeners, tools, hooks, or timers remain. */
  dispose(): Promise<void>
}

const DEFAULT_MAX_FILE_BYTES = 2 * 1024 * 1024
const PLUGIN_DIGEST_RE = /^sha256:[0-9a-f]{64}$/
const MAX_DIGEST_ENTRIES = 10_000
const MAX_DIGEST_TOTAL_BYTES = 64 * 1024 * 1024
const PLUGIN_NAME_MAX = 64
const PLUGIN_NAME_START = /^[a-z0-9]/
const PLUGIN_NAME_INVALID = /[^a-z0-9.-]|[.-]$|--|[.][.]/
const REVERSE_DOMAIN_RE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i
const PLACEHOLDER_RE = /\$\{(PLUGIN_ROOT|PLUGIN_DATA)\}/g
const HTTP_HEADER_NAME_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/
const WHITESPACE_OR_CONTROL_RE = /[\s\u0000-\u0008\u000e-\u001f\u007f]/
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

const PERMITTED_MANIFEST_KEYS = new Set([
  '$schema',
  'name',
  'displayName',
  'version',
  'description',
  'author',
  'homepage',
  'repository',
  'license',
  'privacyPolicyUrl',
  'termsOfServiceUrl',
  'keywords',
  'extensions',
])
const PERMITTED_AUTHOR_KEYS = new Set(['name', 'email', 'url'])
const PERMITTED_MCP_TOP_KEYS = new Set(['$schema', 'mcpServers'])
const PERMITTED_STDIO_KEYS = new Set(['type', 'command', 'args', 'env', 'cwd', 'extensions'])
const PERMITTED_REMOTE_KEYS = new Set(['type', 'url', 'headers', 'extensions'])
const PERMITTED_HOOKS_TOP_KEYS = new Set(['$schema', 'hooks'])
const PERMITTED_HANDLER_KEYS = new Set(['command', 'args', 'extensions'])
const PORTABLE_HOOK_EVENT_SET = new Set<string>(AGENT_PLUGINS_HOOK_EVENTS)

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isWithinDir(rootReal: string, candidateReal: string, allowRootEqual: boolean): boolean {
  const rel = relative(rootReal, candidateReal)
  if (rel === '') return allowRootEqual
  return !rel.startsWith('..') && !isAbsolute(rel)
}

function isLoopbackHost(hostname: string): boolean {
  const normalized = hostname.toLowerCase().replace(/^\[|\]$/g, '')
  if (normalized === 'localhost' || normalized === '::1') return true
  const octets = normalized.split('.')
  if (octets.length !== 4) return false
  const nums = octets.map(part => (/^\d+$/.test(part) ? Number(part) : Number.NaN))
  return nums[0] === 127 && nums.every(n => Number.isInteger(n) && n >= 0 && n <= 255)
}

function diagnostic(
  severity: 'warning' | 'error',
  scope: AgentPluginDiagnosticScope,
  code: string,
  path: string,
  message: string,
): AgentPluginDiagnostic {
  return { severity, scope, code, path, message }
}

/**
 * Expand exact `${PLUGIN_ROOT}` and `${PLUGIN_DATA}` occurrences in one non-recursive pass (§9.2).
 * Unrecognized placeholder-like sequences remain literal.
 * @param value - raw configuration string.
 * @param pluginRoot - absolute filesystem-resolved `PLUGIN_ROOT`.
 * @param pluginData - absolute filesystem-resolved `PLUGIN_DATA`.
 * @returns expanded string without re-scanning replacement text.
 */
export function expandPluginPlaceholders(value: string, pluginRoot: string, pluginData: string): string {
  return value.replace(PLACEHOLDER_RE, (_match, key: string) => key === 'PLUGIN_ROOT' ? pluginRoot : pluginData)
}

/**
 * Choose the presentation name for a plugin manifest (§5.4), preferring non-blank `displayName` over `name`.
 * @param manifest - validated plugin manifest.
 * @returns human-readable label for UI display.
 */
export function agentPluginDisplayName(manifest: Pick<AgentPluginManifest, 'name' | 'displayName'>): string {
  return manifest.displayName !== undefined && manifest.displayName.trim() !== ''
    ? manifest.displayName
    : manifest.name
}

/**
 * Merge plugin-configured HTTP headers with client-generated headers (§7.2.1).
 * Client headers always win on case-insensitive name collisions.
 * @param configured - validated literal headers from `mcp.json`.
 * @param clientHeaders - HTTP, MCP, or authorization headers generated by the client.
 * @returns merged header record with client precedence enforced.
 */
export function mergeAgentPluginMcpHeaders(
  configured: Readonly<Record<string, string>>,
  clientHeaders: Readonly<Record<string, string>>,
): Record<string, string> {
  const clientKeys = new Set(Object.keys(clientHeaders).map(key => key.toLowerCase()))
  const merged: Record<string, string> = {}
  for (const [key, value] of Object.entries(configured)) {
    if (!clientKeys.has(key.toLowerCase())) merged[key] = value
  }
  for (const [key, value] of Object.entries(clientHeaders)) {
    merged[key] = value
  }
  return merged
}

/**
 * Validate whether a string satisfies Agent Plugins 1.1.0 §5.5 portable plugin name rules.
 * @param name - candidate plugin name.
 * @returns `true` when `name` is 1-64 lowercase alphanumeric/`-`/`.` chars with alphanumeric endpoints and no `--`/`..`.
 */
export function isValidAgentPluginName(name: string): boolean {
  return name.length >= 1
    && name.length <= PLUGIN_NAME_MAX
    && PLUGIN_NAME_START.test(name)
    && !PLUGIN_NAME_INVALID.test(name)
}

function validateExtensionsObject(
  value: unknown,
  scope: AgentPluginDiagnosticScope,
  path: string,
  diagnostics: AgentPluginDiagnostic[],
): Readonly<Record<string, Readonly<Record<string, unknown>>>> | undefined {
  if (value === undefined) return undefined
  if (!isPlainObject(value)) {
    diagnostics.push(diagnostic('error', scope, 'extensions-not-object', path, `${path} must be an object keyed by reverse-domain namespace.`))
    return undefined
  }
  const out: Record<string, Readonly<Record<string, unknown>>> = {}
  for (const [ns, entry] of Object.entries(value)) {
    if (!isPlainObject(entry)) {
      diagnostics.push(diagnostic('error', scope, 'extension-namespace-not-object', `${path}.${ns}`, `${path}.${ns} must be an object.`))
      return undefined
    }
    if (!REVERSE_DOMAIN_RE.test(ns)) {
      diagnostics.push(diagnostic(
        'warning',
        'extension',
        'extension-namespace-format',
        `${path}.${ns}`,
        `Extension namespace "${ns}" should use reverse-domain notation.`,
      ))
    }
    out[ns] = entry
  }
  return out
}

/**
 * Validate an Agent Plugins 1.1.0 `plugin.json` value against the bundled closed schema (§5.2–§5.6).
 * Unknown top-level properties produce warnings and are ignored; every other violation is fatal.
 * @param raw - parsed JSON value from `plugin.json`.
 * @returns validated manifest (when `ok: true`) and all diagnostics.
 */
export function validateAgentPluginManifest(
  raw: unknown,
): { readonly ok: true; readonly manifest: AgentPluginManifest; readonly diagnostics: readonly AgentPluginDiagnostic[] }
  | { readonly ok: false; readonly diagnostics: readonly AgentPluginDiagnostic[] } {
  const diagnostics: AgentPluginDiagnostic[] = []
  if (!isPlainObject(raw)) {
    return {
      ok: false,
      diagnostics: [diagnostic('error', 'manifest', 'manifest-not-object', 'plugin.json', 'plugin.json must be a JSON object.')],
    }
  }

  for (const key of Object.keys(raw)) {
    if (!PERMITTED_MANIFEST_KEYS.has(key)) {
      diagnostics.push(diagnostic(
        'warning',
        'manifest',
        'unknown-top-level-field',
        `plugin.json.${key}`,
        `Unknown top-level manifest field "${key}" was ignored; put custom fields under "extensions".`,
      ))
    }
  }

  const schema = raw['$schema']
  if (typeof schema !== 'string' || schema === '') {
    diagnostics.push(diagnostic('error', 'manifest', 'missing-schema', 'plugin.json.$schema', 'Required field "$schema" must be a non-empty string.'))
  } else if (schema !== AGENT_PLUGINS_PLUGIN_SCHEMA) {
    diagnostics.push(diagnostic(
      'error',
      'manifest',
      'unsupported-schema-version',
      'plugin.json.$schema',
      `Unsupported Agent Plugins manifest schema "${schema}"; expected "${AGENT_PLUGINS_PLUGIN_SCHEMA}".`,
    ))
  }

  const name = raw['name']
  if (typeof name !== 'string' || !isValidAgentPluginName(name)) {
    diagnostics.push(diagnostic(
      'error',
      'manifest',
      'invalid-plugin-name',
      'plugin.json.name',
      'Required field "name" must be 1-64 lowercase alphanumeric, hyphen, or period characters with alphanumeric endpoints and no "--" or "..".',
    ))
  }

  const stringFields = [
    'displayName',
    'version',
    'description',
    'homepage',
    'repository',
    'license',
    'privacyPolicyUrl',
    'termsOfServiceUrl',
  ] as const
  for (const field of stringFields) {
    if (Object.hasOwn(raw, field) && typeof raw[field] !== 'string') {
      diagnostics.push(diagnostic('error', 'manifest', 'invalid-field-type', `plugin.json.${field}`, `Field "${field}" must be a string.`))
    }
  }

  let author: AgentPluginAuthor | undefined
  if (Object.hasOwn(raw, 'author')) {
    const rawAuthor = raw['author']
    if (!isPlainObject(rawAuthor)) {
      diagnostics.push(diagnostic('error', 'manifest', 'invalid-author', 'plugin.json.author', 'Field "author" must be an object.'))
    } else {
      for (const [key, value] of Object.entries(rawAuthor)) {
        if (!PERMITTED_AUTHOR_KEYS.has(key)) {
          diagnostics.push(diagnostic('error', 'manifest', 'unknown-author-field', `plugin.json.author.${key}`, `Unknown field "${key}" in author.`))
        } else if (typeof value !== 'string') {
          diagnostics.push(diagnostic('error', 'manifest', 'invalid-author-field', `plugin.json.author.${key}`, `Field "author.${key}" must be a string.`))
        }
      }
      author = {
        ...(typeof rawAuthor['name'] === 'string' ? { name: rawAuthor['name'] } : {}),
        ...(typeof rawAuthor['email'] === 'string' ? { email: rawAuthor['email'] } : {}),
        ...(typeof rawAuthor['url'] === 'string' ? { url: rawAuthor['url'] } : {}),
      }
    }
  }

  let keywords: string[] | undefined
  if (Object.hasOwn(raw, 'keywords')) {
    const rawKeywords = raw['keywords']
    if (!Array.isArray(rawKeywords) || !rawKeywords.every((item): item is string => typeof item === 'string')) {
      diagnostics.push(diagnostic('error', 'manifest', 'invalid-keywords', 'plugin.json.keywords', 'Field "keywords" must be an array of strings.'))
    } else {
      keywords = rawKeywords
    }
  }

  let extensions: Readonly<Record<string, Readonly<Record<string, unknown>>>> | undefined
  if (Object.hasOwn(raw, 'extensions')) {
    extensions = validateExtensionsObject(raw['extensions'], 'manifest', 'plugin.json.extensions', diagnostics)
  }

  if (diagnostics.some(item => item.severity === 'error')) {
    return { ok: false, diagnostics }
  }

  const manifest: AgentPluginManifest = {
    $schema: AGENT_PLUGINS_PLUGIN_SCHEMA,
    name: name as string,
    ...(typeof raw['displayName'] === 'string' ? { displayName: raw['displayName'] } : {}),
    ...(typeof raw['version'] === 'string' ? { version: raw['version'] } : {}),
    ...(typeof raw['description'] === 'string' ? { description: raw['description'] } : {}),
    ...(author === undefined ? {} : { author }),
    ...(typeof raw['homepage'] === 'string' ? { homepage: raw['homepage'] } : {}),
    ...(typeof raw['repository'] === 'string' ? { repository: raw['repository'] } : {}),
    ...(typeof raw['license'] === 'string' ? { license: raw['license'] } : {}),
    ...(typeof raw['privacyPolicyUrl'] === 'string' ? { privacyPolicyUrl: raw['privacyPolicyUrl'] } : {}),
    ...(typeof raw['termsOfServiceUrl'] === 'string' ? { termsOfServiceUrl: raw['termsOfServiceUrl'] } : {}),
    ...(keywords === undefined ? {} : { keywords }),
    ...(extensions === undefined ? {} : { extensions }),
  }
  return { ok: true, manifest, diagnostics }
}

type InspectedEntry =
  | { readonly exists: false }
  | { readonly exists: true; readonly real: string; readonly isFile: boolean; readonly isDirectory: boolean }

async function inspectEntry(path: string): Promise<InspectedEntry> {
  try {
    await lstat(path)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'ENOTDIR') return { exists: false }
    throw error
  }
  const resolved = await realpath(path)
  const info = await stat(resolved)
  return { exists: true, real: resolved, isFile: info.isFile(), isDirectory: info.isDirectory() }
}

async function readBoundedFile(path: string, maxFileBytes: number): Promise<string> {
  const info = await stat(path)
  if (!info.isFile()) throw new Error('not a regular file')
  if (info.size > maxFileBytes) throw new Error(`exceeds maximum file size of ${String(maxFileBytes)} bytes`)
  return await readFile(path, 'utf8')
}

async function resolveCommandToken(
  command: string,
  rootReal: string,
): Promise<{ readonly ok: true; readonly resolvedCommand: string } | { readonly ok: false; readonly reason: string }> {
  if (command === '' || WHITESPACE_OR_CONTROL_RE.test(command)) {
    return { ok: false, reason: 'command must be a single non-empty executable token without whitespace' }
  }
  if (command.includes('${')) {
    return { ok: false, reason: 'command must not contain placeholder expressions' }
  }
  if (command.includes('\\')) {
    return { ok: false, reason: 'command must not contain backslashes' }
  }
  if (command.startsWith('./')) {
    const candidate = resolve(rootReal, command)
    let resolved: string
    try {
      resolved = await realpath(candidate)
    } catch (error) {
      return { ok: false, reason: `relative command cannot be resolved: ${(error as Error).message}` }
    }
    if (!isWithinDir(rootReal, resolved, false)) {
      return { ok: false, reason: 'relative command resolves outside the plugin root' }
    }
    const info = await stat(resolved).catch(() => undefined)
    if (info === undefined || !info.isFile()) {
      return { ok: false, reason: 'relative command must resolve to a regular file' }
    }
    return { ok: true, resolvedCommand: resolved }
  }
  if (isAbsolute(command) || command.includes('/')) {
    return { ok: false, reason: 'command must be a bare executable name or a "./" plugin-relative path' }
  }
  return { ok: true, resolvedCommand: command }
}

async function resolveMcpCwd(
  rawCwd: string | undefined,
  rootReal: string,
  dataReal: string,
): Promise<{ readonly ok: true; readonly cwd: string } | { readonly ok: false; readonly reason: string }> {
  if (rawCwd === undefined) return { ok: true, cwd: rootReal }
  if (CONTROL_CHAR_RE.test(rawCwd) || rawCwd.includes('\\')) {
    return { ok: false, reason: 'cwd contains unsafe characters' }
  }
  const isDataRooted = rawCwd === '${PLUGIN_DATA}' || rawCwd.startsWith('${PLUGIN_DATA}/')
  const isPluginRooted = rawCwd.startsWith('./') || rawCwd === '${PLUGIN_ROOT}' || rawCwd.startsWith('${PLUGIN_ROOT}/')
  if (!isDataRooted && !isPluginRooted) {
    return { ok: false, reason: 'cwd must start with "./", "${PLUGIN_ROOT}", or "${PLUGIN_DATA}"' }
  }
  const expanded = expandPluginPlaceholders(rawCwd, rootReal, dataReal)
  const base = isDataRooted ? dataReal : rootReal
  const candidate = isPluginRooted && rawCwd.startsWith('./') ? resolve(rootReal, expanded) : resolve(expanded)
  if (!isWithinDir(base, candidate, true)) {
    return { ok: false, reason: isDataRooted ? 'cwd escapes PLUGIN_DATA' : 'cwd escapes PLUGIN_ROOT' }
  }
  // Walk up to the deepest existing ancestor so not-yet-created subdirectories inside PLUGIN_DATA still check symlinks.
  let probe = candidate
  const missingTail: string[] = []
  while (true) {
    try {
      const ancestorReal = await realpath(probe)
      if (!isWithinDir(base, ancestorReal, true)) {
        return { ok: false, reason: isDataRooted ? 'cwd escapes PLUGIN_DATA' : 'cwd escapes PLUGIN_ROOT' }
      }
      const resolved = missingTail.length > 0 ? join(ancestorReal, ...missingTail.reverse()) : ancestorReal
      if (!isWithinDir(base, resolved, true)) {
        return { ok: false, reason: isDataRooted ? 'cwd escapes PLUGIN_DATA' : 'cwd escapes PLUGIN_ROOT' }
      }
      return { ok: true, cwd: resolved }
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code !== 'ENOENT' && code !== 'ENOTDIR') {
        return { ok: false, reason: `cwd cannot be resolved: ${(error as Error).message}` }
      }
      const parent = dirname(probe)
      if (parent === probe) {
        return { ok: false, reason: 'cwd cannot be resolved within its root' }
      }
      missingTail.push(basename(probe))
      probe = parent
    }
  }
}

function validateRemoteUrl(
  rawUrl: string,
): { readonly ok: true; readonly url: string } | { readonly ok: false; readonly reason: string } {
  if (CONTROL_CHAR_RE.test(rawUrl) || rawUrl.includes('${')) {
    return { ok: false, reason: 'url must be a literal HTTP(S) URL without placeholders or control characters' }
  }
  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch (error) {
    return { ok: false, reason: `invalid URL: ${(error as Error).message}` }
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { ok: false, reason: `unsupported URL scheme "${parsed.protocol}"` }
  }
  if (parsed.username !== '' || parsed.password !== '' || rawUrl.includes('#')) {
    return { ok: false, reason: 'url must not contain userinfo or a fragment' }
  }
  if (parsed.protocol === 'http:' && !isLoopbackHost(parsed.hostname)) {
    return { ok: false, reason: 'non-loopback remote MCP endpoints must use HTTPS' }
  }
  return { ok: true, url: parsed.href }
}

function validateHeaders(
  rawHeaders: unknown,
): { readonly ok: true; readonly headers: Record<string, string> } | { readonly ok: false; readonly reason: string } {
  if (rawHeaders === undefined) return { ok: true, headers: {} }
  if (!isPlainObject(rawHeaders)) return { ok: false, reason: 'headers must be an object of string values' }
  const seen = new Set<string>()
  const headers: Record<string, string> = {}
  for (const [name, value] of Object.entries(rawHeaders)) {
    if (!HTTP_HEADER_NAME_RE.test(name)) {
      return { ok: false, reason: `invalid HTTP header name "${name}"` }
    }
    const lower = name.toLowerCase()
    if (seen.has(lower)) {
      return { ok: false, reason: `duplicate HTTP header name "${name}" (case-insensitive)` }
    }
    seen.add(lower)
    if (typeof value !== 'string' || /[\r\n\u0000]/.test(value)) {
      return { ok: false, reason: `invalid HTTP header value for "${name}"` }
    }
    headers[name] = value
  }
  return { ok: true, headers }
}

async function discoverIcon(
  rootReal: string,
  supportedExts: readonly string[],
  diagnostics: AgentPluginDiagnostic[],
): Promise<string | undefined> {
  const assetsPath = join(rootReal, 'assets')
  let assetsInfo
  try {
    assetsInfo = await inspectEntry(assetsPath)
  } catch (error) {
    diagnostics.push(diagnostic('warning', 'assets', 'assets-unreadable', 'assets', `Could not inspect assets/: ${(error as Error).message}`))
    return undefined
  }
  if (!assetsInfo.exists) return undefined
  if (!isWithinDir(rootReal, assetsInfo.real, false) || !assetsInfo.isDirectory) {
    diagnostics.push(diagnostic('warning', 'assets', 'assets-invalid', 'assets', 'assets/ must resolve to a directory inside the plugin root.'))
    return undefined
  }
  const entries = (await readdir(assetsInfo.real, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))
  const allowed = new Set(supportedExts.map(ext => ext.toLowerCase()))
  const candidates: string[] = []
  for (const entry of entries) {
    if (entry.name !== entry.name.toLowerCase()) continue
    const match = /^icon\.([a-z0-9]+)$/.exec(entry.name)
    if (match === null) continue
    const ext = match[1] as string
    if (!allowed.has(ext)) continue
    candidates.push(entry.name)
  }
  // Prefer icon.png when present because PNG is mandatory across clients (§4.3.1).
  candidates.sort((a, b) => (a === 'icon.png' ? -1 : b === 'icon.png' ? 1 : a.localeCompare(b)))
  for (const name of candidates) {
    const candidatePath = join(assetsInfo.real, name)
    let info
    try {
      info = await inspectEntry(candidatePath)
    } catch (error) {
      diagnostics.push(diagnostic('warning', 'icon', 'icon-unreadable', `assets/${name}`, `Skipped icon: ${(error as Error).message}`))
      continue
    }
    if (!info.exists || !info.isFile || !isWithinDir(rootReal, info.real, false)) {
      diagnostics.push(diagnostic('warning', 'icon', 'icon-invalid', `assets/${name}`, `Skipped non-regular or escaping icon candidate "${name}".`))
      continue
    }
    if (name.endsWith('.png')) {
      const head = await readFile(info.real).catch(() => undefined)
      if (head === undefined || head.byteLength < PNG_MAGIC.byteLength || !head.subarray(0, PNG_MAGIC.byteLength).equals(PNG_MAGIC)) {
        diagnostics.push(diagnostic('warning', 'icon', 'icon-corrupt-png', `assets/${name}`, 'Skipped corrupt PNG icon candidate.'))
        continue
      }
    }
    return info.real
  }
  return undefined
}

async function discoverExtensionDirs(rootReal: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {}
  const entries = (await readdir(rootReal, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))
  for (const entry of entries) {
    if (!REVERSE_DOMAIN_RE.test(entry.name)) continue
    const full = join(rootReal, entry.name)
    let info
    try {
      info = await inspectEntry(full)
    } catch (_error) {
      // Unreadable extension directory is skipped without breaking portable loading.
      continue
    }
    if (info.exists && info.isDirectory && isWithinDir(rootReal, info.real, false)) {
      out[entry.name] = info.real
    }
  }
  return out
}

async function discoverSkills(
  rootReal: string,
  options: LoadAgentPluginOptions,
  diagnostics: AgentPluginDiagnostic[],
): Promise<AgentPluginSkillEntry[]> {
  const skillsPath = join(rootReal, 'skills')
  let skillsInfo
  try {
    skillsInfo = await inspectEntry(skillsPath)
  } catch (error) {
    diagnostics.push(diagnostic('error', 'skills', 'skills-escape', 'skills', `skills/ cannot be safely inspected: ${(error as Error).message}`))
    return []
  }
  if (!skillsInfo.exists) return []
  if (!isWithinDir(rootReal, skillsInfo.real, false) || !skillsInfo.isDirectory) {
    diagnostics.push(diagnostic('error', 'skills', 'skills-invalid-location', 'skills', 'skills/ must resolve to a directory inside the plugin root.'))
    return []
  }
  const entries = (await readdir(skillsInfo.real, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))
  const seen = new Map<string, string>()
  const out: AgentPluginSkillEntry[] = []
  for (const entry of entries) {
    const childPath = join(skillsInfo.real, entry.name)
    let childInfo
    try {
      childInfo = await inspectEntry(childPath)
    } catch (error) {
      diagnostics.push(diagnostic('error', 'skill', 'skill-unreadable', `skills/${entry.name}`, `Skipped skill: ${(error as Error).message}`))
      continue
    }
    if (!childInfo.exists || !childInfo.isDirectory || !isWithinDir(rootReal, childInfo.real, false)) {
      if (childInfo.exists && !isWithinDir(rootReal, childInfo.real, false)) {
        diagnostics.push(diagnostic('error', 'skill', 'skill-escape', `skills/${entry.name}`, 'Skipped skill directory escaping the plugin root.'))
      }
      continue
    }
    // Check exact case-sensitive "SKILL.md" filename even on case-insensitive filesystems (§7.1).
    const childNames = await readdir(childInfo.real)
    if (!childNames.includes('SKILL.md')) continue
    const skillMdPath = join(childInfo.real, 'SKILL.md')
    let mdInfo
    try {
      mdInfo = await inspectEntry(skillMdPath)
    } catch (error) {
      diagnostics.push(diagnostic('error', 'skill', 'skill-md-unreadable', `skills/${entry.name}/SKILL.md`, `Skipped skill: ${(error as Error).message}`))
      continue
    }
    if (!mdInfo.exists || !mdInfo.isFile || !isWithinDir(rootReal, mdInfo.real, false)) {
      diagnostics.push(diagnostic('error', 'skill', 'skill-md-invalid', `skills/${entry.name}/SKILL.md`, 'Skipped non-regular or escaping SKILL.md.'))
      continue
    }
    const normKey = entry.name.normalize('NFC').toLowerCase()
    const prior = seen.get(normKey)
    if (prior !== undefined) {
      diagnostics.push(diagnostic(
        'error',
        'skill',
        'skill-name-collision',
        `skills/${entry.name}`,
        `Skipped skill "${entry.name}" colliding with "${prior}" after Unicode NFC normalization.`,
      ))
      continue
    }
    const skillEntry: AgentPluginSkillEntry = { name: entry.name, dir: childInfo.real, skillMdPath: mdInfo.real }
    if (options.validateSkill !== undefined) {
      const error = await options.validateSkill(skillEntry)
      if (error !== undefined) {
        diagnostics.push(diagnostic('error', 'skill', 'skill-invalid', `skills/${entry.name}/SKILL.md`, error))
        continue
      }
    }
    seen.set(normKey, entry.name)
    out.push(skillEntry)
  }
  return out
}

async function discoverMcpServers(
  rootReal: string,
  dataReal: string,
  maxFileBytes: number,
  supportedTransports: ReadonlySet<AgentPluginMcpTransport>,
  diagnostics: AgentPluginDiagnostic[],
): Promise<AgentPluginMcpServer[]> {
  const mcpPath = join(rootReal, 'mcp.json')
  let mcpInfo
  try {
    mcpInfo = await inspectEntry(mcpPath)
  } catch (error) {
    diagnostics.push(diagnostic('error', 'mcp', 'mcp-escape', 'mcp.json', `mcp.json cannot be safely inspected: ${(error as Error).message}`))
    return []
  }
  if (!mcpInfo.exists) return []
  if (!isWithinDir(rootReal, mcpInfo.real, false) || !mcpInfo.isFile) {
    diagnostics.push(diagnostic('error', 'mcp', 'mcp-invalid-location', 'mcp.json', 'mcp.json must resolve to a regular file inside the plugin root.'))
    return []
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(await readBoundedFile(mcpInfo.real, maxFileBytes))
  } catch (error) {
    diagnostics.push(diagnostic('error', 'mcp', 'mcp-invalid-json', 'mcp.json', `Invalid mcp.json: ${(error as Error).message}`))
    return []
  }
  if (!isPlainObject(parsed)) {
    diagnostics.push(diagnostic('error', 'mcp', 'mcp-not-object', 'mcp.json', 'mcp.json must be a JSON object.'))
    return []
  }
  for (const key of Object.keys(parsed)) {
    if (!PERMITTED_MCP_TOP_KEYS.has(key)) {
      diagnostics.push(diagnostic('error', 'mcp', 'mcp-unknown-top-field', `mcp.json.${key}`, `Unexpected top-level field "${key}" in mcp.json.`))
      return []
    }
  }
  if (parsed['$schema'] !== AGENT_PLUGINS_MCP_SCHEMA) {
    diagnostics.push(diagnostic(
      'error',
      'mcp',
      'mcp-schema-mismatch',
      'mcp.json.$schema',
      `mcp.json "$schema" must equal "${AGENT_PLUGINS_MCP_SCHEMA}" matching plugin.json version.`,
    ))
    return []
  }
  const rawServers = parsed['mcpServers']
  if (!isPlainObject(rawServers)) {
    diagnostics.push(diagnostic('error', 'mcp', 'mcp-servers-not-object', 'mcp.json.mcpServers', 'Field "mcpServers" must be an object.'))
    return []
  }

  const out: AgentPluginMcpServer[] = []
  for (const [serverName, rawServer] of Object.entries(rawServers)) {
    const serverPath = `mcp.json.mcpServers.${serverName}`
    if (!isPlainObject(rawServer)) {
      diagnostics.push(diagnostic('error', 'mcp-server', 'mcp-server-not-object', serverPath, 'MCP server entry must be an object.'))
      continue
    }
    const type = rawServer['type']
    if (type !== 'stdio' && type !== 'streamable-http' && type !== 'sse') {
      diagnostics.push(diagnostic('error', 'mcp-server', 'mcp-server-invalid-type', serverPath, `Unsupported MCP server type "${String(type)}".`))
      continue
    }
    if (!supportedTransports.has(type)) {
      diagnostics.push(diagnostic('warning', 'mcp-server', 'mcp-transport-unsupported', serverPath, `Skipped unsupported transport "${type}".`))
      continue
    }
    const entryDiagnostics: AgentPluginDiagnostic[] = []
    const extensions = Object.hasOwn(rawServer, 'extensions')
      ? validateExtensionsObject(rawServer['extensions'], 'mcp-server', `${serverPath}.extensions`, entryDiagnostics)
      : undefined
    if (entryDiagnostics.some(item => item.severity === 'error')) {
      diagnostics.push(...entryDiagnostics)
      continue
    }
    if (type === 'stdio') {
      const unknownKey = Object.keys(rawServer).find(k => !PERMITTED_STDIO_KEYS.has(k))
      if (unknownKey !== undefined) {
        diagnostics.push(diagnostic('error', 'mcp-server', 'mcp-server-unknown-field', `${serverPath}.${unknownKey}`, `Unknown stdio field "${unknownKey}".`))
        continue
      }
      const command = rawServer['command']
      if (typeof command !== 'string') {
        diagnostics.push(diagnostic('error', 'mcp-server', 'mcp-server-invalid-command', `${serverPath}.command`, 'Field "command" must be a string.'))
        continue
      }
      const cmdRes = await resolveCommandToken(command, rootReal)
      if (!cmdRes.ok) {
        diagnostics.push(diagnostic('error', 'mcp-server', 'mcp-server-invalid-command', `${serverPath}.command`, cmdRes.reason))
        continue
      }
      const rawArgs = rawServer['args']
      if (rawArgs !== undefined && (!Array.isArray(rawArgs) || !rawArgs.every((a): a is string => typeof a === 'string'))) {
        diagnostics.push(diagnostic('error', 'mcp-server', 'mcp-server-invalid-args', `${serverPath}.args`, 'Field "args" must be an array of strings.'))
        continue
      }
      const args = (rawArgs ?? []).map(arg => expandPluginPlaceholders(arg, rootReal, dataReal))
      const rawEnv = rawServer['env']
      const env: Record<string, string> = {}
      let badEnv = false
      if (rawEnv !== undefined) {
        if (!isPlainObject(rawEnv)) {
          diagnostics.push(diagnostic('error', 'mcp-server', 'mcp-server-invalid-env', `${serverPath}.env`, 'Field "env" must be an object of strings.'))
          continue
        }
        for (const [k, v] of Object.entries(rawEnv)) {
          if (k === 'PLUGIN_ROOT' || k === 'PLUGIN_DATA') {
            diagnostics.push(diagnostic('error', 'mcp-server', 'mcp-server-reserved-env', `${serverPath}.env.${k}`, `Reserved env variable "${k}" must not be set by plugin.`))
            badEnv = true
            break
          }
          if (typeof v !== 'string') {
            diagnostics.push(diagnostic('error', 'mcp-server', 'mcp-server-invalid-env', `${serverPath}.env.${k}`, `Env value for "${k}" must be a string.`))
            badEnv = true
            break
          }
          env[k] = expandPluginPlaceholders(v, rootReal, dataReal)
        }
      }
      if (badEnv) continue
      const rawCwd = rawServer['cwd']
      if (rawCwd !== undefined && typeof rawCwd !== 'string') {
        diagnostics.push(diagnostic('error', 'mcp-server', 'mcp-server-invalid-cwd', `${serverPath}.cwd`, 'Field "cwd" must be a string.'))
        continue
      }
      const cwdRes = await resolveMcpCwd(rawCwd, rootReal, dataReal)
      if (!cwdRes.ok) {
        diagnostics.push(diagnostic('error', 'mcp-server', 'mcp-server-invalid-cwd', `${serverPath}.cwd`, cwdRes.reason))
        continue
      }
      diagnostics.push(...entryDiagnostics)
      out.push({
        name: serverName,
        type: 'stdio',
        command,
        resolvedCommand: cmdRes.resolvedCommand,
        args,
        env,
        cwd: cwdRes.cwd,
        ...(extensions === undefined ? {} : { extensions }),
      })
    } else {
      const unknownKey = Object.keys(rawServer).find(k => !PERMITTED_REMOTE_KEYS.has(k))
      if (unknownKey !== undefined) {
        diagnostics.push(diagnostic('error', 'mcp-server', 'mcp-server-unknown-field', `${serverPath}.${unknownKey}`, `Unknown remote MCP field "${unknownKey}".`))
        continue
      }
      const rawUrl = rawServer['url']
      if (typeof rawUrl !== 'string') {
        diagnostics.push(diagnostic('error', 'mcp-server', 'mcp-server-invalid-url', `${serverPath}.url`, 'Field "url" must be a string.'))
        continue
      }
      const urlRes = validateRemoteUrl(rawUrl)
      if (!urlRes.ok) {
        diagnostics.push(diagnostic('error', 'mcp-server', 'mcp-server-invalid-url', `${serverPath}.url`, urlRes.reason))
        continue
      }
      const headerRes = validateHeaders(rawServer['headers'])
      if (!headerRes.ok) {
        diagnostics.push(diagnostic('error', 'mcp-server', 'mcp-server-invalid-headers', `${serverPath}.headers`, headerRes.reason))
        continue
      }
      diagnostics.push(...entryDiagnostics)
      out.push({
        name: serverName,
        type,
        url: urlRes.url,
        headers: headerRes.headers,
        ...(extensions === undefined ? {} : { extensions }),
      })
    }
  }
  return out
}

async function discoverHooks(
  rootReal: string,
  dataReal: string,
  maxFileBytes: number,
  diagnostics: AgentPluginDiagnostic[],
): Promise<Partial<Record<AgentPluginHookEvent, AgentPluginHookHandler[]>>> {
  const hooksPath = join(rootReal, 'hooks.json')
  let hooksInfo
  try {
    hooksInfo = await inspectEntry(hooksPath)
  } catch (error) {
    diagnostics.push(diagnostic('error', 'hooks', 'hooks-escape', 'hooks.json', `hooks.json cannot be safely inspected: ${(error as Error).message}`))
    return {}
  }
  if (!hooksInfo.exists) return {}
  if (!isWithinDir(rootReal, hooksInfo.real, false) || !hooksInfo.isFile) {
    diagnostics.push(diagnostic('error', 'hooks', 'hooks-invalid-location', 'hooks.json', 'hooks.json must resolve to a regular file inside the plugin root.'))
    return {}
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(await readBoundedFile(hooksInfo.real, maxFileBytes))
  } catch (error) {
    diagnostics.push(diagnostic('error', 'hooks', 'hooks-invalid-json', 'hooks.json', `Invalid hooks.json: ${(error as Error).message}`))
    return {}
  }
  if (!isPlainObject(parsed)) {
    diagnostics.push(diagnostic('error', 'hooks', 'hooks-not-object', 'hooks.json', 'hooks.json must be a JSON object.'))
    return {}
  }
  for (const key of Object.keys(parsed)) {
    if (!PERMITTED_HOOKS_TOP_KEYS.has(key)) {
      diagnostics.push(diagnostic('error', 'hooks', 'hooks-unknown-top-field', `hooks.json.${key}`, `Unexpected top-level field "${key}" in hooks.json.`))
      return {}
    }
  }
  if (parsed['$schema'] !== AGENT_PLUGINS_HOOKS_SCHEMA) {
    diagnostics.push(diagnostic(
      'error',
      'hooks',
      'hooks-schema-mismatch',
      'hooks.json.$schema',
      `hooks.json "$schema" must equal "${AGENT_PLUGINS_HOOKS_SCHEMA}" matching plugin.json version.`,
    ))
    return {}
  }
  const rawHooks = parsed['hooks']
  if (!isPlainObject(rawHooks)) {
    diagnostics.push(diagnostic('error', 'hooks', 'hooks-field-not-object', 'hooks.json.hooks', 'Field "hooks" must be an object.'))
    return {}
  }

  const out: Partial<Record<AgentPluginHookEvent, AgentPluginHookHandler[]>> = {}
  for (const [eventName, rawHandlers] of Object.entries(rawHooks)) {
    const eventPath = `hooks.json.hooks.${eventName}`
    if (!PORTABLE_HOOK_EVENT_SET.has(eventName)) {
      diagnostics.push(diagnostic('error', 'hook-event', 'hooks-unknown-event', eventPath, `Unknown portable hook event "${eventName}".`))
      continue
    }
    if (!Array.isArray(rawHandlers) || rawHandlers.length === 0) {
      diagnostics.push(diagnostic('error', 'hook-event', 'hooks-invalid-event-array', eventPath, `Hook event "${eventName}" must be a non-empty array.`))
      continue
    }
    const handlers: AgentPluginHookHandler[] = []
    for (let i = 0; i < rawHandlers.length; i += 1) {
      const handlerPath = `${eventPath}[${String(i)}]`
      const rawHandler: unknown = rawHandlers[i]
      if (!isPlainObject(rawHandler)) {
        diagnostics.push(diagnostic('error', 'hook', 'hook-not-object', handlerPath, 'Hook handler must be an object.'))
        continue
      }
      const unknownKey = Object.keys(rawHandler).find(k => !PERMITTED_HANDLER_KEYS.has(k))
      if (unknownKey !== undefined) {
        diagnostics.push(diagnostic('error', 'hook', 'hook-unknown-field', `${handlerPath}.${unknownKey}`, `Unknown hook handler field "${unknownKey}".`))
        continue
      }
      const handlerDiagnostics: AgentPluginDiagnostic[] = []
      const extensions = Object.hasOwn(rawHandler, 'extensions')
        ? validateExtensionsObject(rawHandler['extensions'], 'hook', `${handlerPath}.extensions`, handlerDiagnostics)
        : undefined
      if (handlerDiagnostics.some(item => item.severity === 'error')) {
        diagnostics.push(...handlerDiagnostics)
        continue
      }
      const command = rawHandler['command']
      if (typeof command !== 'string') {
        diagnostics.push(diagnostic('error', 'hook', 'hook-invalid-command', `${handlerPath}.command`, 'Field "command" must be a string.'))
        continue
      }
      const cmdRes = await resolveCommandToken(command, rootReal)
      if (!cmdRes.ok) {
        diagnostics.push(diagnostic('error', 'hook', 'hook-invalid-command', `${handlerPath}.command`, cmdRes.reason))
        continue
      }
      const rawArgs = rawHandler['args']
      if (rawArgs !== undefined && (!Array.isArray(rawArgs) || !rawArgs.every((a): a is string => typeof a === 'string'))) {
        diagnostics.push(diagnostic('error', 'hook', 'hook-invalid-args', `${handlerPath}.args`, 'Field "args" must be an array of strings.'))
        continue
      }
      const args = (rawArgs ?? []).map(arg => expandPluginPlaceholders(arg, rootReal, dataReal))
      diagnostics.push(...handlerDiagnostics)
      handlers.push({
        command,
        resolvedCommand: cmdRes.resolvedCommand,
        args,
        ...(extensions === undefined ? {} : { extensions }),
      })
    }
    if (handlers.length > 0) {
      out[eventName as AgentPluginHookEvent] = handlers
    }
  }
  return out
}

/**
 * Load and validate an Agent Plugins 1.1.0 directory using bundled schema rules only (zero network fetches).
 * Manifest and root-containment failures reject the whole plugin; component failures stay isolated to their scope.
 * @param pluginDir - path to the plugin root directory.
 * @param options - component toggles, transport support, icon formats, and optional `ctx.skills` validator.
 * @returns loaded plugin snapshot with diagnostics, or fatal diagnostics when `ok: false`.
 */
export async function loadAgentPlugin(
  pluginDir: string,
  options: LoadAgentPluginOptions = {},
): Promise<AgentPluginLoadResult> {
  const maxFileBytes = options.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES
  let rootReal: string
  try {
    rootReal = await realpath(resolve(pluginDir))
    const info = await stat(rootReal)
    if (!info.isDirectory()) {
      return { ok: false, diagnostics: [diagnostic('error', 'plugin', 'root-not-directory', pluginDir, 'Plugin root must be a directory.')] }
    }
  } catch (error) {
    return {
      ok: false,
      diagnostics: [diagnostic('error', 'plugin', 'root-unreadable', pluginDir, `Cannot resolve plugin root: ${(error as Error).message}`)],
    }
  }

  const manifestPath = join(rootReal, 'plugin.json')
  let manifestInfo
  try {
    manifestInfo = await inspectEntry(manifestPath)
  } catch (error) {
    return {
      ok: false,
      diagnostics: [diagnostic('error', 'plugin', 'manifest-escape', 'plugin.json', `plugin.json cannot be safely inspected: ${(error as Error).message}`)],
    }
  }
  if (!manifestInfo.exists || !manifestInfo.isFile || !isWithinDir(rootReal, manifestInfo.real, false)) {
    return {
      ok: false,
      diagnostics: [diagnostic('error', 'plugin', 'manifest-missing-or-escape', 'plugin.json', 'plugin.json must be a regular file within the plugin root.')],
    }
  }

  let rawManifest: unknown
  try {
    rawManifest = JSON.parse(await readBoundedFile(manifestInfo.real, maxFileBytes))
  } catch (error) {
    return {
      ok: false,
      diagnostics: [diagnostic('error', 'manifest', 'manifest-invalid-json', 'plugin.json', `Invalid plugin.json: ${(error as Error).message}`)],
    }
  }

  const validated = validateAgentPluginManifest(rawManifest)
  if (!validated.ok) {
    return { ok: false, diagnostics: validated.diagnostics }
  }

  const diagnostics: AgentPluginDiagnostic[] = [...validated.diagnostics]
  const pluginDataDir = resolve(options.pluginDataDir ?? join(rootReal, '.plugin-data'))
  await mkdir(pluginDataDir, { recursive: true })
  const dataReal = await realpath(pluginDataDir)

  const extensionDirs = await discoverExtensionDirs(rootReal)
  const iconPath = options.components?.icons === false
    ? undefined
    : await discoverIcon(rootReal, options.supportedIconExtensions ?? ['png', 'svg', 'webp'], diagnostics)
  const skills = options.components?.skills === false
    ? []
    : await discoverSkills(rootReal, options, diagnostics)
  const supportedTransports = new Set<AgentPluginMcpTransport>(options.supportedTransports ?? ['stdio', 'streamable-http'])
  const mcpServers = options.components?.mcp === false
    ? []
    : await discoverMcpServers(rootReal, dataReal, maxFileBytes, supportedTransports, diagnostics)
  const hooks = options.components?.hooks === false
    ? {}
    : await discoverHooks(rootReal, dataReal, maxFileBytes, diagnostics)

  return {
    ok: true,
    plugin: {
      root: rootReal,
      pluginDataDir: dataReal,
      manifest: validated.manifest,
      skills,
      mcpServers,
      hooks,
      ...(iconPath === undefined ? {} : { iconPath }),
      extensionDirs,
      diagnostics,
    },
  }
}

async function writePointerAtomic(pointerPath: string, pointerTmp: string, pointer: AgentPluginPointer): Promise<void> {
  await mkdir(dirname(pointerPath), { recursive: true })
  await writeFile(pointerTmp, `${JSON.stringify(pointer, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
  await renameWithRetry(pointerTmp, pointerPath)
}

function isOptionalString(value: unknown): value is string | undefined {
  return value === undefined || typeof value === 'string'
}

/**
 * Read and validate an Agent Plugin `active.json` pointer file.
 * @param installRoot - client-managed directory holding `active.json`.
 * @returns validated pointer, or `undefined` when `active.json` does not exist.
 * @throws Error when `active.json` is unreadable, malformed JSON, or missing required fields.
 */
export async function readAgentPluginPointer(installRoot: string): Promise<AgentPluginPointer | undefined> {
  const pointerPath = join(resolve(installRoot), 'active.json')
  let raw: string
  try {
    raw = await readFile(pointerPath, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
  const parsed: unknown = JSON.parse(raw)
  if (!isPlainObject(parsed)) throw new Error('active.json must be a JSON object.')
  const name = parsed['name']
  const activeRoot = parsed['activeRoot']
  const pluginDataDir = parsed['pluginDataDir']
  const updatedAt = parsed['updatedAt']
  if (typeof name !== 'string' || typeof activeRoot !== 'string' || typeof pluginDataDir !== 'string' || typeof updatedAt !== 'string') {
    throw new Error('active.json is missing required string fields.')
  }
  if (
    !isOptionalString(parsed['version'])
    || !isOptionalString(parsed['digest'])
    || !isOptionalString(parsed['source'])
    || !isOptionalString(parsed['previousRoot'])
    || !isOptionalString(parsed['previousVersion'])
    || !isOptionalString(parsed['previousDigest'])
    || (parsed['enabled'] !== undefined && typeof parsed['enabled'] !== 'boolean')
  ) {
    throw new Error('active.json contains a field with an invalid type.')
  }
  return {
    name,
    activeRoot,
    pluginDataDir,
    updatedAt,
    ...(typeof parsed['version'] === 'string' ? { version: parsed['version'] } : {}),
    ...(typeof parsed['digest'] === 'string' ? { digest: parsed['digest'] } : {}),
    ...(typeof parsed['enabled'] === 'boolean' ? { enabled: parsed['enabled'] } : {}),
    ...(typeof parsed['source'] === 'string' ? { source: parsed['source'] } : {}),
    ...(typeof parsed['previousRoot'] === 'string' ? { previousRoot: parsed['previousRoot'] } : {}),
    ...(typeof parsed['previousVersion'] === 'string' ? { previousVersion: parsed['previousVersion'] } : {}),
    ...(typeof parsed['previousDigest'] === 'string' ? { previousDigest: parsed['previousDigest'] } : {}),
  }
}

/**
 * Compute a deterministic `sha256:<hex>` digest over a plugin directory tree, excluding root `.plugin-data`.
 * @param pluginDir - path to the plugin root directory.
 * @param maxFileBytes - maximum per-file bytes hashed before rejecting (defaults to 2 MiB).
 * @returns immutable `sha256:<64 lowercase hex>` digest over sorted relative paths, kinds, symlink targets, and bytes.
 * @throws Error when the directory cannot be traversed, exceeds entry/size bounds, or contains an unexpected entry kind.
 */
export async function computeAgentPluginDigest(pluginDir: string, maxFileBytes: number = DEFAULT_MAX_FILE_BYTES): Promise<string> {
  const rootReal = await realpath(resolve(pluginDir))
  const hash = createHash('sha256')
  let entriesSeen = 0
  let totalBytes = 0

  const visit = async (dir: string, relPrefix: string): Promise<void> => {
    const names = (await readdir(dir)).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    for (const entryName of names) {
      if (relPrefix === '' && entryName === '.plugin-data') continue
      entriesSeen += 1
      if (entriesSeen > MAX_DIGEST_ENTRIES) {
        throw new Error(`Plugin directory exceeds maximum digest entry count (${String(MAX_DIGEST_ENTRIES)}).`)
      }
      const relPath = relPrefix === '' ? entryName : `${relPrefix}/${entryName}`
      const fullPath = join(dir, entryName)
      const info = await lstat(fullPath)
      if (info.isSymbolicLink()) {
        const target = await readlink(fullPath)
        hash.update(`S\0${relPath}\0${target}\0`)
        continue
      }
      if (info.isDirectory()) {
        hash.update(`D\0${relPath}\0`)
        await visit(fullPath, relPath)
        continue
      }
      if (info.isFile()) {
        if (info.size > maxFileBytes) {
          throw new Error(`File "${relPath}" exceeds maximum allowed digest size (${String(maxFileBytes)} bytes).`)
        }
        totalBytes += info.size
        if (totalBytes > MAX_DIGEST_TOTAL_BYTES) {
          throw new Error(`Plugin directory exceeds maximum digest size (${String(MAX_DIGEST_TOTAL_BYTES)} bytes).`)
        }
        const bytes = await readFile(fullPath)
        hash.update(`F\0${relPath}\0${String(bytes.length)}\0`)
        hash.update(bytes)
        hash.update('\0')
        continue
      }
      throw new Error(`Unsupported filesystem entry "${relPath}" in plugin directory.`)
    }
  }

  await visit(rootReal, '')
  return `sha256:${hash.digest('hex')}`
}

async function acquireInstallLock(
  installRoot: string,
): Promise<{ ok: true; lockDir: string } | { ok: false; diagnostic: AgentPluginDiagnostic }> {
  const root = resolve(installRoot)
  await mkdir(root, { recursive: true })
  const lockDir = join(root, '.install.lock')
  try {
    await mkdir(lockDir)
    return { ok: true, lockDir }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    const msg = code === 'EEXIST' ? 'Another Agent Plugin install holds the lock.' : `Cannot acquire install lock: ${(error as Error).message}`
    return { ok: false, diagnostic: diagnostic('error', 'plugin', 'install-locked', installRoot, msg) }
  }
}

function sanitizeReleaseLabel(raw: string): string {
  const cleaned = raw.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48)
  return cleaned === '' ? 'plugin' : cleaned
}

/**
 * Stage an Agent Plugin directory under an exclusive lock, verify identity, version, digest, and optional isolated
 * health check, then atomically update `active.json` while preserving `PLUGIN_DATA` and retaining the previous
 * release for rollback. Any failure or abort removes staging residue and leaves any prior active pointer untouched.
 * @param sourceDir - candidate plugin directory to stage.
 * @param installRoot - client-managed directory holding `releases/`, `active.json`, `data/`, and `.install.lock`.
 * @param options - loader options plus drift checks, source stability, health check, and cancellation signal.
 * @returns active pointer and loaded snapshot, or failure diagnostics with `rolledBack: true`.
 */
export async function stageAndActivateAgentPlugin(
  sourceDir: string,
  installRoot: string,
  options: StageAgentPluginOptions = {},
): Promise<StageAgentPluginResult> {
  const root = resolve(installRoot)
  const lock = await acquireInstallLock(root)
  if (!lock.ok) {
    return { ok: false, rolledBack: true, diagnostics: [lock.diagnostic] }
  }

  const releaseId = `${String(Date.now())}-${randomUUID().slice(0, 8)}-${sanitizeReleaseLabel(basename(resolve(sourceDir)))}`
  const releasesDir = join(root, 'releases')
  const stagingDir = join(root, `.staging-${releaseId}`)
  const finalReleaseDir = join(releasesDir, releaseId)
  const dataDir = join(root, 'data')
  const pointerPath = join(root, 'active.json')
  const pointerTmp = join(root, `.active-${releaseId}.tmp`)

  const cleanup = async (): Promise<void> => {
    await rm(stagingDir, { recursive: true, force: true })
    await rm(pointerTmp, { force: true })
    await rm(finalReleaseDir, { recursive: true, force: true })
  }

  try {
    if (options.expectedDigest !== undefined && !PLUGIN_DIGEST_RE.test(options.expectedDigest)) {
      return {
        ok: false,
        rolledBack: true,
        diagnostics: [diagnostic(
          'error',
          'plugin',
          'invalid-expected-digest',
          sourceDir,
          `Expected digest "${options.expectedDigest}" must be formatted as "sha256:<64 lowercase hex>".`,
        )],
      }
    }
    let prior: AgentPluginPointer | undefined
    try {
      prior = await readAgentPluginPointer(root)
    } catch (error) {
      return {
        ok: false,
        rolledBack: true,
        diagnostics: [diagnostic('error', 'plugin', 'invalid-pointer', pointerPath, `Existing active.json is invalid: ${(error as Error).message}`)],
      }
    }
    options.signal?.throwIfAborted()
    await mkdir(releasesDir, { recursive: true })
    await mkdir(dataDir, { recursive: true })
    await cp(resolve(sourceDir), stagingDir, { recursive: true, verbatimSymlinks: true })
    options.signal?.throwIfAborted()
    const loaded = await loadAgentPlugin(stagingDir, { ...options, pluginDataDir: dataDir })
    if (!loaded.ok) {
      await rm(stagingDir, { recursive: true, force: true })
      return { ok: false, rolledBack: true, diagnostics: loaded.diagnostics }
    }
    const manifestName = loaded.plugin.manifest.name
    const manifestVersion = loaded.plugin.manifest.version
    if (options.expectedName !== undefined && manifestName !== options.expectedName) {
      await cleanup()
      return {
        ok: false,
        rolledBack: true,
        diagnostics: [diagnostic(
          'error',
          'plugin',
          'plugin-name-mismatch',
          sourceDir,
          `Plugin name "${manifestName}" does not match expected "${options.expectedName}".`,
        )],
      }
    }
    if (prior !== undefined && prior.name !== manifestName) {
      await cleanup()
      return {
        ok: false,
        rolledBack: true,
        diagnostics: [diagnostic(
          'error',
          'plugin',
          'plugin-name-mismatch',
          sourceDir,
          `Refusing to overwrite installed plugin "${prior.name}" with "${manifestName}".`,
        )],
      }
    }
    if (
      prior !== undefined
      && prior.source !== undefined
      && options.source !== undefined
      && prior.source !== options.source
      && options.allowSourceChange !== true
    ) {
      await cleanup()
      return {
        ok: false,
        rolledBack: true,
        diagnostics: [diagnostic(
          'error',
          'plugin',
          'source-mismatch',
          sourceDir,
          `Refusing to replace plugin "${prior.name}" from source "${prior.source}" with "${options.source}" without explicit approval.`,
        )],
      }
    }
    if (options.expectedVersion !== undefined && manifestVersion !== options.expectedVersion) {
      await cleanup()
      return {
        ok: false,
        rolledBack: true,
        diagnostics: [diagnostic(
          'error',
          'plugin',
          'version-drift',
          sourceDir,
          `Plugin version "${manifestVersion ?? 'missing'}" does not match expected "${options.expectedVersion}".`,
        )],
      }
    }
    const stagedDigest = await computeAgentPluginDigest(stagingDir, options.maxFileBytes)
    if (options.expectedDigest !== undefined && stagedDigest !== options.expectedDigest) {
      await cleanup()
      return {
        ok: false,
        rolledBack: true,
        diagnostics: [diagnostic(
          'error',
          'plugin',
          'digest-drift',
          sourceDir,
          `Staged plugin digest "${stagedDigest}" does not match expected "${options.expectedDigest}".`,
        )],
      }
    }
    options.signal?.throwIfAborted()
    await renameWithRetry(stagingDir, finalReleaseDir)
    const activeLoaded = await loadAgentPlugin(finalReleaseDir, { ...options, pluginDataDir: dataDir })
    if (!activeLoaded.ok) {
      await cleanup()
      return { ok: false, rolledBack: true, diagnostics: activeLoaded.diagnostics }
    }
    const activeDigest = await computeAgentPluginDigest(finalReleaseDir, options.maxFileBytes)
    if (activeDigest !== stagedDigest) {
      await cleanup()
      return {
        ok: false,
        rolledBack: true,
        diagnostics: [diagnostic(
          'error',
          'plugin',
          'digest-drift',
          finalReleaseDir,
          `Activated release digest "${activeDigest}" drifted from staged digest "${stagedDigest}".`,
        )],
      }
    }
    if (options.healthCheck !== undefined) {
      try {
        await options.healthCheck(activeLoaded.plugin)
      } catch (error) {
        await cleanup()
        return {
          ok: false,
          rolledBack: true,
          diagnostics: [diagnostic('error', 'plugin', 'health-check-failed', finalReleaseDir, `Pre-activation health check failed: ${(error as Error).message}`)],
        }
      }
    }
    options.signal?.throwIfAborted()
    const resolvedSource = options.source ?? prior?.source
    const resolvedEnabled = options.enabled ?? prior?.enabled ?? true
    const pointer: AgentPluginPointer = {
      name: activeLoaded.plugin.manifest.name,
      ...(activeLoaded.plugin.manifest.version === undefined ? {} : { version: activeLoaded.plugin.manifest.version }),
      activeRoot: activeLoaded.plugin.root,
      pluginDataDir: activeLoaded.plugin.pluginDataDir,
      updatedAt: new Date().toISOString(),
      digest: activeDigest,
      enabled: resolvedEnabled,
      ...(resolvedSource === undefined ? {} : { source: resolvedSource }),
      ...(prior === undefined ? {} : { previousRoot: prior.activeRoot }),
      ...(prior?.version === undefined ? {} : { previousVersion: prior.version }),
      ...(prior?.digest === undefined ? {} : { previousDigest: prior.digest }),
    }
    await writePointerAtomic(pointerPath, pointerTmp, pointer)
    return { ok: true, pointer, plugin: activeLoaded.plugin }
  } catch (error) {
    await cleanup()
    return {
      ok: false,
      rolledBack: true,
      diagnostics: [diagnostic('error', 'plugin', 'stage-failed', sourceDir, `Install aborted and rolled back: ${(error as Error).message}`)],
    }
  } finally {
    await rm(lock.lockDir, { recursive: true, force: true })
  }
}

async function readInstalledPointer(
  root: string,
  pointerPath: string,
): Promise<
  | { readonly ok: true; readonly pointer: AgentPluginPointer }
  | { readonly ok: false; readonly diagnostics: readonly AgentPluginDiagnostic[] }
> {
  let current: AgentPluginPointer | undefined
  try {
    current = await readAgentPluginPointer(root)
  } catch (error) {
    return { ok: false, diagnostics: [diagnostic('error', 'plugin', 'invalid-pointer', pointerPath, `Invalid active.json: ${(error as Error).message}`)] }
  }
  if (current === undefined) {
    return { ok: false, diagnostics: [diagnostic('error', 'plugin', 'not-installed', root, 'No active plugin is installed.')] }
  }
  return { ok: true, pointer: current }
}

/**
 * Atomically roll back `active.json` to its retained previous release under the install lock while preserving `PLUGIN_DATA`.
 * Verifies containment under `<installRoot>/releases/`, reloads the previous release, and checks its recorded digest.
 * @param installRoot - client-managed directory holding `releases/`, `active.json`, `data/`, and `.install.lock`.
 * @param options - optional loader options used to validate the previous release.
 * @returns restored active pointer and loaded snapshot, or failure diagnostics without altering `active.json`.
 */
export async function rollbackAgentPlugin(
  installRoot: string,
  options: Omit<LoadAgentPluginOptions, 'pluginDataDir'> = {},
): Promise<RollbackAgentPluginResult> {
  const root = resolve(installRoot)
  const lock = await acquireInstallLock(root)
  if (!lock.ok) return { ok: false, diagnostics: [lock.diagnostic] }
  const pointerPath = join(root, 'active.json')
  const pointerTmp = join(root, `.active-rollback-${randomUUID().slice(0, 8)}.tmp`)
  try {
    const loadedPointer = await readInstalledPointer(root, pointerPath)
    if (!loadedPointer.ok) return loadedPointer
    const current = loadedPointer.pointer
    if (current.previousRoot === undefined) {
      return { ok: false, diagnostics: [diagnostic('error', 'plugin', 'no-previous-release', root, 'No previous release is retained for rollback.')] }
    }
    const releasesReal = await realpath(join(root, 'releases'))
    let prevReal: string
    try {
      prevReal = await realpath(current.previousRoot)
    } catch (error) {
      return { ok: false, diagnostics: [diagnostic('error', 'plugin', 'previous-release-missing', current.previousRoot, `Previous release is missing: ${(error as Error).message}`)] }
    }
    if (!isWithinDir(releasesReal, prevReal, false)) {
      return { ok: false, diagnostics: [diagnostic('error', 'plugin', 'previous-release-escape', current.previousRoot, 'Previous release escapes the managed releases directory.')] }
    }
    const dataDir = join(root, 'data')
    const loaded = await loadAgentPlugin(prevReal, { ...options, pluginDataDir: dataDir })
    if (!loaded.ok) return { ok: false, diagnostics: loaded.diagnostics }
    const digest = await computeAgentPluginDigest(prevReal, options.maxFileBytes)
    if (current.previousDigest !== undefined && digest !== current.previousDigest) {
      return {
        ok: false,
        diagnostics: [diagnostic(
          'error',
          'plugin',
          'digest-drift',
          prevReal,
          `Previous release digest "${digest}" does not match recorded "${current.previousDigest}".`,
        )],
      }
    }
    const pointer: AgentPluginPointer = {
      name: loaded.plugin.manifest.name,
      ...(loaded.plugin.manifest.version === undefined ? {} : { version: loaded.plugin.manifest.version }),
      activeRoot: loaded.plugin.root,
      pluginDataDir: loaded.plugin.pluginDataDir,
      updatedAt: new Date().toISOString(),
      digest,
      enabled: current.enabled ?? true,
      ...(current.source === undefined ? {} : { source: current.source }),
    }
    await writePointerAtomic(pointerPath, pointerTmp, pointer)
    return { ok: true, pointer, plugin: loaded.plugin }
  } catch (error) {
    await rm(pointerTmp, { force: true })
    return { ok: false, diagnostics: [diagnostic('error', 'plugin', 'rollback-failed', root, `Rollback failed: ${(error as Error).message}`)] }
  } finally {
    await rm(lock.lockDir, { recursive: true, force: true })
  }
}

/**
 * Persist an Agent Plugin's desired `enabled` state atomically in `active.json` under the install lock.
 * @param installRoot - client-managed directory holding `active.json` and `.install.lock`.
 * @param enabled - desired activation state that survives restarts.
 * @returns updated active pointer, or failure diagnostics without altering `active.json`.
 */
export async function setAgentPluginEnabled(installRoot: string, enabled: boolean): Promise<SetAgentPluginEnabledResult> {
  const root = resolve(installRoot)
  const lock = await acquireInstallLock(root)
  if (!lock.ok) return { ok: false, diagnostics: [lock.diagnostic] }
  const pointerPath = join(root, 'active.json')
  const pointerTmp = join(root, `.active-enable-${randomUUID().slice(0, 8)}.tmp`)
  try {
    const loadedPointer = await readInstalledPointer(root, pointerPath)
    if (!loadedPointer.ok) return loadedPointer
    const current = loadedPointer.pointer
    const next: AgentPluginPointer = { ...current, enabled, updatedAt: new Date().toISOString() }
    await writePointerAtomic(pointerPath, pointerTmp, next)
    return { ok: true, pointer: next }
  } catch (error) {
    await rm(pointerTmp, { force: true })
    return { ok: false, diagnostics: [diagnostic('error', 'plugin', 'enable-failed', root, `Could not persist enabled state: ${(error as Error).message}`)] }
  } finally {
    await rm(lock.lockDir, { recursive: true, force: true })
  }
}

/**
 * Uninstall an Agent Plugin under the install lock after verifying zero active references remain.
 * Removes `active.json` and `releases/`, while preserving `data/` (`PLUGIN_DATA`) unless `removeData: true`.
 * @param installRoot - client-managed directory holding `releases/`, `active.json`, `data/`, and `.install.lock`.
 * @param options - active reference blockers and optional user-data cleanup flag.
 * @returns removal flags, or failure diagnostics when locked or still referenced.
 */
export async function uninstallAgentPlugin(
  installRoot: string,
  options: UninstallAgentPluginOptions = {},
): Promise<UninstallAgentPluginResult> {
  const root = resolve(installRoot)
  const lock = await acquireInstallLock(root)
  if (!lock.ok) return { ok: false, diagnostics: [lock.diagnostic] }
  try {
    const refs = (options.activeReferences ?? []).filter(ref => ref.trim() !== '')
    if (refs.length > 0) {
      return {
        ok: false,
        diagnostics: [diagnostic(
          'error',
          'plugin',
          'plugin-in-use',
          root,
          `Cannot uninstall plugin while still referenced by: ${refs.join(', ')}.`,
        )],
      }
    }
    const pointerPath = join(root, 'active.json')
    const releasesDir = join(root, 'releases')
    const dataDir = join(root, 'data')
    await rm(pointerPath, { force: true })
    let removedReleases = false
    try {
      await stat(releasesDir)
      await rm(releasesDir, { recursive: true, force: true })
      removedReleases = true
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    let removedData = false
    if (options.removeData === true) {
      try {
        await stat(dataDir)
        await rm(dataDir, { recursive: true, force: true })
        removedData = true
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      }
    }
    return { ok: true, removedReleases, removedData }
  } catch (error) {
    return { ok: false, diagnostics: [diagnostic('error', 'plugin', 'uninstall-failed', root, `Uninstall failed: ${(error as Error).message}`)] }
  } finally {
    await rm(lock.lockDir, { recursive: true, force: true })
  }
}

/**
 * Activate a loaded Agent Plugin by invoking per-component registration callbacks with failure isolation
 * and collecting every returned disposer for deterministic LIFO zero-residue teardown.
 * @param plugin - validated plugin snapshot from {@link loadAgentPlugin}.
 * @param hooks - optional host registration callbacks for skills, MCP servers, and hooks.
 * @returns activation handle whose `dispose()` unwinds every registered contribution cleanly.
 */
export async function activateAgentPlugin(
  plugin: LoadedAgentPlugin,
  hooks: AgentPluginActivationHooks,
): Promise<ActivatedAgentPlugin> {
  const disposers: Array<() => void | Promise<void>> = []
  const diagnostics: AgentPluginDiagnostic[] = [...plugin.diagnostics]

  if (hooks.registerSkill !== undefined) {
    for (const skill of plugin.skills) {
      try {
        disposers.push(await hooks.registerSkill(skill, plugin))
      } catch (error) {
        diagnostics.push(diagnostic(
          'error',
          'skill',
          'skill-activate-failed',
          `skills/${skill.name}/SKILL.md`,
          `Failed to activate skill "${skill.name}": ${(error as Error).message}`,
        ))
      }
    }
  }

  if (hooks.registerMcpServer !== undefined) {
    for (const server of plugin.mcpServers) {
      try {
        disposers.push(await hooks.registerMcpServer(server, plugin))
      } catch (error) {
        diagnostics.push(diagnostic(
          'error',
          'mcp-server',
          'mcp-activate-failed',
          `mcp.json.mcpServers.${server.name}`,
          `Failed to activate MCP server "${server.name}": ${(error as Error).message}`,
        ))
      }
    }
  }

  if (hooks.registerHook !== undefined) {
    for (const event of AGENT_PLUGINS_HOOK_EVENTS) {
      const handlers = plugin.hooks[event] ?? []
      for (let i = 0; i < handlers.length; i += 1) {
        const handler = handlers[i] as AgentPluginHookHandler
        try {
          disposers.push(await hooks.registerHook(event, handler, plugin))
        } catch (error) {
          diagnostics.push(diagnostic(
            'error',
            'hook',
            'hook-activate-failed',
            `hooks.json.hooks.${event}[${String(i)}]`,
            `Failed to activate hook handler: ${(error as Error).message}`,
          ))
        }
      }
    }
  }

  let disposed = false
  return {
    plugin,
    diagnostics,
    async dispose(): Promise<void> {
      if (disposed) return
      disposed = true
      const errors: unknown[] = []
      while (disposers.length > 0) {
        const dispose = disposers.pop() as () => void | Promise<void>
        try {
          await dispose()
        } catch (error) {
          errors.push(error)
        }
      }
      if (errors.length > 0) {
        throw new AggregateError(errors, `One or more disposers failed while unloading Agent Plugin "${plugin.manifest.name}".`)
      }
    },
  }
}
