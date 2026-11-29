import { Context } from '@moonweaveai/cordis'
import { mountMemoryStorageDomain } from '@moonweaveai/dsh-agent-loop-testkit'
import * as memberPreferences from '@moonweaveai/dsh-member-preferences'
import SystemPrompt from '@moonweaveai/dsh-system-prompt'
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
})
