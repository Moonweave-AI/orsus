import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execa } from 'execa'
import { describe, expect, it, onTestFinished } from 'vitest'
import { testProfileResolution } from './profiles/headless/tests/profile-resolution.ts'

/**
 * Keyless source-launch and profile-resolution checks through the production
 * tsx ESM-only entry. The Node compatibility matrix runs this file without a
 * build; source tool execution with native/generated dependencies belongs to
 * the build-backed source-tool suite.
 */

const repoRoot = fileURLToPath(new URL('../../../', import.meta.url))
const orsusSourceBin = 'apps/cli/src/bin.ts'

describe('orsus SOURCE launcher (node --import tsx/esm)', () => {
  testProfileResolution('src')

  it('launches the source CLI without building', async () => {
    const rootPackage = JSON.parse(await readFile(new URL('../../../package.json', import.meta.url), 'utf8')) as {
      readonly scripts?: Record<string, string>
    }
    expect(rootPackage.scripts?.orsus).toBe('node --import tsx/esm apps/cli/src/bin.ts')
  })

  it('names a refused .env name, its file, and the remedy without a stack trace', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orsus-refused-env-'))
    onTestFinished(() => rm(root, { recursive: true, force: true }))
    await writeFile(join(root, '.env'), 'BROWSER=./project-browser\n')
    const result = await execa(process.execPath, [
      '--import', import.meta.resolve('tsx/esm'), join(repoRoot, orsusSourceBin), 'web',
    ], {
      cwd: root,
      env: { TSX_TSCONFIG_PATH: join(repoRoot, 'tsconfig.json'), ORSUS_HOME: join(root, '.orsus') },
      input: '',
      timeout: 25_000,
      killSignal: 'SIGKILL',
      reject: false,
    })
    expect(result.exitCode).toBe(1)
    expect(result.stderr.trim()).toContain(`${join(await realpath(root), '.env')} sets "BROWSER", which only the launching`)
    expect(result.stderr).toContain('export BROWSER instead')
    expect(result.stderr).not.toMatch(/^\s+at /mu)
  }, 30_000)

  it('boots the source entry and requires a profile', async () => {
    const result = await execa(process.execPath, ['--import', 'tsx/esm', orsusSourceBin], {
      cwd: repoRoot,
      input: '',
      timeout: 25_000,
      killSignal: 'SIGKILL',
      reject: false,
    })
    if (result.timedOut) {
      throw new Error(`orsus source launch did not exit within 25s. stdout:\n${result.stdout}\nstderr:\n${result.stderr}`)
    }
    expect(result.exitCode).not.toBe(0)
    expect(result.stderr).toContain('--profile <name> is required')
    expect(result.stdout).toBe('')
  }, 30_000)
})
