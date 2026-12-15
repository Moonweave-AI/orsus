/** Index predecessor checks for active Retain leases within one session and scope. */
export const MIGRATION_027_RETAIN_WORKER_ORDER_SQL = `
CREATE INDEX IF NOT EXISTS jobs_active_retain_session_idx
  ON memory.jobs (tenant_id, scope_id, (payload->>'session_id'), (payload->'target_seq'))
  WHERE job_type = 'segment'
    AND status IN ('pending', 'running', 'retry')
    AND payload->>'projection' = 'retain.v8';
`
