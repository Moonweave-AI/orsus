/** Store the exact rendered versions alongside immutable structured Context Pack exposures. */
export const MIGRATION_016_READER_FEEDBACK_EXPOSURE_SQL = `
ALTER TABLE memory.context_pack_receipts ADD COLUMN reader_presented_ids text[];
ALTER TABLE memory.context_pack_receipts ADD CONSTRAINT context_pack_reader_presentation_subset
  CHECK (reader_presented_ids <@ presented_ids);
`
