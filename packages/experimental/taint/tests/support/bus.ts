/** The production agent bus and bus tools mounted into a taint test Host, with real Agents as the resident threads. */

import type { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/cantilune-agent'
import { createAgentBusPlugin, Config as BusConfig } from '@moonweaveai/cantilune-experimental-agent-bus'
import { InboxItemId, type HumanInboxService, type NewInboxItem } from '@moonweaveai/cantilune-experimental-human-inbox'
import type { ResidentBindingService, ResidentService } from '@moonweaveai/cantilune-experimental-resident'
import { ResidentId, type ResidentId as ResidentIdType } from '@moonweaveai/cantilune-experimental-resident/types'
import * as ToolAgentBus from '@moonweaveai/cantilune-experimental-tool-agent-bus'
import { createFakeClock } from '@moonweaveai/cantilune-agent-loop-testkit'
import type { SessionId } from '@moonweaveai/cantilune-session'

/** Resident threads of a bus Host. */
export interface BusThreads {
  /** Session id to its resident; add the Session of each Agent. */
  readonly bound: Map<SessionId, ResidentIdType>
  /** Resident to the Agent that receives its envelopes. */
  readonly agents: Map<ResidentIdType, Agent>
}

export const RESIDENT_A = ResidentId('resident-a')
export const RESIDENT_B = ResidentId('resident-b')

/**
 * Mount the agent bus and its tools. Residents and the inbox are the only doubles; everything the envelope passes
 * through is production code.
 * @param ctx - the Host context, before the taint plugin loads.
 * @returns the thread tables to fill.
 */
export async function mountBus(ctx: Context): Promise<BusThreads> {
  const threads: BusThreads = { bound: new Map(), agents: new Map() }
  const residents: Pick<ResidentService, 'openThread'> = {
    openThread: (id) => {
      const agent = threads.agents.get(id)
      return agent === undefined ? Promise.reject(new Error(`no thread for ${id}`)) : Promise.resolve(agent)
    },
  }
  const inbox: Pick<HumanInboxService, 'post' | 'describeToolApproval'> = {
    describeToolApproval: () => ({ approved: () => false, decision: () => undefined, release: () => undefined }),
    post: (item: NewInboxItem) => Promise.resolve({ ...item, id: InboxItemId('in-1'), state: 'open', createdAt: 0, basis: item.basis ?? {}, section: item.section ?? 'inbox' }),
  }
  const bindings: Pick<ResidentBindingService, 'boundResidentId'> = { boundResidentId: session => threads.bound.get(session) }
  ctx.provide('residents', residents as ResidentService)
  ctx.provide('humanInbox', inbox as HumanInboxService)
  ctx.provide('residentBindings', bindings as ResidentBindingService)
  let next = 0
  await ctx.plugin(createAgentBusPlugin({ clock: createFakeClock(new Date('2026-12-03T10:00:00.000Z')), createId: () => String(++next) }), BusConfig({}))
  await ctx.plugin(ToolAgentBus)
  return threads
}
