/** Host-wide durable reminders and shared human/model management. */
import { isDeepStrictEqual } from 'node:util'
import { randomUUID } from 'node:crypto'
import z from '@moonweaveai/schemastery'
import { Context, Service } from '@moonweaveai/cordis'
import { TypertRemoteService, Remote, RemoteError, principalOf, type RemoteInvocation } from '@moonweaveai/cantilune-typert-protocol'
import type { Domain } from '@moonweaveai/cantilune-storage-domain'
import { delegationDepthOf } from '@moonweaveai/cantilune-subagent'
import type { SessionId } from '@moonweaveai/cantilune-session'
import type { SessionActivity } from '@moonweaveai/cantilune-workspace'
import { ScheduleRuntime } from './runtime.ts'
import { scheduleDomain, type ScheduleTask } from './storage.ts'
import { deliveryHistoryPage } from './delivery-history.ts'
import { resolveScheduleUpdate } from './update.ts'
import {
  foldScheduleEvents, ScheduleInputError, ScheduleLogError, ScheduleId, createAfterScheduleRecord, createAtScheduleRecord,
  createEveryScheduleRecord, createDailyScheduleRecord, createWeeklyScheduleRecord, createCronScheduleRecord,
  isRecurringScheduleRecord, resolveRecurringOccurrence, scheduleTitle,
} from './domain.ts'
import type {
  DeliveryRetentionBounds, ScheduleCatalogEntry, ScheduleCreateRequest, ScheduleDeleteRequest, ScheduleDeleteResult,
  ScheduleDeliveryHistoryRequest, ScheduleDeliveryHistoryResult, ScheduleFormCreateRequest, ScheduleListRequest, SchedulePauseRequest,
  SchedulePauseResult, ScheduleRecord, ScheduleReminderPolicy, ScheduleReminderTargets, ScheduleRunNowRequest, ScheduleRunNowResult,
  ScheduleTrashRequest,
  ScheduleUpdateRequest, ScheduleUpdateResult, SubagentSessionError,
} from './types.ts'

export type * from './types.ts'
export { scheduleDomain } from './storage.ts'
export type { ScheduleTask } from './storage.ts'
export type { RecurringOccurrence } from './domain.ts'
export { ScheduleDispatchService, ScheduleDispatchOwnerId } from './dispatch.ts'
export type {
  RecurringDispatchOccurrence, RecurringDispatchRegistration, RecurringDispatchRule, RecurringDispatchSource,
  ScheduleDispatchOccurrenceId,
} from './dispatch.ts'
export {
  SCHEDULE_CHANGE_VERSION,
  MIN_EVERY_INTERVAL_SECONDS,
  MAX_TITLE_LENGTH,
  REQUIRED_TITLE_MESSAGE,
  ScheduleId,
  ScheduleInputError,
  ScheduleLogError,
  canonicalizeCronExpression,
  createAfterScheduleRecord,
  createAtScheduleRecord,
  createEveryScheduleRecord,
  createDailyScheduleRecord,
  createWeeklyScheduleRecord,
  createCronScheduleRecord,
  decodeScheduleChange,
  decodeScheduleRecord,
  foldScheduleEvents,
  isRecurringScheduleRecord,
  normalizeWeekdays,
  parseCronInput,
  parseWeeklyInput,
  renderReminderFraming,
  renderRecurringReminderBatchFraming,
  resolveEveryOccurrence,
  resolveDailyOccurrence,
  resolveWeeklyOccurrence,
  resolveCronOccurrence,
  resolveRecurringOccurrence,
  scheduleTitle,
  scheduleView,
  weeklyTime,
} from './domain.ts'


declare module '@moonweaveai/cordis' {
  interface Context {
    /** Durable Host-wide reminder management. */
    schedule: ScheduleService
  }
}

/** Configuration for the Host Schedule domain. */
export interface Config {
  /**
   * Delivery-history window retained per task, in days; omission defaults to 30.
   * Pruning happens when an acknowledgment is appended, and `lastDelivery` is always retained.
   */
  deliveryHistoryDays?: number
  /**
   * Retained delivery records per task; omission defaults to 200. The older of this
   * cap and the window wins, and the newest records survive.
   */
  deliveryHistoryRecords?: number
}

/** Retained delivery-history window applied when the deployment states none. */
const DEFAULT_DELIVERY_HISTORY_DAYS = 30

/** Retained delivery-history record cap applied when the deployment states none. */
const DEFAULT_DELIVERY_HISTORY_RECORDS = 200

/**
 * Shared management service; reads, deletion, and timing edits never activate a Session.
 *
 * `sessionPersistence` is a load-order requirement rather than a directly called
 * service: a delivery commits only when `ctx.sessions.flush()` reports that a
 * `session/flush` listener participated, and the persistence backend providing this
 * service is the plugin that registers that listener.
 */
export class ScheduleService extends TypertRemoteService {
  static inject = ['agents', 'sessions', 'storageDomain', 'sessionController', 'sessionPersistence']

  static Config: z<Config> = z.object({
    deliveryHistoryDays: z.number().step(1).min(1).max(3650).default(DEFAULT_DELIVERY_HISTORY_DAYS),
    deliveryHistoryRecords: z.number().step(1).min(1).max(10_000).default(DEFAULT_DELIVERY_HISTORY_RECORDS),
  })

  /** Resolved retention bounds shared with the runtime that appends acknowledgments. */
  private readonly retention: DeliveryRetentionBounds
  private readonly reminderPolicies = new Set<ScheduleReminderPolicy>()
  private readonly ready: Promise<Domain<typeof scheduleDomain>>
  private readonly initialized: PromiseLike<unknown>
  private chain: Promise<unknown> = Promise.resolve()
  private runtime: ScheduleRuntime | undefined
  private stopping = false

  /**
   * @param ctx - Host services owning storage, dispatch, and Session restoration.
   * @param config - Validated retention configuration for delivery history.
   */
  constructor(ctx: Context, config: Config) {
    super(ctx, 'schedule')
    this.retention = {
      days: config.deliveryHistoryDays ?? DEFAULT_DELIVERY_HISTORY_DAYS,
      records: config.deliveryHistoryRecords ?? DEFAULT_DELIVERY_HISTORY_RECORDS,
    }
    this.ready = ctx.storageDomain.open(scheduleDomain).then(async (domain) => {
      for (const [key, task] of domain.table('tasks').entries()) {
        if (key !== task.record.id) {
          // The mismatch is the actionable failure; a rejecting close must not replace it.
          try {
            await domain.close()
          } catch (error: unknown) {
            ctx.logger.warn(`schedule: closing the domain after a key mismatch failed: ${String(error)}`)
          }
          throw new Error(`schedule: stored task key "${key}" differs from record id "${task.record.id}"`)
        }
      }
      return domain
    })
    this.initialized = ctx.effect(async () => {
      const domain = await this.ready
      let cleanup: () => Promise<void>
      try {
        cleanup = ctx.effect(() => async () => {
          this.stopping = true
          await this.runtime?.dispose()
          await this.chain // The chain contains failures after returning them to their callers.
          await domain.close()
        })
      } catch (error) {
        this.stopping = true
        await domain.close()
        throw error
      }
      const tasks = domain.table('tasks')
      this.runtime = new ScheduleRuntime(ctx,
        () => [...tasks.entries()].map(([, task]) => task),
        work => this.serialize(work),
        async (task) => {
          await tasks.put(task.record.id, task)
          this.emitChanged()
        },
        this.retention)
      this.runtime.requestDrive()
      return cleanup
    })
    ctx.on('session/created', (session) => {
      // Historical Schedule events remain readable but do not populate Host tasks.
      // A throwing `session/created` listener rolls the attach back, so an unreadable
      // legacy stream must warn here instead of blocking Session creation.
      let activeLegacy = 0
      try {
        // oxlint-disable-next-line typescript/no-deprecated -- Explicit warning for legacy Schedule history.
        activeLegacy = foldScheduleEvents(session.ownEvents()).active.length
      } catch (error: unknown) {
        /* v8 ignore next -- foldScheduleEvents normalizes every rejected stream to ScheduleLogError. */
        if (!(error instanceof ScheduleLogError)) throw error
        ctx.logger.warn(`schedule: Session "${session.id}" historical events could not be read (${error.message}); the legacy reminder is ignored.`)
        return
      }
      if (activeLegacy > 0) {
        ctx.logger.warn(`schedule: Session "${session.id}" contains legacy reminders; recreate active reminders with schedule_create.`)
      }
    }, { global: true })
    // Host tasks outlive their Session's Agent, so archive admission reads the
    // stored rows rather than a live runtime: an idle Session whose reminders
    // are still armed refuses the archive, and an archiving stop deletes those
    // rows instead of letting them deliver into a closed Session.
    ctx.effect(() => {
      const activity = ctx.on('workspace/session-activity', async ({ sessionId }, next) => {
        const active = await this.list({ sessionId })
        const rest = await next()
        if (active.length === 0) return rest
        const own: SessionActivity = {
          kind: 'schedule',
          items: active.map(record => ({ id: record.id, label: record.title })),
        }
        return [own, ...rest]
      })
      const stop = ctx.on('workspace/session-stop', async ({ sessionId }) => {
        await this.stopSessionTasks(sessionId)
      })
      return () => {
        stop()
        activity()
      }
    }, 'schedule.archiveAdmission()')
  }

  async [Service.init](): Promise<void> {
    await this.initialized
  }

  /**
   * Create a reminder bound to the caller-selected Session without activating it.
   *
   * The request must supply a title; a missing, blank-after-trim, or over-long
   * title rejects with `invalid_prompt` instead of deriving one from the prompt.
   * A Session a delegated child owns rejects with `subagent_session`, because delivery
   * can never reach it: the child is one whose delegation depth is above zero.
   * The record is built from the clock reading taken before the request joins the
   * serialized queue, so a create that waits behind a longer operation keeps its
   * request-time anchor and may already be due when the queue reaches it.
   * With `review_required`, the same write stores the reminder and pauses it until approval.
   * @param sessionId - Original Session receiving the reminder.
   * @param request - Validated tool selector, required title, and reminder content.
   * @param signal - Optional cancellation checked before persistence begins, including after FIFO waits.
   * @returns The durably stored schedule. Cancellation does not roll back an in-flight write.
   */
  async create(sessionId: SessionId, request: ScheduleCreateRequest, signal?: AbortSignal): Promise<ScheduleRecord> {
    return this.createTask(sessionId, request, signal)
  }

  /**
   * Save an owner-submitted reminder form for an existing, accessible Session.
   * @param request - existing Session binding, instruction, title and one timing selector.
   * @param signal - optional cancellation before persistence starts.
   * @returns the durably stored schedule.
   */
  @Remote({ resources: { session: request => request.sessionId } })
  async createFromForm(request: ScheduleFormCreateRequest, signal?: AbortSignal): Promise<ScheduleRecord> {
    if (principalOf(this.ctx.invocation) !== undefined) throw formUnavailable()
    try {
      const reminder = request.reminder === undefined ? undefined : this.policedReminder(request.reminder, this.ctx.invocation)
      return await this.createTask(request.sessionId, { ...request.schedule, review_required: false }, signal, true, reminder)
    } catch (error) {
      if (error instanceof ScheduleInputError) throw new RemoteError('gateway/bad-request', error.message, {})
      throw error
    }
  }

  private async createTask(
    sessionId: SessionId, request: ScheduleCreateRequest, signal?: AbortSignal, fromForm = false, reminder?: ScheduleReminderTargets,
  ): Promise<ScheduleRecord> {
    if (Number(request.at !== undefined) + Number(request.after_seconds !== undefined)
      + Number(request.every_seconds !== undefined) + Number(request.daily !== undefined)
      + Number(request.weekly !== undefined) + Number(request.cron !== undefined) > 1) {
      throw new ScheduleInputError('invalid_selector', 'Exactly one reminder selector is required.')
    }
    const title = scheduleTitle(request.title)
    const id = ScheduleId(`schedule-${randomUUID()}`)
    const now = Date.now()
    const awaitingReview = request.review_required === true
    let record: ScheduleRecord
    if (request.at !== undefined) {
      record = createAtScheduleRecord(id, request.prompt, request.at, now, title)
    }
    else if (request.after_seconds !== undefined) {
      record = createAfterScheduleRecord(id, request.prompt, request.after_seconds, now, title)
    }
    else if (request.every_seconds !== undefined) {
      record = createEveryScheduleRecord(id, request.prompt, request.every_seconds, now, title)
    }
    else if (request.daily !== undefined) record = createDailyScheduleRecord(id, request.prompt, request.daily, now, title)
    else if (request.weekly !== undefined) record = createWeeklyScheduleRecord(id, request.prompt, request.weekly, now, title)
    else if (request.cron !== undefined) record = createCronScheduleRecord(id, request.prompt, request.cron, now, title)
    else throw new ScheduleInputError('invalid_selector', 'Exactly one reminder selector is required.')
    return this.serialize(async () => {
      const domain = await this.getDomain()
      signal?.throwIfAborted()
      if (fromForm) await this.assertFormTarget(sessionId, signal)
      const refusal = this.reminderTargetRefusal(sessionId)
      if (refusal !== undefined) throw new ScheduleInputError('subagent_session', refusal.message)
      signal?.throwIfAborted()
      await domain.table('tasks').put(id, {
        sessionId, record, status: 'active', deliveryHistory: { records: [], earlierRecordsUnavailable: false },
        ...(awaitingReview ? { paused: true, reviewRequired: true } : {}),
        ...(reminder === undefined ? {} : { reminder: checkedReminder(reminder) }),
      })
      this.emitChanged()
      this.runtime?.requestDrive()
      return record
    })
  }

  private async assertFormTarget(sessionId: SessionId, signal?: AbortSignal): Promise<void> {
    const header = this.ctx.sessions.get(sessionId)?.header
      ?? (await this.ctx.sessionPersistence.stat(sessionId, signal === undefined ? undefined : { signal }))?.header
    if (header === undefined || header.origin === 'subagent' || (header.delegationDepth ?? 0) > 0
      || this.manualTargetRefusal(sessionId) !== undefined || this.ctx.sessions.checkUse(sessionId, 'open') !== undefined) {
      throw formUnavailable()
    }
  }

  /**
   * Read the selected Session's active tasks without resuming its Agent.
   * @param request - Session whose task list is requested.
   * @returns Persisted reminders in storage order.
   */
  @Remote('list')
  async list(request: ScheduleListRequest): Promise<ScheduleRecord[]> {
    const domain = await this.getDomain()
    return [...domain.table('tasks').entries()]
      .filter(([, task]) => task.sessionId === request.sessionId && task.status === 'active' && task.paused !== true && task.trashed !== true)
      .map(([, task]) => task.record)
  }

  /**
   * Read all active and inactive Host reminders with their original Session bindings.
   * A deleted reminder has no row, so it is absent here.
   * Includes the newest fourteen saved delivery receipts without their prompts.
   * Does not activate Sessions or read Session history.
   * @returns Reminders ordered by scheduledAt ascending, then lexicographically by id.
   */
  @Remote('catalog')
  async catalog(): Promise<ScheduleCatalogEntry[]> {
    const domain = await this.getDomain()
    return [...domain.table('tasks').entries()]
      .filter(([, task]) => task.trashed !== true)
      .map(([, task]): ScheduleCatalogEntry => {
        const recentDeliveries = task.deliveryHistory?.records.slice(-14).reverse().map(
          ({ scheduledAt, deliveredAt, messageId }) => ({ scheduledAt, deliveredAt, messageId }),
        )
        return {
          ...task.record, sessionId: task.sessionId, status: task.status,
          ...(task.manualRun === undefined ? {} : { manualRun: task.manualRun }),
          ...(task.paused === undefined ? {} : { paused: task.paused }),
          ...(task.reviewRequired === undefined ? {} : { reviewRequired: task.reviewRequired }),
          ...(task.reminder === undefined ? {} : { reminder: task.reminder }),
          ...(task.lastDelivery === undefined ? {} : { lastDelivery: task.lastDelivery }),
          ...(recentDeliveries === undefined || recentDeliveries.length === 0 ? {} : { recentDeliveries }),
        }
      })
      .sort((a, b) => a.scheduledAt.localeCompare(b.scheduledAt) || a.id.localeCompare(b.id))
  }

  /**
   * Read saved inbox deliveries without activating or reading the original Session.
   * The task's own row supplies its binding, so its records stay readable through this lookup.
   * @param request - Session binding, task identity, explicit limit, and optional exclusive message cursor.
   * @returns Newest-first deliveries in append order, or a task/cursor lookup failure.
   * @throws ScheduleInputError when limit is not a safe integer from 1 through 100.
   */
  @Remote('history')
  async history(request: ScheduleDeliveryHistoryRequest): Promise<ScheduleDeliveryHistoryResult> {
    if (!Number.isSafeInteger(request.limit) || request.limit < 1 || request.limit > 100) {
      throw new ScheduleInputError('invalid_rule', 'Delivery history limit must be a safe integer from 1 through 100.')
    }
    const task = (await this.getDomain()).table('tasks').get(request.id)
    if (task === undefined || task.sessionId !== request.sessionId || task.trashed === true) {
      return { id: request.id, code: 'schedule_not_found' }
    }
    return deliveryHistoryPage(task, request, this.retention)
  }

  /**
   * Delete one task belonging to the selected Session, leaving queued messages intact.
   *
   * The row is removed: the task no longer schedules, leaves `list` and `catalog`, and its
   * saved delivery records go with it. A task bound to a Session a delegated child owns
   * stays deletable even though creation and timing edits refuse that binding, so a task
   * stored before that rule existed remains removable.
   * Discard a proposal awaiting approval through `setTrashed`.
   * @param request - Session and exact task identity.
   * @param signal - Optional cancellation checked before persistence begins, including after FIFO waits.
   * @returns Whether that Session owned a deleted task. Cancellation does not roll back an in-flight write.
   */
  @Remote('delete')
  async delete(request: ScheduleDeleteRequest, signal?: AbortSignal): Promise<ScheduleDeleteResult> {
    return this.serialize<ScheduleDeleteResult>(async () => {
      const tasks = (await this.getDomain()).table('tasks')
      signal?.throwIfAborted()
      const current = tasks.get(request.id)
      if (current === undefined || current.sessionId !== request.sessionId || current.reviewRequired === true) {
        return { id: request.id, deleted: false, code: 'schedule_not_found' }
      }
      await tasks.delete(request.id)
      this.emitChanged()
      this.runtime?.requestDrive()
      return { id: request.id, deleted: true }
    })
  }

  /**
   * Pause a retained active task, or resume it at its next future recurrence.
   * A past-due one-shot reminder becomes ready immediately after a resume.
   * Resuming a pending proposal approves it. A review-bound request can only act while approval is pending.
   * @param request - original Session, task id, and desired pause state.
   * @param signal - cancels before the serialized write begins.
   * @returns the stored pause state, or a refusal that did not change the task.
   */
  @Remote({ resources: { session: request => request.sessionId } })
  async setPaused(request: SchedulePauseRequest, signal?: AbortSignal): Promise<SchedulePauseResult> {
    // oxlint-disable-next-line typescript/no-unnecessary-condition -- Remote callers can submit untyped JSON.
    if (typeof request?.paused !== 'boolean') throw new ScheduleInputError('invalid_rule', 'Pause state must be boolean.')
    return this.serialize<SchedulePauseResult>(async () => {
      const tasks = (await this.getDomain()).table('tasks')
      signal?.throwIfAborted()
      const current = tasks.get(request.id)
      if (current === undefined || current.sessionId !== request.sessionId || current.trashed === true
        || (request.reviewRequired === true && current.reviewRequired !== true)) return { changed: false, code: 'schedule_not_found' }
      if (current.status === 'inactive') return { changed: false, code: 'schedule_ended' }
      if (request.paused === (current.paused === true)) return { changed: true, paused: request.paused }
      if (request.paused) {
        await tasks.put(request.id, { ...current, paused: true })
      } else {
        const unavailable = this.manualTargetRefusal(request.sessionId)
        if (unavailable !== undefined) return { changed: false, code: unavailable }
        const { paused: _paused, reviewRequired: _reviewRequired, ...rest } = current
        const record = nextRestoredTarget(current.record, Date.now())
        if (record === undefined) return { changed: false, code: 'no_next_occurrence' }
        await tasks.put(request.id, { ...rest, record })
      }
      this.emitChanged()
      this.runtime?.requestDrive()
      return { changed: true, paused: request.paused }
    })
  }

  /**
   * Trash or restore a task and its retained records. A restored overdue one-shot becomes due immediately.
   * Discarding or restoring a proposal preserves its approval requirement.
   * @param request - original Session, task id, and desired trash state.
   * @param signal - cancels before the serialized write.
   * @returns whether the requested state is stored.
   */
  @Remote({ resources: { session: request => request.sessionId } })
  async setTrashed(request: ScheduleTrashRequest, signal?: AbortSignal): Promise<{ readonly stored: boolean }> {
    // oxlint-disable-next-line typescript/no-unnecessary-condition -- Remote callers can submit untyped JSON.
    if (typeof request?.trashed !== 'boolean') throw new ScheduleInputError('invalid_rule', 'Trash state must be boolean.')
    return this.serialize(async () => {
      const tasks = (await this.getDomain()).table('tasks')
      signal?.throwIfAborted()
      const current = tasks.get(request.id)
      if (current === undefined || current.sessionId !== request.sessionId
        || (request.reviewRequired === true && current.reviewRequired !== true)) return { stored: false }
      if ((current.trashed === true) === request.trashed) return { stored: true }
      if (request.trashed) await tasks.put(request.id, { ...current, trashed: true })
      else {
        const { trashed: _trashed, ...rest } = current
        const record = current.status === 'active' && current.paused !== true
          ? nextRestoredTarget(current.record, Date.now()) : current.record
        if (record === undefined || (current.status === 'active' && current.paused !== true
          && this.manualTargetRefusal(request.sessionId) !== undefined)) return { stored: false }
        await tasks.put(request.id, { ...rest, record })
      }
      this.emitChanged()
      this.runtime?.requestDrive()
      return { stored: true }
    })
  }

  /**
   * Deliver one reminder immediately. A recorder crash or failed inbox flush leaves an unconfirmed admission
   * so another request cannot send it again by accident.
   * A proposal must be approved before any delivery.
   * @param request - original Session, task, new request id, and last observed request id.
   * @param signal - cancels before admission. An accepted delivery settles independently of the caller.
   * @returns a persisted receipt outcome, an unconfirmed admission, or a refusal before admission.
   */
  @Remote({ resources: { session: request => request.sessionId } })
  async runNow(request: ScheduleRunNowRequest, signal?: AbortSignal): Promise<ScheduleRunNowResult> {
    // oxlint-disable-next-line typescript/no-unnecessary-condition -- Remote callers can submit untyped JSON.
    if (typeof request?.requestId !== 'string' || !/^[a-zA-Z0-9-]{1,80}$/u.test(request.requestId)) {
      throw new ScheduleInputError('invalid_rule', 'Run request id is invalid.')
    }
    return this.serialize<ScheduleRunNowResult>(async () => {
      const tasks = (await this.getDomain()).table('tasks')
      signal?.throwIfAborted()
      const current = tasks.get(request.id)
      if (current === undefined || current.sessionId !== request.sessionId || current.trashed === true) {
        return { state: 'refused', code: 'schedule_not_found' }
      }
      if (current.reviewRequired === true) return { state: 'refused', code: 'schedule_review_required' }
      if (current.manualRun?.requestId === request.requestId) return { state: current.manualRun.state }
      if (current.manualRun?.state === 'unconfirmed') return { state: 'unconfirmed' }
      if (current.manualRun?.requestId !== request.expectedRunId) return { state: 'refused', code: 'stale_run' }
      if (current.status === 'inactive') return { state: 'refused', code: 'schedule_ended' }
      const unavailable = this.manualTargetRefusal(request.sessionId)
      if (unavailable !== undefined) return { state: 'refused', code: unavailable }
      if (this.runtime === undefined) throw new Error('Schedule runtime is unavailable')
      const admitted: ScheduleTask = { ...current, manualRun: { requestId: request.requestId, state: 'unconfirmed' } }
      await tasks.put(request.id, admitted)
      this.emitChanged()
      try {
        const delivered = await this.runtime.deliverNow(admitted)
        const settled: ScheduleTask = { ...delivered, manualRun: { requestId: request.requestId, state: 'delivered' } }
        await tasks.put(request.id, settled)
        this.runtime.announce(settled)
        this.emitChanged()
        return { state: 'delivered' }
      } catch (error) {
        this.ctx.logger.warn(`schedule: manual delivery could not be confirmed: ${String(error)}`)
        return { state: 'unconfirmed' }
      } finally {
        this.runtime.requestDrive()
      }
    })
  }

  /**
   * Update the name, instruction, and timing of an active task within the original Session
   * binding without activating the Session or changing saved deliveries.
   *
   * Each supplied field replaces its stored value; an omitted field keeps it. A name or
   * instruction change alone does not reset the committed target. A Session a delegated
   * child owns returns the non-mutating `subagent_session` result, so an edit cannot
   * re-arm a task bound to a Session delivery can never reach, and the Web editor can
   * explain the refusal through the ordinary result it already renders.
   * A proposal awaiting approval cannot be edited in place.
   * @param request - Task binding, complete observed record, and any combination of timing, name, and instruction.
   * @param signal - Cancellation checked after domain readiness and FIFO waits, before persistence begins.
   * @returns The committed record, unchanged record for a no-op, or a non-mutating input/lookup/conflict/refusal result.
   * Storage and lifecycle failures reject; cancellation after a write starts does not roll it back.
   */
  @Remote('update')
  async update(request: ScheduleUpdateRequest, signal?: AbortSignal): Promise<ScheduleUpdateResult> {
    const supplied = request.reminder === undefined || request.reminder === null
      ? request.reminder : this.policedReminder(request.reminder, this.ctx.invocation)
    return this.serialize<ScheduleUpdateResult>(async () => {
      const refusal = this.reminderTargetRefusal(request.sessionId)
      if (refusal !== undefined) return refusal
      const tasks = (await this.getDomain()).table('tasks')
      signal?.throwIfAborted()
      const current = tasks.get(request.id)
      if (current === undefined || current.sessionId !== request.sessionId || current.trashed === true || current.reviewRequired === true) {
        return { id: request.id, updated: false, code: 'schedule_not_found' }
      }
      if (current.status === 'inactive') return { id: request.id, updated: false, code: 'schedule_ended' }
      const result = resolveScheduleUpdate(current.record, request.expected, request.change, Date.now(), request)
      if (!('record' in result)) return result
      const { reminder: kept, ...rest } = current
      const reminder = supplied === undefined ? kept : supplied === null ? undefined : supplied
      const reminderChanged = !isDeepStrictEqual(reminder, kept)
      if (!result.updated && !reminderChanged) return result
      await tasks.put(request.id, { ...rest, record: result.record, ...(reminder === undefined ? {} : { reminder }) })
      this.emitChanged()
      this.runtime?.requestDrive()
      return { ...result, updated: true }
    })
  }

  /**
   * Dispatch one post-commit `schedule/changed` notification, containing
   * synchronous listener failures: every call site emits only after its durable
   * task write landed, so a throwing listener must not reject the caller or
   * skip the following `requestDrive()`.
   */
  private emitChanged(): void {
    try {
      this.ctx.emit('schedule/changed')
    } catch (error: unknown) {
      // Swallows synchronous observer exceptions only: emit dispatches
      // listeners inline and nothing else runs in the try. The event is a
      // notification, not a transaction participant.
      this.ctx.logger.warn(`schedule: schedule/changed listener failed: ${String(error)}`)
    }
  }

  private async getDomain(): Promise<Domain<typeof scheduleDomain>> {
    await this.initialized
    return this.ready
  }

  /**
   * Refuse a Session no delivery can reach because a delegated child owns it.
   *
   * Delivery resolves the bound Session through `ctx.sessionController.resolveAgent`,
   * which rejects the live Agent of a delegated child; a stored task for such a Session
   * would stay permanently overdue and retry on every drive. Both operations that can
   * arm a delivery read that same fact here instead of restating it: a delegated child
   * is one whose {@link delegationDepthOf} is above zero, the accounting the delegation
   * cap itself enforces, which survives a cold resume through the persisted header.
   * @param sessionId - Session the task would be bound to.
   * @returns The stable refusal for a delegated child's Session, or undefined when the Session is eligible.
   */
  private reminderTargetRefusal(sessionId: SessionId): SubagentSessionError | undefined {
    const agent = this.ctx.agents.get(sessionId)
    if (agent === undefined || delegationDepthOf(agent) === 0) return undefined
    return {
      code: 'subagent_session',
      message: 'This Session belongs to subagent routing, which never receives reminder delivery.',
    }
  }

  private manualTargetRefusal(sessionId: SessionId): 'subagent_session' | 'session_archived' | undefined {
    if (this.ctx.get('workspaceRegistry')?.archivedSessionIds.includes(sessionId) === true) return 'session_archived'
    return this.reminderTargetRefusal(sessionId)?.code
  }

  /**
   * Remove every active task stored for one Session, inside the queue the tools
   * use.
   *
   * Enumerating and deleting in one queue slot is what makes an archive stop
   * ordered behind a create whose write is still in flight: a stop that read the
   * table outside the queue could miss a row the create was about to commit and
   * leave an armed reminder behind. Re-entering the public `delete()` from here
   * would deadlock on this queue, so the rows are removed directly.
   * @param sessionId - Session whose active Host tasks must stop.
   */
  private async stopSessionTasks(sessionId: SessionId): Promise<void> {
    await this.serialize(async () => {
      const tasks = (await this.getDomain()).table('tasks')
      const active = [...tasks.entries()]
        .filter(([, task]) => task.sessionId === sessionId && task.status === 'active')
        .map(([, task]) => task.record.id)
      if (active.length === 0) return
      // One row per write: the domain table has no batch delete, and each row is
      // durable on its own, so a failure partway through leaves the rows already
      // removed committed. Observers hear about that change before the failure
      // reaches the caller, which still receives it.
      let removed = false
      let failure: Error | undefined
      for (const id of active) {
        try {
          await tasks.delete(id)
          removed = true
        } catch (error: unknown) {
          // Every row is attempted: the archive has already landed, so a row this
          // stop skipped would stay armed in a Session whose runtime then refuses
          // its model steps. A rejection reason that carries no Error still has to
          // report a failure, so it is wrapped before the first one is kept.
          failure ??= error instanceof Error ? error : new Error(`schedule stop failed: ${String(error)}`)
        }
      }
      if (removed) {
        this.emitChanged()
        this.runtime?.requestDrive()
      }
      if (failure !== undefined) throw failure
    })
  }

  /**
   * Add a check on the sender and recipients of reminders that a Remote caller sets. Every registered policy must accept.
   * @param policy - returns a refusal message or `undefined`.
   * @returns removes the policy.
   */
  registerReminderPolicy(policy: ScheduleReminderPolicy): () => void {
    this.reminderPolicies.add(policy)
    return () => { this.reminderPolicies.delete(policy) }
  }

  /** Validate reminder targets, then apply every registered policy. */
  private policedReminder(
    reminder: ScheduleReminderTargets, invocation: RemoteInvocation | undefined,
  ): ReturnType<typeof checkedReminder> {
    const checked = checkedReminder(reminder)
    for (const policy of this.reminderPolicies) {
      const refusal = policy(checked, invocation)
      if (refusal !== undefined) throw new RemoteError('schedule/reminder-refused', refusal, {})
    }
    return checked
  }

  private serialize<T>(work: () => Promise<T>): Promise<T> {
    if (this.stopping) return Promise.reject(new Error('Schedule service is stopping'))
    const pending = this.chain.then(work)
    this.chain = pending.catch(() => undefined) // Preserve FIFO progress after the caller receives the failure.
    return pending
  }
}

export default ScheduleService

/**
 * Validate the Inbox recipients a caller supplied over RPC.
 * @param reminder - Untrusted sender and recipients.
 * @returns the same value when the sender and one to one hundred recipients are non-blank and recipients are unique.
 * @throws ScheduleInputError when the sender or a recipient is blank, the count is out of range, or a recipient repeats.
 */
/** Validate reminder targets and copy them into the mutable form the task table stores. */
function checkedReminder(reminder: ScheduleReminderTargets): { from: string; to: string[] } {
  const recipients: readonly string[] = reminder.to
  const valid = typeof reminder.from === 'string' && reminder.from.trim() !== '' && Array.isArray(reminder.to)
    && reminder.to.length >= 1 && reminder.to.length <= 100 && new Set(reminder.to).size === reminder.to.length
    && reminder.to.every(member => typeof member === 'string' && member.trim() !== '')
  if (!valid) throw new ScheduleInputError('invalid_rule', 'Reminder recipients need a sender and one to one hundred distinct members.')
  return { from: reminder.from, to: [...recipients] }
}

function formUnavailable(): RemoteError<'schedule/form-unavailable'> {
  return new RemoteError('schedule/form-unavailable', 'Choose an available conversation to schedule a reminder.', {})
}


function nextRestoredTarget(record: ScheduleRecord, now: number): ScheduleRecord | undefined {
  if (!isRecurringScheduleRecord(record) || Date.parse(record.scheduledAt) > now) return record
  const { nextScheduledAt } = resolveRecurringOccurrence(record, now)
  return nextScheduledAt === undefined ? undefined : { ...record, scheduledAt: nextScheduledAt }
}
