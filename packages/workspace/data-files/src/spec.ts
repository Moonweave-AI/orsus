/** Durable file identities, retained bytes, and source-write reconciliation records.
 * @module @moonweaveai/cantilune-data-files/spec
 */
import { z } from 'zod'
import { createHash } from 'node:crypto'
import { defineDomain } from '@moonweaveai/cantilune-storage-domain'

const identity = z.object({
  id: z.string(), scope: z.string(), path: z.string(), kind: z.enum(['container', 'file', 'link']),
  token: z.string(), version: z.string(), deleted: z.boolean(), confidence: z.enum(['confirmed', 'observed']),
  trashPath: z.string().optional(),
})
const version = z.object({
  id: z.string(), objectId: z.string(), scope: z.string(), token: z.string(), path: z.string(),
  createdAt: z.number(), byteLength: z.number().int().nonnegative().optional(), digest: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  retained: z.string().optional(), parentVersionId: z.string().optional(),
}).superRefine((record, ctx) => {
  if (record.retained === undefined) return
  const bytes = Buffer.from(record.retained, 'base64')
  if (bytes.toString('base64') !== record.retained || bytes.length !== record.byteLength
    || createHash('sha256').update(bytes).digest('hex') !== record.digest) {
    ctx.addIssue({ code: 'custom', message: 'Retained file bytes must match their canonical base64, exact byte length, and SHA-256 digest.' })
  }
})
const intent = z.object({
  key: z.string(), fingerprint: z.string(), actorId: z.string(), operationId: z.string(),
  scope: z.string(), objectId: z.string(), source: z.string(), destination: z.string(),
  kind: z.enum(['write', 'move', 'trash', 'restore']), digest: z.string().optional(),
  state: z.enum(['prepared', 'complete', 'unknown_outcome']),
  identities: z.array(identity),
})
const state = z.object({ identities: z.array(identity), versions: z.array(version), intents: z.array(intent) })

/** Schema-validated file index; one publication commits subtree identity changes together. */
export const fileDomainSpec = defineDomain({
  name: 'data_files', version: 1,
  global: { schema: state, initial: { identities: [], versions: [], intents: [] } }, tables: {},
})
/** Validated mounted-file identity. */
export type FileIdentity = z.infer<typeof identity>
/** Validated immutable observation and optional exact retained bytes. */
export type FileVersion = z.infer<typeof version>
/** Prepared publication and its expected observable result. */
export type FileIntent = z.infer<typeof intent>
/** One durable file index publication. */
export type FileState = z.infer<typeof state>
