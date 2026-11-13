/**
 * Provider of `ctx.taskMarket`. Calls live in domain `task_call`.
 * @module @moonweaveai/dsh-experimental-task-market/service
 */

import { ThreadId, type AgentBusService, type BusEnvelope } from '@moonweaveai/dsh-experimental-agent-bus'
import { CircleId, type OrgService } from '@moonweaveai/dsh-experimental-org'
import type { ResidentService } from '@moonweaveai/dsh-experimental-resident'
import { ResidentId, type MemberRef } from '@moonweaveai/dsh-experimental-resident/types'
import type ProjectGraph from '@moonweaveai/dsh-project-graph'
import { ProjectGraphError } from '@moonweaveai/dsh-project-graph'
import type { Domain } from '@moonweaveai/dsh-storage-domain'
import type { Clock } from '@moonweaveai/dsh-util-time'
import {
  TaskMarketCallNotFound, TaskMarketCallNotOpen, TaskMarketCallOpen, TaskMarketClosed, TaskMarketInvalid,
  TaskMarketNoBids, TaskMarketNotCoordinator, TaskMarketCallFailed,
} from './errors.ts'
import { currentMembers, ownerPrincipalOf, sameMember } from './members.ts'
import { BID_FORMAT, bidPayloadSchema } from './schema.ts'
import type { taskCallDomainSpec } from './schema.ts'
import { pickAwardee, scoreBids, skillMatch, type ScoredBid } from './score.ts'
import {
  TaskCallId,
  type AwardResult, type BidOutcome, type CallForProposalsRequest, type SweepOutcome,
  type TaskBid, type TaskCall, type TaskCallFailure, type TaskMarketService,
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
   * Record a bid or return an actionable rejection reason without rejecting bus delivery.
   * @param envelope - delivered envelope.
   * @returns whether the bid was stored, or why it was ignored.
   */
  observeEnvelope(envelope: BusEnvelope): Promise<BidOutcome> {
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
      for (const [, row] of [...this.domain.table('records').entries()]) {
        if (row.taskRef !== taskRef || row.state !== 'open') continue
        if (row.deadline > this.options.clock.now().getTime()) throw new TaskMarketCallOpen(taskRef)
        await this.resolveDue(row)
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
      try {
        await this.options.bus.send(actor, {
          to: { kind: 'circle', id: CircleId(request.circleId) },
          act: 'cfp',
          content: JSON.stringify({
            id, taskRef, skills, deadline: request.deadline.toISOString(), criteria, bidFormat: BID_FORMAT,
          }),
          refs: [{ kind: 'task', id: taskRef }],
          deadline: request.deadline.toISOString(),
          threadId,
        })
      } catch (error) {
        throw await this.fail(call, { code: 'cfp-send-failed', detail: 'CFP delivery failed. Inspect the thread before posting a new call.' }, error)
      }
      return structuredClone(call)
    })
  }

  /** @inheritDoc */
  award(actor: MemberRef, id: TaskCallId): Promise<AwardResult> {
    return this.serial(() => this.awardOpen(actor, id))
  }

  /** @inheritDoc */
  sweep(): Promise<readonly SweepOutcome[]> {
    return this.serial(async () => {
      this.assertOpen()
      const now = this.options.clock.now().getTime()
      const outcomes: SweepOutcome[] = []
      const due = [...this.domain.table('records').entries()]
        .map(([, row]) => row)
        .filter(row => row.state === 'open' && row.deadline <= now)
        .sort((left, right) => left.id.localeCompare(right.id))
      for (const row of due) {
        try {
          outcomes.push(await this.resolveDue(row))
        } catch (error) {
          let reason: TaskCallFailure = error instanceof TaskMarketCallFailed ? error.failure
            : { code: 'unexpected', detail: 'Call resolution failed. Inspect the call and task owner before retrying.' }
          let failed: TaskCall | undefined
          try {
            const stored = this.requireCall(row.id)
            if (stored.state !== 'failed') await this.fail(stored, reason, error)
            failed = this.call(row.id)
          } catch (failure) {
            reason = { ...reason, detail: `${reason.detail} Failure recording also failed (${errorDetail(failure)}); stored state is unconfirmed. Ask the host to repair storage before retrying.` }
          }
          outcomes.push({ kind: 'failed', id: row.id, taskRef: row.taskRef, reason, call: failed })
        }
      }
      return outcomes
    })
  }

  private async resolveDue(row: TaskCall): Promise<SweepOutcome> {
    if (row.bids.length > 0) return { kind: 'awarded', ...await this.awardOpen(row.coordinator, row.id) }
    const expired: TaskCall = { ...row, state: 'expired', capabilityGap: true }
    await this.domain.transaction((tx) => { tx.table('records').put(row.id, expired) })
    return { kind: 'expired', call: structuredClone(expired) }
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
    try {
      this.assertCoordinator(actor, current.circleId)
    } catch (error) {
      throw await this.fail(current, { code: 'not-coordinator',
        detail: 'The stored coordinator is no longer authorized. Ask the current circle coordinator to post a new call.' }, error)
    }
    if (current.bids.length === 0) throw new TaskMarketNoBids(id)
    let revision: number
    let winner: ScoredBid | undefined
    try {
      const extras = new Map<ResidentId, readonly string[]>()
      for (const bid of current.bids) {
        const resident = this.options.residents.get(bid.resident)
        extras.set(bid.resident, resident?.charter.accountabilities ?? [])
      }
      winner = pickAwardee(scoreBids(current.skills, current.bids, extras))
      /* v8 ignore next -- scoreBids preserves nonempty bids */
      if (winner === undefined) throw new TaskMarketNoBids(id)
      const access = { spaceId: current.spaceId, projectId: current.projectId, actorId: current.actorId }
      const ownerPrincipalId = ownerPrincipalOf(winner.bid.resident)
      const claim = () => this.options.projectGraph.setTaskOwner(access, {
        taskPageId: current.taskRef,
        expectedRevision: this.options.projectGraph.taskRevision(access, current.taskRef),
        ownerPrincipalId,
      })
      try {
        revision = await claim()
      } catch (error) {
        if (!(error instanceof ProjectGraphError) || error.code !== 'REVISION_CONFLICT') throw error
        revision = await claim()
      }
    } catch (error) {
      const code = error instanceof ProjectGraphError && error.code === 'REVISION_CONFLICT' ? 'revision-conflict' : 'task-write-failed'
      throw await this.fail(current, {
        code, detail: 'Ownership was not confirmed. Inspect the task owner and current coordinator before posting a new call.',
      }, error)
    }
    const awarded: TaskCall = { ...current, state: 'awarded', awardee: winner.bid.resident, taskRevision: revision }
    try {
      await this.domain.transaction((tx) => { tx.table('records').put(id, awarded) })
    } catch (error) {
      throw await this.fail(current, { code: 'task-write-failed',
        detail: 'Owner assigned, but award recording failed. Inspect the task owner and repair storage before posting a new call.' }, error)
    }
    const recipient: MemberRef = { kind: 'agent', resident: winner.bid.resident }
    try {
      await this.options.bus.send(actor, {
        to: recipient, act: 'award',
        content: JSON.stringify({ id, taskRef: current.taskRef, awardee: winner.bid.resident, score: winner.score }),
        refs: [{ kind: 'task', id: current.taskRef }], threadId: ThreadId(current.threadId),
      })
      await this.options.bus.send(actor, {
        to: recipient, act: 'handoff',
        content: JSON.stringify({ id, taskRef: current.taskRef, owner: winner.bid.resident, criteria: current.criteria }),
        refs: [{ kind: 'task', id: current.taskRef }], threadId: ThreadId(current.threadId),
      })
    } catch (error) {
      return { call: structuredClone(awarded), score: winner.score,
        notificationFailure: `Owner assigned; notification delivery is unconfirmed (${errorDetail(error)}). Inspect the thread and contact the awardee; do not award again.` }
    }
    return { call: structuredClone(awarded), score: winner.score }
  }

  private async fail(call: TaskCall, failure: TaskCallFailure, cause: unknown): Promise<TaskMarketCallFailed> {
    try {
      await this.domain.transaction((tx) => { tx.table('records').put(call.id, { ...call, state: 'failed', failure }) })
    } catch (error) {
      throw new TaskMarketCallFailed(call.id, { ...failure,
        detail: `${failure.detail} Failed state could not be saved; repair storage and inspect the task owner before retrying.` },
      { cause: new AggregateError([cause, error], 'Call operation and failure recording both failed.') }, false)
    }
    return new TaskMarketCallFailed(call.id, failure, { cause })
  }

  private async recordBid(envelope: BusEnvelope): Promise<BidOutcome> {
    if (this.closed) return ignored('closed', 'Market closed; ask the host to restart it.')
    if (envelope.act !== 'bid' || envelope.from.kind !== 'agent') return ignored('not-a-bid', 'Use act=bid from a resident agent.')
    const bidder = envelope.from.resident
    const taskRef = envelope.refs.find(ref => ref.kind === 'task')?.id
    if (taskRef === undefined) return ignored('missing-task-ref', 'Add refs: [{kind:"task",id:"<taskRef>"}].')
    const parsed = parseBid(envelope.content)
    if (!parsed.success) return parsed.outcome
    const payload = parsed.payload
    const target = [...this.domain.table('records').entries()].map(([, row]) => row)
      .find(row => row.state === 'open' && row.taskRef === taskRef)
    if (target === undefined) return ignored('no-open-call', 'Ask the coordinator for an open call for this task.')
    if (envelope.threadId !== target.threadId) return ignored('wrong-thread', `Reply on thread ${target.threadId}.`)
    if (!currentMembers(this.options.org, target.circleId).some(member => sameMember(member, envelope.from))) {
      return ignored('not-in-circle', 'Join a current role in the call circle before bidding.')
    }
    if (target.deadline <= this.options.clock.now().getTime()) return ignored('late', 'The deadline passed; ask for a new call.')
    const extra = this.options.residents.get(bidder)?.charter.accountabilities ?? []
    const offered = [...payload.skills ?? [], ...extra]
    if (target.skills.length > 0 && skillMatch(target.skills, offered) === 0) {
      return ignored('no-skill-match', `Offer at least one required skill: ${target.skills.join(', ')}.`)
    }
    const bid: TaskBid = {
      resident: bidder, estimateMicros: payload.estimateMicros, load: payload.load,
      acceptanceRate: payload.acceptanceRate, skills: payload.skills ?? [], history: payload.history ?? '', at: envelope.createdAt,
    }
    await this.domain.transaction((tx) => {
      tx.table('records').put(target.id, { ...target, bids: [...target.bids.filter(item => item.resident !== bidder), bid] })
    })
    return { recorded: true, callId: target.id }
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

function parseBid(content: string):
  | { success: true; payload: ReturnType<typeof bidPayloadSchema.parse> }
  | { success: false; outcome: BidOutcome } {
  let value: unknown
  try {
    value = JSON.parse(content)
  } catch (error) {
    return { success: false, outcome: ignored('malformed-json', `Send a JSON object (${errorDetail(error)}). ${BID_FORMAT}`) }
  }
  const parsed = bidPayloadSchema.safeParse(value)
  if (!parsed.success) return { success: false, outcome: ignored('invalid-bid', `${parsed.error.message}. ${BID_FORMAT}`) }
  return { success: true, payload: parsed.data }
}

function ignored(reason: Extract<BidOutcome, { recorded: false }>['reason'], detail: string): BidOutcome {
  return { recorded: false, reason, detail }
}

function errorDetail(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
