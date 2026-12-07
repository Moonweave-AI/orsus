/**
 * Probe the external tools a packaging run will shell out to, before it starts.
 *
 * The packaging sequence reaches its first archive step minutes in, and its
 * first installer step later still, so a tool that is absent or behaves
 * differently than the scripts assume wastes a whole run. Each probe here
 * exercises the specific behaviour the run depends on rather than merely
 * checking that the executable resolves.
 */

import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { messageRuntimeRustTarget } from './message-runtime-payload.ts'

const run = promisify(execFile)

/** One tool the packaging run requires, and what went wrong with it. */
export interface DesktopToolchainProbeFailure {
  readonly tool: string
  readonly detail: string
}

async function probeTar(): Promise<string | undefined> {
  // GNU tar reads the colon in an absolute Windows path as a remote-host separator, which the
  // release scripts avoid by running beside the archive; this probe confirms the archive reader works there.
  const directory = await mkdtemp(join(tmpdir(), 'orsus-tar-probe-'))
  try {
    const member = join(directory, 'probe.txt')
    await writeFile(member, 'probe\n')
    const archive = join(directory, 'probe.tar.gz')
    await run('tar', ['-czf', basename(archive), basename(member)], { cwd: directory, windowsHide: true, timeout: 20_000 })
    const listed = await run('tar', ['-tzf', basename(archive)], { cwd: dirname(archive), windowsHide: true, timeout: 20_000 })
    if (!listed.stdout.includes('probe.txt')) return `tar listed ${JSON.stringify(listed.stdout)} instead of the archived member`
    return undefined
  }
  catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
  finally {
    await rm(directory, { recursive: true, force: true })
  }
}

async function probeWindowsInstallerToolchain(environment: NodeJS.ProcessEnv): Promise<DesktopToolchainProbeFailure[]> {
  const failures: DesktopToolchainProbeFailure[] = []
  const programFiles = environment['ProgramFiles(x86)']
  const vswhere = programFiles === undefined
    ? undefined
    : join(programFiles, 'Microsoft Visual Studio/Installer/vswhere.exe')
  if (vswhere === undefined) {
    failures.push({ tool: 'vswhere', detail: 'ProgramFiles(x86) is not set, so Visual Studio cannot be located' })
    return failures
  }
  try {
    const located = await run(vswhere, ['-latest', '-products', '*', '-property', 'installationPath'],
      { windowsHide: true, timeout: 30_000 })
    const installation = located.stdout.trim()
    if (installation === '') {
      failures.push({ tool: 'vswhere', detail: 'Visual Studio C++ build tools are not installed, so the installer helper cannot compile' })
      return failures
    }
    const vcvarsCandidates = [
      join(installation, 'VC/Auxiliary/Build/vcvarsarm64_x86.bat'),
      join(installation, 'VC/Auxiliary/Build/vcvars32.bat'),
      join(installation, 'VC/Auxiliary/Build/vcvarsall.bat'),
    ]
    const msvcRoot = join(installation, 'VC/Tools/MSVC')
    const defaultVersionFile = join(installation, 'VC/Auxiliary/Build/Microsoft.VCToolsVersion.default.txt')
    let hasX86Crt = false
    if (existsSync(defaultVersionFile)) {
      const defaultVersion = (await readFile(defaultVersionFile, 'utf8')).trim()
      hasX86Crt = defaultVersion !== '' && existsSync(join(msvcRoot, defaultVersion, 'lib/x86/libcmt.lib'))
    } else if (existsSync(msvcRoot)) {
      const versions = await readdir(msvcRoot)
      hasX86Crt = versions.some(version => existsSync(join(msvcRoot, version, 'lib/x86/libcmt.lib')))
    }
    if (!vcvarsCandidates.some(candidate => existsSync(candidate)) || !hasX86Crt) {
      failures.push({
        tool: 'vswhere',
        detail: 'Visual Studio x86 C++ build tools (Microsoft.VisualStudio.Component.VC.Tools.x86.x64 and lib/x86/libcmt.lib) are not installed, so the installer helper cannot compile',
      })
    }
  }
  catch (error) {
    failures.push({ tool: 'vswhere', detail: error instanceof Error ? error.message : String(error) })
  }
  return failures
}

async function probeMacOSMessageToolchain(arch: 'arm64' | 'x64', env: NodeJS.ProcessEnv): Promise<DesktopToolchainProbeFailure[]> {
  const target = messageRuntimeRustTarget(arch)
  try {
    await run('cargo', ['--version'], { env, timeout: 20_000 })
    const { stdout } = await run('rustc', ['--print', 'target-libdir', '--target', target], { env, timeout: 20_000 })
    if (!(await readdir(stdout.trim())).some(name => /^libstd-.*\.rlib$/u.test(name))) throw new Error('Rust standard library is missing')
    return []
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    return [{ tool: 'Rust', detail: `install Cargo and the ${target} Rust target for the message runtime (${detail})` }]
  }
}

/**
 * Probe every external tool one packaging run needs.
 * @param platform - Target platform; a Windows target already requires a Windows build host.
 * @param environment - Packaging environment used to locate Windows tooling.
 * @param arch - Selected macOS target when checking the Rust message build.
 * @returns Every probe that failed, empty when the host can run the packaging sequence.
 */
export async function probeDesktopToolchain(
  platform: 'darwin' | 'win32' | 'linux',
  environment: NodeJS.ProcessEnv = process.env,
  arch?: 'arm64' | 'x64',
): Promise<readonly DesktopToolchainProbeFailure[]> {
  const failures: DesktopToolchainProbeFailure[] = []
  const tar = await probeTar()
  if (tar !== undefined) failures.push({ tool: 'tar', detail: tar })
  if (platform === 'win32') failures.push(...await probeWindowsInstallerToolchain(environment))
  if (platform === 'darwin' && arch !== undefined) failures.push(...await probeMacOSMessageToolchain(arch, environment))
  return failures
}

/**
 * Probe the toolchain and fail with every problem the host has.
 * @param platform - Target platform; a Windows target already requires a Windows build host.
 * @param environment - Packaging environment used to locate Windows tooling.
 * @param arch - Selected runtime architecture.
 * @returns Resolves when every probe passes.
 */
export async function requireDesktopToolchain(
  platform: 'darwin' | 'win32' | 'linux',
  environment: NodeJS.ProcessEnv = process.env,
  arch?: 'arm64' | 'x64',
): Promise<void> {
  const failures = await probeDesktopToolchain(platform, environment, arch)
  if (failures.length === 0) return
  throw new Error(`desktop package: the build host cannot run this packaging sequence:\n${
    failures.map(failure => `  ${failure.tool}: ${failure.detail}`).join('\n')}`)
}
