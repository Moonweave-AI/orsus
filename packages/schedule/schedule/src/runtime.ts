/** Host timer over stored tasks; Session activation is a delivery operation. */
import { createUserMessage } from '@moonweaveai/cantilune-llm'
import type { ContextFormed } from '@moonweaveai/cantilune-llm'
declare module '@moonweaveai/cantilune-llm' {
  interface MessageSourceMap {
    'schedule': { kind: 'schedule' } & ContextFormed
  }
}
import type { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/cantilune-agent'
import type { SessionId } from '@moonweaveai/cantilune-session/types'
import type {} from '@moonweaveai/cantilune-api-session-controller'

interface ResidentThreadOpenerFace {
  list(): readonly { readonly id: string; readonly state?: string }[]
  threads?(residentId: string): readonly { readonly sessionId: string; readonly topicKey: string }[]
  openThread?(residentId: string, topicKey: string): Promise<Agent>
}
import { isRecurringScheduleRecord, renderReminderFraming, renderRecurringReminderBatchFraming, resolveRecurringOccurrence } from './domain.ts'
import type { DeliveryRetentionBounds, RecurringScheduleRecord, ScheduleDeliveryReceipt } from './types.ts'
import type { ScheduleTask } from './storage.ts'
import { appendDelivery } from './delivery-history.ts'

/** Largest delay Node timers represent without clamping. */
export const MAX_TIMER_DELAY_MS = 2_147_483_647

/** Owns at most one timer across recomputations; delivery and management share the serialized operation. */
export class ScheduleRuntime {
  private timer: ReturnType<typeof setTimeout> | undefined
  private running: Promise<void> | undefined
  private stopping = false
  private requested = false

  /**
   * @param ctx - Host services used to resume and enqueue.
   * @param tasks - Current durable tasks.
   * @param transact - Serialize delivery against management writes.
   * @param commit - Persist task status, target, receipt, and history together after durable inbox delivery.
   */
  constructor(
    private readonly ctx: Context,
    private readonly tasks: () => readonly ScheduleTask[],
    private readonly transact: (work: () => Promise<void>) => Promise<void>,
    private readonly commit: (task: ScheduleTask) => Promise<void>,
    private readonly retention: DeliveryRetentionBounds,
  ) {}

  /**
   * Recompute the nearest obligation after startup or a durable change.
   * Dispatch failures are logged; refused admission does not retry automatically.
   */
  requestDrive(): void {
    if (this.stopping) return
    this.requested = true
    this.clearTimer()
    if (this.running !== undefined) return
    let run: Promise<void>
    try {
      run = this.ctx.agents.withoutInitiator(async () => {
        while (this.requested && !this.stopping) {
          this.requested = false
          await this.transact(async () => { await this.drive() })
        }
      })
    } catch (error: unknown) {
      // Ancestor unloading closes initiator admission before runtime cleanup runs.
      this.requested = false
      this.ctx.logger.warn(`schedule: dispatch stopped: ${String(error)}`)
      return
    }
    this.running = run
    void run.catch((error: unknown) => {
      this.ctx.logger.warn(`schedule: dispatch stopped: ${String(error)}`)
    }).finally(() => {
      this.running = undefined
      if (this.requested && !this.stopping) this.requestDrive()
    })
  }

  /** Stop the timer and drain an accepted delivery before storage closes. */
  async dispose(): Promise<void> {
    this.stopping = true
    this.clearTimer()
    // requestDrive reports execution failures; teardown only waits for quiescence.
    await this.running?.catch(() => undefined)
  }

  /**
   * Deliver one manually admitted task. The service holds the dispatch queue and durable admission marker.
   * @param task - current task.
   * @returns the task with its new receipt and preserved recurring target.
   */
  async deliverNow(task: ScheduleTask): Promise<ScheduleTask> {
    const agent = await this.resolveTargetAgent(task.sessionId)
    const scheduledAt = new Date(Date.now()).toISOString()
    const { record } = task
    const recurring = isRecurringScheduleRecord(record)
    const text = recurring ? renderRecurringReminderBatchFraming([{ record, occurrenceAt: scheduledAt }])
      : renderReminderFraming({ ...record, scheduledAt })
    const receipt = await this.enqueue(agent, text)
    const { paused, ...rest } = task
    const next = recurring ? { ...rest, ...(paused === true ? { paused } : {}) } : { ...rest, status: 'inactive' as const }
    return { ...next, ...appendDelivery(task, { scheduledAt, ...receipt }, this.retention) }
  }

  /**
   * Announce an acknowledged delivery to Inbox consumers. Tasks without recipients announce nothing.
   * A throwing listener is logged and never fails the delivery that already committed.
   * @param task - the committed task whose `lastDelivery` is the delivery to announce.
   */
  announce(task: ScheduleTask): void {
    const { reminder, lastDelivery } = task
    if (reminder === undefined || lastDelivery === undefined) return
    try {
      this.ctx.emit('schedule/reminder-delivered', {
        id: task.record.id, sessionId: task.sessionId, title: task.record.title, prompt: task.record.prompt, ...lastDelivery, reminder,
      })
    } catch (error: unknown) {
      this.ctx.logger.warn(`schedule: schedule/reminder-delivered listener failed: ${String(error)}`)
    }
  }

  private async resolveTargetAgent(sessionId: SessionId): Promise<Agent> {
    const rawResidents: unknown = this.ctx.get('residents' as string)
    if (typeof rawResidents === 'object' && rawResidents !== null
      && 'list' in rawResidents && typeof rawResidents.list === 'function') {
      const residents = rawResidents as ResidentThreadOpenerFace
      if (typeof residents.threads === 'function' && typeof residents.openThread === 'function') {
        for (const resident of residents.list()) {
          if (resident.state !== undefined && resident.state !== 'active') continue
          const match = residents.threads(resident.id).find(thread => thread.sessionId === sessionId)
          if (match !== undefined) {
            return await residents.openThread(resident.id, match.topicKey)
          }
        }
      }
    }
    const resolved = await this.ctx.sessionController.resolveAgent(sessionId)
    if ('error' in resolved) throw resolved.error
    return resolved.agent
  }

  private async enqueue(agent: Agent, text: string): Promise<Omit<ScheduleDeliveryReceipt, 'scheduledAt'>> {
    const message = createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'schedule' } })
    agent.followup(message)
    if (!await this.ctx.sessions.flush(agent.session)) throw new Error('Session persistence did not acknowledge the reminder')
    return { deliveredAt: new Date(Date.now()).toISOString(), messageId: message.id }
  }

  private clearTimer(): void {
    if (this.timer !== undefined) clearTimeout(this.timer)
    this.timer = undefined
  }

  private async drive(): Promise<void> {
    this.clearTimer()
    const failed = new Set<string>()
    const handled = new Set<string>()
    const scanNow = Date.now()
    const due = this.tasks().filter(task => timerEligible(task) && Date.parse(task.record.scheduledAt) <= scanNow)
    for (const task of due) {
      if (this.stopping) return
      if (handled.has(task.record.id)) continue
      const group = isRecurringScheduleRecord(task.record)
        ? due.filter(candidate => candidate.sessionId === task.sessionId && isRecurringScheduleRecord(candidate.record))
        : [task]
      for (const member of group) handled.add(member.record.id)
      let admitted = group
      const committed = new Set<ScheduleTask['record']['id']>()
      try {
        const agent = await this.resolveTargetAgent(task.sessionId)
        // oxlint-disable-next-line typescript/no-unnecessary-condition -- Disposal can run while Session restoration is awaited.
        if (this.stopping) return
        const now = Date.now()
        // Session restoration can span a wall-clock rollback; future members keep their timer obligation.
        admitted = group.filter(member => Date.parse(member.record.scheduledAt) <= now)
        if (admitted.length === 0) continue
        const recurring = admitted.filter((member): member is ScheduleTask & { record: RecurringScheduleRecord } =>
          isRecurringScheduleRecord(member.record))
        const occurrences = recurring.map(member => ({
          task: member, occurrence: resolveRecurringOccurrence(member.record, now),
        }))
        const text = isRecurringScheduleRecord(task.record)
          ? renderRecurringReminderBatchFraming(occurrences.map(({ task: member, occurrence }) => ({
            record: member.record, occurrenceAt: occurrence.occurrenceAt,
          })))
          : renderReminderFraming(task.record)
        const receipt = await this.enqueue(agent, text)
        if (!isRecurringScheduleRecord(task.record)) {
          const delivered: ScheduleTask = {
            ...task, status: 'inactive',
            ...appendDelivery(task, { scheduledAt: task.record.scheduledAt, ...receipt }, this.retention),
          }
          await this.commit(delivered)
          committed.add(task.record.id)
          this.announce(delivered)
        }
        for (const { task: member, occurrence } of occurrences) {
          const delivered: ScheduleTask = {
            ...member,
            record: { ...member.record, scheduledAt: occurrence.nextScheduledAt ?? occurrence.occurrenceAt },
            status: occurrence.nextScheduledAt === undefined ? 'inactive' : 'active',
            ...appendDelivery(member, { scheduledAt: occurrence.occurrenceAt, ...receipt }, this.retention),
          }
          await this.commit(delivered)
          committed.add(member.record.id)
          this.announce(delivered)
        }
      } catch (error: unknown) {
        // Successful commits and targets made future by clock rollback keep their timer obligation.
        const pending = admitted.filter(member => !committed.has(member.record.id))
        const failedAt = Date.now()
        for (const member of pending) {
          if (Date.parse(member.record.scheduledAt) <= failedAt) failed.add(member.record.id)
        }
        const ids = pending.map(member => member.record.id)
        this.ctx.logger.warn(`schedule: reminders ${JSON.stringify(ids)} were not acknowledged: ${String(error)}`)
      }
    }
    if (this.stopping) return
    const next = this.tasks().filter(task => timerEligible(task) && !failed.has(task.record.id))
      .reduce<number | undefined>((at, task) => {
        const target = Date.parse(task.record.scheduledAt)
        return at === undefined ? target : Math.min(at, target)
      }, undefined)
    if (next !== undefined) {
      this.timer = setTimeout(() => { this.timer = undefined; this.requestDrive() },
        Math.max(0, Math.min(next - Date.now(), MAX_TIMER_DELAY_MS)))
      this.timer.unref()
    }
  }
}


function timerEligible(task: ScheduleTask): boolean {
  return task.status === 'active' && task.paused !== true && task.trashed !== true
    && (task.manualRun?.state !== 'unconfirmed' || isRecurringScheduleRecord(task.record))
}
