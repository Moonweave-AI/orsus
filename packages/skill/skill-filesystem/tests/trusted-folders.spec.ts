/** Folder trust kept in the Harness home: exact real paths, fail closed, and catalogs that follow a change at once. */

import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@moonweaveai/cordis'
import SkillRegistry from '@moonweaveai/orsus-skill'
import { afterEach, describe, expect, it } from 'vitest'
import * as SkillFileSystem from '../src/index.ts'
import { projectSkillFolder, TRUSTED_FOLDERS_FILE, TrustedFolders } from '../src/index.ts'

const cleanups: (() => Promise<unknown>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

async function scratch() {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'skill-trust-')))
  cleanups.push(() => rm(base, { recursive: true, force: true }))
  return base
}

async function project(dir: string, name: string) {
  await mkdir(join(dir, '.git'), { recursive: true })
  await mkdir(join(dir, '.agents/skills', name), { recursive: true })
  await writeFile(join(dir, '.agents/skills', name, 'SKILL.md'), `---\nname: ${name}\ndescription: d\n---\n\nbody\n`)
}

describe('TrustedFolders', () => {
  it('trusts exactly the chosen real folder, keeps it on disk, and withdraws it', async () => {
    const base = await scratch()
    const chosen = join(base, 'repo')
    await mkdir(join(chosen, 'child'), { recursive: true })
    await symlink(chosen, join(base, 'link'))
    const trusted = new TrustedFolders(join(base, 'home'))
    expect(await trusted.list()).toEqual([])
    expect(await trusted.has(chosen)).toBe(false)

    await trusted.add(join(base, 'link'))
    await trusted.add(chosen)
    expect(await new TrustedFolders(join(base, 'home')).list()).toEqual([chosen])
    expect(await trusted.has(join(base, 'link'))).toBe(true)
    expect(await trusted.has(join(chosen, 'child'))).toBe(false)
    expect(await trusted.has(base)).toBe(false)
    expect(await trusted.has(join(base, 'missing'))).toBe(false)

    await trusted.remove(chosen)
    expect(await trusted.has(chosen)).toBe(false)
    expect(JSON.parse(await readFile(join(base, 'home', TRUSTED_FOLDERS_FILE), 'utf8'))).toEqual({ version: 1, folders: [] })
  })

  it('refuses a file, a missing folder, and an unreadable list without overwriting it', async () => {
    const base = await scratch()
    const trusted = new TrustedFolders(base)
    await writeFile(join(base, 'file'), '')
    await expect(trusted.add(join(base, 'file'))).rejects.toThrow('not a directory')
    await expect(trusted.add(join(base, 'missing'))).rejects.toThrow('ENOENT')
    for (const text of ['{', '"x"', 'null', '{"folders":[1]}']) {
      await writeFile(join(base, TRUSTED_FOLDERS_FILE), text)
      await expect(trusted.list()).rejects.toThrow()
      await expect(trusted.add(base)).rejects.toThrow()
      expect(await readFile(join(base, TRUSTED_FOLDERS_FILE), 'utf8')).toBe(text)
    }
    await rm(join(base, TRUSTED_FOLDERS_FILE))
    await mkdir(join(base, TRUSTED_FOLDERS_FILE))
    await expect(trusted.list()).rejects.toThrow('EISDIR')
  })
})

describe('projectSkillFolder', () => {
  it('names the project root and its skills, and ignores folders without any', async () => {
    const base = await scratch()
    await project(join(base, 'repo'), 'alpha')
    await mkdir(join(base, 'repo/.orsus/skills/.hidden'), { recursive: true })
    await mkdir(join(base, 'repo/.orsus/skills/empty'), { recursive: true })
    await writeFile(join(base, 'repo/.orsus/skills/flat.md'), '')
    await writeFile(join(base, 'repo/.orsus/skills/notes.txt'), '')
    await mkdir(join(base, 'repo/sub'), { recursive: true })
    await mkdir(join(base, 'plain'), { recursive: true })
    expect(await projectSkillFolder(join(base, 'repo/sub'))).toEqual({ folder: join(base, 'repo'), skills: ['alpha', 'flat'] })
    expect(await projectSkillFolder(join(base, 'repo'), [join(base, 'repo/.agents/skills')]))
      .toEqual({ folder: join(base, 'repo'), skills: ['flat'] })
    expect(await projectSkillFolder(join(base, 'plain'), [join(base, 'nowhere')])).toBeUndefined()
    expect(await projectSkillFolder(join(base, 'missing'))).toBeUndefined()
    // A skills location that is a file, not a folder, holds no skills.
    await mkdir(join(base, 'odd/.git'), { recursive: true })
    await mkdir(join(base, 'odd/.orsus'), { recursive: true })
    await writeFile(join(base, 'odd/.orsus/skills'), '')
    expect(await projectSkillFolder(join(base, 'odd'))).toBeUndefined()
  })
})

describe('skill-filesystem with trusted folders', () => {
  it('loads a folder once a person trusts it and unloads it on withdrawal, without a restart', async () => {
    const base = await scratch()
    const repo = join(base, 'repo')
    await project(repo, 'alpha')
    const home = join(base, 'home')
    const ctx = new Context()
    cleanups.push(() => ctx.fiber.dispose())
    await ctx.plugin(SkillRegistry)
    await ctx.plugin(SkillFileSystem, { orsusHome: home, agentsHome: join(base, 'agents'), watch: false })
    const names = async () => (await ctx.skills.list({ cwd: repo })).map(item => item.name)
    expect(await names()).not.toContain('alpha')

    const trusted = new TrustedFolders(home)
    await trusted.add(repo)
    ctx.emit('skill-filesystem/reload')
    expect(await names()).toContain('alpha')

    await trusted.remove(repo)
    ctx.emit('skill-filesystem/reload')
    expect(await names()).not.toContain('alpha')

    await writeFile(join(home, TRUSTED_FOLDERS_FILE), '{')
    ctx.emit('skill-filesystem/reload')
    expect(await names()).not.toContain('alpha')
  })
})
