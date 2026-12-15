/** Retain source checkpoints and ordered passage fragments. */

export const MIGRATION_007_SQL: string = `
ALTER TABLE memory.memcells ADD COLUMN fragment_index integer CHECK (fragment_index >= 0);

CREATE TABLE memory.retain_checkpoints (
  tenant_id text NOT NULL,
  namespace text NOT NULL,
  session_id text NOT NULL,
  seq_start bigint NOT NULL CHECK (seq_start > 0),
  seq_end bigint NOT NULL CHECK (seq_end >= seq_start),
  passage_target_tokens int NOT NULL CHECK (passage_target_tokens > 0),
  passage_max_tokens int NOT NULL CHECK (passage_max_tokens >= passage_target_tokens),
  completed_memcell_ids text[],
  PRIMARY KEY (tenant_id, namespace, session_id),
  FOREIGN KEY (tenant_id, namespace) REFERENCES memory.scope_state (tenant_id, scope_id)
);

ALTER TABLE memory.retain_checkpoints ENABLE ROW LEVEL SECURITY;
ALTER TABLE memory.retain_checkpoints FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope_isolation ON memory.retain_checkpoints
  USING (tenant_id = memory.current_tenant_id() AND memory.scope_allowed(namespace))
  WITH CHECK (tenant_id = memory.current_tenant_id() AND memory.scope_allowed(namespace));
GRANT SELECT, INSERT, UPDATE, DELETE ON memory.retain_checkpoints TO memory_app;
`
