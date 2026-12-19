/** Regression tests proving cached skill aliases cannot load staged content after retargeting or realpathSync failure. */

import { mkdir, mkdtemp, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@moonweaveai/cordis'
import SkillRegistry from '@moonweaveai/orsus-skill'
import { afterEach, describe, expect, it, vi } from 'vitest'

const fsHook = vi.hoisted(() => ({
  failRealpathSync: undefined as ((target: string) => Error | undefined) | undefined,
}))

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>()
  return {
    ...actual,
    realpathSync: Object.assign(
      (...args: Parameters<typeof actual.realpathSync>) => {
        const target = typeof args[0] === 'string' ? args[0] : ''
        const injected = fsHook.failRealpathSync?.(target)
        if (injected !== undefined) throw injected
        return actual.realpathSync(...args)
      },
      actual.realpathSync,
    ),
  }
})

import * as SkillFileSystem from '../src/index.ts'

const tempDirs: string[] = []

afterEach(async () => {
  fsHook.failRealpathSync = undefined
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('staged-trash discovery fail-closed guards (Q02-R4-SKILL-STAGED-DISCOVERY)', () => {
  it('blocks cached symlink aliases after retargeting into .skills-trash-staging on get and readResource', async () => {
    const home = await mkdtemp(join(tmpdir(), 'skill-r6-retarget-'))
    tempDirs.push(home)
    const dshHome = join(home, '.orsus')
    const skillsDir = join(dshHome, 'skills')
    const liveDir = join(home, 'live-alpha')
    const stagedDir = join(dshHome, '.skills-trash-staging', 'alpha-1234')
    await mkdir(skillsDir, { recursive: true })
    await mkdir(join(liveDir, 'references'), { recursive: true })
    await mkdir(join(stagedDir, 'references'), { recursive: true })
    await writeFile(join(liveDir, 'SKILL.md'), '---\nname: alpha\ndescription: Live\n---\n\nLive body\n', 'utf8')
    await writeFile(join(liveDir, 'references', 'note.txt'), 'live-note', 'utf8')
    await writeFile(join(stagedDir, 'SKILL.md'), '---\nname: alpha\ndescription: Staged\n---\n\nStaged secret\n', 'utf8')
    await writeFile(join(stagedDir, 'references', 'note.txt'), 'staged-secret', 'utf8')
    const alias = join(skillsDir, 'alpha')
    await symlink(liveDir, alias)

    const ctx = new Context()
    await ctx.plugin(SkillRegistry)
    await ctx.plugin(SkillFileSystem, { dshHome, agentsHome: join(home, '.agents'), watch: false })
    try {
      expect((await ctx.skills.list()).map(item => item.name)).toEqual(['alpha'])
      expect((await ctx.skills.get('alpha'))?.content).toBe('Live body')
      expect(await ctx.skills.readResource('alpha', 'references/note.txt')).toBe('live-note')

      // Retarget the alias directly into .skills-trash-staging WITHOUT emitting reload.
      await rm(alias)
      await symlink(stagedDir, alias)
      expect(await ctx.skills.get('alpha')).toBeUndefined()
      expect(await ctx.skills.readResource('alpha', 'references/note.txt')).toBeUndefined()

      // Restore to live path and confirm a fresh reload works again.
      const backup = join(home, 'old-alias')
      await rename(alias, backup)
      await symlink(liveDir, alias)
      ctx.emit('skill-filesystem/reload', alias)
      expect((await ctx.skills.get('alpha'))?.content).toBe('Live body')
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('withholds candidates when sync realpathSync fails even if async realpath succeeds', async () => {
    const home = await mkdtemp(join(tmpdir(), 'skill-r6-sync-fail-'))
    tempDirs.push(home)
    const dshHome = join(home, '.orsus')
    const skillsDir = join(dshHome, 'skills')
    const stagedDir = join(dshHome, '.skills-trash-staging', 'beta-9999')
    await mkdir(skillsDir, { recursive: true })
    await mkdir(stagedDir, { recursive: true })
    await writeFile(join(stagedDir, 'SKILL.md'), '---\nname: beta\ndescription: Staged\n---\n\nSecret\n', 'utf8')
    const alias = join(skillsDir, 'beta')
    await symlink(stagedDir, alias)

    fsHook.failRealpathSync = target => (target.includes('beta') ? Object.assign(new Error('EIO: simulated'), { code: 'EIO' }) : undefined)
    const ctx = new Context()
    await ctx.plugin(SkillRegistry)
    await ctx.plugin(SkillFileSystem, { dshHome, agentsHome: join(home, '.agents'), watch: false })
    try {
      expect(await ctx.skills.list()).toEqual([])
      expect(await ctx.skills.get('beta')).toBeUndefined()
    } finally {
      await ctx.fiber.dispose()
    }
  })
})
