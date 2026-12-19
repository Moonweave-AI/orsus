/**
 * Transactional outbox, idempotent command execution, reconciliation gating for
 * `external_outcome_unknown`, revocation persistence, and long-task generational
 * lease / fencing-token / cancellation state machine built directly over
 * `Domain.transaction` and `scopedTxTable`.
 * @module @moonweaveai/orsus-storage-domain/execution
 */

import { z } from 'zod'
import { brandString } from '@moonweaveai/orsus-brand'
import { assertNever, type JsonValue } from '@moonweaveai/orsus-util-values'
import {
  AuthorityError,
  CausationId,
  CommandAction,
  FencingToken,
  IdempotencyKey,
  LeaseId,
  OrgId,
  OutboxEventId,
  PrincipalId,
  ResourceVersion,
  SpaceId,
  TaskId,
  TaskSeq,
  assertAuthoritativeContext,
  commandReceiptSchema,
  computeRequestDigest,
  idSchema,
  isAuthorizedSourceTrust,
  nonNegativeSafeInt,
  positiveSafeInt,
  revocationRecordSchema,
  verifyPreExecute,
  type AppliedCommandReceipt,
  type CommandReceipt,
  type ExecutionContext,
  type ExpectedExecutionGate,
  type PreExecuteSnapshot,
  type RevocationRecord,
  type SourceTrust,
  type UnknownOutcomeCommandReceipt,
} from './authority.ts'
import type { Domain, DomainTransaction, DomainTransactionTable, KvTable } from './domain.ts'
import { scopedKey, scopedTxTable, scopedTable, type ScopedTable, type ScopedTransactionTable } from './scoped.ts'
import { domainTable, type DomainSpec, type DomainTableSpec, type TableValueOf } from './spec.ts'

/** Closed long-task lifecycle states from queued execution through terminal or reconciliation-gated outcome. */
export const TASK_STATES = [
  'queued',
  'running',
  'waiting_input_or_approval',
  'cancel_requested',
  'terminal',
  'external_outcome_unknown',
] as const

/** One state in the long-task lifecycle state machine. */
export type TaskState = (typeof TASK_STATES)[number]

/** Error codes emitted by idempotency, outbox, reconciliation, and lease/state-machine checks. */
export type ExecutionErrorCode =
  | 'idempotency-conflict'
  | 'reconciliation-required'
  | 'record-not-found'
  | 'invalid-transition'
  | 'task-terminal'
  | 'lease-held'
  | 'lease-mismatch'
  | 'lease-expired'
  | 'stale-fencing-token'
  | 'seq-conflict'
  | 'invalid-reconciliation'

/** Typed failure raised by idempotency, reconciliation, and generational lease operations. */
export class ExecutionError extends Error {
  override readonly name = 'ExecutionError'

  /**
   * @param code - stable discriminant identifying the rejected execution invariant.
   * @param message - human-readable diagnostic explaining the failure.
   * @param options - optional standard error cause and retained receipt (when reconciliation is required).
   */
  constructor(
    readonly code: ExecutionErrorCode,
    message: string,
    options?: ErrorOptions & { readonly receipt?: CommandReceipt },
  ) {
    super(message, options)
    if (options?.receipt !== undefined) this.receipt = options.receipt
  }

  /** Existing durable receipt attached when a command collides or awaits reconciliation. */
  readonly receipt?: CommandReceipt
}

/** Error thrown by an outbox delivery handler when an external side effect timed out with an ambiguous outcome. */
export class ExternalOutcomeUnknownError extends Error {
  override readonly name = 'ExternalOutcomeUnknownError'

  /**
   * @param reason - diagnostic explaining why the external outcome could not be confirmed.
   * @param options - optional standard error cause.
   */
  constructor(readonly reason: string, options?: ErrorOptions) {
    super(reason, options)
  }
}

/** Durable idempotency entry keyed by `(spaceId, idempotencyKey)`. */
export interface IdempotencyRecord {
  readonly idempotencyKey: IdempotencyKey
  readonly orgId: OrgId
  readonly spaceId: SpaceId
  readonly action: CommandAction
  readonly requestDigest: string
  readonly resourceVersion: ResourceVersion
  readonly status: 'applied' | 'external_outcome_unknown'
  readonly receipt: CommandReceipt
  readonly createdAt: number
  readonly updatedAt: number
  readonly reconciledBy: PrincipalId | null
  readonly reconciliationNote: string | null
}

/** Durable zod schema for {@link IdempotencyRecord}. */
export const idempotencyRecordSchema: z.ZodType<IdempotencyRecord> = z.object({
  idempotencyKey: idSchema('idempotencyKey', brandString<IdempotencyKey>),
  orgId: idSchema('orgId', brandString<OrgId>),
  spaceId: idSchema('spaceId', brandString<SpaceId>),
  action: idSchema('action', brandString<CommandAction>),
  requestDigest: z.string().min(1),
  resourceVersion: nonNegativeSafeInt.transform(ResourceVersion),
  status: z.enum(['applied', 'external_outcome_unknown']),
  receipt: commandReceiptSchema,
  createdAt: nonNegativeSafeInt,
  updatedAt: nonNegativeSafeInt,
  reconciledBy: idSchema('reconciledBy', brandString<PrincipalId>).nullable(),
  reconciliationNote: z.string().min(1).nullable(),
})

/** Durable transactional outbox event committed atomically with its domain write. */
export interface OutboxRecord {
  readonly eventId: OutboxEventId
  readonly orgId: OrgId
  readonly spaceId: SpaceId
  readonly causationId: CausationId
  readonly idempotencyKey: IdempotencyKey
  readonly topic: string
  readonly payload: JsonValue
  readonly status: 'pending' | 'delivered' | 'external_outcome_unknown'
  readonly attempts: number
  readonly lastError: string | null
  readonly createdAt: number
  readonly deliveredAt: number | null
  readonly deliveredBy: PrincipalId | null
}

/** Durable zod schema for {@link OutboxRecord}. */
export const outboxRecordSchema: z.ZodType<OutboxRecord> = z.object({
  eventId: idSchema('eventId', brandString<OutboxEventId>),
  orgId: idSchema('orgId', brandString<OrgId>),
  spaceId: idSchema('spaceId', brandString<SpaceId>),
  causationId: idSchema('causationId', brandString<CausationId>),
  idempotencyKey: idSchema('idempotencyKey', brandString<IdempotencyKey>),
  topic: z.string().min(1),
  payload: z.json(),
  status: z.enum(['pending', 'delivered', 'external_outcome_unknown']),
  attempts: nonNegativeSafeInt,
  lastError: z.string().nullable(),
  createdAt: nonNegativeSafeInt,
  deliveredAt: nonNegativeSafeInt.nullable(),
  deliveredBy: idSchema('deliveredBy', brandString<PrincipalId>).nullable(),
})

/** Per-consumer durable acknowledgment record preventing duplicate outbox delivery. */
export interface OutboxAckRecord {
  readonly consumerId: string
  readonly eventId: OutboxEventId
  readonly spaceId: SpaceId
  readonly acknowledgedAt: number
}

/** Durable zod schema for {@link OutboxAckRecord}. */
export const outboxAckRecordSchema: z.ZodType<OutboxAckRecord> = z.object({
  consumerId: z.string().min(1),
  eventId: idSchema('eventId', brandString<OutboxEventId>),
  spaceId: idSchema('spaceId', brandString<SpaceId>),
  acknowledgedAt: nonNegativeSafeInt,
})

/** Durable long-task state and generational lease record keyed by `(spaceId, taskId)`. */
export interface TaskLeaseRecord {
  readonly taskId: TaskId
  readonly orgId: OrgId
  readonly spaceId: SpaceId
  readonly state: TaskState
  readonly seq: TaskSeq
  readonly leaseId: LeaseId | null
  readonly holderId: PrincipalId | null
  readonly fencingToken: FencingToken
  readonly leaseExpiresAt: number | null
  readonly cancelRequestedAt: number | null
  readonly terminalReason: string | null
  readonly updatedAt: number
}

/** Durable zod schema for {@link TaskLeaseRecord}. */
export const taskLeaseRecordSchema: z.ZodType<TaskLeaseRecord> = z.object({
  taskId: idSchema('taskId', brandString<TaskId>),
  orgId: idSchema('orgId', brandString<OrgId>),
  spaceId: idSchema('spaceId', brandString<SpaceId>),
  state: z.enum(TASK_STATES),
  seq: positiveSafeInt.transform(TaskSeq),
  leaseId: idSchema('leaseId', brandString<LeaseId>).nullable(),
  holderId: idSchema('holderId', brandString<PrincipalId>).nullable(),
  fencingToken: positiveSafeInt.transform(FencingToken),
  leaseExpiresAt: nonNegativeSafeInt.nullable(),
  cancelRequestedAt: nonNegativeSafeInt.nullable(),
  terminalReason: z.string().min(1).nullable(),
  updatedAt: nonNegativeSafeInt,
})

/** Standard execution table declarations ready to spread into any `defineDomain({ tables: ... })` spec. */
export interface ExecutionDomainTables {
  readonly idempotency: DomainTableSpec<string, IdempotencyRecord>
  readonly outbox: DomainTableSpec<string, OutboxRecord>
  readonly outbox_acks: DomainTableSpec<string, OutboxAckRecord>
  readonly revocations: DomainTableSpec<string, RevocationRecord>
  readonly task_leases: DomainTableSpec<string, TaskLeaseRecord>
}

/**
 * Create the canonical execution table specs (`idempotency`, `outbox`, `outbox_acks`,
 * `revocations`, `task_leases`) for embedding inside an owning domain's `defineDomain` spec.
 * @returns table specifications keyed by their canonical table names.
 */
export function executionTables(): ExecutionDomainTables {
  return {
    idempotency: domainTable<string, IdempotencyRecord>(idempotencyRecordSchema),
    outbox: domainTable<string, OutboxRecord>(outboxRecordSchema),
    outbox_acks: domainTable<string, OutboxAckRecord>(outboxAckRecordSchema),
    revocations: domainTable<string, RevocationRecord>(revocationRecordSchema),
    task_leases: domainTable<string, TaskLeaseRecord>(taskLeaseRecordSchema),
  }
}

/** Domain spec guaranteed to carry the canonical K02 execution tables. */
export type ExecutionDomainSpec = DomainSpec & {
  readonly tables: ExecutionDomainTables
}

/** Narrow a generic execution-domain transaction table onto its canonical record type. */
function scopedExecTx<S extends ExecutionDomainSpec, K extends keyof ExecutionDomainTables>(
  tx: DomainTransaction<S>,
  name: K,
  spaceId: SpaceId,
): ScopedTransactionTable<string, TableValueOf<ExecutionDomainSpec, K>> {
  const table = tx.table(name) as DomainTransactionTable<string, TableValueOf<ExecutionDomainSpec, K>>
  return scopedTxTable(table, spaceId)
}

/** Narrow a generic execution-domain table handle onto its canonical record type. */
function scopedExecTable<S extends ExecutionDomainSpec, K extends keyof ExecutionDomainTables>(
  domain: Domain<S>,
  name: K,
  spaceId: SpaceId,
): ScopedTable<string, TableValueOf<ExecutionDomainSpec, K>> {
  const table = domain.table(name) as KvTable<string, TableValueOf<ExecutionDomainSpec, K>>
  return scopedTable(table, spaceId)
}

/**
 * Test whether one long-task state transition is permitted by the closed state machine.
 * Transitions out of `external_outcome_unknown` are only allowed via explicit reconciliation
 * (`reconcileUnknownCommand` or `reconcileTaskOutcome`); `terminal` accepts no transitions.
 * @param from - current durable task state.
 * @param to - candidate next task state.
 * @returns `true` when the edge is permitted.
 */
export function canTransitionTaskState(from: TaskState, to: TaskState): boolean {
  switch (from) {
    case 'queued':
      return to === 'running' || to === 'cancel_requested' || to === 'terminal'
    case 'running':
      return to === 'waiting_input_or_approval' || to === 'cancel_requested' || to === 'terminal' || to === 'external_outcome_unknown'
    case 'waiting_input_or_approval':
      return to === 'running' || to === 'cancel_requested' || to === 'terminal' || to === 'external_outcome_unknown'
    case 'cancel_requested':
      return to === 'terminal' || to === 'external_outcome_unknown'
    case 'external_outcome_unknown':
      return to === 'terminal'
    case 'terminal':
      return false
    default:
      return assertNever(from, 'canTransitionTaskState')
  }
}

/** Staged outbound event produced inside an atomic domain command transaction. */
export interface PendingOutboxEvent {
  readonly eventId: OutboxEventId
  readonly topic: string
  readonly payload: JsonValue
}

/** Parameters for {@link executeIdempotentCommand}. */
export interface ExecuteIdempotentCommandInput<S extends ExecutionDomainSpec> {
  readonly domain: Domain<S>
  readonly ctx: ExecutionContext
  readonly payload: JsonValue
  readonly expected: ExpectedExecutionGate
  readonly snapshot: Omit<PreExecuteSnapshot, 'revocations' | 'lease'> & {
    readonly extraRevocations?: readonly RevocationRecord[] | undefined
  }
  readonly taskId?: TaskId | undefined
  readonly mutate: (tx: DomainTransaction<S>, ctx: ExecutionContext) => {
    readonly result: JsonValue
    readonly nextResourceVersion: ExecutionContext['resourceVersion']
    readonly outboxEvents: readonly PendingOutboxEvent[]
  }
}

/**
 * Execute one authoritative domain command in a single atomic transaction:
 * check space-scoped idempotency, validate source trust/deadline, run the
 * pre-execute gate against live space-scoped revocations and optional task
 * lease, apply the caller's synchronous domain mutation, stage outbox events,
 * and persist the applied receipt.
 *
 * Replaying the same `(spaceId, idempotencyKey)` with the same canonical
 * request digest returns the stored receipt with `replayed: true` without
 * re-running `mutate`. Mismatched digests fail with `'idempotency-conflict'`.
 * Commands previously marked `'external_outcome_unknown'` fail with
 * `'reconciliation-required'` until explicitly reconciled.
 * @param input - domain handle, execution context, payload, gate pins, and synchronous mutation callback.
 * @returns applied (or replayed) {@link CommandReceipt}.
 */
export async function executeIdempotentCommand<S extends ExecutionDomainSpec>(
  input: ExecuteIdempotentCommandInput<S>,
): Promise<CommandReceipt> {
  const { domain, ctx, payload, expected, snapshot, taskId, mutate } = input
  const requestDigest = computeRequestDigest(ctx.action, payload)
  return domain.transaction((tx) => {
    const idempotencyTable = scopedExecTx(tx, 'idempotency', ctx.spaceId)
    const existing = idempotencyTable.get(ctx.idempotencyKey)
    if (existing !== undefined) {
      if (existing.orgId !== ctx.orgId) {
        throw new AuthorityError(
          'scope-mismatch',
          `idempotencyKey '${ctx.idempotencyKey}' belongs to org '${existing.orgId}', not '${ctx.orgId}'`,
        )
      }
      if (existing.requestDigest !== requestDigest) {
        throw new ExecutionError(
          'idempotency-conflict',
          `idempotencyKey '${ctx.idempotencyKey}' already committed with a different request digest`,
          { receipt: existing.receipt },
        )
      }
      if (existing.status === 'external_outcome_unknown') {
        throw new ExecutionError(
          'reconciliation-required',
          `command '${ctx.idempotencyKey}' has external_outcome_unknown and cannot be replayed until reconciled`,
          { receipt: existing.receipt },
        )
      }
      return { ...existing.receipt, replayed: true }
    }

    assertAuthoritativeContext(ctx, snapshot.nowMs)

    const revocationsTable = scopedExecTx(tx, 'revocations', ctx.spaceId)
    const liveRevocations = [...revocationsTable.values(), ...(snapshot.extraRevocations ?? [])]
    const leaseTable = scopedExecTx(tx, 'task_leases', ctx.spaceId)
    const activeTask = taskId === undefined ? undefined : leaseTable.get(taskId)
    if (activeTask !== undefined) {
      if (activeTask.orgId !== ctx.orgId) {
        throw new AuthorityError(
          'scope-mismatch',
          `task '${activeTask.taskId}' belongs to org '${activeTask.orgId}', not '${ctx.orgId}'`,
        )
      }
      if (activeTask.state === 'external_outcome_unknown') {
        throw new ExecutionError(
          'reconciliation-required',
          `task '${activeTask.taskId}' has external_outcome_unknown and cannot execute commands until reconciled`,
        )
      }
      if (activeTask.state === 'cancel_requested' || activeTask.state === 'terminal') {
        throw new ExecutionError(
          activeTask.state === 'terminal' ? 'task-terminal' : 'invalid-transition',
          `task '${activeTask.taskId}' is '${activeTask.state}' and cannot execute commands`,
        )
      }
    }
    const liveLease = activeTask !== undefined && activeTask.leaseId !== null && activeTask.leaseExpiresAt !== null
      ? { leaseId: activeTask.leaseId, fencingToken: activeTask.fencingToken, expiresAt: activeTask.leaseExpiresAt }
      : undefined

    const gate = verifyPreExecute(ctx, expected, {
      targetDigest: snapshot.targetDigest,
      policyRevision: snapshot.policyRevision,
      resourceVersion: snapshot.resourceVersion,
      revocations: liveRevocations,
      lease: liveLease,
      nowMs: snapshot.nowMs,
    })
    if (!gate.ok) {
      throw new AuthorityError(gate.code, gate.message)
    }

    const outcome = mutate(tx, ctx)
    const outboxTable = scopedExecTx(tx, 'outbox', ctx.spaceId)
    const outboxEventIds: OutboxEventId[] = []
    for (const event of outcome.outboxEvents) {
      outboxEventIds.push(event.eventId)
      outboxTable.put(event.eventId, {
        eventId: event.eventId,
        orgId: ctx.orgId,
        spaceId: ctx.spaceId,
        causationId: ctx.causationId,
        idempotencyKey: ctx.idempotencyKey,
        topic: event.topic,
        payload: event.payload,
        status: 'pending',
        attempts: 0,
        lastError: null,
        createdAt: snapshot.nowMs,
        deliveredAt: null,
        deliveredBy: null,
      })
    }

    const receipt: AppliedCommandReceipt = {
      status: 'applied',
      applied: true,
      idempotencyKey: ctx.idempotencyKey,
      requestDigest,
      resourceVersion: outcome.nextResourceVersion,
      outboxEventIds,
      result: outcome.result,
      replayed: false,
      completedAt: snapshot.nowMs,
    }
    idempotencyTable.put(ctx.idempotencyKey, {
      idempotencyKey: ctx.idempotencyKey,
      orgId: ctx.orgId,
      spaceId: ctx.spaceId,
      action: ctx.action,
      requestDigest,
      resourceVersion: outcome.nextResourceVersion,
      status: 'applied',
      receipt,
      createdAt: snapshot.nowMs,
      updatedAt: snapshot.nowMs,
      reconciledBy: null,
      reconciliationNote: null,
    })
    return receipt
  })
}

/**
 * Record an immediate authority revocation scoped to `record.spaceId`.
 * Subsequent `executeIdempotentCommand` calls observe the revocation inside the
 * same transaction before mutating domain state.
 * @param domain - open execution domain.
 * @param record - revocation entry targeting a principal, session, lease, or scope.
 * @returns resolution after durability.
 */
export async function recordRevocation<S extends ExecutionDomainSpec>(
  domain: Domain<S>,
  record: RevocationRecord,
): Promise<void> {
  const table = scopedExecTable(domain, 'revocations', record.spaceId)
  await table.put(record.revocationId, record)
}

/**
 * Mark an applied command's external effect (and optionally its outbox events and task lease)
 * as `external_outcome_unknown`, preventing blind replay until explicitly reconciled.
 * @param domain - open execution domain.
 * @param input - space/idempotency coordinates, reason, timestamp, and optional task lease id.
 * @returns the durable unknown-outcome receipt.
 */
export async function markExternalOutcomeUnknown<S extends ExecutionDomainSpec>(
  domain: Domain<S>,
  input: {
    readonly spaceId: SpaceId
    readonly idempotencyKey: IdempotencyKey
    readonly reason: string
    readonly nowMs: number
    readonly outboxEventIds?: readonly OutboxEventId[] | undefined
    readonly taskId?: TaskId | undefined
    readonly expectedFencingToken?: FencingToken | undefined
  },
): Promise<UnknownOutcomeCommandReceipt> {
  return domain.transaction((tx) => {
    const idempotencyTable = scopedExecTx(tx, 'idempotency', input.spaceId)
    const existing = idempotencyTable.get(input.idempotencyKey)
    if (existing === undefined) {
      throw new ExecutionError('record-not-found', `idempotency record '${input.idempotencyKey}' not found in space '${input.spaceId}'`)
    }
    const priorEventIds = existing.receipt.status === 'rejected' ? [] : existing.receipt.outboxEventIds
    const outboxEventIds = input.outboxEventIds ?? priorEventIds

    const outboxTable = scopedExecTx(tx, 'outbox', input.spaceId)
    for (const eventId of outboxEventIds) {
      const event = outboxTable.get(eventId)
      if (event !== undefined) {
        outboxTable.put(eventId, {
          ...event,
          status: 'external_outcome_unknown',
          attempts: event.attempts + 1,
          lastError: input.reason,
        })
      }
    }

    if (input.taskId !== undefined) {
      const leaseTable = scopedExecTx(tx, 'task_leases', input.spaceId)
      const task = leaseTable.get(input.taskId)
      if (task === undefined) {
        throw new ExecutionError('record-not-found', `task lease '${input.taskId}' not found in space '${input.spaceId}'`)
      }
      if (input.expectedFencingToken !== undefined && task.fencingToken !== input.expectedFencingToken) {
        throw new ExecutionError(
          'stale-fencing-token',
          `stale fencingToken ${input.expectedFencingToken} (current=${task.fencingToken}) for task '${input.taskId}'`,
        )
      }
      if (!canTransitionTaskState(task.state, 'external_outcome_unknown')) {
        throw new ExecutionError(
          'invalid-transition',
          `cannot transition task '${input.taskId}' from '${task.state}' to 'external_outcome_unknown'`,
        )
      }
      leaseTable.put(input.taskId, {
        ...task,
        state: 'external_outcome_unknown',
        seq: TaskSeq(task.seq + 1),
        updatedAt: input.nowMs,
      })
    }

    const receipt: UnknownOutcomeCommandReceipt = {
      status: 'external_outcome_unknown',
      applied: 'unknown',
      idempotencyKey: existing.idempotencyKey,
      requestDigest: existing.requestDigest,
      outboxEventIds,
      reason: input.reason,
      reconciliationRequired: true,
      replayed: false,
      completedAt: input.nowMs,
    }
    idempotencyTable.put(input.idempotencyKey, {
      ...existing,
      status: 'external_outcome_unknown',
      receipt,
      updatedAt: input.nowMs,
    })
    return receipt
  })
}

/**
 * Explicitly reconcile an `external_outcome_unknown` command after verifying external state.
 * Only `'verified'` or `'internal'` sources may reconcile.
 * @param domain - open execution domain.
 * @param input - reconciliation authority, resolution, note, and optional task id.
 * @returns reconciled {@link CommandReceipt}.
 */
export async function reconcileUnknownCommand<S extends ExecutionDomainSpec>(
  domain: Domain<S>,
  input: {
    readonly spaceId: SpaceId
    readonly idempotencyKey: IdempotencyKey
    readonly resolution: 'confirmed-applied' | 'confirmed-not-applied'
    readonly reconciledBy: PrincipalId
    readonly sourceTrust: SourceTrust
    readonly note: string
    readonly nowMs: number
    readonly taskId?: TaskId | undefined
  },
): Promise<CommandReceipt> {
  if (!isAuthorizedSourceTrust(input.sourceTrust)) {
    throw new AuthorityError('untrusted-source', `sourceTrust '${input.sourceTrust}' cannot reconcile unknown outcomes`)
  }
  if (input.note.trim() === '') {
    throw new ExecutionError('invalid-reconciliation', 'reconciliation note must be non-empty')
  }
  return domain.transaction((tx) => {
    const idempotencyTable = scopedExecTx(tx, 'idempotency', input.spaceId)
    const existing = idempotencyTable.get(input.idempotencyKey)
    if (existing === undefined) {
      throw new ExecutionError('record-not-found', `idempotency record '${input.idempotencyKey}' not found`)
    }
    if (existing.status !== 'external_outcome_unknown') {
      throw new ExecutionError('invalid-reconciliation', `command '${input.idempotencyKey}' is '${existing.status}', not external_outcome_unknown`)
    }
    const outboxEventIds = existing.receipt.status === 'rejected' ? [] : existing.receipt.outboxEventIds
    const outboxTable = scopedExecTx(tx, 'outbox', input.spaceId)
    const acksTable = scopedExecTx(tx, 'outbox_acks', input.spaceId)
    for (const eventId of outboxEventIds) {
      const event = outboxTable.get(eventId)
      if (event === undefined) continue
      if (input.resolution === 'confirmed-applied') {
        outboxTable.put(eventId, {
          ...event,
          status: 'delivered',
          lastError: null,
          deliveredAt: input.nowMs,
          deliveredBy: input.reconciledBy,
        })
      } else {
        // Supersede the unapplied outbox record alongside deleting the idempotency entry so an
        // explicit retry emits a single clean event without firing the stale pre-reconciliation row.
        outboxTable.delete(eventId)
        for (const [ackKey, ack] of [...acksTable.entries()]) {
          if (ack.eventId === eventId) acksTable.delete(ackKey)
        }
      }
    }

    if (input.taskId !== undefined) {
      const leaseTable = scopedExecTx(tx, 'task_leases', input.spaceId)
      const task = leaseTable.get(input.taskId)
      if (task !== undefined && task.state === 'external_outcome_unknown') {
        leaseTable.put(input.taskId, {
          ...task,
          state: 'terminal',
          seq: TaskSeq(task.seq + 1),
          leaseId: null,
          holderId: null,
          leaseExpiresAt: null,
          terminalReason: `reconciled:${input.resolution}:${input.note}`,
          updatedAt: input.nowMs,
        })
      }
    }

    const nextReceipt: CommandReceipt = input.resolution === 'confirmed-applied'
      ? {
        status: 'applied',
        applied: true,
        idempotencyKey: existing.idempotencyKey,
        requestDigest: existing.requestDigest,
        resourceVersion: existing.resourceVersion,
        outboxEventIds,
        result: { reconciled: input.resolution, note: input.note },
        replayed: false,
        completedAt: input.nowMs,
      }
      : {
        status: 'rejected',
        applied: false,
        idempotencyKey: existing.idempotencyKey,
        code: 'reconciled-not-applied',
        message: input.note,
        replayed: false,
        completedAt: input.nowMs,
      }
    if (input.resolution === 'confirmed-not-applied') {
      // Remove the blocked idempotency entry so an explicit retry may run safely after confirmation.
      idempotencyTable.delete(input.idempotencyKey)
    } else {
      idempotencyTable.put(input.idempotencyKey, {
        ...existing,
        status: 'applied',
        receipt: nextReceipt,
        updatedAt: input.nowMs,
        reconciledBy: input.reconciledBy,
        reconciliationNote: input.note,
      })
    }
    return nextReceipt
  })
}

/** Result summary returned by {@link deliverPendingOutbox}. */
export interface OutboxDeliverySummary {
  readonly delivered: readonly OutboxEventId[]
  readonly skippedAcked: readonly OutboxEventId[]
  readonly unknownOutcome: readonly OutboxEventId[]
  readonly failed: readonly { readonly eventId: OutboxEventId; readonly error: string }[]
}

/**
 * Deliver pending space-scoped outbox events once and persist consumer acknowledgments.
 * Skips events already marked `'delivered'` (including those resolved via
 * `'confirmed-applied'` reconciliation) or `'external_outcome_unknown'`, plus events
 * already acknowledged by `consumerId`. Acknowledgments commit only after `handler`
 * succeeds, so crashes replay safely without duplicating delivered events. Throwing
 * {@link ExternalOutcomeUnknownError} marks the event (and its idempotency entry)
 * `external_outcome_unknown` and stops automatic replay until reconciled.
 * @param domain - open execution domain.
 * @param input - space scope, stable consumer id, clock, and idempotent delivery handler.
 * @returns summary of delivered, skipped, unknown-outcome, and failed events.
 */
export async function deliverPendingOutbox<S extends ExecutionDomainSpec>(
  domain: Domain<S>,
  input: {
    readonly spaceId: SpaceId
    readonly consumerId: string
    readonly deliveredBy: PrincipalId
    readonly nowMs: number
    readonly handler: (event: OutboxRecord) => Promise<void>
  },
): Promise<OutboxDeliverySummary> {
  const outbox = scopedExecTable(domain, 'outbox', input.spaceId)
  const acks = scopedExecTable(domain, 'outbox_acks', input.spaceId)
  const pending = [...outbox.values()]
    .sort((left, right) => (left.createdAt - right.createdAt) || left.eventId.localeCompare(right.eventId))

  const delivered: OutboxEventId[] = []
  const skippedAcked: OutboxEventId[] = []
  const unknownOutcome: OutboxEventId[] = []
  const failed: { readonly eventId: OutboxEventId; readonly error: string }[] = []

  for (const event of pending) {
    if (event.status === 'external_outcome_unknown') continue
    if (event.status === 'delivered') {
      skippedAcked.push(event.eventId)
      continue
    }
    const ackKey = scopedKey(input.consumerId, event.eventId)
    if (acks.get(ackKey) !== undefined) {
      skippedAcked.push(event.eventId)
      continue
    }
    try {
      await input.handler(event)
      await domain.transaction((tx) => {
        const txAcks = scopedExecTx(tx, 'outbox_acks', input.spaceId)
        const txOutbox = scopedExecTx(tx, 'outbox', input.spaceId)
        txAcks.put(ackKey, {
          consumerId: input.consumerId,
          eventId: event.eventId,
          spaceId: input.spaceId,
          acknowledgedAt: input.nowMs,
        })
        const current = txOutbox.get(event.eventId)
        if (current !== undefined) {
          txOutbox.put(event.eventId, {
            ...current,
            status: 'delivered',
            attempts: current.attempts + 1,
            lastError: null,
            deliveredAt: input.nowMs,
            deliveredBy: input.deliveredBy,
          })
        }
      })
      delivered.push(event.eventId)
    } catch (error) {
      if (error instanceof ExternalOutcomeUnknownError) {
        await markExternalOutcomeUnknown(domain, {
          spaceId: input.spaceId,
          idempotencyKey: event.idempotencyKey,
          reason: error.reason,
          nowMs: input.nowMs,
          outboxEventIds: [event.eventId],
        })
        unknownOutcome.push(event.eventId)
      } else {
        const message = error instanceof Error ? error.message : String(error)
        await domain.transaction((tx) => {
          const txOutbox = scopedExecTx(tx, 'outbox', input.spaceId)
          const current = txOutbox.get(event.eventId)
          if (current !== undefined) {
            txOutbox.put(event.eventId, {
              ...current,
              attempts: current.attempts + 1,
              lastError: message,
            })
          }
        })
        failed.push({ eventId: event.eventId, error: message })
      }
    }
  }
  return { delivered, skippedAcked, unknownOutcome, failed }
}

/**
 * Acquire a new generational task lease, take over an expired lease (incrementing
 * `fencingToken`), or renew an active lease owned by the same holder and token.
 * @param domain - open execution domain.
 * @param input - space/org/task coordinates, holder, leaseId, ttl, and timestamp.
 * @returns persisted {@link TaskLeaseRecord}.
 */
export async function acquireOrRenewLease<S extends ExecutionDomainSpec>(
  domain: Domain<S>,
  input: {
    readonly orgId: OrgId
    readonly spaceId: SpaceId
    readonly taskId: TaskId
    readonly holderId: PrincipalId
    readonly leaseId: LeaseId
    readonly ttlMs: number
    readonly nowMs: number
    readonly renewFencingToken?: FencingToken | undefined
  },
): Promise<TaskLeaseRecord> {
  if (!Number.isSafeInteger(input.ttlMs) || input.ttlMs <= 0) {
    throw new ExecutionError('lease-mismatch', `ttlMs must be a positive safe integer, got ${input.ttlMs}`)
  }
  return domain.transaction((tx) => {
    const leases = scopedExecTx(tx, 'task_leases', input.spaceId)
    const existing = leases.get(input.taskId)
    const leaseExpiresAt = input.nowMs + input.ttlMs

    if (existing === undefined) {
      const created: TaskLeaseRecord = {
        taskId: input.taskId,
        orgId: input.orgId,
        spaceId: input.spaceId,
        state: 'queued',
        seq: TaskSeq(1),
        leaseId: input.leaseId,
        holderId: input.holderId,
        fencingToken: FencingToken(1),
        leaseExpiresAt,
        cancelRequestedAt: null,
        terminalReason: null,
        updatedAt: input.nowMs,
      }
      leases.put(input.taskId, created)
      return created
    }

    if (existing.orgId !== input.orgId) {
      throw new AuthorityError(
        'scope-mismatch',
        `task '${input.taskId}' belongs to org '${existing.orgId}', not '${input.orgId}'`,
      )
    }

    if (existing.state === 'terminal') {
      throw new ExecutionError('task-terminal', `task '${input.taskId}' is already terminal`)
    }

    if (existing.state === 'external_outcome_unknown') {
      throw new ExecutionError(
        'reconciliation-required',
        `task '${input.taskId}' has external_outcome_unknown and cannot be leased until reconciled`,
      )
    }

    const active = existing.leaseExpiresAt !== null && existing.leaseExpiresAt > input.nowMs
    const isSameOwnerRenewal = existing.holderId === input.holderId
      && existing.leaseId === input.leaseId
      && input.renewFencingToken !== undefined
      && existing.fencingToken === input.renewFencingToken

    if (isSameOwnerRenewal && active) {
      const renewed: TaskLeaseRecord = {
        ...existing,
        seq: TaskSeq(existing.seq + 1),
        leaseExpiresAt,
        updatedAt: input.nowMs,
      }
      leases.put(input.taskId, renewed)
      return renewed
    }

    if (active) {
      throw new ExecutionError(
        'lease-held',
        `task '${input.taskId}' lease is held by '${existing.holderId ?? 'unknown'}' until ${existing.leaseExpiresAt}`,
      )
    }

    if (input.renewFencingToken !== undefined && input.renewFencingToken < existing.fencingToken) {
      throw new ExecutionError(
        'stale-fencing-token',
        `stale fencingToken ${input.renewFencingToken} (current=${existing.fencingToken}) for task '${input.taskId}'`,
      )
    }

    const takenOver: TaskLeaseRecord = {
      ...existing,
      seq: TaskSeq(existing.seq + 1),
      leaseId: input.leaseId,
      holderId: input.holderId,
      fencingToken: FencingToken(existing.fencingToken + 1),
      leaseExpiresAt,
      updatedAt: input.nowMs,
    }
    leases.put(input.taskId, takenOver)
    return takenOver
  })
}

/**
 * Advance a long-running task's state under its active lease, enforcing monotonic
 * `seq`, matching `leaseId`/`fencingToken`, non-expired lease, and the closed
 * transition matrix. Direct exits from `external_outcome_unknown` are blocked;
 * use {@link reconcileUnknownCommand} or {@link reconcileTaskOutcome}.
 * @param domain - open execution domain.
 * @param input - lease credentials, expected sequence, target state, timestamp, and optional terminal reason.
 * @returns updated {@link TaskLeaseRecord}.
 */
export async function transitionTask<S extends ExecutionDomainSpec>(
  domain: Domain<S>,
  input: {
    readonly spaceId: SpaceId
    readonly taskId: TaskId
    readonly leaseId: LeaseId
    readonly fencingToken: FencingToken
    readonly expectedSeq: TaskSeq
    readonly to: TaskState
    readonly nowMs: number
    readonly terminalReason?: string | undefined
  },
): Promise<TaskLeaseRecord> {
  return domain.transaction((tx) => {
    const leases = scopedExecTx(tx, 'task_leases', input.spaceId)
    const existing = leases.get(input.taskId)
    if (existing === undefined) {
      throw new ExecutionError('record-not-found', `task '${input.taskId}' not found in space '${input.spaceId}'`)
    }
    if (existing.state === 'terminal') {
      throw new ExecutionError('task-terminal', `task '${input.taskId}' is already terminal`)
    }
    if (existing.state === 'external_outcome_unknown') {
      throw new ExecutionError('reconciliation-required', `task '${input.taskId}' requires explicit reconciliation before transitioning`)
    }
    if (existing.fencingToken !== input.fencingToken) {
      throw new ExecutionError(
        'stale-fencing-token',
        `stale fencingToken ${input.fencingToken} (current=${existing.fencingToken}) for task '${input.taskId}'`,
      )
    }
    if (existing.leaseId !== input.leaseId) {
      throw new ExecutionError('lease-mismatch', `leaseId mismatch for task '${input.taskId}'`)
    }
    if (existing.leaseExpiresAt === null || existing.leaseExpiresAt <= input.nowMs) {
      throw new ExecutionError('lease-expired', `lease '${input.leaseId}' expired at ${existing.leaseExpiresAt}`)
    }
    if (existing.seq !== input.expectedSeq) {
      throw new ExecutionError('seq-conflict', `expected task seq ${input.expectedSeq}, found ${existing.seq}`)
    }
    if (!canTransitionTaskState(existing.state, input.to)) {
      throw new ExecutionError('invalid-transition', `cannot transition task '${input.taskId}' from '${existing.state}' to '${input.to}'`)
    }

    const releaseLease = input.to === 'terminal'
    const next: TaskLeaseRecord = {
      ...existing,
      state: input.to,
      seq: TaskSeq(existing.seq + 1),
      leaseId: releaseLease ? null : existing.leaseId,
      holderId: releaseLease ? null : existing.holderId,
      leaseExpiresAt: releaseLease ? null : existing.leaseExpiresAt,
      cancelRequestedAt: input.to === 'cancel_requested' ? input.nowMs : existing.cancelRequestedAt,
      terminalReason: input.to === 'terminal' ? (input.terminalReason ?? 'completed') : existing.terminalReason,
      updatedAt: input.nowMs,
    }
    leases.put(input.taskId, next)
    return next
  })
}

/**
 * Request cancellation of a queued, running, or waiting task without requiring
 * ownership of the worker's lease. Increments `seq` so workers observing the
 * domain propagate abort to child tasks and native subprocesses.
 * @param domain - open execution domain.
 * @param input - space/task identifiers and timestamp.
 * @returns updated {@link TaskLeaseRecord} in `'cancel_requested'` state.
 */
export async function requestTaskCancel<S extends ExecutionDomainSpec>(
  domain: Domain<S>,
  input: {
    readonly spaceId: SpaceId
    readonly taskId: TaskId
    readonly nowMs: number
  },
): Promise<TaskLeaseRecord> {
  return domain.transaction((tx) => {
    const leases = scopedExecTx(tx, 'task_leases', input.spaceId)
    const existing = leases.get(input.taskId)
    if (existing === undefined) {
      throw new ExecutionError('record-not-found', `task '${input.taskId}' not found in space '${input.spaceId}'`)
    }
    if (existing.state === 'cancel_requested') return existing
    if (!canTransitionTaskState(existing.state, 'cancel_requested')) {
      throw new ExecutionError(
        'invalid-transition',
        `cannot request cancel for task '${input.taskId}' in state '${existing.state}'`,
      )
    }
    const next: TaskLeaseRecord = {
      ...existing,
      state: 'cancel_requested',
      seq: TaskSeq(existing.seq + 1),
      cancelRequestedAt: input.nowMs,
      updatedAt: input.nowMs,
    }
    leases.put(input.taskId, next)
    return next
  })
}

/**
 * Explicitly reconcile a task lease stuck in `external_outcome_unknown` into `terminal`.
 * Only `'verified'` or `'internal'` sources may reconcile.
 * @param domain - open execution domain.
 * @param input - space/task identifiers, reconciliation authority, note, and timestamp.
 * @returns terminal {@link TaskLeaseRecord}.
 */
export async function reconcileTaskOutcome<S extends ExecutionDomainSpec>(
  domain: Domain<S>,
  input: {
    readonly spaceId: SpaceId
    readonly taskId: TaskId
    readonly reconciledBy: PrincipalId
    readonly sourceTrust: SourceTrust
    readonly note: string
    readonly nowMs: number
  },
): Promise<TaskLeaseRecord> {
  if (!isAuthorizedSourceTrust(input.sourceTrust)) {
    throw new AuthorityError('untrusted-source', `sourceTrust '${input.sourceTrust}' cannot reconcile task outcomes`)
  }
  if (input.note.trim() === '') {
    throw new ExecutionError('invalid-reconciliation', 'reconciliation note must be non-empty')
  }
  return domain.transaction((tx) => {
    const leases = scopedExecTx(tx, 'task_leases', input.spaceId)
    const existing = leases.get(input.taskId)
    if (existing === undefined) {
      throw new ExecutionError('record-not-found', `task '${input.taskId}' not found in space '${input.spaceId}'`)
    }
    if (existing.state !== 'external_outcome_unknown') {
      throw new ExecutionError('invalid-reconciliation', `task '${input.taskId}' is '${existing.state}', not external_outcome_unknown`)
    }
    const next: TaskLeaseRecord = {
      ...existing,
      state: 'terminal',
      seq: TaskSeq(existing.seq + 1),
      leaseId: null,
      holderId: null,
      leaseExpiresAt: null,
      terminalReason: `reconciled:${input.reconciledBy}:${input.note}`,
      updatedAt: input.nowMs,
    }
    leases.put(input.taskId, next)
    return next
  })
}

/**
 * Propagate durable task cancellation (`cancel_requested` / `terminal`) into an
 * `AbortController` so active handlers and child subprocesses terminate cleanly.
 * @param task - latest observed task lease record.
 * @param controller - abort controller owned by the executing task or child process.
 * @returns `true` if cancellation was triggered on this call or already aborted.
 */
export function propagateTaskCancellation(task: TaskLeaseRecord, controller: AbortController): boolean {
  if (task.state === 'cancel_requested' || task.state === 'terminal') {
    if (!controller.signal.aborted) {
      controller.abort(new Error(`task '${task.taskId}' transitioned to '${task.state}'`))
    }
    return true
  }
  return controller.signal.aborted
}
