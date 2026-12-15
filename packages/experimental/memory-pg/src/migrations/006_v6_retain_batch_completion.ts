/** Distinguish a durable passage from a finished Retain batch. */

export const MIGRATION_006_SQL: string = `
ALTER TABLE memory.memcells ADD COLUMN completed_retain_batch_keys text[];
`
