/** Verifies staged trash directories remain excluded from discovery even when configured as custom roots or via symlinks. */

import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@moonweaveai/cordis'
import SkillRegistry from '@moonweaveai/orsus-skill'
import { afterEach, describe, expect, it } from 'vitest'
import { FileSystemSkillProvider } from '../src/index.ts'

const tempDirs: string[] = []

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('Q02-R4-SKILL-STAGED-DISCOVERY', () => {
  it('excludes .skills-trash-staging when passed directly as a custom root or through a symlink', async () => {
    const home = mkdtempSync(join(tmpdir(), 'orsus-staged-excl-'))
    tempDirs.push(home)
    const stagingDir = join(home, '.skills-trash-staging')
    const stagedSkillDir = join(stagingDir, 'gamma-1234')
    mkdirSync(stagedSkillDir, { recursive: true })
    writeFileSync(
      join(stagedSkillDir, 'SKILL.md'),
      '---\nname: gamma\ndescription: Deleted staged skill\n---\n\nsecret body\n',
      'utf8',
    )
    const symlinkRoot = join(home, 'alias-to-staging')
    symlinkSync(stagingDir, symlinkRoot)

    const ctx = new Context()
    const ctrl = new AbortController()
    let provider: FileSystemSkillProvider | undefined
    try {
      await ctx.plugin(SkillRegistry)
      provider = new FileSystemSkillProvider(
        ctx,
        { signal: ctrl.signal, invalidate: () => undefined },
        {
          includeDefaultRoots: false,
          orsusHome: home,
          agentsHome: join(home, 'agents'),
          customSkillDirs: [stagingDir, symlinkRoot],
          trustProjectRoots: false,
        },
      )
      const listed = await provider.list({ cwd: home, signal: new AbortController().signal })
      const names = (Array.isArray(listed) ? listed : listed.candidates).map(entry => entry.name)
      expect(names).toEqual([])
    } finally {
      ctrl.abort()
      await provider?.dispose()
      await ctx.fiber.dispose()
    }
  })
})
