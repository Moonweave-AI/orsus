/**
 * Install `wechatauto-replica` beside a prepared Windows primary runtime so Orsus Desktop
 * drives local WeChat 4.x directly without extra user setup.
 */

import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

/** Pinned `wechatauto-replica` release installed beside `primary-runtime` on Windows. */
export const WECHATAUTO_VERSION = '1.3.0.14'

function run(command: string, args: readonly string[], env: NodeJS.ProcessEnv): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { env, stdio: 'inherit', windowsHide: true })
    child.once('error', reject)
    child.once('exit', (code, signal) => {
      if (code === 0) resolve()
      else reject(new Error(`desktop: ${command} ${args.join(' ')} exited with ${String(code ?? signal)}`))
    })
  })
}

function installedVersion(stampPath: string): string | undefined {
  if (!existsSync(stampPath)) return undefined
  try {
    const raw = JSON.parse(readFileSync(stampPath, 'utf8')) as { readonly version?: unknown }
    return typeof raw.version === 'string' ? raw.version : undefined
  } catch (_err: unknown) {
    return undefined
  }
}

/**
 * Install `wechatauto-replica` into `<runtimeRoot>/wechatauto/packages` on Windows when absent or outdated.
 * Non-Windows and cross-platform builds are skipped cleanly because `wechatauto-replica` targets Windows WeChat 4.x.
 * @param runtimeRoot - Directory containing `primary-runtime`.
 * @param platform - Target runtime platform.
 * @param arch - Target runtime architecture.
 * @returns Resolves once `wechatauto-replica` packages are ready.
 */
export async function prepareWechatautoRuntime(runtimeRoot: string, platform: NodeJS.Platform, arch: string): Promise<void> {
  if (platform !== 'win32' || platform !== process.platform || arch !== process.arch) return
  const root = join(runtimeRoot, 'wechatauto')
  const packages = join(root, 'packages')
  const stampPath = join(root, 'version.json')
  if (existsSync(join(packages, 'wechatauto', '__init__.py')) && installedVersion(stampPath) === WECHATAUTO_VERSION) {
    return
  }
  const python = join(runtimeRoot, 'primary-runtime', 'dependencies', 'python', 'python.exe')
  if (!existsSync(python)) throw new Error(`desktop: cannot install wechatauto-replica without ${python}`)
  rmSync(packages, { recursive: true, force: true })
  mkdirSync(packages, { recursive: true })
  const env: NodeJS.ProcessEnv = { ...process.env, PYTHONNOUSERSITE: '1' }
  await run(python, [
    '-B', '-m', 'pip', 'install',
    '--disable-pip-version-check',
    '--prefer-binary',
    '--target', packages,
    `wechatauto-replica==${WECHATAUTO_VERSION}`,
    'pypinyin>=0.48.0',
  ], env)
  if (!existsSync(join(packages, 'wechatauto', '__init__.py'))) {
    throw new Error('desktop: wechatauto-replica install finished without wechatauto/__init__.py')
  }
  mkdirSync(dirname(stampPath), { recursive: true })
  writeFileSync(stampPath, `${JSON.stringify({ package: 'wechatauto-replica', version: WECHATAUTO_VERSION }, undefined, 2)}\n`)
}
