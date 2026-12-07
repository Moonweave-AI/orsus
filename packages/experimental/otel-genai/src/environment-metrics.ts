/**
 * Environment CPU, memory, disk, and egress-decision instruments.
 * @module @moonweaveai/cantilune-experimental-otel-genai/environment-metrics
 */

import type { Attributes, BatchObservableCallback, Counter, Meter } from '@opentelemetry/api'
import type { EgressAuditEvent } from '@moonweaveai/cantilune-experimental-environment-egress'
import type { EnvironmentId, EnvironmentService } from '@moonweaveai/cantilune-experimental-environment'

/** Bytes in one MiB; provider statistics report memory and disk in MiB. */
const BYTES_PER_MIB = 1024 * 1024

/** The environment service reads these instruments sample. */
export type EnvironmentReader = Pick<EnvironmentService, 'list' | 'stats'>

/** Receives each failure of one environment's statistics read; the other environments still report. */
export type StatsFailureSink = (environmentId: EnvironmentId, error: unknown) => void

/**
 * Create the CPU time, memory, and disk instruments on a meter. They are read from the environment
 * service for every running environment each time the meter's owner collects. Identifiers are
 * environment ids and the owner kind; owner ids, images, and Host paths are never attributes.
 * @param meter - meter of the metric channel.
 * @param environments - environment service reads.
 * @param onStatsFailure - receives a failed statistics read.
 * @returns the disposer that stops reading statistics at later collections.
 */
export function observeEnvironments(
  meter: Meter,
  environments: EnvironmentReader,
  onStatsFailure: StatsFailureSink,
): () => void {
  const cpu = meter.createObservableCounter('dsh.environment.cpu.time', {
    description: 'Cumulative CPU time of a running environment.', unit: 's',
  })
  const memory = meter.createObservableGauge('dsh.environment.memory.usage', {
    description: 'Memory in use by a running environment.', unit: 'By',
  })
  const disk = meter.createObservableGauge('dsh.environment.disk.usage', {
    description: 'Disk in use by a running environment, when the provider can measure it.', unit: 'By',
  })
  const read: BatchObservableCallback = async (result) => {
    for (const record of environments.list({ state: 'running' })) {
      const attributes: Attributes = {
        'dsh.environment.id': record.id,
        'dsh.environment.owner.kind': record.owner.kind,
        'dsh.environment.provider': record.provider,
      }
      try {
        const stats = await environments.stats(record.id)
        result.observe(cpu, stats.cpuSeconds, attributes)
        result.observe(memory, stats.memoryMiB * BYTES_PER_MIB, attributes)
        if (stats.diskMiB !== undefined) result.observe(disk, stats.diskMiB * BYTES_PER_MIB, attributes)
      } catch (error: unknown) {
        onStatsFailure(record.id, error)
      }
    }
  }
  meter.addBatchObservableCallback(read, [cpu, memory, disk])
  return () => { meter.removeBatchObservableCallback(read, [cpu, memory, disk]) }
}

/**
 * Create the egress decision counter on a meter.
 * @param meter - meter of the metric channel.
 * @returns the function that counts one audit event; the event's target and reason are not recorded.
 */
export function createEgressDecisionCounter(meter: Meter): (event: EgressAuditEvent) => void {
  const decisions: Counter = meter.createCounter('dsh.environment.egress.decisions', {
    description: 'Egress policy decisions for an environment.', unit: '{decision}',
  })
  return (event) => {
    decisions.add(1, {
      'dsh.environment.id': event.environmentId,
      'dsh.egress.decision': event.decision,
      'dsh.egress.component': event.component,
      'dsh.egress.posture': event.posture,
    })
  }
}
