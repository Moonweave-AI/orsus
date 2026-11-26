/** Durable offboarding orchestration. Host adapters retain ownership of access control and writer exclusion. */
import { isDeepStrictEqual } from 'node:util'
import { FiberState, type Context } from '@moonweaveai/cordis'
import type { BudgetService } from '@moonweaveai/dsh-experimental-budget'
import type { DutyService } from '@moonweaveai/dsh-experimental-duty'
import { brandString, type Branded } from '@moonweaveai/dsh-brand'
import type { OffboardingFenceOwner, ResidentService } from '@moonweaveai/dsh-experimental-resident'
import type { ApprovalRef as ResidentApprovalRef } from '@moonweaveai/dsh-experimental-resident/types'
import type { Domain } from '@moonweaveai/dsh-storage-domain'
import { WorkforceError } from './errors.ts'
import {
  captureOffboardingGenerations, verifyOffboardingGenerations,
  type OffboardingSessionDirectory,
} from './offboarding-integrity.ts'
import { offboardingDomainSpec, type OffboardingCompletedStage, type OffboardingJournal, type OffboardingProgress } from './offboarding-schema.ts'
import type { ApprovalRef, MemberRef, ResidentId, WorkforceRecord, WorkforceService } from './types.ts'

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Deployment-specific writer exclusion, handoff, export and access cleanup operations. */
    workforceOffboardingHost: OffboardingHost
    /** Installed offboarding provider; the workforce assembler consumes its approved reassemble operation. */
    workforceOffboarding: WorkforceOffboarding
  }
}

/** Identifies one task, commitment, or organizational seat at its owning provider. */
export type OffboardingWorkId = Branded<'OffboardingWorkId'>
/** Opaque compare-and-set token issued by the work's owning provider. */
export type OffboardingWorkRevision = Branded<'OffboardingWorkRevision'>

/** Open obligation captured before any handoff. */
export interface OffboardingWork {
  readonly id: OffboardingWorkId
  readonly revision: OffboardingWorkRevision
  readonly kind: 'task' | 'commitment' | 'seat'
}

/**
 * Deployment adapters. Every method is required; unsupported cleanup must reject, never count as completed.
 * Implementations must persist deduplication using `key`, and reject mismatched retries.
 */
export interface OffboardingHost {
  /**
   * Freeze all new admissions and drain writers; the freeze survives restart and remains until an approved rehire.
   * @param resident - identity whose admissions and writers to exclude.
   * @param owner - exact approved request that may later release this fence.
   */
  freezeAndDrain(resident: ResidentId, owner: OffboardingFenceOwner): Promise<void>
  /**
   * Complete, read-only inventory including detached and historical Sessions, while writers remain excluded.
   * @param resident - identity whose Session associations to resolve.
   * @returns every associated Session directory without opening a writable Session.
   */
  sessions(resident: ResidentId): Promise<readonly OffboardingSessionDirectory[]>
  /**
   * Read the coordinator or explicitly approved successor. Reject a missing or inactive successor.
   * @param record - approved offboarding record.
   * @returns member receiving the open obligations and seats.
   */
  successor(record: WorkforceRecord): Promise<MemberRef>
  /**
   * Enumerate every open task, commitment (including future deadlines), and occupied organizational seat.
   * @param resident - current owner whose obligations to capture.
   * @returns complete inventory with original ownership CAS tokens.
   */
  work(resident: ResidentId): Promise<readonly OffboardingWork[]>
  /**
   * Persist one `handoff` notification under the supplied deduplication key before transferring ownership.
   * @param key - durable notification deduplication key.
   * @param work - obligation being transferred.
   * @param from - original owner.
   * @param to - approved successor.
   */
  notifyHandoff(key: string, work: OffboardingWork, from: ResidentId, to: MemberRef): Promise<void>
  /**
   * Atomically replace the expected owner and revision at the owning service. Replay of this key returns success.
   * A concurrent ownership change rejects; never overwrite it or turn it into a completed handoff.
   * @param key - durable transfer receipt key, committed atomically with the ownership write.
   * @param work - original obligation and CAS token.
   * @param from - expected owner.
   * @param to - approved successor.
   */
  transfer(key: string, work: OffboardingWork, from: ResidentId, to: MemberRef): Promise<void>
  /**
   * Create a draft for librarian review using only current facts whose source is currently readable by the circle.
   * Recheck read and copy rights at publication; retain source references and trust labels. Never publish automatically.
   * @param key - durable draft deduplication key.
   * @param record - resident and circle whose readable knowledge to stage.
   */
  exportKnowledgeDraft(key: string, record: WorkforceRecord): Promise<void>
  /**
   * Revoke credential grants, Space grants, bus subscriptions, pending approvals, and duty triggers durably.
   * @param key - durable revocation operation key.
   * @param resident - identity whose authorization to revoke.
   */
  revoke(key: string, resident: ResidentId): Promise<void>
  /**
   * Restore only grants covered by this new approval; no historical grant is implicitly restored.
   * @param key - durable grant operation key.
   * @param resident - rehired identity.
   * @param approval - newly consumed approval; reject grants it does not cover.
   */
  approveFreshGrants(key: string, resident: ResidentId, approval: ApprovalRef): Promise<void>
  /**
   * Release the durable admission freeze after restoration; rejection must leave all admission exclusion intact.
   * @param resident - restored identity whose admissions may resume.
   * @param owner - exact request whose fence may be removed.
   * @param approval - newly consumed rehire approval, verified by the adapter before release.
   */
  unfreeze(resident: ResidentId, owner: OffboardingFenceOwner, approval: ApprovalRef): Promise<void>
  /**
   * Pause duties and freeze admissions for every workforce record still in `offboarding`.
   * A record without a human offboarding approval rejects with `OffboardingFailed` and leaves later records untouched.
   */
  blockOffboardingAdmissions(): Promise<void>
}

/** Offboarding failed; completed effects remain durable, and admissions must remain frozen for operator inspection or retry. */
export class OffboardingFailed extends WorkforceError {
  readonly code = 'offboarding-failed'
  /**
   * @param stage - failed operation.
   * @param cause - originating service or storage error.
   * @param progressError - secondary failure writing the progress receipt, when it could not be recorded.
   */
  constructor(readonly stage: string, cause?: unknown, readonly progressError?: unknown) {
    super(`Offboarding failed at '${stage}'; keep admissions frozen and resume after resolving the failure.`, { cause })
  }
}

type OffboardingCheckpoint =
  | { readonly type: 'complete'; readonly stage: OffboardingCompletedStage }
  | { readonly type: 'failed'; readonly stage: string }

/** Lifecycle services and deployment adapters consumed by the offboarder. */
export interface OffboardingOptions {
  readonly workforce: Pick<WorkforceService, 'registerOffboarder' | 'record'>
  readonly residents: Pick<ResidentService, 'archive' | 'get' | 'reactivate'>
  readonly budget: Pick<BudgetService, 'accountFor' | 'closeAccount' | 'reopenAccount' | 'ensureResidentAccount'>
  readonly duties: Pick<DutyService, 'pause' | 'resume'>
  readonly host: OffboardingHost
}

function residentApproval(approval: ApprovalRef): ResidentApprovalRef {
  return { kind: 'human', principal: approval.principal, requestId: approval.requestId, at: new Date(approval.at.getTime()) }
}

function approvalOf(record: WorkforceRecord): ResidentApprovalRef {
  const transition = record.history.findLast(entry => entry.kind === 'transition' && entry.to === 'offboarding')
  if (transition?.kind !== 'transition' || transition.by.kind !== 'human' || transition.approvalRequestId === undefined) {
    throw new OffboardingFailed('approval')
  }
  return {
    kind: 'human', principal: transition.by.principal, requestId: transition.approvalRequestId, at: new Date(transition.at),
  }
}

function offboardingKey(resident: ResidentId, requestId: string): string {
  return JSON.stringify([resident, requestId])
}

/** Runs one resident lifecycle at a time, with a durable baseline and replay keys retained across Host restarts. */
export class WorkforceOffboarding {
  private tail: Promise<unknown> = Promise.resolve()
  private closed = false

  /**
   * @param domain - open offboarding journal, owned by the caller.
   * @param options - services and mandatory host adapters.
   * @param available - whether the enclosing owner still permits dependency use.
   */
  constructor(
    private readonly domain: Domain<typeof offboardingDomainSpec>, private readonly options: OffboardingOptions,
    private readonly available: () => boolean = () => true,
  ) {}

  /**
   * Finish handoffs, export, revocation and logical archival without altering Session generations.
   * Failures leave the workforce record in offboarding and retain the original digest baseline.
   * @param record - approved and committed offboarding record.
   */
  run(record: WorkforceRecord): Promise<void> {
    return this.serial(async () => {
      let stage = 'approval'
      let checkpoint: ((event: OffboardingCheckpoint) => Promise<void>) | undefined
      try {
        if (record.state !== 'offboarding' || !isDeepStrictEqual(this.options.workforce.record(record.residentId), record)) {
          throw new OffboardingFailed('state')
        }
        const approval = approvalOf(record)
        const key = offboardingKey(record.residentId, approval.requestId)
        const { host, residents } = this.options
        this.assertRunning()
        const startedAt = Date.now()
        const recordProgress = (event: OffboardingCheckpoint): Promise<void> => this.checkpoint(key, startedAt, event)
        checkpoint = recordProgress
        stage = 'freeze'
        await this.options.duties.pause(record.residentId, 'approved workforce offboarding', {
          kind: 'human', principal: approval.principal,
        })
        this.assertRunning()
        await host.freezeAndDrain(record.residentId, brandString<OffboardingFenceOwner>(approval.requestId))
        this.assertRunning()
        stage = 'baseline'
        let journal = this.domain.table('journals').get(key)
        if (journal === undefined) {
          const sessions = await host.sessions(record.residentId)
          const before = await captureOffboardingGenerations(sessions)
          this.assertRunning()
          const successor = await host.successor(record)
          if (successor.kind === 'agent' && successor.resident === record.residentId) throw new OffboardingFailed('successor')
          this.assertRunning()
          journal = { sessions: [...sessions], before, successor, work: [...await host.work(record.residentId)] }
          await this.domain.table('journals').put(key, journal)
        }
        const completed = new Set(this.domain.table('progress').get(key)?.completed)
        await recordProgress({ type: 'complete', stage: 'freeze' })
        this.assertRunning()
        stage = 'integrity'
        await this.verify(record.residentId, journal)
        if (!completed.has('handoff')) {
          for (const work of journal.work) {
            const handoffKey = JSON.stringify([key, work.kind, work.id])
            this.assertRunning()
            stage = 'handoff-notification'
            await host.notifyHandoff(handoffKey, work, record.residentId, journal.successor)
            this.assertRunning()
            stage = 'handoff-cas'
            await host.transfer(handoffKey, work, record.residentId, journal.successor)
          }
          await recordProgress({ type: 'complete', stage: 'handoff' })
        }
        if (!completed.has('knowledge-draft')) {
          this.assertRunning()
          stage = 'knowledge-draft'
          await host.exportKnowledgeDraft(key, record)
          await recordProgress({ type: 'complete', stage: 'knowledge-draft' })
        }
        if (!completed.has('revocation')) {
          this.assertRunning()
          stage = 'revocation'
          await host.revoke(key, record.residentId)
          await recordProgress({ type: 'complete', stage: 'revocation' })
        }
        if (!completed.has('budget-close')) {
          this.assertRunning()
          stage = 'budget-close'
          const account = this.options.budget.accountFor({ kind: 'resident', ref: record.residentId })
          if (account === undefined) throw new OffboardingFailed('budget-account-missing')
          await this.options.budget.closeAccount(account.id)
          await recordProgress({ type: 'complete', stage: 'budget-close' })
        }
        this.assertRunning()
        stage = 'integrity'
        await this.verify(record.residentId, journal)
        this.assertRunning()
        stage = 'archive'
        if (residents.get(record.residentId)?.state !== 'archived') await residents.archive(record.residentId, approval)
        this.assertRunning()
        stage = 'integrity'
        await this.verify(record.residentId, journal)
        await recordProgress({ type: 'complete', stage: 'archive' })
      } catch (cause) {
        if (checkpoint !== undefined && !this.closed && this.available()) {
          try {
            await checkpoint({ type: 'failed', stage })
          } catch (storageError: unknown) {
            throw new OffboardingFailed(stage, cause, storageError)
          }
        }
        throw new OffboardingFailed(stage, cause)
      }
    })
  }

  /**
   * Read committed progress for one exact approved offboarding.
   * @param resident - identity whose approved offboarding is being reviewed.
   * @param requestId - approval request id for that offboarding.
   * @returns completed phases and baseline work counts, when the provider has recorded them.
   */
  progress(resident: ResidentId, requestId: string): OffboardingProgress | undefined {
    this.assertRunning()
    const key = offboardingKey(resident, requestId)
    const progress = this.domain.table('progress').get(key)
    if (progress === undefined) return undefined
    const journal = this.domain.table('journals').get(key)
    if (journal === undefined) return structuredClone(progress)
    const counts = { task: 0, commitment: 0, seat: 0 }
    for (const item of journal.work) counts[item.kind]++
    const work = { tasks: counts.task, commitments: counts.commitment, seats: counts.seat }
    return structuredClone({ ...progress, work })
  }

  private async checkpoint(key: string, startedAt: number, event: OffboardingCheckpoint): Promise<void> {
    await this.domain.transaction((tx) => {
      this.assertRunning()
      const table = tx.table('progress')
      const previous = table.get(key)
      const completed = previous?.completed ?? []
      const next = event.type === 'complete' && !completed.includes(event.stage) ? [...completed, event.stage] : completed
      table.put(key, {
        startedAt: previous?.startedAt ?? startedAt,
        updatedAt: Date.now(),
        completed: next,
        ...(event.type === 'failed' ? { failedAt: event.stage } : {}),
      })
    })
  }

  /**
   * Restore the same identity from the latest charter, retaining memory and Sessions; use from the assembler's reassemble.
   * Workforce must have consumed this approval into assembly first. Failure keeps admissions frozen; retry uses the same approval.
   * @param record - committed assembly record.
   * @param approval - newly consumed human approval.
   */
  reassemble(record: WorkforceRecord, approval: ApprovalRef): Promise<void> {
    return this.serial(async () => {
      let stage = 'rehire-approval'
      try {
        const current = this.options.workforce.record(record.residentId)
        const last = current?.history.at(-1)
        if (current?.state !== 'assembly' || !isDeepStrictEqual(current, record)
          || last?.kind !== 'transition' || last.from !== 'archived' || last.by.kind !== 'human'
          || last.by.principal !== approval.principal || last.approvalRequestId !== approval.requestId) {
          throw new OffboardingFailed(stage)
        }
        const { host, residents } = this.options
        this.assertRunning()
        const archived = record.history.findLast(entry => entry.kind === 'transition' && entry.to === 'archived')
        const requestId = archived?.kind === 'transition' && archived.from === 'probation'
          ? approval.requestId : approvalOf(record).requestId
        const fence = brandString<OffboardingFenceOwner>(requestId)
        stage = 'rehire-freeze'
        await this.options.duties.pause(record.residentId, 'workforce rehire pending', {
          kind: 'human', principal: approval.principal,
        })
        this.assertRunning()
        await host.freezeAndDrain(record.residentId, fence)
        this.assertRunning()
        stage = 'reactivate'
        const restored = await residents.reactivate(record.residentId,
          { approvedBy: residentApproval(approval), reason: 'approved workforce rehire' })
        this.assertRunning()
        stage = 'budget-reopen'
        const account = await this.options.budget.ensureResidentAccount(restored)
        if (account === undefined) throw new OffboardingFailed('budget-account-missing')
        await this.options.budget.reopenAccount(account.id)
        this.assertRunning()
        stage = 'fresh-grants'
        await host.approveFreshGrants(JSON.stringify([record.residentId, approval.requestId]), record.residentId, approval)
        this.assertRunning()
        stage = 'unfreeze'
        await this.options.duties.resume(record.residentId, { kind: 'human', principal: approval.principal })
        this.assertRunning()
        await host.unfreeze(record.residentId, fence, approval)
      } catch (cause) {
        throw new OffboardingFailed(stage, cause)
      }
    })
  }

  /** Wait for admitted orchestration calls before closing the journal. */
  async drain(): Promise<void> { this.closed = true; await this.tail }

  private async verify(resident: ResidentId, journal: OffboardingJournal): Promise<void> {
    this.assertRunning()
    const sessions = await this.options.host.sessions(resident)
    this.assertRunning()
    await verifyOffboardingGenerations(sessions, journal.before)
    await verifyOffboardingGenerations(journal.sessions, journal.before)
  }

  private assertRunning(): void {
    if (this.closed || !this.available()) throw new OffboardingFailed('closed')
  }

  private serial<T>(work: () => Promise<T>): Promise<T> {
    if (this.closed || !this.available()) return Promise.reject(new OffboardingFailed('closed'))
    const run = this.tail.then(work)
    this.tail = run.catch(() => undefined)
    return run
  }
}

/**
 * Install the offboarder as a Cordis effect; disposal removes registration, drains work, then closes its journal.
 * The assembly provider calls the returned provider's reassemble for approved rehires.
 * @param ctx - context with storageDomain loaded.
 * @param options - lifecycle services and deployment adapters.
 * @returns the registered offboarding provider.
 */
export async function registerOffboarding(ctx: Context, options: OffboardingOptions): Promise<WorkforceOffboarding> {
  const domain = await ctx.storageDomain.open(offboardingDomainSpec)
  const provider = new WorkforceOffboarding(domain, options,
    () => ctx.fiber.uid !== null && ctx.fiber.state !== FiberState.UNLOADING && ctx.fiber.state !== FiberState.DISPOSED)
  try {
    await domain.transaction(() => undefined)
    await options.host.blockOffboardingAdmissions()
    ctx.effect(function* () {
      yield async () => {
        await provider.drain()
        await domain.close()
      }
      yield options.workforce.registerOffboarder({ name: 'resident-offboarding', run: record => provider.run(record) })
      yield ctx.provide('workforceOffboarding', provider)
    }, 'workforce.offboarding')
  } catch (error) {
    await domain.close()
    throw error
  }
  return provider
}
