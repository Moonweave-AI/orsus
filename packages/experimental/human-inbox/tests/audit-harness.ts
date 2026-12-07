import { vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { createFakeClock, MemoryStorageMedia, mountMemoryStorageDomain } from '@moonweaveai/cantilune-agent-loop-testkit'
import { ResidentId } from '@moonweaveai/cantilune-experimental-resident/types'
import type { MemberRef } from '@moonweaveai/cantilune-experimental-resident/types'
import type { ResidentService } from '@moonweaveai/cantilune-experimental-resident'
import { Config, createHumanInboxPlugin } from '../src/index.ts'

export const alice: MemberRef = { kind: 'human', principal: 'alice' }
export const scoutId = ResidentId('res-scout')
export const scout: MemberRef = { kind: 'agent', resident: scoutId }

export interface AuditHarness {
  readonly ctx: Context
  readonly clock: ReturnType<typeof createFakeClock>
  readonly media: MemoryStorageMedia
}

/**
 * Boot a human inbox over a storage medium; booting again over the same medium simulates a Host restart.
 * @param media - storage medium that outlives the Context.
 * @param clock - fake clock shared across restarts.
 * @param config - plugin config overrides.
 * @returns the booted Context and its fixtures.
 */
export async function bootAuditInbox(
  media: MemoryStorageMedia,
  clock = createFakeClock(new Date('2026-12-04T09:00:00.000Z')),
  config: Parameters<typeof Config>[0] = {},
): Promise<AuditHarness> {
  const ctx = new Context()
  vi.spyOn(ctx.logger, 'warn').mockImplementation(() => undefined)
  await mountMemoryStorageDomain(ctx, { media })
  const residents: Partial<ResidentService> = {
    get: id => id === scoutId ? {
      id, name: 'Scout', state: 'active', charterRevision: 1, createdAt: clock.now().getTime(),
      charter: {
        residentId: id, revision: 1, role: { title: 'Scout' }, purpose: 'Review incoming reports.',
        domains: [], accountabilities: [], duties: [], budget: {}, scopes: [], escalation: [alice], quietHours: [],
        presetId: 'fixture', personaPage: { spaceId: 'fixture', pageId: 'scout' }, kpis: [],
        autonomy: {
          read: 3, 'write-domain': 2, task: 2, 'message-agent': 2, 'message-human': 1,
          'external-send': 1, 'merge-deploy': 0, spend: 0, workforce: 0,
        },
      },
    } : undefined,
    registerAdmissionPrecondition: () => () => undefined,
    registerThreadAdmissionPrecondition: () => () => undefined,
    onChange: () => () => undefined,
    roleTitles: () => undefined,
    registerRoleTitles: () => () => undefined,
  }
  ctx.provide('residents', residents as ResidentService)
  ctx.provide('residentBindings', { boundResidentId: () => undefined })
  await ctx.plugin(createHumanInboxPlugin({ clock }), Config(config))
  return { ctx, clock, media }
}
