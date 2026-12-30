/**
 * Install SearXNG beside a prepared primary runtime so the desktop shell can
 * start it without a separate deployment. The primary runtime's own package
 * set stays unchanged.
 */

import { spawn } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { mkdtemp, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { x as extractTar } from 'tar'
import { startsOnBuildHost } from '../../../scripts/build-host.ts'

/** SearXNG commit installed beside primary-runtime. */
export const SEARXNG_COMMIT = '10db664f14bc34565d4fd6ca6d846b6f932976aa'

/** Exact versions and checksums of SearXNG's direct and indirect dependencies. */
const SEARXNG_REQUIREMENTS = fileURLToPath(new URL('searxng-requirements.txt', import.meta.url))

const SEARXNG_ARCHIVE_URL = `https://github.com/searxng/searxng/archive/${SEARXNG_COMMIT}.tar.gz`

/**
 * Run a command and reject when it exits non-zero.
 * @param command - executable.
 * @param args - arguments.
 * @param env - extra environment entries.
 * @param cwd - working directory.
 * @returns Resolves when the process exits with code 0.
 */
function run(command: string, args: readonly string[], env: NodeJS.ProcessEnv, cwd?: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { env, cwd, stdio: 'inherit' })
    child.once('error', reject)
    child.once('exit', (code, signal) => {
      if (code === 0) resolve()
      else reject(new Error(`desktop: ${command} ${args.join(' ')} exited with ${String(code ?? signal)}`))
    })
  })
}

async function downloadSearxngArchive(cachePath: string): Promise<string> {
  if (existsSync(cachePath)) return cachePath
  mkdirSync(dirname(cachePath), { recursive: true })
  let lastError: unknown
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      const response = await fetch(SEARXNG_ARCHIVE_URL, { signal: AbortSignal.timeout(120_000) })
      if (!response.ok) throw new Error(`HTTP ${String(response.status)} downloading ${SEARXNG_ARCHIVE_URL}`)
      writeFileSync(cachePath, Buffer.from(await response.arrayBuffer()))
      return cachePath
    } catch (error) {
      lastError = error
      if (attempt < 3) await new Promise(resolve => setTimeout(resolve, 2000 * attempt))
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError))
}

/**
 * Patch upstream Unix-only assumptions inside an extracted SearXNG package tree so
 * Windows x64 and Windows ARM64 can import `searx.webapp` and run `curl_cffi` queries.
 * @param searxDirectory - Path to the extracted `searx/` package directory.
 */
export function patchSearxngCrossPlatform(searxDirectory: string): void {
  const valkeyPath = join(searxDirectory, 'valkeydb.py')
  const valkeySource = readFileSync(valkeyPath, 'utf8')
  const importTarget = '\nimport pwd\n'
  if (!valkeySource.includes(importTarget)) {
    throw new Error(`desktop: expected Unix pwd import in ${valkeyPath}`)
  }
  const uidTarget = '_pw = pwd.getpwuid(os.getuid())\n        logger.exception("[%s (%s)] can\'t connect valkey DB ...", _pw.pw_name, _pw.pw_uid)'
  if (!valkeySource.includes(uidTarget)) {
    throw new Error(`desktop: expected pwd.getpwuid call in ${valkeyPath}`)
  }
  const patchedValkey = valkeySource
    .replace(importTarget, '\ntry:\n    import pwd\nexcept ImportError:\n    pwd = None\n')
    .replace(uidTarget, [
      'if pwd is not None and hasattr(os, "getuid"):',
      '            _pw = pwd.getpwuid(os.getuid())',
      '            _user, _uid = _pw.pw_name, _pw.pw_uid',
      '        else:',
      '            _user = os.environ.get("USERNAME") or os.environ.get("USER") or "unknown"',
      '            _uid = os.getpid()',
      '        logger.exception("[%s (%s)] can\'t connect valkey DB ...", _user, _uid)',
    ].join('\n'))
  writeFileSync(valkeyPath, patchedValkey)

  const clientPath = join(searxDirectory, 'network', 'client.py')
  const clientSource = readFileSync(clientPath, 'utf8')
  const loopTarget = 'LOOP = asyncio.new_event_loop()'
  if (!clientSource.includes(loopTarget)) {
    throw new Error(`desktop: expected asyncio event loop initialization in ${clientPath}`)
  }
  const patchedClient = clientSource.replace(
    loopTarget,
    'LOOP = asyncio.SelectorEventLoop() if os.name == "nt" else asyncio.new_event_loop()',
  )
  writeFileSync(clientPath, patchedClient)
}

/**
 * Install SearXNG into `<runtime>/searxng/packages` when that tree is absent.
 * A runtime whose interpreter cannot run here is left untouched.
 * SearXNG's setup imports the package before its dependencies exist, so this copies the
 * package tree after installing the versions locked in searxng-requirements.txt into the target directory.
 * A frozen version module keeps later imports from reading git metadata.
 * @param runtimeRoot - directory that contains `primary-runtime`.
 * @param platform - platform recorded for that runtime.
 * @param arch - architecture recorded for that runtime.
 * @returns Resolves once SearXNG packages are installed.
 */
export async function prepareSearxngRuntime(runtimeRoot: string, platform: NodeJS.Platform, arch: string): Promise<void> {
  if (!startsOnBuildHost(platform, arch)) return
  const packages = join(runtimeRoot, 'searxng', 'packages')
  if (existsSync(join(packages, 'searx', 'webapp.py'))) return
  const python = join(runtimeRoot, 'primary-runtime', 'dependencies', 'python',
    process.platform === 'win32' ? 'python.exe' : 'bin/python3')
  if (!existsSync(python)) throw new Error(`desktop: cannot install SearXNG without ${python}`)
  rmSync(packages, { recursive: true, force: true })
  await mkdir(packages, { recursive: true })
  const source = await mkdtemp(join(tmpdir(), 'desktop-searxng-'))
  const baseEnv = { ...process.env, PYTHONNOUSERSITE: '1' }
  const archiveCache = join(dirname(runtimeRoot), 'downloads', `searxng-${SEARXNG_COMMIT}.tar.gz`)
  try {
    const archivePath = await downloadSearxngArchive(archiveCache)
    await extractTar({ file: archivePath, cwd: source, strip: 1 })
    const install = (binaries: string): Promise<void> => run(python, ['-B', '-m', 'pip', 'install', '--disable-pip-version-check',
      binaries, '--target', packages, '--require-hashes', '-r', SEARXNG_REQUIREMENTS], baseEnv)
    try {
      await install('--only-binary=:all:')
    } catch {
      await install('--prefer-binary')
    }
    writeFileSync(join(source, 'searx', 'version_frozen.py'), [
      'VERSION_STRING = "1.0.0"',
      `VERSION_TAG = "${SEARXNG_COMMIT}"`,
      'DOCKER_TAG = "1.0.0"',
      'GIT_URL = "https://github.com/searxng/searxng"',
      'GIT_BRANCH = "master"',
      '',
    ].join('\n'))
    patchSearxngCrossPlatform(join(source, 'searx'))
    cpSync(join(source, 'searx'), join(packages, 'searx'), { recursive: true })
  } finally {
    rmSync(source, { recursive: true, force: true })
  }
  if (!existsSync(join(packages, 'searx', 'webapp.py'))) {
    throw new Error('desktop: SearXNG install finished without searx.webapp')
  }
}
