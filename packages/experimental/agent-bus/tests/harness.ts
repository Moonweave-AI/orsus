/** In-memory host for agent-bus tests. */

import { Context } from '@moonweaveai/cordis'
import { createFakeClock, mountMemoryStorageDomain, type FakeClock } from '@moonweaveai/orsus-agent-loop-testkit'
import type { Agent } from '@moonweaveai/orsus-agent'
import { InboxItemId, type HumanInboxService, type NewInboxItem } from '@moonweaveai/orsus-experimental-human-inbox'
import type { ResidentBindingService, ResidentService } from '@moonweaveai/orsus-experimental-resident'
import { ResidentId, TopicKey, type MemberRef, type ResidentId as ResidentIdType } from '@moonweaveai/orsus-experimental-resident/types'
import type { UserMessage } from '@moonweaveai/orsus-llm'
import { SessionId } from '@moonweaveai/orsus-session'
import { Config, createAgentBusPlugin, type Config as BusConfig } from '../src/index.ts'
import type { AgentBusService, BusDirectory, CircleId } from '../src/types.ts'

export interface BusHarness {
  ctx: Context
  clock: FakeClock
  bus: AgentBusService
  agentA: MemberRef & { kind: 'agent' }
  agentB: MemberRef & { kind: 'agent' }
  agentC: MemberRef & { kind: 'agent' }
  human: MemberRef & { kind: 'human' }
  steered: UserMessage[]
  followups: UserMessage[]
  topics: { id: ResidentIdType; topic: string }[]
  inbox: NewInboxItem[]
  running: Set<string>
  failOpen: Map<string, unknown>
  archived: Set<string>
  circles: Map<string, readonly MemberRef[]>
  coordinator: MemberRef | undefined
  owner: MemberRef | undefined
  sessions: Map<string, ResidentIdType>
}

export async function setup(options: {
  config?: Partial<BusConfig>
  createId?: () => string
  bindings?: boolean
  directory?: boolean
} = {}): Promise<BusHarness> {
  const ctx = new Context()
  const clock = createFakeClock(new Date('2026-11-12T18:00:00.000Z'))
  await mountMemoryStorageDomain(ctx)
  const agentA = { kind: 'agent' as const, resident: ResidentId('resident-a') }
  const agentB = { kind: 'agent' as const, resident: ResidentId('resident-b') }
  const agentC = { kind: 'agent' as const, resident: ResidentId('resident-c') }
  const human = { kind: 'human' as const, principal: 'owner-ada' }
  const steered: UserMessage[] = []
  const followups: UserMessage[] = []
  const topics: { id: ResidentIdType; topic: string }[] = []
  const inbox: NewInboxItem[] = []
  const running = new Set<string>()
  const failOpen = new Map<string, unknown>()
  const archived = new Set<string>()
  const circles = new Map<string, readonly MemberRef[]>()
  const sessions = new Map<string, ResidentIdType>()
  const residents = {
    get: (id: ResidentIdType) => (archived.has(id) ? { id, state: 'archived' as const } : { id, state: 'active' as const }),
    openThread: (id: ResidentIdType, topic: ReturnType<typeof TopicKey>) => {
      topics.push({ id, topic })
      const failure = failOpen.get(id)
      if (failure !== undefined) throw failure
      const status = running.has(id) ? 'running' as const : 'idle' as const
      sessions.set(`sess-${id}`, id)
      return Promise.resolve({
        id: SessionId(`sess-${id}`),
        status,
        steer: (message: UserMessage) => { steered.push(message) },
        followup: (message: UserMessage) => { followups.push(message) },
      } as Agent)
    },
  } as ResidentService
  const humanInbox = {
    post: (item: NewInboxItem) => {
      inbox.push(item)
      return Promise.resolve({
        ...item,
        id: InboxItemId(`in-${inbox.length}`),
        state: 'open' as const,
        createdAt: clock.now().getTime(),
        basis: item.basis ?? {},
      })
    },
  } as HumanInboxService
  ctx.provide('residents', residents)
  ctx.provide('humanInbox', humanInbox)
  if (options.bindings === true) {
    const bindings: ResidentBindingService = {
      boundResidentId: session => sessions.get(session),
    }
    ctx.provide('residentBindings', bindings)
  }
  let next = 0
  await ctx.plugin(createAgentBusPlugin({
    clock,
    createId: options.createId ?? (() => `${++next}`),
  }), Config({ ...options.config }))
  const bus = ctx.agentBus
  const harness: BusHarness = {
    ctx, clock, bus, agentA, agentB, agentC, human,
    steered, followups, topics, inbox, running, failOpen, archived, circles,
    coordinator: undefined,
    owner: human,
    sessions,
  }
  if (options.directory === true) {
    const directory: BusDirectory = {
      members: (id: CircleId) => {
        const found = circles.get(id)
        if (found === undefined) return Promise.reject(new Error(`unknown circle ${id}`))
        return Promise.resolve(found)
      },
      coordinatorOf: () => Promise.resolve(harness.coordinator),
      owner: () => Promise.resolve(harness.owner),
    }
    bus.registerDirectory(directory)
  }
  return harness
}

/** Bind a session id for a resident so later sends can name that origin. */
export function sessionOf(id: ResidentIdType): SessionId {
  return SessionId(`sess-${id}`)
}
