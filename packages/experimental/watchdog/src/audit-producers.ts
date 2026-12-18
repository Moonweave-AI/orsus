/**
 * Audit stream producers that read events other packages already emit: `environment/lifecycle` and `egress/audit`.
 * @module @moonweaveai/orsus-experimental-watchdog/audit-producers
 */

import type { Context } from '@moonweaveai/cordis'
import type { EgressAuditEvent } from '@moonweaveai/orsus-experimental-environment-egress'
import type { EnvironmentLifecycleEvent } from '@moonweaveai/orsus-experimental-environment'
import type { AuditDetailValue, AuditStreamService, NewAuditStreamRecord } from '@moonweaveai/orsus-experimental-human-inbox/types'

/** Source name recorded as the actor of a lifecycle record. */
const LIFECYCLE_SOURCE = 'environment'
/** Source name recorded as the actor of an egress record. */
const EGRESS_SOURCE = 'environment-egress'

/** Facts of a lifecycle event beyond its environment and owner. */
function lifecycleFacts(event: EnvironmentLifecycleEvent): Record<string, AuditDetailValue> {
  switch (event.kind) {
    case 'suspended': return { reason: event.reason, ...event.heldBy === undefined ? {} : { heldBy: event.heldBy } }
    case 'hold-released': return { releasedBy: event.releasedBy }
    case 'resumed': return { from: event.from }
    case 'destroyed': return { reason: event.reason, keepVolumes: event.keepVolumes }
    case 'snapshot-created':
      return { snapshotId: event.snapshotId, ...event.beforeAction === undefined ? {} : { beforeAction: event.beforeAction } }
    case 'restored': return { snapshotId: event.snapshotId }
    case 'restore-refused': return { snapshotId: event.snapshotId, outcome: event.outcome }
    case 'gui-started': return { services: event.services.join(',') }
    case 'gui-stopped': return { reason: event.reason }
  }
}

/**
 * Convert an environment lifecycle event to a stream record.
 * @param event - the emitted event.
 * @returns the record to append.
 */
export function lifecycleRecord(event: EnvironmentLifecycleEvent): NewAuditStreamRecord {
  return {
    kind: 'environment-lifecycle',
    actor: { kind: 'system', source: LIFECYCLE_SOURCE },
    subject: event.environmentId,
    summary: `environment ${event.kind}`,
    detail: {
      kind: event.kind, ownerKind: event.owner.kind, ownerId: event.owner.id, eventAt: event.at, ...lifecycleFacts(event),
    },
  }
}

/**
 * Convert an egress audit event to a stream record.
 * @param event - the emitted event.
 * @param includeAllows - whether allowed requests of the traffic components are recorded.
 * @returns the record to append, or undefined for an allowed request that the configuration leaves out.
 */
export function egressRecord(event: EgressAuditEvent, includeAllows: boolean): NewAuditStreamRecord | undefined {
  const traffic = event.action !== 'policy-update' && event.action !== 'taint-change' && event.action !== 'browsing-change' && event.action !== 'tunnel-revoke'
  if (traffic && event.decision === 'allow' && !includeAllows) return undefined
  return {
    kind: 'egress-decision',
    actor: { kind: 'system', source: EGRESS_SOURCE },
    subject: event.environmentId,
    summary: `egress ${event.decision} ${event.action}`,
    detail: {
      egressSeq: event.seq,
      component: event.component,
      action: event.action,
      target: event.target,
      ...event.agentId === undefined ? {} : { agentId: event.agentId },
      ...event.method === undefined ? {} : { method: event.method },
      decision: event.decision,
      posture: event.posture,
      tainted: event.tainted,
      ...event.errorCode === undefined ? {} : { errorCode: event.errorCode },
      reason: event.reason,
    },
  }
}

/** Options of {@link registerAuditProducers}. */
export interface AuditProducerOptions {
  /** Whether allowed egress requests are recorded; denials and policy changes always are. */
  readonly includeEgressAllows: boolean
  /** Reads the stream when an event arrives; undefined while the human inbox or its stream is not mounted. */
  readonly stream: () => AuditStreamService | undefined
}

/**
 * Append environment lifecycle events and egress decisions to the inbox audit stream for the life of `ctx`.
 * An append failure, or a missing stream, is logged and does not reach the emitting service.
 * @param ctx - owning context; its listeners are removed with it.
 * @param options - egress selection and the stream resolver.
 */
export function registerAuditProducers(ctx: Context, options: AuditProducerOptions): void {
  let missingReported = false
  const append = (record: NewAuditStreamRecord): void => {
    const stream = options.stream()
    if (stream === undefined) {
      if (!missingReported) ctx.logger.warn('watchdog: the human inbox audit stream is not mounted; environment and egress events are not recorded.')
      missingReported = true
      return
    }
    missingReported = false
    stream.append(record, { redact: true }).catch((error: unknown) => {
      ctx.logger.warn(`watchdog: audit record of ${record.kind} for '${record.subject}' was not stored: ${String(error)}`)
    })
  }
  ctx.effect(function* () {
    yield ctx.on('environment/lifecycle', (event) => { append(lifecycleRecord(event)) })
    yield ctx.on('egress/audit', (event) => {
      const record = egressRecord(event, options.includeEgressAllows)
      if (record !== undefined) append(record)
    })
  }, 'watchdog.audit-producers')
}
