/**
 * Production data sources of the trace graders: Sessions through `ctx.sessionQuery`, and ratings of delivered
 * notifications through `ctx.intervention`.
 * @module @moonweaveai/cantilune-experimental-bench/traces/sources
 */

import { SessionId } from '@moonweaveai/cantilune-session'
import type { InterventionService, NotificationRecord } from '@moonweaveai/cantilune-experimental-intervention/types'
import type { SessionQueryEngine } from '@moonweaveai/cantilune-session-query'
import type { DeliveredNotification, NotificationFeedbackSource, TraceSessionSource } from './types.ts'

/**
 * Read Sessions through the Session query service, the one reader of Session logs.
 * @param query - the Session query service.
 * @returns a source whose `read` validates the log as the query service does.
 */
export function sessionQueryReader(query: Pick<SessionQueryEngine, 'readSession'>): TraceSessionSource {
  return {
    async read(sessionId) {
      const snapshot = await query.readSession(SessionId(sessionId))
      return { sessionId, events: snapshot.events }
    },
  }
}

/**
 * Look up ratings among the stored notifications. A `notify` result carries no notification id, so a delivery
 * matches the delivered record with the same title and body whose decision time is closest to the tool result.
 * @param service - the intervention service.
 * @param limit - most stored notifications read per lookup.
 * @returns the rating source.
 */
export function interventionFeedback(service: Pick<InterventionService, 'notifications'>, limit: number): NotificationFeedbackSource {
  return {
    verdictOf(notification: DeliveredNotification) {
      let nearest: NotificationRecord | undefined
      for (const record of service.notifications({ limit })) {
        if (record.outcome !== 'delivered' || record.title !== notification.title || record.body !== notification.body) continue
        const distance = Math.abs(record.decidedAt - notification.at)
        if (nearest === undefined || distance < Math.abs(nearest.decidedAt - notification.at)) nearest = record
      }
      return nearest?.feedback?.verdict
    },
  }
}
