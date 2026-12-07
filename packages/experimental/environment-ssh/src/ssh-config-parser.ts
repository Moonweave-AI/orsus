/**
 * Standards-compliant OpenSSH `~/.ssh/config` parser and local importer.
 * Parses concrete `Host` blocks, inherits `Host *` defaults without emitting
 * wildcard entries, strips comments, and expands `~/` in `IdentityFile`.
 * @module @moonweaveai/orsus-experimental-environment-ssh/ssh-config-parser
 */

import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { SSH_ALIAS_PATTERN } from './alias.ts'
import type { ParsedSshConfigEntry, SshHostKeyPolicy } from './types.ts'

interface MutableDirectives {
  hostName?: string | undefined
  user?: string | undefined
  port?: number | undefined
  identityFile?: string | undefined
  proxyJump?: string | undefined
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

/**
 * Parse OpenSSH client configuration text into concrete host entries.
 * Supports `Host`, `HostName`, `User`, `Port`, `IdentityFile`, `ProxyJump`,
 * `ForwardAgent`, `ServerAliveInterval`, and `StrictHostKeyChecking`.
 * Ignores comments, `Match` blocks, and wildcard-only `Host *` entries while
 * applying OpenSSH first-match-wins inheritance from matching wildcard blocks.
 * @param text - raw contents of an OpenSSH config file.
 * @param homeDir - home directory used to expand `~/` in `IdentityFile`; defaults to `os.homedir()`.
 * @returns parsed concrete SSH host entries in declaration order.
 */
export function parseSshConfig(text: string, homeDir: string = homedir()): ParsedSshConfigEntry[] {
  const blocks: HostBlock[] = []
  let activeBlock: HostBlock | undefined
  let inIgnoredMatch = false

  for (const line of text.split(/\r?\n/u)) {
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
      continue
    }

    if (inIgnoredMatch || activeBlock === undefined) continue

    const directives = activeBlock.directives
    const scalar = unquoteSingleValue(value)

    switch (keyword) {
      case 'hostname':
        directives.hostName ??= scalar
        break
      case 'user':
        directives.user ??= scalar
        break
      case 'port': {
        const port = Number(scalar)
        if (Number.isInteger(port) && port >= 1 && port <= 65535) {
          directives.port ??= port
        }
        break
      }
      case 'identityfile':
        if (scalar.length > 0) {
          directives.identityFile ??= expandTilde(scalar, homeDir)
        }
        break
      case 'proxyjump':
        if (scalar.length > 0 && scalar.toLowerCase() !== 'none') {
          directives.proxyJump ??= scalar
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
  return concreteAliases.map((alias) => {
    const merged: MutableDirectives = {}
    for (const block of blocks) {
      if (!blockAppliesToAlias(block.patterns, alias)) continue
      const d = block.directives
      merged.hostName ??= d.hostName
      merged.user ??= d.user
      merged.port ??= d.port
      merged.identityFile ??= d.identityFile
      merged.proxyJump ??= d.proxyJump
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
      ...(merged.forwardAgent === undefined ? {} : { forwardAgent: merged.forwardAgent }),
      ...(merged.serverAliveInterval === undefined ? {} : { keepaliveSeconds: merged.serverAliveInterval }),
      ...(merged.strictHostKeyChecking === undefined ? {} : { strictHostKeyChecking: merged.strictHostKeyChecking }),
    }
  })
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
}

/**
 * Read and parse the local user's `~/.ssh/config` file.
 * Returns an empty list cleanly when `~/.ssh/config` does not exist.
 * @param options - optional config file path and home directory overrides.
 * @returns the resolved source path and parsed concrete host entries.
 */
export async function importLocalSshConfig(options: LocalSshConfigOptions = {}): Promise<LocalSshConfigReadResult> {
  const homeDir = options.homeDir ?? homedir()
  const sourcePath = options.configPath ?? join(homeDir, '.ssh', 'config')
  try {
    const content = await readFile(sourcePath, 'utf8')
    return { sourcePath, entries: parseSshConfig(content, homeDir) }
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT') {
      return { sourcePath, entries: [] }
    }
    throw error
  }
}
