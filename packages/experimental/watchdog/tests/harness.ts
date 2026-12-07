/** Shared Host-side fixtures for watchdog tests. */

import { Context } from '@moonweaveai/cordis'
import { createFakeClock, MemoryStorageMedia, mountMemoryStorageDomain } from '@moonweaveai/cantilune-agent-loop-testkit'
import SessionStore from '@moonweaveai/cantilune-session'
import SessionQueryEngine from '@moonweaveai/cantilune-session-query'
import { WatchdogHostServiceImpl } from '../src/service.ts'
import { watchdogDomainSpec } from '../src/schema.ts'

export const START = 1_700_000_000_000

/** Exact live-preferred reads use the real query engine. Full-text search is outside this fixture. */
export class WatchdogFixtureSessionQuery extends SessionQueryEngine {
  override searchSessions(): never { throw new Error('fixture does not expose full-text search') }
  override searchEvents(): never { throw new Error('fixture does not expose full-text search') }
}

/** A context with sessions, memory storage, and a real service over a fake clock. */
export async function hostHarness(externalSendTools: readonly string[] = ['send_email']) {
  const ctx = new Context()
  const clock = createFakeClock(new Date(START))
  await ctx.plugin(SessionStore)
  await ctx.plugin(WatchdogFixtureSessionQuery)
  await mountMemoryStorageDomain(ctx, { media: new MemoryStorageMedia() })
  const domain = await ctx.storageDomain.open(watchdogDomainSpec)
  const service = new WatchdogHostServiceImpl(ctx, domain, { clock, externalSendTools, holdReasonMaxChars: 500 })
  return { ctx, clock, domain, service }
}
