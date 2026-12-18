/** Build and launch the unpackaged Electron shell against the current workspace. */

import { spawn, execFileSync } from 'node:child_process'
import {
  chmodSync,
  constants as fsConstants,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import yaml from 'js-yaml'
import { DESKTOP_HOST_PROTOCOL_VERSION } from '../src/host-protocol.ts'
import type { DesktopRelease } from '../src/release.ts'
import { developmentRuntimeDirectory, resolveDesktopBuildTarget } from './desktop-build-paths.mjs'
import { prepareDevelopmentProject } from './development-project.ts'
import { prepareDevelopmentApp, resolveDevelopmentLocations, type DevelopmentLocations } from './development-app.ts'
import { preparePrimaryRuntime } from './prepare-primary-runtime.ts'

const APP_ROOT = resolve(import.meta.dirname, '..')
const REPOSITORY_ROOT = resolve(APP_ROOT, '..', '..')
const BUILD_ROOT = join(APP_ROOT, '.desktop-build')
const DEVELOPMENT_ROOT = join(BUILD_ROOT, 'development')
const ORG_PROFILE_PACKAGE = '@moonweaveai/orsus-experimental-org-system-profile'
const STAGE2_DOMAIN_PACK_DIRS = [
  'pack-ai-research',
  'pack-algorithms',
  'pack-build',
  'pack-design',
  'pack-finance',
  'pack-hardware',
  'pack-life',
  'pack-science',
  'pack-systems',
] as const
const REQUIRED_DEV_BUNDLES = [
  '@moonweaveai/orsus-base',
  '@moonweaveai/orsus-web-app',
  ORG_PROFILE_PACKAGE,
] as const
const PROFILE_PATCH_TEMPLATE = `# Your patch layer for this dsh profile, applied after every bundle layer:
# a top-level YAML array of loader patch entries (id-targeted config
# overrides, disables, and insert lists; \`!!js\` expressions allowed).
[]
`
const PROFILE_PNPM_WORKSPACE = `packages:
  - .

nodeLinker: hoisted
autoInstallPeers: false
`

interface PackageManifest {
  readonly version?: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function ensureOrgProfileSymlink(orgProfileDir: string, linkPath: string): void {
  const expectedTarget = realpathSync(orgProfileDir)
  let stat: ReturnType<typeof lstatSync> | undefined
  try {
    stat = lstatSync(linkPath)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  if (stat !== undefined) {
    if (stat.isSymbolicLink()) {
      let currentTarget: string | undefined
      try {
        currentTarget = realpathSync(linkPath)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      }
      if (currentTarget === expectedTarget) return
      unlinkSync(linkPath)
    } else if (stat.isDirectory()) {
      rmSync(linkPath, { recursive: true })
    } else {
      unlinkSync(linkPath)
    }
  }
  symlinkSync(orgProfileDir, linkPath, process.platform === 'win32' ? 'junction' : 'dir')
}

/** Options for {@link convergeDevelopmentHome}. */
export interface DevelopmentHomeConvergenceOptions {
  /** Current monorepo checkout or worktree root. */
  readonly repositoryRoot: string
  /** Operating-system home directory; defaults to `os.homedir()`. */
  readonly osHomeDir?: string
  /** Optional explicit historical home list overriding automatic candidate discovery (tests). */
  readonly candidateHomes?: readonly string[]
}

/** Summary returned by {@link convergeDevelopmentHome}. */
export interface DevelopmentHomeConvergenceResult {
  /** Relative paths copied under `sessions/`. */
  readonly copiedSessions: readonly string[]
  /** Relative paths copied under `attachments/`. */
  readonly copiedAttachments: readonly string[]
  /** Filenames copied under `storages/*.json`. */
  readonly copiedStorageJson: readonly string[]
  /** Credential keys added to `.credentials.yaml` (`records:<k>` or `refs:<k>`). */
  readonly mergedCredentialKeys: readonly string[]
  /** Path of the `.credentials.yaml.bak` backup written before merging, when created. */
  readonly credentialsBackupPath?: string
}

const IGNORED_CONVERGENCE_FILES = new Set(['.DS_Store', 'Thumbs.db', 'lock'])

/**
 * Discover candidate historical homes for a development checkout: the parent main-repo
 * checkout's development home (when running inside `.worktrees/<name>`), followed by
 * `~/.orsus`, `~/.dsh`, and `~/.cantilune`.
 * @param repositoryRoot - Current monorepo or worktree root path.
 * @param osHomeDir - Operating-system home directory; defaults to `os.homedir()`.
 * @returns Deduplicated existing historical home directories in priority order.
 */
export function detectHistoricalDevelopmentHomes(
  repositoryRoot: string,
  osHomeDir: string = homedir(),
): string[] {
  const resolvedRepo = resolve(repositoryRoot)
  const rawCandidates: string[] = []
  const parentDir = dirname(resolvedRepo)
  if (basename(parentDir) === '.worktrees') {
    const mainRepoRoot = dirname(parentDir)
    rawCandidates.push(join(mainRepoRoot, 'apps', 'desktop', '.desktop-build', 'development', 'home'))
  }
  rawCandidates.push(
    join(osHomeDir, '.orsus'),
    join(osHomeDir, '.dsh'),
    join(osHomeDir, '.cantilune'),
  )
  const seen = new Set<string>()
  const existing: string[] = []
  for (const candidate of rawCandidates) {
    const normalized = resolve(candidate)
    if (seen.has(normalized)) continue
    seen.add(normalized)
    try {
      if (lstatSync(normalized).isDirectory()) existing.push(normalized)
    } catch (_error) {
      // Missing or inaccessible historical home directory is skipped.
    }
  }
  return existing
}

function copyTreeMissingFiles(
  sourceDir: string,
  destDir: string,
  relPrefix: string,
  remainingDepth: number,
  copied: string[],
): void {
  let entries
  try {
    entries = readdirSync(sourceDir, { withFileTypes: true })
  } catch (_error) {
    // Missing source subtree requires no copy.
    return
  }
  for (const entry of entries) {
    if (IGNORED_CONVERGENCE_FILES.has(entry.name) || entry.isSymbolicLink()) continue
    const sourcePath = join(sourceDir, entry.name)
    const destPath = join(destDir, entry.name)
    const relPath = relPrefix === '' ? entry.name : `${relPrefix}/${entry.name}`
    if (entry.isDirectory()) {
      if (remainingDepth > 0) {
        copyTreeMissingFiles(sourcePath, destPath, relPath, remainingDepth - 1, copied)
      }
      continue
    }
    if (!entry.isFile() || existsSync(destPath)) continue
    mkdirSync(dirname(destPath), { recursive: true })
    try {
      copyFileSync(sourcePath, destPath, fsConstants.COPYFILE_EXCL)
      copied.push(relPath)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
  }
}

function copyMissingLegacyStorageJson(sourceHome: string, targetHome: string, copied: string[]): void {
  const sourceStorages = join(sourceHome, 'storages')
  const targetStorages = join(targetHome, 'storages')
  let entries
  try {
    entries = readdirSync(sourceStorages, { withFileTypes: true })
  } catch (_error) {
    // Missing legacy storages directory requires no copy.
    return
  }
  for (const entry of entries) {
    if (!entry.isFile() || entry.name.startsWith('.') || !entry.name.endsWith('.json')) continue
    const sourcePath = join(sourceStorages, entry.name)
    const destPath = join(targetStorages, entry.name)
    if (existsSync(destPath)) continue
    mkdirSync(targetStorages, { recursive: true })
    try {
      copyFileSync(sourcePath, destPath, fsConstants.COPYFILE_EXCL)
      copied.push(entry.name)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
  }
}

function writeSecretFileAtomically(filePath: string, content: string): void {
  const tempPath = `${filePath}.tmp-${String(process.pid)}-${String(Date.now())}`
  try {
    writeFileSync(tempPath, content, { encoding: 'utf8', mode: 0o600 })
    if (process.platform !== 'win32') chmodSync(tempPath, 0o600)
    renameSync(tempPath, filePath)
  } catch (error) {
    rmSync(tempPath, { force: true })
    throw error
  }
}

function mergeCredentialsYaml(
  sourcePath: string,
  targetPath: string,
  mergedKeys: string[],
): string | undefined {
  if (!existsSync(sourcePath)) return undefined
  let sourceDoc: unknown
  try {
    sourceDoc = yaml.load(readFileSync(sourcePath, 'utf8'))
  } catch (_parseError) {
    // Malformed historical credentials file is skipped without touching the target.
    return undefined
  }
  if (!isRecord(sourceDoc)) return undefined

  if (!existsSync(targetPath)) {
    mkdirSync(dirname(targetPath), { recursive: true })
    copyFileSync(sourcePath, targetPath)
    if (process.platform !== 'win32') chmodSync(targetPath, 0o600)
    if (isRecord(sourceDoc['records'])) {
      for (const key of Object.keys(sourceDoc['records'])) mergedKeys.push(`records:${key}`)
    }
    if (isRecord(sourceDoc['refs'])) {
      for (const key of Object.keys(sourceDoc['refs'])) mergedKeys.push(`refs:${key}`)
    }
    return undefined
  }

  let targetDoc: unknown
  try {
    targetDoc = yaml.load(readFileSync(targetPath, 'utf8'))
  } catch (_parseError) {
    // Never overwrite an unreadable existing credentials file.
    return undefined
  }
  if (!isRecord(targetDoc)) return undefined

  const nextDoc: Record<string, unknown> = { ...targetDoc }
  const addedKeys: string[] = []
  for (const section of ['records', 'refs'] as const) {
    const sourceSection = sourceDoc[section]
    if (!isRecord(sourceSection)) continue
    const existingSection = isRecord(nextDoc[section]) ? { ...nextDoc[section] } : {}
    let sectionChanged = false
    for (const [key, value] of Object.entries(sourceSection)) {
      if (Object.hasOwn(existingSection, key)) continue
      existingSection[key] = value
      addedKeys.push(`${section}:${key}`)
      sectionChanged = true
    }
    if (sectionChanged) nextDoc[section] = existingSection
  }
  if (addedKeys.length === 0) return undefined

  const backupPath = `${targetPath}.bak`
  if (!existsSync(backupPath)) {
    copyFileSync(targetPath, backupPath)
    if (process.platform !== 'win32') chmodSync(backupPath, 0o600)
  }
  const serialized = yaml.dump(nextDoc, { lineWidth: -1, noRefs: true })
  writeSecretFileAtomically(targetPath, serialized)
  mergedKeys.push(...addedKeys)
  return backupPath
}

function aliasRescopedCredentialRefs(targetPath: string, mergedKeys: string[]): string | undefined {
  if (!existsSync(targetPath)) return undefined
  let targetDoc: unknown
  try {
    targetDoc = yaml.load(readFileSync(targetPath, 'utf8'))
  } catch (_parseError) {
    return undefined
  }
  if (!isRecord(targetDoc) || !isRecord(targetDoc['refs'])) return undefined
  const nextRefs: Record<string, unknown> = { ...targetDoc['refs'] }
  const nextRecords: Record<string, unknown> = isRecord(targetDoc['records']) ? { ...targetDoc['records'] } : {}
  const addedKeys: string[] = []

  if (!Object.hasOwn(nextRefs, 'ORSUS_API_KEY') && Object.hasOwn(nextRefs, 'CANTILUNE_API_KEY')) {
    nextRefs['ORSUS_API_KEY'] = nextRefs['CANTILUNE_API_KEY']
    addedKeys.push('refs:ORSUS_API_KEY')
  }

  const identityRecord = nextRecords['orsus-account-platform/identity'] ?? nextRecords['cantilune-account-platform/identity']
  const identityPayload = isRecord(identityRecord) && isRecord(identityRecord['payload']) ? identityRecord['payload'] : undefined
  const legacyOwnerId = typeof identityPayload?.['legacyOwnerId'] === 'string' && identityPayload['legacyOwnerId'].length > 0
    ? identityPayload['legacyOwnerId']
    : undefined
  if (legacyOwnerId !== undefined) {
    const uidHex = `u${Buffer.from(legacyOwnerId, 'utf8').toString('hex')}`
    for (const [refName, value] of Object.entries(nextRefs)) {
      if (typeof value !== 'string' || value.length === 0) continue
      const principalKey = `principal-ref/${uidHex}--${Buffer.from(refName, 'utf8').toString('hex')}`
      if (Object.hasOwn(nextRecords, principalKey)) continue
      nextRecords[principalKey] = {
        kind: 'grant',
        payload: { ref: refName, value },
      }
      addedKeys.push(`records:${principalKey}`)
    }
  }

  if (addedKeys.length === 0) return undefined
  const backupPath = `${targetPath}.bak`
  if (!existsSync(backupPath)) {
    copyFileSync(targetPath, backupPath)
    if (process.platform !== 'win32') chmodSync(backupPath, 0o600)
  }
  const nextDoc: Record<string, unknown> = {
    ...targetDoc,
    records: nextRecords,
    refs: nextRefs,
  }
  writeSecretFileAtomically(targetPath, yaml.dump(nextDoc, { lineWidth: -1, noRefs: true }))
  mergedKeys.push(...addedKeys)
  return backupPath
}

/**
 * Non-destructively converge missing sessions, attachments, legacy `storages/*.json` dumps,
 * and missing `.credentials.yaml` provider entries from historical homes into `targetHome`.
 * Existing files and tokens in `targetHome` are never overwritten, `.credentials.yaml.bak` is
 * written before modifying existing credentials, and repeated calls are idempotent.
 * @param targetHome - Development Harness home (`ORSUS_HOME`) being prepared.
 * @param options - Repository root and optional OS/candidate home overrides.
 * @returns Summary of newly copied artifacts and merged credential keys.
 */
export function convergeDevelopmentHome(
  targetHome: string,
  options: DevelopmentHomeConvergenceOptions,
): DevelopmentHomeConvergenceResult {
  const resolvedTarget = resolve(targetHome)
  mkdirSync(resolvedTarget, { recursive: true })
  const candidates = options.candidateHomes !== undefined
    ? options.candidateHomes.map(candidate => resolve(candidate))
    : detectHistoricalDevelopmentHomes(options.repositoryRoot, options.osHomeDir)

  const copiedSessions: string[] = []
  const copiedAttachments: string[] = []
  const copiedStorageJson: string[] = []
  const mergedCredentialKeys: string[] = []
  let credentialsBackupPath: string | undefined

  for (const sourceHome of candidates) {
    if (sourceHome === resolvedTarget) continue
    try {
      if (!lstatSync(sourceHome).isDirectory()) continue
    } catch (_error) {
      // Skip absent candidate directory.
      continue
    }
    copyTreeMissingFiles(join(sourceHome, 'sessions'), join(resolvedTarget, 'sessions'), '', 6, copiedSessions)
    copyTreeMissingFiles(join(sourceHome, 'attachments'), join(resolvedTarget, 'attachments'), '', 6, copiedAttachments)
    copyMissingLegacyStorageJson(sourceHome, resolvedTarget, copiedStorageJson)
    const backup = mergeCredentialsYaml(
      join(sourceHome, '.credentials.yaml'),
      join(resolvedTarget, '.credentials.yaml'),
      mergedCredentialKeys,
    )
    if (backup !== undefined) credentialsBackupPath ??= backup
  }

  const aliasBackup = aliasRescopedCredentialRefs(join(resolvedTarget, '.credentials.yaml'), mergedCredentialKeys)
  if (aliasBackup !== undefined) credentialsBackupPath ??= aliasBackup

  return {
    copiedSessions,
    copiedAttachments,
    copiedStorageJson,
    mergedCredentialKeys,
    ...(credentialsBackupPath === undefined ? {} : { credentialsBackupPath }),
  }
}

/**
 * Prepare the development home. Only the standard instance imports historical files and credentials.
 * @param directory - Standard development directory for this checkout.
 * @param environment - Harness and Electron storage overrides.
 * @param options - Sources for the standard instance.
 * @returns Resolved development instance directories.
 */
export function prepareDevelopmentLocations(
  directory: string,
  environment: NodeJS.ProcessEnv,
  options: DevelopmentHomeConvergenceOptions,
): DevelopmentLocations {
  const locations = resolveDevelopmentLocations(directory, environment)
  if (locations.isolated) mkdirSync(locations.home, { recursive: true, mode: 0o700 })
  else convergeDevelopmentHome(locations.home, options)
  return locations
}

/**
 * Wire the workspace's experimental org-system profile into the development desktop profile.
 * Preserves existing user-added bundles, `cordis.patch.yml`, and `pnpm-workspace.yaml`.
 * @param home - Development Harness home (`ORSUS_HOME`).
 * @param repositoryRoot - Monorepo root holding `packages/experimental/org-system-profile`.
 */
export function ensureDevelopmentOrgProfile(home: string, repositoryRoot: string): void {
  const orgProfileDir = resolve(repositoryRoot, 'packages', 'experimental', 'org-system-profile')
  if (!existsSync(orgProfileDir)) return
  const profileDir = join(home, 'profiles', 'desktop')
  mkdirSync(join(profileDir, 'node_modules', '@moonweaveai'), { recursive: true })
  ensureOrgProfileSymlink(orgProfileDir, join(profileDir, 'node_modules', '@moonweaveai', 'orsus-experimental-org-system-profile'))

  const manifestPath = join(profileDir, 'package.json')
  let manifest: Record<string, unknown>
  if (existsSync(manifestPath)) {
    const parsed: unknown = JSON.parse(readFileSync(manifestPath, 'utf8'))
    if (!isRecord(parsed)) {
      throw new Error(`desktop development: ${manifestPath} must contain a JSON object`)
    }
    manifest = { ...parsed }
  } else {
    manifest = { name: 'dsh-profile-desktop', private: true }
  }
  const normalizeBundleName = (name: string): string => (
    name === '@moonweaveai/dsh'
      ? '@moonweaveai/orsus'
      : name.startsWith('@moonweaveai/dsh-')
        ? `@moonweaveai/orsus-${name.slice('@moonweaveai/dsh-'.length)}`
        : name
  )
  const existingDeps = isRecord(manifest.dependencies) ? manifest.dependencies : {}
  const linkedDeps: Record<string, unknown> = {}
  for (const [dep, spec] of Object.entries(existingDeps)) {
    const canonical = normalizeBundleName(dep)
    if (canonical !== dep && (canonical === ORG_PROFILE_PACKAGE || STAGE2_DOMAIN_PACK_DIRS.some(d => canonical === `@moonweaveai/orsus-experimental-${d}`))) {
      continue
    }
    linkedDeps[dep] = spec
  }
  linkedDeps[ORG_PROFILE_PACKAGE] = `link:${orgProfileDir}`
  for (const dirName of STAGE2_DOMAIN_PACK_DIRS) {
    const packDir = resolve(repositoryRoot, 'packages', 'experimental', dirName)
    if (!existsSync(packDir)) continue
    const pkgName = `@moonweaveai/orsus-experimental-${dirName}`
    ensureOrgProfileSymlink(packDir, join(profileDir, 'node_modules', '@moonweaveai', `orsus-experimental-${dirName}`))
    linkedDeps[pkgName] = `link:${packDir}`
  }
  manifest.dependencies = linkedDeps
  const existingOrsus = isRecord(manifest.orsus) ? manifest.orsus : isRecord(manifest.dsh) ? manifest.dsh : {}
  const existingProfile = isRecord(existingOrsus.profile) ? existingOrsus.profile : {}
  const existingBundles = Array.isArray(existingProfile.bundles)
    ? existingProfile.bundles.filter((entry): entry is string => typeof entry === 'string')
    : []
  const seenBundles = new Set<string>()
  const bundles: string[] = []
  for (const raw of [...existingBundles, ...REQUIRED_DEV_BUNDLES]) {
    const normalized = normalizeBundleName(raw)
    if (seenBundles.has(normalized)) continue
    seenBundles.add(normalized)
    bundles.push(normalized)
  }
  delete manifest.dsh
  manifest.orsus = {
    ...existingOrsus,
    profile: { ...existingProfile, bundles },
  }
  writeFileSync(manifestPath, `${JSON.stringify(manifest, undefined, 2)}\n`)

  const workspacePath = join(profileDir, 'pnpm-workspace.yaml')
  if (!existsSync(workspacePath)) writeFileSync(workspacePath, PROFILE_PNPM_WORKSPACE)
  const patchPath = join(profileDir, 'cordis.patch.yml')
  if (!existsSync(patchPath)) writeFileSync(patchPath, PROFILE_PATCH_TEMPLATE)
}

function packageVersion(path: string, subject: string): string {
  const manifest = JSON.parse(readFileSync(path, 'utf8')) as PackageManifest
  if (typeof manifest.version !== 'string') throw new Error(`desktop development: ${subject} has no version`)
  return manifest.version
}

function debugPort(name: string, fallback: number): number {
  const value = process.env[name]
  if (value === undefined || value === '') return fallback
  const port = Number(value)
  if (!Number.isSafeInteger(port) || port < 1 || port > 65_535) {
    throw new Error(`desktop development: ${name} must be an integer from 1 through 65535`)
  }
  return port
}

async function run(command: string, args: readonly string[], cwd: string, environment = process.env): Promise<void> {
  await new Promise<void>((resolvePromise, reject) => {
    const child = spawn(command, args, { cwd, env: environment, stdio: 'inherit' })
    const forward = (signal: NodeJS.Signals): void => {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill(signal)
      }
    }
    const onSigint = (): void => { forward('SIGINT') }
    const onSigterm = (): void => { forward('SIGTERM') }
    const detach = (): void => {
      process.off('SIGINT', onSigint)
      process.off('SIGTERM', onSigterm)
    }
    process.on('SIGINT', onSigint)
    process.on('SIGTERM', onSigterm)
    child.once('error', (error) => {
      detach()
      reject(error)
    })
    child.once('exit', (code, signal) => {
      detach()
      if (code === 0) resolvePromise()
      else reject(new Error(`desktop development: ${args.join(' ')} exited with ${String(code ?? signal)}`))
    })
  })
}

async function runPackageScript(script: string, cwd: string): Promise<void> {
  const packageManager = process.env.npm_execpath
  if (packageManager === undefined || packageManager === '') {
    throw new Error('desktop development: invoke this launcher through pnpm run dev:desktop or start:desktop')
  }
  await run(process.execPath, [packageManager, 'run', script], cwd)
}

async function launchElectron(locations: DevelopmentLocations, projectDir: string): Promise<void> {
  const require = createRequire(import.meta.url)
  const electron: unknown = require('electron')
  if (typeof electron !== 'string') throw new Error('desktop development: electron executable is unavailable')
  const mainPort = debugPort('ORSUS_DESKTOP_MAIN_INSPECT_PORT', 9229)
  const rendererPort = debugPort('ORSUS_DESKTOP_RENDERER_DEBUG_PORT', 9222)
  const hostPort = debugPort('ORSUS_DESKTOP_HOST_INSPECT_PORT', 9230)
  const { home, userData } = locations
  const runtimeDir = resolve(process.env.ORSUS_DESKTOP_ORSUS_DIR ?? projectDir)
  const primaryRuntime = resolve(process.env.ORSUS_DESKTOP_PRIMARY_RUNTIME_DIR ?? developmentRuntimeDirectory())
  const openDevtools = process.env.ORSUS_DESKTOP_OPEN_DEVTOOLS ?? '1'
  const environment: NodeJS.ProcessEnv = {
    ...process.env,
    ORSUS_HOME: home,
    ORSUS_DESKTOP_ORSUS_DIR: runtimeDir,
    ORSUS_DESKTOP_PRIMARY_RUNTIME_DIR: primaryRuntime,
    ORSUS_DESKTOP_HOST_INSPECT_PORT: String(hostPort),
    ORSUS_DESKTOP_OPEN_DEVTOOLS: openDevtools,
    ELECTRON_ENABLE_LOGGING: process.env.ELECTRON_ENABLE_LOGGING ?? '1',
  }
  console.log(`desktop development: ORSUS_HOME=${home}`)
  console.log(`desktop development: userData=${userData}`)
  console.log(`desktop development: inspectors main=${String(mainPort)}, renderer=${String(rendererPort)}, host=${String(hostPort)}`)
  if (process.platform === 'darwin') {
    const executable = prepareDevelopmentApp({ ...locations, electron, appRoot: APP_ROOT, runtimeDir, primaryRuntime,
      mainPort, rendererPort, hostPort, openDevtools })
    await run(executable, [], APP_ROOT, environment)
    return
  }
  await run(electron, [
    `--inspect=127.0.0.1:${String(mainPort)}`,
    `--remote-debugging-port=${String(rendererPort)}`,
    `--user-data-dir=${userData}`,
    APP_ROOT,
  ], APP_ROOT, environment)
}

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { 'skip-build': { type: 'boolean', default: false } } })
  if (!values['skip-build']) {
    await runPackageScript('build:artifacts', REPOSITORY_ROOT)
    await runPackageScript('build', APP_ROOT)
  }
  for (const path of [
    join(APP_ROOT, 'lib', 'main.js'),
    join(REPOSITORY_ROOT, 'apps', 'desktop-host', 'lib', 'index.js'),
  ]) {
    if (!existsSync(path)) throw new Error(`desktop development: missing built artifact ${path}`)
  }
  const version = packageVersion(join(APP_ROOT, 'package.json'), 'desktop package')
  const pnpmVersion = packageVersion(join(APP_ROOT, 'node_modules', 'pnpm', 'package.json'), 'pnpm package')
  const release: DesktopRelease = {
    schemaVersion: 1,
    version,
    hostProtocolVersion: DESKTOP_HOST_PROTOCOL_VERSION,
    nodeVersion: execFileSync(createRequire(import.meta.url)('electron') as string, ['-p', 'process.versions.node'],
      { encoding: 'utf8', env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } }).trim(),
    pnpmVersion,
  }
  const locations = prepareDevelopmentLocations(DEVELOPMENT_ROOT, process.env, { repositoryRoot: REPOSITORY_ROOT })
  const projectDir = join(locations.directory, 'project')
  const targetBuild = resolveDesktopBuildTarget()
  prepareDevelopmentProject({
    projectDir,
    cliDir: join(REPOSITORY_ROOT, 'apps', 'cli'),
    hostDir: join(REPOSITORY_ROOT, 'apps', 'desktop-host'),
    dependencyDir: join(REPOSITORY_ROOT, 'node_modules', '.pnpm', 'node_modules'),
    release,
    target: targetBuild,
  })
  const primaryRuntimeDir = resolve(process.env.ORSUS_DESKTOP_PRIMARY_RUNTIME_DIR ?? developmentRuntimeDirectory())
  const runtimeJsonPath = join(primaryRuntimeDir, 'runtime.json')
  const searxngDir = join(dirname(primaryRuntimeDir), 'searxng')
  const smokeStampPath = join(locations.directory, '.dev-runtime-stamp.json')
  let skipRuntimePrepare = false
  if (values['skip-build'] && existsSync(runtimeJsonPath) && existsSync(searxngDir) && existsSync(smokeStampPath)) {
    try {
      const runtimeStat = lstatSync(runtimeJsonPath)
      const stamp: unknown = JSON.parse(readFileSync(smokeStampPath, 'utf8'))
      if (
        isRecord(stamp)
        && stamp['version'] === version
        && stamp['runtimeJsonMtimeMs'] === Math.trunc(runtimeStat.mtimeMs)
        && stamp['runtimeJsonSize'] === runtimeStat.size
      ) {
        skipRuntimePrepare = true
      }
    } catch (_stampErr) {
      skipRuntimePrepare = false
    }
  }
  if (!skipRuntimePrepare) {
    await preparePrimaryRuntime()
    if (existsSync(runtimeJsonPath)) {
      const runtimeStat = lstatSync(runtimeJsonPath)
      writeFileSync(
        smokeStampPath,
        `${JSON.stringify({ version, runtimeJsonMtimeMs: Math.trunc(runtimeStat.mtimeMs), runtimeJsonSize: runtimeStat.size })}\n`,
      )
    }
  }
  if (process.env.ORSUS_DESKTOP_MINIMAL !== '1') {
    ensureDevelopmentOrgProfile(locations.home, REPOSITORY_ROOT)
  }
  await launchElectron(locations, projectDir)
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === import.meta.filename) {
  await main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error)
    process.exitCode = 1
  })
}
