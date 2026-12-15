/** Ordered scope-local pages of active facts. */

/** Add the partial index used to scan live facts in a single scope. */
export const MIGRATION_013_FACT_RECORDING_PAGES_SQL = `
CREATE INDEX IF NOT EXISTS fact_versions_live_recording_page_idx
  ON memory.fact_versions (tenant_id, namespace, recorded_from, fact_id COLLATE "C", revision)
  WHERE retention_status = 'active' AND recorded_to IS NULL AND valid_to IS NULL
    AND is_latest = true AND epistemic_status NOT IN ('invalidated', 'superseded', 'pending_revalidation');
`
