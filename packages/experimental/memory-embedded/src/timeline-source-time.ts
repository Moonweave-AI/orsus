/** Temporal certification for model text that summarizes complete source observations. */

import type { MemCellRecord, MentalModelRecord, ObservationRecord, ValidTimeFilter } from './types.ts'

/**
 * Verify every known dependency of a timeline against the requested temporal bounds.
 * @param model - timeline source identifiers and namespace.
 * @param observations - live authorized source observations keyed by ID.
 * @param passages - live authorized source MemCells keyed by ID.
 * @param filter - requested event-time relation.
 * @param recordedCutoff - last allowed observation receipt and derived write time.
 * @returns whether the complete timeline evidence fits the requested snapshot.
 */
export function timelineSourcesFit(
  model: Pick<MentalModelRecord, 'tenant_id' | 'namespace' | 'source_observation_ids' | 'source_memcell_ids' | 'source_fact_ids' | 'updated_at'>,
  observations: ReadonlyMap<string, Pick<ObservationRecord, 'tenant_id' | 'namespace' | 'event_time' | 'received_at'>>,
  passages: ReadonlyMap<string, Pick<MemCellRecord, 'tenant_id' | 'namespace' | 'created_at' | 'observation_ids' | 'retention_status'>>,
  filter: ValidTimeFilter,
  recordedCutoff: string,
): boolean {
  const cutoff = Date.parse(recordedCutoff)
  const updated = Date.parse(model.updated_at)
  if (!Number.isFinite(updated) || !Number.isFinite(cutoff) || updated > cutoff) return false
  if (model.source_observation_ids.length === 0 || model.source_fact_ids.length > 0) return false

  const ids = new Set(model.source_observation_ids)
  for (const id of model.source_memcell_ids) {
    const passage = passages.get(id)
    if (passage?.tenant_id !== model.tenant_id || passage.namespace !== model.namespace
      || passage.retention_status !== 'active' || passage.observation_ids.length === 0) return false
    const created = Date.parse(passage.created_at)
    if (!Number.isFinite(created) || created > cutoff || passage.observation_ids.some(id => !ids.has(id))) return false
  }

  const from = Date.parse(filter.from_utc ?? '')
  const to = Date.parse(filter.to_utc ?? '')
  const at = Date.parse(filter.at_utc ?? '')
  for (const id of ids) {
    const source = observations.get(id)
    if (source?.tenant_id !== model.tenant_id || source.namespace !== model.namespace) return false
    const received = Date.parse(source.received_at)
    const event = Date.parse(source.event_time ?? source.received_at)
    if (!Number.isFinite(received) || received > cutoff || !Number.isFinite(event)) return false
    switch (filter.relation) {
      case 'any':
        break
      case 'at':
        if (!(event <= at)) return false
        break
      case 'before':
        if (!(event < to)) return false
        break
      case 'after':
        if (!(event > from)) return false
        break
      case 'between':
        if (!(event >= from && event < to)) return false
        break
    }
  }
  return true
}
