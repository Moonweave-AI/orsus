/** A temporary Git repository and a runner for it; tests never touch a real checkout. */

import { execFile } from 'node:child_process'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { GIT_OPTIONS, type GitRunner } from '../src/git.ts'

const ENV = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' }

export const git: GitRunner = (cwd, args, signal) => new Promise((resolve) => {
  execFile('git', [...GIT_OPTIONS, ...args], { cwd, env: ENV, signal, maxBuffer: 16_000_000 }, (error, stdout, stderr) => {
    const code = error === null ? 0 : typeof error.code === 'number' ? error.code : -1
    resolve({ code, stdout, stderr, truncated: false })
  })
})

export async function repository(): Promise<{
  path: string
  run(...args: string[]): Promise<string>
  commit(file: string, content: string, subject: string): Promise<string>
  dispose(): Promise<void>
}> {
  const path = await realpath(await mkdtemp(join(tmpdir(), 'orsus-review-')))
  const run = async (...args: string[]): Promise<string> => {
    const result = await git(path, args, new AbortController().signal)
    if (result.code !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`)
    return result.stdout.trim()
  }
  await run('init', '--quiet', '--initial-branch=main')
  await run('config', 'user.name', 'Ada')
  await run('config', 'user.email', 'ada@example.com')
  return {
    path,
    run,
    async commit(file, content, subject) {
      await writeFile(join(path, file), content)
      await run('add', '--', file)
      await run('commit', '--quiet', '-m', subject)
      return run('rev-parse', 'HEAD')
    },
    dispose: () => rm(path, { recursive: true, force: true }),
  }
}
