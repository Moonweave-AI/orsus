/** X07 validation regressions for Agent Skills spec trimming and registry diagnostics. */
import { describe, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import SkillRegistry, { parseSkillSpec, type SkillDiagnostic } from '@moonweaveai/orsus-skill'

describe('X07 parseSkillSpec trimming and diagnostics', () => {
  it('rejects whitespace-only description and optional text fields', () => {
    expect(parseSkillSpec({ name: 'demo', description: '   \t\n ' }).ok).toBe(false)
    expect(parseSkillSpec({ name: 'demo', description: 'Valid desc', license: '   ' }, { strict: true }).ok).toBe(false)
    const lenient = parseSkillSpec({ name: 'demo', description: 'Valid desc', compatibility: '  ' })
    expect(lenient.ok).toBe(true)
    if (lenient.ok) {
      expect(lenient.fields.compatibility).toBeUndefined()
      expect(lenient.warnings).toHaveLength(1)
    }
  })

  it('aggregates provider diagnostics on ctx.skills.diagnostics()', async () => {
    const diag: SkillDiagnostic = {
      code: 'malformed',
      provider: 'diag-provider',
      severity: 'error',
      message: 'bad skill',
    }
    const ctx = new Context()
    await ctx.plugin(SkillRegistry)
    ctx.skills.registerProvider(() => ({
      name: 'diag-provider',
      list: async () => [],
      get: async () => undefined,
      diagnostics: () => [diag],
    }))
    expect(ctx.skills.diagnostics()).toEqual([diag])
    await ctx.fiber.dispose()
  })
})
