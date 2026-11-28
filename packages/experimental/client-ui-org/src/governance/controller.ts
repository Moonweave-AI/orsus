/** Authenticated organization Bus topology, dispatch, and thread controls. */
import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/dsh-api-remote-access'
import { BusError, type BusTarget, type BusThread, type BusThreadActivity, type MemberRef, type ThreadId } from '@moonweaveai/dsh-experimental-agent-bus'
import type {} from '@moonweaveai/dsh-experimental-duty'
import { InboxItemId } from '@moonweaveai/dsh-experimental-human-inbox'
import type {} from '@moonweaveai/dsh-experimental-org'
import type { VerifiedSpaceMember } from '@moonweaveai/dsh-experimental-space-peer-auth'
import type { ResidentId, ResidentView } from '@moonweaveai/dsh-experimental-resident'
import type {} from '@moonweaveai/dsh-experimental-watchdog'
import { SpaceStateError } from '@moonweaveai/dsh-space'
import { Remote, RemoteError, TypertRemoteService, type TypertResource } from '@moonweaveai/dsh-typert-protocol'
import { isActiveHumanSpaceMember, matchesOrganizationSpace, type OrganizationAccessConfig } from '../organization-access.ts'
import {
  DISPATCH_OBJECTIVE_LIMIT, type ChangeGovernanceThreadRequest, type DispatchGovernanceRequest, type GovernanceAlert,
  type GovernanceBoard, type GovernanceCircle, type GovernanceTarget, type GovernanceThread, type GovernanceThreadResult,
} from './types.ts'

declare module '@moonweaveai/dsh-typert-protocol' {
  interface TypertResourceMap {
    /** Agent Bus thread identity in the organization controller. */
    'org-bus-thread': TypertResource<ThreadId>
    /** Resident identity in the organization Bus controller. */
    'org-bus-resident': TypertResource<ResidentId>
  }
}

type Refusal = 'forbidden' | 'invalid' | 'unavailable' | 'delivery-failed' | 'state-changed'
type Human = Extract<MemberRef, { kind: 'human' }>
type VisibleThread = { readonly thread: BusThread; readonly route: readonly string[] }
type Directory = {
  readonly people: ReadonlyMap<string, string>
  readonly circles: readonly GovernanceCircle[]
  readonly targets: ReadonlyMap<ResidentId, GovernanceTarget>
}

// The board shows a compact window of the most recent entries.
const BOARD_WINDOW = 20
const REQUEST_KEY = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i

/** Organization owner operations over the Bus and recipient-scoped watchdog alerts. */
export class OrgGovernanceController extends TypertRemoteService {
  static readonly inject = ['agentBus', 'duties', 'humanInbox', 'org', 'remoteAccess', 'residents', 'spaceRegistry', 'typert', 'verifiedSpaceMember']

  private readonly dispatching = new Map<string, Promise<GovernanceThreadResult>>()

  /**
   * Register the organization governance namespace and its per-record resource kinds.
   * @param ctx - Host with the organization, Space, and Agent Bus services.
   * @param config - trusted association between this organization and a Space.
   */
  constructor(ctx: Context, private readonly config: OrganizationAccessConfig) {
    super(ctx, 'orgGovernance')
    ctx.effect(() => ctx.typert.resources.register('org-bus-thread', { field: 'orgBusThreadId' }), 'org-governance: thread resource')
    ctx.effect(() => ctx.typert.resources.register('org-bus-resident', { field: 'orgBusResidentId' }), 'org-governance: resident resource')
  }

  /**
   * Read current authorized circles, residents, recent threads, and delivered alerts.
   * @param signal - cancels the read.
   * @returns the current operator's board.
   */
  @Remote
  getBoard(signal: AbortSignal): GovernanceBoard {
    signal.throwIfAborted()
    const member = this.authenticate()
    const actor = human(member)
    const directory = this.directory(member)
    const bus = this.ctx.agentBus
    const threads = new Map<ThreadId, VisibleThread>()
    const indexedMembers: MemberRef[] = [actor, ...Array.from(directory.targets.keys(), resident => ({ kind: 'agent' as const, resident }))]
    for (const record of indexedMembers) {
      for (const thread of bus.threads(record)) {
        if (threads.has(thread.id) || !this.ctx.remoteAccess.allows({ kind: 'org-bus-thread', id: thread.id })) continue
        const route = visibleRoute(thread, directory)
        if (route !== undefined) threads.set(thread.id, { thread, route })
      }
    }
    const recent = [...threads.values()]
      .sort((a, b) => b.thread.createdAt - a.thread.createdAt || a.thread.id.localeCompare(b.thread.id)).slice(0, BOARD_WINDOW)
    const activities = bus.activity(new Set(recent.map(({ thread }) => thread.id)))
    const watchdog = this.ctx.get('watchdog')
    return {
      circles: directory.circles,
      targets: [...directory.targets.values()],
      threads: recent.map(visible => this.threadView(visible, activities.get(visible.thread.id), directory, actor)),
      alerts: watchdog === undefined ? [] : this.alerts(member, directory, watchdog.listIncidents()),
      watchdogAvailable: watchdog !== undefined,
    }
  }

  /**
   * Deliver a bounded Bus handoff using the current owner as the actual sender.
   * @param request - authorized recipient, objective and retry identity.
   * @param signal - cancels admission before the current write.
   * @returns the thread whose envelope the resident accepted.
   */
  @Remote({ resources: { 'org-bus-resident': (request: DispatchGovernanceRequest) => request.residentId } })
  async dispatch(request: DispatchGovernanceRequest, signal: AbortSignal): Promise<GovernanceThreadResult> {
    signal.throwIfAborted()
    const member = this.authenticate()
    const objective = request.objective.trim()
    if (objective === '' || objective.length > DISPATCH_OBJECTIVE_LIMIT || !REQUEST_KEY.test(request.requestKey)) throw refused('invalid')
    this.requireDispatchTarget(member, request.residentId)
    const key = JSON.stringify(['org-handoff', member.spaceId, member.principalId, request.requestKey])
    // Two simultaneous retries cannot both attempt to deliver the current envelope.
    if (this.dispatching.has(key)) throw refused('state-changed')
    const task = this.deliver(member, request.residentId, objective, key, signal)
    this.dispatching.set(key, task)
    try {
      return await task
    } finally {
      this.dispatching.delete(key)
    }
  }

  /**
   * Pause or resume future sends on a visible Bus thread.
   * @param request - thread and requested freeze state.
   * @param signal - cancels admission before changing the thread.
   * @returns the updated thread identity.
   */
  @Remote({ resources: { 'org-bus-thread': (request: ChangeGovernanceThreadRequest) => request.threadId } })
  async setFrozen(request: ChangeGovernanceThreadRequest, signal: AbortSignal): Promise<GovernanceThreadResult> {
    signal.throwIfAborted()
    const member = this.authenticate()
    const bus = this.ctx.agentBus
    const thread = bus.thread(request.threadId)
    if (thread === undefined || !this.ctx.remoteAccess.allows({ kind: 'org-bus-thread', id: thread.id })
      || visibleRoute(thread, this.directory(member)) === undefined) throw refused('unavailable')
    if (thread.state === 'closed' || (!request.frozen && thread.frozenReason === 'budget')) throw refused('state-changed')
    if ((thread.state === 'frozen') === request.frozen) return { threadId: thread.id }
    try {
      const actor = human(member)
      if (request.frozen) await bus.freeze(thread.id, 'Frozen by the organization owner', actor)
      else await bus.unfreeze(thread.id, actor)
      return { threadId: thread.id }
    } catch (error: unknown) {
      throw busFailure(error)
    }
  }

  private authenticate(): VerifiedSpaceMember {
    const peer = this.ctx.invocation?.peer
    const member = peer === undefined ? undefined : this.ctx.verifiedSpaceMember(peer)
    if (member === undefined || !isActiveHumanSpaceMember(this.ctx.spaceRegistry, member) ||
      !matchesOrganizationSpace(this.ctx, this.config, member) || !this.ctx.org.isOwner(member.principalId)) throw refused('forbidden')
    return member
  }

  private directory(member: VerifiedSpaceMember): Directory {
    const people = new Map<string, string>()
    for (const entry of this.ctx.spaceRegistry.listMembers(member.spaceId)) {
      if (entry.status !== 'active') continue
      const principal = this.ctx.spaceRegistry.getPrincipal(entry.principalId)
      if (principal?.kind === 'local-user' || principal?.kind === 'account') people.set(entry.principalId, principal.displayName)
    }
    const residentCircles = new Map<ResidentId, GovernanceCircle['id'][]>()
    const targets = new Map<ResidentId, GovernanceTarget>()
    const coordinators = new Map<GovernanceCircle['id'], ResidentId>()
    const circles = this.ctx.org.circles()
    for (const circle of circles) {
      for (const role of this.ctx.org.roles(circle.id)) {
        const assignee = this.ctx.org.assignments(role.id).find(row => row.until === undefined)?.member
        if (assignee?.kind !== 'agent') continue
        const ids = residentCircles.get(assignee.resident)
        if (ids === undefined) residentCircles.set(assignee.resident, [circle.id])
        else if (!ids.includes(circle.id)) ids.push(circle.id)
        if (role.id === circle.coordinatorRole) coordinators.set(circle.id, assignee.resident)
      }
    }
    for (const resident of this.ctx.residents.list()) {
      if (this.canSeeResident(member, resident)) targets.set(resident.id, {
        id: resident.id, name: resident.name, circleIds: residentCircles.get(resident.id) ?? [], canDispatch: this.canDispatch(resident),
      })
    }
    return { people, targets, circles: circles.map(({ id, name }) => {
      const coordinatorId = coordinators.get(id)
      return { id, name, ...(coordinatorId !== undefined && targets.get(coordinatorId)?.canDispatch ? { coordinatorId } : {}) }
    }) }
  }

  private canSeeResident(member: VerifiedSpaceMember, resident: ResidentView): boolean {
    const { personaPage } = resident.charter
    if (personaPage.spaceId !== member.spaceId || resident.state === 'archived' ||
      !this.ctx.remoteAccess.allows({ kind: 'org-bus-resident', id: resident.id })) return false
    try {
      this.ctx.spaceRegistry.assertPageAction(personaPage.pageId, member.principalId, 'read')
      return true
    } catch (error: unknown) {
      if (error instanceof SpaceStateError) return false
      throw error
    }
  }

  private canDispatch(resident: ResidentView): boolean {
    return (resident.state === 'active' || resident.state === 'probation') &&
      !this.ctx.duties.isPaused(resident.id) && !this.ctx.agentBus.isResidentRevoked(resident.id)
      && this.ctx.get('residentControls')?.isResidentFrozen(resident.id) !== true
  }

  private requireDispatchTarget(member: VerifiedSpaceMember, id: ResidentId): void {
    const resident = this.ctx.residents.get(id)
    if (resident === undefined || !this.canSeeResident(member, resident) || !this.canDispatch(resident)) throw refused('unavailable')
  }

  private async deliver(
    member: VerifiedSpaceMember, resident: ResidentId, objective: string, key: string, signal: AbortSignal,
  ): Promise<GovernanceThreadResult> {
    const actor = human(member)
    const recipient: MemberRef = { kind: 'agent', resident }
    const bus = this.ctx.agentBus
    try {
      const thread = await bus.openThread(actor, {
        topic: objective.split('\n', 1).join('').slice(0, 160), participants: [recipient],
        budgetRef: `org-dispatch:${member.spaceId}`, requestKey: key,
      })
      signal.throwIfAborted()
      const current = this.authenticate()
      if (current.spaceId !== member.spaceId || current.principalId !== member.principalId) throw refused('forbidden')
      this.requireDispatchTarget(current, resident)
      await bus.handoff(key, actor, { act: 'handoff', to: recipient, threadId: thread.id, content: objective })
      return { threadId: thread.id }
    } catch (error: unknown) {
      throw busFailure(error)
    }
  }

  private threadView(
    { thread, route }: VisibleThread, activity: BusThreadActivity | undefined, directory: Directory, actor: Human,
  ): GovernanceThread {
    const own = thread.participants.some(participant => participant.kind === 'human' && participant.principal === actor.principal)
    /* v8 ignore next -- a visible thread has a directory target for every agent participant, so `?? []` is unused. */
    const circleIds = thread.participants.flatMap(participant => participant.kind === 'agent' ? directory.targets.get(participant.resident)?.circleIds ?? [] : [])
    const from = activity === undefined ? undefined : nameOf(activity.from, directory)
    const to = activity === undefined ? undefined : nameOf(activity.to, directory)
    const edge = activity !== undefined && from !== undefined && to !== undefined
      && activity.recipients.every(recipient => nameOf(recipient, directory) !== undefined)
      ? { from, to, act: activity.act, hop: activity.hop, maxHop: activity.maxHop, delivery: activity.delivery }
      : undefined
    return {
      id: thread.id, state: thread.state, circleIds: [...new Set(circleIds)], route, tokens: thread.tokensUsed,
      canResume: thread.state === 'frozen' && thread.frozenReason !== 'budget',
      ...(own ? { topic: thread.topic } : {}),
      ...(edge === undefined ? {} : { activity: edge }),
    }
  }

  private alerts(
    member: VerifiedSpaceMember, directory: Directory,
    incidents: ReturnType<NonNullable<Context['watchdog']>['listIncidents']>,
  ): GovernanceAlert[] {
    const alerts: GovernanceAlert[] = []
    for (const incident of [...incidents].reverse()) {
      if (incident.residentId === undefined || !directory.targets.has(incident.residentId)
        || incident.delivery?.state !== 'delivered' || incident.delivery.inboxItem === undefined) continue
      const item = this.ctx.humanInbox.get(InboxItemId(incident.delivery.inboxItem))
      if (item?.kind !== 'alert' || item.state !== 'open' || !item.to.includes(member.principalId)
        || (item.expiresAt !== undefined && item.expiresAt <= Date.now())) continue
      alerts.push({ id: item.id, residentId: incident.residentId, title: item.title, body: item.body })
      if (alerts.length >= BOARD_WINDOW) break
    }
    return alerts
  }
}

function nameOf(target: BusTarget, directory: Directory): string | undefined {
  switch (target.kind) {
    case 'agent': return directory.targets.get(target.resident)?.name
    case 'human': return directory.people.get(target.principal)
    case 'circle': return directory.circles.find(circle => circle.id === target.id)?.name
  }
}

/** Participant names of a thread the viewer may see: it has participants, and the viewer can name each one and its starter. */
function visibleRoute(thread: BusThread, directory: Directory): readonly string[] | undefined {
  const route = thread.participants.map(participant => nameOf(participant, directory)).filter(name => name !== undefined)
  return route.length > 0 && route.length === thread.participants.length && nameOf(thread.starter, directory) !== undefined
    ? route : undefined
}

function human(member: VerifiedSpaceMember): Human {
  return { kind: 'human', principal: member.principalId }
}

function refused(reason: Refusal): RemoteError<'org-governance/refused'> {
  return new RemoteError('org-governance/refused', 'Organization governance operation refused.', { reason })
}

function busFailure(error: unknown): unknown {
  if (!(error instanceof BusError)) return error
  if (error.code === 'delivery-failed') return refused('delivery-failed')
  if (error.code === 'content-invalid') return refused('invalid')
  if (error.code === 'not-participant') return refused('unavailable')
  return refused('state-changed')
}
