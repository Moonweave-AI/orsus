/** Adds durable source attribution to the observation-backed session working state. */

export const MIGRATION_011_WORKING_STATE_SOURCES_SQL = `
ALTER TABLE memory.working_state
  ADD COLUMN source_observation_ids jsonb NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE memory.working_state NO FORCE ROW LEVEL SECURITY;

UPDATE memory.working_state
SET active_goal = NULL,
    unresolved_questions = '[]'::jsonb,
    version = version + 1,
    updated_at = clock_timestamp()
WHERE active_goal IS NOT NULL OR unresolved_questions <> '[]'::jsonb;

ALTER TABLE memory.working_state FORCE ROW LEVEL SECURITY;
`
