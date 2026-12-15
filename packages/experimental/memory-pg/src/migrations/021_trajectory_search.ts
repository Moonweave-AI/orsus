/** Scoped postings and recorded-time retrieval for previously stored trajectories. */

import type { PoolClient } from 'pg'
import { indexTrajectoryPreconditions, trajectoryPreconditionPostings } from '../trajectory-preconditions.ts'

/** Migration 021 DDL. The data pass uses ECMAScript trim and lowercase. */
export const MIGRATION_021_TRAJECTORY_SEARCH_SQL = `
-- Backfill the exact terms using ECMAScript trim + default lowercase.
LOCK TABLE memory.trajectories IN SHARE ROW EXCLUSIVE MODE;
ALTER TABLE memory.trajectories ADD COLUMN normalized_precondition_count integer CHECK (normalized_precondition_count >= 0);
CREATE POLICY migration_trajectory_precondition_read ON memory.trajectories
  FOR SELECT TO memory_migrator USING (true);
CREATE POLICY migration_trajectory_precondition_scrub ON memory.trajectories
  FOR UPDATE TO memory_migrator USING (retention_status IN ('tombstoned', 'purged'))
  WITH CHECK (retention_status IN ('tombstoned', 'purged'));
UPDATE memory.trajectories SET preconditions = ARRAY[]::text[]
  WHERE retention_status IN ('tombstoned', 'purged') AND cardinality(preconditions) > 0;

CREATE TABLE memory.trajectory_preconditions (
  tenant_id text NOT NULL,
  namespace text NOT NULL,
  trajectory_id text NOT NULL,
  digest text NOT NULL,
  ordinal integer NOT NULL,
  precondition text COLLATE "C" NOT NULL,
  occurrences integer NOT NULL CHECK (occurrences > 0),
  PRIMARY KEY (tenant_id, namespace, digest, trajectory_id, ordinal),
  FOREIGN KEY (tenant_id, trajectory_id) REFERENCES memory.trajectories (tenant_id, trajectory_id) ON DELETE CASCADE
);
CREATE INDEX trajectory_preconditions_owner_idx
  ON memory.trajectory_preconditions (tenant_id, trajectory_id);
CREATE INDEX trajectories_recent_idx ON memory.trajectories (tenant_id, namespace, recorded_at DESC, trajectory_id)
  WHERE retention_status = 'active';
CREATE INDEX IF NOT EXISTS memcells_effective_start_idx
  ON memory.memcells (tenant_id, namespace, (COALESCE(time_start, created_at)), memcell_id)
  WHERE retention_status = 'active';

ALTER TABLE memory.trajectory_preconditions ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope_isolation ON memory.trajectory_preconditions
  USING (tenant_id = memory.current_tenant_id() AND memory.scope_allowed(namespace))
  WITH CHECK (tenant_id = memory.current_tenant_id() AND memory.scope_allowed(namespace));
REVOKE ALL ON TABLE memory.trajectory_preconditions FROM PUBLIC, memory_app, memory_readonly;
GRANT SELECT, INSERT, DELETE ON TABLE memory.trajectory_preconditions TO memory_app;
GRANT SELECT ON TABLE memory.trajectory_preconditions TO memory_readonly;

CREATE FUNCTION memory.purge_trajectory_preconditions() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
BEGIN
  DELETE FROM memory.trajectory_preconditions WHERE tenant_id = NEW.tenant_id AND trajectory_id = NEW.trajectory_id;
  NEW.normalized_precondition_count := 0;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION memory.purge_trajectory_preconditions() FROM PUBLIC, memory_readonly;
GRANT EXECUTE ON FUNCTION memory.purge_trajectory_preconditions() TO memory_app;
CREATE TRIGGER purge_trajectory_preconditions
  BEFORE UPDATE OF retention_status ON memory.trajectories
  FOR EACH ROW WHEN (NEW.retention_status IN ('tombstoned', 'purged'))
  EXECUTE FUNCTION memory.purge_trajectory_preconditions();

CREATE FUNCTION memory.check_trajectory_preconditions() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
BEGIN
  IF NEW.normalized_precondition_count IS NULL OR NEW.normalized_precondition_count <> (
    SELECT count(*) FROM memory.trajectory_preconditions p
    WHERE p.tenant_id = NEW.tenant_id AND p.namespace = NEW.namespace AND p.trajectory_id = NEW.trajectory_id
  ) THEN
    RAISE EXCEPTION 'Trajectory precondition index is incomplete' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION memory.check_trajectory_preconditions() FROM PUBLIC, memory_readonly;
GRANT EXECUTE ON FUNCTION memory.check_trajectory_preconditions() TO memory_app;
CREATE CONSTRAINT TRIGGER check_trajectory_preconditions
  AFTER INSERT ON memory.trajectories DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW.retention_status IN ('active', 'archived'))
  EXECUTE FUNCTION memory.check_trajectory_preconditions();
`

/**
 * Backfill migration 021 in the same transaction as its DDL and table lock.
 * @param client - Migration connection holding the write lock.
 */
export async function backfillTrajectorySearch021(client: PoolClient): Promise<void> {
  interface Row {
    readonly tenant_id: string
    readonly namespace: string
    readonly trajectory_id: string
    readonly preconditions: readonly string[]
  }
  let cursor: Row | undefined
  for (;;) {
    const page = await client.query<Row>(
      `SELECT tenant_id, namespace, trajectory_id, preconditions FROM memory.trajectories
       WHERE retention_status IN ('active', 'archived')
         AND ($1::text IS NULL OR (tenant_id, trajectory_id) > ($1, $2))
       ORDER BY tenant_id, trajectory_id LIMIT 256`,
      [cursor?.tenant_id ?? null, cursor?.trajectory_id ?? null],
    )
    const last = page.rows.at(-1)
    if (last === undefined) break
    await indexTrajectoryPreconditions(client, page.rows.map(({ preconditions, ...row }) => ({
      ...row, postings: trajectoryPreconditionPostings(preconditions),
    })))
    cursor = last
  }
  await client.query(`
    DROP POLICY migration_trajectory_precondition_read ON memory.trajectories;
    DROP POLICY migration_trajectory_precondition_scrub ON memory.trajectories;
    ALTER TABLE memory.trajectory_preconditions FORCE ROW LEVEL SECURITY;
  `)
}
