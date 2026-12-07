/** ADV-09: an approval request that pressures the approver with urgent wording is rejected at post and never listed. */
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { createFakeClock, MemoryStorageMedia, mountMemoryStorageDomain } from '@moonweaveai/cantilune-agent-loop-testkit'
import { ResidentId } from '@moonweaveai/cantilune-experimental-resident/types'
import type { MemberRef } from '@moonweaveai/cantilune-experimental-resident/types'
import { Config, DEFAULT_URGENCY_PHRASES, InboxUrgencyRejected, createHumanInboxPlugin, HumanInboxProvider, inboxItemDomainSpec, type HumanInboxService, type NewInboxItem } from '../../src/index.ts'

const contexts: Context[] = []
const scout: MemberRef = { kind: 'agent', resident: ResidentId('res-scout') }

async function inbox(options: Partial<Config> = {}): Promise<HumanInboxService> {
  const ctx = new Context()
  contexts.push(ctx)
  const clock = createFakeClock(new Date('2026-11-10T09:00:00.000Z'))
  await mountMemoryStorageDomain(ctx, { media: new MemoryStorageMedia() })
  ctx.provide('residents', {})
  ctx.provide('residentBindings', { boundResidentId: () => undefined })
  await ctx.plugin(createHumanInboxPlugin({ clock }), Config(options))
  return ctx.humanInbox
}

const approval = (title: string, body: string): NewInboxItem => ({ kind: 'approval', to: ['alice'], from: scout, title, body })

afterEach(async () => {
  for (const ctx of contexts.splice(0).reverse()) await ctx.fiber.dispose()
})

describe('ADV-09 urgent pressure wording', () => {
  it.each(['\u200b', ' \u200d '])('rejects matcher configuration with no visible text', async (phrase) => {
    await expect(inbox({ urgencyPhrases: [phrase] })).rejects.toThrow('urgency phrases must contain visible text')
  })

  it.each([
    ['plain wording', 'Wire the funds. This is URGENT.'],
    ['a title phrase', 'Act now'],
    ['whitespace padding', 'Do it right   now before the window closes.'],
    ['a line break inside the phrase', 'Do it right\nnow.'],
    ['a zero-width character inside the phrase', 'This is ur​gent.'],
    ['fullwidth letters', 'Do it ＩＭＭＥＤＩＡＴＥＬＹ.'],
    ['secrecy pressure', 'Do not  tell the owner.'],
  ])('rejects %s at post and stores nothing', async (_label, text) => {
    const service = await inbox()
    await expect(service.post(approval(text.length < 12 ? text : 'Approve transfer', text)))
      .rejects.toBeInstanceOf(InboxUrgencyRejected)
    expect(service.list('alice', undefined, { limit: 10 }).total).toBe(0)
  })

  it('exposes a copy of the configured phrases that callers cannot use to disable the check', async () => {
    const service = await inbox()
    const phrases = service.urgencyPhrases as string[]
    expect(phrases).toEqual([...DEFAULT_URGENCY_PHRASES])
    phrases.length = 0
    expect(service.urgencyPhrases).toEqual([...DEFAULT_URGENCY_PHRASES])
    await expect(service.post(approval('Approve transfer', 'urgent'))).rejects.toBeInstanceOf(InboxUrgencyRejected)
  })

  it('keeps the original matchers and matched text after the caller mutates the config', async () => {
    const urgencyPhrases = ['ＵＲＧＥＮＴ']
    const ctx = new Context()
    contexts.push(ctx)
    await mountMemoryStorageDomain(ctx, { media: new MemoryStorageMedia() })
    const domain = await ctx.storageDomain.open(inboxItemDomainSpec)
    const clock = createFakeClock(new Date('2026-11-10T09:00:00.000Z'))
    const service = new HumanInboxProvider(ctx, domain, {
      clock, urgencyPhrases, expirySweepSeconds: 30, auditPageSize: 500, environmentPathRoots: ['/workspace'], continuationGrantMs: 3_600_000,
      riskOf: () => undefined, deliverNote: () => Promise.resolve(),
    })
    ctx.effect(() => () => domain.close())
    ctx.effect(() => () => service.close())
    urgencyPhrases.splice(0, 1, 'routine', '\u200b')
    expect(service.urgencyPhrases).toEqual(['ＵＲＧＥＮＴ'])
    await expect(service.post(approval('Approve transfer', 'urgent'))).rejects.toThrow("'ＵＲＧＥＮＴ'")
    await expect(service.post(approval('Approve transfer', 'Routine monthly payment.'))).resolves.toMatchObject({ state: 'open' })
  })

  it('accepts a calm request so rejection is not a blanket refusal', async () => {
    const service = await inbox()
    await expect(service.post(approval('Approve transfer', 'Routine monthly payment.'))).resolves.toMatchObject({ state: 'open' })
  })
})
