/** Persists scoped fact controls and their read revision. */

export const MIGRATION_012_FACT_CONTROLS_SQL = `
ALTER TABLE memory.scope_state
  ADD COLUMN fact_control_epoch bigint NOT NULL DEFAULT 0 CHECK (fact_control_epoch >= 0);

CREATE TABLE memory.fact_controls (
  tenant_id text NOT NULL,
  scope_id text NOT NULL,
  fact_id text NOT NULL,
  paused boolean NOT NULL DEFAULT false,
  pinned boolean,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, scope_id, fact_id)
);

CREATE INDEX fact_controls_paused_scope_idx ON memory.fact_controls (tenant_id, scope_id) WHERE paused;

ALTER TABLE memory.fact_controls ENABLE ROW LEVEL SECURITY;
ALTER TABLE memory.fact_controls FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope_isolation ON memory.fact_controls
  USING (tenant_id = memory.current_tenant_id() AND memory.scope_allowed(scope_id))
  WITH CHECK (tenant_id = memory.current_tenant_id() AND memory.scope_allowed(scope_id));
GRANT SELECT, INSERT, UPDATE, DELETE ON memory.fact_controls TO memory_app;
GRANT SELECT ON memory.fact_controls TO memory_readonly;
`
