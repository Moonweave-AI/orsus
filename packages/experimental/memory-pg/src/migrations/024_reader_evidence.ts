/** Persist original source and rendered reader offsets without retaining excerpt text. */
export const MIGRATION_024_READER_EVIDENCE_SQL = `
ALTER TABLE memory.context_pack_receipts ADD COLUMN reader_evidence jsonb;
ALTER TABLE memory.context_pack_receipts ADD CONSTRAINT context_pack_reader_evidence_object
  CHECK (reader_evidence IS NULL OR jsonb_typeof(reader_evidence) = 'object');
`
