/**
 * Durable rows of the communication kinds that no other package owns: entity revisions, work sessions, and
 * checkpoints. Groups, messages, Inbox items, and allowances stay in space-chat, human-inbox, and autonomy.
 * @module @moonweaveai/orsus-experimental-workspace-comms/schema
 */

import { z } from 'zod'
import { defineDomain, domainTable } from '@moonweaveai/orsus-storage-domain'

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
  /** The goal link is visible only to the member who launched this agent. */
  goalLink: z.object({ goal: z.string(), member: z.string(), agent: z.string() }).optional(),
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
  /** Workspace snapshot taken with the record; a record without one cannot be reverted to. */
  snapshot: z.string().min(1).optional(),
  /** Set on a checkpoint that kept the files a revert, or the undo of a revert, replaced; `title` then names the checkpoint restored. */
  replacedBy: z.enum(['revert', 'undo']).optional(),
  /** Set on the checkpoint saved automatically when a Session starts. */
  auto: z.literal(true).optional(),
  /** Set with `replacedBy` when the checkpoint restored was the one saved at the start of its Session. */
  ofStart: z.literal(true).optional(),
  /** Set when the record belongs to a product Session that had no work session; `session` and `spaceId` are then derived on read. */
  productSession: z.string().min(1).optional(),
  /** Why a start checkpoint holds no files. */
  failure: z.object({ code: z.string().min(1), detail: z.string() }).optional(),
})

/** Stored value of {@link checkpointRecordSchema}. */
export type CheckpointRecord = z.infer<typeof checkpointRecordSchema>

/** One delivery of a stored message to an Agent in a round. */
export const roundJobSchema = z.object({
  messageId: z.string().min(1),
  /** The message asked this Agent, rather than reaching it through a duty that covers the channel. */
  mentioned: z.boolean(),
  /** Set when the message was handed over by an Agent, naming the hand-over the turn answers. */
  handOver: z.string().min(1).optional(),
  /** Set when the turn brings the results of a hand-over back to the Agent that made it. */
  returnOf: z.string().min(1).optional(),
  /** Distinguishes a repeated delivery of the same message to the same Agent. */
  turnKey: z.string().min(1).optional(),
})

/** Stored value of {@link roundJobSchema}. */
export type RoundJob = z.infer<typeof roundJobSchema>

const roundPhaseSchema = z.enum(['queued', 'starting', 'running', 'waiting-approval', 'done', 'failed', 'stopped', 'interrupted'])
const roundReasonSchema = z.enum(['person-stopped', 'no-answer', 'start-failed', 'model-failed', 'process-lost', 'restarted', 'not-allowed'])

/** The current round of one conversation: who was asked, where each turn stands, and what is still to be delivered. */
export const roundRecordSchema = z.object({
  channelId: z.string().min(1),
  round: z.string().min(1),
  /** Principal id of the person the round runs for. */
  sponsor: z.string().min(1).optional(),
  humanNames: z.record(z.string(), z.string()).optional(),
  agents: z.array(z.object({
    resident: z.string().min(1),
    phase: roundPhaseSchema,
    since: z.number().int().nonnegative(),
    sessionId: z.string().min(1).optional(),
    reason: roundReasonSchema.optional(),
    detail: z.string().optional(),
    withoutMemory: z.boolean().optional(),
    /** Agent whose running turn this turn waits for. */
    after: z.string().min(1).optional(),
    jobs: z.array(roundJobSchema),
    /** Delivery made last, repeated by `continueRound`. */
    last: roundJobSchema.optional(),
  })),
  handOvers: z.array(z.object({
    id: z.string().min(1),
    by: z.string().min(1),
    messageId: z.string().min(1),
    members: z.array(z.string().min(1)),
    /** The results went back, or a stop cancelled them. */
    closed: z.enum(['returned', 'stopped']).optional(),
  })),
})

/** Stored value of {@link roundRecordSchema}. */
export type RoundRecord = z.infer<typeof roundRecordSchema>

/** Storage domain of the communication kinds. `rev` holds the revision of every entity this package serves. */
export const workspaceCommsSpec = defineDomain({
  name: 'workspace_comms',
  version: 1,
  tables: {
    rev: domainTable<string, number>(z.number().int().positive()),
    session: domainTable<string, SessionRecord>(sessionRecordSchema),
    checkpoint: domainTable<string, CheckpointRecord>(checkpointRecordSchema),
    allowance_label: domainTable<string, string>(z.string()),
    /** Inbox item ids whose chosen `session` allowance was not stored because the agent had no open Session. */
    allowance_unstored: domainTable<string, true>(z.literal(true)),
    /** Message id of a forwarded copy to the message id it quotes. */
    forward: domainTable<string, string>(z.string().min(1)),
    /** Channel id to the current round of that conversation. */
    round: domainTable<string, RoundRecord>(roundRecordSchema),
  },
})
