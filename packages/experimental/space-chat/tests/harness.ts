/** In-memory host for space-chat tests. */

import { Context } from '@moonweaveai/cordis'
import { createFakeClock, mountMemoryStorageDomain, type FakeClock } from '@moonweaveai/cantilune-agent-loop-testkit'
import type { Agent } from '@moonweaveai/cantilune-agent'
import { Config as BusConfig, createAgentBusPlugin } from '@moonweaveai/cantilune-experimental-agent-bus'
import type { AgentBusService } from '@moonweaveai/cantilune-experimental-agent-bus/types'
import { InboxItemId, type HumanInboxService, type NewInboxItem } from '@moonweaveai/cantilune-experimental-human-inbox'
import type { AdmissionDecision, DirectMessage, DirectMessageDecision, DutyService, TriggerEvent } from '@moonweaveai/cantilune-experimental-duty/types'
import type { ResidentChangeListener, ResidentService } from '@moonweaveai/cantilune-experimental-resident'
import {
  DutyId, ResidentId, TopicKey, type Charter, type DutySpec, type MemberRef, type ResidentThreadRecord, type ResidentView,
} from '@moonweaveai/cantilune-experimental-resident/types'
import type { UserMessage } from '@moonweaveai/cantilune-llm'
import { SessionId } from '@moonweaveai/cantilune-session'
import { Config, createSpaceChatPlugin, type ChatTaskStore, type SpaceChatService } from '../src/index.ts'

/** Test host with bus, chat, and optional task store. */
export interface ChatHarness {
  ctx: Context
  clock: FakeClock
  chat: SpaceChatService
  /** Reopen the service against the same storage backend. */
  reopenChat(): Promise<SpaceChatService>
  bus: AgentBusService
  agentA: MemberRef & { kind: 'agent' }
  agentB: MemberRef & { kind: 'agent' }
  human: MemberRef & { kind: 'human' }
  steered: UserMessage[]
  /** Resident ids whose agent was cancelled. */
  cancelled: string[]
  /** Channel ids in which each resident has a stored `chat:` thread. */
  threaded: Map<string, string[]>
  followups: UserMessage[]
  running: Set<string>
  tasks: { id: string; title: string; body: string; owner?: MemberRef | undefined }[]
  dutyEvents: TriggerEvent[]
  /** Calls to the duty direct-message route. */
  directMessages: DirectMessage[]
  admitDirect: { current: (message: DirectMessage) => Promise<DirectMessageDecision> }
  /** Duty admission stub. Defaults to a `no-route` drop. Replace `current` per test. */
  admit: { current: (event: TriggerEvent) => Promise<AdmissionDecision> }
  /** Resident ids the duty stub reports as paused. */
  paused: Set<string>
  /** Errors the resident stub throws on the next open or delivery. */
  failures: { openThread?: Error; deliver?: unknown; assign?: Error }
  residents: Map<string, ResidentView>
  /** Archive a resident in the stub and notify the change listeners the way the registry does. */
  archive(id: ResidentId): Promise<void>
  /** Notify the change listeners that a resident was reactivated, which never changes chat membership. */
  reactivate(id: ResidentId): Promise<void>
}

/**
 * Mount storage, agent-bus, and space-chat.
 * @param options - optional task store, duties, and extra residents.
 * @returns the host.
 */
export async function setup(options: {
  taskStore?: boolean
  duties?: boolean
  createId?: () => string
  isOwnerPrincipal?: (principal: string, spaceId?: string) => boolean
} = {}): Promise<ChatHarness> {
  const ctx = new Context()
  const clock = createFakeClock(new Date('2026-11-12T18:00:00.000Z'))
  await mountMemoryStorageDomain(ctx)
  const agentA = { kind: 'agent' as const, resident: ResidentId('resident-a') }
  const agentB = { kind: 'agent' as const, resident: ResidentId('resident-b') }
  const human = { kind: 'human' as const, principal: 'owner-ada' }
  const steered: UserMessage[] = []
  const cancelled: string[] = []
  const threaded = new Map<string, string[]>()
  const followups: UserMessage[] = []
  const running = new Set<string>()
  const failures: ChatHarness['failures'] = {}
  const residents = new Map<string, ResidentView>()
  const changeListeners = new Set<ResidentChangeListener>()
  residents.set(agentA.resident, view(agentA.resident, 'Ada', []))
  residents.set(agentB.resident, view(agentB.resident, 'Bea', []))
  const residentService = {
    openThread: (id: ResidentId, _topic: ReturnType<typeof TopicKey>) => {
      if (failures.openThread !== undefined) return Promise.reject(failures.openThread)
      const status = running.has(id) ? 'running' as const : 'idle' as const
      return Promise.resolve({
        id: SessionId(`sess-${id}`),
        status,
        cancel: () => { cancelled.push(id) },
        steer: (message: UserMessage) => {
          if (failures.deliver !== undefined) throw failures.deliver
          steered.push(message)
        },
        followup: (message: UserMessage) => {
          if (failures.deliver !== undefined) throw failures.deliver
          followups.push(message)
        },
      } as Partial<Agent> as Agent)
    },
    threads: (id: ResidentId) => (threaded.get(id) ?? []).map((channel): ResidentThreadRecord => ({
      residentId: id, topicKey: TopicKey(`chat:${channel}`), sessionId: SessionId(`sess-${id}`), kind: 'work', state: 'open', lastActivityAt: 0,
    })),
    list: () => [...residents.values()],
    onChange: (listener: ResidentChangeListener) => {
      changeListeners.add(listener)
      return () => { changeListeners.delete(listener) }
    },
    get: (id: ResidentId) => {
      const found = residents.get(id)
      if (found === undefined) throw new Error(`missing resident ${id}`)
      return found
    },
  } as Partial<ResidentService> as ResidentService
  const inbox: NewInboxItem[] = []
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
  } as Partial<HumanInboxService> as HumanInboxService
  ctx.provide('residents', residentService)
  ctx.provide('humanInbox', humanInbox)
  let next = 0
  const createId = options.createId ?? (() => `${++next}`)
  await ctx.plugin(createAgentBusPlugin({ clock, createId }), BusConfig({}))
  const tasks: ChatHarness['tasks'] = []
  let taskStore: ChatTaskStore | undefined
  if (options.taskStore === true) {
    taskStore = {
      createTask: (input) => {
        const id = `task-${tasks.length + 1}`
        tasks.push({ id, title: input.title, body: input.body, owner: input.assignee })
        return Promise.resolve({ id })
      },
      assignTask: (taskId, owner) => {
        if (failures.assign !== undefined) return Promise.reject(failures.assign)
        const task = tasks.find(item => item.id === taskId)
        if (task !== undefined) task.owner = owner
        return Promise.resolve()
      },
    }
  }
  const dutyEvents: TriggerEvent[] = []
  const admit: ChatHarness['admit'] = {
    current: event => Promise.resolve({ decision: 'dropped', eventId: event.id, reason: 'no-route' }),
  }
  const paused = new Set<string>()
  const directMessages: DirectMessage[] = []
  const admitDirect: ChatHarness['admitDirect'] = {
    current: message => Promise.resolve({
      decision: 'dropped', route: 'direct-message', eventId: message.eventId, residentId: message.residentId, reason: 'no-route',
    }),
  }
  if (options.duties === true) {
    ctx.provide('duties', {
      deliver: (event) => {
        dutyEvents.push(event)
        return admit.current(event)
      },
      deliverDirectMessage: (message) => {
        directMessages.push(message)
        return admitDirect.current(message)
      },
      isPaused: (id: ResidentId) => paused.has(id),
    } as Partial<DutyService> as DutyService)
  }
  const isOwnerPrincipal = options.isOwnerPrincipal ?? ((principal: string) => principal === human.principal)
  const plugin = createSpaceChatPlugin({
    clock,
    createId,
    ...(taskStore === undefined ? {} : { taskStore }),
    isOwnerPrincipal,
  })
  let fiber = ctx.plugin(plugin, Config({}))
  await fiber.await()
  return {
    ctx, clock, chat: ctx.spaceChat, bus: ctx.agentBus,
    reopenChat: async () => {
      await fiber.dispose()
      fiber = ctx.plugin(plugin, Config({}))
      await fiber.await()
      return ctx.spaceChat
    },
    agentA, agentB, human, steered, cancelled, threaded, followups, running, tasks, dutyEvents, directMessages,
    residents, admit, admitDirect, paused, failures,
    archive: async (id) => {
      const current = residents.get(id)
      if (current === undefined) throw new Error(`missing resident ${id}`)
      const archived = { ...current, state: 'archived' as const }
      residents.set(id, archived)
      for (const listener of changeListeners) await listener({ kind: 'archived', resident: archived })
    },
    reactivate: async (id) => {
      const current = residents.get(id)
      if (current === undefined) throw new Error(`missing resident ${id}`)
      for (const listener of changeListeners) await listener({ kind: 'reactivated', resident: current })
    },
  }
}

/**
 * Build a stored resident view for routing tests.
 * @param id - resident id.
 * @param name - display name.
 * @param duties - charter duties.
 * @returns a resident view.
 */
export function view(id: ResidentId, name: string, duties: DutySpec[]): ResidentView {
  return {
    id,
    name,
    state: 'active',
    charterRevision: 1,
    createdAt: 0,
    charter: charter(id, duties),
  }
}

/**
 * A respond duty that matches chat on a channel id, ref, or scope.
 * @param id - duty id.
 * @param config - trigger config.
 * @returns the duty spec.
 */
export function respondDuty(id: string, config: DutySpec['triggers'][number]['config']): DutySpec {
  return {
    id: DutyId(id),
    kind: 'respond',
    triggers: [{ kind: 'chat', config }],
    procedure: 'skill-respond',
    output: 'message',
    autonomy: 2,
    topicKey: { template: 'chat:{topicHint}' },
    cooldownMs: 0,
    maxActivationsPerDay: 10,
  }
}

function charter(residentId: ResidentId, duties: DutySpec[]): Charter {
  return {
    residentId,
    revision: 1,
    role: { title: 'Responder' },
    purpose: 'Respond to chat',
    domains: [],
    accountabilities: [],
    duties,
    autonomy: {
      read: 4, 'write-domain': 3, task: 3, 'message-agent': 3, 'message-human': 2,
      'external-send': 1, 'merge-deploy': 1, spend: 1, workforce: 0,
    },
    budget: {},
    scopes: [],
    escalation: [],
    quietHours: [],
    presetId: 'default',
    personaPage: { spaceId: 'space-1', pageId: 'persona' },
    kpis: [],
  }
}
