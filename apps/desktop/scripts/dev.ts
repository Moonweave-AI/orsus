/** Build and launch the unpackaged Electron shell against the current workspace. */

import { spawn, execFileSync } from 'node:child_process'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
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
    child.once('error', reject)
    child.once('exit', (code, signal) => {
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
  const locations = resolveDevelopmentLocations(DEVELOPMENT_ROOT, process.env)
  const projectDir = join(locations.directory, 'project')
  prepareDevelopmentProject({
    projectDir,
    cliDir: join(REPOSITORY_ROOT, 'apps', 'cli'),
    hostDir: join(REPOSITORY_ROOT, 'apps', 'desktop-host'),
    dependencyDir: join(REPOSITORY_ROOT, 'node_modules', '.pnpm', 'node_modules'),
    release,
    target: resolveDesktopBuildTarget(),
  })
  await preparePrimaryRuntime()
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
