/** Preserve exact observation coordinates while retaining canonical source-event deduplication. */

export const MIGRATION_026_LITERAL_OBSERVATION_TEXT_SQL = `
ALTER TABLE memory.observations ADD COLUMN canonical_content_sha256 text;
COMMENT ON COLUMN memory.observations.canonical_content_sha256 IS
  'Canonical source-event digest. NULL identifies legacy observations with canonical-only coordinates.';
`
