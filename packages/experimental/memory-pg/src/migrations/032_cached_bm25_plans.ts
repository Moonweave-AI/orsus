/** Keep ParadeDB scoring available on repeated calls through pooled sessions. */

/** PostgreSQL migration 032. Plan the affected scorers with the current invocation's filter arguments. */
export const MIGRATION_032_CACHED_BM25_PLANS_SQL = `
ALTER FUNCTION memory.search_trajectories_bm25(text,text,text[],text,text,text,timestamptz,integer)
  SET plan_cache_mode = 'force_custom_plan';
ALTER FUNCTION memory.search_mental_model_navigation_bm25(text,text,text[],text,timestamptz,integer,text[],boolean,boolean)
  SET plan_cache_mode = 'force_custom_plan';
`
