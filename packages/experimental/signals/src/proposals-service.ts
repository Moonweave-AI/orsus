/**
 * Provider of `ctx.replans`. Proposals are stored in domain `replan_proposal`, routed by impact to the circle
 * coordinator or the owner's inbox, and written to the project graph through a registered applier.
 * @module @moonweaveai/dsh-experimental-signals/proposals-service
 */

import type { Domain } from '@moonweaveai/dsh-storage-domain'
import type { Clock } from '@moonweaveai/dsh-util-time'
import { assertNever } from '@moonweaveai/dsh-util-values'
import type { HumanInboxItem, HumanInboxService } from '@moonweaveai/dsh-experimental-human-inbox/types'
import type { OrgService } from '@moonweaveai/dsh-experimental-org/types'
import type { ResidentService } from '@moonweaveai/dsh-experimental-resident'
import type { MemberRef } from '@moonweaveai/dsh-experimental-resident/types'
import { flattenText, weakerTrust } from './normalize.ts'
import {
  ReplanApplierMissing, ReplanClosed, ReplanExpired, ReplanInboxUndelivered, ReplanInvalid, ReplanLimitExceeded,
  ReplanNotFound, ReplanNotPermitted, ReplanNotProposed,
} from './proposals-errors.ts'
import { classify, validateProposal } from './proposals-impact.ts'
import type { ProposalLimits, RoutePolicy } from './proposals-impact.ts'
import type { proposalDomainSpec } from './proposals-schema.ts'
import { ProposalId } from './proposals-types.ts'
import type {
  NewReplanProposal, ReplanApplier, ReplanChange, ReplanMetrics, ReplanProposal, ReplanRouteReason, ReplanService,
} from './proposals-types.ts'
import type { SignalsService, TriggerTrust } from './types.ts'

/** Domain the engine holds open for proposals. The caller closes it after {@link ReplanEngine.close}. */
export type ProposalDomain = Domain<typeof proposalDomainSpec>

/** Lowest `task` autonomy level at which an agent coordinator may apply or reject a proposal without a human. */
export const COORDINATOR_AGENT_MIN_LEVEL = 3

/** Lowest `task` autonomy level at which a resident may propose. Level 0 only observes. */
export const AUTHOR_MIN_LEVEL = 1

/** Clock, id source, ports, and the validated tunables. */
export interface ReplanEngineOptions {
  /** Used only when no explicit applier is registered; absent means no fallback writer. */
  readonly fallbackApplier?: ReplanApplier
  readonly clock: Clock
  /** Mints raw id text. Blank text is rejected before a write. Values must be unique. */
  readonly ids: () => string
  readonly signals: Pick<SignalsService, 'story' | 'signal'>
  readonly residents: Pick<ResidentService, 'get'>
  readonly org: Pick<OrgService, 'circle' | 'coordinatorOf'>
  readonly inbox: Pick<HumanInboxService, 'post' | 'get' | 'audit'>
  /** Human principal that receives owner-route items and stands in when an inbox decision has no human actor. */
  readonly ownerPrincipal: string
  readonly limits: ProposalLimits
  readonly policy: RoutePolicy
  /** Milliseconds an undecided proposal waits before it expires. */
  readonly proposalTtlMs: number
  /** Most proposals in state `proposed` or `applying`. */
  readonly maxOpenProposals: number
  /** Cap on the change listing in an owner item, in code points. */
  readonly maxDiffChars: number
  /**
   * Receives a failure the service contains: a failed apply, a skipped coordinator, an interrupted apply.
   * @param error - what happened.
   */
  readonly report: (error: unknown) => void
}

function freezeDeep<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    for (const child of Object.values(value)) freezeDeep(child)
    Object.freeze(value)
  }
  return value
}

function owned<T>(value: T): T {
  return freezeDeep(structuredClone(value))
}

function sameMember(left: MemberRef, right: MemberRef): boolean {
  return left.kind === 'human'
    ? right.kind === 'human' && left.principal === right.principal
    : right.kind === 'agent' && left.resident === right.resident
}

function failureText(error: unknown): string {
  return error instanceof Error ? error.message : 'unknown failure'
}

/** Stores proposals, routes them by impact, and applies decided ones through the registered applier. */
export class ReplanEngine implements ReplanService {
  private applier: ReplanApplier | undefined
  private closed = false
  private shutdown: Promise<void> | undefined
  private tail: Promise<unknown> = Promise.resolve()

  /**
   * @param domain - open replan_proposal domain.
   * @param options - clock, ports, and tunables.
   */
  constructor(private readonly domain: ProposalDomain, private readonly options: ReplanEngineOptions) {}

  /** @inheritDoc */
  submit(input: NewReplanProposal): Promise<ReplanProposal> {
    const captured = owned(input)
    return this.enqueue(() => this.create(validateProposal(captured, this.options.limits)))
  }

  /** @inheritDoc */
  apply(id: ProposalId, actor: MemberRef): Promise<ReplanProposal> {
    return this.enqueue(async () => {
      const proposal = await this.awaiting(id)
      this.assertCoordinator(proposal, actor)
      return this.execute(proposal, actor)
    })
  }

  /** @inheritDoc */
  reject(id: ProposalId, actor: MemberRef): Promise<ReplanProposal> {
    return this.enqueue(async () => {
      const proposal = await this.awaiting(id)
      this.assertCoordinator(proposal, actor)
      return this.put({ ...proposal, state: 'rejected', decidedBy: actor, decidedAt: this.now() })
    })
  }

  /** @inheritDoc */
  settle(id: ProposalId): Promise<ReplanProposal> {
    return this.enqueue(() => this.settleOwner(this.require(id)))
  }

  /** @inheritDoc */
  proposal(id: ProposalId): ReplanProposal | undefined {
    this.assertOpen()
    const row = this.domain.table('records').get(id)
    return row === undefined ? undefined : owned(row)
  }

  /** @inheritDoc */
  proposals(): readonly ReplanProposal[] {
    this.assertOpen()
    return owned(this.list())
  }

  /** @inheritDoc */
  metrics(): ReplanMetrics {
    this.assertOpen()
    const rows = this.list()
    const count = (state: ReplanProposal['state']): number => rows.filter(row => row.state === state).length
    const applied = count('applied')
    const decided = applied + count('rejected') + count('expired')
    const latencies = rows.map(row => row.latencyMs).sort((a, b) => a - b)
    return {
      submitted: rows.length,
      applied,
      rejected: count('rejected'),
      expired: count('expired'),
      failed: count('failed'),
      ...(decided === 0 ? {} : { acceptanceRate: applied / decided }),
      latencySamples: latencies.length,
      ...(latencies.length === 0
        ? {}
        : { latencyP50Ms: latencies[Math.floor((latencies.length - 1) / 2)], latencyMaxMs: latencies[latencies.length - 1] }),
    }
  }

  /** @inheritDoc */
  registerApplier(applier: ReplanApplier): () => void {
    this.assertOpen()
    if (this.applier !== undefined) throw new ReplanInvalid('a re-plan applier is already registered')
    this.applier = applier
    this.recover().catch(this.options.report)
    return () => {
      if (this.applier === applier) this.applier = undefined
    }
  }

  /** @inheritDoc */
  recover(): Promise<number> {
    return this.enqueue(async () => {
      let changed = 0
      for (const proposal of this.list()) {
        const next = await this.recoverOne(proposal)
        if (next !== proposal) changed += 1
      }
      return changed
    })
  }

  /** @inheritDoc */
  close(): Promise<void> {
    if (this.shutdown !== undefined) return this.shutdown
    this.closed = true
    this.shutdown = this.tail.then(() => undefined)
    return this.shutdown
  }

  private enqueue<T>(work: () => Promise<T> | T): Promise<T> {
    const run = this.tail.then(() => {
      if (this.closed) throw new ReplanClosed()
      return work()
    })
    this.tail = run.then(() => undefined, () => undefined)
    return run
  }

  private assertOpen(): void {
    if (this.closed) throw new ReplanClosed()
  }

  private async create(input: NewReplanProposal): Promise<ReplanProposal> {
    const open = this.list().filter(row => row.state === 'proposed' || row.state === 'applying').length
    if (open >= this.options.maxOpenProposals) throw new ReplanLimitExceeded('maxOpenProposals', this.options.maxOpenProposals)
    this.assertAuthor(input)
    if (this.options.org.circle(input.circleId) === undefined) throw new ReplanInvalid(`circle '${input.circleId}' does not exist`)
    const { trust, firstReceivedAt } = this.readEvidence(input)
    const decision = classify(input.impact, input.changes, trust, this.options.policy)
    const routing = decision.route === 'coordinator' && !this.hasIndependentCoordinator(input)
      ? { route: 'owner' as const, reason: 'no-coordinator' as const }
      : { route: decision.route, reason: decision.reason }
    const now = this.now()
    const id = ProposalId(this.mint('replan-'))
    if (this.domain.table('records').get(id) !== undefined) throw new ReplanInvalid(`id '${id}' is already a proposal`)
    const stored = await this.put({
      id,
      ...(input.storyId === undefined ? {} : { storyId: input.storyId }),
      author: input.author,
      circleId: input.circleId,
      impact: input.impact,
      changes: input.changes,
      evidence: input.evidence,
      state: 'proposed',
      route: routing.route,
      routeReason: routing.reason,
      createdAt: now,
      expiresAt: now + this.options.proposalTtlMs,
      latencyMs: Math.max(0, now - firstReceivedAt),
    })
    return routing.route === 'owner' ? this.deliver(stored) : stored
  }

  private assertAuthor(input: NewReplanProposal): void {
    const author = this.options.residents.get(input.author)
    if (author === undefined || author.state === 'archived') {
      throw new ReplanNotPermitted(`resident '${input.author}' is unknown or archived`)
    }
    if (author.charter.autonomy.task < AUTHOR_MIN_LEVEL) {
      throw new ReplanNotPermitted(
        `resident '${input.author}' has task autonomy ${author.charter.autonomy.task}; proposing needs at least ${AUTHOR_MIN_LEVEL}`,
      )
    }
  }

  private readEvidence(input: NewReplanProposal): { trust: TriggerTrust; firstReceivedAt: number } {
    const story = input.storyId === undefined ? undefined : this.options.signals.story(input.storyId)
    if (input.storyId !== undefined && story === undefined) throw new ReplanInvalid(`story '${input.storyId}' does not exist`)
    let trust: TriggerTrust = story?.trust ?? 'verified'
    let firstReceivedAt = Number.POSITIVE_INFINITY
    for (const id of input.evidence.signals) {
      const signal = this.options.signals.signal(id)
      if (signal === undefined) throw new ReplanInvalid(`evidence signal '${id}' does not exist`)
      if (story !== undefined && !story.signals.includes(id)) {
        throw new ReplanInvalid(`evidence signal '${id}' is not in story '${story.id}'`)
      }
      trust = weakerTrust(trust, signal.trust)
      firstReceivedAt = Math.min(firstReceivedAt, signal.receivedAt)
    }
    return { trust, firstReceivedAt }
  }

  private hasIndependentCoordinator(input: NewReplanProposal): boolean {
    const coordinator = this.coordinator(input.circleId)
    return coordinator !== undefined && !(coordinator.kind === 'agent' && coordinator.resident === input.author)
  }

  private coordinator(circleId: ReplanProposal['circleId']): MemberRef | undefined {
    try {
      return this.options.org.coordinatorOf(circleId)
    } catch (error) {
      // Any org failure (unassigned role, missing row) leaves the circle without a usable coordinator.
      this.options.report(error)
      return undefined
    }
  }

  private async deliver(proposal: ReplanProposal): Promise<ReplanProposal> {
    let item: HumanInboxItem
    try {
      item = await this.options.inbox.post({
        kind: 'proposal',
        to: [this.options.ownerPrincipal],
        from: { kind: 'agent', resident: proposal.author },
        title: `Re-plan proposal in circle ${flattenText(proposal.circleId, 80)}: ${this.reasonText(proposal.routeReason)}`,
        body: proposal.evidence.summary,
        basis: {
          ...(proposal.storyId === undefined ? {} : { trigger: proposal.storyId }),
          triage: `route ${proposal.routeReason}; ${proposal.changes.length} change(s); `
            + `schedule ${proposal.impact.scheduleDeltaDays} day(s)`,
          diff: this.diff(proposal.changes),
        },
        expiresAt: proposal.expiresAt,
      })
    } catch (error) {
      throw new ReplanInboxUndelivered(proposal.id, failureText(error), error instanceof Error ? error : undefined)
    }
    const delivered = await this.put({ ...proposal, inboxItemId: item.id })
    return this.settleOrReport(delivered)
  }

  private reasonText(reason: ReplanRouteReason): string {
    switch (reason) {
      /* v8 ignore next -- a low-impact proposal takes the coordinator route and never posts an owner item */
      case 'low-impact': return 'low impact'
      case 'key-result': return 'affects a key result'
      case 'milestone': return 'changes a milestone'
      case 'schedule': return 'moves the schedule past the coordinator limit'
      case 'size': return 'has more changes than the coordinator limit'
      case 'untrusted': return 'rests on untrusted evidence'
      case 'unverifiable': return 'contains changes whose impact cannot be verified'
      case 'no-coordinator': return 'the circle has no independent coordinator'
      /* v8 ignore next -- closed ReplanRouteReason union exhaustiveness guard */
      default: return assertNever(reason)
    }
  }

  private diff(changes: readonly ReplanChange[]): string {
    const lines = changes.map(change => `${change.op} ${change.target.kind} ${change.target.id} ${JSON.stringify(change.patch)}`)
    const chars = Array.from(lines.join('\n'))
    return chars.length <= this.options.maxDiffChars ? chars.join('') : `${chars.slice(0, this.options.maxDiffChars).join('')}\n(truncated)`
  }

  private async awaiting(id: ProposalId): Promise<ReplanProposal> {
    const proposal = this.require(id)
    if (proposal.state !== 'proposed') throw new ReplanNotProposed(id, proposal.state)
    if (this.now() >= proposal.expiresAt) {
      await this.put({ ...proposal, state: 'expired', decidedAt: this.now() })
      throw new ReplanExpired(id)
    }
    return proposal
  }

  private require(id: ProposalId): ReplanProposal {
    const proposal = this.domain.table('records').get(id)
    if (proposal === undefined) throw new ReplanNotFound(id)
    return proposal
  }

  private assertCoordinator(proposal: ReplanProposal, actor: MemberRef): void {
    if (proposal.route !== 'coordinator') throw new ReplanNotPermitted('this proposal is decided by the owner in the inbox')
    const coordinator = this.coordinator(proposal.circleId)
    if (coordinator === undefined) throw new ReplanNotPermitted(`circle '${proposal.circleId}' has no coordinator`)
    if (!sameMember(coordinator, actor)) throw new ReplanNotPermitted('only the circle coordinator may decide this proposal')
    if (actor.kind !== 'agent') return
    if (actor.resident === proposal.author) throw new ReplanNotPermitted('a resident cannot decide its own proposal')
    const resident = this.options.residents.get(actor.resident)
    if (resident === undefined || resident.state === 'archived' || resident.charter.autonomy.task < COORDINATOR_AGENT_MIN_LEVEL) {
      throw new ReplanNotPermitted(`an agent coordinator needs task autonomy ${COORDINATOR_AGENT_MIN_LEVEL} to decide without a human`)
    }
  }

  private async execute(proposal: ReplanProposal, approvedBy: MemberRef): Promise<ReplanProposal> {
    const applier = this.applier ?? this.options.fallbackApplier
    if (applier === undefined) throw new ReplanApplierMissing()
    const reserved = await this.put({ ...proposal, state: 'applying', decidedBy: approvedBy, decidedAt: this.now() })
    let receipt
    try {
      receipt = await applier.apply({
        proposalId: proposal.id, changes: proposal.changes, approvedBy, route: proposal.route,
      })
    } catch (error) {
      this.options.report(error)
      return this.put({
        ...reserved,
        state: 'failed',
        failure: flattenText(
          `Apply outcome unknown; inspect revisions that carry proposal id ${proposal.id}: ${failureText(error)}`,
          this.options.limits.maxSummaryChars,
        ),
      })
    }
    return this.put({ ...reserved, state: 'applied', receipt })
  }

  private async settleOwner(proposal: ReplanProposal): Promise<ReplanProposal> {
    if (proposal.state !== 'proposed') throw new ReplanNotProposed(proposal.id, proposal.state)
    if (proposal.route !== 'owner') throw new ReplanNotPermitted('this proposal is decided by the circle coordinator')
    if (proposal.inboxItemId === undefined) throw new ReplanNotPermitted('the owner item has not been posted; call recover')
    const item = this.options.inbox.get(proposal.inboxItemId)
    if (item === undefined) throw new ReplanInvalid(`inbox item '${proposal.inboxItemId}' does not exist`)
    switch (item.state) {
      case 'open':
        return proposal
      case 'approved':
        return this.execute(proposal, this.decider(item, 'approved'))
      case 'rejected':
        return this.put({ ...proposal, state: 'rejected', decidedBy: this.decider(item, 'rejected'), decidedAt: this.now() })
      case 'expired':
        return this.put({ ...proposal, state: 'expired', decidedAt: this.now() })
      case 'done':
        throw new ReplanInvalid(`inbox item '${item.id}' is done; a proposal item is approved or rejected`)
      /* v8 ignore next -- closed InboxItemState union exhaustiveness guard */
      default:
        return assertNever(item.state)
    }
  }

  private decider(item: HumanInboxItem, action: 'approved' | 'rejected'): MemberRef {
    const entry = this.options.inbox.audit(item.id).filter(candidate => candidate.action === action).at(-1)
    const actor = entry?.actor
    if (actor !== undefined && actor.kind === 'human') return actor
    return { kind: 'human', principal: this.options.ownerPrincipal }
  }

  private async recoverOne(proposal: ReplanProposal): Promise<ReplanProposal> {
    if (proposal.state === 'applying') {
      this.options.report(new ReplanInvalid(`apply of proposal '${proposal.id}' was interrupted; outcome unknown`))
      return this.put({
        ...proposal,
        state: 'failed',
        failure: `Apply interrupted; outcome unknown. Inspect revisions that carry proposal id ${proposal.id}.`,
      })
    }
    if (proposal.state !== 'proposed') return proposal
    if (proposal.route === 'owner' && proposal.inboxItemId !== undefined) {
      return this.settleOrReport(proposal)
    }
    if (this.now() >= proposal.expiresAt) return this.put({ ...proposal, state: 'expired', decidedAt: this.now() })
    if (proposal.route === 'owner') return this.redeliver(proposal)
    return proposal
  }

  private async settleOrReport(proposal: ReplanProposal): Promise<ReplanProposal> {
    try {
      return await this.settleOwner(proposal)
    } catch (error) {
      this.options.report(error)
      return proposal
    }
  }

  private async redeliver(proposal: ReplanProposal): Promise<ReplanProposal> {
    try {
      return await this.deliver(proposal)
    } catch (error) {
      this.options.report(error)
      return proposal
    }
  }

  private list(): ReplanProposal[] {
    return [...this.domain.table('records').entries()]
      .map(([, proposal]) => proposal)
      .sort((left, right) => left.createdAt - right.createdAt || left.id.localeCompare(right.id))
  }

  private put(proposal: ReplanProposal): Promise<ReplanProposal> {
    const captured = owned(proposal)
    return this.domain.transaction((tx) => {
      tx.table('records').put(captured.id, captured)
      return captured
    })
  }

  private now(): number {
    const time = this.options.clock.now().getTime()
    if (!Number.isSafeInteger(time) || time < 0) throw new ReplanInvalid('clock returned a time the service cannot store')
    return time
  }

  private mint(prefix: string): string {
    const raw = this.options.ids().trim()
    if (raw.length === 0) throw new ReplanInvalid('id source returned a blank id')
    return `${prefix}${raw}`
  }
}
