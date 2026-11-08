/**
 * Host inbox. Events are appended durably before the journal acknowledgement.
 * A repeated event id does not create a second inbox row.
 */

import { appendFileSync, readFileSync } from 'node:fs'
import { MessageService } from './service.ts'
import type { StoredEvent } from './store.ts'

/**
 * Persist a batch, then acknowledge it. Re-reading the same events is idempotent.
 * @param service - control-plane access to the journal.
 * @param path - JSONL inbox file.
 * @param consumerId - host consumer.
 * @param roleCall - reads and acknowledges with the control role.
 * @returns the event ids newly appended.
 */
export function deliverBatch(
  path: string,
  events: readonly StoredEvent[],
  ack: () => void,
): string[] {
  const existing = inboxIds(path)
  const fresh = events.filter(event => !existing.has(event.eventId))
  if (fresh.length > 0) {
    appendFileSync(path, fresh.map(event => JSON.stringify({ eventId: event.eventId, messageId: event.messageId, kind: event.kind })).join('\n') + '\n')
  }
  ack()
  return fresh.map(event => event.eventId)
}

/**
 * Read one consumer batch and acknowledge it only after the inbox write.
 * @param service - message service.
 * @param path - inbox file.
 * @param consumerId - host consumer.
 * @returns delivered event ids.
 */
export function pullAndAck(service: MessageService, path: string, consumerId: string): string[] {
  const batch = service.call({ method: 'read_events', role: 'control', params: { consumerId, limit: 100 } }) as {
    events: StoredEvent[]
    deliveryId: string
    nextCursor: string
  }
  return deliverBatch(path, batch.events, () => {
    service.call({
      method: 'ack_events',
      role: 'control',
      params: { consumerId, deliveryId: batch.deliveryId, nextCursor: batch.nextCursor },
    })
  })
}

function inboxIds(path: string): Set<string> {
  try {
    return new Set(readFileSync(path, 'utf8').split('\n').flatMap((line) => {
      if (line.trim() === '') return []
      const parsed = JSON.parse(line) as { eventId?: string }
      return typeof parsed.eventId === 'string' ? [parsed.eventId] : []
    }))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return new Set()
    throw error
  }
}
