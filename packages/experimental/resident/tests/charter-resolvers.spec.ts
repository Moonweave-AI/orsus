import { describe, expect, it, vi } from 'vitest'
import { CharterVerificationFailed } from '../src/index.ts'
import type { CharterResolver } from '../src/index.ts'
import { CharterResolvers } from '../src/charter-resolvers.ts'
import { approval } from './harness.ts'

const page = { spaceId: 'space-1', pageId: 'persona-1' }

describe('exists', () => {
  it('resolves when any resolver that implements the check confirms', async () => {
    const resolvers = new CharterResolvers()
    resolvers.register({ hasSkill: () => false })
    resolvers.register({ hasPreset: () => true })
    resolvers.register({ hasSkill: async name => name === 'digest' })
    expect(await resolvers.exists('skill', r => r.hasSkill?.('digest'))).toBe(true)
    expect(await resolvers.exists('skill', r => r.hasSkill?.('other'))).toBe(false)
  })

  it('stops asking after the first confirmation', async () => {
    const resolvers = new CharterResolvers()
    const second = vi.fn(() => true)
    resolvers.register({ hasPreset: () => true })
    resolvers.register({ hasPreset: second })
    await resolvers.exists('preset', r => r.hasPreset?.('default'))
    expect(second).not.toHaveBeenCalled()
  })

  it('refuses to guess when no resolver implements the check', async () => {
    const resolvers = new CharterResolvers()
    resolvers.register({ hasPreset: () => true })
    const failure = await resolvers.exists('skill', r => r.hasSkill?.('x')).catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(CharterVerificationFailed)
    expect(failure).toMatchObject({ code: 'verification-failed', check: 'skill' })
    expect((failure as Error).message).toBe('The charter skill check could not run: no resolver is registered for it. Nothing was written.')
  })

  it.each([
    ['throws', (): boolean => { throw new Error('boom') }],
    ['rejects', (): Promise<boolean> => Promise.reject(new Error('boom'))],
  ])('reports a resolver that %s as a verification failure with its cause', async (_label, hasPreset) => {
    const resolvers = new CharterResolvers()
    resolvers.register({ hasPreset })
    const failure = await resolvers.exists('preset', r => r.hasPreset?.('default')).catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(CharterVerificationFailed)
    expect((failure as CharterVerificationFailed).cause).toEqual(new Error('boom'))
    expect((failure as Error).message).toContain('the resolver failed (Error: boom)')
  })

  it('stops using a resolver once it is removed, and removing twice is harmless', async () => {
    const resolvers = new CharterResolvers()
    const remove = resolvers.register({ hasPreset: () => true })
    remove()
    remove()
    await expect(resolvers.exists('preset', r => r.hasPreset?.('default'))).rejects.toBeInstanceOf(CharterVerificationFailed)
  })

  it('forgets every resolver on clear', async () => {
    const resolvers = new CharterResolvers()
    resolvers.register({ hasPreset: () => true })
    resolvers.clear()
    await expect(resolvers.exists('preset', r => r.hasPreset?.('default'))).rejects.toBeInstanceOf(CharterVerificationFailed)
  })
})

describe('verifyApproval', () => {
  it('accepts when every answering resolver accepts and ignores the others', async () => {
    const resolvers = new CharterResolvers()
    resolvers.register({ hasPreset: () => true })
    resolvers.register({ verifyApproval: () => 'accepted' })
    resolvers.register({ verifyApproval: async () => 'accepted' as const })
    expect(await resolvers.verifyApproval(approval, page)).toBe('accepted')
  })

  it('returns the first rejecting verdict without asking later resolvers', async () => {
    const resolvers = new CharterResolvers()
    const later = vi.fn<NonNullable<CharterResolver['verifyApproval']>>(() => 'accepted')
    resolvers.register({ verifyApproval: () => 'accepted' })
    resolvers.register({ verifyApproval: () => 'not-human' })
    resolvers.register({ verifyApproval: later })
    expect(await resolvers.verifyApproval(approval, page)).toBe('not-human')
    expect(later).not.toHaveBeenCalled()
  })

  it('hands the resolver the approval, the persona page, and any amendment payload', async () => {
    const resolvers = new CharterResolvers()
    const seen = vi.fn<NonNullable<CharterResolver['verifyApproval']>>(() => 'accepted')
    resolvers.register({ verifyApproval: seen })
    await resolvers.verifyApproval(approval, page)
    expect(seen).toHaveBeenCalledWith(approval, page)
    const amendment = { capabilities: { model: 'openai/gpt-5' } }
    await resolvers.verifyApproval(approval, page, amendment)
    expect(seen).toHaveBeenLastCalledWith(approval, page, amendment)
  })

  it('fails when nobody can judge or the judge fails', async () => {
    const resolvers = new CharterResolvers()
    await expect(resolvers.verifyApproval(approval, page)).rejects.toMatchObject({ code: 'verification-failed', check: 'approval' })
    resolvers.register({ verifyApproval: () => { throw new Error('directory offline') } })
    await expect(resolvers.verifyApproval(approval, page)).rejects.toMatchObject({
      code: 'verification-failed',
      cause: new Error('directory offline'),
    })
  })
})
