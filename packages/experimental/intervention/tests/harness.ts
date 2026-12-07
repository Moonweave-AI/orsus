import { createFakeClock, MemoryStorageMedia, mountMemoryStorageDomain } from '@moonweaveai/cantilune-agent-loop-testkit'
import { Context } from '@moonweaveai/cordis'
import type { NewInboxItem } from '@moonweaveai/cantilune-experimental-human-inbox/types'
import { ResidentId } from '@moonweaveai/cantilune-experimental-resident/types'
import { vi } from 'vitest'
import { Config } from '../src/config.ts'
import { interventionDomainSpec } from '../src/schema.ts'
import { InterventionServiceImpl } from '../src/service.ts'
import type { NotifyRequest } from '../src/types.ts'

/** A Monday at noon UTC: inside working hours and outside quiet hours. */
export const NOON = new Date('2026-12-07T12:00:00.000Z')

export const resident = ResidentId('resident-1')
export const human = 'principal-owner'

/** Strong message: score 0.58 against the default cost. */
export const strong: NotifyRequest = {
  resident, human, audience: 'owner', title: 'Flight moved', body: 'Your flight leaves an hour earlier.',
  value: 0.9, urgency: 0.9, confidence: 0.9,
}

/** Signal 0.15: score 0 against the default cost, so it waits for a digest. */
export const middling: NotifyRequest = { ...strong, title: 'Newsletter', value: 0.5, urgency: 0.5, confidence: 0.6 }

export async function createRig(options: { config?: Partial<Config>; start?: Date; channel?: boolean } = {}) {
  const ctx = new Context()
  const media = new MemoryStorageMedia()
  await mountMemoryStorageDomain(ctx, { media })
  const domain = await ctx.storageDomain.open(interventionDomainSpec)
  const clock = createFakeClock(options.start ?? NOON)
  const posted: NewInboxItem[] = []
  const post = vi.fn((item: NewInboxItem): Promise<unknown> => {
    posted.push(item)
    return Promise.resolve(undefined)
  })
  const sendToChannel = vi.fn((_thread: string, _text: string): Promise<boolean> => Promise.resolve(true))
  const warn = vi.fn<(message: string, error?: unknown) => void>()
  const config = Config(options.config ?? {})
  const service = new InterventionServiceImpl({
    clock, domain, config, post, warn, ...options.channel === true ? { sendToChannel } : {},
  })
  /** Open the domain again over the same storage media, as after a restart. */
  const reopen = async () => {
    await domain.close()
    const second = new Context()
    await mountMemoryStorageDomain(second, { media })
    return second.storageDomain.open(interventionDomainSpec)
  }
  return { ctx, domain, reopen, clock, posted, post, sendToChannel, warn, service, config }
}
