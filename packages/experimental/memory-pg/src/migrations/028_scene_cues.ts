/** Add exact navigation cue locators to existing Mental Model projections. */

export const MIGRATION_028_SCENE_CUES_SQL = /* sql */ `
ALTER TABLE memory.mental_models ADD COLUMN scene_projection jsonb
  CHECK (scene_projection IS NULL OR jsonb_typeof(scene_projection) = 'object');
`
