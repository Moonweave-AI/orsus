import { Context } from '@moonweaveai/cordis'
import { mountMemoryStorageDomain } from '@moonweaveai/cantilune-agent-loop-testkit'
import * as memberPreferences from '@moonweaveai/cantilune-member-preferences'
import SystemPrompt from '@moonweaveai/cantilune-system-prompt'
import { afterEach, describe, expect, it } from 'vitest'
import * as replyLanguage from '../src/index.ts'

const hosts: Context[] = []
afterEach(async () => { await Promise.all(hosts.splice(0).map(ctx => ctx.fiber.dispose())) })

async function boot(): Promise<Context> {
  const ctx = new Context()
  hosts.push(ctx)
  await ctx.plugin(SystemPrompt, {})
  await mountMemoryStorageDomain(ctx)
  await memberPreferences.apply(ctx)
  await ctx.plugin(replyLanguage, { member: 'owner' })
  return ctx
}

const contextText = async (ctx: Context): Promise<string> =>
  (await ctx.systemPrompt.assemble()).contexts.find(entry => entry.name === 'reply-language')?.text ?? ''

describe('reply-language context', () => {
  it('adds nothing until the member chooses a language', async () => {
    const ctx = await boot()
    expect(await contextText(ctx)).toBe('')
    await ctx.memberPreferences.update('owner', { replyLanguage: 'match-interface' })
    expect(await contextText(ctx)).toBe('')
  })

  it('follows the stored preference on the next assembly', async () => {
    const ctx = await boot()
    await ctx.memberPreferences.update('owner', { replyLanguage: 'en' })
    expect(await contextText(ctx)).toContain('Reply in English')
    await ctx.memberPreferences.update('owner', { replyLanguage: 'match-interface', region: { interfaceLanguage: 'zh' } })
    expect(await contextText(ctx)).toContain('Simplified Chinese')
    await ctx.memberPreferences.update('owner', { replyLanguage: 'match-message' })
    expect(await contextText(ctx)).toBe('')
  })

  it('scopes reply language to the active signed-in account identity', async () => {
    const ctx = await boot()
    await ctx.memberPreferences.update('account-alice', { replyLanguage: 'zh' })
    await ctx.memberPreferences.update('account-bob', { replyLanguage: 'en' })
    const emitIdentity = (payload: { userId: string } | null): void => {
      ;(ctx as { emit: (event: string, data: { userId: string } | null) => void }).emit('cantilune-account/identity-changed', payload)
    }
    emitIdentity({ userId: 'alice' })
    expect(await contextText(ctx)).toContain('Simplified Chinese')
    emitIdentity({ userId: 'bob' })
    expect(await contextText(ctx)).toContain('Reply in English')
    emitIdentity(null)
    expect(await contextText(ctx)).toBe('')
  })

  it('prefers the verified peer principal over the owner identity', async () => {
    const ctx = await boot()
    await ctx.memberPreferences.update('owner', { replyLanguage: 'en' })
    await ctx.memberPreferences.update('peer-principal', { replyLanguage: 'zh' })
    const provide = (name: string, value: object): void => { ctx.provide(name as never, value as never) }
    provide('invocation', { peer: { id: 'peer-1' } })
    provide('verifiedSpaceMember', (peer: { id: string }) => (peer.id === 'peer-1' ? { principalId: 'peer-principal' } : null))
    expect(await contextText(ctx)).toContain('Simplified Chinese')
  })

  it('falls back to the configured member when the peer is not verified', async () => {
    const ctx = await boot()
    await ctx.memberPreferences.update('owner', { replyLanguage: 'en' })
    const provide = (name: string, value: object): void => { ctx.provide(name as never, value as never) }
    provide('invocation', { peer: { id: 'unknown' } })
    provide('verifiedSpaceMember', () => null)
    expect(await contextText(ctx)).toContain('Reply in English')
  })
})
