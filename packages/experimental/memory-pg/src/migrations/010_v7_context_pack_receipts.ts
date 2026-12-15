/** Persist immutable, reader-bound Context Pack receipts and pack-scoped exposures. */
export const MIGRATION_010_SQL = String.raw`
ALTER TABLE memory.memory_exposures ADD COLUMN context_pack_id text NOT NULL DEFAULT '';
ALTER TABLE memory.memory_exposures DROP CONSTRAINT memory_exposures_pkey;
ALTER TABLE memory.memory_exposures ADD CONSTRAINT memory_exposures_pkey
  PRIMARY KEY (tenant_id, query_id, context_pack_id, object_type, object_id, object_revision);

CREATE TABLE memory.context_pack_receipts (
  tenant_id text NOT NULL,
  query_id text NOT NULL,
  context_pack_id text NOT NULL CHECK (context_pack_id <> ''),
  receipt_id text NOT NULL,
  reader_principal_id text NOT NULL CHECK (reader_principal_id <> ''),
  reader_actor_type text NOT NULL CHECK (reader_actor_type IN ('user', 'agent', 'service', 'verifier')),
  primary_scope_id text NOT NULL,
  scope_set text[] NOT NULL CHECK (primary_scope_id = ANY(scope_set)),
  scope_epochs jsonb NOT NULL,
  linearized_at timestamptz NOT NULL,
  retrieved_ids text[] NOT NULL,
  presented_ids text[] NOT NULL CHECK (presented_ids <@ retrieved_ids),
  removed_ids text[] NOT NULL,
  PRIMARY KEY (tenant_id, query_id, context_pack_id),
  FOREIGN KEY (tenant_id, query_id) REFERENCES memory.retrieval_runs (tenant_id, query_id) ON DELETE RESTRICT
);

ALTER TABLE memory.feedback_events ADD COLUMN context_pack_id text;
ALTER TABLE memory.feedback_events ADD CONSTRAINT feedback_events_context_pack_id_fk
  FOREIGN KEY (tenant_id, query_id, context_pack_id)
  REFERENCES memory.context_pack_receipts (tenant_id, query_id, context_pack_id) ON DELETE RESTRICT;
ALTER TABLE memory.feedback_events ADD CONSTRAINT feedback_context_pack_requires_query
  CHECK (context_pack_id IS NULL OR query_id IS NOT NULL);

ALTER TABLE memory.context_pack_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE memory.context_pack_receipts FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope_isolation ON memory.context_pack_receipts
  USING (
    tenant_id = memory.current_tenant_id()
    AND (memory.current_scope_set() IS NULL OR scope_set <@ memory.current_scope_set())
  )
  WITH CHECK (
    tenant_id = memory.current_tenant_id()
    AND (memory.current_scope_set() IS NULL OR scope_set <@ memory.current_scope_set())
  );
REVOKE ALL ON memory.context_pack_receipts FROM memory_app, memory_readonly;
GRANT SELECT, INSERT ON memory.context_pack_receipts TO memory_app;
GRANT SELECT ON memory.context_pack_receipts TO memory_readonly;

DROP POLICY tenant_scope_isolation ON memory.memory_exposures;
CREATE POLICY tenant_scope_isolation ON memory.memory_exposures
  USING (
    tenant_id = memory.current_tenant_id() AND memory.scope_allowed(scope_id)
    AND (context_pack_id = '' OR EXISTS (
      SELECT 1 FROM memory.context_pack_receipts AS pack
      WHERE pack.tenant_id = memory_exposures.tenant_id AND pack.query_id = memory_exposures.query_id
        AND pack.context_pack_id = memory_exposures.context_pack_id
    ))
  )
  WITH CHECK (
    tenant_id = memory.current_tenant_id() AND memory.scope_allowed(scope_id)
    AND (context_pack_id = '' OR EXISTS (
      SELECT 1 FROM memory.context_pack_receipts AS pack
      WHERE pack.tenant_id = memory_exposures.tenant_id AND pack.query_id = memory_exposures.query_id
        AND pack.context_pack_id = memory_exposures.context_pack_id
    ))
  );
`
