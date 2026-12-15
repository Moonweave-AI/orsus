/** Scope-fenced Retain plans and transaction receipts. */

export const MIGRATION_009_SQL: string = `
ALTER TABLE memory.retain_checkpoints
  ADD COLUMN prepared_plan text,
  ADD COLUMN prepared_scope_epoch bigint,
  ADD CONSTRAINT retain_checkpoint_plan CHECK ((prepared_plan IS NULL) = (prepared_scope_epoch IS NULL));

CREATE TABLE memory.retain_action_receipts (
  tenant_id text NOT NULL,
  namespace text NOT NULL,
  action_key text NOT NULL,
  result_json jsonb NOT NULL,
  PRIMARY KEY (tenant_id, namespace, action_key),
  FOREIGN KEY (tenant_id, namespace) REFERENCES memory.scope_state (tenant_id, scope_id)
);
ALTER TABLE memory.retain_action_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE memory.retain_action_receipts FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope_isolation ON memory.retain_action_receipts
  USING (tenant_id = memory.current_tenant_id() AND memory.scope_allowed(namespace))
  WITH CHECK (tenant_id = memory.current_tenant_id() AND memory.scope_allowed(namespace));
GRANT SELECT, INSERT, DELETE ON memory.retain_action_receipts TO memory_app;
`
