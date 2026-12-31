/**
 * Find a command-line agent on this computer and build the argv that starts it, on POSIX and Windows. A copy that
 * exists only inside WSL is found but not started.
 *
 * @module @moonweaveai/orsus-subagent/harness-detect
 */

import { accessSync, constants, lstatSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { posix, win32 } from 'node:path'

/** The platform facts detection reads. */
export interface HarnessPlatform {
  readonly platform: NodeJS.Platform
  readonly env: Readonly<Record<string, string | undefined>>
  readonly home: string
  /** Whether a path names a file that can be started. */
  readonly isExecutable?: ((path: string) => boolean) | undefined
  /** Read a small text file, or `undefined` when it cannot be read. */
  readonly readText?: ((path: string) => string | undefined) | undefined
  /** Names inside a folder; empty when it cannot be listed. */
  readonly listDir?: ((path: string) => readonly string[]) | undefined
}

function executableOnDisk(platform: NodeJS.Platform): (path: string) => boolean {
  return (path) => {
    try {
      if (!statSync(path).isFile()) return false
      accessSync(path, platform === 'win32' ? constants.F_OK : constants.X_OK)
      return true
    } catch (_missingOrNotExecutable) {
      // A Windows app execution alias (Microsoft Store) cannot be followed by `stat` and still starts.
      return platform === 'win32' && isLink(path)
    }
  }
}

function isLink(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink()
  } catch (_missing) {
    return false
  }
}

function environment(at: HarnessPlatform, name: string): string | undefined {
  if (at.platform !== 'win32') return at.env[name]
  const key = Object.keys(at.env).find(candidate => candidate.toUpperCase() === name.toUpperCase())
  return key === undefined ? undefined : at.env[key]
}

function listDirectory(at: HarnessPlatform, folder: string): readonly string[] {
  if (at.listDir !== undefined) return at.listDir(folder)
  try {
    return readdirSync(folder)
  } catch (_unreadable) {
    return []
  }
}

/** Versions of Node that nvm installed, newest first; a desktop application does not run the shell hook that picks one. */
function nvmFolders(at: HarnessPlatform): readonly string[] {
  const root = posix.join(environment(at, 'NVM_DIR') ?? posix.join(at.home, '.nvm'), 'versions', 'node')
  return listDirectory(at, root)
    .toSorted((left, right) => right.localeCompare(left, undefined, { numeric: true }))
    .map(version => posix.join(root, version, 'bin'))
}

/** Windows user Python `Scripts` folders (`Python312\Scripts`, etc.), newest first. */
function windowsPythonScriptsFolders(at: HarnessPlatform, localAppData: string, appData: string): readonly string[] {
  const roots = [win32.join(localAppData, 'Programs', 'Python'), win32.join(appData, 'Python')]
  const found: string[] = []
  for (const root of roots) {
    const versions = listDirectory(at, root)
      .filter(entry => /^Python\d+/iu.test(entry))
      .toSorted((left, right) => right.localeCompare(left, undefined, { numeric: true }))
    for (const version of versions) {
      found.push(win32.join(root, version, 'Scripts'))
    }
  }
  return found
}

/** The global folder `npm config set prefix` chose; a desktop application may not have it on `PATH`. */
function npmPrefix(at: HarnessPlatform): string | undefined {
  const read = at.readText ?? readTextFile
  const own = environment(at, 'npm_config_prefix')
  const configured = own ?? /^\s*prefix\s*=\s*"?([^"\r\n]+?)"?\s*$/mu.exec(read(win32.join(at.home, '.npmrc')) ?? '')?.[1]
  return configured?.replaceAll(/\$\{(\w+)\}/gu, (whole, name: string) => environment(at, name) ?? whole)
}

function readTextFile(file: string): string | undefined {
  try {
    return readFileSync(file, 'utf8')
  } catch (_unreadable) {
    return undefined
  }
}

/**
 * Folders searched after `PATH`: a desktop application often inherits a shorter `PATH` than the person's shell.
 * @param at - platform facts.
 * @param homeDirs - vendor installer folders under the home directory.
 * @returns folders in search order.
 */
export function installFolders(at: HarnessPlatform, homeDirs: readonly string[] = []): readonly string[] {
  const path = at.platform === 'win32' ? win32 : posix
  const own = [...homeDirs, '.local/bin', '.bun/bin', '.npm-global/bin', '.cargo/bin', '.volta/bin', '.yarn/bin', '.deno/bin', 'bin']
    .map(folder => path.join(at.home, folder))
  const pnpmHome = environment(at, 'PNPM_HOME')
  const pnpm = pnpmHome === undefined ? [] : [pnpmHome]
  const uvBin = environment(at, 'UV_TOOL_BIN_DIR')
  const uv = uvBin === undefined ? [] : [uvBin]
  if (at.platform !== 'win32') {
    const system = at.platform === 'darwin'
      ? [path.join(at.home, 'Library', 'pnpm'), '/opt/homebrew/bin', '/usr/local/bin', '/opt/local/bin']
      : [path.join(at.home, '.local/share/pnpm'), path.join(at.home, '.linuxbrew/bin'), '/home/linuxbrew/.linuxbrew/bin', '/usr/local/bin', '/snap/bin']
    return [...own, ...pnpm, ...uv, ...system, ...nvmFolders(at)]
  }
  const appData = environment(at, 'APPDATA') ?? path.join(at.home, 'AppData', 'Roaming')
  const localAppData = environment(at, 'LOCALAPPDATA') ?? path.join(at.home, 'AppData', 'Local')
  const programFiles = environment(at, 'ProgramFiles') ?? 'C:\\Program Files'
  const nvmSymlink = environment(at, 'NVM_SYMLINK')
  const prefix = npmPrefix(at)
  return [
    ...own, ...pnpm, ...uv,
    ...(nvmSymlink === undefined ? [] : [nvmSymlink]),
    ...(prefix === undefined ? [] : [prefix]),
    path.join(appData, 'fnm', 'aliases', 'default'),
    // Node and Python from conda environments keep shims in the root and `Scripts`.
    path.join(at.home, 'miniconda3'), path.join(at.home, 'miniconda3', 'Scripts'),
    path.join(at.home, 'anaconda3'), path.join(at.home, 'anaconda3', 'Scripts'),
    path.join(appData, 'npm'), path.join(localAppData, 'pnpm'), path.join(localAppData, 'Yarn', 'bin'),
    ...windowsPythonScriptsFolders(at, localAppData, appData),
    path.join(appData, 'Python', 'Scripts'),
    path.join(localAppData, 'Programs'), path.join(localAppData, 'Programs', 'Antigravity', 'bin'),
    path.join(localAppData, 'agy', 'bin'),
    path.join(localAppData, 'Programs', 'cursor', 'resources', 'app', 'bin'), path.join(localAppData, 'cursor-agent'),
    path.join(localAppData, 'Programs', 'claude'),
    path.join(at.home, 'scoop', 'shims'), path.join(localAppData, 'Microsoft', 'WinGet', 'Links'),
    path.join(localAppData, 'Volta', 'bin'), path.join(programFiles, 'nodejs'),
  ]
}

/** Inside WSL, `PATH` also lists Windows folders under `/mnt/<drive>`; those programs are not Linux programs. */
function isWindowsFolderInWsl(at: HarnessPlatform, folder: string): boolean {
  return at.platform === 'linux' && environment(at, 'WSL_DISTRO_NAME') !== undefined && /^\/mnt\/[a-z](?:\/|$)/iu.test(folder)
}

function isPosixShebangOnWindows(candidate: string, extension: string, at: HarnessPlatform): boolean {
  if (at.platform !== 'win32' || extension !== '' || /\.[a-z0-9]{2,4}$/iu.test(candidate)) return false
  const read = at.readText ?? readTextFile
  return read(candidate)?.startsWith('#!') === true
}

/**
 * Discover Windows Codex Desktop binary candidates from `CODEX_CLI_PATH`, `~/.codex/config.toml`
 * (`CODEX_CLI_PATH` hint or `WindowsApps\OpenAI.Codex_*` package references), and
 * `C:\Program Files\WindowsApps\OpenAI.Codex_*\app\resources\codex.exe`.
 */
function windowsCodexDesktopCandidates(at: HarnessPlatform): readonly string[] {
  if (at.platform !== 'win32') return []
  const candidates: string[] = []
  const envPath = environment(at, 'CODEX_CLI_PATH')?.trim()
  if (envPath !== undefined && envPath.length > 0) {
    candidates.push(envPath.replace(/^"|"$/gu, ''))
  }
  const read = at.readText ?? readTextFile
  const configToml = read(win32.join(at.home, '.codex', 'config.toml'))
  if (configToml !== undefined && configToml.length > 0) {
    const hint = /(?:^|\r?\n)\s*#?\s*CODEX_CLI_PATH\s*=\s*["']?([^"'\r\n#]+)["']?/iu.exec(configToml)?.[1]?.trim()
    if (hint !== undefined && hint.length > 0) {
      candidates.push(hint)
    }
    for (const match of configToml.matchAll(/([a-z]:[\\/][^"'\r\n;]*?WindowsApps[\\/]OpenAI\.Codex_[^"'\\/;\r\n]+)/giu)) {
      const root = match[1]?.trim()
      if (root !== undefined && root.length > 0) {
        candidates.push(win32.join(root.replaceAll('/', '\\'), 'app', 'resources', 'codex.exe'))
      }
    }
  }
  const programFiles = environment(at, 'ProgramFiles') ?? 'C:\\Program Files'
  const windowsApps = win32.join(programFiles, 'WindowsApps')
  const codexPackages = listDirectory(at, windowsApps)
    .filter(entry => /^OpenAI\.Codex_/iu.test(entry))
    .toSorted((left, right) => right.localeCompare(left, undefined, { numeric: true }))
  for (const pkg of codexPackages) {
    candidates.push(win32.join(windowsApps, pkg, 'app', 'resources', 'codex.exe'))
  }
  return candidates
}

/**
 * Discover all distinct executable paths matching the given names on `PATH`, vendor install folders,
 * and platform-specific app locations (including Windows Codex Desktop under `WindowsApps`).
 * On Windows, `.ps1` shims are searched after `PATHEXT`, while extensionless POSIX `#!` scripts are skipped.
 * @param binaries - executable names or explicit paths, tried in order.
 * @param at - platform facts.
 * @param homeDirs - vendor installer folders under the home directory.
 * @returns all discovered executable paths in discovery order without duplicates.
 */
export function findAllExecutables(
  binaries: readonly string[],
  at: HarnessPlatform,
  homeDirs?: readonly string[],
): readonly string[] {
  const windows = at.platform === 'win32'
  const path = windows ? win32 : posix
  const isExecutable = at.isExecutable ?? executableOnDisk(at.platform)
  const pathext = windows
    ? (environment(at, 'PATHEXT') ?? '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean)
      .map(extension => (extension.startsWith('.') ? extension : `.${extension}`).toLowerCase())
    : ['']
  const extensions = windows && !pathext.includes('.ps1') ? [...pathext, '.ps1'] : pathext
  // Windows allows a quoted `PATH` entry.
  const inherited = (environment(at, 'PATH') ?? '').split(path.delimiter).map(folder => windows ? folder.replace(/^"|"$/gu, '') : folder)
  const folders = [...inherited.filter(Boolean), ...installFolders(at, homeDirs)].filter(folder => !isWindowsFolderInWsl(at, folder))
  const found: string[] = []
  const seen = new Set<string>()
  const add = (candidate: string): void => {
    const key = windows ? candidate.toLowerCase() : candidate
    if (seen.has(key)) return
    seen.add(key)
    found.push(candidate)
  }
  const hasCodexBare = windows && binaries.some(binary => binary.trim().toLowerCase() === 'codex')
  if (hasCodexBare) {
    for (const candidate of windowsCodexDesktopCandidates(at)) {
      if (isExecutable(candidate)) add(candidate)
    }
  }
  for (const binary of binaries) {
    const name = binary.trim()
    if (name === '') continue
    const named = windows && /\.[a-z0-9]{2,4}$/iu.test(name)
    if (name.includes('/') || name.includes('\\')) {
      for (const extension of !windows || named ? [''] : [...extensions, '']) {
        const candidate = `${name}${extension}`
        if (isExecutable(candidate) && !isPosixShebangOnWindows(candidate, extension, at)) add(candidate)
      }
      continue
    }
    for (const folder of folders) {
      for (const extension of named ? [''] : extensions) {
        const candidate = path.join(folder, `${name}${extension}`)
        if (isExecutable(candidate)) add(candidate)
      }
    }
  }
  return found
}

/**
 * Resolve the first executable among the given names on `PATH` and the usual install folders.
 * On Windows, `.ps1` shims are searched after `PATHEXT`, while extensionless POSIX `#!` scripts are skipped.
 * @param binaries - executable names or explicit paths, tried in order.
 * @param at - platform facts.
 * @param homeDirs - vendor installer folders under the home directory.
 * @returns the absolute path, or `undefined` when the CLI is not installed on the host OS.
 */
export function findExecutable(binaries: readonly string[], at: HarnessPlatform, homeDirs?: readonly string[]): string | undefined {
  return findAllExecutables(binaries, at, homeDirs)[0]
}

interface ParsedSemver {
  readonly major: number
  readonly minor: number
  readonly patch: number
  readonly prerelease: readonly (number | string)[]
}

function parseSemver(version: string | undefined): ParsedSemver | undefined {
  if (version === undefined) return undefined
  const match = /\b(\d+)\.(\d+)(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?/u.exec(version.trim())
  if (match === null) return undefined
  const major = Number(match[1])
  const minor = Number(match[2])
  const patch = match[3] === undefined ? 0 : Number(match[3])
  const prerelease = match[4] === undefined
    ? []
    : match[4].split('.').map(part => (/^\d+$/u.test(part) ? Number(part) : part))
  return { major, minor, patch, prerelease }
}

/**
 * Compare two semantic version strings (`major.minor.patch` with optional `-prerelease`).
 * @param left - First version string.
 * @param right - Second version string.
 * @returns Positive when `left > right`, negative when `left < right`, `0` when equal.
 */
export function compareSemverVersions(left: string | undefined, right: string | undefined): number {
  const a = parseSemver(left)
  const b = parseSemver(right)
  if (a === undefined && b === undefined) return 0
  if (a === undefined) return -1
  if (b === undefined) return 1
  if (a.major !== b.major) return a.major - b.major
  if (a.minor !== b.minor) return a.minor - b.minor
  if (a.patch !== b.patch) return a.patch - b.patch
  const aPre = a.prerelease
  const bPre = b.prerelease
  if (aPre.length === 0 && bPre.length === 0) return 0
  if (aPre.length === 0) return 1
  if (bPre.length === 0) return -1
  const len = Math.min(aPre.length, bPre.length)
  for (let i = 0; i < len; i += 1) {
    const ai = aPre[i]
    const bi = bPre[i]
    if (ai === undefined || bi === undefined || ai === bi) continue
    if (typeof ai === 'number' && typeof bi === 'number') return ai - bi
    if (typeof ai === 'number') return -1
    if (typeof bi === 'number') return 1
    return ai.localeCompare(bi)
  }
  return aPre.length - bPre.length
}

/**
 * Whether an executable path is a native binary rather than a Windows script shim (`.cmd`, `.bat`, `.ps1`).
 * @param path - Candidate executable path.
 * @param platform - Target OS platform.
 * @returns `true` for native binaries (`.exe` on Windows, any executable on POSIX).
 */
export function isNativeExecutablePath(path: string, platform: NodeJS.Platform): boolean {
  if (platform !== 'win32') return true
  return /\.exe$/iu.test(path)
}

/** Probed binary candidate evaluated by {@link selectBestBinaryCandidate}. */
export interface ProbedBinaryCandidate {
  readonly path: string
  readonly version?: string | undefined
  readonly working: boolean
}

/**
 * Select the newest working binary among probed candidates, preferring native `.exe` binaries
 * over `.cmd`/`.bat`/`.ps1` shims on version ties.
 * @param candidates - Probed binary candidates in discovery order.
 * @param platform - Target OS platform.
 * @returns The preferred candidate, or `undefined` when `candidates` is empty.
 */
export function selectBestBinaryCandidate<T extends ProbedBinaryCandidate>(
  candidates: readonly T[],
  platform: NodeJS.Platform,
): T | undefined {
  if (candidates.length === 0) return undefined
  const working = candidates.filter(candidate => candidate.working)
  const pool = working.length > 0 ? working : candidates
  let best = pool[0]
  if (best === undefined) return undefined
  for (const candidate of pool.slice(1)) {
    const cmp = compareSemverVersions(candidate.version, best.version)
    if (cmp > 0) {
      best = candidate
      continue
    }
    if (cmp === 0 && isNativeExecutablePath(candidate.path, platform) && !isNativeExecutablePath(best.path, platform)) {
      best = candidate
    }
  }
  return best
}

// Prints each asked program that a folder of the WSL `PATH` or a usual install folder holds. Folders under
// `/mnt/<drive>` belong to Windows.
const WSL_PROBE_SCRIPT = [
  'dirs=""',
  'while [ "$1" != "--" ]; do dirs="$dirs $HOME/$1"; shift; done',
  'shift',
  'for d in .local/bin .npm-global/bin .bun/bin .cargo/bin .volta/bin .yarn/bin .deno/bin bin; do dirs="$dirs $HOME/$d"; done',
  'for d in "$HOME"/.nvm/versions/node/*/bin; do dirs="$dirs $d"; done',
  'for p in $(printf %s "$PATH" | tr ":" " "); do',
  '  case "$p" in /mnt/[a-zA-Z]|/mnt/[a-zA-Z]/*) ;; *) dirs="$dirs $p" ;; esac',
  'done',
  'for b in "$@"; do',
  '  for d in $dirs /usr/local/bin /home/linuxbrew/.linuxbrew/bin /snap/bin; do',
  '    if [ -f "$d/$b" ] && [ -x "$d/$b" ]; then printf "%s\\n" "$b"; break; fi',
  '  done',
  'done',
].join('\n')

/** Runs one short command and resolves its exit status and standard output. */
type ShortCommand = (command: string, args: readonly string[]) => Promise<{ readonly exitCode: number | null; readonly stdout: string }>

/**
 * Which of the named programs a running WSL distribution has. Only a distribution that already runs is asked: looking
 * never starts the Linux machine.
 * @param binaries - executable names.
 * @param homeDirs - vendor installer folders under the home directory.
 * @param run - short command runner.
 * @param at - platform facts.
 * @returns the names found; empty off Windows, without WSL, or with no running distribution.
 */
export async function findWslPrograms(
  binaries: readonly string[],
  homeDirs: readonly string[],
  run: ShortCommand,
  at: HarnessPlatform,
): Promise<ReadonlySet<string>> {
  const none = new Set<string>()
  const names = binaries.filter(name => /^[\w.-]+$/u.test(name))
  if (at.platform !== 'win32' || names.length === 0) return none
  const wsl = findExecutable(['wsl.exe'], at)
  if (wsl === undefined) return none
  try {
    const list = await run(wsl, ['--list', '--running', '--quiet'])
    // `wsl.exe` writes UTF-16. Docker's own distributions hold no tools of the person.
    const distribution = list.exitCode === 0
      ? list.stdout.replaceAll(/[\0\uFEFF\uFFFD]/gu, '').split(/\r?\n/u).map(line => line.trim())
        .find(line => /^[\w.-]+$/u.test(line) && !line.startsWith('docker-desktop'))
      : undefined
    if (distribution === undefined) return none
    const found = await run(wsl, [
      '--distribution', distribution, '--exec', 'sh', '-c', WSL_PROBE_SCRIPT, 'orsus-wsl-probe', ...homeDirs, '--', ...names,
    ])
    return new Set(found.stdout.split(/\r?\n/u).map(line => line.trim()).filter(line => names.includes(line)))
  } catch (_noWsl) {
    return none
  }
}

function unwrapPowerShellShim(executable: string, args: readonly string[], at: HarnessPlatform): string[] | undefined {
  const read = at.readText ?? readTextFile
  const text = read(executable) ?? ''
  if (text.length === 0) return undefined
  const dir = win32.dirname(executable)
  const nodeScript = [...text.matchAll(
    /(?:&\s*)?"(?:\$basedir[\\/])?node(?:\$exe|\.exe)?"\s+"\$basedir[\\/]([^"$\r\n]+)"/giu,
  )]
    .map(match => match[1] as string)
    .at(-1)
  if (nodeScript !== undefined) {
    return [process.execPath, win32.normalize(win32.join(dir, nodeScript.replaceAll('/', '\\'))), ...args]
  }
  const directTarget = [...text.matchAll(
    /(?:&\s*)?"\$basedir[\\/]([^"$\r\n]+?\.(?:exe|c?js|mjs))"/giu,
  )]
    .map(match => match[1] as string)
    .filter(target => !/(?:^|[\\/])node(?:\$exe|\.exe)$/iu.test(target))
    .at(-1)
  if (directTarget !== undefined) {
    const full = win32.normalize(win32.join(dir, directTarget.replaceAll('/', '\\')))
    return /\.exe$/iu.test(full) ? [full, ...args] : [process.execPath, full, ...args]
  }
  return undefined
}

function powerShellHostBinary(at: HarnessPlatform): string {
  const found = findExecutable(['pwsh.exe', 'powershell.exe'], at)
  if (found !== undefined) return found
  const systemRoot = environment(at, 'SystemRoot')
  return systemRoot === undefined
    ? 'powershell.exe'
    : win32.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
}

/**
 * Build the argv that starts an executable.
 * - Windows `.cmd`/`.bat` and `.ps1` shims from npm/pnpm/yarn are started through the program they name.
 * - Another `.ps1` script runs in PowerShell under the person's own execution policy.
 * - Another `.cmd`/`.bat` file runs via `cmd.exe /d /c call`, refusing arguments `cmd.exe` would parse as shell syntax.
 * @param executable - resolved executable path.
 * @param args - arguments for the program.
 * @param at - platform facts.
 * @returns argv whose first element can be spawned directly.
 */
export function launchArgv(executable: string, args: readonly string[], at: HarnessPlatform): string[] {
  if (at.platform !== 'win32') return [executable, ...args]
  if (/\.ps1$/iu.test(executable)) {
    const unwrapped = unwrapPowerShellShim(executable, args, at)
    if (unwrapped !== undefined) return unwrapped
    return [powerShellHostBinary(at), '-NoLogo', '-NoProfile', '-NonInteractive', '-File', executable, ...args]
  }
  if (!/\.(?:cmd|bat)$/iu.test(executable)) return [executable, ...args]
  const read = at.readText ?? readTextFile
  // A shim names `node.exe` first, to find its interpreter; the last other program or script is its target.
  const text = read(executable) ?? ''
  const nodeScript = [...text.matchAll(
    /(?:"(?:%_prog%|%~dp0\\?node(?:\.exe)?|%dp0%\\?node(?:\.exe)?)"|\bnode(?:\.exe)?)\s+"%(?:~dp0|dp0%)\\?([^"%]+)"/giu,
  )]
    .map(match => match[1] as string)
    .at(-1)
  if (nodeScript !== undefined) {
    return [process.execPath, win32.join(win32.dirname(executable), nodeScript), ...args]
  }
  const targets = [...text.matchAll(/"%(?:~dp0|dp0%)\\?([^"%]+?\.(?:exe|c?js|mjs))"/giu)]
    .map(match => match[1] as string)
    .filter(target => !/(?:^|\\)node\.exe$/iu.test(target))
  const target = targets.at(-1)
  if (target !== undefined) {
    const full = win32.join(win32.dirname(executable), target)
    return /\.exe$/iu.test(full) ? [full, ...args] : [process.execPath, full, ...args]
  }
  // `cmd` expands `%`, doubles `^` under `call`, and reads `&|<>()` in an argument that nothing quotes.
  const unsafe = [executable, ...args].find(argument =>
    /[\r\n%"^]/u.test(argument) || (!/[ \t]/u.test(argument) && /[&|<>()]/u.test(argument)))
  if (unsafe !== undefined) {
    throw new Error(`harness: "${executable}" is a batch file and cannot receive an argument with a quote, percent sign, caret, line break or unquoted shell operator`)
  }
  // `call` keeps `cmd /c` from removing the quotes around a path with spaces.
  return [environment(at, 'COMSPEC') ?? 'cmd.exe', '/d', '/c', 'call', executable, ...args]
}

/**
 * The argv that starts a named or resolved program on this computer.
 * @param command - executable name or path.
 * @param args - arguments for the program.
 * @param at - platform facts; this process by default.
 * @returns argv whose first element can be spawned; the command unchanged when it is not found.
 */
export function hostArgv(
  command: string,
  args: readonly string[],
  at: HarnessPlatform = { platform: process.platform, env: process.env, home: homedir() },
): string[] {
  return launchArgv(findExecutable([command], at) ?? command, args, at)
}
