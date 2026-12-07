/**
 * Built-in zero-config default agenda providers: health check, workspace/inbox/pending-task digest,
 * and routine workspace maintenance. Works out of the box in single-user personal workspaces even
 * when no Resident is manually configured.
 * @module @moonweaveai/orsus-experimental-heartbeat/default-agendas
 */

import type { AgendaItem, AgendaProvider } from '@moonweaveai/orsus-experimental-duty'
import type { ResidentId } from '@moonweaveai/orsus-experimental-resident/types'
import type { AgendaClass } from './ids.ts'
import type { ProactiveEvent } from './event-bus.ts'
import type { AsyncTaskRecord } from './async-tasks.ts'
import type { DreamNote } from './dreamer.ts'
import type { CircuitBreakerSnapshot } from './circuit-breaker.ts'

/** Actionable pending inbox or workspace task observed by the default digest provider. */
export interface DefaultInboxPendingItem {
  readonly id: string
  readonly title: string
  readonly kind: string
  readonly dueAt?: string | undefined
}

/** Health anomaly observed by the default health-check provider. */
export interface DefaultHealthFinding {
  readonly id: string
  readonly summary: string
}

/** Routine maintenance item observed by the default maintenance provider. */
export interface DefaultMaintenanceSignal {
  readonly id: string
  readonly summary: string
}

/** Optional read-only probes backing the built-in personal proactive agenda providers. */
export interface DefaultAgendaPorts {
  /** Read currently queued multi-source proactive events waiting for this resident or personal workspace. */
  readonly peekQueuedEvents: (resident: ResidentId) => readonly ProactiveEvent[]
  /** Read currently open or degraded circuit breakers. */
  readonly listCircuitBreakers: () => readonly CircuitBreakerSnapshot[]
  /** Read unconsumed cold-start Dreamer notes ready for synthesis. */
  readonly listUnconsumedDreamNotes: () => readonly DreamNote[]
  /** Read active or paused async background tasks. */
  readonly listAsyncTasks: () => readonly AsyncTaskRecord[]
  /** Optional probe reading pending inbox items or overdue workspace tasks. */
  readonly readPendingInbox?: (
    (resident: ResidentId, now: Date) => readonly DefaultInboxPendingItem[] | Promise<readonly DefaultInboxPendingItem[]>
  ) | undefined
  /** Optional probe reporting external runtime/provider health anomalies. */
  readonly readHealthFindings?: (
    (resident: ResidentId, now: Date) => readonly DefaultHealthFinding[] | Promise<readonly DefaultHealthFinding[]>
  ) | undefined
  /** Optional probe reporting due routine workspace maintenance items. */
  readonly readMaintenanceSignals?: (
    (resident: ResidentId, now: Date) => readonly DefaultMaintenanceSignal[] | Promise<readonly DefaultMaintenanceSignal[]>
  ) | undefined
}

/** One built-in agenda registration pairing an agenda class with its provider. */
export interface BuiltInAgendaRegistration {
  readonly agendaClass: AgendaClass
  readonly provider: AgendaProvider
}

const STALE_PAUSED_TASK_MS = 30 * 60_000

/**
 * Create the three built-in zero-config proactive agenda providers:
 * 1. `builtin-health-check` (`check`): queued proactive events, open circuit breakers, and health anomalies.
 * 2. `builtin-workspace-inbox-digest` (`prepare`): pending inbox items and overdue workspace tasks.
 * 3. `builtin-routine-maintenance` (`maintain`): unconsumed Dreamer notes, stale paused tasks, and maintenance probes.
 * Every provider returns `[]` when nothing actionable is present so idle ticks remain silent no-ops.
 * @param ports - read-only runtime probes.
 * @returns registrations ready for `ctx.heartbeat.registerAgenda(...)`.
 */
export function createDefaultAgendaProviders(ports: DefaultAgendaPorts): readonly BuiltInAgendaRegistration[] {
  const healthProvider: AgendaProvider = {
    name: 'builtin-health-check',
    collect: async (resident, now) => {
      const items: AgendaItem[] = []
      for (const event of ports.peekQueuedEvents(resident)) {
        items.push({
          kind: `proactive-${event.source}`,
          summary: `[${event.sourceName}] ${event.summary}`,
          ref: `event:${event.id}`,
        })
      }
      for (const breaker of ports.listCircuitBreakers()) {
        if (breaker.state === 'open' && breaker.key !== resident) {
          items.push({
            kind: 'circuit-breaker-open',
            summary: `Proactive breaker '${breaker.key}' open (${breaker.reason ?? 'backoff'})`,
            ref: `breaker:${breaker.key}`,
          })
        }
      }
      if (ports.readHealthFindings !== undefined) {
        for (const finding of await ports.readHealthFindings(resident, now)) {
          items.push({ kind: 'health-check', summary: finding.summary, ref: `health:${finding.id}` })
        }
      }
      return items
    },
  }

  const inboxDigestProvider: AgendaProvider = {
    name: 'builtin-workspace-inbox-digest',
    collect: async (resident, now) => {
      if (ports.readPendingInbox === undefined) return []
      const pending = await ports.readPendingInbox(resident, now)
      return pending.map(item => ({
        kind: `inbox-${item.kind}`,
        summary: item.title,
        ref: `inbox:${item.id}`,
        ...(item.dueAt === undefined ? {} : { dueAt: item.dueAt }),
      }))
    },
  }

  const maintenanceProvider: AgendaProvider = {
    name: 'builtin-routine-maintenance',
    collect: async (resident, now) => {
      const items: AgendaItem[] = []
      const notes = ports.listUnconsumedDreamNotes()
      if (notes.length > 0) {
        items.push({
          kind: 'dreamer-notes-ready',
          summary: `${notes.length} read-only exploration note${notes.length === 1 ? '' : 's'} ready for check-in synthesis`,
          ref: `dreamer:${notes[0]?.id ?? 'latest'}`,
        })
      }
      const nowMs = now.getTime()
      for (const task of ports.listAsyncTasks()) {
        if (task.state === 'paused' && nowMs - task.updatedAt >= STALE_PAUSED_TASK_MS) {
          items.push({
            kind: 'stale-async-task',
            summary: `Background task '${task.title}' paused at rev ${task.revision} (${task.pausedReason ?? 'paused'})`,
            ref: `async-task:${task.id}`,
          })
        }
      }
      if (ports.readMaintenanceSignals !== undefined) {
        for (const signal of await ports.readMaintenanceSignals(resident, now)) {
          items.push({ kind: 'workspace-maintenance', summary: signal.summary, ref: `maintenance:${signal.id}` })
        }
      }
      return items
    },
  }

  return [
    { agendaClass: 'check', provider: healthProvider },
    { agendaClass: 'prepare', provider: inboxDigestProvider },
    { agendaClass: 'maintain', provider: maintenanceProvider },
  ]
}
