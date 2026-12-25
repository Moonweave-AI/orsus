/**
 * Durable rows of the workspace domain: pending approvals and the example `label` kind.
 * @module @moonweaveai/orsus-experimental-workspace-domain/schema
 */

import { z } from 'zod'
import { i18nTextSchema } from '@moonweaveai/orsus-experimental-human-inbox'
import { defineDomain, domainTable } from '@moonweaveai/orsus-storage-domain'

export { i18nTextSchema }

/** One approval an agent's sensitive action waits for. The inbox item carries `requestId` in `basis.trigger`. */
export const pendingActionSchema = z.object({
  requestId: z.string().min(1),
  spaceId: z.string().min(1),
  action: z.string().min(1),
  input: z.json(),
  /** Whether secret values were replaced in `input`; only the Host that took the request holds them, in memory. */
  secretsWithheld: z.literal(true).optional(),
  actor: z.object({ kind: z.enum(['human', 'agent']), id: z.string().min(1), spaceId: z.string().min(1) }),
  ask: i18nTextSchema,
  /** Whether the caller already confirmed the bindings ("Stop and delete"). */
  force: z.boolean(),
  target: z.object({ kind: z.string().min(1), id: z.string().min(1), label: z.string().optional() }),
  /** Epoch milliseconds of the request. */
  at: z.number().int().nonnegative(),
  /** Repeatable-capability key of the plan; absent for a one-off action. */
  capability: z.string().min(1).optional(),
  /** Originating agent Session id, used to wake an idle Session after human approval applies. */
  sessionId: z.string().min(1).optional(),
})

/** Stored value of {@link pendingActionSchema}. */
export type PendingAction = z.infer<typeof pendingActionSchema>

/** Validates that a raw action input is plain JSON before it is stored. */
export const jsonInput = z.json()

/** One entity revision an action left behind, which its undo must still find. */
export const touchedSchema = z.object({
  kind: z.string().min(1),
  id: z.string().min(1),
  rev: z.number().int().nonnegative(),
  op: z.enum(['put', 'drop']),
})

/** Revision an undo expects of one entity. */
export type Touched = z.infer<typeof touchedSchema>

/** Input of the `workspace.inverse` undo operation stored in an activity row. */
export const storedInverseSchema = z.object({
  action: z.string().min(1),
  input: z.json(),
  touched: z.array(touchedSchema),
})

/** Stored value of {@link storedInverseSchema}. */
export type StoredInverse = z.infer<typeof storedInverseSchema>

/** One label of the example kind. `rev` rises with every write. */
export const labelSchema = z.object({
  id: z.string().min(1),
  spaceId: z.string().min(1),
  name: z.string().trim().min(1).max(60),
  color: z.string().min(1).max(32).optional(),
  hue: z.union([z.number(), z.string().min(1).max(32)]).optional(),
  rev: z.number().int().positive(),
  /** Epoch milliseconds of the creation, later than every other label of the Space; absent on labels stored without one. */
  createdAt: z.number().int().nonnegative().optional(),
})

/** Stored value of {@link labelSchema}. */
export type LabelRecord = z.infer<typeof labelSchema>

/** Storage domain of the workspace domain. Areas that add kinds open their own domain. */
export const workspaceDomainSpec = defineDomain({
  name: 'workspace_domain',
  version: 1,
  tables: {
    pending: domainTable<string, PendingAction>(pendingActionSchema),
    label: domainTable<string, LabelRecord>(labelSchema),
  },
})
