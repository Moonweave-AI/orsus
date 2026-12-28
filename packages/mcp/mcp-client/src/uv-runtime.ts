/**
 * Cross-platform `uv` / `uvx` runtime resolution, safe Astral archive fetching (without `curl | sh`),
 * Windows spaced-path & proxy forwarding, pinned official Google Colab MCP normalization, and typed failure codes.
 * @module @moonweaveai/orsus-mcp-client/uv-runtime
 */

import { createHash } from 'node:crypto'
import { accessSync, constants as fsConstants } from 'node:fs'
import { chmod, mkdir, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'

/** Official Google Colab MCP repository (Apache-2.0). */
export const COLAB_MCP_REPO = 'https://github.com/googlecolab/colab-mcp'

/** Fixed verified commit of `googlecolab/colab-mcp` (never install the unrelated `colab-mcp` package from PyPI). */
export const COLAB_MCP_COMMIT = 'b9ab3899e0f1fa493390b1fd6d54aa2e464ecdf1'

/** Pinned `uvx` git specification for the official Google Colab MCP server. */
export const COLAB_MCP_GIT_SPEC = `git+${COLAB_MCP_REPO}@${COLAB_MCP_COMMIT}`

/** Minimum Python version required by `googlecolab/colab-mcp` (`pyproject.toml`). */
export const COLAB_MCP_PYTHON_VERSION = '3.13'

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
  readonly pythonHasUv?: (pythonBin: string) => boolean
}

/** Options for {@link ensureUvBinary}. */
export interface EnsureUvOptions {
  readonly platform?: NodeJS.Platform
  readonly arch?: string
  readonly cacheDir?: string
  readonly expectedSha256?: string
  readonly downloadUrl?: string
  readonly fetchImpl?: typeof fetch
  readonly signal?: AbortSignal
}

/** Machine-readable diagnostic tag prefix attached to classified MCP runtime errors. */
export type McpDiagnosticCode =
  | 'ORSUS_MCP_UNSAFE_COLAB_PYPI'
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

/**
 * Reject any `uvx` / `uv` invocation targeting the unrelated PyPI `colab-mcp` package instead of the pinned official
 * `googlecolab/colab-mcp` repository.
 * @param args - argument vector passed to `uv` or `uvx`.
 * @throws {Error} with `[ORSUS_MCP_UNSAFE_COLAB_PYPI]` when bare `colab-mcp` is requested.
 */
export function assertSafeColabMcpArgs(args: readonly string[]): void {
  for (let i = 0; i < args.length; i += 1) {
    const token = (args[i] ?? '').trim()
    if (token === '') continue
    const lower = token.toLowerCase()
    const isBarePyPiColab = /^colab[-_]mcp(?:[=<>!~].*)?$/iu.test(lower)
      || /^pypi:colab[-_]mcp/iu.test(lower)
    if (isBarePyPiColab) {
      throw new Error(
        `[ORSUS_MCP_UNSAFE_COLAB_PYPI] Refusing unrelated PyPI package "${token}". Use the official repository ${COLAB_MCP_GIT_SPEC}.`,
      )
    }
  }
}

function usesSocksProxy(env: Readonly<Record<string, string>>): boolean {
  for (const key of ['ALL_PROXY', 'all_proxy', 'HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy']) {
    const val = env[key]?.trim().toLowerCase()
    if (val !== undefined && val.startsWith('socks')) return true
  }
  return false
}

const isColabSpec = (arg: string): boolean =>
  /^git\+https:\/\/github\.com\/googlecolab\/colab-mcp(?:@[^\s]+)?$/iu.test(arg.trim())

/**
 * Normalize `uvx` arguments targeting `googlecolab/colab-mcp` so they always pin {@link COLAB_MCP_COMMIT}, request
 * Python {@link COLAB_MCP_PYTHON_VERSION}, and include `socksio` when a SOCKS proxy (such as `127.0.0.1:7890`) is active.
 * @param args - raw stdio argv list.
 * @param env - effective child environment.
 * @returns normalized argv list.
 */
export function normalizeColabMcpArgs(args: readonly string[], env: Readonly<Record<string, string>>): readonly string[] {
  assertSafeColabMcpArgs(args)
  const targetsColab = args.some(isColabSpec)
  const mapped = args.map(arg => isColabSpec(arg) ? COLAB_MCP_GIT_SPEC : arg)
  if (!targetsColab) return mapped

  const out: string[] = []
  const hasPythonFlag = mapped.some((arg, idx) => arg === '--python' || arg === '-p' || arg.startsWith('--python=')
    || (idx > 0 && (mapped[idx - 1] === '--python' || mapped[idx - 1] === '-p')))
  if (!hasPythonFlag) {
    out.push('--python', COLAB_MCP_PYTHON_VERSION)
  }
  const hasSocksio = mapped.some(arg => arg.toLowerCase() === 'socksio')
  if (usesSocksProxy(env) && !hasSocksio) {
    out.push('--with', 'socksio')
  }
  out.push(...mapped)
  return out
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
      join(localAppData, 'orsus', 'uv'),
      join(profile, '.local', 'bin'),
      join(localAppData, 'uv'),
      join(profile, '.cargo', 'bin'),
      join(appData, 'Python', 'Scripts'),
    )
  } else {
    dirs.push(
      join(home, '.cache', 'orsus', 'uv'),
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
 * spaces), macOS, and Linux. Automatically locates `uv`/`uvx` outside minimal GUI `PATH`s, falls back to
 * `python -m uv tool run` when available, forwards proxy settings (`127.0.0.1:7890`), and enforces pinned official
 * `googlecolab/colab-mcp` commits.
 * @param command - configured stdio executable name or path.
 * @param args - configured argument vector.
 * @param baseEnv - scrubbed parent env merged with explicit server env.
 * @param options - optional platform/filesystem overrides for testing.
 * @returns resolved spawn command, normalized args, and merged env.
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

  const normalizedArgs = normalizeColabMcpArgs(args, env)

  // If the caller already gave an explicit existing path (including Windows paths with spaces), preserve it verbatim.
  if ((command.includes('/') || command.includes('\\')) && exists(command)) {
    return { command, args: normalizedArgs, env, uvResolved: true }
  }

  const found = searchDirsForBinary(uvKind, platform, home, parentEnv).find(exists)
  if (found !== undefined) {
    return { command: found, args: normalizedArgs, env, uvResolved: true }
  }

  // Fallback to sibling `uv tool run` when `uv` exists without a `uvx` shim.
  if (uvKind === 'uvx') {
    const uvBin = searchDirsForBinary('uv', platform, home, parentEnv).find(exists)
    if (uvBin !== undefined) {
      return { command: uvBin, args: ['tool', 'run', ...normalizedArgs], env, uvResolved: true }
    }
  }

  // Fallback to Python `python -m uv tool run` when `uv` is installed as a Python module.
  const pythonCandidates = platform === 'win32' ? ['python', 'python3', 'py'] : ['python3', 'python']
  for (const py of pythonCandidates) {
    const pyPath = searchDirsForBinary(py, platform, home, parentEnv).find(exists)
    if (pyPath !== undefined && options.pythonHasUv?.(pyPath) === true) {
      const prefix = uvKind === 'uvx' ? ['-m', 'uv', 'tool', 'run'] : ['-m', 'uv']
      return { command: pyPath, args: [...prefix, ...normalizedArgs], env, uvResolved: true }
    }
  }

  return { command, args: normalizedArgs, env, uvResolved: false }
}

/**
 * Determine the platform-specific Astral `uv` release archive URL (never using `curl ... | sh`).
 * @param platform - target OS (`darwin`, `win32`, `linux`).
 * @param arch - target CPU architecture (`arm64`, `x64`).
 * @param version - pinned Astral `uv` version.
 * @returns official GitHub release archive URL, or `undefined` for unsupported platforms.
 */
export function astralUvReleaseUrl(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
  version = '0.7.12',
): string | undefined {
  const triple = platform === 'darwin'
    ? (arch === 'arm64' ? 'aarch64-apple-darwin' : 'x86_64-apple-darwin')
    : platform === 'win32'
      ? (arch === 'arm64' ? 'aarch64-pc-windows-msvc' : 'x86_64-pc-windows-msvc')
      : platform === 'linux'
        ? (arch === 'arm64' ? 'aarch64-unknown-linux-gnu' : 'x86_64-unknown-linux-gnu')
        : undefined
  if (triple === undefined) return undefined
  const ext = platform === 'win32' ? 'zip' : 'tar.gz'
  return `https://github.com/astral-sh/uv/releases/download/${version}/uv-${triple}.${ext}`
}

/**
 * Download and verify a pinned `uv` release binary archive directly over HTTPS (never executing shell install scripts)
 * into Orsus's user cache directory.
 * @param options - target platform, cache directory, optional SHA-256 checksum, and fetch override.
 * @returns path to the verified downloaded archive.
 */
export async function downloadVerifiedUvArchive(options: EnsureUvOptions = {}): Promise<{
  readonly archivePath: string
  readonly sha256: string
  readonly url: string
}> {
  const platform = options.platform ?? process.platform
  const arch = options.arch ?? process.arch
  const url = options.downloadUrl ?? astralUvReleaseUrl(platform, arch)
  if (url === undefined) {
    throw new Error(`[ORSUS_MCP_NO_UV] Automatic uv download is not supported on ${platform}/${arch}.`)
  }
  const doFetch = options.fetchImpl ?? fetch
  const res = await doFetch(url, options.signal === undefined ? {} : { signal: options.signal })
  if (!res.ok) {
    throw new Error(`[ORSUS_MCP_PROXY_ERROR] Downloading uv failed with HTTP ${res.status}.`)
  }
  const bytes = Buffer.from(await res.arrayBuffer())
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  if (options.expectedSha256 !== undefined && options.expectedSha256.toLowerCase() !== sha256) {
    throw new Error('[ORSUS_MCP_NO_UV] Downloaded uv archive failed SHA-256 verification.')
  }
  const cacheDir = options.cacheDir ?? join(homedir(), '.cache', 'orsus', 'uv')
  const archivePath = join(cacheDir, platform === 'win32' ? 'uv-release.zip' : 'uv-release.tar.gz')
  await mkdir(dirname(archivePath), { recursive: true })
  await writeFile(archivePath, bytes)
  if (platform !== 'win32') await chmod(archivePath, 0o644)
  return { archivePath, sha256, url }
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
  if (raw.includes('[ORSUS_MCP_UNSAFE_COLAB_PYPI]')) return 'ORSUS_MCP_UNSAFE_COLAB_PYPI'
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
