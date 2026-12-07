/** Restart-safe, acknowledged delivery of committed acceptance notifications. @module dsh-space/acceptance-outbox */
import type { Domain } from '@moonweaveai/cantilune-storage-domain'
import { AcceptanceEventAckId, type AcceptanceEventId, type AcceptanceConsumerId, type AcceptanceEventRecord } from './acceptance-outbox-records.ts'
import type { spaceDomainSpec } from './spec.ts'

/** Stable event identity and the acceptance coordinates retained at commit. */
export type AcceptanceEvent = AcceptanceEventRecord & { readonly id: AcceptanceEventId }
/** One handler or acknowledgment failure; the event remains pending for this consumer. */
export interface AcceptanceDeliveryFailure {
  readonly consumerId: AcceptanceConsumerId
  readonly eventId: AcceptanceEventId | null
  readonly phase: 'read' | 'handler' | 'ack'
  readonly error: unknown
}

interface Consumer {
  readonly id: AcceptanceConsumerId
  readonly handler: (event: AcceptanceEvent) => Promise<void>
  active: boolean
  dirty: boolean
  running: Promise<void> | undefined
}

/**
 * Deliver acceptance events at least once to each stable consumer identity.
 * Handlers must use event.id as their durable idempotency identity: a crash or
 * failed acknowledgment can repeat a successful handler. Failure stops that
 * consumer until another notify or registration; other consumers continue.
 */
export class AcceptanceOutbox {
  private readonly consumers = new Map<AcceptanceConsumerId, Consumer>()
  private closing: Promise<void> | undefined

  /**
   * @param domain - Open space domain; it must outlive this outbox's close.
   * @param onError - Visible structured failure reporter; reporting failures fall back to stderr.
   */
  constructor(private readonly domain: Domain<typeof spaceDomainSpec>,
    private readonly onError: (failure: AcceptanceDeliveryFailure) => void) {}

  /**
   * Register one stable consumer and begin retained-event delivery.
   * Duplicate live identities and registration after close are caller errors.
   * @param consumerId - Identity retained in durable acknowledgments.
   * @param handler - Awaited idempotent effect; acknowledgment follows success.
   * @returns disposer that stops new delivery and awaits the active handler and acknowledgment.
   */
  register(consumerId: AcceptanceConsumerId, handler: (event: AcceptanceEvent) => Promise<void>): () => Promise<void> {
    if (this.closing !== undefined) throw new Error('acceptance outbox is closed')
    if (this.consumers.has(consumerId)) throw new Error(`acceptance consumer '${consumerId}' is already registered`)
    const consumer: Consumer = { id: consumerId, handler, active: true, dirty: false, running: undefined }
    this.consumers.set(consumerId, consumer)
    void this.start(consumer)
    return async () => {
      consumer.active = false
      await consumer.running
      if (this.consumers.get(consumerId) === consumer) this.consumers.delete(consumerId)
    }
  }

  /**
   * Drain pending events for each registered consumer. Calls while a consumer
   * runs share its drain; a failed delivery needs a later notify to resume.
   * Calls after close leave events durable for the next instance.
   * @returns resolution after the currently registered consumers finish their drains.
   */
  async notify(): Promise<void> {
    if (this.closing !== undefined) return
    await Promise.all([...this.consumers.values()].map(consumer => this.start(consumer)))
  }

  /**
   * Stop new delivery and drain active handlers and their acknowledgments.
   * The owning domain and handler dependencies must remain available until resolution.
   * @returns resolution after every started handler and acknowledgment settles.
   */
  close(): Promise<void> {
    this.closing ??= this.runClose()
    return this.closing
  }

  private async runClose(): Promise<void> {
    for (const consumer of this.consumers.values()) consumer.active = false
    await Promise.all([...this.consumers.values()].flatMap(consumer => consumer.running === undefined ? [] : [consumer.running]))
    this.consumers.clear()
  }

  private start(consumer: Consumer): Promise<void> {
    if (!consumer.active) return Promise.resolve()
    consumer.dirty = true
    if (consumer.running !== undefined) return consumer.running
    const running = this.run(consumer)
    consumer.running = running
    return running
  }

  private async run(consumer: Consumer): Promise<void> {
    try {
      while (consumer.active && consumer.dirty) {
        consumer.dirty = false
        if (!await this.drain(consumer)) {
          consumer.dirty = false
          return
        }
      }
    } finally {
      consumer.running = undefined
    }
  }

  private async drain(consumer: Consumer): Promise<boolean> {
    let eventId: AcceptanceEventId | null = null
    let phase: AcceptanceDeliveryFailure['phase'] = 'read'
    try {
      while (consumer.active) {
        phase = 'read'
        eventId = null
        const acks = this.domain.table('acceptance_event_acks')
        const pending = [...this.domain.table('acceptance_events').entries()]
          .filter(([id]) => acks.get(this.ackKey(consumer.id, id)) === undefined)
          .sort(([leftId, left], [rightId, right]) => left.createdAt.localeCompare(right.createdAt) || leftId.localeCompare(rightId))
        if (pending.length === 0) return true
        for (const [id, record] of pending) {
          // oxlint-disable-next-line typescript/no-unnecessary-condition -- disposal can change active during an awaited delivery
          if (!consumer.active) return true
          eventId = id
          phase = 'handler'
          await consumer.handler({ ...record, id })
          phase = 'ack'
          await acks.put(this.ackKey(consumer.id, id), { consumerId: consumer.id, eventId: id, acknowledgedAt: new Date().toISOString() })
        }
      }
      return true
    } catch (error) {
      const failure: AcceptanceDeliveryFailure = { consumerId: consumer.id, eventId, phase, error }
      try {
        this.onError(failure)
      } catch (reportError) {
        console.error('Acceptance notification delivery and failure reporting failed', failure, reportError)
      }
      return false
    }
  }

  private ackKey(consumerId: AcceptanceConsumerId, eventId: AcceptanceEventId): AcceptanceEventAckId {
    return AcceptanceEventAckId(JSON.stringify([consumerId, eventId]))
  }
}
