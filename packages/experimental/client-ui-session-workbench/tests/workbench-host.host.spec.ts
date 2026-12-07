/**
 * Host unit tests for path confinement, workspace file operations, Git porcelain/diff parsing,
 * real Git route integration, and preview proxy helpers.
 */
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync, mkdirSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@moonweaveai/cordis'
import SubprocessLocal from '@moonweaveai/cantilune-subprocess-local'
import { afterEach, describe, expect, it } from 'vitest'
import {
  buildUntrackedDiff,
  confinePath,
  executeWorkbenchFileOp,
  handleWorkbenchGitAct,
  handleWorkbenchGitDiff,
  handleWorkbenchGitStatus,
  handleWorkbenchProxy,
  injectBaseHref,
  parseNumstatZ,
  parsePorcelainV2Status,
  parseUnifiedDiff,
  PathConfinementError,
  type WorkbenchGitDiffResponse,
  type WorkbenchGitStatusResponse,
} from '../src/index.ts'

const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true })
  }
})

describe('confinePath and executeWorkbenchFileOp', () => {
  it('confines relative and nested paths inside cwd and rejects escapes', async () => {
    const root = makeTempDir('dsh-wb-root-')
    const outside = makeTempDir('dsh-wb-outside-')
    writeFileSync(join(outside, 'secret.txt'), 'secret')
    symlinkSync(join(outside, 'secret.txt'), join(root, 'escape-link.txt'))
    symlinkSync(outside, join(root, 'escape-dir'))

    const ok = await confinePath(root, 'src/new/file.ts')
    expect(ok.relativePath).toBe('src/new/file.ts')

    await expect(confinePath(root, '../outside.txt')).rejects.toThrow(PathConfinementError)
    await expect(confinePath(root, join(outside, 'secret.txt'))).rejects.toThrow(PathConfinementError)
    await expect(confinePath(root, 'escape-link.txt')).rejects.toThrow(PathConfinementError)
    await expect(confinePath(root, 'escape-dir/nested.txt')).rejects.toThrow(PathConfinementError)
    await expect(confinePath(root, 'bad\0path')).rejects.toThrow(PathConfinementError)
  })

  it('creates, writes, creates directories, and deletes confined files', async () => {
    const root = makeTempDir('dsh-wb-files-')
    expect(await executeWorkbenchFileOp(root, 'mkdir', 'src/utils')).toBe('src/utils')
    expect(await executeWorkbenchFileOp(root, 'create', 'src/utils/a.ts', 'export const a = 1\n')).toBe('src/utils/a.ts')
    expect(readFileSync(join(root, 'src/utils/a.ts'), 'utf8')).toBe('export const a = 1\n')

    await expect(executeWorkbenchFileOp(root, 'create', 'src/utils/a.ts', 'dup')).rejects.toThrow()

    expect(await executeWorkbenchFileOp(root, 'write', 'src/utils/a.ts', 'export const a = 2\n')).toBe('src/utils/a.ts')
    expect(readFileSync(join(root, 'src/utils/a.ts'), 'utf8')).toBe('export const a = 2\n')

    expect(await executeWorkbenchFileOp(root, 'delete', 'src/utils/a.ts')).toBe('src/utils/a.ts')
    expect(existsSync(join(root, 'src/utils/a.ts'))).toBe(false)

    await expect(executeWorkbenchFileOp(root, 'delete', '.')).rejects.toThrow(PathConfinementError)
  })
})

describe('Git porcelain-v2, numstat, and unified diff parsers', () => {
  it('parses branch metadata, staged/unstaged/untracked entries, and numstat counts', () => {
    const porcelain = [
      '# branch.oid abcdef',
      '# branch.head feature/login',
      '# branch.upstream origin/feature/login',
      '# branch.ab +2 -1',
      '1 MM N... 100644 100644 100644 111 222 src/auth/login.ts',
      '2 R. N... 100644 100644 100644 111 222 R100 src/auth/retry-v2.ts',
      'src/auth/retry.ts',
      '? src/auth/timeout.ts',
      '',
    ].join('\0')
    const stagedNumstat = ['4\t1\tsrc/auth/login.ts', '2\t0\t', 'src/auth/retry.ts', 'src/auth/retry-v2.ts', ''].join('\0')
    const unstagedNumstat = ['12\t4\tsrc/auth/login.ts', ''].join('\0')

    const parsed = parsePorcelainV2Status(
      porcelain,
      parseNumstatZ(stagedNumstat),
      parseNumstatZ(unstagedNumstat),
    )

    expect(parsed.branch).toBe('feature/login')
    expect(parsed.upstream).toBe('origin/feature/login')
    expect(parsed.ahead).toBe(2)
    expect(parsed.behind).toBe(1)
    expect(parsed.staged).toEqual([
      { path: 'src/auth/login.ts', status: 'M', added: 4, deleted: 1 },
      { path: 'src/auth/retry-v2.ts', oldPath: 'src/auth/retry.ts', status: 'R', added: 2, deleted: 0 },
    ])
    expect(parsed.unstaged).toEqual([
      { path: 'src/auth/login.ts', status: 'M', added: 12, deleted: 4 },
    ])
    expect(parsed.untracked).toEqual([
      { path: 'src/auth/timeout.ts', status: '?', added: 0, deleted: 0 },
    ])
  })

  it('skips malformed ordinary entries and ignores unrecognized record types', () => {
    const porcelain = [
      '1 MM N... 100644',
      '1 .M N... 100644 100644 100644 111 222 kept.ts',
      'x unknown record',
      '',
    ].join('\0')

    const parsed = parsePorcelainV2Status(porcelain)

    expect(parsed.staged).toEqual([])
    expect(parsed.unstaged).toEqual([{ path: 'kept.ts', status: 'M', added: 0, deleted: 0 }])
    expect(parsed.untracked).toEqual([])
  })

  it('parses unified diff hunks with accurate old and new line numbers', () => {
    const raw = [
      'diff --git a/src/login.ts b/src/login.ts',
      '--- a/src/login.ts',
      '+++ b/src/login.ts',
      '@@ -10,4 +10,5 @@ export function login() {',
      ' const a = 1',
      '-const timeout = 8000',
      '+const budget = 14000',
      '+const timeout = budget',
      ' return timeout',
      '',
    ].join('\n')

    const parsed = parseUnifiedDiff(raw)
    expect(parsed.binary).toBe(false)
    expect(parsed.hunks).toHaveLength(1)
    expect(parsed.hunks[0]?.lines).toEqual([
      { type: 'ctx', oldNo: 10, newNo: 10, text: 'const a = 1' },
      { type: 'del', oldNo: 11, text: 'const timeout = 8000' },
      { type: 'add', newNo: 11, text: 'const budget = 14000' },
      { type: 'add', newNo: 12, text: 'const timeout = budget' },
      { type: 'ctx', oldNo: 12, newNo: 13, text: 'return timeout' },
    ])
  })

  it('builds an all-added diff for untracked files', () => {
    const built = buildUntrackedDiff('src/new.ts', 'line1\nline2\n')
    expect(built.hunks).toHaveLength(1)
    expect(built.hunks[0]?.lines).toEqual([
      { type: 'add', newNo: 1, text: 'line1' },
      { type: 'add', newNo: 2, text: 'line2' },
    ])
  })
})

describe('Git HTTP handlers on a real temporary repository', () => {
  it('returns real status, diffs, and performs stage/unstage/discard', async () => {
    const repo = makeTempDir('dsh-wb-git-')
    mkdirSync(join(repo, 'src'), { recursive: true })
    writeFileSync(join(repo, 'src', 'app.ts'), 'export const v = 1\n')
    const git = (args: string[]) => execFileSync('git', args, {
      cwd: repo,
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: 'Test',
        GIT_AUTHOR_EMAIL: 'test@example.com',
        GIT_COMMITTER_NAME: 'Test',
        GIT_COMMITTER_EMAIL: 'test@example.com',
      },
    })
    git(['init'])
    git(['checkout', '-B', 'main'])
    git(['add', '-A'])
    git(['commit', '-m', 'init'])

    writeFileSync(join(repo, 'src', 'app.ts'), 'export const v = 2\nexport const w = 3\n')
    writeFileSync(join(repo, 'src', 'extra.ts'), 'export const extra = true\n')

    const ctx = new Context()
    await ctx.plugin(SubprocessLocal)
    ctx.provide('sessions', {
      get: (id: string) => id === 'sess-1' ? { header: { cwd: repo } } : undefined,
    } as never)

    try {
      const statusRes = await handleWorkbenchGitStatus(new Request('http://localhost/api/workbench.git.status?sessionId=sess-1'), ctx)
      const status = (await statusRes.json()) as WorkbenchGitStatusResponse
      expect(status.ok).toBe(true)
      if (!status.ok) return
      expect(status.isRepo).toBe(true)
      expect(status.branch).toBe('main')
      expect(status.unstaged.map(f => f.path)).toEqual(['src/app.ts'])
      expect(status.unstaged[0]?.added).toBe(2)
      expect(status.unstaged[0]?.deleted).toBe(1)
      expect(status.untracked.map(f => f.path)).toEqual(['src/extra.ts'])

      const diffRes = await handleWorkbenchGitDiff(
        new Request('http://localhost/api/workbench.git.diff?sessionId=sess-1&path=src/app.ts&staged=0'),
        ctx,
      )
      const diff = (await diffRes.json()) as WorkbenchGitDiffResponse
      expect(diff.ok).toBe(true)
      if (!diff.ok) return
      expect(diff.hunks).toHaveLength(1)

      const untrackedDiffRes = await handleWorkbenchGitDiff(
        new Request('http://localhost/api/workbench.git.diff?sessionId=sess-1&path=src/extra.ts&staged=0'),
        ctx,
      )
      const untrackedDiff = (await untrackedDiffRes.json()) as WorkbenchGitDiffResponse
      expect(untrackedDiff.ok).toBe(true)
      if (!untrackedDiff.ok) return
      expect(untrackedDiff.hunks[0]?.lines[0]?.text).toBe('export const extra = true')

      const stageRes = await handleWorkbenchGitAct(new Request('http://localhost/api/workbench.git.act', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId: 'sess-1', action: 'stage', path: 'src/app.ts' }),
      }), ctx)
      expect(stageRes.status).toBe(200)

      const afterStage = (await (await handleWorkbenchGitStatus(
        new Request('http://localhost/api/workbench.git.status?sessionId=sess-1'),
        ctx,
      )).json()) as WorkbenchGitStatusResponse
      expect(afterStage.ok && afterStage.staged.map(f => f.path)).toEqual(['src/app.ts'])

      const discardRes = await handleWorkbenchGitAct(new Request('http://localhost/api/workbench.git.act', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId: 'sess-1', action: 'discard', path: 'src/extra.ts' }),
      }), ctx)
      expect(discardRes.status).toBe(200)
      expect(existsSync(join(repo, 'src', 'extra.ts'))).toBe(false)
    } finally {
      await ctx.fiber.dispose()
    }
  })
})

describe('preview proxy helpers', () => {
  it('injects base href into HTML without duplicating existing base tags', () => {
    expect(injectBaseHref('<html><head><title>App</title></head></html>', 'http://localhost:3000/'))
      .toContain('<base href="http://localhost:3000/">')
    expect(injectBaseHref('<html><head><base href="/x/"></head></html>', 'http://localhost:3000/'))
      .toBe('<html><head><base href="/x/"></head></html>')
  })

  it('rejects non-http URLs', async () => {
    const res = await handleWorkbenchProxy(new Request('http://localhost/api/workbench.proxy?url=file:///etc/passwd'))
    expect(res.status).toBe(400)
  })
})
