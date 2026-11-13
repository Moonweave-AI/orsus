/**
 * Provider of `ctx.taskMarket`. Calls live in domain `task_call`.
 * @module @moonweaveai/dsh-experimental-task-market/service
 */

import { ThreadId, type AgentBusService, type BusEnvelope } from '@moonweaveai/dsh-experimental-agent-bus'
import { CircleId, type OrgService } from '@moonweaveai/dsh-experimental-org'
import type { ResidentService } from '@moonweaveai/dsh-experimental-resident'
import { ResidentId, type MemberRef } from '@moonweaveai/dsh-experimental-resident/types'
import type ProjectGraph from '@moonweaveai/dsh-project-graph'
import type { Domain } from '@moonweaveai/dsh-storage-domain'
import type { Clock } from '@moonweaveai/dsh-util-time'
import { assertNever } from '@moonweaveai/dsh-util-values'
import {
  TaskMarketCallNotFound, TaskMarketCallNotOpen, TaskMarketCallOpen, TaskMarketClosed, TaskMarketInvalid,
  TaskMarketNoBids, TaskMarketNotCoordinator,
} from './errors.ts'
import { ownerPrincipalOf, sameMember } from './members.ts'
import { bidPayloadSchema } from './schema.ts'
import type { taskCallDomainSpec } from './schema.ts'
import { pickAwardee, scoreBids, skillMatch } from './score.ts'
import {
  TaskCallId,
  type AwardResult, type CallForProposalsRequest, type TaskBid, type TaskCall, type TaskMarketService,
} from './types.ts'

/** Open `task_call` domain. The caller closes it after {@link TaskMarket.close}. */
export type TaskCallDomain = Domain<typeof taskCallDomainSpec>

/** Clock, id source, and neighboring services. */
export interface TaskMarketOptions {
  /** Time source for deadlines and bid timestamps. */
  readonly clock: Clock
  /** Mints the raw text of a new call id. Blank text is stored as-is after the `call-` prefix. */
  readonly ids: () => string
  /** Organization registry used to check the coordinator. */
  readonly org: OrgService
  /** Bus used to send `cfp`, `award`, and `handoff`. */
  readonly bus: AgentBusService
  /** Project graph used for agreement revision and compare-and-set owner writes. */
  readonly projectGraph: ProjectGraph
  /** Resident directory used for extra skill tags from charter accountabilities. */
  readonly residents: ResidentService
}

/** Stores calls, records bids from the bus, and awards through project-graph compare-and-set. */
export class TaskMarket implements TaskMarketService {
  private tail: Promise<unknown> = Promise.resolve()
  private closed = false
  private readonly pending = new Set<Promise<unknown>>()

  /**
   * @param domain - open `task_call` domain.
   * @param options - clock, ids, org, bus, graph, and residents.
   */
  constructor(
    private readonly domain: TaskCallDomain,
    private readonly options: TaskMarketOptions,
  ) {}

  /**
   * Record a `bid` envelope against an open call. Invalid payloads are ignored so bus delivery still succeeds.
   * @param envelope - delivered envelope.
   * @returns after the bid is stored or skipped.
   */
  observeEnvelope(envelope: BusEnvelope): Promise<void> {
    const work = this.serial(() => this.recordBid(envelope))
    this.pending.add(work)
    void work.then(() => this.pending.delete(work), () => this.pending.delete(work))
    return work
  }

  /**
   * Wait until in-flight bid writes finish, then refuse further calls.
   * @returns after pending writes settle.
   */
  async close(): Promise<void> {
    this.closed = true
    await this.tail
    await Promise.allSettled([...this.pending])
  }

  /** @inheritDoc */
  callForProposals(actor: MemberRef, request: CallForProposalsRequest): Promise<TaskCall> {
    return this.serial(async () => {
      this.assertCoordinator(actor, request.circleId)
      const taskRef = requiredText(request.taskRef, 'taskRef')
      const criteria = requiredText(request.criteria, 'criteria')
      const budgetRef = requiredText(request.budgetRef, 'budgetRef')
      const skills = labels(request.skills, 'skills')
      const deadline = request.deadline.getTime()
      if (!Number.isFinite(deadline) || deadline <= this.options.clock.now().getTime()) {
        throw new TaskMarketInvalid('deadline must be in the future')
      }
      for (const [, row] of this.domain.table('records').entries()) {
        if (row.taskRef === taskRef && row.state === 'open') throw new TaskMarketCallOpen(taskRef)
      }
      const taskRevision = this.options.projectGraph.taskRevision(request.access, taskRef)
      const threadId = request.threadId === undefined
        ? (await this.options.bus.openThread(actor, {
          topic: `cfp ${taskRef}`,
          participants: [actor, { kind: 'circle', id: CircleId(request.circleId) }],
          budgetRef,
        })).id
        : ThreadId(request.threadId)
      const id = TaskCallId(`call-${this.options.ids()}`)
      const call: TaskCall = {
        id,
        taskRef,
        circleId: request.circleId,
        skills,
        deadline,
        criteria,
        state: 'open',
        bids: [],
        threadId,
        spaceId: request.access.spaceId,
        projectId: request.access.projectId,
        taskRevision,
        coordinator: actor,
        actorId: request.access.actorId,
      }
      await this.domain.transaction((tx) => {
        tx.table('records').put(id, call)
      })
      await this.options.bus.send(actor, {
        to: { kind: 'circle', id: CircleId(request.circleId) },
        act: 'cfp',
        content: JSON.stringify({
          id, taskRef, skills, deadline: request.deadline.toISOString(), criteria,
        }),
        refs: [{ kind: 'task', id: taskRef }],
        deadline: request.deadline.toISOString(),
        threadId,
      })
      return structuredClone(call)
    })
  }

  /** @inheritDoc */
  award(actor: MemberRef, id: TaskCallId): Promise<AwardResult> {
    return this.serial(() => this.awardOpen(actor, id))
  }

  /** @inheritDoc */
  sweep(): Promise<readonly TaskCall[]> {
    return this.serial(async () => {
      this.assertOpen()
      const now = this.options.clock.now().getTime()
      const changed: TaskCall[] = []
      const due = [...this.domain.table('records').entries()]
        .map(([, row]) => row)
        .filter(row => row.state === 'open' && row.deadline <= now)
        .sort((left, right) => left.id.localeCompare(right.id))
      for (const row of due) {
        if (row.bids.length === 0) {
          const expired: TaskCall = { ...row, state: 'expired', capabilityGap: true }
          await this.domain.transaction((tx) => {
            tx.table('records').put(row.id, expired)
          })
          changed.push(structuredClone(expired))
          continue
        }
        const awarded = await this.awardOpen(row.coordinator, row.id)
        changed.push(awarded.call)
      }
      return changed
    })
  }

  /** @inheritDoc */
  call(id: TaskCallId): TaskCall | undefined {
    this.assertOpen()
    const found = this.domain.table('records').get(id)
    return found === undefined ? undefined : structuredClone(found)
  }

  /** @inheritDoc */
  calls(): readonly TaskCall[] {
    this.assertOpen()
    return [...this.domain.table('records').entries()]
      .map(([, row]) => structuredClone(row))
      .sort((left, right) => right.deadline - left.deadline || left.id.localeCompare(right.id))
  }

  /** @inheritDoc */
  capabilityGaps(): readonly TaskCall[] {
    return this.calls().filter(call => call.capabilityGap === true)
  }

  private async awardOpen(actor: MemberRef, id: TaskCallId): Promise<AwardResult> {
    const current = this.requireCall(id)
    if (current.state !== 'open') throw new TaskMarketCallNotOpen(id, current.state)
    if (!sameMember(actor, current.coordinator)) throw new TaskMarketNotCoordinator()
    if (current.bids.length === 0) throw new TaskMarketNoBids(id)
    const extras = new Map<ResidentId, readonly string[]>()
    for (const bid of current.bids) {
      const resident = this.options.residents.get(bid.resident)
      extras.set(bid.resident, resident?.charter.accountabilities ?? [])
    }
    const winner = pickAwardee(scoreBids(current.skills, current.bids, extras))
    /* v8 ignore next -- scoreBids keeps every bid, and an empty list already threw */
    if (winner === undefined) throw new TaskMarketNoBids(id)
    const recipient: MemberRef = { kind: 'agent', resident: winner.bid.resident }
    await this.options.bus.send(actor, {
      to: recipient,
      act: 'award',
      content: JSON.stringify({ id, taskRef: current.taskRef, awardee: winner.bid.resident, score: winner.score }),
      refs: [{ kind: 'task', id: current.taskRef }],
      threadId: ThreadId(current.threadId),
    })
    await this.options.bus.send(actor, {
      to: recipient,
      act: 'handoff',
      content: JSON.stringify({ id, taskRef: current.taskRef, owner: winner.bid.resident, criteria: current.criteria }),
      refs: [{ kind: 'task', id: current.taskRef }],
      threadId: ThreadId(current.threadId),
    })
    const access = {
      spaceId: current.spaceId,
      projectId: current.projectId,
      actorId: current.actorId,
    }
    const revision = await this.options.projectGraph.setTaskOwner(access, {
      taskPageId: current.taskRef,
      expectedRevision: current.taskRevision,
      ownerPrincipalId: ownerPrincipalOf(winner.bid.resident),
    })
    const awarded: TaskCall = {
      ...current,
      state: 'awarded',
      awardee: winner.bid.resident,
      taskRevision: revision,
    }
    await this.domain.transaction((tx) => {
      tx.table('records').put(id, awarded)
    })
    return { call: structuredClone(awarded), score: winner.score }
  }

  private async recordBid(envelope: BusEnvelope): Promise<void> {
    if (this.closed || envelope.act !== 'bid' || envelope.from.kind !== 'agent') return
    const bidder = envelope.from.resident
    const taskRef = envelope.refs.find(ref => ref.kind === 'task')?.id
    const payload = parseBid(envelope.content)
    if (payload === undefined) return
    const now = this.options.clock.now().getTime()
    const extra = this.options.residents.get(bidder)?.charter.accountabilities ?? []
    await this.domain.transaction((tx) => {
      const table = tx.table('records')
      let target: TaskCall | undefined
      for (const [, row] of table.entries()) {
        if (row.state !== 'open') continue
        if (taskRef !== undefined && row.taskRef === taskRef) {
          target = row
          break
        }
      }
      if (target === undefined) return
      if (target.deadline <= now) return
      const offered = [...payload.skills ?? [], ...extra]
      if (target.skills.length > 0 && skillMatch(target.skills, offered) === 0) return
      const bid: TaskBid = {
        resident: bidder,
        estimateMicros: payload.estimateMicros,
        load: payload.load,
        acceptanceRate: payload.acceptanceRate,
        skills: payload.skills ?? [],
        history: payload.history ?? '',
        at: envelope.createdAt,
      }
      const bids = [...target.bids.filter(item => item.resident !== bidder), bid]
      table.put(target.id, { ...target, bids })
    })
  }

  private requireCall(id: TaskCallId): TaskCall {
    this.assertOpen()
    const found = this.domain.table('records').get(id)
    if (found === undefined) throw new TaskMarketCallNotFound(id)
    return found
  }

  private assertCoordinator(actor: MemberRef, circleId: CallForProposalsRequest['circleId']): void {
    this.assertOpen()
    if (!sameMember(actor, this.options.org.coordinatorOf(circleId))) throw new TaskMarketNotCoordinator()
  }

  private assertOpen(): void {
    if (this.closed) throw new TaskMarketClosed()
  }

  private serial<T>(operation: () => Promise<T>): Promise<T> {
    const run = this.tail.then(operation)
    this.tail = run.then(() => undefined, () => undefined)
    return run
  }
}

function requiredText(value: string, field: string): string {
  const text = value.trim()
  if (text.length === 0) throw new TaskMarketInvalid(`${field} is blank`)
  return text
}

function labels(values: readonly string[], field: string): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const value of values) {
    const text = requiredText(value, field)
    if (seen.has(text)) throw new TaskMarketInvalid(`${field} repeats ${text}`)
    seen.add(text)
    result.push(text)
  }
  return result
}

function parseBid(content: string): ReturnType<typeof bidPayloadSchema.parse> | undefined {
  try {
    const value: unknown = JSON.parse(content)
    return bidPayloadSchema.parse(value)
  } catch (error) {
    // Non-JSON or schema-invalid bid text is dropped; the bus still delivered the envelope.
    void error
    return undefined
  }
}

/**
 * Exhaustiveness helper retained so a later call-state branch cannot drop a tag.
 * @param state - stored call state.
 * @returns never when the union is closed.
 */
export function assertCallState(state: TaskCall['state']): 'open' | 'awarded' | 'expired' {
  switch (state) {
    case 'open':
    case 'awarded':
    case 'expired':
      return state
    /* v8 ignore next -- TaskCallState is a closed union */
    default:
      return assertNever(state)
  }
}
