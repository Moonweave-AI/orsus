/**
 * Cross-platform `uv` / `uvx` runtime resolution, Windows spaced-path and proxy forwarding, and typed failure codes.
 * @module @moonweaveai/orsus-mcp-client/uv-runtime
 */

import { accessSync, constants as fsConstants } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, join } from 'node:path'

/** Proxy and platform runtime environment keys safely forwarded to `uv` / `uvx` child processes. */
const PROXY_AND_RUNTIME_ENV_KEYS = [
  'HTTPS_PROXY',
  'https_proxy',
  'HTTP_PROXY',
  'http_proxy',
  'ALL_PROXY',
  'all_proxy',
  'NO_PROXY',
  'no_proxy',
  'SSL_CERT_FILE',
  'REQUESTS_CA_BUNDLE',
  'UV_CACHE_DIR',
  'UV_PYTHON_INSTALL_DIR',
  'USERPROFILE',
  'LOCALAPPDATA',
  'APPDATA',
  'SYSTEMROOT',
  'COMSPEC',
  'TEMP',
  'TMP',
  'HOME',
  'PATH',
] as const

/** Resolved stdio command, argv array, and merged environment ready for child-process spawn without shell interpolation. */
export interface ResolvedStdioSpawn {
  readonly command: string
  readonly args: readonly string[]
  readonly env: Readonly<Record<string, string>>
  readonly uvResolved?: boolean
}

/** Injectable probes for deterministic cross-platform resolution tests. */
export interface ResolveStdioOptions {
  readonly platform?: NodeJS.Platform
  readonly env?: NodeJS.ProcessEnv
  readonly homeDir?: string
  readonly pathExists?: (filePath: string) => boolean
}

/** Machine-readable diagnostic tag prefix attached to classified MCP runtime errors. */
export type McpDiagnosticCode =
  | 'ORSUS_MCP_NO_UV'
  | 'ORSUS_MCP_NO_PYTHON'
  | 'ORSUS_MCP_PROXY_ERROR'
  | 'ORSUS_MCP_WINDOWS_PATH'
  | 'ORSUS_MCP_TIMEOUT'

function defaultPathExists(filePath: string): boolean {
  try {
    accessSync(filePath, fsConstants.F_OK)
    return true
  } catch (_missing: unknown) {
    return false
  }
}

function isUvCommand(command: string): 'uvx' | 'uv' | undefined {
  const base = command.trim().replace(/^.*[\\/]/u, '').toLowerCase()
  if (base === 'uvx' || base === 'uvx.exe') return 'uvx'
  if (base === 'uv' || base === 'uv.exe') return 'uv'
  return undefined
}

function searchDirsForBinary(
  name: string,
  platform: NodeJS.Platform,
  home: string,
  env: NodeJS.ProcessEnv,
): readonly string[] {
  const exe = platform === 'win32' && !name.toLowerCase().endsWith('.exe') ? `${name}.exe` : name
  const dirs: string[] = []
  const pathVal = env['PATH'] ?? env['Path'] ?? ''
  const sep = platform === 'win32' ? ';' : delimiter
  for (const part of pathVal.split(sep)) {
    const clean = part.trim().replace(/^"|"$/gu, '')
    if (clean !== '') dirs.push(clean)
  }
  if (platform === 'win32') {
    const profile = env['USERPROFILE'] ?? home
    const localAppData = env['LOCALAPPDATA'] ?? join(profile, 'AppData', 'Local')
    const appData = env['APPDATA'] ?? join(profile, 'AppData', 'Roaming')
    dirs.push(
      join(profile, '.local', 'bin'),
      join(localAppData, 'uv'),
      join(profile, '.cargo', 'bin'),
      join(appData, 'Python', 'Scripts'),
    )
  } else {
    dirs.push(
      join(home, '.local', 'bin'),
      join(home, '.cargo', 'bin'),
      '/opt/homebrew/bin',
      '/usr/local/bin',
      '/usr/bin',
    )
  }
  const seen = new Set<string>()
  const out: string[] = []
  for (const dir of dirs) {
    const full = join(dir, exe)
    if (!seen.has(full)) {
      seen.add(full)
      out.push(full)
    }
  }
  return out
}

/**
 * Forward proxy and platform path variables from `parentEnv` onto `baseEnv` without overwriting explicit server config
 * or leaking credential-shaped variables.
 * @param baseEnv - already scrubbed environment plus explicit server env.
 * @param parentEnv - ambient host environment (`process.env`).
 * @returns merged child environment preserving proxy and Windows/macOS user paths.
 */
export function mergeProxyAndRuntimeEnv(
  baseEnv: Readonly<Record<string, string>>,
  parentEnv: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  const merged: Record<string, string> = {}
  for (const key of PROXY_AND_RUNTIME_ENV_KEYS) {
    const val = parentEnv[key]
    if (typeof val === 'string' && val !== '') merged[key] = val
  }
  return { ...merged, ...baseEnv }
}

/**
 * Resolve a stdio MCP server's executable, arguments, and child environment across Windows (including paths with
 * spaces), macOS, and Linux. Locates `uv`/`uvx` outside minimal GUI `PATH`s, runs `uv tool run` when only `uv`
 * exists, and forwards proxy settings.
 * @param command - configured stdio executable name or path.
 * @param args - configured argument vector.
 * @param baseEnv - scrubbed parent env merged with explicit server env.
 * @param options - optional platform/filesystem overrides for testing.
 * @returns resolved spawn command, args, and merged env.
 */
export function resolveStdioSpawnSpec(
  command: string,
  args: readonly string[],
  baseEnv: Readonly<Record<string, string>>,
  options: ResolveStdioOptions = {},
): ResolvedStdioSpawn {
  const platform = options.platform ?? process.platform
  const parentEnv = options.env ?? process.env
  const home = options.homeDir ?? homedir()
  const exists = options.pathExists ?? defaultPathExists
  const env = mergeProxyAndRuntimeEnv(baseEnv, parentEnv)
  const uvKind = isUvCommand(command)

  if (uvKind === undefined) {
    return { command, args: [...args], env }
  }

  // If the caller already gave an explicit existing path (including Windows paths with spaces), preserve it verbatim.
  if ((command.includes('/') || command.includes('\\')) && exists(command)) {
    return { command, args: [...args], env, uvResolved: true }
  }

  const found = searchDirsForBinary(uvKind, platform, home, parentEnv).find(exists)
  if (found !== undefined) {
    return { command: found, args: [...args], env, uvResolved: true }
  }

  // Fallback to sibling `uv tool run` when `uv` exists without a `uvx` shim.
  if (uvKind === 'uvx') {
    const uvBin = searchDirsForBinary('uv', platform, home, parentEnv).find(exists)
    if (uvBin !== undefined) {
      return { command: uvBin, args: ['tool', 'run', ...args], env, uvResolved: true }
    }
  }

  return { command, args: [...args], env, uvResolved: false }
}

/**
 * Classify a stdio/HTTP MCP startup or probe error into a stable {@link McpDiagnosticCode} so user-facing UIs render
 * one plain localized sentence instead of raw stack traces or OS codes.
 * @param error - caught Error or message string.
 * @param command - optional stdio executable name.
 * @returns diagnostic code when recognized, or `undefined`.
 */
export function classifyMcpFailure(error: unknown, command?: string): McpDiagnosticCode | undefined {
  const raw = error instanceof Error ? error.message : String(error)
  if (raw.includes('[ORSUS_MCP_NO_UV]')) return 'ORSUS_MCP_NO_UV'
  if (raw.includes('[ORSUS_MCP_NO_PYTHON]')) return 'ORSUS_MCP_NO_PYTHON'
  if (raw.includes('[ORSUS_MCP_PROXY_ERROR]')) return 'ORSUS_MCP_PROXY_ERROR'
  if (/timed out|timeout|AbortError/iu.test(raw)) return 'ORSUS_MCP_TIMEOUT'
  if (/no interpreter found|python(?:3)?.*not found|requires-python|failed to download.*python/iu.test(raw)) {
    return 'ORSUS_MCP_NO_PYTHON'
  }
  if (/ENOENT|not recognized as an internal or external command|spawn .* ENOENT/iu.test(raw)) {
    if (command !== undefined && isUvCommand(command) !== undefined) return 'ORSUS_MCP_NO_UV'
    if (/\buvx?\b/iu.test(raw)) return 'ORSUS_MCP_NO_UV'
    if (/\bpython/iu.test(raw)) return 'ORSUS_MCP_NO_PYTHON'
  }
  if (/UND_ERR_SOCKET|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTFOUND|proxy|socks|127\.0\.0\.1:7890|tunnel connection failed/iu.test(raw)) {
    return 'ORSUS_MCP_PROXY_ERROR'
  }
  return undefined
}

/**
 * Format an MCP error with its classified diagnostic tag when known so UI layers never lose the root cause.
 * @param error - caught failure.
 * @param command - optional stdio executable name.
 * @returns tagged message string.
 */
export function formatClassifiedMcpError(error: unknown, command?: string): string {
  const raw = error instanceof Error ? error.message : String(error)
  const code = classifyMcpFailure(error, command)
  if (code === undefined || raw.includes(`[${code}]`)) return raw
  return `[${code}] ${raw}`
}
