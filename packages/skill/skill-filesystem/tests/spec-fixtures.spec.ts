import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { parse as parseYaml } from 'yaml'
import { Context } from '@moonweaveai/cordis'
import SkillRegistry, { parseSkillSpec } from '@moonweaveai/cantilune-skill'
import * as SkillFileSystem from '../src/index.ts'

const FIXTURES = fileURLToPath(new URL('./fixtures/spec/', import.meta.url))

/** Specification violations that make a skill invalid even under lenient parsing. */
const HARD_ERRORS = new Set([
  'name-uppercase', 'name-leading-hyphen', 'name-consecutive-hyphens', 'name-too-long', 'description-missing', 'description-too-long',
])

async function frontmatterOf(directory: string): Promise<Record<string, unknown>> {
  const text = await readFile(join(directory, 'SKILL.md'), 'utf8')
  const yaml = /^---\n([\s\S]*?)\n---/u.exec(text)?.[1] ?? ''
  return parseYaml(yaml) as Record<string, unknown>
}

async function names(kind: 'valid' | 'invalid'): Promise<string[]> {
  return (await readdir(join(FIXTURES, kind))).sort()
}

describe('Agent Skills specification fixtures', () => {
  it('accepts every valid fixture under strict parsing', async () => {
    for (const name of await names('valid')) {
      const result = parseSkillSpec(await frontmatterOf(join(FIXTURES, 'valid', name)), { strict: true, directoryName: name })
      expect(result, name).toMatchObject({ ok: true, warnings: [] })
    }
  })

  it('splits the allowed-tools string and keeps the metadata mapping', async () => {
    const result = parseSkillSpec(await frontmatterOf(join(FIXTURES, 'valid/full-skill')), { strict: true, directoryName: 'full-skill' })
    expect(result).toMatchObject({
      ok: true,
      fields: {
        license: 'Apache-2.0',
        compatibility: 'Needs python3 and network access.',
        allowedTools: ['Bash(git:*)', 'Read'],
        metadata: { author: 'example-org', version: '1.0' },
      },
    })
  })

  it('rejects every invalid fixture under strict parsing with its documented reason', async () => {
    const expected = JSON.parse(await readFile(join(FIXTURES, 'expected.json'), 'utf8')) as Record<string, string>
    const cases = await names('invalid')
    expect(cases).toEqual(Object.keys(expected).sort())
    for (const name of cases) {
      const result = parseSkillSpec(await frontmatterOf(join(FIXTURES, 'invalid', name)), { strict: true, directoryName: name })
      expect(result.ok, name).toBe(false)
      expect(result.ok ? [] : result.errors.join('\n'), name).toContain(expected[name])
    }
  })

  it('keeps pre-specification skills loading when only optional fields are wrong, and refuses hard violations', async () => {
    const ctx = new Context()
    await ctx.plugin(SkillRegistry)
    await ctx.plugin(SkillFileSystem, {
      dshHome: join(FIXTURES, '.none/dsh'), agentsHome: join(FIXTURES, '.none/agents'), watch: false,
      includeDefaultRoots: false, customSkillDirs: [join(FIXTURES, 'valid'), join(FIXTURES, 'invalid')],
    })
    try {
      const listed = (await ctx.skills.list()).map(skill => skill.name)
      const lenient = (await names('invalid')).filter(name => !HARD_ERRORS.has(name) && name !== 'name-directory-mismatch')
      expect(listed.sort()).toEqual(['full-skill', 'minimal-skill', 'other-name', ...lenient].sort())
      const full = (await ctx.skills.list()).find(skill => skill.name === 'full-skill')
      expect(full).toMatchObject({ license: 'Apache-2.0', allowedTools: ['Bash(git:*)', 'Read'] })
      const dropped = (await ctx.skills.list()).find(skill => skill.name === 'compatibility-too-long')
      expect(dropped?.compatibility).toBeUndefined()
    } finally {
      await ctx.fiber.dispose()
    }
  })
})
