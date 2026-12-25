/**
 * Deployment settings of the Session workbench, set under `config` on its cordis.yml row.
 * @module @moonweaveai/orsus-experimental-client-ui-session-workbench/config
 */
import { z } from 'zod'

/** Input configuration accepted by the Session workbench Host plugin. */
export interface WorkbenchConfigInput {
  /** Limits on unsaved editor drafts retained by the client. */
  readonly drafts?: {
    /** Maximum number of simultaneous unsaved draft files. */
    readonly maxFiles?: number
    /** Maximum byte size of a single unsaved draft file. */
    readonly maxBytes?: number
  }
}

/** Validated settings; every field has a default. */
export const WorkbenchConfig = z.object({
  drafts: z.object({
    maxFiles: z.number().int().positive().default(20),
    maxBytes: z.number().int().positive().default(4 * 1024 * 1024),
  }).prefault({}),
}).strict()
