/** Host fixture with a fake environment service, the real human inbox, and the watchdog Host service. */

import { vi } from 'vitest'
import type { Context } from '@moonweaveai/cordis'
import { createFakeClock } from '@moonweaveai/cantilune-agent-loop-testkit'
import {
  EnvironmentError, EnvironmentId, ImageRef,
  type EnvironmentLifecycleEvent, type EnvironmentRecord, type EnvironmentService, type EnvironmentStats,
} from '@moonweaveai/cantilune-experimental-environment'
import { Config as InboxConfig, createHumanInboxPlugin } from '@moonweaveai/cantilune-experimental-human-inbox'
import { ResidentId } from '@moonweaveai/cantilune-experimental-resident/types'
import type { ResidentService } from '@moonweaveai/cantilune-experimental-resident'
import { registerAuditProducers } from '../src/audit-producers.ts'
import { hostHarness } from './harness.ts'

/** One fake environment the service lists while it is running. */
export interface FakeEnvironment {
  readonly id: EnvironmentId
  state: 'running' | 'suspended'
  stats: EnvironmentStats | Error
  hold?: { readonly by: string; readonly reason: string; readonly at: number }
}

const owner = { kind: 'resident', id: 'res-1' } as const

/**
 * Build the record a fake environment reports.
 * @param fake - the fake environment.
 * @returns a complete record with fixed unrelated fields.
 */
export function recordOf(fake: FakeEnvironment): EnvironmentRecord {
  return {
    id: fake.id, owner, provider: 'docker', isolation: 'container', image: ImageRef('registry.example/env@sha256:' + 'a'.repeat(64)),
    volumes: [], network: { posture: 'balanced' }, resources: { cpus: 2, memoryMiB: 1024, gpus: 0 }, state: fake.state, revision: 1,
    createdAt: 0, idleSuspendMinutes: 30, destroyAfterDays: 14, guiIdleStopMinutes: 10, createdBy: { kind: 'system', id: 'test' },
    ...fake.hold === undefined ? {} : { hold: fake.hold },
  }
}

/**
 * Mount the watchdog Host service over a fake environment service and the real human inbox.
 * @param environments - environments the fake service lists.
 * @param options - whether to mount the inbox and the environment service.
 * @returns the context, clock, service, and handles to the fakes.
 */
export async function environmentHost(
  environments: FakeEnvironment[],
  options: {
    readonly inbox?: boolean
    readonly environmentService?: boolean
    readonly suspendError?: Error
    readonly dropHold?: boolean
  } = {},
) {
  const base = await hostHarness()
  const { ctx, clock } = base
  type Hold = { readonly by: string; readonly reason: string }
  const suspend = vi.fn(async (id: EnvironmentId, suspendOptions?: { readonly hold?: Hold }) => {
    if (options.suspendError !== undefined) throw options.suspendError
    const fake = environments.find(entry => entry.id === id)!
    fake.state = 'suspended'
    if (suspendOptions?.hold !== undefined && options.dropHold !== true) fake.hold = { ...suspendOptions.hold, at: clock.now().getTime() }
    const event: EnvironmentLifecycleEvent = { kind: 'suspended', reason: 'requested', environmentId: id, owner, at: clock.now().getTime() }
    ctx.emit('environment/lifecycle', event)
    return recordOf(fake)
  })
  if (options.environmentService !== false) {
    const service: Partial<EnvironmentService> = {
      list: filter => environments.filter(fake => filter?.state === undefined || filter.state === fake.state).map(recordOf),
      stats: async (id) => {
        const { stats } = environments.find(entry => entry.id === id)!
        if (stats instanceof Error) throw stats
        return stats
      },
      get: (id) => {
        const fake = environments.find(entry => entry.id === id)
        return fake === undefined ? undefined : recordOf(fake)
      },
      suspend,
    }
    ctx.provide('environments', service as EnvironmentService)
  }
  if (options.inbox !== false) await mountInbox(ctx, clock)
  registerAuditProducers(ctx, { includeEgressAllows: false, stream: () => ctx.get('humanInbox')?.auditStream })
  return { ...base, suspend }
}

async function mountInbox(ctx: Context, clock: ReturnType<typeof createFakeClock>): Promise<void> {
  const residents: Partial<ResidentService> = {
    get: () => undefined,
    registerAdmissionPrecondition: () => () => undefined,
    registerThreadAdmissionPrecondition: () => () => undefined,
    onChange: () => () => undefined,
    roleTitles: () => undefined,
    registerRoleTitles: () => () => undefined,
  }
  ctx.provide('residents', residents as ResidentService)
  ctx.provide('residentBindings', { boundResidentId: () => ResidentId('res-1') })
  await ctx.plugin(createHumanInboxPlugin({ clock }), InboxConfig({}))
}

export { EnvironmentError, EnvironmentId }
