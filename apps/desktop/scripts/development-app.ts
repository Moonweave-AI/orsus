/** macOS development bundle that loads the current workspace through Electron. */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

/** Data directories and generated assets belonging to one development instance. */
export interface DevelopmentLocations {
  readonly directory: string
  readonly home: string
  readonly userData: string
  readonly isolated: boolean
}

/** Workspace and runtime settings captured for Launch Services cold starts. */
export interface DevelopmentAppOptions extends DevelopmentLocations {
  readonly electron: string
  readonly appRoot: string
  readonly runtimeDir: string
  readonly primaryRuntime: string
  readonly mainPort: number
  readonly rendererPort: number
  readonly hostPort: number
  readonly openDevtools: string
}

function quote(value: string): string { return `'${value.replaceAll("'", "'\\''")}'` }

/**
 * Select the canonical or private staging directory before generating any files.
 * @param directory - Canonical development directory for the workspace.
 * @param environment - Optional Harness home and Electron user data overrides.
 * @returns Normalized data paths and the directory that owns their generated assets.
 */
export function resolveDevelopmentLocations(directory: string, environment: NodeJS.ProcessEnv): DevelopmentLocations {
  const root = resolve(directory)
  const defaultHome = join(root, 'home')
  const defaultUserData = join(root, 'electron-user-data')
  const requestedHome = environment.ORSUS_HOME === undefined ? undefined : resolve(environment.ORSUS_HOME)
  const requestedUserData = environment.ORSUS_DESKTOP_USER_DATA_DIR === undefined
    ? undefined
    : resolve(environment.ORSUS_DESKTOP_USER_DATA_DIR)
  const isolated = (requestedHome ?? defaultHome) !== defaultHome || (requestedUserData ?? defaultUserData) !== defaultUserData
  if (!isolated) return { directory: root, home: defaultHome, userData: defaultUserData, isolated }
  const key = createHash('sha256').update(JSON.stringify([requestedHome, requestedUserData])).digest('hex').slice(0, 16)
  const instance = join(root, 'instances', key)
  return {
    directory: instance,
    home: requestedHome ?? join(instance, 'home'),
    userData: requestedUserData ?? join(instance, 'electron-user-data'),
    isolated,
  }
}

/**
 * Prepare a development .app in its staging directory. Only the canonical app registers the orsus URL scheme.
 * @param options - Current workspace, Electron binary, and private development locations.
 * @returns executable used by the supported desktop development launcher.
 */
export function prepareDevelopmentApp(options: DevelopmentAppOptions): string {
  const source = dirname(dirname(dirname(options.electron)))
  const name = options.isolated ? 'Orsus Dev (Isolated)' : 'Orsus Dev'
  const bundle = join(options.directory, `${name}.app`)
  const executable = join(bundle, 'Contents', 'MacOS', 'HarnessDev')
  const stamp = join(bundle, 'Contents', 'Resources', 'orsus-development.json')
  const launcher = developmentLauncher(options, bundle)
  const identity = JSON.stringify({ ...options, launcher, plist: readFileSync(join(source, 'Contents', 'Info.plist'), 'utf8') })
  if (!existsSync(stamp) || readFileSync(stamp, 'utf8') !== identity) {
    rmSync(bundle, { recursive: true, force: true })
    execFileSync('/usr/bin/ditto', [source, bundle])
    const plist = join(bundle, 'Contents', 'Info.plist')
    const workspaceId = createHash('sha256').update(options.appRoot).digest('hex').slice(0, 12)
    const instanceId = options.isolated ? `.${createHash('sha256').update(options.directory).digest('hex').slice(0, 12)}` : ''
    const values = {
      CFBundleIdentifier: `com.moonweaveai.orsus.dev.${workspaceId}${instanceId}`,
      CFBundleName: name,
      CFBundleDisplayName: name,
      CFBundleExecutable: 'HarnessDev',
      CFBundleURLTypes: options.isolated ? []
        : [{ CFBundleURLName: 'Orsus', CFBundleURLSchemes: ['orsus', 'dsh'], CFBundleTypeRole: 'Viewer' }],
    }
    for (const [key, value] of Object.entries(values)) {
      execFileSync('/usr/bin/plutil', ['-replace', key, '-json', JSON.stringify(value), plist])
    }
    writeFileSync(executable, launcher, { mode: 0o755 })
    writeFileSync(stamp, identity, { mode: 0o600 })
    execFileSync('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', bundle], { stdio: 'pipe' })
  }
  if (!options.isolated) {
    execFileSync('/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister', ['-f', bundle])
  }
  return executable
}

/**
 * Create the development executable used by both the CLI and Launch Services.
 * @param options - Persisted development locations and debugging settings.
 * @param bundle - Generated application bundle.
 * @returns shell program with literal arguments and environment values.
 */
export function developmentLauncher(options: DevelopmentAppOptions, bundle: string): string {
  const environment = {
    ORSUS_HOME: options.home,
    ORSUS_DESKTOP_DEV_APP: options.isolated ? '0' : '1',
    ORSUS_DESKTOP_ORSUS_DIR: options.runtimeDir,
    ORSUS_DESKTOP_PRIMARY_RUNTIME_DIR: options.primaryRuntime,
    ORSUS_DESKTOP_HOST_INSPECT_PORT: String(options.hostPort),
    ORSUS_DESKTOP_OPEN_DEVTOOLS: options.openDevtools,
    ELECTRON_ENABLE_LOGGING: '1',
  }
  const args = [
    join(bundle, 'Contents', 'MacOS', 'Electron'),
    `--inspect=127.0.0.1:${String(options.mainPort)}`,
    `--remote-debugging-port=${String(options.rendererPort)}`,
    `--user-data-dir=${options.userData}`,
    options.appRoot,
  ]
  return [
    '#!/bin/sh',
    ...Object.entries(environment).map(([key, value]) => `export ${key}=${quote(value)}`),
    `cd ${quote(options.appRoot)}`,
    `exec ${args.map(quote).join(' ')} "$@"`,
    '',
  ].join('\n')
}
