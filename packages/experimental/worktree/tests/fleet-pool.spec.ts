import { rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished } from 'vitest'
import { git, harness, repository, testAgent } from './harness.ts'

describe('WorktreeService detached fleet pool operations', () => {
  it('creates detached worktrees, captures tracked/untracked diffs, merges winner, and cleans up losers', async () => {
    const repoRoot = await repository()
    onTestFinished(() => rm(repoRoot, { recursive: true, force: true }))
    const ctx = await harness(repoRoot)
    onTestFinished(() => ctx.fiber.dispose())
    const agent = testAgent(ctx, repoRoot, 'fleet-pool-agent')
    await ctx.workingDirectory.ensure(agent)

    // 1. Detached creation isolates branches without mutating the calling Agent's cwd.
    const wtA = await ctx.worktrees.createDetached({ cwd: repoRoot, agent }, { name: 'fleet-a' })
    const wtB = await ctx.worktrees.createDetached({ cwd: repoRoot, agent }, { name: 'fleet-b' })
    expect(ctx.workingDirectory.get(agent.session)).toBe(repoRoot)
    expect(wtA.branch).toBe('fleet-a')
    expect(wtB.branch).toBe('fleet-b')

    const listed = await ctx.worktrees.list({ cwd: repoRoot, agent })
    expect(listed.map(entry => entry.branch)).toEqual(expect.arrayContaining(['fleet-a', 'fleet-b']))

    // 2. Make edits in wtA (tracked + untracked) and capture structured diff summary.
    await writeFile(join(wtA.path, 'tracked.txt'), 'initial\nwinner line\n', 'utf8')
    await writeFile(join(wtA.path, 'feature.ts'), 'export const answer = 42\n', 'utf8')
    const diffA = await ctx.worktrees.diff(wtA.path, { baseCommit: wtA.baseCommit, branch: wtA.branch, agent })
    expect(diffA.clean).toBe(false)
    expect(diffA.filesChanged).toBe(2)
    expect(diffA.insertions).toBeGreaterThanOrEqual(2)
    expect(diffA.files.map(f => f.path)).toEqual(expect.arrayContaining(['tracked.txt', 'feature.ts']))
    expect(diffA.patch).toContain('winner line')
    expect(diffA.patch).toContain('export const answer = 42')

    // 3. Merge winning branch wtA cleanly into source repository.
    const merged = await ctx.worktrees.merge({
      repositoryRoot: wtA.repositoryRoot,
      worktreePath: wtA.path,
      branch: wtA.branch,
      commitMessage: 'Winner branch changes',
      agent,
    })
    expect(merged.mergedBranch).toBe('fleet-a')
    expect(merged.mergeCommit.length).toBeGreaterThan(10)
    const logHead = await git(repoRoot, 'log', '-1', '--pretty=%s')
    expect(logHead).toContain('fleet-a')

    // 4. Dispose both worktrees and delete their branches cleanly.
    await ctx.worktrees.remove(wtA.path, { repositoryRoot: wtA.repositoryRoot, branch: wtA.branch, agent })
    await ctx.worktrees.remove(wtB.path, { repositoryRoot: wtB.repositoryRoot, branch: wtB.branch, agent })
    const afterCleanup = await ctx.worktrees.list({ cwd: repoRoot, agent })
    expect(afterCleanup.map(entry => entry.branch)).not.toContain('fleet-a')
    expect(afterCleanup.map(entry => entry.branch)).not.toContain('fleet-b')
  })

  it('aborts conflicting merges cleanly without leaving the source repository dirty', async () => {
    const repoRoot = await repository()
    onTestFinished(() => rm(repoRoot, { recursive: true, force: true }))
    const ctx = await harness(repoRoot)
    onTestFinished(() => ctx.fiber.dispose())
    const agent = testAgent(ctx, repoRoot, 'fleet-conflict-agent')

    const wt = await ctx.worktrees.createDetached({ cwd: repoRoot, agent }, { name: 'fleet-conflict' })
    await writeFile(join(repoRoot, 'tracked.txt'), 'mainline change\n', 'utf8')
    await git(repoRoot, 'add', 'tracked.txt')
    await git(repoRoot, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-m', 'mainline')

    await writeFile(join(wt.path, 'tracked.txt'), 'branch conflicting change\n', 'utf8')

    await expect(ctx.worktrees.merge({
      repositoryRoot: wt.repositoryRoot,
      worktreePath: wt.path,
      branch: wt.branch,
      agent,
    })).rejects.toThrow('merge aborted cleanly')

    const status = await git(repoRoot, 'status', '--porcelain')
    expect(status.trim()).toBe('')
    await ctx.worktrees.remove(wt.path, { repositoryRoot: wt.repositoryRoot, branch: wt.branch, agent })
  })
})
