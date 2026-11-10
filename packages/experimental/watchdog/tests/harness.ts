/** Shared Host-side fixtures for watchdog tests. */

import { Context } from '@moonweaveai/cordis'
import { createFakeClock, MemoryStorageMedia, mountMemoryStorageDomain } from '@moonweaveai/dsh-agent-loop-testkit'
import SessionStore from '@moonweaveai/dsh-session'
import { WatchdogHostServiceImpl } from '../src/service.ts'
import { watchdogDomainSpec } from '../src/schema.ts'

export const START = 1_700_000_000_000

/** A context with sessions, memory storage, and a real service over a fake clock. */
export async function hostHarness(externalSendTools: readonly string[] = ['send_email']) {
  const ctx = new Context()
  const clock = createFakeClock(new Date(START))
  await ctx.plugin(SessionStore)
  await mountMemoryStorageDomain(ctx, { media: new MemoryStorageMedia() })
  const domain = await ctx.storageDomain.open(watchdogDomainSpec)
  const service = new WatchdogHostServiceImpl(ctx, domain, { clock, externalSendTools })
  return { ctx, clock, domain, service }
}
