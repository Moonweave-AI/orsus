/** Index original observations as scoped, exact Layer 0 source spans. */

import type { PoolClient } from 'pg'

/** PostgreSQL migration 023. Existing passage identifiers and vectors remain available. */
export const MIGRATION_023_SOURCE_PASSAGES_SQL = String.raw`
ALTER TABLE memory.raw_passages ADD COLUMN source_atom boolean NOT NULL DEFAULT false;
DO $source_passage_ordinals$
DECLARE old_ordinal name;
BEGIN
  SELECT conname INTO STRICT old_ordinal FROM pg_constraint
    WHERE conrelid = 'memory.raw_passages'::regclass AND contype = 'u'
      AND pg_get_constraintdef(oid) = 'UNIQUE (tenant_id, namespace, observation_id, passage_ordinal)';
  EXECUTE format('ALTER TABLE memory.raw_passages DROP CONSTRAINT %I', old_ordinal);
END $source_passage_ordinals$;
ALTER TABLE memory.raw_passages ADD CONSTRAINT raw_passages_scoped_generation_ordinal
  UNIQUE (tenant_id, namespace, observation_id, source_atom, passage_ordinal);
CREATE INDEX raw_passages_source_seek_idx ON memory.raw_passages
  (tenant_id, namespace, observation_id, start_code_point, passage_id)
  WHERE source_atom AND retention_status = 'active';
CREATE INDEX raw_passages_source_id_idx ON memory.raw_passages
  (tenant_id, namespace, passage_id) WHERE source_atom AND retention_status = 'active';
CREATE INDEX IF NOT EXISTS mental_models_scene_key_idx
  ON memory.mental_models (tenant_id, namespace, left(model_key, 77), updated_at DESC, model_key)
  WHERE retention_status = 'active' AND dirty = false;

CREATE FUNCTION memory.search_source_passages_bm25(
  p_text text, p_code text, p_scopes text[], p_session text, p_recorded timestamptz,
  p_limit integer, p_earliest timestamptz, p_latest timestamptz
) RETURNS TABLE (passage_id text, bm25_score real)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $search$
  SELECT p.passage_id, pdb.score(p.doc_id)::real
  FROM memory.raw_passages p
  WHERE p_limit > 0 AND p.tenant_id OPERATOR(pg_catalog.===) memory.current_tenant_id()
    AND p.retention_status OPERATOR(pg_catalog.===) 'active' AND p.source_atom
    AND p.namespace = ANY(p_scopes) AND memory.scope_allowed(p.namespace)
    AND EXISTS (
      SELECT 1 FROM memory.observations o
      WHERE o.tenant_id = p.tenant_id AND o.namespace = p.namespace AND o.observation_id = p.observation_id
        AND o.retention_status = 'active' AND o.parent_observation_id IS NULL
        AND NOT EXISTS (SELECT 1 FROM memory.tombstones t
          WHERE t.tenant_id = o.tenant_id AND t.target_type = 'observation' AND t.target_id = o.metadata->>'original_source_id')
    )
    AND ((p_text <> '' AND p.indexed_text OPERATOR(pg_catalog.|||) p_text)
       OR (p_code <> '' AND p.search_text_code OPERATOR(pg_catalog.|||) p_code))
    AND (p_session IS NULL OR p.session_id = p_session)
    AND (p_recorded IS NULL OR p.recorded_at <= p_recorded)
    AND (p_earliest IS NULL OR coalesce(p.event_time, p.recorded_at) >= p_earliest)
    AND (p_latest IS NULL OR coalesce(p.event_time, p.recorded_at) <= p_latest)
    AND NOT EXISTS (SELECT 1 FROM memory.layer0_tombstones t
      WHERE t.tenant_id = p.tenant_id AND t.target_type = 'passage' AND t.target_id = p.passage_id)
    AND NOT EXISTS (SELECT 1 FROM memory.tombstones t
      WHERE t.tenant_id = p.tenant_id AND ((t.target_type = 'scope' AND t.scope_id = p.namespace)
        OR (t.target_type = 'observation' AND t.target_id = p.observation_id)))
  ORDER BY 2 DESC, p.passage_id LIMIT greatest(p_limit, 0)
$search$;
REVOKE ALL ON FUNCTION memory.search_source_passages_bm25(
  text,text,text[],text,timestamptz,integer,timestamptz,timestamptz
) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION memory.search_source_passages_bm25(
  text,text,text[],text,timestamptz,integer,timestamptz,timestamptz
) TO memory_app, memory_readonly;

CREATE FUNCTION memory.materialize_source_passages(
  p_tenant text, p_scope text, p_observation text, p_max_codepoints bigint
) RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $materialize$
DECLARE
  origin memory.observations%ROWTYPE;
  source_length integer;
  max_span integer;
  start_cp integer := 0;
  stop_cp integer;
  word_prefix text;
  span_ordinal integer := 0;
  start_utf16 integer := 0;
  stop_utf16 integer;
  excerpt text;
  passage_key text;
BEGIN
  SELECT * INTO origin FROM memory.observations o
    WHERE o.tenant_id = p_tenant AND o.namespace = p_scope AND o.observation_id = p_observation
      AND o.retention_status = 'active' AND o.parent_observation_id IS NULL;
  IF NOT FOUND OR origin.content IS NULL OR origin.content !~ E'[^ \t\n\r]'
    OR origin.source_id IN ('orsus-review-queue', 'orsus-extraction-receipt', 'orsus-extraction-intent')
    OR (origin.source_id = 'orsus-bridge' AND (
      origin.metadata->>'orsus_write_origin' IS DISTINCT FROM 'declared_write'
      OR origin.speaker_role <> 'system' OR origin.source_kind <> 'imported_record'
    ))
    OR EXISTS (SELECT 1 FROM memory.tombstones t
      WHERE t.tenant_id = p_tenant AND (
        (t.target_type = 'scope' AND t.scope_id = p_scope)
        OR (t.target_type = 'observation' AND t.target_id IN (p_observation, origin.metadata->>'original_source_id'))
      ))
    OR EXISTS (SELECT 1 FROM memory.raw_passages p
      WHERE p.tenant_id = p_tenant AND p.namespace = p_scope AND p.observation_id = p_observation AND p.source_atom)
  THEN
    RETURN;
  END IF;

  source_length := char_length(origin.content);
  WITH eligible AS (
    SELECT p.passage_id, p.start_code_point, p.end_code_point, p.char_start, p.char_end,
      lag(p.end_code_point, 1, 0) OVER spans AS previous_end,
      lag(p.char_end, 1, 0) OVER spans AS previous_char_end
    FROM memory.raw_passages p
    WHERE p.tenant_id = p_tenant AND p.namespace = p_scope AND p.observation_id = p_observation
      AND NOT p.source_atom AND p.retention_status = 'active'
      AND p.end_code_point > p.start_code_point
      AND p.text = substring(origin.content FROM p.start_code_point + 1 FOR p.end_code_point - p.start_code_point)
      AND p.char_end - p.char_start = (SELECT sum(CASE WHEN ascii(cp) > 65535 THEN 2 ELSE 1 END)
        FROM regexp_split_to_table(p.text, '') AS scalar(cp))
      AND p.recorded_at = origin.received_at AND p.event_time IS NOT DISTINCT FROM origin.event_time
      AND p.session_id = origin.session_id AND p.sequence = origin.seq
      AND p.speaker_id = origin.speaker_id AND p.speaker_role = origin.speaker_role AND p.source_kind = origin.source_kind
      AND NOT EXISTS (SELECT 1 FROM memory.layer0_tombstones t
        WHERE t.tenant_id = p_tenant AND t.target_type = 'passage' AND t.target_id = p.passage_id)
    WINDOW spans AS (ORDER BY p.start_code_point, p.end_code_point)
  ), complete AS (
    SELECT max(end_code_point) = source_length
      AND bool_and(start_code_point = previous_end AND char_start = previous_char_end) AS certified
    FROM eligible
  )
  UPDATE memory.raw_passages p
  SET source_atom = true, indexed_text = p.speaker_id || ' ' || p.speaker_role || chr(10) || p.text
  FROM eligible e, complete c
  WHERE c.certified AND p.tenant_id = p_tenant AND p.namespace = p_scope AND p.passage_id = e.passage_id;
  IF FOUND THEN
    RETURN;
  END IF;

  max_span := least(p_max_codepoints, source_length)::integer;
  IF max_span IS NULL OR max_span <= 0 THEN
    RAISE EXCEPTION 'Source span maximum must be positive' USING ERRCODE = '22023';
  END IF;

  WHILE start_cp < source_length LOOP
    stop_cp := start_cp + least(max_span, source_length - start_cp);
    excerpt := substring(origin.content FROM start_cp + 1 FOR stop_cp - start_cp);
    IF stop_cp < source_length THEN
      word_prefix := regexp_replace(excerpt, E'[^ \t\n\r]+$', '');
      IF word_prefix <> '' THEN
        excerpt := word_prefix;
        stop_cp := start_cp + char_length(excerpt);
      END IF;
    END IF;
    IF octet_length(excerpt) = char_length(excerpt) THEN
      stop_utf16 := start_utf16 + stop_cp - start_cp;
    ELSE
      SELECT start_utf16 + sum(CASE WHEN ascii(cp) > 65535 THEN 2 ELSE 1 END)
        INTO stop_utf16 FROM regexp_split_to_table(excerpt, '') AS scalar(cp);
    END IF;
    passage_key := 'source:' || p_observation || ':' || start_cp::text || ':' || stop_cp::text;

    UPDATE memory.raw_passages p
    SET source_atom = true, indexed_text = p.speaker_id || ' ' || p.speaker_role || chr(10) || p.text
    WHERE p.tenant_id = p_tenant AND p.namespace = p_scope AND p.observation_id = p_observation
      AND p.passage_ordinal = span_ordinal AND NOT p.source_atom AND p.retention_status = 'active'
      AND p.start_code_point = start_cp AND p.end_code_point = stop_cp
      AND p.char_start = start_utf16 AND p.char_end = stop_utf16 AND p.text = excerpt
      AND NOT EXISTS (SELECT 1 FROM memory.layer0_tombstones t
        WHERE t.tenant_id = p_tenant AND t.target_type = 'passage' AND t.target_id = p.passage_id)
      AND p.recorded_at = origin.received_at AND p.event_time IS NOT DISTINCT FROM origin.event_time
      AND p.session_id = origin.session_id AND p.sequence = origin.seq
      AND p.speaker_id = origin.speaker_id AND p.speaker_role = origin.speaker_role AND p.source_kind = origin.source_kind;
    IF NOT FOUND AND NOT EXISTS (SELECT 1 FROM memory.layer0_tombstones t
      WHERE t.tenant_id = p_tenant AND t.target_type = 'passage' AND t.target_id = passage_key) THEN
      INSERT INTO memory.raw_passages (
        doc_id, tenant_id, passage_id, namespace, observation_id, session_id, sequence, passage_ordinal,
        start_code_point, end_code_point, char_start, char_end, speaker_id, speaker_role, source_kind,
        epistemic_role, event_time, recorded_at, text, indexed_text, search_text_code, content_hash, created_at, source_atom
      ) VALUES (
        p_tenant || ':' || passage_key, p_tenant, passage_key, p_scope, p_observation, origin.session_id, origin.seq, span_ordinal,
        start_cp, stop_cp, start_utf16, stop_utf16, origin.speaker_id, origin.speaker_role, origin.source_kind,
        CASE origin.speaker_role WHEN 'user' THEN 'user_stated' WHEN 'assistant' THEN 'assistant_suggested'
          WHEN 'tool' THEN 'tool_observed' WHEN 'system' THEN 'system_declared' ELSE 'external_quoted' END,
        origin.event_time, origin.received_at, excerpt, origin.speaker_id || ' ' || origin.speaker_role || chr(10) || excerpt,
        coalesce((SELECT string_agg(DISTINCT token[1], ' ')
          FROM regexp_matches(normalize(excerpt, NFKC), '[A-Za-z0-9][A-Za-z0-9_./:-]{1,}', 'g') AS matched(token)), ''),
        encode(sha256(convert_to(origin.content_sha256 || ':' || start_cp::text || ':' || stop_cp::text, 'UTF8')), 'hex'),
        origin.received_at, true
      );
    END IF;
    span_ordinal := span_ordinal + 1;
    start_cp := stop_cp;
    start_utf16 := stop_utf16;
  END LOOP;
END $materialize$;

CREATE FUNCTION memory.materialize_source_passages_after_observation() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $on_ingest$
BEGIN
  IF NEW.parent_observation_id IS NULL AND NEW.content IS NOT NULL THEN
    PERFORM memory.materialize_source_passages(
      NEW.tenant_id, NEW.namespace, NEW.observation_id,
      coalesce(nullif(current_setting('app.source_span_max_codepoints', true), '')::bigint, 768)
    );
  END IF;
  RETURN NULL;
END $on_ingest$;

REVOKE ALL ON FUNCTION memory.materialize_source_passages(text, text, text, bigint) FROM PUBLIC, memory_readonly;
REVOKE ALL ON FUNCTION memory.materialize_source_passages_after_observation() FROM PUBLIC, memory_readonly;
GRANT EXECUTE ON FUNCTION memory.materialize_source_passages(text, text, text, bigint) TO memory_app;
GRANT EXECUTE ON FUNCTION memory.materialize_source_passages_after_observation() TO memory_app;
CREATE TRIGGER materialize_source_passages
  AFTER INSERT ON memory.observations FOR EACH ROW
  EXECUTE FUNCTION memory.materialize_source_passages_after_observation();

CREATE POLICY migration_source_observation ON memory.observations
  FOR SELECT TO memory_migrator USING (retention_status = 'active' AND parent_observation_id IS NULL);
CREATE POLICY migration_source_tombstone ON memory.tombstones
  FOR SELECT TO memory_migrator USING (target_type IN ('scope', 'observation'));
CREATE POLICY migration_source_passage_read ON memory.raw_passages
  FOR SELECT TO memory_migrator USING (retention_status = 'active');
CREATE POLICY migration_source_passage_insert ON memory.raw_passages
  FOR INSERT TO memory_migrator WITH CHECK (source_atom AND retention_status = 'active');
CREATE POLICY migration_source_passage_update ON memory.raw_passages
  FOR UPDATE TO memory_migrator USING (NOT source_atom AND retention_status = 'active')
  WITH CHECK (source_atom AND retention_status = 'active');
`

/**
 * Populate searches for existing sources from their persisted receipt while advancing the migration.
 * @param client - Schema-owner client in the migration transaction.
 * @param sourceSpanMaxCodePoints - Resolved code-point limit for untiled legacy sources.
 */
export async function backfillSourcePassages023(client: PoolClient, sourceSpanMaxCodePoints = 768): Promise<void> {
  interface SourceKey {
    readonly tenant_id: string
    readonly namespace: string
    readonly observation_id: string
  }
  let cursor: SourceKey | undefined
  for (;;) {
    const result = await client.query<SourceKey>(`SELECT tenant_id, namespace, observation_id
      FROM memory.observations WHERE retention_status = 'active' AND parent_observation_id IS NULL AND content IS NOT NULL
        AND ($1::text IS NULL OR (tenant_id, observation_id) > ($1, $2))
      ORDER BY tenant_id, observation_id LIMIT 256`, [cursor?.tenant_id ?? null, cursor?.observation_id ?? null])
    const next = result.rows.at(-1)
    if (next === undefined) break
    await client.query(`SELECT memory.materialize_source_passages(o.tenant_id, o.namespace, o.observation_id, $2)
      FROM jsonb_to_recordset($1::jsonb) AS o(tenant_id text, namespace text, observation_id text)`,
    [JSON.stringify(result.rows), sourceSpanMaxCodePoints])
    cursor = next
  }
  await client.query(`
    DROP POLICY migration_source_passage_update ON memory.raw_passages;
    DROP POLICY migration_source_passage_insert ON memory.raw_passages;
    DROP POLICY migration_source_passage_read ON memory.raw_passages;
    DROP POLICY migration_source_tombstone ON memory.tombstones;
    DROP POLICY migration_source_observation ON memory.observations;
  `)
}
