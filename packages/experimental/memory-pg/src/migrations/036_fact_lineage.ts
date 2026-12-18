/** Index the successor lookup used by scoped fact history. */

/** Only the open recording interval determines each link in the current lineage. */
export const MIGRATION_036_FACT_LINEAGE_SQL = `
CREATE INDEX fact_versions_predecessor_idx
  ON memory.fact_versions (tenant_id, namespace, supersedes_fact_id)
  WHERE recorded_to IS NULL AND supersedes_fact_id IS NOT NULL;
`
