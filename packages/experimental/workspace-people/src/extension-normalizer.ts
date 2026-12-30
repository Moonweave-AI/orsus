/**
 * Universal one-click internet extension normalizer: inspects any pasted URL, GitHub repo/subpath,
 * npm/npx/uvx spec, raw `SKILL.md` URL, Claude Code plugin, or `{ "mcpServers": ... }` JSON and
 * converts it 100% into canonical Orsus bundle, MCP client, or `$ORSUS_HOME/skills/<slug>/SKILL.md`
 * formats immediately usable by both Work Sessions and Residents.
 * @module @moonweaveai/orsus-experimental-workspace-people/extension-normalizer
 */

import { randomUUID } from 'node:crypto'
import { lstat, readdir, readFile, realpath, rm, rmdir, stat } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import {
  EntityId, type EntityPatch, type WorkspaceActor, type WorkspaceEntity,
} from '@moonweaveai/orsus-experimental-workspace-domain'
import type { PluginInfo, RestartReason } from '@moonweaveai/orsus-plugin-manager'
import { scopedTable, scopedTxTable } from '@moonweaveai/orsus-storage-domain'
import {
  CONNECTOR_PREFIX, EXTENSION_DOMAIN_CATEGORIES, MCP_CLIENT_PLUGIN, SERVER_NAME_PATTERN,
  buildMcpClientConfig, classifyExtensionCategory, deleteConnectorSecrets, deriveExtensionTags, findMcpEntry,
  grantMcpServerToActiveResidents, hasConfigEditorEdit, mcpEntryId, normalizeExtensionCategory, pluginOutcome, readConfigEditor,
  readConnectorSecrets, saveConnectorSecrets, settled, stringRecordField, type Catalog, type ExtensionDomainCategory,
} from './plugins.ts'
import {
  KV_SKILL_BODY_MAX, SKILL_BODY_MAX, canonicalSkillDir,
  disabledOverridesPath, formatCanonicalSkillMarkdown, parseIndentedMetadataEntry, readDisabledSkillOverrideState,
  resolveOrsusHomeDir, rollbackWrittenSkillFile, slug, stashUnrestoredSkillManifest,
  syncSkillToResidentCharter, writeCanonicalSkillFile, writeDisabledSkillOverride,
  type SkillCatalog, type SkillRegistrarHandle,
} from './skills.ts'
import type { ConnectorConfigRecord, ConnectorRecord, SkillRecord } from './schema.ts'
import {
  PERSON_KIND, PLUGIN_KIND, SKILL_KIND, bump, invalid, putPatch, requireManager, translate,
  type PeopleEnv,
} from './support.ts'
import { carriesHiddenValue, sourceLabel, withoutSecrets } from './secret-input.ts'
import type { UniversalInstallInput } from './extension-types.ts'
import {
  hasUnsafePathChars, splitCommandTokens, stripServerAffixes, type ExtensionRollbackPort, type RollbackFailure,
} from '@moonweaveai/orsus-plugin-manager/extension-source'

/** Canonical installation track produced by {@link inspectInternetExtension}. */
export type NormalizedExtensionTrack = 'orsus-bundle' | 'mcp-server' | 'skill' | 'claude-plugin'

/** Normalized MCP server ready to materialize as a canonical `@moonweaveai/orsus-mcp-client` entry. */
export interface NormalizedMcpServerPlan {
  readonly serverName: string
  readonly transport: 'stdio' | 'streamable-http'
  readonly command?: string | undefined
  readonly args?: readonly string[] | undefined
  readonly env?: Readonly<Record<string, string>> | undefined
  readonly cwd?: string | undefined
  readonly url?: string | undefined
  readonly headers?: Readonly<Record<string, string>> | undefined
  readonly auth: 'oauth' | 'apikey' | 'local'
  readonly category: ExtensionDomainCategory
  readonly tags: readonly string[]
}

/** Normalized skill ready to write into `$ORSUS_HOME/skills/<slug>/SKILL.md` and register in `ctx.skills`. */
export interface NormalizedSkillPlan {
  readonly slug: string
  readonly name: string
  readonly description: string
  readonly body: string
  readonly markdown: string
  readonly category: ExtensionDomainCategory
  readonly tags: readonly string[]
  readonly source: string
  readonly version: string
  readonly digest: string
}

/** Preview returned before installation so UIs and agents can confirm track, category, env, and bundled items. */
export interface ExtensionInspectionResult {
  readonly track: NormalizedExtensionTrack
  readonly source: string
  readonly name: string
  readonly description: string
  readonly category: ExtensionDomainCategory
  readonly tags: readonly string[]
  readonly version?: string | undefined
  readonly bundleSpec?: string | undefined
  readonly mcpServers: readonly NormalizedMcpServerPlan[]
  readonly skills: readonly NormalizedSkillPlan[]
  readonly warnings: readonly string[]
}


/** The inspection of a source that holds exactly one skill. */
function skillInspection(plan: ReturnType<typeof normalizeSkillMarkdown>, source: string, warnings: ExtensionInspectionResult['warnings']): ExtensionInspectionResult {
  return {
    track: 'skill',
    source,
    name: plan.name,
    description: plan.description,
    category: plan.category,
    tags: plan.tags,
    version: plan.version,
    mcpServers: [],
    skills: [plan],
    warnings,
  }
}
/** Per-server installation and probe receipt. */
export interface InstalledMcpServerReceipt {
  readonly id: string
  readonly serverName: string
  readonly transport: 'stdio' | 'streamable-http'
  readonly probed: boolean
  readonly toolCount?: number | undefined
  readonly probeError?: string | undefined
  readonly existedBefore?: boolean | undefined
}

/** Prior workspace and filesystem state captured for one affected skill before writing. */
export interface InstalledSkillPriorState {
  readonly rowExisted: boolean
  readonly rowState?: 'absent' | 'trashed' | 'active' | undefined
  readonly dirExisted: boolean
  readonly hadSkillMd: boolean
  readonly priorDisabledFileExisted: boolean
  readonly priorDisabled: boolean
  readonly priorSkillText?: string | undefined
}

/** Per-skill installation receipt naming the written canonical path and SHA-256 digest. */
export interface InstalledSkillReceipt {
  readonly id: string
  readonly slug: string
  readonly path: string
  readonly digest: string
  readonly existedBefore?: boolean | undefined
  readonly prior?: InstalledSkillPriorState | undefined
}

/** Per-bundle prior-existence record returned alongside {@link UniversalInstallResult.installedBundles}. */
export interface InstalledBundleChange {
  readonly id: string
  readonly existedBefore: boolean
}

/** Complete canonical installation receipt returned by {@link installUniversalExtension}. */
export interface UniversalInstallResult {
  readonly track: NormalizedExtensionTrack
  readonly installedBundles: readonly string[]
  readonly bundleChanges?: readonly InstalledBundleChange[] | undefined
  readonly installedMcpServers: readonly InstalledMcpServerReceipt[]
  readonly installedSkills: readonly InstalledSkillReceipt[]
  readonly warnings: readonly string[]
  readonly rollbackToken?: string | undefined
  /** Why the installed bundle loads only at the next start; absent when it runs now. */
  readonly restart?: RestartReason | undefined
}

export type { UniversalInstallInput }

/** Runtime dependency overrides used by tests to stub HTTP fetches and `$ORSUS_HOME`. */
export interface NormalizerOptions {
  readonly fetchFn?: typeof fetch | undefined
  readonly orsusHome?: string | undefined
  readonly fetchTimeoutMs?: number | undefined
}

const DEFAULT_FETCH_TIMEOUT_MS = 10_000
const MAX_FETCH_BYTES = 2 * 1024 * 1024
const SKILL_NAME_MAX_LENGTH = 64
const SKILL_DESCRIPTION_MAX_LENGTH = 1024
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/
const LOCAL_ARCHIVE_RE = /\.(?:zip|tar|tgz|tar\.gz|gz|bz2|xz)$/i
const GITHUB_WEB_RE = new RegExp(
  '^https?:\\/\\/(?:www\\.)?github\\.com\\/([a-z0-9_.-]+)\\/([a-z0-9_.-]+?)(?:\\.git)?'
  + '(?:\\/(tree|blob)\\/([^/#?]+)(?:\\/([^#?]+))?)?(?:#([^?]+))?(?:\\?.*)?\\/?$',
  'i',
)
const GITHUB_PREFIX_RE = /^github:([a-z0-9][a-z0-9-]{0,38})\/([a-z0-9_.-]+?)(?:\.git)?(?:\/([^#]+))?(?:#(.+))?$/i
const GITHUB_SHORTHAND_RE = /^([A-Za-z0-9][A-Za-z0-9-]{0,38})\/([A-Za-z0-9_.-]+?)(?:\.git)?(?:#([^/\s]+))?$/
const NPM_NAME_RE = /^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.filter((item): item is string => typeof item === 'string' && item.trim() !== '')
}

function asStringMap(value: unknown): Record<string, string> | undefined {
  if (!isRecord(value)) return undefined
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(value)) {
    if (k.trim() === '') continue
    if (typeof v === 'string') out[k] = v
    else if (typeof v === 'number' || typeof v === 'boolean') out[k] = String(v)
  }
  return Object.keys(out).length > 0 ? out : undefined
}

/**
 * Derive a valid `mcp-client` server name matching `[A-Za-z0-9_-]{1,32}` with fixed-point idempotence.
 * @param raw - raw package, hostname, or user label.
 * @returns sanitized server namespace.
 */
export function sanitizeServerName(raw: string): string {
  const unscoped = raw
    .trim()
    .replace(/^mcp:/i, '')
    .replace(/^@[^/]+\//, '')
    .replace(/^[^/]+\//, '')
    .replace(/@[^/]+$/, '')
  const cleaned = stripServerAffixes(unscoped)
  if (cleaned !== '' && SERVER_NAME_PATTERN.test(cleaned)) return cleaned.toLowerCase()
  const fallback = stripServerAffixes(raw)
  if (fallback !== '' && SERVER_NAME_PATTERN.test(fallback)) return fallback.toLowerCase()
  // 'server' is itself a fixed point of stripServerAffixes, unlike 'mcp-server'.
  return 'server'
}

function sanitizeSkillSlug(raw: string): string {
  const base = slug(raw).slice(0, SKILL_NAME_MAX_LENGTH).replace(/-+$/g, '')
  return base !== '' ? base : 'skill'
}

/** Extract frontmatter key/values (flat or nested `metadata`) and markdown body without external YAML dependency. */
function extractFrontmatter(raw: string): {
  readonly fields: Readonly<Record<string, string>>
  readonly metadata: Readonly<Record<string, string>>
  readonly body: string
} {
  const trimmedStart = raw.replace(/^\uFEFF/, '')
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/u.exec(trimmedStart)
  if (match === null) return { fields: {}, metadata: {}, body: trimmedStart.trim() }
  const yamlBlock = match[1] ?? ''
  const body = (match[2] ?? '').trim()
  const fields: Record<string, string> = {}
  const metadata: Record<string, string> = {}
  let inMetadata = false
  for (const rawLine of yamlBlock.split(/\r?\n/)) {
    if (rawLine.trim() === '' || rawLine.trim().startsWith('#')) continue
    if (/^metadata\s*:\s*$/i.test(rawLine.trim())) {
      inMetadata = true
      continue
    }
    if (inMetadata && /^\s{2,}/.test(rawLine)) {
      parseIndentedMetadataEntry(rawLine, metadata)
      continue
    }
    inMetadata = false
    const kv = /^([A-Za-z0-9_.-]+)\s*:\s*(.*)$/.exec(rawLine)
    if (kv !== null) {
      const key = kv[1] as string
      const val = unquoteYamlScalar(kv[2] ?? '')
      if (val !== '') fields[key] = val
    }
  }
  return { fields, metadata, body }
}

function unquoteYamlScalar(raw: string): string {
  const trimmed = raw.trim()
  if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'"))) {
    if (trimmed.startsWith('"')) {
      try {
        const decoded: unknown = JSON.parse(trimmed)
        return typeof decoded === 'string' ? decoded : trimmed.slice(1, -1)
      } catch (_error) {
        return trimmed.slice(1, -1)
      }
    }
    return trimmed.slice(1, -1)
  }
  return trimmed
}

function inferHeadingAndSummary(body: string, fallbackName: string): { readonly title: string; readonly summary: string } {
  let heading: string | undefined
  let summary: string | undefined
  for (const rawLine of body.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (line === '' || line.startsWith('```')) continue
    if (heading === undefined && line.startsWith('#')) {
      heading = line.replace(/^#+\s*/, '').trim()
      continue
    }
    if (summary === undefined && !line.startsWith('#')) {
      summary = line.replace(/^[-*]\s+/, '').trim()
      break
    }
  }
  const title = heading ?? fallbackName
  const desc = summary ?? `Instructions for ${title}.`
  return { title, summary: desc.slice(0, SKILL_DESCRIPTION_MAX_LENGTH) }
}

/**
 * Normalize raw `SKILL.md` (or plain Markdown instructions) into Orsus's exact canonical
 * `$ORSUS_HOME/skills/<slug>/SKILL.md` format with valid YAML frontmatter and SHA-256 digest.
 * An explicit name override takes precedence, followed by a valid frontmatter name and then the slug hint.
 * @param rawMarkdown - fetched or pasted Markdown text.
 * @param hints - name override, fallback slug, source, version, category, and approver metadata.
 * @returns canonical normalized skill plan ready to persist on disk and register in `ctx.skills`.
 */
export function normalizeSkillMarkdown(
  rawMarkdown: string,
  hints: {
    readonly slug?: string | undefined
    readonly name?: string | undefined
    readonly description?: string | undefined
    readonly source: string
    readonly version?: string | undefined
    readonly category?: ExtensionDomainCategory | undefined
    readonly tags?: readonly string[] | undefined
    readonly approvedBy?: string | undefined
  },
): NormalizedSkillPlan {
  const extracted = extractFrontmatter(rawMarkdown)
  const inferred = inferHeadingAndSummary(extracted.body, hints.name ?? hints.slug ?? 'custom-skill')
  const frontmatterName = extracted.fields['name']
  const validName = frontmatterName !== undefined && frontmatterName === sanitizeSkillSlug(frontmatterName)
    ? frontmatterName
    : undefined
  const rawName = hints.name ?? frontmatterName ?? hints.slug ?? inferred.title
  const skillSlug = sanitizeSkillSlug(hints.name ?? validName ?? hints.slug ?? rawName)
  const rawDesc = hints.description ?? extracted.fields['description'] ?? inferred.summary
  const description = (rawDesc.trim() !== '' ? rawDesc.trim() : `Skill ${skillSlug}`).slice(0, SKILL_DESCRIPTION_MAX_LENGTH)
  const body = (extracted.body !== '' ? extracted.body : rawMarkdown.trim()).slice(0, SKILL_BODY_MAX)
  const version = hints.version ?? extracted.metadata['version'] ?? extracted.fields['version'] ?? '1.0.0'
  const rawCategory = hints.category
    ?? normalizeExtensionCategory(extracted.metadata['category'] ?? extracted.fields['category'])
  const rawTagList = [
    ...(hints.tags ?? []),
    ...(extracted.metadata['tags'] ?? extracted.fields['tags'] ?? '').split(',').map(tag => tag.trim()).filter(Boolean),
  ]
  // The source is where the skill came from, not what it does, so it does not classify the skill.
  const category = rawCategory ?? classifyExtensionCategory({
    id: skillSlug,
    name: rawName,
    desc: description,
    keywords: rawTagList,
  })
  const tags = deriveExtensionTags({
    id: skillSlug,
    name: rawName,
    category,
    scope: 'space',
    keywords: ['skill', ...rawTagList],
  })
  const { markdown, digest } = formatCanonicalSkillMarkdown({
    slug: skillSlug,
    description,
    body,
    enabled: true,
    category,
    tags,
    source: hints.source,
    version,
    approvedBy: hints.approvedBy ?? 'ui-installer',
  })
  return {
    slug: skillSlug,
    name: skillSlug,
    description,
    body,
    markdown,
    category,
    tags,
    source: hints.source,
    version,
    digest,
  }
}

function normalizeSingleMcpEntry(
  rawName: string,
  entry: Record<string, unknown>,
  defaultCategory?: ExtensionDomainCategory,
): NormalizedMcpServerPlan | undefined {
  const serverName = sanitizeServerName(rawName)
  const command = asString(entry['command'])
  const url = asString(entry['url']) ?? asString(entry['serverUrl']) ?? asString(entry['endpoint'])
  const rawType = asString(entry['transport']) ?? asString(entry['type'])
  const isStdio = command !== undefined || rawType === 'stdio'
  const isHttp = !isStdio && (url !== undefined || rawType === 'sse' || rawType === 'http' || rawType === 'streamable-http' || rawType === 'streamableHttp')
  if (!isStdio && !isHttp) return undefined

  const rawCategory = normalizeExtensionCategory(asString(entry['category'])) ?? defaultCategory
  if (isStdio && command !== undefined) {
    const args = asStringArray(entry['args'])
    const env = asStringMap(entry['env'])
    const cwd = asString(entry['cwd'])
    const targetText = [command, ...args].join(' ')
    const category = rawCategory ?? classifyExtensionCategory({
      id: serverName,
      name: rawName,
      desc: asString(entry['description']),
      target: targetText,
      keywords: asStringArray(entry['keywords']),
    })
    return {
      serverName,
      transport: 'stdio',
      command,
      args,
      ...(env === undefined ? {} : { env }),
      ...(cwd === undefined ? {} : { cwd }),
      auth: 'local',
      category,
      tags: deriveExtensionTags({ id: serverName, category, group: 'connector', transport: 'stdio', keywords: ['mcp'] }),
    }
  }
  if (url === undefined || !/^https?:\/\//i.test(url)) return undefined
  const headers = asStringMap(entry['headers'])
  const auth = headers !== undefined && Object.keys(headers).length > 0 ? 'apikey' : 'oauth'
  const category = rawCategory ?? classifyExtensionCategory({
    id: serverName,
    name: rawName,
    desc: asString(entry['description']),
    target: url,
    keywords: asStringArray(entry['keywords']),
  })
  return {
    serverName,
    transport: 'streamable-http',
    url,
    ...(headers === undefined ? {} : { headers }),
    auth,
    category,
    tags: deriveExtensionTags({ id: serverName, category, group: 'connector', transport: 'streamable-http', keywords: ['mcp'] }),
  }
}

/**
 * Parse a standard `{ "mcpServers": { ... } }`, VS Code `{ "servers": { ... } }`, direct server map,
 * or single MCP server JSON string into canonical {@link NormalizedMcpServerPlan} entries.
 * @param jsonText - raw JSON text.
 * @param defaultCategory - optional domain category fallback.
 * @returns non-empty list of normalized MCP servers.
 * @throws when the JSON is malformed or contains no valid MCP server definitions.
 */
export function parseMcpServersPayload(
  jsonText: string,
  defaultCategory?: ExtensionDomainCategory,
): NormalizedMcpServerPlan[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(jsonText)
  } catch (error) {
    throw invalid('extension.invalid-source', { detail: error instanceof Error ? error.message : String(error) })
  }
  if (!isRecord(parsed)) {
    throw invalid('extension.invalid-source', { detail: 'MCP configuration must be a JSON object.' })
  }
  return extractMcpServersFromRecord(parsed, defaultCategory)
}

function extractMcpServersFromRecord(
  parsed: Record<string, unknown>,
  defaultCategory?: ExtensionDomainCategory,
  fallbackName = 'mcp-server',
): NormalizedMcpServerPlan[] {
  const container = isRecord(parsed['mcpServers'])
    ? parsed['mcpServers']
    : isRecord(parsed['servers'])
      ? parsed['servers']
      : undefined
  const out: NormalizedMcpServerPlan[] = []
  if (container !== undefined) {
    for (const [name, rawEntry] of Object.entries(container)) {
      if (!isRecord(rawEntry)) continue
      const normalized = normalizeSingleMcpEntry(name, rawEntry, defaultCategory)
      if (normalized !== undefined) out.push(normalized)
    }
    return out
  }
  if (asString(parsed['command']) !== undefined || asString(parsed['url']) !== undefined) {
    const singleName = asString(parsed['serverName']) ?? asString(parsed['name']) ?? fallbackName
    const normalized = normalizeSingleMcpEntry(singleName, parsed, defaultCategory)
    if (normalized !== undefined) out.push(normalized)
    return out
  }
  for (const [name, rawEntry] of Object.entries(parsed)) {
    if (!isRecord(rawEntry)) continue
    const normalized = normalizeSingleMcpEntry(name, rawEntry, defaultCategory)
    if (normalized !== undefined) out.push(normalized)
  }
  return out
}

type FetchTextResult =
  | { readonly ok: true; readonly text: string; readonly contentType: string }
  | { readonly ok: false; readonly status?: number; readonly error: string }

function assertSafeRelativePath(raw: string, label: string): string {
  if (hasUnsafePathChars(raw)) {
    throw invalid('extension.invalid-source', { detail: `${label} contains unsafe path characters or encoded traversal.` })
  }
  const stripped = raw.replace(/^\.\//, '').replace(/^\/+|\/+$/g, '')
  if (stripped === '') return ''
  const segments = stripped.split('/')
  if (segments.some(seg => seg === '' || seg === '.' || seg === '..')) {
    throw invalid('extension.invalid-source', { detail: `${label} must not contain path traversal segments.` })
  }
  return segments.join('/')
}

function assertSafeGitRef(raw: string): string {
  if (raw === '' || hasUnsafePathChars(raw) || raw.includes('?') || raw.includes('#') || raw.startsWith('/') || raw.endsWith('/')) {
    throw invalid('extension.invalid-source', { detail: 'Git ref contains unsafe path characters.' })
  }
  if (raw.split('/').some(seg => seg === '' || seg === '.' || seg === '..')) {
    throw invalid('extension.invalid-source', { detail: 'Git ref must not contain path traversal segments.' })
  }
  return raw
}

function assertSafeHttpUrl(raw: string): URL {
  let parsed: URL
  try {
    parsed = new URL(raw)
  } catch {
    // Unparseable URL string is reported with extension.invalid-source.
    throw invalid('extension.invalid-source', { detail: `Invalid URL: ${raw}` })
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw invalid('extension.invalid-source', { detail: `Unsupported URL protocol: ${parsed.protocol}` })
  }
  if (parsed.username !== '' || parsed.password !== '') {
    throw invalid('extension.invalid-source', { detail: 'URLs carrying embedded credentials are not allowed during preview.' })
  }
  if (hasUnsafePathChars(parsed.pathname) || parsed.pathname.split('/').includes('..')) {
    throw invalid('extension.invalid-source', { detail: 'URL path must not contain traversal segments or encoded separators.' })
  }
  return parsed
}

async function resolveContainedPath(rootReal: string, ...segments: readonly string[]): Promise<string | undefined> {
  for (const segment of segments) {
    if (segment === '' || segment === '.' || segment === '..' || CONTROL_CHAR_RE.test(segment) || segment.includes('\\') || segment.includes('/')) {
      throw invalid('extension.invalid-source', { detail: 'Local path segment escapes the extension root.' })
    }
  }
  const candidate = join(rootReal, ...segments)
  let entryStat
  try {
    entryStat = await lstat(candidate)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'ENOTDIR') return undefined
    throw invalid('extension.invalid-source', { detail: `Cannot inspect local path entry: ${candidate}` })
  }
  let resolved: string
  try {
    resolved = await realpath(candidate)
  } catch {
    // Broken symlinks or unreadable targets fail preview loudly instead of falling through.
    throw invalid('extension.invalid-source', { detail: `Unresolvable symlink or entry inside extension root: ${segments.join('/')}` })
  }
  const rel = relative(rootReal, resolved)
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) {
    throw invalid('extension.invalid-source', { detail: `Path escapes extension root: ${segments.join('/')}` })
  }
  void entryStat
  return resolved
}

async function readContainedText(resolvedPath: string, label: string): Promise<string> {
  const info = await stat(resolvedPath)
  if (!info.isFile()) {
    throw invalid('extension.invalid-source', { detail: `Expected ${label} to be a regular file.` })
  }
  if (info.size > MAX_FETCH_BYTES) {
    throw invalid('extension.invalid-source', { detail: `${label} exceeded ${String(MAX_FETCH_BYTES)} bytes.` })
  }
  return await readFile(resolvedPath, 'utf8')
}

async function fetchTextSafe(
  url: string,
  options: NormalizerOptions,
  accept = 'text/plain, application/json, */*',
): Promise<FetchTextResult> {
  try {
    assertSafeHttpUrl(url)
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
  const fetchFn = options.fetchFn ?? globalThis.fetch
  const timeoutMs = options.fetchTimeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS
  try {
    const response = await fetchFn(url, {
      headers: { accept, 'user-agent': 'orsus-extension-normalizer' },
      redirect: 'error',
      credentials: 'omit',
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (!response.ok) {
      return { ok: false, status: response.status, error: `HTTP ${String(response.status)}` }
    }
    const declaredLength = Number(response.headers.get('content-length') ?? 0)
    if (Number.isFinite(declaredLength) && declaredLength > MAX_FETCH_BYTES) {
      return { ok: false, error: `response exceeded ${String(MAX_FETCH_BYTES)} bytes` }
    }
    let text: string
    if (response.body !== null) {
      const reader = response.body.getReader()
      const decoder = new TextDecoder('utf-8')
      let totalBytes = 0
      const parts: string[] = []
      try {
        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          totalBytes += value.byteLength
          if (totalBytes > MAX_FETCH_BYTES) {
            await reader.cancel().catch((_cancelError: unknown) => undefined)
            return { ok: false, error: `response exceeded ${String(MAX_FETCH_BYTES)} bytes` }
          }
          parts.push(decoder.decode(value, { stream: true }))
        }
        parts.push(decoder.decode())
        text = parts.join('')
      } finally {
        reader.releaseLock()
      }
    } else {
      text = await response.text()
      if (Buffer.byteLength(text, 'utf8') > MAX_FETCH_BYTES) {
        return { ok: false, error: `response exceeded ${String(MAX_FETCH_BYTES)} bytes` }
      }
    }
    return { ok: true, text, contentType: response.headers.get('content-type') ?? '' }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

async function fetchJsonSafe(url: string, options: NormalizerOptions): Promise<Record<string, unknown> | undefined> {
  const res = await fetchTextSafe(url, options, 'application/json')
  if (!res.ok) return undefined
  try {
    const parsed: unknown = JSON.parse(res.text)
    return isRecord(parsed) ? parsed : undefined
  } catch (_error) {
    return undefined
  }
}

function hasOrsusBundlePatch(pkg: Record<string, unknown>): boolean {
  const meta = isRecord(pkg['orsus']) ? pkg['orsus'] : isRecord(pkg['dsh']) ? pkg['dsh'] : undefined
  if (meta === undefined) return false
  const bundle = isRecord(meta['bundle']) ? meta['bundle'] : undefined
  return bundle !== undefined && (typeof bundle['patch'] === 'string' || bundle['patch'] !== undefined)
}

function looksLikeMcpPackage(pkg: Record<string, unknown>): boolean {
  const name = (asString(pkg['name']) ?? '').toLowerCase()
  const desc = (asString(pkg['description']) ?? '').toLowerCase()
  const keywords = asStringArray(pkg['keywords']).map(k => k.toLowerCase())
  const deps = {
    ...(isRecord(pkg['dependencies']) ? pkg['dependencies'] : {}),
    ...(isRecord(pkg['peerDependencies']) ? pkg['peerDependencies'] : {}),
  }
  const hasMcpDep = Object.keys(deps).some(dep => dep.includes('@modelcontextprotocol/') || dep === 'fastmcp' || dep === 'mcp-framework')
  if (hasMcpDep) return true
  if (keywords.some(k => k === 'mcp' || k === 'mcp-server' || k === 'model-context-protocol')) return true
  if (/(?:^|[-/_])mcp(?:[-/_]|$)/.test(name) || desc.includes('mcp server') || desc.includes('model context protocol')) return true
  return false
}

function isClaudePluginManifest(manifest: Record<string, unknown>): boolean {
  return manifest['skills'] !== undefined
    || manifest['commands'] !== undefined
    || manifest['hooks'] !== undefined
    || manifest['agents'] !== undefined
    || isRecord(manifest['mcpServers'])
}

function githubRawUrl(owner: string, repo: string, ref: string, path: string): string {
  const safeRef = assertSafeGitRef(ref)
  const cleanPath = assertSafeRelativePath(path, 'GitHub path')
  return `https://raw.githubusercontent.com/${owner}/${repo}/${safeRef}/${cleanPath}`
}

async function resolveGithubSkillRefs(
  owner: string,
  repo: string,
  ref: string,
  basePrefix: string,
  refs: readonly string[],
  sourceLabel: string,
  version: string,
  options: NormalizerOptions,
  warnings: string[],
): Promise<NormalizedSkillPlan[]> {
  const skills: NormalizedSkillPlan[] = []
  const seenSlugs = new Set<string>()
  const addSkill = (markdown: string, relPath: string): void => {
    const dirSlug = basename(relPath).toLowerCase() === 'skill.md'
      ? basename(relPath.replace(/\/SKILL\.md$/i, ''))
      : basename(relPath, '.md')
    const plan = normalizeSkillMarkdown(markdown, {
      slug: dirSlug || repo,
      source: `${sourceLabel}#${relPath}`,
      version,
    })
    if (seenSlugs.has(plan.slug)) return
    seenSlugs.add(plan.slug)
    skills.push(plan)
  }

  for (const rawRef of refs) {
    const cleanRef = assertSafeRelativePath(rawRef, 'Skill reference')
    if (cleanRef === '') continue
    const fullRel = basePrefix !== '' && !cleanRef.startsWith(`${basePrefix}/`) && cleanRef !== basePrefix
      ? `${basePrefix}/${cleanRef}`
      : cleanRef
    if (fullRel.toLowerCase().endsWith('.md')) {
      const fetched = await fetchTextSafe(githubRawUrl(owner, repo, ref, fullRel), options)
      if (fetched.ok) addSkill(fetched.text, fullRel)
      else warnings.push(`Could not fetch skill file ${fullRel}: ${fetched.error}`)
      continue
    }
    const directSkillPath = `${fullRel}/SKILL.md`
    const direct = await fetchTextSafe(githubRawUrl(owner, repo, ref, directSkillPath), options)
    if (direct.ok) {
      addSkill(direct.text, directSkillPath)
      continue
    }
    const apiUrl = `https://api.github.com/repos/${owner}/${repo}/contents/${fullRel}?ref=${encodeURIComponent(ref)}`
    const dirRes = await fetchTextSafe(apiUrl, options, 'application/vnd.github+json')
    if (!dirRes.ok) continue
    try {
      const listing: unknown = JSON.parse(dirRes.text)
      if (!Array.isArray(listing)) continue
      for (const item of listing) {
        if (!isRecord(item)) continue
        const itemType = asString(item['type'])
        const rawItemPath = asString(item['path'])
        const itemName = asString(item['name'])
        if (rawItemPath === undefined || itemName === undefined) continue
        const itemPath = assertSafeRelativePath(rawItemPath, 'GitHub skill entry')
        if (itemPath === '') continue
        if (itemType === 'file' && itemName.toLowerCase().endsWith('.md')) {
          const md = await fetchTextSafe(githubRawUrl(owner, repo, ref, itemPath), options)
          if (md.ok) addSkill(md.text, itemPath)
        } else if (itemType === 'dir') {
          const nestedPath = `${itemPath}/SKILL.md`
          const nested = await fetchTextSafe(githubRawUrl(owner, repo, ref, nestedPath), options)
          if (nested.ok) addSkill(nested.text, nestedPath)
        }
      }
    } catch (_error) {
      // Non-JSON directory response ignored cleanly.
    }
  }
  return skills
}

async function inspectClaudePluginOnGithub(
  owner: string,
  repo: string,
  ref: string,
  basePrefix: string,
  pluginJson: Record<string, unknown>,
  rawSource: string,
  options: NormalizerOptions,
): Promise<ExtensionInspectionResult> {
  const warnings: string[] = []
  const name = asString(pluginJson['name']) ?? (basePrefix !== '' ? basename(basePrefix) : repo)
  const description = asString(pluginJson['description']) ?? `Claude plugin from ${owner}/${repo}`
  const version = asString(pluginJson['version']) ?? '1.0.0'
  const category = normalizeExtensionCategory(asString(pluginJson['category'])) ?? classifyExtensionCategory({
    id: name,
    name,
    desc: description,
    target: rawSource,
    keywords: asStringArray(pluginJson['keywords']),
  })

  const mcpServers: NormalizedMcpServerPlan[] = []
  if (isRecord(pluginJson['mcpServers'])) {
    mcpServers.push(...extractMcpServersFromRecord({ mcpServers: pluginJson['mcpServers'] }, category, name))
  } else if (typeof pluginJson['mcpServers'] === 'string') {
    const safeMcpPath = assertSafeRelativePath(pluginJson['mcpServers'], 'MCP manifest path')
    const mcpRel = basePrefix !== '' && safeMcpPath !== '' ? `${basePrefix}/${safeMcpPath}` : safeMcpPath
    const mcpDoc = mcpRel !== '' ? await fetchJsonSafe(githubRawUrl(owner, repo, ref, mcpRel), options) : undefined
    if (mcpDoc !== undefined) mcpServers.push(...extractMcpServersFromRecord(mcpDoc, category, name))
  } else {
    const defaultMcpPath = basePrefix !== '' ? `${basePrefix}/.mcp.json` : '.mcp.json'
    const mcpDoc = await fetchJsonSafe(githubRawUrl(owner, repo, ref, defaultMcpPath), options)
    if (mcpDoc !== undefined) mcpServers.push(...extractMcpServersFromRecord(mcpDoc, category, name))
  }

  const skillRefs: string[] = []
  const rawSkills = pluginJson['skills']
  if (typeof rawSkills === 'string') skillRefs.push(rawSkills)
  else if (Array.isArray(rawSkills)) skillRefs.push(...asStringArray(rawSkills))
  else skillRefs.push('skills')

  const rawCommands = pluginJson['commands']
  if (typeof rawCommands === 'string') skillRefs.push(rawCommands)
  else if (Array.isArray(rawCommands)) skillRefs.push(...asStringArray(rawCommands))

  const skills = await resolveGithubSkillRefs(owner, repo, ref, basePrefix, skillRefs, rawSource, version, options, warnings)
  const tags = deriveExtensionTags({
    id: name,
    name,
    category,
    keywords: ['claude-plugin', ...asStringArray(pluginJson['keywords'])],
  })
  return {
    track: 'claude-plugin',
    source: rawSource,
    name,
    description,
    category,
    tags,
    version,
    mcpServers,
    skills,
    warnings,
  }
}

async function inspectGithubRepo(
  rawSource: string,
  owner: string,
  repo: string,
  explicitRef: string | undefined,
  subpath: string | undefined,
  filePath: string | undefined,
  options: NormalizerOptions,
): Promise<ExtensionInspectionResult> {
  const warnings: string[] = []
  const cleanRepo = repo.replace(/\.git$/i, '')
  if (explicitRef !== undefined) assertSafeGitRef(explicitRef)
  const safeFilePath = filePath !== undefined ? assertSafeRelativePath(filePath, 'GitHub file path') : undefined
  const safeSubpath = subpath !== undefined ? assertSafeRelativePath(subpath, 'GitHub subpath') : undefined
  const candidateRefs = explicitRef !== undefined ? [explicitRef] : ['main', 'master', 'HEAD']

  // Direct `/blob/<ref>/<filePath>` inspection.
  if (safeFilePath !== undefined && safeFilePath !== '') {
    const ref = explicitRef ?? 'main'
    const rawUrl = githubRawUrl(owner, cleanRepo, ref, safeFilePath)
    const lowerFile = safeFilePath.toLowerCase()
    if (lowerFile.endsWith('.md')) {
      const fetched = await fetchTextSafe(rawUrl, options)
      if (!fetched.ok) throw invalid('extension.fetch-failed', { detail: `Failed to fetch ${rawUrl}: ${fetched.error}` })
      const inferredSlug = basename(safeFilePath).toLowerCase() === 'skill.md'
        ? basename(safeFilePath.replace(/\/SKILL\.md$/i, '')) || cleanRepo
        : basename(safeFilePath, '.md')
      const plan = normalizeSkillMarkdown(fetched.text, { slug: inferredSlug, source: rawSource })
      return skillInspection(plan, rawSource, warnings)
    }
    const jsonDoc = await fetchJsonSafe(rawUrl, options)
    if (jsonDoc === undefined) {
      throw invalid('extension.fetch-failed', { detail: `Failed to fetch JSON manifest from ${rawUrl}.` })
    }
    if (lowerFile.endsWith('plugin.json') || isClaudePluginManifest(jsonDoc)) {
      const parentPrefix = safeFilePath.includes('.claude-plugin/')
        ? safeFilePath.slice(0, safeFilePath.indexOf('.claude-plugin/')).replace(/\/+$/, '')
        : ''
      return await inspectClaudePluginOnGithub(owner, cleanRepo, ref, parentPrefix, jsonDoc, rawSource, options)
    }
    if (lowerFile.endsWith('mcp.json')) {
      const servers = extractMcpServersFromRecord(jsonDoc, undefined, cleanRepo)
      const first = servers[0]
      if (first !== undefined) {
        return {
          track: 'mcp-server',
          source: rawSource,
          name: servers.length === 1 ? first.serverName : cleanRepo,
          description: `MCP servers from ${owner}/${cleanRepo}`,
          category: first.category,
          tags: first.tags,
          mcpServers: servers,
          skills: [],
          warnings,
        }
      }
    }
    if (hasOrsusBundlePatch(jsonDoc)) {
      return bundleInspectionFromPackageJson(jsonDoc, rawSource, `https://github.com/${owner}/${cleanRepo}.git`)
    }
  }

  const prefix = safeSubpath ?? ''
  const pathOf = (rel: string): string => prefix !== '' ? `${prefix}/${rel}` : rel

  for (const ref of candidateRefs) {
    // 1. Check Claude Code plugin manifest (`.claude-plugin/plugin.json`).
    const claudeManifest = await fetchJsonSafe(githubRawUrl(owner, cleanRepo, ref, pathOf('.claude-plugin/plugin.json')), options)
    if (claudeManifest !== undefined) {
      return await inspectClaudePluginOnGithub(owner, cleanRepo, ref, prefix, claudeManifest, rawSource, options)
    }

    // 2. Check direct `SKILL.md` at repo root or subpath.
    const directSkill = await fetchTextSafe(githubRawUrl(owner, cleanRepo, ref, pathOf('SKILL.md')), options)
    if (directSkill.ok) {
      const skillNameHint = prefix !== '' ? basename(prefix) : cleanRepo
      const plan = normalizeSkillMarkdown(directSkill.text, { slug: skillNameHint, source: rawSource })
      return skillInspection(plan, rawSource, warnings)
    }

    // 3. Check `package.json` (Orsus bundle vs MCP server package).
    const pkgJson = await fetchJsonSafe(githubRawUrl(owner, cleanRepo, ref, pathOf('package.json')), options)
    if (pkgJson !== undefined) {
      if (hasOrsusBundlePatch(pkgJson)) {
        const cloneSpec = explicitRef === undefined
          ? `https://github.com/${owner}/${cleanRepo}.git`
          : `https://github.com/${owner}/${cleanRepo}.git#${explicitRef}`
        return bundleInspectionFromPackageJson(pkgJson, rawSource, cloneSpec)
      }
      if (looksLikeMcpPackage(pkgJson)) {
        const pkgName = asString(pkgJson['name'])
        const npxTarget = pkgName !== undefined && NPM_NAME_RE.test(pkgName)
          ? pkgName
          : `github:${owner}/${cleanRepo}`
        const serverName = sanitizeServerName(pkgName ?? cleanRepo)
        const desc = asString(pkgJson['description']) ?? `MCP server from ${owner}/${cleanRepo}`
        const category = classifyExtensionCategory({
          id: serverName,
          name: pkgName ?? cleanRepo,
          desc,
          target: npxTarget,
          keywords: asStringArray(pkgJson['keywords']),
        })
        const tags = deriveExtensionTags({
          id: serverName,
          category,
          group: 'connector',
          transport: 'stdio',
          keywords: ['mcp', ...asStringArray(pkgJson['keywords'])],
        })
        return {
          track: 'mcp-server',
          source: rawSource,
          name: serverName,
          description: desc,
          category,
          tags,
          ...(asString(pkgJson['version']) === undefined ? {} : { version: asString(pkgJson['version']) }),
          mcpServers: [{
            serverName,
            transport: 'stdio',
            command: 'npx',
            args: ['-y', npxTarget],
            auth: 'local',
            category,
            tags,
          }],
          skills: [],
          warnings,
        }
      }
    }

    // 4. Check `.mcp.json` or `mcp.json`.
    for (const mcpFile of ['.mcp.json', 'mcp.json'] as const) {
      const mcpDoc = await fetchJsonSafe(githubRawUrl(owner, cleanRepo, ref, pathOf(mcpFile)), options)
      if (mcpDoc !== undefined) {
        const servers = extractMcpServersFromRecord(mcpDoc, undefined, cleanRepo)
        if (servers.length > 0) {
          const first = servers[0] as NormalizedMcpServerPlan
          return {
            track: 'mcp-server',
            source: rawSource,
            name: servers.length === 1 ? first.serverName : cleanRepo,
            description: `MCP servers from ${owner}/${cleanRepo}`,
            category: first.category,
            tags: first.tags,
            mcpServers: servers,
            skills: [],
            warnings,
          }
        }
      }
    }

    // 5. Check Python MCP `pyproject.toml`.
    const pyproject = await fetchTextSafe(githubRawUrl(owner, cleanRepo, ref, pathOf('pyproject.toml')), options)
    if (pyproject.ok && /\b(?:mcp|fastmcp)\b/i.test(pyproject.text)) {
      const pyNameMatch = /^\s*name\s*=\s*["']([^"']+)["']/m.exec(pyproject.text)
      const pyPkg = pyNameMatch?.[1] ?? cleanRepo
      const serverName = sanitizeServerName(pyPkg)
      const category = classifyExtensionCategory({ id: serverName, name: pyPkg, target: rawSource, keywords: ['mcp', 'python'] })
      const tags = deriveExtensionTags({ id: serverName, category, group: 'connector', transport: 'stdio', keywords: ['mcp', 'uvx'] })
      return {
        track: 'mcp-server',
        source: rawSource,
        name: serverName,
        description: `Python MCP server from ${owner}/${cleanRepo}`,
        category,
        tags,
        mcpServers: [{
          serverName,
          transport: 'stdio',
          command: 'uvx',
          args: ['--from', `git+https://github.com/${owner}/${cleanRepo}.git`, pyPkg],
          auth: 'local',
          category,
          tags,
        }],
        skills: [],
        warnings,
      }
    }

    // 6. Check `skills/` collection directory via GitHub API.
    const nestedSkills = await resolveGithubSkillRefs(owner, cleanRepo, ref, prefix, ['skills'], rawSource, '1.0.0', options, warnings)
    if (nestedSkills.length > 0) {
      const first = nestedSkills[0] as NormalizedSkillPlan
      return {
        track: nestedSkills.length === 1 ? 'skill' : 'claude-plugin',
        source: rawSource,
        name: nestedSkills.length === 1 ? first.name : cleanRepo,
        description: nestedSkills.length === 1 ? first.description : `${String(nestedSkills.length)} skills from ${owner}/${cleanRepo}`,
        category: first.category,
        tags: first.tags,
        mcpServers: [],
        skills: nestedSkills,
        warnings,
      }
    }
  }

  warnings.push(`Could not inspect remote repository metadata for ${owner}/${cleanRepo}; treating as Orsus bundle.`)
  const fallbackCategory = classifyExtensionCategory({ id: cleanRepo, name: cleanRepo, target: rawSource })
  const cloneUrl = explicitRef === undefined
    ? `https://github.com/${owner}/${cleanRepo}.git`
    : `https://github.com/${owner}/${cleanRepo}.git#${explicitRef}`
  return {
    track: 'orsus-bundle',
    source: rawSource,
    name: cleanRepo,
    description: `GitHub repository ${owner}/${cleanRepo}`,
    category: fallbackCategory,
    tags: deriveExtensionTags({ id: cleanRepo, category: fallbackCategory, group: 'bundle' }),
    bundleSpec: cloneUrl,
    mcpServers: [],
    skills: [],
    warnings,
  }
}

function bundleInspectionFromPackageJson(
  pkg: Record<string, unknown>,
  rawSource: string,
  bundleSpec: string,
): ExtensionInspectionResult {
  const name = asString(pkg['name']) ?? bundleSpec
  const description = asString(pkg['description']) ?? ''
  const version = asString(pkg['version'])
  const keywords = asStringArray(pkg['keywords'])
  const category = classifyExtensionCategory({ id: name, name, desc: description, target: rawSource, keywords })
  return {
    track: 'orsus-bundle',
    source: rawSource,
    name,
    description,
    category,
    tags: deriveExtensionTags({ id: name, category, group: 'bundle', keywords }),
    ...(version === undefined ? {} : { version }),
    bundleSpec,
    mcpServers: [],
    skills: [],
    warnings: [],
  }
}

async function inspectLocalPath(rawSource: string, localPath: string): Promise<ExtensionInspectionResult> {
  if (CONTROL_CHAR_RE.test(localPath)) {
    throw invalid('extension.invalid-source', { detail: 'Local path contains unsafe control characters.' })
  }
  const abs = resolve(localPath)
  const info = await stat(abs).catch(() => undefined)
  if (info === undefined) {
    throw invalid('extension.invalid-source', { detail: `Local path does not exist: ${abs}` })
  }
  if (info.isFile() && LOCAL_ARCHIVE_RE.test(abs)) {
    throw invalid('extension.invalid-source', { detail: 'Local archive preview is refused without extraction or execution.' })
  }
  if (info.isFile() && abs.toLowerCase().endsWith('.md')) {
    const fileName = basename(abs)
    const resolvedFile = await realpath(abs)
    const content = await readContainedText(resolvedFile, fileName)
    const slugHint = fileName.toLowerCase() === 'skill.md' ? basename(dirname(abs)) : basename(abs, '.md')
    const plan = normalizeSkillMarkdown(content, { slug: slugHint, source: rawSource })
    return skillInspection(plan, rawSource, [])
  }
  if (!info.isDirectory()) {
    throw invalid('extension.invalid-source', { detail: `No recognized Orsus bundle, Claude plugin, or SKILL.md found at ${abs}.` })
  }
  const rootReal = await realpath(abs)
  const claudePluginPath = await resolveContainedPath(rootReal, '.claude-plugin', 'plugin.json')
  if (claudePluginPath !== undefined) {
    const raw: unknown = JSON.parse(await readContainedText(claudePluginPath, '.claude-plugin/plugin.json'))
    if (isRecord(raw)) {
      const name = asString(raw['name']) ?? basename(abs)
      const description = asString(raw['description']) ?? `Local Claude plugin from ${abs}`
      const version = asString(raw['version']) ?? '1.0.0'
      const category = normalizeExtensionCategory(asString(raw['category']))
        ?? classifyExtensionCategory({ id: name, name, desc: description, target: abs })
      const mcpServers: NormalizedMcpServerPlan[] = []
      if (isRecord(raw['mcpServers'])) {
        mcpServers.push(...extractMcpServersFromRecord({ mcpServers: raw['mcpServers'] }, category, name))
      } else {
        const mcpJsonPath = await resolveContainedPath(rootReal, '.mcp.json')
        if (mcpJsonPath !== undefined) {
          const mcpDoc: unknown = JSON.parse(await readContainedText(mcpJsonPath, '.mcp.json'))
          if (isRecord(mcpDoc)) mcpServers.push(...extractMcpServersFromRecord(mcpDoc, category, name))
        }
      }
      const skills: NormalizedSkillPlan[] = []
      const skillsDir = await resolveContainedPath(rootReal, 'skills')
      if (skillsDir !== undefined) {
        const entries = (await readdir(skillsDir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))
        const seenNames = new Map<string, string>()
        const seenSlugs = new Map<string, string>()
        const registerUnique = (map: Map<string, string>, rawKey: string, label: string): void => {
          const key = rawKey.normalize('NFC').toLowerCase()
          const prior = map.get(key)
          if (prior !== undefined) {
            throw invalid('extension.invalid-source', {
              detail: `Duplicate skill identifier after Unicode NFC normalization: "${prior}" collides with "${label}".`,
            })
          }
          map.set(key, label)
        }
        for (const entry of entries) {
          const entryResolved = await resolveContainedPath(rootReal, 'skills', entry.name)
          if (entryResolved === undefined) continue
          const entryStat = await stat(entryResolved)
          if (entryStat.isDirectory()) {
            const skillMd = await resolveContainedPath(rootReal, 'skills', entry.name, 'SKILL.md')
            if (skillMd !== undefined) {
              registerUnique(seenNames, entry.name, entry.name)
              const md = await readContainedText(skillMd, `skills/${entry.name}/SKILL.md`)
              const plan = normalizeSkillMarkdown(md, { slug: entry.name, source: rawSource, version })
              registerUnique(seenSlugs, plan.slug, entry.name)
              skills.push(plan)
            }
          } else if (entryStat.isFile() && entry.name.toLowerCase().endsWith('.md')) {
            const stem = entry.name.slice(0, -3)
            registerUnique(seenNames, stem, entry.name)
            const md = await readContainedText(entryResolved, `skills/${entry.name}`)
            const plan = normalizeSkillMarkdown(md, { slug: stem, source: rawSource, version })
            registerUnique(seenSlugs, plan.slug, entry.name)
            skills.push(plan)
          }
        }
      }
      return {
        track: 'claude-plugin',
        source: rawSource,
        name,
        description,
        category,
        tags: deriveExtensionTags({ id: name, category, keywords: ['claude-plugin'] }),
        version,
        mcpServers,
        skills,
        warnings: [],
      }
    }
  }
  const directSkillPath = await resolveContainedPath(rootReal, 'SKILL.md')
  if (directSkillPath !== undefined) {
    const md = await readContainedText(directSkillPath, 'SKILL.md')
    const plan = normalizeSkillMarkdown(md, { slug: basename(abs), source: rawSource })
    return skillInspection(plan, rawSource, [])
  }
  const pkgPath = await resolveContainedPath(rootReal, 'package.json')
  if (pkgPath !== undefined) {
    const pkg: unknown = JSON.parse(await readContainedText(pkgPath, 'package.json'))
    if (isRecord(pkg) && hasOrsusBundlePatch(pkg)) {
      return bundleInspectionFromPackageJson(pkg, rawSource, `file:${abs}`)
    }
  }
  throw invalid('extension.invalid-source', { detail: `No recognized Orsus bundle, Claude plugin, or SKILL.md found at ${abs}.` })
}

/**
 * Inspect any pasted internet extension source (GitHub URL/shorthand, raw `SKILL.md` URL,
 * `npx`/`uvx` command, npm/PyPI package, HTTP MCP endpoint, local path, or JSON manifest)
 * and classify it into one of the four canonical normalization tracks without modifying state.
 * @param rawSource - raw text pasted or typed by a user or agent.
 * @param options - optional fetch and timeout overrides.
 * @returns normalized inspection preview covering track, name, category, tags, MCP servers, and skills.
 */
export async function inspectInternetExtension(
  rawSource: string,
  options: NormalizerOptions = {},
): Promise<ExtensionInspectionResult> {
  const source = rawSource.trim()
  if (source === '') throw invalid('extension.invalid-source', { detail: 'Extension source must not be empty.' })

  // 1. Pasted JSON manifest (`{ "mcpServers": ... }`, single MCP server, Claude plugin, or package.json).
  if (source.startsWith('{')) {
    let parsed: unknown
    try {
      parsed = JSON.parse(source)
    } catch (error) {
      throw invalid('extension.invalid-source', { detail: error instanceof Error ? error.message : String(error) })
    }
    if (!isRecord(parsed)) throw invalid('extension.invalid-source', { detail: 'JSON payload must be an object.' })
    if (hasOrsusBundlePatch(parsed)) {
      const pkgName = asString(parsed['name'])
      if (pkgName === undefined) throw invalid('extension.invalid-source', { detail: 'Orsus bundle manifest requires a package name.' })
      return bundleInspectionFromPackageJson(parsed, source, pkgName)
    }
    if (parsed['skills'] !== undefined || parsed['commands'] !== undefined || parsed['hooks'] !== undefined) {
      const name = asString(parsed['name']) ?? 'claude-plugin'
      const description = asString(parsed['description']) ?? 'Imported Claude plugin'
      const version = asString(parsed['version']) ?? '1.0.0'
      const category = normalizeExtensionCategory(asString(parsed['category']))
        ?? classifyExtensionCategory({ id: name, name, desc: description })
      const mcpServers = isRecord(parsed['mcpServers'])
        ? extractMcpServersFromRecord({ mcpServers: parsed['mcpServers'] }, category, name)
        : []
      const skills: NormalizedSkillPlan[] = []
      if (Array.isArray(parsed['skills'])) {
        for (const item of parsed['skills']) {
          if (isRecord(item) && typeof item['content'] === 'string') {
            skills.push(normalizeSkillMarkdown(item['content'], {
              slug: asString(item['name']) ?? name,
              name: asString(item['name']),
              description: asString(item['description']),
              source: `inline:${name}`,
              version,
              category,
            }))
          }
        }
      }
      return {
        track: 'claude-plugin',
        source,
        name,
        description,
        category,
        tags: deriveExtensionTags({ id: name, category, keywords: ['claude-plugin'] }),
        version,
        mcpServers,
        skills,
        warnings: [],
      }
    }
    const mcpServers = extractMcpServersFromRecord(parsed)
    if (mcpServers.length === 0) {
      throw invalid('extension.invalid-source', { detail: 'JSON object contains no valid mcpServers, bundle, or plugin definition.' })
    }
    const first = mcpServers[0] as NormalizedMcpServerPlan
    return {
      track: 'mcp-server',
      source,
      name: mcpServers.length === 1 ? first.serverName : `${String(mcpServers.length)} MCP servers`,
      description: mcpServers.map(s => s.serverName).join(', '),
      category: first.category,
      tags: first.tags,
      mcpServers,
      skills: [],
      warnings: [],
    }
  }

  // 2. `npx`, `uvx`, `pipx run`, or `pypi:` command specs -> canonical stdio MCP server.
  if (/^pypi:/i.test(source)) {
    const pkg = source.slice('pypi:'.length).trim()
    if (pkg === '' || /\s/.test(pkg)) throw invalid('extension.invalid-source', { detail: 'Invalid pypi: package specifier.' })
    const serverName = sanitizeServerName(pkg)
    const category = classifyExtensionCategory({ id: serverName, name: pkg, target: source, keywords: ['mcp', 'pypi'] })
    const tags = deriveExtensionTags({ id: serverName, category, group: 'connector', transport: 'stdio', keywords: ['mcp', 'uvx'] })
    return {
      track: 'mcp-server',
      source,
      name: serverName,
      description: `uvx ${pkg}`,
      category,
      tags,
      mcpServers: [{ serverName, transport: 'stdio', command: 'uvx', args: [pkg], auth: 'local', category, tags }],
      skills: [],
      warnings: [],
    }
  }

  const tokens = splitCommandTokens(source)
  const head = tokens[0]?.toLowerCase()
  if (head === 'npx' && tokens.length > 1) {
    const rest = tokens.slice(1)
    let pkg: string | undefined
    for (let i = 0; i < rest.length; i += 1) {
      const tok = rest[i]
      if (tok === undefined) continue
      if (tok === '-p' || tok === '--package') { pkg = rest[i + 1]; i += 1; continue }
      if (tok.startsWith('--package=')) { pkg = tok.slice('--package='.length); continue }
      if (tok.startsWith('-')) continue
      pkg = tok
      break
    }
    if (pkg === undefined || pkg === '') throw invalid('extension.invalid-source', { detail: 'npx command requires a package name.' })
    const hasYes = rest.includes('-y') || rest.includes('--yes')
    const args = hasYes ? rest : ['-y', ...rest]
    const serverName = sanitizeServerName(pkg)
    const category = classifyExtensionCategory({ id: serverName, name: pkg, target: source, keywords: ['mcp', 'npx'] })
    const tags = deriveExtensionTags({ id: serverName, category, group: 'connector', transport: 'stdio', keywords: ['mcp', 'npx'] })
    return {
      track: 'mcp-server',
      source,
      name: serverName,
      description: `npx ${args.join(' ')}`,
      category,
      tags,
      mcpServers: [{ serverName, transport: 'stdio', command: 'npx', args, auth: 'local', category, tags }],
      skills: [],
      warnings: [],
    }
  }
  if ((head === 'uvx' || (head === 'pipx' && tokens[1]?.toLowerCase() === 'run')) && tokens.length > 1) {
    const rest = head === 'pipx' ? tokens.slice(2) : tokens.slice(1)
    let pkg: string | undefined
    for (let i = 0; i < rest.length; i += 1) {
      const tok = rest[i]
      if (tok === undefined) continue
      if (tok === '--from' || tok === '--with') { if (tok === '--from') pkg = rest[i + 1]; i += 1; continue }
      if (tok.startsWith('--from=')) { pkg = tok.slice('--from='.length); continue }
      if (tok.startsWith('-')) continue
      pkg = tok
      break
    }
    if (pkg === undefined || pkg === '') throw invalid('extension.invalid-source', { detail: 'uvx command requires a package name.' })
    const serverName = sanitizeServerName(pkg)
    const category = classifyExtensionCategory({ id: serverName, name: pkg, target: source, keywords: ['mcp', 'uvx'] })
    const tags = deriveExtensionTags({ id: serverName, category, group: 'connector', transport: 'stdio', keywords: ['mcp', 'uvx'] })
    return {
      track: 'mcp-server',
      source,
      name: serverName,
      description: `uvx ${rest.join(' ')}`,
      category,
      tags,
      mcpServers: [{ serverName, transport: 'stdio', command: 'uvx', args: rest, auth: 'local', category, tags }],
      skills: [],
      warnings: [],
    }
  }

  // 3. GitHub shorthand (`github:owner/repo[/subpath][#ref]`, `owner/repo[#ref]`, or `https://github.com/...`).
  const ghPrefix = GITHUB_PREFIX_RE.exec(source)
  if (ghPrefix !== null) {
    return await inspectGithubRepo(source, ghPrefix[1] as string, ghPrefix[2] as string, ghPrefix[4], ghPrefix[3], undefined, options)
  }
  const ghWeb = GITHUB_WEB_RE.exec(source)
  if (ghWeb !== null && !/\.(?:tgz|tar\.gz)(?:#.*)?$/i.test(source)) {
    const mode = ghWeb[3]?.toLowerCase()
    const ref = mode !== undefined ? ghWeb[4] : ghWeb[6]
    const tail = ghWeb[5]
    return await inspectGithubRepo(
      source,
      ghWeb[1] as string,
      ghWeb[2] as string,
      ref,
      mode === 'tree' ? tail : undefined,
      mode === 'blob' ? tail : undefined,
      options,
    )
  }

  // 4. Direct HTTP(S) URLs: raw SKILL.md, JSON manifests, tarballs, or Streamable HTTP/SSE MCP endpoints.
  if (/^https?:\/\//i.test(source)) {
    const url = assertSafeHttpUrl(source)
    const lowerPath = url.pathname.toLowerCase()
    if (/\.(?:tgz|tar\.gz)$/i.test(lowerPath)) {
      const base = basename(url.pathname).replace(/\.(?:tgz|tar\.gz)$/i, '')
      const category = classifyExtensionCategory({ id: base, name: base, target: source })
      return {
        track: 'orsus-bundle',
        source,
        name: base,
        description: `Tarball bundle from ${url.host}`,
        category,
        tags: deriveExtensionTags({ id: base, category, group: 'bundle' }),
        bundleSpec: source,
        mcpServers: [],
        skills: [],
        warnings: [],
      }
    }
    if (lowerPath.endsWith('/skill.md') || lowerPath === '/skill.md' || lowerPath.endsWith('.md')) {
      const fetched = await fetchTextSafe(url.href, options)
      if (!fetched.ok) throw invalid('extension.fetch-failed', { detail: `Failed to fetch ${url.href}: ${fetched.error}` })
      const segments = url.pathname.split('/').filter(Boolean)
      const slugHint = segments.at(-1)?.toLowerCase() === 'skill.md'
        ? (segments.at(-2) ?? url.hostname.split('.')[0] ?? 'skill')
        : basename(url.pathname, '.md')
      const plan = normalizeSkillMarkdown(fetched.text, { slug: slugHint, source: url.href })
      return skillInspection(plan, url.href, [])
    }
    if (lowerPath.endsWith('.json')) {
      const fetched = await fetchTextSafe(url.href, options, 'application/json')
      if (!fetched.ok) throw invalid('extension.fetch-failed', { detail: `Failed to fetch ${url.href}: ${fetched.error}` })
      return await inspectInternetExtension(fetched.text, options)
    }
    // Check ClawHub or explicit skill landing URLs before assuming MCP endpoint.
    if (/(?:clawhub|\/skills\/)/i.test(url.href)) {
      const fetched = await fetchTextSafe(url.href, options)
      if (fetched.ok && (fetched.contentType.includes('markdown') || fetched.text.trimStart().startsWith('---'))) {
        const segments = url.pathname.split('/').filter(Boolean)
        const plan = normalizeSkillMarkdown(fetched.text, { slug: segments.at(-1) ?? 'skill', source: url.href })
        return skillInspection(plan, url.href, [])
      }
    }
    // Streamable HTTP / SSE MCP server URL.
    const hostBase = url.hostname.replace(/^(?:www|mcp|api)\./i, '').split('.')[0] ?? 'mcp-server'
    const serverName = sanitizeServerName(hostBase)
    const category = classifyExtensionCategory({ id: serverName, name: hostBase, target: url.href, keywords: ['mcp'] })
    const tags = deriveExtensionTags({ id: serverName, category, group: 'connector', transport: 'streamable-http', keywords: ['mcp'] })
    return {
      track: 'mcp-server',
      source: url.href,
      name: serverName,
      description: url.href,
      category,
      tags,
      mcpServers: [{
        serverName,
        transport: 'streamable-http',
        url: url.href,
        auth: 'oauth',
        category,
        tags,
      }],
      skills: [],
      warnings: [],
    }
  }

  // 5. Local path (`/...`, `file:/...`, `link:/...`).
  const localTarget = source.replace(/^(?:file|link):/, '')
  if (localTarget !== source || isAbsolute(localTarget)) {
    if (!isAbsolute(localTarget)) throw invalid('extension.invalid-source', { detail: 'Local paths must be absolute.' })
    return await inspectLocalPath(source, localTarget)
  }

  // 6. Plain GitHub `owner/repo[#ref]` shorthand (distinct from `@scope/pkg`).
  if (!source.startsWith('@')) {
    const ghShort = GITHUB_SHORTHAND_RE.exec(source)
    if (ghShort !== null) {
      return await inspectGithubRepo(source, ghShort[1] as string, ghShort[2] as string, ghShort[3], undefined, undefined, options)
    }
  }

  // 7. Non-GitHub git URLs.
  if (/^(?:git(?:\+[a-z]+)?:\/\/|git@[^:]+:|(?:gitlab|bitbucket|gist):)/i.test(source)) {
    const base = basename(source.replace(/#.*$/, '')).replace(/\.git$/i, '') || 'git-plugin'
    const category = classifyExtensionCategory({ id: base, name: base, target: source })
    return {
      track: 'orsus-bundle',
      source,
      name: base,
      description: `Git plugin ${source}`,
      category,
      tags: deriveExtensionTags({ id: base, category, group: 'bundle' }),
      bundleSpec: source,
      mcpServers: [],
      skills: [],
      warnings: [],
    }
  }

  // 8. npm package specifier (`@scope/pkg`, `pkg@1.0.0`, `npm:@scope/pkg`).
  const npmSpec = source.replace(/^npm:/i, '')
  const at = npmSpec.indexOf('@', 1)
  const pkgName = at === -1 ? npmSpec : npmSpec.slice(0, at)
  if (!NPM_NAME_RE.test(pkgName)) {
    throw invalid('extension.invalid-source', { detail: `Unrecognized extension source: ${source}` })
  }
  const registryDoc = await fetchJsonSafe(`https://registry.npmjs.org/${encodeURIComponent(pkgName)}/latest`, options)
  if (registryDoc !== undefined) {
    if (hasOrsusBundlePatch(registryDoc)) {
      return bundleInspectionFromPackageJson(registryDoc, source, npmSpec)
    }
    if (looksLikeMcpPackage(registryDoc)) {
      const serverName = sanitizeServerName(pkgName)
      const desc = asString(registryDoc['description']) ?? `MCP server ${npmSpec}`
      const category = classifyExtensionCategory({
        id: serverName,
        name: pkgName,
        desc,
        target: npmSpec,
        keywords: asStringArray(registryDoc['keywords']),
      })
      const tags = deriveExtensionTags({
        id: serverName,
        category,
        group: 'connector',
        transport: 'stdio',
        keywords: ['mcp', ...asStringArray(registryDoc['keywords'])],
      })
      return {
        track: 'mcp-server',
        source,
        name: serverName,
        description: desc,
        category,
        tags,
        ...(asString(registryDoc['version']) === undefined ? {} : { version: asString(registryDoc['version']) }),
        mcpServers: [{
          serverName,
          transport: 'stdio',
          command: 'npx',
          args: ['-y', npmSpec],
          auth: 'local',
          category,
          tags,
        }],
        skills: [],
        warnings: [],
      }
    }
  }
  if (/(?:^|[-/_])mcp(?:[-/_]|$)/i.test(pkgName)) {
    const serverName = sanitizeServerName(pkgName)
    const category = classifyExtensionCategory({ id: serverName, name: pkgName, target: npmSpec, keywords: ['mcp'] })
    const tags = deriveExtensionTags({ id: serverName, category, group: 'connector', transport: 'stdio', keywords: ['mcp', 'npx'] })
    return {
      track: 'mcp-server',
      source,
      name: serverName,
      description: `npx -y ${npmSpec}`,
      category,
      tags,
      mcpServers: [{
        serverName,
        transport: 'stdio',
        command: 'npx',
        args: ['-y', npmSpec],
        auth: 'local',
        category,
        tags,
      }],
      skills: [],
      warnings: [],
    }
  }
  const fallbackCategory = classifyExtensionCategory({ id: pkgName, name: pkgName, target: npmSpec })
  return {
    track: 'orsus-bundle',
    source,
    name: pkgName,
    description: asString(registryDoc?.['description']) ?? `npm package ${npmSpec}`,
    category: fallbackCategory,
    tags: deriveExtensionTags({ id: pkgName, category: fallbackCategory, group: 'bundle' }),
    ...(asString(registryDoc?.['version']) === undefined ? {} : { version: asString(registryDoc?.['version']) }),
    bundleSpec: npmSpec,
    mcpServers: [],
    skills: [],
    warnings: [],
  }
}

type ExtensionRollbackFn = () => Promise<readonly RollbackFailure[]>

export type { ExtensionRollbackPort }

declare module '@moonweaveai/cordis' {
  interface Context {
    extensionInstallRollbacks?: ExtensionRollbackPort
  }
}

const MAX_EXTENSION_ROLLBACKS = 64

/** Shared teardown barrier letting `workspace-people` drain admitted extension installs before closing storage. */
export interface ExtensionHostLifecycle {
  readonly activeInstalls: Set<Promise<void>>
  disposed: boolean
}

interface RollbackRegistryHostState extends ExtensionHostLifecycle {
  readonly entries: Map<string, ExtensionRollbackFn>
}

function trackActiveInstall<T>(state: RollbackRegistryHostState, work: () => Promise<T>): Promise<T> {
  if (state.disposed) {
    return Promise.reject(new Error('workspace-people is disposed; refusing extension installation.'))
  }
  const task = work()
  const tracked = task.then(() => undefined, () => undefined)
  state.activeInstalls.add(tracked)
  void tracked.finally(() => {
    state.activeInstalls.delete(tracked)
  })
  return task
}

function registerExtensionRollback(registry: Map<string, ExtensionRollbackFn>, fn: ExtensionRollbackFn): string {
  while (registry.size >= MAX_EXTENSION_ROLLBACKS) {
    const oldest = registry.keys().next()
    if (oldest.done) break
    registry.delete(oldest.value)
  }
  const token = randomUUID()
  registry.set(token, fn)
  return token
}

interface RollbackStep {
  readonly id: string
  readonly run: () => Promise<void>
}

async function runRollbackSteps(steps: readonly RollbackStep[]): Promise<RollbackFailure[]> {
  const failures: RollbackFailure[] = []
  for (let i = steps.length - 1; i >= 0; i -= 1) {
    const step = steps[i]
    if (step === undefined) continue
    try {
      await step.run()
    } catch (error: unknown) {
      failures.push({ id: step.id, error: error instanceof Error ? error.message : String(error) })
    }
  }
  return failures
}

function isEnoentError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT'
}

function formatUnknownError(error: unknown): string {
  if (error instanceof Error) return error.message
  if (typeof error === 'string') return error
  try {
    return JSON.stringify(error)
  } catch {
    return 'unknown error'
  }
}

interface PreflightMcpItem {
  readonly plan: NormalizedMcpServerPlan
  readonly serverName: string
  readonly connectorId: string
  readonly transport: 'stdio' | 'streamable-http'
  readonly auth: 'oauth' | 'apikey' | 'local'
  readonly mergedEnv: Record<string, string>
  readonly mergedHeaders: Record<string, string>
  readonly cwd: string | undefined
  readonly category: ExtensionDomainCategory
  readonly target: string
  readonly displayTarget: string
  readonly mcpConfig: Record<string, unknown>
  readonly existedBefore: boolean
  readonly priorEditorEntry: {
    readonly id: string
    readonly name: string
    readonly disabled?: boolean
    readonly config?: Record<string, unknown>
  } | undefined
  readonly hadUnownedEditorEntry: boolean
  readonly priorConfigRow: ConnectorConfigRecord | undefined
  readonly priorConnectorRow: ConnectorRecord | undefined
  readonly priorMeta: ReturnType<Catalog['getConnectorMeta']>
}

interface PreflightSkillItem {
  readonly plan: NormalizedSkillPlan
  readonly skillDir: string
  readonly existingSkillFile: string
  readonly dirExistedBefore: boolean
  readonly hadSkillMdBefore: boolean
  readonly priorSkillText: string | undefined
  readonly priorRow: SkillRecord | undefined
  readonly priorMeta: ReturnType<SkillRegistrarHandle['getMeta']>
  readonly rowState: 'absent' | 'trashed' | 'active'
  readonly priorDisabledFileExisted: boolean
  readonly priorDisabled: boolean
}

function preflightMcpServers(
  env: PeopleEnv,
  actor: WorkspaceActor,
  catalog: Catalog,
  servers: readonly NormalizedMcpServerPlan[],
  overrides: Pick<UniversalInstallInput, 'name' | 'category' | 'env' | 'cwd' | 'headers' | 'auth' | 'transport'>,
): PreflightMcpItem[] {
  const { ctx, domain } = env
  const editor = readConfigEditor(ctx)
  const single = servers.length === 1
  const byId = new Map<string, PreflightMcpItem>()
  const cfgTable = scopedTable(domain.table('connector_config'), actor.spaceId)
  const connTable = scopedTable(domain.table('connector'), actor.spaceId)
  const catalogRows = catalog.rows(actor.spaceId)

  for (const plan of servers) {
    const serverName = single && overrides.name !== undefined && overrides.name.trim() !== ''
      ? sanitizeServerName(overrides.name)
      : plan.serverName
    const connectorId = `${CONNECTOR_PREFIX}${serverName}`
    const transport = single && overrides.transport !== undefined ? overrides.transport : plan.transport
    const auth = single && overrides.auth !== undefined ? overrides.auth : plan.auth
    const mergedEnv = { ...(plan.env ?? {}), ...(single ? overrides.env : undefined) }
    const mergedHeaders = { ...(plan.headers ?? {}), ...(single ? overrides.headers : undefined) }
    const cwd = (single && overrides.cwd !== undefined && overrides.cwd.trim() !== '') ? overrides.cwd.trim() : plan.cwd
    const category = overrides.category ?? plan.category
    const target = transport === 'stdio' ? (plan.command ?? '') : (plan.url ?? '')
    const displayTarget = transport === 'stdio'
      ? [plan.command ?? '', ...(plan.args ?? [])].filter(Boolean).join(' ')
      : target
    const mcpConfig = buildMcpClientConfig(ctx, serverName, {
      auth,
      transport,
      target,
      ...(plan.args === undefined ? {} : { args: plan.args }),
      ...(Object.keys(mergedHeaders).length === 0 ? {} : { headers: mergedHeaders }),
      ...(Object.keys(mergedEnv).length === 0 ? {} : { env: mergedEnv }),
      ...(cwd === undefined ? {} : { cwd }),
    })
    const prev = byId.get(connectorId)
    if (prev !== undefined) {
      byId.set(connectorId, { ...prev, plan, transport, auth, mergedEnv, mergedHeaders, cwd, category, target, displayTarget, mcpConfig })
      continue
    }
    const existing = editor === undefined ? undefined : findMcpEntry(editor, serverName)
    const owned = existing === undefined ? false : (editor?.describe?.(existing).profileOwned ?? true)
    const priorEditorEntry = existing !== undefined && owned
      ? {
        id: existing.options.id,
        name: existing.options.name,
        ...(existing.options.disabled === undefined ? {} : { disabled: existing.options.disabled }),
        ...(existing.options.config === undefined ? {} : { config: structuredClone(existing.options.config) }),
      }
      : undefined
    const priorConfigRaw = cfgTable.get(serverName)
    const priorConfigRow = priorConfigRaw === undefined ? undefined : structuredClone(priorConfigRaw)
    const priorConnectorRaw = connTable.get(serverName)
    const priorConnectorRow = priorConnectorRaw === undefined ? undefined : structuredClone(priorConnectorRaw)
    const priorMetaRaw = catalog.getConnectorMeta(actor.spaceId, serverName)
    const priorMeta = priorMetaRaw === undefined ? undefined : structuredClone(priorMetaRaw)
    const existedInCatalog = catalogRows.some(item => item.id === connectorId && item['installed'] === true)
    const existedBefore = existing !== undefined || priorConfigRow !== undefined || priorConnectorRow !== undefined || existedInCatalog
    byId.set(connectorId, {
      plan,
      serverName,
      connectorId,
      transport,
      auth,
      mergedEnv,
      mergedHeaders,
      cwd,
      category,
      target,
      displayTarget,
      mcpConfig,
      existedBefore,
      priorEditorEntry,
      hadUnownedEditorEntry: existing !== undefined && !owned,
      priorConfigRow,
      priorConnectorRow,
      priorMeta,
    })
  }
  return [...byId.values()]
}

async function preflightSkills(
  env: PeopleEnv,
  actor: WorkspaceActor,
  skillRegistrar: SkillRegistrarHandle,
  skills: readonly NormalizedSkillPlan[],
  overrides: {
    readonly name?: string | undefined
    readonly category?: ExtensionDomainCategory | undefined
  },
  orsusHome: string,
): Promise<PreflightSkillItem[]> {
  if (skills.length === 0) return []
  // Phase 1: read .disabled.json once and capture every affected target's manifest before mutating any resource.
  const { existed: priorDisabledFileExisted, slugs: priorDisabledSet } = await readDisabledSkillOverrideState(orsusHome)
  const skillTable = scopedTable(env.domain.table('skill'), actor.spaceId)
  const single = skills.length === 1
  const bySlug = new Map<string, PreflightSkillItem>()

  for (const rawPlan of skills) {
    const plan = (single && (overrides.name !== undefined || overrides.category !== undefined))
      ? normalizeSkillMarkdown(rawPlan.body, {
        slug: overrides.name ?? rawPlan.slug,
        name: overrides.name ?? rawPlan.name,
        description: rawPlan.description,
        source: rawPlan.source,
        version: rawPlan.version,
        category: overrides.category ?? rawPlan.category,
        tags: rawPlan.tags,
        approvedBy: actor.id,
      })
      : normalizeSkillMarkdown(rawPlan.body, {
        slug: rawPlan.slug,
        name: rawPlan.name,
        description: rawPlan.description,
        source: rawPlan.source,
        version: rawPlan.version,
        category: overrides.category ?? rawPlan.category,
        tags: rawPlan.tags,
        approvedBy: actor.id,
      })
    const prev = bySlug.get(plan.slug)
    if (prev !== undefined) {
      bySlug.set(plan.slug, { ...prev, plan })
      continue
    }
    const skillDir = canonicalSkillDir(plan.slug, orsusHome)
    const existingSkillFile = join(skillDir, 'SKILL.md')
    let dirExistedBefore = false
    try {
      await lstat(skillDir)
      dirExistedBefore = true
    } catch (error: unknown) {
      if (!isEnoentError(error)) throw error
    }
    let hadSkillMdBefore = false
    let priorSkillText: string | undefined
    if (dirExistedBefore) {
      try {
        priorSkillText = await readFile(existingSkillFile, 'utf8')
        hadSkillMdBefore = true
      } catch (error: unknown) {
        if (!isEnoentError(error)) throw error
      }
    }
    const rawRow = skillTable.get(plan.slug)
    const priorRow = rawRow === undefined ? undefined : structuredClone(rawRow)
    const rawMeta = skillRegistrar.getMeta(actor.spaceId, plan.slug)
    const priorMeta = rawMeta === undefined ? undefined : structuredClone(rawMeta)
    const rowState: 'absent' | 'trashed' | 'active' = priorRow === undefined
      ? 'absent'
      : priorRow.trashed === true ? 'trashed' : 'active'
    bySlug.set(plan.slug, {
      plan,
      skillDir,
      existingSkillFile,
      dirExistedBefore,
      hadSkillMdBefore,
      priorSkillText,
      priorRow,
      priorMeta,
      rowState,
      priorDisabledFileExisted,
      priorDisabled: priorDisabledSet.has(plan.slug),
    })
  }
  return [...bySlug.values()]
}

async function installNormalizedMcpServers(
  env: PeopleEnv,
  actor: WorkspaceActor,
  catalog: Catalog,
  servers: readonly PreflightMcpItem[],
  overrides: {
    readonly grantAgents?: boolean | undefined
  },
  rollbackSteps: RollbackStep[],
): Promise<{ readonly receipts: InstalledMcpServerReceipt[]; readonly patches: EntityPatch[] }> {
  const { ctx, domain } = env
  const receipts: InstalledMcpServerReceipt[] = []
  const patches: EntityPatch[] = []
  const editor = readConfigEditor(ctx)
  const pm = ctx.get('pluginManager')
  const runtime = ctx.get('mcpResources')

  for (const item of servers) {
    const {
      serverName, connectorId, transport, auth, mergedEnv, mergedHeaders,
      cwd, category, target, displayTarget, mcpConfig, plan,
    } = item
    const addedEntryId = mcpEntryId(serverName)
    const priorSecrets = await readConnectorSecrets(ctx, actor.spaceId, serverName)
    let addedEntry = false
    let editedEntryId: string | undefined
    let toggledLiveEntryId: PluginInfo['entryId'] | undefined
    let priorLiveEnabled: boolean | undefined
    let mountedDynamic = false
    let secretsWritten = false
    let pushedUndo = false
    const registerConnectorUndo = (): void => {
      if (pushedUndo) return
      pushedUndo = true
      rollbackSteps.push({
        id: connectorId,
        run: async () => {
          if (editor !== undefined) {
            if (editedEntryId !== undefined) {
              const currentEntry = editor.entries().find(entry => entry.options.id === editedEntryId)
              if (currentEntry !== undefined && item.priorEditorEntry?.config !== undefined && hasConfigEditorEdit(editor)) {
                const priorCfg = item.priorEditorEntry.config
                await translate(() => editor.edit(currentEntry, () => priorCfg))
              }
            }
            if (addedEntry) {
              const currentEntry = editor.entries().find(entry => entry.options.id === addedEntryId)
              if (currentEntry !== undefined) await translate(() => editor.removeEntry(currentEntry.options.id))
            }
            if (editedEntryId === undefined && !item.hadUnownedEditorEntry && item.priorEditorEntry !== undefined) {
              const prior = item.priorEditorEntry
              await translate(() => editor.addEntry(prior))
            }
            if (
              toggledLiveEntryId !== undefined
              && priorLiveEnabled !== undefined
              && pm !== undefined
              && typeof pm.setPluginEnabled === 'function'
            ) {
              const entryIdToRestore = toggledLiveEntryId
              const enabledToRestore = priorLiveEnabled
              await translate(() => pm.setPluginEnabled(entryIdToRestore, enabledToRestore))
            }
          }
          if (mountedDynamic) {
            await catalog.unmountDynamicMcp(serverName)
            if (item.priorConfigRow !== undefined && item.priorConfigRow.enabled && item.priorConfigRow.target !== undefined) {
              const priorMcpConfig = buildMcpClientConfig(ctx, serverName, {
                auth: item.priorConfigRow.auth,
                transport: item.priorConfigRow.transport,
                target: item.priorConfigRow.target,
                args: item.priorConfigRow.args,
                headers: priorSecrets?.headers ?? item.priorMeta?.headers,
                env: priorSecrets?.env ?? item.priorMeta?.env,
                cwd: item.priorConfigRow.cwd ?? item.priorMeta?.cwd,
              })
              await catalog.mountDynamicMcp(serverName, priorMcpConfig)
            }
          }
          if (secretsWritten) {
            if (priorSecrets !== undefined) await saveConnectorSecrets(ctx, actor.spaceId, serverName, priorSecrets)
            else await deleteConnectorSecrets(ctx, actor.spaceId, serverName)
          }
          if (item.priorMeta !== undefined) catalog.setConnectorMeta(actor.spaceId, serverName, item.priorMeta)
          else catalog.clearConnectorMeta(actor.spaceId, serverName)
          await domain.transaction((tx) => {
            const cfgTx = scopedTxTable(tx.table('connector_config'), actor.spaceId)
            if (item.priorConfigRow !== undefined) cfgTx.put(serverName, item.priorConfigRow)
            else cfgTx.delete(serverName)
            const connTx = scopedTxTable(tx.table('connector'), actor.spaceId)
            if (item.priorConnectorRow !== undefined) connTx.put(serverName, item.priorConnectorRow)
            else connTx.delete(serverName)
          })
          await pluginOutcome(env, actor, catalog, connectorId)
        },
      })
    }

    if (editor !== undefined) {
      const existing = findMcpEntry(editor, serverName)
      if (existing !== undefined) {
        const owned = editor.describe?.(existing).profileOwned ?? true
        const liveEntry = catalog.pluginEntryOf(existing.options.id) ?? catalog.pluginEntryOf(addedEntryId)
        if (hasConfigEditorEdit(editor)) {
          if (
            liveEntry !== undefined
            && (!liveEntry.enabled || existing.options.disabled === true)
            && liveEntry.readOnlyReason === undefined
            && pm !== undefined
            && typeof pm.setPluginEnabled === 'function'
          ) {
            priorLiveEnabled = liveEntry.enabled
            toggledLiveEntryId = liveEntry.entryId
            registerConnectorUndo()
            await translate(() => pm.setPluginEnabled(liveEntry.entryId, true))
          }
          const currentEntry = findMcpEntry(editor, serverName) ?? existing
          try {
            await translate(() => editor.edit(currentEntry, () => mcpConfig))
            editedEntryId = currentEntry.options.id
            registerConnectorUndo()
          } catch (editError: unknown) {
            if (!owned) throw editError
            await translate(() => editor.removeEntry(currentEntry.options.id))
            registerConnectorUndo()
            await translate(() => editor.addEntry({ id: addedEntryId, name: MCP_CLIENT_PLUGIN, config: mcpConfig }))
            addedEntry = true
            registerConnectorUndo()
          }
        } else {
          if (owned) {
            await translate(() => editor.removeEntry(existing.options.id))
            registerConnectorUndo()
          } else if (existing.options.id === addedEntryId) {
            throw invalid('plugin.entry-unowned', { id: connectorId })
          }
          await translate(() => editor.addEntry({ id: addedEntryId, name: MCP_CLIENT_PLUGIN, config: mcpConfig }))
          addedEntry = true
          registerConnectorUndo()
          if (
            liveEntry !== undefined
            && (!liveEntry.enabled || existing.options.disabled === true)
            && liveEntry.readOnlyReason === undefined
            && pm !== undefined
            && typeof pm.setPluginEnabled === 'function'
          ) {
            priorLiveEnabled = liveEntry.enabled
            toggledLiveEntryId = liveEntry.entryId
            await translate(() => pm.setPluginEnabled(liveEntry.entryId, true))
          }
        }
      } else {
        await translate(() => editor.addEntry({ id: addedEntryId, name: MCP_CLIENT_PLUGIN, config: mcpConfig }))
        addedEntry = true
        registerConnectorUndo()
      }
    } else {
      const mounted = await catalog.mountDynamicMcp(serverName, mcpConfig)
      if (mounted) {
        mountedDynamic = true
        registerConnectorUndo()
      }
    }

    await saveConnectorSecrets(ctx, actor.spaceId, serverName, {
      ...(Object.keys(mergedHeaders).length === 0 ? {} : { headers: mergedHeaders }),
      ...(Object.keys(mergedEnv).length === 0 ? {} : { env: mergedEnv }),
    })
    secretsWritten = true
    registerConnectorUndo()

    catalog.setConnectorMeta(actor.spaceId, serverName, {
      category,
      tags: deriveExtensionTags({ id: serverName, category, group: 'connector', transport, keywords: ['mcp', ...plan.tags] }),
      ...(Object.keys(mergedEnv).length === 0 ? {} : { env: mergedEnv }),
      ...(cwd === undefined ? {} : { cwd }),
      ...(Object.keys(mergedHeaders).length === 0 ? {} : { headers: mergedHeaders }),
    })
    registerConnectorUndo()

    const storedArgs = transport === 'stdio' && plan.args !== undefined ? [...plan.args] : undefined
    const storedTarget = storedArgs !== undefined ? target : displayTarget
    await domain.transaction((tx) => {
      scopedTxTable(tx.table('connector_config'), actor.spaceId).put(serverName, {
        spaceId: actor.spaceId,
        name: serverName,
        auth,
        transport,
        target: storedTarget,
        ...(storedArgs === undefined ? {} : { args: storedArgs }),
        ...(cwd === undefined ? {} : { cwd }),
        category,
        enabled: true,
        updatedAt: Date.now(),
      })
    })
    registerConnectorUndo()

    let probed = false
    let toolCount: number | undefined
    let probeError: string | undefined
    if (runtime !== undefined && typeof runtime.test === 'function') {
      try {
        const probeRes: unknown = await runtime.test(mcpConfig)
        probed = true
        if (isRecord(probeRes) && probeRes['ok'] === true && Array.isArray(probeRes['tools'])) {
          toolCount = probeRes['tools'].length
        } else if (isRecord(probeRes) && typeof probeRes['error'] === 'string') {
          probeError = probeRes['error']
        }
      } catch (error) {
        probed = true
        probeError = error instanceof Error ? error.message : String(error)
      }
    }

    if (overrides.grantAgents !== false) {
      const granted = await grantMcpServerToActiveResidents(
        env,
        actor,
        serverName,
        catalog,
        (residentId, undo) => { rollbackSteps.push({ id: `${connectorId}:charter:${residentId}`, run: undo }) },
      )
      patches.push(...granted)
    }
    const out = await pluginOutcome(env, actor, catalog, connectorId)
    patches.push(...out.patches)
    receipts.push({
      id: connectorId,
      serverName,
      transport,
      probed,
      ...(toolCount === undefined ? {} : { toolCount }),
      ...(probeError === undefined ? {} : { probeError }),
      existedBefore: item.existedBefore,
    })
  }
  return { receipts, patches }
}

async function installNormalizedSkills(
  env: PeopleEnv,
  actor: WorkspaceActor,
  skillRegistrar: SkillRegistrarHandle,
  skillCatalog: SkillCatalog,
  skills: readonly PreflightSkillItem[],
  overrides: {
    readonly agents?: readonly string[] | undefined
    readonly grantAgents?: boolean | undefined
  },
  orsusHome: string,
  rollbackSteps: RollbackStep[],
  hostState?: RollbackRegistryHostState,
): Promise<{ readonly receipts: InstalledSkillReceipt[]; readonly patches: EntityPatch[] }> {
  const { ctx, domain } = env
  const receipts: InstalledSkillReceipt[] = []
  const patches: EntityPatch[] = []
  const explicitAgents = [...new Set(overrides.agents ?? [])]

  for (const item of skills) {
    const { plan, skillDir, existingSkillFile, dirExistedBefore, hadSkillMdBefore, priorSkillText, priorRow, priorMeta } = item
    const prior: InstalledSkillPriorState = {
      rowExisted: priorRow !== undefined,
      rowState: item.rowState,
      dirExisted: dirExistedBefore,
      hadSkillMd: hadSkillMdBefore,
      priorDisabledFileExisted: item.priorDisabledFileExisted,
      priorDisabled: item.priorDisabled,
      ...(priorRow !== undefined || priorSkillText === undefined ? {} : { priorSkillText }),
    }
    let pushedUndo = false
    let manifestCommitted = false
    const registerSkillUndo = (skillPath: string): void => {
      if (pushedUndo) return
      pushedUndo = true
      rollbackSteps.push({
        id: plan.slug,
        run: async () => {
          const emitter = ctx as { emit(name: string, ...args: unknown[]): void }
          // Restore override membership BEFORE restoring any manifest so a disabled skill is never republished.
          let overrideErr: unknown
          try {
            await writeDisabledSkillOverride(plan.slug, item.priorDisabled, orsusHome)
          } catch (error: unknown) {
            overrideErr = error
          }
          let fileRestoreErr: unknown
          let unresolvedError: Error | undefined
          if (overrideErr !== undefined && item.priorDisabled) {
            // Preserve prior SKILL.md bytes inside the verified staging root and remove active manifest fail-closed.
            const backupNote = hadSkillMdBefore && priorSkillText !== undefined
              ? await stashUnrestoredSkillManifest(orsusHome, plan.slug, priorSkillText)
              : ''
            let rmNote = ''
            try {
              await rm(skillPath, { force: true })
            } catch (rmErr: unknown) {
              rmNote = ` (failed to remove active manifest: ${formatUnknownError(rmErr)})`
            }
            unresolvedError = new Error(
              `Failed to restore disabled override for "${plan.slug}": ${formatUnknownError(overrideErr)}${backupNote}${rmNote}`,
              { cause: overrideErr },
            )
          } else {
            if (overrideErr !== undefined) {
              unresolvedError = new Error(
                `Failed to restore disabled override for "${plan.slug}": ${formatUnknownError(overrideErr)}`,
                { cause: overrideErr },
              )
            }
            if (manifestCommitted) {
              try {
                await rollbackWrittenSkillFile(skillDir, existingSkillFile, dirExistedBefore, priorSkillText)
              } catch (fileErr: unknown) {
                fileRestoreErr = fileErr
                // Never leave a denied replacement manifest authoritative on disk: stash prior bytes and remove it.
                const backupNote = hadSkillMdBefore && priorSkillText !== undefined
                  ? await stashUnrestoredSkillManifest(orsusHome, plan.slug, priorSkillText)
                  : ''
                let rmNote = ''
                try {
                  await rm(skillPath, { force: true })
                } catch (rmErr: unknown) {
                  rmNote = ` (failed to remove rejected manifest: ${formatUnknownError(rmErr)})`
                }
                unresolvedError ??= new Error(
                  `Failed to restore manifest for "${plan.slug}": ${formatUnknownError(fileErr)}${backupNote}${rmNote}`,
                  { cause: fileErr },
                )
              }
            } else if (!dirExistedBefore) {
              try {
                await rmdir(skillDir)
              } catch (_rmdirErr: unknown) {
                // Preserve directory when non-empty (unrelated concurrent files) or already removed.
              }
            }
          }
          const failClosed = (overrideErr !== undefined && item.priorDisabled) || fileRestoreErr !== undefined
          // Always complete runtime cleanup (clearMeta/unregister/reload/refresh) even when DB row restore or bump fails.
          let storageError: unknown
          try {
            if (priorRow !== undefined) {
              const restoredRow = failClosed ? { ...priorRow, on: false } : priorRow
              await domain.transaction((tx) => {
                scopedTxTable(tx.table('skill'), actor.spaceId).put(plan.slug, restoredRow)
              })
              await bump(domain, actor.spaceId, SKILL_KIND, plan.slug)
            } else {
              await domain.transaction((tx) => {
                scopedTxTable(tx.table('skill'), actor.spaceId).delete(plan.slug)
              })
            }
          } catch (dbErr: unknown) {
            storageError = dbErr
            // Best-effort quarantine in .disabled.json when SQLite UPDATE/DELETE failed so remounts stay fail-closed.
            if (!(overrideErr !== undefined && item.priorDisabled)) {
              try {
                await writeDisabledSkillOverride(plan.slug, true, orsusHome)
              } catch (quarantineErr: unknown) {
                storageError = new Error(
                  `${formatUnknownError(dbErr)}; quarantine failed: ${formatUnknownError(quarantineErr)}`,
                  { cause: dbErr },
                )
              }
            }
          } finally {
            // Replace transient metadata hints completely so rejected source/digest/version fields never survive rollback.
            skillRegistrar.clearMeta(actor.spaceId, plan.slug)
            if (failClosed || priorRow === undefined || storageError !== undefined || hostState?.disposed === true) {
              skillRegistrar.unregister(actor.spaceId, plan.slug)
            } else {
              if (priorMeta !== undefined) skillRegistrar.setMeta(actor.spaceId, plan.slug, priorMeta)
              skillRegistrar.sync(actor.spaceId, plan.slug)
            }
            emitter.emit('skill-filesystem/reload', skillPath)
            emitter.emit('skill-filesystem/reload', disabledOverridesPath(orsusHome))
            if (hostState?.disposed !== true) {
              try {
                await skillCatalog.refresh()
              } catch (refreshErr: unknown) {
                storageError ??= refreshErr
              }
            }
          }
          if (unresolvedError !== undefined && storageError !== undefined) {
            throw new Error(
              `${unresolvedError.message}; storage rollback failed: ${formatUnknownError(storageError)}`,
              { cause: unresolvedError },
            )
          }
          if (unresolvedError !== undefined) throw unresolvedError
          if (storageError !== undefined) {
            throw storageError instanceof Error ? storageError : new Error(formatUnknownError(storageError))
          }
        },
      })
    }

    const skillPath = join(skillDir, 'SKILL.md')
    // Register undo before writing so even a failed write or newly created directory is cleaned up.
    registerSkillUndo(skillPath)
    await writeCanonicalSkillFile({
      slug: plan.slug,
      description: plan.description,
      body: plan.body,
      enabled: true,
      category: plan.category,
      tags: plan.tags,
      source: plan.source,
      version: plan.version,
      approvedBy: actor.id,
    }, orsusHome, () => { manifestCommitted = true })
    await writeDisabledSkillOverride(plan.slug, false, orsusHome)

    // Notify local filesystem skill providers immediately so both Work Sessions and Residents observe the new skill without waiting.
    const emitter = ctx as { emit(name: string, ...args: unknown[]): void }
    emitter.emit('skill-filesystem/reload', skillPath)
    emitter.emit('skill-filesystem/reload', disabledOverridesPath(orsusHome))

    const existing = scopedTable(domain.table('skill'), actor.spaceId).get(plan.slug)
    const agents = explicitAgents.length > 0 ? explicitAgents : (existing?.agents ?? [])
    const storedBody = plan.body.length > KV_SKILL_BODY_MAX ? plan.body.slice(0, KV_SKILL_BODY_MAX) : plan.body
    const record = {
      spaceId: actor.spaceId,
      name: [plan.name, plan.name] as [string, string],
      desc: [plan.description, plan.description] as [string, string],
      body: storedBody,
      scope: 'space' as const,
      from: plan.source.slice(0, 200),
      on: true,
      agents,
      registrySlug: plan.slug,
      requiresManifest: true,
      updatedAt: Date.now(),
      by: actor.id,
    }
    skillRegistrar.setMeta(actor.spaceId, plan.slug, {
      category: plan.category,
      tags: plan.tags,
      fullBody: plan.body,
      digest: plan.digest,
      source: plan.source,
      version: plan.version,
      filePath: skillPath,
    })
    await domain.transaction((tx) => {
      scopedTxTable(tx.table('skill'), actor.spaceId).put(plan.slug, record)
    })
    await bump(domain, actor.spaceId, SKILL_KIND, plan.slug)
    if (hostState?.disposed === true) {
      throw new Error('workspace-people was disposed during extension installation; rolling back.')
    }
    skillRegistrar.sync(actor.spaceId, plan.slug)

    if (explicitAgents.length > 0) {
      for (const agentId of explicitAgents) {
        await syncSkillToResidentCharter(
          env,
          actor,
          agentId,
          plan.slug,
          true,
          (undo) => { rollbackSteps.push({ id: `${plan.slug}:charter:${agentId}`, run: undo }) },
        )
      }
    } else if (overrides.grantAgents !== false) {
      for (const resident of ctx.residents.list()) {
        if (resident.state !== 'active' || resident.charter.personaPage.spaceId !== actor.spaceId) continue
        if (resident.charter.capabilities !== undefined) {
          await syncSkillToResidentCharter(
            env,
            actor,
            resident.id,
            plan.slug,
            true,
            (undo) => { rollbackSteps.push({ id: `${plan.slug}:charter:${resident.id}`, run: undo }) },
          )
        }
      }
    }

    const entity: WorkspaceEntity = skillRegistrar.entityOf(actor.spaceId, plan.slug, record)
    patches.push(putPatch(SKILL_KIND, entity))
    receipts.push({
      id: plan.slug,
      slug: plan.slug,
      path: skillPath,
      digest: plan.digest,
      existedBefore: item.rowState === 'active',
      prior,
    })
  }

  await skillCatalog.refresh()
  return { receipts, patches }
}

/**
 * Inspect and canonically install any internet extension (Orsus bundle, MCP server, Skill, or Claude plugin)
 * into Orsus's official formats so Work Sessions and Residents can invoke every tool and skill immediately.
 * @param env - Host services and storage domain.
 * @param actor - authorizing human manager or agent.
 * @param catalog - live plugin catalog.
 * @param skillRegistrar - shared skill registrar and metadata cache.
 * @param skillCatalog - live built-in/filesystem skill catalog.
 * @param input - source text plus optional name, category, env, cwd, headers, auth, transport, and agent overrides.
 * @param options - optional fetch/home overrides for tests.
 * @param rollbackRegistry - optional per-host rollback registry map owned by the caller's Cordis context.
 * @returns canonical installation receipts and workspace entity patches.
 */
export async function installUniversalExtension(
  env: PeopleEnv,
  actor: WorkspaceActor,
  catalog: Catalog,
  skillRegistrar: SkillRegistrarHandle,
  skillCatalog: SkillCatalog,
  input: UniversalInstallInput,
  options: NormalizerOptions = {},
  rollbackRegistry?: Map<string, ExtensionRollbackFn>,
): Promise<{ readonly result: UniversalInstallResult; readonly patches: EntityPatch[] }> {
  return await installUniversalExtensionWithState(
    env, actor, catalog, skillRegistrar, skillCatalog, input, options, rollbackRegistry, undefined,
  )
}

async function installUniversalExtensionWithState(
  env: PeopleEnv,
  actor: WorkspaceActor,
  catalog: Catalog,
  skillRegistrar: SkillRegistrarHandle,
  skillCatalog: SkillCatalog,
  input: UniversalInstallInput,
  options: NormalizerOptions,
  rollbackRegistry: Map<string, ExtensionRollbackFn> | undefined,
  hostState: RollbackRegistryHostState | undefined,
): Promise<{ readonly result: UniversalInstallResult; readonly patches: EntityPatch[] }> {
  const assertOpen = (): void => {
    if (hostState?.disposed) {
      throw new Error('workspace-people was disposed during extension installation; rolling back.')
    }
  }
  assertOpen()
  const inspected = await inspectInternetExtension(input.source, options)
  const orsusHome = resolveOrsusHomeDir(options.orsusHome)
  // Phase 1: preflight every affected bundle, connector, and skill before the first mutation.
  const preflightMcp = inspected.mcpServers.length > 0
    ? preflightMcpServers(env, actor, catalog, inspected.mcpServers, input)
    : []
  const preflightSkillItems = inspected.skills.length > 0
    ? await preflightSkills(env, actor, skillRegistrar, inspected.skills, input, orsusHome)
    : []

  const pm = inspected.track === 'orsus-bundle' ? env.ctx.get('pluginManager') : undefined
  if (inspected.track === 'orsus-bundle' && pm === undefined) throw invalid('plugin.manager-absent')
  const priorBundles = new Map<string, boolean>()
  if (pm !== undefined && typeof pm.listBundles === 'function') {
    for (const bundle of await pm.listBundles()) {
      if (bundle.installed) priorBundles.set(bundle.name, bundle.enabled)
    }
  }

  // Phase 2: mutate incrementally with an operation-owned reverse undo journal.
  const rollbackSteps: RollbackStep[] = []
  const patches: EntityPatch[] = []
  const installedBundles: string[] = []
  const bundleChangesById = new Map<string, InstalledBundleChange>()
  let installedMcpServers: InstalledMcpServerReceipt[] = []
  let installedSkills: InstalledSkillReceipt[] = []
  const warnings = [...inspected.warnings]
  let restart: RestartReason | undefined

  try {
    if (inspected.track === 'orsus-bundle' && pm !== undefined) {
      const spec = inspected.bundleSpec ?? inspected.source
      const approval = input.approvedBuilds === undefined ? undefined : { approvedBuilds: input.approvedBuilds }
      const change = await translate(() => pm.installBundle(spec, approval))
      if (change.pendingBuilds !== undefined && change.pendingBuilds.length > 0) {
        throw invalid('plugin.builds-pending', { target: inspected.name, builds: change.pendingBuilds.join(',') })
      }
      restart = settled(change, inspected.name)
      const finalId = change.bundle ?? inspected.name
      const priorEnabled = priorBundles.get(finalId)
      if (!bundleChangesById.has(finalId)) {
        installedBundles.push(finalId)
        bundleChangesById.set(finalId, { id: finalId, existedBefore: priorEnabled !== undefined })
        rollbackSteps.push({
          id: finalId,
          run: async () => {
            if (priorEnabled === undefined) await translate(() => pm.removeBundle(finalId))
            else await translate(() => pm.setBundleEnabled(finalId, priorEnabled))
            await pluginOutcome(env, actor, catalog, finalId)
          },
        })
      }
      const out = await pluginOutcome(env, actor, catalog, finalId)
      patches.push(...out.patches)
    }

    if (preflightMcp.length > 0) {
      const mcp = await installNormalizedMcpServers(env, actor, catalog, preflightMcp, input, rollbackSteps)
      installedMcpServers = mcp.receipts
      patches.push(...mcp.patches)
      assertOpen()
    }

    if (preflightSkillItems.length > 0) {
      const sk = await installNormalizedSkills(
        env, actor, skillRegistrar, skillCatalog, preflightSkillItems, input, orsusHome, rollbackSteps, hostState,
      )
      installedSkills = sk.receipts
      patches.push(...sk.patches)
      assertOpen()
    }

    if (installedBundles.length === 0 && installedMcpServers.length === 0 && installedSkills.length === 0) {
      throw invalid('extension.empty-import', { detail: `Nothing installable was found in ${inspected.name}.` })
    }
    assertOpen()
  } catch (error: unknown) {
    const failures = await runRollbackSteps(rollbackSteps)
    if (failures.length > 0) {
      const unresolved = failures.map(item => `${item.id} (${item.error})`).join('; ')
      throw new Error(
        `${error instanceof Error ? error.message : String(error)}; rollback unresolved for: ${unresolved}`,
        { cause: error },
      )
    }
    throw error
  }

  const rollbackToken = rollbackSteps.length > 0 && rollbackRegistry !== undefined && !hostState?.disposed
    ? registerExtensionRollback(rollbackRegistry, () => runRollbackSteps(rollbackSteps))
    : undefined

  return {
    result: {
      track: inspected.track,
      installedBundles,
      bundleChanges: [...bundleChangesById.values()],
      installedMcpServers,
      installedSkills,
      warnings,
      ...(rollbackToken === undefined ? {} : { rollbackToken }),
      ...(restart === undefined ? {} : { restart }),
    },
    patches,
  }
}

/**
 * Register the declarative `inspectExtensionSource`, `installExtensionFromSource`, and `importMcpServersJson`
 * workspace-domain actions.
 * @param env - Host services and storage domain.
 * @param catalog - live plugin catalog.
 * @param skillRegistrar - shared skill registrar.
 * @param skillCatalog - live skill catalog.
 * @param options - optional fetch/home overrides for tests.
 * @param lifecycle - optional shared host teardown barrier drained before storage closes.
 * @returns one disposer that removes all three action registrations.
 */
export function registerExtensionNormalizer(
  env: PeopleEnv,
  catalog: Catalog,
  skillRegistrar: SkillRegistrarHandle,
  skillCatalog: SkillCatalog,
  options: NormalizerOptions = {},
  lifecycle?: ExtensionHostLifecycle,
): () => Promise<void> {
  const { ctx } = env
  const workspace = ctx.workspaceDomain
  const sk = workspace.schemaKit
  const rollbackRegistry = new Map<string, ExtensionRollbackFn>()
  const hostState: RollbackRegistryHostState = {
    entries: rollbackRegistry,
    activeInstalls: lifecycle?.activeInstalls ?? new Set(),
    disposed: lifecycle?.disposed ?? false,
  }
  const isDisposed = (): boolean => hostState.disposed || (lifecycle?.disposed ?? false)
  const markDisposed = (): void => {
    hostState.disposed = true
    if (lifecycle !== undefined) lifecycle.disposed = true
  }
  const rollbackPort: ExtensionRollbackPort = {
    async consume(token: string): Promise<readonly RollbackFailure[] | undefined> {
      if (isDisposed()) return undefined
      const fn = rollbackRegistry.get(token)
      if (fn === undefined) return undefined
      rollbackRegistry.delete(token)
      // Track accepted rollbacks in activeInstalls so teardown drains them before closing storage.
      const runPromise = fn()
      const tracked = runPromise.then(() => undefined, () => undefined)
      hostState.activeInstalls.add(tracked)
      try {
        return await runPromise
      } finally {
        hostState.activeInstalls.delete(tracked)
      }
    },
    discard(token: string | undefined): void {
      if (!isDisposed() && token !== undefined) rollbackRegistry.delete(token)
    },
    async deactivateSkillFailClosed(spaceId: string, skillId: string): Promise<void> {
      if (isDisposed()) {
        throw new Error('workspace-people is disposed; cannot deactivate skill fail-closed.')
      }
      let txError: unknown
      try {
        const current = scopedTable(env.domain.table('skill'), spaceId).get(skillId)
        if (current !== undefined) {
          await env.domain.transaction((tx) => {
            scopedTxTable(tx.table('skill'), spaceId).put(skillId, { ...current, on: false })
          })
          await bump(env.domain, spaceId, SKILL_KIND, skillId)
        }
      } catch (error: unknown) {
        txError = error
        try {
          await writeDisabledSkillOverride(skillId, true, options.orsusHome)
        } catch (quarantineErr: unknown) {
          txError = new Error(
            `${formatUnknownError(error)}; quarantine failed: ${formatUnknownError(quarantineErr)}`,
            { cause: error },
          )
        }
      }
      // Always clear hints and unregister/refresh fail-closed even when DB write or bump throws.
      skillRegistrar.clearMeta(spaceId, skillId)
      skillRegistrar.unregister(spaceId, skillId)
      try {
        await skillCatalog.refresh()
      } catch (refreshError: unknown) {
        txError ??= refreshError
      }
      if (txError !== undefined) {
        throw txError instanceof Error ? txError : new Error(formatUnknownError(txError))
      }
    },
    captureSkillMetaRestore(spaceId: string, skillId: string): () => void {
      const prior = skillRegistrar.getRawMeta?.(spaceId, skillId)
      const snapshot = prior === undefined
        ? undefined
        : { ...prior, ...(prior.tags === undefined ? {} : { tags: [...prior.tags] }) }
      return () => {
        if (isDisposed()) return
        skillRegistrar.restoreMeta?.(spaceId, skillId, snapshot)
        skillRegistrar.sync(spaceId, skillId)
      }
    },
  }
  const disposeRollbackService = ctx.provide('extensionInstallRollbacks', rollbackPort)
  const envField = stringRecordField('Extra environment variables for stdio MCP servers.', 'Environment variable', 4000)
  const headersField = stringRecordField('Extra HTTP headers for Streamable HTTP MCP servers.', 'Header', 2000)

  const inspectInput = sk.object({
    source: sk.string({ min: 1, max: 200_000 }),
  })
  const installInput = sk.object({
    source: sk.string({ min: 1, max: 200_000 }),
    name: sk.optional(sk.string({ max: 120 })),
    category: sk.optional(sk.enum(EXTENSION_DOMAIN_CATEGORIES)),
    env: sk.optional(envField),
    cwd: sk.optional(sk.string({ max: 1000 })),
    headers: sk.optional(headersField),
    auth: sk.optional(sk.enum(['oauth', 'apikey', 'local'] as const)),
    transport: sk.optional(sk.enum(['stdio', 'streamable-http'] as const)),
    agents: sk.optional(sk.array(sk.entityRef(PERSON_KIND))),
    grantAgents: sk.optional(sk.boolean()),
    approvedBuilds: sk.optional(sk.array(sk.string({ min: 1 }))),
  })
  const importMcpInput = sk.object({
    json: sk.string({ min: 1, max: 200_000 }),
    category: sk.optional(sk.enum(EXTENSION_DOMAIN_CATEGORIES)),
    grantAgents: sk.optional(sk.boolean()),
  })

  const disposers = [
    workspace.registerAction('inspectExtensionSource', {
      managerDecides: true,
      authority: 'routine',
      actionClass: 'workforce',
      area: 'people',
      kind: PLUGIN_KIND,
      summary: 'Inspect a GitHub URL, npm/uvx package, SKILL.md URL, Claude plugin, or MCP JSON before installation.',
      input: inspectInput,
      withoutSecrets,
      plan(input, actor) {
        requireManager(ctx, actor)
        return {
          silent: true,
          reads: true,
          target: { kind: PLUGIN_KIND, id: EntityId('extension-inspect'), label: sourceLabel(input.source) },
          text: { key: 'people.extension-inspected', params: { source: sourceLabel(input.source) } },
          async apply() {
            const inspected = await inspectInternetExtension(input.source, options)
            return { value: JSON.parse(JSON.stringify(inspected)) as JsonValue, patches: [] }
          },
        }
      },
    }),
    workspace.registerAction('installExtensionFromSource', {
      managerDecides: true,
      authority: 'sensitive',
      actionClass: 'workforce',
      area: 'people',
      kind: PLUGIN_KIND,
      summary: 'Normalize and install any internet extension (Orsus bundle, MCP server, Skill, or Claude plugin).',
      input: installInput,
      withoutSecrets,
      plan(input, actor) {
        requireManager(ctx, actor)
        if (carriesHiddenValue(input)) throw invalid('extension.hidden-value')
        const label = input.name?.trim() || sourceLabel(input.source)
        return {
          target: { kind: PLUGIN_KIND, id: EntityId(label), label },
          text: { key: 'people.plugin-installed', params: { name: label } },
          ask: { key: 'people.plugin-install-ask', params: { name: label } },
          async apply() {
            const { result, patches } = await trackActiveInstall(hostState, () => installUniversalExtensionWithState(
              env, actor, catalog, skillRegistrar, skillCatalog, input, options, rollbackRegistry, hostState,
            ))
            return { value: JSON.parse(JSON.stringify(result)) as JsonValue, patches }
          },
        }
      },
    }),
    workspace.registerAction('importMcpServersJson', {
      managerDecides: true,
      authority: 'sensitive',
      actionClass: 'workforce',
      area: 'people',
      kind: PLUGIN_KIND,
      summary: 'Import one or more MCP servers from standard { "mcpServers": { ... } } JSON configuration.',
      input: importMcpInput,
      withoutSecrets,
      plan(input, actor) {
        requireManager(ctx, actor)
        if (carriesHiddenValue(input)) throw invalid('extension.hidden-value')
        const parsed = parseMcpServersPayload(input.json, input.category)
        if (parsed.length === 0) {
          throw invalid('extension.empty-import', { detail: 'No valid MCP servers were found in the JSON payload.' })
        }
        const label = parsed.length === 1 ? (parsed[0]?.serverName ?? 'mcp') : `${String(parsed.length)} MCP servers`
        return {
          target: { kind: PLUGIN_KIND, id: EntityId(`${CONNECTOR_PREFIX}${parsed[0]?.serverName ?? 'import'}`), label },
          text: { key: 'people.plugin-installed', params: { name: label } },
          ask: { key: 'people.plugin-install-ask', params: { name: label } },
          async apply() {
            return await trackActiveInstall(hostState, async () => {
              const preflightMcp = preflightMcpServers(env, actor, catalog, parsed, { category: input.category })
              const rollbackSteps: RollbackStep[] = []
              let mcp: { readonly receipts: InstalledMcpServerReceipt[]; readonly patches: EntityPatch[] }
              try {
                mcp = await installNormalizedMcpServers(
                  env, actor, catalog, preflightMcp, { grantAgents: input.grantAgents }, rollbackSteps,
                )
                if (isDisposed()) {
                  throw new Error('workspace-people was disposed during MCP import; rolling back.')
                }
              } catch (error: unknown) {
                const failures = await runRollbackSteps(rollbackSteps)
                if (failures.length > 0) {
                  const unresolved = failures.map(item => `${item.id} (${item.error})`).join('; ')
                  throw new Error(`${formatUnknownError(error)}; rollback unresolved for: ${unresolved}`, { cause: error })
                }
                throw error
              }
              const rollbackToken = rollbackSteps.length > 0
                ? registerExtensionRollback(rollbackRegistry, () => runRollbackSteps(rollbackSteps))
                : undefined
              const result: UniversalInstallResult = {
                track: 'mcp-server',
                installedBundles: [],
                installedMcpServers: mcp.receipts,
                installedSkills: [],
                warnings: [],
                ...(rollbackToken === undefined ? {} : { rollbackToken }),
              }
              return { value: JSON.parse(JSON.stringify(result)) as JsonValue, patches: mcp.patches }
            })
          },
        }
      },
    }),
  ]
  return async () => {
    markDisposed()
    disposeRollbackService()
    for (const dispose of disposers) dispose()
    rollbackRegistry.clear()
    // Drain admitted installs before returning so Cordis keeps SQLite open while in-flight rollbacks unwind.
    while (hostState.activeInstalls.size > 0) {
      await Promise.allSettled([...hostState.activeInstalls])
    }
    rollbackRegistry.clear()
  }
}
