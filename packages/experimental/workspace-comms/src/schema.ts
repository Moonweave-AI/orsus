/**
 * Durable rows of the communication kinds that no other package owns: entity revisions, work sessions, and
 * checkpoints. Groups, messages, Inbox items, and allowances stay in space-chat, human-inbox, and autonomy.
 * @module @moonweaveai/cantilune-experimental-workspace-comms/schema
 */

import { z } from 'zod'
import { defineDomain, domainTable } from '@moonweaveai/cantilune-storage-domain'

/** Optional per-session Swarm Mode hint persisted alongside a work session. */
export const sessionSwarmModeSchema = z.object({
  enabled: z.boolean(),
  selectedAgentIds: z.array(z.string().min(1)).optional(),
  teamId: z.string().min(1).optional(),
})

/** One work session. `status` is `closed` once a member ended it; every other status is derived when it is read. */
export const sessionRecordSchema = z.object({
  id: z.string().min(1),
  spaceId: z.string().min(1),
  title: z.string().trim().min(1).max(200),
  /** Resident id of the agent. */
  agent: z.string().min(1),
  project: z.string().min(1).optional(),
  task: z.string().min(1).optional(),
  /** Id of the product Session this work session follows; allowances of the session and session scopes bind to it. */
  sessionId: z.string().min(1).optional(),
  /** Epoch milliseconds. */
  created: z.number().int().nonnegative(),
  closedAt: z.number().int().nonnegative().optional(),
  /** Optional Swarm Mode orchestration preferences injected into the Host system prompt. */
  swarmMode: sessionSwarmModeSchema.optional(),
})

/** Stored value of {@link sessionRecordSchema}. */
export type SessionRecord = z.infer<typeof sessionRecordSchema>

/** One named checkpoint, branch point, or revert request of a work session. */
export const checkpointRecordSchema = z.object({
  id: z.string().min(1),
  spaceId: z.string().min(1),
  session: z.string().min(1),
  title: z.string().trim().max(200),
  at: z.number().int().nonnegative(),
  kind: z.enum(['checkpoint', 'branch', 'revert-request']),
  status: z.enum(['open', 'reverted', 'discarded']),
  from: z.string().min(1).optional(),
  /** Person id of the creator. */
  by: z.string().min(1),
})

/** Stored value of {@link checkpointRecordSchema}. */
export type CheckpointRecord = z.infer<typeof checkpointRecordSchema>

/** Storage domain of the communication kinds. `rev` holds the revision of every entity this package serves. */
export const workspaceCommsSpec = defineDomain({
  name: 'workspace_comms',
  version: 1,
  tables: {
    rev: domainTable<string, number>(z.number().int().positive()),
    session: domainTable<string, SessionRecord>(sessionRecordSchema),
    checkpoint: domainTable<string, CheckpointRecord>(checkpointRecordSchema),
    allowance_label: domainTable<string, string>(z.string()),
  },
})
