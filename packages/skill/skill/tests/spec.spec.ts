import { describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import SkillRegistry, { parseSkillSpec, type SkillCandidate, type SkillProvider, type SkillReviewRecord } from '../src/index.ts'

const base = { name: 'a-skill', description: 'Does a thing.' }

describe('parseSkillSpec', () => {
  it('keeps pre-specification skills loading under lenient parsing', () => {
    const result = parseSkillSpec({
      ...base, license: '', compatibility: 5, 'allowed-tools': ['Read', 'Grep'], metadata: { nested: { a: 1 } },
    }, { directoryName: 'other-dir' })
    expect(result).toMatchObject({ ok: true, fields: { allowedTools: ['Read', 'Grep'], metadata: { nested: { a: 1 } } } })
    expect(result.ok && result.warnings.length).toBe(3)
  })

  it('drops invalid optional fields with warnings', () => {
    const result = parseSkillSpec({ ...base, 'allowed-tools': 5, metadata: [1], compatibility: 'c'.repeat(501) })
    expect(result.ok && result.fields).toEqual(base)
    expect(result.ok && result.warnings).toHaveLength(3)
  })

  it('treats a blank allowed-tools string as absent', () => {
    expect(parseSkillSpec({ ...base, 'allowed-tools': '  ' })).toMatchObject({ ok: true, fields: base })
  })

  it('reports every error of a non-string name and description together', () => {
    expect(parseSkillSpec({ name: 3, description: '' })).toEqual({
      ok: false,
      errors: ['frontmatter requires a non-empty string "name"', 'frontmatter requires a non-empty string "description"'],
    })
  })

  it('fails strictly on invalid optional fields', () => {
    const result = parseSkillSpec({ ...base, metadata: 'x', 'allowed-tools': ['Read'] }, { strict: true })
    expect(result.ok).toBe(false)
  })
})

function provider(overrides: Partial<SkillProvider> & { candidate?: Partial<SkillCandidate> } = {}): SkillProvider {
  const { candidate, ...rest } = overrides
  const entry: SkillCandidate = {
    name: 'a-skill', description: 'x', invocation: { modelInvocable: true, userInvocable: true },
    source: 'custom', provider: 'p', rank: 1, locator: 'l', license: 'MIT', compatibility: 'any', allowedTools: ['Read'],
    publication: { publisher: 'acme', version: '1', digest: 'sha256:1' }, ...candidate,
  }
  return { name: 'p', list: () => Promise.resolve([entry]), get: vi.fn(() => Promise.resolve(undefined)), ...rest }
}

describe('SkillRegistry', () => {
  it('reports specification fields and publication without loading any body', async () => {
    const ctx = new Context()
    await ctx.plugin(SkillRegistry)
    const get = vi.fn(() => Promise.resolve(undefined))
    ctx.skills.registerProvider(() => provider({ get }))
    expect(await ctx.skills.list()).toMatchObject([{
      license: 'MIT', compatibility: 'any', allowedTools: ['Read'], publication: { publisher: 'acme' },
    }])
    expect(get).not.toHaveBeenCalled()
    await ctx.fiber.dispose()
  })

  it('carries specification fields of runtime skills', async () => {
    const ctx = new Context()
    await ctx.plugin(SkillRegistry)
    ctx.skills.register({
      name: 'runtime-skill', description: 'x', source: 'runtime', content: 'b', license: 'MIT', compatibility: 'any',
      allowedTools: ['Read'], publication: { publisher: 'p', version: '1', digest: 'd' },
    })
    expect(await ctx.skills.list()).toMatchObject([{ name: 'runtime-skill', license: 'MIT', publication: { digest: 'd' } }])
    await ctx.fiber.dispose()
  })

  it('answers resource reads only from providers that serve them', async () => {
    const ctx = new Context()
    await ctx.plugin(SkillRegistry)
    ctx.skills.registerProvider(() => provider())
    expect(await ctx.skills.readResource('a-skill', 'scripts/x.sh')).toBeUndefined()
    await expect(ctx.skills.readResource('a-skill', '../x')).rejects.toThrow('must be relative')
    await ctx.fiber.dispose()
  })

  it('routes resource reads to the provider with the abort signal', async () => {
    const ctx = new Context()
    await ctx.plugin(SkillRegistry)
    const readResource = vi.fn(() => Promise.resolve('text'))
    ctx.skills.registerProvider(() => provider({ readResource }))
    expect(await ctx.skills.readResource('a-skill', 'references/x.md')).toBe('text')
    const aborted = AbortSignal.abort(new Error('stop'))
    await expect(ctx.skills.readResource('a-skill', 'references/x.md', { signal: aborted })).rejects.toThrow('stop')
    await ctx.fiber.dispose()
  })

  it('logs a review, contains listener failures, and refreshes the catalog', async () => {
    const ctx = new Context()
    await ctx.plugin(SkillRegistry)
    const reviewer = { kind: 'human', via: 'command', sessionId: 's1', commandId: 'cmd-1' } as const
    const record: SkillReviewRecord = { action: 'approve', name: 'a-skill', digest: 'd', reviewer, publisher: 'p', version: '1', at: 'now' }
    const review = vi.fn((decision: unknown) => Promise.resolve(decision === undefined ? undefined : record))
    const disposeAuthority = ctx.skills.registerReviewAuthority({ confirm: () => reviewer })
    ctx.skills.registerProvider(() => provider({ pendingReviews: () => Promise.resolve([]), review }))
    ctx.skills.registerProvider(() => ({ ...provider(), name: 'q', pendingReviews: () => Promise.resolve([]), review: () => Promise.resolve(undefined) }))
    const info = vi.spyOn(ctx.logger, 'info').mockImplementation(() => {})
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    ctx.on('skills/reviewed', () => { throw new Error('sink down') })
    // Audit sinks may be asynchronous even though the event type returns void.
    // oxlint-disable-next-line typescript/no-misused-promises
    ctx.on('skills/reviewed', () => Promise.reject(new Error('sink rejected')))
    expect(await ctx.skills.review({ action: 'approve', name: 'a-skill', digest: 'd' })).toBe(record)
    expect(review).toHaveBeenCalledWith({ action: 'approve', name: 'a-skill', digest: 'd' }, reviewer, expect.anything())
    await Promise.resolve()
    expect(info).toHaveBeenCalledWith(expect.stringContaining('skill review approve: a-skill'))
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('sink down'))
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('sink rejected'))
    await disposeAuthority()
    await expect(ctx.skills.review({ action: 'approve', name: 'a-skill', digest: 'd' })).rejects.toThrow('no human submitted this decision')
    await ctx.fiber.dispose()
  })

  it('refuses a decision no registered authority confirms, and reaches no provider', async () => {
    const ctx = new Context()
    await ctx.plugin(SkillRegistry)
    const review = vi.fn(() => Promise.resolve(undefined))
    ctx.skills.registerProvider(() => provider({ pendingReviews: () => Promise.resolve([]), review }))
    const unrelated = { confirm: vi.fn(() => undefined) }
    ctx.skills.registerReviewAuthority(unrelated)
    const decision = { action: 'approve', name: 'a-skill', digest: 'd' } as const
    await expect(ctx.skills.review(decision)).rejects.toThrow('refused')
    expect(unrelated.confirm).toHaveBeenCalledWith(decision)
    expect(review).not.toHaveBeenCalled()
    await ctx.fiber.dispose()
  })

  it('aggregates pending reviews from every supporting provider', async () => {
    const ctx = new Context()
    await ctx.plugin(SkillRegistry)
    const entry = (name: string) => ({ name, state: 'unreviewed' as const, provider: 'p', publication: { publisher: 'a', version: '1', digest: 'd' } })
    ctx.skills.registerProvider(() => provider({ pendingReviews: () => Promise.resolve([entry('zeta'), entry('alpha')]), review: () => Promise.resolve(undefined) }))
    expect((await ctx.skills.pendingReviews()).map(item => item.name)).toEqual(['alpha', 'zeta'])
    await ctx.fiber.dispose()
  })
})
