/** Gives PostgreSQL observations and session state the namespace-qualified session identity. */

export const MIGRATION_014_SCOPED_SESSIONS_SQL = `
ALTER TABLE memory.session_state
  DROP CONSTRAINT session_state_pkey,
  ADD PRIMARY KEY (tenant_id, namespace, session_id);

ALTER TABLE memory.working_state
  DROP CONSTRAINT working_state_pkey,
  ADD PRIMARY KEY (tenant_id, namespace, session_id);

ALTER TABLE memory.observations
  DROP CONSTRAINT observations_tenant_id_session_id_seq_key,
  ADD UNIQUE (tenant_id, namespace, session_id, seq);

DROP INDEX memory.observations_session_seq_idx;

ALTER TABLE memory.episode_spans
  DROP CONSTRAINT episode_spans_finalized_no_overlap_excl,
  ADD CONSTRAINT episode_spans_finalized_no_overlap_excl
    EXCLUDE USING gist (
      tenant_id WITH =,
      namespace WITH =,
      session_id WITH =,
      int8range(start_seq, end_seq, '[]') WITH &&
    )
    WHERE (span_status = 'finalized');

ALTER TABLE memory.observations NO FORCE ROW LEVEL SECURITY;
ALTER TABLE memory.session_state NO FORCE ROW LEVEL SECURITY;
ALTER TABLE memory.working_state NO FORCE ROW LEVEL SECURITY;

INSERT INTO memory.session_state AS existing (tenant_id, namespace, session_id, last_committed_seq, updated_at)
SELECT tenant_id, namespace, session_id, max(seq), max(received_at)
FROM memory.observations
GROUP BY tenant_id, namespace, session_id
ON CONFLICT (tenant_id, namespace, session_id)
DO UPDATE SET last_committed_seq = excluded.last_committed_seq,
              updated_at = greatest(existing.updated_at, excluded.updated_at),
              version = existing.version + 1
WHERE existing.last_committed_seq < excluded.last_committed_seq;

INSERT INTO memory.working_state (tenant_id, namespace, session_id, recent_observation_ids, updated_at)
SELECT s.tenant_id, s.namespace, s.session_id, ring.observation_ids, ring.updated_at
FROM memory.session_state s
CROSS JOIN LATERAL (
  SELECT array_agg(observation_id ORDER BY seq) AS observation_ids, max(received_at) AS updated_at
  FROM (
    SELECT o.observation_id, o.seq, o.received_at
    FROM memory.observations o
    WHERE o.tenant_id = s.tenant_id AND o.namespace = s.namespace AND o.session_id = s.session_id
      AND o.retention_status = 'active'
    ORDER BY o.seq DESC
    LIMIT 32
  ) recent
) ring
WHERE NOT EXISTS (
  SELECT 1 FROM memory.working_state w
  WHERE w.tenant_id = s.tenant_id AND w.namespace = s.namespace AND w.session_id = s.session_id
)
  AND ring.observation_ids IS NOT NULL
ON CONFLICT (tenant_id, namespace, session_id) DO NOTHING;

ALTER TABLE memory.working_state FORCE ROW LEVEL SECURITY;
ALTER TABLE memory.session_state FORCE ROW LEVEL SECURITY;
ALTER TABLE memory.observations FORCE ROW LEVEL SECURITY;
`
