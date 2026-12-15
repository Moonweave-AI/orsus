/** Scoped, immutable status receipts for completed source-accounted Retain windows. */
export const MIGRATION_019_RETAIN_WINDOW_SOURCE_RECEIPTS_SQL = `
ALTER TABLE memory.fact_versions
  ADD COLUMN canonical_claim_slot_key text,
  ADD COLUMN legacy_claim_subject_key text GENERATED ALWAYS AS (lower(btrim(subject_id))) STORED,
  ADD COLUMN legacy_claim_predicate_key text GENERATED ALWAYS AS (lower(btrim(predicate))) STORED;
CREATE INDEX fact_versions_current_claim_slot_idx
  ON memory.fact_versions (tenant_id, namespace, canonical_claim_slot_key, valid_from)
  WHERE recorded_to IS NULL AND epistemic_status = 'supported' AND retention_status IN ('active', 'archived');
CREATE INDEX fact_versions_legacy_claim_subject_idx
  ON memory.fact_versions (tenant_id, namespace, legacy_claim_subject_key, legacy_claim_predicate_key, valid_from)
  WHERE canonical_claim_slot_key IS NULL
    AND recorded_to IS NULL AND epistemic_status = 'supported' AND retention_status IN ('active', 'archived');

ALTER TABLE memory.retain_checkpoints
  ADD COLUMN source_summary_json jsonb CHECK (jsonb_typeof(source_summary_json) = 'object'),
  ADD COLUMN source_summary_epoch bigint CHECK (source_summary_epoch >= 0);

CREATE TABLE memory.retain_window_source_receipts (
  tenant_id text NOT NULL,
  namespace text NOT NULL,
  session_id text NOT NULL,
  scope_epoch bigint NOT NULL CHECK (scope_epoch >= 0),
  seq_start bigint NOT NULL CHECK (seq_start >= 1),
  seq_end bigint NOT NULL CHECK (seq_end >= seq_start),
  receipt_json jsonb NOT NULL CHECK (jsonb_typeof(receipt_json) = 'object'),
  PRIMARY KEY (tenant_id, namespace, session_id, scope_epoch, seq_start, seq_end),
  FOREIGN KEY (tenant_id, namespace) REFERENCES memory.scope_state (tenant_id, scope_id) ON DELETE RESTRICT
);
ALTER TABLE memory.retain_window_source_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE memory.retain_window_source_receipts FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope_isolation ON memory.retain_window_source_receipts
  USING (tenant_id = memory.current_tenant_id() AND memory.scope_allowed(namespace))
  WITH CHECK (tenant_id = memory.current_tenant_id() AND memory.scope_allowed(namespace));

REVOKE ALL ON TABLE memory.retain_window_source_receipts FROM PUBLIC, memory_app, memory_readonly;
GRANT SELECT, INSERT, DELETE ON memory.retain_window_source_receipts TO memory_app;
GRANT SELECT ON memory.retain_window_source_receipts TO memory_readonly;
`
