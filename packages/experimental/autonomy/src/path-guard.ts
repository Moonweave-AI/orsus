/**
 * Which files a tool call may read or change without a person: secrets, protected folders, startup files, and system folders.
 * @module @moonweaveai/orsus-experimental-autonomy/path-guard
 */

import { basename, posix, resolve, win32 } from 'node:path'
import { isWithinRoots } from './classifier.ts'
import type { RiskImpactScope, RiskTier } from './risk-policy.ts'

const PROTECTED_WRITE_SEGMENTS: ReadonlySet<string> = new Set([
  '.git', '.orsus', '.agents', '.claude', '.codex',
])

const CREDENTIAL_SEGMENTS: ReadonlySet<string> = new Set([
  '.ssh', '.aws', '.gnupg', '.kube', '.secrets', 'keychains', '.azure', '.password-store',
])

const CREDENTIAL_BASENAMES: ReadonlySet<string> = new Set([
  '.env', 'id_rsa', 'id_ed25519', 'id_ecdsa', 'id_dsa',
  'authorized_keys', '.npmrc', '.netrc', '.pypirc',
  'credentials', 'credentials.json', 'shadow', 'master.passwd',
  '.envrc', '.git-credentials', '.vault-token', '.pgpass', '.my.cnf', '.htpasswd', 'login data', 'cookies.sqlite',
  'application_default_credentials.json', '.zsh_history', '.bash_history', '.python_history', '.node_repl_history', '.psql_history', '.mysql_history', 'consolehost_history.txt',
])

/** Parts of a path, as "/part/", whose files hold sign-in data. */
const CREDENTIAL_DIRECTORIES: readonly string[] = ['/.config/gh/', '/.config/gcloud/', '/.local/share/keyrings/', '/appdata/roaming/microsoft/credentials/', '/appdata/local/microsoft/credentials/', '/appdata/roaming/microsoft/protect/']

/** Example files that carry the name of a secret file and no secret. */
const EXAMPLE_ENV = /^\.env\.(?:example|sample|template|dist|defaults)$/u

/** Files that a shell or Git reads by itself, so a line in them runs later without a question. */
const STARTUP_BASENAMES: ReadonlySet<string> = new Set([
  '.zshrc', '.zshenv', '.zprofile', '.zlogin', '.zlogout', '.bashrc', '.bash_profile', '.bash_login', '.bash_logout', '.profile',
  'config.fish', 'profile.ps1', 'microsoft.powershell_profile.ps1', '.gitconfig', '.xprofile', '.xinitrc',
])

/** Parts of a path, as "/part/", whose programs start by themselves. */
const STARTUP_DIRECTORIES: readonly string[] = [
  '/launchagents/', '/launchdaemons/', '/.config/autostart/', '/.config/systemd/', '/.config/fish/', '/.config/git/',
  '/start menu/programs/startup/', '/.bashrc.d/', '/.oh-my-zsh/', '/crontabs/',
]

/** Directories of the operating system and of installed programs. */
const SYSTEM_DIRECTORIES: readonly string[] = [
  '/etc', '/private/etc', '/bin', '/sbin', '/usr/bin', '/usr/sbin', '/usr/lib', '/usr/local/bin', '/usr/local/sbin', '/opt/homebrew/bin',
  '/boot', '/lib', '/lib64', '/dev', '/proc', '/sys', '/system', '/library', '/applications', '/var/spool/cron',
  'c:/windows', 'c:/program files', 'c:/program files (x86)', 'c:/programdata',
]

/** Files under `/dev` that a command writes to without changing anything. */
const HARMLESS_DEVICES: ReadonlySet<string> = new Set(['/dev/null', '/dev/stdout', '/dev/stderr', '/dev/tty'])

/** Whether a path outside the workspace holds something that the system runs by itself. */
function isStartupOrSystemPath(lowerPath: string, lowerBase: string, isHomeRelative: boolean): boolean {
  if (HARMLESS_DEVICES.has(lowerPath)) return false
  const inside = `${lowerPath}/`
  return STARTUP_BASENAMES.has(lowerBase)
    || STARTUP_DIRECTORIES.some(part => inside.includes(part))
    || (!isHomeRelative && SYSTEM_DIRECTORIES.some(directory => inside.startsWith(`${directory}/`)))
}

const CREDENTIAL_EXTENSIONS: readonly string[] = ['.pem', '.key', '.p12', '.pfx', '.kdbx', '.keychain', '.keychain-db']

const MODERATE_CONFIG_BASENAMES: ReadonlySet<string> = new Set([
  'package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lock', 'bun.lockb',
  'cargo.lock', 'poetry.lock', 'uv.lock', 'dockerfile',
  'docker-compose.yml', 'docker-compose.yaml', '.gitlab-ci.yml',
  'jenkinsfile', 'cordis.yml', 'cordis.patch.yml',
])

const LOCAL_HOSTNAMES: ReadonlySet<string> = new Set([
  'localhost', '127.0.0.1', '[::1]', '::1', '0.0.0.0',
])

const DRIVE_PATH = /^[A-Za-z]:\//u

/**
 * Whether a path lies inside one of the roots. A path with a drive letter is absolute on every system.
 * @param roots - absolute permitted directories.
 * @param path - path as written.
 * @returns true when the path is a root or below one.
 */
export function insideRoots(roots: readonly string[], path: string): boolean {
  const written = path.replaceAll('\\', '/')
  if (process.platform === 'win32' || !DRIVE_PATH.test(written)) return isWithinRoots(roots, path)
  return roots.some((root) => {
    if (!DRIVE_PATH.test(root.replaceAll('\\', '/'))) return false
    const inside = win32.relative(root, written)
    return !inside.startsWith('..') && !win32.isAbsolute(inside)
  })
}

const SECRET_NAMES: readonly string[] = [...CREDENTIAL_SEGMENTS, ...CREDENTIAL_BASENAMES, '.env.local', '.env.production']

/** Most wildcards of one name that are compared with the names of secret files. */
const MAX_WILDCARDS = 6

/** Whether one part of a path is a pattern such as `.en?` or `id_*` that the shell completes to one of the names. */
function mayName(part: string, names: readonly string[]): boolean {
  if (!/[*?[{]/u.test(part) || !/^(?:\.|id_)/u.test(part)) return false
  // Many patterns in one name take too long to compare, and such a name may be anything.
  if ((part.replace(/\*+/gu, '*').match(/[*{,]/gu)?.length ?? 0) > MAX_WILDCARDS) return true
  const source = part.replace(/\*+/gu, '*').replace(/[\\^$+.()|]/gu, String.raw`\$&`).replaceAll('*', '.*').replaceAll('?', '.')
    .replace(/\{([^{}]*)\}/gu, (_whole, choices: string) => `(?:${choices.replaceAll(',', '|')})`).replace(/\[!/gu, '[^')
  try {
    const pattern = new RegExp(`^${source}$`, 'u')
    return names.some(name => pattern.test(name))
  } catch (_error: unknown) {
    // A pattern this reader cannot follow may name anything.
    return true
  }
}

/** Normalize a path to forward-slash POSIX segments while preserving home prefixes. */
function normalizePathForGuard(rawPath: string, writeRoots: readonly string[]): {
  readonly normalized: string
  readonly segments: readonly string[]
  readonly base: string
  readonly isHomeRelative: boolean
} {
  const trimmed = rawPath.trim().replace(/^['"]|['"]$/gu, '')
  const posixRaw = trimmed.replaceAll('\\', '/')
  const isHomeRelative = posixRaw === '~' || posixRaw.startsWith('~/')
    || posixRaw.startsWith('$HOME/') || posixRaw.startsWith('${HOME}/')
  let normalized: string
  if (isHomeRelative) {
    const stripped = posixRaw.replace(/^(?:~|\$HOME|\$\{HOME\})/u, '')
    normalized = posix.normalize(`/${stripped}`)
  } else if (posixRaw.startsWith('/') || /^[a-zA-Z]:\//u.test(posixRaw)) {
    normalized = posix.normalize(posixRaw)
  } else if (writeRoots[0] !== undefined) {
    normalized = resolve(writeRoots[0], trimmed).replaceAll('\\', '/')
  } else {
    normalized = posix.normalize(posixRaw)
  }
  const segments = normalized.split('/').filter(seg => seg.length > 0 && seg !== '.')
  const base = basename(normalized)
  return { normalized, segments, base, isHomeRelative }
}

/** Result of checking one file path against protected guardrails and moderate config patterns. */
export interface PathGuardVerdict {
  readonly tier: RiskTier
  readonly impactScope: RiskImpactScope
  readonly rule: string
  readonly reason: string
  readonly zhReason: string
  readonly protectedPath?: string
}

/**
 * Check a file path against protected guardrail paths (credentials, `.git/`, `.orsus/`,
 * `.agents/`, `.claude/`, `.codex/`, `.env*`, SSH/AWS/GPG/keychain) and moderate config/lockfiles.
 * @param rawPath - raw path argument from a file tool or shell token.
 * @param writeRoots - permitted workspace roots.
 * @param operation - whether the operation reads or mutates the path.
 * @returns a guard verdict when the path is protected, external, or a moderate config file; otherwise undefined.
 */
export function inspectPathGuardrail(
  rawPath: string,
  writeRoots: readonly string[],
  operation: 'read' | 'write',
): PathGuardVerdict | undefined {
  const { normalized, segments, base, isHomeRelative } = normalizePathForGuard(rawPath, writeRoots)
  const lowerBase = base.toLowerCase()
  const lowerNormalized = normalized.toLowerCase()
  const lowerSegments = segments.map(seg => seg.toLowerCase())

  // 1. Credentials & secret material: Tier 3 on BOTH read and write!
  const isEnvSecret = lowerBase === '.env' || (lowerBase.startsWith('.env.') && !EXAMPLE_ENV.test(lowerBase))
  const isCredentialBase = CREDENTIAL_BASENAMES.has(lowerBase)
    || CREDENTIAL_EXTENSIONS.some(ext => lowerBase.endsWith(ext))
  const isCredentialSegment = lowerSegments.some(seg => CREDENTIAL_SEGMENTS.has(seg))
  const isGitConfig = lowerNormalized.endsWith('/.git/config') || lowerNormalized === '.git/config'
  // The environment and the memory of a running program.
  const isProcessState = /^\/proc\/[^/]+\/(?:environ|mem|cmdline)$/u.test(lowerNormalized)
  const isDockerAuth = lowerNormalized.endsWith('/.docker/config.json')
  const inCredentialDirectory = CREDENTIAL_DIRECTORIES.some(part => `${lowerNormalized}/`.includes(part))

  if (isEnvSecret || isCredentialBase || isCredentialSegment || isGitConfig || isProcessState || isDockerAuth || inCredentialDirectory
    || lowerSegments.some(part => mayName(part, SECRET_NAMES))) {
    return {
      tier: 3,
      impactScope: 'credentials',
      rule: 'tier3:protected-credential-path',
      reason: `Opens '${rawPath}', which holds passwords or keys.`,
      zhReason: `访问受保护的凭据或敏感路径「${rawPath}」需要人工确认。`,
      protectedPath: rawPath,
    }
  }

  // 2. Protected repository/agent guardrail directories on write/edit/delete: Tier 3 even inside workspace!
  if (operation === 'write') {
    const matchedGuard = lowerSegments.find(seg => PROTECTED_WRITE_SEGMENTS.has(seg) || mayName(seg, [...PROTECTED_WRITE_SEGMENTS]))
    if (matchedGuard !== undefined) {
      return {
        tier: 3,
        impactScope: 'protected-path',
        rule: `tier3:protected-dir:${matchedGuard}`,
        reason: `Changes the protected folder '${matchedGuard}' ('${rawPath}').`,
        zhReason: `修改受保护目录「${matchedGuard}」（${rawPath}）需要人工确认。`,
        protectedPath: rawPath,
      }
    }

    // 3. Outside workspace roots: Tier 3!
    if (isHomeRelative || !insideRoots(writeRoots, rawPath)) {
      if (isStartupOrSystemPath(lowerNormalized, lowerBase, isHomeRelative)) {
        return {
          tier: 3,
          impactScope: 'protected-path',
          rule: 'tier3:startup-or-system-path',
          reason: `Changes '${rawPath}', which the system or a shell runs by itself.`,
          zhReason: `「${rawPath}」会被系统或终端自动运行，修改它需要人工确认。`,
          protectedPath: rawPath,
        }
      }
      return {
        tier: 3,
        impactScope: 'external-file',
        rule: 'tier3:outside-workspace',
        reason: `Writes outside the workspace ('${rawPath}').`,
        zhReason: `在工作区外部写入文件（${rawPath}）需要人工确认。`,
        protectedPath: rawPath,
      }
    }

    // 4. CI / lockfile / build config files inside workspace: Tier 2!
    const isCiWorkflow = lowerNormalized.includes('/.github/workflows/') || lowerNormalized.startsWith('.github/workflows/')
    if (isCiWorkflow || MODERATE_CONFIG_BASENAMES.has(lowerBase)) {
      return {
        tier: 2,
        impactScope: 'config-mutation',
        rule: 'tier2:config-or-lockfile',
        reason: `Modifying CI workflow, lockfile, or harness configuration ('${rawPath}') requires review.`,
        zhReason: `修改 CI、锁文件或配置文件（${rawPath}）需要审核确认。`,
      }
    }
  }

  return undefined
}

/**
 * Check whether a URL targets this computer, a cloud metadata address, or a private network.
 * @param rawUrl - address as written.
 * @returns the kind of address, with its host when it has one.
 */
export function classifyUrl(rawUrl: string): {
  readonly kind: 'public' | 'local' | 'metadata-or-private' | 'invalid'
  readonly host?: string
} {
  const trimmed = rawUrl.trim()
  if (/^file:/iu.test(trimmed)) return { kind: 'metadata-or-private', host: 'file' }
  if (!/^https?:\/\//iu.test(trimmed)) return { kind: 'invalid' }
  try {
    const parsed = new URL(trimmed)
    const host = parsed.hostname.toLowerCase()
    if (LOCAL_HOSTNAMES.has(host)) return { kind: 'local', host }
    if (
      host === '169.254.169.254'
      || host === 'metadata.google.internal'
      || host === 'metadata.azure.com'
      || /^169\.254\./u.test(host)
      || /^10\./u.test(host)
      || /^192\.168\./u.test(host)
      || /^172\.(?:1[6-9]|2\d|3[01])\./u.test(host)
      || host.endsWith('.internal')
      || host.endsWith('.local')
    ) {
      return { kind: 'metadata-or-private', host }
    }
    return { kind: 'public', host }
  } catch (_error: unknown) {
    // Unparseable URL strings are treated conservatively by callers.
    return { kind: 'invalid' }
  }
}
