/**
 * Find a command-line agent on this computer and build the argv that starts it, on POSIX and Windows.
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

/** Versions of Node that nvm installed, newest first; a desktop application does not run the shell hook that picks one. */
function nvmFolders(at: HarnessPlatform): readonly string[] {
  const root = posix.join(environment(at, 'NVM_DIR') ?? posix.join(at.home, '.nvm'), 'versions', 'node')
  const list = at.listDir ?? ((folder: string): readonly string[] => {
    try {
      return readdirSync(folder)
    } catch (_noNvm) {
      return []
    }
  })
  return list(root).toSorted((left, right) => right.localeCompare(left, undefined, { numeric: true }))
    .map(version => posix.join(root, version, 'bin'))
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
  if (at.platform !== 'win32') {
    const system = at.platform === 'darwin'
      ? [path.join(at.home, 'Library', 'pnpm'), '/opt/homebrew/bin', '/usr/local/bin', '/opt/local/bin']
      : [path.join(at.home, '.local/share/pnpm'), path.join(at.home, '.linuxbrew/bin'), '/home/linuxbrew/.linuxbrew/bin', '/usr/local/bin', '/snap/bin']
    return [...own, ...pnpm, ...system, ...nvmFolders(at)]
  }
  const appData = environment(at, 'APPDATA') ?? path.join(at.home, 'AppData', 'Roaming')
  const localAppData = environment(at, 'LOCALAPPDATA') ?? path.join(at.home, 'AppData', 'Local')
  const programFiles = environment(at, 'ProgramFiles') ?? 'C:\\Program Files'
  const nvmSymlink = environment(at, 'NVM_SYMLINK')
  const prefix = npmPrefix(at)
  return [
    ...own, ...pnpm, ...(nvmSymlink === undefined ? [] : [nvmSymlink]), ...(prefix === undefined ? [] : [prefix]),
    path.join(appData, 'fnm', 'aliases', 'default'),
    // Node from a conda base environment keeps npm's global programs beside `node.exe`.
    path.join(at.home, 'miniconda3'), path.join(at.home, 'anaconda3'),
    path.join(appData, 'npm'), path.join(localAppData, 'pnpm'), path.join(localAppData, 'Yarn', 'bin'),
    path.join(localAppData, 'Programs'), path.join(localAppData, 'Programs', 'Antigravity', 'bin'),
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

/**
 * Resolve the first executable among the given names on `PATH` and the usual install folders.
 * @param binaries - executable names or explicit paths, tried in order.
 * @param at - platform facts.
 * @param homeDirs - vendor installer folders under the home directory.
 * @returns the absolute path, or `undefined` when the CLI is not installed.
 */
export function findExecutable(binaries: readonly string[], at: HarnessPlatform, homeDirs?: readonly string[]): string | undefined {
  const windows = at.platform === 'win32'
  const path = windows ? win32 : posix
  const isExecutable = at.isExecutable ?? executableOnDisk(at.platform)
  // On Windows the extension decides what runs; npm installs `.cmd` shims next to extensionless shell scripts.
  const extensions = windows
    ? (environment(at, 'PATHEXT') ?? '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean)
      .map(extension => (extension.startsWith('.') ? extension : `.${extension}`).toLowerCase())
    : ['']
  // Windows allows a quoted `PATH` entry.
  const inherited = (environment(at, 'PATH') ?? '').split(path.delimiter).map(folder => windows ? folder.replace(/^"|"$/gu, '') : folder)
  const folders = [...inherited.filter(Boolean), ...installFolders(at, homeDirs)].filter(folder => !isWindowsFolderInWsl(at, folder))
  for (const binary of binaries) {
    const name = binary.trim()
    if (name === '') continue
    const named = windows && /\.[a-z0-9]{2,4}$/iu.test(name)
    if (name.includes('/') || name.includes('\\')) {
      for (const extension of !windows || named ? [''] : [...extensions, '']) {
        const candidate = `${name}${extension}`
        if (isExecutable(candidate)) return candidate
      }
      continue
    }
    for (const folder of folders) {
      for (const extension of named ? [''] : extensions) {
        const candidate = path.join(folder, `${name}${extension}`)
        if (isExecutable(candidate)) return candidate
      }
    }
  }
  return undefined
}

/**
 * Build the argv that starts an executable. A Windows `.cmd`/`.bat` shim cannot be spawned directly: the program or
 * Node script an npm, pnpm or yarn shim names is started itself, so no shell reads the arguments. Any other batch
 * file goes through `cmd.exe`, refusing an argument `cmd` would read as syntax.
 * @param executable - resolved executable path.
 * @param args - arguments for the program.
 * @param at - platform facts.
 * @returns argv whose first element can be spawned.
 */
export function launchArgv(executable: string, args: readonly string[], at: HarnessPlatform): string[] {
  if (at.platform !== 'win32' || !/\.(?:cmd|bat)$/iu.test(executable)) return [executable, ...args]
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
