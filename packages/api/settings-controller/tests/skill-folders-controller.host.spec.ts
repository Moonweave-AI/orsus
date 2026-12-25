/** The `skillFolders` namespace: offers Workspace folders, stores trust for offered ones only, and refuses members. */

import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@moonweaveai/cordis'
import { remoteMethods } from '@moonweaveai/orsus-typert-protocol'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SkillFoldersController } from '../src/skill-folders.ts'

const cleanups: (() => Promise<unknown>)[] = []
afterEach(async () => {
  vi.unstubAllEnvs()
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

async function boot(options: { registry?: boolean } = {}) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'skill-folders-')))
  cleanups.push(() => rm(base, { recursive: true, force: true }))
  vi.stubEnv('ORSUS_HOME', join(base, 'home'))
  vi.stubEnv('ORSUS_AGENTS_HOME', join(base, 'agents'))
  const repo = join(base, 'repo')
  await mkdir(join(repo, '.git'), { recursive: true })
  await mkdir(join(repo, '.agents/skills/alpha'), { recursive: true })
  await writeFile(join(repo, '.agents/skills/alpha/SKILL.md'), '')
  const ctx = new Context()
  cleanups.push(() => ctx.fiber.dispose())
  if (options.registry !== false) {
    ctx.provide('workspaceRegistry', { list: () => [{ path: repo }, { path: repo }, { path: base }] } as never)
  }
  const reload = vi.fn()
  ctx.on('skill-filesystem/reload', reload)
  await ctx.plugin(SkillFoldersController)
  return { ctx, base, repo, reload }
}

describe('skillFolders Remote', () => {
  it('publishes the namespace methods', async () => {
    const { ctx } = await boot()
    expect(ctx.skillFoldersController.typertRemote.namespace).toBe('skillFolders')
    expect(remoteMethods(ctx.skillFoldersController).map(method => method.method)).toEqual(['list', 'trust', 'withdraw'])
  })

  it('offers untrusted Workspace folders, trusts and withdraws them, and reloads providers', async () => {
    const { ctx, repo, reload } = await boot()
    const offered = { trusted: [], untrusted: [{ folder: repo, skills: ['alpha'] }] }
    expect(await ctx.skillFoldersController.list()).toEqual(offered)
    expect(await ctx.skillFoldersController.trust(repo)).toEqual({ trusted: [{ folder: repo, skills: ['alpha'] }], untrusted: [] })
    expect(await ctx.skillFoldersController.withdraw(repo)).toEqual(offered)
    await ctx.skillFoldersController.trust(repo)
    await rm(repo, { recursive: true, force: true })
    expect(await ctx.skillFoldersController.list()).toEqual({ trusted: [{ folder: repo, skills: [] }], untrusted: [] })
    expect(reload).toHaveBeenCalledTimes(3)
  })

  it('refuses a folder it did not offer and reports an unreadable list', async () => {
    const { ctx, base } = await boot()
    await expect(ctx.skillFoldersController.trust(base)).rejects.toMatchObject({ code: 'skill-folders/rejected' })
    await mkdir(join(base, 'home/trusted-skill-folders.json'), { recursive: true })
    await expect(ctx.skillFoldersController.list()).rejects.toMatchObject({ code: 'skill-folders/rejected' })
    await expect(ctx.skillFoldersController.withdraw(base)).rejects.toMatchObject({ code: 'skill-folders/rejected' })
  })

  it('refuses a non-owner caller in every method and trusts nothing', async () => {
    const { ctx, repo, reload } = await boot()
    const controller = ctx.skillFoldersController
    Object.defineProperty(controller['ctx'], 'invocation', { value: { peer: { principal: { kind: 'guest' } } } })
    for (const call of [controller.list(), controller.trust(repo), controller.withdraw(repo)]) {
      await expect(call).rejects.toMatchObject({ code: 'skill-folders/forbidden' })
    }
    expect(reload).not.toHaveBeenCalled()
  })

  it('offers nothing without a Workspace registry', async () => {
    const { ctx } = await boot({ registry: false })
    expect(await ctx.skillFoldersController.list()).toEqual({ trusted: [], untrusted: [] })
  })
})
