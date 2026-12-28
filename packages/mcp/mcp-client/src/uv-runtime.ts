/**
 * Finds `uv` and `uvx` for local MCP servers where a desktop app's `PATH` does not name them, and gives connection
 * failures a stable code.
 * @module @moonweaveai/orsus-mcp-client/uv-runtime
 */

import { accessSync, constants as fsConstants } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'

/** Command and arguments of a local server, ready to start without a shell. */
export interface ResolvedStdioCommand {
  readonly command: string
  readonly args: readonly string[]
}

/** Replacements for the computer's own facts in tests. */
export interface ResolveStdioOptions {
  readonly platform?: NodeJS.Platform
  readonly homeDir?: string
  readonly pathExists?: (filePath: string) => boolean
}

/** Code of a failure whose cause is known. It stands in brackets before the original message. */
export type McpDiagnosticCode =
  | 'ORSUS_MCP_NO_UV'
  | 'ORSUS_MCP_NO_PYTHON'
  | 'ORSUS_MCP_PROXY_ERROR'
  | 'ORSUS_MCP_UNREACHABLE'
  | 'ORSUS_MCP_TIMEOUT'

function fileExists(filePath: string): boolean {
  try {
    accessSync(filePath, fsConstants.F_OK)
    return true
  } catch (_missing: unknown) {
    return false
  }
}

function uvCommandOf(command: string): 'uvx' | 'uv' | undefined {
  const base = command.trim().replace(/^.*[\\/]/u, '').toLowerCase().replace(/\.exe$/u, '')
  return base === 'uvx' || base === 'uv' ? base : undefined
}

/** The places where a program of uv can be: the folders of `PATH`, then those its installers use. */
function candidates(name: string, platform: NodeJS.Platform, home: string, env: Readonly<Record<string, string>>): readonly string[] {
  const windows = platform === 'win32'
  const paths = windows ? path.win32 : path.posix
  const join = (...parts: readonly string[]): string => paths.join(...parts)
  // Windows spells the name in any case, such as `Path`.
  const search = Object.entries(env).find(([key]) => windows ? key.toUpperCase() === 'PATH' : key === 'PATH')?.[1] ?? ''
  const listed = search.split(paths.delimiter).map(part => part.trim().replace(/^"|"$/gu, '')).filter(part => part !== '')
  const profile = windows ? env['USERPROFILE'] ?? home : home
  const local = env['LOCALAPPDATA'] ?? join(profile, 'AppData', 'Local')
  const installed = windows
    ? [join(profile, '.local', 'bin'), join(local, 'uv'), join(local, 'Microsoft', 'WinGet', 'Links'), join(profile, '.cargo', 'bin')]
    : [join(profile, '.local', 'bin'), join(profile, '.cargo', 'bin'), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin']
  return [...new Set([...listed, ...installed])].map(folder => join(folder, windows ? `${name}.exe` : name))
}

/**
 * Resolve the program of a local MCP server. Only `uv` and `uvx` are looked up; every other command stays as it is.
 * @param command - configured program name or path.
 * @param args - configured arguments.
 * @param env - environment the server gets.
 * @param options - replacements for tests.
 * @returns the program and its arguments; the configured ones when `uv` was not found, so that the start reports it.
 */
export function resolveStdioCommand(
  command: string,
  args: readonly string[],
  env: Readonly<Record<string, string>>,
  options: ResolveStdioOptions = {},
): ResolvedStdioCommand {
  const name = uvCommandOf(command)
  const exists = options.pathExists ?? fileExists
  if (name === undefined || (/[\\/]/u.test(command) && exists(command))) return { command, args }
  const platform = options.platform ?? process.platform
  const home = options.homeDir ?? homedir()
  const found = candidates(name, platform, home, env).find(exists)
  if (found !== undefined) return { command: found, args }
  // `uvx` is `uv tool run`; some installations have only `uv`.
  const uv = name === 'uvx' ? candidates('uv', platform, home, env).find(exists) : undefined
  return uv === undefined ? { command, args } : { command: uv, args: ['tool', 'run', ...args] }
}

const UNREACHABLE = new RegExp('UND_ERR_(?:SOCKET|CONNECT)|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH'
  + '|fetch failed|socket hang up', 'iu')

/** The message of an error with those of its causes, where Node puts the network code. */
function wholeMessage(error: unknown): string {
  const parts: string[] = []
  for (let current = error, depth = 0; current !== undefined && current !== null && depth < 5; depth += 1) {
    const text = current instanceof Error ? current.message : typeof current === 'string' ? current : ''
    if (text !== '' && !parts.some(part => part.includes(text))) parts.push(text)
    current = current instanceof Error ? current.cause : undefined
  }
  return parts.join(': ')
}

/**
 * Find the known cause of a failed connection to an MCP server.
 * @param error - the failure.
 * @param command - program of a local server.
 * @returns the code, or undefined when the message does not name a known cause.
 */
export function classifyMcpFailure(error: unknown, command?: string): McpDiagnosticCode | undefined {
  const message = wholeMessage(error)
  if (/no interpreter found|requires-python/iu.test(message)) return 'ORSUS_MCP_NO_PYTHON'
  if (/ENOENT/u.test(message) && command !== undefined && uvCommandOf(command) !== undefined) return 'ORSUS_MCP_NO_UV'
  // Only a message that names the proxy blames it: a server that is down gives the same network codes.
  if (/\bproxy\b|\bsocks\d?\b|tunnel connection failed/iu.test(message)) return 'ORSUS_MCP_PROXY_ERROR'
  if (/timed out|\btimeout\b/iu.test(message)) return 'ORSUS_MCP_TIMEOUT'
  return UNREACHABLE.test(message) ? 'ORSUS_MCP_UNREACHABLE' : undefined
}

/**
 * Put the code of a known cause before the original message.
 * @param error - the failure.
 * @param command - program of a local server.
 * @returns the message with the messages of its causes.
 */
export function describeMcpFailure(error: unknown, command?: string): string {
  const message = wholeMessage(error)
  const code = classifyMcpFailure(error, command)
  return code === undefined ? message : `[${code}] ${message}`
}
