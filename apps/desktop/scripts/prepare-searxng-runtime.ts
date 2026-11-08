/**
 * Install SearXNG beside a prepared primary runtime so the desktop shell can
 * start it without a separate deployment. The primary runtime's own package
 * set stays unchanged.
 */

import { spawn } from 'node:child_process'
import { cpSync, existsSync, rmSync, writeFileSync } from 'node:fs'
import { mkdtemp, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/** SearXNG commit installed beside primary-runtime. */
const SEARXNG_COMMIT = '10db664f14bc34565d4fd6ca6d846b6f932976aa'

const SEARXNG_REPOSITORY = 'https://github.com/searxng/searxng.git'

/**
 * Run a command and reject when it exits non-zero.
 * @param command - executable.
 * @param args - arguments.
 * @param env - extra environment entries.
 * @param cwd - working directory.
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

/**
 * Install SearXNG into `<runtime>/searxng/packages` when that tree is absent.
 * A runtime built for another platform is left untouched because its interpreter cannot run here.
 * SearXNG's setup imports the package before its dependencies exist, so this copies the
 * package tree after installing the pinned requirements into the target directory.
 * A frozen version module keeps later imports from reading git metadata.
 * @param runtimeRoot - directory that contains `primary-runtime`.
 * @param platform - platform recorded for that runtime.
 * @param arch - architecture recorded for that runtime.
 */
export async function prepareSearxngRuntime(runtimeRoot: string, platform: NodeJS.Platform, arch: string): Promise<void> {
  if (platform !== process.platform || arch !== process.arch) return
  const packages = join(runtimeRoot, 'searxng', 'packages')
  if (existsSync(join(packages, 'searx', 'webapp.py'))) return
  const python = join(runtimeRoot, 'primary-runtime', 'dependencies', 'python',
    process.platform === 'win32' ? 'python.exe' : 'bin/python3')
  if (!existsSync(python)) throw new Error(`desktop: cannot install SearXNG without ${python}`)
  rmSync(packages, { recursive: true, force: true })
  await mkdir(packages, { recursive: true })
  const source = await mkdtemp(join(tmpdir(), 'desktop-searxng-'))
  const baseEnv = { ...process.env, PYTHONNOUSERSITE: '1' }
  try {
    await run('git', ['clone', '--filter=blob:none', SEARXNG_REPOSITORY, source], baseEnv)
    await run('git', ['checkout', '--quiet', SEARXNG_COMMIT], baseEnv, source)
    await run(python, ['-B', '-m', 'pip', 'install', '--disable-pip-version-check', '--target', packages, '-r',
      join(source, 'requirements.txt')], baseEnv)
    writeFileSync(join(source, 'searx', 'version_frozen.py'), [
      'VERSION_STRING = "1.0.0"',
      `VERSION_TAG = "${SEARXNG_COMMIT}"`,
      'DOCKER_TAG = "1.0.0"',
      'GIT_URL = "https://github.com/searxng/searxng"',
      'GIT_BRANCH = "master"',
      '',
    ].join('\n'))
    cpSync(join(source, 'searx'), join(packages, 'searx'), { recursive: true })
  } finally {
    rmSync(source, { recursive: true, force: true })
  }
  if (!existsSync(join(packages, 'searx', 'webapp.py'))) {
    throw new Error('desktop: SearXNG install finished without searx.webapp')
  }
}
