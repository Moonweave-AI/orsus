/** In-memory host for task-market tests. */

import { Context } from '@moonweaveai/cordis'
import { createFakeClock, mountMemoryStorageDomain, type FakeClock } from '@moonweaveai/dsh-agent-loop-testkit'
import type { AgentBusService, BusDraft, BusEnvelope, BusThread, SendReceipt } from '@moonweaveai/dsh-experimental-agent-bus'
import { CircleId, EnvelopeId, ThreadId } from '@moonweaveai/dsh-experimental-agent-bus'
import { RoleId } from '@moonweaveai/dsh-experimental-org'
import type { OrgService } from '@moonweaveai/dsh-experimental-org'
import type { ResidentService } from '@moonweaveai/dsh-experimental-resident'
import { ResidentId, type MemberRef } from '@moonweaveai/dsh-experimental-resident/types'
import { ProjectGraphError } from '@moonweaveai/dsh-project-graph'
import type ProjectGraph from '@moonweaveai/dsh-project-graph'
import type { ProjectGraphAccess, ProjectGraphSetTaskOwnerRequest } from '@moonweaveai/dsh-project-graph'
import { SessionId } from '@moonweaveai/dsh-session'
import { createTaskMarketPlugin, Config, type TaskMarketService } from '../src/index.ts'

export const coordinator: MemberRef = { kind: 'agent', resident: ResidentId('coord-1') }
export const bidderA: MemberRef & { kind: 'agent' } = { kind: 'agent', resident: ResidentId('bidder-a') }
export const bidderB: MemberRef & { kind: 'agent' } = { kind: 'agent', resident: ResidentId('bidder-b') }
export const human: MemberRef = { kind: 'human', principal: 'ada' }

export interface MarketHarness {
  readonly ctx: Context
  readonly clock: FakeClock
  readonly market: TaskMarketService
  readonly sent: BusDraft[]
  readonly owners: string[]
  readonly revisions: Map<string, number>
  readonly listeners: Array<(envelope: BusEnvelope) => void>
  access: ProjectGraphAccess
  skills: Map<string, readonly string[]>
}

export async function setup(): Promise<MarketHarness> {
  const ctx = new Context()
  const clock = createFakeClock(new Date('2026-11-12T18:00:00.000Z'))
  await mountMemoryStorageDomain(ctx)
  const sent: BusDraft[] = []
  const owners: string[] = []
  const listeners: Array<(envelope: BusEnvelope) => void> = []
  const revisions = new Map<string, number>([['task-1', 1]])
  const skills = new Map<string, readonly string[]>([
    [String(bidderA.resident), ['typescript']],
    [String(bidderB.resident), ['rust']],
  ])
  const access: ProjectGraphAccess = { spaceId: 'space-1', projectId: 'project-1', actorId: coordinator.kind === 'agent' ? coordinator.resident : 'ada' }
  const threadOf = (id: ThreadId): BusThread => ({
    id,
    topic: 'cfp',
    participants: [coordinator],
    starter: coordinator,
    budgetRef: 'budget',
    state: 'open',
    tokensUsed: 0,
    createdAt: clock.now().getTime(),
  })
  const busParts: Partial<AgentBusService> = {
    openThread: () => Promise.resolve(threadOf(ThreadId('thread-1'))),
    send: (_sender: MemberRef, draft: BusDraft): Promise<SendReceipt> => {
      sent.push(draft)
      return Promise.resolve({
        disposition: 'delivered',
        envelope: {
          id: EnvelopeId(`env-${sent.length}`),
          threadId: ThreadId(draft.threadId ?? 'thread-1'),
          from: coordinator,
          to: draft.to,
          act: draft.act,
          content: draft.content,
          refs: draft.refs ?? [],
          hop: 0,
          budgetRef: 'budget',
          createdAt: clock.now().getTime(),
          delivery: { receipts: [], charges: [] },
        },
        thread: threadOf(ThreadId(draft.threadId ?? 'thread-1')),
      })
    },
    onEnvelope: (listener: (envelope: BusEnvelope) => void) => {
      listeners.push(listener)
      return () => { listeners.splice(0, listeners.length) }
    },
    registerDirectory: () => () => undefined,
  }
  const bus = busParts as AgentBusService
  const orgParts: Partial<OrgService> = {
    roles: circleId => [{ id: RoleId('role-1'), circleId, name: 'Members', purpose: 'Work', accountabilities: [] }],
    assignments: roleId => [coordinator, bidderA, bidderB, { kind: 'agent' as const, resident: ResidentId('explode') }].map(member => ({ roleId, member, since: 1 })),
    coordinatorOf: (id: ReturnType<typeof CircleId>) => {
      if (String(id) !== 'circle-1') throw new Error('missing circle')
      return coordinator
    },
  }
  const org = orgParts as OrgService
  const projectGraphParts: Partial<ProjectGraph> = {
    taskRevision: (_access: ProjectGraphAccess, taskPageId: string) => revisions.get(taskPageId) ?? 1,
    setTaskOwner: async (_access: ProjectGraphAccess, request: ProjectGraphSetTaskOwnerRequest) => {
      const current = revisions.get(request.taskPageId) ?? 1
      if (current !== request.expectedRevision) throw new ProjectGraphError('REVISION_CONFLICT', 'stale')
      owners.push(request.ownerPrincipalId)
      const next = current + 1
      revisions.set(request.taskPageId, next)
      return next
    },
  }
  const projectGraph = projectGraphParts as ProjectGraph
  const residents = {
    get: (id: ResidentId) => {
      if (String(id) === 'explode') throw new Error('resident read failed')
      const accountabilities = skills.get(String(id))
      if (accountabilities === undefined) return undefined
      return { id, charter: { accountabilities } }
    },
  } as ResidentService
  ctx.provide('org', org)
  ctx.provide('agentBus', bus)
  ctx.provide('projectGraph', projectGraph)
  ctx.provide('residents', residents)
  ctx.provide('residentBindings', { boundResidentId: (session: SessionId) => session === SessionId('sess-coord') ? coordinator.kind === 'agent' ? coordinator.resident : undefined : undefined })
  ctx.provide('tools', { register: () => () => undefined })
  let n = 0
  await ctx.plugin(createTaskMarketPlugin({ clock, ids: () => `id-${++n}` }), Config({}))
  return { ctx, clock, market: ctx.taskMarket, sent, owners, revisions, listeners, access, skills }
}

export function bidEnvelope(from: MemberRef & { kind: 'agent' }, content: string, taskRef = 'task-1'): BusEnvelope {
  return {
    id: EnvelopeId('bid-1'),
    threadId: ThreadId('thread-1'),
    from,
    to: { kind: 'circle', id: CircleId('circle-1') },
    act: 'bid',
    content,
    refs: [{ kind: 'task', id: taskRef }],
    hop: 1,
    budgetRef: 'budget',
    createdAt: 1,
    delivery: { receipts: [], charges: [] },
  }
}
