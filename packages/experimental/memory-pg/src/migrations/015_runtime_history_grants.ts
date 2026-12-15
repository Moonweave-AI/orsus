/** Restrict runtime mutation of the migration ledger and immutable receipt fields. */
export const MIGRATION_015_RUNTIME_HISTORY_GRANTS_SQL = `
REVOKE ALL ON TABLE memory.schema_migrations, memory.context_pack_receipts, memory.retain_action_receipts
  FROM memory_app, memory_readonly;

GRANT SELECT ON TABLE memory.schema_migrations, memory.context_pack_receipts, memory.retain_action_receipts
  TO memory_readonly;
GRANT SELECT ON TABLE memory.schema_migrations TO memory_app;
GRANT SELECT, INSERT ON TABLE memory.context_pack_receipts TO memory_app;
GRANT SELECT, INSERT, DELETE ON TABLE memory.retain_action_receipts TO memory_app;
`
