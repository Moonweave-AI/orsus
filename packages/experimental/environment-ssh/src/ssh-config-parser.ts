/**
 * Standards-compliant OpenSSH `~/.ssh/config` parser and local importer.
 * Parses concrete `Host` blocks, inherits `Host *` defaults without emitting
 * wildcard entries, strips comments, and expands `~/` in `IdentityFile`.
 * @module @moonweaveai/orsus-experimental-environment-ssh/ssh-config-parser
 */

import { readdir, readFile, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join } from 'node:path'
import { SSH_ALIAS_PATTERN } from './alias.ts'
import type { ParsedSshCommand, ParsedSshConfigEntry, SshConfigWarning, SshHostKeyPolicy } from './types.ts'

const BLOCKED_EXEC_DIRECTIVES = new Set([
  'localcommand',
  'proxycommand',
  'knownhostscommand',
  'permitlocalcommand',
])
const PROXY_JUMP_SAFE = /^[a-zA-Z0-9_][a-zA-Z0-9_.:@,-]*$/u
const HOST_VALUE_SAFE = /^[a-zA-Z0-9][a-zA-Z0-9_.:[\]-]*$/u
const USER_VALUE_SAFE = /^[a-zA-Z0-9_][a-zA-Z0-9_.@-]*$/u

function isSafeIdentityFile(value: string): boolean {
  return value.length > 0 && !value.startsWith('-') && !/[\r\n\0]/u.test(value)
}

interface MutableDirectives {
  hostName?: string | undefined
  user?: string | undefined
  port?: number | undefined
  identityFile?: string | undefined
  proxyJump?: string | undefined
  proxyCommand?: string | undefined
  forwardAgent?: boolean | undefined
  serverAliveInterval?: number | undefined
  strictHostKeyChecking?: SshHostKeyPolicy | undefined
}

interface HostBlock {
  readonly patterns: readonly string[]
  readonly directives: MutableDirectives
}

/**
 * Strip inline `#` comments outside double quotes, preserving quoted `#` characters.
 * @param line - raw config line.
 * @returns line text before any unquoted comment.
 */
function stripComment(line: string): string {
  let inQuotes = false
  for (let index = 0; index < line.length; index++) {
    const ch = line[index]
    if (ch === '"') {
      inQuotes = !inQuotes
    } else if (ch === '#' && !inQuotes) {
      return line.slice(0, index)
    }
  }
  return line
}

/**
 * Parse one OpenSSH config line into keyword and remaining raw value, supporting both
 * whitespace and `=` delimiters.
 */
function splitDirective(rawLine: string): { readonly keyword: string; readonly value: string } | undefined {
  const trimmed = stripComment(rawLine).trim()
  if (trimmed.length === 0) return undefined
  const match = /^([A-Za-z][A-Za-z0-9]*)(?:\s*=\s*|\s+)(.*)$/u.exec(trimmed)
  if (match === null) return undefined
  const keyword = match[1]?.toLowerCase() ?? ''
  const value = (match[2] ?? '').trim()
  if (keyword.length === 0 || value.length === 0) return undefined
  return { keyword, value }
}

/** Split whitespace-delimited tokens while respecting double-quoted segments. */
function tokenizeValue(rawValue: string): string[] {
  const tokens: string[] = []
  let current = ''
  let inQuotes = false
  for (let index = 0; index < rawValue.length; index++) {
    const ch = rawValue[index]
    if (ch === '"') {
      inQuotes = !inQuotes
    } else if (!inQuotes && /\s/u.test(ch ?? '')) {
      if (current.length > 0) {
        tokens.push(current)
        current = ''
      }
    } else {
      current += ch ?? ''
    }
  }
  if (current.length > 0) tokens.push(current)
  return tokens
}

function unquoteSingleValue(rawValue: string): string {
  const trimmed = rawValue.trim()
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed.slice(1, -1)
  }
  return trimmed
}

function expandTilde(path: string, homeDir: string): string {
  if (path === '~') return homeDir
  if (path.startsWith('~/') || path.startsWith('~\\')) return join(homeDir, path.slice(2))
  return path
}

function isWildcardOrNegated(pattern: string): boolean {
  return pattern.includes('*') || pattern.includes('?') || pattern.startsWith('!')
}

/** Match an OpenSSH `Host` glob pattern (`*` and `?`) against a concrete alias. */
function matchesSshPattern(pattern: string, alias: string): boolean {
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/gu, '\\$&')
  const regex = new RegExp(`^${escaped.replaceAll('*', '.*').replaceAll('?', '.')}$`, 'u')
  return regex.test(alias)
}

/** Whether a `Host` block pattern list applies to a concrete alias (respecting `!negation`). */
function blockAppliesToAlias(patterns: readonly string[], alias: string): boolean {
  let matched = false
  for (const pattern of patterns) {
    if (pattern.startsWith('!')) {
      if (matchesSshPattern(pattern.slice(1), alias)) return false
    } else if (matchesSshPattern(pattern, alias)) {
      matched = true
    }
  }
  return matched
}

function parseBooleanYesNo(value: string): boolean | undefined {
  const lower = value.toLowerCase()
  if (lower === 'yes' || lower === 'true') return true
  if (lower === 'no' || lower === 'false') return false
  return undefined
}

function parseStrictHostKey(value: string): SshHostKeyPolicy | undefined {
  const lower = value.toLowerCase()
  if (lower === 'yes') return 'yes'
  if (lower === 'accept-new') return 'accept-new'
  return undefined
}

/** Result returned by {@link parseSshConfigWithWarnings}. */
export interface ParsedSshConfigResult {
  /** Parsed concrete SSH host entries in declaration order. */
  readonly entries: ParsedSshConfigEntry[]
  /** Structured warnings for ignored execution directives or rejected invalid fields. */
  readonly warnings: readonly SshConfigWarning[]
}

/**
 * Parse OpenSSH client configuration text into concrete host entries and structured warnings.
 * Supports `Host`, `HostName`, `User`, `Port`, `IdentityFile`, `ProxyJump`,
 * `ForwardAgent`, `ServerAliveInterval`, and `StrictHostKeyChecking`.
 * Ignores comments, `Match` blocks, wildcard-only `Host *` entries, and execution
 * directives (`LocalCommand`, `ProxyCommand`, `KnownHostsCommand`, `PermitLocalCommand`,
 * `Match exec`), emitting structured warnings for omitted execution or invalid directives.
 * @param text - raw contents of an OpenSSH config file.
 * @param homeDir - home directory used to expand `~/` in `IdentityFile`; defaults to `os.homedir()`.
 * @returns parsed concrete SSH host entries and any warnings encountered.
 */
export function parseSshConfigWithWarnings(text: string, homeDir: string = homedir()): ParsedSshConfigResult {
  const blocks: HostBlock[] = []
  const warnings: SshConfigWarning[] = []
  let activeBlock: HostBlock | undefined
  let inIgnoredMatch = false

  const lines = text.split(/\r?\n/u)
  for (let lineIndex = 0; lineIndex < lines.length; lineIndex++) {
    const lineNumber = lineIndex + 1
    const line = lines[lineIndex] ?? ''
    const parsed = splitDirective(line)
    if (parsed === undefined) continue
    const { keyword, value } = parsed

    if (keyword === 'host') {
      inIgnoredMatch = false
      const patterns = tokenizeValue(value)
      if (patterns.length === 0) {
        activeBlock = undefined
        continue
      }
      activeBlock = { patterns, directives: {} }
      blocks.push(activeBlock)
      continue
    }

    if (keyword === 'match') {
      inIgnoredMatch = true
      activeBlock = undefined
      if (/\bexec\b/iu.test(value)) {
        warnings.push({ line: lineNumber, directive: 'match', reason: 'Match exec blocks are never executed or imported.' })
      }
      continue
    }

    if (BLOCKED_EXEC_DIRECTIVES.has(keyword)) {
      if (keyword === 'proxycommand' && !inIgnoredMatch && activeBlock !== undefined) {
        const scalar = unquoteSingleValue(value)
        if (scalar.length > 0 && scalar.toLowerCase() !== 'none' && !/[\r\n\0]/u.test(scalar)) {
          activeBlock.directives.proxyCommand ??= scalar
        }
      }
      warnings.push({
        line: lineNumber,
        directive: keyword,
        reason: `Directive "${keyword}" is ignored during import because arbitrary command execution is disabled.`,
      })
      continue
    }

    if (inIgnoredMatch || activeBlock === undefined) continue

    const directives = activeBlock.directives
    const scalar = unquoteSingleValue(value)

    switch (keyword) {
      case 'hostname':
        if (HOST_VALUE_SAFE.test(scalar)) {
          directives.hostName ??= scalar
        } else {
          warnings.push({ line: lineNumber, directive: keyword, reason: 'Invalid HostName value ignored.' })
        }
        break
      case 'user':
        if (USER_VALUE_SAFE.test(scalar)) {
          directives.user ??= scalar
        } else {
          warnings.push({ line: lineNumber, directive: keyword, reason: 'Invalid User value ignored.' })
        }
        break
      case 'port': {
        const port = Number(scalar)
        if (Number.isInteger(port) && port >= 1 && port <= 65535) {
          directives.port ??= port
        }
        break
      }
      case 'identityfile': {
        const expanded = expandTilde(scalar, homeDir)
        if (isSafeIdentityFile(expanded)) {
          directives.identityFile ??= expanded
        } else {
          warnings.push({ line: lineNumber, directive: keyword, reason: 'Invalid IdentityFile value ignored.' })
        }
        break
      }
      case 'proxyjump':
        if (scalar.length > 0 && scalar.toLowerCase() !== 'none') {
          if (PROXY_JUMP_SAFE.test(scalar)) {
            directives.proxyJump ??= scalar
          } else {
            warnings.push({ line: lineNumber, directive: keyword, reason: 'Invalid ProxyJump value ignored.' })
          }
        }
        break
      case 'forwardagent': {
        const flag = parseBooleanYesNo(scalar)
        if (flag !== undefined) directives.forwardAgent ??= flag
        break
      }
      case 'serveraliveinterval': {
        const seconds = Number(scalar)
        if (Number.isInteger(seconds) && seconds >= 1 && seconds <= 3600) {
          directives.serverAliveInterval ??= seconds
        }
        break
      }
      case 'stricthostkeychecking': {
        const policy = parseStrictHostKey(scalar)
        if (policy !== undefined) directives.strictHostKeyChecking ??= policy
        break
      }
      default:
        break
    }
  }

  // Collect concrete host aliases in declaration order, excluding wildcard-only and invalid aliases.
  const concreteAliases: string[] = []
  const seen = new Set<string>()
  for (const block of blocks) {
    for (const pattern of block.patterns) {
      if (isWildcardOrNegated(pattern)) continue
      if (!SSH_ALIAS_PATTERN.test(pattern)) continue
      if (seen.has(pattern)) continue
      seen.add(pattern)
      concreteAliases.push(pattern)
    }
  }

  // Apply OpenSSH first-match-wins semantics across all matching blocks (including wildcard defaults).
  const entries = concreteAliases.map((alias) => {
    const merged: MutableDirectives = {}
    for (const block of blocks) {
      if (!blockAppliesToAlias(block.patterns, alias)) continue
      const d = block.directives
      merged.hostName ??= d.hostName
      merged.user ??= d.user
      merged.port ??= d.port
      merged.identityFile ??= d.identityFile
      merged.proxyJump ??= d.proxyJump
      merged.proxyCommand ??= d.proxyCommand
      merged.forwardAgent ??= d.forwardAgent
      merged.serverAliveInterval ??= d.serverAliveInterval
      merged.strictHostKeyChecking ??= d.strictHostKeyChecking
    }
    return {
      alias,
      host: merged.hostName ?? alias,
      port: merged.port ?? 22,
      username: merged.user ?? '',
      ...(merged.identityFile === undefined ? {} : { identityFile: merged.identityFile }),
      ...(merged.proxyJump === undefined ? {} : { proxyJump: merged.proxyJump }),
      ...(merged.proxyCommand === undefined ? {} : { proxyCommand: merged.proxyCommand }),
      ...(merged.forwardAgent === undefined ? {} : { forwardAgent: merged.forwardAgent }),
      ...(merged.serverAliveInterval === undefined ? {} : { keepaliveSeconds: merged.serverAliveInterval }),
      ...(merged.strictHostKeyChecking === undefined ? {} : { strictHostKeyChecking: merged.strictHostKeyChecking }),
    }
  })
  return { entries, warnings }
}

/**
 * Parse OpenSSH client configuration text into concrete host entries.
 * Supports `Host`, `HostName`, `User`, `Port`, `IdentityFile`, `ProxyJump`,
 * `ForwardAgent`, `ServerAliveInterval`, and `StrictHostKeyChecking`.
 * Ignores comments, `Match` blocks, execution directives, and wildcard-only `Host *` entries
 * while applying OpenSSH first-match-wins inheritance from matching wildcard blocks.
 * @param text - raw contents of an OpenSSH config file.
 * @param homeDir - home directory used to expand `~/` in `IdentityFile`; defaults to `os.homedir()`.
 * @returns parsed concrete SSH host entries in declaration order.
 */
export function parseSshConfig(text: string, homeDir: string = homedir()): ParsedSshConfigEntry[] {
  return parseSshConfigWithWarnings(text, homeDir).entries
}

/** Options accepted by {@link importLocalSshConfig}. */
export interface LocalSshConfigOptions {
  /** Override path to the OpenSSH config file; defaults to `<homeDir>/.ssh/config`. */
  readonly configPath?: string | undefined
  /** Home directory used for default config path and `~/` expansion; defaults to `os.homedir()`. */
  readonly homeDir?: string | undefined
}

/** Result returned by {@link importLocalSshConfig}. */
export interface LocalSshConfigReadResult {
  /** Resolved path of the config file read. */
  readonly sourcePath: string
  /** Concrete host entries parsed from the file (empty when file does not exist). */
  readonly entries: readonly ParsedSshConfigEntry[]
  /** Structured warnings for ignored execution directives or rejected invalid fields. */
  readonly warnings?: readonly SshConfigWarning[] | undefined
}

const MAX_INCLUDE_DEPTH = 16

function errorCodeOf(error: unknown): unknown {
  return typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined
}

/** Existing paths an `Include` pattern names, in the order OpenSSH reads them. */
async function includedPaths(
  pattern: string,
  observedDirectories?: Set<string>,
): Promise<string[]> {
  if (!/[*?]/u.test(pattern)) return [pattern]
  const name = basename(pattern)
  const paths: string[] = []
  for (const directory of await includedPaths(dirname(pattern), observedDirectories)) {
    observedDirectories?.add(directory)
    let entries: string[]
    try {
      entries = await readdir(directory)
    } catch (_missingDirectory: unknown) {
      // A pattern that names no directory includes nothing, as in OpenSSH.
      continue
    }
    for (const entry of entries.sort()) {
      if (matchesSshPattern(name, entry) && (name.startsWith('.') || !entry.startsWith('.'))) paths.push(join(directory, entry))
    }
  }
  return paths
}

/**
 * Put the text of every `Include` in its place. An included file continues the enclosing `Host` or `Match`
 * block, and that block resumes after it.
 */
async function expandIncludes(
  text: string,
  homeDir: string,
  outer: string,
  depth: number,
  warnings: SshConfigWarning[],
  observedFiles?: Set<string>,
  observedDirectories?: Set<string>,
): Promise<string[]> {
  const lines: string[] = []
  let block = outer
  const source = text.split(/\r?\n/u)
  for (let index = 0; index < source.length; index++) {
    const line = source[index] ?? ''
    const directive = splitDirective(line)
    if (directive?.keyword !== 'include') {
      if (directive?.keyword === 'host' || directive?.keyword === 'match') block = line
      lines.push(line)
      continue
    }
    for (const token of tokenizeValue(directive.value)) {
      const expanded = expandTilde(token, homeDir)
      // Relative paths of a user config are under `~/.ssh`.
      const pattern = isAbsolute(expanded) ? expanded : join(homeDir, '.ssh', expanded)
      for (const path of depth < MAX_INCLUDE_DEPTH ? await includedPaths(pattern, observedDirectories) : []) {
        observedFiles?.add(path)
        let content: string
        try {
          content = await readFile(path, 'utf8')
        } catch (error: unknown) {
          if (errorCodeOf(error) !== 'ENOENT') {
            warnings.push({ line: index + 1, directive: 'include', reason: `The included file could not be read (${String(errorCodeOf(error))}).` })
          }
          continue
        }
        lines.push(...await expandIncludes(content, homeDir, block, depth + 1, warnings, observedFiles, observedDirectories), block)
      }
    }
  }
  return lines
}

interface WatchedPathStamp {
  readonly path: string
  readonly mtimeMs: number | null
  readonly size: number | null
}

async function stampPath(path: string): Promise<WatchedPathStamp> {
  try {
    const info = await stat(path)
    return { path, mtimeMs: info.mtimeMs, size: info.size }
  } catch (_missingOrUnreadable: unknown) {
    // Missing or unreadable config/include path stamps as null so later creation invalidates the cache.
    return { path, mtimeMs: null, size: null }
  }
}

async function readLocalSshConfigWithStamps(
  options: LocalSshConfigOptions = {},
): Promise<{ readonly result: LocalSshConfigReadResult; readonly stamps: readonly WatchedPathStamp[] }> {
  const homeDir = options.homeDir ?? homedir()
  const sourcePath = options.configPath ?? join(homeDir, '.ssh', 'config')
  const observedFiles = new Set<string>([sourcePath])
  const observedDirectories = new Set<string>()
  let result: LocalSshConfigReadResult
  try {
    const content = await readFile(sourcePath, 'utf8')
    const includeWarnings: SshConfigWarning[] = []
    // Directives outside any block belong to no listed host, which `Match none` keeps so after an include.
    const lines = await expandIncludes(content, homeDir, 'Match none', 0, includeWarnings, observedFiles, observedDirectories)
    const parsed = parseSshConfigWithWarnings(lines.join('\n'), homeDir)
    const warnings = [...includeWarnings, ...parsed.warnings]
    result = {
      sourcePath,
      entries: parsed.entries,
      ...(warnings.length === 0 ? {} : { warnings }),
    }
  } catch (error) {
    if (errorCodeOf(error) !== 'ENOENT') throw error
    result = { sourcePath, entries: [] }
  }
  const allPaths = [...observedFiles, ...observedDirectories]
  const stamps = await Promise.all(allPaths.map(stampPath))
  return { result, stamps }
}

/**
 * Instance-owned `~/.ssh/config` reader that caches parsed entries by the modification time
 * and byte size of the main config file, every included file, and every wildcard include directory.
 */
export class SshConfigCache {
  private cached:
    | {
      readonly sourcePath: string
      readonly homeDir: string
      readonly result: LocalSshConfigReadResult
      readonly stamps: readonly WatchedPathStamp[]
    }
    | undefined

  private inFlight: Promise<LocalSshConfigReadResult> | undefined

  /**
   * Return the last parsed config snapshot in memory without touching the filesystem.
   * @returns cached result, or `undefined` before the first read finishes.
   */
  peek(): LocalSshConfigReadResult | undefined {
    return this.cached?.result
  }

  /**
   * Clear the cached config snapshot.
   */
  clear(): void {
    this.cached = undefined
  }

  /**
   * Read the parsed config, reusing the cached result whenever file and include mtimes match.
   * @param options - optional config path and home directory overrides.
   * @returns parsed config entries and warnings.
   */
  async read(options: LocalSshConfigOptions = {}): Promise<LocalSshConfigReadResult> {
    const homeDir = options.homeDir ?? homedir()
    const sourcePath = options.configPath ?? join(homeDir, '.ssh', 'config')
    const current = this.cached
    if (current !== undefined && current.sourcePath === sourcePath && current.homeDir === homeDir) {
      const checks = await Promise.all(current.stamps.map(stamp => stampPath(stamp.path)))
      const unchanged = checks.length === current.stamps.length && checks.every((now, index) => {
        const before = current.stamps[index]
        return before !== undefined && now.mtimeMs === before.mtimeMs && now.size === before.size
      })
      if (unchanged) return current.result
    }
    if (this.inFlight !== undefined && current?.sourcePath === sourcePath && current.homeDir === homeDir) {
      return this.inFlight
    }
    const loadTask = readLocalSshConfigWithStamps({ configPath: sourcePath, homeDir }).then(({ result, stamps }) => {
      this.cached = { sourcePath, homeDir, result, stamps }
      return result
    }).finally(() => {
      if (this.inFlight === loadTask) this.inFlight = undefined
    })
    this.inFlight = loadTask
    return loadTask
  }
}

/**
 * Read and parse the local user's `~/.ssh/config` file and the files it includes.
 * Returns an empty list cleanly when `~/.ssh/config` does not exist.
 * @param options - optional config file path and home directory overrides.
 * @returns the resolved source path, parsed concrete host entries, and any warnings.
 */
export async function importLocalSshConfig(options: LocalSshConfigOptions = {}): Promise<LocalSshConfigReadResult> {
  const { result } = await readLocalSshConfigWithStamps(options)
  return result
}

const VALID_HOST_CHARS = /^[a-zA-Z0-9][a-zA-Z0-9_.:[\]-]*$/u
const SSH_FLAGS_WITH_ARG = new Set(['B', 'b', 'c', 'D', 'E', 'e', 'F', 'I', 'i', 'J', 'L', 'l', 'm', 'O', 'o', 'P', 'p', 'Q', 'R', 'S', 'W', 'w'])

/** Tokenize a pasted shell command respecting single/double quotes and backslash escapes. */
function tokenizeShellCommand(raw: string): string[] | undefined {
  const tokens: string[] = []
  let current = ''
  let quote: '"' | "'" | undefined
  let hasToken = false

  for (let index = 0; index < raw.length; index++) {
    const ch = raw[index] ?? ''
    if (quote === "'") {
      if (ch === "'") {
        quote = undefined
      } else {
        current += ch
      }
      continue
    }
    if (quote === '"') {
      if (ch === '"') {
        quote = undefined
      } else if (ch === '\\' && index + 1 < raw.length) {
        const next = raw[index + 1] ?? ''
        if (next === '"' || next === '\\' || next === '$' || next === '`') {
          current += next
          index++
        } else {
          current += ch
        }
      } else {
        current += ch
      }
      continue
    }
    if (ch === "'" || ch === '"') {
      quote = ch
      hasToken = true
      continue
    }
    if (ch === '\\' && index + 1 < raw.length) {
      current += raw[index + 1] ?? ''
      hasToken = true
      index++
      continue
    }
    if (/\s/u.test(ch)) {
      if (hasToken) {
        tokens.push(current)
        current = ''
        hasToken = false
      }
      continue
    }
    current += ch
    hasToken = true
  }
  if (quote !== undefined) return undefined
  if (hasToken) tokens.push(current)
  return tokens
}

function sanitizeSshAlias(rawHost: string): string {
  const cleaned = rawHost
    .replace(/[^a-zA-Z0-9_.-]+/gu, '-')
    .replace(/^[^a-zA-Z0-9]+/u, '')
    .replace(/-{2,}/gu, '-')
    .replace(/-+$/u, '')
  if (cleaned.length > 0 && SSH_ALIAS_PATTERN.test(cleaned)) {
    return cleaned
  }
  return 'ssh-host'
}

function parsePortNumber(rawPort: string): number | undefined {
  if (!/^\d+$/u.test(rawPort)) return undefined
  const port = Number(rawPort)
  if (!Number.isInteger(port) || port < 1 || port > 65535) return undefined
  return port
}

interface ParsedDestination {
  readonly host: string
  readonly username?: string | undefined
  readonly port?: number | undefined
  readonly remoteWorkdir?: string | undefined
}

function parseSshUri(uri: string): ParsedDestination | undefined {
  let parsed: URL
  try {
    parsed = new URL(uri)
  } catch (_parseError: unknown) {
    // Malformed URIs are rejected as non-SSH inputs.
    return undefined
  }
  if (parsed.protocol !== 'ssh:') return undefined
  const rawHost = parsed.hostname
  if (rawHost.length === 0) return undefined
  const host = rawHost.startsWith('[') && rawHost.endsWith(']') ? rawHost.slice(1, -1) : rawHost
  if (host.length === 0 || !VALID_HOST_CHARS.test(host)) return undefined
  let port: number | undefined
  if (parsed.port.length > 0) {
    port = parsePortNumber(parsed.port)
    if (port === undefined) return undefined
  }
  let username: string | undefined
  if (parsed.username.length > 0) {
    try {
      username = decodeURIComponent(parsed.username)
    } catch (_decodeUserError: unknown) {
      // Keep raw percent sequences when the pasted username is not valid UTF-8 percent-encoding.
      username = parsed.username
    }
  }
  // Preserve explicit path segments (`ssh://user@host/srv/app`), ignoring empty implicit root.
  const afterScheme = uri.slice('ssh://'.length)
  const slashIndex = afterScheme.indexOf('/')
  let remoteWorkdir: string | undefined
  if (slashIndex !== -1) {
    let decodedPath: string
    try {
      decodedPath = decodeURIComponent(parsed.pathname)
    } catch (_decodePathError: unknown) {
      // Keep raw percent sequences when the pasted path is not valid UTF-8 percent-encoding.
      decodedPath = parsed.pathname
    }
    if (decodedPath.startsWith('/') && !/[\r\n\0]/u.test(decodedPath)) {
      remoteWorkdir = decodedPath
    }
  }
  return {
    host,
    ...(username === undefined ? {} : { username }),
    ...(port === undefined ? {} : { port }),
    ...(remoteWorkdir === undefined ? {} : { remoteWorkdir }),
  }
}

function parseDestinationToken(token: string): ParsedDestination | undefined {
  if (token.length === 0 || token.startsWith('-')) return undefined
  if (/^ssh:\/\//iu.test(token)) return parseSshUri(token)

  let username: string | undefined
  let remainder = token
  const atIndex = remainder.lastIndexOf('@')
  if (atIndex !== -1) {
    username = remainder.slice(0, atIndex)
    remainder = remainder.slice(atIndex + 1)
    if (username.length === 0 || /[\s\0]/u.test(username)) return undefined
  }

  let host = remainder
  let port: number | undefined
  let remoteWorkdir: string | undefined

  const colonSlashIndex = remainder.indexOf(':/')
  if (colonSlashIndex !== -1) {
    host = remainder.slice(0, colonSlashIndex)
    const candidatePath = remainder.slice(colonSlashIndex + 1)
    if (candidatePath.startsWith('/') && !/[\r\n\0]/u.test(candidatePath)) {
      remoteWorkdir = candidatePath
    }
  }

  if (host.startsWith('[')) {
    const closeBracket = host.indexOf(']')
    if (closeBracket === -1) return undefined
    const innerHost = host.slice(1, closeBracket)
    const trailing = host.slice(closeBracket + 1)
    if (trailing.startsWith(':')) {
      port = parsePortNumber(trailing.slice(1))
      if (port === undefined) return undefined
    } else if (trailing.length > 0) {
      return undefined
    }
    host = innerHost
  } else {
    const firstColon = host.indexOf(':')
    const lastColon = host.lastIndexOf(':')
    if (firstColon !== -1 && firstColon === lastColon) {
      const candidatePort = parsePortNumber(host.slice(firstColon + 1))
      if (candidatePort === undefined) return undefined
      port = candidatePort
      host = host.slice(0, firstColon)
    }
  }

  if (host.length === 0 || !VALID_HOST_CHARS.test(host)) return undefined
  return {
    host,
    ...(username === undefined ? {} : { username }),
    ...(port === undefined ? {} : { port }),
    ...(remoteWorkdir === undefined ? {} : { remoteWorkdir }),
  }
}

/**
 * Parse a quick-pasted SSH command line, `ssh://` URI, or bare `user@host[:/remote/workdir]` target
 * into sanitized SSH profile fields suitable for populating profile creation forms.
 * Supports:
 * - `ssh [-p 2222] [-i ~/.ssh/id_ed25519] [-J jump@bastion] [-l user] [-A] [user@]host[:/remote/workdir]`
 * - `ssh://[user@]host[:port][/remote/workdir]`
 * - `[user@]host[:/remote/workdir]`
 * @param raw - user-pasted SSH command string or URI.
 * @param homeDir - home directory used to expand `~/` in `-i` identity paths; defaults to `os.homedir()`.
 * @returns sanitized parsed fields, or `undefined` when the input is not a valid SSH target.
 */
export function parseSshCommandString(raw: string, homeDir: string = homedir()): ParsedSshCommand | undefined {
  const trimmed = raw.trim()
  if (trimmed.length === 0) return undefined

  const tokens = tokenizeShellCommand(trimmed)
  if (tokens === undefined || tokens.length === 0) return undefined

  let index = 0
  const first = tokens[0] ?? ''
  const isSshInvocation = /^(?:(?:\/[^\s/]+)*\/)?ssh(?:\.exe)?$/iu.test(first)
  if (isSshInvocation) {
    index = 1
  } else if (tokens.length > 1) {
    return undefined
  }

  let port: number | undefined
  let username: string | undefined
  let identityFile: string | undefined
  let proxyJump: string | undefined
  let forwardAgent: boolean | undefined
  let destinationToken: string | undefined

  while (index < tokens.length) {
    const token = tokens[index] ?? ''
    if (token === '--') {
      index++
      destinationToken = tokens[index]
      break
    }
    if (isSshInvocation && token.startsWith('-') && token.length > 1) {
      const flag = token[1] ?? ''
      if (SSH_FLAGS_WITH_ARG.has(flag)) {
        const inlineValue = token.slice(2)
        const value = inlineValue.length > 0 ? inlineValue : tokens[++index]
        if (value === undefined || value.length === 0) return undefined
        if (flag === 'p' || flag === 'P') {
          const parsedPort = parsePortNumber(value)
          if (parsedPort === undefined) return undefined
          port = parsedPort
        } else if (flag === 'i') {
          const expanded = expandTilde(value, homeDir)
          if (!isSafeIdentityFile(expanded)) return undefined
          identityFile = expanded
        } else if (flag === 'J') {
          if (!PROXY_JUMP_SAFE.test(value)) return undefined
          proxyJump = value
        } else if (flag === 'l') {
          if (!USER_VALUE_SAFE.test(value)) return undefined
          username = value
        }
      } else {
        for (let charIndex = 1; charIndex < token.length; charIndex++) {
          const shortFlag = token[charIndex] ?? ''
          if (shortFlag === 'A') {
            forwardAgent = true
          } else if (shortFlag === 'a') {
            forwardAgent = false
          } else if (SSH_FLAGS_WITH_ARG.has(shortFlag)) {
            const rest = token.slice(charIndex + 1)
            const value = rest.length > 0 ? rest : tokens[++index]
            if (value === undefined || value.length === 0) return undefined
            if (shortFlag === 'p' || shortFlag === 'P') {
              const parsedPort = parsePortNumber(value)
              if (parsedPort === undefined) return undefined
              port = parsedPort
            } else if (shortFlag === 'i') {
              const expanded = expandTilde(value, homeDir)
              if (!isSafeIdentityFile(expanded)) return undefined
              identityFile = expanded
            } else if (shortFlag === 'J') {
              if (!PROXY_JUMP_SAFE.test(value)) return undefined
              proxyJump = value
            } else if (shortFlag === 'l') {
              if (!USER_VALUE_SAFE.test(value)) return undefined
              username = value
            }
            break
          }
        }
      }
      index++
      continue
    }
    destinationToken = token
    break
  }

  if (destinationToken === undefined) return undefined
  const destination = parseDestinationToken(destinationToken)
  if (destination === undefined) return undefined

  const resolvedPort = port ?? destination.port ?? 22
  const resolvedUsername = username ?? destination.username ?? ''
  return {
    alias: sanitizeSshAlias(destination.host),
    host: destination.host,
    port: resolvedPort,
    username: resolvedUsername,
    authMethod: identityFile !== undefined ? 'key' : 'agent',
    ...(identityFile === undefined ? {} : { identityFile }),
    ...(proxyJump === undefined ? {} : { proxyJump }),
    ...(destination.remoteWorkdir === undefined ? {} : { remoteWorkdir: destination.remoteWorkdir }),
    ...(forwardAgent === undefined ? {} : { forwardAgent }),
  }
}
