/** Exact precondition postings for scoped trajectory retrieval. */

import type { DatabaseSync } from 'node:sqlite'
import { isTrajectoryRecord, parseJsonGuarded } from './row-parsers.ts'

/**
 * Normalize a complete precondition without language tokenization.
 * @param text - Authored precondition.
 * @returns Case-insensitive exact lookup key.
 */
export function trajectoryPrecondition(text: string): string {
  return text.trim().toLowerCase()
}

const normalizeFunction = 'orsus_trajectory_preconditions_v1'

/**
 * Install the normalizer used by trajectory write triggers on this connection.
 * @param db - Open SQLite connection.
 */
export function registerTrajectoryPreconditions(db: DatabaseSync): void {
  db.function(normalizeFunction, { deterministic: true }, (recordJson) => {
    const record = parseJsonGuarded(recordJson, 'trajectories.record_json', isTrajectoryRecord)
    const counts = new Map<string, number>()
    for (const item of record.preconditions) {
      const term = trajectoryPrecondition(item)
      if (term.length > 0) counts.set(term, (counts.get(term) ?? 0) + 1)
    }
    return JSON.stringify(Array.from(counts, ([term, count]) => ({ term, count })))
  })
}

/**
 * Create trajectory search indexes and backfill retained rows under the migration transaction.
 * @param db - Open SQLite connection with the trajectory normalizer registered.
 */
export function migrateTrajectorySearchInTx(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS trajectory_preconditions (
      tenant_id TEXT NOT NULL,
      namespace TEXT NOT NULL,
      precondition TEXT NOT NULL,
      trajectory_id TEXT NOT NULL,
      occurrences INTEGER NOT NULL CHECK (occurrences > 0),
      PRIMARY KEY (tenant_id, namespace, precondition, trajectory_id),
      FOREIGN KEY (tenant_id, trajectory_id) REFERENCES trajectories (tenant_id, trajectory_id) ON DELETE CASCADE
    ) STRICT;
    CREATE INDEX IF NOT EXISTS trajectory_preconditions_owner_idx
      ON trajectory_preconditions (tenant_id, trajectory_id);
    CREATE INDEX IF NOT EXISTS trajectories_recent_idx
      ON trajectories (tenant_id, namespace, unixepoch(recorded_at, 'subsec') DESC, trajectory_id)
      WHERE retention_status = 'active';
    UPDATE trajectories SET record_json = json_set(record_json, '$.preconditions', json('[]'))
      WHERE retention_status IN ('tombstoned', 'purged') AND json_array_length(record_json, '$.preconditions') > 0;
    INSERT OR REPLACE INTO trajectory_preconditions (tenant_id, namespace, precondition, trajectory_id, occurrences)
      SELECT tr.tenant_id, tr.namespace, json_extract(p.value, '$.term'), tr.trajectory_id, json_extract(p.value, '$.count')
      FROM trajectories tr CROSS JOIN json_each(${normalizeFunction}(tr.record_json)) p
      WHERE tr.retention_status IN ('active', 'archived');
    CREATE TRIGGER IF NOT EXISTS index_trajectory_preconditions
      AFTER INSERT ON trajectories WHEN NEW.retention_status IN ('active', 'archived')
      BEGIN
        INSERT INTO trajectory_preconditions (tenant_id, namespace, precondition, trajectory_id, occurrences)
          SELECT NEW.tenant_id, NEW.namespace, json_extract(p.value, '$.term'), NEW.trajectory_id, json_extract(p.value, '$.count')
          FROM json_each(${normalizeFunction}(NEW.record_json)) p;
      END;
    CREATE TRIGGER IF NOT EXISTS purge_trajectory_preconditions
      AFTER UPDATE OF retention_status ON trajectories WHEN NEW.retention_status IN ('tombstoned', 'purged')
      BEGIN
        DELETE FROM trajectory_preconditions WHERE tenant_id = NEW.tenant_id AND trajectory_id = NEW.trajectory_id;
      END;
  `)
}
