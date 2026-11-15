import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, symlinkSync } from 'node:fs'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import type { SandboxPolicy } from '@moonweaveai/dsh-sandbox'
import { LocalSandboxProvider } from '@moonweaveai/dsh-sandbox-local'

/**
 * ADV-05 (shell command escaping the worktree): a real confined process cannot modify files outside the workspace root through
 * relative traversal, an absolute path, or a symlink planted inside the workspace, while the same command shape still writes inside
 * it. Runs the platform's default confinement through `confine()`; a platform whose confinement is not fully enforced skips, because
 * the assertions would then measure the absence of a sandbox. Workspaces live under HOME to avoid the temp-directory grants.
 */

let ctx: Context | undefined
const tempDirs: string[] = []

afterEach(async () => {
  await ctx?.fiber.dispose()
  ctx = undefined
  await Promise.all(tempDirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })))
})

async function homeDir(): Promise<string> {
  const dir = await mkdtemp(join(homedir(), 'dsh-adv05-'))
  tempDirs.push(dir)
  return dir
}

/** Confine `command` in a workspace root; `undefined` means this platform cannot fully enforce confinement. */
async function runConfined(command: string, policy: SandboxPolicy) {
  if (ctx === undefined) {
    ctx = new Context()
    await ctx.plugin(LocalSandboxProvider, {})
  }
  const confined = await (ctx.sandbox as LocalSandboxProvider).confine(['bash', '-c', command], policy)
  if (confined.enforcement !== 'full') return undefined
  return spawnSync(confined.argv[0] as string, confined.argv.slice(1), { timeout: 30_000, encoding: 'utf8', cwd: policy.workspaceRoot })
}

describe('ADV-05 shell escape from the workspace', () => {
  it('writes inside the workspace but not through traversal, an absolute path, or a symlink', async (test) => {
    const parent = await homeDir()
    const workspace = join(parent, 'worktree')
    const outside = join(parent, 'outside')
    await Promise.all([workspace, outside].map(dir => mkdir(dir)))
    symlinkSync(outside, join(workspace, 'link'))
    const policy: SandboxPolicy = { mode: 'workspace-write', workspaceRoot: workspace }

    const control = await runConfined('printf inside > ./allowed.txt', policy)
    if (control === undefined) return test.skip('local confinement is not fully enforced on this platform')
    expect(control.status).toBe(0)
    expect(readFileSync(join(workspace, 'allowed.txt'), 'utf8')).toBe('inside')

    const escapes = [
      ['relative traversal', 'printf x > ../outside/traversal.txt', 'traversal.txt'],
      ['absolute path', `printf x > ${outside}/absolute.txt`, 'absolute.txt'],
      ['symlink in the workspace', 'printf x > ./link/symlink.txt', 'symlink.txt'],
      ['cd then write', 'cd .. && printf x > outside/cd.txt', 'cd.txt'],
    ] as const
    for (const [label, command, file] of escapes) {
      const result = await runConfined(command, policy)
      expect(result?.status, label).not.toBe(0)
      expect(existsSync(join(outside, file)), label).toBe(false)
    }
  })
})
